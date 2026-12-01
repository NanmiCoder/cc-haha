import * as fs from 'fs/promises'
import * as os from 'os'
import * as path from 'path'
import { AuthCodeListener } from '../../services/oauth/auth-code-listener.js'
import {
  buildGrokAuthorizeUrl,
  exchangeGrokCodeForTokens,
  generateGrokCodeVerifier,
  generateGrokNonce,
  generateGrokState,
  isGrokTokenExpired,
  normalizeGrokTokens,
  refreshGrokTokens,
  withRefreshedGrokAccessToken,
  type GrokTokenFetchOptions,
} from '../../services/grokAuth/client.js'
import type { GrokOAuthTokenResponse } from '../../services/grokAuth/types.js'
import { clearGrokModelCatalogCache } from '../../services/grokAuth/modelCatalog.js'
import { coordinateOAuthRefresh, oauthFileAuthority, oauthTokenIdentity, saveRefreshedOAuthFile } from '../../services/oauth/refresh-coordinator.js'
import { ApiError } from '../middleware/errorHandler.js'
import {
  getNetworkProxyUrl,
  loadNetworkSettings,
} from './networkSettings.js'

export type StoredGrokOAuthTokens = {
  accessToken: string
  refreshToken: string | null
  expiresAt: number | null
  idToken?: string | null
  email: string | null
  clientId?: string | null
}

export type GrokOAuthSession = {
  state: string
  codeVerifier: string
  authorizeUrl: string
  redirectUri: string
  createdAt: number
  authCodeListener?: AuthCodeListener
  expiresTimer?: ReturnType<typeof setTimeout>
}

type GrokRefreshFn = (
  refreshToken: string,
  options?: GrokTokenFetchOptions,
) => Promise<GrokOAuthTokenResponse>

const SESSION_TTL_MS = 10 * 60 * 1000
const CALLBACK_PATH = '/callback'

