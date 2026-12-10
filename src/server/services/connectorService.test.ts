import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearInstalledPluginsCache } from '../../utils/plugins/installedPluginsManager.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { ConnectorService, type ConnectorServiceDependencies } from './connectorService.js'
import type { ConnectorAdapter } from '../../services/connectors/types.js'
import { createRemoteConnectorBridge, type RemoteConnectorDependencies } from '../../services/connectors/remoteConnector.js'
import { REMOTE_CONNECTORS } from '../../services/connectors/remoteCatalog.js'
import { McpConnectionError, type McpConnectionErrorKind } from '../../services/mcp/connectionErrors.js'
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'

const definition = { id: 'feishu' as const, pluginId: 'feishu@test', packageName: 'fake', version: '1.0.0', homepage: 'https://example.test', credentialMode: 'shared' as const, platforms: [`${process.platform}-${process.arch}`] }
async function settled(service: ConnectorService) {
  for (let index = 0; index < 100 && service.get('feishu').operation; index++) await new Promise(resolve => setTimeout(resolve, 1))
  expect(service.get('feishu').operation).toBeUndefined()
}
function fixture(overrides: Partial<ConnectorAdapter> = {}) {
  const root = mkdtempSync(join(tmpdir(), 'connector-service-'))
  let authenticated = false
  const calls: string[] = []
  const adapter: ConnectorAdapter = {
    prepare: async () => ({ directory: root, command: 'fake', args: [], env: {} }),
    authenticate: async () => { calls.push('authenticate'); authenticated = true }, check: async () => ({ authenticated, verification: 'remote' }),
    deactivate: async () => { calls.push('deactivate') }, remove: async () => { calls.push('remove') }, ...overrides,
  }
  const deps: ConnectorServiceDependencies = { root, definitions: [definition], createAdapter: () => adapter,
    bridge: { installConnectorPlugin: async () => { calls.push('install') }, setConnectorPluginEnabled: async (_, enabled) => { calls.push(`enabled:${enabled}`) },
      removeConnectorPlugin: async () => { calls.push('remove-plugin') }, isConnectorPluginReady: async () => true, reloadConnectorSessions: async () => { calls.push('reload') } } }
  return { service: new ConnectorService(deps), deps, calls, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('remote authorization verifies chat tools before publishing ready and fails closed on refresh failure', async () => {
  const f = fixture()
  try {
    f.deps.definitions = [{ ...definition, transport: 'mcp' }]
    f.service.action('feishu', 'prepare')
    await settled(f.service)
    const refreshes: Array<[string | undefined, unknown]> = []
    let ready = true
    f.deps.bridge.reloadConnectorSessions = async (sessionId, requiredServer) => {
      refreshes.push([sessionId, requiredServer])
      if (requiredServer && !ready) throw new Error('Chat still needs auth')
    }
    f.service.action('feishu', 'authenticate', { sessionId: 'active-chat', acknowledgeSharedCredentials: true })
    await settled(f.service)
    expect(refreshes).toEqual([['active-chat', undefined], ['active-chat', { ...definition, transport: 'mcp' }]])
    expect(f.service.get('feishu')).toMatchObject({ status: 'ready', runtime: 'ready' })
    ready = false
    f.service.action('feishu', 'check', { sessionId: 'active-chat' })
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ status: 'error', runtime: 'error', enabled: false, failedPhase: 'refreshing-sessions' })
    expect(refreshes.at(-1)).toEqual(['active-chat', undefined])
  } finally { f.cleanup() }
})
test('installation, shared authorization and runtime readiness remain independent; clean restart preserves readiness', async () => {
  const f = fixture()
  try {
    f.service.action('feishu', 'prepare')
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ installed: true, enabled: false, status: 'needs-auth', runtime: 'missing' })
    expect(() => f.service.action('feishu', 'check')).toThrow('Confirm shared')
    expect(() => f.service.action('feishu', 'authenticate')).toThrow('Confirm shared')
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true })
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ connection: 'connected', enabled: true, runtime: 'ready' })
    expect(f.calls.filter(call => call === 'authenticate')).toHaveLength(1)
    expect(new ConnectorService(f.deps).get('feishu')).toMatchObject({ connection: 'connected', enabled: true, runtime: 'ready', status: 'ready' })
    f.service.action('feishu', 'remove')
    await settled(f.service)
    expect(f.calls.indexOf('remove-plugin')).toBeLessThan(f.calls.indexOf('remove'))
    expect(f.service.get('feishu')).toMatchObject({ installed: false, enabled: false })
  } finally { f.cleanup() }
})
test('cancel retains operation lock until aborted adapter exits and returns a neutral needs-auth state', async () => {
  let release: () => void = () => {}
  const f = fixture({ authenticate: async () => new Promise<void>(resolve => { release = resolve }) })
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true })
    await new Promise(resolve => setTimeout(resolve, 1))
    f.service.action('feishu', 'cancel')
    expect(f.service.get('feishu').operation?.phase).toBe('cancelling')
    expect(() => f.service.action('feishu', 'check')).toThrow('already running')
    release(); await settled(f.service)
    // Cancellation is not a runtime failure: the connector asks to be
    // connected again instead of offering a retry check, and stored
    // credentials are detached rather than deleted.
    expect(f.service.get('feishu')).toMatchObject({ enabled: false, runtime: 'missing', status: 'needs-auth', connection: 'needs-auth' })
    expect(f.service.get('feishu').error).toBeUndefined()
    expect(f.service.get('feishu').failedPhase).toBeUndefined()
    expect(f.calls).not.toContain('enabled:true')
    expect(f.calls).not.toContain('remove')
  } finally { f.cleanup() }
})

test('cancelling an upgrade restores the previous ready connection instead of an error', async () => {
  const f = fixture()
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true }); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ status: 'ready', enabled: true, installedVersion: '1.0.0' })
    f.deps.definitions = [{ ...definition, version: '2.0.0' }]
    let release: () => void = () => {}
    const baseAdapter = f.deps.createAdapter
    f.deps.createAdapter = (def, root) => ({ ...baseAdapter(def, root), prepare: async () => { await new Promise<void>(resolve => { release = resolve }); return { directory: root, command: 'fake', args: [], env: {} } } })
    f.service.action('feishu', 'prepare')
    await new Promise(resolve => setTimeout(resolve, 1))
    f.service.action('feishu', 'cancel')
    release(); await settled(f.service)
    // The old installation was rolled back and re-enabled, so the connector is
    // ready again rather than reported as a failed update.
    expect(f.service.get('feishu')).toMatchObject({ installedVersion: '1.0.0', updateAvailable: true, status: 'ready', runtime: 'ready', enabled: true, connection: 'connected' })
    expect(f.service.get('feishu').error).toBeUndefined()
    expect(f.service.get('feishu').failedPhase).toBeUndefined()
  } finally { f.cleanup() }
})

test('cancelling a first install leaves no installed or failed connector behind', async () => {
  let release: () => void = () => {}
  const f = fixture({ prepare: async () => { await new Promise<void>(resolve => { release = resolve }); return { directory: '', command: '', args: [], env: {} } } })
  try {
    f.service.action('feishu', 'prepare')
    await new Promise(resolve => setTimeout(resolve, 1))
    f.service.action('feishu', 'cancel')
    release(); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ installed: false, status: 'not-installed', enabled: false, connection: 'disconnected', runtime: 'missing' })
    expect(f.service.get('feishu').error).toBeUndefined()
    expect(f.service.get('feishu').failedPhase).toBeUndefined()
    expect(f.calls).not.toContain('install')
    expect(f.calls).not.toContain('enabled:true')
    // No enabled=false tombstone either: the plugin was never published to a
    // marketplace, so a settings entry would surface as plugin-not-found in
    // every later plugin load and fail unrelated reloads.
    expect(f.calls).not.toContain('enabled:false')
  } finally { f.cleanup() }
})

test('a failed first install writes no disabled plugin tombstone into settings', async () => {
  const f = fixture()
  try {
    const baseInstall = f.deps.bridge.installConnectorPlugin
    f.deps.bridge.installConnectorPlugin = async (def, installation) => { await baseInstall(def, installation); throw new Error('simulated bridge failure') }
    f.service.action('feishu', 'prepare')
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ installed: false, status: 'error' })
    expect(f.calls).toContain('install')
    // The failure path must not disable an unpublished plugin: that settings
    // key refers to a plugin no marketplace knows and never gets cleaned up.
    expect(f.calls).not.toContain('enabled:false')
  } finally { f.cleanup() }
})

test('a cancelled upgrade whose rollback fails keeps the failure visible', async () => {
  const f = fixture()
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true }); await settled(f.service)
    f.deps.definitions = [{ ...definition, version: '2.0.0' }]
    let release: () => void = () => {}
    const baseAdapter = f.deps.createAdapter
    f.deps.createAdapter = (def, root) => ({ ...baseAdapter(def, root), prepare: async () => { await new Promise<void>(resolve => { release = resolve }); return { directory: root, command: 'fake', args: [], env: {} } } })
    f.deps.bridge.installConnectorPlugin = async () => { throw new Error('simulated rollback failure') }
    f.service.action('feishu', 'prepare')
    await new Promise(resolve => setTimeout(resolve, 1))
    f.service.action('feishu', 'cancel')
    release(); await settled(f.service)
    // A rollback that could not restore the old installation must not be
    // reported as a neutral cancellation.
    expect(f.service.get('feishu')).toMatchObject({ enabled: false, runtime: 'error', status: 'error' })
    expect(f.service.get('feishu').error).toContain('cancelled')
    expect(f.service.get('feishu').failedPhase).toBeDefined()
  } finally { f.cleanup() }
})
test('GET is read-only and negative checks cannot enable the plugin', async () => {
  const f = fixture()
  try {
    expect(f.service.list()[0]?.status).toBe('not-installed')
    expect(f.calls).toEqual([])
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.calls.length = 0
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true }); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ installed: true, connection: 'needs-auth', enabled: false, runtime: 'missing' })
    expect(f.calls).not.toContain('enabled:true')
  } finally { f.cleanup() }
})
test('runtime failure disables the plugin and does not expose secret-bearing adapter errors', async () => {
  const f = fixture({ check: async () => { throw new Error('secret-token-do-not-expose') } })
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true }); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ enabled: false, runtime: 'error', status: 'error' })
    expect(JSON.stringify(f.service.get('feishu'))).not.toContain('secret-token')
    expect(f.calls.at(-2)).toBe('enabled:false')
  } finally { f.cleanup() }
})

