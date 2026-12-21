import type {
  ConnectorAction,
  ConnectorActionOptions,
  ConnectorImportFormat,
  CustomConnectorInput,
} from '../../services/connectors/types.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import {
  ConnectorServiceError,
  getConnectorService,
  type ConnectorImportCommitPayload,
  type ConnectorService,
} from '../services/connectorService.js'

const actions = new Set<string>(['prepare', 'authenticate', 'check', 'cancel', 'deactivate', 'remove'])
const validAuthModes = new Set<string>(['none', 'oauth', 'api-key'])
const validImportFormats = new Set<ConnectorImportFormat>(['auto', 'mcp-json'])
const CONFIG_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

type ConnectorsApiService = Pick<ConnectorService, 'list' | 'get' | 'action'> &
  Partial<
    Pick<
      ConnectorService,
      | 'createCustom'
      | 'updateCustom'
      | 'deleteCustom'
      | 'approveTrust'
      | 'setDisabledTools'
      | 'importPreview'
      | 'importCommit'
    >
  >

async function parseJsonObject(req: Request): Promise<Record<string, unknown>> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    throw ApiError.badRequest('Expected a JSON object')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw ApiError.badRequest('Expected a JSON object')
  }
  return body as Record<string, unknown>
}

function validateConfigurationObject(config: unknown): void {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw ApiError.badRequest('Invalid connector configuration')
  }
  const entries = Object.entries(config as Record<string, unknown>)
  if (entries.length > 64) {
    throw ApiError.badRequest('Invalid connector configuration')
  }
  for (const [key, value] of entries) {
    if (!CONFIG_KEY_RE.test(key)) {
      throw ApiError.badRequest('Invalid connector configuration')
    }
    if (typeof value === 'string') {
      if (value.length > 8192 || /[\r\n\0]/.test(value)) {
        throw ApiError.badRequest('Invalid connector configuration')
      }
      continue
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw ApiError.badRequest('Invalid connector configuration')
      }
      continue
    }
    if (typeof value === 'boolean') {
      continue
    }
    throw ApiError.badRequest('Invalid connector configuration')
  }
}

function mapServiceError(error: unknown): unknown {
  if (!(error instanceof ConnectorServiceError)) return error
  const code =
    error.statusCode === 409
      ? 'CONFLICT'
      : error.statusCode === 404
        ? 'NOT_FOUND'
        : error.statusCode === 403
          ? 'FORBIDDEN'
          : 'BAD_REQUEST'
  return new ApiError(error.statusCode, error.message, code)
}

