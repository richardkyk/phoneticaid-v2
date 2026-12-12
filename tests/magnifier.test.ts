import { describe, expect, it } from 'vitest'
import type { WritingMode } from '@/lib/geometry'
import { buildLayout } from '@/lib/layout'
import type { Position } from '@/lib/layout'
import {
  EDGE_MARGIN,
  FINGER_OFFSET_Y,
  computeMagnifierPosition,
  computeMagnifierTransform,
  loupeDimensions,
  visibleMagnifierWindow,
} from '@/lib/magnifier-layout'
import type { MagnifierLayoutInput } from '@/lib/magnifier-layout'
import type { PieceTable } from '@/lib/piece-table'
import { caretWorldRect } from '@/lib/popover'
import {
  defaultDocumentState,
  useDocumentStore,
} from '@/lib/stores/document-store'
import type { DocumentStore } from '@/lib/stores/document-store'

function pieceTable(text: string): PieceTable {
  return {
    original: text,
    add: '',
    pieces: text.length
      ? [{ buffer: 'original', start: 0, length: text.length }]
      : [],
  }
}

function makeDoc(
  overrides: Partial<ReturnType<typeof defaultDocumentState>> = {},
): DocumentStore {
  useDocumentStore.setState({
    ...defaultDocumentState(),
    mmX: 4,
    mmY: 4,
    ...overrides,
  })
  return useDocumentStore.getState()
}

function baseLayoutInput(
  overrides: Partial<MagnifierLayoutInput> = {},
): MagnifierLayoutInput {
  return {
    fingerX: 195,
    fingerY: 320,
    viewport: { width: 390, height: 844 },
    keyboardHeight: 0,
    loupeWidth: 148,
    loupeHeight: 64,
    ...overrides,
  }
}

describe('computeMagnifierPosition', () => {
  it('places the loupe centered horizontally above the finger with the vertical offset', () => {
    const pos = computeMagnifierPosition(baseLayoutInput())
    expect(pos.left).toBe(195 - 148 / 2)
    expect(pos.top).toBe(320 - FINGER_OFFSET_Y - 64)
  })

  it('flips below the finger near the top edge so the loupe does not cover the finger', () => {
    const pos = computeMagnifierPosition(baseLayoutInput({ fingerY: 40 }))
    expect(pos.top).toBe(40 + FINGER_OFFSET_Y)

    // When keyboard leaves no room below either, falls back to EDGE_MARGIN.
    const cramped = computeMagnifierPosition(
      baseLayoutInput({
        fingerY: 40,
        viewport: { width: 390, height: 150 },
        keyboardHeight: 40,
      }),
    )
    expect(cramped.top).toBe(EDGE_MARGIN)
  })

  it('clamps top above the on-screen keyboard and never drops below the top edge margin', () => {
    const pos = computeMagnifierPosition(
      baseLayoutInput({
        fingerY: 500,
        viewport: { width: 390, height: 844 },
        keyboardHeight: 450, // usableBottom = 394 -> maxTop = 394 - 64 - 10 = 320
      }),
    )
    expect(pos.top).toBe(320)
    expect(pos.top + 64).toBeLessThanOrEqual(844 - 450 - EDGE_MARGIN)

    // Extreme keyboard covering almost the whole viewport falls back cleanly to EDGE_MARGIN.
    const cramped = computeMagnifierPosition(
      baseLayoutInput({
        fingerY: 500,
        viewport: { width: 390, height: 400 },
        keyboardHeight: 380,
      }),
    )
    expect(cramped.top).toBe(EDGE_MARGIN)
  })

  it('clamps left within horizontal viewport edges', () => {
    const nearLeft = computeMagnifierPosition(baseLayoutInput({ fingerX: 25 }))
    expect(nearLeft.left).toBe(EDGE_MARGIN)

    const nearRight = computeMagnifierPosition(
      baseLayoutInput({ fingerX: 370, viewport: { width: 390, height: 844 } }),
    )
    expect(nearRight.left).toBe(390 - 148 - EDGE_MARGIN)

    const tinyViewport = computeMagnifierPosition(
      baseLayoutInput({ fingerX: 50, viewport: { width: 100, height: 844 } }),
    )
    expect(tinyViewport.left).toBe(EDGE_MARGIN)
  })

  it('respects topInset for a visible floating mobile header and reclaims space when hidden', () => {
    // fingerY = 140 -> preferredAbove = 140 - 58 - 64 = 18.
    // Without topInset, 18 >= EDGE_MARGIN (10), so loupe stays above.
    const hiddenChrome = computeMagnifierPosition(
      baseLayoutInput({ fingerY: 140, topInset: 0 }),
    )
    expect(hiddenChrome.top).toBe(18)

    // With topInset = 48 -> minTop = 58 > 18, and 58 + 64 = 122 > 140 - 24 (116),
    // so loupe flips below the finger instead of sliding under the header.
    const visibleChrome = computeMagnifierPosition(
      baseLayoutInput({ fingerY: 140, topInset: 48 }),
    )
    expect(visibleChrome.top).toBe(140 + FINGER_OFFSET_Y)

    // When keyboard prevents flipping below, top clamps at EDGE_MARGIN + topInset.
    const cramped = computeMagnifierPosition(
      baseLayoutInput({
        fingerY: 140,
        viewport: { width: 390, height: 240 },
        keyboardHeight: 40,
        topInset: 48,
      }),
    )
    expect(cramped.top).toBe(EDGE_MARGIN + 48)
  })
})

