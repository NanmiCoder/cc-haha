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
  persistRemoteSwitchPreference,
  readRemoteSwitchPreference,
  type BusyPolicy,
} from '../lib/remoteSwitchPreference'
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

type PendingLocalStop = {
  busy: LocalRuntimeBusyState
}

/** What the host is allowed to do with the local service when leaving it. */
type SwitchPolicy = 'auto' | 'stop' | 'keep'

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
  pendingLocalStop: PendingLocalStop | null
  switching: boolean
  switchGeneration: number

  hydrateFromHost: () => Promise<ServerProfilesState | null>
  refreshServerStatus: () => Promise<void>
  saveProfile: (input: ServerProfileSaveInput) => Promise<ServerProfileSummary>
  deleteProfile: (id: string) => Promise<void>
  testConnection: (input: ServerConnectionTestInput) => Promise<ServerConnectionTestResult>
  claimPairing: (input: ServerPairingClaimInput) => Promise<ServerPairingClaimResult>
  /**
   * An explicit `policy` is the user's answer to the busy dialog and is never
   * overridden by the remembered preference. Omitting it resolves the saved
   * preference: `ask` asks the host to confirm, `keep`/`stop` decide up front.
   */
  requestSwitchProfile: (profileId: string, policy?: SwitchPolicy) => Promise<boolean>
  /** Stores the answer the user just gave in the busy dialog as their standing preference. */
  rememberBusyPolicy: (policy: BusyPolicy) => void
  cancelPendingBusySwitch: () => void
  /** Resolves the current busy state so a stop can be confirmed only when it costs something. */
  requestStopLocalService: () => Promise<void>
  confirmStopLocalService: () => Promise<void>
  cancelPendingLocalStop: () => void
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
  useTabStore.getState().saveTabs()
}

const PUBLIC_ACCESS_ACTIVE_STATES = new Set(['connecting', 'online', 'reconnecting'])

/**
 * What stopping the local service right now would cost. Probing is best effort:
 * an unreachable probe reads as idle, because the stop itself is what the user
 * asked for and a failed probe must not block it.
 */
async function readLocalBusyState(): Promise<LocalRuntimeBusyState> {
  const host = getDesktopHost()
  const idle: LocalRuntimeBusyState = {
    localRunning: true,
    activeTasks: 0,
    publicAccessActive: false,
  }
  try {
    const [publicAccess, hostTunnel] = await Promise.all([
      host.publicAccess.getStatus(),
      host.hostTunnel?.getStatus() ?? Promise.resolve(null),
    ])
    const publicAccessActive =
      PUBLIC_ACCESS_ACTIVE_STATES.has(publicAccess.state) ||
      Boolean(hostTunnel?.running || hostTunnel?.starting)
    return { ...idle, publicAccessActive }
  } catch {
    return idle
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
    { useUIStore },
  ] = await Promise.all([
    import('./tabStore'),
    import('./sessionStore'),
    import('./chatStore'),
    import('./providerStore'),
    import('./browserUseStore'),
    import('./uiStore'),
  ])
  useTabStore.getState().resetInMemoryTabsForProfileSwitch()
  useBrowserUseStore.getState().reset()
  useSessionStore.setState({
    sessions: [],
    activeSessionId: null,
    projectHistory: {},
    projectSessionTotals: {},
    projectArchivedTotals: {},
    isLoading: false,
    error: null,
  })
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
  pendingLocalStop: null,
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
    set((current) => ({
      connectionStatus: current.connectionStatus === 'online' ? 'online' : 'connecting',
      lastError: null,
    }))
    try {
      const status = await serverStatusApi.getStatus({ timeout: 8_000 })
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

  requestSwitchProfile: async (profileId, policy) => {
    const host = getDesktopHost()
    if (!host.isDesktop) return false
    if (get().switching) return false

    const remembered = readRemoteSwitchPreference().busyPolicy
    const resolvedPolicy: SwitchPolicy = policy ?? (remembered === 'ask' ? 'auto' : remembered)

    set({ switching: true })
    try {
      await saveOpenTabsBeforeSwitch()
      const outcome = await host.serverProfiles.switchProfile({
        profileId,
        localSidecarPolicy: resolvedPolicy,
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
      // The dialog is answered, so no confirmation may survive the switch.
      set({ pendingBusySwitch: null, pendingLocalStop: null })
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

  rememberBusyPolicy: (policy) => {
    // Only `keep` and `stop` can be remembered; `ask` is what the dialog is.
    if (policy === 'ask') return
    persistRemoteSwitchPreference({
      ...readRemoteSwitchPreference(),
      busyPolicy: policy,
    })
  },

  requestStopLocalService: async () => {
    const host = getDesktopHost()
    if (!host.isDesktop) return
    if (!get().localSidecarRunning) return
    // An idle local service has nothing to lose, so stopping it needs no
    // confirmation; only a running task or a phone connection does.
    const busy = await readLocalBusyState()
    if (busy.activeTasks > 0 || busy.publicAccessActive) {
      set({ pendingLocalStop: { busy } })
      return
    }
    await get().stopLocalSidecar()
  },

  confirmStopLocalService: async () => {
    set({ pendingLocalStop: null })
    await get().stopLocalSidecar()
  },

  cancelPendingLocalStop: () => {
    set({ pendingLocalStop: null })
  },

  stopLocalSidecar: async () => {
    const host = getDesktopHost()
    if (!host.isDesktop) return
    const state = await host.serverProfiles.stopLocalSidecar()
    set({
      localSidecarRunning: state.localSidecarRunning,
      profiles: state.profiles,
      pendingLocalStop: null,
    })
  },
}))

useServerConnectionStore.subscribe((state) => {
  setActiveServerMode(state.activeMode)
  setActiveTabProfileScope(state.activeProfileId)
})
