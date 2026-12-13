import { create } from 'zustand'
import { canUseKaraoke } from '../karaoke'
import type { KaraokePlaybackRate } from '../karaoke'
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
  toggleAutoFollow: () => void
  toggleVideoVisible: () => void
  requestSeek: (ms: number) => void
  requestPlayToggle: () => void
}

const clampMs = (ms: number) => (Number.isFinite(ms) ? Math.max(0, ms) : 0)

export const useKaraokeStore = create<KaraokeState>()((set, get) => ({
  active: false,
  projectId: null,
  playing: false,
  currentMs: 0,
  durationMs: 0,
  playbackRate: 1,
  loopSegmentIndex: null,
  autoFollow: true,
  videoVisible: true,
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

  toggleAutoFollow: () => set((state) => ({ autoFollow: !state.autoFollow })),

  toggleVideoVisible: () =>
    set((state) => ({ videoVisible: !state.videoVisible })),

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
}))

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
