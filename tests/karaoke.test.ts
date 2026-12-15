// @vitest-environment jsdom
import { act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Document } from '@/components/document'
import { Editor } from '@/components/editor'
import { KaraokeHighlight } from '@/components/grid'
import { KaraokePlayer } from '@/components/karaoke-player'
import { KaraokeView } from '@/components/karaoke-view'
import { parseLexicon, useLexiconStore } from '@/lib/hsk'
import {
  KARAOKE_CLOCK_BACKWARD_JITTER_MS,
  KARAOKE_CLOCK_MAX_EXTRAPOLATION_MS,
  KARAOKE_HIGHLIGHT_LEAD_MS,
  KARAOKE_INTERLUDE_MIN_MS,
  KARAOKE_PLAYBACK_RATES,
  KARAOKE_SEEK_GUARD_MS,
  KARAOKE_SYNC_OFFSET_LIMIT_MS,
  KARAOKE_UPCOMING_CUE_MS,
  KARAOKE_ZOOM_LEVELS,
  MAX_KARAOKE_ZOOM,
  MIN_KARAOKE_ZOOM,
  buildKaraokeBlocks,
  buildKaraokeTimeline,
  canUseKaraoke,
  clampKaraokeZoom,
  clampSyncOffsetMs,
  createPlaybackClock,
  createPlaybackClockForSeek,
  findActiveSegmentIndex,
  findSegmentIndexAtChar,
  formatPlaybackTime,
  formatSyncOffset,
  getKaraokePlaybackCue,
  interludeProgress,
  karaokeHighlightTimeMs,
  nextPlaybackRate,
  reanchorPlaybackClock,
  rowActiveSegmentRuns,
  segmentSeekMs,
  stepKaraokeZoom,
  stepPlaybackClock,
  shiftSegmentsForEdit,
} from '@/lib/karaoke'
import { buildLayout } from '@/lib/layout'
import { createPieceTable, getText } from '@/lib/piece-table'
import { getAnalysis } from '@/lib/words'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { MAX_SYNC_OFFSET_MS, projectSourceSchema } from '@/lib/transcribe/types'
import type { ProjectSource, TranscriptSegment } from '@/lib/transcribe/types'

