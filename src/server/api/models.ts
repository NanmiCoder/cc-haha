/**
 * Models REST API
 *
 * GET  /api/models          — 获取可用模型列表
 * GET  /api/models/catalog?provider=<id> — 内置 OAuth 供应商账号可选的模型目录
 * GET  /api/models/current  — 获取当前选中的模型
 * PUT  /api/models/current  — 切换模型
 * GET  /api/effort          — 获取 Effort 等级
 * PUT  /api/effort          — 设置 Effort 等级
 */

import { SettingsService } from '../services/settingsService.js'
import { ProviderService } from '../services/providerService.js'
import type { SavedProvider } from '../types/provider.js'
import { attributionHeaderEnvForModel } from '../services/attributionHeaderPolicy.js'
import { ApiError, errorResponse } from '../middleware/errorHandler.js'
import { hasOpenAIAuthLogin } from '../../utils/auth.js'
import { getOpenAICodexModelCatalog } from '../../services/openaiAuth/modelCatalog.js'
import { getDesktopOpenAICodexModelCatalog, resolveDesktopOpenAICodexModelCatalog } from '../services/openaiModelCatalog.js'
import {
  OPENAI_DEFAULT_MAIN_MODEL,
  type OpenAIModelCatalogEntry,
} from '../../services/openaiAuth/models.js'
import {
  OPENAI_OFFICIAL_PROVIDER_ID,
  OPENAI_OFFICIAL_PROVIDER_NAME,
  isOpenAIOfficialProviderId,
} from '../services/openaiOfficialProvider.js'
import { getDesktopGrokModelCatalog, resolveDesktopGrokModelCatalog } from '../services/grokModelCatalog.js'
import {
  GROK_DEFAULT_MAIN_MODEL,
  type GrokModelCatalogEntry,
} from '../../services/grokAuth/models.js'
import {
  GROK_OFFICIAL_PROVIDER_ID,
  GROK_OFFICIAL_PROVIDER_NAME,
  isGrokOfficialProviderId,
} from '../services/grokOfficialProvider.js'
import {
  DEEPSEEK_ACCOUNT_PROVIDER,
  isDeepSeekAccountProviderId,
  listDeepSeekAccountModels,
  resolveDeepSeekAccountModels,
} from '../services/deepseekAccountProvider.js'
import type { DeepSeekAccountModel } from '../../services/deepseekAuth/modelCatalog.js'
import {
  CLAUDE_OFFICIAL_PROVIDER_ID,
  isBuiltInProviderId,
} from '../types/provider.js'
import { resolveClaudeOfficialRuntimeModel } from '../services/claudeOfficialRuntime.js'
import {
  CLAUDE_MODEL_CATALOG as DEFAULT_MODELS,
  getDesktopClaudeModelCatalog,
  resolveDesktopClaudeModelCatalog,
} from '../services/claudeModelCatalog.js'
import {
  getPresetDefaultEnv,
  getPresetReasoningProviderKind,
  resolveManagedSettingsModelForActiveProvider,
} from '../services/providerRuntimeEnv.js'
import {
  getModelReasoningCapabilityOverride,
  isSchemaEffortLevel,
  MODEL_REASONING_EFFORTS,
  resolveConfiguredEffortSetting,
  resolveModelReasoningProfile,
  type ModelReasoningApiFormat,
  type ModelReasoningProviderKind,
} from '../../shared/modelReasoning.js'

// ─── Fallback models (used when no provider is configured) ────────────────────


const EFFORT_LEVELS = MODEL_REASONING_EFFORTS

// Standalone sessions (no provider, no Claude OAuth) start the CLI without an explicit model, so the
// CLI's own default runs. Keep this in step with what the `opus` alias resolves to there
// (getDefaultOpusModel) so the UI names the model that actually runs.
const DEFAULT_MODEL = 'claude-opus-5-5'
const DEFAULT_EFFORT = 'low'

const settingsService = new SettingsService()
const providerService = new ProviderService()

type ApiModelInfo = {
  id: string
  name: string
  description: string
  context: string
  /** Highest window a user may set for this model, when the catalog states one. */
  maxContext?: string
  defaultReasoningEffort?: string
  supportedReasoningEfforts?: string[]
}

