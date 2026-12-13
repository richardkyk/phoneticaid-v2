import { useCursorStore } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useHistoryStore } from '@/lib/stores/history-store'
import {
  deleteAtCursor,
  displayedSelection,
  insertAtCursor,
  toggleBoldSelection,
  toggleUnderlineSelection,
} from '@/lib/stores/piece-table-store'
import { keyToCaretMove } from '@/lib/geometry'
import { useCameraStore } from '@/lib/stores/camera-store'
import { isEditMenuInteracting, useEditMenuStore } from './edit-menu'
import React, { useEffect, useRef } from 'react'

// Compact space padding around the caret so iOS's spacebar trackpad has room
// to move in every direction and Backspace always fires on an empty document.
const PAD_SIDE = ' '.repeat(5)
const PAD_LINE = PAD_SIDE + PAD_SIDE
const PAD_LINES = 5
const PAD_VALUE = Array(PAD_LINES).fill(PAD_LINE).join('\n')
const PAD_CARET =
  Math.floor(PAD_LINES / 2) * (PAD_LINE.length + 1) + PAD_SIDE.length
const PAD_LINE_HEIGHT = 24

let padAdvance = 0
const getPadAdvance = (el: HTMLTextAreaElement) => {
  if (padAdvance) return padAdvance
  const style = getComputedStyle(el)
  const context = document.createElement('canvas').getContext('2d')
  if (!context) return 8
  context.font = `${style.fontSize} ${style.fontFamily}`
  padAdvance = context.measureText(' ').width || 8
  return padAdvance
}

const padLineCol = (offset: number) => {
  const line = Math.floor(offset / (PAD_LINE.length + 1))
  return { line, col: offset - line * (PAD_LINE.length + 1) }
}

// Positions the hidden textarea so its real caret at PAD_CARET sits directly
// over #cursor, keeping iOS predictive UI and scroll-avoidance anchored on it.
const positionInput = (el: HTMLTextAreaElement) => {
  const cursorEl = document.getElementById('cursor')
  if (!cursorEl) return
  const rect = cursorEl.getBoundingClientRect()
  const composing = 'composing' in el.dataset
  let box
  if (composing) {
    const height = 20
    box = { left: rect.left, top: rect.bottom - height, width: 100, height }
  } else {
    const advance = getPadAdvance(el)
    const { line, col } = padLineCol(PAD_CARET)
    const caretX = col * advance
    const caretY = line * PAD_LINE_HEIGHT + PAD_LINE_HEIGHT / 2
    box = {
      left: rect.left + rect.width / 2 - caretX,
      top: rect.top + rect.height / 2 - caretY,
      width: (PAD_LINE.length + 2) * advance,
      height: PAD_LINES * PAD_LINE_HEIGHT,
    }
  }
  for (const [key, value] of Object.entries(box)) {
    const px = `${value}px`
    if (el.style[key as keyof typeof box] !== px) {
      el.style[key as keyof typeof box] = px
    }
  }
  if (!composing) {
    if (el.scrollLeft !== 0) el.scrollLeft = 0
    if (el.scrollTop !== 0) el.scrollTop = 0
  }
}

const moveIMEInputToCursor = (
  inputEl: React.RefObject<HTMLTextAreaElement | null>,
) => {
  requestAnimationFrame(() => {
    if (inputEl.current) positionInput(inputEl.current)
  })
}

export const handleEditorKeyDown = (e: KeyboardEvent | React.KeyboardEvent) => {
  useEditMenuStore.getState().hide()
  const cursor = useCursorStore.getState()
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
      deleteAtCursor(1)
      break
    case 'Enter':
      e.preventDefault()
      insertAtCursor('\n')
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
    case 'b':
    case 'B':
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault()
        toggleBoldSelection()
      }
      break
    case 'u':
    case 'U':
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault()
        toggleUnderlineSelection()
      }
      break
  }
}

const resetPadding = (el: HTMLTextAreaElement) => {
  if (el.value !== PAD_VALUE) el.value = PAD_VALUE
  el.setSelectionRange(PAD_CARET, PAD_CARET)
}

interface HiddenInputProps {
  ref: React.RefObject<HTMLTextAreaElement | null>
}

