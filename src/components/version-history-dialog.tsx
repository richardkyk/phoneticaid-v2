import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from '@tanstack/react-router'
import {
  AlertCircleIcon,
  BookmarkPlusIcon,
  CheckIcon,
  CloudIcon,
  CopyIcon,
  HistoryIcon,
  Loader2Icon,
  PencilIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  XIcon,
} from 'lucide-react'
import { toast } from 'sonner'
import { authClient } from '@/lib/auth-client'
import { getText } from '@/lib/piece-table'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { getSyncClientId, useSyncStore } from '@/lib/stores/sync-store'
import { useUiStore } from '@/lib/stores/ui-store'
import type { ProjectData } from '@/lib/sync/functions'
import { cn } from '@/lib/utils'
import { isKeyVersion, MAX_VERSION_LABEL_LENGTH } from '@/lib/versions/core'
import type {
  ProjectVersionDetail,
  ProjectVersionSummary,
  VersionKind,
} from '@/lib/versions/core'
import { computeLineDiff, summarizeLineDiff } from '@/lib/versions/diff'
import {
  getProjectVersion,
  listProjectVersions,
  renameProjectVersion,
  restoreProjectVersion,
  saveProjectVersion,
} from '@/lib/versions/functions'
import { Button } from './ui/button'

type HistoryFilter = 'all' | 'key'
type PreviewMode = 'text' | 'changes'

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function formatTimestamp(ms: number): string {
  return dateFormatter.format(new Date(ms))
}

function versionKindMeta(kind: VersionKind): {
  label: string
  className: string
} {
  switch (kind) {
    case 'manual':
      return {
        label: 'Named',
        className: 'bg-[var(--brand)]/12 text-[var(--brand)]',
      }
    case 'import':
      return {
        label: 'Imported',
        className: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
      }
    case 'reimport':
      return {
        label: 'Re-imported',
        className: 'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300',
      }
    case 'restore':
      return {
        label: 'Restored',
        className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
      }
    case 'conflict':
      return {
        label: 'Conflict',
        className: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
      }
    case 'auto':
      return {
        label: 'Auto',
        className: 'bg-muted text-muted-foreground',
      }
  }
}

