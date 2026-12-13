import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from '@tanstack/react-router'
import {
  AlertCircleIcon,
  FileAudioIcon,
  Loader2Icon,
  UploadIcon,
  VideoIcon,
  XIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { streamTranscription } from '@/lib/transcribe/client'
import {
  LANGUAGE_REGISTRY,
  MAX_AUDIO_BYTES,
  TRANSCRIBE_LANGUAGES,
} from '@/lib/transcribe/types'
import type {
  EnabledTranscribeLanguage,
  TranscribeMode,
  TranscribeStage,
} from '@/lib/transcribe/types'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import { Label } from './ui/label'
import { Switch } from './ui/switch'

interface ImportTranscriptDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type ImportTab = 'youtube' | 'audio'

const MODE_OPTIONS: ReadonlyArray<{
  value: TranscribeMode
  label: string
}> = [
  { value: 'auto', label: 'Auto (captions first)' },
  { value: 'audio', label: 'Transcribe audio' },
  { value: 'captions', label: 'Captions only' },
]

const STAGE_LABELS: Record<TranscribeStage, string> = {
  fetching: 'Fetching video details',
  downloading: 'Downloading audio track',
  transcribing: 'Transcribing audio',
  formatting: 'Formatting transcript',
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function stripFilenameExtension(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim()
}

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') ||
    (err instanceof Error && err.name === 'AbortError')
  )
}

