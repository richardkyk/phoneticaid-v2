import type { Cell } from './layout'
import { MAX_SYNC_OFFSET_MS } from './transcribe/types'
import type { ProjectSource, TranscriptSegment } from './transcribe/types'

export const KARAOKE_PLAYBACK_RATES = [0.5, 0.75, 1, 1.25] as const
export type KaraokePlaybackRate = (typeof KARAOKE_PLAYBACK_RATES)[number]

export const KARAOKE_ZOOM_LEVELS = [
  0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2,
] as const
export const MIN_KARAOKE_ZOOM = KARAOKE_ZOOM_LEVELS[0]
export const MAX_KARAOKE_ZOOM =
  KARAOKE_ZOOM_LEVELS[KARAOKE_ZOOM_LEVELS.length - 1]

export const KARAOKE_INTERLUDE_MIN_MS = 3000
export const KARAOKE_UPCOMING_CUE_MS = 2000

export const KARAOKE_HIGHLIGHT_LEAD_MS = 150
export const KARAOKE_SYNC_OFFSET_STEP_MS = 100
export const KARAOKE_SYNC_OFFSET_LIMIT_MS = MAX_SYNC_OFFSET_MS
export const KARAOKE_CLOCK_MAX_EXTRAPOLATION_MS = 500
export const KARAOKE_CLOCK_BACKWARD_JITTER_MS = 150
export const KARAOKE_SEEK_GUARD_MS = 600
export const KARAOKE_SEEK_GUARD_TOLERANCE_MS = 1500

export interface PlaybackClock {
  anchorMs: number
  anchorWallMs: number
  lastSampledMs: number | null
  lastEstimatedMs: number
  seekGuard?: {
    targetMs: number
    expiresWallMs: number
  }
}

export interface KaraokeRowRun {
  startCol: number
  endCol: number
}

export interface KaraokeChar {
  index: number
  char: string
}

export interface KaraokeLyricBlock {
  id: string
  segmentIndex: number
  startMs: number | null
  endMs: number | null
  lines: Array<Array<KaraokeChar>>
  hasStanzaBreakBefore: boolean
}

export interface KaraokeInterlude {
  id: string
  startMs: number
  endMs: number
  nextSegmentIndex: number
}

export type KaraokeTimelineItem =
  | ({ kind: 'lyric' } & KaraokeLyricBlock)
  | ({ kind: 'interlude' } & KaraokeInterlude)

export interface KaraokePlaybackCue {
  activeSegmentIndex: number
  activeInterludeId: string | null
  upcomingSegmentIndex: number
}

const GAP_HOLD_MS = 200
const INTER_SEGMENT_SNAP_CHARS = 4
const STANZA_PAUSE_MS = 3000

export function canUseKaraoke(
  source?: ProjectSource,
): source is ProjectSource & { kind: 'youtube'; videoId: string } {
  return (
    source?.kind === 'youtube' &&
    typeof source.videoId === 'string' &&
    source.videoId.length > 0
  )
}

export function findActiveSegmentIndex(
  segments: ReadonlyArray<TranscriptSegment>,
  currentMs: number,
): number {
  if (segments.length === 0 || !Number.isFinite(currentMs) || currentMs < 0) {
    return -1
  }

  let lo = 0
  let hi = segments.length - 1
  let candidate = -1

  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (segments[mid].startMs <= currentMs) {
      candidate = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }

  if (candidate === -1) return -1

  const seg = segments[candidate]
  if (currentMs < seg.endMs) return candidate

  const next = segments[candidate + 1]
  if (next && next.startMs - seg.endMs < GAP_HOLD_MS) {
    return candidate
  }

  return -1
}

