import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PublicAccessManager, PUBLIC_ACCESS_CONSENT_VERSION, classifyPublicAccessError, migratePublicAccessSettings, readPublicAccessControlResponse, type PublicAccessStatus } from './publicAccess'
import { CloudflareTunnelError, type CloudflareTunnelExit, type CloudflareTunnelOptions, type CloudflareTunnelRoute, type CloudflareTunnelRouteWait } from './cloudflareTunnel'
import { createPublicAccessDiagnosticWriter, type PublicAccessDiagnostic, type PublicAccessDiagnosticWriter } from './publicAccessDiagnostics'

const directories: string[] = []
const managers: PublicAccessManager[] = []
const quick = { mode: 'quick' as const, customUrl: '', localPort: 17463 }
const fakeToken = 'eyJhIjoiZmFrZS1maXh0dXJlLXRva2VuIiwicyI6ImZha2UifQ=='
const named = { mode: 'named' as const, customUrl: 'https://phone.example.test', localPort: 17463, tunnelToken: fakeToken }
const tokenOnly = { ...named, customUrl: '' }
const gatewayRoute = { hostname: 'phone.example.test', service: 'http://127.0.0.1:17463' }
const tunnelId = '0d9c6c2e-4f5a-4b7e-9c1d-2e3f4a5b6c7d'
const credential = btoa(JSON.stringify({ a: '0123456789abcdef0123456789abcdef', t: tunnelId, s: btoa('fake-tunnel-secret-for-tests') }))

afterEach(async () => {
  await Promise.all(managers.splice(0).map(manager => manager.dispose()))
  directories.splice(0).forEach(directory => rmSync(directory, { recursive: true, force: true }))
  vi.useRealTimers()
})

async function advance(milliseconds: number) {
  vi.advanceTimersByTime(milliseconds)
  for (let index = 0; index < 30; index++) await Promise.resolve()
}

/** The pauses before the 2nd–5th reachability checks of a public hostname. */
const VERIFY_PAUSES = [2_000, 4_000, 8_000, 15_000]
/** Runs every spaced reachability check of the current attempt. */
async function exhaustVerification() {
  for (const pause of VERIFY_PAUSES) await advance(pause)
}
const quickUrl = 'https://fixture-phone.trycloudflare.com'

function fixture(saved?: unknown, onDiagnostic?: PublicAccessDiagnosticWriter, extra?: { onState?: (status: PublicAccessStatus) => void, healthCheckIntervalMs?: number }) {
  const directory = mkdtempSync(path.join(tmpdir(), 'cloudflare-host-test-'))
  directories.push(directory)
  const file = path.join(directory, 'public-access-private.json')
  if (saved !== undefined) writeFileSync(file, typeof saved === 'string' ? saved : JSON.stringify(saved))
  let reachable: boolean | (() => boolean) = true
  let proxyUrl: string | null = null
  const request = vi.fn(async (route: string, _method?: string, body?: unknown): Promise<unknown> => {
    if (route === '/enable') return { port: (body as { port: number }).port }
    if (route === '/network') return { proxyUrl }
    if (route === '/verify') return { ok: typeof reachable === 'function' ? reachable() : reachable }
    return {}
  })
  const exits = new Set<(exit: CloudflareTunnelExit) => void>()
  const stop = vi.fn(async () => {})
  let routes: CloudflareTunnelRoute[] | null = null
  const routeWaiters = new Set<() => void>()
  // Same contract as the connector: wait while the caller has already seen the current routes.
  const publishedRoutes = vi.fn(async (seen: CloudflareTunnelRoute[] | null, wait: CloudflareTunnelRouteWait = {}) => {
    if (routes === seen && !wait.signal?.aborted) {
      await new Promise<void>(resolve => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const release = () => { clearTimeout(timer); routeWaiters.delete(release); resolve() }
        routeWaiters.add(release)
        wait.signal?.addEventListener('abort', release, { once: true })
        if (wait.timeoutMs !== undefined) timer = setTimeout(release, wait.timeoutMs)
      })
    }
    return routes
  })
  const startTunnel = vi.fn(async (options: CloudflareTunnelOptions) => ({
    url: options.mode === 'named' ? null : 'https://fixture-phone.trycloudflare.com',
    publishedRoutes,
    stop,
    onExit(callback: (exit: CloudflareTunnelExit) => void) { exits.add(callback); return () => { exits.delete(callback) } },
  }))
  // Electron hands out a fresh id per assertion; `held` is what still keeps the computer awake.
  const held = new Set<number>()
  let nextBlockerId = 0
  const blocker = {
    start: vi.fn((_type: 'prevent-app-suspension' | 'prevent-display-sleep') => { const id = ++nextBlockerId; held.add(id); return id }),
    stop: vi.fn((id: number) => held.delete(id)),
  }
  const manager = new PublicAccessManager({ directory, backend: { request: request as never }, startTunnel, powerSaveBlocker: blocker, onDiagnostic, ...extra })
  managers.push(manager)
  return { directory, file, request, manager, startTunnel, stop, publishedRoutes, blocker, held,
    verifies() { return request.mock.calls.filter(([route]) => route === '/verify').length },
    reachable(value: boolean | (() => boolean)) { reachable = value }, proxy(value: string | null) { proxyUrl = value },
    routes(value: CloudflareTunnelRoute[] | null) { routes = value; for (const release of [...routeWaiters]) release() },
    exit() { for (const callback of [...exits]) callback({ code: 1, signal: null }) },
  }
}

