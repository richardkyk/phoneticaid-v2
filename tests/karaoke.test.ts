// @vitest-environment jsdom
import { Fragment, act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Document } from '@/components/document'
import { Editor } from '@/components/editor'
import { KaraokeHighlight } from '@/components/grid'
import { KaraokePlayer } from '@/components/karaoke-player'
import { KaraokeTimingPanel } from '@/components/karaoke-timing-panel'
import { KaraokeView } from '@/components/karaoke-view'
import { parseLexicon, useLexiconStore } from '@/lib/hsk'
import {
  KARAOKE_CLOCK_BACKWARD_JITTER_MS,
  KARAOKE_CLOCK_MAX_EXTRAPOLATION_MS,
  KARAOKE_HIGHLIGHT_LEAD_MS,
  KARAOKE_PLAYBACK_RATES,
  KARAOKE_SEEK_GUARD_MS,
  KARAOKE_SYNC_OFFSET_LIMIT_MS,
  KARAOKE_ZOOM_LEVELS,
  MAX_KARAOKE_ZOOM,
  MIN_KARAOKE_ZOOM,
  buildKaraokeBlocks,
  canUseKaraoke,
  clampKaraokeZoom,
  clampSyncOffsetMs,
  createPlaybackClock,
  createPlaybackClockForSeek,
  autoMusicMarkers,
  defaultMarkerStartMs,
  findActiveMarker,
  isMarkerInOrder,
  musicMarkers,
  shiftMarkersForEdit,
  findActiveSegmentIndex,
  findSegmentIndexAtChar,
  orderedSegmentIndices,
  outOfOrderSegments,
  formatPlaybackTime,
  formatSyncOffset,
  karaokeHighlightTimeMs,
  nextPlaybackRate,
  reanchorPlaybackClock,
  rowActiveSegmentRuns,
  segmentSeekMs,
  stepKaraokeZoom,
  stepPlaybackClock,
  segmentEndMs,
  setLineStartMs,
  shiftSegmentsForEdit,
  typicalLineMs,
} from '@/lib/karaoke'
import { buildLayout } from '@/lib/layout'
import { createPieceTable, getText } from '@/lib/piece-table'
import { getAnalysis } from '@/lib/words'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useSyncStore } from '@/lib/stores/sync-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { getProjectShare, setProjectShare } from '@/lib/share/functions'
import { MAX_SYNC_OFFSET_MS, projectSourceSchema } from '@/lib/transcribe/types'
import type { ProjectSource, TranscriptSegment } from '@/lib/transcribe/types'

const useSessionMock = vi.fn<
  () => { data: { user: { id: string } } | null; isPending: boolean }
>(() => ({ data: null, isPending: false }))

vi.mock('@/lib/auth-client', () => ({
  authClient: {
    useSession: () => useSessionMock(),
  },
}))

vi.mock('@/lib/share/functions', () => ({
  getProjectShare: vi.fn(),
  setProjectShare: vi.fn(),
  getSharedProject: vi.fn(),
}))

vi.mock('@/lib/sync/functions', () => ({
  sync: vi.fn(),
}))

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
  // starts every 3s, then a long break before the last line
  const segments: Array<TranscriptSegment> = [
    { startMs: 1000, endMs: 0, charStart: 0, charEnd: 4 },
    { startMs: 4000, endMs: 0, charStart: 5, charEnd: 9 },
    { startMs: 7000, endMs: 0, charStart: 10, charEnd: 14 },
    { startMs: 20000, endMs: 0, charStart: 15, charEnd: 19 },
  ]

  it('returns -1 for empty segments, negative time, or before first segment', () => {
    expect(findActiveSegmentIndex([], 500)).toBe(-1)
    expect(findActiveSegmentIndex(segments, -100)).toBe(-1)
    expect(findActiveSegmentIndex(segments, Number.NaN)).toBe(-1)
    expect(findActiveSegmentIndex(segments, 999)).toBe(-1)
  })

  it('keeps a line lit until the next line starts, ignoring stored end times', () => {
    expect(findActiveSegmentIndex(segments, 1000)).toBe(0)
    expect(findActiveSegmentIndex(segments, 3999)).toBe(0)
    expect(findActiveSegmentIndex(segments, 4000)).toBe(1)
    expect(findActiveSegmentIndex(segments, 6999)).toBe(1)
  })

  it('keeps the last line lit through a break and after the song', () => {
    expect(findActiveSegmentIndex(segments, 19999)).toBe(2)
    expect(findActiveSegmentIndex(segments, 20000)).toBe(3)
    expect(findActiveSegmentIndex(segments, 99999)).toBe(3)
  })
})

