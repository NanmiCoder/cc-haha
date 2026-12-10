import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import {
  materializeHttpApiBridge,
  resolveBridgeRuntimeCommand,
  validateHttpApiSpec,
} from './httpApiBridge.js'

type JsonRpcResponse = {
  jsonrpc: '2.0'
  id: number | string | null
  result?: unknown
  error?: { code: number, message: string }
}

class StdioMcpTestClient {
  private proc: ChildProcessWithoutNullStreams
  private nextId = 1
  private pending = new Map<number, { resolve: (res: JsonRpcResponse) => void, reject: (err: Error) => void }>()

  constructor(command: string, args: string[], env: Record<string, string>) {
    this.proc = spawn(command, args, {
      env: { PATH: process.env.PATH ?? '', ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const rl = createInterface({ input: this.proc.stdout })
    rl.on('line', (line) => {
      if (!line.trim()) return
      const msg = JSON.parse(line) as JsonRpcResponse
      if (typeof msg.id === 'number') {
        const waiter = this.pending.get(msg.id)
        if (waiter) {
          this.pending.delete(msg.id)
          waiter.resolve(msg)
        }
      }
    })
    this.proc.on('exit', (code) => {
      for (const waiter of this.pending.values()) {
        waiter.reject(new Error(`Bridge exited early with code ${code}`))
      }
      this.pending.clear()
    })
  }

  request(method: string, params?: Record<string, unknown>): Promise<JsonRpcResponse> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }) + '\n')
    })
  }

  notify(method: string, params?: Record<string, unknown>): void {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, ...(params ? { params } : {}) }) + '\n')
  }

  async close(): Promise<void> {
    this.proc.stdin.end()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.proc.kill('SIGKILL')
        resolve()
      }, 2000)
      this.proc.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

describe('validateHttpApiSpec', () => {
  test('rejects invalid baseUrl, path traversal, and malformed specs', () => {
    expect(() =>
      validateHttpApiSpec({
        baseUrl: 'file:///etc/passwd',
        endpoints: [{ name: 'read', description: 'read', method: 'GET', path: '/items' }],
      }),
    ).toThrow('http:// or https://')

    expect(() =>
      validateHttpApiSpec({
        baseUrl: 'http://user:pass@intranet.local/api',
        endpoints: [{ name: 'read', description: 'read', method: 'GET', path: '/items' }],
      }),
    ).toThrow('embed credentials')

    expect(() =>
      validateHttpApiSpec({
        baseUrl: 'http://intranet.local/api',
        endpoints: [{ name: 'escape', description: 'bad', method: 'GET', path: '/../secret' }],
      }),
    ).toThrow('traversal')

    expect(() =>
      validateHttpApiSpec({
        baseUrl: 'http://intranet.local/api',
        endpoints: [{ name: 'override', description: 'bad', method: 'GET', path: '//evil.example/steal' }],
      }),
    ).toThrow('disallowed')

    expect(() =>
      validateHttpApiSpec({
        baseUrl: 'http://intranet.local/api',
        endpoints: [
          { name: 'dup', description: 'one', method: 'GET', path: '/a' },
          { name: 'dup', description: 'two', method: 'GET', path: '/b' },
        ],
      }),
    ).toThrow('Duplicate')
  })
})

