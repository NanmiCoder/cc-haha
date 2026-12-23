import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'

import { DesktopSettings as Settings } from '../pages/Settings'
import { useSettingsStore } from '../stores/settingsStore'
import { useCompletionSoundStore } from '../stores/completionSoundStore'
import { COMPLETION_SOUND_STORAGE_KEY } from '../lib/completionSound'
import { useUIStore } from '../stores/uiStore'
import { useUpdateStore } from '../stores/updateStore'
import type { ProviderModelsResult, SavedProvider } from '../types/provider'
import type { ProviderPreset } from '../types/providerPreset'
import type { AppMode, ChatSendBehavior, PermissionMode, ThemeMode, UpdateProxySettings } from '../types/settings'
import { browserHost } from '../lib/desktopHost/browserHost'
import { settingsApi } from '../api/settings'

// Hoisted like the other mocks: a store that imports the providers API at load
// time runs the module factory below before plain top-level consts exist.
const { MOCK_DELETE_PROVIDER, MOCK_GET_SETTINGS, MOCK_UPDATE_SETTINGS, MOCK_MAGPIE } = vi.hoisted(() => ({
  MOCK_DELETE_PROVIDER: vi.fn(),
  MOCK_GET_SETTINGS: vi.fn(),
  MOCK_UPDATE_SETTINGS: vi.fn(),
  MOCK_MAGPIE: vi.fn().mockResolvedValue({
    status: { installed: false, running: false, baseUrl: 'http://127.0.0.1:3425' },
    models: null,
  }),
}))
const desktopNotificationsMock = vi.hoisted(() => ({
  getDesktopNotificationPermission: vi.fn(),
  getDesktopNotificationPlatform: vi.fn(),
  notifyDesktop: vi.fn(),
  requestDesktopNotificationPermission: vi.fn(),
  openDesktopNotificationSettings: vi.fn(),
}))
const completionSoundMock = vi.hoisted(() => ({
  previewCompletionSound: vi.fn(),
}))
const clipboardMock = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn(),
}))
const tauriCoreMock = vi.hoisted(() => ({
  invoke: vi.fn(),
}))
const tauriDialogMock = vi.hoisted(() => ({
  open: vi.fn(),
}))
const tauriProcessMock = vi.hoisted(() => ({
  relaunch: vi.fn(),
}))
const providerStoreState = {
  providers: [] as SavedProvider[],
  providerOrder: [] as string[],
  activeId: null as string | null,
  hasLoadedProviders: true,
  presets: [] as ProviderPreset[],
  isLoading: false,
  fetchProviders: vi.fn().mockResolvedValue(undefined),
  deleteProvider: MOCK_DELETE_PROVIDER,
  activateProvider: vi.fn(),
  activateOfficial: vi.fn(),
  testProvider: vi.fn(),
  createProvider: vi.fn(),
  updateProvider: vi.fn(),
  testConfig: vi.fn(),
  scanCcSwitch: vi.fn(),
  importCcSwitch: vi.fn(),
  fetchModels: vi.fn(),
}

const ZHIPU_REGIONAL_PRESET: ProviderPreset = {
  id: 'zhipuglm',
  name: 'Zhipu GLM',
  baseUrl: 'https://open.bigmodel.cn/api/anthropic',
  regionalEndpoints: [
    { region: 'cn_zh', baseUrl: 'https://open.bigmodel.cn/api/anthropic' },
    { region: 'global_en', baseUrl: 'https://api.z.ai/api/anthropic' },
  ],
  apiFormat: 'anthropic',
  defaultModels: {
    main: 'glm-5.2[1m]',
    haiku: 'glm-4.7',
    sonnet: 'glm-5.2[1m]',
    opus: 'glm-5.2[1m]',
  },
  needsApiKey: true,
  websiteUrl: 'https://open.bigmodel.cn',
  apiKeyUrl: 'https://www.bigmodel.cn/api-keys',
  promoText: 'Mainland China promotion',
}

vi.mock('../api/agents', () => ({
  agentsApi: {
    list: vi.fn().mockResolvedValue({ activeAgents: [], allAgents: [] }),
  },
}))

vi.mock('../stores/providerStore', () => ({
  useProviderStore: Object.assign(() => providerStoreState, { getState: () => providerStoreState }),
}))

vi.mock('../api/providers', () => ({
  providersApi: {
    getSettings: MOCK_GET_SETTINGS,
    updateSettings: MOCK_UPDATE_SETTINGS,
    magpie: MOCK_MAGPIE,
  },
}))

vi.mock('../lib/desktopNotifications', () => desktopNotificationsMock)
vi.mock('../lib/completionSound', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/completionSound')>()
  return {
    ...actual,
    previewCompletionSound: completionSoundMock.previewCompletionSound,
  }
})
vi.mock('@/lib/clipboard', () => clipboardMock)
vi.mock('@tauri-apps/api/core', () => tauriCoreMock)
vi.mock('@tauri-apps/plugin-dialog', () => tauriDialogMock)
vi.mock('@tauri-apps/plugin-process', () => tauriProcessMock)
vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue('data:image/png;base64,h5qr'),
  },
}))

vi.mock('../components/settings/ClaudeOfficialLogin', () => ({
  ClaudeOfficialLogin: () => <div data-testid="claude-official-login" />,
}))

vi.mock('../components/settings/OfficialProviderPlanUsage', () => ({
  OfficialUsageToolbar: () => <div data-testid="official-usage-toolbar" />,
  OfficialProviderPlanUsage: ({ providerId }: { providerId: string }) => (
    <div data-testid={`official-plan-usage-${providerId}`} />
  ),
}))

vi.mock('../components/settings/ChatGPTOfficialLogin', () => ({
  ChatGPTOfficialLogin: () => <div data-testid="chatgpt-official-login" />,
}))

vi.mock('../components/settings/GrokOfficialLogin', () => ({
  GrokOfficialLogin: () => <div data-testid="grok-official-login" />,
}))

vi.mock('../components/settings/OfficialProviderModelSettings', () => ({
  OfficialProviderModelSettings: () => <div data-testid="official-provider-model-settings" />,
}))

vi.mock('../pages/AdapterSettings', () => ({
  AdapterSettings: () => <div>Adapter Settings Mock</div>,
}))

vi.mock('../pages/ActivitySettings', () => ({
  ActivitySettings: () => <div>Activity Settings Mock</div>,
}))


vi.mock('../stores/agentStore', () => ({
  useAgentStore: () => ({
    activeAgents: [],
    allAgents: [],
    isLoading: false,
    error: null,
    selectedAgent: null,
    fetchAgents: vi.fn(),
    selectAgent: vi.fn(),
  }),
}))

vi.mock('../stores/skillStore', () => ({
  useSkillStore: () => ({
    skills: [],
    selectedSkill: null,
    isLoading: false,
    isDetailLoading: false,
    error: null,
    fetchSkills: vi.fn(),
    fetchSkillDetail: vi.fn(),
    clearSelection: vi.fn(),
  }),
}))

vi.mock('../components/chat/CodeViewer', () => ({
  CodeViewer: ({ code }: { code: string }) => <pre data-testid="code-viewer">{code}</pre>,
}))

function installElectronDesktopHost() {
  window.desktopHost = {
    ...browserHost,
    kind: 'electron',
    isDesktop: true,
    capabilities: {
      ...browserHost.capabilities,
      appMode: true,
      dialogs: true,
      notifications: true,
      shell: true,
      updates: true,
      zoom: true,
    },
    app: {
      ...browserHost.app,
      getVersion: vi.fn().mockResolvedValue('0.3.2'),
    },
    dialogs: {
      ...browserHost.dialogs,
      open: vi.fn((options) => tauriDialogMock.open(options)),
    },
    shell: {
      ...browserHost.shell,
      open: vi.fn().mockResolvedValue(undefined),
    },
    appMode: {
      ...browserHost.appMode,
      prepareRestart: vi.fn(() => tauriCoreMock.invoke('prepare_for_app_mode_restart')),
      restart: vi.fn(() => tauriProcessMock.relaunch()),
    },
  }
}

