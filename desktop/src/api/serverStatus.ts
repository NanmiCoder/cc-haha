import { api, type ApiRequestOptions } from './client'

export type ServerCapabilitiesResponse = {
  remoteAdmin: boolean
  filesystemBrowse: boolean
  filesystemMkdir?: boolean
  inlineAttachments: boolean
  managedAdapters: boolean
  remoteTerminal: boolean
  headlessOAuth: boolean
  localOpenWith: boolean
  computerUse: boolean
  workspaceBrowserBridge: boolean
}

export type ServerHostInfoResponse = {
  hostname: string
  platform: string
  arch: string
  osRelease?: string
}

export type ServerStatusResponse = {
  status: 'ok'
  version: string
  uptime: number
  protocolVersion?: number
  serverMode?: 'local' | 'remote'
  authKind?: 'local-trusted' | 'remote-desktop' | 'h5-browser'
  hostInfo?: ServerHostInfoResponse
  capabilities?: ServerCapabilitiesResponse
  workspaceRoots?: string[]
}

export const serverStatusApi = {
  getStatus(options?: ApiRequestOptions) {
    return api.get<ServerStatusResponse>('/api/status', options)
  },
}
