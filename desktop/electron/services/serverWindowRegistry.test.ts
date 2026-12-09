// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { LocalRuntimeBusyState } from '../../src/lib/desktopHost/types'
import { LOCAL_SERVER_PROFILE_ID } from '../../src/lib/desktopHost/serverProfileConfiguration'
import {
  ServerWindowRegistry,
  type ServerWindowConnection,
  type ServerWindowHandle,
  type ServerWindowStateChange,
} from './serverWindowRegistry'
import {
  parseWorkspaceWindowLocatorKey,
  workspaceWindowLocatorKey,
} from './windowLocatorKey'
import { workspaceWindowStateKey } from './windows'

class FakeWindow implements ServerWindowHandle {
  visible = false
  minimized = false
  destroyed = false
  showCount = 0
  focusCount = 0
  hideCount = 0
  destroyCount = 0
  restoreCount = 0

  show(): void {
    this.visible = true
    this.showCount += 1
  }

  focus(): void {
    this.focusCount += 1
  }

  hide(): void {
    this.visible = false
    this.hideCount += 1
  }

  destroy(): void {
    this.destroyed = true
    this.visible = false
    this.destroyCount += 1
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  isVisible(): boolean {
    return this.visible
  }

  isMinimized(): boolean {
    return this.minimized
  }

  restore(): void {
    this.minimized = false
    this.restoreCount += 1
  }
}

const localConnection: ServerWindowConnection = {
  mode: 'local',
  profileId: LOCAL_SERVER_PROFILE_ID,
  serverUrl: 'http://127.0.0.1:3456',
  authToken: 'local-token',
}

function remoteConnection(profileId: string): ServerWindowConnection {
  return {
    mode: 'remote',
    profileId,
    serverUrl: `https://${profileId}.example.test`,
    authToken: `${profileId}-token`,
  }
}

function notBusy(overrides: Partial<LocalRuntimeBusyState> = {}): LocalRuntimeBusyState {
  return { localRunning: true, activeTasks: 0, publicAccessActive: false, ...overrides }
}

function setup(options: {
  busy?: LocalRuntimeBusyState
  profiles?: string[]
  localRunning?: boolean
} = {}) {
  const created: Array<{ connection: ServerWindowConnection; window: FakeWindow }> = []
  const events: ServerWindowStateChange[] = []
  const stopOrder: string[] = []
  const localRunning = options.localRunning ?? true
  const profileIds = new Set(options.profiles ?? ['srv-a', 'srv-b'])

  const localService = {
    start: () => {
      stopOrder.push('start')
    },
    stop: () => {
      stopOrder.push('local-service-stop')
    },
    isRunning: () => localRunning,
  }
  const publicAccess = {
    stop: () => {
      stopOrder.push('public-access-stop')
    },
    isActive: () => false,
  }

  const registry = new ServerWindowRegistry({
    windowFactory: {
      create: (connection) => {
        const window = new FakeWindow()
        created.push({ connection, window })
        return window
      },
    },
    profiles: { hasProfile: (profileId) => profileIds.has(profileId) },
    localService,
    publicAccess,
    getBusyState: () => options.busy ?? notBusy({ localRunning }),
  })
  registry.onStateChange((change) => events.push(change))

  return { registry, created, events, stopOrder }
}

describe('ServerWindowRegistry', () => {
  it('creates one local window and shows and focuses it on reopen instead of duplicating', () => {
    const { registry, created } = setup()

    const first = registry.openWindow({ mode: 'local' }, localConnection)
    expect(created).toHaveLength(1)
    expect(first.visible).toBe(true)
    expect(created[0]!.window.focusCount).toBe(1)

    registry.hideWindow({ mode: 'local' })
    expect(registry.isVisible({ mode: 'local' })).toBe(false)

    const second = registry.openWindow({ mode: 'local' }, localConnection)
    expect(created).toHaveLength(1)
    expect(second.visible).toBe(true)
    expect(created[0]!.window.showCount).toBe(2)
    expect(created[0]!.window.focusCount).toBe(2)
  })

  it('keeps one window per profile and gives each remote profile its own window', () => {
    const { registry, created } = setup()

    registry.openWindow({ mode: 'local' }, localConnection)
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))
    registry.openWindow({ mode: 'remote', profileId: 'srv-b' }, remoteConnection('srv-b'))

    expect(created).toHaveLength(3)
    expect(created.filter((entry) => entry.connection.mode === 'remote')).toHaveLength(2)
    expect(registry.listSnapshots()).toHaveLength(3)
  })

