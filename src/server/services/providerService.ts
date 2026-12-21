/**
 * Provider Service — preset-based provider configuration
 *
 * Storage: ~/.claude/cc-haha/providers.json (lightweight index)
 * Active provider env vars written to ~/.claude/cc-haha/settings.json
 * (isolated from the original Claude Code's ~/.claude/settings.json)
 */

import * as fs from 'fs/promises'
import * as path from 'path'
import * as os from 'os'
import { ApiError } from '../middleware/errorHandler.js'
import { buildOpenaiEndpoint } from '../proxy/openaiEndpoint.js'
import { buildBedrockConverseEndpoint } from '../proxy/bedrockEndpoint.js'
import {
  buildBedrockRequestHeaders,
  buildOpenaiAuthHeaders,
  buildVertexServiceTierHeaders,
  resolveVertexAuthHeaders,
} from '../proxy/cloudAuth.js'
import {
  buildGeminiEndpoint,
  buildVertexAnthropicEndpoint,
  isVertexAnthropicTarget,
  isVertexEndpointUrl,
} from '../proxy/geminiEndpoint.js'
import { normalizeAnthropicBaseUrl } from '../../services/api/anthropicBaseUrl.js'
import { getOpenAIModelCatalogEntry } from '../../services/openaiAuth/models.js'
import { getGrokModelCatalogEntry } from '../../services/grokAuth/models.js'
import { readRecoverableJsonFile } from './recoverableJsonFile.js'
import { ManagedSettingsService } from './managedSettingsService.js'
import { anthropicToOpenaiChat } from '../proxy/transform/anthropicToOpenaiChat.js'
import { anthropicToOpenaiResponses } from '../proxy/transform/anthropicToOpenaiResponses.js'
import { anthropicToGemini, type GeminiRequest } from '../proxy/transform/anthropicToGemini.js'
import { geminiResponseToAnthropic } from '../proxy/streaming/geminiStreamToAnthropic.js'
import { anthropicToBedrockConverse } from '../proxy/transform/anthropicToBedrockConverse.js'
import { bedrockConverseResponseToAnthropic } from '../proxy/streaming/bedrockConverseToAnthropic.js'
import { resolveRequestCompatibility } from '../proxy/transform/requestCompatibility.js'
import { hoistToolResultMediaForCompatibility, shouldHoistNestedToolResultMedia } from '../proxy/transform/anthropicMediaHoist.js'
import { openaiChatToAnthropic } from '../proxy/transform/openaiChatToAnthropic.js'
import { openaiResponsesToAnthropic } from '../proxy/transform/openaiResponsesToAnthropic.js'
import { openaiChatStreamToAnthropic } from '../proxy/streaming/openaiChatStreamToAnthropic.js'
import { openaiResponsesStreamToAnthropic } from '../proxy/streaming/openaiResponsesStreamToAnthropic.js'
import type { AnthropicRequest } from '../proxy/transform/types.js'
import {
  OPENAI_OFFICIAL_PROVIDER,
  buildOpenAIOfficialRuntimeEnv,
  isOpenAIOfficialProviderId,
} from './openaiOfficialProvider.js'
import { getDesktopOpenAICodexModelCatalog, readCachedDesktopOpenAICodexModelCatalog } from './openaiModelCatalog.js'
import { hahaOpenAIOAuthService } from './hahaOpenAIOAuthService.js'
import { hahaOAuthService } from './hahaOAuthService.js'
import {
  GROK_MODEL_CATALOG_ENV_KEY,
  GROK_OFFICIAL_PROVIDER,
  buildGrokOfficialRuntimeEnv,
  isGrokOfficialProviderId,
} from './grokOfficialProvider.js'
import { getDesktopGrokModelCatalog, readCachedDesktopGrokModelCatalog } from './grokModelCatalog.js'
import {
  DEEPSEEK_ACCOUNT_PROVIDER,
  isDeepSeekAccountProviderId,
} from './deepseekAccountProvider.js'
import { hahaDeepSeekOAuthService } from './hahaDeepSeekOAuthService.js'
import {
  CLAUDE_OFFICIAL_DEFAULT_MODELS,
} from './claudeOfficialRuntime.js'
import { SettingsService } from './settingsService.js'
import {
  MAGPIE_DEFAULT_PORT,
  fetchMagpieModels,
  isLoopbackMagpieBaseUrl,
  isMagpieProvider,
  magpieBaseUrl,
  magpieModelLimits,
  normalizeMagpieBaseUrl,
  probeMagpie,
  resolveMagpieBaseUrl,
  type MagpieModel,
  type MagpieStatus,
} from './magpieGateway.js'
import { hahaGrokOAuthService } from './hahaGrokOAuthService.js'
import {
  CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
  ensurePersistentStorageUpgraded,
} from './persistentStorageMigrations.js'
import {
  buildProviderAuthEnv,
  buildProviderManagedEnv,
  getManagedEnvKeys,
  getPresetAuthStrategy,
  getPresetDefaultEnv,
  getPresetModelApiFormats,
  getPresetUpstreamHeaders,
  normalizeImageGeneration,
  normalizeModelMapping,
  normalizeProvidersIndex,
  providerNeedsProxy,
  resolveProviderApiFormat,
  resolveProviderApiKey,
} from './providerRuntimeEnv.js'
import { resolveModelApiBaseUrl, resolveModelApiRule, type ModelApiFormatRule } from '../../shared/modelApiFormats.js'
import { applyUpstreamHeaders, resolveUpstreamHeaders } from '../proxy/upstreamHeaders.js'
import {
  getNetworkProxyFetchOptions,
  loadNetworkSettings,
  type NetworkSettings,

  resolveProviderNetworkSettings,
} from './networkSettings.js'
import { normalizeModelStringForAPI } from '../../utils/model/model.js'
import type {
  SavedProvider,
  ProviderProxyConfig,
  ProvidersIndex,
  CreateProviderInput,
  ImportProviderInput,
  UpdateProviderInput,
  TestProviderInput,
  ProviderTestResult,
  ProviderTestStepResult,
  ApiFormat,
  ModelApiFormat,
  ModelMapping,
  ProviderAuthStrategy,
  RequestCompatibility,
} from '../types/provider.js'
import {
  BUILT_IN_PROVIDER_IDS,
  CLAUDE_OFFICIAL_PROVIDER_ID,
  DEEPSEEK_ACCOUNT_PROVIDER_ID,
  GROK_OFFICIAL_PROVIDER_ID,
  OPENAI_OFFICIAL_PROVIDER_ID,
  isBuiltInProviderId,
} from '../types/provider.js'

type ProviderAuthStatus = {
  hasAuth: boolean
  source: 'cc-haha-provider' | 'claude-oauth' | 'openai-oauth' | 'grok-oauth' | 'deepseek-oauth' | 'original-settings' | 'env' | 'none'
  activeProvider?: string
}

const DEFAULT_INDEX: ProvidersIndex = {
  schemaVersion: CURRENT_PROVIDER_INDEX_SCHEMA_VERSION,
  activeId: null,
  providers: [],
  providerOrder: [...BUILT_IN_PROVIDER_IDS],
  officialProviderModels: {},
  officialProviderContextWindows: {},
}

function isPermutation(candidateIds: string[], expectedIds: string[]): boolean {
  const expectedSet = new Set(expectedIds)
  const candidateSet = new Set(candidateIds)
  return (
    candidateIds.length === expectedIds.length &&
    candidateSet.size === candidateIds.length &&
    expectedIds.every((id) => candidateSet.has(id)) &&
    candidateIds.every((id) => expectedSet.has(id))
  )
}

function savedProviderIds(providers: SavedProvider[]): string[] {
  return providers.map((provider) => provider.id)
}

function fullProviderOrderIds(providers: SavedProvider[]): string[] {
  return [
    ...savedProviderIds(providers),
    ...BUILT_IN_PROVIDER_IDS,
  ]
}

function sortSavedProvidersByOrder(providers: SavedProvider[], providerOrder: string[]): SavedProvider[] {
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  return providerOrder
    .map((id) => byId.get(id))
    .filter((provider): provider is SavedProvider => provider !== undefined)
}

function mergeSavedOrderIntoDisplayOrder(providerOrder: string[], savedOrder: string[]): string[] {
  const savedSet = new Set(savedOrder)
  const queue = [...savedOrder]
  return providerOrder.map((id) => {
    if (!savedSet.has(id)) return id
    return queue.shift() ?? id
  })
}

function buildSavedProvider(input: ImportProviderInput): SavedProvider {
  const imageGeneration = normalizeImageGeneration(input.imageGeneration)
  return {
    id: crypto.randomUUID(),
    presetId: input.presetId,
    name: input.name,
    apiKey: input.apiKey,
    ...(input.authStrategy !== undefined && { authStrategy: input.authStrategy }),
    baseUrl: input.baseUrl,
    apiFormat: input.apiFormat ?? 'anthropic',
    runtimeKind: input.runtimeKind ?? 'anthropic_compatible',
    models: normalizeModelMapping(input.models),
    ...(input.model1mSupport !== undefined && { model1mSupport: input.model1mSupport }),
    ...(input.autoCompactWindow !== undefined && { autoCompactWindow: input.autoCompactWindow }),
    ...(input.autoCompactPercent !== undefined && { autoCompactPercent: input.autoCompactPercent }),
    ...(input.modelContextWindows !== undefined && { modelContextWindows: input.modelContextWindows }),
    ...(input.modelMaxOutputTokens !== undefined && { modelMaxOutputTokens: input.modelMaxOutputTokens }),
    toolSearchEnabled: input.toolSearchEnabled ?? false,
    ...(input.disableExperimentalBetas === true && { disableExperimentalBetas: true }),
    ...(input.supportsNestedToolResultMedia !== undefined && { supportsNestedToolResultMedia: input.supportsNestedToolResultMedia }),
    ...(input.requestCompatibility !== undefined && { requestCompatibility: input.requestCompatibility }),
    ...(imageGeneration !== undefined && { imageGeneration }),
    ...(input.proxy !== undefined && { proxy: input.proxy }),
    ...(input.notes !== undefined && { notes: input.notes }),
    ...(input.usageScript !== undefined && { usageScript: input.usageScript }),
  }
}

