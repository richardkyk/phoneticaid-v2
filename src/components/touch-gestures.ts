import { useCursorStore } from '@/lib/stores/cursor-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { activeAnalysis, useProjectsStore } from '@/lib/stores/projects-store'
import { getText } from '@/lib/piece-table'
import { sentenceAt } from '@/lib/sentences'
import { useEditMenuStore } from './edit-menu'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useUiStore } from '@/lib/stores/ui-store'
import type React from 'react'
import { useCallback, useMemo, useRef } from 'react'

// The word containing the character at `index` (absolute offsets, end is
// exclusive), or just the character when it isn't in a word
export const wordRange = (index: number): [number, number] => {
  const { words, wordAt } = activeAnalysis()
  const word = words[wordAt[index]]
  return word ? [word.start, word.end] : [index, index + 1]
}

// The character index of a selectable non-whitespace character adjacent to
// `cursorIndex`, or -1 when there is none.
export const selectableIndexAtCaret = (text: string, cursorIndex: number) => {
  if (text.length === 0) return -1
  if (cursorIndex < text.length && !/\s/.test(text[cursorIndex] ?? '')) {
    return cursorIndex
  }
  if (cursorIndex > 0 && !/\s/.test(text[cursorIndex - 1] ?? '')) {
    return cursorIndex - 1
  }
  return -1
}

// Selects the word around the current caret as a touch selection and switches
// EditMenu to selection mode without blurring the keyboard.
export const selectWordAtCaret = () => {
  const cursor = useCursorStore.getState()
  const text = getText(useProjectsStore.getState().getActiveProject().pt)
  const index = selectableIndexAtCaret(text, cursor.index)
  if (index < 0) return false
  const [start, end] = wordRange(index)
  cursor.selectRange(start, end, false)
  cursor.setTouchSelection(true)
  useEditMenuStore.getState().openSelection()
  useTranslateStore.getState().translateSelection()
  return true
}

// Whether client point (x, y) is within `radius` px of #cursor's bounding rect.
// Works in both horizontal and vertical writing modes.
export const isNearCaret = (x: number, y: number, radius = 28) => {
  const rect = document.getElementById('cursor')?.getBoundingClientRect()
  if (!rect || (rect.width === 0 && rect.height === 0)) return false
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0
  return Math.hypot(dx, dy) <= radius
}

// The character whose pinyin is under the pointer, -1 for none (or when it
// has no pinyin)
export const pinyinAt = (target: EventTarget) => {
  const el = (target as HTMLElement).closest<HTMLElement>('[data-pinyin]')
  if (!el) return -1
  const index = Number(el.dataset.index)
  if (!(index >= 0)) return -1
  const { pinyin } = activeAnalysis()
  return pinyin[index] ? index : -1
}

// How long a finger rests before entering long-press mode, and movement slop.
export const LONG_PRESS_MS = 400
export const TOUCH_SLOP = 10
// Time and distance thresholds for multi-tap chains (single -> double -> triple).
export const MULTI_TAP_MS = 350
export const MULTI_TAP_DISTANCE = 30

// The character under a touch, -1 for none
const cellIndex = (target: EventTarget) => {
  const el = (target as HTMLElement).closest<HTMLElement>('[data-index]')
  return el ? Number(el.dataset.index) : -1
}

