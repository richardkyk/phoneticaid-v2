import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import {
  AlertCircleIcon,
  ArchiveIcon,
  ArchiveRestoreIcon,
  ChevronDownIcon,
  CopyIcon,
  FileAudioIcon,
  Loader2Icon,
  MoreHorizontal,
  PlusIcon,
  RotateCwIcon,
  TagIcon,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'
import { collectTags, filterProjects } from '@/lib/project-organization'
import type { ProjectView } from '@/lib/project-organization'
import { useProjectsStore } from '@/lib/stores/projects-store'
import type { Project } from '@/lib/stores/projects-store'
import { formatDisplayImportError } from '@/lib/transcribe/errors'
import { reimportProject, retryProjectImport } from '@/lib/transcribe/retry'
import { canReimportSource } from '@/lib/transcribe/source-meta'
import { getText } from '@/lib/piece-table'
import { pageSize } from '@/lib/geometry'
import {
  INITIAL_CHROME_STATE,
  INITIAL_WINDOW_SCROLL_STATE,
  stepWindowScrollChrome,
} from '@/lib/mobile-chrome'
import type { WindowScrollChromeState } from '@/lib/mobile-chrome'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { Button } from './ui/button'
import { ButtonGroup } from './ui/button-group'
import { AccountMenu } from './account-menu'
import { EditTagsDialog } from './edit-tags-dialog'
import { ImportTranscriptDialog } from './import-transcript-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

const relativeTime = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 60 * 60 * 1000],
  ['month', 30 * 24 * 60 * 60 * 1000],
  ['week', 7 * 24 * 60 * 60 * 1000],
  ['day', 24 * 60 * 60 * 1000],
  ['hour', 60 * 60 * 1000],
  ['minute', 60 * 1000],
]

// e.g. "3 hours ago"
function timeAgo(time: number, now = Date.now()) {
  const elapsed = now - time
  for (const [unit, ms] of UNITS) {
    if (elapsed >= ms)
      return relativeTime.format(-Math.floor(elapsed / ms), unit)
  }
  return 'just now'
}

// px, landscape pages are about 180px wide at this height
const THUMBNAIL_HEIGHT = 128

