// desktop/src/stores/providerStore.ts

import { create } from 'zustand'
import { modelsApi } from '../api/models'
import { providersApi } from '../api/providers'
import { useChatStore } from './chatStore'
import { isMagpieProvider, useMagpieStore } from './magpieStore'
import { useSessionRuntimeStore } from './sessionRuntimeStore'
import { useSettingsStore } from './settingsStore'
import {
  BUILT_IN_PROVIDER_IDS,
  CLAUDE_OFFICIAL_PROVIDER_ID,
  OPENAI_OFFICIAL_PROVIDER_ID,
} from '../constants/openaiOfficialProvider'
import {
  GROK_OFFICIAL_PROVIDER_ID,
} from '../constants/grokOfficialProvider'
import {
  DEEPSEEK_ACCOUNT_MODEL_MAPPING,
  DEEPSEEK_ACCOUNT_PROVIDER_ID,
} from '../constants/deepseekAccountProvider'
import {
  ANTIGRAVITY_CLI_CHANGELOG_URL,
  compareAntigravitySemver,
} from '../constants/antigravityAcp'
import { BUNDLED_PROVIDER_PRESETS } from '../config/providerPresets'
import {
  clearAntigravityCachedCatalog,
  readAntigravityCachedCatalog,
  readAntigravityEnabled,
  writeAntigravityCachedCatalog,
  writeAntigravityEnabled,
} from '../lib/antigravityPreferences'
import { resolveProviderRuntimeModelId, resolveProviderSlotModelId } from '../lib/runtimeSelection'
import type {
  AntigravityStatus,
  AntigravityUpdateCheckResult,
  AntigravityUpdateResult,
  SavedProvider,
  ModelMapping,
  CreateProviderInput,
  UpdateProviderInput,
  TestProviderConfigInput,
  ProviderTestResult,
  CcSwitchScanResult,
  CcSwitchImportResult,
  ProviderModelsInput,
  ProviderModelsResult,
} from '../types/provider'
import type { ProviderPreset } from '../types/providerPreset'
import type { RuntimeSelection } from '../types/runtime'
import type { ModelInfo } from '../types/settings'

type ProviderStore = {
  providers: SavedProvider[]
  providerOrder: string[]
  activeId: string | null
  /** The built-in DeepSeek account's saved alias mapping (defaults until loaded). */
  deepSeekAccountModels: ModelMapping
  /** Per-official-provider account model catalogs, independent of which provider is active. */
  officialCatalogs: Partial<Record<string, ModelInfo[]>>
  /** Local Antigravity ACP runtime status discovered by the server. */
  antigravity: AntigravityStatus | undefined
  /** Whether a live Antigravity ACP model discovery request is currently in flight. */
  antigravityDiscovering: boolean
  /** Latest Antigravity CLI version probe result from the server. */
  antigravityUpdateCheck: AntigravityUpdateCheckResult | null
  /** Whether `agy update` is currently running on the server. */
  antigravityUpdating: boolean
  /** Whether Antigravity ACP logout is currently running. */
  antigravityLoggingOut: boolean
  /** User toggle to show/hide Antigravity in the new-session engine switcher. */
  antigravityEnabled: boolean
  hasLoadedProviders: boolean
  presets: ProviderPreset[]
  isLoading: boolean
  error: string | null

  fetchProviders: () => Promise<void>
  syncExternalChanges: () => Promise<boolean>
  setOfficialCatalog: (providerId: string, models: ModelInfo[]) => void
  fetchOfficialCatalog: (providerId: string, options?: { forceRefresh?: boolean }) => Promise<ModelInfo[]>
  clearOfficialCatalog: (providerId: string) => void
  discoverAntigravity: (options?: { force?: boolean }) => Promise<AntigravityStatus | undefined>
  checkAntigravityUpdate: (options?: { force?: boolean }) => Promise<AntigravityUpdateCheckResult | null>
  updateAntigravityCli: () => Promise<AntigravityUpdateResult>
  logoutAntigravity: () => Promise<AntigravityStatus>
  applyAntigravityStatus: (status: AntigravityStatus) => void
  setAntigravityEnabled: (enabled: boolean) => void
  createProvider: (input: CreateProviderInput) => Promise<SavedProvider>
  updateProvider: (id: string, input: UpdateProviderInput) => Promise<SavedProvider>
  deleteProvider: (id: string) => Promise<void>
  reorderProviders: (orderedIds: string[]) => Promise<void>
  activateProvider: (id: string) => Promise<void>
  activateOfficial: () => Promise<void>
  testProvider: (id: string, overrides?: { modelId?: string }) => Promise<ProviderTestResult>
  testConfig: (input: TestProviderConfigInput) => Promise<ProviderTestResult>
  scanCcSwitch: () => Promise<CcSwitchScanResult>
  importCcSwitch: (sourceIds: string[]) => Promise<CcSwitchImportResult>
  fetchModels: (input: ProviderModelsInput) => Promise<ProviderModelsResult>
}

