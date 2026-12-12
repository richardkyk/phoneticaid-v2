#!/usr/bin/env node
/**
 * Zero-dependency CDP + Vite dev server driver for verifying PhoneticAid.
 * Requires Node 22+ (native WebSocket + fetch).
 *
 * Commands:
 *   launch [--port <n>] [--state-dir <dir>] [--evidence-dir <dir>]
 *   doctor [--state-dir <dir>]
 *   goto <path-or-url> [--state-dir <dir>]
 *   click (--role <r> --name <n> | --title <t> | --text <t> | --selector <css>) [--index <n>] [--accept-dialog | --dismiss-dialog] [--state-dir <dir>]
 *   hover (--selector <css> | --role <r> --name <n> | --text <t>) [--index <n>] [--state-dir <dir>]
 *   type <text> [--state-dir <dir>]
 *   fill --selector <css> --value <val> [--state-dir <dir>]
 *   press <key> [--state-dir <dir>]
 *   wait (--text <t> | --selector <css> | --ms <n>) [--timeout <ms>] [--state-dir <dir>]
 *   snapshot --aria --path <file> [--state-dir <dir>]
 *   screenshot --path <file> [--state-dir <dir>]
 *   inspect [--state-dir <dir>]
 *   cleanup [--state-dir <dir>]
 */

import { spawn, execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..')
const DEFAULT_STATE_POINTER = path.join(os.tmpdir(), 'phoneticaid-verify-latest.txt')

function parseArgs(argv) {
  const [cmd, ...rest] = argv
  const flags = {}
  const positionals = []
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = rest[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next
        i++
      } else {
        flags[key] = true
      }
    } else {
      positionals.push(token)
    }
  }
  return { cmd, flags, positionals }
}

function buildRuntimeEnv() {
  const home = os.homedir()
  const extraPaths = []
  const nvmDir = path.join(home, '.nvm', 'versions', 'node')
  if (fs.existsSync(nvmDir)) {
    const versions = fs
      .readdirSync(nvmDir)
      .filter((v) => /^v(2[2-9]|[3-9]\d)\./.test(v))
      .sort()
      .reverse()
    if (versions[0]) {
      extraPaths.push(path.join(nvmDir, versions[0], 'bin'))
    }
  }
  const pnpmHome = path.join(home, 'Library', 'pnpm')
  if (fs.existsSync(pnpmHome)) extraPaths.push(pnpmHome)
  const localBin = path.join(home, '.local', 'bin')
  if (fs.existsSync(localBin)) extraPaths.push(localBin)

  const currentPath = process.env.PATH || ''
  return {
    ...process.env,
    PATH: [...extraPaths, currentPath].filter(Boolean).join(':'),
  }
}

function findChromeBinary() {
  const candidates = [
    process.env.PHONETICAID_CHROME_BIN,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin
  }

  const pwCache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
  if (fs.existsSync(pwCache)) {
    for (const entry of fs.readdirSync(pwCache).sort().reverse()) {
      if (!entry.startsWith('chromium-')) continue
      const macBin = path.join(
        pwCache,
        entry,
        'chrome-mac',
        'Chromium.app',
        'Contents',
        'MacOS',
        'Chromium',
      )
      if (fs.existsSync(macBin)) return macBin
    }
  }
  throw new Error(
    'No Chrome/Chromium binary found. Set PHONETICAID_CHROME_BIN or install Google Chrome.',
  )
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close(() => resolve(port))
    })
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function pidAlive(pid) {
  if (!pid || typeof pid !== 'number') return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function gitShortRev() {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim()
  } catch {
    return 'unknown'
  }
}

function resolveStateDir(flags) {
  if (flags['state-dir']) return path.resolve(flags['state-dir'])
  if (process.env.PHONETICAID_VERIFY_STATE_DIR) {
    return path.resolve(process.env.PHONETICAID_VERIFY_STATE_DIR)
  }
  if (fs.existsSync(DEFAULT_STATE_POINTER)) {
    const saved = fs.readFileSync(DEFAULT_STATE_POINTER, 'utf8').trim()
    if (saved) return saved
  }
  throw new Error('No active verification session found. Run `launch` first or pass --state-dir.')
}

