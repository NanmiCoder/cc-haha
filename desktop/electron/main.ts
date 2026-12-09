import { PublicAccessManager, readPublicAccessControlResponse } from './services/publicAccess'
import { createAttachmentPreviewDataUrl } from './services/attachmentPreview'
import { HostTunnelManager } from './services/hostTunnel'
import { createPublicAccessDiagnosticWriter } from './services/publicAccessDiagnostics'
import { configureP2PSessionPermissions, P2P_PARTITION, p2pEndpointUrl, p2pHostWanted, P2PTerminator } from './services/p2pTerminator'
import type {
  DesktopHostTunnelStartInput,
  DesktopHostTunnelStatus,
  DesktopLaunchAtLoginOptions,
  DesktopPublicAccessConfiguration,
  DesktopPublicAccessStatus,
  LocalRuntimeBusyState,
  ServerConnectionTestInput,
  ServerPairingClaimInput,
  ServerProfileSaveInput,
  ServerProfilesState,
  ServerSwitchOptions,
  ServerSwitchResult,
  ServerWindowBusyPolicy,
  ServerWindowConnection,
  ServerWindowLocator,
  ServerWindowOpenResult,
  ServerWindowSnapshot,
  ServerWindowStateChange,
} from '../src/lib/desktopHost/types'
import { LOCAL_SERVER_PROFILE_ID } from '../src/lib/desktopHost/serverProfileConfiguration'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, powerSaveBlocker, safeStorage, screen, session, systemPreferences, WebContentsView, webContents } from 'electron'
import { autoUpdater } from 'electron-updater'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { ELECTRON_EVENT_CHANNELS, ELECTRON_INTERNAL_CHANNELS, ELECTRON_IPC_CHANNELS, type ElectronIpcChannel } from './ipc/channels'
import {
  isElectronIpcChannel,
  isElectronIpcChannelAllowedForPetWindow,
  isElectronIpcChannelAllowedForUsageWidgetWindow,
  validateElectronIpcPayload,
} from './ipc/capabilities'
import {
  isSenderAllowedForLocalCapability,
  LOCAL_CAPABILITY_GUARDS,
  type LocalCapabilityGuard,
} from './ipc/channelWindowGuards'
import {
  isServerProfilesSenderAllowed,
  serverProfilesChannelAccess,
} from './ipc/serverProfilesChannel'
import { ElectronServerRuntime } from './services/serverRuntime'
import {
  ServerProfileManager,
  configureMainRendererCsp,
  remoteCspNeedsReload,
} from './services/serverProfiles'
import {
  readLocalProvidersForSync,
  readLocalSkillUploadBundle,
  scanLocalConfigInventory,
} from './services/localConfigSync'
import { OAuthLocalRelayManager } from './services/oauthLocalRelay'
import { DataMigration } from './services/dataMigration'
import { areStorageWritesFrozen, setStorageWritesFrozen } from './services/storageMaintenance'
import { resolveRelocatedAttachmentPath } from '../../src/utils/storageRelocations'
import { appendHostDiagnostic, electronHostDiagnosticsFile, sanitizeHostDiagnostic } from './services/sidecarManager'
import { openDialog, saveDialog } from './services/dialogs'
import { openExternalUrl, openSystemPath, openSystemSettingsUrl, showSystemItemInFolder } from './services/shell'
import {
  notificationPermissionState,
  requestNotificationPermission,
  sendDesktopNotification,
} from './services/notifications'
import { createNotificationBadge } from './services/notificationBadge'
import { installApplicationMenu, installRendererContextMenu } from './services/menu'
import { saveWorkspaceBrowserPdf } from './services/workspaceBrowserPdf'
import { workspaceBrowserMenuPosition } from './services/workspaceBrowserMenu'
import type { WorkspaceBrowserMenuOptions } from '../src/lib/desktopHost/types'
import { acquireSingleInstanceLock } from './services/singleInstance'
import { confirmTrayStopLocalService, installTray, installUsageMenuBarTray, shouldInstallTray, TRAY_LABELS, type TrayController } from './services/tray'
import { ElectronUpdaterService, updaterSessionProxyConfig } from './services/updater'
import { createUpdateSmokeUpdaterFromEnv } from './services/updateSmoke'
import { ElectronTerminalService, type TerminalSpawnInput } from './services/terminal'
import { ElectronPreviewService, type PreviewBounds } from './services/preview'
import {
  ElectronBrowserBridge,
  type BrowserUseCursorArrivedPayload,
  type BrowserUseTabReadyPayload,
  type BrowserUseUserActionPayload,
} from './services/browserUseBridge'
import {
  ElectronWorkspaceBrowserService,
  WORKSPACE_BROWSER_PARTITION,
  type WorkspaceBrowserCaptureKind,
  type WorkspaceBrowserCreateOptions,
  type WorkspaceBrowserFindOptions,
  type WorkspaceBrowserWebContentsLike,
} from './services/workspaceBrowser'
import {
  installWorkspaceBrowserGuestPolicy,
  resolveWorkspaceBrowserGuest,
} from './services/workspaceBrowserGuest'
import {
  configureLocalServerRequestAuth,
  configurePreviewSessionPermissions,
  createPreviewSessionPartition,
  isAllowlistedMainRendererMediaRequest,
  type PreviewLocalAccess,
} from './services/previewSession'
import {
  applyStartupPortableMode,
  clearAppManagedPortableEnv,
  getAppMode,
  setAppMode,
} from './services/appMode'
import { installMacOsChromiumKeychainPromptGuard } from './services/keychain'
import { installStdioWriteFailureGuards } from './services/stdioGuards'
import { applyWindowsAppUserModelId, applyWindowsTaskbarIdentity, resolveWindowsWindowIcon } from './services/appIdentity'
import { installMainWindowNavigationGuards, installPreviewNavigationGuards } from './services/navigationGuards'
import { installPreviewCleanupOnRendererNavigation } from './services/previewLifecycle'
import { logNotificationSmokeRendererAck, scheduleNotificationSmoke } from './services/notificationSmoke'
import { normalizeZoomFactor } from './services/zoom'
import {
  applyAppliedAppearance,
  isAppliedAppearance,
  readAppearanceState,
  startupWindowBackground,
  type AppliedAppearance,
} from './services/nativeAppearance'
import { createRendererUrlMatcher, installMicrophonePermissions } from './services/microphonePermissions'
import { resolveRendererEntry } from './services/rendererEntry'
import { installRendererLifecycle, showRendererRecoveryFailure } from './services/rendererLifecycle'
import type { IdlePowerSettings } from '../src/lib/idlePower'
import { IdlePowerService, readIdlePowerActivity } from './services/idlePower'
import { createIdlePowerHost, installIdlePowerLifecycle } from './services/idlePowerHost'
import { installPreventSleepLifecycle, PreventSleepService, readPreventSleepActivity } from './services/preventSleep'
import { applyLaunchAtLoginSettings, readLaunchAtLoginStatus, relaunchArgsWithoutHidden, shouldStartHiddenAtLogin } from './services/launchAtLogin'
import { writeWindowSmokeSnapshot } from './services/windowSmoke'
import {
  PetWindowController,
  readPetWindowPosition,
  writePetWindowPosition,
  type PetWindowDragPayload,
} from './services/petWindow'
import {
  UsageWidgetWindowController,
  readUsageWidgetWindowState,
  writeUsageWidgetWindowState,
  type UsageWidgetWindowDragPayload,
} from './services/usageWidgetWindow'
import {
  readLocalePreference,
  writeLocalePreference,
} from './services/localePreference'
import { resolveSupportedLocale, type Locale } from '../src/i18n/locale'
import {
  createCustomPetCatalogLoader,
  createCustomPetFromAtlas,
  createCustomPetFromAtlasBytes,
  createCustomPetFromImage,
  ensureCustomPetsRoot,
  getPetPackageErrorCode,
  loadCustomPets,
  readCustomPetSourceImage,
} from './services/pets'
import {
  installFullScreenKey,
  installMacosWindowButtonsSync,
  installWorkspaceWindowLifecycle,
  readWorkspaceWindowState,
  refreshWindowsDragHitTest,
  saveWorkspaceWindowState,
  showMainWindow,
  syncMacosWindowButtons,
  windowChromeOptionsForPlatform,
  windowOptionsFromState,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
} from './services/windows'
import {
  ServerWindowRegistry,
  type ServerWindowHandle,
  type ServerWindowSnapshot as RegistryWindowSnapshot,
  type ServerWindowStateChange as RegistryWindowStateChange,
} from './services/serverWindowRegistry'
import {
  parseWorkspaceWindowLocatorKey,
  workspaceWindowLocatorKey,
} from './services/windowLocatorKey'

let mainWindow: BrowserWindow | null = null
let themeDiyWindow: BrowserWindow | null = null
/**
 * Every live workspace window, keyed by the registry's own locator key. The
 * registry owns window bookkeeping; this map only lets the host find a native
 * window again when it has to send it something.
 */
const workspaceWindows = new Map<string, BrowserWindow>()
/**
 * Each workspace window's current locator, held beside the native window so a
 * rebind can update it. The handlers installed at creation time captured this
 * holder rather than a locator value, so they follow the window to its new
 * environment instead of acting on the one it left.
 */
const workspaceWindowLocators = new Map<BrowserWindow, { locator: ServerWindowLocator }>()
let serverWindowRegistry: ServerWindowRegistry | null = null
/** The workspace window the user last focused; the tray and second launch come back to it. */
let lastFocusedWorkspaceWindowKey: string | null = null
let setNotificationBadge: ReturnType<typeof createNotificationBadge> | undefined
let serverRuntime: ElectronServerRuntime | null = null
let serverProfileManager: ServerProfileManager | null = null
let appliedMainRendererCspHttpOrigins: Set<string> | null = null
let dataMigration: DataMigration | null = null
const hostOperations = new Set<Promise<unknown>>()
let publicAccessManager: PublicAccessManager | null = null
let hostTunnelManager: HostTunnelManager | null = null
/** The WebRTC endpoint phones upgrade to; runs only while remote access is wanted (see p2pHostWanted). */
let p2pTerminator: P2PTerminator | null = null
let p2pSessionConfigured = false
let updaterService: ElectronUpdaterService | null = null
let terminalService: ElectronTerminalService | null = null
let previewService: ElectronPreviewService | null = null
let workspaceBrowserService: ElectronWorkspaceBrowserService | null = null
let browserUseBridge: ElectronBrowserBridge | null = null
let workspaceBrowserSessionConfigured = false
let workspaceRendererSessionConfigured = false
let petWindowController: PetWindowController | null = null
let usageWidgetWindowController: UsageWidgetWindowController | null = null
let usageMenuBarTrayController: TrayController | null = null
let isQuitting = false
let quitCleanupStarted = false
let quitCleanupFinished = false
let initialHiddenLaunchConsumed = false
let trayController: TrayController | null = null

function relaunchApp() {
  app.relaunch({ args: relaunchArgsWithoutHidden(process.argv) })
}
let idlePowerRendererGeneration = 0
let idlePowerService: IdlePowerService | null = null
let idlePowerInitialization: Promise<IdlePowerService> | null = null
async function getIdlePowerService(): Promise<IdlePowerService> {
  const rendererGeneration = idlePowerRendererGeneration
  idlePowerInitialization ??= createIdlePowerHost({
    app, blocker: powerSaveBlocker, monitor: powerMonitor, screen, NotificationClass: Notification,
    locale: () => readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages()),
    readActivity: signal => {
      if (isQuitting || dataMigration?.running || areStorageWritesFrozen()) throw new Error('Desktop is unavailable')
      return readIdlePowerActivity(resolveLocalServerAccess(), signal)
    },
    onChange: state => {
      if (isQuitting) return
      // WebContents is destroyed before its owning window during shutdown.
      // stop() still emits so live renderers can clear a cancelled countdown.
      for (const window of liveWorkspaceWindows()) {
        window.webContents.send(ELECTRON_EVENT_CHANNELS.powerIdleActionState, state)
      }
    },
  }).then(service => { idlePowerService = service; return service }).catch(error => { idlePowerInitialization = null; throw error })
  const service = await idlePowerInitialization
  if (isQuitting) { service.dispose(); throw new Error('Application is quitting') }
  if (rendererGeneration !== idlePowerRendererGeneration) { service.stop(); throw new Error('Desktop window changed') }
  service.start()
  return service
}
const preventSleepService = new PreventSleepService({
  blocker: powerSaveBlocker,
  readActivity: signal => readPreventSleepActivity(resolveLocalServerAccess(), signal),
  onError: () => console.warn('[desktop] failed to refresh prevent-sleep activity'),
  beforeIdleRelease: () => idlePowerService?.prepareIdleHandoff(),
})

// Must run before anything logs: a Finder/Dock launch inherits unreadable
// stdio, and an unguarded write failure there surfaces as a crash dialog.
installStdioWriteFailureGuards()
installMacOsChromiumKeychainPromptGuard(app)

function appRoot() {
  return app.isPackaged ? app.getAppPath() : process.cwd()
}

function unpackedRoot() {
  const root = appRoot()
  return app.isPackaged ? root.replace(/\.asar$/, '.asar.unpacked') : root
}

function preloadPath() {
  return path.join(appRoot(), 'electron-dist', 'preload.cjs')
}

function previewPreloadPath() {
  return path.join(appRoot(), 'electron-dist', 'preview-preload.cjs')
}

function petPreloadPath() {
  return path.join(appRoot(), 'electron-dist', 'pet-preload.cjs')
}

function usageWidgetPreloadPath() {
  return path.join(appRoot(), 'electron-dist', 'usage-widget-preload.cjs')
}

function p2pHostScriptPath() {
  return path.join(appRoot(), 'electron-dist', 'p2p-host.js')
}

function previewAgentPath() {
  return path.join(appRoot(), 'src-tauri', 'resources', 'preview-agent.js')
}

function rendererEntry() {
  return resolveRendererEntry({
    isPackaged: app.isPackaged,
    appRoot: appRoot(),
    env: process.env,
  })
}

/**
 * Last appearance the renderer reported, kept in memory so the OS-flip watcher
 * does not have to re-read the cache file (and race with its own write).
 * Seeded from disk on first use because the renderer has not reported yet.
 */
let lastAppliedAppearance: AppliedAppearance | null = null

function currentAppearance(): AppliedAppearance | null {
  if (!lastAppliedAppearance) lastAppliedAppearance = readAppearanceState(app)
  return lastAppliedAppearance
}

