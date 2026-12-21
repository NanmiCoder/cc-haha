import {
  DEEPSEEK_OAUTH_SUCCESS_HTML,
  hahaDeepSeekOAuthService,
} from '../services/hahaDeepSeekOAuthService.js'
import { parseOAuthCallbackInput } from '../services/oauthCallbackParser.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'

async function readStartBody(req: Request): Promise<{ locale?: string; manual?: boolean; redirectPort?: number }> {
  try {
    const body: unknown = await req.json()
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const rec = body as Record<string, unknown>
      const result: { locale?: string; manual?: boolean; redirectPort?: number } = {}
      if (typeof rec.locale === 'string' && rec.locale.length > 0 && rec.locale.length <= 32) {
        result.locale = rec.locale
      }
      if (rec.manual === true) {
        result.manual = true
      }
      if (typeof rec.redirectPort === 'number' && Number.isInteger(rec.redirectPort) && rec.redirectPort > 0 && rec.redirectPort <= 65_535) {
        result.redirectPort = rec.redirectPort
      }
      return result
    }
  } catch {
    // An empty or non-JSON body means "use the server's locale".
  }
  return {}
}

export async function handleHahaDeepSeekOAuthApi(
  req: Request,
  _url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const action = segments[2]
    if (action === 'start' && req.method === 'POST') {
      const startOpts = await readStartBody(req)
      const session = await hahaDeepSeekOAuthService.startSession(startOpts)
      return Response.json({
        authorizeUrl: session.authorizeUrl,
        state: session.state,
        redirectUri: session.redirectUri,
        manual: startOpts.manual === true,
        callbackPath: '/oauth/callback',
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
      await hahaDeepSeekOAuthService.completeSession(parsed.code, parsed.state)
      return Response.json({
        ok: true,
        ...(await hahaDeepSeekOAuthService.getStatus()),
      })
    }

    if (action === 'success' && req.method === 'GET') {
      return new Response(DEEPSEEK_OAUTH_SUCCESS_HTML, {
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/html; charset=utf-8',
        },
      })
    }

    if (action === undefined && req.method === 'GET') {
      return Response.json(await hahaDeepSeekOAuthService.getStatus())
    }

    if (action === undefined && req.method === 'DELETE') {
      await hahaDeepSeekOAuthService.logout()
      return Response.json({ ok: true })
    }

    return Response.json({ error: 'Not Found' }, { status: 404 })
  } catch (error) {
    return errorResponse(error)
  }
}
