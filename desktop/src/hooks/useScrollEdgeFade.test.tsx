import { useCallback, useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { measureScrollEdgeFade, useScrollEdgeFade } from './useScrollEdgeFade'

type ScrollMetrics = {
  clientHeight: number
  scrollHeight: number
  scrollTop: number
}

function mockScrollMetrics(element: HTMLElement, initial: ScrollMetrics) {
  const state = { ...initial }
  Object.defineProperty(element, 'clientHeight', {
    configurable: true,
    get: () => state.clientHeight,
  })
  Object.defineProperty(element, 'scrollHeight', {
    configurable: true,
    get: () => state.scrollHeight,
  })
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => state.scrollTop,
    set: (value: number) => {
      state.scrollTop = value
    },
  })
  return state
}

function FadeHarness({
  enabled = true,
  mounted = true,
  inlineRef = false,
  initialMetrics,
  onSyncReady,
  onState,
}: {
  enabled?: boolean
  mounted?: boolean
  inlineRef?: boolean
  initialMetrics?: ScrollMetrics
  onSyncReady?: (sync: () => void) => void
  onState?: (state: { fadeTop: boolean; fadeBottom: boolean }) => void
}) {
  const { ref: scrollFadeRef, fadeTop, fadeBottom, fadeProps, sync } = useScrollEdgeFade<HTMLDivElement>({ enabled })
  const initialMetricsRef = useRef(initialMetrics)
  initialMetricsRef.current = initialMetrics
  onSyncReady?.(sync)
  onState?.({ fadeTop, fadeBottom })
  const [lines, setLines] = useState(['line 1'])

  const stableRef = useCallback((node: HTMLDivElement | null) => {
    if (node && initialMetricsRef.current && !node.dataset.metricsSeeded) {
      node.dataset.metricsSeeded = 'true'
      mockScrollMetrics(node, initialMetricsRef.current)
    }
    scrollFadeRef(node)
  }, [scrollFadeRef])

  return (
    <div>
      <button type="button" onClick={() => setLines((prev) => [...prev, `line ${prev.length + 1}`])}>
        append
      </button>
      <button type="button" onClick={() => setLines((prev) => prev.slice(0, -1))}>
        pop
      </button>
      {mounted ? (
        <div
          data-testid="viewport"
          ref={inlineRef
            ? (node) => {
                if (node && initialMetrics && !node.dataset.metricsSeeded) {
                  node.dataset.metricsSeeded = 'true'
                  mockScrollMetrics(node, initialMetrics)
                }
                scrollFadeRef(node)
              }
            : stableRef}
          {...fadeProps}
        >
          {lines.map((line) => <div key={line}>{line}</div>)}
        </div>
      ) : null}
    </div>
  )
}

describe('measureScrollEdgeFade', () => {
  it('disables both fades for null, zero-height, non-overflowing, and 1px subpixel-slack containers', () => {
    expect(measureScrollEdgeFade(null)).toEqual({ fadeTop: false, fadeBottom: false })
    expect(measureScrollEdgeFade({ clientHeight: 0, scrollHeight: 0, scrollTop: 0 })).toEqual({
      fadeTop: false,
      fadeBottom: false,
    })
    expect(measureScrollEdgeFade({ clientHeight: 40, scrollHeight: 40, scrollTop: 0 })).toEqual({
      fadeTop: false,
      fadeBottom: false,
    })
    expect(measureScrollEdgeFade({ clientHeight: 40, scrollHeight: 41, scrollTop: 0 })).toEqual({
      fadeTop: false,
      fadeBottom: false,
    })
  })

  it('tracks top, middle, bottom, subpixel bottom slack, and overscroll bounds', () => {
    expect(measureScrollEdgeFade({ clientHeight: 200, scrollHeight: 600, scrollTop: 0 })).toEqual({
      fadeTop: false,
      fadeBottom: true,
    })
    expect(measureScrollEdgeFade({ clientHeight: 200, scrollHeight: 600, scrollTop: 120 })).toEqual({
      fadeTop: true,
      fadeBottom: true,
    })
    expect(measureScrollEdgeFade({ clientHeight: 200, scrollHeight: 600, scrollTop: 400 })).toEqual({
      fadeTop: true,
      fadeBottom: false,
    })
    expect(measureScrollEdgeFade({ clientHeight: 200, scrollHeight: 600, scrollTop: 399.5 })).toEqual({
      fadeTop: true,
      fadeBottom: false,
    })
    // Rubber-band overscroll on macOS clamps cleanly to bounds.
    expect(measureScrollEdgeFade({ clientHeight: 200, scrollHeight: 600, scrollTop: -12 })).toEqual({
      fadeTop: false,
      fadeBottom: true,
    })
    expect(measureScrollEdgeFade({ clientHeight: 200, scrollHeight: 600, scrollTop: 420 })).toEqual({
      fadeTop: true,
      fadeBottom: false,
    })
  })
})

