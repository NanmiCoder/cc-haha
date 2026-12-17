import { create } from 'zustand'
import { ApiError } from '../api/client'
import { settingsApi } from '../api/settings'
import { modelsApi } from '../api/models'
import { h5AccessApi } from '../api/h5Access'
import { tracesApi } from '../api/traces'
import { DEFAULT_TERMINAL_FONT_SIZE, normalizeTerminalFontSize } from '../lib/terminalTheme'
import {
  isMaxConcurrentSubagents,
  type AppMode,
  type AppModeConfig,
  type ChatSendBehavior,
  type DesktopTerminalSettings,
  type DesktopTerminalStartupShell,
  type H5AccessDiagnostics,
  type H5AccessSettings,
  type NetworkSettings,
  type OutputStyleOption,
  type OutputStylesResponse,
  type PermissionMode,
  type EffortLevel,
  type ModelInfo,
  type ThemeMode,
  type UpdateProxyMode,
  type UpdateProxySettings,
  type UserSettings,
  type WebSearchSettings,
} from '../types/settings'
import type { TraceCaptureSettings } from '../types/trace'
import { getDesktopHost } from '../lib/desktopHost'
import type { Locale } from '../i18n'
import {
  APP_ZOOM_CONTROL_STEP,
  DEFAULT_APP_ZOOM,
  MAX_APP_ZOOM,
  MIN_APP_ZOOM,
  applyAppZoomLevel,
  normalizeAppZoomLevel,
  readStoredAppZoomLevel,
} from '../lib/appZoom'
import { useUIStore } from './uiStore'
import {
  DEFAULT_AUTO_QUESTION_SETTINGS,
  normalizeAutoQuestionSettings,
  type AutoQuestionSettings,
} from '../../../src/shared/autoQuestionSettings'
import {
  DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
  normalizeCustomSystemPromptSettings,
  type CustomSystemPromptSettings,
} from '../../../src/shared/customSystemPromptSettings'
import {
  applyDocumentLocale,
  getInitialLocale,
  LOCALE_STORAGE_KEY,
  subscribeLocaleChanges,
} from '../i18n/locale'

export const UI_ZOOM_MIN = MIN_APP_ZOOM
export const UI_ZOOM_MAX = MAX_APP_ZOOM
export const UI_ZOOM_STEP = APP_ZOOM_CONTROL_STEP
export const UI_ZOOM_DEFAULT = DEFAULT_APP_ZOOM
let desktopNotificationsSaveQueue: Promise<void> = Promise.resolve()

/** Mirrors DEFAULT_SESSION_RETENTION_DAYS in src/utils/cleanup.ts. */
export const DEFAULT_CLEANUP_PERIOD_DAYS = 365
/** Mirrors MAX_SESSION_RETENTION_DAYS in src/server/api/settings.ts. */
export const MAX_CLEANUP_PERIOD_DAYS = 3650

type SettingsStore = {
  permissionMode: PermissionMode
  currentModel: ModelInfo | null
  effortLevel: EffortLevel
  thinkingEnabled: boolean
  fastMode: boolean
  workflowKeywordTriggerEnabled: boolean
  nextPromptSuggestionsEnabled: boolean
  maxOutputTokensEscalationMode: 'auto' | 'enabled' | 'disabled'
  leanModeEnabled: boolean
  includeCyberRiskInstruction: boolean
  agentTeamsEnabled: boolean
  agentTeamsDefaultForNewSessions: boolean
  maxConcurrentSubagents: number | null
  autoDreamEnabled: boolean
  autoQuestion: AutoQuestionSettings
  autoModeOptInAccepted: boolean
  availableModels: ModelInfo[]
  activeProviderName: string | null
  locale: Locale
  // No `theme` here on purpose: uiStore owns it. A copy in this store went
  // stale the moment the OS flipped the appearance without going through
  // setTheme, and the Settings picker highlighted a theme that was no longer
  // on screen. Read `useUIStore(s => s.theme)` instead.
  chatSendBehavior: ChatSendBehavior
  outputStyle: string
  outputStyles: OutputStyleOption[]
  outputStyleScope: OutputStylesResponse['scope']
  outputStyleWorkDir: string | null
  outputStylesLoading: boolean
  outputStyleError: string | null
  /** Settings-level system prompt (append/replace), applied to new sessions. */
  customSystemPrompt: CustomSystemPromptSettings
  skipWebFetchPreflight: boolean
  desktopNotificationsEnabled: boolean
  desktopTerminal: DesktopTerminalSettings
  webSearch: WebSearchSettings
  updateProxy: UpdateProxySettings
  autoUpdateEnabled: boolean
  network: NetworkSettings
  /** null = never configured; the UI falls back to DEFAULT_CLEANUP_PERIOD_DAYS. */
  cleanupPeriodDays: number | null
  traceCapture: TraceCaptureSettings
  h5Access: H5AccessSettings
  h5AccessDiagnostics: H5AccessDiagnostics | null
  h5AccessError: string | null
  responseLanguage: string
  uiZoom: number
  isLoading: boolean
  error: string | null
  proxyManagedSettingsWarning: boolean

  appMode: AppModeConfig
  appModeRequiresRestart: boolean

  fetchAll: () => Promise<void>
  refreshModelState: () => Promise<void>
  fetchH5Access: () => Promise<void>
  setPermissionMode: (mode: PermissionMode) => Promise<void>
  setModel: (modelId: string) => Promise<void>
  setEffort: (level: EffortLevel) => Promise<void>
  setThinkingEnabled: (enabled: boolean) => Promise<void>
  setFastMode: (enabled: boolean) => Promise<void>
  setWorkflowKeywordTriggerEnabled: (enabled: boolean) => Promise<void>
  setNextPromptSuggestionsEnabled: (enabled: boolean) => Promise<void>
  setMaxOutputTokensEscalationMode: (mode: 'auto' | 'enabled' | 'disabled') => Promise<void>
  setLeanModeEnabled: (enabled: boolean) => Promise<void>
  setIncludeCyberRiskInstruction: (included: boolean) => Promise<void>
  setAgentTeamsEnabled: (enabled: boolean) => Promise<void>
  setAgentTeamsDefaultForNewSessions: (enabled: boolean) => Promise<void>
  setMaxConcurrentSubagents: (value: number | null) => Promise<void>
  setAutoDreamEnabled: (enabled: boolean) => Promise<void>
  setAutoQuestion: (settings: AutoQuestionSettings) => Promise<void>
  acceptAutoModeOptIn: () => Promise<void>
  setLocale: (locale: Locale) => void
  setTheme: (theme: ThemeMode) => Promise<void>
  setChatSendBehavior: (behavior: ChatSendBehavior) => Promise<void>
  fetchOutputStyles: (workDir?: string | null) => Promise<void>
  setOutputStyle: (outputStyle: string, workDir?: string | null) => Promise<void>
  setCustomSystemPrompt: (settings: CustomSystemPromptSettings) => Promise<void>
  setSkipWebFetchPreflight: (enabled: boolean) => Promise<void>
  setDesktopNotificationsEnabled: (enabled: boolean) => Promise<void>
  setDesktopTerminal: (settings: Partial<DesktopTerminalSettings>) => Promise<void>
  setWebSearch: (settings: WebSearchSettings) => Promise<void>
  setUpdateProxy: (settings: UpdateProxySettings) => Promise<void>
  setAutoUpdateEnabled: (enabled: boolean) => Promise<void>
  setNetwork: (settings: NetworkSettings) => Promise<void>
  setCleanupPeriodDays: (days: number) => Promise<void>
  setTraceCaptureEnabled: (enabled: boolean) => Promise<void>
  enableH5Access: () => Promise<string>
  disableH5Access: () => Promise<void>
  regenerateH5AccessToken: () => Promise<string>
  updateH5AccessSettings: (input: {
    allowedOrigins?: string[]
    publicBaseUrl?: string | null
    fixedPort?: number | null
    disconnectGraceSeconds?: number | null
  }) => Promise<void>
  setResponseLanguage: (language: string) => Promise<void>
  fetchAppMode: () => Promise<void>
  setAppMode: (mode: AppMode, portableDir?: string | null) => Promise<void>
  setUiZoom: (zoom: number) => void
}

