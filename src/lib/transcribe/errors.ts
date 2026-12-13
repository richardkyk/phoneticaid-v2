export class UserFacingTranscribeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserFacingTranscribeError'
  }
}

export const TRANSCRIBE_ERROR_MESSAGES = {
  busy: 'Transcription service is temporarily busy. Please try again.',
  rateLimit:
    'Transcription limit reached right now. Please wait a moment and try again.',
  unavailable:
    'Transcription service is temporarily unavailable. Please try again later.',
  tooLarge:
    'This audio exceeds the 24 MB limit. Try a shorter clip or upload a trimmed file.',
  videoAccess:
    'This video could not be accessed. Make sure it is public, or upload an audio file instead.',
  timeout: 'Transcription timed out. Please try again.',
  generic: 'Transcription failed. Please try again.',
} as const

const CANONICAL_MESSAGES = new Set<string>(
  Object.values(TRANSCRIBE_ERROR_MESSAGES),
)

const TECHNICAL_ERROR_RE =
  /[{}[\]\n\r]|\b(400|401|403|404|408|413|429|500|502|503|504)\b|\b(gemini|openai|whisper|workers[\s_-]?ai|cloudflare|innertube|timedtext|googlevideo|resource_exhausted|unavailable|permission_denied|unauthenticated|aborterror|typeerror|syntaxerror|stack)\b|gemini-[a-z0-9.-]+|@cf\/|https?:\/\//i

const UPSTREAM_PATTERN_RE =
  /high demand|overloaded|service unavailable|temporarily unavailable|rate[\s_-]?limit|quota|too large|\b24\s*mb\b|exceeds the .* limit|\b(private|age[- ]gated|restricted|unplayable|login_required|timed?\s*out|timeout)\b|failed:/i

const CLEAN_CAPTION_RE = /^No .+ captions\b/i

function extractMessage(err: unknown): { message: string; isAbort: boolean } {
  if (err instanceof DOMException && err.name === 'AbortError') {
    return { message: err.message, isAbort: true }
  }
  if (err instanceof Error) {
    return { message: err.message, isAbort: err.name === 'AbortError' }
  }
  if (typeof err === 'string') {
    return { message: err, isAbort: false }
  }
  return { message: '', isAbort: false }
}

function classifyErrorMessage(raw: string, isAbort: boolean): string {
  const trimmed = raw.trim()

  if (isAbort || /\b(timed?\s*out|timeout|aborterror)\b/i.test(trimmed)) {
    return TRANSCRIBE_ERROR_MESSAGES.timeout
  }

  if (/\b429\b|resource_exhausted|rate[\s_-]?limit|quota/i.test(trimmed)) {
    return TRANSCRIBE_ERROR_MESSAGES.rateLimit
  }

  if (
    /\b(500|502|503|504)\b|high demand|overloaded|service unavailable/i.test(
      trimmed,
    ) ||
    /\bUNAVAILABLE\b/.test(trimmed)
  ) {
    return TRANSCRIBE_ERROR_MESSAGES.busy
  }

  if (
    /\b(401|403)\b|unauthenticated|permission_denied|api key|no audio transcription provider/i.test(
      trimmed,
    )
  ) {
    return TRANSCRIBE_ERROR_MESSAGES.unavailable
  }

  if (/\b24\s*mb\b|too large|exceeds the .* limit/i.test(trimmed)) {
    return TRANSCRIBE_ERROR_MESSAGES.tooLarge
  }

  if (
    CLEAN_CAPTION_RE.test(trimmed) &&
    !TECHNICAL_ERROR_RE.test(trimmed) &&
    trimmed.length <= 240
  ) {
    return trimmed
  }

  if (
    /\b(unavailable|private|age[- ]gated|restricted|unplayable|login_required)\b/i.test(
      trimmed,
    )
  ) {
    return TRANSCRIBE_ERROR_MESSAGES.videoAccess
  }

  return TRANSCRIBE_ERROR_MESSAGES.generic
}

export function toUserFacingTranscribeError(err: unknown): string {
  if (err instanceof UserFacingTranscribeError) {
    return err.message
  }
  const { message, isAbort } = extractMessage(err)
  if (!message.trim() && !isAbort) {
    return TRANSCRIBE_ERROR_MESSAGES.generic
  }
  if (CANONICAL_MESSAGES.has(message.trim())) {
    return message.trim()
  }
  return classifyErrorMessage(message, isAbort)
}

export function formatDisplayImportError(raw: string | undefined): string {
  const trimmed = raw?.trim()
  if (!trimmed) {
    return TRANSCRIBE_ERROR_MESSAGES.generic
  }
  if (CANONICAL_MESSAGES.has(trimmed)) {
    return trimmed
  }
  if (TECHNICAL_ERROR_RE.test(trimmed) || UPSTREAM_PATTERN_RE.test(trimmed)) {
    return classifyErrorMessage(trimmed, false)
  }
  if (trimmed.length <= 240) {
    return trimmed
  }
  return TRANSCRIBE_ERROR_MESSAGES.generic
}
