import os from 'node:os'
import type { App, LoginItemSettings, LoginItemSettingsOptions, Settings } from 'electron'
import type { DesktopLaunchAtLoginOptions, DesktopLaunchAtLoginStatus } from '../../src/lib/desktopHost/types'

export const LAUNCH_HIDDEN_ARG = '--launch-hidden'

export type LaunchAtLoginAppLike = Pick<App, 'isPackaged'> & {
  getLoginItemSettings(options?: LoginItemSettingsOptions): Partial<LoginItemSettings>
  setLoginItemSettings(settings: Settings): void
}

export type LaunchAtLoginContext = {
  app: LaunchAtLoginAppLike
  platform?: NodeJS.Platform
  osRelease?: string
  argv?: readonly string[]
}

export function parseDarwinMajor(release: string): number | null {
  const match = /^(\d+)\b/.exec(release.trim())
  if (!match) return null
  const major = Number(match[1])
  return Number.isInteger(major) && major > 0 ? major : null
}

/**
 * Windows reliably passes `--launch-hidden` from the Run registry entry and has
 * a system tray to reopen the window. Apple deprecated `openAsHidden` on macOS
 * 13+ (Darwin 22+), so only older macOS versions expose it.
 */
export function isOpenAsHiddenSupported(
  platform: NodeJS.Platform = process.platform,
  osRelease: string = os.release(),
): boolean {
  if (platform === 'win32') return true
  if (platform === 'darwin') {
    const major = parseDarwinMajor(osRelease)
    return major !== null && major < 22
  }
  return false
}

export function readLaunchAtLoginStatus(context: LaunchAtLoginContext): DesktopLaunchAtLoginStatus {
  const platform = context.platform ?? process.platform
  const osRelease = context.osRelease ?? os.release()
  if (platform !== 'darwin' && platform !== 'win32') {
    return {
      supported: false,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: false,
      requiresApproval: false,
      reason: 'unsupported-platform',
    }
  }
  if (!context.app.isPackaged) {
    return {
      supported: false,
      openAtLogin: false,
      openAsHidden: false,
      openAsHiddenSupported: isOpenAsHiddenSupported(platform, osRelease),
      requiresApproval: false,
      reason: 'unpackaged',
    }
  }
  if (platform === 'win32') {
    const hiddenInfo = context.app.getLoginItemSettings({ args: [LAUNCH_HIDDEN_ARG] })
    if (hiddenInfo.openAtLogin) {
      return {
        supported: true,
        openAtLogin: true,
        openAsHidden: true,
        openAsHiddenSupported: true,
        requiresApproval: false,
      }
    }
    const normalInfo = context.app.getLoginItemSettings({ args: [] })
    return {
      supported: true,
      openAtLogin: Boolean(normalInfo.openAtLogin),
      openAsHidden: false,
      openAsHiddenSupported: true,
      requiresApproval: false,
    }
  }
  const info = context.app.getLoginItemSettings()
  const openAsHiddenSupported = isOpenAsHiddenSupported('darwin', osRelease)
  const requiresApproval = info.status === 'requires-approval'
  return {
    supported: true,
    openAtLogin: Boolean(info.openAtLogin),
    openAsHidden: openAsHiddenSupported ? Boolean(info.openAsHidden) : false,
    openAsHiddenSupported,
    requiresApproval,
  }
}

export function applyLaunchAtLoginSettings(
  context: LaunchAtLoginContext,
  options: DesktopLaunchAtLoginOptions,
): DesktopLaunchAtLoginStatus {
  const platform = context.platform ?? process.platform
  const osRelease = context.osRelease ?? os.release()
  if (platform !== 'darwin' && platform !== 'win32') {
    throw new Error('Launch at login is only supported on macOS and Windows')
  }
  if (!context.app.isPackaged) {
    throw new Error('Launch at login is only available in packaged desktop builds')
  }
  const openAsHiddenSupported = isOpenAsHiddenSupported(platform, osRelease)
  const openAsHidden = options.openAtLogin && openAsHiddenSupported && Boolean(options.openAsHidden)

  if (platform === 'win32') {
    if (options.openAtLogin) {
      // Clear the alternate args signature first so only one Run entry exists.
      context.app.setLoginItemSettings({
        openAtLogin: false,
        args: openAsHidden ? [] : [LAUNCH_HIDDEN_ARG],
      })
      context.app.setLoginItemSettings({
        openAtLogin: true,
        args: openAsHidden ? [LAUNCH_HIDDEN_ARG] : [],
      })
    } else {
      context.app.setLoginItemSettings({ openAtLogin: false, args: [] })
      context.app.setLoginItemSettings({ openAtLogin: false, args: [LAUNCH_HIDDEN_ARG] })
    }
  } else if (openAsHiddenSupported) {
    context.app.setLoginItemSettings({
      openAtLogin: options.openAtLogin,
      openAsHidden,
    })
  } else {
    context.app.setLoginItemSettings({
      openAtLogin: options.openAtLogin,
    })
  }
  return readLaunchAtLoginStatus(context)
}

export function shouldStartHiddenAtLogin(context: LaunchAtLoginContext): boolean {
  const platform = context.platform ?? process.platform
  const osRelease = context.osRelease ?? os.release()
  const argv = context.argv ?? process.argv
  if (!context.app.isPackaged) return false
  if (platform === 'win32') return argv.includes(LAUNCH_HIDDEN_ARG)
  if (platform === 'darwin' && isOpenAsHiddenSupported('darwin', osRelease)) {
    return Boolean(context.app.getLoginItemSettings().wasOpenedAsHidden)
  }
  return false
}

/**
 * Strip the hidden-login flag before calling `app.relaunch({ args })` so an
 * explicit user-triggered restart (mode switch, migration, update) reopens visible.
 */
export function relaunchArgsWithoutHidden(argv: readonly string[] = process.argv): string[] {
  return argv.slice(1).filter(arg => arg !== LAUNCH_HIDDEN_ARG)
}
