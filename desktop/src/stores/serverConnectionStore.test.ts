import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthToken, getBaseUrl } from '../api/client'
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
})