describe('karaoke breaks', () => {
  const segments: Array<TranscriptSegment> = [
    { startMs: 5000, endMs: 0, charStart: 0, charEnd: 4 },
    { startMs: 8000, endMs: 0, charStart: 5, charEnd: 9 },
    { startMs: 11000, endMs: 0, charStart: 10, charEnd: 14 },
    { startMs: 20000, endMs: 0, charStart: 15, charEnd: 19 },
    { startMs: 23000, endMs: 0, charStart: 20, charEnd: 24 },
  ]

  it('finds the intro and gaps past 1.5x the typical spacing', () => {
    expect(typicalLineMs(segments)).toBe(3000)
    expect(segmentEndMs(segments, 2)).toBe(15500)
    expect(autoMusicMarkers(segments)).toEqual([
      { at: 0, startMs: 0 },
      { at: 14, startMs: 15500 },
    ])
  })

  it('reports the marker playing, else null', () => {
    const markers = autoMusicMarkers(segments)
    const at = (ms: number) => findActiveMarker(segments, markers, ms)
    expect(at(0)).toBe(0)
    expect(at(4999)).toBe(0)
    expect(at(5000)).toBe(null)
    expect(at(15499)).toBe(null)
    expect(at(15500)).toBe(1)
    expect(at(19999)).toBe(1)
    expect(at(20000)).toBe(null)
    expect(at(60000)).toBe(null)
  })

  it('uses hand-edited markers in place of the found ones', () => {
    const source = { ...youtubeSource(segments), markers: [] }
    expect(musicMarkers(source)).toEqual([])
    expect(musicMarkers(youtubeSource(segments))).toHaveLength(2)
  })

  it('skips a marker timed outside the lines around it', () => {
    // after line 1 (8000) but timed after line 2 starts (11000)
    const markers = [{ at: 9, startMs: 12000 }]
    expect(isMarkerInOrder(segments, markers[0])).toBe(false)
    expect(findActiveMarker(segments, markers, 12500)).toBe(null)
    expect(isMarkerInOrder(segments, { at: 9, startMs: 10000 })).toBe(true)
    expect(findActiveMarker(segments, [{ at: 9, startMs: 10000 }], 10500)).toBe(
      0,
    )
  })

  it('starts a new marker when the line runs out, or halfway with no gap', () => {
    expect(defaultMarkerStartMs(segments, 14)).toBe(15500)
    expect(defaultMarkerStartMs(segments, 4)).toBe(6500)
    expect(defaultMarkerStartMs(segments, 0)).toBe(0)
    // after the last line: when it runs out
    expect(defaultMarkerStartMs(segments, 24)).toBe(27500)
  })

  it('keeps markers after their line through text edits', () => {
    const markers = [
      { at: 0, startMs: 0 },
      { at: 9, startMs: 10000 },
    ]
    // typing at the end of the line moves the marker with it
    expect(shiftMarkersForEdit(markers, 9, 0, 2)).toEqual([
      { at: 0, startMs: 0 },
      { at: 11, startMs: 10000 },
    ])
    // typing before the first line keeps the intro marker first
    expect(shiftMarkersForEdit(markers, 0, 0, 3)[0].at).toBe(0)
    // deleting text before it pulls it back
    expect(shiftMarkersForEdit(markers, 2, 3, 0)[1].at).toBe(6)
  })

  it('skips gaps shorter than the minimum and a short intro', () => {
    const tight: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 0, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 0, charStart: 5, charEnd: 9 },
      { startMs: 7000, endMs: 0, charStart: 10, charEnd: 14 },
      { startMs: 14000, endMs: 0, charStart: 15, charEnd: 19 },
    ]
    // line 2 holds to 11500, 2.5s short of line 3
    expect(autoMusicMarkers(tight)).toEqual([])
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
          mode: 'edit',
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

  it('shows a music marker in long gaps and lights it instead of the line', () => {
    const text = '一二三\n四五六\n七八九\n十十十'
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 0, charStart: 0, charEnd: 3 },
      { startMs: 4000, endMs: 0, charStart: 4, charEnd: 7 },
      { startMs: 7000, endMs: 0, charStart: 8, charEnd: 11 },
      { startMs: 20000, endMs: 0, charStart: 12, charEnd: 15 },
    ]
    const project: Project = {
      ...makeProject('p-break', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useProjectsStore.setState({ projects: [project], activeId: 'p-break' })
    useKaraokeStore.getState().enter('p-break')
    useKaraokeStore.getState().setAutoFollow(false)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const render = (activeMarker: number | null) =>
      act(() => {
        root.render(
          createElement(KaraokeView, {
            project,
            document: useDocumentStore.getState(),
            analysis: getAnalysis(project.pt, undefined),
            display: null,
            activeSegmentIndex: 2,
            activeMarker,
            mode: 'edit',
          }),
        )
      })

    render(null)
    const breaks = host.querySelectorAll<HTMLElement>('[data-karaoke-marker]')
    // only the gap after line 2 is long enough; the 1s intro is not
    expect([...breaks].map((b) => b.dataset.karaokeMarker)).toEqual(['11'])
    const lineAfter = (b: Element) =>
      b.parentElement?.nextElementSibling?.getAttribute('data-karaoke-block')
    expect(lineAfter(breaks[0])).toBe('3')
    expect(
      host
        .querySelector('[data-karaoke-block="2"]')!
        .hasAttribute('data-karaoke-active'),
    ).toBe(true)

    render(0)
    expect(breaks[0].hasAttribute('data-karaoke-active')).toBe(true)
    expect(
      host.querySelector('[data-karaoke-block][data-karaoke-active]'),
    ).toBe(null)

    // clicking the marker seeks to where the break starts (7000 + 1.5 * 3000)
    act(() => breaks[0].click())
    expect(useKaraokeStore.getState().currentMs).toBe(11500)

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
    useKaraokeStore.getState().setSelectedKey(null)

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
            mode: 'edit',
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
            mode: 'edit',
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
            mode: 'edit',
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
            mode: 'edit',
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
            mode: 'edit',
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
            mode: 'edit',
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

      // Pressing play hides it without any scrolling, but playback picking
      // up again after buffering doesn't
      scrollWindowTo(400)
      expect(useUiStore.getState().mobileChromeHidden).toBe(false)
      act(() => {
        useKaraokeStore.getState().setPlaybackState({ playing: true })
      })
      expect(useUiStore.getState().mobileChromeHidden).toBe(false)
      act(() => {
        useKaraokeStore.getState().notePlayStart()
      })
      expect(useUiStore.getState().mobileChromeHidden).toBe(true)
      act(() => {
        useKaraokeStore.getState().setPlaybackState({ playing: false })
      })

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
            mode: 'edit',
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
            mode: 'edit',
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
            mode: 'edit',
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

  it('persists sync offset controls to project.source and shifts step seek targets', async () => {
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
        createElement(
          Fragment,
          null,
          createElement(KaraokeView, {
            project: latest,
            document: useDocumentStore.getState(),
            analysis: getAnalysis(latest.pt, undefined),
            display: null,
            activeSegmentIndex,
            mode: 'edit',
          }),
          createElement(KaraokePlayer, {
            project: latest,
            activeSegmentIndex,
            mode: 'edit',
          }),
          createElement(KaraokeTimingPanel),
        ),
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

      // Select line 0 so its start time is shown in the timing panel
      act(() => {
        useKaraokeStore.getState().setSelectedKey('line-0')
        renderPlayer(0)
      })
      expect(host.querySelector('[data-karaoke-sync-controls]')).not.toBeNull()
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
      // each line's time shows the shift, colored
      const lineStart = host.querySelector('[data-karaoke-line-start]')!
      expect(lineStart.textContent).toBe('0:00.8')
      expect(lineStart.className).toContain('text-[var(--brand)]')

      // Stepping to the next line (down arrow) seeks to segment 1 startMs + (-200) = 3800ms
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
        )
      })
      expect(useKaraokeStore.getState().seekRequest?.ms).toBe(3800)
      expect(yt.seekTo).toHaveBeenLastCalledWith(3.8, true)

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
      // undo brings the shift back
      act(() => useHistoryStore.getState().undo())
      expect(
        useProjectsStore.getState().getActiveProject().source?.syncOffsetMs,
      ).toBe(-100)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('offers a way back to the playing line once following is off', async () => {
    installMockYT(0, 60)
    const project = makeProject(
      'p-back',
      youtubeSource([{ startMs: 1000, endMs: 0, charStart: 0, charEnd: 4 }]),
    )
    useProjectsStore.setState({ projects: [project], activeId: project.id })
    useKaraokeStore.getState().enter(project.id)
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const render = (activeSegmentIndex: number) =>
      act(() => {
        root.render(
          createElement(KaraokePlayer, {
            project,
            activeSegmentIndex,
            mode: 'edit',
          }),
        )
      })
    const back = () =>
      host.querySelector<HTMLButtonElement>('[data-karaoke-back-to-line]')
    try {
      render(0)
      expect(back()).toBeNull()
      act(() => useKaraokeStore.getState().setAutoFollow(false))
      render(0)
      expect(back()).not.toBeNull()
      act(() => back()!.click())
      expect(useKaraokeStore.getState().autoFollow).toBe(true)
      expect(back()).toBeNull()
      // nothing playing yet, so nowhere to go back to
      act(() => useKaraokeStore.getState().setAutoFollow(false))
      render(-1)
      expect(back()).toBeNull()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('marks the song ended when the video ends, until it seeks', async () => {
    const yt = installMockYT(0, 60)
    const project = makeProject(
      'p-ended',
      youtubeSource([{ startMs: 1000, endMs: 0, charStart: 0, charEnd: 4 }]),
    )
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
            mode: 'edit',
          }),
        )
        await Promise.resolve()
      })
      act(() => yt.emitReady())
      // starting counts once, through buffering; picking up again after
      // buffering mid-song doesn't
      const starts = useKaraokeStore.getState().playStartSeq
      act(() => {
        yt.emitState(-1)
        yt.emitState(3)
        yt.emitState(1)
        yt.emitState(3)
        yt.emitState(1)
      })
      expect(useKaraokeStore.getState().playStartSeq).toBe(starts + 1)
      act(() => {
        yt.emitState(2)
        yt.emitState(1)
      })
      expect(useKaraokeStore.getState().playStartSeq).toBe(starts + 2)
      // paused near the end isn't ended
      yt.setTimeSec(59.8)
      act(() => yt.emitState(2))
      expect(useKaraokeStore.getState().ended).toBe(false)
      act(() => yt.emitState(0))
      expect(useKaraokeStore.getState().ended).toBe(true)
      act(() => useKaraokeStore.getState().requestSeek(1000))
      expect(useKaraokeStore.getState().ended).toBe(false)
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
            mode: 'edit',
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

  it('toggles text size controls in KaraokePlayer and adjusts/resets zoom without resizing its button', async () => {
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
            mode: 'edit',
          }),
        )
        await Promise.resolve()
      })

      const zoomToggle = host.querySelector<HTMLButtonElement>(
        'button[aria-label^="Text size"]',
      )!
      expect(zoomToggle.getAttribute('aria-label')).toBe('Text size')
      expect(zoomToggle.getAttribute('aria-pressed')).toBe('false')
      expect(host.querySelector('[data-karaoke-zoom-controls]')).toBeNull()

      act(() => {
        zoomToggle.click()
      })
      expect(host.querySelector('[data-karaoke-zoom-controls]')).not.toBeNull()
      expect(zoomToggle.getAttribute('aria-pressed')).toBe('true')
      expect(host.querySelector('[data-karaoke-zoom-value]')?.textContent).toBe(
        '100%',
      )
      expect(
        host.querySelector('button[aria-label="Reset text size"]'),
      ).toBeNull()

      // Zoom in -> 115%, Reset appears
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
      // the button stays an icon, so the bar doesn't shift
      expect(zoomToggle.textContent).toBe('')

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

  it('drops a segment whose text is all deleted', () => {
    expect(
      shiftSegmentsForEdit([seg(0, 3), seg(4, 7), seg(8, 10)], 3, 5, 0),
    ).toEqual([seg(0, 3), seg(3, 5)])
  })

  it('moves later segments when a selection is replaced', () => {
    expect(shiftSegmentsForEdit([seg(0, 4), seg(5, 9)], 1, 2, 5)).toEqual([
      seg(0, 7),
      seg(8, 12),
    ])
  })
})

