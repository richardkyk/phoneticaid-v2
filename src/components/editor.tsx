import { currentLayout, useCursorStore } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { usePieceTableStore } from '@/lib/stores/piece-table-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { hitTest, keyToCaretMove } from '@/lib/geometry'
import { useCameraStore } from '@/lib/stores/camera-store'
import { cn } from '@/lib/utils'
import { toDisplayScript } from '@/lib/script'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useLexiconStore } from '@/lib/hsk'
import { getText } from '@/lib/piece-table'
import { sentenceAt } from '@/lib/sentences'
import { getAnalysis } from '@/lib/words'
import { gridToPosition } from '@/lib/layout'
import { SelectionHandles } from './selection-handles'
import { EditMenu, useEditMenuStore } from './edit-menu'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useUiStore } from '@/lib/stores/ui-store'
import React, { Fragment, useCallback, useEffect, useMemo, useRef } from 'react'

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

// The word containing the character at `index` (absolute offsets, end is
// exclusive), or just the character when it isn't in a word
const wordRange = (index: number): [number, number] => {
  const { pt, readings, pickedReadings } = useProjectsStore
    .getState()
    .getActiveProject()
  const lexicon = useLexiconStore.getState().lexicon
  const { words, wordAt } = getAnalysis(pt, lexicon, readings, pickedReadings)
  const word = words[wordAt[index]]
  return word ? [word.start, word.end] : [index, index + 1]
}

