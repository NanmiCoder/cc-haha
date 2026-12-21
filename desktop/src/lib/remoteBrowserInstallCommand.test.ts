import { describe, expect, it } from 'vitest'
import {
  buildRemoteBrowserInstallCommand,
  isNoChromiumBrowserError,
} from './remoteBrowserInstallCommand'

describe('remoteBrowserInstallCommand', () => {
  it('detects missing Chromium-based browser error messages', () => {
    expect(isNoChromiumBrowserError('No Chromium-based browser (Chrome, Edge, Brave, Chromium) was detected on this machine.')).toBe(true)
    expect(isNoChromiumBrowserError('No compatible Chromium browser was detected on this machine.')).toBe(true)
    expect(isNoChromiumBrowserError('System Chrome is not connected')).toBe(false)
    expect(isNoChromiumBrowserError(null)).toBe(false)
  })

  it('returns an OS-appropriate install command for remote hosts', () => {
    expect(buildRemoteBrowserInstallCommand({ platform: 'linux', arch: 'x64' })).toContain('deploy/server/install.sh')
    expect(buildRemoteBrowserInstallCommand({ platform: 'darwin', arch: 'arm64' })).toBe('brew install --cask google-chrome')
    expect(buildRemoteBrowserInstallCommand({ platform: 'win32', arch: 'x64' })).toBe('winget install Google.Chrome')
    expect(buildRemoteBrowserInstallCommand(null)).toContain('--with-browser')
  })
})
