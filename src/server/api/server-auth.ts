import { timingSafeEqual } from 'node:crypto'
import * as os from 'node:os'
import { isLocalAccessAuthorized } from '../localAccessAuth.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import {
  SERVER_ADMIN_TOKEN_ENV,
  ServerAdminAuthService,
  hashAdminToken,
} from '../services/serverAdminAuthService.js'
import {
  buildServerConnectUri,
  collectReachableServerAddresses,
  hasOnlyPrivateOrContainerAddresses,
  normalizePublicServerUrl,
  resolveConfiguredPublicServerUrl,
  serverPairingService,
  serverWsTicketService,
} from '../services/serverPairingService.js'
import {
  SERVER_PROTOCOL_VERSION,
  getActiveServerMode,
  getDiscoverableWorkspaceRoots,
  getServerCapabilities,
  getServerHostInfo,
} from '../services/serverRuntimeMode.js'

const tokenRevokedListeners = new Set<(tokenId: string) => void>()

export function onAdminTokenRevoked(listener: (tokenId: string) => void): () => void {
  tokenRevokedListeners.add(listener)
  return () => {
    tokenRevokedListeners.delete(listener)
  }
}

function notifyAdminTokenRevoked(tokenId: string): void {
  serverWsTicketService.revokeByTokenId(tokenId)
  for (const listener of tokenRevokedListeners) {
    try {
      listener(tokenId)
    } catch {
      // Best-effort disconnect notification; revocation already succeeded on disk.
    }
  }
}

function hashesEqual(leftHex: string, rightHex: string): boolean {
  const left = Buffer.from(leftHex, 'utf8')
  const right = Buffer.from(rightHex, 'utf8')
  return left.length === right.length && timingSafeEqual(left, right)
}

function extractBearerToken(req: Request): string | null {
  const authorization = req.headers.get('Authorization')
  if (!authorization) return null
  const [scheme, token] = authorization.split(' ')
  return scheme === 'Bearer' && token ? token.trim() : null
}

export async function resolveAdminTokenId(
  candidate: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const trimmed = candidate?.trim()
  if (!trimmed) return null
  const candidateHash = hashAdminToken(trimmed)
  const envToken = env[SERVER_ADMIN_TOKEN_ENV]?.trim()
  if (envToken && envToken.length >= 16 && hashesEqual(candidateHash, hashAdminToken(envToken))) {
    return 'env'
  }
  const authService = new ServerAdminAuthService(env)
  const { tokens } = await authService.listTokens().catch(() => ({ tokens: [] }))
  const matched = tokens.find((record) => hashesEqual(candidateHash, record.tokenHash))
  return matched?.id ?? null
}

function getServerVersion(): string {
  return process.env.APP_VERSION || '999.0.0-local'
}

async function readJsonBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const raw = await req.text()
    if (!raw.trim()) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw ApiError.badRequest('JSON object body required')
    }
    return parsed as Record<string, unknown>
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('Invalid JSON body')
  }
}