describe('useScrollEdgeFade', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('defaults to un-faded when content does not overflow', () => {
    render(<FadeHarness initialMetrics={{ clientHeight: 40, scrollHeight: 40, scrollTop: 0 }} />)
    const viewport = screen.getByTestId('viewport')
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'false')
  })

  it('updates top and bottom fade attributes as an overflowing container scrolls', () => {
    render(<FadeHarness initialMetrics={{ clientHeight: 200, scrollHeight: 600, scrollTop: 0 }} />)
    const viewport = screen.getByTestId('viewport')

    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'true')

    viewport.scrollTop = 150
    fireEvent.scroll(viewport)
    expect(viewport).toHaveAttribute('data-fade-top', 'true')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'true')

    viewport.scrollTop = 400
    fireEvent.scroll(viewport)
    expect(viewport).toHaveAttribute('data-fade-top', 'true')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'false')

    viewport.scrollTop = 0
    fireEvent.scroll(viewport)
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'true')
  })

  it('observes direct element children for max-h-capped descendant resizes and reacts to mutations and sync', async () => {
    let resizeCallback: ResizeObserverCallback | null = null
    const observed = new Set<Element>()
    const observe = vi.fn((el: Element) => { observed.add(el) })
    const unobserve = vi.fn((el: Element) => { observed.delete(el) })
    const disconnect = vi.fn(() => { observed.clear() })
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb
      }
      observe = observe
      unobserve = unobserve
      disconnect = disconnect
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    let syncFn: (() => void) | null = null
    const { unmount } = render(
      <FadeHarness onSyncReady={(sync) => { syncFn = sync }} />,
    )
    const viewport = screen.getByTestId('viewport')
    const firstChild = viewport.firstElementChild!
    // Both the scroll viewport itself and its direct element child are observed
    // so style/wrap changes inside a fixed max-h container re-measure scrollHeight.
    expect(observed.has(viewport)).toBe(true)
    expect(observed.has(firstChild)).toBe(true)

    const metrics = mockScrollMetrics(viewport, { clientHeight: 200, scrollHeight: 200, scrollTop: 0 })
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'false')

    // Descendant grows (e.g. CodeViewer wrap toggle or <details> open) while
    // viewport's own clientHeight stays capped at max-h: child ResizeObserver fires.
    metrics.scrollHeight = 420
    act(() => {
      resizeCallback?.(
        [{ target: firstChild } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      )
    })
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'true')

    // Programmatic scrollTop update + sync() flips top on and bottom off.
    metrics.scrollTop = 220
    act(() => {
      syncFn?.()
    })
    expect(viewport).toHaveAttribute('data-fade-top', 'true')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'false')

    // Appending a direct child syncs observed children via MutationObserver.
    metrics.scrollHeight = 200
    metrics.scrollTop = 0
    fireEvent.click(screen.getByRole('button', { name: 'append' }))
    await act(async () => {
      await Promise.resolve()
    })
    const secondChild = viewport.children[1]!
    expect(observed.has(secondChild)).toBe(true)
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'false')

    // Removing a direct child unobserves it cleanly.
    fireEvent.click(screen.getByRole('button', { name: 'pop' }))
    await act(async () => {
      await Promise.resolve()
    })
    expect(unobserve).toHaveBeenCalledWith(secondChild)
    expect(observed.has(secondChild)).toBe(false)

    unmount()
    expect(disconnect).toHaveBeenCalled()
  })

  it('cleans up listeners and observers and resets stale fade state across mounted={true -> false -> true}', () => {
    const resizeDisconnect = vi.fn()
    class FakeResizeObserver {
      observe() {}
      unobserve() {}
      disconnect = resizeDisconnect
    }
    vi.stubGlobal('ResizeObserver', FakeResizeObserver)

    const mutationDisconnect = vi.fn()
    class FakeMutationObserver {
      observe() {}
      disconnect = mutationDisconnect
      takeRecords() { return [] }
    }
    vi.stubGlobal('MutationObserver', FakeMutationObserver)

    let latestState = { fadeTop: false, fadeBottom: false }
    const { rerender } = render(
      <FadeHarness
        mounted
        initialMetrics={{ clientHeight: 160, scrollHeight: 480, scrollTop: 100 }}
        onState={(s) => { latestState = s }}
      />,
    )
    const firstViewport = screen.getByTestId('viewport')
    const removeSpy = vi.spyOn(firstViewport, 'removeEventListener')
    expect(firstViewport).toHaveAttribute('data-fade-top', 'true')
    expect(firstViewport).toHaveAttribute('data-fade-bottom', 'true')

    // Conditional unmount disconnects observers, removes listeners, and clears stale state.
    rerender(
      <FadeHarness
        mounted={false}
        initialMetrics={{ clientHeight: 160, scrollHeight: 480, scrollTop: 100 }}
        onState={(s) => { latestState = s }}
      />,
    )
    expect(screen.queryByTestId('viewport')).toBeNull()
    expect(resizeDisconnect).toHaveBeenCalled()
    expect(mutationDisconnect).toHaveBeenCalled()
    expect(removeSpy).toHaveBeenCalledWith('scroll', expect.any(Function))
    expect(removeSpy).toHaveBeenCalledWith('load', expect.any(Function), true)
    expect(latestState).toEqual({ fadeTop: false, fadeBottom: false })

    // Remounting with non-overflowing content starts un-faded without stale attrs.
    rerender(
      <FadeHarness
        mounted
        initialMetrics={{ clientHeight: 160, scrollHeight: 80, scrollTop: 0 }}
        onState={(s) => { latestState = s }}
      />,
    )
    const secondViewport = screen.getByTestId('viewport')
    expect(secondViewport).toHaveAttribute('data-fade-top', 'false')
    expect(secondViewport).toHaveAttribute('data-fade-bottom', 'false')
    expect(latestState).toEqual({ fadeTop: false, fadeBottom: false })
  })

  it('emits explicit "false" fade attributes while disabled so CSS drops edge masks and re-attaches when enabled', () => {
    const { rerender } = render(<FadeHarness enabled={false} />)
    const viewport = screen.getByTestId('viewport')
    mockScrollMetrics(viewport, { clientHeight: 160, scrollHeight: 500, scrollTop: 0 })

    // Omitting data-fade-* would fall back to the base `.scroll-edge-fade` rule (both masks on).
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'false')

    rerender(<FadeHarness enabled />)
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'true')

    rerender(<FadeHarness enabled={false} />)
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'false')
  })

  it('does not loop when wrapped in an inline callback ref on an overflowing element', () => {
    render(<FadeHarness inlineRef initialMetrics={{ clientHeight: 200, scrollHeight: 600, scrollTop: 0 }} />)
    const viewport = screen.getByTestId('viewport')
    expect(viewport).toHaveAttribute('data-fade-top', 'false')
    expect(viewport).toHaveAttribute('data-fade-bottom', 'true')
  })
})
