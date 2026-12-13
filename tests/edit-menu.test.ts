// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeEditMenuPosition,
  selectionViewportBounds,
} from '@/lib/edit-menu-layout'
import type {
  EditMenuLayoutInput,
  ViewportCamera,
} from '@/lib/edit-menu-layout'
import { spanRect } from '@/lib/geometry'
import type { WritingMode } from '@/lib/geometry'
import { buildLayout } from '@/lib/layout'
import { extractStyleRuns } from '@/lib/piece-table'
import type { PieceTable } from '@/lib/piece-table'
import { parseLexicon, useLexiconStore } from '@/lib/hsk'
import { useCameraStore } from '@/lib/stores/camera-store'
import { useCursorStore } from '@/lib/stores/cursor-store'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import type { DocumentStore } from '@/lib/stores/document-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { useUiStore } from '@/lib/stores/ui-store'
import {
  EditMenu,
  clearEditMenuInteracting,
  isEditMenuInteracting,
  markEditMenuInteracting,
  useEditMenuStore,
} from '@/components/edit-menu'
import {
  LONG_PRESS_MS,
  createTouchGestures,
  isNearCaret,
  selectWordAtCaret,
} from '@/components/touch-gestures'
import type { TouchActions } from '@/components/touch-gestures'

function baseInput(
  overrides: Partial<EditMenuLayoutInput> = {},
): EditMenuLayoutInput {
  return {
    target: { left: 160, right: 230, top: 300, bottom: 340 },
    viewport: { width: 390, height: 844 },
    keyboardHeight: 0,
    menuWidth: 220,
    menuHeight: 40,
    clearanceAbove: 32,
    clearanceBelow: 32,
    popoverAbove: false,
    ...overrides,
  }
}

