import { useEffect } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ServerProfilesState } from '../../lib/desktopHost/types'
import { useUIStore } from '../../stores/uiStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useLivePreviewPipStore } from '../../stores/livePreviewPipStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { useCustomThemeStore } from '../../stores/customThemeStore'
import { paintCustomThemeOverlay } from '../../theme/customThemeRuntime'
import {
  hydrateProjectDisplayNames,
  resolveProjectDisplayName,
} from '../../stores/projectDisplayNameStore'

const mocks = vi.hoisted(() => ({
  initializeDesktopServerUrl: vi.fn(),
  isTauriRuntime: false,
  layout: 'desktop' as 'desktop' | 'phone' | 'tablet',
  mobileHandoff: 'unavailable' as 'checking' | 'leaving' | 'unavailable',
  mobileHandoffReady: [] as boolean[],
  mobileHandoffEligible: [] as boolean[],
  fetchAll: vi.fn(),
  restoreTabs: vi.fn(),
  connectToSession: vi.fn(),
  setActiveTab: vi.fn(),
  openTab: vi.fn(),
  getDesktopUiPreferences: vi.fn(),
  updatePetPreferences: vi.fn(),
  tabState: {
    activeTabId: null as string | null,
    tabs: [] as Array<{ sessionId: string; title: string; type: string; status: string }>,
  },
}))

vi.mock('../../api/desktopUiPreferences', () => ({
  desktopUiPreferencesApi: {
    getPreferences: mocks.getDesktopUiPreferences,
    updatePetPreferences: mocks.updatePetPreferences,
  },
}))

vi.mock('../../lib/desktopRuntime', () => ({
  initializeDesktopServerUrl: mocks.initializeDesktopServerUrl,
  isTauriRuntime: () => mocks.isTauriRuntime,
  isDesktopRuntime: () => mocks.isTauriRuntime,
  isH5ConnectionRequiredError: (error: unknown) =>
    error instanceof Error && error.name === 'H5ConnectionRequiredError',
  readStoredH5Connection: () => ({ serverUrl: null, token: null }),
}))

vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: (selector: (state: { fetchAll: typeof mocks.fetchAll }) => unknown) =>
    selector({ fetchAll: mocks.fetchAll }),
}))

vi.mock('../mobile/mobileShellLayout', () => ({
  useMobileShellLayout: () => mocks.layout,
}))

// The probe and redirect have their own suite; here only what the shell shows
// while it runs, and when it is allowed to start.
vi.mock('../mobile/mobileH5Handoff', () => ({
  phoneAppCanAuthenticate: () => true,
  useMobileH5Handoff: ({ ready, eligible }: { ready: boolean; eligible: () => boolean }) => {
    mocks.mobileHandoffReady.push(ready)
    if (ready) mocks.mobileHandoffEligible.push(eligible())
    return mocks.mobileHandoff
  },
}))

// The phone and tablet frame has its own suite against real stores; here only
// the hand-off is checked: which layout it is given and whether the desktop UI
// preferences request reaches it, since no Sidebar mounts to consume it.
vi.mock('../mobile/MobileShell', () => ({
  MobileShell: ({ layout, preferencesRequest }: { layout: string; preferencesRequest: Promise<unknown> | null }) => (
    <div data-testid="mobile-shell-stub" data-layout={layout} data-has-preferences={preferencesRequest ? 'yes' : 'no'} />
  ),
}))

vi.mock('../../stores/tabStore', () => {
  const useTabStore = (selector: (state: {
    tabs: typeof mocks.tabState.tabs
    activeTabId: string | null
    setActiveTab: typeof mocks.setActiveTab
  }) => unknown) => selector({
    tabs: mocks.tabState.tabs,
    activeTabId: mocks.tabState.activeTabId,
    setActiveTab: mocks.setActiveTab,
  })
  useTabStore.getState = () => ({
    restoreTabs: mocks.restoreTabs,
    activeTabId: mocks.tabState.activeTabId,
    tabs: mocks.tabState.tabs,
    openTab: mocks.openTab,
    setActiveTab: mocks.setActiveTab,
    saveTabs: vi.fn(),
    resetInMemoryTabsForProfileSwitch: vi.fn(),
  })
  useTabStore.setState = (next: { activeTabId?: string | null }) => {
    if ('activeTabId' in next) mocks.tabState.activeTabId = next.activeTabId ?? null
  }
  return {
    SETTINGS_TAB_ID: '__settings__',
    useTabStore,
  }
})

vi.mock('../../stores/chatStore', () => ({
  useChatStore: {
    getState: () => ({
      connectToSession: mocks.connectToSession,
    }),
    setState: vi.fn(),
  },
}))

vi.mock('../../hooks/useKeyboardShortcuts', () => ({
  useKeyboardShortcuts: vi.fn(),
}))