;(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const youtubeSource = (
  segments?: Array<TranscriptSegment>,
  videoId: string | null = 'dQw4w9WgXcQ',
): ProjectSource => ({
  kind: 'youtube',
  ...(videoId !== null ? { videoId } : {}),
  url: videoId ? `https://www.youtube.com/watch?v=${videoId}` : undefined,
  language: 'zh',
  method: 'captions',
  ...(segments ? { segments } : {}),
})

const makeProject = (id: string, source?: ProjectSource): Project => ({
  id,
  title: id,
  pt: createPieceTable('你好世界\n今天天气很好'),
  doc: defaultDocumentState(),
  ...(source ? { source } : {}),
  lastUpdated: 1,
})

describe('canUseKaraoke', () => {
  it('returns true only for youtube sources with a non-empty videoId', () => {
    expect(canUseKaraoke(youtubeSource())).toBe(true)
    expect(canUseKaraoke(undefined)).toBe(false)
    expect(canUseKaraoke(youtubeSource(undefined, null))).toBe(false)
    expect(canUseKaraoke(youtubeSource(undefined, ''))).toBe(false)
    expect(
      canUseKaraoke({
        kind: 'audio',
        language: 'zh',
        method: 'asr',
      }),
    ).toBe(false)
  })
})

describe('findActiveSegmentIndex', () => {
  const segments: Array<TranscriptSegment> = [
    { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
    // 150ms gap (< 200ms) -> holds segment 0
    { startMs: 3150, endMs: 5000, charStart: 5, charEnd: 9 },
    // 200ms gap (not < 200ms) -> returns -1 inside gap
    { startMs: 5200, endMs: 7000, charStart: 10, charEnd: 14 },
    // 1500ms gap -> returns -1 inside gap
    { startMs: 8500, endMs: 10000, charStart: 15, charEnd: 19 },
  ]

  it('returns -1 for empty segments, negative time, or before first segment', () => {
    expect(findActiveSegmentIndex([], 500)).toBe(-1)
    expect(findActiveSegmentIndex(segments, -100)).toBe(-1)
    expect(findActiveSegmentIndex(segments, Number.NaN)).toBe(-1)
    expect(findActiveSegmentIndex(segments, 0)).toBe(-1)
    expect(findActiveSegmentIndex(segments, 999)).toBe(-1)
  })

  it('matches inclusive startMs and exclusive endMs', () => {
    expect(findActiveSegmentIndex(segments, 1000)).toBe(0)
    expect(findActiveSegmentIndex(segments, 2500)).toBe(0)
    expect(findActiveSegmentIndex(segments, 3150)).toBe(1)
    expect(findActiveSegmentIndex(segments, 4999)).toBe(1)
    expect(findActiveSegmentIndex(segments, 8500)).toBe(3)
    expect(findActiveSegmentIndex(segments, 9999)).toBe(3)
  })

  it('holds the previous segment across a tiny gap under 200ms', () => {
    expect(findActiveSegmentIndex(segments, 3000)).toBe(0)
    expect(findActiveSegmentIndex(segments, 3100)).toBe(0)
    expect(findActiveSegmentIndex(segments, 3149)).toBe(0)
  })

  it('returns -1 inside gaps of 200ms or longer and after the last segment', () => {
    expect(findActiveSegmentIndex(segments, 5000)).toBe(-1)
    expect(findActiveSegmentIndex(segments, 5199)).toBe(-1)
    expect(findActiveSegmentIndex(segments, 7000)).toBe(-1)
    expect(findActiveSegmentIndex(segments, 7800)).toBe(-1)
    expect(findActiveSegmentIndex(segments, 10000)).toBe(-1)
    expect(findActiveSegmentIndex(segments, 15000)).toBe(-1)
  })
})

describe('findSegmentIndexAtChar', () => {
  const segments: Array<TranscriptSegment> = [
    { startMs: 0, endMs: 2000, charStart: 2, charEnd: 6 },
    { startMs: 2000, endMs: 4000, charStart: 8, charEnd: 12 },
    { startMs: 4000, endMs: 6000, charStart: 20, charEnd: 25 },
  ]

  it('returns -1 when there are no segments', () => {
    expect(findSegmentIndexAtChar([], 0)).toBe(-1)
  })

  it('returns the containing segment when charIndex is inside a segment', () => {
    expect(findSegmentIndexAtChar(segments, 2)).toBe(0)
    expect(findSegmentIndexAtChar(segments, 5)).toBe(0)
    expect(findSegmentIndexAtChar(segments, 8)).toBe(1)
    expect(findSegmentIndexAtChar(segments, 24)).toBe(2)
  })

  it('snaps gaps within 4 chars of a preceding segment charEnd to that segment', () => {
    expect(findSegmentIndexAtChar(segments, 6)).toBe(0)
    expect(findSegmentIndexAtChar(segments, 7)).toBe(0)
    expect(findSegmentIndexAtChar(segments, 12)).toBe(1)
    expect(findSegmentIndexAtChar(segments, 16)).toBe(1)
  })

  it('snaps wider gaps to the next segment, and leading whitespace to the first segment', () => {
    expect(findSegmentIndexAtChar(segments, 0)).toBe(0)
    expect(findSegmentIndexAtChar(segments, 1)).toBe(0)
    expect(findSegmentIndexAtChar(segments, 17)).toBe(2)
    expect(findSegmentIndexAtChar(segments, 19)).toBe(2)
  })

  it('returns -1 when far past the last segment', () => {
    expect(findSegmentIndexAtChar(segments, 29)).toBe(2)
    expect(findSegmentIndexAtChar(segments, 30)).toBe(-1)
  })
})

describe('rowActiveSegmentRuns', () => {
  it('returns empty array when segment is null', () => {
    const layout = buildLayout(createPieceTable('你好世界'), 6)
    expect(rowActiveSegmentRuns(layout.rows[0], layout.columns, null)).toEqual(
      [],
    )
  })

  it('highlights a single row and ignores padding cells and newline column', () => {
    const layout = buildLayout(createPieceTable('你好世界\n再见'), 6)
    const seg: TranscriptSegment = {
      startMs: 0,
      endMs: 2000,
      charStart: 0,
      charEnd: 5, // includes the '\n' at index 4 in col 6
    }
    expect(rowActiveSegmentRuns(layout.rows[0], layout.columns, seg)).toEqual([
      { startCol: 0, endCol: 3 },
    ])
    expect(rowActiveSegmentRuns(layout.rows[1], layout.columns, seg)).toEqual(
      [],
    )
  })

  it('splits a segment wrapped across two rows into per-row column runs', () => {
    const layout = buildLayout(createPieceTable('一二三四五六七八'), 5)
    const seg: TranscriptSegment = {
      startMs: 0,
      endMs: 3000,
      charStart: 2,
      charEnd: 7,
    }
    expect(rowActiveSegmentRuns(layout.rows[0], layout.columns, seg)).toEqual([
      { startCol: 2, endCol: 4 },
    ])
    expect(rowActiveSegmentRuns(layout.rows[1], layout.columns, seg)).toEqual([
      { startCol: 0, endCol: 1 },
    ])
  })
})

describe('formatPlaybackTime and nextPlaybackRate', () => {
  it('formats ms into M:SS or H:MM:SS', () => {
    expect(formatPlaybackTime(-500)).toBe('0:00')
    expect(formatPlaybackTime(Number.NaN)).toBe('0:00')
    expect(formatPlaybackTime(0)).toBe('0:00')
    expect(formatPlaybackTime(9_900)).toBe('0:09')
    expect(formatPlaybackTime(65_000)).toBe('1:05')
    expect(formatPlaybackTime(3_600_000)).toBe('1:00:00')
    expect(formatPlaybackTime(3_661_000)).toBe('1:01:01')
  })

  it('cycles through KARAOKE_PLAYBACK_RATES', () => {
    expect(KARAOKE_PLAYBACK_RATES).toEqual([0.5, 0.75, 1, 1.25])
    expect(nextPlaybackRate(0.5)).toBe(0.75)
    expect(nextPlaybackRate(0.75)).toBe(1)
    expect(nextPlaybackRate(1)).toBe(1.25)
    expect(nextPlaybackRate(1.25)).toBe(0.5)
  })
})

describe('useKaraokeStore', () => {
  beforeEach(() => {
    window.localStorage.removeItem('karaoke-view')
    useKaraokeStore.getState().exit()
    useKaraokeStore.setState({
      playbackRate: 1,
      autoFollow: true,
      videoVisible: true,
      zoom: 1,
      playToggleSeq: 0,
    })
    useProjectsStore.setState({
      projects: [],
      activeId: '',
      deleted: {},
    })
  })

  it('manages enter, exit, toggle, seek, and playback preferences', () => {
    const store = useKaraokeStore.getState()
    expect(store.active).toBe(false)

    store.enter('proj-1')
    expect(useKaraokeStore.getState()).toMatchObject({
      active: true,
      projectId: 'proj-1',
      playing: false,
      currentMs: 0,
      durationMs: 0,
      loopSegmentIndex: null,
      seekRequest: null,
    })

    useKaraokeStore.getState().requestSeek(12_500)
    expect(useKaraokeStore.getState().currentMs).toBe(12_500)
    expect(useKaraokeStore.getState().seekRequest).toEqual({
      ms: 12_500,
      seq: 1,
    })

    useKaraokeStore.getState().requestSeek(-500)
    expect(useKaraokeStore.getState().currentMs).toBe(0)
    expect(useKaraokeStore.getState().seekRequest).toEqual({ ms: 0, seq: 2 })

    useKaraokeStore.getState().setPlaybackState({
      playing: true,
      currentMs: 4000,
      durationMs: 90_000,
    })
    expect(useKaraokeStore.getState()).toMatchObject({
      playing: true,
      currentMs: 4000,
      durationMs: 90_000,
    })

    useKaraokeStore.getState().setLoopSegmentIndex(2)
    expect(useKaraokeStore.getState().loopSegmentIndex).toBe(2)

    useKaraokeStore.getState().toggleAutoFollow()
    expect(useKaraokeStore.getState().autoFollow).toBe(false)

    useKaraokeStore.getState().toggleVideoVisible()
    expect(useKaraokeStore.getState().videoVisible).toBe(false)

    useKaraokeStore.getState().requestPlayToggle()
    expect(useKaraokeStore.getState().playToggleSeq).toBe(1)

    useKaraokeStore.getState().toggle('proj-1')
    expect(useKaraokeStore.getState()).toMatchObject({
      active: false,
      projectId: null,
      playing: false,
      currentMs: 0,
      durationMs: 0,
      loopSegmentIndex: null,
      seekRequest: null,
    })
  })

  it('auto-exits when active project changes, starts importing, or loses YouTube source', () => {
    const p1 = makeProject('p1', youtubeSource())
    const p2 = makeProject('p2', youtubeSource())
    useProjectsStore.setState({ projects: [p1, p2], activeId: 'p1' })

    useKaraokeStore.getState().enter('p1')
    expect(useKaraokeStore.getState().active).toBe(true)

    // Switching projects exits karaoke mode
    useProjectsStore.getState().setActiveProject('p2')
    expect(useKaraokeStore.getState().active).toBe(false)

    // Starting an import job exits karaoke mode
    useKaraokeStore.getState().enter('p2')
    expect(useKaraokeStore.getState().active).toBe(true)
    useProjectsStore.getState().updateProject('p2', {
      importJob: {
        jobId: 'job-1',
        status: 'running',
        kind: 'youtube',
        language: 'zh',
      },
    })
    expect(useKaraokeStore.getState().active).toBe(false)

    // Clearing YouTube source exits karaoke mode
    useProjectsStore.getState().updateProject('p2', { importJob: undefined })
    useKaraokeStore.getState().enter('p2')
    expect(useKaraokeStore.getState().active).toBe(true)
    useProjectsStore.getState().updateProject('p2', { source: undefined })
    expect(useKaraokeStore.getState().active).toBe(false)
  })

  it('clamps, steps, persists, and preserves zoom across exit and enter', () => {
    expect(KARAOKE_ZOOM_LEVELS).toEqual([
      0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2,
    ])
    expect(MIN_KARAOKE_ZOOM).toBe(0.75)
    expect(MAX_KARAOKE_ZOOM).toBe(2)

    expect(clampKaraokeZoom(Number.NaN)).toBe(1)
    expect(clampKaraokeZoom(Number.POSITIVE_INFINITY)).toBe(1)
    expect(clampKaraokeZoom(0.2)).toBe(MIN_KARAOKE_ZOOM)
    expect(clampKaraokeZoom(5)).toBe(MAX_KARAOKE_ZOOM)
    expect(clampKaraokeZoom(1.236)).toBe(1.24)

    expect(stepKaraokeZoom(1, 1)).toBe(1.15)
    expect(stepKaraokeZoom(1, -1)).toBe(0.85)
    expect(stepKaraokeZoom(1.0005, 1)).toBe(1.15)
    expect(stepKaraokeZoom(1.0005, -1)).toBe(0.85)
    expect(stepKaraokeZoom(1.2, 1)).toBe(1.3)
    expect(stepKaraokeZoom(1.2, -1)).toBe(1.15)
    expect(stepKaraokeZoom(MAX_KARAOKE_ZOOM, 1)).toBe(MAX_KARAOKE_ZOOM)
    expect(stepKaraokeZoom(MIN_KARAOKE_ZOOM, -1)).toBe(MIN_KARAOKE_ZOOM)

    useKaraokeStore.getState().enter('proj-z')
    useKaraokeStore.getState().zoomIn()
    expect(useKaraokeStore.getState().zoom).toBe(1.15)

    useKaraokeStore.getState().setZoom(1.424)
    expect(useKaraokeStore.getState().zoom).toBe(1.42)

    const saved = JSON.parse(
      window.localStorage.getItem('karaoke-view') ?? '{}',
    ) as { state?: { zoom?: number } }
    expect(saved.state?.zoom).toBe(1.42)

    useKaraokeStore.getState().exit()
    expect(useKaraokeStore.getState().zoom).toBe(1.42)
    useKaraokeStore.getState().enter('proj-z')
    expect(useKaraokeStore.getState().zoom).toBe(1.42)

    useKaraokeStore.getState().zoomOut()
    expect(useKaraokeStore.getState().zoom).toBe(1.3)
    useKaraokeStore.getState().resetZoom()
    expect(useKaraokeStore.getState().zoom).toBe(1)
  })
})

describe('Karaoke DOM integration', () => {
  beforeEach(() => {
    useKaraokeStore.getState().exit()
    useKaraokeStore.setState({
      playbackRate: 1,
      autoFollow: true,
      videoVisible: true,
      zoom: 1,
      playToggleSeq: 0,
    })
    useUiStore.setState({
      mobileChromeHidden: false,
      settingsDrawerOpen: false,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('renders active-segment highlight boxes across wrapped rows', () => {
    const layout = buildLayout(createPieceTable('一二三四五六七八'), 5)
    const doc = useDocumentStore.getState()
    const seg: TranscriptSegment = {
      startMs: 1000,
      endMs: 3000,
      charStart: 2,
      charEnd: 7,
    }
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    act(() => {
      root.render(
        createElement(KaraokeHighlight, {
          document: { ...doc, columns: 5 },
          pageRows: layout.rows,
          activeSegment: seg,
        }),
      )
    })

    expect(host.querySelectorAll('[data-karaoke-active]').length).toBe(2)

    act(() => root.unmount())
    host.remove()
  })

  it('locks editing, handles karaoke shortcuts, and seeks on page click', () => {
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 7000, charStart: 5, charEnd: 11 },
    ]
    const p = makeProject('karaoke-proj', youtubeSource(segments))
    useProjectsStore.setState({ projects: [p], activeId: p.id, deleted: {} })
    useKaraokeStore.getState().enter(p.id)
    useKaraokeStore.getState().setPlaybackState({ durationMs: 20_000 })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const viewportRef = createRef<HTMLDivElement>()

    act(() => {
      root.render(
        createElement(Editor, {
          viewportRef,
          children: createElement(
            'div',
            { 'data-page': '0' },
            createElement(
              'div',
              { 'data-grid': '' },
              createElement('div', { 'data-index': '6' }, '天'),
            ),
          ),
        }),
      )
    })

    // Hidden input is not rendered while karaoke is active
    expect(host.querySelector('textarea')).toBeNull()

    // Typing does not edit the document
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    })
    expect(getText(useProjectsStore.getState().getActiveProject().pt)).toBe(
      '你好世界\n今天天气很好',
    )

    // Clicking a character seeks to its segment start
    const cell = host.querySelector<HTMLElement>('[data-index="6"]')!
    act(() => {
      cell.dispatchEvent(
        new MouseEvent('pointerdown', {
          bubbles: true,
          button: 0,
        }),
      )
    })
    expect(useKaraokeStore.getState().currentMs).toBe(4000)
    expect(useKaraokeStore.getState().seekRequest).toEqual({
      ms: 4000,
      seq: 1,
    })

    // Space toggles play, arrows seek +/-5s, Escape exits
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: ' ', cancelable: true }),
      )
    })
    expect(useKaraokeStore.getState().playToggleSeq).toBe(1)

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true }),
      )
    })
    expect(useKaraokeStore.getState().currentMs).toBe(9000)

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true }),
      )
    })
    expect(useKaraokeStore.getState().currentMs).toBe(4000)

    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }),
      )
    })
    expect(useKaraokeStore.getState().active).toBe(false)

    act(() => root.unmount())
    host.remove()
  })
})

