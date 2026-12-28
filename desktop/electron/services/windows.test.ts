import { EventEmitter } from 'node:events'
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
  installWindowsDragHitTestRefresh,
  isPersistableWindowState,
  isWindowStateVisibleOnAnyDisplay,
  readWindowState,
  refreshWindowsDragHitTest,
  restoreWindowMaximized,
  showMainWindow,
  syncMacosWindowButtons,
  toggleWindowFullScreen,
  windowChromeOptionsForPlatform,
  windowOptionsFromState,
  windowStatePath,
  writeWindowState,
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

    it('wires traffic-light sync into main window creation and zoom IPC in main.ts', () => {
      const desktopRoot = existsSync(path.resolve(process.cwd(), 'electron', 'main.ts'))
        ? process.cwd()
        : path.resolve(process.cwd(), 'desktop')
      const mainSource = readFileSync(path.join(desktopRoot, 'electron', 'main.ts'), 'utf-8')
      const zoomHandler = mainSource.slice(
        mainSource.indexOf('ELECTRON_IPC_CHANNELS.zoomSet'),
        mainSource.indexOf('ELECTRON_IPC_CHANNELS.appearanceSetApplied'),
      )
      expect(zoomHandler).toContain('syncMacosWindowButtons(')
      expect(mainSource).toContain('installMacosWindowButtonsSync(mainWindow, process.platform)')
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

  const fakeDragHitTestWindow = () => {
    const handlers = new Map<string, () => void>()
    const bounds = { x: 20, y: 30, width: 1280, height: 820 }
    const window = {
      on: vi.fn((event: string, handler: () => void) => handlers.set(event, handler)),
      isDestroyed: () => false,
      isVisible: () => true,
      isMinimized: () => false,
      isMaximized: () => false,
      isFullScreen: () => false,
      getBounds: vi.fn(() => bounds),
      setBounds: vi.fn(),
    }
    return { window, handlers, bounds }
  }

  const fakeStatefulWindowsWindow = (initial: {
    visible?: boolean
    minimized?: boolean
    maximized?: boolean
    fullScreen?: boolean
  } = {}) => {
    const emitter = new EventEmitter()
    const state = {
      destroyed: false,
      visible: initial.visible ?? true,
      minimized: initial.minimized ?? false,
      maximized: initial.maximized ?? false,
      fullScreen: initial.fullScreen ?? false,
    }
    const bounds = { x: 20, y: 30, width: 1280, height: 820 }
    const window = {
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        emitter.on(event, handler)
        return window
      }),
      once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        emitter.once(event, handler)
        return window
      }),
      isDestroyed: () => state.destroyed,
      isVisible: () => {
        if (state.destroyed) throw new TypeError('Object has been destroyed')
        return state.visible
      },
      isMinimized: () => {
        if (state.destroyed) throw new TypeError('Object has been destroyed')
        return state.minimized
      },
      isMaximized: () => {
        if (state.destroyed) throw new TypeError('Object has been destroyed')
        return state.maximized
      },
      isFullScreen: () => {
        if (state.destroyed) throw new TypeError('Object has been destroyed')
        return state.fullScreen
      },
      setFullScreen: vi.fn((next: boolean) => {
        state.fullScreen = next
        emitter.emit(next ? 'enter-full-screen' : 'leave-full-screen')
      }),
      hide: vi.fn(() => {
        state.visible = false
        emitter.emit('hide')
      }),
      show: vi.fn(() => {
        state.visible = true
        emitter.emit('show')
      }),
      restore: vi.fn(() => {
        state.minimized = false
        emitter.emit('restore')
      }),
      focus: vi.fn(() => {
        emitter.emit('focus')
      }),
      getBounds: vi.fn(() => bounds),
      setBounds: vi.fn(),
    }
    return { window, emitter, state, bounds }
  }

  it('does not nudge the frame on normal Alt+Tab, show from tray, or restore without a skipped frame transition', () => {
    vi.useFakeTimers()
    try {
      const { window, emitter } = fakeStatefulWindowsWindow()
      installWindowsDragHitTestRefresh(window as never, 'win32', 100)

      // Normal Alt+Tab (blur -> focus) must not nudge bounds.
      emitter.emit('blur')
      emitter.emit('focus')
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      // Normal close-to-tray and reopen (no fullscreen/frame transition) must not nudge.
      hideWindowSafely(window as never)
      vi.advanceTimersByTime(100)
      showMainWindow(window as never)
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      // Normal minimize -> restore -> focus must not nudge.
      window.restore()
      window.focus()
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-arms the Windows drag hit test on frame transitions', () => {
    vi.useFakeTimers()
    try {
      const { window, handlers, bounds } = fakeDragHitTestWindow()

      installWindowsDragHitTestRefresh(window as never, 'win32', 100)

      expect([...handlers.keys()].sort()).toEqual([
        'enter-full-screen',
        'leave-full-screen',
        'maximize',
        'restore',
        'show',
        'unmaximize',
      ])
      expect(handlers.has('focus')).toBe(false)

      handlers.get('unmaximize')?.()
      expect(window.setBounds).not.toHaveBeenCalled()

      vi.advanceTimersByTime(100)
      expect(window.setBounds).toHaveBeenNthCalledWith(1, { ...bounds, height: bounds.height + 1 })
      expect(window.setBounds).toHaveBeenNthCalledWith(2, bounds)
    } finally {
      vi.useRealTimers()
    }
  })

  it('replays a skipped fullscreen close-to-tray refresh once when reopening from tray', () => {
    vi.useFakeTimers()
    try {
      const { window, emitter, bounds } = fakeStatefulWindowsWindow({
        visible: true,
        fullScreen: true,
      })
      installWindowsDragHitTestRefresh(window as never, 'win32', 100)

      // Close to tray from fullscreen: leave-full-screen triggers hide() immediately,
      // so the scheduled 100ms refresh is skipped while hidden.
      hideWindowSafely(window as never)
      expect(window.isFullScreen()).toBe(false)
      expect(window.isVisible()).toBe(false)

      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      // Reopening from tray emits show + focus and replays the skipped refresh once.
      showMainWindow(window as never)
      expect(window.setBounds).not.toHaveBeenCalled()

      vi.advanceTimersByTime(100)
      expect(window.getBounds).toHaveBeenCalledTimes(1)
      expect(window.setBounds).toHaveBeenNthCalledWith(1, { ...bounds, height: bounds.height + 1 })
      expect(window.setBounds).toHaveBeenNthCalledWith(2, bounds)

      // Subsequent Alt+Tab or ordinary hide/show must NOT replay again.
      emitter.emit('blur')
      emitter.emit('focus')
      vi.advanceTimersByTime(100)
      hideWindowSafely(window as never)
      showMainWindow(window as never)
      vi.advanceTimersByTime(100)
      expect(window.getBounds).toHaveBeenCalledTimes(1)
      expect(window.setBounds).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('replays a refresh skipped while minimized once on restore and re-defers if hidden before firing', () => {
    vi.useFakeTimers()
    try {
      const { window, emitter, state, bounds } = fakeStatefulWindowsWindow({
        visible: true,
        minimized: false,
      })
      installWindowsDragHitTestRefresh(window as never, 'win32', 100)

      // Frame transition occurs right as the window is minimized.
      emitter.emit('unmaximize')
      state.minimized = true
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      // Show while still minimized keeps the refresh deferred until restore.
      emitter.emit('show')
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      // Restore starts the replay, but hiding before the timer elapses re-defers it.
      window.restore()
      vi.advanceTimersByTime(50)
      window.hide()
      vi.advanceTimersByTime(50)
      expect(window.setBounds).not.toHaveBeenCalled()

      // Final show completes the single deferred refresh.
      window.show()
      vi.advanceTimersByTime(100)
      expect(window.setBounds).toHaveBeenNthCalledWith(1, { ...bounds, height: bounds.height + 1 })
      expect(window.setBounds).toHaveBeenNthCalledWith(2, bounds)

      // Next restore without a frame transition is a no-op.
      state.minimized = true
      window.restore()
      vi.advanceTimersByTime(100)
      expect(window.setBounds).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('debounces an immediate tray reopen before the skipped fullscreen timer expires and ignores destroyed windows', () => {
    vi.useFakeTimers()
    try {
      const { window, state } = fakeStatefulWindowsWindow({
        visible: true,
        fullScreen: true,
      })
      installWindowsDragHitTestRefresh(window as never, 'win32', 100)

      // Reopen 40ms after fullscreen close-to-tray: refresh settles 100ms after show.
      hideWindowSafely(window as never)
      vi.advanceTimersByTime(40)
      showMainWindow(window as never)
      vi.advanceTimersByTime(60)
      expect(window.setBounds).not.toHaveBeenCalled()
      vi.advanceTimersByTime(40)
      expect(window.setBounds).toHaveBeenCalledTimes(2)

      // A deferred refresh on a destroyed window does not throw or touch bounds.
      state.fullScreen = true
      hideWindowSafely(window as never)
      vi.advanceTimersByTime(100)
      state.destroyed = true
      expect(() => window.show()).not.toThrow()
      vi.advanceTimersByTime(100)
      expect(window.setBounds).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not defer refreshes skipped only because the visible window is maximized or fullscreen', () => {
    vi.useFakeTimers()
    try {
      const { window, emitter, state } = fakeStatefulWindowsWindow({ visible: true })
      installWindowsDragHitTestRefresh(window as never, 'win32', 100)

      state.maximized = true
      emitter.emit('maximize')
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      // Ordinary minimize/restore while maximized does not arm a deferred replay.
      state.maximized = false
      window.restore()
      window.show()
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      state.fullScreen = true
      emitter.emit('enter-full-screen')
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      state.fullScreen = false
      window.show()
      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('collapses a burst of state-change events into one debounced bounds bounce', () => {
    vi.useFakeTimers()
    try {
      const { window, handlers } = fakeDragHitTestWindow()

      installWindowsDragHitTestRefresh(window as never, 'win32', 100)

      handlers.get('leave-full-screen')?.()
      vi.advanceTimersByTime(60)
      handlers.get('unmaximize')?.()
      vi.advanceTimersByTime(60)
      // The cancelled timers must not fire; only the last one is still pending.
      expect(window.getBounds).not.toHaveBeenCalled()

      // Returning focus must not delay the pending frame refresh.
      handlers.get('focus')?.()
      vi.advanceTimersByTime(40)
      expect(window.getBounds).toHaveBeenCalledTimes(1)
      expect(window.setBounds).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('attaches no state-change listeners outside Windows', () => {
    const { window, handlers } = fakeDragHitTestWindow()

    installWindowsDragHitTestRefresh(window as never, 'darwin', 100)

    expect(window.on).not.toHaveBeenCalled()
    expect(handlers.size).toBe(0)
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
})
