// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPieceTable } from '@/lib/piece-table'
import { useCursorStore } from '@/lib/stores/cursor-store'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { AppHeader } from '@/components/app-header'
import { ProjectsOverview } from '@/components/projects-overview'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

const { navigateMock, mobileState, accountMenuProps } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  mobileState: { value: false },
  accountMenuProps: [] as Array<{ icon?: boolean }>,
}))

vi.mock('@/lib/sync/functions', () => ({
  sync: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to: _to,
    params: _params,
    replace: _replace,
    ...rest
  }: {
    children?: React.ReactNode
    to?: string
    params?: unknown
    replace?: boolean
    [key: string]: unknown
  }) => createElement('a', rest, children),
  useNavigate: () => navigateMock,
}))

vi.mock('@/components/account-menu', () => ({
  AccountMenu: (props: { icon?: boolean }) => {
    accountMenuProps.push(props)
    return createElement('div', {
      'data-testid': 'account-menu',
      'data-icon': String(Boolean(props.icon)),
    })
  },
}))

vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => mobileState.value,
}))

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

function resetStores(projectTitle = 'My Mandarin Lesson') {
  useKaraokeStore.getState().exit()
  useUiStore.setState({
    settingsOpen: true,
    settingsDrawerOpen: false,
    mobileChromeHidden: false,
  })
  useProjectsStore.setState({
    projectCount: 0,
    projects: [],
    activeId: '',
    deleted: {},
  })
  const project = useProjectsStore.getState().addProject({
    title: projectTitle,
    text: '你好世界',
  })
  useProjectsStore.getState().setActiveProjectAttribute({
    pt: createPieceTable('你好世界'),
  })
  useDocumentStore.setState({ ...defaultDocumentState(), columns: 10 })
  useCursorStore.getState().reset()
  useCursorStore.getState().setFocused(false)
  useHistoryStore.getState().reset()
  return project
}

function openDropdown(trigger: HTMLElement) {
  act(() => {
    trigger.focus()
    trigger.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'Enter',
        bubbles: true,
        cancelable: true,
      }),
    )
  })
}

function findMenuItem(label: string): HTMLElement | undefined {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ).find((el) => el.textContent?.includes(label))
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set
  act(() => {
    setter?.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function waitForAnimationFrame() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
  })
}

describe('DropdownMenu on touch screens', () => {
  it('opens on a tap rather than as the finger touches down, so swipes pass through', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    act(() => {
      root.render(
        createElement(
          DropdownMenu,
          null,
          createElement(DropdownMenuTrigger, null, 'Menu'),
          createElement(
            DropdownMenuContent,
            null,
            createElement(DropdownMenuItem, null, 'Item'),
          ),
        ),
      )
    })
    const trigger = host.querySelector<HTMLButtonElement>('button')!
    const press = (pointerType: string) =>
      act(() => {
        trigger.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerType,
          }),
        )
      })
    const isOpen = () => trigger.getAttribute('data-state') === 'open'

    try {
      // a touch that turns into a swipe never opens it
      press('touch')
      expect(isOpen()).toBe(false)
      // a tap does
      press('touch')
      act(() => trigger.click())
      expect(isOpen()).toBe(true)
      // tapping it again closes it
      press('touch')
      act(() => trigger.click())
      expect(isOpen()).toBe(false)
      // the mouse still opens it on pointerdown
      press('mouse')
      expect(isOpen()).toBe(true)
    } finally {
      act(() => root.unmount())
      host.remove()
    }
  })
})