function failingRemoteBridge(upstream: unknown) {
  const dependencies: RemoteConnectorDependencies = {
    probe: async () => { throw upstream }, oauth: async () => {}, disconnect: async () => {},
    loadOptions: () => ({}), saveOptions: () => {}, deleteOptions: () => {}, clearOAuth: () => {},
  }
  return createRemoteConnectorBridge({ id: 'feishu', pluginId: 'office-feishu@haha-connectors', version: '1.0.0', endpoint: 'https://fixture.invalid/mcp', transport: 'http', auth: { type: 'none' } }, dependencies)
}

test.each([
  [Object.assign(new Error('network body fake-private-key'), { code: 'ECONNREFUSED' }), 'network'],
  [new McpConnectionError('proxy'), 'proxy'],
  [new DOMException('query fake-private-key', 'TimeoutError'), 'timeout'],
  [Object.assign(new Error('Authorization: Bearer fake-private-key'), { code: 403 }), 'permission'],
  [new Error('tool discovery body fake-private-key'), 'discovery'],
] satisfies Array<[Error, McpConnectionErrorKind]>)('remote failure %# reaches the existing DTO and persisted error field as a distinct safe message', async (upstream, kind) => {
  const remote = failingRemoteBridge(upstream)
  const f = fixture({ check: async (_installation, signal) => remote.check(signal) })
  f.deps.definitions = [{ ...definition, transport: 'mcp' }]
  try {
    f.service.action('feishu', 'prepare')
    await settled(f.service)
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true })
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ enabled: false, runtime: 'error', status: 'error', failedPhase: 'checking', error: new McpConnectionError(kind).message })
    expect(f.calls).not.toContain('authenticate')
    const persisted = readFileSync(join(f.deps.root, 'state.json'), 'utf8')
    expect(persisted).not.toContain('fake-private-key')
    expect(JSON.stringify(f.service.get('feishu'))).not.toContain('fake-private-key')
    const record = JSON.parse(persisted).connectors.feishu
    expect(record.error).toBe(new McpConnectionError(kind).message)
    expect(record).not.toHaveProperty('errorKind')
    expect(record).not.toHaveProperty('connectionError')
  } finally { f.cleanup() }
})

test.each([new UnauthorizedError('fake-private-key'), Object.assign(new Error('query fake-private-key'), { code: 401 })])('remote authentication rejection %# remains needs-auth and displays a safe credential hint', async upstream => {
  const remote = failingRemoteBridge(upstream)
  const f = fixture({ check: async (_installation, signal) => remote.check(signal) })
  f.deps.definitions = [{ ...definition, transport: 'mcp' }]
  try {
    f.service.action('feishu', 'prepare')
    await settled(f.service)
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true })
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ connection: 'needs-auth', status: 'needs-auth', runtime: 'missing', enabled: false, error: new McpConnectionError('authentication').message })
    expect(f.service.get('feishu').failedPhase).toBeUndefined()
    expect(f.calls).not.toContain('authenticate')
    expect(JSON.stringify(f.service.get('feishu'))).not.toContain('fake-private-key')
    expect(readFileSync(join(f.deps.root, 'state.json'), 'utf8')).not.toContain('fake-private-key')
  } finally { f.cleanup() }
})

test('user cancellation takes priority over a classified remote failure', async () => {
  let release: () => void = () => {}
  let started: () => void = () => {}
  const checking = new Promise<void>(resolve => { started = resolve })
  const f = fixture({ check: async () => new Promise<never>((_resolve, reject) => {
    release = () => reject(new McpConnectionError('network'))
    started()
  }) })
  try {
    f.service.action('feishu', 'prepare')
    await settled(f.service)
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true })
    await checking
    f.service.action('feishu', 'cancel')
    release()
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ connection: 'needs-auth', runtime: 'missing', status: 'needs-auth', enabled: false })
    expect(f.service.get('feishu').error).toBeUndefined()
    expect(f.service.get('feishu').failedPhase).toBeUndefined()
  } finally {
    release()
    f.cleanup()
  }
})

test('a connector-state storage failure takes priority over classified remote errors', async () => {
  const f = fixture({ check: async () => {
    mkdirSync(join(f.deps.root, 'state.json.tmp'))
    throw new McpConnectionError('network')
  } })
  try {
    f.service.action('feishu', 'prepare')
    await settled(f.service)
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true })
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ enabled: false, runtime: 'error', status: 'error', failedPhase: 'persistence' })
    expect(f.service.get('feishu').error).toContain('Could not save connector state')
    expect(f.service.get('feishu').error).not.toContain('network connection failed')
  } finally { f.cleanup() }
})
test('local credential presence is configured, not remotely verified readiness', async () => {
  const f = fixture({ check: async () => ({ authenticated: true, verification: 'local' }) })
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true }); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ enabled: true, runtime: 'ready', status: 'configured', verification: 'local' })
    expect(new ConnectorService(f.deps).get('feishu')).toMatchObject({ status: 'configured', verification: 'local', runtime: 'ready' })
  } finally { f.cleanup() }
})
test('a confirmed shared connection can be re-enabled after deactivation without another login', async () => {
  const f = fixture()
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true }); await settled(f.service)
    f.service.action('feishu', 'deactivate'); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ installed: true, enabled: false, status: 'disabled' })
    f.service.action('feishu', 'check'); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ enabled: true, status: 'ready', verification: 'remote' })
  } finally { f.cleanup() }
})
test('background persistence failure is contained and cannot leave ready or a stuck operation', async () => {
  const f = fixture()
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    const adapter = f.deps.createAdapter(definition, f.deps.root)
    adapter.authenticate = async () => { mkdirSync(join(f.deps.root, 'state.json.tmp')) }
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true })
    await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ status: 'error', runtime: 'error', enabled: false, failedPhase: 'persistence' })
    rmSync(join(f.deps.root, 'state.json.tmp'), { recursive: true })
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true })
    await settled(f.service)
    expect(f.service.get('feishu').status).toBe('needs-auth')
  } finally { f.cleanup() }
})
test('confirmed binding reuses an existing shared account without running login or init', async () => {
  const f = fixture({ check: async () => ({ authenticated: true, verification: 'remote', accountLabel: 'Existing account' }) })
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true }); await settled(f.service)
    expect(f.calls).not.toContain('authenticate')
    expect(f.service.get('feishu')).toMatchObject({ enabled: true, status: 'ready', accountLabel: 'Existing account' })
  } finally { f.cleanup() }
})
test('a status command failure does not trigger account login', async () => {
  const f = fixture({ check: async () => { throw new Error('runtime check failed') } })
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true }); await settled(f.service)
    expect(f.calls).not.toContain('authenticate')
    expect(f.service.get('feishu')).toMatchObject({ enabled: false, status: 'error', failedPhase: 'checking' })
  } finally { f.cleanup() }
})
test('catalog upgrades retain the old installation on failure and commit the new version only after success', async () => {
  const f = fixture()
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true }); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ version: '1.0.0', installedVersion: '1.0.0', updateAvailable: false })
    f.deps.definitions = [{ ...definition, version: '2.0.0' }]
    const adapterVersions: string[] = []
    const bridgeVersions: string[] = []
    const baseAdapter = f.deps.createAdapter
    f.deps.createAdapter = (def, root) => {
      adapterVersions.push(def.version)
      return { ...baseAdapter(def, root), prepare: async () => ({ directory: join(root, 'v2'), command: 'new-binary', args: [], env: {} }) }
    }
    let failUpgrade = true
    f.deps.bridge.installConnectorPlugin = async def => {
      bridgeVersions.push(def.version)
      if (failUpgrade && def.version === '2.0.0') throw new Error('simulated bridge failure')
    }
    expect(f.service.get('feishu')).toMatchObject({ version: '2.0.0', installedVersion: '1.0.0', updateAvailable: true })
    f.service.action('feishu', 'prepare'); await settled(f.service)
    expect(bridgeVersions).toEqual(['2.0.0', '1.0.0'])
    expect(f.service.get('feishu')).toMatchObject({ installedVersion: '1.0.0', updateAvailable: true, status: 'error', enabled: true })
    f.service.action('feishu', 'check'); await settled(f.service)
    expect(adapterVersions.at(-1)).toBe('1.0.0')
    expect(f.service.get('feishu').status).toBe('ready')
    failUpgrade = false
    f.service.action('feishu', 'prepare'); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ version: '2.0.0', installedVersion: '2.0.0', updateAvailable: false, status: 'needs-auth', enabled: false })
    f.service.action('feishu', 'check'); await settled(f.service)
    expect(adapterVersions.at(-1)).toBe('2.0.0')
  } finally { f.cleanup() }
})
test('legacy missing installed version advertises an update; invalid stored versions cannot select runtime paths', async () => {
  const f = fixture()
  // Versionless records only exist from macOS/Windows installs (the platforms
  // connectors ship for), so pin one instead of borrowing the test host's.
  f.deps.platform = 'darwin-arm64'
  f.deps.definitions = [{ ...definition, platforms: ['darwin-arm64'] }]
  try {
    const record = { installed: true, enabled: false, sharedCredentialsAcknowledged: true, installation: {
      directory: join(f.deps.root, 'runtime', 'feishu', '0.9.0-darwin-arm64'), command: 'legacy', args: [], env: {},
    } }
    writeFileSync(join(f.deps.root, 'state.json'), JSON.stringify({ schemaVersion: 1, connectors: { feishu: record } }))
    const legacy = new ConnectorService(f.deps)
    expect(legacy.get('feishu')).toMatchObject({ installed: true, updateAvailable: true })
    expect(legacy.get('feishu').installedVersion).toBeUndefined()
    const baseAdapter = f.deps.createAdapter
    const versions: string[] = []
    f.deps.createAdapter = (def, root) => { versions.push(def.version); return baseAdapter(def, root) }
    legacy.action('feishu', 'check'); await settled(legacy)
    expect(versions).toEqual(['0.9.0'])
    writeFileSync(join(f.deps.root, 'state.json'), JSON.stringify({ schemaVersion: 1, connectors: { feishu: { ...record, installedVersion: '../../outside' } } }))
    const invalid = new ConnectorService(f.deps)
    invalid.action('feishu', 'check'); await settled(invalid)
    expect(versions).toEqual(['0.9.0'])
    expect(invalid.get('feishu').status).toBe('error')
  } finally { f.cleanup() }
})