export function VersionHistoryDialog() {
  const titleId = useId()
  const open = useUiStore((s) => s.versionHistoryOpen)
  const setOpen = useUiStore((s) => s.setVersionHistoryOpen)
  const activeProject = useProjectsStore((s) =>
    s.projects.find((p) => p.id === s.activeId),
  )
  const { data: session, isPending: sessionPending } = authClient.useSession()
  const navigate = useNavigate()

  const [versions, setVersions] = useState<Array<ProjectVersionSummary>>([])
  const [currentRevision, setCurrentRevision] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedDetail, setSelectedDetail] =
    useState<ProjectVersionDetail<ProjectData> | null>(null)
  const [filter, setFilter] = useState<HistoryFilter>('all')
  const [previewMode, setPreviewMode] = useState<PreviewMode>('text')
  const [loadingList, setLoadingList] = useState(false)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [saveFormOpen, setSaveFormOpen] = useState(false)
  const [saveLabel, setSaveLabel] = useState('')
  const [savingVersion, setSavingVersion] = useState(false)

  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameLabel, setRenameLabel] = useState('')
  const [renamingBusy, setRenamingBusy] = useState(false)

  const [confirmRestoreOpen, setConfirmRestoreOpen] = useState(false)
  const [restoring, setRestoring] = useState(false)

  const listRequestRef = useRef(0)
  const detailRequestRef = useRef(0)
  const dialogRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const saveInputRef = useRef<HTMLInputElement>(null)

  const projectId = activeProject?.id ?? ''
  const currentProjectText = activeProject ? getText(activeProject.pt) : ''

  const loadHistory = useCallback(
    async (options?: { selectId?: string; syncFirst?: boolean }) => {
      if (!projectId) return
      const requestId = ++listRequestRef.current
      setLoadingList(true)
      setError(null)
      try {
        if (options?.syncFirst ?? true) {
          await useSyncStore.getState().syncNow()
        }
        if (listRequestRef.current !== requestId) return
        const res = await listProjectVersions({ data: { projectId } })
        if (listRequestRef.current !== requestId) return
        if (!res.ok) {
          if (res.error === 'not-found') {
            setVersions([])
            setCurrentRevision(0)
            setSelectedId(null)
            setSelectedDetail(null)
            return
          }
          setError('Sign in to view cloud version history.')
          return
        }
        setVersions(res.versions)
        setCurrentRevision(res.currentRevision)
        setSelectedId((prev) => {
          if (
            options?.selectId &&
            res.versions.some((v) => v.id === options.selectId)
          ) {
            return options.selectId
          }
          if (prev && res.versions.some((v) => v.id === prev)) {
            return prev
          }
          return res.versions[0]?.id ?? null
        })
      } catch (err) {
        if (listRequestRef.current !== requestId) return
        setError(
          err instanceof Error
            ? err.message
            : 'Could not load version history.',
        )
      } finally {
        if (listRequestRef.current === requestId) {
          setLoadingList(false)
        }
      }
    },
    [projectId],
  )

  useEffect(() => {
    if (!open) {
      listRequestRef.current++
      detailRequestRef.current++
      setSaveFormOpen(false)
      setSaveLabel('')
      setRenamingId(null)
      setConfirmRestoreOpen(false)
      setError(null)
      return
    }
    if (!session || !projectId) return
    void loadHistory({ syncFirst: true })
  }, [open, session, projectId, loadHistory])

  useEffect(() => {
    if (!open) return
    returnFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    dialogRef.current?.focus()
    return () => {
      const prev = returnFocusRef.current
      returnFocusRef.current = null
      if (prev && prev.isConnected) {
        prev.focus()
      }
    }
  }, [open])

  useEffect(() => {
    if (saveFormOpen) {
      requestAnimationFrame(() => saveInputRef.current?.focus())
    }
  }, [saveFormOpen])

  const filteredVersions = useMemo(
    () =>
      filter === 'key' ? versions.filter((v) => isKeyVersion(v)) : versions,
    [versions, filter],
  )

  useEffect(() => {
    if (filteredVersions.length === 0) {
      setSelectedId(null)
      setSelectedDetail(null)
      return
    }
    if (!selectedId || !filteredVersions.some((v) => v.id === selectedId)) {
      setSelectedId(filteredVersions[0].id)
    }
  }, [filteredVersions, selectedId])

  useEffect(() => {
    if (!open || !session || !projectId || !selectedId) {
      setSelectedDetail(null)
      return
    }
    setConfirmRestoreOpen(false)
    const requestId = ++detailRequestRef.current
    setLoadingDetail(true)
    void getProjectVersion({ data: { projectId, versionId: selectedId } })
      .then((res) => {
        if (detailRequestRef.current !== requestId) return
        if (res.ok) {
          setSelectedDetail(res.version)
        } else {
          setSelectedDetail(null)
        }
      })
      .catch(() => {
        if (detailRequestRef.current !== requestId) return
        setSelectedDetail(null)
      })
      .finally(() => {
        if (detailRequestRef.current === requestId) {
          setLoadingDetail(false)
        }
      })
  }, [open, session, projectId, selectedId])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') {
        const dialog = dialogRef.current
        if (!dialog) return
        const focusables = Array.from(
          dialog.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), [href], select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        )
        if (focusables.length === 0) {
          e.preventDefault()
          dialog.focus()
          return
        }
        const first = focusables[0]
        const last = focusables[focusables.length - 1]
        const active = document.activeElement
        if (e.shiftKey) {
          if (
            active === first ||
            active === dialog ||
            !dialog.contains(active)
          ) {
            e.preventDefault()
            last.focus()
          }
        } else if (active === last || !dialog.contains(active)) {
          e.preventDefault()
          first.focus()
        }
        return
      }
      if (e.key !== 'Escape') return
      if (renamingId) {
        setRenamingId(null)
        return
      }
      if (confirmRestoreOpen) {
        setConfirmRestoreOpen(false)
        return
      }
      if (saveFormOpen) {
        setSaveFormOpen(false)
        return
      }
      if (!restoring && !savingVersion) {
        setOpen(false)
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [
    open,
    renamingId,
    confirmRestoreOpen,
    saveFormOpen,
    restoring,
    savingVersion,
    setOpen,
  ])

  const currentVersionId = useMemo(
    () =>
      versions.find(
        (v) => v.kind !== 'conflict' && v.revision === currentRevision,
      )?.id ?? null,
    [versions, currentRevision],
  )

  const diffOps = useMemo(() => {
    if (!selectedDetail || previewMode !== 'changes') return []
    return computeLineDiff(selectedDetail.data.text, currentProjectText)
  }, [selectedDetail, previewMode, currentProjectText])

  const diffSummary = useMemo(() => summarizeLineDiff(diffOps), [diffOps])

  if (!open || typeof document === 'undefined') return null

  const busy = restoring || savingVersion

  const handleClose = () => {
    if (busy) return
    setOpen(false)
  }

  const handleSaveVersion = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!projectId || savingVersion) return
    setSavingVersion(true)
    setError(null)
    try {
      await useSyncStore.getState().syncNow()
      const res = await saveProjectVersion({
        data: {
          projectId,
          label: saveLabel.trim() || null,
        },
      })
      if (!res.ok) {
        toast.error(
          res.error === 'not-found'
            ? 'Project must finish syncing before saving a version.'
            : 'Sign in to save a version.',
        )
        return
      }
      setSaveFormOpen(false)
      setSaveLabel('')
      toast.success(
        res.version.label
          ? `Saved version "${res.version.label}"`
          : 'Version saved',
      )
      await loadHistory({ selectId: res.version.id, syncFirst: false })
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Could not save version.',
      )
    } finally {
      setSavingVersion(false)
    }
  }

  const handleRenameSubmit = async (versionId: string) => {
    if (!projectId || renamingBusy) return
    setRenamingBusy(true)
    try {
      const res = await renameProjectVersion({
        data: {
          projectId,
          versionId,
          label: renameLabel.trim() || null,
        },
      })
      if (!res.ok) {
        toast.error('Could not rename version.')
        return
      }
      setVersions((prev) =>
        prev.map((v) => (v.id === versionId ? res.version : v)),
      )
      setSelectedDetail((prev) =>
        prev && prev.id === versionId ? { ...prev, ...res.version } : prev,
      )
      setRenamingId(null)
      toast.success(
        res.version.label
          ? `Renamed to "${res.version.label}"`
          : 'Cleared version name',
      )
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Could not rename version.',
      )
    } finally {
      setRenamingBusy(false)
    }
  }

  const handleRestore = async () => {
    if (!projectId || !selectedDetail || restoring) return
    setRestoring(true)
    // Keep focus inside the dialog when the clicked Confirm button becomes disabled
    dialogRef.current?.focus()
    try {
      await useSyncStore.getState().syncNow()
      if (useSyncStore.getState().status === 'error') {
        toast.error(
          'Could not sync your latest edits before restoring. Check your connection and try again.',
        )
        return
      }
      const beforeUpdatedAt = useProjectsStore
        .getState()
        .projects.find((p) => p.id === projectId)?.lastUpdated
      const res = await restoreProjectVersion({
        data: {
          projectId,
          versionId: selectedDetail.id,
          client: getSyncClientId(),
        },
      })
      if (!res.ok) {
        toast.error(
          res.error === 'conflict'
            ? 'The project was updated elsewhere. Refreshing history.'
            : 'Could not restore this version.',
        )
        if (res.error === 'conflict') {
          await loadHistory({ syncFirst: true })
        }
        return
      }
      const afterUpdatedAt = useProjectsStore
        .getState()
        .projects.find((p) => p.id === projectId)?.lastUpdated
      if (afterUpdatedAt === beforeUpdatedAt) {
        useSyncStore.getState().applyServerProject(res.project)
      } else {
        void useSyncStore.getState().syncNow()
      }
      setConfirmRestoreOpen(false)
      toast.success('Restored version')
      await loadHistory({ selectId: res.version.id, syncFirst: false })
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Could not restore version.',
      )
    } finally {
      setRestoring(false)
    }
  }

  const handleMakeCopy = () => {
    if (!selectedDetail || !activeProject) return
    const baseTitle = selectedDetail.data.title.trim() || activeProject.title
    const suffix = selectedDetail.label
      ? selectedDetail.label
      : `Rev #${selectedDetail.revision}`
    const copy = useProjectsStore
      .getState()
      .duplicateFromSnapshot(`${baseTitle} (${suffix})`, selectedDetail.data)
    setOpen(false)
    toast.success(`Created copy "${copy.title}"`)
    void navigate({
      to: '/projects/$projectId',
      params: { projectId: copy.id },
    })
  }

  const isSelectedCurrent =
    Boolean(selectedDetail) && selectedDetail?.id === currentVersionId

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 backdrop-blur-[1px] sm:p-5"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose()
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex h-[min(82dvh,680px)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-lg outline-none"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <HistoryIcon className="size-4 shrink-0 text-[var(--brand)]" />
            <div className="min-w-0">
              <h2 id={titleId} className="truncate text-sm font-semibold">
                Version history
              </h2>
              {activeProject && (
                <p className="truncate text-xs text-muted-foreground">
                  {activeProject.title}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {session && activeProject && (
              <>
                <div
                  role="tablist"
                  aria-label="Filter versions"
                  className="flex items-center rounded-md border bg-muted/40 p-0.5 text-xs"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'all'}
                    onClick={() => setFilter('all')}
                    className={cn(
                      'rounded px-2 py-1 transition-colors',
                      filter === 'all'
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    All
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={filter === 'key'}
                    onClick={() => setFilter('key')}
                    className={cn(
                      'rounded px-2 py-1 transition-colors',
                      filter === 'key'
                        ? 'bg-background font-medium text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    Key events
                  </button>
                </div>

                <Button
                  type="button"
                  variant={saveFormOpen ? 'secondary' : 'outline'}
                  size="sm"
                  disabled={savingVersion || restoring}
                  onClick={() => setSaveFormOpen((prev) => !prev)}
                >
                  <BookmarkPlusIcon className="size-3.5" />
                  Save version
                </Button>

                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  title="Refresh"
                  aria-label="Refresh"
                  disabled={loadingList || busy}
                  onClick={() => void loadHistory({ syncFirst: true })}
                >
                  <RefreshCwIcon
                    className={cn('size-4', loadingList && 'animate-spin')}
                  />
                </Button>
              </>
            )}

            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              title="Close"
              aria-label="Close"
              disabled={busy}
              onClick={handleClose}
            >
              <XIcon className="size-4" />
            </Button>
          </div>
        </div>

        {session && saveFormOpen && (
          <form
            onSubmit={handleSaveVersion}
            className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-5 py-2.5"
          >
            <input
              ref={saveInputRef}
              type="text"
              value={saveLabel}
              maxLength={MAX_VERSION_LABEL_LENGTH}
              disabled={savingVersion}
              onChange={(e) => setSaveLabel(e.target.value)}
              placeholder="Name this version (optional)"
              aria-label="Version name"
              className="h-8 min-w-[200px] flex-1 rounded-md border border-input bg-background px-2.5 text-xs outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30"
            />
            <Button type="submit" size="sm" disabled={savingVersion}>
              {savingVersion && (
                <Loader2Icon className="size-3.5 animate-spin" />
              )}
              Save
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={savingVersion}
              onClick={() => {
                setSaveFormOpen(false)
                setSaveLabel('')
              }}
            >
              Cancel
            </Button>
          </form>
        )}

        {sessionPending ? (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
            <Loader2Icon className="mr-2 size-4 animate-spin" />
            Checking account...
          </div>
        ) : !session ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <div className="flex size-11 items-center justify-center rounded-full bg-muted text-[var(--brand)]">
              <CloudIcon className="size-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-foreground">
                Sign in for cloud version history
              </h3>
              <p className="max-w-sm text-xs text-muted-foreground">
                Cloud version history automatically saves snapshots and lets you
                compare, restore, or branch copies across devices.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              onClick={() =>
                void authClient.signIn.social({
                  provider: 'google',
                  callbackURL: window.location.pathname,
                })
              }
            >
              Sign in with Google
            </Button>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 grid-cols-1 divide-y md:grid-cols-[300px_1fr] md:divide-x md:divide-y-0">
            <div className="flex min-h-0 flex-col overflow-hidden">
              {error && (
                <div
                  role="alert"
                  className="m-3 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                  <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              {loadingList && versions.length === 0 ? (
                <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
                  <Loader2Icon className="mr-2 size-4 animate-spin" />
                  Loading versions...
                </div>
              ) : filteredVersions.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-6 text-center">
                  <p className="text-xs font-medium text-foreground">
                    {filter === 'key'
                      ? 'No key versions yet'
                      : 'No cloud versions yet'}
                  </p>
                  <p className="max-w-[220px] text-xs text-muted-foreground">
                    {filter === 'key'
                      ? 'Named snapshots, imports, restores, and conflicts appear here.'
                      : 'Save a named version or edit this project to create its first checkpoint.'}
                  </p>
                </div>
              ) : (
                <ul
                  aria-label="Version timeline"
                  className="min-h-0 flex-1 divide-y overflow-y-auto"
                >
                  {filteredVersions.map((v) => {
                    const selected = v.id === selectedId
                    const isCurrent = v.id === currentVersionId
                    const kindMeta = versionKindMeta(v.kind)
                    const isRenaming = renamingId === v.id
                    return (
                      <li key={v.id}>
                        <div
                          className={cn(
                            'group relative px-3.5 py-2.5 transition-colors',
                            selected ? 'bg-accent/70' : 'hover:bg-accent/35',
                          )}
                        >
                          {isRenaming ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault()
                                void handleRenameSubmit(v.id)
                              }}
                              className="flex items-center gap-1.5"
                            >
                              <input
                                type="text"
                                autoFocus
                                value={renameLabel}
                                maxLength={MAX_VERSION_LABEL_LENGTH}
                                disabled={renamingBusy}
                                onChange={(e) => setRenameLabel(e.target.value)}
                                placeholder="Version name"
                                aria-label="Rename version input"
                                className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs outline-none focus-visible:border-ring"
                              />
                              <Button
                                type="submit"
                                size="icon-sm"
                                variant="secondary"
                                aria-label="Save version name"
                                disabled={renamingBusy}
                              >
                                <CheckIcon className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="icon-sm"
                                variant="ghost"
                                aria-label="Cancel rename"
                                disabled={renamingBusy}
                                onClick={() => setRenamingId(null)}
                              >
                                <XIcon className="size-3.5" />
                              </Button>
                            </form>
                          ) : (
                            <div className="flex items-start gap-1.5">
                              <button
                                type="button"
                                onClick={() => setSelectedId(v.id)}
                                aria-current={selected ? 'true' : undefined}
                                className="min-w-0 flex-1 text-left"
                              >
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-xs font-medium text-foreground">
                                    {v.label || formatTimestamp(v.createdAt)}
                                  </span>
                                  {isCurrent && (
                                    <span className="rounded bg-[var(--brand)] px-1.5 py-0.5 text-[10px] font-medium text-white">
                                      Current
                                    </span>
                                  )}
                                  <span
                                    className={cn(
                                      'rounded px-1.5 py-0.5 text-[10px] font-medium',
                                      kindMeta.className,
                                    )}
                                  >
                                    {kindMeta.label}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                                  {v.label && (
                                    <span>{formatTimestamp(v.createdAt)}</span>
                                  )}
                                  {v.authorName && <span>{v.authorName}</span>}
                                  <span>{v.charCount} chars</span>
                                </div>
                                {v.textPreview && (
                                  <p className="mt-1 line-clamp-2 text-[11px] text-muted-foreground">
                                    {v.textPreview}
                                  </p>
                                )}
                              </button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                title="Rename version"
                                aria-label="Rename version"
                                className="size-6 shrink-0 opacity-70 hover:opacity-100"
                                onClick={() => {
                                  setRenamingId(v.id)
                                  setRenameLabel(v.label ?? '')
                                }}
                              >
                                <PencilIcon className="size-3" />
                              </Button>
                            </div>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>

            <div className="flex min-h-0 flex-col overflow-hidden bg-background/50">
              {loadingDetail ? (
                <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
                  <Loader2Icon className="mr-2 size-4 animate-spin" />
                  Loading snapshot...
                </div>
              ) : !selectedDetail ? (
                <div className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
                  Select a version to inspect its text and changes.
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
                    <div className="min-w-0">
                      <h3 className="truncate text-sm font-semibold text-foreground">
                        {selectedDetail.label ||
                          selectedDetail.data.title ||
                          'Untitled'}
                      </h3>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                        <span>{formatTimestamp(selectedDetail.createdAt)}</span>
                        {selectedDetail.authorName && (
                          <span>{selectedDetail.authorName}</span>
                        )}
                        <span>Rev #{selectedDetail.revision}</span>
                      </div>
                    </div>

                    <div
                      role="tablist"
                      aria-label="Preview mode"
                      className="flex items-center rounded-md border bg-muted/40 p-0.5 text-xs"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={previewMode === 'text'}
                        onClick={() => setPreviewMode('text')}
                        className={cn(
                          'rounded px-2.5 py-1 transition-colors',
                          previewMode === 'text'
                            ? 'bg-background font-medium text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        Text
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={previewMode === 'changes'}
                        onClick={() => setPreviewMode('changes')}
                        className={cn(
                          'rounded px-2.5 py-1 transition-colors',
                          previewMode === 'changes'
                            ? 'bg-background font-medium text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        Changes
                      </button>
                    </div>
                  </div>

                  <div className="min-h-0 flex-1 overflow-y-auto p-4">
                    {previewMode === 'text' ? (
                      selectedDetail.data.text.length > 0 ? (
                        <pre className="font-sans text-sm leading-relaxed whitespace-pre-wrap break-words text-foreground">
                          {selectedDetail.data.text}
                        </pre>
                      ) : (
                        <p className="text-xs italic text-muted-foreground">
                          Empty document
                        </p>
                      )
                    ) : (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>Changes from this version to current</span>
                          <span>
                            +{diffSummary.added} / -{diffSummary.removed} lines
                          </span>
                        </div>
                        {diffSummary.added === 0 &&
                        diffSummary.removed === 0 ? (
                          <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                            No text differences from the current document.
                          </p>
                        ) : (
                          <div className="overflow-hidden rounded-md border font-mono text-xs">
                            {diffOps.map((op, index) => (
                              <div
                                key={index}
                                className={cn(
                                  'flex gap-2 px-2.5 py-0.5 whitespace-pre-wrap break-words',
                                  op.type === 'add' &&
                                    'bg-emerald-500/12 text-emerald-900 dark:text-emerald-200',
                                  op.type === 'remove' &&
                                    'bg-rose-500/12 text-rose-900 dark:text-rose-200',
                                  op.type === 'same' && 'text-muted-foreground',
                                )}
                              >
                                <span
                                  aria-hidden="true"
                                  className="w-3 shrink-0 select-none opacity-70"
                                >
                                  {op.type === 'add'
                                    ? '+'
                                    : op.type === 'remove'
                                      ? '-'
                                      : ' '}
                                </span>
                                <span className="min-w-0 flex-1">
                                  {op.text || ' '}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="border-t bg-card px-4 py-3">
                    {confirmRestoreOpen ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2">
                        <p className="text-xs text-foreground">
                          Restoring creates a new version without losing your
                          existing history.
                        </p>
                        <div className="flex items-center gap-1.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={restoring}
                            onClick={() => setConfirmRestoreOpen(false)}
                          >
                            Cancel
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={restoring}
                            onClick={() => void handleRestore()}
                          >
                            {restoring && (
                              <Loader2Icon className="size-3.5 animate-spin" />
                            )}
                            Confirm restore
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={restoring}
                          onClick={handleMakeCopy}
                        >
                          <CopyIcon className="size-3.5" />
                          Make a copy
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={isSelectedCurrent || restoring}
                          onClick={() => setConfirmRestoreOpen(true)}
                        >
                          <RotateCcwIcon className="size-3.5" />
                          Restore
                        </Button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
