import { useEffect, useMemo, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { Link2OffIcon, Loader2Icon } from 'lucide-react'
import { KaraokePlayer } from '@/components/karaoke-player'
import { KaraokeView } from '@/components/karaoke-view'
import { Button } from '@/components/ui/button'
import { useLexiconStore } from '@/lib/hsk'
import {
  clampSyncOffsetMs,
  findActiveMarker,
  findActiveSegmentIndex,
  karaokeHighlightTimeMs,
  musicMarkers,
} from '@/lib/karaoke'
import { getDisplayText, useScriptStore } from '@/lib/script'
import { getSharedProject } from '@/lib/share/functions'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { projectFromData } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { cn } from '@/lib/utils'
import { getAnalysis } from '@/lib/words'

export const Route = createFileRoute('/share/$token')({
  component: SharedKaraokeRoute,
  ssr: false,
})

function SharedKaraokeRoute() {
  const { token } = Route.useParams()
  return <SharedKaraokePage token={token} />
}

type LoadState =
  | { status: 'loading' }
  | { status: 'not-found' }
  | { status: 'ready'; project: Project }

const SCRIPT_TOGGLES = [
  { value: 'simplified', label: '简', ariaLabel: 'Simplified' },
  { value: 'traditional', label: '繁', ariaLabel: 'Traditional' },
] as const

const resetSharePlayback = () => {
  useKaraokeStore.setState({
    playing: false,
    ended: false,
    currentMs: 0,
    durationMs: 0,
    autoFollow: true,
    seekRequest: null,
  })
}

export function SharedKaraokePage({ token }: { token: string }) {
  const [state, setState] = useState<LoadState>({ status: 'loading' })

  useEffect(() => {
    const prevDoc = useDocumentStore.getState().getSettings()
    return () => {
      useDocumentStore.setState(prevDoc)
      resetSharePlayback()
      useRevealStore.getState().setPeeking(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setState({ status: 'loading' })
    resetSharePlayback()

    void getSharedProject({ data: { token } })
      .then((res) => {
        if (cancelled) return
        if (!res.ok) {
          setState({ status: 'not-found' })
          return
        }
        const project = projectFromData(`share-${token}`, res.project, 0)
        useDocumentStore.setState({
          ...defaultDocumentState(),
          ...project.doc,
        })
        setState({ status: 'ready', project })
      })
      .catch(() => {
        if (!cancelled) setState({ status: 'not-found' })
      })

    return () => {
      cancelled = true
    }
  }, [token])

  if (state.status === 'loading') {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--paper-bg)]">
        <Loader2Icon className="size-6 animate-spin text-[var(--brand)]" />
      </div>
    )
  }

  if (state.status === 'not-found') {
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-[var(--paper-bg)] p-6 text-center">
        <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Link2OffIcon className="size-5" />
        </div>
        <h1 className="text-base font-semibold text-foreground">
          This link isn&apos;t available
        </h1>
        <p className="max-w-xs text-xs text-muted-foreground">
          This karaoke share link may have been turned off or removed by its
          owner.
        </p>
      </div>
    )
  }

  return <SharedKaraokeContent project={state.project} />
}

function SharedKaraokeContent({ project }: { project: Project }) {
  const document = useDocumentStore()
  const lexicon = useLexiconStore((s) => s.lexicon)

  useEffect(() => {
    useLexiconStore.getState().load()
  }, [])

  useScriptStore((s) => s.converters[document.script])
  const display = getDisplayText(project.pt, document.script)
  useEffect(() => {
    useScriptStore.getState().load(document.script)
  }, [document.script])

  const analysis = useMemo(
    () =>
      getAnalysis(
        project.pt,
        lexicon,
        project.readings,
        project.pickedReadings,
      ),
    [project.pt, lexicon, project.readings, project.pickedReadings],
  )

  const segments = project.source?.segments
  const syncOffsetMs = clampSyncOffsetMs(project.source?.syncOffsetMs)
  const markers = useMemo(() => musicMarkers(project.source), [project.source])

  const activeSegmentIndex = useKaraokeStore((s) =>
    segments?.length && !s.ended
      ? findActiveSegmentIndex(
          segments,
          karaokeHighlightTimeMs(s.currentMs, syncOffsetMs),
        )
      : -1,
  )
  const activeMarker = useKaraokeStore((s) =>
    segments?.length && !s.ended
      ? findActiveMarker(
          segments,
          markers,
          karaokeHighlightTimeMs(s.currentMs, syncOffsetMs),
        )
      : null,
  )

  const togglePinyin = () => {
    const current = useDocumentStore.getState()
    const nextShow = !current.showPinyin
    useDocumentStore.setState(
      nextShow && current.pinyinMode === 'none'
        ? { showPinyin: true, pinyinMode: 'all' }
        : { showPinyin: nextShow },
    )
  }

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--paper-bg)]">
      <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center justify-between gap-2 border-b bg-background/95 px-3 backdrop-blur-md sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <img
            src="/favicon.ico"
            alt="PhoneticAid"
            width={20}
            height={20}
            className="shrink-0"
          />
          <h1 className="min-w-0 truncate text-sm font-medium text-foreground">
            {project.title}
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant={document.showPinyin ? 'secondary' : 'ghost'}
            size="sm"
            aria-pressed={document.showPinyin}
            aria-label={document.showPinyin ? 'Hide pinyin' : 'Show pinyin'}
            title={document.showPinyin ? 'Hide pinyin' : 'Show pinyin'}
            className={cn(
              'h-8 px-2.5 text-xs font-medium shadow-none',
              document.showPinyin &&
                'bg-[var(--brand)]/12 text-[var(--brand)] hover:bg-[var(--brand)]/18',
            )}
            onClick={togglePinyin}
          >
            Pinyin
          </Button>
          <div
            role="radiogroup"
            aria-label="Character script"
            className="inline-flex h-8 shrink-0 items-stretch divide-x divide-border overflow-hidden rounded-lg border bg-background shadow-2xs"
          >
            {SCRIPT_TOGGLES.map((option) => {
              const active = document.script === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={option.ariaLabel}
                  title={option.ariaLabel}
                  onClick={() =>
                    useDocumentStore.setState({ script: option.value })
                  }
                  className={cn(
                    'flex h-full items-center justify-center px-2.5 text-xs whitespace-nowrap transition-colors',
                    active
                      ? 'bg-[var(--brand)]/12 font-semibold text-[var(--brand)]'
                      : 'font-medium text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  {option.label}
                </button>
              )
            })}
          </div>
        </div>
      </header>
      <div className="relative flex min-h-full flex-1 flex-col bg-[var(--paper-bg)]">
        <div className="relative flex-1">
          <KaraokeView
            project={project}
            document={document}
            analysis={analysis}
            display={display}
            activeSegmentIndex={activeSegmentIndex}
            activeMarker={activeMarker}
            mode="view"
          />
        </div>
        <KaraokePlayer
          project={project}
          activeSegmentIndex={activeSegmentIndex}
          mode="view"
        />
      </div>
    </div>
  )
}