function addUniqueModel(
  models: ApiModelInfo[],
  model: ApiModelInfo | null,
): void {
  if (!model || !model.id.trim()) {
    return
  }

  if (models.some(existing => existing.id === model.id)) {
    return
  }

  models.push(model)
}

function buildProviderModelList(
  models: {
    main: string
    haiku: string
    sonnet: string
    opus: string
    fable?: string
  },
  apiFormat?: ModelReasoningApiFormat,
  presetDefaultEnv: Record<string, string> = {},
  providerKind?: ModelReasoningProviderKind,
): ApiModelInfo[] {
  const modelList: ApiModelInfo[] = []

  const buildModel = (id: string, description: string): ApiModelInfo => {
    const reasoningProfile = apiFormat
      ? resolveModelReasoningProfile(
          id,
          apiFormat,
          getModelReasoningCapabilityOverride(id, models, presetDefaultEnv),
          providerKind,
        )
      : undefined
    return {
      id,
      name: id,
      description,
      context: '',
      ...(apiFormat
        ? {
            supportedReasoningEfforts: [...(reasoningProfile?.supportedReasoningEfforts ?? [])],
          }
        : {}),
      ...(reasoningProfile?.defaultReasoningEffort
        ? { defaultReasoningEffort: reasoningProfile.defaultReasoningEffort }
        : {}),
    }
  }

  addUniqueModel(modelList, buildModel(models.main, 'Main model'))
  addUniqueModel(modelList, models.haiku
    ? buildModel(models.haiku, 'Haiku model')
    : null)
  addUniqueModel(modelList, models.sonnet
    ? buildModel(models.sonnet, 'Sonnet model')
    : null)
  addUniqueModel(modelList, models.opus
    ? buildModel(models.opus, 'Opus model')
    : null)
  addUniqueModel(modelList, models.fable
    ? buildModel(models.fable, 'Fable model')
    : null)

  return modelList
}

function buildOpenAIModelList(catalog: OpenAIModelCatalogEntry[]): ApiModelInfo[] {
  return catalog.map(model => ({
    id: model.value,
    name: model.label,
    description: model.description,
    context: model.contextWindow ? String(model.contextWindow) : '',
    ...(model.maxContextWindow ? { maxContext: String(model.maxContextWindow) } : {}),
    defaultReasoningEffort: model.defaultReasoningEffort,
    supportedReasoningEfforts: model.supportedReasoningEfforts,
  }))
}

type CatalogRefreshOptions = { forceRefresh?: boolean; waitForInitial?: boolean; throwOnError?: boolean }

async function getOpenAIModelList(options?: CatalogRefreshOptions): Promise<ApiModelInfo[]> {
  return buildOpenAIModelList(await getDesktopOpenAICodexModelCatalog(options))
}

async function resolveOpenAIModelCatalog(options?: CatalogRefreshOptions): Promise<{
  models: ApiModelInfo[]
  isFallback: boolean
}> {
  const { models, isFallback } = await resolveDesktopOpenAICodexModelCatalog(options)
  return { models: buildOpenAIModelList(models), isFallback }
}

function buildGrokModelList(catalog: GrokModelCatalogEntry[]): ApiModelInfo[] {
  return catalog.map((model) => ({
    id: model.value,
    name: model.label,
    description: model.description,
    context: model.contextWindow ? String(model.contextWindow) : '',
    ...(model.maxContextWindow ? { maxContext: String(model.maxContextWindow) } : {}),
    ...(model.reasoningEffort && { defaultReasoningEffort: model.reasoningEffort }),
    ...(model.supportsReasoningEffort === false
      ? { supportedReasoningEfforts: [] }
      : model.reasoningEfforts
        ? { supportedReasoningEfforts: model.reasoningEfforts }
        : {}),
  }))
}

async function getGrokModelList(options?: CatalogRefreshOptions): Promise<ApiModelInfo[]> {
  return buildGrokModelList(await getDesktopGrokModelCatalog(options))
}

