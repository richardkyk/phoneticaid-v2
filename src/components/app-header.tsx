import { Link, useNavigate } from '@tanstack/react-router'
import { Separator } from '@/components/ui/separator'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { useEffect, useRef, useState } from 'react'
import { Button } from './ui/button'
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronsUpDownIcon,
  EyeIcon,
  EyeOffIcon,
  FileAudioIcon,
  HighlighterIcon,
  HistoryIcon,
  LayoutGridIcon,
  PanelRightIcon,
  PencilIcon,
  PlayCircleIcon,
  PlusIcon,
  RedoIcon,
  UnderlineIcon,
  UndoIcon,
  XIcon,
} from 'lucide-react'
import { canUseKaraoke } from '@/lib/karaoke'
import { useCursorStore } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import {
  setColorSelection,
  setHighlightSelection,
  toggleDotSelection,
  toggleUnderlineSelection,
  useActiveTextStyle,
} from '@/lib/stores/piece-table-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { highlightSwatchCssColor, styleCssColor } from '@/lib/text-style'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { AccountMenu } from './account-menu'
import { ImportTranscriptDialog } from './import-transcript-dialog'
import { RenameProjectDialog } from './rename-project-dialog'
import {
  EmphasisDotIcon,
  HighlightSwatches,
  TextColorSwatches,
} from './formatting-controls'
import { PrintButton, ThemeMenu } from './toolbar'

