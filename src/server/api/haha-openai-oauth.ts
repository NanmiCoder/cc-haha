/**
 * Haha OpenAI OAuth REST API
 *
 * POST   /api/haha-openai-oauth/start    — 生成 PKCE+state,返回 authorize URL
 * GET    /auth/callback                  — 用户浏览器 redirect 到此,完成 token 交换
 * GET    /callback/openai                — 兼容旧路径
 * GET    /api/haha-openai-oauth          — 查询当前登录状态(不回传 token 本体)
 * DELETE /api/haha-openai-oauth          — 登出,删除 token 文件
 */

import { z } from 'zod'
import { hahaOpenAIOAuthService } from '../services/hahaOpenAIOAuthService.js'
import { parseOAuthCallbackInput } from '../services/oauthCallbackParser.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { OPENAI_CODEX_OAUTH_PORT, OPENAI_CODEX_REDIRECT_PATH, OpenAITokenHttpError } from '../../services/openaiAuth/client.js'

const StartRequestSchema = z.object({
  serverPort: z.number().int().positive().optional(),
  manual: z.boolean().optional(),
  redirectPort: z.number().int().min(1).max(65_535).optional(),
}).refine((data) => data.manual === true || typeof data.serverPort === 'number', {
  message: 'serverPort (positive integer) required unless manual=true',
})

function html(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  })
}

export async function handleHahaOpenAIOAuthApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const action = segments[2] // segments: ['api', 'haha-openai-oauth', <action?>]

    if (action === 'start' && req.method === 'POST') {
      let body: unknown
      try {
        body = await req.json()
      } catch {
        throw ApiError.badRequest('Invalid JSON body')
      }
      const parsed = StartRequestSchema.safeParse(body)
      if (!parsed.success) {
        throw ApiError.badRequest('serverPort (positive integer) required')
      }
      const session = await hahaOpenAIOAuthService.startSession({
        serverPort: parsed.data.serverPort,
        manual: parsed.data.manual === true,
        redirectPort: parsed.data.redirectPort,
      })
      return Response.json({
        authorizeUrl: session.authorizeUrl,
        state: session.state,
        redirectUri: session.redirectUri,
        manual: parsed.data.manual === true,
        callbackPath: OPENAI_CODEX_REDIRECT_PATH,
        callbackPort: parsed.data.redirectPort ?? OPENAI_CODEX_OAUTH_PORT,
      })
    }

    if (action === 'complete' && req.method === 'POST') {
      let body: unknown
      try {
        body = await req.json()
      } catch {
        throw ApiError.badRequest('Invalid JSON body')
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw ApiError.badRequest('JSON object body required')
      }
      const parsed = parseOAuthCallbackInput(body as Record<string, unknown>)
      if (!parsed) {
        throw ApiError.badRequest('Valid authorization code and state (or callback URL) required')
      }
      const tokens = await hahaOpenAIOAuthService.completeSession(parsed.code, parsed.state)
      return Response.json({
        ok: true,
        loggedIn: true,
        expiresAt: tokens.expiresAt,
        email: tokens.email,
        accountId: tokens.accountId,
      })
    }

    if (action === undefined && req.method === 'GET') {
      let tokens: Awaited<ReturnType<typeof hahaOpenAIOAuthService.ensureFreshTokens>>
      try {
        tokens = await hahaOpenAIOAuthService.ensureFreshTokens()
      } catch (error) {
        if (error instanceof OpenAITokenHttpError && error.requiresReauthentication) {
          return Response.json({ loggedIn: false })
        }
        // A failed status check cannot establish that the account is signed out.
        // Do not expose upstream bodies or credentials through status polling.
        return Response.json({
          error: 'OAUTH_REFRESH_UNAVAILABLE',
          message: 'Unable to verify OpenAI sign-in status right now. Please retry.',
        }, { status: 503 })
      }
      if (!tokens) {
        return Response.json({ loggedIn: false })
      }
      return Response.json({
        loggedIn: true,
        expiresAt: tokens.expiresAt,
        email: tokens.email,
        accountId: tokens.accountId,
      })
    }

    if (action === undefined && req.method === 'DELETE') {
      await hahaOpenAIOAuthService.deleteTokens()
      return Response.json({ ok: true })
    }

    return Response.json({ error: 'Not Found' }, { status: 404 })
  } catch (error) {
    return errorResponse(error)
  }
}

export async function handleHahaOpenAIOAuthCallback(url: URL): Promise<Response> {
  const code = url.searchParams.get('code')
  const state = url.searchParams.get('state')
  const error = url.searchParams.get('error')

  if (error) {
    return html(renderCallbackPage(false, `OAuth provider returned: ${error}`))
  }
  if (!code || !state) {
    return html(renderCallbackPage(false, 'Missing code or state parameter'))
  }

  try {
    await hahaOpenAIOAuthService.completeSession(code, state)
    return html(renderCallbackPage(true, null))
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return html(renderCallbackPage(false, msg))
  }
}

function renderCallbackPage(success: boolean, errorMsg: string | null): string {
  if (success) {
    return `<!doctype html>
<html><head><meta charset="utf-8"><title>OpenAI Login Success</title>
<style>body{font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#333}.card{text-align:center;padding:40px;background:white;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.06)}h1{color:#16a34a;margin:0 0 12px}p{color:#666}</style>
</head><body><div class="card"><h1>✓ OpenAI Login Successful</h1><p>You can close this window and return to Claude Code Haha.</p></div>
<script>setTimeout(() => window.close(), 1500)</script>
</body></html>`
  }
  return `<!doctype html>
<html><head><meta charset="utf-8"><title>OpenAI Login Failed</title>
<style>body{font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#fafafa;color:#333}.card{text-align:center;padding:40px;background:white;border-radius:12px;box-shadow:0 4px 16px rgba(0,0,0,.06)}h1{color:#dc2626;margin:0 0 12px}pre{color:#666;white-space:pre-wrap;word-break:break-word;text-align:left;background:#f5f5f5;padding:12px;border-radius:6px}</style>
</head><body><div class="card"><h1>✗ OpenAI Login Failed</h1><pre>${escapeHtml(errorMsg ?? 'Unknown error')}</pre></div>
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
