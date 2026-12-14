import { toast } from 'sonner'
import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { extractStyleRuns, getText } from '../piece-table'
import { providerIds } from '../translate/providers'
import { sync } from '../sync/functions'
import type { SyncedProject, SyncedSettings } from '../sync/functions'
import type { ProviderChoice } from '../translate/providers'
import type { VersionEventKind } from '../versions/core'
import { newId } from '../utils'
import { nextTimestamp, useProjectsStore } from './projects-store'
import { useTranslateStore } from './translate-store'
import { useUiStore } from './ui-store'

// Keeps a signed in user's projects and app settings the same on all their
// devices. Uses server-tracked revisions and preserves concurrent conflicts
// in cloud version history.

// after an edit, so typing doesn't sync every keystroke
const DEBOUNCE = 500
// other devices' changes arrive over a websocket (see src/lib/sync/room.ts),
// this picks them up instead while it's disconnected
const POLL_INTERVAL = 60_000
// keeps the websocket from being dropped as idle
const PING_INTERVAL = 30_000
// the longest wait before reconnecting, doubling up to it from a second
const MAX_RECONNECT_DELAY = 30_000

// this tab, so the server doesn't tell it about its own syncs. Made on first
// use, as the server imports this too and can't make random ids at load
let clientId: string | undefined
export const getSyncClientId = () => (clientId ??= newId())

type SyncStatus = 'idle' | 'syncing' | 'error'

interface SyncState {
  // the account this device last synced with
  userId: string | null
  // from the last sync, the server sends what changed since
  cursor: number
  // per project, the lastUpdated (or deletion time) the server has, so only
  // projects changed since are sent
  pushed: Record<string, number>
  // per project, the last known server revision for optimistic CAS
  revisions: Record<string, number>
  // per project, pending version event ('import' | 'reimport') for next sync
  pendingVersionEvents: Record<string, VersionEventKind>
  // the settings below last changed at, and what the server has
  settingsUpdatedAt: number
  settingsPushed: number
  status: SyncStatus
  lastSynced: number | null
  markVersionEvent: (projectId: string, kind: VersionEventKind) => void
  applyServerProject: (project: SyncedProject) => void
  // starts syncing for a signed in user, returns a function that stops
  start: (userId: string) => () => void
  syncNow: (full?: boolean) => Promise<void>
}

// App settings shared between devices (the rest are per device, like whether
// the panel is open)
const readSettings = () => ({
  dictionary: useUiStore.getState().dictionary,
  provider: useTranslateStore.getState().provider,
})

let applyingSettings = false
const applySettings = (data: Record<string, unknown>) => {
  applyingSettings = true
  if (typeof data.dictionary === 'boolean') {
    useUiStore.setState({ dictionary: data.dictionary })
  }
  const provider = data.provider as ProviderChoice
  if (provider === 'auto' || providerIds.includes(provider as never)) {
    useTranslateStore.setState({ provider })
  }
  applyingSettings = false
}

// projects were numbered on each device (1, 2, ...) before syncing, so the
// same id could be different projects on different devices
const LEGACY_ID = /^\d+$/

