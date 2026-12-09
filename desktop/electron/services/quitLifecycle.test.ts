import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

// Execute the production registration without booting Electron or user sidecars.
// Dependencies are fixtures; the before-quit handler and its state are real.
function quitFixture(failingStep?: string, rejectServer = false, rejectPublicAccess = false, dataMigration: { running: boolean; cancelActive(): void; wait(): Promise<void> } | null = null, p2pClosed?: Promise<void>) {
  const desktopDir = path.basename(process.cwd()) === 'desktop'
    ? process.cwd()
    : path.join(process.cwd(), 'desktop')
  const source = readFileSync(path.join(desktopDir, 'electron/main.ts'), 'utf8')
  const start = source.lastIndexOf("app.on('before-quit',")
  expect(start).toBeGreaterThan(0)
  const app = new EventEmitter() as EventEmitter & { quit: () => void }
  const calls: string[] = []
  const savedWindowStates: Array<{ mode: string; profileId?: string }> = []
  const error = new Error('Object has been destroyed')
  const cleanup = (name: string) => () => {
    calls.push(name)
    if (failingStep === name) throw error
  }
  let finishServer!: () => void
  const serverDone = new Promise<void>((resolve, reject) => {
    finishServer = () => rejectServer ? reject(error) : resolve()
  })
  const exit = vi.fn()
  const requestQuit = () => {
    const event = { preventDefault: vi.fn() }
    app.emit('before-quit', event)
    if (!event.preventDefault.mock.calls.length) exit()
    return event
  }
  app.quit = vi.fn(requestQuit)
  const liveWindow = { isDestroyed: () => false }
  const destroyedWindow = { isDestroyed: () => true }
  const workspaceWindows = new Map<string, { isDestroyed(): boolean }>([
    ['local', liveWindow],
    ['remote:srv-a', destroyedWindow],
  ])
  const context = {
    app, isQuitting: false, quitCleanupStarted: false, quitCleanupFinished: false,
    dataMigration,
    preventSleepService: { dispose: cleanup('preventSleep') },
    idlePowerService: { dispose: cleanup('idlePower') },
    // Quitting persists each live workspace window under its own locator and
    // skips a window that is already destroyed.
    workspaceWindows,
    saveWorkspaceWindowState: (_app: unknown, _window: unknown, locator: { mode: string; profileId?: string }) => {
      calls.push('window')
      savedWindowStates.push(locator)
      if (failingStep === 'window') throw error
    },
    parseWorkspaceWindowLocatorKey: (key: string) => key === 'local'
      ? { mode: 'local' }
      : { mode: 'remote', profileId: key.slice('remote:'.length) },
    trayController: { dispose: cleanup('tray') },
    usageMenuBarTrayController: { dispose: cleanup('usageMenuBarTray') },
    terminalService: { killAll: cleanup('terminal') },
    previewService: { close: cleanup('preview') },
    workspaceBrowserService: { closeAll: cleanup('workspaceBrowser') },
    petWindowController: { dispose: cleanup('pet') },
    usageWidgetWindowController: { dispose: cleanup('usageWidget') },
    themeDiyWindow: { isDestroyed: () => false, destroy: cleanup('themeDiy') },
    p2pTerminator: { dispose: () => { cleanup('p2p')(); return p2pClosed } },
    publicAccessManager: {
      dispose: () => {
        cleanup('publicAccess')()
        return rejectPublicAccess ? Promise.reject(error) : Promise.resolve()
      },
    },
    getServerRuntime: () => {
      cleanup('server')()
      return { stopAllAndWait: () => serverDone }
    },
    console: { error: vi.fn() },
  }
  runInNewContext(source.slice(start), context)
  expect(app.listenerCount('before-quit')).toBe(1)
  return { context, requestQuit, app, exit, calls, savedWindowStates, finishServer, error }
}

const settle = () => new Promise<void>(resolve => setImmediate(resolve))