describe('Cloudflare settings migration', () => {
  it.each([
    { version: 1, authtoken: 'fake-retired-secret', autoStart: true, consentVersion: 2 },
    { version: 3, mode: 'ngrok', authtoken: 'fake-retired-secret', customUrl: '', localPort: 17463, autoStart: true, consentVersion: 2 },
    { version: 3, mode: 'custom', customUrl: 'https://old.example.test', localPort: 18321, autoStart: true, consentVersion: 2 },
    { version: 4, mode: 'tailscale', customUrl: 'https://desktop.fixture.ts.net', localPort: 17463, autoStart: true, consentVersion: 3 },
  ])('migrates the old transport without granting public access and preserves private data: %j', async saved => {
    const original = { ...saved, futureSetting: { enabled: true } }
    const f = fixture(original)
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', mode: 'quick', customUrl: '', autoStart: false, consentVersion: 0, migrationRequired: true, tokenSet: false })
    await f.manager.restore()
    expect(f.request).not.toHaveBeenCalled()
    expect(f.startTunnel).not.toHaveBeenCalled()
    expect(JSON.stringify(f.manager.getStatus())).not.toContain('fake-retired-secret')
    const persisted = JSON.parse(readFileSync(f.file, 'utf8'))
    expect(persisted).toMatchObject({ version: 7, futureSetting: { enabled: true }, legacyRemoteConfiguration: original, p2pEnabled: true, keepAwake: true })
    expect(migratePublicAccessSettings(persisted)).toEqual(persisted)
    await expect(f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION - 1)).rejects.toThrow('consent')
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', migrationRequired: false })
    expect(JSON.parse(readFileSync(f.file, 'utf8')).legacyRemoteConfiguration).toEqual(original)
  })

  it('migrates a new profile into disabled Quick mode and preserves newer unknown fields', () => {
    expect(migratePublicAccessSettings({})).toEqual({ version: 7, ...quick, tunnelToken: '', autoStart: false, consentVersion: 0, migrationRequired: false, p2pEnabled: true, keepAwake: true })
    expect(migratePublicAccessSettings({ ...named, version: 8, future: 7, autoStart: true, consentVersion: 4 })).toMatchObject({ version: 8, future: 7, autoStart: true, consentVersion: 4 })
  })

  it('a version 5 file gains direct connections switched on and keeps everything else', async () => {
    const saved = { ...quick, version: 5, tunnelToken: '', autoStart: true, consentVersion: 4, migrationRequired: false, futureSetting: { kept: true } }
    const f = fixture(saved)
    expect(f.manager.getStatus().p2pEnabled).toBe(true)
    const persisted = JSON.parse(readFileSync(f.file, 'utf8'))
    expect(persisted).toEqual({ ...saved, version: 7, p2pEnabled: true, keepAwake: true })
    // An explicit opt-out survives every later migration.
    expect(migratePublicAccessSettings({ ...persisted, p2pEnabled: false }).p2pEnabled).toBe(false)
  })

  it('a version 6 file migrates to version 7 with keep awake switched on and keeps everything else', async () => {
    // Written by the release that added direct connections, before keep awake existed.
    const saved = { ...quick, version: 6, tunnelToken: '', autoStart: true, consentVersion: PUBLIC_ACCESS_CONSENT_VERSION, migrationRequired: false, p2pEnabled: false, futureSetting: { kept: true } }
    const f = fixture(saved)
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', keepAwake: true, p2pEnabled: false, autoStart: true })
    const persisted = JSON.parse(readFileSync(f.file, 'utf8'))
    expect(persisted).toEqual({ ...saved, version: 7, keepAwake: true })
    expect(migratePublicAccessSettings(persisted)).toEqual(persisted)
    // An explicit opt-out survives every later migration.
    expect(migratePublicAccessSettings({ ...persisted, keepAwake: false }).keepAwake).toBe(false)
    await f.manager.restore()
    expect(f.manager.getStatus().state).toBe('online')
    expect(f.held.size).toBe(1)
  })

  it('switching keep awake persists, follows the connection and never touches the tunnel', async () => {
    const f = fixture()
    expect(f.manager.setKeepAwake(false).keepAwake).toBe(false)
    expect(JSON.parse(readFileSync(f.file, 'utf8')).keepAwake).toBe(false)
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.blocker.start).not.toHaveBeenCalled()
    f.request.mockClear()
    expect(f.manager.setKeepAwake(true).keepAwake).toBe(true)
    expect(f.blocker.start).toHaveBeenCalledOnce()
    expect(f.blocker.start).toHaveBeenCalledWith('prevent-app-suspension')
    expect(f.manager.setKeepAwake(true).keepAwake).toBe(true)
    expect(f.blocker.start).toHaveBeenCalledOnce()
    expect(f.manager.setKeepAwake(false).keepAwake).toBe(false)
    expect(f.held.size).toBe(0)
    expect(f.request).not.toHaveBeenCalled()
    expect(f.startTunnel).toHaveBeenCalledOnce()
    expect(f.manager.getStatus().state).toBe('online')
  })

  it('switching direct connections persists and notifies without touching the tunnel', async () => {
    const states: Array<boolean | undefined> = []
    const f = fixture()
    const manager = new PublicAccessManager({ directory: f.directory, backend: { request: f.request as never }, startTunnel: f.startTunnel, onState: status => states.push(status.p2pEnabled) })
    managers.push(manager)
    expect(manager.setP2PEnabled(false).p2pEnabled).toBe(false)
    expect(manager.setP2PEnabled(false).p2pEnabled).toBe(false)
    expect(JSON.parse(readFileSync(f.file, 'utf8')).p2pEnabled).toBe(false)
    expect(states).toEqual([false])
    expect(f.request).not.toHaveBeenCalled()
  })

  it('reports connection state changes so the P2P endpoint can follow them', async () => {
    const seen: string[] = []
    const f = fixture()
    const manager = new PublicAccessManager({ directory: f.directory, backend: { request: f.request as never }, startTunnel: f.startTunnel, onState: status => seen.push(status.state) })
    managers.push(manager)
    await manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await manager.stop()
    expect(seen).toEqual(['connecting', 'online', 'disabled'])
  })

  it.each(['{broken', { mode: 'unknown' }, { ...quick, version: 5, localPort: null }, { ...named, tunnelToken: 'fake\nsecret' }, { version: 4, mode: 'tailscale', customUrl: 'http://unsafe.test', localPort: 17463 }])('preserves corrupt or invalid saved settings: %j', async saved => {
    const f = fixture(saved)
    const serialized = typeof saved === 'string' ? saved : JSON.stringify(saved)
    await f.manager.restore()
    expect(f.manager.getStatus()).toMatchObject({ state: 'unconfigured', error: 'configuration' })
    await expect(f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)).rejects.toThrow('Configuration')
    expect(f.request).not.toHaveBeenCalled()
    expect(readFileSync(f.file, 'utf8')).toBe(serialized)
    await f.manager.configure(quick)
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', error: null })
  })

  it.each(['{broken', { ...named, version: 5, tunnelToken: 'fake\nsecret' }])('switching direct connections never overwrites invalid saved settings: %j', saved => {
    const f = fixture(saved)
    const serialized = typeof saved === 'string' ? saved : JSON.stringify(saved)
    expect(() => f.manager.setP2PEnabled(false)).toThrow('configuration')
    expect(readFileSync(f.file, 'utf8')).toBe(serialized)
    expect(f.manager.getStatus()).toMatchObject({ state: 'unconfigured', error: 'configuration', p2pEnabled: true })
  })

  it.each(['{broken', { ...named, version: 6, tunnelToken: 'fake\nsecret' }])('switching keep awake never overwrites invalid saved settings: %j', saved => {
    const f = fixture(saved)
    const serialized = typeof saved === 'string' ? saved : JSON.stringify(saved)
    expect(() => f.manager.setKeepAwake(false)).toThrow('configuration')
    expect(readFileSync(f.file, 'utf8')).toBe(serialized)
    expect(f.manager.getStatus()).toMatchObject({ state: 'unconfigured', error: 'configuration', keepAwake: true })
  })

  it.each(['{broken', { ...named, version: 5, tunnelToken: 'fake\nsecret' }])('switching auto start never overwrites invalid saved settings: %j', saved => {
    const f = fixture(saved)
    const serialized = typeof saved === 'string' ? saved : JSON.stringify(saved)
    expect(() => f.manager.setAutoStart(true)).toThrow('configuration')
    expect(readFileSync(f.file, 'utf8')).toBe(serialized)
    expect(f.manager.getStatus()).toMatchObject({ state: 'unconfigured', error: 'configuration' })
  })
})

