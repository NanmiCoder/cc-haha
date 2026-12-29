import { afterAll, afterEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'
import { createQualityGateSandbox } from '../../scripts/quality-gate/sandbox.js'
import { startMockLlmServer } from '../../scripts/quality-gate/mock-llm/server.js'
import type { Tool, Tools } from '../Tool.js'
import type { QueryParams } from '../query.js'
import type { ConnectedMCPServer } from '../services/mcp/types.js'

const home = mkdtempSync(join(tmpdir(), 'print-mcp-list-changed-'))
const originalEnv = { ...process.env }
const buildMacros = globalThis as { MACRO?: unknown }
const previousMacro = buildMacros.MACRO
buildMacros.MACRO = { VERSION: 'fixture', BUILD_TIME: 'fixture' }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(
    home,
    {
      CLAUDE_CODE_SIMPLE: '1',
      ANTHROPIC_API_KEY: 'fixture-mcp-list-changed-key',
    },
    originalEnv,
  ),
)

const mcpClient = await import('../services/mcp/client.js')
const queryModule = await import('../query.js')
const { __runHeadlessStreamingForTests } = await import('./print.js')
const { StructuredIO } = await import('./structuredIO.js')
const { Stream } = await import('../utils/stream.js')
const { getDefaultAppState } = await import('../state/AppStateStore.js')
const { createAssistantMessage } = await import('../utils/messages.js')
const { clearCommandQueue } = await import('../utils/messageQueueManager.js')
const { runWithCwdOverride } = await import('../utils/cwd.js')
const { getGlobalClaudeFile } = await import('../utils/env.js')
const previousGlobalFileCache = getGlobalClaudeFile.cache
getGlobalClaudeFile.cache = new Map()
const { setIsInteractive, getIsInteractive } = await import('../bootstrap/state.js')
const wasInteractive = getIsInteractive()
setIsInteractive(false)

const clientsToClean: ConnectedMCPServer[] = []

afterEach(async () => {
  await Promise.all(clientsToClean.splice(0).map(client => client.cleanup().catch(() => {})))
  mcpClient.fetchToolsForClient.cache.clear()
  mcpClient.fetchCommandsForClient.cache.clear()
  mcpClient.fetchResourcesForClient.cache.clear()
})

afterAll(() => {
  clearCommandQueue()
  getGlobalClaudeFile.cache = previousGlobalFileCache
  setIsInteractive(wasInteractive)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  if (previousMacro === undefined) delete buildMacros.MACRO
  else buildMacros.MACRO = previousMacro
  rmSync(home, { recursive: true, force: true })
})

