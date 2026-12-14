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
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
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
  if (!project || !source) return null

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
