import { describe, it, expect } from 'vitest'
import {
  createPieceTable,
  deleteRange,
  extractStyleRuns,
  formatRange,
  getRangeStyleState,
  getText,
  insertText,
  PieceTable,
  styleAt,
  textLength,
} from '@/lib/piece-table'
import {
  HIGHLIGHT_COLOR_META,
  HIGHLIGHT_COLORS,
  highlightCssColor,
  highlightSwatchCssColor,
  isHighlightColor,
  isTextColor,
  mergeStyle,
  normalizeStyle,
  sameStyle,
  styleCssColor,
  TEXT_COLOR_META,
  TEXT_COLORS,
} from '@/lib/text-style'
import type {
  HighlightColor,
  StyleRun,
  TextColor,
  TextStyle,
  TextStylePatch,
} from '@/lib/text-style'

function makePT(...parts: string[]): PieceTable {
  const pt: PieceTable = { original: '', add: '', pieces: [] }
  parts.forEach((part, i) => {
    const buffer = i === 0 ? 'original' : 'add'
    const start = buffer === 'original' ? pt.original.length : pt.add.length
    if (buffer === 'original') pt.original += part
    else pt.add += part
    pt.pieces.push({ buffer, start, length: part.length })
  })
  return pt
}

// deterministic PRNG so failures are reproducible
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return seed / 4294967296
  }
}

describe('getText', () => {
  it('returns the whole document', () => {
    expect(getText(makePT('abc', '\n12', 'xy'))).toBe('abc\n12xy')
  })

  it('returns slices spanning pieces', () => {
    const pt = makePT('abc', '\n12', 'xy')
    expect(getText(pt, 2, 7)).toBe('c\n12x')
    expect(getText(pt, 3, 3)).toBe('')
    expect(getText(pt, 7, 2)).toBe('c\n12x')
    expect(getText(pt, 6, 100)).toBe('xy')
  })

  it('handles an empty table', () => {
    expect(getText(makePT())).toBe('')
    expect(textLength(makePT())).toBe(0)
  })
})

describe('insertText', () => {
  it('inserts into an empty table', () => {
    const pt = makePT()
    insertText(pt, 0, 'hi')
    expect(getText(pt)).toBe('hi')
  })

  it('inserts at the start, middle, piece boundary and end', () => {
    const pt = makePT('hello', 'world')
    insertText(pt, 0, '<')
    insertText(pt, 3, '-')
    insertText(pt, 7, '|')
    insertText(pt, textLength(pt), '>')
    expect(getText(pt)).toBe('<he-llo|world>')
  })

  it('clamps out of range offsets', () => {
    const pt = makePT('abc')
    insertText(pt, 99, 'z')
    insertText(pt, -5, 'a')
    expect(getText(pt)).toBe('aabcz')
  })
})

describe('deleteRange', () => {
  it('deletes within a piece', () => {
    const pt = makePT('hello')
    deleteRange(pt, 1, 3)
    expect(getText(pt)).toBe('hlo')
  })

  it('deletes across pieces', () => {
    const pt = makePT('abc', 'def', 'ghi')
    deleteRange(pt, 2, 7)
    expect(getText(pt)).toBe('abhi')
  })

  it('does nothing for an empty range', () => {
    const pt = makePT('abc')
    deleteRange(pt, 1, 1)
    expect(getText(pt)).toBe('abc')
  })

  it('deletes everything', () => {
    const pt = makePT('abc', 'def')
    deleteRange(pt, 0, 6)
    expect(getText(pt)).toBe('')
    expect(pt.pieces).toEqual([])
  })
})