describe('loupeDimensions', () => {
  it.each<WritingMode>(['horizontal-ltr', 'horizontal-rtl'])(
    'returns a wide pill for %s',
    (mode) => {
      expect(loupeDimensions(mode)).toEqual({ width: 156, height: 80 })
    },
  )

  it.each<WritingMode>(['vertical-rl', 'vertical-lr'])(
    'returns a tall pill for %s',
    (mode) => {
      expect(loupeDimensions(mode)).toEqual({ width: 88, height: 132 })
    },
  )
})

describe('computeMagnifierTransform', () => {
  it.each<WritingMode>([
    'horizontal-ltr',
    'horizontal-rtl',
    'vertical-rl',
    'vertical-lr',
  ])(
    'centers caretWorldRect inside the loupe for %s across pages',
    (writingMode) => {
      const doc = makeDoc({ writingMode, columns: 6, layout: 'portrait' })
      const linesPerPage = doc.linesPerPage()
      const totalChars = (linesPerPage + 2) * 6
      const layout = buildLayout(pieceTable('汉'.repeat(totalChars)), 6)
      // Caret on page 1, row = linesPerPage + 1, col = 3.
      const pos: Position = {
        index: (linesPerPage + 1) * 6 + 3,
        virtual: 0,
        affinity: 'downstream',
      }
      const loupeSize = loupeDimensions(writingMode)
      const result = computeMagnifierTransform(doc, layout, 1.0, pos, loupeSize)
      const expectedCaret = caretWorldRect(doc, layout, pos)

      expect(result.scale).toBeCloseTo(1.45)
      expect(result.caretWorld).toEqual(expectedCaret)

      const caretCenterX = expectedCaret.x + expectedCaret.width / 2
      const caretCenterY = expectedCaret.y + expectedCaret.height / 2
      expect(caretCenterX * result.scale + result.tx).toBeCloseTo(
        loupeSize.width / 2,
      )
      expect(caretCenterY * result.scale + result.ty).toBeCloseTo(
        loupeSize.height / 2,
      )
    },
  )

  it('clamps the effective magnifier scale between 1.2 and 6.0 without shrinking zoomed-in docs', () => {
    const doc = makeDoc({ columns: 8 })
    const layout = buildLayout(pieceTable('你好世界测试文本'), 8)
    const pos: Position = { index: 2, virtual: 0, affinity: 'downstream' }
    const loupeSize = loupeDimensions(doc.writingMode)

    const zoomedOut = computeMagnifierTransform(
      doc,
      layout,
      0.5,
      pos,
      loupeSize,
    )
    expect(zoomedOut.scale).toBe(1.2)

    const midZoom = computeMagnifierTransform(doc, layout, 1.5, pos, loupeSize)
    expect(midZoom.scale).toBeCloseTo(1.5 * 1.45)

    const maxDocZoom = computeMagnifierTransform(
      doc,
      layout,
      4.0,
      pos,
      loupeSize,
    )
    expect(maxDocZoom.scale).toBeCloseTo(4.0 * 1.45)

    const extremeZoom = computeMagnifierTransform(
      doc,
      layout,
      5.0,
      pos,
      loupeSize,
    )
    expect(extremeZoom.scale).toBe(6.0)
  })
})