function defaultProviderOrder(providers: SavedProvider[]): string[] {
  return [
    ...providers.map((provider) => provider.id),
    ...BUILT_IN_PROVIDER_IDS,
  ]
}

function normalizeProviderOrder(providerOrder: string[] | undefined, providers: SavedProvider[]): string[] {
  const knownIds = new Set<string>(defaultProviderOrder(providers))
  const source = providerOrder && providerOrder.length > 0
    ? providerOrder
    : defaultProviderOrder(providers)
  const seen = new Set<string>()
  const order: string[] = []

  for (const id of source) {
    if (!knownIds.has(id) || seen.has(id)) continue
    seen.add(id)
    order.push(id)
  }

  for (const id of defaultProviderOrder(providers)) {
    if (seen.has(id)) continue
    seen.add(id)
    order.push(id)
  }

  return order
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

function sortSavedProvidersByOrder(providers: SavedProvider[], providerOrder: string[]): SavedProvider[] {
  const byId = new Map(providers.map((provider) => [provider.id, provider]))
  return providerOrder
    .map((id) => byId.get(id))
    .filter((provider): provider is SavedProvider => provider !== undefined)
}

function mergeSavedOrderIntoProviderOrder(providerOrder: string[], savedOrder: string[]): string[] {
  const savedSet = new Set(savedOrder)
  const queue = [...savedOrder]
  return providerOrder.map((id) => {
    if (!savedSet.has(id)) return id
    return queue.shift() ?? id
  })
}

function providerModelIds(provider: SavedProvider): Set<string> {
  const ids = new Set(
    (Object.keys(provider.models) as Array<keyof SavedProvider['models']>)
      .map((slot) => resolveProviderSlotModelId(provider, slot))
      .filter(Boolean),
  )
  if (isMagpieProvider(provider)) {
    for (const [rawId, contextWindow] of Object.entries(provider.modelContextWindows ?? {})) {
      if (!rawId) continue
      ids.add(rawId)
      if (/claude/i.test(rawId) && contextWindow >= 1_000_000) {
        ids.add(`${rawId}[1m]`)
      }
    }
    for (const rawId of Object.keys(provider.modelMaxOutputTokens ?? {})) {
      if (rawId) ids.add(rawId)
    }
    for (const model of useMagpieStore.getState().state?.models ?? []) {
      if (model.id) ids.add(model.id)
      if (model.runtimeId) ids.add(model.runtimeId)
    }
  }
  return ids
}

function resolveRuntimeRefreshSelection(
  provider: SavedProvider,
  activeId: string | null,
  currentSelection: RuntimeSelection | undefined,
): RuntimeSelection | null {
  if (currentSelection?.providerId === provider.id) {
    const modelIds = providerModelIds(provider)
    const modelId = resolveProviderRuntimeModelId(provider, currentSelection.modelId)
    // Magpie serves a dynamic /v1/models catalog beyond the four slot mappings.
    // While the live catalog has not been fetched yet (e.g. cold start), keep
    // any non-empty Magpie modelId rather than resetting it back to `main`.
    const preserveUnloadedMagpieModel =
      isMagpieProvider(provider) &&
      Boolean(modelId) &&
      !useMagpieStore.getState().state?.models
    return {
      providerId: provider.id,
      modelId: modelIds.has(modelId) || preserveUnloadedMagpieModel
        ? modelId
        : resolveProviderSlotModelId(provider, 'main'),
      ...(currentSelection.effortLevel ? { effortLevel: currentSelection.effortLevel } : {}),
    }
  }

  if (!currentSelection && activeId === provider.id) {
    return {
      providerId: provider.id,
      modelId: resolveProviderSlotModelId(provider, 'main'),
    }
  }

  return null
}

function refreshSessionsForProvider(provider: SavedProvider, activeId: string | null, onlyChanged = false) {
  const chatStore = useChatStore.getState()
  const runtimeStore = useSessionRuntimeStore.getState()

  const sessionIds = new Set([...Object.keys(chatStore.sessions), ...Object.keys(runtimeStore.selections)])
  for (const sessionId of sessionIds) {
    const session = chatStore.sessions[sessionId]
    // Do not replace a running turn. Its next send reconciles the stored model
    // against the current provider before submitting the prompt.
    if (session && session.chatState !== 'idle') continue
    const currentSelection = runtimeStore.selections[sessionId]
    if (!currentSelection && session?.connectionState !== 'connected') continue

    const selection = resolveRuntimeRefreshSelection(
      provider,
      activeId,
      currentSelection,
    )
    if (!selection) continue
    if (onlyChanged && (!currentSelection || currentSelection.modelId === selection.modelId)) continue

    runtimeStore.setSelection(sessionId, selection)
    if (session?.connectionState === 'connected') {
      chatStore.setSessionRuntime(sessionId, selection)
    }
  }
}

let inFlightAntigravityDiscovery: Promise<AntigravityStatus | undefined> | null = null
let antigravityDiscoverySeq = 0
let inFlightAntigravityUpdateCheck: Promise<AntigravityUpdateCheckResult | null> | null = null
let inFlightExternalSync: Promise<boolean> | null = null
const inFlightOfficialCatalogs = new Map<string, Promise<ModelInfo[]>>()
const officialCatalogVersions = new Map<string, number>()

function bumpOfficialCatalogVersion(providerId: string): number {
  const next = (officialCatalogVersions.get(providerId) ?? 0) + 1
  officialCatalogVersions.set(providerId, next)
  return next
}

function hydrateAntigravityWithCache(status: AntigravityStatus | undefined): AntigravityStatus | undefined {
  if (!status) return undefined
  if (status.status === 'ready' && status.models.length > 0) {
    writeAntigravityCachedCatalog({
      models: status.models,
      currentModelId: status.currentModelId,
      currentEffortLevel: status.currentEffortLevel,
      version: status.version,
    })
    return status
  }
  if (status.status === 'not_installed' || status.status === 'login_required') {
    clearAntigravityCachedCatalog()
    return status
  }
  if (status.status === 'unchecked' && status.models.length === 0) {
    const cached = readAntigravityCachedCatalog()
    if (cached) {
      return {
        ...status,
        models: cached.models,
        ...(cached.currentModelId && !status.currentModelId ? { currentModelId: cached.currentModelId } : {}),
        ...(cached.currentEffortLevel && !status.currentEffortLevel ? { currentEffortLevel: cached.currentEffortLevel } : {}),
        ...(cached.version && !status.version ? { version: cached.version } : {}),
      }
    }
  }
  return status
}

export const useProviderStore = create<ProviderStore>((set, get) => ({
  providers: [],
  providerOrder: [...BUILT_IN_PROVIDER_IDS],
  activeId: null,
  deepSeekAccountModels: DEEPSEEK_ACCOUNT_MODEL_MAPPING,
  officialCatalogs: {},
  antigravity: undefined,
  antigravityDiscovering: false,
  antigravityUpdateCheck: null,
  antigravityUpdating: false,
  antigravityLoggingOut: false,
  antigravityEnabled: readAntigravityEnabled(),
  hasLoadedProviders: false,
  presets: BUNDLED_PROVIDER_PRESETS,
  isLoading: false,
  error: null,

  fetchProviders: async () => {
    set({ isLoading: true, error: null })
    try {
      const firstLoad = !get().hasLoadedProviders
      const previousAntigravity = get().antigravity
      const { providers, activeId, providerOrder, deepSeekAccountModels, antigravity } = await providersApi.list()
      const hydratedAntigravity = hydrateAntigravityWithCache(antigravity)
      const shouldUpdateAntigravity = get().antigravity === previousAntigravity && hydratedAntigravity !== undefined
      set({
        providers,
        providerOrder: normalizeProviderOrder(providerOrder, providers),
        activeId,
        ...(deepSeekAccountModels && { deepSeekAccountModels }),
        // A list request started before discovery must not erase its result.
        ...(shouldUpdateAntigravity ? { antigravity: hydratedAntigravity } : {}),
        hasLoadedProviders: true,
        isLoading: false,
      })
      if (firstLoad) {
        for (const provider of providers) refreshSessionsForProvider(provider, activeId, true)
      }
      if (
        shouldUpdateAntigravity &&
        hydratedAntigravity?.status === 'unchecked' &&
        get().antigravityEnabled &&
        typeof providersApi.discoverAntigravity === 'function'
      ) {
        // Warm up the live ACP model list in the background on startup so switching
        // to Antigravity and opening ModelSelector shows all models immediately.
        void get().discoverAntigravity().catch(() => {})
      }
    } catch (err) {
      set({
        isLoading: false,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  },

  syncExternalChanges: async () => {
    if (inFlightExternalSync) return inFlightExternalSync
    inFlightExternalSync = (async () => {
      try {
        if (typeof providersApi.list !== 'function') return false
        const prev = get()
        const response = await providersApi.list()
        if (!response || !Array.isArray(response.providers)) return false
        const { providers, activeId, providerOrder, deepSeekAccountModels, antigravity } = response
        const nextOrder = normalizeProviderOrder(providerOrder, providers)
        const prevActive = prev.providers.find((provider) => provider.id === prev.activeId)
        const nextActive = providers.find((provider) => provider.id === activeId)
        const changed =
          prev.activeId !== activeId ||
          prevActive?.models.main !== nextActive?.models.main ||
          prevActive?.baseUrl !== nextActive?.baseUrl ||
          prev.providers.length !== providers.length ||
          prev.providers.some((provider, index) => {
            const other = providers[index]
            return (
              !other ||
              other.id !== provider.id ||
              other.models.main !== provider.models.main ||
              other.baseUrl !== provider.baseUrl
            )
          })
        const hydratedAntigravity = hydrateAntigravityWithCache(antigravity)
        const shouldUpdateAntigravity = get().antigravity === prev.antigravity && hydratedAntigravity !== undefined
        set({
          providers,
          providerOrder: nextOrder,
          activeId,
          ...(deepSeekAccountModels && { deepSeekAccountModels }),
          ...(shouldUpdateAntigravity ? { antigravity: hydratedAntigravity } : {}),
          hasLoadedProviders: true,
        })
        if (
          shouldUpdateAntigravity &&
          hydratedAntigravity?.status === 'unchecked' &&
          get().antigravityEnabled &&
          typeof providersApi.discoverAntigravity === 'function'
        ) {
          void get().discoverAntigravity().catch(() => {})
        }
        if (changed) {
          const settingsStore = useSettingsStore.getState()
          if (typeof settingsStore.refreshModelState === 'function') {
            await settingsStore.refreshModelState()
          }
          if (providers.some(isMagpieProvider)) {
            void useMagpieStore.getState().refresh()
          }
        }
        return changed
      } catch {
        return false
      } finally {
        inFlightExternalSync = null
      }
    })()
    return inFlightExternalSync
  },

  setOfficialCatalog: (providerId, models) => {
    if (!models.length) return
    bumpOfficialCatalogVersion(providerId)
    set((state) => ({
      officialCatalogs: {
        ...state.officialCatalogs,
        [providerId]: models,
      },
    }))
  },

  clearOfficialCatalog: (providerId) => {
    bumpOfficialCatalogVersion(providerId)
    inFlightOfficialCatalogs.delete(providerId)
    set((state) => {
      if (!(providerId in state.officialCatalogs)) return state
      const { [providerId]: _removed, ...rest } = state.officialCatalogs
      return { officialCatalogs: rest }
    })
  },

  fetchOfficialCatalog: async (providerId, options) => {
    if (!options?.forceRefresh) {
      const existing = inFlightOfficialCatalogs.get(providerId)
      if (existing) return existing
    }
    const version = officialCatalogVersions.get(providerId) ?? 0
    const promise = (async () => {
      const { models, fallback } = options
        ? await modelsApi.catalog(providerId, options)
        : await modelsApi.catalog(providerId)
      if (models.length > 0 && !fallback && (officialCatalogVersions.get(providerId) ?? 0) === version) {
        set((state) => ({
          officialCatalogs: {
            ...state.officialCatalogs,
            [providerId]: models,
          },
        }))
      }
      return models
    })()
    inFlightOfficialCatalogs.set(providerId, promise)
    const clearInFlight = () => {
      if (inFlightOfficialCatalogs.get(providerId) === promise) {
        inFlightOfficialCatalogs.delete(providerId)
      }
    }
    promise.then(clearInFlight, clearInFlight)
    return promise
  },

  discoverAntigravity: async (options) => {
    if (!options?.force && inFlightAntigravityDiscovery) return inFlightAntigravityDiscovery
    const seq = ++antigravityDiscoverySeq
    set({ antigravityDiscovering: true })
    const promise = (async () => {
      try {
        const response = options?.force
          ? await providersApi.discoverAntigravity({ force: true })
          : await providersApi.discoverAntigravity()
        const antigravity = hydrateAntigravityWithCache(response.antigravity)
        if (seq === antigravityDiscoverySeq) {
          set({ antigravity, antigravityDiscovering: false })
        }
        return antigravity
      } catch (error) {
        if (seq === antigravityDiscoverySeq) {
          set({ antigravityDiscovering: false })
        }
        throw error
      }
    })()
    inFlightAntigravityDiscovery = promise
    const clearInFlight = () => {
      if (inFlightAntigravityDiscovery === promise) {
        inFlightAntigravityDiscovery = null
      }
    }
    promise.then(clearInFlight, clearInFlight)
    return promise
  },

  checkAntigravityUpdate: async (options) => {
    if (typeof providersApi.checkAntigravityUpdate !== 'function') return null
    if (!options?.force && inFlightAntigravityUpdateCheck) return inFlightAntigravityUpdateCheck
    const promise = (async () => {
      try {
        const response = await providersApi.checkAntigravityUpdate(options)
        const updateCheck = response.updateCheck
        set((state) => {
          const shouldSyncVersion = Boolean(
            updateCheck.currentVersion &&
            state.antigravity &&
            (!state.antigravity.version || compareAntigravitySemver(updateCheck.currentVersion, state.antigravity.version) > 0),
          )
          return {
            antigravityUpdateCheck: updateCheck,
            ...(shouldSyncVersion && state.antigravity
              ? { antigravity: { ...state.antigravity, version: updateCheck.currentVersion } }
              : {}),
          }
        })
        return updateCheck
      } catch {
        return null
      }
    })()
    if (!options?.force) {
      inFlightAntigravityUpdateCheck = promise
      const clearInFlight = () => {
        if (inFlightAntigravityUpdateCheck === promise) {
          inFlightAntigravityUpdateCheck = null
        }
      }
      promise.then(clearInFlight, clearInFlight)
    }
    return promise
  },

  updateAntigravityCli: async () => {
    set({ antigravityUpdating: true })
    try {
      const result = await providersApi.updateAntigravityCli()
      const antigravity = hydrateAntigravityWithCache(result.antigravity)
      set((state) => {
        const knownLatest = state.antigravityUpdateCheck?.latestVersion
        const version = result.currentVersion ?? antigravity?.version
        const nextUpdateCheck = version
          ? {
            status: (knownLatest && compareAntigravitySemver(version, knownLatest) < 0
              ? 'update_available'
              : 'up_to_date') as 'update_available' | 'up_to_date',
            currentVersion: version,
            latestVersion: knownLatest ?? version,
            checkedAt: new Date().toISOString(),
            changelogUrl: state.antigravityUpdateCheck?.changelogUrl ?? ANTIGRAVITY_CLI_CHANGELOG_URL,
          }
          : state.antigravityUpdateCheck
        return {
          antigravityUpdating: false,
          ...(antigravity ? { antigravity } : {}),
          ...(result.ok || (version && knownLatest) ? { antigravityUpdateCheck: nextUpdateCheck } : {}),
        }
      })
      return result
    } catch (error) {
      set({ antigravityUpdating: false })
      throw error
    }
  },

  logoutAntigravity: async () => {
    set({ antigravityLoggingOut: true })
    try {
      const response = await providersApi.logoutAntigravity()
      const antigravity = hydrateAntigravityWithCache(response.antigravity) ?? response.antigravity
      set({ antigravity, antigravityLoggingOut: false })
      return antigravity
    } catch (error) {
      set({ antigravityLoggingOut: false })
      throw error
    }
  },

  applyAntigravityStatus: (status) => {
    const antigravity = hydrateAntigravityWithCache(status) ?? status
    set({ antigravity })
  },

  setAntigravityEnabled: (enabled) => {
    writeAntigravityEnabled(enabled)
    set({ antigravityEnabled: enabled })
  },

  createProvider: async (input) => {
    const { provider } = await providersApi.create(input)
    await get().fetchProviders()
    return provider
  },

  updateProvider: async (id, input) => {
    const previousMainModelId = get().providers.find((provider) => provider.id === id)?.models.main.trim()
    const { provider } = await providersApi.update(id, input)
    await get().fetchProviders()
    const activeId = get().activeId
    if (activeId === provider.id && input.models !== undefined) {
      const mainModelId = provider.models.main.trim()
      if (mainModelId && previousMainModelId !== undefined && mainModelId !== previousMainModelId) {
        const settings = useSettingsStore.getState()
        await settings.setModel(mainModelId)
        await settings.fetchAll()
      }
    }
    refreshSessionsForProvider(provider, activeId)
    return provider
  },

  deleteProvider: async (id) => {
    await providersApi.delete(id)
    await get().fetchProviders()
  },

  reorderProviders: async (orderedIds) => {
    const previous = get().providers
    const previousOrder = normalizeProviderOrder(get().providerOrder, previous)
    const savedIds = previous.map((provider) => provider.id)
    const nextOrder = isPermutation(orderedIds, previousOrder)
      ? orderedIds
      : isPermutation(orderedIds, savedIds)
        ? mergeSavedOrderIntoProviderOrder(previousOrder, orderedIds)
        : null

    if (!nextOrder) {
      await get().fetchProviders()
      return
    }

    // Optimistically reorder locally so the drag feels instant.
    set({
      providers: sortSavedProvidersByOrder(previous, nextOrder),
      providerOrder: nextOrder,
    })
    try {
      const { providers, providerOrder } = await providersApi.reorder(orderedIds)
      set({
        providers,
        providerOrder: normalizeProviderOrder(providerOrder, providers),
      })
    } catch (err) {
      // Roll back to the server's last-known truth if persistence fails.
      set({
        providers: previous,
        providerOrder: previousOrder,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  },

  activateProvider: async (id) => {
    await providersApi.activate(id)
    await get().fetchProviders()
    // 更新默认 provider 时，同步刷新默认 model，避免 settings.json 里残留
    // 旧 provider 的 model id 导致默认选择指向不存在的模型。
    const settings = useSettingsStore.getState()
    if (
      id === OPENAI_OFFICIAL_PROVIDER_ID ||
      id === GROK_OFFICIAL_PROVIDER_ID ||
      id === DEEPSEEK_ACCOUNT_PROVIDER_ID
    ) {
      const { models } = await providersApi.getOfficialModels(id)
      await settings.setModel(models.main)
      await settings.fetchAll()
      return
    }

    const provider = get().providers.find((p) => p.id === id)
    if (!provider) return
    await settings.setModel(provider.models.main)
    await settings.fetchAll()
  },

  activateOfficial: async () => {
    await providersApi.activateOfficial()
    await get().fetchProviders()
    // 切回官方默认时同样重置 currentModel，避免残留第三方 model id。
    const settings = useSettingsStore.getState()
    const { models } = await providersApi.getOfficialModels(CLAUDE_OFFICIAL_PROVIDER_ID)
    await settings.setModel(models.main)
    await settings.fetchAll()
  },

  testProvider: async (id, overrides?) => {
    const { result } = await providersApi.test(id, overrides)
    return result
  },

  testConfig: async (input) => {
    const { result } = await providersApi.testConfig(input)
    return result
  },

  scanCcSwitch: async () => {
    return providersApi.scanCcSwitch()
  },

  importCcSwitch: async (sourceIds) => {
    const result = await providersApi.importCcSwitch(sourceIds)
    // Imported providers only reach the list through the shared refresh path,
    // so the order and the active id stay whatever the server decided.
    if (result.imported.length > 0) {
      await get().fetchProviders()
    }
    return result
  },

  fetchModels: async (input) => {
    return providersApi.fetchModels(input)
  },
}))
