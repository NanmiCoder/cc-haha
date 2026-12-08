import { create } from 'zustand'
import { getBaseUrl, setAuthToken, setBaseUrl } from '../api/client'
import { serverStatusApi, type ServerCapabilitiesResponse, type ServerHostInfoResponse } from '../api/serverStatus'
import { wsManager } from '../api/websocket'
import { getDesktopHost } from '../lib/desktopHost'
import {
  LOCAL_SERVER_PROFILE_ID,
  isInsecurePublicHttpServerUrl,
} from '../lib/desktopHost/serverProfileConfiguration'
import type {
  LocalRuntimeBusyState,
  ServerConnectionTestInput,
  ServerConnectionTestResult,
  ServerPairingClaimInput,
  ServerPairingClaimResult,
  ServerProfileMode,
  ServerProfileSaveInput,
  ServerProfileSummary,
  ServerProfilesState,
} from '../lib/desktopHost/types'
import { invalidateRecentProjectsCache } from '../lib/recentProjectsCache'
import {
  isRemoteServerMode,
  setActiveServerMode,
  setActiveTabProfileScope,
} from '../lib/serverModeState'

export { isRemoteServerMode }

export const SUPPORTED_SERVER_PROTOCOL_VERSION = 1

const DEFAULT_LOCAL_CAPABILITIES: ServerCapabilitiesResponse = {
  remoteAdmin: true,
  filesystemBrowse: true,
  filesystemMkdir: true,
  inlineAttachments: true,
  managedAdapters: true,
  remoteTerminal: false,
  headlessOAuth: false,
  localOpenWith: true,
  computerUse: true,
  workspaceBrowserBridge: true,
}

const DEFAULT_REMOTE_CAPABILITIES: ServerCapabilitiesResponse = {
  remoteAdmin: true,
  filesystemBrowse: true,
  filesystemMkdir: true,
  inlineAttachments: true,
  managedAdapters: true,
  remoteTerminal: false,
  headlessOAuth: false,
  localOpenWith: false,
  computerUse: false,
  workspaceBrowserBridge: false,
}

type ConnectionStatus = 'idle' | 'connecting' | 'online' | 'error'

type PendingBusySwitch = {
  targetProfileId: string
  busy: LocalRuntimeBusyState
}

type ServerConnectionStore = {
  initialized: boolean
  activeProfileId: string
  activeMode: ServerProfileMode
  localSidecarRunning: boolean
  profiles: ServerProfileSummary[]
  connectionStatus: ConnectionStatus
  lastError: string | null
  latencyMs: number | null
  serverVersion: string | null
  protocolVersion: number | null
  protocolCompatible: boolean
  hostInfo: ServerHostInfoResponse | null
  capabilities: ServerCapabilitiesResponse
  workspaceRoots: string[]
  insecurePublicHttp: boolean
  pendingBusySwitch: PendingBusySwitch | null
  switching: boolean
  switchGeneration: number

  hydrateFromHost: () => Promise<ServerProfilesState | null>
  refreshServerStatus: () => Promise<void>
  saveProfile: (input: ServerProfileSaveInput) => Promise<ServerProfileSummary>
  deleteProfile: (id: string) => Promise<void>
  testConnection: (input: ServerConnectionTestInput) => Promise<ServerConnectionTestResult>
  claimPairing: (input: ServerPairingClaimInput) => Promise<ServerPairingClaimResult>
  requestSwitchProfile: (profileId: string, policy?: 'auto' | 'stop' | 'keep') => Promise<boolean>
  cancelPendingBusySwitch: () => void
  stopLocalSidecar: () => Promise<void>
}

function applyProfilesState(
  state: ServerProfilesState,
  set: (partial: Partial<ServerConnectionStore>) => void,
  previousActiveProfileId?: string,
) {
  setActiveTabProfileScope(state.activeProfileId)
  setActiveServerMode(state.activeMode)
  const activeProfile = state.profiles.find((entry) => entry.id === state.activeProfileId)
  const insecurePublicHttp =
    state.activeMode === 'remote' && activeProfile
      ? isInsecurePublicHttpServerUrl(activeProfile.baseUrl)
      : false
  const profileChanged = previousActiveProfileId !== undefined && previousActiveProfileId !== state.activeProfileId
  set({
    initialized: true,
    activeProfileId: state.activeProfileId,
    activeMode: state.activeMode,
    localSidecarRunning: state.localSidecarRunning,
    profiles: state.profiles,
    insecurePublicHttp,
    capabilities: state.activeMode === 'remote' ? DEFAULT_REMOTE_CAPABILITIES : DEFAULT_LOCAL_CAPABILITIES,
    ...(profileChanged
      ? {
          hostInfo: null,
          workspaceRoots: [],
          serverVersion: null,
          protocolVersion: null,
          protocolCompatible: true,
          latencyMs: null,
          lastError: null,
        }
      : {}),
  })
}

