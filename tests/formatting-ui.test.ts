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
import {
  HIGHLIGHT_COLOR_META,
  HIGHLIGHT_COLORS,
  TEXT_COLOR_META,
  TEXT_COLORS,
} from '@/lib/text-style'
import { AppHeader } from '@/components/app-header'
import { LayoutToolbar, PinyinToolbar, TextToolbar } from '@/components/toolbar'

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

  it('toggles bold, underline, dot, color, and highlight from AppHeader without dropping focus or selection', () => {
    act(() => {
      root.render(createElement(AppHeader))
    })

    const boldButton = container.querySelector(
      'button[aria-label="Bold"]',
    ) as HTMLButtonElement
    const underlineButton = container.querySelector(
      'button[aria-label="Underline"]',
    ) as HTMLButtonElement
    const dotButton = container.querySelector(
      'button[aria-label="Emphasis dot"]',
    ) as HTMLButtonElement
    const colorTrigger = container.querySelector(
      'button[aria-label="Text color"]',
    ) as HTMLButtonElement
    const highlightTrigger = container.querySelector(
      'button[aria-label="Highlight"]',
    ) as HTMLButtonElement
    expect(boldButton.title).toBe('Bold')
    expect(boldButton.getAttribute('aria-pressed')).toBe('false')
    expect(underlineButton.getAttribute('aria-pressed')).toBe('false')
    expect(dotButton.getAttribute('aria-pressed')).toBe('false')
    expect(colorTrigger.title).toBe('Text color')
    expect(highlightTrigger.title).toBe('Highlight')

    const mouseDown = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    })
    boldButton.dispatchEvent(mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)

    act(() => {
      boldButton.click()
      underlineButton.click()
      dotButton.click()
    })
    expect(currentStyles()).toEqual([
      { start: 0, end: 2, bold: true, underline: true, dot: true },
    ])
    expect(boldButton.getAttribute('aria-pressed')).toBe('true')
    expect(underlineButton.getAttribute('aria-pressed')).toBe('true')
    expect(dotButton.getAttribute('aria-pressed')).toBe('true')
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)

    // Opening color popover then highlight popover closes color popover
    act(() => {
      colorTrigger.click()
    })
    expect(container.querySelector('button[aria-label="Blue"]')).not.toBeNull()
    act(() => {
      highlightTrigger.click()
    })
    expect(container.querySelector('button[aria-label="Blue"]')).toBeNull()
    const yellowSwatch = container.querySelector(
      'button[aria-label="Yellow highlight"]',
    ) as HTMLButtonElement
    expect(yellowSwatch).not.toBeNull()
    expect(yellowSwatch.className).not.toContain('ring-2')
    expect(yellowSwatch.className).not.toContain('ring-offset')

    act(() => {
      yellowSwatch.click()
    })
    expect(currentStyles()).toEqual([
      {
        start: 0,
        end: 2,
        bold: true,
        underline: true,
        dot: true,
        highlight: 'yellow',
      },
    ])
    expect(
      container.querySelector('button[aria-label="Yellow highlight"]'),
    ).toBeNull()

    // Reopen highlight popover and verify active swatch renders checkmark without outer ring
    act(() => {
      highlightTrigger.click()
    })
    const activeYellow = container.querySelector(
      'button[aria-label="Yellow highlight"]',
    ) as HTMLButtonElement
    expect(activeYellow.getAttribute('aria-pressed')).toBe('true')
    expect(activeYellow.querySelector('svg')).not.toBeNull()
    expect(activeYellow.className).not.toContain('ring-2')

    const noHighlightSwatch = container.querySelector(
      'button[aria-label="No highlight"]',
    ) as HTMLButtonElement
    act(() => {
      noHighlightSwatch.click()
    })
    expect(currentStyles()).toEqual([
      { start: 0, end: 2, bold: true, underline: true, dot: true },
    ])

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
      {
        start: 0,
        end: 2,
        bold: true,
        underline: true,
        dot: true,
        color: 'blue',
      },
    ])
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)
    expect(container.querySelector('button[aria-label="Blue"]')).toBeNull()

    // Reopen color popover and verify active swatch shows checkmark, then clear back to default
    act(() => {
      colorTrigger.click()
    })
    const activeBlue = container.querySelector(
      'button[aria-label="Blue"]',
    ) as HTMLButtonElement
    expect(activeBlue.getAttribute('aria-pressed')).toBe('true')
    expect(activeBlue.querySelector('svg')).not.toBeNull()
    expect(activeBlue.className).not.toContain('ring-2')

    const defaultSwatch = container.querySelector(
      'button[aria-label="Default color"]',
    ) as HTMLButtonElement
    act(() => {
      defaultSwatch.click()
    })
    expect(currentStyles()).toEqual([
      { start: 0, end: 2, bold: true, underline: true, dot: true },
    ])
  })

  it('renders Format, Text color, and Highlight controls in TextToolbar with accessible state', () => {
    act(() => {
      root.render(createElement(TextToolbar))
    })

    const boldButton = container.querySelector(
      'button[aria-label="Bold"]',
    ) as HTMLButtonElement
    const underlineButton = container.querySelector(
      'button[aria-label="Underline"]',
    ) as HTMLButtonElement
    const dotButton = container.querySelector(
      'button[aria-label="Emphasis dot"]',
    ) as HTMLButtonElement
    const defaultSwatch = container.querySelector(
      'button[aria-label="Default color"]',
    ) as HTMLButtonElement
    const noHighlightSwatch = container.querySelector(
      'button[aria-label="No highlight"]',
    ) as HTMLButtonElement
    expect(boldButton).not.toBeNull()
    expect(underlineButton).not.toBeNull()
    expect(dotButton).not.toBeNull()
    expect(defaultSwatch.getAttribute('aria-pressed')).toBe('true')
    expect(defaultSwatch.querySelector('svg')).not.toBeNull()
    expect(defaultSwatch.className).not.toContain('ring-2')
    expect(noHighlightSwatch.getAttribute('aria-pressed')).toBe('true')
    expect(noHighlightSwatch.className).not.toContain('ring-2')

    for (const color of TEXT_COLORS) {
      const swatch = container.querySelector(
        `button[aria-label="${TEXT_COLOR_META[color].label}"]`,
      ) as HTMLButtonElement
      expect(swatch).not.toBeNull()
      expect(swatch.getAttribute('aria-pressed')).toBe('false')
      expect(swatch.className).not.toContain('ring-2')
    }

    for (const color of HIGHLIGHT_COLORS) {
      const swatch = container.querySelector(
        `button[aria-label="${HIGHLIGHT_COLOR_META[color].label} highlight"]`,
      ) as HTMLButtonElement
      expect(swatch).not.toBeNull()
      expect(swatch.getAttribute('aria-pressed')).toBe('false')
      expect(swatch.className).not.toContain('ring-2')
    }

    const mouseDown = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    })
    boldButton.dispatchEvent(mouseDown)
    expect(mouseDown.defaultPrevented).toBe(true)

    act(() => {
      boldButton.click()
      underlineButton.click()
      dotButton.click()
    })
    expect(currentStyles()).toEqual([
      { start: 0, end: 2, bold: true, underline: true, dot: true },
    ])
    expect(boldButton.getAttribute('aria-pressed')).toBe('true')
    expect(underlineButton.getAttribute('aria-pressed')).toBe('true')
    expect(dotButton.getAttribute('aria-pressed')).toBe('true')

    const greenSwatch = container.querySelector(
      'button[aria-label="Green"]',
    ) as HTMLButtonElement
    const purpleHighlight = container.querySelector(
      'button[aria-label="Purple highlight"]',
    ) as HTMLButtonElement
    act(() => {
      greenSwatch.click()
      purpleHighlight.click()
    })
    expect(currentStyles()).toEqual([
      {
        start: 0,
        end: 2,
        bold: true,
        underline: true,
        dot: true,
        color: 'green',
        highlight: 'purple',
      },
    ])
    expect(greenSwatch.getAttribute('aria-pressed')).toBe('true')
    expect(greenSwatch.querySelector('svg')).not.toBeNull()
    expect(defaultSwatch.getAttribute('aria-pressed')).toBe('false')
    expect(defaultSwatch.querySelector('svg')).toBeNull()
    expect(purpleHighlight.getAttribute('aria-pressed')).toBe('true')
    expect(purpleHighlight.querySelector('svg')).not.toBeNull()
    expect(noHighlightSwatch.getAttribute('aria-pressed')).toBe('false')
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)
  })

  it('uses consistent 52px setting rows and 32px control rows across Text, Pinyin, and Layout sections', () => {
    act(() => {
      root.render(
        createElement(
          'div',
          null,
          createElement(TextToolbar),
          createElement(PinyinToolbar),
          createElement(LayoutToolbar),
        ),
      )
    })

    const rows = Array.from(container.querySelectorAll('div.px-3\\.5.py-2\\.5'))
    expect(rows.length).toBeGreaterThanOrEqual(14)
    for (const row of rows) {
      expect(row.className).toContain('min-h-[52px]')
      expect(row.className).toContain('flex-col')
      expect(row.className).toContain('justify-center')
    }

    for (const label of ['Bold', 'Underline', 'Emphasis dot']) {
      const btn = container.querySelector(
        `button[aria-label="${label}"]`,
      ) as HTMLButtonElement
      expect(btn.className).toContain('size-8')
      expect(btn.className).toContain('rounded-lg')
      expect(btn.className).not.toContain('size-7')
    }

    const formatRow = container
      .querySelector('button[aria-label="Bold"]')!
      .closest('div.justify-between')!
    const colorRow = container
      .querySelector('[role="group"][aria-label="Text color"]')!
      .closest('div.justify-between')!
    const highlightRow = container
      .querySelector('[role="group"][aria-label="Highlight"]')!
      .closest('div.justify-between')!
    const wordGroupsRow = container
      .querySelector('#word-groups')!
      .closest('div.justify-between')!
    const dictionaryRow = container
      .querySelector('#dictionary')!
      .closest('div.justify-between')!

    for (const row of [
      formatRow,
      colorRow,
      highlightRow,
      wordGroupsRow,
      dictionaryRow,
    ]) {
      expect(row.className).toContain('min-h-8')
      expect(row.className).not.toContain('min-h-7')
    }

    const colorSwatches = container.querySelectorAll(
      '[role="group"][aria-label="Text color"] button',
    )
    const highlightSwatches = container.querySelectorAll(
      '[role="group"][aria-label="Highlight"] button',
    )
    expect(colorSwatches).toHaveLength(6)
    expect(highlightSwatches).toHaveLength(6)
    for (const swatch of [...colorSwatches, ...highlightSwatches]) {
      expect(swatch.className).toContain('size-6')
      expect(swatch.className).not.toContain('size-5')
    }
  })
})
