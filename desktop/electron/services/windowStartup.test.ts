import { describe, expect, it, vi } from 'vitest'
import { loadAndRevealMainWindow } from './windowStartup'

describe('Electron main window startup', () => {
  it('reveals the main window after the renderer loads', async () => {
    const order: string[] = []
    const onLoadFailure = vi.fn()

    const result = await loadAndRevealMainWindow({
      load: async () => { order.push('load') },
      beforeReveal: () => { order.push('before-reveal') },
      reveal: () => { order.push('reveal') },
      onLoadFailure,
    })

    expect(result).toEqual({ loaded: true })
    expect(order).toEqual(['load', 'before-reveal', 'reveal'])
    expect(onLoadFailure).not.toHaveBeenCalled()
  })

  it('still reveals the main window and reports the error when renderer loading fails', async () => {
    const order: string[] = []
    const failure = new Error('renderer entry unavailable')

    const result = await loadAndRevealMainWindow({
      load: async () => {
        order.push('load')
        throw failure
      },
      beforeReveal: () => { order.push('before-reveal') },
      reveal: () => { order.push('reveal') },
      onLoadFailure: (error) => {
        expect(error).toBe(failure)
        order.push('failure')
      },
    })

    expect(result).toEqual({ loaded: false, error: failure })
    expect(order).toEqual(['load', 'before-reveal', 'reveal', 'failure'])
  })

  it('treats an undefined rejection as a load failure', async () => {
    const reveal = vi.fn()
    const onLoadFailure = vi.fn()

    const result = await loadAndRevealMainWindow({
      load: () => Promise.reject(undefined),
      beforeReveal: vi.fn(),
      reveal,
      onLoadFailure,
    })

    expect(result).toEqual({ loaded: false, error: undefined })
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(onLoadFailure).toHaveBeenCalledWith(undefined)
  })

  it('keeps the main window hidden on a successful hidden login launch', async () => {
    const beforeReveal = vi.fn()
    const reveal = vi.fn()
    const onLoadFailure = vi.fn()

    const result = await loadAndRevealMainWindow({
      load: async () => {},
      beforeReveal,
      reveal,
      onLoadFailure,
      startHidden: true,
    })

    expect(result).toEqual({ loaded: true })
    expect(beforeReveal).not.toHaveBeenCalled()
    expect(reveal).not.toHaveBeenCalled()
    expect(onLoadFailure).not.toHaveBeenCalled()
  })

  it('still reveals the main window on load failure even when started hidden', async () => {
    const beforeReveal = vi.fn()
    const reveal = vi.fn()
    const onLoadFailure = vi.fn()
    const failure = new Error('renderer crash')

    const result = await loadAndRevealMainWindow({
      load: async () => { throw failure },
      beforeReveal,
      reveal,
      onLoadFailure,
      startHidden: true,
    })

    expect(result).toEqual({ loaded: false, error: failure })
    expect(beforeReveal).toHaveBeenCalledTimes(1)
    expect(reveal).toHaveBeenCalledTimes(1)
    expect(onLoadFailure).toHaveBeenCalledWith(failure)
  })
})