function readSession(stateDir) {
  const file = path.join(stateDir, 'session.json')
  if (!fs.existsSync(file)) {
    throw new Error(`Missing session metadata at ${file}. Run launch first.`)
  }
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

class CDPClient {
  constructor(ws) {
    this.ws = ws
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data))
      if (msg.id !== undefined) {
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message}`))
        } else {
          entry.resolve(msg.result)
        }
      } else if (msg.method) {
        const set = this.listeners.get(msg.method)
        if (set) {
          for (const fn of set) fn(msg.params)
        }
      }
    })
  }

  static async connect(wsUrl) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl)
      const timer = setTimeout(() => {
        ws.close()
        reject(new Error(`Timed out connecting to CDP at ${wsUrl}`))
      }, 10000)
      ws.addEventListener('open', () => {
        clearTimeout(timer)
        resolve(new CDPClient(ws))
      })
      ws.addEventListener('error', (err) => {
        clearTimeout(timer)
        reject(new Error(`CDP WebSocket error: ${err.message || String(err)}`))
      })
    })
  }

  send(method, params = {}) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(fn)
    return () => this.listeners.get(method)?.delete(fn)
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    if (res.exceptionDetails) {
      const desc =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Evaluation error'
      throw new Error(desc)
    }
    return res.result?.value
  }

  close() {
    this.ws.close()
  }
}

async function connectPage(session) {
  const targetsRes = await fetch(`http://127.0.0.1:${session.cdpPort}/json/list`)
  if (!targetsRes.ok) {
    throw new Error(`CDP endpoint unavailable on port ${session.cdpPort}`)
  }
  const targets = await targetsRes.json()
  const page =
    targets.find((t) => t.type === 'page' && t.id === session.targetId) ||
    targets.find((t) => t.type === 'page' && t.url?.startsWith(session.url)) ||
    targets.find((t) => t.type === 'page')
  if (!page?.webSocketDebuggerUrl) {
    throw new Error('No inspectable browser page target found.')
  }
  const cdp = await CDPClient.connect(page.webSocketDebuggerUrl)
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  return cdp
}

async function waitForHttp(url, timeoutMs, procPid, logFile) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (procPid && !pidAlive(procPid)) {
      const log = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : ''
      throw new Error(`Server process exited early.\n${log}`)
    }
    try {
      const res = await fetch(url)
      if (res.ok) return res
    } catch {
      // retry
    }
    await sleep(300)
  }
  throw new Error(`Timed out waiting for ${url}`)
}

