/**
 * Providers REST API
 *
 * GET    /api/providers                  — list all saved providers + activeId + providerOrder
 * GET    /api/providers/presets           — list available presets
 * GET    /api/providers/auth-status       — check whether any usable auth exists
 *                                           (?providerId=<id>: only that provider's own auth)
 * GET    /api/providers/settings          — read cc-haha managed settings.json
 * GET    /api/providers/cc-switch/scan    — scan a local cc-switch install
 * GET    /api/providers/magpie            — the local Magpie gateway's state and catalog
 * POST   /api/providers/magpie/open       — open the Magpie app (macOS)
 * POST   /api/providers                  — add a provider
 * POST   /api/providers/cc-switch/import  — import scanned cc-switch providers
 * POST   /api/providers/models            — list upstream models for a config
 * PUT    /api/providers/settings          — update cc-haha managed settings.json
 * PUT    /api/providers/:id              — update a provider
 * DELETE /api/providers/:id              — delete a provider
 * POST   /api/providers/:id/activate     — activate a saved provider
 * GET    /api/providers/:id/models       — read built-in OAuth model mapping
 * PUT    /api/providers/:id/models       — update built-in OAuth model mapping
 * POST   /api/providers/official         — activate official (clear env)
 * POST   /api/providers/:id/test         — test a saved provider
 * POST   /api/providers/test             — test unsaved config
 */

import { z } from 'zod'
import { ProviderService } from '../services/providerService.js'
import { openMagpieApp } from '../services/magpieGateway.js'
import { PROVIDER_PRESETS } from '../config/providerPresets.js'
import {
  ApiFormatSchema,
  CreateProviderSchema,
  DEEPSEEK_ACCOUNT_PROVIDER_ID,
  ModelContextWindowsSchema,
  ModelMappingSchema,
  ProviderProxyConfigSchema,
  UpdateProviderSchema,
  TestProviderSchema,
  ReorderProvidersSchema,
} from '../types/provider.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { diagnosticsService } from '../services/diagnosticsService.js'
import {
  readCcSwitchProviders,
  resolveCcSwitchImports,
  toCcSwitchScanResult,
} from '../services/ccSwitchImport.js'
import { fetchProviderModels } from '../services/providerModelCatalog.js'
import {
  ANTIGRAVITY_PROVIDER_ID,
  AntigravityError,
  cancelAntigravityLogin,
  checkAntigravityUpdate,
  completeAntigravityLogin,
  discoverAntigravity,
  getAntigravityStatus,
  logoutAntigravity,
  startAntigravityLogin,
  updateAntigravityCli,
} from '../services/antigravityAcp.js'

const providerService = new ProviderService()

const CcSwitchImportSchema = z.object({
  sourceIds: z.array(z.string().min(1)).min(1),
})

const FetchProviderModelsSchema = z.object({
  baseUrl: z.string().min(1),
  apiKey: z.string(),
  apiFormat: ApiFormatSchema.optional(),
  isFullUrl: z.boolean().optional(),
  proxy: ProviderProxyConfigSchema.optional(),
  // `modelsUrl` is deliberately NOT accepted over HTTP. The service still
  // supports the override for internal callers, but exposing a free-form
  // endpoint on an authenticated route only widens the request surface — no
  // client sends it.
}).superRefine((data, ctx) => {
  if (
    data.apiKey.length === 0 &&
    data.apiFormat !== 'google_vertex' &&
    data.apiFormat !== 'bedrock_converse'
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['apiKey'],
      message: 'API key is required',
    })
  }
})

const OfficialProviderModelsUpdateSchema = z.object({
  models: ModelMappingSchema.extend({
    main: z.string().trim().min(1),
  }),
  // Omitted keeps the saved overrides; `{}` clears them.
  modelContextWindows: ModelContextWindowsSchema.optional(),
})