export function AppHeader() {
  const narrow = useIsMobile()
  const mobileChromeHidden = useUiStore((state) => state.mobileChromeHidden)
  const activeId = useProjectsStore((state) => state.activeId)
  const activeProjectTitle = useProjectsStore(
    (state) => state.getActiveProject().title,
  )
  const karaokeActive = useKaraokeStore(
    (state) => state.active && state.projectId === activeId,
  )
  const [editingTitle, setEditingTitle] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const hidden = narrow && mobileChromeHidden && !renameOpen

  useEffect(() => {
    if (karaokeActive) {
      setEditingTitle(false)
      setRenameOpen(false)
    }
  }, [karaokeActive])

  const setTitleEditing = (next: boolean) => {
    if (karaokeActive) return
    setEditingTitle(next)
  }

  const content = (
    <>
      {/* the title gives way on narrow screens */}
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <Button variant="ghost" size="icon-sm" asChild title="All projects">
          <Link to="/" replace>
            <img src="/favicon.ico" alt="All projects" width={20} height={20} />
          </Link>
        </Button>
        {!narrow && (
          <Separator
            orientation="vertical"
            className="mx-1 data-[orientation=vertical]:h-4"
          />
        )}
        {narrow ? (
          <ProjectSwitcher
            narrow
            canRename={!karaokeActive}
            onRename={() => {
              if (karaokeActive) return
              useUiStore.getState().setMobileChromeHidden(false)
              setRenameOpen(true)
            }}
          />
        ) : (
          <>
            <EditableTitle
              disabled={karaokeActive}
              isEditing={editingTitle}
              setIsEditing={setTitleEditing}
            />
            <ProjectSwitcher />
          </>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {narrow ? <MobileQuickActions /> : <DesktopQuickActions />}
        <SettingsToggle />
      </div>
    </>
  )

  if (narrow) {
    return (
      <>
        <header
          aria-hidden={hidden || undefined}
          inert={hidden || undefined}
          className={cn(
            'fixed inset-x-0 top-0 z-30 border-b bg-background/92 pt-[env(safe-area-inset-top)] backdrop-blur-md transition-transform duration-200 ease-out',
            hidden ? '-translate-y-full pointer-events-none' : 'translate-y-0',
          )}
        >
          <div className="flex h-12 items-center gap-1.5 px-3">{content}</div>
        </header>
        <RenameProjectDialog
          open={renameOpen && !karaokeActive}
          title={activeProjectTitle}
          onOpenChange={setRenameOpen}
          onSave={(title) =>
            useProjectsStore.getState().setActiveProjectAttribute({ title })
          }
        />
      </>
    )
  }

  return (
    <header className="sticky top-0 z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4">
      {content}
    </header>
  )
}

function DesktopQuickActions() {
  const projects = useProjectsStore((state) => state.projects)
  const activeId = useProjectsStore((state) => state.activeId)
  const activeProject = projects.find((p) => p.id === activeId)
  const karaokeAvailable =
    canUseKaraoke(activeProject?.source) && !activeProject?.importJob
  const karaokeActive = useKaraokeStore(
    (state) => state.active && state.projectId === activeId,
  )
  const preview = useKaraokeStore((state) => state.preview)
  const pastLength = useHistoryStore((state) => state.past.length)
  const futureLength = useHistoryStore((state) => state.future.length)
  const activeStyle = useActiveTextStyle()
  const [openMenu, setOpenMenu] = useState<'color' | 'highlight' | null>(null)
  const popoverGroupRef = useRef<HTMLDivElement>(null)
  const keepFocus = (e: React.SyntheticEvent) => e.preventDefault()

  useEffect(() => {
    if (karaokeActive) setOpenMenu(null)
  }, [karaokeActive])

  useEffect(() => {
    if (!openMenu) return
    const handlePointerDown = (e: PointerEvent) => {
      if (!popoverGroupRef.current?.contains(e.target as Node)) {
        setOpenMenu(null)
      }
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [openMenu])

  const colorBarStyle =
    activeStyle.color && activeStyle.color !== 'mixed'
      ? { backgroundColor: styleCssColor(activeStyle.color) }
      : activeStyle.color === 'mixed'
        ? {
            backgroundImage:
              'linear-gradient(90deg, var(--text-color-red), var(--text-color-blue), var(--text-color-green))',
          }
        : { backgroundColor: 'var(--ink)' }

  const highlightBarStyle =
    activeStyle.highlight && activeStyle.highlight !== 'mixed'
      ? { backgroundColor: highlightSwatchCssColor(activeStyle.highlight) }
      : activeStyle.highlight === 'mixed'
        ? {
            backgroundImage:
              'linear-gradient(90deg, var(--highlight-swatch-yellow), var(--highlight-swatch-green), var(--highlight-swatch-blue))',
          }
        : { backgroundColor: 'var(--border)' }

  return (
    <>
      {(!karaokeActive || !preview) && (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Undo"
            aria-label="Undo"
            disabled={pastLength === 0}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={() => useHistoryStore.getState().undo()}
          >
            <UndoIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Redo"
            aria-label="Redo"
            disabled={futureLength === 0}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={() => useHistoryStore.getState().redo()}
          >
            <RedoIcon />
          </Button>
        </>
      )}
      {!karaokeActive && (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Version history"
            aria-label="Version history"
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={() => useUiStore.getState().setVersionHistoryOpen(true)}
          >
            <HistoryIcon />
          </Button>
          <Separator
            orientation="vertical"
            className="mx-1 data-[orientation=vertical]:h-4"
          />
          <Button
            variant={activeStyle.underline ? 'secondary' : 'ghost'}
            size="icon-sm"
            title="Underline"
            aria-label="Underline"
            aria-pressed={activeStyle.underline}
            className={cn(
              'shadow-none',
              activeStyle.underline && 'text-[var(--brand)]',
            )}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={toggleUnderlineSelection}
          >
            <UnderlineIcon className="size-4" />
          </Button>
          <Button
            variant={activeStyle.dot ? 'secondary' : 'ghost'}
            size="icon-sm"
            title="Emphasis dot"
            aria-label="Emphasis dot"
            aria-pressed={activeStyle.dot}
            className={cn(
              'shadow-none',
              activeStyle.dot && 'text-[var(--brand)]',
            )}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={toggleDotSelection}
          >
            <EmphasisDotIcon className="size-4" />
          </Button>
          <div ref={popoverGroupRef} className="flex items-center gap-0.5">
            <div className="relative">
              <Button
                variant={openMenu === 'color' ? 'secondary' : 'ghost'}
                size="icon-sm"
                title="Text color"
                aria-label="Text color"
                aria-expanded={openMenu === 'color'}
                aria-haspopup="true"
                className="shadow-none"
                onPointerDown={keepFocus}
                onMouseDown={keepFocus}
                onClick={() =>
                  setOpenMenu((prev) => (prev === 'color' ? null : 'color'))
                }
              >
                <span className="flex flex-col items-center leading-none">
                  <span className="text-[13px] font-semibold">A</span>
                  <span
                    className="mt-0.5 h-0.5 w-3.5 rounded-full"
                    style={colorBarStyle}
                    aria-hidden="true"
                  />
                </span>
              </Button>
              {openMenu === 'color' && (
                <div
                  role="group"
                  aria-label="Text color options"
                  className="absolute right-0 top-full z-50 mt-1 flex items-center gap-1 rounded-md border bg-popover p-1.5 text-popover-foreground shadow-md"
                >
                  <TextColorSwatches
                    value={activeStyle.color}
                    buttonClassName="size-6"
                    onKeepFocus={keepFocus}
                    onSelect={(color) => {
                      setColorSelection(color)
                      setOpenMenu(null)
                    }}
                  />
                </div>
              )}
            </div>
            <div className="relative">
              <Button
                variant={openMenu === 'highlight' ? 'secondary' : 'ghost'}
                size="icon-sm"
                title="Highlight"
                aria-label="Highlight"
                aria-expanded={openMenu === 'highlight'}
                aria-haspopup="true"
                className="shadow-none"
                onPointerDown={keepFocus}
                onMouseDown={keepFocus}
                onClick={() =>
                  setOpenMenu((prev) =>
                    prev === 'highlight' ? null : 'highlight',
                  )
                }
              >
                <span className="flex flex-col items-center leading-none">
                  <HighlighterIcon className="size-3.5" />
                  <span
                    className="mt-0.5 h-0.5 w-3.5 rounded-full"
                    style={highlightBarStyle}
                    aria-hidden="true"
                  />
                </span>
              </Button>
              {openMenu === 'highlight' && (
                <div
                  role="group"
                  aria-label="Highlight options"
                  className="absolute right-0 top-full z-50 mt-1 flex items-center gap-1 rounded-md border bg-popover p-1.5 text-popover-foreground shadow-md"
                >
                  <HighlightSwatches
                    value={activeStyle.highlight}
                    buttonClassName="size-6"
                    onKeepFocus={keepFocus}
                    onSelect={(color) => {
                      setHighlightSelection(color)
                      setOpenMenu(null)
                    }}
                  />
                </div>
              )}
            </div>
          </div>
          <Separator
            orientation="vertical"
            className="mx-1 data-[orientation=vertical]:h-4"
          />
        </>
      )}
      {karaokeAvailable && (
        <>
          <Button
            variant={karaokeActive ? 'secondary' : 'ghost'}
            size="sm"
            title={karaokeActive ? 'Exit karaoke mode' : 'Karaoke mode'}
            aria-pressed={karaokeActive}
            className={cn(
              'h-8 gap-1.5 px-2.5 text-xs font-medium shadow-none',
              karaokeActive &&
                'bg-[var(--brand)]/12 text-[var(--brand)] hover:bg-[var(--brand)]/18',
            )}
            onClick={() => useKaraokeStore.getState().toggle(activeId)}
          >
            {karaokeActive ? (
              <XIcon className="size-3.5" />
            ) : (
              <PlayCircleIcon className="size-3.5" />
            )}
            Karaoke
          </Button>
          <Separator
            orientation="vertical"
            className="mx-1 data-[orientation=vertical]:h-4"
          />
        </>
      )}
      <ThemeMenu />
      <PrintButton />
      <AccountMenu icon />
      <Separator
        orientation="vertical"
        className="mx-1 data-[orientation=vertical]:h-4"
      />
    </>
  )
}

function MobileQuickActions() {
  const projects = useProjectsStore((state) => state.projects)
  const activeId = useProjectsStore((state) => state.activeId)
  const activeProject = projects.find((p) => p.id === activeId)
  const karaokeAvailable =
    canUseKaraoke(activeProject?.source) && !activeProject?.importJob
  const karaokeActive = useKaraokeStore(
    (state) => state.active && state.projectId === activeId,
  )
  const focused = useCursorStore((state) => state.focused)
  const pastLength = useHistoryStore((state) => state.past.length)
  const futureLength = useHistoryStore((state) => state.future.length)
  const preview = useKaraokeStore((state) => state.preview)
  const showUndoRedo = karaokeActive
    ? !preview
    : focused || pastLength > 0 || futureLength > 0
  const showPinyin = useDocumentStore((state) => state.showPinyin)
  const pinyinMode = useDocumentStore((state) => state.pinyinMode)
  const peeking = useRevealStore((state) => state.peeking)

  const hskHiding = showPinyin && pinyinMode !== 'all'
  const keepFocus = (e: React.SyntheticEvent) => e.preventDefault()

  const togglePinyin = () => {
    if (hskHiding) {
      useRevealStore.getState().setPeeking(!peeking)
    } else {
      useDocumentStore
        .getState()
        .setDocumentAttribute({ showPinyin: !showPinyin })
    }
  }

  const pinyinTitle = hskHiding
    ? peeking
      ? 'Hide hidden pinyin'
      : 'Peek all pinyin'
    : showPinyin
      ? 'Hide pinyin'
      : 'Show pinyin'

  const pinyinActive = hskHiding ? peeking : showPinyin

  return (
    <>
      {showUndoRedo && (
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Undo"
            aria-label="Undo"
            disabled={pastLength === 0}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={() => useHistoryStore.getState().undo()}
          >
            <UndoIcon />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            title="Redo"
            aria-label="Redo"
            disabled={futureLength === 0}
            onPointerDown={keepFocus}
            onMouseDown={keepFocus}
            onClick={() => useHistoryStore.getState().redo()}
          >
            <RedoIcon />
          </Button>
        </>
      )}
      {karaokeAvailable && (
        <Button
          variant={karaokeActive ? 'secondary' : 'ghost'}
          size="icon-sm"
          title={karaokeActive ? 'Exit karaoke mode' : 'Karaoke mode'}
          aria-label="Karaoke mode"
          aria-pressed={karaokeActive}
          className={cn(
            'shadow-none',
            karaokeActive &&
              'bg-[var(--brand)]/12 text-[var(--brand)] hover:bg-[var(--brand)]/18',
          )}
          onPointerDown={keepFocus}
          onMouseDown={keepFocus}
          onClick={() => useKaraokeStore.getState().toggle(activeId)}
        >
          <PlayCircleIcon />
        </Button>
      )}
      <Button
        variant={hskHiding && peeking ? 'secondary' : 'ghost'}
        size="icon-sm"
        title={pinyinTitle}
        aria-label={pinyinTitle}
        aria-pressed={pinyinActive}
        className={cn(
          'shadow-none',
          hskHiding && peeking && 'text-[var(--brand)]',
        )}
        onPointerDown={keepFocus}
        onMouseDown={keepFocus}
        onClick={togglePinyin}
      >
        {pinyinActive ? <EyeIcon /> : <EyeOffIcon />}
      </Button>
    </>
  )
}

// projects listed in the switcher
const RECENT_PROJECTS = 8

interface ProjectSwitcherProps {
  narrow?: boolean
  canRename?: boolean
  onRename?: () => void
}

// Jumps to another project without going back to the overview
function ProjectSwitcher({
  narrow = false,
  canRename = false,
  onRename,
}: ProjectSwitcherProps) {
  const projects = useProjectsStore((state) => state.projects)
  const activeId = useProjectsStore((state) => state.activeId)
  const navigate = useNavigate()
  const [importOpen, setImportOpen] = useState(false)
  const suppressCloseAutoFocus = useRef(false)

  const activeProject = projects.find((p) => p.id === activeId)
  const recentActive = projects
    .filter((p) => !p.archived)
    .sort((a, b) => b.lastUpdated - a.lastUpdated)
    .slice(0, RECENT_PROJECTS)
  const recent = activeProject?.archived
    ? [activeProject, ...recentActive.slice(0, RECENT_PROJECTS - 1)]
    : recentActive

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {narrow ? (
            <Button
              variant="ghost"
              size="sm"
              title="Switch project"
              className="min-w-0 max-w-full shrink gap-1 px-2 has-[>svg]:px-2"
            >
              <span className="truncate font-medium">
                {activeProject?.title}
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </Button>
          ) : (
            <Button variant="ghost" size="icon-sm" title="Switch project">
              <ChevronsUpDownIcon className="size-4" />
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="w-56"
          onCloseAutoFocus={(e) => {
            if (suppressCloseAutoFocus.current) {
              suppressCloseAutoFocus.current = false
              e.preventDefault()
            }
          }}
        >
          {narrow && canRename && onRename && (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  suppressCloseAutoFocus.current = true
                  onRename()
                }}
              >
                <PencilIcon />
                Rename project
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            Recent projects
          </DropdownMenuLabel>
          {recent.map((project) => (
            <DropdownMenuItem key={project.id} asChild>
              <Link
                to="/projects/$projectId"
                params={{ projectId: project.id }}
                replace
              >
                <span className="truncate">{project.title}</span>
                {project.archived && (
                  <span className="ml-1 shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                    Archived
                  </span>
                )}
                {project.id === activeId && (
                  <CheckIcon className="ml-auto size-4 shrink-0" />
                )}
              </Link>
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              const project = useProjectsStore.getState().addProject()
              navigate({
                to: '/projects/$projectId',
                params: { projectId: project.id },
                replace: true,
              })
            }}
          >
            <PlusIcon />
            New project
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setImportOpen(true)}>
            <FileAudioIcon />
            Import YouTube / audio
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/" replace>
              <LayoutGridIcon />
              All projects
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <ImportTranscriptDialog open={importOpen} onOpenChange={setImportOpen} />
    </>
  )
}

function SettingsToggle() {
  const narrow = useIsMobile()
  const activeId = useProjectsStore((state) => state.activeId)
  const karaokeActive = useKaraokeStore(
    (state) => state.active && state.projectId === activeId,
  )
  const preview = useKaraokeStore((state) => state.preview)
  const open = useUiStore((state) =>
    narrow ? state.settingsDrawerOpen : state.settingsOpen,
  )
  if (karaokeActive && preview) return null

  const toggle = () => {
    const ui = useUiStore.getState()
    if (narrow) ui.setSettingsDrawerOpen(!ui.settingsDrawerOpen)
    else ui.toggleSettings()
  }

  const label = karaokeActive
    ? open
      ? 'Hide timing'
      : 'Show timing'
    : open
      ? 'Hide settings'
      : 'Show settings'

  return (
    <Button
      variant={open ? 'secondary' : 'ghost'}
      size="icon-sm"
      onClick={toggle}
      title={label}
      className={cn('shadow-none')}
    >
      <PanelRightIcon />
    </Button>
  )
}

interface EditableTitleProps {
  disabled?: boolean
  isEditing: boolean
  setIsEditing: (editing: boolean) => void
}

function EditableTitle({
  disabled,
  isEditing,
  setIsEditing,
}: EditableTitleProps) {
  const activeProject = useProjectsStore((state) => state.getActiveProject())
  const setActiveProjectAttribute = useProjectsStore(
    (state) => state.setActiveProjectAttribute,
  )

  if (disabled) {
    return (
      <span className="min-w-0 truncate px-2 text-sm font-medium text-foreground">
        {activeProject.title}
      </span>
    )
  }

  return isEditing ? (
    <input
      type="text"
      autoFocus
      value={activeProject.title}
      onChange={(e) => setActiveProjectAttribute({ title: e.target.value })}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === 'Escape') {
          e.preventDefault()
          setIsEditing(false)
        }
      }}
      className="min-w-0 max-w-[180px] flex-1 border px-2 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
      onBlur={() => setIsEditing(false)}
    />
  ) : (
    <Button
      className="min-w-0 shrink has-[>svg]:px-2"
      onClick={() => setIsEditing(true)}
      variant="ghost"
      size="sm"
    >
      <span className="truncate">{activeProject.title}</span>
      <PencilIcon className="size-3.5" />
    </Button>
  )
}