async function saveOpenTabsBeforeSwitch() {
  const { useTabStore } = await import('./tabStore')
  const tabStore = useTabStore.getState()
  // Never overwrite a remote profile's persisted tabs with [] when switching
  // away before restoreTabs() ever ran (e.g. from startup recovery).
  if (tabStore.tabs.length > 0) {
    tabStore.saveTabs()
  }
}

async function resetStoresForServerSwitch(defaultWorkDir?: string | null) {
  wsManager.disconnectAll()
  invalidateRecentProjectsCache()
  const [
    { useTabStore },
    { useSessionStore },
    { useChatStore },
    { useProviderStore },
    { useBrowserUseStore },
    { useTeamStore },
    { useTeamPlanStore },
    { useUIStore },
    { useGitPrStatusStore },
  ] = await Promise.all([
    import('./tabStore'),
    import('./sessionStore'),
    import('./chatStore'),
    import('./providerStore'),
    import('./browserUseStore'),
    import('./teamStore'),
    import('./teamPlanStore'),
    import('./uiStore'),
    import('./gitPrStatusStore'),
  ])
  useTabStore.getState().resetInMemoryTabsForProfileSwitch()
  useBrowserUseStore.getState().reset()
  useTeamStore.getState().clearTeam()
  useTeamPlanStore.getState().reset()
  useGitPrStatusStore.getState().clearStatuses()
  useSessionStore.getState().resetForServerSwitch()
  useChatStore.setState({
    sessions: {},
  })
  useProviderStore.setState({
    hasLoadedProviders: false,
  })
  useUIStore.setState({
    newSessionDraft: defaultWorkDir
      ? { workDir: defaultWorkDir, revision: Date.now(), hasContent: false }
      : null,
    draftWorkspaceRequest: null,
  })
}

let hostSubscriptionInstalled = false

