// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  createPieceTable,
  extractStyleRuns,
  formatRange,
  getText,
} from '@/lib/piece-table'
import { sync } from '@/lib/sync/functions'
import { useSyncStore } from '@/lib/stores/sync-store'
import { parseLexicon, useLexiconStore } from '@/lib/hsk'
import { useCursorStore } from '@/lib/stores/cursor-store'
import { useCameraStore } from '@/lib/stores/camera-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { deleteAtCursor, insertAtCursor } from '@/lib/stores/piece-table-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { pickReading, useReadingsStore } from '@/lib/stores/readings-store'
import { defaultDocumentState } from '@/lib/stores/document-store'
import { chooseReadings } from '@/lib/translate/functions'

vi.mock('@/lib/translate/functions', () => ({ chooseReadings: vi.fn() }))
vi.mock('@/lib/sync/functions', () => ({ sync: vi.fn() }))

beforeEach(() => vi.clearAllMocks())

const projects = () => useProjectsStore.getState()
const history = () => useHistoryStore.getState()
const text = () => getText(projects().getActiveProject().pt)
const type = (s: string) => {
  for (const ch of s) insertAtCursor(ch)
}

const project = (id: string, content: string): Project => ({
  id,
  title: id,
  pt: {
    original: content,
    add: '',
    pieces: content
      ? [{ buffer: 'original', start: 0, length: content.length }]
      : [],
  },
  doc: defaultDocumentState(),
  lastUpdated: 1,
})

function reset(...list: Project[]) {
  useHistoryStore.setState({ past: [], future: [], inactive: {} })
  useProjectsStore.setState({ projects: list, activeId: '', deleted: {} })
  if (list[0]) projects().setActiveProject(list[0].id)
  useCursorStore.getState().reset()
}

describe('getActiveProject', () => {
  it('makes no project when there is none', () => {
    reset()
    const before = projects()
    const active = projects().getActiveProject()
    expect(projects()).toBe(before)
    expect(projects().projects).toEqual([])
    expect(projects().activeId).toBe('')
    expect(getText(active.pt)).toBe('')
    // the same object each time, as React needs of a snapshot
    expect(projects().getActiveProject()).toBe(active)
  })

  it('ignores edits while no project is active', () => {
    reset()
    type('a')
    deleteAtCursor(1)
    expect(projects().projects).toEqual([])
    expect(text()).toBe('')
    expect(history().past).toEqual([])
    expect(useCursorStore.getState().index).toBe(0)
  })
})

describe('deleting the active project', () => {
  it('switches to the most recently updated one', () => {
    const a = project('a', 'A')
    const b = { ...project('b', 'B'), lastUpdated: 5 }
    const c = { ...project('c', 'C'), lastUpdated: 3 }
    reset(a, b, c)
    projects().deleteProject('a')
    expect(projects().activeId).toBe('b')
  })

  it('leaves none active once the last is gone', () => {
    reset(project('a', 'A'))
    projects().deleteProject('a')
    expect(projects().activeId).toBe('')
    expect(text()).toBe('')
  })
})

describe('typing and undo', () => {
  it('undoes and redoes each keystroke', () => {
    reset(project('a', ''))
    type('abc')
    expect(text()).toBe('abc')
    history().undo()
    history().undo()
    expect(text()).toBe('a')
    type('X')
    expect(text()).toBe('aX')
    history().undo()
    history().undo()
    expect(text()).toBe('')
    history().redo()
    history().redo()
    expect(text()).toBe('aX')
  })

  it('keeps the other projects as they were', () => {
    const b = project('b', 'other')
    reset(project('a', ''), b)
    type('abc')
    expect(projects().projects[1]).toBe(b)
  })
})

describe('history', () => {
  const action = () => ({ undo: vi.fn(), redo: vi.fn() })

  it('leaves the lists it had alone on undo and redo', () => {
    reset()
    const [first, second] = [action(), action()]
    history().push(first)
    history().push(second)
    const past = history().past
    history().undo()
    expect(second.undo).toHaveBeenCalledOnce()
    expect(past).toEqual([first, second])
    expect(history().past).toEqual([first])

    const future = history().future
    history().redo()
    expect(second.redo).toHaveBeenCalledOnce()
    expect(future).toEqual([second])
    expect(history().future).toEqual([])
    expect(history().past).toEqual([first, second])
  })

  it('keeps the latest 500 edits', () => {
    reset()
    const actions = Array.from({ length: 600 }, action)
    for (const a of actions) history().push(a)
    expect(history().past).toHaveLength(500)
    expect(history().past[0]).toBe(actions[100])
    expect(history().past.at(-1)).toBe(actions[599])
  })
})