describe('Electron quit lifecycle', () => {
  it('keeps the host alive until a pending migration cancels and resumes safely', async () => {
    let finish!: () => void
    const wait = new Promise<void>(resolve => { finish = resolve })
    const migration = { running: true, cancelActive: vi.fn(), wait: () => wait }
    const fixture = quitFixture(undefined, false, false, migration)
    expect(fixture.requestQuit().preventDefault).toHaveBeenCalledOnce()
    expect(migration.cancelActive).toHaveBeenCalledOnce()
    expect(fixture.calls).toEqual([])
    expect(fixture.exit).not.toHaveBeenCalled()
    migration.running = false
    finish()
    await settle()
    expect(fixture.calls).toContain('server')
    fixture.finishServer()
    await settle()
    expect(fixture.exit).toHaveBeenCalledOnce()
  })

  it('waits for server cleanup, coalesces repeated quits, then allows the final quit', async () => {
    const fixture = quitFixture()
    expect(fixture.requestQuit().preventDefault).toHaveBeenCalledOnce()
    expect(fixture.context.isQuitting).toBe(true)
    expect(fixture.requestQuit().preventDefault).toHaveBeenCalledOnce()
    expect(fixture.exit).not.toHaveBeenCalled()
    await settle()
    expect(fixture.calls).toEqual(['preventSleep', 'idlePower', 'window', 'tray', 'usageMenuBarTray', 'terminal', 'preview', 'workspaceBrowser', 'pet', 'usageWidget', 'themeDiy', 'p2p', 'publicAccess', 'server'])
    expect(fixture.context.console.error).not.toHaveBeenCalled()

    fixture.finishServer()
    await settle()
    expect(fixture.app.quit).toHaveBeenCalledOnce()
    expect(fixture.exit).toHaveBeenCalledOnce()
  })

  it.each(['idlePower', 'window', 'tray', 'terminal', 'preview', 'workspaceBrowser', 'pet', 'usageWidget', 'themeDiy', 'p2p', 'publicAccess'])(
    'still stops the server and quits when %s cleanup throws', async step => {
      const fixture = quitFixture(step)
      expect(() => fixture.requestQuit()).not.toThrow()
      fixture.requestQuit()
      await settle()
      expect(fixture.calls).toEqual(['preventSleep', 'idlePower', 'window', 'tray', 'usageMenuBarTray', 'terminal', 'preview', 'workspaceBrowser', 'pet', 'usageWidget', 'themeDiy', 'p2p', 'publicAccess', 'server'])
      expect(fixture.exit).not.toHaveBeenCalled()

      fixture.finishServer()
      await settle()
      expect(fixture.context.console.error).toHaveBeenCalled()
      expect(fixture.app.quit).toHaveBeenCalledOnce()
      expect(fixture.exit).toHaveBeenCalledOnce()
    },
  )

  it('lets phones see their direct connections close before the server stops, without holding up the tunnel', async () => {
    let closeDirect!: () => void
    const directClosed = new Promise<void>(resolve => { closeDirect = resolve })
    const fixture = quitFixture(undefined, false, false, null, directClosed)
    fixture.requestQuit()
    await settle()
    expect(fixture.calls).toEqual(['preventSleep', 'idlePower', 'window', 'tray', 'usageMenuBarTray', 'terminal', 'preview', 'workspaceBrowser', 'pet', 'usageWidget', 'themeDiy', 'p2p', 'publicAccess'])
    closeDirect()
    await settle()
    expect(fixture.calls.at(-1)).toBe('server')
    fixture.finishServer()
    await settle()
    expect(fixture.exit).toHaveBeenCalledOnce()
  })

  it('still waits for the server if public access cleanup rejects asynchronously', async () => {
    const fixture = quitFixture(undefined, false, true)
    fixture.requestQuit()
    await settle()
    expect(fixture.calls).toContain('server')
    expect(fixture.exit).not.toHaveBeenCalled()
    expect(fixture.context.console.error).toHaveBeenCalledWith('[desktop] public access cleanup failed during quit')
    fixture.finishServer()
    await settle()
    expect(fixture.exit).toHaveBeenCalledOnce()
  })

  it('quits if obtaining the server runtime throws synchronously', async () => {
    const fixture = quitFixture('server')
    expect(() => fixture.requestQuit()).not.toThrow()
    await settle()
    expect(fixture.exit).toHaveBeenCalledOnce()
  })

  it('quits if graceful server shutdown rejects', async () => {
    const fixture = quitFixture(undefined, true)
    fixture.requestQuit()
    await settle()
    fixture.finishServer()
    await settle()
    expect(fixture.context.console.error).toHaveBeenCalled()
    expect(fixture.app.quit).toHaveBeenCalledOnce()
    expect(fixture.exit).toHaveBeenCalledOnce()
  })

  it('persists each live workspace window under its own locator and skips a destroyed one', async () => {
    // Ticket 05 replaced the single revealed-main-window save with per-window
    // persistence. The window is created with its restored bounds, so saving it
    // even before a hidden login launch is revealed cannot overwrite that state.
    const fixture = quitFixture()
    fixture.requestQuit()
    await settle()
    expect(fixture.calls.filter(step => step === 'window')).toHaveLength(1)
    expect(fixture.savedWindowStates).toEqual([{ mode: 'local' }])
    fixture.finishServer()
    await settle()
    expect(fixture.exit).toHaveBeenCalledOnce()
  })
})