function appendNewProviderToOrder(providerOrder: string[], providerId: string, existingProviders: SavedProvider[]): string[] {
  const existingProviderIds = new Set(existingProviders.map((provider) => provider.id))
  const lastSavedIndex = providerOrder.reduce(
    (latest, id, index) => existingProviderIds.has(id) ? index : latest,
    -1,
  )
  if (lastSavedIndex !== -1) {
    return [
      ...providerOrder.slice(0, lastSavedIndex + 1),
      providerId,
      ...providerOrder.slice(lastSavedIndex + 1),
    ]
  }

  const firstBuiltInIndex = providerOrder.findIndex((id) => BUILT_IN_PROVIDER_IDS.includes(id as typeof BUILT_IN_PROVIDER_IDS[number]))
  if (firstBuiltInIndex === -1) return [...providerOrder, providerId]
  return [
    ...providerOrder.slice(0, firstBuiltInIndex),
    providerId,
    ...providerOrder.slice(firstBuiltInIndex),
  ]
}

export class ProviderService {
  private static serverPort = 3456
  private static mutationQueues = new Map<string, Promise<void>>()
  private managedSettingsService = new ManagedSettingsService()
  private settingsService = new SettingsService()

  static setServerPort(port: number): void {
    ProviderService.serverPort = port
  }

  static getServerPort(): number {
    return ProviderService.serverPort
  }
  private getConfigDir(): string {
    return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
  }

  private getCcHahaDir(): string {
    return path.join(this.getConfigDir(), 'cc-haha')
  }

  private getIndexPath(): string {
    return path.join(this.getCcHahaDir(), 'providers.json')
  }

  /** Serialize index read/modify/write across instances; settings callbacks read without this lock. */
  private async withIndexMutation<T>(operation: () => Promise<T>): Promise<T> {
    const filePath = path.resolve(this.getIndexPath())
    const previous = ProviderService.mutationQueues.get(filePath) ?? Promise.resolve()
    const result = previous.then(operation)
    const settled = result.then(() => {}, () => {})
    ProviderService.mutationQueues.set(filePath, settled)
    try {
      return await result
    } finally {
      if (ProviderService.mutationQueues.get(filePath) === settled) {
        ProviderService.mutationQueues.delete(filePath)
      }
    }
  }

  private async readIndex(): Promise<ProvidersIndex> {
    const migration = await ensurePersistentStorageUpgraded()
    if (migration.failures.some(failure => failure.startsWith('cc-haha/settings.json:'))) {
      throw ApiError.internal('Provider settings upgrade failed. Retry after the settings file is writable.')
    }
    return readRecoverableJsonFile({
      filePath: this.getIndexPath(),
      label: 'providers index',
      defaultValue: DEFAULT_INDEX,
      normalize: normalizeProvidersIndex,
    })
  }

  private async writeIndex(index: ProvidersIndex): Promise<void> {
    const filePath = this.getIndexPath()
    const dir = path.dirname(filePath)
    await fs.mkdir(dir, { recursive: true })

    const tmpFile = `${filePath}.tmp.${process.pid}.${crypto.randomUUID()}`
    try {
      await fs.writeFile(tmpFile, JSON.stringify(index, null, 2) + '\n', { encoding: 'utf-8', mode: 0o600 })
      await fs.chmod(tmpFile, 0o600).catch(() => {})
      await fs.rename(tmpFile, filePath)
    } catch (err) {
      await fs.unlink(tmpFile).catch(() => {})
      throw ApiError.internal(`Failed to write providers index: ${err}`)
    }
  }

  private async readSettings(): Promise<Record<string, unknown>> {
    return this.managedSettingsService.readSettings()
  }

  async getManagedSettings(): Promise<Record<string, unknown>> {
    return this.readSettings()
  }

  async updateManagedSettings(settings: Record<string, unknown>, expectedActiveProviderId?: string): Promise<void> {
    await this.managedSettingsService.updateSettings(async (current) => {
      // Check after earlier settings writes finish: another client may have
      // switched the default while this editor still showed the old provider.
      if (expectedActiveProviderId !== undefined) {
        const index = await this.readIndex()
        if (index.activeId !== expectedActiveProviderId) {
          throw new ApiError(409, 'The default provider changed. Review it before saving again.', 'PROVIDER_SETTINGS_OWNER_CHANGED')
        }
      }
      return {
        settings: Object.assign({}, current, settings,
          expectedActiveProviderId !== undefined ? { providerEnvOwner: expectedActiveProviderId } : {}),
        result: undefined,
      }
    })
  }

  // --- CRUD ---

  async listProviders(): Promise<{ providers: SavedProvider[]; activeId: string | null; providerOrder: string[] }> {
    const index = await this.readIndex()
    return {
      providers: index.providers,
      activeId: index.activeId,
      providerOrder: index.providerOrder,
    }
  }

  async getProvider(id: string): Promise<SavedProvider> {
    const index = await this.readIndex()
    const provider = this.resolveProviderFromIndex(index, id)
    if (!provider) throw ApiError.notFound(`Provider not found: ${id}`)
    return provider
  }

  private resolveProviderFromIndex(index: ProvidersIndex, id: string): SavedProvider | undefined {
    if (isOpenAIOfficialProviderId(id)) {
      return this.resolveOpenAIOfficialProvider(index)
    }
    if (isGrokOfficialProviderId(id)) {
      return this.resolveGrokOfficialProvider(index)
    }
    if (isDeepSeekAccountProviderId(id)) {
      return {
        ...DEEPSEEK_ACCOUNT_PROVIDER,
        models: this.resolveOfficialProviderModels(index, DEEPSEEK_ACCOUNT_PROVIDER_ID),
      }
    }
    return index.providers.find((item) => item.id === id)
  }

  /** The built-in ChatGPT provider as saved: the user's model mapping and window overrides over its defaults. */
  private resolveOpenAIOfficialProvider(
    index: ProvidersIndex,
    models?: ModelMapping,
  ): SavedProvider {
    return {
      ...OPENAI_OFFICIAL_PROVIDER,
      models: models ?? this.resolveOfficialProviderModels(index, OPENAI_OFFICIAL_PROVIDER_ID),
      modelContextWindows: {
        ...OPENAI_OFFICIAL_PROVIDER.modelContextWindows,
        ...index.officialProviderContextWindows[OPENAI_OFFICIAL_PROVIDER_ID],
      },
    }
  }

  /** The built-in Grok provider as saved: the user's model mapping and window overrides over its defaults. */
  private resolveGrokOfficialProvider(
    index: ProvidersIndex,
    models?: ModelMapping,
  ): SavedProvider {
    return {
      ...GROK_OFFICIAL_PROVIDER,
      models: models ?? this.resolveOfficialProviderModels(index, GROK_OFFICIAL_PROVIDER_ID),
      modelContextWindows: {
        ...GROK_OFFICIAL_PROVIDER.modelContextWindows,
        ...index.officialProviderContextWindows[GROK_OFFICIAL_PROVIDER_ID],
      },
    }
  }

  private resolveOfficialProviderModels(
    index: ProvidersIndex,
    id: (typeof BUILT_IN_PROVIDER_IDS)[number],
  ): ModelMapping {
    const configured = index.officialProviderModels[id]
    if (configured) return normalizeModelMapping(configured)
    if (id === OPENAI_OFFICIAL_PROVIDER_ID) return OPENAI_OFFICIAL_PROVIDER.models
    if (id === GROK_OFFICIAL_PROVIDER_ID) return GROK_OFFICIAL_PROVIDER.models
    if (id === DEEPSEEK_ACCOUNT_PROVIDER_ID) return DEEPSEEK_ACCOUNT_PROVIDER.models
    return CLAUDE_OFFICIAL_DEFAULT_MODELS
  }

  async getOfficialProviderModels(id: string): Promise<ModelMapping> {
    if (!isBuiltInProviderId(id)) {
      throw ApiError.notFound(`Official provider not found: ${id}`)
    }
    const index = await this.readIndex()
    return this.resolveOfficialProviderModels(index, id)
  }

  /** The user's per-model context-window overrides for a built-in provider; empty when none are set. */
  async getOfficialProviderContextWindows(id: string): Promise<Record<string, number>> {
    if (!isBuiltInProviderId(id)) {
      throw ApiError.notFound(`Official provider not found: ${id}`)
    }
    const index = await this.readIndex()
    return { ...index.officialProviderContextWindows[id] }
  }

  /**
   * `options.modelContextWindows` replaces the provider's window overrides
   * (`{}` clears them); leaving it out keeps what is saved.
   */
  async updateOfficialProviderModels(
    id: string,
    models: ModelMapping,
    options?: { modelContextWindows?: Record<string, number> },
  ): Promise<ModelMapping> {
    const { index, normalized } = await this.withIndexMutation(async () => {
      if (!isBuiltInProviderId(id)) {
        throw ApiError.notFound(`Official provider not found: ${id}`)
      }
      const contextWindows = options?.modelContextWindows
      if (contextWindows !== undefined) {
        await this.assertOfficialContextWindows(id, contextWindows)
      }

      const index = await this.readIndex()
      const normalized = normalizeModelMapping(models)
      index.officialProviderModels = {
        ...index.officialProviderModels,
        [id]: normalized,
      }
      if (contextWindows !== undefined) {
        const { [id]: _replaced, ...others } = index.officialProviderContextWindows
        index.officialProviderContextWindows = Object.keys(contextWindows).length > 0
          ? { ...others, [id]: contextWindows }
          : others
      }
      await this.writeIndex(index)
      return { index, normalized }
    })

    if (id === CLAUDE_OFFICIAL_PROVIDER_ID) {
      await this.syncOfficialToUserSettings()
      return normalized
    }

    if (index.activeId === id) {
      const provider = id === OPENAI_OFFICIAL_PROVIDER_ID
        ? this.resolveOpenAIOfficialProvider(index, normalized)
        : id === GROK_OFFICIAL_PROVIDER_ID
          ? this.resolveGrokOfficialProvider(index, normalized)
          : { ...DEEPSEEK_ACCOUNT_PROVIDER, models: normalized }
      await this.syncToSettings(provider)
    }

    return normalized
  }