/**
 * The renderer keeps its theme in localStorage, which the main process cannot
 * read, so the last applied appearance is replayed from cache to pick the
 * pre-paint window background. First launch falls back to the OS setting.
 *
 * `shouldUseDarkColors` is the true OS setting here because `themeSource` is
 * never pinned — see services/nativeAppearance.ts.
 */
function resolveStartupWindowBackground(): string {
  return startupWindowBackground(currentAppearance(), nativeTheme.shouldUseDarkColors)
}

function resolveAppliedUsageWidgetTheme(): 'white' | 'dark' {
  const current = currentAppearance()
  if (!current) return nativeTheme.shouldUseDarkColors ? 'dark' : 'white'
  const isDark = current.followSystem ? nativeTheme.shouldUseDarkColors : current.isDark
  return isDark ? 'dark' : 'white'
}

function syncUsageWidgetTheme(
  target: BrowserWindow | null = usageWidgetWindowController?.getWindow() ?? null,
) {
  if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return
  target.webContents.send(
    ELECTRON_EVENT_CHANNELS.usageWidgetThemeChanged,
    resolveAppliedUsageWidgetTheme(),
  )
}

/**
 * While the user follows the OS, repaint window backgrounds the moment the OS
 * flips instead of waiting for the renderer to notice and report back — that
 * round-trip is visible as a flash of the old color when resizing.
 */
function installSystemAppearanceWatch() {
  nativeTheme.on('updated', () => {
    const current = currentAppearance()
    if (current && !current.followSystem) return
    const background = startupWindowBackground(current, nativeTheme.shouldUseDarkColors)
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setBackgroundColor(background)
    syncUsageWidgetTheme()
  })
}

async function loadRendererEntry(
  window: BrowserWindow,
  query?: Record<string, string>,
) {
  const entry = rendererEntry()
  if (/^https?:\/\//.test(entry)) {
    const url = new URL(entry)
    for (const [key, value] of Object.entries(query ?? {})) {
      url.searchParams.set(key, value)
    }
    await window.loadURL(url.toString())
  } else {
    await window.loadFile(entry, query ? { query } : undefined)
  }
}

function getServerRuntime(): ElectronServerRuntime {
  serverRuntime ??= new ElectronServerRuntime({
    onServerUnavailable: () => {
      void publicAccessManager?.serverUnavailable()
      broadcastServerProfileChanged()
    },
    onServerReady: () => {
      void publicAccessManager?.serverChanged()
      const activePort = parseLoopbackUrlPort(serverRuntime?.getActiveServerUrl())
      if (activePort && hostTunnelManager?.getStatus().running) {
        void hostTunnelManager.reattach(activePort).catch(() => {})
      }
      void p2pTerminator?.refresh()
      broadcastServerProfileChanged()
    },
    desktopRoot: unpackedRoot(),
    appRoot: appRoot(),
    h5DistDir: path.join(unpackedRoot(), 'dist'),
    diagnosticsFile: electronHostDiagnosticsFile(process.env),
    resolveSystemProxy: (url) => session.defaultSession.resolveProxy(url),
    resolveBrowserBridgeUrl: () => getBrowserUseBridge().start(),
  })
  return serverRuntime
}

function getServerProfileManager(): ServerProfileManager {
  serverProfileManager ??= new ServerProfileManager({
    directory: path.join(getAppMode(app).activeConfigDir ?? app.getPath('userData'), 'cc-haha'),
    cipher: {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (encrypted) => safeStorage.decryptString(encrypted),
    },
  })
  return serverProfileManager
}

function isLocalSidecarRunning(): boolean {
  return Boolean(serverRuntime?.getActiveServerUrl())
}

function currentServerProfilesState(): ServerProfilesState {
  return getServerProfileManager().getState(isLocalSidecarRunning())
}

function liveWorkspaceWindows(): BrowserWindow[] {
  const windows: BrowserWindow[] = []
  for (const window of workspaceWindows.values()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue
    windows.push(window)
  }
  return windows
}

/** Sends an event to every workspace window, since each one resolves its own connection. */
function broadcastToWorkspaceWindows(channel: string, payload?: unknown) {
  for (const window of liveWorkspaceWindows()) {
    window.webContents.send(channel, payload)
  }
}

/** The workspace window the user last focused, falling back to any live one. */
function lastFocusedWorkspaceWindow(): BrowserWindow | null {
  if (lastFocusedWorkspaceWindowKey) {
    const last = workspaceWindows.get(lastFocusedWorkspaceWindowKey)
    if (last && !last.isDestroyed()) return last
  }
  return liveWorkspaceWindows()[0] ?? null
}

/**
 * The tray "show" action. It comes back to the workspace window the user last
 * focused, and when every workspace window is closed or hidden it opens the
 * local window instead — closing a window hides it and keeps its connection,
 * so "nothing to show" is a state the user can reach and must be able to leave.
 */
function focusLastWorkspaceWindow() {
  const window = lastFocusedWorkspaceWindow()
  if (window) {
    showMainWindow(window, app)
    return
  }
  void openWorkspaceWindow({ mode: 'local' })
    .then(() => { broadcastServerProfileChanged() })
    .catch(error => console.error('[desktop] failed to open the local window', error))
}

/** The locale the native menus and tray render in. */
function resolveHostLocale(): Locale {
  return readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages())
}

function broadcastServerProfileChanged() {
  if (isQuitting) return
  let state: ServerProfilesState
  try {
    state = currentServerProfilesState()
  } catch {
    return
  }
  broadcastToWorkspaceWindows(ELECTRON_EVENT_CHANNELS.serverProfileChanged, state)
}

async function handleSwitchServerProfile(options: ServerSwitchOptions): Promise<ServerSwitchResult> {
  const manager = getServerProfileManager()
  const targetId = options.profileId
  const policy = options.localSidecarPolicy ?? 'auto'

  if (targetId === LOCAL_SERVER_PROFILE_ID) {
    // Persist the switch back to Local before awaiting sidecar startup so the
    // user is never trapped on an unreachable remote profile if they reload or
    // the local sidecar takes a moment to boot.
    manager.setActiveProfileId(LOCAL_SERVER_PROFILE_ID)
    broadcastServerProfileChanged()
    const serverUrl = await getServerRuntime().getServerUrl()
    const state = manager.getState(true)
    broadcastServerProfileChanged()
    return {
      status: 'switched',
      state,
      serverUrl,
      authToken: getServerRuntime().getLocalAccessToken(),
    }
  }

  const remote = manager.getRemoteConnectionById(targetId)
  if (!remote) {
    throw new Error(`Unknown server profile: ${targetId}`)
  }

  const localUrl = serverRuntime?.getActiveServerUrl() ?? null
  if (localUrl && policy !== 'keep') {
    const publicState = publicAccessManager?.getStatus().state ?? 'disabled'
    const hostTunnelStatus = hostTunnelManager?.getStatus()
    const publicAccessActive =
      publicState === 'connecting' ||
      publicState === 'online' ||
      publicState === 'reconnecting' ||
      Boolean(hostTunnelStatus?.running || hostTunnelStatus?.starting)
    const preview = await getServerRuntime()
      .getMigrationPreview()
      .catch(() => ({ activeTasks: 0, externalProcesses: 0 }))
    const activeTasks = preview.activeTasks

    if (policy === 'auto' && (publicAccessActive || activeTasks > 0)) {
      return {
        status: 'confirm_local_busy',
        busy: {
          localRunning: true,
          activeTasks,
          publicAccessActive,
        },
      }
    }

    await publicAccessManager?.stop().catch(() => {})
    await hostTunnelManager?.stop().catch(() => {})
    await serverRuntime?.stopAllAndWait()
  }

  manager.setActiveProfileId(targetId)
  const state = manager.getState(isLocalSidecarRunning())
  broadcastServerProfileChanged()
  reloadWorkspaceWindowsForRemoteCsp(remote.serverUrl)

  return {
    status: 'switched',
    state,
    serverUrl: remote.serverUrl,
    authToken: remote.token,
  }
}

/**
 * Reloads the live workspace windows when the set of allowed remote origins no
 * longer matches the CSP their documents were loaded under.
 *
 * A document keeps the policy it was loaded with. Growing the set is handled
 * when the window that needs the new origin loads (or reloads after a rebind);
 * shrinking it otherwise leaves a closed remote profile reachable from every
 * other window until that document is reloaded, so destroy/connection changes
 * call this to re-apply the shrunken union. Only windows that still exist are
 * reloaded — one that is being destroyed has already left `liveWorkspaceWindows`.
 *
 * `extraServerUrl` covers the process-wide profile switch, which has no window
 * of its own yet.
 */
function reloadWorkspaceWindowsForRemoteCsp(extraServerUrl?: string) {
  if (isQuitting) return
  if (!appliedMainRendererCspHttpOrigins) return
  const nextUrls = openRemoteWindowServerUrls()
  if (extraServerUrl) nextUrls.push(extraServerUrl)
  if (!remoteCspNeedsReload(appliedMainRendererCspHttpOrigins, nextUrls)) return
  setImmediate(() => {
    for (const window of liveWorkspaceWindows()) {
      window.webContents.reload()
    }
  })
}

function parseLoopbackUrlPort(rawUrl: string | null | undefined): number | null {
  if (!rawUrl) return null
  try {
    const parsed = new URL(rawUrl)
    const port = parsed.port ? Number(parsed.port) : (parsed.protocol === 'https:' ? 443 : 80)
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : null
  } catch {
    return null
  }
}

function collectInternalLoopbackPorts() {
  const blockedPorts: number[] = []
  const bridgePort = parseLoopbackUrlPort(browserUseBridge?.getUrl())
  if (bridgePort) blockedPorts.push(bridgePort)
  const proxyPort = parseLoopbackUrlPort(serverRuntime?.getSystemProxyBridgeUrl())
  if (proxyPort) blockedPorts.push(proxyPort)
  return {
    serverPort: parseLoopbackUrlPort(serverRuntime?.getActiveServerUrl()),
    blockedPorts,
  }
}

function getBrowserUseBridge(): ElectronBrowserBridge {
  if (browserUseBridge) return browserUseBridge
  const browserService = getWorkspaceBrowserService()
  const bridge = new ElectronBrowserBridge({
    token: getServerRuntime().getBrowserBridgeToken(),
    workspaceBrowser: browserService,
    emitToRenderer: event => {
      const window = mainWindow
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return false
      window.webContents.send(ELECTRON_EVENT_CHANNELS.browserUseEvent, event)
      return true
    },
    isRendererVisible: () => Boolean(
      mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized(),
    ),
    restartAdapters: (target) => getServerRuntime().restartAdaptersSidecars(target),
  })
  browserService.setCdpEventHandler(event => bridge.pushCdpEvent(event))
  browserUseBridge = bridge
  return bridge
}

function getDataMigration() {
  dataMigration ??= new DataMigration(app, {
    preview: () => getServerRuntime().getMigrationPreview(),
    async quiesce() {
      await Promise.allSettled([...hostOperations])
      for (const [key, window] of workspaceWindows) {
        if (window.isDestroyed()) continue
        saveWorkspaceWindowState(app, window, parseWorkspaceWindowLocatorKey(key))
      }
      petWindowController?.dispose()
      petWindowController = null
      usageWidgetWindowController?.dispose()
      usageWidgetWindowController = null
      if (themeDiyWindow && !themeDiyWindow.isDestroyed()) themeDiyWindow.destroy()
      themeDiyWindow = null
      await p2pTerminator?.dispose()
      await publicAccessManager?.dispose()
      publicAccessManager = null
      await hostTunnelManager?.dispose()
      hostTunnelManager = null
      setStorageWritesFrozen(true)
      await getServerRuntime().quiesceForMigration()
    },
    async resume() {
      setStorageWritesFrozen(false)
      await getServerRuntime().resumeAfterMigration()
      await getPublicAccessManager().restore().catch(() => {})
    },
    restart() {
      isQuitting = true
      relaunchApp()
      app.quit()
    },
    progress(status) {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send(ELECTRON_EVENT_CHANNELS.migrationProgress, status)
      }
    },
  })
  return dataMigration
}

/**
 * The hidden P2P window is an auxiliary window fixed to the local environment.
 *
 * It reaches only `getServerRuntime()` — the local sidecar — and is authorized
 * by its own per-launch endpoint token, never the local API token. It never
 * reads a window's connection, so no remote window can pull it onto a remote
 * server or drive it: its lifecycle follows the host-level public-access
 * status, which only the local window/owner can change.
 */
function getP2PTerminator() {
  p2pTerminator ??= new P2PTerminator({
    createWindow: options => {
      if (!p2pSessionConfigured) {
        configureP2PSessionPermissions(session.fromPartition(P2P_PARTITION))
        p2pSessionConfigured = true
      }
      return new BrowserWindow(options)
    },
    hostScript: () => readFileSync(p2pHostScriptPath(), 'utf8'),
    endpoint: () => {
      const runtime = getServerRuntime()
      const serverUrl = runtime.getActiveServerUrl()
      // The hidden window gets only its own endpoint capability, never the local API token.
      return serverUrl ? p2pEndpointUrl(serverUrl, runtime.getP2PEndpointToken()) : null
    },
  })
  return p2pTerminator
}

/** What the settings page reads: the connection, plus the direct-connection host's own state. */
function publicAccessStatus(status: DesktopPublicAccessStatus): DesktopPublicAccessStatus {
  return { ...status, p2pState: p2pTerminator?.state ?? 'off' }
}

function getPublicAccessManager() {
  if (publicAccessManager) return publicAccessManager
  let queue: Promise<unknown> = Promise.resolve()
  publicAccessManager = new PublicAccessManager({
    desktopRoot: unpackedRoot(),
    onDiagnostic: createPublicAccessDiagnosticWriter(electronHostDiagnosticsFile(process.env)),
    onState: status => { void getP2PTerminator().update(p2pHostWanted(status)) },
    powerSaveBlocker,
    directory: path.join(getAppMode(app).activeConfigDir ?? app.getPath('userData'), 'cc-haha', 'public-access'),
    backend: {
      request<T>(route: string, method: string, body?: unknown, context?: { attemptId: string }): Promise<T> {
        const operation = queue.catch(() => {}).then(async () => {
          const runtime = getServerRuntime()
          // Never boot the sidecar merely to disable an already stopped tunnel.
          const serverUrl = runtime.getActiveServerUrl()
          if (!serverUrl) throw new Error('Server unavailable')
          const response = await fetch(`${serverUrl}/api/public-access${route}`, {
            method,
            headers: { Authorization: `Bearer ${runtime.getLocalAccessToken()}`, 'Content-Type': 'application/json',
              ...(context ? { 'X-CC-Haha-Connection-Attempt': context.attemptId } : {}) },
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: AbortSignal.timeout(10_000),
          })
          return await readPublicAccessControlResponse<T>(response)
        })
        queue = operation
        return operation
      },
    },
  })
  return publicAccessManager
}

