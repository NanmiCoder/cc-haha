import type { IdlePowerSettings, IdlePowerState } from '../idlePower'
import type {
  AppMode as SettingsAppMode,
  AppModeConfig as SettingsAppModeConfig,
} from '../../types/settings'
import type { Locale } from '../../i18n/locale'

// Version 4 requires fresh consent for the Cloudflare public connection modes.
export const PUBLIC_ACCESS_CONSENT_VERSION = 4

export type DesktopHostKind = 'browser' | 'electron'

export type DesktopHostCapability =
  | 'appMode'
  | 'clipboard'
  | 'dialogs'
  | 'notifications'
  | 'previewWebview'
  | 'serverWindows'
  | 'workspaceBrowser'
  | 'shell'
  | 'terminal'
  | 'updates'
  | 'windowControls'
  | 'zoom'

export type DesktopHostCapabilities = Record<DesktopHostCapability, boolean>

export type DesktopHostUnlisten = () => void

export type DesktopPetInteractiveRegion = {
  x: number
  y: number
  width: number
  height: number
}

export type DesktopUsageWidgetBoundsState = {
  compact: boolean
  alwaysOnTop: boolean
  snappedTop: boolean
}

export type DesktopUsageWidgetDrag = {
  phase: 'start' | 'move' | 'end'
  x: number
  y: number
}

export type DesktopUsageWidgetMenuBarSync = {
  enabled: boolean
  title?: string
  tooltip?: string
}

export type DesktopUsageWidgetSettingsTab = 'general' | 'providers'

export type DesktopUsageWidgetTheme = 'white' | 'dark'

export type DialogFileFilter = {
  name: string
  extensions: string[]
}

export type DialogOpenOptions = {
  directory?: boolean
  multiple?: boolean
  title?: string
  defaultPath?: string
  filters?: DialogFileFilter[]
}

export type DialogSaveOptions = {
  title?: string
  defaultPath?: string
  filters?: DialogFileFilter[]
}

/**
 * What the renderer settled on, reported to the native shell so the window
 * background and the OS-drawn chrome can match it.
 */
export type AppliedAppearance = {
  isDark: boolean
  /** Base background of the applied theme, as a CSS hex color. */
  background: string
  /**
   * Base background of the user's light theme, also as a hex color. Carried
   * separately so a shell that cached this at night knows which light theme to
   * repaint when it next starts in the morning.
   */
  lightBackground: string
  /** Dark preference, even when the currently applied theme is light. Older hosts may omit it. */
  darkBackground?: string
  /** Whether the renderer is tracking the OS setting rather than a fixed pick. */
  followSystem: boolean
}

export type NotificationPermissionState = 'granted' | 'denied' | 'default'

export type DesktopNotificationOptions = {
  title: string
  body?: string
  icon?: string
  id?: number
  extra?: Record<string, unknown>
  target?: unknown
}

export type DesktopUpdateDownloadEvent =
  | {
      event: 'Started'
      data: {
        contentLength?: number | null
      }
    }
  | {
      event: 'Progress'
      data: {
        chunkLength: number
      }
    }
  | {
      event: 'Finished'
    }

export type DesktopUpdate = {
  version: string
  body?: string | null
  download(onEvent?: (event: DesktopUpdateDownloadEvent) => void): Promise<void>
  install(): Promise<void>
  close(): Promise<void>
}

export type DesktopUpdateCheckOptions = {
  proxy?: string
}

export type TerminalSpawnOptions = {
  /** Correlates events that can arrive before the spawn IPC reply. */
  requestId?: string
  cwd?: string
  cols: number
  rows: number
}

export type TerminalSession = {
  session_id: number
  shell: string
  cwd: string
}

export type TerminalOutputEvent = {
  /** Correlates events that can arrive before the spawn IPC reply. */
  requestId?: string
  session_id: number
  data: string
}

export type TerminalExitEvent = {
  /** Correlates events that can arrive before the spawn IPC reply. */
  requestId?: string
  session_id: number
  code: number
  signal?: string | null
}

export type PreviewBounds = {
  x: number
  y: number
  width: number
  height: number
}

export type PreviewEvent = {
  type: string
  payload?: unknown
}

export type PreviewCaptureMessage = {
  v: 1
  type: 'capture'
  kind: 'full'
}

