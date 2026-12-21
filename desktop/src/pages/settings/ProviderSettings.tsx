import { Fragment, useState, useEffect, useMemo, useRef, useId, type CSSProperties, type ReactNode } from 'react'
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ArrowLeftRight,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  Cloud,
  CloudDownload,
  Download,
  Eye,
  EyeOff,
  Globe,
  GripVertical,
  Info,
  Key,
  KeyRound,
  KeySquare,
  Layers,
  Link,
  MapPin,
  MessagesSquare,
  Network,
  Plus,
  Route,
  Search,
  SearchX,
  Server,
  Shrink,
  Star,
  Wrench,
} from 'lucide-react'
import aruhubLogo from '../../../../docs/images/sponsors/aruhub-logo.png'
import modelflareLogo from '../../../../docs/images/sponsors/modelflare-logo.png'
import modelgoLogo from '../../../../docs/images/sponsors/modelgo-logo.svg'
import codeduoLogo from '../../../../docs/images/sponsors/codeduo-logo.svg'
import { useSettingsStore } from '../../stores/settingsStore'
import { useProviderStore } from '../../stores/providerStore'
import { useUIStore } from '../../stores/uiStore'
import { useTranslation, type TranslationKey } from '../../i18n'
import { Modal } from '@/components/ui/Modal'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { FIELD_BASE_CLASSES, FIELD_SIZE_CLASSES, fieldStateClasses, Input } from '@/components/ui/Input'
import { Button } from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { IconButton } from '@/components/ui/IconButton'
import { Badge } from '@/components/ui/Badge'
import { EmptyState } from '@/components/ui/EmptyState'
import { SearchField } from '@/components/ui/SearchField'
import { Spinner } from '@/components/ui/Spinner'
import { SettingsPageHeader, SettingsPill } from '@/components/settings/SettingsSection'
import { Dropdown } from '@/components/ui/Dropdown'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { Tooltip } from '@/components/ui/Tooltip'
import { ModelBrandIcon, resolveModelBrand } from '@/components/composite/ModelBrandIcon'
import type { SavedProvider, UpdateProviderInput, ProviderTestResult, ModelMapping, Model1mSupport, ApiFormat, ModelApiFormat, ProviderAuthStrategy, ProviderModelInfo, ProviderModelsErrorCode, ProviderProxyMode } from '../../types/provider'
import { groupProviderModels, providerModelsErrorKey } from '../../lib/providerModels'
import { resolveModelApiFormat } from '../../../../src/shared/modelApiFormats'
import { apply1mSupportToContextInput, apply1mSupportToContextInputs, getAutoCompactPercentErrorKey, getAutoCompactWindowErrorKey, getModelContextWindowErrorKey, MODEL_SLOTS, parseAutoCompactPercentInput, parseAutoCompactWindowInput, parseModelContextWindowsInput, type ModelContextInputs, type ModelSlot } from '../../lib/providerModelContext'
import type { ProviderPreset } from '../../types/providerPreset'
import { normalizeProviderBaseUrl, presetMatchesBaseUrl, selectableProviderPresets } from '../../config/providerPresets'
import { isValidHttpProxyUrl } from './shared'
import { AntigravityProviderCard } from './AntigravityProviderCard'
import {
  highlightSegments,
  initialProviderTab,
  matchProviderFields,
  PROVIDER_SEARCH_MIN_ITEMS,
  providerTabOf,
  searchTerms,
  type ProviderListTab,
  type ProviderSearchField,
  type ProviderSearchMatch,
} from './providerListSearch'
import { ClaudeOfficialLogin } from '../../components/settings/ClaudeOfficialLogin'
import { OfficialProviderPlanUsage, OfficialUsageToolbar } from '../../components/settings/OfficialProviderPlanUsage'
import { ChatGPTOfficialLogin } from '../../components/settings/ChatGPTOfficialLogin'
import { GrokOfficialLogin } from '../../components/settings/GrokOfficialLogin'
import { DeepSeekAccountLogin } from '../../components/settings/DeepSeekAccountLogin'
import { OfficialProviderModelSettings } from '../../components/settings/OfficialProviderModelSettings'
import { CcSwitchImportModal } from '../../components/settings/CcSwitchImportModal'
import { MagpieProviderDialog } from '../../components/settings/MagpieProviderDialog'
import { MagpieConnectBanner, MagpieModelChips, MagpieStatusLine } from '../../components/settings/MagpieProviderParts'
import { MAGPIE_PRESET_ID, isMagpieProvider, useMagpieStore } from '../../stores/magpieStore'
import { ModelIdCombobox } from '../../components/settings/ModelIdCombobox'
import { ProviderRequestCompatibilityFields } from '@/components/settings/ProviderRequestCompatibilityFields'
import { compatibilityForm, invalidCompatibilityNumber, parseCompatibilityForm, parseAnthropicBudgetForm, pickOutputBudget, readCompatibilityEditorJson, writeCompatibilityJson, type RequestCompatibilityForm } from '../../lib/providerRequestCompatibility'
import { ProviderImageGenerationFields, type ImageGenerationFormValue } from '../../components/settings/ProviderImageGenerationFields'
import { BUILT_IN_PROVIDER_IDS, CLAUDE_OFFICIAL_PROVIDER_ID, OPENAI_OFFICIAL_PROVIDER_ID } from '../../constants/openaiOfficialProvider'
import { GROK_OFFICIAL_PROVIDER_ID } from '../../constants/grokOfficialProvider'
import { DEEPSEEK_ACCOUNT_PROVIDER_ID } from '../../constants/deepseekAccountProvider'
import { ApiError, getBaseUrl } from '../../api/client'
import { getDesktopHost } from '../../lib/desktopHost'
import { API_KEY_JSON_PLACEHOLDER, maskSettingsJsonSecrets, restoreSettingsJsonSecrets, stripProviderSettingsJsonEnv } from '../../lib/providerSettingsJson'
import { cx } from '@/lib/cx'

const SPONSOR_LOGOS: Record<string, string> = {
  aruhub: aruhubLogo,
  modelflare: modelflareLogo,
  modelgo: modelgoLogo,
  codeduo: codeduoLogo,
}

/** Section label inside the provider dialog — the same 13px label as a settings section. */
const FORM_SECTION_LABEL = 'block text-[13px] font-semibold text-[var(--color-text-secondary)]'
/** Field label matching `Input`'s own, for the fields that cannot use `Input` directly. */
const FORM_FIELD_LABEL = 'text-sm font-medium text-[var(--color-text-primary)]'
/** 11px helper line under a field. */
const FORM_HINT = 'text-[11px] leading-[1.5] text-[var(--color-text-tertiary)]'

const VERTEX_OFFICIAL_HOST_RE = /^(?:[a-z0-9-]+-)?aiplatform(?:\.[a-z0-9-]+)*\.googleapis\.com$/i
const VERTEX_PROJECT_LOCATION_PATH_RE =
  /^\/v\d+(?:alpha|beta\d*)?\/projects\/[^/]+\/locations\/[^/]+(?:\/publishers\/[^/]+(?:\/models(?:\/.+:(?:generateContent|streamGenerateContent|rawPredict|streamRawPredict))?)?)?$/i

function isVertexBaseUrlMissingProjectPath(baseUrl: string): boolean {
  const trimmed = baseUrl.trim()
  if (!trimmed) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (!VERTEX_OFFICIAL_HOST_RE.test(parsed.hostname)) return false
  const pathname = parsed.pathname.replace(/\/+$/, '')
  return !VERTEX_PROJECT_LOCATION_PATH_RE.test(pathname)
}

/**
 * The Provider panel and the add/edit provider modal.
 *
 * Moved verbatim out of `Settings.tsx` as the last of the panel extractions. The list
 * and the modal come out together on purpose: they share forty-odd helpers for reading
 * and rewriting `settings.json` — auth env, model mappings, the 1M-context marker,
 * context windows, tool-search and beta flags — and splitting them apart would have
 * meant either duplicating that layer or inventing a module for it before anything
 * needed one.
 *
 * Only `ProviderSettings` is exported; everything else here has always been private to
 * this pair.
 */

type ProviderListItem =
  | { id: typeof CLAUDE_OFFICIAL_PROVIDER_ID; kind: 'claude-official' }
  | { id: typeof OPENAI_OFFICIAL_PROVIDER_ID; kind: 'openai-official' }
  | { id: typeof GROK_OFFICIAL_PROVIDER_ID; kind: 'grok-official' }
  | { id: typeof DEEPSEEK_ACCOUNT_PROVIDER_ID; kind: 'deepseek-account' }
  | { id: string; kind: 'saved'; provider: SavedProvider }

/** Row labels for the model-mapping form, in `MODEL_SLOTS` order. */
const MODEL_SLOT_LABEL_KEYS: Record<ModelSlot, TranslationKey> = {
  main: 'settings.providers.mainModel',
  fable: 'settings.providers.fableModel',
  haiku: 'settings.providers.haikuModel',
  sonnet: 'settings.providers.sonnetModel',
  opus: 'settings.providers.opusModel',
}

function defaultProviderOrder(providers: SavedProvider[]): string[] {
  return [
    ...providers.map((provider) => provider.id),
    ...BUILT_IN_PROVIDER_IDS,
  ]
}

