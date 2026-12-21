import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildCustomConnectorPlugin,
  createCustomConnectorAdapter,
  createCustomConnectorBridge,
  getCustomUserConfigSchema,
  resolveDefaultBridgeRuntimeCommand,
  saveCustomConnectorConfiguration,
  type CustomConnectorDependencies,
} from './customAdapter.js'
import { fetchConnectorToolsDetailed } from './remoteConnector.js'
import type { CustomConnectorRecord } from './types.js'
import type { PluginOptionValues } from '../../utils/plugins/pluginOptionsStorage.js'

const baseRecord = (
  overrides: Partial<CustomConnectorRecord> = {},
): CustomConnectorRecord => ({
  id: 'corp-jira',
  pluginId: 'corp-jira@haha-custom',
  displayName: 'Corp Jira',
  description: 'Intranet Jira MCP',
  kind: 'mcp-remote',
  mcpTransport: 'http',
  endpoint: 'http://jira.intranet.local:8080/mcp',
  version: '1.0.0',
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  ...overrides,
})

function mockDeps() {
  const options: Record<string, PluginOptionValues> = {}
  const calls: Array<{ kind: string; name: string; config?: unknown }> = []
  const deps: CustomConnectorDependencies = {
    async probe(name, config, signal, disabledTools) {
      signal.throwIfAborted()
      calls.push({ kind: 'probe', name, config })
      const disabled = new Set(disabledTools ?? [])
      return {
        status: 'connected',
        toolCount: 2,
        tools: [
          { name: 'list_issues', description: 'List issues', readOnly: true, destructive: false, openWorld: false, enabled: !disabled.has('list_issues') },
          { name: 'delete_issue', description: 'Delete issue', readOnly: false, destructive: true, openWorld: true, enabled: !disabled.has('delete_issue') },
        ],
      }
    },
    async oauth(name, config, onUrl, signal) {
      signal.throwIfAborted()
      calls.push({ kind: 'oauth', name, config })
      onUrl('https://sso.intranet.local/authorize?state=abc')
    },
    async disconnect(name, config) {
      calls.push({ kind: 'disconnect', name, config })
    },
    loadOptions: id => options[id] ?? {},
    saveOptions(id, values) {
      options[id] = { ...(options[id] ?? {}), ...values }
    },
    deleteOptions(id) {
      delete options[id]
    },
    clearOAuth(name, config) {
      calls.push({ kind: 'clearOAuth', name, config })
    },
  }
  return { deps, options, calls }
}