export type PreviewPickerMessage = {
  v: 1
} & (
  | {
      type: 'enter-picker'
      persistent?: boolean
      mode?: 'single' | 'batch'
      label?: number
      copy?: {
        cancel: string
        send: string
        queueAndContinue: string
        add: string
        descriptionPlaceholder: string
      }
    }
  | { type: 'exit-picker' }
  | { type: 'undo-selection'; itemId: string }
  | { type: 'clear-selection-draft' }
  | { type: 'commit-selection-draft' }
)

export type PreviewBrowserControlsMessage = {
  v: 1
  type: 'browser-controls'
  zoomFactor: number
  appZoom: number
  copy: { zoom: string; zoomOut: string; zoomIn: string; zoomReset: string }
  colors: { background: string; foreground: string; muted: string; border: string; hover: string; focus: string; shadow: string }
}

export type PreviewHostMessage = PreviewCaptureMessage | PreviewPickerMessage | PreviewBrowserControlsMessage

/**
 * Multi-page browser host. Every method names its page, so a second page never
 * navigates the first and unmounting a React surface never destroys a page.
 */
export type WorkspaceBrowserCaptureKind = 'full' | 'viewport'

export type WorkspaceBrowserMenuAction =
  | 'find' | 'print' | 'zoomIn' | 'zoomOut' | 'zoomReset'
  | 'capture' | 'pickElement' | 'downloads' | 'history' | 'openExternal'

export type WorkspaceBrowserMenuOptions = {
  /** Anchor in renderer CSS pixels; the main process converts it using host zoom. */
  x: number
  y: number
  labels: Record<WorkspaceBrowserMenuAction | 'zoom', string>
  zoomFactor: number
  hasPage: boolean
  canOpenExternal: boolean
}

export type WorkspaceBrowserFindOptions = {
  forward?: boolean
  findNext?: boolean
  matchCase?: boolean
}

export type WorkspaceBrowserDownload = {
  id: string
  filename: string
  savePath: string | null
  receivedBytes: number
  totalBytes: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
}

export type WorkspaceBrowserHistoryEntry = {
  url: string
  title: string
  visitedAt: number
}

/**
 * Everything the host reports back, always carrying `tabId`.
 *
 * A late event for a page that has already been closed is dropped by the
 * controller rather than applied to whatever took its slot — the id is what
 * makes that check possible.
 */
export type WorkspaceBrowserEvent =
  | { type: 'shortcut'; tabId: string; action: import('../workspace/shortcuts').WorkspaceShortcutAction }
  | {
      type: 'state'
      tabId: string
      url: string
      title: string
      canGoBack: boolean
      canGoForward: boolean
      loading: boolean
      navigationId?: number
      navigationOutcome?: 'idle' | 'pending' | 'succeeded' | 'failed'
      zoomFactor?: number
      annotationActive?: boolean
    }
  | {
      type: 'failed'
      tabId: string
      url: string
      errorCode: number
      errorDescription: string
      navigationId?: number
    }
  /** `window.open`, `target=_blank` and popups all land here as a new tab. */
  | { type: 'new-window'; tabId: string; url: string }
  | { type: 'found'; tabId: string; activeMatchOrdinal: number; matches: number }
  | { type: 'screenshot'; tabId: string; dataUrl: string; kind: WorkspaceBrowserCaptureKind }
  | { type: 'download'; tabId: string; download: WorkspaceBrowserDownload }
  | { type: 'history'; tabId: string; entries: WorkspaceBrowserHistoryEntry[] }
  /** The in-page selection agent speaking; payload shape is the legacy one. */
  | { type: 'agent'; tabId: string; message: unknown }
  /** The page died (crash, host teardown, idle eviction, or resource guard). */
  | { type: 'destroyed'; tabId: string; reason: 'crashed' | 'closed' | 'suspended' | 'resource-limit' }

export type BrowserUseControlState = 'idle' | 'active' | 'takeover'

export type BrowserUseTargetRect = {
  x: number
  y: number
  width: number
  height: number
}

export type BrowserUseHostEvent =
  | {
      type: 'ensure-tab'
      requestId: string
      sessionId?: string
      tabId?: string
      url?: string
      focus?: boolean
      revealWorkbench?: boolean
      createNew?: boolean
    }
  | {
      type: 'focus-tab'
      tabId: string
      sessionId?: string
      revealWorkbench?: boolean
    }
  | {
      type: 'close-tab'
      tabId: string
      sessionId?: string
    }
  | {
      type: 'control-state'
      tabId: string
      state: BrowserUseControlState
      actionLabel?: string
      takeoverReason?: string
      sessionId?: string
      showOverlay?: boolean
      autoReveal?: boolean
    }
  | {
      type: 'move-cursor'
      tabId: string
      moveId: string
      x: number
      y: number
      targetRect?: BrowserUseTargetRect
      durationMs: number
      label?: string
    }
  | {
      type: 'click-ripple'
      tabId: string
      x: number
      y: number
      button?: 'left' | 'right' | 'middle'
    }

