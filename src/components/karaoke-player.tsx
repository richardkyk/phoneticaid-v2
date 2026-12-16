import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ALargeSmallIcon,
  LocateFixedIcon,
  PauseIcon,
  PencilLineIcon,
  PlayIcon,
  Repeat1Icon,
  SkipBackIcon,
  SkipForwardIcon,
  TimerIcon,
  VideoIcon,
  VideoOffIcon,
  XIcon,
} from 'lucide-react'
import {
  KARAOKE_SEEK_GUARD_TOLERANCE_MS,
  KARAOKE_SYNC_OFFSET_LIMIT_MS,
  KARAOKE_SYNC_OFFSET_STEP_MS,
  MAX_KARAOKE_ZOOM,
  MIN_KARAOKE_ZOOM,
  canUseKaraoke,
  clampSyncOffsetMs,
  createPlaybackClock,
  createPlaybackClockForSeek,
  formatPlaybackTime,
  formatSyncOffset,
  nextPlaybackRate,
  reanchorPlaybackClock,
  segmentEndMs,
  segmentSeekMs,
  stepPlaybackClock,
} from '@/lib/karaoke'
import type { PlaybackClock } from '@/lib/karaoke'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { cn } from '@/lib/utils'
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

const YT_PLAYING = 1
const YT_ENDED = 0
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

interface KaraokePlayerProps {
  project: Project
  activeSegmentIndex: number
}