describe('computeEditMenuPosition', () => {
  it('places the menu above the target by default with exact clearance', () => {
    const pos = computeEditMenuPosition(baseInput())
    expect(pos.placement).toBe('above')
    expect(pos.top).toBe(300 - 32 - 40)
    // Target center is 195, menuWidth is 220 -> left = 85, arrowLeft = 110.
    expect(pos.left).toBe(85)
    expect(pos.arrowLeft).toBe(110)
  })

  it('flips below when an active popover is positioned above the text', () => {
    const pos = computeEditMenuPosition(baseInput({ popoverAbove: true }))
    expect(pos.placement).toBe('below')
    expect(pos.top).toBe(340 + 32)
  })

  it('flips below when there is insufficient room above the target', () => {
    const pos = computeEditMenuPosition(
      baseInput({
        target: { left: 160, right: 230, top: 50, bottom: 90 },
      }),
    )
    expect(pos.placement).toBe('below')
    expect(pos.top).toBe(90 + 32)
  })

  it('stays above when keyboardHeight leaves no room below even if popoverAbove is true', () => {
    const pos = computeEditMenuPosition(
      baseInput({
        target: { left: 160, right: 230, top: 430, bottom: 470 },
        viewport: { width: 390, height: 844 },
        keyboardHeight: 340, // usableBottom = 504; 470 + 32 + 40 = 542 > 496
        popoverAbove: true,
      }),
    )
    expect(pos.placement).toBe('above')
    expect(pos.top).toBe(430 - 32 - 40)
  })

  it('clamps top inside the usable viewport above the keyboard when neither side fits', () => {
    // Huge selection covering almost the whole visible viewport above the keyboard.
    const pos = computeEditMenuPosition(
      baseInput({
        target: { left: 20, right: 370, top: 20, bottom: 480 },
        viewport: { width: 390, height: 844 },
        keyboardHeight: 340, // usableBottom = 504
        popoverAbove: false,
      }),
    )
    expect(pos.top).toBeGreaterThanOrEqual(8)
    expect(pos.top + 40).toBeLessThanOrEqual(844 - 340 - 8)

    const posWithPopover = computeEditMenuPosition(
      baseInput({
        target: { left: 20, right: 370, top: 20, bottom: 480 },
        viewport: { width: 390, height: 844 },
        keyboardHeight: 340,
        popoverAbove: true,
      }),
    )
    expect(posWithPopover.top).toBeGreaterThanOrEqual(8)
    expect(posWithPopover.top + 40).toBeLessThanOrEqual(844 - 340 - 8)
  })

  it('clamps horizontally using the real menuWidth and aligns arrowLeft to target center', () => {
    // Near left edge: targetCenterX = 35, menuWidth = 240.
    const leftEdge = computeEditMenuPosition(
      baseInput({
        target: { left: 25, right: 45, top: 300, bottom: 340 },
        viewport: { width: 390, height: 844 },
        menuWidth: 240,
      }),
    )
    expect(leftEdge.left).toBe(8)
    expect(leftEdge.arrowLeft).toBe(35 - 8)

    // Extreme left edge: arrow stays inset by 16px from rounded corner.
    const extremeLeft = computeEditMenuPosition(
      baseInput({
        target: { left: 2, right: 6, top: 300, bottom: 340 },
        viewport: { width: 390, height: 844 },
        menuWidth: 240,
      }),
    )
    expect(extremeLeft.left).toBe(8)
    expect(extremeLeft.arrowLeft).toBe(16)

    // Near right edge: targetCenterX = 360, menuWidth = 240 -> maxLeft = 390 - 240 - 8 = 142.
    const rightEdge = computeEditMenuPosition(
      baseInput({
        target: { left: 350, right: 370, top: 300, bottom: 340 },
        viewport: { width: 390, height: 844 },
        menuWidth: 240,
      }),
    )
    expect(rightEdge.left).toBe(142)
    expect(rightEdge.arrowLeft).toBe(360 - 142)

    // Extreme right edge: arrow stays inset by 16px from right rounded corner.
    const extremeRight = computeEditMenuPosition(
      baseInput({
        target: { left: 384, right: 388, top: 300, bottom: 340 },
        viewport: { width: 390, height: 844 },
        menuWidth: 240,
      }),
    )
    expect(extremeRight.left).toBe(142)
    expect(extremeRight.arrowLeft).toBe(240 - 16)
  })

  it('respects smaller caret clearance vs larger handle clearance', () => {
    const caret = computeEditMenuPosition(
      baseInput({ clearanceAbove: 14, clearanceBelow: 14 }),
    )
    const selection = computeEditMenuPosition(
      baseInput({ clearanceAbove: 32, clearanceBelow: 32 }),
    )
    expect(300 - (caret.top + 40)).toBe(14)
    expect(300 - (selection.top + 40)).toBe(32)
  })

  it('respects topInset for a visible floating mobile header and reclaims space when hidden', () => {
    // Target at top=100: above position = 100 - 32 - 40 = 28.
    // Without topInset (chrome hidden), 28 >= 8 so it places above.
    const withoutInset = computeEditMenuPosition(
      baseInput({
        target: { left: 160, right: 230, top: 100, bottom: 140 },
        topInset: 0,
      }),
    )
    expect(withoutInset.placement).toBe('above')
    expect(withoutInset.top).toBe(28)

    // With topInset=48 (floating header visible), minTop = 56 > 28, so it flips below.
    const withInset = computeEditMenuPosition(
      baseInput({
        target: { left: 160, right: 230, top: 100, bottom: 140 },
        topInset: 48,
      }),
    )
    expect(withInset.placement).toBe('below')
    expect(withInset.top).toBe(140 + 32)

    // When neither side fits (large selection + keyboard), top clamps to EDGE_MARGIN + topInset.
    const clamped = computeEditMenuPosition(
      baseInput({
        target: { left: 20, right: 370, top: 20, bottom: 480 },
        viewport: { width: 390, height: 844 },
        keyboardHeight: 340,
        topInset: 48,
      }),
    )
    expect(clamped.top).toBeGreaterThanOrEqual(8 + 48)
  })
})

function pieceTable(text: string): PieceTable {
  return {
    original: text,
    add: '',
    pieces: text.length
      ? [{ buffer: 'original', start: 0, length: text.length }]
      : [],
  }
}

function makeDoc(writingMode: WritingMode, columns = 4): DocumentStore {
  useDocumentStore.setState({
    ...defaultDocumentState(),
    writingMode,
    columns,
    mmX: 4,
    mmY: 4,
  })
  return useDocumentStore.getState()
}

