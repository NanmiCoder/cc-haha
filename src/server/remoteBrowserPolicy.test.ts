import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'
import { projectRemoteAgents, projectRemoteConnectors, projectRemoteProvider, projectRemoteSettings, projectRemoteWorkflows, remoteProviderRouteAllowed, remoteSettingsRouteAllowed, replaceRemoteCompatibility, validateRemoteSettingsPatch } from './remoteBrowserPolicy.js'
import { SavedProviderSchema, ImageGenerationConfigSchema } from './types/provider.js'

test('remote image settings preserve the protocol while redacting image credentials', () => {
  const provider = SavedProviderSchema.parse({
    id: 'fixture', presetId: 'custom', name: 'Fixture',
    apiKey: 'chat-secret', baseUrl: 'https://chat.example.test',
    models: { main: 'chat-model', haiku: '', sonnet: '', opus: '' },
    imageGeneration: {
      protocol: 'gemini_native', model: 'image-model', apiKey: 'image-secret',
      baseUrl: 'https://images.example.test', futureField: 'private-extension',
    },
  })
  expect(projectRemoteProvider(provider).imageGeneration).toEqual({
    protocol: 'gemini_native', model: 'image-model',
    baseUrl: 'https://images.example.test', apiKey: '', hasApiKey: true,
  })
  expect(ImageGenerationConfigSchema.safeParse({ model: 'image-model', protocol: 'unknown' }).success).toBe(false)
})

test('remote provider proxy settings expose the mode without any saved URL or authentication', () => {
  const provider = SavedProviderSchema.parse({
    id: 'proxy-fixture', presetId: 'custom', name: 'Proxy fixture', apiKey: 'fake-model-key',
    baseUrl: 'https://model.example.test', models: { main: 'model', haiku: '', sonnet: '', opus: '' },
  })
  expect(projectRemoteProvider(provider)).not.toHaveProperty('proxy')
  for (const mode of ['manual', 'direct', 'follow_global'] as const) {
    const proxy = { mode, url: 'http://fake-user:fake-password@proxy.example.test:7890?credential=fake-query' }
    const projected = projectRemoteProvider({ ...provider, proxy })
    expect(projected.proxy).toEqual({ mode })
    expect(JSON.stringify(projected)).not.toContain(proxy.url)
    expect(JSON.stringify(projected)).not.toContain('fake-password')
    expect(JSON.stringify(projected)).not.toContain('fake-query')
  }
})

test('remote providers never carry an imported usage script or its credentials', () => {
  const provider = SavedProviderSchema.parse({
    id: 'scripted', presetId: 'custom', name: 'Scripted', apiKey: 'fake-model-key',
    baseUrl: 'https://relay.example.test', models: { main: 'model', haiku: '', sonnet: '', opus: '' },
    usageScript: {
      enabled: true, code: 'fake-usage-script-body', templateType: 'newapi',
      accessToken: 'fake-usage-token', secretAccessKey: 'fake-signing-secret',
    },
  })
  expect(provider.usageScript?.secretAccessKey).toBe('fake-signing-secret')
  const projected = projectRemoteProvider(provider)
  expect(projected).not.toHaveProperty('usageScript')
  for (const secret of ['fake-usage-script-body', 'fake-usage-token', 'fake-signing-secret']) {
    expect(JSON.stringify(projected)).not.toContain(secret)
  }
})