const AntigravityLoginCompleteSchema = z.object({
  flowId: z.string().trim().min(1),
  code: z.string().trim().min(1),
})

function mapAntigravityApiError(error: unknown): never {
  if (error instanceof AntigravityError) {
    switch (error.code) {
      case 'ANTIGRAVITY_LOGIN_INVALID_CODE':
      case 'ANTIGRAVITY_NOT_INSTALLED':
      case 'ANTIGRAVITY_UNSUPPORTED':
        throw new ApiError(400, error.message, error.code)
      case 'ANTIGRAVITY_LOGIN_FLOW_EXPIRED':
        throw new ApiError(409, error.message, error.code)
      default:
        throw new ApiError(502, error.message, error.code)
    }
  }
  throw error
}

export async function handleProvidersApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const id = segments[2]
    const action = segments[3]

    // POST /api/providers/test
    if (id === 'test' && req.method === 'POST') {
      return await handleTestUnsaved(req)
    }

    // POST /api/providers/models
    if (id === 'models' && req.method === 'POST') {
      return await handleFetchModels(req)
    }

    // POST /api/providers/import — batch push from a desktop client (deduped)
    if (id === 'import' && !action && req.method === 'POST') {
      return await handleBatchProviderImport(req)
    }

    // /api/providers/cc-switch/* — registered before the generic :id handlers
    if (id === 'cc-switch') {
      if (action === 'scan') {
        if (req.method !== 'GET') throw methodNotAllowed(req.method)
        return await handleCcSwitchScan()
      }
      if (action === 'import') {
        if (req.method !== 'POST') throw methodNotAllowed(req.method)
        return await handleCcSwitchImport(req)
      }
      throw ApiError.notFound(`Unknown cc-switch route: ${action ?? ''}`)
    }

    // /api/providers/magpie — gateway status & launcher.
    // Magpie's cc-haha agent wiring may save a provider with id "magpie", so
    // only intercept GET /api/providers/magpie and /api/providers/magpie/open;
    // let PUT/DELETE and provider actions (activate, models, test) fall through
    // to the generic :id handlers below.
    if (id === 'magpie') {
      if (!action && req.method === 'GET') {
        return Response.json(await providerService.getMagpieState({ force: url.searchParams.get('refresh') === '1' }))
      }
      if (action === 'open') {
        if (req.method !== 'POST') throw methodNotAllowed(req.method)
        return Response.json(await openMagpieApp())
      }
      if (action && action !== 'activate' && action !== 'models' && action !== 'test') {
        throw ApiError.notFound(`Unknown Magpie route: ${action}`)
      }
    }

    if (id === ANTIGRAVITY_PROVIDER_ID) {
      const subAction = segments[4]
      if (action === 'discover' && segments.length === 4) {
        if (req.method !== 'POST') throw methodNotAllowed(req.method)
        const force = url.searchParams.get('force') === '1'
        return Response.json({ antigravity: await discoverAntigravity(force ? { force: true } : undefined) })
      }
      if (action === 'update-check' && segments.length === 4) {
        if (req.method !== 'GET') throw methodNotAllowed(req.method)
        const force = url.searchParams.get('force') === '1'
        return Response.json({ updateCheck: await checkAntigravityUpdate({ force }) })
      }
      if (action === 'update' && segments.length === 4) {
        if (req.method !== 'POST') throw methodNotAllowed(req.method)
        try {
          return Response.json(await updateAntigravityCli())
        } catch (error) {
          mapAntigravityApiError(error)
        }
      }
      if (action === 'login' && segments.length === 5) {
        if (req.method !== 'POST') throw methodNotAllowed(req.method)
        if (subAction === 'start') {
          try {
            return Response.json(await startAntigravityLogin())
          } catch (error) {
            mapAntigravityApiError(error)
          }
        }
        if (subAction === 'complete') {
          const parsed = AntigravityLoginCompleteSchema.safeParse(await parseJsonBody(req))
          if (!parsed.success) {
            throw ApiError.badRequest(parsed.error.issues.map((issue) => issue.message).join('; '))
          }
          try {
            return Response.json(await completeAntigravityLogin(parsed.data.flowId, parsed.data.code))
          } catch (error) {
            mapAntigravityApiError(error)
          }
        }
        if (subAction === 'cancel') {
          let flowId: string | undefined
          try {
            const body = await req.json()
            if (body && typeof body === 'object' && typeof (body as Record<string, unknown>).flowId === 'string') {
              flowId = (body as Record<string, unknown>).flowId as string
            }
          } catch { /* empty body cancels any active flow */ }
          return Response.json(cancelAntigravityLogin(flowId))
        }
      }
      if (action === 'logout' && segments.length === 4) {
        if (req.method !== 'POST') throw methodNotAllowed(req.method)
        try {
          return Response.json({ antigravity: await logoutAntigravity() })
        } catch (error) {
          mapAntigravityApiError(error)
        }
      }
      throw ApiError.notFound('Unknown Antigravity route')
    }

    // GET /api/providers/presets
    // Carries retired presets too (flagged `deprecated`), so a consumer resolving a saved
    // provider's presetId still finds it. Filter on `deprecated` to build add-provider choices.
    if (id === 'presets' && req.method === 'GET') {
      return Response.json({ presets: PROVIDER_PRESETS })
    }

    // GET /api/providers/auth-status[?providerId=<id>]
    if (id === 'auth-status' && req.method === 'GET') {
      const providerId = readAuthStatusProviderId(url)
      if (providerId === ANTIGRAVITY_PROVIDER_ID) {
        const { status } = getAntigravityStatus()
        return Response.json({
          hasAuth: status === 'ready',
          source: 'none',
          activeProvider: 'Antigravity',
          antigravityStatus: status,
          localAgentStatus: status,
        })
      }
      const status = await providerService.checkAuthStatus(providerId)
      return Response.json(status)
    }

    // /api/providers/settings
    if (id === 'settings') {
      if (req.method === 'GET') {
        return Response.json(await providerService.getManagedSettings())
      }
      if (req.method === 'PUT') {
        const body = await parseJsonBody(req)
        const expectedActiveProviderId = url.searchParams.get('expectedActiveProviderId')
        if (expectedActiveProviderId !== null && !expectedActiveProviderId.trim()) {
          throw ApiError.badRequest('expectedActiveProviderId must not be empty')
        }
        await providerService.updateManagedSettings(body, expectedActiveProviderId ?? undefined)
        return Response.json({ ok: true })
      }
      throw methodNotAllowed(req.method)
    }

    // POST /api/providers/official
    if (id === 'official' && req.method === 'POST') {
      await providerService.activateOfficial()
      return Response.json({ ok: true })
    }

    // PUT /api/providers/reorder
    if (id === 'reorder') {
      if (req.method !== 'PUT') throw methodNotAllowed(req.method)
      return await handleReorder(req)
    }

    // /api/providers (no ID)
    if (!id) {
      if (req.method === 'GET') {
        const { providers, activeId, providerOrder } = await providerService.listProviders()
        // The built-in DeepSeek account is not a saved provider, but the model
        // picker shows its alias rows like one, from the mapping the user saved.
        const deepSeekAccountModels =
          await providerService.getOfficialProviderModels(DEEPSEEK_ACCOUNT_PROVIDER_ID)
        return Response.json({
          providers,
          activeId,
          providerOrder,
          deepSeekAccountModels,
          antigravity: getAntigravityStatus(),
        })
      }
      if (req.method === 'POST') {
        return await handleCreate(req)
      }
      throw methodNotAllowed(req.method)
    }

    // /api/providers/:id/activate
    if (action === 'activate') {
      if (req.method !== 'POST') throw methodNotAllowed(req.method)
      await providerService.activateProvider(id)
      return Response.json({ ok: true })
    }

    // /api/providers/:id/models — built-in OAuth provider model aliases
    if (action === 'models') {
      if (req.method === 'GET') {
        const models = await providerService.getOfficialProviderModels(id)
        const modelContextWindows = await providerService.getOfficialProviderContextWindows(id)
        return Response.json({ models, modelContextWindows })
      }
      if (req.method === 'PUT') {
        const parsed = OfficialProviderModelsUpdateSchema.safeParse(await parseJsonBody(req))
        if (!parsed.success) {
          throw ApiError.badRequest(parsed.error.issues.map((issue) => issue.message).join('; '))
        }
        const models = await providerService.updateOfficialProviderModels(
          id,
          parsed.data.models,
          { modelContextWindows: parsed.data.modelContextWindows },
        )
        const modelContextWindows = await providerService.getOfficialProviderContextWindows(id)
        return Response.json({ models, modelContextWindows })
      }
      throw methodNotAllowed(req.method)
    }

    // /api/providers/:id/test
    if (action === 'test') {
      if (req.method !== 'POST') throw methodNotAllowed(req.method)
      let body: unknown
      try {
        body = await req.json()
      } catch { /* no body is fine — uses saved values */ }
      let overrides: { modelId?: string } | undefined
      if (body && typeof body === 'object') {
        const candidate = body as Record<string, unknown>
        for (const field of ['baseUrl', 'apiFormat', 'authStrategy']) {
          if (Object.prototype.hasOwnProperty.call(candidate, field)) {
            throw ApiError.badRequest(
              `${field} cannot be overridden when testing with a saved provider key`,
            )
          }
        }
        if (candidate.modelId !== undefined && typeof candidate.modelId !== 'string') {
          throw ApiError.badRequest('modelId must be a string')
        }
        overrides = candidate.modelId === undefined
          ? undefined
          : { modelId: candidate.modelId as string }
      }
      const result = await providerService.testProvider(id, overrides)
      if (!result.connectivity.success || result.proxy?.success === false) {
        void diagnosticsService.recordEvent({
          type: 'provider_test_failed',
          severity: 'warn',
          summary: result.connectivity.error || result.proxy?.error || 'Provider test failed',
          details: {
            providerId: id,
            httpStatus: result.connectivity.httpStatus ?? result.proxy?.httpStatus,
            modelId: overrides?.modelId,
            connectivity: result.connectivity,
            proxy: result.proxy,
          },
        })
      }
      return Response.json({ result })
    }

    // /api/providers/:id
    if (req.method === 'GET') {
      const provider = await providerService.getProvider(id)
      return Response.json({ provider })
    }
    if (req.method === 'PUT') {
      return await handleUpdate(req, id)
    }
    if (req.method === 'DELETE') {
      await providerService.deleteProvider(id)
      return Response.json({ ok: true })
    }

    throw methodNotAllowed(req.method)
  } catch (error) {
    return errorResponse(error)
  }
}