vi.mock('../../i18n', () => ({
  useTranslation: () => (key: string) => key,
}))

vi.mock('./Sidebar', () => ({
  Sidebar: ({
    desktopUiPreferencesRequest,
    onDesktopUiPreferencesConsumed,
  }: {
    desktopUiPreferencesRequest?: Promise<unknown> | null
    onDesktopUiPreferencesConsumed?: (request: Promise<unknown>) => void
  }) => {
    useEffect(() => {
      if (!desktopUiPreferencesRequest) return
      let cancelled = false
      void desktopUiPreferencesRequest
        .finally(() => {
          if (!cancelled) onDesktopUiPreferencesConsumed?.(desktopUiPreferencesRequest)
        })
        .catch(() => undefined)
      return () => {
        cancelled = true
      }
    }, [desktopUiPreferencesRequest, onDesktopUiPreferencesConsumed])
    return <aside>sidebar loaded</aside>
  },
}))

vi.mock('./ContentRouter', () => ({
  ContentRouter: () => <section>content loaded</section>,
}))

vi.mock('./TabBar', () => ({
  TabBar: () => <nav>tabs loaded</nav>,
}))

vi.mock('./H5ConnectionView', () => ({
  H5ConnectionView: ({ error, onConnected }: { error?: string | null; onConnected: () => void }) => (
    <div>
      <div>h5 connection view</div>
      <div>{error}</div>
      <button type="button" onClick={onConnected}>retry h5 bootstrap</button>
    </div>
  ),
}))

vi.mock('@/components/layout/Toast', () => ({
  ToastContainer: () => null,
}))

vi.mock('@/components/layout/UpdateChecker', () => ({
  UpdateChecker: () => <div>updates loaded</div>,
}))

import { AppShell } from './AppShell'

