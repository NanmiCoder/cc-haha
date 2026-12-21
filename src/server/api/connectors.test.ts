import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConnectorDto } from '../../services/connectors/types.js'
import { ConnectorService, ConnectorServiceError } from '../services/connectorService.js'
import { createConnectorsApi } from './connectors.js'

const connector = { id: 'feishu', installed: false } as ConnectorDto
let mutations = 0
const handler = createConnectorsApi(async () => ({
  list: () => [connector],
  get: (id) => {
    if (id !== 'feishu') throw ConnectorServiceError.notFound('Unknown connector')
    return connector
  },
  action: () => {
    mutations++
    return connector
  },
}))

async function request(path: string, method = 'GET', body?: unknown) {
  const url = new URL(`http://localhost/api/connectors${path}`)
  return handler(
    new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    url,
    url.pathname.split('/').filter(Boolean),
  )
}

test('GET exposes catalog without running actions', async () => {
  const before = mutations
  expect(await (await request('')).json()).toEqual({ items: [connector] })
  expect(await (await request('/feishu')).json()).toEqual({ connector })
  expect((await request('/unknown')).status).toBe(404)
  expect(mutations).toBe(before)
})

test('strict action routes validate method and body before dispatch', async () => {
  const before = mutations
  expect((await request('/feishu/prepare', 'GET')).status).toBe(405)
  expect((await request('/feishu/prepare/extra', 'POST', {})).status).toBe(404)
  expect((await request('/feishu/other', 'POST', {})).status).toBe(404)
  for (const body of [[], null, { token: 'do-not-store' }, { acknowledgeSharedCredentials: 'true' }, { sessionId: '' }]) {
    expect((await request('/feishu/authenticate', 'POST', body)).status).toBe(400)
  }
  expect(mutations).toBe(before)
  expect((await request('/feishu/prepare', 'POST', {})).status).toBe(202)
  expect(mutations).toBe(before + 1)
})

test('configuration supports multi-field string/number/boolean values and rejects invalid shapes without reflecting secret input', async () => {
  const before = mutations
  const invalid = [
    [],
    null,
    { apiKey: { nested: 'private-key' } },
    { apiKey: ['private-key'] },
    { apiKey: 'private-key\nvalue' },
    { apiKey: 'x'.repeat(8193) },
    { 'bad-key': 'private-key' },
    Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`field${i}`, 'private-key'])),
  ]
  for (const configuration of invalid) {
    const response = await request('/feishu/authenticate', 'POST', { configuration })
    expect(response.status).toBe(400)
    expect(await response.text()).not.toContain('private-key')
  }
  for (const action of ['check', 'cancel', 'deactivate', 'remove']) {
    expect((await request(`/feishu/${action}`, 'POST', { configuration: { apiKey: 'private-key' } })).status).toBe(400)
  }
  expect(mutations).toBe(before)
  const response = await request('/feishu/authenticate', 'POST', {
    configuration: { apiKey: 'private-key', timeoutSec: 30, verifyTls: true },
  })
  expect(response.status).toBe(202)
  expect(await response.text()).not.toContain('private-key')
})