describe('karaoke line blocks', () => {
  const seg = (startMs: number, charStart: number, charEnd: number) => ({
    startMs,
    endMs: startMs,
    charStart,
    charEnd,
  })
  const textOf = (blocks: ReturnType<typeof buildKaraokeBlocks>) =>
    blocks.map((b) => b.lines[0].map((c) => c.char).join(''))

  it('shows lines no segment covers as untimed instead of hiding them', () => {
    // a line typed after transcription sits between the two segments
    const text = '第一句\n新的一句\n第二句'
    const blocks = buildKaraokeBlocks(text, [seg(0, 0, 3), seg(3000, 9, 12)])
    expect(textOf(blocks)).toEqual(['第一句', '新的一句', '第二句'])
    expect(blocks.map((b) => b.segmentIndex)).toEqual([0, -1, 1])
    expect(blocks.map((b) => b.startMs)).toEqual([0, null, 3000])
  })

  it('lets the later lines of a multi-line segment play with its first line', () => {
    const text = '漁莊？\n漁莊早倒閉了'
    const blocks = buildKaraokeBlocks(text, [seg(5000, 0, text.length)])
    expect(blocks.map((b) => [b.segmentIndex, b.startsSegment])).toEqual([
      [0, true],
      [0, false],
    ])
  })

  it('splits a line holding several speech segments into one block each', () => {
    const blocks = buildKaraokeBlocks('你好。今天好。', [
      seg(0, 0, 3),
      seg(2000, 3, 7),
    ])
    expect(textOf(blocks)).toEqual(['你好。', '今天好。'])
    expect(blocks.map((b) => b.startsSegment)).toEqual([true, true])
  })

  it('marks stanza breaks from blank lines only', () => {
    const blocks = buildKaraokeBlocks('一\n二\n\n三', [
      seg(0, 0, 1),
      seg(60000, 2, 3),
      seg(61000, 5, 6),
    ])
    expect(blocks.map((b) => b.hasStanzaBreakBefore)).toEqual([
      false,
      false,
      true,
    ])
  })
})