  /**
   * ChatGPT Official and Grok Official let the user override per-model context
   * windows (the other built-in providers take theirs from their own catalogs),
   * and no model may be set above what its catalog allows.
   */
  private async assertOfficialContextWindows(id: string, windows: Record<string, number>): Promise<void> {
    if (Object.keys(windows).length === 0) return
    if (id !== OPENAI_OFFICIAL_PROVIDER_ID && id !== GROK_OFFICIAL_PROVIDER_ID) {
      throw ApiError.badRequest('Context window overrides are only supported for ChatGPT Official and Grok Official')
    }
    const openAICatalog = id === OPENAI_OFFICIAL_PROVIDER_ID
      ? await readCachedDesktopOpenAICodexModelCatalog()
      : undefined
    const grokCatalog = id === GROK_OFFICIAL_PROVIDER_ID
      ? await readCachedDesktopGrokModelCatalog()
      : undefined
    for (const [model, window] of Object.entries(windows)) {
      const max = id === OPENAI_OFFICIAL_PROVIDER_ID
        ? (getOpenAIModelCatalogEntry(model, openAICatalog)?.maxContextWindow
          ?? getOpenAIModelCatalogEntry(model)?.maxContextWindow)
        : getGrokModelCatalogEntry(model, grokCatalog)?.maxContextWindow
      if (max !== undefined && window > max) {
        throw ApiError.badRequest(
          `${model}: context window ${window} is above the limit of ${max}`,
        )
      }
    }
  }

  async addProvider(input: CreateProviderInput): Promise<SavedProvider> {
    return this.withIndexMutation(async () => {
      const index = await this.readIndex()

      const provider = buildSavedProvider(input)

      index.providerOrder = appendNewProviderToOrder(index.providerOrder, provider.id, index.providers)
      index.providers.push(provider)
      await this.writeIndex(index)
      return provider
    })
  }

  /**
   * Append several providers in one pass.
   *
   * Bulk imports (cc-switch) read the index once and write it once so a partial
   * failure cannot leave half the batch behind. The index upgrade declares the
   * optional import-only `usageScript`; old providers keep it absent, and index
   * readers preserve its template fields through later edits.
   */
  async importProviders(inputs: ImportProviderInput[]): Promise<SavedProvider[]> {
    return this.withIndexMutation(async () => {
      if (inputs.length === 0) return []

      const index = await this.readIndex()

      const imported: SavedProvider[] = []
      for (const input of inputs) {
        const provider = buildSavedProvider(input)
        index.providerOrder = appendNewProviderToOrder(index.providerOrder, provider.id, index.providers)
        index.providers.push(provider)
        imported.push(provider)
      }

      await this.writeIndex(index)
      return imported
    })
  }

  async updateProvider(id: string, input: UpdateProviderInput): Promise<SavedProvider> {
    const { index, updated } = await this.withIndexMutation(async () => {
      const index = await this.readIndex()
      const idx = index.providers.findIndex((p) => p.id === id)
      if (idx === -1) throw ApiError.notFound(`Provider not found: ${id}`)

      const existing = index.providers[idx]
      const imageGeneration = input.imageGeneration
        ? normalizeImageGeneration({
          ...existing.imageGeneration,
          ...input.imageGeneration,
          baseUrl: input.imageGeneration.baseUrl,
          apiKey: input.imageGeneration.apiKey,
        })
        : input.imageGeneration
      const updated: SavedProvider = {
        ...existing,
        ...(input.name !== undefined && { name: input.name }),
        ...(input.apiKey !== undefined && { apiKey: input.apiKey }),
        ...(input.authStrategy !== undefined && { authStrategy: input.authStrategy }),
        ...(input.baseUrl !== undefined && { baseUrl: input.baseUrl }),
        ...(input.apiFormat !== undefined && { apiFormat: input.apiFormat }),
        ...(input.runtimeKind !== undefined && { runtimeKind: input.runtimeKind }),
        ...(input.models !== undefined && { models: normalizeModelMapping(input.models) }),
        ...(input.model1mSupport !== undefined && input.model1mSupport !== null && { model1mSupport: input.model1mSupport }),
        ...(typeof input.autoCompactWindow === 'number' && { autoCompactWindow: input.autoCompactWindow }),
        ...(typeof input.autoCompactPercent === 'number' && { autoCompactPercent: input.autoCompactPercent }),
        ...(input.modelContextWindows !== undefined && input.modelContextWindows !== null && { modelContextWindows: input.modelContextWindows }),
        ...(input.modelMaxOutputTokens !== undefined && input.modelMaxOutputTokens !== null && { modelMaxOutputTokens: input.modelMaxOutputTokens }),
        ...(input.toolSearchEnabled !== undefined && { toolSearchEnabled: input.toolSearchEnabled }),
        ...(input.supportsNestedToolResultMedia !== undefined && { supportsNestedToolResultMedia: input.supportsNestedToolResultMedia }),
        ...(input.requestCompatibility !== undefined && input.requestCompatibility !== null && { requestCompatibility: input.requestCompatibility }),
        ...(input.disableExperimentalBetas === true && { disableExperimentalBetas: true }),
        ...(imageGeneration !== undefined && imageGeneration !== null && { imageGeneration }),
        ...(input.proxy !== undefined && input.proxy !== null && { proxy: input.proxy }),
        ...(input.notes !== undefined && { notes: input.notes }),
      }
      if (input.proxy === null) {
        delete updated.proxy
      }
      if (input.model1mSupport === null) {
        delete updated.model1mSupport
      }
      if (input.autoCompactWindow === null) {
        delete updated.autoCompactWindow
      }
      if (input.autoCompactPercent === null) {
        delete updated.autoCompactPercent
      }
      if (input.modelContextWindows === null) {
        delete updated.modelContextWindows
      }
      if (input.modelMaxOutputTokens === null) {
        delete updated.modelMaxOutputTokens
      }
      if (input.requestCompatibility === null) {
        delete updated.requestCompatibility
      }
      if (input.disableExperimentalBetas === false) {
        delete updated.disableExperimentalBetas
      }
      if (imageGeneration === null) {
        delete updated.imageGeneration
      }

      index.providers[idx] = updated
      await this.writeIndex(index)
      return { index, updated }
    })

    if (index.activeId === id) {
      await this.syncToSettings(updated)
    }

    return updated
  }

  async deleteProvider(id: string): Promise<void> {
    return this.withIndexMutation(async () => {
      const index = await this.readIndex()
      const idx = index.providers.findIndex((p) => p.id === id)
      if (idx === -1) throw ApiError.notFound(`Provider not found: ${id}`)

      if (index.activeId === id) {
        throw ApiError.conflict('Cannot delete the active provider. Switch to another provider first.')
      }

      index.providers.splice(idx, 1)
      index.providerOrder = index.providerOrder.filter((providerId) => providerId !== id)
      await this.writeIndex(index)
    })
  }

  /**
   * Reorder providers to match the given display id order.
   *
   * New clients send a full display-order permutation including the built-in
   * official providers. Legacy clients may still send only saved provider ids;
   * in that case the saved providers are reordered inside the current display
   * order without moving the built-in official rows.
   */
  async reorderProviders(orderedIds: string[]): Promise<{ providers: SavedProvider[]; providerOrder: string[] }> {
    return this.withIndexMutation(async () => {
      const index = await this.readIndex()

      const currentSavedIds = savedProviderIds(index.providers)
      const isFullDisplayPermutation = isPermutation(orderedIds, fullProviderOrderIds(index.providers))
      const isLegacySavedPermutation = isPermutation(orderedIds, currentSavedIds)

      if (!isFullDisplayPermutation && !isLegacySavedPermutation) {
        throw ApiError.badRequest('orderedIds must be a permutation of existing provider ids and built-in provider ids')
      }

      index.providerOrder = isFullDisplayPermutation
        ? orderedIds
        : mergeSavedOrderIntoDisplayOrder(index.providerOrder, orderedIds)
      index.providers = sortSavedProvidersByOrder(index.providers, index.providerOrder)
      await this.writeIndex(index)

      return {
        providers: index.providers,
        providerOrder: index.providerOrder,
      }
    })
  }

  // --- Activation ---

  async activateProvider(id: string): Promise<void> {
    const provider = await this.withIndexMutation(async () => {
      const index = await this.readIndex()
      const provider = this.resolveProviderFromIndex(index, id)
      if (!provider) throw ApiError.notFound(`Provider not found: ${id}`)

      index.activeId = id
      await this.writeIndex(index)
      return provider
    })

    if (provider.presetId === 'official') {
      await this.clearProviderFromSettings(provider.id)
    } else {
      await this.syncToSettings(provider)
    }
  }

  // --- Magpie (local gateway) ---

