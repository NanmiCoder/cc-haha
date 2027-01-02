import { api } from './client'

export type MiniAppUseConfig = {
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

export type MiniAppRegistryEntry = {
  key: string
  id?: string
  appId?: string
  title: string
  url: string
  connectedAt?: number
}

export type MiniAppLauncherStatus =
  | 'stopped'
  | 'starting'
  | 'running'
  | 'exited'
  | 'failed'

export type MiniAppLauncherState = {
  configured: boolean
  running: boolean
  status: MiniAppLauncherStatus
  pid?: number
  error?: string
  recentLog: string[]
  discovered: Array<{ id: string; appId?: string }>
}

export type MiniAppConnectionInfo = {
  key: string
  appId?: string
  title: string
  url: string
  connectedAt: number
}

export type MiniAppTargetInfo = {
  key: string
  appId?: string
  title: string
  url: string
  connected: boolean
  source: 'live' | 'registry' | 'log'
}

export type MiniAppRegistryState = {
  path: string
  available: boolean
  stale: boolean
  pid?: number
  updatedAt?: number
  miniapps: MiniAppRegistryEntry[]
  error?: string
}

export type MiniAppUseStatus = {
  enabled: boolean
  config: MiniAppUseConfig
  paths: {
    configPath: string
    registryPath: string
    bridgePluginPath: string
    bridgePluginExists: boolean
  }
  registry: MiniAppRegistryState
  launcher: MiniAppLauncherState
  connections: MiniAppConnectionInfo[]
  miniapps: MiniAppTargetInfo[]
  setupHint?: string
}

export type MiniAppUseConfigPatch = Partial<
  Pick<
    MiniAppUseConfig,
    | 'enabled'
    | 'cdpPort'
    | 'autoStart'
    | 'autoDetect'
    | 'connectTimeoutMs'
    | 'startupTimeoutMs'
    | 'wmpfCommand'
    | 'defaultAppId'
  >
>

export const miniAppUseApi = {
  getStatus: () => api.get<MiniAppUseStatus>('/api/miniapp-use/status'),
  getConfig: () => api.get<MiniAppUseConfig>('/api/miniapp-use/config'),
  updateConfig: (patch: MiniAppUseConfigPatch) =>
    api.put<MiniAppUseConfig>('/api/miniapp-use/config', patch),
  disconnect: () => api.post<{ ok: true }>('/api/miniapp-use/disconnect', {}),
}