import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { assertMiniAppUseConfigPatch } from '../../services/miniapp/config.js'
import { isMiniAppUseError } from '../../services/miniapp/errors.js'
import type { MiniAppUseConfig } from '../../services/miniapp/types.js'
import {
  getMiniAppUseService,
  type MiniAppUseService,
} from '../../services/miniapp/service.js'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const CONFIG_PATCH_KEYS = new Set([
  'enabled',
  'cdpPort',
  'autoStart',
  'autoDetect',
  'connectTimeoutMs',
  'startupTimeoutMs',
  'wmpfCommand',
  'registryPath',
  'bridgePluginPath',
  'defaultAppId',
])

async function readJsonObject(req: Request): Promise<Record<string, unknown>> {
  let raw: string
  try {
    raw = await req.text()
  } catch {
    throw ApiError.badRequest('Failed to read request body')
  }
  if (!raw.trim()) throw ApiError.badRequest('A JSON object is required')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw ApiError.badRequest('A valid JSON object is required')
  }
  if (!isPlainObject(parsed)) throw ApiError.badRequest('A JSON object is required')
  return parsed
}

export async function handleMiniAppUseApi(
  req: Request,
  _url: URL,
  segments: string[],
  service: MiniAppUseService = getMiniAppUseService(),
): Promise<Response> {
  const resource = segments[2]
  try {
    if (resource === 'status' && req.method === 'GET') {
      return Response.json(await service.getStatus())
    }
    if (resource === 'config' && req.method === 'GET') {
      return Response.json(service.getConfig())
    }
    if (resource === 'config' && req.method === 'PUT') {
      const body = await readJsonObject(req)
      const unsupported = Object.keys(body).filter(
        key => !CONFIG_PATCH_KEYS.has(key),
      )
      if (unsupported.length > 0) {
        throw ApiError.badRequest(
          `Unsupported configuration key: ${unsupported.join(', ')}`,
        )
      }
      try {
        assertMiniAppUseConfigPatch(body as Partial<MiniAppUseConfig>)
      } catch (error) {
        return Response.json(
          {
            error: error instanceof Error ? error.message : 'Invalid configuration',
            code: 'miniapp_config_invalid',
          },
          { status: 400 },
        )
      }
      return Response.json(service.updateConfig(body as Partial<MiniAppUseConfig>))
    }
    if (resource === 'disconnect' && req.method === 'POST') {
      service.disconnectAll()
      return Response.json({ ok: true })
    }
    return Response.json({ error: 'Not found' }, { status: 404 })
  } catch (error) {
    if (isMiniAppUseError(error)) {
      const status = error.code === 'miniapp_config_invalid' ? 400 : 500
      return Response.json(
        { error: error.message, code: error.code },
        { status },
      )
    }
    return errorResponse(error)
  }
}