// The character whose pinyin is under the pointer, -1 for none (or when it
// has no pinyin)
const pinyinAt = (target: EventTarget) => {
  const el = (target as HTMLElement).closest<HTMLElement>('[data-pinyin]')
  if (!el) return -1
  const index = Number(el.dataset.index)
  if (!(index >= 0)) return -1
  const { pt, readings, pickedReadings } = useProjectsStore
    .getState()
    .getActiveProject()
  const lexicon = useLexiconStore.getState().lexicon
  const { pinyin } = getAnalysis(pt, lexicon, readings, pickedReadings)
  return pinyin[index] ? index : -1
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
    if (inputRef.current) caretDebug('closeKeyboard', inputRef.current)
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
    if (inputRef.current) {
      const target = e.target as HTMLElement
      caretDebug(
        `click ${target.tagName.toLowerCase()}${target.closest('[data-page]') ? ' page' : ''}`,
        inputRef.current,
      )
    }
    if (lastPointerTypeRef.current === 'touch') {
      // the click after a finger on the caret (e.g. dragging it with iOS's
      // magnifier) keeps the keyboard, wherever it lands
      if (
        e.target === inputRef.current ||
        performance.now() - inputTouchEndedAt < 1000
      ) {
        return
      }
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

// px of the input a finger can press around the caret
const CARET_TARGET = 32
// the input's padding is spread out (see the textarea's classes) so that
// wherever a finger lands in the target, it's on the input's own caret: iOS
// only shows its menu for a tap on the caret, and a tap beside it just moves
// it. Spaces are this far apart, lines PAD_LINE_HEIGHT.
const PAD_LETTER_SPACING = 44
const PAD_LINE_HEIGHT = 64
// the height of the padding's text (text-xl) inside its tall lines
const PAD_TEXT_HEIGHT = 25

// how far apart the spaces of the padding are
let padAdvance = 0
const getPadAdvance = (el: HTMLTextAreaElement) => {
  if (padAdvance) return padAdvance
  const style = getComputedStyle(el)
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return PAD_LETTER_SPACING
  context.font = `${style.fontSize} ${style.fontFamily}`
  padAdvance = context.measureText(' ').width + PAD_LETTER_SPACING
  return padAdvance
}

// While a finger's on the input, it stays where it was (iOS keeps working out
// its caret, and its magnifier, from where the input was when the finger went
// down), at this origin
let frozenOrigin: { left: number; top: number } | null = null
// a finger is on the input
let inputTouched = false
// when the dragged caret last moved, and where to
let lastDragAt = 0
let lastDragOffset = -1
// the finger's moves reach the page, so the caret follows the finger itself
let fingerDragging = false
// when a finger last left the input
let inputTouchEndedAt = -Infinity

// where the input's caret is on screen, for an offset in the padding
const padPoint = (el: HTMLTextAreaElement, offset: number) => {
  const { line, col } = padLineCol(offset)
  return {
    x: col * getPadAdvance(el),
    // a tap picks the line whose text ends below it, so a line's taps reach
    // from the bottom of the text above it to the bottom of its own: the
    // caret's point is near the top of its text
    y: line * PAD_LINE_HEIGHT + PAD_TEXT_HEIGHT / 2,
  }
}

// the point a finger dragging the input's caret is at, from where iOS put
// the caret (to about half a space and a line of the padding)
const dragPoint = (el: HTMLTextAreaElement) => {
  frozenOrigin ??= {
    left: parseFloat(el.style.left) || 0,
    top: parseFloat(el.style.top) || 0,
  }
  lastDragAt = performance.now()
  const point = padPoint(el, el.selectionEnd)
  return { x: frozenOrigin.left + point.x, y: frozenOrigin.top + point.y }
}

// Puts the input over the caret
const positionInput = (el: HTMLTextAreaElement) => {
  if (frozenOrigin) return
  const cursorEl = document.getElementById('cursor')
  if (!cursorEl) return
  const rect = cursorEl.getBoundingClientRect()
  let box
  let clipPath = ''
  if ('composing' in el.dataset) {
    // the text being composed is shown at the caret
    const height = 20
    box = { left: rect.left, top: rect.bottom - height, width: 100, height }
  } else {
    // All the padding fits in the input, so it never scrolls (iOS and this
    // would fight over it), and the input's caret sits on the document's
    const offset =
      el.selectionStart === el.selectionEnd ? el.selectionEnd : PAD_CARET
    const { x: caretX, y: caretY } = padPoint(el, offset)
    const width = (PAD_LINE.length + 1) * getPadAdvance(el)
    const height = PAD_LINES * PAD_LINE_HEIGHT
    box = {
      left: rect.left + rect.width / 2 - caretX,
      top: rect.top + rect.height / 2 - caretY,
      width,
      height,
    }
    // Only the target around the caret is shown (and can be pressed), so a
    // finger on the caret reaches the input and iOS shows its own menu
    // (Paste, Select All), leaving the characters around it to the canvas
    const targetHeight = Math.min(Math.max(rect.height, CARET_TARGET), 40)
    const top = caretY - targetHeight / 2
    const left = caretX - CARET_TARGET / 2
    // (while a finger's on it, all of it, as iOS keeps a dragged caret to
    // what's shown of the input)
    clipPath = inputTouched
      ? 'none'
      : `inset(${top}px ${width - left - CARET_TARGET}px ${height - top - targetHeight}px ${left}px)`
  }
  for (const [key, value] of Object.entries(box)) {
    const px = `${value}px`
    if (el.style[key as keyof typeof box] !== px) {
      el.style[key as keyof typeof box] = px
    }
  }
  // (compared with what was last set, as the style reads back normalised)
  if (el.dataset.clip !== clipPath) {
    el.dataset.clip = clipPath
    el.style.clipPath = clipPath
  }
  // (the text being composed is scrolled to)
  if ('composing' in el.dataset) return
  if (el.scrollLeft !== 0) el.scrollLeft = 0
  if (el.scrollTop !== 0) el.scrollTop = 0
}

// The finger's on the target around the caret, which is the focused input's
// (see positionInput), so iOS has the press, for its menu or its magnifier
const onCaretTarget = (
  inputEl: HTMLTextAreaElement | null,
  x: number,
  y: number,
) => {
  if (!inputEl || document.activeElement !== inputEl) return false
  const rect = document.getElementById('cursor')?.getBoundingClientRect()
  if (!rect) return false
  const targetHeight = Math.min(Math.max(rect.height, CARET_TARGET), 40)
  return (
    Math.abs(x - (rect.left + rect.width / 2)) <= CARET_TARGET / 2 &&
    Math.abs(y - (rect.top + rect.height / 2)) <= targetHeight / 2
  )
}

const moveIMEInputToCursor = (
  inputEl: React.RefObject<HTMLTextAreaElement | null>,
) => {
  requestAnimationFrame(() => {
    if (inputEl.current) positionInput(inputEl.current)
  })
}

const handleEditorKeyDown = (
  e: KeyboardEvent | React.KeyboardEvent,
  inputRef: React.RefObject<HTMLTextAreaElement | null>,
) => {
  moveIMEInputToCursor(inputRef)
  useEditMenuStore.getState().hide()
  const cursor = useCursorStore.getState()
  const pieceTable = usePieceTableStore.getState()
  const history = useHistoryStore.getState()
  // arrow keys move visually, so their meaning depends on the writing mode
  const move = keyToCaretMove(useDocumentStore.getState().writingMode, e.key)
  if (move) {
    e.preventDefault()
    cursor.moveCursor(move)
    return
  }

  switch (e.key) {
    case 'Tab':
      e.preventDefault()
      cursor.moveCursor(e.shiftKey ? 'prevChar' : 'nextChar')
      break
    case 'Backspace':
      e.preventDefault()
      pieceTable.deleteAtCursor(1)
      break
    // case 'Delete':
    //   e.preventDefault()
    //   break
    case 'Enter':
      e.preventDefault()
      pieceTable.insertAtCursor('\n')
      break
    case 'z':
    case 'Z':
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault()
        e.shiftKey ? history.redo() : history.undo()
      }
      break
    case 'a':
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault()
        cursor.selectAll()
      }
      break
  }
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

// The hidden input is padded with blank lines of spaces around the caret, so
// iOS's spacebar trackpad has room to move it; each step is replayed as an arrow
// key and the caret put back in the middle
// (and a finger dragging the input's caret has room to reach across the
// screen, see dragPoint)
const PAD_SIDE = ' '.repeat(8)
const PAD_LINE = PAD_SIDE + PAD_SIDE
const PAD_LINES = 13
const PAD_VALUE = Array(PAD_LINES).fill(PAD_LINE).join('\n')
const PAD_CARET =
  Math.floor(PAD_LINES / 2) * (PAD_LINE.length + 1) + PAD_SIDE.length

// where the input's caret rests, which moves when a finger taps the input
// (-1: not known yet, taken from the next caret)
let padHome = PAD_CARET
// the input's text is all selected (iOS's Select All), standing for the whole
// document being selected
let padAllSelected = false

const resetPadding = (el: HTMLTextAreaElement) => {
  caretDebug('reset', el)
  if (el.value !== PAD_VALUE) el.value = PAD_VALUE
  el.setSelectionRange(PAD_CARET, PAD_CARET)
  padHome = PAD_CARET
  frozenOrigin = null
  padAllSelected = false
}

// the line and column of an offset in the padding
const padLineCol = (offset: number) => {
  const line = Math.floor(offset / (PAD_LINE.length + 1))
  return { line, col: offset - line * (PAD_LINE.length + 1) }
}

// TEMPORARY: with ?debug=caret, shows the hidden input's caret on screen, to see
// what iOS does with it
// (stays on for the tab, see __root.tsx)
let caretDebugFlag: boolean | undefined
const caretDebugOn = () => {
  if (caretDebugFlag !== undefined) return caretDebugFlag
  try {
    caretDebugFlag = sessionStorage.getItem('debug-caret') === '1'
  } catch {
    caretDebugFlag = false
  }
  return caretDebugFlag || window.location.search.includes('debug=caret')
}
const caretDebugPoint = () => {
  const rect = document.getElementById('cursor')?.getBoundingClientRect()
  return rect
    ? `${Math.round(rect.left + rect.width / 2)},${Math.round(rect.top + rect.height / 2)}`
    : '-'
}
const caretDebugLines: Array<string> = []
let caretDebugLast = ''
const caretDebug = (source: string, el: HTMLTextAreaElement) => {
  if (typeof window === 'undefined') return
  if (!caretDebugOn()) return
  const state = `focused=${document.activeElement === el} sel=${el.selectionStart}-${el.selectionEnd} len=${el.value.length} pad=${el.value === PAD_VALUE} scroll=${el.scrollLeft},${el.scrollTop}/${el.scrollWidth}x${el.scrollHeight} doc=${useCursorStore.getState().index} at=${caretDebugPoint()}`
  if (source === 'poll' && state === caretDebugLast) return
  caretDebugLast = state
  caretDebugLines.push(`${source}: ${state}`)
  if (caretDebugLines.length > 12) caretDebugLines.shift()
  let box = document.getElementById('caret-debug')
  if (!box) {
    box = document.createElement('pre')
    box.id = 'caret-debug'
    box.style.cssText =
      'position:fixed;top:0;left:0;right:0;z-index:9999;margin:0;padding:4px;font:10px monospace;background:rgba(255,255,200,.9);pointer-events:none;white-space:pre-wrap'
    document.body.appendChild(box)
  }
  box.textContent = caretDebugLines.join('\n')
}

interface HiddenInputProps {
  ref: React.RefObject<HTMLTextAreaElement | null>
  // puts the document's caret at a point in client px
  placeCaret: (x: number, y: number) => void
}

// iOS's Select picks a word of the input's padding, so the word at the
// document's caret is selected instead, as a finger's selection
const selectWordAtCaret = () => {
  const cursor = useCursorStore.getState()
  const text = getText(useProjectsStore.getState().getActiveProject().pt)
  let index = Math.min(cursor.index, text.length - 1)
  // the caret's just after a word
  if (index > 0 && /\s/.test(text[index] ?? '')) index -= 1
  if (index < 0 || /\s/.test(text[index] ?? '')) return
  const [start, end] = wordRange(index)
  cursor.selectRange(start, end, false)
  cursor.setTouchSelection(true)
  useEditMenuStore.getState().show()
  useTranslateStore.getState().translateSelection()
}
const HiddenInput = (props: HiddenInputProps) => {
  const setFocused = useCursorStore((state) => state.setFocused)

  const composingRef = useRef(false)
  // a finger is on the input (and until iOS has moved its caret for it)
  const touchingRef = useRef(false)
  // when the finger last started or moved
  const lastTouchRef = useRef(0)
  const touchTimerRef = useRef(0)
  // ends the finger's touch, once iOS has moved the input's caret for it
  const endTouchRef = useRef(() => {})

  const placeCaretRef = useRef(props.placeCaret)
  placeCaretRef.current = props.placeCaret

  // A finger on the input: iOS moves the input's caret (in its padding) to
  // where it presses and drags, with its magnifier, so the document's caret
  // follows the finger instead. Touch events, as iOS's own gesture may take
  // over from pointer events.
  useEffect(() => {
    const inputEl = props.ref.current
    if (!inputEl) return
    let start: { x: number; y: number } | null = null
    let dragging = false
    const handleStart = (e: TouchEvent) => {
      caretDebug(`touchstart ${e.touches.length}`, inputEl)
      useEditMenuStore.getState().hide()
      window.clearTimeout(touchTimerRef.current)
      touchingRef.current = true
      inputTouched = true
      frozenOrigin = null
      positionInput(inputEl)
      frozenOrigin = {
        left: parseFloat(inputEl.style.left) || 0,
        top: parseFloat(inputEl.style.top) || 0,
      }
      lastTouchRef.current = performance.now()
      const touch = e.touches[0]
      start =
        e.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null
      dragging = false
    }
    const handleMove = (e: TouchEvent) => {
      caretDebug('touchmove', inputEl)
      lastTouchRef.current = performance.now()
      const touch = e.touches[0]
      if (!start || !touch) return
      if (
        !dragging &&
        Math.hypot(touch.clientX - start.x, touch.clientY - start.y) <
          TOUCH_SLOP
      ) {
        return
      }
      dragging = true
      fingerDragging = true
      placeCaretRef.current(touch.clientX, touch.clientY)
    }
    const endTouch = () => {
      touchingRef.current = false
      inputTouched = false
      lastDragOffset = -1
      dragging = false
      fingerDragging = false
      start = null
      frozenOrigin = null
      const { selectionStart, selectionEnd } = inputEl
      if (
        document.activeElement === inputEl &&
        inputEl.value === PAD_VALUE &&
        selectionStart === selectionEnd &&
        selectionEnd !== PAD_CARET
      ) {
        // the finger moved the input's caret (so iOS shows no menu): it goes
        // back to the middle of the target, or later taps would land beside
        // it, or at the end of the padding where it can't be centred
        resetPadding(inputEl)
      } else {
        // the input's caret rests wherever the finger left it
        padHome = -1
      }
    }
    endTouchRef.current = endTouch
    const handleEnd = (e: TouchEvent) => {
      if (!touchingRef.current || e.touches.length > 0) return
      inputTouchEndedAt = performance.now()
      caretDebug(e.type, inputEl)
      window.clearTimeout(touchTimerRef.current)
      touchTimerRef.current = window.setTimeout(endTouch, 300)
    }
    inputEl.addEventListener('touchstart', handleStart, { passive: true })
    inputEl.addEventListener('touchmove', handleMove, { passive: true })
    // the end may not reach the input itself (e.g. as iOS shows its menu), so
    // it's also listened for everywhere
    document.addEventListener('touchend', handleEnd, true)
    document.addEventListener('touchcancel', handleEnd, true)
    return () => {
      window.clearTimeout(touchTimerRef.current)
      inputEl.removeEventListener('touchstart', handleStart)
      inputEl.removeEventListener('touchmove', handleMove)
      document.removeEventListener('touchend', handleEnd, true)
      document.removeEventListener('touchcancel', handleEnd, true)
    }
  }, [])

  useEffect(() => {
    const inputEl = props.ref.current
    if (inputEl) {
      resetPadding(inputEl)
      // off screen until the caret's drawn
      inputEl.style.left = '-9999px'
      moveIMEInputToCursor(props.ref)
    }
    // the caret moves on screen as the pages are panned or zoomed
    const unsubscribe = useCameraStore.subscribe(() =>
      moveIMEInputToCursor(props.ref),
    )
    // autoFocus may have focused the input before React attached the focus handler
    setFocused(document.activeElement === inputEl && document.hasFocus())
    return unsubscribe
  }, [])

  // the caret moved natively, e.g. by sliding on iOS's spacebar
  useEffect(() => {
    const inputEl = props.ref.current
    if (!inputEl) return
    const syncCaret = (source: string) => {
      caretDebug(source, inputEl)
      if (document.activeElement !== inputEl) return
      if (composingRef.current || inputEl.value !== PAD_VALUE) return
      const { selectionStart, selectionEnd } = inputEl
      if (touchingRef.current && selectionStart !== selectionEnd) {
        // a finger's own selection (a double tap) is left to the finger
        // until it lets go. Sometimes the finger's end never arrives, e.g.
        // when the tap brought up iOS's menu: a selection made a while after
        // the finger last moved is then the menu's Select or Select All.
        if (performance.now() - lastTouchRef.current < 400) return
        window.clearTimeout(touchTimerRef.current)
        endTouchRef.current()
      }
      if (selectionStart === 0 && selectionEnd === PAD_VALUE.length) {
        // iOS's Select All selects the whole document; its Cut and Copy then
        // copy that (see handleCopy)
        if (!padAllSelected) {
          useCursorStore.getState().selectAll()
          padAllSelected = true
        }
        return
      }
      if (selectionStart !== selectionEnd) {
        // iOS's Select (or a double tap), which picks some of the padding
        resetPadding(inputEl)
        selectWordAtCaret()
        // a finger's selection is for reading, so, as for a long press, the
        // keyboard closes, taking iOS's menu (which would come back for the
        // input's caret) with it, leaving the selection's own bar
        inputEl.blur()
        return
      }
      if (padAllSelected) {
        padAllSelected = false
        useCursorStore.getState().resetSelection()
      }
      if (touchingRef.current) {
        // the finger's dragging the input's caret (iOS's magnifier, which
        // sends the page no touchmoves): the document's caret goes where the
        // finger is. A tap leaves the caret be (see positionInput).
        if (selectionEnd === PAD_CARET && lastDragOffset === -1) return
        // (the finger's own moves, when they come, say where it is)
        if (fingerDragging) return
        if (selectionEnd === lastDragOffset) return
        lastDragOffset = selectionEnd
        const point = dragPoint(inputEl)
        placeCaretRef.current(point.x, point.y)
        return
      }
      const offset = selectionEnd
      if (padHome === -1) padHome = offset
      if (offset === padHome) return
      const from = padLineCol(padHome)
      const to = padLineCol(offset)
      const keys: Array<string> = []
      const vertical = to.line - from.line
      const horizontal = vertical === 0 ? to.col - from.col : 0
      for (let i = 0; i < Math.abs(vertical); i++) {
        keys.push(vertical < 0 ? 'ArrowUp' : 'ArrowDown')
      }
      for (let i = 0; i < Math.abs(horizontal); i++) {
        keys.push(horizontal < 0 ? 'ArrowLeft' : 'ArrowRight')
      }
      resetPadding(inputEl)
      if (keys.length === 0) return
      const cursor = useCursorStore.getState()
      const writingMode = useDocumentStore.getState().writingMode
      cursor.resetSelection()
      for (const key of keys) {
        const move = keyToCaretMove(writingMode, key)
        if (move) cursor.moveCursor(move)
      }
      moveIMEInputToCursor(props.ref)
    }

    // Safari may report the change on the input, the document, or (during the
    // trackpad gesture) not at all, so the caret is also checked every frame
    // while the input is focused
    let frame = 0
    const poll = () => {
      // the finger's end never arrived (e.g. when the tap brought up iOS's
      // menu), as nothing's moved for a while: the input is let go of, so it
      // doesn't keep covering the page
      if (
        touchingRef.current &&
        performance.now() - Math.max(lastDragAt, lastTouchRef.current) > 3000
      ) {
        window.clearTimeout(touchTimerRef.current)
        endTouchRef.current()
      }
      syncCaret('poll')
      // the caret also moves with typing, undo, the document changing...
      positionInput(inputEl)
      frame = requestAnimationFrame(poll)
    }
    const startPolling = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(poll)
    }
    const stopPolling = () => cancelAnimationFrame(frame)
    const onDocumentChange = () => syncCaret('document')
    const onInputChange = () => syncCaret('input')

    // the document selection changed (a tap, a cut, a paste), so the input's
    // Select All no longer stands for it
    const unsubscribe = useCursorStore.subscribe((state, prev) => {
      if (!padAllSelected) return
      if (
        state.selectionStart !== prev.selectionStart ||
        state.selectionEnd !== prev.selectionEnd
      ) {
        resetPadding(inputEl)
      }
    })

    document.addEventListener('selectionchange', onDocumentChange)
    inputEl.addEventListener('selectionchange', onInputChange)
    inputEl.addEventListener('focus', startPolling)
    inputEl.addEventListener('blur', stopPolling)
    if (document.activeElement === inputEl) startPolling()
    return () => {
      stopPolling()
      unsubscribe()
      document.removeEventListener('selectionchange', onDocumentChange)
      inputEl.removeEventListener('selectionchange', onInputChange)
      inputEl.removeEventListener('focus', startPolling)
      inputEl.removeEventListener('blur', stopPolling)
    }
  }, [])

  const handleFocus = () => {
    if (props.ref.current) caretDebug('focus', props.ref.current)
    if (props.ref.current) resetPadding(props.ref.current)
    setFocused(true)
    moveIMEInputToCursor(props.ref)
  }
  const handleBlur = () => {
    if (props.ref.current) caretDebug('blur', props.ref.current)
    setFocused(false)
    // iOS scrolls the page to keep a focused input above the keyboard, and
    // can leave it scrolled when the keyboard closes
    window.scrollTo(0, 0)
  }

  const handleInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const ev = e.nativeEvent as InputEvent
    useEditMenuStore.getState().hide()
    if (ev.inputType === 'insertText' && ev.data) {
      e.preventDefault()
      usePieceTableStore.getState().insertAtCursor(ev.data)
    }
    if (!ev.isComposing && !composingRef.current && props.ref.current) {
      resetPadding(props.ref.current)
    }
  }

  const handleCopy = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    // copied as it's drawn
    const text = toDisplayScript(
      usePieceTableStore.getState().extractSelection(),
      useDocumentStore.getState().script,
    )
    e.clipboardData.setData('text/plain', text)
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    usePieceTableStore.getState().insertAtCursor(text)
  }

  const handleCut = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    // copied as it's drawn
    const text = toDisplayScript(
      usePieceTableStore.getState().extractSelection(),
      useDocumentStore.getState().script,
    )
    e.clipboardData.setData('text/plain', text)
    usePieceTableStore.getState().deleteAtCursor(0)
  }

  const handleCompositionStart = (
    e: React.CompositionEvent<HTMLTextAreaElement>,
  ) => {
    e.preventDefault()
    composingRef.current = true
    const inputEl = props.ref.current
    if (inputEl) {
      inputEl.dataset.composing = ''
      inputEl.focus({ preventScroll: true })
      moveIMEInputToCursor(props.ref)
    }
  }

  const handleCompositionEnd = (
    e: React.CompositionEvent<HTMLTextAreaElement>,
  ) => {
    e.preventDefault()
    composingRef.current = false
    const text = e.data
    if (text.length !== 0) {
      usePieceTableStore.getState().insertAtCursor(text)
    }
    const inputEl = props.ref.current
    if (inputEl) {
      resetPadding(inputEl)
      delete inputEl.dataset.composing
      moveIMEInputToCursor(props.ref)
    }
  }

  return (
    <textarea
      autoFocus
      ref={props.ref}
      // Not fully transparent, or iOS treats it as hidden and gives it no
      // menu; its text, caret and selection are transparent instead. While
      // composing it shows the text being composed.
      wrap="off"
      className="fixed resize-none overflow-hidden whitespace-pre p-0 tracking-[44px] leading-[64px] data-[composing]:tracking-normal data-[composing]:leading-normal data-[composing]:whitespace-normal pointer-events-none pointer-coarse:focus:pointer-events-auto touch-none bg-white text-xl opacity-[0.02] text-transparent caret-transparent selection:bg-transparent outline-none data-[composing]:opacity-100 data-[composing]:text-black data-[composing]:caret-auto data-[composing]:shadow-[0_0_0_1px_rgba(0,0,0,0.1)]"
      rows={1}
      onKeyDown={(e) => {
        caretDebug(`key ${e.key}`, e.currentTarget)
        handleEditorKeyDown(e, props.ref)
      }}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onInput={handleInput}
      onCopy={handleCopy}
      onPaste={handlePaste}
      onCut={handleCut}
      onCompositionStart={handleCompositionStart}
      onCompositionEnd={handleCompositionEnd}
    />
  )
}

