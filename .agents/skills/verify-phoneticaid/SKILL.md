---
name: verify-phoneticaid
description: Drive the real PhoneticAid web application (TanStack Start + React 19 + Cloudflare Vite dev runtime) in headless Google Chrome via CDP to prove UI, editor, pinyin, dictionary, layout, and local persistence behavior. Use whenever verifying user-facing changes, refactors, or bug fixes in phoneticaid-v2.
---

# Verify PhoneticAid

PhoneticAid is a browser-first Chinese reading and phonetic-aid document editor served by Vite 8 + TanStack Start + `@cloudflare/vite-plugin`. Client projects, piece-table text, document layout settings, and picked readings persist in browser `localStorage` (`multi-project-piece-table`), while static lexicon/dictionary assets are served from `public/hsk/` and `public/dict/`.

All verification runs use the zero-dependency helper script [verify-phoneticaid.mjs](./scripts/verify-phoneticaid.mjs) (requires Node 22+; the script auto-adds `~/.nvm/versions/node/v22+` and `~/Library/pnpm` to `PATH` when launching Vite, and you should invoke the script itself with Node 22+).

Before driving any feature, read the maintained feature index in [features/README.md](./features/README.md) and follow the matching feature recipe.

## Launch

Ensure Node 22+ is active on `PATH`, then launch an isolated Vite dev server and headless Google Chrome session:

```bash
export PATH="$HOME/.nvm/versions/node/v24.15.0/bin:$HOME/Library/pnpm:$PATH"
DRIVER=".agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs"
"$DRIVER" launch
```

- **What `launch` does:** picks an ephemeral localhost port (`127.0.0.1:<port>`), creates a disposable runtime directory (`/tmp/phoneticaid-verify-<runId>`) with a fresh Chrome `--user-data-dir`, creates a separate evidence directory (`/tmp/phoneticaid-evidence-<runId>`), starts `pnpm exec vite dev --host 127.0.0.1 --port <port> --strictPort`, and starts headless Google Chrome with `--remote-debugging-port=0`.
- **Ready condition:** `launch` does not return until:
  1. `GET /` returns HTTP 200,
  2. `GET /hsk/words.txt` and `GET /dict/readings.txt` return HTTP 200 (so word segmentation and pinyin lookup are actually usable), and
  3. The client hydrates `/` (`PhoneticAid` and the `Projects` heading render).
- **Custom paths/port:** pass `--port <n> --state-dir <dir> --evidence-dir <dir>` to isolate parallel runs explicitly.
- **Isolation note:** browser state (`localStorage`, Chrome profile, Vite port, CDP port) is completely isolated per run. However, `@cloudflare/vite-plugin` shares the repo's `.wrangler/state` directory for local D1/Durable Objects and uses remote Workers AI when `.env` / Wrangler auth is present. Do not run concurrent authenticated sync tests against the same checkout, and do not touch signed-in user accounts during automated verification.
- **Teardown:** always run `"$DRIVER" cleanup` (or `"$DRIVER" cleanup --state-dir <dir>`) when finished, even after a failed run.

## Doctor

Run this read-only health check immediately after `launch` and whenever anything looks wrong:

```bash
"$DRIVER" doctor
```

`doctor` verifies:
- Both the recorded `vitePid` and `chromePid` from `session.json` are alive.
- `GET <url>/` returns HTTP 200 with `<title>PhoneticAid</title>` and `GET <url>/hsk/words.txt` returns HTTP 200.
- The Chrome CDP page target is reachable and reports its current `window.location.href`.
- The current `git rev-parse --short HEAD` matches the `gitRev` recorded when the server launched.
- Lists any captured `window` errors, unhandled rejections, or `console.error` calls (`browserErrors`).

If `doctor` exits non-zero, stop, inspect `<stateDir>/vite.log` and `<stateDir>/chrome.log`, run `cleanup`, and fix the cause before re-launching.

## Drive

Drive the app through real pointer and keyboard events via `verify-phoneticaid.mjs`. Prefer accessible roles/names, `title` attributes, and stable `data-*` handles over coordinates:

- **Buttons & links by ARIA role/name:**
  - `"$DRIVER" click --role button --name "New project"`
  - `"$DRIVER" click --role link --name "Untitled #1"`
  - `"$DRIVER" click --role button --name "Settings"` / `"Translations"`
- **Icon buttons by `title` attribute:**
  - `"$DRIVER" click --title "All projects"`
  - `"$DRIVER" click --title "Switch project"`
  - `"$DRIVER" click --title "Hide settings"` / `"Show settings"`
  - `"$DRIVER" click --title "Undo"` / `"Redo"`
  - `"$DRIVER" click --title "More"` (project card overflow menu)