type NetworkSettingsInput = Partial<Omit<NetworkSettings, 'proxy'>> & {
  proxy?: Partial<NetworkSettings['proxy']>
}

const DEFAULT_H5_ACCESS_SETTINGS: H5AccessSettings = {
  enabled: false,
  token: null,
  tokenPreview: null,
  allowedOrigins: [],
  publicBaseUrl: null,
  fixedPort: null,
  disconnectGraceSeconds: null,
}

const DEFAULT_DESKTOP_TERMINAL_SETTINGS: DesktopTerminalSettings = {
  startupShell: 'system',
  customShellPath: '',
  fontFamily: '',
  fontSize: DEFAULT_TERMINAL_FONT_SIZE,
}
let desktopTerminalSaveQueue: Promise<void> = Promise.resolve()
let desktopTerminalSaveVersion = 0
let lastPersistedDesktopTerminal = DEFAULT_DESKTOP_TERMINAL_SETTINGS

const DEFAULT_UPDATE_PROXY_SETTINGS: UpdateProxySettings = {
  mode: 'system',
  url: '',
}
let autoUpdateSaveQueue: Promise<void> = Promise.resolve()
let autoUpdateSaveVersion = 0
let autoUpdatePendingSaves = 0
let lastPersistedAutoUpdateEnabled = true

// Keep milliseconds within the signed 32-bit timer limit, matching the server.
export const NETWORK_TIMEOUT_MAX_SECONDS = Math.floor(2_147_483_647 / 1000)

const DEFAULT_NETWORK_SETTINGS: NetworkSettings = {
  aiRequestTimeoutMs: 1_800_000,
  proxy: {
    mode: 'system',
    url: '',
  },
}

const DEFAULT_OUTPUT_STYLE = 'default'
const DEFAULT_OUTPUT_STYLE_OPTIONS: OutputStyleOption[] = [
  {
    value: DEFAULT_OUTPUT_STYLE,
    label: 'Default',
    description: 'Claude completes coding tasks efficiently and provides concise responses',
    source: 'built-in',
  },
]

const DEFAULT_TRACE_CAPTURE_SETTINGS: TraceCaptureSettings = {
  enabled: true,
  storageDir: '',
}

