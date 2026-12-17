import { useState } from 'react'
import {
  ExternalLinkIcon,
  FileAudioIcon,
  PlayCircleIcon,
  RotateCwIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { canUseKaraoke } from '@/lib/karaoke'
import { getText } from '@/lib/piece-table'
import { setYouTubeLink, useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { formatDisplayImportError } from '@/lib/transcribe/errors'
import { reimportProject } from '@/lib/transcribe/retry'
import {
  canReimportSource,
  formatSourceContentType,
  formatSourceKind,
  formatSourceMethod,
} from '@/lib/transcribe/source-meta'
import { cn } from '@/lib/utils'
import { CollapsibleToolbar, SettingRow } from './collapsible-toolbar'
import { ControlLabel } from './toolbar'
import { Button } from './ui/button'

function isHttpUrl(url: string | undefined): url is string {
  return Boolean(url && /^https?:\/\//i.test(url.trim()))
}

export function SourceToolbar() {
  const project = useProjectsStore((state) =>
    state.projects.find((p) => p.id === state.activeId),
  )
  const karaokeActive = useKaraokeStore(
    (state) => state.active && state.projectId === project?.id,
  )
  const [submitting, setSubmitting] = useState(false)

  const source = project?.source
  if (!project) return null
  if (!source?.videoId) {
    if (project.importJob) return null
    const timedLines = source?.segments?.length ?? 0
    return (
      <CollapsibleToolbar name="Source" icon={<FileAudioIcon />}>
        <YouTubeLinkForm />
        {timedLines > 0 && (
          <SettingRow>
            <div className="flex min-h-8 items-center justify-between gap-2">
              <ControlLabel
                label="Timing"
                hint="Kept from the last link. Add a link to use them in karaoke."
              />
              <span className="truncate text-xs font-medium text-foreground">
                {timedLines} synced {timedLines === 1 ? 'line' : 'lines'}
              </span>
            </div>
          </SettingRow>
        )}
      </CollapsibleToolbar>
    )
  }

  const kindLabel = formatSourceKind(source.kind)
  const methodLabel = formatSourceMethod(source.method, source.provider)
  const contentTypeLabel = formatSourceContentType(source.contentType)
  const segmentCount = source.segments?.length ?? 0
  const showReimport = canReimportSource(source)
  const isImporting =
    project.importJob?.status === 'queued' ||
    project.importJob?.status === 'running'
  const showKaraoke = canUseKaraoke(source) && !project.importJob
  const isBusy = submitting || isImporting

  const handleReimport = async () => {
    if (isBusy) return
    if (
      getText(project.pt).trim().length > 0 &&
      !window.confirm(
        'Re-import this YouTube video? This will replace the current document text.',
      )
    ) {
      return
    }
    setSubmitting(true)
    try {
      await reimportProject(project)
      toast.info(`Re-importing "${project.title}" in the background`)
    } catch (err) {
      toast.error(
        formatDisplayImportError(
          err instanceof Error ? err.message : undefined,
        ),
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <CollapsibleToolbar name="Source" icon={<FileAudioIcon />}>
      {!project.importJob && <YouTubeLinkEditor url={source.url ?? ''} />}
      <SettingRow>
        <div className="flex min-h-8 items-center justify-between gap-2">
          <ControlLabel label="Origin" />
          {isHttpUrl(source.url) ? (
            <a
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-w-0 items-center gap-1 text-xs font-medium text-[var(--brand)] hover:underline"
            >
              <span className="truncate">{kindLabel}</span>
              <ExternalLinkIcon className="size-3 shrink-0" />
            </a>
          ) : (
            <span className="truncate text-xs font-medium text-foreground">
              {kindLabel}
            </span>
          )}
        </div>
      </SettingRow>
      <SettingRow>
        <div className="flex min-h-8 items-center justify-between gap-2">
          <ControlLabel label="Method" />
          <span className="truncate text-xs font-medium text-foreground">
            {methodLabel}
          </span>
        </div>
      </SettingRow>
      {contentTypeLabel && (
        <SettingRow>
          <div className="flex min-h-8 items-center justify-between gap-2">
            <ControlLabel label="Format" />
            <span className="truncate text-xs font-medium text-foreground">
              {contentTypeLabel}
            </span>
          </div>
        </SettingRow>
      )}
      {segmentCount > 0 && (
        <SettingRow>
          <div className="flex min-h-8 items-center justify-between gap-2">
            <ControlLabel label="Timing" />
            <span className="truncate text-xs font-medium text-foreground">
              {segmentCount} synced {segmentCount === 1 ? 'line' : 'lines'}
            </span>
          </div>
        </SettingRow>
      )}
      {showKaraoke ? (
        <SettingRow>
          <div className="flex min-h-8 items-center justify-between gap-2">
            <ControlLabel
              label="Karaoke"
              hint="Play synced YouTube video in read-only mode"
            />
            <Button
              type="button"
              variant={karaokeActive ? 'secondary' : 'outline'}
              size="sm"
              className={cn(
                'h-8 gap-1.5 rounded-lg px-2.5 text-xs font-medium shadow-2xs',
                karaokeActive &&
                  'bg-[var(--brand)]/12 text-[var(--brand)] hover:bg-[var(--brand)]/18',
              )}
              onClick={() => useKaraokeStore.getState().toggle(project.id)}
            >
              <PlayCircleIcon className="size-3.5" />
              {karaokeActive ? 'Exit Karaoke' : 'Open Karaoke'}
            </Button>
          </div>
        </SettingRow>
      ) : (
        source.kind === 'youtube' &&
        source.videoId &&
        !project.importJob && (
          <SettingRow>
            <div className="flex min-h-8 items-center justify-between gap-2">
              <ControlLabel
                label="Karaoke"
                hint="This import has no line timings yet. Re-import to enable synced Karaoke playback."
              />
              <span className="text-xs text-muted-foreground">
                Re-import to sync
              </span>
            </div>
          </SettingRow>
        )
      )}
      {showReimport && (
        <SettingRow>
          <div className="flex min-h-8 items-center justify-between gap-2">
            <ControlLabel
              label="Re-import"
              hint="Runs transcription again and replaces this document's text"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 rounded-lg px-2.5 text-xs font-medium shadow-2xs"
              disabled={isBusy}
              onClick={() => void handleReimport()}
            >
              <RotateCwIcon
                className={cn('size-3', isBusy && 'animate-spin')}
              />
              Re-import
            </Button>
          </div>
        </SettingRow>
      )}
    </CollapsibleToolbar>
  )
}

const inputClass =
  'h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30'
const smallButtonClass = 'h-8 rounded-lg px-2.5 text-xs font-medium shadow-2xs'

function YouTubeLinkForm({
  initialUrl = '',
  onDone,
}: {
  initialUrl?: string
  onDone?: () => void
}) {
  const [url, setUrl] = useState(initialUrl)
  const save = (e: React.FormEvent) => {
    e.preventDefault()
    if (!setYouTubeLink(url)) {
      toast.error("That isn't a YouTube video link")
      return
    }
    onDone?.()
  }
  return (
    <SettingRow>
      <form onSubmit={save} className="space-y-1.5">
        <ControlLabel
          label="YouTube link"
          hint="Plays the video in karaoke. Time the lines yourself there, or keep the timings you have."
        />
        <div className="flex items-center gap-1.5">
          <input
            type="text"
            inputMode="url"
            aria-label="YouTube link"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.youtube.com/watch?v=..."
            className={inputClass}
          />
          <Button
            type="submit"
            size="sm"
            disabled={!url.trim()}
            className={smallButtonClass}
          >
            {initialUrl ? 'Save' : 'Link'}
          </Button>
          {onDone && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={smallButtonClass}
              onClick={onDone}
            >
              Cancel
            </Button>
          )}
        </div>
      </form>
    </SettingRow>
  )
}

function YouTubeLinkEditor({ url }: { url: string }) {
  const [editing, setEditing] = useState(false)
  if (editing) {
    return <YouTubeLinkForm initialUrl={url} onDone={() => setEditing(false)} />
  }
  return (
    <SettingRow>
      <div className="flex min-h-8 items-center justify-between gap-2">
        <ControlLabel
          label="Video"
          hint="Changing or removing the YouTube link keeps the line timings"
        />
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={smallButtonClass}
            onClick={() => setEditing(true)}
          >
            Change
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={cn(smallButtonClass, 'text-muted-foreground')}
            onClick={() => setYouTubeLink(null)}
          >
            Remove
          </Button>
        </div>
      </div>
    </SettingRow>
  )
}
