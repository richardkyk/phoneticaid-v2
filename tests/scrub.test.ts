import { describe, expect, it } from 'vitest'
import {
  buildRulerTicks,
  positionScrubMagnifier,
  stepScrubDelta,
  valueToLevelPct,
} from '@/lib/scrub'

describe('valueToLevelPct', () => {
  it('maps true min/max to 0 and 100 with a sqrt curve in between', () => {
    expect(valueToLevelPct(1, 1, 100)).toBe(0)
    expect(valueToLevelPct(25, 0, 100)).toBe(50)
    expect(valueToLevelPct(100, 1, 100)).toBe(100)
  })

  it('never reaches 100% before true max and clamps out-of-range values', () => {
    expect(valueToLevelPct(28, 1, 100)).toBeLessThan(100)
    expect(valueToLevelPct(0, 1, 100)).toBe(0)
    expect(valueToLevelPct(150, 1, 100)).toBe(100)
  })
})

describe('stepScrubDelta', () => {
  it('steps integers cleanly and clamps to bounds', () => {
    expect(stepScrubDelta(10, 36, 1, 12, 1, 100, 0)).toBe(13)
    expect(stepScrubDelta(10, -240, 1, 12, 1, 100, 0)).toBe(1)
    expect(stepScrubDelta(95, 200, 1, 12, 1, 100, 0)).toBe(100)
  })

  it('avoids floating-point drift for 0.1 steps', () => {
    expect(stepScrubDelta(0.1, 20, 0.1, 10, 0, 20, 1)).toBe(0.3)
    expect(stepScrubDelta(1.1, 10, 0.1, 10, 0, 30, 1)).toBe(1.2)
  })

  it('steps margins in increments of 5', () => {
    expect(stepScrubDelta(15, 28, 5, 14, 0, 80, 0)).toBe(25)
    expect(stepScrubDelta(15, -100, 5, 14, 0, 80, 0)).toBe(0)
  })
})

describe('buildRulerTicks', () => {
  it('builds symmetric ticks centered on current value and marks out-of-range ticks', () => {
    const ticks = buildRulerTicks(0, 1, 0, 10, 3, 5, 0)
    expect(ticks).toHaveLength(7)
    expect(ticks[3]).toEqual({
      value: 0,
      offsetSteps: 0,
      major: true,
      inRange: true,
    })
    expect(ticks[2].inRange).toBe(false)
    expect(ticks[4].inRange).toBe(true)
  })
})

describe('positionScrubMagnifier', () => {
  it('places the magnifier centered above the anchor when room exists', () => {
    const pos = positionScrubMagnifier(
      { left: 150, top: 400, width: 100, height: 32 },
      { width: 180, height: 64 },
      { width: 390, height: 844 },
    )
    expect(pos.placement).toBe('above')
    expect(pos.left).toBe(110)
    expect(pos.top).toBe(324)
  })

  it('clamps near screen edges and flips below when too close to the top', () => {
    const pos = positionScrubMagnifier(
      { left: 310, top: 40, width: 70, height: 32 },
      { width: 180, height: 64 },
      { width: 390, height: 844 },
      56,
    )
    expect(pos.placement).toBe('below')
    expect(pos.left).toBe(200)
    expect(pos.top).toBe(84)
  })
})