  /**
   * Magpie as this computer runs it now, with its catalog. Loopback Magpie
   * providers follow a moved local port and each model's limits; non-loopback
   * or explicitly configured Magpie providers keep their own baseUrl and use
   * their saved apiKey when probing and fetching /v1/models.
   */
  async getMagpieState(
    options?: { force?: boolean; providerId?: string },
  ): Promise<{ status: MagpieStatus; models: MagpieModel[] | null }> {
    const index = await this.readIndex()
    const targetProvider = options?.providerId
      ? index.providers.find((candidate) => candidate.id === options.providerId && isMagpieProvider(candidate))
      : (index.providers.find((candidate) => candidate.id === index.activeId && isMagpieProvider(candidate))
        ?? index.providers.find((candidate) => isMagpieProvider(candidate)))

    const defaultBaseUrl = resolveMagpieBaseUrl()
    const defaultPortUrl = magpieBaseUrl(MAGPIE_DEFAULT_PORT)
    const providerBaseUrl = normalizeMagpieBaseUrl(targetProvider?.baseUrl)
    const providerApiKey = targetProvider?.apiKey?.trim() || undefined

    // Non-loopback Magpie providers (e.g. LAN / WSL via MAGPIE_ADDR) must be
    // probed at their configured address and never overwritten with 127.0.0.1.
    if (providerBaseUrl && !isLoopbackMagpieBaseUrl(providerBaseUrl)) {
      const status = await probeMagpie({ baseUrl: providerBaseUrl, apiKey: providerApiKey })
      const models = status.running
        ? await fetchMagpieModels(status.baseUrl, { force: options?.force, apiKey: providerApiKey })
        : null
      if (status.running) {
        await this.syncMagpieProviders(status.baseUrl, models, { targetProviderId: targetProvider?.id })
      }
      return { status, models }
    }

    // A saved loopback Magpie provider pinned to a non-default custom port
    // (such as MAGPIE_ADDR=127.0.0.1:4199) is probed first so a separate local
    // :3425 instance does not overwrite it.
    if (providerBaseUrl && providerBaseUrl !== defaultBaseUrl && providerBaseUrl !== defaultPortUrl) {
      const pinnedStatus = await probeMagpie({ baseUrl: providerBaseUrl, apiKey: providerApiKey })
      if (pinnedStatus.running) {
        const models = await fetchMagpieModels(pinnedStatus.baseUrl, { force: options?.force, apiKey: providerApiKey })
        await this.syncMagpieProviders(pinnedStatus.baseUrl, models, { targetProviderId: targetProvider?.id })
        return { status: pinnedStatus, models }
      }
    }

    const status = await probeMagpie({ baseUrl: defaultBaseUrl, apiKey: providerApiKey })
    const models = status.running
      ? await fetchMagpieModels(status.baseUrl, { force: options?.force, apiKey: providerApiKey })
      : null
    if (status.running) {
      await this.syncMagpieProviders(status.baseUrl, models, {
        loopbackOnly: isLoopbackMagpieBaseUrl(status.baseUrl),
        exactBaseUrlOnly: !isLoopbackMagpieBaseUrl(status.baseUrl),
      })
    }
    return { status, models }
  }

  /** Before a Magpie session starts, so it launches with the current catalog's limits. */
  async refreshMagpieProvider(id: string | null | undefined): Promise<void> {
    const index = await this.readIndex()
    const provider = index.providers.find((candidate) => candidate.id === (id ?? index.activeId))
    if (!isMagpieProvider(provider)) return
    try {
      await this.getMagpieState({ providerId: provider.id })
    } catch {
      // Not running: the session reports that itself; the last limits stay.
    }
  }

  private async syncMagpieProviders(
    baseUrl: string,
    models: MagpieModel[] | null,
    options?: { targetProviderId?: string; loopbackOnly?: boolean; exactBaseUrlOnly?: boolean },
  ): Promise<void> {
    const normalizedTarget = normalizeMagpieBaseUrl(baseUrl) ?? baseUrl
    const active = await this.withIndexMutation(async () => {
      const index = await this.readIndex()
      const limits = models ? magpieModelLimits(models) : null
      const changed: SavedProvider[] = []
      index.providers = index.providers.map((provider) => {
        if (!isMagpieProvider(provider)) return provider
        const normalizedProviderUrl = normalizeMagpieBaseUrl(provider.baseUrl)
        if (options?.targetProviderId) {
          if (provider.id !== options.targetProviderId && normalizedProviderUrl !== normalizedTarget) {
            return provider
          }
        } else if (options?.exactBaseUrlOnly) {
          if (normalizedProviderUrl !== normalizedTarget) return provider
        } else if (options?.loopbackOnly && normalizedProviderUrl && !isLoopbackMagpieBaseUrl(normalizedProviderUrl)) {
          // Never rewrite a non-loopback Magpie provider back to 127.0.0.1.
          return provider
        }
        const next: SavedProvider = { ...provider, baseUrl: normalizedTarget }
        if (limits) {
          delete next.modelContextWindows
          delete next.modelMaxOutputTokens
          if (Object.keys(limits.modelContextWindows).length) next.modelContextWindows = limits.modelContextWindows
          if (Object.keys(limits.modelMaxOutputTokens).length) next.modelMaxOutputTokens = limits.modelMaxOutputTokens
        }
        if (JSON.stringify(next) === JSON.stringify(provider)) return provider
        changed.push(next)
        return next
      })
      if (!changed.length) return
      await this.writeIndex(index)
      return changed.find((provider) => provider.id === index.activeId)
    })
    if (active) await this.syncToSettings(active)
  }

  async activateOfficial(): Promise<void> {
    await this.withIndexMutation(async () => {
      const index = await this.readIndex()
      index.activeId = null
      await this.writeIndex(index)
    })
    await this.clearProviderFromSettings()
    await this.syncOfficialToUserSettings()
  }

  private async syncOfficialToUserSettings(): Promise<void> {
    await this.settingsService.updateOfficialModelMapping(async () => {
      const latestIndex = await this.readIndex()
      if (latestIndex.activeId !== null) return null
      return this.resolveOfficialProviderModels(latestIndex, CLAUDE_OFFICIAL_PROVIDER_ID)
    })
  }

  // --- Settings sync ---

  private buildManagedEnv(
    provider: SavedProvider,
    options?: { proxyPath?: string },
  ): Record<string, string> {
    return buildProviderManagedEnv(provider, {
      proxyPath: options?.proxyPath,
      serverPort: ProviderService.serverPort,
    })
  }

  async getProviderRuntimeEnv(id: string, options?: { cachedCatalogOnly?: boolean }): Promise<Record<string, string>> {
    const index = await this.readIndex()
    const provider = this.resolveProviderFromIndex(index, id)
    if (!provider) throw ApiError.notFound(`Provider not found: ${id}`)
    const env = isOpenAIOfficialProviderId(id)
      ? buildOpenAIOfficialRuntimeEnv(
        provider.models,
        index.officialProviderContextWindows[id],
        options?.cachedCatalogOnly
          ? await readCachedDesktopOpenAICodexModelCatalog()
          : await getDesktopOpenAICodexModelCatalog({ waitForInitial: true }),
      )
      : isGrokOfficialProviderId(id)
        ? buildGrokOfficialRuntimeEnv(
          provider.models,
          index.officialProviderContextWindows[id],
          options?.cachedCatalogOnly
            ? await readCachedDesktopGrokModelCatalog()
            : await getDesktopGrokModelCatalog({ waitForInitial: true }),
        )
        : this.buildManagedEnv(provider, { proxyPath: `/proxy/providers/${provider.id}` })
    // The JSON editor belongs to the active provider. Pass its subagent choice
    // in the host's launch snapshot; the CLI must still filter settings-sourced
    // model vars so another provider (and approved team workers) stays isolated.
    if ((await this.readIndex()).activeId === id) {
      const settings = await this.readSettings()
      const subagentModel = (settings.env as Record<string, unknown> | undefined)?.CLAUDE_CODE_SUBAGENT_MODEL
      if (settings.providerEnvOwner === id && typeof subagentModel === 'string') {
        env.CLAUDE_CODE_SUBAGENT_MODEL = subagentModel
      }
    }
    return env
  }

  /**
   * Ensures cc-haha/settings.json is owned by and synced with `activeId` when
   * providers.json was switched externally (for example by Magpie) before an
   * explicit Desktop model selection writes to managed settings.
   */
  async ensureManagedSettingsOwner(activeId: string): Promise<void> {
    const index = await this.readIndex()
    if (index.activeId !== activeId) return
    const provider = this.resolveProviderFromIndex(index, activeId)
    if (!provider) return
    await this.syncToSettings(provider)
  }

  private async syncToSettings(provider: SavedProvider): Promise<void> {
    await this.managedSettingsService.updateSettings(async (settings) => {
      const index = await this.readIndex()
      if (index.activeId !== provider.id) return { settings, result: undefined }
      const currentProvider = this.resolveProviderFromIndex(index, provider.id) ?? provider
      const existingEnv = (settings.env as Record<string, string>) || {}
      const cleanedEnv = { ...existingEnv }

      for (const key of getManagedEnvKeys()) {
        delete cleanedEnv[key]
      }
      const providerEnv = this.buildManagedEnv(currentProvider)
      if (settings.providerEnvOwner === currentProvider.id &&
        typeof existingEnv.CLAUDE_CODE_SUBAGENT_MODEL === 'string') {
        providerEnv.CLAUDE_CODE_SUBAGENT_MODEL = existingEnv.CLAUDE_CODE_SUBAGENT_MODEL
      }
      // Discovered capabilities belong to this server's launch snapshot, not
      // persisted settings that outlive the authenticated catalog cache.
      delete providerEnv[GROK_MODEL_CATALOG_ENV_KEY]

      const nextSettings: Record<string, unknown> = {
        ...settings,
        providerEnvOwner: currentProvider.id,
        env: {
          ...cleanedEnv,
          ...providerEnv,
        },
      }
      if (
        currentProvider.runtimeKind === 'openai_oauth' ||
        currentProvider.runtimeKind === 'grok_oauth' ||
        currentProvider.runtimeKind === 'deepseek_oauth'
      ) {
        nextSettings.model = currentProvider.models.main
        delete nextSettings.modelContext
      } else if (
        settings.providerEnvOwner !== currentProvider.id ||
        (typeof existingEnv.ANTHROPIC_MODEL === 'string' &&
          existingEnv.ANTHROPIC_MODEL !== providerEnv.ANTHROPIC_MODEL)
      ) {
        delete nextSettings.model
        delete nextSettings.modelContext
      }

      return {
        settings: nextSettings,
        result: undefined,
      }
    })
  }