async function resolveGrokModelCatalog(options?: CatalogRefreshOptions): Promise<{
  models: ApiModelInfo[]
  isFallback: boolean
}> {
  const { models, isFallback } = await resolveDesktopGrokModelCatalog(options)
  return { models: buildGrokModelList(models), isFallback }
}

// Effort levels come from the same reasoning profile the CLI runs with, so
// a catalog row offers exactly the levels a slot row for that model would.
function buildDeepSeekAccountModelList(catalog: readonly DeepSeekAccountModel[]): ApiModelInfo[] {
  const providerKind = getPresetReasoningProviderKind(DEEPSEEK_ACCOUNT_PROVIDER.presetId)
  return catalog.map((model) => {
    const reasoningProfile = resolveModelReasoningProfile(model.id, 'anthropic', undefined, providerKind)
    return {
      id: model.id,
      name: model.name,
      description: '',
      context: model.contextWindow ? String(model.contextWindow) : '',
      supportedReasoningEfforts: [...(reasoningProfile?.supportedReasoningEfforts ?? [])],
      ...(reasoningProfile?.defaultReasoningEffort
        ? { defaultReasoningEffort: reasoningProfile.defaultReasoningEffort }
        : {}),
    }
  })
}

function getConfiguredAnthropicModels(settingsEnv: Record<string, unknown>): ApiModelInfo[] {
  const resolveModel = (key: string): string => {
    const runtimeValue = process.env[key]?.trim()
    if (runtimeValue) return runtimeValue
    const settingsValue = settingsEnv[key]
    return typeof settingsValue === 'string' ? settingsValue.trim() : ''
  }

  return buildProviderModelList({
    main: resolveModel('ANTHROPIC_MODEL'),
    haiku: resolveModel('ANTHROPIC_DEFAULT_HAIKU_MODEL'),
    sonnet: resolveModel('ANTHROPIC_DEFAULT_SONNET_MODEL'),
    opus: resolveModel('ANTHROPIC_DEFAULT_OPUS_MODEL'),
    fable: resolveModel('ANTHROPIC_DEFAULT_FABLE_MODEL'),
  })
}

async function getOpenAIAuthModels(): Promise<ApiModelInfo[]> {
  if (!hasOpenAIAuthLogin()) {
    return []
  }

  return buildOpenAIModelList(await getOpenAICodexModelCatalog())
}

async function getStandaloneModelList(): Promise<ApiModelInfo[]> {
  const settings = await settingsService.getUserSettings()
  const settingsEnv = settings.env && typeof settings.env === 'object' && !Array.isArray(settings.env)
    ? settings.env as Record<string, unknown>
    : {}
  const models = [...getConfiguredAnthropicModels(settingsEnv)]

  if (models.length === 0) {
    models.push(...DEFAULT_MODELS)
  }

  for (const model of await getOpenAIAuthModels()) {
    addUniqueModel(models, model)
  }

  return models
}

function normalizeEffortLevel(value: unknown): (typeof EFFORT_LEVELS)[number] {
  return typeof value === 'string' && EFFORT_LEVELS.includes(value as (typeof EFFORT_LEVELS)[number])
    ? value as (typeof EFFORT_LEVELS)[number]
    : DEFAULT_EFFORT
}

// ─── Router ───────────────────────────────────────────────────────────────────

export async function handleModelsApi(
  req: Request,
  url: URL,
  segments: string[],
): Promise<Response> {
  try {
    const resource = segments[1] // 'models' | 'effort'
    const sub = segments[2] // 'current' | undefined

    // ── /api/effort ───────────────────────────────────────────────────
    if (resource === 'effort') {
      return await handleEffort(req)
    }

    // ── /api/models/* ─────────────────────────────────────────────────
    switch (sub) {
      case undefined:
        // GET /api/models — 优先从激活的 Provider 读取模型列表
        if (req.method !== 'GET') throw methodNotAllowed(req.method)
        return await handleModelsList()

      case 'current':
        return await handleCurrentModel(req)

      case 'catalog':
        if (req.method !== 'GET') throw methodNotAllowed(req.method)
        return await handleModelCatalog(url)

      default:
        throw ApiError.notFound(`Unknown models endpoint: ${sub}`)
    }
  } catch (error) {
    return errorResponse(error)
  }
}