const initialLocale = getInitialLocale()
applyDocumentLocale(initialLocale)
let fetchAllGeneration = 0
let leanModeSaveVersion = 0
let leanModePendingSaves = 0
let leanModeSaveQueue: Promise<void> = Promise.resolve()
let cyberRiskSaveVersion = 0
let cyberRiskPendingSaves = 0
let cyberRiskSaveQueue: Promise<void> = Promise.resolve()
let outputEscalationSaveVersion = 0
let outputEscalationPendingSaves = 0
let outputEscalationSaveQueue: Promise<void> = Promise.resolve()
let lastPersistedOutputEscalationMode: SettingsStore['maxOutputTokensEscalationMode'] = 'auto'
let fastModeSaveVersion = 0
let fastModePendingSaves = 0
let fastModeSaveQueue: Promise<void> = Promise.resolve()
let lastPersistedFastMode = false
let agentTeamsDefaultSaveVersion = 0
let agentTeamsDefaultPendingSaves = 0
let agentTeamsDefaultSaveQueue: Promise<void> = Promise.resolve()
let lastPersistedAgentTeamsDefault = false
let autoQuestionUpdateQueue: Promise<unknown> = Promise.resolve()

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  permissionMode: 'default',
  currentModel: null,
  effortLevel: 'low',
  thinkingEnabled: true,
  fastMode: false,
  workflowKeywordTriggerEnabled: true,
  nextPromptSuggestionsEnabled: false,
  maxOutputTokensEscalationMode: 'auto',
  leanModeEnabled: false,
  includeCyberRiskInstruction: true,
  agentTeamsEnabled: true,
  agentTeamsDefaultForNewSessions: false,
  maxConcurrentSubagents: null,
  autoDreamEnabled: false,
  autoQuestion: DEFAULT_AUTO_QUESTION_SETTINGS,
  autoModeOptInAccepted: false,
  availableModels: [],
  activeProviderName: null,
  locale: initialLocale,
  chatSendBehavior: 'enter',
  outputStyle: DEFAULT_OUTPUT_STYLE,
  outputStyles: DEFAULT_OUTPUT_STYLE_OPTIONS,
  outputStyleScope: 'userSettings',
  outputStyleWorkDir: null,
  outputStylesLoading: false,
  outputStyleError: null,
  customSystemPrompt: DEFAULT_CUSTOM_SYSTEM_PROMPT_SETTINGS,
  skipWebFetchPreflight: true,
  desktopNotificationsEnabled: false,
  desktopTerminal: DEFAULT_DESKTOP_TERMINAL_SETTINGS,
  webSearch: { mode: 'auto', tavilyApiKey: '', braveApiKey: '', deepseekApiKey: '' },
  updateProxy: DEFAULT_UPDATE_PROXY_SETTINGS,
  autoUpdateEnabled: true,
  network: DEFAULT_NETWORK_SETTINGS,
  cleanupPeriodDays: null,
  traceCapture: DEFAULT_TRACE_CAPTURE_SETTINGS,
  h5Access: DEFAULT_H5_ACCESS_SETTINGS,
  h5AccessDiagnostics: null,
  h5AccessError: null,
  responseLanguage: '',
  uiZoom: readStoredAppZoomLevel(),
  isLoading: false,
  error: null,
  proxyManagedSettingsWarning: false,

  appMode: {
    mode: 'default',
    portableDir: null,
    activeConfigDir: null,
    configDirSource: 'system',
  },
  appModeRequiresRestart: false,
  setUiZoom: (zoom: number) => {
    const level = normalizeAppZoomLevel(zoom)
    set({ uiZoom: level })
    void applyAppZoomLevel(level)
  },

  fetchAll: async () => {
    const generation = ++fetchAllGeneration
    const leanModeVersionAtStart = leanModeSaveVersion
    const leanModePendingAtStart = leanModePendingSaves > 0
    const cyberRiskVersionAtStart = cyberRiskSaveVersion
    const cyberRiskPendingAtStart = cyberRiskPendingSaves > 0
    const outputEscalationVersionAtStart = outputEscalationSaveVersion
    const outputEscalationPendingAtStart = outputEscalationPendingSaves > 0
    const autoUpdateVersionAtStart = autoUpdateSaveVersion
    const autoUpdateSavePendingAtStart = autoUpdatePendingSaves > 0
    const fastModeVersionAtStart = fastModeSaveVersion
    const fastModePendingAtStart = fastModePendingSaves > 0
    const agentTeamsDefaultVersionAtStart = agentTeamsDefaultSaveVersion
    const agentTeamsDefaultPendingAtStart = agentTeamsDefaultPendingSaves > 0
    set({ isLoading: true, error: null })
    try {
      const previousH5Access = get().h5Access
      const [
        { mode },
        modelsRes,
        { model },
        { level },
        userSettings,
        h5AccessResult,
        traceCapture,
      ] = await Promise.all([
        settingsApi.getPermissionMode(),
        modelsApi.list(),
        modelsApi.getCurrent(),
        modelsApi.getEffort(),
        settingsApi.getUser(),
        loadH5AccessSettings(previousH5Access),
        loadTraceCaptureSettings(),
      ])
      if (generation !== fetchAllGeneration) return
      const desktopTerminal = normalizeDesktopTerminalSettings(userSettings.desktopTerminal)
      lastPersistedDesktopTerminal = desktopTerminal
      // Read-time upgrade: existing settings keep automatic checks enabled
      // until the user explicitly saves the new preference.
      const hydrateAutoUpdate = !autoUpdateSavePendingAtStart && autoUpdatePendingSaves === 0 &&
        autoUpdateVersionAtStart === autoUpdateSaveVersion
      if (hydrateAutoUpdate) lastPersistedAutoUpdateEnabled = userSettings.autoUpdateEnabled !== false
      const hydrateOutputEscalation = !outputEscalationPendingAtStart && outputEscalationPendingSaves === 0 &&
        outputEscalationVersionAtStart === outputEscalationSaveVersion
      if (hydrateOutputEscalation) {
        lastPersistedOutputEscalationMode =
          userSettings.maxOutputTokensEscalationMode === 'enabled' || userSettings.maxOutputTokensEscalationMode === 'disabled'
            ? userSettings.maxOutputTokensEscalationMode
            : 'auto'
      }
      const hydrateFastMode = !fastModePendingAtStart && fastModePendingSaves === 0 &&
        fastModeVersionAtStart === fastModeSaveVersion
      if (hydrateFastMode) {
        lastPersistedFastMode = userSettings.fastMode === true
      }
      const hydrateAgentTeamsDefault = !agentTeamsDefaultPendingAtStart && agentTeamsDefaultPendingSaves === 0 &&
        agentTeamsDefaultVersionAtStart === agentTeamsDefaultSaveVersion
      if (hydrateAgentTeamsDefault) {
        lastPersistedAgentTeamsDefault = userSettings.agentTeamsDefaultForNewSessions === true
      }
      // Nothing to do for the theme here: uiStore already applied it at
      // startup, and re-applying would re-persist and re-report it on every
      // provider switch.
      set({
        permissionMode: mode,
        // 服务端响应异常可能缺 models 字段,兜底为空数组防止下游渲染崩溃
        availableModels: modelsRes.models ?? [],
        activeProviderName: modelsRes.provider?.name ?? null,
        currentModel: model,
        effortLevel: level,
        thinkingEnabled: userSettings.alwaysThinkingEnabled !== false,
        fastMode: hydrateFastMode ? lastPersistedFastMode : get().fastMode,
        workflowKeywordTriggerEnabled: userSettings.workflowKeywordTriggerEnabled !== false,
        // Opt-in: every suggestion is an extra model request.
        nextPromptSuggestionsEnabled: userSettings.nextPromptSuggestionsEnabled === true,
        maxOutputTokensEscalationMode: hydrateOutputEscalation
          ? lastPersistedOutputEscalationMode
          : get().maxOutputTokensEscalationMode,
        // Forward read migration: older settings leave the experiment disabled.
        leanModeEnabled: !leanModePendingAtStart && leanModePendingSaves === 0 && leanModeVersionAtStart === leanModeSaveVersion
          ? userSettings.leanModeEnabled === true : get().leanModeEnabled,
        // Forward read migration: older settings keep built-in cyber-risk instructions enabled.
        includeCyberRiskInstruction: !cyberRiskPendingAtStart && cyberRiskPendingSaves === 0 && cyberRiskVersionAtStart === cyberRiskSaveVersion
          ? userSettings.includeCyberRiskInstruction !== false : get().includeCyberRiskInstruction,
        agentTeamsEnabled: userSettings.agentTeamsEnabled !== false,
        agentTeamsDefaultForNewSessions: hydrateAgentTeamsDefault
          ? lastPersistedAgentTeamsDefault
          : get().agentTeamsDefaultForNewSessions,
        // 读取时升级：旧设置或非法值归一为不限，不改写用户 JSON。
        maxConcurrentSubagents: isMaxConcurrentSubagents(userSettings.maxConcurrentSubagents)
          ? userSettings.maxConcurrentSubagents
          : null,
        autoDreamEnabled: userSettings.autoDreamEnabled === true,
        autoQuestion: normalizeAutoQuestionSettings(userSettings.autoQuestion),
        autoModeOptInAccepted: userSettings.skipAutoPermissionPrompt === true,
        chatSendBehavior: normalizeChatSendBehavior(userSettings.chatSendBehavior),
        outputStyle: normalizeOutputStyle(userSettings.outputStyle),
        customSystemPrompt: normalizeCustomSystemPromptSettings(userSettings.customSystemPrompt),
        skipWebFetchPreflight: userSettings.skipWebFetchPreflight !== false,
        desktopNotificationsEnabled: userSettings.desktopNotificationsEnabled === true,
        desktopTerminal,
        webSearch: normalizeWebSearchSettings(userSettings.webSearch),
        updateProxy: normalizeUpdateProxySettings(userSettings.updateProxy),
        autoUpdateEnabled: hydrateAutoUpdate ? lastPersistedAutoUpdateEnabled : get().autoUpdateEnabled,
        network: normalizeNetworkSettings(userSettings.network),
        cleanupPeriodDays: normalizeCleanupPeriodDays(userSettings.cleanupPeriodDays),
        traceCapture,
        h5Access: h5AccessResult.settings,
        h5AccessDiagnostics: h5AccessResult.diagnostics,
        h5AccessError: h5AccessResult.error,
        responseLanguage: typeof userSettings.language === 'string' ? userSettings.language : '',
        proxyManagedSettingsWarning: hasProxyManagedOnlyUserSettings(userSettings),
        isLoading: false,
        error: null,
      })
    } catch (error) {
      if (generation !== fetchAllGeneration) return
      const message =
        error instanceof Error ? error.message : 'Failed to load desktop settings'
      set({ isLoading: false, error: message })
      throw error
    }
  },

  refreshModelState: async () => {
    try {
      if (typeof modelsApi.list !== 'function' || typeof modelsApi.getCurrent !== 'function') return
      const [modelsRes, { model }] = await Promise.all([
        modelsApi.list(),
        modelsApi.getCurrent(),
      ])
      set({
        availableModels: modelsRes?.models ?? [],
        activeProviderName: modelsRes?.provider?.name ?? null,
        currentModel: model ?? null,
      })
    } catch {
      // Keep previous model state when background refresh fails.
    }
  },

  fetchH5Access: async () => {
    const result = await loadH5AccessSettings(get().h5Access)
    set({
      h5Access: result.settings,
      h5AccessDiagnostics: result.diagnostics,
      h5AccessError: result.error,
    })
  },

  setPermissionMode: async (mode) => {
    const prev = get().permissionMode
    set({ permissionMode: mode })
    try {
      await settingsApi.setPermissionMode(mode)
    } catch {
      set({ permissionMode: prev })
    }
  },

  setModel: async (modelId) => {
    await modelsApi.setCurrent(modelId)
    const { model } = await modelsApi.getCurrent()
    set({ currentModel: model })
  },

  setEffort: async (level) => {
    const prev = get().effortLevel
    set({ effortLevel: level })
    try {
      await modelsApi.setEffort(level)
    } catch {
      set({ effortLevel: prev })
    }
  },

  setThinkingEnabled: async (enabled) => {
    const prev = get().thinkingEnabled
    set({ thinkingEnabled: enabled })
    try {
      await settingsApi.updateUser({ alwaysThinkingEnabled: enabled })
    } catch {
      set({ thinkingEnabled: prev })
    }
  },

  setFastMode: async (enabled) => {
    if (fastModePendingSaves === 0) {
      lastPersistedFastMode = get().fastMode
    }
    const saveVersion = ++fastModeSaveVersion
    fastModePendingSaves += 1
    set({ fastMode: enabled })
    const save = fastModeSaveQueue
      .catch(() => undefined)
      .then(async () => {
        try {
          await settingsApi.updateUser({ fastMode: enabled ? true : null })
          lastPersistedFastMode = enabled
        } catch (error) {
          if (saveVersion === fastModeSaveVersion) {
            set({ fastMode: lastPersistedFastMode })
          }
          throw error
        }
      })
    fastModeSaveQueue = save
    try {
      await save
    } finally {
      fastModePendingSaves -= 1
    }
  },

  setWorkflowKeywordTriggerEnabled: async (enabled) => {
    const prev = get().workflowKeywordTriggerEnabled
    set({ workflowKeywordTriggerEnabled: enabled })
    try {
      await settingsApi.updateUser({ workflowKeywordTriggerEnabled: enabled })
    } catch (error) {
      set({ workflowKeywordTriggerEnabled: prev })
      throw error
    }
  },

  setNextPromptSuggestionsEnabled: async (enabled) => {
    const prev = get().nextPromptSuggestionsEnabled
    set({ nextPromptSuggestionsEnabled: enabled })
    try {
      await settingsApi.updateUser({ nextPromptSuggestionsEnabled: enabled })
    } catch (error) {
      set({ nextPromptSuggestionsEnabled: prev })
      throw error
    }
  },

  setMaxOutputTokensEscalationMode: async (mode) => {
    const saveVersion = ++outputEscalationSaveVersion
    outputEscalationPendingSaves += 1
    set({ maxOutputTokensEscalationMode: mode })
    const save = outputEscalationSaveQueue
      .catch(() => undefined)
      .then(async () => {
        try {
          await settingsApi.updateUser({ maxOutputTokensEscalationMode: mode })
          lastPersistedOutputEscalationMode = mode
        } catch (error) {
          if (saveVersion === outputEscalationSaveVersion) {
            set({ maxOutputTokensEscalationMode: lastPersistedOutputEscalationMode })
          }
          throw error
        }
      })
    outputEscalationSaveQueue = save
    try {
      await save
    } finally {
      outputEscalationPendingSaves -= 1
    }
  },

  setLeanModeEnabled: async (enabled) => {
    leanModeSaveVersion += 1
    leanModePendingSaves += 1
    const save = leanModeSaveQueue.then(async () => {
      await settingsApi.updateUser({ leanModeEnabled: enabled })
      set({ leanModeEnabled: enabled })
    })
    leanModeSaveQueue = save.catch(() => {})
    try {
      await save
    } finally {
      leanModePendingSaves -= 1
    }
  },

  setIncludeCyberRiskInstruction: async (included) => {
    cyberRiskSaveVersion += 1
    cyberRiskPendingSaves += 1
    const save = cyberRiskSaveQueue.then(async () => {
      await settingsApi.updateUser({ includeCyberRiskInstruction: included })
      set({ includeCyberRiskInstruction: included })
    })
    cyberRiskSaveQueue = save.catch(() => {})
    try {
      await save
    } finally {
      cyberRiskPendingSaves -= 1
    }
  },

  setAgentTeamsEnabled: async (enabled) => {
    const prev = get().agentTeamsEnabled
    set({ agentTeamsEnabled: enabled })
    try {
      await settingsApi.updateUser({ agentTeamsEnabled: enabled })
    } catch (error) {
      set({ agentTeamsEnabled: prev })
      throw error
    }
  },

  setAgentTeamsDefaultForNewSessions: async (enabled) => {
    if (agentTeamsDefaultPendingSaves === 0) {
      lastPersistedAgentTeamsDefault = get().agentTeamsDefaultForNewSessions
    }
    const saveVersion = ++agentTeamsDefaultSaveVersion
    agentTeamsDefaultPendingSaves += 1
    set({ agentTeamsDefaultForNewSessions: enabled })
    const save = agentTeamsDefaultSaveQueue
      .catch(() => undefined)
      .then(async () => {
        try {
          await settingsApi.updateUser({ agentTeamsDefaultForNewSessions: enabled })
          lastPersistedAgentTeamsDefault = enabled
        } catch (error) {
          if (saveVersion === agentTeamsDefaultSaveVersion) {
            set({ agentTeamsDefaultForNewSessions: lastPersistedAgentTeamsDefault })
          }
          throw error
        }
      })
    agentTeamsDefaultSaveQueue = save
    try {
      await save
    } finally {
      agentTeamsDefaultPendingSaves -= 1
    }
  },

  setMaxConcurrentSubagents: async (value) => {
    if (!isMaxConcurrentSubagents(value)) {
      throw new Error('SubAgent concurrency limit must be a positive safe integer or null')
    }
    const previous = get().maxConcurrentSubagents
    set({ maxConcurrentSubagents: value })
    try {
      await settingsApi.updateUser({ maxConcurrentSubagents: value })
    } catch (error) {
      set({ maxConcurrentSubagents: previous })
      throw error
    }
  },

  setAutoDreamEnabled: async (enabled) => {
    const prev = get().autoDreamEnabled
    set({ autoDreamEnabled: enabled })
    try {
      await settingsApi.updateUser({ autoDreamEnabled: enabled })
    } catch (error) {
      set({ autoDreamEnabled: prev })
      throw error
    }
  },

  setAutoQuestion: async (settings) => {
    const previous = get().autoQuestion
    const next = normalizeAutoQuestionSettings(settings)
    set({ autoQuestion: next })
    const save = autoQuestionUpdateQueue.then(() => settingsApi.updateUser({ autoQuestion: next }))
    autoQuestionUpdateQueue = save.catch(() => {})
    try {
      await save
    } catch (error) {
      if (get().autoQuestion === next) set({ autoQuestion: previous })
      throw error
    }
  },

  acceptAutoModeOptIn: async () => {
    const previous = get().autoModeOptInAccepted
    set({ autoModeOptInAccepted: true })
    try {
      await settingsApi.updateUser({ skipAutoPermissionPrompt: true })
    } catch (error) {
      set({ autoModeOptInAccepted: previous })
      throw error
    }
  },

  setLocale: (locale) => {
    set({ locale })
    applyDocumentLocale(locale)
    try { localStorage.setItem(LOCALE_STORAGE_KEY, locale) } catch { /* noop */ }
    void getDesktopHost().app.setLocalePreference(locale).catch((error) => {
      console.error('[desktop] Failed to persist locale preference', error)
    })
  },

  // Kept as the Settings page's entry point; uiStore owns the state.
  setTheme: async (theme) => {
    useUIStore.getState().setTheme(theme)
  },

  setChatSendBehavior: async (behavior) => {
    const prev = get().chatSendBehavior
    const next = normalizeChatSendBehavior(behavior)
    set({ chatSendBehavior: next })
    try {
      await settingsApi.updateUser({ chatSendBehavior: next })
    } catch (error) {
      set({ chatSendBehavior: prev })
      throw error
    }
  },

  fetchOutputStyles: async (workDir) => {
    set({ outputStylesLoading: true, outputStyleError: null })
    try {
      const response = await settingsApi.getOutputStyles(workDir)
      set({
        outputStyle: normalizeOutputStyle(response.outputStyle),
        outputStyles: normalizeOutputStyleOptions(response.styles),
        outputStyleScope: response.scope,
        outputStyleWorkDir: response.workDir,
        outputStylesLoading: false,
        outputStyleError: null,
      })
    } catch (error) {
      set({
        outputStylesLoading: false,
        outputStyleError: getErrorMessage(error, 'Failed to load output styles.'),
      })
      throw error
    }
  },

  setOutputStyle: async (outputStyle, workDir) => {
    const prev = {
      outputStyle: get().outputStyle,
      outputStyleScope: get().outputStyleScope,
      outputStyleWorkDir: get().outputStyleWorkDir,
      outputStyleError: get().outputStyleError,
    }
    set({
      outputStyle,
      outputStyleError: null,
    })
    try {
      const result = await settingsApi.setOutputStyle(outputStyle, workDir)
      set({
        outputStyle: normalizeOutputStyle(result.outputStyle),
        outputStyleScope: result.scope,
        outputStyleWorkDir: result.workDir,
        outputStyleError: null,
      })
    } catch (error) {
      set({
        outputStyle: prev.outputStyle,
        outputStyleScope: prev.outputStyleScope,
        outputStyleWorkDir: prev.outputStyleWorkDir,
        outputStyleError: getErrorMessage(error, 'Failed to save output style.'),
      })
      throw error
    }
  },

  setCustomSystemPrompt: async (settings) => {
    const prev = get().customSystemPrompt
    set({ customSystemPrompt: settings })
    try {
      await settingsApi.updateUser({ customSystemPrompt: settings })
    } catch (error) {
      set({ customSystemPrompt: prev })
      throw error
    }
  },

  setSkipWebFetchPreflight: async (enabled) => {
    const prev = get().skipWebFetchPreflight
    set({ skipWebFetchPreflight: enabled })
    try {
      await settingsApi.updateUser({ skipWebFetchPreflight: enabled })
    } catch {
      set({ skipWebFetchPreflight: prev })
    }
  },

  setDesktopNotificationsEnabled: async (enabled) => {
    const prev = get().desktopNotificationsEnabled
    set({ desktopNotificationsEnabled: enabled })
    const save = desktopNotificationsSaveQueue
      .catch(() => undefined)
      .then(async () => {
        if (get().desktopNotificationsEnabled !== enabled) return
        await settingsApi.updateUser({ desktopNotificationsEnabled: enabled })
      })

    desktopNotificationsSaveQueue = save

    try {
      await save
    } catch {
      if (get().desktopNotificationsEnabled === enabled) {
        set({ desktopNotificationsEnabled: prev })
      }
    }
  },

  setDesktopTerminal: async (settings) => {
    const next = normalizeDesktopTerminalSettings({ ...get().desktopTerminal, ...settings })
    const saveVersion = ++desktopTerminalSaveVersion
    set({ desktopTerminal: next })
    const save = desktopTerminalSaveQueue
      .catch(() => undefined)
      .then(async () => {
        try {
          await settingsApi.updateUser({ desktopTerminal: next })
          lastPersistedDesktopTerminal = next
        } catch (error) {
          if (saveVersion === desktopTerminalSaveVersion) {
            set({ desktopTerminal: lastPersistedDesktopTerminal })
          }
          throw error
        }
      })

    desktopTerminalSaveQueue = save
    await save
  },

  setWebSearch: async (webSearch) => {
    const prev = get().webSearch
    const next = normalizeWebSearchSettings(webSearch)
    set({ webSearch: next })
    try {
      await settingsApi.updateUser({ webSearch: next })
    } catch {
      set({ webSearch: prev })
    }
  },

  setUpdateProxy: async (settings) => {
    const prev = get().updateProxy
    const next = normalizeUpdateProxySettings(settings)
    set({ updateProxy: next })
    try {
      await settingsApi.updateUser({ updateProxy: next })
    } catch (error) {
      set({ updateProxy: prev })
      throw error
    }
  },

  setAutoUpdateEnabled: async (enabled) => {
    const saveVersion = ++autoUpdateSaveVersion
    autoUpdatePendingSaves += 1
    set({ autoUpdateEnabled: enabled })
    const save = autoUpdateSaveQueue
      .catch(() => undefined)
      .then(async () => {
        try {
          await settingsApi.updateUser({ autoUpdateEnabled: enabled })
          lastPersistedAutoUpdateEnabled = enabled
        } catch (error) {
          if (saveVersion === autoUpdateSaveVersion) {
            set({ autoUpdateEnabled: lastPersistedAutoUpdateEnabled })
          }
          throw error
        }
      })
    autoUpdateSaveQueue = save
    try {
      await save
    } finally {
      autoUpdatePendingSaves -= 1
    }
  },

  setNetwork: async (settings) => {
    const prev = get().network
    const next = normalizeNetworkSettings(settings)
    set({ network: next })
    try {
      await settingsApi.updateUser({ network: next })
    } catch (error) {
      set({ network: prev })
      throw error
    }
  },

  setCleanupPeriodDays: async (days) => {
    const next = normalizeCleanupPeriodDays(days)
    if (next === null) {
      throw new Error(`Invalid cleanup period: ${days}`)
    }
    const prev = get().cleanupPeriodDays
    set({ cleanupPeriodDays: next })
    try {
      await settingsApi.updateUser({ cleanupPeriodDays: next })
    } catch (error) {
      set({ cleanupPeriodDays: prev })
      throw error
    }
  },

  setTraceCaptureEnabled: async (enabled) => {
    const prev = get().traceCapture
    set({ traceCapture: { ...prev, enabled } })
    try {
      const next = await tracesApi.updateSettings({ enabled })
      set({ traceCapture: normalizeTraceCaptureSettings(next) })
    } catch (error) {
      set({ traceCapture: prev })
      throw error
    }
  },

  enableH5Access: async () => {
    set({ h5AccessError: null })
    try {
      const { settings, token } = await h5AccessApi.enable()
      set({
        h5Access: normalizeH5AccessSettings(settings),
        h5AccessError: null,
      })
      await refreshH5DiagnosticsSilent(set)
      return token
    } catch (error) {
      set({ h5AccessError: getErrorMessage(error, 'Failed to enable H5 access.') })
      throw error
    }
  },

  disableH5Access: async () => {
    set({ h5AccessError: null })
    try {
      const { settings } = await h5AccessApi.disable()
      set({
        h5Access: normalizeH5AccessSettings(settings),
        h5AccessError: null,
      })
      await refreshH5DiagnosticsSilent(set)
    } catch (error) {
      set({ h5AccessError: getErrorMessage(error, 'Failed to disable H5 access.') })
      throw error
    }
  },

  regenerateH5AccessToken: async () => {
    set({ h5AccessError: null })
    try {
      const { settings, token } = await h5AccessApi.regenerate()
      set({
        h5Access: normalizeH5AccessSettings(settings),
        h5AccessError: null,
      })
      await refreshH5DiagnosticsSilent(set)
      return token
    } catch (error) {
      set({ h5AccessError: getErrorMessage(error, 'Failed to regenerate the H5 token.') })
      throw error
    }
  },

  updateH5AccessSettings: async (input) => {
    set({ h5AccessError: null })
    try {
      const { settings } = await h5AccessApi.update(input)
      set({
        h5Access: normalizeH5AccessSettings(settings),
        h5AccessError: null,
      })
      await refreshH5DiagnosticsSilent(set)
    } catch (error) {
      set({ h5AccessError: getErrorMessage(error, 'Failed to update H5 access settings.') })
      throw error
    }
  },

  setResponseLanguage: async (language) => {
    const prev = get().responseLanguage
    set({ responseLanguage: language })
    try {
      await settingsApi.updateUser({ language })
    } catch {
      set({ responseLanguage: prev })
    }
  },

  fetchAppMode: async () => {
    const host = getDesktopHost()
    if (!host.isDesktop) return
    try {
      const result: AppModeConfig = await host.appMode.get()
      set({ appMode: result })
    } catch { /* silently ignore - not in Tauri or command unavailable */ }
  },

  setAppMode: async (mode, portableDir) => {
    const host = getDesktopHost()
    if (!host.isDesktop) return
    const prev = get().appMode
    const selectedCustomDir = mode === 'portable' ? portableDir?.trim() || null : null
    if (mode === 'portable' && !selectedCustomDir) {
      throw new Error('Choose an absolute custom data directory')
    }
    const newMode: AppModeConfig = {
      ...prev,
      mode,
      portableDir: selectedCustomDir,
    }
    set({ appMode: newMode, appModeRequiresRestart: true })
    try {
      await host.appMode.set({
        mode,
        portableDir: newMode.portableDir || null,
      })
    } catch (error) {
      set({ appMode: prev, appModeRequiresRestart: false })
      throw error
    }
  },
}))