export type BrowserUseTabReadyPayload = {
  requestId: string
  tabId: string
  ok: boolean
  error?: string
}

export type BrowserUseCursorArrivedPayload = {
  moveId: string
  tabId: string
  skipped?: boolean
}

export type BrowserUseUserActionPayload = {
  tabId: string
  action: 'takeover' | 'resume' | 'stop' | 'cancel'
  reason?: string
}

type DesktopPetBase = {
  id: string
  displayName: string
  description: string
  mimeType: 'image/png' | 'image/webp'
  dataUrl: string
}

export type DesktopAtlasPet = DesktopPetBase & {
  spriteVersionNumber: 2
  spritesheetPath: string
}

export type DesktopImagePet = DesktopPetBase & {
  manifestVersion: 1
  spriteVersionNumber: 1
  imagePath: string
  motionProfile: 'soft-spring-v1'
}

export type DesktopPet = DesktopAtlasPet | DesktopImagePet

export type DesktopPetLoadError = {
  entry?: string
  code: string
  message: string
}

export type DesktopPetListResult = {
  pets: DesktopPet[]
  errors: DesktopPetLoadError[]
}

export type DesktopPetCreateInput = {
  slug: string
  displayName: string
  description: string
  dialogTitle?: string
  dialogFilterName?: string
}

export type DesktopPetCreateResult =
  | { id: string }
  | { errorCode: string }

export type DesktopPetSheetPickInput = {
  dialogTitle?: string
  dialogFilterName?: string
}

/** Decoded pixels of a user-picked action sheet, ready to be normalized on a canvas. */
export type DesktopPetSourceSheet = {
  bytes: Uint8Array
  mimeType: 'image/png' | 'image/webp'
  width: number
  height: number
}

export type DesktopPetSheetPickResult =
  | DesktopPetSourceSheet
  | { errorCode: string }

export type DesktopPetCreateFromAtlasBytesInput = {
  slug: string
  displayName: string
  description: string
  atlasData: Uint8Array
  mimeType: 'image/png' | 'image/webp'
}

export type DesktopPetWindowDrag = {
  phase: 'start' | 'move' | 'end'
  x: number
  y: number
}

/**
 * Which side of the mascot the host wants the activity panel drawn on.
 *
 * The mascot is clamped to the display edge through the window's transparent
 * padding, so at a display edge the wider panel that shares that padding ends
 * up off-screen. Only the host knows the window position and the work area, so
 * it decides and the renderer follows.
 */
export type DesktopPetPanelPlacement = {
  vertical: 'above' | 'below'
  horizontal: 'center' | 'left' | 'right'
}

export type AppModeConfig = SettingsAppModeConfig

export type AppModeSetInput = {
  mode: SettingsAppMode
  portableDir: string | null
}

export type MigrationPreview = {
  id: string
  sourceDir: string
  targetDir: string
  files: number
  bytes: number
  activeTasks: number
}

export type MigrationStatus = {
  id: string
  sourceDir: string
  targetDir: string
  stage: 'preparing' | 'quiescing' | 'copying' | 'verifying' | 'committing' | 'restarting' | 'completed' | 'cancelled' | 'failed'
  files: number
  totalFiles: number
  bytes: number
  totalBytes: number
  error?: string
  cancellable: boolean
}

export type DesktopPublicAccessConfiguration = {
  mode: 'quick' | 'named'
  customUrl: string
  localPort: number
  /** Write-only. Omitted or empty retains the saved named-tunnel token. */
  tunnelToken?: string
}

