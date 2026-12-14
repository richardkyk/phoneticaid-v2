import { env } from '@/env'
import { providers } from '@/lib/translate/providers'
import { serverProviders } from '@/lib/translate/server'
import {
  TRANSCRIBE_ERROR_MESSAGES,
  UserFacingTranscribeError,
  toUserFacingTranscribeError,
} from './errors'
import {
  PUNCTUATION_SYSTEM_PROMPT,
  acceptCleanedTranscript,
  assembleTranscript,
  buildGeminiTimeChunks,
  isEmptyGeminiSegmentsPayload,
  mergeGeminiChunkResults,
  needsPunctuationCleanup,
  parseGeminiContentType,
  parseGeminiSegments,
} from './format'
import type { GeminiTimeChunk } from './format'
import {
  LANGUAGE_REGISTRY,
  MAX_AUDIO_BYTES,
  enabledLanguageSchema,
  youtubeRequestSchema,
} from './types'
import type {
  EnabledTranscribeLanguage,
  ProjectSource,
  RawSegment,
  TranscribeContentType,
  TranscribeEvent,
  TranscribeLanguage,
  TranscribeMethod,
  TranscribeMode,
  TranscriptResult,
  TranscriptSegment,
} from './types'
import {
  canonicalYouTubeUrl,
  isAllowedYouTubeAudioUrl,
  isAllowedYouTubeCaptionUrl,
  parseJson3Captions,
  parseTimedTextXml,
  parseYouTubeVideoId,
  selectAudioFormat,
  selectCaptionTrack,
} from './youtube'
import type { YouTubeAdaptiveFormat, YouTubeCaptionTrack } from './youtube'

const MAX_JSON_BODY_BYTES = 64 * 1024
const MULTIPART_OVERHEAD_BYTES = 1024 * 1024
const WORKERS_AI_MAX_AUDIO_BYTES = 10 * 1024 * 1024
const PUNCTUATION_CHUNK_MAX_CHARS = 4000
const BASE64_CHUNK_SIZE = 0x4000

const ANDROID_CLIENT_VERSION = '20.10.38'
const ANDROID_USER_AGENT = `com.google.android.youtube/${ANDROID_CLIENT_VERSION} (Linux; U; Android 14) gzip`

class AudioTooLargeError extends Error {
  constructor(limitMb = Math.round(MAX_AUDIO_BYTES / (1024 * 1024))) {
    super(`Audio exceeds the ${limitMb} MB limit.`)
    this.name = 'AudioTooLargeError'
  }
}

export type ParsedRequest =
  | {
      kind: 'youtube'
      videoId: string
      url: string
      language: EnabledTranscribeLanguage
      mode: TranscribeMode
      cleanPunctuation: boolean
    }
  | {
      kind: 'audio'
      bytes: Uint8Array
      mimeType: string
      filename: string
      title: string
      language: EnabledTranscribeLanguage
      cleanPunctuation: boolean
    }

interface InnertubePlayerResponse {
  playabilityStatus?: {
    status?: string
    reason?: string
  }
  videoDetails?: {
    title?: string
    lengthSeconds?: string | number
  }
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: Array<YouTubeCaptionTrack>
    }
  }
  streamingData?: {
    adaptiveFormats?: Array<YouTubeAdaptiveFormat>
  }
}

export function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}

function stripExtension(filename: string): string {
  const base = filename.replace(/^.*[\\/]/, '').trim()
  const withoutExt = base.replace(/\.[^.]+$/, '').trim()
  return withoutExt || 'Audio Transcript'
}

function guessAudioFilename(mimeType: string): string {
  const lower = mimeType.toLowerCase()
  if (lower.includes('mp4') || lower.includes('m4a')) return 'audio.m4a'
  if (lower.includes('webm')) return 'audio.webm'
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'audio.mp3'
  if (lower.includes('wav')) return 'audio.wav'
  if (lower.includes('ogg')) return 'audio.ogg'
  return 'audio.m4a'
}

function normalizeMimeType(raw: string | undefined): string {
  const base = raw?.split(';')[0]?.trim().toLowerCase()
  return base && base.includes('/') ? base : 'audio/mp4'
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const parts: Array<string> = []
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const slice = bytes.subarray(
      i,
      Math.min(i + BASE64_CHUNK_SIZE, bytes.length),
    )
    parts.push(String.fromCharCode(...slice))
  }
  return btoa(parts.join(''))
}

