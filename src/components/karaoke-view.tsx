import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { CSSProperties } from 'react'
import { MusicIcon, Repeat1Icon } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { useIsMobile } from '@/hooks/use-mobile'
import {
  MAX_KARAOKE_ZOOM,
  MIN_KARAOKE_ZOOM,
  buildKaraokeTimeline,
  clampSyncOffsetMs,
  getKaraokePlaybackCue,
  interludeProgress,
  karaokeHighlightTimeMs,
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
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { clamp, cn } from '@/lib/utils'
import type { TextAnalysis } from '@/lib/words'
import { useHiddenPinyin } from './reading-aids'

const ZOOM_SPEED = 0.01
const MAX_ZOOM_DELTA_PER_EVENT = 8
const WHEEL_GESTURE_GAP_MS = 150

type GestureEvent = UIEvent & {
  scale: number
}

interface InterludeDotsProps {
  startMs: number
  endMs: number
  syncOffsetMs: number
  active: boolean
}

function InterludeDots({
  startMs,
  endMs,
  syncOffsetMs,
  active,
}: InterludeDotsProps) {
  const currentMs = useKaraokeStore((s) => (active ? s.currentMs : -1))
  const progress = active
    ? interludeProgress(
        startMs,
        endMs,
        karaokeHighlightTimeMs(currentMs, syncOffsetMs),
      )
    : 0

  return (
    <span aria-hidden="true" className="inline-flex items-center gap-1.5">
      {[0, 1, 2].map((dotIdx) => {
        const filled = active && progress >= dotIdx / 3
        return (
          <span
            key={dotIdx}
            data-interlude-dot={dotIdx}
            data-filled={filled ? '' : undefined}
            className={cn(
              'size-1.5 rounded-full transition-all duration-200',
              filled
                ? 'scale-110 bg-[var(--brand)] opacity-100'
                : 'bg-current opacity-30',
            )}
          />
        )
      })}
    </span>
  )
}

interface KaraokeViewProps {
  project: Project
  document: DocumentStore
  analysis: TextAnalysis
  display: string | null
  activeSegmentIndex: number
}

export function KaraokeView({
  project,
  document,
  analysis,
  display,
  activeSegmentIndex,
}: KaraokeViewProps) {
  const narrow = useIsMobile()
  const settingsDrawerOpen = useUiStore((s) => s.settingsDrawerOpen)
  const autoFollow = useKaraokeStore((s) => s.autoFollow)
  const loopSegmentIndex = useKaraokeStore((s) => s.loopSegmentIndex)
  const videoVisible = useKaraokeStore((s) => s.videoVisible)
  const zoom = useKaraokeStore((s) => s.zoom)
  const peeking = useRevealStore((s) => s.peeking)

  const hidden = useHiddenPinyin(document, analysis)
  const text = useMemo(() => getText(project.pt), [project.pt])
  const syncOffsetMs = clampSyncOffsetMs(project.source?.syncOffsetMs)
  const timeline = useMemo(
    () => buildKaraokeTimeline(text, project.source?.segments),
    [text, project.source?.segments],
  )

  const { activeInterludeId, upcomingSegmentIndex } = useKaraokeStore(
    useShallow((state) => {
      const cue = getKaraokePlaybackCue(
        timeline,
        karaokeHighlightTimeMs(state.currentMs, syncOffsetMs),
        activeSegmentIndex,
      )
      return {
        activeInterludeId: cue.activeInterludeId,
        upcomingSegmentIndex: cue.upcomingSegmentIndex,
      }
    }),
  )

  const rootRef = useRef<HTMLDivElement>(null)
  const targetElsRef = useRef(new Map<string, HTMLElement>())
  const lastScrolledKeyRef = useRef<string | null>(null)
  const lastZoomRef = useRef(zoom)
  const programmaticScrollUntilRef = useRef(0)
  const scrollChromeRef = useRef<WindowScrollChromeState>(
    INITIAL_WINDOW_SCROLL_STATE,
  )
  const settingsDrawerOpenRef = useRef(settingsDrawerOpen)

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
    activeSegmentIndex >= 0 ? `seg-${activeSegmentIndex}` : activeInterludeId

  // Smoothly center the active line or interlude whenever it changes,
  // auto-follow is turned back on, the docked video toggles, or zoom changes.
  useEffect(() => {
    const zoomChanged = lastZoomRef.current !== zoom
    lastZoomRef.current = zoom
    if (!autoFollow || !activeTargetKey) return
    const behavior: ScrollBehavior =
      zoomChanged || lastScrolledKeyRef.current === null ? 'auto' : 'smooth'
    lastScrolledKeyRef.current = activeTargetKey
    scrollToTarget(activeTargetKey, behavior)
  }, [activeTargetKey, autoFollow, videoVisible, zoom, scrollToTarget])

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

  const handleSelectBlock = (segmentIndex: number, startMs: number | null) => {
    if (segmentIndex < 0 || startMs === null) return
    const karaoke = useKaraokeStore.getState()
    if (karaoke.loopSegmentIndex !== null) {
      karaoke.setLoopSegmentIndex(segmentIndex)
    }
    karaoke.setAutoFollow(true)
    karaoke.requestSeek(segmentSeekMs(startMs, syncOffsetMs))
    scrollToTarget(`seg-${segmentIndex}`, 'smooth')
  }

  const handleSelectInterlude = (id: string, startMs: number) => {
    const karaoke = useKaraokeStore.getState()
    karaoke.setAutoFollow(true)
    karaoke.requestSeek(segmentSeekMs(startMs, syncOffsetMs))
    scrollToTarget(id, 'smooth')
  }

  const showPinyin = document.showPinyin
  const pinyinAbove = document.pinyinPosition === 'top'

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

      <div className="w-full px-4 py-[28vh] sm:px-8">
        <div className="mx-auto flex w-full max-w-[min(100%,calc(42rem*max(1,var(--karaoke-scale,1))))] flex-col items-center gap-2.5 sm:gap-3">
          {timeline.length === 0 ? (
            <p className="py-16 text-center text-sm text-muted-foreground">
              No lyrics to display yet.
            </p>
          ) : (
            timeline.map((item, idx) => {
              if (item.kind === 'interlude') {
                const isActiveInterlude = item.id === activeInterludeId
                return (
                  <button
                    key={item.id}
                    ref={(el) => registerTarget(item.id, el)}
                    type="button"
                    data-karaoke-interlude={item.id}
                    data-karaoke-interlude-active={
                      isActiveInterlude ? '' : undefined
                    }
                    aria-label="Instrumental break"
                    aria-current={isActiveInterlude ? 'true' : undefined}
                    onClick={() => handleSelectInterlude(item.id, item.startMs)}
                    className={cn(
                      'my-2 inline-flex cursor-pointer items-center justify-center gap-2 rounded-full px-4 py-2 transition-all duration-300 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]',
                      isActiveInterlude
                        ? 'scale-[1.02] bg-[var(--brand)]/10 text-[var(--brand)] opacity-100 ring-1 ring-[var(--brand)]/25'
                        : 'text-muted-foreground opacity-55 hover:bg-muted/40 hover:opacity-90',
                    )}
                  >
                    <MusicIcon className="size-4" />
                    <InterludeDots
                      startMs={item.startMs}
                      endMs={item.endMs}
                      syncOffsetMs={syncOffsetMs}
                      active={isActiveInterlude}
                    />
                  </button>
                )
              }

              const block = item
              const precededByInterlude =
                idx > 0 && timeline[idx - 1].kind === 'interlude'
              const isTimed = block.segmentIndex >= 0 && block.startMs !== null
              const isActive =
                isTimed && block.segmentIndex === activeSegmentIndex
              const isUpcoming =
                isTimed &&
                !isActive &&
                block.segmentIndex === upcomingSegmentIndex
              const isPast =
                isTimed &&
                activeSegmentIndex >= 0 &&
                block.segmentIndex < activeSegmentIndex
              const isLooped =
                isTimed && loopSegmentIndex === block.segmentIndex

              const blockClassName = cn(
                'group relative w-full rounded-2xl px-4 py-3 text-center transition-all duration-300 ease-out sm:px-6 sm:py-3.5',
                block.hasStanzaBreakBefore &&
                  !precededByInterlude &&
                  'mt-6 sm:mt-8',
                isTimed &&
                  'cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]',
                isActive
                  ? 'scale-[1.02] bg-[var(--brand)]/10 text-[var(--ink)] opacity-100 ring-1 ring-[var(--brand)]/25 shadow-2xs'
                  : isUpcoming
                    ? 'bg-[var(--brand)]/[0.045] text-[var(--ink)] opacity-90 ring-1 ring-[var(--brand)]/25'
                    : isPast
                      ? 'text-[var(--ink)] opacity-40 hover:bg-muted/40 hover:opacity-75'
                      : activeSegmentIndex >= 0
                        ? 'text-[var(--ink)] opacity-65 hover:bg-muted/40 hover:opacity-90'
                        : 'text-[var(--ink)] opacity-85 hover:bg-muted/40 hover:opacity-100',
              )

              const content = (
                <>
                  {isUpcoming && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute top-1.5 right-3 inline-flex items-center gap-1 text-[10px] font-medium text-[var(--brand)]"
                    >
                      <span className="size-1.5 rounded-full bg-[var(--brand)]" />
                      Up next
                    </span>
                  )}
                  <div className="flex flex-col items-center gap-1.5">
                    {block.lines.map((line, lineIdx) => (
                      <div
                        key={`${block.id}-l-${lineIdx}`}
                        className="flex flex-wrap items-end justify-center gap-x-[calc(0.125rem*var(--karaoke-scale,1))] gap-y-[calc(0.5rem*var(--karaoke-scale,1))] sm:gap-x-[calc(0.25rem*var(--karaoke-scale,1))]"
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
                                  className={cn(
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
                                  'font-chinese text-[calc(1.6rem*var(--karaoke-scale,1))] leading-snug tracking-wide sm:text-[calc(2rem*var(--karaoke-scale,1))]',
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
                    {isLooped && (
                      <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-[var(--brand)]/15 px-2 py-0.5 text-[10px] font-medium text-[var(--brand)]">
                        <Repeat1Icon className="size-3" />
                        Looping line
                      </span>
                    )}
                  </div>
                </>
              )

              if (isTimed) {
                return (
                  <button
                    key={block.id}
                    ref={(el) =>
                      registerTarget(`seg-${block.segmentIndex}`, el)
                    }
                    type="button"
                    data-karaoke-block={block.segmentIndex}
                    data-karaoke-active={isActive ? '' : undefined}
                    data-karaoke-upcoming={isUpcoming ? '' : undefined}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() =>
                      handleSelectBlock(block.segmentIndex, block.startMs)
                    }
                    className={blockClassName}
                  >
                    {content}
                  </button>
                )
              }

              return (
                <div
                  key={block.id}
                  data-karaoke-block="-1"
                  className={blockClassName}
                >
                  {content}
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}
