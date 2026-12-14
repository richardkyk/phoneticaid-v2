import { LANGUAGE_REGISTRY } from './types'
import type {
  RawSegment,
  TranscribeContentType,
  TranscribeLanguage,
  TranscriptSegment,
} from './types'

const PAUSE_PARAGRAPH_MS = 1500
const LYRICS_STANZA_PAUSE_MS = 3000
const PARAGRAPH_SENTENCE_BREAK_CHARS = 120
const MIN_CLEANUP_CHARS = 30
const PUNCTUATION_DENSITY_WINDOW = 40

const ZERO_WIDTH_RE = /[\u200b-\u200d\ufeff\ufffd]/g
const CJK_SPACE_RE =
  /(?<=[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef])\s+(?=[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef])/g
const SPACE_BEFORE_CJK_PUNCT_RE = /\s+([，。！？；：、）】》」』])/g
const SENTENCE_END_RE = /[。！？!?][”’」』"'）)]*$/
const LYRICS_INTERNAL_BREAK_RE = /([。！？!?][”’」』"'）)]*)\s*(?=\S)/g
const ASCII_WORD_CHAR_RE = /^[A-Za-z0-9]$/
const PUNCTUATION_COUNT_RE = /[，。！？；：、,.!?;:]/g
const CJK_CHAR_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/g
const STRIP_PUNCT_AND_SPACE_RE = /[\s\p{P}\p{S}]+/gu

function cleanSegmentText(raw: string, language: TranscribeLanguage): string {
  let text = raw.replace(ZERO_WIDTH_RE, '').replace(/\s+/g, ' ').trim()
  if (!text) return ''

  if (!LANGUAGE_REGISTRY[language].joinWithSpace) {
    text = text
      .replace(CJK_SPACE_RE, '')
      .replace(SPACE_BEFORE_CJK_PUNCT_RE, '$1')
  }
  return text
}

export function assembleTranscript(
  segments: ReadonlyArray<RawSegment>,
  language: TranscribeLanguage,
  contentType: TranscribeContentType = 'speech',
): { text: string; segments: Array<TranscriptSegment> } {
  const { joinWithSpace } = LANGUAGE_REGISTRY[language]
  let text = ''
  let paragraphLength = 0
  let lastEndMs: number | null = null
  const assembled: Array<TranscriptSegment> = []

  for (const segment of segments) {
    let cleaned = cleanSegmentText(segment.text, language)
    if (!cleaned) continue

    if (contentType === 'lyrics') {
      cleaned = cleaned.replace(LYRICS_INTERNAL_BREAK_RE, '$1\n')
    }

    const startMs = Math.max(0, Math.round(segment.startMs))
    const endMs = Math.max(startMs, Math.round(segment.endMs))

    let separator = ''
    if (text.length > 0) {
      if (contentType === 'lyrics') {
        const stanzaBreak =
          lastEndMs !== null && startMs - lastEndMs >= LYRICS_STANZA_PAUSE_MS
        separator = stanzaBreak ? '\n\n' : '\n'
        paragraphLength = 0
      } else {
        const pauseBreak =
          lastEndMs !== null && startMs - lastEndMs >= PAUSE_PARAGRAPH_MS
        const sentenceBreak =
          paragraphLength >= PARAGRAPH_SENTENCE_BREAK_CHARS &&
          SENTENCE_END_RE.test(text)

        if (pauseBreak || sentenceBreak) {
          separator = '\n'
          paragraphLength = 0
        } else if (joinWithSpace) {
          separator = ' '
        } else {
          const prevChar = text[text.length - 1]
          const nextChar = cleaned[0]
          if (
            ASCII_WORD_CHAR_RE.test(prevChar) &&
            ASCII_WORD_CHAR_RE.test(nextChar)
          ) {
            separator = ' '
          }
        }
      }
    }

    text += separator
    const charStart = text.length
    text += cleaned
    const charEnd = text.length

    paragraphLength +=
      (separator.includes('\n') ? 0 : separator.length) + cleaned.length
    lastEndMs = endMs

    assembled.push({ startMs, endMs, charStart, charEnd })
  }

  return { text, segments: assembled }
}

export function needsPunctuationCleanup(
  text: string,
  language: TranscribeLanguage,
): boolean {
  const trimmed = text.trim()
  if (trimmed.length < MIN_CLEANUP_CHARS) return false

  const punctMatches = trimmed.match(PUNCTUATION_COUNT_RE)
  const punctCount = punctMatches ? punctMatches.length : 0

  if (!LANGUAGE_REGISTRY[language].joinWithSpace) {
    const cjkMatches = trimmed.match(CJK_CHAR_RE)
    const cjkCount = cjkMatches ? cjkMatches.length : 0
    const baseCount =
      cjkCount >= MIN_CLEANUP_CHARS
        ? cjkCount
        : trimmed.replace(/\s+/g, '').length
    if (baseCount < MIN_CLEANUP_CHARS) return false
    return punctCount * PUNCTUATION_DENSITY_WINDOW < baseCount
  }

  const compactLength = trimmed.replace(/\s+/g, '').length
  if (compactLength < MIN_CLEANUP_CHARS) return false
  return punctCount * PUNCTUATION_DENSITY_WINDOW < compactLength
}

export function PUNCTUATION_SYSTEM_PROMPT(
  language: TranscribeLanguage,
): string {
  const { label } = LANGUAGE_REGISTRY[language]
  return [
    `You restore natural punctuation and paragraph breaks for a ${label} transcript.`,
    'Rules:',
    '- Keep every original word and character intact in the same order.',
    '- Only add or adjust punctuation marks and paragraph line breaks.',
    '- Do not summarize, translate, paraphrase, omit, or add commentary.',
    '- Return only the cleaned transcript text.',
  ].join('\n')
}

function normalizeForComparison(text: string): string {
  return text
    .normalize('NFKC')
    .replace(STRIP_PUNCT_AND_SPACE_RE, '')
    .toLowerCase()
}

function charOverlapRatio(a: string, b: string): number {
  const counts = new Map<string, number>()
  for (const ch of a) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1)
  }
  let matched = 0
  for (const ch of b) {
    const remaining = counts.get(ch) ?? 0
    if (remaining > 0) {
      matched++
      counts.set(ch, remaining - 1)
    }
  }
  return matched / Math.max(a.length, b.length)
}

function bigramOverlapRatio(a: string, b: string): number {
  const counts = new Map<string, number>()
  const totalA = a.length - 1
  const totalB = b.length - 1
  for (let i = 0; i < totalA; i++) {
    const bg = a.slice(i, i + 2)
    counts.set(bg, (counts.get(bg) ?? 0) + 1)
  }
  let matched = 0
  for (let i = 0; i < totalB; i++) {
    const bg = b.slice(i, i + 2)
    const remaining = counts.get(bg) ?? 0
    if (remaining > 0) {
      matched++
      counts.set(bg, remaining - 1)
    }
  }
  return matched / Math.max(totalA, totalB)
}

export function acceptCleanedTranscript(
  original: string,
  cleaned: string,
): string | null {
  const trimmed = cleaned
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim()
  if (!trimmed) return null

  const normOrig = normalizeForComparison(original)
  const normClean = normalizeForComparison(trimmed)
  if (!normOrig || !normClean) return null

  const lengthRatio = normClean.length / normOrig.length
  if (lengthRatio < 0.92 || lengthRatio > 1.08) return null

  if (charOverlapRatio(normOrig, normClean) < 0.92) return null

  if (normOrig.length >= 10 && bigramOverlapRatio(normOrig, normClean) < 0.88) {
    return null
  }

  return trimmed
}

const JSON_FENCE_RE = /^```(?:json)?\s*([\s\S]*?)\s*```$/i

const TIMESTAMP_CLOCK_RE = /^(\d{1,3}):(\d{1,2})(?::(\d{1,2}))?(?:\.(\d+))?$/

export const GEMINI_CHUNK_STEP_SEC = 60
export const GEMINI_CHUNK_OVERLAP_SEC = 8
export const GEMINI_CHUNK_MIN_DURATION_SEC = 75
export const GEMINI_CHUNK_MAX_DURATION_SEC = 12 * 60
const GEMINI_CHUNK_MIN_TAIL_SEC = 15
const GEMINI_SEAM_DEDUPE_MS = 2500

export interface GeminiTimeChunk {
  windowStartSec: number
  windowEndSec: number
  ownStartMs: number
  ownEndMs: number
}

function parseGeminiJson(
  raw: string,
): { ok: true; value: unknown } | { ok: false } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: false }

  const fenced = trimmed.match(JSON_FENCE_RE)
  const candidate = fenced ? fenced[1].trim() : trimmed

  try {
    return { ok: true, value: JSON.parse(candidate) }
  } catch {
    return { ok: false }
  }
}