describe('buildKaraokeBlocks and KaraokeView', () => {
  const restoreProp = (
    target: object,
    key: PropertyKey,
    descriptor: PropertyDescriptor | undefined,
  ) => {
    if (descriptor) {
      Object.defineProperty(target, key, descriptor)
    } else {
      delete (target as Record<PropertyKey, unknown>)[key]
    }
  }

  let scrollToSpy: ReturnType<typeof vi.fn>
  let origScrollToDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    origScrollToDescriptor = Object.getOwnPropertyDescriptor(window, 'scrollTo')
    scrollToSpy = vi.fn()
    Object.defineProperty(window, 'scrollTo', {
      configurable: true,
      writable: true,
      value: scrollToSpy,
    })
    useKaraokeStore.getState().exit()
    useKaraokeStore.setState({
      playbackRate: 1,
      autoFollow: true,
      videoVisible: true,
      zoom: 1,
      playToggleSeq: 0,
    })
    useRevealStore.setState({ peeking: false })
    useUiStore.setState({
      mobileChromeHidden: false,
      settingsDrawerOpen: false,
    })
  })

  afterEach(() => {
    restoreProp(window, 'scrollTo', origScrollToDescriptor)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('builds timed lyric blocks with exact char indices and stanza breaks', () => {
    const text = '第一句\n第二句\n\n第三句'
    const segments: Array<TranscriptSegment> = [
      { startMs: 0, endMs: 2000, charStart: 0, charEnd: 3 },
      { startMs: 2100, endMs: 4000, charStart: 4, charEnd: 7 },
      { startMs: 4500, endMs: 7000, charStart: 9, charEnd: 12 },
    ]
    const blocks = buildKaraokeBlocks(text, segments)

    expect(blocks).toHaveLength(3)
    expect(blocks[0].hasStanzaBreakBefore).toBe(false)
    expect(blocks[1].hasStanzaBreakBefore).toBe(false)
    expect(blocks[2].hasStanzaBreakBefore).toBe(true)
    expect(blocks[2].lines[0]).toEqual([
      { index: 9, char: '第' },
      { index: 10, char: '三' },
      { index: 11, char: '句' },
    ])
  })

  it('marks stanza breaks on 3s+ pauses even without double newlines', () => {
    const text = '第一句\n第二句'
    const segments: Array<TranscriptSegment> = [
      { startMs: 0, endMs: 2000, charStart: 0, charEnd: 3 },
      { startMs: 5500, endMs: 8000, charStart: 4, charEnd: 7 },
    ]
    const blocks = buildKaraokeBlocks(text, segments)
    expect(blocks[1].hasStanzaBreakBefore).toBe(true)
  })

  it('falls back to centered line blocks for untimed transcripts', () => {
    const blocks = buildKaraokeBlocks('第一行\n\n第二行', undefined)
    expect(blocks).toHaveLength(2)
    expect(blocks[0].segmentIndex).toBe(-1)
    expect(blocks[1].hasStanzaBreakBefore).toBe(true)
    expect(blocks[1].lines[0].map((c) => c.char).join('')).toBe('第二行')
  })

  it('renders centered Spotify-style lyrics, highlights active block, and seeks on click', () => {
    const text = '你好世界\n今天天气很好'
    const segments: Array<TranscriptSegment> = [
      { startMs: 0, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 8000, charStart: 5, charEnd: 11 },
    ]
    const project: Project = {
      ...makeProject('p-view', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useProjectsStore.setState({ projects: [project], activeId: 'p-view' })
    useKaraokeStore.getState().enter('p-view')
    useKaraokeStore.getState().setAutoFollow(false)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const doc = useDocumentStore.getState()
    const analysis = getAnalysis(project.pt, undefined)

    act(() => {
      root.render(
        createElement(KaraokeView, {
          project,
          document: doc,
          analysis,
          display: null,
          activeSegmentIndex: 0,
        }),
      )
    })

    const blocks = host.querySelectorAll<HTMLElement>('[data-karaoke-block]')
    expect(blocks).toHaveLength(2)
    expect(blocks[0].hasAttribute('data-karaoke-active')).toBe(true)
    expect(blocks[1].hasAttribute('data-karaoke-active')).toBe(false)

    // Clicking the second line seeks to its startMs and re-enables auto-follow
    act(() => {
      blocks[1].click()
    })
    expect(useKaraokeStore.getState().currentMs).toBe(4000)
    expect(useKaraokeStore.getState().autoFollow).toBe(true)

    act(() => root.unmount())
    host.remove()
  })

  it('uses native window scrolling without an inner overflow-y-auto container and centers active blocks', () => {
    const origScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
    const origInnerHeight = Object.getOwnPropertyDescriptor(
      window,
      'innerHeight',
    )
    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      value: 100,
    })
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 800,
    })

    const header = document.createElement('header')
    header.getBoundingClientRect = () =>
      ({
        top: 0,
        bottom: 48,
        left: 0,
        right: 1024,
        width: 1024,
        height: 48,
      }) as DOMRect
    const player = document.createElement('div')
    player.setAttribute('data-karaoke-player', '')
    player.getBoundingClientRect = () =>
      ({
        top: 648,
        bottom: 800,
        left: 0,
        right: 1024,
        width: 1024,
        height: 152,
      }) as DOMRect
    document.body.appendChild(header)
    document.body.appendChild(player)

    const text = '你好世界\n今天天气很好'
    const segments: Array<TranscriptSegment> = [
      { startMs: 0, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 8000, charStart: 5, charEnd: 11 },
    ]
    const project: Project = {
      ...makeProject('p-scroll', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useProjectsStore.setState({ projects: [project], activeId: 'p-scroll' })
    useKaraokeStore.getState().enter('p-scroll')

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const doc = useDocumentStore.getState()
    const analysis = getAnalysis(project.pt, undefined)

    try {
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: -1,
          }),
        )
      })

      expect(host.querySelector('.overflow-y-auto')).toBeNull()

      const blocks = host.querySelectorAll<HTMLElement>('[data-karaoke-block]')
      blocks[0].getBoundingClientRect = () =>
        ({
          top: 600,
          bottom: 680,
          left: 0,
          right: 600,
          width: 600,
          height: 80,
        }) as DOMRect
      blocks[1].getBoundingClientRect = () =>
        ({
          top: 900,
          bottom: 980,
          left: 0,
          right: 600,
          width: 600,
          height: 80,
        }) as DOMRect

      // Visible band is [48, 648] -> center 348.
      // Block 0 center is 640 -> desiredScrollY = 100 + (640 - 348) = 392.
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: 0,
          }),
        )
      })
      expect(scrollToSpy).toHaveBeenCalledWith({ top: 392, behavior: 'auto' })

      scrollToSpy.mockClear()
      // Clicking block 1 (center 940) -> desiredScrollY = 100 + (940 - 348) = 692.
      act(() => {
        blocks[1].click()
      })
      expect(scrollToSpy).toHaveBeenCalledWith({
        top: 692,
        behavior: 'smooth',
      })
    } finally {
      act(() => root.unmount())
      host.remove()
      header.remove()
      player.remove()
      restoreProp(window, 'scrollY', origScrollY)
      restoreProp(window, 'innerHeight', origInnerHeight)
    }
  })

  it('pauses auto-follow on manual window wheel or touchmove outside the programmatic scroll window', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const text = '你好世界\n今天天气很好'
    const segments: Array<TranscriptSegment> = [
      { startMs: 0, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 8000, charStart: 5, charEnd: 11 },
    ]
    const project: Project = {
      ...makeProject('p-intent', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useProjectsStore.setState({ projects: [project], activeId: 'p-intent' })
    useKaraokeStore.getState().enter('p-intent')

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const doc = useDocumentStore.getState()
    const analysis = getAnalysis(project.pt, undefined)

    try {
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: 0,
          }),
        )
      })

      // Trigger a real smooth programmatic scroll by advancing to an off-center block
      const secondBlock = host.querySelectorAll<HTMLElement>(
        '[data-karaoke-block]',
      )[1]
      secondBlock.getBoundingClientRect = () =>
        ({
          top: 900,
          bottom: 960,
          left: 0,
          right: 300,
          width: 300,
          height: 60,
          x: 0,
          y: 900,
          toJSON: () => ({}),
        }) as DOMRect
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: 1,
          }),
        )
      })

      // Within the 700ms smooth programmatic scroll window, wheel does not pause auto-follow
      vi.advanceTimersByTime(200)
      act(() => {
        window.dispatchEvent(new Event('wheel'))
      })
      expect(useKaraokeStore.getState().autoFollow).toBe(true)

      // Once past the guard window, wheel disables auto-follow
      vi.advanceTimersByTime(600)
      act(() => {
        window.dispatchEvent(new Event('wheel'))
      })
      expect(useKaraokeStore.getState().autoFollow).toBe(false)

      // Re-enabling auto-follow, touchmove disables it as well
      act(() => {
        useKaraokeStore.getState().setAutoFollow(true)
      })
      vi.advanceTimersByTime(800)
      act(() => {
        window.dispatchEvent(new Event('touchmove'))
      })
      expect(useKaraokeStore.getState().autoFollow).toBe(false)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('hides and reveals mobile chrome on narrow window scroll without reacting to programmatic scrolls, and resets on unmount', () => {
    vi.useFakeTimers()
    vi.setSystemTime(20_000)

    let currentScrollY = 0
    const origScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
    const origInnerWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth')
    const origInnerHeight = Object.getOwnPropertyDescriptor(
      window,
      'innerHeight',
    )
    const origScrollHeight = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'scrollHeight',
    )

    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentScrollY,
    })
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 390,
    })
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 844,
    })
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 2400,
    })

    const text = '你好世界\n今天天气很好'
    const segments: Array<TranscriptSegment> = [
      { startMs: 0, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 8000, charStart: 5, charEnd: 11 },
    ]
    const project: Project = {
      ...makeProject('p-mobile', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useProjectsStore.setState({ projects: [project], activeId: 'p-mobile' })
    useKaraokeStore.getState().enter('p-mobile')

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const doc = useDocumentStore.getState()
    const analysis = getAnalysis(project.pt, undefined)

    const scrollWindowTo = (y: number) => {
      currentScrollY = y
      act(() => {
        window.dispatchEvent(new Event('scroll'))
      })
    }

    try {
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: 0,
          }),
        )
      })

      // Trigger a real smooth programmatic scroll to an off-center block
      const secondBlock = host.querySelectorAll<HTMLElement>(
        '[data-karaoke-block]',
      )[1]
      secondBlock.getBoundingClientRect = () =>
        ({
          top: 900,
          bottom: 960,
          left: 0,
          right: 300,
          width: 300,
          height: 60,
          x: 0,
          y: 900,
          toJSON: () => ({}),
        }) as DOMRect
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: 1,
          }),
        )
      })

      // Programmatic auto-follow scroll within 700ms does not hide mobile chrome
      scrollWindowTo(300)
      expect(useUiStore.getState().mobileChromeHidden).toBe(false)

      // After programmatic window ends, scrolling down hides mobile chrome
      vi.advanceTimersByTime(800)
      scrollWindowTo(360)
      expect(useUiStore.getState().mobileChromeHidden).toBe(true)

      // Scrolling up reveals mobile chrome
      scrollWindowTo(320)
      expect(useUiStore.getState().mobileChromeHidden).toBe(false)

      // Scrolling down hides it again, then opening settings drawer reveals it
      scrollWindowTo(400)
      expect(useUiStore.getState().mobileChromeHidden).toBe(true)
      act(() => {
        useUiStore.getState().setSettingsDrawerOpen(true)
      })
      expect(useUiStore.getState().mobileChromeHidden).toBe(false)

      // Closing drawer and scrolling down hides it again
      act(() => {
        useUiStore.getState().setSettingsDrawerOpen(false)
      })
      scrollWindowTo(480)
      expect(useUiStore.getState().mobileChromeHidden).toBe(true)

      // Unmounting resets mobileChromeHidden to false and resets window scroll
      scrollToSpy.mockClear()
      act(() => root.unmount())
      expect(useUiStore.getState().mobileChromeHidden).toBe(false)
      expect(scrollToSpy).toHaveBeenCalledWith(0, 0)
    } finally {
      host.remove()
      restoreProp(window, 'scrollY', origScrollY)
      restoreProp(window, 'innerWidth', origInnerWidth)
      restoreProp(window, 'innerHeight', origInnerHeight)
      restoreProp(document.documentElement, 'scrollHeight', origScrollHeight)
    }
  })

  it('builds karaoke timelines with intro/mid interludes, computes interlude progress, and resolves upcoming cues', () => {
    expect(KARAOKE_INTERLUDE_MIN_MS).toBe(3000)
    expect(KARAOKE_UPCOMING_CUE_MS).toBe(2000)

    const text = '第一句\n第二句\n第三句'
    const segments: Array<TranscriptSegment> = [
      // 4500ms intro >= 3000ms -> intro interlude
      { startMs: 4500, endMs: 7000, charStart: 0, charEnd: 3 },
      // 2500ms gap < 3000ms -> no interlude
      { startMs: 9500, endMs: 12000, charStart: 4, charEnd: 7 },
      // 6000ms gap >= 3000ms -> mid-song interlude
      { startMs: 18000, endMs: 21000, charStart: 8, charEnd: 11 },
    ]
    const timeline = buildKaraokeTimeline(text, segments)

    expect(timeline.map((item) => `${item.kind}:${item.id}`)).toEqual([
      'interlude:interlude-intro',
      'lyric:seg-0',
      'lyric:seg-1',
      'interlude:interlude-1-2',
      'lyric:seg-2',
    ])
    expect(timeline[0]).toEqual({
      kind: 'interlude',
      id: 'interlude-intro',
      startMs: 0,
      endMs: 4500,
      nextSegmentIndex: 0,
    })
    expect(timeline[3]).toEqual({
      kind: 'interlude',
      id: 'interlude-1-2',
      startMs: 12000,
      endMs: 18000,
      nextSegmentIndex: 2,
    })

    // Untimed fallback produces only lyric items
    const untimed = buildKaraokeTimeline('第一行\n\n第二行', undefined)
    expect(untimed.every((item) => item.kind === 'lyric')).toBe(true)
    expect(untimed).toHaveLength(2)

    // Interlude progress clamping and edge cases
    expect(interludeProgress(12000, 18000, 10000)).toBe(0)
    expect(interludeProgress(12000, 18000, 15000)).toBe(0.5)
    expect(interludeProgress(12000, 18000, 20000)).toBe(1)
    expect(interludeProgress(5000, 5000, 5000)).toBe(0)
    expect(interludeProgress(0, 3000, Number.NaN)).toBe(0)

    // Active lyric clears interlude and upcoming cue
    expect(getKaraokePlaybackCue(timeline, 5000, 0)).toEqual({
      activeSegmentIndex: 0,
      activeInterludeId: null,
      upcomingSegmentIndex: -1,
    })

    // Early in intro interlude (> 2s before seg 0): active interlude, no upcoming yet
    expect(getKaraokePlaybackCue(timeline, 1500, -1)).toEqual({
      activeSegmentIndex: -1,
      activeInterludeId: 'interlude-intro',
      upcomingSegmentIndex: -1,
    })

    // Within 2s of seg 0 during intro interlude: active interlude + upcoming cue
    expect(getKaraokePlaybackCue(timeline, 2500, -1)).toEqual({
      activeSegmentIndex: -1,
      activeInterludeId: 'interlude-intro',
      upcomingSegmentIndex: 0,
    })

    // Inside sub-3s gap (no interlude), within 2s of seg 1: upcoming cue without interlude
    expect(getKaraokePlaybackCue(timeline, 8000, -1)).toEqual({
      activeSegmentIndex: -1,
      activeInterludeId: null,
      upcomingSegmentIndex: 1,
    })

    // Mid-song interlude transitions into upcoming cue for seg 2
    expect(getKaraokePlaybackCue(timeline, 13000, -1)).toEqual({
      activeSegmentIndex: -1,
      activeInterludeId: 'interlude-1-2',
      upcomingSegmentIndex: -1,
    })
    expect(getKaraokePlaybackCue(timeline, 16500, -1)).toEqual({
      activeSegmentIndex: -1,
      activeInterludeId: 'interlude-1-2',
      upcomingSegmentIndex: 2,
    })

    // Negative / invalid highlight time returns empty cue
    expect(getKaraokePlaybackCue(timeline, -10, -1)).toEqual({
      activeSegmentIndex: -1,
      activeInterludeId: null,
      upcomingSegmentIndex: -1,
    })
  })

  it('preserves hidden pinyin geometry with invisible + aria-hidden and reveals cleanly on peek', () => {
    const text = '你好，世界'
    const segments: Array<TranscriptSegment> = [
      { startMs: 0, endMs: 3000, charStart: 0, charEnd: 5 },
    ]
    const project: Project = {
      ...makeProject('p-pinyin', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    const origLexicon = useLexiconStore.getState().lexicon
    const lexicon = parseLexicon('你好\tnǐ hǎo\t1\n世界\tshì jiè\t5\n')
    useLexiconStore.setState({ lexicon })
    const doc = {
      ...useDocumentStore.getState(),
      showPinyin: true,
      pinyinMode: 'unknown' as const,
      hskLevel: 2,
    }
    const analysis = getAnalysis(project.pt, lexicon)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: 0,
          }),
        )
      })

      // '你' (HSK 1 <= 2) keeps its pinyin text in DOM but is invisible + aria-hidden
      const niCell = host.querySelector<HTMLElement>('[data-index="0"]')!
      const niPinyin = niCell.firstElementChild as HTMLElement
      expect(niPinyin.textContent).toBe('nǐ')
      expect(niPinyin.className).toContain('invisible')
      expect(niPinyin.className).toContain('h-[1.35em]')
      expect(niPinyin.className).toContain('leading-[1.35]')
      expect(niPinyin.className).not.toContain('sm:text-xs')
      expect(niPinyin.getAttribute('aria-hidden')).toBe('true')

      // Punctuation '，' keeps a non-breaking space placeholder
      const commaCell = host.querySelector<HTMLElement>('[data-index="2"]')!
      const commaPinyin = commaCell.firstElementChild as HTMLElement
      expect(commaPinyin.textContent).toBe('\u00A0')
      expect(commaPinyin.className).toContain('invisible')
      expect(commaPinyin.getAttribute('aria-hidden')).toBe('true')

      // '世' (HSK 5 > 2) is visible
      const shiCell = host.querySelector<HTMLElement>('[data-index="3"]')!
      const shiPinyin = shiCell.firstElementChild as HTMLElement
      expect(shiPinyin.textContent).toBe('shì')
      expect(shiPinyin.className).not.toContain('invisible')
      expect(shiPinyin.hasAttribute('aria-hidden')).toBe(false)

      // Peeking reveals hidden pinyin without altering DOM text
      act(() => {
        useRevealStore.setState({ peeking: true })
      })
      expect(niPinyin.textContent).toBe('nǐ')
      expect(niPinyin.className).not.toContain('invisible')
      expect(niPinyin.hasAttribute('aria-hidden')).toBe(false)
    } finally {
      act(() => root.unmount())
      host.remove()
      useLexiconStore.setState({ lexicon: origLexicon })
    }
  })

  it('scales KaraokeView via --karaoke-scale, handles keyboard/wheel/gesture/touch zoom without breaking auto-follow, and re-centers on zoom change', () => {
    vi.useFakeTimers()
    vi.setSystemTime(30_000)

    const text = '你好世界\n今天天气很好'
    const segments: Array<TranscriptSegment> = [
      { startMs: 0, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 8000, charStart: 5, charEnd: 11 },
    ]
    const project: Project = {
      ...makeProject('p-zoom', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useProjectsStore.setState({ projects: [project], activeId: 'p-zoom' })
    useKaraokeStore.getState().enter('p-zoom')

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const doc = useDocumentStore.getState()
    const analysis = getAnalysis(project.pt, undefined)

    try {
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: 0,
          }),
        )
      })

      const viewEl = host.querySelector<HTMLElement>('[data-karaoke-view]')!
      const firstBlock = host.querySelector<HTMLElement>(
        '[data-karaoke-block="0"]',
      )!
      firstBlock.getBoundingClientRect = () =>
        ({
          top: 700,
          bottom: 780,
          left: 0,
          right: 600,
          width: 600,
          height: 80,
        }) as DOMRect

      expect(viewEl.style.getPropertyValue('--karaoke-scale')).toBe('1')

      // Cmd/Ctrl +, -, 0 zoom and re-center with behavior: 'auto'
      scrollToSpy.mockClear()
      const zoomInEvent = new KeyboardEvent('keydown', {
        key: '=',
        metaKey: true,
        cancelable: true,
      })
      act(() => {
        window.dispatchEvent(zoomInEvent)
      })
      expect(zoomInEvent.defaultPrevented).toBe(true)
      expect(useKaraokeStore.getState().zoom).toBe(1.15)
      expect(viewEl.style.getPropertyValue('--karaoke-scale')).toBe('1.15')
      expect(useKaraokeStore.getState().autoFollow).toBe(true)
      expect(scrollToSpy).toHaveBeenCalledWith(
        expect.objectContaining({ behavior: 'auto' }),
      )

      const zoomOutEvent = new KeyboardEvent('keydown', {
        key: '-',
        ctrlKey: true,
        cancelable: true,
      })
      act(() => {
        window.dispatchEvent(zoomOutEvent)
      })
      expect(zoomOutEvent.defaultPrevented).toBe(true)
      expect(useKaraokeStore.getState().zoom).toBe(1)

      act(() => {
        useKaraokeStore.getState().setZoom(1.5)
      })
      const resetEvent = new KeyboardEvent('keydown', {
        key: '0',
        metaKey: true,
        cancelable: true,
      })
      act(() => {
        window.dispatchEvent(resetEvent)
      })
      expect(resetEvent.defaultPrevented).toBe(true)
      expect(useKaraokeStore.getState().zoom).toBe(1)

      // Trackpad pinch (ctrlKey wheel without real Control keydown) zooms and preserves autoFollow
      vi.advanceTimersByTime(1000)
      const pinchWheel = new WheelEvent('wheel', {
        ctrlKey: true,
        deltaY: -10,
        cancelable: true,
      })
      act(() => {
        window.dispatchEvent(pinchWheel)
      })
      expect(pinchWheel.defaultPrevented).toBe(true)
      expect(useKaraokeStore.getState().zoom).toBeGreaterThan(1)
      expect(useKaraokeStore.getState().autoFollow).toBe(true)

      // Holding real Control key + wheel does not zoom
      const zoomBeforeCtrlWheel = useKaraokeStore.getState().zoom
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control' }))
      })
      const ctrlWheel = new WheelEvent('wheel', {
        ctrlKey: true,
        deltaY: -10,
        cancelable: true,
      })
      act(() => {
        window.dispatchEvent(ctrlWheel)
      })
      expect(ctrlWheel.defaultPrevented).toBe(false)
      expect(useKaraokeStore.getState().zoom).toBe(zoomBeforeCtrlWheel)
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Control' }))
        useKaraokeStore.getState().setAutoFollow(true)
        useKaraokeStore.getState().resetZoom()
      })

      // 2-finger touch pinch scales zoom, prevents default, and preserves autoFollow
      vi.advanceTimersByTime(1000)
      const makeTouchEvent = (
        type: string,
        points: Array<{ clientX: number; clientY: number }>,
      ) => {
        const ev = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(ev, 'touches', { value: points })
        return ev
      }
      act(() => {
        viewEl.dispatchEvent(
          makeTouchEvent('touchstart', [
            { clientX: 0, clientY: 0 },
            { clientX: 100, clientY: 0 },
          ]),
        )
      })
      const twoFingerMove = makeTouchEvent('touchmove', [
        { clientX: 0, clientY: 0 },
        { clientX: 150, clientY: 0 },
      ])
      act(() => {
        viewEl.dispatchEvent(twoFingerMove)
      })
      expect(twoFingerMove.defaultPrevented).toBe(true)
      expect(useKaraokeStore.getState().zoom).toBe(1.5)
      expect(useKaraokeStore.getState().autoFollow).toBe(true)

      act(() => {
        viewEl.dispatchEvent(makeTouchEvent('touchend', []))
      })

      // Single-finger touchmove is not prevented and pauses autoFollow
      vi.advanceTimersByTime(1000)
      const oneFingerMove = makeTouchEvent('touchmove', [
        { clientX: 20, clientY: 120 },
      ])
      act(() => {
        viewEl.dispatchEvent(oneFingerMove)
      })
      expect(oneFingerMove.defaultPrevented).toBe(false)
      expect(useKaraokeStore.getState().autoFollow).toBe(false)

      // Safari gesturestart/gesturechange scales smoothly
      act(() => {
        useKaraokeStore.getState().setZoom(1)
      })
      const gStart = new Event('gesturestart', { cancelable: true })
      const gChange = new Event('gesturechange', { cancelable: true })
      Object.defineProperty(gChange, 'scale', { value: 1.25 })
      act(() => {
        viewEl.dispatchEvent(gStart)
        viewEl.dispatchEvent(gChange)
        viewEl.dispatchEvent(new Event('gestureend'))
      })
      expect(gStart.defaultPrevented).toBe(true)
      expect(gChange.defaultPrevented).toBe(true)
      expect(useKaraokeStore.getState().zoom).toBe(1.25)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('renders musical-note interludes, animates progress dots, seeks on click, and shows upcoming-line cue', () => {
    const text = '第一句\n第二句'
    const segments: Array<TranscriptSegment> = [
      { startMs: 4000, endMs: 7000, charStart: 0, charEnd: 3 },
      { startMs: 13000, endMs: 16000, charStart: 4, charEnd: 7 },
    ]
    const project: Project = {
      ...makeProject('p-interlude', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useProjectsStore.setState({ projects: [project], activeId: 'p-interlude' })
    useKaraokeStore.getState().enter('p-interlude')
    useKaraokeStore.getState().setAutoFollow(false)
    useKaraokeStore.getState().setPlaybackState({ currentMs: 0 })

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const doc = useDocumentStore.getState()
    const analysis = getAnalysis(project.pt, undefined)

    try {
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: -1,
          }),
        )
      })

      const introBtn = host.querySelector<HTMLButtonElement>(
        '[data-karaoke-interlude="interlude-intro"]',
      )!
      const midBtn = host.querySelector<HTMLButtonElement>(
        '[data-karaoke-interlude="interlude-0-1"]',
      )!
      const block0 = host.querySelector<HTMLButtonElement>(
        '[data-karaoke-block="0"]',
      )!
      const block1 = host.querySelector<HTMLButtonElement>(
        '[data-karaoke-block="1"]',
      )!

      expect(introBtn).not.toBeNull()
      expect(midBtn).not.toBeNull()
      // Lyric preceded by an interlude omits stanza break top margin
      expect(block1.className).not.toContain('mt-6')

      // At 0ms (highlight 150ms): intro interlude is active, block 0 is > 2s away (not upcoming yet)
      expect(introBtn.hasAttribute('data-karaoke-interlude-active')).toBe(true)
      expect(midBtn.hasAttribute('data-karaoke-interlude-active')).toBe(false)
      expect(block0.hasAttribute('data-karaoke-upcoming')).toBe(false)
      expect(introBtn.querySelectorAll('[data-filled]').length).toBe(1)

      // At 2500ms (highlight 2650ms): 1350ms before seg 0 -> block 0 shows upcoming cue, 2 dots filled
      act(() => {
        useKaraokeStore.getState().setPlaybackState({ currentMs: 2500 })
      })
      expect(introBtn.hasAttribute('data-karaoke-interlude-active')).toBe(true)
      expect(introBtn.querySelectorAll('[data-filled]').length).toBe(2)
      expect(block0.hasAttribute('data-karaoke-upcoming')).toBe(true)
      expect(block0.textContent).toContain('Up next')

      // Clicking the mid-song interlude seeks to its startMs (7000ms) and enables autoFollow
      midBtn.getBoundingClientRect = () =>
        ({
          top: 800,
          bottom: 840,
          left: 0,
          right: 200,
          width: 200,
          height: 40,
        }) as DOMRect
      scrollToSpy.mockClear()
      act(() => {
        midBtn.click()
      })
      expect(useKaraokeStore.getState().currentMs).toBe(7000)
      expect(useKaraokeStore.getState().autoFollow).toBe(true)
      expect(midBtn.hasAttribute('data-karaoke-interlude-active')).toBe(true)
      expect(scrollToSpy).toHaveBeenCalledWith(
        expect.objectContaining({ behavior: 'smooth' }),
      )

      // Near end of mid-song interlude (11500ms -> highlight 11650ms -> progress 0.775):
      // all 3 dots filled and block 1 shows upcoming cue
      act(() => {
        useKaraokeStore.getState().setPlaybackState({ currentMs: 11500 })
      })
      expect(midBtn.querySelectorAll('[data-filled]').length).toBe(3)
      expect(block1.hasAttribute('data-karaoke-upcoming')).toBe(true)

      // Once block 1 activates, interlude and upcoming cue clear
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: doc,
            analysis,
            display: null,
            activeSegmentIndex: 1,
          }),
        )
      })
      expect(midBtn.hasAttribute('data-karaoke-interlude-active')).toBe(false)
      expect(block1.hasAttribute('data-karaoke-upcoming')).toBe(false)
      expect(block1.hasAttribute('data-karaoke-active')).toBe(true)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})

