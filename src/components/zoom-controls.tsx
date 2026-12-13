import { MinusIcon, MoveHorizontalIcon, PlusIcon } from 'lucide-react'
import { useCameraStore } from '@/lib/stores/camera-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'

export function ZoomControls() {
  const zoom = useCameraStore((state) => state.zoom)
  const keyboardHeight = useCameraStore((state) => state.keyboardHeight)
  const karaokeActive = useKaraokeStore((state) => state.active)
  const mobileChromeHidden = useUiStore((state) => state.mobileChromeHidden)
  const narrow = useIsMobile()
  const camera = useCameraStore.getState
  const hideControls =
    narrow && (mobileChromeHidden || keyboardHeight > 0 || karaokeActive)

  return (
    <div
      aria-hidden={hideControls || undefined}
      inert={hideControls || undefined}
      className={cn(
        'absolute right-4 flex items-center rounded-lg border bg-background shadow-sm print:hidden',
        narrow
          ? 'bottom-[calc(1rem+env(safe-area-inset-bottom))] transition-all duration-200 ease-out'
          : karaokeActive
            ? 'bottom-20 xl:bottom-4'
            : 'bottom-4',
        hideControls && 'pointer-events-none translate-y-16 opacity-0',
      )}
    >
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => camera().zoomOut()}
        title="Zoom out"
      >
        <MinusIcon />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="w-14 px-0 tabular-nums"
        onClick={() => camera().zoomAt(1)}
        title="Reset to 100%"
      >
        {Math.round(zoom * 100)}%
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => camera().zoomIn()}
        title="Zoom in"
      >
        <PlusIcon />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={() => camera().fitWidth()}
        title="Fit width"
      >
        <MoveHorizontalIcon />
      </Button>
    </div>
  )
}