function broadcastHostTunnelStatus(status: DesktopHostTunnelStatus) {
  if (isQuitting) return
  broadcastToWorkspaceWindows(ELECTRON_EVENT_CHANNELS.hostTunnelStatusChanged, status)
}

function getHostTunnelManager(): HostTunnelManager {
  hostTunnelManager ??= new HostTunnelManager({
    desktopRoot: unpackedRoot(),
    powerSaveBlocker,
    onState: broadcastHostTunnelStatus,
    resolveProxy: async () => {
      const runtime = getServerRuntime()
      const serverUrl = runtime.getActiveServerUrl()
      if (!serverUrl) return null
      try {
        const res = await fetch(`${serverUrl}/api/public-access/network`, {
          method: 'GET',
          headers: { Authorization: `Bearer ${runtime.getLocalAccessToken()}` },
          signal: AbortSignal.timeout(5_000),
        })
        if (!res.ok) return null
        const body = await res.json().catch(() => null) as { proxyUrl?: unknown } | null
        return typeof body?.proxyUrl === 'string' && body.proxyUrl.trim() ? body.proxyUrl.trim() : null
      } catch {
        return null
      }
    },
  })
  return hostTunnelManager
}

/**
 * The local connection, for the auxiliary windows and the idle/prevent-sleep
 * probes that are pinned to the local environment. It never reads the process
 * wide active profile, so a remote window cannot pull it into its own traffic.
 */
function resolveLocalServerAccess(): PreviewLocalAccess | null {
  const runtime = getServerRuntime()
  const serverUrl = runtime.getActiveServerUrl()
  return serverUrl
    ? { serverUrl, token: runtime.getLocalAccessToken() }
    : null
}

function resolvePetServerAccess(): PreviewLocalAccess | null {
  const runtime = getServerRuntime()
  const serverUrl = runtime.getActiveServerUrl()
  return serverUrl
    ? { serverUrl, token: runtime.getPetAccessToken() }
    : null
}

function resolveUsageWidgetServerAccess(): PreviewLocalAccess | null {
  const runtime = getServerRuntime()
  const serverUrl = runtime.getActiveServerUrl()
  return serverUrl
    ? { serverUrl, token: runtime.getUsageWidgetAccessToken() }
    : null
}

/**
 * Resolves the connection of the workspace window that owns a request, from
 * the registry entry bound to it. A request whose sender is not a registered
 * workspace window gets no token at all, so one window can never authenticate
 * against another window's server.
 */
function resolveWorkspaceWindowServerAccess(
  details: { webContentsId?: number },
): PreviewLocalAccess | null {
  if (details.webContentsId === undefined) return null
  for (const [key, window] of workspaceWindows) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue
    if (window.webContents.id !== details.webContentsId) continue
    const connection = getServerWindowRegistry().getConnection(parseWorkspaceWindowLocatorKey(key))
    return connection?.serverUrl && connection.authToken
      ? { serverUrl: connection.serverUrl, token: connection.authToken }
      : null
  }
  return null
}

function getUpdaterService() {
  const smokeUpdater = createUpdateSmokeUpdaterFromEnv(process.env)
  const diagnosticsFile = electronHostDiagnosticsFile(process.env)
  updaterService ??= new ElectronUpdaterService(smokeUpdater ?? autoUpdater, {
    async apply(proxy) {
      // Update traffic runs on electron-updater's own session partition;
      // configuring app/defaultSession proxies never reaches it.
      await autoUpdater.netSession.setProxy(updaterSessionProxyConfig(proxy))
    },
  }, {
    updateConfigPath: !smokeUpdater && app.isPackaged ? path.join(process.resourcesPath, 'app-update.yml') : undefined,
    log: message => {
      if (diagnosticsFile) appendHostDiagnostic(diagnosticsFile, `[updater] ${message}`)
    },
  })
  return updaterService
}

function nodePtyRuntimeCacheDir() {
  if (!app.isPackaged || process.platform !== 'darwin') return undefined
  return path.join(app.getPath('userData'), 'native', `node-pty-${process.platform}-${process.arch}-${app.getVersion()}`)
}

function getTerminalService() {
  terminalService ??= new ElectronTerminalService({
    app,
    nodePtySourceDir: app.isPackaged ? path.join(unpackedRoot(), 'node_modules', 'node-pty') : undefined,
    nodePtyCacheDir: nodePtyRuntimeCacheDir(),
  })
  return terminalService
}

function getPreviewService() {
  previewService ??= new ElectronPreviewService({
    previewScriptPath: previewAgentPath(),
    resolveScaleFactor: parent => {
      const bounds = parent.getBounds?.()
      return bounds ? screen.getDisplayMatching(bounds).scaleFactor : 1
    },
    createView: () => {
      const view = new WebContentsView({
        webPreferences: {
          preload: previewPreloadPath(),
          partition: createPreviewSessionPartition(),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      })
      configurePreviewSessionPermissions(view.webContents.session)
      installPreviewNavigationGuards(view.webContents, { openExternal: openExternalUrl })
      return view
    },
  })
  return previewService
}

function getPetWindowController() {
  petWindowController ??= new PetWindowController({
    createWindow: options => new BrowserWindow(options),
    getCursorScreenPoint: () => screen.getCursorScreenPoint(),
    getCurrentWorkArea: () => screen.getDisplayNearestPoint(
      screen.getCursorScreenPoint(),
    ).workArea,
    getWorkAreaForPoint: point => screen.getDisplayNearestPoint(point).workArea,
    preloadPath: petPreloadPath(),
    platform: process.platform,
    readPosition: () => readPetWindowPosition(process.env, app.getPath('home')),
    writePosition: position => writePetWindowPosition(position, process.env, app.getPath('home')),
    onCreated: (window) => {
      configurePreviewSessionPermissions(window.webContents.session)
      configureLocalServerRequestAuth(
        window.webContents.session.webRequest,
        resolvePetServerAccess,
      )
      installMainWindowNavigationGuards(window.webContents, { openExternal: openExternalUrl })
    },
    load: window => loadRendererEntry(window, { petWindow: '1' }),
    onPanelPlacementChanged: (window, placement) => {
      if (window.isDestroyed()) return
      window.webContents.send(ELECTRON_EVENT_CHANNELS.petPanelPlacementChanged, placement)
    },
  })
  return petWindowController
}

function getUsageWidgetWindowController() {
  usageWidgetWindowController ??= new UsageWidgetWindowController({
    createWindow: options => new BrowserWindow(options),
    getCursorScreenPoint: () => screen.getCursorScreenPoint(),
    getCurrentWorkArea: () => screen.getDisplayNearestPoint(
      screen.getCursorScreenPoint(),
    ).workArea,
    getWorkAreaForPoint: point => screen.getDisplayNearestPoint(point).workArea,
    preloadPath: usageWidgetPreloadPath(),
    platform: process.platform,
    readState: () => readUsageWidgetWindowState(process.env, app.getPath('home')),
    writeState: state => writeUsageWidgetWindowState(state, process.env, app.getPath('home')),
    onCreated: (window) => {
      configurePreviewSessionPermissions(window.webContents.session)
      configureLocalServerRequestAuth(
        window.webContents.session.webRequest,
        resolveUsageWidgetServerAccess,
      )
      installMainWindowNavigationGuards(window.webContents, { openExternal: openExternalUrl })
      window.webContents.on('did-finish-load', () => {
        syncUsageWidgetTheme(window)
      })
    },
    load: window => loadRendererEntry(window, { usageWidgetWindow: '1' }),
    onVisibilityChanged: (visible) => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
        mainWindow.webContents.send(ELECTRON_EVENT_CHANNELS.usageWidgetVisibilityChanged, visible)
      }
    },
  })
  return usageWidgetWindowController
}

type UsageMenuBarSyncPayload = { enabled: boolean; title?: string; tooltip?: string }
let pendingUsageMenuBarSync: UsageMenuBarSyncPayload | null = null
let usageMenuBarSyncLoop: Promise<void> | null = null

async function applyUsageMenuBarSync(payload: UsageMenuBarSyncPayload) {
  if (process.platform === 'darwin') {
    if (!payload.enabled) {
      usageMenuBarTrayController?.dispose()
      usageMenuBarTrayController = null
      return
    }
    if (!usageMenuBarTrayController) {
      const created = await installUsageMenuBarTray({
        app,
        desktopRoot: appRoot(),
        toggleUsageWidget: () => {
          void getUsageWidgetWindowController().toggle()
        },
        showMain: () => showMainWindow(mainWindow, app),
        quit: () => {
          isQuitting = true
          app.quit()
        },
      }).catch((error) => {
        console.error('[desktop] failed to create macOS usage menu bar tray', error)
        return null
      })
      if (isQuitting || pendingUsageMenuBarSync?.enabled === false) {
        created?.dispose()
        return
      }
      usageMenuBarTrayController = created
    }
    usageMenuBarTrayController?.setUsageSummary({
      title: payload.title ?? '',
      tooltip: payload.tooltip,
    })
    return
  }

  // On Windows/Linux, update the existing system tray tooltip cleanly.
  if (payload.enabled) {
    trayController?.setUsageSummary({ tooltip: payload.tooltip })
  } else {
    trayController?.setUsageSummary({})
  }
}

function syncUsageMenuBar(payload: UsageMenuBarSyncPayload): Promise<void> {
  pendingUsageMenuBarSync = payload
  if (!usageMenuBarSyncLoop) {
    usageMenuBarSyncLoop = (async () => {
      while (pendingUsageMenuBarSync) {
        const next = pendingUsageMenuBarSync
        pendingUsageMenuBarSync = null
        await applyUsageMenuBarSync(next)
      }
    })().finally(() => {
      usageMenuBarSyncLoop = null
      if (pendingUsageMenuBarSync) {
        const next = pendingUsageMenuBarSync
        pendingUsageMenuBarSync = null
        void syncUsageMenuBar(next)
      }
    })
  }
  return usageMenuBarSyncLoop
}

function broadcastUsageWidgetPreferencesChanged(sender?: BrowserWindow | null) {
  for (const target of [mainWindow, usageWidgetWindowController?.getWindow() ?? null]) {
    if (!target || target === sender || target.isDestroyed() || target.webContents.isDestroyed()) {
      continue
    }
    target.webContents.send(ELECTRON_EVENT_CHANNELS.usageWidgetPreferencesChanged)
  }
}

const loadCustomPetCatalog = createCustomPetCatalogLoader(() => loadCustomPets({
    inspectImageSize: ({ data }) => nativeImage.createFromBuffer(data).getSize(),
  }))

function workspaceBrowserDownloadsDir() {
  return app.getPath('downloads')
}

function getWorkspaceBrowserService() {
  workspaceBrowserService ??= new ElectronWorkspaceBrowserService({
    previewScriptPath: previewAgentPath(),
    menuFactory: template => {
      const window = mainWindow
      if (!window || window.isDestroyed()) throw new Error('Workspace browser menu requires a live main window')
      const menu = Menu.buildFromTemplate(template)
      return {
        popup: options => menu.popup({ ...options, window }),
        closePopup: () => { if (!window.isDestroyed()) menu.closePopup(window) },
      }
    },
    emit: event => {
      mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.workspaceBrowserEvent, event)
    },
    getAppZoomFactor: () => (
      mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()
        ? mainWindow.webContents.getZoomFactor()
        : 1
    ),
    getInternalPorts: () => collectInternalLoopbackPorts(),
    getProcessMetrics: () => app.getAppMetrics(),
    getHostProcessId: () => (
      mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()
        ? mainWindow.webContents.getOSProcessId()
        : null
    ),
    onDiagnostic: message => appendHostDiagnostic(electronHostDiagnosticsFile(process.env), message),
    writePdf: async ({ data, filename }) => {
      return saveWorkspaceBrowserPdf(data, async () => {
        if (!mainWindow || mainWindow.isDestroyed()) return null
        const result = await dialog.showSaveDialog(mainWindow, {
          defaultPath: path.join(workspaceBrowserDownloadsDir(), filename),
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
        })
        return result.canceled ? null : result.filePath ?? null
      })
    },
    // Pages are `<webview>` guests the renderer creates; their preferences are
    // fixed by `installWorkspaceBrowserGuestPolicy` on the main window. The id
    // the renderer reports is only adopted if it names one of those guests.
    resolveGuest: webContentsId => resolveWorkspaceBrowserGuest<Electron.WebContents>(webContentsId, {
      fromId: id => webContents.fromId(id),
      host: mainWindow?.webContents,
      session: workspaceBrowserSession(),
    }) as WorkspaceBrowserWebContentsLike,
  })
  return workspaceBrowserService
}

/**
 * One shared persistent partition for every workspace page: a login in one
 * tab has to still be there in the next one. Per-tab partitions would turn
 * every new tab into a fresh, logged-out browser.
 */
function workspaceBrowserSession() {
  const browserSession = session.fromPartition(WORKSPACE_BROWSER_PARTITION)
  // Same boundary as the singleton preview: OS permissions are denied, and
  // `configureLocalServerRequestAuth` is deliberately NOT installed here.
  // These pages render arbitrary remote sites, so attaching the desktop's
  // local access token to their loopback requests would hand any visited
  // site the local API.
  if (!workspaceBrowserSessionConfigured) {
    workspaceBrowserSessionConfigured = true
    configurePreviewSessionPermissions(browserSession)
  }
  return browserSession
}

async function listCustomPets() {
  const { pets, errors } = await loadCustomPetCatalog()
  return { pets, errors }
}

function focusPetSession(sessionId: string) {
  showMainWindow(mainWindow, app)
  mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.petNavigateSession, sessionId)
}

function currentWindow(event: Electron.IpcMainInvokeEvent) {
  const window = BrowserWindow.fromWebContents(event.sender)
  if (!window) throw new Error('No BrowserWindow for Electron IPC event')
  return window
}

/**
 * The registry locator of the workspace window that sent an IPC call. Auxiliary
 * windows (pet, usage widget, Theme DIY) and any window the registry does not
 * hold are rejected, so a window can only ever act on its own connection.
 */
