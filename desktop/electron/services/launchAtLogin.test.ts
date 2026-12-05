// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  applyLaunchAtLoginSettings,
  isOpenAsHiddenSupported,
  LAUNCH_HIDDEN_ARG,
  parseDarwinMajor,
  readLaunchAtLoginStatus,
  relaunchArgsWithoutHidden,
  shouldStartHiddenAtLogin,
  type LaunchAtLoginAppLike,
} from './launchAtLogin'

function createFakeMacApp(initial: {
  isPackaged?: boolean
  openAtLogin?: boolean
  openAsHidden?: boolean
  wasOpenedAsHidden?: boolean
  status?: 'not-registered' | 'enabled' | 'requires-approval' | 'not-found'
} = {}) {
  const state = {
    openAtLogin: initial.openAtLogin ?? false,
    openAsHidden: initial.openAsHidden ?? false,
    wasOpenedAsHidden: initial.wasOpenedAsHidden ?? false,
    status: initial.status,
  }
  const setLoginItemSettings = vi.fn((settings: { openAtLogin?: boolean; openAsHidden?: boolean }) => {
    if (settings.openAtLogin !== undefined) state.openAtLogin = settings.openAtLogin
    if (settings.openAsHidden !== undefined) state.openAsHidden = settings.openAsHidden
  })
  const getLoginItemSettings = vi.fn(() => ({ ...state }))
  const app: LaunchAtLoginAppLike = {
    isPackaged: initial.isPackaged ?? true,
    getLoginItemSettings,
    setLoginItemSettings,
  }
  return { app, state, getLoginItemSettings, setLoginItemSettings }
}

function createFakeWinApp(initial: { isPackaged?: boolean; registeredArgs?: string[] | null } = {}) {
  let registeredArgs: string[] | null = initial.registeredArgs ?? null
  const setLoginItemSettings = vi.fn((settings: { openAtLogin?: boolean; args?: string[] }) => {
    const args = settings.args ?? []
    if (settings.openAtLogin) {
      registeredArgs = [...args]
    } else if (registeredArgs && JSON.stringify(registeredArgs) === JSON.stringify(args)) {
      registeredArgs = null
    }
  })
  const getLoginItemSettings = vi.fn((options?: { args?: string[] }) => {
    const args = options?.args ?? []
    const openAtLogin = registeredArgs !== null && JSON.stringify(registeredArgs) === JSON.stringify(args)
    return { openAtLogin }
  })
  const app: LaunchAtLoginAppLike = {
    isPackaged: initial.isPackaged ?? true,
    getLoginItemSettings,
    setLoginItemSettings,
  }
  return {
    app,
    get registeredArgs() { return registeredArgs },
    getLoginItemSettings,
    setLoginItemSettings,
  }
}

