import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './client'
import { miniAppUseApi } from './miniappUse'

vi.mock('./client', () => ({
  api: {
    get: vi.fn(),
    put: vi.fn(),
    post: vi.fn(),
  },
}))

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>
  put: ReturnType<typeof vi.fn>
  post: ReturnType<typeof vi.fn>
}

describe('miniAppUseApi', () => {
  beforeEach(() => {
    mockApi.get.mockReset()
    mockApi.put.mockReset()
    mockApi.post.mockReset()
  })

  it('reads status and config from /api/miniapp-use/*', async () => {
    mockApi.get.mockResolvedValueOnce({ enabled: true })
    mockApi.get.mockResolvedValueOnce({ enabled: false })

    await miniAppUseApi.getStatus()
    await miniAppUseApi.getConfig()

    expect(mockApi.get).toHaveBeenNthCalledWith(1, '/api/miniapp-use/status')
    expect(mockApi.get).toHaveBeenNthCalledWith(2, '/api/miniapp-use/config')
  })

  it('patches config and disconnects through the API', async () => {
    mockApi.put.mockResolvedValueOnce({ enabled: true, cdpPort: 62000 })
    mockApi.post.mockResolvedValueOnce({ ok: true })

    await miniAppUseApi.updateConfig({ enabled: true })
    await miniAppUseApi.disconnect()

    expect(mockApi.put).toHaveBeenCalledWith('/api/miniapp-use/config', {
      enabled: true,
    })
    expect(mockApi.post).toHaveBeenCalledWith('/api/miniapp-use/disconnect', {})
  })
})