describe('ProjectsOverview header', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    navigateMock.mockReset()
    accountMenuProps.length = 0
    mobileState.value = false
    resetStores('Existing Project')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false
  })

  it('uses a split ButtonGroup for New project and Import, creating projects and opening the import dialog', () => {
    act(() => {
      root.render(createElement(ProjectsOverview))
    })

    const header = container.querySelector('header')!
    const buttonGroup = header.querySelector('[data-slot="button-group"]')
    expect(buttonGroup).not.toBeNull()

    const headerButtons = Array.from(header.querySelectorAll('button'))
    expect(
      headerButtons.some((btn) => btn.textContent?.trim() === 'Import'),
    ).toBe(false)

    const newProjectButton = Array.from(
      buttonGroup!.querySelectorAll('button'),
    ).find((btn) => btn.textContent?.includes('New project'))!
    expect(newProjectButton).toBeDefined()

    const moreTrigger = buttonGroup!.querySelector<HTMLButtonElement>(
      'button[aria-label="More create options"]',
    )!
    expect(moreTrigger).not.toBeNull()

    const countBefore = useProjectsStore.getState().projects.length
    act(() => {
      newProjectButton.click()
    })
    expect(useProjectsStore.getState().projects.length).toBe(countBefore + 1)
    const createdId = useProjectsStore.getState().activeId
    expect(navigateMock).toHaveBeenCalledWith({
      to: '/projects/$projectId',
      params: { projectId: createdId },
      replace: true,
    })

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    openDropdown(moreTrigger)
    const importItem = findMenuItem('Import YouTube / audio')
    expect(importItem).toBeDefined()

    act(() => {
      importItem!.click()
    })
    const dialog = document.body.querySelector('[role="dialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog?.textContent).toContain('Import transcript')
  })

  it('passes icon={true} to AccountMenu on mobile and icon={false} on desktop', () => {
    mobileState.value = true
    act(() => {
      root.render(createElement(ProjectsOverview))
    })
    expect(accountMenuProps.at(-1)?.icon).toBe(true)

    mobileState.value = false
    act(() => {
      root.render(createElement(ProjectsOverview))
    })
    expect(accountMenuProps.at(-1)?.icon).toBe(false)
  })

  it('hides on downward scroll on mobile, reveals on upward scroll or opening the create menu, and never hides on desktop', () => {
    const originalScrollY = Object.getOwnPropertyDescriptor(window, 'scrollY')
    const originalInnerHeight = Object.getOwnPropertyDescriptor(
      window,
      'innerHeight',
    )
    const originalScrollHeight = Object.getOwnPropertyDescriptor(
      document.documentElement,
      'scrollHeight',
    )

    let currentScrollY = 0
    const setScrollY = (y: number) => {
      currentScrollY = y
      act(() => {
        window.dispatchEvent(new Event('scroll'))
      })
    }

    Object.defineProperty(window, 'scrollY', {
      configurable: true,
      get: () => currentScrollY,
    })
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      value: 700,
    })
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 2000,
    })

    try {
      mobileState.value = true
      act(() => {
        root.render(createElement(ProjectsOverview))
      })

      const mobileHeader = container.querySelector('header')!
      expect(mobileHeader.getAttribute('aria-hidden')).toBeNull()
      expect(mobileHeader.className).toContain('translate-y-0')
      expect(mobileHeader.className).not.toContain('-translate-y-full')

      // Scroll down past HIDE_THRESHOLD (40px) -> hidden
      setScrollY(120)
      expect(mobileHeader.getAttribute('aria-hidden')).toBe('true')
      expect(mobileHeader.className).toContain('-translate-y-full')

      // Scroll up past SHOW_THRESHOLD (24px) -> revealed
      setScrollY(80)
      expect(mobileHeader.getAttribute('aria-hidden')).toBeNull()
      expect(mobileHeader.className).toContain('translate-y-0')
      expect(mobileHeader.className).not.toContain('-translate-y-full')

      // Hide again, then open the create menu -> immediately revealed and locked visible
      setScrollY(200)
      expect(mobileHeader.getAttribute('aria-hidden')).toBe('true')
      expect(mobileHeader.className).toContain('-translate-y-full')

      const moreTrigger = mobileHeader.querySelector<HTMLButtonElement>(
        'button[aria-label="More create options"]',
      )!
      openDropdown(moreTrigger)
      expect(mobileHeader.getAttribute('aria-hidden')).toBeNull()
      expect(mobileHeader.className).toContain('translate-y-0')
      expect(mobileHeader.className).not.toContain('-translate-y-full')

      // Scrolling further down while the menu is open keeps it visible
      setScrollY(350)
      expect(mobileHeader.getAttribute('aria-hidden')).toBeNull()
      expect(mobileHeader.className).toContain('translate-y-0')
      expect(mobileHeader.className).not.toContain('-translate-y-full')

      // Switch to desktop: scrolling down never hides the header
      mobileState.value = false
      currentScrollY = 0
      act(() => {
        root.render(createElement(ProjectsOverview))
      })

      const desktopHeader = container.querySelector('header')!
      setScrollY(240)
      expect(desktopHeader.getAttribute('aria-hidden')).toBeNull()
      expect(desktopHeader.className).not.toContain('-translate-y-full')
    } finally {
      if (originalScrollY) {
        Object.defineProperty(window, 'scrollY', originalScrollY)
      } else {
        Reflect.deleteProperty(window, 'scrollY')
      }
      if (originalInnerHeight) {
        Object.defineProperty(window, 'innerHeight', originalInnerHeight)
      } else {
        Reflect.deleteProperty(window, 'innerHeight')
      }
      if (originalScrollHeight) {
        Object.defineProperty(
          document.documentElement,
          'scrollHeight',
          originalScrollHeight,
        )
      } else {
        Reflect.deleteProperty(document.documentElement, 'scrollHeight')
      }
    }
  })
})

