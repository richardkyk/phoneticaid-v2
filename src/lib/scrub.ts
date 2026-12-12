import { clamp } from './utils'

/**
 * Computes the 0..100 fill percentage for a scrubbable level bar across the
 * field's true [min, max] bounds using a gentle sqrt curve:
 * - Hits 0% only at true `min` and 100% only at true `max` (never fills up early).
 * - Keeps everyday values readable instead of cramped into a tiny sliver.
 */
export function valueToLevelPct(
  value: number,
  min: number,
  max: number,
): number {
  if (!Number.isFinite(value) || max <= min) return 0
  const normalized = clamp((value - min) / (max - min), 0, 1)
  return Math.sqrt(normalized) * 100
}

/**
 * Snaps and clamps a horizontal scrub delta to clean step increments with no
 * IEEE-754 trailing decimals.
 */
export function stepScrubDelta(
  startValue: number,
  dxPx: number,
  step: number,
  pxPerStep: number,
  min: number,
  max: number,
  decimalPoints = 0,
): number {
  if (!Number.isFinite(dxPx) || step <= 0 || pxPerStep <= 0) {
    return clamp(startValue, min, max)
  }
  const steps = Math.round(dxPx / pxPerStep)
  const raw = clamp(startValue + steps * step, min, max)
  const factor = 10 ** decimalPoints
  return Math.round(raw * factor) / factor
}

export interface RulerTick {
  value: number
  /** Offset in step counts from the current value (negative = left, positive = right). */
  offsetSteps: number
  major: boolean
  inRange: boolean
}

/**
 * Generates tick marks centered on `value` for the floating scrub magnifier ruler.
 */
export function buildRulerTicks(
  value: number,
  step: number,
  min: number,
  max: number,
  halfCount = 10,
  majorEvery = 5,
  decimalPoints = 0,
): Array<RulerTick> {
  const factor = 10 ** decimalPoints
  const currentIndex = Math.round(value / step)
  const ticks: Array<RulerTick> = []
  for (let i = -halfCount; i <= halfCount; i++) {
    const idx = currentIndex + i
    const tickValue = Math.round(idx * step * factor) / factor
    ticks.push({
      value: tickValue,
      offsetSteps: i,
      major: idx % majorEvery === 0,
      inRange: tickValue >= min - 1e-9 && tickValue <= max + 1e-9,
    })
  }
  return ticks
}

export interface ScrubPopoverPosition {
  left: number
  top: number
  placement: 'above' | 'below'
}

/**
 * Positions the floating value magnifier centered above an anchor rect,
 * clamping horizontally to the viewport and flipping below when near the top.
 */
export function positionScrubMagnifier(
  anchor: { left: number; top: number; width: number; height: number },
  popover: { width: number; height: number },
  viewport: { width: number; height: number },
  topInset = 8,
  gap = 12,
  edgeMargin = 10,
): ScrubPopoverPosition {
  const centerX = anchor.left + anchor.width / 2
  const maxLeft = Math.max(
    edgeMargin,
    viewport.width - popover.width - edgeMargin,
  )
  const left = clamp(centerX - popover.width / 2, edgeMargin, maxLeft)

  const aboveTop = anchor.top - popover.height - gap
  if (aboveTop >= topInset) {
    return { left, top: aboveTop, placement: 'above' }
  }
  const belowTop = clamp(
    anchor.top + anchor.height + gap,
    topInset,
    Math.max(topInset, viewport.height - popover.height - edgeMargin),
  )
  return { left, top: belowTop, placement: 'below' }
}
