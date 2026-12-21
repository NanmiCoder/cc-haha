import { api } from './client'
import type {
  PluginDetail,
  PluginListResponse,
  PluginMarketplaceSummary,
  PluginReloadSummary,
  PluginSessionReloadSummary,
  PluginScope,
} from '../types/plugin'
import type { ConnectorConfiguration, ConnectorUserConfigField } from '../types/connector'

type PluginActionPayload = {
  id: string
  scope?: PluginScope
  keepData?: boolean
  cwd?: string
}

export type PluginMarketplaceAddPayload = {
  source: string
}

export type PluginInstallPayload = {
  spec: string
  scope?: PluginScope
  cwd?: string
}

export type PluginOptionsResponse = {
  pluginId: string
  fields: ConnectorUserConfigField[]
  values: ConnectorConfiguration
  configuredSecretKeys: string[]
}

export type PluginOptionsSavePayload = {
  id: string
  values: ConnectorConfiguration
  cwd?: string
}

export const pluginsApi = {
  list: (cwd?: string) => {
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''
    return api.get<PluginListResponse>(`/api/plugins${query}`)
  },

  detail: (id: string, cwd?: string) => {
    const query = new URLSearchParams({ id })
    if (cwd) query.set('cwd', cwd)
    return api.get<{ detail: PluginDetail }>(`/api/plugins/detail?${query.toString()}`)
  },

  enable: (payload: PluginActionPayload) =>
    api.post<{ ok: true; message: string }>('/api/plugins/enable', payload),

  disable: (payload: PluginActionPayload) =>
    api.post<{ ok: true; message: string }>('/api/plugins/disable', payload),

  update: (payload: PluginActionPayload) =>
    api.post<{ ok: true; message: string }>('/api/plugins/update', payload),

  uninstall: (payload: PluginActionPayload) =>
    api.post<{ ok: true; message: string }>('/api/plugins/uninstall', payload),

  reload: (cwd?: string, sessionId?: string) => {
    const query = new URLSearchParams()
    if (cwd) query.set('cwd', cwd)
    if (sessionId) query.set('sessionId', sessionId)
    const suffix = query.size > 0 ? `?${query.toString()}` : ''
    return api.post<{
      ok: true
      summary: PluginReloadSummary
      session?: PluginSessionReloadSummary
    }>(
      `/api/plugins/reload${suffix}`,
      undefined,
      { timeout: 120_000 },
    )
  },

  listMarketplaces: (cwd?: string) => {
    const query = cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''
    return api.get<{ marketplaces: PluginMarketplaceSummary[] }>(`/api/plugins/marketplaces${query}`)
  },

  addMarketplace: (payload: PluginMarketplaceAddPayload) =>
    api.post<{ ok: true; message?: string; marketplace?: PluginMarketplaceSummary }>(
      '/api/plugins/marketplaces',
      payload,
      { timeout: 120_000 },
    ),

  removeMarketplace: (name: string) =>
    api.delete<{ ok: true; message?: string }>(`/api/plugins/marketplaces/${encodeURIComponent(name)}`),

  updateMarketplace: (name: string) =>
    api.post<{ ok: true; message?: string }>(
      `/api/plugins/marketplaces/${encodeURIComponent(name)}/update`,
      undefined,
      { timeout: 120_000 },
    ),

  installPlugin: (payload: PluginInstallPayload) =>
    api.post<{ ok: true; message: string; pluginId?: string }>(
      '/api/plugins/install',
      payload,
      { timeout: 120_000 },
    ),

  getPluginOptions: (id: string, cwd?: string) => {
    const query = new URLSearchParams({ id })
    if (cwd) query.set('cwd', cwd)
    return api.get<PluginOptionsResponse>(`/api/plugins/options?${query.toString()}`)
  },

  savePluginOptions: (payload: PluginOptionsSavePayload) =>
    api.put<PluginOptionsResponse & { ok?: boolean; message?: string }>('/api/plugins/options', payload),
}
