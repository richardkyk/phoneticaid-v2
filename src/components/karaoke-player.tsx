import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ALargeSmallIcon,
  EyeIcon,
  PauseIcon,
  PlayIcon,
  ScrollTextIcon,
  VideoIcon,
  VideoOffIcon,
  XIcon,
} from 'lucide-react'
import {
  KARAOKE_SEEK_GUARD_TOLERANCE_MS,
  MAX_KARAOKE_ZOOM,
  MIN_KARAOKE_ZOOM,
  canUseKaraoke,
  clampSyncOffsetMs,
  createPlaybackClock,
  createPlaybackClockForSeek,
  formatPlaybackTime,
  nextPlaybackRate,
  reanchorPlaybackClock,
  segmentSeekMs,
  stepPlaybackClock,
} from '@/lib/karaoke'
import type { PlaybackClock } from '@/lib/karaoke'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import type { Project } from '@/lib/stores/projects-store'
import { cn } from '@/lib/utils'
import { KaraokeTapButton } from './karaoke-tap-button'
import { Button } from './ui/button'

interface YTPlayer {
  playVideo: () => void
  pauseVideo: () => void
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void
  setPlaybackRate: (rate: number) => void
  getCurrentTime?: () => number
  getDuration?: () => number
  destroy: () => void
}

interface YTPlayerEvent {
  target: YTPlayer
}

interface YTOnStateChangeEvent {
  target: YTPlayer
  data: number
}

interface YTNamespace {
  Player: new (
    element: HTMLElement,
    options: {
      width?: string | number
      height?: string | number
      videoId: string
      playerVars?: Record<string, string | number>
      events?: {
        onReady?: (event: YTPlayerEvent) => void
        onStateChange?: (event: YTOnStateChangeEvent) => void
        onError?: () => void
      }
    },
  ) => YTPlayer
}

declare global {
  interface Window {
    YT?: YTNamespace
    onYouTubeIframeAPIReady?: () => void
  }
}

const YT_ENDED = 0
const YT_PLAYING = 1
const YT_BUFFERING = 3
const YOUTUBE_API_SRC = 'https://www.youtube.com/iframe_api'

function readPlayerTimeMs(player: YTPlayer | null): number | null {
  const sec = player?.getCurrentTime?.()
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec < 0) {
    return null
  }
  return Math.round(sec * 1000)
}

function readPlayerDurationMs(player: YTPlayer | null): number | undefined {
  const sec = player?.getDuration?.()
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) {
    return undefined
  }
  return Math.round(sec * 1000)
}

let youtubeApiPromise: Promise<YTNamespace> | null = null

function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('YouTube IFrame API requires a browser'))
  }
  if (window.YT?.Player) {
    return Promise.resolve(window.YT)
  }
  if (youtubeApiPromise) {
    return youtubeApiPromise
  }

  youtubeApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const prevReady = window.onYouTubeIframeAPIReady
    window.onYouTubeIframeAPIReady = () => {
      prevReady?.()
      if (window.YT?.Player) {
        resolve(window.YT)
      } else {
        youtubeApiPromise = null
        reject(new Error('YouTube IFrame API failed to initialize'))
      }
    }

    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${YOUTUBE_API_SRC}"]`,
    )
    if (existing) {
      existing.addEventListener(
        'error',
        () => {
          youtubeApiPromise = null
          reject(new Error('Failed to load YouTube IFrame API'))
        },
        { once: true },
      )
      return
    }

    const script = document.createElement('script')
    script.src = YOUTUBE_API_SRC
    script.async = true
    script.onerror = () => {
      youtubeApiPromise = null
      reject(new Error('Failed to load YouTube IFrame API'))
    }
    document.head.appendChild(script)
  })

  return youtubeApiPromise
}

import type { KaraokeMode } from './karaoke-view'

interface KaraokePlayerProps {
  project: Project
  activeSegmentIndex: number
  mode: KaraokeMode
  onTogglePreview?: () => void
  onExit?: () => void
}