describe('launch at login service', () => {
  it('parses darwin major versions and limits openAsHidden to Windows and pre-Ventura macOS', () => {
    expect(parseDarwinMajor('24.1.0')).toBe(24)
    expect(parseDarwinMajor('21.6.0')).toBe(21)
    expect(parseDarwinMajor('invalid')).toBeNull()

    expect(isOpenAsHiddenSupported('win32', '10.0.22631')).toBe(true)
    expect(isOpenAsHiddenSupported('darwin', '24.1.0')).toBe(false)
    expect(isOpenAsHiddenSupported('darwin', '22.0.0')).toBe(false)
    expect(isOpenAsHiddenSupported('darwin', '21.6.0')).toBe(true)
    expect(isOpenAsHiddenSupported('linux', '6.8.0')).toBe(false)
  })

  it('reports unsupported on Linux and unpackaged builds without touching OS login items', () => {
    const mac = createFakeMacApp({ isPackaged: false })
    expect(readLaunchAtLoginStatus({ app: mac.app, platform: 'darwin', osRelease: '24.1.0' })).toEqual({
      supported: false,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: false,
      reason: 'unpackaged',
    })
    expect(mac.getLoginItemSettings).not.toHaveBeenCalled()
    expect(() => applyLaunchAtLoginSettings({ app: mac.app, platform: 'darwin', osRelease: '24.1.0' }, { openAtLogin: true }))
      .toThrow('packaged desktop builds')

    const linux = createFakeMacApp({ isPackaged: true })
    expect(readLaunchAtLoginStatus({ app: linux.app, platform: 'linux', osRelease: '6.8.0' })).toEqual({
      supported: false,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: false,
      reason: 'unsupported-platform',
    })
    expect(() => applyLaunchAtLoginSettings({ app: linux.app, platform: 'linux', osRelease: '6.8.0' }, { openAtLogin: true }))
      .toThrow('macOS and Windows')
  })

  it('toggles macOS 13+ login items cleanly without sending deprecated openAsHidden and surfaces approval state', () => {
    const mac = createFakeMacApp({ isPackaged: true, status: 'not-registered' })
    const enabled = applyLaunchAtLoginSettings(
      { app: mac.app, platform: 'darwin', osRelease: '24.1.0' },
      { openAtLogin: true, openAsHidden: true },
    )
    expect(mac.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true })
    expect(enabled).toEqual({
      supported: true,
      openAtLogin: true,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: false,
    })

    mac.state.status = 'requires-approval'
    mac.state.openAtLogin = false
    expect(readLaunchAtLoginStatus({ app: mac.app, platform: 'darwin', osRelease: '24.1.0' })).toMatchObject({
      supported: true,
      openAtLogin: false,
      requiresApproval: true,
    })
  })

  it('supports openAsHidden on macOS 12 and detects hidden login launch', () => {
    const mac = createFakeMacApp({ isPackaged: true, wasOpenedAsHidden: true })
    const status = applyLaunchAtLoginSettings(
      { app: mac.app, platform: 'darwin', osRelease: '21.6.0' },
      { openAtLogin: true, openAsHidden: true },
    )
    expect(mac.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true, openAsHidden: true })
    expect(status).toMatchObject({ openAtLogin: true, openAsHidden: true, openAsHiddenSupported: true })
    expect(shouldStartHiddenAtLogin({ app: mac.app, platform: 'darwin', osRelease: '21.6.0' })).toBe(true)
    expect(shouldStartHiddenAtLogin({ app: mac.app, platform: 'darwin', osRelease: '24.1.0' })).toBe(false)
  })

  it('manages Windows normal and hidden login entries without leaving stale args behind', () => {
    const win = createFakeWinApp({ isPackaged: true })
    const normal = applyLaunchAtLoginSettings(
      { app: win.app, platform: 'win32' },
      { openAtLogin: true, openAsHidden: false },
    )
    expect(normal).toEqual({
      supported: true,
      openAtLogin: true,
      openAsHidden: false,
      openAsHiddenSupported: true,
      requiresApproval: false,
    })
    expect(win.registeredArgs).toEqual([])

    const hidden = applyLaunchAtLoginSettings(
      { app: win.app, platform: 'win32' },
      { openAtLogin: true, openAsHidden: true },
    )
    expect(hidden).toEqual({
      supported: true,
      openAtLogin: true,
      openAsHidden: true,
      openAsHiddenSupported: true,
      requiresApproval: false,
    })
    expect(win.registeredArgs).toEqual([LAUNCH_HIDDEN_ARG])

    const disabled = applyLaunchAtLoginSettings(
      { app: win.app, platform: 'win32' },
      { openAtLogin: false },
    )
    expect(disabled).toEqual({
      supported: true,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: true,
      requiresApproval: false,
    })
    expect(win.registeredArgs).toBeNull()

    expect(shouldStartHiddenAtLogin({ app: win.app, platform: 'win32', argv: ['cc-haha.exe', LAUNCH_HIDDEN_ARG] })).toBe(true)
    expect(shouldStartHiddenAtLogin({ app: win.app, platform: 'win32', argv: ['cc-haha.exe'] })).toBe(false)
    expect(relaunchArgsWithoutHidden(['cc-haha.exe', LAUNCH_HIDDEN_ARG, '--profile=work', LAUNCH_HIDDEN_ARG])).toEqual(['--profile=work'])
  })
})