  private async clearProviderFromSettings(expectedActiveId: string | null = null): Promise<void> {
    await this.managedSettingsService.updateSettings(async (settings) => {
      if ((await this.readIndex()).activeId !== expectedActiveId) return { settings, result: undefined }
      const env = { ...((settings.env as Record<string, string>) || {}) }

      for (const key of getManagedEnvKeys()) {
        delete env[key]
      }

      const nextSettings: Record<string, unknown> = {
        ...settings,
      }
      delete nextSettings.providerEnvOwner
      delete nextSettings.model
      delete nextSettings.modelContext

      if (Object.keys(env).length === 0) {
        delete nextSettings.env
      } else {
        nextSettings.env = env
      }

      return {
        settings: nextSettings,
        result: undefined,
      }
    })
  }

  // --- Auth status ---

  /**
   * Check whether a provider can authenticate.
   *
   * Without `providerId` this evaluates the global default (`activeId`, where
   * null is Claude Official) and keeps its historical fallbacks: a default
   * without a credential of its own still counts ANTHROPIC_API_KEY /
   * ANTHROPIC_AUTH_TOKEN from process.env or the original
   * ~/.claude/settings.json. (Desktop sessions on that default also start the
   * CLI without the inherited variables; the env fallback is left as it was.)
   *
   * With `providerId` (a saved provider id or a built-in id) only a
   * credential the CLI started for that provider receives counts, so a saved
   * provider or built-in account never borrows ambient credentials. For
   * Claude Official that is its desktop OAuth, then the original
   * ~/.claude/settings.json, whose env the CLI applies itself. process.env
   * does not count: conversationService strips the inherited ANTHROPIC_*
   * variables from every CLI started with an explicit runtime provider
   * (Claude Official's is null), so a credential found only there leaves
   * that CLI at "Not logged in". An unknown id has no auth.
   */
  async checkAuthStatus(providerId?: string): Promise<ProviderAuthStatus> {
    const index = await this.readIndex()
    return providerId === undefined
      ? this.evaluateProviderAuth(index, index.activeId ?? CLAUDE_OFFICIAL_PROVIDER_ID, true)
      : this.evaluateProviderAuth(index, providerId, false)
  }

  private async evaluateProviderAuth(
    index: ProvidersIndex,
    id: string,
    globalDefault: boolean,
  ): Promise<ProviderAuthStatus> {
    if (id === CLAUDE_OFFICIAL_PROVIDER_ID) {
      const tokens = await hahaOAuthService.ensureFreshTokens()
      if (tokens?.accessToken) {
        return {
          hasAuth: true,
          source: 'claude-oauth',
          activeProvider: 'Claude Official',
        }
      }
      return globalDefault ? this.checkAmbientAuth() : this.checkOriginalSettingsAuth()
    }
    if (isOpenAIOfficialProviderId(id)) {
      const tokens = await hahaOpenAIOAuthService.ensureFreshTokens()
      const hasAuth = !!(tokens?.accessToken && tokens.refreshToken)
      return {
        hasAuth,
        source: hasAuth ? 'openai-oauth' : 'none',
        activeProvider: OPENAI_OFFICIAL_PROVIDER.name,
      }
    }
    if (isGrokOfficialProviderId(id)) {
      const tokens = await hahaGrokOAuthService.ensureFreshTokens()
      const hasAuth = !!(tokens?.accessToken && tokens.refreshToken)
      return {
        hasAuth,
        source: hasAuth ? 'grok-oauth' : 'none',
        activeProvider: GROK_OFFICIAL_PROVIDER.name,
      }
    }
    if (isDeepSeekAccountProviderId(id)) {
      const tokens = await hahaDeepSeekOAuthService.loadTokens()
      return {
        hasAuth: !!tokens,
        source: tokens ? 'deepseek-oauth' : 'none',
        activeProvider: DEEPSEEK_ACCOUNT_PROVIDER.name,
      }
    }

    const provider = index.providers.find(p => p.id === id)
    if (provider) {
      const presetDefaultEnv = getPresetDefaultEnv(provider.presetId)
      const needsProxy = providerNeedsProxy(
        provider.apiFormat ?? 'anthropic',
        provider.supportsNestedToolResultMedia,
      )
      const authEnv = buildProviderAuthEnv(provider, presetDefaultEnv, needsProxy)
      if (Object.values(authEnv).some(value => value.length > 0)) {
        return { hasAuth: true, source: 'cc-haha-provider', activeProvider: provider.name }
      }
    }
    if (globalDefault) return this.checkAmbientAuth()
    return provider
      ? { hasAuth: false, source: 'none', activeProvider: provider.name }
      : { hasAuth: false, source: 'none' }
  }

  /** The global default's fallbacks: process.env, then the original settings file. */
  private async checkAmbientAuth(): Promise<ProviderAuthStatus> {
    // process.env covers .env files and the inherited environment.
    if (process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) {
      return { hasAuth: true, source: 'env' }
    }

    return this.checkOriginalSettingsAuth()
  }

  /** The original ~/.claude/settings.json, whose env the CLI applies at startup. */
  private async checkOriginalSettingsAuth(): Promise<ProviderAuthStatus> {
    try {
      const originalPath = path.join(this.getConfigDir(), 'settings.json')
      const raw = await fs.readFile(originalPath, 'utf-8')
      const settings = JSON.parse(raw) as { env?: Record<string, string> }
      const env = settings.env ?? {}
      if (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY) {
        return { hasAuth: true, source: 'original-settings' }
      }
    } catch {
      // File doesn't exist or invalid
    }

    return { hasAuth: false, source: 'none' }
  }

  // --- Proxy support ---

  async getProviderForProxy(providerId?: string): Promise<{
    id: string
    name: string
    baseUrl: string
    apiKey: string
    apiFormat: ApiFormat
    supportsNestedToolResultMedia: boolean
    authStrategy: ProviderAuthStrategy
    modelApiFormats: ModelApiFormatRule<ModelApiFormat>[]
    upstreamHeaders: Record<string, string>
    requestCompatibility?: RequestCompatibility
    proxy?: ProviderProxyConfig
  } | null> {
    const toProxyConfig = (provider: SavedProvider) => {
      const presetDefaultEnv = getPresetDefaultEnv(provider.presetId)
      return {
        id: provider.id,
        name: provider.name,
        baseUrl: provider.baseUrl,
        apiKey: resolveProviderApiKey(provider, presetDefaultEnv),
        apiFormat: resolveProviderApiFormat(provider),
        supportsNestedToolResultMedia: provider.supportsNestedToolResultMedia ?? true,
        authStrategy: provider.authStrategy ?? getPresetAuthStrategy(provider.presetId),
        modelApiFormats: getPresetModelApiFormats(provider.presetId),
        upstreamHeaders: getPresetUpstreamHeaders(provider.presetId),
        ...(provider.requestCompatibility !== undefined && { requestCompatibility: provider.requestCompatibility }),
        ...(provider.proxy !== undefined && { proxy: provider.proxy }),
      }
    }
    if (providerId) {
      if (
        isOpenAIOfficialProviderId(providerId) ||
        isGrokOfficialProviderId(providerId) ||
        isDeepSeekAccountProviderId(providerId)
      ) {
        return null
      }
      return toProxyConfig(await this.getProvider(providerId))
    }

    const index = await this.readIndex()
    if (!index.activeId) return null
    if (
      isOpenAIOfficialProviderId(index.activeId) ||
      isGrokOfficialProviderId(index.activeId) ||
      isDeepSeekAccountProviderId(index.activeId)
    ) {
      return null
    }
    const provider = await this.getProvider(index.activeId).catch(() => null)
    return provider ? toProxyConfig(provider) : null
  }

  async getActiveProviderForProxy(): Promise<{
    baseUrl: string
    apiKey: string
    apiFormat: ApiFormat
    supportsNestedToolResultMedia: boolean
    authStrategy: ProviderAuthStrategy
    modelApiFormats: ModelApiFormatRule<ModelApiFormat>[]
    upstreamHeaders: Record<string, string>
    requestCompatibility?: RequestCompatibility
  } | null> {
    return this.getProviderForProxy()
  }

  // --- Test ---

  async testProvider(
    id: string,
    overrides?: { modelId?: string },
  ): Promise<ProviderTestResult> {
    const provider = await this.getProvider(id)
    const baseUrl = provider.baseUrl
    const modelId = overrides?.modelId || provider.models.main
    // The per-model rule is resolved by testProviderConfig, same as the proxy.
    const apiFormat = resolveProviderApiFormat(provider)
    const authStrategy = provider.authStrategy ?? getPresetAuthStrategy(provider.presetId)
    const presetDefaultEnv = getPresetDefaultEnv(provider.presetId)
    const apiKey = resolveProviderApiKey(provider, presetDefaultEnv)
      || (authStrategy === 'dual_dummy' ? 'dummy' : '')

    const allowsAmbientCloudCredential = apiFormat === 'google_vertex' || apiFormat === 'bedrock_converse'
    if (!baseUrl || (!apiKey && !allowsAmbientCloudCredential)) {
      return { connectivity: { success: false, latencyMs: 0, error: 'Missing baseUrl or apiKey' } }
    }
    return this.testProviderConfig({
      baseUrl,
      apiKey,
      modelId,
      authStrategy,
      apiFormat,
      presetId: provider.presetId,
      proxy: provider.proxy,
      supportsNestedToolResultMedia: provider.supportsNestedToolResultMedia,
      requestCompatibility: provider.requestCompatibility,
    })
  }

