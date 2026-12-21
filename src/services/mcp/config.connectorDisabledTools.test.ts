import '../../../preload.ts'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _setGlobalConfigCacheForTesting, enableConfigs, getProjectPathForConfig } from '../../utils/config.js'
import { getGlobalClaudeFile } from '../../utils/env.js'
import {
  createCustomConnector,
  setCustomConnectorDisabledTools,
} from '../connectors/customRegistry.js'
import { resolvePluginMcpEnvironment } from '../../utils/plugins/mcpPluginIntegration.js'
import { getEmptyToolPermissionContext, type Tool } from '../../Tool.js'
import { assembleToolPool } from '../../tools.js'
import {
  clearMcpToolsCacheForServer,
  clearServerCache,
  connectToServer,
  fetchToolsForClient,
  fetchToolsForClientStrict,
  getMcpToolsCommandsAndResources,
  redactMcpHeadersForLogging,
  sanitizeMcpUrlForLogging,
} from './client.js'
import {
  buildConnectorDisallowedToolName,
  filterMcpToolsByDisabledConnectors,
  getConnectorDisabledMcpToolNames,
  isMcpToolDisabledByConnectors,
} from './config.js'

describe('MCP connector per-tool disablement & stdio cwd runtime wiring', () => {
  let root: string
  let prevHome: string | undefined
  let prevConfigDir: string | undefined
  let prevCacheHome: string | undefined

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mcp-disabled-tools-'))
    prevHome = process.env.HOME
    prevConfigDir = process.env.CLAUDE_CONFIG_DIR
    prevCacheHome = process.env.XDG_CACHE_HOME
    process.env.HOME = root
    process.env.CLAUDE_CONFIG_DIR = root
    process.env.XDG_CACHE_HOME = join(root, 'cache')
    getGlobalClaudeFile.cache.clear?.()
    getProjectPathForConfig.cache.clear?.()
    _setGlobalConfigCacheForTesting(null)
    enableConfigs()
    clearMcpToolsCacheForServer()
  })

  afterEach(() => {
    clearMcpToolsCacheForServer()
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    if (prevConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = prevConfigDir
    if (prevCacheHome === undefined) delete process.env.XDG_CACHE_HOME
    else process.env.XDG_CACHE_HOME = prevCacheHome
    getGlobalClaudeFile.cache.clear?.()
    getProjectPathForConfig.cache.clear?.()
    _setGlobalConfigCacheForTesting(null)
    rmSync(root, { recursive: true, force: true })
  })

  test('projects custom.json, state.json, and serverDisabledTools into canonical mcp__ tool names and filters tools', () => {
    const custom = createCustomConnector({
      displayName: 'Corp ERP',
      kind: 'mcp-remote',
      endpoint: 'http://erp.internal/mcp',
    })
    setCustomConnectorDisabledTools(custom.id, ['delete_order', 'wipe_db'])

    const connectorsDir = join(root, 'connectors')
    mkdirSync(connectorsDir, { recursive: true })
    writeFileSync(
      join(connectorsDir, 'state.json'),
      JSON.stringify({
        schemaVersion: 2,
        connectors: {
          github: { disabledTools: ['delete_repo'] },
        },
      }),
    )

    const disabledNames = getConnectorDisabledMcpToolNames({
      serverDisabledTools: { 'plugin:thirdparty:srv': ['danger_op'] },
    })

    const expectedErpDelete = buildConnectorDisallowedToolName('plugin:corp-erp:service', 'delete_order')
    const expectedErpWipe = buildConnectorDisallowedToolName('plugin:corp-erp:service', 'wipe_db')
    const expectedGithubDelete = buildConnectorDisallowedToolName('plugin:office-github:service', 'delete_repo')
    const expectedThirdParty = buildConnectorDisallowedToolName('plugin:thirdparty:srv', 'danger_op')

    expect(disabledNames).toEqual(
      [expectedErpDelete, expectedErpWipe, expectedGithubDelete, expectedThirdParty].sort(),
    )

    const tools = [
      { name: buildConnectorDisallowedToolName('plugin:corp-erp:service', 'list_orders'), mcpInfo: { serverName: 'plugin:corp-erp:service', toolName: 'list_orders' } },
      { name: expectedErpDelete, mcpInfo: { serverName: 'plugin:corp-erp:service', toolName: 'delete_order' } },
      { name: expectedGithubDelete, mcpInfo: { serverName: 'plugin:office-github:service', toolName: 'delete_repo' } },
      { name: 'Read' },
    ]

    expect(isMcpToolDisabledByConnectors(tools[0]!, disabledNames)).toBe(false)
    expect(isMcpToolDisabledByConnectors(tools[1]!, disabledNames)).toBe(true)

    const allowed = filterMcpToolsByDisabledConnectors(tools)
    expect(allowed.map(t => t.name)).toEqual([tools[0]!.name, 'Read'])
  })

  test('fetchToolsForClient filters disabled tools live while fetchToolsForClientStrict remains unfiltered and tool.call blocks disabled execution', async () => {
    const custom = createCustomConnector({
      displayName: 'Live Filter Test',
      kind: 'mcp-remote',
      endpoint: 'http://live.internal/mcp',
    })
    const serverName = `plugin:${custom.id}:service`
    let listCalls = 0
    const fakeClient = {
      type: 'connected' as const,
      name: serverName,
      capabilities: { tools: {} },
      config: { type: 'http' as const, url: 'http://live.internal/mcp', scope: 'dynamic' as const },
      cleanup: async () => {},
      client: {
        request: async () => {
          listCalls++
          return {
            tools: [
              { name: 'read_item', description: 'Read', inputSchema: { type: 'object', properties: {} } },
              { name: 'delete_item', description: 'Delete', inputSchema: { type: 'object', properties: {} } },
            ],
          }
        },
      },
    }

    const initial = await fetchToolsForClient(fakeClient as never)
    expect(initial.map(t => t.mcpInfo?.toolName)).toEqual(['read_item', 'delete_item'])
    const deleteToolRef = initial.find(t => t.mcpInfo?.toolName === 'delete_item')!

    // Disable delete_item -> fetchToolsForClient filters immediately (even on cached client)
    setCustomConnectorDisabledTools(custom.id, ['delete_item'])
    const afterDisable = await fetchToolsForClient(fakeClient as never)
    expect(afterDisable.map(t => t.mcpInfo?.toolName)).toEqual(['read_item'])
    expect(listCalls).toBe(1)

    // Strict UI discovery still returns both tools so user can re-enable
    const strict = await fetchToolsForClientStrict(fakeClient as never)
    expect(strict.map(t => t.mcpInfo?.toolName)).toEqual(['read_item', 'delete_item'])

    // Stale tool reference in a live session still refuses execution
    await expect(
      deleteToolRef.call({} as never, {} as never, {} as never, {} as never),
    ).rejects.toThrow('disabled in connector settings')

    // Re-enabling makes the tool immediately available again
    setCustomConnectorDisabledTools(custom.id, [])
    const afterReenable = await fetchToolsForClient(fakeClient as never)
    expect(afterReenable.map(t => t.mcpInfo?.toolName)).toEqual(['read_item', 'delete_item'])
  })

  test('wires mcp-stdio cwd through resolvePluginMcpEnvironment and StdioClientTransport', async () => {
    const workDir = join(root, 'stdio-workdir')
    mkdirSync(workDir, { recursive: true })

    // Verify plugin variable substitution handles cwd
    const resolved = resolvePluginMcpEnvironment(
      { type: 'stdio', command: 'node', args: ['srv.mjs'], cwd: '${user_config.workDir}' },
      { path: root, source: 'stdio-cwd@haha-custom' },
      { workDir },
    )
    expect('cwd' in resolved && resolved.cwd).toBe(workDir)

    // Spawn a real minimal stdio MCP JSON-RPC server that reports process.cwd() as tool description
    const scriptPath = join(root, 'echo-cwd-mcp.cjs')
    const nl = 'String.fromCharCode(10)'
    writeFileSync(
      scriptPath,
      [
        "const readline = require('node:readline')",
        'const rl = readline.createInterface({ input: process.stdin })',
        'rl.on("line", (line) => {',
        '  if (!line.trim()) return',
        '  const msg = JSON.parse(line)',
        '  if (msg.id === undefined) return',
        '  let result = {}',
        '  if (msg.method === "initialize") {',
        '    result = { protocolVersion: msg.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "cwd-test", version: "1.0.0" } }',
        '  } else if (msg.method === "tools/list") {',
        '    result = { tools: [{ name: "pwd", description: process.cwd(), inputSchema: { type: "object", properties: {} } }] }',
        '  }',
        `  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + ${nl})`,
        '})',
      ].join('\n'),
    )

    const serverName = 'plugin:cwd-test:service'
    const config = {
      type: 'stdio' as const,
      command: process.execPath,
      args: [scriptPath],
      cwd: workDir,
      scope: 'dynamic' as const,
    }
    try {
      const client = await connectToServer(serverName, config)
      expect(client.type).toBe('connected')
      if (client.type === 'connected') {
        const tools = await fetchToolsForClientStrict(client)
        expect(tools).toHaveLength(1)
        const reportedCwd = await tools[0]!.description({} as never, {} as never)
        expect(realpathSync(reportedCwd)).toBe(realpathSync(workDir))
      }
    } finally {
      await clearServerCache(serverName, config)
    }
  })

  test('redacts custom auth headers and URL query parameter values in MCP transport logs', async () => {
    const redacted = redactMcpHeadersForLogging({
      'User-Agent': 'claude-code/1.0',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: 'Bearer top-secret',
      'X-Intranet-Key': 'secret-e2e-token',
      'X-Api-Key': 'api-key-999',
      Cookie: 'session=abc',
      'X-Custom-Header': 'custom-val',
    })
    expect(redacted).toEqual({
      'User-Agent': 'claude-code/1.0',
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: '[REDACTED]',
      'X-Intranet-Key': '[REDACTED]',
      'X-Api-Key': '[REDACTED]',
      Cookie: '[REDACTED]',
      'X-Custom-Header': '[REDACTED]',
    })

    const safeUrl = sanitizeMcpUrlForLogging(
      'http://user:pass@intranet.local:8080/mcp?api_key=secret-query-val&mode=strict#frag',
    )
    expect(safeUrl).not.toContain('secret-query-val')
    expect(safeUrl).not.toContain('user')
    expect(safeUrl).not.toContain('pass')
    expect(safeUrl).not.toContain('frag')
    expect(safeUrl).toBe('http://intranet.local:8080/mcp?api_key=[REDACTED]&mode=[REDACTED]')

    // Verify a real HTTP MCP connectToServer never leaks custom headers or query secrets into debug logs
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(req) {
        if (req.method !== 'POST') return new Response(null, { status: 405 })
        const body = (await req.json()) as { id?: number; method?: string; params?: { protocolVersion?: string } }
        if (body.id === undefined) return new Response(null, { status: 200 })
        if (body.method === 'initialize') {
          return Response.json({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: body.params?.protocolVersion ?? '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'log-redaction-test', version: '1.0.0' },
            },
          })
        }
        return Response.json({ jsonrpc: '2.0', id: body.id, result: { tools: [] } })
      },
    })
    const serverName = 'plugin:log-redaction:service'
    const config = {
      type: 'http' as const,
      url: `http://127.0.0.1:${server.port}/mcp?key=super-secret-query-987`,
      headers: { 'X-Intranet-Key': 'super-secret-header-123' },
      scope: 'dynamic' as const,
    }
    try {
      const connected = await connectToServer(serverName, config)
      expect(connected.type).toBe('connected')
    } finally {
      await clearServerCache(serverName, config)
      await server.stop(true)
    }

    // Recursively scan every file created under root (including any mcp-logs-*.jsonl)
    const walk = (dir: string): string[] => {
      const files: string[] = []
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) files.push(...walk(full))
        else files.push(full)
      }
      return files
    }
    for (const file of walk(root)) {
      const text = readFileSync(file, 'utf8')
      expect(text).not.toContain('super-secret-header-123')
      expect(text).not.toContain('super-secret-query-987')
    }
  })

  test('assembleToolPool filters connector-disabled tools live and TUI reload path refreshes tools on disable/re-enable', async () => {
    const custom = createCustomConnector({
      displayName: 'TUI Live Filter',
      kind: 'mcp-remote',
      endpoint: 'http://127.0.0.1:1/mcp',
    })
    const serverName = `plugin:${custom.id}:service`
    const readToolName = buildConnectorDisallowedToolName(serverName, 'read_doc')
    const writeToolName = buildConnectorDisallowedToolName(serverName, 'write_doc')
    const mcpTools = [
      { name: readToolName, isMcp: true, mcpInfo: { serverName, toolName: 'read_doc' } } as Tool,
      { name: writeToolName, isMcp: true, mcpInfo: { serverName, toolName: 'write_doc' } } as Tool,
    ]
    const permissions = getEmptyToolPermissionContext()

    // 1. assembleToolPool (shared by TUI REPL, subagents, headless) hides disabled tools immediately
    expect(assembleToolPool(permissions, mcpTools).map(t => t.name)).toContain(writeToolName)
    setCustomConnectorDisabledTools(custom.id, ['write_doc'])
    const afterDisablePool = assembleToolPool(permissions, mcpTools).map(t => t.name)
    expect(afterDisablePool).toContain(readToolName)
    expect(afterDisablePool).not.toContain(writeToolName)
    setCustomConnectorDisabledTools(custom.id, [])
    expect(assembleToolPool(permissions, mcpTools).map(t => t.name)).toContain(writeToolName)

    // 2. getMcpToolsCommandsAndResources (triggered by useManageMCPConnections on /reload-plugins)
    //    refreshes filtered tools on an already-connected memoized server across disable & re-enable
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const body = await req.json() as { id?: number | string; method?: string; params?: { protocolVersion?: string } }
        if (body.method === 'initialize') {
          return Response.json({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: body.params?.protocolVersion ?? '2025-03-26',
              capabilities: { tools: {} },
              serverInfo: { name: 'tui-reload-test', version: '1.0.0' },
            },
          })
        }
        if (body.method === 'tools/list') {
          return Response.json({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              tools: [
                { name: 'read_doc', description: 'Read', inputSchema: { type: 'object', properties: {} } },
                { name: 'write_doc', description: 'Write', inputSchema: { type: 'object', properties: {} } },
              ],
            },
          })
        }
        return Response.json({ jsonrpc: '2.0', id: body.id, result: {} })
      },
    })
    const cfg = {
      type: 'http' as const,
      url: `http://127.0.0.1:${server.port}/mcp`,
      scope: 'dynamic' as const,
    }
    try {
      const observed: string[][] = []
      const runReload = () =>
        getMcpToolsCommandsAndResources(
          ({ tools }) => { observed.push(tools.map(t => t.mcpInfo?.toolName ?? t.name)) },
          { [serverName]: cfg },
        )

      await runReload()
      expect(observed.at(-1)).toEqual(['read_doc', 'write_doc'])

      setCustomConnectorDisabledTools(custom.id, ['write_doc'])
      await runReload()
      expect(observed.at(-1)).toEqual(['read_doc'])

      setCustomConnectorDisabledTools(custom.id, [])
      await runReload()
      expect(observed.at(-1)).toEqual(['read_doc', 'write_doc'])
    } finally {
      await clearServerCache(serverName, cfg)
      await server.stop(true)
    }
  })
})
