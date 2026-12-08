import { describe, expect, it, vi } from 'vitest'
import { api } from './client'
import { pluginsApi } from './plugins'

vi.mock('./client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }))

describe('pluginsApi', () => {
  it('calls marketplace management, plugin installation, and userConfig options endpoints', () => {
    pluginsApi.listMarketplaces('/repo')
    expect(api.get).toHaveBeenCalledWith('/api/plugins/marketplaces?cwd=%2Frepo')

    pluginsApi.addMarketplace({ source: 'org/plugins' })
    expect(api.post).toHaveBeenCalledWith('/api/plugins/marketplaces', { source: 'org/plugins' }, { timeout: 120_000 })

    pluginsApi.updateMarketplace('team')
    expect(api.post).toHaveBeenCalledWith('/api/plugins/marketplaces/team/update', undefined, { timeout: 120_000 })

    pluginsApi.removeMarketplace('team')
    expect(api.delete).toHaveBeenCalledWith('/api/plugins/marketplaces/team')

    pluginsApi.installPlugin({ spec: 'jira@team', scope: 'user' })
    expect(api.post).toHaveBeenCalledWith('/api/plugins/install', { spec: 'jira@team', scope: 'user' }, { timeout: 120_000 })

    pluginsApi.getPluginOptions('jira@team', '/repo')
    expect(api.get).toHaveBeenCalledWith('/api/plugins/options?id=jira%40team&cwd=%2Frepo')

    pluginsApi.savePluginOptions({ id: 'jira@team', values: { env: 'prod' }, cwd: '/repo' })
    expect(api.put).toHaveBeenCalledWith('/api/plugins/options', { id: 'jira@team', values: { env: 'prod' }, cwd: '/repo' })
  })
})
