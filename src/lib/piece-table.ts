import { mergeStyle, normalizeStyle, sameStyle } from './text-style'
import type {
  HighlightColor,
  StyleRun,
  TextColor,
  TextStyle,
  TextStylePatch,
} from './text-style'

type BufferType = 'original' | 'add'

export interface Piece {
  buffer: BufferType
  start: number
  length: number
  style?: TextStyle
}

export interface PieceTable {
  original: string
  add: string
  pieces: Piece[]
}

export function createPieceTable(
  text: string,
  styles?: ReadonlyArray<StyleRun>,
): PieceTable {
  if (text.length === 0) {
    return { original: '', add: '', pieces: [] }
  }
  if (!styles || styles.length === 0) {
    return {
      original: text,
      add: '',
      pieces: [{ buffer: 'original', start: 0, length: text.length }],
    }
  }

  const valid: Array<{ start: number; end: number; style: TextStyle }> = []
  let orderedNonOverlapping = true
  let prevEnd = 0
  for (const run of styles) {
    if (!Number.isFinite(run.start) || !Number.isFinite(run.end)) continue
    const start = Math.max(0, Math.min(text.length, Math.trunc(run.start)))
    const end = Math.max(0, Math.min(text.length, Math.trunc(run.end)))
    if (start >= end) continue
    const style = normalizeStyle(run)
    if (!style) continue
    if (start < prevEnd) orderedNonOverlapping = false
    prevEnd = Math.max(prevEnd, end)
    valid.push({ start, end, style })
  }

  if (valid.length === 0) {
    return {
      original: text,
      add: '',
      pieces: [{ buffer: 'original', start: 0, length: text.length }],
    }
  }

  if (!orderedNonOverlapping) {
    const pt: PieceTable = {
      original: text,
      add: '',
      pieces: [{ buffer: 'original', start: 0, length: text.length }],
    }
    for (const run of valid) {
      formatRange(pt, run.start, run.end, run.style)
    }
    return pt
  }

  const pieces: Piece[] = []
  let pos = 0
  for (const run of valid) {
    if (run.start > pos) {
      pieces.push({
        buffer: 'original',
        start: pos,
        length: run.start - pos,
      })
    }
    const prev = pieces.at(-1)
    if (
      prev &&
      prev.start + prev.length === run.start &&
      sameStyle(prev.style, run.style)
    ) {
      pieces[pieces.length - 1] = {
        buffer: 'original',
        start: prev.start,
        length: prev.length + (run.end - run.start),
        style: run.style,
      }
    } else {
      pieces.push({
        buffer: 'original',
        start: run.start,
        length: run.end - run.start,
        style: run.style,
      })
    }
    pos = run.end
  }
  if (pos < text.length) {
    pieces.push({
      buffer: 'original',
      start: pos,
      length: text.length - pos,
    })
  }
  return { original: text, add: '', pieces }
}

export function textLength(pt: PieceTable) {
  return pt.pieces.reduce((sum, p) => sum + p.length, 0)
}

// Returns the text between the absolute offsets [start, end)
export function getText(
  pt: PieceTable,
  start = 0,
  end = Number.POSITIVE_INFINITY,
): string {
  if (end < start) [start, end] = [end, start]

  let result = ''
  let pieceStart = 0
  for (const piece of pt.pieces) {
    const pieceEnd = pieceStart + piece.length
    if (pieceEnd > start && pieceStart < end) {
      const buffer = piece.buffer === 'original' ? pt.original : pt.add
      const from = Math.max(start, pieceStart) - pieceStart
      const to = Math.min(end, pieceEnd) - pieceStart
      result += buffer.slice(piece.start + from, piece.start + to)
    }
    if (pieceEnd >= end) break
    pieceStart = pieceEnd
  }
  return result
}

function makePiece(
  buffer: BufferType,
  start: number,
  length: number,
  style?: TextStyle,
): Piece {
  const normalized = normalizeStyle(style)
  return normalized
    ? { buffer, start, length, style: normalized }
    : { buffer, start, length }
}

// Splits pieces so that a piece boundary exists at `index`, and returns the
// index of the first piece starting at (or after) `index`
function splitAt(pt: PieceTable, index: number): number {
  let pieceStart = 0
  for (let i = 0; i < pt.pieces.length; i++) {
    const piece = pt.pieces[i]
    if (index === pieceStart) return i
    if (index < pieceStart + piece.length) {
      const leftLength = index - pieceStart
      pt.pieces.splice(
        i,
        1,
        makePiece(piece.buffer, piece.start, leftLength, piece.style),
        makePiece(
          piece.buffer,
          piece.start + leftLength,
          piece.length - leftLength,
          piece.style,
        ),
      )
      return i + 1
    }
    pieceStart += piece.length
  }
  return pt.pieces.length
}

function coalescePieces(pt: PieceTable, from: number, to: number) {
  let i = Math.max(0, from)
  let end = Math.min(pt.pieces.length, to)
  while (i + 1 < end) {
    const curr = pt.pieces[i]
    const next = pt.pieces[i + 1]
    if (
      curr.buffer === next.buffer &&
      curr.start + curr.length === next.start &&
      sameStyle(curr.style, next.style)
    ) {
      pt.pieces.splice(
        i,
        2,
        makePiece(
          curr.buffer,
          curr.start,
          curr.length + next.length,
          curr.style,
        ),
      )
      end--
    } else {
      i++
    }
  }
}

