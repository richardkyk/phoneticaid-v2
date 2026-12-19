import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { MusicIcon } from 'lucide-react'
import { useIsMobile } from '@/hooks/use-mobile'
import {
  MAX_KARAOKE_ZOOM,
  MIN_KARAOKE_ZOOM,
  buildKaraokeBlocks,
  clampSyncOffsetMs,
  formatLineTime,
  isMarkerInOrder,
  karaokeLineKey,
  karaokeMarkerKey,
  musicMarkers,
  outOfOrderSegments,
  segmentSeekMs,
} from '@/lib/karaoke'
import {
  INITIAL_CHROME_STATE,
  INITIAL_WINDOW_SCROLL_STATE,
  stepWindowScrollChrome,
} from '@/lib/mobile-chrome'
import type { WindowScrollChromeState } from '@/lib/mobile-chrome'
import { getText } from '@/lib/piece-table'
import type { DocumentStore } from '@/lib/stores/document-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import type { Project } from '@/lib/stores/projects-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { clamp, cn } from '@/lib/utils'
import type { TextAnalysis } from '@/lib/words'
import { useHiddenPinyin } from './reading-aids'
import { READING_PICKER_WIDTH, ReadingPopover } from './reading-picker'

const ZOOM_SPEED = 0.01
const MAX_ZOOM_DELTA_PER_EVENT = 8
const WHEEL_GESTURE_GAP_MS = 150

type GestureEvent = UIEvent & {
  scale: number
}

