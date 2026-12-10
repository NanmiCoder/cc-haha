import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createCustomConnector,
  createCustomConnectorRegistry,
  customRecordToDefinition,
  getCustomConnector,
  getCustomConnectorsFilePath,
  listCustomConnectors,
  removeCustomConnector,
  sanitizeCustomConnectorId,
  setCustomConnectorDisabledTools,
  updateCustomConnector,
  validateCustomConnectorId,
} from './customRegistry.js'

describe('customRegistry CRUD, slug sanitization, and forward migration', () => {
  let root: string
  let prevConfigDir: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'custom-connector-registry-'))
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = root
  })

  afterEach(() => {
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    rmSync(root, { recursive: true, force: true })
  })

  test('sanitizes slugs and blocks collisions with builtin IDs and office-* prefix', () => {
    expect(sanitizeCustomConnectorId('My Intranet Jira!')).toBe('my-intranet-jira')
    expect(sanitizeCustomConnectorId('内网工单系统')).toMatch(/^custom-[0-9a-f]{8}$/)

    expect(() => validateCustomConnectorId('feishu')).toThrow('built-in')
    expect(() => validateCustomConnectorId('amap')).toThrow('built-in')
    expect(() => validateCustomConnectorId('office-custom')).toThrow('office-')
    expect(() => validateCustomConnectorId('Invalid_Upper')).toThrow('Invalid')
    expect(() => validateCustomConnectorId('-leading-dash')).toThrow('Invalid')
  })

  test('supports full CRUD, version bump on update, disabledTools, and unknown-field preservation', () => {
    const registry = createCustomConnectorRegistry()
    expect(registry.list()).toEqual([])

    const created = createCustomConnector({
      displayName: 'Intranet Wiki',
      description: 'Internal knowledge base',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://wiki.intranet.local/mcp',
      auth: { type: 'api-key', in: 'header', name: 'Authorization', prefix: 'Bearer ', fieldKey: 'wikiToken' },
      userConfig: [
        { key: 'wikiToken', type: 'string', title: 'Wiki Token', required: true, sensitive: true },
        { key: 'space', type: 'string', title: 'Space', options: ['eng', 'ops'] },
      ],
    })

    expect(created.id).toBe('intranet-wiki')
    expect(created.pluginId).toBe('intranet-wiki@haha-custom')
    expect(created.version).toBe('1.0.0')
    expect(getCustomConnector('intranet-wiki')).toEqual(created)
    expect(listCustomConnectors()).toHaveLength(1)

    const def = customRecordToDefinition(created)
    expect(def.pluginId).toBe('intranet-wiki@haha-custom')
    expect(def.setupFields).toEqual([
      { key: 'wikiToken', label: 'Wiki Token', secret: true },
      { key: 'space', label: 'Space' },
    ])

    // Inject unknown top-level and record-level fields to verify forward migration
    const storePath = getCustomConnectorsFilePath()
    const disk = JSON.parse(readFileSync(storePath, 'utf8'))
    disk.unknownTopLevel = { keep: 'yes' }
    disk.connectors[0].futureExtension = 42
    writeFileSync(storePath, JSON.stringify(disk))

    const updated = updateCustomConnector('intranet-wiki', {
      endpoint: 'http://wiki-v2.intranet.local/mcp',
      mcpTransport: 'sse',
    })
    expect(updated.version).toBe('1.0.1')
    expect(updated.mcpTransport).toBe('sse')
    expect((updated as Record<string, unknown>).futureExtension).toBe(42)

    const withDisabled = setCustomConnectorDisabledTools('intranet-wiki', [
      'delete_page',
      'delete_page',
      '  ',
      'admin_reset',
    ])
    expect(withDisabled.disabledTools).toEqual(['delete_page', 'admin_reset'])

    const diskAfter = JSON.parse(readFileSync(storePath, 'utf8'))
    expect(diskAfter.schemaVersion).toBe(1)
    expect(diskAfter.unknownTopLevel).toEqual({ keep: 'yes' })

    // Duplicate displayName without explicit id gets suffixed cleanly
    const second = createCustomConnector({
      displayName: 'Intranet Wiki',
      kind: 'mcp-stdio',
      command: 'node',
      args: ['server.js'],
    })
    expect(second.id).toBe('intranet-wiki-2')

    // Explicit duplicate id throws
    expect(() =>
      createCustomConnector({
        id: 'intranet-wiki',
        displayName: 'Conflict',
        kind: 'mcp-stdio',
        command: 'node',
      }),
    ).toThrow('already exists')

    expect(removeCustomConnector('intranet-wiki')).toBe(true)
    expect(removeCustomConnector('intranet-wiki')).toBe(false)
    expect(getCustomConnector('intranet-wiki')).toBeUndefined()
    expect(listCustomConnectors().map(c => c.id)).toEqual(['intranet-wiki-2'])
  })

  test('validates http-api endpoints and rejects unsafe paths/schemes', () => {
    expect(() =>
      createCustomConnector({
        displayName: 'Bad API',
        kind: 'http-api',
        httpApi: {
          baseUrl: 'file:///etc/passwd',
          endpoints: [{ name: 'read', description: 'Read', method: 'GET', path: '/items' }],
        },
      }),
    ).toThrow('http://')

    expect(() =>
      createCustomConnector({
        displayName: 'Bad Path',
        kind: 'http-api',
        httpApi: {
          baseUrl: 'http://api.internal',
          endpoints: [{ name: 'read', description: 'Read', method: 'GET', path: '/../secret' }],
        },
      }),
    ).toThrow('Invalid path')
  })

  test('rejects prototype-polluting connector IDs and invalid stdio cwd values', () => {
    for (const badId of ['constructor', 'prototype', '__proto__']) {
      expect(() => validateCustomConnectorId(badId)).toThrow()
    }
    expect(sanitizeCustomConnectorId('constructor')).toMatch(/^custom-/)

    expect(() =>
      createCustomConnector({
        displayName: 'Bad Cwd Relative',
        kind: 'mcp-stdio',
        command: 'node',
        cwd: 'relative/path',
      }),
    ).toThrow('cwd')

    expect(() =>
      createCustomConnector({
        displayName: 'Bad Cwd Traversal',
        kind: 'mcp-stdio',
        command: 'node',
        cwd: '/srv/app/../etc',
      }),
    ).toThrow('traversal')
  })

  test('updateCustomConnector supports explicit clearing of optional fields and kind transitions', () => {
    const created = createCustomConnector({
      displayName: 'Mutable Connector',
      kind: 'mcp-remote',
      mcpTransport: 'http',
      endpoint: 'http://remote.internal/mcp',
      headers: { 'X-Team': 'core' },
      headersHelper: '/usr/local/bin/helper',
      userConfig: [{ key: 'token', type: 'string', title: 'Token', sensitive: true }],
      skillMarkdown: '# Use carefully',
    })

    // Explicit clear of optional fields on same kind
    const cleared = updateCustomConnector(created.id, {
      headers: {},
      headersHelper: '',
      userConfig: [],
      skillMarkdown: '',
    })
    expect(cleared.headers).toBeUndefined()
    expect(cleared.headersHelper).toBeUndefined()
    expect(cleared.userConfig).toBeUndefined()
    expect(cleared.skillMarkdown).toBeUndefined()

    // Switch kind mcp-remote -> mcp-stdio: remote-only fields are removed
    const asStdio = updateCustomConnector(created.id, {
      kind: 'mcp-stdio',
      command: 'node',
      args: ['index.js'],
      cwd: '/srv/mcp',
      env: { MODE: 'prod' },
    })
    expect(asStdio.kind).toBe('mcp-stdio')
    expect(asStdio.mcpTransport).toBe('stdio')
    expect(asStdio.endpoint).toBeUndefined()
    expect(asStdio.cwd).toBe('/srv/mcp')

    // Explicit clear of stdio optional fields
    const stdioCleared = updateCustomConnector(created.id, {
      cwd: '',
      args: [],
      env: {},
    })
    expect(stdioCleared.cwd).toBeUndefined()
    expect(stdioCleared.args).toBeUndefined()
    expect(stdioCleared.env).toBeUndefined()

    // Switch kind mcp-stdio -> http-api: stale stdio command/args are dropped
    const asHttpApi = updateCustomConnector(created.id, {
      kind: 'http-api',
      httpApi: {
        baseUrl: 'http://api.internal',
        endpoints: [{ name: 'ping', description: 'Ping', method: 'GET', path: '/ping' }],
      },
    })
    expect(asHttpApi.kind).toBe('http-api')
    expect(asHttpApi.command).toBeUndefined()
    expect(asHttpApi.args).toBeUndefined()
    expect(asHttpApi.httpApi?.baseUrl).toBe('http://api.internal')
  })

  test('validates OAuth scopes/clientId, homepage https:// safety, and consistent userConfig key syntax', () => {
    expect(() =>
      createCustomConnector({
        displayName: 'Bad Scopes String',
        kind: 'mcp-remote',
        endpoint: 'https://sso.example/mcp',
        auth: { type: 'oauth', scopes: 'read' as unknown as string[] },
      }),
    ).toThrow('scopes')

    expect(() =>
      createCustomConnector({
        displayName: 'Bad Scopes Elem',
        kind: 'mcp-remote',
        endpoint: 'https://sso.example/mcp',
        auth: { type: 'oauth', scopes: [123 as unknown as string] },
      }),
    ).toThrow('scopes')

    expect(() =>
      createCustomConnector({
        displayName: 'Bad Scopes Space',
        kind: 'mcp-remote',
        endpoint: 'https://sso.example/mcp',
        auth: { type: 'oauth', scopes: ['read write'] },
      }),
    ).toThrow('scopes')

    expect(() =>
      createCustomConnector({
        displayName: 'Bad ClientId',
        kind: 'mcp-remote',
        endpoint: 'https://sso.example/mcp',
        auth: { type: 'oauth', clientId: 42 as unknown as string },
      }),
    ).toThrow('clientId')

    expect(() =>
      createCustomConnector({
        displayName: 'Bad Homepage JS',
        kind: 'mcp-remote',
        endpoint: 'https://sso.example/mcp',
        homepage: 'javascript:alert(1)',
      }),
    ).toThrow('homepage')

    expect(() =>
      createCustomConnector({
        displayName: 'Bad Leading Underscore Key',
        kind: 'mcp-remote',
        endpoint: 'https://sso.example/mcp',
        userConfig: [{ key: '_secret', type: 'string', title: 'Secret' }],
      }),
    ).toThrow('Invalid userConfig key')

    // Intranet http:// endpoint with no https:// homepage produces empty homepage (no broken link)
    const intranet = createCustomConnector({
      displayName: 'Intranet MCP',
      kind: 'mcp-remote',
      endpoint: 'http://jira.intranet.local:8080/mcp',
    })
    expect(customRecordToDefinition(intranet).homepage).toBe('')

    // https:// endpoint falls back cleanly as safe homepage
    const publicHttps = createCustomConnector({
      displayName: 'Public HTTPS MCP',
      kind: 'mcp-remote',
      endpoint: 'https://mcp.example.com/mcp',
    })
    expect(customRecordToDefinition(publicHttps).homepage).toBe('https://mcp.example.com/mcp')
  })
})