export function KaraokePlayer({
  project,
  activeSegmentIndex,
  mode,
  onTogglePreview,
  onExit,
}: KaraokePlayerProps) {
  const source = project.source
  const videoId = canUseKaraoke(source) ? source.videoId : null
  const segments = source?.segments ?? []
  const hasSegments = segments.length > 0
  const syncOffsetMs = clampSyncOffsetMs(source?.syncOffsetMs)

  const playing = useKaraokeStore((s) => s.playing)
  const currentMs = useKaraokeStore((s) => s.currentMs)
  const durationMs = useKaraokeStore((s) => s.durationMs)
  const playbackRate = useKaraokeStore((s) => s.playbackRate)
  const autoFollow = useKaraokeStore((s) => s.autoFollow)
  const videoVisible = useKaraokeStore((s) => s.videoVisible)
  const zoom = useKaraokeStore((s) => s.zoom)
  const seekRequest = useKaraokeStore((s) => s.seekRequest)
  const playToggleSeq = useKaraokeStore((s) => s.playToggleSeq)

  const containerRef = useRef<HTMLDivElement>(null)
  const playerRef = useRef<YTPlayer | null>(null)
  const playerReadyRef = useRef(false)
  const [playerReady, setPlayerReady] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [zoomOpen, setZoomOpen] = useState(false)

  const segmentsRef = useRef(segments)
  segmentsRef.current = segments
  const syncOffsetMsRef = useRef(syncOffsetMs)
  syncOffsetMsRef.current = syncOffsetMs
  const playbackRateRef = useRef(playbackRate)
  const clockRef = useRef<PlaybackClock | null>(null)

  const lastHandledSeekSeqRef = useRef(0)
  const lastHandledPlayToggleSeqRef = useRef(
    useKaraokeStore.getState().playToggleSeq,
  )

  useEffect(() => {
    if (!videoId) return
    const container = containerRef.current
    if (!container) return

    let cancelled = false
    let player: YTPlayer | null = null
    // the last state other than buffering, to tell starting from resuming
    let settledState: number | null = null
    playerReadyRef.current = false
    playerRef.current = null
    clockRef.current = null
    setPlayerReady(false)
    setLoadError(null)

    const mountEl = document.createElement('div')
    container.replaceChildren(mountEl)

    void loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled) return
        player = new YT.Player(mountEl, {
          width: '100%',
          height: '100%',
          videoId,
          playerVars: {
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              if (cancelled) {
                try {
                  event.target.destroy()
                } catch {}
                return
              }
              playerRef.current = event.target
              playerReadyRef.current = true
              setPlayerReady(true)

              const store = useKaraokeStore.getState()
              event.target.setPlaybackRate(store.playbackRate)
              const durMs = readPlayerDurationMs(event.target)
              if (durMs !== undefined) {
                store.setPlaybackState({ durationMs: durMs })
              }
            },
            onStateChange: (event) => {
              if (cancelled) return
              const store = useKaraokeStore.getState()
              if (event.data !== YT_BUFFERING) {
                if (event.data === YT_PLAYING && settledState !== YT_PLAYING) {
                  store.notePlayStart()
                }
                settledState = event.data
              }
              const nextCurrentMs = readPlayerTimeMs(event.target)
              const nextDurationMs = readPlayerDurationMs(event.target)

              const now = performance.now()
              const activeSeekGuard =
                clockRef.current?.seekGuard &&
                now < clockRef.current.seekGuard.expiresWallMs
                  ? clockRef.current.seekGuard
                  : undefined
              const isStaleSeekSample =
                activeSeekGuard !== undefined &&
                nextCurrentMs !== null &&
                Math.abs(nextCurrentMs - activeSeekGuard.targetMs) >
                  KARAOKE_SEEK_GUARD_TOLERANCE_MS

              if (event.data === YT_PLAYING) {
                if (isStaleSeekSample && clockRef.current) {
                  clockRef.current = {
                    ...clockRef.current,
                    anchorWallMs: now,
                    lastSampledMs: nextCurrentMs,
                  }
                } else {
                  const anchorMs = nextCurrentMs ?? store.currentMs
                  clockRef.current = createPlaybackClock(
                    anchorMs,
                    now,
                    nextCurrentMs,
                  )
                }
              } else if (!isStaleSeekSample) {
                clockRef.current = null
              }

              store.setPlaybackState({
                playing: event.data === YT_PLAYING,
                ended: event.data === YT_ENDED,
                ...(nextCurrentMs !== null && !isStaleSeekSample
                  ? { currentMs: nextCurrentMs }
                  : {}),
                ...(nextDurationMs !== undefined
                  ? { durationMs: nextDurationMs }
                  : {}),
              })
            },
            onError: () => {
              if (cancelled) return
              clockRef.current = null
              setLoadError('Unable to load YouTube video.')
              useKaraokeStore.getState().setPlaybackState({ playing: false })
            },
          },
        })
        playerRef.current = player
      })
      .catch(() => {
        if (!cancelled) {
          setLoadError('Unable to load YouTube player.')
        }
      })

    return () => {
      cancelled = true
      playerReadyRef.current = false
      playerRef.current = null
      clockRef.current = null
      setPlayerReady(false)
      try {
        player?.destroy()
      } catch {}
      container.replaceChildren()
    }
  }, [videoId])

  useEffect(() => {
    if (!playing) {
      return
    }

    let rafId = 0

    const tick = () => {
      rafId = window.requestAnimationFrame(tick)

      const player = playerRef.current
      if (!player || !playerReadyRef.current) return

      const now = performance.now()
      const sampledMs = readPlayerTimeMs(player)
      const durMs = readPlayerDurationMs(player)
      const store = useKaraokeStore.getState()
      const effectiveDurationMs = durMs ?? store.durationMs

      const activeClock =
        clockRef.current ??
        createPlaybackClock(sampledMs ?? store.currentMs, now, sampledMs)
      const stepped = stepPlaybackClock(
        activeClock,
        sampledMs,
        now,
        playbackRateRef.current,
        effectiveDurationMs,
      )
      clockRef.current = stepped.clock
      const ms = stepped.currentMs

      const currentChanged = ms !== store.currentMs
      const durationChanged = durMs !== undefined && durMs !== store.durationMs
      if (currentChanged || durationChanged) {
        store.setPlaybackState({
          ...(currentChanged ? { currentMs: ms } : {}),
          ...(durationChanged ? { durationMs: durMs } : {}),
        })
      }
    }

    rafId = window.requestAnimationFrame(tick)

    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [playing])

  useEffect(() => {
    if (!seekRequest || seekRequest.seq === lastHandledSeekSeqRef.current) {
      return
    }
    const player = playerRef.current
    if (!player || !playerReadyRef.current) return
    lastHandledSeekSeqRef.current = seekRequest.seq
    clockRef.current = createPlaybackClockForSeek(
      seekRequest.ms,
      performance.now(),
      readPlayerTimeMs(player),
    )
    player.seekTo(seekRequest.ms / 1000, true)
  }, [seekRequest, playerReady])

  useEffect(() => {
    const prevRate = playbackRateRef.current
    if (
      prevRate !== playbackRate &&
      clockRef.current &&
      useKaraokeStore.getState().playing
    ) {
      const { durationMs: storeDurationMs } = useKaraokeStore.getState()
      clockRef.current = reanchorPlaybackClock(
        clockRef.current,
        performance.now(),
        prevRate,
        storeDurationMs,
      )
    }
    playbackRateRef.current = playbackRate
    const player = playerRef.current
    if (!player || !playerReadyRef.current) return
    player.setPlaybackRate(playbackRate)
  }, [playbackRate, playerReady])

  const togglePlay = useCallback(() => {
    const player = playerRef.current
    if (!player || !playerReadyRef.current) return
    if (useKaraokeStore.getState().playing) {
      player.pauseVideo()
    } else {
      player.playVideo()
    }
  }, [])

  useEffect(() => {
    if (playToggleSeq === lastHandledPlayToggleSeqRef.current) return
    lastHandledPlayToggleSeqRef.current = playToggleSeq
    togglePlay()
  }, [playToggleSeq, togglePlay])

  const handleStepSegment = useCallback(
    (direction: -1 | 1) => {
      const store = useKaraokeStore.getState()
      const segs = segmentsRef.current
      const offsetMs = syncOffsetMsRef.current
      if (segs.length === 0) {
        const target =
          direction < 0
            ? Math.max(0, store.currentMs - 5000)
            : store.durationMs > 0
              ? Math.min(store.durationMs, store.currentMs + 5000)
              : store.currentMs + 5000
        store.requestSeek(target)
        return
      }

      let targetIndex: number
      if (direction < 0) {
        if (activeSegmentIndex > 0) {
          targetIndex = activeSegmentIndex - 1
        } else if (activeSegmentIndex === 0) {
          targetIndex = 0
        } else {
          targetIndex = 0
          for (let i = segs.length - 1; i >= 0; i--) {
            if (segmentSeekMs(segs[i].startMs, offsetMs) < store.currentMs) {
              targetIndex = i
              break
            }
          }
        }
      } else if (activeSegmentIndex >= 0) {
        targetIndex = Math.min(segs.length - 1, activeSegmentIndex + 1)
      } else {
        const nextIdx = segs.findIndex(
          (seg) => segmentSeekMs(seg.startMs, offsetMs) > store.currentMs,
        )
        targetIndex = nextIdx >= 0 ? nextIdx : segs.length - 1
      }

      store.setAutoFollow(true)
      store.requestSeek(segmentSeekMs(segs[targetIndex].startMs, offsetMs))
    },
    [activeSegmentIndex],
  )

  useEffect(() => {
    const blockedSelector =
      'input, textarea, select, [contenteditable], [role="dialog"]'
    const isBlocked = (el: EventTarget | null) =>
      el instanceof HTMLElement && Boolean(el.closest(blockedSelector))

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (isBlocked(document.activeElement) || isBlocked(e.target)) return

      if (e.key === 'Escape') {
        if (!onExit) return
        e.preventDefault()
        onExit()
        return
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === ' ') {
        e.preventDefault()
        togglePlay()
        return
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault()
        const { currentMs: cur, durationMs: dur } = useKaraokeStore.getState()
        const nextMs =
          e.key === 'ArrowLeft'
            ? Math.max(0, cur - 5000)
            : dur > 0
              ? Math.min(dur, cur + 5000)
              : cur + 5000
        useKaraokeStore.getState().requestSeek(nextMs)
        return
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        handleStepSegment(e.key === 'ArrowUp' ? -1 : 1)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [togglePlay, handleStepSegment, onExit])

  if (!videoId) return null

  const sliderMax = durationMs > 0 ? durationMs : 1
  const sliderValue = Math.min(currentMs, sliderMax)
  const zoomPercent = Math.round(zoom * 100)

  return (
    <div
      data-karaoke-player=""
      role="region"
      aria-label="Karaoke player"
      className="sticky bottom-0 z-20 flex shrink-0 flex-col items-center gap-2 border-t bg-background/95 px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] backdrop-blur-md sm:py-2.5 print:hidden"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-full h-12 bg-gradient-to-t from-[var(--paper-bg)] via-[var(--paper-bg)]/80 to-transparent"
      />
      {/* scrolling turns following off, which is easy to miss */}
      {!autoFollow && activeSegmentIndex >= 0 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-karaoke-back-to-line=""
          className={cn(
            'absolute bottom-full left-1/2 mb-3 h-8 -translate-x-1/2 gap-1.5 rounded-full bg-background/95 px-3 text-xs font-medium shadow-md backdrop-blur-md',
            // clear of the tap button on phones
            mode === 'edit' && 'max-sm:left-3 max-sm:translate-x-0',
          )}
          onClick={() => useKaraokeStore.getState().setAutoFollow(true)}
        >
          <ScrollTextIcon className="size-3.5" />
          Back to current line
        </Button>
      )}
      {mode === 'edit' && (
        <KaraokeTapButton
          project={project}
          className="absolute right-3 bottom-full mb-3 sm:right-5"
        />
      )}
      <div
        data-karaoke-video={videoVisible ? '' : undefined}
        className={cn(
          'overflow-hidden rounded-xl border bg-black shadow-sm [&_iframe]:size-full',
          videoVisible
            ? 'h-24 w-44 sm:h-32 sm:w-56'
            : 'pointer-events-none -my-1 h-px w-px overflow-hidden border-0 opacity-0 shadow-none',
        )}
      >
        <div ref={containerRef} className="size-full" />
      </div>

      <div className="flex w-full max-w-[min(100%,40rem)] flex-col gap-1">
        {zoomOpen && (
          <div
            data-karaoke-zoom-controls=""
            className="flex items-center justify-center gap-1.5 pb-1 text-xs"
          >
            <span className="text-[11px] font-medium text-muted-foreground">
              Size
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Zoom out"
              title="Zoom out (Cmd/Ctrl -)"
              disabled={zoom <= MIN_KARAOKE_ZOOM}
              className="h-6 min-w-7 px-2 text-xs font-medium shadow-none"
              onClick={() => useKaraokeStore.getState().zoomOut()}
            >
              -
            </Button>
            <span
              data-karaoke-zoom-value=""
              className="min-w-12 text-center text-xs font-medium tabular-nums"
            >
              {zoomPercent}%
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Zoom in"
              title="Zoom in (Cmd/Ctrl +)"
              disabled={zoom >= MAX_KARAOKE_ZOOM}
              className="h-6 min-w-7 px-2 text-xs font-medium shadow-none"
              onClick={() => useKaraokeStore.getState().zoomIn()}
            >
              +
            </Button>
            {zoom !== 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Reset text size"
                title="Reset text size (Cmd/Ctrl 0)"
                className="h-6 px-2 text-[11px] text-muted-foreground shadow-none"
                onClick={() => useKaraokeStore.getState().resetZoom()}
              >
                Reset
              </Button>
            )}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-center gap-1 sm:flex-nowrap">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={playing ? 'Pause' : 'Play'}
            title={playing ? 'Pause (Space)' : 'Play (Space)'}
            disabled={!playerReady && !loadError}
            onClick={togglePlay}
          >
            {playing ? (
              <PauseIcon className="size-4" />
            ) : (
              <PlayIcon className="size-4" />
            )}
          </Button>
          <div className="order-first flex w-full items-center gap-2 px-1 sm:order-none sm:w-auto">
            <span className="min-w-9 shrink-0 text-right text-[11px] text-muted-foreground tabular-nums">
              {formatPlaybackTime(currentMs)}
            </span>
            <input
              type="range"
              aria-label="Playback position"
              min={0}
              max={sliderMax}
              value={sliderValue}
              onChange={(e) =>
                useKaraokeStore.getState().requestSeek(Number(e.target.value))
              }
              className="h-1.5 min-w-28 flex-1 cursor-pointer accent-[var(--brand)] sm:w-36 md:w-44"
            />
            <span className="min-w-9 shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {formatPlaybackTime(durationMs)}
            </span>
          </div>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            title="Playback speed"
            aria-label={`Playback speed ${playbackRate}x`}
            className="h-7 min-w-11 px-1.5 text-xs font-medium tabular-nums"
            onClick={() =>
              useKaraokeStore
                .getState()
                .setPlaybackRate(nextPlaybackRate(playbackRate))
            }
          >
            {playbackRate}x
          </Button>

          <Button
            type="button"
            variant={autoFollow ? 'secondary' : 'ghost'}
            size="icon-sm"
            title={autoFollow ? 'Auto-follow on' : 'Auto-follow off'}
            aria-label="Auto-follow active line"
            aria-pressed={autoFollow}
            disabled={!hasSegments}
            className={cn(
              'shadow-none',
              autoFollow && hasSegments && 'text-[var(--brand)]',
            )}
            onClick={() => useKaraokeStore.getState().toggleAutoFollow()}
          >
            <ScrollTextIcon className="size-4" />
          </Button>

          {onTogglePreview && (
            <Button
              type="button"
              variant={mode === 'view' ? 'secondary' : 'ghost'}
              size="icon-sm"
              title={mode === 'view' ? 'Exit preview' : 'Preview'}
              aria-label={mode === 'view' ? 'Exit preview' : 'Preview'}
              aria-pressed={mode === 'view'}
              className={cn(
                'shadow-none',
                mode === 'view' && 'text-[var(--brand)]',
              )}
              onClick={onTogglePreview}
            >
              <EyeIcon className="size-4" />
            </Button>
          )}

          <Button
            type="button"
            variant={zoomOpen || zoom !== 1 ? 'secondary' : 'ghost'}
            size="icon-sm"
            title={zoom !== 1 ? `Text size (${zoomPercent}%)` : 'Text size'}
            aria-label={zoom !== 1 ? `Text size ${zoomPercent}%` : 'Text size'}
            aria-pressed={zoomOpen}
            className={cn(
              'shadow-none',
              (zoomOpen || zoom !== 1) && 'text-[var(--brand)]',
            )}
            onClick={() => setZoomOpen((open) => !open)}
          >
            <ALargeSmallIcon className="size-4" />
          </Button>

          <Button
            type="button"
            variant={videoVisible ? 'secondary' : 'ghost'}
            size="icon-sm"
            title={videoVisible ? 'Hide video' : 'Show video'}
            aria-label={videoVisible ? 'Hide video' : 'Show video'}
            aria-pressed={videoVisible}
            className={cn('shadow-none', videoVisible && 'text-[var(--brand)]')}
            onClick={() => useKaraokeStore.getState().toggleVideoVisible()}
          >
            {videoVisible ? (
              <VideoIcon className="size-4" />
            ) : (
              <VideoOffIcon className="size-4" />
            )}
          </Button>

          {onExit && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title="Exit karaoke mode (Esc)"
              aria-label="Exit karaoke mode"
              onClick={onExit}
            >
              <XIcon className="size-4" />
            </Button>
          )}
        </div>

        {loadError && (
          <p className="text-center text-[11px] text-destructive">
            {loadError}
          </p>
        )}
        {!loadError && !hasSegments && (
          <p className="text-center text-[11px] text-muted-foreground">
            No line timings yet. Re-import to sync lines.
          </p>
        )}
      </div>
    </div>
  )
}
