// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KaraokePlayer } from '@/components/karaoke-player'
import { KaraokeView } from '@/components/karaoke-view'
import { parseLexicon, useLexiconStore } from '@/lib/hsk'
import { createPieceTable } from '@/lib/piece-table'
import { useScriptStore } from '@/lib/script'
import {
  generateShareToken,
  readProjectShare,
  readSharedProject,
  toSharedProjectData,
  writeProjectShare,
} from '@/lib/share/core'
import { getSharedProject } from '@/lib/share/functions'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import type { ProjectSource, TranscriptSegment } from '@/lib/transcribe/types'
import { getAnalysis } from '@/lib/words'
import { SharedKaraokePage } from '@/routes/share.$token'

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (opts: unknown) => opts,
}))

vi.mock('@/lib/share/functions', () => ({
  getProjectShare: vi.fn(),
  setProjectShare: vi.fn(),
  getSharedProject: vi.fn(),
}))

interface FakeProjectRow {
  userId: string
  id: string
  deleted: number
  data: string | null
}

interface FakeShareRow {
  token: string
  userId: string
  projectId: string
  createdAt: number
}

// Minimal in-memory D1 double supporting the exact SQL statements in share/core.ts
function createFakeD1() {
  const projects = new Map<string, FakeProjectRow>()
  const sharesByToken = new Map<string, FakeShareRow>()

  const projectKey = (userId: string, id: string) => `${userId}\0${id}`

  const exec = (sql: string, params: Array<unknown>) => {
    const normalized = sql.replace(/\s+/g, ' ').trim().toLowerCase()

    if (
      normalized ===
      'select token from project_share where user_id = ?1 and project_id = ?2'
    ) {
      const [userId, projectId] = params as [string, string]
      for (const row of sharesByToken.values()) {
        if (row.userId === userId && row.projectId === projectId) {
          return { token: row.token }
        }
      }
      return null
    }

    if (
      normalized ===
      'delete from project_share where user_id = ?1 and project_id = ?2'
    ) {
      const [userId, projectId] = params as [string, string]
      let changes = 0
      for (const [token, row] of sharesByToken) {
        if (row.userId === userId && row.projectId === projectId) {
          sharesByToken.delete(token)
          changes++
        }
      }
      return { success: true, meta: { changes } }
    }

    if (
      normalized.startsWith(
        'insert into project_share (token, user_id, project_id, created_at)',
      )
    ) {
      const [token, userId, projectId, createdAt] = params as [
        string,
        string,
        string,
        number,
      ]
      for (const existing of sharesByToken.values()) {
        if (existing.userId === userId && existing.projectId === projectId) {
          throw new Error('UNIQUE constraint failed: project_share')
        }
      }
      sharesByToken.set(token, { token, userId, projectId, createdAt })
      return { success: true, meta: { changes: 1 } }
    }

    if (
      normalized.startsWith('select p.data from project_share s join project p')
    ) {
      const [token] = params as [string]
      const share = sharesByToken.get(token)
      if (!share) return null
      const project = projects.get(projectKey(share.userId, share.projectId))
      if (!project || project.deleted !== 0) return null
      return { data: project.data }
    }

    throw new Error(`Unexpected SQL in fake D1: ${sql}`)
  }

  const db = {
    prepare(sql: string) {
      let bound: Array<unknown> = []
      const stmt = {
        bind(...args: Array<unknown>) {
          bound = args
          return stmt
        },
        async first<T>() {
          return exec(sql, bound) as T | null
        },
        async run() {
          return exec(sql, bound)
        },
        _exec() {
          return exec(sql, bound)
        },
      }
      return stmt
    },
    async batch(statements: Array<{ _exec: () => unknown }>) {
      return statements.map((s) => s._exec())
    },
  } as unknown as D1Database

  return {
    db,
    putProject(row: FakeProjectRow) {
      projects.set(projectKey(row.userId, row.id), row)
    },
  }
}

const youtubeSource = (
  segments: Array<TranscriptSegment> = [
    { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
    { startMs: 4000, endMs: 7000, charStart: 5, charEnd: 9 },
  ],
): ProjectSource & { kind: 'youtube'; videoId: string } => ({
  kind: 'youtube',
  videoId: 'dQw4w9WgXcQ',
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  language: 'zh',
  method: 'captions',
  segments,
})

function flushMicrotasks() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0))
}

