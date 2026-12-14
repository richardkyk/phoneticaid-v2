import * as React from 'react'

export const MOBILE_BREAKPOINT = 768

export function shouldAutoFocusEditor(): boolean {
  if (typeof window === 'undefined') return true
  if (
    window.innerWidth < MOBILE_BREAKPOINT ||
    Boolean(window.matchMedia?.('(pointer: coarse)').matches)
  ) {
    return false
  }
  return true
}

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState<boolean | undefined>(undefined)

  React.useEffect(() => {
    const onChange = () => {
      setIsMobile(window.innerWidth < MOBILE_BREAKPOINT)
    }
    onChange()
    const mql = window.matchMedia?.(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`)
    mql?.addEventListener('change', onChange)
    return () => mql?.removeEventListener('change', onChange)
  }, [])

  return !!isMobile
}
