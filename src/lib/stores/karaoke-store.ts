import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  canUseKaraoke,
  clampKaraokeZoom,
  clampSyncOffsetMs,
  compareMarkers,
  defaultMarkerStartMs,
  musicMarkers,
  setLineStartMs,
  stepKaraokeZoom,
} from '../karaoke'
import type { KaraokePlaybackRate } from '../karaoke'
import type { MusicMarker, ProjectSource } from '../transcribe/types'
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
  autoFollow: boolean
  videoVisible: boolean
  zoom: number
  timingEdit: boolean
  // the project left to edit its text, which reopens timing edit at the
  // cursor's line when karaoke is entered again
  resumeProjectId: string | null
  seekRequest: KaraokeSeekRequest | null
  playToggleSeq: number

  enter: (projectId: string) => void
  exit: () => void
  toggle: (projectId: string) => void
  setPlaybackState: (
    patch: Partial<{ playing: boolean; currentMs: number; durationMs: number }>,
  ) => void
  setPlaybackRate: (rate: KaraokePlaybackRate) => void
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
      autoFollow: true,
      videoVisible: true,
      zoom: 1,
      timingEdit: false,
      resumeProjectId: null,
      seekRequest: null,
      playToggleSeq: 0,

      enter: (projectId) =>
        set((state) => ({
          active: true,
          projectId,
          playing: false,
          currentMs: 0,
          durationMs: 0,
          autoFollow: true,
          timingEdit: state.resumeProjectId === projectId,
          seekRequest: null,
        })),

      exit: () =>
        set({
          active: false,
          projectId: null,
          playing: false,
          currentMs: 0,
          durationMs: 0,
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

// Changes the active project's source as one undoable edit. Undo and redo
// set only the changed fields, so later source changes survive them. A field
// set to undefined is removed.
function editSource(change: (source: ProjectSource) => Partial<ProjectSource>) {
  const source = useProjectsStore.getState().getActiveProject().source
  if (!source) return
  const after = change(source)
  const before = Object.fromEntries(
    Object.keys(after).map((key) => [key, source[key as keyof ProjectSource]]),
  ) as Partial<ProjectSource>
  const apply = (patch: Partial<ProjectSource>) => {
    const state = useProjectsStore.getState()
    const current = state.getActiveProject().source
    if (!current) return
    const source: ProjectSource = { ...current, ...patch }
    for (const key of Object.keys(patch) as Array<keyof ProjectSource>) {
      if (source[key] === undefined) delete source[key]
    }
    state.setActiveProjectAttribute({ source })
  }

  useHistoryStore.getState().push({
    undo: () => apply(before),
    redo: () => apply(after),
  })
  apply(after)
}

// Shifts every line's timing at once, to ms or by a change to the current
// shift
export function setSyncOffset(ms: number | ((currentMs: number) => number)) {
  editSource((source) => {
    const current = clampSyncOffsetMs(source.syncOffsetMs)
    const next = clampSyncOffsetMs(typeof ms === 'function' ? ms(current) : ms)
    return { syncOffsetMs: next === 0 ? undefined : next }
  })
}

// Sets when a karaoke line starts
export function retimeLine(
  charStart: number,
  charEnd: number,
  startMs: number,
) {
  editSource((source) => ({
    segments: setLineStartMs(
      source.segments ?? [],
      charStart,
      charEnd,
      startMs,
    ),
  }))
}

// Edits the music markers. The first edit keeps the markers found from the
// timing, so adding one doesn't drop the rest.
function editMarkers(
  change: (
    markers: Array<MusicMarker>,
    source: ProjectSource,
  ) => Array<MusicMarker>,
) {
  editSource((source) => ({
    markers: change(musicMarkers(source).slice(), source).sort(compareMarkers),
  }))
}

export function addMusicMarker(at: number) {
  editMarkers((markers, source) => [
    ...markers,
    { at, startMs: defaultMarkerStartMs(source.segments ?? [], at) },
  ])
}

export function removeMusicMarker(index: number) {
  editMarkers((markers) => markers.filter((_, i) => i !== index))
}

export function retimeMusicMarker(index: number, startMs: number) {
  editMarkers((markers) =>
    markers.map((marker, i) =>
      i === index
        ? { ...marker, startMs: Math.round(Math.max(0, startMs)) }
        : marker,
    ),
  )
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
