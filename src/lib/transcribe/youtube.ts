import { LANGUAGE_REGISTRY } from './types'
import type { RawSegment, TranscribeLanguage } from './types'

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
])

const CAPTION_HOSTS = new Set(['youtube.com', 'www.youtube.com'])

const SOUND_CUE_ONLY_RE =
  /^(?:\s*(?:\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）|♪[^♪]*♪|♫[^♫]*♫)\s*)+$/

const MIN_PREFERRED_BITRATE = 40_000

export interface YouTubeCaptionTrack {
  baseUrl?: string
  languageCode?: string
  kind?: string
  name?: {
    simpleText?: string
    runs?: Array<{ text?: string }>
  }
}

export interface YouTubeAdaptiveFormat {
  itag?: number
  url?: string
  signatureCipher?: string
  cipher?: string
  mimeType?: string
  bitrate?: number
  averageBitrate?: number
  contentLength?: string | number
  audioQuality?: string
}

export function parseYouTubeVideoId(input: string): string | null {
  const trimmed = input.trim()
  if (!trimmed) return null

  const normalizedInput =
    !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) &&
    /^(?:(?:www\.|m\.|music\.)?youtube\.com|youtu\.be)\//i.test(trimmed)
      ? `https://${trimmed}`
      : trimmed

  let parsed: URL
  try {
    parsed = new URL(normalizedInput)
  } catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null
  }

  const host = parsed.hostname.toLowerCase()
  const segments = parsed.pathname.split('/').filter(Boolean)

  let candidate: string | null = null
  if (host === 'youtu.be') {
    candidate = segments.length === 1 ? segments[0] : null
  } else if (YOUTUBE_HOSTS.has(host)) {
    if (segments[0] === 'watch') {
      candidate = parsed.searchParams.get('v')
    } else if (
      (segments[0] === 'shorts' ||
        segments[0] === 'embed' ||
        segments[0] === 'live') &&
      segments.length >= 2
    ) {
      candidate = segments[1]
    }
  }

  if (!candidate || !YOUTUBE_VIDEO_ID_RE.test(candidate)) {
    return null
  }
  return candidate
}

export function canonicalYouTubeUrl(videoId: string): string {
  return `https://www.youtube.com/watch?v=${videoId}`
}

export function isAllowedYouTubeCaptionUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password || parsed.port) return false
  const host = parsed.hostname.toLowerCase()
  return CAPTION_HOSTS.has(host) && parsed.pathname === '/api/timedtext'
}

export function isAllowedYouTubeAudioUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:') return false
  if (parsed.username || parsed.password || parsed.port) return false
  const host = parsed.hostname.toLowerCase()
  const suffix = '.googlevideo.com'
  return host.endsWith(suffix) && host.length > suffix.length
}

interface CaptionMatch {
  track: YouTubeCaptionTrack
  isAsr: boolean
  prefixIndex: number
  isExact: boolean
}

function matchLanguagePrefix(
  languageCode: string,
  prefixes: ReadonlyArray<string>,
): { prefixIndex: number; isExact: boolean } | null {
  const normalized = languageCode.trim().toLowerCase().replace(/_/g, '-')
  if (!normalized) return null

  const exactIndex = prefixes.indexOf(normalized)
  if (exactIndex !== -1) {
    return { prefixIndex: exactIndex, isExact: true }
  }

  let bestIndex = -1
  let bestLength = -1
  for (let i = 0; i < prefixes.length; i++) {
    const prefix = prefixes[i]
    if (normalized.startsWith(`${prefix}-`) && prefix.length > bestLength) {
      bestIndex = i
      bestLength = prefix.length
    }
  }
  if (bestIndex === -1) return null
  return { prefixIndex: bestIndex, isExact: false }
}

export function selectCaptionTrack(
  tracks: ReadonlyArray<YouTubeCaptionTrack>,
  language: TranscribeLanguage,
): YouTubeCaptionTrack | null {
  const { captionPrefixes } = LANGUAGE_REGISTRY[language]
  const matches: Array<CaptionMatch> = []

  for (const track of tracks) {
    if (!track.baseUrl || !track.languageCode) continue
    const match = matchLanguagePrefix(track.languageCode, captionPrefixes)
    if (!match) continue
    matches.push({
      track,
      isAsr: track.kind === 'asr',
      prefixIndex: match.prefixIndex,
      isExact: match.isExact,
    })
  }

  if (matches.length === 0) return null

  matches.sort((a, b) => {
    if (a.isAsr !== b.isAsr) return a.isAsr ? 1 : -1
    if (a.prefixIndex !== b.prefixIndex) return a.prefixIndex - b.prefixIndex
    if (a.isExact !== b.isExact) return a.isExact ? -1 : 1
    return 0
  })

  return matches[0].track
}

function cleanCaptionText(raw: string): string {
  const normalized = raw.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim()
  if (!normalized) return ''
  if (SOUND_CUE_ONLY_RE.test(normalized)) return ''
  return normalized
}

