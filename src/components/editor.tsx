import { currentLayout, useCursorStore } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { insertAtCursor } from '@/lib/stores/piece-table-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { hitTest } from '@/lib/geometry'
import { findSegmentIndexAtChar, segmentSeekMs } from '@/lib/karaoke'
import { useCameraStore } from '@/lib/stores/camera-store'
import { clamp, cn } from '@/lib/utils'
import { gridToPosition } from '@/lib/layout'
import { SelectionHandles } from './selection-handles'
import {
  EditMenu,
  clearEditMenuInteracting,
  useEditMenuStore,
} from './edit-menu'
import { MagnifierLoupe, useMagnifierStore } from './magnifier-loupe'
import { HiddenInput, handleEditorKeyDown } from './hidden-input'
import {
  TOUCH_SLOP,
  pinyinAt,
  useDrawerTap,
  useTouchGestures,
  wordRange,
} from './touch-gestures'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { shouldAutoFocusEditor } from '@/hooks/use-mobile'
import React, { Fragment, useCallback, useEffect, useRef } from 'react'

// Inner edge margin (px) that triggers auto-panning during touch drags.
const TOUCH_AUTO_PAN_EDGE = 24

type DragMode =
  | {
      kind: 'selection'
      pointerId: number
      wordAnchor: [number, number] | null
      isTouch: boolean
    }
  | {
      kind: 'caret'
      pointerId: number
      startX: number
      startY: number
      moved: boolean
    }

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

