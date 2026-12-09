import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { useMobileViewport } from '../../hooks/useMobileViewport'
import { resolveMobileShellLayout, useMobileShellLayout } from './mobileShellLayout'

describe('resolveMobileShellLayout', () => {
  it('keeps Electron on the desktop shell at any size', () => {
    expect(resolveMobileShellLayout({ desktopRuntime: true, coarsePointer: true, narrow: true })).toBe('desktop')
  })

  it('treats any narrow browser window as a phone', () => {
    expect(resolveMobileShellLayout({ desktopRuntime: false, coarsePointer: false, narrow: true })).toBe('phone')
    expect(resolveMobileShellLayout({ desktopRuntime: false, coarsePointer: true, narrow: true })).toBe('phone')
  })

  it('makes a wide window a tablet only when its primary pointer is touch', () => {
    // iPad or an Android tablet.
    expect(resolveMobileShellLayout({ desktopRuntime: false, coarsePointer: true, narrow: false })).toBe('tablet')
    // A desktop, or a laptop whose screen also takes touch: mouse or trackpad first.
    expect(resolveMobileShellLayout({ desktopRuntime: false, coarsePointer: false, narrow: false })).toBe('desktop')
  })
})

function AlignmentProbe() {
  const layout = useMobileShellLayout(false)
  const isMobile = useMobileViewport()
  return createElement('div', {
    'data-testid': 'layout-alignment',
    'data-layout': layout,
    'data-mobile': String(isMobile),
  })
}

describe('useMobileShellLayout and useMobileViewport pointer alignment', () => {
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

  it('keeps AppShell layout and ActiveSession mobile viewport aligned across 2-in-1 dock and undock', () => {
    const state: Record<string, boolean> = {
      '(max-width: 767px)': false,
      '(pointer: coarse)': false,
      '(pointer: fine)': true,
    }
    const listeners = new Map<string, Set<() => void>>()
    window.matchMedia = ((query: string) => {
      let set = listeners.get(query)
      if (!set) {
        set = new Set()
        listeners.set(query, set)
      }
      return {
        get matches() {
          return Boolean(state[query])
        },
        media: query,
        addEventListener: (_type: string, fn: () => void) => {
          set.add(fn)
        },
        removeEventListener: (_type: string, fn: () => void) => {
          set.delete(fn)
        },
      }
    }) as unknown as typeof window.matchMedia

    const flipPointer = (coarse: boolean, fine: boolean) => {
      state['(pointer: coarse)'] = coarse
      state['(pointer: fine)'] = fine
      listeners.get('(pointer: coarse)')?.forEach((fn) => fn())
      listeners.get('(pointer: fine)')?.forEach((fn) => fn())
    }

    render(createElement(AlignmentProbe))
    const probe = screen.getByTestId('layout-alignment')
    expect(probe.getAttribute('data-layout')).toBe('desktop')
    expect(probe.getAttribute('data-mobile')).toBe('false')

    // Undocking a 2-in-1 switches BOTH hooks to tablet/mobile together.
    act(() => flipPointer(true, false))
    expect(probe.getAttribute('data-layout')).toBe('tablet')
    expect(probe.getAttribute('data-mobile')).toBe('true')

    // Re-docking switches BOTH hooks back to desktop together (even if data-touch-h5 was set at boot).
    document.documentElement.setAttribute('data-touch-h5', 'true')
    act(() => flipPointer(false, true))
    expect(probe.getAttribute('data-layout')).toBe('desktop')
    expect(probe.getAttribute('data-mobile')).toBe('false')
  })
})
