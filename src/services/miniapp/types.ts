import type {
  BrowserActResult,
  BrowserInspectKind,
  CdpTransport,
  FlatActionStep,
} from '../browserUse/types.js'

export const MINIAPP_USE_DEFAULT_CDP_PORT = 62000
export const MINIAPP_USE_DEFAULT_CONNECT_TIMEOUT_MS = 15_000
export const MINIAPP_USE_DEFAULT_STARTUP_TIMEOUT_MS = 30_000
export const MINIAPP_USE_MAX_CONNECT_TIMEOUT_MS = 120_000
export const MINIAPP_USE_MAX_STARTUP_TIMEOUT_MS = 180_000

export const MINIAPP_APP_ID_PATTERN = /^wx[0-9a-zA-Z]{4,40}$/

/**
 * WeChat mini programs are not tabs in a browser process: each mini program
 * page exposes its own CDP proxy endpoint. `MiniAppUseService` reuses the
 * CDP-based `BrowserUseEngine` per mini program and identifies the endpoint
 * with the WeChat AppID (or the WMPFDebugger session id when the runtime does
 * not report one).
 */
export type MiniAppKey = string

export interface MiniAppUseConfig {
  enabled: boolean
  cdpPort: number
  autoStart: boolean
  autoDetect: boolean
  connectTimeoutMs: number
  startupTimeoutMs: number
  wmpfCommand?: string[]
  registryPath?: string
  bridgePluginPath?: string
  defaultAppId?: string
  updatedAt?: string
}

export interface ResolvedMiniAppUsePaths {
  configPath: string
  registryPath: string
  bridgePluginPath: string
}

export interface MiniAppRegistryEntry {
  key: MiniAppKey
  id?: string
  appId?: string
  title: string
  url: string
  targetId?: string
  connectedAt?: number
}

/**
 * State of the WMPFDebugger bridge registry written by the cc-haha bridge
 * plugin. `available` means the file exists and parsed; `stale` means the
 * debugger process that wrote it is no longer running.
 */
export interface MiniAppRegistryState {
  path: string
  available: boolean
  stale: boolean
  pid?: number
  updatedAt?: number
  miniapps: MiniAppRegistryEntry[]
  error?: string
}

export type MiniAppLauncherStatus =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'exited'
  | 'failed'

export interface MiniAppLauncherState {
  configured: boolean
  running: boolean
  status: MiniAppLauncherStatus
  pid?: number
  error?: string
  recentLog: string[]
  discovered: Array<{ id: string; appId?: string }>
}

export interface MiniAppConnectionInfo {
  key: MiniAppKey
  appId?: string
  title: string
  url: string
  connectedAt: number
}

export interface MiniAppTargetInfo {
  key: MiniAppKey
  appId?: string
  title: string
  url: string
  connected: boolean
  source: 'live' | 'registry' | 'log'
}

export interface MiniAppUseStatus {
  enabled: boolean
  config: MiniAppUseConfig
  paths: ResolvedMiniAppUsePaths & {
    bridgePluginExists: boolean
  }
  registry: MiniAppRegistryState
  launcher: MiniAppLauncherState
  connections: MiniAppConnectionInfo[]
  miniapps: MiniAppTargetInfo[]
  setupHint?: string
}

export interface MiniAppTransportOptions {
  wsUrl: string
  connectTimeoutMs: number
  signal?: AbortSignal
}

export type MiniAppTransportFactory = (
  options: MiniAppTransportOptions,
) => Promise<CdpTransport>

export interface MiniAppSnapshotOptions {
  appId?: MiniAppKey
  diff?: boolean
  screenshot?: boolean
  screenshotFormat?: 'jpeg' | 'png'
  includeNonInteractive?: boolean
  maxNodes?: number
  signal?: AbortSignal
}

export interface MiniAppActOptions {
  appId?: MiniAppKey
  steps: FlatActionStep[]
  stopOnNavigation?: boolean
  confirmSensitive?: boolean
  signal?: AbortSignal
}

export interface MiniAppInspectOptions {
  appId?: MiniAppKey
  kind: BrowserInspectKind
  selector?: string
  expression?: string
  limit?: number
  maxChars?: number
  signal?: AbortSignal
}

export interface MiniAppBlockedActResult {
  blocked: true
  code: 'sensitive_action_requires_confirmation'
  key: MiniAppKey
  appId?: string
  message: string
  stepIndex: number
  stepAction: FlatActionStep['action']
  stepLabel?: string
}

export type MiniAppActOutcome =
  | MiniAppBlockedActResult
  | (BrowserActResult & { key: MiniAppKey; appId?: string })