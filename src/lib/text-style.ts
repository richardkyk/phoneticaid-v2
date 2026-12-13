export const BOLD_FONT_SCALE = 0.88

export const TEXT_COLORS = ['red', 'blue', 'green', 'amber', 'purple'] as const

export type TextColor = (typeof TEXT_COLORS)[number]

export const HIGHLIGHT_COLORS = [
  'yellow',
  'red',
  'green',
  'blue',
  'purple',
] as const

export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number]

export interface TextStyle {
  bold?: boolean
  underline?: boolean
  dot?: boolean
  color?: TextColor
  highlight?: HighlightColor
}

export interface TextStylePatch {
  bold?: boolean
  underline?: boolean
  dot?: boolean
  color?: TextColor | null
  highlight?: HighlightColor | null
}

export interface StyleRun {
  start: number
  end: number
  bold?: boolean
  underline?: boolean
  dot?: boolean
  color?: TextColor
  highlight?: HighlightColor
}

export const TEXT_COLOR_META: Record<
  TextColor,
  { label: string; cssVar: string; printHex: string }
> = {
  red: { label: 'Red', cssVar: '--text-color-red', printHex: '#b91c1c' },
  blue: { label: 'Blue', cssVar: '--text-color-blue', printHex: '#1d4ed8' },
  green: { label: 'Green', cssVar: '--text-color-green', printHex: '#15803d' },
  amber: { label: 'Amber', cssVar: '--text-color-amber', printHex: '#b45309' },
  purple: {
    label: 'Purple',
    cssVar: '--text-color-purple',
    printHex: '#7e22ce',
  },
}

export const HIGHLIGHT_COLOR_META: Record<
  HighlightColor,
  { label: string; cssVar: string; swatchCssVar: string; printRgba: string }
> = {
  yellow: {
    label: 'Yellow',
    cssVar: '--highlight-color-yellow',
    swatchCssVar: '--highlight-swatch-yellow',
    printRgba: 'rgba(250, 204, 21, 0.34)',
  },
  red: {
    label: 'Red',
    cssVar: '--highlight-color-red',
    swatchCssVar: '--highlight-swatch-red',
    printRgba: 'rgba(248, 113, 113, 0.28)',
  },
  green: {
    label: 'Green',
    cssVar: '--highlight-color-green',
    swatchCssVar: '--highlight-swatch-green',
    printRgba: 'rgba(74, 222, 128, 0.28)',
  },
  blue: {
    label: 'Blue',
    cssVar: '--highlight-color-blue',
    swatchCssVar: '--highlight-swatch-blue',
    printRgba: 'rgba(96, 165, 250, 0.28)',
  },
  purple: {
    label: 'Purple',
    cssVar: '--highlight-color-purple',
    swatchCssVar: '--highlight-swatch-purple',
    printRgba: 'rgba(192, 132, 252, 0.28)',
  },
}

export function isTextColor(value: unknown): value is TextColor {
  return (
    typeof value === 'string' &&
    (TEXT_COLORS as ReadonlyArray<string>).includes(value)
  )
}

export function isHighlightColor(value: unknown): value is HighlightColor {
  return (
    typeof value === 'string' &&
    (HIGHLIGHT_COLORS as ReadonlyArray<string>).includes(value)
  )
}

export function normalizeStyle(
  style?: TextStyle | null,
): TextStyle | undefined {
  if (!style) return undefined
  const bold = style.bold === true
  const underline = style.underline === true
  const dot = style.dot === true
  const color = isTextColor(style.color) ? style.color : undefined
  const highlight = isHighlightColor(style.highlight)
    ? style.highlight
    : undefined
  if (!bold && !underline && !dot && !color && !highlight) return undefined
  const result: TextStyle = {}
  if (bold) result.bold = true
  if (underline) result.underline = true
  if (dot) result.dot = true
  if (color) result.color = color
  if (highlight) result.highlight = highlight
  return result
}

export function sameStyle(a?: TextStyle | null, b?: TextStyle | null): boolean {
  const na = normalizeStyle(a)
  const nb = normalizeStyle(b)
  return (
    na?.bold === nb?.bold &&
    na?.underline === nb?.underline &&
    na?.dot === nb?.dot &&
    na?.color === nb?.color &&
    na?.highlight === nb?.highlight
  )
}

function normalizeStyleRuns(runs?: ReadonlyArray<StyleRun>): StyleRun[] {
  if (!runs || runs.length === 0) return []
  const normalized: StyleRun[] = []
  for (const run of runs) {
    if (!Number.isFinite(run.start) || !Number.isFinite(run.end)) continue
    const start = Math.trunc(run.start)
    const end = Math.trunc(run.end)
    if (start >= end) continue
    const style = normalizeStyle(run)
    if (!style) continue
    const prev = normalized.at(-1)
    if (prev && prev.end === start && sameStyle(prev, style)) {
      prev.end = end
    } else {
      normalized.push({ start, end, ...style })
    }
  }
  return normalized
}

export function sameStyleRuns(
  a?: ReadonlyArray<StyleRun>,
  b?: ReadonlyArray<StyleRun>,
): boolean {
  const na = normalizeStyleRuns(a)
  const nb = normalizeStyleRuns(b)
  if (na.length !== nb.length) return false
  for (let i = 0; i < na.length; i++) {
    if (
      na[i].start !== nb[i].start ||
      na[i].end !== nb[i].end ||
      !sameStyle(na[i], nb[i])
    ) {
      return false
    }
  }
  return true
}

export function mergeStyle(
  base: TextStyle | null | undefined,
  patch: TextStylePatch,
): TextStyle | undefined {
  const next: TextStyle = { ...normalizeStyle(base) }
  if (patch.bold !== undefined) {
    if (patch.bold) next.bold = true
    else delete next.bold
  }
  if (patch.underline !== undefined) {
    if (patch.underline) next.underline = true
    else delete next.underline
  }
  if (patch.dot !== undefined) {
    if (patch.dot) next.dot = true
    else delete next.dot
  }
  if (patch.color !== undefined) {
    if (patch.color === null) delete next.color
    else next.color = patch.color
  }
  if (patch.highlight !== undefined) {
    if (patch.highlight === null) delete next.highlight
    else next.highlight = patch.highlight
  }
  return normalizeStyle(next)
}

export function styleCssColor(color: TextColor): string {
  return `var(${TEXT_COLOR_META[color].cssVar})`
}

export function highlightCssColor(color: HighlightColor): string {
  return `var(${HIGHLIGHT_COLOR_META[color].cssVar})`
}

export function highlightSwatchCssColor(color: HighlightColor): string {
  return `var(${HIGHLIGHT_COLOR_META[color].swatchCssVar})`
}
