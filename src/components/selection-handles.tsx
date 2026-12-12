import { useEffect, useRef } from 'react'
import { useCameraStore } from '@/lib/stores/camera-store'
import { useCursorStore, useSelection } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { getLayout } from '@/lib/layout'
import type { Position } from '@/lib/layout'
import { isVertical } from '@/lib/geometry'
import { caretViewportRect } from '@/lib/popover'
import { clamp } from '@/lib/utils'
import { useEditMenuStore } from './edit-menu'
import { useMagnifierStore } from './magnifier-loupe'

// size of the knob, and of the area around it a finger can grab
const KNOB = 12
const HIT = 44
// inner edge margin (px) that triggers edge auto-panning on full-screen phones
const AUTO_PAN_EDGE = 24

interface SelectionHandlesProps {
  // the caret position (absolute offset) for a point in client px
  indexAtPoint: (x: number, y: number) => number | null
  viewportRef: React.RefObject<HTMLDivElement | null>
}
// Handles at either end of a finger's selection, dragged to move that end.
// The selection is translated again once a handle is let go.
export function SelectionHandles(props: SelectionHandlesProps) {
  const touchSelection = useCursorStore((state) => state.touchSelection)
  const selection = useSelection()
  if (!touchSelection || !selection) return null
  return (
    <Handles
      selection={selection}
      indexAtPoint={props.indexAtPoint}
      viewportRef={props.viewportRef}
    />
  )
}

interface HandlesProps extends SelectionHandlesProps {
  selection: { start: Position; end: Position }
}
// only mounted while shown, so panning doesn't re-render it while it's hidden
function Handles(props: HandlesProps) {
  const { selection } = props
  const document = useDocumentStore()
  const camera = useCameraStore()
  const pt = useProjectsStore((state) => state.getActiveProject().pt)

  const layout = getLayout(pt, document.columns)
  const vertical = isVertical(document.writingMode)
  return (
    <>
      {(['start', 'end'] as const).map((side) => {
        const pos = selection[side]
        const rect = caretViewportRect(document, layout, camera, pos)
        return (
          <Handle
            key={side}
            side={side}
            rect={rect}
            vertical={vertical}
            other={side === 'start' ? selection.end : selection.start}
            indexAtPoint={props.indexAtPoint}
            viewportRef={props.viewportRef}
          />
        )
      })}
    </>
  )
}

