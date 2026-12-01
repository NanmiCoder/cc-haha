import { api } from './client'
import type { LocalSkillUploadBundle } from '@/lib/desktopHost/types'

export type ServerPairingCreateResponse = {
  ok: true
  code: string
  expiresAt: string
  ttlSeconds: number
  port: number
  hostname: string
  serverMode: 'local' | 'remote'
  addresses: Array<{ address: string; kind: 'lan' | 'tailscale' | 'other'; url: string }>
  connectUri: string
  connectUrls: Array<{ address: string; kind: 'lan' | 'tailscale' | 'other'; url: string; connectUri: string }>
}

export type ServerAuthTokenSummary = {
  id: string
  name: string
  tokenPreview: string
  createdAt: string
  lastUsedAt: string | null
}

export type ServerAuthTokensResponse = {
  ok: true
  envTokenConfigured: boolean
  hostModeActive: boolean
  tokens: ServerAuthTokenSummary[]
  pairing: { active: false } | { active: true; expiresAt: string; remainingSeconds: number }
  port: number
  hostname: string
  serverMode: 'local' | 'remote'
  addresses: Array<{ address: string; kind: 'lan' | 'tailscale' | 'other'; url: string }>
}

export type BatchProviderImportResponse = {
  imported: Array<{ id: string; name: string }>
  skipped: Array<{ name: string; reason: string }>
  failed?: Array<{ name: string; reason: string }>
  activeProviderId: string | null
}

export type McpPreflightResponse = {
  results: Array<{
    name: string
    ok: boolean
    statusDetail?: string
  }>
}

export const remoteSyncApi = {
  // Server Host Mode & Pairing APIs
  getAuthTokens() {
    return api.get<ServerAuthTokensResponse>('/api/server-auth/tokens')
  },
  createAuthToken(name?: string) {
    return api.post<{ ok: true; token: string; record: ServerAuthTokenSummary; connectUri: string }>(
      '/api/server-auth/tokens',
      name ? { name } : {},
    )
  },
  revokeAuthToken(id: string) {
    return api.delete<{ ok: true }>(`/api/server-auth/tokens/${encodeURIComponent(id)}`)
  },
  createPairingCode(options?: { ttlSeconds?: number; baseUrl?: string }) {
    return api.post<ServerPairingCreateResponse>('/api/server-pair/create', options ?? {})
  },
  cancelPairingCode() {
    return api.post<{ ok: true }>('/api/server-pair/cancel', {})
  },

  // Remote Onboarding Sync APIs
  importProviders(payload: {
    providers: Array<Record<string, unknown>>
    activateFirst?: boolean
    stripLocalProxy?: boolean
  }) {
    return api.post<BatchProviderImportResponse>('/api/providers/import', payload)
  },
  installMarketSkill(id: string, owner?: string) {
    return api.post<{ ok?: boolean }>('/api/market/install', owner ? { id, owner } : { id })
  },
  uploadSkill(payload: {
    name: string
    files: LocalSkillUploadBundle['files']
    conflictStrategy?: 'skip' | 'overwrite'
  }) {
    return api.post<{ ok: true; status: string; name: string }>('/api/skills/upload', payload)
  },
  preflightMcp(servers: Array<{ name: string; config: Record<string, unknown> }>) {
    return api.post<McpPreflightResponse>('/api/mcp/preflight', { servers })
  },
  createMcpServer(name: string, config: Record<string, unknown>) {
    return api.post<{ server: unknown }>('/api/mcp', { name, scope: 'user', config })
  },
  updatePortableSettings(settings: Record<string, unknown>) {
    return api.put<Record<string, unknown>>('/api/settings/user', settings)
  },
}
