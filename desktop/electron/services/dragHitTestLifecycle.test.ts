import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  installWindowLifecycle,
  installWindowsDragHitTestRefresh,
  showMainWindow,
} from './windows'

// main.ts boots Electron the moment it is imported, so the wiring is asserted
// on its source — the same shape as the other lifecycle guard tests.
function createMainWindowSource() {
  const desktopDir = path.basename(process.cwd()) === 'desktop'
    ? process.cwd()
    : path.join(process.cwd(), 'desktop')
  const source = readFileSync(path.join(desktopDir, 'electron', 'main.ts'), 'utf8')

  return source.slice(
    source.indexOf('async function createMainWindow()'),
    source.indexOf('if (!acquireSingleInstanceLock'),
  )
}

describe('Windows drag hit-test lifecycle', () => {
  it('re-arms the drag hit test from window events, not only at startup', () => {
    const createWindow = createMainWindowSource()

    expect(createWindow).toContain('installWindowsDragHitTestRefresh(mainWindow)')
    // The listeners must be attached before the window is shown so a startup
    // maximize (restoreWindowMaximized) is caught too.
    expect(createWindow.indexOf('installWindowsDragHitTestRefresh')).toBeLessThan(
      createWindow.indexOf('loadAndRevealMainWindow'),
    )
    // The startup one-shot stays: the first frameless show has no state-change
    // event to wait for.
    expect(createWindow).toContain('refreshWindowsDragHitTest(mainWindow, process.platform)')
  })

  it('replays a deferred drag-map refresh across close-to-tray from fullscreen and tray reopen', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'electron-drag-lifecycle-'))
    vi.useFakeTimers()
    try {
      const emitter = new EventEmitter()
      let visible = true
      let fullScreen = true
      const bounds = { x: 40, y: 50, width: 1280, height: 820 }
      const window = {
        on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
          emitter.on(event, handler)
          return window
        }),
        once: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
          emitter.once(event, handler)
          return window
        }),
        isDestroyed: () => false,
        isVisible: () => visible,
        isMinimized: () => false,
        isMaximized: () => false,
        isFullScreen: () => fullScreen,
        setFullScreen: vi.fn((next: boolean) => {
          fullScreen = next
          emitter.emit(next ? 'enter-full-screen' : 'leave-full-screen')
        }),
        hide: vi.fn(() => {
          visible = false
          emitter.emit('hide')
        }),
        show: vi.fn(() => {
          visible = true
          emitter.emit('show')
        }),
        restore: vi.fn(),
        focus: vi.fn(() => {
          emitter.emit('focus')
        }),
        getBounds: vi.fn(() => bounds),
        setBounds: vi.fn(),
      }
      const app = {
        getPath: vi.fn(() => tmp),
      }

      // Mirror createMainWindow() registration order: lifecycle first, then drag hit-test refresh.
      installWindowLifecycle({
        app: app as never,
        window: window as never,
        shouldQuit: () => false,
      })
      installWindowsDragHitTestRefresh(window as never, 'win32', 100)

      // Closing a fullscreen window hides it to tray inside leave-full-screen.
      const closeEvent = { preventDefault: vi.fn() }
      emitter.emit('close', closeEvent)
      expect(closeEvent.preventDefault).toHaveBeenCalledTimes(1)
      expect(window.isVisible()).toBe(false)

      vi.advanceTimersByTime(100)
      expect(window.setBounds).not.toHaveBeenCalled()

      // Reopening from tray replays the skipped fullscreen-exit refresh once.
      showMainWindow(window as never)
      vi.advanceTimersByTime(100)
      expect(window.setBounds).toHaveBeenNthCalledWith(1, { ...bounds, height: bounds.height + 1 })
      expect(window.setBounds).toHaveBeenNthCalledWith(2, bounds)

      // Subsequent Alt+Tab stays nudge-free.
      emitter.emit('blur')
      emitter.emit('focus')
      vi.advanceTimersByTime(100)
      expect(window.setBounds).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