// The DeepSeek account provider is built in (not in the saved list) but is a
// plain Anthropic-compatible model mapping, so it takes the saved-provider path
// instead of the catalog logic the Grok and OpenAI providers need.
async function resolveActiveProvider(
  providers: SavedProvider[],
  activeId: string | null,
): Promise<SavedProvider | null> {
  if (!activeId) return null
  const saved = providers.find((provider) => provider.id === activeId)
  if (saved) return saved
  if (isDeepSeekAccountProviderId(activeId)) {
    return providerService.getProvider(activeId)
  }
  return null
}

function baseModelId(id: string): string {
  return id.trim().replace(/\[1m\]$/i, '')
}

/**
 * The account's alias mapping, named the way the account names its models,
 * followed by the account models no alias points at (`deepseek-v4-pro[1m]`
 * and `deepseek-v4-pro` are one model).
 */
function withDeepSeekAccountCatalog(
  mapped: ApiModelInfo[],
  catalog: ApiModelInfo[],
): ApiModelInfo[] {
  const byBaseId = new Map(catalog.map((model) => [baseModelId(model.id), model]))
  const models = mapped.map((model) => {
    const listed = byBaseId.get(baseModelId(model.id))
    return listed ? { ...model, name: listed.name, context: listed.context } : model
  })
  const mappedBaseIds = new Set(models.map((model) => baseModelId(model.id)))
  for (const model of catalog) {
    if (!mappedBaseIds.has(baseModelId(model.id))) models.push(model)
  }
  return models
}

async function buildActiveProviderModelList(provider: SavedProvider): Promise<ApiModelInfo[]> {
  const mapped = buildProviderModelList(
    provider.models,
    provider.apiFormat,
    getPresetDefaultEnv(provider.presetId),
    getPresetReasoningProviderKind(provider.presetId),
  )
  if (!isDeepSeekAccountProviderId(provider.id)) return mapped
  return withDeepSeekAccountCatalog(
    mapped,
    buildDeepSeekAccountModelList(await listDeepSeekAccountModels()),
  )
}

// ─── Handlers ─────────────────────────────────────────────────────────────────

async function handleModelsList(): Promise<Response> {
  const { providers, activeId } = await providerService.listProviders()
  if (isOpenAIOfficialProviderId(activeId)) {
    return Response.json({
      models: await getOpenAIModelList(),
      provider: {
        id: OPENAI_OFFICIAL_PROVIDER_ID,
        name: OPENAI_OFFICIAL_PROVIDER_NAME,
      },
    })
  }
  if (isGrokOfficialProviderId(activeId)) {
    return Response.json({
      models: await getGrokModelList(),
      provider: {
        id: GROK_OFFICIAL_PROVIDER_ID,
        name: GROK_OFFICIAL_PROVIDER_NAME,
      },
    })
  }

  const activeProvider = await resolveActiveProvider(providers, activeId)
  if (activeProvider) {
    const modelList = await buildActiveProviderModelList(activeProvider)
    return Response.json({
      models: modelList,
      provider: { id: activeProvider.id, name: activeProvider.name },
    })
  }
  if (await resolveClaudeOfficialRuntimeModel()) {
    return Response.json({ models: await getDesktopClaudeModelCatalog(), provider: null })
  }
  return Response.json({ models: await getStandaloneModelList(), provider: null, runtimeSource: 'standalone' })
}

