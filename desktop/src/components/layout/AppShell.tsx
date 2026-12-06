import { TaskEditorHost } from '@/components/tasks/TaskEditorHost'
import { ThemeDiyStudioHost } from '@/features/themeDiy/ThemeDiyStudioHost'
import { ThemeVisualBackdrop } from '@/features/themeDiy/ThemeVisualBackdrop'
import { useCustomThemeStore } from '@/stores/customThemeStore'
import { useScheduledTasksSync } from '@/hooks/useScheduledTasksSync'
import { useCallback, useEffect, useState } from 'react'
import { Sidebar } from './Sidebar'
import { ContentRouter } from './ContentRouter'
import { ToastContainer } from '@/components/layout/Toast'
import { UpdateChecker } from '@/components/layout/UpdateChecker'
import { useSettingsStore } from '../../stores/settingsStore'
import { useProviderStore } from '../../stores/providerStore'
import { useUIStore, type SettingsTab } from '../../stores/uiStore'
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts'
import { useElectronWindowDragRegions } from '../../hooks/useElectronWindowDragRegions'
import { useSidebarResize } from '../../hooks/useSidebarResize'
import {
  H5ConnectionRequiredError,
  initializeDesktopServerUrl,
  isDesktopRuntime,
  isH5ConnectionRequiredError,
  readStoredH5Connection,
} from '../../lib/desktopRuntime'
import { getDesktopHost } from '../../lib/desktopHost'
import {
  desktopUiPreferencesApi,
  type DesktopUiPreferencesResponse,
} from '../../api/desktopUiPreferences'
import {
  captureProjectDisplayNameHydrationRevision,
  hydrateProjectDisplayNames,
} from '../../stores/projectDisplayNameStore'
import { openDesktopNotificationTarget } from '../../lib/desktopNotificationNavigation'
import { TabBar } from './TabBar'
import { WindowControls, hasCustomWindowControls } from './WindowControls'
import { WorkspaceHeaderProvider } from './WorkspaceHeaderContext'
import { StartupErrorView } from './StartupErrorView'
import { useTabStore, SETTINGS_TAB_ID } from '../../stores/tabStore'
import { useChatStore } from '../../stores/chatStore'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useUsageSummaryStore } from '../../stores/usageSummaryStore'
import { useTranslation } from '../../i18n'
import { H5ConnectionView } from './H5ConnectionView'
import { MobileShell } from '../mobile/MobileShell'
import { useMobileShellLayout } from '../mobile/mobileShellLayout'
import { phoneAppCanAuthenticate, useMobileH5Handoff } from '../mobile/mobileH5Handoff'
import { getAuthToken, getBaseUrl } from '../../api/client'
import { isLocalStoragePersistent } from '../../lib/browserStorage'
import type { Tab } from '../../stores/tabStore'

function isChatTab(tab: Tab | undefined) {
  return tab?.type === 'session'
}

