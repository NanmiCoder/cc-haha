import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import {
  clampWindowStateToVisibleWorkArea,
  captureWindowState,
  computeMacosTrafficLightPosition,
  hideWindowSafely,
  hasMeaningfulIntersection,
  installFullScreenKey,
  installMacosWindowButtonsSync,
  installWindowLifecycle,
  installWorkspaceWindowLifecycle,
  isPersistableWindowState,
  isWindowStateVisibleOnAnyDisplay,
  readWindowState,
  readWorkspaceWindowState,
  refreshWindowsDragHitTest,
  restoreWindowMaximized,
  showMainWindow,
  syncMacosWindowButtons,
  toggleWindowFullScreen,
  windowChromeOptionsForPlatform,
  windowOptionsFromState,
  windowStatePath,
  workspaceWindowStateKey,
  workspaceWindowStatePath,
  writeWindowState,
  writeWorkspaceWindowState,
} from './windows'

const fakeApp = (home: string, userData = path.join(home, 'user-data')) => ({
  getPath: vi.fn((name: string) => name === 'home' ? home : userData),
})

describe('Electron window service', () => {
  it('stores system-mode window state under ~/.claude', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-state-system-'))
    try {
      const app = fakeApp(tmp)
      expect(windowStatePath(app as never, {})).toBe(path.join(tmp, '.claude', 'window-state.json'))
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('persists window state in CLAUDE_CONFIG_DIR when portable config is active', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-state-'))
    try {
      const app = fakeApp(path.join(tmp, 'user-data'))
      const state = { x: 10, y: 20, width: 1280, height: 820, maximized: false }

      writeWindowState(app as never, state, { CLAUDE_CONFIG_DIR: tmp })

      const statePath = windowStatePath(app as never, { CLAUDE_CONFIG_DIR: tmp })
      expect(JSON.parse(readFileSync(statePath, 'utf-8'))).toEqual(state)
      expect(app.getPath).not.toHaveBeenCalled()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('does not crash when window state cannot be written', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-state-unwritable-'))
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const app = fakeApp(path.join(tmp, 'user-data'))
      const state = { x: 10, y: 20, width: 1280, height: 820, maximized: false }
      mkdirSync(path.join(tmp, 'window-state.json'))

      expect(() => writeWindowState(app as never, state, { CLAUDE_CONFIG_DIR: tmp })).not.toThrow()
      expect(consoleError).toHaveBeenCalledWith(
        expect.stringContaining('[desktop] failed to write Electron window state'),
        expect.any(Error),
      )
    } finally {
      consoleError.mockRestore()
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('rejects undersized or off-screen state before restore', () => {
    expect(isPersistableWindowState({ x: 0, y: 0, width: 100, height: 100, maximized: false })).toBe(false)
    expect(hasMeaningfulIntersection(
      { x: 5000, y: 5000, width: 1280, height: 820 },
      { x: 0, y: 0, width: 1440, height: 900 },
    )).toBe(false)
    expect(isWindowStateVisibleOnAnyDisplay(
      { x: 100, y: 100, width: 1280, height: 820, maximized: false },
      [{ bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 860 } }],
    )).toBe(true)
  })

  it('reads only valid visible window state', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-state-read-'))
    try {
      const app = fakeApp(tmp)
      const state = { x: 50, y: 60, width: 1280, height: 820, maximized: true }
      writeWindowState(app as never, state, {})

      expect(readWindowState(
        app as never,
        [{ bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 860 } }],
        {},
        'linux',
      )).toEqual(state)
      expect(readWindowState(
        app as never,
        [{ bounds: { x: 3000, y: 3000, width: 1440, height: 900 }, workArea: { x: 3000, y: 3000, width: 1440, height: 860 } }],
        {},
        'linux',
      )).toBeNull()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('reads the old Electron userData window state as a forward-migration fallback', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-state-legacy-'))
    try {
      const userData = path.join(tmp, 'user-data')
      const app = fakeApp(tmp, userData)
      const state = { x: 50, y: 60, width: 1280, height: 820, maximized: true }
      mkdirSync(userData, { recursive: true })
      writeFileSync(path.join(userData, 'window-state.json'), JSON.stringify(state))

      expect(readWindowState(
        app as never,
        [{ bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 860 } }],
        {},
        'win32',
      )).toEqual(state)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('clamps restored macOS windows below the menu bar work area', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-state-clamp-'))
    try {
      const app = fakeApp(tmp)
      const state = { x: 620, y: 0, width: 1280, height: 820, maximized: false }
      const display = {
        bounds: { x: 0, y: 0, width: 2560, height: 1440 },
        workArea: { x: 0, y: 40, width: 2560, height: 1320 },
      }
      writeWindowState(app as never, state, {})

      expect(clampWindowStateToVisibleWorkArea(state, [display])).toEqual({
        ...state,
        y: 40,
      })
      expect(readWindowState(app as never, [display], {}, 'darwin')).toEqual({
        ...state,
        y: 40,
      })
      expect(readWindowState(app as never, [display], {}, 'linux')).toEqual(state)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('does not capture minimized windows', () => {
    const window = {
      isDestroyed: () => false,
      isMinimized: () => true,
      isMaximized: () => false,
      getBounds: () => ({ x: 0, y: 0, width: 1280, height: 820 }),
    }

    expect(captureWindowState(window as never)).toBeNull()
  })

  it('does not capture fullscreen bounds as the normal window frame', () => {
    // Entering a macOS fullscreen Space fires one resize whose bounds are the
    // screen and isFullScreen() is already true; leaving it fires one resize
    // back at the normal frame with isFullScreen() false.
    let fullScreen = true
    let bounds = { x: 0, y: 33, width: 1728, height: 1084 }
    const window = {
      isDestroyed: () => false,
      isMinimized: () => false,
      isFullScreen: () => fullScreen,
      isMaximized: () => false,
      getBounds: () => bounds,
    }

    expect(captureWindowState(window as never)).toBeNull()

    fullScreen = false
    bounds = { x: 200, y: 200, width: 1280, height: 820 }
    expect(captureWindowState(window as never)).toEqual({ ...bounds, maximized: false })
  })

  it('keeps the saved normal frame when the app quits while fullscreen', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-fullscreen-quit-'))
    try {
      const app = fakeApp(tmp)
      const normal = { x: 200, y: 200, width: 1280, height: 820, maximized: false }
      writeWindowState(app as never, normal, {})
      const handlers = new Map<string, (...args: never[]) => void>()
      const window = {
        on: vi.fn((event: string, handler: (...args: never[]) => void) => {
          handlers.set(event, handler)
        }),
        hide: vi.fn(),
        isDestroyed: () => false,
        isMinimized: () => false,
        isFullScreen: () => true,
        isMaximized: () => false,
        getBounds: () => ({ x: 0, y: 33, width: 1728, height: 1084 }),
      }

      installWindowLifecycle({
        app: app as never,
        window: window as never,
        shouldQuit: () => true,
      })
      handlers.get('resize')?.()
      handlers.get('close')?.({ preventDefault: vi.fn() } as never)

      expect(JSON.parse(readFileSync(windowStatePath(app as never, {}), 'utf-8'))).toEqual(normal)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('does not capture destroyed windows', () => {
    const destroyedAccess = () => {
      throw new TypeError('Object has been destroyed')
    }
    const window = {
      isDestroyed: () => true,
      isMinimized: destroyedAccess,
      isMaximized: destroyedAccess,
      getBounds: destroyedAccess,
    }

    expect(captureWindowState(window as never)).toBeNull()
  })

  it('restores persisted bounds and maximized state when reopening the window', () => {
    const state = { x: 12, y: 34, width: 1400, height: 900, maximized: true }
    const maximize = vi.fn()

    expect(windowOptionsFromState(state)).toEqual({
      x: 12,
      y: 34,
      width: 1400,
      height: 900,
    })

    restoreWindowMaximized({ maximize } as never, state)
    expect(maximize).toHaveBeenCalledTimes(1)
  })

  it('uses frameless custom chrome only on Windows', () => {
    expect(windowChromeOptionsForPlatform('win32')).toEqual({
      frame: false,
      autoHideMenuBar: true,
      fullscreenable: true,
    })
    // The green button must enter a native fullscreen Space; with
    // fullscreenable off, macOS demotes it to a zoom that only fills the desktop.
    expect(windowChromeOptionsForPlatform('darwin')).toEqual({
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 16, y: 19 },
      fullscreenable: true,
    })
    expect(windowChromeOptionsForPlatform('linux')).toEqual({
      titleBarStyle: 'default',
      fullscreenable: true,
    })
  })

  describe('macOS optical traffic-light centering', () => {
    it.each([
      [1.0, { x: 16, y: 19 }],
      [1.25, { x: 16, y: 26 }],
      [0.8, { x: 16, y: 14 }],
      [1.5, { x: 16, y: 32 }],
      [Number.NaN, { x: 16, y: 19 }],
      [0, { x: 16, y: 19 }],
    ])('computes optical traffic-light position for zoom %s', (zoomFactor, expected) => {
      expect(computeMacosTrafficLightPosition(zoomFactor)).toEqual(expected)
    })

    it.each([
      [1.0, { x: 16, y: 19 }],
      [1.25, { x: 16, y: 26 }],
      [0.8, { x: 16, y: 14 }],
    ])('syncMacosWindowButtons centers buttons from webContents zoom %s on darwin', (zoomFactor, expected) => {
      const setWindowButtonPosition = vi.fn()
      const window = {
        isDestroyed: () => false,
        isFullScreen: () => false,
        setWindowButtonPosition,
        webContents: {
          isDestroyed: () => false,
          getZoomFactor: () => zoomFactor,
        },
      }

      syncMacosWindowButtons(window as never, 'darwin')
      expect(setWindowButtonPosition).toHaveBeenCalledWith(expected)
    })

    it('uses an explicit zoomFactor override when provided', () => {
      const setWindowButtonPosition = vi.fn()
      const window = {
        isDestroyed: () => false,
        isFullScreen: () => false,
        setWindowButtonPosition,
        webContents: {
          isDestroyed: () => false,
          getZoomFactor: () => 1.0,
        },
      }

      syncMacosWindowButtons(window as never, 'darwin', 1.25)
      expect(setWindowButtonPosition).toHaveBeenCalledWith({ x: 16, y: 26 })
    })

    it('is a no-op outside darwin', () => {
      for (const platform of ['win32', 'linux'] as const) {
        const setWindowButtonPosition = vi.fn()
        const window = {
          isDestroyed: () => false,
          isFullScreen: () => false,
          setWindowButtonPosition,
          webContents: {
            isDestroyed: () => false,
            getZoomFactor: () => 1.25,
          },
        }

        syncMacosWindowButtons(window as never, platform)
        expect(setWindowButtonPosition).not.toHaveBeenCalled()
      }
    })

    it('guards against destroyed, fullscreen, or non-supporting windows', () => {
      const destroyedWindow = {
        isDestroyed: () => true,
        isFullScreen: vi.fn(),
        setWindowButtonPosition: vi.fn(),
        webContents: { getZoomFactor: vi.fn(() => 1.25) },
      }
      syncMacosWindowButtons(destroyedWindow as never, 'darwin')
      expect(destroyedWindow.setWindowButtonPosition).not.toHaveBeenCalled()

      const fullscreenWindow = {
        isDestroyed: () => false,
        isFullScreen: () => true,
        setWindowButtonPosition: vi.fn(),
        webContents: { getZoomFactor: vi.fn(() => 1.25) },
      }
      syncMacosWindowButtons(fullscreenWindow as never, 'darwin')
      expect(fullscreenWindow.setWindowButtonPosition).not.toHaveBeenCalled()

      const unsupportedWindow = {
        isDestroyed: () => false,
        isFullScreen: () => false,
        webContents: { getZoomFactor: vi.fn(() => 1.25) },
      }
      expect(() => syncMacosWindowButtons(unsupportedWindow as never, 'darwin')).not.toThrow()
    })

    it('syncs on creation and re-syncs on leave-full-screen, did-finish-load, and zoom-changed on darwin', () => {
      let zoomFactor = 1.0
      const windowHandlers = new Map<string, () => void>()
      const webContentsHandlers = new Map<string, () => void>()
      const setWindowButtonPosition = vi.fn()
      const window = {
        isDestroyed: () => false,
        isFullScreen: () => false,
        setWindowButtonPosition,
        on: vi.fn((event: string, handler: () => void) => {
          windowHandlers.set(event, handler)
        }),
        webContents: {
          isDestroyed: () => false,
          getZoomFactor: () => zoomFactor,
          on: vi.fn((event: string, handler: () => void) => {
            webContentsHandlers.set(event, handler)
          }),
        },
      }

      installMacosWindowButtonsSync(window as never, 'darwin')
      expect(setWindowButtonPosition).toHaveBeenLastCalledWith({ x: 16, y: 19 })

      zoomFactor = 1.25
      webContentsHandlers.get('zoom-changed')?.()
      expect(setWindowButtonPosition).toHaveBeenLastCalledWith({ x: 16, y: 26 })

      zoomFactor = 0.8
      webContentsHandlers.get('did-finish-load')?.()
      expect(setWindowButtonPosition).toHaveBeenLastCalledWith({ x: 16, y: 14 })

      zoomFactor = 1.5
      windowHandlers.get('leave-full-screen')?.()
      expect(setWindowButtonPosition).toHaveBeenLastCalledWith({ x: 16, y: 32 })
    })

    it('does not attach traffic-light sync listeners outside darwin', () => {
      for (const platform of ['win32', 'linux'] as const) {
        const window = {
          isDestroyed: () => false,
          isFullScreen: () => false,
          setWindowButtonPosition: vi.fn(),
          on: vi.fn(),
          webContents: {
            isDestroyed: () => false,
            getZoomFactor: () => 1.0,
            on: vi.fn(),
          },
        }

        installMacosWindowButtonsSync(window as never, platform)
        expect(window.setWindowButtonPosition).not.toHaveBeenCalled()
        expect(window.on).not.toHaveBeenCalled()
        expect(window.webContents.on).not.toHaveBeenCalled()
      }
    })

    it('wires traffic-light sync into workspace window creation and zoom IPC in main.ts', () => {
      const desktopRoot = existsSync(path.resolve(process.cwd(), 'electron', 'main.ts'))
        ? process.cwd()
        : path.resolve(process.cwd(), 'desktop')
      const mainSource = readFileSync(path.join(desktopRoot, 'electron', 'main.ts'), 'utf-8')
      const zoomHandler = mainSource.slice(
        mainSource.indexOf('ELECTRON_IPC_CHANNELS.zoomSet'),
        mainSource.indexOf('ELECTRON_IPC_CHANNELS.appearanceSetApplied'),
      )
      expect(zoomHandler).toContain('syncMacosWindowButtons(')
      // Every workspace window kind comes from the same factory, so the sync
      // has to be installed there rather than against one privileged window.
      expect(mainSource).toContain('installMacosWindowButtonsSync(window, process.platform)')
    })
  })

  it('refreshes Windows drag hit testing after the first frameless show', () => {
    vi.useFakeTimers()
    try {
      const bounds = { x: 20, y: 30, width: 1280, height: 820 }
      const window = {
        isDestroyed: () => false,
        isMinimized: () => false,
        isMaximized: () => false,
        isFullScreen: () => false,
        getBounds: vi.fn(() => bounds),
        setBounds: vi.fn(),
      }

      const cancel = refreshWindowsDragHitTest(window as never, 'win32', 100)

      expect(cancel).toEqual(expect.any(Function))
      expect(window.setBounds).not.toHaveBeenCalled()

      vi.advanceTimersByTime(100)

      expect(window.getBounds).toHaveBeenCalledTimes(1)
      expect(window.setBounds).toHaveBeenNthCalledWith(1, { ...bounds, height: bounds.height + 1 })
      expect(window.setBounds).toHaveBeenNthCalledWith(2, bounds)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not refresh drag hit testing outside Windows', () => {
    vi.useFakeTimers()
    try {
      const window = {
        setBounds: vi.fn(),
      }

      expect(refreshWindowsDragHitTest(window as never, 'darwin', 100)).toBeUndefined()
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips the Windows drag hit-test refresh after the window is destroyed', () => {
    vi.useFakeTimers()
    try {
      const window = {
        isDestroyed: () => true,
        isMinimized: () => false,
        isMaximized: () => false,
        isFullScreen: () => false,
        getBounds: vi.fn(() => ({ x: 20, y: 30, width: 1280, height: 820 })),
        setBounds: vi.fn(),
      }

      refreshWindowsDragHitTest(window as never, 'win32', 100)
      vi.advanceTimersByTime(100)

      expect(window.getBounds).not.toHaveBeenCalled()
      expect(window.setBounds).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips the Windows drag hit-test refresh while the window is still hidden', () => {
    vi.useFakeTimers()
    try {
      const window = {
        isDestroyed: () => false,
        isVisible: () => false,
        isMinimized: () => false,
        isMaximized: () => false,
        isFullScreen: () => false,
        getBounds: vi.fn(() => ({ x: 20, y: 30, width: 1280, height: 820 })),
        setBounds: vi.fn(),
      }

      refreshWindowsDragHitTest(window as never, 'win32', 100)
      vi.advanceTimersByTime(100)

      expect(window.getBounds).not.toHaveBeenCalled()
      expect(window.setBounds).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows, restores, and focuses the hidden main window when a tray or notification action reopens it', () => {
    const window = {
      isVisible: () => false,
      isMinimized: () => true,
      show: vi.fn(),
      restore: vi.fn(),
      focus: vi.fn(),
    }
    const app = {
      show: vi.fn(),
    }

    showMainWindow(window as never, app)

    expect(app.show).toHaveBeenCalledTimes(1)
    expect(window.show).toHaveBeenCalledTimes(1)
    expect(window.restore).toHaveBeenCalledTimes(1)
    expect(window.focus).toHaveBeenCalledTimes(1)
  })

  it('hides instead of closing until the app is explicitly quitting', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-close-'))
    try {
      const handlers = new Map<string, (...args: never[]) => void>()
      const preventDefault = vi.fn()
      const window = {
        on: vi.fn((event: string, handler: (...args: never[]) => void) => {
          handlers.set(event, handler)
        }),
        hide: vi.fn(),
        isFullScreen: () => false,
        isDestroyed: () => false,
        isMinimized: () => false,
        isMaximized: () => false,
        getBounds: () => ({ x: 0, y: 0, width: 1280, height: 820 }),
      }

      installWindowLifecycle({
        app: fakeApp(tmp) as never,
        window: window as never,
        shouldQuit: () => false,
      })

      handlers.get('close')?.({ preventDefault } as never)
      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(window.hide).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('exits fullscreen before hiding on close to avoid a black macOS fullscreen Space', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-fullscreen-close-'))
    try {
      const handlers = new Map<string, (...args: never[]) => void>()
      const onceHandlers = new Map<string, (...args: never[]) => void>()
      const preventDefault = vi.fn()
      const window = {
        on: vi.fn((event: string, handler: (...args: never[]) => void) => {
          handlers.set(event, handler)
        }),
        once: vi.fn((event: string, handler: (...args: never[]) => void) => {
          onceHandlers.set(event, handler)
        }),
        hide: vi.fn(),
        setFullScreen: vi.fn(),
        isDestroyed: () => false,
        isFullScreen: () => true,
        isMinimized: () => false,
        isMaximized: () => false,
        getBounds: () => ({ x: 0, y: 0, width: 1280, height: 820 }),
      }

      installWindowLifecycle({
        app: fakeApp(tmp) as never,
        window: window as never,
        shouldQuit: () => false,
      })

      handlers.get('close')?.({ preventDefault } as never)
      expect(preventDefault).toHaveBeenCalledTimes(1)
      expect(window.setFullScreen).toHaveBeenCalledWith(false)
      expect(window.hide).not.toHaveBeenCalled()

      onceHandlers.get('leave-full-screen')?.()
      expect(window.hide).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('runs follow-up hide actions only after fullscreen has been left', () => {
    const onceHandlers = new Map<string, (...args: never[]) => void>()
    const afterHide = vi.fn()
    const window = {
      once: vi.fn((event: string, handler: (...args: never[]) => void) => {
        onceHandlers.set(event, handler)
      }),
      hide: vi.fn(),
      setFullScreen: vi.fn(),
      isDestroyed: () => false,
      isFullScreen: () => true,
    }

    hideWindowSafely(window as never, afterHide)

    expect(window.setFullScreen).toHaveBeenCalledWith(false)
    expect(window.hide).not.toHaveBeenCalled()
    expect(afterHide).not.toHaveBeenCalled()

    onceHandlers.get('leave-full-screen')?.()
    expect(window.hide).toHaveBeenCalledTimes(1)
    expect(afterHide).toHaveBeenCalledTimes(1)
  })

  it('toggles native fullscreen in and out rather than the Space-less simple fullscreen', () => {
    let fullScreen = false
    const window = {
      isSimpleFullScreen: vi.fn(),
      setSimpleFullScreen: vi.fn(),
      isFullScreen: () => fullScreen,
      setFullScreen: vi.fn((next: boolean) => {
        fullScreen = next
      }),
    }

    toggleWindowFullScreen(window as never)
    toggleWindowFullScreen(window as never)

    expect(window.setFullScreen.mock.calls).toEqual([[true], [false]])
    expect(window.setSimpleFullScreen).not.toHaveBeenCalled()
  })

  describe('F11 on Windows', () => {
    const keyDown = (overrides: Record<string, unknown> = {}) => ({
      type: 'keyDown',
      key: 'F11',
      isAutoRepeat: false,
      alt: false,
      control: false,
      meta: false,
      shift: false,
      ...overrides,
    })

    const installOn = (platform: NodeJS.Platform) => {
      let fullScreen = false
      const handlers = new Map<string, (event: { preventDefault(): void }, input: unknown) => void>()
      const window = {
        webContents: {
          on: vi.fn((name: string, handler: (event: { preventDefault(): void }, input: unknown) => void) => {
            handlers.set(name, handler)
          }),
        },
        isFullScreen: () => fullScreen,
        setFullScreen: vi.fn((next: boolean) => {
          fullScreen = next
        }),
      }
      installFullScreenKey(window as never, platform)
      const press = (input: unknown) => {
        const event = { preventDefault: vi.fn() }
        handlers.get('before-input-event')?.(event, input)
        return event
      }
      return { window, handlers, press }
    }

    it('enters and leaves fullscreen and keeps the key from the page', () => {
      const { window, press } = installOn('win32')

      expect(press(keyDown()).preventDefault).toHaveBeenCalledTimes(1)
      expect(press(keyDown()).preventDefault).toHaveBeenCalledTimes(1)

      expect(window.setFullScreen.mock.calls).toEqual([[true], [false]])
    })

    it('ignores key-up, auto-repeat, modified F11 and other keys', () => {
      const { window, press } = installOn('win32')

      for (const input of [
        keyDown({ type: 'keyUp' }),
        keyDown({ isAutoRepeat: true }),
        keyDown({ shift: true }),
        keyDown({ control: true }),
        keyDown({ alt: true }),
        keyDown({ meta: true }),
        keyDown({ key: 'F12' }),
      ]) {
        expect(press(input).preventDefault).not.toHaveBeenCalled()
      }
      expect(window.setFullScreen).not.toHaveBeenCalled()
    })

    it('leaves F11 to the View menu accelerator on macOS and Linux', () => {
      for (const platform of ['darwin', 'linux'] as const) {
        const { window, handlers } = installOn(platform)
        expect(handlers.size).toBe(0)
        expect(window.webContents.on).not.toHaveBeenCalled()
      }
    })
  })

  it('allows the window to close normally once the app is explicitly quitting', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-quit-'))
    try {
      const handlers = new Map<string, (...args: never[]) => void>()
      const preventDefault = vi.fn()
      const window = {
        on: vi.fn((event: string, handler: (...args: never[]) => void) => {
          handlers.set(event, handler)
        }),
        hide: vi.fn(),
        isDestroyed: () => false,
        isMinimized: () => false,
        isFullScreen: () => false,
        isMaximized: () => false,
        getBounds: () => ({ x: 0, y: 0, width: 1280, height: 820 }),
      }

      installWindowLifecycle({
        app: fakeApp(tmp) as never,
        window: window as never,
        shouldQuit: () => true,
      })

      handlers.get('close')?.({ preventDefault } as never)
      expect(preventDefault).not.toHaveBeenCalled()
      expect(window.hide).not.toHaveBeenCalled()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('ignores late move and resize events after the window is destroyed during quit-and-install', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-window-destroyed-events-'))
    try {
      const handlers = new Map<string, (...args: never[]) => void>()
      let destroyed = false
      const destroyedAccess = () => {
        if (destroyed) throw new TypeError('Object has been destroyed')
        return false
      }
      const app = fakeApp(tmp)
      const window = {
        on: vi.fn((event: string, handler: (...args: never[]) => void) => {
          handlers.set(event, handler)
        }),
        hide: vi.fn(),
        isDestroyed: () => destroyed,
        isMinimized: destroyedAccess,
        isMaximized: destroyedAccess,
        getBounds: () => {
          if (destroyed) throw new TypeError('Object has been destroyed')
          return { x: 0, y: 0, width: 1280, height: 820 }
        },
      }

      installWindowLifecycle({
        app: app as never,
        window: window as never,
        shouldQuit: () => true,
      })

      destroyed = true

      expect(() => handlers.get('move')?.()).not.toThrow()
      expect(() => handlers.get('resize')?.()).not.toThrow()
      expect(() => handlers.get('close')?.({ preventDefault: vi.fn() } as never)).not.toThrow()
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
  describe('workspace window state per kind', () => {
    const display = {
      bounds: { x: 0, y: 0, width: 1440, height: 900 },
      workArea: { x: 0, y: 0, width: 1440, height: 860 },
    }

    it('keys each window kind separately', () => {
      expect(workspaceWindowStateKey({ mode: 'local' })).toBe('local')
      expect(workspaceWindowStateKey({ mode: 'remote', profileId: 'srv-a' })).toBe('remote:srv-a')
      expect(workspaceWindowStateKey({ mode: 'remote', profileId: 'srv-b' })).toBe('remote:srv-b')
    })

    it('persists local and remote frames without either overwriting the other', () => {
      const tmp = mkdtempSync(path.join(tmpdir(), 'electron-workspace-window-state-'))
      try {
        const app = fakeApp(path.join(tmp, 'user-data'))
        const env = { CLAUDE_CONFIG_DIR: tmp }
        const local = { x: 10, y: 20, width: 1280, height: 820, maximized: false }
        const remote = { x: 300, y: 40, width: 1400, height: 900, maximized: true }

        writeWorkspaceWindowState(app as never, { mode: 'local' }, local, env)
        writeWorkspaceWindowState(app as never, { mode: 'remote', profileId: 'srv-a' }, remote, env)

        expect(readWorkspaceWindowState(app as never, { mode: 'local' }, [display], env, 'linux')).toEqual(local)
        expect(readWorkspaceWindowState(
          app as never,
          { mode: 'remote', profileId: 'srv-a' },
          [display],
          env,
          'linux',
        )).toEqual(remote)
        // A profile with no window yet has no frame of its own to restore.
        expect(readWorkspaceWindowState(
          app as never,
          { mode: 'remote', profileId: 'srv-b' },
          [display],
          env,
          'linux',
        )).toBeNull()

        // Writing one kind must leave every other kind untouched.
        const moved = { x: 60, y: 80, width: 1000, height: 700, maximized: false }
        writeWorkspaceWindowState(app as never, { mode: 'local' }, moved, env)
        expect(readWorkspaceWindowState(app as never, { mode: 'local' }, [display], env, 'linux')).toEqual(moved)
        expect(readWorkspaceWindowState(
          app as never,
          { mode: 'remote', profileId: 'srv-a' },
          [display],
          env,
          'linux',
        )).toEqual(remote)
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
    })

    it('keeps workspace frames out of the single-window state file', () => {
      const tmp = mkdtempSync(path.join(tmpdir(), 'electron-workspace-window-state-file-'))
      try {
        const app = fakeApp(path.join(tmp, 'user-data'))
        const env = { CLAUDE_CONFIG_DIR: tmp }

        expect(workspaceWindowStatePath(app as never, env)).not.toBe(windowStatePath(app as never, env))
        writeWorkspaceWindowState(
          app as never,
          { mode: 'local' },
          { x: 1, y: 2, width: 1280, height: 820, maximized: false },
          env,
        )
        expect(existsSync(windowStatePath(app as never, env))).toBe(false)
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
    })

    it('ignores a corrupt workspace state document and still accepts a later write', () => {
      const tmp = mkdtempSync(path.join(tmpdir(), 'electron-workspace-window-state-corrupt-'))
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const app = fakeApp(path.join(tmp, 'user-data'))
        const env = { CLAUDE_CONFIG_DIR: tmp }
        mkdirSync(path.dirname(workspaceWindowStatePath(app as never, env)), { recursive: true })
        writeFileSync(workspaceWindowStatePath(app as never, env), '{ not json')

        expect(readWorkspaceWindowState(app as never, { mode: 'local' }, [display], env, 'linux')).toBeNull()

        const local = { x: 5, y: 6, width: 1280, height: 820, maximized: false }
        writeWorkspaceWindowState(app as never, { mode: 'local' }, local, env)
        expect(readWorkspaceWindowState(app as never, { mode: 'local' }, [display], env, 'linux')).toEqual(local)
      } finally {
        consoleError.mockRestore()
        rmSync(tmp, { recursive: true, force: true })
      }
    })

    it('hides a workspace window on close instead of letting it quit the app', () => {
      const tmp = mkdtempSync(path.join(tmpdir(), 'electron-workspace-window-close-'))
      try {
        const app = fakeApp(path.join(tmp, 'user-data'))
        const env = { CLAUDE_CONFIG_DIR: tmp }
        const handlers = new Map<string, (...args: never[]) => void>()
        const hide = vi.fn()
        const onCloseRequest = vi.fn()
        const window = {
          on: vi.fn((event: string, handler: (...args: never[]) => void) => {
            handlers.set(event, handler)
          }),
          hide,
          isDestroyed: () => false,
          isMinimized: () => false,
          isFullScreen: () => false,
          isMaximized: () => false,
          getBounds: () => ({ x: 12, y: 34, width: 1280, height: 820 }),
        }

        installWorkspaceWindowLifecycle({
          app: app as never,
          window: window as never,
          kind: { mode: 'remote', profileId: 'srv-a' },
          shouldQuit: () => false,
          onCloseRequest,
          env,
        })

        const preventDefault = vi.fn()
        handlers.get('close')?.({ preventDefault } as never)

        expect(preventDefault).toHaveBeenCalledTimes(1)
        expect(onCloseRequest).toHaveBeenCalledTimes(1)
        expect(hide).toHaveBeenCalledTimes(1)
        expect(readWorkspaceWindowState(
          app as never,
          { mode: 'remote', profileId: 'srv-a' },
          [display],
          env,
          'linux',
        )).toEqual({ x: 12, y: 34, width: 1280, height: 820, maximized: false })
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
    })

    it('lets the window close for real while the app is quitting', () => {
      const tmp = mkdtempSync(path.join(tmpdir(), 'electron-workspace-window-quit-'))
      try {
        const app = fakeApp(path.join(tmp, 'user-data'))
        const handlers = new Map<string, (...args: never[]) => void>()
        const hide = vi.fn()
        const onCloseRequest = vi.fn()
        const window = {
          on: vi.fn((event: string, handler: (...args: never[]) => void) => {
            handlers.set(event, handler)
          }),
          hide,
          isDestroyed: () => false,
          isMinimized: () => false,
          isFullScreen: () => false,
          isMaximized: () => false,
          getBounds: () => ({ x: 0, y: 0, width: 1280, height: 820 }),
        }

        installWorkspaceWindowLifecycle({
          app: app as never,
          window: window as never,
          kind: { mode: 'local' },
          shouldQuit: () => true,
          onCloseRequest,
          env: { CLAUDE_CONFIG_DIR: tmp },
        })

        const preventDefault = vi.fn()
        handlers.get('close')?.({ preventDefault } as never)

        expect(preventDefault).not.toHaveBeenCalled()
        expect(hide).not.toHaveBeenCalled()
        expect(onCloseRequest).not.toHaveBeenCalled()
      } finally {
        rmSync(tmp, { recursive: true, force: true })
      }
    })
  })
})