export const useSyncStore = create<SyncState>()(
  persist(
    (set, get) => {
      let running: Promise<void> | null = null
      let applyingRemote = false
      let again = false
      let againFull = false

      const changedProjects = (): Array<SyncedProject> => {
        const { projects, deleted } = useProjectsStore.getState()
        const { pushed, revisions, pendingVersionEvents } = get()
        const changed: Array<SyncedProject> = projects
          .filter((p) => pushed[p.id] !== p.lastUpdated)
          .map((p) => {
            const styles = extractStyleRuns(p.pt)
            const baseRevision = revisions[p.id]
            const versionEvent = pendingVersionEvents[p.id]
            return {
              id: p.id,
              updatedAt: p.lastUpdated,
              deleted: false,
              ...(baseRevision !== undefined ? { baseRevision } : {}),
              ...(versionEvent ? { versionEvent } : {}),
              data: {
                title: p.title,
                text: getText(p.pt),
                ...(styles.length > 0 ? { styles } : {}),
                doc: { ...p.doc },
                readings: p.readings,
                pickedReadings: p.pickedReadings,
                ...(p.source ? { source: p.source } : {}),
                ...(p.importJob ? { importJob: p.importJob } : {}),
                ...(p.tags?.length ? { tags: p.tags } : {}),
                ...(p.archived ? { archived: true } : {}),
              },
            }
          })
        for (const [id, at] of Object.entries(deleted)) {
          if (pushed[id] !== at) {
            const baseRevision = revisions[id]
            changed.push({
              id,
              updatedAt: at,
              deleted: true,
              ...(baseRevision !== undefined ? { baseRevision } : {}),
            })
          }
        }
        return changed
      }

      // takes in what changed on the server, from a sync or as another tab
      // announced it
      const applyRemote = (
        remoteProjects: Array<SyncedProject>,
        remoteSettings: SyncedSettings | null,
        forceIds?: ReadonlySet<string>,
      ) => {
        // A live server head at a strictly newer revision supersedes an
        // already-pushed local delete tombstone (e.g. another device's offline
        // edit resurrected a deleted project even if its clock was earlier).
        const { deleted: prevDeleted } = useProjectsStore.getState()
        const { pushed: prevPushed, revisions: prevRevisions } = get()
        let mutableForceIds: Set<string> | undefined
        for (const remote of remoteProjects) {
          if (
            !remote.deleted &&
            typeof remote.revision === 'number' &&
            prevDeleted[remote.id] !== undefined &&
            prevPushed[remote.id] === prevDeleted[remote.id] &&
            remote.revision > (prevRevisions[remote.id] ?? 0)
          ) {
            mutableForceIds ??= new Set(forceIds)
            mutableForceIds.add(remote.id)
          }
        }
        const effectiveForceIds: ReadonlySet<string> | undefined =
          mutableForceIds ?? forceIds

        // taking them in isn't an edit to send back
        applyingRemote = true
        try {
          useProjectsStore
            .getState()
            .applySynced(
              remoteProjects,
              effectiveForceIds ? { forceIds: effectiveForceIds } : undefined,
            )
        } finally {
          applyingRemote = false
        }
        // projects taken from the server don't need sending back. Only advance
        // our base revision when this client actually accepted the remote head
        // (or the remote row is the server's confirmation of our own push);
        // otherwise an unpushed local edit must keep its prior baseRevision so
        // the next sync detects the conflict instead of silently overwriting.
        const pushed = { ...get().pushed }
        const revisions = { ...get().revisions }
        const { projects: local, deleted } = useProjectsStore.getState()
        for (const remote of remoteProjects) {
          const project = local.find((p) => p.id === remote.id)
          const accepted =
            Boolean(effectiveForceIds?.has(remote.id)) ||
            (project !== undefined &&
              project.lastUpdated === remote.updatedAt) ||
            (project === undefined && deleted[remote.id] === remote.updatedAt)
          const ownAcceptedPush = pushed[remote.id] === remote.updatedAt
          if (
            typeof remote.revision === 'number' &&
            (accepted || ownAcceptedPush)
          ) {
            revisions[remote.id] = Math.max(
              revisions[remote.id] ?? 0,
              remote.revision,
            )
          }
          if (project && project.lastUpdated === remote.updatedAt) {
            pushed[remote.id] = remote.updatedAt
          } else if (!project && deleted[remote.id] === remote.updatedAt) {
            pushed[remote.id] = remote.updatedAt
          }
        }
        set({ pushed, revisions })

        if (
          remoteSettings &&
          remoteSettings.updatedAt > get().settingsUpdatedAt
        ) {
          applySettings(remoteSettings.data)
          set({
            settingsUpdatedAt: remoteSettings.updatedAt,
            settingsPushed: remoteSettings.updatedAt,
          })
        }
      }

      const runOnce = async (full: boolean) => {
        const projects = changedProjects()
        const sentUpdatedAt = new Map(projects.map((p) => [p.id, p.updatedAt]))
        const { settingsUpdatedAt, settingsPushed, cursor } = get()
        const settings =
          settingsUpdatedAt !== settingsPushed
            ? { updatedAt: settingsUpdatedAt, data: readSettings() }
            : undefined

        const res = await sync({
          data: {
            since: full ? 0 : cursor,
            projects,
            settings,
            client: getSyncClientId(),
          },
        })
        if (!res.ok) throw new Error(res.error)

        const conflicts = res.conflicts ?? []
        const conflictIds = new Set(conflicts.map((c) => c.projectId))
        const { projects: currentLocal, deleted: currentDeleted } =
          useProjectsStore.getState()

        // Only force a server head over a conflicted project when no new local
        // edits occurred while the sync request was in flight. If the user
        // kept typing, preserve their newer local state and re-sync it next.
        const safeForceIds = new Set<string>()
        const deferredConflictIds = new Set<string>()
        for (const conflict of conflicts) {
          const localProject = currentLocal.find(
            (p) => p.id === conflict.projectId,
          )
          const currentTimestamp = localProject
            ? localProject.lastUpdated
            : currentDeleted[conflict.projectId]
          const expected = sentUpdatedAt.get(conflict.projectId)
          if (expected === undefined || currentTimestamp === expected) {
            safeForceIds.add(conflict.projectId)
          } else {
            deferredConflictIds.add(conflict.projectId)
            again = true
          }
        }

        // what was sent is on the server now (or the server had newer)
        const pushed = { ...get().pushed }
        const pendingVersionEvents = { ...get().pendingVersionEvents }
        for (const p of projects) {
          if (!conflictIds.has(p.id)) {
            pushed[p.id] = p.updatedAt
            if (
              p.versionEvent &&
              pendingVersionEvents[p.id] === p.versionEvent
            ) {
              delete pendingVersionEvents[p.id]
            }
          }
        }
        set({
          pushed,
          pendingVersionEvents,
          settingsPushed: settings?.updatedAt ?? get().settingsPushed,
        })
        const remoteProjects =
          deferredConflictIds.size > 0
            ? res.projects.filter((p) => !deferredConflictIds.has(p.id))
            : res.projects
        applyRemote(
          remoteProjects,
          res.settings,
          safeForceIds.size > 0 ? safeForceIds : undefined,
        )
        set({ cursor: Math.max(get().cursor, res.cursor) })

        const resolvedConflicts = conflicts.filter((c) =>
          safeForceIds.has(c.projectId),
        )
        if (resolvedConflicts.length > 0) {
          const activeId = useProjectsStore.getState().activeId
          const hasActiveEditConflict = resolvedConflicts.some(
            (c) => c.projectId === activeId && c.reason !== 'delete',
          )
          const allDeleteConflicts = resolvedConflicts.every(
            (c) => c.reason === 'delete',
          )
          toast.warning(
            allDeleteConflicts
              ? 'This project was updated on another device, so the delete was cancelled.'
              : resolvedConflicts.length === 1
                ? 'A newer version was saved elsewhere. Your conflicting edit was preserved in Version History.'
                : `${resolvedConflicts.length} conflicting edits were preserved in Version History.`,
            hasActiveEditConflict
              ? {
                  action: {
                    label: 'View history',
                    onClick: () =>
                      useUiStore.getState().setVersionHistoryOpen(true),
                  },
                }
              : undefined,
          )
        }
      }

      return {
        userId: null,
        cursor: 0,
        pushed: {},
        revisions: {},
        pendingVersionEvents: {},
        settingsUpdatedAt: 0,
        settingsPushed: 0,
        status: 'idle',
        lastSynced: null,
        markVersionEvent: (projectId, kind) => {
          set({
            pendingVersionEvents: {
              ...get().pendingVersionEvents,
              [projectId]: kind,
            },
          })
        },
        applyServerProject: (project) => {
          applyRemote([project], null, new Set([project.id]))
          if (get().pendingVersionEvents[project.id]) {
            const pendingVersionEvents = { ...get().pendingVersionEvents }
            delete pendingVersionEvents[project.id]
            set({ pendingVersionEvents })
          }
        },
        syncNow: async (full = false) => {
          if (!get().userId) return
          if (running) {
            again = true
            if (full) againFull = true
            return running
          }
          set({ status: 'syncing' })
          let nextFull = full
          running = (async () => {
            try {
              do {
                const runFull = nextFull
                again = false
                againFull = false
                await runOnce(runFull)
                nextFull = againFull
              } while (again)
              set({ status: 'idle', lastSynced: Date.now() })
            } catch (err) {
              console.error('Sync failed', err)
              set({ status: 'error' })
            } finally {
              running = null
            }
          })()
          return running
        },
        start: (userId) => {
          if (get().userId !== userId) {
            // a new account for this device: everything here is merged into
            // the account's projects, and all of theirs come down
            for (const p of useProjectsStore.getState().projects) {
              if (LEGACY_ID.test(p.id)) {
                useProjectsStore.getState().renameProject(p.id, newId())
              }
            }
            set({
              userId,
              cursor: 0,
              pushed: {},
              revisions: {},
              pendingVersionEvents: {},
              // this device's settings are sent as the oldest, so the
              // account's win if it has any
              settingsUpdatedAt: 0,
              settingsPushed: -1,
            })
          }

          let timer: ReturnType<typeof setTimeout> | undefined
          const later = () => {
            clearTimeout(timer)
            timer = setTimeout(() => get().syncNow(), DEBOUNCE)
          }

          const unsubscribeProjects = useProjectsStore.subscribe(
            (state, prev) => {
              if (applyingRemote) return
              if (
                state.projects !== prev.projects ||
                state.deleted !== prev.deleted
              ) {
                later()
              }
            },
          )
          const settingsChanged = () => {
            if (applyingSettings) return
            set({ settingsUpdatedAt: nextTimestamp(get().settingsUpdatedAt) })
            later()
          }
          const unsubscribeUi = useUiStore.subscribe((state, prev) => {
            if (state.dictionary !== prev.dictionary) settingsChanged()
          })
          const unsubscribeTranslate = useTranslateStore.subscribe(
            (state, prev) => {
              if (state.provider !== prev.provider) settingsChanged()
            },
          )

          // told by the server when another tab or device changed something
          let socket: WebSocket | null = null
          let connected = false
          let reconnects = 0
          let reconnectTimer: ReturnType<typeof setTimeout> | undefined
          let stopped = false
          const connect = () => {
            clearTimeout(reconnectTimer)
            if (stopped || socket) return
            const protocol = location.protocol === 'https:' ? 'wss' : 'ws'
            const ws = new WebSocket(
              `${protocol}://${location.host}/api/sync/socket?client=${getSyncClientId()}`,
            )
            socket = ws
            ws.onopen = () => {
              reconnects = 0
              // changes made while it was disconnected weren't announced
              if (connected) get().syncNow()
              connected = true
            }
            ws.onmessage = (e) => {
              // what changed comes with the message, unless it was too big
              // to send
              if (e.data === 'pong') return
              if (e.data === 'changed') return get().syncNow()
              try {
                const change = JSON.parse(e.data as string) as {
                  projects: Array<SyncedProject>
                  settings: SyncedSettings | null
                }
                applyRemote(change.projects, change.settings)
                set({ lastSynced: Date.now() })
              } catch {
                get().syncNow()
              }
            }
            ws.onclose = () => {
              socket = null
              if (stopped) return
              const delay = Math.min(
                1000 * 2 ** reconnects++,
                MAX_RECONNECT_DELAY,
              )
              reconnectTimer = setTimeout(connect, delay)
            }
          }
          const isOpen = () => socket?.readyState === WebSocket.OPEN
          const ping = setInterval(() => {
            if (isOpen()) socket?.send('ping')
          }, PING_INTERVAL)

          const onVisible = () => {
            if (document.visibilityState !== 'visible') return
            // a phone may have dropped the socket while the app was hidden
            connect()
            get().syncNow()
          }
          document.addEventListener('visibilitychange', onVisible)
          const poll = setInterval(() => {
            if (document.visibilityState === 'visible' && !isOpen()) {
              get().syncNow()
            }
          }, POLL_INTERVAL)

          connect()
          get().syncNow()

          return () => {
            stopped = true
            clearTimeout(reconnectTimer)
            socket?.close()
            clearInterval(ping)
            clearTimeout(timer)
            clearInterval(poll)
            document.removeEventListener('visibilitychange', onVisible)
            unsubscribeProjects()
            unsubscribeUi()
            unsubscribeTranslate()
          }
        },
      }
    },
    {
      name: 'sync-state',
      version: 1,
      migrate: (persisted, version) => {
        const state = (persisted ?? {}) as Record<string, unknown>
        if (version < 1) {
          // Force one full backfill sync on devices upgrading from older
          // bundles whose applySynced did not copy tags, archived, or source.
          return { ...state, cursor: 0 }
        }
        return state
      },
      partialize: (state) => ({
        userId: state.userId,
        cursor: state.cursor,
        pushed: state.pushed,
        revisions: state.revisions,
        pendingVersionEvents: state.pendingVersionEvents,
        settingsUpdatedAt: state.settingsUpdatedAt,
        settingsPushed: state.settingsPushed,
        lastSynced: state.lastSynced,
      }),
    },
  ),
)