  it('hides on close while keeping the window and connection and leaving the local service running', () => {
    const { registry, created, stopOrder } = setup()
    registry.openWindow({ mode: 'local' }, localConnection)

    registry.hideWindow({ mode: 'local' })

    expect(registry.hasWindow({ mode: 'local' })).toBe(true)
    expect(registry.isVisible({ mode: 'local' })).toBe(false)
    expect(registry.getConnection({ mode: 'local' })).toEqual(localConnection)
    expect(created[0]!.window.hideCount).toBe(1)
    expect(stopOrder).not.toContain('local-service-stop')
  })

  it('stops public access before the local service and reports the state change', async () => {
    const { registry, events, stopOrder } = setup()

    await registry.stopLocalService()

    expect(stopOrder).toEqual(['public-access-stop', 'local-service-stop'])
    expect(events).toContainEqual({ type: 'local-service-changed', running: false })
  })

  it('stops the same resources on the app-quit path', async () => {
    const { registry, stopOrder } = setup()

    await registry.shutdown()

    expect(stopOrder).toEqual(['public-access-stop', 'local-service-stop'])
  })

  it('startup boots the local service and creates only the local window', async () => {
    const { registry, created, stopOrder } = setup()

    const snapshot = await registry.startup({ serverUrl: localConnection.serverUrl, authToken: 'local-token' })

    expect(stopOrder).toContain('start')
    expect(created).toHaveLength(1)
    expect(created[0]!.connection.mode).toBe('local')
    expect(snapshot.mode).toBe('local')
    expect(registry.listSnapshots().map((entry) => entry.mode)).toEqual(['local'])
  })

  it('rejects a remote window for an unknown profile', () => {
    const { registry, created } = setup({ profiles: [] })

    expect(() => registry.openWindow({ mode: 'remote', profileId: 'missing' }, remoteConnection('missing')))
      .toThrow(/Unknown server profile/)
    expect(created).toHaveLength(0)
  })

  it('switches the connection inside an existing window', () => {
    const { registry } = setup()
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))

    const updated = registry.switchConnection(
      { mode: 'remote', profileId: 'srv-a' },
      { ...remoteConnection('srv-a'), serverUrl: 'https://moved.example.test', authToken: 'new-token' },
    )

