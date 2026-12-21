/**
 * HahaOpenAIOAuthService — 桌面端自管 OpenAI OAuth token
 *
 * 为什么存在: macOS Keychain ACL 在 .app 被打上 quarantine 属性后
 * 对无 UI sidecar 静默拒绝,导致 CLI 读不到 OAuth token → 403。
 * 这个 service 把 token 存到 haha 自己的目录,并通过 env 注入给 CLI。
 *
 * 复用 src/services/openaiAuth/client.ts 里的 PKCE + token exchange 逻辑,
 * 不复制粘贴 —— 保证跟 CLI 走同一套协议实现。
 */

import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { coordinateOAuthRefresh, oauthFileAuthority, oauthTokenIdentity, saveRefreshedOAuthFile } from '../../services/oauth/refresh-coordinator.js'
import { AuthCodeListener } from '../../services/oauth/auth-code-listener.js'
import {
  buildOpenAIAuthorizeUrl,
  exchangeOpenAICodeForTokens,
  generateOpenAICodeVerifier,
  generateOpenAIState,
  refreshOpenAITokens,
  isOpenAITokenExpired,
  normalizeOpenAITokens,
  withRefreshedAccessToken,
  OPENAI_CODEX_REDIRECT_PATH,
  OPENAI_CODEX_OAUTH_PORT,
  type OpenAITokenFetchOptions,
} from '../../services/openaiAuth/client.js'
import type { OpenAIOAuthTokenResponse } from '../../services/openaiAuth/types.js'
import { ApiError } from '../middleware/errorHandler.js'
import {
  getNetworkProxyUrl,
  loadNetworkSettings,
} from './networkSettings.js'

export type StoredOpenAIOAuthTokens = {
  accessToken: string
  refreshToken: string | null
  expiresAt: number | null
  idToken?: string | null
  email: string | null
  accountId: string | null
  clientId?: string | null
}

export type OpenAIOAuthSession = {
  state: string
  codeVerifier: string
  authorizeUrl: string
  redirectUri: string
  createdAt: number
  authCodeListener?: AuthCodeListener
  expiresTimer?: ReturnType<typeof setTimeout>
}

type OpenAIRefreshFn = (
  refreshToken: string,
  options?: OpenAITokenFetchOptions,
) => Promise<OpenAIOAuthTokenResponse>

const SESSION_TTL_MS = 5 * 60 * 1000

const HTML_SUCCESS = `<!doctype html>
<html><head><meta charset="utf-8"><title>OpenAI Login Success</title>
<style>body{font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#333}.card{text-align:center;padding:40px;background:white;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.06)}h1{color:#16a34a;margin:0 0 12px}p{color:#666}</style>
</head><body><div class="card"><h1>OpenAI Login Successful</h1><p>You can close this window and return to cc-haha.</p></div>
<script>setTimeout(() => window.close(), 1500)</script>
</body></html>`

