import { spanRect } from './geometry'
import { positionToGrid } from './layout'
import type { Layout, Position } from './layout'
import { caretViewportRect } from './popover'
import { pageTop } from './stores/camera-store'
import type { DocumentStore } from './stores/document-store'
import { clamp } from './utils'

const EDGE_MARGIN = 8
const ARROW_INSET = 16

export interface MenuTargetBounds {
  left: number
  right: number
  top: number
  bottom: number
}

export interface EditMenuLayoutInput {
  target: MenuTargetBounds
  viewport: { width: number; height: number }
  keyboardHeight: number
  menuWidth: number
  menuHeight: number
  clearanceAbove: number
  clearanceBelow: number
  popoverAbove: boolean
  topInset?: number
}

export interface EditMenuLayout {
  left: number
  top: number
  placement: 'above' | 'below'
  arrowLeft: number
}

export interface ViewportCamera {
  x: number
  y: number
  zoom: number
  viewport: { width: number; height: number }
}

export function computeEditMenuPosition(
  input: EditMenuLayoutInput,
): EditMenuLayout {
  const {
    target,
    viewport,
    keyboardHeight,
    menuWidth,
    menuHeight,
    clearanceAbove,
    clearanceBelow,
    popoverAbove,
    topInset = 0,
  } = input

  const minTop = EDGE_MARGIN + topInset
  const usableBottom = Math.max(0, viewport.height - keyboardHeight)
  const fitsAbove = target.top - clearanceAbove - menuHeight >= minTop
  const fitsBelow =
    target.bottom + clearanceBelow + menuHeight <= usableBottom - EDGE_MARGIN

  const maxTop = Math.max(minTop, usableBottom - menuHeight - EDGE_MARGIN)

  let placement: 'above' | 'below'
  let top: number
  if (fitsAbove && !popoverAbove) {
    placement = 'above'
    top = target.top - clearanceAbove - menuHeight
  } else if (fitsBelow) {
    placement = 'below'
    top = target.bottom + clearanceBelow
  } else if (fitsAbove) {
    placement = 'above'
    top = target.top - clearanceAbove - menuHeight
  } else {
    placement = popoverAbove ? 'below' : 'above'
    const preferred =
      placement === 'above'
        ? target.top - clearanceAbove - menuHeight
        : target.bottom + clearanceBelow
    top = clamp(preferred, minTop, maxTop)
  }

  const targetCenterX = (target.left + target.right) / 2
  const maxLeft = Math.max(
    EDGE_MARGIN,
    viewport.width - menuWidth - EDGE_MARGIN,
  )
  const left = clamp(targetCenterX - menuWidth / 2, EDGE_MARGIN, maxLeft)
  const arrowLeft = clamp(
    targetCenterX - left,
    ARROW_INSET,
    Math.max(ARROW_INSET, menuWidth - ARROW_INSET),
  )

  return { left, top, placement, arrowLeft }
}

export function caretViewportBounds(
  document: DocumentStore,
  layout: Layout,
  camera: ViewportCamera,
  pos: Position,
): MenuTargetBounds {
  const rect = caretViewportRect(document, layout, camera, pos)
  return {
    left: rect.left,
    right: rect.left + rect.width,
    top: rect.top,
    bottom: rect.top + rect.height,
  }
}

export function selectionViewportBounds(
  document: DocumentStore,
  layout: Layout,
  camera: ViewportCamera,
  selection: { start: Position; end: Position },
): MenuTargetBounds {
  const rawStart = positionToGrid(layout, selection.start)
  const rawEnd = positionToGrid(layout, selection.end)
  const [s, e] =
    rawStart.row < rawEnd.row ||
    (rawStart.row === rawEnd.row && rawStart.col <= rawEnd.col)
      ? [rawStart, rawEnd]
      : [rawEnd, rawStart]

  const linesPerPage = document.linesPerPage()
  const pageHeightPx = document.pageHeight() * document.mmY

  let left = Infinity
  let right = -Infinity
  let top = Infinity
  let bottom = -Infinity

  for (let row = s.row; row <= e.row; row++) {
    const startCol = row === s.row ? s.col : 0
    const endCol = row === e.row ? e.col - 1 : layout.columns - 1
    if (endCol < startCol) continue

    const pageIndex = Math.floor(row / linesPerPage)
    const lineInPage = row - pageIndex * linesPerPage
    const rect = spanRect(document, lineInPage, startCol, endCol)

    const worldX = rect.x * document.mmX
    const worldY = pageTop(pageIndex, pageHeightPx) + rect.y * document.mmY
    const spanLeft = worldX * camera.zoom + camera.x
    const spanTop = worldY * camera.zoom + camera.y
    const spanRight = spanLeft + rect.width * document.mmX * camera.zoom
    const spanBottom = spanTop + rect.height * document.mmY * camera.zoom

    if (spanLeft < left) left = spanLeft
    if (spanRight > right) right = spanRight
    if (spanTop < top) top = spanTop
    if (spanBottom > bottom) bottom = spanBottom
  }

  if (!Number.isFinite(left)) {
    const startRect = caretViewportBounds(
      document,
      layout,
      camera,
      selection.start,
    )
    const endRect = caretViewportBounds(document, layout, camera, selection.end)
    return {
      left: Math.min(startRect.left, endRect.left),
      right: Math.max(startRect.right, endRect.right),
      top: Math.min(startRect.top, endRect.top),
      bottom: Math.max(startRect.bottom, endRect.bottom),
    }
  }

  return { left, right, top, bottom }
}
