import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { useMobileViewport } from './useMobileViewport'

function Probe() {
  const isMobile = useMobileViewport()
  return <div data-testid="viewport-state">{isMobile ? 'mobile' : 'desktop'}</div>
}

type QueryState = Record<string, boolean>

function createMatchMediaController(initialMatches: boolean | QueryState = false, legacy = false) {
  const state: QueryState = typeof initialMatches === 'boolean'
    ? {
        '(max-width: 767px)': initialMatches,
        '(pointer: coarse)': false,
        '(pointer: fine)': false,
      }
    : { ...initialMatches }
  const listenersByQuery = new Map<string, Set<(event: MediaQueryListEvent) => void>>()
  const getSet = (query: string) => {
    let set = listenersByQuery.get(query)
    if (!set) {
      set = new Set()
      listenersByQuery.set(query, set)
    }
    return set
  }

  const addListener = vi.fn((listener: (event: MediaQueryListEvent) => void) => {
    getSet('__legacy__').add(listener)
  })
  const removeListener = vi.fn((listener: (event: MediaQueryListEvent) => void) => {
    getSet('__legacy__').delete(listener)
  })

  const matchMedia = vi.fn().mockImplementation((query: string) => {
    const queryListeners = getSet(query)
    return {
      get matches() {
        return Boolean(state[query])
      },
      media: query,
      onchange: null,
      addEventListener: legacy ? undefined : vi.fn((type: string, listener: (event: MediaQueryListEvent) => void) => {
        if (type === 'change') queryListeners.add(listener)
      }),
      removeEventListener: legacy ? undefined : vi.fn((type: string, listener: (event: MediaQueryListEvent) => void) => {
        if (type === 'change') queryListeners.delete(listener)
      }),
      addListener: (listener: (event: MediaQueryListEvent) => void) => {
        queryListeners.add(listener)
        addListener(listener)
      },
      removeListener: (listener: (event: MediaQueryListEvent) => void) => {
        queryListeners.delete(listener)
        removeListener(listener)
      },
      dispatchEvent: vi.fn(),
    }
  })

  return {
    matchMedia,
    addListener,
    removeListener,
    emit(nextMatches: boolean, query = '(max-width: 767px)') {
      state[query] = nextMatches
      const event = { matches: nextMatches, media: query } as MediaQueryListEvent
      getSet(query).forEach((listener) => listener(event))
    },
    emitAll(updates: QueryState) {
      for (const [query, nextMatches] of Object.entries(updates)) {
        state[query] = nextMatches
      }
      for (const [query, nextMatches] of Object.entries(updates)) {
        const event = { matches: nextMatches, media: query } as MediaQueryListEvent
        getSet(query).forEach((listener) => listener(event))
      }
    },
    getListenerCount() {
      let total = 0
      for (const [query, set] of listenersByQuery) {
        if (query === '__legacy__') continue
        total += set.size
      }
      return total
    },
  }
}

describe('useMobileViewport', () => {
  const originalMatchMedia = window.matchMedia

  afterEach(() => {
    cleanup()
    document.documentElement.removeAttribute('data-touch-h5')
    if (originalMatchMedia) {
      window.matchMedia = originalMatchMedia
    } else {
      Reflect.deleteProperty(window, 'matchMedia')
    }
  })

  it('defaults to desktop when matchMedia is unavailable', () => {
    Reflect.deleteProperty(window, 'matchMedia')

    render(<Probe />)

    expect(screen.getByTestId('viewport-state')).toHaveTextContent('desktop')
  })

  it('tracks viewport and pointer changes and removes all listeners on cleanup', () => {
    const controller = createMatchMediaController(false)
    window.matchMedia = controller.matchMedia as typeof window.matchMedia

    const { unmount } = render(<Probe />)

    expect(screen.getByTestId('viewport-state')).toHaveTextContent('desktop')
    expect(controller.matchMedia).toHaveBeenCalledWith('(max-width: 767px)')
    expect(controller.matchMedia).toHaveBeenCalledWith('(pointer: coarse)')
    expect(controller.matchMedia).toHaveBeenCalledWith('(pointer: fine)')
    expect(controller.getListenerCount()).toBe(3)

    act(() => {
      controller.emit(true)
    })

    expect(screen.getByTestId('viewport-state')).toHaveTextContent('mobile')

    unmount()

    expect(controller.getListenerCount()).toBe(0)
  })

  it('reads the initial media query before first paint', () => {
    const controller = createMatchMediaController(true)
    window.matchMedia = controller.matchMedia as typeof window.matchMedia

    render(<Probe />)

    expect(screen.getByTestId('viewport-state')).toHaveTextContent('mobile')
  })

  it('falls back to legacy media query listeners', () => {
    const controller = createMatchMediaController(false, true)
    window.matchMedia = controller.matchMedia as typeof window.matchMedia

    const { unmount } = render(<Probe />)

    expect(controller.addListener).toHaveBeenCalledTimes(3)

    act(() => {
      controller.emit(true)
    })

    expect(screen.getByTestId('viewport-state')).toHaveTextContent('mobile')

    unmount()

    expect(controller.removeListener).toHaveBeenCalledTimes(3)
    expect(controller.getListenerCount()).toBe(0)
  })

  it('gives a wide touch browser the touch controls too, because a tablet has no hover', () => {
    const controller = createMatchMediaController(false)
    window.matchMedia = controller.matchMedia as typeof window.matchMedia
    document.documentElement.setAttribute('data-touch-h5', 'true')

    render(<Probe />)
    expect(screen.getByTestId('viewport-state')).toHaveTextContent('mobile')
  })

  it('reacts to 2-in-1 / tablet pointer dock and undock transitions dynamically', () => {
    const controller = createMatchMediaController({
      '(max-width: 767px)': false,
      '(pointer: coarse)': false,
      '(pointer: fine)': true,
    })
    window.matchMedia = controller.matchMedia as typeof window.matchMedia

    render(<Probe />)
    expect(screen.getByTestId('viewport-state')).toHaveTextContent('desktop')

    // Detaching keyboard switches primary pointer to coarse touch.
    act(() => {
      controller.emitAll({ '(pointer: coarse)': true, '(pointer: fine)': false })
    })
    expect(screen.getByTestId('viewport-state')).toHaveTextContent('mobile')

    // Re-docking keyboard/trackpad returns primary pointer to fine mouse.
    act(() => {
      controller.emitAll({ '(pointer: coarse)': false, '(pointer: fine)': true })
    })
    expect(screen.getByTestId('viewport-state')).toHaveTextContent('desktop')
  })
})
