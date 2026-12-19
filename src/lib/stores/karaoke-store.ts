import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  buildKaraokeBlocks,
  buildKaraokeTimingItems,
  canUseKaraoke,
  clampKaraokeZoom,
  clampSyncOffsetMs,
  compareMarkers,
  defaultMarkerStartMs,
  karaokeLineKey,
  musicMarkers,
  segmentSeekMs,
  setLineStartMs,
  stepKaraokeZoom,
} from '../karaoke'
import type { KaraokePlaybackRate, KaraokeTimingItem } from '../karaoke'
import { getText } from '../piece-table'
import type { MusicMarker, ProjectSource } from '../transcribe/types'
import { parseYouTubeVideoId } from '../transcribe/youtube'
import { caretWorldRect } from '../popover'
import { useCameraStore } from './camera-store'
import { currentLayout, useCursorStore } from './cursor-store'
import { useDocumentStore } from './document-store'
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
  // the video played to its end
  ended: boolean
  currentMs: number
  durationMs: number
  playbackRate: KaraokePlaybackRate
  autoFollow: boolean
  videoVisible: boolean
  zoom: number
  preview: boolean
  selectedKey: string | null
  seekRequest: KaraokeSeekRequest | null
  playToggleSeq: number
  // counts the times playback started, not counting it picking up again
  // after buffering
  playStartSeq: number

  enter: (projectId: string) => void
  exit: () => void
  toggle: (projectId: string) => void
  setPlaybackState: (
    patch: Partial<{
      playing: boolean
      ended: boolean
      currentMs: number
      durationMs: number
    }>,
  ) => void
  setPlaybackRate: (rate: KaraokePlaybackRate) => void
  setAutoFollow: (enabled: boolean) => void
  toggleAutoFollow: () => void
  toggleVideoVisible: () => void
  setPreview: (preview: boolean) => void
  togglePreview: () => void
  setSelectedKey: (key: string | null) => void
  setZoom: (zoom: number) => void
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  requestSeek: (ms: number) => void
  requestPlayToggle: () => void
  notePlayStart: () => void
}

// The editor's cursor and the selected karaoke line mark the same place, so
// switching between the two keeps you on the line you were working on
function activeLyricBlocks() {
  const { source, pt } = useProjectsStore.getState().getActiveProject()
  return buildKaraokeBlocks(getText(pt), source?.segments ?? [])
}

function lineKeyAtCursor() {
  const { index } = useCursorStore.getState()
  const blocks = activeLyricBlocks()
  const block = blocks.filter((b) => b.charStart <= index).at(-1) ?? blocks[0]
  return block ? karaokeLineKey(block.charStart) : null
}

function moveCursorToLine(key: string | null) {
  const block = activeLyricBlocks().find(
    (b) => karaokeLineKey(b.charStart) === key,
  )
  if (!block) return
  const cursor = useCursorStore.getState()
  const onLine =
    cursor.index >= block.charStart && cursor.index <= block.charEnd
  const pos = onLine
    ? cursor.getPosition()
    : { index: block.charStart, virtual: 0, affinity: 'downstream' as const }
  cursor.setCursor(pos, false)
  // once the editor is back
  setTimeout(() =>
    useCameraStore
      .getState()
      .centreOn(
        caretWorldRect(useDocumentStore.getState(), currentLayout(), pos),
      ),
  )
}

const clampMs = (ms: number) => (Number.isFinite(ms) ? Math.max(0, ms) : 0)