export type DesktopPublicAccessStatus = Omit<DesktopPublicAccessConfiguration, 'tunnelToken'> & {
  state: 'unconfigured' | 'disabled' | 'connecting' | 'online' | 'reconnecting' | 'failed'
  publicUrl: string | null
  /** `token`: Cloudflare refused the saved credential. `route`: while waiting, the tunnel's pushed routes send no hostname to the local gateway. */
  error: 'network' | 'configuration' | 'stop' | 'runtime' | 'proxy' | 'token' | 'route' | null
  tokenSet: boolean
  /** The tunnel UUID inside the saved token, which is also visible in the Cloudflare dashboard. */
  tunnelId: string | null
  /** `routing`: the named tunnel is connected and waits for a Cloudflare route to the local gateway. */
  phase: 'preparing' | 'connecting' | 'routing' | 'checking' | null
  autoStart: boolean
  consentVersion: number
  migrationRequired: boolean
  /** Paired phones may upgrade to a direct (P2P) path. Absent on hosts without P2P. */
  p2pEnabled?: boolean
  /**
   * While remote access is on (or reconnecting) the computer does not idle-sleep;
   * the display may still sleep and closing a lid still sleeps. Absent on hosts
   * that cannot hold a power assertion.
   */
  keepAwake?: boolean
  /**
   * The desktop's direct-connection endpoint: `off` while it is not wanted,
   * `starting` until it runs, `ready` once it runs, `failed` while it backs off
   * after a crash or has given up until the next change. Absent on hosts without P2P.
   */
  p2pState?: 'off' | 'starting' | 'ready' | 'failed'
}

export type ServerProfileMode = 'local' | 'remote'

export type ServerProfileSummary = {
  id: string
  name: string
  mode: ServerProfileMode
  baseUrl: string
  defaultWorkDir: string | null
  tokenSet: boolean
  tokenPreview: string | null
  lastConnectedAt: string | null
  lastKnownHost: string | null
  lastKnownOs: string | null
  lastKnownVersion: string | null
}

export type ServerProfileSaveInput = {
  id?: string
  name: string
  baseUrl: string
  /** Write-only: empty or omitted when editing retains the saved token. */
  token?: string
  defaultWorkDir?: string | null
}

export type ServerConnectionTestInput = {
  profileId?: string
  baseUrl: string
  token?: string
}

export type ServerConnectionTestResult = {
  ok: boolean
  latencyMs: number
  serverUrl: string
  serverVersion?: string
  protocolVersion?: number
  protocolCompatible?: boolean
  serverMode?: 'local' | 'remote'
  authKind?: string
  hostInfo?: {
    hostname: string
    platform: string
    arch: string
    osRelease?: string
  }
  capabilities?: Record<string, boolean>
  workspaceRoots?: string[]
  insecurePublicHttp?: boolean
  error?: string
}

export type ServerPairingClaimInput = {
  baseUrl: string
  code: string
  deviceName?: string
}

export type ServerPairingClaimResult = {
  ok: boolean
  latencyMs: number
  serverUrl: string
  token?: string
  tokenId?: string
  tokenName?: string
  serverVersion?: string
  protocolVersion?: number
  protocolCompatible?: boolean
  serverMode?: ServerProfileMode
  hostInfo?: {
    hostname: string
    platform: string
    arch: string
    osRelease?: string
  }
  capabilities?: Record<string, boolean>
  workspaceRoots?: string[]
  insecurePublicHttp?: boolean
  code?: string
  error?: string
}

export type ParsedServerConnectInput = {
  baseUrl: string
  name?: string
  defaultWorkDir?: string
  token?: string
  pairCode?: string
}

export type LocalProviderSyncCandidate = {
  id: string
  name: string
  presetId: string
  baseUrl: string
  apiFormat: string
  hasLocalProxy: boolean
  hasPrivateLanBaseUrl?: boolean
  portability: 'ready' | 'local-only'
  reason?: string
}

export type LocalSkillSyncCandidate = {
  name: string
  description: string
  rootFlavor: 'claude' | 'agents'
  lane: 'market' | 'pure-markdown' | 'script-review'
  marketId?: string
  marketSource?: string
  marketOwner?: string
  incompatibleReason?: string
  fileCount: number
  warnings: string[]
}

export type LocalMcpSyncCandidate = {
  name: string
  transport: 'http' | 'sse' | 'stdio'
  command?: string
  portability: 'ready' | 'needs-preflight' | 'script-review' | 'local-only'
  reason?: string
  config: Record<string, unknown>
}

export type LocalConfigSyncInventory = {
  providers: LocalProviderSyncCandidate[]
  localOAuth: {
    claude: boolean
    openai: boolean
    grok: boolean
    deepseek: boolean
  }
  skills: LocalSkillSyncCandidate[]
  mcpServers: LocalMcpSyncCandidate[]
  portableSettings: Record<string, unknown>
}

export type LocalSkillUploadBundle = {
  name: string
  files: Array<{
    path: string
    contentBase64: string
    executable?: boolean
  }>
  totalBytes: number
}