describe('random edits match a plain string', () => {
  it.each([1, 2, 3, 4, 5])('seed %i', (seed) => {
    const random = rng(seed)
    const pt = makePT('the quick\nbrown fox')
    let expected = 'the quick\nbrown fox'

    for (let i = 0; i < 500; i++) {
      const a = Math.floor(random() * (expected.length + 1))
      if (random() < 0.6) {
        const text = 'xyz\n'.slice(0, 1 + Math.floor(random() * 4))
        insertText(pt, a, text)
        expected = expected.slice(0, a) + text + expected.slice(a)
      } else {
        const b = Math.floor(random() * (expected.length + 1))
        deleteRange(pt, a, b)
        const [s, e] = a < b ? [a, b] : [b, a]
        expected = expected.slice(0, s) + expected.slice(e)
      }
      expect(getText(pt)).toBe(expected)
      expect(pt.pieces.every((p) => p.length > 0)).toBe(true)

      const s = Math.floor(random() * (expected.length + 1))
      const e = Math.floor(random() * (expected.length + 1))
      expect(getText(pt, s, e)).toBe(
        expected.slice(Math.min(s, e), Math.max(s, e)),
      )
    }
  })
})

describe('typing on', () => {
  // as the editor keeps an undo snapshot: the pieces copied, not each piece
  const snapshot = (pt: PieceTable): PieceTable => ({
    ...pt,
    pieces: pt.pieces.slice(),
  })

  it('keeps one piece for text typed a character at a time', () => {
    const pt: PieceTable = { original: '', add: '', pieces: [] }
    let at = 0
    for (const ch of 'hello world') insertText(pt, at++, ch)
    expect(getText(pt)).toBe('hello world')
    expect(pt.pieces).toHaveLength(1)
  })

  it('starts a new piece when typing elsewhere', () => {
    const pt = makePT('abc')
    insertText(pt, 3, 'd')
    insertText(pt, 0, 'X')
    insertText(pt, 1, 'Y')
    insertText(pt, 6, 'e')
    expect(getText(pt)).toBe('XYabcde')
    // 'e' was typed after 'XY', so it can't extend 'd'
    expect(pt.pieces.map((p) => getText({ ...pt, pieces: [p] }))).toEqual([
      'XY',
      'abc',
      'd',
      'e',
    ])
  })

  it('leaves earlier snapshots as they were', () => {
    let pt = makePT('中文')
    const snapshots: Array<[PieceTable, string]> = []
    for (const [i, ch] of [...'阅读测试'].entries()) {
      snapshots.push([pt, getText(pt)])
      pt = snapshot(pt)
      insertText(pt, 2 + i, ch)
    }
    // then edits in the middle, which split the typed piece
    snapshots.push([pt, getText(pt)])
    pt = snapshot(pt)
    insertText(pt, 3, 'X')
    snapshots.push([pt, getText(pt)])
    pt = snapshot(pt)
    deleteRange(pt, 1, 5)

    expect(getText(pt)).toBe('中测试')
    for (const [snap, text] of snapshots) {
      expect(getText(snap)).toBe(text)
      expect(textLength(snap)).toBe(text.length)
    }
  })
})