describe('sync offset helpers and schema', () => {
  it('clamps, rounds, and formats sync offsets safely', () => {
    expect(KARAOKE_SYNC_OFFSET_LIMIT_MS).toBe(MAX_SYNC_OFFSET_MS)
    expect(clampSyncOffsetMs(undefined)).toBe(0)
    expect(clampSyncOffsetMs(Number.NaN)).toBe(0)
    expect(clampSyncOffsetMs(Number.POSITIVE_INFINITY)).toBe(0)
    expect(Object.is(clampSyncOffsetMs(-0), 0)).toBe(true)
    expect(clampSyncOffsetMs(-149.6)).toBe(-150)
    expect(clampSyncOffsetMs(9000)).toBe(MAX_SYNC_OFFSET_MS)
    expect(clampSyncOffsetMs(-9000)).toBe(-MAX_SYNC_OFFSET_MS)

    expect(formatSyncOffset(0)).toBe('0.0s')
    expect(formatSyncOffset(-0)).toBe('0.0s')
    expect(formatSyncOffset(-300)).toBe('-0.3s')
    expect(formatSyncOffset(200)).toBe('+0.2s')
    expect(formatSyncOffset(6000)).toBe('+5.0s')
    expect(formatSyncOffset(-6000)).toBe('-5.0s')
  })

  it('computes highlight time with lead and sync offset, and clamps seek targets', () => {
    expect(KARAOKE_HIGHLIGHT_LEAD_MS).toBe(150)
    expect(karaokeHighlightTimeMs(1000)).toBe(1150)
    expect(karaokeHighlightTimeMs(1000, -300)).toBe(1450)
    expect(karaokeHighlightTimeMs(1000, 200)).toBe(950)
    expect(karaokeHighlightTimeMs(1000, 200, 0)).toBe(800)

    expect(segmentSeekMs(4000, 0)).toBe(4000)
    expect(segmentSeekMs(4000, -300)).toBe(3700)
    expect(segmentSeekMs(4000, 300)).toBe(4300)
    expect(segmentSeekMs(200, -500)).toBe(0)
  })

  it('validates syncOffsetMs in projectSourceSchema', () => {
    expect(
      projectSourceSchema.safeParse({
        ...youtubeSource(),
        syncOffsetMs: -300,
      }).success,
    ).toBe(true)
    expect(
      projectSourceSchema.safeParse({
        ...youtubeSource(),
        syncOffsetMs: MAX_SYNC_OFFSET_MS + 1,
      }).success,
    ).toBe(false)
    expect(
      projectSourceSchema.safeParse({
        ...youtubeSource(),
        syncOffsetMs: 12.5,
      }).success,
    ).toBe(false)
  })
})

