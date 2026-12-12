import { currentLayout, useCursorStore } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { usePieceTableStore } from '@/lib/stores/piece-table-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { hitTest } from '@/lib/geometry'
import { useCameraStore } from '@/lib/stores/camera-store'
import { cn } from '@/lib/utils'
import { gridToPosition } from '@/lib/layout'
import { SelectionHandles } from './selection-handles'
import { EditMenu, useEditMenuStore } from './edit-menu'
import {
  HiddenInput,
  handleEditorKeyDown,
  inputTouchedRecently,
  moveIMEInputToCursor,
  onCaretTarget,
} from './hidden-input'
import {
  pinyinAt,
  useDrawerTap,
  useTouchGestures,
  wordRange,
} from './touch-gestures'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useUiStore } from '@/lib/stores/ui-store'
import React, { Fragment, useCallback, useEffect, useRef } from 'react'

const clamp = (val: number, min: number, max: number) =>
  Math.min(Math.max(val, min), max)

// The caret position (absolute row and col) for a point on a page's grid
const getRowColFromCoords = (
  x: number,
  y: number,
  pageIndex: number,
  pageRect: DOMRect,
): { row: number; col: number } => {
  const document = useDocumentStore.getState()
  const rowsCount = currentLayout().lines.length
  const linesPerPage = document.linesPerPage()

  // px -> mm at the current zoom
  const zoom = useCameraStore.getState().zoom
  const { line, slot } = hitTest(
    document,
    document.columns,
    (x - pageRect.left) / (document.mmX * zoom),
    (y - pageRect.top) / (document.mmY * zoom),
  )
  // points outside the page snap to its first/last line
  const lineInPage = clamp(line, 0, linesPerPage - 1)

  return {
    row: clamp(pageIndex * linesPerPage + lineInPage, 0, rowsCount - 1),
    col: slot,
  }
}

// The page whose grid is closest to `y` (pages are stacked vertically)
const findNearestPage = (viewportEl: HTMLElement, y: number) => {
  let nearest: { pageIndex: number; gridRect: DOMRect } | null = null
  let nearestDistance = Infinity
  for (const pageEl of viewportEl.querySelectorAll<HTMLElement>(
    '[data-page]',
  )) {
    const gridEl = pageEl.querySelector('[data-grid]')
    if (!gridEl) continue
    const gridRect = gridEl.getBoundingClientRect()
    const distance =
      y < gridRect.top
        ? gridRect.top - y
        : y > gridRect.bottom
          ? y - gridRect.bottom
          : 0
    if (distance < nearestDistance) {
      nearestDistance = distance
      nearest = {
        pageIndex: parseInt(pageEl.dataset.page ?? '0', 10),
        gridRect,
      }
    }
  }
  return nearest
}