export async function parseIncomingRequest(
  request: Request,
): Promise<ParsedRequest | Response> {
  const contentType = (request.headers.get('content-type') ?? '').toLowerCase()

  if (contentType.includes('application/json')) {
    const contentLength = Number(request.headers.get('content-length') ?? '0')
    if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
      return jsonError('Request payload is too large', 413)
    }

    let rawBody: string
    try {
      rawBody = await request.text()
    } catch {
      return jsonError('Invalid request body', 400)
    }
    if (rawBody.length > MAX_JSON_BODY_BYTES) {
      return jsonError('Request payload is too large', 413)
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(rawBody)
    } catch {
      return jsonError('Invalid JSON payload', 400)
    }

    const parsed = youtubeRequestSchema.safeParse(parsedJson)
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message
      return jsonError(firstIssue ?? 'Invalid YouTube import request', 400)
    }

    const videoId = parseYouTubeVideoId(parsed.data.url)
    if (!videoId) {
      return jsonError(
        'Enter a valid YouTube link (youtube.com/watch, youtu.be, shorts, or live)',
        400,
      )
    }

    return {
      kind: 'youtube',
      videoId,
      url: canonicalYouTubeUrl(videoId),
      language: parsed.data.language,
      mode: parsed.data.mode,
      cleanPunctuation: parsed.data.cleanPunctuation,
    }
  }

  if (contentType.includes('multipart/form-data')) {
    const contentLength = Number(request.headers.get('content-length') ?? '0')
    if (
      Number.isFinite(contentLength) &&
      contentLength > MAX_AUDIO_BYTES + MULTIPART_OVERHEAD_BYTES
    ) {
      return jsonError('Audio file exceeds the 24 MB limit', 413)
    }

    let form: FormData
    try {
      form = await request.formData()
    } catch {
      return jsonError('Invalid multipart upload', 400)
    }

    const entry = form.get('file')
    if (!(entry instanceof File) || entry.size === 0) {
      return jsonError('Choose an audio file to transcribe', 400)
    }
    if (entry.size > MAX_AUDIO_BYTES) {
      return jsonError('Audio file exceeds the 24 MB limit', 413)
    }

    const languageRaw = form.get('language')
    const languageParsed = enabledLanguageSchema.safeParse(
      typeof languageRaw === 'string' && languageRaw.trim()
        ? languageRaw.trim()
        : 'zh',
    )
    if (!languageParsed.success) {
      return jsonError('Unsupported transcription language', 400)
    }

    const cleanRaw = form.get('cleanPunctuation')
    const cleanPunctuation =
      typeof cleanRaw === 'string' ? cleanRaw !== 'false' : true

    const titleRaw = form.get('title')
    const customTitle = typeof titleRaw === 'string' ? titleRaw.trim() : ''
    const title = (customTitle || stripExtension(entry.name)).slice(0, 200)

    const bytes = new Uint8Array(await entry.arrayBuffer())
    if (bytes.byteLength === 0) {
      return jsonError('Audio file is empty', 400)
    }
    if (bytes.byteLength > MAX_AUDIO_BYTES) {
      return jsonError('Audio file exceeds the 24 MB limit', 413)
    }

    const mimeType = normalizeMimeType(entry.type)
    const filename = entry.name?.trim() || guessAudioFilename(mimeType)

    return {
      kind: 'audio',
      bytes,
      mimeType,
      filename,
      title,
      language: languageParsed.data,
      cleanPunctuation,
    }
  }

  return jsonError(
    'Expected application/json or multipart/form-data request',
    400,
  )
}

async function fetchInnertubePlayer(
  videoId: string,
  signal?: AbortSignal,
): Promise<InnertubePlayerResponse> {
  const res = await fetch(
    'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': ANDROID_USER_AGENT,
        'X-YouTube-Client-Name': '3',
        'X-YouTube-Client-Version': ANDROID_CLIENT_VERSION,
      },
      body: JSON.stringify({
        videoId,
        context: {
          client: {
            clientName: 'ANDROID',
            clientVersion: ANDROID_CLIENT_VERSION,
            androidSdkVersion: 34,
            hl: 'zh-CN',
          },
        },
      }),
      signal,
    },
  )

  if (!res.ok) {
    throw new Error(`YouTube player request failed (${res.status})`)
  }
  return (await res.json()) as InnertubePlayerResponse
}

export type YouTubeOEmbedProbe =
  | { status: 'ok'; title: string | null }
  | { status: 'not-found' }
  | { status: 'unknown' }

