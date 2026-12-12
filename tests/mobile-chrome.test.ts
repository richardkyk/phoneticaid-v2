// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import {
  HIDE_THRESHOLD,
  INITIAL_CHROME_STATE,
  SHOW_THRESHOLD,
  TOP_REVEAL_Y,
  stepMobileChrome,
} from '@/lib/mobile-chrome'
import { useUiStore } from '@/lib/stores/ui-store'

describe('stepMobileChrome', () => {
  it('hides chrome after panning down past HIDE_THRESHOLD', () => {
    let state = INITIAL_CHROME_STATE

    // Incremental downward pans (finger moves up -> negative dy) below threshold keep chrome visible.
    state = stepMobileChrome(state, -15, -100, false)
    expect(state.hidden).toBe(false)
    state = stepMobileChrome(state, -(HIDE_THRESHOLD - 16), -120, false)
    expect(state.hidden).toBe(false)

    // Crossing the threshold hides chrome and resets accumulation.
    state = stepMobileChrome(state, -1, -125, false)
    expect(state).toEqual({ hidden: true, accumulatedY: 0 })
  })

  it('reveals chrome after panning up past SHOW_THRESHOLD', () => {
    let state = { hidden: true, accumulatedY: 0 }

    // Upward pan below threshold keeps chrome hidden.
    state = stepMobileChrome(state, SHOW_THRESHOLD - 1, -200, false)
    expect(state.hidden).toBe(true)

    // Crossing the threshold reveals chrome and resets accumulation.
    state = stepMobileChrome(state, 1, -199, false)
    expect(state).toEqual({ hidden: false, accumulatedY: 0 })
  })

  it('resets accumulated delta when pan direction reverses', () => {
    let state = INITIAL_CHROME_STATE

    // Pan down 30px (not enough to hide).
    state = stepMobileChrome(state, -30, -150, false)
    expect(state).toEqual({ hidden: false, accumulatedY: -30 })

    // Reverse upward 10px: previous -30 is discarded.
    state = stepMobileChrome(state, 10, -140, false)
    expect(state).toEqual({ hidden: false, accumulatedY: 10 })

    // Reverse downward again 35px: still below 40 because the earlier -30 was cleared.
    state = stepMobileChrome(state, -35, -175, false)
    expect(state).toEqual({ hidden: false, accumulatedY: -35 })

    // Another -5px crosses HIDE_THRESHOLD (40).
    state = stepMobileChrome(state, -5, -180, false)
    expect(state).toEqual({ hidden: true, accumulatedY: 0 })

    // Reverse while hidden: pan up 20px, then jitter down -5px clears upward progress.
    state = stepMobileChrome(state, 20, -160, false)
    expect(state).toEqual({ hidden: true, accumulatedY: 20 })
    state = stepMobileChrome(state, -5, -165, false)
    expect(state).toEqual({ hidden: true, accumulatedY: -5 })
    state = stepMobileChrome(state, 20, -145, false)
    expect(state).toEqual({ hidden: true, accumulatedY: 20 })
    state = stepMobileChrome(state, 4, -141, false)
    expect(state).toEqual({ hidden: false, accumulatedY: 0 })
  })

  it('ignores zero vertical movement', () => {
    const state = { hidden: true, accumulatedY: 12 }
    expect(stepMobileChrome(state, 0, -200, false)).toBe(state)
  })

  it('always reveals chrome when cameraY reaches or exceeds TOP_REVEAL_Y', () => {
    const hiddenState = { hidden: true, accumulatedY: 0 }

    expect(stepMobileChrome(hiddenState, -50, TOP_REVEAL_Y, false)).toEqual(
      INITIAL_CHROME_STATE,
    )
    expect(
      stepMobileChrome(hiddenState, -50, TOP_REVEAL_Y + 24, false),
    ).toEqual(INITIAL_CHROME_STATE)
  })

  it('forces chrome visible while lockedVisible is true', () => {
    const hiddenState = { hidden: true, accumulatedY: 0 }

    expect(stepMobileChrome(hiddenState, -100, -300, true)).toEqual(
      INITIAL_CHROME_STATE,
    )
    expect(stepMobileChrome(INITIAL_CHROME_STATE, -100, -300, true)).toEqual(
      INITIAL_CHROME_STATE,
    )
  })
})

describe('ui-store mobileChromeHidden', () => {
  it('defaults to false, skips redundant updates, and is not persisted', () => {
    localStorage.clear()
    useUiStore.setState({ mobileChromeHidden: false })
    expect(useUiStore.getState().mobileChromeHidden).toBe(false)

    const listener = vi.fn()
    const unsubscribe = useUiStore.subscribe(listener)
    try {
      useUiStore.getState().setMobileChromeHidden(false)
      expect(listener).not.toHaveBeenCalled()

      useUiStore.getState().setMobileChromeHidden(true)
      expect(useUiStore.getState().mobileChromeHidden).toBe(true)
      expect(listener).toHaveBeenCalledTimes(1)

      useUiStore.getState().setMobileChromeHidden(true)
      expect(listener).toHaveBeenCalledTimes(1)

      const persisted = JSON.parse(
        localStorage.getItem('ui-settings') ?? '{}',
      ) as { state?: Record<string, unknown> }
      expect(persisted.state).not.toHaveProperty('mobileChromeHidden')
    } finally {
      unsubscribe()
      useUiStore.getState().setMobileChromeHidden(false)
    }
  })
})

describe('ui-store theme', () => {
  it('defaults to jade, switches across jade/paper/night, and persists in ui-settings', () => {
    localStorage.clear()
    try {
      expect(useUiStore.getState().theme).toBe('jade')

      useUiStore.getState().setTheme('paper')
      expect(useUiStore.getState().theme).toBe('paper')
      expect(
        (
          JSON.parse(localStorage.getItem('ui-settings') ?? '{}') as {
            state?: Record<string, unknown>
          }
        ).state?.theme,
      ).toBe('paper')

      useUiStore.getState().setTheme('night')
      expect(useUiStore.getState().theme).toBe('night')
      expect(
        (
          JSON.parse(localStorage.getItem('ui-settings') ?? '{}') as {
            state?: Record<string, unknown>
          }
        ).state?.theme,
      ).toBe('night')

      useUiStore.getState().setTheme('jade')
      expect(useUiStore.getState().theme).toBe('jade')
      expect(
        (
          JSON.parse(localStorage.getItem('ui-settings') ?? '{}') as {
            state?: Record<string, unknown>
          }
        ).state?.theme,
      ).toBe('jade')
    } finally {
      useUiStore.getState().setTheme('jade')
    }
  })
})
