import type {
  ConnectorConfiguration,
  ConnectorUserConfigField,
} from '../../services/connectors/types.js'
import { installPluginOp } from '../../services/plugins/pluginOperations.js'
import { runWithCwdOverride } from '../../utils/cwd.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import {
  addMarketplaceSource,
  clearMarketplacesCache,
  loadKnownMarketplacesConfig,
  refreshMarketplace,
  removeMarketplaceSource,
} from '../../utils/plugins/marketplaceManager.js'
import { parseMarketplaceInput } from '../../utils/plugins/parseMarketplaceInput.js'
import { loadAllPluginsCacheOnly } from '../../utils/plugins/pluginLoader.js'
import {
  clearPluginOptionsCache,
  getPluginOptionSummary,
  savePluginOptions,
  type PluginOptionSchema,
} from '../../utils/plugins/pluginOptionsStorage.js'
import {
  MarketplaceSourceSchema,
  type MarketplaceSource,
  type PluginScope,
} from '../../utils/plugins/schemas.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { PluginService } from '../services/pluginService.js'
import { reloadSessionComponents } from '../services/sessionComponentReloadService.js'

const pluginService = new PluginService()
const MANAGED_CONNECTOR_MARKETPLACES = new Set(['haha-connectors', 'haha-custom'])
const OPTION_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

function schemaToUserConfigFields(schema?: PluginOptionSchema): ConnectorUserConfigField[] {
  if (!schema) return []
  return Object.entries(schema).map(([key, def]) => ({
    key,
    type: def.type,
    title: def.title,
    ...(def.description ? { description: def.description } : {}),
    ...(def.required !== undefined ? { required: def.required } : {}),
    ...(def.sensitive !== undefined ? { sensitive: def.sensitive } : {}),
    ...(def.default !== undefined && typeof def.default !== 'object' ? { default: def.default } : {}),
    ...(typeof (def as { placeholder?: unknown }).placeholder === 'string'
      ? { placeholder: (def as { placeholder: string }).placeholder }
      : {}),
    ...(Array.isArray((def as { options?: unknown }).options)
      ? { options: (def as { options: string[] }).options }
      : {}),
  }))
}

async function resolvePluginForOptions(pluginId: string, cwd?: string) {
  resetSettingsCache()
  const runner = async () => {
    const loaded = await loadAllPluginsCacheOnly()
    const all = [...loaded.enabled, ...loaded.disabled]
    return all.find((plugin) => plugin.source === pluginId || plugin.repository === pluginId)
  }
  return cwd ? runWithCwdOverride(cwd, runner) : runner()
}

function validateOptionValues(
  rawValues: unknown,
  schema: PluginOptionSchema,
): Record<string, string | number | boolean> {
  if (!rawValues || typeof rawValues !== 'object' || Array.isArray(rawValues)) {
    throw ApiError.badRequest('Expected "values" to be an object')
  }
  const entries = Object.entries(rawValues as Record<string, unknown>)
  if (entries.length > 64) {
    throw ApiError.badRequest('Too many plugin option fields')
  }
  const normalized: Record<string, string | number | boolean> = {}
  for (const [key, value] of entries) {
    if (!OPTION_KEY_RE.test(key)) {
      throw ApiError.badRequest(`Invalid plugin option key: "${key}"`)
    }
    if (!Object.hasOwn(schema, key)) {
      throw ApiError.badRequest(`Unknown plugin option: "${key}"`)
    }
    const fieldDef = schema[key]
    if (value === undefined || value === null) continue
    if (typeof value === 'string') {
      if (value.length > 8192 || /[\r\n\0]/.test(value)) {
        throw ApiError.badRequest(`Invalid value for option "${key}"`)
      }
      // Do not overwrite an existing secret with an empty form field.
      if (fieldDef?.sensitive === true && value === '') {
        continue
      }
      if (fieldDef?.type === 'number') {
        const parsed = Number(value)
        if (!Number.isFinite(parsed)) {
          throw ApiError.badRequest(`Option "${key}" must be a valid number`)
        }
        normalized[key] = parsed
        continue
      }
      if (fieldDef?.type === 'boolean') {
        if (value === 'true') normalized[key] = true
        else if (value === 'false') normalized[key] = false
        else throw ApiError.badRequest(`Option "${key}" must be a boolean`)
        continue
      }
      const allowedOptions = (fieldDef as { options?: string[] } | undefined)?.options
      if (Array.isArray(allowedOptions) && allowedOptions.length > 0 && value !== '' && !allowedOptions.includes(value)) {
        throw ApiError.badRequest(`Option "${key}" must be one of the allowed choices`)
      }
      normalized[key] = value
      continue
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw ApiError.badRequest(`Option "${key}" must be a finite number`)
      }
      normalized[key] = value
      continue
    }
    if (typeof value === 'boolean') {
      normalized[key] = value
      continue
    }
    throw ApiError.badRequest(`Unsupported value type for option "${key}"`)
  }
  return normalized
}

