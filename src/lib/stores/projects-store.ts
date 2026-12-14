import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import {
  createPieceTable,
  extractStyleRuns,
  getText,
  PieceTable,
} from '../piece-table'
import { sameStyleRuns } from '../text-style'
import { useCursorStore } from './cursor-store'
import { useHistoryStore } from './history-store'
import { useTranslateStore } from './translate-store'
import { getAnalysis } from '../words'
import type { ChosenReadings } from '../words'
import { useLexiconStore } from '../hsk'
import { normalizeTags } from '../project-organization'
import type { ProjectData, SyncedProject } from '../sync/functions'
import { cancelTranscriptionJob } from '../transcribe/client'
import type { ProjectImportJob, ProjectSource } from '../transcribe/types'
import { newId } from '../utils'
import {
  defaultDocumentState,
  DocumentState,
  useDocumentStore,
} from './document-store'

const blankPieceTable = (text = ''): PieceTable => createPieceTable(text)

export const nextTimestamp = (prev: number) => Math.max(Date.now(), prev + 1)

export interface NewProjectInput {
  title?: string
  text?: string
  source?: ProjectSource
  importJob?: ProjectImportJob
  tags?: Array<string>
  archived?: boolean
}

export interface AddProjectOptions {
  activate?: boolean
}

export type ProjectPatch = Partial<
  Pick<Project, 'title' | 'pt' | 'source' | 'importJob' | 'tags' | 'archived'>
>

export interface Project {
  id: string
  title: string
  pt: PieceTable
  doc: DocumentState
  // readings chosen with AI (see readings.ts)
  readings?: ChosenReadings
  // readings picked on the dictionary card, which win over the others
  pickedReadings?: ChosenReadings
  // origin metadata for imported transcripts (YouTube / audio)
  source?: ProjectSource
  // active or failed background transcription job (cleared when done)
  importJob?: ProjectImportJob
  tags?: Array<string>
  archived?: boolean
  lastUpdated: number
}

interface MultiProjectState {
  projectCount: number
  projects: Project[]
  activeId: string
  // when each deleted project was deleted, so other devices delete it too
  deleted: Record<string, number>

  getActiveProject: () => Project
  setActiveProject: (id: string) => void
  setActiveProjectAttribute: <K extends keyof Project>(
    attrs: Pick<Project, K>,
  ) => void
  addProject: (
    initial?: NewProjectInput,
    options?: AddProjectOptions,
  ) => Project
  updateProject: (id: string, patch: ProjectPatch) => void
  setProjectTags: (id: string, tags: Array<string>) => void
  setProjectArchived: (id: string, archived: boolean) => void
  // copies a project's text and settings into a new project
  duplicateProject: (id: string) => Project | undefined
  // creates a new project from a historical version snapshot
  duplicateFromSnapshot: (title: string, data: ProjectData) => Project
  deleteProject: (id: string) => void
  // takes in projects changed on other devices, where they're newer
  // (or forced when resolving a sync conflict or restoring a version)
  applySynced: (
    synced: Array<SyncedProject>,
    options?: { forceIds?: ReadonlySet<string> },
  ) => void
  // gives a project a new id (projects were once numbered on each device, so
  // the same id could mean different projects on different devices)
  renameProject: (id: string, newId: string) => void
}

// shown while no project is active, e.g. before the first is made. Made on
// first use, as document-store imports this module, and kept so it's the
// same object each render
let noProject: Project | undefined
const getNoProject = () =>
  (noProject ??= {
    id: '',
    title: '',
    pt: blankPieceTable(),
    doc: defaultDocumentState(),
    lastUpdated: 0,
  })

const mostRecent = (projects: Project[]): Project | undefined =>
  projects.reduce<Project | undefined>(
    (latest, p) => (latest && latest.lastUpdated >= p.lastUpdated ? latest : p),
    undefined,
  )

// shows the active project's page settings, without counting as an edit
const loadDocument = (project: Project) =>
  useDocumentStore.setState({ ...defaultDocumentState(), ...project.doc })

