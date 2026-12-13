export const TEXT_COLORS = ['red', 'blue', 'green', 'amber', 'purple'] as const

export type TextColor = (typeof TEXT_COLORS)[number]

export interface TextStyle {
  bold?: boolean
  color?: TextColor
}

export interface TextStylePatch {
  bold?: boolean
  color?: TextColor | null
}

export interface StyleRun {
  start: number
  end: number
  bold?: boolean
  color?: TextColor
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

export function isTextColor(value: unknown): value is TextColor {
  return (
    typeof value === 'string' &&
    (TEXT_COLORS as ReadonlyArray<string>).includes(value)
  )
}

export function normalizeStyle(
  style?: TextStyle | null,
): TextStyle | undefined {
  if (!style) return undefined
  const bold = style.bold === true
  const color = isTextColor(style.color) ? style.color : undefined
  if (!bold && !color) return undefined
  const result: TextStyle = {}
  if (bold) result.bold = true
  if (color) result.color = color
  return result
}

export function sameStyle(a?: TextStyle | null, b?: TextStyle | null): boolean {
  const na = normalizeStyle(a)
  const nb = normalizeStyle(b)
  return na?.bold === nb?.bold && na?.color === nb?.color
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
  if (patch.color !== undefined) {
    if (patch.color === null) delete next.color
    else next.color = patch.color
  }
  return normalizeStyle(next)
}

export function styleCssColor(color: TextColor): string {
  return `var(${TEXT_COLOR_META[color].cssVar})`
}