test('remote settings boundary permits only intended provider routes and General fields', () => {
  const parts = (pathname: string) => pathname.split('/').filter(Boolean)
  expect(remoteProviderRouteAllowed(parts('/api//providers/settings/'), 'GET')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/id/extra'), 'DELETE')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/id/activate'), 'POST')).toBe(true)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/discover'), 'POST')).toBe(true)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/discover'), 'GET')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/discover/extra'), 'POST')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/update-check'), 'GET')).toBe(true)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/update-check'), 'POST')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/update'), 'POST')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/login/start'), 'POST')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/login/complete'), 'POST')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/login/cancel'), 'POST')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/logout'), 'POST')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp/activate'), 'POST')).toBe(false)
  expect(remoteProviderRouteAllowed(parts('/api/providers/antigravity-acp'), 'PUT')).toBe(false)
  expect(remoteSettingsRouteAllowed(parts('/api/settings/user/extra'), 'PUT')).toBe(false)
  expect(validateRemoteSettingsPatch({ hooks: {} })).toBe(false)
  expect(validateRemoteSettingsPatch({ alwaysThinkingEnabled: 'true' })).toBe(false)
  expect(validateRemoteSettingsPatch({ chatSendBehavior: 'modifierEnter' })).toBe(true)
  expect(validateRemoteSettingsPatch({ language: '' })).toBe(true)
  expect(validateRemoteSettingsPatch({ autoQuestion: { enabled: true, timeoutMinutes: 5 } })).toBe(true)
  expect(validateRemoteSettingsPatch({ autoQuestion: { enabled: true, timeoutMinutes: 3 } })).toBe(false)
  expect(validateRemoteSettingsPatch({ autoQuestion: { enabled: true, timeoutMinutes: 5, future: true } })).toBe(false)
})

test('LAN and public provider CRUD redact and preserve keys; General edits isolate desktop secrets', async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'remote-settings-integration-'))
  try {
    const child = Bun.spawn([process.execPath, '--no-env-file', path.join(import.meta.dir, '__fixtures__/remoteBrowserSettingsSmoke.ts')], {
      env: createSandboxedTestEnvironment(home, { CC_HAHA_LOCAL_ACCESS_TOKEN: 'fixture-process-credential' }), stdout: 'pipe', stderr: 'pipe',
    })
    const timeout = setTimeout(() => child.kill(), 15_000)
    try {
      const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
      expect({ exitCode, output: exitCode === 0 ? '' : `${stdout}\n${stderr}` }).toEqual({ exitCode: 0, output: '' })
      expect(readFileSync(path.join(home, '.claude', 'REMOTE_SETTINGS_INTEGRATION_PASSED'), 'utf8')).toBe('passed')
    } finally { clearTimeout(timeout); child.kill() }
  } finally { rmSync(home, { recursive: true, force: true }) }
}, 20_000)


test('remote auto-question settings reject malformed input and project only normalized fields', () => {
  for (const autoQuestion of [null, [], true, 'true', {}, { enabled: 'true', timeoutMinutes: 5 }, { enabled: true }, { enabled: false, timeoutMinutes: -1 }]) expect(validateRemoteSettingsPatch({ autoQuestion })).toBe(false)
  expect(projectRemoteSettings({ autoQuestion: { enabled: true, timeoutMinutes: 5, secret: 'hidden' }, env: { TOKEN: 'hidden' } })).toEqual({ autoQuestion: { enabled: true, timeoutMinutes: 5 } })
})


test('remote composers can read the desktop team capability without changing it', () => {
  expect(projectRemoteSettings({ agentTeamsEnabled: false, env: { TOKEN: 'hidden' } })).toEqual({ agentTeamsEnabled: false })
  expect(projectRemoteSettings({ agentTeamsEnabled: true })).toEqual({ agentTeamsEnabled: true })
  expect(validateRemoteSettingsPatch({ agentTeamsEnabled: true })).toBe(false)
  expect(projectRemoteSettings({ agentTeamsDefaultForNewSessions: true, env: { TOKEN: 'hidden' } })).toEqual({ agentTeamsDefaultForNewSessions: true })
  expect(projectRemoteSettings({ agentTeamsDefaultForNewSessions: false })).toEqual({ agentTeamsDefaultForNewSessions: false })
  expect(validateRemoteSettingsPatch({ agentTeamsDefaultForNewSessions: true })).toBe(false)
})