export function isEmptyGeminiSegmentsPayload(raw: string): boolean {
  const parsed = parseGeminiJson(raw)
  if (!parsed.ok) return false

  if (Array.isArray(parsed.value)) {
    return parsed.value.length === 0
  }
  if (typeof parsed.value === 'object' && parsed.value !== null) {
    const segments = (parsed.value as { segments?: unknown }).segments
    return Array.isArray(segments) && segments.length === 0
  }
  return false
}

export function parseGeminiContentType(
  raw: string,
): TranscribeContentType | undefined {
  const parsed = parseGeminiJson(raw)
  if (!parsed.ok || typeof parsed.value !== 'object' || parsed.value === null) {
    return undefined
  }
  const contentType = (parsed.value as { contentType?: unknown }).contentType
  return contentType === 'lyrics' || contentType === 'speech'
    ? contentType
    : undefined
}

export function buildGeminiTimeChunks(
  durationSec: number,
): Array<GeminiTimeChunk> {
  if (
    !Number.isFinite(durationSec) ||
    durationSec <= GEMINI_CHUNK_MIN_DURATION_SEC ||
    durationSec > GEMINI_CHUNK_MAX_DURATION_SEC
  ) {
    return []
  }

  const totalSec = Math.ceil(durationSec)
  const windows: Array<{ windowStartSec: number; windowEndSec: number }> = []

  for (let start = 0; start < totalSec; start += GEMINI_CHUNK_STEP_SEC) {
    const isFinal =
      totalSec - (start + GEMINI_CHUNK_STEP_SEC) <= GEMINI_CHUNK_MIN_TAIL_SEC
    const windowEndSec = isFinal
      ? totalSec
      : Math.min(
          totalSec,
          start + GEMINI_CHUNK_STEP_SEC + GEMINI_CHUNK_OVERLAP_SEC,
        )
    windows.push({ windowStartSec: start, windowEndSec })
    if (isFinal) break
  }

  return windows.map((window, i) => {
    const prev = i > 0 ? windows[i - 1] : null
    const next = i < windows.length - 1 ? windows[i + 1] : null
    const ownStartMs = prev
      ? Math.round(((window.windowStartSec + prev.windowEndSec) / 2) * 1000)
      : 0
    const ownEndMs = next
      ? Math.round(((next.windowStartSec + window.windowEndSec) / 2) * 1000)
      : Number.POSITIVE_INFINITY
    return {
      windowStartSec: window.windowStartSec,
      windowEndSec: window.windowEndSec,
      ownStartMs,
      ownEndMs,
    }
  })
}