describe('text-style helpers', () => {
  it('validates colors and highlights and exposes palette metadata', () => {
    for (const color of TEXT_COLORS) {
      expect(isTextColor(color)).toBe(true)
      expect(styleCssColor(color)).toBe(`var(${TEXT_COLOR_META[color].cssVar})`)
      expect(TEXT_COLOR_META[color].printHex).toMatch(/^#[0-9a-f]{6}$/i)
    }
    expect(isTextColor('orange')).toBe(false)
    expect(isTextColor(null)).toBe(false)
    expect(isTextColor(123)).toBe(false)

    for (const color of HIGHLIGHT_COLORS) {
      expect(isHighlightColor(color)).toBe(true)
      expect(highlightCssColor(color)).toBe(
        `var(${HIGHLIGHT_COLOR_META[color].cssVar})`,
      )
      expect(highlightSwatchCssColor(color)).toBe(
        `var(${HIGHLIGHT_COLOR_META[color].swatchCssVar})`,
      )
      expect(HIGHLIGHT_COLOR_META[color].printRgba).toMatch(/^rgba\(/)
    }
    expect(isHighlightColor('amber')).toBe(false)
    expect(isHighlightColor(null)).toBe(false)
    expect(isHighlightColor(42)).toBe(false)
  })

  it('normalizes, compares, and merges styles across all four fields', () => {
    expect(normalizeStyle(undefined)).toBeUndefined()
    expect(normalizeStyle(null)).toBeUndefined()
    expect(normalizeStyle({})).toBeUndefined()
    expect(normalizeStyle({ underline: false, dot: false })).toBeUndefined()
    expect(normalizeStyle({ underline: true })).toEqual({ underline: true })
    expect(normalizeStyle({ underline: true, dot: true })).toEqual({
      underline: true,
      dot: true,
    })
    expect(normalizeStyle({ color: 'red', highlight: 'yellow' })).toEqual({
      color: 'red',
      highlight: 'yellow',
    })
    expect(
      normalizeStyle({
        underline: true,
        dot: true,
        color: 'blue',
        highlight: 'green',
      }),
    ).toEqual({
      underline: true,
      dot: true,
      color: 'blue',
      highlight: 'green',
    })

    expect(sameStyle(undefined, {})).toBe(true)
    expect(sameStyle({ underline: true }, { underline: true })).toBe(true)
    expect(
      sameStyle({ underline: true }, { underline: true, color: 'red' }),
    ).toBe(false)
    expect(sameStyle({ underline: true }, { underline: true, dot: true })).toBe(
      false,
    )
    expect(sameStyle({ highlight: 'yellow' }, { highlight: 'blue' })).toBe(
      false,
    )

    expect(mergeStyle(undefined, { underline: true, dot: true })).toEqual({
      underline: true,
      dot: true,
    })
    expect(
      mergeStyle(
        { underline: true },
        { dot: true, color: 'green', highlight: 'yellow' },
      ),
    ).toEqual({
      underline: true,
      dot: true,
      color: 'green',
      highlight: 'yellow',
    })
    expect(
      mergeStyle(
        {
          underline: true,
          dot: true,
          color: 'green',
          highlight: 'yellow',
        },
        {
          underline: false,
          dot: false,
          color: null,
          highlight: null,
        },
      ),
    ).toBeUndefined()
  })
})

describe('inline styles in piece table', () => {
  const snapshot = (pt: PieceTable): PieceTable => ({
    ...pt,
    pieces: pt.pieces.slice(),
  })

  it('applies, updates, clears, and coalesces styles with formatRange', () => {
    const pt = createPieceTable('abcdef')
    expect(formatRange(pt, 2, 2, { underline: true })).toBe(false)
    expect(formatRange(pt, 10, 20, { underline: true })).toBe(false)

    expect(formatRange(pt, 4, 2, { underline: true })).toBe(true)
    expect(extractStyleRuns(pt)).toEqual([
      { start: 2, end: 4, underline: true },
    ])
    expect(formatRange(pt, 2, 4, { underline: true })).toBe(false)

    expect(formatRange(pt, 1, 5, { color: 'red' })).toBe(true)
    expect(extractStyleRuns(pt)).toEqual([
      { start: 1, end: 2, color: 'red' },
      { start: 2, end: 4, underline: true, color: 'red' },
      { start: 4, end: 5, color: 'red' },
    ])

    expect(formatRange(pt, 0, 6, { underline: false, color: null })).toBe(true)
    expect(extractStyleRuns(pt)).toEqual([])
    expect(pt.pieces).toEqual([{ buffer: 'original', start: 0, length: 6 }])
  })

  it('inherits, overrides, and clears style on insertText', () => {
    const pt = createPieceTable('你好世界', [
      { start: 0, end: 2, underline: true },
    ])
    // inherit underline from index 1 ('好')
    insertText(pt, 2, '呀')
    expect(getText(pt)).toBe('你好呀世界')
    expect(extractStyleRuns(pt)).toEqual([
      { start: 0, end: 3, underline: true },
    ])

    // typing at index 0 stays unstyled
    insertText(pt, 0, '>')
    expect(extractStyleRuns(pt)).toEqual([
      { start: 1, end: 4, underline: true },
    ])

    // explicit null forces unstyled even after underlined text
    insertText(pt, 4, ' ', null)
    expect(extractStyleRuns(pt)).toEqual([
      { start: 1, end: 4, underline: true },
    ])

    // explicit style object starts a styled piece and extends while matching
    insertText(pt, 5, '红', { color: 'red' })
    const pieceCount = pt.pieces.length
    insertText(pt, 6, '色')
    expect(pt.pieces).toHaveLength(pieceCount)
    expect(extractStyleRuns(pt)).toEqual([
      { start: 1, end: 4, underline: true },
      { start: 5, end: 7, color: 'red' },
    ])

    // changing style breaks piece extension
    insertText(pt, 7, '蓝', { color: 'blue' })
    expect(pt.pieces).toHaveLength(pieceCount + 1)
    expect(styleAt(pt, 7)).toEqual({ color: 'red' })
    expect(styleAt(pt, 8)).toEqual({ color: 'blue' })
    expect(styleAt(pt, 0)).toBeUndefined()
  })

  it('reports accurate range style states', () => {
    const pt = createPieceTable('abcdef', [
      {
        start: 0,
        end: 2,
        underline: true,
        dot: true,
        color: 'red',
        highlight: 'yellow',
      },
      {
        start: 2,
        end: 4,
        underline: true,
        color: 'blue',
        highlight: 'yellow',
      },
      { start: 4, end: 6, dot: true, color: 'blue', highlight: 'green' },
    ])

    expect(getRangeStyleState(pt, 0, 0)).toEqual({
      allUnderline: false,
      allDot: false,
      commonColor: null,
      commonHighlight: null,
    })
    expect(getRangeStyleState(pt, 0, 2)).toEqual({
      allUnderline: true,
      allDot: true,
      commonColor: 'red',
      commonHighlight: 'yellow',
    })
    expect(getRangeStyleState(pt, 0, 4)).toEqual({
      allUnderline: true,
      allDot: false,
      commonColor: 'mixed',
      commonHighlight: 'yellow',
    })
    expect(getRangeStyleState(pt, 2, 6)).toEqual({
      allUnderline: false,
      allDot: false,
      commonColor: 'blue',
      commonHighlight: 'mixed',
    })
    expect(getRangeStyleState(pt, 4, 6)).toEqual({
      allUnderline: false,
      allDot: true,
      commonColor: 'blue',
      commonHighlight: 'green',
    })
  })

  it('preserves undo snapshot pieces immutably across formatting and edits', () => {
    let pt = createPieceTable('你好世界')
    const snapshots: Array<{ pt: PieceTable; text: string; runs: StyleRun[] }> =
      []
    const record = () =>
      snapshots.push({
        pt,
        text: getText(pt),
        runs: extractStyleRuns(pt),
      })

    record()
    pt = snapshot(pt)
    formatRange(pt, 0, 2, { underline: true })
    record()

    pt = snapshot(pt)
    formatRange(pt, 1, 3, { color: 'purple' })
    record()

    pt = snapshot(pt)
    insertText(pt, 2, '！', { dot: true, color: 'amber', highlight: 'yellow' })
    record()

    pt = snapshot(pt)
    formatRange(pt, 0, textLength(pt), {
      underline: false,
      dot: false,
      color: null,
      highlight: null,
    })
    record()

    for (const snap of snapshots) {
      expect(getText(snap.pt)).toBe(snap.text)
      expect(extractStyleRuns(snap.pt)).toEqual(snap.runs)
    }
  })

  it('rebuilds clean piece tables from valid, out-of-range, unsorted, and overlapping runs', () => {
    const pt = createPieceTable('abcdef', [
      { start: -5, end: 2, underline: true },
      { start: 4, end: 99, color: 'green' },
      { start: 3, end: 3, underline: true },
      { start: 5, end: 2, color: 'red' },
      { start: Number.NaN, end: 2, underline: true },
    ])
    expect(getText(pt)).toBe('abcdef')
    expect(extractStyleRuns(pt)).toEqual([
      { start: 0, end: 2, underline: true },
      { start: 4, end: 6, color: 'green' },
    ])

    const overlapping = createPieceTable('abcdef', [
      { start: 2, end: 5, color: 'blue' },
      { start: 0, end: 4, underline: true },
    ])
    expect(getText(overlapping)).toBe('abcdef')
    expect(extractStyleRuns(overlapping)).toEqual([
      { start: 0, end: 2, underline: true },
      { start: 2, end: 4, underline: true, color: 'blue' },
      { start: 4, end: 5, color: 'blue' },
    ])
  })

  it('ignores legacy bold fields on persisted runs while preserving remaining styles', () => {
    const legacyRuns = [
      { start: 0, end: 2, bold: true, color: 'red' },
      { start: 2, end: 4, bold: true },
    ] as unknown as StyleRun[]
    const pt = createPieceTable('你好世界', legacyRuns)
    expect(extractStyleRuns(pt)).toEqual([{ start: 0, end: 2, color: 'red' }])
  })

  it.each([11, 22, 33, 44])(
    'randomized edits and formatting match a character-level model (seed %i)',
    (seed) => {
      const random = rng(seed)
      const pt = createPieceTable('你好世界\nabcdef')
      const model: Array<{ ch: string; style?: TextStyle }> = [
        ...'你好世界\nabcdef',
      ].map((ch) => ({ ch }))

      const pickColor = (): TextColor =>
        TEXT_COLORS[Math.floor(random() * TEXT_COLORS.length)]
      const pickHighlight = (): HighlightColor =>
        HIGHLIGHT_COLORS[Math.floor(random() * HIGHLIGHT_COLORS.length)]

      for (let step = 0; step < 300; step++) {
        const op = random()
        const a = Math.floor(random() * (model.length + 1))

        if (op < 0.35) {
          const text = '字ab\n'.slice(0, 1 + Math.floor(random() * 4))
          const mode = random()
          const styleArg: TextStyle | null | undefined =
            mode < 0.5
              ? undefined
              : mode < 0.7
                ? null
                : {
                    underline: random() < 0.5 ? true : undefined,
                    dot: random() < 0.5 ? true : undefined,
                    color: random() < 0.5 ? pickColor() : undefined,
                    highlight: random() < 0.5 ? pickHighlight() : undefined,
                  }
          const expectedStyle =
            styleArg === undefined
              ? a > 0
                ? model[a - 1].style
                : undefined
              : styleArg === null
                ? undefined
                : normalizeStyle(styleArg)
          insertText(pt, a, text, styleArg)
          model.splice(
            a,
            0,
            ...[...text].map((ch) => ({ ch, style: expectedStyle })),
          )
        } else if (op < 0.6) {
          const b = Math.floor(random() * (model.length + 1))
          deleteRange(pt, a, b)
          const [s, e] = a < b ? [a, b] : [b, a]
          model.splice(s, e - s)
        } else {
          const b = Math.floor(random() * (model.length + 1))
          const patch: TextStylePatch = {}
          if (random() < 0.5) patch.underline = random() < 0.5
          if (random() < 0.5) patch.dot = random() < 0.5
          if (random() < 0.5) patch.color = random() < 0.3 ? null : pickColor()
          if (random() < 0.5) {
            patch.highlight = random() < 0.3 ? null : pickHighlight()
          }
          const [s, e] = a < b ? [a, b] : [b, a]
          let expectedChanged = false
          for (let i = s; i < e; i++) {
            const next = mergeStyle(model[i].style, patch)
            if (!sameStyle(model[i].style, next)) {
              model[i].style = next
              expectedChanged = true
            }
          }
          expect(formatRange(pt, a, b, patch)).toBe(expectedChanged)
        }

        expect(getText(pt)).toBe(model.map((m) => m.ch).join(''))
        expect(pt.pieces.every((p) => p.length > 0)).toBe(true)

        for (let i = 1; i <= model.length; i++) {
          expect(styleAt(pt, i)).toEqual(model[i - 1].style)
        }

        const rebuilt = createPieceTable(getText(pt), extractStyleRuns(pt))
        expect(getText(rebuilt)).toBe(getText(pt))
        expect(extractStyleRuns(rebuilt)).toEqual(extractStyleRuns(pt))
      }
    },
  )
})