describe('Cloudflare gateway lifecycle', () => {
  it('starts Quick without manual configuration and marks online only after verification', async () => {
    const f = fixture()
    await f.manager.restore()
    expect(f.request).not.toHaveBeenCalled()
    const results = await Promise.all([f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION), f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)])
    expect(results[0]).toEqual(results[1])
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.startTunnel.mock.calls[0]![0]).toMatchObject({ mode: 'quick', localPort: 17463 })
    expect(f.request.mock.calls.map(([route]) => route)).toEqual(['/enable', '/network', '/origin', '/verify'])
    expect(f.request).toHaveBeenCalledWith('/enable', 'POST', { port: 17463 })
    expect(f.request).toHaveBeenCalledWith('/origin', 'PUT', { publicUrl: 'https://fixture-phone.trycloudflare.com' })
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', phase: null, publicUrl: 'https://fixture-phone.trycloudflare.com' })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
  })

  it('keeps the named token private, retains it on an empty save, and restores only opted-in access', async () => {
    const f = fixture()
    f.routes([gatewayRoute])
    await f.manager.configure({ ...named, customUrl: 'https://PHONE.example.test/' })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.startTunnel.mock.calls[0]![0]).toMatchObject({ mode: 'named', token: fakeToken })
    expect(f.manager.getStatus()).toMatchObject({ mode: 'named', tokenSet: true, publicUrl: named.customUrl })
    expect(JSON.stringify(f.manager.getStatus())).not.toContain(fakeToken)
    expect(JSON.stringify(f.manager.getStatus())).not.toContain('tunnelToken')
    if (process.platform !== 'win32') expect(statSync(f.file).mode & 0o777).toBe(0o600)
    await f.manager.configure({ ...named, tunnelToken: '' })
    expect(f.manager.getStatus().state).toBe('online')
    f.manager.setAutoStart(true)
    await f.manager.stop()
    const restored = new PublicAccessManager({ directory: f.directory, backend: { request: f.request as never }, startTunnel: f.startTunnel })
    managers.push(restored)
    await restored.restore()
    expect(restored.getStatus().state).toBe('online')
    await restored.configure({ ...named, customUrl: 'https://second.example.test', tunnelToken: '' })
    expect(restored.getStatus()).toMatchObject({ state: 'disabled', consentVersion: 0 })
    f.startTunnel.mockClear()
    await restored.restore()
    expect(f.startTunnel).not.toHaveBeenCalled()
  })

  it('rejects malformed configuration before disturbing an active connection', async () => {
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.request.mockClear()
    for (const patch of [{ mode: 'tailscale' }, { mode: 'ngrok' }, { localHost: '0.0.0.0' }, { customUrl: 'https://wrong.example.test' }, { localPort: 80 }]) await expect(f.manager.configure({ ...quick, ...patch } as never)).rejects.toThrow('configuration')
    expect(f.request).not.toHaveBeenCalled()
    expect(f.manager.getStatus().state).toBe('online')
  })

  it('passes the saved network proxy to the connector without exposing it in status', async () => {
    const f = fixture()
    const proxy = 'http://fixture:fake-password@127.0.0.1:8888'
    f.proxy(proxy)
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.startTunnel.mock.calls[0]![0].proxyUrl).toBe(proxy)
    expect(JSON.stringify(f.manager.getStatus())).not.toContain('fake-password')
  })

  it('never advertises an unverified hostname and retries recoverable network failures', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.reachable(false)
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    expect(f.manager.getStatus()).toMatchObject({ state: 'connecting', phase: 'checking', publicUrl: null })
    await exhaustVerification()
    await started
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', error: 'network', publicUrl: null })
    expect(f.stop).toHaveBeenCalledTimes(1)
    expect(f.verifies()).toBe(5)
    f.reachable(true)
    await advance(1000)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', error: null })
    await f.manager.stop()
    await advance(60000)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
  })

  it('names the saved tunnel without exposing its credential', async () => {
    const f = fixture()
    expect(f.manager.getStatus().tunnelId).toBeNull()
    await f.manager.configure({ ...named, tunnelToken: credential })
    expect(f.manager.getStatus()).toMatchObject({ tokenSet: true, tunnelId })
    expect(JSON.stringify(f.manager.getStatus())).not.toContain(credential)
    await f.manager.configure({ ...named, tunnelToken: fakeToken })
    expect(f.manager.getStatus()).toMatchObject({ tokenSet: true, tunnelId: null })
  })

  it('reports a token Cloudflare refuses and does not retry it as a network outage', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.configure(named)
    f.startTunnel.mockRejectedValueOnce(new CloudflareTunnelError('token', 'fixture refusal'))
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'token', publicUrl: null })
    expect(f.request).toHaveBeenLastCalledWith('/disable', 'POST')
    await advance(60000)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
  })

  it('enables a fixed domain with only a token and keeps the connector registered until Cloudflare routes a hostname to it', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.configure(tokenOnly)
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', tokenSet: true, customUrl: '' })
    f.request.mockClear()
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await advance(5000)
    // The setup wizard needs a live connector before it offers the route step, so start returns while waiting.
    expect(await started).toMatchObject({ state: 'connecting', phase: 'routing', error: null, publicUrl: null })
    expect(f.request.mock.calls.map(([route]) => route)).toEqual(['/enable', '/network'])
    await advance(10 * 60_000)
    expect(f.manager.getStatus()).toMatchObject({ state: 'connecting', phase: 'routing' })
    expect(f.stop).not.toHaveBeenCalled()
    f.routes([{ hostname: 'blog.example.test', service: 'http://127.0.0.1:2368' }, { service: 'http_status:404' }])
    await advance(0)
    expect(f.manager.getStatus()).toMatchObject({ state: 'connecting', phase: 'routing', error: 'route' })
    f.routes([{ hostname: 'blog.example.test', service: 'http://127.0.0.1:2368' }, { hostname: 'Phone.Example.test', service: 'http://localhost:17463' }, { service: 'http_status:404' }])
    await advance(0)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', phase: null, error: null, publicUrl: 'https://phone.example.test' })
    expect(f.request).toHaveBeenCalledWith('/origin', 'PUT', { publicUrl: 'https://phone.example.test' })
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.stop).not.toHaveBeenCalled()
  })

  it('stops waiting for a route and closes the connector when the connection is turned off', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.configure(tokenOnly)
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await advance(5000)
    await started
    const signal = f.startTunnel.mock.calls[0]![0].signal!
    await f.manager.stop()
    expect(signal.aborted).toBe(true)
    expect(f.stop).toHaveBeenCalledTimes(1)
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', phase: null, error: null, publicUrl: null })
    f.routes([gatewayRoute])
    await advance(60_000)
    expect(f.request.mock.calls.some(([route]) => route === '/origin')).toBe(false)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
  })

  it('keeps retrying an unreachable fixed domain whose route already reaches this gateway', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.configure(named)
    f.reachable(false)
    f.routes([{ hostname: 'phone.example.test', service: 'http://localhost:17463' }])
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await exhaustVerification()
    await started
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', error: 'network' })
    f.reachable(true)
    await advance(1000)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', error: null })
  })

  it('fails a fixed-port mismatch without launching a connector', async () => {
    const f = fixture()
    f.request.mockResolvedValueOnce({ port: 32123 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'configuration' })
    expect(f.startTunnel).not.toHaveBeenCalled()
    expect(f.request).toHaveBeenLastCalledWith('/disable', 'POST')
  })

  it('reports missing runtime separately and never retries it as a network outage', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.startTunnel.mockRejectedValueOnce(new CloudflareTunnelError('runtime', 'fixture unavailable'))
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'runtime' })
    await advance(60000)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
  })

  it.each(['stop', 'dispose'] as const)('cancels a pending connector and discards a late result after %s', async action => {
    const f = fixture()
    let finish!: (value: Awaited<ReturnType<typeof f.startTunnel>>) => void
    let entered!: () => void
    const entering = new Promise<void>(resolve => { entered = resolve })
    f.startTunnel.mockImplementationOnce(async () => { entered(); return await new Promise(resolve => { finish = resolve }) })
    const connecting = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await entering
    const signal = f.startTunnel.mock.calls[0]![0].signal!
    const stopping = f.manager[action]()
    expect(signal.aborted).toBe(true)
    finish({ url: 'https://late.trycloudflare.com', stop: f.stop, publishedRoutes: f.publishedRoutes, onExit: () => () => {} })
    await Promise.all([connecting, stopping])
    expect(f.stop).toHaveBeenCalled()
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', publicUrl: null })
    expect(f.request.mock.calls.some(([route]) => route === '/origin')).toBe(false)
  })

  it('waits for aborted startup cleanup before disposal completes', async () => {
    const f = fixture()
    let entered!: () => void
    let aborted!: () => void
    let finishCleanup!: () => void
    const entering = new Promise<void>(resolve => { entered = resolve })
    const aborting = new Promise<void>(resolve => { aborted = resolve })
    const cleanup = new Promise<void>(resolve => { finishCleanup = resolve })
    f.startTunnel.mockImplementationOnce(async options => {
      entered()
      await new Promise<void>(resolve => options.signal!.addEventListener('abort', () => { aborted(); resolve() }, { once: true }))
      await cleanup
      const error = new Error('Fixture connector cancelled')
      error.name = 'AbortError'
      throw error
    })
    const connecting = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await entering
    let disposed = false
    const disposing = f.manager.dispose().then(() => { disposed = true })
    await aborting
    for (let index = 0; index < 30; index++) await Promise.resolve()
    const disposedBeforeCleanup = disposed
    finishCleanup()
    await Promise.all([connecting, disposing])
    expect(disposedBeforeCleanup).toBe(false)
    expect(disposed).toBe(true)
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', error: null, publicUrl: null })
    expect(f.request).toHaveBeenCalledWith('/disable', 'POST')
  })

  it('waits for a late connector to close before disposal completes', async () => {
    const f = fixture()
    let entered!: () => void
    let finishStartup!: (value: Awaited<ReturnType<typeof f.startTunnel>>) => void
    let closing!: () => void
    let finishShutdown!: () => void
    const entering = new Promise<void>(resolve => { entered = resolve })
    const closeStarted = new Promise<void>(resolve => { closing = resolve })
    const shutdown = new Promise<void>(resolve => { finishShutdown = resolve })
    f.startTunnel.mockImplementationOnce(async () => { entered(); return await new Promise(resolve => { finishStartup = resolve }) })
    f.stop.mockImplementationOnce(async () => { closing(); await shutdown })
    const connecting = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await entering
    let disposed = false
    const disposing = f.manager.dispose().then(() => { disposed = true })
    finishStartup({ url: 'https://late.trycloudflare.com', stop: f.stop, publishedRoutes: f.publishedRoutes, onExit: () => () => {} })
    await closeStarted
    for (let index = 0; index < 30; index++) await Promise.resolve()
    const disposedBeforeShutdown = disposed
    finishShutdown()
    await Promise.all([connecting, disposing])
    expect(disposedBeforeShutdown).toBe(false)
    expect(disposed).toBe(true)
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', publicUrl: null })
  })

  it('reconnects after an unexpected process exit and honors an explicit stop', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.exit()
    await advance(0)
    expect(f.manager.getStatus().state).toBe('reconnecting')
    await advance(1000)
    expect(f.manager.getStatus().state).toBe('online')
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    await f.manager.stop()
    f.exit()
    await advance(60000)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
  })

  it('a recovery restart keeps phone streams resumable; an explicit stop ends them', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.exit()
    await advance(0)
    expect(f.request.mock.calls.filter(([route]) => route === '/disable')).toEqual([['/disable', 'POST', { reason: 'restart' }]])
    await advance(1000)
    f.request.mockClear()
    // A sidecar restart keeps the tunnel: nothing ends phone streams, and the new
    // gateway is opened without closing anything first.
    await f.manager.serverUnavailable()
    await f.manager.serverChanged()
    expect(f.request.mock.calls.some(([route]) => route === '/disable')).toBe(false)
    expect(f.manager.getStatus().state).toBe('online')
    f.request.mockClear()
    await f.manager.stop()
    expect(f.request).toHaveBeenLastCalledWith('/disable', 'POST')
  })

  it('a failed automatic retry keeps phone streams resumable while it keeps retrying', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.request.mockClear()
    // cloudflared exits and the network is still down on the first retry.
    f.reachable(false)
    f.exit()
    await advance(0)
    await advance(1000)
    await exhaustVerification()
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', error: 'network' })
    const disables = f.request.mock.calls.filter(([route]) => route === '/disable')
    expect(disables).toEqual([['/disable', 'POST', { reason: 'restart' }], ['/disable', 'POST', { reason: 'restart' }]])
    f.reachable(true)
    await advance(2000)
    expect(f.manager.getStatus().state).toBe('online')
  })

  it('a failure that will not be retried ends phone streams', async () => {
    const f = fixture()
    // The gateway came up on another port: a configuration problem, not a network blip.
    f.request.mockImplementation(async (route: string) => route === '/enable' ? { port: 17464 } : {})
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'configuration' })
    expect(f.request).toHaveBeenLastCalledWith('/disable', 'POST')
  })

  it('a tunnel recovery stays reconnecting until it is back online, without passing through disabled or failed', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const states: string[] = []
    const manager = new PublicAccessManager({ directory: f.directory, backend: { request: f.request as never }, startTunnel: f.startTunnel, onState: status => states.push(status.state) })
    managers.push(manager)
    await manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.reachable(false)
    f.exit()
    await advance(0)
    await advance(1000)
    await exhaustVerification()
    f.reachable(true)
    await advance(2000)
    expect(manager.getStatus().state).toBe('online')
    expect(states).toEqual(['connecting', 'online', 'reconnecting', 'online'])
    states.length = 0
    await manager.serverUnavailable()
    expect(states).toEqual(['reconnecting'])
  })

  it('waits for cancelled startup cleanup before honoring a new enable request', async () => {
    const f = fixture()
    let finish!: (value: Awaited<ReturnType<typeof f.startTunnel>>) => void
    let entered!: () => void
    const entering = new Promise<void>(resolve => { entered = resolve })
    f.startTunnel.mockImplementationOnce(async () => { entered(); return await new Promise(resolve => { finish = resolve }) })
    const first = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await entering
    await f.manager.stop()
    const second = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    finish({ url: 'https://cancelled.trycloudflare.com', stop: f.stop, publishedRoutes: f.publishedRoutes, onExit: () => () => {} })
    await Promise.all([first, second])
    expect(f.stop).toHaveBeenCalledTimes(1)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus().state).toBe('online')
  })

  it('closes the gateway even when connector shutdown fails and blocks another launch', async () => {
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.stop.mockRejectedValueOnce(new Error('fixture process did not exit'))
    await f.manager.stop()
    expect(f.request).toHaveBeenLastCalledWith('/disable', 'POST')
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'stop' })
    await expect(f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)).rejects.toThrow('stop')
    await f.manager.stop()
    expect(f.stop).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', error: null })
  })

  it('cannot clear the stop error while a retained connector still refuses to exit', async () => {
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.stop.mockRejectedValueOnce(new Error('fixture still alive')).mockRejectedValueOnce(new Error('fixture still alive'))
    await f.manager.stop()
    await f.manager.stop()
    expect(f.stop).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'stop' })
    await expect(f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)).rejects.toThrow('stop')
    await f.manager.stop()
    expect(f.stop).toHaveBeenCalledTimes(3)
    expect(f.manager.getStatus().state).toBe('disabled')
  })

  it('retains failed startup cleanup and blocks new launches until its child exits', async () => {
    const f = fixture()
    const retryStop = vi.fn(async () => {})
    f.startTunnel.mockRejectedValueOnce(new CloudflareTunnelError('runtime', 'fixture shutdown unconfirmed', retryStop))
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'stop' })
    await expect(f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)).rejects.toThrow('stop')
    await f.manager.stop()
    expect(retryStop).toHaveBeenCalledOnce()
    expect(f.manager.getStatus().state).toBe('disabled')
  })

  it('restores the tunnel after a sidecar restart without reviving an explicitly stopped connection', async () => {
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await f.manager.serverUnavailable()
    // Turned off while the sidecar is away: the gateway is already gone with it.
    f.request.mockRejectedValueOnce(new Error('Server unavailable'))
    await f.manager.stop()
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'stop' })
    // The new sidecar confirms its gateway is closed and nothing is revived.
    await f.manager.serverChanged()
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', error: null })
    expect(f.request).toHaveBeenLastCalledWith('/disable', 'POST')
    await f.manager.serverChanged()
    expect(f.manager.getStatus().state).toBe('disabled')
    expect(f.startTunnel).toHaveBeenCalledOnce()
  })

  it('a sidecar that is not connected yet still rebuilds the connection once it is back', async () => {
    const f = fixture()
    let finish!: (value: Awaited<ReturnType<typeof f.startTunnel>>) => void
    let entered!: () => void
    const entering = new Promise<void>(resolve => { entered = resolve })
    f.startTunnel.mockImplementationOnce(async () => { entered(); return await new Promise(resolve => { finish = resolve }) })
    const connecting = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await entering
    // Nothing verified yet, so there is no address worth keeping.
    f.request.mockRejectedValueOnce(new Error('Server unavailable'))
    const unavailable = f.manager.serverUnavailable()
    finish({ url: 'https://late.trycloudflare.com', stop: f.stop, publishedRoutes: f.publishedRoutes, onExit: () => () => {} })
    await Promise.all([connecting, unavailable])
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'stop' })
    await f.manager.serverChanged()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
  })
})