interface HandleProps {
  side: 'start' | 'end'
  rect: { left: number; top: number; width: number; height: number }
  vertical: boolean
  // the other end of the selection, which stays put while this one is dragged
  other: Position
  indexAtPoint: (x: number, y: number) => number | null
  viewportRef: React.RefObject<HTMLDivElement | null>
}
function Handle(props: HandleProps) {
  const { side, rect, vertical } = props
  const drag = useRef<{
    pointerId: number
    fixed: number
    activeSide: 'start' | 'end'
    dx: number
    dy: number
    clientX: number
    clientY: number
  } | null>(null)
  const autoPanRef = useRef<number | null>(null)
  const lastPanTimeRef = useRef<number | null>(null)
  const indexAtPointRef = useRef(props.indexAtPoint)
  indexAtPointRef.current = props.indexAtPoint
  const viewportRefRef = useRef(props.viewportRef)
  viewportRefRef.current = props.viewportRef

  useEffect(() => {
    return () => {
      if (autoPanRef.current !== null) {
        cancelAnimationFrame(autoPanRef.current)
        autoPanRef.current = null
      }
      if (drag.current) {
        drag.current = null
        useMagnifierStore.getState().hide()
      }
    }
  }, [])

  const showMagnifier = (
    clientX: number,
    clientY: number,
    activeSide: 'start' | 'end',
  ) => {
    const viewportEl = viewportRefRef.current.current
    const selection = useCursorStore.getState().getSelection()
    if (!viewportEl || !selection) return
    const viewRect = viewportEl.getBoundingClientRect()
    useMagnifierStore.getState().show({
      kind: 'handle',
      side: activeSide,
      x: clientX - viewRect.left,
      y: clientY - viewRect.top,
      pos: selection[activeSide],
    })
  }

  const updateSelection = (clientX: number, clientY: number) => {
    const d = drag.current
    if (!d) return
    const index = indexAtPointRef.current(clientX + d.dx, clientY + d.dy)
    // the selection keeps at least a character
    if (index !== null && index !== d.fixed) {
      d.activeSide = index < d.fixed ? 'start' : 'end'
      useCursorStore
        .getState()
        .selectRange(Math.min(index, d.fixed), Math.max(index, d.fixed), false)
    }
    showMagnifier(clientX, clientY, d.activeSide)
  }

  const autoPan = (time: number) => {
    autoPanRef.current = null
    const d = drag.current
    const viewportEl = viewportRefRef.current.current
    const lastTime = lastPanTimeRef.current ?? time
    lastPanTimeRef.current = null
    if (!d || !viewportEl) return

    const viewRect = viewportEl.getBoundingClientRect()
    const keyboardHeight = useCameraStore.getState().keyboardHeight
    const usableBottom = Math.max(
      viewRect.top,
      viewRect.bottom - keyboardHeight,
    )
    const edgeX = viewRect.width > AUTO_PAN_EDGE * 2 ? AUTO_PAN_EDGE : 0
    const edgeY =
      usableBottom - viewRect.top > AUTO_PAN_EDGE * 2 ? AUTO_PAN_EDGE : 0
    const distance = (pos: number, start: number, end: number) =>
      pos < start ? pos - start : pos > end ? pos - end : 0
    const dx = distance(
      d.clientX,
      viewRect.left + edgeX,
      viewRect.right - edgeX,
    )
    const dy = distance(d.clientY, viewRect.top + edgeY, usableBottom - edgeY)
    if (dx === 0 && dy === 0) return

    const elapsed = Math.min(time - lastTime, 100) / 1000
    useCameraStore
      .getState()
      .panBy(
        -clamp(dx * 10, -2000, 2000) * elapsed,
        -clamp(dy * 10, -2000, 2000) * elapsed,
      )
    updateSelection(d.clientX, d.clientY)
    lastPanTimeRef.current = time
    autoPanRef.current = requestAnimationFrame(autoPan)
  }

  // the bar runs along the caret, with the knob off its start (top or left)
  // or end (bottom or right)
  const centerX = rect.left + rect.width / 2
  const centerY = rect.top + rect.height / 2
  const knob = vertical
    ? {
        x:
          side === 'start'
            ? rect.left - KNOB / 2
            : rect.left + rect.width + KNOB / 2,
        y: centerY,
      }
    : {
        x: centerX,
        y:
          side === 'start'
            ? rect.top - KNOB / 2
            : rect.top + rect.height + KNOB / 2,
      }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.stopPropagation()
    // dragged from where it was grabbed, so the finger doesn't cover the
    // caret it's moving. The caret's rect is relative to the editor (below
    // the header), the pointer to the page.
    const origin = (
      e.currentTarget.offsetParent as HTMLElement | null
    )?.getBoundingClientRect()
    drag.current = {
      pointerId: e.pointerId,
      fixed: props.other.index,
      activeSide: side,
      dx: centerX + (origin?.left ?? 0) - e.clientX,
      dy: centerY + (origin?.top ?? 0) - e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
    useEditMenuStore.getState().hide()
    showMagnifier(e.clientX, e.clientY, side)
  }
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d || e.pointerId !== d.pointerId) return
    d.clientX = e.clientX
    d.clientY = e.clientY
    updateSelection(e.clientX, e.clientY)
    if (autoPanRef.current === null) {
      autoPanRef.current = requestAnimationFrame(autoPan)
    }
  }
  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== drag.current?.pointerId) return
    drag.current = null
    if (autoPanRef.current !== null) {
      cancelAnimationFrame(autoPanRef.current)
      autoPanRef.current = null
    }
    lastPanTimeRef.current = null
    useMagnifierStore.getState().hide()
    useEditMenuStore.getState().openSelection()
    useTranslateStore.getState().translateSelection()
  }

  return (
    <>
      <div
        className="pointer-events-none absolute z-10 bg-[#007aff] print:hidden"
        style={
          vertical
            ? {
                left: rect.left,
                top: centerY - 1,
                width: rect.width,
                height: 2,
              }
            : {
                left: centerX - 1,
                top: rect.top,
                width: 2,
                height: rect.height,
              }
        }
      />
      <div
        className="absolute z-10 flex touch-none items-center justify-center select-none [-webkit-touch-callout:none] print:hidden"
        style={{
          left: knob.x - HIT / 2,
          top: knob.y - HIT / 2,
          width: HIT,
          height: HIT,
        }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div
          className="rounded-full bg-[#007aff] shadow"
          style={{ width: KNOB, height: KNOB }}
        />
      </div>
    </>
  )
}