describe('selectionViewportBounds', () => {
  const camera: ViewportCamera = {
    x: 20,
    y: 30,
    zoom: 1.5,
    viewport: { width: 800, height: 1000 },
  }

  it('computes exact bounds for a single-line horizontal selection', () => {
    const doc = makeDoc('horizontal-ltr', 6)
    const layout = buildLayout(pieceTable('你好世界测试'), 6)
    const bounds = selectionViewportBounds(doc, layout, camera, {
      start: { index: 1, virtual: 0, affinity: 'downstream' },
      end: { index: 4, virtual: 0, affinity: 'upstream' },
    })
    const expected = spanRect(doc, 0, 1, 3)
    expect(bounds.left).toBeCloseTo(
      expected.x * doc.mmX * camera.zoom + camera.x,
    )
    expect(bounds.right).toBeCloseTo(
      (expected.x + expected.width) * doc.mmX * camera.zoom + camera.x,
    )
    expect(bounds.top).toBeCloseTo(
      expected.y * doc.mmY * camera.zoom + camera.y,
    )
    expect(bounds.bottom).toBeCloseTo(
      (expected.y + expected.height) * doc.mmY * camera.zoom + camera.y,
    )
  })

  it.each<WritingMode>(['horizontal-ltr', 'horizontal-rtl'])(
    'covers full wrapped row widths on multi-line %s selection',
    (writingMode) => {
      const doc = makeDoc(writingMode, 4)
      const layout = buildLayout(pieceTable('abcdefgh'), 4)
      // Select "cdef": row 0 cols 2..3 and row 1 cols 0..1.
      // Start and end carets both sit at col 2, so caret-only bounds would have ~0 width.
      const bounds = selectionViewportBounds(doc, layout, camera, {
        start: { index: 2, virtual: 0, affinity: 'downstream' },
        end: { index: 6, virtual: 0, affinity: 'upstream' },
      })
      const row0 = spanRect(doc, 0, 2, 3)
      const row1 = spanRect(doc, 1, 0, 1)
      const expectedLeft =
        Math.min(row0.x, row1.x) * doc.mmX * camera.zoom + camera.x
      const expectedRight =
        Math.max(row0.x + row0.width, row1.x + row1.width) *
          doc.mmX *
          camera.zoom +
        camera.x
      const expectedTop =
        Math.min(row0.y, row1.y) * doc.mmY * camera.zoom + camera.y
      const expectedBottom =
        Math.max(row0.y + row0.height, row1.y + row1.height) *
          doc.mmY *
          camera.zoom +
        camera.y

      expect(bounds.left).toBeCloseTo(expectedLeft)
      expect(bounds.right).toBeCloseTo(expectedRight)
      expect(bounds.top).toBeCloseTo(expectedTop)
      expect(bounds.bottom).toBeCloseTo(expectedBottom)
      expect(bounds.right - bounds.left).toBeGreaterThan(100)
    },
  )

  it.each<WritingMode>(['vertical-rl', 'vertical-lr'])(
    'covers full wrapped column heights and both columns on multi-column %s selection',
    (writingMode) => {
      const doc = makeDoc(writingMode, 4)
      const layout = buildLayout(pieceTable('abcdefgh'), 4)
      // Select "cdef": col 0 slots 2..3 and col 1 slots 0..1.
      const bounds = selectionViewportBounds(doc, layout, camera, {
        start: { index: 2, virtual: 0, affinity: 'downstream' },
        end: { index: 6, virtual: 0, affinity: 'upstream' },
      })
      const col0 = spanRect(doc, 0, 2, 3)
      const col1 = spanRect(doc, 1, 0, 1)
      const expectedLeft =
        Math.min(col0.x, col1.x) * doc.mmX * camera.zoom + camera.x
      const expectedRight =
        Math.max(col0.x + col0.width, col1.x + col1.width) *
          doc.mmX *
          camera.zoom +
        camera.x
      const expectedTop =
        Math.min(col0.y, col1.y) * doc.mmY * camera.zoom + camera.y
      const expectedBottom =
        Math.max(col0.y + col0.height, col1.y + col1.height) *
          doc.mmY *
          camera.zoom +
        camera.y

      expect(bounds.left).toBeCloseTo(expectedLeft)
      expect(bounds.right).toBeCloseTo(expectedRight)
      expect(bounds.top).toBeCloseTo(expectedTop)
      expect(bounds.bottom).toBeCloseTo(expectedBottom)
      expect(bounds.bottom - bounds.top).toBeGreaterThan(100)
    },
  )
})

function loadDoc(text: string) {
  if (!useProjectsStore.getState().getActiveProject().id) {
    useProjectsStore.getState().addProject()
  }
  useProjectsStore.getState().setActiveProjectAttribute({
    pt: pieceTable(text),
  })
  useDocumentStore.setState({ ...defaultDocumentState(), columns: 20 })
  useCursorStore.getState().reset()
  useCursorStore.getState().setFocused(false)
  useEditMenuStore.getState().hide()
  useReadingsStore.getState().setPicking(null)
  useRevealStore.getState().setHovered(null, false, false)
  useTranslateStore.setState({ translate: false, current: null })
}

function makeCell(index: number, withPinyin = false) {
  const cell = document.createElement('div')
  cell.dataset.index = String(index)
  if (withPinyin) {
    const pinyin = document.createElement('span')
    pinyin.dataset.pinyin = ''
    pinyin.dataset.index = String(index)
    cell.appendChild(pinyin)
    return pinyin
  }
  return cell
}

function mountCursorRect(rect: {
  left: number
  top: number
  width: number
  height: number
}) {
  const el = document.createElement('div')
  el.id = 'cursor'
  el.getBoundingClientRect = () =>
    ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    }) as DOMRect
  document.body.appendChild(el)
  return el
}