// Every project, most recently edited first, each opening its workspace
export function ProjectsOverview() {
  const narrow = useIsMobile()
  const projects = useProjectsStore((state) => state.projects)
  const navigate = useNavigate()
  const [createMenuOpen, setCreateMenuOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [view, setView] = useState<ProjectView>('active')
  const [selectedTag, setSelectedTag] = useState<string | null>(null)
  const [taggingProjectId, setTaggingProjectId] = useState<string | null>(null)
  const [headerHidden, setHeaderHidden] = useState(false)
  const scrollChromeRef = useRef<WindowScrollChromeState>(
    INITIAL_WINDOW_SCROLL_STATE,
  )
  const headerLockedVisible =
    createMenuOpen || importOpen || taggingProjectId !== null
  const headerLockedVisibleRef = useRef(headerLockedVisible)

  useEffect(() => {
    if (!narrow) {
      scrollChromeRef.current = INITIAL_WINDOW_SCROLL_STATE
      setHeaderHidden(false)
      return
    }

    scrollChromeRef.current = {
      chrome: INITIAL_CHROME_STATE,
      lastScrollY: Math.max(0, window.scrollY),
    }
    setHeaderHidden(false)

    const onScroll = () => {
      const maxScrollY = Math.max(
        0,
        document.documentElement.scrollHeight - window.innerHeight,
      )
      const prev = scrollChromeRef.current
      const next = stepWindowScrollChrome(
        prev,
        window.scrollY,
        maxScrollY,
        headerLockedVisibleRef.current,
      )
      if (next !== prev) {
        scrollChromeRef.current = next
        if (next.chrome.hidden !== prev.chrome.hidden) {
          setHeaderHidden(next.chrome.hidden)
        }
      }
    }

    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
    }
  }, [narrow])

  useEffect(() => {
    headerLockedVisibleRef.current = headerLockedVisible
    if (!narrow || !headerLockedVisible) return
    scrollChromeRef.current = {
      chrome: INITIAL_CHROME_STATE,
      lastScrollY: scrollChromeRef.current.lastScrollY,
    }
    setHeaderHidden(false)
  }, [narrow, headerLockedVisible])

  const newProject = () => {
    const project = useProjectsStore.getState().addProject()
    // replaced rather than added to the history, so swiping back on a phone
    // (which pans can set off) doesn't leave the project
    navigate({
      to: '/projects/$projectId',
      params: { projectId: project.id },
      replace: true,
    })
  }

  const activeCount = projects.filter((p) => !p.archived).length
  const archivedCount = projects.length - activeCount
  const viewTags = collectTags(projects, view)

  useEffect(() => {
    if (
      selectedTag &&
      !viewTags.some(
        (entry) => entry.tag.toLowerCase() === selectedTag.toLowerCase(),
      )
    ) {
      setSelectedTag(null)
    }
  }, [selectedTag, viewTags])

  const filtered = filterProjects(projects, { view, tag: selectedTag })
  const taggingProject = taggingProjectId
    ? (projects.find((p) => p.id === taggingProjectId) ?? null)
    : null

  const toggleTagFilter = (tag: string) => {
    setSelectedTag((prev) =>
      prev && prev.toLowerCase() === tag.toLowerCase() ? null : tag,
    )
  }

  const hidden = narrow && headerHidden && !headerLockedVisible

  return (
    <div className="min-h-svh bg-[var(--canvas-bg)]">
      <header
        aria-hidden={hidden || undefined}
        inert={hidden || undefined}
        className={
          narrow
            ? cn(
                'sticky top-0 z-30 border-b bg-background/92 pt-[env(safe-area-inset-top)] backdrop-blur-md transition-transform duration-200 ease-out',
                hidden
                  ? '-translate-y-full pointer-events-none'
                  : 'translate-y-0',
              )
            : 'border-b bg-background'
        }
      >
        <div className="flex h-14 items-center gap-2 px-4 sm:px-6">
          <img
            src="/favicon.ico"
            alt=""
            width={24}
            height={24}
            className="shrink-0"
          />
          <span className="truncate font-medium">PhoneticAid</span>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <ButtonGroup>
              <Button size="sm" onClick={newProject}>
                <PlusIcon />
                New project
              </Button>
              <DropdownMenu
                open={createMenuOpen}
                onOpenChange={setCreateMenuOpen}
              >
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon-sm"
                    className="relative before:absolute before:inset-y-1.5 before:left-0 before:w-px before:bg-primary-foreground/25"
                    aria-label="More create options"
                    title="More create options"
                  >
                    <ChevronDownIcon className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => setImportOpen(true)}>
                    <FileAudioIcon />
                    Import YouTube / audio
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </ButtonGroup>
            <AccountMenu icon={narrow} />
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-6">
        <div className="mb-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="text-lg font-medium">Projects</h1>
            <div
              role="tablist"
              aria-label="Project status"
              className="inline-flex items-center rounded-lg border bg-card p-0.5 text-xs shadow-2xs"
            >
              <button
                type="button"
                role="tab"
                aria-selected={view === 'active'}
                onClick={() => {
                  setView('active')
                  setSelectedTag(null)
                }}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors',
                  view === 'active'
                    ? 'bg-accent font-medium text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                Active
                <span className="text-[11px] text-muted-foreground">
                  {activeCount}
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={view === 'archived'}
                onClick={() => {
                  setView('archived')
                  setSelectedTag(null)
                }}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition-colors',
                  view === 'archived'
                    ? 'bg-accent font-medium text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                Archived
                <span className="text-[11px] text-muted-foreground">
                  {archivedCount}
                </span>
              </button>
            </div>
          </div>

          {viewTags.length > 0 && (
            <div
              role="group"
              aria-label="Filter by tag"
              className="flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                aria-pressed={selectedTag === null}
                onClick={() => setSelectedTag(null)}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-xs transition-colors',
                  selectedTag === null
                    ? 'border-[var(--brand)] bg-accent font-medium text-foreground'
                    : 'border-input bg-card text-muted-foreground hover:text-foreground',
                )}
              >
                All
              </button>
              {viewTags.map(({ tag, count }) => {
                const active =
                  selectedTag !== null &&
                  selectedTag.toLowerCase() === tag.toLowerCase()
                return (
                  <button
                    key={tag}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleTagFilter(tag)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors',
                      active
                        ? 'border-[var(--brand)] bg-accent font-medium text-foreground'
                        : 'border-input bg-card text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <span>{tag}</span>
                    <span className="text-[11px] text-muted-foreground">
                      {count}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
        </div>

        {filtered.length === 0 ? (
          selectedTag ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card p-12 text-sm text-muted-foreground shadow-2xs">
              No projects tagged &ldquo;{selectedTag}&rdquo;
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSelectedTag(null)}
              >
                Show all
              </Button>
            </div>
          ) : view === 'archived' ? (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card p-12 text-sm text-muted-foreground shadow-2xs">
              No archived projects
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card p-12 text-sm text-muted-foreground shadow-2xs">
              No projects yet
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setImportOpen(true)}
                >
                  <FileAudioIcon />
                  Import
                </Button>
                <Button size="sm" onClick={newProject}>
                  <PlusIcon />
                  New project
                </Button>
              </div>
            </div>
          )
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-4">
            {filtered.map((project) => (
              <ProjectCard
                key={project.id}
                project={project}
                selectedTag={selectedTag}
                onToggleTag={toggleTagFilter}
                onEditTags={setTaggingProjectId}
              />
            ))}
          </div>
        )}
      </main>
      <ImportTranscriptDialog open={importOpen} onOpenChange={setImportOpen} />
      <EditTagsDialog
        project={taggingProject}
        onOpenChange={(open) => {
          if (!open) setTaggingProjectId(null)
        }}
      />
    </div>
  )
}