function normalizeProviderOrder(providerOrder: string[] | undefined, providers: SavedProvider[]): string[] {
  const knownIds = new Set<string>(defaultProviderOrder(providers))
  const seen = new Set<string>()
  const order: string[] = []

  const source = providerOrder && providerOrder.length > 0
    ? providerOrder
    : defaultProviderOrder(providers)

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

function buildProviderListItems(
  providers: SavedProvider[],
  providerOrder: string[] | undefined,
): ProviderListItem[] {
  const savedItems = new Map(
    providers.map((provider) => [
      provider.id,
      { id: provider.id, kind: 'saved', provider } satisfies ProviderListItem,
    ]),
  )
  const items = new Map<string, ProviderListItem>([
    [CLAUDE_OFFICIAL_PROVIDER_ID, { id: CLAUDE_OFFICIAL_PROVIDER_ID, kind: 'claude-official' }],
    [OPENAI_OFFICIAL_PROVIDER_ID, { id: OPENAI_OFFICIAL_PROVIDER_ID, kind: 'openai-official' }],
    [GROK_OFFICIAL_PROVIDER_ID, { id: GROK_OFFICIAL_PROVIDER_ID, kind: 'grok-official' }],
    [DEEPSEEK_ACCOUNT_PROVIDER_ID, { id: DEEPSEEK_ACCOUNT_PROVIDER_ID, kind: 'deepseek-account' }],
    ...savedItems,
  ])

  return normalizeProviderOrder(providerOrder, providers)
    .map((id) => items.get(id))
    .filter((item): item is ProviderListItem => item !== undefined)
}

function providerItemTestId(item: ProviderListItem): string {
  switch (item.kind) {
    case 'claude-official':
      return 'claude-official-provider'
    case 'openai-official':
      return 'openai-official-provider'
    case 'grok-official':
      return 'grok-official-provider'
    case 'deepseek-account':
      return 'deepseek-account-provider'
    case 'saved':
      return `provider-${item.provider.id}`
  }
}

type OfficialProviderKind = Exclude<ProviderListItem['kind'], 'saved'>

/** The built-in sign-in providers: their card copy and the login shown once one is the default. */
const OFFICIAL_PROVIDERS: Record<OfficialProviderKind, { title: TranslationKey; subtitle: TranslationKey; Login: () => ReactNode }> = {
  'claude-official': { title: 'settings.providers.officialName', subtitle: 'settings.providers.officialDesc', Login: ClaudeOfficialLogin },
  'openai-official': { title: 'settings.providers.openaiOfficialName', subtitle: 'settings.providers.openaiOfficialDesc', Login: ChatGPTOfficialLogin },
  'grok-official': { title: 'settings.providers.grokOfficialName', subtitle: 'settings.providers.grokOfficialDesc', Login: GrokOfficialLogin },
  'deepseek-account': { title: 'settings.providers.deepseekAccountName', subtitle: 'settings.providers.deepseekAccountDesc', Login: DeepSeekAccountLogin },
}

type Translate = ReturnType<typeof useTranslation>

function providerSubtitle(provider: SavedProvider): string {
  return `${provider.baseUrl} · ${provider.models.main}`
}

/** The protocol badge: a path-bound gateway routes per model, so it gets "multi-protocol" rather than one format. */
function providerFormatBadge(provider: SavedProvider, preset: ProviderPreset | undefined, t: Translate): string | null {
  if (preset?.modelApiFormats?.length) return t('settings.providers.multiProtocolBadge')
  if (!provider.apiFormat || provider.apiFormat === 'anthropic') return null
  if (provider.apiFormat === 'openai_chat') return 'OpenAI Chat'
  if (provider.apiFormat === 'openai_responses') return 'OpenAI Responses'
  if (provider.apiFormat === 'google_vertex') return 'Vertex AI'
  if (provider.apiFormat === 'bedrock_converse') return 'Bedrock'
  if (provider.apiFormat === 'azure_openai') return 'Azure OpenAI'
  return 'Gemini'
}

/** What a saved provider is searched by. The API key never is. */
function savedProviderSearchFields(
  provider: SavedProvider,
  preset: ProviderPreset | undefined,
  isActive: boolean,
  slotLabels: Record<ModelSlot, string>,
  t: Translate,
): ProviderSearchField[] {
  return [
    { value: provider.name, visible: true },
    { value: preset && preset.id !== 'custom' ? preset.name : '', visible: true },
    { value: providerFormatBadge(provider, preset, t) ?? '', visible: true },
    { value: providerSubtitle(provider), visible: true },
    // The default card lists its role mappings as chips; the others show only the main model.
    ...MODEL_SLOTS.filter((slot) => slot !== 'main').map((slot) => ({
      value: provider.models[slot] ?? '',
      visible: isActive,
      label: slotLabels[slot],
    })),
    { value: provider.notes ?? '', visible: false, label: t('settings.providers.notes') },
  ]
}

function HighlightedText({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0) return <>{text}</>
  return (
    <>
      {highlightSegments(text, terms).map((segment, index) => segment.match ? (
        <mark key={index} className="rounded-[var(--radius-xs)] bg-[var(--color-search-highlight)] text-[var(--color-on-search-highlight)]">{segment.text}</mark>
      ) : (
        <Fragment key={index}>{segment.text}</Fragment>
      ))}
    </>
  )
}

function ProviderTabLabel({ label, count, holdsDefault, defaultLabel }: { label: string; count: number; holdsDefault: boolean; defaultLabel: string }) {
  return (
    <>
      {holdsDefault && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-[var(--color-success)]" />}
      <span>{label}</span>
      <span className="text-xs font-normal tabular-nums text-[var(--color-text-tertiary)]">{count}</span>
      {holdsDefault && <span className="sr-only">{defaultLabel}</span>}
    </>
  )
}

export function ProviderSettings({ browserMode = false }: { browserMode?: boolean }) {
  const {
    providers,
    providerOrder,
    activeId,
    hasLoadedProviders,
    presets,
    isLoading,
    error: providerLoadError,
    fetchProviders,
    deleteProvider,
    reorderProviders,
    activateProvider,
    activateOfficial,
    testProvider,
  } = useProviderStore()
  const fetchSettings = useSettingsStore((s) => s.fetchAll)
  const t = useTranslation()
  const [editingProvider, setEditingProvider] = useState<SavedProvider | null>(null)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [createPresetId, setCreatePresetId] = useState<string | undefined>(undefined)
  /** Connecting Magpie (no provider) or editing the saved one. */
  const [magpieDialog, setMagpieDialog] = useState<{ provider?: SavedProvider } | null>(null)
  const magpieState = useMagpieStore((store) => store.state)
  const magpieBannerDismissed = useMagpieStore((store) => store.bannerDismissed)
  const refreshMagpie = useMagpieStore((store) => store.refresh)
  const [showCcSwitchImport, setShowCcSwitchImport] = useState(false)
  /** Null until this visit's provider list arrives or the user picks a tab. */
  const [selectedTab, setSelectedTab] = useState<ProviderListTab | null>(null)
  const [query, setQuery] = useState('')
  const [pendingDeleteProvider, setPendingDeleteProvider] = useState<SavedProvider | null>(null)
  const [isDeletingProvider, setIsDeletingProvider] = useState(false)
  const [actionFailed, setActionFailed] = useState(false)
  const [testResults, setTestResults] = useState<Record<string, { loading: boolean; result?: ProviderTestResult }>>({})
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 6 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  )

  /** This visit's provider list has arrived (the store may still have held an older one). */
  const [listArrived, setListArrived] = useState(false)
  useEffect(() => {
    let cancelled = false
    void fetchProviders().then(() => {
      if (!cancelled) setListArrived(true)
    })
    return () => {
      cancelled = true
    }
  }, [fetchProviders])

  // Pin the opening tab once, from the list that just arrived. Deriving it on
  // every render would flip the view away from a card someone just made default.
  useEffect(() => {
    if (listArrived && selectedTab === null) setSelectedTab(initialProviderTab(activeId))
  }, [activeId, listArrived, selectedTab])

  useEffect(() => {
    if (browserMode) return
    // While Magpie answers, the server moves saved Magpie providers to its
    // current port and catalog limits; reload the list to show them.
    void refreshMagpie().then((state) => {
      if (state?.status.running) void fetchProviders()
    })
  }, [browserMode, fetchProviders, refreshMagpie])

  const presetMap = useMemo(
    () => new Map(presets.map((preset) => [preset.id, preset])),
    [presets],
  )

  const handleDelete = async (provider: SavedProvider) => {
    if (activeId === provider.id) return
    setPendingDeleteProvider(provider)
  }

  const confirmDelete = async () => {
    if (!pendingDeleteProvider) return
    setIsDeletingProvider(true)
    setActionFailed(false)
    try {
      await deleteProvider(pendingDeleteProvider.id)
      setPendingDeleteProvider(null)
    } catch {
      setActionFailed(true)
    } finally {
      setIsDeletingProvider(false)
    }
  }

  const handleTest = async (provider: SavedProvider) => {
    setTestResults((r) => ({ ...r, [provider.id]: { loading: true } }))
    try {
      const result = await testProvider(provider.id)
      setTestResults((r) => ({ ...r, [provider.id]: { loading: false, result } }))
    } catch {
      setTestResults((r) => ({ ...r, [provider.id]: { loading: false, result: { connectivity: { success: false, latencyMs: 0, error: t('settings.providers.requestFailed') } } } }))
    }
  }

  const handleActivate = async (id: string) => {
    setActionFailed(false)
    try { await activateProvider(id); await fetchSettings() }
    catch { setActionFailed(true) }
  }

  const handleActivateOfficial = async () => {
    setActionFailed(false)
    try { await activateOfficial(); await fetchSettings() }
    catch { setActionFailed(true) }
  }

  const providerItems = useMemo(
    () => buildProviderListItems(providers, providerOrder),
    [providerOrder, providers],
  )

  const handleProviderDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return

    const ids = providerItems.map((item) => item.id)
    const oldIndex = ids.indexOf(String(active.id))
    const newIndex = ids.indexOf(String(over.id))
    if (oldIndex === -1 || newIndex === -1) return

    void reorderProviders(arrayMove(ids, oldIndex, newIndex))
  }

  const terms = useMemo(() => searchTerms(query), [query])
  const searching = terms.length > 0
  const modelSlotLabels = useMemo(
    () => MODEL_SLOTS.reduce((labels, slot) => {
      labels[slot] = t(MODEL_SLOT_LABEL_KEYS[slot])
      return labels
    }, {} as Record<ModelSlot, string>),
    [t],
  )
  const providerEntries = useMemo(() => providerItems.map((item) => {
    const tab: ProviderListTab = item.kind === 'saved' ? 'api' : 'official'
    const fields: ProviderSearchField[] = item.kind === 'saved'
      ? savedProviderSearchFields(item.provider, presetMap.get(item.provider.presetId), activeId === item.provider.id, modelSlotLabels, t)
      : [
        { value: t(OFFICIAL_PROVIDERS[item.kind].title), visible: true },
        { value: t(OFFICIAL_PROVIDERS[item.kind].subtitle), visible: true },
      ]
    return { item, tab, match: matchProviderFields(fields, terms) }
  }), [activeId, modelSlotLabels, presetMap, providerItems, t, terms])
  const starterPresets = useMemo(
    () => selectableProviderPresets(presets.filter((preset) => preset.id !== 'official')).filter((preset) => !preset.featured),
    [presets],
  )

  const tab = selectedTab ?? (hasLoadedProviders ? initialProviderTab(activeId) : 'api')
  const otherTab: ProviderListTab = tab === 'api' ? 'official' : 'api'
  const defaultTab = hasLoadedProviders ? providerTabOf(activeId) : null
  // With no query every entry matches, so the counts are the tab sizes.
  const matchedEntries = providerEntries.filter((entry) => entry.match !== null)
  const countIn = (target: ProviderListTab) => matchedEntries.filter((entry) => entry.tab === target).length
  const visibleEntries = matchedEntries.filter((entry) => entry.tab === tab)
  const otherMatchCount = searching ? countIn(otherTab) : 0
  const tabLabels: Record<ProviderListTab, string> = {
    api: t('settings.providers.tabs.apiKey'),
    official: t('settings.providers.tabs.official'),
  }
  const showSearch = providerItems.length >= PROVIDER_SEARCH_MIN_ITEMS || query !== ''

  const openCreateModal = (presetId?: string) => {
    if (presetId === MAGPIE_PRESET_ID) {
      setMagpieDialog({})
      return
    }
    setCreatePresetId(presetId)
    setShowCreateModal(true)
  }
  const showMagpieBanner = !browserMode && !searching && tab === 'api'
    && magpieState?.status.running === true && !magpieBannerDismissed
    && !providers.some(isMagpieProvider)

  const renderProviderEntry = (item: ProviderListItem, match: ProviderSearchMatch | null) => {
    if (item.kind !== 'saved') {
      const official = OFFICIAL_PROVIDERS[item.kind]
      const isActive = hasLoadedProviders && (item.kind === 'claude-official' ? activeId === null : activeId === item.id)
      const activate = item.kind === 'claude-official' ? handleActivateOfficial : () => handleActivate(item.id)
      return (
        <SortableProviderCard
          browserMode={browserMode}
          key={item.id}
          item={item}
          isActive={isActive}
          dragLabel={t('settings.providers.dragToReorder')}
          dragDisabled={searching}
          onActivate={!isActive ? activate : undefined}
          icon={(
            <ModelBrandIcon
              providerId={item.id}
              size={15}
              className={isActive ? 'text-[var(--color-brand)]' : 'text-[var(--color-text-secondary)]'}
            />
          )}
          title={<HighlightedText text={t(official.title)} terms={terms} />}
          subtitle={<HighlightedText text={t(official.subtitle)} terms={terms} />}
          badges={isActive ? (
            <Badge tone="brand" pill={false}>{t('settings.providers.default')}</Badge>
          ) : null}
          details={!browserMode ? (
            <div className="flex flex-col gap-3">
              {isActive ? <official.Login /> : null}
              <OfficialProviderPlanUsage providerId={item.kind} isActive={isActive} />
              {isActive ? <OfficialProviderModelSettings providerId={item.id} /> : null}
            </div>
          ) : null}
        />
      )
    }

    const provider = item.provider
    const isActive = activeId === provider.id
    const test = testResults[provider.id]
    const preset = presetMap.get(provider.presetId)
    const formatBadge = providerFormatBadge(provider, preset, t)
    const isMagpie = isMagpieProvider(provider)

    return (
      <SortableProviderCard
        browserMode={browserMode}
        key={item.id}
        item={item}
        isActive={isActive}
        dragLabel={t('settings.providers.dragToReorder')}
        dragDisabled={searching}
        onActivate={!isActive ? () => handleActivate(provider.id) : undefined}
        icon={(
          <ModelBrandIcon
            presetId={provider.presetId}
            providerName={provider.name}
            modelId={resolveModelBrand({ presetId: provider.presetId, providerName: provider.name }) ? undefined : provider.models.main}
            size={15}
            className={isActive ? 'text-[var(--color-brand)]' : 'text-[var(--color-text-secondary)]'}
          />
        )}
        title={<HighlightedText text={provider.name} terms={terms} />}
        subtitle={<span className="font-mono text-[11px]"><HighlightedText text={providerSubtitle(provider)} terms={terms} /></span>}
        matchNote={match?.hiddenField ? (
          <p className="truncate text-xs text-[var(--color-text-tertiary)]">
            {t('settings.providers.search.matchedField', { field: match.hiddenField.label })}
            {' · '}
            <span className="font-mono text-[11px] text-[var(--color-text-secondary)]">
              <HighlightedText text={match.hiddenField.value} terms={terms} />
            </span>
          </p>
        ) : null}
        statusLine={isMagpie && !browserMode ? <MagpieStatusLine /> : null}
        modelChips={isActive ? (
          isMagpie
            ? <MagpieModelChips provider={provider} />
            : <ProviderModelChips models={provider.models} labels={modelSlotLabels} />
        ) : null}
        badges={(
          <>
            {isMagpie ? (
              // The preset is named like the provider; what tells it apart is where it runs.
              <Badge tone="neutral" pill={false}>{t('settings.providers.magpie.localGateway')}</Badge>
            ) : preset && preset.id !== 'custom' && (
              <Badge tone="neutral" pill={false}>{preset.name}</Badge>
            )}
            {formatBadge && <Badge tone="neutral" variant="outline" pill={false}>{formatBadge}</Badge>}
            {isActive && (
              <Badge tone="brand" pill={false}>{t('settings.providers.default')}</Badge>
            )}
          </>
        )}
        result={test && !test.loading && test.result ? (
          <ProviderTestResultLines result={test.result} />
        ) : null}
        secondaryActions={!isActive ? (
          <>
            <Button variant="ghost" size="sm" onClick={() => handleActivate(provider.id)}>{t('settings.providers.setDefault')}</Button>
            <Button variant="danger-ghost" size="sm" onClick={() => handleDelete(provider)}>{t('common.delete')}</Button>
          </>
        ) : null}
        actions={(
          <>
            {!browserMode && <Button variant="ghost" size="sm" onClick={() => handleTest(provider)} loading={test?.loading}>{t('settings.providers.test')}</Button>}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => (isMagpie ? setMagpieDialog({ provider }) : setEditingProvider(provider))}
            >
              {t('settings.providers.edit')}
            </Button>
          </>
        )}
      />
    )
  }

  return (
    <div className="min-w-0">
      <SettingsPageHeader
        title={t('settings.tab.providers')}
        description={t('settings.providers.description')}
        action={(
          <>
            {!browserMode && <Button
              variant="secondary"
              size="base"
              onClick={() => setShowCcSwitchImport(true)}
              icon={<Download size={14} strokeWidth={1.75} aria-hidden="true" />}
            >
              {t('settings.providers.ccSwitch.importButton')}
            </Button>}
            <Button
              size="base"
              onClick={() => openCreateModal()}
              icon={<Plus size={14} strokeWidth={1.75} aria-hidden="true" />}
            >
              {t('settings.providers.addProvider')}
            </Button>
          </>
        )}
      />

      {(actionFailed || (browserMode && providerLoadError)) && <p role="alert" className="mt-4 text-[13px] text-[var(--color-error)]">{t('publicAccess.genericError')}</p>}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          as="tablist"
          label={t('settings.providers.tabs.label')}
          value={tab}
          onChange={setSelectedTab}
          items={(['api', 'official'] as const).map((value) => ({
            value,
            label: (
              <ProviderTabLabel
                label={tabLabels[value]}
                count={countIn(value)}
                holdsDefault={defaultTab === value}
                defaultLabel={t('settings.providers.tabs.containsDefault')}
              />
            ),
          }))}
        />
        {showSearch && (
          <SearchField
            value={query}
            onChange={setQuery}
            label={t('settings.providers.search.label')}
            clearLabel={t('settings.providers.search.clear')}
            placeholder={t('settings.providers.search.placeholder')}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || !query) return
              event.preventDefault()
              setQuery('')
            }}
            containerClassName={browserMode ? 'w-full' : 'w-[280px] max-w-full'}
          />
        )}
      </div>
      {showMagpieBanner && (
        <MagpieConnectBanner
          modelCount={magpieState?.models?.length ?? 0}
          onConnect={() => setMagpieDialog({})}
        />
      )}

      {!browserMode && !searching && tab === 'official' && <OfficialUsageToolbar />}

      {visibleEntries.length > 0 && (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleProviderDragEnd}
        >
          {/* Only this tab's cards are sortable; the drop is applied to the full stored order. */}
          <SortableContext
            items={visibleEntries.map((entry) => entry.item.id)}
            strategy={verticalListSortingStrategy}
          >
            <div role="tabpanel" aria-label={tabLabels[tab]} className="mt-4 flex flex-col gap-2">
              {visibleEntries.map((entry) => renderProviderEntry(entry.item, entry.match))}
            </div>
          </SortableContext>
        </DndContext>
      )}

      {searching && visibleEntries.length > 0 && otherMatchCount > 0 && (
        <button
          type="button"
          onClick={() => setSelectedTab(otherTab)}
          className="mt-2 flex h-10 w-full items-center gap-2 rounded-[var(--radius-lg)] border border-dashed border-[var(--color-outline)] px-3.5 text-left text-[13px] text-[var(--color-text-secondary)] transition-colors duration-150 hover:border-[var(--color-border-strong)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        >
          <Search size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
          <span className="min-w-0 flex-1 truncate">
            {t('settings.providers.search.otherTabMatches', { tab: tabLabels[otherTab], count: otherMatchCount })}
          </span>
          <span className="shrink-0 font-medium text-[var(--color-text-primary)]">{t('settings.providers.search.switchTab')}</span>
          <ArrowRight size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
        </button>
      )}

      {searching && visibleEntries.length === 0 && (
        <EmptyState
          className="mt-4"
          icon={<SearchX size={18} strokeWidth={1.75} />}
          title={t('settings.providers.search.noResults', { tab: tabLabels[tab], query: query.trim() })}
          description={otherMatchCount === 0 ? t('settings.providers.search.noResultsHint') : undefined}
          action={otherMatchCount > 0 ? {
            label: t('settings.providers.search.viewOtherTab', { tab: tabLabels[otherTab], count: otherMatchCount }),
            onClick: () => setSelectedTab(otherTab),
          } : undefined}
        />
      )}

      {hasLoadedProviders && !searching && tab === 'api' && providers.length === 0 && (
        <EmptyState
          className="mt-4"
          icon={<KeyRound size={18} strokeWidth={1.75} />}
          title={t('settings.providers.apiKeyEmpty.title')}
          description={t('settings.providers.apiKeyEmpty.description')}
        >
          {starterPresets.map((preset) => (
            <Button key={preset.id} variant="secondary" size="sm" onClick={() => openCreateModal(preset.id)}>
              {preset.id === 'custom' ? t('settings.providers.customPreset') : preset.name}
            </Button>
          ))}
        </EmptyState>
      )}

      {isLoading && providers.length === 0 ? (
        <div className="flex justify-center py-8">
          <Spinner size={20} tone="brand" label={t('common.loading')} />
        </div>
      ) : null}

      {(!searching || terms.some((term) => 'antigravity'.includes(term) || 'agy'.includes(term) || 'local'.includes(term))) && (
        <AntigravityProviderCard browserMode={browserMode} />
      )}

      {/* Create Modal — conditionally rendered so state resets on close */}
      {showCreateModal && (
        <ProviderFormModal
          browserMode={browserMode}
          open={true}
          onClose={() => setShowCreateModal(false)}
          mode="create"
          presets={presets}
          initialPresetId={createPresetId}
          onPickMagpie={browserMode ? undefined : () => {
            setShowCreateModal(false)
            setMagpieDialog({})
          }}
        />
      )}

      {magpieDialog && (
        <MagpieProviderDialog open={true} onClose={() => setMagpieDialog(null)} provider={magpieDialog.provider} />
      )}

      {/* Edit Modal */}
      {editingProvider && (
        <ProviderFormModal browserMode={browserMode} key={editingProvider.id} open={true} onClose={() => setEditingProvider(null)} mode="edit" provider={editingProvider} presets={presets} />
      )}

      {/* cc-switch import — conditionally rendered so the scan reruns each time */}
      {showCcSwitchImport && (
        <CcSwitchImportModal open={true} onClose={() => setShowCcSwitchImport(false)} />
      )}

      <ConfirmDialog
        open={pendingDeleteProvider !== null}
        onClose={() => {
          if (isDeletingProvider) return
          setPendingDeleteProvider(null)
        }}
        onConfirm={confirmDelete}
        title={t('common.delete')}
        body={pendingDeleteProvider ? t('settings.providers.confirmDelete', { name: pendingDeleteProvider.name }) : ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
        loading={isDeletingProvider}
      />
    </div>
  )
}