export const useServerConnectionStore = create<ServerConnectionStore>((set, get) => ({
  initialized: false,
  activeProfileId: LOCAL_SERVER_PROFILE_ID,
  activeMode: 'local',
  localSidecarRunning: true,
  profiles: [],
  connectionStatus: 'idle',
  lastError: null,
  latencyMs: null,
  serverVersion: null,
  protocolVersion: null,
  protocolCompatible: true,
  hostInfo: null,
  capabilities: DEFAULT_LOCAL_CAPABILITIES,
  workspaceRoots: [],
  insecurePublicHttp: false,
  pendingBusySwitch: null,
  switching: false,
  switchGeneration: 0,

  hydrateFromHost: async () => {
    const host = getDesktopHost()
    if (!host.isDesktop) return null
    try {
      const prevProfileId = get().activeProfileId
      const state = await host.serverProfiles.getState()
      applyProfilesState(state, set, prevProfileId)
      if (!hostSubscriptionInstalled) {
        hostSubscriptionInstalled = true
        void host.serverProfiles.onProfileChanged((nextState) => {
          set({
            activeProfileId: nextState.activeProfileId,
            activeMode: nextState.activeMode,
            localSidecarRunning: nextState.localSidecarRunning,
            profiles: nextState.profiles,
          })
        }).catch(() => {
          hostSubscriptionInstalled = false
        })
      }
      return state
    } catch {
      return null
    }
  },

  refreshServerStatus: async () => {
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const generationAtStart = get().switchGeneration
    const profileAtStart = get().activeProfileId
    const isStale = () =>
      get().switchGeneration !== generationAtStart || get().activeProfileId !== profileAtStart
    set((current) => ({
      connectionStatus: current.connectionStatus === 'online' ? 'online' : 'connecting',
      lastError: null,
    }))
    try {
      const status = await serverStatusApi.getStatus({ timeout: 8_000 })
      if (isStale()) return
      const elapsed = Math.max(
        1,
        Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt),
      )
      const mode = get().activeMode
      const protocolVersion = status.protocolVersion ?? null
      const protocolCompatible =
        protocolVersion === null || protocolVersion === SUPPORTED_SERVER_PROTOCOL_VERSION
      set({
        connectionStatus: 'online',
        lastError: null,
        latencyMs: elapsed,
        serverVersion: status.version ?? null,
        protocolVersion,
        protocolCompatible,
        hostInfo: status.hostInfo ?? null,
        capabilities: status.capabilities
          ? {
              ...(mode === 'remote' ? DEFAULT_REMOTE_CAPABILITIES : DEFAULT_LOCAL_CAPABILITIES),
              ...status.capabilities,
              ...(mode === 'remote'
                ? { localOpenWith: false, workspaceBrowserBridge: false }
                : {}),
            }
          : mode === 'remote'
            ? DEFAULT_REMOTE_CAPABILITIES
            : DEFAULT_LOCAL_CAPABILITIES,
        workspaceRoots: status.workspaceRoots ?? [],
        insecurePublicHttp: mode === 'remote' ? isInsecurePublicHttpServerUrl(getBaseUrl()) : false,
      })
    } catch (error) {
      if (isStale()) return
      set({
        connectionStatus: 'error',
        lastError: error instanceof Error ? error.message : String(error),
      })
    }
  },

  saveProfile: async (input) => {
    const host = getDesktopHost()
    const { profile, state } = await host.serverProfiles.save(input)
    set({
      activeProfileId: state.activeProfileId,
      activeMode: state.activeMode,
      localSidecarRunning: state.localSidecarRunning,
      profiles: state.profiles,
    })
    return profile
  },

  deleteProfile: async (id) => {
    const host = getDesktopHost()
    const wasActive = get().activeProfileId === id
    if (wasActive) {
      await saveOpenTabsBeforeSwitch()
    }
    const prevProfileId = get().activeProfileId
    const result = await host.serverProfiles.delete(id)
    applyProfilesState(result.state, set, prevProfileId)
    if (result.switchedToLocal && result.serverUrl) {
      setBaseUrl(result.serverUrl)
      setAuthToken(result.authToken ?? null)
      await resetStoresForServerSwitch(null)
      set((s) => ({ switchGeneration: s.switchGeneration + 1 }))
      void get().refreshServerStatus()
    }
  },

  testConnection: async (input) => {
    return getDesktopHost().serverProfiles.testConnection(input)
  },

  claimPairing: async (input) => {
    return getDesktopHost().serverProfiles.claimPairing(input)
  },

  requestSwitchProfile: async (profileId, policy = 'auto') => {
    const host = getDesktopHost()
    if (!host.isDesktop) return false
    if (get().switching) return false

    set({ switching: true })
    try {
      await saveOpenTabsBeforeSwitch()
      const outcome = await host.serverProfiles.switchProfile({
        profileId,
        localSidecarPolicy: policy,
      })
      if (outcome.status === 'confirm_local_busy') {
        set({
          pendingBusySwitch: {
            targetProfileId: profileId,
            busy: outcome.busy,
          },
          switching: false,
        })
        return false
      }

      const prevProfileId = get().activeProfileId
      const targetProfile = outcome.state.profiles.find((entry) => entry.id === outcome.state.activeProfileId)
      set({ pendingBusySwitch: null })
      setBaseUrl(outcome.serverUrl)
      setAuthToken(outcome.authToken)
      applyProfilesState(outcome.state, set, prevProfileId)
      await resetStoresForServerSwitch(targetProfile?.defaultWorkDir ?? null)
      set((s) => ({
        connectionStatus: 'connecting',
        latencyMs: null,
        switchGeneration: s.switchGeneration + 1,
      }))
      return true
    } finally {
      set({ switching: false })
    }
  },

  cancelPendingBusySwitch: () => {
    set({ pendingBusySwitch: null })
  },

  stopLocalSidecar: async () => {
    const host = getDesktopHost()
    if (!host.isDesktop) return
    const state = await host.serverProfiles.stopLocalSidecar()
    set({
      localSidecarRunning: state.localSidecarRunning,
      profiles: state.profiles,
    })
  },
}))

useServerConnectionStore.subscribe((state) => {
  setActiveServerMode(state.activeMode)
  setActiveTabProfileScope(state.activeProfileId)
})