describe('AppHeader responsive layout and actions', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    navigateMock.mockReset()
    accountMenuProps.length = 0
    mobileState.value = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false
  })

  it('declutters the mobile header in reading mode', () => {
    resetStores('Reading Article')

    act(() => {
      root.render(createElement(AppHeader))
    })

    const header = container.querySelector('header')!
    expect(header.querySelector('button[aria-label="Undo"]')).toBeNull()
    expect(header.querySelector('button[aria-label="Redo"]')).toBeNull()
    expect(header.querySelector('[data-slot="separator"]')).toBeNull()

    const switchTrigger = header.querySelector<HTMLButtonElement>(
      'button[title="Switch project"]',
    )!
    expect(switchTrigger).not.toBeNull()
    expect(switchTrigger.textContent).toContain('Reading Article')

    const titleButtons = Array.from(header.querySelectorAll('button')).filter(
      (btn) => btn.textContent?.includes('Reading Article'),
    )
    expect(titleButtons).toHaveLength(1)
    expect(titleButtons[0]).toBe(switchTrigger)
  })

  it('renames the active project via RenameProjectDialog from the mobile switcher menu and hides Rename project during karaoke', async () => {
    const project = resetStores('Initial Title')

    act(() => {
      root.render(createElement(AppHeader))
    })

    const openRenameDialog = async () => {
      const switchTrigger = container.querySelector<HTMLButtonElement>(
        'button[title="Switch project"]',
      )!
      openDropdown(switchTrigger)

      const renameItem = findMenuItem('Rename project')
      expect(renameItem).toBeDefined()

      act(() => {
        renameItem!.click()
      })

      await waitForAnimationFrame()

      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')
      expect(dialog).not.toBeNull()
      expect(container.querySelector('header input[type="text"]')).toBeNull()
      return dialog!
    }

    const firstDialog = await openRenameDialog()
    const firstInput =
      firstDialog.querySelector<HTMLInputElement>('input[type="text"]')!
    expect(firstInput).not.toBeNull()
    expect(firstInput.className).toContain('text-base')
    expect(firstInput.value).toBe('Initial Title')
    expect(document.activeElement).toBe(firstInput)

    // Editing and clicking Cancel closes without mutating the title
    setInputValue(firstInput, 'Draft Cancelled')
    const cancelButton = Array.from(
      firstDialog.querySelectorAll('button'),
    ).find((btn) => btn.textContent?.trim() === 'Cancel')!
    expect(cancelButton).toBeDefined()
    act(() => {
      cancelButton.click()
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(useProjectsStore.getState().getActiveProject().title).toBe(
      'Initial Title',
    )

    // Re-opening, editing, and pressing Escape also closes without mutating the title
    const secondDialog = await openRenameDialog()
    const secondInput =
      secondDialog.querySelector<HTMLInputElement>('input[type="text"]')!
    expect(secondInput.value).toBe('Initial Title')
    setInputValue(secondInput, 'Draft Escaped')
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(useProjectsStore.getState().getActiveProject().title).toBe(
      'Initial Title',
    )

    // Re-opening, changing the title, and submitting Save updates the project title
    const thirdDialog = await openRenameDialog()
    const thirdInput =
      thirdDialog.querySelector<HTMLInputElement>('input[type="text"]')!
    setInputValue(thirdInput, '  Updated Lesson Title  ')
    const saveButton = thirdDialog.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    )!
    expect(saveButton).not.toBeNull()
    expect(saveButton.disabled).toBe(false)
    act(() => {
      saveButton.click()
    })

    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
    expect(useProjectsStore.getState().getActiveProject().title).toBe(
      'Updated Lesson Title',
    )
    expect(
      container.querySelector('button[title="Switch project"]')?.textContent,
    ).toContain('Updated Lesson Title')

    act(() => {
      useKaraokeStore.getState().enter(project.id)
    })

    const karaokeSwitcher = container.querySelector<HTMLButtonElement>(
      'button[title="Switch project"]',
    )!
    openDropdown(karaokeSwitcher)
    expect(findMenuItem('Rename project')).toBeUndefined()
  })

  it('shows Undo and Redo on mobile when focused or when history is non-empty, keeps them in karaoke edit mode, and hides them during preview', () => {
    const project = resetStores('History Project')

    act(() => {
      root.render(createElement(AppHeader))
    })

    expect(container.querySelector('button[aria-label="Undo"]')).toBeNull()
    expect(container.querySelector('button[aria-label="Redo"]')).toBeNull()

    act(() => {
      useCursorStore.getState().setFocused(true)
    })
    expect(container.querySelector('button[aria-label="Undo"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Redo"]')).not.toBeNull()

    act(() => {
      useCursorStore.getState().setFocused(false)
    })
    expect(container.querySelector('button[aria-label="Undo"]')).toBeNull()
    expect(container.querySelector('button[aria-label="Redo"]')).toBeNull()

    act(() => {
      useHistoryStore.getState().push({
        undo: () => {},
        redo: () => {},
      })
    })
    expect(container.querySelector('button[aria-label="Undo"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Redo"]')).not.toBeNull()

    act(() => {
      useHistoryStore.getState().undo()
    })
    expect(useHistoryStore.getState().past).toHaveLength(0)
    expect(useHistoryStore.getState().future).toHaveLength(1)
    expect(container.querySelector('button[aria-label="Undo"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Redo"]')).not.toBeNull()

    act(() => {
      useKaraokeStore.getState().enter(project.id)
    })
    expect(container.querySelector('button[aria-label="Undo"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Redo"]')).not.toBeNull()

    act(() => {
      useKaraokeStore.getState().setPreview(true)
    })
    expect(container.querySelector('button[aria-label="Undo"]')).toBeNull()
    expect(container.querySelector('button[aria-label="Redo"]')).toBeNull()
  })

  it('keeps the desktop header layout with separate EditableTitle, Switch project trigger, and Undo/Redo', () => {
    mobileState.value = false
    resetStores('Desktop Document')

    act(() => {
      root.render(createElement(AppHeader))
    })

    const header = container.querySelector('header')!
    const switchTrigger = header.querySelector<HTMLButtonElement>(
      'button[title="Switch project"]',
    )!
    expect(switchTrigger).not.toBeNull()
    expect(switchTrigger.textContent?.trim()).toBe('')

    const editableTitleButton = Array.from(
      header.querySelectorAll('button'),
    ).find((btn) => btn.textContent?.includes('Desktop Document'))!
    expect(editableTitleButton).toBeDefined()
    expect(editableTitleButton).not.toBe(switchTrigger)

    expect(header.querySelector('button[aria-label="Undo"]')).not.toBeNull()
    expect(header.querySelector('button[aria-label="Redo"]')).not.toBeNull()

    act(() => {
      editableTitleButton.click()
    })
    const titleInput =
      header.querySelector<HTMLInputElement>('input[type="text"]')!
    expect(titleInput).not.toBeNull()

    act(() => {
      titleInput.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(header.querySelector('input[type="text"]')).toBeNull()
  })
})