async function cmdLaunch(flags) {
  const runId = crypto.randomBytes(4).toString('hex')
  const port = flags.port ? Number(flags.port) : await getFreePort()
  const stateDir = flags['state-dir']
    ? path.resolve(flags['state-dir'])
    : path.join(os.tmpdir(), `phoneticaid-verify-${runId}`)
  const evidenceDir = flags['evidence-dir']
    ? path.resolve(flags['evidence-dir'])
    : path.join(os.tmpdir(), `phoneticaid-evidence-${runId}`)

  fs.mkdirSync(stateDir, { recursive: true })
  fs.mkdirSync(evidenceDir, { recursive: true })

  const chromeProfile = path.join(stateDir, 'chrome-profile')
  fs.mkdirSync(chromeProfile, { recursive: true })

  const viteLog = path.join(stateDir, 'vite.log')
  const chromeLog = path.join(stateDir, 'chrome.log')
  const env = buildRuntimeEnv()

  const viteOut = fs.openSync(viteLog, 'a')
  const viteProc = spawn(
    'pnpm',
    ['exec', 'vite', 'dev', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd: REPO_ROOT,
      env,
      detached: true,
      stdio: ['ignore', viteOut, viteOut],
    },
  )
  viteProc.unref()
  fs.closeSync(viteOut)

  const baseUrl = `http://127.0.0.1:${port}`
  try {
    await waitForHttp(`${baseUrl}/`, 30000, viteProc.pid, viteLog)
    await waitForHttp(`${baseUrl}/hsk/words.txt`, 10000, viteProc.pid, viteLog)
    await waitForHttp(`${baseUrl}/dict/readings.txt`, 10000, viteProc.pid, viteLog)
  } catch (err) {
    try {
      process.kill(-viteProc.pid, 'SIGTERM')
    } catch {}
    throw err
  }

  const chromeBin = findChromeBinary()
  const chromeOut = fs.openSync(chromeLog, 'a')
  const chromeProc = spawn(
    chromeBin,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${chromeProfile}`,
      '--window-size=1280,860',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-sync',
      'about:blank',
    ],
    {
      cwd: REPO_ROOT,
      detached: true,
      stdio: ['ignore', chromeOut, chromeOut],
    },
  )
  chromeProc.unref()
  fs.closeSync(chromeOut)

  const activePortFile = path.join(chromeProfile, 'DevToolsActivePort')
  const deadline = Date.now() + 15000
  let cdpPort = 0
  while (Date.now() < deadline) {
    if (!pidAlive(chromeProc.pid)) {
      const log = fs.readFileSync(chromeLog, 'utf8')
      throw new Error(`Chrome exited early.\n${log}`)
    }
    if (fs.existsSync(activePortFile)) {
      const lines = fs.readFileSync(activePortFile, 'utf8').trim().split('\n')
      const parsed = Number(lines[0])
      if (parsed > 0) {
        cdpPort = parsed
        break
      }
    }
    await sleep(150)
  }
  if (!cdpPort) {
    try {
      process.kill(-chromeProc.pid, 'SIGTERM')
    } catch {}
    try {
      process.kill(-viteProc.pid, 'SIGTERM')
    } catch {}
    throw new Error('Timed out waiting for Chrome DevToolsActivePort')
  }

  const listRes = await waitForHttp(`http://127.0.0.1:${cdpPort}/json/list`, 10000)
  const targets = await listRes.json()
  const pageTarget = targets.find((t) => t.type === 'page')
  if (!pageTarget?.webSocketDebuggerUrl) {
    throw new Error('Chrome launched without a page target')
  }

  const cdp = await CDPClient.connect(pageTarget.webSocketDebuggerUrl)
  try {
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 2,
      mobile: false,
    })
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        if (window.__phoneticAidVerifyErrors) return;
        window.__phoneticAidVerifyErrors = [];
        window.addEventListener('error', (e) => {
          window.__phoneticAidVerifyErrors.push({ type: 'error', message: e.message || String(e.error) });
        });
        window.addEventListener('unhandledrejection', (e) => {
          window.__phoneticAidVerifyErrors.push({ type: 'unhandledrejection', message: String(e.reason) });
        });
        const origError = console.error.bind(console);
        console.error = (...args) => {
          window.__phoneticAidVerifyErrors.push({
            type: 'console.error',
            message: args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '),
          });
          origError(...args);
        };
      })();`,
    })
    await cdp.send('Page.navigate', { url: `${baseUrl}/` })

    // Wait for client hydration (Projects heading renders in CSR mode)
    const hydrateDeadline = Date.now() + 20000
    let hydrated = false
    while (Date.now() < hydrateDeadline) {
      const ok = await cdp.eval(
        `Boolean(document.querySelector('h1') && document.body.innerText.includes('PhoneticAid'))`,
      )
      if (ok) {
        hydrated = true
        break
      }
      await sleep(200)
    }
    if (!hydrated) {
      throw new Error('App loaded HTTP 200 but did not hydrate Projects overview within 20s')
    }
  } finally {
    cdp.close()
  }

  const session = {
    runId,
    url: baseUrl,
    port,
    vitePid: viteProc.pid,
    chromePid: chromeProc.pid,
    cdpPort,
    targetId: pageTarget.id,
    stateDir,
    evidenceDir,
    gitRev: gitShortRev(),
    startedAt: new Date().toISOString(),
  }
  fs.writeFileSync(path.join(stateDir, 'session.json'), JSON.stringify(session, null, 2))
  fs.writeFileSync(DEFAULT_STATE_POINTER, stateDir)
  console.log(JSON.stringify(session, null, 2))
}

async function cmdDoctor(flags) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const issues = []

  const viteUp = pidAlive(session.vitePid)
  const chromeUp = pidAlive(session.chromePid)
  if (!viteUp) issues.push(`Vite PID ${session.vitePid} is not running`)
  if (!chromeUp) issues.push(`Chrome PID ${session.chromePid} is not running`)

  let httpOk = false
  let hskOk = false
  let titleOk = false
  try {
    const res = await fetch(`${session.url}/`)
    const html = await res.text()
    httpOk = res.ok
    titleOk = html.includes('<title>PhoneticAid</title>')
    const hskRes = await fetch(`${session.url}/hsk/words.txt`)
    hskOk = hskRes.ok
  } catch (err) {
    issues.push(`HTTP check failed: ${err.message}`)
  }
  if (!httpOk) issues.push(`GET ${session.url}/ failed`)
  if (!titleOk) issues.push(`GET ${session.url}/ did not return PhoneticAid HTML`)
  if (!hskOk) issues.push(`GET ${session.url}/hsk/words.txt failed`)

  let currentUrl = null
  let errors = []
  if (chromeUp) {
    try {
      const cdp = await connectPage(session)
      try {
        currentUrl = await cdp.eval('window.location.href')
        errors = (await cdp.eval('window.__phoneticAidVerifyErrors || []')) || []
      } finally {
        cdp.close()
      }
    } catch (err) {
      issues.push(`CDP check failed: ${err.message}`)
    }
  }

  const headRev = gitShortRev()
  const revMatch = headRev === session.gitRev

  const report = {
    healthy: issues.length === 0,
    url: session.url,
    currentUrl,
    stateDir: session.stateDir,
    evidenceDir: session.evidenceDir,
    vitePid: session.vitePid,
    viteUp,
    chromePid: session.chromePid,
    chromeUp,
    gitRev: session.gitRev,
    headRev,
    revMatch,
    browserErrors: errors,
    issues,
  }
  console.log(JSON.stringify(report, null, 2))
  if (!report.healthy) process.exit(1)
}

async function locateTarget(cdp, flags) {
  const index = flags.index ? Number(flags.index) : 0
  const criteria = {
    role: flags.role || null,
    name: flags.name || null,
    title: flags.title || null,
    text: flags.text || null,
    selector: flags.selector || null,
    index,
  }

  const found = await cdp.eval(`(() => {
    const c = ${JSON.stringify(criteria)};
    const isVisible = (el) => {
      if (!el) return false;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const accessibleName = (el) => {
      const aria = el.getAttribute('aria-label');
      if (aria) return aria.trim();
      const labelledBy = el.getAttribute('aria-labelledby');
      if (labelledBy) {
        const labelEl = document.getElementById(labelledBy);
        if (labelEl) return labelEl.textContent.trim();
      }
      if (el.id) {
        const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (lbl) return lbl.textContent.trim();
      }
      const title = el.getAttribute('title');
      const text = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (text) return text;
      const imgAlt = el.querySelector('img[alt]')?.getAttribute('alt');
      if (imgAlt) return imgAlt.trim();
      if (title) return title.trim();
      return '';
    };
    const roleMatches = (el, role) => {
      const explicit = el.getAttribute('role');
      if (explicit) return explicit === role;
      const tag = el.tagName.toLowerCase();
      if (role === 'button') return tag === 'button';
      if (role === 'link') return tag === 'a' && el.hasAttribute('href');
      if (role === 'textbox') return tag === 'textarea' || (tag === 'input' && (!el.type || el.type === 'text' || el.type === 'search'));
      if (role === 'spinbutton') return tag === 'input' && el.type === 'number';
      if (role === 'heading') return /^h[1-6]$/.test(tag);
      return false;
    };

    let matches = [];
    if (c.selector) {
      matches = Array.from(document.querySelectorAll(c.selector)).filter(isVisible);
    } else if (c.title) {
      matches = Array.from(document.querySelectorAll('[title]')).filter(
        (el) => isVisible(el) && el.getAttribute('title') === c.title
      );
    } else if (c.role) {
      matches = Array.from(document.querySelectorAll('*')).filter((el) => {
        if (!isVisible(el) || !roleMatches(el, c.role)) return false;
        if (!c.name) return true;
        const n = accessibleName(el);
        return n === c.name || n.includes(c.name);
      });
    } else if (c.text) {
      matches = Array.from(document.querySelectorAll('button, a, [role="menuitem"], [role="menuitemradio"], [role="switch"], label, div, span')).filter((el) => {
        if (!isVisible(el)) return false;
        const t = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
        return t === c.text;
      });
    }

    const el = matches[c.index];
    if (!el) return { found: false, matchCount: matches.length };
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const rect = el.getBoundingClientRect();
    return {
      found: true,
      matchCount: matches.length,
      tag: el.tagName.toLowerCase(),
      name: accessibleName(el),
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    };
  })()`)

  if (!found?.found) {
    throw new Error(`Target not found for ${JSON.stringify(criteria)} (matches=${found?.matchCount ?? 0})`)
  }
  return found
}

async function cmdGoto(flags, positionals) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const target = positionals[0]
  if (!target) throw new Error('Usage: goto <path-or-url>')
  const url = target.startsWith('http') ? target : `${session.url}${target.startsWith('/') ? '' : '/'}${target}`
  const cdp = await connectPage(session)
  try {
    await cdp.send('Page.navigate', { url })
    await sleep(500)
    const currentUrl = await cdp.eval('window.location.href')
    console.log(JSON.stringify({ url: currentUrl }))
  } finally {
    cdp.close()
  }
}

async function cmdClick(flags) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const cdp = await connectPage(session)
  try {
    let dialogHandled = null
    if (flags['accept-dialog'] || flags['dismiss-dialog']) {
      cdp.on('Page.javascriptDialogOpening', async (params) => {
        dialogHandled = { type: params.type, message: params.message, accepted: Boolean(flags['accept-dialog']) }
        await cdp.send('Page.handleJavaScriptDialog', {
          accept: Boolean(flags['accept-dialog']),
        })
      })
    }

    const target = await locateTarget(cdp, flags)
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: target.x,
      y: target.y,
    })
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: target.x,
      y: target.y,
      button: 'left',
      clickCount: 1,
    })
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: target.x,
      y: target.y,
      button: 'left',
      clickCount: 1,
    })
    await sleep(200)
    const currentUrl = await cdp.eval('window.location.href')
    console.log(JSON.stringify({ clicked: target, dialogHandled, url: currentUrl }))
  } finally {
    cdp.close()
  }
}

async function cmdHover(flags) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const cdp = await connectPage(session)
  try {
    const target = await locateTarget(cdp, flags)
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: target.x,
      y: target.y,
    })
    await sleep(100)
    console.log(JSON.stringify({ hovered: target }))
  } finally {
    cdp.close()
  }
}

async function cmdType(flags, positionals) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const text = positionals.join(' ')
  if (!text) throw new Error('Usage: type <text>')
  const cdp = await connectPage(session)
  try {
    await cdp.send('Input.insertText', { text })
    await sleep(150)
    console.log(JSON.stringify({ typed: text }))
  } finally {
    cdp.close()
  }
}

async function cmdFill(flags) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  if (!flags.selector || flags.value === undefined) {
    throw new Error('Usage: fill --selector <css> --value <val>')
  }
  const cdp = await connectPage(session)
  try {
    const target = await locateTarget(cdp, { selector: flags.selector })
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x: target.x,
      y: target.y,
      button: 'left',
      clickCount: 1,
    })
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: target.x,
      y: target.y,
      button: 'left',
      clickCount: 1,
    })
    await cdp.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(flags.selector)});
      if (el && typeof el.select === 'function') el.select();
    })()`)
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    })
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Backspace',
      code: 'Backspace',
      windowsVirtualKeyCode: 8,
    })
    await cdp.send('Input.insertText', { text: String(flags.value) })
    await sleep(150)
    console.log(JSON.stringify({ filled: flags.selector, value: String(flags.value) }))
  } finally {
    cdp.close()
  }
}

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
}