interface EditorProps {
  children: React.ReactNode
  // the canvas the pages are drawn on
  viewportRef: React.RefObject<HTMLDivElement | null>
  className?: string
}
export const Editor: React.FC<EditorProps> = (props) => {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const isSelectingRef = useRef(false)

  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const autoPanRef = useRef<number | null>(null)
  const lastPanTimeRef = useRef<number | null>(null)
  // the word a finger long pressed, which its selection grows from a word at
  // a time (so it doesn't shrink as the finger wobbles)
  const wordAnchorRef = useRef<[number, number] | null>(null)

  // the caret position (absolute offset) for a point, on the nearest page
  const indexAtPoint = useCallback((x: number, y: number) => {
    const viewportEl = props.viewportRef.current
    const page = viewportEl && findNearestPage(viewportEl, y)
    if (!page) return null
    const { row, col } = getRowColFromCoords(
      x,
      y,
      page.pageIndex,
      page.gridRect,
    )
    return gridToPosition(currentLayout(), row, col).index
  }, [])

  // extends the selection to the point under the pointer, using the nearest
  // page so the selection keeps tracking when the pointer leaves the pages
  const selectToPointer = useCallback(() => {
    const pointer = pointerRef.current
    const viewportEl = props.viewportRef.current
    if (!pointer || !viewportEl) return
    const anchor = wordAnchorRef.current
    if (anchor) {
      const index = indexAtPoint(pointer.x, pointer.y)
      if (index === null) return
      let [start, end] = anchor
      if (index > end) end = wordRange(index - 1)[1]
      else if (index < start) start = wordRange(index)[0]
      useCursorStore.getState().selectRange(start, end, false)
      return
    }

    const page = findNearestPage(viewportEl, pointer.y)
    if (!page) return

    const { row, col } = getRowColFromCoords(
      pointer.x,
      pointer.y,
      page.pageIndex,
      page.gridRect,
    )
    // the drag controls panning, so don't pan the caret into view
    useCursorStore.getState().setCursorByRowCol(row, col, false)
    useCursorStore.getState().setSelection(row, col, false)
    moveIMEInputToCursor(inputRef)
  }, [])

  // pans while the pointer is dragged outside the editor, faster the further
  // away it is
  const autoPan = useCallback(
    (time: number) => {
      autoPanRef.current = null
      const pointer = pointerRef.current
      const viewportEl = props.viewportRef.current
      const lastTime = lastPanTimeRef.current ?? time
      lastPanTimeRef.current = null
      if (!isSelectingRef.current || !pointer || !viewportEl) return

      const rect = viewportEl.getBoundingClientRect()
      const distance = (pos: number, start: number, end: number) =>
        pos < start ? pos - start : pos > end ? pos - end : 0
      const dx = distance(pointer.x, rect.left, rect.right)
      const dy = distance(pointer.y, rect.top, rect.bottom)
      if (dx === 0 && dy === 0) return

      // px per second, time based so the speed doesn't depend on the frame rate
      const elapsed = Math.min(time - lastTime, 100) / 1000
      useCameraStore
        .getState()
        .panBy(
          -clamp(dx * 10, -2000, 2000) * elapsed,
          -clamp(dy * 10, -2000, 2000) * elapsed,
        )
      selectToPointer()
      lastPanTimeRef.current = time
      autoPanRef.current = requestAnimationFrame(autoPan)
    },
    [selectToPointer],
  )

  // the pointer dragging out a selection (mouse, pen, or touch after a long
  // press)
  const selectingPointerRef = useRef<number | null>(null)

  const handleSelectMove = useCallback(
    (e: PointerEvent) => {
      if (e.pointerId !== selectingPointerRef.current) return
      pointerRef.current = { x: e.clientX, y: e.clientY }
      selectToPointer()
      if (autoPanRef.current === null) {
        autoPanRef.current = requestAnimationFrame(autoPan)
      }
    },
    [selectToPointer, autoPan],
  )

  const handleSelectEnd = useCallback(
    (e: PointerEvent) => {
      if (e.pointerId !== selectingPointerRef.current) return
      selectingPointerRef.current = null
      isSelectingRef.current = false
      wordAnchorRef.current = null
      pointerRef.current = null
      delete props.viewportRef.current?.dataset.selecting
      if (autoPanRef.current !== null) {
        cancelAnimationFrame(autoPanRef.current)
        autoPanRef.current = null
      }
      // a finger's selection is for reading, so the keyboard stays closed
      // (with its Cut/Copy menu, once the finger's lifted, as on iOS)
      if (e.pointerType !== 'touch') {
        inputRef.current?.focus({ preventScroll: true })
      } else {
        useEditMenuStore.getState().show()
      }
      useTranslateStore.getState().translateSelection()

      window.removeEventListener('pointermove', handleSelectMove)
      window.removeEventListener('pointerup', handleSelectEnd)
      window.removeEventListener('pointercancel', handleSelectEnd)
    },
    [handleSelectMove],
  )

  // the selection follows the pointer until it's lifted, a word at a time
  // when it's given the word it started from
  const followPointer = (pointerId: number, word?: [number, number]) => {
    selectingPointerRef.current = pointerId
    wordAnchorRef.current = word ?? null
    isSelectingRef.current = true
    // stops a touch from panning the canvas (see canvas.tsx)
    if (props.viewportRef.current)
      props.viewportRef.current.dataset.selecting = ''
    window.addEventListener('pointermove', handleSelectMove)
    window.addEventListener('pointerup', handleSelectEnd)
    window.addEventListener('pointercancel', handleSelectEnd)
  }

  // a tap puts the caret there, like a click
  const placeCaret = (x: number, y: number) => {
    const viewportEl = props.viewportRef.current
    const page = viewportEl && findNearestPage(viewportEl, y)
    if (!page) return
    const { row, col } = getRowColFromCoords(
      x,
      y,
      page.pageIndex,
      page.gridRect,
    )
    useCursorStore.getState().resetSelection()
    useCursorStore.getState().setCursorByRowCol(row, col, false)
    moveIMEInputToCursor(inputRef)
  }

  // closes the on-screen keyboard while a finger selects, so it doesn't
  // cover the translation
  const closeKeyboard = () => {
    inputRef.current?.blur()
  }

  const touch = useTouchGestures({ followPointer, placeCaret, closeKeyboard })

  const lastPointerTypeRef = useRef('')
  // the press started while the settings drawer was open
  const drawerPressRef = useRef(false)
  const drawerTap = useDrawerTap()

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    lastPointerTypeRef.current = e.pointerType
    // a tap on a finger's selection toggles it (see touchGestures)
    const menuWasOpen = useEditMenuStore.getState().open
    useEditMenuStore.getState().hide()
    // while the settings drawer's open the pages can be panned and zoomed to
    // see its changes, and a tap only closes it
    drawerPressRef.current = useUiStore.getState().settingsDrawerOpen
    if (drawerPressRef.current) {
      drawerTap(e)
      return
    }
    // other buttons (e.g. middle dragging to pan) don't select
    if (e.button !== 0) return
    const pageEl = (e.target as HTMLElement).closest(
      '[data-page]',
    ) as HTMLDivElement | null
    if (!pageEl) return // clicked outside a page
    const gridEl = pageEl.querySelector('[data-grid]')
    if (!gridEl) return // clicked outside a page

    useReadingsStore.getState().setPicking(null)
    // clicking pinyin picks its reading
    const pinyinIndex = e.pointerType === 'touch' ? -1 : pinyinAt(e.target)
    if (pinyinIndex >= 0) {
      useReadingsStore.getState().setPicking(pinyinIndex)
      return
    }

    // a finger pans, so selecting takes a long press (or a double tap)
    if (e.pointerType === 'touch') {
      // a long press on the caret drags it, with iOS's magnifier, as in a
      // text field, rather than selecting the word there too
      if (onCaretTarget(inputRef.current, e.clientX, e.clientY)) return
      touch.handlePointerDown(e, menuWasOpen)
      return
    }

    useCursorStore.getState().resetSelection()
    const gridRect = gridEl.getBoundingClientRect()
    const pageIndex = parseInt(pageEl.dataset.page ?? '0', 10)
    const { row, col } = getRowColFromCoords(
      e.clientX,
      e.clientY,
      pageIndex,
      gridRect,
    )
    useCursorStore.getState().setCursorByRowCol(row, col)
    useCursorStore.getState().setSelection(row, col, true)
    followPointer(e.pointerId)
  }

  useEffect(() => {
    const focusInput = () => inputRef.current?.focus({ preventScroll: true })

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !shouldRedirectKey(e)) return
      focusInput()
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // the browser doesn't reliably deliver the typed character to the
        // newly focused input, so insert it ourselves
        e.preventDefault()
        usePieceTableStore.getState().insertAtCursor(e.key)
        return
      }
      // shortcuts are handled here, pastes follow the focus to the input
      handleEditorKeyDown(e, inputRef)
    }
    // pastes that don't land in a text field (e.g. on the page background)
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement
      if (
        e.defaultPrevented ||
        target.closest('input, textarea, select, [contenteditable]')
      ) {
        return
      }
      e.preventDefault()
      focusInput()
      usePieceTableStore
        .getState()
        .insertAtCursor(e.clipboardData?.getData('text/plain') ?? '')
    }
    const handleWindowFocus = () => {
      if (document.activeElement === document.body) focusInput()
    }

    document.addEventListener('keydown', handleKeyDown)
    document.addEventListener('paste', handlePaste)
    window.addEventListener('focus', handleWindowFocus)
    return () => {
      document.removeEventListener('keydown', handleKeyDown)
      document.removeEventListener('paste', handlePaste)
      window.removeEventListener('focus', handleWindowFocus)
    }
  }, [])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault()
    // it closed the settings drawer, rather than opening the keyboard
    if (drawerPressRef.current) return
    if (lastPointerTypeRef.current === 'touch') {
      // the click after a finger on the caret (e.g. dragging it with iOS's
      // magnifier) keeps the keyboard, wherever it lands
      if (e.target === inputRef.current || inputTouchedRecently()) return
      // tapping off the pages closes the keyboard, as elsewhere on phones
      if (!(e.target as HTMLElement).closest('[data-page]')) {
        closeKeyboard()
        return
      }
      // the click after a finger selects (a double tap) would open the keyboard
      if (useCursorStore.getState().getSelection()) return
    }
    moveIMEInputToCursor(inputRef)
    inputRef.current?.focus({ preventScroll: true })
    // a tap near the keyboard brings the caret up clear of it
    if (lastPointerTypeRef.current === 'touch') {
      requestAnimationFrame(() => useCursorStore.getState().focus())
    }
  }

  return (
    <Fragment>
      <div
        ref={props.viewportRef}
        id="editor"
        className={cn(
          'relative size-full touch-none select-none [-webkit-touch-callout:none] overflow-hidden outline-none cursor-grab data-[panning]:cursor-grabbing',
          props.className,
        )}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        {props.children}
      </div>
      <SelectionHandles indexAtPoint={indexAtPoint} />
      <EditMenu />
      <HiddenInput ref={inputRef} placeCaret={placeCaret} />
    </Fragment>
  )
}

// Keystrokes on the page background (e.g. right after the page loads) or on a
// toolbar button are sent to the editor, while keys those buttons use
// themselves (Enter, Space, arrows) and real inputs are left alone
const shouldRedirectKey = (e: KeyboardEvent) => {
  const target = document.activeElement
  if (!target || target === document.body) return e.key !== 'Tab'
  if (
    target instanceof HTMLButtonElement &&
    !target.closest('[role=menu], [role=dialog], [role=listbox]')
  ) {
    return (e.key.length === 1 && e.key !== ' ') || e.key === 'Backspace'
  }
  return false
}