export function styleAt(pt: PieceTable, index: number): TextStyle | undefined {
  if (index <= 0) return undefined
  const target = index - 1
  let pieceStart = 0
  for (const piece of pt.pieces) {
    const pieceEnd = pieceStart + piece.length
    if (target < pieceEnd) return normalizeStyle(piece.style)
    pieceStart = pieceEnd
  }
  return undefined
}

export function getRangeStyleState(
  pt: PieceTable,
  start: number,
  end: number,
): {
  allBold: boolean
  allUnderline: boolean
  allDot: boolean
  commonColor: TextColor | null | 'mixed'
  commonHighlight: HighlightColor | null | 'mixed'
} {
  if (end < start) [start, end] = [end, start]
  const length = textLength(pt)
  start = Math.max(0, Math.min(start, length))
  end = Math.max(0, Math.min(end, length))
  if (start === end) {
    return {
      allBold: false,
      allUnderline: false,
      allDot: false,
      commonColor: null,
      commonHighlight: null,
    }
  }

  let sawAny = false
  let allBold = true
  let allUnderline = true
  let allDot = true
  let commonColor: TextColor | null | 'mixed' = null
  let commonHighlight: HighlightColor | null | 'mixed' = null
  let pieceStart = 0
  for (const piece of pt.pieces) {
    const pieceEnd = pieceStart + piece.length
    if (pieceEnd > start && pieceStart < end) {
      const style = normalizeStyle(piece.style)
      if (!style?.bold) allBold = false
      if (!style?.underline) allUnderline = false
      if (!style?.dot) allDot = false
      const color = style?.color ?? null
      const highlight = style?.highlight ?? null
      if (!sawAny) {
        commonColor = color
        commonHighlight = highlight
        sawAny = true
      } else {
        if (commonColor !== color) commonColor = 'mixed'
        if (commonHighlight !== highlight) commonHighlight = 'mixed'
      }
    }
    if (pieceEnd >= end) break
    pieceStart = pieceEnd
  }
  return {
    allBold: sawAny && allBold,
    allUnderline: sawAny && allUnderline,
    allDot: sawAny && allDot,
    commonColor,
    commonHighlight,
  }
}

export function extractStyleRuns(pt: PieceTable): StyleRun[] {
  const runs: StyleRun[] = []
  let offset = 0
  for (const piece of pt.pieces) {
    const style = normalizeStyle(piece.style)
    if (style && piece.length > 0) {
      const prev = runs.at(-1)
      if (prev && prev.end === offset && sameStyle(prev, style)) {
        prev.end = offset + piece.length
      } else {
        runs.push({ start: offset, end: offset + piece.length, ...style })
      }
    }
    offset += piece.length
  }
  return runs
}

// Mutates the piece table, inserting `text` at the absolute offset `index`
export function insertText(
  pt: PieceTable,
  index: number,
  text: string,
  style?: TextStyle | null,
) {
  if (text.length === 0) return
  index = Math.max(0, Math.min(index, textLength(pt)))

  const at = splitAt(pt, index)
  const before = pt.pieces[at - 1]
  const resolvedStyle =
    style === undefined
      ? normalizeStyle(before?.style)
      : style === null
        ? undefined
        : normalizeStyle(style)

  // typing on from the last insertion extends its piece rather than adding
  // one per keystroke. The piece is replaced, not changed, as undo snapshots
  // share pieces
  if (
    before?.buffer === 'add' &&
    before.start + before.length === pt.add.length &&
    sameStyle(before.style, resolvedStyle)
  ) {
    pt.pieces[at - 1] = makePiece(
      'add',
      before.start,
      before.length + text.length,
      resolvedStyle,
    )
  } else {
    pt.pieces.splice(
      at,
      0,
      makePiece('add', pt.add.length, text.length, resolvedStyle),
    )
  }
  pt.add += text
}

// Mutates the piece table, applying `patch` to [start, end)
export function formatRange(
  pt: PieceTable,
  start: number,
  end: number,
  patch: TextStylePatch,
): boolean {
  if (end < start) [start, end] = [end, start]
  const length = textLength(pt)
  start = Math.max(0, Math.min(start, length))
  end = Math.max(0, Math.min(end, length))
  if (start === end) return false

  let changed = false
  let pieceStart = 0
  for (const piece of pt.pieces) {
    const pieceEnd = pieceStart + piece.length
    if (pieceEnd > start && pieceStart < end) {
      if (!sameStyle(piece.style, mergeStyle(piece.style, patch))) {
        changed = true
        break
      }
    }
    if (pieceEnd >= end) break
    pieceStart = pieceEnd
  }
  if (!changed) return false

  const first = splitAt(pt, start)
  const last = splitAt(pt, end)
  for (let i = first; i < last; i++) {
    const piece = pt.pieces[i]
    const nextStyle = mergeStyle(piece.style, patch)
    if (!sameStyle(piece.style, nextStyle)) {
      pt.pieces[i] = makePiece(
        piece.buffer,
        piece.start,
        piece.length,
        nextStyle,
      )
    }
  }
  coalescePieces(pt, first - 1, last + 1)
  return true
}

// Mutates the piece table, deleting the text between the absolute offsets [start, end)
export function deleteRange(pt: PieceTable, start: number, end: number) {
  if (end < start) [start, end] = [end, start]
  const length = textLength(pt)
  start = Math.max(0, Math.min(start, length))
  end = Math.max(0, Math.min(end, length))
  if (start === end) return

  const first = splitAt(pt, start)
  const last = splitAt(pt, end)
  pt.pieces.splice(first, last - first)
}