describe('applySynced', () => {
  it("forgets the undo history of a project it replaces that isn't active", () => {
    reset(project('a', ''), project('b', ''))
    projects().setActiveProject('b')
    type('local')
    projects().setActiveProject('a')
    expect(history().inactive.b?.past).toHaveLength(5)

    projects().applySynced([
      {
        id: 'b',
        updatedAt: Date.now() + 1000,
        deleted: false,
        data: { title: 'b', text: 'remote', doc: {} },
      },
    ])
    projects().setActiveProject('b')
    expect(text()).toBe('remote')
    history().undo()
    expect(text()).toBe('remote')
  })

  it('reconstructs styles on sync and keeps legacy plain and bold projects compatible', () => {
    reset(project('a', ''))
    projects().applySynced([
      {
        id: 'styled',
        updatedAt: Date.now() + 1000,
        deleted: false,
        data: {
          title: 'Styled',
          text: '你好世界',
          styles: [
            {
              start: 0,
              end: 2,
              underline: true,
              dot: true,
              color: 'blue',
              highlight: 'yellow',
            },
          ],
          doc: {},
        },
      },
      {
        id: 'legacy-bold',
        updatedAt: Date.now() + 1000,
        deleted: false,
        data: {
          title: 'Legacy Bold',
          text: '你好世界',
          styles: [
            { start: 0, end: 2, bold: true, color: 'red' },
          ] as unknown as NonNullable<
            Parameters<
              ReturnType<typeof projects>['applySynced']
            >[0][number]['data']
          >['styles'],
          doc: {},
        },
      },
      {
        id: 'plain',
        updatedAt: Date.now() + 1000,
        deleted: false,
        data: {
          title: 'Plain',
          text: '普通文本',
          doc: {},
        },
      },
    ])

    const styled = projects().projects.find((p) => p.id === 'styled')!
    const legacyBold = projects().projects.find((p) => p.id === 'legacy-bold')!
    const plain = projects().projects.find((p) => p.id === 'plain')!
    expect(extractStyleRuns(styled.pt)).toEqual([
      {
        start: 0,
        end: 2,
        underline: true,
        dot: true,
        color: 'blue',
        highlight: 'yellow',
      },
    ])
    expect(extractStyleRuns(legacyBold.pt)).toEqual([
      { start: 0, end: 2, color: 'red' },
    ])
    expect(extractStyleRuns(plain.pt)).toEqual([])
  })

  it('heals stripped styles at equal timestamps without triggering a second update', () => {
    const local = {
      ...project('p', '你好世界'),
      pt: createPieceTable('你好世界', [{ start: 0, end: 2, color: 'blue' }]),
      lastUpdated: 5000,
    }
    reset(local)

    const remote = {
      id: 'p',
      updatedAt: 5000,
      deleted: false,
      data: {
        title: 'p',
        text: '你好世界',
        styles: [
          {
            start: 0,
            end: 2,
            underline: true,
            dot: true,
            color: 'blue' as const,
            highlight: 'yellow' as const,
          },
        ],
        doc: {},
      },
    }

    const listener = vi.fn()
    const unsubscribe = useProjectsStore.subscribe(listener)
    try {
      projects().applySynced([remote])
      const healed = projects().getActiveProject()
      expect(healed.lastUpdated).toBe(5000)
      expect(extractStyleRuns(healed.pt)).toEqual([
        {
          start: 0,
          end: 2,
          underline: true,
          dot: true,
          color: 'blue',
          highlight: 'yellow',
        },
      ])
      expect(listener).toHaveBeenCalledTimes(1)

      // Applying the same payload again is a no-op (no sync loop)
      listener.mockClear()
      projects().applySynced([remote])
      expect(listener).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it('still ignores older remote styles when local lastUpdated is strictly newer', () => {
    const local = {
      ...project('p', '你好世界'),
      pt: createPieceTable('你好世界', [{ start: 0, end: 2, color: 'red' }]),
      lastUpdated: 5001,
    }
    reset(local)

    projects().applySynced([
      {
        id: 'p',
        updatedAt: 5000,
        deleted: false,
        data: {
          title: 'p',
          text: '你好世界',
          styles: [{ start: 0, end: 2, underline: true, color: 'blue' }],
          doc: {},
        },
      },
    ])

    expect(extractStyleRuns(projects().getActiveProject().pt)).toEqual([
      { start: 0, end: 2, color: 'red' },
    ])
    expect(projects().getActiveProject().lastUpdated).toBe(5001)
  })
})

describe('monotonic timestamps under clock skew and rapid edits', () => {
  it('strictly advances lastUpdated on project edits even when ahead of Date.now()', () => {
    const future = Date.now() + 60_000
    reset({ ...project('a', '你好'), lastUpdated: future })

    projects().setActiveProjectAttribute({ title: 'First' })
    const first = projects().getActiveProject().lastUpdated
    expect(first).toBeGreaterThan(future)

    projects().setActiveProjectAttribute({ title: 'Second' })
    const second = projects().getActiveProject().lastUpdated
    expect(second).toBeGreaterThan(first)
  })

  it('strictly advances deleted timestamp past a skewed project lastUpdated', () => {
    const future = Date.now() + 60_000
    reset({ ...project('a', '你好'), lastUpdated: future })

    projects().deleteProject('a')
    expect(projects().deleted.a).toBeGreaterThan(future)
  })

  it('strictly advances lastUpdated when picking or saving AI readings under clock skew', async () => {
    const future = Date.now() + 60_000
    reset({ ...project('a', '他得走了。'), lastUpdated: future })

    pickReading(1, 'děi')
    const afterPick = projects().getActiveProject().lastUpdated
    expect(afterPick).toBeGreaterThan(future)

    useLexiconStore.setState({
      lexicon: parseLexicon(readFileSync('public/hsk/words.txt', 'utf8')),
    })
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(readFileSync('public/dict/readings.txt', 'utf8')),
    )
    try {
      vi.mocked(chooseReadings).mockResolvedValue({
        ok: true,
        choices: { 1: 'děi' },
        provider: 'openai',
      })
      await useReadingsStore.getState().check()
      expect(projects().getActiveProject().lastUpdated).toBeGreaterThan(
        afterPick,
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('style duplication, persistence, and sync payloads', () => {
  it('duplicates a project with its inline styles intact', () => {
    const src = project('src', '你好世界')
    src.pt = createPieceTable('你好世界', [
      { start: 0, end: 2, underline: true, dot: true },
      { start: 2, end: 4, color: 'green', highlight: 'yellow' },
    ])
    reset(src)

    const copy = projects().duplicateProject('src')!
    expect(getText(copy.pt)).toBe('你好世界')
    expect(extractStyleRuns(copy.pt)).toEqual([
      { start: 0, end: 2, underline: true, dot: true },
      { start: 2, end: 4, color: 'green', highlight: 'yellow' },
    ])

    formatRange(copy.pt, 0, 2, { underline: false })
    expect(extractStyleRuns(projects().projects[0].pt)).toEqual([
      { start: 0, end: 2, underline: true, dot: true },
      { start: 2, end: 4, color: 'green', highlight: 'yellow' },
    ])
  })

  it('persists styled piece tables compactly and rehydrates legacy unstyled and bold projects', async () => {
    const styled = project('styled', '你好世界')
    styled.pt = createPieceTable('你好世界', [
      { start: 1, end: 3, underline: true, color: 'amber' },
    ])
    reset(styled)
    type('！')

    const persisted = JSON.parse(
      localStorage.getItem('multi-project-piece-table')!,
    )
    expect(persisted.state.projects[0].pt.add).toBe('')
    expect(extractStyleRuns(persisted.state.projects[0].pt)).toEqual([
      { start: 2, end: 4, underline: true, color: 'amber' },
    ])

    localStorage.setItem(
      'multi-project-piece-table',
      JSON.stringify({
        state: {
          projectCount: 2,
          activeId: 'legacy',
          deleted: {},
          projects: [
            {
              id: 'legacy',
              title: 'Legacy',
              pt: {
                original: '旧文档',
                add: '',
                pieces: [{ buffer: 'original', start: 0, length: 3 }],
              },
              doc: defaultDocumentState(),
              lastUpdated: 10,
            },
            {
              id: 'legacy-bold',
              title: 'Legacy Bold',
              pt: {
                original: '你好',
                add: '',
                pieces: [
                  {
                    buffer: 'original',
                    start: 0,
                    length: 2,
                    style: { bold: true, color: 'red' },
                  },
                ],
              },
              doc: defaultDocumentState(),
              lastUpdated: 11,
            },
          ],
        },
        version: 0,
      }),
    )
    await useProjectsStore.persist.rehydrate()
    const loaded = projects().getActiveProject()
    expect(loaded.id).toBe('legacy')
    expect(getText(loaded.pt)).toBe('旧文档')
    expect(extractStyleRuns(loaded.pt)).toEqual([])
    const loadedBold = projects().projects.find((p) => p.id === 'legacy-bold')!
    expect(extractStyleRuns(loadedBold.pt)).toEqual([
      { start: 0, end: 2, color: 'red' },
    ])
  })

  it('only sends styles in sync payloads when a project has styled text', async () => {
    const styled = project('styled', '你好')
    styled.pt = createPieceTable('你好', [
      { start: 0, end: 2, color: 'purple' },
    ])
    const plain = project('plain', '世界')
    reset(styled, plain)

    vi.mocked(sync).mockResolvedValue({
      ok: true,
      cursor: 100,
      projects: [],
      settings: null,
      conflicts: [],
    })
    useSyncStore.setState({ userId: 'u1', cursor: 0, pushed: {} })
    await useSyncStore.getState().syncNow()

    const sent = vi.mocked(sync).mock.calls[0][0].data.projects
    const sentStyled = sent.find((p) => p.id === 'styled')!
    const sentPlain = sent.find((p) => p.id === 'plain')!
    expect(sentStyled.data?.styles).toEqual([
      { start: 0, end: 2, color: 'purple' },
    ])
    expect('styles' in (sentPlain.data ?? {})).toBe(false)
  })

  it('sends since: 0 on manual full sync without moving cursor backwards', async () => {
    reset(project('a', '你好'))
    useSyncStore.setState({ userId: 'u1', cursor: 9000, pushed: { a: 1 } })

    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 8500,
      projects: [],
      settings: null,
      conflicts: [],
    })
    await useSyncStore.getState().syncNow(true)
    expect(vi.mocked(sync).mock.calls[0][0].data.since).toBe(0)
    expect(useSyncStore.getState().cursor).toBe(9000)

    vi.mocked(sync).mockResolvedValueOnce({
      ok: true,
      cursor: 9500,
      projects: [],
      settings: null,
      conflicts: [],
    })
    await useSyncStore.getState().syncNow()
    expect(vi.mocked(sync).mock.calls[1][0].data.since).toBe(9000)
    expect(useSyncStore.getState().cursor).toBe(9500)
  })

  it('preserves full reconciliation when syncNow(true) queues behind an in-flight sync', async () => {
    reset(project('a', '你好'))
    useSyncStore.setState({ userId: 'u1', cursor: 4000, pushed: { a: 1 } })

    let resolveFirst!: (value: {
      ok: true
      cursor: number
      projects: []
      settings: null
      conflicts: []
    }) => void
    const firstPromise = new Promise<{
      ok: true
      cursor: number
      projects: []
      settings: null
      conflicts: []
    }>((resolve) => {
      resolveFirst = resolve
    })

    vi.mocked(sync).mockReturnValueOnce(firstPromise).mockResolvedValueOnce({
      ok: true,
      cursor: 4200,
      projects: [],
      settings: null,
      conflicts: [],
    })

    const running = useSyncStore.getState().syncNow()
    const queuedFull = useSyncStore.getState().syncNow(true)
    resolveFirst({
      ok: true,
      cursor: 4100,
      projects: [],
      settings: null,
      conflicts: [],
    })
    await Promise.all([running, queuedFull])

    expect(vi.mocked(sync)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(sync).mock.calls[0][0].data.since).toBe(4000)
    expect(vi.mocked(sync).mock.calls[1][0].data.since).toBe(0)
    expect(useSyncStore.getState().cursor).toBe(4200)
  })
})

describe('readings', () => {
  it('counts a picked reading as an edit', () => {
    reset(project('a', '他得走了。'))
    pickReading(1, 'děi')
    const active = projects().getActiveProject()
    expect(active.pickedReadings).toEqual({ '他得走了。': { 1: 'děi' } })
    expect(active.lastUpdated).toBeGreaterThan(1)
  })

  it('counts readings chosen with AI as an edit', async () => {
    reset(project('a', '他得走了。\n我们是学生。'))
    useLexiconStore.setState({
      lexicon: parseLexicon(readFileSync('public/hsk/words.txt', 'utf8')),
    })
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(readFileSync('public/dict/readings.txt', 'utf8')),
    )
    try {
      vi.mocked(chooseReadings).mockResolvedValue({
        ok: true,
        choices: { 1: 'děi' },
        provider: 'openai',
      })

      await useReadingsStore.getState().check()
      const active = projects().getActiveProject()
      expect(active.readings).toEqual({
        '他得走了。': { 1: 'děi' },
        '我们是学生。': {},
      })
      expect(active.lastUpdated).toBeGreaterThan(1)

      // re-running check when every paragraph is already covered is a no-op
      const checkedAt = active.lastUpdated
      await useReadingsStore.getState().check()
      expect(projects().getActiveProject().lastUpdated).toBe(checkedAt)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('camera initial placement', () => {
  beforeEach(() => {
    useCameraStore.setState({
      x: 0,
      y: 0,
      zoom: 1,
      viewport: { width: 0, height: 0 },
      content: { width: 0, height: 0 },
      startAnchor: null,
      ready: false,
    })
  })

  it('aligns to the leading left text start when the page is wider than a mobile viewport', () => {
    const cam = useCameraStore.getState()
    cam.setContent(
      { width: 1120, height: 790 },
      { left: 75, right: 115, top: 75, align: 'left' },
    )
    cam.setViewport({ width: 390, height: 844 })
    const { x, y } = useCameraStore.getState()
    // First character's left edge (75px) lands at FIT_PADDING (24px) from viewport left.
    expect(x).toBe(24 - 75)
    expect(y).toBe(24)
  })

  it('aligns to the leading right text start for RTL or vertical-RL modes on mobile', () => {
    const cam = useCameraStore.getState()
    cam.setContent(
      { width: 1120, height: 790 },
      { left: 1005, right: 1045, top: 75, align: 'right' },
    )
    cam.setViewport({ width: 390, height: 844 })
    const { x } = useCameraStore.getState()
    // First character's right edge (1045px) lands at FIT_PADDING (24px) from viewport right.
    expect(x).toBe(390 - 24 - 1045)
  })

  it('centers horizontally when the page fits inside a desktop viewport', () => {
    const cam = useCameraStore.getState()
    cam.setContent(
      { width: 800, height: 1100 },
      { left: 75, right: 115, top: 75, align: 'left' },
    )
    cam.setViewport({ width: 1200, height: 900 })
    expect(useCameraStore.getState().x).toBe(200)
  })
})

describe('editing a timed transcript', () => {
  const lines = ['我從海上', '借鹿耳門', '熱蘭遮城']
  const content = lines.join('\n')
  const timed = (): Project => {
    let at = 0
    const segments = lines.map((line, i) => {
      const seg = {
        startMs: i * 3000,
        endMs: i * 3000 + 2900,
        charStart: at,
        charEnd: at + line.length,
      }
      at += line.length + 1
      return seg
    })
    return {
      ...project('song', content),
      source: {
        kind: 'youtube',
        videoId: 'v',
        language: 'zh',
        method: 'gemini',
        segments,
      },
    }
  }
  const segmentTexts = () => {
    const active = projects().getActiveProject()
    const full = getText(active.pt)
    return (active.source?.segments ?? []).map((s) =>
      full.slice(s.charStart, s.charEnd),
    )
  }
  const cursorAt = (index: number) =>
    useCursorStore
      .getState()
      .setCursor({ index, virtual: 0, affinity: 'downstream' })

  it('keeps every line on its timing after typing and deleting', () => {
    reset(timed())
    cursorAt(2)
    type(' ')
    expect(segmentTexts()).toEqual(['我從 海上', '借鹿耳門', '熱蘭遮城'])

    cursorAt(9)
    deleteAtCursor(1)
    expect(segmentTexts()).toEqual(['我從 海上', '借鹿門', '熱蘭遮城'])
  })

  it('adds text typed at the end of a line to that line', () => {
    reset(timed())
    cursorAt(4)
    type('！')
    expect(segmentTexts()).toEqual(['我從海上！', '借鹿耳門', '熱蘭遮城'])
  })

  it('restores the segments on undo', () => {
    reset(timed())
    cursorAt(2)
    type(' ')
    history().undo()
    expect(segmentTexts()).toEqual(lines)
    history().redo()
    expect(segmentTexts()).toEqual(['我從 海上', '借鹿耳門', '熱蘭遮城'])
  })
})
