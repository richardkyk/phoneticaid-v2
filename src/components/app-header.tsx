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
import { useState } from 'react'
import { Button } from './ui/button'
import {
  CheckIcon,
  ChevronsUpDownIcon,
  EyeIcon,
  EyeOffIcon,
  LayoutGridIcon,
  PanelRightIcon,
  PencilIcon,
  PlusIcon,
  RedoIcon,
  UndoIcon,
} from 'lucide-react'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { cn } from '@/lib/utils'
import { useIsMobile } from '@/hooks/use-mobile'
import { AccountMenu } from './account-menu'
import { PrintButton, ThemeMenu } from './toolbar'

export function AppHeader() {
  const narrow = useIsMobile()
  const mobileChromeHidden = useUiStore((state) => state.mobileChromeHidden)
  const [editingTitle, setEditingTitle] = useState(false)
  const hidden = narrow && mobileChromeHidden && !editingTitle

  const content = (
    <>
      {/* the title gives way on narrow screens */}
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <Button variant="ghost" size="icon-sm" asChild title="All projects">
          <Link to="/" replace>
            <img src="/favicon.ico" alt="All projects" width={20} height={20} />
          </Link>
        </Button>
        <Separator
          orientation="vertical"
          className="mx-1 data-[orientation=vertical]:h-4"
        />
        <EditableTitle
          narrow={narrow}
          isEditing={editingTitle}
          setIsEditing={(next) => {
            if (next) useUiStore.getState().setMobileChromeHidden(false)
            setEditingTitle(next)
          }}
        />
        <ProjectSwitcher />
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {narrow ? <MobileQuickActions /> : <DesktopQuickActions />}
        <SettingsToggle />
      </div>
    </>
  )

  if (narrow) {
    return (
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
    )
  }

  return (
    <header className="relative z-20 flex h-12 shrink-0 items-center gap-2 border-b bg-background px-4">
      {content}
    </header>
  )
}

function DesktopQuickActions() {
  const pastLength = useHistoryStore((state) => state.past.length)
  const futureLength = useHistoryStore((state) => state.future.length)
  const keepFocus = (e: React.SyntheticEvent) => e.preventDefault()

  return (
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
      <Separator
        orientation="vertical"
        className="mx-1 data-[orientation=vertical]:h-4"
      />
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
  const pastLength = useHistoryStore((state) => state.past.length)
  const futureLength = useHistoryStore((state) => state.future.length)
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

// Jumps to another project without going back to the overview
function ProjectSwitcher() {
  const projects = useProjectsStore((state) => state.projects)
  const activeId = useProjectsStore((state) => state.activeId)
  const navigate = useNavigate()

  const recent = [...projects]
    .sort((a, b) => b.lastUpdated - a.lastUpdated)
    .slice(0, RECENT_PROJECTS)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" title="Switch project">
          <ChevronsUpDownIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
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
              {project.id === activeId && (
                <CheckIcon className="ml-auto size-4" />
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
        <DropdownMenuItem asChild>
          <Link to="/" replace>
            <LayoutGridIcon />
            All projects
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function SettingsToggle() {
  const narrow = useIsMobile()
  const open = useUiStore((state) =>
    narrow ? state.settingsDrawerOpen : state.settingsOpen,
  )
  const toggle = () => {
    const ui = useUiStore.getState()
    if (narrow) ui.setSettingsDrawerOpen(!ui.settingsDrawerOpen)
    else ui.toggleSettings()
  }

  return (
    <Button
      variant={open ? 'secondary' : 'ghost'}
      size="icon-sm"
      onClick={toggle}
      title={open ? 'Hide settings' : 'Show settings'}
      className={cn('shadow-none')}
    >
      <PanelRightIcon />
    </Button>
  )
}

interface EditableTitleProps {
  narrow: boolean
  isEditing: boolean
  setIsEditing: (editing: boolean) => void
}

function EditableTitle({
  narrow,
  isEditing,
  setIsEditing,
}: EditableTitleProps) {
  const activeProject = useProjectsStore((state) => state.getActiveProject())
  const setActiveProjectAttribute = useProjectsStore(
    (state) => state.setActiveProjectAttribute,
  )

  return isEditing ? (
    <input
      type="text"
      autoFocus
      value={activeProject.title}
      onChange={(e) => setActiveProjectAttribute({ title: e.target.value })}
      className={cn(
        'min-w-0 flex-1 border px-2 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none',
        narrow ? 'max-w-[140px]' : 'max-w-[180px]',
      )}
      onBlur={() => setIsEditing(false)}
    />
  ) : (
    <Button
      className={cn(
        'min-w-0 shrink has-[>svg]:px-2',
        narrow && 'max-w-[140px]',
      )}
      onClick={() => setIsEditing(true)}
      variant="ghost"
      size="sm"
    >
      <span className="truncate">{activeProject.title}</span>
      <PencilIcon className="size-3.5" />
    </Button>
  )
}
