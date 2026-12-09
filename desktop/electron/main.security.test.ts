import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ELECTRON_IPC_CHANNELS, type ElectronIpcChannel } from './ipc/channels'
import {
  isElectronIpcChannelAllowedForPetWindow,
  isElectronIpcChannelAllowedForUsageWidgetWindow,
} from './ipc/capabilities'
import {
  isSenderAllowedForLocalCapability,
  LOCAL_CAPABILITY_GUARDS,
  type LocalCapabilitySender,
} from './ipc/channelWindowGuards'
import {
  isServerProfilesSenderAllowed,
  serverProfilesChannelAccess,
} from './ipc/serverProfilesChannel'
import {
  configureLocalServerRequestAuth,
  configurePreviewSessionPermissions,
  createPreviewSessionPartition,
  isAllowlistedMainRendererMediaRequest,
} from './services/previewSession'
import {
  buildMainRendererCsp,
  configureMainRendererCsp,
  remoteCspNeedsReload,
} from './services/serverProfiles'
import { applyWorkspaceBrowserAttachPolicy } from './services/workspaceBrowserGuest'
import {
  WORKSPACE_BROWSER_INITIAL_SRC,
  WORKSPACE_BROWSER_PARTITION,
} from '../src/lib/workspace/browserGuestContract'

const desktopRoot = existsSync(path.resolve(process.cwd(), 'electron', 'main.ts'))
  ? process.cwd()
  : path.resolve(process.cwd(), 'desktop')
const mainSource = readFileSync(path.join(desktopRoot, 'electron', 'main.ts'), 'utf8')
const previewServiceSource = mainSource.slice(
  mainSource.indexOf('function getPreviewService()'),
  mainSource.indexOf('function getPetWindowController()'),
)
const mainWindowSource = mainSource.slice(
  mainSource.indexOf('function isAllowlistedWorkspaceWindowMediaRequest('),
  mainSource.indexOf('if (!acquireSingleInstanceLock'),
)
// The workspace browser is the app's *second* host for arbitrary remote pages,
// and it sits after the pet controller, so neither slice above covers it. It
// needs its own, or the boundary it relies on could be undone silently.
const workspaceBrowserServiceSource = mainSource.slice(
  mainSource.indexOf('function getWorkspaceBrowserService()'),
  mainSource.indexOf('function registerIpcHandlers('),
)

