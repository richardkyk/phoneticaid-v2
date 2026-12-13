// @vitest-environment jsdom
import { act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it } from 'vitest'
import { Editor } from '@/components/editor'
import { KaraokeHighlight } from '@/components/grid'
import {
  KARAOKE_PLAYBACK_RATES,
  canUseKaraoke,
  findActiveSegmentIndex,
  findSegmentIndexAtChar,
  formatPlaybackTime,
  nextPlaybackRate,
  rowActiveSegmentRuns,
} from '@/lib/karaoke'
import { buildLayout } from '@/lib/layout'
import { createPieceTable, getText } from '@/lib/piece-table'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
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
    useKaraokeStore.getState().exit()
    useKaraokeStore.setState({
      playbackRate: 1,
      autoFollow: true,
      videoVisible: true,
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
})

describe('Karaoke DOM integration', () => {
  beforeEach(() => {
    useKaraokeStore.getState().exit()
    useKaraokeStore.setState({
      playbackRate: 1,
      autoFollow: true,
      videoVisible: true,
      playToggleSeq: 0,
    })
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