function requireWorkspaceWindowLocator(event: Electron.IpcMainInvokeEvent): ServerWindowLocator {
  const locator = workspaceWindowLocatorFor(event)
  if (!locator) throw new Error('Window-level server connections require a workspace window')
  return locator
}

/** The same lookup without the rejection, for callers that fall back to local. */
function workspaceWindowLocatorFor(event: Electron.IpcMainInvokeEvent): ServerWindowLocator | null {
  const senderWindow = BrowserWindow.fromWebContents(event.sender)
  if (!senderWindow || event.senderFrame !== event.sender.mainFrame) return null
  for (const [key, window] of workspaceWindows) {
    if (window !== senderWindow || window.isDestroyed()) continue
    return parseWorkspaceWindowLocatorKey(key)
  }
  return null
}

/**
 * The terminal spawns processes on this machine, so it is a local capability.
 *
 * The gate is the *sending window's own connection*, not `mainWindow`: a remote
 * window must never reach the local terminal, and the local window must keep it
 * even after a rebind leaves `mainWindow` null. Windows the registry does not
 * hold (auxiliary windows, subframes) are rejected outright by the locator
 * lookup rather than being trusted as local.
 */
function requireLocalWorkspaceWindow(event: Electron.IpcMainInvokeEvent, capability: string): void {
  const locator = requireWorkspaceWindowLocator(event)
  const connection = getServerWindowRegistry().getConnection(locator)
  if (connection?.mode !== 'local') {
    throw new Error(`${capability} requires a window connected to the local server`)
  }
}

/**
 * Enforces the audience of a channel that acts on this machine.
 *
 * The rule is a pure function so the tests can enumerate the channel table; the
 * host only supplies the sender's facts. The pet and usage widgets are allowed
 * on the channels they drive themselves, but a remote workspace window matches
 * neither and is rejected.
 */
function enforceLocalCapabilityGuard(
  event: Electron.IpcMainInvokeEvent,
  guard: LocalCapabilityGuard,
): void {
  const senderWindow = BrowserWindow.fromWebContents(event.sender)
  const locator = workspaceWindowLocatorFor(event)
  const allowed = isSenderAllowedForLocalCapability(guard, {
    isMainFrame: event.senderFrame === event.sender.mainFrame,
    isPetWindow: Boolean(senderWindow && petWindowController?.owns(senderWindow)),
    isUsageWidgetWindow: Boolean(senderWindow && usageWidgetWindowController?.owns(senderWindow)),
    workspaceConnectionMode: locator
      ? getServerWindowRegistry().getConnection(locator)?.mode ?? null
      : null,
  })
  if (!allowed) {
    throw new Error(`${guard.capability} requires a local workspace or companion window`)
  }
}

/**
 * Host-level capabilities act on this machine's application itself — updating
 * it, restarting it, tearing down its sidecars — so they stay with the local
 * window/owner rather than following a window's connection.
 *
 * `mainWindow` is that authorization identity: ticket 05 clears it when the
 * window it names is rebound to a remote environment and never hands it to a
 * remote window, so a remote window cannot reach these channels at all.
 */
function requireHostLevelWindow(event: Electron.IpcMainInvokeEvent, capability: string): void {
  const senderWindow = BrowserWindow.fromWebContents(event.sender)
  if (!mainWindow || senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame) {
    throw new Error(`${capability} requires the main desktop window`)
  }
}