export async function probeYouTubeOEmbed(
  url: string,
  signal?: AbortSignal,
): Promise<YouTubeOEmbedProbe> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`,
      { signal },
    )
    if (res.status === 400 || res.status === 401 || res.status === 404) {
      return { status: 'not-found' }
    }
    if (!res.ok) return { status: 'unknown' }
    const data = (await res.json()) as { title?: unknown }
    const title =
      typeof data.title === 'string' && data.title.trim()
        ? data.title.trim()
        : null
    return { status: 'ok', title }
  } catch {
    return { status: 'unknown' }
  }
}

export async function fetchYouTubeOEmbedTitle(
  url: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const probe = await probeYouTubeOEmbed(url, signal)
  return probe.status === 'ok' ? probe.title : null
}

async function fetchCaptionSegments(
  baseUrl: string,
  signal?: AbortSignal,
): Promise<Array<RawSegment>> {
  if (!isAllowedYouTubeCaptionUrl(baseUrl)) {
    throw new Error('Blocked unexpected YouTube caption URL')
  }

  const json3Url = new URL(baseUrl)
  json3Url.searchParams.set('fmt', 'json3')
  const json3Href = json3Url.toString()

  if (isAllowedYouTubeCaptionUrl(json3Href)) {
    try {
      const res = await fetch(json3Href, {
        headers: { 'User-Agent': ANDROID_USER_AGENT },
        signal,
      })
      if (res.ok) {
        const body = await res.text()
        const segments = parseJson3Captions(body)
        if (segments.length > 0) return segments
      }
    } catch (err) {
      if (signal?.aborted) throw err
    }
  }

  const xmlRes = await fetch(baseUrl, {
    headers: { 'User-Agent': ANDROID_USER_AGENT },
    signal,
  })
  if (!xmlRes.ok) {
    throw new Error(`Could not download YouTube captions (${xmlRes.status})`)
  }
  const xml = await xmlRes.text()
  return parseTimedTextXml(xml)
}

async function downloadAudioWithLimit(
  url: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!isAllowedYouTubeAudioUrl(url)) {
    throw new Error('Blocked unexpected audio stream host')
  }

  const res = await fetch(url, {
    headers: { 'User-Agent': ANDROID_USER_AGENT },
    signal,
  })
  if (!res.ok) {
    throw new Error(`Audio stream download failed (${res.status})`)
  }

  const declared = Number(res.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel()
    throw new AudioTooLargeError()
  }

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer())
    if (buf.byteLength > maxBytes) throw new AudioTooLargeError()
    return buf
  }

  const reader = res.body.getReader()
  const chunks: Array<Uint8Array> = []
  let total = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new AudioTooLargeError()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

interface AsrResult {
  segments: Array<RawSegment>
  provider: string
}

async function transcribeWithOpenAI(
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
  language: TranscribeLanguage,
  signal?: AbortSignal,
): Promise<AsrResult> {
  const apiKey = env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OpenAI API key is not configured')

  const config = LANGUAGE_REGISTRY[language]
  const form = new FormData()
  form.append(
    'file',
    new Blob([bytes as BlobPart], { type: mimeType }),
    filename,
  )
  form.append('model', 'whisper-1')
  form.append('response_format', 'verbose_json')
  form.append('language', config.asrLanguage)
  form.append('prompt', config.whisperPrompt)

  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal,
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(
      `OpenAI Whisper failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`,
    )
  }

  const json = (await res.json()) as {
    text?: string
    segments?: Array<{ start?: number; end?: number; text?: string }>
  }

  const segments: Array<RawSegment> = []
  if (Array.isArray(json.segments) && json.segments.length > 0) {
    for (const seg of json.segments) {
      const text = seg.text?.trim()
      if (!text) continue
      const startMs =
        typeof seg.start === 'number' && Number.isFinite(seg.start)
          ? Math.max(0, Math.round(seg.start * 1000))
          : 0
      const endMs =
        typeof seg.end === 'number' && Number.isFinite(seg.end)
          ? Math.max(startMs, Math.round(seg.end * 1000))
          : startMs
      segments.push({ startMs, endMs, text })
    }
  } else if (typeof json.text === 'string' && json.text.trim()) {
    segments.push({ startMs: 0, endMs: 0, text: json.text.trim() })
  }

  if (segments.length === 0) {
    throw new Error('OpenAI Whisper returned an empty transcript')
  }

  return { segments, provider: 'openai-whisper' }
}

async function transcribeWithWorkersAI(
  bytes: Uint8Array,
  language: TranscribeLanguage,
  aiBinding: Ai,
): Promise<AsrResult> {
  if (bytes.byteLength > WORKERS_AI_MAX_AUDIO_BYTES) {
    throw new Error(
      'Audio exceeds the 10 MB Cloudflare Workers AI limit (configure OPENAI_API_KEY for files up to 24 MB)',
    )
  }

  const config = LANGUAGE_REGISTRY[language]
  const output = await aiBinding.run('@cf/openai/whisper-large-v3-turbo', {
    audio: uint8ArrayToBase64(bytes),
    language: config.asrLanguage,
    task: 'transcribe',
    vad_filter: true,
  })

  const segments: Array<RawSegment> = []
  if (Array.isArray(output.segments) && output.segments.length > 0) {
    for (const seg of output.segments) {
      const text = seg.text?.trim()
      if (!text) continue
      const startMs =
        typeof seg.start === 'number' && Number.isFinite(seg.start)
          ? Math.max(0, Math.round(seg.start * 1000))
          : 0
      const endMs =
        typeof seg.end === 'number' && Number.isFinite(seg.end)
          ? Math.max(startMs, Math.round(seg.end * 1000))
          : startMs
      segments.push({ startMs, endMs, text })
    }
  } else if (typeof output.text === 'string' && output.text.trim()) {
    segments.push({ startMs: 0, endMs: 0, text: output.text.trim() })
  }

  if (segments.length === 0) {
    throw new Error('Workers AI Whisper returned an empty transcript')
  }

  return { segments, provider: 'workers-ai-whisper' }
}

async function transcribeAudioBuffer(
  bytes: Uint8Array,
  mimeType: string,
  filename: string,
  language: TranscribeLanguage,
  aiBinding: Ai | undefined,
  signal?: AbortSignal,
): Promise<AsrResult> {
  const errors: Array<string> = []

  if (env.OPENAI_API_KEY) {
    try {
      return await transcribeWithOpenAI(
        bytes,
        mimeType,
        filename,
        language,
        signal,
      )
    } catch (err) {
      if (signal?.aborted) throw err
      errors.push(err instanceof Error ? err.message : 'OpenAI Whisper error')
    }
  }

  if (aiBinding) {
    try {
      return await transcribeWithWorkersAI(bytes, language, aiBinding)
    } catch (err) {
      if (signal?.aborted) throw err
      errors.push(
        err instanceof Error ? err.message : 'Workers AI Whisper error',
      )
    }
  }

  if (errors.length === 0) {
    throw new Error(
      'No audio transcription provider is available (configure OPENAI_API_KEY or Cloudflare Workers AI)',
    )
  }
  throw new Error(`Audio transcription failed: ${errors.join('; ')}`)
}

const GEMINI_TRANSCRIBE_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
] as const

const TRANSIENT_GEMINI_STATUSES = new Set([429, 500, 502, 503, 504])
const GEMINI_RETRY_DELAY_MS = 1500
const GEMINI_CHUNK_CONCURRENCY = 4

const ISO_DURATION_RE = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i

export function parseYouTubeWatchDurationSec(html: string): number | undefined {
  const lengthMatch = html.match(/"lengthSeconds"\s*:\s*"(\d+)"/)
  if (lengthMatch) {
    const parsed = Number(lengthMatch[1])
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }

  const metaMatch = html.match(
    /<meta\s+itemprop="duration"\s+content="([^"]+)"/i,
  )
  if (metaMatch) {
    const iso = metaMatch[1].trim().match(ISO_DURATION_RE)
    if (iso && (iso[1] || iso[2] || iso[3])) {
      const total =
        Number(iso[1] ?? 0) * 3600 +
        Number(iso[2] ?? 0) * 60 +
        Number(iso[3] ?? 0)
      if (total > 0) return total
    }
  }

  return undefined
}

async function fetchYouTubeWatchDurationSec(
  url: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal,
    })
    if (!res.ok) return undefined
    const html = await res.text()
    return parseYouTubeWatchDurationSec(html)
  } catch (err) {
    if (signal?.aborted) throw err
    return undefined
  }
}

function parseVideoDurationSec(raw: unknown): number | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : undefined
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return undefined
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
  }
  return undefined
}

async function mapWithConcurrency<T, R>(
  items: ReadonlyArray<T>,
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<Array<R>> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  let firstError: unknown = null
  let hasError = false

  const worker = async () => {
    while (!hasError) {
      if (signal?.aborted) {
        if (!hasError) {
          hasError = true
          firstError =
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException('Aborted', 'AbortError')
        }
        return
      }
      const idx = nextIndex++
      if (idx >= items.length) return
      try {
        results[idx] = await fn(items[idx], idx)
      } catch (err) {
        if (!hasError) {
          hasError = true
          firstError = err
        }
        return
      }
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), items.length)
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  if (hasError) {
    throw firstError
  }
  return results
}

function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException('Aborted', 'AbortError'),
    )
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new DOMException('Aborted', 'AbortError'),
      )
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const GEMINI_SEGMENT_GENERATION_CONFIG = {
  mediaResolution: 'MEDIA_RESOLUTION_LOW',
  responseMimeType: 'application/json',
  responseSchema: {
    type: 'OBJECT',
    properties: {
      contentType: {
        type: 'STRING',
        enum: ['speech', 'lyrics'],
      },
      segments: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            startTime: { type: 'STRING' },
            endTime: { type: 'STRING' },
            text: { type: 'STRING' },
          },
          required: ['startTime', 'endTime', 'text'],
        },
      },
    },
    required: ['contentType', 'segments'],
  },
} as const

interface GeminiTranscribeResult {
  segments?: Array<RawSegment>
  plainText?: string
  contentType?: TranscribeContentType
  provider: string
}

async function transcribeYouTubeWindowWithGemini(
  url: string,
  language: TranscribeLanguage,
  chunk: GeminiTimeChunk | null,
  signal?: AbortSignal,
  retryDelayMs = GEMINI_RETRY_DELAY_MS,
): Promise<GeminiTranscribeResult> {
  const apiKey = env.GEMINI_API_KEY
  if (!apiKey) throw new Error('Gemini API key is not configured')

  const { label } = LANGUAGE_REGISTRY[language]
  const structuredPrompt = chunk
    ? [
        `Transcribe the ${label} audio from this YouTube video clip covering ${chunk.windowStartSec}s to ${chunk.windowEndSec}s verbatim with natural punctuation.`,
        'Set contentType to "lyrics" if this is a song, singing, or musical chant, or "speech" if it is spoken narration, dialogue, a podcast, or a lecture.',
        'For "lyrics", put one lyric line per segment matching the musical phrasing and matching the exact moment each vocal line begins singing.',
        'For "speech", split into short timed phrase or sentence segments suitable for synced playback.',
        'Emit startTime and endTime as absolute video timestamps formatted strictly as MM:SS.s (for example "00:13.1" or "01:10.8" or "03:45.2", or HH:MM:SS.s for videos over an hour), and text.',
        'If this clip contains only instrumental music or silence with no speech or singing, return an empty segments array.',
        'Do not translate, summarize, or add commentary.',
      ].join(' ')
    : [
        `Transcribe the ${label} audio from this YouTube video verbatim with natural punctuation.`,
        'Set contentType to "lyrics" if this is a song, singing, or musical chant, or "speech" if it is spoken narration, dialogue, a podcast, or a lecture.',
        'For "lyrics", put one lyric line per segment matching the musical phrasing and matching the exact moment each vocal line begins singing.',
        'For "speech", split into short timed phrase or sentence segments suitable for synced playback.',
        'Each segment must include startTime and endTime formatted strictly as MM:SS.s (for example "00:13.1" or "01:10.8" or "03:45.2", or HH:MM:SS.s for videos over an hour), and text.',
        'Do not translate, summarize, or add commentary.',
      ].join(' ')
  const plainPrompt = [
    `Transcribe the ${label} audio from this YouTube video verbatim.`,
    'If this is a song or lyrics, put each lyric line on its own line with blank lines between verses; if it is speech, use natural paragraphs with accurate punctuation.',
    'Do not translate, summarize, add timestamps, or include commentary.',
    'Return only the transcript text.',
  ].join(' ')

  const mediaPart = chunk
    ? {
        fileData: { fileUri: url },
        videoMetadata: {
          startOffset: `${chunk.windowStartSec}s`,
          endOffset: `${chunk.windowEndSec}s`,
        },
      }
    : { fileData: { fileUri: url } }

  const errors: Array<string> = []

  const requestModel = (model: string, structured: boolean) =>
    fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                mediaPart,
                { text: structured ? structuredPrompt : plainPrompt },
              ],
            },
          ],
          ...(structured
            ? { generationConfig: GEMINI_SEGMENT_GENERATION_CONFIG }
            : {}),
        }),
        signal,
      },
    )

  const requestWithRetry = async (
    model: string,
    structured: boolean,
  ): Promise<Response> => {
    let res = await requestModel(model, structured)
    if (TRANSIENT_GEMINI_STATUSES.has(res.status)) {
      const detail = await res.text().catch(() => '')
      console.error(
        `[transcribe] Gemini transient error on ${model} (${res.status}), retrying once`,
        detail.slice(0, 500),
      )
      await sleepWithSignal(retryDelayMs, signal)
      res = await requestModel(model, structured)
    }
    return res
  }

  for (const model of GEMINI_TRANSCRIBE_MODELS) {
    let usedStructured = true
    let res = await requestWithRetry(model, true)

    if (res.status === 400) {
      usedStructured = false
      res = await requestWithRetry(model, false)
    }

    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      console.error(
        `[transcribe] Gemini model ${model} failed (${res.status})`,
        detail.slice(0, 500),
      )
      errors.push(
        `${model} (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`,
      )
      if (res.status === 404 || TRANSIENT_GEMINI_STATUSES.has(res.status)) {
        continue
      }
      const rawErr = new Error(
        `Gemini transcription failed: ${errors.join('; ')}`,
      )
      console.error('[transcribe] Gemini transcription failed', rawErr.message)
      throw new UserFacingTranscribeError(toUserFacingTranscribeError(rawErr))
    }

    const json = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> }
      }>
    }

    const rawText = (json.candidates?.[0]?.content?.parts ?? [])
      .map((p) => (typeof p.text === 'string' ? p.text : ''))
      .join('')
      .trim()

    if (!rawText) {
      console.error(`[transcribe] Gemini model ${model} returned empty text`)
      errors.push(`${model}: empty transcript`)
      continue
    }

    if (usedStructured) {
      if (chunk && isEmptyGeminiSegmentsPayload(rawText)) {
        const contentType = parseGeminiContentType(rawText)
        return {
          segments: [],
          ...(contentType ? { contentType } : {}),
          provider: model,
        }
      }
      const parsed = parseGeminiSegments(rawText)
      return { ...parsed, provider: model }
    }
    return { plainText: rawText, provider: model }
  }

  const rawErr = new Error(`Gemini transcription failed: ${errors.join('; ')}`)
  console.error('[transcribe] Gemini transcription failed', rawErr.message)
  throw new UserFacingTranscribeError(toUserFacingTranscribeError(rawErr))
}

export async function transcribeYouTubeWithGemini(
  url: string,
  language: TranscribeLanguage,
  signal?: AbortSignal,
  retryDelayMs = GEMINI_RETRY_DELAY_MS,
  durationSec?: number,
): Promise<GeminiTranscribeResult> {
  if (!env.GEMINI_API_KEY) {
    throw new Error('Gemini API key is not configured')
  }

  const chunks =
    durationSec !== undefined ? buildGeminiTimeChunks(durationSec) : []

  if (chunks.length > 1) {
    const chunkResults = await mapWithConcurrency(
      chunks,
      GEMINI_CHUNK_CONCURRENCY,
      async (chunk) => ({
        chunk,
        result: await transcribeYouTubeWindowWithGemini(
          url,
          language,
          chunk,
          signal,
          retryDelayMs,
        ),
      }),
      signal,
    )

    const allStructured = chunkResults.every(
      (entry) => entry.result.segments !== undefined,
    )
    if (allStructured) {
      const merged = mergeGeminiChunkResults(
        chunkResults.map((entry) => ({
          chunk: entry.chunk,
          segments: entry.result.segments,
          contentType: entry.result.contentType,
        })),
      )
      if (merged.segments.length > 0) {
        const provider =
          chunkResults.find((entry) => (entry.result.segments?.length ?? 0) > 0)
            ?.result.provider ?? chunkResults[0].result.provider
        return {
          segments: merged.segments,
          ...(merged.contentType ? { contentType: merged.contentType } : {}),
          provider,
        }
      }
    }
  }

  return transcribeYouTubeWindowWithGemini(
    url,
    language,
    null,
    signal,
    retryDelayMs,
  )
}

function splitForPunctuation(text: string, maxChars: number): Array<string> {
  if (text.length <= maxChars) return [text]
  const chunks: Array<string> = []
  let start = 0

  while (start < text.length) {
    if (text.length - start <= maxChars) {
      chunks.push(text.slice(start))
      break
    }
    const end = start + maxChars
    const slice = text.slice(start, end)
    const minBreak = Math.floor(maxChars * 0.6)

    let splitAt = slice.lastIndexOf('\n')
    if (splitAt < minBreak) {
      const sentenceMatches = [...slice.matchAll(/[。！？!?]/g)]
      const lastSentence = sentenceMatches[sentenceMatches.length - 1]
      if (lastSentence && (lastSentence.index ?? 0) >= minBreak) {
        splitAt = (lastSentence.index ?? 0) + 1
      }
    }
    if (splitAt < minBreak) splitAt = maxChars

    chunks.push(text.slice(start, start + splitAt))
    start += splitAt
  }

  return chunks
}

async function cleanupPunctuation(
  text: string,
  language: TranscribeLanguage,
): Promise<{ text: string; changed: boolean }> {
  const availableCompleters: Array<
    (system: string, prompt: string) => Promise<string>
  > = []
  for (const meta of providers) {
    const provider = serverProviders[meta.id]
    if (!provider.complete) continue
    try {
      if (await provider.available()) {
        availableCompleters.push(provider.complete)
      }
    } catch {
      continue
    }
  }
  if (availableCompleters.length === 0) return { text, changed: false }

  const system = PUNCTUATION_SYSTEM_PROMPT(language)
  const chunks = splitForPunctuation(text, PUNCTUATION_CHUNK_MAX_CHARS)
  const cleanedChunks: Array<string> = []
  let changed = false

  for (const chunk of chunks) {
    let acceptedChunk: string | null = null
    for (const completeFn of availableCompleters) {
      try {
        const output = await completeFn(system, chunk)
        const accepted = acceptCleanedTranscript(chunk, output)
        if (accepted) {
          acceptedChunk = accepted
          break
        }
      } catch {
        continue
      }
    }
    if (acceptedChunk && acceptedChunk !== chunk) {
      cleanedChunks.push(acceptedChunk)
      changed = true
    } else {
      cleanedChunks.push(chunk)
    }
  }

  return {
    text: changed ? cleanedChunks.join('\n') : text,
    changed,
  }
}

async function finalizeTranscript(opts: {
  title: string
  language: TranscribeLanguage
  method: TranscribeMethod
  contentType?: TranscribeContentType
  provider: string
  kind: 'youtube' | 'audio'
  url?: string
  videoId?: string
  rawSegments?: ReadonlyArray<RawSegment>
  plainText?: string
  cleanPunctuation: boolean
  emit: (event: TranscribeEvent) => void
}): Promise<TranscriptResult> {
  opts.emit({
    type: 'stage',
    stage: 'formatting',
    detail: 'Formatting transcript',
  })

  let text: string
  let segments: Array<TranscriptSegment> | undefined

  if (opts.rawSegments) {
    const assembled = assembleTranscript(
      opts.rawSegments,
      opts.language,
      opts.contentType ?? 'speech',
    )
    text = assembled.text
    segments = assembled.segments.length > 0 ? assembled.segments : undefined
  } else {
    text = (opts.plainText ?? '').trim()
  }

  if (!text) {
    throw new Error('Transcription produced no text')
  }

  if (
    opts.cleanPunctuation &&
    opts.contentType !== 'lyrics' &&
    needsPunctuationCleanup(text, opts.language)
  ) {
    const cleaned = await cleanupPunctuation(text, opts.language)
    if (cleaned.changed) {
      text = cleaned.text
      segments = undefined
    }
  }

  const source: ProjectSource = {
    kind: opts.kind,
    ...(opts.url ? { url: opts.url } : {}),
    ...(opts.videoId ? { videoId: opts.videoId } : {}),
    title: opts.title,
    language: opts.language,
    method: opts.method,
    ...(opts.contentType ? { contentType: opts.contentType } : {}),
    provider: opts.provider,
    ...(segments ? { segments } : {}),
  }

  return {
    title: opts.title,
    text,
    language: opts.language,
    method: opts.method,
    provider: opts.provider,
    source,
  }
}

export async function runYouTubePipeline(
  input: Extract<ParsedRequest, { kind: 'youtube' }>,
  aiBinding: Ai | undefined,
  emit: (event: TranscribeEvent) => void,
  signal?: AbortSignal,
): Promise<TranscriptResult> {
  const langLabel = LANGUAGE_REGISTRY[input.language].label.split(' ')[0]

  emit({
    type: 'stage',
    stage: 'fetching',
    detail: 'Fetching YouTube video details',
  })

  let player: InnertubePlayerResponse | null = null
  let playerError: string | null = null
  try {
    player = await fetchInnertubePlayer(input.videoId, signal)
  } catch (err) {
    if (signal?.aborted) throw err
    playerError = err instanceof Error ? err.message : 'Player lookup failed'
  }

  const title =
    player?.videoDetails?.title?.trim() ||
    (await fetchYouTubeOEmbedTitle(input.url, signal)) ||
    'YouTube Transcript'

  const captionTracks =
    player?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? []
  const adaptiveFormats = player?.streamingData?.adaptiveFormats ?? []
  const playabilityStatus = player?.playabilityStatus?.status
  const playabilityReason = player?.playabilityStatus?.reason

  if (input.mode !== 'audio') {
    const track = selectCaptionTrack(captionTracks, input.language)
    if (track?.baseUrl && isAllowedYouTubeCaptionUrl(track.baseUrl)) {
      emit({
        type: 'stage',
        stage: 'fetching',
        detail: `Loading ${track.kind === 'asr' ? 'auto-generated' : 'video'} ${langLabel} captions`,
      })
      const segments = await fetchCaptionSegments(track.baseUrl, signal)
      if (segments.length > 0) {
        return finalizeTranscript({
          title,
          language: input.language,
          method: 'captions',
          provider: 'youtube-captions',
          kind: 'youtube',
          url: input.url,
          videoId: input.videoId,
          rawSegments: segments,
          cleanPunctuation: input.cleanPunctuation,
          emit,
        })
      }
    }

    if (input.mode === 'captions') {
      throw new UserFacingTranscribeError(
        `No ${langLabel} captions were found for this video. Try "Auto" or "Transcribe audio" instead.`,
      )
    }
  }

  const audioFormat = selectAudioFormat(adaptiveFormats, MAX_AUDIO_BYTES)
  let audioFailureError: unknown = null

  if (audioFormat?.url) {
    emit({
      type: 'stage',
      stage: 'downloading',
      detail: 'Downloading audio track',
    })
    try {
      const bytes = await downloadAudioWithLimit(
        audioFormat.url,
        MAX_AUDIO_BYTES,
        signal,
      )
      emit({
        type: 'stage',
        stage: 'transcribing',
        detail: 'Transcribing audio',
      })
      const mimeType = normalizeMimeType(audioFormat.mimeType)
      const asr = await transcribeAudioBuffer(
        bytes,
        mimeType,
        guessAudioFilename(mimeType),
        input.language,
        aiBinding,
        signal,
      )
      return finalizeTranscript({
        title,
        language: input.language,
        method: 'asr',
        provider: asr.provider,
        kind: 'youtube',
        url: input.url,
        videoId: input.videoId,
        rawSegments: asr.segments,
        cleanPunctuation: input.cleanPunctuation,
        emit,
      })
    } catch (err) {
      if (signal?.aborted) throw err
      console.error('[transcribe] YouTube audio track path failed', err)
      if (err instanceof AudioTooLargeError) {
        audioFailureError = new UserFacingTranscribeError(
          TRANSCRIBE_ERROR_MESSAGES.tooLarge,
        )
      } else {
        audioFailureError = err
      }
    }
  }

  if (env.GEMINI_API_KEY) {
    emit({
      type: 'stage',
      stage: 'transcribing',
      detail: 'Transcribing YouTube video with Gemini',
    })
    const durationSec =
      parseVideoDurationSec(player?.videoDetails?.lengthSeconds) ??
      (await fetchYouTubeWatchDurationSec(input.url, signal))
    const gemini = await transcribeYouTubeWithGemini(
      input.url,
      input.language,
      signal,
      undefined,
      durationSec,
    )
    return finalizeTranscript({
      title,
      language: input.language,
      method: 'gemini',
      contentType: gemini.contentType,
      provider: gemini.provider,
      kind: 'youtube',
      url: input.url,
      videoId: input.videoId,
      rawSegments: gemini.segments,
      plainText: gemini.plainText,
      cleanPunctuation: input.cleanPunctuation,
      emit,
    })
  }

  if (audioFailureError) {
    throw audioFailureError
  }

  const hasOversizedAudio = adaptiveFormats.some(
    (f) =>
      f.mimeType?.toLowerCase().startsWith('audio/') &&
      Number(f.contentLength ?? 0) > MAX_AUDIO_BYTES,
  )
  if (hasOversizedAudio) {
    throw new UserFacingTranscribeError(TRANSCRIBE_ERROR_MESSAGES.tooLarge)
  }
  if (playabilityStatus && playabilityStatus !== 'OK') {
    console.error(
      '[transcribe] YouTube video unplayable',
      input.videoId,
      playabilityStatus,
      playabilityReason,
    )
    throw new UserFacingTranscribeError(TRANSCRIBE_ERROR_MESSAGES.videoAccess)
  }
  if (playerError) {
    console.error(
      '[transcribe] YouTube player lookup failed',
      input.videoId,
      playerError,
    )
    throw new Error(playerError)
  }

  throw new UserFacingTranscribeError(TRANSCRIBE_ERROR_MESSAGES.videoAccess)
}

export async function runAudioPipeline(
  input: Extract<ParsedRequest, { kind: 'audio' }>,
  aiBinding: Ai | undefined,
  emit: (event: TranscribeEvent) => void,
  signal?: AbortSignal,
): Promise<TranscriptResult> {
  emit({
    type: 'stage',
    stage: 'transcribing',
    detail: 'Transcribing audio',
  })

  const asr = await transcribeAudioBuffer(
    input.bytes,
    input.mimeType,
    input.filename,
    input.language,
    aiBinding,
    signal,
  )

  return finalizeTranscript({
    title: input.title,
    language: input.language,
    method: 'asr',
    provider: asr.provider,
    kind: 'audio',
    rawSegments: asr.segments,
    cleanPunctuation: input.cleanPunctuation,
    emit,
  })
}

export async function handleTranscribe(
  request: Request,
  aiBinding: Ai | undefined,
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonError('Method not allowed', 405)
  }

  const parsed = await parseIncomingRequest(request)
  if (parsed instanceof Response) {
    return parsed
  }

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false
      const emit = (event: TranscribeEvent) => {
        if (closed) return
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`))
        } catch {
          closed = true
        }
      }

      try {
        const result =
          parsed.kind === 'youtube'
            ? await runYouTubePipeline(parsed, aiBinding, emit, request.signal)
            : await runAudioPipeline(parsed, aiBinding, emit, request.signal)
        emit({ type: 'result', result })
      } catch (err) {
        if (!request.signal.aborted) {
          console.error('[transcribe] stream failed', err)
          emit({ type: 'error', message: toUserFacingTranscribeError(err) })
        }
      } finally {
        if (!closed) {
          closed = true
          try {
            controller.close()
          } catch {
            // Stream already closed by client abort
          }
        }
      }
    },
  })

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  })
}
