import { useEffect, useState } from 'react'
import {
  COARSE_POINTER_QUERY,
  FINE_POINTER_QUERY,
  isTouchPrimaryPointer,
} from '../../lib/touchH5'

export { COARSE_POINTER_QUERY }

/**
 * Which shell the app draws.
 *
 * - `desktop`: Electron, or a desktop browser at least a tablet wide.
 * - `phone`: anything narrower than a tablet outside Electron. One page at a
 *   time, a stack you go back through.
 * - `tablet`: a browser at least a tablet wide whose primary pointer is touch
 *   (iPad, Android tablets, or a legacy touch-H5 fallback). A laptop with a
 *   touch screen still has a fine mouse or trackpad as its primary pointer and
 *   keeps the desktop app and desktop controls.
 */
export type MobileShellLayout = 'desktop' | 'phone' | 'tablet'

export const TABLET_MIN_WIDTH_PX = 768
const PHONE_QUERY = `(max-width: ${TABLET_MIN_WIDTH_PX - 1}px)`

export function resolveMobileShellLayout({
  desktopRuntime,
  coarsePointer,
  narrow,
}: {
  desktopRuntime: boolean
  /** The primary pointer is touch: `(pointer: coarse)`. */
  coarsePointer: boolean
  narrow: boolean
}): MobileShellLayout {
  if (desktopRuntime) return 'desktop'
  if (narrow) return 'phone'
  return coarsePointer ? 'tablet' : 'desktop'
}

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
  listener: () => void,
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

function matchesPhoneWidth(): boolean {
  return safeMatchMedia(PHONE_QUERY)?.matches ?? false
}

export function useMobileShellLayout(desktopRuntime: boolean): MobileShellLayout {
  const [narrow, setNarrow] = useState(matchesPhoneWidth)
  const [, setPointerRevision] = useState(0)

  useEffect(() => {
    const phoneQuery = safeMatchMedia(PHONE_QUERY)
    const coarseQuery = safeMatchMedia(COARSE_POINTER_QUERY)
    const fineQuery = safeMatchMedia(FINE_POINTER_QUERY)
    if (!phoneQuery && !coarseQuery && !fineQuery) return

    const updateWidth = () => {
      if (phoneQuery) setNarrow(phoneQuery.matches)
    }
    const updatePointer = () => {
      setPointerRevision((count) => count + 1)
    }

    updateWidth()
    const unsubs = [
      subscribeMediaQuery(phoneQuery, updateWidth),
      subscribeMediaQuery(coarseQuery, updatePointer),
      subscribeMediaQuery(fineQuery, updatePointer),
    ]
    return () => {
      for (const unsubscribe of unsubs) unsubscribe()
    }
  }, [])

  return resolveMobileShellLayout({
    desktopRuntime,
    coarsePointer: isTouchPrimaryPointer(),
    narrow,
  })
}
