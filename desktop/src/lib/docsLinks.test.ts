import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DOCS_ORIGIN,
  SERVER_DOCS_PATHS,
  getDocsUrl,
  getServerDocsUrl,
  openExternalDocsUrl,
  openExternalHttpUrl,
  openServerDocs,
  sanitizeExternalHttpUrl,
} from './docsLinks'
import { browserHost } from '@/lib/desktopHost/browserHost'
import type { DesktopHost } from '@/lib/desktopHost/types'

describe('docsLinks', () => {
  const originalDesktopHost = window.desktopHost

  afterEach(() => {
    if (typeof originalDesktopHost === 'undefined') {
      Reflect.deleteProperty(window, 'desktopHost')
    } else {
      window.desktopHost = originalDesktopHost
    }
    vi.restoreAllMocks()
  })

  it('routes Chinese locales to root paths and other locales to /en', () => {
    expect(getDocsUrl('/server', 'zh')).toBe(`${DOCS_ORIGIN}/server`)
    expect(getDocsUrl('/server', 'zh-TW')).toBe(`${DOCS_ORIGIN}/server`)
    expect(getDocsUrl('/server', 'zh-CN')).toBe(`${DOCS_ORIGIN}/server`)
    expect(getDocsUrl('/server', 'zh_HK')).toBe(`${DOCS_ORIGIN}/server`)
    expect(getDocsUrl('/server')).toBe(`${DOCS_ORIGIN}/server`)

    expect(getDocsUrl('/server', 'en')).toBe(`${DOCS_ORIGIN}/en/server`)
    expect(getDocsUrl('/server', 'jp')).toBe(`${DOCS_ORIGIN}/en/server`)
    expect(getDocsUrl('/server', 'kr')).toBe(`${DOCS_ORIGIN}/en/server`)
  })

  it('normalizes missing leading slash and preserves anchor hashes', () => {
    expect(getDocsUrl('server/cloud-vps#firewall', 'zh')).toBe(`${DOCS_ORIGIN}/server/cloud-vps#firewall`)
    expect(getDocsUrl('server/cloud-vps#firewall', 'en')).toBe(`${DOCS_ORIGIN}/en/server/cloud-vps#firewall`)
    expect(getDocsUrl('/en/server/mac-mini', 'en')).toBe(`${DOCS_ORIGIN}/en/server/mac-mini`)
  })

  it('maps all semantic server documentation keys to stable routes and anchors', () => {
    expect(SERVER_DOCS_PATHS.overview).toBe('/server')
    expect(getServerDocsUrl('macMini', 'zh')).toBe('https://cchaha.ai/server/mac-mini')
    expect(getServerDocsUrl('macMiniUnattended', 'en')).toBe('https://cchaha.ai/en/server/mac-mini#unattended')
    expect(getServerDocsUrl('cloudVpsFirewall', 'zh-TW')).toBe('https://cchaha.ai/server/cloud-vps#firewall')
    expect(getServerDocsUrl('cloudVpsDocker', 'en')).toBe('https://cchaha.ai/en/server/cloud-vps#docker')
    expect(getServerDocsUrl('cloudVpsInstallScript', 'en')).toBe('https://cchaha.ai/en/server/cloud-vps#install-script')
    expect(getServerDocsUrl('networkCloudflareTunnel', 'zh')).toBe('https://cchaha.ai/server/network-https#cloudflare-tunnel')
    expect(getServerDocsUrl('networkTailscale', 'en')).toBe('https://cchaha.ai/en/server/network-https#tailscale')
    expect(getServerDocsUrl('networkHttpsProxy', 'jp')).toBe('https://cchaha.ai/en/server/network-https#https-proxy')
    expect(getServerDocsUrl('remoteFeaturesSync', 'zh')).toBe('https://cchaha.ai/server/remote-features#sync')
    expect(getServerDocsUrl('remoteFeaturesOauth', 'en')).toBe('https://cchaha.ai/en/server/remote-features#oauth')
    expect(getServerDocsUrl('remoteFeaturesBrowserUse', 'kr')).toBe('https://cchaha.ai/en/server/remote-features#browser-use')
    expect(getServerDocsUrl('troubleshootingTimeout', 'zh')).toBe('https://cchaha.ai/server/troubleshooting#timeout')
    expect(getServerDocsUrl('troubleshootingAuth', 'en')).toBe('https://cchaha.ai/en/server/troubleshooting#auth')
    expect(getServerDocsUrl('troubleshootingWebsocket', 'en')).toBe('https://cchaha.ai/en/server/troubleshooting#websocket')
  })

  it('opens external docs via desktopHost.shell.open and falls back to window.open on error', async () => {
    const shellOpen = vi.fn().mockResolvedValue(undefined)
    const mockHost: DesktopHost = {
      ...browserHost,
      shell: {
        ...browserHost.shell,
        open: shellOpen,
      },
    }
    window.desktopHost = mockHost

    await openServerDocs('cloudVpsFirewall', 'zh')
    expect(shellOpen).toHaveBeenCalledWith('https://cchaha.ai/server/cloud-vps#firewall')

    shellOpen.mockRejectedValueOnce(new Error('shell unavailable'))
    const windowOpen = vi.spyOn(window, 'open').mockImplementation(() => null)
    await openExternalDocsUrl('https://cchaha.ai/en/server')
    expect(windowOpen).toHaveBeenCalledWith('https://cchaha.ai/en/server', '_blank', 'noopener,noreferrer')
  })

  it('rejects non-http(s) URLs in sanitizeExternalHttpUrl and openExternalHttpUrl without invoking shell or window.open', async () => {
    const shellOpen = vi.fn().mockResolvedValue(undefined)
    const windowOpen = vi.spyOn(window, 'open').mockImplementation(() => null)
    window.desktopHost = {
      ...browserHost,
      shell: {
        ...browserHost.shell,
        open: shellOpen,
      },
    }

    expect(sanitizeExternalHttpUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeExternalHttpUrl('mailto:user@example.com')).toBeNull()
    expect(sanitizeExternalHttpUrl('vscode://file/etc/passwd')).toBeNull()
    expect(sanitizeExternalHttpUrl('/api/sessions')).toBeNull()
    expect(sanitizeExternalHttpUrl('https://github.com/org/repo/runs/1')).toBe('https://github.com/org/repo/runs/1')

    await openExternalHttpUrl('javascript:alert(1)')
    await openExternalHttpUrl('mailto:user@example.com')
    await openExternalHttpUrl('vscode://evil/open')
    await openExternalDocsUrl('file:///etc/passwd')
    expect(shellOpen).not.toHaveBeenCalled()
    expect(windowOpen).not.toHaveBeenCalled()

    await openExternalHttpUrl('https://github.com/org/repo/pull/1')
    expect(shellOpen).toHaveBeenCalledWith('https://github.com/org/repo/pull/1')
  })
})