function registerHandler<T>(
  channel: ElectronIpcChannel,
  handler: (event: Electron.IpcMainInvokeEvent, payload: unknown) => T | Promise<T>,
) {
  ipcMain.handle(channel, async (event, payload) => {
    if (!isElectronIpcChannel(channel) || !validateElectronIpcPayload(channel, payload)) {
      throw new Error(`Invalid Electron IPC payload for ${channel}`)
    }
    const localGuard = LOCAL_CAPABILITY_GUARDS.get(channel)
    if (localGuard) enforceLocalCapabilityGuard(event, localGuard)
    const senderWindow = BrowserWindow.fromWebContents(event.sender)
    if (channel.startsWith('desktop:server-windows:') && event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Window-level server connections require a workspace window frame')
    }
    if (channel.startsWith('desktop:power:') && (senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame || isQuitting)) {
      throw new Error('Power settings require the main desktop window')
    }
    const migrationControl = channel.startsWith('desktop:app-mode:migration:')
    if (migrationControl && (senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('Data migration requires the main desktop window')
    }
    if ((dataMigration?.running || areStorageWritesFrozen()) && !migrationControl && channel !== ELECTRON_IPC_CHANNELS.shellOpenPath) {
      throw new Error('Data migration is in progress')
    }
    // Profile management edits this machine's saved connections, so those
    // channels stay with `mainWindow` rather than following a window's
    // connection. The read-only state query is the exception: every workspace
    // window needs the profile list (with token previews only) to render its
    // switcher, including after ticket 05 clears `mainWindow` on a rebind.
    // Subframes and auxiliary windows are still rejected for both.
    const profilesAccess = serverProfilesChannelAccess(channel)
    if (profilesAccess) {
      const allowed = isServerProfilesSenderAllowed(profilesAccess, {
        isMainFrame: event.senderFrame === event.sender.mainFrame,
        isWorkspaceWindow: workspaceWindowLocatorFor(event) !== null,
        isMainWindow: Boolean(senderWindow && senderWindow === mainWindow),
      })
      if (!allowed) {
        throw new Error(profilesAccess === 'workspace-read'
          ? 'Server profile state requires a workspace window frame'
          : 'Server profile management requires the main desktop window')
      }
    }
    if (channel.startsWith('desktop:public-access:') && (senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('Public access management requires the main desktop window')
    }
    if (channel.startsWith('desktop:host-tunnel:') && (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('Host tunnel control requires the main desktop frame')
    }
    if (channel.startsWith('desktop:browser-use:') && (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('Browser use control requires the main desktop frame')
    }
    if (channel.startsWith('desktop:local-sync:') && (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('Local config sync requires the main desktop frame')
    }
    if (channel.startsWith('desktop:files:') && (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame)) {
      throw new Error('File previews require the main desktop frame')
    }
    if (
      petWindowController?.owns(senderWindow) &&
      !isElectronIpcChannelAllowedForPetWindow(channel)
    ) {
      throw new Error(`Electron IPC channel ${channel} is not available to the pet window`)
    }
    if (
      usageWidgetWindowController?.owns(senderWindow) &&
      !isElectronIpcChannelAllowedForUsageWidgetWindow(channel)
    ) {
      throw new Error(`Electron IPC channel ${channel} is not available to the usage widget window`)
    }
    if (migrationControl) return handler(event, payload)
    const operation = Promise.resolve().then(() => handler(event, payload))
    hostOperations.add(operation)
    try { return await operation } finally { hostOperations.delete(operation) }
  })
}

function unsupported(name: string): never {
  throw new Error(`${name} is not implemented in the Electron host yet`)
}

/**
 * Routes a notification click to the window that produced it.
 *
 * The profile id the sender stamped on the payload is authoritative: a
 * notification raised by a remote environment must come back to that
 * environment's window, and a window that is only hidden has to be shown
 * again. Anything the registry cannot resolve — a payload from before this
 * field existed, a profile whose window was destroyed, an auxiliary sender —
 * falls back to the window the user last focused rather than dropping the
 * click, which is what the old `mainWindow` hardcoding did once a window had
 * been rebound to a remote environment.
 */
function emitNotificationAction(payload: unknown) {
  const window = notificationTargetWindow(payload)
  if (!window) return
  showMainWindow(window, app)
  window.webContents.send(ELECTRON_EVENT_CHANNELS.notificationAction, payload)
}

/** The workspace window a notification belongs to, or null when there is none. */
function notificationTargetWindow(payload: unknown): BrowserWindow | null {
  const profileId = readNotificationProfileId(payload)
  if (profileId) {
    const locator = profileId === LOCAL_SERVER_PROFILE_ID
      ? { mode: 'local' } as const
      : { mode: 'remote', profileId } as const
    const registry = getServerWindowRegistry()
    if (registry.hasWindow(locator)) {
      // Raising a hidden window is the registry's job: it restores, shows and
      // focuses, and keeps the connection bound to the existing OS window.
      registry.showWindow(locator)
      return workspaceWindows.get(workspaceWindowLocatorKey(locator)) ?? null
    }
  }
  return lastFocusedWorkspaceWindow()
}

/**
 * `extra.profileId` is written by the main process on send, so a payload
 * without it is simply an older shape — the caller falls back rather than
 * failing on a field the renderer never supplied.
 */
function readNotificationProfileId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null
  const extra = (payload as { extra?: unknown }).extra
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return null
  const profileId = (extra as { profileId?: unknown }).profileId
  return typeof profileId === 'string' && profileId.length > 0 ? profileId : null
}

/**
 * Stamps the sending window's profile onto a notification payload so the click
 * can find its way back. A sender that is not a workspace window has no
 * connection to name, so the payload is passed through unchanged and the click
 * falls back to the last focused window.
 */
function withNotificationProfile(event: Electron.IpcMainInvokeEvent, payload: unknown): unknown {
  const locator = workspaceWindowLocatorFor(event)
  const connection = locator ? getServerWindowRegistry().getConnection(locator) : null
  if (!connection) return payload
  const options = (payload ?? {}) as Record<string, unknown>
  const extra = options.extra && typeof options.extra === 'object' && !Array.isArray(options.extra)
    ? { ...(options.extra as Record<string, unknown>) }
    : {}
  extra.profileId = connection.profileId
  return { ...options, extra }
}

function broadcastLocaleChanged(locale: Locale) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    window.webContents.send(ELECTRON_EVENT_CHANNELS.appLocaleChanged, locale)
  }
}

async function handleCommandInvoke(
  event: Electron.IpcMainInvokeEvent,
  payload: unknown,
): Promise<unknown> {
  const { command, args } = payload as { command: string, args?: Record<string, unknown> }

  switch (command) {
    case 'plugin:notification|is_permission_granted':
      return notificationPermissionState(Notification) === 'granted'
    case 'plugin:notification|request_permission':
    case 'macos_request_notification_permission':
      return requestNotificationPermission(Notification)
    case 'macos_notification_permission_state':
      return notificationPermissionState(Notification)
    case 'set_notification_badge':
      return setNotificationBadge?.(args?.count, args?.description) ?? false
    case 'macos_send_notification':
      return sendDesktopNotification({
        NotificationClass: Notification,
        options: withNotificationProfile(event, args),
        onAction: emitNotificationAction,
      })
    case 'macos_open_notification_settings':
      return openSystemSettingsUrl('x-apple.systempreferences:com.apple.preference.notifications')
    case 'open_windows_notification_settings':
      return openSystemSettingsUrl('ms-settings:notifications')
    default:
      return unsupported(`Electron command ${command}`)
  }
}

function registerIpcHandlers() {
  ipcMain.on(ELECTRON_INTERNAL_CHANNELS.previewMessageFromView, (event, raw) => {
    // Workspace pages and the legacy singleton preview share one preload, so the
    // owner of the sender decides which service receives the message.
    if (getWorkspaceBrowserService().handleMessageFromView(event.sender, raw)) return
    void getPreviewService().sendMessageToRenderer(event.sender, raw, mainWindow?.webContents)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.serverProfilesGetState, () => currentServerProfilesState())
  registerHandler(ELECTRON_IPC_CHANNELS.serverProfilesSave, (_event, payload) => {
    const input = payload as ServerProfileSaveInput
    const manager = getServerProfileManager()
    // A window bound to this profile holds the address and token it connected
    // with, so an edit that changes either leaves it talking to the old
    // endpoint. Flagging it keeps the old connection alive until the user
    // chooses to reconnect, rather than silently repointing a live window.
    const previous = input.id ? manager.getRemoteConnectionById(input.id) : null
    const result = manager.saveProfile(input, isLocalSidecarRunning())
    if (input.id && previous) {
      const saved = manager.getRemoteConnectionById(input.id)
      const connectionChanged = saved
        ? saved.serverUrl !== previous.serverUrl || saved.token !== previous.token
        : false
      if (connectionChanged) {
        const flagged = getServerWindowRegistry().handleProfileUpdated(input.id)
        if (flagged) broadcastServerWindowsChanged({ type: 'needs-reconnect', window: flagged })
      }
    }
    broadcastServerProfileChanged()
    return result
  })
  registerHandler(ELECTRON_IPC_CHANNELS.serverProfilesDelete, async (_event, payload) => {
    const { id } = payload as { id: string }
    const { deletedActive } = getServerProfileManager().deleteProfile(id)
    // The profile a window is bound to is gone, so that window can no longer
    // reach its environment and must not be left showing a dead connection.
    getServerWindowRegistry().handleProfileDeleted(id)
    if (deletedActive) {
      const serverUrl = await getServerRuntime().getServerUrl()
      const state = currentServerProfilesState()
      broadcastServerProfileChanged()
      return {
        state,
        switchedToLocal: true,
        serverUrl,
        authToken: getServerRuntime().getLocalAccessToken(),
      }
    }
    const state = currentServerProfilesState()
    broadcastServerProfileChanged()
    return { state, switchedToLocal: false }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.serverProfilesTestConnection, (_event, payload) =>
    getServerProfileManager().testConnection(payload as ServerConnectionTestInput))
  registerHandler(ELECTRON_IPC_CHANNELS.serverProfilesClaimPairing, (_event, payload) =>
    getServerProfileManager().claimPairing(payload as ServerPairingClaimInput))
  registerHandler(ELECTRON_IPC_CHANNELS.serverProfilesSwitch, (_event, payload) =>
    handleSwitchServerProfile(payload as ServerSwitchOptions))
  registerHandler(ELECTRON_IPC_CHANNELS.serverProfilesStopLocalSidecar, async () => {
    await publicAccessManager?.stop().catch(() => {})
    await hostTunnelManager?.stop().catch(() => {})
    await serverRuntime?.stopAllAndWait()
    const state = currentServerProfilesState()
    broadcastServerProfileChanged()
    return state
  })
  registerHandler(ELECTRON_IPC_CHANNELS.serverWindowsOpen, async (_event, payload) => {
    const { locator } = payload as { locator: ServerWindowLocator }
    const snapshot = await openWorkspaceWindow(locator)
    broadcastServerProfileChanged()
    return snapshot
  })
  registerHandler(ELECTRON_IPC_CHANNELS.serverWindowsGetOwnConnection, (event) => {
    const locator = requireWorkspaceWindowLocator(event)
    const connection = getServerWindowRegistry().getConnection(locator)
    return connection
      ? {
          mode: connection.mode,
          profileId: connection.profileId,
          serverUrl: connection.serverUrl,
          authToken: connection.authToken,
        }
      : null
  })
  registerHandler(ELECTRON_IPC_CHANNELS.serverWindowsSwitchOwnConnection, async (event, payload) => {
    const locator = requireWorkspaceWindowLocator(event)
    const { profileId, busyPolicy } = payload as {
      profileId: string
      busyPolicy?: ServerWindowBusyPolicy
    }
    const result = await switchOwnWindowConnection(locator, profileId, busyPolicy)
    broadcastServerProfileChanged()
    return result
  })
  registerHandler(ELECTRON_IPC_CHANNELS.serverWindowsRebindOwnWindow, async (event, payload) => {
    const locator = requireWorkspaceWindowLocator(event)
    const { profileId, busyPolicy } = payload as {
      profileId: string
      busyPolicy?: ServerWindowBusyPolicy
    }
    const result = await rebindOwnWindowConnection(locator, profileId, busyPolicy)
    broadcastServerProfileChanged()
    return result
  })
  registerHandler(ELECTRON_IPC_CHANNELS.serverWindowsList, () =>
    getServerWindowRegistry().listSnapshots().map(toHostWindowSnapshot))
  const oauthLocalRelay = new OAuthLocalRelayManager()
  app.on('will-quit', () => oauthLocalRelay.disposeAll())
  registerHandler(ELECTRON_IPC_CHANNELS.localSyncScan, () => scanLocalConfigInventory())
  registerHandler(ELECTRON_IPC_CHANNELS.localSyncReadProviders, (_event, payload) =>
    readLocalProvidersForSync((payload as { ids: string[] }).ids))
  registerHandler(ELECTRON_IPC_CHANNELS.localSyncReadSkillBundle, (_event, payload) =>
    readLocalSkillUploadBundle(payload as { name: string; rootFlavor: 'claude' | 'agents' }))
  registerHandler(ELECTRON_IPC_CHANNELS.localSyncStartOAuthRelay, (_event, payload) =>
    oauthLocalRelay.start(payload as { callbackPath: string; preferredPort?: number }))
  registerHandler(ELECTRON_IPC_CHANNELS.localSyncWaitOAuthRelay, (_event, payload) => {
    const { relayId, timeoutMs } = payload as { relayId: string; timeoutMs?: number }
    return oauthLocalRelay.wait(relayId, timeoutMs)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.localSyncCancelOAuthRelay, (_event, payload) => {
    oauthLocalRelay.cancel((payload as { relayId: string }).relayId)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessGetStatus, () => publicAccessStatus(getPublicAccessManager().getStatus()))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessConfigure, async (_event, payload) => publicAccessStatus(await getPublicAccessManager().configure(payload as DesktopPublicAccessConfiguration)))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessStart, async (_event, payload) => publicAccessStatus(await getPublicAccessManager().start(payload as number)))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessStop, async () => publicAccessStatus(await getPublicAccessManager().stop()))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessSetAutoStart, (_event, payload) => publicAccessStatus(getPublicAccessManager().setAutoStart(payload as boolean)))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessSetP2PEnabled, (_event, payload) => publicAccessStatus(getPublicAccessManager().setP2PEnabled(payload as boolean)))
  registerHandler(ELECTRON_IPC_CHANNELS.publicAccessSetKeepAwake, (_event, payload) => publicAccessStatus(getPublicAccessManager().setKeepAwake(payload as boolean)))
  registerHandler(ELECTRON_IPC_CHANNELS.hostTunnelGetStatus, () => getHostTunnelManager().getStatus())
  registerHandler(ELECTRON_IPC_CHANNELS.hostTunnelStart, async (_event, payload) => {
    const input = payload as DesktopHostTunnelStartInput
    const serverUrl = await getServerRuntime().getServerUrl()
    const targetPort = parseLoopbackUrlPort(serverUrl)
    if (!targetPort) {
      throw new Error('Local server sidecar port is unavailable')
    }
    return getHostTunnelManager().start({
      mode: input.mode,
      targetPort,
      tunnelToken: input.tunnelToken,
      customUrl: input.customUrl,
      keepAwake: input.keepAwake,
    })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.hostTunnelStop, () => getHostTunnelManager().stop())
  registerHandler(ELECTRON_IPC_CHANNELS.hostTunnelSetKeepAwake, (_event, payload) =>
    getHostTunnelManager().setKeepAwake(payload as boolean))
  registerHandler(ELECTRON_IPC_CHANNELS.appGetVersion, () => app.getVersion())
  registerHandler(ELECTRON_IPC_CHANNELS.filesReadImagePreview, (_event, payload) =>
    createAttachmentPreviewDataUrl(payload as string))
  registerHandler(ELECTRON_IPC_CHANNELS.powerGetIdleActionState, async () => (await getIdlePowerService()).getState())
  registerHandler(ELECTRON_IPC_CHANNELS.powerConfigureIdleAction, async (_event, payload) => (await getIdlePowerService()).configure(payload as IdlePowerSettings))
  registerHandler(ELECTRON_IPC_CHANNELS.powerCancelIdleAction, async () => { (await getIdlePowerService()).cancel() })
  registerHandler(ELECTRON_IPC_CHANNELS.powerSetPreventSleepWhileRunning, (event, payload) => {
    if (currentWindow(event) !== mainWindow || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Prevent-sleep settings require the main desktop window')
    }
    if (isQuitting) throw new Error('Application is quitting')
    preventSleepService.setEnabled(payload as boolean)
  })
  registerHandler(
    ELECTRON_IPC_CHANNELS.appGetLocalePreference,
    () => readLocalePreference(app),
  )
  registerHandler(ELECTRON_IPC_CHANNELS.appSetLocalePreference, (event, payload) => {
    if (currentWindow(event) !== mainWindow) {
      throw new Error('Only the main window can change the locale preference')
    }
    const locale = payload as Locale
    writeLocalePreference(app, locale)
    broadcastLocaleChanged(locale)
  })
  registerHandler(
    ELECTRON_IPC_CHANNELS.appGetPreferredSystemLanguages,
    () => app.getPreferredSystemLanguages(),
  )
  registerHandler(
    ELECTRON_IPC_CHANNELS.appGetLaunchAtLoginStatus,
    () => readLaunchAtLoginStatus({ app }),
  )
  registerHandler(
    ELECTRON_IPC_CHANNELS.appSetLaunchAtLogin,
    (event, payload) => {
      if (currentWindow(event) !== mainWindow || event.senderFrame !== event.sender.mainFrame) {
        throw new Error('Launch-at-login settings require the main desktop window')
      }
      if (isQuitting) throw new Error('Application is quitting')
      return applyLaunchAtLoginSettings({ app }, payload as DesktopLaunchAtLoginOptions)
    },
  )
  // These feed the renderer's API client, so each window must get its own
  // connection. A workspace window reads its registry entry; the auxiliary
  // windows are pinned to the local service and never see a remote one.
  registerHandler(ELECTRON_IPC_CHANNELS.runtimeGetServerUrl, async (event) => {
    const locator = workspaceWindowLocatorFor(event)
    if (!locator) return await getServerRuntime().getServerUrl()
    const connection = getServerWindowRegistry().getConnection(locator)
    // A local window whose service stopped still has to be able to report the
    // failure and offer a restart, so it falls back to booting the sidecar.
    if (connection?.mode === 'local') return await getServerRuntime().getServerUrl()
    return connection?.serverUrl ?? null
  })
  registerHandler(
    ELECTRON_IPC_CHANNELS.runtimeGetLocalAccessToken,
    (event) => {
      const locator = workspaceWindowLocatorFor(event)
      if (!locator) return resolveLocalServerAccess()?.token ?? null
      const connection = getServerWindowRegistry().getConnection(locator)
      if (connection?.authToken) return connection.authToken
      return connection?.mode === 'local' ? getServerRuntime().getLocalAccessToken() : null
    },
  )
  registerHandler(
    ELECTRON_IPC_CHANNELS.runtimeGetPetAccessToken,
    () => resolvePetServerAccess()?.token ?? getServerRuntime().getPetAccessToken(),
  )
  registerHandler(
    ELECTRON_IPC_CHANNELS.runtimeGetUsageWidgetAccessToken,
    () => resolveUsageWidgetServerAccess()?.token ?? getServerRuntime().getUsageWidgetAccessToken(),
  )
  registerHandler(ELECTRON_IPC_CHANNELS.commandInvoke, (event, payload) => handleCommandInvoke(event, payload))
  registerHandler(ELECTRON_IPC_CHANNELS.clipboardReadText, () => clipboard.readText())
  registerHandler(ELECTRON_IPC_CHANNELS.clipboardWriteText, (_event, payload) => clipboard.writeText(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.shellOpen, (_event, payload) => openExternalUrl(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.shellOpenPath, (_event, payload) => openSystemPath(resolveRelocatedAttachmentPath(String(payload))))
  registerHandler(ELECTRON_IPC_CHANNELS.shellShowItemInFolder, (_event, payload) => showSystemItemInFolder(resolveRelocatedAttachmentPath(String(payload))))
  registerHandler(ELECTRON_IPC_CHANNELS.petsList, () => listCustomPets())
  registerHandler(ELECTRON_IPC_CHANNELS.petsCreateFromImage, async (event, payload) => {
    const input = payload as {
      slug: string
      displayName: string
      description: string
      dialogTitle?: string
      dialogFilterName?: string
    }
    const imagePath = await openDialog(currentWindow(event), {
      title: input.dialogTitle || 'Choose a transparent pet image',
      filters: [{ name: input.dialogFilterName || 'Pet image', extensions: ['png', 'webp'] }],
    })
    if (typeof imagePath !== 'string') return null
    try {
      const pet = await loadCustomPetCatalog.invalidateAfter(() =>
        createCustomPetFromImage({
          slug: input.slug,
          displayName: input.displayName,
          description: input.description,
          imagePath,
        }, {
          inspectImageSize: ({ data }) => nativeImage.createFromBuffer(data).getSize(),
        }))
      return { id: pet.id }
    } catch (error) {
      return { errorCode: getPetPackageErrorCode(error) }
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsCreateFromAtlas, async (event, payload) => {
    const input = payload as {
      slug: string
      displayName: string
      description: string
      dialogTitle?: string
      dialogFilterName?: string
    }
    const atlasPath = await openDialog(currentWindow(event), {
      title: input.dialogTitle || 'Choose a v2 pet animation atlas',
      filters: [{ name: input.dialogFilterName || 'Pet animation atlas', extensions: ['png', 'webp'] }],
    })
    if (typeof atlasPath !== 'string') return null
    try {
      const pet = await loadCustomPetCatalog.invalidateAfter(() =>
        createCustomPetFromAtlas({
          slug: input.slug,
          displayName: input.displayName,
          description: input.description,
          atlasPath,
        }, {
          inspectImageSize: ({ data }) => nativeImage.createFromBuffer(data).getSize(),
        }))
      return { id: pet.id }
    } catch (error) {
      return { errorCode: getPetPackageErrorCode(error) }
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsPickSourceSheet, async (event, payload) => {
    const input = payload as { dialogTitle?: string, dialogFilterName?: string }
    const imagePath = await openDialog(currentWindow(event), {
      title: input.dialogTitle || 'Choose a pet action sheet',
      filters: [{ name: input.dialogFilterName || 'Pet action sheet', extensions: ['png', 'webp'] }],
    })
    if (typeof imagePath !== 'string') return null
    try {
      const source = await readCustomPetSourceImage(imagePath)
      // The renderer needs the pixels to assemble the atlas on a canvas; the path
      // itself is deliberately never handed over.
      return {
        bytes: source.data,
        mimeType: source.mimeType,
        width: source.width,
        height: source.height,
      }
    } catch (error) {
      return { errorCode: getPetPackageErrorCode(error) }
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsCreateFromAtlasBytes, async (_event, payload) => {
    const input = payload as {
      slug: string
      displayName: string
      description: string
      atlasData: Uint8Array
      mimeType: 'image/png' | 'image/webp'
    }
    try {
      const pet = await loadCustomPetCatalog.invalidateAfter(() =>
        createCustomPetFromAtlasBytes({
          slug: input.slug,
          displayName: input.displayName,
          description: input.description,
          atlasData: input.atlasData,
          mimeType: input.mimeType,
        }, {
          inspectImageSize: ({ data }) => nativeImage.createFromBuffer(data).getSize(),
        }))
      return { id: pet.id }
    } catch (error) {
      return { errorCode: getPetPackageErrorCode(error) }
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsOpenFolder, async () => {
    const root = await ensureCustomPetsRoot()
    await openSystemPath(root)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsShow, async () => {
    await getPetWindowController().show()
    mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.petVisibilityChanged, true)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsHide, () => {
    getPetWindowController().hide()
    mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.petVisibilityChanged, false)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsShowContextMenu, (event, payload) => {
    const { closeLabel } = payload as { closeLabel: string }
    return getPetWindowController().showContextMenu(
      currentWindow(event),
      closeLabel.trim(),
      Menu,
    )
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsDragWindow, (event, payload) =>
    getPetWindowController().dragWindow(
      currentWindow(event),
      payload as PetWindowDragPayload,
    ))
  registerHandler(ELECTRON_IPC_CHANNELS.petsSetIgnoreMouseEvents, (event, payload) => {
    getPetWindowController().setIgnoreMouseEvents(currentWindow(event), Boolean(payload))
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsSetInteractiveRegions, (event, payload) =>
    getPetWindowController().setInteractiveRegions(
      currentWindow(event),
      payload as Electron.Rectangle[],
    ))
  registerHandler(ELECTRON_IPC_CHANNELS.petsFocusMainWindow, (event) => {
    if (!getPetWindowController().owns(currentWindow(event))) {
      throw new Error('Pet window IPC sender does not own the companion window')
    }
    showMainWindow(mainWindow, app)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.petsFocusSession, (_event, payload) =>
    focusPetSession(String(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetShow, async (_event, payload) => {
    await getUsageWidgetWindowController().show(
      payload as { compact?: boolean; alwaysOnTop?: boolean } | undefined,
    )
  })
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetHide, () => {
    getUsageWidgetWindowController().hide()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetToggle, (_event, payload) =>
    getUsageWidgetWindowController().toggle(
      payload as { compact?: boolean; alwaysOnTop?: boolean } | undefined,
    ))
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetSetCompact, (_event, payload) =>
    getUsageWidgetWindowController().setCompact(Boolean(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetSetAlwaysOnTop, (_event, payload) =>
    getUsageWidgetWindowController().setAlwaysOnTop(Boolean(payload)))
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetSnapToTop, () =>
    getUsageWidgetWindowController().snapToTop())
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetDragWindow, (_event, payload) =>
    getUsageWidgetWindowController().dragWindow(payload as UsageWidgetWindowDragPayload))
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetSyncMenuBar, (_event, payload) =>
    syncUsageMenuBar(payload as { enabled: boolean; title?: string; tooltip?: string }))
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetFocusMainWindow, () => {
    showMainWindow(mainWindow, app)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetOpenSettings, (_event, payload) => {
    showMainWindow(mainWindow, app)
    const destination = payload === 'providers' ? 'settings:providers' : 'settings'
    mainWindow?.webContents.send(ELECTRON_EVENT_CHANNELS.nativeMenuNavigate, destination)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetNotifyPreferencesChanged, (event) => {
    broadcastUsageWidgetPreferencesChanged(BrowserWindow.fromWebContents(event.sender))
  })
  registerHandler(ELECTRON_IPC_CHANNELS.usageWidgetGetTheme, () => resolveAppliedUsageWidgetTheme())
  registerHandler(ELECTRON_IPC_CHANNELS.dialogOpen, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'Native file dialogs')
    return openDialog(currentWindow(event), payload as Parameters<typeof openDialog>[1])
  })
  registerHandler(ELECTRON_IPC_CHANNELS.dialogSave, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'Native file dialogs')
    return saveDialog(currentWindow(event), payload as Parameters<typeof saveDialog>[1])
  })
  registerHandler(ELECTRON_IPC_CHANNELS.updateCheck, (event, payload) => {
    requireHostLevelWindow(event, 'Updater control')
    return getUpdaterService().checkForUpdates(payload as Parameters<ElectronUpdaterService['checkForUpdates']>[0])
  })
  registerHandler(ELECTRON_IPC_CHANNELS.updateDownload, event => {
    requireHostLevelWindow(event, 'Updater control')
    const sender = event.sender
    return getUpdaterService().downloadUpdate(
      payload => {
        if (!sender.isDestroyed()) {
          sender.send(ELECTRON_EVENT_CHANNELS.updateDownloadEvent, payload)
        }
      },
      { subscriberKey: `webContents:${sender.id}` },
    )
  })
  registerHandler(ELECTRON_IPC_CHANNELS.updateInstall, (event) => {
    requireHostLevelWindow(event, 'Updater control')
    return getUpdaterService().stageDownloadedUpdate()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.updatePrepareInstall, async (event) => {
    requireHostLevelWindow(event, 'Updater control')
    await publicAccessManager?.stop()
    if (typeof hostTunnelManager !== 'undefined' && hostTunnelManager) {
      await hostTunnelManager.stop().catch(() => {})
    }
    // stopAll() hands the runtime's children off without tracking them, so the
    // before-quit stopAllAndWait() finds nothing left to wait for and the app
    // can quit, and quitAndInstall start the installer, while the sidecar and
    // its CLI children are still shutting down. Wait here, before the renderer
    // asks for the relaunch. If they do not exit, fail the install so the
    // renderer keeps the update retryable and brings the runtime back.
    try {
      await getServerRuntime().stopAllAndWait()
    } catch (error) {
      throw new Error(
        'The local runtime is still shutting down, so the update was not installed. Wait a moment and try again. ' +
          `(${error instanceof Error ? error.message : String(error)})`,
      )
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.updateCancelInstall, (event) => {
    requireHostLevelWindow(event, 'Updater control')
    return getUpdaterService().cancelInstall()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.updateRelaunch, (event) => {
    requireHostLevelWindow(event, 'Updater control')
    if (getUpdaterService().hasStagedUpdate()) {
      isQuitting = true
      getUpdaterService().quitAndInstallDownloadedUpdate()
      return
    }
    relaunchApp()
    app.quit()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.notificationPermissionState, () => notificationPermissionState(Notification))
  registerHandler(ELECTRON_IPC_CHANNELS.notificationRequestPermission, () => requestNotificationPermission(Notification))
  registerHandler(ELECTRON_IPC_CHANNELS.notificationSend, (event, payload) => sendDesktopNotification({
    NotificationClass: Notification,
    options: withNotificationProfile(event, payload),
    onAction: emitNotificationAction,
  }))
  registerHandler(ELECTRON_IPC_CHANNELS.notificationActionAck, (_event, payload) =>
    logNotificationSmokeRendererAck(process.env, payload))
  registerHandler(ELECTRON_IPC_CHANNELS.windowMinimize, event => currentWindow(event).minimize())
  registerHandler(ELECTRON_IPC_CHANNELS.windowToggleMaximize, event => {
    const window = currentWindow(event)
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.windowClose, event => currentWindow(event).close())
  registerHandler(ELECTRON_IPC_CHANNELS.windowStartDragging, () => undefined)
  registerHandler(ELECTRON_IPC_CHANNELS.windowRequestAttention, event => currentWindow(event).flashFrame(true))
  registerHandler(ELECTRON_IPC_CHANNELS.windowFocus, event => currentWindow(event).focus())
  registerHandler(ELECTRON_IPC_CHANNELS.windowIsMaximized, event => currentWindow(event).isMaximized())
  registerHandler(ELECTRON_IPC_CHANNELS.windowOpenThemeDiy, async (event) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender)
    if (senderWindow !== mainWindow || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Opening Theme DIY window requires the main desktop window')
    }
    if (themeDiyWindow && !themeDiyWindow.isDestroyed()) {
      if (themeDiyWindow.isMinimized()) themeDiyWindow.restore()
      themeDiyWindow.show()
      themeDiyWindow.focus()
      return
    }
    const win = new BrowserWindow({
      width: 640,
      height: 780,
      minWidth: 460,
      minHeight: 540,
      show: false,
      backgroundColor: resolveStartupWindowBackground(),
      webPreferences: {
        preload: preloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    themeDiyWindow = win
    installMainWindowNavigationGuards(win.webContents, { openExternal: openExternalUrl })
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show()
    })
    win.on('closed', () => {
      if (themeDiyWindow === win) themeDiyWindow = null
    })
    await loadRendererEntry(win, { themeDiyWindow: '1' })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalSpawn, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'Local terminal')
    return getTerminalService().spawn((payload ?? {}) as TerminalSpawnInput, event.sender)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalWrite, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'Local terminal')
    const { sessionId, data } = payload as { sessionId: number, data: string }
    return getTerminalService().write(sessionId, data, event.sender)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalResize, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'Local terminal')
    const { sessionId, cols, rows } = payload as { sessionId: number, cols: number, rows: number }
    return getTerminalService().resize(sessionId, cols, rows, event.sender)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalKill, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'Local terminal')
    const { sessionId } = payload as { sessionId: number }
    return getTerminalService().kill(sessionId, event.sender)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalGetBashPath, (event) => {
    requireLocalWorkspaceWindow(event, 'Local terminal')
    return getTerminalService().getBashPath()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.terminalSetBashPath, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'Local terminal')
    return getTerminalService().setBashPath(payload as string | null)
  })
  // The preview view is a singleton auxiliary surface pinned to the local
  // environment: it attaches to the window that opened it, so a remote window
  // must not be able to host or drive it.
  registerHandler(ELECTRON_IPC_CHANNELS.previewOpen, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'The preview view')
    const { url, bounds } = payload as { url: string, bounds?: PreviewBounds }
    return getPreviewService().open(currentWindow(event), url, bounds ?? { x: 0, y: 0, width: 0, height: 0 })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.previewNavigate, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'The preview view')
    return getPreviewService().navigate(String(payload))
  })
  registerHandler(ELECTRON_IPC_CHANNELS.previewSetBounds, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'The preview view')
    return getPreviewService().setBounds(payload as PreviewBounds)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.previewSetVisible, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'The preview view')
    return getPreviewService().setVisible(Boolean(payload))
  })
  registerHandler(ELECTRON_IPC_CHANNELS.previewSetZoom, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'The preview view')
    return getPreviewService().setZoomFactor(payload)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.previewClose, (event) => {
    requireLocalWorkspaceWindow(event, 'The preview view')
    return getPreviewService().close()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.previewMessage, (event, payload) => {
    requireLocalWorkspaceWindow(event, 'The preview view')
    return getPreviewService().message(payload, event.sender)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserCreate, (event, payload) => {
    // Pages are guests of the main window's renderer. Trace and pet windows
    // load the same preload, so without this a secondary window could register
    // pages it does not host — and own the menu parent of every page. Same
    // guard shape as `appSetLocalePreference`.
    if (!mainWindow || currentWindow(event) !== mainWindow) {
      throw new Error('Only the main window can host workspace browser pages')
    }
    const { tabId, ...options } = payload as { tabId: string } & WorkspaceBrowserCreateOptions
    return getWorkspaceBrowserService().create(mainWindow, tabId, options)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserNavigate, (_event, payload) => {
    const { tabId, url } = payload as { tabId: string, url: string }
    return getWorkspaceBrowserService().navigate(tabId, url)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserShowMenu, (event, payload) => {
    if (!mainWindow || currentWindow(event) !== mainWindow || mainWindow.isDestroyed()) {
      throw new Error('Only the main window can open workspace browser menus')
    }
    const { tabId, ...options } = payload as { tabId: string } & WorkspaceBrowserMenuOptions
    const { width, height } = mainWindow.getContentBounds()
    const anchor = workspaceBrowserMenuPosition(options, mainWindow.webContents.getZoomFactor(), { width, height })
    return getWorkspaceBrowserService().showMenu(mainWindow, tabId, { ...options, ...anchor })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserGoBack, (_event, payload) =>
    getWorkspaceBrowserService().goBack((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserGoForward, (_event, payload) =>
    getWorkspaceBrowserService().goForward((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserReload, (_event, payload) => {
    const { tabId, ignoreCache } = payload as { tabId: string, ignoreCache?: boolean }
    return getWorkspaceBrowserService().reload(tabId, { ignoreCache })
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserStop, (_event, payload) =>
    getWorkspaceBrowserService().stop((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserSetVisible, (_event, payload) => {
    const { tabId, visible } = payload as { tabId: string, visible: boolean }
    return getWorkspaceBrowserService().setVisible(tabId, visible)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserSetZoom, (_event, payload) => {
    const { tabId, factor } = payload as { tabId: string, factor: number }
    return getWorkspaceBrowserService().setZoom(tabId, factor)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserFind, (_event, payload) => {
    const { tabId, text, options } = payload as {
      tabId: string
      text: string
      options?: WorkspaceBrowserFindOptions
    }
    return getWorkspaceBrowserService().find(tabId, text, options)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserStopFind, (_event, payload) =>
    getWorkspaceBrowserService().stopFind((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserCapture, (_event, payload) => {
    const { tabId, kind } = payload as { tabId: string, kind: WorkspaceBrowserCaptureKind }
    return getWorkspaceBrowserService().capture(tabId, kind)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserMessage, (_event, payload) => {
    const { tabId, payload: message } = payload as { tabId: string, payload: unknown }
    return getWorkspaceBrowserService().message(tabId, message)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserPrintToPdf, (_event, payload) =>
    getWorkspaceBrowserService().printToPdf((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.workspaceBrowserClose, (_event, payload) =>
    getWorkspaceBrowserService().close((payload as { tabId: string }).tabId))
  registerHandler(ELECTRON_IPC_CHANNELS.browserUseTabReady, (_event, payload) =>
    getBrowserUseBridge().handleRendererTabReady(payload as BrowserUseTabReadyPayload))
  registerHandler(ELECTRON_IPC_CHANNELS.browserUseCursorArrived, (_event, payload) =>
    getBrowserUseBridge().handleRendererCursorArrived(payload as BrowserUseCursorArrivedPayload))
  registerHandler(ELECTRON_IPC_CHANNELS.browserUseUserAction, (_event, payload) =>
    getBrowserUseBridge().handleRendererUserAction(payload as BrowserUseUserActionPayload))
  registerHandler(ELECTRON_IPC_CHANNELS.appModeGet, () => getAppMode(app))
  registerHandler(ELECTRON_IPC_CHANNELS.migrationPrepare, (_event, payload) => getDataMigration().prepare((payload as { targetDir: string }).targetDir))
  registerHandler(ELECTRON_IPC_CHANNELS.migrationStart, (_event, payload) => getDataMigration().start((payload as { id: string }).id))
  registerHandler(ELECTRON_IPC_CHANNELS.migrationStatus, () => getDataMigration().status)
  registerHandler(ELECTRON_IPC_CHANNELS.migrationCancel, (_event, payload) => getDataMigration().cancel((payload as { id: string }).id))
  registerHandler(ELECTRON_IPC_CHANNELS.appModeSet, (event, payload) => {
    requireHostLevelWindow(event, 'Application mode settings')
    return setAppMode(app, payload as Parameters<typeof setAppMode>[1])
  })
  registerHandler(ELECTRON_IPC_CHANNELS.appModePrepareRestart, (event) => {
    requireHostLevelWindow(event, 'Application mode settings')
    return getServerRuntime().stopAll(true)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.appModeRestart, (event) => {
    requireHostLevelWindow(event, 'Application mode settings')
    isQuitting = true
    relaunchApp()
    app.quit()
  })
  registerHandler(ELECTRON_IPC_CHANNELS.adaptersRestartSidecar, (event, payload) => {
    requireHostLevelWindow(event, 'Adapter sidecar control')
    return getServerRuntime().restartAdaptersSidecars((payload as { target?: 'wechat' } | undefined)?.target)
  })
  registerHandler(ELECTRON_IPC_CHANNELS.zoomSet, (event, payload) => {
    const window = currentWindow(event)
    const factor = normalizeZoomFactor(payload)
    window.webContents.setZoomFactor(factor)
    if (window === mainWindow) {
      syncMacosWindowButtons(window, process.platform, factor)
      // Electron pushes the embedder's zoom into every browser guest; app zoom
      // must not change the pages' own zoom.
      workspaceBrowserService?.restorePageZoom()
    }
  })
  registerHandler(ELECTRON_IPC_CHANNELS.appearanceSetApplied, (_event, payload) => {
    if (!isAppliedAppearance(payload)) return
    lastAppliedAppearance = payload
    applyAppliedAppearance(payload, {
      app,
      // The pet window is deliberately transparent, so it stays out of this.
      windows: () => [mainWindow, themeDiyWindow].filter((w): w is BrowserWindow => Boolean(w && !w.isDestroyed())),
    })
    syncUsageWidgetTheme()
  })
}

/**
 * Every remote origin the open remote windows actually use. The CSP allows
 * exactly this union, so a remote window can reach its own server while a
 * profile nobody has open stays unreachable.
 */
function openRemoteWindowServerUrls(): string[] {
  const urls: string[] = []
  for (const snapshot of getServerWindowRegistry().listSnapshots()) {
    if (snapshot.mode !== 'remote' || !snapshot.connection.serverUrl) continue
    urls.push(snapshot.connection.serverUrl)
  }
  return urls
}

function toHostWindowSnapshot(snapshot: RegistryWindowSnapshot): ServerWindowSnapshot {
  return {
    mode: snapshot.mode,
    profileId: snapshot.profileId,
    serverUrl: snapshot.connection.serverUrl,
    visible: snapshot.visible,
    needsReconnect: snapshot.needsReconnect,
  }
}

function toHostWindowStateChange(
  change: RegistryWindowStateChange,
): ServerWindowStateChange {
  if (change.type === 'local-service-changed') return change
  return { type: change.type, window: toHostWindowSnapshot(change.window) }
}

function broadcastServerWindowsChanged(change: RegistryWindowStateChange) {
  if (isQuitting) return
  broadcastToWorkspaceWindows(
    ELECTRON_EVENT_CHANNELS.serverWindowsChanged,
    toHostWindowStateChange(change),
  )
}

function currentLocalRuntimeBusyState(): Promise<LocalRuntimeBusyState> {
  const publicState = publicAccessManager?.getStatus().state ?? 'disabled'
  const hostTunnelStatus = hostTunnelManager?.getStatus()
  const publicAccessActive =
    publicState === 'connecting' ||
    publicState === 'online' ||
    publicState === 'reconnecting' ||
    Boolean(hostTunnelStatus?.running || hostTunnelStatus?.starting)
  return getServerRuntime()
    .getMigrationPreview()
    .then(preview => ({
      localRunning: isLocalSidecarRunning(),
      activeTasks: preview.activeTasks,
      publicAccessActive,
    }))
    .catch(() => ({ localRunning: isLocalSidecarRunning(), activeTasks: 0, publicAccessActive }))
}

async function stopLocalResources() {
  await publicAccessManager?.stop().catch(() => {})
  await hostTunnelManager?.stop().catch(() => {})
  await serverRuntime?.stopAllAndWait()
}

function getServerWindowRegistry(): ServerWindowRegistry {
  if (serverWindowRegistry) return serverWindowRegistry
  const registry = new ServerWindowRegistry({
    windowFactory: {
      create: connection => createWorkspaceWindowHandle(connection),
    },
    profiles: {
      hasProfile: profileId => Boolean(getServerProfileManager().getRemoteConnectionById(profileId)),
    },
    localService: {
      start: async () => { await getServerRuntime().startServer() },
      stop: async () => { await stopLocalResources() },
      isRunning: () => isLocalSidecarRunning(),
    },
    publicAccess: {
      stop: async () => {
        await publicAccessManager?.stop().catch(() => {})
        await hostTunnelManager?.stop().catch(() => {})
      },
      isActive: () => currentLocalRuntimeBusyStateIsActive(),
    },
    getBusyState: () => currentLocalRuntimeBusyState(),
  })
  registry.onStateChange(change => {
    broadcastServerWindowsChanged(change)
    if (change.type === 'local-service-changed') broadcastServerProfileChanged()
    // A destroyed remote window removes its origin from the allowed union, and
    // a connection change replaces it. Either way the documents already loaded
    // keep the old CSP until they reload, so re-apply the union here. Opening a
    // window needs no reload: it loads fresh under the current union.
    if (change.type === 'window-destroyed' || change.type === 'connection-changed') {
      reloadWorkspaceWindowsForRemoteCsp()
    }
    // The tray lists the windows that exist right now, so every window or
    // service transition has to rebuild its menu.
    trayController?.refresh()
  })
  serverWindowRegistry = registry
  return registry
}

function currentLocalRuntimeBusyStateIsActive(): boolean {
  const publicState = publicAccessManager?.getStatus().state ?? 'disabled'
  const hostTunnelStatus = hostTunnelManager?.getStatus()
  return publicState === 'connecting'
    || publicState === 'online'
    || publicState === 'reconnecting'
    || Boolean(hostTunnelStatus?.running || hostTunnelStatus?.starting)
}

/**
 * Stops the local service from the tray. A busy service (running tasks or an
 * active mobile connection) needs a confirmation first, because stopping it
 * ends both; an idle service stops immediately.
 */
async function stopLocalServiceFromTray(): Promise<void> {
  const busy = await currentLocalRuntimeBusyState()
  const proceed = await confirmTrayStopLocalService({
    busy,
    labels: TRAY_LABELS[resolveHostLocale()],
    showMessageBox: options => dialog.showMessageBox(options),
  })
  if (!proceed) return
  await getServerWindowRegistry().stopLocalService()
  broadcastServerProfileChanged()
}

/**
 * Resolves the connection a locator should bind to. The local window always
 * binds to the local service; a remote window binds to its own profile, never
 * to whichever profile happens to be active process-wide.
 */
async function resolveWindowConnection(locator: ServerWindowLocator): Promise<ServerWindowConnection> {
  if (locator.mode === 'local') {
    const serverUrl = await getServerRuntime().getServerUrl()
    return {
      mode: 'local',
      profileId: LOCAL_SERVER_PROFILE_ID,
      serverUrl,
      authToken: getServerRuntime().getLocalAccessToken(),
    }
  }
  const remote = getServerProfileManager().getRemoteConnectionById(locator.profileId)
  if (!remote) throw new Error(`Unknown server profile: ${locator.profileId}`)
  return {
    mode: 'remote',
    profileId: locator.profileId,
    serverUrl: remote.serverUrl,
    authToken: remote.token,
  }
}

async function openWorkspaceWindow(locator: ServerWindowLocator): Promise<ServerWindowSnapshot> {
  const connection = await resolveWindowConnection(locator)
  return toHostWindowSnapshot(getServerWindowRegistry().openWindow(locator, connection))
}

/**
 * The checks both window-switch paths share before pointing a window at a
 * remote environment.
 *
 * Reconnecting the profile the window already holds refreshes its snapshot in
 * place. Leaving the local service asks the busy question, because that path
 * tears the local environment down. When neither returns a finished result, the
 * caller still has to perform the switch and gets the target locator back.
 */
async function prepareRemoteSwitch(
  locator: ServerWindowLocator,
  profileId: string,
  busyPolicy: ServerWindowBusyPolicy,
): Promise<{ result: ServerWindowOpenResult } | { target: ServerWindowLocator }> {
  const registry = getServerWindowRegistry()
  const target: ServerWindowLocator = { mode: 'remote', profileId }

  if (locator.mode === 'remote' && locator.profileId === profileId) {
    const connection = await resolveWindowConnection(target)
    return {
      result: {
        status: 'switched',
        window: toHostWindowSnapshot(registry.switchConnection(target, connection)),
      },
    }
  }

  if (locator.mode === 'local') {
    const decision = await registry.evaluateBusyPolicy(busyPolicy)
    if (decision.action === 'confirm') {
      return { result: { status: 'confirm_local_busy', busy: decision.busy } }
    }
  }

  return { target }
}

/**
 * Points the calling window at `profileId`. Reconnecting the same profile
 * refreshes that window's connection; another profile focuses its existing
 * window, or opens one, and leaves this window's own connection alone.
 */
async function switchOwnWindowConnection(
  locator: ServerWindowLocator,
  profileId: string,
  busyPolicy: ServerWindowBusyPolicy = 'ask',
): Promise<ServerWindowOpenResult> {
  const prepared = await prepareRemoteSwitch(locator, profileId, busyPolicy)
  if ('result' in prepared) return prepared.result

  // A different profile's window is its own environment; showing it is never a
  // reason to tear down the local service this window may still be using.
  return { status: 'switched', window: await openWorkspaceWindow(prepared.target) }
}

/**
 * Repoints the calling window at `profileId`, so the window the user is looking
 * at becomes the target environment instead of a second window being opened.
 *
 * Leaving the local service runs the busy policy first, because this path does
 * tear the local environment down for the window it moves. The renderer only
 * asks for this once it knows `profileId` has no window of its own.
 */
async function rebindOwnWindowConnection(
  locator: ServerWindowLocator,
  profileId: string,
  busyPolicy: ServerWindowBusyPolicy = 'ask',
): Promise<ServerWindowOpenResult> {
  const prepared = await prepareRemoteSwitch(locator, profileId, busyPolicy)
  if ('result' in prepared) return prepared.result
  const target = prepared.target

  const connection = await resolveWindowConnection(target)
  const fromKey = workspaceWindowLocatorKey(locator)
  const toKey = workspaceWindowLocatorKey(target)
  const snapshot = getServerWindowRegistry().rebindWindow(locator, target, connection)

  // `requireWorkspaceWindowLocator` reads the locator back out of this map's
  // key, so the registry's re-key is only half of the rebind: without this the
  // window would keep resolving to the environment it just left.
  const window = workspaceWindows.get(fromKey)
  if (window && fromKey !== toKey) {
    workspaceWindows.delete(fromKey)
    workspaceWindows.set(toKey, window)
    const holder = workspaceWindowLocators.get(window)
    if (holder) holder.locator = target
  }
  // `mainWindow` is the authorization identity for host-level channels, not just
  // a handle. A window that becomes remote must lose it, and nothing may gain
  // it here: a remote window would otherwise inherit local-only powers.
  if (locator.mode === 'local' && mainWindow === window) mainWindow = null

  // The registry's connection-changed event re-applies the remote-origin CSP and
  // reloads the live windows, so this one picks up its new origin there.
  return { status: 'switched', window: toHostWindowSnapshot(snapshot) }
}

/** Whether `webContentsId` belongs to a window the registry still holds. */
function isWorkspaceWindowWebContentsId(webContentsId: number | undefined): boolean {
  if (webContentsId === undefined) return false
  for (const window of workspaceWindows.values()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue
    if (window.webContents.id === webContentsId) return true
  }
  return false
}

/**
 * Media requests are only authenticated for the window that issued them. A
 * shared session sees every window's traffic, so the allowlist has to be keyed
 * by the requesting window rather than by one privileged window.
 */
function isAllowlistedWorkspaceWindowMediaRequest(details: {
  method?: string
  resourceType?: string
  url: string
  webContentsId?: number
}): boolean {
  if (details.webContentsId === undefined) return false
  for (const window of workspaceWindows.values()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue
    if (window.webContents.id !== details.webContentsId) continue
    return isAllowlistedMainRendererMediaRequest(details, window.webContents.id)
  }
  return false
}

/**
 * Creates a workspace window bound to `connection`. The registry owns the
 * bookkeeping; this only builds the native window and wires it, and returns
 * synchronously because the registry's factory is synchronous.
 */
function createWorkspaceWindowHandle(connection: ServerWindowConnection): ServerWindowHandle {
  const locator: ServerWindowLocator = connection.mode === 'local'
    ? { mode: 'local' }
    : { mode: 'remote', profileId: connection.profileId }
  // One holder per OS window, so a rebind updates every handler that captured
  // the locator at creation time without re-registering them.
  const holder = { locator }
  const key = workspaceWindowLocatorKey(locator)
  const restoredState = readWorkspaceWindowState(app, locator, screen.getAllDisplays())
  const bounds = windowOptionsFromState(restoredState)
  const identityPaths = { desktopRoot: appRoot(), resourcesPath: process.resourcesPath }
  const window = new BrowserWindow({
    ...bounds,
    icon: resolveWindowsWindowIcon(identityPaths),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    // Painted before the renderer produces its first frame; without it a
    // dark-theme user gets a white flash on every launch.
    backgroundColor: resolveStartupWindowBackground(),
    ...windowChromeOptionsForPlatform(process.platform),
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Only for the workspace browser, whose pages must be composited with
      // the DOM. Every attach is decided by the guest policy installed below.
      webviewTag: true,
    },
  })
  workspaceWindows.set(key, window)
  workspaceWindowLocators.set(window, holder)
  if (connection.mode === 'local') mainWindow = window
  applyWindowsTaskbarIdentity(window, {
    ...identityPaths,
    isPackaged: app.isPackaged,
    executablePath: process.execPath,
  })
  // Before any guest can exist: its session denies OS permissions, and its
  // preferences are replaced with the sandboxed set the policy pins.
  workspaceBrowserSession()
  configureWorkspaceRendererSession(window)
  installWorkspaceBrowserGuestPolicy(window.webContents, { preload: previewPreloadPath() })
  installMainWindowNavigationGuards(window.webContents, { openExternal: openExternalUrl })
  installFullScreenKey(window, process.platform)
  installMacosWindowButtonsSync(window, process.platform)
  installWorkspaceWindowLifecycle({
    app,
    window,
    // A rebind keeps this OS window and changes its environment, so every
    // handler below reads the holder's current locator rather than the one it
    // was created with.
    kind: () => holder.locator,
    shouldQuit: () => isQuitting,
    // Closing hides and keeps the connection; the registry owns that transition.
    onCloseRequest: () => { getServerWindowRegistry().hideWindow(holder.locator) },
  })
  window.on('focus', () => { lastFocusedWorkspaceWindowKey = workspaceWindowLocatorKey(holder.locator) })
  window.on('closed', () => {
    const currentKey = workspaceWindowLocatorKey(holder.locator)
    if (workspaceWindows.get(currentKey) === window) workspaceWindows.delete(currentKey)
    workspaceWindowLocators.delete(window)
    if (mainWindow === window) mainWindow = null
  })
  window.on('resize', () => {
    if (window.isDestroyed()) return
    window.webContents.send(ELECTRON_EVENT_CHANNELS.windowResized)
  })

  const diagnosticsFile = electronHostDiagnosticsFile(process.env)
  const recordRendererDiagnostic = (detail: string) => {
    const sanitized = sanitizeHostDiagnostic(detail)
    appendHostDiagnostic(diagnosticsFile, `[renderer] ${sanitized}`)
    return sanitized
  }
  installRendererLifecycle({
    window,
    isQuitting: () => isQuitting,
    recordDiagnostic: recordRendererDiagnostic,
    writeSnapshot: reason => writeWindowSmokeSnapshot(window, reason),
    onRendererProcessGone: detail => {
      console.error(`[desktop] Electron renderer process exited: ${detail}`)
    },
    onRecoveryExhausted: detail => {
      console.error(`[desktop] Electron renderer recovery exhausted: ${detail}`)
      void showRendererRecoveryFailure({ window, isQuitting: () => isQuitting, dialog, app, detail })
        .catch(error => recordRendererDiagnostic(`[recovery-dialog-failed] ${String(error)}`))
    },
  })
  writeWindowSmokeSnapshot(window, 'after-create')

  void loadRendererEntry(window).catch((error) => {
    const detail = sanitizeHostDiagnostic(error instanceof Error ? error.message : String(error))
    console.error(`[desktop] failed to load Electron renderer: ${detail}`)
    writeWindowSmokeSnapshot(window, 'renderer-load-failed')
    dialog.showErrorBox(
      '启动错误 / Startup Error',
      `桌面界面加载失败，请重启应用。如果问题持续存在，请附上诊断日志反馈。\n\nThe desktop interface could not be loaded. Restart the app and include diagnostics when reporting the problem.\n\n${detail}`,
    )
  })

  return {
    show: () => { if (!window.isDestroyed()) window.show() },
    focus: () => { if (!window.isDestroyed()) window.focus() },
    hide: () => { if (!window.isDestroyed()) window.hide() },
    destroy: () => { if (!window.isDestroyed()) window.destroy() },
    isDestroyed: () => window.isDestroyed(),
    isVisible: () => !window.isDestroyed() && window.isVisible(),
    isMinimized: () => !window.isDestroyed() && window.isMinimized(),
    restore: () => { if (!window.isDestroyed()) window.restore() },
  }
}

/**
 * Session-level wiring shared by every workspace window. It is installed once
 * on the default session and resolves everything per requesting window, so a
 * second window never replaces the first window's policy.
 */
function configureWorkspaceRendererSession(window: BrowserWindow) {
  if (workspaceRendererSessionConfigured) return
  workspaceRendererSessionConfigured = true
  const rendererSession = window.webContents.session
  const isMainAppUrl = createRendererUrlMatcher(rendererEntry())
  configureMainRendererCsp(
    rendererSession.webRequest,
    {
      resolveAllowedRemoteUrls: () => openRemoteWindowServerUrls(),
      isMainRendererDocument: details =>
        details.resourceType === 'mainFrame'
        && isWorkspaceWindowWebContentsId(details.webContentsId)
        && isMainAppUrl(details.url),
      onPolicyApplied: (origins) => {
        appliedMainRendererCspHttpOrigins = new Set(origins.httpOrigins)
      },
    },
  )
  configureLocalServerRequestAuth(
    rendererSession.webRequest,
    resolveWorkspaceWindowServerAccess,
    details => isAllowlistedWorkspaceWindowMediaRequest(details),
  )
  // Audio capture (dictation) is limited to application windows showing the app
  // entry: the main window and the detached trace window, which renders the same
  // chat input. Preview and workspace pages use their own partitions. Other
  // permissions stay as before.
  installMicrophonePermissions(rendererSession, {
    isAppContents: contents => {
      const owner = BrowserWindow.fromWebContents(contents)
      return !!owner && !owner.isDestroyed()
    },
    isAppUrl: isMainAppUrl,
    systemPreferences,
  })
}

async function createMainWindow() {
  const registry = getServerWindowRegistry()
  let serverUrl: string | null = null
  try {
    serverUrl = await getServerRuntime().getServerUrl()
  } catch (error) {
    console.error('[desktop] failed to start Electron server sidecar', error)
  }
  try {
    await registry.startup({
      serverUrl,
      authToken: getServerRuntime().getLocalAccessToken(),
    })
  } catch (error) {
    // The local window still has to exist so the user can see the failure and
    // restart the service from inside it.
    console.error('[desktop] failed to boot the local service during startup', error)
    registry.openWindow({ mode: 'local' }, {
      mode: 'local',
      profileId: LOCAL_SERVER_PROFILE_ID,
      serverUrl: null,
      authToken: getServerRuntime().getLocalAccessToken(),
    })
  }
  const window = mainWindow
  if (!window || window.isDestroyed()) return
  await installRendererContextMenu(
    window,
    () => readLocalePreference(app) ?? resolveSupportedLocale(app.getPreferredSystemLanguages()),
  )
  installPreventSleepLifecycle(window.webContents, preventSleepService)
  installIdlePowerLifecycle(window.webContents, () => idlePowerService, () => { idlePowerRendererGeneration += 1 })
  installPreviewCleanupOnRendererNavigation(window.webContents, () => {
    previewService?.close()
    // A renderer reload discards every workspace tab, so the pages behind them
    // have to go too rather than linger as orphaned webContents.
    workspaceBrowserService?.closeAll()
  })
  setNotificationBadge = createNotificationBadge({
    platform: process.platform, app, window,
    loadWindowsIcons: () => nativeImage.createFromBuffer(
      readFileSync(path.join(appRoot(), 'src-tauri', 'icons', 'windows', 'taskbar-badges.png')),
    ),
  })

  const startHidden = !areStorageWritesFrozen() && !initialHiddenLaunchConsumed && shouldStartHiddenAtLogin({ app })
  initialHiddenLaunchConsumed = true
  if (startHidden) {
    // The registry raises the window it creates; a hidden login launch has to
    // put it back before anything is painted.
    registry.hideWindow({ mode: 'local' })
    return
  }
  showMainWindow(window, app)
  refreshWindowsDragHitTest(window, process.platform)
  writeWindowSmokeSnapshot(window, 'after-final-show')
}

if (!acquireSingleInstanceLock(app, () => lastFocusedWorkspaceWindow())) {
  process.exit(0)
}

registerIpcHandlers()

app.whenReady().then(async () => {
  applyWindowsAppUserModelId(app)
  clearAppManagedPortableEnv()
  let validation = false
  try {
    validation = await getDataMigration().recover() === 'validate'
    applyStartupPortableMode(app)
  } catch (error) {
    setStorageWritesFrozen(true)
    dialog.showErrorBox('数据目录不可用 / Data directory unavailable', error instanceof Error ? error.message : 'Migration recovery failed')
    await createMainWindow()
    return
  }
  if (validation) process.env.CC_HAHA_MIGRATION_VALIDATION = '1'
  powerMonitor.on('suspend', () => {
    idlePowerService?.stop()
    publicAccessManager?.systemSuspended()
  })
  powerMonitor.on('resume', () => {
    if (isQuitting) return
    idlePowerService?.start()
    publicAccessManager?.systemResumed()
    void p2pTerminator?.refresh()
  })
  powerMonitor.on('lock-screen', () => { if (idlePowerService?.getState().countdown) idlePowerService.cancel('user-activity') })
  installSystemAppearanceWatch()
  screen.on('display-metrics-changed', (_event, _display, changedMetrics) => {
    if (changedMetrics.includes('scaleFactor') || changedMetrics.includes('bounds')) {
      previewService?.refreshBounds()
    }
  })
  // Launch always boots the local service and opens only the local window; the
  // persisted active profile only highlights the switcher, so it is ignored here.
  try {
    await getServerRuntime().startServer()
    if (validation) {
      await getServerRuntime().validateMigrationStartup()
      await getDataMigration().completeValidation()
      validation = false
      await getServerRuntime().activateAfterMigrationValidation()
      delete process.env.CC_HAHA_MIGRATION_VALIDATION
    }
  } catch (error) {
    if (validation) {
      try {
        await getServerRuntime().stopAllAndWait()
        await getDataMigration().failValidation(error)
        delete process.env.CC_HAHA_MIGRATION_VALIDATION
        clearAppManagedPortableEnv()
        applyStartupPortableMode(app)
        serverRuntime = null
        await getServerRuntime().startServer().catch(startError => console.error('[desktop] original directory restart failed', startError))
      } catch (recoveryError) {
        setStorageWritesFrozen(true)
        dialog.showErrorBox('数据目录不可用 / Data directory unavailable', recoveryError instanceof Error ? recoveryError.message : 'Migration recovery failed')
        await createMainWindow()
        return
      }
    } else console.error('[desktop] failed to start Electron server sidecar', error)
  }
  await installApplicationMenu(app, () => mainWindow)
  if (shouldInstallTray(process.platform)) {
    trayController = await installTray({
      app,
      desktopRoot: appRoot(),
      labels: TRAY_LABELS[resolveHostLocale()],
      // The tray shows the windows that exist right now, so it reads the
      // registry rather than a snapshot taken when it was installed.
      readState: () => ({
        remoteWindows: getServerWindowRegistry().listSnapshots()
          .filter(snapshot => snapshot.mode === 'remote')
          .map((snapshot) => ({
            profileId: snapshot.profileId,
            label: getServerProfileManager().getRemoteConnectionById(snapshot.profileId)
              ? currentServerProfilesState().profiles.find(p => p.id === snapshot.profileId)?.name
                ?? snapshot.profileId
              : snapshot.profileId,
          })),
        localServiceRunning: isLocalSidecarRunning(),
      }),
      show: () => { focusLastWorkspaceWindow() },
      openLocalWindow: () => {
        void openWorkspaceWindow({ mode: 'local' })
          .then(() => { broadcastServerProfileChanged() })
          .catch(error => console.error('[desktop] tray failed to open the local window', error))
      },
      showRemoteWindow: (profileId) => {
        const registry = getServerWindowRegistry()
        const locator: ServerWindowLocator = { mode: 'remote', profileId }
        if (!registry.hasWindow(locator)) return
        // Raising through the registry restores, shows and focuses, and keeps
        // the connection bound to the window that already holds it.
        registry.showWindow(locator)
      },
      stopLocalService: () => {
        void stopLocalServiceFromTray()
          .catch(error => console.error('[desktop] tray failed to stop the local service', error))
      },
      toggleUsageWidget: () => {
        void getUsageWidgetWindowController().toggle()
      },
      quit: () => {
        isQuitting = true
        app.quit()
      },
    }).catch(error => {
      console.error('[desktop] failed to create Electron tray', error)
      return null
    })
  }
  await createMainWindow()
  scheduleNotificationSmoke({
    env: process.env,
    NotificationClass: Notification,
    onAction: emitNotificationAction,
  })

  app.on('activate', () => {
    const window = lastFocusedWorkspaceWindow()
    if (window) {
      showMainWindow(window, app)
      return
    }
    void createMainWindow()
  })

  // A saved tunnel can wait on cloudflared and public network verification.
  // Finish local startup first so its settings and stop controls stay available.
  if (!isQuitting) {
    void getPublicAccessManager().restore().catch(() => {})
  }
})

app.on('window-all-closed', () => {
  if (isQuitting && process.platform !== 'darwin') app.quit()
})

app.on('before-quit', event => {
  isQuitting = true
  if (dataMigration?.running) {
    event.preventDefault()
    dataMigration.cancelActive()
    void dataMigration.wait().then(() => app.quit())
    return
  }
  if (quitCleanupFinished) return
  event.preventDefault()
  if (quitCleanupStarted) return
  quitCleanupStarted = true
  const cleanupSteps = {
    preventSleep: () => preventSleepService.dispose(),
    idlePower: () => idlePowerService?.dispose(),
    // Every workspace window persists under its own kind, so quitting cannot
    // let one window's frame overwrite another's.
    window: () => {
      for (const [key, window] of workspaceWindows) {
        if (window.isDestroyed()) continue
        saveWorkspaceWindowState(app, window, parseWorkspaceWindowLocatorKey(key))
      }
    },
    tray: () => { trayController?.dispose() },
    usageMenuBarTray: () => { usageMenuBarTrayController?.dispose() },
    terminal: () => { terminalService?.killAll() },
    preview: () => { previewService?.close() },
    workspaceBrowser: () => { workspaceBrowserService?.closeAll() },
    pet: () => { petWindowController?.dispose() },
    usageWidget: () => { usageWidgetWindowController?.dispose() },
    themeDiy: () => { if (themeDiyWindow && !themeDiyWindow.isDestroyed()) themeDiyWindow.destroy() },
  }
  // A destroyed native view or PTY can throw during cleanup. Keep going so a
  // failed resource cannot leave every later quit blocked by cleanupStarted.
  for (const [resource, cleanup] of Object.entries(cleanupSteps)) {
    try {
      cleanup()
    } catch (error) {
      console.error(`[desktop] ${resource} cleanup failed during quit`, error)
    }
  }
  trayController = null
  usageMenuBarTrayController = null
  petWindowController = null
  usageWidgetWindowController = null
  themeDiyWindow = null
  // Keep Electron (and the server's stdout/stderr pipes) alive until the server
  // has waited for its CLI children to finish their graceful cleanup. The CLI
  // owns the launchd-reparented Computer Use helper, so exiting the host first
  // can strand its active turn across an immediate app restart.
  void (async () => {
    try {
      // Phones get a closed direct connection instead of a dead one. The host
      // bounds its own goodbye, and the tunnel shuts down meanwhile.
      const directConnectionsClosed = (async () => {
        try {
          await p2pTerminator?.dispose()
        } catch {
          console.error('[desktop] direct connection cleanup failed during quit')
        }
      })()
      try {
        await publicAccessManager?.dispose()
      } catch {
        // Provider errors may contain credentials. A tunnel cleanup failure
        // must never bypass the sidecar's graceful shutdown.
        console.error('[desktop] public access cleanup failed during quit')
      }
      if (typeof hostTunnelManager !== 'undefined' && hostTunnelManager) {
        try {
          await hostTunnelManager.dispose()
        } catch {
          console.error('[desktop] host tunnel cleanup failed during quit')
        }
      }
      await directConnectionsClosed
      if (typeof browserUseBridge !== 'undefined' && browserUseBridge) {
        try {
          await browserUseBridge.dispose()
        } catch {
          console.error('[desktop] browser use bridge cleanup failed during quit')
        }
        browserUseBridge = null
      }
      if (typeof workspaceBrowserSessionConfigured !== 'undefined' && workspaceBrowserSessionConfigured) {
        try {
          await Promise.race([
            workspaceBrowserSession().cookies.flushStore(),
            new Promise(resolve => setTimeout(resolve, 1_500)),
          ])
        } catch {
          console.error('[desktop] workspace browser cookie flush failed during quit')
        }
      }
      await getServerRuntime().stopAllAndWait()
    } catch (error) {
      console.error('[desktop] graceful server shutdown failed', error)
    } finally {
      quitCleanupFinished = true
      app.quit()
    }
  })()
})
