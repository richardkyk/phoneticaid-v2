import type { Cell } from './layout'
import { MAX_SYNC_OFFSET_MS } from './transcribe/types'
import type {
  MusicMarker,
  ProjectSource,
  TranscriptSegment,
} from './transcribe/types'

export const KARAOKE_PLAYBACK_RATES = [0.5, 0.75, 1, 1.25] as const
export type KaraokePlaybackRate = (typeof KARAOKE_PLAYBACK_RATES)[number]

export const KARAOKE_ZOOM_LEVELS = [
  0.75, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2,
] as const
export const MIN_KARAOKE_ZOOM = KARAOKE_ZOOM_LEVELS[0]
export const MAX_KARAOKE_ZOOM =
  KARAOKE_ZOOM_LEVELS[KARAOKE_ZOOM_LEVELS.length - 1]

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

// One text line of the karaoke view. `segmentIndex` is the timed segment the
// line plays in (-1 when untimed), and `startsSegment` marks the line that
// carries that segment's start time.
export interface KaraokeLyricBlock {
  id: string
  segmentIndex: number
  startsSegment: boolean
  startMs: number | null
  charStart: number
  charEnd: number
  lines: Array<Array<KaraokeChar>>
  hasStanzaBreakBefore: boolean
}

const INTER_SEGMENT_SNAP_CHARS = 4
export const KARAOKE_NUDGE_MS = 100
const DEFAULT_LINE_MS = 4000
// A line counts as sung for at most this multiple of the song's typical
// spacing. Time past that before the next line is an instrumental break.
const LINE_HOLD_FACTOR = 1.5
// Gaps shorter than this get no marker of their own
export const KARAOKE_BREAK_MIN_MS = 3000

export function canUseKaraoke(
  source?: ProjectSource,
): source is ProjectSource & { kind: 'youtube'; videoId: string } {
  return (
    source?.kind === 'youtube' &&
    typeof source.videoId === 'string' &&
    source.videoId.length > 0
  )
}

const orderCache = new WeakMap<
  ReadonlyArray<TranscriptSegment>,
  Array<number>
>()

// The lines that play, in order: the longest run of lines whose starts rise
// through the song. Any other line was timed out of order and is skipped
// until fixed, so one bad time never knocks the lines around it out.
export function orderedSegmentIndices(
  segments: ReadonlyArray<TranscriptSegment>,
): Array<number> {
  const cached = orderCache.get(segments)
  if (cached) return cached
  // run[i]: the longest rising run ending at line i, back[i] the line before
  // it. Ties keep the earlier lines, so the later line is the one flagged.
  const run = new Array<number>(segments.length).fill(1)
  const back = new Array<number>(segments.length).fill(-1)
  let end = -1
  for (let i = 0; i < segments.length; i++) {
    for (let j = 0; j < i; j++) {
      if (segments[j].startMs < segments[i].startMs && run[j] + 1 > run[i]) {
        run[i] = run[j] + 1
        back[i] = j
      }
    }
    if (end === -1 || run[i] > run[end]) end = i
  }
  const order: Array<number> = []
  for (let i = end; i >= 0; i = back[i]) order.push(i)
  order.reverse()
  orderCache.set(segments, order)
  return order
}

// Lines whose start sits outside the times of the lines around them
export function outOfOrderSegments(
  segments: ReadonlyArray<TranscriptSegment>,
): Set<number> {
  const ordered = new Set(orderedSegmentIndices(segments))
  const out = new Set<number>()
  segments.forEach((_, i) => {
    if (!ordered.has(i)) out.add(i)
  })
  return out
}

const typicalCache = new WeakMap<ReadonlyArray<TranscriptSegment>, number>()

// The median time from one line's start to the next. Breaks between verses
// are rare enough that the median ignores them.
export function typicalLineMs(
  segments: ReadonlyArray<TranscriptSegment>,
): number {
  const cached = typicalCache.get(segments)
  if (cached !== undefined) return cached
  const order = orderedSegmentIndices(segments)
  const gaps: Array<number> = []
  for (let k = 1; k < order.length; k++) {
    gaps.push(segments[order[k]].startMs - segments[order[k - 1]].startMs)
  }
  gaps.sort((a, b) => a - b)
  const typical = gaps.length ? gaps[gaps.length >> 1] : DEFAULT_LINE_MS
  typicalCache.set(segments, typical)
  return typical
}

