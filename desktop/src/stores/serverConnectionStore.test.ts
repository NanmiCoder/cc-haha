import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getApiUrl, getAuthToken, getBaseUrl, setAuthToken, setBaseUrl } from '../api/client'
import { buildSessionWebSocketUrl, wsManager } from '../api/websocket'
import { filesToComposerAttachments } from '../lib/composerAttachments'
import { browserHost } from '../lib/desktopHost/browserHost'
import type { DesktopHost, ServerProfilesState } from '../lib/desktopHost/types'
import './chatStore'
import './providerStore'
import { useSessionStore } from './sessionStore'
import { isRemoteServerMode, useServerConnectionStore } from './serverConnectionStore'
import { useTeamPlanStore } from './teamPlanStore'
import { useTeamStore } from './teamStore'
import {
  SERVER_PROFILE_TABS_STORAGE_KEY,
  getActiveTabProfileScope,
  setActiveTabProfileScope,
  useTabStore,
} from './tabStore'
import { useUIStore } from './uiStore'

describe('useServerConnectionStore & remote workspace isolation', () => {
  const originalDesktopHost = window.desktopHost
  const originalBaseUrl = getBaseUrl()
  const originalToken = getAuthToken()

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
    setBaseUrl(originalBaseUrl)
    setAuthToken(originalToken)
    if (typeof originalDesktopHost === 'undefined') {
      Reflect.deleteProperty(window, 'desktopHost')
    } else {
      window.desktopHost = originalDesktopHost
    }
    setActiveTabProfileScope('local')
    vi.restoreAllMocks()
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

    // Remote tabs are persisted under cc-haha-server-profile-tabs[srv-ubuntu] without overwriting local tabs
    expect(useTabStore.getState().tabs).toEqual([])
    useTabStore.getState().openTab('__market__', 'Market', 'market')
    const remoteTabsMap = JSON.parse(window.localStorage.getItem(SERVER_PROFILE_TABS_STORAGE_KEY)!)
    expect(remoteTabsMap['srv-ubuntu'].openTabs).toEqual([
      { sessionId: '__market__', title: 'Market', type: 'market' },
    ])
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
      SERVER_PROFILE_TABS_STORAGE_KEY,
      JSON.stringify({
        'srv-lan': {
          openTabs: [{ sessionId: 'remote-sess-1', title: 'Remote task', type: 'session' }],
          activeTabId: 'remote-sess-1',
        },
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

    const { useGitPrStatusStore } = await import('./gitPrStatusStore')
    useGitPrStatusStore.setState({
      statusesBySessionId: {
        'remote-sess-1': {
          sessionId: 'remote-sess-1',
          workDir: '/remote/repo',
          isGitRepo: true,
          branch: 'feat/remote',
          defaultBranch: 'main',
          isDefaultBranch: false,
          isDetachedHead: false,
          headSha: 'abc',
          dirtyFiles: 0,
          ahead: 0,
          behind: 0,
          mergedLocally: false,
          repoFullName: 'org/repo',
          state: 'pr_merged',
          pr: null,
          updatedAt: 1_000,
          ghAvailable: true,
        },
      },
    })

    const switched = await useServerConnectionStore.getState().requestSwitchProfile('local')
    expect(switched).toBe(true)
    expect(useGitPrStatusStore.getState().statusesBySessionId).toEqual({})
    const savedRemoteTabs = JSON.parse(window.localStorage.getItem(SERVER_PROFILE_TABS_STORAGE_KEY)!)
    expect(savedRemoteTabs['srv-lan'].openTabs).toEqual([
      { sessionId: 'remote-sess-1', title: 'Remote task', type: 'session' },
    ])
  })

  it.each([
    ['change URL', 'https://new.example.test/root', undefined],
    ['rotate token', 'https://old.example.test', 'new-token'],
  ] as const)('reconnects both transports when editing the active remote to %s', async (_, baseUrl, token) => {
    const previous = {
      id: 'srv-cloud', name: 'Cloud', mode: 'remote' as const, baseUrl: 'https://old.example.test',
      defaultWorkDir: null, tokenSet: true, tokenPreview: null, lastConnectedAt: null,
      lastKnownHost: null, lastKnownOs: null, lastKnownVersion: null,
    }
    const profile = { ...previous, baseUrl }
    const state: ServerProfilesState = {
      activeProfileId: profile.id, activeMode: 'remote', localSidecarRunning: true, profiles: [profile],
    }
    const switchProfile = vi.fn().mockResolvedValue({
      status: 'switched', state, serverUrl: baseUrl, authToken: token ?? 'old-token',
    })
    window.desktopHost = {
      ...browserHost, kind: 'electron', isDesktop: true,
      serverProfiles: {
        ...browserHost.serverProfiles,
        save: vi.fn().mockResolvedValue({ profile, state }),
        switchProfile,
      },
    }
    const disconnect = vi.spyOn(wsManager, 'disconnectAll')
    setBaseUrl(previous.baseUrl)
    setAuthToken('old-token')
    useServerConnectionStore.setState({
      ...state, profiles: [previous], workspaceRoots: ['/old'], connectionStatus: 'online',
    })
    await useServerConnectionStore.getState().saveProfile({ id: profile.id, name: profile.name, baseUrl, token })
    expect(getApiUrl('/api/status')).toBe(baseUrl + '/api/status')
    const socket = new URL(buildSessionWebSocketUrl('next'))
    expect(socket.origin + socket.pathname).toBe(baseUrl.replace('https:', 'wss:') + '/ws/next')
    expect(socket.searchParams.get('token')).toBe(token ?? 'old-token')
    expect(disconnect).toHaveBeenCalledOnce()
    expect(switchProfile).toHaveBeenCalledWith({ profileId: profile.id, localSidecarPolicy: 'keep' })
    expect(useServerConnectionStore.getState()).toMatchObject({
      switchGeneration: 1, connectionStatus: 'connecting', workspaceRoots: [], profiles: [profile],
    })
  })

  it('does not reconnect for a rename or an inactive profile edit', async () => {
    const profile = {
      id: 'srv-cloud', name: 'Renamed', mode: 'remote' as const, baseUrl: 'https://cloud.example.test',
      defaultWorkDir: null, tokenSet: true, tokenPreview: null, lastConnectedAt: null,
      lastKnownHost: null, lastKnownOs: null, lastKnownVersion: null,
    }
    const other = { ...profile, id: 'srv-other', baseUrl: 'https://other.example.test' }
    const state: ServerProfilesState = {
      activeProfileId: profile.id, activeMode: 'remote', localSidecarRunning: false, profiles: [profile, other],
    }
    const switchProfile = vi.fn()
    window.desktopHost = {
      ...browserHost, kind: 'electron', isDesktop: true,
      serverProfiles: {
        ...browserHost.serverProfiles,
        save: vi.fn().mockResolvedValueOnce({ profile, state }).mockResolvedValueOnce({ profile: other, state }),
        switchProfile,
      },
    }
    setBaseUrl(profile.baseUrl)
    useServerConnectionStore.setState(state)
    await useServerConnectionStore.getState().saveProfile(profile)
    await useServerConnectionStore.getState().saveProfile({ ...other, token: 'other-token' })
    expect(switchProfile).not.toHaveBeenCalled()
    expect(useServerConnectionStore.getState().switchGeneration).toBe(0)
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