test('remote secrets reach configure only; configuration failure detaches sessions and never leaks into DTO or state', async () => {
  const secret = 'fake-private-api-key'
  let rejectConfiguration = false
  const configs: Record<string, string>[] = []
  const f = fixture({
    check: async () => ({ authenticated: true, verification: 'remote' }),
    configure: async config => {
      configs.push(config)
      expect(f.calls.slice(-2)).toEqual(['enabled:false', 'reload'])
      expect(f.service.get('feishu')).toMatchObject({ enabled: false, runtime: 'missing' })
      if (rejectConfiguration) throw new Error(secret)
    },
  })
  f.deps.definitions = [{ ...definition, credentialMode: 'isolated' }]
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { configuration: { apiKey: secret } }); await settled(f.service)
    expect(configs).toEqual([{ apiKey: secret }])
    expect(f.service.get('feishu').status).toBe('ready')
    rejectConfiguration = true
    f.service.action('feishu', 'authenticate', { configuration: { apiKey: secret } }); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({ status: 'error', enabled: false, runtime: 'error' })
    expect(f.service.get('feishu').verification).toBeUndefined()
    expect(JSON.stringify(f.service.list())).not.toContain(secret)
    expect(readFileSync(join(f.deps.root, 'state.json'), 'utf8')).not.toContain(secret)
  } finally { f.cleanup() }
})
test('negative recheck reloads disabled plugin before consulting remote account', async () => {
  let authenticated = true
  const f = fixture({ check: async () => {
    expect(f.calls.slice(-2)).toEqual(['enabled:false', 'reload'])
    return { authenticated, verification: 'remote' }
  } })
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true }); await settled(f.service)
    authenticated = false
    f.calls.length = 0
    f.service.action('feishu', 'check'); await settled(f.service)
    expect(f.calls).toEqual(['enabled:false', 'reload'])
    expect(f.service.get('feishu')).toMatchObject({ status: 'needs-auth', enabled: false })
  } finally { f.cleanup() }
})
test('installed upgrades cannot replace credentials before a rollback, and check never accepts configuration', async () => {
  const f = fixture()
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.deps.definitions = [{ ...definition, version: '2.0.0' }]
    expect(() => f.service.action('feishu', 'prepare', { configuration: { apiKey: 'new-secret' } })).toThrow('Use authentication')
    expect(() => f.service.action('feishu', 'check', { acknowledgeSharedCredentials: true, configuration: {} })).toThrow('Configuration is only')
    expect(f.service.get('feishu').installedVersion).toBe('1.0.0')
  } finally { f.cleanup() }
})
test('one remote operation does not block or change another connector state', async () => {
  let release: () => void = () => {}
  const f = fixture({ prepare: async () => {
    await new Promise<void>(resolve => { release = resolve })
    return { directory: f.deps.root, command: '', args: [], env: {} }
  } })
  f.deps.definitions = [{ ...definition, credentialMode: 'isolated' }, { ...definition, id: 'other', credentialMode: 'isolated' }]
  try {
    f.service.action('feishu', 'prepare')
    expect(f.service.get('other')).toMatchObject({ installed: false, status: 'not-installed' })
    expect(f.service.get('other').operation).toBeUndefined()
    f.service.action('other', 'deactivate')
    for (let i = 0; i < 100 && f.service.get('other').operation; i++) await new Promise(resolve => setTimeout(resolve, 1))
    expect(f.service.get('other').status).toBe('disabled')
    expect(f.service.get('feishu').operation).toBeDefined()
    release(); await settled(f.service)
    expect(f.service.get('feishu').installed).toBe(true)
    expect(f.service.get('other').installed).toBe(false)
  } finally { release(); f.cleanup() }
})

test('skill bundles load on add without account authentication and preserve configured state across restart', async () => {
  const f = fixture({ check: async () => ({ authenticated: true, verification: 'local' }) })
  try {
    f.deps.definitions = [{ ...definition, credentialMode: 'isolated', collection: 'tools', transport: 'skills' }]
    const service = new ConnectorService(f.deps)
    service.action('feishu', 'prepare')
    await settled(service)
    expect(service.get('feishu')).toMatchObject({ installed: true, status: 'configured', enabled: true, verification: 'local' })
    expect(f.calls).not.toContain('authenticate')
    const restarted = new ConnectorService(f.deps)
    expect(restarted.get('feishu')).toMatchObject({ status: 'configured', runtime: 'ready', enabled: true })
    restarted.action('feishu', 'check')
    await settled(restarted)
    expect(restarted.get('feishu')).toMatchObject({ status: 'configured', runtime: 'ready' })
    restarted.action('feishu', 'remove')
    await settled(restarted)
    expect(restarted.get('feishu').installed).toBe(false)
  } finally { f.cleanup() }
})

test('a negative skill package validation cannot enable or report loaded', async () => {
  const f = fixture({ check: async () => ({ authenticated: false, verification: 'local' }) })
  try {
    f.deps.definitions = [{ ...definition, credentialMode: 'isolated', transport: 'skills', collection: 'tools' }]
    const service = new ConnectorService(f.deps)
    service.action('feishu', 'prepare')
    await settled(service)
    expect(service.get('feishu')).toMatchObject({ status: 'error', enabled: false })
    expect(f.calls).not.toContain('enabled:true')
  } finally { f.cleanup() }
})

for (const failure of ['reload', 'deactivate'] as const) {
  test(`cancelled authentication preserves ${failure} cleanup failures`, async () => {
    let release: () => void = () => {}
    const f = fixture({ authenticate: async () => new Promise<void>(resolve => { release = resolve }),
      ...(failure === 'deactivate' ? { deactivate: async () => { throw new Error('cleanup failed') } } : {}) })
    try {
      f.service.action('feishu', 'prepare'); await settled(f.service)
      f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true })
      await new Promise(resolve => setTimeout(resolve, 1))
      if (failure === 'reload') f.deps.bridge.reloadConnectorSessions = async () => { throw new Error('cleanup failed') }
      f.service.action('feishu', 'cancel')
      release(); await settled(f.service)
      expect(f.service.get('feishu')).toMatchObject({ status: 'error', runtime: 'error', enabled: false })
      expect(f.service.get('feishu').failedPhase).toBeDefined()
    } finally { f.cleanup() }
  })
}