const PROXY_TEMPLATE_PASSTHROUGH_KEYS = new Set([
  '$schema',
  'attribution',
  'cleanupPeriodDays',
  'env',
  'hooks',
  'includeCoAuthoredBy',
  'outputStyle',
  'permissions',
  'statusLine',
])

function isSyntheticReadDefault(key: string, value: unknown): boolean {
  return (
    (key === 'leanModeEnabled' && value === false) ||
    (key === 'autoUpdateEnabled' && value === true) ||
    (key === 'agentTeamsEnabled' && value === true) ||
    (key === 'maxConcurrentSubagents' && value === null)
  )
}

export function hasProxyManagedOnlyUserSettings(settings: UserSettings): boolean {
  const env = settings.env
  if (typeof env !== 'object' || env === null || Array.isArray(env)) return false

  const values = env as Record<string, unknown>
  const isProxyManaged =
    values.ANTHROPIC_API_KEY === 'PROXY_MANAGED'
    || values.ANTHROPIC_AUTH_TOKEN === 'PROXY_MANAGED'
  if (!isProxyManaged) return false

  const fallbackKeySet = new Set<string>(
    Array.isArray(settings.ccHahaFallbackKeys)
      ? (settings.ccHahaFallbackKeys as unknown[]).filter(
          (key): key is string => typeof key === 'string',
        )
      : [],
  )

  return Object.entries(settings).every(
    ([key, value]) =>
      value === undefined ||
      key === 'ccHahaFallbackKeys' ||
      fallbackKeySet.has(key) ||
      PROXY_TEMPLATE_PASSTHROUGH_KEYS.has(key) ||
      isSyntheticReadDefault(key, value),
  )
}