function ProjectCard({
  project,
  selectedTag,
  onToggleTag,
  onEditTags,
}: {
  project: Project
  selectedTag: string | null
  onToggleTag: (tag: string) => void
  onEditTags: (id: string) => void
}) {
  const page = pageSize(project.doc)
  const text = getText(project.pt, 0, 200)
  const importJob = project.importJob
  const isImporting =
    importJob?.status === 'queued' || importJob?.status === 'running'
  const isImportFailed = importJob?.status === 'failed'
  const stageLabel = importJob?.stageDetail || 'Transcribing...'
  const displayImportError = isImportFailed
    ? formatDisplayImportError(importJob.error)
    : undefined
  const [retrying, setRetrying] = useState(false)
  const [reimporting, setReimporting] = useState(false)
  const tags = project.tags ?? []
  const primaryTag =
    (selectedTag
      ? tags.find((t) => t.toLowerCase() === selectedTag.toLowerCase())
      : undefined) ?? tags[0]
  const extraTagCount = tags.length > 1 ? tags.length - 1 : 0

  const handleRetry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      await retryProjectImport(project)
    } catch (err) {
      toast.error(
        formatDisplayImportError(
          err instanceof Error ? err.message : undefined,
        ),
      )
    } finally {
      setRetrying(false)
    }
  }

  const handleReimport = async () => {
    if (reimporting) return
    if (
      getText(project.pt).trim().length > 0 &&
      !window.confirm(
        'Re-import this YouTube video? This will replace the current document text.',
      )
    ) {
      return
    }
    setReimporting(true)
    try {
      await reimportProject(project)
      toast.info(`Re-importing "${project.title}" in the background`)
    } catch (err) {
      toast.error(
        formatDisplayImportError(
          err instanceof Error ? err.message : undefined,
        ),
      )
    } finally {
      setReimporting(false)
    }
  }

  const toggleArchive = () => {
    const nextArchived = !project.archived
    useProjectsStore.getState().setProjectArchived(project.id, nextArchived)
    toast(
      nextArchived
        ? `Archived "${project.title}"`
        : `Restored "${project.title}"`,
      {
        action: {
          label: 'Undo',
          onClick: () =>
            useProjectsStore
              .getState()
              .setProjectArchived(project.id, !nextArchived),
        },
      },
    )
  }

  return (
    <div className="group relative overflow-hidden rounded-xl border bg-card shadow-xs transition-shadow hover:shadow-md">
      <Link
        to="/projects/$projectId"
        params={{ projectId: project.id }}
        replace
        className="block"
      >
        {/* a thumbnail of the first page */}
        <div className="flex items-center justify-center bg-[var(--canvas-bg)] py-4">
          {/* the same height for every page, so the cards line up */}
          <div
            className="overflow-hidden rounded-[2px] border border-[var(--paper-border)] bg-[var(--paper-bg)] p-2 font-chinese text-[8px] leading-relaxed text-[var(--ink)] shadow-sm whitespace-pre-wrap break-all"
            style={{
              height: THUMBNAIL_HEIGHT,
              width: (THUMBNAIL_HEIGHT * page.width) / page.height,
            }}
          >
            {isImporting ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 px-1 text-center font-sans">
                <Loader2Icon className="size-5 animate-spin text-[var(--brand)]" />
                <span className="line-clamp-2 text-[10px] leading-tight text-muted-foreground">
                  {stageLabel}
                </span>
              </div>
            ) : isImportFailed ? (
              <div className="flex h-full flex-col items-center justify-center gap-1.5 px-1 text-center font-sans">
                <AlertCircleIcon className="size-5 text-destructive" />
                <span className="text-[10px] font-medium leading-tight text-destructive">
                  Import failed
                </span>
              </div>
            ) : (
              text
            )}
          </div>
        </div>
      </Link>
      <div className="border-t px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <Link
            to="/projects/$projectId"
            params={{ projectId: project.id }}
            replace
            className="min-w-0 flex-1"
          >
            <div className="truncate text-sm font-medium">{project.title}</div>
          </Link>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="-my-1 -mr-1 shrink-0"
                title="More"
              >
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              {isImportFailed && (
                <DropdownMenuItem
                  disabled={retrying}
                  onSelect={() => {
                    void handleRetry()
                  }}
                >
                  <RotateCwIcon className="text-muted-foreground" />
                  Retry import
                </DropdownMenuItem>
              )}
              {canReimportSource(project.source) &&
                !isImporting &&
                !isImportFailed && (
                  <DropdownMenuItem
                    disabled={reimporting}
                    onSelect={() => {
                      void handleReimport()
                    }}
                  >
                    <RotateCwIcon className="text-muted-foreground" />
                    Re-import
                  </DropdownMenuItem>
                )}
              <DropdownMenuItem onSelect={() => onEditTags(project.id)}>
                <TagIcon className="text-muted-foreground" />
                Edit tags
              </DropdownMenuItem>
              <DropdownMenuItem onClick={toggleArchive}>
                {project.archived ? (
                  <>
                    <ArchiveRestoreIcon className="text-muted-foreground" />
                    Unarchive
                  </>
                ) : (
                  <>
                    <ArchiveIcon className="text-muted-foreground" />
                    Archive
                  </>
                )}
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() =>
                  useProjectsStore.getState().duplicateProject(project.id)
                }
              >
                <CopyIcon className="text-muted-foreground" />
                Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  if (window.confirm(`Delete "${project.title}"?`)) {
                    useProjectsStore.getState().deleteProject(project.id)
                  }
                }}
              >
                <Trash2 className="text-muted-foreground" />
                Delete project
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        <div className="mt-1 flex h-5 items-center justify-between gap-2">
          <Link
            to="/projects/$projectId"
            params={{ projectId: project.id }}
            replace
            className="min-w-0 flex-1"
          >
            {isImporting ? (
              <div className="truncate text-xs text-muted-foreground">
                {stageLabel}
              </div>
            ) : isImportFailed ? (
              <div
                className="truncate text-xs text-destructive"
                title={displayImportError}
              >
                {displayImportError}
              </div>
            ) : (
              <div className="truncate text-xs text-muted-foreground">
                Edited {timeAgo(project.lastUpdated)}
              </div>
            )}
          </Link>

          {isImportFailed && (
            <button
              type="button"
              disabled={retrying}
              onClick={() => void handleRetry()}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
            >
              <RotateCwIcon
                className={cn('size-3', retrying && 'animate-spin')}
              />
              Retry
            </button>
          )}

          {primaryTag && (
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title={tags.join(', ')}
                onClick={() => onToggleTag(primaryTag)}
                className={cn(
                  'max-w-[6.5rem] truncate rounded-full border px-2 py-0.5 text-[11px] leading-none transition-colors',
                  selectedTag !== null &&
                    selectedTag.toLowerCase() === primaryTag.toLowerCase()
                    ? 'border-[var(--brand)] bg-accent font-medium text-foreground'
                    : 'border-input bg-muted/50 text-muted-foreground hover:text-foreground',
                )}
              >
                {primaryTag}
              </button>
              {extraTagCount > 0 && (
                <span
                  title={tags.join(', ')}
                  className="rounded-full bg-muted/60 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground"
                >
                  +{extraTagCount}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