describe('share tokens and D1 share operations', () => {
  it('generates 128-bit base64url tokens', () => {
    const a = generateShareToken()
    const b = generateShareToken()
    expect(a).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(b).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(a).not.toBe(b)
  })

  it('rotates tokens across on/off/on and invalidates old tokens immediately', async () => {
    const { db, putProject } = createFakeD1()
    putProject({
      userId: 'user-1',
      id: 'proj-1',
      deleted: 0,
      data: JSON.stringify({
        title: 'Moon Song',
        text: '月亮代表我的心',
        doc: { showPinyin: true, script: 'original' },
        source: youtubeSource(),
      }),
    })

    expect(await readProjectShare(db, 'user-1', 'proj-1')).toBeNull()

    const token1 = await writeProjectShare(db, 'user-1', 'proj-1', true, 1000)
    expect(token1).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(await readProjectShare(db, 'user-1', 'proj-1')).toBe(token1)

    const loaded1 = await readSharedProject(db, token1!)
    expect(loaded1.ok).toBe(true)
    if (loaded1.ok) {
      expect(loaded1.project.title).toBe('Moon Song')
      expect(loaded1.project.text).toBe('月亮代表我的心')
    }

    // Live link reflects updates to the owner's synced project row
    putProject({
      userId: 'user-1',
      id: 'proj-1',
      deleted: 0,
      data: JSON.stringify({
        title: 'Moon Song v2',
        text: '你问我爱你有多深',
        doc: { showPinyin: true },
        source: youtubeSource(),
      }),
    })
    const loadedUpdated = await readSharedProject(db, token1!)
    expect(loadedUpdated.ok).toBe(true)
    if (loadedUpdated.ok) {
      expect(loadedUpdated.project.title).toBe('Moon Song v2')
      expect(loadedUpdated.project.text).toBe('你问我爱你有多深')
    }

    // Turning share off invalidates the old link
    const disabled = await writeProjectShare(db, 'user-1', 'proj-1', false)
    expect(disabled).toBeNull()
    expect(await readProjectShare(db, 'user-1', 'proj-1')).toBeNull()
    expect(await readSharedProject(db, token1!)).toEqual({
      ok: false,
      error: 'not-found',
    })

    // Turning share back on creates a fresh token; the old token stays invalid
    const token2 = await writeProjectShare(db, 'user-1', 'proj-1', true, 2000)
    expect(token2).toMatch(/^[A-Za-z0-9_-]{22}$/)
    expect(token2).not.toBe(token1)
    expect(await readSharedProject(db, token1!)).toEqual({
      ok: false,
      error: 'not-found',
    })
    const loaded2 = await readSharedProject(db, token2!)
    expect(loaded2.ok).toBe(true)
  })

  it('strips private fields and rejects deleted or non-karaoke projects', async () => {
    const { db, putProject } = createFakeD1()
    const rawWithPrivate = JSON.stringify({
      title: 'Private Test',
      text: '你好世界',
      styles: [{ start: 0, end: 2, underline: true }],
      doc: { showPinyin: true, pinyinPosition: 'top' },
      readings: { '0': 'nǐ' },
      pickedReadings: { '1': 'hǎo' },
      source: youtubeSource(),
      importJob: {
        jobId: 'job-secret',
        status: 'done',
        sourceKind: 'youtube',
        createdAt: 1,
        updatedAt: 2,
      },
      tags: ['private-tag'],
      archived: true,
      userId: 'user-secret',
      email: 'owner@example.com',
    })

    putProject({
      userId: 'user-1',
      id: 'proj-private',
      deleted: 0,
      data: rawWithPrivate,
    })
    const token = await writeProjectShare(db, 'user-1', 'proj-private', true)
    const res = await readSharedProject(db, token!)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(Object.keys(res.project).sort()).toEqual([
        'doc',
        'pickedReadings',
        'readings',
        'source',
        'styles',
        'text',
        'title',
      ])
      expect('importJob' in res.project).toBe(false)
      expect('tags' in res.project).toBe(false)
      expect('archived' in res.project).toBe(false)
      expect('userId' in res.project).toBe(false)
      expect('email' in res.project).toBe(false)
    }

    // Deleted project returns not-found
    putProject({
      userId: 'user-1',
      id: 'proj-private',
      deleted: 1,
      data: rawWithPrivate,
    })
    expect(await readSharedProject(db, token!)).toEqual({
      ok: false,
      error: 'not-found',
    })

    // Non-YouTube source returns null / not-found
    expect(
      toSharedProjectData(
        JSON.stringify({
          title: 'Audio Only',
          text: '你好',
          doc: {},
          source: { kind: 'audio', language: 'zh', method: 'asr' },
        }),
      ),
    ).toBeNull()
    expect(
      toSharedProjectData(
        JSON.stringify({ title: 'No Source', text: '你好', doc: {} }),
      ),
    ).toBeNull()
  })
})