describe('AppShell boot flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    act(() => {
      hydrateProjectDisplayNames({}, Number.MAX_SAFE_INTEGER)
    })
    mocks.isTauriRuntime = false
    mocks.layout = 'desktop'
    mocks.mobileHandoff = 'unavailable'
    mocks.mobileHandoffReady = []
    mocks.mobileHandoffEligible = []
    mocks.initializeDesktopServerUrl.mockResolvedValue('http://127.0.0.1:3456')
    mocks.fetchAll.mockResolvedValue(undefined)
    mocks.restoreTabs.mockResolvedValue(undefined)
    mocks.getDesktopUiPreferences.mockResolvedValue({
      exists: true,
      preferences: {
        schemaVersion: 3,
        sidebar: {},
        profile: {},
        projectDisplayNames: {},
        pet: {
          enabled: false,
          selectedPetId: 'dada-code',
          size: 144,
          collapsed: false,
          motionEnabled: true,
          lastSessionId: null,
        },
      },
    })
    mocks.updatePetPreferences.mockResolvedValue({
      ok: true,
      preferences: {
        schemaVersion: 3,
        sidebar: {},
        profile: {},
        projectDisplayNames: {},
        pet: {
          enabled: false,
          selectedPetId: 'dada-code',
          size: 144,
          collapsed: false,
          motionEnabled: true,
          lastSessionId: null,
        },
      },
    })
    mocks.openTab.mockReset()
    mocks.setActiveTab.mockImplementation((sessionId: string) => {
      mocks.tabState.activeTabId = sessionId
    })
    mocks.tabState.activeTabId = null
    mocks.tabState.tabs = []
    useUIStore.setState({ sidebarOpen: true, sidebarPosition: 'left' })
    useSessionStore.setState({ sessions: [], activeSessionId: null, isLoading: false, error: null })
    useServerConnectionStore.setState({
      initialized: false,
      activeProfileId: 'local',
      activeMode: 'local',
      localSidecarRunning: true,
      profiles: [],
      connectionStatus: 'idle',
      lastError: null,
      latencyMs: null,
      pendingBusySwitch: null,
      switching: false,
      switchGeneration: 0,
    })
    useUIStore.setState({ sidebarOpen: true })
    Reflect.deleteProperty(window, 'desktopHost')
    window.history.pushState({}, '', '/')
  })

  it('renders the desktop chrome after server and settings bootstrap', async () => {
    render(<AppShell />)

    expect(screen.getByText('app.launching')).toBeInTheDocument()

    expect(await screen.findByText('sidebar loaded')).toBeInTheDocument()
    expect(screen.getByText('tabs loaded')).toBeInTheDocument()
    expect(screen.getByText('content loaded')).toBeInTheDocument()
    expect(screen.getByText('updates loaded')).toBeInTheDocument()
  })

  it('keeps the last real session as Settings project context', async () => {
    useSessionStore.setState({
      sessions: [{
        id: 'session-1',
        title: 'Project session',
        createdAt: '',
        modifiedAt: '',
        messageCount: 0,
        projectPath: '/workspace/project',
        workDir: '/workspace/project',
        workDirExists: true,
      }],
      activeSessionId: null,
    })
    mocks.tabState.activeTabId = 'session-1'
    mocks.tabState.tabs = [
      { sessionId: 'session-1', title: 'Project session', type: 'session', status: 'idle' },
      { sessionId: '__settings__', title: 'Settings', type: 'settings', status: 'idle' },
    ]

    const { rerender } = render(<AppShell />)

    await waitFor(() => {
      expect(useSessionStore.getState().activeSessionId).toBe('session-1')
    })

    mocks.tabState.activeTabId = '__settings__'
    rerender(<AppShell />)
    expect(useSessionStore.getState().activeSessionId).toBe('session-1')

    mocks.tabState.activeTabId = 'team-member:synthetic'
    mocks.tabState.tabs = [
      ...mocks.tabState.tabs,
      { sessionId: 'team-member:synthetic', title: 'Teammate', type: 'team-member', status: 'idle' },
    ]
    rerender(<AppShell />)
    expect(useSessionStore.getState().activeSessionId).toBe('session-1')
  })

  it('restores the most recent open real session as Settings project context', async () => {
    const restoredSessions = [
      {
        id: 'session-recent',
        title: 'Recent project session',
        createdAt: '2026-07-21T02:00:00.000Z',
        modifiedAt: '2026-07-21T03:00:00.000Z',
        messageCount: 2,
        projectPath: '/workspace/recent',
        workDir: '/workspace/recent',
        workDirExists: true,
      },
      {
        id: 'session-older',
        title: 'Older project session',
        createdAt: '2026-07-20T02:00:00.000Z',
        modifiedAt: '2026-07-20T03:00:00.000Z',
        messageCount: 1,
        projectPath: '/workspace/older',
        workDir: '/workspace/older',
        workDirExists: true,
      },
    ]
    mocks.tabState.activeTabId = '__settings__'
    mocks.tabState.tabs = [
      { sessionId: 'session-older', title: 'Older project session', type: 'session', status: 'idle' },
      { sessionId: '__settings__', title: 'Settings', type: 'settings', status: 'idle' },
      { sessionId: 'team-member:synthetic', title: 'Teammate', type: 'team-member', status: 'idle' },
      { sessionId: 'session-recent', title: 'Recent project session', type: 'session', status: 'idle' },
    ]

    const { rerender } = render(<AppShell />)

    expect(useSessionStore.getState().activeSessionId).toBeNull()
    act(() => {
      useSessionStore.setState({ sessions: restoredSessions })
    })

    await waitFor(() => {
      expect(useSessionStore.getState().activeSessionId).toBe('session-recent')
    })

    mocks.tabState.activeTabId = 'team-member:synthetic'
    rerender(<AppShell />)
    expect(useSessionStore.getState().activeSessionId).toBe('session-recent')
  })

  it('shows startup diagnostics instead of a blank shell when bootstrap fails', async () => {
    mocks.fetchAll.mockRejectedValueOnce(new Error('settings file could not be read'))

    render(<AppShell />)

    expect(await screen.findByText('app.serverFailed')).toBeInTheDocument()
    expect(screen.getByText('settings file could not be read')).toBeInTheDocument()
    expect(screen.queryByText('sidebar loaded')).not.toBeInTheDocument()
  })

  it('keeps the app usable when persisted tab restore fails', async () => {
    mocks.restoreTabs.mockRejectedValueOnce(new Error('old tab payload is invalid'))

    render(<AppShell />)

    expect(await screen.findByText('sidebar loaded')).toBeInTheDocument()
    await waitFor(() => {
      expect(mocks.restoreTabs).toHaveBeenCalled()
    })
    expect(screen.queryByText('app.serverFailed')).not.toBeInTheDocument()
  })

  it('keeps the app usable when desktop UI preferences are unavailable', async () => {
    mocks.getDesktopUiPreferences.mockRejectedValueOnce(new Error('preferences unavailable'))

    render(<AppShell />)

    expect(await screen.findByText('sidebar loaded')).toBeInTheDocument()
    expect(screen.getByText('content loaded')).toBeInTheDocument()
    expect(screen.queryByText('app.serverFailed')).not.toBeInTheDocument()
  })

  it('reconnects the restored active session tab after boot', async () => {
    mocks.tabState.activeTabId = 'session-1'
    mocks.tabState.tabs = [
      {
        sessionId: 'session-1',
        title: 'Existing session',
        type: 'session',
        status: 'idle',
      },
    ]

    render(<AppShell />)

    await screen.findByText('sidebar loaded')
    await waitFor(() => {
      expect(mocks.connectToSession).toHaveBeenCalledWith('session-1')
    })
  })

  it('keeps the pet selection synchronized with the main window current task', async () => {
    mocks.isTauriRuntime = true
    mocks.tabState.activeTabId = 'session-current'
    mocks.tabState.tabs = [{
      sessionId: 'session-current',
      title: 'Current session',
      type: 'session',
      status: 'running',
    }]

    render(<AppShell />)

    await screen.findByText('sidebar loaded')
    await waitFor(() => {
      expect(mocks.updatePetPreferences).toHaveBeenCalledWith({
        lastSessionId: 'session-current',
      })
    })
  })

  it('boots the normal shell for a retired trace-window deep link', async () => {
    // Trace windows and `?traceSessionId=` deep links were removed with the
    // standalone Trace page; a stale URL must not hide the workspace shell.
    window.history.pushState({}, '', '/?traceWindow=1&traceSessionId=session-window')

    render(<AppShell />)

    await screen.findByText('sidebar loaded')
    await waitFor(() => expect(mocks.restoreTabs).toHaveBeenCalledTimes(1))
    expect(mocks.openTab).not.toHaveBeenCalled()
  })

  it('routes native menu navigation through the desktop host', async () => {
    let navigate: ((target: string) => void) | undefined
    const unlisten = vi.fn()
    const onNativeMenuNavigate = vi.fn((handler: (target: string) => void) => {
      navigate = handler
      return Promise.resolve(unlisten)
    })
    window.desktopHost = {
      isDesktop: true,
      window: {
        onNativeMenuNavigate,
      },
    } as any

    render(<AppShell />)

    await screen.findByText('sidebar loaded')
    await waitFor(() => expect(onNativeMenuNavigate).toHaveBeenCalledTimes(1))

    act(() => {
      navigate?.('about')
    })

    expect(useUIStore.getState().pendingSettingsTab).toBe('about')
    expect(mocks.openTab).toHaveBeenCalledWith('__settings__', 'Settings', 'settings')
  })

  it('restores an enabled pet window and routes pet session navigation', async () => {
    mocks.isTauriRuntime = true
    mocks.getDesktopUiPreferences.mockResolvedValueOnce({
      exists: true,
      preferences: {
        schemaVersion: 3,
        sidebar: {},
        profile: {},
        projectDisplayNames: {},
        pet: {
          enabled: true,
          selectedPetId: 'dada-code',
          size: 144,
          collapsed: false,
          motionEnabled: true,
          lastSessionId: 'session-pet',
        },
      },
    })
    const show = vi.fn().mockResolvedValue(undefined)
    let navigate: ((sessionId: string) => void) | undefined
    window.desktopHost = {
      isDesktop: true,
      pets: {
        show,
        onNavigateSession: vi.fn((handler: (sessionId: string) => void) => {
          navigate = handler
          return Promise.resolve(vi.fn())
        }),
      },
      window: {
        onNativeMenuNavigate: vi.fn().mockResolvedValue(vi.fn()),
      },
    } as any

    render(<AppShell />)

    await screen.findByText('sidebar loaded')
    await waitFor(() => expect(show).toHaveBeenCalledTimes(1))
    act(() => navigate?.('session-pet'))
    expect(mocks.openTab).toHaveBeenCalledWith('session-pet', 'Session', 'session')
    expect(mocks.connectToSession).toHaveBeenCalledWith('session-pet')
  })

  it('shows the H5 connection view in browser mode when startup needs H5 auth', async () => {
    mocks.initializeDesktopServerUrl.mockRejectedValueOnce(
      Object.assign(new Error('Enter your H5 token to continue.'), {
        name: 'H5ConnectionRequiredError',
        serverUrl: 'https://remote.example.com',
      }),
    )

    render(<AppShell />)

    expect(await screen.findByText('h5 connection view')).toBeInTheDocument()
    expect(screen.getByText('Enter your H5 token to continue.')).toBeInTheDocument()
    expect(screen.queryByText('app.serverFailed')).not.toBeInTheDocument()
  })

  it('shows the H5 connection view for unreachable remote browser startup failures', async () => {
    mocks.initializeDesktopServerUrl.mockRejectedValueOnce(
      Object.assign(new Error('Unable to reach https://remote.example.com. Check the server URL or network access.'), {
        name: 'H5ConnectionRequiredError',
        serverUrl: 'https://remote.example.com',
      }),
    )

    render(<AppShell />)

    expect(await screen.findByText('h5 connection view')).toBeInTheDocument()
    expect(screen.getByText('Unable to reach https://remote.example.com. Check the server URL or network access.')).toBeInTheDocument()
    expect(screen.queryByText('app.serverFailed')).not.toBeInTheDocument()
  })

  it('retries bootstrap after a successful H5 connection', async () => {
    mocks.initializeDesktopServerUrl
      .mockRejectedValueOnce(
        Object.assign(new Error('The saved H5 token is no longer valid.'), {
          name: 'H5ConnectionRequiredError',
          serverUrl: 'https://remote.example.com',
        }),
      )
      .mockResolvedValueOnce('https://remote.example.com')

    render(<AppShell />)

    expect(await screen.findByText('h5 connection view')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'retry h5 bootstrap' }))

    await screen.findByText('sidebar loaded')
    expect(mocks.initializeDesktopServerUrl).toHaveBeenCalledTimes(2)
    expect(mocks.fetchAll).toHaveBeenCalledTimes(1)
  })

  it('keeps the Tauri startup error path unchanged', async () => {
    mocks.isTauriRuntime = true
    mocks.initializeDesktopServerUrl.mockRejectedValueOnce(
      Object.assign(new Error('desktop server startup failed'), {
        name: 'H5ConnectionRequiredError',
        serverUrl: 'https://remote.example.com',
      }),
    )

    render(<AppShell />)

    expect(await screen.findByText('app.serverFailed')).toBeInTheDocument()
    expect(screen.queryByText('h5 connection view')).not.toBeInTheDocument()
  })

  it('hydrates project display names on a phone, where no sidebar mounts to do it', async () => {
    mocks.layout = 'phone'
    mocks.getDesktopUiPreferences.mockResolvedValueOnce({
      exists: true,
      preferences: {
        schemaVersion: 5,
        sidebar: {},
        profile: {},
        projectDisplayNames: { '/workspace/project': 'Mobile alias' },
        pet: {
          enabled: false,
          selectedPetId: 'dada-code',
          size: 144,
          collapsed: false,
          motionEnabled: true,
          lastSessionId: null,
        },
      },
    })

    render(<AppShell />)

    const shell = await screen.findByTestId('mobile-shell-stub')
    expect(shell).toHaveAttribute('data-layout', 'phone')
    // The phone list reads hidden projects from this request.
    expect(shell).toHaveAttribute('data-has-preferences', 'yes')
    expect(screen.queryByText('sidebar loaded')).not.toBeInTheDocument()
    expect(screen.queryByText('tabs loaded')).not.toBeInTheDocument()
    await waitFor(() => {
      expect(resolveProjectDisplayName('/workspace/project')).toBe('Mobile alias')
    })
    expect(mocks.getDesktopUiPreferences).toHaveBeenCalledTimes(1)
  })

  it('leaves a phone for the phone app only after the connection is ready, without flashing the built-in shell', async () => {
    mocks.layout = 'phone'
    mocks.mobileHandoff = 'leaving'

    render(<AppShell />)

    await waitFor(() => expect(mocks.mobileHandoffEligible.at(-1)).toBe(true))
    // Before bootstrap finished it was never asked to decide.
    expect(mocks.mobileHandoffReady[0]).toBe(false)
    expect(screen.getByText('app.launching')).toBeInTheDocument()
    expect(screen.queryByTestId('mobile-shell-stub')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-shell')).not.toBeInTheDocument()
  })

  it('never hands a desktop window to the phone app', async () => {
    mocks.layout = 'desktop'
    mocks.mobileHandoff = 'leaving'

    render(<AppShell />)

    await screen.findByText('content loaded')
    expect(mocks.mobileHandoffEligible.length).toBeGreaterThan(0)
    expect(mocks.mobileHandoffEligible.every((eligible) => !eligible)).toBe(true)
  })

  it('hands a touch tablet to the mobile shell instead of the desktop chrome', async () => {
    mocks.layout = 'tablet'

    render(<AppShell />)

    expect(await screen.findByTestId('mobile-shell-stub')).toHaveAttribute('data-layout', 'tablet')
    expect(screen.queryByTestId('sidebar-shell')).not.toBeInTheDocument()
    expect(screen.queryByText('tabs loaded')).not.toBeInTheDocument()
  })

  it('keeps the sidebar, tab strip and resize handle on a desktop window', async () => {
    mocks.layout = 'desktop'

    render(<AppShell />)

    await screen.findByText('content loaded')
    expect(screen.getByText('sidebar loaded')).toBeInTheDocument()
    expect(screen.getByText('tabs loaded')).toBeInTheDocument()
    expect(screen.getByTestId('sidebar-resize-handle')).toBeInTheDocument()
    expect(screen.queryByTestId('mobile-shell-stub')).not.toBeInTheDocument()
  })

  it('frames the desktop workspace with the V6C ambient wall and calm reading canvas without grain', async () => {
    mocks.layout = 'desktop'

    const { container } = render(<AppShell />)

    await screen.findByText('content loaded')
    const shell = container.querySelector('.app-shell')
    const main = screen.getByRole('main')
    expect(shell).toHaveClass('v6c-ambient-shell')
    expect(shell).not.toHaveClass('surface-grain')
    expect(main).toHaveAttribute('data-canvas-inset', 'false')
    expect(main).toHaveClass(
      'v6c-main-canvas',
      'border-l',
      'border-[var(--color-border)]',
    )
    expect(main).not.toHaveClass('surface-grain', 'md:m-1.5', 'md:rounded-[var(--radius-lg)]')
  })

  it('reverses the desktop shell and flips the canvas border without remounting content when docked right', async () => {
    mocks.layout = 'desktop'

    const { container } = render(<AppShell />)

    const content = await screen.findByText('content loaded')
    const shell = container.querySelector('.app-shell')!
    const sidebarShell = screen.getByTestId('sidebar-shell')
    const main = screen.getByRole('main')

    expect(shell).toHaveAttribute('data-sidebar-position', 'left')
    expect(shell).not.toHaveClass('flex-row-reverse')
    expect(sidebarShell).toHaveAttribute('data-position', 'left')
    expect(main).toHaveClass('border-l')

    act(() => {
      useUIStore.getState().setSidebarPosition('right')
    })

    expect(shell).toHaveAttribute('data-sidebar-position', 'right')
    expect(shell).toHaveClass('flex-row-reverse')
    expect(sidebarShell).toHaveAttribute('data-position', 'right')
    expect(main).toHaveAttribute('data-sidebar-position', 'right')
    expect(main).toHaveClass('border-r')
    expect(main).not.toHaveClass('border-l')
    // Flipping sides via flex-row-reverse keeps mounted content intact (no webview/terminal reload).
    expect(screen.getByText('content loaded')).toBe(content)
  })

  it('pins custom Windows window controls to the top-right corner of the shell when the sidebar is docked right', async () => {
    mocks.layout = 'desktop'
    const previousHost = window.desktopHost
    const previousPlatform = Object.getOwnPropertyDescriptor(window.navigator, 'platform')
    Object.defineProperty(window.navigator, 'platform', { configurable: true, value: 'Win32' })
    window.desktopHost = {
      kind: 'electron',
      isDesktop: true,
      capabilities: {
        appMode: false,
        dialogs: false,
        notifications: false,
        previewWebview: false,
        shell: false,
        terminal: false,
        updates: false,
        windowControls: true,
        zoom: false,
      },
      window: {
        minimize: vi.fn().mockResolvedValue(undefined),
        toggleMaximize: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
        startDragging: vi.fn().mockResolvedValue(undefined),
        requestAttention: vi.fn().mockResolvedValue(undefined),
        focus: vi.fn().mockResolvedValue(undefined),
        isMaximized: vi.fn().mockResolvedValue(false),
        onResized: vi.fn().mockResolvedValue(() => {}),
        onNativeMenuNavigate: vi.fn().mockResolvedValue(() => {}),
      },
    } as any

    try {
      useUIStore.setState({ sidebarOpen: true, sidebarPosition: 'right' })
      render(<AppShell />)
      await screen.findByText('content loaded')

      const shellControls = screen.getByTestId('app-shell-window-controls')
      expect(shellControls).toBeInTheDocument()
      expect(shellControls).not.toHaveClass('border-b')

      act(() => {
        useUIStore.getState().setSidebarOpen(false)
      })
      expect(screen.getByTestId('app-shell-window-controls')).toHaveClass('border-b', 'bg-[var(--color-surface)]')

      act(() => {
        useUIStore.getState().setSidebarPosition('left')
      })
      expect(screen.queryByTestId('app-shell-window-controls')).not.toBeInTheDocument()
    } finally {
      window.desktopHost = previousHost
      if (previousPlatform) {
        Object.defineProperty(window.navigator, 'platform', previousPlatform)
      } else {
        Reflect.deleteProperty(window.navigator, 'platform')
      }
    }
  })

  it('lets the user switch back to Local immediately while stuck connecting to an offline LAN server', async () => {
    mocks.isTauriRuntime = true
    const remoteState = {
      activeProfileId: 'srv-lan',
      activeMode: 'remote' as const,
      localSidecarRunning: false,
      profiles: [
        {
          id: 'local',
          name: 'Local',
          mode: 'local' as const,
          baseUrl: 'http://127.0.0.1:3456',
          defaultWorkDir: null,
          tokenSet: true,
          tokenPreview: null,
          lastConnectedAt: null,
          lastKnownHost: null,
          lastKnownOs: 'darwin',
          lastKnownVersion: null,
        },
        {
          id: 'srv-lan',
          name: 'Office Mac',
          mode: 'remote' as const,
          baseUrl: 'http://192.168.1.50:3456',
          defaultWorkDir: null,
          tokenSet: true,
          tokenPreview: 'cch_...1234',
          lastConnectedAt: null,
          lastKnownHost: null,
          lastKnownOs: null,
          lastKnownVersion: null,
        },
      ],
    }
    const localState = {
      ...remoteState,
      activeProfileId: 'local',
      activeMode: 'local' as const,
      localSidecarRunning: true,
    }

    let currentHostState: ServerProfilesState = remoteState
    const switchProfileMock = vi.fn().mockImplementation(async () => {
      currentHostState = localState
      return {
        status: 'switched' as const,
        state: localState,
        serverUrl: 'http://127.0.0.1:3456',
        authToken: 'local-token',
      }
    })
    window.desktopHost = {
      isDesktop: true,
      window: {
        onNativeMenuNavigate: vi.fn().mockResolvedValue(vi.fn()),
      },
      pets: {
        show: vi.fn().mockResolvedValue(undefined),
        onNavigateSession: vi.fn().mockResolvedValue(vi.fn()),
      },
      serverProfiles: {
        getState: vi.fn().mockImplementation(async () => currentHostState),
        switchProfile: switchProfileMock,
        onProfileChanged: vi.fn().mockResolvedValue(vi.fn()),
      },
    } as any

    let remoteStartupSignal: AbortSignal | undefined
    mocks.initializeDesktopServerUrl
      .mockImplementationOnce((options?: { signal?: AbortSignal }) => new Promise((_resolve, reject) => {
        remoteStartupSignal = options?.signal
        remoteStartupSignal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'))
        }, { once: true })
      }))
      .mockResolvedValueOnce('http://127.0.0.1:3456')

    render(<AppShell />)

    expect(await screen.findByText('app.connectingRemote')).toBeInTheDocument()
    expect(screen.getByText('http://192.168.1.50:3456')).toBeInTheDocument()
    const switchBtn = screen.getByRole('button', { name: 'serverConnection.switchBackToLocal' })
    expect(switchBtn).toBeInTheDocument()

    fireEvent.click(switchBtn)

    await waitFor(() => {
      expect(remoteStartupSignal?.aborted).toBe(true)
    })
    expect(switchProfileMock).toHaveBeenCalledWith({
      profileId: 'local',
      localSidecarPolicy: 'auto',
    })
    expect(await screen.findByText('sidebar loaded')).toBeInTheDocument()
    expect(useServerConnectionStore.getState().activeMode).toBe('local')
  })

  it('recovers from a remote startup failure via StartupErrorView retry and switch-back-to-local', async () => {
    mocks.isTauriRuntime = true
    const remoteState = {
      activeProfileId: 'srv-lan',
      activeMode: 'remote' as const,
      localSidecarRunning: false,
      profiles: [
        {
          id: 'local',
          name: 'Local',
          mode: 'local' as const,
          baseUrl: 'http://127.0.0.1:3456',
          defaultWorkDir: null,
          tokenSet: true,
          tokenPreview: null,
          lastConnectedAt: null,
          lastKnownHost: null,
          lastKnownOs: 'darwin',
          lastKnownVersion: null,
        },
        {
          id: 'srv-lan',
          name: 'Office Mac',
          mode: 'remote' as const,
          baseUrl: 'http://192.168.1.50:3456',
          defaultWorkDir: null,
          tokenSet: true,
          tokenPreview: 'cch_...1234',
          lastConnectedAt: null,
          lastKnownHost: null,
          lastKnownOs: null,
          lastKnownVersion: null,
        },
      ],
    }
    const localState = {
      ...remoteState,
      activeProfileId: 'local',
      activeMode: 'local' as const,
      localSidecarRunning: true,
    }

    let currentHostState: ServerProfilesState = remoteState
    const switchProfileMock = vi.fn().mockImplementation(async () => {
      currentHostState = localState
      return {
        status: 'switched' as const,
        state: localState,
        serverUrl: 'http://127.0.0.1:3456',
        authToken: 'local-token',
      }
    })
    window.desktopHost = {
      isDesktop: true,
      window: {
        onNativeMenuNavigate: vi.fn().mockResolvedValue(vi.fn()),
      },
      pets: {
        show: vi.fn().mockResolvedValue(undefined),
        onNavigateSession: vi.fn().mockResolvedValue(vi.fn()),
      },
      serverProfiles: {
        getState: vi.fn().mockImplementation(async () => currentHostState),
        switchProfile: switchProfileMock,
        onProfileChanged: vi.fn().mockResolvedValue(vi.fn()),
      },
    } as any

    mocks.initializeDesktopServerUrl
      .mockRejectedValueOnce(new Error('Server healthcheck failed: Timed out connecting to http://192.168.1.50:3456 after 5s'))
      .mockRejectedValueOnce(new Error('Server healthcheck failed: Timed out connecting to http://192.168.1.50:3456 after 5s'))
      .mockResolvedValueOnce('http://127.0.0.1:3456')

    render(<AppShell />)

    expect(await screen.findByText('app.remoteServerFailedNamed')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'common.retry' }))
    expect(await screen.findByText('app.remoteServerFailedNamed')).toBeInTheDocument()
    expect(mocks.initializeDesktopServerUrl).toHaveBeenCalledTimes(2)

    fireEvent.click(screen.getByRole('button', { name: 'serverConnection.switchBackToLocal' }))
    expect(await screen.findByText('sidebar loaded')).toBeInTheDocument()
    expect(useServerConnectionStore.getState().activeMode).toBe('local')
  })

  it('skips hydrating livePreviewPipStore preferences in Touch-H5 mode', async () => {
    useLivePreviewPipStore.getState().reset()
    document.documentElement.setAttribute('data-touch-h5', 'true')
    mocks.getDesktopUiPreferences.mockResolvedValue({
      exists: true,
      preferences: {
        pet: { enabled: false },
        projectDisplayNames: {},
        livePreviewPip: { enabled: true },
      },
    })
    mocks.initializeDesktopServerUrl.mockResolvedValue('http://127.0.0.1:3456')

    try {
      render(<AppShell />)
      await waitFor(() => expect(mocks.getDesktopUiPreferences).toHaveBeenCalled())
      await act(async () => {
        await Promise.resolve()
      })
      expect(useLivePreviewPipStore.getState().enabled).toBe(false)
      expect(useLivePreviewPipStore.getState().preferencesLoaded).toBe(false)
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
      useLivePreviewPipStore.getState().reset()
    }
  })

  it('renders the corner mascot above the main content wrapper on session/settings tabs and keeps hideCornerMascot gating', async () => {
    mocks.tabState.tabs = [
      { sessionId: 'sess-1', title: 'Session 1', type: 'session', status: 'idle' },
      { sessionId: 'market-1', title: 'Market', type: 'market', status: 'idle' },
    ]
    mocks.tabState.activeTabId = 'sess-1'
    act(() => {
      paintCustomThemeOverlay({
        id: 'app-shell-mascot-layer',
        baseGround: 'dark',
        windowBackground: '#1B1316',
        compiledTokens: { '--cc-bg': '#1B1316' },
        visuals: {
          wallpaper: { source: 'starlight-study', scope: 'canvas', opacity: 0.24 },
          mascot: { assetId: 'claude-fable', placement: 'corner', opacity: 0.36, scale: 'md' },
        },
      }, { persistCache: false, notifyHost: false })
    })

    try {
      const { rerender } = render(<AppShell />)
      const contentArea = await screen.findByRole('main')
      const wallpaper = screen.getByTestId('theme-wallpaper-ambient-canvas')
      const mascot = screen.getByTestId('theme-mascot-corner')
      const contentWrapper = contentArea.querySelector('.relative.z-\\[3\\]')
      expect(contentWrapper).not.toBeNull()
      const parseZ = (className: string) => {
        const bracketMatch = /\bz-\[(\d+)\]/.exec(className)
        if (bracketMatch) return Number(bracketMatch[1])
        const plainMatch = /\bz-(\d+)\b/.exec(className)
        return plainMatch ? Number(plainMatch[1]) : 0
      }
      expect(parseZ(wallpaper.className)).toBe(0)
      expect(parseZ(mascot.className)).toBeGreaterThan(parseZ(contentWrapper!.className))
      expect(mascot.className).toContain('pointer-events-none')

      // Switching to a non-session, non-settings tab preserves hideCornerMascot gating.
      mocks.tabState.activeTabId = 'market-1'
      rerender(<AppShell />)
      expect(screen.queryByTestId('theme-mascot-corner')).toBeNull()
    } finally {
      mocks.tabState.tabs = []
      mocks.tabState.activeTabId = null
      act(() => {
        paintCustomThemeOverlay(null, { persistCache: false, notifyHost: false })
      })
    }
  })

  it('refetches custom themes on focus and visible visibilitychange while skipping hidden state', async () => {
    const loadThemesSpy = vi.spyOn(useCustomThemeStore.getState(), 'loadThemes').mockResolvedValue()
    const visibilityDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState')
    const setVisibility = (value: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => value,
      })
    }

    try {
      setVisibility('visible')
      render(<AppShell />)
      await screen.findByText('sidebar loaded')
      loadThemesSpy.mockClear()

      window.dispatchEvent(new Event('focus'))
      expect(loadThemesSpy).toHaveBeenCalledTimes(1)

      document.dispatchEvent(new Event('visibilitychange'))
      expect(loadThemesSpy).toHaveBeenCalledTimes(2)

      setVisibility('hidden')
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
      expect(loadThemesSpy).toHaveBeenCalledTimes(2)

      setVisibility('visible')
      useCustomThemeStore.setState({ loading: true })
      window.dispatchEvent(new Event('focus'))
      expect(loadThemesSpy).toHaveBeenCalledTimes(2)
    } finally {
      useCustomThemeStore.setState({ loading: false })
      loadThemesSpy.mockRestore()
      if (visibilityDescriptor) {
        Object.defineProperty(document, 'visibilityState', visibilityDescriptor)
      }
    }
  })
})