describe('Keeping the public address', () => {
  it('waits for a fresh hostname with spaced checks instead of rebuilding the tunnel under a new address', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.reachable(false)
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    expect(f.verifies()).toBe(1)
    await advance(1_999)
    expect(f.verifies()).toBe(1)
    await advance(1)
    await advance(4_000)
    expect(f.verifies()).toBe(3)
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.manager.getStatus()).toMatchObject({ state: 'connecting', phase: 'checking', publicUrl: null })
    // Cloudflare's edge starts answering for the new hostname.
    f.reachable(true)
    await advance(8_000)
    expect(await started).toMatchObject({ state: 'online', publicUrl: quickUrl, error: null })
    expect(f.verifies()).toBe(4)
    expect(f.startTunnel).toHaveBeenCalledOnce()
    expect(f.stop).not.toHaveBeenCalled()
  })

  it('cancels the spaced checks on stop without leaving a timer behind', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.reachable(false)
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await advance(2_000)
    expect(f.verifies()).toBe(2)
    expect(vi.getTimerCount()).toBe(1)
    await f.manager.stop()
    await started
    expect(vi.getTimerCount()).toBe(0)
    await advance(60_000)
    expect(f.verifies()).toBe(2)
    expect(f.startTunnel).toHaveBeenCalledOnce()
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', publicUrl: null })
  })

  it.each([
    ['quick', quickUrl],
    ['named', named.customUrl],
  ] as const)('a sidecar restart keeps the %s tunnel and re-attaches the new gateway to the same address', async (mode, publicUrl) => {
    const f = fixture()
    if (mode === 'named') {
      f.routes([gatewayRoute])
      await f.manager.configure(named)
    }
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl })
    f.request.mockClear()
    await f.manager.serverUnavailable()
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', publicUrl: null, error: null })
    // The old gateway went down with its sidecar; cloudflared keeps running.
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.request).not.toHaveBeenCalled()
    await f.manager.serverChanged()
    expect(f.request.mock.calls).toEqual([
      ['/enable', 'POST', { port: 17463 }],
      ['/origin', 'PUT', { publicUrl }],
      ['/verify', 'POST', undefined, { attemptId: expect.stringMatching(/^[0-9a-f-]{36}$/) }],
    ])
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl, phase: null, error: null })
    expect(f.startTunnel).toHaveBeenCalledOnce()
    expect(f.stop).not.toHaveBeenCalled()
  })

  it('a start request while the tunnel waits for the next sidecar launches no second connector', async () => {
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await f.manager.serverUnavailable()
    expect(await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)).toMatchObject({ state: 'reconnecting' })
    expect(f.startTunnel).toHaveBeenCalledOnce()
    await f.manager.serverChanged()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
    expect(f.startTunnel).toHaveBeenCalledOnce()
  })

  it('rebuilds the tunnel when the new sidecar opens its gateway on another port', async () => {
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await f.manager.serverUnavailable()
    f.request.mockClear()
    f.request.mockResolvedValueOnce({ port: 32123 })
    await f.manager.serverChanged()
    // Re-attaching is tried first; only its failure stops the kept connector.
    expect(f.request.mock.calls[0]).toEqual(['/enable', 'POST', { port: 17463 }])
    expect(f.request.mock.calls[1]![0]).toBe('/disable')
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    // The rebuild keeps phone streams resumable.
    expect(f.request.mock.calls.filter(([route]) => route === '/disable')).toEqual([['/disable', 'POST', { reason: 'restart' }]])
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
  })

  it('rebuilds the tunnel when the kept address no longer reaches the new gateway', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await started
    await f.manager.serverUnavailable()
    // Every patient check of the kept address fails; the rebuilt tunnel answers at once.
    let checks = 0
    f.reachable(() => ++checks > 5)
    f.request.mockClear()
    const changed = f.manager.serverChanged()
    await advance(0)
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', phase: 'checking' })
    expect(f.request.mock.calls.map(([route]) => route)).toEqual(['/enable', '/origin', '/verify'])
    await advance(2_000)
    await advance(4_000)
    await advance(8_000)
    expect(f.stop).not.toHaveBeenCalled()
    await advance(15_000)
    await changed
    expect(checks).toBe(6)
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.request.mock.calls.filter(([route]) => route === '/disable')).toEqual([['/disable', 'POST', { reason: 'restart' }]])
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
  })

  it('a stop during re-attach wins and nothing is rebuilt', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await started
    await f.manager.serverUnavailable()
    f.reachable(false)
    const changed = f.manager.serverChanged()
    await advance(0)
    await advance(2_000)
    await f.manager.stop()
    await changed
    expect(vi.getTimerCount()).toBe(0)
    await advance(60_000)
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.startTunnel).toHaveBeenCalledOnce()
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', publicUrl: null })
  })

  it('a sidecar that leaves again during re-attach keeps the tunnel for the next one', async () => {
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await f.manager.serverUnavailable()
    let answer!: (value: unknown) => void
    f.request.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const changed = f.manager.serverChanged()
    await f.manager.serverUnavailable()
    answer({ port: 17463 })
    await changed
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', publicUrl: null })
    expect(f.stop).not.toHaveBeenCalled()
    await f.manager.serverChanged()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
    expect(f.startTunnel).toHaveBeenCalledOnce()
  })

  it('a cloudflared exit while the sidecar is away is rebuilt once the sidecar is back', async () => {
    vi.useFakeTimers()
    const f = fixture()
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await started
    await f.manager.serverUnavailable()
    // No sidecar can confirm the gateway closed, so nothing launches until one can.
    f.request.mockRejectedValueOnce(new Error('Server unavailable'))
    f.exit()
    await advance(0)
    expect(f.stop).toHaveBeenCalledOnce()
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'stop' })
    await advance(60_000)
    expect(f.startTunnel).toHaveBeenCalledOnce()
    const changed = f.manager.serverChanged()
    await advance(0)
    await changed
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
  })
})