test('custom connector CRUD, trust approval, per-tool toggle, and import preview/commit routes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'connectors-api-custom-'))
  const savedSecrets = new Map<string, Record<string, string | number | boolean>>()
  try {
    const service = new ConnectorService({
      root,
      definitions: [],
      createAdapter: () => {
        throw new Error('unused')
      },
      bridge: {
        installConnectorPlugin: async () => {},
        setConnectorPluginEnabled: async () => {},
        removeConnectorPlugin: async () => {},
        isConnectorPluginReady: async () => true,
        reloadConnectorSessions: async () => {},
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
    const apiHandler = createConnectorsApi(async () => service)
    const call = (path: string, method = 'GET', body?: unknown) => {
      const url = new URL(`http://localhost/api/connectors${path}`)
      return apiHandler(
        new Request(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
        url,
        url.pathname.split('/').filter(Boolean),
      )
    }

    // 1. POST /api/connectors creates custom connector
    const createRes = await call('', 'POST', {
      id: 'corp-wiki',
      displayName: 'Corp Wiki',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://wiki.internal/mcp',
    })
    expect(createRes.status).toBe(201)
    const created = ((await createRes.json()) as { connector: ConnectorDto }).connector
    expect(created.id).toBe('corp-wiki')
    expect(created.trustState).toBe('approval-required')

    // 2. Prepare blocked with 403 until trusted
    expect((await call('/corp-wiki/prepare', 'POST', {})).status).toBe(403)

    // 3. POST /api/connectors/:id/trust approves connector
    const trustRes = await call('/corp-wiki/trust', 'POST', { configHash: created.configHash })
    expect(trustRes.status).toBe(200)
    expect(((await trustRes.json()) as { connector: ConnectorDto }).connector.trustState).toBe('trusted')

    // 4. PUT /api/connectors/:id updates custom connector
    const updateRes = await call('/corp-wiki', 'PUT', {
      description: 'Updated wiki connector',
    })
    expect(updateRes.status).toBe(200)
    expect(((await updateRes.json()) as { connector: ConnectorDto }).connector.description).toBe('Updated wiki connector')

    // 5. PUT /api/connectors/:id/tools updates disabledTools
    const toolsRes = await call('/corp-wiki/tools', 'PUT', { disabledTools: ['delete_page'] })
    expect(toolsRes.status).toBe(200)
    expect(((await toolsRes.json()) as { connector: ConnectorDto }).connector.disabledTools).toEqual(['delete_page'])

    // 6. POST /api/connectors/import/preview + POST /api/connectors/import
    const mcpJsonContent = JSON.stringify({
      mcpServers: {
        'Corp GitLab': {
          type: 'streamable-http',
          url: 'http://gitlab.internal/mcp',
          headers: {
            Authorization: 'Bearer ${GITLAB_TOKEN}',
          },
        },
      },
    })
    expect((await call('/import/preview', 'POST', { content: mcpJsonContent, format: 'yaml' })).status).toBe(400)
    const previewRes = await call('/import/preview', 'POST', { content: mcpJsonContent, format: 'auto' })
    expect(previewRes.status).toBe(200)
    const previewBody = (await previewRes.json()) as { detectedFormat: string, items: Array<{ input: Record<string, unknown> }> }
    expect(previewBody.detectedFormat).toBe('mcp-json')
    expect(previewBody.items).toHaveLength(1)

    const commitRes = await call('/import', 'POST', {
      items: previewBody.items.map((item) => item.input),
      autoApproveTrust: true,
      secretsByIndex: { 0: { GITLAB_TOKEN: 'secret-token-from-ui' } },
    })
    expect(commitRes.status).toBe(201)
    const commitText = await commitRes.text()
    expect(commitText).not.toContain('secret-token-from-ui')
    const commitBody = JSON.parse(commitText) as { items: ConnectorDto[] }
    expect(commitBody.items).toHaveLength(1)
    expect(commitBody.items[0]!.trustState).toBe('trusted')
    expect(commitBody.items[0]!.configuredSecretKeys).toEqual(['GITLAB_TOKEN'])

    // 6b. POST /api/connectors/import with raw content + selectedIndices preserves static secrets
    const multiMcpJson = JSON.stringify({
      mcpServers: {
        SkipMe: { type: 'http', url: 'https://skip.internal/mcp', headers: { Authorization: 'Bearer skip-secret' } },
        KeepMe: { type: 'http', url: 'https://keep.internal/mcp', headers: { Authorization: 'Bearer keep-secret' } },
      },
    })
    expect((await call('/import', 'POST', { content: multiMcpJson, selectedIndices: [-1] })).status).toBe(400)
    const selectedRes = await call('/import', 'POST', {
      content: multiMcpJson,
      format: 'mcp-json',
      selectedIndices: [1],
      autoApproveTrust: true,
    })
    expect(selectedRes.status).toBe(201)
    const selectedText = await selectedRes.text()
    expect(selectedText).not.toContain('keep-secret')
    const selectedBody = JSON.parse(selectedText) as { items: ConnectorDto[] }
    expect(selectedBody.items.map((item) => item.id)).toEqual(['keepme'])
    expect(savedSecrets.get('keepme@haha-custom')).toEqual({ Authorization: 'keep-secret' })
    expect(savedSecrets.has('skipme@haha-custom')).toBe(false)

    // 7. DELETE /api/connectors/:id removes custom connector
    const delRes = await call('/corp-wiki', 'DELETE')
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({ ok: true })
    expect((await call('/corp-wiki')).status).toBe(404)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('action routes validate authMode and autoAuthenticate options', async () => {
  const calls: Array<{ id: string, action: string, options: unknown }> = []
  const handler = createConnectorsApi(async () => ({
    list: () => [],
    get: () => ({} as ConnectorDto),
    action: (id, action, options) => {
      calls.push({ id, action, options })
      return { id } as ConnectorDto
    },
  }))
  const post = (path: string, body: unknown) =>
    handler(
      new Request(`http://localhost/api/connectors${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      new URL(`http://localhost/api/connectors${path}`),
      ['api', 'connectors', ...path.slice(1).split('/')],
    )

  expect((await post('/cloudflare/prepare', { authMode: 'oauth', autoAuthenticate: true })).status).toBe(202)
  expect(calls.at(-1)).toEqual({
    id: 'cloudflare',
    action: 'prepare',
    options: { authMode: 'oauth', autoAuthenticate: true },
  })
  expect((await post('/cloudflare/prepare', { authMode: 'invalid-mode' })).status).toBe(400)
  expect((await post('/cloudflare/check', { authMode: 'oauth' })).status).toBe(400)
  expect((await post('/cloudflare/authenticate', { autoAuthenticate: true })).status).toBe(400)
  expect((await post('/cloudflare/prepare', { autoAuthenticate: 'yes' })).status).toBe(400)
})