async function cmdPress(flags, positionals) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const combo = positionals[0]
  if (!combo) throw new Error('Usage: press <Key or Mod+Key>')
  const parts = combo.split('+')
  const mainKey = parts.pop()
  let modifiers = 0
  for (const mod of parts) {
    const m = mod.toLowerCase()
    if (m === 'alt') modifiers |= 1
    else if (m === 'ctrl' || m === 'control') modifiers |= 2
    else if (m === 'meta' || m === 'cmd') modifiers |= 4
    else if (m === 'shift') modifiers |= 8
  }
  const def = KEY_DEFS[mainKey] || {
    key: mainKey,
    code: mainKey.length === 1 ? `Key${mainKey.toUpperCase()}` : mainKey,
    keyCode: mainKey.toUpperCase().charCodeAt(0),
  }

  const cdp = await connectPage(session)
  try {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
      modifiers,
    })
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: def.key,
      code: def.code,
      windowsVirtualKeyCode: def.keyCode,
      modifiers,
    })
    await sleep(150)
    console.log(JSON.stringify({ pressed: combo }))
  } finally {
    cdp.close()
  }
}

async function cmdWait(flags) {
  if (flags.ms) {
    await sleep(Number(flags.ms))
    console.log(JSON.stringify({ waitedMs: Number(flags.ms) }))
    return
  }
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const timeout = flags.timeout ? Number(flags.timeout) : 10000
  const deadline = Date.now() + timeout
  const cdp = await connectPage(session)
  try {
    while (Date.now() < deadline) {
      if (flags.text) {
        const ok = await cdp.eval(
          `document.body.innerText.includes(${JSON.stringify(flags.text)})`,
        )
        if (ok) {
          console.log(JSON.stringify({ matchedText: flags.text }))
          return
        }
      } else if (flags.selector) {
        const ok = await cdp.eval(
          `Boolean(document.querySelector(${JSON.stringify(flags.selector)}))`,
        )
        if (ok) {
          console.log(JSON.stringify({ matchedSelector: flags.selector }))
          return
        }
      } else {
        throw new Error('Usage: wait (--text <t> | --selector <css> | --ms <n>)')
      }
      await sleep(150)
    }
    throw new Error(`Timed out waiting for ${flags.text || flags.selector}`)
  } finally {
    cdp.close()
  }
}

