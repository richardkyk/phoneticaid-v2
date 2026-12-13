import { AppHeader } from '@/components/app-header'
import { Document } from '@/components/document'
import { SettingsPanel } from '@/components/settings-panel'
import { VersionHistoryDialog } from '@/components/version-history-dialog'
import { Button } from '@/components/ui/button'
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { formatDisplayImportError } from '@/lib/transcribe/errors'
import { retryProjectImport } from '@/lib/transcribe/retry'
import { Link, createFileRoute, redirect } from '@tanstack/react-router'
import { useIsMobile } from '@/hooks/use-mobile'
import { AlertCircleIcon, Loader2Icon, RotateCwIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

// A project's workspace
export const Route = createFileRoute('/projects/$projectId')({
  component: Workspace,
  // projects are stored in the browser
  ssr: false,
  beforeLoad: ({ params }) => {
    const store = useProjectsStore.getState()
    if (!store.projects.some((p) => p.id === params.projectId)) {
      throw redirect({ to: '/' })
    }
    store.setActiveProject(params.projectId)
  },
})

function Workspace() {
  const narrow = useIsMobile()
  const settingsOpen = useUiStore((state) => state.settingsOpen)
  const drawerOpen = useUiStore((state) => state.settingsDrawerOpen)
  const project = useProjectsStore((state) =>
    state.projects.find((p) => p.id === state.activeId),
  )
  const importJob = project?.importJob
  const [retrying, setRetrying] = useState(false)
  const [drawerEl, setDrawerEl] = useState<HTMLDivElement | null>(null)

  const handleRetry = async () => {
    if (!project || retrying) return
    setRetrying(true)
    try {
      await retryProjectImport(project)
    } catch (err) {
      toast.error(
        formatDisplayImportError(
          err instanceof Error ? err.message : undefined,
        ),
      )
    } finally {
      setRetrying(false)
    }
  }
  // the drawer's only on narrow screens, and taps on the pages only close it
  // while it's open
  useEffect(() => {
    if (!narrow) {
      const ui = useUiStore.getState()
      ui.setSettingsDrawerOpen(false)
      ui.setMobileChromeHidden(false)
    }
  }, [narrow])
  // Vaul disables its iOS scroll-lock when modal={false} / repositionInputs={false},
  // so dragging the drawer header or past scroll bounds rubber-bands the Safari page.
  // Block window touch scrolling on the drawer while leaving inner scrolling untouched.
  useEffect(() => {
    if (!drawerEl) return
    let lastY = 0
    let scroller: HTMLElement | null = null

    const findScroller = (target: EventTarget | null) => {
      let el = target instanceof HTMLElement ? target : null
      while (el && el !== drawerEl) {
        const overflowY = getComputedStyle(el).overflowY
        if (
          (overflowY === 'auto' || overflowY === 'scroll') &&
          el.scrollHeight > el.clientHeight
        ) {
          return el
        }
        el = el.parentElement
      }
      return null
    }

    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      lastY = e.touches[0].clientY
      scroller = findScroller(e.target)
    }

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return
      const y = e.touches[0].clientY
      const dy = y - lastY
      lastY = y

      if (!scroller) {
        e.preventDefault()
        return
      }
      const atTop = scroller.scrollTop <= 0
      const atBottom =
        scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1
      if ((atTop && dy > 0) || (atBottom && dy < 0)) {
        e.preventDefault()
      }
    }

    drawerEl.addEventListener('touchstart', onTouchStart, { passive: true })
    drawerEl.addEventListener('touchmove', onTouchMove, { passive: false })
    return () => {
      drawerEl.removeEventListener('touchstart', onTouchStart)
      drawerEl.removeEventListener('touchmove', onTouchMove)
    }
  }, [drawerEl])

  // a pinch zooms the pages (see canvas.tsx), anywhere else (e.g. on the
  // drawer) it would zoom the whole app in Safari
  useEffect(() => {
    const preventZoom = (e: Event) => e.preventDefault()
    document.addEventListener('gesturestart', preventZoom)
    document.addEventListener('gesturechange', preventZoom)
    return () => {
      document.removeEventListener('gesturestart', preventZoom)
      document.removeEventListener('gesturechange', preventZoom)
    }
  }, [])

  useEffect(() => {
    return () => {
      useKaraokeStore.getState().exit()
    }
  }, [])

  return (
    // fixed to the viewport so the canvas scrolls rather than the page, and
    // the page has nothing to scroll (iOS scrolls it to show a focused input)
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-background">
      <AppHeader />
      <div className="relative flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">
          {importJob?.status === 'queued' || importJob?.status === 'running' ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--canvas-bg)] p-6 text-center">
              <Loader2Icon className="size-8 animate-spin text-[var(--brand)]" />
              <div className="text-sm font-medium text-foreground">
                {importJob.stageDetail || 'Transcribing...'}
              </div>
              <p className="max-w-sm text-xs text-muted-foreground">
                Transcription runs in the background. You can close this page
                and come back later.
              </p>
            </div>
          ) : importJob?.status === 'failed' ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 bg-[var(--canvas-bg)] p-6 text-center">
              <AlertCircleIcon className="size-8 text-destructive" />
              <div className="text-sm font-semibold text-foreground">
                Import failed
              </div>
              <p className="max-w-sm text-xs text-muted-foreground">
                {formatDisplayImportError(importJob.error)}
              </p>
              <div className="mt-1 flex items-center gap-2">
                <Button size="sm" disabled={retrying} onClick={handleRetry}>
                  <RotateCwIcon
                    className={retrying ? 'animate-spin' : undefined}
                  />
                  Retry
                </Button>
                <Button variant="outline" size="sm" asChild>
                  <Link to="/" replace>
                    All projects
                  </Link>
                </Button>
              </div>
            </div>
          ) : (
            <Document />
          )}
        </div>
        {!narrow && settingsOpen && <SettingsPanel />}
        {/* on narrow screens it's a drawer from the bottom, leaving the top
        of the page in view. The pages can still be panned and zoomed under
        it, and tapping them closes it (see editor.tsx) */}
        {narrow && (
          <Drawer
            // vaul is patched to pass this on to Radix, which otherwise
            // blocks touches outside the drawer (patches/vaul.patch)
            modal={false}
            // the page is already fixed, so its body needn't be on Safari
            noBodyStyles
            repositionInputs={false}
            open={drawerOpen}
            onOpenChange={(open) =>
              useUiStore.getState().setSettingsDrawerOpen(open)
            }
          >
            <DrawerContent
              ref={setDrawerEl}
              className="h-[66dvh] bg-sidebar data-[vaul-drawer-direction=bottom]:mt-0 data-[vaul-drawer-direction=bottom]:max-h-none print:hidden"
              aria-describedby={undefined}
            >
              <DrawerTitle className="sr-only">Settings</DrawerTitle>
              <SettingsPanel
                className="min-h-0 w-full flex-1 border-l-0"
                inDrawer
                bottomInset="env(safe-area-inset-bottom)"
              />
            </DrawerContent>
          </Drawer>
        )}
      </div>
      <VersionHistoryDialog />
    </div>
  )
}