describe('Settings > General tab', () => {
  beforeEach(() => {
    vi.useRealTimers()
    MOCK_DELETE_PROVIDER.mockReset()
    desktopNotificationsMock.getDesktopNotificationPermission.mockReset()
    desktopNotificationsMock.getDesktopNotificationPlatform.mockReset()
    desktopNotificationsMock.notifyDesktop.mockReset()
    desktopNotificationsMock.requestDesktopNotificationPermission.mockReset()
    desktopNotificationsMock.openDesktopNotificationSettings.mockReset()
    desktopNotificationsMock.getDesktopNotificationPermission.mockResolvedValue('default')
    desktopNotificationsMock.getDesktopNotificationPlatform.mockReturnValue('darwin')
    desktopNotificationsMock.notifyDesktop.mockResolvedValue(true)
    desktopNotificationsMock.requestDesktopNotificationPermission.mockResolvedValue('granted')
    desktopNotificationsMock.openDesktopNotificationSettings.mockResolvedValue(true)
    completionSoundMock.previewCompletionSound.mockReset()
    completionSoundMock.previewCompletionSound.mockResolvedValue(true)
    localStorage.removeItem(COMPLETION_SOUND_STORAGE_KEY)
    useCompletionSoundStore.setState({ enabled: false })
    clipboardMock.copyTextToClipboard.mockReset()
    clipboardMock.copyTextToClipboard.mockResolvedValue(true)
    tauriCoreMock.invoke.mockReset()
    tauriCoreMock.invoke.mockResolvedValue(undefined)
    tauriDialogMock.open.mockReset()
    tauriDialogMock.open.mockResolvedValue('/Users/test/cc-haha-data')
    tauriProcessMock.relaunch.mockReset()
    tauriProcessMock.relaunch.mockResolvedValue(undefined)
    delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__
    delete (window as unknown as { __TAURI__?: object }).__TAURI__
    installElectronDesktopHost()
    MOCK_GET_SETTINGS.mockResolvedValue({})
    MOCK_UPDATE_SETTINGS.mockResolvedValue({})
    providerStoreState.providers = []
    providerStoreState.providerOrder = []
    providerStoreState.activeId = null
    providerStoreState.hasLoadedProviders = true
    providerStoreState.presets = []
    providerStoreState.isLoading = false
    providerStoreState.fetchProviders = vi.fn().mockResolvedValue(undefined)
    providerStoreState.activateProvider = vi.fn()
    providerStoreState.activateOfficial = vi.fn()
    providerStoreState.testProvider = vi.fn()
    providerStoreState.createProvider = vi.fn()
    providerStoreState.updateProvider = vi.fn()
    providerStoreState.testConfig = vi.fn()
    providerStoreState.scanCcSwitch = vi.fn()
    providerStoreState.importCcSwitch = vi.fn()
    providerStoreState.fetchModels = vi.fn()

    useSettingsStore.setState({
      locale: 'en',
      permissionMode: 'default',
      currentModel: {
        id: 'claude-opus-4-8',
        name: 'Opus 4.8',
        description: 'Highest capability for long-running tasks',
        context: '1m',
        defaultReasoningEffort: 'high',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      effortLevel: 'max',
      autoModeOptInAccepted: false,
      thinkingEnabled: true,
      workflowKeywordTriggerEnabled: true,
      agentTeamsEnabled: true,
      agentTeamsDefaultForNewSessions: false,
      maxOutputTokensEscalationMode: 'auto',
      autoDreamEnabled: false,
      skipWebFetchPreflight: true,
      desktopNotificationsEnabled: true,
      traceCapture: { enabled: true, storageDir: '/Users/test/.claude/cc-haha/traces' },
      chatSendBehavior: 'enter',
      promptHistoryNavigationEnabled: true,
      setPromptHistoryNavigationEnabled: vi.fn(async (enabled: boolean) => {
        useSettingsStore.setState({ promptHistoryNavigationEnabled: enabled })
      }),
      responseLanguage: '',
      proxyManagedSettingsWarning: false,
      uiZoom: 1,
      webSearch: { mode: 'auto', tavilyApiKey: '', braveApiKey: '' },
      network: {
        aiRequestTimeoutMs: 120_000,
        proxy: { mode: 'direct', url: '' },
      },
      cleanupPeriodDays: null,
      h5Access: {
        enabled: false,
        token: null,
        tokenPreview: null,
        allowedOrigins: [],
        publicBaseUrl: null,
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
      h5AccessDiagnostics: null,
      h5AccessError: null,
      outputStyle: 'default',
      outputStyles: [
        {
          value: 'default',
          label: 'Default',
          description: 'Default response style',
          source: 'built-in',
        },
      ],
      outputStyleScope: 'userSettings',
      outputStyleWorkDir: null,
      outputStylesLoading: false,
      outputStyleError: null,
      fetchOutputStyles: vi.fn().mockResolvedValue(undefined),
      setOutputStyle: vi.fn().mockImplementation(async (outputStyle: string) => {
        useSettingsStore.setState({ outputStyle })
      }),
      setThinkingEnabled: vi.fn().mockImplementation(async (enabled: boolean) => {
        useSettingsStore.setState({ thinkingEnabled: enabled })
      }),
      setEffort: vi.fn().mockImplementation(async (effortLevel) => {
        useSettingsStore.setState({ effortLevel })
      }),
      setAutoDreamEnabled: vi.fn().mockImplementation(async (enabled: boolean) => {
        useSettingsStore.setState({ autoDreamEnabled: enabled })
      }),
      setTheme: vi.fn().mockImplementation(async (theme: ThemeMode) => {
        useUIStore.setState({ theme })
      }),
      setPermissionMode: vi.fn().mockImplementation(async (permissionMode: PermissionMode) => {
        useSettingsStore.setState({ permissionMode })
      }),
      acceptAutoModeOptIn: vi.fn().mockImplementation(async () => {
        useSettingsStore.setState({ autoModeOptInAccepted: true } as never)
      }),
      setSkipWebFetchPreflight: vi.fn().mockImplementation(async (enabled: boolean) => {
        useSettingsStore.setState({ skipWebFetchPreflight: enabled })
      }),
      setDesktopNotificationsEnabled: vi.fn().mockImplementation(async (enabled: boolean) => {
        useSettingsStore.setState({ desktopNotificationsEnabled: enabled })
      }),
      setTraceCaptureEnabled: vi.fn().mockImplementation(async (enabled: boolean) => {
        const current = useSettingsStore.getState().traceCapture
        useSettingsStore.setState({ traceCapture: { ...current, enabled } })
      }),
      setChatSendBehavior: vi.fn().mockImplementation(async (chatSendBehavior: ChatSendBehavior) => {
        useSettingsStore.setState({ chatSendBehavior })
      }),
      setResponseLanguage: vi.fn().mockImplementation(async (language: string) => {
        useSettingsStore.setState({ responseLanguage: language })
      }),
      setUiZoom: vi.fn().mockImplementation((uiZoom: number) => {
        useSettingsStore.setState({ uiZoom })
      }),
      setWebSearch: vi.fn().mockImplementation(async (webSearch) => {
        useSettingsStore.setState({ webSearch })
      }),
      setNetwork: vi.fn().mockImplementation(async (network) => {
        useSettingsStore.setState({ network })
      }),
      setCleanupPeriodDays: vi.fn().mockImplementation(async (days: number) => {
        useSettingsStore.setState({ cleanupPeriodDays: days })
      }),
      appMode: {
        mode: 'default',
        portableDir: null,
        activeConfigDir: '/Users/test/.claude',
        configDirSource: 'system',
      },
      appModeRequiresRestart: false,
      fetchAppMode: vi.fn().mockResolvedValue(undefined),
      setAppMode: vi.fn().mockImplementation(async (mode: AppMode, portableDir?: string | null) => {
        useSettingsStore.setState({
          appMode: {
            mode,
            portableDir: mode === 'portable' ? portableDir ?? null : null,
            activeConfigDir: mode === 'portable' ? portableDir ?? null : '/Users/test/.claude',
            configDirSource: mode === 'portable' ? 'portable' : 'system',
          },
          appModeRequiresRestart: true,
        })
      }),
      enableH5Access: vi.fn().mockImplementation(async () => {
        const current = useSettingsStore.getState().h5Access
        useSettingsStore.setState({
          h5Access: {
            ...current,
            enabled: true,
            token: 'h5_default_generated_token',
            tokenPreview: 'h5_default_generated_token'.slice(0, 8),
          },
        })
        return 'h5_default_generated_token'
      }),
      disableH5Access: vi.fn().mockImplementation(async () => {
        // Mirrors the server: disabling keeps the stored token so a later
        // re-enable restores access for already-paired phones.
        const current = useSettingsStore.getState().h5Access
        useSettingsStore.setState({
          h5Access: {
            ...current,
            enabled: false,
          },
        })
      }),
      regenerateH5AccessToken: vi.fn().mockImplementation(async () => {
        const current = useSettingsStore.getState().h5Access
        useSettingsStore.setState({
          h5Access: {
            ...current,
            enabled: true,
            token: 'h5_default_regenerated_token',
            tokenPreview: 'h5_default_regenerated_token'.slice(0, 8),
          },
        })
        return 'h5_default_regenerated_token'
      }),
      updateH5AccessSettings: vi.fn(),
    })

    useUIStore.setState({
      activeSettingsTab: 'providers',
      pendingSettingsTab: null,
      toasts: [],
      // Fresh installs follow the system, which narrows the theme picker to
      // its light half. Tests that exercise the full picker opt out here and
      // the follow-the-system cases turn it back on.
      followSystemTheme: false,
      lightTheme: 'white',
      sidebarPosition: 'left',
    })
    useUpdateStore.setState({
      status: 'idle',
      availableVersion: null,
      releaseNotes: null,
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      checkedAt: null,
      shouldPrompt: false,
      initialize: vi.fn().mockResolvedValue(undefined),
      checkForUpdates: vi.fn().mockResolvedValue(null),
      installUpdate: vi.fn().mockResolvedValue(undefined),
      dismissPrompt: vi.fn(),
    })
  })

  it('shows WebFetch preflight toggle enabled by default', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const toggle = screen.getByLabelText('Skip WebFetch domain preflight')
    expect(toggle).toBeChecked()
  })

  it('keeps the selected settings tab when returning to Settings', () => {
    const { unmount } = render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    expect(screen.getByLabelText('Skip WebFetch domain preflight')).toBeInTheDocument()

    unmount()
    render(<Settings />)

    expect(screen.getByLabelText('Skip WebFetch domain preflight')).toBeInTheDocument()
  })

  it('offers only Light and Dark palettes in order', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    const lightBtn = screen.getByRole('button', { name: 'Light' })
    const darkBtn = screen.getByRole('button', { name: 'Dark' })
    expect((lightBtn.compareDocumentPosition(darkBtn) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true)

    for (const retired of ['Paper', 'Warm Classic', 'Celadon', 'Ink Blue', 'Neutral Dark']) {
      expect(screen.queryByRole('button', { name: retired })).not.toBeInTheDocument()
    }

    fireEvent.click(lightBtn)
    expect(useSettingsStore.getState().setTheme).toHaveBeenCalledWith('white')

    fireEvent.click(darkBtn)
    expect(useSettingsStore.getState().setTheme).toHaveBeenCalledWith('dark')
  })

  it('marks the dark palette selected after choosing it', () => {
    render(<Settings />)
    fireEvent.click(screen.getByText('General'))

    const darkBtn = screen.getByRole('button', { name: 'Dark' })
    fireEvent.click(darkBtn)

    expect(useSettingsStore.getState().setTheme).toHaveBeenCalledWith('dark')
    expect(darkBtn).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('gives the settings rail the handoff width and a rounded selected item', () => {
    useUIStore.setState({ activeSettingsTab: 'general', pendingSettingsTab: null })
    render(<Settings />)

    const activeItem = screen.getByRole('button', { name: 'General' })
    // Selection uses a neutral highlighted pill inside the padded paper rail,
    // without a left accent bar or heavy full-bleed band.
    expect(activeItem.className).toContain('rounded-[var(--radius-control)]')
    expect(activeItem.className).toContain('v6c-row-highlight')
    expect(activeItem.className).not.toContain('v6c-active-bar')
    expect(activeItem.className).toContain('h-[30px]')
    expect(activeItem).toHaveAttribute('aria-current', 'page')

    const rail = screen.getByTestId('settings-navigation')
    expect(rail).toContainElement(activeItem)
    expect(rail.className).toContain('w-[216px]')
    expect(rail.className).toContain('px-2.5')
    // The rail opens with its own small title, and "About" sits apart below a rule.
    expect(within(rail).getByText('Settings')).toBeInTheDocument()
    const about = within(rail).getByRole('button', { name: 'About' })
    const diagnostics = within(rail).getByRole('button', { name: 'Diagnostics' })
    expect((diagnostics.compareDocumentPosition(about) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true)
  })

  it('titles each pane with its rail label', () => {
    useUIStore.setState({ activeSettingsTab: 'general', pendingSettingsTab: null })
    render(<Settings />)

    expect(screen.getByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument()
  })

  it('marks the light appearance theme as selected', () => {
    useUIStore.setState({ theme: 'white' })
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('offers a switch for following the system appearance', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const followSwitch = screen.getByRole('switch', { name: 'Follow the system' })
    expect(followSwitch).not.toBeChecked()

    fireEvent.click(followSwitch)

    expect(useUIStore.getState().followSystemTheme).toBe(true)
  })

  it('lets desktop users switch primary sidebar position between left and right and hides it on touch H5', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const row = screen.getByTestId('sidebar-position-setting')
    const leftOption = within(row).getByRole('radio', { name: 'Left' })
    const rightOption = within(row).getByRole('radio', { name: 'Right' })
    expect(leftOption).toHaveAttribute('aria-checked', 'true')
    expect(rightOption).toHaveAttribute('aria-checked', 'false')

    fireEvent.click(rightOption)
    expect(useUIStore.getState().sidebarPosition).toBe('right')
    expect(window.localStorage.getItem('cc-haha-sidebar-position')).toBe('right')
    expect(rightOption).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(leftOption)
    expect(useUIStore.getState().sidebarPosition).toBe('left')
    expect(window.localStorage.getItem('cc-haha-sidebar-position')).toBe('left')

    cleanup()
    document.documentElement.setAttribute('data-touch-h5', 'true')
    try {
      render(<Settings />)
      expect(screen.getByRole('heading', { name: 'General' })).toBeInTheDocument()
      expect(screen.queryByTestId('sidebar-position-setting')).not.toBeInTheDocument()
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
    }
  })

  it('splits the picker into one row per ground while following the system', () => {
    useUIStore.setState({ followSystemTheme: true, lightTheme: 'white', darkTheme: 'dark', theme: 'dark' })
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    expect(screen.getByText('Use in light mode')).toBeInTheDocument()
    expect(screen.getByText('Use in dark mode')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('keeps the theme swatches at preview size on a wide settings frame', () => {
    render(<Settings />)
    fireEvent.click(screen.getByText('General'))
    expect(screen.getByRole('button', { name: 'Light' }).parentElement).toHaveClass('grid-cols-2', 'max-w-[600px]')
    cleanup()

    useUIStore.setState({ followSystemTheme: true, lightTheme: 'white', darkTheme: 'dark', theme: 'dark', activeSettingsTab: 'general' })
    render(<Settings />)
    for (const label of ['Light', 'Dark']) {
      expect(screen.getByRole('button', { name: label }).parentElement, label).toHaveClass('grid-cols-2', 'max-w-[600px]')
    }
  })

  it('hides the light-half hint when not following the system', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    expect(screen.queryByText('Use in light mode')).not.toBeInTheDocument()
  })

  it('highlights the theme on screen after the OS flipped it and the switch is released', () => {
    useUIStore.setState({
      followSystemTheme: true,
      lightTheme: 'white',
      darkTheme: 'dark',
      theme: 'white',
    })
    render(<Settings />)
    fireEvent.click(screen.getByText('General'))

    act(() => {
      useUIStore.setState({ theme: 'dark' })
    })
    act(() => {
      useUIStore.getState().setFollowSystemTheme(false)
    })

    expect(screen.getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'false')
  })

  const openGeneralCategory = (category: 'Appearance' | 'Workflow' | 'Agent' | 'Desktop' | 'Network & Data') => {
    fireEvent.click(screen.getByText('General'))
    fireEvent.click(screen.getByRole('tab', { name: category }))
  }

  const openAdvancedAgentDrawer = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Advanced & Experimental' }))
  }

  const openStorageDrawer = () => {
    fireEvent.click(screen.getByRole('button', { name: 'Data Storage Location' }))
  }

  it('groups General settings into five category tabs with stable section order', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const assertHeadingOrder = (names: string[]) => {
      const headings = names.map((name) => screen.getByRole('heading', { level: 3, name }))
      for (const [index, heading] of headings.slice(0, -1).entries()) {
        expect(
          (heading.compareDocumentPosition(headings[index + 1]!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
          `${headings[index + 1]!.textContent} should follow ${heading.textContent}`,
        ).toBe(true)
      }
    }

    // Appearance tab is active by default.
    expect(screen.getByRole('tab', { name: 'Appearance' })).toHaveAttribute('aria-selected', 'true')
    assertHeadingOrder(['Appearance', 'UI Zoom', 'Chat appearance'])

    // Workflow tab groups language, chat input, tabs, and file opening.
    fireEvent.click(screen.getByRole('tab', { name: 'Workflow' }))
    assertHeadingOrder(['Language', 'Chat Input', 'Tabs', 'Files & Editor'])

    // Agent tab separates core model/thinking, multi-agent automation, and collapsible advanced tuning.
    fireEvent.click(screen.getByRole('tab', { name: 'Agent' }))
    assertHeadingOrder(['Model & Thinking', 'Multi-Agent & Automation'])
    const modelSection = screen.getByRole('heading', { name: 'Model & Thinking' }).closest('section')!
    expect(within(modelSection).getByRole('switch', { name: 'Enable thinking mode' })).toBeInTheDocument()
    const multiAgentSection = screen.getByRole('heading', { name: 'Multi-Agent & Automation' }).closest('section')!
    for (const name of [
      'Enable Ultracode keyword trigger',
      'Enable Agent Teams',
      'Enable Auto-dream',
    ]) {
      expect(within(multiAgentSection).getByRole('switch', { name })).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: 'Advanced & Experimental' })).toHaveAttribute('aria-expanded', 'false')

    // Desktop tab holds notifications and desktop behavior.
    fireEvent.click(screen.getByRole('tab', { name: 'Desktop' }))
    expect(screen.getByRole('heading', { level: 3, name: 'System Notifications' })).toBeInTheDocument()

    // Network & Data tab holds network, WebSearch, trace, retention, and collapsible storage.
    fireEvent.click(screen.getByRole('tab', { name: 'Network & Data' }))
    assertHeadingOrder(['Network', 'WebSearch', 'Agent trace', 'Session History'])
    const networkSection = screen.getByRole('heading', { name: 'Network' }).closest('section')!
    expect(within(networkSection).getByRole('switch', { name: 'Skip WebFetch domain preflight' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Data Storage Location' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('lets users disable arrow key prompt history in the input settings', async () => {
    render(<Settings />)
    openGeneralCategory('Workflow')
    const toggle = screen.getByRole('switch', { name: 'Browse prompt history with arrow keys' })
    expect(toggle).toBeChecked()
    await act(async () => {
      fireEvent.click(toggle)
    })
    expect(useSettingsStore.getState().setPromptHistoryNavigationEnabled).toHaveBeenCalledWith(false)
    expect(toggle).not.toBeChecked()
  })

  it('lets users choose Ctrl or Command Enter as the chat send shortcut', async () => {
    render(<Settings />)

    openGeneralCategory('Workflow')
    fireEvent.click(screen.getByRole('radio', { name: /Ctrl\/Cmd\+Enter sends/i }))

    await waitFor(() => {
      expect(useSettingsStore.getState().setChatSendBehavior).toHaveBeenCalledWith('modifierEnter')
    })
    expect(screen.getByRole('radio', { name: /Ctrl\/Cmd\+Enter sends/i })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: /^Enter sends/i })).toHaveAttribute('aria-checked', 'false')
  })

  it('saves provider network timeout and manual proxy from General settings', async () => {
    render(<Settings />)

    openGeneralCategory('Network & Data')
    expect(screen.getByRole('radio', { name: /Direct connection/i })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('radio', { name: /System proxy/i })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /^Manual proxy/i }))
    const proxyInput = screen.getByLabelText('Proxy URL')
    const networkSection = screen.getByRole('heading', { name: 'Network' }).closest('section')!
    const saveButton = within(networkSection).getByRole('button', { name: 'Save' })

    expect(screen.getByText('Enter a proxy URL.')).toBeInTheDocument()
    expect(saveButton).toBeDisabled()

    fireEvent.change(proxyInput, { target: { value: 'socks5://127.0.0.1:7890' } })
    expect(screen.getByText('Enter an HTTP or HTTPS proxy URL.')).toBeInTheDocument()
    expect(saveButton).toBeDisabled()

    fireEvent.change(proxyInput, { target: { value: '  http://user:p%40ss@127.0.0.1:7890  ' } })
    expect(screen.getByText('HTTP and HTTPS proxy URLs are supported. For authenticated proxies, use http://user:password@127.0.0.1:7890; the URL is saved with network settings.')).toBeInTheDocument()
    const timeoutInput = screen.getByLabelText('AI request timeout')
    expect(timeoutInput).toHaveAttribute('type', 'number')
    expect(screen.queryByRole('slider', { name: 'AI request timeout' })).not.toBeInTheDocument()

    fireEvent.change(timeoutInput, { target: { value: '180' } })

    await act(async () => {
      fireEvent.click(saveButton)
    })

    expect(useSettingsStore.getState().setNetwork).toHaveBeenCalledWith({
      aiRequestTimeoutMs: 180_000,
      proxy: {
        mode: 'manual',
        url: 'http://user:p%40ss@127.0.0.1:7890',
      },
    })
    expect(useUIStore.getState().toasts[useUIStore.getState().toasts.length - 1]).toMatchObject({
      type: 'success',
      message: 'Network settings saved.',
    })
  })

  it.each([14400, 43200, 2147483])('saves a long request timeout of %i seconds', async (seconds) => {
    render(<Settings />)
    openGeneralCategory('Network & Data')
    const timeoutInput = screen.getByLabelText('AI request timeout')
    fireEvent.change(timeoutInput, { target: { value: String(seconds) } })
    fireEvent.blur(timeoutInput)
    expect(timeoutInput).toHaveValue(seconds)
    const networkSection = screen.getByRole('heading', { name: 'Network' }).closest('section')!
    const saveButton = within(networkSection).getByRole('button', { name: 'Save' })
    expect(saveButton).not.toBeDisabled()

    await act(async () => {
      fireEvent.click(saveButton)
    })
    expect(useSettingsStore.getState().setNetwork).toHaveBeenCalledWith(expect.objectContaining({
      aiRequestTimeoutMs: seconds * 1000,
    }))
  })

  it('validates typed provider network timeout and supports precise step controls', () => {
    render(<Settings />)

    openGeneralCategory('Network & Data')
    const timeoutInput = screen.getByLabelText('AI request timeout')
    const networkSection = screen.getByRole('heading', { name: 'Network' }).closest('section')!
    const saveButton = within(networkSection).getByRole('button', { name: 'Save' })

    fireEvent.change(timeoutInput, { target: { value: '2147484' } })
    expect(screen.getByText('Enter a whole number from 30 to 2147483 seconds.')).toBeInTheDocument()
    expect(saveButton).toBeDisabled()

    fireEvent.change(timeoutInput, { target: { value: '90' } })
    fireEvent.click(screen.getByRole('button', { name: 'Increase by 30 seconds' }))
    expect(timeoutInput).toHaveValue(120)

    fireEvent.click(screen.getByRole('button', { name: 'Decrease by 30 seconds' }))
    fireEvent.click(screen.getByRole('button', { name: 'Decrease by 30 seconds' }))
    expect(timeoutInput).toHaveValue(60)
    expect(saveButton).not.toBeDisabled()
  })

  it('previews session cleanup and only deletes after confirmation', async () => {
    const cleanupSessions = vi
      .spyOn(settingsApi, 'cleanupSessions')
      .mockImplementation(async (days, dryRun = false) => ({
        ok: true,
        days,
        dryRun,
        files: 7,
        errors: 0,
      }))

    try {
      render(<Settings />)
      openGeneralCategory('Network & Data')

      const input = screen.getByLabelText('Keep session history for')
      expect(input).toHaveValue(365)

      const section = screen.getByRole('heading', { name: 'Session History' })
        .closest('section') as HTMLElement
      const saveButton = within(section).getByRole('button', { name: 'Save' })
      expect(saveButton).toBeDisabled()

      fireEvent.change(input, { target: { value: '90' } })
      expect(saveButton).not.toBeDisabled()

      await act(async () => {
        fireEvent.click(saveButton)
      })

      expect(cleanupSessions).toHaveBeenCalledWith(90, true)
      expect(useSettingsStore.getState().setCleanupPeriodDays).not.toHaveBeenCalled()

      const dialog = screen.getByRole('dialog', { name: 'Change session history retention?' })
      expect(within(dialog).getByText('7 files currently match this cutoff.')).toBeInTheDocument()
      expect(
        within(dialog).getByText(/Sessions older than 90 days will be permanently deleted/),
      ).toBeInTheDocument()

      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete and save' }))
      })

      expect(useSettingsStore.getState().setCleanupPeriodDays).toHaveBeenCalledWith(90)
      expect(cleanupSessions).toHaveBeenLastCalledWith(90)
      expect(useSettingsStore.getState().cleanupPeriodDays).toBe(90)
      expect(
        screen.queryByRole('dialog', { name: 'Change session history retention?' }),
      ).not.toBeInTheDocument()
      expect(
        useUIStore.getState().toasts[useUIStore.getState().toasts.length - 1],
      ).toMatchObject({
        type: 'success',
        message: 'Retention updated. 7 old session files removed.',
      })
    } finally {
      cleanupSessions.mockRestore()
    }
  })

  it('cancelling the retention confirmation keeps the stored value', async () => {
    const cleanupSessions = vi.spyOn(settingsApi, 'cleanupSessions').mockResolvedValue({
      ok: true,
      days: 0,
      dryRun: true,
      files: 3,
      errors: 0,
    })

    try {
      render(<Settings />)
      openGeneralCategory('Network & Data')

      const input = screen.getByLabelText('Keep session history for')
      fireEvent.change(input, { target: { value: '0' } })

      const section = screen.getByRole('heading', { name: 'Session History' })
        .closest('section') as HTMLElement
      await act(async () => {
        fireEvent.click(within(section).getByRole('button', { name: 'Save' }))
      })

      const dialog = screen.getByRole('dialog', { name: 'Change session history retention?' })
      expect(
        within(dialog).getByText(/stops recording new session content and permanently deletes/),
      ).toBeInTheDocument()

      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))

      expect(useSettingsStore.getState().setCleanupPeriodDays).not.toHaveBeenCalled()
      expect(cleanupSessions).toHaveBeenCalledTimes(1)
      expect(input).toHaveValue(0)
    } finally {
      cleanupSessions.mockRestore()
    }
  })

  it('surfaces a failed cleanup inside the dialog so the user can retry', async () => {
    const cleanupSessions = vi
      .spyOn(settingsApi, 'cleanupSessions')
      .mockResolvedValueOnce({ ok: true, days: 90, dryRun: true, files: 4, errors: 0 })
      .mockRejectedValueOnce(new Error('disk offline'))

    try {
      render(<Settings />)
      openGeneralCategory('Network & Data')
      fireEvent.change(screen.getByLabelText('Keep session history for'), {
        target: { value: '90' },
      })

      const section = screen.getByRole('heading', { name: 'Session History' })
        .closest('section') as HTMLElement
      await act(async () => {
        fireEvent.click(within(section).getByRole('button', { name: 'Save' }))
      })

      const dialog = screen.getByRole('dialog', { name: 'Change session history retention?' })
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete and save' }))
      })

      // The error must be visible inside the modal (the card behind it is
      // covered) and the dialog must stay open so confirming again retries.
      expect(within(dialog).getByText('disk offline')).toBeInTheDocument()
      expect(
        screen.getByRole('dialog', { name: 'Change session history retention?' }),
      ).toBeInTheDocument()
    } finally {
      cleanupSessions.mockRestore()
    }
  })

  it('opens the confirmation only after the impact count is known', async () => {
    let resolvePreview!: (value: Awaited<ReturnType<typeof settingsApi.cleanupSessions>>) => void
    const previewPromise = new Promise<Awaited<ReturnType<typeof settingsApi.cleanupSessions>>>(
      (resolve) => {
        resolvePreview = resolve
      },
    )
    const cleanupSessions = vi.spyOn(settingsApi, 'cleanupSessions').mockReturnValue(previewPromise)

    try {
      render(<Settings />)
      openGeneralCategory('Network & Data')
      fireEvent.change(screen.getByLabelText('Keep session history for'), {
        target: { value: '90' },
      })

      const section = screen.getByRole('heading', { name: 'Session History' })
        .closest('section') as HTMLElement
      const saveButton = within(section).getByRole('button', { name: 'Save' })
      fireEvent.click(saveButton)

      // While the dry-run is in flight there is nothing to confirm yet.
      expect(saveButton).toBeDisabled()
      expect(
        screen.queryByRole('dialog', { name: 'Change session history retention?' }),
      ).not.toBeInTheDocument()

      await act(async () => {
        resolvePreview({ ok: true, days: 90, dryRun: true, files: 5, errors: 0 })
      })

      const dialog = screen.getByRole('dialog', { name: 'Change session history retention?' })
      expect(within(dialog).getByText('5 files currently match this cutoff.')).toBeInTheDocument()
      expect(useSettingsStore.getState().setCleanupPeriodDays).not.toHaveBeenCalled()
    } finally {
      cleanupSessions.mockRestore()
    }
  })

  it('reports files it could not remove instead of a clean success', async () => {
    const cleanupSessions = vi
      .spyOn(settingsApi, 'cleanupSessions')
      .mockImplementation(async (days, dryRun = false) => ({
        ok: true,
        days,
        dryRun,
        files: 6,
        errors: dryRun ? 0 : 2,
      }))

    try {
      render(<Settings />)
      openGeneralCategory('Network & Data')
      fireEvent.change(screen.getByLabelText('Keep session history for'), {
        target: { value: '90' },
      })

      const section = screen.getByRole('heading', { name: 'Session History' })
        .closest('section') as HTMLElement
      await act(async () => {
        fireEvent.click(within(section).getByRole('button', { name: 'Save' }))
      })

      const dialog = screen.getByRole('dialog', { name: 'Change session history retention?' })
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete and save' }))
      })

      expect(
        useUIStore.getState().toasts[useUIStore.getState().toasts.length - 1],
      ).toMatchObject({
        type: 'success',
        message: 'Retention updated. 6 old session files removed, 2 could not be removed.',
      })
    } finally {
      cleanupSessions.mockRestore()
    }
  })

  it('confirms the value the dialog was opened with even if the store moves underneath', async () => {
    // A failed save rolls the store back and the effect then resets the input
    // behind the modal. The dialog must stay pinned to what the user saw, or
    // the retry would silently apply the rolled-back value instead.
    const cleanupSessions = vi
      .spyOn(settingsApi, 'cleanupSessions')
      .mockImplementation(async (days, dryRun = false) => ({
        ok: true,
        days,
        dryRun,
        files: 3,
        errors: 0,
      }))

    try {
      render(<Settings />)
      openGeneralCategory('Network & Data')
      fireEvent.change(screen.getByLabelText('Keep session history for'), {
        target: { value: '90' },
      })

      const section = screen.getByRole('heading', { name: 'Session History' })
        .closest('section') as HTMLElement
      await act(async () => {
        fireEvent.click(within(section).getByRole('button', { name: 'Save' }))
      })

      const dialog = screen.getByRole('dialog', { name: 'Change session history retention?' })
      expect(
        within(dialog).getByText(/Sessions older than 90 days will be permanently deleted/),
      ).toBeInTheDocument()

      await act(async () => {
        useSettingsStore.setState({ cleanupPeriodDays: 365 })
      })
      // Precondition for the regression: the input behind the modal moved.
      expect(screen.getByLabelText('Keep session history for')).toHaveValue(365)

      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Delete and save' }))
      })

      expect(useSettingsStore.getState().setCleanupPeriodDays).toHaveBeenLastCalledWith(90)
      expect(cleanupSessions).toHaveBeenLastCalledWith(90)
    } finally {
      cleanupSessions.mockRestore()
    }
  })

  it('hides the retention controls on a touch-H5 phone browser', () => {
    document.documentElement.setAttribute('data-touch-h5', 'true')
    try {
      render(<Settings />)
      openGeneralCategory('Network & Data')

      expect(
        screen.queryByRole('heading', { name: 'Session History' }),
      ).not.toBeInTheDocument()
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
    }
  })

  it('keeps data storage at the bottom of General settings', () => {
    render(<Settings />)

    openGeneralCategory('Network & Data')

    const webSearchHeading = screen.getByRole('heading', { name: 'WebSearch' })
    const storageToggle = screen.getByRole('button', { name: 'Data Storage Location' })

    expect((webSearchHeading.compareDocumentPosition(storageToggle) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true)
    expect(storageToggle).toHaveAttribute('aria-expanded', 'false')

    fireEvent.click(storageToggle)
    expect(storageToggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText(/Windows, upgrades recover verified legacy app-adjacent data/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Migrate Existing Data…' })).toBeInTheDocument()
  })

  it('blocks the existing directory-switch controls while a restored migration is running', async () => {
    const host = window.desktopHost!
    host.appMode = {
      ...host.appMode,
      migration: {
        ...host.appMode.migration,
        status: vi.fn().mockResolvedValue({
          id: 'migration-fixture', sourceDir: '/fixture/original', targetDir: '/fixture/new',
          stage: 'copying', files: 2, totalFiles: 4, bytes: 512, totalBytes: 1024, cancellable: true,
        }),
      },
    }
    render(<Settings />)
    fireEvent.click(screen.getByText('General'))
    await screen.findByRole('dialog', { name: 'Data migration in progress' })
    // The child's status render precedes its effect that reports the busy state
    // to General settings; observe the completed parent update as well.
    await waitFor(() => {
      expect(screen.getByTestId('general-tab-network')).toHaveAttribute('aria-selected', 'true')
      expect(screen.getByTestId('general-storage-drawer').querySelector('button[aria-expanded="true"]')).toBeTruthy()
    })
    expect(screen.getByRole('button', { name: /Use system directory/ })).toBeDisabled()
    expect(screen.getByLabelText('Custom data directory')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Choose Folder' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Use This Folder and Restart' })).toBeDisabled()
    expect(useSettingsStore.getState().setAppMode).not.toHaveBeenCalled()
  })

  it('lets desktop users choose a custom data directory and relaunch immediately', async () => {
    render(<Settings />)

    openGeneralCategory('Network & Data')
    openStorageDrawer()
    fireEvent.click(screen.getByRole('button', { name: 'Choose Folder' }))

    await waitFor(() => {
      expect(screen.getByLabelText('Custom data directory')).toHaveValue('/Users/test/cc-haha-data')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Use This Folder and Restart' }))
    expect(screen.getByText('Switch data storage location?')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save and Restart' }))

    await waitFor(() => {
      expect(useSettingsStore.getState().setAppMode).toHaveBeenCalledWith('portable', '/Users/test/cc-haha-data')
      expect(tauriCoreMock.invoke).toHaveBeenCalledWith('prepare_for_app_mode_restart')
      expect(tauriProcessMock.relaunch).toHaveBeenCalledTimes(1)
    })
  })

  it('switches back to ~/.claude without deleting custom data', async () => {
    useSettingsStore.setState({
      appMode: {
        mode: 'portable',
        portableDir: '/Users/test/cc-haha-data',
        activeConfigDir: '/Users/test/cc-haha-data',
        configDirSource: 'portable',
      },
    })

    render(<Settings />)

    openGeneralCategory('Network & Data')
    openStorageDrawer()
    fireEvent.click(screen.getByRole('button', { name: /Use system directory/ }))

    expect(screen.getByText(/Data in the custom directory is not deleted/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Save and Restart' }))

    await waitFor(() => {
      expect(useSettingsStore.getState().setAppMode).toHaveBeenCalledWith('default', null)
      expect(tauriCoreMock.invoke).toHaveBeenCalledWith('prepare_for_app_mode_restart')
      expect(tauriProcessMock.relaunch).toHaveBeenCalledTimes(1)
    })
  })

  it('requires an explicit custom directory and exposes no third default-custom choice', async () => {
    render(<Settings />)

    openGeneralCategory('Network & Data')
    openStorageDrawer()
    const input = screen.getByLabelText('Custom data directory')

    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use This Folder and Restart' }))
    expect(screen.getByText('Choose or enter a custom data directory first.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /default.*data folder/i })).not.toBeInTheDocument()

    fireEvent.change(input, { target: { value: '/Users/test/custom-data' } })
    expect(input).toHaveValue('/Users/test/custom-data')
    expect(screen.queryByText('Choose or enter a custom data directory first.')).not.toBeInTheDocument()
  })

  it('shows folder picker failures as an inline storage error', async () => {
    tauriDialogMock.open.mockRejectedValueOnce(new Error('dialog unavailable'))

    render(<Settings />)

    openGeneralCategory('Network & Data')
    openStorageDrawer()
    fireEvent.click(screen.getByRole('button', { name: 'Choose Folder' }))

    expect(await screen.findByText('Could not open the folder picker. Paste the folder path manually.')).toBeInTheDocument()
  })

  it('treats external CLAUDE_CONFIG_DIR as the controlling data source', async () => {
    useSettingsStore.setState({
      appMode: {
        mode: 'portable',
        portableDir: '/env/claude-data',
        activeConfigDir: '/env/claude-data',
        configDirSource: 'environment',
      },
    })

    render(<Settings />)

    openGeneralCategory('Network & Data')
    openStorageDrawer()
    expect(screen.getByText(/The current directory is controlled by the CLAUDE_CONFIG_DIR environment variable/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Use system directory/ }))
    expect(screen.getByText(/Remove it from the launch environment before switching back/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('Custom data directory'), { target: { value: '/other/data' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use This Folder and Restart' }))
    expect(screen.queryByText('Switch data storage location?')).not.toBeInTheDocument()
    expect(screen.getByText(/Remove it from the launch environment before switching back/)).toBeInTheDocument()
  })

  it('keeps mode switch confirmation cancelable before restart starts', async () => {
    render(<Settings />)

    openGeneralCategory('Network & Data')
    openStorageDrawer()
    fireEvent.change(screen.getByLabelText('Custom data directory'), { target: { value: '/Users/test/custom-data' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use This Folder and Restart' }))
    expect(screen.getByText('Switch data storage location?')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    await waitFor(() => {
      expect(screen.queryByText('Switch data storage location?')).not.toBeInTheDocument()
    })
    expect(useSettingsStore.getState().setAppMode).not.toHaveBeenCalled()
  })

  it('shows restart preparation failures without relaunching', async () => {
    tauriCoreMock.invoke.mockRejectedValueOnce(new Error('restart preparation failed'))

    render(<Settings />)

    openGeneralCategory('Network & Data')
    openStorageDrawer()
    fireEvent.change(screen.getByLabelText('Custom data directory'), { target: { value: '/Users/test/custom-data' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use This Folder and Restart' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save and Restart' }))

    expect(await screen.findByText('restart preparation failed')).toBeInTheDocument()
    expect(tauriProcessMock.relaunch).not.toHaveBeenCalled()
  })

  it('shows the saved restart-required state inside the storage section', () => {
    useSettingsStore.setState({ appModeRequiresRestart: true })

    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    expect(screen.getByText('The storage change has been saved. Restart the app for the new data directory to take effect.')).toBeInTheDocument()
  })

  it('previews UI zoom while dragging and applies it once on release', async () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    expect(screen.getByText('Shortcuts are faster:')).toBeInTheDocument()
    expect(screen.getByText('macOS')).toBeInTheDocument()
    expect(screen.getByText('Windows / Linux')).toBeInTheDocument()
    expect(screen.getByText('0 resets zoom to 100%.')).toBeInTheDocument()

    const slider = screen.getByLabelText('UI Zoom')
    expect(slider).toHaveAttribute('step', '0.01')

    fireEvent.pointerDown(slider, { pointerId: 1 })
    await act(async () => {
      fireEvent.change(slider, {
        target: { value: '1.25', valueAsNumber: 1.25 },
      })
    })

    expect(screen.getAllByText('125%')).toHaveLength(2)
    expect(useSettingsStore.getState().setUiZoom).not.toHaveBeenCalledWith(1.25)
    expect(useSettingsStore.getState().uiZoom).toBe(1)
    expect(slider).toHaveValue('1.25')
    expect(slider).toHaveClass('settings-zoom-range')
    expect(slider.closest('.settings-zoom-control')).toHaveClass('is-dragging')
    expect(slider.closest('.settings-zoom-control')).toHaveStyle({ '--settings-zoom-range-progress': '50%' })

    await act(async () => {
      fireEvent.pointerUp(slider, { pointerId: 1 })
    })

    expect(useSettingsStore.getState().setUiZoom).toHaveBeenCalledWith(1.25)
    expect(slider.closest('.settings-zoom-control')).not.toHaveClass('is-dragging')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Reset UI zoom to 100%' }))
    })

    expect(useSettingsStore.getState().setUiZoom).toHaveBeenLastCalledWith(1)
  })

  it('updates the UI zoom slider when shortcut zoom changes the shared setting while Settings is open', async () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const slider = screen.getByLabelText('UI Zoom')

    await act(async () => {
      useSettingsStore.setState({ uiZoom: 1.1 })
    })

    expect(slider).toHaveValue('1.1')
    expect(screen.getAllByText('110%')).toHaveLength(2)
    expect(slider.closest('.settings-zoom-control')).toHaveStyle({ '--settings-zoom-range-progress': '40%' })
  })

  it('opens the Token usage tab from Settings navigation above Diagnostics', () => {
    render(<Settings />)

    const usageTab = screen.getByText('Token usage')
    const diagnosticsTab = screen.getByText('Diagnostics')
    expect((usageTab.compareDocumentPosition(diagnosticsTab) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true)

    fireEvent.click(usageTab)

    expect(screen.getByText('Activity Settings Mock')).toBeInTheDocument()
  })

  it('does not list a Trace section in Settings navigation', () => {
    render(<Settings />)

    expect(screen.queryByText('Trace')).not.toBeInTheDocument()
  })

  it('lets the user disable WebFetch preflight skipping', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const toggle = screen.getByLabelText('Skip WebFetch domain preflight')
    fireEvent.click(toggle)

    expect(useSettingsStore.getState().setSkipWebFetchPreflight).toHaveBeenCalledWith(false)
  })

  it('lets the user disable thinking mode for new sessions', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const toggle = screen.getByLabelText('Enable thinking mode')
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)

    expect(useSettingsStore.getState().setThinkingEnabled).toHaveBeenCalledWith(false)
  })

  it('sets the new-session effort through the current model capability profile', async () => {
    useSettingsStore.setState({
      currentModel: {
        id: 'claude-sonnet-4-6',
        name: 'Sonnet 4.6',
        description: 'Balanced Claude model',
        context: '1m',
        defaultReasoningEffort: 'medium',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
      },
      // A default from another provider must not create a stop that this
      // model cannot actually use. The visible value falls back to the
      // model default until the user selects a supported level.
      effortLevel: 'max',
    })

    render(<Settings />)
    openGeneralCategory('Agent')

    const trigger = screen.getByRole('button', { name: 'Default reasoning effort: Medium' })
    fireEvent.click(trigger)

    const slider = screen.getByRole('slider', { name: 'Default reasoning effort' })
    expect(slider).toHaveAttribute('aria-valuemax', '2')
    expect(slider).toHaveAttribute('aria-valuenow', '1')
    expect(screen.getAllByTestId('reasoning-effort-stop')).toHaveLength(3)

    fireEvent.keyDown(slider, { key: 'ArrowRight' })

    await waitFor(() => {
      expect(useSettingsStore.getState().setEffort).toHaveBeenCalledWith('high')
    })
    expect(useSettingsStore.getState().effortLevel).toBe('high')
  })

  it('lets the user disable and restore the Ultracode keyword trigger', async () => {
    const updateUser = vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })

    try {
      render(<Settings />)

      openGeneralCategory('Agent')

      const toggle = screen.getByRole('switch', { name: 'Enable Ultracode keyword trigger' })
      expect(toggle).toBeChecked()

      await act(async () => {
        fireEvent.click(toggle)
      })
      expect(toggle).not.toBeChecked()
      expect(updateUser).toHaveBeenLastCalledWith({ workflowKeywordTriggerEnabled: false })

      await act(async () => {
        fireEvent.click(toggle)
      })
      expect(toggle).toBeChecked()
      expect(updateUser).toHaveBeenLastCalledWith({ workflowKeywordTriggerEnabled: true })
    } finally {
      updateUser.mockRestore()
    }
  })

  it('saves Agent Teams changes and explains when they take effect', async () => {
    const updateUser = vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })
    try {
      render(<Settings />)
      openGeneralCategory('Agent')
      const toggle = screen.getByRole('switch', { name: 'Enable Agent Teams' })
      expect(toggle).toBeChecked()
      expect(screen.getByText('Applies to new sessions. Restart the app to apply changes to existing sessions.')).toBeVisible()

      await act(async () => { fireEvent.click(toggle) })
      expect(toggle).not.toBeChecked()
      expect(updateUser).toHaveBeenLastCalledWith({ agentTeamsEnabled: false })
      updateUser.mockClear()

      // Turning it back on first explains the cost; nothing is saved until
      // the user confirms, and cancelling leaves it off.
      fireEvent.click(toggle)
      const dialog = screen.getByRole('dialog')
      expect(dialog).toHaveTextContent('Uses a lot of tokens')
      expect(dialog).toHaveTextContent('Slower to finish')
      expect(dialog).toHaveTextContent('Not suited to every task')
      expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(toggle).not.toBeChecked()
      expect(updateUser).not.toHaveBeenCalled()

      fireEvent.click(toggle)
      await act(async () => {
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Turn on anyway' }))
      })
      expect(toggle).toBeChecked()
      expect(updateUser).toHaveBeenLastCalledWith({ agentTeamsEnabled: true })
    } finally {
      updateUser.mockRestore()
    }
  })

  it('disables Agent Teams while saving and reports failure after rolling back', async () => {
    let rejectSave!: (error: Error) => void
    const updateUser = vi.spyOn(settingsApi, 'updateUser').mockImplementation(() => new Promise((_, reject) => {
      rejectSave = reject
    }))
    try {
      render(<Settings />)
      openGeneralCategory('Agent')
      const toggle = screen.getByRole('switch', { name: 'Enable Agent Teams' })
      fireEvent.click(toggle)
      expect(toggle).toBeDisabled()
      expect(toggle).not.toBeChecked()
      expect(updateUser).toHaveBeenCalledTimes(1)

      await act(async () => { rejectSave(new Error('disk full')) })
      expect(toggle).toBeEnabled()
      expect(toggle).toBeChecked()
      expect(useUIStore.getState().toasts.at(-1)).toMatchObject({
        type: 'error',
        message: 'Failed to save Agent Teams settings. Please try again.',
      })
    } finally {
      updateUser.mockRestore()
    }
  })

  it('confirms via AgentTeamsCostDialog before enabling default Agent Teams for new sessions and hides when disabled', async () => {
    const updateUser = vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })
    try {
      render(<Settings />)
      openGeneralCategory('Agent')

      const defaultToggle = screen.getByRole('switch', { name: 'Default to Agent Teams in new sessions' })
      expect(defaultToggle).not.toBeChecked()

      // Turning ON opens AgentTeamsCostDialog; cancelling leaves it off without saving.
      fireEvent.click(defaultToggle)
      const dialog = screen.getByRole('dialog')
      expect(dialog).toHaveTextContent('Uses a lot of tokens')
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(defaultToggle).not.toBeChecked()
      expect(updateUser).not.toHaveBeenCalled()

      // Confirming saves true.
      fireEvent.click(defaultToggle)
      await act(async () => {
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Turn on anyway' }))
      })
      expect(defaultToggle).toBeChecked()
      expect(updateUser).toHaveBeenLastCalledWith({ agentTeamsDefaultForNewSessions: true })
      updateUser.mockClear()

      // Turning OFF saves immediately with no confirmation dialog.
      await act(async () => {
        fireEvent.click(defaultToggle)
      })
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(defaultToggle).not.toBeChecked()
      expect(updateUser).toHaveBeenLastCalledWith({ agentTeamsDefaultForNewSessions: false })

      // Disabling Agent Teams hides the sub-setting row.
      await act(async () => {
        fireEvent.click(screen.getByRole('switch', { name: 'Enable Agent Teams' }))
      })
      expect(screen.queryByRole('switch', { name: 'Default to Agent Teams in new sessions' })).not.toBeInTheDocument()
    } finally {
      updateUser.mockRestore()
    }
  })

  it('renders and saves the max output tokens escalation mode tri-state', async () => {
    const updateUser = vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })
    try {
      render(<Settings />)
      openGeneralCategory('Agent')
      openAdvancedAgentDrawer()

      // Default is Auto
      expect(screen.getByTestId('max-output-tokens-escalation-setting')).toBeVisible()
      const radiogroup = screen.getByRole('radiogroup', { name: 'Max output tokens escalation' })
      const autoBtn = within(radiogroup).getByRole('radio', { name: 'Auto' })
      const enabledBtn = within(radiogroup).getByRole('radio', { name: 'Enabled' })
      const disabledBtn = within(radiogroup).getByRole('radio', { name: 'Disabled' })
      expect(autoBtn).toHaveAttribute('aria-checked', 'true')

      // Each saved choice becomes available for the next change.
      await act(async () => { fireEvent.click(enabledBtn) })
      expect(enabledBtn).toHaveAttribute('aria-checked', 'true')
      expect(updateUser).toHaveBeenLastCalledWith({ maxOutputTokensEscalationMode: 'enabled' })

      await act(async () => { fireEvent.click(disabledBtn) })
      expect(disabledBtn).toHaveAttribute('aria-checked', 'true')
      expect(updateUser).toHaveBeenLastCalledWith({ maxOutputTokensEscalationMode: 'disabled' })

      await act(async () => { fireEvent.click(autoBtn) })
      expect(autoBtn).toHaveAttribute('aria-checked', 'true')
      expect(updateUser).toHaveBeenLastCalledWith({ maxOutputTokensEscalationMode: 'auto' })
    } finally {
      updateUser.mockRestore()
    }
  })

  it('blocks overlapping output escalation saves and restores the choice after a save failure', async () => {
    let rejectSave!: (error: Error) => void
    const updateUser = vi.spyOn(settingsApi, 'updateUser')
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject }))
      .mockResolvedValue({ ok: true })
    try {
      render(<Settings />)
      openGeneralCategory('Agent')
      openAdvancedAgentDrawer()
      const radiogroup = screen.getByRole('radiogroup', { name: 'Max output tokens escalation' })
      const autoBtn = within(radiogroup).getByRole('radio', { name: 'Auto' })
      const enabledBtn = within(radiogroup).getByRole('radio', { name: 'Enabled' })
      const disabledBtn = within(radiogroup).getByRole('radio', { name: 'Disabled' })

      await act(async () => { fireEvent.click(enabledBtn) })
      expect(enabledBtn).toHaveAttribute('aria-checked', 'true')
      for (const button of within(radiogroup).getAllByRole('radio')) {
        expect(button).toBeDisabled()
      }
      fireEvent.click(disabledBtn)
      expect(updateUser).toHaveBeenCalledTimes(1)

      await act(async () => { rejectSave(new Error('disk full')) })

      expect(autoBtn).toHaveAttribute('aria-checked', 'true')
      expect(useSettingsStore.getState().maxOutputTokensEscalationMode).toBe('auto')
      for (const button of within(radiogroup).getAllByRole('radio')) {
        expect(button).toBeEnabled()
      }
      expect(useUIStore.getState().toasts.at(-1)).toMatchObject({
        type: 'error',
        message: 'Could not save the output token escalation setting. Please try again.',
      })

      await act(async () => { fireEvent.click(disabledBtn) })
      expect(disabledBtn).toHaveAttribute('aria-checked', 'true')
      expect(updateUser).toHaveBeenLastCalledWith({ maxOutputTokensEscalationMode: 'disabled' })
    } finally {
      updateUser.mockRestore()
    }
  })

  it('lets the user choose a default permission mode for new sessions', async () => {
    render(<Settings />)

    openGeneralCategory('Agent')
    await act(async () => {
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Bypass permissions/ }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Enable bypass' }))
      await Promise.resolve()
    })

    expect(useSettingsStore.getState().setPermissionMode).toHaveBeenCalledWith('bypassPermissions')
    expect(useSettingsStore.getState().permissionMode).toBe('bypassPermissions')
  })

  it('confirms first use before saving Auto as the new-session default', async () => {
    render(<Settings />)

    openGeneralCategory('Agent')
    await act(async () => {
      await Promise.resolve()
    })

    fireEvent.click(screen.getByRole('button', { name: 'Ask permissions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: /Auto mode/ }))

    expect(useSettingsStore.getState().setPermissionMode).not.toHaveBeenCalledWith('auto')
    const dialog = screen.getByRole('dialog', { name: 'Enable Auto mode?' })

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enable Auto mode' }))
    })

    expect(useSettingsStore.getState().acceptAutoModeOptIn).toHaveBeenCalledOnce()
    expect(useSettingsStore.getState().setPermissionMode).toHaveBeenCalledWith('auto')
    expect(useSettingsStore.getState().permissionMode).toBe('auto')
  })

  it('keeps Auto-dream disabled by default and confirms before enabling it', async () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const toggle = screen.getByLabelText('Enable Auto-dream')
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)

    expect(useSettingsStore.getState().setAutoDreamEnabled).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog', { name: 'Enable Auto-dream?' })
    expect(within(dialog).getByText(/Keep the desktop app running/i)).toBeInTheDocument()
    expect(within(dialog).getByText(/uses additional model tokens/i)).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enable Auto-dream' }))
    })

    expect(useSettingsStore.getState().setAutoDreamEnabled).toHaveBeenCalledWith(true)
    expect(screen.getByLabelText('Enable Auto-dream')).toBeChecked()
  })

  it('keeps next-message suggestions off by default and explains the token cost before enabling them', async () => {
    useSettingsStore.setState({ nextPromptSuggestionsEnabled: false })
    const updateUser = vi.spyOn(settingsApi, 'updateUser').mockResolvedValue({ ok: true })
    try {
      render(<Settings />)
      openGeneralCategory('Workflow')

      const inputSection = screen.getByRole('heading', { name: 'Chat Input' }).closest('section')!
      const toggle = within(inputSection).getByRole('switch', { name: 'Next-message suggestions' })
      expect(toggle).not.toBeChecked()

      // Cancel leaves it off and saves nothing.
      fireEvent.click(toggle)
      let dialog = screen.getByRole('dialog', { name: 'Turn on next-message suggestions?' })
      expect(within(dialog).getByText(/uses additional tokens on every turn/i)).toBeInTheDocument()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('dialog', { name: 'Turn on next-message suggestions?' })).not.toBeInTheDocument()
      expect(updateUser).not.toHaveBeenCalled()
      expect(toggle).not.toBeChecked()

      fireEvent.click(toggle)
      dialog = screen.getByRole('dialog', { name: 'Turn on next-message suggestions?' })
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }))
      })
      expect(updateUser).toHaveBeenCalledWith({ nextPromptSuggestionsEnabled: true })
      expect(useSettingsStore.getState().nextPromptSuggestionsEnabled).toBe(true)
      expect(within(inputSection).getByRole('switch', { name: 'Next-message suggestions' })).toBeChecked()

      // Turning it off needs no confirmation.
      await act(async () => {
        fireEvent.click(within(inputSection).getByRole('switch', { name: 'Next-message suggestions' }))
      })
      expect(screen.queryByRole('dialog', { name: 'Turn on next-message suggestions?' })).not.toBeInTheDocument()
      expect(updateUser).toHaveBeenLastCalledWith({ nextPromptSuggestionsEnabled: false })
      expect(useSettingsStore.getState().nextPromptSuggestionsEnabled).toBe(false)
    } finally {
      updateUser.mockRestore()
      useSettingsStore.setState({ nextPromptSuggestionsEnabled: false })
    }
  })

  it('keeps next-message suggestions off and reports it when saving the choice fails', async () => {
    useSettingsStore.setState({ nextPromptSuggestionsEnabled: false })
    const updateUser = vi.spyOn(settingsApi, 'updateUser').mockRejectedValue(new Error('disk full'))
    try {
      render(<Settings />)
      openGeneralCategory('Workflow')
      const inputSection = screen.getByRole('heading', { name: 'Chat Input' }).closest('section')!

      fireEvent.click(within(inputSection).getByRole('switch', { name: 'Next-message suggestions' }))
      const dialog = screen.getByRole('dialog', { name: 'Turn on next-message suggestions?' })
      await act(async () => {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }))
      })
      expect(useSettingsStore.getState().nextPromptSuggestionsEnabled).toBe(false)
      expect(within(inputSection).getByRole('switch', { name: 'Next-message suggestions' })).not.toBeChecked()
      expect(useUIStore.getState().toasts.at(-1)).toMatchObject({ type: 'error' })

      // Turning it off can fail too: the switch stays on and the user is told.
      useSettingsStore.setState({ nextPromptSuggestionsEnabled: true })
      await act(async () => {
        fireEvent.click(within(inputSection).getByRole('switch', { name: 'Next-message suggestions' }))
      })
      expect(useSettingsStore.getState().nextPromptSuggestionsEnabled).toBe(true)
      expect(useUIStore.getState().toasts.at(-1)).toMatchObject({ type: 'error' })
    } finally {
      updateUser.mockRestore()
      useSettingsStore.setState({ nextPromptSuggestionsEnabled: false })
    }
  })

  it('lets the user disable Auto-dream without a confirmation dialog', async () => {
    useSettingsStore.setState({ autoDreamEnabled: true })
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Enable Auto-dream'))
    })

    expect(screen.queryByRole('dialog', { name: 'Enable Auto-dream?' })).not.toBeInTheDocument()
    expect(useSettingsStore.getState().setAutoDreamEnabled).toHaveBeenCalledWith(false)
  })

  it('renders every General on/off setting as a named switch beside its visible title', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    // Inactive panels stay mounted. Visit each tab once and query its visible controls.
    const tabs = within(screen.getByTestId('general-settings-tablist'))
    for (const [tabName, labels] of [
      ['Agent', ['Enable thinking mode', 'Enable Auto-dream']],
      ['Network & Data', ['Collect agent traces', 'Skip WebFetch domain preflight']],
      ['Desktop', ['Enable system notifications']],
    ] as const) {
      fireEvent.click(tabs.getByRole('tab', { name: tabName }))
      const panel = within(screen.getByRole('tabpanel', { name: tabName }))
      for (const label of labels) {
        const toggle = panel.getByRole('switch', { name: label })
        expect(panel.getByLabelText(label)).toBe(toggle)
        const row = toggle.closest('.min-h-\\[52px\\]') as HTMLElement | null
        expect(row).not.toBeNull()
        expect(within(row!).getByText(label)).toBeVisible()
      }
    }
  })

  it('lets the user disable Agent Trace collection without leaving General settings', async () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    expect(screen.getByLabelText('Collect agent traces')).toBeChecked()

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Collect agent traces'))
    })

    expect(useSettingsStore.getState().setTraceCaptureEnabled).toHaveBeenCalledWith(false)
    expect(screen.getByLabelText('Collect agent traces')).not.toBeChecked()
    expect(screen.getByText('Agent trace')).toBeInTheDocument()
    expect(screen.getByText('Message Sending')).toBeInTheDocument()
  })

  it('points the capture hint at the session Trajectory view instead of the removed trace list', async () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    expect(screen.getByText(/switch to Raw request/)).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByLabelText('Collect agent traces'))
    })

    expect(screen.getByText(/Raw request in each session's Trajectory view/)).toBeInTheDocument()
    expect(screen.queryByText(/trace list/i)).not.toBeInTheDocument()
  })

  it('uses the shared dropdown for response language', () => {
    render(<Settings />)

    openGeneralCategory('Workflow')

    expect(screen.queryByRole('combobox', { name: 'Response Language' })).not.toBeInTheDocument()
    expect(screen.queryByRole('radiogroup', { name: 'Response Language' })).not.toBeInTheDocument()

    const trigger = screen.getByRole('button', { name: 'Response Language' })
    expect(trigger).toHaveTextContent('Default (English)')
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: '中文 (Chinese)' }))

    expect(useSettingsStore.getState().setResponseLanguage).toHaveBeenCalledWith('chinese')
  })

  it('lets the user disable desktop system notifications', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))

    const toggle = screen.getByLabelText('Enable system notifications')
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)

    expect(useSettingsStore.getState().setDesktopNotificationsEnabled).toHaveBeenCalledWith(false)
    expect(desktopNotificationsMock.requestDesktopNotificationPermission).not.toHaveBeenCalled()
  })

  it('requests native notification permission when desktop notifications are enabled', async () => {
    useSettingsStore.setState({ desktopNotificationsEnabled: false })
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Enable system notifications'))
    })

    expect(useSettingsStore.getState().setDesktopNotificationsEnabled).toHaveBeenCalledWith(true)
    await vi.waitFor(() => {
      expect(desktopNotificationsMock.requestDesktopNotificationPermission).toHaveBeenCalledTimes(1)
    })
    expect(desktopNotificationsMock.notifyDesktop).toHaveBeenCalledWith({
      title: 'cc-haha notifications are enabled',
      body: 'Permission prompts and completed agent replies will now use system notifications.',
    })
  })

  it('does not fire the enable smoke notification on Windows Electron', async () => {
    useSettingsStore.setState({ desktopNotificationsEnabled: false })
    desktopNotificationsMock.getDesktopNotificationPlatform.mockReturnValue('win32')
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Enable system notifications'))
    })

    expect(useSettingsStore.getState().setDesktopNotificationsEnabled).toHaveBeenCalledWith(true)
    await vi.waitFor(() => {
      expect(desktopNotificationsMock.requestDesktopNotificationPermission).toHaveBeenCalledTimes(1)
    })
    expect(desktopNotificationsMock.notifyDesktop).not.toHaveBeenCalled()
    expect(desktopNotificationsMock.openDesktopNotificationSettings).not.toHaveBeenCalled()
  })

  it('shows the system settings action when enabling notifications finds system denial', async () => {
    useSettingsStore.setState({ desktopNotificationsEnabled: false })
    desktopNotificationsMock.requestDesktopNotificationPermission.mockResolvedValue('denied')
    render(<Settings />)

    openGeneralCategory('Desktop')
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Enable system notifications'))
    })

    await vi.waitFor(() => {
      expect(screen.getByText('Permission: Blocked by system settings')).toBeInTheDocument()
    })
    expect(desktopNotificationsMock.openDesktopNotificationSettings).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }))
    })

    expect(desktopNotificationsMock.openDesktopNotificationSettings).toHaveBeenCalledTimes(1)
  })

  it('toggles task completion sound persistence and previews the chime via the Test button', () => {
    render(<Settings />)

    openGeneralCategory('Desktop')

    const toggle = screen.getByRole('switch', { name: 'Task completion sound' })
    expect(toggle).not.toBeChecked()
    expect(screen.getByText('No sound will play when tasks finish.')).toBeInTheDocument()

    const row = toggle.closest('.min-h-\\[52px\\]') as HTMLElement | null
    expect(row).not.toBeNull()
    const testButton = within(row!).getByRole('button', { name: 'Test' })

    fireEvent.click(testButton)
    expect(completionSoundMock.previewCompletionSound).toHaveBeenCalledTimes(1)
    expect(toggle).not.toBeChecked()

    fireEvent.click(toggle)
    expect(toggle).toBeChecked()
    expect(localStorage.getItem(COMPLETION_SOUND_STORAGE_KEY)).toBe('1')
    expect(screen.getByText(/Play a gentle chime when an agent finishes replying/)).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(localStorage.getItem(COMPLETION_SOUND_STORAGE_KEY)).toBe('0')
  })

  it('starts phone onboarding with Cloudflare and keeps LAN advanced fields out of the first step', async () => {
    useSettingsStore.setState({ h5Access: { enabled: true, token: 'onboarding-fixture-token', tokenPreview: 'onboarding…token', allowedOrigins: [], publicBaseUrl: 'http://192.168.1.10:3456', fixedPort: null, disconnectGraceSeconds: 30 } })
    useUIStore.setState({ activeSettingsTab: 'h5Access' })
    render(<Settings />)
    expect(screen.getByRole('tab', { name: 'Away from home' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: 'Same Wi-Fi' }))
    expect(screen.getByLabelText('Fixed port')).not.toBeVisible()
    expect(await screen.findByAltText('H5 access QR code')).toBeVisible()
    expect(screen.getByText('onboarding…token')).not.toBeVisible()
    fireEvent.click(screen.getByText('Advanced connection settings'))
    expect(screen.getByLabelText('Fixed port')).toBeVisible()
    fireEvent.click(screen.getByRole('tab', { name: 'Away from home' }))
    expect(screen.getByLabelText('Fixed port')).not.toBeVisible()
    fireEvent.click(screen.getByRole('tab', { name: 'Same Wi-Fi' }))
    expect(screen.getByLabelText('Fixed port')).toBeVisible()
  })

  it('moves H5 access out of General into its own Settings tab', () => {
    render(<Settings />)

    fireEvent.click(screen.getByText('General'))
    expect(screen.queryByRole('region', { name: 'Phone connection' })).not.toBeInTheDocument()

    const generalTab = screen.getByRole('button', { name: 'General' })
    const h5Tab = screen.getByRole('button', { name: 'Phone connection' })
    expect((generalTab.compareDocumentPosition(h5Tab) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true)
    fireEvent.click(h5Tab)

    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    expect(within(section).getByLabelText('Enable local connection')).not.toBeChecked()
    expect(within(section).getByText('Disabled')).toBeInTheDocument()
    expect(within(section).queryByText('Token preview')).not.toBeInTheDocument()
    expect(within(section).queryByRole('button', { name: 'Regenerate token' })).not.toBeInTheDocument()
    expect(within(section).queryByLabelText('Allowed origins')).not.toBeInTheDocument()
  })

  it('confirms the LAN risk before enabling H5 access and renders a token QR link', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: false,
        token: null,
        tokenPreview: null,
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:3456',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))

    fireEvent.click(within(section).getByLabelText('Enable local connection'))
    const dialog = screen.getByRole('dialog', { name: 'Enable local connection?' })
    expect(within(dialog).getByText(/Anyone with the connection QR code or link/i)).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Enable local connection' }))
    })

    expect(useSettingsStore.getState().enableH5Access).toHaveBeenCalledTimes(1)
    expect(await within(section).findByAltText('H5 access QR code')).toBeInTheDocument()
    expect(within(section).getByText('http://192.168.0.102:3456/?serverUrl=http%3A%2F%2F192.168.0.102%3A3456&h5Token=h5_default_generated_token')).toBeInTheDocument()
  })

  it('copies the QR launch URL with the generated H5 token', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: false,
        token: null,
        tokenPreview: null,
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:3456',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.click(within(section).getByLabelText('Enable local connection'))

    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Enable local connection?' })).getByRole('button', { name: 'Enable local connection' }))
    })

    await within(section).findByAltText('H5 access QR code')
    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Copy QR link' }))
    })

    expect(clipboardMock.copyTextToClipboard).toHaveBeenCalledWith(
      'http://192.168.0.102:3456/?serverUrl=http%3A%2F%2F192.168.0.102%3A3456&h5Token=h5_default_generated_token',
    )
    expect(useUIStore.getState().toasts[useUIStore.getState().toasts.length - 1]).toMatchObject({
      type: 'success',
      message: 'QR link copied.',
    })
  })

  it('guides enabled H5 users to generate a token before the QR code exists', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: null,
        tokenPreview: 'h5oldtok',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:3456',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))

    expect(within(section).getByText('Generate a token to create the QR code.')).toBeInTheDocument()
    expect(within(section).getByText('Click Generate token to create a QR link that can be scanned.')).toBeInTheDocument()
    expect(within(section).queryByAltText('H5 access QR code')).not.toBeInTheDocument()

    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Generate token' }))
    })

    expect(useSettingsStore.getState().regenerateH5AccessToken).toHaveBeenCalledTimes(1)
    expect(await within(section).findByAltText('H5 access QR code')).toBeInTheDocument()
  })

  it('renders the QR code and token from persisted settings without any action (issue #767)', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: 'h5_persisted_token',
        tokenPreview: 'h5_pers...oken',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:3456',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))

    // No enable/regenerate click this session: everything comes from the
    // persisted token, so a desktop restart no longer loses the QR code.
    expect(await within(section).findByAltText('H5 access QR code')).toBeInTheDocument()
    expect(within(section).getByText('http://192.168.0.102:3456/?serverUrl=http%3A%2F%2F192.168.0.102%3A3456&h5Token=h5_persisted_token')).toBeInTheDocument()

    fireEvent.click(within(section).getByRole('button', { name: 'Show token' }))
    expect(within(section).getByText('h5_persisted_token')).toBeInTheDocument()
  })

  it('saves a fixed port together with the host', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: 'h5_persisted_token',
        tokenPreview: 'h5_pers...oken',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:54064',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.change(within(section).getByLabelText('Fixed port'), {
      target: { value: '28670' },
    })

    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Save H5 settings' }))
    })

    expect(useSettingsStore.getState().updateH5AccessSettings).toHaveBeenCalledWith({
      publicBaseUrl: 'http://192.168.0.102:54064',
      fixedPort: 28670,
      disconnectGraceSeconds: null,
    })
  })

  it('rejects an out-of-range fixed port before saving', () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: 'h5_persisted_token',
        tokenPreview: 'h5_pers...oken',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:54064',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.change(within(section).getByLabelText('Fixed port'), {
      target: { value: '99' },
    })

    expect(within(section).getByText('Port must be a browser-safe integer between 1024 and 65535.')).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: 'Save H5 settings' })).toBeDisabled()
    expect(useSettingsStore.getState().updateH5AccessSettings).not.toHaveBeenCalled()
  })

  it('rejects a browser-blocked fixed port before saving', () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: 'h5_persisted_token',
        tokenPreview: 'h5_pers...oken',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:54064',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.change(within(section).getByLabelText('Fixed port'), {
      target: { value: '5061' },
    })

    expect(within(section).getByRole('button', { name: 'Save H5 settings' })).toBeDisabled()
    expect(useSettingsStore.getState().updateH5AccessSettings).not.toHaveBeenCalled()
  })

  it('saves a custom disconnect grace period (issue #764)', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: 'h5_persisted_token',
        tokenPreview: 'h5_pers...oken',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:54064',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.change(within(section).getByLabelText('Disconnect grace (sec)'), {
      target: { value: '600' },
    })

    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Save H5 settings' }))
    })

    expect(useSettingsStore.getState().updateH5AccessSettings).toHaveBeenCalledWith({
      publicBaseUrl: 'http://192.168.0.102:54064',
      fixedPort: null,
      disconnectGraceSeconds: 600,
    })
  })

  it('rejects an out-of-range disconnect grace period before saving', () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: 'h5_persisted_token',
        tokenPreview: 'h5_pers...oken',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:54064',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.change(within(section).getByLabelText('Disconnect grace (sec)'), {
      target: { value: '2' },
    })

    expect(within(section).getByText('Must be an integer between 5 and 86400 seconds.')).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: 'Save H5 settings' })).toBeDisabled()
    expect(useSettingsStore.getState().updateH5AccessSettings).not.toHaveBeenCalled()
  })

  it('shows a restart note while the saved fixed port is not active yet', () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: 'h5_persisted_token',
        tokenPreview: 'h5_pers...oken',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:54064',
        fixedPort: 28670,
        disconnectGraceSeconds: null,
      },
      h5AccessDiagnostics: {
        storedHostStaleness: 'ok',
        storedPublicBaseUrl: 'http://192.168.0.102:54064',
        effectivePublicBaseUrl: 'http://192.168.0.102:54064',
        suggestedHost: null,
        localInterfaceHosts: ['192.168.0.102'],
        activePort: 54064,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))

    const note = within(section).getByTestId('h5-access-fixed-port-restart-note')
    expect(note.textContent).toContain('28670')
    expect(note.textContent).toContain('54064')
  })

  it('shows the generated H5 token as a fallback when requested', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: false,
        token: null,
        tokenPreview: null,
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.102:3456',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.click(within(section).getByLabelText('Enable local connection'))

    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Enable local connection?' })).getByRole('button', { name: 'Enable local connection' }))
    })

    fireEvent.click(within(section).getByRole('button', { name: 'Show token' }))

    expect(within(section).getByText('h5_default_generated_token')).toBeInTheDocument()
  })

  it('copies the H5 URL when available', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: null,
        tokenPreview: 'h5url123',
        allowedOrigins: ['https://phone.example'],
        publicBaseUrl: 'https://phone.example/app',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))
    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))

    expect(within(section).getByLabelText('Access host / IP')).toHaveValue('https://phone.example/app')
    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Copy H5 URL' }))
    })

    expect(clipboardMock.copyTextToClipboard).toHaveBeenCalledWith('https://phone.example/app')
    expect(useUIStore.getState().toasts[useUIStore.getState().toasts.length - 1]).toMatchObject({
      type: 'success',
      message: 'H5 URL copied.',
    })
  })

  it('shows the H5-specific store error when the H5 settings load failed', () => {
    useSettingsStore.setState({ h5AccessError: 'H5 unavailable' })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))

    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    expect(within(section).getByText('H5 unavailable')).toBeInTheDocument()
  })

  it('updates H5 host by reusing the current service port', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: null,
        tokenPreview: 'h5a1b2c3',
        allowedOrigins: [],
        publicBaseUrl: 'http://172.20.16.1:54064',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))

    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    expect(within(section).getByLabelText('Current port')).toHaveValue('54064')
    fireEvent.change(within(section).getByLabelText('Access host / IP'), {
      target: { value: '192.168.1.100' },
    })

    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Save H5 settings' }))
    })

    expect(useSettingsStore.getState().updateH5AccessSettings).toHaveBeenCalledWith({
      publicBaseUrl: 'http://192.168.1.100:54064',
      fixedPort: null,
      disconnectGraceSeconds: null,
    })
  })

  it('still accepts a full H5 public URL for reverse proxy setups', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: false,
        token: null,
        tokenPreview: 'h5a1b2c3',
        allowedOrigins: ['https://old.example'],
        publicBaseUrl: null,
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
    })
    render(<Settings />)

    fireEvent.click(screen.getByText('Phone connection'))

    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.change(within(section).getByLabelText('Access host / IP'), {
      target: { value: 'https://phone.example/app' },
    })

    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Save H5 settings' }))
    })

    expect(useSettingsStore.getState().updateH5AccessSettings).toHaveBeenCalledWith({
      publicBaseUrl: 'https://phone.example/app',
      fixedPort: null,
      disconnectGraceSeconds: null,
    })
  })

  it('shows the stale-host banner and a one-click switch when the saved H5 host is unreachable', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: null,
        tokenPreview: 'h5a1b2c3',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.1.207:55379',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
      h5AccessDiagnostics: {
        storedHostStaleness: 'unreachable',
        storedPublicBaseUrl: 'http://192.168.1.207:55379',
        effectivePublicBaseUrl: 'http://192.168.0.105:55379',
        suggestedHost: '192.168.0.105',
        localInterfaceHosts: ['192.168.0.105'],
      },
    })
    render(<Settings />)
    fireEvent.click(screen.getByText('Phone connection'))

    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    const banner = within(section).getByTestId('h5-access-stale-host-banner')
    expect(banner).toBeInTheDocument()
    expect(banner.textContent).toContain('192.168.1.207')
    expect(within(section).queryByTestId('h5-access-proxy-note')).toBeNull()

    await act(async () => {
      fireEvent.click(within(section).getByTestId('h5-access-stale-host-apply'))
    })

    expect(useSettingsStore.getState().updateH5AccessSettings).toHaveBeenCalledWith({
      publicBaseUrl: 'http://192.168.0.105:55379',
    })
  })

  it('shows the proxy note when the saved H5 URL is a reverse proxy', () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: null,
        tokenPreview: 'h5a1b2c3',
        allowedOrigins: [],
        publicBaseUrl: 'https://h5.mydomain.com',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
      h5AccessDiagnostics: {
        storedHostStaleness: 'proxy',
        storedPublicBaseUrl: 'https://h5.mydomain.com',
        effectivePublicBaseUrl: 'https://h5.mydomain.com',
        suggestedHost: '192.168.0.105',
        localInterfaceHosts: ['192.168.0.105'],
      },
    })
    render(<Settings />)
    fireEvent.click(screen.getByText('Phone connection'))

    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    expect(within(section).getByTestId('h5-access-proxy-note')).toBeInTheDocument()
    expect(within(section).queryByTestId('h5-access-stale-host-banner')).toBeNull()
  })

  it('shows the friendly backend reason when saving an H5 host that is not on any local interface', async () => {
    useSettingsStore.setState({
      h5Access: {
        enabled: true,
        token: null,
        tokenPreview: 'h5a1b2c3',
        allowedOrigins: [],
        publicBaseUrl: 'http://192.168.0.105:55379',
        fixedPort: null,
        disconnectGraceSeconds: null,
      },
      h5AccessDiagnostics: {
        storedHostStaleness: 'ok',
        storedPublicBaseUrl: 'http://192.168.0.105:55379',
        effectivePublicBaseUrl: 'http://192.168.0.105:55379',
        suggestedHost: '192.168.0.105',
        localInterfaceHosts: ['192.168.0.105'],
      },
      updateH5AccessSettings: vi.fn().mockImplementation(async () => {
        useSettingsStore.setState({
          h5AccessError: 'H5 host 10.255.255.254 is not bound to any local network interface on this machine. Available LAN IPv4: 192.168.0.105',
        })
        throw new Error('rejected')
      }),
    })
    render(<Settings />)
    fireEvent.click(screen.getByText('Phone connection'))

    const section = screen.getByRole('region', { name: 'Phone connection' })
    fireEvent.click(within(section).getByRole('tab', { name: 'Same Wi-Fi' }))
    fireEvent.click(within(section).getByText('Advanced connection settings'))
    fireEvent.change(within(section).getByLabelText('Access host / IP'), {
      target: { value: '10.255.255.254' },
    })
    await act(async () => {
      fireEvent.click(within(section).getByRole('button', { name: 'Save H5 settings' }))
    })

    expect(within(section).getByText(/10\.255\.255\.254/)).toBeInTheDocument()
  })

  it('saves WebSearch fallback provider settings', () => {
    render(<Settings />)

    openGeneralCategory('Network & Data')

    fireEvent.click(screen.getByRole('radio', { name: 'Tavily' }))
    fireEvent.change(screen.getByLabelText('Tavily API key'), {
      target: { value: 'tvly-test-key' },
    })
    const webSearchSection = screen.getByRole('heading', { name: 'WebSearch' })
      .closest('section') as HTMLElement
    fireEvent.click(within(webSearchSection).getByRole('button', { name: 'Save' }))

    expect(useSettingsStore.getState().setWebSearch).toHaveBeenCalledWith({
      mode: 'tavily',
      tavilyApiKey: 'tvly-test-key',
      braveApiKey: '',
    })
  })

  it('saves the independent DeepSeek search key without changing other search keys', () => {
    useSettingsStore.setState({
      webSearch: { mode: 'auto', tavilyApiKey: 'tvly-existing', braveApiKey: 'brave-existing' },
    })
    render(<Settings />)
    openGeneralCategory('Network & Data')
    expect(screen.getByRole('radio', { name: 'Model native' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: 'DeepSeek' }))
    const keyInput = screen.getByLabelText('DeepSeek API key')
    expect(keyInput).toHaveValue('')
    expect(keyInput).toHaveAttribute('type', 'password')
    fireEvent.change(keyInput, { target: { value: 'sk-deepseek-fixture' } })
    const section = screen.getByRole('heading', { name: 'WebSearch' }).closest('section') as HTMLElement
    fireEvent.click(within(section).getByRole('button', { name: 'Save' }))
    expect(useSettingsStore.getState().setWebSearch).toHaveBeenCalledWith({
      mode: 'deepseek',
      tavilyApiKey: 'tvly-existing',
      braveApiKey: 'brave-existing',
      deepseekApiKey: 'sk-deepseek-fixture',
    })
  })

  it('links to WebSearch provider API key dashboards', () => {
    render(<Settings />)

    openGeneralCategory('Network & Data')

    expect(screen.getByRole('link', { name: 'Get DeepSeek API key' })).toHaveAttribute(
      'href',
      'https://platform.deepseek.com/api_keys',
    )
    expect(screen.getByRole('link', { name: 'Get Tavily API key' })).toHaveAttribute(
      'href',
      'https://app.tavily.com/home',
    )
    expect(screen.getByRole('link', { name: 'Get Brave Search API key' })).toHaveAttribute(
      'href',
      'https://api-dashboard.search.brave.com/app/keys',
    )
  })

  it('keeps extension tabs available alongside the terminal tab', () => {
    render(<Settings />)

    expect(screen.queryByText('Install')).not.toBeInTheDocument()
    expect(screen.getByText('Terminal')).toBeInTheDocument()
    expect(screen.getByText('MCP')).toBeInTheDocument()
    expect(screen.getByText('Plugins')).toBeInTheDocument()
  })

  it('warns when the user settings contain only a proxy-managed placeholder', async () => {
    useSettingsStore.setState({ proxyManagedSettingsWarning: true })

    render(<Settings />)
    fireEvent.click(screen.getByRole('button', { name: 'General' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your user settings contain only a PROXY_MANAGED proxy placeholder',
    )
  })
})

