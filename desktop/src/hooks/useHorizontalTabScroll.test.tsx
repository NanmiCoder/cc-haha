import { useRef } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '@testing-library/jest-dom'
import { resolveHorizontalWheelDelta, useHorizontalTabScroll } from './useHorizontalTabScroll'

function makeOverflowStrip(
  element: HTMLElement,
  { clientWidth = 300, scrollWidth = 900, initialScrollLeft = 0 } = {},
) {
  let scrollLeft = initialScrollLeft
  Object.defineProperty(element, 'clientWidth', { configurable: true, get: () => clientWidth })
  Object.defineProperty(element, 'scrollWidth', { configurable: true, get: () => scrollWidth })
  Object.defineProperty(element, 'scrollLeft', {
    configurable: true,
    get: () => scrollLeft,
    set: (value: number) => { scrollLeft = value },
  })
  return { getScrollLeft: () => scrollLeft }
}

function StripHarness({
  nativeHorizontalWheel = false,
  onUserScroll,
  onScrollApplied,
  onAuxClose,
}: {
  nativeHorizontalWheel?: boolean
  onUserScroll?: () => void
  onScrollApplied?: () => void
  onAuxClose?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const { isMiddlePanning, handleMiddleMouseDown, shouldSuppressMiddleClick } = useHorizontalTabScroll(ref, {
    nativeHorizontalWheel,
    onUserScroll,
    onScrollApplied,
  })
  return (
    <div
      ref={ref}
      data-testid="strip"
      data-panning={isMiddlePanning ? 'true' : 'false'}
      onMouseDown={(event) => {
        if (event.button !== 1) return
        event.preventDefault()
        handleMiddleMouseDown(event)
      }}
      onAuxClick={(event) => {
        if (event.button !== 1) return
        if (shouldSuppressMiddleClick()) return
        onAuxClose?.()
      }}
    />
  )
}

describe('resolveHorizontalWheelDelta', () => {
  const overflowing = { clientWidth: 400, scrollWidth: 1000 }

  it('converts vertical mouse wheel into horizontal pixel delta across delta modes', () => {
    expect(resolveHorizontalWheelDelta(
      { deltaX: 0, deltaY: 120, deltaMode: 0, ctrlKey: false, metaKey: false },
      overflowing,
    )).toBe(120)
    expect(resolveHorizontalWheelDelta(
      { deltaX: 0, deltaY: 3, deltaMode: 1, ctrlKey: false, metaKey: false },
      overflowing,
    )).toBe(96)
    expect(resolveHorizontalWheelDelta(
      { deltaX: 0, deltaY: -1, deltaMode: 2, ctrlKey: false, metaKey: false },
      overflowing,
    )).toBe(-300)
  })

  it('uses deltaX when horizontal motion dominates unless ignoreHorizontal is set', () => {
    const horizontalEvent = { deltaX: 48, deltaY: 8, deltaMode: 0, ctrlKey: false, metaKey: false }
    expect(resolveHorizontalWheelDelta(horizontalEvent, overflowing)).toBe(48)
    expect(resolveHorizontalWheelDelta(horizontalEvent, overflowing, { ignoreHorizontal: true })).toBe(0)
  })

  it('ignores zoom gestures, zero deltas, and non-overflowing strips', () => {
    expect(resolveHorizontalWheelDelta(
      { deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: true, metaKey: false },
      overflowing,
    )).toBe(0)
    expect(resolveHorizontalWheelDelta(
      { deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, metaKey: true },
      overflowing,
    )).toBe(0)
    expect(resolveHorizontalWheelDelta(
      { deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false, metaKey: false },
      overflowing,
    )).toBe(0)
    expect(resolveHorizontalWheelDelta(
      { deltaX: 0, deltaY: 100, deltaMode: 0, ctrlKey: false, metaKey: false },
      { clientWidth: 400, scrollWidth: 400 },
    )).toBe(0)
  })
})

describe('useHorizontalTabScroll', () => {
  afterEach(() => {
    cleanup()
    document.body.style.cursor = ''
  })

  it('scrolls horizontally on vertical wheel and clamps within overflow bounds', () => {
    const onUserScroll = vi.fn()
    const onScrollApplied = vi.fn()
    render(<StripHarness onUserScroll={onUserScroll} onScrollApplied={onScrollApplied} />)
    const strip = screen.getByTestId('strip')
    const { getScrollLeft } = makeOverflowStrip(strip, { clientWidth: 300, scrollWidth: 500 })

    const wheelDown = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true })
    act(() => { strip.dispatchEvent(wheelDown) })
    expect(wheelDown.defaultPrevented).toBe(true)
    expect(getScrollLeft()).toBe(120)
    expect(onUserScroll).toHaveBeenCalledTimes(1)
    expect(onScrollApplied).toHaveBeenCalledTimes(1)

    const wheelPastEnd = new WheelEvent('wheel', { deltaY: 500, bubbles: true, cancelable: true })
    act(() => { strip.dispatchEvent(wheelPastEnd) })
    expect(getScrollLeft()).toBe(200)

    const wheelPastStart = new WheelEvent('wheel', { deltaY: -500, bubbles: true, cancelable: true })
    act(() => { strip.dispatchEvent(wheelPastStart) })
    expect(getScrollLeft()).toBe(0)
  })

  it('lets native horizontal trackpad scroll pass through when nativeHorizontalWheel is enabled', () => {
    render(<StripHarness nativeHorizontalWheel />)
    const strip = screen.getByTestId('strip')
    const { getScrollLeft } = makeOverflowStrip(strip)

    const horizontalWheel = new WheelEvent('wheel', { deltaX: 60, deltaY: 0, bubbles: true, cancelable: true })
    act(() => { strip.dispatchEvent(horizontalWheel) })
    expect(horizontalWheel.defaultPrevented).toBe(false)
    expect(getScrollLeft()).toBe(0)

    const verticalWheel = new WheelEvent('wheel', { deltaX: 0, deltaY: 80, bubbles: true, cancelable: true })
    act(() => { strip.dispatchEvent(verticalWheel) })
    expect(verticalWheel.defaultPrevented).toBe(true)
    expect(getScrollLeft()).toBe(80)
  })

  it('pans on middle-button drag past threshold and suppresses only that gesture auxclick', () => {
    const onUserScroll = vi.fn()
    const onScrollApplied = vi.fn()
    const onAuxClose = vi.fn()
    render(<StripHarness onUserScroll={onUserScroll} onScrollApplied={onScrollApplied} onAuxClose={onAuxClose} />)
    const strip = screen.getByTestId('strip')
    const { getScrollLeft } = makeOverflowStrip(strip, { initialScrollLeft: 100 })

    act(() => {
      strip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1, clientX: 200 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 120 }))
    })

    expect(strip).toHaveAttribute('data-panning', 'true')
    expect(document.body.style.cursor).toBe('grabbing')
    expect(getScrollLeft()).toBe(180)
    expect(onUserScroll).toHaveBeenCalled()
    expect(onScrollApplied).toHaveBeenCalled()

    act(() => {
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 1, clientX: 120 }))
      strip.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    })

    expect(strip).toHaveAttribute('data-panning', 'false')
    expect(document.body.style.cursor).toBe('')
    expect(onAuxClose).not.toHaveBeenCalled()

    // A subsequent middle-click without dragging closes as normal.
    act(() => {
      strip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1, clientX: 200 }))
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 1, clientX: 200 }))
      strip.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))
    })
    expect(onAuxClose).toHaveBeenCalledTimes(1)
  })

  it('ends middle-button panning cleanly when the window loses focus', () => {
    render(<StripHarness />)
    const strip = screen.getByTestId('strip')
    makeOverflowStrip(strip)

    act(() => {
      strip.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 1, clientX: 200 }))
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 150 }))
    })
    expect(strip).toHaveAttribute('data-panning', 'true')

    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(strip).toHaveAttribute('data-panning', 'false')
    expect(document.body.style.cursor).toBe('')
  })
})