export async function handleServerPairClaim(req: Request): Promise<Response> {
  try {
    if (req.method !== 'POST') {
      throw new ApiError(405, `Method ${req.method} not allowed`, 'METHOD_NOT_ALLOWED')
    }
    const body = await readJsonBody(req)
    const code = typeof body.code === 'string' ? body.code : ''
    const deviceName = typeof body.deviceName === 'string' ? body.deviceName.trim().slice(0, 80) : undefined

    const authService = new ServerAdminAuthService()
    const result = await serverPairingService.claimPairingCode({ code, deviceName }, authService)
    if (!result.ok) {
      return Response.json(
        { ok: false, error: result.error, code: result.code },
        { status: result.status, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    const serverMode = getActiveServerMode()
    return Response.json(
      {
        ok: true,
        token: result.token,
        tokenId: result.record.id,
        tokenName: result.record.name,
        tokenPreview: result.record.tokenPreview,
        version: getServerVersion(),
        protocolVersion: SERVER_PROTOCOL_VERSION,
        serverMode,
        hostInfo: getServerHostInfo(),
        capabilities: getServerCapabilities({ serverMode }),
        workspaceRoots: getDiscoverableWorkspaceRoots(),
      },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    return errorResponse(error)
  }
}

export async function handleServerPairApi(
  req: Request,
  _url: URL,
  segments: string[],
  options: { serverPort: number },
): Promise<Response> {
  try {
    const action = segments[2]
    if (action === 'create' && req.method === 'POST') {
      const body = await readJsonBody(req)
      const ttlSeconds = typeof body.ttlSeconds === 'number' && Number.isFinite(body.ttlSeconds)
        ? body.ttlSeconds
        : undefined
      const rawBaseUrlOverride =
        typeof body.publicUrl === 'string'
          ? body.publicUrl.trim()
          : typeof body.baseUrl === 'string'
            ? body.baseUrl.trim()
            : ''
      let resolvedPublicUrl = resolveConfiguredPublicServerUrl()
      if (rawBaseUrlOverride) {
        const normalized = normalizePublicServerUrl(rawBaseUrlOverride)
        if (!normalized) {
          throw ApiError.badRequest('Invalid publicUrl/baseUrl; expected http(s)://host[:port][/path]')
        }
        resolvedPublicUrl = normalized
      }
      const created = serverPairingService.createPairingCode({
        ttlMs: ttlSeconds !== undefined ? ttlSeconds * 1000 : undefined,
      })
      const addresses = collectReachableServerAddresses(options.serverPort, {
        publicUrl: resolvedPublicUrl,
      })
      const hostname = os.hostname()
      const workspaceRoots = getDiscoverableWorkspaceRoots()
      const defaultWorkDir = workspaceRoots[1] ?? workspaceRoots[0] ?? null
      const primaryUrl = resolvedPublicUrl || addresses[0]?.url || `http://127.0.0.1:${options.serverPort}`
      const connectUri = buildServerConnectUri({
        baseUrl: primaryUrl,
        name: hostname,
        defaultWorkDir,
        pairCode: created.code,
      })
      const connectUrls = addresses.map((entry) => ({
        ...entry,
        connectUri: buildServerConnectUri({
          baseUrl: entry.url,
          name: hostname,
          defaultWorkDir,
          pairCode: created.code,
        }),
      }))

      return Response.json(
        {
          ok: true,
          code: created.code,
          expiresAt: created.expiresAt,
          ttlSeconds: created.ttlSeconds,
          port: options.serverPort,
          hostname,
          serverMode: getActiveServerMode(),
          publicUrl: resolvedPublicUrl,
          onlyPrivateAddresses: !resolvedPublicUrl && hasOnlyPrivateOrContainerAddresses(addresses),
          addresses,
          connectUri,
          connectUrls,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }

    if (action === 'status' && req.method === 'GET') {
      return Response.json({
        ok: true,
        pairing: serverPairingService.getActivePairingSummary(),
      })
    }

    if (action === 'cancel' && req.method === 'POST') {
      serverPairingService.clear()
      return Response.json({ ok: true })
    }

    throw ApiError.notFound(`Unknown server-pair endpoint: ${action ?? ''}`)
  } catch (error) {
    return errorResponse(error)
  }
}

export async function handleServerAuthApi(
  req: Request,
  _url: URL,
  segments: string[],
  options: { serverPort: number },
): Promise<Response> {
  try {
    const sub = segments[2]
    const id = segments[3]
    const authService = new ServerAdminAuthService()

    if (sub === 'ws-ticket' && !id && req.method === 'POST') {
      const bearer = extractBearerToken(req)
      const tokenId = isLocalAccessAuthorized(req)
        ? 'local'
        : await resolveAdminTokenId(bearer)
      const issued = serverWsTicketService.issueTicket({ tokenId })
      return Response.json(
        {
          ok: true,
          ticket: issued.ticket,
          expiresAt: issued.expiresAt,
          ttlSeconds: issued.ttlSeconds,
        },
        { headers: { 'Cache-Control': 'no-store' } },
      )
    }

    if (sub === 'tokens' && !id && req.method === 'GET') {
      const { envTokenConfigured, tokens } = await authService.listTokens()
      const publicUrl = resolveConfiguredPublicServerUrl()
      const addresses = collectReachableServerAddresses(options.serverPort, { publicUrl })
      const safeTokens = tokens.map((item) => ({
        id: item.id,
        name: item.name,
        tokenPreview: item.tokenPreview,
        createdAt: item.createdAt,
        lastUsedAt: item.lastUsedAt,
      }))
      return Response.json({
        ok: true,
        envTokenConfigured,
        hostModeActive: envTokenConfigured || safeTokens.length > 0 || serverPairingService.hasActivePairing(),
        tokens: safeTokens,
        pairing: serverPairingService.getActivePairingSummary(),
        port: options.serverPort,
        hostname: os.hostname(),
        serverMode: getActiveServerMode(),
        publicUrl,
        addresses,
      })
    }

    if (sub === 'tokens' && !id && req.method === 'POST') {
      const body = await readJsonBody(req)
      const name = typeof body.name === 'string' ? body.name : undefined
      const created = await authService.createToken(name)
      const publicUrl = resolveConfiguredPublicServerUrl()
      const addresses = collectReachableServerAddresses(options.serverPort, { publicUrl })
      const hostname = os.hostname()
      const primaryUrl = publicUrl || addresses[0]?.url || `http://127.0.0.1:${options.serverPort}`
      return Response.json(
        {
          ok: true,
          token: created.token,
          record: {
            id: created.record.id,
            name: created.record.name,
            tokenPreview: created.record.tokenPreview,
            createdAt: created.record.createdAt,
            lastUsedAt: created.record.lastUsedAt,
          },
          connectUri: buildServerConnectUri({
            baseUrl: primaryUrl,
            name: hostname,
            token: created.token,
          }),
        },
        { status: 201, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    if (sub === 'tokens' && id && req.method === 'DELETE') {
      const revoked = await authService.revokeToken(decodeURIComponent(id))
      notifyAdminTokenRevoked(revoked.id)
      return Response.json({
        ok: true,
        revoked: {
          id: revoked.id,
          name: revoked.name,
          tokenPreview: revoked.tokenPreview,
        },
      })
    }

    throw ApiError.notFound(`Unknown server-auth endpoint: ${sub ?? ''}`)
  } catch (error) {
    return errorResponse(error)
  }
}
