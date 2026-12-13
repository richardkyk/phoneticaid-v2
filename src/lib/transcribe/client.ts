import type {
  EnabledTranscribeLanguage,
  ImportJobSnapshot,
  TranscribeEvent,
  TranscribeMode,
  TranscribeStage,
  TranscriptResult,
} from './types'

export type TranscribeInput =
  | {
      kind: 'youtube'
      url: string
      language?: EnabledTranscribeLanguage
      mode?: TranscribeMode
      cleanPunctuation?: boolean
    }
  | {
      kind: 'audio'
      file: File
      title?: string
      language?: EnabledTranscribeLanguage
      cleanPunctuation?: boolean
    }

export interface StreamTranscriptionOptions {
  signal?: AbortSignal
  onStage?: (stage: TranscribeStage, detail?: string) => void
}

async function readErrorMessage(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  if (text) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown }
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim()
      }
    } catch {
      return text.trim()
    }
  }
  return `Transcription request failed (${res.status})`
}

function parseEventLine(line: string): TranscribeEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  try {
    return JSON.parse(trimmed) as TranscribeEvent
  } catch {
    return null
  }
}

function buildTranscribeRequest(input: TranscribeInput): {
  body: BodyInit
  headers: Record<string, string>
} {
  if (input.kind === 'youtube') {
    return {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: input.url,
        language: input.language ?? 'zh',
        mode: input.mode ?? 'auto',
        cleanPunctuation: input.cleanPunctuation ?? true,
      }),
    }
  }

  const form = new FormData()
  form.append('file', input.file, input.file.name)
  if (input.title?.trim()) form.append('title', input.title.trim())
  form.append('language', input.language ?? 'zh')
  form.append('cleanPunctuation', String(input.cleanPunctuation ?? true))
  return { headers: {}, body: form }
}

export async function startTranscriptionJob(
  input: TranscribeInput,
  options?: { signal?: AbortSignal },
): Promise<ImportJobSnapshot> {
  const { body, headers } = buildTranscribeRequest(input)
  const res = await fetch('/api/transcribe/jobs', {
    method: 'POST',
    headers,
    body,
    signal: options?.signal,
  })
  if (!res.ok) {
    throw new Error(await readErrorMessage(res))
  }
  return (await res.json()) as ImportJobSnapshot
}

export async function getTranscriptionJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<ImportJobSnapshot | null> {
  const res = await fetch(`/api/transcribe/jobs/${encodeURIComponent(jobId)}`, {
    method: 'GET',
    signal,
  })
  if (res.status === 404) return null
  if (!res.ok) {
    throw new Error(await readErrorMessage(res))
  }
  return (await res.json()) as ImportJobSnapshot
}

export async function cancelTranscriptionJob(jobId: string): Promise<void> {
  const res = await fetch(`/api/transcribe/jobs/${encodeURIComponent(jobId)}`, {
    method: 'DELETE',
  })
  if (!res.ok && res.status !== 404) {
    throw new Error(await readErrorMessage(res))
  }
}

export async function retryTranscriptionJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<ImportJobSnapshot | null> {
  const res = await fetch(
    `/api/transcribe/jobs/${encodeURIComponent(jobId)}/retry`,
    {
      method: 'POST',
      signal,
    },
  )
  if (res.status === 404) return null
  if (!res.ok) {
    throw new Error(await readErrorMessage(res))
  }
  return (await res.json()) as ImportJobSnapshot
}

export async function streamTranscription(
  input: TranscribeInput,
  options?: StreamTranscriptionOptions,
): Promise<TranscriptResult> {
  const { body, headers } = buildTranscribeRequest(input)

  const res = await fetch('/api/transcribe', {
    method: 'POST',
    headers,
    body,
    signal: options?.signal,
  })

  if (!res.ok) {
    throw new Error(await readErrorMessage(res))
  }

  if (!res.body) {
    throw new Error('Transcription response stream was unavailable')
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let result: TranscriptResult | null = null

  const handleLine = (line: string) => {
    const event = parseEventLine(line)
    if (!event) return
    if (event.type === 'stage') {
      options?.onStage?.(event.stage, event.detail)
    } else if (event.type === 'error') {
      throw new Error(event.message || 'Transcription failed')
    } else if (event.type === 'result') {
      result = event.result
    }
  }

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let newlineIndex = buffer.indexOf('\n')
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex)
        buffer = buffer.slice(newlineIndex + 1)
        handleLine(line)
        newlineIndex = buffer.indexOf('\n')
      }
    }

    buffer += decoder.decode()
    if (buffer.trim()) {
      handleLine(buffer)
    }
  } finally {
    reader.releaseLock()
  }

  if (!result) {
    throw new Error('Transcription ended before returning a result')
  }
  return result
}