describe('PlaybackClock', () => {
  it('interpolates smoothly between identical stepped samples at 1x, 0.5x, and 1.25x', () => {
    let clock = createPlaybackClock(1000, 0, 1000)

    let step = stepPlaybackClock(clock, 1000, 100, 1)
    expect(step.currentMs).toBe(1100)
    clock = step.clock

    step = stepPlaybackClock(clock, 1000, 240, 1)
    expect(step.currentMs).toBe(1240)
    clock = step.clock

    // Fresh sample advances anchor
    step = stepPlaybackClock(clock, 1250, 250, 1)
    expect(step.currentMs).toBe(1250)
    clock = step.clock

    // At 0.5x playback rate
    const slow = stepPlaybackClock(
      createPlaybackClock(2000, 100, 2000),
      2000,
      300,
      0.5,
    )
    expect(slow.currentMs).toBe(2100)

    // At 1.25x playback rate
    const fast = stepPlaybackClock(
      createPlaybackClock(2000, 100, 2000),
      2000,
      300,
      1.25,
    )
    expect(fast.currentMs).toBe(2250)
  })

  it('caps extrapolation at 500ms if playback stalls without fresh samples', () => {
    let clock = createPlaybackClock(3000, 0, 3000)

    let step = stepPlaybackClock(
      clock,
      3000,
      KARAOKE_CLOCK_MAX_EXTRAPOLATION_MS + 400,
      1,
    )
    expect(step.currentMs).toBe(3000 + KARAOKE_CLOCK_MAX_EXTRAPOLATION_MS)
    clock = step.clock

    // Still capped on subsequent frames until a fresh sample arrives
    step = stepPlaybackClock(clock, 3000, 2000, 1)
    expect(step.currentMs).toBe(3500)
  })

  it('absorbs small backward jitter but accepts a real backward scrub', () => {
    let clock = createPlaybackClock(1000, 0, 1000)
    clock = stepPlaybackClock(clock, 1000, 240, 1).clock
    expect(clock.lastEstimatedMs).toBe(1240)

    // Fresh sample is slightly behind extrapolated time (within 150ms jitter window)
    const jitter = stepPlaybackClock(
      clock,
      1240 - KARAOKE_CLOCK_BACKWARD_JITTER_MS,
      250,
      1,
    )
    expect(jitter.currentMs).toBe(1240)
    expect(jitter.clock.anchorMs).toBe(1090)

    // Real backward scrub beyond 150ms snaps immediately
    const scrub = stepPlaybackClock(jitter.clock, 500, 270, 1)
    expect(scrub.currentMs).toBe(500)
    expect(scrub.clock.anchorMs).toBe(500)
  })

  it('re-anchors cleanly when playback rate changes', () => {
    let clock = createPlaybackClock(1000, 0, 1000)
    clock = reanchorPlaybackClock(clock, 200, 1)
    expect(clock.anchorMs).toBe(1200)
    expect(clock.anchorWallMs).toBe(200)

    const next = stepPlaybackClock(clock, 1000, 400, 0.5)
    expect(next.currentMs).toBe(1300)
  })

  it('ignores stale pre-seek samples while seek guard is active and accepts post-seek samples', () => {
    let clock = createPlaybackClockForSeek(20_000, 100, 1000)

    // In-flight pre-seek sample far from target is ignored, extrapolation continues from 20_000
    let step = stepPlaybackClock(clock, 1250, 200, 1)
    expect(step.currentMs).toBe(20_100)
    expect(step.clock.lastSampledMs).toBe(1250)
    expect(step.clock.seekGuard).toBeDefined()
    clock = step.clock

    // Fresh sample near the seek target clears the guard and re-anchors
    step = stepPlaybackClock(clock, 20_220, 260, 1)
    expect(step.currentMs).toBe(20_220)
    expect(step.clock.seekGuard).toBeUndefined()

    // Guard also drops automatically once expired
    const expiring = createPlaybackClockForSeek(10_000, 100, 1000)
    const afterExpiry = stepPlaybackClock(
      expiring,
      1200,
      100 + KARAOKE_SEEK_GUARD_MS,
      1,
    )
    expect(afterExpiry.clock.seekGuard).toBeUndefined()
    expect(afterExpiry.currentMs).toBe(1200)
  })
})

