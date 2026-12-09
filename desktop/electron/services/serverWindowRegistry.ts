import type { LocalRuntimeBusyState } from '../../src/lib/desktopHost/types'
import { LOCAL_SERVER_PROFILE_ID } from '../../src/lib/desktopHost/serverProfileConfiguration'
import {
  type WorkspaceWindowLocator,
  workspaceWindowLocatorKey,
} from './windowLocatorKey'

/**
 * Coordinates desktop workspace windows: at most one local window plus one
 * window per remote profile, each bound to its own server connection.
 *
 * Everything that touches the OS is injected — window creation, profile
 * existence, the local service, public access/tunnels, and the busy probe — so
 * this module can be unit tested without Electron and never reads a global
 * singleton or creates a window itself.
 */

export type ServerWindowMode = 'local' | 'remote'

export type ServerWindowLocator = WorkspaceWindowLocator

export type ServerWindowConnection = {
  mode: ServerWindowMode
  /** `LOCAL_SERVER_PROFILE_ID` for the local window, the remote profile id otherwise. */
  profileId: string
  serverUrl: string | null
  authToken: string | null
}

/** The subset of `BrowserWindow` the registry drives. */
export type ServerWindowHandle = {
  show(): void
  focus(): void
  hide(): void
  destroy(): void
  isDestroyed(): boolean
  isVisible(): boolean
  isMinimized?(): boolean
  restore?(): void
}

export type ServerWindowFactory = {
  create(connection: ServerWindowConnection): ServerWindowHandle
}

export type ServerWindowProfileAccess = {
  hasProfile(profileId: string): boolean
}

export type ServerWindowLocalService = {
  start(): Promise<void> | void
  stop(): Promise<void> | void
  isRunning(): boolean
}

export type ServerWindowPublicAccess = {
  stop(): Promise<void> | void
  isActive(): boolean
}

export type ServerWindowSnapshot = {
  mode: ServerWindowMode
  profileId: string
  connection: ServerWindowConnection
  visible: boolean
  needsReconnect: boolean
}

export type ServerWindowStateChange =
  | { type: 'window-opened'; window: ServerWindowSnapshot }
  | { type: 'window-shown'; window: ServerWindowSnapshot }
  | { type: 'window-hidden'; window: ServerWindowSnapshot }
  | { type: 'window-destroyed'; window: ServerWindowSnapshot }
  | { type: 'connection-changed'; window: ServerWindowSnapshot }
  | { type: 'needs-reconnect'; window: ServerWindowSnapshot }
  | { type: 'local-service-changed'; running: boolean }

/**
 * `ask` is the automatic policy: confirm when busy, otherwise stop the local
 * service as part of moving away. `keep` leaves the local service running and
 * `stop` explicitly tears it down.
 */
export type BusyPolicy = 'ask' | 'keep' | 'stop'

export type BusyPolicyDecision =
  | { action: 'proceed'; busy: LocalRuntimeBusyState }
  | { action: 'confirm'; busy: LocalRuntimeBusyState }
  | { action: 'keep'; busy: LocalRuntimeBusyState }
  | { action: 'stopped'; busy: LocalRuntimeBusyState }

export type ServerWindowRegistryOptions = {
  windowFactory: ServerWindowFactory
  profiles: ServerWindowProfileAccess
  localService: ServerWindowLocalService
  publicAccess: ServerWindowPublicAccess
  getBusyState: () => LocalRuntimeBusyState | Promise<LocalRuntimeBusyState>
}

type Entry = {
  locator: ServerWindowLocator
  connection: ServerWindowConnection
  handle: ServerWindowHandle
  needsReconnect: boolean
}

export class ServerWindowRegistry {
  private readonly entries = new Map<string, Entry>()
  private readonly listeners = new Set<(change: ServerWindowStateChange) => void>()

  constructor(private readonly options: ServerWindowRegistryOptions) {}