describe('setLineStartMs', () => {
  const seg = (startMs: number, charStart: number, charEnd: number) => ({
    startMs,
    endMs: startMs,
    charStart,
    charEnd,
  })
  const starts = (segments: Array<TranscriptSegment>) =>
    segments.map((s) => [s.startMs, s.charStart, s.charEnd])

  it('retimes the segment that starts on the line', () => {
    const next = setLineStartMs([seg(0, 0, 3), seg(3000, 4, 7)], 4, 7, 2500)
    expect(starts(next)).toEqual([
      [0, 0, 3],
      [2500, 4, 7],
    ])
  })

  it('keeps a time out of order with its neighbours without moving them', () => {
    const segments = [seg(1000, 0, 3), seg(3000, 4, 7), seg(6000, 8, 11)]
    expect(starts(setLineStartMs(segments, 4, 7, 9000))).toEqual([
      [1000, 0, 3],
      [9000, 4, 7],
      [6000, 8, 11],
    ])
    expect(setLineStartMs(segments, 4, 7, -50)[1].startMs).toBe(0)
  })

  it('gives an untimed line a segment of its own', () => {
    const next = setLineStartMs([seg(0, 0, 3), seg(6000, 9, 12)], 4, 8, 3000)
    expect(starts(next)).toEqual([
      [0, 0, 3],
      [3000, 4, 8],
      [6000, 9, 12],
    ])
  })

  it('splits a multi-line segment at the line being timed', () => {
    const next = setLineStartMs([seg(5000, 0, 11)], 4, 11, 6500)
    expect(starts(next)).toEqual([
      [5000, 0, 4],
      [6500, 4, 11],
    ])
  })
})