export const HiddenInput = (props: HiddenInputProps) => {
  const setFocused = useCursorStore((state) => state.setFocused)
  const composingRef = useRef(false)

  useEffect(() => {
    const inputEl = props.ref.current
    if (inputEl) {
      resetPadding(inputEl)
      moveIMEInputToCursor(props.ref)
    }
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

  // Replay iOS keyboard spacebar trackpad cursor movements as document arrow moves.
  useEffect(() => {
    const inputEl = props.ref.current
    if (!inputEl) return

    const syncCaret = () => {
      if (document.activeElement !== inputEl) return
      if (composingRef.current || inputEl.value !== PAD_VALUE) return
      const { selectionStart, selectionEnd } = inputEl
      if (selectionStart !== selectionEnd) {
        resetPadding(inputEl)
        return
      }
      if (selectionEnd === PAD_CARET) return

      const from = padLineCol(PAD_CARET)
      const to = padLineCol(selectionEnd)
      const vertical = to.line - from.line
      const horizontal = to.col - from.col
      const keys: Array<string> = []
      for (let i = 0; i < Math.abs(vertical); i++) {
        keys.push(vertical < 0 ? 'ArrowUp' : 'ArrowDown')
      }
      for (let i = 0; i < Math.abs(horizontal); i++) {
        keys.push(horizontal < 0 ? 'ArrowLeft' : 'ArrowRight')
      }
      resetPadding(inputEl)
      if (keys.length === 0) return

      useEditMenuStore.getState().hide()
      const cursor = useCursorStore.getState()
      const writingMode = useDocumentStore.getState().writingMode
      cursor.resetSelection()
      for (const key of keys) {
        const move = keyToCaretMove(writingMode, key)
        if (move) cursor.moveCursor(move)
      }
      moveIMEInputToCursor(props.ref)
    }

    let frame = 0
    const poll = () => {
      syncCaret()
      frame = requestAnimationFrame(poll)
    }
    const startPolling = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(poll)
    }
    const stopPolling = () => cancelAnimationFrame(frame)

    document.addEventListener('selectionchange', syncCaret)
    inputEl.addEventListener('selectionchange', syncCaret)
    if (window.matchMedia?.('(pointer: coarse)').matches) {
      inputEl.addEventListener('focus', startPolling)
      inputEl.addEventListener('blur', stopPolling)
      if (document.activeElement === inputEl) startPolling()
    }
    return () => {
      stopPolling()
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
    if (props.ref.current) resetPadding(props.ref.current)
    setFocused(false)
    if (
      !isEditMenuInteracting() &&
      useEditMenuStore.getState().mode === 'caret'
    ) {
      useEditMenuStore.getState().hide()
    }
    // iOS scrolls the page to keep a focused input above the keyboard, and
    // can leave it scrolled when the keyboard closes
    window.scrollTo(0, 0)
  }

  const handleInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const ev = e.nativeEvent as InputEvent
    useEditMenuStore.getState().hide()
    if (ev.inputType === 'insertText' && ev.data) {
      e.preventDefault()
      insertAtCursor(ev.data)
    }
    if (!ev.isComposing && !composingRef.current && props.ref.current) {
      resetPadding(props.ref.current)
    }
  }

  const handleCopy = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    e.clipboardData.setData('text/plain', displayedSelection())
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    const text = e.clipboardData.getData('text/plain')
    insertAtCursor(text)
  }

  const handleCut = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault()
    e.clipboardData.setData('text/plain', displayedSelection())
    deleteAtCursor(0)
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
      insertAtCursor(text)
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
      wrap="off"
      className="pointer-events-none fixed resize-none overflow-hidden whitespace-pre bg-transparent p-0 text-base leading-[24px] text-transparent caret-transparent opacity-[0.01] outline-none selection:bg-transparent data-[composing]:whitespace-normal data-[composing]:leading-normal data-[composing]:bg-card data-[composing]:text-foreground data-[composing]:caret-auto data-[composing]:opacity-100 data-[composing]:shadow-[0_0_0_1px_var(--border)]"
      rows={1}
      onKeyDown={(e) => handleEditorKeyDown(e)}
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
