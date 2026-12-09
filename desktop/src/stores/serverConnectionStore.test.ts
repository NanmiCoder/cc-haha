import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthToken, getBaseUrl } from '../api/client'
import { filesToComposerAttachments } from '../lib/composerAttachments'
import { browserHost } from '../lib/desktopHost/browserHost'
import type { DesktopHost, ServerProfilesState } from '../lib/desktopHost/types'
import {
  REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
  persistRemoteSwitchPreference,
  readRemoteSwitchPreference,
} from '../lib/remoteSwitchPreference'
import './chatStore'
import './providerStore'
import { useSessionStore } from './sessionStore'
import { isRemoteServerMode, useServerConnectionStore } from './serverConnectionStore'
import { useTeamPlanStore } from './teamPlanStore'
import { useTeamStore } from './teamStore'
import {
  SERVER_PROFILE_TABS_STORAGE_KEY,
  getActiveTabProfileScope,
  serverProfileTabsStorageKey,
  setActiveTabProfileScope,
  useTabStore,
} from './tabStore'
import { useUIStore } from './uiStore'

describe('useServerConnectionStore & remote workspace isolation', () => {
  const originalDesktopHost = window.desktopHost

  beforeEach(() => {
    window.localStorage.clear()
    setActiveTabProfileScope('local')
    useTabStore.setState({ tabs: [], activeTabId: null })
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
      pendingWindowModeChoice: null,
      switching: false,
      switchGeneration: 0,
    })
  })

  afterEach(() => {
    if (typeof originalDesktopHost === 'undefined') {
      Reflect.deleteProperty(window, 'desktopHost')
    } else {
      window.desktopHost = originalDesktopHost
    }
    setActiveTabProfileScope('local')
    vi.restoreAllMocks()
  })

  const remoteProfile = {
    id: 'srv-ubuntu',
    name: 'Ubuntu Cloud',
    mode: 'remote' as const,
    baseUrl: 'https://code.example.com',
    defaultWorkDir: '/workspace/app',
    tokenSet: true,
    tokenPreview: 'cch_srv_...1234',
    lastConnectedAt: null,
    lastKnownHost: 'ubuntu-node',
    lastKnownOs: 'linux/x64',
    lastKnownVersion: '0.9.2',
  }

  const switchedState: ServerProfilesState = {
    activeProfileId: 'srv-ubuntu',
    activeMode: 'remote',
    localSidecarRunning: false,
    profiles: [remoteProfile],
  }

  /** Records the policy each switch is asked for, then reports a clean switch. */
  function installSwitchHost() {
    const switchProfile = vi.fn().mockResolvedValue({
      status: 'switched' as const,
      state: switchedState,
      serverUrl: 'https://code.example.com',
      authToken: 'cch_srv_secret_admin_token',
    })
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      serverProfiles: { ...browserHost.serverProfiles, switchProfile },
    } as DesktopHost
    return switchProfile
  }

  it('resolves the remembered busy policy instead of asking', async () => {
    const switchProfile = installSwitchHost()

    // `ask` is the automatic policy: the host decides whether to confirm.
    await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu')
    expect(switchProfile).toHaveBeenLastCalledWith({
      profileId: 'srv-ubuntu',
      localSidecarPolicy: 'auto',
    })

    // A remembered choice is applied up front, so the dialog never appears.
    for (const policy of ['keep', 'stop'] as const) {
      window.localStorage.setItem(
        REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
        JSON.stringify({ version: 1, busyPolicy: policy, windowMode: 'ask' }),
      )
      useServerConnectionStore.setState({ switching: false, pendingBusySwitch: null })
      await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu')
      expect(switchProfile).toHaveBeenLastCalledWith({
        profileId: 'srv-ubuntu',
        localSidecarPolicy: policy,
      })
      expect(useServerConnectionStore.getState().pendingBusySwitch).toBeNull()
    }
  })

  it('lets an explicit dialog answer win over the remembered policy', async () => {
    window.localStorage.setItem(
      REMOTE_SWITCH_PREFERENCE_STORAGE_KEY,
      JSON.stringify({ version: 1, busyPolicy: 'keep', windowMode: 'ask' }),
    )
    const switchProfile = installSwitchHost()

    await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu', 'stop')

    expect(switchProfile).toHaveBeenLastCalledWith({
      profileId: 'srv-ubuntu',
      localSidecarPolicy: 'stop',
    })
  })

  it('remembers a busy answer and restores asking once settings say so again', async () => {
    const switchProfile = installSwitchHost()

    // `ask` is what the dialog already is, so there is nothing to remember.
    useServerConnectionStore.getState().rememberBusyPolicy('ask')
    expect(window.localStorage.getItem(REMOTE_SWITCH_PREFERENCE_STORAGE_KEY)).toBeNull()

    useServerConnectionStore.getState().rememberBusyPolicy('keep')
    expect(readRemoteSwitchPreference().busyPolicy).toBe('keep')

    useServerConnectionStore.setState({ switching: false })
    await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu')
    expect(switchProfile).toHaveBeenLastCalledWith({
      profileId: 'srv-ubuntu',
      localSidecarPolicy: 'keep',
    })

    // Settings put it back to "ask", so the next busy switch confirms again.
    persistRemoteSwitchPreference({ busyPolicy: 'ask', windowMode: 'ask' })
    useServerConnectionStore.setState({ switching: false })
    await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu')
    expect(switchProfile).toHaveBeenLastCalledWith({
      profileId: 'srv-ubuntu',
      localSidecarPolicy: 'auto',
    })
  })

  it('stops an idle local service without asking, and confirms once when it is busy', async () => {
    const stopLocalSidecar = vi.fn().mockResolvedValue({
      activeProfileId: 'srv-ubuntu',
      activeMode: 'remote',
      localSidecarRunning: false,
      profiles: [remoteProfile],
    })
    const getStatus = vi.fn().mockResolvedValue({ state: 'disabled' })
    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      publicAccess: { ...browserHost.publicAccess, getStatus },
      hostTunnel: undefined,
      serverProfiles: { ...browserHost.serverProfiles, stopLocalSidecar },
    } as DesktopHost

    // Idle: the stop runs immediately.
    useServerConnectionStore.setState({ localSidecarRunning: true, pendingLocalStop: null })
    await useServerConnectionStore.getState().requestStopLocalService()
    expect(stopLocalSidecar).toHaveBeenCalledTimes(1)
    expect(useServerConnectionStore.getState().pendingLocalStop).toBeNull()

    // A live phone connection costs something, so it asks once.
    stopLocalSidecar.mockClear()
    getStatus.mockResolvedValue({ state: 'online' })
    useServerConnectionStore.setState({ localSidecarRunning: true, pendingLocalStop: null })
    await useServerConnectionStore.getState().requestStopLocalService()
    expect(stopLocalSidecar).not.toHaveBeenCalled()
    expect(useServerConnectionStore.getState().pendingLocalStop).toEqual({
      busy: { localRunning: true, activeTasks: 0, publicAccessActive: true },
    })

    await useServerConnectionStore.getState().confirmStopLocalService()
    expect(stopLocalSidecar).toHaveBeenCalledTimes(1)
    expect(useServerConnectionStore.getState().pendingLocalStop).toBeNull()
  })

  it('leaves no pending confirmation behind after a switch completes', async () => {
    installSwitchHost()
    useServerConnectionStore.setState({
      pendingBusySwitch: {
        targetProfileId: 'srv-ubuntu',
        busy: { localRunning: true, activeTasks: 1, publicAccessActive: false },
      },
      pendingLocalStop: {
        busy: { localRunning: true, activeTasks: 1, publicAccessActive: false },
      },
    })

    await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu', 'keep')

    expect(useServerConnectionStore.getState().pendingBusySwitch).toBeNull()
    expect(useServerConnectionStore.getState().pendingLocalStop).toBeNull()
  })

  it('handles busy local confirmation, isolates open tabs per profile, and seeds remote defaultWorkDir', async () => {
    const remoteState: ServerProfilesState = {
      activeProfileId: 'srv-ubuntu',
      activeMode: 'remote',
      localSidecarRunning: false,
      profiles: [
        {
          id: 'local',
          name: 'Local',
          mode: 'local',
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
          id: 'srv-ubuntu',
          name: 'Ubuntu Cloud',
          mode: 'remote',
          baseUrl: 'https://code.example.com',
          defaultWorkDir: '/workspace/app',
          tokenSet: true,
          tokenPreview: 'cch_srv_...1234',
          lastConnectedAt: null,
          lastKnownHost: 'ubuntu-node',
          lastKnownOs: 'linux/x64',
          lastKnownVersion: '0.9.2',
        },
      ],
    }

    const switchProfileMock = vi.fn()
      .mockResolvedValueOnce({
        status: 'confirm_local_busy' as const,
        busy: { localRunning: true, activeTasks: 1, publicAccessActive: false },
      })
      .mockResolvedValueOnce({
        status: 'switched' as const,
        state: remoteState,
        serverUrl: 'https://code.example.com',
        authToken: 'cch_srv_secret_admin_token',
      })

    const mockHost: DesktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      files: {
        getPathForFile: () => '/Users/local/Desktop/diagram.png',
        readImagePreview: async () => null,
      },
      serverProfiles: {
        ...browserHost.serverProfiles,
        getState: vi.fn().mockResolvedValue({
          ...remoteState,
          activeProfileId: 'local',
          activeMode: 'local',
          localSidecarRunning: true,
        }),
        switchProfile: switchProfileMock,
      },
    }
    window.desktopHost = mockHost

    // Open a local tab and seed both a locally created empty session and a local pinned session before switching
    useTabStore.getState().openTab('__scheduled__', 'Scheduled', 'scheduled')
    useSessionStore.setState({ locallyCreatedEmptySessionIds: new Set(['local-empty-1']) })
    useSessionStore.getState().setPinnedSessionIds(['local-pinned-session'])
    useTeamPlanStore.setState({
      bySession: {
        'local-team-lead': {
          plan: { state: 'running', teamName: 'local-team' } as never,
          loading: false,
          busy: false,
          error: null,
          conflict: false,
        },
      },
    })
    useTeamStore.setState({
      teams: [{ name: 'local-team', createdAt: '2026-10-18T00:00:00.000Z', memberCount: 2, activeCount: 1 } as never],
      teamNameBySession: { 'local-team-lead': 'local-team' },
      workbenchesBySession: {
        'local-team-lead': {
          teamName: 'local-team',
          loading: false,
          error: null,
          snapshots: [],
        },
      },
    } as Partial<ReturnType<typeof useTeamStore.getState>>)
    window.localStorage.setItem('cc-haha-sidebar-pinned-sessions', JSON.stringify(['local-pinned-session']))
    expect(JSON.parse(window.localStorage.getItem('cc-haha-open-tabs')!).openTabs).toHaveLength(1)

    // 1st attempt with auto policy prompts busy dialog
    const firstSwitch = await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu')
    expect(firstSwitch).toBe(false)
    expect(useServerConnectionStore.getState().pendingBusySwitch).toEqual({
      targetProfileId: 'srv-ubuntu',
      busy: { localRunning: true, activeTasks: 1, publicAccessActive: false },
    })

    // 2nd attempt with explicit stop policy completes the switch
    const secondSwitch = await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu', 'stop')
    expect(secondSwitch).toBe(true)
    expect(useSessionStore.getState().locallyCreatedEmptySessionIds.size).toBe(0)
    expect(getBaseUrl()).toBe('https://code.example.com')
    expect(getAuthToken()).toBe('cch_srv_secret_admin_token')
    expect(isRemoteServerMode()).toBe(true)
    expect(getActiveTabProfileScope()).toBe('srv-ubuntu')
    expect(useServerConnectionStore.getState().switchGeneration).toBe(1)
    expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/app')
    expect(useSessionStore.getState().pinnedSessionIds).toEqual([])
    expect(useTeamPlanStore.getState().bySession).toEqual({})
    expect(useTeamStore.getState().workbenchesBySession).toEqual({})
    expect(useTeamStore.getState().teamNameBySession).toEqual({})
    expect(useTeamStore.getState().teams).toEqual([])
    expect(JSON.parse(window.localStorage.getItem('cc-haha-sidebar-pinned-sessions') ?? '[]')).toEqual([])

    // Remote tabs are persisted under their own per-profile key without overwriting local tabs
    expect(useTabStore.getState().tabs).toEqual([])
    useTabStore.getState().openTab('__market__', 'Market', 'market')
    const remoteTabs = JSON.parse(
      window.localStorage.getItem(serverProfileTabsStorageKey('srv-ubuntu'))!,
    )
    expect(remoteTabs.openTabs).toEqual([
      { sessionId: '__market__', title: 'Market', type: 'market' },
    ])
    expect(window.localStorage.getItem(SERVER_PROFILE_TABS_STORAGE_KEY)).toBeNull()
    expect(JSON.parse(window.localStorage.getItem('cc-haha-open-tabs')!).openTabs).toEqual([
      { sessionId: '__scheduled__', title: 'Scheduled', type: 'scheduled' },
    ])

    // In remote mode, dropped/selected File objects upload inline as data URLs instead of sending host-local paths
    const file = new File(['hello-remote'], 'notes.txt', { type: 'text/plain' })
    const attachments = await filesToComposerAttachments([file])
    expect(attachments).toHaveLength(1)
    expect(attachments[0]?.path).toBeUndefined()
    expect(attachments[0]?.data?.startsWith('data:text/plain;base64,')).toBe(true)
  })

  describe('windowed environments', () => {
    /** A host whose workspace-window calls are all observable. */
    function installWindowHost(options: {
      windows?: Array<{ mode: 'local' | 'remote'; profileId: string; visible: boolean }>
      rebind?: (profileId: string, busyPolicy?: string) => unknown
      ownConnection?: { mode: 'local' | 'remote'; profileId: string; serverUrl: string | null; authToken: string | null }
    } = {}) {
      const open = vi.fn().mockResolvedValue({
        mode: 'remote',
        profileId: 'srv-ubuntu',
        serverUrl: 'https://code.example.com',
        visible: true,
        needsReconnect: false,
      })
      const rebindOwnWindow = vi.fn(
        options.rebind ?? ((profileId: string) => ({
          status: 'switched' as const,
          window: { mode: 'remote', profileId, serverUrl: 'https://code.example.com', visible: true, needsReconnect: false },
        })),
      )
      const list = vi.fn().mockResolvedValue(options.windows ?? [])
      const getOwnConnection = vi.fn().mockResolvedValue(
        options.ownConnection ?? {
          mode: 'remote',
          profileId: 'srv-ubuntu',
          serverUrl: 'https://code.example.com',
          authToken: 'cch_srv_secret_admin_token',
        },
      )
      const switchOwnConnection = vi.fn().mockResolvedValue({
        status: 'switched' as const,
        window: { mode: 'remote', profileId: 'srv-ubuntu', serverUrl: 'https://code.example.com', visible: true, needsReconnect: false },
      })
      // The host-level switch channel is main-window gated, so a remote window
      // must never reach it. Local targets go through `serverWindows.open`.
      const switchProfile = vi.fn().mockResolvedValue({
        status: 'switched' as const,
        state: switchedState,
        serverUrl: 'https://code.example.com',
        authToken: 'cch_srv_secret_admin_token',
      })
      window.desktopHost = {
        ...browserHost,
        kind: 'electron',
        isDesktop: true,
        serverProfiles: {
          ...browserHost.serverProfiles,
          switchProfile,
          getState: vi.fn().mockResolvedValue({
            ...switchedState,
            activeProfileId: 'local',
            activeMode: 'local',
            localSidecarRunning: true,
          }),
        },
        serverWindows: {
          open,
          rebindOwnWindow,
          list,
          getOwnConnection,
          switchOwnConnection,
          onWindowsChanged: vi.fn().mockResolvedValue(() => {}),
        },
      } as DesktopHost
      return { open, rebindOwnWindow, list, getOwnConnection, switchOwnConnection, switchProfile }
    }

    it('opens the local window from a remote window instead of switching, and never uses the main-window switch channel', async () => {
      const { open, switchProfile } = installWindowHost({ windows: [] })
      // This window is bound to a remote profile, so `mainWindow` is null and
      // the host-gated `serverProfiles.switchProfile` would throw on the real
      // host. The window-level open path has no such gate.
      useServerConnectionStore.setState({ activeProfileId: 'srv-ubuntu', activeMode: 'remote' })

      const opened = await useServerConnectionStore.getState().requestOpenProfile('local')

      expect(opened).toBe(true)
      expect(open).toHaveBeenCalledWith({ mode: 'local' })
      expect(switchProfile).not.toHaveBeenCalled()
    })

    it('reports failure when the local window cannot be opened', async () => {
      const { open, switchProfile } = installWindowHost({ windows: [] })
      open.mockRejectedValueOnce(new Error('local sidecar failed to start'))
      useServerConnectionStore.setState({ activeProfileId: 'srv-ubuntu', activeMode: 'remote' })

      const opened = await useServerConnectionStore.getState().requestOpenProfile('local')

      expect(opened).toBe(false)
      expect(open).toHaveBeenCalledWith({ mode: 'local' })
      expect(switchProfile).not.toHaveBeenCalled()
    })

    it('shows and focuses an existing window without asking or opening a duplicate', async () => {
      const { open, rebindOwnWindow } = installWindowHost({
        // A hidden window still counts: it kept its connection and session.
        windows: [{ mode: 'remote', profileId: 'srv-ubuntu', visible: false }],
      })

      await useServerConnectionStore.getState().requestOpenProfile('srv-ubuntu')

      expect(open).toHaveBeenCalledWith({ mode: 'remote', profileId: 'srv-ubuntu' })
      expect(rebindOwnWindow).not.toHaveBeenCalled()
      expect(useServerConnectionStore.getState().pendingWindowModeChoice).toBeNull()
    })

    it('asks for a window mode when the target has no window', async () => {
      installWindowHost({ windows: [] })
      useServerConnectionStore.setState({ profiles: [remoteProfile] })

      const switched = await useServerConnectionStore.getState().requestOpenProfile('srv-ubuntu')

      expect(switched).toBe(false)
      expect(useServerConnectionStore.getState().pendingWindowModeChoice).toEqual({
        targetProfileId: 'srv-ubuntu',
        targetName: 'Ubuntu Cloud',
      })
    })

    it('keeps this window untouched on the new-window path and never stops the local service', async () => {
      const { open, rebindOwnWindow } = installWindowHost({ windows: [] })
      useServerConnectionStore.setState({ pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' } })

      await useServerConnectionStore.getState().answerWindowModeChoice('newWindow', false)

      expect(open).toHaveBeenCalledWith({ mode: 'remote', profileId: 'srv-ubuntu' })
      // Opening a window is not a reason to tear the local service down.
      expect(rebindOwnWindow).not.toHaveBeenCalled()
      expect(useServerConnectionStore.getState().activeProfileId).toBe('local')
      expect(useServerConnectionStore.getState().pendingBusySwitch).toBeNull()
    })

    it('repoints this window on the current-window path', async () => {
      const { rebindOwnWindow } = installWindowHost({ windows: [] })
      useServerConnectionStore.setState({ pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' } })

      await useServerConnectionStore.getState().answerWindowModeChoice('currentWindow', false)

      expect(rebindOwnWindow).toHaveBeenCalledWith('srv-ubuntu', undefined)
      // The connection comes from this window's own binding, not a global one.
      expect(getBaseUrl()).toBe('https://code.example.com')
      expect(getAuthToken()).toBe('cch_srv_secret_admin_token')
      expect(isRemoteServerMode()).toBe(true)
      expect(getActiveTabProfileScope()).toBe('srv-ubuntu')
    })

    it('shows the existing window and says so when current-window would duplicate it', async () => {
      const { open, rebindOwnWindow } = installWindowHost({
        windows: [{ mode: 'remote', profileId: 'srv-ubuntu', visible: false }],
      })
      useServerConnectionStore.setState({ pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' } })

      await useServerConnectionStore.getState().answerWindowModeChoice('currentWindow', false)

      expect(rebindOwnWindow).not.toHaveBeenCalled()
      expect(open).toHaveBeenCalledWith({ mode: 'remote', profileId: 'srv-ubuntu' })
      expect(useUIStore.getState().toasts.some((toast) => /already has a window/i.test(toast.message))).toBe(true)
    })

    it('remembers the window mode only when asked, and restores asking once settings reset it', async () => {
      installWindowHost({ windows: [] })
      useServerConnectionStore.setState({ profiles: [remoteProfile] })

      // Answering without ticking the box leaves the preference alone.
      useServerConnectionStore.setState({ pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' } })
      await useServerConnectionStore.getState().answerWindowModeChoice('newWindow', false)
      expect(readRemoteSwitchPreference().windowMode).toBe('ask')

      // Ticking the box records the choice, so the next pick skips the dialog.
      useServerConnectionStore.setState({ pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' } })
      await useServerConnectionStore.getState().answerWindowModeChoice('newWindow', true)
      expect(readRemoteSwitchPreference().windowMode).toBe('newWindow')

      useServerConnectionStore.setState({ switching: false, pendingWindowModeChoice: null })
      await useServerConnectionStore.getState().requestOpenProfile('srv-ubuntu')
      expect(useServerConnectionStore.getState().pendingWindowModeChoice).toBeNull()

      // Settings put it back to "ask", so the next pick asks again.
      persistRemoteSwitchPreference({ busyPolicy: 'ask', windowMode: 'ask' })
      useServerConnectionStore.setState({ switching: false })
      await useServerConnectionStore.getState().requestOpenProfile('srv-ubuntu')
      expect(useServerConnectionStore.getState().pendingWindowModeChoice).not.toBeNull()
    })

    it('cancelling the window-mode dialog records nothing and switches nothing', async () => {
      const { open, rebindOwnWindow } = installWindowHost({ windows: [] })
      useServerConnectionStore.setState({ pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' } })

      useServerConnectionStore.getState().cancelPendingWindowModeChoice()

      expect(useServerConnectionStore.getState().pendingWindowModeChoice).toBeNull()
      expect(open).not.toHaveBeenCalled()
      expect(rebindOwnWindow).not.toHaveBeenCalled()
      expect(readRemoteSwitchPreference().windowMode).toBe('ask')
    })

    it('asks the busy question on the current-window path and replays the rebind once answered', async () => {
      let asked = false
      const { rebindOwnWindow } = installWindowHost({
        windows: [],
        rebind: (profileId: string) => {
          if (!asked) {
            asked = true
            return { status: 'confirm_local_busy' as const, busy: { localRunning: true, activeTasks: 2, publicAccessActive: false } }
          }
          return { status: 'switched' as const, window: { mode: 'remote', profileId, serverUrl: 'https://code.example.com', visible: true, needsReconnect: false } }
        },
      })
      useServerConnectionStore.setState({ pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' } })

      const first = await useServerConnectionStore.getState().answerWindowModeChoice('currentWindow', false)
      expect(first).toBe(false)
      expect(useServerConnectionStore.getState().pendingBusySwitch).toEqual({
        targetProfileId: 'srv-ubuntu',
        busy: { localRunning: true, activeTasks: 2, publicAccessActive: false },
      })

      // Answering the busy dialog completes the window-mode choice already made.
      const second = await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu', 'keep')
      expect(second).toBe(true)
      expect(rebindOwnWindow).toHaveBeenLastCalledWith('srv-ubuntu', 'keep')
      expect(useServerConnectionStore.getState().pendingBusySwitch).toBeNull()
    })

    it('abandons a deferred rebind when the busy question is cancelled', async () => {
      const { rebindOwnWindow } = installWindowHost({
        windows: [],
        rebind: () => ({ status: 'confirm_local_busy' as const, busy: { localRunning: true, activeTasks: 1, publicAccessActive: false } }),
      })
      useServerConnectionStore.setState({ pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' } })
      await useServerConnectionStore.getState().answerWindowModeChoice('currentWindow', false)

      useServerConnectionStore.getState().cancelPendingBusySwitch()
      useServerConnectionStore.setState({ switching: false })
      // A plain switch, not a rebind: the deferred answer was abandoned, so this
      // goes down the ordinary profile-switch path and must not replay the rebind.
      await useServerConnectionStore.getState().requestSwitchProfile('srv-ubuntu', 'keep').catch(() => false)

      // Nothing replays after the user backed out of the busy question.
      expect(rebindOwnWindow).toHaveBeenCalledTimes(1)
    })

    it('resolves this window from its own connection, not the process-wide profile', async () => {
      installWindowHost({
        ownConnection: { mode: 'local', profileId: 'local', serverUrl: 'http://127.0.0.1:3456', authToken: 'local-token' },
      })

      await useServerConnectionStore.getState().hydrateFromHost()

      // The process-wide state says remote; this window is bound to local.
      expect(useServerConnectionStore.getState().activeProfileId).toBe('local')
      expect(useServerConnectionStore.getState().activeMode).toBe('local')
      expect(isRemoteServerMode()).toBe(false)
    })

    it('keeps local-only capabilities in a local window even while the process is remote', async () => {
      installWindowHost({
        ownConnection: { mode: 'local', profileId: 'local', serverUrl: 'http://127.0.0.1:3456', authToken: 'local-token' },
      })

      await useServerConnectionStore.getState().hydrateFromHost()

      const { capabilities } = useServerConnectionStore.getState()
      expect(capabilities.localOpenWith).toBe(true)
      expect(capabilities.computerUse).toBe(true)
      expect(capabilities.workspaceBrowserBridge).toBe(true)
    })

    it('flags a window whose profile changed and reconnects only when the user confirms', async () => {
      const { switchOwnConnection } = installWindowHost()
      useServerConnectionStore.setState({
        activeProfileId: 'srv-ubuntu',
        activeMode: 'remote',
        windowsNeedingReconnect: [],
      })

      // The host reports that the saved profile changed underneath the window.
      // The old connection stays live until the user decides.
      useServerConnectionStore.setState({ windowsNeedingReconnect: ['srv-ubuntu'] })
      expect(useServerConnectionStore.getState().windowsNeedingReconnect).toEqual(['srv-ubuntu'])
      expect(switchOwnConnection).not.toHaveBeenCalled()

      await useServerConnectionStore.getState().reconnectProfileWindow('srv-ubuntu')

      expect(switchOwnConnection).toHaveBeenCalledWith('srv-ubuntu')
      expect(useServerConnectionStore.getState().windowsNeedingReconnect).toEqual([])
    })

    it('leaves the old connection alone when the user dismisses the reconnect prompt', () => {
      installWindowHost()
      useServerConnectionStore.setState({
        activeProfileId: 'srv-ubuntu',
        activeMode: 'remote',
        windowsNeedingReconnect: ['srv-ubuntu'],
      })

      useServerConnectionStore.getState().dismissProfileReconnect('srv-ubuntu')

      expect(useServerConnectionStore.getState().windowsNeedingReconnect).toEqual([])
    })

    it('never reconnects a profile this window is not bound to', async () => {
      const { switchOwnConnection } = installWindowHost()
      useServerConnectionStore.setState({
        activeProfileId: 'local',
        activeMode: 'local',
        windowsNeedingReconnect: ['srv-ubuntu'],
      })

      // Only the window bound to a profile can refresh that binding, so a
      // prompt raised for another window's profile must not act from here.
      await useServerConnectionStore.getState().reconnectProfileWindow('srv-ubuntu')

      expect(switchOwnConnection).not.toHaveBeenCalled()
      expect(useServerConnectionStore.getState().windowsNeedingReconnect).toEqual(['srv-ubuntu'])
    })

    it('restarts the local service and refreshes the status a stopped local window shows', async () => {
      const getServerUrl = vi.fn().mockResolvedValue('http://127.0.0.1:4000')
      const getLocalAccessToken = vi.fn().mockResolvedValue('local-token')
      window.desktopHost = {
        ...browserHost,
        kind: 'electron',
        isDesktop: true,
        runtime: { getServerUrl, getLocalAccessToken },
        serverProfiles: {
          ...browserHost.serverProfiles,
          getState: vi.fn().mockResolvedValue({ ...switchedState, activeProfileId: 'local', activeMode: 'local', localSidecarRunning: true }),
        },
      } as DesktopHost
      useServerConnectionStore.setState({ localSidecarRunning: false, connectionStatus: 'error' })

      await useServerConnectionStore.getState().restartLocalService()

      // The status refresh may re-resolve the URL through the API client's own
      // recovery path, so this asserts the restart used it, not an exact count.
      expect(getServerUrl).toHaveBeenCalled()
      expect(getBaseUrl()).toBe('http://127.0.0.1:4000')
      // The restart path itself re-resolves the API client and clears the
      // "stopped" state. Whether the follow-up status probe reaches a server is
      // a separate concern this unit test has no server for.
      expect(useServerConnectionStore.getState().localSidecarRunning).toBe(true)
    })
  })

  it('preserves persisted remote tabs when switching back to local from failed startup before tabs load', async () => {
    const localState: ServerProfilesState = {
      activeProfileId: 'local',
      activeMode: 'local',
      localSidecarRunning: true,
      profiles: [
        {
          id: 'local',
          name: 'Local',
          mode: 'local',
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
          name: 'LAN PC',
          mode: 'remote',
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

    // Seed saved tabs for the offline LAN profile while in-memory tabs remain empty (startup never finished)
    window.localStorage.setItem(
      serverProfileTabsStorageKey('srv-lan'),
      JSON.stringify({
        openTabs: [{ sessionId: 'remote-sess-1', title: 'Remote task', type: 'session' }],
        activeTabId: 'remote-sess-1',
      }),
    )
    setActiveTabProfileScope('srv-lan')
    useTabStore.setState({ tabs: [], activeTabId: null })
    useServerConnectionStore.setState({
      initialized: true,
      activeProfileId: 'srv-lan',
      activeMode: 'remote',
      localSidecarRunning: false,
      profiles: localState.profiles,
      connectionStatus: 'error',
    })

    window.desktopHost = {
      ...browserHost,
      kind: 'electron',
      isDesktop: true,
      serverProfiles: {
        ...browserHost.serverProfiles,
        switchProfile: vi.fn().mockResolvedValue({
          status: 'switched' as const,
          state: localState,
          serverUrl: 'http://127.0.0.1:3456',
          authToken: 'local-token',
        }),
      },
    }

    const switched = await useServerConnectionStore.getState().requestSwitchProfile('local')
    expect(switched).toBe(true)
    const savedRemoteTabs = JSON.parse(window.localStorage.getItem(serverProfileTabsStorageKey('srv-lan'))!)
    expect(savedRemoteTabs.openTabs).toEqual([
      { sessionId: 'remote-sess-1', title: 'Remote task', type: 'session' },
    ])
  })

  it('ignores stale refreshServerStatus rejections after switching to another profile', async () => {
    const { serverStatusApi } = await import('../api/serverStatus')
    let rejectStale!: (error: Error) => void
    const getStatusSpy = vi.spyOn(serverStatusApi, 'getStatus').mockImplementationOnce(
      () => new Promise((_resolve, reject) => {
        rejectStale = reject
      }),
    )

    useServerConnectionStore.setState({
      initialized: true,
      activeProfileId: 'srv-lan',
      activeMode: 'remote',
      connectionStatus: 'connecting',
      switchGeneration: 1,
    })

    const refreshPromise = useServerConnectionStore.getState().refreshServerStatus()

    // Simulate switching to Local before the old remote status request settles
    useServerConnectionStore.setState({
      activeProfileId: 'local',
      activeMode: 'local',
      connectionStatus: 'online',
      lastError: null,
      switchGeneration: 2,
    })

    rejectStale(new Error('remote host unreachable'))
    await refreshPromise

    expect(useServerConnectionStore.getState().connectionStatus).toBe('online')
    expect(useServerConnectionStore.getState().lastError).toBeNull()
    getStatusSpy.mockRestore()
  })
})