describe('out-of-order line times', () => {
  const at = (...startsMs: Array<number>): Array<TranscriptSegment> =>
    startsMs.map((startMs, i) => ({
      startMs,
      endMs: 0,
      charStart: i * 4,
      charEnd: i * 4 + 3,
    }))

  it('flags only the line that is out of place', () => {
    // line 1 set far too late
    expect([...outOfOrderSegments(at(1000, 90000, 7000, 10000))]).toEqual([1])
    // line 2 set far too early
    expect([...outOfOrderSegments(at(1000, 4000, 500, 10000))]).toEqual([2])
    // equal starts: one of the pair is flagged
    expect(outOfOrderSegments(at(1000, 4000, 4000, 10000)).size).toBe(1)
    expect(outOfOrderSegments(at(1000, 4000, 7000)).size).toBe(0)
  })

  it('skips a flagged line during playback and timing', () => {
    const segments = at(1000, 90000, 7000, 10000)
    expect(orderedSegmentIndices(segments)).toEqual([0, 2, 3])
    expect(findActiveSegmentIndex(segments, 5000)).toBe(0)
    expect(findActiveSegmentIndex(segments, 7000)).toBe(2)
    expect(findActiveSegmentIndex(segments, 95000)).toBe(3)
    expect(typicalLineMs(segments)).toBe(6000)
    expect(segmentEndMs(segments, 0)).toBe(7000)
  })
})