subscribeLocaleChanges((locale) => {
  useSettingsStore.setState({ locale })
  applyDocumentLocale(locale)
})

function normalizeWebSearchSettings(settings: WebSearchSettings | undefined): WebSearchSettings {
  // Forward read migration: older settings keep their mode and keys; the new key defaults empty.
  return {
    ...settings,
    mode: settings?.mode ?? 'auto',
    tavilyApiKey: settings?.tavilyApiKey ?? '',
    braveApiKey: settings?.braveApiKey ?? '',
    deepseekApiKey: settings?.deepseekApiKey ?? '',
  }
}

function normalizeChatSendBehavior(value: unknown): ChatSendBehavior {
  return value === 'modifierEnter' ? 'modifierEnter' : 'enter'
}

function normalizeOutputStyle(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0
    ? value
    : DEFAULT_OUTPUT_STYLE
}

function normalizeOutputStyleOptions(styles: OutputStyleOption[] | undefined): OutputStyleOption[] {
  if (!Array.isArray(styles) || styles.length === 0) return DEFAULT_OUTPUT_STYLE_OPTIONS
  const normalized = styles
    .filter((style): style is OutputStyleOption =>
      typeof style?.value === 'string' &&
      style.value.trim().length > 0 &&
      typeof style.label === 'string' &&
      typeof style.description === 'string',
    )
    .map(style => ({
      ...style,
      value: style.value.trim(),
      label: style.label.trim() || style.value.trim(),
      description: style.description.trim(),
    }))
  return normalized.length > 0 ? normalized : DEFAULT_OUTPUT_STYLE_OPTIONS
}

