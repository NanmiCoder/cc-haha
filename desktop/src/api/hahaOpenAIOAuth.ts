// desktop/src/api/hahaOpenAIOAuth.ts

import { api, getBaseUrl } from './client'

export type HahaOpenAIOAuthStatus =
  | { loggedIn: false }
  | {
      loggedIn: true
      expiresAt: number | null
      email: string | null
      accountId: string | null
    }

function currentServerPort(): number {
  const parsedUrl = new URL(getBaseUrl())
  if (parsedUrl.port) {
    const parsed = Number.parseInt(parsedUrl.port, 10)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return parsedUrl.protocol === 'https:' ? 443 : 80
}

export const hahaOpenAIOAuthApi = {
  start(options?: { manual?: boolean; redirectPort?: number }) {
    return api.post<{
      authorizeUrl: string
      state: string
      redirectUri?: string
      manual?: boolean
      callbackPath?: string
      callbackPort?: number
    }>(
      '/api/haha-openai-oauth/start',
      options?.manual
        ? { manual: true, ...(options.redirectPort ? { redirectPort: options.redirectPort } : {}) }
        : { serverPort: currentServerPort() },
    )
  },

  complete(payload: { code?: string; state?: string; callbackUrl?: string; callbackInput?: string }) {
    return api.post<{ ok: true; loggedIn: true }>('/api/haha-openai-oauth/complete', payload)
  },

  status() {
    return api.get<HahaOpenAIOAuthStatus>('/api/haha-openai-oauth')
  },

  logout() {
    return api.delete<{ ok: true }>('/api/haha-openai-oauth')
  },
}