export function ImportTranscriptDialog({
  open,
  onOpenChange,
}: ImportTranscriptDialogProps) {
  const navigate = useNavigate()
  const titleId = useId()
  const youtubeUrlId = useId()
  const audioTitleId = useId()
  const audioFileId = useId()
  const languageId = useId()
  const cleanSwitchId = useId()

  const [tab, setTab] = useState<ImportTab>('youtube')
  const [url, setUrl] = useState('')
  const [mode, setMode] = useState<TranscribeMode>('auto')
  const [language, setLanguage] = useState<EnabledTranscribeLanguage>('zh')
  const [cleanPunctuation, setCleanPunctuation] = useState(true)
  const [file, setFile] = useState<File | null>(null)
  const [audioTitle, setAudioTitle] = useState('')

  const [busy, setBusy] = useState(false)
  const [stage, setStage] = useState<TranscribeStage | null>(null)
  const [stageDetail, setStageDetail] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const urlInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) {
      abortRef.current?.abort()
      abortRef.current = null
      setBusy(false)
      setStage(null)
      setStageDetail(null)
      setError(null)
      return
    }
    if (tab === 'youtube') {
      requestAnimationFrame(() => urlInputRef.current?.focus())
    }
  }, [open, tab])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onOpenChange(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, busy, onOpenChange])

  if (!open || typeof document === 'undefined') return null

  const handleCancelRun = () => {
    abortRef.current?.abort()
    abortRef.current = null
    setBusy(false)
    setStage(null)
    setStageDetail(null)
  }

  const handleClose = () => {
    if (busy) return
    onOpenChange(false)
  }

  const handleFileChange = (nextFile: File | null) => {
    setError(null)
    if (nextFile && nextFile.size > MAX_AUDIO_BYTES) {
      setFile(null)
      setError(
        `"${nextFile.name}" is ${formatBytes(nextFile.size)}, which exceeds the 24 MB limit.`,
      )
      return
    }
    setFile(nextFile)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    setError(null)

    if (tab === 'youtube' && !url.trim()) {
      setError('Enter a YouTube video link.')
      return
    }
    if (tab === 'audio' && !file) {
      setError('Choose an audio file to transcribe.')
      return
    }
    if (tab === 'audio' && file && file.size > MAX_AUDIO_BYTES) {
      setError('Audio file exceeds the 24 MB limit.')
      return
    }

    const controller = new AbortController()
    abortRef.current = controller
    setBusy(true)
    setStage(tab === 'youtube' ? 'fetching' : 'transcribing')
    setStageDetail(
      tab === 'youtube'
        ? 'Fetching YouTube video details'
        : 'Transcribing audio',
    )

    try {
      const result = await streamTranscription(
        tab === 'youtube'
          ? {
              kind: 'youtube',
              url: url.trim(),
              language,
              mode,
              cleanPunctuation,
            }
          : {
              kind: 'audio',
              file: file!,
              title: audioTitle.trim() || undefined,
              language,
              cleanPunctuation,
            },
        {
          signal: controller.signal,
          onStage: (nextStage, detail) => {
            setStage(nextStage)
            setStageDetail(detail ?? STAGE_LABELS[nextStage])
          },
        },
      )

      const project = useProjectsStore.getState().addProject({
        title: result.title,
        text: result.text,
        source: result.source,
      })

      setUrl('')
      setFile(null)
      setAudioTitle('')
      setBusy(false)
      setStage(null)
      setStageDetail(null)
      abortRef.current = null
      onOpenChange(false)

      toast.success(`Imported "${project.title}"`)
      navigate({
        to: '/projects/$projectId',
        params: { projectId: project.id },
        replace: true,
      })
    } catch (err) {
      if (isAbortError(err)) {
        setBusy(false)
        setStage(null)
        setStageDetail(null)
        return
      }
      setBusy(false)
      setStage(null)
      setStageDetail(null)
      setError(
        err instanceof Error ? err.message : 'Transcription failed. Try again.',
      )
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
      }
    }
  }

  const statusText =
    stageDetail ?? (stage ? STAGE_LABELS[stage] : 'Transcribing...')

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-xl border bg-card text-card-foreground shadow-lg"
      >
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <h2 id={titleId} className="text-sm font-semibold">
            Import transcript
          </h2>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Close"
            disabled={busy}
            onClick={handleClose}
          >
            <XIcon className="size-4" />
          </Button>
        </div>

        <div
          role="tablist"
          aria-label="Import source"
          className="grid grid-cols-2 border-b px-5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'youtube'}
            disabled={busy}
            onClick={() => {
              setTab('youtube')
              setError(null)
            }}
            className={cn(
              'relative flex items-center justify-center gap-1.5 py-2.5 text-xs transition-colors disabled:opacity-50',
              tab === 'youtube'
                ? 'font-semibold text-foreground'
                : 'font-medium text-muted-foreground hover:text-foreground',
            )}
          >
            <VideoIcon className="size-3.5" />
            YouTube link
            {tab === 'youtube' && (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-0.5 rounded-t-full bg-[var(--brand)]"
              />
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'audio'}
            disabled={busy}
            onClick={() => {
              setTab('audio')
              setError(null)
            }}
            className={cn(
              'relative flex items-center justify-center gap-1.5 py-2.5 text-xs transition-colors disabled:opacity-50',
              tab === 'audio'
                ? 'font-semibold text-foreground'
                : 'font-medium text-muted-foreground hover:text-foreground',
            )}
          >
            <FileAudioIcon className="size-3.5" />
            Audio file
            {tab === 'audio' && (
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-0.5 rounded-t-full bg-[var(--brand)]"
              />
            )}
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 p-5">
          {tab === 'youtube' ? (
            <div key="youtube" className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor={youtubeUrlId} className="text-xs">
                  YouTube URL
                </Label>
                <input
                  ref={urlInputRef}
                  id={youtubeUrlId}
                  type="text"
                  inputMode="url"
                  value={url}
                  disabled={busy}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://www.youtube.com/watch?v=..."
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50"
                />
              </div>

              <div className="space-y-1.5">
                <span className="text-xs font-medium">Mode</span>
                <div
                  role="radiogroup"
                  aria-label="Transcription mode"
                  className="grid grid-cols-3 gap-1.5"
                >
                  {MODE_OPTIONS.map((opt) => {
                    const active = mode === opt.value
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={busy}
                        onClick={() => setMode(opt.value)}
                        className={cn(
                          'rounded-md border px-2 py-1.5 text-center text-xs transition-colors disabled:opacity-50',
                          active
                            ? 'border-[var(--brand)] bg-accent font-medium text-foreground'
                            : 'border-input bg-background text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {opt.label}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div key="audio" className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor={audioFileId} className="text-xs">
                  Audio file (max 24 MB)
                </Label>
                <input
                  ref={fileInputRef}
                  id={audioFileId}
                  type="file"
                  accept="audio/*,video/mp4,video/webm,.mp3,.m4a,.wav,.ogg,.webm,.mp4"
                  disabled={busy}
                  onChange={(e) =>
                    handleFileChange(e.target.files?.[0] ?? null)
                  }
                  className="sr-only"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full items-center gap-3 rounded-lg border border-dashed border-input bg-background px-3.5 py-3 text-left text-sm transition-colors hover:border-foreground/30 hover:bg-accent/40 disabled:opacity-50"
                >
                  <UploadIcon className="size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    {file ? (
                      <>
                        <div className="truncate font-medium">{file.name}</div>
                        <div className="text-xs text-muted-foreground">
                          {formatBytes(file.size)} · Click to replace
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="font-medium">Choose an audio file</div>
                        <div className="text-xs text-muted-foreground">
                          MP3, M4A, WAV, OGG, WebM, or MP4 up to 24 MB
                        </div>
                      </>
                    )}
                  </div>
                </button>
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={audioTitleId} className="text-xs">
                  Title (optional)
                </Label>
                <input
                  id={audioTitleId}
                  type="text"
                  value={audioTitle}
                  disabled={busy}
                  onChange={(e) => setAudioTitle(e.target.value)}
                  placeholder={
                    file
                      ? stripFilenameExtension(file.name)
                      : 'Defaults to file name'
                  }
                  className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50"
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor={languageId} className="text-xs">
              Language
            </Label>
            <select
              id={languageId}
              value={language}
              disabled={busy}
              onChange={(e) =>
                setLanguage(e.target.value as EnabledTranscribeLanguage)
              }
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none transition-colors focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 disabled:opacity-50"
            >
              {TRANSCRIBE_LANGUAGES.map((code) => {
                const config = LANGUAGE_REGISTRY[code]
                return (
                  <option key={code} value={code} disabled={!config.enabled}>
                    {config.enabled
                      ? config.label
                      : `${config.label} (coming soon)`}
                  </option>
                )
              })}
            </select>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/35 px-3 py-2.5">
            <div className="space-y-0.5">
              <Label htmlFor={cleanSwitchId} className="text-xs font-medium">
                Clean up punctuation &amp; paragraphs
              </Label>
              <p className="text-[11px] text-muted-foreground">
                Adds punctuation when captions lack sentence breaks
              </p>
            </div>
            <Switch
              id={cleanSwitchId}
              checked={cleanPunctuation}
              disabled={busy}
              onCheckedChange={setCleanPunctuation}
            />
          </div>

          {busy && (
            <div
              role="status"
              aria-live="polite"
              className="flex items-center gap-2.5 rounded-lg border bg-accent/50 px-3 py-2.5 text-xs text-foreground"
            >
              <Loader2Icon className="size-4 shrink-0 animate-spin text-[var(--brand)]" />
              <span className="truncate">{statusText}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-xs text-destructive"
            >
              <AlertCircleIcon className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            {busy ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleCancelRun}
              >
                Cancel
              </Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleClose}
                >
                  Close
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={tab === 'youtube' ? !url.trim() : !file}
                >
                  Import
                </Button>
              </>
            )}
          </div>
        </form>
      </div>
    </div>,
    document.body,
  )
}