export function AppShell() {
  const fetchSettings = useSettingsStore((s) => s.fetchAll)
  const sidebarOpen = useUIStore((s) => s.sidebarOpen)
  const sidebarPosition = useUIStore((s) => s.sidebarPosition)
  const [ready, setReady] = useState(false)
  useScheduledTasksSync(ready)
  const [startupError, setStartupError] = useState<string | null>(null)
  const [h5StartupError, setH5StartupError] = useState<H5ConnectionRequiredError | null>(null)
  const [bootstrapNonce, setBootstrapNonce] = useState(0)
  const switchGeneration = useServerConnectionStore((s) => s.switchGeneration)
  const [desktopUiPreferencesRequest, setDesktopUiPreferencesRequest] = useState<
    Promise<DesktopUiPreferencesResponse> | null
  >(null)
  const consumeDesktopUiPreferencesRequest = useCallback((request: Promise<DesktopUiPreferencesResponse>) => {
    setDesktopUiPreferencesRequest((current) => current === request ? null : current)
  }, [])
  const t = useTranslation()
  const desktopRuntime = isDesktopRuntime()
  const shellLayout = useMobileShellLayout(desktopRuntime)
  const tabs = useTabStore((s) => s.tabs)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const sessions = useSessionStore((s) => s.sessions)
  const activeSession = activeTabId
    ? sessions.find((session) => session.id === activeTabId) ?? null
    : null
  const sidebarWidth = useUIStore((s) => s.sidebarWidth)
  const sidebarResize = useSidebarResize(shellLayout === 'desktop')
  // Phones and tablets use the phone app once the connection is ready; this
  // app's own phone shell remains wherever that app cannot take over.
  const mobileHandoff = useMobileH5Handoff({
    ready,
    eligible: () =>
      !desktopRuntime &&
      shellLayout !== 'desktop' &&
      phoneAppCanAuthenticate({
        storagePersistent: isLocalStoragePersistent(),
        authToken: getAuthToken(),
        stored: readStoredH5Connection(),
        pageOrigin: window.location.origin,
      }),
    serverUrl: getBaseUrl,
  })
  const activeTab = tabs.find((tab) => tab.sessionId === activeTabId)
  const isActiveChatTab = isChatTab(activeTab)
  const isWorkspaceFullscreen = useWorkspaceStore((state) =>
    isActiveChatTab && activeTabId ? state.bySession[activeTabId]?.layout === 'full' : false,
  )

  useEffect(() => {
    const sessionStore = useSessionStore.getState()
    if (activeSession) {
      if (sessionStore.activeSessionId !== activeSession.id) {
        sessionStore.setActiveSession(activeSession.id)
      }
      return
    }
    if (sessionStore.activeSessionId || activeTab?.type !== 'settings') return

    const openSessionIds = new Set(
      tabs.filter((tab) => tab.type === 'session').map((tab) => tab.sessionId),
    )
    // SessionStore keeps sessions most-recent-first; intersecting with restored
    // tabs excludes Settings and synthetic teammate tabs.
    const fallbackSession = sessions.find((session) => openSessionIds.has(session.id))
    if (fallbackSession) {
      sessionStore.setActiveSession(fallbackSession.id)
    }
  }, [activeSession, activeTab?.type, sessions, tabs])

  useEffect(() => {
    let cancelled = false

    const bootstrap = async () => {
      if (!cancelled) {
        setReady(false)
        setStartupError(null)
        setH5StartupError(null)
        setDesktopUiPreferencesRequest(null)
      }

      try {
        if (desktopRuntime) {
          await useServerConnectionStore.getState().hydrateFromHost()
        }
        await initializeDesktopServerUrl()
        if (desktopRuntime) {
          void useServerConnectionStore.getState().refreshServerStatus()
        }
        await fetchSettings()
        if (cancelled) return

        const displayNameHydrationRevision = captureProjectDisplayNameHydrationRevision()
        const preferencesRequest = desktopUiPreferencesApi.getPreferences()
        setDesktopUiPreferencesRequest(preferencesRequest)
        void preferencesRequest
          .then(({ preferences }) => {
            if (cancelled) return
            hydrateProjectDisplayNames(
              preferences.projectDisplayNames ?? {},
              displayNameHydrationRevision,
            )
            if (preferences.usageWidget) {
              void useUsageSummaryStore.getState().hydratePreferences(preferences.usageWidget)
            }
            if (desktopRuntime && preferences.usageWidget?.floatingEnabled) {
              void getDesktopHost().usageWidget?.show({
                compact: preferences.usageWidget.floatingCompact,
                alwaysOnTop: preferences.usageWidget.floatingAlwaysOnTop,
              }).then(() => {
                useUsageSummaryStore.getState().setFloatingVisible(true)
              }).catch(() => undefined)
            }
            if (desktopRuntime && preferences.pet.enabled) {
              return getDesktopHost().pets.show()
            }
          })
          .catch(() => undefined)

        setReady(true)
        void useCustomThemeStore.getState().loadThemes().catch(() => undefined)

        void (async () => {
          await useTabStore.getState().restoreTabs()
          if (cancelled) return
          const { activeTabId: activeId, tabs } = useTabStore.getState()
          const activeTab = tabs.find((tab) => tab.sessionId === activeId)
          if (activeId && activeTab?.type === 'session') {
            useChatStore.getState().connectToSession(activeId)
          }
        })().catch(() => {})
      } catch (error) {
        if (!cancelled) {
          if (!desktopRuntime && isH5ConnectionRequiredError(error)) {
            setH5StartupError(error)
            setStartupError(null)
          } else {
            const message = error instanceof Error ? error.message : String(error)
            if (desktopRuntime) {
              useServerConnectionStore.setState({
                connectionStatus: 'error',
                lastError: message,
              })
            }
            setStartupError(message)
            setH5StartupError(null)
          }
          setReady(false)
        }
      }
    }

    void bootstrap()

    return () => {
      cancelled = true
    }
  }, [bootstrapNonce, fetchSettings, desktopRuntime, switchGeneration])

  // Listen for macOS native menu navigation events (About / Settings)
  useEffect(() => {
    const host = getDesktopHost()
    if (!host.isDesktop) return
    let unlisten: (() => void) | undefined
    host.window.onNativeMenuNavigate((target) => {
      const destination = target as SettingsTab | 'settings' | 'settings:providers'
      if (destination === 'about') {
        useUIStore.getState().setPendingSettingsTab('about')
      } else if (destination === 'settings:providers') {
        useUIStore.getState().setPendingSettingsTab('providers')
      }
      useTabStore.getState().openTab(SETTINGS_TAB_ID, 'Settings', 'settings')
    })
      .then((fn) => { unlisten = fn })
      .catch(() => {})
    return () => { unlisten?.() }
  }, [])

  // Keep usage widget visibility and cross-window preference changes in sync with the main window.
  const usageMenuBarEnabled = useUsageSummaryStore((s) => s.preferences.menuBarEnabled)
  const usagePreferencesLoaded = useUsageSummaryStore((s) => s.preferencesLoaded)
  useEffect(() => {
    const host = getDesktopHost()
    if (!host.isDesktop || !host.usageWidget) return
    let unlistenVisibility: (() => void) | undefined
    let unlistenPrefs: (() => void) | undefined
    let disposed = false

    host.usageWidget.onVisibilityChanged((visible) => {
      useUsageSummaryStore.getState().handleExternalVisibilityChange(visible)
    })
      .then((fn) => {
        if (disposed) fn()
        else unlistenVisibility = fn
      })
      .catch(() => {})

    host.usageWidget.onPreferencesChanged?.(() => {
      void useUsageSummaryStore.getState().hydratePreferences()
    })
      .then((fn) => {
        if (disposed) fn()
        else unlistenPrefs = fn
      })
      .catch(() => {})

    return () => {
      disposed = true
      unlistenVisibility?.()
      unlistenPrefs?.()
    }
  }, [])

  // Re-sync providers.json and active model when the user returns to the window
  // after changing providers externally (e.g. connecting or switching in Magpie).
  useEffect(() => {
    if (!ready) return
    const syncOnReturn = () => {
      if (document.visibilityState === 'hidden') return
      void useProviderStore.getState().syncExternalChanges?.()
    }
    window.addEventListener('focus', syncOnReturn)
    document.addEventListener('visibilitychange', syncOnReturn)
    return () => {
      window.removeEventListener('focus', syncOnReturn)
      document.removeEventListener('visibilitychange', syncOnReturn)
    }
  }, [ready])

  // Keep macOS menu bar / tray usage title fresh while menuBarEnabled is active.
  useEffect(() => {
    if (!desktopRuntime || !ready || !usagePreferencesLoaded || !usageMenuBarEnabled) return
    void useUsageSummaryStore.getState().fetchSummary()
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return
      void useUsageSummaryStore.getState().fetchSummary()
    }, 5 * 60 * 1000)
    return () => window.clearInterval(timer)
  }, [desktopRuntime, ready, usageMenuBarEnabled, usagePreferencesLoaded])

  useEffect(() => {
    const host = getDesktopHost()
    if (!host.isDesktop || !host.pets) return
    let unlisten: (() => void) | undefined
    let disposed = false
    host.pets.onNavigateSession((sessionId) => {
      openDesktopNotificationTarget({ type: 'session', sessionId })
    })
      .then((fn) => {
        if (disposed) fn()
        else unlisten = fn
      })
      .catch(() => {})
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect(() => {
    if (!ready || !desktopRuntime || !isActiveChatTab || !activeTabId) return
    void desktopUiPreferencesApi.updatePetPreferences({ lastSessionId: activeTabId })
      .catch(() => undefined)
  }, [activeTabId, desktopRuntime, isActiveChatTab, ready])

  useKeyboardShortcuts()
  useElectronWindowDragRegions()

  if (!desktopRuntime && h5StartupError) {
    return (
      <H5ConnectionView
        initialServerUrl={h5StartupError.serverUrl}
        error={h5StartupError.message}
        onConnected={() => setBootstrapNonce((value) => value + 1)}
      />
    )
  }

  if (startupError) {
    return <StartupErrorView error={startupError} />
  }

  if (!ready || (shellLayout !== 'desktop' && mobileHandoff !== 'unavailable')) {
    return (
      <div className="app-shell-viewport v6c-main-canvas flex items-center justify-center text-[13px] text-[var(--color-text-tertiary)]">
        {t('app.launching')}
      </div>
    )
  }

  if (shellLayout !== 'desktop') {
    return (
      <>
        <MobileShell
          layout={shellLayout}
          preferencesRequest={desktopUiPreferencesRequest}
          onPreferencesConsumed={consumeDesktopUiPreferencesRequest}
        />
        <TaskEditorHost />
        <ThemeDiyStudioHost />
      </>
    )
  }

  const isRightSidebar = sidebarPosition === 'right'
  const showRightSidebarWindowControls = isRightSidebar && hasCustomWindowControls()

  return (
    <div
      data-sidebar-position={sidebarPosition}
      className={`app-shell app-shell-viewport v6c-ambient-shell flex overflow-hidden${isRightSidebar ? ' flex-row-reverse' : ''}`}
    >
      <div
        id="sidebar-shell"
        ref={sidebarResize.shellRef}
        data-testid="sidebar-shell"
        data-state={sidebarOpen ? 'open' : 'closed'}
        data-position={sidebarPosition}
        data-mobile="false"
        className="sidebar-shell"
      >
        {/* Render the frosted backdrop as a non-wrapping sibling so `<aside>` and
            its macOS `[data-desktop-drag-region]` header are not wrapped inside a
            `backdrop-filter` compositor layer / fixed containing block. */}
        <div
          aria-hidden="true"
          data-testid="sidebar-glass-backdrop"
          className="v6c-sidebar-glass pointer-events-none absolute inset-0"
        />
        <ThemeVisualBackdrop surface="sidebar" />
        <Sidebar
          desktopUiPreferencesRequest={desktopUiPreferencesRequest}
          onDesktopUiPreferencesConsumed={consumeDesktopUiPreferencesRequest}
        />
        <div
          data-testid="sidebar-resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label={t('sidebar.resize')}
          aria-valuenow={sidebarOpen ? sidebarWidth : 0}
          tabIndex={0}
          className="sidebar-resize-handle"
          {...sidebarResize.handleProps}
        />
      </div>
      <main
        id="content-area"
        data-sidebar-state={sidebarOpen ? 'open' : 'closed'}
        data-sidebar-position={sidebarPosition}
        data-canvas-inset="false"
        className={`relative min-w-0 flex-1 flex flex-col overflow-hidden v6c-main-canvas ${
          isWorkspaceFullscreen
            ? ''
            : isRightSidebar
              ? 'border-r border-[var(--color-border)]'
              : 'border-l border-[var(--color-border)]'
        }`}
      >
        <ThemeVisualBackdrop surface="canvas" hideCornerMascot={!isActiveChatTab && activeTab?.type !== 'settings'} />
        <div className="relative z-[3] flex min-h-0 flex-1 flex-col overflow-hidden">
          <WorkspaceHeaderProvider>
            <TabBar />
            <ContentRouter />
          </WorkspaceHeaderProvider>
        </div>
      </main>
      {showRightSidebarWindowControls && (
        <div
          data-testid="app-shell-window-controls"
          className={`absolute right-0 top-0 z-[var(--z-sticky)] flex h-[52px] items-stretch [-webkit-app-region:no-drag] ${
            sidebarOpen ? '' : 'border-b border-[var(--color-border)] bg-[var(--color-surface)]'
          }`}
        >
          <WindowControls />
        </div>
      )}
      <ToastContainer />
      <UpdateChecker />
      <TaskEditorHost />
      <ThemeDiyStudioHost />
    </div>
  )
}