export function normalizeGeminiChunkSegments(
  segments: ReadonlyArray<RawSegment>,
  chunk: GeminiTimeChunk,
): Array<RawSegment> {
  if (segments.length === 0) return []

  const windowStartMs = chunk.windowStartSec * 1000
  const windowEndMs = chunk.windowEndSec * 1000
  const windowDurationMs = windowEndMs - windowStartMs

  let offsetMs = 0
  if (chunk.windowStartSec >= 15) {
    const allRelative = segments.every(
      (seg) => seg.startMs < windowStartMs - 5000,
    )
    const maxEndMs = segments.reduce(
      (max, seg) => Math.max(max, Math.max(seg.startMs, seg.endMs)),
      0,
    )
    if (allRelative && maxEndMs <= windowDurationMs + 10_000) {
      offsetMs = windowStartMs
    }
  }

  const normalized: Array<RawSegment> = []
  for (const seg of segments) {
    const startMs = seg.startMs + offsetMs
    const endMs = Math.max(startMs, seg.endMs + offsetMs)
    if (startMs > windowEndMs + 2000 || endMs < windowStartMs - 2000) {
      continue
    }
    if (startMs < chunk.ownStartMs || startMs >= chunk.ownEndMs) {
      continue
    }
    normalized.push({ startMs, endMs, text: seg.text })
  }
  return normalized
}

