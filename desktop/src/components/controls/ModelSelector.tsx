import { MODEL_SLOTS, type ModelSlot } from '@/lib/providerModelContext'
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, Check, ChevronDown, Network, Zap } from 'lucide-react'
import {
  COMPOSER_MENU_ITEM,
  COMPOSER_MENU_ITEM_ACTIVE,
  COMPOSER_MENU_SECTION,
} from '@/components/chat/composerMenuStyles'
import { getBundledPresetReasoningProviderKind } from '../../config/providerPresets'
import { OFFICIAL_MODELS } from '../../constants/modelCatalog'
import {
  ANTIGRAVITY_ACP_DEFAULT_EFFORTS,
  ANTIGRAVITY_ACP_DEFAULT_MODEL_ID,
  ANTIGRAVITY_ACP_LOGIN_COMMAND,
  ANTIGRAVITY_ACP_PROVIDER_ID,
  isAntigravityOrchestratorModelId,
  parseAntigravityOrchestratorVariantLabel,
} from '../../constants/antigravityAcp'
import {
  CLAUDE_OFFICIAL_PROVIDER_ID,
  OPENAI_OFFICIAL_MODELS,
  OPENAI_OFFICIAL_PROVIDER_ID,
} from '../../constants/openaiOfficialProvider'
import { readAntigravityLastSelection, writeAntigravityLastSelection } from '../../lib/antigravityPreferences'
import { isSideChatSession } from '../../lib/sideChatSessions'
import { useTranslation } from '../../i18n'
import { useChatStore } from '../../stores/chatStore'
import { useProviderStore } from '../../stores/providerStore'
import { formatTokenLimit, isMagpieProvider, useMagpieStore } from '../../stores/magpieStore'
import { DRAFT_RUNTIME_SELECTION_KEY, useSessionRuntimeStore } from '../../stores/sessionRuntimeStore'
import { useSettingsStore } from '../../stores/settingsStore'
import type { AntigravityStatus, MagpieModel, ModelMapping, SavedProvider } from '../../types/provider'
import type { RuntimeSelection } from '../../types/runtime'
import type { ModelInfo, ReasoningEffortLevel } from '../../types/settings'
import { useDismissable, type DismissReason } from '@/hooks/useDismissable'
import { useMobileViewport } from '../../hooks/useMobileViewport'
import { isDesktopRuntime } from '../../lib/desktopRuntime'
import { isTouchH5Document } from '../../lib/touchH5'
import {
  getProviderModelCapabilityOverride,
  normalizeRuntimeSelection,
  reconcileRuntimeSelection,
  resolveDefaultRuntimeSelection,
  resolveProviderSlotModelId,
} from '../../lib/runtimeSelection'
import { useHahaOAuthStore } from '../../stores/hahaOAuthStore'
import { useHahaOpenAIOAuthStore } from '../../stores/hahaOpenAIOAuthStore'
import { useHahaGrokOAuthStore } from '../../stores/hahaGrokOAuthStore'
import {
  GROK_OFFICIAL_MODELS,
  GROK_OFFICIAL_PROVIDER_ID,
} from '../../constants/grokOfficialProvider'
import { useHahaDeepSeekOAuthStore } from '../../stores/hahaDeepSeekOAuthStore'
import {
  DEEPSEEK_ACCOUNT_CATALOG_MODELS,
  DEEPSEEK_ACCOUNT_PROVIDER_ID,
  buildDeepSeekAccountProvider,
} from '../../constants/deepseekAccountProvider'
import { Kbd } from '@/components/ui/Kbd'
import { ModelBrandIcon } from '@/components/composite/ModelBrandIcon'
import { MobileBottomSheet } from '@/components/ui/MobileBottomSheet'
import { SearchField } from '@/components/ui/SearchField'
import { Spinner } from '@/components/ui/Spinner'
import { ReasoningEffortPopover } from './ReasoningEffortPopover'
import { useUIStore } from '../../stores/uiStore'
import { SETTINGS_TAB_ID, useTabStore } from '../../stores/tabStore'
import {
  isOpenAIReasoningModel,
  isModelReasoningEffort,
  normalizeModelReasoningEffort,
  resolveModelReasoningProfile,
} from '../../../../src/shared/modelReasoning'
import {
  isClaudeFamilyModelId,
  isClaudeFastModeSupportedModel,
} from '../../../../src/shared/claudeFastMode'

export type ModelProviderChoice = {
  providerId: string | null
  providerName: string
  isDefault: boolean
  models: ModelInfo[]
}

type Props = {
  value?: string
  onChange?: (modelId: string) => void
  /**
   * Overrides the settings-store catalog for controlled pickers. This keeps
   * the shared search, portal, and viewport positioning while allowing a
   * feature to prepend semantic choices such as an inherited model.
   */
  models?: ModelInfo[]
  /** Server-authoritative catalog for delegation, without changing global provider state. */
  runtimeChoices?: ModelProviderChoice[]
  ariaLabel?: string
  appearance?: 'toolbar' | 'field'
  runtimeSelection?: RuntimeSelection
  onRuntimeSelectionChange?: (selection: RuntimeSelection) => void
  runtimeKey?: string
  lockedProviderId?: string | null
  /** Lets a controlled runtime picker edit effort too, as the composer does. */
  effortEditable?: boolean
  /**
   * Receives effort changes on their own, for a picker that stands in for
   * several runtimes and must not copy its provider and model onto them.
   */
  onEffortChange?: (level: ReasoningEffortLevel) => void
  /**
   * Choices listed above the providers that are not provider-backed, e.g. an
   * Agent following its session. Their selections keep the given providerId.
   */
  leadingChoices?: ModelProviderChoice[]
  /** List only saved API providers, leaving out account sign-ins. */
  savedProvidersOnly?: boolean
  /** Include Antigravity ACP models alongside other providers when unlocked (e.g. Theme DIY Studio). */
  includeAntigravity?: boolean
  /** Allow switching freely between Antigravity ACP and standard CC-Haha providers. */
  allowCrossEngineSwitch?: boolean
  disabled?: boolean
  compact?: boolean
  fluid?: boolean
  /** Restores focus after a model is chosen and the dropdown closes. */
  onSelectComplete?: () => void
}

export type ModelSelectorHandle = {
  open: () => void
}

type ModelChoice = {
  providerId: string | null
  model: ModelInfo
}

type DropdownPosition = {
  top: number | undefined
  bottom: number | undefined
  left: number
  width: number
  maxHeight: number
}

const DROPDOWN_WIDTH = 360
const DROPDOWN_GAP = 8
const VIEWPORT_MARGIN = 16
const DROPDOWN_MAX_HEIGHT = 420
const DROPDOWN_MIN_HEIGHT = 180
const PROVIDER_RETRY_DELAYS_MS = [1_000, 2_000, 4_000]
function officialChoices(
  providerId: string | null,
  models: ModelInfo[],
  isDefault: boolean,
  officialName: string,
): ModelProviderChoice {
  return {
    providerId,
    providerName: officialName,
    isDefault,
    models,
  }
}

function baseModelId(id: string): string {
  return id.trim().replace(/\[1m\]$/i, '')
}

/**
 * The account login keeps the API-key provider's alias rows (slot labels,
 * reasoning options) for the mapping the user saved in Settings, named the way
 * the account names its models, followed by
 * the account models no alias points at. While the account is the active
 * provider, `availableModels` carries the server's live `/models` listing.
 */
function deepSeekAccountChoice(
  activeId: string | null,
  providerName: string,
  labels: Record<ModelSlot, string>,
  availableModels: ModelInfo[],
  savedModels: ModelMapping,
  officialCatalog?: ModelInfo[],
): ModelProviderChoice {
  const provider = buildDeepSeekAccountProvider(savedModels)
  const isActive = activeId === DEEPSEEK_ACCOUNT_PROVIDER_ID
  const catalog = officialCatalog?.length
    ? officialCatalog
    : isActive && availableModels.length > 0
      ? availableModels
      : DEEPSEEK_ACCOUNT_CATALOG_MODELS
  const namesByBaseId = new Map(catalog.map((model) => [baseModelId(model.id), model.name]))
  const models = buildProviderModels(provider, labels).map((model) => ({
    ...model,
    name: namesByBaseId.get(baseModelId(model.id)) ?? model.name,
  }))
  const mappedBaseIds = new Set(models.map((model) => baseModelId(model.id)))
  for (const listed of catalog) {
    if (mappedBaseIds.has(baseModelId(listed.id))) continue
    mappedBaseIds.add(baseModelId(listed.id))
    models.push(buildProviderModelRow(provider, listed.id, listed.name, ''))
  }
  return {
    providerId: DEEPSEEK_ACCOUNT_PROVIDER_ID,
    providerName,
    isDefault: isActive,
    models,
  }
}

function mergeOfficialModels(availableModels: ModelInfo[]): ModelInfo[] {
  const merged = [...OFFICIAL_MODELS]
  const knownIds = new Set(merged.map(model => model.id))
  for (const model of availableModels) {
    if (!knownIds.has(model.id)) {
      knownIds.add(model.id)
      merged.push(model)
    }
  }
  return merged
}

function buildProviderModels(
  provider: SavedProvider,
  labels: Record<ModelSlot, string>,
): ModelInfo[] {
  const entries = MODEL_SLOTS.map(slot => ({
    id: resolveProviderSlotModelId(provider, slot),
    label: labels[slot],
  }))

  const byId = new Map<string, { id: string; labels: string[] }>()
  for (const entry of entries) {
    if (!entry.id) continue
    const existing = byId.get(entry.id)
    if (existing) {
      if (!existing.labels.includes(entry.label)) {
        existing.labels.push(entry.label)
      }
      continue
    }
    byId.set(entry.id, { id: entry.id, labels: [entry.label] })
  }

  return [...byId.values()].map((entry) =>
    buildProviderModelRow(provider, entry.id, entry.id, entry.labels.join(' · ')))
}

/**
 * Every model Magpie serves, in its catalog's order, then any mapped slot the
 * catalog no longer lists (so the provider's own choice never disappears).
 */
function buildMagpieProviderModels(
  provider: SavedProvider,
  labels: Record<ModelSlot, string>,
  catalog: readonly MagpieModel[],
  describe: (model: MagpieModel) => string,
): ModelInfo[] {
  const rows = catalog.map((model) => buildProviderModelRow(provider, model.runtimeId, model.id, describe(model)))
  const listed = new Set(rows.map((row) => row.id))
  return [...rows, ...buildProviderModels(provider, labels).filter((row) => !listed.has(row.id))]
}