async function resolveMarketplaceSourceInput(rawSource: unknown): Promise<MarketplaceSource> {
  if (typeof rawSource === 'string') {
    const trimmed = rawSource.trim()
    if (!trimmed) {
      throw ApiError.badRequest('Missing marketplace "source"')
    }
    const parsed = await parseMarketplaceInput(trimmed)
    if (!parsed) {
      throw ApiError.badRequest('Unrecognized marketplace source format. Provide a Git URL, GitHub owner/repo, marketplace URL, or local directory path.')
    }
    if ('error' in parsed) {
      throw ApiError.badRequest(parsed.error)
    }
    return parsed
  }
  if (rawSource && typeof rawSource === 'object' && !Array.isArray(rawSource)) {
    const parsed = MarketplaceSourceSchema.safeParse(rawSource)
    if (!parsed.success) {
      throw ApiError.badRequest('Invalid marketplace source configuration')
    }
    return parsed.data
  }
  throw ApiError.badRequest('Missing or invalid marketplace "source"')
}

export async function handlePluginsApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const method = req.method
    const sub = segments[2]
    const subArg = segments[3] ? decodeURIComponent(segments[3]) : undefined
    const subAction = segments[4]
    const cwd = url.searchParams.get('cwd') || undefined

    if (method === 'GET' && !sub) {
      return Response.json(await pluginService.listPlugins(cwd))
    }

    if (method === 'GET' && sub === 'detail' && !subArg) {
      const pluginId = url.searchParams.get('id')
      if (!pluginId) {
        throw ApiError.badRequest('Missing required "id" query parameter')
      }
      return Response.json({
        detail: await pluginService.getPluginDetail(pluginId, cwd),
      })
    }

    if (sub === 'marketplaces') {
      if (method === 'GET' && !subArg) {
        const list = await pluginService.listPlugins(cwd)
        return Response.json({ marketplaces: list.marketplaces })
      }
      if (method === 'POST' && !subArg) {
        const body = await parseJsonBody(req)
        assertAllowedBodyKeys(body, ['source'])
        const source = await resolveMarketplaceSourceInput(body.source)
        let added: { name: string, alreadyMaterialized: boolean }
        try {
          added = await addMarketplaceSource(source)
        } catch (error) {
          throw ApiError.badRequest(error instanceof Error ? error.message : String(error))
        }
        clearMarketplacesCache()
        clearAllCaches()
        const list = await pluginService.listPlugins(cwd)
        const marketplace = list.marketplaces.find((item) => item.name === added.name)
        return Response.json(
          {
            ok: true,
            message: added.alreadyMaterialized
              ? `Marketplace "${added.name}" is already configured`
              : `Added marketplace "${added.name}"`,
            ...(marketplace ? { marketplace } : {}),
          },
          { status: added.alreadyMaterialized ? 200 : 201 },
        )
      }
      if (method === 'DELETE' && subArg && !subAction) {
        if (MANAGED_CONNECTOR_MARKETPLACES.has(subArg)) {
          throw ApiError.badRequest(`Managed marketplace "${subArg}" cannot be removed directly`)
        }
        const known = await loadKnownMarketplacesConfig()
        if (!known[subArg]) {
          throw ApiError.notFound(`Marketplace not found: ${subArg}`)
        }
        try {
          await removeMarketplaceSource(subArg)
        } catch (error) {
          throw ApiError.badRequest(error instanceof Error ? error.message : String(error))
        }
        clearMarketplacesCache()
        clearAllCaches()
        return Response.json({ ok: true, message: `Removed marketplace "${subArg}"` })
      }
      if (method === 'POST' && subArg && subAction === 'update' && segments.length === 5) {
        const known = await loadKnownMarketplacesConfig()
        if (!known[subArg]) {
          throw ApiError.notFound(`Marketplace not found: ${subArg}`)
        }
        try {
          await refreshMarketplace(subArg)
        } catch (error) {
          throw ApiError.badRequest(error instanceof Error ? error.message : String(error))
        }
        clearMarketplacesCache()
        clearAllCaches()
        return Response.json({ ok: true, message: `Updated marketplace "${subArg}"` })
      }
      throw new ApiError(
        405,
        `Method ${method} not allowed on /api/plugins/marketplaces`,
        'METHOD_NOT_ALLOWED',
      )
    }

    if (sub === 'install' && !subArg) {
      if (method !== 'POST') {
        throw new ApiError(405, `Method ${method} not allowed on /api/plugins/install`, 'METHOD_NOT_ALLOWED')
      }
      const body = await parseJsonBody(req)
      assertAllowedBodyKeys(body, ['spec', 'id', 'plugin', 'scope', 'cwd'])
      const spec = asString(body.spec) ?? asString(body.id) ?? asString(body.plugin)
      if (!spec) {
        throw ApiError.badRequest('Missing or invalid "spec" in request body')
      }
      const scope = coerceScope(body.scope, false) ?? 'user'
      const projectRoot = coerceProjectRoot(body.cwd)
      if ((scope === 'project' || scope === 'local') && !projectRoot) {
        throw ApiError.badRequest(`Plugin install for "${scope}" scope requires a valid "cwd" directory`)
      }
      let result: Awaited<ReturnType<typeof installPluginOp>>
      try {
        result = projectRoot
          ? await runWithCwdOverride(projectRoot, () => installPluginOp(spec, scope))
          : await installPluginOp(spec, scope)
      } catch (error) {
        throw ApiError.badRequest(error instanceof Error ? error.message : String(error))
      }
      if (!result.success) {
        throw ApiError.badRequest(result.message)
      }
      clearAllCaches()
      return Response.json({
        ok: true,
        message: result.message,
        ...(result.pluginId ? { pluginId: result.pluginId } : {}),
      })
    }

    if (sub === 'options' && !subArg) {
      if (method === 'GET') {
        const pluginId = url.searchParams.get('id')?.trim()
        if (!pluginId) {
          throw ApiError.badRequest('Missing required "id" query parameter')
        }
        const projectRoot = cwd ? coerceProjectRoot(cwd) : undefined
        const plugin = await resolvePluginForOptions(pluginId, projectRoot)
        if (!plugin) {
          throw ApiError.notFound(`Plugin not found: ${pluginId}`)
        }
        const schema = plugin.manifest.userConfig as PluginOptionSchema | undefined
        const fields = schemaToUserConfigFields(schema)
        clearPluginOptionsCache()
        const summary = getPluginOptionSummary(plugin.source, schema)
        return Response.json({
          pluginId: plugin.source,
          fields,
          values: summary.configuredFields as ConnectorConfiguration,
          configuredSecretKeys: summary.configuredSecretKeys,
        })
      }
      if (method === 'PUT') {
        const body = await parseJsonBody(req)
        assertAllowedBodyKeys(body, ['id', 'values', 'cwd'])
        const pluginId = asString(body.id)
        if (!pluginId) {
          throw ApiError.badRequest('Missing or invalid "id" in request body')
        }
        const projectRoot = coerceProjectRoot(body.cwd)
        const plugin = await resolvePluginForOptions(pluginId, projectRoot)
        if (!plugin) {
          throw ApiError.notFound(`Plugin not found: ${pluginId}`)
        }
        const schema = (plugin.manifest.userConfig ?? {}) as PluginOptionSchema
        const normalizedValues = validateOptionValues(body.values, schema)
        if (Object.keys(normalizedValues).length > 0) {
          savePluginOptions(plugin.source, normalizedValues, schema)
        }
        clearPluginOptionsCache()
        clearAllCaches()
        const fields = schemaToUserConfigFields(schema)
        const summary = getPluginOptionSummary(plugin.source, schema)
        return Response.json({
          ok: true,
          message: 'Plugin options saved',
          pluginId: plugin.source,
          fields,
          values: summary.configuredFields as ConnectorConfiguration,
          configuredSecretKeys: summary.configuredSecretKeys,
        })
      }
      throw new ApiError(405, `Method ${method} not allowed on /api/plugins/options`, 'METHOD_NOT_ALLOWED')
    }

    if (method === 'POST' && sub === 'reload' && !subArg) {
      const sessionId = url.searchParams.get('sessionId') || undefined
      const response = await pluginService.reloadPlugins(cwd)
      if (!sessionId) {
        return Response.json(response)
      }

      return Response.json({
        ...response,
        session: await reloadSessionComponents(sessionId),
      })
    }

    if (method === 'POST' && sub && !subArg) {
      const body = await parseJsonBody(req)
      const pluginId = asString(body.id)
      if (!pluginId) {
        throw ApiError.badRequest('Missing or invalid "id" in request body')
      }

      assertAllowedBodyKeys(
        body,
        sub === 'uninstall'
          ? ['id', 'scope', 'keepData', 'cwd']
          : ['id', 'scope', 'cwd'],
      )
      const bodyCwd = coerceProjectRoot(body.cwd)

      switch (sub) {
        case 'enable': {
          const scope = coerceScope(body.scope, false)
          return Response.json(await pluginService.enablePlugin(pluginId, scope, bodyCwd))
        }
        case 'disable': {
          const scope = coerceScope(body.scope, false)
          return Response.json(await pluginService.disablePlugin(pluginId, scope, bodyCwd))
        }
        case 'update': {
          const scope = coerceScope(body.scope, true)
          return Response.json(
            await pluginService.updatePlugin(pluginId, scope as PluginScope | undefined, bodyCwd),
          )
        }
        case 'uninstall': {
          const scope = coerceScope(body.scope, false)
          if ('keepData' in body && typeof body.keepData !== 'boolean') {
            throw ApiError.badRequest('"keepData" must be a boolean')
          }
          return Response.json(
            await pluginService.uninstallPlugin(
              pluginId,
              scope,
              body.keepData === true,
              bodyCwd,
            ),
          )
        }
        default:
          throw ApiError.notFound(`Unknown plugins endpoint: ${sub}`)
      }
    }

    throw new ApiError(
      405,
      `Method ${method} not allowed on /api/plugins${sub ? `/${sub}` : ''}`,
      'METHOD_NOT_ALLOWED',
    )
  } catch (error) {
    return errorResponse(error)
  }
}