function dispatchPointer(
  type: 'pointermove' | 'pointerup' | 'pointercancel',
  init: { pointerId: number; clientX: number; clientY: number },
) {
  const ev = new Event(type) as PointerEvent
  Object.defineProperty(ev, 'pointerId', { value: init.pointerId })
  Object.defineProperty(ev, 'clientX', { value: init.clientX })
  Object.defineProperty(ev, 'clientY', { value: init.clientY })
  window.dispatchEvent(ev)
}

describe('touch gestures and caret selection helpers', () => {
  let now = 1000
  let actions: {
    [K in keyof TouchActions]: ReturnType<typeof vi.fn<TouchActions[K]>>
  }

  beforeEach(() => {
    vi.useFakeTimers()
    now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    document.body.innerHTML = ''
    loadDoc('你好世界。再见朋友。')
    actions = {
      followPointer: vi.fn<TouchActions['followPointer']>(),
      followCaret: vi.fn<TouchActions['followCaret']>(),
      placeCaret: vi.fn<TouchActions['placeCaret']>(),
      closeKeyboard: vi.fn<TouchActions['closeKeyboard']>(),
      setKeepKeyboardClosed: vi.fn<TouchActions['setKeepKeyboardClosed']>(),
      suppressNextClick: vi.fn<TouchActions['suppressNextClick']>(),
    }
  })

  afterEach(() => {
    useLexiconStore.setState({ lexicon: undefined })
    vi.restoreAllMocks()
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  it('detects proximity to both horizontal and vertical #cursor rects', () => {
    expect(isNearCaret(100, 100)).toBe(false)

    // Horizontal caret: tall thin bar.
    mountCursorRect({ left: 100, top: 80, width: 2, height: 40 })
    expect(isNearCaret(110, 118)).toBe(true)
    expect(isNearCaret(140, 100)).toBe(false)

    // Vertical caret: wide flat bar.
    document.body.innerHTML = ''
    mountCursorRect({ left: 80, top: 100, width: 40, height: 2 })
    expect(isNearCaret(118, 115)).toBe(true)
    expect(isNearCaret(100, 140)).toBe(false)
  })

  it('single tap near visible focused caret toggles caret EditMenu without moving caret', () => {
    mountCursorRect({ left: 100, top: 100, width: 2, height: 36 })
    useCursorStore.getState().setFocused(true)
    const gestures = createTouchGestures(() => actions)
    const target = makeCell(1)

    // First tap: opens caret menu.
    gestures.handlePointerDown(
      { pointerId: 1, clientX: 105, clientY: 115, target },
      false,
    )
    dispatchPointer('pointerup', { pointerId: 1, clientX: 105, clientY: 115 })

    expect(useEditMenuStore.getState().mode).toBe('caret')
    expect(actions.placeCaret).not.toHaveBeenCalled()
    expect(actions.suppressNextClick).toHaveBeenCalledTimes(1)

    // Second tap after multi-tap window: toggles menu closed (stays hidden).
    now += 500
    useEditMenuStore.getState().hide()
    gestures.handlePointerDown(
      { pointerId: 2, clientX: 105, clientY: 115, target },
      true,
    )
    dispatchPointer('pointerup', { pointerId: 2, clientX: 105, clientY: 115 })

    expect(useEditMenuStore.getState().mode).toBe('closed')
    expect(actions.placeCaret).not.toHaveBeenCalled()
  })

  it('single tap inside active touch selection toggles selection menu and preserves keyboard state', () => {
    const gestures = createTouchGestures(() => actions)
    useCursorStore.getState().selectRange(0, 2, false)
    useCursorStore.getState().setTouchSelection(true)
    useCursorStore.getState().setFocused(false)
    const target = makeCell(1)

    // Tap when menu was closed -> opens selection menu, keeps keyboard closed.
    gestures.handlePointerDown(
      { pointerId: 1, clientX: 50, clientY: 50, target },
      false,
    )
    dispatchPointer('pointerup', { pointerId: 1, clientX: 50, clientY: 50 })

    expect(useEditMenuStore.getState().mode).toBe('selection')
    expect(useCursorStore.getState().getSelection()?.start.index).toBe(0)
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)
    expect(actions.setKeepKeyboardClosed).toHaveBeenLastCalledWith(true)

    // Tap when menu was already open (after multi-tap window) -> stays hidden.
    now += 500
    useEditMenuStore.getState().hide()
    gestures.handlePointerDown(
      { pointerId: 2, clientX: 50, clientY: 50, target },
      true,
    )
    dispatchPointer('pointerup', { pointerId: 2, clientX: 50, clientY: 50 })

    expect(useEditMenuStore.getState().mode).toBe('closed')
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)
  })

  it('double tap selects word and triple tap selects sentence, closing keyboard in reading mode', () => {
    const gestures = createTouchGestures(() => actions)
    const target = makeCell(1) // '好' inside '你好' inside '你好世界。'
    useCursorStore.getState().setFocused(false)

    // Tap 1 (reading mode: keyboard closed before tap 1)
    gestures.handlePointerDown(
      { pointerId: 1, clientX: 60, clientY: 60, target },
      false,
    )
    dispatchPointer('pointerup', { pointerId: 1, clientX: 60, clientY: 60 })
    expect(actions.placeCaret).toHaveBeenCalledTimes(1)

    // Simulate tap 1's click briefly focusing the keyboard before tap 2 arrives.
    useCursorStore.getState().setFocused(true)

    // Tap 2 -> selects word ('你好', 0..2) and closes keyboard because reading mode.
    now += 150
    gestures.handlePointerDown(
      { pointerId: 2, clientX: 62, clientY: 61, target },
      false,
    )
    dispatchPointer('pointerup', { pointerId: 2, clientX: 62, clientY: 61 })

    let sel = useCursorStore.getState().getSelection()
    expect(sel?.start.index).toBe(0)
    expect(sel?.end.index).toBe(2)
    expect(useCursorStore.getState().touchSelection).toBe(true)
    expect(useEditMenuStore.getState().mode).toBe('selection')
    expect(actions.closeKeyboard).toHaveBeenCalledTimes(1)
    expect(actions.setKeepKeyboardClosed).toHaveBeenLastCalledWith(true)

    // Tap 3 -> selects sentence ('你好世界。', 0..5) and keeps keyboard closed.
    now += 150
    gestures.handlePointerDown(
      { pointerId: 3, clientX: 61, clientY: 60, target },
      true,
    )
    dispatchPointer('pointerup', { pointerId: 3, clientX: 61, clientY: 60 })

    sel = useCursorStore.getState().getSelection()
    expect(sel?.start.index).toBe(0)
    expect(sel?.end.index).toBe(5)
    expect(useEditMenuStore.getState().mode).toBe('selection')
    expect(actions.closeKeyboard).toHaveBeenCalledTimes(2)
    expect(actions.setKeepKeyboardClosed).toHaveBeenLastCalledWith(true)
  })

  it('double tap and triple tap keep keyboard open when editing (focused before tap 1)', () => {
    const gestures = createTouchGestures(() => actions)
    const target = makeCell(1)
    useCursorStore.getState().setFocused(true)

    // Tap 1
    gestures.handlePointerDown(
      { pointerId: 1, clientX: 60, clientY: 60, target },
      false,
    )
    dispatchPointer('pointerup', { pointerId: 1, clientX: 60, clientY: 60 })

    // Tap 2 -> word selected, keyboard stays open
    now += 150
    gestures.handlePointerDown(
      { pointerId: 2, clientX: 60, clientY: 60, target },
      false,
    )
    dispatchPointer('pointerup', { pointerId: 2, clientX: 60, clientY: 60 })

    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)
    expect(actions.closeKeyboard).not.toHaveBeenCalled()
    expect(actions.setKeepKeyboardClosed).toHaveBeenLastCalledWith(false)

    // Tap 3 -> sentence selected, keyboard stays open
    now += 150
    gestures.handlePointerDown(
      { pointerId: 3, clientX: 60, clientY: 60, target },
      true,
    )
    dispatchPointer('pointerup', { pointerId: 3, clientX: 60, clientY: 60 })

    expect(useCursorStore.getState().getSelection()?.end.index).toBe(5)
    expect(actions.closeKeyboard).not.toHaveBeenCalled()
    expect(actions.setKeepKeyboardClosed).toHaveBeenLastCalledWith(false)
  })

  it('long press selects word and follows pointer in reading mode', () => {
    const gestures = createTouchGestures(() => actions)
    const target = makeCell(2) // '世' inside '世界'
    useCursorStore.getState().setFocused(false)

    gestures.handlePointerDown(
      { pointerId: 7, clientX: 80, clientY: 90, target },
      false,
    )
    vi.advanceTimersByTime(LONG_PRESS_MS)

    expect(actions.closeKeyboard).toHaveBeenCalledTimes(1)
    expect(actions.setKeepKeyboardClosed).toHaveBeenLastCalledWith(true)
    expect(actions.followPointer).toHaveBeenCalledWith(7, [2, 4])
    expect(actions.followCaret).not.toHaveBeenCalled()
    expect(useCursorStore.getState().getSelection()?.start.index).toBe(2)
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(4)
    expect(useCursorStore.getState().touchSelection).toBe(true)
  })

  it('long press enters caret-drag mode and keeps keyboard open in editing mode', () => {
    const gestures = createTouchGestures(() => actions)
    const target = makeCell(2)
    useCursorStore.getState().setFocused(true)

    gestures.handlePointerDown(
      { pointerId: 9, clientX: 80, clientY: 90, target },
      false,
    )
    vi.advanceTimersByTime(LONG_PRESS_MS)

    expect(actions.followCaret).toHaveBeenCalledWith(9, 80, 90)
    expect(actions.followPointer).not.toHaveBeenCalled()
    expect(actions.closeKeyboard).not.toHaveBeenCalled()
    expect(actions.setKeepKeyboardClosed).toHaveBeenLastCalledWith(false)
  })

  it('single tap on pinyin opens ReadingPicker and keeps keyboard closed', () => {
    useLexiconStore.setState({ lexicon: parseLexicon('你好\tnǐ hǎo\t1') })
    const gestures = createTouchGestures(() => actions)
    const target = makeCell(0, true)

    gestures.handlePointerDown(
      { pointerId: 3, clientX: 20, clientY: 20, target },
      false,
    )
    dispatchPointer('pointerup', { pointerId: 3, clientX: 20, clientY: 20 })

    expect(useReadingsStore.getState().picking).toBe(0)
    expect(useRevealStore.getState().hovered).toBe(0)
    expect(useRevealStore.getState().onPinyin).toBe(true)
    expect(actions.setKeepKeyboardClosed).toHaveBeenLastCalledWith(true)
    expect(actions.placeCaret).not.toHaveBeenCalled()
  })

  it('selectWordAtCaret selects the adjacent word and switches EditMenu to selection mode', () => {
    loadDoc('你好 世界')
    useCursorStore.getState().setCursor({
      index: 2, // right after '你好', before space
      virtual: 0,
      affinity: 'upstream',
    })
    useCursorStore.getState().setFocused(true)
    useEditMenuStore.getState().openCaret()

    expect(selectWordAtCaret()).toBe(true)
    const sel = useCursorStore.getState().getSelection()
    expect(sel?.start.index).toBe(0)
    expect(sel?.end.index).toBe(2)
    expect(useCursorStore.getState().touchSelection).toBe(true)
    expect(useEditMenuStore.getState().mode).toBe('selection')
    expect(useCursorStore.getState().focused).toBe(true)

    // Empty document has no selectable word.
    loadDoc('')
    expect(selectWordAtCaret()).toBe(false)
  })

  it('ignores a second finger landing after the first finger started panning (pinch)', () => {
    const gestures = createTouchGestures(() => actions)
    const target = makeCell(1)
    useCursorStore.getState().setFocused(true)

    // Finger 1 starts panning past TOUCH_SLOP (which cancels press).
    gestures.handlePointerDown(
      { pointerId: 1, clientX: 50, clientY: 50, target },
      false,
    )
    dispatchPointer('pointermove', { pointerId: 1, clientX: 80, clientY: 50 })

    // Finger 2 lands mid-pinch and holds past LONG_PRESS_MS, then lifts.
    gestures.handlePointerDown(
      { pointerId: 2, clientX: 140, clientY: 50, target },
      false,
    )
    vi.advanceTimersByTime(LONG_PRESS_MS + 50)
    dispatchPointer('pointerup', { pointerId: 2, clientX: 140, clientY: 50 })
    dispatchPointer('pointerup', { pointerId: 1, clientX: 90, clientY: 50 })

    expect(actions.followCaret).not.toHaveBeenCalled()
    expect(actions.followPointer).not.toHaveBeenCalled()
    expect(actions.placeCaret).not.toHaveBeenCalled()
  })

  it('tracks edit-menu interaction window so an iOS blur before click does not dismiss caret menu', () => {
    clearEditMenuInteracting()
    expect(isEditMenuInteracting()).toBe(false)

    markEditMenuInteracting()
    expect(isEditMenuInteracting()).toBe(true)

    // Safety timer clears interaction if click never arrives.
    vi.advanceTimersByTime(650)
    expect(isEditMenuInteracting()).toBe(false)

    // Explicit clear resets immediately on click.
    markEditMenuInteracting()
    clearEditMenuInteracting()
    expect(isEditMenuInteracting()).toBe(false)
  })

  it('does not auto-translate on touch double-tap, triple-tap, or selectWordAtCaret when translate is enabled', () => {
    const originalTranslateSelection =
      useTranslateStore.getState().translateSelection
    const translateSelection = vi.fn()
    useTranslateStore.setState({ translate: true, translateSelection })

    try {
      const gestures = createTouchGestures(() => actions)
      const target = makeCell(1)

      // Tap 1
      gestures.handlePointerDown(
        { pointerId: 1, clientX: 60, clientY: 60, target },
        false,
      )
      dispatchPointer('pointerup', { pointerId: 1, clientX: 60, clientY: 60 })

      // Tap 2 -> word selection
      now += 150
      gestures.handlePointerDown(
        { pointerId: 2, clientX: 60, clientY: 60, target },
        false,
      )
      dispatchPointer('pointerup', { pointerId: 2, clientX: 60, clientY: 60 })
      expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)
      expect(useEditMenuStore.getState().mode).toBe('selection')
      expect(translateSelection).not.toHaveBeenCalled()

      // Tap 3 -> sentence selection
      now += 150
      gestures.handlePointerDown(
        { pointerId: 3, clientX: 60, clientY: 60, target },
        true,
      )
      dispatchPointer('pointerup', { pointerId: 3, clientX: 60, clientY: 60 })
      expect(useCursorStore.getState().getSelection()?.end.index).toBe(5)
      expect(useEditMenuStore.getState().mode).toBe('selection')
      expect(translateSelection).not.toHaveBeenCalled()

      // Caret menu Select action
      useCursorStore.getState().resetSelection()
      useCursorStore.getState().setCursor({
        index: 1,
        virtual: 0,
        affinity: 'downstream',
      })
      expect(selectWordAtCaret()).toBe(true)
      expect(useEditMenuStore.getState().mode).toBe('selection')
      expect(translateSelection).not.toHaveBeenCalled()
    } finally {
      useTranslateStore.setState({
        translateSelection: originalTranslateSelection,
      })
    }
  })
})

