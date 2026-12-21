import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'

/**
 * 1px slack absorbs subpixel rounding at fractional display scales (125%/150%)
 * so non-overflowing containers and resting top/bottom boundaries never get
 * washed out by an edge-fade mask.
 */
export const SCROLL_EDGE_FADE_TOLERANCE_PX = 1

export type ScrollEdgeFadeState = {
  fadeTop: boolean
  fadeBottom: boolean
}

export type UseScrollEdgeFadeOptions = {
  /**
   * When false, measurement is paused and both edges stay explicitly un-faded
   * (`"false"`) so CSS edge-fade rules resolve to `mask-image: none`.
   * Defaults to true.
   */
  enabled?: boolean
}

export type ScrollEdgeFadeProps = {
  'data-fade-top': 'true' | 'false'
  'data-fade-bottom': 'true' | 'false'
}

export type UseScrollEdgeFadeResult<T extends HTMLElement> = {
  /** Callback ref to attach directly to the scrollable element. */
  ref: (node: T | null) => void
  fadeTop: boolean
  fadeBottom: boolean
  /** Ready-to-spread `data-fade-top` / `data-fade-bottom` attributes. */
  fadeProps: ScrollEdgeFadeProps
  /** Re-measures immediately (e.g. after a programmatic `scrollTop` write). */
  sync: () => void
}

const NO_FADE: ScrollEdgeFadeState = { fadeTop: false, fadeBottom: false }

/**
 * Computes whether an element actually has hidden vertical content scrolled
 * past its top or bottom edge.
 */
export function measureScrollEdgeFade(
  element: Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'> | null | undefined,
): ScrollEdgeFadeState {
  if (!element) return NO_FADE
  const { scrollTop, clientHeight, scrollHeight } = element
  if (clientHeight <= 0 || scrollHeight <= clientHeight + SCROLL_EDGE_FADE_TOLERANCE_PX) {
    return NO_FADE
  }
  const maxScrollTop = scrollHeight - clientHeight
  const clampedScrollTop = Math.max(0, Math.min(maxScrollTop, scrollTop))
  return {
    fadeTop: clampedScrollTop > SCROLL_EDGE_FADE_TOLERANCE_PX,
    fadeBottom: maxScrollTop - clampedScrollTop > SCROLL_EDGE_FADE_TOLERANCE_PX,
  }
}

/**
 * Dynamically drives `data-fade-top` and `data-fade-bottom` on `.scroll-edge-fade`
 * and `.codex-edge-fade` containers from real overflow and scroll position.
 *
 * Defaults to un-faded (`"false"`) on initial paint so short, non-scrollable
 * content never renders washed-out text, and only triggers React updates when
 * an edge actually crosses its overflow threshold.
 */
export function useScrollEdgeFade<T extends HTMLElement = HTMLDivElement>(
  options: UseScrollEdgeFadeOptions = {},
): UseScrollEdgeFadeResult<T> {
  const { enabled = true } = options
  const [fadeState, setFadeState] = useState<ScrollEdgeFadeState>(NO_FADE)
  const fadeStateRef = useRef<ScrollEdgeFadeState>(NO_FADE)
  const nodeRef = useRef<T | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const enabledRef = useRef(enabled)

  const applyState = useCallback((next: ScrollEdgeFadeState) => {
    const current = fadeStateRef.current
    if (current.fadeTop === next.fadeTop && current.fadeBottom === next.fadeBottom) {
      return
    }
    fadeStateRef.current = next
    setFadeState(next)
  }, [])

  const sync = useCallback(() => {
    if (!enabledRef.current) {
      applyState(NO_FADE)
      return
    }
    applyState(measureScrollEdgeFade(nodeRef.current))
  }, [applyState])

  const detach = useCallback(() => {
    cleanupRef.current?.()
    cleanupRef.current = null
  }, [])

  const attach = useCallback((node: T | null) => {
    detach()
    if (!node || !enabledRef.current) {
      return
    }

    const handleUpdate = () => {
      applyState(measureScrollEdgeFade(node))
    }

    node.addEventListener('scroll', handleUpdate, { passive: true })
    node.addEventListener('load', handleUpdate, true)

    let resizeObserver: ResizeObserver | null = null
    const observedChildren = new Set<Element>()
    const syncObservedChildren = () => {
      if (!resizeObserver) return
      const nextChildren = new Set<Element>(Array.from(node.children))
      for (const child of observedChildren) {
        if (!nextChildren.has(child)) {
          resizeObserver.unobserve(child)
          observedChildren.delete(child)
        }
      }
      for (const child of nextChildren) {
        if (!observedChildren.has(child)) {
          resizeObserver.observe(child)
          observedChildren.add(child)
        }
      }
    }

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(handleUpdate)
      resizeObserver.observe(node)
      // Observe direct children too: once `node` hits `max-h`, style/attribute
      // changes inside children (e.g. CodeViewer wrap toggle, `<details>`) can
      // change `node.scrollHeight` without changing `node`'s own border-box.
      syncObservedChildren()
    }

    let mutationObserver: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver((mutations) => {
        if (mutations.some((mutation) => mutation.type === 'childList' && mutation.target === node)) {
          syncObservedChildren()
        }
        handleUpdate()
      })
      // Observe child/text changes only — never attributes, since this hook
      // itself updates `data-fade-top` / `data-fade-bottom` on `node`.
      mutationObserver.observe(node, {
        childList: true,
        subtree: true,
        characterData: true,
      })
    }

    cleanupRef.current = () => {
      node.removeEventListener('scroll', handleUpdate)
      node.removeEventListener('load', handleUpdate, true)
      resizeObserver?.disconnect()
      observedChildren.clear()
      mutationObserver?.disconnect()
    }

    handleUpdate()
  }, [applyState, detach])

  const ref = useCallback((node: T | null) => {
    nodeRef.current = node
    attach(node)
  }, [attach])

  useLayoutEffect(() => {
    enabledRef.current = enabled
    if (!enabled) {
      detach()
      applyState(NO_FADE)
      return
    }
    // Reconnect after StrictMode's cleanup/replay cycle or when `enabled` turns on.
    if (!cleanupRef.current && nodeRef.current) {
      attach(nodeRef.current)
    } else {
      sync()
    }
    return () => {
      detach()
    }
  }, [enabled, attach, detach, applyState, sync])

  // Reset stale fade state when a conditionally rendered scroll container
  // unmounts while its owner stays mounted. Runs after ref detach+reattach in
  // the commit phase, so inline wrapper refs that reattach the same node
  // immediately never trigger a state reset loop.
  useLayoutEffect(() => {
    if (!nodeRef.current) {
      applyState(NO_FADE)
    }
  })

  const fadeProps = useMemo<ScrollEdgeFadeProps>(() => ({
    'data-fade-top': enabled && fadeState.fadeTop ? 'true' : 'false',
    'data-fade-bottom': enabled && fadeState.fadeBottom ? 'true' : 'false',
  }), [enabled, fadeState.fadeTop, fadeState.fadeBottom])

  return {
    ref,
    fadeTop: enabled && fadeState.fadeTop,
    fadeBottom: enabled && fadeState.fadeBottom,
    fadeProps,
    sync,
  }
}