async function handleCreate(req: Request): Promise<Response> {
  const body = await parseJsonBody(req)
  try {
    const input = CreateProviderSchema.parse(body)
    const provider = await providerService.addProvider(input)
    return Response.json({ provider }, { status: 201 })
  } catch (err) {
    if (err instanceof z.ZodError) throw ApiError.badRequest(err.issues.map((i) => i.message).join('; '))
    throw err
  }
}

async function handleUpdate(req: Request, id: string): Promise<Response> {
  const body = await parseJsonBody(req)
  try {
    const input = UpdateProviderSchema.parse(body)
    const provider = await providerService.updateProvider(id, input)
    return Response.json({ provider })
  } catch (err) {
    if (err instanceof z.ZodError) throw ApiError.badRequest(err.issues.map((i) => i.message).join('; '))
    throw err
  }
}

async function handleCcSwitchScan(): Promise<Response> {
  const { providers } = await providerService.listProviders()
  const scan = await readCcSwitchProviders({ existingProviders: providers })
  // Full API keys stay server-side; the client only ever sees masked previews.
  return Response.json(toCcSwitchScanResult(scan))
}

async function handleCcSwitchImport(req: Request): Promise<Response> {
  const body = await parseJsonBody(req)
  try {
    const input = CcSwitchImportSchema.parse(body)
    const { providers } = await providerService.listProviders()
    const scan = await readCcSwitchProviders({ existingProviders: providers })
    const { inputs, skipped } = resolveCcSwitchImports(scan, input.sourceIds)
    const imported = await providerService.importProviders(inputs)
    return Response.json({ imported, skipped })
  } catch (err) {
    if (err instanceof z.ZodError) throw ApiError.badRequest(err.issues.map((i) => i.message).join('; '))
    throw err
  }
}