function renderErrorHtml(message: string): string {
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>OpenAI Login Failed</title>
<style>body{font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#333}.card{text-align:center;padding:40px;background:white;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.06)}h1{color:#dc2626;margin:0 0 12px}pre{color:#666;white-space:pre-wrap;word-break:break-word;text-align:left;background:#f5f5f5;padding:12px;border-radius:6px}</style>
</head><body><div class="card"><h1>OpenAI Login Failed</h1><pre>${escapeHtml(message)}</pre></div>
</body></html>`
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function getHahaOpenAIOAuthFilePath(): string {
  const configDir =
    process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  return path.join(configDir, 'cc-haha', 'openai-oauth.json')
}

function isOpenAIUpstreamNetworkError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false
  const rec = err as { name?: unknown; code?: unknown; message?: unknown; status?: unknown; cause?: unknown }
  if (typeof rec.status === 'number') return false
  const causeCode = rec.cause && typeof rec.cause === 'object' ? String((rec.cause as { code?: unknown }).code ?? '') : ''
  const code = String(rec.code ?? '') || causeCode
  if (/^(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EPIPE|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET|ERR_NETWORK)$/i.test(code)) {
    return true
  }
  const name = String(rec.name ?? '')
  const message = String(rec.message ?? '')
  if (name === 'TimeoutError' || name === 'AbortError') return true
  return /fetch failed|network|socket hang up|timed out|timeout|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|TLS|certificate/i.test(message)
}

export class HahaOpenAIOAuthService {
  private sessions = new Map<string, OpenAIOAuthSession>()
  private inFlightStates = new Set<string>()
  private refreshFn: OpenAIRefreshFn = refreshOpenAITokens
  private callbackPort: number

  constructor(options: { callbackPort?: number } = {}) {
    this.callbackPort = options.callbackPort ?? OPENAI_CODEX_OAUTH_PORT
  }

  setRefreshFn(fn: OpenAIRefreshFn): void {
    this.refreshFn = fn
  }

  setCallbackPortForTests(port: number): void {
    this.dispose()
    this.callbackPort = port
  }

  resetCallbackPortForTests(): void {
    this.dispose()
    this.callbackPort = OPENAI_CODEX_OAUTH_PORT
  }

  getOAuthFilePath(): string {
    return getHahaOpenAIOAuthFilePath()
  }

  async loadTokens(): Promise<StoredOpenAIOAuthTokens | null> {
    try {
      const raw = await fs.readFile(this.getOAuthFilePath(), 'utf-8')
      return JSON.parse(raw) as StoredOpenAIOAuthTokens
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw err
    }
  }

  async saveTokens(tokens: StoredOpenAIOAuthTokens): Promise<void> {
    const filePath = this.getOAuthFilePath()
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`
    let renamed = false
    try {
      await fs.writeFile(tmp, JSON.stringify(tokens, null, 2), { mode: 0o600 })
      await fs.rename(tmp, filePath)
      renamed = true
    } finally {
      if (!renamed) {
        await fs.rm(tmp, { force: true }).catch(() => {})
      }
    }
  }

  async deleteTokens(): Promise<void> {
    try {
      await fs.unlink(this.getOAuthFilePath())
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }

  async startSession(input: {
    serverPort?: number
    manual?: boolean
    redirectPort?: number
  } = {}): Promise<OpenAIOAuthSession> {
    this.pruneExpiredSessions()
    this.dispose()

    const codeVerifier = generateOpenAICodeVerifier()
    const state = generateOpenAIState()
    const manual = input.manual === true
    const effectivePort = input.redirectPort && Number.isInteger(input.redirectPort) && input.redirectPort > 0
      ? input.redirectPort
      : this.callbackPort

    let authCodeListener: AuthCodeListener | undefined
    if (!manual) {
      authCodeListener = new AuthCodeListener(OPENAI_CODEX_REDIRECT_PATH)
      try {
        await authCodeListener.start(effectivePort)
      } catch (err) {
        authCodeListener.close()
        const message = err instanceof Error ? err.message : String(err)
        throw new Error(
          `OpenAI OAuth callback port ${effectivePort} is unavailable: ${message}`,
        )
      }
    }

    const redirectUri = `http://localhost:${effectivePort}${OPENAI_CODEX_REDIRECT_PATH}`
    const authorizeUrl = buildOpenAIAuthorizeUrl({
      redirectUri,
      codeVerifier,
      state,
    })

    const session: OpenAIOAuthSession = {
      state,
      codeVerifier,
      authorizeUrl,
      redirectUri,
      createdAt: Date.now(),
      ...(authCodeListener ? { authCodeListener } : {}),
    }
    session.expiresTimer = setTimeout(() => {
      if (this.sessions.get(state) === session) {
        this.closeSession(session)
        this.sessions.delete(state)
      }
    }, SESSION_TTL_MS)
    session.expiresTimer.unref?.()

    this.sessions.set(state, session)
    if (authCodeListener) {
      this.waitForDesktopCallback(session)
    }
    return session
  }

  getSession(state: string): OpenAIOAuthSession | null {
    const s = this.sessions.get(state)
    if (!s) return null
    if (Date.now() - s.createdAt > SESSION_TTL_MS) {
      this.closeSession(s)
      this.sessions.delete(state)
      return null
    }
    return s
  }

  consumeSession(state: string): OpenAIOAuthSession | null {
    const s = this.getSession(state)
    if (s) {
      // The dedicated callback still owes its browser a response. When the
      // main server receives the callback, its unused listener can close now.
      if (s.authCodeListener?.hasPendingResponse()) this.clearSessionTimer(s)
      else this.closeSession(s)
      this.sessions.delete(state)
    }
    return s
  }

  private pruneExpiredSessions(): void {
    const now = Date.now()
    for (const [state, s] of this.sessions.entries()) {
      if (now - s.createdAt > SESSION_TTL_MS) {
        this.closeSession(s)
        this.sessions.delete(state)
      }
    }
  }

  private waitForDesktopCallback(session: OpenAIOAuthSession): void {
    const listener = session.authCodeListener
    if (!listener) return

    void listener
      .waitForAuthorization(session.state, async () => {})
      .then(async (authorizationCode) => {
        try {
          await this.completeSession(authorizationCode, session.state)
          listener.handleSuccessRedirect([], (res) => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(HTML_SUCCESS)
          })
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          listener.handleSuccessRedirect([], (res) => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            res.end(renderErrorHtml(message))
          })
        } finally {
          this.closeSession(session)
          this.sessions.delete(session.state)
        }
      })
      .catch((err) => {
        if (this.sessions.get(session.state) === session) {
          this.closeSession(session)
          this.sessions.delete(session.state)
        }
        console.error(
          '[HahaOpenAIOAuthService] OAuth callback listener failed:',
          err instanceof Error ? err.message : err,
        )
      })
  }

  private clearSessionTimer(session: OpenAIOAuthSession): void {
    if (session.expiresTimer) {
      clearTimeout(session.expiresTimer)
      session.expiresTimer = undefined
    }
  }

  private closeSession(session: OpenAIOAuthSession): void {
    this.clearSessionTimer(session)
    session.authCodeListener?.close()
    session.authCodeListener = undefined
  }

  dispose(): void {
    for (const session of this.sessions.values()) {
      this.closeSession(session)
    }
    this.sessions.clear()
  }

  async completeSession(
    authorizationCode: string,
    state: string,
  ): Promise<StoredOpenAIOAuthTokens> {
    const session = this.consumeSession(state)
    if (!session) {
      throw new Error('OpenAI OAuth session not found or expired')
    }
    if (this.inFlightStates.has(state)) {
      throw new Error('OpenAI OAuth session completion is already in progress')
    }
    this.inFlightStates.add(state)

    try {
      let response: OpenAIOAuthTokenResponse
      try {
        response = await exchangeOpenAICodeForTokens({
          code: authorizationCode,
          redirectUri: session.redirectUri,
          codeVerifier: session.codeVerifier,
          ...(await this.getOpenAITokenFetchOptions()),
        })
      } catch (err) {
        if (isOpenAIUpstreamNetworkError(err)) {
          if (!session.authCodeListener && Date.now() - session.createdAt <= SESSION_TTL_MS) {
            this.sessions.set(state, session)
          }
          const detail = err instanceof Error ? err.message : String(err)
          throw new ApiError(
            502,
            `Unable to reach OpenAI authentication server from this host (${detail}). Check outbound network access or configure a server proxy in Settings -> Network, then retry.`,
            'OAUTH_UPSTREAM_NETWORK_ERROR',
          )
        }
        throw err
      }
      const normalized = normalizeOpenAITokens(response)
      const tokens: StoredOpenAIOAuthTokens = {
        accessToken: normalized.accessToken,
        refreshToken: normalized.refreshToken,
        expiresAt: normalized.expiresAt,
        idToken: normalized.idToken ?? null,
        email: normalized.email ?? null,
        accountId: normalized.accountId ?? null,
        clientId: normalized.clientId ?? null,
      }
      await this.saveTokens(tokens)
      return tokens
    } finally {
      this.inFlightStates.delete(state)
    }
  }

  async ensureFreshTokens(): Promise<StoredOpenAIOAuthTokens | null> {
    const filePath = this.getOAuthFilePath()
    const tokens = await this.loadTokens()
    if (this.getOAuthFilePath() !== filePath) throw new Error("OAuth credential store changed during refresh; retry the request")
    if (!tokens) return null

    if (tokens.expiresAt === null) return tokens

    if (!isOpenAITokenExpired(tokens.expiresAt)) return tokens

    if (!tokens.refreshToken) return null

    await coordinateOAuthRefresh('openai', oauthFileAuthority(filePath), tokens, async (assertOwnership) => {
      const current = await this.loadTokens()
      if (this.getOAuthFilePath() !== filePath) throw new Error("OAuth credential store changed during refresh; retry the request")
      if (oauthTokenIdentity(current) !== oauthTokenIdentity(tokens)) {
        if (current && (current.expiresAt === null || !isOpenAITokenExpired(current.expiresAt))) return
        throw new Error("OAuth credentials changed during refresh; retry the request")
      }
      const refreshed = await this.refreshFn(
        tokens.refreshToken,
        await this.getOpenAITokenFetchOptions(),
      )
      const normalized = withRefreshedAccessToken(
        {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          expiresAt: tokens.expiresAt,
          ...(tokens.idToken ? { idToken: tokens.idToken } : {}),
          ...(tokens.email ? { email: tokens.email } : {}),
          ...(tokens.accountId ? { accountId: tokens.accountId } : {}),
          ...(tokens.clientId ? { clientId: tokens.clientId } : {}),
        },
        refreshed,
      )
      const updated: StoredOpenAIOAuthTokens = {
        accessToken: normalized.accessToken,
        refreshToken: normalized.refreshToken,
        expiresAt: normalized.expiresAt,
        idToken: normalized.idToken ?? null,
        email: normalized.email ?? null,
        accountId: normalized.accountId ?? null,
        clientId: normalized.clientId ?? null,
      }
      if (this.getOAuthFilePath() !== filePath) throw new Error("OAuth credential store changed during refresh; retry the request")
      assertOwnership()
      saveRefreshedOAuthFile(filePath, tokens, updated)
    })
    const updated = await this.loadTokens()
    if (this.getOAuthFilePath() !== filePath) throw new Error("OAuth credential store changed during refresh; retry the request")
    return updated
  }

  async ensureFreshAccessToken(): Promise<string | null> {
    const tokens = await this.ensureFreshTokens()
    return tokens?.accessToken ?? null
  }

  private async getOpenAITokenFetchOptions(): Promise<OpenAITokenFetchOptions> {
    const networkSettings = await loadNetworkSettings()
    return {
      proxyUrl: getNetworkProxyUrl(networkSettings),
      timeoutMs: networkSettings.aiRequestTimeoutMs,
    }
  }
}

export const hahaOpenAIOAuthService = new HahaOpenAIOAuthService()
