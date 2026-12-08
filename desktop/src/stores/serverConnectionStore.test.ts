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
import './sessionStore'
import { isRemoteServerMode, useServerConnectionStore } from './serverConnectionStore'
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

    // Open a local tab before switching
    useTabStore.getState().openTab('__scheduled__', 'Scheduled', 'scheduled')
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
    expect(getBaseUrl()).toBe('https://code.example.com')
    expect(getAuthToken()).toBe('cch_srv_secret_admin_token')
    expect(isRemoteServerMode()).toBe(true)
    expect(getActiveTabProfileScope()).toBe('srv-ubuntu')
    expect(useServerConnectionStore.getState().switchGeneration).toBe(1)
    expect(useUIStore.getState().newSessionDraft?.workDir).toBe('/workspace/app')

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
})