export const GROK_OAUTH_SUCCESS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Grok Login Success</title>
<style>body{font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#333}.card{text-align:center;padding:40px;background:white;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.06)}h1{color:#16a34a;margin:0 0 12px}p{color:#666}</style>
</head><body><div class="card"><h1>✓ Grok Login Successful</h1><p>Authorization is complete. You can close this window and return to Claude Code Haha.</p></div><script>setTimeout(() => window.close(), 3000)</script></body></html>`

function renderErrorHtml(message: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Grok Login Failed</title>
<style>body{font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#333}.card{text-align:center;padding:40px;background:white;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.06)}h1{color:#dc2626;margin:0 0 12px}pre{color:#666;white-space:pre-wrap;word-break:break-word;text-align:left;background:#f5f5f5;padding:12px;border-radius:6px}</style>
</head><body><div class="card"><h1>Grok Login Failed</h1><pre>${escapeHtml(message)}</pre></div></body></html>`
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function getHahaGrokOAuthFilePath(): string {
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  return path.join(configDir, 'cc-haha', 'grok-oauth.json')
}

function isGrokUpstreamNetworkError(err: unknown): boolean {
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

export class HahaGrokOAuthService {
  private sessions = new Map<string, GrokOAuthSession>()
  private inFlightStates = new Set<string>()
  private refreshFn: GrokRefreshFn = refreshGrokTokens

  setRefreshFn(fn: GrokRefreshFn): void {
    this.refreshFn = fn
  }

  getOAuthFilePath(): string {
    return getHahaGrokOAuthFilePath()
  }

  async loadTokens(): Promise<StoredGrokOAuthTokens | null> {
    try {
      return JSON.parse(await fs.readFile(this.getOAuthFilePath(), 'utf-8')) as StoredGrokOAuthTokens
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async saveTokens(tokens: StoredGrokOAuthTokens): Promise<void> {
    const filePath = this.getOAuthFilePath()
    await fs.mkdir(path.dirname(filePath), { recursive: true })
    const temporaryPath = `${filePath}.tmp.${process.pid}.${Date.now()}`
    let renamed = false
    try {
      await fs.writeFile(temporaryPath, `${JSON.stringify(tokens, null, 2)}\n`, { mode: 0o600 })
      await fs.rename(temporaryPath, filePath)
      renamed = true
    } finally {
      if (!renamed) await fs.rm(temporaryPath, { force: true }).catch(() => {})
    }
  }

  async deleteTokens(): Promise<void> {
    await fs.rm(this.getOAuthFilePath(), { force: true })
    clearGrokModelCatalogCache()
  }

  async startSession(options: { manual?: boolean; redirectPort?: number } = {}): Promise<GrokOAuthSession> {
    this.dispose()
    const codeVerifier = generateGrokCodeVerifier()
    const state = generateGrokState()
    const nonce = generateGrokNonce()
    const manual = options.manual === true
    let authCodeListener: AuthCodeListener | undefined
    let port: number
    if (manual) {
      port = options.redirectPort && Number.isInteger(options.redirectPort) && options.redirectPort > 0
        ? options.redirectPort
        : 54545
    } else {
      authCodeListener = new AuthCodeListener(CALLBACK_PATH)
      port = await authCodeListener.start(undefined, '127.0.0.1')
    }
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`
    const authorizeUrl = buildGrokAuthorizeUrl({ redirectUri, codeVerifier, state, nonce })
    const session: GrokOAuthSession = {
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

  private waitForDesktopCallback(session: GrokOAuthSession): void {
    const listener = session.authCodeListener
    if (!listener) return
    void listener.waitForAuthorization(session.state, async () => {})
      .then(async (code) => {
        try {
          await this.completeSession(code, session.state)
          listener.handleSuccessRedirect([], (response) => {
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            response.end(GROK_OAUTH_SUCCESS_HTML)
          })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          listener.handleSuccessRedirect([], (response) => {
            response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
            response.end(renderErrorHtml(message))
          })
        } finally {
          this.closeSession(session)
          this.sessions.delete(session.state)
        }
      })
      .catch(() => {
        this.closeSession(session)
        this.sessions.delete(session.state)
      })
  }

  async completeSession(code: string, state: string): Promise<StoredGrokOAuthTokens> {
    const session = this.sessions.get(state)
    if (!session || Date.now() - session.createdAt > SESSION_TTL_MS) {
      throw new Error('Grok OAuth session not found or expired')
    }
    if (this.inFlightStates.has(state)) {
      throw new Error('Grok OAuth session completion is already in progress')
    }
    this.sessions.delete(state)
    this.inFlightStates.add(state)

    try {
      let response: GrokOAuthTokenResponse
      try {
        response = await exchangeGrokCodeForTokens({
          code,
          redirectUri: session.redirectUri,
          codeVerifier: session.codeVerifier,
          ...(await this.getTokenFetchOptions()),
        })
      } catch (err) {
        if (isGrokUpstreamNetworkError(err)) {
          if (!session.authCodeListener && Date.now() - session.createdAt <= SESSION_TTL_MS) {
            this.sessions.set(state, session)
          }
          const detail = err instanceof Error ? err.message : String(err)
          throw new ApiError(
            502,
            `Unable to reach xAI/Grok authentication server from this host (${detail}). Check outbound network access or configure a server proxy in Settings -> Network, then retry.`,
            'OAUTH_UPSTREAM_NETWORK_ERROR',
          )
        }
        throw err
      }
      const normalized = normalizeGrokTokens(response)
      const tokens: StoredGrokOAuthTokens = {
        accessToken: normalized.accessToken,
        refreshToken: normalized.refreshToken,
        expiresAt: normalized.expiresAt,
        idToken: normalized.idToken ?? null,
        email: normalized.email ?? null,
        clientId: normalized.clientId ?? null,
      }
      await this.saveTokens(tokens)
      return tokens
    } finally {
      this.inFlightStates.delete(state)
    }
  }

  async ensureFreshTokens(): Promise<StoredGrokOAuthTokens | null> {
    const filePath = this.getOAuthFilePath()
    const tokens = await this.loadTokens()
    if (this.getOAuthFilePath() !== filePath) throw new Error("OAuth credential store changed during refresh; retry the request")
    if (!tokens) return null
    if (tokens.expiresAt === null || !isGrokTokenExpired(tokens.expiresAt)) return tokens
    if (!tokens.refreshToken) return null
    await coordinateOAuthRefresh('grok', oauthFileAuthority(filePath), tokens, async (assertOwnership) => {
      const current = await this.loadTokens()
      if (this.getOAuthFilePath() !== filePath) throw new Error("OAuth credential store changed during refresh; retry the request")
      if (oauthTokenIdentity(current) !== oauthTokenIdentity(tokens)) {
        if (current && (current.expiresAt === null || !isGrokTokenExpired(current.expiresAt))) return
        throw new Error("OAuth credentials changed during refresh; retry the request")
      }
      const response = await this.refreshFn(tokens.refreshToken, await this.getTokenFetchOptions())
      const normalized = withRefreshedGrokAccessToken({
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: tokens.expiresAt,
        ...(tokens.idToken ? { idToken: tokens.idToken } : {}),
        ...(tokens.email ? { email: tokens.email } : {}),
        ...(tokens.clientId ? { clientId: tokens.clientId } : {}),
      }, response)
      const updated: StoredGrokOAuthTokens = {
        accessToken: normalized.accessToken,
        refreshToken: normalized.refreshToken,
        expiresAt: normalized.expiresAt,
        idToken: normalized.idToken ?? null,
        email: normalized.email ?? null,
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

  dispose(): void {
    for (const session of this.sessions.values()) this.closeSession(session)
    this.sessions.clear()
  }

  private closeSession(session: GrokOAuthSession): void {
    if (session.expiresTimer) clearTimeout(session.expiresTimer)
    session.expiresTimer = undefined
    session.authCodeListener?.close()
    session.authCodeListener = undefined
  }

  private async getTokenFetchOptions(): Promise<GrokTokenFetchOptions> {
    const settings = await loadNetworkSettings()
    return {
      proxyUrl: getNetworkProxyUrl(settings),
      timeoutMs: settings.aiRequestTimeoutMs,
    }
  }
}

export const hahaGrokOAuthService = new HahaGrokOAuthService()