function isUpdateProxyMode(value: unknown): value is UpdateProxyMode {
  return value === 'system' || value === 'manual'
}

function normalizeUpdateProxySettings(
  settings: Partial<UpdateProxySettings> | undefined,
): UpdateProxySettings {
  const mode = isUpdateProxyMode(settings?.mode)
    ? settings.mode
    : DEFAULT_UPDATE_PROXY_SETTINGS.mode
  return {
    mode,
    url: typeof settings?.url === 'string' ? settings.url.trim() : '',
  }
}

function normalizeNetworkSettings(
  settings: NetworkSettingsInput | undefined,
): NetworkSettings {
  const timeout = typeof settings?.aiRequestTimeoutMs === 'number' && Number.isFinite(settings.aiRequestTimeoutMs)
    ? Math.min(Math.max(Math.round(settings.aiRequestTimeoutMs), 30_000), NETWORK_TIMEOUT_MAX_SECONDS * 1000)
    : DEFAULT_NETWORK_SETTINGS.aiRequestTimeoutMs
  const proxyMode = settings?.proxy?.mode === 'manual'
    ? 'manual'
    : settings?.proxy?.mode === 'direct'
      ? 'direct'
      : 'system'

  return {
    aiRequestTimeoutMs: timeout,
    proxy: {
      mode: proxyMode,
      url: proxyMode === 'manual' && typeof settings?.proxy?.url === 'string'
        ? settings.proxy.url.trim()
        : '',
    },
  }
}