describe('EditMenu selection actions', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let originalTranslateSelection: () => void
  let translateSpy: ReturnType<typeof vi.fn<() => void>>

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    originalTranslateSelection = useTranslateStore.getState().translateSelection
    translateSpy = vi.fn<() => void>()

    loadDoc('你好世界。')
    useCameraStore.setState({
      x: 20,
      y: 20,
      zoom: 1,
      viewport: { width: 390, height: 844 },
      keyboardHeight: 0,
    })
    useUiStore.setState({ dictionary: true })
    useRevealStore.getState().setLookUp(null)
    useTranslateStore.setState({
      translate: true,
      current: null,
      translateSelection: translateSpy,
    })
    useCursorStore.getState().selectRange(0, 2, false)
    useCursorStore.getState().setTouchSelection(true)
    useEditMenuStore.getState().openSelection()

    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    useTranslateStore.setState({
      translateSelection: originalTranslateSelection,
    })
    useRevealStore.getState().setLookUp(null)
    document.body.innerHTML = ''
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false
  })

  const renderMenu = () => {
    act(() => {
      root.render(createElement(EditMenu))
    })
  }

  const buttonLabels = () =>
    Array.from(container.querySelectorAll('button')).map((b) => b.textContent)

  it('orders Translate alongside Dictionary and hides Translate when disabled', () => {
    renderMenu()
    expect(buttonLabels()).toEqual([
      'Cut',
      'Copy',
      'Paste',
      'Bold',
      'Underline',
      'Dot',
      'Color',
      'Highlight',
      'Translate',
      'Dictionary',
      'Select All',
    ])

    act(() => {
      useTranslateStore.setState({ translate: false })
    })
    expect(buttonLabels()).toEqual([
      'Cut',
      'Copy',
      'Paste',
      'Bold',
      'Underline',
      'Dot',
      'Color',
      'Highlight',
      'Dictionary',
      'Select All',
    ])
  })

  it('toggles Bold from the selection pill while keeping selection and menu active', () => {
    renderMenu()
    const boldButton = () =>
      Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent === 'Bold',
      )!

    expect(boldButton().getAttribute('aria-pressed')).toBe('false')

    act(() => {
      boldButton().click()
    })
    expect(
      extractStyleRuns(useProjectsStore.getState().getActiveProject().pt),
    ).toEqual([{ start: 0, end: 2, bold: true }])
    expect(boldButton().getAttribute('aria-pressed')).toBe('true')
    expect(useEditMenuStore.getState().mode).toBe('selection')
    expect(useCursorStore.getState().getSelection()?.start.index).toBe(0)
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)

    act(() => {
      boldButton().click()
    })
    expect(
      extractStyleRuns(useProjectsStore.getState().getActiveProject().pt),
    ).toEqual([])
    expect(boldButton().getAttribute('aria-pressed')).toBe('false')
  })

  it('toggles the Color swatch bar, applies and clears colors without dropping selection, and returns via Back', () => {
    renderMenu()
    const colorButton = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Color',
    )!

    act(() => {
      colorButton.click()
    })

    const backButton = container.querySelector(
      'button[aria-label="Back"]',
    ) as HTMLButtonElement
    const redButton = container.querySelector(
      'button[aria-label="Red"]',
    ) as HTMLButtonElement
    const defaultButton = container.querySelector(
      'button[aria-label="Default color"]',
    ) as HTMLButtonElement
    expect(backButton).not.toBeNull()
    expect(redButton).not.toBeNull()
    expect(defaultButton).not.toBeNull()

    act(() => {
      redButton.click()
    })
    expect(
      extractStyleRuns(useProjectsStore.getState().getActiveProject().pt),
    ).toEqual([{ start: 0, end: 2, color: 'red' }])
    expect(redButton.getAttribute('aria-pressed')).toBe('true')
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)

    act(() => {
      defaultButton.click()
    })
    expect(
      extractStyleRuns(useProjectsStore.getState().getActiveProject().pt),
    ).toEqual([])
    expect(defaultButton.getAttribute('aria-pressed')).toBe('true')

    act(() => {
      backButton.click()
    })
    expect(buttonLabels()).toContain('Bold')
    expect(buttonLabels()).toContain('Color')
  })

  it('toggles Underline, Dot, and Highlight swatch bar while keeping selection active', () => {
    renderMenu()
    const findButton = (label: string) =>
      Array.from(container.querySelectorAll('button')).find(
        (b) => b.textContent === label,
      )!

    act(() => {
      findButton('Underline').click()
      findButton('Dot').click()
    })
    expect(
      extractStyleRuns(useProjectsStore.getState().getActiveProject().pt),
    ).toEqual([{ start: 0, end: 2, underline: true, dot: true }])
    expect(findButton('Underline').getAttribute('aria-pressed')).toBe('true')
    expect(findButton('Dot').getAttribute('aria-pressed')).toBe('true')
    expect(useEditMenuStore.getState().mode).toBe('selection')
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)

    act(() => {
      findButton('Highlight').click()
    })
    const backButton = container.querySelector(
      'button[aria-label="Back"]',
    ) as HTMLButtonElement
    const yellowButton = container.querySelector(
      'button[aria-label="Yellow highlight"]',
    ) as HTMLButtonElement
    const noHighlightButton = container.querySelector(
      'button[aria-label="No highlight"]',
    ) as HTMLButtonElement
    expect(backButton).not.toBeNull()
    expect(yellowButton).not.toBeNull()
    expect(yellowButton.className).not.toContain('ring-2')
    expect(noHighlightButton.getAttribute('aria-pressed')).toBe('true')

    act(() => {
      yellowButton.click()
    })
    expect(
      extractStyleRuns(useProjectsStore.getState().getActiveProject().pt),
    ).toEqual([
      { start: 0, end: 2, underline: true, dot: true, highlight: 'yellow' },
    ])
    expect(yellowButton.getAttribute('aria-pressed')).toBe('true')
    expect(yellowButton.querySelector('svg')).not.toBeNull()
    expect(useCursorStore.getState().getSelection()?.end.index).toBe(2)

    act(() => {
      noHighlightButton.click()
    })
    expect(
      extractStyleRuns(useProjectsStore.getState().getActiveProject().pt),
    ).toEqual([{ start: 0, end: 2, underline: true, dot: true }])
    expect(noHighlightButton.getAttribute('aria-pressed')).toBe('true')

    act(() => {
      backButton.click()
    })
    expect(buttonLabels()).toContain('Underline')
    expect(buttonLabels()).toContain('Dot')
    expect(buttonLabels()).toContain('Highlight')
  })

  it('Translate action hides menu, clears prior lookup, blurs textarea, and triggers translation', () => {
    useRevealStore.getState().setLookUp({ start: 0, end: 2 })
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.focus()
    expect(document.activeElement).toBe(textarea)

    renderMenu()
    const button = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Translate',
    )
    expect(button).toBeDefined()

    act(() => {
      button!.click()
    })

    expect(useEditMenuStore.getState().mode).toBe('closed')
    expect(useRevealStore.getState().lookUp).toBeNull()
    expect(document.activeElement).not.toBe(textarea)
    expect(translateSpy).toHaveBeenCalledTimes(1)
  })

  it('Dictionary action hides menu, blurs textarea, and sets lookup on the selection', () => {
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.focus()
    expect(document.activeElement).toBe(textarea)

    renderMenu()
    const button = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent === 'Dictionary',
    )
    expect(button).toBeDefined()

    act(() => {
      button!.click()
    })

    expect(useEditMenuStore.getState().mode).toBe('closed')
    expect(document.activeElement).not.toBe(textarea)
    expect(useRevealStore.getState().lookUp).toEqual({ start: 0, end: 2 })
  })
})
