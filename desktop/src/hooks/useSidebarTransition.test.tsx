import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  SIDEBAR_CLOSE_EXIT_MS,
  SIDEBAR_CLOSE_SETTLE_MS,
  SIDEBAR_OPEN_EXIT_MS,
  SIDEBAR_OPEN_SETTLE_MS,
  useSidebarTransition,
} from './useSidebarTransition'

function mockReducedMotion(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? matches : false,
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

describe('useSidebarTransition', () => {
  const originalMatchMedia = window.matchMedia

  beforeEach(() => {
    vi.useFakeTimers()
    mockReducedMotion(false)
  })

  afterEach(() => {
    vi.useRealTimers()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  it('mounts settled without playing an entrance animation', () => {
    const openHook = renderHook(() => useSidebarTransition(true))
    expect(openHook.result.current).toMatchObject({
      phase: 'open',
      renderExpanded: true,
      renderRail: false,
      expandedEntering: false,
      expandedExiting: false,
      railEntering: false,
      railExiting: false,
    })

    const closedHook = renderHook(() => useSidebarTransition(false))
    expect(closedHook.result.current).toMatchObject({
      phase: 'closed',
      renderExpanded: false,
      renderRail: true,
      expandedEntering: false,
      expandedExiting: false,
      railEntering: false,
      railExiting: false,
    })
  })

  it('keeps the expanded layer mounted as exiting while collapsing, then unmounts and settles', () => {
    const { result, rerender } = renderHook(({ expanded }) => useSidebarTransition(expanded), {
      initialProps: { expanded: true },
    })

    rerender({ expanded: false })

    // Frame 0: both layers present so the expanded panel fades out instead of
    // leaving an empty void while the shell glides down to rail width.
    expect(result.current).toMatchObject({
      phase: 'closing',
      renderExpanded: true,
      renderRail: true,
      expandedExiting: true,
      expandedEntering: false,
      railEntering: true,
      railExiting: false,
    })

    act(() => {
      vi.advanceTimersByTime(SIDEBAR_CLOSE_EXIT_MS)
    })

    // After the fast exit fade completes, the expanded panel unmounts while
    // the rail finishes settling.
    expect(result.current).toMatchObject({
      phase: 'closing',
      renderExpanded: false,
      renderRail: true,
      expandedExiting: false,
      railEntering: true,
    })

    act(() => {
      vi.advanceTimersByTime(SIDEBAR_CLOSE_SETTLE_MS - SIDEBAR_CLOSE_EXIT_MS)
    })

    expect(result.current).toMatchObject({
      phase: 'closed',
      renderExpanded: false,
      renderRail: true,
      expandedExiting: false,
      railEntering: false,
    })
  })

  it('keeps the rail mounted as exiting while expanding, then unmounts and settles', () => {
    const { result, rerender } = renderHook(({ expanded }) => useSidebarTransition(expanded), {
      initialProps: { expanded: false },
    })

    rerender({ expanded: true })

    expect(result.current).toMatchObject({
      phase: 'opening',
      renderExpanded: true,
      renderRail: true,
      expandedEntering: true,
      expandedExiting: false,
      railExiting: true,
      railEntering: false,
    })

    act(() => {
      vi.advanceTimersByTime(SIDEBAR_OPEN_EXIT_MS)
    })

    expect(result.current).toMatchObject({
      phase: 'opening',
      renderExpanded: true,
      renderRail: false,
      expandedEntering: true,
      railExiting: false,
    })

    act(() => {
      vi.advanceTimersByTime(SIDEBAR_OPEN_SETTLE_MS - SIDEBAR_OPEN_EXIT_MS)
    })

    expect(result.current).toMatchObject({
      phase: 'open',
      renderExpanded: true,
      renderRail: false,
      expandedEntering: false,
      railExiting: false,
    })
  })

  it('cancels stale timers cleanly when toggled back mid-flight', () => {
    const { result, rerender } = renderHook(({ expanded }) => useSidebarTransition(expanded), {
      initialProps: { expanded: true },
    })

    rerender({ expanded: false })
    act(() => {
      vi.advanceTimersByTime(80)
    })
    expect(result.current.phase).toBe('closing')

    // Reverse before the close timers fire.
    rerender({ expanded: true })
    expect(result.current).toMatchObject({
      phase: 'opening',
      renderExpanded: true,
      renderRail: true,
      expandedEntering: true,
      railExiting: true,
    })

    // Advancing past the old close settle timer must not snap back to closed.
    act(() => {
      vi.advanceTimersByTime(SIDEBAR_CLOSE_SETTLE_MS)
    })
    expect(result.current.phase).toBe('opening')
    expect(result.current.renderExpanded).toBe(true)
    expect(result.current.renderRail).toBe(false)

    act(() => {
      vi.advanceTimersByTime(SIDEBAR_OPEN_SETTLE_MS)
    })
    expect(result.current.phase).toBe('open')
    expect(result.current.expandedEntering).toBe(false)
  })

  it('skips exiting and entering phases when prefers-reduced-motion is active', () => {
    mockReducedMotion(true)
    const { result, rerender } = renderHook(({ expanded }) => useSidebarTransition(expanded), {
      initialProps: { expanded: true },
    })

    rerender({ expanded: false })
    expect(result.current).toMatchObject({
      phase: 'closed',
      renderExpanded: false,
      renderRail: true,
      expandedExiting: false,
      railEntering: false,
    })

    rerender({ expanded: true })
    expect(result.current).toMatchObject({
      phase: 'open',
      renderExpanded: true,
      renderRail: false,
      expandedEntering: false,
      railExiting: false,
    })
  })
})