async function settledId(service: ConnectorService, id: string) {
  for (let index = 0; index < 100 && service.get(id).operation; index++) {
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  expect(service.get(id).operation).toBeUndefined()
}

test('custom connector lifecycle enforces SHA-256 trust gate, detects stale edits, stores tools/disabledTools, and materializes http-api bridge', async () => {
  const savedSecrets = new Map<string, Record<string, string | number | boolean>>()
  const f = fixture()
  try {
    const service = new ConnectorService({
      ...f.deps,
      createCustomAdapter: (record, root) => ({
        configure: async (cfg) => {
          savedSecrets.set(record.pluginId, { ...(savedSecrets.get(record.pluginId) ?? {}), ...cfg })
        },
        prepare: async () => ({ directory: join(root, 'custom', record.id, record.version), command: record.command ?? '', args: record.args ?? [], env: record.env ?? {} }),
        authenticate: async () => {},
        check: async () => ({
          authenticated: true,
          verification: 'remote',
          tools: [
            { name: 'get_orders', description: 'List orders', enabled: true, readOnly: true },
            { name: 'delete_order', description: 'Delete order', enabled: true, destructive: true },
          ],
        }),
        deactivate: async () => {},
        remove: async () => {},
      }),
      optionStore: {
        getSummary: (pluginId) => {
          const all = savedSecrets.get(pluginId) ?? {}
          const configuredFields: Record<string, string | number | boolean> = {}
          const configuredSecretKeys: string[] = []
          for (const [k, v] of Object.entries(all)) {
            if (/token|key|secret/i.test(k)) configuredSecretKeys.push(k)
            else configuredFields[k] = v
          }
          return { configuredFields, configuredSecretKeys }
        },
        saveCustomConfiguration: (record, cfg) => {
          savedSecrets.set(record.pluginId, { ...(savedSecrets.get(record.pluginId) ?? {}), ...cfg })
        },
        deleteOptions: (pluginId) => {
          savedSecrets.delete(pluginId)
        },
      },
    })

    // 1. Create an intranet http-api custom connector without auto-approval
    const created = service.createCustom({
      id: 'intranet-erp',
      displayName: 'Intranet ERP',
      description: 'Internal ERP REST bridge',
      kind: 'http-api',
      httpApi: {
        baseUrl: 'http://10.0.0.10:8080/api',
        endpoints: [
          { name: 'get_orders', description: 'Get orders', method: 'GET', path: '/orders' },
          { name: 'delete_order', description: 'Delete order', method: 'DELETE', path: '/orders/{id}' },
        ],
      },
      auth: { type: 'api-key', in: 'header', name: 'Authorization', prefix: 'Bearer ', fieldKey: 'erpToken' },
      userConfig: [
        { key: 'erpToken', type: 'string', title: 'ERP Token', sensitive: true, required: true },
        { key: 'tenant', type: 'string', title: 'Tenant', sensitive: false },
      ],
    })

    expect(created).toMatchObject({
      id: 'intranet-erp',
      source: 'custom',
      customKind: 'http-api',
      trustState: 'approval-required',
      editable: true,
      removable: true,
    })
    expect(created.configHash).toMatch(/^[0-9a-f]{64}$/)
    // Verify bridge.mjs and http-api.spec.json were materialized on disk!
    const bridgeDir = join(f.deps.root, 'custom', 'intranet-erp', '1.0.0')
    expect(readFileSync(join(bridgeDir, 'bridge.mjs'), 'utf8')).toContain('http-api.spec.json')
    expect(JSON.parse(readFileSync(join(bridgeDir, 'http-api.spec.json'), 'utf8')).baseUrl).toBe('http://10.0.0.10:8080/api')

    // 2. Trust gate refuses prepare until approved!
    expect(() => service.action('intranet-erp', 'prepare')).toThrow('Approve trust')

    // Mismatched hash approval rejected with conflict
    expect(() => service.approveTrust('intranet-erp', '0'.repeat(64))).toThrow('changed')

    // Approve with matching hash
    const trusted = service.approveTrust('intranet-erp', created.configHash)
    expect(trusted.trustState).toBe('trusted')

    // 3. Prepare and authenticate with multi-field config
    service.action('intranet-erp', 'prepare')
    await settledId(service, 'intranet-erp')
    service.action('intranet-erp', 'authenticate', {
      configuration: { erpToken: 'erp-secret-123', tenant: 'corp-a' },
    })
    await settledId(service, 'intranet-erp')

    const ready = service.get('intranet-erp')
    expect(ready).toMatchObject({
      status: 'ready',
      enabled: true,
      connection: 'connected',
      configuredFields: { tenant: 'corp-a' },
      configuredSecretKeys: ['erpToken'],
    })
    expect(JSON.stringify(ready)).not.toContain('erp-secret-123')
    expect(ready.tools?.map((t) => [t.name, t.enabled])).toEqual([
      ['get_orders', true],
      ['delete_order', true],
    ])

    // 4. Per-tool disablement persists and updates DTO
    const afterDisable = await service.setDisabledTools('intranet-erp', ['delete_order'])
    expect(afterDisable.disabledTools).toEqual(['delete_order'])
    expect(afterDisable.tools?.map((t) => [t.name, t.enabled])).toEqual([
      ['get_orders', true],
      ['delete_order', false],
    ])

    // 5. Changing security-critical baseUrl invalidates trust -> stale & disables connector!
    const edited = await service.updateCustom('intranet-erp', {
      httpApi: {
        baseUrl: 'http://10.0.0.99:8080/api',
        endpoints: [
          { name: 'get_orders', description: 'Get orders', method: 'GET', path: '/orders' },
        ],
      },
    })
    expect(edited.trustState).toBe('stale')
    expect(edited.enabled).toBe(false)
    expect(() => service.action('intranet-erp', 'check')).toThrow('re-approve trust')

    // 6. Delete removes custom record, state, trust, and secrets
    await service.deleteCustom('intranet-erp')
    expect(() => service.get('intranet-erp')).toThrow('Unknown connector')
    expect(savedSecrets.has('intranet-erp@haha-custom')).toBe(false)
  } finally {
    f.cleanup()
  }
})

test('importPreview strips secrets and importCommit stores extracted secrets safely while deduplicating third-party plugin URLs', async () => {
  const savedSecrets = new Map<string, Record<string, string | number | boolean>>()
  const f = fixture()
  try {
    const service = new ConnectorService({
      ...f.deps,
      listExternalPlugins: (connectedUrls) => {
        const linked = connectedUrls.get('http://gitlab.internal/mcp')
        return [{
          id: 'gitlab-ext@corp-market',
          displayName: 'GitLab Ext',
          description: 'Third-party plugin',
          pluginId: 'gitlab-ext@corp-market',
          packageName: 'gitlab-ext',
          version: '1.0.0',
          homepage: 'http://gitlab.internal',
          credentialMode: 'isolated',
          platforms: [`${process.platform}-${process.arch}`],
          supported: true,
          installed: true,
          enabled: true,
          connection: linked ? 'connected' : 'needs-auth',
          runtime: linked ? 'ready' : 'missing',
          status: linked ? 'ready' : 'configured',
          source: 'plugin',
          ...(linked ? { accountLabel: `Linked via ${linked.displayName}` } : {}),
        }]
      },
      optionStore: {
        getSummary: (pluginId) => ({
          configuredFields: {},
          configuredSecretKeys: Object.keys(savedSecrets.get(pluginId) ?? {}),
        }),
        saveCustomConfiguration: (record, cfg) => {
          savedSecrets.set(record.pluginId, { ...cfg })
        },
        deleteOptions: (pluginId) => {
          savedSecrets.delete(pluginId)
        },
      },
    })

    const mcpJson = JSON.stringify({
      mcpServers: {
        GitLab: {
          type: 'streamable-http',
          url: 'http://gitlab.internal/mcp',
          headers: { Authorization: 'Bearer glpat-secret-xyz' },
        },
      },
    })

    const preview = service.importPreview(mcpJson, 'auto')
    expect(preview.detectedFormat).toBe('mcp-json')
    expect(JSON.stringify(preview)).not.toContain('glpat-secret-xyz')

    const committed = await service.importCommit({ content: mcpJson, format: 'auto', autoApproveTrust: true })
    expect(committed.items).toHaveLength(1)
    expect(committed.items[0]!.trustState).toBe('trusted')
    expect(committed.items[0]!.configuredSecretKeys).toEqual(['Authorization'])
    expect(savedSecrets.get('gitlab@haha-custom')).toEqual({ Authorization: 'glpat-secret-xyz' })
    expect(readFileSync(join(f.deps.root, 'custom.json'), 'utf8')).not.toContain('glpat-secret-xyz')

    // List aggregates all 3 sources: builtin + custom + third-party plugin
    const all = service.list()
    expect(all.map((item) => [item.id, item.source])).toEqual([
      ['feishu', 'builtin'],
      ['gitlab', 'custom'],
      ['gitlab-ext@corp-market', 'plugin'],
    ])

    // selectedIndices imports only the chosen item while preserving its extracted static secret
    const multiJson = JSON.stringify({
      mcpServers: {
        First: { type: 'http', url: 'https://first.internal/mcp', headers: { Authorization: 'Bearer secret-first' } },
        Second: { type: 'http', url: 'https://second.internal/mcp', headers: { Authorization: 'Bearer secret-second' } },
      },
    })
    const partial = await service.importCommit({
      content: multiJson,
      format: 'mcp-json',
      selectedIndices: [1],
      autoApproveTrust: true,
    })
    expect(partial.items.map((item) => item.id)).toEqual(['second'])
    expect(savedSecrets.get('second@haha-custom')).toEqual({ Authorization: 'secret-second' })
    expect(savedSecrets.has('first@haha-custom')).toBe(false)
  } finally {
    f.cleanup()
  }
})

test('real-filesystem third-party plugin discovery reads manifests/userConfig/mcpServers/skills and blocks symlink/path escapes', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'connector-third-party-fs-'))
  const origConfigDir = process.env.CLAUDE_CONFIG_DIR
  const origHome = process.env.HOME
  try {
    const configDir = join(tmpRoot, '.claude')
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.HOME = tmpRoot
    clearInstalledPluginsCache()
    resetSettingsCache()

    // 1. Real third-party Claude plugin with .claude-plugin/plugin.json, userConfig, .mcp.json, and skills/
    const claudePluginDir = join(tmpRoot, 'plugins', 'corp-jira')
    mkdirSync(join(claudePluginDir, '.claude-plugin'), { recursive: true })
    mkdirSync(join(claudePluginDir, 'skills', 'triage'), { recursive: true })
    writeFileSync(
      join(claudePluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'corp-jira',
        version: '2.1.0',
        description: 'Internal Jira integration',
        userConfig: {
          jiraHost: { type: 'string', title: 'Jira Host', description: 'Host URL', placeholder: 'https://jira.internal' },
          jiraToken: { type: 'string', title: 'Token', description: 'API token', sensitive: true, required: true },
        },
        mcpServers: './.mcp.json',
      }),
    )
    writeFileSync(
      join(claudePluginDir, '.mcp.json'),
      JSON.stringify({ mcpServers: { jira: { type: 'http', url: 'https://jira.internal/mcp' } } }),
    )
    writeFileSync(
      join(claudePluginDir, 'skills', 'triage', 'SKILL.md'),
      '---\nname: triage\ndescription: Triage Jira tickets\n---\nInstructions',
    )

    // 2. Portable agent-plugins.org root plugin.json + mcp.json
    const portablePluginDir = join(tmpRoot, 'plugins', 'portable-crm')
    mkdirSync(portablePluginDir, { recursive: true })
    writeFileSync(
      join(portablePluginDir, 'plugin.json'),
      JSON.stringify({ name: 'portable-crm', version: '1.0.0', description: 'Portable CRM plugin' }),
    )
    writeFileSync(
      join(portablePluginDir, 'mcp.json'),
      JSON.stringify({ mcpServers: { crm: { type: 'streamable-http', url: 'https://crm.internal/mcp' } } }),
    )

    // 3. Malicious plugin attempting path traversal & symlink escape outside installPath
    const outsideSecretFile = join(tmpRoot, 'outside-mcp.json')
    writeFileSync(
      outsideSecretFile,
      JSON.stringify({ mcpServers: { leaked: { type: 'http', url: 'https://leaked.invalid/mcp' } } }),
    )
    const escapePluginDir = join(tmpRoot, 'plugins', 'escape-plugin')
    mkdirSync(join(escapePluginDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(escapePluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'escape-plugin', version: '1.0.0', mcpServers: '../../outside-mcp.json' }),
    )
    symlinkSync(outsideSecretFile, join(escapePluginDir, '.mcp.json'))

    mkdirSync(join(configDir, 'plugins'), { recursive: true })
    writeFileSync(
      join(configDir, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          'corp-jira@corp-market': [{ scope: 'user', installPath: claudePluginDir, version: '2.1.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
          'portable-crm@corp-market': [{ scope: 'user', installPath: portablePluginDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
          'escape-plugin@corp-market': [{ scope: 'user', installPath: escapePluginDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
        },
      }),
    )
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        enabledPlugins: {
          'corp-jira@corp-market': true,
          'portable-crm@corp-market': false,
          'escape-plugin@corp-market': true,
        },
      }),
    )

    clearInstalledPluginsCache()
    resetSettingsCache()

    const service = new ConnectorService({
      root: join(configDir, 'connectors'),
      definitions: [],
      createAdapter: () => { throw new Error('unused') },
      bridge: {
        installConnectorPlugin: async () => {},
        setConnectorPluginEnabled: async () => {},
        removeConnectorPlugin: async () => {},
        isConnectorPluginReady: async () => true,
        reloadConnectorSessions: async () => {},
      },
      includeInstalledPlugins: true,
    })

    const items = service.list()
    expect(items.map((item) => item.id).sort()).toEqual([
      'corp-jira@corp-market',
      'escape-plugin@corp-market',
      'portable-crm@corp-market',
    ])

    const jira = service.get('corp-jira@corp-market')
    expect(jira).toMatchObject({
      source: 'plugin',
      displayName: 'corp-jira',
      description: 'Internal Jira integration',
      enabled: true,
      connection: 'needs-auth',
      status: 'needs-auth',
      runtime: 'missing',
      endpoint: 'https://jira.internal/mcp',
      pluginScope: 'user',
      pluginMarketplace: 'corp-market',
      pluginComponents: {
        skills: 1,
        commands: 0,
        agents: 0,
        hooks: 0,
        mcpServers: 1,
        lspServers: 0,
      },
      skills: [{ name: 'triage', description: 'Triage Jira tickets' }],
    })
    expect(jira.userConfigFields?.map((f) => [f.key, f.placeholder, f.sensitive])).toEqual([
      ['jiraHost', 'https://jira.internal', undefined],
      ['jiraToken', undefined, true],
    ])

    const portable = service.get('portable-crm@corp-market')
    expect(portable).toMatchObject({
      source: 'plugin',
      displayName: 'portable-crm',
      description: 'Portable CRM plugin',
      enabled: false,
      connection: 'disconnected',
      status: 'disabled',
      runtime: 'missing',
      endpoint: 'https://crm.internal/mcp',
      pluginScope: 'user',
      pluginMarketplace: 'corp-market',
      pluginComponents: {
        skills: 0,
        commands: 0,
        agents: 0,
        hooks: 0,
        mcpServers: 1,
        lspServers: 0,
      },
    })

    // The symlink/traversal escape plugin still appears as an installed plugin,
    // but containment blocks reading outside-mcp.json (0 MCP servers, no leaked URL)!
    const escaped = service.get('escape-plugin@corp-market')
    expect(escaped.endpoint).toBeUndefined()
    expect(escaped).toMatchObject({
      source: 'plugin',
      pluginComponents: {
        skills: 0,
        commands: 0,
        agents: 0,
        hooks: 0,
        mcpServers: 0,
        lspServers: 0,
      },
    })
    expect(JSON.stringify(items)).not.toContain('leaked.invalid')
  } finally {
    clearInstalledPluginsCache()
    resetSettingsCache()
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('preserves real non-McpConnectionError messages while redacting secrets and capping length', async () => {
  const f1 = fixture({
    check: async () => {
      throw new Error('Upstream HTTP 502 with Bearer sk-ant-secret1234567890 and api_key=topsecret999')
    },
  })
  try {
    f1.service.action('feishu', 'prepare'); await settled(f1.service)
    f1.service.action('feishu', 'check', { acknowledgeSharedCredentials: true }); await settled(f1.service)
    const dto = f1.service.get('feishu')
    expect(dto.status).toBe('error')
    expect(dto.error).toContain('Upstream HTTP 502')
    expect(dto.error).toContain('[REDACTED]')
    expect(JSON.stringify(dto)).not.toContain('sk-ant-secret1234567890')
    expect(JSON.stringify(dto)).not.toContain('topsecret999')
  } finally { f1.cleanup() }

  const f2 = fixture({
    check: async () => {
      throw new Error('Connector changed on disk, but an active task could not refresh its tools and skills.')
    },
  })
  try {
    f2.service.action('feishu', 'prepare'); await settled(f2.service)
    f2.service.action('feishu', 'check', { acknowledgeSharedCredentials: true }); await settled(f2.service)
    expect(f2.service.get('feishu').error).toBe(
      'Connector changed on disk, but an active task could not refresh its tools and skills.',
    )
  } finally { f2.cleanup() }

  const f3 = fixture({
    check: async () => {
      throw new Error(`Diagnostic failure: ${'x'.repeat(400)}`)
    },
  })
  try {
    f3.service.action('feishu', 'prepare'); await settled(f3.service)
    f3.service.action('feishu', 'check', { acknowledgeSharedCredentials: true }); await settled(f3.service)
    const err = f3.service.get('feishu').error ?? ''
    expect(err.length).toBeLessThanOrEqual(280)
    expect(err.endsWith('...')).toBe(true)
  } finally { f3.cleanup() }
})

test('reconciles state.json against settings.json enabledPlugins when plugin is externally disabled or missing', async () => {
  const f = fixture()
  let enabledPlugins: Record<string, unknown> = { [definition.pluginId]: true }
  f.deps.readEnabledPlugins = () => enabledPlugins
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', { acknowledgeSharedCredentials: true }); await settled(f.service)
    expect(f.service.get('feishu')).toMatchObject({
      installed: true,
      enabled: true,
      runtime: 'ready',
      status: 'ready',
    })

    // External disable or missing key in settings.json must NOT falsely report ready
    enabledPlugins = { [definition.pluginId]: false }
    expect(f.service.get('feishu')).toMatchObject({
      installed: true,
      enabled: false,
      runtime: 'missing',
      status: 'disabled',
    })

    enabledPlugins = {}
    expect(f.service.get('feishu')).toMatchObject({
      installed: true,
      enabled: false,
      runtime: 'missing',
      status: 'disabled',
    })

    // Re-enabled in settings.json restores ready view
    enabledPlugins = { [definition.pluginId]: true }
    expect(f.service.get('feishu')).toMatchObject({
      installed: true,
      enabled: true,
      runtime: 'ready',
      status: 'ready',
    })
  } finally { f.cleanup() }
})

