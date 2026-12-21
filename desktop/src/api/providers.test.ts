import { afterEach, describe, expect, it, vi } from 'vitest'

const apiGetMock = vi.hoisted(() => vi.fn())
const apiPostMock = vi.hoisted(() => vi.fn())
const apiPutMock = vi.hoisted(() => vi.fn())

vi.mock('./client', () => ({
  api: { get: apiGetMock, post: apiPostMock, put: apiPutMock },
}))

import { providersApi } from './providers'

describe('providersApi.authStatus', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('asks about the global default when no provider is named', () => {
    providersApi.authStatus()
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status')
  })

  it('asks about one provider when the composer chose it', () => {
    providersApi.authStatus('claude-official')
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status?providerId=claude-official')
  })

  it('encodes a saved provider id into the query', () => {
    providersApi.authStatus('team a/b&c')
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/auth-status?providerId=team%20a%2Fb%26c')
  })

  it('sends settings ownership as an encoded query, leaving the settings payload unchanged', () => {
    const settings = { futureSetting: true }
    providersApi.updateSettings(settings, 'team a/b&c')
    expect(apiPutMock).toHaveBeenCalledWith('/api/providers/settings?expectedActiveProviderId=team%20a%2Fb%26c', settings)
    expect(settings).toEqual({ futureSetting: true })
  })

  it('preserves the unconditional settings API for callers without an owner', () => {
    providersApi.updateSettings({ futureSetting: true })
    expect(apiPutMock).toHaveBeenCalledWith('/api/providers/settings', { futureSetting: true })
  })

  it('discovers local Antigravity ACP status via POST /api/providers/antigravity-acp/discover', () => {
    providersApi.discoverAntigravity()
    expect(apiPostMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/discover')

    providersApi.discoverAntigravity({ force: true })
    expect(apiPostMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/discover?force=1')
  })

  it('routes Antigravity CLI update check, update, login, and logout calls', () => {
    providersApi.checkAntigravityUpdate()
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/update-check')

    providersApi.checkAntigravityUpdate({ force: true })
    expect(apiGetMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/update-check?force=1')

    providersApi.updateAntigravityCli()
    expect(apiPostMock).toHaveBeenCalledWith(
      '/api/providers/antigravity-acp/update',
      undefined,
      { timeout: 300_000 },
    )

    providersApi.startAntigravityLogin()
    expect(apiPostMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/login/start')

    providersApi.completeAntigravityLogin('flow-1', 'code-abc')
    expect(apiPostMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/login/complete', {
      flowId: 'flow-1',
      code: 'code-abc',
    })

    providersApi.cancelAntigravityLogin('flow-1')
    expect(apiPostMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/login/cancel', { flowId: 'flow-1' })

    providersApi.logoutAntigravity()
    expect(apiPostMock).toHaveBeenCalledWith('/api/providers/antigravity-acp/logout')
  })
})
