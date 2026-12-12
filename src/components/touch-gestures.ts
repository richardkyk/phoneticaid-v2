import { useCursorStore } from '@/lib/stores/cursor-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useLexiconStore } from '@/lib/hsk'
import { getText } from '@/lib/piece-table'
import { sentenceAt } from '@/lib/sentences'
import { getAnalysis } from '@/lib/words'
import { useEditMenuStore } from './edit-menu'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useUiStore } from '@/lib/stores/ui-store'
import type React from 'react'
import { useCallback, useMemo, useRef } from 'react'

// The word containing the character at `index` (absolute offsets, end is
// exclusive), or just the character when it isn't in a word
export const wordRange = (index: number): [number, number] => {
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
export const pinyinAt = (target: EventTarget) => {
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

// how long a finger rests before selecting, and how far it can move first
const LONG_PRESS_MS = 450
export const TOUCH_SLOP = 10
// time and distance between the taps of a double tap
const DOUBLE_TAP_MS = 350
const DOUBLE_TAP_DISTANCE = 30

// the character under a touch, -1 for none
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

interface TouchActions {
  // the selection follows the pointer until it's lifted
  followPointer: (pointerId: number, word?: [number, number]) => void
  placeCaret: (x: number, y: number) => void
  closeKeyboard: () => void
}

// Selecting with a finger, which otherwise pans: a long press selects the
// word under it (dragging then extends the selection), and a double tap
// selects the sentence. Either is translated.
export function useTouchGestures(actions: TouchActions) {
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
