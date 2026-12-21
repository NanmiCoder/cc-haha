import { useEffect, useState } from 'react'
import {
  COARSE_POINTER_QUERY,
  FINE_POINTER_QUERY,
  isTouchPrimaryPointer,
} from '../lib/touchH5'

const MOBILE_VIEWPORT_QUERY = '(max-width: 767px)'

function safeMatchMedia(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  try {
    return window.matchMedia(query)
  } catch {
    return null
  }
}

function subscribeMediaQuery(
  mediaQuery: MediaQueryList | null,
  listener: (event: MediaQueryListEvent) => void,
): () => void {
  if (!mediaQuery) return () => {}
  if (typeof mediaQuery.addEventListener === 'function') {
    mediaQuery.addEventListener('change', listener)
    return () => mediaQuery.removeEventListener('change', listener)
  }
  if (typeof mediaQuery.addListener === 'function') {
    mediaQuery.addListener(listener)
    return () => mediaQuery.removeListener?.(listener)
  }
  return () => {}
}

function getInitialMobileViewport() {
  return safeMatchMedia(MOBILE_VIEWPORT_QUERY)?.matches ?? false
}

/**
 * True when controls should take their touch form: narrower than a tablet, or
 * any touch H5 browser. A tablet is wide enough for the desktop sizes but has
 * no hover and no precise pointer, so it gets the same 44px targets and bottom
 * sheets as a phone; only the page layout around them differs.
 *
 * Subscribes to `(pointer: coarse)` and `(pointer: fine)` alongside viewport
 * width so 2-in-1 / tablet dock-undock transitions stay in lockstep with
 * `useMobileShellLayout`.
 */
export function useMobileViewport() {
  const [narrow, setNarrow] = useState(getInitialMobileViewport)
  const [, setPointerRevision] = useState(0)

  useEffect(() => {
    const widthQuery = safeMatchMedia(MOBILE_VIEWPORT_QUERY)
    const coarseQuery = safeMatchMedia(COARSE_POINTER_QUERY)
    const fineQuery = safeMatchMedia(FINE_POINTER_QUERY)
    if (!widthQuery && !coarseQuery && !fineQuery) return

    const handleWidthChange = (event: MediaQueryListEvent) => {
      setNarrow(event.matches)
    }
    const handlePointerChange = () => {
      setPointerRevision((count) => count + 1)
    }

    if (widthQuery) setNarrow(widthQuery.matches)
    const unsubs = [
      subscribeMediaQuery(widthQuery, handleWidthChange),
      subscribeMediaQuery(coarseQuery, handlePointerChange),
      subscribeMediaQuery(fineQuery, handlePointerChange),
    ]

    return () => {
      for (const unsubscribe of unsubs) unsubscribe()
    }
  }, [])

  return narrow || isTouchPrimaryPointer()
}