// The models one built-in OAuth provider's account can use, whichever provider
// is active: the settings card of an inactive provider must not list the
// active provider's models. Unlike `/api/models` (which gates startup first
// paint), this endpoint is requested lazily by settings and the model picker,
// so a cold cache waits for the initial upstream listing instead of handing
// back the bundled fallback.
async function handleModelCatalog(url: URL): Promise<Response> {
  const providerId = url.searchParams.get('provider')
  if (!providerId || !isBuiltInProviderId(providerId)) {
    throw ApiError.notFound(`Official provider not found: ${providerId ?? ''}`)
  }
  const forceRefresh = url.searchParams.get('refresh') === 'true'
  const options: CatalogRefreshOptions = {
    forceRefresh,
    waitForInitial: !forceRefresh,
    throwOnError: forceRefresh,
  }
  try {
    const { models, isFallback } = isOpenAIOfficialProviderId(providerId)
      ? await resolveOpenAIModelCatalog(options)
      : isGrokOfficialProviderId(providerId)
        ? await resolveGrokModelCatalog(options)
        : isDeepSeekAccountProviderId(providerId)
          ? await resolveDeepSeekAccountModels({ ...options, forceRefresh: true }).then((result) => ({
            models: buildDeepSeekAccountModelList(result.models),
            isFallback: result.isFallback,
          }))
          : providerId === CLAUDE_OFFICIAL_PROVIDER_ID
            ? await resolveDesktopClaudeModelCatalog(options)
            : { models: [], isFallback: false }
    return Response.json(isFallback ? { models, fallback: true } : { models })
  } catch {
    // Keep raw upstream errors and credentials out of API responses and logs.
    throw new ApiError(502, 'Could not refresh the account model list. Retry or sign in again.', 'MODEL_CATALOG_REFRESH_FAILED')
  }
}

