import {
  GROK_OAUTH_SUCCESS_HTML,
  hahaGrokOAuthService,
} from '../services/hahaGrokOAuthService.js'
import { parseOAuthCallbackInput } from '../services/oauthCallbackParser.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'

async function readOptionalJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await req.json()
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      return body as Record<string, unknown>
    }
  } catch {
    // Empty body defaults to standard local loopback start.
  }
  return {}
}

export async function handleHahaGrokOAuthApi(
  req: Request,
  _url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const action = segments[2]
    if (action === 'start' && req.method === 'POST') {
      const body = await readOptionalJson(req)
      const manual = body.manual === true
      const redirectPort =
        typeof body.redirectPort === 'number' && Number.isInteger(body.redirectPort) && body.redirectPort > 0 && body.redirectPort <= 65_535
          ? body.redirectPort
          : undefined
      const session = await hahaGrokOAuthService.startSession({ manual, redirectPort })
      return Response.json({
        authorizeUrl: session.authorizeUrl,
        state: session.state,
        redirectUri: session.redirectUri,
        manual,
        callbackPath: '/callback',
      })
    }

    if (action === 'complete' && req.method === 'POST') {
      const body = await readOptionalJson(req)
      const parsed = parseOAuthCallbackInput(body)
      if (!parsed) {
        throw ApiError.badRequest('Valid authorization code and state (or callback URL) required')
      }
      const tokens = await hahaGrokOAuthService.completeSession(parsed.code, parsed.state)
      return Response.json({
        ok: true,
        loggedIn: true,
        expiresAt: tokens.expiresAt,
        email: tokens.email,
      })
    }

    if (action === 'success' && req.method === 'GET') {
      return new Response(GROK_OAUTH_SUCCESS_HTML, {
        headers: {
          'Cache-Control': 'no-store',
          'Content-Type': 'text/html; charset=utf-8',
        },
      })
    }

    if (action === undefined && req.method === 'GET') {
      const tokens = await hahaGrokOAuthService.ensureFreshTokens()
      if (!tokens) return Response.json({ loggedIn: false })
      return Response.json({
        loggedIn: true,
        expiresAt: tokens.expiresAt,
        email: tokens.email,
      })
    }

    if (action === undefined && req.method === 'DELETE') {
      hahaGrokOAuthService.dispose()
      await hahaGrokOAuthService.deleteTokens()
      return Response.json({ ok: true })
    }

    return Response.json({ error: 'Not Found' }, { status: 404 })
  } catch (error) {
    return errorResponse(error)
  }
}
