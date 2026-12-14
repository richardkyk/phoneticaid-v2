// @vitest-environment jsdom
import { act, createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Editor } from '@/components/editor'
import { HiddenInput } from '@/components/hidden-input'
import { MOBILE_BREAKPOINT, shouldAutoFocusEditor } from '@/hooks/use-mobile'
import {
  HIDE_THRESHOLD,
  INITIAL_CHROME_STATE,
  INITIAL_WINDOW_SCROLL_STATE,
  SHOW_THRESHOLD,
  TOP_REVEAL_Y,
  stepMobileChrome,
  stepWindowScrollChrome,
} from '@/lib/mobile-chrome'
import { useCursorStore } from '@/lib/stores/cursor-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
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

describe('stepWindowScrollChrome', () => {
  it('hides after scrolling down past HIDE_THRESHOLD and reveals after scrolling up past SHOW_THRESHOLD', () => {
    let state = INITIAL_WINDOW_SCROLL_STATE
    const maxScrollY = 800

    state = stepWindowScrollChrome(state, HIDE_THRESHOLD - 1, maxScrollY, false)
    expect(state.chrome.hidden).toBe(false)
    expect(state.lastScrollY).toBe(HIDE_THRESHOLD - 1)

    state = stepWindowScrollChrome(state, HIDE_THRESHOLD, maxScrollY, false)
    expect(state).toEqual({
      chrome: { hidden: true, accumulatedY: 0 },
      lastScrollY: HIDE_THRESHOLD,
    })

    state = stepWindowScrollChrome(state, 200, maxScrollY, false)
    expect(state.chrome.hidden).toBe(true)

    state = stepWindowScrollChrome(
      state,
      200 - (SHOW_THRESHOLD - 1),
      maxScrollY,
      false,
    )
    expect(state.chrome.hidden).toBe(true)

    state = stepWindowScrollChrome(
      state,
      200 - SHOW_THRESHOLD,
      maxScrollY,
      false,
    )
    expect(state).toEqual({
      chrome: { hidden: false, accumulatedY: 0 },
      lastScrollY: 200 - SHOW_THRESHOLD,
    })
  })

  it('reveals at top when scrollY reaches 0 or negative iOS top bounce', () => {
    const hiddenNearTop = {
      chrome: { hidden: true, accumulatedY: 0 },
      lastScrollY: 12,
    }

    expect(stepWindowScrollChrome(hiddenNearTop, 0, 800, false)).toEqual(
      INITIAL_WINDOW_SCROLL_STATE,
    )
    expect(stepWindowScrollChrome(hiddenNearTop, -32, 800, false)).toEqual(
      INITIAL_WINDOW_SCROLL_STATE,
    )
  })

  it('ignores iOS bottom overscroll bounce-back without falsely revealing chrome', () => {
    const maxScrollY = 500
    let state = stepWindowScrollChrome(
      INITIAL_WINDOW_SCROLL_STATE,
      maxScrollY,
      maxScrollY,
      false,
    )
    expect(state.chrome.hidden).toBe(true)
    expect(state.lastScrollY).toBe(maxScrollY)

    const overscrolled = stepWindowScrollChrome(
      state,
      maxScrollY + 75,
      maxScrollY,
      false,
    )
    expect(overscrolled).toBe(state)

    const bouncedBack = stepWindowScrollChrome(
      overscrolled,
      maxScrollY,
      maxScrollY,
      false,
    )
    expect(bouncedBack).toBe(state)
    expect(bouncedBack.chrome.hidden).toBe(true)
  })

  it('stays visible on short non-scrolling pages where maxScrollY is 0', () => {
    const next = stepWindowScrollChrome(
      INITIAL_WINDOW_SCROLL_STATE,
      60,
      0,
      false,
    )
    expect(next).toBe(INITIAL_WINDOW_SCROLL_STATE)
    expect(next.chrome.hidden).toBe(false)
  })

  it('stays visible when lockedVisible is true', () => {
    const hiddenState = {
      chrome: { hidden: true, accumulatedY: 0 },
      lastScrollY: 160,
    }

    const unlocked = stepWindowScrollChrome(hiddenState, 240, 800, true)
    expect(unlocked).toEqual({
      chrome: INITIAL_CHROME_STATE,
      lastScrollY: 240,
    })

    const unchanged = stepWindowScrollChrome(unlocked, 240, 800, true)
    expect(unchanged).toBe(unlocked)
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

function setViewport({ width, coarse }: { width: number; coarse: boolean }) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches:
        query === '(pointer: coarse)'
          ? coarse
          : query === `(max-width: ${MOBILE_BREAKPOINT - 1}px)`
            ? width < MOBILE_BREAKPOINT
            : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

describe('editor auto-focus on mobile and touch viewports', () => {
  const originalInnerWidth = Object.getOwnPropertyDescriptor(
    window,
    'innerWidth',
  )
  const originalMatchMedia = Object.getOwnPropertyDescriptor(
    window,
    'matchMedia',
  )
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  let scrollToSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    ;(
      globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true
    scrollToSpy = vi.spyOn(window, 'scrollTo').mockImplementation(() => {})
    useKaraokeStore.getState().exit()
    useCursorStore.getState().setFocused(false)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => {
      root.unmount()
    })
    container.remove()
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    useCursorStore.getState().setFocused(false)
    scrollToSpy.mockRestore()
    if (originalInnerWidth) {
      Object.defineProperty(window, 'innerWidth', originalInnerWidth)
    }
    if (originalMatchMedia) {
      Object.defineProperty(window, 'matchMedia', originalMatchMedia)
    } else {
      Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('shouldAutoFocusEditor disables autofocus on narrow or coarse-pointer viewports and enables it on desktop', () => {
    setViewport({ width: MOBILE_BREAKPOINT - 1, coarse: false })
    expect(shouldAutoFocusEditor()).toBe(false)

    setViewport({ width: 1024, coarse: true })
    expect(shouldAutoFocusEditor()).toBe(false)

    setViewport({ width: MOBILE_BREAKPOINT, coarse: false })
    expect(shouldAutoFocusEditor()).toBe(true)

    setViewport({ width: 1280, coarse: false })
    expect(shouldAutoFocusEditor()).toBe(true)
  })

  it('does not auto-focus HiddenInput on narrow or coarse-pointer viewports', () => {
    setViewport({ width: 390, coarse: false })
    const inputRef = createRef<HTMLTextAreaElement>()
    act(() => {
      root.render(createElement(HiddenInput, { ref: inputRef }))
    })
    expect(inputRef.current).not.toBeNull()
    expect(document.activeElement).not.toBe(inputRef.current)
    expect(useCursorStore.getState().focused).toBe(false)

    act(() => {
      root.unmount()
    })

    setViewport({ width: 1024, coarse: true })
    root = createRoot(container)
    const tabletInputRef = createRef<HTMLTextAreaElement>()
    act(() => {
      root.render(createElement(HiddenInput, { ref: tabletInputRef }))
    })
    expect(tabletInputRef.current).not.toBeNull()
    expect(document.activeElement).not.toBe(tabletInputRef.current)
    expect(useCursorStore.getState().focused).toBe(false)
  })

  it('auto-focuses HiddenInput on desktop viewports and resets focused on unmount', () => {
    setViewport({ width: 1280, coarse: false })
    const inputRef = createRef<HTMLTextAreaElement>()
    act(() => {
      root.render(createElement(HiddenInput, { ref: inputRef }))
    })
    expect(document.activeElement).toBe(inputRef.current)
    expect(useCursorStore.getState().focused).toBe(true)

    act(() => {
      root.unmount()
    })
    expect(useCursorStore.getState().focused).toBe(false)
  })

  it('does not focus the editor textarea on window focus for mobile/coarse viewports', () => {
    for (const viewport of [
      { width: 390, coarse: false },
      { width: 1024, coarse: true },
    ]) {
      setViewport(viewport)
      const viewportRef = createRef<HTMLDivElement>()
      act(() => {
        root.render(
          createElement(Editor, {
            viewportRef,
            children: createElement('div', { 'data-testid': 'doc-child' }),
          }),
        )
      })

      const textarea = container.querySelector('textarea')
      expect(textarea).not.toBeNull()
      expect(document.activeElement).toBe(document.body)
      expect(useCursorStore.getState().focused).toBe(false)

      act(() => {
        window.dispatchEvent(new Event('focus'))
      })
      expect(document.activeElement).toBe(document.body)
      expect(useCursorStore.getState().focused).toBe(false)

      act(() => {
        root.unmount()
      })
      root = createRoot(container)
    }
  })

  it('re-focuses the editor textarea on window focus for desktop viewports', () => {
    setViewport({ width: 1280, coarse: false })
    const viewportRef = createRef<HTMLDivElement>()
    act(() => {
      root.render(
        createElement(Editor, {
          viewportRef,
          children: createElement('div', { 'data-testid': 'doc-child' }),
        }),
      )
    })

    const textarea = container.querySelector('textarea')
    expect(textarea).not.toBeNull()
    expect(document.activeElement).toBe(textarea)

    act(() => {
      textarea?.blur()
    })
    expect(document.activeElement).toBe(document.body)
    expect(useCursorStore.getState().focused).toBe(false)

    act(() => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(document.activeElement).toBe(textarea)
    expect(useCursorStore.getState().focused).toBe(true)
  })
})
