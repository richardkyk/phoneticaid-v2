// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { getText } from '@/lib/piece-table'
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