export function createConnectorsApi(getService: () => Promise<ConnectorsApiService>) {
  return async (req: Request, url: URL, segments: string[]): Promise<Response> => {
    try {
      if (segments.length > 4) {
        throw ApiError.notFound('Unknown connector endpoint')
      }

      const rawSegment2 = segments[2]
      const rawSegment3 = segments[3]

      // Collection routes: /api/connectors
      if (!rawSegment2) {
        if (req.method === 'GET') {
          const service = await getService()
          return Response.json({ items: service.list() })
        }
        if (req.method === 'POST') {
          const body = await parseJsonObject(req)
          const service = await getService()
          if (!service.createCustom) throw ApiError.notFound('Custom connectors are not enabled')
          const connector = service.createCustom(body as unknown as CustomConnectorInput)
          return Response.json({ connector }, { status: 201 })
        }
        throw new ApiError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED')
      }

      // Import routes: /api/connectors/import and /api/connectors/import/preview
      if (rawSegment2 === 'import') {
        if (rawSegment3 === 'preview') {
          if (req.method !== 'POST') throw new ApiError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED')
          const body = await parseJsonObject(req)
          if (typeof body.content !== 'string' || body.content.length > 512_000) {
            throw ApiError.badRequest('Expected "content" string (max 512KB)')
          }
          const format = (body.format ?? 'auto') as ConnectorImportFormat
          if (!validImportFormats.has(format)) {
            throw ApiError.badRequest('Invalid import format')
          }
          const service = await getService()
          if (!service.importPreview) throw ApiError.notFound('Connector import is not enabled')
          return Response.json(service.importPreview(body.content, format))
        }
        if (!rawSegment3) {
          if (req.method !== 'POST') throw new ApiError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED')
          const body = await parseJsonObject(req)
          const hasContent = typeof body.content === 'string'
          const hasItems = Array.isArray(body.items)
          if (!hasContent && !hasItems) {
            throw ApiError.badRequest('Expected "items" array or "content" string')
          }
          if (hasContent && (body.content as string).length > 512_000) {
            throw ApiError.badRequest('Import content exceeds 512KB limit')
          }
          if (hasItems && (body.items as unknown[]).length > 50) {
            throw ApiError.badRequest('At most 50 connectors can be imported at once')
          }
          if ('format' in body && !validImportFormats.has(body.format as ConnectorImportFormat)) {
            throw ApiError.badRequest('Invalid import format')
          }
          if ('autoApproveTrust' in body && typeof body.autoApproveTrust !== 'boolean') {
            throw ApiError.badRequest('autoApproveTrust must be a boolean')
          }
          if ('secretsByIndex' in body && body.secretsByIndex !== undefined) {
            if (!body.secretsByIndex || typeof body.secretsByIndex !== 'object' || Array.isArray(body.secretsByIndex)) {
              throw ApiError.badRequest('Invalid secretsByIndex')
            }
          }
          if ('selectedIndices' in body && body.selectedIndices !== undefined) {
            if (
              !Array.isArray(body.selectedIndices) ||
              body.selectedIndices.length > 50 ||
              body.selectedIndices.some((idx) => typeof idx !== 'number' || !Number.isInteger(idx) || idx < 0)
            ) {
              throw ApiError.badRequest('selectedIndices must be an array of non-negative integers')
            }
          }
          const service = await getService()
          if (!service.importCommit) throw ApiError.notFound('Connector import is not enabled')
          const result = await service.importCommit(body as unknown as ConnectorImportCommitPayload)
          return Response.json(result, { status: 201 })
        }
        throw ApiError.notFound('Unknown connector endpoint')
      }

      const id = decodeURIComponent(rawSegment2)

      // Item routes: /api/connectors/:id
      if (!rawSegment3) {
        if (req.method === 'GET') {
          const service = await getService()
          return Response.json({ connector: service.get(id) })
        }
        if (req.method === 'PUT') {
          const body = await parseJsonObject(req)
          const sessionId = typeof body.sessionId === 'string' ? body.sessionId : url.searchParams.get('sessionId') || undefined
          const { sessionId: _ignoredSessionId, ...patch } = body
          const service = await getService()
          if (!service.updateCustom) throw ApiError.notFound('Custom connectors are not enabled')
          const connector = await service.updateCustom(id, patch as Partial<CustomConnectorInput>, sessionId)
          return Response.json({ connector })
        }
        if (req.method === 'DELETE') {
          const sessionId = url.searchParams.get('sessionId') || undefined
          const service = await getService()
          if (!service.deleteCustom) throw ApiError.notFound('Custom connectors are not enabled')
          await service.deleteCustom(id, sessionId)
          return Response.json({ ok: true })
        }
        throw new ApiError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED')
      }

      // Trust approval: POST /api/connectors/:id/trust
      if (rawSegment3 === 'trust') {
        if (req.method !== 'POST') throw new ApiError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED')
        const body = await parseJsonObject(req)
        if (Object.keys(body).some((key) => key !== 'configHash')) {
          throw ApiError.badRequest('Unknown trust approval field')
        }
        if ('configHash' in body && body.configHash !== undefined && typeof body.configHash !== 'string') {
          throw ApiError.badRequest('configHash must be a string')
        }
        const service = await getService()
        if (!service.approveTrust) throw ApiError.notFound('Connector trust management is not enabled')
        return Response.json({
          connector: service.approveTrust(id, body.configHash as string | undefined),
        })
      }

      // Per-tool enable/disable: PUT /api/connectors/:id/tools
      if (rawSegment3 === 'tools') {
        if (req.method !== 'PUT') throw new ApiError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED')
        const body = await parseJsonObject(req)
        if (Object.keys(body).some((key) => key !== 'disabledTools' && key !== 'sessionId')) {
          throw ApiError.badRequest('Unknown connector tools field')
        }
        if (!Array.isArray(body.disabledTools) || body.disabledTools.length > 500) {
          throw ApiError.badRequest('disabledTools must be an array of tool names')
        }
        const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined
        const service = await getService()
        if (!service.setDisabledTools) throw ApiError.notFound('Connector tool controls are not enabled')
        const connector = await service.setDisabledTools(id, body.disabledTools as string[], sessionId)
        return Response.json({ connector })
      }

      // Action routes: POST /api/connectors/:id/:action
      if (!actions.has(rawSegment3)) {
        throw ApiError.notFound('Unknown connector endpoint')
      }
      if (req.method !== 'POST') {
        throw new ApiError(405, 'Method not allowed', 'METHOD_NOT_ALLOWED')
      }
      const options = await parseJsonObject(req)
      if (Object.keys(options).some((key) => !['acknowledgeSharedCredentials', 'sessionId', 'configuration', 'authMode', 'autoAuthenticate'].includes(key))) {
        throw ApiError.badRequest('Unknown connector action field')
      }
      if ('acknowledgeSharedCredentials' in options && typeof options.acknowledgeSharedCredentials !== 'boolean') {
        throw ApiError.badRequest('acknowledgeSharedCredentials must be a boolean')
      }
      if ('sessionId' in options && (typeof options.sessionId !== 'string' || !options.sessionId.trim() || options.sessionId.length > 256)) {
        throw ApiError.badRequest('Invalid sessionId')
      }
      if ('authMode' in options) {
        if (!['prepare', 'authenticate'].includes(rawSegment3)) {
          throw ApiError.badRequest('authMode is only accepted during setup or authentication')
        }
        if (typeof options.authMode !== 'string' || !validAuthModes.has(options.authMode)) {
          throw ApiError.badRequest('Invalid authMode')
        }
      }
      if ('autoAuthenticate' in options) {
        if (rawSegment3 !== 'prepare') {
          throw ApiError.badRequest('autoAuthenticate is only accepted during setup')
        }
        if (typeof options.autoAuthenticate !== 'boolean') {
          throw ApiError.badRequest('autoAuthenticate must be a boolean')
        }
      }
      if ('configuration' in options) {
        if (!['prepare', 'authenticate'].includes(rawSegment3)) {
          throw ApiError.badRequest('Configuration is only accepted during setup or authentication')
        }
        validateConfigurationObject(options.configuration)
      }
      const service = await getService()
      return Response.json(
        { connector: service.action(id, rawSegment3 as ConnectorAction, options as ConnectorActionOptions) },
        { status: 202 },
      )
    } catch (error) {
      return errorResponse(mapServiceError(error))
    }
  }
}

export const handleConnectorsApi = createConnectorsApi(getConnectorService)