describe('KaraokeView and KaraokeTimingPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSessionMock.mockReturnValue({ data: null, isPending: false })
    useSyncStore.setState({ userId: null })
  })

  afterEach(() => {
    useKaraokeStore.getState().exit()
  })

  it('picks a reading in place and keeps the selected row while the song plays on', () => {
    const text = '你好\n世界'
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 0, charStart: 0, charEnd: 2 },
      { startMs: 4000, endMs: 0, charStart: 3, charEnd: 5 },
    ]
    const project: Project = {
      ...makeProject('p-pick', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useProjectsStore.setState({ projects: [project], activeId: 'p-pick' })
    useKaraokeStore.getState().enter('p-pick')
    useKaraokeStore.getState().setSelectedKey(null)
    const lexicon = parseLexicon('你好\tnǐ hǎo\t1\n世界\tshì jiè\t1\n')
    const doc = {
      ...useDocumentStore.getState(),
      showPinyin: true,
      pinyinMode: 'all' as const,
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const render = (activeSegmentIndex: number) =>
      act(() => {
        root.render(
          createElement(
            Fragment,
            null,
            createElement(KaraokeView, {
              project,
              document: doc,
              analysis: getAnalysis(project.pt, lexicon),
              display: null,
              activeSegmentIndex,
              mode: 'edit',
            }),
            createElement(KaraokeTimingPanel),
          ),
        )
      })
    const pinyin = (index: number) =>
      host.querySelector<HTMLElement>(`[data-karaoke-pinyin="${index}"]`)!

    try {
      render(0)
      // On touch screens (jsdom has no hover), tapping an unselected inactive
      // row's pinyin selects and plays that line instead of opening the picker
      act(() => pinyin(3).click())
      expect(useReadingsStore.getState().picking).toBeNull()
      expect(useKaraokeStore.getState().seekRequest?.ms).toBe(4000)
      expect(useKaraokeStore.getState().selectedKey).toBe('line-3')

      // Tapping pinyin on the active row opens the reading picker and selects it
      act(() => pinyin(1).click())
      expect(useReadingsStore.getState().picking).toBe(1)
      expect(useKaraokeStore.getState().selectedKey).toBe('line-0')
      expect(useKaraokeStore.getState().active).toBe(true)
      expect(host.textContent).toContain('好')

      // Playback moving on does not change the panel's selected row
      render(1)
      expect(useKaraokeStore.getState().selectedKey).toBe('line-0')
      expect(
        host
          .querySelector<HTMLElement>('[data-karaoke-line="0"]')!
          .hasAttribute('data-karaoke-selected'),
      ).toBe(true)
      expect(
        host.querySelector('[data-karaoke-selected-text]')?.textContent,
      ).toBe('你好')

      // Tapping the same pinyin again closes it
      act(() => {
        pinyin(1).dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true }),
        )
        pinyin(1).click()
      })
      expect(useReadingsStore.getState().picking).toBeNull()
      act(() => pinyin(1).click())
      expect(useReadingsStore.getState().picking).toBe(1)

      // Pressing elsewhere closes the picker
      act(() => {
        document.body.dispatchEvent(
          new PointerEvent('pointerdown', { bubbles: true }),
        )
      })
      expect(useReadingsStore.getState().picking).toBeNull()
    } finally {
      act(() => root.unmount())
      useReadingsStore.getState().setPicking(null)
      host.remove()
    }
  })

  it('adds, retimes and removes music markers from the timing panel, undoably', () => {
    // a 10s intro and a long gap after line 1 are found from the timing
    const text = '一二三\n四五六\n七八九\n十十十'
    const segments: Array<TranscriptSegment> = [
      { startMs: 10000, endMs: 0, charStart: 0, charEnd: 3 },
      { startMs: 13000, endMs: 0, charStart: 4, charEnd: 7 },
      { startMs: 30000, endMs: 0, charStart: 8, charEnd: 11 },
      { startMs: 33000, endMs: 0, charStart: 12, charEnd: 15 },
    ]
    const project: Project = {
      ...makeProject('p-markers', youtubeSource(segments)),
      pt: createPieceTable(text),
    }
    useHistoryStore.setState({ past: [], future: [], inactive: {} })
    useProjectsStore.setState({ projects: [project], activeId: 'p-markers' })
    useKaraokeStore.getState().enter('p-markers')
    useKaraokeStore.getState().setAutoFollow(false)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const render = () =>
      act(() => {
        root.render(
          createElement(
            Fragment,
            null,
            createElement(KaraokeView, {
              project: useProjectsStore.getState().getActiveProject(),
              document: useDocumentStore.getState(),
              analysis: getAnalysis(project.pt, undefined),
              display: null,
              activeSegmentIndex: -1,
              mode: 'edit',
            }),
            createElement(KaraokeTimingPanel),
          ),
        )
      })
    const saved = () =>
      useProjectsStore.getState().getActiveProject().source!.markers
    const shown = () =>
      Array.from(
        host.querySelectorAll<HTMLElement>('[data-karaoke-marker]'),
      ).map((el) => Number(el.dataset.karaokeMarker))
    const click = (selector: string) => {
      act(() => host.querySelector<HTMLButtonElement>(selector)!.click())
      render()
    }

    try {
      render()
      expect(shown()).toEqual([0, 7])
      expect(saved()).toBeUndefined()

      // Select line 1 (charStart 4): a marker already follows it at 7
      click('[data-karaoke-line="4"]')
      expect(
        host.querySelector<HTMLButtonElement>(
          'button[aria-label="Add music marker after this line"]',
        )!.disabled,
      ).toBe(true)

      // Select line 2 (charStart 8) and add a marker after it
      click('[data-karaoke-line="8"]')
      click('button[aria-label="Add music marker after this line"]')
      expect(saved()).toEqual([
        { at: 0, startMs: 0 },
        { at: 7, startMs: 17500 },
        { at: 11, startMs: 31500 },
      ])
      expect(shown()).toEqual([0, 7, 11])
      expect(useKaraokeStore.getState().selectedKey).toBe('marker-11')

      // Nudge the newly added marker later
      click('button[aria-label="Start later"]')
      expect(saved()![2].startMs).toBe(31600)

      // Tap intro marker (at 0) and remove it
      click('[data-karaoke-marker="0"]')
      click('button[aria-label="Remove music marker"]')
      expect(shown()).toEqual([7, 11])

      act(() => useHistoryStore.getState().undo())
      act(() => useHistoryStore.getState().undo())
      act(() => useHistoryStore.getState().undo())
      render()
      expect(saved()).toBeUndefined()
      expect(shown()).toEqual([0, 7])
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('nudges silently when paused, replays when playing, sets to now, flags out-of-order, and steps prev/next', () => {
    const text = '你好世界\n今天天气很好'
    const segments: Array<TranscriptSegment> = [
      { startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 },
      { startMs: 4000, endMs: 8000, charStart: 5, charEnd: 11 },
    ]
    const project: Project = {
      ...makeProject('p-timing', {
        ...youtubeSource(segments),
        syncOffsetMs: 200,
      }),
      pt: createPieceTable(text),
    }
    useHistoryStore.setState({ past: [], future: [], inactive: {} })
    useProjectsStore.setState({ projects: [project], activeId: 'p-timing' })
    useKaraokeStore.getState().enter('p-timing')
    useKaraokeStore.getState().setSelectedKey(null)
    useKaraokeStore.getState().setAutoFollow(false)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const render = () =>
      act(() => {
        root.render(
          createElement(
            Fragment,
            null,
            createElement(KaraokeView, {
              project: useProjectsStore.getState().getActiveProject(),
              document: useDocumentStore.getState(),
              analysis: getAnalysis(project.pt, undefined),
              display: null,
              activeSegmentIndex: -1,
              mode: 'edit',
            }),
            createElement(KaraokeTimingPanel),
          ),
        )
      })
    const starts = () =>
      useProjectsStore
        .getState()
        .getActiveProject()
        .source!.segments!.map((s) => s.startMs)
    const panelButton = (label: string) =>
      host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

    try {
      render()
      // Empty selection shows hint
      expect(host.textContent).toContain('Tap a line or instrumental break')

      // Next selects the first line, showing start with +0.2s sync offset
      act(() => panelButton('Next line').click())
      render()
      expect(useKaraokeStore.getState().selectedKey).toBe('line-0')
      expect(host.querySelector('[data-karaoke-line-start]')?.textContent).toBe(
        '0:01.2',
      )

      // Next steps to line 1
      act(() => panelButton('Next line').click())
      render()
      expect(useKaraokeStore.getState().selectedKey).toBe('line-5')
      expect(host.querySelector('[data-karaoke-line-start]')?.textContent).toBe(
        '0:04.2',
      )

      // While PAUSED, nudging updates startMs without seeking or starting playback
      expect(useKaraokeStore.getState().playing).toBe(false)
      const prevSeek = useKaraokeStore.getState().seekRequest
      const prevToggles = useKaraokeStore.getState().playToggleSeq
      act(() => panelButton('Start earlier').click())
      expect(starts()).toEqual([1000, 3900])
      expect(useKaraokeStore.getState().seekRequest).toBe(prevSeek)
      expect(useKaraokeStore.getState().playToggleSeq).toBe(prevToggles)

      // While PLAYING, nudging updates startMs AND seeks to the new start + syncOffset
      act(() => useKaraokeStore.getState().setPlaybackState({ playing: true }))
      act(() => panelButton('Start earlier').click())
      expect(starts()).toEqual([1000, 3800])
      expect(useKaraokeStore.getState().seekRequest?.ms).toBe(4000)
      expect(useKaraokeStore.getState().playToggleSeq).toBe(prevToggles)

      // "Now" at 5.0s playback with a +0.2s offset sets line start to 4.8s
      useKaraokeStore.setState({ currentMs: 5000 })
      render()
      act(() => panelButton('Start this line now').click())
      expect(starts()).toEqual([1000, 4800])
      render()
      expect(
        host.querySelector('[data-karaoke-out-of-order-warning]'),
      ).toBeNull()

      // "Now" before line 0 flags out-of-order warning in the panel
      useKaraokeStore.setState({ currentMs: 700 })
      render()
      act(() => panelButton('Start this line now').click())
      expect(starts()).toEqual([1000, 500])
      render()
      expect(
        host.querySelector('[data-karaoke-out-of-order-warning]'),
      ).not.toBeNull()

      // Undo walks back all 4 timing edits
      act(() => useHistoryStore.getState().undo())
      expect(starts()).toEqual([1000, 4800])
      act(() => useHistoryStore.getState().undo())
      expect(starts()).toEqual([1000, 3800])
      act(() => useHistoryStore.getState().undo())
      expect(starts()).toEqual([1000, 3900])
      act(() => useHistoryStore.getState().undo())
      expect(starts()).toEqual([1000, 4000])

      // Previous steps back to line 0
      act(() => panelButton('Previous line').click())
      expect(useKaraokeStore.getState().selectedKey).toBe('line-0')
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('disables share when signed out and rotates share links when signed in and syncing', async () => {
    const project = makeProject('p-share', youtubeSource())
    useProjectsStore.setState({ projects: [project], activeId: project.id })
    useKaraokeStore.getState().enter(project.id)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    try {
      // Signed out: switch is disabled with "Sign in to share"
      await act(async () => {
        root.render(createElement(KaraokeTimingPanel))
        await Promise.resolve()
      })
      const disabledSwitch = host.querySelector<HTMLButtonElement>(
        '#karaoke-share-toggle',
      )!
      expect(disabledSwitch.disabled).toBe(true)
      expect(host.textContent).toContain('Sign in to share')

      // Signed in and syncing: loads initial state and toggles on/off/on
      useSessionMock.mockReturnValue({
        data: { user: { id: 'u1' } },
        isPending: false,
      })
      useSyncStore.setState({ userId: 'u1' })
      const syncNowSpy = vi
        .spyOn(useSyncStore.getState(), 'syncNow')
        .mockResolvedValue(undefined)
      vi.mocked(getProjectShare).mockResolvedValue({ ok: true, token: null })
      vi.mocked(setProjectShare)
        .mockResolvedValueOnce({ ok: true, token: 'tok-first' })
        .mockResolvedValueOnce({ ok: true, token: null })
        .mockResolvedValueOnce({ ok: true, token: 'tok-second' })

      await act(async () => {
        root.render(createElement(KaraokeTimingPanel))
        await new Promise((r) => setTimeout(r, 0))
      })

      const shareSwitch = host.querySelector<HTMLButtonElement>(
        '#karaoke-share-toggle',
      )!
      expect(shareSwitch.disabled).toBe(false)
      expect(host.querySelector('input[aria-label="Share link"]')).toBeNull()

      // Turn on -> syncs and shows first link
      await act(async () => {
        shareSwitch.click()
        await new Promise((r) => setTimeout(r, 0))
      })
      expect(syncNowSpy).toHaveBeenCalled()
      expect(
        host.querySelector<HTMLInputElement>('input[aria-label="Share link"]')
          ?.value,
      ).toBe(`${window.location.origin}/share/tok-first`)

      // Turn off -> hides link
      await act(async () => {
        host.querySelector<HTMLButtonElement>('#karaoke-share-toggle')!.click()
        await new Promise((r) => setTimeout(r, 0))
      })
      expect(host.querySelector('input[aria-label="Share link"]')).toBeNull()

      // Turn on again -> shows fresh link
      await act(async () => {
        host.querySelector<HTMLButtonElement>('#karaoke-share-toggle')!.click()
        await new Promise((r) => setTimeout(r, 0))
      })
      expect(
        host.querySelector<HTMLInputElement>('input[aria-label="Share link"]')
          ?.value,
      ).toBe(`${window.location.origin}/share/tok-second`)
      syncNowSpy.mockRestore()
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })

  it('toggles preview from KaraokePlayer and resets preview on enter and exit', () => {
    const project = makeProject(
      'p-preview',
      youtubeSource([{ startMs: 1000, endMs: 3000, charStart: 0, charEnd: 4 }]),
    )
    useProjectsStore.setState({ projects: [project], activeId: project.id })
    useKaraokeStore.getState().enter(project.id)
    expect(useKaraokeStore.getState().preview).toBe(false)

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    const renderPlayer = () => {
      const preview = useKaraokeStore.getState().preview
      root.render(
        createElement(KaraokePlayer, {
          project,
          activeSegmentIndex: 0,
          mode: preview ? 'view' : 'edit',
          onTogglePreview: () => useKaraokeStore.getState().togglePreview(),
          onExit: () => useKaraokeStore.getState().exit(),
        }),
      )
    }

    try {
      act(() => renderPlayer())
      const previewBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Preview"]',
      )!
      expect(previewBtn).not.toBeNull()
      expect(previewBtn.getAttribute('aria-pressed')).toBe('false')

      act(() => {
        previewBtn.click()
        renderPlayer()
      })
      expect(useKaraokeStore.getState().preview).toBe(true)
      const exitPreviewBtn = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Exit preview"]',
      )!
      expect(exitPreviewBtn).not.toBeNull()
      expect(exitPreviewBtn.getAttribute('aria-pressed')).toBe('true')

      // Exit resets preview back to false
      act(() => useKaraokeStore.getState().exit())
      expect(useKaraokeStore.getState().preview).toBe(false)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})