describe('Karaoke view mode and SharedKaraokePage', () => {
  const origLexicon = useLexiconStore.getState().lexicon
  const origConverters = useScriptStore.getState().converters

  beforeEach(() => {
    vi.clearAllMocks()
    useKaraokeStore.getState().exit()
    useReadingsStore.getState().setPicking(null)
    useDocumentStore.setState(defaultDocumentState())
    useProjectsStore.setState({
      projectCount: 0,
      projects: [],
      activeId: '',
      deleted: {},
    })
  })

  afterEach(() => {
    useLexiconStore.setState({ lexicon: origLexicon })
    useScriptStore.setState({ converters: origConverters })
    useKaraokeStore.getState().exit()
  })

  it('hides all editing controls in KaraokeView and KaraokePlayer when mode is view', () => {
    const project: Project = {
      id: 'p-view',
      title: 'View Mode Song',
      pt: createPieceTable('你好世界\n今天天气'),
      doc: defaultDocumentState(),
      source: youtubeSource(),
      lastUpdated: 1,
    }
    const lexicon = parseLexicon('你好\tnǐ hǎo\t1\n世界\tshì jiè\t1\n')
    const doc = {
      ...useDocumentStore.getState(),
      showPinyin: true,
      pinyinMode: 'all' as const,
    }

    // Even if timingEdit is toggled on in the store, mode="view" stays read-only
    useKaraokeStore.setState({ timingEdit: true })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      act(() => {
        root.render(
          createElement(
            'div',
            null,
            createElement(KaraokeView, {
              project,
              document: doc,
              analysis: getAnalysis(project.pt, lexicon),
              display: null,
              activeSegmentIndex: 0,
              mode: 'view',
            }),
            createElement(KaraokePlayer, {
              project,
              activeSegmentIndex: 0,
              mode: 'view',
            }),
          ),
        )
      })

      expect(host.querySelector('[data-karaoke-timing]')).toBeNull()
      expect(host.querySelector('[data-karaoke-sync-controls]')).toBeNull()
      expect(
        host.querySelector('button[aria-label="Edit line timing"]'),
      ).toBeNull()
      expect(
        host.querySelector('button[aria-label="Exit karaoke mode"]'),
      ).toBeNull()
      expect(
        host.querySelector(
          'button[aria-label="Add music marker after this line"]',
        ),
      ).toBeNull()

      // Playback, speed, follow, text size and video toggle remain
      expect(host.querySelector('button[aria-label="Play"]')).not.toBeNull()
      expect(
        host.querySelector('button[aria-label="Playback speed 1x"]'),
      ).not.toBeNull()
      expect(
        host.querySelector('button[aria-label="Auto-follow active line"]'),
      ).not.toBeNull()
      expect(
        host.querySelector('button[aria-label="Text size"]'),
      ).not.toBeNull()
      expect(
        host.querySelector('button[aria-label="Hide video"]'),
      ).not.toBeNull()

      // Clicking pinyin in view mode does not open the reading picker
      const firstPinyin = host.querySelector<HTMLElement>(
        '[data-karaoke-pinyin="0"]',
      )!
      act(() => firstPinyin.click())
      expect(useReadingsStore.getState().picking).toBeNull()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('renders a shared project read-only without mutating projects store, toggles pinyin/script, and restores doc state on unmount', async () => {
    const owned = useProjectsStore.getState().addProject({
      title: 'My Own Project',
      text: '自己',
    })
    useDocumentStore.setState({
      ...defaultDocumentState(),
      showPinyin: false,
      script: 'original',
    })
    useScriptStore.setState({
      converters: {
        simplified: (t) => t.replace('體', '体'),
        traditional: (t) => t.replace('体', '體'),
      },
    })

    vi.mocked(getSharedProject).mockResolvedValue({
      ok: true,
      project: {
        title: 'Shared Song',
        text: '体验一下\n今天天气',
        doc: { showPinyin: true, pinyinMode: 'all', script: 'simplified' },
        source: youtubeSource(),
      },
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(createElement(SharedKaraokePage, { token: 'abc123' }))
        await flushMicrotasks()
      })

      expect(host.textContent).toContain('Shared Song')
      expect(host.textContent).toContain('体')
      // Projects store was NOT touched
      expect(useProjectsStore.getState().projects).toHaveLength(1)
      expect(useProjectsStore.getState().projects[0].id).toBe(owned.id)

      // Toggle pinyin off via header button
      const pinyinBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Hide pinyin"]',
      )!
      expect(pinyinBtn).not.toBeNull()
      act(() => pinyinBtn.click())
      expect(useDocumentStore.getState().showPinyin).toBe(false)
      expect(useProjectsStore.getState().projects[0].doc.showPinyin).toBe(true)

      // Toggle Traditional script
      const tradBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Traditional"]',
      )!
      act(() => tradBtn.click())
      expect(useDocumentStore.getState().script).toBe('traditional')
      expect(host.textContent).toContain('體')
    } finally {
      act(() => root.unmount())
      host.remove()
    }

    // Restores previous document state on unmount
    expect(useDocumentStore.getState().showPinyin).toBe(false)
    expect(useDocumentStore.getState().script).toBe('original')
  })

  it('shows a friendly unavailable state when the share token is not found', async () => {
    vi.mocked(getSharedProject).mockResolvedValue({
      ok: false,
      error: 'not-found',
    })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(createElement(SharedKaraokePage, { token: 'missing' }))
        await flushMicrotasks()
      })

      expect(host.textContent).toContain("This link isn't available")
      expect(host.querySelector('[data-karaoke-view]')).toBeNull()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})
