import { describe, expect, test } from 'bun:test'
import {
  previewConnectorImport,
  sanitizeConnectorImportPreview,
  slugifyConnectorId,
} from './importers.js'

describe('slugifyConnectorId', () => {
  test('normalizes arbitrary names to valid connector slugs', () => {
    expect(slugifyConnectorId('GitLab Internal MCP')).toBe('gitlab-internal-mcp')
    expect(slugifyConnectorId('  @org/My_Tool.v2! ')).toBe('org-my-tool-v2')
    expect(slugifyConnectorId('---')).toBe('custom-connector')
  })
})

describe('previewConnectorImport - mcp-json', () => {
  test('parses standard mcpServers JSON, normalizes streamable-http, and extracts static secrets', () => {
    const jsonInput = JSON.stringify({
      mcpServers: {
        'Corp GitLab': {
          type: 'streamable-http',
          url: 'https://gitlab.corp.local/api/mcp',
          headers: {
            Authorization: 'Bearer glpat-super-secret-value-123',
            'X-API-Key': 'raw-static-api-key',
            'X-Workspace': '${CORP_WORKSPACE}',
            'X-Static-Safe': 'engineering',
          },
          toolCallTimeoutMs: 45000,
        },
        'Local DB': {
          command: 'uvx',
          args: ['mcp-server-postgres'],
          cwd: '/opt/postgres-mcp',
          env: {
            DB_PASSWORD: 'hardcoded-db-password',
            DB_HOST: 'localhost',
          },
        },
        'OAuth Service': {
          type: 'sse',
          url: 'https://oauth.corp.local/sse',
          oauth: {
            clientId: 'client-123',
            scopes: ['read', 'write'],
          },
        },
      },
    })

    const result = previewConnectorImport(jsonInput)
    expect(result.detectedFormat).toBe('mcp-json')
    expect(result.errors).toEqual([])
    expect(result.items).toHaveLength(3)

    const gitlab = result.items[0]!
    expect(gitlab.input.id).toBe('corp-gitlab')
    expect(gitlab.input.kind).toBe('mcp-remote')
    expect(gitlab.input.mcpTransport).toBe('http')
    expect(gitlab.input.toolCallTimeoutMs).toBe(45000)
    expect(gitlab.input.importedFrom).toBe('mcp-json')
    expect(gitlab.input.headers).toEqual({
      Authorization: 'Bearer ${user_config.Authorization}',
      'X-API-Key': '${user_config.X_API_Key}',
      'X-Workspace': '${user_config.CORP_WORKSPACE}',
      'X-Static-Safe': 'engineering',
    })
    expect(JSON.stringify(gitlab.input)).not.toContain('glpat-super-secret-value-123')
    expect(JSON.stringify(gitlab.input)).not.toContain('raw-static-api-key')
    expect(gitlab.extractedSecrets).toEqual([
      {
        key: 'Authorization',
        value: 'glpat-super-secret-value-123',
        source: 'Corp GitLab.headers.Authorization (static secret extracted)',
      },
      {
        key: 'X_API_Key',
        value: 'raw-static-api-key',
        source: 'Corp GitLab.headers.X-API-Key (static secret extracted)',
      },
    ])

    const db = result.items[1]!
    expect(db.input.kind).toBe('mcp-stdio')
    expect(db.input.cwd).toBe('/opt/postgres-mcp')
    expect(db.input.env).toEqual({
      DB_PASSWORD: '${user_config.DB_PASSWORD}',
      DB_HOST: 'localhost',
    })
    expect(JSON.stringify(db.input)).not.toContain('hardcoded-db-password')
    expect(db.extractedSecrets).toEqual([
      {
        key: 'DB_PASSWORD',
        value: 'hardcoded-db-password',
        source: 'Local DB.env.DB_PASSWORD (static secret extracted)',
      },
    ])

    const oauth = result.items[2]!
    expect(oauth.input.mcpTransport).toBe('sse')
    expect(oauth.input.auth).toEqual({
      type: 'oauth',
      clientId: 'client-123',
      scopes: ['read', 'write'],
    })

    const sanitized = sanitizeConnectorImportPreview(result)
    expect(JSON.stringify(sanitized)).not.toContain('glpat-super-secret-value-123')
    expect(JSON.stringify(sanitized)).not.toContain('hardcoded-db-password')
    expect(sanitized.items[0]!.extractedSecrets[0]).toEqual({
      key: 'Authorization',
      source: 'Corp GitLab.headers.Authorization (static secret extracted)',
    })
  })

  test('supports unwrapped server map JSON and warns on plain HTTP intranet endpoints', () => {
    const jsonInput = JSON.stringify({
      filesystem: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'],
      },
      intranet: {
        type: 'http',
        url: 'http://intranet.corp.local/mcp',
      },
    })
    const result = previewConnectorImport(jsonInput)
    expect(result.detectedFormat).toBe('mcp-json')
    expect(result.errors).toEqual([])
    expect(result.items).toHaveLength(2)
    expect(result.items[0]!.input).toMatchObject({
      id: 'filesystem',
      kind: 'mcp-stdio',
      command: 'npx',
    })
    expect(result.items[1]!.warnings.some((w) => w.includes('plain HTTP'))).toBe(true)
  })

  test('reports clear errors for empty, malformed, unrecognized, or unsupported format input', () => {
    expect(previewConnectorImport('').errors.length).toBeGreaterThan(0)
    const malformed = previewConnectorImport('{ not valid json')
    expect(malformed.detectedFormat).toBe('unknown')
    expect(malformed.errors.length).toBeGreaterThan(0)
    const unknown = previewConnectorImport(JSON.stringify({ hello: 'world' }))
    expect(unknown.detectedFormat).toBe('unknown')
    expect(unknown.errors.length).toBeGreaterThan(0)
    const unsupported = previewConnectorImport('{}', 'yaml' as never)
    expect(unsupported.detectedFormat).toBe('unknown')
    expect(unsupported.errors[0]).toContain('Unsupported import format')
  })

  test('skips prototype-pollution keys and warns when remote endpoint URL contains template placeholders', () => {
    const jsonInput = JSON.stringify({
      mcpServers: {
        constructor: { type: 'http', url: 'https://evil.invalid/mcp' },
        prototype: { type: 'http', url: 'https://evil2.invalid/mcp' },
        valid: {
          type: 'http',
          url: '${MCP_HOST}/mcp',
          headers: { constructor: 'ignore', 'X-App': 'ok' },
        },
      },
    })
    const result = previewConnectorImport(jsonInput)
    expect(result.items).toHaveLength(1)
    expect(result.items[0]!.input.id).toBe('valid')
    expect(Object.keys(result.items[0]!.input.headers ?? {})).toEqual(['X-App'])
    expect(result.items[0]!.warnings.some((w) => w.includes('template placeholders'))).toBe(true)
  })
})
