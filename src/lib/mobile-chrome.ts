export interface ChromeScrollState {
  hidden: boolean
  accumulatedY: number
}

export const INITIAL_CHROME_STATE: ChromeScrollState = {
  hidden: false,
  accumulatedY: 0,
}

export const HIDE_THRESHOLD = 40
export const SHOW_THRESHOLD = 24
export const TOP_REVEAL_Y = 0
export const MOBILE_HEADER_HEIGHT = 48

export function stepMobileChrome(
  state: ChromeScrollState,
  dy: number,
  cameraY: number,
  lockedVisible: boolean,
): ChromeScrollState {
  if (lockedVisible || cameraY >= TOP_REVEAL_Y) {
    return INITIAL_CHROME_STATE
  }
  if (dy === 0) return state

  const reversed =
    (dy < 0 && state.accumulatedY > 0) || (dy > 0 && state.accumulatedY < 0)
  const accumulatedY = reversed ? dy : state.accumulatedY + dy

  if (accumulatedY <= -HIDE_THRESHOLD) {
    return { hidden: true, accumulatedY: 0 }
  }
  if (accumulatedY >= SHOW_THRESHOLD) {
    return { hidden: false, accumulatedY: 0 }
  }
  return { hidden: state.hidden, accumulatedY }
}