export const useKaraokeStore = create<KaraokeState>()(
  persist(
    (set, get) => ({
      active: false,
      projectId: null,
      playing: false,
      ended: false,
      currentMs: 0,
      durationMs: 0,
      playbackRate: 1,
      autoFollow: true,
      videoVisible: true,
      zoom: 1,
      preview: false,
      selectedKey: null,
      seekRequest: null,
      playToggleSeq: 0,
      playStartSeq: 0,

      enter: (projectId) =>
        set({
          active: true,
          projectId,
          playing: false,
          ended: false,
          currentMs: 0,
          durationMs: 0,
          autoFollow: true,
          preview: false,
          selectedKey: lineKeyAtCursor(),
          seekRequest: null,
        }),

      exit: () => {
        const { projectId, selectedKey } = get()
        set({
          active: false,
          projectId: null,
          playing: false,
          ended: false,
          currentMs: 0,
          durationMs: 0,
          preview: false,
          selectedKey: null,
          seekRequest: null,
        })
        if (projectId === useProjectsStore.getState().activeId) {
          moveCursorToLine(selectedKey)
        }
      },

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
          ended: patch.ended ?? state.ended,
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

      setPreview: (preview) => set({ preview }),

      togglePreview: () => set((state) => ({ preview: !state.preview })),

      setSelectedKey: (selectedKey) => set({ selectedKey }),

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
          ended: false,
          seekRequest: { ms: clamped, seq: nextSeq },
        })
      },

      requestPlayToggle: () =>
        set((state) => ({ playToggleSeq: state.playToggleSeq + 1 })),

      notePlayStart: () =>
        set((state) => ({ playStartSeq: state.playStartSeq + 1 })),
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
// set to undefined is removed. A project with no source starts from base.
function editSource(
  change: (source: ProjectSource) => Partial<ProjectSource>,
  base?: ProjectSource,
) {
  const source = useProjectsStore.getState().getActiveProject().source ?? base
  if (!source) return
  const after = change(source)
  const before = Object.fromEntries(
    Object.keys(after).map((key) => [key, source[key as keyof ProjectSource]]),
  ) as Partial<ProjectSource>
  const apply = (patch: Partial<ProjectSource>) => {
    const state = useProjectsStore.getState()
    const current = state.getActiveProject().source ?? base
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

// Links the active project to a YouTube video, or unlinks it with null.
// Timings stay either way, so a new link or a relink keeps them. Returns
// false for a link that isn't a YouTube video.
export function setYouTubeLink(url: string | null): boolean {
  const videoId = url === null ? null : parseYouTubeVideoId(url)
  if (url !== null && !videoId) return false
  editSource(
    () => ({
      kind: 'youtube',
      url: url?.trim() || undefined,
      videoId: videoId ?? undefined,
      title: undefined,
    }),
    { kind: 'youtube', language: 'zh', method: 'manual' },
  )
  return true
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

// Sets when a line or instrumental break starts
export function retimeItem(item: KaraokeTimingItem, startMs: number) {
  if (item.kind === 'line') {
    retimeLine(item.block.charStart, item.block.charEnd, startMs)
  } else {
    retimeMusicMarker(item.markerIndex, startMs)
  }
}

// Times the selected line or break (the first, if none) at the playback
// time and selects the next, so a song can be timed by tapping as each line
// starts
export function timeSelectedNow() {
  const { source, pt } = useProjectsStore.getState().getActiveProject()
  const segments = source?.segments ?? []
  const items = buildKaraokeTimingItems(
    buildKaraokeBlocks(getText(pt), segments),
    segments,
    musicMarkers(source),
  )
  const karaoke = useKaraokeStore.getState()
  const index = Math.max(
    0,
    items.findIndex((item) => item.key === karaoke.selectedKey),
  )
  const item = items[index]
  if (!item) return
  const syncOffsetMs = clampSyncOffsetMs(source?.syncOffsetMs)
  retimeItem(item, Math.max(0, karaoke.currentMs - syncOffsetMs))
  karaoke.setSelectedKey(items[index + 1]?.key ?? item.key)
}

// Nudges a line or marker's start time. Replays from the new start only when
// playback is currently running; when paused, leaves playback position alone.
export function nudgeTimingStart(
  startMs: number,
  deltaMs: number,
  syncOffsetMs: number,
  onSetStart: (ms: number) => void,
) {
  const nextMs = Math.max(0, startMs + deltaMs)
  onSetStart(nextMs)
  const karaoke = useKaraokeStore.getState()
  if (karaoke.playing) {
    karaoke.requestSeek(segmentSeekMs(nextMs, syncOffsetMs))
  }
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