describe('Settings > Providers tab', () => {
  beforeEach(() => {
    MOCK_DELETE_PROVIDER.mockReset()
    MOCK_GET_SETTINGS.mockResolvedValue({})
    MOCK_UPDATE_SETTINGS.mockResolvedValue({})
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: null, toasts: [] })
    useSettingsStore.setState({
      locale: 'en',
      fetchAll: vi.fn().mockResolvedValue(undefined),
    })
    providerStoreState.providers = [
      {
        id: 'provider-1',
        name: 'MiniMax-M2.7-highspeed(openai)',
        presetId: 'custom',
        apiKey: '***',
        baseUrl: 'https://api.minimaxi.com',
        apiFormat: 'openai_chat',
        models: {
          main: 'MiniMax-M2.7-highspeed',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        notes: '',
      },
    ]
    providerStoreState.providerOrder = ['provider-1', 'claude-official', 'openai-official', 'grok-official']
    providerStoreState.activeId = null
    providerStoreState.hasLoadedProviders = true
  })

  it('outlines the default provider in terracotta rather than the focus color', () => {
    providerStoreState.activeId = 'provider-1'
    render(<Settings />)

    const card = screen.getByTestId('provider-provider-1')
    // A crisp terracotta-tinted hairline on the V6C glass card (no outer
    // colored glow, and not the focus border which collided with the focus ring).
    expect(card.className).toContain('v6c-glass-card')
    expect(card.className).toContain('border-[var(--color-primary-fixed-dim)]')
    expect(card.className).not.toContain('shadow-[0_0_0_3px_var(--color-brand-soft)]')
    expect(card.className).not.toContain('border-[var(--color-border-focus)]')
    // Only the default card carries the accent.
    fireEvent.click(screen.getByRole('tab', { name: /Official sign-in/ }))
    const other = screen.getByTestId('claude-official-provider')
    expect(other.className).not.toContain('border-[var(--color-primary-fixed-dim)]')
  })

  it('does not query official OAuth status before providers finish loading', () => {
    providerStoreState.providers = []
    providerStoreState.activeId = null
    providerStoreState.hasLoadedProviders = false

    render(<Settings />)

    expect(screen.queryByTestId('claude-official-login')).not.toBeInTheDocument()
  })

  it('does not query ChatGPT OAuth status before providers finish loading', () => {
    providerStoreState.providers = []
    providerStoreState.activeId = 'openai-official'
    providerStoreState.hasLoadedProviders = false

    render(<Settings />)

    expect(screen.queryByTestId('chatgpt-official-login')).not.toBeInTheDocument()
  })

  it('shows official OAuth status only after official provider is confirmed active', () => {
    providerStoreState.providers = []
    providerStoreState.activeId = null
    providerStoreState.hasLoadedProviders = true

    render(<Settings />)
    // A fresh install opens on API Key; Claude Official is only the fallback default.
    expect(screen.queryByTestId('claude-official-login')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: /Official sign-in/ }))

    expect(screen.getByTestId('claude-official-login')).toBeInTheDocument()
    expect(screen.getByTestId('official-usage-toolbar')).toBeInTheDocument()
  })

  it('shows ChatGPT Official as the active built-in provider', () => {
    providerStoreState.providers = []
    providerStoreState.activeId = 'openai-official'
    providerStoreState.hasLoadedProviders = true

    render(<Settings />)

    const openAIProvider = screen.getByTestId('openai-official-provider')
    expect(within(openAIProvider).getByText('ChatGPT Official')).toBeInTheDocument()
    expect(within(openAIProvider).getByText('Default')).toBeInTheDocument()
    expect(screen.getByTestId('chatgpt-official-login')).toBeInTheDocument()
    expect(screen.queryByTestId('claude-official-login')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('claude-official-provider')).getByTestId('official-plan-usage-claude-official')).toBeInTheDocument()
  })

  it('shows Grok Official as the active built-in provider', () => {
    providerStoreState.providers = []
    providerStoreState.activeId = 'grok-official'

    render(<Settings />)

    const provider = screen.getByTestId('grok-official-provider')
    expect(within(provider).getByText('Grok Official')).toBeInTheDocument()
    expect(within(provider).getByText('Default')).toBeInTheDocument()
    expect(screen.getByTestId('grok-official-login')).toBeInTheDocument()
  })

  const sortableRows = () => screen.getAllByRole('button', { name: 'Drag to reorder' })
    .map((handle) => handle.closest('[data-testid]')?.getAttribute('data-testid'))

  it('renders each tab in the stored sortable order', () => {
    providerStoreState.providerOrder = ['provider-1', 'openai-official', 'claude-official']

    render(<Settings />)

    expect(sortableRows()).toEqual(['provider-provider-1'])
    fireEvent.click(screen.getByRole('tab', { name: /Official sign-in/ }))
    expect(sortableRows()).toEqual([
      'openai-official-provider',
      'claude-official-provider',
      'grok-official-provider',
      'deepseek-account-provider',
    ])
  })

  it('falls back to the default provider order when stored order is missing', () => {
    providerStoreState.providerOrder = undefined as unknown as string[]

    render(<Settings />)

    expect(sortableRows()).toEqual(['provider-provider-1'])
    fireEvent.click(screen.getByRole('tab', { name: /Official sign-in/ }))
    expect(sortableRows()).toEqual([
      'claude-official-provider',
      'openai-official-provider',
      'grok-official-provider',
      'deepseek-account-provider',
    ])
  })

  it('requires confirmation before deleting a provider', async () => {
    render(<Settings />)

    await act(async () => {
      fireEvent.click(screen.getAllByText('Delete')[0]!)
      await Promise.resolve()
    })

    expect(MOCK_DELETE_PROVIDER).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText('Delete model configuration "MiniMax-M2.7-highspeed(openai)"? This cannot be undone.')).toBeInTheDocument()

    const dialog = screen.getByRole('dialog')
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
      await Promise.resolve()
    })

    expect(MOCK_DELETE_PROVIDER).toHaveBeenCalledWith('provider-1')
  })

  it.each([
    ['zh', '模型配置', '添加模型', '配置名称'],
    ['zh-TW', '模型設定', '新增模型', '設定名稱'],
    ['en', 'Model Settings', 'Add Model', 'Configuration name'],
    ['jp', 'モデル設定', 'モデルを追加', '設定名'],
    ['kr', '모델 설정', '모델 추가', '설정 이름'],
  ] as const)('uses model terminology throughout settings in %s', (locale, menu, add, name) => {
    useSettingsStore.setState({ locale })
    render(<Settings />)

    expect(screen.getByRole('button', { name: new RegExp(menu) })).toBeInTheDocument()
    // The pane is titled with the rail label itself, so the two never disagree.
    expect(screen.getByRole('heading', { level: 2, name: menu })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: new RegExp(add) }))

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: add })).toBeInTheDocument()
    expect(within(dialog).getByLabelText(new RegExp(name))).toBeInTheDocument()
  })

  it('keeps custom provider creation available when presets are unavailable', async () => {
    providerStoreState.presets = []

    render(<Settings />)

    const addButton = screen.getByRole('button', { name: /Add Model/i })
    expect(addButton).toBeEnabled()

    fireEvent.click(addButton)

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByLabelText(/Name/i)).toHaveValue('Custom API')
    expect(within(dialog).getByRole('textbox', { name: /Base URL/i })).toBeEnabled()

    const baseUrlInfo = within(dialog).getByRole('button', { name: 'Base URL help' })
    fireEvent.mouseEnter(baseUrlInfo)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Enter the endpoint before /v1. The remaining path is added automatically.')
  })

  it.each(['resolves', 'rejects'] as const)(
    'keeps the selected regional endpoint when settings loading %s late',
    async (outcome) => {
      let settleSettings: (() => void) | undefined
      MOCK_GET_SETTINGS.mockImplementationOnce(() => new Promise((resolve, reject) => {
        settleSettings = () => outcome === 'resolves'
          ? resolve({})
          : reject(new Error('settings unavailable'))
      }))
      providerStoreState.presets = [ZHIPU_REGIONAL_PRESET]

      render(<Settings />)
      fireEvent.click(screen.getByRole('button', { name: /Add Model/i }))

      const dialog = screen.getByRole('dialog')
      await waitFor(() => expect(settleSettings).toBeTypeOf('function'))
      expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
      const regionTrigger = within(dialog).getByRole('button', { name: /China mainland/ })
      const baseUrlInput = within(dialog).getByRole('textbox', { name: /Base URL/i })
      expect(baseUrlInput).toHaveValue('https://open.bigmodel.cn/api/anthropic')
      expect(within(dialog).getByRole('button', { name: /Get API Key/i })).toBeInTheDocument()
      expect(within(dialog).getByRole('button', { name: 'Mainland China promotion' })).toBeInTheDocument()

      fireEvent.click(regionTrigger)
      fireEvent.click(within(dialog).getByRole('option', { name: /Global/ }))

      expect(baseUrlInput).toHaveValue('https://api.z.ai/api/anthropic')
      expect(within(dialog).queryByRole('button', { name: /Get API Key/i })).not.toBeInTheDocument()
      expect(within(dialog).queryByText('Mainland China promotion')).not.toBeInTheDocument()
      await act(async () => settleSettings?.())
      await waitFor(() => {
        expect(dialog.querySelector('textarea')?.value).toContain(
          '"ANTHROPIC_BASE_URL": "https://api.z.ai/api/anthropic"',
        )
      })
    },
  )

  it('preserves pasted regional settings when the initial settings load finishes late', async () => {
    let resolveSettings: (() => void) | undefined
    MOCK_GET_SETTINGS.mockImplementationOnce(() => new Promise((resolve) => {
      resolveSettings = () => resolve({ fromDisk: true })
    }))
    providerStoreState.presets = [ZHIPU_REGIONAL_PRESET]

    render(<Settings />)
    fireEvent.click(screen.getByRole('button', { name: /Add Model/i }))

    const dialog = screen.getByRole('dialog')
    await waitFor(() => expect(resolveSettings).toBeTypeOf('function'))
    const settingsTextarea = dialog.querySelector('textarea') as HTMLTextAreaElement
    fireEvent.change(settingsTextarea, {
      target: {
        value: JSON.stringify({
          customSetting: 'keep-me',
          env: {
            ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
            ANTHROPIC_MODEL: 'glm-global',
          },
        }),
      },
    })

    expect(within(dialog).getByRole('button', { name: /Global/ })).toBeInTheDocument()
    expect(within(dialog).getByRole('textbox', { name: /Base URL/i })).toHaveValue('https://api.z.ai/api/anthropic')
    await act(async () => resolveSettings?.())
    await waitFor(() => {
      expect(JSON.parse(settingsTextarea.value)).toMatchObject({
        customSetting: 'keep-me',
        env: {
          ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
          ANTHROPIC_MODEL: 'glm-global',
        },
      })
    })
  })

  it('uses the shared dropdown for API format in the provider form', () => {
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'custom-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model/i }))

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: /Anthropic Messages \(native\)/i }))
    fireEvent.click(within(dialog).getByRole('option', { name: /OpenAI Responses API \(proxy\)/i }))

    // The panel is closed now; this finds the trigger, which reflects the pick.
    expect(within(dialog).getByRole('button', { name: /OpenAI Responses API \(proxy\)/i })).toBeInTheDocument()
    expect(within(dialog).getByText('Requests will be translated via the local proxy')).toBeInTheDocument()
  })

  it('uses the proxy in settings JSON and connection tests when nested tool media is unsupported', async () => {
    providerStoreState.testConfig = vi.fn().mockResolvedValue({
      connectivity: { success: true, latencyMs: 1 },
      proxy: { success: true, latencyMs: 1 },
    })
    providerStoreState.presets = [{
      id: 'custom',
      name: 'Custom',
      baseUrl: 'https://api.example.com/anthropic',
      apiFormat: 'anthropic',
      defaultModels: {
        main: 'model-main',
        haiku: '',
        sonnet: '',
        opus: '',
      },
      needsApiKey: true,
      websiteUrl: '',
    }]

    render(<Settings />)
    fireEvent.click(screen.getByRole('button', { name: /Add Model/i }))

    const dialog = screen.getByRole('dialog')
    const mediaSupport = within(dialog).getByRole('checkbox', { name: 'Preserve nested tool result media' })
    expect(mediaSupport).toBeChecked()
    fireEvent.click(mediaSupport)

    const settingsTextarea = await waitFor(() => {
      const textarea = dialog.querySelector('textarea') as HTMLTextAreaElement
      const settings = JSON.parse(textarea.value) as {
        env?: {
          ANTHROPIC_API_KEY?: string
          ANTHROPIC_AUTH_TOKEN?: string
          ANTHROPIC_BASE_URL?: string
        }
      }
      expect(settings.env?.ANTHROPIC_BASE_URL).toMatch(/\/proxy$/)
      expect(settings.env?.ANTHROPIC_API_KEY).toBe('proxy-managed')
      expect(settings.env?.ANTHROPIC_AUTH_TOKEN).toBeUndefined()
      return textarea
    })
    expect(settingsTextarea.value).not.toContain('"ANTHROPIC_BASE_URL": "https://api.example.com/anthropic"')

    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Test Connection/i }))

    await waitFor(() => {
      expect(providerStoreState.testConfig).toHaveBeenCalledWith(expect.objectContaining({
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        supportsNestedToolResultMedia: false,
      }))
    })
  })

  it('localizes the main model placeholder in the provider form', () => {
    useSettingsStore.setState({ locale: 'zh' })
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: '',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /添加模型/i }))

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByPlaceholderText('例如： deepseek-v4-flash')).toBeInTheDocument()
    expect(within(dialog).getByText('要填写 API Key 才能获取模型列表')).toBeInTheDocument()
    expect(within(dialog).queryByPlaceholderText('e.g. deepseek-v4-flash')).not.toBeInTheDocument()
  })

  it('normalizes blank model mappings to the main model when saving a provider', async () => {
    providerStoreState.createProvider = vi.fn().mockResolvedValue({
      id: 'provider-new',
      presetId: 'custom',
      name: 'Custom',
      apiKey: 'sk-test',
      baseUrl: 'https://api.example.com/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'gpt-5.5',
        haiku: 'gpt-5.5',
        sonnet: 'gpt-5.5',
        opus: 'gpt-5.5',
      },
    })
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: '',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model|添加模型/i }))
    const dialog = screen.getByRole('dialog')
    await waitFor(() => {
      const settingsTextarea = dialog.querySelector('textarea')
      expect(settingsTextarea?.value).toContain('"ANTHROPIC_MODEL"')
    })
    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.change(within(dialog).getByLabelText(/Main Model|主模型/i), { target: { value: 'gpt-5.5' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add|保存|添加/i }))

    await waitFor(() => {
      expect(providerStoreState.createProvider).toHaveBeenCalledWith(expect.objectContaining({
        models: {
          main: 'gpt-5.5',
          haiku: 'gpt-5.5',
          sonnet: 'gpt-5.5',
          opus: 'gpt-5.5',
        },
      }))
    })
  })

  it('uses request model env instead of cc-switch display model names when testing pasted settings JSON', async () => {
    providerStoreState.testConfig = vi.fn().mockResolvedValue({
      connectivity: {
        success: false,
        latencyMs: 3,
        error: '未配置供应商',
        modelUsed: 'claude-sonnet-4-6',
        httpStatus: 503,
      },
    })
    providerStoreState.presets = [
      {
        id: 'deepseek',
        name: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'deepseek-v4-pro',
          haiku: 'deepseek-v4-flash',
          sonnet: 'deepseek-v4-pro',
          opus: 'deepseek-v4-pro',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: '',
        apiFormat: 'anthropic',
        defaultModels: {
          main: '',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model|添加模型/i }))
    const dialog = screen.getByRole('dialog')
    const settingsTextarea = await waitFor(() => {
      const textarea = dialog.querySelector('textarea')
      expect(textarea?.value).toContain('"ANTHROPIC_MODEL"')
      return textarea as HTMLTextAreaElement
    })

    fireEvent.change(settingsTextarea, {
      target: {
        value: JSON.stringify({
          env: {
            ANTHROPIC_API_KEY: 'PROXY_MANAGED',
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:15721',
            ANTHROPIC_DEFAULT_FABLE_MODEL: 'Qwen3Coder',
            ANTHROPIC_DEFAULT_HAIKU_MODEL: 'claude-haiku-4-5',
            ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME: 'Qwen3Coder',
            ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-opus-4-8',
            ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'Qwen3Coder',
            ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-6',
            ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'Qwen3Coder',
          },
        }, null, 2),
      },
    })

    await waitFor(() => {
      expect(within(dialog).getByLabelText(/Main Model|主模型/i)).toHaveValue('claude-sonnet-4-6')
      expect(within(dialog).getByLabelText(/Haiku Model/i)).toHaveValue('claude-haiku-4-5')
      expect(within(dialog).getByLabelText(/Opus Model/i)).toHaveValue('claude-opus-4-8')
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Test Connection/i }))

    await waitFor(() => {
      expect(providerStoreState.testConfig).toHaveBeenCalledWith(expect.objectContaining({
        baseUrl: 'http://127.0.0.1:15721',
        apiKey: 'PROXY_MANAGED',
        modelId: 'claude-sonnet-4-6',
        authStrategy: 'api_key',
        apiFormat: 'anthropic',
      }))
    })
    expect(providerStoreState.testConfig).not.toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'Qwen3Coder',
    }))
    expect(providerStoreState.testConfig).not.toHaveBeenCalledWith(expect.objectContaining({
      modelId: 'deepseek-v4-pro',
    }))

    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add|保存|添加/i }))

    await waitFor(() => {
      expect(providerStoreState.createProvider).toHaveBeenCalledWith(expect.objectContaining({
        models: expect.objectContaining({
          fable: 'Qwen3Coder',
          main: 'claude-sonnet-4-6',
          haiku: 'claude-haiku-4-5',
          sonnet: 'claude-sonnet-4-6',
          opus: 'claude-opus-4-8',
        }),
      }))
    })
  })

  it('keeps the provider form locked while save is in flight', async () => {
    let resolveCreate!: (provider: SavedProvider) => void
    providerStoreState.createProvider = vi.fn().mockImplementation(() => new Promise<SavedProvider>((resolve) => {
      resolveCreate = resolve
    }))
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'custom-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model|添加模型/i }))
    const dialog = screen.getByRole('dialog')
    await waitFor(() => {
      const settingsTextarea = dialog.querySelector('textarea')
      expect(settingsTextarea?.value).toContain('"ANTHROPIC_MODEL"')
    })

    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add|保存|添加/i }))

    await waitFor(() => {
      expect(providerStoreState.createProvider).toHaveBeenCalledTimes(1)
    })

    const cancelButton = within(dialog).getByRole('button', { name: /Cancel|取消/i })
    expect(cancelButton).toBeDisabled()

    fireEvent.click(cancelButton)
    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add|保存|添加/i }))

    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(providerStoreState.createProvider).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveCreate({
        id: 'provider-new',
        presetId: 'custom',
        name: 'Custom',
        apiKey: 'sk-test',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        models: {
          main: 'custom-main',
          haiku: 'custom-main',
          sonnet: 'custom-main',
          opus: 'custom-main',
        },
      })
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('omits the session default model from a new provider settings JSON', async () => {
    MOCK_GET_SETTINGS.mockResolvedValue({
      model: 'grok-4.7',
      modelContext: '1m',
      futureSetting: true,
      env: { EXISTING_ENV: '1' },
    })
    providerStoreState.createProvider = vi.fn().mockResolvedValue({
      id: 'provider-new',
      presetId: 'custom',
      name: 'Custom',
      apiKey: 'sk-test',
      baseUrl: 'https://api.example.com/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'custom-main',
        haiku: 'custom-main',
        sonnet: 'custom-main',
        opus: 'custom-main',
      },
    })
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'custom-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)
    fireEvent.click(screen.getByRole('button', { name: /Add Model/i }))
    const dialog = screen.getByRole('dialog')
    const settingsTextarea = await waitFor(() => {
      const textarea = dialog.querySelector('textarea')
      expect(textarea?.value).toContain('"EXISTING_ENV"')
      return textarea as HTMLTextAreaElement
    })
    const displayed = JSON.parse(settingsTextarea.value) as Record<string, unknown>
    expect(displayed).not.toHaveProperty('model')
    expect(displayed).not.toHaveProperty('modelContext')
    expect(displayed).toMatchObject({ futureSetting: true })

    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add/i }))

    await waitFor(() => {
      expect(providerStoreState.createProvider).toHaveBeenCalled()
    })
    // A new provider is not the default yet, so its preview is not written over
    // the settings the current default's sessions read (#1806).
    expect(MOCK_UPDATE_SETTINGS).not.toHaveBeenCalled()
  })

  it('defaults Tool Search off and requires confirmation before persisting an explicit enable', async () => {
    MOCK_GET_SETTINGS.mockResolvedValue({ env: { EXISTING_ENV: '1' } })
    providerStoreState.createProvider = vi.fn().mockResolvedValue({
      id: 'provider-new',
      presetId: 'custom',
      name: 'Custom',
      apiKey: 'sk-test',
      baseUrl: 'https://api.example.com/anthropic',
      apiFormat: 'anthropic',
      toolSearchEnabled: true,
      models: {
        main: 'custom-main',
        haiku: 'custom-main',
        sonnet: 'custom-main',
        opus: 'custom-main',
      },
    })
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'custom-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model/i }))
    const dialog = screen.getByRole('dialog')
    const toolSearchCheckbox = within(dialog).getByRole('checkbox', { name: 'Enable Tool Search' })

    expect(toolSearchCheckbox).not.toBeChecked()
    await waitFor(() => {
      expect(within(dialog).getByDisplayValue((value) => (
        typeof value === 'string' && value.includes('"ENABLE_TOOL_SEARCH": "false"')
      ))).toBeInTheDocument()
    })

    fireEvent.click(toolSearchCheckbox)
    expect(toolSearchCheckbox).not.toBeChecked()

    const confirmDialog = screen.getByRole('dialog', { name: 'Enable Tool Search?' })
    expect(within(confirmDialog).getByText(/final LLM upstream or gateway explicitly supports/)).toBeInTheDocument()
    expect(within(confirmDialog).getByText(/may return HTTP 400/)).toBeInTheDocument()
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Enable anyway' }))

    expect(toolSearchCheckbox).toBeChecked()
    await waitFor(() => {
      expect(within(dialog).getByDisplayValue((value) => (
        typeof value === 'string' && value.includes('"ENABLE_TOOL_SEARCH": "true"')
      ))).toBeInTheDocument()
    })

    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add/i }))

    await waitFor(() => {
      expect(providerStoreState.createProvider).toHaveBeenCalledWith(expect.objectContaining({
        toolSearchEnabled: true,
      }))
    })
    // The flag is saved on the provider; the server writes ENABLE_TOOL_SEARCH
    // when it becomes the default, not when it is added (#1806).
    expect(MOCK_UPDATE_SETTINGS).not.toHaveBeenCalled()
  })

  it('defaults experimental beta headers on and persists a provider disable', async () => {
    MOCK_GET_SETTINGS.mockResolvedValue({ env: { EXISTING_ENV: '1' } })
    providerStoreState.createProvider = vi.fn().mockResolvedValue({
      id: 'provider-new',
      presetId: 'custom',
      name: 'Custom',
      apiKey: 'sk-test',
      baseUrl: 'https://api.example.com/anthropic',
      apiFormat: 'anthropic',
      disableExperimentalBetas: true,
      models: {
        main: 'custom-main',
        haiku: 'custom-main',
        sonnet: 'custom-main',
        opus: 'custom-main',
      },
    })
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'custom-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model/i }))
    const dialog = screen.getByRole('dialog')
    const disableBetasCheckbox = within(dialog).getByRole('checkbox', { name: 'Disable experimental beta headers' })
    fireEvent.focus(within(dialog).getByRole('button', { name: 'Disable experimental beta headers' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      /GPT and o-series models still receive the reasoning effort selected for the Session/i,
    )
    const settingsTextarea = await waitFor(() => {
      const textarea = dialog.querySelector('textarea')
      expect(textarea?.value).toContain('"ANTHROPIC_MODEL"')
      return textarea as HTMLTextAreaElement
    })

    expect(disableBetasCheckbox).not.toBeChecked()
    expect(settingsTextarea.value).not.toContain('CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS')

    fireEvent.click(disableBetasCheckbox)
    expect(disableBetasCheckbox).toBeChecked()
    await waitFor(() => {
      expect(settingsTextarea.value).toContain('"CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS": "1"')
    })

    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add/i }))

    await waitFor(() => {
      expect(providerStoreState.createProvider).toHaveBeenCalledWith(expect.objectContaining({
        disableExperimentalBetas: true,
      }))
    })
    // Saved on the provider; written to settings when it becomes the default (#1806).
    expect(MOCK_UPDATE_SETTINGS).not.toHaveBeenCalled()
  })

  it('saves 1M model declarations for the main and role mappings', async () => {
    providerStoreState.createProvider = vi.fn().mockResolvedValue({
      id: 'provider-new',
      presetId: 'custom',
      name: 'Custom',
      apiKey: 'sk-test',
      baseUrl: 'https://api.example.com/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'claude-sonnet-4-6',
        haiku: 'claude-haiku-4-5',
        sonnet: 'claude-sonnet-4-6',
        opus: 'claude-opus-4-7',
      },
      model1mSupport: {
        main: true,
        haiku: false,
        sonnet: true,
        opus: false,
      },
    })
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'claude-sonnet-4-6',
          haiku: 'claude-haiku-4-5',
          sonnet: 'claude-sonnet-4-6',
          opus: 'claude-opus-4-7',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model|添加模型/i }))
    const dialog = screen.getByRole('dialog')
    await waitFor(() => {
      const settingsTextarea = dialog.querySelector('textarea')
      expect(settingsTextarea?.value).toContain('"ANTHROPIC_MODEL"')
    })
    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /1M support: main/i }))
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /1M support: sonnet/i }))
    await waitFor(() => {
      const settingsTextarea = dialog.querySelector('textarea')
      expect(settingsTextarea?.value).toContain('"ANTHROPIC_MODEL": "claude-sonnet-4-6[1m]"')
      expect(settingsTextarea?.value).toContain('"ANTHROPIC_DEFAULT_SONNET_MODEL": "claude-sonnet-4-6[1m]"')
      expect(settingsTextarea?.value).toContain('"CLAUDE_CODE_MODEL_CONTEXT_WINDOWS"')
      expect(settingsTextarea?.value).toContain('\\"claude-sonnet-4-6\\":1000000')
    })
    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add|保存|添加/i }))

    await waitFor(() => {
      expect(providerStoreState.createProvider).toHaveBeenCalledWith(expect.objectContaining({
        model1mSupport: {
          main: true,
          fable: false,
          haiku: false,
          sonnet: true,
          opus: false,
        },
        modelContextWindows: {
          'claude-sonnet-4-6': 1000000,
        },
      }))
    })
    // The preview above shows the [1m] env the server writes once this provider
    // is the default; adding it leaves the current default's settings alone (#1806).
    expect(MOCK_UPDATE_SETTINGS).not.toHaveBeenCalled()
  })

  it('persists the Fable slot to its own env var with its own 1M marker', async () => {
    providerStoreState.createProvider = vi.fn().mockResolvedValue({
      id: 'provider-fable',
      presetId: 'custom',
      name: 'Custom',
      apiKey: 'sk-test',
      baseUrl: 'https://api.example.com/anthropic',
      apiFormat: 'anthropic',
      models: {
        main: 'claude-sonnet-4-6',
        fable: 'claude-fable-5',
        haiku: 'claude-sonnet-4-6',
        sonnet: 'claude-sonnet-4-6',
        opus: 'claude-sonnet-4-6',
      },
      model1mSupport: {
        main: false,
        fable: true,
        haiku: false,
        sonnet: false,
        opus: false,
      },
    })
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        // Fable must be settable from the form, not only by hand-editing
        // settings.json or importing a cc-switch profile.
        defaultModels: {
          main: 'claude-sonnet-4-6',
          fable: 'claude-fable-5',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model|添加模型/i }))
    const dialog = screen.getByRole('dialog')
    await waitFor(() => {
      const settingsTextarea = dialog.querySelector('textarea')
      expect(settingsTextarea?.value).toContain('"ANTHROPIC_MODEL"')
    })
    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })

    // The slot is editable from the form rather than being carried invisibly.
    // Queried by label because the input only takes the `combobox` role once a
    // model list has been fetched.
    const fableInput = within(dialog).getByLabelText(/Fable Model/i)
    expect(fableInput).toHaveValue('claude-fable-5')
    // Fable is the one slot that does not fall back to the main model, so it
    // must not advertise "Same as main" the way the tier slots do.
    expect(fableInput).toHaveAttribute('placeholder', 'Leave blank to let Claude Code choose')
    expect(within(dialog).getByLabelText(/Haiku Model/i))
      .toHaveAttribute('placeholder', 'Same as main')

    fireEvent.click(within(dialog).getByRole('checkbox', { name: /1M support: fable/i }))
    await waitFor(() => {
      expect(dialog.querySelector('textarea')?.value).toContain('"ANTHROPIC_DEFAULT_FABLE_MODEL": "claude-fable-5[1m]"')
    })
    fireEvent.click(within(dialog).getByRole('button', { name: /Save|Add|保存|添加/i }))

    await waitFor(() => {
      expect(providerStoreState.createProvider).toHaveBeenCalledWith(expect.objectContaining({
        models: expect.objectContaining({ fable: 'claude-fable-5' }),
        model1mSupport: expect.objectContaining({ fable: true }),
      }))
    })
    // The server writes ANTHROPIC_DEFAULT_FABLE_MODEL once this provider is the
    // default; adding it leaves the current default's settings alone (#1806).
    expect(MOCK_UPDATE_SETTINGS).not.toHaveBeenCalled()
  })

  it('hides the API key by default and reveals it from the eye button', () => {
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'custom-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model/i }))

    const dialog = screen.getByRole('dialog')
    const apiKeyInput = within(dialog).getByPlaceholderText('sk-...')

    expect(apiKeyInput).toHaveAttribute('type', 'password')

    fireEvent.click(within(dialog).getByRole('button', { name: 'Show API Key' }))

    expect(apiKeyInput).toHaveAttribute('type', 'text')
    expect(within(dialog).getByRole('button', { name: 'Hide API Key' })).toBeInTheDocument()
  })

  function setCustomPreset() {
    providerStoreState.presets = [
      {
        id: 'custom',
        name: 'Custom',
        baseUrl: 'https://api.example.com/anthropic',
        apiFormat: 'anthropic',
        defaultModels: {
          main: 'custom-main',
          haiku: '',
          sonnet: '',
          opus: '',
        },
        needsApiKey: true,
        websiteUrl: '',
      },
    ]
  }

  /** Opens the create form with a base URL and key already filled in. */
  async function openProviderForm() {
    setCustomPreset()

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model|添加模型/i }))
    const dialog = screen.getByRole('dialog')
    await waitFor(() => {
      expect(dialog.querySelector('textarea')?.value).toContain('"ANTHROPIC_MODEL"')
    })
    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })
    return dialog
  }

  async function openProviderFormWithModels(result: ProviderModelsResult) {
    providerStoreState.fetchModels = vi.fn().mockResolvedValue(result)
    return openProviderForm()
  }

  it('opens the cc-switch import dialog from the providers header', async () => {
    providerStoreState.scanCcSwitch = vi.fn().mockResolvedValue({
      available: false,
      reason: 'not-found',
      configDir: '/Users/tester/.cc-switch',
      candidates: [],
    })

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Import from cc-switch|从 cc-switch 导入/i }))

    await waitFor(() => {
      expect(providerStoreState.scanCcSwitch).toHaveBeenCalled()
    })
    expect(await screen.findByText(/No cc-switch configuration was found/i)).toBeInTheDocument()
  })

  it('explains that an API key is required before models can be fetched', () => {
    setCustomPreset()

    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Add Model|添加模型/i }))
    const dialog = screen.getByRole('dialog')
    const fetchButton = within(dialog).getByRole('button', { name: /Fetch models|获取模型/i })

    expect(fetchButton).toBeDisabled()
    expect(within(dialog).getByText(/Enter an API key to fetch the model list/i)).toBeInTheDocument()

    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-test' } })

    expect(fetchButton).toBeEnabled()
    expect(within(dialog).getByText(/only when the upstream provider publishes a model list endpoint/i)).toBeInTheDocument()
  })

  it('gives every model slot a picker once the model list is fetched', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: [
        { id: 'gpt-5-mini', ownedBy: 'openai' },
        { id: 'claude-sonnet-4-6', ownedBy: 'anthropic' },
      ],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))

    await waitFor(() => {
      expect(providerStoreState.fetchModels).toHaveBeenCalledWith({
        baseUrl: 'https://api.example.com/anthropic',
        apiKey: 'sk-test',
      })
    })
    expect(await within(dialog).findByText(/Model list loaded \(2\)/i)).toBeInTheDocument()
    expect(within(dialog).getAllByRole('button', { name: /from the fetched list/i })).toHaveLength(5)

    // The picker supplements the field; a model id that is not on the list must
    // still be typeable. Queried by role because the picker's own accessible
    // name also contains the slot label.
    const mainInput = within(dialog).getByRole('combobox', { name: /Main Model|主模型/i })
    fireEvent.change(mainInput, { target: { value: 'gpt-5-mini[1m]' } })
    expect(mainInput).toHaveValue('gpt-5-mini')
    expect(within(dialog).getByRole('option', { name: 'gpt-5-mini' })).toBeInTheDocument()
    expect(within(dialog).queryByText(/No matching models/i)).not.toBeInTheDocument()

    fireEvent.change(mainInput, { target: { value: 'typed-by-hand' } })
    expect(mainInput).toHaveValue('typed-by-hand')
    const noMatches = within(dialog).getByRole('option', { name: /No matching models/i })
    expect(noMatches).toHaveAttribute('aria-disabled', 'true')
  })

  it('toasts that the fetched list is now pickable from the dropdown', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: [
        { id: 'gpt-5-mini', ownedBy: 'openai' },
        { id: 'claude-sonnet-4-6', ownedBy: 'anthropic' },
      ],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))

    await waitFor(() => {
      expect(useUIStore.getState().toasts[useUIStore.getState().toasts.length - 1]).toMatchObject({
        type: 'success',
        message: 'Model list loaded. Pick a model from the dropdown now.',
      })
    })
  })

  it('does not toast when the fetched model list is empty', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: [],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))

    await waitFor(() => {
      expect(providerStoreState.fetchModels).toHaveBeenCalled()
    })
    expect(useUIStore.getState().toasts).toHaveLength(0)
  })

  it('routes a picked model through the shared model change handler', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: [
        { id: 'gpt-5-mini', ownedBy: 'openai' },
        { id: 'claude-sonnet-4-6', ownedBy: 'anthropic' },
      ],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))
    const mainCombobox = await within(dialog).findByRole('combobox', { name: /Main Model|主模型/i })
    const pickerButton = within(dialog).getByRole('button', { name: /Main Model.*fetched list/i })
    expect(pickerButton).toHaveAttribute('tabindex', '-1')

    fireEvent.click(mainCombobox)
    expect(mainCombobox).toHaveAttribute('aria-expanded', 'true')
    expect(within(dialog).getByRole('option', { name: /gpt-5-mini/i })).toHaveAttribute('tabindex', '-1')
    fireEvent.keyDown(mainCombobox, { key: 'ArrowDown' })
    fireEvent.keyDown(mainCombobox, { key: 'Enter' })

    expect(mainCombobox).toHaveValue('gpt-5-mini')
    expect(mainCombobox).toHaveAttribute('aria-expanded', 'false')
    // Going through handleModelChange is what keeps the settings JSON in sync —
    // a bare setState would leave the textarea on the old model id.
    await waitFor(() => {
      expect(dialog.querySelector('textarea')?.value).toContain('"ANTHROPIC_MODEL": "gpt-5-mini"')
    })
  })

  it('closes the previous model popup when keyboard focus moves to another field', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: [
        { id: 'gpt-5-mini', ownedBy: 'openai' },
        { id: 'claude-sonnet-4-6', ownedBy: 'anthropic' },
      ],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))
    const comboboxes = await within(dialog).findAllByRole('combobox')
    const mainCombobox = comboboxes[0]!
    const haikuCombobox = comboboxes[1]!

    fireEvent.focus(mainCombobox)
    expect(mainCombobox).toHaveAttribute('aria-expanded', 'true')
    expect(within(dialog).getAllByRole('listbox')).toHaveLength(1)

    fireEvent.blur(mainCombobox, { relatedTarget: haikuCombobox })
    fireEvent.focus(haikuCombobox)

    expect(mainCombobox).toHaveAttribute('aria-expanded', 'false')
    expect(haikuCombobox).toHaveAttribute('aria-expanded', 'true')
    expect(within(dialog).getAllByRole('listbox')).toHaveLength(1)
  })

  it('limits a large catalog until the user narrows the model input', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: Array.from({ length: 101 }, (_, index) => ({
        id: `model-${String(index).padStart(3, '0')}`,
        ownedBy: 'openai',
      })),
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))
    const mainCombobox = await within(dialog).findByRole('combobox', { name: /Main Model|主模型/i })
    fireEvent.click(mainCombobox)

    expect(within(dialog).getAllByRole('option')).toHaveLength(100)
    expect(within(dialog).getByText(/More models are available/i)).toBeInTheDocument()

    fireEvent.change(mainCombobox, { target: { value: 'model-100' } })

    expect(within(dialog).getAllByRole('option')).toHaveLength(1)
    expect(within(dialog).getByRole('option', { name: 'model-100' })).toBeInTheDocument()
    expect(within(dialog).queryByText(/More models are available/i)).not.toBeInTheDocument()
  })

  it.each([
    ['auth-failed' as const, /API key was rejected/i],
    ['not-supported' as const, /does not publish a model list/i],
    ['endpoint-not-found' as const, /No model list endpoint/i],
    ['timeout' as const, /did not respond in time/i],
  ])('explains a failed model fetch for errorCode=%s', async (errorCode, expected) => {
    const dialog = await openProviderFormWithModels({
      ok: false,
      errorCode,
      // Free text that must never steer the headline — that still comes from
      // the code.
      message: 'upstream said no',
      endpointsTried: ['https://api.example.com/v1/models'],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))

    expect(await within(dialog).findByText(expected)).toBeInTheDocument()
    // Changed from asserting the upstream text is hidden. Dropping it made a
    // 200-cloaked auth failure read as "this provider has no model list"; the
    // code still picks the headline, the raw text only rides along under it.
    expect(within(dialog).getByText(/upstream said no/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /from the fetched list/i })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox')).not.toBeInTheDocument()
  })

  it('surfaces the upstream message when a 200 response cloaks an auth failure', async () => {
    // 智谱 answers HTTP 200 with {"code":1000,"msg":"身份验证失败。"}, which the
    // server can only classify as `not-supported`. On the code alone the user is
    // told to type model ids by hand, when the actual fix is the rejected key.
    const dialog = await openProviderFormWithModels({
      ok: false,
      errorCode: 'not-supported',
      message: '身份验证失败。',
      httpStatus: 200,
      endpointsTried: ['https://open.bigmodel.cn/api/anthropic/v1/models'],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent(/does not publish a model list/i)
    expect(alert).toHaveTextContent('身份验证失败。')
  })

  it('renders the error on its own when the server sends no upstream message', async () => {
    const dialog = await openProviderFormWithModels({
      ok: false,
      errorCode: 'network',
      message: '   ',
      endpointsTried: [],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))

    const alert = await within(dialog).findByRole('alert')
    // No dangling "Provider response:" label with nothing behind it.
    expect(alert.textContent).toBe('Could not reach the provider. Check the base URL and your network.')
  })

  it('does not echo an upstream message that already matches the explanation', async () => {
    const dialog = await openProviderFormWithModels({
      ok: false,
      errorCode: 'timeout',
      message: 'The provider did not respond in time.',
      endpointsTried: ['https://api.example.com/v1/models'],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert.textContent).toBe('The provider did not respond in time.')
  })

  it('discards a model list that arrives after the base URL changed', async () => {
    let resolveFetch!: (result: ProviderModelsResult) => void
    providerStoreState.fetchModels = vi.fn().mockReturnValue(
      new Promise<ProviderModelsResult>((resolve) => {
        resolveFetch = resolve
      }),
    )
    const dialog = await openProviderForm()

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))
    await waitFor(() => {
      expect(providerStoreState.fetchModels).toHaveBeenCalledTimes(1)
    })

    fireEvent.change(within(dialog).getByRole('textbox', { name: /Base URL|接口地址/i }), {
      target: { value: 'https://other.example.com/anthropic' },
    })

    // The probe walks up to three candidate endpoints at 15s each, so landing
    // after the edit is the ordinary case rather than a corner one.
    await act(async () => {
      resolveFetch({
        ok: true,
        endpoint: 'https://api.example.com/v1/models',
        models: [{ id: 'gpt-5-mini', ownedBy: 'openai' }],
      })
    })

    // These models belong to the base URL the user just replaced.
    expect(within(dialog).queryByText(/Model list loaded/i)).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /from the fetched list/i })).not.toBeInTheDocument()
    // ...and the discarded response must not leave the button spinning either.
    expect(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i })).toBeEnabled()
  })

  it('discards a failed model fetch that arrives after the base URL changed', async () => {
    let resolveFetch!: (result: ProviderModelsResult) => void
    providerStoreState.fetchModels = vi.fn().mockReturnValue(
      new Promise<ProviderModelsResult>((resolve) => {
        resolveFetch = resolve
      }),
    )
    const dialog = await openProviderForm()

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))
    await waitFor(() => {
      expect(providerStoreState.fetchModels).toHaveBeenCalledTimes(1)
    })

    fireEvent.change(within(dialog).getByRole('textbox', { name: /Base URL|接口地址/i }), {
      target: { value: 'https://other.example.com/anthropic' },
    })

    await act(async () => {
      resolveFetch({
        ok: false,
        errorCode: 'auth-failed',
        message: 'stale key rejected',
        endpointsTried: ['https://api.example.com/v1/models'],
      })
    })

    // Blaming the key the user is halfway through replacing is its own bug.
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i })).toBeEnabled()
  })

  it('treats an empty model list as a neutral result rather than an error', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: [],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))

    expect(await within(dialog).findByText(/No models found/i)).toBeInTheDocument()
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /from the fetched list/i })).not.toBeInTheDocument()
  })

  it('drops a fetched model list once the base URL changes', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: [{ id: 'gpt-5-mini', ownedBy: 'openai' }],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))
    expect(await within(dialog).findByText(/Model list loaded \(1\)/i)).toBeInTheDocument()

    fireEvent.change(within(dialog).getByRole('textbox', { name: /Base URL|接口地址/i }), {
      target: { value: 'https://other.example.com/anthropic' },
    })

    // A list fetched from a different endpoint would be a lie about this one.
    expect(within(dialog).queryByText(/Model list loaded/i)).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: /from the fetched list/i })).not.toBeInTheDocument()
  })

  it('drops an open model list when the API key changes and does not reopen it after refetching', async () => {
    const dialog = await openProviderFormWithModels({
      ok: true,
      endpoint: 'https://api.example.com/v1/models',
      models: [{ id: 'gpt-5-mini', ownedBy: 'openai' }],
    })

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))
    expect(await within(dialog).findByText(/Model list loaded \(1\)/i)).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('combobox', { name: /Main Model|主模型/i }))
    expect(within(dialog).getByRole('listbox')).toBeInTheDocument()

    fireEvent.change(within(dialog).getByPlaceholderText('sk-...'), { target: { value: 'sk-other' } })

    expect(within(dialog).queryByText(/Model list loaded/i)).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: /Fetch models|获取模型/i }))
    const mainCombobox = await within(dialog).findByRole('combobox', { name: /Main Model|主模型/i })
    expect(mainCombobox).toHaveAttribute('aria-expanded', 'false')
    expect(within(dialog).queryByRole('listbox')).not.toBeInTheDocument()
  })
})