describe('Electron preview security boundary', () => {
  it('restricts public access management to the main desktop frame', () => {
    expect(mainSource).toContain("channel.startsWith('desktop:public-access:')")
    expect(mainSource).toContain('senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame')
  })

  it('does not give the pet preload the desktop master access token', () => {
    const petPreloadSource = readFileSync(path.join(desktopRoot, 'electron', 'pet-preload.ts'), 'utf8')

    expect(petPreloadSource).toContain('runtimeGetPetAccessToken')
    expect(petPreloadSource).not.toContain('runtimeGetLocalAccessToken')
    expect(mainSource).toContain('resolvePetServerAccess')
  })

  it('isolates the usage widget preload and session from the desktop master access token', () => {
    const widgetPreloadSource = readFileSync(
      path.join(desktopRoot, 'electron', 'usage-widget-preload.ts'),
      'utf8',
    )
    const widgetControllerSource = mainSource.slice(
      mainSource.indexOf('function getUsageWidgetWindowController()'),
      mainSource.indexOf('function getWorkspaceBrowserService()'),
    )

    expect(widgetPreloadSource).toContain('runtimeGetUsageWidgetAccessToken')
    expect(widgetPreloadSource).not.toContain('runtimeGetLocalAccessToken')
    expect(widgetControllerSource).toContain('usageWidgetPreloadPath()')
    expect(widgetControllerSource).toContain('configurePreviewSessionPermissions')
    expect(widgetControllerSource).toContain('resolveUsageWidgetServerAccess')
    expect(widgetControllerSource).not.toContain('resolveMainRendererServerAccess')
    // The widget is pinned to the local connection; it must never reach a
    // remote window's connection or the process-wide active profile.
    expect(widgetControllerSource).not.toContain('resolveWorkspaceWindowServerAccess')
    expect(widgetControllerSource).not.toContain('getActiveRemoteConnection')
  })

  it('uses a fresh in-memory session partition for every remote preview', () => {
    const firstPartition = createPreviewSessionPartition()
    const secondPartition = createPreviewSessionPartition()

    expect(firstPartition.startsWith('cc-haha-preview-')).toBe(true)
    expect(firstPartition.startsWith('persist:')).toBe(false)
    expect(secondPartition).not.toBe(firstPartition)
    expect(mainSource).toContain('partition: createPreviewSessionPartition()')
  })

  it('does not authenticate preview resources and only enables the main media allowlist', () => {
    expect(previewServiceSource).not.toContain('configureLocalServerRequestAuth')
    expect(previewServiceSource).not.toContain('resolveLocalServerAccess')
    expect(mainWindowSource).toContain('configureLocalServerRequestAuth')
    // The shared session sees every workspace window's traffic, so the token
    // and the media allowlist both have to resolve per requesting window.
    expect(mainWindowSource).toContain('isAllowlistedMainRendererMediaRequest')
    expect(mainWindowSource).toContain('resolveWorkspaceWindowServerAccess')
    expect(mainWindowSource).toContain('isAllowlistedWorkspaceWindowMediaRequest')
  })

  it('keeps the local access token away from the workspace browser', () => {
    // These pages load whatever the user types into an address bar. Attaching
    // the desktop's local token to their loopback requests would hand the local
    // API to any site they visit.
    // Matched as a *call*, not as a word: the source deliberately names the
    // helper in a comment explaining why it is absent, and a bare substring
    // check would read that explanation as the thing it forbids.
    expect(workspaceBrowserServiceSource).not.toMatch(/configureLocalServerRequestAuth\s*\(/)
    expect(workspaceBrowserServiceSource).not.toMatch(/resolveLocalServerAccess\s*\(/)
  })

  it('isolates the workspace browser from the renderer session', () => {
    // A shared *persistent* partition is deliberate — one browsing profile for
    // the user — but it must never be the renderer's own session, which is
    // where the local token is injected.
    expect(workspaceBrowserServiceSource).toContain('WORKSPACE_BROWSER_PARTITION')
    expect(workspaceBrowserServiceSource).not.toContain('defaultSession')
    expect(workspaceBrowserServiceSource).toContain('configurePreviewSessionPermissions')
  })

  it('locks workspace browser sandboxing on', () => {
    // Pages are `<webview>` guests now; their preferences are pinned by the
    // attach policy, which the main window must install.
    const preferences: Record<string, unknown> = { sandbox: false, contextIsolation: false, nodeIntegration: true }
    expect(applyWorkspaceBrowserAttachPolicy(preferences, {
      partition: WORKSPACE_BROWSER_PARTITION,
      src: WORKSPACE_BROWSER_INITIAL_SRC,
    }, { preload: '/preview-preload.cjs' })).toBe(true)
    expect(preferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false })
    expect(mainWindowSource).toContain('installWorkspaceBrowserGuestPolicy(window.webContents')
  })

  it('lets only the main window host workspace browser pages', () => {
    // The service keeps one parent window. Trace and pet windows load the same
    // preload, so without this a secondary window could adopt every page and
    // strand it as an unremovable child of the main window.
    const createHandler = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserCreate'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserNavigate'),
    )
    expect(createHandler).toContain('currentWindow(event) !== mainWindow')
  })

  it.each([
    ['open-target icon', 'GET', 'image', 'http://127.0.0.1:49321/api/open-targets/icons/cursor'],
    ['profile avatar', 'GET', 'image', 'http://127.0.0.1:49321/api/desktop-ui/preferences/profile/avatar?v=1'],
    ['path attachment', 'GET', 'image', 'http://127.0.0.1:49321/api/filesystem/file?path=%2Ftmp%2Fimage.png'],
    ['workspace image', 'GET', 'image', 'http://127.0.0.1:49321/preview-fs/session/image.png'],
    ['workspace video range', 'GET', 'media', 'http://127.0.0.1:49321/preview-fs/session/video.mp4'],
    ['local video range', 'GET', 'media', 'http://127.0.0.1:49321/local-file/Users/demo/video.mp4'],
    ['workspace audio range', 'GET', 'media', 'http://127.0.0.1:49321/preview-fs/session/plane-crash.wav'],
    ['local audio file', 'GET', 'media', 'http://127.0.0.1:49321/api/filesystem/file?path=%2Ftmp%2Fplane-crash.wav'],
  ])('allows the main renderer %s request', (_name, method, resourceType, url) => {
    expect(isAllowlistedMainRendererMediaRequest({
      method,
      resourceType,
      url,
      webContentsId: 42,
    }, 42)).toBe(true)
  })

  it('keeps the local access token away from the workspace browser', () => {
    // These pages load whatever the user types into an address bar. Attaching
    // the desktop's local token to their loopback requests would hand the local
    // API to any site they visit.
    // Matched as a *call*, not as a word: the source deliberately names the
    // helper in a comment explaining why it is absent, and a bare substring
    // check would read that explanation as the thing it forbids.
    expect(workspaceBrowserServiceSource).not.toMatch(/configureLocalServerRequestAuth\s*\(/)
    expect(workspaceBrowserServiceSource).not.toMatch(/resolveLocalServerAccess\s*\(/)
  })

  it('isolates the workspace browser from the renderer session', () => {
    // A shared *persistent* partition is deliberate — one browsing profile for
    // the user — but it must never be the renderer's own session, which is
    // where the local token is injected.
    expect(workspaceBrowserServiceSource).toContain('WORKSPACE_BROWSER_PARTITION')
    expect(workspaceBrowserServiceSource).not.toContain('defaultSession')
    expect(workspaceBrowserServiceSource).toContain('configurePreviewSessionPermissions')
  })

  it('locks workspace browser sandboxing on', () => {
    // Pages are `<webview>` guests now; their preferences are pinned by the
    // attach policy, which the main window must install.
    const preferences: Record<string, unknown> = { sandbox: false, contextIsolation: false, nodeIntegration: true }
    expect(applyWorkspaceBrowserAttachPolicy(preferences, {
      partition: WORKSPACE_BROWSER_PARTITION,
      src: WORKSPACE_BROWSER_INITIAL_SRC,
    }, { preload: '/preview-preload.cjs' })).toBe(true)
    expect(preferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false })
    expect(mainWindowSource).toContain('installWorkspaceBrowserGuestPolicy(window.webContents')
  })

  it('lets only the main window host workspace browser pages', () => {
    // The service keeps one parent window. Trace and pet windows load the same
    // preload, so without this a secondary window could adopt every page and
    // strand it as an unremovable child of the main window.
    const createHandler = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserCreate'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserNavigate'),
    )
    expect(createHandler).toContain('currentWindow(event) !== mainWindow')
  })

  it.each([
    ['privileged API image probe', 'GET', 'image', 'http://127.0.0.1:49321/api/sessions'],
    ['allowlisted path through fetch', 'GET', 'xhr', 'http://127.0.0.1:49321/api/open-targets/icons/cursor'],
    ['local-file through fetch', 'GET', 'xhr', 'http://127.0.0.1:49321/local-file/Users/demo/video.mp4'],
    ['allowlisted path with mutation', 'POST', 'image', 'http://127.0.0.1:49321/api/filesystem/file?path=%2Ftmp%2Fimage.png'],
  ])('rejects the main renderer %s request', (_name, method, resourceType, url) => {
    expect(isAllowlistedMainRendererMediaRequest({
      method,
      resourceType,
      url,
      webContentsId: 42,
    }, 42)).toBe(false)
  })

  it('rejects allowlisted media from another web contents in the default session', () => {
    expect(isAllowlistedMainRendererMediaRequest({
      method: 'GET',
      resourceType: 'image',
      url: 'http://127.0.0.1:49321/api/open-targets/icons/cursor',
      webContentsId: 99,
    }, 42)).toBe(false)
  })

  it('injects the desktop token only for allowlisted media and preserves range headers', () => {
    let beforeSendHeaders: ((details: {
      method: string
      resourceType: string
      url: string
      webContentsId: number
      requestHeaders: Record<string, string>
    }, callback: (response: { requestHeaders: Record<string, string> }) => void) => void) | undefined
    const webRequest = {
      onBeforeSendHeaders(handler: typeof beforeSendHeaders) {
        beforeSendHeaders = handler
      },
    }

    configureLocalServerRequestAuth(
      webRequest as never,
      () => ({
        serverUrl: 'http://127.0.0.1:49321',
        token: 'desktop-local-token',
      }),
      details => isAllowlistedMainRendererMediaRequest(details, 42),
    )

    const videoCallback = vi.fn()
    beforeSendHeaders?.({
      method: 'GET',
      resourceType: 'media',
      url: 'http://127.0.0.1:49321/preview-fs/session/video.mp4',
      webContentsId: 42,
      requestHeaders: { Accept: 'video/*', Range: 'bytes=0-1023' },
    }, videoCallback)
    expect(videoCallback).toHaveBeenCalledWith({
      requestHeaders: {
        Accept: 'video/*',
        Range: 'bytes=0-1023',
        Authorization: 'Bearer desktop-local-token',
      },
    })

    for (const details of [
      {
        method: 'GET',
        resourceType: 'image',
        url: 'http://127.0.0.1:49321/api/sessions',
        webContentsId: 42,
      },
      {
        method: 'GET',
        resourceType: 'xhr',
        url: 'http://127.0.0.1:49321/api/open-targets/icons/cursor',
        webContentsId: 42,
      },
      {
        method: 'GET',
        resourceType: 'image',
        url: 'https://example.com/api/open-targets/icons/cursor',
        webContentsId: 42,
      },
      {
        method: 'GET',
        resourceType: 'image',
        url: 'http://127.0.0.1:49321/api/open-targets/icons/cursor',
        webContentsId: 99,
      },
    ]) {
      const callback = vi.fn()
      beforeSendHeaders?.({
        ...details,
        requestHeaders: { Accept: '*/*' },
      }, callback)
      expect(callback).toHaveBeenCalledWith({
        requestHeaders: { Accept: '*/*' },
      })
    }
  })

  it('denies preview permission checks and requests by default', () => {
    const handlers: {
      check?: (...args: unknown[]) => boolean
      request?: (...args: unknown[]) => void
      beforeSendHeaders?: (...args: unknown[]) => void
    } = {}
    const session = {
      setPermissionCheckHandler(handler: (...args: unknown[]) => boolean) {
        handlers.check = handler
      },
      setPermissionRequestHandler(handler: (...args: unknown[]) => void) {
        handlers.request = handler
      },
      webRequest: {
        onBeforeSendHeaders(handler: (...args: unknown[]) => void) {
          handlers.beforeSendHeaders = handler
        },
      },
    }

    configurePreviewSessionPermissions(session as never)
    configureLocalServerRequestAuth(session.webRequest as never, () => ({
      serverUrl: 'http://127.0.0.1:49321',
      token: 'preview-local-token',
    }))

    expect(handlers.check?.()).toBe(false)
    const callback = (allowed: boolean) => expect(allowed).toBe(false)
    handlers.request?.(null, 'media', callback)
    expect(mainSource).toContain('configurePreviewSessionPermissions(view.webContents.session)')

    const localCallback = vi.fn()
    handlers.beforeSendHeaders?.({
      url: 'http://127.0.0.1:49321/preview-fs/session/index.css',
      requestHeaders: { Accept: 'text/css' },
    }, localCallback)
    expect(localCallback).toHaveBeenCalledWith({
      requestHeaders: {
        Accept: 'text/css',
        Authorization: 'Bearer preview-local-token',
      },
    })

    const remoteCallback = vi.fn()
    handlers.beforeSendHeaders?.({
      url: 'https://example.com/app.js',
      requestHeaders: { Accept: '*/*' },
    }, remoteCallback)
    expect(remoteCallback).toHaveBeenCalledWith({ requestHeaders: { Accept: '*/*' } })
  })

  it('restricts browser-use IPC to the main desktop frame and never exposes the bridge token to renderers', () => {
    expect(mainSource).toContain("channel.startsWith('desktop:browser-use:')")
    expect(mainSource).toContain('event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame')
    // Bridge initialization must stay outside getWorkspaceBrowserService() and never attach tokens to the guest partition.
    expect(workspaceBrowserServiceSource).not.toContain('ElectronBrowserBridge')
    expect(workspaceBrowserServiceSource).not.toContain('getBrowserBridgeToken')
    const preloadSource = readFileSync(path.join(desktopRoot, 'electron', 'preload.ts'), 'utf8')
    const channelsSource = readFileSync(path.join(desktopRoot, 'electron', 'ipc', 'channels.ts'), 'utf8')
    expect(preloadSource).not.toContain('browserBridgeToken')
    expect(channelsSource).not.toContain('browserBridgeToken')
    expect(channelsSource).not.toContain('BrowserBridgeToken')
  })

  it('restricts desktop:local-sync:* privileged IPC channels to the main desktop frame', () => {
    expect(mainSource).toContain("channel.startsWith('desktop:local-sync:')")
    expect(mainSource).toContain('Local config sync requires the main desktop frame')
  })

  it('gates the local terminal on the sending window connection, not on mainWindow', () => {
    // Terminal channels used to have no window check at all, so any window —
    // including a remote one — could spawn a process on this machine. The gate
    // has to read the sending window's own connection: gating on `mainWindow`
    // would lock out the local window after a rebind clears it.
    expect(mainSource).toContain('function requireLocalWorkspaceWindow(')
    expect(mainSource).toContain('requireWorkspaceWindowLocator(event)')
    expect(mainSource).toContain("if (connection?.mode !== 'local') {")

    const terminalHandlers = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.terminalSpawn'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.previewOpen'),
    )
    // Every terminal channel is guarded, and none of them falls back to mainWindow.
    for (const channel of [
      'terminalSpawn',
      'terminalWrite',
      'terminalResize',
      'terminalKill',
      'terminalGetBashPath',
      'terminalSetBashPath',
    ]) {
      expect(terminalHandlers).toContain(`ELECTRON_IPC_CHANNELS.${channel}`)
    }
    expect(terminalHandlers.match(/requireLocalWorkspaceWindow\(event, 'Local terminal'\)/g))
      .toHaveLength(6)
    expect(terminalHandlers).not.toContain('mainWindow')
  })

  it('gates native file dialogs and the preview view on the sending window connection', () => {
    // Both are local-only surfaces: a dialog enumerates this machine's
    // filesystem and the preview view is a singleton pinned to the local
    // environment, so a remote window must not host or drive either.
    const dialogHandlers = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.dialogOpen'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.updateCheck'),
    )
    expect(dialogHandlers).toContain("requireLocalWorkspaceWindow(event, 'Native file dialogs')")
    expect(dialogHandlers.match(/requireLocalWorkspaceWindow\(event, 'Native file dialogs'\)/g))
      .toHaveLength(2)

    const previewHandlers = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.previewOpen'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.workspaceBrowserCreate'),
    )
    expect(previewHandlers.match(/requireLocalWorkspaceWindow\(event, 'The preview view'\)/g))
      .toHaveLength(7)
  })

  it('keeps updater, application-mode and adapter control host-level', () => {
    // These act on the application itself — installing an update, restarting
    // it, tearing down sidecars — so they stay with the local window/owner
    // rather than following a window's connection.
    const hostLevelHandlers = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.updateCheck'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.notificationPermissionState'),
    )
    expect(hostLevelHandlers.match(/requireHostLevelWindow\(event, 'Updater control'\)/g))
      .toHaveLength(6)

    const appModeHandlers = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.appModeSet'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.zoomSet'),
    )
    expect(appModeHandlers).toContain("requireHostLevelWindow(event, 'Application mode settings')")
    expect(appModeHandlers).toContain("requireHostLevelWindow(event, 'Adapter sidecar control')")
    // The guard itself must compare against mainWindow, which ticket 05 clears
    // when a window is rebound to a remote environment.
    expect(mainSource).toContain('function requireHostLevelWindow(')
    expect(mainSource).toContain('senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame')
  })

  it('routes a notification click to the window that raised it', () => {
    // Clicking used to hardcode `mainWindow`, which is null once a window has
    // been rebound to a remote environment — the click did nothing at all.
    expect(mainSource).toContain('function notificationTargetWindow(')
    expect(mainSource).toContain('function readNotificationProfileId(')
    expect(mainSource).toContain('function withNotificationProfile(')
    expect(mainSource).not.toContain('function emitNotificationAction(payload: unknown) {\n  showMainWindow(mainWindow, app)')

    const emit = mainSource.slice(
      mainSource.indexOf('function emitNotificationAction('),
      mainSource.indexOf('function notificationTargetWindow('),
    )
    // The window is resolved first, then shown and sent to.
    expect(emit).toContain('const window = notificationTargetWindow(payload)')
    expect(emit).toContain('showMainWindow(window, app)')
    expect(emit).toContain('window.webContents.send(ELECTRON_EVENT_CHANNELS.notificationAction, payload)')
    expect(emit).not.toContain('mainWindow')

    // A hidden window is raised through the registry so its connection survives.
    const target = mainSource.slice(
      mainSource.indexOf('function notificationTargetWindow('),
      mainSource.indexOf('function readNotificationProfileId('),
    )
    expect(target).toContain('registry.showWindow(locator)')
    // An unresolvable payload falls back to the last focused workspace window.
    expect(target).toContain('return lastFocusedWorkspaceWindow()')

    // The payload is stamped on both send paths, so routing never depends on
    // the renderer having supplied a profile id.
    expect(mainSource).toContain('options: withNotificationProfile(event, payload)')
    expect(mainSource).toContain('options: withNotificationProfile(event, args)')
  })

  it('restricts desktop:host-tunnel:* IPC channels to the main desktop frame and wires reattach + dispose', () => {
    const channelsText = readFileSync(path.join(desktopRoot, 'electron', 'ipc', 'channels.ts'), 'utf8')
    expect(mainSource).toContain("channel.startsWith('desktop:host-tunnel:')")
    expect(mainSource).toContain('Host tunnel control requires the main desktop frame')
    expect(mainSource).toContain('hostTunnelManager.reattach(')
    expect(mainSource).toContain('await hostTunnelManager.dispose()')
    expect(channelsText).toContain("hostTunnelStart: 'desktop:host-tunnel:start'")
  })

  it('includes wss: and media https: in desktop/index.html baseline CSP and installs dynamic exact-origin CSP in mainWindow', () => {
    const indexHtml = readFileSync(path.join(desktopRoot, 'index.html'), 'utf8')
    const cspMatch = indexHtml.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)
    expect(cspMatch?.[1]).toBeTruthy()
    const metaCsp = cspMatch![1]!
    expect(metaCsp).toContain('connect-src')
    expect(metaCsp).toContain('wss:')
    expect(metaCsp).toMatch(/media-src[^;]*https:/)
    expect(mainWindowSource).toContain('configureMainRendererCsp(')
  })

  it('dynamically allows only exact LAN HTTP, Tailscale HTTP, and HTTPS/WSS remote server origins in main renderer CSP', () => {
    const baseline = buildMainRendererCsp([])
    expect(baseline).toContain("connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*")
    expect(baseline).toContain("media-src 'self' data: blob: https: http://127.0.0.1:* http://localhost:*")
    expect(baseline).not.toMatch(/connect-src[^;]*\shttp:(?:\s|;|$)/)
    expect(baseline).not.toMatch(/connect-src[^;]*\sws:(?:\s|;|$)/)
    expect(baseline).not.toContain('connect-src *')

    let headersHandler: ((
      details: {
        url: string
        resourceType: string
        webContentsId?: number
        responseHeaders?: Record<string, string[]>
      },
      callback: (response: { responseHeaders?: Record<string, string[]> }) => void,
    ) => void) | undefined
    const appliedHistory: string[][] = []
    let activeUrls: string[] = [
      'http://192.168.1.50:3456',
      'http://100.88.12.34:3456',
      'https://code.example.com/app',
    ]

    configureMainRendererCsp(
      {
        onHeadersReceived(listener) {
          headersHandler = listener
        },
      },
      {
        resolveAllowedRemoteUrls: () => activeUrls,
        isMainRendererDocument: (details) =>
          details.resourceType === 'mainFrame' && details.webContentsId === 7,
        onPolicyApplied: (origins) => appliedHistory.push(origins.httpOrigins),
      },
    )

    const mainCallback = vi.fn()
    headersHandler?.({
      url: 'http://localhost:1420/',
      resourceType: 'mainFrame',
      webContentsId: 7,
      responseHeaders: { 'content-security-policy': ["default-src 'none'"], 'X-Test': ['1'] },
    }, mainCallback)

    const updatedHeaders = mainCallback.mock.calls[0]?.[0]?.responseHeaders as Record<string, string[]>
    expect(updatedHeaders['X-Test']).toEqual(['1'])
    expect(updatedHeaders['content-security-policy']).toBeUndefined()
    const appliedCsp = updatedHeaders['Content-Security-Policy']?.[0] ?? ''
    // LAN HTTP + WS
    expect(appliedCsp).toContain('http://192.168.1.50:3456')
    expect(appliedCsp).toContain('ws://192.168.1.50:3456')
    // Tailscale HTTP + WS
    expect(appliedCsp).toContain('http://100.88.12.34:3456')
    expect(appliedCsp).toContain('ws://100.88.12.34:3456')
    // HTTPS/WSS domain (stripped subpath to exact origin)
    expect(appliedCsp).toContain('https://code.example.com')
    expect(appliedCsp).toContain('wss://code.example.com')
    expect(appliedCsp).not.toContain('https://code.example.com/app')
    // Never widens to arbitrary plaintext origins
    expect(appliedCsp).not.toContain('http://evil.example')
    expect(appliedCsp).not.toMatch(/connect-src[^;]*\shttp:(?:\s|;|$)/)
    expect(appliedCsp).not.toMatch(/img-src[^;]*\shttp:(?:\s|;|$)/)
    expect(appliedCsp).not.toMatch(/media-src[^;]*\shttp:(?:\s|;|$)/)
    expect(appliedHistory).toEqual([[
      'http://192.168.1.50:3456',
      'http://100.88.12.34:3456',
      'https://code.example.com',
    ]])

    // Non-mainFrame or other webContents responses are untouched
    activeUrls = ['http://10.0.0.9:3456']
    const subCallback = vi.fn()
    headersHandler?.({
      url: 'http://localhost:1420/assets/app.js',
      resourceType: 'script',
      webContentsId: 7,
      responseHeaders: { 'X-Keep': ['yes'] },
    }, subCallback)
    expect(subCallback).toHaveBeenCalledWith({ responseHeaders: { 'X-Keep': ['yes'] } })
  })

  it('scopes the renderer CSP to the union of open remote windows and never to saved profiles', () => {
    // A profile nobody has a window for must stay unreachable: the union is
    // read from the window registry, not from the saved profile list.
    expect(mainWindowSource).toContain('resolveAllowedRemoteUrls: () => openRemoteWindowServerUrls()')
    const union = mainSource.slice(
      mainSource.indexOf('function openRemoteWindowServerUrls()'),
      mainSource.indexOf('function toHostWindowSnapshot('),
    )
    expect(union).toContain("snapshot.mode !== 'remote'")
    expect(union).not.toContain('listRemoteServerUrls')
    expect(union).not.toContain('getActiveRemoteConnection')
    // The CSP handler must accept any workspace window's document, not one window.
    expect(mainWindowSource).toContain('isWorkspaceWindowWebContentsId(details.webContentsId)')
    expect(mainWindowSource).not.toContain('details.webContentsId === mainWindow?.webContents.id')
  })

  it('drops the process-wide active connection from every workspace-window resolver', () => {
    // Reading the global active profile would let one window authenticate
    // against another window's server.
    const resolver = mainSource.slice(
      mainSource.indexOf('function resolveWorkspaceWindowServerAccess('),
      mainSource.indexOf('function isAllowlistedWorkspaceWindowMediaRequest('),
    )
    expect(resolver).toContain('getConnection(parseWorkspaceWindowLocatorKey(key))')
    expect(resolver).not.toContain('getActiveRemoteConnection')
    expect(resolver).not.toContain('getActiveMode')

    // A request whose sender is not a registered workspace window gets nothing.
    expect(resolver).toContain('if (details.webContentsId === undefined) return null')
    expect(resolver).toContain('return null')

    // The per-window locator guard rejects auxiliary windows and subframes.
    const locatorGuard = mainSource.slice(
      mainSource.indexOf('function requireWorkspaceWindowLocator('),
      mainSource.indexOf('function registerHandler<'),
    )
    expect(locatorGuard).toContain('workspaceWindowLocatorFor(event)')
    expect(locatorGuard).toContain('event.senderFrame !== event.sender.mainFrame')
    expect(locatorGuard).toContain("throw new Error('Window-level server connections require a workspace window')")
  })

  it('keeps the pet and usage widget bootstraps on the local connection', () => {
    // Both run `initializeDesktopServerUrl`, which calls runtimeGetServerUrl and
    // runtimeGetLocalAccessToken. Those must resolve to the local service rather
    // than reject now that a workspace window reads its own registry entry.
    const runtimeHandlers = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.runtimeGetServerUrl'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.runtimeGetPetAccessToken'),
    )
    expect(runtimeHandlers).toContain('workspaceWindowLocatorFor(event)')
    expect(runtimeHandlers).toContain('if (!locator) return await getServerRuntime().getServerUrl()')
    expect(runtimeHandlers).toContain('resolveLocalServerAccess()?.token ?? null')
    // The window-level channels still reject a non-workspace caller outright.
    expect(runtimeHandlers).not.toContain('requireWorkspaceWindowLocator')
    expect(mainSource).toContain("throw new Error('Window-level server connections require a workspace window')")
  })

  it('keeps window-level connection IPC out of the pet and usage widget windows', () => {
    for (const channel of [
      ELECTRON_IPC_CHANNELS.serverWindowsOpen,
      ELECTRON_IPC_CHANNELS.serverWindowsGetOwnConnection,
      ELECTRON_IPC_CHANNELS.serverWindowsSwitchOwnConnection,
      ELECTRON_IPC_CHANNELS.serverWindowsList,
    ]) {
      expect(isElectronIpcChannelAllowedForPetWindow(channel)).toBe(false)
      expect(isElectronIpcChannelAllowedForUsageWidgetWindow(channel)).toBe(false)
    }
  })

  it('authenticates only the requesting window so one window cannot reach another server', () => {
    // Two windows share the default session, so the resolver receives the
    // request details and must key on the sending webContents.
    let beforeSendHeaders: ((details: {
      method: string
      resourceType: string
      url: string
      webContentsId: number
      requestHeaders: Record<string, string>
    }, callback: (response: { requestHeaders: Record<string, string> }) => void) => void) | undefined
    const webRequest = {
      onBeforeSendHeaders(handler: typeof beforeSendHeaders) {
        beforeSendHeaders = handler
      },
    }
    const connections = new Map<number, { serverUrl: string, token: string }>([
      [41, { serverUrl: 'http://127.0.0.1:49321', token: 'local-window-token' }],
      [42, { serverUrl: 'https://code.example.test', token: 'remote-window-token' }],
    ])

    configureLocalServerRequestAuth(
      webRequest as never,
      details => connections.get(details.webContentsId ?? -1) ?? null,
      () => true,
    )

    const send = (webContentsId: number, url: string) => {
      const callback = vi.fn()
      beforeSendHeaders?.({
        method: 'GET',
        resourceType: 'xhr',
        url,
        webContentsId,
        requestHeaders: { Accept: '*/*' },
      }, callback)
      return callback.mock.calls[0]?.[0]?.requestHeaders as Record<string, string>
    }

    expect(send(41, 'http://127.0.0.1:49321/api/sessions')['Authorization'])
      .toBe('Bearer local-window-token')
    expect(send(42, 'https://code.example.test/api/sessions')['Authorization'])
      .toBe('Bearer remote-window-token')
    // A window cannot borrow another window's token for a server it is not bound to.
    expect(send(41, 'https://code.example.test/api/sessions')['Authorization']).toBeUndefined()
    expect(send(42, 'http://127.0.0.1:49321/api/sessions')['Authorization']).toBeUndefined()
    // An unregistered sender is never authenticated.
    expect(send(99, 'http://127.0.0.1:49321/api/sessions')['Authorization']).toBeUndefined()
  })

  it('destroys a window whose profile was deleted and flags one whose profile changed', () => {
    // Both registry entry points existed but nothing called them, so deleting a
    // profile in use left its window showing a connection that no longer
    // resolves, and editing one left it on the old address and token.
    const deleteHandler = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.serverProfilesDelete'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.serverProfilesTestConnection'),
    )
    expect(deleteHandler).toContain('getServerWindowRegistry().handleProfileDeleted(id)')

    const saveHandler = mainSource.slice(
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.serverProfilesSave'),
      mainSource.indexOf('ELECTRON_IPC_CHANNELS.serverProfilesDelete'),
    )
    expect(saveHandler).toContain('getServerWindowRegistry().handleProfileUpdated(input.id)')
    // Only a change to the address or token can strand a window; renaming or
    // moving the default work directory must not raise a reconnect prompt.
    expect(saveHandler).toContain('saved.serverUrl !== previous.serverUrl || saved.token !== previous.token')
    expect(saveHandler).toContain("broadcastServerWindowsChanged({ type: 'needs-reconnect', window: flagged })")
  })

  it('keeps the tray menu derived from the windows that exist right now', () => {
    // A tray menu built once at startup would keep listing windows that have
    // since been destroyed and would not offer to stop a service that has
    // since started.
    expect(mainSource).toContain('readState: () => ({')
    expect(mainSource).toContain('getServerWindowRegistry().listSnapshots()')
    expect(mainSource).toContain('trayController?.refresh()')

    const traySource = readFileSync(path.join(desktopRoot, 'electron', 'services', 'tray.ts'), 'utf8')
    expect(traySource).toContain('export function buildTrayMenuTemplate(')
    expect(traySource).toContain('label: labels.openLocalWindow')
    expect(traySource).toContain('label: labels.remoteWindows')
    expect(traySource).toContain('label: labels.stopLocalService')
    expect(traySource).toContain('label: labels.quit')
  })

  it('confirms before the tray stops a busy local service', () => {
    // Stopping the local service ends running tasks and any active mobile
    // connection; the tray must not do that without the same confirmation the
    // environment switcher requires.
    const stop = mainSource.slice(
      mainSource.indexOf('async function stopLocalServiceFromTray()'),
      mainSource.indexOf('async function resolveWindowConnection('),
    )
    expect(stop).toContain('currentLocalRuntimeBusyState()')
    expect(stop).toContain('confirmTrayStopLocalService({')
    expect(stop).toContain('if (!proceed) return')
    expect(mainSource).toContain('void stopLocalServiceFromTray()')
  })

  it('opens the local window when the tray shows with no workspace window left', () => {
    // Closing a workspace window hides it and keeps its connection, so "no
    // window to show" is reachable and the user must be able to leave it.
    const focus = mainSource.slice(
      mainSource.indexOf('function focusLastWorkspaceWindow()'),
      mainSource.indexOf('function resolveHostLocale()'),
    )
    expect(focus).toContain('const window = lastFocusedWorkspaceWindow()')
    expect(focus).toContain('if (window) {')
    expect(focus).toContain('showMainWindow(window, app)')
    expect(focus).toContain("openWorkspaceWindow({ mode: 'local' })")
  })

  it('guards every local-machine pet and usage channel through one audience table', () => {
    // The table is the single place the audience is declared, and the host
    // reads it for every channel before running its handler.
    expect(mainSource).toContain('const localGuard = LOCAL_CAPABILITY_GUARDS.get(channel)')
    expect(mainSource).toContain('if (localGuard) enforceLocalCapabilityGuard(event, localGuard)')
    expect(mainSource).toContain('function enforceLocalCapabilityGuard(')
    expect(mainSource).toContain('isSenderAllowedForLocalCapability(guard, {')

    const expected = {
      [ELECTRON_IPC_CHANNELS.clipboardReadText]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.shellOpenPath]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.petsList]: 'local-workspace-or-pet',
      [ELECTRON_IPC_CHANNELS.petsCreateFromImage]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.petsCreateFromAtlas]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.petsPickSourceSheet]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.petsCreateFromAtlasBytes]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.petsOpenFolder]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.petsShow]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.petsHide]: 'local-workspace-or-pet',
      [ELECTRON_IPC_CHANNELS.petsDragWindow]: 'local-workspace-or-pet',
      [ELECTRON_IPC_CHANNELS.petsSetIgnoreMouseEvents]: 'local-workspace-or-pet',
      [ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions]: 'local-workspace-or-pet',
      [ELECTRON_IPC_CHANNELS.petsFocusMainWindow]: 'local-workspace-or-pet',
      [ELECTRON_IPC_CHANNELS.petsShowContextMenu]: 'local-workspace-or-pet',
      [ELECTRON_IPC_CHANNELS.petsFocusSession]: 'local-workspace-or-pet',
      [ELECTRON_IPC_CHANNELS.usageWidgetShow]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.usageWidgetHide]: 'local-workspace-or-usage',
      [ELECTRON_IPC_CHANNELS.usageWidgetToggle]: 'local-workspace',
      [ELECTRON_IPC_CHANNELS.usageWidgetSyncMenuBar]: 'local-workspace-or-usage',
      [ELECTRON_IPC_CHANNELS.usageWidgetSetCompact]: 'local-workspace-or-usage',
      [ELECTRON_IPC_CHANNELS.usageWidgetSetAlwaysOnTop]: 'local-workspace-or-usage',
      [ELECTRON_IPC_CHANNELS.usageWidgetSnapToTop]: 'local-workspace-or-usage',
      [ELECTRON_IPC_CHANNELS.usageWidgetDragWindow]: 'local-workspace-or-usage',
      [ELECTRON_IPC_CHANNELS.usageWidgetFocusMainWindow]: 'local-workspace-or-usage',
      [ELECTRON_IPC_CHANNELS.usageWidgetNotifyPreferencesChanged]: 'local-workspace-or-usage',
      [ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings]: 'local-workspace',
    } as const

    expect(LOCAL_CAPABILITY_GUARDS.size).toBe(Object.keys(expected).length)
    for (const [channel, audience] of Object.entries(expected)) {
      expect(LOCAL_CAPABILITY_GUARDS.get(channel as ElectronIpcChannel)?.audience)
        .toBe(audience)
    }
  })

  it('guards every registered pets and usage-widget channel so a new one cannot slip through', () => {
    // The size assertion above locks the table, not the handler set. Derive the
    // registered channels from main.ts and require every local companion channel
    // to be guarded, with only read-only theme access explicitly exempt.
    const registered = new Set(
      Array.from(mainSource.matchAll(/registerHandler\(\s*ELECTRON_IPC_CHANNELS\.(\w+)/g), match => match[1])
        .filter((name): name is string => typeof name === 'string'),
    )
    // Multi-line registrations must be captured too; a missing one would let a
    // future companion channel slip past this test.
    expect(registered.has('runtimeGetLocalAccessToken')).toBe(true)
    const allowedUnguarded = new Set(['usageWidgetGetTheme'])
    for (const name of registered) {
      const channel = ELECTRON_IPC_CHANNELS[name as keyof typeof ELECTRON_IPC_CHANNELS]
      if (typeof channel !== 'string') continue
      const isCompanionChannel =
        channel.startsWith('desktop:pets:') || channel.startsWith('desktop:usage-widget:')
      if (!isCompanionChannel || allowedUnguarded.has(name)) continue
      expect(
        LOCAL_CAPABILITY_GUARDS.has(channel as ElectronIpcChannel),
        `${name} (${channel}) must have an audience guard`,
      ).toBe(true)
    }
    // Guard entries must point at channels that are actually registered.
    const registeredChannels = new Set<string>(
      Array.from(registered)
        .map(name => ELECTRON_IPC_CHANNELS[name as keyof typeof ELECTRON_IPC_CHANNELS] as string | undefined)
        .filter((channel): channel is string => typeof channel === 'string'),
    )
    for (const channel of LOCAL_CAPABILITY_GUARDS.keys()) {
      expect(registeredChannels.has(channel), `${channel} is guarded but never registered`).toBe(true)
    }
    expect(LOCAL_CAPABILITY_GUARDS.has(ELECTRON_IPC_CHANNELS.clipboardReadText)).toBe(true)
    expect(LOCAL_CAPABILITY_GUARDS.has(ELECTRON_IPC_CHANNELS.shellOpenPath)).toBe(true)
  })

  it.each([
    ['clipboardReadText', 'local-workspace'],
    ['shellOpenPath', 'local-workspace'],
    ['petsList', 'local-workspace-or-pet'],
    ['petsCreateFromImage', 'local-workspace'],
    ['petsCreateFromAtlas', 'local-workspace'],
    ['petsPickSourceSheet', 'local-workspace'],
    ['petsCreateFromAtlasBytes', 'local-workspace'],
    ['petsOpenFolder', 'local-workspace'],
    ['petsShow', 'local-workspace'],
    ['petsHide', 'local-workspace-or-pet'],
    ['petsDragWindow', 'local-workspace-or-pet'],
    ['petsSetIgnoreMouseEvents', 'local-workspace-or-pet'],
    ['petsSetInteractiveRegions', 'local-workspace-or-pet'],
    ['petsFocusMainWindow', 'local-workspace-or-pet'],
    ['petsShowContextMenu', 'local-workspace-or-pet'],
    ['petsFocusSession', 'local-workspace-or-pet'],
    ['usageWidgetShow', 'local-workspace'],
    ['usageWidgetHide', 'local-workspace-or-usage'],
    ['usageWidgetToggle', 'local-workspace'],
    ['usageWidgetSyncMenuBar', 'local-workspace-or-usage'],
    ['usageWidgetSetCompact', 'local-workspace-or-usage'],
    ['usageWidgetSetAlwaysOnTop', 'local-workspace-or-usage'],
    ['usageWidgetSnapToTop', 'local-workspace-or-usage'],
    ['usageWidgetDragWindow', 'local-workspace-or-usage'],
    ['usageWidgetFocusMainWindow', 'local-workspace-or-usage'],
    ['usageWidgetNotifyPreferencesChanged', 'local-workspace-or-usage'],
    ['usageWidgetOpenSettings', 'local-workspace'],
  ] as const)('allows %s only for its declared audience', (channelName, audience) => {
    const guard = LOCAL_CAPABILITY_GUARDS.get(
      ELECTRON_IPC_CHANNELS[channelName as keyof typeof ELECTRON_IPC_CHANNELS],
    )
    expect(guard?.audience).toBe(audience)

    const sender = (overrides: Partial<LocalCapabilitySender>): LocalCapabilitySender => ({
      isMainFrame: true,
      isPetWindow: false,
      isUsageWidgetWindow: false,
      workspaceConnectionMode: null,
      ...overrides,
    })

    // The local workspace window always passes.
    expect(isSenderAllowedForLocalCapability(guard!, sender({ workspaceConnectionMode: 'local' }))).toBe(true)
    // A remote workspace window never does, even if it claims to be a companion.
    expect(isSenderAllowedForLocalCapability(guard!, sender({ workspaceConnectionMode: 'remote' }))).toBe(false)
    // Subframes are never trusted.
    expect(isSenderAllowedForLocalCapability(guard!, sender({
      isMainFrame: false,
      workspaceConnectionMode: 'local',
    }))).toBe(false)
    // An unknown window (e.g. Theme DIY) matches neither workspace nor companion.
    expect(isSenderAllowedForLocalCapability(guard!, sender({}))).toBe(false)

    expect(isSenderAllowedForLocalCapability(guard!, sender({ isPetWindow: true })))
      .toBe(audience === 'local-workspace-or-pet')
    expect(isSenderAllowedForLocalCapability(guard!, sender({ isUsageWidgetWindow: true })))
      .toBe(audience === 'local-workspace-or-usage')
  })

  it('declares the remote origin CSP reload for both growth and shrink', () => {
    // A document keeps the CSP it loaded under, so an origin that disappears
    // when its last window closes must trigger the same reload as a new one.
    // Only plaintext, non-loopback origins depend on the exact-origin list.
    const lan = 'http://192.168.1.50:3456'
    const tailscale = 'http://100.88.12.34:3456'
    expect(remoteCspNeedsReload(null, [lan])).toBe(false)
    expect(remoteCspNeedsReload(new Set(), [])).toBe(false)
    expect(remoteCspNeedsReload(new Set(), [lan])).toBe(true)
    expect(remoteCspNeedsReload(new Set([lan]), [])).toBe(true)
    expect(remoteCspNeedsReload(new Set([lan]), [tailscale])).toBe(true)
    // Duplicates and ordering do not count as a change.
    expect(remoteCspNeedsReload(
      new Set([lan, tailscale]),
      [tailscale, lan, lan],
    )).toBe(false)
    // HTTPS and loopback are already in the baseline policy, so they never
    // force a reload of every other window.
    expect(remoteCspNeedsReload(new Set(), ['https://code.example.com'])).toBe(false)
    expect(remoteCspNeedsReload(new Set(['https://code.example.com']), [])).toBe(false)
    expect(remoteCspNeedsReload(new Set(), ['http://127.0.0.1:3456'])).toBe(false)

    // Destroying a remote window and changing a window's connection both
    // recompute the union; opening one does not, since it loads fresh.
    expect(mainSource).toContain("change.type === 'window-destroyed' || change.type === 'connection-changed'")
    expect(mainSource).toContain('reloadWorkspaceWindowsForRemoteCsp()')

    const reload = mainSource.slice(
      mainSource.indexOf('function reloadWorkspaceWindowsForRemoteCsp('),
      mainSource.indexOf('function parseLoopbackUrlPort('),
    )
    expect(reload).toContain('openRemoteWindowServerUrls()')
    expect(reload).toContain('remoteCspNeedsReload(appliedMainRendererCspHttpOrigins, nextUrls)')
    // Only windows that still exist are reloaded.
    expect(reload).toContain('for (const window of liveWorkspaceWindows())')
    expect(reload).not.toContain('webContents.loadURL')
  })

  it('lets every workspace window read the profile list but keeps mutations on mainWindow', () => {
    // The list carries only token previews and every window renders a switcher,
    // so a remote window must be able to read it. Save/delete/switch still edit
    // this machine and stay behind `mainWindow`.
    expect(mainSource).toContain('const profilesAccess = serverProfilesChannelAccess(channel)')
    expect(mainSource).toContain('isServerProfilesSenderAllowed(profilesAccess, {')
    expect(mainSource).toContain('Server profile management requires the main desktop window')
    expect(mainSource).toContain('Server profile state requires a workspace window frame')

    expect(serverProfilesChannelAccess(ELECTRON_IPC_CHANNELS.serverProfilesGetState))
      .toBe('workspace-read')
    for (const channel of [
      ELECTRON_IPC_CHANNELS.serverProfilesSave,
      ELECTRON_IPC_CHANNELS.serverProfilesDelete,
      ELECTRON_IPC_CHANNELS.serverProfilesTestConnection,
      ELECTRON_IPC_CHANNELS.serverProfilesClaimPairing,
      ELECTRON_IPC_CHANNELS.serverProfilesSwitch,
      ELECTRON_IPC_CHANNELS.serverProfilesStopLocalSidecar,
    ]) {
      expect(serverProfilesChannelAccess(channel)).toBe('main-window')
    }
    expect(serverProfilesChannelAccess(ELECTRON_IPC_CHANNELS.petsList)).toBeNull()

    const localMainWindow = { isMainFrame: true, isWorkspaceWindow: true, isMainWindow: true }
    const remoteWorkspace = { isMainFrame: true, isWorkspaceWindow: true, isMainWindow: false }
    const subframe = { isMainFrame: false, isWorkspaceWindow: true, isMainWindow: false }
    const auxiliary = { isMainFrame: true, isWorkspaceWindow: false, isMainWindow: false }

    // Any workspace window's main frame may read the list, a remote one included.
    expect(isServerProfilesSenderAllowed('workspace-read', remoteWorkspace)).toBe(true)
    expect(isServerProfilesSenderAllowed('workspace-read', localMainWindow)).toBe(true)
    // Subframes and auxiliary windows (pet/usage) may not.
    expect(isServerProfilesSenderAllowed('workspace-read', subframe)).toBe(false)
    expect(isServerProfilesSenderAllowed('workspace-read', auxiliary)).toBe(false)

    // Every mutation stays with the local main window.
    for (const channel of [
      ELECTRON_IPC_CHANNELS.serverProfilesSave,
      ELECTRON_IPC_CHANNELS.serverProfilesDelete,
      ELECTRON_IPC_CHANNELS.serverProfilesSwitch,
      ELECTRON_IPC_CHANNELS.serverProfilesStopLocalSidecar,
    ]) {
      const access = serverProfilesChannelAccess(channel)!
      expect(isServerProfilesSenderAllowed(access, remoteWorkspace)).toBe(false)
      expect(isServerProfilesSenderAllowed(access, localMainWindow)).toBe(true)
      expect(isServerProfilesSenderAllowed(access, subframe)).toBe(false)
    }

    // With no local window, the tray still offers one to reach those mutations.
    const trayInstall = mainSource.slice(
      mainSource.indexOf('trayController = await installTray({'),
      mainSource.indexOf('scheduleNotificationSmoke({'),
    )
    expect(trayInstall).toContain('openLocalWindow: () =>')
    expect(trayInstall).toContain("openWorkspaceWindow({ mode: 'local' })")
  })
})