export function KaraokePlayer({
  project,
  activeSegmentIndex,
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
  const loopSegmentIndex = useKaraokeStore((s) => s.loopSegmentIndex)
  const timingEdit = useKaraokeStore((s) => s.timingEdit)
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
  const [syncOpen, setSyncOpen] = useState(false)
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
              const nextCurrentMs = readPlayerTimeMs(event.target)
              const nextDurationMs = readPlayerDurationMs(event.target)

              if (
                event.data === YT_ENDED &&
                store.loopSegmentIndex !== null &&
                segmentsRef.current[store.loopSegmentIndex]
              ) {
                const loopSeg = segmentsRef.current[store.loopSegmentIndex]
                const loopStartMs = segmentSeekMs(
                  loopSeg.startMs,
                  syncOffsetMsRef.current,
                )
                clockRef.current = createPlaybackClockForSeek(
                  loopStartMs,
                  performance.now(),
                  nextCurrentMs,
                )
                event.target.seekTo(loopStartMs / 1000, true)
                event.target.playVideo()
                store.setPlaybackState({
                  playing: true,
                  currentMs: loopStartMs,
                  ...(nextDurationMs !== undefined
                    ? { durationMs: nextDurationMs }
                    : {}),
                })
                return
              }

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

      const segs = segmentsRef.current
      if (store.loopSegmentIndex !== null && segs[store.loopSegmentIndex]) {
        const loopSeg = segs[store.loopSegmentIndex]
        const loopStartMs = segmentSeekMs(
          loopSeg.startMs,
          syncOffsetMsRef.current,
        )
        const loopEndMs = segmentSeekMs(
          segmentEndMs(segs, store.loopSegmentIndex),
          syncOffsetMsRef.current,
        )
        if (loopEndMs > loopStartMs && ms >= loopEndMs) {
          clockRef.current = createPlaybackClockForSeek(
            loopStartMs,
            now,
            sampledMs,
          )
          player.seekTo(loopStartMs / 1000, true)
          const loopCurrentChanged = loopStartMs !== store.currentMs
          const loopDurationChanged =
            durMs !== undefined && durMs !== store.durationMs
          if (loopCurrentChanged || loopDurationChanged) {
            store.setPlaybackState({
              ...(loopCurrentChanged ? { currentMs: loopStartMs } : {}),
              ...(loopDurationChanged ? { durationMs: durMs } : {}),
            })
          }
          return
        }
      }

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

      if (store.loopSegmentIndex !== null) {
        store.setLoopSegmentIndex(targetIndex)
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
        e.preventDefault()
        useKaraokeStore.getState().exit()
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
  }, [togglePlay, handleStepSegment])

  const handleToggleLoop = () => {
    if (!hasSegments) return
    const store = useKaraokeStore.getState()
    if (store.loopSegmentIndex !== null) {
      store.setLoopSegmentIndex(null)
      return
    }
    const targetIndex = activeSegmentIndex >= 0 ? activeSegmentIndex : 0
    store.setLoopSegmentIndex(targetIndex)
    if (activeSegmentIndex < 0) {
      store.requestSeek(
        segmentSeekMs(segments[targetIndex].startMs, syncOffsetMsRef.current),
      )
    }
  }

  const persistSyncOffset = useCallback(
    (nextMs: number) => {
      const currentSource =
        useProjectsStore.getState().projects.find((p) => p.id === project.id)
          ?.source ?? project.source
      if (!currentSource) return
      const clamped = clampSyncOffsetMs(nextMs)
      const { syncOffsetMs: _prev, ...restSource } = currentSource
      const nextSource =
        clamped === 0 ? restSource : { ...restSource, syncOffsetMs: clamped }
      useProjectsStore.getState().updateProject(project.id, {
        source: nextSource,
      })
    },
    [project.id, project.source],
  )

  const adjustSyncOffset = useCallback(
    (deltaMs: number) => {
      const latestSource =
        useProjectsStore.getState().projects.find((p) => p.id === project.id)
          ?.source ?? project.source
      const current = clampSyncOffsetMs(latestSource?.syncOffsetMs)
      persistSyncOffset(current + deltaMs)
    },
    [persistSyncOffset, project.id, project.source],
  )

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
        {syncOpen && hasSegments && (
          <div
            data-karaoke-sync-controls=""
            className="flex items-center justify-center gap-1.5 pb-1 text-xs"
          >
            <span className="text-[11px] font-medium text-muted-foreground">
              Sync
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Highlight earlier"
              title="Highlight earlier (-0.1s)"
              disabled={syncOffsetMs <= -KARAOKE_SYNC_OFFSET_LIMIT_MS}
              className="h-6 px-2 text-[11px] font-medium tabular-nums shadow-none"
              onClick={() => adjustSyncOffset(-KARAOKE_SYNC_OFFSET_STEP_MS)}
            >
              Earlier -0.1s
            </Button>
            <span
              data-karaoke-sync-offset=""
              className="min-w-12 text-center text-xs font-medium tabular-nums"
            >
              {formatSyncOffset(syncOffsetMs)}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label="Highlight later"
              title="Highlight later (+0.1s)"
              disabled={syncOffsetMs >= KARAOKE_SYNC_OFFSET_LIMIT_MS}
              className="h-6 px-2 text-[11px] font-medium tabular-nums shadow-none"
              onClick={() => adjustSyncOffset(KARAOKE_SYNC_OFFSET_STEP_MS)}
            >
              +0.1s Later
            </Button>
            {syncOffsetMs !== 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="Reset sync offset"
                title="Reset sync offset"
                className="h-6 px-2 text-[11px] text-muted-foreground shadow-none"
                onClick={() => persistSyncOffset(0)}
              >
                Reset
              </Button>
            )}
          </div>
        )}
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
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title="Previous line"
            aria-label="Previous line"
            onClick={() => handleStepSegment(-1)}
          >
            <SkipBackIcon className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title="Next line"
            aria-label="Next line"
            onClick={() => handleStepSegment(1)}
          >
            <SkipForwardIcon className="size-4" />
          </Button>

          <div className="order-first flex w-full items-center gap-2 px-1 sm:order-none sm:w-auto">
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
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {formatPlaybackTime(currentMs)} / {formatPlaybackTime(durationMs)}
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
            variant={loopSegmentIndex !== null ? 'secondary' : 'ghost'}
            size="icon-sm"
            title={
              loopSegmentIndex !== null
                ? 'Stop looping line'
                : 'Loop current line'
            }
            aria-label="Loop line"
            aria-pressed={loopSegmentIndex !== null}
            disabled={!hasSegments}
            className={cn(
              'shadow-none',
              loopSegmentIndex !== null && 'text-[var(--brand)]',
            )}
            onClick={handleToggleLoop}
          >
            <Repeat1Icon className="size-4" />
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
            <LocateFixedIcon className="size-4" />
          </Button>

          <Button
            type="button"
            variant={syncOpen || syncOffsetMs !== 0 ? 'secondary' : 'ghost'}
            size={syncOffsetMs !== 0 ? 'sm' : 'icon-sm'}
            title={
              syncOffsetMs !== 0
                ? `Lyric sync offset (${formatSyncOffset(syncOffsetMs)})`
                : 'Adjust lyric sync offset'
            }
            aria-label={
              syncOffsetMs !== 0
                ? `Lyric sync offset ${formatSyncOffset(syncOffsetMs)}`
                : 'Lyric sync offset'
            }
            aria-pressed={syncOpen}
            disabled={!hasSegments}
            className={cn(
              'shadow-none',
              syncOffsetMs !== 0 &&
                'h-7 gap-1 px-1.5 text-xs font-medium tabular-nums',
              (syncOpen || syncOffsetMs !== 0) &&
                hasSegments &&
                'text-[var(--brand)]',
            )}
            onClick={() =>
              setSyncOpen((open) => {
                if (!open) setZoomOpen(false)
                return !open
              })
            }
          >
            <TimerIcon className="size-4 shrink-0" />
            {syncOffsetMs !== 0 && (
              <span>{formatSyncOffset(syncOffsetMs)}</span>
            )}
          </Button>

          <Button
            type="button"
            variant={timingEdit ? 'secondary' : 'ghost'}
            size="icon-sm"
            title={timingEdit ? 'Done editing line timing' : 'Edit line timing'}
            aria-label="Edit line timing"
            aria-pressed={timingEdit}
            className={cn('shadow-none', timingEdit && 'text-[var(--brand)]')}
            onClick={() => useKaraokeStore.getState().toggleTimingEdit()}
          >
            <PencilLineIcon className="size-4" />
          </Button>

          <Button
            type="button"
            variant={zoomOpen || zoom !== 1 ? 'secondary' : 'ghost'}
            size={zoom !== 1 ? 'sm' : 'icon-sm'}
            title={zoom !== 1 ? `Text size (${zoomPercent}%)` : 'Text size'}
            aria-label={zoom !== 1 ? `Text size ${zoomPercent}%` : 'Text size'}
            aria-pressed={zoomOpen}
            className={cn(
              'shadow-none',
              zoom !== 1 && 'h-7 gap-1 px-1.5 text-xs font-medium tabular-nums',
              (zoomOpen || zoom !== 1) && 'text-[var(--brand)]',
            )}
            onClick={() =>
              setZoomOpen((open) => {
                if (!open) setSyncOpen(false)
                return !open
              })
            }
          >
            <ALargeSmallIcon className="size-4 shrink-0" />
            {zoom !== 1 && <span>{zoomPercent}%</span>}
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

          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title="Exit karaoke mode (Esc)"
            aria-label="Exit karaoke mode"
            onClick={() => useKaraokeStore.getState().exit()}
          >
            <XIcon className="size-4" />
          </Button>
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