type SortableProviderCardProps = {
  browserMode?: boolean
  item: ProviderListItem
  isActive: boolean
  dragLabel: string
  /** While searching the list is a filtered view, so it is not reorderable. */
  dragDisabled?: boolean
  icon?: ReactNode
  title: ReactNode
  subtitle: ReactNode
  badges?: ReactNode
  result?: ReactNode
  /** Always-visible actions (Test, Edit). */
  actions?: ReactNode
  /** Rarely-wanted actions (Set default, Delete), revealed on hover or keyboard focus. */
  secondaryActions?: ReactNode
  /** The default provider's model mapping, as a full-width chip row. */
  modelChips?: ReactNode
  /** Why a search matched, when the match is in a field the card does not show. */
  matchNote?: ReactNode
  /** A live state of the provider's endpoint (Magpie: running or not). */
  statusLine?: ReactNode
  details?: ReactNode
  onActivate?: () => void
}

/**
 * Indent of everything under the title line: 6px card padding + 20px grip +
 * 10px gap + 8px dot + 10px gap, so chips, results and details start in the
 * name's column.
 */
const CARD_TEXT_INDENT = 'pl-12'

function SortableProviderCard({
  browserMode = false,
  item,
  isActive,
  dragLabel,
  dragDisabled = false,
  icon,
  title,
  subtitle,
  badges,
  result,
  actions,
  secondaryActions,
  modelChips,
  matchNote,
  statusLine,
  details,
  onActivate,
}: SortableProviderCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id, disabled: dragDisabled })
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 'var(--z-raised)' : undefined,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid={providerItemTestId(item)}
      className={cx(
        'v6c-glass-card group relative flex flex-wrap items-start gap-x-2.5 gap-y-2 rounded-[var(--radius-lg)] border p-[14px] pl-1.5',
        'transition-[border-color,box-shadow] duration-150 ease-out',
        // The default provider: a crisp accent-tinted hairline with no outer colored glow.
        isActive
          ? 'border-[var(--color-primary-fixed-dim)]'
          : 'border-[var(--color-border)] hover:border-[var(--color-outline)]',
        isDragging && 'opacity-90 shadow-[var(--shadow-dropdown)]',
      )}
    >
      {dragDisabled ? (
        // Keeps the dot and name in the same column as when the handle is there.
        <span aria-hidden="true" className="h-5 w-5 shrink-0" />
      ) : <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={dragLabel}
        title={dragLabel}
        className={cx(
          'flex h-5 w-5 shrink-0 cursor-grab items-center justify-center rounded-[var(--radius-xs)] text-[var(--color-text-tertiary)] transition-[opacity,color] duration-150',
          'hover:text-[var(--color-text-secondary)] focus:outline-none focus-visible:opacity-100 focus-visible:shadow-[var(--shadow-focus-ring)] active:cursor-grabbing',
          // Touch has no hover, so the handle stays visible on the phone.
          !browserMode && 'opacity-0 group-hover:opacity-100',
        )}
        style={{ touchAction: 'none' }}
      >
        <GripVertical size={14} strokeWidth={1.75} aria-hidden="true" />
      </button>}
      <button
        type="button"
        onClick={onActivate}
        aria-disabled={!onActivate}
        className={cx(
          'flex min-w-0 flex-1 items-start gap-2.5 rounded-[var(--radius-sm)] text-left focus:outline-none focus-visible:shadow-[var(--shadow-focus-ring)]',
          onActivate ? 'cursor-pointer' : 'cursor-default',
        )}
      >
        <span
          aria-hidden="true"
          className={cx(
            'mt-[6px] size-2 shrink-0 rounded-full',
            isActive
              ? 'bg-[var(--color-success)] shadow-[0_0_0_3px_var(--color-success-container)]'
              : 'bg-[var(--color-outline)]',
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            {icon}
            <span className="min-w-0 truncate text-sm font-semibold leading-5 text-[var(--color-text-primary)]">{title}</span>
            {badges}
          </span>
          <span className="mt-[3px] block truncate text-xs text-[var(--color-text-tertiary)]">{subtitle}</span>
        </span>
      </button>
      {(actions || secondaryActions) && (
        <div
          className={cx(
            'flex items-center gap-0.5',
            browserMode ? 'w-full flex-wrap justify-end [&_button]:min-h-11' : 'shrink-0',
          )}
        >
          {secondaryActions && (
            <span
              className={cx(
                'flex items-center gap-0.5',
                !browserMode && 'opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100',
              )}
            >
              {secondaryActions}
            </span>
          )}
          {actions}
        </div>
      )}
      {matchNote && <div className={cx('min-w-0 basis-full', CARD_TEXT_INDENT)}>{matchNote}</div>}
      {statusLine && <div className={cx('min-w-0 basis-full', CARD_TEXT_INDENT)}>{statusLine}</div>}
      {result && <div className={cx('basis-full', CARD_TEXT_INDENT)}>{result}</div>}
      {modelChips && <div className={cx('basis-full', CARD_TEXT_INDENT)}>{modelChips}</div>}
      {details && <div className={cx('basis-full pt-1', CARD_TEXT_INDENT)}>{details}</div>}
    </div>
  )
}

/** The default provider's role mappings — main always, the rest only where they differ. */
function ProviderModelChips({ models, labels }: { models: ModelMapping; labels: Record<ModelSlot, string> }) {
  const main = models.main.trim()
  const slots = MODEL_SLOTS.filter((slot) => {
    const value = models[slot]?.trim()
    return slot === 'main' ? Boolean(value) : Boolean(value) && value !== main
  })
  if (slots.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5">
      {slots.map((slot) => (
        <span
          key={slot}
          className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] px-2 text-[11px] text-[var(--color-text-tertiary)]"
        >
          <span className="shrink-0">{labels[slot]}</span>
          <span className="min-w-0 truncate font-mono text-[var(--color-text-primary)]">{models[slot]}</span>
        </span>
      ))}
    </div>
  )
}

/** The two-step connection test result: direct connectivity, then the proxy pipeline. */
function ProviderTestResultLines({ result }: { result: ProviderTestResult }) {
  const t = useTranslation()
  const lines = [
    {
      key: 'connectivity',
      success: result.connectivity.success,
      text: result.connectivity.success
        ? t('settings.providers.connectivityOk', { latency: String(result.connectivity.latencyMs) })
        : t('settings.providers.connectivityFailed', { error: result.connectivity.error || '' }),
    },
    ...(result.proxy
      ? [{
          key: 'proxy',
          success: result.proxy.success,
          text: result.proxy.success
            ? t('settings.providers.proxyOk', { latency: String(result.proxy.latencyMs) })
            : t('settings.providers.proxyFailed', { error: result.proxy.error || '' }),
        }]
      : []),
  ]
  return (
    <div className="flex min-w-0 flex-col gap-0.5 break-words text-xs">
      {lines.map((line) => {
        const Icon = line.success ? CircleCheck : CircleAlert
        return (
          <span
            key={line.key}
            className={cx(
              'inline-flex items-start gap-1',
              line.success ? 'text-[var(--color-success)]' : 'text-[var(--color-error)]',
            )}
          >
            <Icon size={12} strokeWidth={1.75} aria-hidden="true" className="mt-[3px] shrink-0" />
            <span className="min-w-0">{line.text}</span>
          </span>
        )
      })}
    </div>
  )
}

// ─── Provider Form Modal ──────────────────────────────────────

type ProviderFormProps = {
  browserMode?: boolean
  open: boolean
  onClose: () => void
  mode: 'create' | 'edit'
  provider?: SavedProvider
  presets: ProviderPreset[]
  /** Preset picked before the dialog opened, e.g. from the empty API key list. */
  initialPresetId?: string
  /** Magpie is connected through its own dialog (catalog, no key). */
  onPickMagpie?: () => void
}

function requirePreset(preset: ProviderPreset | undefined): ProviderPreset {
  if (!preset) {
    throw new Error('Provider presets are not configured')
  }
  return preset
}

const AUTO_COMPACT_WINDOW_ENV_KEY = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW'
const AUTO_COMPACT_PERCENT_ENV_KEY = 'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'
const MODEL_CONTEXT_WINDOWS_ENV_KEY = 'CLAUDE_CODE_MODEL_CONTEXT_WINDOWS'
const DISABLE_EXPERIMENTAL_BETAS_ENV_KEY = 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS'
const DEFAULT_MODEL_1M_SUPPORT: Model1mSupport = {
  main: false,
  fable: false,
  haiku: false,
  sonnet: false,
  opus: false,
}
const DEFAULT_PROVIDER_AUTH_STRATEGY: ProviderAuthStrategy = 'auth_token'
const AUTH_ENV_KEYS = new Set(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'])

function formatContextWindow(value: number): string {
  return value.toLocaleString('en-US')
}

function getPresetAutoCompactWindow(preset: ProviderPreset): string {
  return preset.defaultEnv?.[AUTO_COMPACT_WINDOW_ENV_KEY] ?? ''
}

function getPresetAutoCompactPercent(preset: ProviderPreset): string {
  return preset.defaultEnv?.[AUTO_COMPACT_PERCENT_ENV_KEY] ?? ''
}

function getPresetAuthStrategy(preset: ProviderPreset): ProviderAuthStrategy {
  return preset.authStrategy ?? DEFAULT_PROVIDER_AUTH_STRATEGY
}

function omitAuthEnv(env: Record<string, string> | undefined): Record<string, string> {
  if (!env) return {}
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !AUTH_ENV_KEYS.has(key.toUpperCase())),
  )
}

function getProviderAuthValue(apiKey: string, preset: ProviderPreset): string {
  return apiKey || preset.defaultEnv?.ANTHROPIC_AUTH_TOKEN || preset.defaultEnv?.ANTHROPIC_API_KEY || (preset.needsApiKey ? '(your API key)' : '')
}

function buildSettingsJsonAuthEnv(
  needsProxy: boolean,
  authStrategy: ProviderAuthStrategy,
  apiKey: string,
  preset: ProviderPreset,
): Record<string, string> {
  if (needsProxy) {
    return { ANTHROPIC_API_KEY: 'proxy-managed' }
  }

  const value = getProviderAuthValue(apiKey, preset)
  switch (authStrategy) {
    case 'api_key':
      return value ? { ANTHROPIC_API_KEY: value } : {}
    case 'auth_token':
      return value ? { ANTHROPIC_AUTH_TOKEN: value } : {}
    case 'auth_token_empty_api_key':
      return {
        ANTHROPIC_API_KEY: '',
        ...(value ? { ANTHROPIC_AUTH_TOKEN: value } : {}),
      }
    case 'dual_same_token':
      return value ? { ANTHROPIC_API_KEY: value, ANTHROPIC_AUTH_TOKEN: value } : {}
    case 'dual_dummy':
      return { ANTHROPIC_API_KEY: 'dummy', ANTHROPIC_AUTH_TOKEN: 'dummy' }
  }
}

function inferAuthStrategyFromEnv(env: Record<string, string>): ProviderAuthStrategy | null {
  if (env.ANTHROPIC_API_KEY === 'dummy' && env.ANTHROPIC_AUTH_TOKEN === 'dummy') return 'dual_dummy'
  if (env.ANTHROPIC_API_KEY === '' && env.ANTHROPIC_AUTH_TOKEN) return 'auth_token_empty_api_key'
  if (env.ANTHROPIC_API_KEY && env.ANTHROPIC_AUTH_TOKEN && env.ANTHROPIC_API_KEY === env.ANTHROPIC_AUTH_TOKEN) return 'dual_same_token'
  if (env.ANTHROPIC_AUTH_TOKEN) return 'auth_token'
  if (env.ANTHROPIC_API_KEY) return 'api_key'
  return null
}

function getPresetContextInputValue(model: string | undefined, preset: ProviderPreset): string {
  const trimmedModel = model?.trim()
  if (!trimmedModel) return ''
  const value = preset.modelContextWindows?.[trimmedModel]
  return value !== undefined ? String(value) : ''
}

function getModelContextInputValue(
  model: string | undefined,
  preset: ProviderPreset,
  provider?: SavedProvider,
): string {
  const trimmedModel = model?.trim()
  if (!trimmedModel) return ''
  const saved = provider?.modelContextWindows?.[trimmedModel]
  if (saved !== undefined) return String(saved)
  return getPresetContextInputValue(trimmedModel, preset)
}

function getModelContextInputs(
  models: ModelMapping,
  preset: ProviderPreset,
  provider?: SavedProvider,
): ModelContextInputs {
  const inputs = {} as ModelContextInputs
  for (const slot of MODEL_SLOTS) {
    inputs[slot] = getModelContextInputValue(models[slot], preset, provider)
  }
  return inputs
}

function buildModelContextWindows(
  models: ModelMapping,
  inputs: ModelContextInputs,
): Record<string, number> {
  const windows: Record<string, number> = {}
  for (const slot of MODEL_SLOTS) {
    const model = models[slot]?.trim()
    const parsed = parseModelContextWindowsInput(inputs[slot])
    if (model && parsed !== undefined) {
      windows[model] = parsed
    }
  }
  return windows
}

function hasModel1mMarker(model: string): boolean {
  return /\[1m\]$/i.test(model.trim()) || /:1m$/i.test(model.trim())
}

function stripModel1mMarker(model: string): string {
  return model.trim().replace(/\[1m\]$/i, '').replace(/:1m$/i, '').trim()
}

function stripModel1mMarkers(models: ModelMapping): ModelMapping {
  return {
    main: stripModel1mMarker(models.main),
    ...(models.fable ? { fable: stripModel1mMarker(models.fable) } : {}),
    haiku: stripModel1mMarker(models.haiku),
    sonnet: stripModel1mMarker(models.sonnet),
    opus: stripModel1mMarker(models.opus),
  }
}

function getInitialModel1mSupport(
  models: ModelMapping,
  provider?: SavedProvider,
): Model1mSupport {
  return {
    main: provider?.model1mSupport?.main === true || hasModel1mMarker(models.main),
    fable: provider?.model1mSupport?.fable === true || (models.fable ? hasModel1mMarker(models.fable) : false),
    haiku: provider?.model1mSupport?.haiku === true || hasModel1mMarker(models.haiku),
    sonnet: provider?.model1mSupport?.sonnet === true || hasModel1mMarker(models.sonnet),
    opus: provider?.model1mSupport?.opus === true || hasModel1mMarker(models.opus),
  }
}

function applyModel1mSupport(model: string, enabled: boolean): string {
  const stripped = stripModel1mMarker(model)
  return enabled && stripped ? `${stripped}[1m]` : stripped
}