  async testProviderConfig(input: TestProviderInput): Promise<ProviderTestResult> {
    const modelId = normalizeModelStringForAPI(input.modelId)
    const authStrategy = input.authStrategy ?? 'api_key'
    const base = input.baseUrl.replace(/\/+$/, '')
    const networkSettings = resolveProviderNetworkSettings(await loadNetworkSettings(), input.proxy)

    // The unsaved-config test has no saved provider to read a preset from, so the
    // caller passes its presetId and the server resolves the same rules the proxy
    // would. Keeps the probe honest without accepting rule data over HTTP.
    const presetId = input.presetId ?? ''
    const modelApiFormats = presetId ? getPresetModelApiFormats(presetId) : []
    const upstreamHeaders = resolveUpstreamHeaders(
      presetId ? getPresetUpstreamHeaders(presetId) : {},
      { sessionId: connectivityProbeSessionId() },
    )
    // Same resolution the proxy performs, so the probe reaches what production
    // would. Whether the *provider* needs local request handling is independent of
    // the protocol this particular model routes to.
    const providerFormat = resolveProviderApiFormat({ presetId, apiFormat: input.apiFormat })
    const modelApiRule = resolveModelApiRule(modelApiFormats, modelId)
    const format: ModelApiFormat = modelApiRule?.apiFormat ?? providerFormat
    const routeBase = resolveModelApiBaseUrl(base, modelApiRule)

    // ── Step 1: Basic connectivity ───────────────────────────
    // Directly call the upstream API to verify URL, key, and model.
    const step1 = await this.testConnectivity(routeBase, input.apiKey, modelId, format, authStrategy, networkSettings, input.requestCompatibility, upstreamHeaders)

    // If connectivity failed, no point running step 2
    if (!step1.success) {
      return { connectivity: step1 }
    }

    if (!providerNeedsProxy(providerFormat, input.supportsNestedToolResultMedia)) {
      return { connectivity: step1 }
    }

    // ── Step 2: Full proxy pipeline ──────────────────────────
    // Anthropic request → transform → upstream → transform back → validate
    const step2 = await this.testProxyPipeline(
      routeBase,
      input.apiKey,
      modelId,
      format,
      authStrategy,
      networkSettings,
      input.requestCompatibility,
      upstreamHeaders,
      shouldHoistNestedToolResultMedia({
        providerApiFormat: providerFormat,
        resolvedApiFormat: format,
        supportsNestedToolResultMedia: input.supportsNestedToolResultMedia,
      }),
    )

    return { connectivity: step1, proxy: step2 }
  }

  /**
   * Step 1: Direct upstream call to verify connectivity, auth, and model.
   *
   * Formats with an SSE endpoint are probed streaming and pass at the first
   * content delta (time to first token); the connection is then dropped. A
   * non-streamed probe waited for the whole reply, which a reasoning model or a
   * relay that forces thinking takes a long time to finish. A 200 alone is not
   * enough: relays often answer 200 and `message_start`, then report "no
   * channel" inside the stream.
   */
  private async testConnectivity(
    base: string,
    apiKey: string,
    modelId: string,
    format: ModelApiFormat,
    authStrategy: ProviderAuthStrategy,
    networkSettings: NetworkSettings,
    requestCompatibility?: RequestCompatibility,
    upstreamHeaders: Record<string, string> = {},
  ): Promise<ProviderTestStepResult> {
    const start = Date.now()
    const timeout = AbortSignal.timeout(CONNECTIVITY_PROBE_TIMEOUT_MS)
    const done = new AbortController()
    try {
      const { url, headers, body, serializedBody, stream } = await buildDirectTestRequest(
        base,
        apiKey,
        modelId,
        format,
        authStrategy,
        requestCompatibility,
        upstreamHeaders,
      )
      const proxyOptions = getNetworkProxyFetchOptions(networkSettings, url)
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: serializedBody ?? JSON.stringify(body),
        signal: AbortSignal.any([timeout, done.signal]),
        ...proxyOptions,
      })

      // Error responses, and gateways that ignore `stream: true`, answer with a JSON body.
      let resBody: Record<string, unknown> | null
      if (response.ok && stream) {
        const probeBody = await splitProbeBody(response)
        if ('stream' in probeBody) {
          const first = await readFirstStreamContent(probeBody.stream, stream)
          const latencyMs = Date.now() - start
          return first.ok
            ? { success: true, latencyMs, modelUsed: first.model || modelId, httpStatus: response.status }
            : { success: false, latencyMs, error: first.error, modelUsed: modelId, httpStatus: response.status }
        }
        resBody = parseProbeJson(probeBody.text) as Record<string, unknown> | null
      } else {
        resBody = await response.json().catch(() => null) as Record<string, unknown> | null
      }
      const latencyMs = Date.now() - start

      if (!response.ok) {
        let error = `HTTP ${response.status}`
        if (resBody?.error && typeof resBody.error === 'object') {
          error = ((resBody.error as Record<string, unknown>).message as string) || error
        } else if (typeof resBody?.message === 'string' && resBody.message) {
          error = resBody.message
        }
        return { success: false, latencyMs, error, modelUsed: modelId, httpStatus: response.status }
      }

      // Validate response structure
      const valid = validateResponseBody(resBody, format, base, modelId)
      if (!valid.ok) {
        return { success: false, latencyMs, error: valid.error, modelUsed: modelId, httpStatus: response.status }
      }

