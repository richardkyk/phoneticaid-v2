import type { Cell } from './layout'
import type { ProjectSource, TranscriptSegment } from './transcribe/types'

export const KARAOKE_PLAYBACK_RATES = [0.5, 0.75, 1, 1.25] as const
export type KaraokePlaybackRate = (typeof KARAOKE_PLAYBACK_RATES)[number]

export interface KaraokeRowRun {
  startCol: number
  endCol: number
}

const GAP_HOLD_MS = 200
const INTER_SEGMENT_SNAP_CHARS = 4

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
