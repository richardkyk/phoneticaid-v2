import { AppHeader } from '@/components/app-header'
import { Document } from '@/components/document'
import { SettingsPanel } from '@/components/settings-panel'
import { Toaster } from '@/components/ui/sonner'
import { Drawer, DrawerContent, DrawerTitle } from '@/components/ui/drawer'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useIsMobile } from '@/hooks/use-mobile'
import { useEffect, useState } from 'react'

// Drawer is 78dvh tall so the upper snap sits at translateY(0) (snap = 1),
// where Vaul allows inner scrolling instead of dragging/closing the sheet.
// At snap 0.64, Vaul offsets by 36dvh so 42dvh remains visible.
const DRAWER_SNAPS: Array<number | string> = [0.64, 1]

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
  const [snap, setSnap] = useState<number | string | null>(DRAWER_SNAPS[0])
  const [drawerEl, setDrawerEl] = useState<HTMLDivElement | null>(null)
  // the drawer's only on narrow screens, and taps on the pages only close it
  // while it's open
  useEffect(() => {
    if (!narrow) {
      const ui = useUiStore.getState()
      ui.setSettingsDrawerOpen(false)
      ui.setMobileChromeHidden(false)
    }
  }, [narrow])
  useEffect(() => {
    if (!drawerOpen) setSnap(DRAWER_SNAPS[0])
  }, [drawerOpen])
  const drawerExpanded = snap === DRAWER_SNAPS[1]
  // Vaul disables its iOS scroll-lock when modal={false} / repositionInputs={false},
  // so dragging inside the non-scrollable half-open drawer (or past scroll bounds)
  // rubber-bands the entire Safari page. Block window touch scrolling on the drawer
  // while leaving inner overflow-y-auto scrolling untouched.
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

  return (
    // fixed to the viewport so the canvas scrolls rather than the page, and
    // the page has nothing to scroll (iOS scrolls it to show a focused input)
    <div className="fixed inset-0 flex flex-col overflow-hidden bg-background">
      <AppHeader />
      <div className="relative flex min-h-0 flex-1">
        <div className="min-w-0 flex-1">
          <Document />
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
            // avoid Vaul shrinking an h-dvh snap drawer when a settings input focuses
            repositionInputs={false}
            snapPoints={DRAWER_SNAPS}
            activeSnapPoint={snap}
            setActiveSnapPoint={setSnap}
            open={drawerOpen}
            onOpenChange={(open) => {
              if (!open) setSnap(DRAWER_SNAPS[0])
              useUiStore.getState().setSettingsDrawerOpen(open)
            }}
          >
            <DrawerContent
              ref={setDrawerEl}
              className="h-[78dvh] bg-sidebar data-[vaul-drawer-direction=bottom]:mt-0 data-[vaul-drawer-direction=bottom]:max-h-none print:hidden"
              onFocusCapture={(e) => {
                if (
                  e.target instanceof HTMLInputElement &&
                  snap === DRAWER_SNAPS[0]
                ) {
                  setSnap(DRAWER_SNAPS[1])
                }
              }}
              aria-describedby={undefined}
            >
              <DrawerTitle className="sr-only">Settings</DrawerTitle>
              <SettingsPanel
                className="min-h-0 w-full flex-1 border-l-0"
                inDrawer
                scrollable={drawerExpanded}
                bottomInset="env(safe-area-inset-bottom)"
              />
            </DrawerContent>
          </Drawer>
        )}
      </div>
      <Toaster position="top-right" />
    </div>
  )
}