export function parseJson3Captions(raw: string): Array<RawSegment> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray((parsed as { events?: unknown }).events)
  ) {
    return []
  }

  const events = (parsed as { events: Array<unknown> }).events
  const segments: Array<RawSegment> = []

  for (const entry of events) {
    if (!entry || typeof entry !== 'object') continue
    const event = entry as {
      tStartMs?: unknown
      dDurationMs?: unknown
      segs?: unknown
    }
    if (!Array.isArray(event.segs)) continue

    const joined = event.segs
      .map((seg) =>
        seg &&
        typeof seg === 'object' &&
        typeof (seg as { utf8?: unknown }).utf8 === 'string'
          ? (seg as { utf8: string }).utf8
          : '',
      )
      .join('')

    const text = cleanCaptionText(joined)
    if (!text) continue

    const startMs =
      typeof event.tStartMs === 'number' &&
      Number.isFinite(event.tStartMs) &&
      event.tStartMs >= 0
        ? Math.round(event.tStartMs)
        : 0
    const durationMs =
      typeof event.dDurationMs === 'number' &&
      Number.isFinite(event.dDurationMs) &&
      event.dDurationMs > 0
        ? Math.round(event.dDurationMs)
        : 0

    segments.push({
      startMs,
      endMs: startMs + durationMs,
      text,
    })
  }

  return segments
}

const NAMED_XML_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeXmlEntities(input: string): string {
  return input.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|(amp|lt|gt|quot|apos));/g,
    (
      match,
      hex: string | undefined,
      dec: string | undefined,
      named: string | undefined,
    ) => {
      if (hex) {
        const code = Number.parseInt(hex, 16)
        return Number.isFinite(code) ? String.fromCodePoint(code) : match
      }
      if (dec) {
        const code = Number.parseInt(dec, 10)
        return Number.isFinite(code) ? String.fromCodePoint(code) : match
      }
      if (named && named in NAMED_XML_ENTITIES) {
        return NAMED_XML_ENTITIES[named]
      }
      return match
    },
  )
}

function readXmlAttribute(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`)
  const match = re.exec(attrs)
  return match ? (match[1] ?? match[2] ?? null) : null
}

export function parseTimedTextXml(raw: string): Array<RawSegment> {
  if (!raw.trim()) return []

  const format3Segments: Array<RawSegment> = []
  const pRe = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi
  let match: RegExpExecArray | null
  while ((match = pRe.exec(raw)) !== null) {
    const attrs = match[1]
    const inner = match[2].replace(/<[^>]+>/g, '')
    const text = cleanCaptionText(decodeXmlEntities(inner))
    if (!text) continue

    const tAttr = readXmlAttribute(attrs, 't')
    const dAttr = readXmlAttribute(attrs, 'd')
    const startMs = tAttr ? Number(tAttr) : 0
    const durationMs = dAttr ? Number(dAttr) : 0
    const safeStart =
      Number.isFinite(startMs) && startMs >= 0 ? Math.round(startMs) : 0
    const safeDuration =
      Number.isFinite(durationMs) && durationMs > 0 ? Math.round(durationMs) : 0

    format3Segments.push({
      startMs: safeStart,
      endMs: safeStart + safeDuration,
      text,
    })
  }
  if (format3Segments.length > 0) return format3Segments

  const legacySegments: Array<RawSegment> = []
  const textRe = /<text\b([^>]*)>([\s\S]*?)<\/text>/gi
  while ((match = textRe.exec(raw)) !== null) {
    const attrs = match[1]
    const inner = match[2].replace(/<[^>]+>/g, '')
    const text = cleanCaptionText(decodeXmlEntities(inner))
    if (!text) continue

    const startAttr = readXmlAttribute(attrs, 'start')
    const durAttr = readXmlAttribute(attrs, 'dur')
    const startSec = startAttr ? Number(startAttr) : 0
    const durSec = durAttr ? Number(durAttr) : 0
    const safeStart =
      Number.isFinite(startSec) && startSec >= 0
        ? Math.round(startSec * 1000)
        : 0
    const safeDuration =
      Number.isFinite(durSec) && durSec > 0 ? Math.round(durSec * 1000) : 0

    legacySegments.push({
      startMs: safeStart,
      endMs: safeStart + safeDuration,
      text,
    })
  }

  return legacySegments
}

function parseContentLength(value: string | number | undefined): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
  }
  return null
}

function audioMimeRank(mimeType: string): number {
  const lower = mimeType.toLowerCase()
  if (lower.startsWith('audio/mp4')) return 0
  if (lower.startsWith('audio/webm')) return 1
  return 2
}

function effectiveBitrate(format: YouTubeAdaptiveFormat): number {
  const raw = format.averageBitrate ?? format.bitrate
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? raw
    : 128_000
}

export function selectAudioFormat(
  formats: ReadonlyArray<YouTubeAdaptiveFormat>,
  maxBytes: number,
): YouTubeAdaptiveFormat | null {
  const candidates = formats.filter((format) => {
    if (!format.url || format.signatureCipher || format.cipher) return false
    if (!format.mimeType?.toLowerCase().startsWith('audio/')) return false
    if (!isAllowedYouTubeAudioUrl(format.url)) return false
    const length = parseContentLength(format.contentLength)
    if (length !== null && length > maxBytes) return false
    return true
  })

  if (candidates.length === 0) return null

  candidates.sort((a, b) => {
    const rankDiff =
      audioMimeRank(a.mimeType ?? '') - audioMimeRank(b.mimeType ?? '')
    if (rankDiff !== 0) return rankDiff

    const bitrateA = effectiveBitrate(a)
    const bitrateB = effectiveBitrate(b)
    const okA = bitrateA >= MIN_PREFERRED_BITRATE
    const okB = bitrateB >= MIN_PREFERRED_BITRATE
    if (okA !== okB) return okA ? -1 : 1
    return okA ? bitrateA - bitrateB : bitrateB - bitrateA
  })

  return candidates[0]
}
