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

/** How the user wants a remote environment to appear. */
type PendingWindowModeChoice = {
  targetProfileId: string
  targetName: string
}

/** What the host is allowed to do with the local service when leaving it. */
type SwitchPolicy = 'auto' | 'stop' | 'keep'

/** A chosen answer to the window-mode dialog, replayed once the busy question is settled. */
type DeferredWindowMode = {
  profileId: string
  policy?: SwitchPolicy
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
  pendingLocalStop: PendingLocalStop | null
  pendingWindowModeChoice: PendingWindowModeChoice | null
  switching: boolean
  switchGeneration: number
  /**
   * Profile ids whose open window still holds the address and token it
   * connected with, after the saved profile changed underneath it. The old
   * connection stays alive until the user chooses to reconnect.
   */
  windowsNeedingReconnect: string[]

  hydrateFromHost: () => Promise<ServerProfilesState | null>
  refreshServerStatus: () => Promise<void>
  saveProfile: (input: ServerProfileSaveInput) => Promise<ServerProfileSummary>
  deleteProfile: (id: string) => Promise<void>
  /** Reconnects the window bound to `profileId` to the profile's saved connection. */
  reconnectProfileWindow: (profileId: string) => Promise<boolean>
  /** Leaves a flagged window on its old connection. */
  dismissProfileReconnect: (profileId: string) => void
  testConnection: (input: ServerConnectionTestInput) => Promise<ServerConnectionTestResult>
  claimPairing: (input: ServerPairingClaimInput) => Promise<ServerPairingClaimResult>
  /**
   * An explicit `policy` is the user's answer to the busy dialog and is never
   * overridden by the remembered preference. Omitting it resolves the saved
   * preference: `ask` asks the host to confirm, `keep`/`stop` decide up front.
   *
   * Selecting a remote environment routes through the window-mode flow first, so
   * this only switches connections in place when the target already is this
   * window's environment or the target is local.
   */
  requestSwitchProfile: (profileId: string, policy?: SwitchPolicy) => Promise<boolean>
  /**
   * The entry point for picking an environment in the switcher. A remote target
   * that already has a window is shown and focused without asking; otherwise
   * the remembered `windowMode` decides, falling back to the dialog.
   */
  requestOpenProfile: (profileId: string) => Promise<boolean>
  /** Answers the window-mode dialog. `remember` writes the standing preference. */
  answerWindowModeChoice: (mode: 'newWindow' | 'currentWindow', remember: boolean) => Promise<boolean>
  cancelPendingWindowModeChoice: () => void
  /** Stores the answer the user just gave in the busy dialog as their standing preference. */
  rememberBusyPolicy: (policy: BusyPolicy) => void
  cancelPendingBusySwitch: () => void
  /** Resolves the current busy state so a stop can be confirmed only when it costs something. */
  requestStopLocalService: () => Promise<void>
  confirmStopLocalService: () => Promise<void>
  cancelPendingLocalStop: () => void
  stopLocalSidecar: () => Promise<void>
  /**
   * Boots the local service for a local window that finds it stopped.
   *
   * There is no explicit start channel: `runtime.getServerUrl()` resolves the
   * local sidecar and starts it when it is not running, so this re-resolves the
   * API client's base URL and refreshes the status the window displays.
   */
  restartLocalService: () => Promise<void>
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

/**
 * Shows and focuses the window that already owns `profileId`.
 *
 * This window keeps its environment: the target is a separate window with its
 * own connection and session, so nothing here may reset this window's stores or
 * adopt the target's connection.
 */
async function focusExistingWindow(profileId: string): Promise<boolean> {
  const host = getDesktopHost()
  try {
    await host.serverWindows.open({ mode: 'remote', profileId })
    return true
  } catch {
    return false
  }
}

/**
 * Carries out a window-mode answer.
 *
 * `newWindow` leaves this window on its current environment and never touches
 * the local service, which is why no busy question is asked on that path.
 * `currentWindow` repoints this window, so leaving local does cost the local
 * service and the busy policy applies.
 */
async function runWindowMode(mode: 'newWindow' | 'currentWindow', profileId: string): Promise<boolean> {
  const host = getDesktopHost()
  const remembered = readRemoteSwitchPreference().busyPolicy
  const resolvedPolicy: SwitchPolicy = remembered === 'ask' ? 'auto' : remembered
  const busyPolicy = remembered === 'ask' ? undefined : remembered

  if (mode === 'newWindow') {
    // Opening a window is never a reason to tear down the local service, so
    // this path deliberately carries no busy policy at all.
    try {
      await host.serverWindows.open({ mode: 'remote', profileId })
      return true
    } catch {
      return false
    }
  }

  const store = useServerConnectionStore.getState()
  if (store.switching) return false

  // Repointing this window at an environment that already has one would leave
  // two windows on the same profile, so the existing window wins and the user
  // is told why this window did not change.
  const windows = await host.serverWindows.list().catch(() => null)
  if (windows?.some((window) => window.mode === 'remote' && window.profileId === profileId)) {
    const { useUIStore } = await import('./uiStore')
    const { t } = await import('../i18n')
    useUIStore.getState().addToast({
      type: 'info',
      message: t('serverConnection.windowAlreadyOpenNotice'),
    })
    return focusExistingWindow(profileId)
  }

  useServerConnectionStore.setState({ switching: true })
  try {
    await saveOpenTabsBeforeSwitch()
    const outcome = await host.serverWindows.rebindOwnWindow(profileId, busyPolicy)
    if (outcome.status === 'confirm_local_busy') {
      // The window-mode answer is settled, so it is replayed once the busy
      // question is answered rather than asking the user to choose again.
      deferredWindowMode = { profileId, policy: resolvedPolicy }
      useServerConnectionStore.setState({
        pendingBusySwitch: { targetProfileId: profileId, busy: outcome.busy },
        switching: false,
      })
      return false
    }
    await applyOwnWindowConnection(profileId)
    return true
  } finally {
    useServerConnectionStore.setState({ switching: false })
  }
}

/**
 * Adopts the connection this window now owns after it was repointed.
 *
 * The base URL and token come from the window's own connection rather than from
 * any process-wide active profile, so a second window cannot redirect this one.
 */
async function applyOwnWindowConnection(profileId: string): Promise<void> {
  const host = getDesktopHost()
  const connection = await host.serverWindows.getOwnConnection().catch(() => null)
  const state = await host.serverProfiles.getState()
  const prevProfileId = useServerConnectionStore.getState().activeProfileId
  const ownProfileId = connection?.profileId ?? profileId
  const targetProfile = state.profiles.find((entry) => entry.id === ownProfileId)

  if (connection?.serverUrl) {
    setBaseUrl(connection.serverUrl)
    setAuthToken(connection.authToken)
  }
  useServerConnectionStore.setState({ pendingBusySwitch: null, pendingLocalStop: null })
  applyProfilesState(
    {
      ...state,
      activeProfileId: ownProfileId,
      activeMode: connection?.mode ?? state.activeMode,
    },
    useServerConnectionStore.setState,
    prevProfileId,
  )
  await resetStoresForServerSwitch(targetProfile?.defaultWorkDir ?? null)
  useServerConnectionStore.setState((s) => ({
    connectionStatus: 'connecting',
    latencyMs: null,
    switchGeneration: s.switchGeneration + 1,
  }))
}

/**
 * Finishes a rebind whose busy question has now been answered.
 *
 * The policy is passed through as the user's explicit answer, so the host no
 * longer has to ask a second time.
 */
async function replayDeferredRebind(
  profileId: string,
  busyPolicy: 'keep' | 'stop' | undefined,
): Promise<boolean> {
  const host = getDesktopHost()
  useServerConnectionStore.setState({ switching: true })
  try {
    const outcome = await host.serverWindows.rebindOwnWindow(profileId, busyPolicy)
    if (outcome.status === 'confirm_local_busy') {
      useServerConnectionStore.setState({
        pendingBusySwitch: { targetProfileId: profileId, busy: outcome.busy },
        switching: false,
      })
      return false
    }
    await applyOwnWindowConnection(profileId)
    return true
  } finally {
    useServerConnectionStore.setState({ switching: false })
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
  ] = await Promise.all([
    import('./tabStore'),
    import('./sessionStore'),
    import('./chatStore'),
    import('./providerStore'),
    import('./browserUseStore'),
    import('./teamStore'),
    import('./teamPlanStore'),
    import('./uiStore'),
  ])
  useTabStore.getState().resetInMemoryTabsForProfileSwitch()
  useBrowserUseStore.getState().reset()
  useTeamStore.getState().clearTeam()
  useTeamPlanStore.getState().reset()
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
let windowsSubscriptionInstalled = false

/** A window-mode answer waiting on the busy question before it can be replayed. */
let deferredWindowMode: DeferredWindowMode | null = null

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
  pendingWindowModeChoice: null,
  switching: false,
  switchGeneration: 0,
  windowsNeedingReconnect: [],

  hydrateFromHost: async () => {
    const host = getDesktopHost()
    if (!host.isDesktop) return null
    try {
      const prevProfileId = get().activeProfileId
      const state = await host.serverProfiles.getState()
      // The profile list and the local service are process-wide, but which
      // environment *this* window shows is this window's own connection. A
      // remote window must never adopt the process-wide active profile just
      // because another window switched.
      const own = await host.serverWindows?.getOwnConnection().catch(() => null) ?? null
      applyProfilesState(
        { ...state, activeProfileId: own?.profileId ?? state.activeProfileId, activeMode: own?.mode ?? state.activeMode },
        set,
        prevProfileId,
      )
      if (!hostSubscriptionInstalled) {
        hostSubscriptionInstalled = true
        void host.serverProfiles.onProfileChanged((nextState) => {
          // Only the shared facts are adopted; this window's own connection is
          // left alone so two windows on different profiles never overwrite
          // each other's environment.
          set({
            localSidecarRunning: nextState.localSidecarRunning,
            profiles: nextState.profiles,
          })
        }).catch(() => {
          hostSubscriptionInstalled = false
        })
      }
      if (!windowsSubscriptionInstalled && host.serverWindows?.onWindowsChanged) {
        windowsSubscriptionInstalled = true
        void host.serverWindows.onWindowsChanged((change) => {
          if (change.type === 'local-service-changed') {
            set({ localSidecarRunning: change.running })
            return
          }
          if (change.type === 'needs-reconnect') {
            // The window keeps working on the connection it already has; the
            // user decides whether to pick up the edited profile.
            set((state) => ({
              windowsNeedingReconnect: state.windowsNeedingReconnect.includes(change.window.profileId)
                ? state.windowsNeedingReconnect
                : [...state.windowsNeedingReconnect, change.window.profileId],
            }))
            return
          }
          if (change.type === 'window-destroyed') {
            set((state) => ({
              windowsNeedingReconnect: state.windowsNeedingReconnect
                .filter((id) => id !== change.window.profileId),
            }))
          }
        }).catch(() => {
          windowsSubscriptionInstalled = false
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

  /**
   * Reconnects this window to its own profile's saved connection.
   *
   * Only the window bound to the profile can refresh that binding — the host
   * scopes connection switches to the calling window — so this is a no-op when
   * the flagged profile is not this window's environment.
   */
  reconnectProfileWindow: async (profileId) => {
    const host = getDesktopHost()
    if (!host.isDesktop) return false
    if (get().activeProfileId !== profileId) return false
    try {
      await host.serverWindows.switchOwnConnection(profileId)
      set((state) => ({
        windowsNeedingReconnect: state.windowsNeedingReconnect.filter((id) => id !== profileId),
      }))
      void get().refreshServerStatus()
      return true
    } catch {
      return false
    }
  },

  dismissProfileReconnect: (profileId) => {
    // The old connection stays live; the user just chose not to pick up the
    // edited profile yet.
    set((state) => ({
      windowsNeedingReconnect: state.windowsNeedingReconnect.filter((id) => id !== profileId),
    }))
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

    // A window-mode answer that was waiting on the busy question replays here,
    // so answering the busy dialog completes the switch the user already chose.
    if (deferredWindowMode && deferredWindowMode.profileId === profileId) {
      const deferred = deferredWindowMode
      deferredWindowMode = null
      const busyPolicy = policy ?? deferred.policy
      const resolvedBusyPolicy =
        busyPolicy === 'keep' || busyPolicy === 'stop' ? busyPolicy : undefined
      return replayDeferredRebind(profileId, resolvedBusyPolicy)
    }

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

  requestOpenProfile: async (profileId) => {
    const host = getDesktopHost()
    if (!host.isDesktop) return false
    if (get().switching) return false
    if (profileId === get().activeProfileId) return false

    // Local is a window in its own right, never a rebind of this (possibly
    // remote) window. Opening it boots/reuses the local sidecar and
    // creates/focuses the local window; the host then restores that window as
    // `mainWindow`, so profile management becomes reachable again. Unlike the
    // profile-switch channel, `server-windows:open` is not main-window gated.
    if (profileId === LOCAL_SERVER_PROFILE_ID) {
      if (!host.serverWindows?.open) {
        return get().requestSwitchProfile(LOCAL_SERVER_PROFILE_ID)
      }
      try {
        await host.serverWindows.open({ mode: 'local' })
        return true
      } catch {
        return false
      }
    }

    const windows = await host.serverWindows.list().catch(() => null)
    if (!windows) return get().requestSwitchProfile(profileId)
    // A hidden window still counts as existing: it keeps its connection and
    // session, so showing it is always better than opening a duplicate.
    if (windows.some((window) => window.mode === 'remote' && window.profileId === profileId)) {
      return focusExistingWindow(profileId)
    }

    const remembered = readRemoteSwitchPreference().windowMode
    if (remembered === 'ask') {
      const target = get().profiles.find((entry) => entry.id === profileId)
      set({ pendingWindowModeChoice: { targetProfileId: profileId, targetName: target?.name ?? profileId } })
      return false
    }
    return runWindowMode(remembered, profileId)
  },

  answerWindowModeChoice: async (mode, remember) => {
    const pending = get().pendingWindowModeChoice
    if (!pending) return false
    set({ pendingWindowModeChoice: null })
    if (remember) {
      persistRemoteSwitchPreference({
        ...readRemoteSwitchPreference(),
        windowMode: mode,
      })
    }
    return runWindowMode(mode, pending.targetProfileId)
  },

  cancelPendingWindowModeChoice: () => {
    set({ pendingWindowModeChoice: null })
  },

  cancelPendingBusySwitch: () => {
    // Cancelling the busy question also abandons the window-mode answer that
    // was waiting on it, so nothing replays after the user backed out.
    deferredWindowMode = null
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

  restartLocalService: async () => {
    const host = getDesktopHost()
    if (!host.isDesktop) return
    set({ connectionStatus: 'connecting', lastError: null })
    try {
      // No explicit start channel exists: resolving the local server URL boots
      // the sidecar when it is not running, so the same call both starts the
      // service and re-points this window's API client at it.
      const serverUrl = await host.runtime.getServerUrl()
      const token = await host.runtime.getLocalAccessToken().catch(() => null)
      setBaseUrl(serverUrl)
      setAuthToken(token)
      const state = await host.serverProfiles.getState()
      set({ localSidecarRunning: state.localSidecarRunning, profiles: state.profiles })
      await get().refreshServerStatus()
    } catch (error) {
      set({
        connectionStatus: 'error',
        lastError: error instanceof Error ? error.message : String(error),
      })
    }
  },
}))

useServerConnectionStore.subscribe((state) => {
  setActiveServerMode(state.activeMode)
  setActiveTabProfileScope(state.activeProfileId)
})