- **Dropdown menu items:**
  - `"$DRIVER" click --role menuitem --name "Duplicate"`
  - `"$DRIVER" click --role menuitem --name "Delete project" --accept-dialog`
  - `"$DRIVER" click --role menuitemradio --name "Traditional"`
- **Editor canvas, characters, and pinyin:**
  - On a newly opened blank project, the hidden editor `<textarea>` is auto-focused at cell `(0, 0)` (index `0`); you can also click the first cell (`[data-page="0"] [data-index="-1"]` at `--index 0`) to place the caret at column 0 (clicking the center of `[data-grid]` pads spaces to that column).
  - Insert Chinese or ASCII text through the real hidden `<textarea>` input path: `"$DRIVER" type "你好世界"`
  - Press keys: `"$DRIVER" press Backspace`, `"$DRIVER" press Enter`, `"$DRIVER" press Escape`
  - Hover a character cell to trigger hidden-pinyin reveal & CC-CEDICT dictionary card (note 300ms hover delay):
    `"$DRIVER" hover --selector '[data-page="0"] [data-index="0"]:not([data-pinyin])'` followed by `"$DRIVER" wait --ms 450`
  - Click a character's pinyin to open `ReadingPicker`:
    `"$DRIVER" click --selector '[data-page="0"] [data-pinyin][data-index="0"]'`
- **Switches & inputs:**
  - Toggle switches by `id`: `"$DRIVER" click --selector '#word-groups'`, `"$DRIVER" click --selector '#dictionary'`
  - Fill inline inputs (such as the editable project title after clicking the title button):
    `"$DRIVER" fill --selector 'header input[type="text"]' --value "HSK Practice"` then `"$DRIVER" press Enter`

Never mutate Zustand stores or `localStorage` directly to fake user actions.

## Evidence

Store all proof artifacts in the run's `evidenceDir` (printed by `launch` and `doctor`, e.g. `/tmp/phoneticaid-evidence-<runId>/<feature>/`).

Proof standards for PhoneticAid:
1. **Before/action/after:** capture the action and resulting state, not only a final screen.
2. **UI proof:** include both an ARIA tree snapshot (`snapshot --aria --path <evidenceDir>/<feature>/<step>.aria.txt`) and a PNG screenshot (`screenshot --path <evidenceDir>/<feature>/<step>.png`) with the app header/identity visible.
3. **Persistence & DOM proof:** run `inspect` to capture `renderedChars`, `renderedPinyin`, `storage` (`localStorage['multi-project-piece-table']`), and `browserErrors: []`, and for persistence checks reload the page (`goto` or navigate back to `/` and reopen) before re-inspecting.
4. **No silent errors:** verify `browserErrors` in `inspect` / `doctor` is empty.
5. **External boundaries:** AI translation (`Translations` tab) and `AI readings` (`Check`) call server functions backed by Workers AI / OpenAI / Gemini / DeepL; do not mock them silently or report them verified when credentials/remote bindings are absent — report the unmet precondition honestly.

## Cleanup

Tear down the processes and scratch profile created by the run:

```bash
"$DRIVER" cleanup
```

Or pass `--state-dir <stateDir>` when multiple runs exist.

- Kills **only** the exact `chromePid` and `vitePid` recorded in `<stateDir>/session.json` (never `pkill` or kill by process name).
- Deletes `<stateDir>` (including `chrome-profile/`, `vite.log`, `chrome.log`, and `session.json`).
- **Never deletes `evidenceDir`**: confirm proof artifacts still exist in `evidenceDir` after `cleanup` finishes.

## Helpers

All commands run through the single executable Node 22+ script [verify-phoneticaid.mjs](./scripts/verify-phoneticaid.mjs):

```bash
DRIVER=".agents/skills/verify-phoneticaid/scripts/verify-phoneticaid.mjs"
"$DRIVER" launch [--port <n>] [--state-dir <dir>] [--evidence-dir <dir>]
"$DRIVER" doctor [--state-dir <dir>]
"$DRIVER" goto <path-or-url> [--state-dir <dir>]
"$DRIVER" click (--role <r> --name <n> | --title <t> | --text <t> | --selector <css>) [--index <n>] [--accept-dialog | --dismiss-dialog]
"$DRIVER" hover (--selector <css> | --role <r> --name <n> | --text <t>) [--index <n>]
"$DRIVER" type <text>
"$DRIVER" fill --selector <css> --value <val>
"$DRIVER" press <Key|Mod+Key>
"$DRIVER" wait (--text <t> | --selector <css> | --ms <n>) [--timeout <ms>]
"$DRIVER" snapshot --aria --path <file>
"$DRIVER" screenshot --path <file>
"$DRIVER" inspect
"$DRIVER" cleanup [--state-dir <dir>]
```