describe('visibleMagnifierWindow', () => {
  it('returns a bounded slice of rows and columns around the caret on a single page', () => {
    const doc = makeDoc({ columns: 12 })
    // 6 lines of 12 characters each = 72 chars.
    const layout = buildLayout(pieceTable('字'.repeat(72)), 12)
    // Caret at row 3, col 6.
    const pos: Position = {
      index: 3 * 12 + 6,
      virtual: 0,
      affinity: 'upstream',
    }

    const rows = visibleMagnifierWindow(layout, doc, pos, 1, 2)
    expect(rows.map((r) => r.row)).toEqual([2, 3, 4])
    for (const row of rows) {
      expect(row.pageIndex).toBe(0)
      expect(row.lineInPage).toBe(row.row)
      expect(row.cells.map((c) => c.col)).toEqual([4, 5, 6, 7, 8])
    }
  })

  it('spans page boundaries cleanly with accurate pageIndex and lineInPage', () => {
    const doc = makeDoc({ columns: 8, layout: 'landscape' })
    const lpp = doc.linesPerPage()
    // Build enough lines to span at least 2 full pages.
    const totalLines = lpp + 4
    const layout = buildLayout(pieceTable('中'.repeat(totalLines * 8)), 8)
    // Caret on the last line of page 0.
    const boundaryRow = lpp - 1
    const pos: Position = {
      index: boundaryRow * 8 + 4,
      virtual: 0,
      affinity: 'upstream',
    }

    const rows = visibleMagnifierWindow(layout, doc, pos, 2, 2)
    expect(rows.map((r) => r.row)).toEqual([
      lpp - 3,
      lpp - 2,
      lpp - 1,
      lpp,
      lpp + 1,
    ])
    expect(rows.map((r) => [r.pageIndex, r.lineInPage])).toEqual([
      [0, lpp - 3],
      [0, lpp - 2],
      [0, lpp - 1],
      [1, 0],
      [1, 1],
    ])
  })

  it('handles empty documents and document start/end edges without including hidden newline cells', () => {
    const doc = makeDoc({ columns: 10 })

    // Empty document has a single open padding row.
    const emptyLayout = buildLayout(pieceTable(''), 10)
    const emptyRows = visibleMagnifierWindow(
      emptyLayout,
      doc,
      { index: 0, virtual: 0, affinity: 'downstream' },
      2,
      3,
    )
    expect(emptyRows).toHaveLength(1)
    expect(emptyRows[0].row).toBe(0)
    expect(emptyRows[0].cells.map((c) => c.col)).toEqual([0, 1, 2, 3])
    expect(emptyRows[0].cells.every((c) => c.index === -1)).toBe(true)

    // Caret at end of last row (col === columns): excludes hidden slot at col === 10.
    const textLayout = buildLayout(pieceTable('一二三四五六七八九十\n甲乙'), 10)
    const endRows = visibleMagnifierWindow(
      textLayout,
      doc,
      { index: 10, virtual: 0, affinity: 'upstream' },
      2,
      3,
    )
    expect(endRows.map((r) => r.row)).toEqual([0, 1])
    for (const row of endRows) {
      expect(row.cells.map((c) => c.col)).toEqual([7, 8, 9])
      expect(row.cells.every((c) => c.col < 10)).toBe(true)
    }
  })
})