function buildProviderModelRow(
  provider: SavedProvider,
  id: string,
  name: string,
  description: string,
): ModelInfo {
  const reasoningProfile = resolveModelReasoningProfile(
    id,
    provider.apiFormat,
    getProviderModelCapabilityOverride(provider, id),
    getBundledPresetReasoningProviderKind(provider.presetId),
  )
  return {
    id,
    name,
    description,
    context: '',
    supportedReasoningEfforts: [...(reasoningProfile?.supportedReasoningEfforts ?? [])],
    ...(reasoningProfile?.defaultReasoningEffort
      ? { defaultReasoningEffort: reasoningProfile.defaultReasoningEffort }
      : {}),
  }
}

function resolveClaudeOfficialModels(
  activeId: string | null,
  availableModels: ModelInfo[],
  officialCatalogs: Partial<Record<string, ModelInfo[]>>,
): ModelInfo[] {
  const liveModels = officialCatalogs[CLAUDE_OFFICIAL_PROVIDER_ID]?.length
    ? officialCatalogs[CLAUDE_OFFICIAL_PROVIDER_ID]!
    : activeId === null && availableModels.length > 0
      ? availableModels
      : []
  return liveModels.length > 0 ? mergeOfficialModels(liveModels) : OFFICIAL_MODELS
}

function resolveOfficialCatalogModels(
  providerId: string,
  activeId: string | null,
  availableModels: ModelInfo[],
  officialCatalogs: Partial<Record<string, ModelInfo[]>>,
  fallback: ModelInfo[],
): ModelInfo[] {
  if (officialCatalogs[providerId]?.length) return officialCatalogs[providerId]!
  return activeId === providerId && availableModels.length > 0
    ? availableModels
    : fallback
}

function buildProviderChoices(
  providers: SavedProvider[],
  activeId: string | null,
  availableModels: ModelInfo[],
  officialCatalogs: Partial<Record<string, ModelInfo[]>>,
  officialName: string,
  openAIOfficialName: string,
  grokOfficialName: string,
  deepSeekAccountName: string,
  deepSeekAccountModels: ModelMapping,
  labels: Record<ModelSlot, string>,
  claudeOfficialLoggedIn: boolean,
  openAIOfficialLoggedIn: boolean,
  grokOfficialLoggedIn: boolean,
  deepSeekAccountLoggedIn: boolean,
  magpieCatalog: readonly MagpieModel[] | null = null,
  describeMagpieModel: (model: MagpieModel) => string = (model) => model.displayName,
): ModelProviderChoice[] {
  const claudeOfficialModels = resolveClaudeOfficialModels(activeId, availableModels, officialCatalogs)
  const openAIOfficialModels = resolveOfficialCatalogModels(
    OPENAI_OFFICIAL_PROVIDER_ID,
    activeId,
    availableModels,
    officialCatalogs,
    OPENAI_OFFICIAL_MODELS,
  )
  const grokOfficialModels = resolveOfficialCatalogModels(
    GROK_OFFICIAL_PROVIDER_ID,
    activeId,
    availableModels,
    officialCatalogs,
    GROK_OFFICIAL_MODELS,
  )

  const choices: ModelProviderChoice[] = []

  if (claudeOfficialLoggedIn) {
    choices.push(officialChoices(null, claudeOfficialModels, activeId === null, officialName))
  }
  if (openAIOfficialLoggedIn) {
    choices.push(officialChoices(
      OPENAI_OFFICIAL_PROVIDER_ID,
      openAIOfficialModels,
      activeId === OPENAI_OFFICIAL_PROVIDER_ID,
      openAIOfficialName,
    ))
  }
  if (grokOfficialLoggedIn) {
    choices.push(officialChoices(
      GROK_OFFICIAL_PROVIDER_ID,
      grokOfficialModels,
      activeId === GROK_OFFICIAL_PROVIDER_ID,
      grokOfficialName,
    ))
  }
  if (deepSeekAccountLoggedIn) {
    choices.push(deepSeekAccountChoice(
      activeId,
      deepSeekAccountName,
      labels,
      availableModels,
      deepSeekAccountModels,
      officialCatalogs[DEEPSEEK_ACCOUNT_PROVIDER_ID],
    ))
  }

  for (const provider of providers) {
    choices.push({
      providerId: provider.id,
      providerName: provider.name,
      isDefault: activeId === provider.id,
      models: isMagpieProvider(provider) && magpieCatalog?.length
        ? buildMagpieProviderModels(provider, labels, magpieCatalog, describeMagpieModel)
        : buildProviderModels(provider, labels),
    })
  }

  return choices
}

function buildAntigravityChoice(
  antigravity: AntigravityStatus | undefined,
  providerName: string,
  defaultModelLabel: string,
  discovering = false,
): ModelProviderChoice {
  const defaultEffort = antigravity?.currentEffortLevel ?? 'medium'
  const models: ModelInfo[] = (antigravity?.models ?? []).map((model) => {
    const supportedEfforts = model.supportedReasoningEfforts !== undefined
      ? [...model.supportedReasoningEfforts]
      : [...ANTIGRAVITY_ACP_DEFAULT_EFFORTS]
    return {
      id: model.id,
      name: model.name,
      description: '',
      context: '',
      supportedReasoningEfforts: supportedEfforts,
      ...(supportedEfforts.length > 0
        ? { defaultReasoningEffort: model.defaultReasoningEffort ?? defaultEffort }
        : {}),
    }
  })
  if (models.length === 0 && !discovering && antigravity?.status === 'ready') {
    models.push({
      id: ANTIGRAVITY_ACP_DEFAULT_MODEL_ID,
      name: defaultModelLabel,
      description: '',
      context: '',
      supportedReasoningEfforts: [...ANTIGRAVITY_ACP_DEFAULT_EFFORTS],
      defaultReasoningEffort: defaultEffort,
    })
  }
  return {
    providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
    providerName,
    isDefault: false,
    models,
  }
}

function modelMatchesSearch(model: ModelInfo, query: string): boolean {
  return [model.id, model.name, model.description]
    .some(value => value.toLocaleLowerCase().includes(query))
}