  onStateChange(listener: (change: ServerWindowStateChange) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** Ensures the window exists, then shows, restores, and focuses it. */
  openWindow(locator: ServerWindowLocator, connection: ServerWindowConnection): ServerWindowSnapshot {
    this.assertConnection(locator, connection)
    if (locator.mode === 'remote' && !this.options.profiles.hasProfile(locator.profileId)) {
      throw new Error(`Unknown server profile: ${locator.profileId}`)
    }

    const key = workspaceWindowLocatorKey(locator)
    let entry = this.entries.get(key)
    if (!entry || entry.handle.isDestroyed()) {
      const handle = this.options.windowFactory.create({ ...connection })
      entry = { locator, connection: { ...connection }, handle, needsReconnect: false }
      this.entries.set(key, entry)
      this.emit({ type: 'window-opened', window: this.snapshot(entry) })
    }

    this.raise(entry)
    const window = this.snapshot(entry)
    this.emit({ type: 'window-shown', window })
    return window
  }

  /** Shows and focuses an existing window without creating one. */
  showWindow(locator: ServerWindowLocator): ServerWindowSnapshot {
    const entry = this.requireEntry(locator)
    this.raise(entry)
    const window = this.snapshot(entry)
    this.emit({ type: 'window-shown', window })
    return window
  }

  /**
   * Hides a window but keeps its registry entry and connection. A native close
   * request is wired to this so closing a workspace window never drops the
   * connection.
   */
  hideWindow(locator: ServerWindowLocator): ServerWindowSnapshot | null {
    const entry = this.entries.get(workspaceWindowLocatorKey(locator))
    if (!entry) return null
    if (!entry.handle.isDestroyed()) entry.handle.hide()
    const window = this.snapshot(entry)
    this.emit({ type: 'window-hidden', window })
    return window
  }

  /** Destroys a window and forgets its connection. */
  destroyWindow(locator: ServerWindowLocator): boolean {
    const key = workspaceWindowLocatorKey(locator)
    const entry = this.entries.get(key)
    if (!entry) return false
    const window = this.snapshot(entry)
    if (!entry.handle.isDestroyed()) entry.handle.destroy()
    this.entries.delete(key)
    this.emit({ type: 'window-destroyed', window })
    return true
  }

  /** Replaces the connection bound to an existing window and clears its reconnect flag. */
  switchConnection(
    locator: ServerWindowLocator,
    connection: ServerWindowConnection,
  ): ServerWindowSnapshot {
    this.assertConnection(locator, connection)
    const entry = this.requireEntry(locator)
    entry.connection = { ...connection }
    entry.needsReconnect = false
    const window = this.snapshot(entry)
    this.emit({ type: 'connection-changed', window })
    return window
  }

  /**
   * Points the window registered under `from` at `to`, re-keying it so the old
   * locator can no longer resolve it.
   *
   * This is the "switch in the current window" path: the window the user is
   * looking at keeps its OS handle and becomes the target environment, instead
   * of a second window being opened for it. The caller decides whether the
   * target already has a window; rebinding onto an occupied locator would
   * orphan that window, so it throws rather than silently dropping one.
   */
  rebindWindow(
    from: ServerWindowLocator,
    to: ServerWindowLocator,
    connection: ServerWindowConnection,
  ): ServerWindowSnapshot {
    this.assertConnection(to, connection)
    if (to.mode === 'remote' && !this.options.profiles.hasProfile(to.profileId)) {
      throw new Error(`Unknown server profile: ${to.profileId}`)
    }
    const fromKey = workspaceWindowLocatorKey(from)
    const toKey = workspaceWindowLocatorKey(to)
    const entry = this.requireEntry(from)
    if (fromKey !== toKey && this.entries.has(toKey)) {
      throw new Error(`A workspace window already exists for ${toKey}`)
    }

    if (fromKey !== toKey) {
      this.entries.delete(fromKey)
      this.entries.set(toKey, entry)
    }
    entry.locator = to
    entry.connection = { ...connection }
    entry.needsReconnect = false
    const window = this.snapshot(entry)
    this.emit({ type: 'connection-changed', window })
    return window
  }

  getSnapshot(locator: ServerWindowLocator): ServerWindowSnapshot | null {
    const entry = this.entries.get(workspaceWindowLocatorKey(locator))
    return entry ? this.snapshot(entry) : null
  }

  getConnection(locator: ServerWindowLocator): ServerWindowConnection | null {
    const entry = this.entries.get(workspaceWindowLocatorKey(locator))
    return entry ? { ...entry.connection } : null
  }

  isVisible(locator: ServerWindowLocator): boolean {
    const entry = this.entries.get(workspaceWindowLocatorKey(locator))
    return entry ? this.snapshot(entry).visible : false
  }

  hasWindow(locator: ServerWindowLocator): boolean {
    return this.entries.has(workspaceWindowLocatorKey(locator))
  }

  listSnapshots(): ServerWindowSnapshot[] {
    return [...this.entries.values()].map((entry) => this.snapshot(entry))
  }

  /**
   * Launch always boots the local service and creates only the local window.
   * It never reconnects a remote profile just because that was last active.
   */
  async startup(
    local: Pick<ServerWindowConnection, 'serverUrl' | 'authToken'>,
  ): Promise<ServerWindowSnapshot> {
    await this.options.localService.start()
    this.emit({ type: 'local-service-changed', running: true })
    return this.openWindow(
      { mode: 'local' },
      {
        mode: 'local',
        profileId: LOCAL_SERVER_PROFILE_ID,
        serverUrl: local.serverUrl,
        authToken: local.authToken,
      },
    )
  }

  /** Explicitly stops public access/tunnels and the local service. */
  async stopLocalService(): Promise<void> {
    await this.options.publicAccess.stop()
    await this.options.localService.stop()
    this.emit({ type: 'local-service-changed', running: false })
  }

  /** App-quit path stops the same local resources as an explicit stop. */
  async shutdown(): Promise<void> {
    await this.stopLocalService()
  }

  /**
   * Final validation of the busy policy when leaving the local service for a
   * remote environment.
   */
  async evaluateBusyPolicy(policy: BusyPolicy): Promise<BusyPolicyDecision> {
    const busy = await this.options.getBusyState()
    if (policy === 'keep') return { action: 'keep', busy }
    if (policy === 'stop') {
      await this.stopLocalService()
      return { action: 'stopped', busy }
    }
    if (busy.activeTasks > 0 || busy.publicAccessActive) return { action: 'confirm', busy }
    if (busy.localRunning) await this.stopLocalService()
    return { action: 'proceed', busy }
  }

  /** Deleting the remote profile a window is bound to destroys that window. */
  handleProfileDeleted(profileId: string): boolean {
    return this.destroyWindow({ mode: 'remote', profileId })
  }

  /** Editing the remote profile a window is bound to flags that window for reconnect. */
  handleProfileUpdated(profileId: string): ServerWindowSnapshot | null {
    const entry = this.entries.get(workspaceWindowLocatorKey({ mode: 'remote', profileId }))
    if (!entry) return null
    entry.needsReconnect = true
    const window = this.snapshot(entry)
    this.emit({ type: 'needs-reconnect', window })
    return window
  }

  private raise(entry: Entry): void {
    const handle = entry.handle
    if (handle.isMinimized?.()) handle.restore?.()
    if (!handle.isVisible()) handle.show()
    handle.focus()
  }

  private requireEntry(locator: ServerWindowLocator): Entry {
    const entry = this.entries.get(workspaceWindowLocatorKey(locator))
    if (!entry) {
      throw new Error(`No workspace window for ${locator.mode === 'local' ? 'local' : locator.profileId}`)
    }
    return entry
  }

  private snapshot(entry: Entry): ServerWindowSnapshot {
    const handle = entry.handle
    return {
      mode: entry.locator.mode,
      profileId: entry.connection.profileId,
      connection: { ...entry.connection },
      visible: !handle.isDestroyed() && handle.isVisible(),
      needsReconnect: entry.needsReconnect,
    }
  }

  private assertConnection(locator: ServerWindowLocator, connection: ServerWindowConnection): void {
    if (connection.mode !== locator.mode) {
      throw new Error('Connection mode does not match the target window')
    }
    if (locator.mode === 'local') {
      if (connection.profileId !== LOCAL_SERVER_PROFILE_ID) {
        throw new Error('The local window must bind to the local profile')
      }
      return
    }
    if (!locator.profileId || connection.profileId !== locator.profileId) {
      throw new Error('A remote window must bind to its own profile')
    }
  }

  private emit(change: ServerWindowStateChange): void {
    for (const listener of this.listeners) {
      try {
        listener(change)
      } catch {
        // A broken listener must not corrupt window bookkeeping.
      }
    }
  }
}