async function cmdSnapshot(flags) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const outPath = flags.path ? path.resolve(flags.path) : null
  const cdp = await connectPage(session)
  try {
    await cdp.send('Accessibility.enable')
    const url = await cdp.eval('window.location.href')
    const title = await cdp.eval('document.title')
    const { nodes } = await cdp.send('Accessibility.getFullAXTree')
    const byId = new Map(nodes.map((n) => [n.nodeId, n]))
    const lines = [`# URL: ${url}`, `# Title: ${title}`, '']

    const walk = (nodeId, depth) => {
      const node = byId.get(nodeId)
      if (!node) return
      const role = node.role?.value || ''
      const name = node.name?.value || ''
      const value = node.value?.value
      const skip = node.ignored || role === 'none' || role === 'generic' || role === 'InlineTextBox'
      if (!skip && (role !== 'StaticText' || name.trim())) {
        const indent = '  '.repeat(depth)
        const parts = [role]
        if (name) parts.push(JSON.stringify(name))
        if (value !== undefined && value !== '') parts.push(`value=${JSON.stringify(value)}`)
        lines.push(`${indent}- ${parts.join(' ')}`)
      }
      const nextDepth = skip ? depth : depth + 1
      for (const childId of node.childIds || []) {
        walk(childId, nextDepth)
      }
    }
    if (nodes[0]) walk(nodes[0].nodeId, 0)
    const content = lines.join('\n') + '\n'
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, content, 'utf8')
      console.log(JSON.stringify({ snapshot: outPath, lines: lines.length, url }))
    } else {
      process.stdout.write(content)
    }
  } finally {
    cdp.close()
  }
}