async function handleCurrentModel(req: Request): Promise<Response> {
  if (req.method === 'GET') {
    // Build the full model list: prefer active provider's models, fall back to defaults
    const { providers, activeId } = await providerService.listProviders()
    const isOpenAIProviderActive = isOpenAIOfficialProviderId(activeId)
    const isGrokProviderActive = isGrokOfficialProviderId(activeId)
    const activeProvider = await resolveActiveProvider(providers, activeId)
    const isProviderScoped = Boolean(activeProvider || isOpenAIProviderActive || isGrokProviderActive)
    const settings = isProviderScoped
      ? await providerService.getManagedSettings()
      : await settingsService.getUserSettings()
    const managedModel = isProviderScoped && activeId
      ? resolveManagedSettingsModelForActiveProvider(settings, activeId, activeProvider)
      : undefined
    const explicitModel = isProviderScoped
      ? (managedModel?.model ?? '')
      : ((settings.model as string) || '')
    const contextTier = isProviderScoped
      ? managedModel?.modelContext
      : ((settings.modelContext as string) || undefined)
    const env = (settings.env as Record<string, string>) || {}
    const runtimeEnvModel = process.env.ANTHROPIC_MODEL?.trim() || ''
    const settingsEnvModel = isProviderScoped
      ? (managedModel?.envModel ?? '')
      : (typeof env.ANTHROPIC_MODEL === 'string' ? env.ANTHROPIC_MODEL.trim() : '')
    const claudeOfficialModel = activeId === null
      ? await resolveClaudeOfficialRuntimeModel(
          explicitModel || runtimeEnvModel || settingsEnvModel,
        )
      : null

    let currentModelId: string
    let currentModelName: string

    if (isOpenAIProviderActive) {
      currentModelId = explicitModel || settingsEnvModel || OPENAI_DEFAULT_MAIN_MODEL
      currentModelName = currentModelId
    } else if (isGrokProviderActive) {
      currentModelId = explicitModel || settingsEnvModel || GROK_DEFAULT_MAIN_MODEL
      currentModelName = currentModelId
    } else if (activeProvider) {
      // Provider is active — only use the provider-managed cc-haha settings
      // when owned by and in sync with the active provider.
      const providerEnvModel = settingsEnvModel
      if (providerEnvModel && !explicitModel) {
        currentModelId = providerEnvModel
        currentModelName = providerEnvModel
      } else {
        currentModelId = explicitModel || providerEnvModel || activeProvider.models.main
        currentModelName = currentModelId
      }
    } else if (claudeOfficialModel) {
      currentModelId = claudeOfficialModel
      currentModelName = claudeOfficialModel
    } else {
      // No provider — use settings model with context tier
      currentModelId = explicitModel || runtimeEnvModel || settingsEnvModel || DEFAULT_MODEL
      currentModelName = currentModelId
    }

    const lookupId = contextTier ? `${currentModelId}:${contextTier}` : currentModelId

    // Build available models for name lookup
    const availableModels = isOpenAIProviderActive
      ? await getOpenAIModelList()
      : isGrokProviderActive
        ? await getGrokModelList()
        : activeProvider
          ? await buildActiveProviderModelList(activeProvider)
          : claudeOfficialModel
            ? await getDesktopClaudeModelCatalog()
            : await getStandaloneModelList()

    // A saved account model may omit the default alias's 1M marker. Reuse its
    // catalog metadata without changing the user's selected model id.
    const accountModelEntry = isDeepSeekAccountProviderId(activeId)
      ? availableModels.find((model) => baseModelId(model.id) === baseModelId(currentModelId))
      : undefined
    const modelEntry = availableModels.find((m) => m.id === lookupId)
      || availableModels.find((m) => m.id === currentModelId)
      || (accountModelEntry && { ...accountModelEntry, id: currentModelId })
      || {
        id: currentModelId,
        name: currentModelName,
        description: 'Custom model',
        context: contextTier || 'unknown',
      }

    return Response.json({ model: { ...modelEntry, context: contextTier || modelEntry.context } })
  }

  if (req.method === 'PUT') {
    const body = await parseJsonBody(req)
    const modelId = body.modelId
    if (typeof modelId !== 'string' || !modelId) {
      throw ApiError.badRequest('Missing or invalid "modelId" in request body')
    }

    // Parse composite IDs like 'claude-opus-4-7-20250610:1m'.
    // Only split recognized context-tier suffixes so colon-tagged model IDs
    // (such as Ollama 'ollama/qwen3.6:27b' or OpenRouter ':free') stay intact.
    const contextMatch = /^(.+):(1m|200k)$/i.exec(modelId)
    const baseId = contextMatch ? contextMatch[1]! : modelId
    const contextTier = contextMatch ? contextMatch[2]!.toLowerCase() : undefined

    const updates: Record<string, unknown> = { model: baseId }
    if (contextTier) {
      updates.modelContext = contextTier
    } else {
      // Clear context tier when switching to a non-composite model
      updates.modelContext = undefined
    }
    const { activeId } = await providerService.listProviders()
    if (activeId) {
      let currentManagedSettings = await providerService.getManagedSettings()
      if (currentManagedSettings.providerEnvOwner !== activeId) {
        await providerService.ensureManagedSettingsOwner(activeId)
        currentManagedSettings = await providerService.getManagedSettings()
      }
      const currentEnv =
        (currentManagedSettings.env as Record<string, string> | undefined) ?? {}
      await providerService.updateManagedSettings({
        ...updates,
        env: {
          ...currentEnv,
          ...attributionHeaderEnvForModel(baseId),
        },
      })
    } else {
      await settingsService.updateUserSettings(updates)
    }
    return Response.json({ ok: true, model: modelId })
  }

  throw methodNotAllowed(req.method)
}

async function handleEffort(req: Request): Promise<Response> {
  if (req.method === 'GET') {
    const settings = await settingsService.getUserSettings()
    const level = normalizeEffortLevel(
      resolveConfiguredEffortSetting(settings, {
        allowAntMaxEffortLevel: process.env.USER_TYPE === 'ant',
      }),
    )
    return Response.json({ level, available: EFFORT_LEVELS })
  }

  if (req.method === 'PUT') {
    const body = await parseJsonBody(req)
    const level = body.level
    if (typeof level !== 'string') {
      throw ApiError.badRequest('Missing or invalid "level" in request body')
    }
    if (!EFFORT_LEVELS.includes(level as (typeof EFFORT_LEVELS)[number])) {
      throw ApiError.badRequest(
        `Invalid effort level: "${level}". Valid levels: ${EFFORT_LEVELS.join(', ')}`,
      )
    }
    await settingsService.updateUserSettings({
      effort: level,
      effortLevel: isSchemaEffortLevel(level) ? level : undefined,
    })
    return Response.json({ ok: true, level })
  }

  throw methodNotAllowed(req.method)
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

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