export function findSegmentIndexAtChar(
  segments: ReadonlyArray<TranscriptSegment>,
  charIndex: number,
): number {
  if (segments.length === 0) return -1

  let prevIndex = -1
  let nextIndex = -1

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (seg.charStart <= charIndex && charIndex < seg.charEnd) {
      return i
    }
    if (seg.charStart <= charIndex) {
      if (prevIndex === -1 || seg.charStart >= segments[prevIndex].charStart) {
        prevIndex = i
      }
    } else if (nextIndex === -1) {
      nextIndex = i
    }
  }

  if (
    prevIndex !== -1 &&
    charIndex - segments[prevIndex].charEnd <= INTER_SEGMENT_SNAP_CHARS
  ) {
    return prevIndex
  }

  if (nextIndex !== -1) {
    return nextIndex
  }

  return -1
}

// Moves segment character ranges through one text edit: `deleted` characters
// removed at `at`, then `inserted` characters added there. Text typed at a
// line's edges joins that line, unless it sits between two touching segments,
// where it joins the earlier one.
export function shiftSegmentsForEdit(
  segments: ReadonlyArray<TranscriptSegment>,
  at: number,
  deleted: number,
  inserted: number,
): Array<TranscriptSegment> {
  const editEnd = at + deleted
  const endsAt = new Set(segments.map((seg) => seg.charEnd))
  const mapStart = (p: number) => {
    if (p < at) return p
    if (p > editEnd) return p - deleted + inserted
    return endsAt.has(p) ? at + inserted : at
  }
  const mapEnd = (p: number) => {
    if (p < at) return p
    if (p >= editEnd) return p - deleted + inserted
    return at
  }
  return segments.map((seg) => {
    const charStart = mapStart(seg.charStart)
    return {
      ...seg,
      charStart,
      charEnd: Math.max(charStart, mapEnd(seg.charEnd)),
    }
  })
}

export function rowActiveSegmentRuns(
  row: ReadonlyArray<Cell>,
  columns: number,
  segment: TranscriptSegment | null,
): Array<KaraokeRowRun> {
  if (!segment) return []

  const runs: Array<KaraokeRowRun> = []
  for (const cell of row) {
    if (cell.col >= columns || cell.index < 0) continue
    if (cell.index < segment.charStart || cell.index >= segment.charEnd) {
      continue
    }
    const last = runs.at(-1)
    if (last && last.endCol === cell.col - 1) {
      last.endCol = cell.col
    } else {
      runs.push({ startCol: cell.col, endCol: cell.col })
    }
  }

  return runs
}

