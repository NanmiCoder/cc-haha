import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { confirmTrayStopLocalService, installTray, resolveTrayIconPath, shouldInstallTray, TRAY_LABELS } from './tray'

function createElectronTrayMocks() {
  const handlers = new Map<string, () => void>()
  return {
    handlers,
    buildFromTemplate: vi.fn((template: unknown) => ({ template })),
    createFromPath: vi.fn((iconPath: string) => ({ iconPath })),
    tray: {
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      on: vi.fn((event: string, handler: () => void) => {
        handlers.set(event, handler)
      }),
      destroy: vi.fn(),
    },
    Tray: vi.fn(),
  }
}

describe('Electron tray service', () => {
  it('uses the existing desktop icon assets for the tray icon', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'electron-tray-'))
    try {
      const iconPath = path.join(root, 'src-tauri', 'icons', 'icon.png')
      mkdirSync(path.dirname(iconPath), { recursive: true })
      writeFileSync(iconPath, 'png')

      expect(resolveTrayIconPath(root)).toBe(iconPath)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails clearly when no tray icon exists', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'electron-tray-missing-'))
    try {
      expect(() => resolveTrayIconPath(root)).toThrow('Electron tray icon not found')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('skips the status-bar tray on macOS and keeps it on Windows and Linux', () => {
    expect(shouldInstallTray('darwin')).toBe(false)
    expect(shouldInstallTray('win32')).toBe(true)
    expect(shouldInstallTray('linux')).toBe(true)
  })

  it('installs tray handlers that show the app, quit explicitly, and dispose cleanly', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'electron-tray-install-'))
    try {
      const trayMocks = createElectronTrayMocks()
      const iconPath = path.join(root, 'src-tauri', 'icons', 'icon.png')
      mkdirSync(path.dirname(iconPath), { recursive: true })
      writeFileSync(iconPath, 'png')
      const show = vi.fn()
      const quit = vi.fn()
      const openLocalWindow = vi.fn()
      const showRemoteWindow = vi.fn()
      const stopLocalService = vi.fn()

      const controller = await installTray({
        app: { name: 'Claude Code Haha' } as never,
        desktopRoot: root,
        show,
        quit,
        labels: TRAY_LABELS.en,
        readState: () => ({ remoteWindows: [], localServiceRunning: true }),
        openLocalWindow,
        showRemoteWindow,
        stopLocalService,
        electronRuntime: {
          Menu: {
            buildFromTemplate: trayMocks.buildFromTemplate,
          },
          Tray: trayMocks.Tray.mockImplementation(() => trayMocks.tray),
          nativeImage: {
            createFromPath: trayMocks.createFromPath,
          },
        } as never,
      })

      expect(trayMocks.createFromPath).toHaveBeenCalledWith(iconPath)
      expect(trayMocks.Tray).toHaveBeenCalledTimes(1)
      expect(trayMocks.tray.setToolTip).toHaveBeenCalledWith('cc-haha')
      expect(trayMocks.buildFromTemplate).toHaveBeenCalledTimes(1)

      const template = trayMocks.buildFromTemplate.mock.calls[0]?.[0] as Array<{ label?: string, click?: () => void, type?: string }>
      // With no remote window and the service running, the menu is show / open
      // local / separator / stop local / quit.
      expect(template.map(item => item.label ?? item.type)).toEqual([
        'Show cc-haha',
        'Open Local Window',
        'separator',
        'Stop Local Service',
        'Quit cc-haha',
      ])

      template[0]?.click?.()
      template[1]?.click?.()
      template[3]?.click?.()
      template[4]?.click?.()
      trayMocks.handlers.get('click')?.()

      expect(show).toHaveBeenCalledTimes(2)
      expect(openLocalWindow).toHaveBeenCalledTimes(1)
      expect(stopLocalService).toHaveBeenCalledTimes(1)
      expect(quit).toHaveBeenCalledTimes(1)

      controller.dispose()
      expect(trayMocks.tray.destroy).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('lists open remote windows and hides the stop entry when the local service is stopped', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'electron-tray-remote-'))
    try {
      const trayMocks = createElectronTrayMocks()
      const iconPath = path.join(root, 'src-tauri', 'icons', 'icon.png')
      mkdirSync(path.dirname(iconPath), { recursive: true })
      writeFileSync(iconPath, 'png')
      const showRemoteWindow = vi.fn()

      const controller = await installTray({
        desktopRoot: root,
        show: vi.fn(),
        quit: vi.fn(),
        labels: TRAY_LABELS.en,
        readState: () => ({
          remoteWindows: [{ profileId: 'srv-a', label: 'Mac mini' }],
          localServiceRunning: false,
        }),
        openLocalWindow: vi.fn(),
        showRemoteWindow,
        stopLocalService: vi.fn(),
        electronRuntime: {
          Menu: { buildFromTemplate: trayMocks.buildFromTemplate },
          Tray: trayMocks.Tray.mockImplementation(() => trayMocks.tray),
          nativeImage: { createFromPath: trayMocks.createFromPath },
        } as never,
      })

      const template = trayMocks.buildFromTemplate.mock.calls[0]?.[0] as Array<{
        label?: string
        type?: string
        submenu?: Array<{ label?: string, click?: () => void }>
      }>
      expect(template.map(item => item.label ?? item.type)).toEqual([
        'Show cc-haha',
        'Open Local Window',
        'Remote Windows',
        'separator',
        'Quit cc-haha',
      ])
      // A hidden remote window is still listed, and raising it goes through the
      // registry so its connection survives.
      expect(template[2]?.submenu?.map(item => item.label)).toEqual(['Mac mini'])
      template[2]?.submenu?.[0]?.click?.()
      expect(showRemoteWindow).toHaveBeenCalledWith('srv-a')

      // Rebuilding picks up a window that appeared after install.
      controller.refresh()
      expect(trayMocks.buildFromTemplate).toHaveBeenCalledTimes(2)

      controller.dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the tray labels defined for every supported locale', () => {
    for (const locale of ['en', 'zh', 'zh-TW', 'jp', 'kr'] as const) {
      const labels = TRAY_LABELS[locale]
      expect(labels.show).toBeTruthy()
      expect(labels.openLocalWindow).toBeTruthy()
      expect(labels.remoteWindows).toBeTruthy()
      expect(labels.stopLocalService).toBeTruthy()
      expect(labels.stopLocalConfirmTitle).toBeTruthy()
      expect(labels.stopLocalConfirmBody).toContain('{tasks}')
      expect(labels.stopLocalConfirmCancel).toBeTruthy()
      expect(labels.stopLocalConfirmProceed).toBeTruthy()
      expect(labels.quit).toBeTruthy()
    }
  })

  it('stops an idle local service without asking', async () => {
    const showMessageBox = vi.fn()

    await expect(confirmTrayStopLocalService({
      busy: { localRunning: true, activeTasks: 0, publicAccessActive: false },
      labels: TRAY_LABELS.zh,
      showMessageBox,
    })).resolves.toBe(true)

    expect(showMessageBox).not.toHaveBeenCalled()
  })

  it('asks before stopping a busy service and honours cancel', async () => {
    const showMessageBox = vi.fn().mockResolvedValue({ response: 0 })

    await expect(confirmTrayStopLocalService({
      busy: { localRunning: true, activeTasks: 2, publicAccessActive: false },
      labels: TRAY_LABELS.zh,
      showMessageBox,
    })).resolves.toBe(false)

    expect(showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      type: 'warning',
      buttons: [TRAY_LABELS.zh.stopLocalConfirmCancel, TRAY_LABELS.zh.stopLocalConfirmProceed],
      defaultId: 0,
      cancelId: 0,
      title: TRAY_LABELS.zh.stopLocalConfirmTitle,
      detail: expect.stringContaining('2'),
    }))
  })

  it('proceeds when the user confirms stopping a busy service', async () => {
    const showMessageBox = vi.fn().mockResolvedValue({ response: 1 })

    await expect(confirmTrayStopLocalService({
      busy: { localRunning: true, activeTasks: 1, publicAccessActive: false },
      labels: TRAY_LABELS.en,
      showMessageBox,
    })).resolves.toBe(true)
  })

  it('asks when only the mobile connection is active', async () => {
    const showMessageBox = vi.fn().mockResolvedValue({ response: 0 })

    await expect(confirmTrayStopLocalService({
      busy: { localRunning: true, activeTasks: 0, publicAccessActive: true },
      labels: TRAY_LABELS.en,
      showMessageBox,
    })).resolves.toBe(false)

    expect(showMessageBox).toHaveBeenCalledTimes(1)
  })
})
