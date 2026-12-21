import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Registry = typeof import('./browserGuests')

// The registry is module state on purpose (pages outlive every component), so
// each test gets a fresh copy.
let registry: Registry
let layer: HTMLDivElement
let nextId = 40

beforeEach(async () => {
  vi.resetModules()
  registry = await import('./browserGuests')
  layer = document.createElement('div')
  document.body.appendChild(layer)
  rect(layer, { left: 100, top: 50, width: 1000, height: 800 })
})

afterEach(() => {
  registry.setWorkspaceBrowserGuestLayer(null)
  document.body.innerHTML = ''
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function rect(element: HTMLElement, box: { left: number, top: number, width: number, height: number }) {
  element.getBoundingClientRect = () => ({
    ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON: () => box,
  }) as DOMRect
}

function webviews(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('webview'))
}

/** What Electron does once a guest exists: it becomes addressable, then ready. */
function attach(webview: HTMLElement, id = nextId++): number {
  Object.assign(webview, { getWebContentsId: () => id })
  webview.dispatchEvent(new Event('dom-ready'))
  return id
}

async function settle() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

describe('workspace browser guests', () => {
  it('creates one blank, partitioned webview per page and registers the guest it got', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const register = vi.fn(async (_id: number) => {})
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', register)
    await settle()

    const [webview] = webviews()
    expect(webview).toBeDefined()
    // Exactly what the host's attach policy admits; anything else is denied.
    expect(webview!.getAttribute('partition')).toBe('persist:cc-haha-browser-app')
    expect(webview!.getAttribute('src')).toBe('about:blank')
    // Without it Chromium drops popups before the host can turn them into tabs.
    expect(webview!.hasAttribute('allowpopups')).toBe(true)
    expect(register).not.toHaveBeenCalled()

    const id = attach(webview!)
    await ready
    expect(register).toHaveBeenCalledWith(id)
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(true)

    // A remounted tab asks again: same page, no second element, no second registration.
    await registry.ensureWorkspaceBrowserGuest('tab-a', register)
    expect(webviews()).toEqual([webview])
    expect(register).toHaveBeenCalledTimes(1)
  })

  it('reuses an in-flight guest across synchronous ensure calls before its attach microtask runs', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const firstRegister = vi.fn(async (_id: number) => {})
    const secondRegister = vi.fn(async (_id: number) => {})

    // Second caller (e.g. newly mounted WorkspaceBrowserTab effect) arrives
    // before `waitForLayer().then(...)` appends the first slot to `layer`.
    const first = registry.ensureWorkspaceBrowserGuest('tab-a', firstRegister)
    const second = registry.ensureWorkspaceBrowserGuest('tab-a', secondRegister)
    expect(second).toBe(first)

    await settle()
    expect(webviews()).toHaveLength(1)

    const id = attach(webviews()[0]!)
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined])
    expect(firstRegister).toHaveBeenCalledTimes(1)
    expect(firstRegister).toHaveBeenCalledWith(id)
    expect(secondRegister).not.toHaveBeenCalled()
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(true)
  })

  it('reuses an in-flight guest across concurrent ensure calls before the layer mounts', async () => {
    const firstRegister = vi.fn(async (_id: number) => {})
    const secondRegister = vi.fn(async (_id: number) => {})

    const first = registry.ensureWorkspaceBrowserGuest('tab-a', firstRegister)
    const second = registry.ensureWorkspaceBrowserGuest('tab-a', secondRegister)
    expect(second).toBe(first)

    await settle()
    expect(webviews()).toHaveLength(0)

    registry.setWorkspaceBrowserGuestLayer(layer)
    await settle()
    expect(webviews()).toHaveLength(1)

    const id = attach(webviews()[0]!)
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined])
    expect(firstRegister).toHaveBeenCalledTimes(1)
    expect(firstRegister).toHaveBeenCalledWith(id)
    expect(secondRegister).not.toHaveBeenCalled()
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(true)
  })

  it('rejects a pending guest if explicitly disposed before it mounts', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const register = vi.fn(async (_id: number) => {})
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', register)

    registry.disposeWorkspaceBrowserGuest('tab-a')

    await expect(ready).rejects.toThrow('Browser page was closed before it attached')
    expect(webviews()).toHaveLength(0)
    expect(register).not.toHaveBeenCalled()
  })

  it('rejects a late dom-ready if the guest was disposed after mounting', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const register = vi.fn(async (_id: number) => {})
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', register)
    await settle()
    const [webview] = webviews()
    expect(webview).toBeDefined()

    registry.disposeWorkspaceBrowserGuest('tab-a')
    attach(webview!)

    await expect(ready).rejects.toThrow('Browser page was closed before it attached')
    expect(register).not.toHaveBeenCalled()
  })

  it('attaches a queued guest to the replacement layer if the layer swaps before its attach microtask runs', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const register = vi.fn(async (_id: number) => {})
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', register)

    layer.remove()
    const next = document.createElement('div')
    document.body.appendChild(next)
    registry.setWorkspaceBrowserGuestLayer(next)

    await settle()
    expect(layer.querySelectorAll('webview')).toHaveLength(0)
    const rebuilt = Array.from(next.querySelectorAll<HTMLElement>('webview'))
    expect(rebuilt).toHaveLength(1)

    const id = attach(rebuilt[0]!)
    await ready
    expect(register).toHaveBeenCalledTimes(1)
    expect(register).toHaveBeenCalledWith(id)
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(true)
  })

  it('reads the guest id only once the page is ready, and only the first time', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const register = vi.fn(async (_id: number) => {})
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', register)
    await settle()
    const [webview] = webviews()
    attach(webview!, 7)
    await ready
    // `dom-ready` repeats on every navigation of the page.
    attach(webview!, 8)
    await settle()
    expect(register.mock.calls).toEqual([[7]])
  })

  it('creates nothing until the layer exists', async () => {
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    await settle()
    expect(webviews()).toHaveLength(0)
    registry.setWorkspaceBrowserGuestLayer(layer)
    await settle()
    expect(webviews()).toHaveLength(1)
    expect(layer.contains(webviews()[0]!)).toBe(true)
    attach(webviews()[0]!)
    await ready
  })

  it('drops a page the host refused, so a retry starts from a fresh element', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const first = registry.ensureWorkspaceBrowserGuest('tab-a', async () => { throw new Error('not adopted') })
    await settle()
    const refused = webviews()[0]!
    attach(refused)
    await expect(first).rejects.toThrow('not adopted')
    expect(refused.isConnected).toBe(false)
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(false)

    const register = vi.fn(async (_id: number) => {})
    const retry = registry.ensureWorkspaceBrowserGuest('tab-a', register)
    await settle()
    const fresh = webviews()[0]!
    expect(fresh).not.toBe(refused)
    attach(fresh)
    await retry
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(true)
  })

  it('gives up on a guest that never attaches', async () => {
    vi.useFakeTimers()
    registry.setWorkspaceBrowserGuestLayer(layer)
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    const outcome = expect(ready).rejects.toThrow('failed to attach')
    await vi.advanceTimersByTimeAsync(10_000)
    await outcome
    expect(webviews()).toHaveLength(0)
  })

  it('draws the page over its placeholder on whole device pixels, and parks it at the same size', async () => {
    vi.stubGlobal('devicePixelRatio', 2)
    registry.setWorkspaceBrowserGuestLayer(layer)
    const stage = document.createElement('div')
    document.body.appendChild(stage)
    rect(stage, { left: 600.3, top: 152.2, width: 480.26, height: 640.74 })
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    await settle()
    attach(webviews()[0]!)
    await ready

    const release = registry.placeWorkspaceBrowserGuest('tab-a', stage, true)
    const slot = webviews()[0]!.parentElement!
    expect(slot.style).toMatchObject({ left: '500.5px', top: '102px', width: '480.5px', height: '640.5px' })
    expect(slot.style.visibility).toBe('visible')
    expect(slot.style.pointerEvents).toBe('auto')

    release()
    expect(slot.style.visibility).toBe('hidden')
    expect(slot.style.pointerEvents).toBe('none')
    // Parking never resizes the page, so hiding it does not reflow it.
    expect(slot.style.width).toBe('480.5px')
    expect(webviews()[0]!.isConnected).toBe(true)
  })

  it('applies a placement made before the page existed, and never moves the element', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const first = document.createElement('div')
    const second = document.createElement('div')
    document.body.append(first, second)
    rect(first, { left: 100, top: 50, width: 300, height: 200 })
    rect(second, { left: 400, top: 60, width: 500, height: 400 })
    registry.placeWorkspaceBrowserGuest('tab-a', first, true)
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    await settle()
    const webview = webviews()[0]!
    const slot = webview.parentElement!
    expect(slot.style).toMatchObject({ left: '0px', top: '0px', width: '300px', height: '200px', visibility: 'visible' })
    attach(webview)
    await ready

    // A webview that changes parents reloads its page; only the slot moves.
    registry.placeWorkspaceBrowserGuest('tab-a', second, true)
    expect(webview.parentElement).toBe(slot)
    expect(slot.parentElement).toBe(layer)
    expect(slot.style).toMatchObject({ left: '300px', top: '10px', width: '500px', height: '400px' })
  })

  it('lets a stale release leave a newer placement alone', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const stage = document.createElement('div')
    document.body.appendChild(stage)
    rect(stage, { left: 100, top: 50, width: 300, height: 200 })
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    await settle()
    attach(webviews()[0]!)
    await ready
    const releaseOld = registry.placeWorkspaceBrowserGuest('tab-a', stage, true)
    registry.placeWorkspaceBrowserGuest('tab-a', stage, true)
    releaseOld()
    expect(webviews()[0]!.parentElement!.style.visibility).toBe('visible')
  })

  it('follows its placeholder when the placeholder resizes', async () => {
    const observers: Array<{ callback: () => void, targets: Element[] }> = []
    vi.stubGlobal('ResizeObserver', class {
      targets: Element[] = []
      constructor(public callback: () => void) { observers.push(this) }
      observe(target: Element) { this.targets.push(target) }
      disconnect() {}
      unobserve() {}
    })
    registry.setWorkspaceBrowserGuestLayer(layer)
    const stage = document.createElement('div')
    document.body.appendChild(stage)
    rect(stage, { left: 100, top: 50, width: 300, height: 200 })
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    await settle()
    attach(webviews()[0]!)
    await ready
    registry.placeWorkspaceBrowserGuest('tab-a', stage, true)
    rect(stage, { left: 100, top: 86, width: 300, height: 164 })
    observers.find(observer => observer.targets.includes(stage))!.callback()
    expect(webviews()[0]!.parentElement!.style).toMatchObject({ top: '36px', height: '164px' })
  })

  it('ends a page by removing its element, and forgets a page the host lost', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    for (const tabId of ['closed', 'lost']) {
      const ready = registry.ensureWorkspaceBrowserGuest(tabId, async () => {})
      await settle()
      attach(webviews().at(-1)!)
      await ready
    }
    const [closed, lost] = webviews()
    registry.disposeWorkspaceBrowserGuest('closed')
    registry.forgetLostWorkspaceBrowserGuest('lost')
    expect(closed!.isConnected).toBe(false)
    expect(lost!.isConnected).toBe(false)
    expect(registry.isWorkspaceBrowserGuestRegistered('closed')).toBe(false)
    expect(registry.isWorkspaceBrowserGuestRegistered('lost')).toBe(false)
  })

  it('rebuilds a page whose element went away with an old layer instead of moving it', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    await settle()
    const old = webviews()[0]!
    attach(old)
    await ready
    layer.remove()
    const next = document.createElement('div')
    document.body.appendChild(next)
    registry.setWorkspaceBrowserGuestLayer(next)
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(false)
    const again = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    await settle()
    const rebuilt = Array.from(next.querySelectorAll('webview'))[0]!
    expect(rebuilt).not.toBe(old)
    attach(rebuilt as HTMLElement)
    await again
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(true)
  })

  it('rebuilds a page detached with an old layer even if dom-ready had not fired yet', async () => {
    vi.useFakeTimers()
    registry.setWorkspaceBrowserGuestLayer(layer)
    const first = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    first.catch(() => {})
    await settle()
    const stale = webviews()[0]!
    expect(stale.isConnected).toBe(true)

    layer.remove()
    const next = document.createElement('div')
    document.body.appendChild(next)
    registry.setWorkspaceBrowserGuestLayer(next)

    const register = vi.fn(async (_id: number) => {})
    const rebuiltPromise = registry.ensureWorkspaceBrowserGuest('tab-a', register)
    await settle()
    const rebuilt = Array.from(next.querySelectorAll<HTMLElement>('webview'))
    expect(rebuilt).toHaveLength(1)
    expect(rebuilt[0]).not.toBe(stale)

    const id = attach(rebuilt[0]!)
    await rebuiltPromise
    expect(register).toHaveBeenCalledTimes(1)
    expect(register).toHaveBeenCalledWith(id)
    expect(registry.isWorkspaceBrowserGuestRegistered('tab-a')).toBe(true)
  })

  it('keeps an app pointer gesture from being taken by a page it crosses', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const stage = document.createElement('div')
    document.body.appendChild(stage)
    rect(stage, { left: 100, top: 50, width: 300, height: 200 })
    const ready = registry.ensureWorkspaceBrowserGuest('tab-a', async () => {})
    await settle()
    attach(webviews()[0]!)
    await ready
    registry.placeWorkspaceBrowserGuest('tab-a', stage, true)
    const slot = webviews()[0]!.parentElement!

    // A drag that starts in the app (e.g. the panel resize handle).
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(slot.style.pointerEvents).toBe('none')
    expect(slot.style.visibility).toBe('visible')
    window.dispatchEvent(new Event('pointerup'))
    expect(slot.style.pointerEvents).toBe('auto')

    // A release outside the window never arrives; a plain move ends it.
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    const move = new Event('pointermove', { bubbles: true })
    Object.defineProperty(move, 'buttons', { value: 0 })
    document.body.dispatchEvent(move)
    expect(slot.style.pointerEvents).toBe('auto')
  })

  it('mounts overlay host INSIDE record.slot as a sibling AFTER <webview> and keeps non-zero layout when hidden under active agent control', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const stage = document.createElement('div')
    document.body.appendChild(stage)
    rect(stage, { left: 100, top: 50, width: 640, height: 480 })
    const ready = registry.ensureWorkspaceBrowserGuest('tab-agent', async () => {})
    await settle()
    const webview = webviews()[0]!
    attach(webview)
    await ready

    const slot = webview.parentElement!
    const overlayHost = registry.getWorkspaceBrowserOverlayHost('tab-agent')
    expect(overlayHost).not.toBeNull()
    expect(Array.from(slot.children)).toEqual([webview, overlayHost])
    expect(overlayHost!.style.position).toBe('absolute')
    expect(overlayHost!.style.zIndex).toBe('1')

    const release = registry.placeWorkspaceBrowserGuest('tab-agent', stage, true)
    registry.setWorkspaceBrowserAgentActive('tab-agent', true)

    // Switching away to a code file tab releases placement; slot must stay non-zero
    // and background-compositing (`visibility: visible; opacity: 0; inert`) so CDP
    // screencast and screenshots keep producing frames without showing on screen.
    release()
    expect(slot.style.visibility).toBe('visible')
    expect(slot.style.opacity).toBe('0')
    expect(slot.style.zIndex).toBe('-1')
    expect(slot.style.pointerEvents).toBe('none')
    expect(slot.dataset.shown).toBe('false')
    expect(slot.dataset.backgroundComposite).toBe('true')
    expect(slot.getAttribute('aria-hidden')).toBe('true')
    expect(slot.hasAttribute('inert')).toBe(true)
    expect(slot.style.left).toBe('0px')
    expect(slot.style.top).toBe('0px')
    expect(slot.style.width).toBe('640px')
    expect(slot.style.height).toBe('480px')

    // Even if stage collapses to 0x0, active agent control preserves last valid non-zero size.
    rect(stage, { left: 100, top: 50, width: 0, height: 0 })
    registry.placeWorkspaceBrowserGuest('tab-agent', stage, true)
    expect(slot.style.width).toBe('640px')
    expect(slot.style.height).toBe('480px')
    expect(slot.dataset.shown).toBe('false')
    expect(slot.dataset.backgroundComposite).toBe('true')

    // Pointer events starting inside the in-slot overlay must not trigger app-drag gesture suppression.
    rect(stage, { left: 100, top: 50, width: 640, height: 480 })
    registry.placeWorkspaceBrowserGuest('tab-agent', stage, true)
    expect(slot.style.opacity).toBe('')
    expect(slot.style.zIndex).toBe('')
    expect(slot.dataset.shown).toBe('true')
    expect(slot.dataset.backgroundComposite).toBeUndefined()
    expect(slot.hasAttribute('aria-hidden')).toBe(false)
    expect(slot.hasAttribute('inert')).toBe(false)
    overlayHost!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(slot.style.pointerEvents).toBe('auto')

    // Ending agent control while hidden suspends background compositing back to visibility:hidden.
    const releaseAgain = registry.placeWorkspaceBrowserGuest('tab-agent', stage, false)
    registry.setWorkspaceBrowserAgentActive('tab-agent', false)
    expect(slot.style.visibility).toBe('hidden')
    expect(slot.style.opacity).toBe('')
    expect(slot.dataset.backgroundComposite).toBeUndefined()
    releaseAgain()
  })

  it('keeps a hidden workspace guest compositing while PiP streaming is active and suspends on detach', async () => {
    registry.setWorkspaceBrowserGuestLayer(layer)
    const ready = registry.ensureWorkspaceBrowserGuest('tab-pip', async () => {})
    await settle()
    const webview = webviews()[0]!
    attach(webview)
    await ready

    const slot = webview.parentElement!
    // Initially created hidden at 0x0.
    expect(slot.style.visibility).toBe('hidden')

    // PiP streaming attaches while workspace panel stays closed -> 1280x800 background compositing.
    registry.setWorkspaceBrowserPipActive('tab-pip', true)
    expect(slot.style.visibility).toBe('visible')
    expect(slot.style.opacity).toBe('0')
    expect(slot.style.zIndex).toBe('-1')
    expect(slot.style.isolation).toBe('isolate')
    expect(slot.style.pointerEvents).toBe('none')
    expect(slot.style.width).toBe('1280px')
    expect(slot.style.height).toBe('800px')
    expect(slot.dataset.backgroundComposite).toBe('true')

    // App-wide pointer gestures must NOT touch hidden/background-composited slot styles.
    const visibilitySetter = vi.spyOn(slot.style, 'visibility', 'set')
    const opacitySetter = vi.spyOn(slot.style, 'opacity', 'set')
    const zIndexSetter = vi.spyOn(slot.style, 'zIndex', 'set')
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    window.dispatchEvent(new Event('pointerup'))
    expect(visibilitySetter).not.toHaveBeenCalled()
    expect(opacitySetter).not.toHaveBeenCalled()
    expect(zIndexSetter).not.toHaveBeenCalled()
    visibilitySetter.mockRestore()
    opacitySetter.mockRestore()
    zIndexSetter.mockRestore()

    // PiP detaches -> reverts to visibility:hidden so Chromium suspends compositing.
    registry.setWorkspaceBrowserPipActive('tab-pip', false)
    expect(slot.style.visibility).toBe('hidden')
    expect(slot.style.opacity).toBe('')
    expect(slot.dataset.backgroundComposite).toBeUndefined()
  })
})