function applyModel1mSupportMapping(
  models: ModelMapping,
  model1mSupport: Model1mSupport,
): ModelMapping {
  return {
    main: applyModel1mSupport(models.main, model1mSupport.main),
    ...(models.fable ? { fable: applyModel1mSupport(models.fable, model1mSupport.fable) } : {}),
    haiku: applyModel1mSupport(models.haiku, model1mSupport.haiku),
    sonnet: applyModel1mSupport(models.sonnet, model1mSupport.sonnet),
    opus: applyModel1mSupport(models.opus, model1mSupport.opus),
  }
}

function hasAnyModel1mSupport(model1mSupport: Model1mSupport): boolean {
  return MODEL_SLOTS.some((slot) => model1mSupport[slot])
}

function normalizeModelMapping(models: ModelMapping): ModelMapping {
  const main = models.main.trim()
  return {
    main,
    ...(models.fable?.trim() ? { fable: models.fable.trim() } : {}),
    haiku: models.haiku.trim() || main,
    sonnet: models.sonnet.trim() || main,
    opus: models.opus.trim() || main,
  }
}

function readSettingsEnvString(env: Record<string, unknown>, key: string): string | undefined {
  const value = env[key]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed || undefined
}

function readModelMappingFromSettingsEnv(env: Record<string, unknown>): Partial<ModelMapping> {
  const hasModelEnv = [
    'ANTHROPIC_MODEL',
    'ANTHROPIC_DEFAULT_FABLE_MODEL',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    'ANTHROPIC_DEFAULT_SONNET_MODEL',
    'ANTHROPIC_DEFAULT_OPUS_MODEL',
  ].some((key) => Object.prototype.hasOwnProperty.call(env, key))
  const fable = readSettingsEnvString(env, 'ANTHROPIC_DEFAULT_FABLE_MODEL')
  const haiku = readSettingsEnvString(env, 'ANTHROPIC_DEFAULT_HAIKU_MODEL')
  const sonnet = readSettingsEnvString(env, 'ANTHROPIC_DEFAULT_SONNET_MODEL')
  const opus = readSettingsEnvString(env, 'ANTHROPIC_DEFAULT_OPUS_MODEL')
  const main = readSettingsEnvString(env, 'ANTHROPIC_MODEL') ?? sonnet ?? haiku ?? opus

  return {
    ...(main ? { main } : {}),
    ...(hasModelEnv ? { fable } : {}),
    ...(haiku ? { haiku } : {}),
    ...(sonnet ? { sonnet } : {}),
    ...(opus ? { opus } : {}),
  }
}

function applyToolSearchEnv(
  env: Record<string, unknown>,
  apiFormat: ApiFormat,
  toolSearchEnabled: boolean,
): void {
  delete env.ENABLE_TOOL_SEARCH
  if (apiFormat === 'anthropic') {
    env.ENABLE_TOOL_SEARCH = toolSearchEnabled ? 'true' : 'false'
  }
}

function applyDisableExperimentalBetasEnv(
  env: Record<string, unknown>,
  disableExperimentalBetas: boolean,
): void {
  if (disableExperimentalBetas) {
    env[DISABLE_EXPERIMENTAL_BETAS_ENV_KEY] = '1'
  } else {
    delete env[DISABLE_EXPERIMENTAL_BETAS_ENV_KEY]
  }
}

function updateSettingsJsonToolSearch(
  raw: string,
  apiFormat: ApiFormat,
  toolSearchEnabled: boolean,
): string {
  try {
    const parsed = JSON.parse(raw || '{}') as { env?: Record<string, unknown> }
    const existingEnv = parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)
      ? parsed.env
      : {}
    const env = { ...existingEnv }
    applyToolSearchEnv(env, apiFormat, toolSearchEnabled)
    parsed.env = env
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

function updateSettingsJsonDisableExperimentalBetas(
  raw: string,
  disableExperimentalBetas: boolean,
): string {
  try {
    const parsed = JSON.parse(raw || '{}') as { env?: Record<string, unknown> }
    const existingEnv = parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)
      ? parsed.env
      : {}
    const env = { ...existingEnv }
    applyDisableExperimentalBetasEnv(env, disableExperimentalBetas)
    parsed.env = env
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

function readToolSearchEnabledFromEnv(env: Record<string, unknown>): boolean {
  const value = env.ENABLE_TOOL_SEARCH
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['0', 'false', 'off', 'no'].includes(normalized)) return false
    if (['1', 'true', 'on', 'yes', 'auto'].includes(normalized) || normalized.startsWith('auto:')) {
      return true
    }
  }
  return false
}

function readDisableExperimentalBetasFromEnv(env: Record<string, unknown>): boolean {
  const value = env[DISABLE_EXPERIMENTAL_BETAS_ENV_KEY]
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (['0', 'false', 'off', 'no'].includes(normalized)) return false
    if (['1', 'true', 'on', 'yes'].includes(normalized)) return true
  }
  return false
}

