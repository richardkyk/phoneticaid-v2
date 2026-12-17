import type {
  ProjectSource,
  TranscribeContentType,
  TranscribeMethod,
} from './types'

export function formatSourceKind(kind: 'youtube' | 'audio'): string {
  return kind === 'youtube' ? 'YouTube' : 'Audio file'
}

export function formatSourceMethod(
  method: TranscribeMethod,
  provider?: string,
): string {
  if (method === 'manual') return 'Linked by hand'
  if (method === 'captions') return 'YouTube captions'
  if (method === 'gemini') return 'Gemini (audio + video)'
  if (provider === 'openai-whisper') return 'Whisper (OpenAI)'
  if (provider === 'workers-ai-whisper') return 'Whisper (Workers AI)'
  return 'Whisper'
}

export function formatSourceContentType(
  contentType?: TranscribeContentType,
): string | null {
  if (contentType === 'lyrics') return 'Lyrics'
  if (contentType === 'speech') return 'Speech'
  return null
}

export function canReimportSource(source?: ProjectSource): boolean {
  return Boolean(
    source?.kind === 'youtube' &&
    source.method !== 'manual' &&
    source.url?.trim(),
  )
}