async function cmdScreenshot(flags) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  if (!flags.path) throw new Error('Usage: screenshot --path <file>')
  const outPath = path.resolve(flags.path)
  const cdp = await connectPage(session)
  try {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, Buffer.from(data, 'base64'))
    console.log(JSON.stringify({ screenshot: outPath }))
  } finally {
    cdp.close()
  }
}

async function cmdInspect(flags) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  const cdp = await connectPage(session)
  try {
    const info = await cdp.eval(`(() => {
      const cells = Array.from(document.querySelectorAll('[data-page="0"] [data-index]:not([data-pinyin])'))
        .filter((el) => Number(el.dataset.index) >= 0)
        .map((el) => ({ index: Number(el.dataset.index), text: (el.innerText || '').trim() }));
      const pinyin = Array.from(document.querySelectorAll('[data-page="0"] [data-pinyin]'))
        .map((el) => ({ index: Number(el.dataset.index), text: (el.innerText || '').trim() }));
      let storage = null;
      try {
        const raw = localStorage.getItem('multi-project-piece-table');
        if (raw) {
          const parsed = JSON.parse(raw);
          storage = {
            activeId: parsed.state?.activeId ?? null,
            projectCount: parsed.state?.projectCount ?? 0,
            projects: (parsed.state?.projects || []).map((p) => ({
              id: p.id,
              title: p.title,
              text: p.pt?.original ?? '',
              script: p.doc?.script ?? null,
              layout: p.doc?.layout ?? null,
              writingMode: p.doc?.writingMode ?? null,
              showPinyin: p.doc?.showPinyin ?? null,
              pinyinMode: p.doc?.pinyinMode ?? null,
              hskLevel: p.doc?.hskLevel ?? null,
              pickedReadings: p.pickedReadings ?? null,
            })),
          };
        }
      } catch (e) {
        storage = { parseError: String(e) };
      }
      return {
        url: window.location.href,
        title: document.title,
        renderedChars: cells.map((c) => c.text).join(''),
        renderedPinyin: pinyin,
        storage,
        browserErrors: window.__phoneticAidVerifyErrors || [],
      };
    })()`)
    console.log(JSON.stringify(info, null, 2))
  } finally {
    cdp.close()
  }
}

