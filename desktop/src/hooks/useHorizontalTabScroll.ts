import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

const DRAG_START_THRESHOLD = 4
const WHEEL_LINE_HEIGHT_PX = 32
const WHEEL_PAGE_STEP_RATIO = 0.75

/**
 * Converts a wheel event into a horizontal scroll delta in CSS pixels.
 * Returns 0 when the event is a zoom gesture (Ctrl/Meta), when the container
 * does not overflow horizontally, or when the delta is zero.
 */
export function resolveHorizontalWheelDelta(
  event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey' | 'metaKey'>,
  element: Pick<HTMLElement, 'clientWidth' | 'scrollWidth'>,
  options?: { ignoreHorizontal?: boolean },
): number {
  if (event.ctrlKey || event.metaKey) return 0
  if (element.scrollWidth <= element.clientWidth) return 0

  const horizontalDominant = Math.abs(event.deltaX) >= Math.abs(event.deltaY)
  if (horizontalDominant && options?.ignoreHorizontal) return 0

  const rawDelta = horizontalDominant ? event.deltaX : event.deltaY
  if (rawDelta === 0) return 0

  const scale = event.deltaMode === 1
    ? WHEEL_LINE_HEIGHT_PX
    : event.deltaMode === 2
      ? Math.max(element.clientWidth * WHEEL_PAGE_STEP_RATIO, 1)
      : 1

  return rawDelta * scale
}

type UseHorizontalTabScrollOptions = {
  /**
   * When true (for `overflow-x-auto` containers), let the browser handle
   * horizontal-dominant wheel/trackpad gestures natively and only translate
   * vertical wheel motion into horizontal scroll.
   */
  nativeHorizontalWheel?: boolean
  /** Called when the user drives horizontal scroll via wheel or middle-drag. */
  onUserScroll?: () => void
  /** Called immediately after `scrollLeft` is mutated. */
  onScrollApplied?: () => void
}

/**
 * Adds horizontal wheel scrolling and middle-button drag panning to a tab
 * strip container while preserving middle-click close when the pointer does
 * not move past the drag threshold.
 */
export function useHorizontalTabScroll(
  containerRef: RefObject<HTMLElement | null>,
  options: UseHorizontalTabScrollOptions = {},
) {
  const { nativeHorizontalWheel = false, onUserScroll, onScrollApplied } = options
  const onUserScrollRef = useRef(onUserScroll)
  const onScrollAppliedRef = useRef(onScrollApplied)
  onUserScrollRef.current = onUserScroll
  onScrollAppliedRef.current = onScrollApplied

  const [isMiddlePanning, setIsMiddlePanning] = useState(false)
  const middlePanRef = useRef<{
    startX: number
    startScrollLeft: number
    active: boolean
  } | null>(null)
  const suppressMiddleAuxClickRef = useRef(false)
  const cleanupListenersRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return

    const handleWheel = (event: WheelEvent) => {
      const delta = resolveHorizontalWheelDelta(event, el, {
        ignoreHorizontal: nativeHorizontalWheel,
      })
      if (delta === 0) return

      const maxScrollLeft = el.scrollWidth - el.clientWidth
      if (maxScrollLeft <= 0) return

      event.preventDefault()
      onUserScrollRef.current?.()
      const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, el.scrollLeft + delta))
      if (nextScrollLeft !== el.scrollLeft) {
        el.scrollLeft = nextScrollLeft
        onScrollAppliedRef.current?.()
      }
    }

    // Must be non-passive so `preventDefault()` blocks overscroll/back-swipe
    // navigation and avoids Chromium's passive-listener console warning.
    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', handleWheel)
    }
  }, [containerRef, nativeHorizontalWheel])

  const stopMiddlePan = useCallback(() => {
    middlePanRef.current = null
    setIsMiddlePanning(false)
    cleanupListenersRef.current?.()
    cleanupListenersRef.current = null
  }, [])

  useEffect(() => () => {
    cleanupListenersRef.current?.()
    cleanupListenersRef.current = null
  }, [])

  useEffect(() => {
    if (!isMiddlePanning) return
    const previousCursor = document.body.style.cursor
    document.body.style.cursor = 'grabbing'
    return () => {
      document.body.style.cursor = previousCursor
    }
  }, [isMiddlePanning])

  const handleMiddleMouseDown = useCallback((event: { button: number; clientX: number }) => {
    if (event.button !== 1) return

    // Arm fresh for this middle-button gesture (mirrors left-drag click
    // suppression: `auxclick` fires after `mouseup`, so clearing on release
    // would defeat the suppression).
    suppressMiddleAuxClickRef.current = false
    cleanupListenersRef.current?.()
    cleanupListenersRef.current = null

    const el = containerRef.current
    if (!el || el.scrollWidth <= el.clientWidth) {
      middlePanRef.current = null
      return
    }

    middlePanRef.current = {
      startX: event.clientX,
      startScrollLeft: el.scrollLeft,
      active: false,
    }

    const handleMouseMove = (moveEvent: MouseEvent) => {
      const pan = middlePanRef.current
      const targetEl = containerRef.current
      if (!pan || !targetEl) {
        stopMiddlePan()
        return
      }

      const deltaX = moveEvent.clientX - pan.startX
      if (!pan.active) {
        if (Math.abs(deltaX) < DRAG_START_THRESHOLD) return
        pan.active = true
        suppressMiddleAuxClickRef.current = true
        setIsMiddlePanning(true)
      }

      const maxScrollLeft = targetEl.scrollWidth - targetEl.clientWidth
      if (maxScrollLeft <= 0) return

      onUserScrollRef.current?.()
      const nextScrollLeft = Math.max(0, Math.min(maxScrollLeft, pan.startScrollLeft - deltaX))
      if (nextScrollLeft !== targetEl.scrollLeft) {
        targetEl.scrollLeft = nextScrollLeft
        onScrollAppliedRef.current?.()
      }
    }

    const handlePanEnd = () => {
      stopMiddlePan()
    }

    window.addEventListener('mousemove', handleMouseMove)
    // Capture phase ensures panning terminates even if a tab's own `mouseup`
    // handler stops bubble propagation.
    window.addEventListener('mouseup', handlePanEnd, true)
    window.addEventListener('blur', handlePanEnd)

    cleanupListenersRef.current = () => {
      window.removeEventListener('mousemove', handleMouseMove)
      window.removeEventListener('mouseup', handlePanEnd, true)
      window.removeEventListener('blur', handlePanEnd)
    }
  }, [containerRef, stopMiddlePan])

  const shouldSuppressMiddleClick = useCallback(() => {
    if (!suppressMiddleAuxClickRef.current) return false
    suppressMiddleAuxClickRef.current = false
    return true
  }, [])

  return {
    isMiddlePanning,
    handleMiddleMouseDown,
    shouldSuppressMiddleClick,
  }
}