    expect(updated.connection.serverUrl).toBe('https://moved.example.test')
    expect(registry.getConnection({ mode: 'remote', profileId: 'srv-a' })?.authToken).toBe('new-token')
  })

  it('emits open, hide, and connection-change events for observers', () => {
    const { registry, events } = setup()

    registry.openWindow({ mode: 'local' }, localConnection)
    registry.hideWindow({ mode: 'local' })
    registry.switchConnection({ mode: 'local' }, { ...localConnection, serverUrl: 'http://127.0.0.1:4000' })

    expect(events.map((event) => event.type)).toEqual([
      'window-opened',
      'window-shown',
      'window-hidden',
      'connection-changed',
    ])
  })

  it('evaluates the ask policy: confirm when busy, otherwise stop and proceed', async () => {
    const busy = setup({ busy: notBusy({ activeTasks: 2 }) })
    const confirm = await busy.registry.evaluateBusyPolicy('ask')
    expect(confirm.action).toBe('confirm')
    expect(busy.stopOrder).not.toContain('local-service-stop')

    const idle = setup({ busy: notBusy({ localRunning: true }) })
    const proceed = await idle.registry.evaluateBusyPolicy('ask')
    expect(proceed.action).toBe('proceed')
    expect(idle.stopOrder).toEqual(['public-access-stop', 'local-service-stop'])

    const stoppedAlready = setup({ busy: notBusy({ localRunning: false }) })
    const notRunning = await stoppedAlready.registry.evaluateBusyPolicy('ask')
    expect(notRunning.action).toBe('proceed')
    expect(stoppedAlready.stopOrder).toEqual([])
  })

  it('keeps the local service for the keep policy and stops it for the stop policy', async () => {
    const keep = setup({ busy: notBusy({ activeTasks: 5 }) })
    expect((await keep.registry.evaluateBusyPolicy('keep')).action).toBe('keep')
    expect(keep.stopOrder).not.toContain('local-service-stop')

    const stop = setup({ busy: notBusy({ activeTasks: 5 }) })
    expect((await stop.registry.evaluateBusyPolicy('stop')).action).toBe('stopped')
    expect(stop.stopOrder).toEqual(['public-access-stop', 'local-service-stop'])
  })

  it('destroys a window when its remote profile is deleted and flags it when edited', () => {
    const { registry } = setup()
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))

    const flagged = registry.handleProfileUpdated('srv-a')
    expect(flagged?.needsReconnect).toBe(true)

    expect(registry.handleProfileDeleted('srv-a')).toBe(true)
    expect(registry.hasWindow({ mode: 'remote', profileId: 'srv-a' })).toBe(false)
  })

  it('recreates a destroyed window while leaving other windows untouched', () => {
    const { registry, created } = setup()
    registry.openWindow({ mode: 'local' }, localConnection)
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))
    created[0]!.window.destroy()

    registry.openWindow({ mode: 'local' }, localConnection)

    expect(created).toHaveLength(3)
    expect(created[2]!.connection.mode).toBe('local')
    expect(registry.hasWindow({ mode: 'remote', profileId: 'srv-a' })).toBe(true)
  })

  it('rebinds a window to another profile without creating a second one', () => {
    const { registry, created } = setup()
    registry.openWindow({ mode: 'local' }, localConnection)

    const rebound = registry.rebindWindow(
      { mode: 'local' },
      { mode: 'remote', profileId: 'srv-a' },
      remoteConnection('srv-a'),
    )

    expect(created).toHaveLength(1)
    expect(rebound.mode).toBe('remote')
    expect(rebound.profileId).toBe('srv-a')
    expect(registry.listSnapshots()).toHaveLength(1)
    expect(registry.getConnection({ mode: 'remote', profileId: 'srv-a' })).toEqual(remoteConnection('srv-a'))
  })

  it('leaves the old locator unresolvable after a rebind', () => {
    const { registry } = setup()
    registry.openWindow({ mode: 'local' }, localConnection)
    registry.rebindWindow({ mode: 'local' }, { mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))

    expect(registry.hasWindow({ mode: 'local' })).toBe(false)
    expect(registry.getSnapshot({ mode: 'local' })).toBeNull()
    expect(registry.getConnection({ mode: 'local' })).toBeNull()
    // The vacated environment is free again, so a later local window is new.
    registry.openWindow({ mode: 'local' }, localConnection)
    expect(registry.listSnapshots()).toHaveLength(2)
  })

  it('rebinds one remote window to another remote profile', () => {
    const { registry, created } = setup()
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))

    registry.rebindWindow(
      { mode: 'remote', profileId: 'srv-a' },
      { mode: 'remote', profileId: 'srv-b' },
      remoteConnection('srv-b'),
    )

    expect(created).toHaveLength(1)
    expect(registry.hasWindow({ mode: 'remote', profileId: 'srv-a' })).toBe(false)
    expect(registry.getConnection({ mode: 'remote', profileId: 'srv-b' })).toEqual(remoteConnection('srv-b'))
  })

  it('refuses to rebind onto an environment that already has a window', () => {
    const { registry, created } = setup()
    registry.openWindow({ mode: 'local' }, localConnection)
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))

    expect(() => registry.rebindWindow(
      { mode: 'local' },
      { mode: 'remote', profileId: 'srv-a' },
      remoteConnection('srv-a'),
    )).toThrow(/already exists/)

    // The occupied window and the caller both survive the refusal.
    expect(created).toHaveLength(2)
    expect(registry.getConnection({ mode: 'local' })).toEqual(localConnection)
    expect(registry.getConnection({ mode: 'remote', profileId: 'srv-a' })).toEqual(remoteConnection('srv-a'))
  })

  it('rejects a rebind that would orphan a window or point at an unknown profile', () => {
    const { registry } = setup()
    registry.openWindow({ mode: 'local' }, localConnection)

    expect(() => registry.rebindWindow({ mode: 'local' }, { mode: 'remote', profileId: 'missing' }, remoteConnection('missing')))
      .toThrow(/Unknown server profile/)
    // The connection has to belong to the target, not to the environment left behind.
    expect(() => registry.rebindWindow({ mode: 'local' }, { mode: 'remote', profileId: 'srv-a' }, localConnection))
      .toThrow(/Connection mode does not match/)
    expect(registry.hasWindow({ mode: 'local' })).toBe(true)
  })

  it('clears a pending reconnect flag and announces the rebind', () => {
    const { registry, events } = setup()
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))
    registry.handleProfileUpdated('srv-a')
    events.length = 0

    const rebound = registry.rebindWindow(
      { mode: 'remote', profileId: 'srv-a' },
      { mode: 'remote', profileId: 'srv-b' },
      remoteConnection('srv-b'),
    )

    expect(rebound.needsReconnect).toBe(false)
    expect(events).toEqual([{ type: 'connection-changed', window: rebound }])
  })

  it('resolves a remote window whose profile id contains a colon', () => {
    // Profile ids are user-supplied and may contain `:`. The registry must key
    // on the whole id, not on the first segment.
    const profileId = 'team:alpha'
    const { registry } = setup({ profiles: [profileId] })

    registry.openWindow({ mode: 'remote', profileId }, remoteConnection(profileId))

    expect(registry.hasWindow({ mode: 'remote', profileId })).toBe(true)
    expect(registry.getConnection({ mode: 'remote', profileId })?.profileId).toBe(profileId)
    expect(registry.listSnapshots().map((snapshot) => snapshot.profileId)).toEqual([profileId])
  })

  it('drops a remote window from the open set when it is destroyed', () => {
    // The CSP union is read from these snapshots; deleting a profile has to
    // remove its origin, or a closed profile would stay reachable.
    const { registry } = setup()
    registry.openWindow({ mode: 'remote', profileId: 'srv-a' }, remoteConnection('srv-a'))

    expect(registry.destroyWindow({ mode: 'remote', profileId: 'srv-a' })).toBe(true)
    expect(registry.listSnapshots()).toEqual([])
  })
})