// how long a finger rests before selecting, and how far it can move first
const LONG_PRESS_MS = 450
const TOUCH_SLOP = 10
// time and distance between the taps of a double tap
const DOUBLE_TAP_MS = 350
const DOUBLE_TAP_DISTANCE = 30

// the character under a touch, -1 for none
const cellIndex = (target: EventTarget) => {
  const el = (target as HTMLElement).closest<HTMLElement>('[data-index]')
  return el ? Number(el.dataset.index) : -1
}

// Closes the settings drawer on a tap, but not a pan or a pinch
function useDrawerTap() {
  const tapRef = useRef<{
    pointerId: number
    x: number
    y: number
    moved: boolean
  } | null>(null)

  return useCallback((e: React.PointerEvent) => {
    // a second finger is a pinch
    if (tapRef.current) {
      tapRef.current.moved = true
      return
    }
    tapRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      moved: false,
    }
    const handleMove = (e: PointerEvent) => {
      const tap = tapRef.current
      if (!tap || e.pointerId !== tap.pointerId) return
      if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > TOUCH_SLOP) {
        tap.moved = true
      }
    }
    const handleUp = (e: PointerEvent) => {
      const tap = tapRef.current
      if (!tap || e.pointerId !== tap.pointerId) return
      tapRef.current = null
      window.removeEventListener('pointermove', handleMove)
      window.removeEventListener('pointerup', handleUp)
      window.removeEventListener('pointercancel', handleUp)
      if (!tap.moved && e.type === 'pointerup') {
        useUiStore.getState().setSettingsDrawerOpen(false)
      }
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', handleUp)
  }, [])
}