/**
 * Returns the stored retention in days, or null when the user never set one
 * (the UI then shows DEFAULT_CLEANUP_PERIOD_DAYS). 0 is a real value: it means
 * "stop persisting transcripts", not "unset".
 */
function normalizeCleanupPeriodDays(value: unknown): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > MAX_CLEANUP_PERIOD_DAYS
  ) {
    return null
  }
  return value
}

function normalizeTraceCaptureSettings(
  settings: TraceCaptureSettings | undefined,
): TraceCaptureSettings {
  return {
    enabled: settings?.enabled !== false,
    storageDir: typeof settings?.storageDir === 'string' ? settings.storageDir : '',
  }
}

function normalizeDesktopTerminalSettings(
  settings: Partial<DesktopTerminalSettings> | undefined,
): DesktopTerminalSettings {
  const startupShell = isDesktopTerminalStartupShell(settings?.startupShell)
    ? settings.startupShell
    : DEFAULT_DESKTOP_TERMINAL_SETTINGS.startupShell

  return {
    startupShell,
    customShellPath: typeof settings?.customShellPath === 'string'
      ? settings.customShellPath
      : DEFAULT_DESKTOP_TERMINAL_SETTINGS.customShellPath,
    // Forward read migration for shell-only settings. Do not rewrite the
    // user-owned JSON until a preference is explicitly saved.
    fontFamily: typeof settings?.fontFamily === 'string' ? settings.fontFamily.trim() : '',
    fontSize: normalizeTerminalFontSize(settings?.fontSize),
  }
}