export const ModelSelector = forwardRef<ModelSelectorHandle, Props>(function ModelSelector({
  value,
  onChange,
  models,
  runtimeChoices,
  ariaLabel,
  appearance = 'toolbar',
  runtimeSelection: controlledRuntimeSelection,
  onRuntimeSelectionChange,
  runtimeKey,
  lockedProviderId,
  effortEditable = false,
  onEffortChange,
  leadingChoices,
  savedProvidersOnly = false,
  includeAntigravity = false,
  allowCrossEngineSwitch = false,
  disabled = false,
  compact = false,
  fluid = false,
  onSelectComplete,
}: Props = {}, selectorRef) {
  const t = useTranslation()
  const isMobileBrowser = useMobileViewport() && !isDesktopRuntime()
  const {
    currentModel: storeModel,
    availableModels,
    effortLevel,
    fastMode,
    activeProviderName,
    setModel,
    setFastMode,
  } = useSettingsStore()
  const {
    providers,
    activeId,
    deepSeekAccountModels,
    officialCatalogs,
    antigravity,
    antigravityEnabled,
    antigravityDiscovering,
    hasLoadedProviders,
    isLoading: providersLoading,
    fetchProviders,
    fetchOfficialCatalog,
    discoverAntigravity,
  } = useProviderStore()
  const claudeOAuthStatus = useHahaOAuthStore((s) => s.status)
  const fetchClaudeOAuthStatus = useHahaOAuthStore((s) => s.fetchStatus)
  const openAIOAuthStatus = useHahaOpenAIOAuthStore((s) => s.status)
  const fetchOpenAIOAuthStatus = useHahaOpenAIOAuthStore((s) => s.fetchStatus)
  const grokOAuthStatus = useHahaGrokOAuthStore((s) => s.status)
  const fetchGrokOAuthStatus = useHahaGrokOAuthStore((s) => s.fetchStatus)
  const deepSeekOAuthStatus = useHahaDeepSeekOAuthStore((s) => s.status)
  const fetchDeepSeekOAuthStatus = useHahaDeepSeekOAuthStore((s) => s.fetchStatus)
  const runtimeSelection = useSessionRuntimeStore((state) =>
    runtimeKey ? state.selections[runtimeKey] : undefined,
  )
  const [open, setOpen] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [activeModelKey, setActiveModelKey] = useState<string | null>(null)
  const [dropdownPosition, setDropdownPosition] = useState<DropdownPosition | null>(null)
  const [providerRetryTick, setProviderRetryTick] = useState(0)
  const [providerRetryScheduled, setProviderRetryScheduled] = useState(false)
  const [providerLoadError, setProviderLoadError] = useState(false)
  const [oauthStatusCheckSettled, setOauthStatusCheckSettled] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const triggerButtonRef = useRef<HTMLButtonElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const effortButtonRef = useRef<HTMLButtonElement>(null)
  const dropdownRef = useRef<HTMLDivElement>(null)
  const selectionFrameRef = useRef<number | null>(null)
  const modelListId = useId()
  const mountedRef = useRef(true)
  const requestedProvidersRef = useRef(false)
  const inFlightProvidersRef = useRef<Promise<void> | null>(null)
  const providerRetryAttemptRef = useRef(0)
  const providerRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const requestedOAuthStatusRef = useRef(false)
  const inFlightOAuthCheckRef = useRef<Promise<void> | null>(null)
  const requestedOfficialCatalogsRef = useRef<Set<string>>(new Set())
  const lastOrchestratorModelIdRef = useRef<string | null>(null)

  const EFFORT_OPTIONS: { value: ReasoningEffortLevel; label: string }[] = [
    { value: 'low', label: t('settings.general.effort.low') },
    { value: 'medium', label: t('settings.general.effort.medium') },
    { value: 'high', label: t('settings.general.effort.high') },
    { value: 'xhigh', label: t('settings.general.effort.xhigh') },
    { value: 'max', label: t('settings.general.effort.max') },
  ]
  const effortLabels: Record<ReasoningEffortLevel, string> = {
    low: t('settings.general.effort.low'),
    medium: t('settings.general.effort.medium'),
    high: t('settings.general.effort.high'),
    xhigh: t('settings.general.effort.xhigh'),
    max: t('settings.general.effort.max'),
  }

  const isControlled = value !== undefined
  const isRuntimeScoped =
    !isControlled &&
    (runtimeKey !== undefined || onRuntimeSelectionChange !== undefined)
  const canEditRuntimeEffort = runtimeKey !== undefined || effortEditable

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (providerRetryTimerRef.current !== null) {
        clearTimeout(providerRetryTimerRef.current)
        providerRetryTimerRef.current = null
      }
    }
  }, [])

  const fetchAllOAuthStatuses = useCallback((): Promise<void> => {
    if (inFlightOAuthCheckRef.current) return inFlightOAuthCheckRef.current
    requestedOAuthStatusRef.current = true
    const request = Promise.allSettled([
      fetchClaudeOAuthStatus(),
      fetchOpenAIOAuthStatus(),
      fetchGrokOAuthStatus(),
      fetchDeepSeekOAuthStatus(),
    ]).then(() => {
      if (inFlightOAuthCheckRef.current === request) {
        inFlightOAuthCheckRef.current = null
      }
      if (mountedRef.current) {
        setOauthStatusCheckSettled(true)
      }
    })
    inFlightOAuthCheckRef.current = request
    return request
  }, [
    fetchClaudeOAuthStatus,
    fetchDeepSeekOAuthStatus,
    fetchGrokOAuthStatus,
    fetchOpenAIOAuthStatus,
  ])

  useEffect(() => {
    if (hasLoadedProviders) {
      providerRetryAttemptRef.current = 0
      setProviderRetryScheduled(false)
      setProviderLoadError(false)
      if (providerRetryTimerRef.current !== null) {
        clearTimeout(providerRetryTimerRef.current)
        providerRetryTimerRef.current = null
      }
      return
    }
    if (
      runtimeChoices !== undefined ||
      !isRuntimeScoped ||
      providersLoading ||
      requestedProvidersRef.current ||
      providerRetryTimerRef.current !== null ||
      providerRetryAttemptRef.current > PROVIDER_RETRY_DELAYS_MS.length
    ) return

    requestedProvidersRef.current = true
    setProviderRetryScheduled(false)
    setProviderLoadError(false)
    let rawRequest: Promise<void>
    try {
      rawRequest = Promise.resolve(fetchProviders())
    } catch (error) {
      rawRequest = Promise.reject(error)
    }
    let threw = false
    const trackedRequest = rawRequest
      .catch(() => {
        threw = true
      })
      .finally(() => {
        if (inFlightProvidersRef.current === trackedRequest) {
          inFlightProvidersRef.current = null
        }
      })
    inFlightProvidersRef.current = trackedRequest

    void trackedRequest.then(() => {
      if (!mountedRef.current) return
      const latest = useProviderStore.getState()
      if (latest.hasLoadedProviders) {
        providerRetryAttemptRef.current = 0
        setProviderLoadError(false)
        return
      }
      const failed = threw || latest.error !== null
      if (!failed) return

      requestedProvidersRef.current = false
      setProviderLoadError(true)
      const delayMs = PROVIDER_RETRY_DELAYS_MS[providerRetryAttemptRef.current]
      providerRetryAttemptRef.current += 1
      if (delayMs === undefined) return

      setProviderRetryScheduled(true)
      providerRetryTimerRef.current = setTimeout(() => {
        providerRetryTimerRef.current = null
        if (!mountedRef.current) return
        setProviderRetryScheduled(false)
        setProviderRetryTick((tick) => tick + 1)
      }, delayMs)
    })
  }, [fetchProviders, hasLoadedProviders, isRuntimeScoped, providerRetryTick, providersLoading, runtimeChoices])

  useEffect(() => {
    if (!open) {
      requestedOfficialCatalogsRef.current.clear()
      return
    }
    if (runtimeChoices !== undefined || savedProvidersOnly || !isRuntimeScoped) return

    const targets: Array<{ providerId: string; loggedIn: boolean }> = [
      {
        providerId: CLAUDE_OFFICIAL_PROVIDER_ID,
        loggedIn: claudeOAuthStatus?.loggedIn === true,
      },
      {
        providerId: OPENAI_OFFICIAL_PROVIDER_ID,
        loggedIn: openAIOAuthStatus?.loggedIn === true,
      },
      {
        providerId: GROK_OFFICIAL_PROVIDER_ID,
        loggedIn: grokOAuthStatus?.loggedIn === true,
      },
      {
        providerId: DEEPSEEK_ACCOUNT_PROVIDER_ID,
        loggedIn: deepSeekOAuthStatus?.loggedIn === true,
      },
    ]

    // Startup `/api/models` is stale-while-revalidate and may have populated
    // `availableModels` with the bundled fallback before the server's live
    // catalog finished loading, so fetch the live catalog for the active
    // official provider too until `officialCatalogs` has a verified listing.
    for (const target of targets) {
      if (!target.loggedIn) continue
      if (officialCatalogs[target.providerId]?.length) continue
      if (requestedOfficialCatalogsRef.current.has(target.providerId)) continue
      requestedOfficialCatalogsRef.current.add(target.providerId)
      void fetchOfficialCatalog(target.providerId).catch(() => {})
    }
  }, [
    claudeOAuthStatus?.loggedIn,
    deepSeekOAuthStatus?.loggedIn,
    fetchOfficialCatalog,
    grokOAuthStatus?.loggedIn,
    isRuntimeScoped,
    officialCatalogs,
    open,
    openAIOAuthStatus?.loggedIn,
    runtimeChoices,
    savedProvidersOnly,
  ])

  const restoreFocusAfterDismiss = useCallback(() => {
    if (isMobileBrowser || isTouchH5Document()) return
    const opener = openerRef.current
    if (opener && opener !== document.body && opener.isConnected) {
      opener.focus({ preventScroll: true })
      return
    }
    triggerButtonRef.current?.focus({ preventScroll: true })
  }, [isMobileBrowser])

  const closeSelector = useCallback((reason?: DismissReason) => {
    if (selectionFrameRef.current !== null) {
      cancelAnimationFrame(selectionFrameRef.current)
      selectionFrameRef.current = null
    }
    setOpen(false)
    if (reason === 'escape') {
      restoreFocusAfterDismiss()
    }
  }, [restoreFocusAfterDismiss])

  // `ref` is the trigger row; `dropdownRef` is the portalled panel (or the
  // mobile sheet). `stopEscapePropagation` keeps one Escape from closing both
  // this dropdown and a dialog it was opened inside.
  useDismissable({
    open,
    refs: [ref, dropdownRef],
    onDismiss: closeSelector,
    stopEscapePropagation: true,
  })

  const updateDropdownPosition = useCallback(() => {
    const anchor = ref.current
    if (!anchor) return

    const rect = anchor.getBoundingClientRect()
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight
    const width = Math.min(DROPDOWN_WIDTH, Math.max(0, viewportWidth - VIEWPORT_MARGIN * 2))
    const left = Math.min(
      Math.max(VIEWPORT_MARGIN, rect.right - width),
      Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN),
    )
    const spaceBelow = viewportHeight - rect.bottom - DROPDOWN_GAP - VIEWPORT_MARGIN
    const spaceAbove = rect.top - DROPDOWN_GAP - VIEWPORT_MARGIN
    const placeBelow = spaceBelow >= DROPDOWN_MIN_HEIGHT || spaceBelow >= spaceAbove
    const availableHeight = Math.max(
      DROPDOWN_MIN_HEIGHT,
      placeBelow ? spaceBelow : spaceAbove,
    )
    const maxHeight = Math.min(DROPDOWN_MAX_HEIGHT, availableHeight)

    setDropdownPosition({
      top: placeBelow ? rect.bottom + DROPDOWN_GAP : undefined,
      bottom: placeBelow ? undefined : (viewportHeight - rect.top + DROPDOWN_GAP),
      left,
      width,
      maxHeight,
    })
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setDropdownPosition(null)
      return
    }
    updateDropdownPosition()
  }, [open, updateDropdownPosition])

  useEffect(() => {
    if (!open && searchQuery) setSearchQuery('')
  }, [open, searchQuery])

  useEffect(() => {
    if (!open) setActiveModelKey(null)
  }, [open])

  useEffect(() => () => {
    if (selectionFrameRef.current !== null) cancelAnimationFrame(selectionFrameRef.current)
  }, [])

  useEffect(() => {
    if (!open || !activeModelKey) return
    const option = document.getElementById(activeModelKey)
    option?.scrollIntoView?.({ block: 'nearest' })
  }, [activeModelKey, open])

  useEffect(() => {
    if (!open) return
    window.addEventListener('resize', updateDropdownPosition)
    window.addEventListener('scroll', updateDropdownPosition, true)
    return () => {
      window.removeEventListener('resize', updateDropdownPosition)
      window.removeEventListener('scroll', updateDropdownPosition, true)
    }
  }, [open, updateDropdownPosition])

  const roleLabels = useMemo(
    () => ({
      main: t('settings.providers.mainModel'),
      fable: t('settings.providers.fableModel'),
      haiku: t('settings.providers.haikuModel'),
      sonnet: t('settings.providers.sonnetModel'),
      opus: t('settings.providers.opusModel'),
    }),
    [t],
  )

  const magpieCatalog = useMagpieStore((store) => store.state?.models ?? null)
  const describeMagpieModel = useCallback((model: MagpieModel) => [
    model.displayName,
    model.contextWindow !== undefined
      ? t('settings.providers.magpie.contextTag', { size: formatTokenLimit(model.contextWindow) })
      : model.isGroup ? null : t('settings.providers.magpie.unknownContext'),
    model.reasoningEfforts.length > 0 ? t('settings.providers.magpie.reasoningTag') : null,
  ].filter(Boolean).join(' · '), [t])

  const isAntigravityLocked = lockedProviderId === ANTIGRAVITY_ACP_PROVIDER_ID ||
    (!includeAntigravity && !allowCrossEngineSwitch && runtimeKey !== undefined && runtimeKey !== DRAFT_RUNTIME_SELECTION_KEY && runtimeSelection?.providerId === ANTIGRAVITY_ACP_PROVIDER_ID)
  // Side chats lock both provider and effort. Antigravity locks only the engine
  // so users can freely change Antigravity models and Thinking Level mid-session.
  const effortLocked = lockedProviderId !== undefined && !isAntigravityLocked

  const antigravityChoice = useMemo(
    () => buildAntigravityChoice(
      antigravity,
      t('settings.providers.antigravity.name'),
      t('settings.providers.antigravity.defaultModel'),
      antigravityDiscovering,
    ),
    [antigravity, antigravityDiscovering, t],
  )

  const shouldIncludeAntigravity = Boolean(
    includeAntigravity &&
    runtimeChoices === undefined &&
    !savedProvidersOnly &&
    antigravity &&
    antigravity.status !== 'not_installed' &&
    antigravityEnabled,
  )

  const providerChoices = useMemo(
    () => {
      if (isAntigravityLocked && runtimeChoices === undefined) {
        return [...(leadingChoices ?? []), antigravityChoice]
      }
      return [
        ...(leadingChoices ?? []),
        ...(shouldIncludeAntigravity ? [antigravityChoice] : []),
        ...(runtimeChoices ?? buildProviderChoices(
          savedProvidersOnly
            ? providers.filter((provider) => (provider.runtimeKind ?? 'anthropic_compatible') === 'anthropic_compatible')
            : providers,
          activeId,
          availableModels,
          officialCatalogs,
          t('settings.providers.officialName'),
          t('settings.providers.openaiOfficialName'),
          t('settings.providers.grokOfficialName'),
          t('settings.providers.deepseekAccountName'),
          deepSeekAccountModels,
          roleLabels,
          claudeOAuthStatus?.loggedIn === true && !savedProvidersOnly,
          openAIOAuthStatus?.loggedIn === true && !savedProvidersOnly,
          grokOAuthStatus?.loggedIn === true && !savedProvidersOnly,
          deepSeekOAuthStatus?.loggedIn === true && !savedProvidersOnly,
          magpieCatalog,
          describeMagpieModel,
        )),
      ]
    },
    [
      isAntigravityLocked,
      shouldIncludeAntigravity,
      antigravityChoice,
      magpieCatalog,
      describeMagpieModel,
      leadingChoices,
      savedProvidersOnly,
      runtimeChoices,
      activeId,
      availableModels,
      officialCatalogs,
      providers,
      deepSeekAccountModels,
      roleLabels,
      t,
      claudeOAuthStatus,
      grokOAuthStatus,
      openAIOAuthStatus,
      deepSeekOAuthStatus,
    ],
  )
  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase()
  const selectableModels = isControlled && models ? models : availableModels
  const filteredProviderChoices = useMemo(() => {
    const effectiveLockedProviderId = isAntigravityLocked ? ANTIGRAVITY_ACP_PROVIDER_ID : lockedProviderId
    const choices = effectiveLockedProviderId === undefined ? providerChoices : providerChoices.filter(choice => choice.providerId === effectiveLockedProviderId)
    if (!normalizedSearchQuery) return choices

    return choices.flatMap((choice) => {
      const providerMatches = choice.providerName.toLocaleLowerCase().includes(normalizedSearchQuery)
      const models = providerMatches
        ? choice.models
        : choice.models.filter(model => modelMatchesSearch(model, normalizedSearchQuery))
      return models.length > 0 ? [{ ...choice, models }] : []
    })
  }, [normalizedSearchQuery, providerChoices, lockedProviderId, isAntigravityLocked])
  const filteredAvailableModels = useMemo(
    () => normalizedSearchQuery
      ? selectableModels.filter(model => modelMatchesSearch(model, normalizedSearchQuery))
      : selectableModels,
    [normalizedSearchQuery, selectableModels],
  )

  const modelChoices = useMemo<Array<ModelChoice & { optionId: string }>>(() => {
    if (!isRuntimeScoped) {
      return filteredAvailableModels.map((model) => ({
        providerId: null,
        model,
        optionId: `${modelListId}-${model.id}`,
      }))
    }
    return filteredProviderChoices.flatMap((choice) => {
      const isAntigravityChoice = choice.providerId === ANTIGRAVITY_ACP_PROVIDER_ID
      const choiceOrchestratorModels = isAntigravityChoice
        ? choice.models.filter((model) => isAntigravityOrchestratorModelId(model.id))
        : []
      const collapseOrchestrators = choiceOrchestratorModels.length > 1
      let emittedOrchestratorGroup = false

      return choice.models.flatMap((model) => {
        if (collapseOrchestrators && isAntigravityOrchestratorModelId(model.id)) {
          if (emittedOrchestratorGroup) return []
          emittedOrchestratorGroup = true
          return [{
            providerId: choice.providerId,
            model,
            optionId: `${modelListId}-${ANTIGRAVITY_ACP_PROVIDER_ID}-orchestrator`,
          }]
        }
        return [{
          providerId: choice.providerId,
          model,
          optionId: `${modelListId}-${choice.providerId ?? 'official'}-${model.id}`,
        }]
      })
    })
  }, [filteredAvailableModels, filteredProviderChoices, isRuntimeScoped, modelListId])

  const selectedModel = isControlled
    ? selectableModels.find((model) => model.id === value) || null
    : storeModel

  const requestedRuntimeSelection = isRuntimeScoped
    ? controlledRuntimeSelection ?? runtimeSelection ?? resolveDefaultRuntimeSelection(
      activeId,
      activeProviderName,
      providers,
      storeModel?.id,
    )
    : null
  const isLeadingSelection = !!requestedRuntimeSelection && !!leadingChoices?.some(
    (choice) => choice.providerId === requestedRuntimeSelection.providerId,
  )
  const resolvedRuntimeSelection = runtimeChoices !== undefined || isLeadingSelection
    ? requestedRuntimeSelection
    : requestedRuntimeSelection
    ? reconcileRuntimeSelection(requestedRuntimeSelection, {
      providers, activeId, hasLoadedProviders: hasLoadedProviders && lockedProviderId === undefined,
      currentModelId: storeModel?.id,
      defaultEffortLevel: effortLevel,
    })
    : null
  // OAuth catalogs are loaded lazily. Their absence must not erase an already
  // selected model, even while another provider is the global default.
  const activeRuntimeSelection = resolvedRuntimeSelection && (
    controlledRuntimeSelection || runtimeSelection ||
    providerChoices.some((choice) => choice.providerId === resolvedRuntimeSelection.providerId)
  ) ? resolvedRuntimeSelection : null

  const selectedProviderChoice = activeRuntimeSelection
    ? providerChoices.find((choice) => choice.providerId === activeRuntimeSelection.providerId)
      ?? (activeRuntimeSelection.providerId === ANTIGRAVITY_ACP_PROVIDER_ID
        ? antigravityChoice
        : activeRuntimeSelection.providerId === null
        ? officialChoices(null, resolveClaudeOfficialModels(activeId, availableModels, officialCatalogs), activeId === null, t('settings.providers.officialName'))
        : activeRuntimeSelection.providerId === OPENAI_OFFICIAL_PROVIDER_ID
          ? officialChoices(OPENAI_OFFICIAL_PROVIDER_ID, resolveOfficialCatalogModels(OPENAI_OFFICIAL_PROVIDER_ID, activeId, availableModels, officialCatalogs, OPENAI_OFFICIAL_MODELS), activeId === OPENAI_OFFICIAL_PROVIDER_ID, t('settings.providers.openaiOfficialName'))
          : activeRuntimeSelection.providerId === GROK_OFFICIAL_PROVIDER_ID
            ? officialChoices(GROK_OFFICIAL_PROVIDER_ID, resolveOfficialCatalogModels(GROK_OFFICIAL_PROVIDER_ID, activeId, availableModels, officialCatalogs, GROK_OFFICIAL_MODELS), activeId === GROK_OFFICIAL_PROVIDER_ID, t('settings.providers.grokOfficialName'))
            : activeRuntimeSelection.providerId === DEEPSEEK_ACCOUNT_PROVIDER_ID
              ? deepSeekAccountChoice(activeId, t('settings.providers.deepseekAccountName'), roleLabels, availableModels, deepSeekAccountModels, officialCatalogs[DEEPSEEK_ACCOUNT_PROVIDER_ID])
              : null)
    : null

  const selectedRuntimeModel = activeRuntimeSelection
    ? {
      ...(selectedProviderChoice?.models.find((model) => model.id === activeRuntimeSelection.modelId)
        // Account defaults can change their 1M marker without changing the
        // catalog identity. Resolve metadata while retaining the session ID.
        ?? (activeRuntimeSelection.providerId === DEEPSEEK_ACCOUNT_PROVIDER_ID
          ? selectedProviderChoice?.models.find((model) => baseModelId(model.id) === baseModelId(activeRuntimeSelection.modelId))
          : undefined)
        ?? (activeRuntimeSelection.providerId === ANTIGRAVITY_ACP_PROVIDER_ID
          ? isAntigravityOrchestratorModelId(activeRuntimeSelection.modelId)
            ? {
                name: `${t('model.antigravityOrchestrator')} (${parseAntigravityOrchestratorVariantLabel({ id: activeRuntimeSelection.modelId })})`,
                description: '',
                context: '',
                supportedReasoningEfforts: [],
              }
            : {
                name: activeRuntimeSelection.modelId === ANTIGRAVITY_ACP_DEFAULT_MODEL_ID
                  ? t('settings.providers.antigravity.defaultModel')
                  : activeRuntimeSelection.modelId,
                description: '',
                context: '',
                supportedReasoningEfforts: [...ANTIGRAVITY_ACP_DEFAULT_EFFORTS],
                defaultReasoningEffort: antigravity?.currentEffortLevel ?? 'medium',
              }
          : {
              name: activeRuntimeSelection.modelId,
              description: '',
              context: '',
            })),
      id: activeRuntimeSelection.modelId,
    }
    : null

  const selectedRuntimeProvider = activeRuntimeSelection?.providerId
    ? providers.find((provider) => provider.id === activeRuntimeSelection.providerId) ?? null
    : null
  const runtimeEffortSuppressedByProvider =
    selectedRuntimeProvider?.disableExperimentalBetas === true &&
    (selectedRuntimeProvider.apiFormat ?? 'anthropic') === 'anthropic' &&
    !isOpenAIReasoningModel(selectedRuntimeModel?.id ?? '')

  const antigravityOrchestratorModels = useMemo(() => {
    const sourceModels = selectedProviderChoice?.providerId === ANTIGRAVITY_ACP_PROVIDER_ID
      ? selectedProviderChoice.models
      : antigravityChoice.models
    return sourceModels.filter((model) => isAntigravityOrchestratorModelId(model.id))
  }, [antigravityChoice.models, selectedProviderChoice])

  const isSelectedAntigravityOrchestrator = Boolean(
    activeRuntimeSelection?.providerId === ANTIGRAVITY_ACP_PROVIDER_ID &&
    isAntigravityOrchestratorModelId(activeRuntimeSelection.modelId),
  )

  useEffect(() => {
    if (isSelectedAntigravityOrchestrator && activeRuntimeSelection?.modelId) {
      lastOrchestratorModelIdRef.current = activeRuntimeSelection.modelId
    }
  }, [activeRuntimeSelection?.modelId, isSelectedAntigravityOrchestrator])

  const resolvePreferredOrchestratorModel = useCallback((candidates: ModelInfo[]): ModelInfo | undefined => {
    if (candidates.length === 0) return undefined
    if (isSelectedAntigravityOrchestrator && activeRuntimeSelection) {
      const current = candidates.find((model) => model.id === activeRuntimeSelection.modelId)
      if (current) return current
    }
    const rememberedId = lastOrchestratorModelIdRef.current
    if (rememberedId) {
      const remembered = candidates.find((model) => model.id === rememberedId)
      if (remembered) return remembered
    }
    if (antigravity?.currentModelId) {
      const serverCurrent = candidates.find((model) => model.id === antigravity.currentModelId)
      if (serverCurrent) return serverCurrent
    }
    const savedId = readAntigravityLastSelection()?.modelId
    if (savedId) {
      const saved = candidates.find((model) => model.id === savedId)
      if (saved) return saved
    }
    return candidates[0]
  }, [activeRuntimeSelection, antigravity?.currentModelId, isSelectedAntigravityOrchestrator])

  const supportedRuntimeEfforts = selectedRuntimeModel?.supportedReasoningEfforts
  const requestedRuntimeEffort = activeRuntimeSelection?.effortLevel ?? effortLevel
  const selectedRuntimeEffort = selectedRuntimeModel && !runtimeEffortSuppressedByProvider
    ? supportedRuntimeEfforts?.length === 0
      ? undefined
      : supportedRuntimeEfforts === undefined || supportedRuntimeEfforts.includes(requestedRuntimeEffort)
        ? requestedRuntimeEffort
        : selectedRuntimeModel.defaultReasoningEffort ?? supportedRuntimeEfforts[0]
    : undefined
  // A controlled runtime without an effort launches on the model's own
  // default, which the global composer default must not pose as.
  const runtimeEffortUnset = runtimeKey === undefined &&
    controlledRuntimeSelection !== undefined &&
    controlledRuntimeSelection.effortLevel === undefined
  const runtimeEffortLabel = selectedRuntimeEffort
    ? runtimeEffortUnset ? t('model.effortUnset') : effortLabels[selectedRuntimeEffort]
    : undefined
  const runtimeEffortOptions = supportedRuntimeEfforts === undefined
    ? EFFORT_OPTIONS.filter((option) => option.value !== 'xhigh')
    : EFFORT_OPTIONS.filter((option) => supportedRuntimeEfforts.includes(option.value))
  const showEffortPill = canEditRuntimeEffort && !!selectedRuntimeEffort && runtimeEffortOptions.length > 0
  const showOrchestratorPresetPill = Boolean(
    canEditRuntimeEffort &&
    !effortLocked &&
    !showEffortPill &&
    isSelectedAntigravityOrchestrator &&
    antigravityOrchestratorModels.length > 1,
  )
  const selectedOrchestratorVariantLabel = isSelectedAntigravityOrchestrator && selectedRuntimeModel
    ? parseAntigravityOrchestratorVariantLabel(selectedRuntimeModel)
    : undefined
  const orchestratorPresetLabels = useMemo(
    () => Object.fromEntries(
      antigravityOrchestratorModels.map((model) => [model.id, parseAntigravityOrchestratorVariantLabel(model)]),
    ) as Record<string, string>,
    [antigravityOrchestratorModels],
  )
  const showSecondaryPill = showEffortPill || showOrchestratorPresetPill

  const allOAuthStatusesKnown =
    savedProvidersOnly ||
    (
      claudeOAuthStatus !== null &&
      openAIOAuthStatus !== null &&
      grokOAuthStatus !== null &&
      deepSeekOAuthStatus !== null
    )
  const shouldFetchOAuthForColdStart = Boolean(
    hasLoadedProviders &&
    !providersLoading &&
    providers.length === 0 &&
    !activeRuntimeSelection &&
    !isAntigravityLocked &&
    !allOAuthStatusesKnown,
  )

  useEffect(() => {
    if (
      runtimeChoices !== undefined ||
      savedProvidersOnly ||
      !isRuntimeScoped ||
      requestedOAuthStatusRef.current
    ) return
    if (!open && !shouldFetchOAuthForColdStart) return
    void fetchAllOAuthStatuses()
  }, [
    fetchAllOAuthStatuses,
    isRuntimeScoped,
    open,
    runtimeChoices,
    savedProvidersOnly,
    shouldFetchOAuthForColdStart,
  ])

  const oauthCheckReady = allOAuthStatusesKnown || oauthStatusCheckSettled
  const providerChecksComplete =
    runtimeChoices !== undefined ||
    (hasLoadedProviders && !providersLoading && oauthCheckReady)
  const isCheckingProviders =
    isRuntimeScoped &&
    runtimeChoices === undefined &&
    !activeRuntimeSelection &&
    (
      providersLoading ||
      providerRetryScheduled ||
      (!hasLoadedProviders && !providerLoadError) ||
      (
        hasLoadedProviders &&
        providerChoices.length === 0 &&
        !isAntigravityLocked &&
        !oauthCheckReady
      )
    )
  const needsProviderConfiguration =
    isRuntimeScoped &&
    !activeRuntimeSelection &&
    providerChoices.length === 0 &&
    providerChecksComplete
  const buttonModelLabel = isRuntimeScoped
    ? showOrchestratorPresetPill
      ? t('model.antigravityOrchestrator')
      : selectedRuntimeModel?.name
        ?? (
          isCheckingProviders
            ? t('common.loading')
            : needsProviderConfiguration
              ? t('model.configureProvider')
              : t('model.selectModel')
        )
    : selectedModel?.name ?? t('model.selectModel')
  const buttonProviderLabel = isRuntimeScoped
    ? selectedProviderChoice?.providerName ?? null
    : null
  const showOpenAIFastMode = activeRuntimeSelection?.providerId === OPENAI_OFFICIAL_PROVIDER_ID && lockedProviderId === undefined
  const isClaudeOfficialSelection = activeRuntimeSelection?.providerId === null
  const isAnthropicSavedProvider =
    selectedRuntimeProvider !== null &&
    (selectedRuntimeProvider.apiFormat ?? 'anthropic') === 'anthropic' &&
    selectedRuntimeProvider.disableExperimentalBetas !== true
  const claudeModelSupportsFast = isClaudeFastModeSupportedModel(activeRuntimeSelection?.modelId)
  const isClaudeFamilySelection = isClaudeFamilyModelId(activeRuntimeSelection?.modelId)
  // Gate on `runtimeKey !== undefined` so global fastMode shows in session/draft/side-chat
  // composers (including Side Chat where provider is locked) while staying out of controlled
  // pickers (Team Member, Agent Manager, Delegation).
  const showClaudeFastMode =
    runtimeKey !== undefined &&
    !showOpenAIFastMode &&
    activeRuntimeSelection !== null &&
    (isClaudeOfficialSelection ||
      (isAnthropicSavedProvider && (claudeModelSupportsFast || isClaudeFamilySelection)))
  const claudeFastModeSupported = showClaudeFastMode && claudeModelSupportsFast
  const claudeFastModeActive = claudeFastModeSupported && fastMode

  const navigateToProviderSettings = useCallback(() => {
    setOpen(false)
    useUIStore.getState().setPendingSettingsTab('providers')
    useTabStore.getState().openTab(SETTINGS_TAB_ID, t('sidebar.settings'), 'settings')
  }, [t])

  const openSelector = useCallback(() => {
    if (disabled) return
    if (selectionFrameRef.current !== null) {
      cancelAnimationFrame(selectionFrameRef.current)
      selectionFrameRef.current = null
    }
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setEffortOpen(false)

    const isAntigravityAvailableForSelector = (
      state: ReturnType<typeof useProviderStore.getState>,
    ) => Boolean(
      (isAntigravityLocked || (includeAntigravity && !savedProvidersOnly)) &&
      state.antigravity &&
      state.antigravity.status !== 'not_installed' &&
      state.antigravityEnabled,
    )
    const triggerAntigravityDiscoveryIfNeeded = (
      state: ReturnType<typeof useProviderStore.getState>,
    ) => {
      const currentAntigravity = state.antigravity
      const needsDiscovery =
        !currentAntigravity ||
        currentAntigravity.status === 'unchecked' ||
        currentAntigravity.status === 'error' ||
        (currentAntigravity.status === 'ready' && currentAntigravity.models.length === 0)
      if (needsDiscovery) {
        void discoverAntigravity().catch(() => {})
      }
    }

    if (isAntigravityLocked || shouldIncludeAntigravity) {
      triggerAntigravityDiscoveryIfNeeded(useProviderStore.getState())
      if (isAntigravityLocked) {
        setOpen(true)
        return
      }
    }
    // Re-sync external provider changes (e.g. Magpie Connect/Disconnect) and
    // refresh Magpie's catalog (the server caches it briefly).
    if (useProviderStore.getState().hasLoadedProviders) {
      void useProviderStore.getState().syncExternalChanges?.()
    }
    if (useProviderStore.getState().providers.some(isMagpieProvider)) {
      void useMagpieStore.getState().refresh()
    }

    if (runtimeChoices !== undefined || !isRuntimeScoped || providerChoices.length > 0) {
      setOpen(true)
      return
    }

    const claudeStatus = useHahaOAuthStore.getState().status
    const openAIStatus = useHahaOpenAIOAuthStore.getState().status
    const grokStatus = useHahaGrokOAuthStore.getState().status
    const deepSeekStatus = useHahaDeepSeekOAuthStore.getState().status
    const statuses = [claudeStatus, openAIStatus, grokStatus, deepSeekStatus]
    const providerState = useProviderStore.getState()
    if (providerState.providers.length > 0) {
      setOpen(true)
      return
    }
    if (isAntigravityAvailableForSelector(providerState)) {
      triggerAntigravityDiscoveryIfNeeded(providerState)
      setOpen(true)
      return
    }
    if (savedProvidersOnly) {
      if (providerState.hasLoadedProviders) {
        navigateToProviderSettings()
        return
      }
    } else {
      if (statuses.some((status) => status?.loggedIn === true)) {
        setOpen(true)
        return
      }
      if (providerState.hasLoadedProviders && statuses.every((status) => status !== null)) {
        navigateToProviderSettings()
        return
      }
    }

    void (async () => {
      if (providerRetryTimerRef.current !== null) {
        clearTimeout(providerRetryTimerRef.current)
        providerRetryTimerRef.current = null
        setProviderRetryScheduled(false)
      }
      const latestProviderState = useProviderStore.getState()
      if (!latestProviderState.hasLoadedProviders) {
        if (inFlightProvidersRef.current) {
          await inFlightProvidersRef.current
        } else {
          try {
            await latestProviderState.fetchProviders()
          } catch {
            // Fall through and inspect refreshed provider/OAuth state below.
          }
        }
      }
      if (!mountedRef.current) return
      const refreshedProviderState = useProviderStore.getState()
      if (refreshedProviderState.providers.length > 0) {
        setOpen(true)
        return
      }
      if (isAntigravityAvailableForSelector(refreshedProviderState)) {
        triggerAntigravityDiscoveryIfNeeded(refreshedProviderState)
        setOpen(true)
        return
      }
      if (savedProvidersOnly) {
        navigateToProviderSettings()
        return
      }

      const currentStatuses = [
        useHahaOAuthStore.getState().status,
        useHahaOpenAIOAuthStore.getState().status,
        useHahaGrokOAuthStore.getState().status,
        useHahaDeepSeekOAuthStore.getState().status,
      ]
      if (currentStatuses.some((status) => status?.loggedIn === true)) {
        setOpen(true)
        return
      }
      if (currentStatuses.some((status) => status === null)) {
        await fetchAllOAuthStatuses()
      }
      if (!mountedRef.current) return
      const hasOfficialLogin = [
        useHahaOAuthStore.getState().status,
        useHahaOpenAIOAuthStore.getState().status,
        useHahaGrokOAuthStore.getState().status,
        useHahaDeepSeekOAuthStore.getState().status,
      ].some((status) => status?.loggedIn === true)
      if (hasOfficialLogin) {
        setOpen(true)
      } else {
        navigateToProviderSettings()
      }
    })()
  }, [
    disabled,
    discoverAntigravity,
    fetchAllOAuthStatuses,
    includeAntigravity,
    isAntigravityLocked,
    shouldIncludeAntigravity,
    isRuntimeScoped,
    navigateToProviderSettings,
    providerChoices.length,
    runtimeChoices,
    savedProvidersOnly,
  ])

  useImperativeHandle(selectorRef, () => ({
    open: openSelector,
  }), [openSelector])

  const handleRuntimeSelect = (selection: RuntimeSelection) => {
    if (lockedProviderId !== undefined && selection.providerId !== lockedProviderId) return
    const provider = providers.find((entry) => entry.id === selection.providerId)
    const isLeadingChoice = !!leadingChoices?.some((choice) => choice.providerId === selection.providerId)
    const normalizedSelection = runtimeChoices !== undefined || isLeadingChoice ? selection : normalizeRuntimeSelection(
      selection,
      provider?.apiFormat,
      provider ? getBundledPresetReasoningProviderKind(provider.presetId) : undefined,
    )
    if (effortLocked) normalizedSelection.effortLevel = activeRuntimeSelection?.effortLevel
    if (normalizedSelection.providerId === ANTIGRAVITY_ACP_PROVIDER_ID && isAntigravityOrchestratorModelId(normalizedSelection.modelId)) {
      lastOrchestratorModelIdRef.current = normalizedSelection.modelId
    }
    if (normalizedSelection.providerId === ANTIGRAVITY_ACP_PROVIDER_ID && !(runtimeKey && isSideChatSession(runtimeKey))) {
      writeAntigravityLastSelection({
        modelId: normalizedSelection.modelId,
        ...(normalizedSelection.effortLevel ? { effortLevel: normalizedSelection.effortLevel } : {}),
      })
    }
    onRuntimeSelectionChange?.(normalizedSelection)
    if (runtimeKey) {
      useSessionRuntimeStore.getState().setSelection(runtimeKey, normalizedSelection)
      if (runtimeKey !== DRAFT_RUNTIME_SELECTION_KEY) {
        useChatStore.getState().setSessionRuntime(runtimeKey, normalizedSelection)
      }
    }
  }

  const completeModelSelection = () => {
    setOpen(false)
    if (selectionFrameRef.current !== null) cancelAnimationFrame(selectionFrameRef.current)
    if (onSelectComplete) {
      selectionFrameRef.current = requestAnimationFrame(() => {
        selectionFrameRef.current = null
        onSelectComplete()
      })
      return
    }
    if (!isMobileBrowser && !isTouchH5Document()) {
      triggerButtonRef.current?.focus({ preventScroll: true })
    }
  }

  const handleRuntimeEffortSelect = (level: ReasoningEffortLevel) => {
    if (!activeRuntimeSelection || effortLocked) return
    if (onEffortChange) {
      onEffortChange(level)
      return
    }
    handleRuntimeSelect({
      ...activeRuntimeSelection,
      effortLevel: level,
    })
  }

  const handleOrchestratorPresetSelect = (modelId: string) => {
    if (!activeRuntimeSelection || effortLocked || activeRuntimeSelection.modelId === modelId) return
    handleRuntimeSelect({
      providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
      modelId,
    })
  }

  const handleOpenAIFastModeChange = (enabled: boolean) => {
    if (!activeRuntimeSelection || !showOpenAIFastMode) return
    handleRuntimeSelect({ ...activeRuntimeSelection, openAIFastMode: enabled })
  }

  const handleClaudeFastModeChange = (enabled: boolean) => {
    if (!claudeFastModeSupported) return
    void setFastMode(enabled).catch(() => {
      useUIStore.getState().addToast({ type: 'error', message: t('slashCmd.fast.saveFailed') })
    })
  }

  const hasMatchingModels = isRuntimeScoped
    ? filteredProviderChoices.length > 0
    : filteredAvailableModels.length > 0
  const activeModelChoice = modelChoices.find((choice) => choice.optionId === activeModelKey)
  const activeModelOptionId = activeModelChoice?.optionId
  const clickActiveModelOption = () => {
    if (activeModelOptionId) document.getElementById(activeModelOptionId)?.click()
  }
  const navigateModels = (direction: 'up' | 'down') => {
    if (modelChoices.length === 0) return
    setActiveModelKey((current) => {
      const index = modelChoices.findIndex((choice) => choice.optionId === current)
      const next = index < 0
        ? direction === 'down' ? 0 : modelChoices.length - 1
        : (index + (direction === 'down' ? 1 : -1) + modelChoices.length) % modelChoices.length
      return modelChoices[next]!.optionId
    })
  }
  const searchField = (
    <SearchField
      ref={searchInputRef}
      value={searchQuery}
      onChange={(query) => {
        setSearchQuery(query)
        setActiveModelKey(null)
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        if (event.key === 'Enter' && activeModelChoice) {
          event.preventDefault()
          clickActiveModelOption()
        }
      }}
      label={t('model.searchPlaceholder')}
      placeholder={t('model.searchPlaceholder')}
      clearLabel={t('model.clearSearch')}
      onClear={() => setActiveModelKey(null)}
      size={isMobileBrowser ? 'xl' : 'md'}
      autoFocus={!isTouchH5Document()}
      onNavigate={navigateModels}
      controlsId={modelListId}
      activeDescendantId={activeModelOptionId}
      trailing={!isMobileBrowser ? <Kbd size="xs" appearance="subtle">Esc</Kbd> : undefined}
    />
  )

  const showAntigravityStatus = isAntigravityLocked || shouldIncludeAntigravity
  const antigravityLoadingModels = showAntigravityStatus &&
    antigravityChoice.models.length === 0 &&
    (antigravityDiscovering || antigravity?.status === 'unchecked')
  const antigravityNotice = showAntigravityStatus && !antigravityLoadingModels && antigravity && antigravity.status !== 'ready' && antigravity.status !== 'unchecked'
    ? t(`settings.providers.antigravity.status.${antigravity.status}`, { command: ANTIGRAVITY_ACP_LOGIN_COMMAND })
    : null
  const hasVisibleModels = isRuntimeScoped
    ? filteredProviderChoices.some((choice) => choice.models.length > 0)
    : filteredAvailableModels.length > 0

  const dropdownContent = (
    <>
      {/* The header stays OUTSIDE the scroll region: a sticky header inside
          `overflow-y-auto` depends on the engine compositing it above the
          scrolling layer, and on the desktop shell scrolled items paint
          through it (and above the panel edge). As a sibling above the
          scrollport, the list is hard-clipped below the header instead. */}
      {!isMobileBrowser && (
        <div className="flex-none border-b border-[var(--color-border)] px-1 pb-1.5">
          <div className={COMPOSER_MENU_SECTION}>
            {t('model.configuration')}
          </div>
          {searchField}
        </div>
      )}
      <div className={`scrollbar-autohide overflow-y-auto ${isMobileBrowser ? 'p-1' : 'min-h-0 flex-1 p-[5px]'}`}>
        {antigravityLoadingModels && (
          <div
            role="status"
            data-testid="antigravity-models-loading"
            className="flex min-h-24 items-center justify-center gap-2 px-4 text-center text-[13px] text-[var(--color-text-tertiary)]"
          >
            <Spinner size={14} />
            <span>{t('settings.providers.antigravity.loadingModels')}</span>
          </div>
        )}
        {antigravityNotice && (
          <div
            role="status"
            className="mb-1.5 rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-text-secondary)]"
          >
            {antigravityNotice}
          </div>
        )}
        {!hasMatchingModels && !antigravityNotice && !antigravityLoadingModels && (
          <div
            role="status"
            className={`flex items-center justify-center px-4 text-center text-[13px] text-[var(--color-text-tertiary)] ${isMobileBrowser ? 'min-h-28' : 'min-h-24'}`}
          >
            {t('model.noMatches')}
          </div>
        )}

        <div id={modelListId} role="listbox" aria-label={t('model.configuration')}>
        {isRuntimeScoped ? (
          hasVisibleModels ? (
          <div className="space-y-1">
            {filteredProviderChoices.filter((choice) => choice.models.length > 0).map((choice) => {
              const choiceProvider = choice.providerId
                ? providers.find((provider) => provider.id === choice.providerId)
                : undefined
              const choiceBrandProviderId = choice.providerId === null ? 'claude-official' : choice.providerId
              return (
              <div key={choice.providerId ?? 'official'} role="group" aria-label={choice.providerName}>
                <div aria-hidden="true" className={`flex items-center justify-between gap-2 ${COMPOSER_MENU_SECTION}`}>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ModelBrandIcon
                      providerId={choiceBrandProviderId}
                      presetId={choiceProvider?.presetId}
                      providerName={choice.providerName}
                      size={12}
                      className="text-[var(--color-text-tertiary)]"
                    />
                    <span className="truncate">
                      {choice.providerName}
                    </span>
                  </span>
                  {choice.isDefault && (
                    <span className="flex-shrink-0 font-normal">
                      {t('settings.providers.default')}
                    </span>
                  )}
                </div>

                <div className="space-y-px">
                  {(() => {
                    const isAntigravityChoice = choice.providerId === ANTIGRAVITY_ACP_PROVIDER_ID
                    const choiceOrchestratorModels = isAntigravityChoice
                      ? choice.models.filter((model) => isAntigravityOrchestratorModelId(model.id))
                      : []
                    const collapseOrchestrators = choiceOrchestratorModels.length > 1
                    let renderedOrchestratorGroup = false

                    return choice.models.map((model) => {
                      const isOrchestratorModel = isAntigravityChoice && isAntigravityOrchestratorModelId(model.id)
                      if (collapseOrchestrators && isOrchestratorModel) {
                        if (renderedOrchestratorGroup) return null
                        renderedOrchestratorGroup = true
                        const targetOrchestrator = resolvePreferredOrchestratorModel(choiceOrchestratorModels) ?? choiceOrchestratorModels[0]!
                        const isOrchestratorSelected =
                          activeRuntimeSelection?.providerId === ANTIGRAVITY_ACP_PROVIDER_ID &&
                          choiceOrchestratorModels.some((entry) => entry.id === activeRuntimeSelection.modelId)
                        const orchestratorOptionId = `${modelListId}-${ANTIGRAVITY_ACP_PROVIDER_ID}-orchestrator`
                        const isOrchestratorActive = activeModelOptionId === orchestratorOptionId
                        const orchestratorRowHighlightClass = isOrchestratorActive
                          ? `${COMPOSER_MENU_ITEM_ACTIVE} ring-1 ring-inset ring-[var(--color-border-focus)]`
                          : isOrchestratorSelected
                            ? activeModelChoice
                              ? 'bg-[var(--color-surface-hover)]'
                              : COMPOSER_MENU_ITEM_ACTIVE
                            : ''
                        const activeVariantLabel = parseAntigravityOrchestratorVariantLabel(targetOrchestrator)

                        return (
                          <button
                            key={`${choice.providerId}:orchestrator`}
                            id={orchestratorOptionId}
                            type="button"
                            role="option"
                            aria-selected={isOrchestratorSelected}
                            data-testid="antigravity-orchestrator-option"
                            onClick={() => {
                              handleRuntimeSelect({
                                providerId: choice.providerId,
                                modelId: targetOrchestrator.id,
                              })
                              completeModelSelection()
                            }}
                            aria-current={isOrchestratorSelected || undefined}
                            className={`${COMPOSER_MENU_ITEM} ${isMobileBrowser ? 'min-h-[56px] py-3' : ''} ${orchestratorRowHighlightClass}`}
                          >
                            <Network
                              aria-hidden="true"
                              size={14}
                              strokeWidth={1.75}
                              className={`shrink-0 ${isOrchestratorSelected ? 'text-[var(--color-brand)]' : 'text-[var(--color-text-tertiary)]'}`}
                            />
                            <div className="grid min-w-0 flex-1 gap-px">
                              <div className="truncate font-mono text-[13px] text-[var(--color-text-primary)]">
                                {t('model.antigravityOrchestrator')}
                              </div>
                              <div className="truncate pr-[6px] text-xs text-[var(--color-text-tertiary)]">
                                {t('model.antigravityOrchestratorDescription')}
                              </div>
                            </div>
                            <span className="shrink-0 text-[11px] font-medium text-[var(--color-text-tertiary)]">
                              {activeVariantLabel}
                            </span>
                            {isOrchestratorSelected && (
                              <Check aria-hidden="true" size={14} strokeWidth={1.75} className="flex-shrink-0 text-[var(--color-brand)]" />
                            )}
                          </button>
                        )
                      }

                      const isSelected =
                        activeRuntimeSelection?.providerId === choice.providerId &&
                        activeRuntimeSelection.modelId === model.id
                      const optionId = `${modelListId}-${choice.providerId ?? 'official'}-${model.id}`
                      const isActive = activeModelOptionId === optionId
                      const rowHighlightClass = isActive
                        ? `${COMPOSER_MENU_ITEM_ACTIVE} ring-1 ring-inset ring-[var(--color-border-focus)]`
                        : isSelected
                          ? activeModelChoice
                            ? 'bg-[var(--color-surface-hover)]'
                            : COMPOSER_MENU_ITEM_ACTIVE
                          : ''
                      return (
                        <button
                          key={`${choice.providerId ?? 'official'}:${model.id}`}
                          id={optionId}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            const supportedEfforts = model.supportedReasoningEfforts
                            const explicitEffort = activeRuntimeSelection?.effortLevel
                            const selectedProvider = providers.find(
                              (provider) => provider.id === choice.providerId,
                            )
                            const normalizedProviderEffort = !isAntigravityChoice &&
                              explicitEffort &&
                              isModelReasoningEffort(explicitEffort)
                              ? normalizeModelReasoningEffort(
                                  model.id,
                                  explicitEffort,
                                  selectedProvider?.apiFormat,
                                  selectedProvider
                                    ? getProviderModelCapabilityOverride(selectedProvider, model.id)
                                    : undefined,
                                  selectedProvider
                                    ? getBundledPresetReasoningProviderKind(selectedProvider.presetId)
                                    : undefined,
                                )
                              : undefined
                            const supportedProviderEffort = normalizedProviderEffort && (
                              supportedEfforts === undefined ||
                              supportedEfforts.includes(normalizedProviderEffort)
                            )
                              ? normalizedProviderEffort
                              : undefined
                            const nextEffort = supportedEfforts === undefined
                              ? explicitEffort ?? effortLevel
                              : supportedEfforts.length
                                ? supportedProviderEffort
                                  ?? (explicitEffort && supportedEfforts.includes(explicitEffort)
                                  ? explicitEffort
                                  : isAntigravityChoice
                                    ? model.defaultReasoningEffort ?? supportedEfforts[0]
                                    : supportedEfforts.includes(effortLevel)
                                      ? effortLevel
                                      : model.defaultReasoningEffort ?? supportedEfforts[0])
                                : undefined
                            const wasClaudeFastSupported = claudeFastModeSupported
                            const nextProviderIsAnthropicEligible =
                              choice.providerId === null ||
                              (selectedProvider !== undefined &&
                                (selectedProvider.apiFormat ?? 'anthropic') === 'anthropic' &&
                                selectedProvider.disableExperimentalBetas !== true)
                            const nextClaudeFastSupported =
                              nextProviderIsAnthropicEligible && isClaudeFastModeSupportedModel(model.id)
                            if (fastMode && wasClaudeFastSupported && !nextClaudeFastSupported) {
                              useUIStore.getState().addToast({
                                type: 'info',
                                message: t('model.claudeFastModeAutoDegraded', { model: model.name }),
                              })
                            }
                            handleRuntimeSelect({
                              providerId: choice.providerId,
                              modelId: model.id,
                              ...(nextEffort ? { effortLevel: nextEffort } : {}),
                              ...(choice.providerId === OPENAI_OFFICIAL_PROVIDER_ID &&
                                activeRuntimeSelection?.providerId === OPENAI_OFFICIAL_PROVIDER_ID &&
                                activeRuntimeSelection.openAIFastMode !== undefined
                                ? { openAIFastMode: activeRuntimeSelection.openAIFastMode }
                                : {}),
                            })
                            completeModelSelection()
                          }}
                          aria-current={isSelected || undefined}
                          className={`${COMPOSER_MENU_ITEM} ${isMobileBrowser ? 'min-h-[56px] py-3' : ''} ${rowHighlightClass}`}
                        >
                          {isOrchestratorModel ? (
                            <Network
                              aria-hidden="true"
                              size={14}
                              strokeWidth={1.75}
                              className={`shrink-0 ${isSelected ? 'text-[var(--color-brand)]' : 'text-[var(--color-text-tertiary)]'}`}
                            />
                          ) : (
                            <ModelBrandIcon
                              modelId={model.id}
                              providerId={choiceBrandProviderId}
                              presetId={choiceProvider?.presetId}
                              providerName={choice.providerName}
                              size={14}
                              className={isSelected ? 'text-[var(--color-brand)]' : 'text-[var(--color-text-tertiary)]'}
                            />
                          )}
                          <div className="grid min-w-0 flex-1 gap-px">
                            {/* Model ids are identifiers, so they sit in the
                                mono face alongside paths and token counts. */}
                            <div className="truncate font-mono text-[13px] text-[var(--color-text-primary)]">
                              {model.name}
                            </div>
                            {model.description && (
                              <div className="truncate pr-[6px] text-xs text-[var(--color-text-tertiary)]">
                                {model.description}
                              </div>
                            )}
                          </div>

                          {isSelected && (
                            <Check aria-hidden="true" size={14} strokeWidth={1.75} className="flex-shrink-0 text-[var(--color-brand)]" />
                          )}
                        </button>
                      )
                    })
                  })()}
                </div>
              </div>
              )
            })}
          </div>
          ) : null
        ) : (
          <div className="space-y-px">
            {filteredAvailableModels.map((model) => {
              const isSelected = model.id === selectedModel?.id
              const isActive = activeModelChoice?.model.id === model.id
              const optionId = `${modelListId}-${model.id}`
              const rowHighlightClass = isActive
                ? `${COMPOSER_MENU_ITEM_ACTIVE} ring-1 ring-inset ring-[var(--color-border-focus)]`
                : isSelected
                  ? activeModelChoice
                    ? 'bg-[var(--color-surface-hover)]'
                    : COMPOSER_MENU_ITEM_ACTIVE
                  : ''
              return (
                <button
                  key={model.id}
                  id={optionId}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onClick={() => {
                    if (isControlled) {
                      onChange?.(model.id)
                    } else {
                      void setModel(model.id)
                    }
                    completeModelSelection()
                  }}
                  aria-current={isSelected || undefined}
                  className={`${COMPOSER_MENU_ITEM} ${isMobileBrowser ? 'min-h-[56px] py-3' : ''} ${rowHighlightClass}`}
                >
                  <ModelBrandIcon
                    modelId={model.id}
                    size={14}
                    className={isSelected ? 'text-[var(--color-brand)]' : 'text-[var(--color-text-tertiary)]'}
                  />
                  <div className="grid min-w-0 flex-1 gap-px">
                    <div className="truncate font-mono text-[13px] text-[var(--color-text-primary)]">{model.name}</div>
                    {model.description && (
                      <div className="truncate text-xs text-[var(--color-text-tertiary)]">
                        {model.description}
                      </div>
                    )}
                  </div>

                  {isSelected && (
                    <Check aria-hidden="true" size={14} strokeWidth={1.75} className="flex-shrink-0 text-[var(--color-brand)]" />
                  )}
                </button>
              )
            })}
          </div>
        )}
        </div>
      </div>
    </>
  )

  const dropdown = open && dropdownPosition
    ? isMobileBrowser ? (
      <MobileBottomSheet
        open={open}
        onClose={() => closeSelector()}
        title={t('model.configuration')}
        closeLabel={t('tabs.close')}
        ariaLabel={t('model.configuration')}
        headerExtra={searchField}
        contentClassName="p-1"
        panelRef={dropdownRef}
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          if (event.target !== event.currentTarget) return
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            searchInputRef.current?.focus({ preventScroll: true })
            navigateModels(event.key === 'ArrowDown' ? 'down' : 'up')
          } else if (event.key === 'Enter' && activeModelChoice) {
            event.preventDefault()
            clickActiveModelOption()
          }
        }}
        testId="model-selector-dropdown"
      >
        {dropdownContent}
      </MobileBottomSheet>
    ) : createPortal(
      <div
        ref={dropdownRef}
        data-testid="model-selector-dropdown"
        className="dropdown-glass popover-motion fixed z-[var(--z-dropdown)] flex flex-col overflow-hidden rounded-[var(--radius-xl)]"
        style={{
          top: dropdownPosition.top,
          bottom: dropdownPosition.bottom,
          left: dropdownPosition.left,
          width: dropdownPosition.width,
          maxHeight: dropdownPosition.maxHeight,
        }}
      >
        {dropdownContent}
      </div>,
      document.body,
    )
    : null

  return (
    <div
      data-testid="model-selector-shell"
      className={`relative min-w-0 ${appearance === 'field' ? 'flex-1' : (fluid || compact) ? 'shrink' : 'shrink-0'}`}
    >
      {/* No fill at rest: on the composer row the model name is type, not a
          control chip — the handoff reserves filled pills for the permission
          and context chips and gives this one a hover ground only. */}
      {/* On the phone composer this sits between two 44px buttons and opens a
          bottom sheet, so both halves stretch to the same 44px touch target
          `PermissionModeSelector` uses; `compact` alone would also shrink the
          desktop composer, which narrows for the right panel, not for touch. */}
      <div
        ref={ref}
        className={`flex min-w-0 items-stretch transition-colors ${
          appearance === 'field'
            ? 'v6c-field h-10 w-full rounded-[var(--radius-card-inner)] border border-[var(--color-border)] hover:border-[var(--color-outline)]'
            : 'h-7 rounded-[var(--radius-control)]'
        } ${isMobileBrowser ? 'min-h-11' : ''} ${fluid ? 'w-full' : ''} ${disabled ? 'opacity-50' : ''}`}
      >
        <button
          ref={triggerButtonRef}
          type="button"
          onClick={() => {
            if (disabled) return
            if (open) {
              closeSelector()
              return
            }
            openSelector()
          }}
          disabled={disabled}
          aria-busy={isCheckingProviders || undefined}
          aria-label={ariaLabel ?? (buttonProviderLabel ? `${buttonModelLabel}, ${buttonProviderLabel}` : buttonModelLabel)}
          title={buttonProviderLabel ? `${buttonProviderLabel} · ${buttonModelLabel}` : buttonModelLabel}
          // `focus-visible:rounded-*` restores the other pair of corners while
          // focused. The ring traces `border-radius`, so on the half-rounded
          // halves of this segmented control it otherwise drew a box that was
          // rounded down one side and square down the other.
          className={`flex min-w-0 items-center gap-1.5 text-xs text-[var(--color-text-secondary)] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] disabled:cursor-not-allowed ${
            appearance === 'field'
              ? `h-full min-w-0 flex-1 px-3 text-left ${showSecondaryPill ? 'rounded-l-[var(--radius-card-inner)] focus-visible:rounded-[var(--radius-card-inner)]' : 'rounded-[var(--radius-card-inner)]'}`
              : `rounded-l-[var(--radius-control)] focus-visible:rounded-[var(--radius-control)] pl-2 hover:bg-[var(--color-surface-hover)] ${open ? 'bg-[var(--color-surface-hover)]' : ''} ${fluid ? 'flex-1' : ''} ${compact ? 'max-w-[112px]' : 'max-w-[220px]'} ${showSecondaryPill ? 'pr-1.5' : 'rounded-r-[var(--radius-control)] pr-1.5'}`
          }`}
        >
          {isCheckingProviders ? (
            <Spinner
              size={appearance === 'field' ? 14 : 12}
              className="text-[var(--color-text-tertiary)]"
            />
          ) : !needsProviderConfiguration && (isRuntimeScoped ? selectedRuntimeModel?.id : selectedModel?.id) && (
            isSelectedAntigravityOrchestrator ? (
              <Network
                aria-hidden="true"
                size={appearance === 'field' ? 15 : 13}
                strokeWidth={1.75}
                className="shrink-0 text-[var(--color-text-secondary)]"
              />
            ) : (
              <ModelBrandIcon
                modelId={selectedRuntimeModel?.id ?? selectedModel?.id}
                providerId={activeRuntimeSelection ? (activeRuntimeSelection.providerId ?? 'claude-official') : undefined}
                presetId={selectedRuntimeProvider?.presetId}
                providerName={buttonProviderLabel}
                size={appearance === 'field' ? 15 : 13}
                className="text-[var(--color-text-secondary)]"
              />
            )
          )}
          <span className={`${appearance === 'field' ? 'text-[13px]' : 'text-xs'} min-w-0 flex-1 truncate ${isCheckingProviders ? 'text-[var(--color-text-tertiary)]' : 'text-[var(--color-text-primary)]'}`}>
            {buttonModelLabel}
          </span>
          {(appearance === 'field' || !canEditRuntimeEffort) && !compact && buttonProviderLabel && (
            <span className="max-w-[108px] flex-shrink-0 truncate text-[11px] text-[var(--color-text-tertiary)]">
              {buttonProviderLabel}
            </span>
          )}
          {needsProviderConfiguration
            ? <ArrowRight aria-hidden="true" size={appearance === 'field' ? 16 : 12} strokeWidth={1.75} className="flex-shrink-0 text-[var(--color-text-tertiary)]" />
            : <ChevronDown aria-hidden="true" size={appearance === 'field' ? 16 : 12} strokeWidth={1.75} className="flex-shrink-0 text-[var(--color-text-tertiary)]" />}
        </button>

        {showEffortPill && selectedRuntimeEffort && (
          <>
            <span aria-hidden="true" className="my-1.5 w-px shrink-0 bg-[var(--color-border)]" />
            <button
              ref={effortButtonRef}
              type="button"
              disabled={disabled || effortLocked}
              aria-label={`${t('model.effort')}: ${runtimeEffortLabel}${showOpenAIFastMode && activeRuntimeSelection?.openAIFastMode ? ` · ${t('model.openAIFastMode')}` : ''}`}
              aria-expanded={effortOpen}
              onClick={() => {
                if (disabled) return
                setOpen(false)
                setEffortOpen(!effortOpen)
              }}
              // Standalone effort trigger separated by a hairline so Model and
              // Reasoning Effort read clearly as two independent 1-click menus.
              className={`flex shrink-0 items-center gap-1 text-[var(--color-text-secondary)] outline-none transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] disabled:cursor-not-allowed ${
                effortOpen ? 'bg-[var(--color-surface-hover)] text-[var(--color-text-primary)]' : ''
              } ${
                appearance === 'field'
                  ? 'rounded-r-[var(--radius-card-inner)] px-2.5 focus-visible:rounded-[var(--radius-card-inner)]'
                  : 'rounded-r-[var(--radius-control)] px-1.5 focus-visible:rounded-[var(--radius-control)]'
              }`}
            >
              <span className="text-[11px] font-medium tabular-nums">
                {runtimeEffortLabel}
              </span>
              {showOpenAIFastMode && activeRuntimeSelection?.openAIFastMode && (
                <span className="text-[11px] text-[var(--color-text-tertiary)]">{t('model.openAIFastMode')}</span>
              )}
              <ChevronDown aria-hidden="true" size={12} strokeWidth={1.75} className="flex-shrink-0 text-[var(--color-text-tertiary)]" />
            </button>
          </>
        )}

        {showOrchestratorPresetPill && selectedOrchestratorVariantLabel && (
          <>
            <span aria-hidden="true" className="my-1.5 w-px shrink-0 bg-[var(--color-border)]" />
            <button
              ref={effortButtonRef}
              type="button"
              data-testid="antigravity-orchestrator-preset-trigger"
              disabled={disabled || effortLocked}
              aria-label={`${t('model.antigravityOrchestratorPreset')}: ${selectedOrchestratorVariantLabel}`}
              aria-expanded={effortOpen}
              onClick={() => {
                if (disabled) return
                setOpen(false)
                setEffortOpen(!effortOpen)
              }}
              className={`flex shrink-0 items-center gap-1 text-[var(--color-text-secondary)] outline-none transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] disabled:cursor-not-allowed ${
                effortOpen ? 'bg-[var(--color-surface-hover)] text-[var(--color-text-primary)]' : ''
              } ${
                appearance === 'field'
                  ? 'rounded-r-[var(--radius-card-inner)] px-2.5 focus-visible:rounded-[var(--radius-card-inner)]'
                  : 'rounded-r-[var(--radius-control)] px-1.5 focus-visible:rounded-[var(--radius-control)]'
              }`}
            >
              <span className="text-[11px] font-medium">
                {selectedOrchestratorVariantLabel}
              </span>
              <ChevronDown aria-hidden="true" size={12} strokeWidth={1.75} className="flex-shrink-0 text-[var(--color-text-tertiary)]" />
            </button>
          </>
        )}

        {appearance === 'toolbar' && showClaudeFastMode && (
          <button
            type="button"
            data-testid="claude-fast-mode-toggle"
            disabled={disabled || !claudeFastModeSupported}
            aria-pressed={claudeFastModeActive}
            aria-label={
              claudeFastModeSupported
                ? claudeFastModeActive
                  ? t('model.claudeFastModeActiveTitle')
                  : t('model.claudeFastModeInactiveTitle')
                : t('model.claudeFastModeUnsupported')
            }
            title={
              claudeFastModeSupported
                ? claudeFastModeActive
                  ? t('model.claudeFastModeActiveTitle')
                  : t('model.claudeFastModeInactiveTitle')
                : t('model.claudeFastModeUnsupported')
            }
            onClick={() => handleClaudeFastModeChange(!fastMode)}
            className={`mr-1 my-auto inline-flex shrink-0 items-center gap-1 text-[11px] font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] disabled:cursor-not-allowed disabled:opacity-45 ${
              isMobileBrowser ? 'min-h-11 rounded-[var(--radius-control)] px-2.5' : 'h-[20px] rounded-[var(--radius-sm)] px-1.5'
            } ${
              claudeFastModeActive
                ? 'bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]'
                : 'text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
            }`}
          >
            <Zap size={11} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
            {!compact && <span>{t('model.claudeFastModeShort')}</span>}
          </button>
        )}
      </div>
      {dropdown}
      {canEditRuntimeEffort && selectedRuntimeEffort && (
        <ReasoningEffortPopover
          open={effortOpen}
          anchorRef={effortButtonRef}
          options={runtimeEffortOptions.map((option) => option.value)}
          value={runtimeEffortUnset ? null : selectedRuntimeEffort}
          labels={effortLabels}
          ariaLabel={t('model.effort')}
          onChange={handleRuntimeEffortSelect}
          {...(showOpenAIFastMode ? {
            fastMode: activeRuntimeSelection?.openAIFastMode === true,
            onFastModeChange: handleOpenAIFastModeChange,
          } : showClaudeFastMode ? {
            fastMode: claudeFastModeActive,
            onFastModeChange: handleClaudeFastModeChange,
            fastModeLabel: t('model.claudeFastMode'),
            fastModeDescription: claudeFastModeSupported
              ? t('model.claudeFastModeDescription')
              : t('model.claudeFastModeUnsupported'),
            fastModeDisabled: !claudeFastModeSupported,
          } : {})}
          onClose={() => setEffortOpen(false)}
        />
      )}
      {showOrchestratorPresetPill && activeRuntimeSelection && (
        <ReasoningEffortPopover<string>
          open={effortOpen}
          anchorRef={effortButtonRef}
          options={antigravityOrchestratorModels.map((model) => model.id)}
          value={activeRuntimeSelection.modelId}
          labels={orchestratorPresetLabels}
          ariaLabel={t('model.antigravityOrchestratorPreset')}
          onChange={handleOrchestratorPresetSelect}
          onClose={() => setEffortOpen(false)}
        />
      )}
    </div>
  )
})
