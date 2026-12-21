import { describe, expect, it, vi } from 'vitest'
import { api } from './client'
import { mcpApi } from './mcp'

vi.mock('./client', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }))

describe('mcpApi OAuth endpoints', () => {
  it('calls POST and GET /api/mcp/:name/authorize with cwd and sessionId', () => {
    mcpApi.startMcpAuthorize('remote-oauth', '/repo', 'session-1')
    expect(api.post).toHaveBeenCalledWith('/api/mcp/remote-oauth/authorize', {
      cwd: '/repo',
      sessionId: 'session-1',
    })

    mcpApi.getMcpAuthorizeStatus('remote-oauth', '/repo')
    expect(api.get).toHaveBeenCalledWith('/api/mcp/remote-oauth/authorize?cwd=%2Frepo')
  })
})
