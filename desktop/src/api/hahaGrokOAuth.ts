import { api, getBaseUrl } from './client'

export type HahaGrokOAuthStatus =
  | { loggedIn: false }
  | {
      loggedIn: true
      expiresAt: number | null
      email: string | null
    }

function currentServerPort(): number {
  const parsedUrl = new URL(getBaseUrl())
  if (parsedUrl.port) {
    const parsed = Number.parseInt(parsedUrl.port, 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return parsedUrl.protocol === 'https:' ? 443 : 80
}

export const hahaGrokOAuthApi = {
  start(options?: { manual?: boolean; redirectPort?: number }) {
    return api.post<{
      authorizeUrl: string
      state: string
      redirectUri?: string
      manual?: boolean
      callbackPath?: string
    }>(
      '/api/haha-grok-oauth/start',
      options?.manual
        ? { manual: true, ...(options.redirectPort ? { redirectPort: options.redirectPort } : {}) }
        : { serverPort: currentServerPort() },
    )
  },

  complete(payload: { code?: string; state?: string; callbackUrl?: string; callbackInput?: string }) {
    return api.post<{ ok: true; loggedIn: true }>('/api/haha-grok-oauth/complete', payload)
  },

  status() {
    return api.get<HahaGrokOAuthStatus>('/api/haha-grok-oauth')
  },

  successUrl() {
    return `${getBaseUrl()}/api/haha-grok-oauth/success`
  },

  logout() {
    return api.delete<{ ok: true }>('/api/haha-grok-oauth')
  },
}