describe('httpApiBridge end-to-end stdio MCP server', () => {
  let server: Server
  let baseUrl: string
  const capturedRequests: Array<{ method: string, url: string, headers: Record<string, string | string[] | undefined>, body: string }> = []

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => {
        body += chunk.toString()
      })
      req.on('end', () => {
        capturedRequests.push({
          method: req.method ?? '',
          url: req.url ?? '',
          headers: req.headers,
          body,
        })
        if (req.url === '/api/v1/redirect') {
          res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' })
          res.end()
          return
        }
        if (req.url === '/api/v1/echo-secret') {
          res.writeHead(500, { 'Content-Type': 'text/plain' })
          res.end(`Upstream failed with token ${req.headers.authorization ?? ''}`)
          return
        }
        if (req.url?.startsWith('/api/v1/orders')) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(
            JSON.stringify({
              ok: true,
              method: req.method,
              url: req.url,
              authPresent: Boolean(req.headers.authorization),
              body: body ? JSON.parse(body) : null,
            }),
          )
          return
        }
        res.writeHead(404, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: 'not found' }))
      })
    })
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test server')
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  test('handles initialize, tools/list annotations, tools/call, auth isolation, redaction, and SSRF blocks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'http-api-bridge-'))
    const secretToken = 'super-secret-intranet-token-999'
    try {
      const materialized = materializeHttpApiBridge(dir, {
        id: 'erp-orders',
        version: '1.2.3',
        httpApi: {
          baseUrl,
          timeoutMs: 5000,
          endpoints: [
            {
              name: 'get_order',
              description: 'Fetch a single order by ID',
              method: 'GET',
              path: '/orders/{orderId}',
              queryParams: [
                { name: 'expand', description: 'Expand nested fields' },
              ],
            },
            {
              name: 'create_order',
              description: 'Create an order',
              method: 'POST',
              path: '/orders',
              bodySchema: {
                type: 'object',
                properties: { sku: { type: 'string' }, qty: { type: 'number' } },
                required: ['sku'],
              },
            },
            {
              name: 'delete_order',
              description: 'Delete an order',
              method: 'DELETE',
              path: '/orders/{orderId}',
            },
            {
              name: 'test_redirect',
              description: 'Hits a 302 redirect endpoint',
              method: 'GET',
              path: '/redirect',
            },
            {
              name: 'test_echo_secret',
              description: 'Upstream error echoing secret',
              method: 'GET',
              path: '/echo-secret',
            },
          ],
        },
        auth: {
          type: 'api-key',
          in: 'header',
          name: 'Authorization',
          prefix: 'Bearer ',
          fieldKey: 'erpToken',
        },
      })

      // Secret placeholder maps through ${user_config.erpToken} and no secret is stored on disk
      expect(materialized.env).toEqual({
        HAHA_HTTP_API_CFG_erpToken: '${user_config.erpToken}',
      })
      expect(readFileSync(materialized.specPath, 'utf8')).not.toContain(secretToken)
      expect(readFileSync(materialized.scriptPath, 'utf8')).not.toContain(secretToken)

      const client = new StdioMcpTestClient(materialized.command, materialized.args, {
        HAHA_HTTP_API_CFG_erpToken: secretToken,
      })

      try {
        const initRes = await client.request('initialize', {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '0.1.0' },
        })
        expect(initRes.error).toBeUndefined()
        expect(initRes.result).toMatchObject({
          protocolVersion: '2025-03-26',
          serverInfo: { name: 'erp-orders', version: '1.2.3' },
        })

        client.notify('notifications/initialized')
        expect((await client.request('ping')).result).toEqual({})

        const listRes = await client.request('tools/list')
        const tools = (listRes.result as { tools: Array<{ name: string, annotations: Record<string, boolean> }> }).tools
        expect(tools.map((t) => t.name)).toEqual([
          'get_order',
          'create_order',
          'delete_order',
          'test_redirect',
          'test_echo_secret',
        ])
        expect(tools[0]!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false })
        expect(tools[1]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false })
        expect(tools[2]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })

        // 1. GET with path param + declared query param (+ undeclared query param must be ignored!)
        const getRes = await client.request('tools/call', {
          name: 'get_order',
          arguments: { orderId: 'ORD-42', expand: 'items', injectedParam: 'evil' },
        })
        const getResult = getRes.result as { isError: boolean, content: Array<{ text: string }> }
        expect(getResult.isError).toBe(false)
        const parsedGet = JSON.parse(getResult.content[0]!.text) as Record<string, unknown>
        expect(parsedGet).toMatchObject({
          ok: true,
          method: 'GET',
          url: '/api/v1/orders/ORD-42?expand=items',
          authPresent: true,
        })
        expect(capturedRequests.at(-1)?.headers.authorization).toBe(`Bearer ${secretToken}`)

        // 2. POST with JSON body
        const postRes = await client.request('tools/call', {
          name: 'create_order',
          arguments: { body: { sku: 'WIDGET-1', qty: 3 } },
        })
        const postResult = postRes.result as { isError: boolean, content: Array<{ text: string }> }
        expect(postResult.isError).toBe(false)
        expect(JSON.parse(postResult.content[0]!.text)).toMatchObject({
          ok: true,
          method: 'POST',
          body: { sku: 'WIDGET-1', qty: 3 },
        })

        // 3. DELETE endpoint
        const delRes = await client.request('tools/call', {
          name: 'delete_order',
          arguments: { orderId: 'ORD-42' },
        })
        expect((delRes.result as { isError: boolean }).isError).toBe(false)
        expect(capturedRequests.at(-1)?.method).toBe('DELETE')

        // 4. Path traversal in path parameter is blocked before any HTTP request is made!
        const beforeTraversal = capturedRequests.length
        const traversalRes = await client.request('tools/call', {
          name: 'get_order',
          arguments: { orderId: '../secret' },
        })
        const traversalResult = traversalRes.result as { isError: boolean, content: Array<{ text: string }> }
        expect(traversalResult.isError).toBe(true)
        expect(traversalResult.content[0]!.text).toContain('Path traversal')
        expect(capturedRequests.length).toBe(beforeTraversal)

        // 5. Redirect (SSRF defense) is blocked!
        const redirectRes = await client.request('tools/call', {
          name: 'test_redirect',
          arguments: {},
        })
        const redirectResult = redirectRes.result as { isError: boolean, content: Array<{ text: string }> }
        expect(redirectResult.isError).toBe(true)
        expect(redirectResult.content[0]!.text).toContain('Redirect')

        // 6. Secret redaction if upstream error echoes back Authorization header
        const echoRes = await client.request('tools/call', {
          name: 'test_echo_secret',
          arguments: {},
        })
        const echoResult = echoRes.result as { isError: boolean, content: Array<{ text: string }> }
        expect(echoResult.isError).toBe(true)
        expect(echoResult.content[0]!.text).not.toContain(secretToken)
        expect(echoResult.content[0]!.text).toContain('[REDACTED]')

        // 7. Unknown tool returns JSON-RPC invalid params (-32602)
        const unknownRes = await client.request('tools/call', {
          name: 'arbitrary_unlisted_tool',
          arguments: {},
        })
        expect(unknownRes.error?.code).toBe(-32602)
      } finally {
        await client.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('supports headers auth templates with allowlisted user_config env vars and blocks arbitrary env leakage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'http-api-bridge-headers-'))
    const secretKey = 'tenant-secret-456'
    try {
      const materialized = materializeHttpApiBridge(dir, {
        id: 'erp-headers',
        httpApi: {
          baseUrl,
          endpoints: [
            { name: 'list_orders', description: 'List orders', method: 'GET', path: '/orders' },
          ],
        },
        auth: {
          type: 'headers',
          headers: {
            Authorization: 'Bearer ${user_config.apiToken}',
            'X-Tenant': '${user_config.tenantId}',
            'X-Static': 'v1',
          },
        },
      })

      expect(materialized.env).toEqual({
        HAHA_HTTP_API_CFG_apiToken: '${user_config.apiToken}',
        HAHA_HTTP_API_CFG_tenantId: '${user_config.tenantId}',
      })

      const client = new StdioMcpTestClient(materialized.command, materialized.args, {
        HAHA_HTTP_API_CFG_apiToken: secretKey,
        HAHA_HTTP_API_CFG_tenantId: 'acme-corp',
        UNRELATED_HOST_SECRET: 'must-never-leak',
      })
      try {
        await client.request('initialize', { protocolVersion: '2025-03-26' })
        const res = await client.request('tools/call', { name: 'list_orders', arguments: {} })
        const result = res.result as { isError: boolean, content: Array<{ text: string }> }
        expect(result.isError).toBe(false)
        expect(capturedRequests.at(-1)?.headers.authorization).toBe(`Bearer ${secretKey}`)
        expect(capturedRequests.at(-1)?.headers['x-tenant']).toBe('acme-corp')
        expect(capturedRequests.at(-1)?.headers['x-static']).toBe('v1')
      } finally {
        await client.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('preserves and interpolates extra record.headers alongside api-key auth', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'http-api-bridge-apikey-headers-'))
    const secretKey = 'apikey-combo-secret-789'
    const tenantToken = 'tenant-header-secret-321'
    try {
      const materialized = materializeHttpApiBridge(dir, {
        id: 'erp-apikey-headers',
        httpApi: {
          baseUrl,
          endpoints: [
            { name: 'list_orders', description: 'List orders', method: 'GET', path: '/orders' },
          ],
        },
        auth: {
          type: 'api-key',
          in: 'header',
          name: 'Authorization',
          prefix: 'Bearer ',
          fieldKey: 'erpToken',
        },
        headers: {
          'X-Tenant': '${user_config.tenantId}',
          'X-Static': 'v2',
        },
      })

      expect(materialized.env).toEqual({
        HAHA_HTTP_API_CFG_erpToken: '${user_config.erpToken}',
        HAHA_HTTP_API_CFG_tenantId: '${user_config.tenantId}',
      })

      const client = new StdioMcpTestClient(materialized.command, materialized.args, {
        HAHA_HTTP_API_CFG_erpToken: secretKey,
        HAHA_HTTP_API_CFG_tenantId: tenantToken,
      })
      try {
        await client.request('initialize', { protocolVersion: '2025-03-26' })
        const res = await client.request('tools/call', { name: 'list_orders', arguments: {} })
        const result = res.result as { isError: boolean, content: Array<{ text: string }> }
        expect(result.isError).toBe(false)
        expect(capturedRequests.at(-1)?.headers.authorization).toBe(`Bearer ${secretKey}`)
        expect(capturedRequests.at(-1)?.headers['x-tenant']).toBe(tenantToken)
        expect(capturedRequests.at(-1)?.headers['x-static']).toBe('v2')
      } finally {
        await client.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('resolveBridgeRuntimeCommand strips quotes around Windows PATH entries', () => {
    expect(
      resolveBridgeRuntimeCommand(undefined, {
        execPath: 'C:\\Program Files\\CC-Haha\\claude-sidecar-win32-x64.exe',
        platform: 'win32',
        pathEnv: '"C:\\Custom Node\\bin";C:\\Windows\\System32',
        homeDir: 'C:\\Users\\tester',
        isExecutable: (p) => p === 'C:\\Custom Node\\bin/node.exe' || p === 'C:\\Custom Node\\bin\\node.exe',
      }),
    ).toMatch(/^C:\\Custom Node\\bin[\\/]node\.exe$/)
  })
})
