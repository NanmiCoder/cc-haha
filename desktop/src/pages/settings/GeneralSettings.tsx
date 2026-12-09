import { forwardRef, useCallback, useState, useEffect, useId, useMemo, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { AppWindow, Brain, ChevronDown, ExternalLink, FolderInput, FolderOpen, Globe, LayoutGrid, Monitor, Palette, PanelLeft, PanelRight, RotateCw, Volume2, type LucideIcon } from 'lucide-react'
import {
  useSettingsStore,
  UI_ZOOM_DEFAULT,
  UI_ZOOM_MIN,
  UI_ZOOM_MAX,
  UI_ZOOM_STEP,
  DEFAULT_CLEANUP_PERIOD_DAYS,
  MAX_CLEANUP_PERIOD_DAYS,
  NETWORK_TIMEOUT_MAX_SECONDS,
} from '../../stores/settingsStore'
import { settingsApi } from '../../api/settings'
import { useTranslation, type TranslationKey } from '../../i18n'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { AgentTeamsCostDialog } from '@/components/agentTeams/AgentTeamsCostDialog'
import { Input } from '@/components/ui/Input'
import { Kbd, KbdGroup } from '@/components/ui/Kbd'
import { Button, type ButtonProps } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { cx } from '@/lib/cx'
import {
  SettingsBlock,
  SettingsGroup,
  SettingsPageHeader,
  SettingsRow,
  SettingsSection,
  SettingsSwitchRow,
} from '@/components/settings/SettingsSection'
import { Dropdown } from '@/components/ui/Dropdown'
import { EmptyState } from '@/components/ui/EmptyState'
import { SearchField } from '@/components/ui/SearchField'
import { SegmentedControl } from '@/components/ui/SegmentedControl'
import { SelectField } from '@/components/ui/SelectField'
import { PermissionModeSelector } from '../../components/controls/PermissionModeSelector'
import { ReasoningEffortPopover } from '../../components/controls/ReasoningEffortPopover'
import { isDarkThemeMode, isLightThemeMode, isMaxConcurrentSubagents } from '../../types/settings'
import type { ThemeMode, NetworkProxyMode, WebSearchMode, AppMode, ChatSendBehavior, OutputStyleSource, ReasoningEffortLevel } from '../../types/settings'
import type { Locale } from '../../i18n'
import { useSessionStore } from '../../stores/sessionStore'
import { useUIStore, type GeneralSettingsCategory, type SidebarPosition } from '../../stores/uiStore'
import { useCustomThemeStore } from '../../stores/customThemeStore'
import { CustomThemeGallery } from '../../features/themeDiy/CustomThemeGallery'
import { useOpenTargetStore, type FileLinkOpenMode } from '../../stores/openTargetStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { isDesktopRuntime } from '../../lib/desktopRuntime'
import { getDesktopHost, type MigrationStatus } from '../../lib/desktopHost'
import { getDesktopNotificationPermission, notifyDesktop, getDesktopNotificationPlatform, openDesktopNotificationSettings, requestDesktopNotificationPermission, type DesktopNotificationPermission } from '../../lib/desktopNotifications'
import { previewCompletionSound } from '../../lib/completionSound'
import { useCompletionSoundStore } from '../../stores/completionSoundStore'
import { isValidHttpProxyUrl } from '../settings/shared'
import { isTouchH5Document } from '../../lib/touchH5'
import { MODEL_REASONING_EFFORTS } from '../../../../src/shared/modelReasoning'
import { AUTO_QUESTION_TIMEOUT_OPTIONS } from '../../../../src/shared/autoQuestionSettings'
import { ChatAppearanceSettings } from './ChatAppearanceSettings'
import { DataMigrationSettings } from './DataMigrationSettings'
import { TabBehaviorSettings } from './TabBehaviorSettings'
import { LeanModeSettings } from './LeanModeSettings'
import { CyberRiskInstructionSettings } from './CyberRiskInstructionSettings'
import { LaunchAtLoginSettings } from './LaunchAtLoginSettings'
import { PreventSleepSettings } from './PreventSleepSettings'
import { RemoteSwitchSettings } from './RemoteSwitchSettings'
import { IdlePowerSettings } from './IdlePowerSettings'
import { UsageWidgetSettings } from './UsageWidgetSettings'
import { SettingsHelpTopic } from './SettingsHelpTopic'
import { GeneralSettingsCollapsibleCard } from './GeneralSettingsCollapsibleCard'

/**
 * The General settings panel — the largest of the seven, and the one most often
 * edited.
 *
 * Moved verbatim out of `Settings.tsx`. It carries the four output-style label
 * helpers and the network-timeout bounds because nothing else in that file used
 * them; the proxy-URL validator stayed behind in `./shared`, which is what more
 * than one panel reaches for.
 *
 * Laid out on the settings skeleton (`SettingsSection` → `SettingsGroup` →
 * rows): the toggles that used to stand alone are grouped by topic — theme,
 * language, chat appearance, zoom, Agent preferences, notifications, network,
 * WebSearch, trace, retention, storage — in that order.
 */

const NETWORK_TIMEOUT_MIN_SECONDS = 30
const NETWORK_TIMEOUT_STEP_SECONDS = 30
const BUILT_IN_OUTPUT_STYLE_TRANSLATION_KEYS = {
  default: {
    label: 'settings.general.outputStyleBuiltin.default.label',
    description: 'settings.general.outputStyleBuiltin.default.description',
  },
  Explanatory: {
    label: 'settings.general.outputStyleBuiltin.explanatory.label',
    description: 'settings.general.outputStyleBuiltin.explanatory.description',
  },
  Learning: {
    label: 'settings.general.outputStyleBuiltin.learning.label',
    description: 'settings.general.outputStyleBuiltin.learning.description',
  },
} satisfies Record<string, { label: TranslationKey; description: TranslationKey }>

type GeneralCategoryTabDef = {
  id: GeneralSettingsCategory
  icon: LucideIcon
  label: TranslationKey
}

const GENERAL_CATEGORY_TABS: readonly GeneralCategoryTabDef[] = [
  { id: 'appearance', icon: Palette, label: 'settings.general.tab.appearance' },
  { id: 'workflow', icon: LayoutGrid, label: 'settings.general.tab.workflow' },
  { id: 'agent', icon: Brain, label: 'settings.general.tab.agent' },
  { id: 'desktop', icon: Monitor, label: 'settings.general.tab.desktop' },
  { id: 'network', icon: Globe, label: 'settings.general.tab.network' },
]

export function GeneralSettings({ initialCategory = 'appearance' }: { initialCategory?: GeneralSettingsCategory } = {}) {
  const {
    currentModel,
    effortLevel,
    setEffort,
    thinkingEnabled,
    setThinkingEnabled,
    fastMode,
    setFastMode,
    leanModeEnabled,
    workflowKeywordTriggerEnabled,
    setWorkflowKeywordTriggerEnabled,
    nextPromptSuggestionsEnabled,
    setNextPromptSuggestionsEnabled,
    maxOutputTokensEscalationMode,
    setMaxOutputTokensEscalationMode,
    agentTeamsEnabled,
    setAgentTeamsEnabled,
    agentTeamsDefaultForNewSessions,
    setAgentTeamsDefaultForNewSessions,
    maxConcurrentSubagents,
    setMaxConcurrentSubagents,
    permissionMode,
    setPermissionMode,
    autoDreamEnabled,
    setAutoDreamEnabled,
    autoQuestion,
    setAutoQuestion,
    locale,
    setLocale,
    setTheme,
    chatSendBehavior,
    setChatSendBehavior,
    outputStyle,
    outputStyles,
    outputStyleScope,
    outputStylesLoading,
    outputStyleError,
    fetchOutputStyles,
    setOutputStyle,
    skipWebFetchPreflight,
    setSkipWebFetchPreflight,
    desktopNotificationsEnabled,
    setDesktopNotificationsEnabled,
    webSearch,
    setWebSearch,
    network,
    setNetwork,
    cleanupPeriodDays,
    setCleanupPeriodDays,
    traceCapture,
    setTraceCaptureEnabled,
    responseLanguage,
    setResponseLanguage,
    appMode,
    appModeRequiresRestart,
    fetchAppMode,
    setAppMode: setAppModeAction,
    uiZoom,
    setUiZoom,
    proxyManagedSettingsWarning,
  } = useSettingsStore()
  // Read the theme from the store that owns it. settingsStore keeps a copy for
  // its own consumers, but that copy is only refreshed on an explicit setTheme
  // — an OS flip updates uiStore alone and would leave this picker highlighting
  // a theme that is no longer on screen.
  const theme = useUIStore((s) => s.theme)
  const followSystemTheme = useUIStore((s) => s.followSystemTheme)
  const lightTheme = useUIStore((s) => s.lightTheme)
  const darkTheme = useUIStore((s) => s.darkTheme)
  const setFollowSystemTheme = useUIStore((s) => s.setFollowSystemTheme)
  const sidebarPosition = useUIStore((s) => s.sidebarPosition)
  const setSidebarPosition = useUIStore((s) => s.setSidebarPosition)
  const pendingGeneralSettingsCategory = useUIStore((s) => s.pendingGeneralSettingsCategory)
  const setPendingGeneralSettingsCategory = useUIStore((s) => s.setPendingGeneralSettingsCategory)
  const [activeCategory, setActiveCategory] = useState<GeneralSettingsCategory>(
    () => pendingGeneralSettingsCategory ?? initialCategory,
  )
  const [searchQuery, setSearchQuery] = useState('')
  const [advancedAgentOpen, setAdvancedAgentOpen] = useState(false)
  const [storageDrawerOpen, setStorageDrawerOpen] = useState(false)
  const [searchDrawerOverrides, setSearchDrawerOverrides] = useState<Partial<Record<'advancedAgent' | 'storage', boolean>>>({})
  const [launchAtLoginVisible, setLaunchAtLoginVisible] = useState(false)
  const [migrationStatus, setMigrationStatus] = useState<{ stage: MigrationStatus['stage'] | null; hasError: boolean }>({
    stage: null,
    hasError: false,
  })
  const rootRef = useRef<HTMLDivElement>(null)
  const tabRefs = useRef<Partial<Record<GeneralSettingsCategory, HTMLButtonElement | null>>>({})
  const didMountDismissRef = useRef(false)
  const tabListIdPrefix = useId()
  const completionSoundEnabled = useCompletionSoundStore((s) => s.enabled)
  const setCompletionSoundEnabled = useCompletionSoundStore((s) => s.setEnabled)
  const customThemeState = useCustomThemeStore((s) => s.state)
  const openThemeDiyStudio = useCustomThemeStore((s) => s.openStudio)
  const selectCustomTheme = useCustomThemeStore((s) => s.selectCustomTheme)
  const selectBuiltinTheme = useCustomThemeStore((s) => s.selectBuiltinTheme)
  const loadCustomThemes = useCustomThemeStore((s) => s.loadThemes)
  const customThemesLoaded = useCustomThemeStore((s) => s.loaded)
  // Theme DIY is an auxiliary window fixed to the local connection, so a
  // remote window offers no entry to it.
  const isRemoteMode = useServerConnectionStore((s) => s.activeMode === 'remote')
  useEffect(() => {
    if (!customThemesLoaded) {
      void loadCustomThemes()
    }
  }, [customThemesLoaded, loadCustomThemes])
  const activeSessionId = useSessionStore((s) => s.activeSessionId)
  const sessions = useSessionStore((s) => s.sessions)
  const t = useTranslation()
  const [webSearchDraft, setWebSearchDraft] = useState(webSearch)
  const [networkDraft, setNetworkDraft] = useState(network)
  const [networkTimeoutInput, setNetworkTimeoutInput] = useState(String(Math.round(network.aiRequestTimeoutMs / 1000)))
  const [networkSaveError, setNetworkSaveError] = useState<string | null>(null)
  const [isSavingNetwork, setIsSavingNetwork] = useState(false)
  const [notificationPermission, setNotificationPermission] = useState<DesktopNotificationPermission>('default')
  const [notificationActionRunning, setNotificationActionRunning] = useState(false)
  const [autoDreamConfirmOpen, setAutoDreamConfirmOpen] = useState(false)
  const [promptSuggestionsConfirmOpen, setPromptSuggestionsConfirmOpen] = useState(false)
  const [promptSuggestionsSaving, setPromptSuggestionsSaving] = useState(false)
  const [autoDreamActionRunning, setAutoDreamActionRunning] = useState(false)
  const [agentTeamsSaving, setAgentTeamsSaving] = useState(false)
  const [agentTeamsDefaultSaving, setAgentTeamsDefaultSaving] = useState(false)
  const [agentTeamsNoticeTarget, setAgentTeamsNoticeTarget] = useState<'enabled' | 'defaultForNewSessions' | null>(null)
  const [outputEscalationSaving, setOutputEscalationSaving] = useState(false)
  const [subagentLimitInput, setSubagentLimitInput] = useState(String(maxConcurrentSubagents ?? ''))
  const [subagentLimitSaving, setSubagentLimitSaving] = useState(false)
  const [subagentLimitError, setSubagentLimitError] = useState<string | null>(null)
  const [modeSwitchConfirmOpen, setModeSwitchConfirmOpen] = useState(false)
  const [pendingMode, setPendingMode] = useState<AppMode | null>(null)
  const [pendingPortableDir, setPendingPortableDir] = useState<string | null>(null)
  const [portableDirDraft, setPortableDirDraft] = useState('')
  const [migrationRunning, setMigrationRunning] = useState(false)
  const [modeActionRunning, setModeActionRunning] = useState(false)
  const [modeError, setModeError] = useState<string | null>(null)
  const [uiZoomDraft, setUiZoomDraft] = useState(uiZoom)
  const [retentionInput, setRetentionInput] = useState(String(cleanupPeriodDays ?? DEFAULT_CLEANUP_PERIOD_DAYS))
  const [retentionConfirmOpen, setRetentionConfirmOpen] = useState(false)
  const [retentionActionRunning, setRetentionActionRunning] = useState(false)
  const [retentionSaveError, setRetentionSaveError] = useState<string | null>(null)
  const [retentionPreviewFiles, setRetentionPreviewFiles] = useState<number | null>(null)
  const [retentionPreviewLoading, setRetentionPreviewLoading] = useState(false)
  /**
   * The value the open dialog is asking about. Pinned when the dialog opens so
   * a failed save (which rolls the store back and resets the input) cannot
   * silently change what the user is about to confirm.
   */
  const [retentionPendingDays, setRetentionPendingDays] = useState<number | null>(null)
  const [isUiZoomDragging, setIsUiZoomDragging] = useState(false)
  const [effortOpen, setEffortOpen] = useState(false)
  const isUiZoomDraggingRef = useRef(false)
  /** Guards against a slow dry-run response overwriting a newer one. */
  const retentionPreviewRequestId = useRef(0)
  const effortButtonRef = useRef<HTMLButtonElement>(null)
  const addToast = useUIStore((s) => s.addToast)
  const openTargets = useOpenTargetStore((s) => s.targets)
  const ensureOpenTargets = useOpenTargetStore((s) => s.ensureTargets)
  const editorTargetId = useOpenTargetStore((s) => s.editorTargetId)
  const setEditorTargetId = useOpenTargetStore((s) => s.setEditorTargetId)
  const fileLinkOpenMode = useOpenTargetStore((s) => s.fileLinkOpenMode)
  const setFileLinkOpenMode = useOpenTargetStore((s) => s.setFileLinkOpenMode)
  const detectedEditors = useMemo(
    () => openTargets.filter((target) => target.kind === 'ide'),
    [openTargets],
  )
  const webSearchDirty = JSON.stringify(webSearchDraft) !== JSON.stringify(webSearch)
  const uiZoomPercent = Math.round(uiZoomDraft * 100)
  const uiZoomRangeProgress = `${Math.round(((uiZoomDraft - UI_ZOOM_MIN) / (UI_ZOOM_MAX - UI_ZOOM_MIN)) * 1000) / 10}%`
  const activeConfigDir = appMode.activeConfigDir ?? (appMode.mode === 'portable' ? appMode.portableDir : null)
  const configDirSource = appMode.configDirSource ?? (appMode.mode === 'portable' ? 'portable' : 'system')
  const isEnvironmentConfigDir = configDirSource === 'environment'
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeSessionId),
    [activeSessionId, sessions],
  )
  const outputStyleWorkDir =
    activeSession?.workDirExists === false
      ? null
      : activeSession?.workDir ?? activeSession?.projectRoot ?? null

  useEffect(() => {
    setWebSearchDraft(webSearch)
  }, [webSearch])

  useEffect(() => {
    void ensureOpenTargets()
  }, [ensureOpenTargets])

  useEffect(() => {
    void fetchOutputStyles(outputStyleWorkDir)
  }, [fetchOutputStyles, outputStyleWorkDir])

  useEffect(() => {
    setNetworkDraft(network)
    setNetworkTimeoutInput(String(Math.round(network.aiRequestTimeoutMs / 1000)))
    setNetworkSaveError(null)
  }, [network])

  useEffect(() => {
    setRetentionInput(String(cleanupPeriodDays ?? DEFAULT_CLEANUP_PERIOD_DAYS))
  }, [cleanupPeriodDays])

  useEffect(() => {
    setSubagentLimitInput(String(maxConcurrentSubagents ?? ''))
  }, [maxConcurrentSubagents])

  async function handleSubagentLimitSave() {
    const input = subagentLimitInput.trim()
    const value = input === '' ? null : Number(input)
    if ((input !== '' && !/^\d+$/.test(input)) || !isMaxConcurrentSubagents(value)) {
      setSubagentLimitError(t('settings.general.subagentConcurrencyInvalid'))
      return
    }
    setSubagentLimitSaving(true)
    setSubagentLimitError(null)
    try {
      await setMaxConcurrentSubagents(value)
    } catch {
      setSubagentLimitError(t('settings.general.subagentConcurrencySaveFailed'))
    } finally {
      setSubagentLimitSaving(false)
    }
  }

  useEffect(() => {
    if (!isUiZoomDragging) {
      setUiZoomDraft(uiZoom)
    }
  }, [isUiZoomDragging, uiZoom])

  useEffect(() => {
    let cancelled = false
    getDesktopNotificationPermission().then((permission) => {
      if (!cancelled) setNotificationPermission(permission)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!isDesktopRuntime()) return
    void fetchAppMode()
  }, [fetchAppMode])

  const scrollSettingsContainerToTop = useCallback(() => {
    const scrollParent = rootRef.current?.closest('.overflow-y-auto')
    if (!scrollParent) return
    scrollParent.scrollTop = 0
    scrollParent.scrollTo?.({ top: 0 })
  }, [])

  useEffect(() => {
    if (!pendingGeneralSettingsCategory) return
    setActiveCategory(pendingGeneralSettingsCategory)
    setSearchQuery('')
    setPendingGeneralSettingsCategory(null)
    scrollSettingsContainerToTop()
  }, [pendingGeneralSettingsCategory, scrollSettingsContainerToTop, setPendingGeneralSettingsCategory])

  const handleMigrationBusyChange = useCallback((busy: boolean) => {
    setMigrationRunning(busy)
    if (busy) {
      setActiveCategory('network')
      setStorageDrawerOpen(true)
    }
  }, [])

  const handleMigrationStatusChange = useCallback(
    (info: { stage: MigrationStatus['stage'] | null; hasError: boolean }) => {
      setMigrationStatus(info)
      if (info.hasError || info.stage === 'failed' || info.stage === 'completed') {
        setStorageDrawerOpen(true)
      }
    },
    [],
  )

  useEffect(() => {
    if (appModeRequiresRestart || modeError) {
      setStorageDrawerOpen(true)
    }
  }, [appModeRequiresRestart, modeError])

  useEffect(() => {
    setPortableDirDraft(appMode.portableDir ?? '')
  }, [appMode.portableDir])

  const LANGUAGES: Array<{ value: Locale; label: string }> = [
    { value: 'en', label: 'English' },
    { value: 'zh', label: '简体中文' },
    { value: 'zh-TW', label: '繁體中文' },
    { value: 'jp', label: '日本語' },
    { value: 'kr', label: '한국어' },
  ]

  const RESPONSE_LANGUAGES: Array<{ value: string; label: string }> = [
    { value: '', label: t('settings.general.responseLangDefault') },
    { value: 'english', label: 'English' },
    { value: 'chinese', label: '中文 (Chinese)' },
    { value: 'japanese', label: '日本語 (Japanese)' },
    { value: 'korean', label: '한국어 (Korean)' },
    { value: 'spanish', label: 'Español (Spanish)' },
    { value: 'french', label: 'Français (French)' },
    { value: 'german', label: 'Deutsch (German)' },
    { value: 'portuguese', label: 'Português (Portuguese)' },
    { value: 'italian', label: 'Italiano (Italian)' },
    { value: 'russian', label: 'Русский (Russian)' },
    { value: 'dutch', label: 'Nederlands (Dutch)' },
    { value: 'polish', label: 'Polski (Polish)' },
    { value: 'turkish', label: 'Türkçe (Turkish)' },
    { value: 'hindi', label: 'हिन्दी (Hindi)' },
    { value: 'indonesian', label: 'Bahasa Indonesia' },
    { value: 'ukrainian', label: 'Українська (Ukrainian)' },
    { value: 'greek', label: 'Ελληνικά (Greek)' },
    { value: 'czech', label: 'Čeština (Czech)' },
    { value: 'danish', label: 'Dansk (Danish)' },
    { value: 'swedish', label: 'Svenska (Swedish)' },
    { value: 'norwegian', label: 'Norsk (Norwegian)' },
  ]
  const selectedResponseLanguageLabel =
    RESPONSE_LANGUAGES.find(({ value }) => value === responseLanguage)?.label ?? RESPONSE_LANGUAGES[0]!.label
  const outputStyleItems = outputStyles.map((style) => ({
    value: style.value,
    label: getOutputStyleLabel(style, t),
    description: `${getOutputStyleDescription(style, t)} · ${getOutputStyleSourceLabel(style.source, t)}`,
  }))
  const selectedOutputStyle =
    outputStyles.find((style) => style.value === outputStyle) ?? outputStyles[0]
  const selectedOutputStyleLabel = selectedOutputStyle
    ? getOutputStyleLabel(selectedOutputStyle, t)
    : outputStyle
  const selectedOutputStyleDescription = selectedOutputStyle
    ? getOutputStyleDescription(selectedOutputStyle, t)
    : ''
  const outputStyleScopeLabel = outputStyleScope === 'localSettings'
    ? t('settings.general.outputStyleScopeLocal')
    : t('settings.general.outputStyleScopeUser')
  const outputStyleScopeHint = outputStyleScope === 'localSettings'
    ? t('settings.general.outputStyleScopeLocalHint')
    : t('settings.general.outputStyleScopeUserHint')

  const THEMES: Array<{ value: ThemeMode; label: string }> = [
    { value: 'white', label: t('settings.general.appearance.white') },
    { value: 'dark', label: t('settings.general.appearance.dark') },
  ]
  // Split by ground, in the order THEMES already lists them, so the two rows
  // shown while following the system stay consistent with the flat picker.
  const LIGHT_THEMES = THEMES.filter(({ value }) => isLightThemeMode(value))
  const DARK_THEMES = THEMES.filter(({ value }) => isDarkThemeMode(value))

  const WEB_SEARCH_MODES: Array<{ value: WebSearchMode; label: string }> = [
    { value: 'auto', label: t('settings.general.webSearch.mode.auto') },
    { value: 'tavily', label: t('settings.general.webSearch.mode.tavily') },
    { value: 'brave', label: t('settings.general.webSearch.mode.brave') },
    { value: 'deepseek', label: t('settings.general.webSearch.mode.deepseek') },
    { value: 'anthropic', label: t('settings.general.webSearch.mode.anthropic') },
    { value: 'disabled', label: t('settings.general.webSearch.mode.disabled') },
  ]

  const NETWORK_PROXY_MODES: Array<{ value: NetworkProxyMode; label: string; description: string }> = [
    {
      value: 'direct',
      label: t('settings.general.networkProxyModeDirect'),
      description: t('settings.general.networkProxyModeDirectDescription'),
    },
    {
      value: 'system',
      label: t('settings.general.networkProxyModeSystem'),
      description: t('settings.general.networkProxyModeSystemDescription'),
    },
    {
      value: 'manual',
      label: t('settings.general.networkProxyModeManual'),
      description: t('settings.general.networkProxyModeManualDescription'),
    },
  ]

  const CHAT_SEND_BEHAVIORS: Array<{ value: ChatSendBehavior; label: string; description: string }> = [
    {
      value: 'enter',
      label: t('settings.general.chatSendBehaviorEnter'),
      description: t('settings.general.chatSendBehaviorEnterDescription'),
    },
    {
      value: 'modifierEnter',
      label: t('settings.general.chatSendBehaviorModifier'),
      description: t('settings.general.chatSendBehaviorModifierDescription'),
    },
  ]

  const FILE_LINK_OPEN_MODE_ITEMS: Array<{
    value: FileLinkOpenMode
    label: string
    description: string
    icon: ReactNode
  }> = [
    {
      value: 'workspace',
      label: t('settings.general.fileLinkOpenModeWorkspace'),
      description: t('settings.general.fileLinkOpenModeWorkspaceDescription'),
      icon: <PanelRight size={14} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'system',
      label: t('settings.general.fileLinkOpenModeSystem'),
      description: t('settings.general.fileLinkOpenModeSystemDescription'),
      icon: <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />,
    },
    {
      value: 'fileManager',
      label: t('settings.general.fileLinkOpenModeFileManager'),
      description: t('settings.general.fileLinkOpenModeFileManagerDescription'),
      icon: <FolderOpen size={14} strokeWidth={1.75} aria-hidden="true" />,
    },
  ]
  const selectedFileLinkOpenMode =
    FILE_LINK_OPEN_MODE_ITEMS.find((item) => item.value === fileLinkOpenMode) ?? FILE_LINK_OPEN_MODE_ITEMS[0]!

  const effortLabels: Record<ReasoningEffortLevel, string> = {
    low: t('settings.general.effort.low'),
    medium: t('settings.general.effort.medium'),
    high: t('settings.general.effort.high'),
    xhigh: t('settings.general.effort.xhigh'),
    max: t('settings.general.effort.max'),
  }
  const supportedReasoningEfforts = currentModel?.supportedReasoningEfforts
  const effortOptions = !currentModel
    ? []
    : supportedReasoningEfforts === undefined
      // Match the new-session selector's compatibility fallback for models
      // that predate explicit capability metadata. xhigh is opt-in; the other
      // Claude Code levels remain available until the provider declares it.
      ? MODEL_REASONING_EFFORTS.filter((level) => level !== 'xhigh')
      : MODEL_REASONING_EFFORTS.filter((level) => supportedReasoningEfforts.includes(level))
  const modelDefaultEffort = currentModel?.defaultReasoningEffort
  const selectedEffort = effortOptions.includes(effortLevel)
    ? effortLevel
    : modelDefaultEffort && effortOptions.includes(modelDefaultEffort)
      ? modelDefaultEffort
      : effortOptions[0]

  const notificationStatusLabel: Record<DesktopNotificationPermission, string> = {
    granted: t('settings.general.notificationsStatusGranted'),
    denied: t('settings.general.notificationsStatusDenied'),
    default: t('settings.general.notificationsStatusDefault'),
    unsupported: t('settings.general.notificationsStatusUnsupported'),
  }

  const handleDesktopNotificationsToggle = async (enabled: boolean) => {
    await setDesktopNotificationsEnabled(enabled)
    if (!enabled) return

    setNotificationActionRunning(true)
    try {
      const permission = await requestDesktopNotificationPermission()
      setNotificationPermission(permission)
      if (permission === 'granted' && getDesktopNotificationPlatform() !== 'win32') {
        void notifyDesktop({
          title: t('settings.general.notificationsTestTitle'),
          body: t('settings.general.notificationsTestBody'),
        })
      }
    } finally {
      setNotificationActionRunning(false)
    }
  }

  const handleAutoDreamToggle = (enabled: boolean) => {
    if (enabled) {
      setAutoDreamConfirmOpen(true)
      return
    }
    void setAutoDreamEnabled(false)
  }

  const handlePromptSuggestionsToggle = (enabled: boolean) => {
    // Each suggestion is an extra model request: explain the cost before saving.
    if (enabled) {
      setPromptSuggestionsConfirmOpen(true)
      return
    }
    void setNextPromptSuggestionsEnabled(false).catch(() => {
      addToast({ type: 'error', message: t('settings.general.promptSuggestionsSaveFailed') })
    })
  }

  const confirmPromptSuggestionsEnable = async () => {
    setPromptSuggestionsSaving(true)
    try {
      await setNextPromptSuggestionsEnabled(true)
      setPromptSuggestionsConfirmOpen(false)
    } catch {
      addToast({ type: 'error', message: t('settings.general.promptSuggestionsSaveFailed') })
    } finally {
      setPromptSuggestionsSaving(false)
    }
  }

  const confirmAutoDreamEnable = async () => {
    setAutoDreamActionRunning(true)
    try {
      await setAutoDreamEnabled(true)
      setAutoDreamConfirmOpen(false)
    } finally {
      setAutoDreamActionRunning(false)
    }
  }

  const handleNotificationPermissionAction = async () => {
    setNotificationActionRunning(true)
    try {
      if (notificationPermission === 'denied') {
        await openDesktopNotificationSettings()
      } else {
        const permission = await requestDesktopNotificationPermission()
        setNotificationPermission(permission)
        if (permission === 'granted') {
          void notifyDesktop({
            title: t('settings.general.notificationsTestTitle'),
            body: t('settings.general.notificationsTestBody'),
          })
        }
        if (permission === 'denied') {
          await openDesktopNotificationSettings()
        }
      }
    } finally {
      setNotificationActionRunning(false)
    }
  }

  const networkProxyUrl = networkDraft.proxy.url.trim()
  const networkProxyError =
    networkDraft.proxy.mode === 'manual' && !networkProxyUrl
      ? t('settings.general.networkProxyUrlRequired')
      : networkDraft.proxy.mode === 'manual' && !isValidHttpProxyUrl(networkProxyUrl)
        ? t('settings.general.networkProxyUrlInvalid')
        : null
  const timeoutSeconds = Math.round(networkDraft.aiRequestTimeoutMs / 1000)
  const parsedNetworkTimeoutSeconds = (() => {
    const trimmed = networkTimeoutInput.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const seconds = Number(trimmed)
    if (!Number.isFinite(seconds) || seconds < NETWORK_TIMEOUT_MIN_SECONDS || seconds > NETWORK_TIMEOUT_MAX_SECONDS) return null
    return seconds
  })()
  const networkTimeoutError =
    networkTimeoutInput.trim().length === 0
      ? t('settings.general.networkTimeoutRequired')
      : parsedNetworkTimeoutSeconds === null
        ? t('settings.general.networkTimeoutRange', {
            min: String(NETWORK_TIMEOUT_MIN_SECONDS),
            max: String(NETWORK_TIMEOUT_MAX_SECONDS),
          })
        : null
  const networkDirty =
    networkDraft.aiRequestTimeoutMs !== network.aiRequestTimeoutMs ||
    networkDraft.proxy.mode !== network.proxy.mode ||
    networkDraft.proxy.url.trim() !== network.proxy.url.trim()

  const effectiveRetentionDays = cleanupPeriodDays ?? DEFAULT_CLEANUP_PERIOD_DAYS
  const parsedRetentionDays = (() => {
    const trimmed = retentionInput.trim()
    if (!/^\d+$/.test(trimmed)) return null
    const days = Number(trimmed)
    if (!Number.isInteger(days) || days < 0 || days > MAX_CLEANUP_PERIOD_DAYS) return null
    return days
  })()
  const retentionInputError =
    retentionInput.trim().length === 0
      ? t('settings.general.sessionRetentionRequired')
      : parsedRetentionDays === null
        ? t('settings.general.sessionRetentionRange', { max: String(MAX_CLEANUP_PERIOD_DAYS) })
        : null
  const retentionDirty =
    parsedRetentionDays !== null && parsedRetentionDays !== effectiveRetentionDays

  const setNetworkTimeoutSeconds = (seconds: number) => {
    const nextSeconds = Math.min(Math.max(Math.round(seconds), NETWORK_TIMEOUT_MIN_SECONDS), NETWORK_TIMEOUT_MAX_SECONDS)
    setNetworkTimeoutInput(String(nextSeconds))
    setNetworkDraft((current) => ({
      ...current,
      aiRequestTimeoutMs: nextSeconds * 1000,
    }))
    setNetworkSaveError(null)
  }

  const saveNetworkSettings = async () => {
    if (networkProxyError) {
      setNetworkSaveError(networkProxyError)
      return
    }
    if (networkTimeoutError || parsedNetworkTimeoutSeconds === null) {
      setNetworkSaveError(networkTimeoutError ?? t('settings.general.networkTimeoutRange', {
        min: String(NETWORK_TIMEOUT_MIN_SECONDS),
        max: String(NETWORK_TIMEOUT_MAX_SECONDS),
      }))
      return
    }

    setIsSavingNetwork(true)
    setNetworkSaveError(null)
    try {
      await setNetwork({
        aiRequestTimeoutMs: parsedNetworkTimeoutSeconds * 1000,
        proxy: {
          mode: networkDraft.proxy.mode,
          url: networkDraft.proxy.mode === 'manual' ? networkProxyUrl : '',
        },
      })
      addToast({
        type: 'success',
        message: t('settings.general.networkSaved'),
      })
    } catch (error) {
      setNetworkSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setIsSavingNetwork(false)
    }
  }

  /**
   * Changing the retention period deletes transcripts immediately, so the save
   * button never saves directly. It first asks the server for a dry-run count
   * and only then opens the dialog with the blast radius already on screen —
   * the dialog can therefore never be confirmed before the count is known.
   */
  const openRetentionConfirm = async () => {
    if (parsedRetentionDays === null) {
      setRetentionSaveError(
        retentionInputError ??
          t('settings.general.sessionRetentionRange', {
            max: String(MAX_CLEANUP_PERIOD_DAYS),
          }),
      )
      return
    }
    const days = parsedRetentionDays
    const requestId = ++retentionPreviewRequestId.current
    setRetentionSaveError(null)
    setRetentionPreviewFiles(null)
    setRetentionPreviewLoading(true)
    try {
      const preview = await settingsApi.cleanupSessions(days, true)
      if (requestId !== retentionPreviewRequestId.current) return
      setRetentionPreviewFiles(preview.files)
      setRetentionPendingDays(days)
      setRetentionConfirmOpen(true)
    } catch (error) {
      if (requestId !== retentionPreviewRequestId.current) return
      setRetentionSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      if (requestId === retentionPreviewRequestId.current) {
        setRetentionPreviewLoading(false)
      }
    }
  }

  const closeRetentionConfirm = () => {
    if (retentionActionRunning) return
    setRetentionConfirmOpen(false)
    setRetentionPendingDays(null)
    setRetentionSaveError(null)
  }

  const confirmRetentionChange = async () => {
    if (retentionPendingDays === null) return
    setRetentionActionRunning(true)
    setRetentionSaveError(null)
    try {
      await setCleanupPeriodDays(retentionPendingDays)
      const result = await settingsApi.cleanupSessions(retentionPendingDays)
      setRetentionConfirmOpen(false)
      setRetentionPendingDays(null)
      addToast({
        type: 'success',
        message:
          result.errors > 0
            ? t('settings.general.sessionRetentionSavedPartial', {
                count: String(result.files),
                errors: String(result.errors),
              })
            : t('settings.general.sessionRetentionSaved', {
                count: String(result.files),
              }),
      })
      void useSessionStore.getState().fetchSessions()
    } catch (error) {
      // Keep the dialog open: the error is rendered inside it and the target
      // value stays pinned, so confirming again retries the same change even if
      // the failed save already rolled the store back.
      setRetentionSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setRetentionActionRunning(false)
    }
  }

  const handleAgentTeamsChange = async (enabled: boolean) => {
    if (agentTeamsSaving) return
    setAgentTeamsSaving(true)
    try {
      await setAgentTeamsEnabled(enabled)
    } catch {
      addToast({ type: 'error', message: t('settings.general.agentTeamsSaveFailed') })
    } finally {
      setAgentTeamsSaving(false)
    }
  }

  const handleAgentTeamsDefaultChange = async (enabled: boolean) => {
    if (agentTeamsDefaultSaving) return
    setAgentTeamsDefaultSaving(true)
    try {
      await setAgentTeamsDefaultForNewSessions(enabled)
    } catch {
      addToast({ type: 'error', message: t('settings.general.agentTeamsSaveFailed') })
    } finally {
      setAgentTeamsDefaultSaving(false)
    }
  }

  const handleOutputEscalationChange = async (mode: typeof maxOutputTokensEscalationMode) => {
    if (outputEscalationSaving || mode === maxOutputTokensEscalationMode) return
    setOutputEscalationSaving(true)
    try {
      await setMaxOutputTokensEscalationMode(mode)
    } catch {
      addToast({ type: 'error', message: t('settings.general.maxOutputTokensEscalationSaveFailed') })
    } finally {
      setOutputEscalationSaving(false)
    }
  }

  const handleOutputStyleChange = async (value: string) => {
    try {
      await setOutputStyle(value, outputStyleWorkDir)
      addToast({
        type: 'success',
        message: t('settings.general.outputStyleSaved'),
      })
    } catch {
      // The store exposes outputStyleError below; keep the interaction local.
    }
  }

  const openPortableDirPicker = async () => {
    setModeError(null)
    const host = getDesktopHost()
    if (!host.capabilities.dialogs) {
      setModeError(t('settings.general.storagePickerError'))
      return
    }
    try {
      const selected = await host.dialogs.open({
        directory: true,
        multiple: false,
        title: t('settings.general.storageChooseDirTitle'),
      })
      if (typeof selected === 'string') {
        setPortableDirDraft(selected)
      }
    } catch {
      setModeError(t('settings.general.storagePickerError'))
    }
  }

  const openModeSwitchConfirm = (mode: AppMode) => {
    if (isEnvironmentConfigDir) {
      setModeError(t('settings.general.storageEnvironmentSwitchBlocked'))
      return
    }

    const portableDir = portableDirDraft.trim()
    if (mode === 'portable' && !portableDir) {
      setModeError(t('settings.general.storageNoDirError'))
      return
    }

    setModeError(null)
    setPendingMode(mode)
    setPendingPortableDir(mode === 'portable' ? portableDir : null)
    setModeSwitchConfirmOpen(true)
  }

  const closeModeSwitchConfirm = () => {
    if (modeActionRunning) return
    setModeSwitchConfirmOpen(false)
    setPendingMode(null)
    setPendingPortableDir(null)
  }

  const confirmModeSwitch = async () => {
    if (!pendingMode) return

    setModeActionRunning(true)
    setModeError(null)
    try {
      await setAppModeAction(pendingMode, pendingPortableDir)
      const host = getDesktopHost()
      await host.appMode.prepareRestart()
      await host.appMode.restart()
    } catch (error) {
      setModeError(
        error instanceof Error
          ? error.message
          : t('settings.general.storageRestartError'),
      )
      setModeSwitchConfirmOpen(false)
      setPendingMode(null)
      setPendingPortableDir(null)
      setModeActionRunning(false)
    }
  }

  const setUiZoomDraggingState = (dragging: boolean) => {
    isUiZoomDraggingRef.current = dragging
    setIsUiZoomDragging(dragging)
  }

  const commitUiZoom = (value: number) => {
    const nextZoom = Number.isFinite(value) ? value : UI_ZOOM_DEFAULT
    setUiZoomDraggingState(false)
    setUiZoomDraft(nextZoom)
    setUiZoom(nextZoom)
  }

  const uiZoomShortcuts = (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
      <span>{t('settings.general.uiZoomShortcutHint')}</span>
      <span className="inline-flex items-center gap-1">
        <span className="text-[var(--color-text-secondary)]">{t('settings.general.uiZoomShortcutMac')}</span>
        <KbdGroup>
          <Kbd size="xs">⌘</Kbd>
          <Kbd size="xs">+</Kbd>
        </KbdGroup>
        <span>/</span>
        <KbdGroup>
          <Kbd size="xs">⌘</Kbd>
          <Kbd size="xs">-</Kbd>
        </KbdGroup>
        <span>/</span>
        <KbdGroup>
          <Kbd size="xs">⌘</Kbd>
          <Kbd size="xs">0</Kbd>
        </KbdGroup>
      </span>
      <span className="inline-flex items-center gap-1">
        <span className="text-[var(--color-text-secondary)]">{t('settings.general.uiZoomShortcutWindows')}</span>
        <KbdGroup>
          <Kbd size="xs">Ctrl</Kbd>
          <Kbd size="xs">+</Kbd>
        </KbdGroup>
        <span>/</span>
        <KbdGroup>
          <Kbd size="xs">Ctrl</Kbd>
          <Kbd size="xs">-</Kbd>
        </KbdGroup>
        <span>/</span>
        <KbdGroup>
          <Kbd size="xs">Ctrl</Kbd>
          <Kbd size="xs">0</Kbd>
        </KbdGroup>
      </span>
      <span>{t('settings.general.uiZoomShortcutResetHint')}</span>
    </div>
  )

  const renderUiZoomSection = (title: ReactNode) => (
    <SettingsSection title={title} description={t('settings.general.uiZoomDescription')}>
      <SettingsGroup>
        <SettingsBlock className="space-y-3">
          <div
            className={`settings-zoom-control flex items-center gap-3 ${isUiZoomDragging ? 'is-dragging' : ''}`}
            style={{ '--settings-zoom-range-progress': uiZoomRangeProgress } as CSSProperties}
          >
            <div className="settings-zoom-range-wrap min-w-0 flex-1">
              <div className="settings-zoom-preview" aria-hidden="true">
                {uiZoomPercent}%
              </div>
              <input
                type="range"
                aria-label={t('settings.general.uiZoom')}
                min={UI_ZOOM_MIN}
                max={UI_ZOOM_MAX}
                step={UI_ZOOM_STEP}
                value={uiZoomDraft}
                onPointerDown={() => {
                  setUiZoomDraggingState(true)
                }}
                onPointerUp={(e) => commitUiZoom(e.currentTarget.valueAsNumber)}
                onPointerCancel={() => {
                  setUiZoomDraggingState(false)
                  setUiZoomDraft(uiZoom)
                }}
                onChange={(e) => {
                  const nextZoom = Number.isFinite(e.currentTarget.valueAsNumber)
                    ? e.currentTarget.valueAsNumber
                    : UI_ZOOM_DEFAULT
                  setUiZoomDraft(nextZoom)
                  if (!isUiZoomDraggingRef.current) {
                    setUiZoom(nextZoom)
                  }
                }}
                onBlur={(e) => {
                  if (uiZoomDraft !== uiZoom) {
                    commitUiZoom(e.currentTarget.valueAsNumber)
                  } else {
                    setUiZoomDraggingState(false)
                  }
                }}
                className="settings-zoom-range w-full"
              />
            </div>
            <span className="w-11 shrink-0 text-right font-mono text-xs tabular-nums text-[var(--color-text-secondary)]">
              {uiZoomPercent}%
            </span>
            <Button
              variant="secondary"
              size="sm"
              className="shrink-0"
              aria-label={t('settings.general.uiZoomReset')}
              title={t('settings.general.uiZoomReset')}
              onClick={() => {
                setIsUiZoomDragging(false)
                setUiZoomDraft(UI_ZOOM_DEFAULT)
                setUiZoom(UI_ZOOM_DEFAULT)
              }}
              icon={<RotateCw size={12} strokeWidth={1.75} aria-hidden="true" />}
            >
              100%
            </Button>
          </div>
          {uiZoomShortcuts}
        </SettingsBlock>
      </SettingsGroup>
    </SettingsSection>
  )

  const selectedProxyMode = NETWORK_PROXY_MODES.find((mode) => mode.value === networkDraft.proxy.mode)
  const selectedSendBehavior = CHAT_SEND_BEHAVIORS.find((option) => option.value === chatSendBehavior)
  const fieldInvalidClass = 'aria-[invalid=true]:border-[var(--color-error)]'

  const normalizedSearchQuery = searchQuery.trim().toLowerCase()
  const isSearching = normalizedSearchQuery.length > 0

  useEffect(() => {
    setSearchDrawerOverrides({})
  }, [normalizedSearchQuery])

  const selectCategory = (category: GeneralSettingsCategory) => {
    setActiveCategory(category)
    if (searchQuery) setSearchQuery('')
    scrollSettingsContainerToTop()
  }

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape' && searchQuery) {
      event.preventDefault()
      event.stopPropagation()
      setSearchQuery('')
    }
  }

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % GENERAL_CATEGORY_TABS.length
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + GENERAL_CATEGORY_TABS.length) % GENERAL_CATEGORY_TABS.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = GENERAL_CATEGORY_TABS.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    const target = GENERAL_CATEGORY_TABS[nextIndex]
    if (!target) return
    selectCategory(target.id)
    tabRefs.current[target.id]?.focus()
  }

  const isTouchH5 = isTouchH5Document()
  const showFilesSection = detectedEditors.length > 0 || !isTouchH5
  const showDesktopOnlySections = getDesktopHost().isDesktop
  const showStorageSection = isDesktopRuntime()

  const matchSection = (terms: string[]) => {
    if (!isSearching) return true
    return terms.join(' ').toLowerCase().includes(normalizedSearchQuery)
  }
  const fileTerms: string[] = [t('settings.general.section.filesTitle')]
  if (detectedEditors.length > 0) {
    fileTerms.push(
      t('settings.general.defaultEditorTitle'),
      t('settings.general.defaultEditorDescription'),
      t('settings.general.defaultEditorAuto'),
      ...detectedEditors.map((target) => target.label),
      'editor ide 编辑器',
    )
  }
  if (!isTouchH5) {
    fileTerms.push(
      t('settings.general.fileLinkOpenModeTitle'),
      t('settings.general.fileLinkOpenModeDescription'),
      ...FILE_LINK_OPEN_MODE_ITEMS.flatMap((item) => [item.label, item.description]),
      'file link open workspace 文件 打开方式 工作台',
    )
  }
  const sectionMatches = {
    theme: matchSection([
        t('settings.general.appearanceTitle'),
        t('settings.general.appearanceDescription'),
        t('settings.general.appearance.white'),
        t('settings.general.appearance.dark'),
        t('settings.general.appearance.followSystem'),
        t('settings.general.appearance.followSystemHint'),
        ...(isTouchH5 ? [] : [
          t('settings.general.appearance.sidebarPosition'),
          t('settings.general.appearance.sidebarPositionHint'),
          t('settings.general.appearance.sidebarPositionLeft'),
          t('settings.general.appearance.sidebarPositionRight'),
        ]),
        t('themeDiy.entryButton'),
        'theme dark light palette sidebar diy 主题 浅色 深色 跟随系统 侧边栏 皮肤',
      ]),
      zoom: matchSection([
        t('settings.general.uiZoom'),
        t('settings.general.uiZoomDescription'),
        t('settings.general.uiZoomShortcutHint'),
        'zoom scale shortcut 缩放 比例 快捷键',
      ]),
      chatAppearance: matchSection([
        t('settings.chatAppearance.title'),
        t('settings.chatAppearance.description'),
        t('settings.chatAppearance.font'),
        t('settings.chatAppearance.fontSystem'),
        t('settings.chatAppearance.fontSans'),
        t('settings.chatAppearance.fontSerif'),
        t('settings.chatAppearance.fontMono'),
        t('settings.chatAppearance.fontSize'),
        t('settings.chatAppearance.width'),
        t('settings.chatAppearance.widthStandard'),
        t('settings.chatAppearance.widthWide'),
        t('settings.chatAppearance.widthFull'),
        t('settings.chatAppearance.selectionMenuPlacement'),
        t('settings.chatAppearance.selectionMenuPlacementHint'),
        t('settings.chatAppearance.selectionMenuPlacementAuto'),
        t('settings.chatAppearance.selectionMenuPlacementAbove'),
        t('settings.chatAppearance.activityDisplayMode'),
        t('settings.chatAppearance.activityDisplayModeHint'),
        t('settings.chatAppearance.activityDisplayModeCompact'),
        t('settings.chatAppearance.activityDisplayModeDetailed'),
        'chat font size width bubble activity steps 聊天 字体 字号 衬线 等宽 对话宽度 选区 气泡 执行步骤 思考展示 简洁 详细',
      ]),
      language: matchSection([
        t('settings.general.languageTitle'),
        t('settings.general.languageDescription'),
        t('settings.general.responseLangTitle'),
        t('settings.general.responseLangDescription'),
        t('settings.general.responseLangDefault'),
        ...LANGUAGES.map((item) => item.label),
        'language locale response english chinese 语言 回复语言 中文 英语',
      ]),
      input: matchSection([
        t('settings.general.section.inputTitle'),
        t('settings.general.section.inputDescription'),
        t('settings.general.chatSendBehaviorTitle'),
        t('settings.general.chatSendBehaviorDescription'),
        ...CHAT_SEND_BEHAVIORS.flatMap((item) => [item.label, item.description]),
        ...(isTouchH5 ? [] : [
          t('settings.general.promptSuggestionsEnabled'),
          t('settings.general.promptSuggestionsDescription'),
        ]),
        'enter ctrl cmd send shortcut prompt suggestion tab 发送 快捷键 输入建议',
      ]),
      tabs: !isTouchH5 && matchSection([
        t('settings.tabs.title'),
        t('settings.tabs.description'),
        t('settings.tabs.limit'),
        t('settings.tabs.limitHint'),
        t('settings.tabs.restoreOnLaunch'),
        'tab session limit restore 标签页 恢复',
      ]),
      files: showFilesSection && matchSection(fileTerms),
      modelThinking: matchSection([
        t('settings.general.section.modelThinkingTitle'),
        t('settings.general.section.modelThinkingDescription'),
        t('settings.general.defaultPermissionTitle'),
        t('settings.general.defaultPermissionHint'),
        t('settings.general.effortDefaultLabel'),
        t('settings.general.effort.low'),
        t('settings.general.effort.medium'),
        t('settings.general.effort.high'),
        t('settings.general.effort.xhigh'),
        t('settings.general.effort.max'),
        t('settings.general.thinkingEnabled'),
        t('settings.general.thinkingDescription'),
        t('settings.general.fastModeTitle'),
        t('settings.general.fastModeDescription'),
        t('settings.general.outputStyleTitle'),
        t('settings.general.outputStyleDescription'),
        ...outputStyleItems.flatMap((item) => [item.label, item.description]),
        'permission plan bypass auto effort reasoning thinking fast output style 权限 计划模式 绕过权限 推理强度 思考模式 输出风格',
      ]),
      multiAgent: matchSection([
        t('settings.general.section.multiAgentTitle'),
        t('settings.general.section.multiAgentDescription'),
        t('settings.general.agentTeamsEnabled'),
        t('settings.general.agentTeamsDescription'),
        t('settings.general.agentTeamsDefaultForNewSessions'),
        t('settings.general.workflowKeywordEnabled'),
        t('settings.general.workflowKeywordDescription'),
        t('settings.general.autoQuestionEnabled'),
        t('settings.general.autoQuestionHint'),
        t('settings.general.autoQuestionTimeout'),
        t('settings.general.autoDreamTitle'),
        t('settings.general.autoDreamDescription'),
        t('settings.general.autoDreamEnabled'),
        t('settings.general.autoDreamHintOn'),
        t('settings.general.autoDreamHintOff'),
        'agent teams ultracode workflow auto question dream memory 智能体团队 自动回答 无人值守 自动做梦 记忆',
      ]),
      advancedAgent: matchSection([
        t('settings.general.section.advancedAgentTitle'),
        t('settings.general.section.advancedAgentDescription'),
        t('settings.general.leanModeEnabled'),
        t('settings.general.leanModeDescription'),
        t('settings.general.omitCyberRiskPromptEnabled'),
        t('settings.general.omitCyberRiskPromptDescription'),
        t('settings.general.maxOutputTokensEscalationTitle'),
        t('settings.general.maxOutputTokensEscalationDescription'),
        t('settings.general.subagentConcurrencyTitle'),
        t('settings.general.subagentConcurrencyDescription'),
        'lean cyber risk safety prompt max output tokens escalation subagent concurrency 精简模式 安全提示词 输出额度 并发上限',
      ]),
      notifications: matchSection([
        t('settings.general.notificationsTitle'),
        t('settings.general.notificationsDescription'),
        t('settings.general.notificationsEnabled'),
        t('settings.general.completionSoundEnabled'),
        t('settings.general.completionSoundTest'),
        'notification alert sound audio 通知 提示音 声音',
      ]),
      usageWidget: showDesktopOnlySections && matchSection([
        t('usageWidget.settingsTitle'),
        t('usageWidget.settingsDisplayModeTitle'),
        t('usageWidget.settingsDisplayModeDesc'),
        t('usageWidget.settingsFloatingTitle'),
        t('usageWidget.settingsFloatingDesc'),
        t('usageWidget.settingsSnapTopTitle'),
        t('usageWidget.settingsSnapTopDesc'),
        t('usageWidget.snapTopButton'),
        t('usageWidget.settingsMenuBarTitle'),
        t('usageWidget.settingsMenuBarDesc'),
        'usage widget floating snap menubar tray 订阅用量 小组件 悬浮窗 贴顶 吸附 顶栏 托盘',
      ]),
      launchAtLogin: launchAtLoginVisible && matchSection([
        t('settings.general.launchAtLoginTitle'),
        t('settings.general.launchAtLoginEnabled'),
        t('settings.general.launchAtLoginDescription'),
        t('settings.general.launchAtLoginHidden'),
        t('settings.general.launchAtLoginHiddenDescription'),
        'launch login startup autostart 开机启动 自启 隐藏窗口',
      ]),
      preventSleep: showDesktopOnlySections && matchSection([
        t('settings.general.preventSleepTitle'),
        t('settings.general.preventSleepEnabled'),
        t('settings.general.preventSleepDescription'),
        'sleep awake power 防止休眠 防休眠 唤醒',
      ]),
      idlePower: showDesktopOnlySections && matchSection([
        t('settings.general.idlePowerTitle'),
        t('settings.general.idlePowerDescription'),
        t('settings.general.idlePowerAction'),
        t('settings.general.idlePowerScope'),
        t('settings.general.idlePowerScopeDescription'),
        t('settings.general.idlePowerScopeAny'),
        t('settings.general.idlePowerScopeScheduled'),
        t('settings.general.idlePowerCountdown'),
        t('settings.general.idlePowerCountdownDescription'),
        t('power.action.lock'),
        t('power.action.sleep'),
        t('power.action.hibernate'),
        t('power.action.shutdown'),
        'idle power lock sleep hibernate shutdown countdown scheduled 任务完成后 触发来源 定时任务 锁屏 睡眠 休眠 关机 倒计时',
      ]),
      remoteSwitch: showDesktopOnlySections && !isRemoteMode && matchSection([
        t('settings.remoteSwitch.title'),
        t('settings.remoteSwitch.description'),
        t('settings.remoteSwitch.busyPolicyTitle'),
        t('settings.remoteSwitch.busyPolicyDescription'),
        t('settings.remoteSwitch.busyPolicyAsk'),
        t('settings.remoteSwitch.busyPolicyKeep'),
        t('settings.remoteSwitch.busyPolicyStop'),
        t('settings.remoteSwitch.windowModeTitle'),
        t('settings.remoteSwitch.windowModeDescription'),
        t('settings.remoteSwitch.windowModeAsk'),
        t('settings.remoteSwitch.windowModeNewWindow'),
        t('settings.remoteSwitch.windowModeCurrentWindow'),
        'remote switch busy policy window mode new window current window 远程切换 忙时策略 窗口方式 新窗口 当前窗口',
      ]),
      network: matchSection([
        t('settings.general.networkTitle'),
        t('settings.general.networkDescription'),
        ...NETWORK_PROXY_MODES.flatMap((mode) => [mode.label, mode.description]),
        t('settings.general.networkProxyUrl'),
        t('settings.general.networkTimeout'),
        t('settings.general.networkTimeoutHint'),
        t('settings.general.webFetchPreflightEnabled'),
        t('settings.general.webFetchPreflightDescription'),
        'network proxy manual system direct timeout webfetch preflight 网络 代理 超时 预检',
      ]),
      webSearch: matchSection([
        t('settings.general.webSearchTitle'),
        t('settings.general.webSearchDescription'),
        t('settings.general.webSearchHint'),
        ...WEB_SEARCH_MODES.map((mode) => mode.label),
        t('settings.general.webSearchTavilyKey'),
        t('settings.general.webSearchBraveKey'),
        t('settings.general.webSearchDeepSeekKey'),
        'websearch search tavily brave deepseek api key 联网 搜索',
      ]),
      trace: matchSection([
        t('settings.general.traceTitle'),
        t('settings.general.traceDescription'),
        t('settings.general.traceEnabled'),
        'agent trace debug request 轨迹 黑匣子 排查',
      ]),
      retention: !isTouchH5 && matchSection([
        t('settings.general.sessionRetentionTitle'),
        t('settings.general.sessionRetentionDescription'),
        t('settings.general.sessionRetentionLabel'),
        'session history retention cleanup days 会话记录 保留时长 清理',
      ]),
      storage: showStorageSection && matchSection([
        t('settings.general.storageTitle'),
        t('settings.general.storageDescription'),
        t('settings.general.storageSystemTitle'),
        t('settings.general.storagePortableTitle'),
        t('settings.general.migration.title'),
        t('settings.general.migration.description'),
        'storage directory portable claude config migrate 数据存储 目录 迁移',
      ]),
  }

  const categoryMatchCounts: Record<GeneralSettingsCategory, number> = {
    appearance: Number(sectionMatches.theme) + Number(sectionMatches.zoom) + Number(sectionMatches.chatAppearance),
    workflow: Number(sectionMatches.language) + Number(sectionMatches.input) + Number(sectionMatches.tabs) + Number(sectionMatches.files),
    agent: Number(sectionMatches.modelThinking) + Number(sectionMatches.multiAgent) + Number(sectionMatches.advancedAgent),
    desktop: Number(sectionMatches.notifications) + Number(sectionMatches.usageWidget) + Number(sectionMatches.launchAtLogin) + Number(sectionMatches.preventSleep) + Number(sectionMatches.idlePower) + Number(sectionMatches.remoteSwitch),
    network: Number(sectionMatches.network) + Number(sectionMatches.webSearch) + Number(sectionMatches.trace) + Number(sectionMatches.retention) + Number(sectionMatches.storage),
  }
  const totalSearchMatches = Object.values(categoryMatchCounts).reduce((sum, count) => sum + count, 0)

  const isCategoryVisible = (category: GeneralSettingsCategory) =>
    isSearching ? categoryMatchCounts[category] > 0 : activeCategory === category

  const categoryBadge = (category: GeneralSettingsCategory) => {
    if (!isSearching) return null
    const tab = GENERAL_CATEGORY_TABS.find((item) => item.id === category)
    if (!tab) return null
    return (
      <Badge tone="brand" size="sm" pill={false}>
        {t(tab.label)}
      </Badge>
    )
  }

  const withSearchTag = (title: ReactNode, category: GeneralSettingsCategory) => {
    const badge = categoryBadge(category)
    if (!badge) return title
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span>{title}</span>
        {badge}
      </span>
    )
  }

  const effectiveAdvancedAgentOpen = isSearching
    ? (searchDrawerOverrides.advancedAgent ?? sectionMatches.advancedAgent)
    : advancedAgentOpen
  const effectiveStorageOpen = isSearching
    ? (searchDrawerOverrides.storage ?? sectionMatches.storage)
    : storageDrawerOpen

  const toggleAdvancedAgentDrawer = () => {
    if (isSearching) {
      setSearchDrawerOverrides((current) => ({ ...current, advancedAgent: !effectiveAdvancedAgentOpen }))
      return
    }
    setAdvancedAgentOpen((open) => !open)
  }

  const toggleStorageDrawer = () => {
    if (isSearching) {
      setSearchDrawerOverrides((current) => ({ ...current, storage: !effectiveStorageOpen }))
      return
    }
    setStorageDrawerOpen((open) => !open)
  }

  useEffect(() => {
    if (!didMountDismissRef.current) {
      didMountDismissRef.current = true
      return
    }
    setEffortOpen(false)
    window.dispatchEvent(new CustomEvent('cc-haha:dismiss-popovers'))
  }, [activeCategory, effectiveAdvancedAgentOpen, effectiveStorageOpen, normalizedSearchQuery])

  const activeWebSearchMode = webSearchDraft.mode ?? 'auto'
  const showTavilyKey = activeWebSearchMode === 'auto' || activeWebSearchMode === 'tavily'
  const showBraveKey = activeWebSearchMode === 'auto' || activeWebSearchMode === 'brave'
  const showDeepSeekKey = activeWebSearchMode === 'auto' || activeWebSearchMode === 'deepseek'

  const storageSummaryLabel = isEnvironmentConfigDir
    ? t('settings.general.section.storageSummaryEnv')
    : appMode.mode === 'portable'
      ? t('settings.general.section.storageSummaryCustom')
      : t('settings.general.section.storageSummarySystem')

  const advancedSummaryText = `${
    leanModeEnabled
      ? t('settings.general.section.advancedAgentSummaryLeanOn')
      : t('settings.general.section.advancedAgentSummaryLeanOff')
  } · ${
    maxConcurrentSubagents !== null
      ? t('settings.general.section.advancedAgentSummarySubagentLimit', { limit: String(maxConcurrentSubagents) })
      : t('settings.general.section.advancedAgentSummarySubagentUnlimited')
  }`

  return (
    <div ref={rootRef} className="w-full min-w-0">
      <div className="sticky top-0 z-[var(--z-sticky)] -mx-2 bg-[var(--color-surface)] px-2">
        <SettingsPageHeader
          title={t('settings.tab.general')}
          description={t('settings.general.pageDescription')}
          className="border-b-0 pb-3"
          action={(
            <div className="w-full sm:w-[240px]">
              <SearchField
                size="sm"
                value={searchQuery}
                onChange={setSearchQuery}
                onKeyDown={handleSearchKeyDown}
                label={t('settings.general.searchPlaceholder')}
                placeholder={t('settings.general.searchPlaceholder')}
                clearLabel={t('common.clearSearch')}
                data-testid="general-settings-search"
              />
            </div>
          )}
        />

        <div
          role="tablist"
          aria-label={t('settings.general.tabsAriaLabel')}
          data-testid="general-settings-tablist"
          className="scrollbar-autohide flex items-center gap-1 overflow-x-auto border-b border-[var(--color-border)]"
        >
          {GENERAL_CATEGORY_TABS.map(({ id, icon: Icon, label }, index) => {
            const selected = !isSearching && activeCategory === id
            return (
              <button
                key={id}
                ref={(el) => { tabRefs.current[id] = el }}
                id={`${tabListIdPrefix}-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls={`${tabListIdPrefix}-panel-${id}`}
                tabIndex={activeCategory === id ? 0 : -1}
                onClick={() => selectCategory(id)}
                onKeyDown={(event) => handleTabKeyDown(event, index)}
                data-testid={`general-tab-${id}`}
                className={cx(
                  'relative -mb-px inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-t-[var(--radius-md)] px-3.5 py-2.5 text-[13px] transition-colors duration-150',
                  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]',
                  selected
                    ? 'font-semibold text-[var(--color-brand)] after:absolute after:inset-x-2.5 after:bottom-0 after:h-0.5 after:rounded-t-[var(--radius-xs)] after:bg-[var(--color-brand)]'
                    : 'font-medium text-[var(--color-text-tertiary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]',
                )}
              >
                <Icon size={15} strokeWidth={1.75} aria-hidden="true" className="shrink-0" />
                <span>{t(label)}</span>
              </button>
            )
          })}
        </div>
      </div>

      {proxyManagedSettingsWarning && (
        <div
          role="alert"
          className="mt-5 rounded-[var(--radius-lg)] bg-[var(--color-warning-container)] px-4 py-3 text-xs leading-[1.5] text-[var(--color-on-warning-container)]"
        >
          {t('settings.general.proxyManagedSettingsWarning')}
        </div>
      )}

      {isSearching && totalSearchMatches > 0 && (
        <div
          data-testid="general-search-banner"
          className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-lg)] bg-[var(--color-brand-soft)] px-4 py-2.5 text-xs text-[var(--color-on-brand-soft)]"
        >
          <span>
            {t('settings.general.searchResultsCount', { count: String(totalSearchMatches) })}
          </span>
          <Button size="sm" variant="secondary" onClick={() => setSearchQuery('')}>
            {t('settings.general.searchExit')}
          </Button>
        </div>
      )}

      {isSearching && totalSearchMatches === 0 && (
        <div data-testid="general-search-empty" className="mt-6">
          <EmptyState
            title={t('settings.general.searchEmpty', { query: searchQuery.trim() })}
            action={{
              label: t('settings.general.searchExit'),
              onClick: () => setSearchQuery(''),
              variant: 'secondary',
            }}
          />
        </div>
      )}

      {/* ─── Category 1: Appearance & Reading ─────────────────────────── */}
      <div
        id={`${tabListIdPrefix}-panel-appearance`}
        role="tabpanel"
        aria-labelledby={`${tabListIdPrefix}-tab-appearance`}
        hidden={!isCategoryVisible('appearance')}
      >
      {/* Theme palettes, drawn as cards; following the system
          splits them into the ground each OS mode returns to. */}
      <div hidden={isSearching && !sectionMatches.theme}>
      <SettingsSection
        title={withSearchTag(t('settings.general.appearanceTitle'), 'appearance')}
        description={t('settings.general.appearanceDescription')}
        action={
          isRemoteMode ? undefined : (
            <Button
              size="sm"
              variant="tonal-outline"
              data-testid="open-theme-diy-button"
              icon={<Palette className="h-3.5 w-3.5" strokeWidth={1.75} />}
              onClick={() => void openThemeDiyStudio()}
            >
              {t('themeDiy.entryButton')}
            </Button>
          )
        }
      >
        <SettingsGroup>
          <SettingsBlock className="px-4 py-4">
            {isRemoteMode ? (
              <p
                data-testid="theme-diy-remote-notice"
                className="mb-3 text-xs leading-5 text-[var(--color-text-secondary)]"
              >
                {t('settings.general.appearance.remoteThemeDiyNotice')}
              </p>
            ) : null}
            {followSystemTheme ? (
              <div className="flex flex-col gap-4">
                <div>
                  <p className="mb-2 text-xs text-[var(--color-text-tertiary)]">
                    {t('settings.general.appearance.lightThemeLabel')}
                  </p>
                  <div className={`grid grid-cols-2 gap-3 ${THEME_GRID_WIDTH}`}>
                    {LIGHT_THEMES.map(({ value, label }) => (
                      <ThemeCard
                        key={value}
                        theme={value}
                        label={label}
                        selected={lightTheme === value && !customThemeState.lightCustomThemeId}
                        onSelect={() => {
                          void selectBuiltinTheme(value)
                          void setTheme(value)
                        }}
                      />
                    ))}
                  </div>
                  {!isRemoteMode && (
                    <CustomThemeGallery
                      groundFilter="light"
                      selectedThemeId={customThemeState.lightCustomThemeId}
                      onSelect={(themeId) => void selectCustomTheme(themeId, 'light')}
                    />
                  )}
                </div>
                <div>
                  <p className="mb-2 text-xs text-[var(--color-text-tertiary)]">
                    {t('settings.general.appearance.darkThemeLabel')}
                  </p>
                  <div className={`grid grid-cols-2 gap-3 ${THEME_GRID_WIDTH}`}>
                    {DARK_THEMES.map(({ value, label }) => (
                      <ThemeCard
                        key={value}
                        theme={value}
                        label={label}
                        selected={darkTheme === value && !customThemeState.darkCustomThemeId}
                        onSelect={() => {
                          void selectBuiltinTheme(value)
                          void setTheme(value)
                        }}
                      />
                    ))}
                  </div>
                  {!isRemoteMode && (
                    <CustomThemeGallery
                      groundFilter="dark"
                      selectedThemeId={customThemeState.darkCustomThemeId}
                      onSelect={(themeId) => void selectCustomTheme(themeId, 'dark')}
                    />
                  )}
                </div>
              </div>
            ) : (
              <div>
                <div className={`grid grid-cols-2 gap-3.5 ${THEME_GRID_WIDTH}`}>
                  {THEMES.map(({ value, label }) => (
                    <ThemeCard
                      key={value}
                      theme={value}
                      label={label}
                      selected={theme === value && !customThemeState.activeCustomThemeId}
                      onSelect={() => {
                        void selectBuiltinTheme(value)
                        void setTheme(value)
                      }}
                    />
                  ))}
                </div>
                {!isRemoteMode && (
                  <CustomThemeGallery
                    selectedThemeId={customThemeState.activeCustomThemeId}
                    onSelect={(themeId) => void selectCustomTheme(themeId, 'active')}
                  />
                )}
              </div>
            )}
          </SettingsBlock>
          <SettingsSwitchRow
            title={t('settings.general.appearance.followSystem')}
            description={t('settings.general.appearance.followSystemHint')}
            checked={followSystemTheme}
            onChange={(checked) => {
              setFollowSystemTheme(checked)
              useCustomThemeStore.getState().syncAppliedOverlay()
            }}
          />
          {!isTouchH5 && (
            <SettingsRow
              title={t('settings.general.appearance.sidebarPosition')}
              description={t('settings.general.appearance.sidebarPositionHint')}
              data-testid="sidebar-position-setting"
            >
              <SegmentedControl<SidebarPosition>
                label={t('settings.general.appearance.sidebarPosition')}
                size="sm"
                value={sidebarPosition}
                onChange={setSidebarPosition}
                items={[
                  {
                    value: 'left',
                    label: t('settings.general.appearance.sidebarPositionLeft'),
                    icon: <PanelLeft size={13} strokeWidth={1.75} aria-hidden="true" />,
                  },
                  {
                    value: 'right',
                    label: t('settings.general.appearance.sidebarPositionRight'),
                    icon: <PanelRight size={13} strokeWidth={1.75} aria-hidden="true" />,
                  },
                ]}
              />
            </SettingsRow>
          )}
        </SettingsGroup>
      </SettingsSection>
      </div>

      <div hidden={isSearching && !sectionMatches.zoom}>
        {renderUiZoomSection(withSearchTag(t('settings.general.uiZoom'), 'appearance'))}
      </div>

      <div hidden={isSearching && !sectionMatches.chatAppearance}>
        <ChatAppearanceSettings titleBadge={categoryBadge('appearance')} />
      </div>
      </div>

      {/* ─── Category 2: Language & Workflow ──────────────────────────── */}
      <div
        id={`${tabListIdPrefix}-panel-workflow`}
        role="tabpanel"
        aria-labelledby={`${tabListIdPrefix}-tab-workflow`}
        hidden={!isCategoryVisible('workflow')}
      >
      <div hidden={isSearching && !sectionMatches.language}>
      <SettingsSection title={withSearchTag(t('settings.general.languageTitle'), 'workflow')}>
        <SettingsGroup>
          <SettingsRow title={t('settings.general.languageTitle')} description={t('settings.general.languageDescription')}>
            <SegmentedControl<Locale>
              label={t('settings.general.languageTitle')}
              size="sm"
              value={locale}
              onChange={setLocale}
              items={LANGUAGES}
            />
          </SettingsRow>
          <SettingsRow title={t('settings.general.responseLangTitle')} description={t('settings.general.responseLangDescription')}>
            <Dropdown<string>
              items={RESPONSE_LANGUAGES}
              value={responseLanguage}
              onChange={(value) => void setResponseLanguage(value)}
              width={280}
              maxHeight={320}
              align="right"
              trigger={
                <PickerButton aria-label={t('settings.general.responseLangTitle')}>
                  {selectedResponseLanguageLabel}
                </PickerButton>
              }
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      </div>

      <div hidden={isSearching && !sectionMatches.input}>
      <SettingsSection
        title={withSearchTag(t('settings.general.section.inputTitle'), 'workflow')}
        description={t('settings.general.section.inputDescription')}
      >
        <SettingsGroup>
          <SettingsRow
            title={t('settings.general.chatSendBehaviorTitle')}
            description={selectedSendBehavior?.description ?? t('settings.general.chatSendBehaviorDescription')}
          >
            <SegmentedControl<ChatSendBehavior>
              label={t('settings.general.chatSendBehaviorTitle')}
              size="sm"
              value={chatSendBehavior}
              onChange={(value) => void setChatSendBehavior(value)}
              items={CHAT_SEND_BEHAVIORS.map(({ value, label }) => ({ value, label }))}
            />
          </SettingsRow>
          {/* The touch composer has no Tab key and never asks for suggestions. */}
          {!isTouchH5 && (
            <SettingsSwitchRow
              title={t('settings.general.promptSuggestionsEnabled')}
              description={t('settings.general.promptSuggestionsDescription')}
              checked={nextPromptSuggestionsEnabled}
              onChange={handlePromptSuggestionsToggle}
              disabled={promptSuggestionsSaving}
            />
          )}
        </SettingsGroup>
      </SettingsSection>
      </div>

      {/* The phone and tablet shells have no tab strip to manage. */}
      {!isTouchH5 && (
        <div hidden={isSearching && !sectionMatches.tabs}>
          <TabBehaviorSettings titleBadge={categoryBadge('workflow')} />
        </div>
      )}

      {showFilesSection && (
        <div hidden={isSearching && !sectionMatches.files}>
        <SettingsSection title={withSearchTag(t('settings.general.section.filesTitle'), 'workflow')}>
          <SettingsGroup>
            {/*
              Only the editors we detect, never every installed application: the menu
              offers one editor slot, and this chooses which. Hidden entirely when none
              are installed — there is nothing to pick between.
            */}
            {detectedEditors.length > 0 && (
              <SettingsRow
                title={t('settings.general.defaultEditorTitle')}
                description={t('settings.general.defaultEditorDescription')}
              >
                <Dropdown<string>
                  items={[
                    { value: '', label: t('settings.general.defaultEditorAuto') },
                    ...detectedEditors.map((target) => ({ value: target.id, label: target.label })),
                  ]}
                  value={editorTargetId ?? ''}
                  onChange={(value) => setEditorTargetId(value || null)}
                  width={240}
                  maxHeight={320}
                  align="right"
                  label={t('settings.general.defaultEditorTitle')}
                  trigger={
                    <PickerButton aria-label={t('settings.general.defaultEditorTitle')}>
                      {detectedEditors.find((target) => target.id === editorTargetId)?.label
                        ?? t('settings.general.defaultEditorAuto')}
                    </PickerButton>
                  }
                />
              </SettingsRow>
            )}
            {!isTouchH5 && (
              <SettingsRow
                title={t('settings.general.fileLinkOpenModeTitle')}
                description={t('settings.general.fileLinkOpenModeDescription')}
              >
                <Dropdown<FileLinkOpenMode>
                  items={FILE_LINK_OPEN_MODE_ITEMS}
                  value={fileLinkOpenMode}
                  onChange={setFileLinkOpenMode}
                  width={300}
                  maxHeight={320}
                  align="right"
                  label={t('settings.general.fileLinkOpenModeTitle')}
                  trigger={
                    <PickerButton aria-label={t('settings.general.fileLinkOpenModeTitle')}>
                      {selectedFileLinkOpenMode.label}
                    </PickerButton>
                  }
                />
              </SettingsRow>
            )}
          </SettingsGroup>
        </SettingsSection>
        </div>
      )}
      </div>

      {/* ─── Category 3: Agent Behavior ───────────────────────────────── */}
      <div
        id={`${tabListIdPrefix}-panel-agent`}
        role="tabpanel"
        aria-labelledby={`${tabListIdPrefix}-tab-agent`}
        hidden={!isCategoryVisible('agent')}
      >
      <div hidden={isSearching && !sectionMatches.modelThinking}>
      <SettingsSection
        title={withSearchTag(t('settings.general.section.modelThinkingTitle'), 'agent')}
        description={t('settings.general.section.modelThinkingDescription')}
      >
        <SettingsGroup>
          <SettingsRow
            title={t('settings.general.defaultPermissionTitle')}
            description={t('settings.general.defaultPermissionHint')}
          >
            <PermissionModeSelector
              value={permissionMode}
              onChange={(mode) => void setPermissionMode(mode)}
              workDir={t('settings.general.defaultPermissionScope')}
              menuPlacement="bottom"
              menuAlign="right"
            />
          </SettingsRow>
          <SettingsRow
            title={t('settings.general.effortDefaultLabel')}
            description={currentModel
              ? t('settings.general.effortModelHint', { model: currentModel.name || currentModel.id })
              : t('settings.general.effortNoModelHint')}
          >
            <Button
              ref={effortButtonRef}
              variant="secondary"
              size="base"
              disabled={!selectedEffort}
              aria-label={selectedEffort
                ? t('settings.general.effortSelectLabel', { level: effortLabels[selectedEffort] })
                : t('settings.general.effortUnavailable')}
              aria-expanded={selectedEffort ? effortOpen : undefined}
              onClick={() => setEffortOpen((open) => !open)}
              icon={<Brain size={14} strokeWidth={1.75} aria-hidden="true" />}
              iconPosition="start"
            >
              {selectedEffort ? effortLabels[selectedEffort] : t('settings.general.effortUnavailable')}
              <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" className="text-[var(--color-text-tertiary)]" />
            </Button>
            {selectedEffort && (
              <ReasoningEffortPopover
                open={effortOpen}
                anchorRef={effortButtonRef}
                options={effortOptions}
                value={selectedEffort}
                labels={effortLabels}
                ariaLabel={t('settings.general.effortDefaultLabel')}
                onChange={(level) => void setEffort(level)}
                onClose={() => setEffortOpen(false)}
              />
            )}
          </SettingsRow>
          <SettingsSwitchRow
            title={t('settings.general.thinkingEnabled')}
            description={t('settings.general.thinkingDescription')}
            help={<SettingsHelpTopic topic="thinking" />}
            checked={thinkingEnabled}
            onChange={(enabled) => void setThinkingEnabled(enabled)}
          />
          <SettingsSwitchRow
            title={t('settings.general.fastModeTitle')}
            description={t('settings.general.fastModeDescription')}
            checked={fastMode}
            onChange={(enabled) => {
              void setFastMode(enabled).catch(() => {
                addToast({ type: 'error', message: t('slashCmd.fast.saveFailed') })
              })
            }}
          />
          <SettingsRow
            title={t('settings.general.outputStyleTitle')}
            description={selectedOutputStyleDescription || t('settings.general.outputStyleDescription')}
            footer={(
              <div className="space-y-1.5 text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge size="sm" pill={false}>{outputStyleScopeLabel}</Badge>
                  {selectedOutputStyle && (
                    <Badge size="sm" pill={false}>{getOutputStyleSourceLabel(selectedOutputStyle.source, t)}</Badge>
                  )}
                  <span className="min-w-0">{outputStyleScopeHint}</span>
                </div>
                <p>{t('settings.general.outputStyleRestartHint')}</p>
                {outputStyleError && <p className="text-[var(--color-error)]">{outputStyleError}</p>}
              </div>
            )}
          >
            <Dropdown<string>
              items={outputStyleItems}
              value={outputStyle}
              onChange={(value) => void handleOutputStyleChange(value)}
              width={360}
              maxHeight={360}
              align="right"
              trigger={
                <PickerButton
                  aria-label={t('settings.general.outputStyleSelectLabel')}
                  disabled={outputStylesLoading}
                >
                  {outputStylesLoading
                    ? t('settings.general.outputStyleLoading')
                    : selectedOutputStyleLabel}
                </PickerButton>
              }
            />
          </SettingsRow>
        </SettingsGroup>
      </SettingsSection>
      </div>

      <div hidden={isSearching && !sectionMatches.multiAgent}>
      <SettingsSection
        title={withSearchTag(t('settings.general.section.multiAgentTitle'), 'agent')}
        description={t('settings.general.section.multiAgentDescription')}
      >
        <SettingsGroup>
          <SettingsSwitchRow
            title={t('settings.general.agentTeamsEnabled')}
            help={<SettingsHelpTopic topic="agentTeams" />}
            description={(
              <>
                <span>{t('settings.general.agentTeamsDescription')}</span>{' '}
                <span>{t('settings.general.agentTeamsHint')}</span>
              </>
            )}
            checked={agentTeamsEnabled}
            onChange={(enabled) => {
              // Turning it on costs tokens and time: explain before saving.
              if (enabled) setAgentTeamsNoticeTarget('enabled')
              else void handleAgentTeamsChange(false)
            }}
            disabled={agentTeamsSaving}
          />
          {agentTeamsEnabled && (
            <SettingsSwitchRow
              title={t('settings.general.agentTeamsDefaultForNewSessions')}
              description={agentTeamsDefaultForNewSessions
                ? t('settings.general.agentTeamsDefaultForNewSessionsHintOn')
                : t('settings.general.agentTeamsDefaultForNewSessionsHintOff')}
              checked={agentTeamsDefaultForNewSessions}
              onChange={(enabled) => {
                // Defaulting every new session to Agent Teams multiplies token usage: confirm first.
                if (enabled) setAgentTeamsNoticeTarget('defaultForNewSessions')
                else void handleAgentTeamsDefaultChange(false)
              }}
              disabled={agentTeamsSaving || agentTeamsDefaultSaving}
            />
          )}
          <SettingsSwitchRow
            title={t('settings.general.workflowKeywordEnabled')}
            description={t('settings.general.workflowKeywordDescription')}
            help={<SettingsHelpTopic topic="ultracode" />}
            checked={workflowKeywordTriggerEnabled}
            onChange={(enabled) => void setWorkflowKeywordTriggerEnabled(enabled)}
          />
          <SettingsSwitchRow
            title={t('settings.general.autoQuestionEnabled')}
            description={t('settings.general.autoQuestionHint')}
            help={<SettingsHelpTopic topic="autoQuestion" />}
            checked={autoQuestion.enabled}
            onChange={(enabled) => void setAutoQuestion({ ...autoQuestion, enabled }).catch(() => {
              addToast({ type: 'error', message: t('settings.general.autoQuestionSaveFailed') })
            })}
          />
          {autoQuestion.enabled && (
            <SettingsRow title={t('settings.general.autoQuestionTimeout')} layout="inline">
              <SelectField
                label={t('settings.general.autoQuestionTimeout')}
                labelHidden
                size="md"
                className="w-auto min-w-[120px]"
                value={String(autoQuestion.timeoutMinutes)}
                options={AUTO_QUESTION_TIMEOUT_OPTIONS.map((minutes) => ({
                  value: String(minutes),
                  label: t('settings.general.autoQuestionMinutes', { count: minutes }),
                }))}
                onChange={(value) => void setAutoQuestion({
                  ...autoQuestion,
                  timeoutMinutes: Number(value),
                }).catch(() => {
                  addToast({ type: 'error', message: t('settings.general.autoQuestionSaveFailed') })
                })}
              />
            </SettingsRow>
          )}
          <SettingsSwitchRow
            title={t('settings.general.autoDreamEnabled')}
            help={<SettingsHelpTopic topic="autoDream" />}
            description={autoDreamEnabled
              ? t('settings.general.autoDreamHintOn')
              : t('settings.general.autoDreamHintOff')}
            checked={autoDreamEnabled}
            onChange={handleAutoDreamToggle}
          />
        </SettingsGroup>
      </SettingsSection>
      </div>

      <div hidden={isSearching && !sectionMatches.advancedAgent}>
      <GeneralSettingsCollapsibleCard
        data-testid="general-advanced-agent-drawer"
        title={t('settings.general.section.advancedAgentTitle')}
        description={t('settings.general.section.advancedAgentDescription')}
        open={effectiveAdvancedAgentOpen}
        onToggle={toggleAdvancedAgentDrawer}
        badges={(
          <>
            <Badge size="sm" pill={false}>
              {t('settings.general.section.advancedAgentCount', { count: '4' })}
            </Badge>
            <Badge tone="brand" size="sm" pill={false}>
              {advancedSummaryText}
            </Badge>
            {categoryBadge('agent')}
          </>
        )}
      >
        <LeanModeSettings />
        <CyberRiskInstructionSettings />
        <SettingsRow
          title={t('settings.general.maxOutputTokensEscalationTitle')}
          description={t('settings.general.maxOutputTokensEscalationDescription')}
          data-testid="max-output-tokens-escalation-setting"
        >
          <SegmentedControl
            label={t('settings.general.maxOutputTokensEscalationTitle')}
            items={[
              { value: 'auto', label: t('settings.general.maxOutputTokensEscalationAuto'), disabled: outputEscalationSaving },
              { value: 'enabled', label: t('settings.general.maxOutputTokensEscalationEnabled'), disabled: outputEscalationSaving },
              { value: 'disabled', label: t('settings.general.maxOutputTokensEscalationDisabled'), disabled: outputEscalationSaving },
            ]}
            value={maxOutputTokensEscalationMode}
            onChange={(mode) => void handleOutputEscalationChange(mode)}
            size="sm"
          />
        </SettingsRow>
        <SettingsRow
          title={t('settings.general.subagentConcurrencyTitle')}
          description={t('settings.general.subagentConcurrencyDescription')}
          help={<SettingsHelpTopic topic="subagents" />}
          data-testid="subagent-concurrency-setting"
          footer={(
            <p className="text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
              {t('settings.general.subagentConcurrencyHint')}
            </p>
          )}
        >
          <Input
            type="text"
            inputMode="numeric"
            size="md"
            containerClassName="w-[180px]"
            aria-label={t('settings.general.subagentConcurrencyTitle')}
            placeholder={t('settings.general.subagentConcurrencyUnlimited')}
            value={subagentLimitInput}
            disabled={subagentLimitSaving}
            error={subagentLimitError ?? undefined}
            onChange={(event) => {
              // 保留非法草稿供保存时校验，避免 number 控件将 abc
              // 等输入过滤为空值后误保存为不限。
              setSubagentLimitInput(event.target.value)
              setSubagentLimitError(null)
            }}
          />
          <Button
            variant="secondary"
            size="base"
            disabled={subagentLimitSaving}
            onClick={() => void handleSubagentLimitSave()}
          >
            {t('common.save')}
          </Button>
        </SettingsRow>
      </GeneralSettingsCollapsibleCard>
      </div>
      </div>

      {/* ─── Category 4: Desktop & Notifications ──────────────────────── */}
      <div
        id={`${tabListIdPrefix}-panel-desktop`}
        role="tabpanel"
        aria-labelledby={`${tabListIdPrefix}-tab-desktop`}
        hidden={!isCategoryVisible('desktop')}
      >
      <div hidden={isSearching && !sectionMatches.notifications}>
      <SettingsSection
        title={withSearchTag(t('settings.general.notificationsTitle'), 'desktop')}
        description={t('settings.general.notificationsDescription')}
      >
        <SettingsGroup>
          <SettingsSwitchRow
            title={t('settings.general.notificationsEnabled')}
            description={desktopNotificationsEnabled
              ? t('settings.general.notificationsHintOn')
              : t('settings.general.notificationsHintOff')}
            checked={desktopNotificationsEnabled}
            onChange={(enabled) => void handleDesktopNotificationsToggle(enabled)}
          />
          {desktopNotificationsEnabled && (
            <SettingsRow
              layout="inline"
              title={<>{t('settings.general.notificationsStatus')}: {notificationStatusLabel[notificationPermission]}</>}
            >
              {notificationPermission !== 'granted' && notificationPermission !== 'unsupported' && (
                <Button
                  size="base"
                  variant="secondary"
                  className="whitespace-nowrap"
                  disabled={notificationActionRunning}
                  onClick={() => void handleNotificationPermissionAction()}
                >
                  {notificationPermission === 'denied'
                    ? t('settings.general.notificationsOpenSettings')
                    : t('settings.general.notificationsAuthorize')}
                </Button>
              )}
            </SettingsRow>
          )}
          <SettingsSwitchRow
            title={t('settings.general.completionSoundEnabled')}
            description={completionSoundEnabled
              ? t('settings.general.completionSoundHintOn')
              : t('settings.general.completionSoundHintOff')}
            checked={completionSoundEnabled}
            onChange={setCompletionSoundEnabled}
            action={(
              <Button
                size="sm"
                variant="secondary"
                className="whitespace-nowrap"
                icon={<Volume2 size={14} strokeWidth={1.75} aria-hidden="true" />}
                onClick={() => void previewCompletionSound()}
              >
                {t('settings.general.completionSoundTest')}
              </Button>
            )}
          />
        </SettingsGroup>
      </SettingsSection>
      </div>

      <div hidden={isSearching && !sectionMatches.usageWidget}>
        <UsageWidgetSettings titleBadge={categoryBadge('desktop')} />
      </div>
      <div hidden={isSearching && !sectionMatches.launchAtLogin}>
        <LaunchAtLoginSettings
          titleBadge={categoryBadge('desktop')}
          onAvailabilityChange={setLaunchAtLoginVisible}
        />
      </div>
      <div hidden={isSearching && !sectionMatches.preventSleep}>
        <PreventSleepSettings titleBadge={categoryBadge('desktop')} />
      </div>
      <div hidden={isSearching && !sectionMatches.idlePower}>
        <IdlePowerSettings titleBadge={categoryBadge('desktop')} />
      </div>
      <div hidden={isSearching && !sectionMatches.remoteSwitch}>
        <RemoteSwitchSettings titleBadge={categoryBadge('desktop')} />
      </div>
      </div>

      {/* ─── Category 5: Network & Data ───────────────────────────────── */}
      <div
        id={`${tabListIdPrefix}-panel-network`}
        role="tabpanel"
        aria-labelledby={`${tabListIdPrefix}-tab-network`}
        hidden={!isCategoryVisible('network')}
      >
      <div hidden={isSearching && !sectionMatches.network}>
      <SettingsSection
        title={withSearchTag(t('settings.general.networkTitle'), 'network')}
        description={t('settings.general.networkDescription')}
      >
        <SettingsGroup>
          <SettingsBlock>
            <SegmentedControl<NetworkProxyMode>
              label={t('settings.general.networkTitle')}
              layout="fill"
              size="sm"
              value={networkDraft.proxy.mode}
              onChange={(mode) => {
                setNetworkDraft((current) => ({
                  ...current,
                  proxy: { ...current.proxy, mode },
                }))
                setNetworkSaveError(null)
              }}
              items={NETWORK_PROXY_MODES.map(({ value, label }) => ({ value, label }))}
            />
            {selectedProxyMode && (
              <p className="mt-2 text-xs leading-[1.5] text-[var(--color-text-tertiary)]">{selectedProxyMode.description}</p>
            )}
          </SettingsBlock>

          {networkDraft.proxy.mode === 'manual' && (
            <SettingsRow
              title={t('settings.general.networkProxyUrl')}
              htmlFor="network-proxy-url"
              description={networkProxyError
                ? <span className="text-[var(--color-error)]">{networkProxyError}</span>
                : t('settings.general.networkProxyUrlHint')}
            >
              <Input
                id="network-proxy-url"
                size="md"
                containerClassName="w-full sm:w-[260px]"
                className={`font-mono text-xs ${fieldInvalidClass}`}
                value={networkDraft.proxy.url}
                placeholder="http://127.0.0.1:7890"
                autoComplete="off"
                aria-invalid={networkProxyError ? true : undefined}
                onChange={(event) => {
                  setNetworkDraft((current) => ({
                    ...current,
                    proxy: { ...current.proxy, url: event.target.value },
                  }))
                  setNetworkSaveError(null)
                }}
              />
            </SettingsRow>
          )}

          <SettingsRow
            title={t('settings.general.networkTimeout')}
            htmlFor="network-timeout-seconds"
            descriptionId="network-timeout-help"
            description={networkTimeoutError
              ? <span className="text-[var(--color-error)]">{networkTimeoutError}</span>
              : t('settings.general.networkTimeoutHint')}
          >
            <Button
              type="button"
              size="base"
              variant="secondary"
              className="px-2.5 font-mono tabular-nums"
              aria-label={t('settings.general.networkTimeoutDecrease')}
              onClick={() => setNetworkTimeoutSeconds((parsedNetworkTimeoutSeconds ?? timeoutSeconds) - NETWORK_TIMEOUT_STEP_SECONDS)}
            >
              -30
            </Button>
            <NumberField
              id="network-timeout-seconds"
              unit={t('settings.general.networkTimeoutUnit')}
              min={NETWORK_TIMEOUT_MIN_SECONDS}
              max={NETWORK_TIMEOUT_MAX_SECONDS}
              value={networkTimeoutInput}
              invalid={!!networkTimeoutError}
              describedBy="network-timeout-help"
              onChange={(nextValue) => {
                if (!/^\d*$/.test(nextValue)) return
                setNetworkTimeoutInput(nextValue)
                const seconds = Number(nextValue)
                if (nextValue.length > 0 && seconds >= NETWORK_TIMEOUT_MIN_SECONDS && seconds <= NETWORK_TIMEOUT_MAX_SECONDS) {
                  setNetworkDraft((current) => ({
                    ...current,
                    aiRequestTimeoutMs: seconds * 1000,
                  }))
                }
                setNetworkSaveError(null)
              }}
            />
            <Button
              type="button"
              size="base"
              variant="secondary"
              className="px-2.5 font-mono tabular-nums"
              aria-label={t('settings.general.networkTimeoutIncrease')}
              onClick={() => setNetworkTimeoutSeconds((parsedNetworkTimeoutSeconds ?? timeoutSeconds) + NETWORK_TIMEOUT_STEP_SECONDS)}
            >
              +30
            </Button>
          </SettingsRow>

          <SettingsBlock className="flex items-center justify-between gap-4">
            <div className="min-w-0 text-xs leading-[1.5]">
              <p className="text-[var(--color-text-tertiary)]">{t('settings.general.networkScopeHint')}</p>
              {networkSaveError && (
                <p className="mt-1 text-[var(--color-error)]">{networkSaveError}</p>
              )}
            </div>
            <Button
              size="base"
              variant="secondary"
              className="shrink-0 whitespace-nowrap"
              disabled={!networkDirty || !!networkProxyError || !!networkTimeoutError || isSavingNetwork}
              loading={isSavingNetwork}
              onClick={() => void saveNetworkSettings()}
            >
              {t('settings.general.networkSave')}
            </Button>
          </SettingsBlock>

          <SettingsSwitchRow
            title={t('settings.general.webFetchPreflightEnabled')}
            help={<SettingsHelpTopic topic="webFetchPreflight" />}
            description={(
              <>
                <span>{t('settings.general.webFetchPreflightDescription')}</span>{' '}
                <span>{t('settings.general.webFetchPreflightHint')}</span>
              </>
            )}
            checked={skipWebFetchPreflight}
            onChange={(enabled) => void setSkipWebFetchPreflight(enabled)}
          />
        </SettingsGroup>
      </SettingsSection>
      </div>

      <div hidden={isSearching && !sectionMatches.webSearch}>
      <SettingsSection
        title={withSearchTag(t('settings.general.webSearchTitle'), 'network')}
        description={t('settings.general.webSearchDescription')}
      >
        <SettingsGroup>
          <SettingsBlock>
            <SegmentedControl<WebSearchMode>
              label={t('settings.general.webSearchTitle')}
              layout="fill"
              size="sm"
              value={activeWebSearchMode}
              onChange={(mode) => setWebSearchDraft({ ...webSearchDraft, mode })}
              items={WEB_SEARCH_MODES.map(({ value, label }) => ({ value, label, title: label }))}
            />
            <p className="mt-2 text-xs leading-[1.5] text-[var(--color-text-tertiary)]">{t('settings.general.webSearchHint')}</p>
          </SettingsBlock>
          {showTavilyKey && (
            <SettingsRow
              title={t('settings.general.webSearchTavilyKey')}
              htmlFor="web-search-tavily-key"
              description={(
                <>
                  {t('settings.general.webSearchTavilyFreeHint')}{' '}
                  <a
                    href="https://app.tavily.com/home"
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t('settings.general.webSearchTavilyApiKeyLink')}
                    className="whitespace-nowrap text-[var(--color-text-accent)] hover:underline"
                  >
                    {t('settings.general.webSearchGetApiKey')}
                  </a>
                </>
              )}
            >
              <Input
                id="web-search-tavily-key"
                type="password"
                size="md"
                containerClassName="w-full sm:w-[260px]"
                value={webSearchDraft.tavilyApiKey ?? ''}
                placeholder="tvly-..."
                autoComplete="off"
                onChange={(event) =>
                  setWebSearchDraft({
                    ...webSearchDraft,
                    tavilyApiKey: event.target.value,
                  })
                }
              />
            </SettingsRow>
          )}
          {showBraveKey && (
            <SettingsRow
              title={t('settings.general.webSearchBraveKey')}
              htmlFor="web-search-brave-key"
              description={(
                <>
                  {t('settings.general.webSearchBraveFreeHint')}{' '}
                  <a
                    href="https://api-dashboard.search.brave.com/app/keys"
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t('settings.general.webSearchBraveApiKeyLink')}
                    className="whitespace-nowrap text-[var(--color-text-accent)] hover:underline"
                  >
                    {t('settings.general.webSearchGetApiKey')}
                  </a>
                </>
              )}
            >
              <Input
                id="web-search-brave-key"
                type="password"
                size="md"
                containerClassName="w-full sm:w-[260px]"
                value={webSearchDraft.braveApiKey ?? ''}
                placeholder={t('settings.general.webSearchBravePlaceholder')}
                autoComplete="off"
                onChange={(event) =>
                  setWebSearchDraft({
                    ...webSearchDraft,
                    braveApiKey: event.target.value,
                  })
                }
              />
            </SettingsRow>
          )}
          {showDeepSeekKey && (
            <SettingsRow
              title={t('settings.general.webSearchDeepSeekKey')}
              htmlFor="web-search-deepseek-key"
              description={(
                <>
                  {t('settings.general.webSearchDeepSeekHint')}{' '}
                  <a
                    href="https://platform.deepseek.com/api_keys"
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t('settings.general.webSearchDeepSeekApiKeyLink')}
                    className="whitespace-nowrap text-[var(--color-text-accent)] hover:underline"
                  >
                    {t('settings.general.webSearchGetApiKey')}
                  </a>
                </>
              )}
            >
              <Input
                id="web-search-deepseek-key"
                type="password"
                size="md"
                containerClassName="w-full sm:w-[260px]"
                value={webSearchDraft.deepseekApiKey ?? ''}
                placeholder={t('settings.general.webSearchDeepSeekPlaceholder')}
                autoComplete="off"
                onChange={(event) =>
                  setWebSearchDraft({
                    ...webSearchDraft,
                    deepseekApiKey: event.target.value,
                  })
                }
              />
            </SettingsRow>
          )}
          <SettingsBlock className="flex justify-end">
            <Button
              size="base"
              variant="secondary"
              className="whitespace-nowrap"
              disabled={!webSearchDirty}
              onClick={() => void setWebSearch(webSearchDraft)}
            >
              {t('settings.general.webSearchSave')}
            </Button>
          </SettingsBlock>
        </SettingsGroup>
      </SettingsSection>
      </div>

      <div hidden={isSearching && !sectionMatches.trace}>
      <SettingsSection
        title={withSearchTag(t('settings.general.traceTitle'), 'network')}
        description={t('settings.general.traceDescription')}
      >
        <SettingsGroup>
          <SettingsSwitchRow
            title={t('settings.general.traceEnabled')}
            help={<SettingsHelpTopic topic="trace" />}
            description={traceCapture.enabled ? t('settings.general.traceHintOn') : t('settings.general.traceHintOff')}
            checked={traceCapture.enabled}
            onChange={(enabled) => void setTraceCaptureEnabled(enabled)}
            footer={traceCapture.storageDir ? (
              <div className="truncate rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] px-2 py-1 font-mono text-[11px] text-[var(--color-text-secondary)]">
                {traceCapture.storageDir}
              </div>
            ) : undefined}
          />
        </SettingsGroup>
      </SettingsSection>
      </div>

      {/*
        Retention changes delete transcripts irreversibly and the server only
        accepts them with the desktop process token, so a paired phone browser
        would only ever see a 403 here.
      */}
      {!isTouchH5 && (
        <div hidden={isSearching && !sectionMatches.retention}>
        <SettingsSection
          title={withSearchTag(t('settings.general.sessionRetentionTitle'), 'network')}
          description={t('settings.general.sessionRetentionDescription')}
        >
          <SettingsGroup>
            <SettingsRow
              title={t('settings.general.sessionRetentionLabel')}
              htmlFor="session-retention-days"
              descriptionId="session-retention-help"
              description={(
                <>
                  <span className="text-[var(--color-text-secondary)]">
                    {effectiveRetentionDays === 0
                      ? t('settings.general.sessionRetentionCurrentOff')
                      : t('settings.general.sessionRetentionCurrent', { days: String(effectiveRetentionDays) })}
                  </span>
                  {' · '}
                  {retentionInputError
                    ? <span className="text-[var(--color-error)]">{retentionInputError}</span>
                    : <span>{t('settings.general.sessionRetentionHint')}</span>}
                </>
              )}
              footer={retentionSaveError ? (
                <p className="text-xs text-[var(--color-error)]">{retentionSaveError}</p>
              ) : undefined}
            >
              <NumberField
                id="session-retention-days"
                unit={t('settings.general.sessionRetentionUnit')}
                min={0}
                max={MAX_CLEANUP_PERIOD_DAYS}
                value={retentionInput}
                invalid={!!retentionInputError}
                describedBy="session-retention-help"
                onChange={(nextValue) => {
                  if (!/^\d*$/.test(nextValue)) return
                  setRetentionInput(nextValue)
                  setRetentionSaveError(null)
                }}
              />
              <Button
                size="base"
                variant="secondary"
                className="whitespace-nowrap"
                disabled={
                  !retentionDirty ||
                  !!retentionInputError ||
                  retentionActionRunning ||
                  retentionPreviewLoading
                }
                loading={retentionPreviewLoading || retentionActionRunning}
                onClick={() => void openRetentionConfirm()}
              >
                {t('settings.general.sessionRetentionSave')}
              </Button>
            </SettingsRow>
          </SettingsGroup>
        </SettingsSection>
        </div>
      )}

      {showStorageSection && (
        <div hidden={isSearching && !sectionMatches.storage}>
        <GeneralSettingsCollapsibleCard
          data-testid="general-storage-drawer"
          title={t('settings.general.storageTitle')}
          description={t('settings.general.storageDescription')}
          open={effectiveStorageOpen}
          onToggle={toggleStorageDrawer}
          badges={(
            <>
              <Badge size="sm" pill={false}>{t('settings.general.section.storageLowFreqBadge')}</Badge>
              <Badge tone="brand" size="sm" pill={false}>{storageSummaryLabel}</Badge>
              {(migrationStatus.hasError || migrationStatus.stage === 'failed') && (
                <Badge tone="danger" size="sm" pill={false}>{t('settings.general.migration.failed')}</Badge>
              )}
              {!migrationStatus.hasError && migrationStatus.stage === 'completed' && (
                <Badge tone="success" size="sm" pill={false}>{t('settings.general.migration.completed')}</Badge>
              )}
              {categoryBadge('network')}
            </>
          )}
        >
          <button
            type="button"
            disabled={migrationRunning}
            onClick={() => {
              if (isEnvironmentConfigDir) {
                setModeError(t('settings.general.storageEnvironmentSwitchBlocked'))
                return
              }
              if (appMode.mode !== 'default') {
                openModeSwitchConfirm('default')
              }
            }}
            aria-pressed={appMode.mode === 'default' && !isEnvironmentConfigDir}
            className="group flex w-full items-start gap-3 px-4 py-3 text-left disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
          >
            <StorageOptionText
              selected={appMode.mode === 'default' && !isEnvironmentConfigDir}
              icon={<AppWindow size={16} strokeWidth={1.75} aria-hidden="true" />}
              title={t('settings.general.storageSystemTitle')}
              description={t('settings.general.storageSystemDescription')}
            />
          </button>

          <div className="px-4 py-3">
            <div className="flex items-start gap-3">
              <StorageOptionText
                selected={appMode.mode === 'portable' && !isEnvironmentConfigDir}
                icon={<FolderInput size={16} strokeWidth={1.75} aria-hidden="true" />}
                title={t('settings.general.storagePortableTitle')}
                description={t('settings.general.storagePortableDescription')}
              />
            </div>
            <div className="mt-3 flex items-end gap-2 pl-7">
              <Input
                id="portable-data-dir"
                label={t('settings.general.storagePortableDirLabel')}
                size="md"
                containerClassName="min-w-0 flex-1"
                value={portableDirDraft}
                placeholder={t('settings.general.storagePortableDirPlaceholder')}
                onChange={(event) => {
                  setPortableDirDraft(event.target.value)
                  setModeError(null)
                }}
                className="font-mono text-xs"
                disabled={migrationRunning}
              />
              <Button
                type="button"
                size="base"
                variant="secondary"
                className="shrink-0 whitespace-nowrap"
                onClick={() => void openPortableDirPicker()}
                disabled={migrationRunning}
              >
                {t('settings.general.storageChooseDir')}
              </Button>
            </div>
            <div className="mt-3 flex justify-end">
              <Button
                type="button"
                size="base"
                variant="secondary"
                disabled={modeActionRunning || migrationRunning || (appMode.mode === 'portable' && portableDirDraft.trim() === (appMode.portableDir ?? ''))}
                onClick={() => openModeSwitchConfirm('portable')}
              >
                {t('settings.general.storageApplyPortable')}
              </Button>
            </div>
          </div>

          <SettingsBlock className="space-y-3">
            {activeConfigDir && (
              <div>
                <div className="text-xs text-[var(--color-text-tertiary)]">{t('settings.general.storageActiveDir')}</div>
                <div className="mt-1 break-all rounded-[var(--radius-sm)] bg-[var(--color-surface-container)] px-2 py-1 font-mono text-xs text-[var(--color-text-secondary)]">
                  {activeConfigDir}
                </div>
              </div>
            )}
            {isEnvironmentConfigDir && (
              <StorageNotice>{t('settings.general.storageEnvironmentHint')}</StorageNotice>
            )}
            {appModeRequiresRestart && (
              <StorageNotice>{t('settings.general.storageRestartHint')}</StorageNotice>
            )}
            <p className="text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
              {t('settings.general.storageMoveHint')}
            </p>
            {modeError && (
              <p className="text-xs text-[var(--color-error)]">{modeError}</p>
            )}
          </SettingsBlock>

          <DataMigrationSettings
            environmentControlled={isEnvironmentConfigDir}
            disabled={modeActionRunning || appModeRequiresRestart}
            onBusyChange={handleMigrationBusyChange}
            onStatusChange={handleMigrationStatusChange}
          />
        </GeneralSettingsCollapsibleCard>
        </div>
      )}
      </div>

      <AgentTeamsCostDialog
        open={agentTeamsNoticeTarget !== null}
        onClose={() => setAgentTeamsNoticeTarget(null)}
        onConfirm={() => {
          const target = agentTeamsNoticeTarget
          setAgentTeamsNoticeTarget(null)
          if (target === 'enabled') {
            void handleAgentTeamsChange(true)
          } else if (target === 'defaultForNewSessions') {
            void handleAgentTeamsDefaultChange(true)
          }
        }}
      />

      {/* Confirm dialog for mode switch */}
      <ConfirmDialog
        open={modeSwitchConfirmOpen}
        onClose={closeModeSwitchConfirm}
        onConfirm={() => void confirmModeSwitch()}
        title={t('settings.general.modeSwitchTitle')}
        body={(
          <div className="space-y-3 text-[13px] leading-6 text-[var(--color-text-secondary)]">
            <p>
              {pendingMode === 'portable'
                ? t('settings.general.storageSwitchPortableBody')
                : t('settings.general.storageSwitchDefaultBody')}
            </p>
            {pendingMode === 'portable' && pendingPortableDir && (
              <div className="break-all rounded-[var(--radius-md)] bg-[var(--color-surface-container)] px-3 py-2 font-mono text-xs text-[var(--color-text-secondary)]">
                {pendingPortableDir}
              </div>
            )}
            <p>{t('settings.general.storageSwitchRestartBody')}</p>
          </div>
        )}
        confirmLabel={t('settings.general.modeSwitchConfirm')}
        cancelLabel={t('common.cancel')}
        confirmVariant="primary"
        loading={modeActionRunning}
      />
      <ConfirmDialog
        open={promptSuggestionsConfirmOpen}
        onClose={() => {
          if (!promptSuggestionsSaving) setPromptSuggestionsConfirmOpen(false)
        }}
        onConfirm={() => void confirmPromptSuggestionsEnable()}
        title={t('settings.general.promptSuggestionsConfirmTitle')}
        body={(
          <div className="space-y-2">
            <p>{t('settings.general.promptSuggestionsConfirmHow')}</p>
            <p>{t('settings.general.promptSuggestionsConfirmTokenCost')}</p>
          </div>
        )}
        confirmLabel={t('settings.general.promptSuggestionsConfirmEnable')}
        cancelLabel={t('common.cancel')}
        confirmVariant="primary"
        loading={promptSuggestionsSaving}
      />
      <ConfirmDialog
        open={autoDreamConfirmOpen}
        onClose={() => {
          if (!autoDreamActionRunning) setAutoDreamConfirmOpen(false)
        }}
        onConfirm={() => void confirmAutoDreamEnable()}
        title={t('settings.general.autoDreamConfirmTitle')}
        body={(
          <div className="space-y-2">
            <p>{t('settings.general.autoDreamConfirmKeepRunning')}</p>
            <p>{t('settings.general.autoDreamConfirmTokenCost')}</p>
          </div>
        )}
        confirmLabel={t('settings.general.autoDreamConfirmEnable')}
        cancelLabel={t('common.cancel')}
        confirmVariant="primary"
        loading={autoDreamActionRunning}
      />
      <ConfirmDialog
        open={retentionConfirmOpen}
        onClose={closeRetentionConfirm}
        onConfirm={() => void confirmRetentionChange()}
        title={t('settings.general.sessionRetentionConfirmTitle')}
        body={(
          <div className="space-y-2 text-[13px] leading-6">
            <p>
              {retentionPendingDays === 0
                ? t('settings.general.sessionRetentionConfirmDisable')
                : t('settings.general.sessionRetentionConfirmDelete', {
                    days: String(retentionPendingDays ?? effectiveRetentionDays),
                  })}
            </p>
            <p className="text-[var(--color-text-tertiary)]">
              {retentionPreviewFiles === null
                ? t('settings.general.sessionRetentionPreviewUnavailable')
                : t('settings.general.sessionRetentionPreview', {
                    count: String(retentionPreviewFiles),
                  })}
            </p>
            {retentionSaveError && (
              <p className="text-[var(--color-error)]">{retentionSaveError}</p>
            )}
          </div>
        )}
        confirmLabel={t('settings.general.sessionRetentionConfirmAction')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
        loading={retentionActionRunning}
      />
    </div>
  )
}

/**
 * The secondary button a `Dropdown` opens from: current value, then a chevron.
 * Forwards its ref and props because `Dropdown` clones its trigger to attach both.
 */
const PickerButton = forwardRef<HTMLButtonElement, ButtonProps & { children: ReactNode }>(
  function PickerButton({ children, className, ...props }, ref) {
    return (
      <Button
        ref={ref}
        variant="secondary"
        size="base"
        className={cx('max-w-[240px] gap-2', className)}
        {...props}
      >
        <span className="min-w-0 truncate">{children}</span>
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
      </Button>
    )
  },
)

/**
 * The swatches are previews, not content, so they keep the size they were drawn
 * at (about 190px across three columns) however wide the settings frame grows,
 * rather than swelling into 330px posters on a large display. The grid sits at
 * the start of its block, the way the rows' labels do.
 */
const THEME_GRID_WIDTH = 'max-w-[600px]'

/**
 * A palette card. The miniature is painted from the palette's own source
 * variables: `data-theme` re-declares the `--cc-*` ramp on the swatch, so it
 * shows the real colours of that theme without copying a single value here.
 * The selection ring and frame use the app's current tokens, which the swatch
 * inherits because the semantic layer resolves them on the root.
 */
function ThemeCard({ theme, label, selected, onSelect }: {
  theme: ThemeMode
  label: string
  selected: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className="group grid min-w-0 justify-items-center gap-2 rounded-[var(--radius-md)] text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface-container)]"
    >
      <span
        aria-hidden="true"
        data-theme={theme}
        className={cx(
          'grid aspect-[16/10] w-full grid-cols-[28%_1fr] overflow-hidden rounded-[var(--radius-md)] transition-shadow duration-150',
          selected
            ? 'shadow-[0_0_0_2px_var(--color-brand)]'
            : 'shadow-[inset_0_0_0_1px_var(--color-outline)] group-hover:shadow-[inset_0_0_0_1px_var(--color-border-strong)]',
        )}
      >
        <span className="flex flex-col gap-1 bg-[var(--cc-s0)] px-[16%] pt-[26%]">
          <span className="h-[3px] rounded-full bg-[var(--cc-bd2)]" />
          <span className="h-[3px] w-2/3 rounded-full bg-[var(--cc-bd)]" />
          <span className="h-[3px] w-3/4 rounded-full bg-[var(--cc-bd)]" />
        </span>
        <span className="flex flex-col gap-1.5 bg-[var(--cc-bg)] px-[14%] pb-[12%] pt-[20%]">
          <span className="h-[3px] w-3/5 rounded-full bg-[var(--cc-t3)]" />
          <span className="h-[3px] rounded-full bg-[var(--cc-bd2)]" />
          <span className="h-[3px] w-4/5 rounded-full bg-[var(--cc-bd2)]" />
          <span className="mt-auto h-2 w-2 self-end rounded-full bg-[var(--cc-ac)]" />
        </span>
      </span>
      <span
        className={cx(
          'max-w-full truncate',
          selected
            ? 'font-medium text-[var(--color-text-primary)]'
            : 'text-[var(--color-text-secondary)] group-hover:text-[var(--color-text-primary)]',
        )}
      >
        {label}
      </span>
    </button>
  )
}

/** Radio mark + icon + title/description for one data-storage choice. */
function StorageOptionText({ selected, icon, title, description }: {
  selected: boolean
  icon: ReactNode
  title: string
  description: string
}) {
  return (
    <>
      <span
        aria-hidden="true"
        className={cx(
          'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border',
          selected
            ? 'border-[1.5px] border-[var(--color-brand)]'
            : 'border-[var(--color-border-strong)] group-hover:border-[var(--color-text-secondary)]',
        )}
      >
        {selected && <span className="h-2 w-2 rounded-full bg-[var(--color-brand)]" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5 text-[13px] font-medium leading-5 text-[var(--color-text-primary)]">
          <span className="text-[var(--color-text-tertiary)]">{icon}</span>
          {title}
        </span>
        <span className="mt-0.5 block text-xs leading-[1.5] text-[var(--color-text-tertiary)]">{description}</span>
      </span>
    </>
  )
}

function StorageNotice({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-[var(--radius-md)] bg-[var(--color-warning-container)] px-3 py-2 text-xs leading-[1.5] text-[var(--color-on-warning-container)]">
      {children}
    </div>
  )
}

/**
 * A short whole-number field with its unit inside the box. Built on `Input`;
 * the invalid border comes from `aria-invalid` because the error text lives in
 * the row's description line, not under the field.
 */
function NumberField({ id, unit, min, max, value, invalid, describedBy, onChange }: {
  id: string
  unit: string
  min: number
  max: number
  value: string
  invalid: boolean
  describedBy: string
  onChange: (value: string) => void
}) {
  return (
    <div className="relative w-[120px]">
      <Input
        id={id}
        type="number"
        size="md"
        min={min}
        max={max}
        step={1}
        inputMode="numeric"
        value={value}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        onChange={(event) => onChange(event.currentTarget.value)}
        className="pr-9 tabular-nums aria-[invalid=true]:border-[var(--color-error)]"
      />
      <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-[var(--color-text-tertiary)]">
        {unit}
      </span>
    </div>
  )
}

function getBuiltInOutputStyleTranslationKeys(style: {
  value: string
  source: OutputStyleSource
}) {
  if (style.source !== 'built-in') return null
  return BUILT_IN_OUTPUT_STYLE_TRANSLATION_KEYS[
    style.value as keyof typeof BUILT_IN_OUTPUT_STYLE_TRANSLATION_KEYS
  ] ?? null
}

function getOutputStyleLabel(
  style: {
    value: string
    label: string
    source: OutputStyleSource
  },
  t: (key: TranslationKey) => string,
) {
  const keys = getBuiltInOutputStyleTranslationKeys(style)
  return keys ? t(keys.label) : style.label
}

function getOutputStyleDescription(
  style: {
    value: string
    description: string
    source: OutputStyleSource
  },
  t: (key: TranslationKey) => string,
) {
  const keys = getBuiltInOutputStyleTranslationKeys(style)
  return keys ? t(keys.description) : style.description
}

function getOutputStyleSourceLabel(
  source: OutputStyleSource,
  t: (key: TranslationKey) => string,
) {
  switch (source) {
    case 'built-in':
      return t('settings.general.outputStyleSourceBuiltIn')
    case 'userSettings':
      return t('settings.general.outputStyleSourceUser')
    case 'projectSettings':
      return t('settings.general.outputStyleSourceProject')
    case 'localSettings':
      return t('settings.general.outputStyleSourceLocal')
    case 'policySettings':
      return t('settings.general.outputStyleSourcePolicy')
    case 'plugin':
      return t('settings.general.outputStyleSourcePlugin')
  }
}