describe('Keeping the computer awake', () => {
  it('holds one sleep assertion while remote access is wanted, across a sidecar restart, and releases it on stop', async () => {
    const f = fixture()
    expect(f.blocker.start).not.toHaveBeenCalled()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.blocker.start).toHaveBeenCalledOnce()
    expect(f.blocker.start).toHaveBeenCalledWith('prevent-app-suspension')
    await f.manager.serverUnavailable()
    await f.manager.serverChanged()
    expect(f.manager.getStatus().state).toBe('online')
    expect(f.blocker.start).toHaveBeenCalledOnce()
    expect(f.held.size).toBe(1)
    await f.manager.stop()
    expect(f.held.size).toBe(0)
    expect(f.blocker.stop).toHaveBeenCalledOnce()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.held.size).toBe(1)
    expect(f.blocker.start).toHaveBeenCalledTimes(2)
  })

  it('keeps holding while a network failure is retried and releases a final failure', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.reachable(false)
    const started = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await exhaustVerification()
    await started
    expect(f.manager.getStatus().state).toBe('reconnecting')
    expect(f.held.size).toBe(1)
    await f.manager.stop()
    expect(f.held.size).toBe(0)
    f.startTunnel.mockRejectedValueOnce(new CloudflareTunnelError('runtime', 'fixture unavailable'))
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'runtime' })
    expect(f.held.size).toBe(0)
    expect(f.blocker.start).toHaveBeenCalledTimes(2)
  })

  it('releases the assertion on dispose', async () => {
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.held.size).toBe(1)
    await f.manager.dispose()
    expect(f.held.size).toBe(0)
    expect(f.blocker.start).toHaveBeenCalledOnce()
  })
})

it('classifies actionable failures without using provider messages as UI content', () => {
  expect(classifyPublicAccessError(new CloudflareTunnelError('proxy', 'fake'))).toBe('proxy')
  expect(classifyPublicAccessError(new CloudflareTunnelError('proxy_tls', 'fake'))).toBe('proxy_tls')
  expect(classifyPublicAccessError(new CloudflareTunnelError('token', 'fake'))).toBe('token')
  expect(classifyPublicAccessError(new CloudflareTunnelError('route', 'fake'))).toBe('route')
  expect(classifyPublicAccessError(new Error('EADDRINUSE'))).toBe('configuration')
  expect(classifyPublicAccessError(new Error('connection refused'))).toBe('network')
})

it('preserves the controlled proxy error across the loopback host boundary without raw errors', async () => {
  const response = Response.json({ code: 'proxy', error: 'fake-user:fake-secret@proxy.invalid' }, { status: 503 })
  const error = await readPublicAccessControlResponse(response).catch(value => value)
  expect(classifyPublicAccessError(error)).toBe('proxy')
  expect(String(error)).not.toContain('fake-secret')
  expect(await readPublicAccessControlResponse(Response.json({ ok: true }))).toEqual({ ok: true })
})