async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  try {
    const body = await req.json() as unknown
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw ApiError.badRequest('JSON body must be an object')
    }
    return body as Record<string, unknown>
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('Invalid JSON body')
  }
}

function asString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const normalized = value.trim()
  return normalized.length > 0 && normalized.length <= 512
    ? normalized
    : undefined
}

function coerceScope(value: unknown, allowManaged: boolean):
  | 'user'
  | 'project'
  | 'local'
  | 'managed'
  | undefined {
  if (value == null) return undefined
  if (
    value === 'user' ||
    value === 'project' ||
    value === 'local' ||
    (allowManaged && value === 'managed')
  ) {
    return value
  }
  throw ApiError.badRequest(
    `Invalid "scope". Expected one of: user, project, local${allowManaged ? ', managed' : ''}`,
  )
}

function coerceProjectRoot(value: unknown): string | undefined {
  if (value == null) return undefined
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    throw ApiError.badRequest('"cwd" must be a non-empty absolute directory path')
  }
  if (!isAbsolute(value)) {
    throw ApiError.badRequest('"cwd" must be an absolute directory path')
  }
  const normalized = resolve(value)
  try {
    if (!statSync(normalized).isDirectory()) {
      throw ApiError.badRequest('"cwd" must reference an existing directory')
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('"cwd" must reference an existing directory')
  }
  return normalized
}

function assertAllowedBodyKeys(
  body: Record<string, unknown>,
  allowed: string[],
): void {
  const allowedKeys = new Set(allowed)
  const unknownKey = Object.keys(body).find((key) => !allowedKeys.has(key))
  if (unknownKey) {
    throw ApiError.badRequest(`Unknown request field: "${unknownKey}"`)
  }
}