interface KaraokeReadingPickerProps {
  rootRef: RefObject<HTMLDivElement | null>
  analysis: TextAnalysis
  script: DocumentStore['script']
}
// The readings of the pinyin tapped while editing timing, under it
function KaraokeReadingPicker({
  rootRef,
  analysis,
  script,
}: KaraokeReadingPickerProps) {
  const index = useReadingsStore((s) => s.picking)
  const zoom = useKaraokeStore((s) => s.zoom)
  const [style, setStyle] = useState<CSSProperties | null>(null)

  useLayoutEffect(() => {
    const place = () => {
      const root = rootRef.current
      const pinyin =
        index === null
          ? null
          : root?.querySelector(`[data-karaoke-pinyin="${index}"]`)
      if (!root || !pinyin) {
        setStyle(null)
        return
      }
      const rect = pinyin.getBoundingClientRect()
      const rootRect = root.getBoundingClientRect()
      const width = Math.min(READING_PICKER_WIDTH, rootRect.width - 16)
      // above the pinyin in the lower half, clear of the player
      const playerTop =
        window.document
          .querySelector('[data-karaoke-player]')
          ?.getBoundingClientRect().top ?? window.innerHeight
      const above = rect.top > playerTop / 2
      setStyle({
        width,
        top: above
          ? rect.top - rootRect.top - 6
          : rect.bottom - rootRect.top + 6,
        transform: above ? 'translateY(-100%)' : undefined,
        left: clamp(
          rect.left + rect.width / 2 - rootRect.left - width / 2,
          8,
          rootRect.width - width - 8,
        ),
      })
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [index, zoom, rootRef])

  if (index === null || !style) return null
  return (
    <ReadingPopover
      index={index}
      analysis={analysis}
      script={script}
      style={style}
    />
  )
}

// A line or break's start time, in a column down the left while editing.
// Nothing for a line that plays on from the line above.
function TimingLabel({
  label,
  tone,
}: {
  label: string | null
  tone: 'muted' | 'faint' | 'selected' | 'warning'
}) {
  if (label === null) return null
  return (
    <span
      aria-hidden="true"
      data-karaoke-time=""
      className={cn(
        'pointer-events-none absolute top-1.5 left-2.5 font-mono text-[10px] tabular-nums sm:top-1/2 sm:left-3 sm:-translate-y-1/2 sm:text-[11px]',
        tone === 'muted' && 'text-muted-foreground',
        tone === 'faint' && 'text-muted-foreground/50',
        tone === 'selected' && 'font-semibold text-[var(--brand)]',
        tone === 'warning' && 'font-semibold text-destructive',
      )}
    >
      {label}
    </span>
  )
}

export type KaraokeMode = 'edit' | 'view'

interface KaraokeViewProps {
  project: Project
  document: DocumentStore
  analysis: TextAnalysis
  display: string | null
  activeSegmentIndex: number
  // the music marker playing, as its index in musicMarkers(source), else null
  activeMarker?: number | null
  mode: KaraokeMode
}

export function KaraokeView({
  project,
  document,
  analysis,
  display,
  activeSegmentIndex,
  activeMarker = null,
  mode,
}: KaraokeViewProps) {
  const narrow = useIsMobile()
  const canHover = useMemo(
    () => window.matchMedia?.('(hover: hover)').matches === true,
    [],
  )
  const settingsDrawerOpen = useUiStore((s) => s.settingsDrawerOpen)
  const playStartSeq = useKaraokeStore((s) => s.playStartSeq)
  const autoFollow = useKaraokeStore((s) => s.autoFollow)
  const videoVisible = useKaraokeStore((s) => s.videoVisible)
  const zoom = useKaraokeStore((s) => s.zoom)
  const selectedKey = useKaraokeStore((s) => s.selectedKey)
  const peeking = useRevealStore((s) => s.peeking)

  const hidden = useHiddenPinyin(document, analysis)
  const text = useMemo(() => getText(project.pt), [project.pt])
  const syncOffsetMs = clampSyncOffsetMs(project.source?.syncOffsetMs)
  const editing = mode === 'edit'
  const segments = project.source?.segments
  const blocks = useMemo(
    () => buildKaraokeBlocks(text, segments),
    [text, segments],
  )
  const outOfOrder = useMemo(
    () => outOfOrderSegments(segments ?? []),
    [segments],
  )
  const markers = useMemo(() => musicMarkers(project.source), [project.source])

  const rootRef = useRef<HTMLDivElement>(null)
  const targetElsRef = useRef(new Map<string, HTMLElement>())
  const lastScrolledKeyRef = useRef<string | null>(null)
  const lastZoomRef = useRef(zoom)
  const programmaticScrollUntilRef = useRef(0)
  const scrollChromeRef = useRef<WindowScrollChromeState>(
    INITIAL_WINDOW_SCROLL_STATE,
  )
  const settingsDrawerOpenRef = useRef(settingsDrawerOpen)
  useEffect(() => {
    if (!editing) useReadingsStore.getState().setPicking(null)
  }, [editing])
  useEffect(() => () => useReadingsStore.getState().setPicking(null), [])

  const registerTarget = useCallback((key: string, el: HTMLElement | null) => {
    if (el) {
      targetElsRef.current.set(key, el)
    } else {
      targetElsRef.current.delete(key)
    }
  }, [])

  const scrollToTarget = useCallback(
    (key: string, behavior: ScrollBehavior) => {
      const target = targetElsRef.current.get(key)
      if (!target) return

      const headerEl = window.document.querySelector<HTMLElement>('header')
      const headerRect = headerEl?.getBoundingClientRect()
      const visibleTop =
        headerRect && headerRect.bottom > 0 ? headerRect.bottom : 0

      const playerEl = window.document.querySelector<HTMLElement>(
        '[data-karaoke-player]',
      )
      const playerRect = playerEl?.getBoundingClientRect()
      const visibleBottom =
        playerRect && playerRect.top > visibleTop
          ? playerRect.top
          : window.innerHeight

      const visibleCenter = visibleTop + (visibleBottom - visibleTop) / 2
      const targetRect = target.getBoundingClientRect()
      const targetCenter = targetRect.top + targetRect.height / 2
      const desiredScrollY = Math.max(
        0,
        window.scrollY + (targetCenter - visibleCenter),
      )
      if (Math.abs(desiredScrollY - window.scrollY) < 1) return

      programmaticScrollUntilRef.current =
        Date.now() + (behavior === 'smooth' ? 700 : 100)
      if (typeof window.scrollTo === 'function') {
        try {
          window.scrollTo({ top: desiredScrollY, behavior })
        } catch {
          // jsdom may not implement window.scrollTo
        }
      }
    },
    [],
  )

  const activeTargetKey =
    activeMarker !== null
      ? `marker-${activeMarker}`
      : activeSegmentIndex >= 0
        ? `seg-${activeSegmentIndex}`
        : null

  // Smoothly center the active line whenever it changes,
  // auto-follow is turned back on, the docked video toggles, or zoom changes.
  useEffect(() => {
    const zoomChanged = lastZoomRef.current !== zoom
    lastZoomRef.current = zoom
    // the opening effect below scrolls to the selected line instead
    if (
      lastScrolledKeyRef.current === null &&
      useKaraokeStore.getState().selectedKey
    ) {
      lastScrolledKeyRef.current = activeTargetKey ?? ''
      return
    }
    if (!autoFollow || !activeTargetKey) return
    const behavior: ScrollBehavior =
      zoomChanged || lastScrolledKeyRef.current === null ? 'auto' : 'smooth'
    lastScrolledKeyRef.current = activeTargetKey
    scrollToTarget(activeTargetKey, behavior)
  }, [activeTargetKey, autoFollow, videoVisible, zoom, scrollToTarget])

  // On opening, go to the line the editor's cursor was on
  useEffect(() => {
    const selected = useKaraokeStore.getState().selectedKey
    if (selected) scrollToTarget(selected, 'auto')
  }, [scrollToTarget])

  // Handle in-flow zoom gestures and pause auto-follow on manual scrolling
  // without blocking native single-finger touch scroll or normal wheel scroll.
  useEffect(() => {
    const rootEl = rootRef.current
    let controlHeld = false
    const handleControl = (e: KeyboardEvent) => {
      if (e.key === 'Control') controlHeld = e.type === 'keydown'
    }
    const releaseControl = () => {
      controlHeld = false
    }
    const syncControl = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') controlHeld = e.ctrlKey
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if ((!e.ctrlKey && !e.metaKey) || e.altKey) return
      const karaoke = useKaraokeStore.getState()
      if (e.key === '=' || e.key === '+') karaoke.zoomIn()
      else if (e.key === '-') karaoke.zoomOut()
      else if (e.key === '0') karaoke.resetZoom()
      else return
      e.preventDefault()
    }

    let liveWheelZoom: number | null = null
    let wheelGestureTimer: number | undefined
    const handleWheel = (e: WheelEvent) => {
      const isPinchZoom = (e.ctrlKey || e.metaKey) && !controlHeld
      if (isPinchZoom) {
        e.preventDefault()
        window.clearTimeout(wheelGestureTimer)
        wheelGestureTimer = window.setTimeout(() => {
          liveWheelZoom = null
        }, WHEEL_GESTURE_GAP_MS)

        const unit =
          e.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? 16
            : e.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? window.innerHeight
              : 1
        const clampedDelta = clamp(
          e.deltaY * unit,
          -MAX_ZOOM_DELTA_PER_EVENT,
          MAX_ZOOM_DELTA_PER_EVENT,
        )
        const karaoke = useKaraokeStore.getState()
        const baseZoom =
          liveWheelZoom !== null &&
          Math.abs(liveWheelZoom - karaoke.zoom) <= 0.01
            ? liveWheelZoom
            : karaoke.zoom
        liveWheelZoom = clamp(
          baseZoom * Math.exp(-clampedDelta * ZOOM_SPEED),
          MIN_KARAOKE_ZOOM,
          MAX_KARAOKE_ZOOM,
        )
        karaoke.setZoom(liveWheelZoom)
        return
      }

      if (!useKaraokeStore.getState().autoFollow) return
      if (Date.now() < programmaticScrollUntilRef.current) return
      useKaraokeStore.getState().setAutoFollow(false)
    }

    const handleManualTouchMove = (e: TouchEvent) => {
      if (e.touches && e.touches.length >= 2) return
      if (!useKaraokeStore.getState().autoFollow) return
      if (Date.now() < programmaticScrollUntilRef.current) return
      useKaraokeStore.getState().setAutoFollow(false)
    }

    let gestureActive = false
    let gestureStartZoom = 1
    let touchPinch: { startDistance: number; startZoom: number } | null = null

    const touchDistance = (touches: TouchList) => {
      const dx = touches[0].clientX - touches[1].clientX
      const dy = touches[0].clientY - touches[1].clientY
      return Math.hypot(dx, dy)
    }

    const handleGestureStart = (e: Event) => {
      e.preventDefault()
      gestureActive = true
      gestureStartZoom = useKaraokeStore.getState().zoom
    }

    const handleGestureChange = (e: Event) => {
      e.preventDefault()
      const gesture = e as GestureEvent
      if (typeof gesture.scale === 'number' && Number.isFinite(gesture.scale)) {
        useKaraokeStore.getState().setZoom(gestureStartZoom * gesture.scale)
      }
    }

    const handleGestureEnd = () => {
      gestureActive = false
    }

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        const startDistance = touchDistance(e.touches)
        if (startDistance > 0) {
          touchPinch = {
            startDistance,
            startZoom: useKaraokeStore.getState().zoom,
          }
        }
      } else {
        touchPinch = null
      }
    }

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2) {
        touchPinch = null
        return
      }
      e.preventDefault()
      if (gestureActive) return
      const distance = touchDistance(e.touches)
      if (distance <= 0) return
      if (!touchPinch) {
        touchPinch = {
          startDistance: distance,
          startZoom: useKaraokeStore.getState().zoom,
        }
        return
      }
      useKaraokeStore
        .getState()
        .setZoom(touchPinch.startZoom * (distance / touchPinch.startDistance))
    }

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        touchPinch = null
      }
    }

    window.addEventListener('keydown', handleKeyDown, true)
    window.addEventListener('keydown', handleControl, true)
    window.addEventListener('keyup', handleControl, true)
    window.addEventListener('blur', releaseControl)
    window.addEventListener('pointerdown', syncControl, true)
    window.addEventListener('pointermove', syncControl, true)
    window.document.addEventListener('visibilitychange', releaseControl)
    window.addEventListener('wheel', handleWheel, { passive: false })
    window.addEventListener('touchmove', handleManualTouchMove, {
      passive: true,
    })
    rootEl?.addEventListener('gesturestart', handleGestureStart, {
      passive: false,
    })
    rootEl?.addEventListener('gesturechange', handleGestureChange, {
      passive: false,
    })
    rootEl?.addEventListener('gestureend', handleGestureEnd)
    rootEl?.addEventListener('touchstart', handleTouchStart, { passive: true })
    rootEl?.addEventListener('touchmove', handleTouchMove, { passive: false })
    rootEl?.addEventListener('touchend', handleTouchEnd, { passive: true })
    rootEl?.addEventListener('touchcancel', handleTouchEnd, { passive: true })

    return () => {
      window.clearTimeout(wheelGestureTimer)
      window.removeEventListener('keydown', handleKeyDown, true)
      window.removeEventListener('keydown', handleControl, true)
      window.removeEventListener('keyup', handleControl, true)
      window.removeEventListener('blur', releaseControl)
      window.removeEventListener('pointerdown', syncControl, true)
      window.removeEventListener('pointermove', syncControl, true)
      window.document.removeEventListener('visibilitychange', releaseControl)
      window.removeEventListener('wheel', handleWheel)
      window.removeEventListener('touchmove', handleManualTouchMove)
      rootEl?.removeEventListener('gesturestart', handleGestureStart)
      rootEl?.removeEventListener('gesturechange', handleGestureChange)
      rootEl?.removeEventListener('gestureend', handleGestureEnd)
      rootEl?.removeEventListener('touchstart', handleTouchStart)
      rootEl?.removeEventListener('touchmove', handleTouchMove)
      rootEl?.removeEventListener('touchend', handleTouchEnd)
      rootEl?.removeEventListener('touchcancel', handleTouchEnd)
    }
  }, [])

  // Hide the mobile header on downward page scroll and reveal it on upward scroll.
  useEffect(() => {
    if (!narrow) {
      scrollChromeRef.current = INITIAL_WINDOW_SCROLL_STATE
      useUiStore.getState().setMobileChromeHidden(false)
      return
    }

    scrollChromeRef.current = {
      chrome: INITIAL_CHROME_STATE,
      lastScrollY: Math.max(0, window.scrollY),
    }
    useUiStore.getState().setMobileChromeHidden(false)

    const onScroll = () => {
      const maxScrollY = Math.max(
        0,
        window.document.documentElement.scrollHeight - window.innerHeight,
      )
      const clampedY = Math.min(maxScrollY, Math.max(0, window.scrollY))

      if (Date.now() < programmaticScrollUntilRef.current) {
        scrollChromeRef.current = {
          chrome: {
            hidden: scrollChromeRef.current.chrome.hidden,
            accumulatedY: 0,
          },
          lastScrollY: clampedY,
        }
        return
      }

      const prev = scrollChromeRef.current
      const next = stepWindowScrollChrome(
        prev,
        window.scrollY,
        maxScrollY,
        settingsDrawerOpenRef.current,
      )
      if (next !== prev) {
        scrollChromeRef.current = next
        if (next.chrome.hidden !== prev.chrome.hidden) {
          useUiStore.getState().setMobileChromeHidden(next.chrome.hidden)
        }
      }
    }

    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
    }
  }, [narrow])

  // Lines scroll by themselves while playing, which never hides the header,
  // so pressing play hides it. Scrolling up shows it again.
  const lastPlayStartSeqRef = useRef(playStartSeq)
  useEffect(() => {
    if (playStartSeq === lastPlayStartSeqRef.current) return
    lastPlayStartSeqRef.current = playStartSeq
    if (!narrow || settingsDrawerOpenRef.current) return
    scrollChromeRef.current = {
      chrome: { hidden: true, accumulatedY: 0 },
      lastScrollY: scrollChromeRef.current.lastScrollY,
    }
    useUiStore.getState().setMobileChromeHidden(true)
  }, [narrow, playStartSeq])

  useEffect(() => {
    settingsDrawerOpenRef.current = settingsDrawerOpen
    if (!narrow || !settingsDrawerOpen) return
    scrollChromeRef.current = {
      chrome: INITIAL_CHROME_STATE,
      lastScrollY: scrollChromeRef.current.lastScrollY,
    }
    useUiStore.getState().setMobileChromeHidden(false)
  }, [narrow, settingsDrawerOpen])

  useEffect(() => {
    return () => {
      useUiStore.getState().setMobileChromeHidden(false)
      if (typeof window.scrollTo === 'function') {
        try {
          window.scrollTo(0, 0)
        } catch {
          // jsdom may not implement window.scrollTo
        }
      }
    }
  }, [])

  const handleSelectBlock = (segmentIndex: number) => {
    const startMs = project.source?.segments?.[segmentIndex]?.startMs
    if (segmentIndex < 0 || startMs === undefined) return
    const karaoke = useKaraokeStore.getState()
    karaoke.setAutoFollow(true)
    karaoke.requestSeek(segmentSeekMs(startMs, syncOffsetMs))
    scrollToTarget(`seg-${segmentIndex}`, 'smooth')
  }

  const showPinyin = document.showPinyin
  const pinyinAbove = document.pinyinPosition === 'top'

  const started = activeSegmentIndex >= 0 || activeMarker !== null

  // spaced: it sits in a stanza break, which it takes the space of, split
  // evenly around it
  const renderMarker = (index: number, spaced: boolean) => {
    const marker = markers[index]
    const isActive = activeMarker === index
    const markerKey = karaokeMarkerKey(marker.at)
    const isSelected = editing && selectedKey === markerKey
    const markerOutOfOrder = editing && !isMarkerInOrder(segments ?? [], marker)
    const key = `marker-${marker.at}-${index}`
    return (
      <div key={key} className="relative flex w-full justify-center">
        {editing && (
          <TimingLabel
            label={formatLineTime(segmentSeekMs(marker.startMs, syncOffsetMs))}
            tone={
              markerOutOfOrder ? 'warning' : isSelected ? 'selected' : 'muted'
            }
          />
        )}
        <button
          ref={(el) => registerTarget(`marker-${index}`, el)}
          type="button"
          data-karaoke-marker={marker.at}
          data-karaoke-active={isActive ? '' : undefined}
          data-karaoke-selected={isSelected ? '' : undefined}
          data-karaoke-out-of-order={markerOutOfOrder ? '' : undefined}
          aria-label="Instrumental break"
          aria-current={isActive ? 'true' : undefined}
          onClick={() => {
            const karaoke = useKaraokeStore.getState()
            if (editing) karaoke.setSelectedKey(markerKey)
            karaoke.setAutoFollow(true)
            karaoke.requestSeek(segmentSeekMs(marker.startMs, syncOffsetMs))
          }}
          className={cn(
            'flex items-center justify-center rounded-full px-4 py-1.5 transition-all duration-300 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]',
            spaced && 'my-3 sm:my-4',
            // selected is a dashed outline, so it can't be mistaken for playing
            editing && 'border-2 border-dashed border-transparent',
            isActive
              ? 'scale-110 bg-[var(--brand)]/10 text-[var(--brand)] ring-1 ring-[var(--brand)]/25'
              : markerOutOfOrder
                ? cn(
                    'text-destructive opacity-90',
                    !isSelected && 'ring-1 ring-destructive/50',
                  )
                : 'text-muted-foreground opacity-50 hover:opacity-80',
            isSelected &&
              cn(
                'opacity-100',
                markerOutOfOrder
                  ? 'border-destructive'
                  : 'border-[var(--brand)] text-[var(--brand)]',
              ),
          )}
        >
          <MusicIcon
            className={cn(
              'size-[calc(1.25rem*var(--karaoke-scale,1))]',
              isActive && 'animate-pulse',
            )}
          />
        </button>
      </div>
    )
  }

  // the next marker to place while the lines render, in text order
  let nextMarker = 0

  return (
    <div
      ref={rootRef}
      data-karaoke-view=""
      style={{ '--karaoke-scale': zoom } as CSSProperties}
      className="relative w-full bg-[var(--paper-bg)] select-none"
    >
      {/* Soft top edge fade so scrolling lines exit cleanly */}
      <div
        aria-hidden="true"
        className="pointer-events-none sticky top-0 z-10 -mb-14 h-14 bg-gradient-to-b from-[var(--paper-bg)] via-[var(--paper-bg)]/80 to-transparent md:top-12"
      />

      {editing && (
        <KaraokeReadingPicker
          rootRef={rootRef}
          analysis={analysis}
          script={document.script}
        />
      )}

      <div className="w-full px-4 py-[28vh] sm:px-8">
        <div className="mx-auto flex w-full max-w-[min(100%,calc(42rem*max(1,var(--karaoke-scale,1))))] flex-col items-center gap-2.5 sm:gap-3">
          {blocks.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">
              No lyrics to display yet.
            </p>
          ) : (
            blocks.flatMap((block, blockIdx) => {
              // Markers go before the first line starting at or after them
              const rows: Array<ReactNode> = []
              const markersBefore: Array<number> = []
              while (
                nextMarker < markers.length &&
                markers[nextMarker].at <= block.charStart
              ) {
                markersBefore.push(nextMarker++)
              }
              for (const index of markersBefore) {
                rows.push(renderMarker(index, block.hasStanzaBreakBefore))
              }
              const stanzaBreak =
                block.hasStanzaBreakBefore && markersBefore.length === 0

              const isTimed = block.segmentIndex >= 0
              const isActive =
                isTimed &&
                activeMarker === null &&
                block.segmentIndex === activeSegmentIndex
              const lineKey = karaokeLineKey(block.charStart)
              const isSelected = editing && selectedKey === lineKey
              const blockOutOfOrder =
                editing &&
                block.startsSegment &&
                outOfOrder.has(block.segmentIndex)
              const isPast =
                isTimed &&
                (block.segmentIndex < activeSegmentIndex ||
                  (activeMarker !== null &&
                    block.segmentIndex === activeSegmentIndex))

              const blockClassName = cn(
                'group relative w-full rounded-2xl px-4 py-3 text-center transition-all duration-300 ease-out sm:px-6 sm:py-3.5',
                stanzaBreak && 'mt-6 sm:mt-8',
                editing && 'sm:px-20',
                (isTimed || editing) &&
                  'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]',
                // selected is a dashed outline, so it can't be mistaken for playing
                editing && 'border-2 border-dashed border-transparent',
                isActive
                  ? 'scale-[1.02] bg-[var(--brand)]/10 text-[var(--ink)] opacity-100 ring-1 ring-[var(--brand)]/25 shadow-2xs'
                  : blockOutOfOrder
                    ? cn(
                        'text-[var(--ink)] opacity-85 hover:bg-destructive/5',
                        !isSelected && 'ring-1 ring-destructive/50',
                      )
                    : isPast
                      ? 'text-[var(--ink)] opacity-40 hover:bg-muted/40 hover:opacity-75'
                      : started
                        ? 'text-[var(--ink)] opacity-65 hover:bg-muted/40 hover:opacity-90'
                        : 'text-[var(--ink)] opacity-85 hover:bg-muted/40 hover:opacity-100',
                isSelected &&
                  cn(
                    'opacity-100',
                    blockOutOfOrder
                      ? 'border-destructive'
                      : 'border-[var(--brand)]',
                  ),
              )

              const content = (
                <div className="flex flex-col items-center gap-1.5">
                  {block.lines.map((line, lineIdx) => (
                    <div
                      key={`${block.id}-l-${lineIdx}`}
                      className="flex flex-wrap items-end justify-center gap-x-[calc(0.125rem*var(--karaoke-scale,1))] gap-y-[calc(0.75rem*var(--karaoke-scale,1))] sm:gap-x-[calc(0.25rem*var(--karaoke-scale,1))]"
                    >
                      {line.map((charItem) => {
                        const shown = display?.[charItem.index]
                        const ch =
                          shown && shown !== '\n' ? shown : charItem.char
                        const reading = analysis.pinyin[charItem.index] ?? ''
                        const pinyinHidden =
                          Boolean(hidden?.[charItem.index]) && !peeking
                        const visiblePinyin =
                          showPinyin && Boolean(reading) && !pinyinHidden
                        // on touch screens only the selected or playing row's,
                        // so tapping another line still selects and plays it
                        const editable =
                          editing &&
                          visiblePinyin &&
                          (isSelected || isActive || canHover)

                        return (
                          <span
                            key={charItem.index}
                            data-index={charItem.index}
                            className={cn(
                              'inline-flex flex-col items-center',
                              !pinyinAbove && 'flex-col-reverse',
                            )}
                          >
                            {showPinyin && (
                              <span
                                aria-hidden={!visiblePinyin || undefined}
                                data-karaoke-pinyin={charItem.index}
                                title={
                                  editable ? 'Change the reading' : undefined
                                }
                                onClick={
                                  editable
                                    ? (e) => {
                                        e.stopPropagation()
                                        useKaraokeStore
                                          .getState()
                                          .setSelectedKey(lineKey)
                                        const readings =
                                          useReadingsStore.getState()
                                        readings.setPicking(
                                          readings.picking === charItem.index
                                            ? null
                                            : charItem.index,
                                        )
                                      }
                                    : undefined
                                }
                                className={cn(
                                  editable &&
                                    'cursor-pointer rounded underline decoration-current/30 decoration-dotted underline-offset-4 hover:bg-[var(--brand)]/10',
                                  'h-[1.35em] px-0.5 font-sans text-[calc(0.6875rem*var(--karaoke-scale,1))] leading-[1.35] whitespace-nowrap sm:text-[calc(0.75rem*var(--karaoke-scale,1))]',
                                  !visiblePinyin && 'invisible',
                                  isActive
                                    ? 'text-[var(--brand)]'
                                    : 'text-[var(--pinyin-ink)]',
                                )}
                              >
                                {reading || '\u00A0'}
                              </span>
                            )}
                            <span
                              className={cn(
                                'font-chinese text-[calc(1.6rem*var(--karaoke-scale,1))] leading-none tracking-wide sm:text-[calc(2rem*var(--karaoke-scale,1))]',
                                isActive && 'text-foreground',
                              )}
                            >
                              {ch}
                            </span>
                          </span>
                        )
                      })}
                    </div>
                  ))}
                </div>
              )

              const lyric =
                isTimed || editing ? (
                  <button
                    key={block.id}
                    ref={(el) => {
                      registerTarget(lineKey, el)
                      if (block.startsSegment) {
                        registerTarget(`seg-${block.segmentIndex}`, el)
                      }
                    }}
                    type="button"
                    data-karaoke-block={block.segmentIndex}
                    data-karaoke-line={block.charStart}
                    data-karaoke-active={isActive ? '' : undefined}
                    data-karaoke-selected={isSelected ? '' : undefined}
                    data-karaoke-out-of-order={blockOutOfOrder ? '' : undefined}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => {
                      if (editing) {
                        useKaraokeStore.getState().setSelectedKey(lineKey)
                      }
                      if (isTimed) handleSelectBlock(block.segmentIndex)
                    }}
                    className={blockClassName}
                  >
                    {editing && (
                      <TimingLabel
                        label={
                          !isTimed
                            ? 'untimed'
                            : block.startsSegment && block.startMs !== null
                              ? formatLineTime(
                                  segmentSeekMs(block.startMs, syncOffsetMs),
                                )
                              : null
                        }
                        tone={
                          blockOutOfOrder
                            ? 'warning'
                            : isSelected
                              ? 'selected'
                              : isTimed
                                ? 'muted'
                                : 'faint'
                        }
                      />
                    )}
                    {content}
                  </button>
                ) : (
                  <div
                    key={block.id}
                    data-karaoke-block="-1"
                    className={blockClassName}
                  >
                    {content}
                  </div>
                )

              rows.push(lyric)
              if (blockIdx === blocks.length - 1) {
                while (nextMarker < markers.length) {
                  rows.push(renderMarker(nextMarker++, false))
                }
              }
              return rows
            })
          )}
        </div>
      </div>
    </div>
  )
}