describe('connection attempt diagnostics', () => {
  it('identifies the failed stage and correlates it with the server without leaking configuration', async () => {
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(named, event => events.push(event))
    f.proxy('http://fixture-user:fixture-password@127.0.0.1:7890')
    f.startTunnel.mockImplementationOnce(async () => {
      throw Object.assign(new CloudflareTunnelError('proxy', 'Tunnel initialization failed'), {
        cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'connect' }),
      })
    })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', error: 'proxy' })
    const failed = events.find(event => event.stage === 'tunnel_start' && event.outcome === 'failed')
    expect(failed).toMatchObject({ reason: 'proxy', durationMs: expect.any(Number), error: { cause: { code: 'ECONNREFUSED' } } })
    expect(failed?.attemptId).toMatch(/^[0-9a-f-]{36}$/)
    expect(f.request).toHaveBeenCalledWith('/network', 'GET', undefined, { attemptId: failed?.attemptId })
    expect(events).toContainEqual(expect.objectContaining({ stage: 'gateway_enable', outcome: 'succeeded' }))
    expect(events).toContainEqual(expect.objectContaining({ stage: 'proxy_resolution', outcome: 'succeeded', details: { proxyUsed: true } }))
    expect(JSON.stringify(events)).not.toMatch(/fixture-user|fixture-password|ZmFrZS1maXh0dXJl/)
  })

  it('ends proxy_tls as a final failure with the alert, instead of an endless retry loop', async () => {
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(named, event => events.push(event))
    f.proxy('http://127.0.0.1:7890')
    f.startTunnel.mockImplementationOnce(async () => {
      throw new CloudflareTunnelError('proxy_tls', 'edge TLS handshake failed through the proxy')
    })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'proxy_tls' })
    expect(f.request).not.toHaveBeenCalledWith('/disable', 'POST', { reason: 'restart' })
    expect(events).toContainEqual(expect.objectContaining({ stage: 'connection', outcome: 'failed', reason: 'proxy_tls' }))
  })

  it('keeps individual public verification attempts and distinguishes exhausted checks from startup failure', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event))
    f.reachable(false)
    const pending = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    await exhaustVerification()
    await pending
    const checks = events.filter(event => event.stage === 'gateway_verification' && event.reason === 'unreachable')
    expect(checks).toHaveLength(5)
    expect(events).toContainEqual(expect.objectContaining({ stage: 'public_verification', outcome: 'failed', reason: 'network' }))
    expect(new Set(events.map(event => event.attemptId)).size).toBe(1)
    expect(f.request.mock.calls.filter(([route]) => route === '/verify').every(call => (call as unknown[])[3] !== undefined)).toBe(true)
  })

  it('does not fail a successful connection when diagnostic persistence throws', async () => {
    const f = fixture(undefined, () => { throw new Error('diagnostic disk unavailable') })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus().state).toBe('online')
  })
})

describe('system wake recovery', () => {
  it('verifies reachability after wake and keeps a healthy tunnel online without restarting it', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event))
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus().state).toBe('online')
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.verifies()).toBe(1)

    f.manager.systemSuspended()
    f.manager.systemResumed()
    await advance(2_000)

    expect(f.verifies()).toBe(2)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.manager.getStatus().state).toBe('online')
    expect(events).toContainEqual(expect.objectContaining({ stage: 'wake_recovery', outcome: 'succeeded', reason: 'reachable' }))
  })

  it('rebuilds a wedged tunnel after wake when reachability checks fail and preserves restart semantics', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event))
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)

    // After wake the old tunnel stays alive (no exit) but no longer reaches the gateway.
    f.reachable(false)
    f.manager.systemSuspended()
    f.manager.systemResumed()
    await advance(2_000)
    await advance(2_000)
    // Make the rebuilt tunnel healthy before the last wake probe triggers rebuild.
    let checks = 0
    f.reachable(() => ++checks > 1)
    await advance(4_000)

    expect(f.stop).toHaveBeenCalledTimes(1)
    expect(f.request).toHaveBeenCalledWith('/disable', 'POST', { reason: 'restart' })
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus().state).toBe('online')
    expect(events).toContainEqual(expect.objectContaining({ stage: 'wake_recovery', outcome: 'failed', reason: 'unreachable' }))
  })

  it('resets retry backoff and reconnects promptly after wake while reconnecting', async () => {
    vi.useFakeTimers()
    const f = fixture()
    let fail = true
    f.startTunnel.mockImplementation(async (options: CloudflareTunnelOptions) => {
      if (fail) throw new CloudflareTunnelError('network', 'offline')
      return {
        url: options.mode === 'named' ? null : quickUrl,
        publishedRoutes: f.publishedRoutes,
        stop: f.stop,
        onExit: () => () => {},
      }
    })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    // Advance through initial retries so backoff grows to 8s+.
    await advance(1_000)
    await advance(2_000)
    await advance(4_000)
    expect(f.manager.getStatus().state).toBe('reconnecting')
    const callsBeforeWake = f.startTunnel.mock.calls.length

    fail = false
    f.manager.systemSuspended()
    f.manager.systemResumed()
    // Reconnects after the 2s wake settle rather than waiting out the 8s backoff.
    await advance(2_000)
    expect(f.startTunnel.mock.calls.length).toBe(callsBeforeWake + 1)
    expect(f.manager.getStatus().state).toBe('online')
  })

  it('restarts an in-flight connection attempt that was suspended before becoming online', async () => {
    vi.useFakeTimers()
    const f = fixture()
    let firstAborted = false
    f.startTunnel.mockImplementationOnce(async (options: CloudflareTunnelOptions) => {
      await new Promise<void>((_, reject) => {
        options.signal?.addEventListener('abort', () => {
          firstAborted = true
          const error = new Error('cancelled')
          error.name = 'AbortError'
          reject(error)
        }, { once: true })
      })
      throw new Error('unreachable')
    })

    const pending = f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    await advance(0)
    expect(f.manager.getStatus().state).toBe('connecting')

    f.manager.systemSuspended()
    f.manager.systemResumed()
    await advance(2_000)
    await pending

    expect(firstAborted).toBe(true)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus().state).toBe('online')
  })

  it('does not start when disabled or after the user stops during wake settle', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.manager.systemSuspended()
    f.manager.systemResumed()
    await advance(10_000)
    expect(f.startTunnel).not.toHaveBeenCalled()

    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.manager.systemSuspended()
    f.manager.systemResumed()
    await f.manager.stop()
    await advance(10_000)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.manager.getStatus().state).toBe('disabled')
  })

  it('holds a short pre-sleep retry timer until the wake settle window finishes and emits one diagnostic on probe errors', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event))
    let fail = true
    f.startTunnel.mockImplementation(async (options: CloudflareTunnelOptions) => {
      if (fail) throw new CloudflareTunnelError('network', 'offline')
      return {
        url: options.mode === 'named' ? null : quickUrl,
        publishedRoutes: f.publishedRoutes,
        stop: f.stop,
        onExit: () => () => {},
      }
    })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    // First retry is scheduled for 1s; resume must hold it for the 2s settle window.
    fail = false
    f.manager.systemSuspended()
    f.manager.systemResumed()
    await advance(1_500)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    await advance(500)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus().state).toBe('online')

    // When /verify throws during wake probe, rebuild once and record a single failure diagnostic.
    events.length = 0
    f.request.mockImplementationOnce(async (route: string) => {
      if (route === '/verify') throw new Error('sidecar timeout')
      return {}
    })
    f.manager.systemSuspended()
    f.manager.systemResumed()
    await advance(2_000)
    expect(f.startTunnel).toHaveBeenCalledTimes(3)
    expect(f.manager.getStatus().state).toBe('online')
    expect(events.filter(event => event.stage === 'wake_recovery' && event.outcome === 'failed')).toHaveLength(1)
  })
})