export const useProjectsStore = create<MultiProjectState>()(
  persist(
    (set, get) => ({
      projectCount: 0,
      projects: [],
      activeId: '',
      deleted: {},

      getActiveProject: () => {
        const { projects, activeId } = get()
        return projects.find((p) => p.id === activeId) ?? getNoProject()
      },
      setActiveProject: (id) => {
        const project = get().projects.find((p) => p.id === id)
        if (!project) return
        const previousId = get().activeId || null
        if (previousId === project.id) return
        set({ activeId: project.id })
        // each project keeps its own undo/redo history
        useHistoryStore.getState().switchProject(previousId, project.id)
        useCursorStore.getState().reset()
        loadDocument(project)
      },
      setActiveProjectAttribute: (attr) => {
        const { projects, activeId } = get()
        if (!projects.some((p) => p.id === activeId)) return
        set({
          projects: projects.map((p) =>
            p.id === activeId
              ? { ...p, ...attr, lastUpdated: nextTimestamp(p.lastUpdated) }
              : p,
          ),
        })
      },
      addProject: (initial, options) => {
        const nextProjectCount = get().projectCount + 1
        const title = initial?.title?.trim() || `Untitled #${nextProjectCount}`
        const normalizedTags = initial?.tags ? normalizeTags(initial.tags) : []
        const newProject: Project = {
          id: newId(),
          title,
          pt: blankPieceTable(initial?.text ?? ''),
          doc: defaultDocumentState(),
          ...(initial?.source ? { source: initial.source } : {}),
          ...(initial?.importJob ? { importJob: initial.importJob } : {}),
          ...(normalizedTags.length > 0 ? { tags: normalizedTags } : {}),
          ...(initial?.archived ? { archived: true } : {}),
          lastUpdated: Date.now(),
        }
        set({
          projects: [...get().projects, newProject],
          projectCount: nextProjectCount,
        })
        if (options?.activate ?? true) {
          get().setActiveProject(newProject.id)
        }
        return newProject
      },
      updateProject: (id, patch) => {
        const { projects, activeId } = get()
        if (!projects.some((p) => p.id === id)) return
        set({
          projects: projects.map((p) => {
            if (p.id !== id) return p
            const next: Project = {
              ...p,
              ...patch,
              lastUpdated: nextTimestamp(p.lastUpdated),
            }
            if ('importJob' in patch && patch.importJob === undefined) {
              delete next.importJob
            }
            if ('source' in patch && patch.source === undefined) {
              delete next.source
            }
            if ('tags' in patch && patch.tags === undefined) {
              delete next.tags
            }
            if ('archived' in patch && patch.archived === undefined) {
              delete next.archived
            }
            return next
          }),
        })
        if (patch.pt !== undefined) {
          if (id === activeId) {
            useHistoryStore.getState().reset()
            useCursorStore.getState().reset()
          } else {
            useHistoryStore.getState().forgetProject(id)
          }
        }
      },
      setProjectTags: (id, tags) => {
        const normalized = normalizeTags(tags)
        get().updateProject(id, {
          tags: normalized.length > 0 ? normalized : undefined,
        })
      },
      setProjectArchived: (id, archived) => {
        get().updateProject(id, {
          archived: archived ? true : undefined,
        })
      },
      duplicateProject: (id) => {
        const project = get().projects.find((p) => p.id === id)
        if (!project) return
        const nextProjectCount = get().projectCount + 1
        const copy: Project = {
          id: newId(),
          title: `${project.title} (copy)`,
          pt: createPieceTable(
            getText(project.pt),
            extractStyleRuns(project.pt),
          ),
          doc: structuredClone(project.doc),
          readings: structuredClone(project.readings),
          pickedReadings: structuredClone(project.pickedReadings),
          ...(project.source
            ? { source: structuredClone(project.source) }
            : {}),
          ...(project.tags?.length ? { tags: [...project.tags] } : {}),
          lastUpdated: Date.now(),
        }
        set({
          projects: [...get().projects, copy],
          projectCount: nextProjectCount,
        })
        return copy
      },
      duplicateFromSnapshot: (title, data) => {
        const nextProjectCount = get().projectCount + 1
        const resolvedTitle =
          title.trim() || data.title.trim() || `Untitled #${nextProjectCount}`
        const normalizedTags = data.tags ? normalizeTags(data.tags) : []
        const copy: Project = {
          id: newId(),
          title: resolvedTitle,
          pt: createPieceTable(data.text, data.styles),
          doc: {
            ...defaultDocumentState(),
            ...(structuredClone(data.doc) as Partial<DocumentState>),
          },
          ...(data.readings
            ? {
                readings: structuredClone(data.readings) as ChosenReadings,
              }
            : {}),
          ...(data.pickedReadings
            ? {
                pickedReadings: structuredClone(
                  data.pickedReadings,
                ) as ChosenReadings,
              }
            : {}),
          ...(data.source ? { source: structuredClone(data.source) } : {}),
          ...(normalizedTags.length > 0 ? { tags: normalizedTags } : {}),
          lastUpdated: Date.now(),
        }
        set({
          projects: [...get().projects, copy],
          projectCount: nextProjectCount,
        })
        return copy
      },
      deleteProject: (id) => {
        const target = get().projects.find((p) => p.id === id)
        if (
          target?.importJob &&
          (target.importJob.status === 'queued' ||
            target.importJob.status === 'running')
        ) {
          void cancelTranscriptionJob(target.importJob.jobId).catch(() => {})
        }
        const projects = get().projects.filter((p) => p.id !== id)
        const deletedAt = nextTimestamp(target?.lastUpdated ?? 0)
        set({ projects, deleted: { ...get().deleted, [id]: deletedAt } })
        useHistoryStore.getState().forgetProject(id)
        useTranslateStore.getState().forgetProject(id)
        if (id !== get().activeId) return

        // the active project was deleted, switch to the most recently updated one
        const next = mostRecent(projects)
        useHistoryStore.getState().reset()
        set({ activeId: '' })
        if (next) get().setActiveProject(next.id)
      },
      applySynced: (synced, options) => {
        let projects = get().projects
        const deleted = { ...get().deleted }
        let activeChanged = false
        let activeDeleted = false
        let changed = false
        const forceIds = options?.forceIds
        // projects whose parked undo history was for the text replaced
        const replaced: string[] = []
        const removed: string[] = []

        for (const remote of synced) {
          const forced = Boolean(forceIds?.has(remote.id))
          const local = projects.find((p) => p.id === remote.id)
          if (remote.deleted) {
            // edited here after it was deleted elsewhere, so it's kept unless forced
            if (!local || (!forced && local.lastUpdated > remote.updatedAt)) {
              continue
            }
            projects = projects.filter((p) => p.id !== remote.id)
            deleted[remote.id] = remote.updatedAt
            removed.push(remote.id)
            changed = true
            if (remote.id === get().activeId) activeDeleted = true
            continue
          }
          if (!remote.data) continue
          if (
            !forced &&
            (deleted[remote.id] ?? -Infinity) >= remote.updatedAt
          ) {
            continue
          }
          if (!forced && local && local.lastUpdated > remote.updatedAt) continue

          const syncedTags = remote.data.tags
            ? normalizeTags(remote.data.tags)
            : []
          const nextDoc: DocumentState = {
            ...defaultDocumentState(),
            ...(remote.data.doc as Partial<DocumentState>),
          }
          let nextPt: PieceTable | undefined
          if (!forced && local && local.lastUpdated === remote.updatedAt) {
            const sameMetadata =
              local.title === remote.data.title &&
              Boolean(local.archived) === (remote.data.archived === true) &&
              JSON.stringify(local.tags ?? []) === JSON.stringify(syncedTags) &&
              JSON.stringify(local.source ?? null) ===
                JSON.stringify(remote.data.source ?? null) &&
              JSON.stringify(local.importJob ?? null) ===
                JSON.stringify(remote.data.importJob ?? null) &&
              JSON.stringify(local.readings ?? null) ===
                JSON.stringify(remote.data.readings ?? null) &&
              JSON.stringify(local.pickedReadings ?? null) ===
                JSON.stringify(remote.data.pickedReadings ?? null) &&
              JSON.stringify(local.doc) === JSON.stringify(nextDoc)
            if (sameMetadata && getText(local.pt) === remote.data.text) {
              const localRuns = extractStyleRuns(local.pt)
              if (sameStyleRuns(localRuns, remote.data.styles)) continue
              nextPt = createPieceTable(remote.data.text, remote.data.styles)
              if (sameStyleRuns(localRuns, extractStyleRuns(nextPt))) continue
            }
          }

          const project: Project = {
            id: remote.id,
            title: remote.data.title,
            pt:
              nextPt ?? createPieceTable(remote.data.text, remote.data.styles),
            doc: nextDoc,
            readings: remote.data.readings as ChosenReadings | undefined,
            pickedReadings: remote.data.pickedReadings as
              ChosenReadings | undefined,
            ...(remote.data.source ? { source: remote.data.source } : {}),
            ...(remote.data.importJob
              ? { importJob: remote.data.importJob }
              : {}),
            ...(syncedTags.length > 0 ? { tags: syncedTags } : {}),
            ...(remote.data.archived === true ? { archived: true } : {}),
            lastUpdated: remote.updatedAt,
          }
          delete deleted[remote.id]
          projects = local
            ? projects.map((p) => (p.id === remote.id ? project : p))
            : [...projects, project]
          if (remote.id === get().activeId) activeChanged = true
          else if (local) replaced.push(remote.id)
          changed = true
        }

        // only set when something came down: any change to the projects
        // schedules another sync, so setting every time would loop
        if (changed) set({ projects, deleted })
        for (const id of removed) {
          useHistoryStore.getState().forgetProject(id)
          useTranslateStore.getState().forgetProject(id)
        }
        for (const id of replaced) useHistoryStore.getState().forgetProject(id)

        if (activeDeleted) {
          useHistoryStore.getState().reset()
          set({ activeId: '' })
          const next = mostRecent(projects)
          if (next) get().setActiveProject(next.id)
        } else if (activeChanged) {
          // the undo history and cursor were for the text it replaced
          useHistoryStore.getState().reset()
          useCursorStore.getState().reset()
          loadDocument(get().getActiveProject())
        }
      },
      renameProject: (id, to) => {
        set({
          projects: get().projects.map((p) =>
            p.id === id ? { ...p, id: to } : p,
          ),
          activeId: get().activeId === id ? to : get().activeId,
        })
        useHistoryStore.getState().renameProject(id, to)
        useTranslateStore.getState().renameProject(id, to)
      },
    }),
    {
      name: 'multi-project-piece-table',
      // the piece tables are compacted to original text + style runs
      partialize: (state) => ({
        projectCount: state.projectCount,
        projects: state.projects.map((p) => ({
          ...p,
          pt: createPieceTable(getText(p.pt), extractStyleRuns(p.pt)),
        })),
        activeId: state.activeId,
        deleted: state.deleted,
      }),
      // an active project that's gone gives way to the most recent one
      merge: (persisted, current) => {
        const state = {
          ...current,
          ...(persisted as Partial<MultiProjectState>),
        }
        if (!state.projects.some((p) => p.id === state.activeId)) {
          state.activeId = mostRecent(state.projects)?.id ?? ''
        }
        return state
      },
      onRehydrateStorage: () => (state) => {
        const project = state?.getActiveProject()
        if (project?.id) loadDocument(project)
      },
    },
  ),
)

// Words and pinyin of the active project, for reading outside React
export const activeAnalysis = () => {
  const { pt, readings, pickedReadings } = useProjectsStore
    .getState()
    .getActiveProject()
  return getAnalysis(
    pt,
    useLexiconStore.getState().lexicon,
    readings,
    pickedReadings,
  )
}
