import { isVertical } from './geometry'
import type { WritingMode } from './geometry'
import { positionToGrid } from './layout'
import type { Cell, Layout, Position } from './layout'
import { caretWorldRect } from './popover'
import type { DocumentStore } from './stores/document-store'
import { clamp } from './utils'

export const FINGER_OFFSET_Y = 58
export const EDGE_MARGIN = 10

const MIN_MAGNIFIER_SCALE = 1.2
const MAX_MAGNIFIER_SCALE = 6.0
const FINGER_CLEARANCE = 24

export type MagnifierTarget =
  | { kind: 'caret'; x: number; y: number; pos: Position }
  | {
      kind: 'handle'
      side: 'start' | 'end'
      x: number
      y: number
      pos: Position
    }

export interface MagnifierLayoutInput {
  fingerX: number
  fingerY: number
  viewport: { width: number; height: number }
  keyboardHeight: number
  loupeWidth: number
  loupeHeight: number
  topInset?: number
}

export interface MagnifierLayout {
  left: number
  top: number
}

export interface MagnifierTransform {
  scale: number
  tx: number
  ty: number
  caretWorld: { x: number; y: number; width: number; height: number }
}

export interface MagnifierRow {
  row: number
  pageIndex: number
  lineInPage: number
  cells: Cell[]
}

export function computeMagnifierPosition(
  input: MagnifierLayoutInput,
): MagnifierLayout {
  const {
    fingerX,
    fingerY,
    viewport,
    keyboardHeight,
    loupeWidth,
    loupeHeight,
    topInset = 0,
  } = input

  const minTop = EDGE_MARGIN + topInset
  const usableBottom = Math.max(0, viewport.height - keyboardHeight)
  const maxTop = Math.max(minTop, usableBottom - loupeHeight - EDGE_MARGIN)
  const preferredAbove = fingerY - FINGER_OFFSET_Y - loupeHeight
  const preferredBelow = fingerY + FINGER_OFFSET_Y
  let top: number
  if (preferredAbove >= minTop) {
    top = clamp(preferredAbove, minTop, maxTop)
  } else if (
    minTop + loupeHeight > fingerY - FINGER_CLEARANCE &&
    preferredBelow + loupeHeight <= usableBottom - EDGE_MARGIN
  ) {
    top = preferredBelow
  } else {
    top = clamp(preferredAbove, minTop, maxTop)
  }

  const maxLeft = Math.max(
    EDGE_MARGIN,
    viewport.width - loupeWidth - EDGE_MARGIN,
  )
  const left = clamp(fingerX - loupeWidth / 2, EDGE_MARGIN, maxLeft)

  return { left, top }
}

export function loupeDimensions(writingMode: WritingMode): {
  width: number
  height: number
} {
  return isVertical(writingMode)
    ? { width: 88, height: 132 }
    : { width: 156, height: 80 }
}

export function computeMagnifierTransform(
  document: DocumentStore,
  layout: Layout,
  cameraZoom: number,
  pos: Position,
  loupeSize: { width: number; height: number },
  magnification = 1.45,
): MagnifierTransform {
  const caretWorld = caretWorldRect(document, layout, pos)
  const scale = clamp(
    cameraZoom * magnification,
    MIN_MAGNIFIER_SCALE,
    MAX_MAGNIFIER_SCALE,
  )
  const cx = caretWorld.x + caretWorld.width / 2
  const cy = caretWorld.y + caretWorld.height / 2
  const tx = loupeSize.width / 2 - cx * scale
  const ty = loupeSize.height / 2 - cy * scale
  return { scale, tx, ty, caretWorld }
}

export function visibleMagnifierWindow(
  layout: Layout,
  document: DocumentStore,
  pos: Position,
  radiusRows = 2,
  radiusCols = 4,
): MagnifierRow[] {
  if (layout.lines.length === 0) return []
  const { row, col } = positionToGrid(layout, pos)
  const linesPerPage = document.linesPerPage()

  const startRow = Math.max(0, row - radiusRows)
  const endRow = Math.min(layout.lines.length - 1, row + radiusRows)
  const startCol = Math.max(0, col - radiusCols)
  const endCol = Math.min(layout.columns - 1, col + radiusCols)

  const windowRows: MagnifierRow[] = []
  for (let r = startRow; r <= endRow; r++) {
    const pageIndex = Math.floor(r / linesPerPage)
    const lineInPage = r - pageIndex * linesPerPage
    const cells =
      startCol <= endCol ? layout.rows[r].slice(startCol, endCol + 1) : []
    windowRows.push({ row: r, pageIndex, lineInPage, cells })
  }
  return windowRows
}