function isSeamDuplicate(prev: RawSegment, next: RawSegment): boolean {
  if (Math.abs(next.startMs - prev.startMs) > GEMINI_SEAM_DEDUPE_MS) {
    return false
  }
  const normPrev = normalizeForComparison(prev.text)
  const normNext = normalizeForComparison(next.text)
  if (normPrev === normNext) return true
  if (!normPrev || !normNext) return false
  if (normPrev.includes(normNext) || normNext.includes(normPrev)) return true
  return charOverlapRatio(normPrev, normNext) >= 0.7
}

export function mergeGeminiChunkResults(
  results: ReadonlyArray<{
    chunk: GeminiTimeChunk
    segments?: ReadonlyArray<RawSegment>
    contentType?: TranscribeContentType
  }>,
): { segments: Array<RawSegment>; contentType?: TranscribeContentType } {
  const ordered = [...results].sort(
    (a, b) => a.chunk.windowStartSec - b.chunk.windowStartSec,
  )

  const merged: Array<RawSegment> = []
  let hasLyrics = false
  let hasSpeech = false

  for (const item of ordered) {
    if (item.contentType === 'lyrics') hasLyrics = true
    else if (item.contentType === 'speech') hasSpeech = true

    if (!item.segments || item.segments.length === 0) continue

    const normalized = normalizeGeminiChunkSegments(item.segments, item.chunk)
    normalized.sort((a, b) => a.startMs - b.startMs)

    for (const seg of normalized) {
      const prev = merged[merged.length - 1]
      if (prev) {
        if (isSeamDuplicate(prev, seg)) continue
        if (prev.endMs > seg.startMs) {
          prev.endMs = Math.max(prev.startMs, seg.startMs)
        }
      }
      merged.push(seg)
    }
  }

  const contentType: TranscribeContentType | undefined = hasLyrics
    ? 'lyrics'
    : hasSpeech
      ? 'speech'
      : undefined

  return {
    segments: merged,
    ...(contentType ? { contentType } : {}),
  }
}

export function parseTimestampToMs(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0
      ? Math.round(value * 1000)
      : null
  }
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null

  const match = trimmed.match(TIMESTAMP_CLOCK_RE)
  if (match) {
    const [, first, second, third, frac] = match
    const fracSeconds = frac ? Number(`0.${frac}`) : 0
    const totalSeconds =
      third !== undefined
        ? Number(first) * 3600 +
          Number(second) * 60 +
          Number(third) +
          fracSeconds
        : Number(first) * 60 + Number(second) + fracSeconds
    return Number.isFinite(totalSeconds) && totalSeconds >= 0
      ? Math.round(totalSeconds * 1000)
      : null
  }

  const numeric = Number(trimmed)
  return Number.isFinite(numeric) && numeric >= 0
    ? Math.round(numeric * 1000)
    : null
}

export function parseGeminiSegments(raw: string): {
  segments?: Array<RawSegment>
  plainText?: string
  contentType?: TranscribeContentType
} {
  const trimmed = raw.trim()
  if (!trimmed) return { plainText: '' }

  const json = parseGeminiJson(trimmed)
  if (!json.ok) return { plainText: trimmed }
  const parsed = json.value

  let items: Array<unknown> | null = null
  let contentType: TranscribeContentType | undefined
  if (Array.isArray(parsed)) {
    items = parsed
  } else if (
    typeof parsed === 'object' &&
    parsed !== null &&
    Array.isArray((parsed as { segments?: unknown }).segments)
  ) {
    const obj = parsed as { segments: Array<unknown>; contentType?: unknown }
    items = obj.segments
    if (obj.contentType === 'lyrics' || obj.contentType === 'speech') {
      contentType = obj.contentType
    }
  }

  if (!items) return { plainText: trimmed }

  const segments: Array<RawSegment> = []
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue
    const record = item as Record<string, unknown>
    const rawStart = record.startTime ?? record.startSec ?? record.start
    const rawEnd = record.endTime ?? record.endSec ?? record.end
    const rawText = record.text

    const startMs = parseTimestampToMs(rawStart)
    if (startMs === null) continue
    if (typeof rawText !== 'string' || !rawText.trim()) continue

    const parsedEnd = parseTimestampToMs(rawEnd)
    const endMs = parsedEnd !== null ? Math.max(startMs, parsedEnd) : startMs

    segments.push({ startMs, endMs, text: rawText.trim() })
  }

  if (segments.length > 0) {
    return { segments, ...(contentType ? { contentType } : {}) }
  }

  return { plainText: trimmed }
}