function updateSettingsJsonAutoCompactWindow(raw: string, value: string): string {
  try {
    const parsed = JSON.parse(raw || '{}') as { env?: Record<string, unknown> }
    const existingEnv = parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)
      ? parsed.env
      : {}
    const env = { ...existingEnv }
    const trimmed = value.trim()
    if (trimmed) {
      env[AUTO_COMPACT_WINDOW_ENV_KEY] = trimmed
    } else {
      delete env[AUTO_COMPACT_WINDOW_ENV_KEY]
    }
    parsed.env = env
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

function updateSettingsJsonAutoCompactPercent(raw: string, value: string): string {
  try {
    const parsed = JSON.parse(raw || '{}') as { env?: Record<string, unknown> }
    const existingEnv = parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)
      ? parsed.env
      : {}
    const env = { ...existingEnv }
    const trimmed = value.trim()
    if (trimmed) {
      env[AUTO_COMPACT_PERCENT_ENV_KEY] = trimmed
    } else {
      delete env[AUTO_COMPACT_PERCENT_ENV_KEY]
    }
    parsed.env = env
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

function updateSettingsJsonModelContextWindows(
  raw: string,
  modelContextWindows: Record<string, number>,
): string {
  try {
    const parsed = JSON.parse(raw || '{}') as { env?: Record<string, unknown> }
    const existingEnv = parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)
      ? parsed.env
      : {}
    const env = { ...existingEnv }
    if (Object.keys(modelContextWindows).length > 0) {
      env[MODEL_CONTEXT_WINDOWS_ENV_KEY] = JSON.stringify(modelContextWindows)
    } else {
      delete env[MODEL_CONTEXT_WINDOWS_ENV_KEY]
    }
    parsed.env = env
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

function updateSettingsJsonModels(
  raw: string,
  models: ModelMapping,
  model1mSupport: Model1mSupport = DEFAULT_MODEL_1M_SUPPORT,
): string {
  try {
    const parsed = JSON.parse(raw || '{}') as { env?: Record<string, unknown> }
    const existingEnv = parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)
      ? parsed.env
      : {}
    const runtimeModels = applyModel1mSupportMapping(models, model1mSupport)
    const env = { ...existingEnv }
    delete env.ANTHROPIC_DEFAULT_FABLE_MODEL
    delete env.ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION
    delete env.ANTHROPIC_DEFAULT_FABLE_MODEL_NAME
    delete env.ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES
    parsed.env = {
      ...env,
      ANTHROPIC_MODEL: runtimeModels.main,
      ...(runtimeModels.fable ? { ANTHROPIC_DEFAULT_FABLE_MODEL: runtimeModels.fable } : {}),
      ANTHROPIC_DEFAULT_HAIKU_MODEL: runtimeModels.haiku,
      ANTHROPIC_DEFAULT_SONNET_MODEL: runtimeModels.sonnet,
      ANTHROPIC_DEFAULT_OPUS_MODEL: runtimeModels.opus,
    }
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

function providerNeedsProxy(
  apiFormat: ApiFormat,
  supportsNestedToolResultMedia: boolean,
): boolean {
  return apiFormat !== 'anthropic' || !supportsNestedToolResultMedia
}

function updateSettingsJsonProviderConnection(
  raw: string,
  apiFormat: ApiFormat,
  authStrategy: ProviderAuthStrategy,
  apiKey: string,
  preset: ProviderPreset,
  baseUrl: string,
  proxyBaseUrl: string,
  toolSearchEnabled = false,
  disableExperimentalBetas = false,
  supportsNestedToolResultMedia = true,
): string {
  try {
    const parsed = JSON.parse(raw || '{}') as { env?: Record<string, unknown> }
    const existingEnv = parsed.env && typeof parsed.env === 'object' && !Array.isArray(parsed.env)
      ? parsed.env
      : {}
    const env = { ...existingEnv }
    delete env.ANTHROPIC_API_KEY
    delete env.ANTHROPIC_AUTH_TOKEN
    applyToolSearchEnv(env, apiFormat, toolSearchEnabled)
    applyDisableExperimentalBetasEnv(env, disableExperimentalBetas)
    env.ANTHROPIC_BASE_URL = providerNeedsProxy(apiFormat, supportsNestedToolResultMedia) ? proxyBaseUrl : baseUrl
    Object.assign(env, buildSettingsJsonAuthEnv(
      providerNeedsProxy(apiFormat, supportsNestedToolResultMedia),
      authStrategy,
      apiKey,
      preset,
    ))
    parsed.env = env
    return JSON.stringify(parsed, null, 2)
  } catch {
    return raw
  }
}

function getProviderProxyBaseUrl(): string {
  return `${getBaseUrl().replace(/\/$/, '')}/proxy`
}

function buildFallbackPreset(provider?: SavedProvider): ProviderPreset {
  return {
    id: provider?.presetId ?? 'custom',
    name: provider?.name ?? 'Custom',
    baseUrl: provider?.baseUrl ?? '',
    apiFormat: provider?.apiFormat ?? 'anthropic',
    authStrategy: provider?.authStrategy,
    defaultModels: provider?.models ?? { main: '', haiku: '', sonnet: '', opus: '' },
    modelContextWindows: provider?.modelContextWindows,
    defaultEnv: provider?.autoCompactWindow !== undefined || provider?.autoCompactPercent !== undefined
      ? {
          ...(provider?.autoCompactWindow !== undefined && { [AUTO_COMPACT_WINDOW_ENV_KEY]: String(provider.autoCompactWindow) }),
          ...(provider?.autoCompactPercent !== undefined && { [AUTO_COMPACT_PERCENT_ENV_KEY]: String(provider.autoCompactPercent) }),
        }
      : undefined,
    needsApiKey: true,
    websiteUrl: '',
  }
}

function openExternalUrl(url: string) {
  void getDesktopHost().shell.open(url)
    .catch(() => window.open(url, '_blank', 'noopener,noreferrer'))
}

function ProviderFormModal({ open, onClose, mode, provider, presets, initialPresetId, onPickMagpie, browserMode = false }: ProviderFormProps) {
  const { createProvider, updateProvider, testConfig, fetchModels, fetchProviders, activeId } = useProviderStore()
  // cc-haha/settings.json carries the default provider's runtime env, which every
  // session started on the default reads (Claude Official too). Only an edit of
  // that provider may write it; saving any other provider must leave it alone,
  // or the default silently starts routing to this provider's endpoint and key.
  const writesManagedSettings = mode === 'edit' && provider?.id === activeId
  const fetchSettings = useSettingsStore((s) => s.fetchAll)
  const addToast = useUIStore((s) => s.addToast)
  const t = useTranslation()
  const baseUrlInputId = useId()
  const proxyUrlInputId = useId()

  const fallbackPreset = buildFallbackPreset(provider)
  const loadedPresets = presets.filter((p) => p.id !== 'official')
  // Keeps retired presets, so editing a provider already saved against one still
  // resolves the preset behind its presetId instead of falling back.
  const availablePresets = loadedPresets.length > 0 ? loadedPresets : [fallbackPreset]
  // Retired presets must never be offered when adding a provider.
  const selectablePresets = selectableProviderPresets(availablePresets)
  const regularPresets = selectablePresets.filter((p) => !p.featured)
  const featuredPresets = selectablePresets.filter((p) => p.featured)
  const presetDefaultEnvKeys = useMemo(
    () => presets.flatMap((preset) => Object.keys(preset.defaultEnv ?? {})),
    [presets],
  )
  const initialPreset = provider
    ? availablePresets.find((p) => p.id === provider.presetId) ?? fallbackPreset
    : selectablePresets.find((p) => p.id === initialPresetId) ?? selectablePresets[0] ?? fallbackPreset
  // The custom preset's catalog name is a bare English "Custom"; show a localized
  // label that says what it is for.
  const presetLabel = (preset: ProviderPreset) =>
    preset.id === 'custom' ? t('settings.providers.customPreset') : preset.name
  const initialModels = stripModel1mMarkers(provider?.models ?? initialPreset.defaultModels)
  const initialImageGeneration = provider
    ? provider.imageGeneration
    : initialPreset.defaultImageGeneration
  const initialModel1mSupport = getInitialModel1mSupport(
    provider?.models ?? initialPreset.defaultModels,
    provider,
  )
  const initialModelContextInputs = apply1mSupportToContextInputs(
    getModelContextInputs(initialModels, initialPreset, provider),
    initialModel1mSupport,
  )

  const [selectedPreset, setSelectedPreset] = useState<ProviderPreset>(initialPreset)
  const [name, setName] = useState(provider?.name ?? presetLabel(initialPreset))
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? initialPreset.baseUrl)
  // A preset that decides the protocol per model owns this field: the picked value
  // is only the fallback for models no rule matches, so a record carrying a stale
  // one (cc-switch import, a paste, an older save) must not override it.
  const presetDrivesApiFormat = Boolean(selectedPreset.modelApiFormats?.length)
  const [apiFormat, setApiFormat] = useState<ApiFormat>(
    presetDrivesApiFormat
      ? selectedPreset.apiFormat
      : provider?.apiFormat ?? initialPreset.apiFormat ?? 'anthropic',
  )
  const [authStrategy, setAuthStrategy] = useState<ProviderAuthStrategy>(provider?.authStrategy ?? getPresetAuthStrategy(initialPreset))
  const [apiKey, setApiKey] = useState(provider?.apiKey ?? '')
  const [showApiKey, setShowApiKey] = useState(false)
  const [proxyMode, setProxyMode] = useState<ProviderProxyMode>(provider?.proxy?.mode ?? 'follow_global')
  const [proxyUrl, setProxyUrl] = useState(provider?.proxy?.url ?? '')
  // The phone receives only the saved mode: proxy URLs can contain credentials.
  const keepRemoteProxy = browserMode && mode === 'edit' &&
    proxyMode === (provider?.proxy?.mode ?? 'follow_global') && proxyUrl === (provider?.proxy?.url ?? '')
  const proxyUrlInvalid = proxyMode === 'manual' && proxyUrl.trim() !== '' && !isValidHttpProxyUrl(proxyUrl.trim())
  const [notes, setNotes] = useState(provider?.notes ?? '')
  const [compatibility, setCompatibility] = useState(() => compatibilityForm(provider?.requestCompatibility))
  const [models, setModels] = useState<ModelMapping>(initialModels)
  const [model1mSupport, setModel1mSupport] = useState<Model1mSupport>(initialModel1mSupport)
  const [modelContextInputs, setModelContextInputs] = useState<ModelContextInputs>(initialModelContextInputs)
  const [autoCompactWindow, setAutoCompactWindow] = useState(
    provider?.autoCompactWindow !== undefined
      ? String(provider.autoCompactWindow)
      : getPresetAutoCompactWindow(initialPreset),
  )
  const [autoCompactPercent, setAutoCompactPercent] = useState(
    provider?.autoCompactPercent !== undefined
      ? String(provider.autoCompactPercent)
      : getPresetAutoCompactPercent(initialPreset),
  )
  const [toolSearchEnabled, setToolSearchEnabled] = useState(provider?.toolSearchEnabled ?? false)
  const [toolSearchConfirmOpen, setToolSearchConfirmOpen] = useState(false)
  const [disableExperimentalBetas, setDisableExperimentalBetas] = useState(provider?.disableExperimentalBetas ?? false)
  const [supportsNestedToolResultMedia, setSupportsNestedToolResultMedia] = useState(provider?.supportsNestedToolResultMedia ?? true)
  const [imageGeneration, setImageGeneration] = useState<ImageGenerationFormValue>({
    enabled: Boolean(initialImageGeneration),
    model: initialImageGeneration?.model ?? '',
    protocol: initialImageGeneration?.protocol ?? 'openai_images',
    baseUrl: provider?.imageGeneration?.baseUrl ?? '',
    apiKey: provider?.imageGeneration?.apiKey ?? '',
  })
  const [showContextSettings, setShowContextSettings] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [saveFailed, setSaveFailed] = useState(false)
  const [credentialRequired, setCredentialRequired] = useState(false)
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null)
  const [isTesting, setIsTesting] = useState(false)
  const [fetchedModels, setFetchedModels] = useState<ProviderModelInfo[] | null>(null)
  const [modelsErrorCode, setModelsErrorCode] = useState<ProviderModelsErrorCode | null>(null)
  const [modelsErrorMessage, setModelsErrorMessage] = useState<string | null>(null)
  const [isFetchingModels, setIsFetchingModels] = useState(false)
  const modelsRequestRef = useRef(0)
  const [settingsJson, setSettingsJson] = useState('')
  const [settingsJsonError, setSettingsJsonError] = useState<string | null>(null)
  const jsonPastedRef = useRef(false)
  const settingsJsonUserEditedRef = useRef(false)
  const providerProxyBaseUrl = useMemo(() => getProviderProxyBaseUrl(), [])
  const currentProviderSettings = {
    compatibility,
    selectedPreset,
    baseUrl,
    apiFormat,
    authStrategy,
    apiKey,
    models,
    model1mSupport,
    modelContextInputs,
    autoCompactWindow,
    autoCompactPercent,
    toolSearchEnabled,
    disableExperimentalBetas,
    supportsNestedToolResultMedia,
  }
  const providerSettingsRef = useRef(currentProviderSettings)
  providerSettingsRef.current = currentProviderSettings

  // Load current settings.json and merge provider env vars
  useEffect(() => {
    if (browserMode) return
    // Skip if JSON was just populated by user paste
    if (jsonPastedRef.current) {
      jsonPastedRef.current = false
      return
    }
    let cancelled = false
    import('../../api/providers').then(({ providersApi }) => {
      if (cancelled) return
      providersApi.getSettings().then((settings) => {
        if (cancelled || settingsJsonUserEditedRef.current) return
        const {
          compatibility,
          selectedPreset,
          baseUrl,
          apiFormat,
          authStrategy,
          apiKey,
          models,
          model1mSupport,
          modelContextInputs,
          autoCompactWindow,
          autoCompactPercent,
          toolSearchEnabled,
          disableExperimentalBetas,
          supportsNestedToolResultMedia,
        } = providerSettingsRef.current
        const needsProxy = providerNeedsProxy(apiFormat, supportsNestedToolResultMedia)
        const autoCompactWindowEnv = autoCompactWindow.trim()
        const autoCompactPercentEnv = autoCompactPercent.trim()
        const modelContextWindows = buildModelContextWindows(models, modelContextInputs)
        const normalizedModels = normalizeModelMapping(models)
        const runtimeModels = applyModel1mSupportMapping(normalizedModels, model1mSupport)
        const existingEnv = (settings.env as Record<string, string>) || {}
        const cleanedEnv = stripProviderSettingsJsonEnv(existingEnv, presetDefaultEnvKeys)
        const mergedEnv: Record<string, unknown> = {
          ...cleanedEnv,
          ...omitAuthEnv(selectedPreset.defaultEnv),
          ...(writesManagedSettings && settings.providerEnvOwner === provider?.id && typeof existingEnv.CLAUDE_CODE_SUBAGENT_MODEL === 'string'
            ? { CLAUDE_CODE_SUBAGENT_MODEL: existingEnv.CLAUDE_CODE_SUBAGENT_MODEL }
            : {}),
          ...(autoCompactWindowEnv ? { [AUTO_COMPACT_WINDOW_ENV_KEY]: autoCompactWindowEnv } : {}),
          ...(autoCompactPercentEnv ? { [AUTO_COMPACT_PERCENT_ENV_KEY]: autoCompactPercentEnv } : {}),
          ...(Object.keys(modelContextWindows).length > 0
            ? { [MODEL_CONTEXT_WINDOWS_ENV_KEY]: JSON.stringify(modelContextWindows) }
            : {}),
          ANTHROPIC_BASE_URL: needsProxy ? providerProxyBaseUrl : baseUrl,
          ...buildSettingsJsonAuthEnv(needsProxy, authStrategy, apiKey, selectedPreset),
          ANTHROPIC_MODEL: runtimeModels.main,
          ...(runtimeModels.fable ? { ANTHROPIC_DEFAULT_FABLE_MODEL: runtimeModels.fable } : {}),
          ANTHROPIC_DEFAULT_HAIKU_MODEL: runtimeModels.haiku,
          ANTHROPIC_DEFAULT_SONNET_MODEL: runtimeModels.sonnet,
          ANTHROPIC_DEFAULT_OPUS_MODEL: runtimeModels.opus,
        }
        applyToolSearchEnv(mergedEnv, apiFormat, toolSearchEnabled)
        applyDisableExperimentalBetasEnv(mergedEnv, disableExperimentalBetas)
        const merged: Record<string, unknown> = {
          ...settings,
          skipWebFetchPreflight: settings.skipWebFetchPreflight ?? true,
          env: mergedEnv,
        }
        // `model` / `modelContext` are the session's selected default, written by
        // the model picker. They are not part of the provider being added, so
        // showing them here makes a new provider look like it inherits Grok 4.7
        // (or whatever was last selected) and saving would write that back.
        delete merged.model
        delete merged.modelContext
        delete merged.providerEnvOwner
        setSettingsJson(JSON.stringify(writeCompatibilityJson(merged, apiFormat === 'anthropic' ? parseAnthropicBudgetForm(compatibility) : parseCompatibilityForm(compatibility)), null, 2))
      }).catch(() => {
        if (!cancelled && !settingsJsonUserEditedRef.current) {
          setSettingsJson((current) => current.trim() ? current : JSON.stringify({}, null, 2))
        }
      })
    })
    return () => {
      cancelled = true
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPreset.id, providerProxyBaseUrl, browserMode])

  // A fetched list only describes the endpoint and key it came from. cc-switch
  // shipped this without a guard and kept offering the previous provider's
  // models after the user pasted a new key, which reads as the picker lying.
  useEffect(() => {
    // Bumping the token also disowns a probe that is still in flight: it walks
    // up to three candidate endpoints at 15s each, so it can easily outlive the
    // edit and re-fill the picker with the previous credentials' models.
    modelsRequestRef.current += 1
    setFetchedModels(null)
    setModelsErrorCode(null)
    setModelsErrorMessage(null)
    setIsFetchingModels(false)
  }, [baseUrl, apiKey, apiFormat])

  const handlePresetChange = (preset: ProviderPreset) => {
    if (preset.id === MAGPIE_PRESET_ID && onPickMagpie) {
      onPickMagpie()
      return
    }
    settingsJsonUserEditedRef.current = false
    setSelectedPreset(preset)
    setCompatibility(compatibilityForm())
    setName(presetLabel(preset))
    setBaseUrl(preset.baseUrl)
    setImageGeneration({
      enabled: Boolean(preset.defaultImageGeneration),
      model: preset.defaultImageGeneration?.model ?? '',
      protocol: preset.defaultImageGeneration?.protocol ?? 'openai_images',
      baseUrl: '',
      apiKey: '',
    })
    setApiFormat(preset.apiFormat ?? 'anthropic')
    setAuthStrategy(getPresetAuthStrategy(preset))
    const nextModels = stripModel1mMarkers(preset.defaultModels)
    const nextModel1mSupport = getInitialModel1mSupport(preset.defaultModels)
    const nextModelContextInputs = apply1mSupportToContextInputs(
      getModelContextInputs(nextModels, preset),
      nextModel1mSupport,
    )
    setModels(nextModels)
    setModel1mSupport(nextModel1mSupport)
    setModelContextInputs(nextModelContextInputs)
    setAutoCompactWindow(getPresetAutoCompactWindow(preset))
    setAutoCompactPercent(getPresetAutoCompactPercent(preset))
    setToolSearchEnabled(false)
    setToolSearchConfirmOpen(false)
    setDisableExperimentalBetas(false)
    setSupportsNestedToolResultMedia(true)
    setShowContextSettings(false)
    setTestResult(null)
  }

  const allowsAmbientCloudCredential =
    apiFormat === 'google_vertex' || apiFormat === 'bedrock_converse'
  const requiresApiKey = selectedPreset.needsApiKey !== false && !allowsAmbientCloudCredential
  const autoCompactWindowErrorKey = getAutoCompactWindowErrorKey(autoCompactWindow)
  const autoCompactPercentErrorKey = getAutoCompactPercentErrorKey(autoCompactPercent)
  const modelContextWindowErrorSlots = MODEL_SLOTS.filter((slot) => getModelContextWindowErrorKey(modelContextInputs[slot]))
  const compatibilityInvalid = invalidCompatibilityNumber(compatibility.maxOutputTokens)
    || (apiFormat !== 'anthropic' && invalidCompatibilityNumber(compatibility.outputTokenLimit))
  const canSubmit = !compatibilityInvalid && !(!keepRemoteProxy && proxyMode === 'manual' && !isValidHttpProxyUrl(proxyUrl.trim())) && name.trim() && baseUrl.trim() && (mode === 'edit' || !requiresApiKey || apiKey.trim()) && models.main.trim() && (!imageGeneration.enabled || imageGeneration.model.trim()) && !settingsJsonError && !autoCompactWindowErrorKey && !autoCompactPercentErrorKey && modelContextWindowErrorSlots.length === 0
  const normalizedBaseUrl = normalizeProviderBaseUrl(baseUrl)
  const isPresetDefaultEndpoint = normalizedBaseUrl === normalizeProviderBaseUrl(selectedPreset.baseUrl)
  const apiKeyUrl = isPresetDefaultEndpoint ? selectedPreset.apiKeyUrl?.trim() : undefined
  const promoText = isPresetDefaultEndpoint ? selectedPreset.promoText?.trim() : undefined
  const displayedSettingsJson = showApiKey
    ? settingsJson
    : maskSettingsJsonSecrets(settingsJson)
  const regionalEndpointItems = (selectedPreset.regionalEndpoints ?? []).map((endpoint) => ({
    value: endpoint.baseUrl,
    label: endpoint.region === 'cn_zh'
      ? t('settings.providers.regionChina')
      : endpoint.region === 'global_en'
        ? t('settings.providers.regionGlobal')
        : endpoint.region,
    description: endpoint.baseUrl,
    icon: endpoint.region === 'cn_zh'
      ? <MapPin size={16} strokeWidth={1.75} aria-hidden="true" />
      : endpoint.region === 'global_en'
        ? <Globe size={16} strokeWidth={1.75} aria-hidden="true" />
        : <Link size={16} strokeWidth={1.75} aria-hidden="true" />,
  }))
  const selectedRegionalEndpointUrl = regionalEndpointItems.find(
    (option) => normalizeProviderBaseUrl(option.value) === normalizedBaseUrl,
  )?.value ?? ''
  // A hand-typed or pasted baseUrl may match no regional endpoint; the old
  // native select went blank there, but the Dropdown trigger needs real text.
  const selectedRegionalEndpointLabel = regionalEndpointItems.find(
    (item) => item.value === selectedRegionalEndpointUrl,
  )?.label ?? t('settings.providers.regionCustom')
  const apiFormatItems = [
    {
      value: 'anthropic' as const,
      label: t('settings.providers.apiFormatAnthropic'),
      icon: <Network size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'openai_chat' as const,
      label: t('settings.providers.apiFormatOpenaiChat'),
      icon: <MessagesSquare size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'openai_responses' as const,
      label: t('settings.providers.apiFormatOpenaiResponses'),
      icon: <Route size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'gemini' as const,
      label: t('settings.providers.apiFormatGemini'),
      icon: <Layers size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'google_vertex' as const,
      label: t('settings.providers.apiFormatGoogleVertex'),
      icon: <Cloud size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'bedrock_converse' as const,
      label: t('settings.providers.apiFormatBedrockConverse'),
      icon: <Server size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'azure_openai' as const,
      label: t('settings.providers.apiFormatAzureOpenai'),
      icon: <Globe size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
  ]
  const selectedApiFormatLabel = apiFormatItems.find((item) => item.value === apiFormat)?.label ?? t('settings.providers.apiFormatAnthropic')
  const authStrategyItems = [
    {
      value: 'auth_token' as const,
      label: t('settings.providers.authStrategyAuthToken'),
      description: t('settings.providers.authStrategyAuthTokenDesc'),
      icon: <KeyRound size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'auth_token_empty_api_key' as const,
      label: t('settings.providers.authStrategyAuthTokenEmptyApiKey'),
      description: t('settings.providers.authStrategyAuthTokenEmptyApiKeyDesc'),
      icon: <KeySquare size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'api_key' as const,
      label: t('settings.providers.authStrategyApiKey'),
      description: t('settings.providers.authStrategyApiKeyDesc'),
      icon: <Key size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'dual_same_token' as const,
      label: t('settings.providers.authStrategyDualSameToken'),
      description: t('settings.providers.authStrategyDualSameTokenDesc'),
      icon: <ArrowLeftRight size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'dual_dummy' as const,
      label: t('settings.providers.authStrategyDualDummy'),
      description: t('settings.providers.authStrategyDualDummyDesc'),
      icon: <Wrench size={16} strokeWidth={1.75} aria-hidden="true" />,
    },
  ] satisfies Array<{ value: ProviderAuthStrategy; label: string; description: string; icon: ReactNode }>
  const selectedAuthStrategyLabel = authStrategyItems.find((item) => item.value === authStrategy)?.label ?? t('settings.providers.authStrategyAuthToken')
  const toolSearchUnsupported = apiFormat !== 'anthropic'
  const nestedToolResultMediaUnsupported = apiFormat !== 'anthropic'
  const nestedToolResultMediaDescription = nestedToolResultMediaUnsupported
    ? t('settings.providers.nestedToolResultMediaUnsupported')
    : t('settings.providers.nestedToolResultMediaDesc')
  const toolSearchDescription = toolSearchUnsupported
    ? t('settings.providers.toolSearchUnsupported')
    : t('settings.providers.toolSearchDesc')
  const configuredContextWindows = buildModelContextWindows(models, modelContextInputs)
  const configuredContextSummary = Object.entries(configuredContextWindows)
    .filter(([model], index, entries) => entries.findIndex(([candidate]) => candidate === model) === index)
    .map(([model, value]) => `${model}: ${formatContextWindow(value)}`)
  const parsedFallbackContextWindow = parseAutoCompactWindowInput(autoCompactWindow)
  const parsedAutoCompactPercentSummary = parseAutoCompactPercentInput(autoCompactPercent)
  const fallbackContextSummary = parsedFallbackContextWindow !== undefined
    ? t('settings.providers.contextFallbackSummary', {
      tokens: formatContextWindow(parsedFallbackContextWindow),
    })
    : t('settings.providers.contextFallbackAuto')
  const percentContextSummary = parsedAutoCompactPercentSummary !== undefined
    ? t('settings.providers.contextPercentSummary', {
      percent: String(parsedAutoCompactPercentSummary),
    })
    : null
  const contextSummaryParts = [
    ...configuredContextSummary,
    ...(configuredContextSummary.length > 0 || parsedFallbackContextWindow !== undefined ? [fallbackContextSummary] : []),
    ...(percentContextSummary ? [percentContextSummary] : []),
  ]
  const contextSummary = contextSummaryParts.length > 0
    ? contextSummaryParts.join(' · ')
    : t('settings.providers.contextSummaryAuto')
  const shouldShowContextFields = showContextSettings || modelContextWindowErrorSlots.length > 0 || !!autoCompactWindowErrorKey || !!autoCompactPercentErrorKey
  const handleAutoCompactWindowChange = (value: string) => {
    setAutoCompactWindow(value)
    setSettingsJson((current) => updateSettingsJsonAutoCompactWindow(current, value))
  }
  const handleAutoCompactPercentChange = (value: string) => {
    setAutoCompactPercent(value)
    setSettingsJson((current) => updateSettingsJsonAutoCompactPercent(current, value))
  }
  const handleBaseUrlChange = (value: string) => {
    setBaseUrl(value)
    setSettingsJson((current) => updateSettingsJsonProviderConnection(current, apiFormat, authStrategy, apiKey, selectedPreset, value, providerProxyBaseUrl, toolSearchEnabled, disableExperimentalBetas, supportsNestedToolResultMedia))
  }
  const handleApiKeyChange = (value: string) => {
    setApiKey(value)
    setSettingsJson((current) => updateSettingsJsonProviderConnection(current, apiFormat, authStrategy, value, selectedPreset, baseUrl, providerProxyBaseUrl, toolSearchEnabled, disableExperimentalBetas, supportsNestedToolResultMedia))
  }
  const handleCompatibilityChange = (value: RequestCompatibilityForm) => {
    setCompatibility(value)
    if (invalidCompatibilityNumber(value.maxOutputTokens) || (apiFormat !== 'anthropic' && invalidCompatibilityNumber(value.outputTokenLimit))) return
    setSettingsJson((current) => {
      try {
        return JSON.stringify(writeCompatibilityJson(JSON.parse(current || '{}'), apiFormat === 'anthropic' ? parseAnthropicBudgetForm(value) : parseCompatibilityForm(value)), null, 2)
      } catch {
        return current
      }
    })
  }
  const handleApiFormatChange = (value: ApiFormat) => {
    setApiFormat(value)
    setSettingsJson((current) => {
      const connected = updateSettingsJsonProviderConnection(current, value, authStrategy, apiKey, selectedPreset, baseUrl, providerProxyBaseUrl, toolSearchEnabled, disableExperimentalBetas, supportsNestedToolResultMedia)
      try {
        return JSON.stringify(writeCompatibilityJson(JSON.parse(connected), value === 'anthropic' ? parseAnthropicBudgetForm(compatibility) : parseCompatibilityForm(compatibility)), null, 2)
      } catch {
        return connected
      }
    })
  }
  const handleAuthStrategyChange = (value: ProviderAuthStrategy) => {
    setAuthStrategy(value)
    setSettingsJson((current) => updateSettingsJsonProviderConnection(current, apiFormat, value, apiKey, selectedPreset, baseUrl, providerProxyBaseUrl, toolSearchEnabled, disableExperimentalBetas, supportsNestedToolResultMedia))
  }
  const handleNestedToolResultMediaToggle = (enabled: boolean) => {
    if (nestedToolResultMediaUnsupported) return
    setSupportsNestedToolResultMedia(enabled)
    setSettingsJson((current) => updateSettingsJsonProviderConnection(
      current,
      apiFormat,
      authStrategy,
      apiKey,
      selectedPreset,
      baseUrl,
      providerProxyBaseUrl,
      toolSearchEnabled,
      disableExperimentalBetas,
      enabled,
    ))
  }

  const handleToolSearchToggle = (enabled: boolean) => {
    if (toolSearchUnsupported) return
    if (enabled) {
      setToolSearchConfirmOpen(true)
      return
    }
    setToolSearchEnabled(false)
    setSettingsJson((current) => updateSettingsJsonToolSearch(current, apiFormat, false))
  }
  const confirmToolSearchEnable = () => {
    setToolSearchEnabled(true)
    setSettingsJson((current) => updateSettingsJsonToolSearch(current, apiFormat, true))
    setToolSearchConfirmOpen(false)
  }
  const handleDisableExperimentalBetasToggle = (disabled: boolean) => {
    setDisableExperimentalBetas(disabled)
    setSettingsJson((current) => updateSettingsJsonDisableExperimentalBetas(current, disabled))
  }

  const handleModelChange = (slot: ModelSlot, value: string) => {
    const hasMarker = hasModel1mMarker(value)
    const nextModels = { ...models, [slot]: stripModel1mMarker(value) }
    const nextModel1mSupport = hasMarker
      ? { ...model1mSupport, [slot]: true }
      : model1mSupport
    const nextInputs = {
      ...modelContextInputs,
      [slot]: getModelContextInputValue(nextModels[slot], selectedPreset, provider),
    }
    const nextInputsWith1mSupport = apply1mSupportToContextInput(
      nextInputs,
      slot,
      nextModel1mSupport[slot],
      // The field was just re-derived for the new model id, so there is nothing
      // left over from a previous 1M tick to revert.
      nextInputs[slot],
    )
    setModels(nextModels)
    setModel1mSupport(nextModel1mSupport)
    setModelContextInputs(nextInputsWith1mSupport)
    setSettingsJson((current) => updateSettingsJsonModelContextWindows(
      updateSettingsJsonModels(current, normalizeModelMapping(nextModels), nextModel1mSupport),
      buildModelContextWindows(nextModels, nextInputsWith1mSupport),
    ))
  }
  const handleModel1mSupportChange = (slot: ModelSlot, enabled: boolean) => {
    const nextModel1mSupport = { ...model1mSupport, [slot]: enabled }
    // Rolls back to the preset window rather than the saved provider one: a
    // provider saved while the box was ticked already holds the 1,000,000 the
    // user is now taking back.
    const nextInputs = apply1mSupportToContextInput(
      modelContextInputs,
      slot,
      enabled,
      getPresetContextInputValue(models[slot], selectedPreset),
    )
    setModel1mSupport(nextModel1mSupport)
    setModelContextInputs(nextInputs)
    setSettingsJson((current) => updateSettingsJsonModelContextWindows(
      updateSettingsJsonModels(current, normalizeModelMapping(models), nextModel1mSupport),
      buildModelContextWindows(models, nextInputs),
    ))
  }
  const handleModelContextWindowChange = (slot: ModelSlot, value: string) => {
    const nextInputs = { ...modelContextInputs, [slot]: value }
    setModelContextInputs(nextInputs)
    setSettingsJson((current) => updateSettingsJsonModelContextWindows(
      current,
      buildModelContextWindows(models, nextInputs),
    ))
  }
  const hasModelsBaseUrl = Boolean(baseUrl.trim())
  const hasModelsApiKey = Boolean(apiKey.trim())
  const canFetchModels = hasModelsBaseUrl && (hasModelsApiKey || allowsAmbientCloudCredential)
  const handleFetchModels = async () => {
    if (!canFetchModels || isFetchingModels) return
    const requestId = modelsRequestRef.current + 1
    modelsRequestRef.current = requestId
    setIsFetchingModels(true)
    setModelsErrorCode(null)
    setModelsErrorMessage(null)
    try {
      // Upstream failures arrive as a resolved `ok: false`, so the catch below
      // only covers our own server being unreachable.
      // Probe through the proxy this provider will actually use for chat.
      const probeProxy = proxyMode === 'direct'
        ? { mode: proxyMode }
        : proxyMode === 'manual' && isValidHttpProxyUrl(proxyUrl.trim())
          ? { mode: proxyMode, url: proxyUrl.trim() }
          : undefined
      const result = await fetchModels({
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim(),
        ...((apiFormat === 'gemini' || apiFormat === 'google_vertex' || apiFormat === 'bedrock_converse' || apiFormat === 'azure_openai') && { apiFormat }),
        ...(probeProxy && { proxy: probeProxy }),
      })
      // The form moved on while we were probing — this answer describes a base
      // URL or key the user no longer has typed in.
      if (modelsRequestRef.current !== requestId) return
      if (result.ok) {
        setFetchedModels(result.models)
        // The picker that just appeared is easy to miss below the button, so
        // point the user at it. Empty lists already render an inline notice.
        if (result.models.length > 0) {
          addToast({
            type: 'success',
            message: t('settings.providers.fetchModelsToast'),
          })
        }
      } else {
        setFetchedModels(null)
        setModelsErrorCode(result.errorCode)
        setModelsErrorMessage(result.message?.trim() || null)
      }
    } catch {
      if (modelsRequestRef.current !== requestId) return
      setFetchedModels(null)
      setModelsErrorCode('unknown')
      setModelsErrorMessage(null)
    } finally {
      // The config-change effect already cleared the flag for a discarded
      // request; clearing it again here would race a newer fetch.
      if (modelsRequestRef.current === requestId) setIsFetchingModels(false)
    }
  }
  const modelsErrorText = modelsErrorCode ? t(providerModelsErrorKey(modelsErrorCode)) : null
  // The server keeps the upstream's own wording, which is the only thing that
  // separates a 200-cloaked auth failure (智谱 answers `{"msg":"身份验证失败。"}`
  // with HTTP 200, classified `not-supported`) from a provider that genuinely
  // publishes no model list. Display-only: nothing branches on this text.
  const modelsErrorUpstream = modelsErrorMessage && modelsErrorMessage !== modelsErrorText
    ? modelsErrorMessage
    : null
  // A path-bound gateway reports every model under one owner, so grouping by owner
  // collapses the whole list into a single bucket. Group by the endpoint each model
  // actually routes to instead: it is what distinguishes them, and it surfaces the
  // otherwise invisible per-model routing where the user picks a model.
  const modelPickerGroups = useMemo(() => {
    const fallbackGroup = t('settings.providers.fetchModelsGroupOther')
    const models = fetchedModels ?? []
    const rules = selectedPreset.modelApiFormats
    if (!rules?.length) return groupProviderModels(models, fallbackGroup)
    const endpointByFormat: Record<ModelApiFormat, string> = {
      anthropic: '/messages',
      openai_chat: '/chat/completions',
      openai_responses: '/responses',
      gemini: ':generateContent',
      google_vertex: 'Vertex AI',
      bedrock_converse: '/converse',
      azure_openai: 'Azure OpenAI',
    }
    return groupProviderModels(
      models.map((model) => ({
        ...model,
        ownedBy: endpointByFormat[resolveModelApiFormat(rules, model.id) ?? selectedPreset.apiFormat],
      })),
      fallbackGroup,
    )
  }, [fetchedModels, selectedPreset, t])
  const renderPresetButton = (preset: ProviderPreset) => (
    <SettingsPill
      key={preset.id}
      aria-label={presetLabel(preset)}
      className="relative"
      tone="terracotta"
      selected={selectedPreset.id === preset.id}
      onClick={() => handlePresetChange(preset)}
    >
      {SPONSOR_LOGOS[preset.id] && <img src={SPONSOR_LOGOS[preset.id]} alt="" className="size-4 rounded-[var(--radius-sm)] object-contain" />}
      {presetLabel(preset)}
      {SPONSOR_LOGOS[preset.id] && <Star size={12} strokeWidth={1.75} className="fill-[var(--color-warning)] text-[var(--color-warning)]" aria-label={t('settings.providers.sponsor')} />}
      {preset.isNew && (
        <Badge tone="warning" size="xs" pill={false} className="absolute -right-1 -top-2">
          {t('settings.providers.new')}
        </Badge>
      )}
    </SettingsPill>
  )

  const handleSubmit = async () => {
    if (!canSubmit || isSubmitting) return
    const storedCompatibility = apiFormat === 'anthropic' ? parseAnthropicBudgetForm(compatibility) : parseCompatibilityForm(compatibility)
    const normalizedModels = normalizeModelMapping(models)
    const parsedAutoCompactWindow = parseAutoCompactWindowInput(autoCompactWindow)
    const parsedAutoCompactPercent = parseAutoCompactPercentInput(autoCompactPercent)
    const parsedModelContextWindows = buildModelContextWindows(models, modelContextInputs)
    const storedModel1mSupport = hasAnyModel1mSupport(model1mSupport)
      ? model1mSupport
      : undefined
    const storedImageGeneration = imageGeneration.enabled
      ? {
          model: imageGeneration.model.trim(),
          protocol: imageGeneration.protocol,
          ...(imageGeneration.baseUrl.trim() ? { baseUrl: imageGeneration.baseUrl.trim() } : {}),
          ...(imageGeneration.apiKey.trim() ? { apiKey: imageGeneration.apiKey.trim() } : {}),
        }
      : undefined
    const storedProxy = proxyMode === 'manual'
      ? { mode: proxyMode, url: proxyUrl.trim() }
      : proxyMode === 'follow_global'
        ? null
        : { mode: proxyMode }
    setIsSubmitting(true)
    setSaveFailed(false)
    setCredentialRequired(false)
    try {
      // Write the edited cc-haha settings.json first so provider-specific model
      // settings never conflict with the user's global ~/.claude/settings.json.
      if (!browserMode && writesManagedSettings && provider && settingsJson.trim()) {
        const parsed = restoreSettingsJsonSecrets(JSON.parse(settingsJson), settingsJson, apiKey)
        const { providersApi } = await import('../../api/providers')
        const settings = writeCompatibilityJson(parsed, storedCompatibility)
        delete settings.requestCompatibility
        // The editor never owns the session default model. updateSettings merges
        // by replacing the whole object, so omitting these keys keeps the
        // model picker's selection instead of clearing it.
        delete settings.model
        delete settings.modelContext
        await providersApi.updateSettings(settings, provider.id)
      }

      if (mode === 'create') {
        await createProvider({
          presetId: selectedPreset.id,
          name: name.trim(),
          apiKey: apiKey.trim(),
          authStrategy,
          baseUrl: baseUrl.trim(),
          apiFormat,
          ...(storedCompatibility ? { requestCompatibility: storedCompatibility } : {}),
          models: normalizedModels,
          ...(storedModel1mSupport !== undefined && { model1mSupport: storedModel1mSupport }),
          ...(parsedAutoCompactWindow !== undefined && { autoCompactWindow: parsedAutoCompactWindow }),
          ...(parsedAutoCompactPercent !== undefined && { autoCompactPercent: parsedAutoCompactPercent }),
          ...(Object.keys(parsedModelContextWindows).length > 0 && { modelContextWindows: parsedModelContextWindows }),
          toolSearchEnabled,
          ...(disableExperimentalBetas && { disableExperimentalBetas }),
          supportsNestedToolResultMedia,
          ...(storedImageGeneration !== undefined && { imageGeneration: storedImageGeneration }),
          ...(storedProxy && { proxy: storedProxy }),
          notes: notes.trim() || undefined,
        })
      } else if (provider) {
        const input: UpdateProviderInput = {
          name: name.trim(),
          baseUrl: baseUrl.trim(),
          authStrategy,
          apiFormat,
          requestCompatibility: storedCompatibility ?? null,
          models: normalizedModels,
          model1mSupport: storedModel1mSupport ?? null,
          autoCompactWindow: parsedAutoCompactWindow ?? null,
          autoCompactPercent: parsedAutoCompactPercent ?? null,
          modelContextWindows: Object.keys(parsedModelContextWindows).length > 0
            ? parsedModelContextWindows
            : null,
          toolSearchEnabled,
          disableExperimentalBetas,
          supportsNestedToolResultMedia,
          imageGeneration: storedImageGeneration ?? null,
          ...(!keepRemoteProxy && { proxy: storedProxy }),
          notes: notes.trim() || undefined,
        }
        if (apiKey.trim()) input.apiKey = apiKey.trim()
        await updateProvider(provider.id, input)
      }
      await fetchSettings()
      onClose()
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 &&
        error.body && typeof error.body === 'object' && 'error' in error.body &&
        error.body.error === 'PROVIDER_SETTINGS_OWNER_CHANGED') {
        await fetchProviders()
      }
      setCredentialRequired(browserMode && error instanceof ApiError &&
        !!error.body && typeof error.body === 'object' && 'code' in error.body &&
        error.body.code === 'REMOTE_PROVIDER_CREDENTIAL_REQUIRED')
      setSaveFailed(true)
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleClose = () => {
    if (isSubmitting) return
    onClose()
  }

  const handleTest = async () => {
    if (!baseUrl.trim() || !models.main.trim() || compatibilityInvalid) return
    const formCompatibility = apiFormat === 'anthropic' ? parseAnthropicBudgetForm(compatibility) : parseCompatibilityForm(compatibility)
    setIsTesting(true)
    setTestResult(null)
    try {
      let result: ProviderTestResult
      const proxyFormValue = proxyMode === 'manual'
        ? { mode: proxyMode, url: proxyUrl.trim() }
        : proxyMode === 'follow_global'
          ? null
          : { mode: proxyMode }
      const savedConfigUnchanged = mode === 'edit' && provider && !apiKey.trim() &&
        baseUrl.trim() === provider.baseUrl.trim() &&
        apiFormat === provider.apiFormat &&
        authStrategy === provider.authStrategy &&
        supportsNestedToolResultMedia === (provider.supportsNestedToolResultMedia ?? true) &&
        JSON.stringify(formCompatibility) === JSON.stringify(provider.requestCompatibility) &&
        JSON.stringify(proxyFormValue ?? null) === JSON.stringify(provider.proxy ?? null)
      if (savedConfigUnchanged && provider) {
        result = await useProviderStore.getState().testProvider(provider.id, {
          modelId: models.main.trim(),
        })
      } else {
        if (requiresApiKey && !apiKey.trim()) return
        result = await testConfig({
          baseUrl: baseUrl.trim(),
          apiKey: apiKey.trim() || (allowsAmbientCloudCredential ? '' : selectedPreset.defaultEnv?.ANTHROPIC_AUTH_TOKEN || 'local'),
          modelId: models.main.trim(),
          authStrategy,
          apiFormat,
          supportsNestedToolResultMedia,
          presetId: selectedPreset.id,
          ...(proxyFormValue ? { proxy: proxyFormValue } : {}),
          ...(formCompatibility ? { requestCompatibility: formCompatibility } : {}),
        })
      }
      setTestResult(result)
    } catch {
      setTestResult({ connectivity: { success: false, latencyMs: 0, error: t('settings.providers.requestFailed') } })
    } finally {
      setIsTesting(false)
    }
  }

  return (
    <>
      <Modal
      open={open}
      onClose={handleClose}
      title={mode === 'create' ? t('settings.providers.addTitle') : t('settings.providers.editTitle')}
      width={860}
      footer={
        <>
          <Button variant="secondary" onClick={handleClose} disabled={isSubmitting}>{t('common.cancel')}</Button>
          <Button onClick={handleSubmit} disabled={!canSubmit || isSubmitting} loading={isSubmitting}>
            {mode === 'create' ? t('common.add') : t('common.save')}
          </Button>
        </>
      }
    >
      <div className="flex min-w-0 flex-col gap-4">
        {browserMode && <p className="text-xs leading-5 text-[var(--color-text-secondary)]">{t('h5Settings.providerPrivacy')}</p>}
        {saveFailed && <p role="alert" className="text-[13px] text-[var(--color-error)]">{t(credentialRequired ? 'h5Settings.credentialRequired' : 'publicAccess.genericError')}</p>}
        {/* Preset chips */}
        {mode === 'create' && (
          <div>
            <span className={cx(FORM_SECTION_LABEL, 'mb-2')}>{t('settings.providers.preset')}</span>
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-1.5">
                {regularPresets.map(renderPresetButton)}
              </div>
              {featuredPresets.length > 0 && (
                <div className="flex flex-wrap gap-1.5 border-t border-[var(--color-border)] pt-2">
                  {featuredPresets.map(renderPresetButton)}
                </div>
              )}
            </div>
          </div>
        )}

        <Input label={t('settings.providers.name')} required value={name} onChange={(e) => setName(e.target.value)} placeholder={t('settings.providers.namePlaceholder')} />

        {regionalEndpointItems.length > 1 && (
          <div className="flex flex-col gap-1">
            <span className={FORM_FIELD_LABEL}>{t('settings.providers.endpointRegion')}</span>
            <Dropdown<string>
              items={regionalEndpointItems}
              value={selectedRegionalEndpointUrl}
              onChange={handleBaseUrlChange}
              label={t('settings.providers.endpointRegion')}
              width="100%"
              className="block w-full"
              trigger={
                <Button variant="secondary" size="md" block className="h-10 gap-3">
                  <span className="min-w-0 flex-1 truncate text-left">{selectedRegionalEndpointLabel}</span>
                  <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
                </Button>
              }
            />
          </div>
        )}

        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1">
            <label htmlFor={baseUrlInputId} className={FORM_FIELD_LABEL}>
              {t('settings.providers.baseUrl')}
              <span className="ml-0.5 text-[var(--color-error)]">*</span>
            </label>
            <Tooltip
              content={t(apiFormat === 'google_vertex' ? 'settings.providers.baseUrlTooltipGoogleVertex' : 'settings.providers.baseUrlTooltip')}
              placement="bottom-start"
              className="[overflow-wrap:anywhere]"
            >
              <IconButton
                icon={<Info size={12} strokeWidth={1.75} aria-hidden="true" />}
                label={t('settings.providers.baseUrlHelp')}
                showTooltip={false}
                size="2xs"
                tone="muted"
              />
            </Tooltip>
          </div>
          <Input
            id={baseUrlInputId}
            required
            value={baseUrl}
            onChange={(e) => handleBaseUrlChange(e.target.value)}
            placeholder={t(apiFormat === 'google_vertex' ? 'settings.providers.baseUrlPlaceholderGoogleVertex' : 'settings.providers.baseUrlPlaceholder')}
            hint={apiFormat === 'google_vertex'
              ? <span className="[overflow-wrap:anywhere]">{t('settings.providers.baseUrlHintGoogleVertex')}</span>
              : undefined}
            className="font-mono text-[13px]"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="provider-api-key" className={FORM_FIELD_LABEL}>
            {t('settings.providers.apiKey')}
            {mode === 'create' && requiresApiKey && <span className="text-[var(--color-error)] ml-0.5">*</span>}
          </label>
          <div className="relative">
            <input
              id="provider-api-key"
              autoComplete="off"
              spellCheck={false}
              type={showApiKey ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => handleApiKeyChange(e.target.value)}
              placeholder="sk-..."
              className={cx(FIELD_BASE_CLASSES, FIELD_SIZE_CLASSES.lg, fieldStateClasses(false), 'pr-10')}
            />
            <IconButton
              icon={showApiKey
                ? <EyeOff size={14} strokeWidth={1.75} aria-hidden="true" />
                : <Eye size={14} strokeWidth={1.75} aria-hidden="true" />}
              label={t(showApiKey ? 'settings.providers.hideApiKey' : 'settings.providers.showApiKey')}
              showTooltip={false}
              size="sm"
              tone="muted"
              onClick={() => setShowApiKey((visible) => !visible)}
              className="absolute right-1.5 top-1/2 -translate-y-1/2"
            />
          </div>
          {apiFormat === 'google_vertex' && (
            <p className={FORM_HINT}>{t('settings.providers.apiKeyHintGoogleVertex')}</p>
          )}
          {apiFormat === 'bedrock_converse' && (
            <p className={FORM_HINT}>{t('settings.providers.apiKeyHintBedrockConverse')}</p>
          )}
        </div>

        {(apiKeyUrl || promoText) && (
          <div className="-mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
            {apiKeyUrl && (
              <button
                type="button"
                onClick={() => openExternalUrl(apiKeyUrl)}
                className="group inline-flex h-6 w-fit cursor-pointer items-center gap-1 rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] px-2 text-[11px] font-medium leading-none text-[var(--color-text-accent)] transition-colors hover:bg-[var(--color-surface-hover)] focus:outline-none focus:shadow-[var(--shadow-focus-ring)]"
              >
                <KeyRound size={12} strokeWidth={1.75} aria-hidden="true" />
                {t('settings.providers.getApiKey')}
                <ArrowUpRight size={11} strokeWidth={1.75} aria-hidden="true" className="opacity-60 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
              </button>
            )}
            {promoText && (
              apiKeyUrl ? (
                <button
                  type="button"
                  onClick={() => openExternalUrl(apiKeyUrl)}
                  className="group inline-flex min-w-0 cursor-pointer items-start gap-1 text-left text-[11px] leading-5 text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-accent)] focus:outline-none focus:shadow-[var(--shadow-focus-ring)]"
                >
                  <span>{promoText}</span>
                  <ArrowUpRight size={11} strokeWidth={1.75} aria-hidden="true" className="mt-1 shrink-0 opacity-50 transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5" />
                </button>
              ) : (
                <span className="text-[11px] leading-5 text-[var(--color-text-tertiary)]">{promoText}</span>
              )
            )}
          </div>
        )}

        {/* Model Mapping */}
        <div>
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className={FORM_SECTION_LABEL}>{t('settings.providers.modelMapping')}</span>
            {!browserMode && <Button
              variant="secondary"
              size="base"
              onClick={handleFetchModels}
              disabled={!canFetchModels}
              loading={isFetchingModels}
              icon={<CloudDownload size={14} strokeWidth={1.75} aria-hidden="true" />}
            >
              {t('settings.providers.fetchModels')}
            </Button>}
          </div>
          {browserMode ? null : (!hasModelsApiKey && !allowsAmbientCloudCredential) ? (
            <p className={cx(FORM_HINT, 'mb-2')}>{t('settings.providers.fetchModelsApiKeyHint')}</p>
          ) : !hasModelsBaseUrl ? (
            <p className={cx(FORM_HINT, 'mb-2')}>{t('settings.providers.fetchModelsHint')}</p>
          ) : modelsErrorCode ? (
            <div role="alert" className="mb-2 flex flex-col gap-0.5">
              <p className="text-[11px] text-[var(--color-error)]">{modelsErrorText}</p>
              {modelsErrorUpstream && (
                <p className="break-words text-[11px] text-[var(--color-text-tertiary)]">
                  {t('settings.providers.fetchModelsErrorUpstream')} {modelsErrorUpstream}
                </p>
              )}
            </div>
          ) : fetchedModels && fetchedModels.length === 0 ? (
            <p className={cx(FORM_HINT, 'mb-2')}>{t('settings.providers.fetchModelsEmpty')}</p>
          ) : fetchedModels ? (
            <p className="mb-2 text-[11px] text-[var(--color-text-secondary)]">
              {t('settings.providers.fetchModelsLoaded', { count: fetchedModels.length })}
            </p>
          ) : (
            <p className={cx(FORM_HINT, 'mb-2')}>{t('settings.providers.fetchModelsSupportHint')}</p>
          )}
          <div className={browserMode ? "grid grid-cols-1 sm:grid-cols-2 gap-2" : "grid grid-cols-2 gap-2"}>
            {MODEL_SLOTS.map((slot) => {
              const label = t(MODEL_SLOT_LABEL_KEYS[slot])
              const pickLabel = t('settings.providers.fetchModelsPick', { label })
              return (
                <div key={slot} className="min-w-0">
                  <ModelIdCombobox
                    label={label}
                    required={slot === 'main'}
                    value={models[slot] ?? ''}
                    onChange={(value) => handleModelChange(slot, value)}
                    placeholder={
                      // Fable is the one slot that does not fall back to the
                      // main model: an empty value leaves the choice to the
                      // runtime, which resolves it to the provider's Opus-tier
                      // model (third-party) or a real Fable model (official).
                      slot === 'main'
                        ? t('settings.providers.modelIdPlaceholder')
                        : slot === 'fable'
                          ? t('settings.providers.fableModelPlaceholder')
                          : t('settings.providers.sameAsMain')
                    }
                    groups={modelPickerGroups}
                    pickerLabel={pickLabel}
                    noMatchesLabel={t('model.noMatches')}
                    moreResultsLabel={t('settings.providers.fetchModelsMoreResults')}
                  />
                  <Tooltip content={t('settings.providers.model1mSupportTooltip')} placement="bottom-start">
                    <label className="mt-1 inline-flex h-6 w-fit cursor-pointer items-center gap-1.5 rounded-[var(--radius-sm)] px-1 text-xs text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]">
                      {/* Named per slot rather than by the shared visible "1M" text. */}
                      <input
                        type="checkbox"
                        checked={model1mSupport[slot]}
                        onChange={(e) => handleModel1mSupportChange(slot, e.target.checked)}
                        aria-label={t('settings.providers.model1mSupportAria', { slot })}
                        className="h-3.5 w-3.5 shrink-0 rounded-[var(--radius-xs)] border-[var(--color-border-strong)] accent-[var(--color-brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                      />
                      <span>{t('settings.providers.model1mSupportShort')}</span>
                    </label>
                  </Tooltip>
                </div>
              )
            })}
          </div>
          <p className={cx(FORM_HINT, 'mt-2')}>
            {t('settings.providers.model1mSupportHint')}
          </p>
        </div>

        <Input label={t('settings.providers.notes')} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('settings.providers.notesPlaceholder')} />

        {/* API Format — a preset only owns this field when it routes per model;
            every other preset starts on its own format but stays switchable. */}
        {!presetDrivesApiFormat ? (
          <div className="flex flex-col gap-1">
            <span className={FORM_FIELD_LABEL}>{t('settings.providers.apiFormat')}</span>
            <Dropdown<ApiFormat>
              items={apiFormatItems}
              value={apiFormat}
              onChange={handleApiFormatChange}
              width="100%"
              className="block w-full"
              trigger={
                <Button variant="secondary" size="md" block className="h-10 gap-3">
                  <span className="min-w-0 flex-1 truncate text-left">{selectedApiFormatLabel}</span>
                  <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
                </Button>
              }
            />
            {apiFormat !== 'anthropic' && (
              <p className={FORM_HINT}>{t('settings.providers.proxyHint')}</p>
            )}
            {apiFormat === 'google_vertex' && (
              isVertexBaseUrlMissingProjectPath(baseUrl) ? (
                <p
                  data-testid="vertex-api-format-base-url-hint"
                  className="rounded-[var(--radius-md)] border border-[var(--color-warning)] bg-[var(--color-warning-container)] px-3 py-2 text-xs leading-5 text-[var(--color-on-warning-container)] [overflow-wrap:anywhere]"
                >
                  {t('settings.providers.apiFormatGoogleVertexBareUrlHint')}
                </p>
              ) : (
                <p data-testid="vertex-api-format-base-url-hint" className={cx(FORM_HINT, '[overflow-wrap:anywhere]')}>
                  {t('settings.providers.apiFormatGoogleVertexBaseUrlHint')}
                </p>
              )
            )}
            {/* The preset's own endpoint is still in the field above; a custom
                preset brings none, so there is nothing to warn about. */}
            {apiFormat !== selectedPreset.apiFormat && Boolean(selectedPreset.baseUrl) && (
              <p className={FORM_HINT}>{t('settings.providers.apiFormatOverrideHint')}</p>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <span className={FORM_FIELD_LABEL}>{t('settings.providers.apiFormat')}</span>
            <div className="rounded-[var(--radius-card-inner)] bg-[var(--color-surface-container)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">
              {selectedApiFormatLabel}
            </div>
            <p className={FORM_HINT}>{t('settings.providers.apiFormatPerModelHint')}</p>
          </div>
        )}

        <ProviderRequestCompatibilityFields value={compatibility} apiFormat={apiFormat} onChange={handleCompatibilityChange} />

        {apiFormat === 'anthropic' && (
          <div className="flex flex-col gap-1">
            <span className={FORM_FIELD_LABEL}>{t('settings.providers.authStrategy')}</span>
            <Dropdown<ProviderAuthStrategy>
              items={authStrategyItems}
              value={authStrategy}
              onChange={handleAuthStrategyChange}
              width="100%"
              className="block w-full"
              trigger={
                <Button variant="secondary" size="md" block className="h-auto min-h-10 gap-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-left">{selectedAuthStrategyLabel}</span>
                  <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
                </Button>
              }
            />
          </div>
        )}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {[
            { key: 'toolSearchEnabled' as const, checked: toolSearchEnabled && !toolSearchUnsupported, disabled: toolSearchUnsupported, onChange: handleToolSearchToggle, description: toolSearchDescription },
            { key: 'disableExperimentalBetas' as const, checked: disableExperimentalBetas, disabled: false, onChange: handleDisableExperimentalBetasToggle, description: t('settings.providers.disableExperimentalBetasDesc') },
            { key: 'supportsNestedToolResultMedia' as const, checked: supportsNestedToolResultMedia, disabled: nestedToolResultMediaUnsupported, onChange: handleNestedToolResultMediaToggle, description: nestedToolResultMediaDescription },
          ].map((option) => (
            <div key={option.key} className="inline-flex items-center gap-1">
              <Checkbox
                size="sm"
                label={t(`settings.providers.${option.key}`)}
                checked={option.checked}
                disabled={option.disabled}
                onChange={(e) => option.onChange(e.target.checked)}
                containerClassName="py-1"
              />
              <Tooltip content={option.description} placement="top-start" className="[overflow-wrap:anywhere]">
                <IconButton
                  icon={<Info size={12} strokeWidth={1.75} aria-hidden="true" />}
                  label={t(`settings.providers.${option.key}`)}
                  showTooltip={false}
                  size="2xs"
                  tone="muted"
                />
              </Tooltip>
            </div>
          ))}
        </div>

        <div className="overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)]">
          <button
            type="button"
            onClick={() => setShowContextSettings((visible) => !visible)}
            className="flex w-full items-start gap-3 px-4 py-3 text-left outline-none transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:shadow-[var(--shadow-focus-ring)]"
            aria-expanded={shouldShowContextFields}
          >
            <Shrink size={16} strokeWidth={1.75} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--color-text-tertiary)]" />
            <span className="min-w-0 flex-1">
              <span className="block text-[13px] font-medium text-[var(--color-text-primary)]">
                {t('settings.providers.contextSettingsTitle')}
              </span>
              <span className="mt-0.5 block truncate text-xs text-[var(--color-text-secondary)]">
                {contextSummary}
              </span>
              <span className="mt-1 block text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
                {t('settings.providers.contextSettingsDesc')}
              </span>
            </span>
            <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 text-xs font-medium text-[var(--color-text-secondary)]">
              {shouldShowContextFields
                ? t('settings.providers.contextSettingsHide')
                : t('settings.providers.contextSettingsEdit')}
              {shouldShowContextFields
                ? <ChevronUp size={14} strokeWidth={1.75} aria-hidden="true" />
                : <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />}
            </span>
          </button>

          {shouldShowContextFields && (
            <div className="border-t border-[var(--color-border)] px-4 pb-4 pt-3">
              <div>
                <span className={cx(FORM_SECTION_LABEL, 'mb-2')}>{t('settings.providers.modelContextWindows')}</span>
                <div className={browserMode ? "grid grid-cols-1 sm:grid-cols-2 gap-2" : "grid grid-cols-2 gap-2"}>
                  {MODEL_SLOTS.map((slot) => {
                    const errorKey = getModelContextWindowErrorKey(modelContextInputs[slot])
                    const labelKey = slot === 'main'
                      ? 'settings.providers.mainContextWindow'
                      : slot === 'haiku'
                        ? 'settings.providers.haikuContextWindow'
                        : slot === 'sonnet'
                          ? 'settings.providers.sonnetContextWindow'
                          : 'settings.providers.opusContextWindow'
                    return (
                      <div key={slot}>
                        <Input
                          label={t(labelKey)}
                          value={modelContextInputs[slot]}
                          onChange={(e) => handleModelContextWindowChange(slot, e.target.value)}
                          placeholder={t('settings.providers.contextWindowPlaceholder')}
                        />
                        {errorKey && (
                          <p className="text-[11px] text-[var(--color-error)] mt-1">
                            {errorKey === 'number'
                              ? t('settings.providers.modelContextWindowNumberError')
                              : t('settings.providers.modelContextWindowRangeError')}
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
                <p className="text-[11px] text-[var(--color-text-tertiary)] mt-1">
                  {t('settings.providers.modelContextWindowsDesc')}
                </p>
              </div>

              <div className="mt-3">
                <Input
                  label={t('settings.providers.autoCompactWindow')}
                  value={autoCompactWindow}
                  onChange={(e) => handleAutoCompactWindowChange(e.target.value)}
                  placeholder={t('settings.providers.autoCompactWindowPlaceholder')}
                />
                {autoCompactWindowErrorKey ? (
                  <p className="text-[11px] text-[var(--color-error)] mt-1">
                    {autoCompactWindowErrorKey === 'number'
                      ? t('settings.providers.autoCompactWindowNumberError')
                      : t('settings.providers.autoCompactWindowRangeError')}
                  </p>
                ) : (
                  <p className="text-[11px] text-[var(--color-text-tertiary)] mt-1">
                    {t('settings.providers.autoCompactWindowDesc')}
                  </p>
                )}
              </div>

              <div className="mt-3">
                <Input
                  label={t('settings.providers.autoCompactPercent')}
                  inputMode="numeric"
                  value={autoCompactPercent}
                  onChange={(e) => handleAutoCompactPercentChange(e.target.value)}
                  placeholder={t('settings.providers.autoCompactPercentPlaceholder')}
                />
                {autoCompactPercentErrorKey ? (
                  <p className="text-[11px] text-[var(--color-error)] mt-1">
                    {autoCompactPercentErrorKey === 'number'
                      ? t('settings.providers.autoCompactPercentNumberError')
                      : t('settings.providers.autoCompactPercentRangeError')}
                  </p>
                ) : (
                  <p className="text-[11px] text-[var(--color-text-tertiary)] mt-1">
                    {t('settings.providers.autoCompactPercentDesc')}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Test connection */}
        {!browserMode && <div className="flex items-center gap-3">
          <Button variant="secondary" size="base" className="shrink-0 whitespace-nowrap" onClick={handleTest} loading={isTesting} disabled={!baseUrl.trim() || !models.main.trim() || compatibilityInvalid}>
            {t('settings.providers.testConnection')}
          </Button>
          {testResult && (
            <div className="min-w-0 flex-1">
              <ProviderTestResultLines result={testResult} />
            </div>
          )}
        </div>}

        {/* Settings JSON stays on the trusted desktop. */}
        {!browserMode && <div>
          <span className={cx(FORM_SECTION_LABEL, 'mb-2')}>{t('settings.providers.settingsJson')}</span>
          <textarea
            aria-label={t('settings.providers.settingsJson')}
            value={displayedSettingsJson}
            onChange={(e) => {
              settingsJsonUserEditedRef.current = true
              const raw = e.target.value
              try {
                const parsed = restoreSettingsJsonSecrets(JSON.parse(raw), settingsJson, apiKey)
                const nextCompatibility = readCompatibilityEditorJson(parsed, settingsJson)
                setCompatibility(compatibilityForm(nextCompatibility))
                const synchronized = writeCompatibilityJson(parsed, apiFormat === 'anthropic' ? pickOutputBudget(nextCompatibility) : nextCompatibility)
                setSettingsJson(JSON.stringify(synchronized, null, 2))
                setSettingsJsonError(null)
                // Auto-fill form fields from parsed JSON env
                const env = parsed.env as Record<string, string> | undefined
                if (env) {
                  const baseUrl = env.ANTHROPIC_BASE_URL
                  if (baseUrl && normalizeProviderBaseUrl(baseUrl) !== normalizeProviderBaseUrl(providerProxyBaseUrl)) {
                    setBaseUrl(baseUrl)
                    // Auto-switch to matching preset or Custom
                    if (mode === 'create') {
                      const matchedPreset = selectablePresets.find(
                        (preset) => preset.id !== 'custom' && presetMatchesBaseUrl(preset, baseUrl),
                      )
                      const targetPreset = requirePreset(
                        matchedPreset ?? selectablePresets.find((p) => p.id === 'custom'),
                      )
                      if (targetPreset.id !== selectedPreset.id) {
                        jsonPastedRef.current = true
                        setSelectedPreset(targetPreset)
                      }
                    }
                  }
                  const nextApiKey = env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY
                  if (nextApiKey && nextApiKey !== '(your API key)' && nextApiKey !== API_KEY_JSON_PLACEHOLDER) {
                    setApiKey(nextApiKey)
                  }
                  const nextAuthStrategy = inferAuthStrategyFromEnv(env)
                  if (nextAuthStrategy) {
                    setAuthStrategy(nextAuthStrategy)
                  }
                  setToolSearchEnabled(readToolSearchEnabledFromEnv(env))
                  setDisableExperimentalBetas(readDisableExperimentalBetasFromEnv(env))
                  if (env[AUTO_COMPACT_WINDOW_ENV_KEY] !== undefined) {
                    setAutoCompactWindow(String(env[AUTO_COMPACT_WINDOW_ENV_KEY]))
                  } else {
                    setAutoCompactWindow('')
                  }
                  if (env[AUTO_COMPACT_PERCENT_ENV_KEY] !== undefined) {
                    setAutoCompactPercent(String(env[AUTO_COMPACT_PERCENT_ENV_KEY]))
                  } else {
                    setAutoCompactPercent('')
                  }
                  let parsedContextWindows: Record<string, number> = {}
                  if (typeof env[MODEL_CONTEXT_WINDOWS_ENV_KEY] === 'string') {
                    try {
                      const parsedContext = JSON.parse(env[MODEL_CONTEXT_WINDOWS_ENV_KEY]) as Record<string, unknown>
                      parsedContextWindows = Object.fromEntries(
                        Object.entries(parsedContext)
                          .filter(([, value]) => typeof value === 'number' && Number.isInteger(value)),
                      ) as Record<string, number>
                    } catch {
                      parsedContextWindows = {}
                    }
                  }
                  const newModels = readModelMappingFromSettingsEnv(env)
                  if (Object.keys(newModels).length > 0) {
                    setModels((prev) => {
                      const mergedModels = { ...prev, ...newModels }
                      const nextModel1mSupport = {
                        main: hasModel1mMarker(mergedModels.main),
                        fable: mergedModels.fable ? hasModel1mMarker(mergedModels.fable) : false,
                        haiku: hasModel1mMarker(mergedModels.haiku),
                        sonnet: hasModel1mMarker(mergedModels.sonnet),
                        opus: hasModel1mMarker(mergedModels.opus),
                      }
                      const nextModels = stripModel1mMarkers(mergedModels)
                      setModel1mSupport(nextModel1mSupport)
                      setModelContextInputs(apply1mSupportToContextInputs(
                        getModelContextInputs(nextModels, {
                          ...selectedPreset,
                          modelContextWindows: parsedContextWindows,
                        }),
                        nextModel1mSupport,
                      ))
                      return nextModels
                    })
                  } else if (Object.keys(parsedContextWindows).length > 0) {
                    setModelContextInputs(getModelContextInputs(models, {
                      ...selectedPreset,
                      modelContextWindows: parsedContextWindows,
                    }))
                  }
                }
              } catch (err) {
                setSettingsJson(raw)
                setSettingsJsonError(err instanceof Error && err.message === 'settings.providers.compatibilityNumberError' ? t('settings.providers.compatibilityNumberError') : err instanceof Error && err.message === 'settings.providers.compatibilityJsonError' ? t('settings.providers.compatibilityJsonError') : err instanceof Error ? err.message : 'Invalid JSON')
              }
            }}
            rows={16}
            spellCheck={false}
            className={`w-full text-xs px-3 py-3 rounded-[var(--radius-card-inner)] bg-[var(--color-surface-container-low)] border font-mono leading-relaxed resize-y text-[var(--color-text-secondary)] outline-none ${
              settingsJsonError
                ? 'border-[var(--color-error)] focus:border-[var(--color-error)]'
                : 'border-[var(--color-border)] focus:border-[var(--color-border-focus)]'
            }`}
          />
          {settingsJsonError && (
            <p className="text-[11px] text-[var(--color-error)] mt-1">{t('settings.providers.jsonError', { error: settingsJsonError })}</p>
          )}
          <p className="text-[11px] text-[var(--color-text-tertiary)] mt-1">{t(writesManagedSettings ? 'settings.providers.settingsJsonDesc' : 'settings.providers.settingsJsonInactiveDesc')}</p>
          {apiFormat !== 'anthropic' && <p className="text-[11px] text-[var(--color-text-tertiary)] mt-1">{t('settings.providers.compatibilityJsonHint')}</p>}
        </div>}

        <ProviderImageGenerationFields
          value={imageGeneration}
          onChange={setImageGeneration}
        />

        <div className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-4">
          <div className="flex items-center gap-1">
            <span className={FORM_FIELD_LABEL}>{t('settings.providers.proxyMode')}</span>
            <Tooltip content={t('settings.providers.proxyModeTooltip')} placement="bottom-start">
              <IconButton
                icon={<Info size={12} strokeWidth={1.75} aria-hidden="true" />}
                label={t('settings.providers.proxyModeHelp')}
                showTooltip={false}
                size="2xs"
                tone="muted"
              />
            </Tooltip>
          </div>
          <SegmentedControl<ProviderProxyMode>
            label={t('settings.providers.proxyMode')}
            layout="fill"
            size="sm"
            value={proxyMode}
            onChange={setProxyMode}
            items={[
              { value: 'follow_global', label: t('settings.providers.proxyModeFollowGlobal') },
              { value: 'direct', label: t('settings.providers.proxyModeDirect') },
              { value: 'manual', label: t('settings.providers.proxyModeManual') },
            ]}
          />
          <p className="text-xs leading-[1.5] text-[var(--color-text-tertiary)]">{t('settings.providers.proxyModeHint')}</p>
          {proxyMode === 'manual' && (
            <div className="flex flex-col gap-1">
              <label htmlFor={proxyUrlInputId} className={FORM_FIELD_LABEL}>{t('settings.providers.proxyUrl')}</label>
              <Input
                id={proxyUrlInputId}
                required={!keepRemoteProxy}
                value={proxyUrl}
                onChange={(e) => setProxyUrl(e.target.value)}
                placeholder={t(keepRemoteProxy ? 'settings.providers.proxyUrlSaved' : 'settings.providers.proxyUrlPlaceholder')}
                className="font-mono text-[13px]"
              />
              {proxyUrlInvalid && (
                <p role="alert" className="text-xs leading-[1.5] text-[var(--color-error)]">{t('settings.providers.proxyUrlInvalid')}</p>
              )}
            </div>
          )}
        </div>
      </div>
      </Modal>
      <ConfirmDialog
        open={toolSearchConfirmOpen}
        onClose={() => setToolSearchConfirmOpen(false)}
        onConfirm={confirmToolSearchEnable}
        title={t('settings.providers.toolSearchConfirmTitle')}
        body={(
          <div className="space-y-3 text-sm leading-6 text-[var(--color-text-secondary)]">
            <p>{t('settings.providers.toolSearchConfirmBody')}</p>
            <p className="rounded-[var(--radius-md)] border border-[var(--color-warning)] bg-[var(--color-warning-container)] px-3 py-2 text-[var(--color-on-warning-container)]">
              {t('settings.providers.toolSearchConfirmRisk')}
            </p>
          </div>
        )}
        confirmLabel={t('settings.providers.toolSearchConfirmEnable')}
        cancelLabel={t('common.cancel')}
        confirmVariant="primary"
      />
    </>
  )
}
