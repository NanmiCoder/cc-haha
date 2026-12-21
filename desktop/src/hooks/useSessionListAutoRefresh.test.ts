import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  computeSessionListBackoffMs,
  useSessionListAutoRefresh,
} from './useSessionListAutoRefresh'

describe('useSessionListAutoRefresh (#2235)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-21T00:00:00.000Z'))
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('computes exponential backoff from 1.5s up to a 30s cap', () => {
    expect(computeSessionListBackoffMs(0)).toBe(0)
    expect(computeSessionListBackoffMs(1)).toBe(1_500)
    expect(computeSessionListBackoffMs(2)).toBe(3_000)
    expect(computeSessionListBackoffMs(3)).toBe(6_000)
    expect(computeSessionListBackoffMs(4)).toBe(12_000)
    expect(computeSessionListBackoffMs(5)).toBe(24_000)
    expect(computeSessionListBackoffMs(6)).toBe(30_000)
    expect(computeSessionListBackoffMs(10)).toBe(30_000)
  })

  it('backs off exponentially on repeated failures and resets immediately on success', async () => {
    let shouldFail = true
    const fetchSessions = vi.fn(async () => !shouldFail)

    renderHook(() => useSessionListAutoRefresh(fetchSessions, true))

    // Initial mount attempt (failure #1 -> next allowed +1.5s)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(1)

    // +1.5s: attempt #2 (failure #2 -> next allowed +3s)
    await act(async () => { vi.advanceTimersByTime(1_500); await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(2)

    // +1.5s: still in 3s backoff window -> skipped
    await act(async () => { vi.advanceTimersByTime(1_500); await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(2)

    // +1.5s (total +3s since #2): attempt #3 (failure #3 -> next allowed +6s)
    await act(async () => { vi.advanceTimersByTime(1_500); await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(3)

    // +4.5s: still inside 6s window -> skipped
    await act(async () => { vi.advanceTimersByTime(4_500); await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(3)

    // +1.5s (total +6s since #3): attempt #4 succeeds -> resets backoff
    shouldFail = false
    await act(async () => { vi.advanceTimersByTime(1_500); await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(4)

    // Back to normal 1.5s building interval
    await act(async () => { vi.advanceTimersByTime(1_500); await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(5)
  })

  it('resets backoff immediately on explicit user refresh', async () => {
    const fetchSessions = vi.fn(async () => false)
    const { result } = renderHook(() => useSessionListAutoRefresh(fetchSessions, true))

    await act(async () => { await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(1_500); await Promise.resolve(); await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(2)

    // Normally backed off for 3s; manual refresh runs immediately and resets backoff.
    await act(async () => {
      await result.current()
    })
    expect(fetchSessions).toHaveBeenCalledTimes(3)
  })

  it('does not bypass an already-in-flight fetchSessions when the effect re-runs', async () => {
    let resolveFirst!: (value: boolean) => void
    const fetchSessions = vi.fn(() => new Promise<boolean>((resolve) => {
      resolveFirst = resolve
    }))

    const { rerender } = renderHook(
      ({ building }) => useSessionListAutoRefresh(fetchSessions, building),
      { initialProps: { building: false } },
    )
    await act(async () => { await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(1)

    // Transitioning indexBuilding re-runs the effect while the first request is in flight.
    rerender({ building: true })
    await act(async () => { await Promise.resolve() })
    expect(fetchSessions).toHaveBeenCalledTimes(1)

    resolveFirst(true)
    await act(async () => { await Promise.resolve(); await Promise.resolve() })
  })
})
