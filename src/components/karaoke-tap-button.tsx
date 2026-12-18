import { useEffect, useMemo } from 'react'
import {
  buildKaraokeBlocks,
  buildKaraokeTimingItems,
  musicMarkers,
} from '@/lib/karaoke'
import { getText } from '@/lib/piece-table'
import { getDisplayText, useScriptStore } from '@/lib/script'
import { useDocumentStore } from '@/lib/stores/document-store'
import { timeSelectedNow, useKaraokeStore } from '@/lib/stores/karaoke-store'
import type { Project } from '@/lib/stores/projects-store'
import { cn } from '@/lib/utils'

// Floats above the player while editing. Tapping it, or pressing Enter, times
// the line it names and moves on to the next.
export function KaraokeTapButton({
  project,
  className,
}: {
  project: Project
  className?: string
}) {
  const script = useDocumentStore((state) => state.script)
  useScriptStore((state) => state.converters[script])
  const selectedKey = useKaraokeStore((state) => state.selectedKey)

  const text = useMemo(() => getText(project.pt), [project.pt])
  const display = getDisplayText(project.pt, script) ?? text
  const segments = project.source?.segments
  const items = useMemo(
    () =>
      buildKaraokeTimingItems(
        buildKaraokeBlocks(text, segments),
        segments ?? [],
        musicMarkers(project.source),
      ),
    [text, segments, project.source],
  )

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.repeat) return
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const target = e.target
      if (
        target instanceof HTMLElement &&
        target.closest(
          'input, textarea, select, [contenteditable], [role="dialog"], [data-karaoke-timing-panel] button, [data-karaoke-tap]',
        )
      ) {
        return
      }
      e.preventDefault()
      timeSelectedNow()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  if (items.length === 0) return null
  const item =
    items.find((candidate) => candidate.key === selectedKey) ?? items[0]
  const label =
    item.kind === 'line'
      ? display.slice(item.block.charStart, item.block.charEnd)
      : 'Instrumental break'

  return (
    <div className={cn('flex items-center gap-2.5', className)}>
      <div className="max-w-44 rounded-xl border bg-background/95 px-2.5 py-1.5 text-[11px] leading-snug text-muted-foreground shadow-sm backdrop-blur-md sm:max-w-52">
        <span className="hidden sm:block">Tap when this line starts</span>
        <span
          data-karaoke-tap-label=""
          className={cn(
            'line-clamp-1 text-sm text-foreground',
            item.kind === 'line' && 'font-chinese',
          )}
        >
          {label}
        </span>
      </div>
      <button
        type="button"
        data-karaoke-tap=""
        aria-label={`Start "${label}" now`}
        title="Start at the current playback time, then select the next line (Enter)"
        onClick={timeSelectedNow}
        className="flex size-14 shrink-0 flex-col items-center justify-center rounded-full bg-[var(--brand)] text-xs leading-tight font-semibold text-white shadow-lg shadow-[var(--brand)]/30 transition-transform hover:bg-[var(--brand)]/90 focus-visible:ring-2 focus-visible:ring-[var(--brand)] focus-visible:ring-offset-2 focus-visible:outline-none active:scale-95"
      >
        Tap
        <span className="hidden text-[9px] font-medium opacity-80 sm:block">
          Enter
        </span>
      </button>
    </div>
  )
}