export type OAuthLoopbackStartInput = {
  callbackPath: string
  preferredPort?: number
}

export type OAuthLoopbackStartResult = {
  relayId: string
  port: number
  redirectUri: string
}

export type OAuthLoopbackWaitResult =
  | { ok: true; code: string; state: string; rawUrl: string }
  | { ok: false; error: string }

export type LocalRuntimeBusyState = {
  localRunning: boolean
  activeTasks: number
  publicAccessActive: boolean
}

export type ServerSwitchOptions = {
  profileId: string
  localSidecarPolicy?: 'auto' | 'stop' | 'keep'
}

export type ServerProfilesState = {
  activeProfileId: string
  activeMode: ServerProfileMode
  localSidecarRunning: boolean
  profiles: ServerProfileSummary[]
}

export type ServerSwitchResult =
  | {
      status: 'switched'
      state: ServerProfilesState
      serverUrl: string
      authToken: string | null
    }
  | {
      status: 'confirm_local_busy'
      busy: LocalRuntimeBusyState
    }

/** Names the workspace window kind a renderer asks the host to open or focus. */
export type ServerWindowLocator =
  | { mode: 'local' }
  | { mode: 'remote'; profileId: string }

/** The connection a workspace window is bound to, as the renderer sees it. */
export type ServerWindowConnection = {
  mode: ServerProfileMode
  /** `local` for the local window, the remote profile id otherwise. */
  profileId: string
  serverUrl: string | null
  authToken: string | null
}

export type ServerWindowSnapshot = {
  mode: ServerProfileMode
  profileId: string
  serverUrl: string | null
  visible: boolean
  needsReconnect: boolean
}

export type ServerWindowStateChange =
  | { type: 'window-opened'; window: ServerWindowSnapshot }
  | { type: 'window-shown'; window: ServerWindowSnapshot }
  | { type: 'window-hidden'; window: ServerWindowSnapshot }
  | { type: 'window-destroyed'; window: ServerWindowSnapshot }
  | { type: 'connection-changed'; window: ServerWindowSnapshot }
  | { type: 'needs-reconnect'; window: ServerWindowSnapshot }
  | { type: 'local-service-changed'; running: boolean }

/**
 * The busy policy the main process validates last when a window leaves the
 * local service for a remote environment.
 */
export type ServerWindowBusyPolicy = 'ask' | 'keep' | 'stop'

export type ServerWindowBusyDecision =
  | { action: 'proceed'; busy: LocalRuntimeBusyState }
  | { action: 'confirm'; busy: LocalRuntimeBusyState }
  | { action: 'keep'; busy: LocalRuntimeBusyState }
  | { action: 'stopped'; busy: LocalRuntimeBusyState }

export type ServerWindowOpenResult =
  | { status: 'switched'; window: ServerWindowSnapshot }
  | { status: 'confirm_local_busy'; busy: LocalRuntimeBusyState }

export type DesktopLaunchAtLoginStatus = {
  /** Whether the current OS and build can manage login items. */
  supported: boolean
  /** Whether the app is registered to open automatically at OS login. */
  openAtLogin: boolean
  /** Whether the app is configured to stay hidden when launched at OS login. */
  openAsHidden: boolean
  /** Whether starting hidden at login is reliably supported on this OS version. */
  openAsHiddenSupported: boolean
  /** macOS 13+ requires approval in System Settings -> General -> Login Items. */
  requiresApproval: boolean
  /** Explains why `supported` is false on this runtime. */
  reason?: 'unsupported-platform' | 'unpackaged'
}

export type DesktopLaunchAtLoginOptions = {
  openAtLogin: boolean
  openAsHidden?: boolean
}
export type DesktopHostTunnelMode = 'quick' | 'named'

export type DesktopHostTunnelStartInput = {
  mode: DesktopHostTunnelMode
  tunnelToken?: string
  customUrl?: string
  keepAwake?: boolean
}

export type DesktopHostTunnelStatus = {
  running: boolean
  starting: boolean
  mode: DesktopHostTunnelMode
  publicUrl: string | null
  targetPort: number | null
  keepAwake: boolean
  error: string | null
  errorCode: 'runtime' | 'network' | 'configuration' | 'proxy' | 'token' | 'route' | null
}