// Closes the settings drawer on a tap, but not a pan or a pinch
export function useDrawerTap() {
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

export interface TouchActions {
  // Extends a reading-mode touch selection word-by-word until pointer up.
  followPointer: (pointerId: number, word?: [number, number]) => void
  // Enters editing-mode caret drag until pointer up.
  followCaret: (pointerId: number, startX: number, startY: number) => void
  placeCaret: (x: number, y: number) => void
  closeKeyboard: () => void
  // Tells Editor.handleClick whether the synthetic click following this touch
  // must keep the software keyboard closed.
  setKeepKeyboardClosed: (keepClosed: boolean) => void
  // Suppresses the synthetic click after a menu-toggle tap so the view does
  // not unexpectedly pan or re-trigger focus logic.
  suppressNextClick: () => void
}

interface TapChain {
  count: 1 | 2 | 3
  time: number
  x: number
  y: number
  focusedAtFirstTap: boolean
}

interface ActivePress {
  pointerId: number
  x: number
  y: number
  index: number
  onPinyin: boolean
  menuWasOpen: boolean
  focusedAtDown: boolean
  nearCaret: boolean
  timer: number
}

// Touch gesture state machine for single/double/triple tap and long-press
// (reading-mode word selection vs editing-mode caret drag).
export function useTouchGestures(actions: TouchActions) {
  const actionsRef = useRef(actions)
  actionsRef.current = actions
  return useMemo(() => createTouchGestures(() => actionsRef.current), [])
}

export function createTouchGestures(getActions: () => TouchActions) {
  let press: ActivePress | null = null
  let lastTap: TapChain | null = null
  // Tracks every active touch pointer so a second finger landing mid-pan or
  // mid-pinch cannot start a stray tap or long press.
  const activeTouches = new Set<number>()

  const removeActiveTouch = (e: PointerEvent) => {
    if (!activeTouches.delete(e.pointerId)) return
    if (activeTouches.size === 0) {
      window.removeEventListener('pointerup', removeActiveTouch, true)
      window.removeEventListener('pointercancel', removeActiveTouch, true)
    }
  }

  const trackActiveTouch = (pointerId: number) => {
    const wasEmpty = activeTouches.size === 0
    activeTouches.add(pointerId)
    if (wasEmpty) {
      window.addEventListener('pointerup', removeActiveTouch, true)
      window.addEventListener('pointercancel', removeActiveTouch, true)
    }
  }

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
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > TOUCH_SLOP) {
      // It is a pan, so drop any tap chain and prevent stray click focus.
      lastTap = null
      getActions().setKeepKeyboardClosed(true)
      cancelPress()
    }
  }

  const applyRangeSelection = (
    start: number,
    end: number,
    focusedAtFirstTap: boolean,
  ) => {
    const actions = getActions()
    if (!focusedAtFirstTap) {
      actions.closeKeyboard()
      actions.setKeepKeyboardClosed(true)
    } else {
      actions.setKeepKeyboardClosed(false)
    }
    const cursor = useCursorStore.getState()
    cursor.selectRange(start, end, false)
    cursor.setTouchSelection(true)
    useEditMenuStore.getState().openSelection()
    useTranslateStore.getState().translateSelection()
  }

  const handleUp = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.pointerId) return
    const { index, onPinyin, menuWasOpen, focusedAtDown, nearCaret } = press
    cancelPress()

    const now = performance.now()
    const withinChain =
      lastTap !== null &&
      lastTap.count < 3 &&
      now - lastTap.time < MULTI_TAP_MS &&
      Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) <
        MULTI_TAP_DISTANCE

    const count: 1 | 2 | 3 = withinChain ? ((lastTap!.count + 1) as 2 | 3) : 1
    const focusedAtFirstTap = withinChain
      ? lastTap!.focusedAtFirstTap
      : focusedAtDown

    const actions = getActions()

    if (count === 1) {
      if (onPinyin) {
        lastTap = null
        useReadingsStore.getState().setPicking(index)
        useRevealStore.getState().setHovered(index, true, false)
        actions.setKeepKeyboardClosed(true)
        return
      }

      lastTap = {
        count: 1,
        time: now,
        x: e.clientX,
        y: e.clientY,
        focusedAtFirstTap,
      }

      const cursor = useCursorStore.getState()
      const selection = cursor.touchSelection && cursor.getSelection()
      if (
        selection &&
        index >= selection.start.index &&
        index < selection.end.index
      ) {
        if (!menuWasOpen) useEditMenuStore.getState().openSelection()
        if (focusedAtDown) actions.suppressNextClick()
        else actions.setKeepKeyboardClosed(true)
        return
      }

      if (!selection && focusedAtDown && nearCaret) {
        if (!menuWasOpen) useEditMenuStore.getState().openCaret()
        actions.suppressNextClick()
        return
      }

      actions.placeCaret(e.clientX, e.clientY)
      actions.setKeepKeyboardClosed(false)
      useRevealStore
        .getState()
        .setHovered(index >= 0 ? index : null, false, false)
      return
    }

    if (count === 2) {
      if (index < 0 || onPinyin) {
        lastTap = null
        return
      }
      lastTap = {
        count: 2,
        time: now,
        x: e.clientX,
        y: e.clientY,
        focusedAtFirstTap,
      }
      const [start, end] = wordRange(index)
      applyRangeSelection(start, end, focusedAtFirstTap)
      return
    }

    // Triple tap selects the sentence containing `index`.
    lastTap = null
    if (index < 0 || onPinyin) return
    const { pt } = useProjectsStore.getState().getActiveProject()
    const [start, end] = sentenceAt(getText(pt), index)
    if (start === end) return
    applyRangeSelection(start, end, focusedAtFirstTap)
  }

  const handlePointerDown = (
    e: Pick<React.PointerEvent, 'pointerId' | 'clientX' | 'clientY' | 'target'>,
    menuWasOpen: boolean,
  ) => {
    const otherFingerDown = activeTouches.size > 0
    trackActiveTouch(e.pointerId)
    // A second finger is a pinch, not a tap or long press.
    if (press || otherFingerDown) {
      cancelPress()
      lastTap = null
      return
    }
    const index = cellIndex(e.target)
    const onPinyin = pinyinAt(e.target) >= 0
    const focusedAtDown = useCursorStore.getState().focused
    const nearCaret =
      focusedAtDown && !onPinyin && isNearCaret(e.clientX, e.clientY)
    const { pointerId, clientX: x, clientY: y } = e

    const timer = window.setTimeout(() => {
      cancelPress()
      lastTap = null
      const actions = getActions()
      if (useCursorStore.getState().focused) {
        actions.setKeepKeyboardClosed(false)
        actions.followCaret(pointerId, x, y)
        return
      }
      if (index < 0) return
      const word = wordRange(index)
      actions.closeKeyboard()
      actions.setKeepKeyboardClosed(true)
      const cursor = useCursorStore.getState()
      cursor.selectRange(word[0], word[1], false)
      cursor.setTouchSelection(true)
      actions.followPointer(pointerId, word)
    }, LONG_PRESS_MS)

    press = {
      pointerId,
      x,
      y,
      index,
      onPinyin,
      menuWasOpen,
      focusedAtDown,
      nearCaret,
      timer,
    }
    window.addEventListener('pointermove', handleMove)
    window.addEventListener('pointerup', handleUp)
    window.addEventListener('pointercancel', cancelPress)
  }

  return { handlePointerDown, cancelPress }
}