async function killTree(pid) {
  if (!pidAlive(pid)) return
  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {}
  }
  for (let i = 0; i < 20; i++) {
    if (!pidAlive(pid)) return
    await sleep(100)
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
}

async function cmdCleanup(flags) {
  const stateDir = resolveStateDir(flags)
  const session = readSession(stateDir)
  await killTree(session.chromePid)
  await killTree(session.vitePid)

  fs.rmSync(stateDir, { recursive: true, force: true })
  if (fs.existsSync(DEFAULT_STATE_POINTER)) {
    const saved = fs.readFileSync(DEFAULT_STATE_POINTER, 'utf8').trim()
    if (saved === stateDir) fs.rmSync(DEFAULT_STATE_POINTER, { force: true })
  }

  console.log(
    JSON.stringify({
      cleanedStateDir: stateDir,
      killedVitePid: session.vitePid,
      killedChromePid: session.chromePid,
      preservedEvidenceDir: session.evidenceDir,
      evidenceExists: fs.existsSync(session.evidenceDir),
    }),
  )
}

async function main() {
  const { cmd, flags, positionals } = parseArgs(process.argv.slice(2))
  switch (cmd) {
    case 'launch':
      await cmdLaunch(flags)
      break
    case 'doctor':
      await cmdDoctor(flags)
      break
    case 'goto':
      await cmdGoto(flags, positionals)
      break
    case 'click':
      await cmdClick(flags)
      break
    case 'hover':
      await cmdHover(flags)
      break
    case 'type':
      await cmdType(flags, positionals)
      break
    case 'fill':
      await cmdFill(flags)
      break
    case 'press':
      await cmdPress(flags, positionals)
      break
    case 'wait':
      await cmdWait(flags)
      break
    case 'snapshot':
      await cmdSnapshot(flags)
      break
    case 'screenshot':
      await cmdScreenshot(flags)
      break
    case 'inspect':
      await cmdInspect(flags)
      break
    case 'cleanup':
      await cmdCleanup(flags)
      break
    default:
      console.error(
        'Usage: verify-phoneticaid.mjs <launch|doctor|goto|click|hover|type|fill|press|wait|snapshot|screenshot|inspect|cleanup> [options]',
      )
      process.exit(2)
  }
}

main().catch((err) => {
  console.error(err.message || err)
  process.exit(1)
})