export type DesktopHost = {
  serverProfiles: {
    getState(): Promise<ServerProfilesState>
    save(input: ServerProfileSaveInput): Promise<{ profile: ServerProfileSummary; state: ServerProfilesState }>
    delete(id: string): Promise<{ state: ServerProfilesState; switchedToLocal: boolean; serverUrl?: string; authToken?: string | null }>
    testConnection(input: ServerConnectionTestInput): Promise<ServerConnectionTestResult>
    claimPairing(input: ServerPairingClaimInput): Promise<ServerPairingClaimResult>
    switchProfile(options: ServerSwitchOptions): Promise<ServerSwitchResult>
    stopLocalSidecar(): Promise<ServerProfilesState>
    onProfileChanged(handler: (state: ServerProfilesState) => void): Promise<DesktopHostUnlisten>
  }
  serverWindows: {
    /**
     * Opens or shows and focuses the window for `locator`, bound to its own
     * connection. Opening a remote window never stops the local service.
     */
    open(locator: ServerWindowLocator): Promise<ServerWindowSnapshot>
    /** The connection this window is bound to, or null when it is not a workspace window. */
    getOwnConnection(): Promise<ServerWindowConnection | null>
    /**
     * Points this window at `profileId`. Reconnecting the same profile refreshes
     * its connection; another profile focuses that profile's window when one
     * already exists and otherwise opens it, leaving this window untouched.
     *
     * This never repoints the calling window at a different environment — use
     * `rebindOwnWindow` for that.
     */
    switchOwnConnection(
      profileId: string,
      busyPolicy?: ServerWindowBusyPolicy,
    ): Promise<ServerWindowOpenResult>
    /**
     * Repoints **this** window at `profileId`, so the window the user is
     * looking at becomes the target environment instead of a second window
     * being opened for it.
     *
     * The caller must have established that `profileId` has no window yet;
     * rebinding onto an occupied environment is rejected rather than orphaning
     * that window. Leaving the local service for a remote profile runs the busy
     * policy first, exactly as `switchOwnConnection` does.
     */
    rebindOwnWindow(
      profileId: string,
      busyPolicy?: ServerWindowBusyPolicy,
    ): Promise<ServerWindowOpenResult>
    /** Every workspace window the host currently holds, hidden ones included. */
    list(): Promise<ServerWindowSnapshot[]>
    onWindowsChanged(handler: (change: ServerWindowStateChange) => void): Promise<DesktopHostUnlisten>
  }
  hostTunnel?: {
    getStatus(): Promise<DesktopHostTunnelStatus>
    start(input: DesktopHostTunnelStartInput): Promise<DesktopHostTunnelStatus>
    stop(): Promise<DesktopHostTunnelStatus>
    setKeepAwake(enabled: boolean): Promise<DesktopHostTunnelStatus>
    onStatusChanged?(handler: (status: DesktopHostTunnelStatus) => void): Promise<DesktopHostUnlisten>
  }
  localSync?: {
    scan(): Promise<LocalConfigSyncInventory>
    readProviders(ids: string[]): Promise<Array<Record<string, unknown>>>
    readSkillBundle(input: { name: string; rootFlavor: 'claude' | 'agents' }): Promise<LocalSkillUploadBundle>
    startOAuthRelay(input: OAuthLoopbackStartInput): Promise<OAuthLoopbackStartResult>
    waitOAuthRelay(input: { relayId: string; timeoutMs?: number }): Promise<OAuthLoopbackWaitResult>
    cancelOAuthRelay(relayId: string): Promise<void>
  }
  publicAccess: {
    getStatus(): Promise<DesktopPublicAccessStatus>
    configure(configuration: DesktopPublicAccessConfiguration): Promise<DesktopPublicAccessStatus>
    start(consentVersion: number): Promise<DesktopPublicAccessStatus>
    stop(): Promise<DesktopPublicAccessStatus>
    setAutoStart(enabled: boolean): Promise<DesktopPublicAccessStatus>
    setP2PEnabled(enabled: boolean): Promise<DesktopPublicAccessStatus>
    setKeepAwake(enabled: boolean): Promise<DesktopPublicAccessStatus>
  }
  kind: DesktopHostKind
  isDesktop: boolean
  capabilities: DesktopHostCapabilities
  runtime: {
    getServerUrl(): Promise<string>
    getLocalAccessToken(): Promise<string | null>
  }
  app: {
    getVersion(): Promise<string>
    getLocalePreference(): Promise<Locale | null>
    setLocalePreference(locale: Locale): Promise<void>
    getPreferredSystemLanguages(): Promise<string[]>
    onLocaleChanged(handler: (locale: Locale) => void): Promise<DesktopHostUnlisten>
    getLaunchAtLoginStatus(): Promise<DesktopLaunchAtLoginStatus>
    setLaunchAtLogin(options: DesktopLaunchAtLoginOptions): Promise<DesktopLaunchAtLoginStatus>
  }
  commands: {
    invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>
  }
  power: {
    setPreventSleepWhileRunning(enabled: boolean): Promise<void>
    getIdleActionState(): Promise<IdlePowerState>
    configureIdleAction(settings: IdlePowerSettings): Promise<IdlePowerState>
    cancelIdleAction(): Promise<void>
    onIdleActionState(handler: (state: IdlePowerState) => void): Promise<DesktopHostUnlisten>
  }
  clipboard: {
    readText(): Promise<string>
    writeText(text: string): Promise<void>
  }
  files: {
    getPathForFile(file: File): string
    /** Reads a local image and returns a small data-URL thumbnail, or null. */
    readImagePreview(filePath: string): Promise<string | null>
  }
  events: {
    listen<T>(eventName: string, handler: (payload: T) => void): Promise<DesktopHostUnlisten>
  }
  webview: {
    onDragDropEvent(handler: (event: unknown) => void): Promise<DesktopHostUnlisten>
  }
  shell: {
    open(target: string): Promise<void>
    openPath(path: string): Promise<void>
  }
  pets: {
    list(): Promise<DesktopPetListResult>
    createFromImage(input: DesktopPetCreateInput): Promise<DesktopPetCreateResult | null>
    createFromAtlas(input: DesktopPetCreateInput): Promise<DesktopPetCreateResult | null>
    pickSourceSheet(input: DesktopPetSheetPickInput): Promise<DesktopPetSheetPickResult | null>
    createFromAtlasBytes(
      input: DesktopPetCreateFromAtlasBytesInput,
    ): Promise<DesktopPetCreateResult | null>
    openFolder(): Promise<void>
    show(): Promise<void>
    hide(): Promise<void>
    showContextMenu(closeLabel: string): Promise<boolean>
    dragWindow(payload: DesktopPetWindowDrag): Promise<DesktopPetPanelPlacement>
    setIgnoreMouseEvents(ignore: boolean): Promise<void>
    setInteractiveRegions(
      regions: DesktopPetInteractiveRegion[],
    ): Promise<DesktopPetPanelPlacement>
    focusMainWindow(): Promise<void>
    focusSession(sessionId: string): Promise<void>
    onNavigateSession(handler: (sessionId: string) => void): Promise<DesktopHostUnlisten>
    onVisibilityChanged(handler: (visible: boolean) => void): Promise<DesktopHostUnlisten>
    onPanelPlacementChanged(
      handler: (placement: DesktopPetPanelPlacement) => void,
    ): Promise<DesktopHostUnlisten>
  }
  usageWidget?: {
    show(options?: { compact?: boolean; alwaysOnTop?: boolean }): Promise<void>
    hide(): Promise<void>
    toggle(options?: { compact?: boolean; alwaysOnTop?: boolean }): Promise<boolean>
    setCompact(compact: boolean): Promise<DesktopUsageWidgetBoundsState>
    setAlwaysOnTop(alwaysOnTop: boolean): Promise<DesktopUsageWidgetBoundsState>
    snapToTop(): Promise<DesktopUsageWidgetBoundsState>
    dragWindow(payload: DesktopUsageWidgetDrag): Promise<DesktopUsageWidgetBoundsState>
    syncMenuBar(payload: DesktopUsageWidgetMenuBarSync): Promise<void>
    focusMainWindow(): Promise<void>
    openSettings(tab?: DesktopUsageWidgetSettingsTab): Promise<void>
    notifyPreferencesChanged(): Promise<void>
    getTheme?(): Promise<DesktopUsageWidgetTheme>
    onVisibilityChanged(handler: (visible: boolean) => void): Promise<DesktopHostUnlisten>
    onPreferencesChanged(handler: () => void): Promise<DesktopHostUnlisten>
    onThemeChanged?(handler: (theme: DesktopUsageWidgetTheme) => void): Promise<DesktopHostUnlisten>
  }
  dialogs: {
    open(options?: DialogOpenOptions): Promise<string | string[] | null>
    save(options?: DialogSaveOptions): Promise<string | null>
  }
  updates: {
    check(options?: DesktopUpdateCheckOptions): Promise<DesktopUpdate | null>
    prepareInstall(): Promise<void>
    cancelInstall(): Promise<void>
    relaunch(): Promise<void>
  }
  notifications: {
    permissionState(): Promise<NotificationPermissionState>
    requestPermission(): Promise<NotificationPermissionState>
    send(options: DesktopNotificationOptions): Promise<void>
    onAction(handler: (payload: unknown) => void): Promise<DesktopHostUnlisten>
    ackAction(payload: unknown): Promise<boolean>
  }
  window: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    startDragging(): Promise<void>
    requestAttention(): Promise<void>
    focus(): Promise<void>
    isMaximized(): Promise<boolean>
    openThemeDiyWindow(): Promise<void>
    onResized(handler: () => void): Promise<DesktopHostUnlisten>
    onNativeMenuNavigate(handler: (destination: string) => void): Promise<DesktopHostUnlisten>
  }
  terminal: {
    /** Absent in older preloads whose IPC validator rejects requestId. */
    supportsStartupCorrelation?: boolean
    spawn(options: TerminalSpawnOptions): Promise<TerminalSession>
    write(sessionId: number, data: string): Promise<void>
    resize(sessionId: number, cols: number, rows: number): Promise<void>
    kill(sessionId: number): Promise<void>
    onOutput(handler: (event: TerminalOutputEvent) => void): Promise<DesktopHostUnlisten>
    onExit(handler: (event: TerminalExitEvent) => void): Promise<DesktopHostUnlisten>
    getBashPath(): Promise<string | null>
    setBashPath(path: string | null): Promise<void>
  }
  preview: {
    open(url: string, bounds?: PreviewBounds): Promise<void>
    navigate(url: string): Promise<void>
    setBounds(bounds: PreviewBounds): Promise<void>
    setVisible(visible: boolean): Promise<void>
    setZoom(level: number): Promise<void>
    close(): Promise<void>
    message(payload: PreviewHostMessage): Promise<void>
    onEvent(handler: (event: unknown) => void): Promise<DesktopHostUnlisten>
  }
  browser: {
    showMenu(tabId: string, options: WorkspaceBrowserMenuOptions): Promise<WorkspaceBrowserMenuAction | null>
    /** Registers the page's `<webview>` guest with the host and starts `url`. */
    create(
      tabId: string,
      options: { sessionId?: string; storageId: string; url?: string; webContentsId: number },
    ): Promise<void>
    navigate(tabId: string, url: string): Promise<void>
    goBack(tabId: string): Promise<void>
    goForward(tabId: string): Promise<void>
    reload(tabId: string, options?: { ignoreCache?: boolean }): Promise<void>
    stop(tabId: string): Promise<void>
    setVisible(tabId: string, visible: boolean): Promise<void>
    setZoom(tabId: string, factor: number): Promise<void>
    find(tabId: string, text: string, options?: WorkspaceBrowserFindOptions): Promise<void>
    stopFind(tabId: string): Promise<void>
    capture(tabId: string, kind: WorkspaceBrowserCaptureKind): Promise<void>
    message(tabId: string, payload: PreviewHostMessage): Promise<void>
    printToPdf(tabId: string): Promise<void>
    close(tabId: string): Promise<void>
    onEvent(handler: (event: WorkspaceBrowserEvent) => void): Promise<DesktopHostUnlisten>
  }
  browserUse: {
    reportTabReady(payload: BrowserUseTabReadyPayload): Promise<void>
    reportCursorArrived(payload: BrowserUseCursorArrivedPayload): Promise<void>
    sendUserAction(payload: BrowserUseUserActionPayload): Promise<void>
    onEvent(handler: (event: BrowserUseHostEvent) => void): Promise<DesktopHostUnlisten>
  }
  appMode: {
    get(): Promise<AppModeConfig>
    set(config: AppModeSetInput): Promise<void>
    prepareRestart(): Promise<void>
    restart(): Promise<void>
    migration: {
      prepare(targetDir: string): Promise<MigrationPreview>
      start(id: string): Promise<void>
      status(): Promise<MigrationStatus | null>
      cancel(id: string): Promise<void>
      onProgress(handler: (status: MigrationStatus) => void): Promise<DesktopHostUnlisten>
    }
  }
  adapters: {
    restartSidecar(target?: 'wechat'): Promise<void>
  }
  zoom: {
    set(level: number): Promise<void>
  }
  appearance: {
    setApplied(state: AppliedAppearance): Promise<void>
  }
}

declare global {
  interface Window {
    desktopHost?: DesktopHost
  }
}