function normalizeH5AccessSettings(settings: H5AccessSettings | undefined): H5AccessSettings {
  return {
    enabled: settings?.enabled === true,
    token: typeof settings?.token === 'string' && settings.token ? settings.token : null,
    tokenPreview: settings?.tokenPreview ?? null,
    allowedOrigins: Array.isArray(settings?.allowedOrigins) ? settings.allowedOrigins : [],
    publicBaseUrl: settings?.publicBaseUrl ?? null,
    fixedPort: typeof settings?.fixedPort === 'number' ? settings.fixedPort : null,
    disconnectGraceSeconds: typeof settings?.disconnectGraceSeconds === 'number' ? settings.disconnectGraceSeconds : null,
  }
}

async function loadTraceCaptureSettings(): Promise<TraceCaptureSettings> {
  try {
    return normalizeTraceCaptureSettings(await tracesApi.getSettings())
  } catch {
    return DEFAULT_TRACE_CAPTURE_SETTINGS
  }
}

async function refreshH5DiagnosticsSilent(
  set: (partial: Partial<SettingsStore>) => void,
): Promise<void> {
  // Best-effort diagnostics refresh. Failure here must not surface as an
  // error on the main H5 action (enable/disable/regenerate/update), because
  // the main action has already succeeded by the time we reach this point.
  try {
    const response = await h5AccessApi.get()
    const diagnostics = response?.diagnostics ?? null
    set({ h5AccessDiagnostics: diagnostics })
  } catch {
    // silent: keep previous diagnostics value
  }
}

async function loadH5AccessSettings(previousH5Access: H5AccessSettings): Promise<{
  settings: H5AccessSettings
  diagnostics: H5AccessDiagnostics | null
  error: string | null
}> {
  try {
    const { settings, diagnostics } = await h5AccessApi.get()
    return {
      settings: normalizeH5AccessSettings(settings),
      diagnostics: diagnostics ?? null,
      error: null,
    }
  } catch (error) {
    if (isLegacyH5EndpointError(error)) {
      return {
        settings: DEFAULT_H5_ACCESS_SETTINGS,
        diagnostics: null,
        error: null,
      }
    }

    return {
      settings: previousH5Access,
      diagnostics: null,
      error: getErrorMessage(error, 'Failed to load H5 access settings.'),
    }
  }
}

function isLegacyH5EndpointError(error: unknown) {
  const status = error instanceof ApiError
    ? error.status
    : typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
      ? error.status
      : null
  return status === 404 || status === 405
}

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback
}

function isDesktopTerminalStartupShell(value: unknown): value is DesktopTerminalStartupShell {
  return value === 'system'
    || value === 'pwsh'
    || value === 'powershell'
    || value === 'cmd'
    || value === 'custom'
}