describe('headless print mode MCP tools/list_changed refresh', () => {
  test('prunes stale startup tools, respects deny rules, refreshes between turns, and ignores stale clients', async () => {
    let phase = 1
    const setup = await runWithCwdOverride(home, () =>
      mcpClient.setupSdkMcpClients(
        { rea: { type: 'sdk', name: 'rea' } },
        async (_name, message: JSONRPCMessage) => {
          if (!('method' in message) || !('id' in message)) return message
          if (message.method === 'initialize') {
            return {
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: {
                  tools: { listChanged: true },
                  prompts: { listChanged: true },
                  resources: { listChanged: true },
                },
                serverInfo: { name: 'rea', version: '1.0.0' },
              },
            }
          }
          if (message.method === 'tools/list') {
            if (phase === 1) {
              return {
                jsonrpc: '2.0',
                id: message.id,
                result: {
                  tools: [
                    { name: 'discover_tools', description: 'v1', inputSchema: { type: 'object' } },
                    { name: 'hot_to_remove', description: 'old', inputSchema: { type: 'object' } },
                  ],
                },
              }
            }
            return {
              jsonrpc: '2.0',
              id: message.id,
              result: {
                tools: [
                  { name: 'discover_tools', description: 'v2', inputSchema: { type: 'object' } },
                  { name: 'binary_overview', description: 'new cold tool', inputSchema: { type: 'object' } },
                  { name: 'denied_tool', description: 'must stay denied', inputSchema: { type: 'object' } },
                ],
              },
            }
          }
          if (message.method === 'prompts/list') {
            return {
              jsonrpc: '2.0',
              id: message.id,
              result: { prompts: [{ name: 'fresh_prompt', description: 'updated prompt' }] },
            }
          }
          if (message.method === 'resources/list') {
            return {
              jsonrpc: '2.0',
              id: message.id,
              result: { resources: [{ name: 'fresh_resource', uri: 'rea://fresh' }] },
            }
          }
          return { jsonrpc: '2.0', id: message.id, result: {} }
        },
      ),
    )

    const connected = setup.clients[0]
    if (!connected || connected.type !== 'connected') throw new Error('expected connected client')
    clientsToClean.push(connected)

    // Seed startup tools AND appState.mcp.tools exactly as print() does at launch.
    let state = getDefaultAppState()
    state = {
      ...state,
      toolPermissionContext: {
        ...state.toolPermissionContext,
        alwaysDenyRules: { session: ['mcp__rea__denied_tool'] },
      },
      mcp: {
        ...state.mcp,
        clients: [connected],
        tools: [...setup.tools],
      },
    }

    let refreshedToolsAfterNotification: Tools = []
    let refreshedDiscoverDesc = ''

    const querySpy = spyOn(queryModule, 'query').mockImplementation(async function* (params: QueryParams) {
      expect(params.toolUseContext.options.refreshTools).toBeTypeOf('function')
      const beforeNames = params.toolUseContext.options.tools.map(t => t.name)
      expect(beforeNames).toContain('mcp__rea__discover_tools')
      expect(beforeNames).toContain('mcp__rea__hot_to_remove')
      expect(beforeNames).not.toContain('mcp__rea__binary_overview')

      // Simulate server emitting tools/prompts/resources list_changed mid-query.
      phase = 2
      connected.client.transport?.onmessage?.({
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed',
      } as JSONRPCMessage)
      connected.client.transport?.onmessage?.({
        jsonrpc: '2.0',
        method: 'notifications/prompts/list_changed',
      } as JSONRPCMessage)
      connected.client.transport?.onmessage?.({
        jsonrpc: '2.0',
        method: 'notifications/resources/list_changed',
      } as JSONRPCMessage)

      const { waitForPendingMcpToolRefreshes } = await import('../services/mcp/listChanged.js')
      await waitForPendingMcpToolRefreshes([connected])
      await Bun.sleep(20)

      refreshedToolsAfterNotification = params.toolUseContext.options.refreshTools!()
      const discoverTool = refreshedToolsAfterNotification.find(t => t.name === 'mcp__rea__discover_tools')
      refreshedDiscoverDesc = discoverTool ? await discoverTool.description({} as never, {} as never) : ''

      // Remove client from state and verify a stale late notification cannot resurrect tools.
      state = {
        ...state,
        mcp: {
          ...state.mcp,
          clients: [],
          tools: [],
        },
      }
      connected.client.transport?.onmessage?.({
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed',
      } as JSONRPCMessage)
      await waitForPendingMcpToolRefreshes([connected])

      yield createAssistantMessage({ content: 'ok' })
      return { reason: 'completed' } as never
    })

    const input = new Stream<string>()
    const output = __runHeadlessStreamingForTests(
      new StructuredIO(input),
      [connected],
      [],
      [...setup.tools] as Tool[],
      [],
      (async (_tool, toolInput) => ({ behavior: 'allow', updatedInput: toolInput })) as never,
      {},
      () => state,
      update => {
        state = update(state)
      },
      [],
      { outputFormat: 'stream-json', systemPrompt: 'fixture', userSpecifiedModel: 'claude-sonnet-4-5' } as never,
    )

    try {
      input.enqueue(JSON.stringify({ type: 'user', message: { role: 'user', content: 'run' } }) + '\n')
      input.done()
      let resultEvent: unknown
      for await (const msg of output) {
        if ((msg as { type?: string }).type === 'result') {
          resultEvent = msg
          break
        }
      }
      expect(resultEvent).toMatchObject({ type: 'result', is_error: false })

      const refreshedNames = refreshedToolsAfterNotification.map(t => t.name)
      expect(refreshedNames).toContain('mcp__rea__binary_overview')
      expect(refreshedNames).toContain('mcp__rea__discover_tools')
      expect(refreshedNames).not.toContain('mcp__rea__hot_to_remove')
      expect(refreshedNames).not.toContain('mcp__rea__denied_tool')
      expect(refreshedDiscoverDesc).toBe('v2')

      // Prompts and resources list_changed also updated AppState.
      expect(state.mcp.commands.some(c => c.name.includes('fresh_prompt'))).toBe(true)
      expect(state.mcp.resources.rea?.[0]?.name).toBe('fresh_resource')

      // Stale client notification after removal did not resurrect tools.
      expect(state.mcp.tools).toEqual([])
    } finally {
      await output.return?.(undefined)
      querySpy.mockRestore()
    }
  })

  test('refreshes tools for dynamically added MCP servers via mcp_set_servers on tools/list_changed', async () => {
    let phase = 1
    const setup = await runWithCwdOverride(home, () =>
      mcpClient.setupSdkMcpClients(
        { dyn: { type: 'sdk', name: 'dyn' } },
        async (_name, message: JSONRPCMessage) => {
          if (!('method' in message) || !('id' in message)) return message
          if (message.method === 'initialize') {
            return {
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: { listChanged: true } },
                serverInfo: { name: 'dyn', version: '1.0.0' },
              },
            }
          }
          if (message.method === 'tools/list') {
            return {
              jsonrpc: '2.0',
              id: message.id,
              result: {
                tools:
                  phase === 1
                    ? [{ name: 'discover_tools', inputSchema: { type: 'object' } }]
                    : [
                        { name: 'discover_tools', inputSchema: { type: 'object' } },
                        { name: 'dynamic_cold_tool', inputSchema: { type: 'object' } },
                      ],
              },
            }
          }
          return { jsonrpc: '2.0', id: message.id, result: {} }
        },
      ),
    )

    const connected = setup.clients[0]
    if (!connected || connected.type !== 'connected') throw new Error('expected connected dyn client')
    clientsToClean.push(connected)

    const connectSpy = spyOn(mcpClient, 'connectToServer').mockResolvedValue(connected)
    let state = getDefaultAppState()
    let refreshedToolNames: string[] = []

    const querySpy = spyOn(queryModule, 'query').mockImplementation(async function* (params: QueryParams) {
      phase = 2
      connected.client.transport?.onmessage?.({
        jsonrpc: '2.0',
        method: 'notifications/tools/list_changed',
      } as JSONRPCMessage)
      const { waitForPendingMcpToolRefreshes } = await import('../services/mcp/listChanged.js')
      await waitForPendingMcpToolRefreshes([connected])
      refreshedToolNames = params.toolUseContext.options.refreshTools!().map(t => t.name)
      yield createAssistantMessage({ content: 'ok' })
      return { reason: 'completed' } as never
    })

    const input = new Stream<string>()
    const output = __runHeadlessStreamingForTests(
      new StructuredIO(input),
      [],
      [],
      [],
      [],
      (async (_tool, toolInput) => ({ behavior: 'allow', updatedInput: toolInput })) as never,
      {},
      () => state,
      update => {
        state = update(state)
      },
      [],
      { outputFormat: 'stream-json', systemPrompt: 'fixture', userSpecifiedModel: 'claude-sonnet-4-5' } as never,
    )

    const iterator = output[Symbol.asyncIterator]()
    const nextOfType = async (type: string) => {
      while (true) {
        const next = await iterator.next()
        if (next.done) throw new Error(`Stream ended before ${type}`)
        if ((next.value as { type?: string }).type === type) return next.value
      }
    }

    try {
      input.enqueue(
        JSON.stringify({
          type: 'control_request',
          request_id: 'req_set_dyn',
          request: {
            subtype: 'mcp_set_servers',
            servers: { dyn: { type: 'http', url: 'http://127.0.0.1:1/dyn' } },
          },
        }) + '\n',
      )
      await nextOfType('control_response')

      input.enqueue(JSON.stringify({ type: 'user', message: { role: 'user', content: 'run dyn' } }) + '\n')
      input.done()
      await nextOfType('result')

      expect(refreshedToolNames).toContain('mcp__dyn__discover_tools')
      expect(refreshedToolNames).toContain('mcp__dyn__dynamic_cold_tool')
    } finally {
      await iterator.return?.(undefined)
      querySpy.mockRestore()
      connectSpy.mockRestore()
    }
  })

  test('real CLI -p subprocess refreshes dynamic stdio MCP hot-cold catalog on the very next turn', async () => {
    const repoRoot = join(import.meta.dir, '../..')
    const sandbox = createQualityGateSandbox({
      label: 'mcp-list-changed-cli-e2e',
      seedProviders: false,
      source: { PATH: originalEnv.PATH, SHELL: originalEnv.SHELL, SYSTEMROOT: originalEnv.SYSTEMROOT },
    })
    const workDir = join(sandbox.home, 'project')
    mkdirSync(workDir, { recursive: true })

    // Real local stdio MCP server emulating REA hot-cold catalog + delayed tools/list.
    const mockMcpScript = join(workDir, 'mock-rea-mcp.ts')
    writeFileSync(
      mockMcpScript,
      `
import { createInterface } from 'node:readline'
const hotTools = [
  { name: 'discover_tools', description: 'Load cold tools', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'hot_1', description: 'Hot 1', inputSchema: { type: 'object', properties: {} } },
  { name: 'hot_2', description: 'Hot 2', inputSchema: { type: 'object', properties: {} } },
  { name: 'hot_3', description: 'Hot 3', inputSchema: { type: 'object', properties: {} } },
  { name: 'hot_4', description: 'Hot 4', inputSchema: { type: 'object', properties: {} } },
]
const coldTool = {
  name: 'binary_overview',
  description: 'Inspect binary overview',
  inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
}
let tools = [...hotTools]
const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\\n')
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', async line => {
  const trimmed = line.trim()
  if (!trimmed) return
  const msg = JSON.parse(trimmed)
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'mock-rea-mcp', version: '1.0.0' },
      },
    })
    return
  }
  if (msg.method === 'tools/list') {
    if (tools.length > hotTools.length) await new Promise(r => setTimeout(r, 40))
    send({ jsonrpc: '2.0', id: msg.id, result: { tools } })
    return
  }
  if (msg.method === 'tools/call') {
    if (msg.params?.name === 'discover_tools') {
      tools = [...hotTools, coldTool]
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'loaded:binary_overview' }] } })
      return
    }
    if (msg.params?.name === 'binary_overview') {
      const target = String(msg.params?.arguments?.target ?? 'unknown')
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'BINARY_OVERVIEW_OK:' + target }] } })
      return
    }
  }
})
`,
    )

    const mcpConfigPath = join(workDir, 'mcp.json')
    writeFileSync(
      mcpConfigPath,
      JSON.stringify({
        mcpServers: {
          rea: {
            command: process.execPath,
            args: ['run', mockMcpScript],
          },
        },
      }),
    )

    const turnReaTools: string[][] = []
    let turn = 0
    const upstream = startMockLlmServer(request => {
      const toolNames = (request.tools ?? []).map(t => t.name)
      if (toolNames.length === 0) {
        return { kind: 'message', content: [{ type: 'text', text: 'aux' }], stopReason: 'end_turn' }
      }
      turn++
      const reaTools = toolNames.filter(n => n.startsWith('mcp__rea__')).sort()
      turnReaTools.push(reaTools)

      if (turn === 1) {
        return {
          kind: 'message',
          stopReason: 'tool_use',
          content: [{ type: 'tool_use', id: 'discover_1', name: 'mcp__rea__discover_tools', input: { query: 'binary' } }],
        }
      }
      if (turn === 2) {
        if (!reaTools.includes('mcp__rea__binary_overview')) {
          return {
            kind: 'message',
            stopReason: 'end_turn',
            content: [{ type: 'text', text: `MISSING_TOOL:${JSON.stringify(reaTools)}` }],
          }
        }
        return {
          kind: 'message',
          stopReason: 'tool_use',
          content: [{ type: 'tool_use', id: 'overview_2', name: 'mcp__rea__binary_overview', input: { target: 'app.bin' } }],
        }
      }
      const hasOverviewOutput = JSON.stringify(request.messages).includes('BINARY_OVERVIEW_OK:app.bin')
      return {
        kind: 'message',
        stopReason: 'end_turn',
        content: [{ type: 'text', text: hasOverviewOutput ? 'E2E_PASS:BINARY_OVERVIEW_OK:app.bin' : 'E2E_FAIL' }],
      }
    })

    const child = Bun.spawn(
      [
        process.execPath,
        '--no-env-file',
        '--preload',
        join(repoRoot, 'preload.ts'),
        join(repoRoot, 'src/entrypoints/cli.tsx'),
        '--print',
        '--model',
        'mock-model',
        '--permission-mode',
        'bypassPermissions',
        '--mcp-config',
        mcpConfigPath,
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
      ],
      {
        cwd: workDir,
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        env: {
          ...sandbox.env,
          CALLER_DIR: workDir,
          CC_HAHA_SKIP_DOTENV: '1',
          ANTHROPIC_BASE_URL: upstream.url,
          ANTHROPIC_API_KEY: 'mock-api-key',
          ENABLE_TOOL_SEARCH: 'false',
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
          DISABLE_AUTOUPDATER: '1',
          CI: '1',
        },
      },
    )

    const outputPromise = Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])
    const timeout = setTimeout(() => child.kill(), 30_000)

    try {
      child.stdin.write(`${JSON.stringify({ type: 'user', message: { role: 'user', content: 'Run discover_tools then binary_overview' } })}\n`)
      child.stdin.end()
      const [stdout, stderr] = await outputPromise
      const code = await child.exited
      expect(code, stderr).toBe(0)

      const events = stdout
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line) as { type?: string; result?: string })
      const resultEvent = events.find(e => e.type === 'result')
      expect(resultEvent?.result).toContain('E2E_PASS:BINARY_OVERVIEW_OK:app.bin')

      expect(turnReaTools).toHaveLength(3)
      expect(turnReaTools[0]).toEqual([
        'mcp__rea__discover_tools',
        'mcp__rea__hot_1',
        'mcp__rea__hot_2',
        'mcp__rea__hot_3',
        'mcp__rea__hot_4',
      ])
      expect(turnReaTools[1]).toEqual([
        'mcp__rea__binary_overview',
        'mcp__rea__discover_tools',
        'mcp__rea__hot_1',
        'mcp__rea__hot_2',
        'mcp__rea__hot_3',
        'mcp__rea__hot_4',
      ])
    } finally {
      clearTimeout(timeout)
      child.kill()
      await child.exited
      await outputPromise
      await upstream.stop()
      const mutations = sandbox.detectUserStateMutations()
      sandbox.cleanup()
      expect(mutations).toEqual([])
    }
  }, 30_000)
})