const BatchProviderImportEnvelopeSchema = z.object({
  providers: z.array(z.unknown()).min(1).max(100),
  activateFirst: z.boolean().optional(),
  stripLocalProxy: z.boolean().optional(),
})

function isLocalOrPrivateProxyUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl?.trim()) return false
  try {
    const host = new URL(rawUrl.trim()).hostname.replace(/^\[/, '').replace(/\]$/, '').toLowerCase()
    if (
      host === 'localhost' ||
      host === '::1' ||
      host === '127.0.0.1' ||
      host.startsWith('127.') ||
      host.endsWith('.local') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('fe80:')
    ) {
      return true
    }
    const parts = host.split('.')
    if (parts.length === 4) {
      const first = Number(parts[0])
      const second = Number(parts[1])
      if (first === 172 && second >= 16 && second <= 31) return true
    }
    return false
  } catch {
    return false
  }
}

function normalizeProviderUrlKey(url: string): string {
  return url.trim().replace(/\/+$/, '').toLowerCase()
}

async function handleBatchProviderImport(req: Request): Promise<Response> {
  const body = await parseJsonBody(req)
  try {
    const parsed = BatchProviderImportEnvelopeSchema.parse(body)
    const { providers: existing, activeId } = await providerService.listProviders()

    const existingUrlNames = new Set(
      existing.map((p) => `${normalizeProviderUrlKey(p.baseUrl)}::${p.name.trim().toLowerCase()}`),
    )
    const existingUrlKeys = new Set(
      existing
        .filter((p) => p.apiKey.trim().length > 0)
        .map((p) => `${normalizeProviderUrlKey(p.baseUrl)}::${p.apiKey.trim()}`),
    )

    const toImport: Array<z.infer<typeof CreateProviderSchema>> = []
    const skipped: Array<{ name: string; reason: string }> = []
    const failed: Array<{ name: string; reason: string }> = []

    for (let idx = 0; idx < parsed.providers.length; idx += 1) {
      const rawCandidate = parsed.providers[idx]
      const fallbackName =
        rawCandidate && typeof rawCandidate === 'object' && typeof (rawCandidate as Record<string, unknown>).name === 'string'
          ? String((rawCandidate as Record<string, unknown>).name).trim() || `provider#${idx + 1}`
          : `provider#${idx + 1}`

      const validated = CreateProviderSchema.safeParse(rawCandidate)
      if (!validated.success) {
        failed.push({
          name: fallbackName,
          reason: validated.error.issues.map((i) => `${i.path.join('.') || 'provider'}: ${i.message}`).join('; '),
        })
        continue
      }

      const candidate = validated.data
      const normalizedUrl = normalizeProviderUrlKey(candidate.baseUrl)
      const urlNameKey = `${normalizedUrl}::${candidate.name.trim().toLowerCase()}`
      const urlApiKey = candidate.apiKey.trim() ? `${normalizedUrl}::${candidate.apiKey.trim()}` : null

      if (existingUrlNames.has(urlNameKey) || (urlApiKey && existingUrlKeys.has(urlApiKey))) {
        skipped.push({ name: candidate.name, reason: 'duplicate' })
        continue
      }

      const sanitized =
        parsed.stripLocalProxy !== false &&
        candidate.proxy?.mode === 'manual' &&
        isLocalOrPrivateProxyUrl(candidate.proxy.url)
          ? { ...candidate, proxy: { mode: 'follow_global' as const } }
          : candidate

      existingUrlNames.add(urlNameKey)
      if (urlApiKey) existingUrlKeys.add(urlApiKey)
      toImport.push(sanitized)
    }

    const imported = toImport.length > 0 ? await providerService.importProviders(toImport) : []
    let activatedProviderId: string | null = activeId
    if (parsed.activateFirst && !activeId && imported[0]) {
      await providerService.activateProvider(imported[0].id)
      activatedProviderId = imported[0].id
    }

    return Response.json({
      imported,
      skipped,
      failed,
      activeProviderId: activatedProviderId,
    }, { status: imported.length > 0 ? 201 : 200 })
  } catch (err) {
    if (err instanceof z.ZodError) throw ApiError.badRequest(err.issues.map((i) => i.message).join('; '))
    throw err
  }
}