describe('customAdapter & multi-transport custom connectors', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'custom-adapter-test-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  test('supports intranet http:// remote connector with multi-field userConfig, custom headers, and disabledTools projection', async () => {
    const record = baseRecord({
      headers: { 'X-Tenant': '${user_config.tenantId}' },
      auth: { type: 'api-key', in: 'header', name: 'Authorization', prefix: 'Bearer ', fieldKey: 'apiToken' },
      userConfig: [
        { key: 'tenantId', type: 'string', title: 'Tenant ID', required: true },
        { key: 'apiToken', type: 'string', title: 'API Token', required: true, sensitive: true },
        { key: 'env', type: 'string', title: 'Env', options: ['prod', 'staging'] },
      ],
      disabledTools: ['delete_issue'],
    })

    const built = buildCustomConnectorPlugin(record)
    expect(built.serverName).toBe('plugin:corp-jira:service')
    expect(built.mcpConfig.mcpServers.service).toMatchObject({
      type: 'http',
      url: 'http://jira.intranet.local:8080/mcp',
      headers: {
        'X-Tenant': '${user_config.tenantId}',
        Authorization: 'Bearer ${user_config.apiToken}',
      },
    })

    const f = mockDeps()
    const bridge = createCustomConnectorBridge(record, f.deps)
    expect(bridge.isConfigured()).toBe(false)

    saveCustomConnectorConfiguration(
      record,
      { tenantId: 'acme', apiToken: 'tok-secret-1', env: 'prod' },
      f.deps,
    )
    expect(bridge.isConfigured()).toBe(true)

    // Blank sensitive field must retain existing secret
    saveCustomConnectorConfiguration(
      record,
      { tenantId: 'acme-2', apiToken: '   ' },
      f.deps,
    )
    expect(f.options[record.pluginId]).toEqual({
      tenantId: 'acme-2',
      apiToken: 'tok-secret-1',
      env: 'prod',
    })

    const checked = await bridge.check(new AbortController().signal)
    expect(checked.authenticated).toBe(true)
    expect(checked.toolCount).toBe(2)
    expect(checked.tools).toEqual([
      { name: 'list_issues', description: 'List issues', readOnly: true, destructive: false, openWorld: false, enabled: true },
      { name: 'delete_issue', description: 'Delete issue', readOnly: false, destructive: true, openWorld: true, enabled: false },
    ])
    expect(f.calls.at(-1)?.config).toMatchObject({
      headers: {
        'X-Tenant': 'acme-2',
        Authorization: 'Bearer tok-secret-1',
      },
    })
  })

  test('supports mcp-stdio, http-api (delegated bridge script), and intranet OAuth', async () => {
    const stdioRecord = baseRecord({
      id: 'local-git',
      pluginId: 'local-git@haha-custom',
      kind: 'mcp-stdio',
      mcpTransport: 'stdio',
      command: 'npx',
      args: ['-y', '@corp/git-mcp'],
      cwd: '/srv/repos',
      env: { API_TOKEN: '${user_config.token}' },
      userConfig: [{ key: 'token', type: 'string', title: 'Token', required: true, sensitive: true }],
    })
    const stdioBuilt = buildCustomConnectorPlugin(stdioRecord)
    expect(stdioBuilt.mcpConfig.mcpServers.service).toEqual({
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@corp/git-mcp'],
      cwd: '/srv/repos',
      env: { API_TOKEN: '${user_config.token}' },
    })

    const httpApiRecord = baseRecord({
      id: 'corp-orders',
      pluginId: 'corp-orders@haha-custom',
      kind: 'http-api',
      mcpTransport: 'stdio',
      httpApi: {
        baseUrl: 'http://orders.internal',
        endpoints: [
          { name: 'get_order', description: 'Fetch order', method: 'GET', path: '/orders/{id}' },
        ],
      },
      auth: { type: 'api-key', in: 'header', name: 'X-Api-Key', fieldKey: 'apiKey' },
      bridgeScriptPath: '/srv/custom/bridge.mjs',
    })
    const httpApiBuilt = buildCustomConnectorPlugin(httpApiRecord)
    expect(httpApiBuilt.mcpConfig.mcpServers.service).toMatchObject({
      type: 'stdio',
      args: ['/srv/custom/bridge.mjs'],
      env: { HAHA_HTTP_API_CFG_apiKey: '${user_config.apiKey}' },
    })

    const oauthRecord = baseRecord({
      id: 'intranet-oauth',
      pluginId: 'intranet-oauth@haha-custom',
      mcpTransport: 'sse',
      auth: {
        type: 'oauth',
        clientId: 'intranet-client',
        authServerMetadataUrl: 'https://sso.example/.well-known/oauth-authorization-server',
        scopes: ['read'],
      },
    })
    const oauthBuilt = buildCustomConnectorPlugin(oauthRecord)
    expect(oauthBuilt.mcpConfig.mcpServers.service).toMatchObject({
      type: 'sse',
      oauth: {
        clientId: 'intranet-client',
        authServerMetadataUrl: 'https://sso.example/.well-known/oauth-authorization-server',
      },
    })

    const f = mockDeps()
    const oauthBridge = createCustomConnectorBridge(oauthRecord, f.deps)
    const urls: string[] = []
    await oauthBridge.authenticate(new AbortController().signal, (_phase, url) => {
      if (url) urls.push(url)
    })
    expect(urls).toEqual(['https://sso.intranet.local/authorize?state=abc'])

    // Plaintext http:// OAuth authorization URLs are rejected immediately (matches frontend safeConnectorUrl)
    const insecureOAuthBridge = createCustomConnectorBridge(oauthRecord, {
      ...f.deps,
      async oauth(_name, _config, onUrl) {
        onUrl('http://sso.intranet.local/authorize?state=plain')
      },
    })
    await expect(
      insecureOAuthBridge.authenticate(new AbortController().signal, () => {}),
    ).rejects.toThrow()
  })

  test('adapter lifecycle prepares, configures, checks, deactivates, and removes safely', async () => {
    const f = mockDeps()
    const record = baseRecord({
      userConfig: [{ key: 'apiKey', type: 'string', title: 'API Key', required: true, sensitive: true }],
      auth: { type: 'api-key', in: 'query', name: 'token' },
    })
    const adapter = createCustomConnectorAdapter(record, root, {
      createBridge: (rec, _deps, opts) => createCustomConnectorBridge(rec, f.deps, opts),
      saveConfiguration: (rec, cfg) => saveCustomConnectorConfiguration(rec, cfg, f.deps),
    })

    const installed = await adapter.prepare(new AbortController().signal, () => {})
    expect(installed.directory).toBe(join(root, 'custom', 'corp-jira', '1.0.0'))
    expect((await adapter.check(installed, new AbortController().signal)).authenticated).toBe(false)

    await adapter.configure!({ apiKey: 'secret&val=1' })
    expect(f.options[record.pluginId]?.apiKey).toBe('secret%26val%3D1')
    expect((await adapter.check(installed, new AbortController().signal)).authenticated).toBe(true)

    await adapter.remove(installed)
    expect(f.options[record.pluginId]).toBeUndefined()
  })

  test('fetchConnectorToolsDetailed extracts readOnlyHint, destructiveHint, openWorldHint, and disabledTools', async () => {
    const fakeClient = {
      type: 'connected' as const,
      name: 'plugin:corp-jira:service',
      capabilities: { tools: {} },
      config: { type: 'http' as const, url: 'http://jira.internal/mcp', scope: 'dynamic' as const },
      cleanup: async () => {},
      client: {
        request: async () => ({
          tools: [
            {
              name: 'search_tickets',
              description: 'Search tickets',
              inputSchema: { type: 'object', properties: {} },
              annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
            },
            {
              name: 'purge_tickets',
              description: 'Purge tickets',
              inputSchema: { type: 'object', properties: {} },
              annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
            },
          ],
        }),
      },
    }

    const detailed = await fetchConnectorToolsDetailed(fakeClient as never, ['purge_tickets'])
    expect(detailed).toEqual([
      {
        name: 'search_tickets',
        description: 'Search tickets',
        enabled: true,
        readOnly: true,
        destructive: false,
        openWorld: false,
      },
      {
        name: 'purge_tickets',
        description: 'Purge tickets',
        enabled: false,
        readOnly: false,
        destructive: true,
        openWorld: true,
      },
    ])
  })

  test('http-api headers and auth.headers user_config references populate schema and HAHA_HTTP_API_CFG_* env', () => {
    const record = baseRecord({
      id: 'erp-headers-api',
      pluginId: 'erp-headers-api@haha-custom',
      kind: 'http-api',
      mcpTransport: 'stdio',
      httpApi: {
        baseUrl: 'http://erp.internal/api',
        endpoints: [
          { name: 'list_items', description: 'List items', method: 'GET', path: '/items' },
        ],
      },
      headers: {
        'X-Region': '${user_config.region}',
      },
      auth: {
        type: 'headers',
        headers: {
          Authorization: 'Bearer ${user_config.apiToken}',
          'X-Tenant': '${user_config.tenantId}',
        },
      },
      userConfig: [
        { key: 'tenantId', type: 'string', title: 'Custom Tenant Label', required: false },
      ],
    })

    const schema = getCustomUserConfigSchema(record)
    expect(schema.tenantId).toMatchObject({ title: 'Custom Tenant Label', required: false })
    expect(schema.apiToken).toMatchObject({ type: 'string', required: true, sensitive: true })
    expect(schema.region).toMatchObject({ type: 'string', required: true })
    expect(schema.region?.sensitive).toBeUndefined()

    const built = buildCustomConnectorPlugin(record)
    expect(built.mcpConfig.mcpServers.service).toMatchObject({
      type: 'stdio',
      env: {
        HAHA_HTTP_API_CFG_tenantId: '${user_config.tenantId}',
        HAHA_HTTP_API_CFG_region: '${user_config.region}',
        HAHA_HTTP_API_CFG_apiToken: '${user_config.apiToken}',
      },
    })
  })

  test('resolveDefaultBridgeRuntimeCommand probes PATH and standard macOS/home locations for packaged sidecars', () => {
    const sidecarExec = '/Applications/CC-Haha.app/Contents/Resources/claude-sidecar-darwin-arm64'

    // Finds executable in PATH first
    expect(
      resolveDefaultBridgeRuntimeCommand({
        execPath: sidecarExec,
        platform: 'darwin',
        pathEnv: '/custom/bin:/usr/bin',
        homeDir: '/Users/tester',
        isExecutable: (p) => p === '/custom/bin/bun',
      }),
    ).toBe('/custom/bin/bun')

    // When GUI app has empty PATH, falls back to standard Homebrew / home bun locations
    expect(
      resolveDefaultBridgeRuntimeCommand({
        execPath: sidecarExec,
        platform: 'darwin',
        pathEnv: '',
        homeDir: '/Users/tester',
        isExecutable: (p) => p === '/Users/tester/.bun/bin/bun',
      }),
    ).toBe('/Users/tester/.bun/bin/bun')

    expect(
      resolveDefaultBridgeRuntimeCommand({
        execPath: sidecarExec,
        platform: 'darwin',
        pathEnv: '',
        homeDir: '/Users/tester',
        isExecutable: (p) => p === '/opt/homebrew/bin/node',
      }),
    ).toBe('/opt/homebrew/bin/node')

    // Falls back to literal 'node' when nothing is executable
    expect(
      resolveDefaultBridgeRuntimeCommand({
        execPath: sidecarExec,
        platform: 'darwin',
        pathEnv: '',
        homeDir: '/Users/tester',
        isExecutable: () => false,
      }),
    ).toBe('node')
  })

  test('fails closed on custom OAuth check with 0 tokens, auto-extracts mcp-remote/stdio user_config refs, and supports optional/defaulted fields', async () => {
    // 1. Custom OAuth check fails closed when no OAuth token is stored
    const oauthRec = baseRecord({
      id: 'oauth-custom',
      pluginId: 'oauth-custom@haha-custom',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'https://oauth.example.invalid/mcp',
      auth: { type: 'oauth', clientId: 'custom-cid', scopes: ['deployments:read', 'deployments:write'] },
    })
    const builtOAuth = buildCustomConnectorPlugin(oauthRec)
    expect(builtOAuth.mcpConfig.mcpServers.service).toMatchObject({
      type: 'http',
      oauth: {
        clientId: 'custom-cid',
        scopes: ['deployments:read', 'deployments:write'],
      },
    })
    let hasToken = false
    let probeCount = 0
    const oauthBridge = createCustomConnectorBridge(oauthRec, {
      probe: async () => {
        probeCount += 1
        return { status: 'connected', toolCount: 1 }
      },
      oauth: async () => {},
      disconnect: async () => {},
      loadOptions: () => ({}),
      saveOptions: () => {},
      deleteOptions: () => {},
      clearOAuth: () => {},
      hasOAuthTokens: () => hasToken,
    })
    expect(await oauthBridge.check(new AbortController().signal)).toEqual({
      authenticated: false,
      verification: 'remote',
      toolCount: 0,
    })
    expect(probeCount).toBe(0)
    hasToken = true
    expect(await oauthBridge.check(new AbortController().signal)).toMatchObject({
      authenticated: true,
      toolCount: 1,
    })
    expect(probeCount).toBe(1)

    // 2. Auto-extracts ${user_config.*} from mcp-remote headers and mcp-stdio env/args
    const remoteHeaderRec = baseRecord({
      id: 'remote-hdr',
      pluginId: 'remote-hdr@haha-custom',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'https://dns.example.invalid/mcp',
      auth: { type: 'headers', headers: { Authorization: 'Bearer ${user_config.API_KEY}' } },
    })
    expect(getCustomUserConfigSchema(remoteHeaderRec).API_KEY).toMatchObject({
      type: 'string',
      required: true,
      sensitive: true,
    })

    const stdioRec = baseRecord({
      id: 'stdio-defaults',
      pluginId: 'stdio-defaults@haha-custom',
      kind: 'mcp-stdio',
      mcpTransport: 'stdio',
      command: 'node',
      args: ['server.js', '--env=${user_config.ENV_LABEL}'],
      env: { TOKEN: '${user_config.TOKEN}' },
      userConfig: [
        { key: 'ENV_LABEL', title: 'Env', type: 'string', required: true, default: 'staging' },
        { key: 'OPT_NOTE', title: 'Optional', type: 'string', required: false },
      ],
    })
    const stdioSchema = getCustomUserConfigSchema(stdioRec)
    expect(stdioSchema.TOKEN).toMatchObject({ required: true, sensitive: true })
    const stdioBridge = createCustomConnectorBridge(stdioRec, {
      probe: async (_n, cfg) => {
        expect(cfg.type).toBe('stdio')
        if (cfg.type === 'stdio') {
          expect(cfg.args).toEqual(['server.js', '--env=staging'])
          expect(cfg.env?.TOKEN).toBe('tok-123')
        }
        return { status: 'connected', toolCount: 1 }
      },
      oauth: async () => {},
      disconnect: async () => {},
      loadOptions: () => ({ TOKEN: 'tok-123' }),
      saveOptions: () => {},
      deleteOptions: () => {},
      clearOAuth: () => {},
    })
    expect(stdioBridge.isConfigured()).toBe(true)
    expect((await stdioBridge.check(new AbortController().signal)).authenticated).toBe(true)

    // 3. http-api does not inject HAHA_HTTP_API_CFG_* for unreferenced optional fields
    const httpApiOptional = baseRecord({
      id: 'api-opt',
      pluginId: 'api-opt@haha-custom',
      kind: 'http-api',
      httpApi: {
        baseUrl: 'https://api.example.invalid',
        endpoints: [{ name: 'list', description: 'List', method: 'GET', path: '/items' }],
      },
      auth: { type: 'api-key', in: 'header', name: 'X-Api-Key', fieldKey: 'apiKey' },
      userConfig: [
        { key: 'apiKey', title: 'API Key', type: 'string', sensitive: true, required: true },
        { key: 'unusedOpt', title: 'Unused Optional', type: 'string', required: false },
      ],
    })
    const builtApi = buildCustomConnectorPlugin(httpApiOptional)
    const apiEnv = builtApi.mcpConfig.mcpServers.service.type === 'stdio' ? builtApi.mcpConfig.mcpServers.service.env : {}
    expect(apiEnv?.HAHA_HTTP_API_CFG_apiKey).toBe('${user_config.apiKey}')
    expect(apiEnv?.HAHA_HTTP_API_CFG_unusedOpt).toBeUndefined()

    // 4. Extracts ${user_config.*} from mcp-stdio cwd/command and mcp-remote headersHelper
    const stdioCwdRec = baseRecord({
      id: 'stdio-cwd-ref',
      pluginId: 'stdio-cwd-ref@haha-custom',
      kind: 'mcp-stdio',
      mcpTransport: 'stdio',
      command: '${user_config.BIN_PATH}',
      cwd: '${user_config.REPO_DIR}/app',
    })
    const cwdSchema = getCustomUserConfigSchema(stdioCwdRec)
    expect(cwdSchema.BIN_PATH).toMatchObject({ type: 'string', required: true })
    expect(cwdSchema.REPO_DIR).toMatchObject({ type: 'string', required: true })

    const helperRec = baseRecord({
      id: 'remote-helper-ref',
      pluginId: 'remote-helper-ref@haha-custom',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'https://mcp.example.invalid/mcp',
      headersHelper: '/usr/local/bin/auth-helper --token=${user_config.HELPER_TOKEN}',
    })
    expect(getCustomUserConfigSchema(helperRec).HELPER_TOKEN).toMatchObject({
      type: 'string',
      required: true,
      sensitive: true,
    })

    // 5. removeCredentials clears all OAuth variants by server name even when unconfigured or non-OAuth
    const clearedByName: string[] = []
    const editedToApiKey = baseRecord({
      id: 'was-oauth',
      pluginId: 'was-oauth@haha-custom',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'https://new.example.invalid/mcp',
      auth: { type: 'api-key', in: 'header', name: 'Authorization', prefix: 'Bearer ', fieldKey: 'apiKey' },
      userConfig: [{ key: 'apiKey', title: 'API Key', type: 'string', required: true, sensitive: true }],
    })
    const bridgeForCleanup = createCustomConnectorBridge(editedToApiKey, {
      ...mockDeps().deps,
      clearAllOAuthByName: name => { clearedByName.push(name) },
    })
    expect(bridgeForCleanup.isConfigured()).toBe(false)
    await bridgeForCleanup.removeCredentials()
    expect(clearedByName).toEqual(['plugin:was-oauth:service'])
  })
})