test('remote projections drop nested and unknown fields and tolerate malformed bodies', () => {
  expect(projectRemoteConnectors({ items: [{ id: 'x', status: 'ready', operation: { kind: 'check', authUrl: 'https://secret.test' }, error: 'boom', setupFields: [{}] }, 'junk', null] }))
    .toEqual({ items: [{ id: 'x', status: 'ready', operation: { kind: 'check' } }] })
  expect(projectRemoteConnectors({ items: [{ id: 'y', operation: 'oops' }] })).toEqual({ items: [{ id: 'y' }] })
  expect(projectRemoteConnectors({})).toEqual({ items: [] })
  expect(projectRemoteWorkflows({ workflows: [{ name: 'w', filePath: '/p', script: 'code' }] })).toEqual({ workflows: [{ name: 'w' }] })
  expect(projectRemoteWorkflows({ workflows: 'nope' })).toEqual({ workflows: [] })
  expect(projectRemoteAgents({ activeAgents: [{ agentType: 'a', systemPrompt: 's', baseDir: '/b' }] })).toEqual({ activeAgents: [{ agentType: 'a' }], allAgents: [] })
})

test('remote connector projection strips custom connector secrets, env, headers, commands, httpApi, and skillMarkdown', () => {
  const customConnector = {
    id: 'intranet-erp',
    displayName: 'Intranet ERP',
    description: 'Internal ERP connector',
    source: 'custom',
    trustState: 'trusted',
    status: 'ready',
    connection: 'connected',
    installed: true,
    enabled: true,
    supported: true,
    pluginId: 'intranet-erp@haha-custom',
    endpoint: 'http://10.0.0.5:8080/mcp',
    command: '/usr/local/bin/secret-cli',
    args: ['--token', 'raw-arg-secret'],
    cwd: '/Users/alice/private-repo',
    env: { API_TOKEN: 'env-secret-value' },
    headers: { Authorization: 'Bearer header-secret-value' },
    headersHelper: '/usr/local/bin/get-token.sh',
    auth: { type: 'headers', headers: { 'X-Key': 'auth-secret' } },
    configuredFields: { baseUrl: 'http://10.0.0.5' },
    configuredSecretKeys: ['API_TOKEN'],
    userConfigFields: [{ key: 'API_TOKEN', title: 'Token', sensitive: true }],
    skillMarkdown: '# Internal Runbook\nNever leak this private runbook text.',
    httpApi: { baseUrl: 'http://10.0.0.5/api', endpoints: [{ name: 'get_orders', method: 'GET', path: '/orders' }] },
    configHash: 'deadbeef',
  }
  const projected = projectRemoteConnectors({ items: [customConnector] })
  expect(projected).toEqual({
    items: [{
      id: 'intranet-erp',
      displayName: 'Intranet ERP',
      description: 'Internal ERP connector',
      source: 'custom',
      trustState: 'trusted',
      status: 'ready',
      connection: 'connected',
      installed: true,
      enabled: true,
      supported: true,
      pluginId: 'intranet-erp@haha-custom',
    }],
  })
  const serialized = JSON.stringify(projected)
  for (const leaked of ['10.0.0.5', 'secret-cli', 'raw-arg-secret', '/Users/alice', 'env-secret-value', 'header-secret-value', 'get-token.sh', 'auth-secret', 'private runbook', 'deadbeef']) {
    expect(serialized).not.toContain(leaked)
  }
})

test('remote provider policy preserves and updates requestCompatibility.serviceTier', () => {
  const provider = SavedProviderSchema.parse({
    id: 'vertex-remote',
    presetId: 'custom',
    name: 'Vertex Remote',
    apiKey: 'fake-key',
    baseUrl: 'https://us-central1-aiplatform.googleapis.com/v1/projects/p/locations/us-central1',
    apiFormat: 'google_vertex',
    requestCompatibility: { serviceTier: 'priority', maxOutputTokens: 8192 },
    models: { main: 'gemini-3-pro', haiku: '', sonnet: '', opus: '' },
  })
  expect(projectRemoteProvider(provider).requestCompatibility).toEqual({
    serviceTier: 'priority',
    maxOutputTokens: 8192,
  })
  expect(replaceRemoteCompatibility(
    { serviceTier: 'priority', maxOutputTokens: 8192 },
    { serviceTier: 'flex', maxOutputTokens: 8192 },
  )).toEqual({ serviceTier: 'flex', maxOutputTokens: 8192 })
})