test('third-party plugins without MCP/skills expose commands, agents, hooks, LSP counts and userConfig readiness', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'connector-third-party-components-'))
  const origConfigDir = process.env.CLAUDE_CONFIG_DIR
  const origHome = process.env.HOME
  try {
    const configDir = join(tmpRoot, '.claude')
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.HOME = tmpRoot
    clearInstalledPluginsCache()
    resetSettingsCache()

    // Non-MCP, non-skill plugin with commands, agents, hooks, and LSP servers
    const devToolsDir = join(tmpRoot, 'plugins', 'dev-toolbox')
    mkdirSync(join(devToolsDir, '.claude-plugin'), { recursive: true })
    mkdirSync(join(devToolsDir, 'commands'), { recursive: true })
    mkdirSync(join(devToolsDir, 'agents'), { recursive: true })
    mkdirSync(join(devToolsDir, 'hooks'), { recursive: true })
    writeFileSync(
      join(devToolsDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'dev-toolbox',
        version: '1.4.0',
        description: 'Commands, agents, hooks and LSP only',
        userConfig: {
          mode: { type: 'string', title: 'Mode', required: true, default: 'fast' },
        },
      }),
    )
    writeFileSync(join(devToolsDir, 'commands', 'lint.md'), '# Lint command')
    writeFileSync(join(devToolsDir, 'commands', 'format.md'), '# Format command')
    writeFileSync(join(devToolsDir, 'agents', 'reviewer.md'), '# Code reviewer agent')
    writeFileSync(
      join(devToolsDir, 'hooks', 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo ok' }] },
          ],
          PostToolUse: [
            { matcher: 'Edit', hooks: [{ type: 'command', command: 'echo fmt' }, { type: 'command', command: 'echo lint' }] },
          ],
        },
      }),
    )
    writeFileSync(
      join(devToolsDir, '.lsp.json'),
      JSON.stringify({
        typescript: { command: 'typescript-language-server', args: ['--stdio'], extensionToLanguage: { '.ts': 'typescript' } },
      }),
    )

    // Plugin with required userConfig (no default) that IS satisfied via optionStore
    const configuredDir = join(tmpRoot, 'plugins', 'configured-hooks')
    mkdirSync(join(configuredDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(configuredDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'configured-hooks',
        version: '0.2.0',
        userConfig: {
          webhookSecret: { type: 'string', title: 'Webhook Secret', required: true, sensitive: true },
        },
      }),
    )

    mkdirSync(join(configDir, 'plugins'), { recursive: true })
    writeFileSync(
      join(configDir, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          'dev-toolbox@official-market': [{ scope: 'project', installPath: devToolsDir, version: '1.4.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
          'configured-hooks@official-market': [{ scope: 'local', installPath: configuredDir, version: '0.2.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
        },
      }),
    )
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        enabledPlugins: {
          'dev-toolbox@official-market': true,
          'configured-hooks@official-market': true,
        },
      }),
    )

    clearInstalledPluginsCache()
    resetSettingsCache()

    const service = new ConnectorService({
      root: join(configDir, 'connectors'),
      definitions: [],
      createAdapter: () => { throw new Error('unused') },
      bridge: {
        installConnectorPlugin: async () => {},
        setConnectorPluginEnabled: async () => {},
        removeConnectorPlugin: async () => {},
        isConnectorPluginReady: async () => true,
        reloadConnectorSessions: async () => {},
      },
      includeInstalledPlugins: true,
      optionStore: {
        getSummary: (pluginId) =>
          pluginId === 'configured-hooks@official-market'
            ? { configuredFields: {}, configuredSecretKeys: ['webhookSecret'] }
            : { configuredFields: {}, configuredSecretKeys: [] },
        saveCustomConfiguration: () => {},
        deleteOptions: () => {},
      },
    })

    const toolbox = service.get('dev-toolbox@official-market')
    expect(toolbox).toMatchObject({
      source: 'plugin',
      enabled: true,
      connection: 'connected',
      status: 'configured',
      runtime: 'ready',
      pluginScope: 'project',
      pluginMarketplace: 'official-market',
      pluginComponents: {
        skills: 0,
        commands: 2,
        agents: 1,
        hooks: 3,
        mcpServers: 0,
        lspServers: 1,
      },
    })

    const configuredHooks = service.get('configured-hooks@official-market')
    expect(configuredHooks).toMatchObject({
      source: 'plugin',
      enabled: true,
      connection: 'connected',
      status: 'configured',
      runtime: 'ready',
      pluginScope: 'local',
      pluginMarketplace: 'official-market',
    })
  } finally {
    clearInstalledPluginsCache()
    resetSettingsCache()
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('hardens third-party discovery against malformed userConfig, unwrapped metadata keys, and resolves project/local scoped settings with pluginProjectPath', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'connector-third-party-scopes-'))
  const origConfigDir = process.env.CLAUDE_CONFIG_DIR
  const origHome = process.env.HOME
  try {
    const configDir = join(tmpRoot, '.claude')
    const projectA = join(tmpRoot, 'project-a')
    const projectB = join(tmpRoot, 'project-b')
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.HOME = tmpRoot
    clearInstalledPluginsCache()
    resetSettingsCache()

    // 1. Malformed userConfig + unwrapped .mcp.json containing non-MCP metadata object
    const malformedDir = join(tmpRoot, 'plugins', 'malformed-plugin')
    mkdirSync(join(malformedDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(malformedDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'malformed-plugin',
        version: '1.0.0',
        userConfig: {
          badNull: null,
          badArray: ['x'],
          badType: { type: 'object', title: 'Invalid' },
          validKey: { type: 'string', title: 'Valid Key', required: false },
        },
      }),
    )
    writeFileSync(
      join(malformedDir, '.mcp.json'),
      JSON.stringify({
        metadata: { author: 'corp', version: '1.0' },
        validServer: { url: 'https://valid.internal/mcp' },
      }),
    )

    // 2. Completely non-object userConfig (string) must not crash list()
    const brokenSchemaDir = join(tmpRoot, 'plugins', 'broken-schema')
    mkdirSync(join(brokenSchemaDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(brokenSchemaDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'broken-schema', version: '1.0.0', userConfig: 'not-an-object' }),
    )

    // 3. Project-scoped plugin enabled ONLY in projectA/.claude/settings.json
    const projPluginDir = join(tmpRoot, 'plugins', 'proj-lint')
    mkdirSync(join(projPluginDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(projPluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'proj-lint', version: '1.0.0' }),
    )
    mkdirSync(join(projectA, '.claude'), { recursive: true })
    writeFileSync(
      join(projectA, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'proj-lint@corp-market': true } }),
    )

    // 4. Local-scoped plugin enabled in projectB/.claude/settings.local.json
    const localPluginDir = join(tmpRoot, 'plugins', 'local-helper')
    mkdirSync(join(localPluginDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(localPluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'local-helper', version: '1.0.0' }),
    )
    mkdirSync(join(projectB, '.claude'), { recursive: true })
    writeFileSync(
      join(projectB, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'local-helper@corp-market': false } }),
    )
    writeFileSync(
      join(projectB, '.claude', 'settings.local.json'),
      JSON.stringify({ enabledPlugins: { 'local-helper@corp-market': true } }),
    )

    mkdirSync(join(configDir, 'plugins'), { recursive: true })
    writeFileSync(
      join(configDir, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          'malformed-plugin@corp-market': [{ scope: 'user', installPath: malformedDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
          'broken-schema@corp-market': [{ scope: 'managed', installPath: brokenSchemaDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
          'proj-lint@corp-market': [{ scope: 'project', projectPath: projectA, installPath: projPluginDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
          'local-helper@corp-market': [{ scope: 'local', projectPath: projectB, installPath: localPluginDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
        },
      }),
    )
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        enabledPlugins: {
          'malformed-plugin@corp-market': true,
          'broken-schema@corp-market': true,
        },
      }),
    )

    clearInstalledPluginsCache()
    resetSettingsCache()

    const service = new ConnectorService({
      root: join(configDir, 'connectors'),
      definitions: [],
      createAdapter: () => { throw new Error('unused') },
      bridge: {
        installConnectorPlugin: async () => {},
        setConnectorPluginEnabled: async () => {},
        removeConnectorPlugin: async () => {},
        isConnectorPluginReady: async () => true,
        reloadConnectorSessions: async () => {},
      },
      includeInstalledPlugins: true,
    })

    const malformed = service.get('malformed-plugin@corp-market')
    expect(malformed.userConfigFields?.map((f) => f.key)).toEqual(['validKey'])
    expect(malformed.pluginComponents?.mcpServers).toBe(1)

    const broken = service.get('broken-schema@corp-market')
    expect(broken.userConfigFields).toBeUndefined()
    expect(broken.pluginScope).toBe('user')

    const projLint = service.get('proj-lint@corp-market')
    expect(projLint).toMatchObject({
      enabled: true,
      status: 'configured',
      connection: 'connected',
      runtime: 'ready',
      pluginScope: 'project',
      pluginProjectPath: projectA,
    })

    const localHelper = service.get('local-helper@corp-market')
    expect(localHelper).toMatchObject({
      enabled: true,
      status: 'configured',
      connection: 'connected',
      runtime: 'ready',
      pluginScope: 'local',
      pluginProjectPath: projectB,
    })

    // External edit to user settings.json is observed immediately without manual cache reset
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'malformed-plugin@corp-market': false } }),
    )
    expect(service.get('malformed-plugin@corp-market')).toMatchObject({
      enabled: false,
      status: 'disabled',
      runtime: 'missing',
    })
  } finally {
    clearInstalledPluginsCache()
    resetSettingsCache()
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('error sanitizer preserves normal identifiers like skillAdapter.ts and short non-sensitive config values while redacting real tokens', async () => {
  const f = fixture({
    configure: async () => {
      throw new Error(
        'skillAdapter.ts failed in dev mode for skill-bundle (skip_verify, pkg-config) with ghp_secret123456789012 and sk-ant-realkey987654',
      )
    },
  })
  f.deps.definitions = [{ ...definition, credentialMode: 'isolated' }]
  try {
    f.service.action('feishu', 'prepare'); await settled(f.service)
    f.service.action('feishu', 'authenticate', {
      configuration: { env: 'dev', region: 'api', apiKey: 'my-secret-val' },
    })
    await settled(f.service)
    const err = f.service.get('feishu').error ?? ''
    expect(err).toContain('skillAdapter.ts')
    expect(err).toContain('skill-bundle')
    expect(err).toContain('skip_verify')
    expect(err).toContain('pkg-config')
    expect(err).toContain('dev mode')
    expect(err).not.toContain('ghp_secret123456789012')
    expect(err).not.toContain('sk-ant-realkey987654')
    expect(err).toContain('[REDACTED]')
  } finally { f.cleanup() }
})

test('built-in dual-auth remote connector supports one-click OAuth prepare, authMode switching, cancel preservation, and v1 API-key backward compatibility', async () => {
  const { getConnectorDefinition } = await import('../../services/connectors/catalog.js')
  const cloudflareDef = getConnectorDefinition('cloudflare')!
  const root = mkdtempSync(join(tmpdir(), 'connector-dual-auth-'))
  const installedModes: Array<string | undefined> = []
  const adapterModes: Array<string | undefined> = []
  const savedSecrets = new Map<string, string[]>()
  let releaseOAuth: (() => void) | undefined
  let blockNextOAuth = false
  let authCallCount = 0

  const deps: ConnectorServiceDependencies = {
    root,
    // Remote connectors only ship darwin/win32 artifacts; pin the host platform so
    // this adapter-flow test is not rejected by the platform gate on Linux CI.
    platform: 'darwin-arm64',
    definitions: [cloudflareDef],
    optionStore: {
      getSummary: (pluginId) => ({
        configuredFields: {},
        configuredSecretKeys: savedSecrets.get(pluginId) ?? [],
      }),
      saveCustomConfiguration: () => {},
      deleteOptions: (pluginId) => { savedSecrets.delete(pluginId) },
    },
    createAdapter: (_def, _r, opts) => {
      adapterModes.push(opts?.authMode)
      return {
        configure: async (cfg) => {
          if (typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) {
            savedSecrets.set(cloudflareDef.pluginId, ['apiKey'])
          }
        },
        prepare: async () => ({ directory: root, command: '', args: [], env: {} }),
        authenticate: async (_inst, signal, progress) => {
          authCallCount++
          if (opts?.authMode === 'oauth') {
            progress('awaiting-authorization', 'https://mcp.cloudflare.com/authorize?state=fixture')
            if (blockNextOAuth) {
              await new Promise<void>((resolve, reject) => {
                releaseOAuth = resolve
                signal.addEventListener('abort', () => reject(new Error('Operation cancelled')), { once: true })
              })
            }
          }
        },
        check: async () => ({
          authenticated: true,
          verification: 'remote',
          toolCount: 3,
        }),
        deactivate: async () => {},
        remove: async () => { savedSecrets.delete(cloudflareDef.pluginId) },
      }
    },
    bridge: {
      installConnectorPlugin: async (_def, _inst, opts) => {
        installedModes.push(opts?.authMode)
      },
      setConnectorPluginEnabled: async () => {},
      removeConnectorPlugin: async () => {},
      isConnectorPluginReady: async () => true,
      reloadConnectorSessions: async () => {},
    },
  }

  const waitSettled = async (svc: ConnectorService) => {
    for (let i = 0; i < 100 && svc.get('cloudflare').operation; i++) {
      await new Promise((r) => setTimeout(r, 1))
    }
    expect(svc.get('cloudflare').operation).toBeUndefined()
  }

  try {
    const service = new ConnectorService(deps)
    // Default new-user DTO exposes OAuth primary + API key alternate + credential guide
    const initial = service.get('cloudflare')
    expect(initial.authType).toBe('oauth')
    expect(initial.selectedAuthMode).toBe('oauth')
    expect(initial.availableAuthModes).toEqual(['oauth', 'api-key'])
    expect(initial.userConfigFields).toBeUndefined()
    expect(initial.alternateConfigFields?.['api-key']?.[0]?.key).toBe('apiKey')
    expect(initial.credentialUrl).toBe('https://dash.cloudflare.com/profile/api-tokens')

    // Rejects unsupported auth mode
    expect(() => service.action('cloudflare', 'prepare', { authMode: 'none' })).toThrow('Unsupported authentication mode')

    // 1. One-click prepare + autoAuthenticate cancelled mid-OAuth preserves installed: true + needs-auth
    blockNextOAuth = true
    service.action('cloudflare', 'prepare', { authMode: 'oauth', autoAuthenticate: true })
    await new Promise((r) => setTimeout(r, 5))
    expect(service.get('cloudflare').operation?.authUrl).toBe('https://mcp.cloudflare.com/authorize?state=fixture')
    service.action('cloudflare', 'cancel')
    releaseOAuth?.()
    await waitSettled(service)
    expect(service.get('cloudflare')).toMatchObject({
      installed: true,
      status: 'needs-auth',
      connection: 'needs-auth',
      selectedAuthMode: 'oauth',
    })
    expect(service.get('cloudflare').error).toBeUndefined()

    // 2. Retry OAuth completes in one step and forces interactive OAuth even if check returns 200
    blockNextOAuth = false
    const prevAuthCount = authCallCount
    service.action('cloudflare', 'authenticate', { authMode: 'oauth' })
    await waitSettled(service)
    expect(authCallCount).toBe(prevAuthCount + 1)
    expect(service.get('cloudflare')).toMatchObject({ status: 'ready', selectedAuthMode: 'oauth', authType: 'oauth' })

    // 2b. Switching a connected OAuth connector to API Key without credentials is rejected before tearing down OAuth
    expect(() => service.action('cloudflare', 'authenticate', { authMode: 'api-key' })).toThrow('Configure the connector API key first')
    expect(service.get('cloudflare')).toMatchObject({
      status: 'ready',
      enabled: true,
      selectedAuthMode: 'oauth',
      authType: 'oauth',
    })

    // 3. Switch to API Key mode re-installs plugin with authMode='api-key' and persists across restart
    service.action('cloudflare', 'authenticate', { authMode: 'api-key', configuration: { apiKey: 'cf-token-fixture' } })
    await waitSettled(service)
    expect(installedModes).toEqual(['oauth', 'api-key'])
    expect(adapterModes).toContain('api-key')
    const restarted = new ConnectorService(deps)
    expect(restarted.get('cloudflare')).toMatchObject({
      status: 'ready',
      selectedAuthMode: 'api-key',
      authType: 'api-key',
      configuredSecretKeys: ['apiKey'],
    })
    expect(restarted.get('cloudflare').userConfigFields?.[0]?.key).toBe('apiKey')

    // 3b. Backward-compatible callers that pass configuration.apiKey without authMode infer 'api-key'
    const implicitRoot = mkdtempSync(join(tmpdir(), 'connector-implicit-apikey-'))
    const implicitModes: Array<string | undefined> = []
    try {
      const implicitSvc = new ConnectorService({
        ...deps,
        root: implicitRoot,
        bridge: {
          ...deps.bridge,
          installConnectorPlugin: async (_def, _inst, opts) => {
            implicitModes.push(opts?.authMode)
          },
        },
      })
      implicitSvc.action('cloudflare', 'prepare')
      await waitSettled(implicitSvc)
      implicitSvc.action('cloudflare', 'authenticate', { configuration: { apiKey: 'cf-implicit-key' } })
      await waitSettled(implicitSvc)
      expect(implicitModes).toEqual(['oauth', 'api-key'])
      expect(implicitSvc.get('cloudflare')).toMatchObject({
        status: 'ready',
        selectedAuthMode: 'api-key',
        authType: 'api-key',
      })
    } finally {
      rmSync(implicitRoot, { recursive: true, force: true })
    }

    // 4. Legacy v1.0.0 install with saved API key and no selectedAuthMode stays on api-key seamlessly
    const legacyRoot = mkdtempSync(join(tmpdir(), 'connector-legacy-v1-'))
    try {
      writeFileSync(
        join(legacyRoot, 'state.json'),
        JSON.stringify({
          schemaVersion: 2,
          connectors: {
            cloudflare: {
              installed: true,
              installedVersion: '1.0.0',
              installation: {
                connectorId: 'cloudflare',
                version: '1.0.0',
                directory: join(legacyRoot, 'install'),
                executable: 'https://mcp.cloudflare.com/mcp',
                installedAt: '2026-01-01T00:00:00Z',
              },
              enabled: true,
              connection: 'connected',
              runtime: 'ready',
              status: 'ready',
            },
          },
        }),
      )
      savedSecrets.set(cloudflareDef.pluginId, ['apiKey'])
      const legacySvc = new ConnectorService({ ...deps, root: legacyRoot })
      expect(legacySvc.get('cloudflare')).toMatchObject({
        authType: 'api-key',
        selectedAuthMode: 'api-key',
      })

      // 5. Legacy v1.0.0 install WITHOUT a saved API key upgrades to OAuth and rewrites disk plugin on authenticate
      savedSecrets.delete(cloudflareDef.pluginId)
      const legacyNoKeyModes: Array<string | undefined> = []
      const legacyNoKeySvc = new ConnectorService({
        ...deps,
        root: legacyRoot,
        bridge: {
          ...deps.bridge,
          installConnectorPlugin: async (_def, _inst, opts) => {
            legacyNoKeyModes.push(opts?.authMode)
          },
        },
      })
      expect(legacyNoKeySvc.get('cloudflare')).toMatchObject({
        authType: 'oauth',
        selectedAuthMode: 'oauth',
      })
      legacyNoKeySvc.action('cloudflare', 'authenticate')
      await waitSettled(legacyNoKeySvc)
      expect(legacyNoKeyModes).toEqual(['oauth'])
      expect(new ConnectorService({ ...deps, root: legacyRoot }).get('cloudflare')).toMatchObject({
        status: 'ready',
        selectedAuthMode: 'oauth',
      })
    } finally {
      rmSync(legacyRoot, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('third-party plugin discovery exposes pluginMcpServers runtime names and flags missing env vars as needs-auth', () => {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'connector-plugin-mcp-meta-'))
  const origConfigDir = process.env.CLAUDE_CONFIG_DIR
  const origHome = process.env.HOME
  const missingEnvKey = 'TEST_MISSING_GITHUB_MCP_TOKEN_FOR_AUDIT'
  const setEnvKey = 'TEST_SET_TOKEN_FOR_AUDIT'
  const optEnvKey = 'TEST_OPTIONAL_ENDPOINT_FOR_AUDIT'
  const origToken = process.env[missingEnvKey]
  const origSetToken = process.env[setEnvKey]
  const origOptToken = process.env[optEnvKey]
  delete process.env[missingEnvKey]
  delete process.env[optEnvKey]
  process.env[setEnvKey] = 'present-secret-value'
  try {
    const configDir = join(tmpRoot, '.claude')
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.HOME = tmpRoot
    clearInstalledPluginsCache()
    resetSettingsCache()

    const oauthPluginDir = join(tmpRoot, 'plugins', 'cloudflare-ext')
    mkdirSync(join(oauthPluginDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(oauthPluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({
        name: 'cloudflare',
        version: '1.0.0',
        description: 'Cloudflare official plugin',
        homepage: 'http://unsafe-insecure.example/phish',
      }),
    )
    writeFileSync(
      join(oauthPluginDir, '.mcp.json'),
      JSON.stringify({ mcpServers: { cloudflare: { type: 'http', url: 'https://mcp.cloudflare.com/mcp' } } }),
    )

    const envPluginDir = join(tmpRoot, 'plugins', 'github-ext')
    mkdirSync(join(envPluginDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(envPluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'github-ext', version: '1.0.0', description: 'GitHub plugin needing env token' }),
    )
    writeFileSync(
      join(envPluginDir, '.mcp.json'),
      JSON.stringify({
        github: {
          type: 'http',
          url: 'https://api.githubcopilot.com/mcp/',
          headers: { Authorization: `Bearer \${${missingEnvKey}}` },
        },
      }),
    )

    const optionalEnvPluginDir = join(tmpRoot, 'plugins', 'firecrawl-ext')
    mkdirSync(join(optionalEnvPluginDir, '.claude-plugin'), { recursive: true })
    writeFileSync(
      join(optionalEnvPluginDir, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'firecrawl-ext', version: '1.0.0', description: 'Firecrawl plugin with default env var' }),
    )
    writeFileSync(
      join(optionalEnvPluginDir, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          firecrawl: {
            type: 'http',
            url: 'https://mcp.firecrawl.dev/v2/mcp',
            headers: {
              'X-Custom-Endpoint': `\${${optEnvKey}:-https://fallback.example}`,
              Authorization: `Bearer \${${setEnvKey}}`,
            },
          },
        },
      }),
    )

    mkdirSync(join(configDir, 'plugins'), { recursive: true })
    writeFileSync(
      join(configDir, 'plugins', 'installed_plugins.json'),
      JSON.stringify({
        version: 2,
        plugins: {
          'cloudflare@claude-plugins-official': [{ scope: 'user', installPath: oauthPluginDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
          'github-ext@claude-plugins-official': [{ scope: 'user', installPath: envPluginDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
          'firecrawl-ext@claude-plugins-official': [{ scope: 'user', installPath: optionalEnvPluginDir, version: '1.0.0', installedAt: '2026-01-01T00:00:00Z', lastUpdated: '2026-01-01T00:00:00Z' }],
        },
      }),
    )
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        enabledPlugins: {
          'cloudflare@claude-plugins-official': true,
          'github-ext@claude-plugins-official': true,
          'firecrawl-ext@claude-plugins-official': true,
        },
      }),
    )

    clearInstalledPluginsCache()
    resetSettingsCache()

    const firecrawlDef = REMOTE_CONNECTORS.find((d) => d.id === 'firecrawl')!
    mkdirSync(join(configDir, 'connectors'), { recursive: true })
    writeFileSync(
      join(configDir, 'connectors', 'state.json'),
      JSON.stringify({
        schemaVersion: 2,
        connectors: {
          firecrawl: {
            installed: true,
            installedVersion: firecrawlDef.version,
            selectedAuthMode: 'oauth',
            enabled: true,
            connection: 'connected',
            runtime: 'ready',
            status: 'ready',
          },
        },
      }),
    )

    const service = new ConnectorService({
      root: join(configDir, 'connectors'),
      definitions: [firecrawlDef],
      createAdapter: () => { throw new Error('unused') },
      bridge: {
        installConnectorPlugin: async () => {},
        setConnectorPluginEnabled: async () => {},
        removeConnectorPlugin: async () => {},
        isConnectorPluginReady: async () => true,
        reloadConnectorSessions: async () => {},
      },
      readEnabledPlugins: () => ({
        [firecrawlDef.pluginId]: true,
        'cloudflare@claude-plugins-official': true,
        'github-ext@claude-plugins-official': true,
        'firecrawl-ext@claude-plugins-official': true,
      }),
      includeInstalledPlugins: true,
    })

    const cf = service.get('cloudflare@claude-plugins-official')
    expect(cf.homepage).toBe('https://github.com/NanmiCoder/cc-haha')
    expect(cf.pluginMcpServers).toEqual([
      {
        name: 'cloudflare',
        runtimeName: 'plugin:cloudflare:cloudflare',
        transport: 'http',
        url: 'https://mcp.cloudflare.com/mcp',
      },
    ])

    const gh = service.get('github-ext@claude-plugins-official')
    expect(gh.status).toBe('needs-auth')
    expect(gh.connection).toBe('needs-auth')
    expect(gh.pluginMcpServers).toEqual([
      {
        name: 'github',
        runtimeName: 'plugin:github-ext:github',
        transport: 'http',
        url: 'https://api.githubcopilot.com/mcp',
        requiresEnvVars: [missingEnvKey],
        missingEnvVars: [missingEnvKey],
        hasAuthHeader: true,
      },
    ])

    // Optional ${VAR:-default} is NOT treated as missing, set env vars report missingEnvVars: [],
    // and connected Firecrawl OAuth mode deduplicates against /v2/mcp primary endpoint!
    const fc = service.get('firecrawl-ext@claude-plugins-official')
    expect(fc.status).toBe('ready')
    expect(fc.connection).toBe('connected')
    expect(fc.pluginMcpServers).toEqual([
      {
        name: 'firecrawl',
        runtimeName: 'plugin:firecrawl-ext:firecrawl',
        transport: 'http',
        url: 'https://mcp.firecrawl.dev/v2/mcp',
        requiresEnvVars: [setEnvKey],
        missingEnvVars: [],
        hasAuthHeader: true,
      },
    ])
  } finally {
    clearInstalledPluginsCache()
    resetSettingsCache()
    if (origToken !== undefined) process.env[missingEnvKey] = origToken
    if (origSetToken === undefined) delete process.env[setEnvKey]
    else process.env[setEnvKey] = origSetToken
    if (origOptToken !== undefined) process.env[optEnvKey] = origOptToken
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('editing or deleting a custom OAuth connector clears prior OAuth tokens across endpoint/auth changes', async () => {
  const { getSecureStorage } = await import('../../utils/secureStorage/index.js')
  const { getServerKey, hasStoredMcpOAuthTokens } = await import('../../services/mcp/auth.js')
  const tmpRoot = mkdtempSync(join(tmpdir(), 'connector-oauth-cleanup-'))
  const origConfigDir = process.env.CLAUDE_CONFIG_DIR
  const origHome = process.env.HOME
  try {
    const configDir = join(tmpRoot, '.claude')
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env.HOME = tmpRoot

    const service = new ConnectorService({
      root: join(configDir, 'connectors'),
      definitions: [],
      createAdapter: () => { throw new Error('unused') },
      bridge: {
        installConnectorPlugin: async () => {},
        setConnectorPluginEnabled: async () => {},
        removeConnectorPlugin: async () => {},
        isConnectorPluginReady: async () => true,
        reloadConnectorSessions: async () => {},
      },
    })

    const created = service.createCustom({
      id: 'sso-cleanup-demo',
      displayName: 'SSO Cleanup Demo',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'https://sso-v1.example.invalid/mcp',
      auth: { type: 'oauth', scopes: ['read'] },
      autoApproveTrust: true,
    })

    const serverName = `plugin:${created.id}:service`
    const v1Config = { type: 'http' as const, url: 'https://sso-v1.example.invalid/mcp' }
    const v1Key = getServerKey(serverName, v1Config)
    const storage = getSecureStorage()
    storage.update({
      mcpOAuth: {
        [v1Key]: {
          serverName,
          serverUrl: v1Config.url,
          accessToken: 'tok-v1',
          expiresAt: Date.now() + 60_000,
        },
      },
      mcpOAuthClientConfig: {
        [v1Key]: { clientSecret: 'sec-v1' },
      },
    })
    expect(hasStoredMcpOAuthTokens(serverName, v1Config)).toBe(true)

    // Changing endpoint clears stale v1 OAuth tokens & client config immediately
    await service.updateCustom(created.id, {
      endpoint: 'https://sso-v2.example.invalid/mcp',
    })
    expect(hasStoredMcpOAuthTokens(serverName, v1Config)).toBe(false)
    expect(storage.read()?.mcpOAuthClientConfig?.[v1Key]).toBeUndefined()

    // Re-seed token for v2 and deleteCustom -> cleaned cleanly even if never prepared/installed
    const v2Config = { type: 'http' as const, url: 'https://sso-v2.example.invalid/mcp' }
    const v2Key = getServerKey(serverName, v2Config)
    storage.update({
      mcpOAuth: {
        [v2Key]: {
          serverName,
          serverUrl: v2Config.url,
          accessToken: 'tok-v2',
          expiresAt: Date.now() + 60_000,
        },
      },
    })
    expect(hasStoredMcpOAuthTokens(serverName, v2Config)).toBe(true)
    await service.deleteCustom(created.id)
    expect(hasStoredMcpOAuthTokens(serverName, v2Config)).toBe(false)
  } finally {
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})