// Converts client px to editor-viewport px.
const clientToViewport = (
  viewportEl: HTMLElement,
  clientX: number,
  clientY: number,
) => {
  const rect = viewportEl.getBoundingClientRect()
  return { x: clientX - rect.left, y: clientY - rect.top }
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
  const karaokeActive = useKaraokeStore((state) => state.active)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const dragRef = useRef<DragMode | null>(null)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const autoPanRef = useRef<number | null>(null)
  const lastPanTimeRef = useRef<number | null>(null)
  const keepKeyboardClosedRef = useRef(false)
  const suppressNextClickRef = useRef(false)
  const cancelKaraokeTapRef = useRef<(() => void) | null>(null)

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

  const seekAtPoint = useCallback(
    (target: EventTarget | null, clientX: number, clientY: number) => {
      const source = useProjectsStore.getState().getActiveProject().source
      const segments = source?.segments
      if (!segments?.length) return
      const indexedEl =
        target instanceof HTMLElement
          ? target.closest<HTMLElement>('[data-index]')
          : null
      const rawIndex = indexedEl ? Number(indexedEl.dataset.index) : -1
      const charIndex =
        Number.isInteger(rawIndex) && rawIndex >= 0
          ? rawIndex
          : indexAtPoint(clientX, clientY)
      if (charIndex === null) return
      const segIndex = findSegmentIndexAtChar(segments, charIndex)
      if (segIndex < 0) return
      const karaoke = useKaraokeStore.getState()
      if (karaoke.loopSegmentIndex !== null) {
        karaoke.setLoopSegmentIndex(segIndex)
      }
      karaoke.requestSeek(
        segmentSeekMs(segments[segIndex].startMs, source?.syncOffsetMs),
      )
    },
    [indexAtPoint],
  )

  // a tap puts the caret there, like a click
  const placeCaret = useCallback((x: number, y: number) => {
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
  }, [])

  // Updates the caret or selection under the active drag pointer.
  const updateDragTarget = useCallback(() => {
    const drag = dragRef.current
    const pointer = pointerRef.current
    const viewportEl = props.viewportRef.current
    if (!drag || !pointer || !viewportEl) return

    if (drag.kind === 'caret') {
      placeCaret(pointer.x, pointer.y)
      const { x, y } = clientToViewport(viewportEl, pointer.x, pointer.y)
      useMagnifierStore.getState().show({
        kind: 'caret',
        x,
        y,
        pos: useCursorStore.getState().getPosition(),
      })
      return
    }

    if (drag.wordAnchor) {
      const index = indexAtPoint(pointer.x, pointer.y)
      if (index === null) return
      let [start, end] = drag.wordAnchor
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
  }, [indexAtPoint, placeCaret])

  // Pans while the pointer is dragged near or past viewport edges, faster the
  // further out it moves.
  const autoPan = useCallback(
    (time: number) => {
      autoPanRef.current = null
      const drag = dragRef.current
      const pointer = pointerRef.current
      const viewportEl = props.viewportRef.current
      const lastTime = lastPanTimeRef.current ?? time
      lastPanTimeRef.current = null
      if (!drag || !pointer || !viewportEl) return

      const rect = viewportEl.getBoundingClientRect()
      const touchDrag = drag.kind === 'caret' || drag.isTouch
      const keyboardHeight = touchDrag
        ? useCameraStore.getState().keyboardHeight
        : 0
      const usableBottom = Math.max(rect.top, rect.bottom - keyboardHeight)
      const edgeX =
        touchDrag && rect.width > TOUCH_AUTO_PAN_EDGE * 2
          ? TOUCH_AUTO_PAN_EDGE
          : 0
      const edgeY =
        touchDrag && usableBottom - rect.top > TOUCH_AUTO_PAN_EDGE * 2
          ? TOUCH_AUTO_PAN_EDGE
          : 0

      const distance = (pos: number, start: number, end: number) =>
        pos < start ? pos - start : pos > end ? pos - end : 0
      const dx = distance(pointer.x, rect.left + edgeX, rect.right - edgeX)
      const dy = distance(pointer.y, rect.top + edgeY, usableBottom - edgeY)
      if (dx === 0 && dy === 0) return

      // px per second, time based so the speed doesn't depend on the frame rate
      const elapsed = Math.min(time - lastTime, 100) / 1000
      useCameraStore
        .getState()
        .panBy(
          -clamp(dx * 10, -2000, 2000) * elapsed,
          -clamp(dy * 10, -2000, 2000) * elapsed,
        )
      updateDragTarget()
      lastPanTimeRef.current = time
      autoPanRef.current = requestAnimationFrame(autoPan)
    },
    [updateDragTarget],
  )

  const handleDragMove = useCallback(
    (e: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || e.pointerId !== drag.pointerId) return
      pointerRef.current = { x: e.clientX, y: e.clientY }
      if (
        drag.kind === 'caret' &&
        !drag.moved &&
        Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) >
          TOUCH_SLOP
      ) {
        drag.moved = true
      }
      updateDragTarget()
      if (autoPanRef.current === null) {
        autoPanRef.current = requestAnimationFrame(autoPan)
      }
    },
    [updateDragTarget, autoPan],
  )

  const handleDragEnd = useCallback(
    (e: PointerEvent) => {
      const drag = dragRef.current
      if (!drag || e.pointerId !== drag.pointerId) return
      dragRef.current = null
      pointerRef.current = null
      delete props.viewportRef.current?.dataset.selecting
      if (autoPanRef.current !== null) {
        cancelAnimationFrame(autoPanRef.current)
        autoPanRef.current = null
      }
      lastPanTimeRef.current = null
      useMagnifierStore.getState().hide()

      window.removeEventListener('pointermove', handleDragMove)
      window.removeEventListener('pointerup', handleDragEnd)
      window.removeEventListener('pointercancel', handleDragEnd)

      if (drag.kind === 'caret') {
        suppressNextClickRef.current = true
        inputRef.current?.focus({ preventScroll: true })
        if (e.type === 'pointerup' && !drag.moved) {
          useEditMenuStore.getState().openCaret()
        }
        return
      }

      // A reading-mode touch selection keeps the keyboard closed and shows
      // EditMenu on pointer up; mouse/pen selection keeps keyboard focus and
      // auto-translates.
      if (e.pointerType !== 'touch') {
        inputRef.current?.focus({ preventScroll: true })
        useTranslateStore.getState().translateSelection()
      } else {
        suppressNextClickRef.current = true
        useEditMenuStore.getState().openSelection()
      }
    },
    [handleDragMove],
  )

  useEffect(() => {
    return () => {
      cancelKaraokeTapRef.current?.()
      cancelKaraokeTapRef.current = null
      if (autoPanRef.current !== null) {
        cancelAnimationFrame(autoPanRef.current)
        autoPanRef.current = null
      }
      useMagnifierStore.getState().hide()
      window.removeEventListener('pointermove', handleDragMove)
      window.removeEventListener('pointerup', handleDragEnd)
      window.removeEventListener('pointercancel', handleDragEnd)
    }
  }, [handleDragMove, handleDragEnd])

  useEffect(() => {
    if (karaokeActive) {
      dragRef.current = null
      pointerRef.current = null
      delete props.viewportRef.current?.dataset.selecting
      if (autoPanRef.current !== null) {
        cancelAnimationFrame(autoPanRef.current)
        autoPanRef.current = null
      }
      useMagnifierStore.getState().hide()
      useEditMenuStore.getState().hide()
      useReadingsStore.getState().setPicking(null)
      useCursorStore.getState().resetSelection()
      useCursorStore.getState().setFocused(false)
    } else {
      cancelKaraokeTapRef.current?.()
      cancelKaraokeTapRef.current = null
    }
  }, [karaokeActive, props.viewportRef])

  // Extends a selection following the pointer until lifted.
  const followPointer = (
    pointerId: number,
    word: [number, number] | undefined,
    isTouch: boolean,
  ) => {
    dragRef.current = {
      kind: 'selection',
      pointerId,
      wordAnchor: word ?? null,
      isTouch,
    }
    // Stops a touch from panning the canvas (see canvas.tsx).
    if (props.viewportRef.current)
      props.viewportRef.current.dataset.selecting = ''
    window.addEventListener('pointermove', handleDragMove)
    window.addEventListener('pointerup', handleDragEnd)
    window.addEventListener('pointercancel', handleDragEnd)
  }

  // Enters smooth caret-drag mode on long-press while editing.
  const followCaret = (pointerId: number, startX: number, startY: number) => {
    dragRef.current = {
      kind: 'caret',
      pointerId,
      startX,
      startY,
      moved: false,
    }
    pointerRef.current = { x: startX, y: startY }
    const viewportEl = props.viewportRef.current
    if (viewportEl) viewportEl.dataset.selecting = ''
    placeCaret(startX, startY)
    if (viewportEl) {
      const { x, y } = clientToViewport(viewportEl, startX, startY)
      useMagnifierStore.getState().show({
        kind: 'caret',
        x,
        y,
        pos: useCursorStore.getState().getPosition(),
      })
    }
    window.addEventListener('pointermove', handleDragMove)
    window.addEventListener('pointerup', handleDragEnd)
    window.addEventListener('pointercancel', handleDragEnd)
  }

  // Closes the on-screen keyboard while a reading-mode selection is active.
  const closeKeyboard = () => {
    inputRef.current?.blur()
  }

  const setKeepKeyboardClosed = (keepClosed: boolean) => {
    keepKeyboardClosedRef.current = keepClosed
  }

  const suppressNextClick = () => {
    suppressNextClickRef.current = true
  }

  const touch = useTouchGestures({
    followPointer: (pointerId, word) => followPointer(pointerId, word, true),
    followCaret,
    placeCaret,
    closeKeyboard,
    setKeepKeyboardClosed,
    suppressNextClick,
  })

  const lastPointerTypeRef = useRef('')
  // the press started while the settings drawer was open
  const drawerPressRef = useRef(false)
  const drawerTap = useDrawerTap()

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    lastPointerTypeRef.current = e.pointerType
    suppressNextClickRef.current = false
    clearEditMenuInteracting()
    const menuWasOpen = useEditMenuStore.getState().mode !== 'closed'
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
    if (karaokeActive) {
      cancelKaraokeTapRef.current?.()
      cancelKaraokeTapRef.current = null

      if (e.pointerType === 'touch') {
        if (!e.isPrimary) return
        const pointerId = e.pointerId
        const startX = e.clientX
        const startY = e.clientY
        const tapTarget = e.target
        let moved = false

        const cleanup = () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
          window.removeEventListener('pointercancel', onCancel)
          if (cancelKaraokeTapRef.current === cleanup) {
            cancelKaraokeTapRef.current = null
          }
        }
        const onMove = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return
          if (
            Math.hypot(ev.clientX - startX, ev.clientY - startY) >= TOUCH_SLOP
          ) {
            moved = true
          }
        }
        const onCancel = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return
          cleanup()
        }
        const onUp = (ev: PointerEvent) => {
          if (ev.pointerId !== pointerId) return
          cleanup()
          if (
            !moved &&
            Math.hypot(ev.clientX - startX, ev.clientY - startY) < TOUCH_SLOP
          ) {
            seekAtPoint(tapTarget, ev.clientX, ev.clientY)
          }
        }

        cancelKaraokeTapRef.current = cleanup
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
        window.addEventListener('pointercancel', onCancel)
        return
      }

      seekAtPoint(e.target, e.clientX, e.clientY)
      return
    }

    // clicking pinyin picks its reading
    const pinyinIndex = e.pointerType === 'touch' ? -1 : pinyinAt(e.target)
    if (pinyinIndex >= 0) {
      useReadingsStore.getState().setPicking(pinyinIndex)
      return
    }

    // Touch gestures handle taps, multi-taps, and long presses on pages.
    if (e.pointerType === 'touch') {
      keepKeyboardClosedRef.current = false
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
    followPointer(e.pointerId, undefined, false)
  }

  useEffect(() => {
    const focusInput = () => inputRef.current?.focus({ preventScroll: true })

    const handleKeyDown = (e: KeyboardEvent) => {
      if (useKaraokeStore.getState().active) {
        if (e.defaultPrevented) return
        if (isKaraokeShortcutBlocked(document.activeElement, e.target)) return
        if (e.key === 'Escape') {
          e.preventDefault()
          useKaraokeStore.getState().exit()
          return
        }
        if (e.metaKey || e.ctrlKey || e.altKey) return
        if (e.key === ' ') {
          e.preventDefault()
          useKaraokeStore.getState().requestPlayToggle()
          return
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          const { currentMs, durationMs } = useKaraokeStore.getState()
          const nextMs =
            e.key === 'ArrowLeft'
              ? Math.max(0, currentMs - 5000)
              : durationMs > 0
                ? Math.min(durationMs, currentMs + 5000)
                : currentMs + 5000
          useKaraokeStore.getState().requestSeek(nextMs)
        }
        return
      }
      if (e.defaultPrevented || !shouldRedirectKey(e)) return
      focusInput()
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        // the browser doesn't reliably deliver the typed character to the
        // newly focused input, so insert it ourselves
        e.preventDefault()
        insertAtCursor(e.key)
        return
      }
      // shortcuts are handled here, pastes follow the focus to the input
      handleEditorKeyDown(e)
    }
    // pastes that don't land in a text field (e.g. on the page background)
    const handlePaste = (e: ClipboardEvent) => {
      if (useKaraokeStore.getState().active) return
      const target = e.target as HTMLElement
      if (
        e.defaultPrevented ||
        target.closest('input, textarea, select, [contenteditable]')
      ) {
        return
      }
      e.preventDefault()
      focusInput()
      insertAtCursor(e.clipboardData?.getData('text/plain') ?? '')
    }
    const handleWindowFocus = () => {
      if (useKaraokeStore.getState().active || !shouldAutoFocusEditor()) return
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
    if (karaokeActive) return
    e.preventDefault()
    // it closed the settings drawer, rather than opening the keyboard
    if (drawerPressRef.current) return
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false
      return
    }
    if (lastPointerTypeRef.current === 'touch') {
      // tapping off the pages closes the keyboard, as elsewhere on phones
      if (!(e.target as HTMLElement).closest('[data-page]')) {
        closeKeyboard()
        useEditMenuStore.getState().hide()
        useUiStore.getState().setMobileChromeHidden(false)
        return
      }
      if (keepKeyboardClosedRef.current) {
        keepKeyboardClosedRef.current = false
        return
      }
    }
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
        onMouseDown={(e) => {
          if (
            document.activeElement === inputRef.current &&
            (e.target as HTMLElement).closest('[data-page]')
          ) {
            e.preventDefault()
          }
        }}
        onClick={handleClick}
      >
        {props.children}
      </div>
      {!karaokeActive && (
        <Fragment>
          <SelectionHandles
            indexAtPoint={indexAtPoint}
            viewportRef={props.viewportRef}
          />
          <EditMenu />
          <MagnifierLoupe />
          <HiddenInput ref={inputRef} />
        </Fragment>
      )}
    </Fragment>
  )
}

const isKaraokeShortcutBlocked = (
  activeEl: Element | null,
  eventTarget: EventTarget | null,
) => {
  const selector = 'input, textarea, select, [contenteditable], [role="dialog"]'
  if (activeEl instanceof HTMLElement && activeEl.closest(selector)) {
    return true
  }
  if (eventTarget instanceof HTMLElement && eventTarget.closest(selector)) {
    return true
  }
  return false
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
