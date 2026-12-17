import { z } from 'zod'

export const TRANSCRIBE_LANGUAGES = ['zh', 'ja', 'ko'] as const
export type TranscribeLanguage = (typeof TRANSCRIBE_LANGUAGES)[number]

export const ENABLED_TRANSCRIBE_LANGUAGES = ['zh'] as const
export type EnabledTranscribeLanguage =
  (typeof ENABLED_TRANSCRIBE_LANGUAGES)[number]

export const TRANSCRIBE_MODES = ['auto', 'captions', 'audio'] as const
export type TranscribeMode = (typeof TRANSCRIBE_MODES)[number]

// 'manual': a YouTube link added to a project by hand, timed by hand
export const TRANSCRIBE_METHODS = [
  'captions',
  'asr',
  'gemini',
  'manual',
] as const
export type TranscribeMethod = (typeof TRANSCRIBE_METHODS)[number]

export const TRANSCRIBE_CONTENT_TYPES = ['speech', 'lyrics'] as const
export type TranscribeContentType = (typeof TRANSCRIBE_CONTENT_TYPES)[number]

export const TRANSCRIBE_STAGES = [
  'fetching',
  'downloading',
  'transcribing',
  'formatting',
] as const
export type TranscribeStage = (typeof TRANSCRIBE_STAGES)[number]

export const IMPORT_JOB_STATUSES = [
  'queued',
  'running',
  'done',
  'failed',
  'cancelled',
] as const
export type ImportJobStatus = (typeof IMPORT_JOB_STATUSES)[number]

export const MAX_AUDIO_BYTES = 24 * 1024 * 1024
export const MAX_SYNC_OFFSET_MS = 5000

export interface LanguageTranscribeConfig {
  code: TranscribeLanguage
  label: string
  enabled: boolean
  captionPrefixes: ReadonlyArray<string>
  asrLanguage: TranscribeLanguage
  whisperPrompt: string
  joinWithSpace: boolean
}

export const LANGUAGE_REGISTRY: Record<
  TranscribeLanguage,
  LanguageTranscribeConfig
> = {
  zh: {
    code: 'zh',
    label: 'Chinese (中文)',
    enabled: true,
    captionPrefixes: [
      'zh-hans',
      'zh-cn',
      'zh',
      'zh-hant',
      'zh-tw',
      'zh-hk',
      'zh-sg',
    ],
    asrLanguage: 'zh',
    whisperPrompt:
      '以下是普通话或中文语音内容，请准确使用中文标点符号（，。？！）。',
    joinWithSpace: false,
  },
  ja: {
    code: 'ja',
    label: 'Japanese (日本語)',
    enabled: false,
    captionPrefixes: ['ja', 'ja-jp'],
    asrLanguage: 'ja',
    whisperPrompt:
      '以下は日本語の音声内容です。句読点（、。）を正確に付けてください。',
    joinWithSpace: false,
  },
  ko: {
    code: 'ko',
    label: 'Korean (한국어)',
    enabled: false,
    captionPrefixes: ['ko', 'ko-kr'],
    asrLanguage: 'ko',
    whisperPrompt:
      '다음은 한국어 음성 내용입니다. 문장 부호를 정확하게 사용해 주세요.',
    joinWithSpace: true,
  },
}

export interface RawSegment {
  startMs: number
  endMs: number
  text: string
}

export interface TranscriptSegment {
  startMs: number
  endMs: number
  charStart: number
  charEnd: number
}

// A ♪ shown after the line that ends at text offset `at` (0: before the
// first line), lit from `startMs` until the next line starts
export interface MusicMarker {
  at: number
  startMs: number
}

export interface ProjectSource {
  kind: 'youtube' | 'audio'
  url?: string
  videoId?: string
  title?: string
  language: TranscribeLanguage
  method: TranscribeMethod
  contentType?: TranscribeContentType
  provider?: string
  segments?: Array<TranscriptSegment>
  // set once markers are added or removed by hand; until then they are
  // found from the timing
  markers?: Array<MusicMarker>
  syncOffsetMs?: number
}

export interface TranscriptResult {
  title: string
  text: string
  language: TranscribeLanguage
  method: TranscribeMethod
  provider: string
  source: ProjectSource
}

export interface ProjectImportJob {
  jobId: string
  status: 'queued' | 'running' | 'failed'
  stage?: TranscribeStage
  stageDetail?: string
  error?: string
  kind: 'youtube' | 'audio'
  url?: string
  language: TranscribeLanguage
  mode?: TranscribeMode
  cleanPunctuation?: boolean
}

export interface ImportJobSnapshot {
  jobId: string
  status: ImportJobStatus
  stage?: TranscribeStage
  stageDetail?: string
  title: string
  kind: 'youtube' | 'audio'
  url?: string
  language: TranscribeLanguage
  result?: TranscriptResult
  error?: string
  updatedAt: number
}

export type TranscribeEvent =
  | { type: 'stage'; stage: TranscribeStage; detail?: string }
  | { type: 'result'; result: TranscriptResult }
  | { type: 'error'; message: string }

export const enabledLanguageSchema = z.enum(ENABLED_TRANSCRIBE_LANGUAGES)

export const transcriptSegmentSchema = z.object({
  startMs: z.number().int().min(0),
  endMs: z.number().int().min(0),
  charStart: z.number().int().min(0),
  charEnd: z.number().int().min(0),
})

export const projectSourceSchema = z.object({
  kind: z.enum(['youtube', 'audio']),
  url: z.string().max(2048).optional(),
  videoId: z.string().max(32).optional(),
  title: z.string().max(500).optional(),
  language: z.enum(TRANSCRIBE_LANGUAGES),
  method: z.enum(TRANSCRIBE_METHODS),
  contentType: z.enum(TRANSCRIBE_CONTENT_TYPES).optional(),
  provider: z.string().max(100).optional(),
  segments: z.array(transcriptSegmentSchema).optional(),
  markers: z
    .array(
      z.object({
        at: z.number().int().min(0),
        startMs: z.number().int().min(0),
      }),
    )
    .optional(),
  syncOffsetMs: z
    .number()
    .int()
    .min(-MAX_SYNC_OFFSET_MS)
    .max(MAX_SYNC_OFFSET_MS)
    .optional(),
})

export const projectImportJobSchema = z.object({
  jobId: z.string().min(1).max(64),
  status: z.enum(['queued', 'running', 'failed']),
  stage: z.enum(TRANSCRIBE_STAGES).optional(),
  stageDetail: z.string().max(200).optional(),
  error: z.string().max(1000).optional(),
  kind: z.enum(['youtube', 'audio']),
  url: z.string().max(2048).optional(),
  language: z.enum(TRANSCRIBE_LANGUAGES),
  mode: z.enum(TRANSCRIBE_MODES).optional(),
  cleanPunctuation: z.boolean().optional(),
})

export const youtubeRequestSchema = z.object({
  url: z.string().trim().min(1, 'Enter a YouTube URL').max(2048),
  language: enabledLanguageSchema.default('zh'),
  mode: z.enum(TRANSCRIBE_MODES).default('auto'),
  cleanPunctuation: z.boolean().default(true),
})

export type YouTubeTranscribeRequest = z.infer<typeof youtubeRequestSchema>