describe('periodic liveness check', () => {
  it.each([
    ['quick', quickUrl],
    ['named', named.customUrl],
  ] as const)('keeps a healthy online %s tunnel online across periodic checks without restarting it or spamming diagnostics', async (mode, publicUrl) => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event), { healthCheckIntervalMs: 30_000 })
    if (mode === 'named') {
      f.routes([gatewayRoute])
      await f.manager.configure(named)
    }
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl })
    expect(f.verifies()).toBe(1)
    events.length = 0

    await advance(29_999)
    expect(f.verifies()).toBe(1)
    await advance(1)
    expect(f.verifies()).toBe(2)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl })
    expect(f.request).toHaveBeenLastCalledWith('/verify', 'POST', { quiet: true }, { attemptId: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(events).toEqual([])

    await advance(30_000)
    expect(f.verifies()).toBe(3)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl })
    expect(events).toEqual([])
  })

  it('does not evict earlier host log entries across many healthy periodic liveness checks', async () => {
    vi.useFakeTimers()
    const logFile = path.join(mkdtempSync(path.join(tmpdir(), 'public-access-host-log-')), 'electron-host.log')
    directories.push(path.dirname(logFile))
    writeFileSync(logFile, '[startup] IMPORTANT_STARTUP_MARKER\n', 'utf8')
    const f = fixture(undefined, createPublicAccessDiagnosticWriter(logFile), { healthCheckIntervalMs: 30_000 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    const linesAfterStart = readFileSync(logFile, 'utf8').trim().split('\n')

    for (let check = 0; check < 50; check++) await advance(30_000)

    expect(f.verifies()).toBe(51)
    const contentAfterChecks = readFileSync(logFile, 'utf8')
    expect(contentAfterChecks).toContain('IMPORTANT_STARTUP_MARKER')
    expect(contentAfterChecks).toContain('"stage":"connection"')
    expect(contentAfterChecks.trim().split('\n')).toEqual(linesAfterStart)
  })

  it('uses the default low-frequency interval when healthCheckIntervalMs is omitted', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.verifies()).toBe(1)

    await advance(5 * 60_000 - 1)
    expect(f.verifies()).toBe(1)
    await advance(1)
    expect(f.verifies()).toBe(2)
    expect(f.manager.getStatus().state).toBe('online')
  })

  it('tolerates a single transient verification blip without rebuilding or churning the Quick Tunnel URL', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event), { healthCheckIntervalMs: 30_000 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.verifies()).toBe(1)
    events.length = 0

    let probeChecks = 0
    f.reachable(() => ++probeChecks > 1)
    await advance(30_000)
    expect(f.verifies()).toBe(2)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
    expect(f.stop).not.toHaveBeenCalled()

    await advance(4_999)
    expect(f.verifies()).toBe(2)
    await advance(1)
    expect(f.verifies()).toBe(3)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
    expect(events.filter(event => event.stage === 'liveness_check')).toHaveLength(0)
    expect(events).toEqual([
      expect.objectContaining({ stage: 'gateway_verification', outcome: 'failed', reason: 'unreachable', details: { attempts: 1 } }),
      expect.objectContaining({ stage: 'gateway_verification', outcome: 'succeeded', reason: 'reachable', details: { attempts: 2 } }),
    ])

    // Subsequent healthy periodic checks continue silently on the same tunnel.
    events.length = 0
    await advance(30_000)
    expect(f.verifies()).toBe(4)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(events).toEqual([])
  })

  it('detects a silently expired Quick Tunnel while awake, exits online, and rebuilds under a fresh address', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const states: string[] = []
    const f = fixture(undefined, event => events.push(event), {
      healthCheckIntervalMs: 30_000,
      onState: status => states.push(status.state),
    })
    const urls = ['https://expired-fixture.trycloudflare.com', 'https://fresh-fixture.trycloudflare.com']
    let launches = 0
    f.startTunnel.mockImplementation(async () => ({
      url: urls[launches++] ?? quickUrl,
      publishedRoutes: f.publishedRoutes,
      stop: f.stop,
      onExit: () => () => {},
    }))

    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: urls[0] })
    expect(f.held.size).toBe(1)
    states.length = 0
    events.length = 0

    // The Quick Tunnel expires while cloudflared stays alive and the machine stays awake.
    f.reachable(false)
    await advance(30_000)
    expect(f.verifies()).toBe(2)
    await advance(5_000)
    expect(f.verifies()).toBe(3)
    expect(f.stop).not.toHaveBeenCalled()

    // Final spaced probe fails and triggers rebuild; the fresh tunnel verifies reachable immediately.
    let remainingChecks = 0
    f.reachable(() => ++remainingChecks > 1)
    await advance(10_000)

    expect(f.stop).toHaveBeenCalledTimes(1)
    expect(f.request).toHaveBeenCalledWith('/disable', 'POST', { reason: 'restart' })
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.request).toHaveBeenCalledWith('/origin', 'PUT', { publicUrl: urls[1] })
    expect(states).toEqual(['reconnecting', 'connecting', 'online'])
    expect(f.held.size).toBe(1)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: urls[1], error: null })
    expect(events).toContainEqual(expect.objectContaining({
      stage: 'liveness_check',
      outcome: 'failed',
      reason: 'unreachable',
      details: { mode: 'quick' },
    }))

    // Periodic liveness checks continue on the rebuilt tunnel.
    const verifiesAfterRebuild = f.verifies()
    await advance(30_000)
    expect(f.verifies()).toBe(verifiesAfterRebuild + 1)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: urls[1] })
  })

  it('moves an unreachable Quick Tunnel out of online into reconnecting when the network stays offline and recovers later', async () => {
    vi.useFakeTimers()
    const f = fixture(undefined, undefined, { healthCheckIntervalMs: 30_000 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    f.request.mockClear()

    f.reachable(false)
    await advance(30_000)
    await advance(5_000)
    await advance(10_000)
    await exhaustVerification()

    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', error: 'network', publicUrl: null })
    expect(f.stop).toHaveBeenCalledTimes(2)
    expect(f.request.mock.calls.filter(([route]) => route === '/disable')).toEqual([
      ['/disable', 'POST', { reason: 'restart' }],
      ['/disable', 'POST', { reason: 'restart' }],
    ])

    f.reachable(true)
    await advance(1_000)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', error: null, publicUrl: quickUrl })
  })

  it('rebuilds a persistently unreachable named tunnel safely and transitions to failed if its token is revoked', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event), { healthCheckIntervalMs: 30_000 })
    f.routes([gatewayRoute])
    await f.manager.configure(named)
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: named.customUrl })

    // Persistently unreachable named tunnel rebuilds onto the same fixed hostname.
    f.reachable(false)
    await advance(30_000)
    await advance(5_000)
    let checks = 0
    f.reachable(() => ++checks > 1)
    await advance(10_000)

    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.stop).toHaveBeenCalledTimes(1)
    expect(f.request).toHaveBeenCalledWith('/disable', 'POST', { reason: 'restart' })
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: named.customUrl, error: null })
    expect(events).toContainEqual(expect.objectContaining({
      stage: 'liveness_check',
      outcome: 'failed',
      reason: 'unreachable',
      details: { mode: 'named' },
    }))

    // If the named token is revoked when rebuild runs, leave online and stop probing.
    f.reachable(false)
    f.startTunnel.mockRejectedValueOnce(new CloudflareTunnelError('token', 'fixture token revoked'))
    await advance(30_000)
    await advance(5_000)
    await advance(10_000)
    expect(f.manager.getStatus()).toMatchObject({ state: 'failed', error: 'token', publicUrl: null })
    const verifiesAfterFailure = f.verifies()
    await advance(120_000)
    expect(f.verifies()).toBe(verifiesAfterFailure)
    expect(f.startTunnel).toHaveBeenCalledTimes(3)
  })

  it('treats a thrown local /verify RPC error as inconclusive without killing the tunnel or latching stopUnconfirmed', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event), { healthCheckIntervalMs: 30_000 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    events.length = 0
    f.request.mockClear()

    // Local Electron <-> sidecar failure (e.g. sidecar stall or crash race before serverUnavailable).
    f.request.mockImplementationOnce(async (route: string) => {
      if (route === '/verify') throw new Error('Server unavailable')
      return {}
    })
    await advance(30_000)

    expect(f.stop).not.toHaveBeenCalled()
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.request.mock.calls.some(([route]) => route === '/disable')).toBe(false)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl, error: null })
    expect(events.filter(event => event.stage === 'liveness_check' && event.outcome === 'failed')).toEqual([
      expect.objectContaining({ stage: 'liveness_check', outcome: 'failed', reason: 'network' }),
    ])

    // Sidecar restart can still preserve the kept tunnel URL without churning it.
    await f.manager.serverUnavailable()
    await f.manager.serverChanged()
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl, error: null })

    // If the tunnel truly becomes unreachable on a subsequent periodic check, it still rebuilds.
    f.reachable(false)
    await advance(30_000)
    await advance(5_000)
    let checks = 0
    f.reachable(() => ++checks > 1)
    await advance(10_000)
    expect(f.stop).toHaveBeenCalledTimes(1)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
  })

  it('does not wedge in reconnecting when systemSuspended and systemResumed arrive while rebuildTunnel is stopping', async () => {
    vi.useFakeTimers()
    const f = fixture(undefined, undefined, { healthCheckIntervalMs: 30_000 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)

    // Ordering A: both suspend and resume occur before the in-flight stop() finishes.
    let finishStopA!: () => void
    f.stop.mockImplementationOnce(() => new Promise<void>(resolve => { finishStopA = resolve }))
    f.reachable(false)
    await advance(30_000)
    await advance(5_000)
    await advance(10_000)
    expect(f.stop).toHaveBeenCalledTimes(1)

    f.reachable(true)
    f.manager.systemSuspended()
    f.manager.systemResumed()
    finishStopA()
    await advance(0)

    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })

    // Ordering B: suspend occurs during stop(), stop() finishes while asleep, and resume arrives afterward.
    let finishStopB!: () => void
    f.stop.mockImplementationOnce(() => new Promise<void>(resolve => { finishStopB = resolve }))
    f.reachable(false)
    await advance(30_000)
    await advance(5_000)
    await advance(10_000)
    expect(f.stop).toHaveBeenCalledTimes(2)

    f.reachable(true)
    f.manager.systemSuspended()
    finishStopB()
    await advance(0)
    // Stays reconnecting without launching a new connector while still suspended.
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', publicUrl: null })

    f.manager.systemResumed()
    await advance(2_000)
    expect(f.startTunnel).toHaveBeenCalledTimes(3)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
  })

  it.each(['stop', 'dispose'] as const)('cancels pending timers and mid-flight probes cleanly on %s', async action => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event), { healthCheckIntervalMs: 30_000 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    events.length = 0

    f.reachable(false)
    await advance(30_000)
    expect(f.verifies()).toBe(2)
    expect(vi.getTimerCount()).toBe(1)

    await f.manager[action]()
    expect(vi.getTimerCount()).toBe(0)
    await advance(120_000)
    expect(f.verifies()).toBe(2)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.manager.getStatus()).toMatchObject({ state: 'disabled', publicUrl: null })
    expect(events.filter(event => event.stage === 'liveness_check')).toHaveLength(0)
  })

  it('cancels health probes on systemSuspended without overlapping wake recovery, then resumes after healthy wake', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event), { healthCheckIntervalMs: 30_000 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    events.length = 0

    f.reachable(false)
    await advance(30_000)
    expect(f.verifies()).toBe(2)
    expect(vi.getTimerCount()).toBe(1)

    f.manager.systemSuspended()
    expect(vi.getTimerCount()).toBe(0)
    await advance(120_000)
    expect(f.verifies()).toBe(2)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(events.filter(event => event.stage === 'liveness_check')).toHaveLength(0)

    f.reachable(true)
    f.manager.systemResumed()
    await advance(2_000)
    expect(f.verifies()).toBe(3)
    expect(events).toContainEqual(expect.objectContaining({ stage: 'wake_recovery', outcome: 'succeeded', reason: 'reachable' }))
    expect(events.filter(event => event.stage === 'liveness_check')).toHaveLength(0)

    // Healthy wake re-arms the periodic liveness check (quiet on healthy ticks).
    events.length = 0
    await advance(30_000)
    expect(f.verifies()).toBe(4)
    expect(events).toEqual([])

    // A direct systemResumed() while a periodic health probe is mid-flight cancels the health probe and never overlaps wakeProbe.
    events.length = 0
    f.reachable(false)
    await advance(30_000)
    expect(f.verifies()).toBe(5)
    f.reachable(true)
    f.manager.systemResumed()
    await advance(2_000)
    expect(f.verifies()).toBe(6)
    expect(events.filter(event => event.stage === 'liveness_check')).toHaveLength(0)
    expect(events).toContainEqual(expect.objectContaining({ stage: 'wake_recovery', outcome: 'succeeded', reason: 'reachable' }))
  })

  it('cancels in-flight probes on serverUnavailable and serverChanged without overlapping reattach, then resumes once online', async () => {
    vi.useFakeTimers()
    const events: PublicAccessDiagnostic[] = []
    const f = fixture(undefined, event => events.push(event), { healthCheckIntervalMs: 30_000 })
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    events.length = 0

    // Abort an in-flight /verify promise when the sidecar goes away.
    let resolveVerify!: (value: { ok: boolean }) => void
    f.request.mockImplementationOnce(async (route: string) => {
      if (route === '/verify') return await new Promise<{ ok: boolean }>(resolve => { resolveVerify = resolve })
      return {}
    })
    await advance(30_000)
    expect(f.verifies()).toBe(2)

    await f.manager.serverUnavailable()
    expect(vi.getTimerCount()).toBe(0)
    expect(f.manager.getStatus()).toMatchObject({ state: 'reconnecting', publicUrl: null })
    resolveVerify({ ok: false })
    await advance(60_000)
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.verifies()).toBe(2)
    expect(events.filter(event => event.stage === 'liveness_check')).toHaveLength(0)

    // Re-attaching restores online state and resumes periodic liveness checks.
    await f.manager.serverChanged()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
    expect(f.verifies()).toBe(3)

    // Direct serverChanged() while a spaced health retry is sleeping cancels the probe without overlap.
    f.reachable(false)
    await advance(30_000)
    expect(f.verifies()).toBe(4)
    expect(vi.getTimerCount()).toBe(1)

    f.reachable(true)
    await f.manager.serverChanged()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: quickUrl })
    expect(f.stop).not.toHaveBeenCalled()
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    expect(f.verifies()).toBe(5)
    expect(events.filter(event => event.stage === 'liveness_check')).toHaveLength(0)

    events.length = 0
    await advance(30_000)
    expect(f.verifies()).toBe(6)
    expect(events).toEqual([])
  })

  it('keeps periodic liveness checks alive when sidecar reattaches during the wake settle window', async () => {
    vi.useFakeTimers()
    const f = fixture(undefined, undefined, { healthCheckIntervalMs: 30_000 })
    const urls = ['https://pre-wake.trycloudflare.com', 'https://post-expiry.trycloudflare.com']
    let launches = 0
    f.startTunnel.mockImplementation(async () => ({
      url: urls[launches++] ?? quickUrl,
      publishedRoutes: f.publishedRoutes,
      stop: f.stop,
      onExit: () => () => {},
    }))

    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: urls[0] })

    // Suspend, resume, then reattach the sidecar before WAKE_SETTLE_MS expires
    // (keeping the same generation and cancelling wakeTimer).
    f.manager.systemSuspended()
    f.manager.systemResumed()
    await advance(500)
    await f.manager.serverUnavailable()
    await f.manager.serverChanged()
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: urls[0] })
    expect(f.startTunnel).toHaveBeenCalledTimes(1)

    // Subsequent silent expiry while awake must still be detected and rebuilt.
    f.reachable(false)
    const verifiesAfterReattach = f.verifies()
    await advance(30_000)
    expect(f.verifies()).toBe(verifiesAfterReattach + 1)
    await advance(5_000)
    let checks = 0
    f.reachable(() => ++checks > 1)
    await advance(10_000)

    expect(f.stop).toHaveBeenCalledTimes(1)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus()).toMatchObject({ state: 'online', publicUrl: urls[1], error: null })
  })

  it('backs off exponentially when a tunnel repeatedly exits shortly after going online, and resets after staying stable', async () => {
    vi.useFakeTimers()
    const f = fixture()
    await f.manager.start(PUBLIC_ACCESS_CONSENT_VERSION)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)

    // 1st rapid exit: recovers after 1s
    f.exit()
    await advance(0)
    await advance(999)
    expect(f.startTunnel).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    expect(f.manager.getStatus().state).toBe('online')

    // 2nd rapid exit within 60s: backs off to 2s
    await advance(5_000)
    f.exit()
    await advance(0)
    await advance(1_999)
    expect(f.startTunnel).toHaveBeenCalledTimes(2)
    await advance(1)
    expect(f.startTunnel).toHaveBeenCalledTimes(3)
    expect(f.manager.getStatus().state).toBe('online')

    // 3rd rapid exit within 60s: backs off to 4s
    await advance(5_000)
    f.exit()
    await advance(0)
    await advance(3_999)
    expect(f.startTunnel).toHaveBeenCalledTimes(3)
    await advance(1)
    expect(f.startTunnel).toHaveBeenCalledTimes(4)
    expect(f.manager.getStatus().state).toBe('online')

    // After staying stably online for >= 60s, backoff resets to 1s
    await advance(60_000)
    f.exit()
    await advance(0)
    await advance(1_000)
    expect(f.startTunnel).toHaveBeenCalledTimes(5)
    expect(f.manager.getStatus().state).toBe('online')
  })
})