describe('workspace window locator key', () => {
  it('round-trips local, remote, and a colon-bearing profile id', () => {
    const locators = [
      { mode: 'local' as const },
      { mode: 'remote' as const, profileId: 'srv-a' },
      { mode: 'remote' as const, profileId: 'team:alpha:beta' },
    ]

    for (const locator of locators) {
      const key = workspaceWindowLocatorKey(locator)
      expect(parseWorkspaceWindowLocatorKey(key)).toEqual(locator)
    }

    expect(workspaceWindowLocatorKey({ mode: 'local' })).toBe('local')
    expect(workspaceWindowLocatorKey({ mode: 'remote', profileId: 'a:b' })).toBe('remote:a:b')
    // Parsing slices the prefix instead of splitting, so the whole id survives.
    expect(parseWorkspaceWindowLocatorKey('remote:a:b')).toEqual({ mode: 'remote', profileId: 'a:b' })
  })

  it('keeps the registry, host and persisted-state keys identical', () => {
    const locators = [
      { mode: 'local' as const },
      { mode: 'remote' as const, profileId: 'srv-a' },
      { mode: 'remote' as const, profileId: 'team:alpha' },
    ]

    for (const locator of locators) {
      expect(workspaceWindowStateKey(locator)).toBe(workspaceWindowLocatorKey(locator))
    }
  })
})