// Where a line's singing ends: where the next line in order begins, or after
// a typical line's length when a break follows. Stored end times are
// ignored: only starts are edited.
export function segmentEndMs(
  segments: ReadonlyArray<TranscriptSegment>,
  index: number,
): number {
  const seg = segments[index]
  const hold = seg.startMs + typicalLineMs(segments) * LINE_HOLD_FACTOR
  const nextIndex = orderedSegmentIndices(segments).find((i) => i > index)
  const next = nextIndex === undefined ? undefined : segments[nextIndex]
  return next ? Math.min(next.startMs, hold) : hold
}

// The line that started most recently, skipping lines timed out of order.
// It stays lit until the next line starts, so you never lose your place.
export function findActiveSegmentIndex(
  segments: ReadonlyArray<TranscriptSegment>,
  currentMs: number,
): number {
  if (segments.length === 0 || !Number.isFinite(currentMs) || currentMs < 0) {
    return -1
  }

  const order = orderedSegmentIndices(segments)
  let lo = 0
  let hi = order.length - 1
  let candidate = -1

  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (segments[order[mid]].startMs <= currentMs) {
      candidate = order[mid]
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return candidate
}

const autoMarkersCache = new WeakMap<
  ReadonlyArray<TranscriptSegment>,
  Array<MusicMarker>
>()

// Markers found from the timing: the intro, and wherever a line runs out
// well before the next one starts. Used until markers are edited by hand.
export function autoMusicMarkers(
  segments: ReadonlyArray<TranscriptSegment>,
): Array<MusicMarker> {
  const cached = autoMarkersCache.get(segments)
  if (cached) return cached
  const markers: Array<MusicMarker> = []
  const order = orderedSegmentIndices(segments)
  if (order.length && segments[order[0]].startMs >= KARAOKE_BREAK_MIN_MS) {
    markers.push({ at: 0, startMs: 0 })
  }
  for (let k = 0; k + 1 < order.length; k++) {
    const startMs = Math.round(segmentEndMs(segments, order[k]))
    if (segments[order[k + 1]].startMs - startMs >= KARAOKE_BREAK_MIN_MS) {
      markers.push({ at: segments[order[k]].charEnd, startMs })
    }
  }
  autoMarkersCache.set(segments, markers)
  return markers
}

// The markers to show, in text order
export function musicMarkers(source?: ProjectSource): Array<MusicMarker> {
  return source?.markers ?? autoMusicMarkers(source?.segments ?? [])
}

export const compareMarkers = (a: MusicMarker, b: MusicMarker) =>
  a.at - b.at || a.startMs - b.startMs

// The lines around text offset `at`: the last starting before it and the
// first starting at or after it (-1 when there is none)
function linesAround(
  segments: ReadonlyArray<TranscriptSegment>,
  at: number,
): { prev: number; next: number } {
  const next = segments.findIndex((seg) => seg.charStart >= at)
  return { prev: (next === -1 ? segments.length : next) - 1, next }
}

// A marker timed outside the lines around it is skipped until fixed
export function isMarkerInOrder(
  segments: ReadonlyArray<TranscriptSegment>,
  marker: MusicMarker,
): boolean {
  const { prev, next } = linesAround(segments, marker.at)
  return (
    (prev < 0 || segments[prev].startMs < marker.startMs) &&
    (next < 0 || marker.startMs < segments[next].startMs)
  )
}

// Where a new marker after text offset `at` starts: when the line before it
// runs out, or halfway to the next line when there is no gap
export function defaultMarkerStartMs(
  segments: ReadonlyArray<TranscriptSegment>,
  at: number,
): number {
  const { prev, next } = linesAround(segments, at)
  if (prev < 0) return 0
  const endMs = segmentEndMs(segments, prev)
  if (next >= 0 && endMs >= segments[next].startMs) {
    return Math.round((segments[prev].startMs + segments[next].startMs) / 2)
  }
  return Math.round(endMs)
}

// The marker playing at `currentMs`, as its index in `markers`, or null when
// a line is playing: a marker plays from its start until the next line does
export function findActiveMarker(
  segments: ReadonlyArray<TranscriptSegment>,
  markers: ReadonlyArray<MusicMarker>,
  currentMs: number,
): number | null {
  if (!Number.isFinite(currentMs) || currentMs < 0) return null
  const line = findActiveSegmentIndex(segments, currentMs)
  const lineStartMs = line >= 0 ? segments[line].startMs : -1
  let active: number | null = null
  markers.forEach((marker, i) => {
    if (
      marker.startMs > lineStartMs &&
      marker.startMs <= currentMs &&
      (active === null || marker.startMs >= markers[active].startMs) &&
      isMarkerInOrder(segments, marker)
    ) {
      active = i
    }
  })
  return active
}

// Markers stay after their line as text is typed or deleted around them
export function shiftMarkersForEdit(
  markers: ReadonlyArray<MusicMarker>,
  at: number,
  deleted: number,
  inserted: number,
): Array<MusicMarker> {
  const editEnd = at + deleted
  return markers.map((marker) => {
    const p = marker.at
    if (p === 0 || p < at) return marker
    return { ...marker, at: p >= editEnd ? p - deleted + inserted : at }
  })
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
// where it joins the earlier one. A segment whose text is all deleted is
// dropped.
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
  return segments.flatMap((seg) => {
    const charStart = mapStart(seg.charStart)
    const charEnd = mapEnd(seg.charEnd)
    return charEnd > charStart ? [{ ...seg, charStart, charEnd }] : []
  })
}

// Deleting the line break between two timed lines makes them one line, so
// their segments merge into one that keeps the first start time
export function joinSegmentsAt(
  segments: ReadonlyArray<TranscriptSegment>,
  text: string,
  at: number,
): Array<TranscriptSegment> {
  const i = segments.findIndex(
    (seg, k) => seg.charEnd <= at && (segments[k + 1]?.charStart ?? -1) >= at,
  )
  if (i < 0) return [...segments]
  const [first, second] = [segments[i], segments[i + 1]]
  if (text.slice(first.charEnd, second.charStart).includes('\n')) {
    return [...segments]
  }
  return [
    ...segments.slice(0, i),
    {
      ...first,
      endMs: Math.max(first.endMs, second.endMs),
      charEnd: second.charEnd,
    },
    ...segments.slice(i + 2),
  ]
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

// A line's start time to the tenth of a second, e.g. 1:05.3
export function formatLineTime(ms: number): string {
  const tenths = Math.max(0, Math.round(ms / 100))
  const minutes = Math.floor(tenths / 600)
  const seconds = (tenths % 600) / 10
  return `${minutes}:${seconds.toFixed(1).padStart(4, '0')}`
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

// Splits the text into blocks: one per non-blank line, further split where a
// segment starts or ends inside the line (speech puts several on one line).
// Each block is tied to the segment it plays in, and the first block of a
// segment carries its start time. Blank lines mark stanza breaks.
export function buildKaraokeBlocks(
  text: string,
  segments: ReadonlyArray<TranscriptSegment> = [],
): Array<KaraokeLyricBlock> {
  const blocks: Array<KaraokeLyricBlock> = []
  let pendingStanzaBreak = false
  let seg = 0
  let lastStartedSeg = -1

  const push = (from: number, to: number, segmentIndex: number) => {
    while (from < to && /\s/.test(text[from])) from++
    while (to > from && /\s/.test(text[to - 1])) to--
    if (from === to) return
    const startsSegment = segmentIndex > lastStartedSeg
    if (startsSegment) lastStartedSeg = segmentIndex
    const line: Array<KaraokeChar> = []
    for (let c = from; c < to; c++) line.push({ index: c, char: text[c] })
    blocks.push({
      id: startsSegment ? `seg-${segmentIndex}` : `line-${from}`,
      segmentIndex,
      startsSegment,
      startMs: startsSegment ? segments[segmentIndex].startMs : null,
      charStart: from,
      charEnd: to,
      lines: [line],
      hasStanzaBreakBefore: pendingStanzaBreak,
    })
    pendingStanzaBreak = false
  }

  let lineStart = 0
  for (let i = 0; i <= text.length; i++) {
    if (i < text.length && text[i] !== '\n') continue
    const lineEnd = i
    if (text.slice(lineStart, lineEnd).trim() === '') {
      if (blocks.length > 0) pendingStanzaBreak = true
    }

    let pos = lineStart
    while (pos < lineEnd) {
      while (seg < segments.length && segments[seg].charEnd <= pos) seg++
      const covering = segments[seg] as TranscriptSegment | undefined
      if (covering && covering.charStart <= pos) {
        const to = Math.min(lineEnd, covering.charEnd)
        push(pos, to, seg)
        pos = to
      } else {
        const to = Math.min(lineEnd, covering ? covering.charStart : lineEnd)
        push(pos, to, -1)
        pos = to
      }
    }
    lineStart = i + 1
  }

  return blocks
}

// Sets when the line [charStart, charEnd) starts singing. A segment that
// begins on the line is retimed, a line inside a longer segment splits it,
// and an untimed line gets a segment of its own.
export function setLineStartMs(
  segments: ReadonlyArray<TranscriptSegment>,
  charStart: number,
  charEnd: number,
  startMs: number,
): Array<TranscriptSegment> {
  const next = segments.slice()
  let index = next.findIndex((seg) => seg.charEnd > charStart)
  if (index === -1) index = next.length
  const seg = next[index] as TranscriptSegment | undefined

  if (seg && seg.charStart < charStart && seg.charEnd > charStart) {
    // the line sits inside a longer segment: split it here
    next.splice(
      index,
      1,
      { ...seg, charEnd: charStart },
      {
        ...seg,
        charStart,
      },
    )
    index += 1
  } else if (!seg || seg.charStart >= charEnd) {
    // an untimed line: give it a segment of its own
    next.splice(index, 0, { startMs, endMs: startMs, charStart, charEnd })
  }

  // Any time is kept, even one out of order with the lines around it: that
  // line is flagged and skipped until fixed, and no other line moves
  const ms = Math.round(Math.max(0, startMs))
  next[index] = {
    ...next[index],
    startMs: ms,
    endMs: Math.max(ms, next[index].endMs),
  }
  return next
}

export const karaokeLineKey = (charStart: number) => `line-${charStart}`
export const karaokeMarkerKey = (at: number) => `marker-${at}`

export type KaraokeTimingItem =
  | {
      kind: 'line'
      key: string
      block: KaraokeLyricBlock
      outOfOrder: boolean
    }
  | {
      kind: 'marker'
      key: string
      markerIndex: number
      marker: MusicMarker
      outOfOrder: boolean
    }

// Interleaves lyric blocks and music markers in display order with stable keys.
export function buildKaraokeTimingItems(
  blocks: ReadonlyArray<KaraokeLyricBlock>,
  segments: ReadonlyArray<TranscriptSegment>,
  markers: ReadonlyArray<MusicMarker>,
): Array<KaraokeTimingItem> {
  const outOfOrder = outOfOrderSegments(segments)
  const items: Array<KaraokeTimingItem> = []
  let nextMarker = 0

  for (const block of blocks) {
    while (
      nextMarker < markers.length &&
      markers[nextMarker].at <= block.charStart
    ) {
      const markerIndex = nextMarker++
      const marker = markers[markerIndex]
      items.push({
        kind: 'marker',
        key: karaokeMarkerKey(marker.at),
        markerIndex,
        marker,
        outOfOrder: !isMarkerInOrder(segments, marker),
      })
    }
    items.push({
      kind: 'line',
      key: karaokeLineKey(block.charStart),
      block,
      outOfOrder: block.startsSegment && outOfOrder.has(block.segmentIndex),
    })
  }
  while (nextMarker < markers.length) {
    const markerIndex = nextMarker++
    const marker = markers[markerIndex]
    items.push({
      kind: 'marker',
      key: karaokeMarkerKey(marker.at),
      markerIndex,
      marker,
      outOfOrder: !isMarkerInOrder(segments, marker),
    })
  }
  return items
}
