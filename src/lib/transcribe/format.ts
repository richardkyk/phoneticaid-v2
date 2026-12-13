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

export function parseGeminiSegments(raw: string): {
  segments?: Array<RawSegment>
  plainText?: string
  contentType?: TranscribeContentType
} {
  const trimmed = raw.trim()
  if (!trimmed) return { plainText: '' }

  const fenced = trimmed.match(JSON_FENCE_RE)
  const candidate = fenced ? fenced[1].trim() : trimmed

  let parsed: unknown
  try {
    parsed = JSON.parse(candidate)
  } catch {
    return { plainText: trimmed }
  }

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
    const rawStart = record.startSec ?? record.start
    const rawEnd = record.endSec ?? record.end
    const rawText = record.text

    if (
      typeof rawStart !== 'number' ||
      !Number.isFinite(rawStart) ||
      rawStart < 0
    ) {
      continue
    }
    if (typeof rawText !== 'string' || !rawText.trim()) continue

    const startMs = Math.round(rawStart * 1000)
    const endMs =
      typeof rawEnd === 'number' && Number.isFinite(rawEnd)
        ? Math.max(startMs, Math.round(rawEnd * 1000))
        : startMs

    segments.push({ startMs, endMs, text: rawText.trim() })
  }

  if (segments.length > 0) {
    return { segments, ...(contentType ? { contentType } : {}) }
  }

  return { plainText: trimmed }
}