      return { success: true, latencyMs, modelUsed: valid.model || modelId, httpStatus: response.status }
    } catch (err: unknown) {
      const latencyMs = Date.now() - start
      if (timeout.aborted || isTimeoutError(err)) {
        return { success: false, latencyMs, error: `Request timed out (${CONNECTIVITY_PROBE_TIMEOUT_MS / 1000}s)`, modelUsed: modelId }
      }
      return { success: false, latencyMs, error: err instanceof Error ? err.message : String(err), modelUsed: modelId }
    } finally {
      // The probe has what it needs; do not let the upstream keep generating.
      done.abort()
    }
  }

  /** Step 2: Full proxy pipeline — Anthropic → transform → upstream → transform back → validate. */
  private async testProxyPipeline(
    base: string,
    apiKey: string,
    modelId: string,
    format: ModelApiFormat,
    authStrategy: ProviderAuthStrategy,
    networkSettings: NetworkSettings,
    requestCompatibility?: RequestCompatibility,
    upstreamHeaders: Record<string, string> = {},
    hoistNestedMedia = true,
  ): Promise<ProviderTestStepResult> {
    const start = Date.now()
    const timeout = AbortSignal.timeout(CONNECTIVITY_PROBE_TIMEOUT_MS)
    const done = new AbortController()
    // Same first-token rule as step 1 for the formats the proxy streams itself.
    const streamKind = probeStreamKind(format)
    try {
      // Build an Anthropic Messages API request (same shape as what CLI sends)
      const anthropicReq: AnthropicRequest = {
        model: modelId,
        max_tokens: 64,
        ...(streamKind ? { stream: true } : {}),
        messages: [{ role: 'user', content: 'Say "ok" and nothing else.' }],
      }

      let upstreamUrl: string
      let transformedBody: unknown
      let serializedBody: string | undefined
      let headers: Record<string, string>
      const isVertexAnthropic = format === 'google_vertex' && isVertexAnthropicTarget(base, modelId)
      if (format === 'openai_chat' || format === 'azure_openai') {
        const forceAzure = format === 'azure_openai'
        transformedBody = anthropicToOpenaiChat(anthropicReq, {
          requestCompatibility,
          budgetSource: 'explicit',
          protocol: format,
        })
        upstreamUrl = buildOpenaiEndpoint(base, 'chat/completions', { modelId, forceAzure })
        headers = {}
        applyUpstreamHeaders(headers, upstreamHeaders)
        headers['Content-Type'] = 'application/json'
        Object.assign(headers, buildOpenaiAuthHeaders({ url: upstreamUrl, apiKey, authStrategy, forceAzure }))
      } else if (format === 'openai_responses') {
        transformedBody = anthropicToOpenaiResponses(anthropicReq, { requestCompatibility, budgetSource: 'explicit' })
        upstreamUrl = buildOpenaiEndpoint(base, 'responses', { modelId })
        headers = {}
        applyUpstreamHeaders(headers, upstreamHeaders)
        headers['Content-Type'] = 'application/json'
        Object.assign(headers, buildOpenaiAuthHeaders({ url: upstreamUrl, apiKey, authStrategy }))
      } else if (isVertexAnthropic) {
        const prepared = hoistNestedMedia ? hoistToolResultMediaForCompatibility(anthropicReq) : anthropicReq
        const { model: _model, ...rest } = prepared
        transformedBody = { ...rest, anthropic_version: 'vertex-2023-10-16' }
        upstreamUrl = buildVertexAnthropicEndpoint(base, modelId, false)
        headers = {}
        applyUpstreamHeaders(headers, upstreamHeaders)
        applyUpstreamHeaders(headers, { 'Content-Type': 'application/json' })
        applyUpstreamHeaders(headers, buildVertexServiceTierHeaders(requestCompatibility?.serviceTier))
        applyUpstreamHeaders(headers, await resolveVertexAuthHeaders(apiKey, authStrategy, base))
      } else if (format === 'gemini' || format === 'google_vertex') {
        const isVertex = format === 'google_vertex' || isVertexEndpointUrl(base)
        transformedBody = anthropicToGemini(anthropicReq, {
          requestCompatibility,
          budgetSource: 'explicit',
          isVertex,
        })
        upstreamUrl = buildGeminiEndpoint(base, modelId, false, { isVertex })
        headers = {}
        applyUpstreamHeaders(headers, upstreamHeaders)
        applyUpstreamHeaders(headers, { 'Content-Type': 'application/json' })
        if (isVertex) {
          applyUpstreamHeaders(headers, buildVertexServiceTierHeaders(requestCompatibility?.serviceTier))
          applyUpstreamHeaders(headers, await resolveVertexAuthHeaders(apiKey, authStrategy, base))
        } else if (apiKey) {
          applyUpstreamHeaders(headers, { 'x-goog-api-key': apiKey })
        }
      } else if (format === 'bedrock_converse') {
        transformedBody = anthropicToBedrockConverse(anthropicReq, { requestCompatibility, budgetSource: 'explicit' })
        serializedBody = JSON.stringify(transformedBody)
        upstreamUrl = buildBedrockConverseEndpoint(base, modelId, false)
        const baseHeaders: Record<string, string> = {}
        applyUpstreamHeaders(baseHeaders, upstreamHeaders)
        baseHeaders['Content-Type'] = 'application/json'
        headers = await buildBedrockRequestHeaders({
          url: upstreamUrl,
          method: 'POST',
          body: serializedBody,
          rawCredential: apiKey,
          baseHeaders,
        })
      } else {
        transformedBody = hoistNestedMedia ? hoistToolResultMediaForCompatibility(anthropicReq) : anthropicReq
        upstreamUrl = `${normalizeAnthropicBaseUrl(base)}/v1/messages`
        headers = {
          ...applyUpstreamHeaders({}, upstreamHeaders),
          'Content-Type': 'application/json',
          'anthropic-version': '2023-06-01',
          ...buildAnthropicAuthHeaders(apiKey, authStrategy),
        }
      }
      const proxyOptions = getNetworkProxyFetchOptions(networkSettings, upstreamUrl)

      // Call upstream with transformed request
      const post = (payload: unknown, rawBody?: string) => fetch(upstreamUrl, {
        method: 'POST',
        headers,
        body: rawBody ?? JSON.stringify(payload),
        signal: AbortSignal.any([timeout, done.signal]),
        ...proxyOptions,
      })
      const response = await post(transformedBody, serializedBody)

      if (!response.ok) {
        const latencyMs = Date.now() - start
        const errText = await response.text().catch(() => '')
        return { success: false, latencyMs, modelUsed: modelId, httpStatus: response.status,
          error: `Upstream HTTP ${response.status}: ${errText.slice(0, 200)}` }
      }

      const probeBody = streamKind ? await splitProbeBody(response) : null
      if (probeBody && 'stream' in probeBody) {
        // Through the same stream converter the proxy uses, then judged on the
        // Anthropic events it emits, so a broken stream transform fails here too.
        const anthropicStream = format === 'openai_chat' || format === 'azure_openai'
          ? openaiChatStreamToAnthropic(probeBody.stream, modelId)
          : format === 'openai_responses'
            ? openaiResponsesStreamToAnthropic(probeBody.stream, modelId)
            : probeBody.stream
        const first = await readFirstStreamContent(anthropicStream, 'anthropic')
        const latencyMs = Date.now() - start
        return first.ok
          ? { success: true, latencyMs, modelUsed: first.model || modelId, httpStatus: response.status }
          : { success: false, latencyMs, modelUsed: modelId, httpStatus: response.status, error: first.error }
      }

      // Transform response back to Anthropic format
      // A JSON body that fails to parse throws here, as `response.json()` did.
      const responseBody = probeBody ? JSON.parse(probeBody.text) : await response.json()
      const anthropicRes = format === 'openai_chat' || format === 'azure_openai'
        ? openaiChatToAnthropic(responseBody, modelId)
        : format === 'openai_responses'
          ? openaiResponsesToAnthropic(responseBody, modelId)
          : format === 'bedrock_converse'
            ? bedrockConverseResponseToAnthropic(responseBody, modelId, response.headers.get('x-amzn-requestid') ?? undefined)
            : (format === 'gemini' || (format === 'google_vertex' && !isVertexAnthropic))
              ? await geminiResponseToAnthropic(responseBody, modelId, async (continuationToken) => {
                  const continued = await post({ ...(transformedBody as GeminiRequest), continuationToken })
                  if (!continued.ok) throw new Error(`Upstream HTTP ${continued.status} on continuation`)
                  return continued.json()
                })
              : responseBody

      const latencyMs = Date.now() - start

      // Validate the final Anthropic response
      if (anthropicRes.type !== 'message' || !Array.isArray(anthropicRes.content)) {
        return { success: false, latencyMs, modelUsed: modelId,
          error: 'Proxy transform produced invalid Anthropic response' }
      }

      return { success: true, latencyMs, modelUsed: anthropicRes.model || modelId, httpStatus: response.status }
    } catch (err: unknown) {
      const latencyMs = Date.now() - start
      if (timeout.aborted || isTimeoutError(err)) {
        return { success: false, latencyMs, error: `Proxy pipeline timed out (${CONNECTIVITY_PROBE_TIMEOUT_MS / 1000}s)`, modelUsed: modelId }
      }
      return { success: false, latencyMs, error: err instanceof Error ? err.message : String(err), modelUsed: modelId }
    } finally {
      done.abort()
    }
  }
}

// ─── Helpers ───────────────────────────────────────────────

/**
 * A connectivity probe needs a first token, not a whole turn. So it does not get
 * networkSettings' aiRequestTimeoutMs (the "wait for the first token" budget of a
 * real request, default 30 minutes) but 25s, which bounds the time to the first
 * content delta on streaming formats and the whole reply on the others. Applies
 * to each step of a test on its own.
 */
const CONNECTIVITY_PROBE_TIMEOUT_MS = 25_000

/** The SSE dialect a probe reads. */
type ProbeStreamKind = 'anthropic' | 'openai_chat' | 'openai_responses'

type FirstStreamContent = { ok: true; model?: string } | { ok: false; error: string }

type ProbeStreamStep = { model?: string; error?: string; content?: boolean }

/**
 * Formats probed streaming. Gemini, Vertex and Bedrock stream too, but through
 * other framings (`alt=sse`, AWS event-stream); they keep the non-streamed probe.
 */
function probeStreamKind(format: ModelApiFormat): ProbeStreamKind | null {
  if (format === 'anthropic') return 'anthropic'
  if (format === 'openai_chat' || format === 'azure_openai') return 'openai_chat'
  if (format === 'openai_responses') return 'openai_responses'
  return null
}

function isTimeoutError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'TimeoutError'
}

function isJsonResponse(response: Response): boolean {
  return (response.headers.get('content-type') ?? '').toLowerCase().includes('json')
}

function parseProbeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

/**
 * Tell a JSON reply from an SSE stream by the body itself: a gateway that ignores
 * `stream: true` may still label its JSON `text/plain`, and SSE never starts with
 * `{` or `[`. The bytes read to decide are replayed, so the stream loses nothing.
 */
async function splitProbeBody(response: Response): Promise<{ text: string } | { stream: ReadableStream<Uint8Array> }> {
  if (!response.body || isJsonResponse(response)) return { text: await response.text() }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const seen: Uint8Array[] = []
  let head = ''
  while (!head.trim()) {
    const { done, value } = await reader.read()
    if (done) break
    seen.push(value)
    head += decoder.decode(value, { stream: true })
  }
  const replay = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of seen) controller.enqueue(chunk)
    },
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
  return /^\s*[{[]/.test(head) ? { text: await new Response(replay).text() } : { stream: replay }
}

function probeRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function probeText(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function probeErrorMessage(value: unknown, fallback: string): string {
  return probeText(probeRecord(value)?.message) ?? probeText(value) ?? fallback
}

/**
 * What one SSE event says about the probe: the model it names, an error the
 * upstream reported in-stream, or whether it carries the first real content.
 * A role-only or empty delta, or an empty block start, is not content.
 */
function inspectProbeStreamEvent(
  kind: ProbeStreamKind,
  eventName: string,
  event: Record<string, unknown>,
): ProbeStreamStep {
  if (kind === 'anthropic') {
    const type = probeText(event.type) ?? eventName
    if (type === 'error' || (!probeText(event.type) && event.error)) {
      return { error: probeErrorMessage(event.error, 'Upstream reported an error in the stream') }
    }
    if (type === 'message_start') return { model: probeText(probeRecord(event.message)?.model) }
    if (type === 'content_block_start') {
      const block = probeRecord(event.content_block)
      return { content: Boolean(probeText(block?.text) ?? probeText(block?.thinking)) || block?.type === 'tool_use' }
    }
    if (type === 'content_block_delta') {
      const delta = probeRecord(event.delta)
      return { content: Boolean(probeText(delta?.text) ?? probeText(delta?.thinking) ?? probeText(delta?.partial_json)) }
    }
    return {}
  }
  if (kind === 'openai_chat') {
    if (event.error) return { error: probeErrorMessage(event.error, 'Upstream reported an error in the stream') }
    const choices = Array.isArray(event.choices) ? event.choices : []
    const content = choices.some((choice) => {
      const entry = probeRecord(choice)
      const delta = probeRecord(entry?.delta) ?? probeRecord(entry?.message)
      const toolCalls = delta?.tool_calls
      return Boolean(probeText(delta?.content) ?? probeText(delta?.reasoning_content) ?? probeText(delta?.reasoning))
        || (Array.isArray(toolCalls) && toolCalls.length > 0)
    })
    return { model: probeText(event.model), content }
  }
  const type = probeText(event.type) ?? eventName
  if (type === 'error') {
    return { error: probeText(event.message) ?? probeErrorMessage(event.error, 'Upstream reported an error in the stream') }
  }
  if (type === 'response.failed') {
    return { error: probeErrorMessage(probeRecord(event.response)?.error, 'Upstream response failed') }
  }
  if (type === 'response.created' || type === 'response.in_progress') {
    return { model: probeText(probeRecord(event.response)?.model) }
  }
  if (type.endsWith('.delta')) return { content: Boolean(probeText(event.delta)) }
  return {}
}

/**
 * Read an SSE stream only until the first content delta or an in-stream error,
 * then cancel it. The caller aborts the request as well, so the upstream stops
 * generating instead of finishing a reply nobody reads.
 */
async function readFirstStreamContent(
  stream: ReadableStream<Uint8Array>,
  kind: ProbeStreamKind,
): Promise<FirstStreamContent> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let eventName = ''
  let dataLines: string[] = []
  let model: string | undefined
  let ended = false

  const dispatch = (): FirstStreamContent | undefined => {
    const data = dataLines.join('\n')
    const name = eventName
    dataLines = []
    eventName = ''
    if (!data) return undefined
    if (data.trim() === '[DONE]') {
      ended = true
      return undefined
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(data)
    } catch {
      return undefined
    }
    const event = probeRecord(parsed)
    if (!event) return undefined
    const step = inspectProbeStreamEvent(kind, name, event)
    if (step.model) model = step.model
    if (step.error) return { ok: false, error: step.error }
    if (step.content) return { ok: true, model }
    return undefined
  }

  try {
    while (!ended) {
      const { done, value } = await reader.read()
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      const lines = buffer.split(/\r?\n/)
      buffer = done ? '' : lines.pop() ?? ''
      if (done) lines.push('')
      for (const line of lines) {
        if (line === '') {
          const verdict = dispatch()
          if (verdict) return verdict
          if (ended) break
        } else if (line.startsWith('event:')) {
          eventName = line.slice(6).trim()
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''))
        }
      }
      if (done) break
    }
    return { ok: false, error: 'Stream ended before any content: the upstream accepted the request but sent no output' }
  } finally {
    reader.cancel().catch(() => {})
  }
}

