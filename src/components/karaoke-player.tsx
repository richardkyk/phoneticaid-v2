import { useCallback, useEffect, useRef, useState } from 'react'
import {
  LocateFixedIcon,
  PauseIcon,
  PlayIcon,
  Repeat1Icon,
  SkipBackIcon,
  SkipForwardIcon,
  VideoIcon,
  VideoOffIcon,
  XIcon,
} from 'lucide-react'
import {
  canUseKaraoke,
  formatPlaybackTime,
  nextPlaybackRate,
} from '@/lib/karaoke'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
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
const POLL_INTERVAL_MS = 80
const YOUTUBE_API_SRC = 'https://www.youtube.com/iframe_api'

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

  const playing = useKaraokeStore((s) => s.playing)
  const currentMs = useKaraokeStore((s) => s.currentMs)
  const durationMs = useKaraokeStore((s) => s.durationMs)
  const playbackRate = useKaraokeStore((s) => s.playbackRate)
  const loopSegmentIndex = useKaraokeStore((s) => s.loopSegmentIndex)
  const autoFollow = useKaraokeStore((s) => s.autoFollow)
  const videoVisible = useKaraokeStore((s) => s.videoVisible)
  const seekRequest = useKaraokeStore((s) => s.seekRequest)
  const playToggleSeq = useKaraokeStore((s) => s.playToggleSeq)

  const containerRef = useRef<HTMLDivElement>(null)
  const playerRef = useRef<YTPlayer | null>(null)
  const playerReadyRef = useRef(false)
  const [playerReady, setPlayerReady] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const segmentsRef = useRef(segments)
  segmentsRef.current = segments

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
              const dur = event.target.getDuration?.()
              if (typeof dur === 'number' && Number.isFinite(dur) && dur > 0) {
                store.setPlaybackState({ durationMs: Math.round(dur * 1000) })
              }
            },
            onStateChange: (event) => {
              if (cancelled) return
              const store = useKaraokeStore.getState()
              const cur = event.target.getCurrentTime?.()
              const dur = event.target.getDuration?.()
              const nextCurrentMs =
                typeof cur === 'number' && Number.isFinite(cur) && cur >= 0
                  ? Math.round(cur * 1000)
                  : undefined
              const nextDurationMs =
                typeof dur === 'number' && Number.isFinite(dur) && dur > 0
                  ? Math.round(dur * 1000)
                  : undefined

              if (
                event.data === YT_ENDED &&
                store.loopSegmentIndex !== null &&
                segmentsRef.current[store.loopSegmentIndex]
              ) {
                const loopSeg = segmentsRef.current[store.loopSegmentIndex]
                event.target.seekTo(loopSeg.startMs / 1000, true)
                event.target.playVideo()
                store.setPlaybackState({
                  playing: true,
                  currentMs: loopSeg.startMs,
                  ...(nextDurationMs !== undefined
                    ? { durationMs: nextDurationMs }
                    : {}),
                })
                return
              }

              store.setPlaybackState({
                playing: event.data === YT_PLAYING,
                ...(nextCurrentMs !== undefined
                  ? { currentMs: nextCurrentMs }
                  : {}),
                ...(nextDurationMs !== undefined
                  ? { durationMs: nextDurationMs }
                  : {}),
              })
            },
            onError: () => {
              if (cancelled) return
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
      setPlayerReady(false)
      try {
        player?.destroy()
      } catch {}
      container.replaceChildren()
    }
  }, [videoId])

  useEffect(() => {
    if (!playing) return
    const timer = window.setInterval(() => {
      const player = playerRef.current
      if (!player || !playerReadyRef.current) return
      const sec = player.getCurrentTime?.()
      if (typeof sec !== 'number' || !Number.isFinite(sec)) return
      const ms = Math.max(0, Math.round(sec * 1000))
      const durSec = player.getDuration?.()
      const durMs =
        typeof durSec === 'number' && Number.isFinite(durSec) && durSec > 0
          ? Math.round(durSec * 1000)
          : undefined

      const store = useKaraokeStore.getState()
      const segs = segmentsRef.current
      if (store.loopSegmentIndex !== null && segs[store.loopSegmentIndex]) {
        const loopSeg = segs[store.loopSegmentIndex]
        if (ms >= loopSeg.endMs) {
          player.seekTo(loopSeg.startMs / 1000, true)
          store.setPlaybackState({
            currentMs: loopSeg.startMs,
            ...(durMs !== undefined ? { durationMs: durMs } : {}),
          })
          return
        }
      }

      store.setPlaybackState({
        currentMs: ms,
        ...(durMs !== undefined ? { durationMs: durMs } : {}),
      })
    }, POLL_INTERVAL_MS)

    return () => window.clearInterval(timer)
  }, [playing])

  useEffect(() => {
    if (!seekRequest || seekRequest.seq === lastHandledSeekSeqRef.current) {
      return
    }
    const player = playerRef.current
    if (!player || !playerReadyRef.current) return
    lastHandledSeekSeqRef.current = seekRequest.seq
    player.seekTo(seekRequest.ms / 1000, true)
  }, [seekRequest, playerReady])

  useEffect(() => {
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

  const handleStepSegment = (direction: -1 | 1) => {
    const store = useKaraokeStore.getState()
    if (!hasSegments) {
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
        for (let i = segments.length - 1; i >= 0; i--) {
          if (segments[i].startMs < store.currentMs) {
            targetIndex = i
            break
          }
        }
      }
    } else if (activeSegmentIndex >= 0) {
      targetIndex = Math.min(segments.length - 1, activeSegmentIndex + 1)
    } else {
      const nextIdx = segments.findIndex((seg) => seg.startMs > store.currentMs)
      targetIndex = nextIdx >= 0 ? nextIdx : segments.length - 1
    }

    if (store.loopSegmentIndex !== null) {
      store.setLoopSegmentIndex(targetIndex)
    }
    store.requestSeek(segments[targetIndex].startMs)
  }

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
      store.requestSeek(segments[targetIndex].startMs)
    }
  }

  if (!videoId) return null

  const sliderMax = durationMs > 0 ? durationMs : 1
  const sliderValue = Math.min(currentMs, sliderMax)

  return (
    <div
      data-karaoke-player=""
      role="region"
      aria-label="Karaoke player"
      className="pointer-events-none absolute inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-20 flex flex-col items-center gap-2 sm:bottom-4 print:hidden"
    >
      <div
        className={cn(
          'pointer-events-auto overflow-hidden rounded-xl border bg-black shadow-lg [&_iframe]:size-full',
          videoVisible
            ? 'h-27 w-48 sm:h-36 sm:w-64'
            : 'pointer-events-none h-px w-px overflow-hidden border-0 opacity-0 shadow-none',
        )}
      >
        <div ref={containerRef} className="size-full" />
      </div>

      <div className="pointer-events-auto flex w-full max-w-[min(100%,38rem)] flex-col gap-1.5 rounded-2xl border bg-background/95 px-3 py-2 shadow-lg backdrop-blur-md sm:w-auto">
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
