// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPieceTable, extractStyleRuns } from '@/lib/piece-table'
import { useCursorStore } from '@/lib/stores/cursor-store'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { TEXT_COLOR_META, TEXT_COLORS } from '@/lib/text-style'
import { AppHeader } from '@/components/app-header'
import { TextToolbar } from '@/components/toolbar'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: React.ReactNode }) =>
    createElement('a', null, children),
  useNavigate: () => vi.fn(),
}))

vi.mock('@/components/account-menu', () => ({
  AccountMenu: () => null,
}))

vi.mock('@/hooks/use-mobile', () => ({
  useIsMobile: () => false,
}))

function loadText(text: string) {
  if (!useProjectsStore.getState().getActiveProject().id) {
    useProjectsStore.getState().addProject()
  }
  useProjectsStore.getState().setActiveProjectAttribute({
    pt: createPieceTable(text),
  })
  useDocumentStore.setState({ ...defaultDocumentState(), columns: 10 })
  useCursorStore.getState().reset()
  useHistoryStore.getState().reset()
}

const currentStyles = () =>
  extractStyleRuns(useProjectsStore.getState().getActiveProject().pt)

describe('formatting UI controls', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    loadText('你好世界')
    useCursorStore.getState().selectRange(0, 2, false)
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

  it('toggles bold and applies text color from AppHeader without dropping focus or selection', () => {
    act(() => {
      root.render(createElement(AppHeader))
    })

    const boldButton = container.querySelector(
      'button[aria-label="Bold"]',
    ) as HTMLButtonElement
    const colorTrigger = container.querySelector(
      'button[aria-label="Text color"]',
    ) as HTMLButtonElement
    expect(boldButton.title).toBe('Bold')
    expect(boldButton.getAttribute('aria-pressed')).toBe('false')
    expect(colorTrigger.title).toBe('Text color')

    const mouseDown = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    })
    boldButton.dispatchEvent(mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)

    act(() => {
      boldButton.click()
    })
    expect(currentStyles()).toEqual([{ start: 0, end: 2, bold: true }])
    expect(boldButton.getAttribute('aria-pressed')).toBe('true')
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)

    act(() => {
      colorTrigger.click()
    })
    const blueSwatch = container.querySelector(
      'button[aria-label="Blue"]',
    ) as HTMLButtonElement
    expect(blueSwatch).not.toBeNull()

    const swatchMouseDown = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    })
    blueSwatch.dispatchEvent(swatchMouseDown)
    expect(swatchMouseDown.defaultPrevented).toBe(true)

    act(() => {
      blueSwatch.click()
    })
    expect(currentStyles()).toEqual([
      { start: 0, end: 2, bold: true, color: 'blue' },
    ])
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)
    expect(container.querySelector('button[aria-label="Blue"]')).toBeNull()

    // Reopen popover and clear color back to default
    act(() => {
      colorTrigger.click()
    })
    const defaultSwatch = container.querySelector(
      'button[aria-label="Default color"]',
    ) as HTMLButtonElement
    act(() => {
      defaultSwatch.click()
    })
    expect(currentStyles()).toEqual([{ start: 0, end: 2, bold: true }])
  })

  it('renders Format controls in TextToolbar and formats selection with accessible state', () => {
    act(() => {
      root.render(createElement(TextToolbar))
    })

    const boldButton = container.querySelector(
      'button[aria-label="Bold"]',
    ) as HTMLButtonElement
    const defaultSwatch = container.querySelector(
      'button[aria-label="Default color"]',
    ) as HTMLButtonElement
    expect(boldButton).not.toBeNull()
    expect(defaultSwatch.getAttribute('aria-pressed')).toBe('true')

    for (const color of TEXT_COLORS) {
      const swatch = container.querySelector(
        `button[aria-label="${TEXT_COLOR_META[color].label}"]`,
      ) as HTMLButtonElement
      expect(swatch).not.toBeNull()
      expect(swatch.getAttribute('aria-pressed')).toBe('false')
    }

    const mouseDown = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    })
    boldButton.dispatchEvent(mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)

    act(() => {
      boldButton.click()
    })
    expect(currentStyles()).toEqual([{ start: 0, end: 2, bold: true }])
    expect(boldButton.getAttribute('aria-pressed')).toBe('true')

    const greenSwatch = container.querySelector(
      'button[aria-label="Green"]',
    ) as HTMLButtonElement
    act(() => {
      greenSwatch.click()
    })
    expect(currentStyles()).toEqual([
      { start: 0, end: 2, bold: true, color: 'green' },
    ])
    expect(greenSwatch.getAttribute('aria-pressed')).toBe('true')
    expect(defaultSwatch.getAttribute('aria-pressed')).toBe('false')
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)
  })
})
