import { useCursorStore } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import { usePieceTableStore } from '@/lib/stores/piece-table-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { keyToCaretMove } from '@/lib/geometry'
import { useCameraStore } from '@/lib/stores/camera-store'
import { toDisplayScript } from '@/lib/script'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { getText } from '@/lib/piece-table'
import { useEditMenuStore } from './edit-menu'
import { TOUCH_SLOP, wordRange } from './touch-gestures'
import React, { useEffect, useRef } from 'react'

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

// a finger left the input within the last second
export const inputTouchedRecently = () =>
  performance.now() - inputTouchEndedAt < 1000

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
export const onCaretTarget = (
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

export const moveIMEInputToCursor = (
  inputEl: React.RefObject<HTMLTextAreaElement | null>,
) => {
  requestAnimationFrame(() => {
    if (inputEl.current) positionInput(inputEl.current)
  })
}

export const handleEditorKeyDown = (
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
export const HiddenInput = (props: HiddenInputProps) => {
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
    // the caret moves on screen as it moves in the document, as the layout
    // changes, and as the pages are panned or zoomed
    const follow = () => moveIMEInputToCursor(props.ref)
    const unsubscribes = [
      useCursorStore.subscribe(follow),
      useDocumentStore.subscribe(follow),
      useCameraStore.subscribe(follow),
    ]
    // autoFocus may have focused the input before React attached the focus handler
    setFocused(document.activeElement === inputEl && document.hasFocus())
    return () => unsubscribes.forEach((unsubscribe) => unsubscribe())
  }, [])

  // the caret moved natively, e.g. by sliding on iOS's spacebar
  useEffect(() => {
    const inputEl = props.ref.current
    if (!inputEl) return
    const syncCaret = () => {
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
    // trackpad gesture) not at all, so on touch screens the caret is also
    // checked every frame while the input is focused. A mouse and keyboard
    // move it only in ways the events report, and the input follows the
    // document's caret through the stores (see above).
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
      syncCaret()
      // the caret also moves with typing, undo, the document changing...
      positionInput(inputEl)
      frame = requestAnimationFrame(poll)
    }
    const startPolling = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(poll)
    }
    const stopPolling = () => cancelAnimationFrame(frame)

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

    document.addEventListener('selectionchange', syncCaret)
    inputEl.addEventListener('selectionchange', syncCaret)
    if (window.matchMedia?.('(pointer: coarse)').matches) {
      inputEl.addEventListener('focus', startPolling)
      inputEl.addEventListener('blur', stopPolling)
      if (document.activeElement === inputEl) startPolling()
    }
    return () => {
      stopPolling()
      unsubscribe()
      document.removeEventListener('selectionchange', syncCaret)
      inputEl.removeEventListener('selectionchange', syncCaret)
      inputEl.removeEventListener('focus', startPolling)
      inputEl.removeEventListener('blur', stopPolling)
    }
  }, [])

  const handleFocus = () => {
    if (props.ref.current) resetPadding(props.ref.current)
    setFocused(true)
    moveIMEInputToCursor(props.ref)
  }
  const handleBlur = () => {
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
      onKeyDown={(e) => handleEditorKeyDown(e, props.ref)}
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