describe('KaraokePlayer and Document sync integration', () => {
  interface MockYTController {
    setTimeSec: (sec: number) => void
    emitReady: () => void
    emitState: (state: number) => void
    seekTo: ReturnType<typeof vi.fn>
    setPlaybackRate: ReturnType<typeof vi.fn>
    playVideo: ReturnType<typeof vi.fn>
    pauseVideo: ReturnType<typeof vi.fn>
    destroy: ReturnType<typeof vi.fn>
  }

  let origYT: Window['YT']
  let origRaf: typeof window.requestAnimationFrame
  let origCancelRaf: typeof window.cancelAnimationFrame
  let origScrollTo: PropertyDescriptor | undefined
  let origLexicon: ReturnType<typeof useLexiconStore.getState>['lexicon']

  function installMockYT(initialSec = 0, durationSec = 60): MockYTController {
    let currentSec = initialSec
    let onReady: ((e: { target: unknown }) => void) | undefined
    let onStateChange:
      ((e: { target: unknown; data: number }) => void) | undefined

    const seekTo = vi.fn()
    const setPlaybackRate = vi.fn()
    const playVideo = vi.fn()
    const pauseVideo = vi.fn()
    const destroy = vi.fn()

    const playerInstance = {
      playVideo,
      pauseVideo,
      seekTo,
      setPlaybackRate,
      getCurrentTime: () => currentSec,
      getDuration: () => durationSec,
      destroy,
    }

    class MockPlayer {
      constructor(
        _el: HTMLElement,
        opts: {
          events?: {
            onReady?: (e: { target: unknown }) => void
            onStateChange?: (e: { target: unknown; data: number }) => void
          }
        },
      ) {
        onReady = opts.events?.onReady
        onStateChange = opts.events?.onStateChange
        return playerInstance as unknown as MockPlayer
      }
    }

    window.YT = {
      Player: MockPlayer as unknown as NonNullable<Window['YT']>['Player'],
    }

    return {
      setTimeSec: (sec: number) => {
        currentSec = sec
      },
      emitReady: () => {
        onReady?.({ target: playerInstance })
      },
      emitState: (data: number) => {
        onStateChange?.({ target: playerInstance, data })
      },
      seekTo,
      setPlaybackRate,
      playVideo,
      pauseVideo,
      destroy,
    }
  }

  beforeEach(() => {
    origYT = window.YT
    origRaf = window.requestAnimationFrame
    origCancelRaf = window.cancelAnimationFrame
    origScrollTo = Object.getOwnPropertyDescriptor(window, 'scrollTo')
    origLexicon = useLexiconStore.getState().lexicon
    Object.defineProperty(window, 'scrollTo', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    })
    useLexiconStore.setState({ lexicon: parseLexicon('') })
    useKaraokeStore.getState().exit()
    useKaraokeStore.setState({
      playbackRate: 1,
      autoFollow: true,
      videoVisible: true,
      zoom: 1,
      playToggleSeq: 0,
    })
    useProjectsStore.setState({
      projects: [],
      activeId: '',
      deleted: {},
    })
  })

  afterEach(() => {
    window.YT = origYT
    window.requestAnimationFrame = origRaf
    window.cancelAnimationFrame = origCancelRaf
    if (origScrollTo) {
      Object.defineProperty(window, 'scrollTo', origScrollTo)
    } else {
      delete (window as unknown as Record<string, unknown>).scrollTo
    }
    useLexiconStore.setState({ lexicon: origLexicon })
    vi.restoreAllMocks()
  })

  it('interpolates currentMs smoothly between stepped getCurrentTime() updates on rAF', async () => {
    let wallNow = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => wallNow)

    const rafQueue = new Map<number, FrameRequestCallback>()
    let nextRafId = 1
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafQueue.set(id, cb)
      return id
    })
    window.cancelAnimationFrame = vi.fn((id: number) => {
      rafQueue.delete(id)
    })

    const runFrame = (advanceMs: number) => {
      wallNow += advanceMs
      const callbacks = Array.from(rafQueue.entries())
      rafQueue.clear()
      act(() => {
        for (const [, cb] of callbacks) {
          cb(wallNow)
        }
      })
    }

    const yt = installMockYT(1.0, 60)
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 3000, endMs: 6000, charStart: 5, charEnd: 11 },
    ]
    const project = makeProject('p-raf', youtubeSource(segments))
    useProjectsStore.setState({ projects: [project], activeId: project.id })
    useKaraokeStore.getState().enter(project.id)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(
          createElement(KaraokePlayer, {
            project,
            activeSegmentIndex: 0,
          }),
        )
        await Promise.resolve()
      })

      act(() => {
        yt.emitReady()
        yt.emitState(1) // YT_PLAYING at 1.0s
      })
      expect(useKaraokeStore.getState().currentMs).toBe(1000)

      // YouTube still reports 1.0s for 240ms; rAF interpolates smoothly
      runFrame(80)
      expect(useKaraokeStore.getState().currentMs).toBe(1080)

      runFrame(160)
      expect(useKaraokeStore.getState().currentMs).toBe(1240)

      // YouTube steps to 1.25s
      yt.setTimeSec(1.25)
      runFrame(16)
      expect(useKaraokeStore.getState().currentMs).toBe(1250)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('persists sync offset controls to project.source and shifts step/loop seek targets', async () => {
    let wallNow = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => wallNow)

    const rafQueue = new Map<number, FrameRequestCallback>()
    let nextRafId = 1
    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++
      rafQueue.set(id, cb)
      return id
    })
    window.cancelAnimationFrame = vi.fn((id: number) => {
      rafQueue.delete(id)
    })

    const runFrame = (advanceMs: number) => {
      wallNow += advanceMs
      const callbacks = Array.from(rafQueue.entries())
      rafQueue.clear()
      act(() => {
        for (const [, cb] of callbacks) {
          cb(wallNow)
        }
      })
    }

    const yt = installMockYT(1.0, 60)
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 7000, charStart: 5, charEnd: 11 },
    ]
    const project = makeProject('p-sync', youtubeSource(segments))
    useProjectsStore.setState({ projects: [project], activeId: project.id })
    useKaraokeStore.getState().enter(project.id)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    const renderPlayer = (activeSegmentIndex: number) => {
      const latest = useProjectsStore.getState().getActiveProject()
      root.render(
        createElement(KaraokePlayer, {
          project: latest,
          activeSegmentIndex,
        }),
      )
    }

    try {
      await act(async () => {
        renderPlayer(0)
        await Promise.resolve()
      })
      act(() => {
        yt.emitReady()
      })

      // Open sync controls strip
      const syncToggle = host.querySelector<HTMLButtonElement>(
        'button[aria-label^="Lyric sync offset"]',
      )!
      expect(syncToggle.getAttribute('aria-pressed')).toBe('false')
      act(() => {
        syncToggle.click()
      })
      expect(syncToggle.getAttribute('aria-pressed')).toBe('true')
      expect(
        host.querySelector('[data-karaoke-sync-offset]')?.textContent,
      ).toBe('0.0s')

      // Click "Highlight earlier" twice -> -200ms persisted
      const earlierBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Highlight earlier"]',
      )!
      act(() => {
        earlierBtn.click()
        earlierBtn.click()
      })
      expect(
        useProjectsStore.getState().getActiveProject().source?.syncOffsetMs,
      ).toBe(-200)

      act(() => {
        renderPlayer(0)
      })
      expect(
        host.querySelector('[data-karaoke-sync-offset]')?.textContent,
      ).toBe('-0.2s')

      // Stepping to next line seeks to segment 1 startMs + (-200) = 3800ms
      const nextBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Next line"]',
      )!
      act(() => {
        nextBtn.click()
      })
      expect(useKaraokeStore.getState().seekRequest?.ms).toBe(3800)
      expect(yt.seekTo).toHaveBeenLastCalledWith(3.8, true)

      // Looping segment 0 loops at shifted end (3000 - 200 = 2800ms) back to shifted start (1000 - 200 = 800ms)
      act(() => {
        useKaraokeStore.getState().setLoopSegmentIndex(0)
        yt.setTimeSec(2.75)
        yt.emitState(1)
      })
      yt.seekTo.mockClear()
      runFrame(60) // interpolated to 2810ms >= 2800ms
      expect(yt.seekTo).toHaveBeenCalledWith(0.8, true)
      expect(useKaraokeStore.getState().currentMs).toBe(800)

      // Click "Highlight later" once -> -100ms
      const laterBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Highlight later"]',
      )!
      act(() => {
        laterBtn.click()
      })
      expect(
        useProjectsStore.getState().getActiveProject().source?.syncOffsetMs,
      ).toBe(-100)

      act(() => {
        renderPlayer(0)
      })
      // Reset clears syncOffsetMs from project.source
      const resetBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Reset sync offset"]',
      )!
      act(() => {
        resetBtn.click()
      })
      const savedSource = useProjectsStore.getState().getActiveProject().source!
      expect('syncOffsetMs' in savedSource).toBe(false)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('highlights segments 150ms early in Document and shifts highlight timing with syncOffsetMs', async () => {
    installMockYT(0, 60)
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 7000, charStart: 5, charEnd: 11 },
    ]
    const project = makeProject('p-doc-lead', youtubeSource(segments))
    useProjectsStore.setState({ projects: [project], activeId: project.id })
    useKaraokeStore.getState().enter(project.id)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(createElement(Document))
        await Promise.resolve()
      })

      // At 849ms, 849 + 150 = 999ms -> not active yet
      act(() => {
        useKaraokeStore.getState().setPlaybackState({ currentMs: 849 })
      })
      let blocks = host.querySelectorAll<HTMLElement>('[data-karaoke-block]')
      expect(blocks[0].hasAttribute('data-karaoke-active')).toBe(false)

      // At 850ms, 850 + 150 = 1000ms -> segment 0 becomes active 150ms early
      act(() => {
        useKaraokeStore.getState().setPlaybackState({ currentMs: 850 })
      })
      blocks = host.querySelectorAll<HTMLElement>('[data-karaoke-block]')
      expect(blocks[0].hasAttribute('data-karaoke-active')).toBe(true)
      expect(blocks[1].hasAttribute('data-karaoke-active')).toBe(false)

      // With syncOffsetMs = -300 (highlight earlier), at 3550ms:
      // 3550 + 150 - (-300) = 4000ms -> segment 1 becomes active
      act(() => {
        useProjectsStore.getState().updateProject(project.id, {
          source: { ...project.source!, syncOffsetMs: -300 },
        })
        useKaraokeStore.getState().setPlaybackState({ currentMs: 3550 })
      })
      blocks = host.querySelectorAll<HTMLElement>('[data-karaoke-block]')
      expect(blocks[0].hasAttribute('data-karaoke-active')).toBe(false)
      expect(blocks[1].hasAttribute('data-karaoke-active')).toBe(true)

      // Clicking segment 1 in KaraokeView seeks using segmentSeekMs(4000, -300) = 3700ms
      act(() => {
        blocks[1].click()
      })
      expect(useKaraokeStore.getState().seekRequest?.ms).toBe(3700)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('ignores stale pre-seek getCurrentTime during buffering right after seekTo', async () => {
    let wallNow = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => wallNow)

    const yt = installMockYT(15.0, 60)
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 15000, endMs: 18000, charStart: 5, charEnd: 11 },
    ]
    const project = makeProject('p-seek-buffer', youtubeSource(segments))
    useProjectsStore.setState({ projects: [project], activeId: project.id })
    useKaraokeStore.getState().enter(project.id)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(
          createElement(KaraokePlayer, {
            project,
            activeSegmentIndex: 1,
          }),
        )
        await Promise.resolve()
      })

      act(() => {
        yt.emitReady()
        yt.emitState(1) // playing at 15.0s
      })
      expect(useKaraokeStore.getState().currentMs).toBe(15000)

      // User seeks back to 1.0s while playing
      act(() => {
        useKaraokeStore.getState().requestSeek(1000)
      })
      expect(yt.seekTo).toHaveBeenLastCalledWith(1, true)
      expect(useKaraokeStore.getState().currentMs).toBe(1000)

      // YouTube fires BUFFERING (3) 30ms later while still reporting stale 15.05s
      wallNow += 30
      yt.setTimeSec(15.05)
      act(() => {
        yt.emitState(3)
      })
      expect(useKaraokeStore.getState().currentMs).toBe(1000)

      // YouTube finishes seeking and fires PLAYING (1) at 1.04s
      wallNow += 120
      yt.setTimeSec(1.04)
      act(() => {
        yt.emitState(1)
      })
      expect(useKaraokeStore.getState().currentMs).toBe(1040)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('toggles text size controls in KaraokePlayer, adjusts/resets zoom, and stays mutually exclusive with sync controls', async () => {
    installMockYT(0, 60)
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
    ]
    const project = makeProject('p-zoom-ui', youtubeSource(segments))
    useProjectsStore.setState({ projects: [project], activeId: project.id })
    useKaraokeStore.getState().enter(project.id)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(
          createElement(KaraokePlayer, {
            project,
            activeSegmentIndex: 0,
          }),
        )
        await Promise.resolve()
      })

      const syncToggle = host.querySelector<HTMLButtonElement>(
        'button[aria-label^="Lyric sync offset"]',
      )!
      const zoomToggle = host.querySelector<HTMLButtonElement>(
        'button[aria-label^="Text size"]',
      )!
      expect(zoomToggle.getAttribute('aria-label')).toBe('Text size')
      expect(zoomToggle.getAttribute('aria-pressed')).toBe('false')
      expect(host.querySelector('[data-karaoke-zoom-controls]')).toBeNull()

      // Open sync first, then open text size -> sync closes
      act(() => {
        syncToggle.click()
      })
      expect(host.querySelector('[data-karaoke-sync-controls]')).not.toBeNull()
      expect(host.querySelector('[data-karaoke-zoom-controls]')).toBeNull()

      act(() => {
        zoomToggle.click()
      })
      expect(host.querySelector('[data-karaoke-sync-controls]')).toBeNull()
      expect(host.querySelector('[data-karaoke-zoom-controls]')).not.toBeNull()
      expect(zoomToggle.getAttribute('aria-pressed')).toBe('true')
      expect(host.querySelector('[data-karaoke-zoom-value]')?.textContent).toBe(
        '100%',
      )
      expect(
        host.querySelector('button[aria-label="Reset text size"]'),
      ).toBeNull()

      // Zoom in -> 115%, inline percent appears on button, Reset appears
      const zoomInBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Zoom in"]',
      )!
      const zoomOutBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Zoom out"]',
      )!
      act(() => {
        zoomInBtn.click()
      })
      expect(useKaraokeStore.getState().zoom).toBe(1.15)
      expect(host.querySelector('[data-karaoke-zoom-value]')?.textContent).toBe(
        '115%',
      )
      expect(zoomToggle.getAttribute('aria-label')).toBe('Text size 115%')
      expect(zoomToggle.textContent).toContain('115%')

      // Zoom out back to 100%, then to 85%
      act(() => {
        zoomOutBtn.click()
        zoomOutBtn.click()
      })
      expect(useKaraokeStore.getState().zoom).toBe(0.85)
      expect(host.querySelector('[data-karaoke-zoom-value]')?.textContent).toBe(
        '85%',
      )

      // Reset returns zoom to 100%
      const resetBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Reset text size"]',
      )!
      act(() => {
        resetBtn.click()
      })
      expect(useKaraokeStore.getState().zoom).toBe(1)
      expect(host.querySelector('[data-karaoke-zoom-value]')?.textContent).toBe(
        '100%',
      )
      expect(zoomToggle.getAttribute('aria-label')).toBe('Text size')

      // Opening sync closes text size strip
      act(() => {
        syncToggle.click()
      })
      expect(host.querySelector('[data-karaoke-sync-controls]')).not.toBeNull()
      expect(host.querySelector('[data-karaoke-zoom-controls]')).toBeNull()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})

describe('shiftSegmentsForEdit', () => {
  const seg = (charStart: number, charEnd: number) => ({
    startMs: 0,
    endMs: 0,
    charStart,
    charEnd,
  })

  it('gives text typed between touching segments to the earlier one', () => {
    expect(shiftSegmentsForEdit([seg(0, 3), seg(3, 6)], 3, 0, 1)).toEqual([
      seg(0, 4),
      seg(4, 7),
    ])
  })

  it('collapses a segment whose text is deleted without moving its neighbours out of order', () => {
    expect(
      shiftSegmentsForEdit([seg(0, 3), seg(4, 7), seg(8, 10)], 3, 5, 0),
    ).toEqual([seg(0, 3), seg(3, 3), seg(3, 5)])
  })

  it('moves later segments when a selection is replaced', () => {
    expect(shiftSegmentsForEdit([seg(0, 4), seg(5, 9)], 1, 2, 5)).toEqual([
      seg(0, 7),
      seg(8, 12),
    ])
  })
})