/**
 * A connectivity probe is not part of a conversation, but gateways that bind the
 * wire format to the path (OpenCode Go) reject a request carrying no session id.
 * Probes get a fresh one so the test sends the same header shape production does.
 */
function connectivityProbeSessionId(): string {
  const random = globalThis.crypto?.randomUUID?.()
  return random ? `cc-haha-probe-${random}` : 'cc-haha-probe'
}

async function buildDirectTestRequest(
  base: string,
  apiKey: string,
  modelId: string,
  format: ModelApiFormat,
  authStrategy: ProviderAuthStrategy,
  requestCompatibility?: RequestCompatibility,
  upstreamHeaders: Record<string, string> = {},
): Promise<{ url: string; headers: Record<string, string>; body: Record<string, unknown>; serializedBody?: string; stream?: ProbeStreamKind }> {
  const prompt = 'Say "ok" and nothing else.'
  const outputBudget = format !== 'anthropic'
    ? resolveRequestCompatibility({ model: modelId, max_tokens: 16, messages: [] }, {
        protocol: format,
        requestCompatibility,
        budgetSource: 'explicit',
      }).outputBudget
    : undefined
  const budgetParams = outputBudget && outputBudget.field !== 'omit' && outputBudget.effective !== undefined
    ? { [outputBudget.field]: outputBudget.effective }
    : {}

  // Preset-declared headers first, so the credential and the framing headers added
  // below always win over them.
  const baseHeaders = applyUpstreamHeaders<Record<string, string>>({}, upstreamHeaders)
  baseHeaders['Content-Type'] = 'application/json'

  if (format === 'openai_chat' || format === 'azure_openai') {
    const forceAzure = format === 'azure_openai'
    const url = buildOpenaiEndpoint(base, 'chat/completions', { modelId, forceAzure })
    return {
      url,
      headers: {
        ...baseHeaders,
        ...buildOpenaiAuthHeaders({ url, apiKey, authStrategy, forceAzure }),
      },
      body: { model: modelId, ...budgetParams, stream: true, messages: [{ role: 'user', content: prompt }] },
      stream: 'openai_chat',
    }
  }
  if (format === 'openai_responses') {
    const url = buildOpenaiEndpoint(base, 'responses', { modelId })
    return {
      url,
      headers: {
        ...baseHeaders,
        ...buildOpenaiAuthHeaders({ url, apiKey, authStrategy }),
      },
      body: { model: modelId, ...budgetParams, stream: true, input: [{ type: 'message', role: 'user', content: prompt }] },
      stream: 'openai_responses',
    }
  }
  if (format === 'google_vertex' && isVertexAnthropicTarget(base, modelId)) {
    const url = buildVertexAnthropicEndpoint(base, modelId, false)
    const headers: Record<string, string> = { ...baseHeaders }
    applyUpstreamHeaders(headers, buildVertexServiceTierHeaders(requestCompatibility?.serviceTier))
    applyUpstreamHeaders(headers, await resolveVertexAuthHeaders(apiKey, authStrategy, base))
    return {
      url,
      headers,
      body: {
        anthropic_version: 'vertex-2023-10-16',
        max_tokens: 16,
        messages: [{ role: 'user', content: prompt }],
      },
    }
  }
  if (format === 'gemini' || format === 'google_vertex') {
    const isVertex = format === 'google_vertex' || isVertexEndpointUrl(base)
    const url = buildGeminiEndpoint(base, modelId, false, { isVertex })
    const headers: Record<string, string> = { ...baseHeaders }
    if (isVertex) {
      applyUpstreamHeaders(headers, buildVertexServiceTierHeaders(requestCompatibility?.serviceTier))
      applyUpstreamHeaders(headers, await resolveVertexAuthHeaders(apiKey, authStrategy, base))
    } else if (apiKey) {
      applyUpstreamHeaders(headers, { 'x-goog-api-key': apiKey })
    }
    return {
      url,
      headers,
      body: {
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        ...(outputBudget?.effective !== undefined && outputBudget.field !== 'omit'
          ? { generationConfig: { maxOutputTokens: outputBudget.effective } }
          : {}),
      },
    }
  }
  if (format === 'bedrock_converse') {
    const url = buildBedrockConverseEndpoint(base, modelId, false)
    const body: Record<string, unknown> = {
      messages: [{ role: 'user', content: [{ text: prompt }] }],
      ...(outputBudget?.effective !== undefined && outputBudget.field !== 'omit'
        ? { inferenceConfig: { maxTokens: outputBudget.effective } }
        : {}),
    }
    const serializedBody = JSON.stringify(body)
    const headers = await buildBedrockRequestHeaders({
      url,
      method: 'POST',
      body: serializedBody,
      rawCredential: apiKey,
      baseHeaders,
    })
    return { url, headers, body, serializedBody }
  }
  // anthropic
  return {
    url: `${normalizeAnthropicBaseUrl(base)}/v1/messages`,
    headers: {
      ...baseHeaders,
      'anthropic-version': '2023-06-01',
      ...buildAnthropicAuthHeaders(apiKey, authStrategy),
    },
    body: { model: modelId, max_tokens: 16, stream: true, messages: [{ role: 'user', content: prompt }] },
    stream: 'anthropic',
  }
}

function buildAnthropicAuthHeaders(apiKey: string, authStrategy: ProviderAuthStrategy): Record<string, string> {
  switch (authStrategy) {
    case 'api_key':
      return { 'x-api-key': apiKey }
    case 'auth_token':
    case 'auth_token_empty_api_key':
      return { Authorization: `Bearer ${apiKey}` }
    case 'dual_same_token':
      return { 'x-api-key': apiKey, Authorization: `Bearer ${apiKey}` }
    case 'dual_dummy':
      return { 'x-api-key': 'dummy', Authorization: 'Bearer dummy' }
  }
}

function validateResponseBody(
  body: Record<string, unknown> | null,
  format: ModelApiFormat,
  baseUrl = '',
  modelId = '',
): { ok: true; model?: string } | { ok: false; error: string } {
  if (!body) return { ok: false, error: 'Empty response — not a valid API endpoint' }
  if (body.error && typeof body.error === 'object') {
    return { ok: false, error: ((body.error as Record<string, unknown>).message as string) || 'Error in response body' }
  }

  if (format === 'openai_chat' || format === 'azure_openai') {
    if (!Array.isArray(body.choices) || body.choices.length === 0) {
      return { ok: false, error: 'Response missing choices — not a valid Chat Completions endpoint' }
    }
    return { ok: true, model: (body.model as string) || undefined }
  }
  if (format === 'openai_responses') {
    if (!Array.isArray(body.output)) {
      return { ok: false, error: 'Response missing output — not a valid Responses API endpoint' }
    }
    return { ok: true, model: (body.model as string) || undefined }
  }
  if (format === 'bedrock_converse') {
    const output = body.output && typeof body.output === 'object' && !Array.isArray(body.output)
      ? body.output as Record<string, unknown>
      : null
    const message = output?.message && typeof output.message === 'object' && !Array.isArray(output.message)
      ? output.message as Record<string, unknown>
      : null
    if (!message || !Array.isArray(message.content)) {
      return { ok: false, error: 'Response missing output.message.content — not a valid AWS Bedrock Converse endpoint' }
    }
    return { ok: true, model: modelId || undefined }
  }
  if (format === 'gemini' || (format === 'google_vertex' && !isVertexAnthropicTarget(baseUrl, modelId))) {
    const payload = body.candidates === undefined && body.response && typeof body.response === 'object' && !Array.isArray(body.response)
      ? body.response as Record<string, unknown>
      : body
    if (!Array.isArray(payload.candidates)) {
      return { ok: false, error: 'Response missing candidates — not a valid Gemini generateContent endpoint' }
    }
    return { ok: true, model: (payload.modelVersion as string) || undefined }
  }
  // anthropic (including Vertex Anthropic rawPredict)
  if (body.type !== 'message' || !Array.isArray(body.content)) {
    return { ok: false, error: 'Not a valid Anthropic Messages endpoint' }
  }
  return { ok: true, model: (body.model as string) || undefined }
}