interface TouchActions {
  // the selection follows the pointer until it's lifted
  followPointer: (pointerId: number, word?: [number, number]) => void
  placeCaret: (x: number, y: number) => void
  closeKeyboard: () => void
}

// Selecting with a finger, which otherwise pans: a long press selects the
// word under it (dragging then extends the selection), and a double tap
// selects the sentence. Either is translated.
function useTouchGestures(actions: TouchActions) {
  // the handlers are made once, so the listeners they add can be removed
  const actionsRef = useRef(actions)
  actionsRef.current = actions
  return useMemo(() => touchGestures(actionsRef), [])
}

function touchGestures(actionsRef: React.RefObject<TouchActions>) {
  let press: {
    pointerId: number
    x: number
    y: number
    index: number
    // the finger's on the character's pinyin
    onPinyin: boolean
    // the Cut/Copy menu was showing when the finger went down
    menuWasOpen: boolean
    timer: number
  } | null = null
  let lastTap: { time: number; x: number; y: number } | null = null

  const cancelPress = () => {
    if (!press) return
    window.clearTimeout(press.timer)
    press = null
    window.removeEventListener('pointermove', handleMove)
    window.removeEventListener('pointerup', handleUp)
    window.removeEventListener('pointercancel', cancelPress)
  }

  const handleMove = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return
    // it's a pan
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > TOUCH_SLOP) {
      lastTap = null
      cancelPress()
    }
  }

  const handleUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return
    const { index, onPinyin, menuWasOpen } = press
    cancelPress()
    const now = performance.now()
    const doubleTap =
      lastTap &&
      now - lastTap.time < DOUBLE_TAP_MS &&
      Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) <
        DOUBLE_TAP_DISTANCE
    if (!doubleTap) {
      lastTap = { time: now, x: e.clientX, y: e.clientY }
      // a tap on a finger's selection shows (or hides) its Cut/Copy menu
      // rather than putting the caret there; a tap off it does that
      const cursor = useCursorStore.getState()
      const selection = cursor.touchSelection && cursor.getSelection()
      if (
        selection &&
        index >= selection.start.index &&
        index < selection.end.index &&
        !onPinyin
      ) {
        if (!menuWasOpen) useEditMenuStore.getState().show()
        return
      }
      // tapping pinyin picks its reading
      if (onPinyin) useReadingsStore.getState().setPicking(index)
      else actionsRef.current.placeCaret(e.clientX, e.clientY)
      // reveals the word's pinyin (its dictionary card is in the menu of a
      // long press's selection)
      useRevealStore
        .getState()
        .setHovered(index >= 0 ? index : null, onPinyin, false)
      return
    }
    lastTap = null
    if (index < 0) return
    const { pt } = useProjectsStore.getState().getActiveProject()
    const [start, end] = sentenceAt(getText(pt), index)
    if (start === end) return
    actionsRef.current.closeKeyboard()
    // the finger's on the page, so it isn't moved
    useCursorStore.getState().selectRange(start, end, false)
    useCursorStore.getState().setTouchSelection(true)
    useEditMenuStore.getState().show()
    useTranslateStore.getState().translateSelection()
  }

  const handlePointerDown = (e: React.PointerEvent, menuWasOpen: boolean) => {
    // a second finger is a pinch
    if (press) {
      cancelPress()
      return
    }
    const index = cellIndex(e.target)
    const { pointerId } = e
    const timer = window.setTimeout(() => {
      cancelPress()
      lastTap = null
      if (index < 0) return
      const word = wordRange(index)
      actionsRef.current.closeKeyboard()
      useCursorStore.getState().selectRange(word[0], word[1], false)
      useCursorStore.getState().setTouchSelection(true)
      actionsRef.current.followPointer(pointerId, word)
    }, LONG_PRESS_MS)
    const onPinyin = pinyinAt(e.target) >= 0
    press = {
      pointerId,
      x: e.clientX,
      y: e.clientY,
      index,
      onPinyin,
      menuWasOpen,
      timer,
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', cancelPress)
  }

  return { handlePointerDown }
}