export function formatPlaybackTime(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0
  const totalSeconds = Math.floor(safeMs / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const ss = String(seconds).padStart(2, '0')
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`
  }
  return `${minutes}:${ss}`
}

export function nextPlaybackRate(
  current: KaraokePlaybackRate,
): KaraokePlaybackRate {
  const idx = KARAOKE_PLAYBACK_RATES.indexOf(current)
  return KARAOKE_PLAYBACK_RATES[(idx + 1) % KARAOKE_PLAYBACK_RATES.length]
}

export function clampKaraokeZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  const clamped = Math.max(MIN_KARAOKE_ZOOM, Math.min(MAX_KARAOKE_ZOOM, zoom))
  return Math.round(clamped * 100) / 100
}

export function stepKaraokeZoom(current: number, direction: -1 | 1): number {
  const safeCurrent = clampKaraokeZoom(current)
  if (direction > 0) {
    return (
      KARAOKE_ZOOM_LEVELS.find((z) => z > safeCurrent + 0.001) ??
      MAX_KARAOKE_ZOOM
    )
  }
  for (let i = KARAOKE_ZOOM_LEVELS.length - 1; i >= 0; i--) {
    if (KARAOKE_ZOOM_LEVELS[i] < safeCurrent - 0.001) {
      return KARAOKE_ZOOM_LEVELS[i]
    }
  }
  return MIN_KARAOKE_ZOOM
}

export function clampSyncOffsetMs(ms?: number): number {
  if (ms === undefined || !Number.isFinite(ms)) return 0
  const rounded = Math.round(ms)
  const clamped = Math.max(
    -KARAOKE_SYNC_OFFSET_LIMIT_MS,
    Math.min(KARAOKE_SYNC_OFFSET_LIMIT_MS, rounded),
  )
  return clamped === 0 ? 0 : clamped
}

export function formatSyncOffset(ms: number): string {
  const clamped = clampSyncOffsetMs(ms)
  const tenths = Math.round(clamped / 100)
  if (tenths === 0) return '0.0s'
  const sign = tenths > 0 ? '+' : '-'
  return `${sign}${(Math.abs(tenths) / 10).toFixed(1)}s`
}

export function karaokeHighlightTimeMs(
  currentMs: number,
  syncOffsetMs = 0,
  leadMs = KARAOKE_HIGHLIGHT_LEAD_MS,
): number {
  return currentMs + leadMs - clampSyncOffsetMs(syncOffsetMs)
}

export function segmentSeekMs(segmentMs: number, syncOffsetMs = 0): number {
  return Math.max(0, Math.round(segmentMs + clampSyncOffsetMs(syncOffsetMs)))
}

function normalizeClockMs(ms: number): number {
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0
}

function normalizeSampleMs(ms: number | null): number | null {
  return ms !== null && Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null
}

function clampToDuration(ms: number, durationMs?: number): number {
  if (
    durationMs !== undefined &&
    Number.isFinite(durationMs) &&
    durationMs > 0
  ) {
    return Math.min(ms, Math.round(durationMs))
  }
  return ms
}

function extrapolateClockMs(
  clock: PlaybackClock,
  nowWallMs: number,
  playbackRate: number,
  durationMs?: number,
): number {
  const elapsedWall = Math.max(
    0,
    Math.min(
      nowWallMs - clock.anchorWallMs,
      KARAOKE_CLOCK_MAX_EXTRAPOLATION_MS,
    ),
  )
  const rate =
    Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1
  const rawEstimated = Math.round(clock.anchorMs + elapsedWall * rate)
  const estimated = Math.max(clock.lastEstimatedMs, rawEstimated)
  return clampToDuration(estimated, durationMs)
}

export function createPlaybackClock(
  initialMs: number,
  nowWallMs: number,
  lastSampledMs: number | null = null,
): PlaybackClock {
  const safeInitial = normalizeClockMs(initialMs)
  return {
    anchorMs: safeInitial,
    anchorWallMs: nowWallMs,
    lastSampledMs: normalizeSampleMs(lastSampledMs),
    lastEstimatedMs: safeInitial,
  }
}

export function createPlaybackClockForSeek(
  targetMs: number,
  nowWallMs: number,
  lastSampledMs: number | null = null,
): PlaybackClock {
  const safeTarget = normalizeClockMs(targetMs)
  return {
    anchorMs: safeTarget,
    anchorWallMs: nowWallMs,
    lastSampledMs: normalizeSampleMs(lastSampledMs),
    lastEstimatedMs: safeTarget,
    seekGuard: {
      targetMs: safeTarget,
      expiresWallMs: nowWallMs + KARAOKE_SEEK_GUARD_MS,
    },
  }
}

export function reanchorPlaybackClock(
  clock: PlaybackClock,
  nowWallMs: number,
  playbackRate: number,
  durationMs?: number,
): PlaybackClock {
  const currentMs = extrapolateClockMs(
    clock,
    nowWallMs,
    playbackRate,
    durationMs,
  )
  const activeSeekGuard =
    clock.seekGuard && nowWallMs < clock.seekGuard.expiresWallMs
      ? clock.seekGuard
      : undefined
  return {
    anchorMs: currentMs,
    anchorWallMs: nowWallMs,
    lastSampledMs: clock.lastSampledMs,
    lastEstimatedMs: currentMs,
    ...(activeSeekGuard ? { seekGuard: activeSeekGuard } : {}),
  }
}

export function stepPlaybackClock(
  clock: PlaybackClock,
  sampledMs: number | null,
  nowWallMs: number,
  playbackRate: number,
  durationMs?: number,
): { clock: PlaybackClock; currentMs: number } {
  const activeSeekGuard =
    clock.seekGuard && nowWallMs < clock.seekGuard.expiresWallMs
      ? clock.seekGuard
      : undefined
  const validSample = normalizeSampleMs(sampledMs)

  if (validSample !== null && validSample !== clock.lastSampledMs) {
    if (
      activeSeekGuard &&
      Math.abs(validSample - activeSeekGuard.targetMs) >
        KARAOKE_SEEK_GUARD_TOLERANCE_MS
    ) {
      const estimated = extrapolateClockMs(
        clock,
        nowWallMs,
        playbackRate,
        durationMs,
      )
      return {
        clock: {
          anchorMs: clock.anchorMs,
          anchorWallMs: clock.anchorWallMs,
          lastSampledMs: validSample,
          lastEstimatedMs: estimated,
          seekGuard: activeSeekGuard,
        },
        currentMs: estimated,
      }
    }

    const rawEstimated =
      validSample < clock.lastEstimatedMs &&
      clock.lastEstimatedMs - validSample <= KARAOKE_CLOCK_BACKWARD_JITTER_MS
        ? clock.lastEstimatedMs
        : validSample
    const estimated = clampToDuration(rawEstimated, durationMs)
    return {
      clock: {
        anchorMs: validSample,
        anchorWallMs: nowWallMs,
        lastSampledMs: validSample,
        lastEstimatedMs: estimated,
      },
      currentMs: estimated,
    }
  }

  const estimated = extrapolateClockMs(
    clock,
    nowWallMs,
    playbackRate,
    durationMs,
  )
  return {
    clock: {
      anchorMs: clock.anchorMs,
      anchorWallMs: clock.anchorWallMs,
      lastSampledMs: clock.lastSampledMs,
      lastEstimatedMs: estimated,
      ...(activeSeekGuard ? { seekGuard: activeSeekGuard } : {}),
    },
    currentMs: estimated,
  }
}

function sliceToLines(
  text: string,
  start: number,
  end: number,
): Array<Array<KaraokeChar>> {
  const clampedStart = Math.max(0, Math.min(start, text.length))
  const clampedEnd = Math.max(clampedStart, Math.min(end, text.length))
  const rawLines: Array<Array<KaraokeChar>> = [[]]

  for (let i = clampedStart; i < clampedEnd; i++) {
    const ch = text[i]
    if (ch === '\r') continue
    if (ch === '\n') {
      rawLines.push([])
    } else {
      rawLines[rawLines.length - 1].push({ index: i, char: ch })
    }
  }

  const lines: Array<Array<KaraokeChar>> = []
  for (const line of rawLines) {
    let first = 0
    while (first < line.length && /\s/.test(line[first].char)) first++
    let last = line.length - 1
    while (last >= first && /\s/.test(line[last].char)) last--
    if (first <= last) {
      lines.push(line.slice(first, last + 1))
    }
  }

  return lines
}

export function buildKaraokeBlocks(
  text: string,
  segments?: ReadonlyArray<TranscriptSegment>,
): Array<KaraokeLyricBlock> {
  if (!text) return []

  if (segments && segments.length > 0) {
    const blocks: Array<KaraokeLyricBlock> = []
    let prevSeg: TranscriptSegment | null = null

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]
      const lines = sliceToLines(text, seg.charStart, seg.charEnd)
      if (lines.length === 0) continue

      let hasStanzaBreakBefore = false
      if (prevSeg) {
        const gapText = text.slice(
          Math.max(0, prevSeg.charEnd),
          Math.max(prevSeg.charEnd, seg.charStart),
        )
        const newlineCount = (gapText.match(/\n/g) ?? []).length
        if (
          newlineCount >= 2 ||
          seg.startMs - prevSeg.endMs >= STANZA_PAUSE_MS
        ) {
          hasStanzaBreakBefore = true
        }
      }

      blocks.push({
        id: `seg-${i}`,
        segmentIndex: i,
        startMs: seg.startMs,
        endMs: seg.endMs,
        lines,
        hasStanzaBreakBefore,
      })
      prevSeg = seg
    }

    if (blocks.length > 0) return blocks
  }

  // Fallback for untimed YouTube transcripts: split by line breaks so the
  // Spotify-style centered reading view still works cleanly.
  const blocks: Array<KaraokeLyricBlock> = []
  let lineStart = 0
  let pendingStanzaBreak = false
  let blockIdx = 0

  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && text[i] !== '\n') continue
    const lines = sliceToLines(text, lineStart, i)
    if (lines.length === 0) {
      if (blocks.length > 0) pendingStanzaBreak = true
    } else {
      blocks.push({
        id: `line-${blockIdx++}`,
        segmentIndex: -1,
        startMs: null,
        endMs: null,
        lines,
        hasStanzaBreakBefore: pendingStanzaBreak,
      })
      pendingStanzaBreak = false
    }
    lineStart = i + 1
  }

  return blocks
}

export function buildKaraokeTimeline(
  text: string,
  segments?: ReadonlyArray<TranscriptSegment>,
): Array<KaraokeTimelineItem> {
  const blocks = buildKaraokeBlocks(text, segments)
  const timeline: Array<KaraokeTimelineItem> = []
  let prevTimed: {
    segmentIndex: number
    startMs: number
    endMs: number
  } | null = null

  for (const block of blocks) {
    if (
      block.segmentIndex >= 0 &&
      block.startMs !== null &&
      block.endMs !== null
    ) {
      if (!prevTimed) {
        if (block.startMs >= KARAOKE_INTERLUDE_MIN_MS) {
          timeline.push({
            kind: 'interlude',
            id: 'interlude-intro',
            startMs: 0,
            endMs: block.startMs,
            nextSegmentIndex: block.segmentIndex,
          })
        }
      } else if (block.startMs - prevTimed.endMs >= KARAOKE_INTERLUDE_MIN_MS) {
        timeline.push({
          kind: 'interlude',
          id: `interlude-${prevTimed.segmentIndex}-${block.segmentIndex}`,
          startMs: prevTimed.endMs,
          endMs: block.startMs,
          nextSegmentIndex: block.segmentIndex,
        })
      }

      timeline.push({ kind: 'lyric', ...block })
      prevTimed = {
        segmentIndex: block.segmentIndex,
        startMs: block.startMs,
        endMs: block.endMs,
      }
    } else {
      timeline.push({ kind: 'lyric', ...block })
    }
  }

  return timeline
}

export function interludeProgress(
  startMs: number,
  endMs: number,
  highlightTimeMs: number,
): number {
  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    !Number.isFinite(highlightTimeMs) ||
    endMs <= startMs
  ) {
    return 0
  }
  return Math.max(
    0,
    Math.min(1, (highlightTimeMs - startMs) / (endMs - startMs)),
  )
}

export function getKaraokePlaybackCue(
  timeline: ReadonlyArray<KaraokeTimelineItem>,
  highlightTimeMs: number,
  activeSegmentIndex: number,
): KaraokePlaybackCue {
  if (
    activeSegmentIndex >= 0 ||
    !Number.isFinite(highlightTimeMs) ||
    highlightTimeMs < 0
  ) {
    return {
      activeSegmentIndex,
      activeInterludeId: null,
      upcomingSegmentIndex: -1,
    }
  }

  let activeInterludeId: string | null = null
  let upcomingSegmentIndex = -1
  let checkedUpcoming = false

  for (const item of timeline) {
    if (
      activeInterludeId === null &&
      item.kind === 'interlude' &&
      highlightTimeMs >= item.startMs &&
      highlightTimeMs < item.endMs
    ) {
      activeInterludeId = item.id
    }

    if (
      !checkedUpcoming &&
      item.kind === 'lyric' &&
      item.segmentIndex >= 0 &&
      item.startMs !== null &&
      item.startMs > highlightTimeMs
    ) {
      checkedUpcoming = true
      if (item.startMs - highlightTimeMs <= KARAOKE_UPCOMING_CUE_MS) {
        upcomingSegmentIndex = item.segmentIndex
      }
    }

    if (activeInterludeId !== null && checkedUpcoming) break
  }

  return {
    activeSegmentIndex,
    activeInterludeId,
    upcomingSegmentIndex,
  }
}