async function handleFetchModels(req: Request): Promise<Response> {
  const body = await parseJsonBody(req)
  try {
    const input = FetchProviderModelsSchema.parse(body)
    // Upstream failures are reported as 200 + { ok: false }, like testProvider.
    return Response.json(await fetchProviderModels(input))
  } catch (err) {
    if (err instanceof z.ZodError) throw ApiError.badRequest(err.issues.map((i) => i.message).join('; '))
    throw err
  }
}

async function handleReorder(req: Request): Promise<Response> {
  const body = await parseJsonBody(req)
  try {
    const input = ReorderProvidersSchema.parse(body)
    const { providers, providerOrder } = await providerService.reorderProviders(input.orderedIds)
    return Response.json({ providers, providerOrder })
  } catch (err) {
    if (err instanceof z.ZodError) throw ApiError.badRequest(err.issues.map((i) => i.message).join('; '))
    throw err
  }
}

async function handleTestUnsaved(req: Request): Promise<Response> {
  const body = await parseJsonBody(req)
  try {
    const input = TestProviderSchema.parse(body)
    const result = await providerService.testProviderConfig(input)
    if (!result.connectivity.success || result.proxy?.success === false) {
      void diagnosticsService.recordEvent({
        type: 'provider_test_failed',
        severity: 'warn',
        summary: result.connectivity.error || result.proxy?.error || 'Provider test failed',
        details: {
          providerId: null,
          baseUrl: input.baseUrl,
          apiFormat: input.apiFormat,
          modelId: input.modelId,
          connectivity: result.connectivity,
          proxy: result.proxy,
        },
      })
    }
    return Response.json({ result })
  } catch (err) {
    if (!(err instanceof z.ZodError)) {
      void diagnosticsService.recordEvent({
        type: 'provider_test_failed',
        severity: 'warn',
        summary: err instanceof Error ? err.message : String(err),
        details: { providerId: null, error: err },
      })
    }
    if (err instanceof z.ZodError) throw ApiError.badRequest(err.issues.map((i) => i.message).join('; '))
    throw err
  }
}

/**
 * `providerId` scopes the auth check to one provider: a saved provider id or a
 * built-in id (`claude-official`, `openai-official`, ...). Absent or blank keeps
 * the global-default check. The value is only compared with known ids; it is
 * never used as a path, logged, or echoed back.
 */
function readAuthStatusProviderId(url: URL): string | undefined {
  const providerId = url.searchParams.get('providerId')?.trim()
  return providerId ? providerId : undefined
}

async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  try {
    return (await req.json()) as Record<string, unknown>
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
}

function methodNotAllowed(method: string): ApiError {
  return new ApiError(405, `Method ${method} not allowed`, 'METHOD_NOT_ALLOWED')
}