describe('Settings > About tab', () => {
  beforeEach(() => {
    useUIStore.setState({ activeSettingsTab: 'providers', pendingSettingsTab: 'about' })
    useSettingsStore.setState({
      locale: 'en',
      updateProxy: { mode: 'system', url: '' },
      setUpdateProxy: vi.fn().mockImplementation(async (next: UpdateProxySettings) => {
        useSettingsStore.setState({ updateProxy: next })
      }),
    })
    useUpdateStore.setState({
      status: 'available',
      availableVersion: '0.1.5',
      releaseNotes: '# Claude Code Haha v0.1.5\n\n- Fixed updater rendering\n- Added markdown support',
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      checkedAt: null,
      shouldPrompt: true,
      initialize: vi.fn().mockResolvedValue(undefined),
      checkForUpdates: vi.fn().mockResolvedValue(null),
      installUpdate: vi.fn().mockResolvedValue(undefined),
      dismissPrompt: vi.fn(),
    })
  })

  it('renders release notes with markdown formatting', async () => {
    render(<Settings />)

    expect(await screen.findByRole('heading', { name: 'Claude Code Haha v0.1.5' })).toBeInTheDocument()
    expect(screen.getByText('Fixed updater rendering')).toBeInTheDocument()
    expect(screen.getByText('Added markdown support')).toBeInTheDocument()
  })

  it('does not show a fake fallback app version when desktop version IPC fails', async () => {
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      capabilities: {
        ...browserHost.capabilities,
        updates: true,
      },
      app: {
        ...browserHost.app,
        getVersion: vi.fn().mockRejectedValue(new Error('version IPC failed')),
      },
    }
    useUpdateStore.setState({
      status: 'up-to-date',
      availableVersion: null,
      releaseNotes: null,
      progressPercent: 0,
      downloadedBytes: 0,
      totalBytes: null,
      error: null,
      checkedAt: Date.now(),
      shouldPrompt: false,
      initialize: vi.fn().mockResolvedValue(undefined),
      checkForUpdates: vi.fn().mockResolvedValue(null),
      installUpdate: vi.fn().mockResolvedValue(undefined),
      dismissPrompt: vi.fn(),
    })

    render(<Settings />)

    expect(await screen.findByText('Unknown')).toBeInTheDocument()
    expect(screen.queryByText('0.1.0')).not.toBeInTheDocument()
  })

  it('shows downloaded bytes instead of a fake zero percent when total size is unknown', async () => {
    useUpdateStore.setState({
      status: 'downloading',
      availableVersion: '0.1.5',
      releaseNotes: '# Claude Code Haha v0.1.5',
      progressPercent: 0,
      downloadedBytes: 1536,
      totalBytes: null,
      error: null,
      checkedAt: null,
      shouldPrompt: true,
      initialize: vi.fn().mockResolvedValue(undefined),
      checkForUpdates: vi.fn().mockResolvedValue(null),
      installUpdate: vi.fn().mockResolvedValue(undefined),
      dismissPrompt: vi.fn(),
    })

    render(<Settings />)

    expect(await screen.findByText('Downloading update... 1.5 KB downloaded')).toBeInTheDocument()
    expect(screen.queryByText('Downloading update... 0%')).not.toBeInTheDocument()
  })

  it('saves a manual update proxy from the advanced update controls', async () => {
    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Advanced update proxy/i }))
    expect(screen.getByRole('radio', { name: /System proxy/i })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('This only affects app update checks and downloads.')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: /Manual proxy/i }))
    const proxyInput = screen.getByLabelText('Proxy URL')
    const saveButton = screen.getByRole('button', { name: 'Save' })

    expect(screen.getByText('Enter a proxy URL.')).toBeInTheDocument()
    expect(saveButton).toBeDisabled()

    fireEvent.change(proxyInput, { target: { value: 'socks5://127.0.0.1:7890' } })
    expect(screen.getByText('Enter an HTTP or HTTPS proxy URL.')).toBeInTheDocument()
    expect(saveButton).toBeDisabled()

    fireEvent.change(proxyInput, { target: { value: '  http://127.0.0.1:7890  ' } })
    expect(screen.getByText('HTTP and HTTPS proxy URLs are supported, for example http://127.0.0.1:7890.')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(saveButton)
    })

    expect(useSettingsStore.getState().setUpdateProxy).toHaveBeenCalledWith({
      mode: 'manual',
      url: 'http://127.0.0.1:7890',
    })
  })

  it('can switch update proxy settings back to system mode', async () => {
    useSettingsStore.setState({
      updateProxy: { mode: 'manual', url: 'http://127.0.0.1:7890' },
    })
    render(<Settings />)

    fireEvent.click(screen.getByRole('button', { name: /Advanced update proxy/i }))
    expect(screen.getByRole('radio', { name: /Manual proxy/i })).toHaveAttribute('aria-checked', 'true')

    fireEvent.click(screen.getByRole('radio', { name: /System proxy/i }))
    const saveButton = screen.getByRole('button', { name: 'Save' })

    await act(async () => {
      fireEvent.click(saveButton)
    })

    expect(useSettingsStore.getState().setUpdateProxy).toHaveBeenCalledWith({
      mode: 'system',
      url: 'http://127.0.0.1:7890',
    })
  })
})
