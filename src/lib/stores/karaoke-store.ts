import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  canUseKaraoke,
  clampKaraokeZoom,
  setLineStartMs,
  stepKaraokeZoom,
} from '../karaoke'
import type { KaraokePlaybackRate } from '../karaoke'
import { useHistoryStore } from './history-store'
import { useProjectsStore } from './projects-store'

export interface KaraokeSeekRequest {
  ms: number
  seq: number
}

interface KaraokeState {
  active: boolean
  projectId: string | null
  playing: boolean
  currentMs: number
  durationMs: number
  playbackRate: KaraokePlaybackRate
  loopSegmentIndex: number | null
  autoFollow: boolean
  videoVisible: boolean
  zoom: number
  timingEdit: boolean
  seekRequest: KaraokeSeekRequest | null
  playToggleSeq: number

  enter: (projectId: string) => void
  exit: () => void
  toggle: (projectId: string) => void
  setPlaybackState: (
    patch: Partial<{ playing: boolean; currentMs: number; durationMs: number }>,
  ) => void
  setPlaybackRate: (rate: KaraokePlaybackRate) => void
  setLoopSegmentIndex: (index: number | null) => void
  setAutoFollow: (enabled: boolean) => void
  toggleAutoFollow: () => void
  toggleVideoVisible: () => void
  toggleTimingEdit: () => void
  setZoom: (zoom: number) => void
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  requestSeek: (ms: number) => void
  requestPlayToggle: () => void
}

const clampMs = (ms: number) => (Number.isFinite(ms) ? Math.max(0, ms) : 0)

export const useKaraokeStore = create<KaraokeState>()(
  persist(
    (set, get) => ({
      active: false,
      projectId: null,
      playing: false,
      currentMs: 0,
      durationMs: 0,
      playbackRate: 1,
      loopSegmentIndex: null,
      autoFollow: true,
      videoVisible: true,
      zoom: 1,
      timingEdit: false,
      seekRequest: null,
      playToggleSeq: 0,

      enter: (projectId) =>
        set({
          active: true,
          projectId,
          playing: false,
          currentMs: 0,
          durationMs: 0,
          loopSegmentIndex: null,
          autoFollow: true,
          timingEdit: false,
          seekRequest: null,
        }),

      exit: () =>
        set({
          active: false,
          projectId: null,
          playing: false,
          currentMs: 0,
          durationMs: 0,
          loopSegmentIndex: null,
          timingEdit: false,
          seekRequest: null,
        }),

      toggle: (projectId) => {
        const state = get()
        if (state.active && state.projectId === projectId) {
          state.exit()
        } else {
          state.enter(projectId)
        }
      },

      setPlaybackState: (patch) =>
        set((state) => ({
          playing: patch.playing ?? state.playing,
          currentMs:
            patch.currentMs !== undefined
              ? clampMs(patch.currentMs)
              : state.currentMs,
          durationMs:
            patch.durationMs !== undefined
              ? clampMs(patch.durationMs)
              : state.durationMs,
        })),

      setPlaybackRate: (playbackRate) => set({ playbackRate }),

      setLoopSegmentIndex: (loopSegmentIndex) => set({ loopSegmentIndex }),

      setAutoFollow: (autoFollow) => set({ autoFollow }),

      toggleAutoFollow: () =>
        set((state) => ({ autoFollow: !state.autoFollow })),

      toggleVideoVisible: () =>
        set((state) => ({ videoVisible: !state.videoVisible })),

      toggleTimingEdit: () =>
        set((state) => ({ timingEdit: !state.timingEdit })),

      setZoom: (zoom) => {
        const next = clampKaraokeZoom(zoom)
        if (get().zoom !== next) set({ zoom: next })
      },

      zoomIn: () => set((state) => ({ zoom: stepKaraokeZoom(state.zoom, 1) })),

      zoomOut: () =>
        set((state) => ({ zoom: stepKaraokeZoom(state.zoom, -1) })),

      resetZoom: () => {
        if (get().zoom !== 1) set({ zoom: 1 })
      },

      requestSeek: (ms) => {
        const clamped = clampMs(ms)
        const nextSeq = (get().seekRequest?.seq ?? 0) + 1
        set({
          currentMs: clamped,
          seekRequest: { ms: clamped, seq: nextSeq },
        })
      },

      requestPlayToggle: () =>
        set((state) => ({ playToggleSeq: state.playToggleSeq + 1 })),
    }),
    {
      name: 'karaoke-view',
      partialize: (state) => ({ zoom: state.zoom }),
      merge: (persisted, current) => {
        const stored = persisted as Partial<KaraokeState> | undefined
        return {
          ...current,
          ...stored,
          zoom:
            typeof stored?.zoom === 'number'
              ? clampKaraokeZoom(stored.zoom)
              : current.zoom,
        }
      },
    },
  ),
)

// Sets when a karaoke line starts, as an undoable edit of the active
// project's transcript segments
export function retimeLine(
  charStart: number,
  charEnd: number,
  startMs: number,
) {
  const projects = useProjectsStore.getState()
  const source = projects.getActiveProject().source
  if (!source) return
  const before = source.segments ?? []
  const after = setLineStartMs(before, charStart, charEnd, startMs)
  const apply = (segments: typeof before) => {
    const state = useProjectsStore.getState()
    const current = state.getActiveProject().source
    if (current)
      state.setActiveProjectAttribute({ source: { ...current, segments } })
  }

  useHistoryStore.getState().push({
    undo: () => apply(before),
    redo: () => apply(after),
  })
  apply(after)
}

// Exit Karaoke mode if the active project changes, starts importing, or loses
// its YouTube source.
useProjectsStore.subscribe((state) => {
  const karaoke = useKaraokeStore.getState()
  if (!karaoke.active) return
  if (state.activeId !== karaoke.projectId) {
    karaoke.exit()
    return
  }
  const project = state.projects.find((p) => p.id === state.activeId)
  if (!project || project.importJob || !canUseKaraoke(project.source)) {
    karaoke.exit()
  }
})
