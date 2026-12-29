import '../../preload.ts'
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'
import type { QueryDeps } from '../query/deps.js'
import type { ConnectedMCPServer } from '../services/mcp/types.js'
import type { Tool, ToolUseContext, Tools } from '../Tool.js'
import { runWithCwdOverride } from '../utils/cwd.js'

const suiteHome = mkdtempSync(join(tmpdir(), 'query-mcp-dynamic-home-'))
const originalEnv = { ...process.env }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(
    suiteHome,
    {
      CLAUDE_CODE_SIMPLE: '1',
      ANTHROPIC_API_KEY: 'fixture-query-mcp-key',
    },
    originalEnv,
  ),
)

const { getGlobalClaudeFile } = await import('../utils/env.js')
const previousGlobalFileCache = getGlobalClaudeFile.cache
getGlobalClaudeFile.cache = new Map()

const queryModule = await import('../query.js')
const { query } = queryModule
const { QueryEngine } = await import('../QueryEngine.js')
const { fetchToolsForClient, setupSdkMcpClients } = await import('../services/mcp/client.js')
const { registerMcpListChangedHandlers } = await import('../services/mcp/listChanged.js')
const { getDefaultAppState } = await import('../state/AppStateStore.js')
const { createAssistantMessage, createUserMessage } = await import('../utils/messages.js')
const { asSystemPrompt } = await import('../utils/systemPromptType.js')
const { ToolSearchTool } = await import('../tools/ToolSearchTool/ToolSearchTool.js')
const growthbook = await import('../services/analytics/growthbook.js')

let tempDir: string
const clientsToClean: ConnectedMCPServer[] = []

function makeDeps(
  callModel: QueryDeps['callModel'],
): QueryDeps {
  return {
    callModel,
    microcompact: async messages => ({ messages }),
    autocompact: async () => ({ compactionResult: null }),
    uuid: () => `uuid-${Math.random().toString(36).slice(2, 10)}` as never,
  }
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'query-mcp-dynamic-'))
  fetchToolsForClient.cache.clear()
})

afterEach(async () => {
  await Promise.all(clientsToClean.splice(0).map(client => client.cleanup().catch(() => {})))
  fetchToolsForClient.cache.clear()
  rmSync(tempDir, { recursive: true, force: true })
})

afterAll(() => {
  getGlobalClaudeFile.cache = previousGlobalFileCache
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  rmSync(suiteHome, { recursive: true, force: true })
})

describe('query() mid-turn MCP tools/list_changed refresh', () => {
  test('awaits delayed async tools/list refresh triggered by discover_tools before turn 2 callModel', async () => {
    let loadedBinaryOverview = false
    const setup = await runWithCwdOverride(tempDir, () =>
      setupSdkMcpClients(
        { rea: { type: 'sdk', name: 'rea' } },
        async (_name, message: JSONRPCMessage) => {
          if (!('method' in message) || !('id' in message)) return message
          if (message.method === 'initialize') {
            return {
              jsonrpc: '2.0',
              id: message.id,
              result: {
                protocolVersion: '2024-11-05',
                capabilities: { tools: { listChanged: true } },
                serverInfo: { name: 'mock-rea', version: '1.0.0' },
              },
            }
          }
          if (message.method === 'tools/list') {
            // Intentional async delay to expose any missing await before turn 2.
            if (loadedBinaryOverview) await Bun.sleep(45)
            const tools = [
              {
                name: 'discover_tools',
                description: 'Load cold tools',
                inputSchema: { type: 'object', properties: {} },
              },
              ...(loadedBinaryOverview
                ? [{
                    name: 'binary_overview',
                    description: 'Inspect binary',
                    inputSchema: { type: 'object', properties: { target: { type: 'string' } } },
                  }]
                : []),
            ]
            return { jsonrpc: '2.0', id: message.id, result: { tools } }
          }
          if (message.method === 'tools/call') {
            const params = message.params as { name?: string; arguments?: Record<string, unknown> }
            if (params.name === 'discover_tools') {
              loadedBinaryOverview = true
              // Emit tools/list_changed just before returning CallToolResult (MCP spec flow).
              const connected = setup.clients[0]
              if (connected?.type === 'connected') {
                connected.client.transport?.onmessage?.({
                  jsonrpc: '2.0',
                  method: 'notifications/tools/list_changed',
                } as JSONRPCMessage)
              }
              return {
                jsonrpc: '2.0',
                id: message.id,
                result: { content: [{ type: 'text', text: 'loaded binary_overview' }] },
              }
            }
            if (params.name === 'binary_overview') {
              return {
                jsonrpc: '2.0',
                id: message.id,
                result: { content: [{ type: 'text', text: `overview:${String(params.arguments?.target ?? '')}` }] },
              }
            }
          }
          return { jsonrpc: '2.0', id: message.id, result: {} }
        },
      ),
    )

    const client = setup.clients[0]
    if (!client || client.type !== 'connected') throw new Error('expected connected mock MCP client')
    clientsToClean.push(client)

    let appState = getDefaultAppState()
    appState = {
      ...appState,
      mcp: {
        ...appState.mcp,
        clients: [client],
        tools: setup.tools,
      },
    }

    registerMcpListChangedHandlers([client], {
      onToolsChanged: (_connected, newTools) => {
        appState = {
          ...appState,
          mcp: {
            ...appState.mcp,
            tools: newTools,
          },
        }
      },
    })

    const turnToolNames: string[][] = []
    let binaryOverviewResult = ''
    let turn = 0

    const deps = makeDeps(async function* (callParams) {
      turn++
      const names = callParams.tools.map(t => t.name)
      turnToolNames.push(names)

      if (turn === 1) {
        yield createAssistantMessage({
          content: [
            { type: 'tool_use', id: 'tu_discover', name: 'mcp__rea__discover_tools', input: {} },
          ],
        })
        return
      }
      if (turn === 2) {
        expect(names).toContain('mcp__rea__binary_overview')
        yield createAssistantMessage({
          content: [
            {
              type: 'tool_use',
              id: 'tu_overview',
              name: 'mcp__rea__binary_overview',
              input: { target: 'firmware.elf' },
            },
          ],
        })
        return
      }
      const userJson = JSON.stringify(callParams.messages)
      binaryOverviewResult = userJson
      yield createAssistantMessage({ content: 'done' })
    })

    const toolUseContext: ToolUseContext = {
      abortController: new AbortController(),
      options: {
        commands: [],
        tools: appState.mcp.tools,
        refreshTools: () => appState.mcp.tools,
        debug: false,
        verbose: false,
        mainLoopModel: 'claude-sonnet-4-5',
        thinkingConfig: { type: 'disabled' },
        mcpClients: [client],
        mcpResources: {},
        isNonInteractiveSession: true,
        agentDefinitions: { activeAgents: [], allAgents: [] },
      },
      getAppState: () => appState,
      setAppState: updater => {
        appState = updater(appState)
      },
      messages: [],
      readFileState: new Map() as never,
      setInProgressToolUseIDs: () => {},
      setResponseLength: () => {},
    }

    const yielded: unknown[] = []
    for await (const event of query({
      messages: [createUserMessage({ content: 'Discover and inspect firmware.elf' })],
      systemPrompt: asSystemPrompt(['test']),
      userContext: {},
      systemContext: {},
      canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
      toolUseContext,
      querySource: 'sdk',
      deps,
    })) {
      yielded.push(event)
    }

    expect(turnToolNames).toEqual([
      ['mcp__rea__discover_tools'],
      ['mcp__rea__discover_tools', 'mcp__rea__binary_overview'],
      ['mcp__rea__discover_tools', 'mcp__rea__binary_overview'],
    ])
    expect(binaryOverviewResult).toContain('overview:firmware.elf')
    expect(yielded.length).toBeGreaterThan(0)
  })

  test('refreshes tools before getAttachmentMessages so deferred_tools_delta announces newly added tools on turn 2', async () => {
    const prevSimple = process.env.CLAUDE_CODE_SIMPLE
    const prevEnableToolSearch = process.env.ENABLE_TOOL_SEARCH
    delete process.env.CLAUDE_CODE_SIMPLE
    process.env.ENABLE_TOOL_SEARCH = 'true'
    const featureSpy = spyOn(growthbook, 'getFeatureValue_CACHED_MAY_BE_STALE').mockImplementation(
      ((key: string, defaultValue: unknown) =>
        key === 'tengu_glacier_2xr' ? true : defaultValue) as typeof growthbook.getFeatureValue_CACHED_MAY_BE_STALE,
    )

    try {
      let loadedColdTool = false
      const setup = await runWithCwdOverride(tempDir, () =>
        setupSdkMcpClients(
          { rea: { type: 'sdk', name: 'rea' } },
          async (_name, message: JSONRPCMessage) => {
            if (!('method' in message) || !('id' in message)) return message
            if (message.method === 'initialize') {
              return {
                jsonrpc: '2.0',
                id: message.id,
                result: {
                  protocolVersion: '2024-11-05',
                  capabilities: { tools: { listChanged: true } },
                  serverInfo: { name: 'mock-rea', version: '1.0.0' },
                },
              }
            }
            if (message.method === 'tools/list') {
              if (loadedColdTool) await Bun.sleep(25)
              return {
                jsonrpc: '2.0',
                id: message.id,
                result: {
                  tools: [
                    { name: 'discover_tools', inputSchema: { type: 'object', properties: {} } },
                    ...(loadedColdTool
                      ? [{ name: 'binary_overview', inputSchema: { type: 'object', properties: {} } }]
                      : []),
                  ],
                },
              }
            }
            if (message.method === 'tools/call') {
              loadedColdTool = true
              const connected = setup.clients[0]
              if (connected?.type === 'connected') {
                connected.client.transport?.onmessage?.({
                  jsonrpc: '2.0',
                  method: 'notifications/tools/list_changed',
                } as JSONRPCMessage)
              }
              return {
                jsonrpc: '2.0',
                id: message.id,
                result: { content: [{ type: 'text', text: 'loaded' }] },
              }
            }
            return { jsonrpc: '2.0', id: message.id, result: {} }
          },
        ),
      )

      const client = setup.clients[0]
      if (!client || client.type !== 'connected') throw new Error('expected connected client')
      clientsToClean.push(client)

      let appState = getDefaultAppState()
      appState = {
        ...appState,
        mcp: { ...appState.mcp, clients: [client], tools: setup.tools },
      }
      registerMcpListChangedHandlers([client], {
        onToolsChanged: (_c, newTools) => {
          appState = { ...appState, mcp: { ...appState.mcp, tools: newTools } }
        },
      })

      let turn = 0
      let turn2Messages: unknown[] = []
      const deps = makeDeps(async function* (callParams) {
        turn++
        if (turn === 1) {
          yield createAssistantMessage({
            content: [{ type: 'tool_use', id: 'tu_1', name: 'mcp__rea__discover_tools', input: {} }],
          })
          return
        }
        turn2Messages = callParams.messages
        yield createAssistantMessage({ content: 'done' })
      })

      const buildTools = (): Tools => [ToolSearchTool, ...appState.mcp.tools]
      const toolUseContext: ToolUseContext = {
        abortController: new AbortController(),
        options: {
          commands: [],
          tools: buildTools(),
          refreshTools: buildTools,
          debug: false,
          verbose: false,
          mainLoopModel: 'claude-sonnet-4-5',
          thinkingConfig: { type: 'disabled' },
          mcpClients: [client],
          mcpResources: {},
          isNonInteractiveSession: true,
          agentDefinitions: { activeAgents: [], allAgents: [] },
        },
        getAppState: () => appState,
        setAppState: updater => {
          appState = updater(appState)
        },
        messages: [],
        readFileState: new Map() as never,
        setInProgressToolUseIDs: () => {},
        setResponseLength: () => {},
      }

      for await (const _event of query({
        messages: [createUserMessage({ content: 'discover' })],
        systemPrompt: asSystemPrompt(['test']),
        userContext: {},
        systemContext: {},
        canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
        toolUseContext,
        querySource: 'sdk',
        deps,
      })) {
        // drain
      }

      const deltaAttachment = (turn2Messages as Array<{ type?: string; attachment?: { type?: string; addedNames?: string[] } }>).find(
        m => m.type === 'attachment' && m.attachment?.type === 'deferred_tools_delta',
      )
      expect(deltaAttachment?.attachment?.addedNames).toContain('mcp__rea__binary_overview')
    } finally {
      featureSpy.mockRestore()
      if (prevSimple === undefined) delete process.env.CLAUDE_CODE_SIMPLE
      else process.env.CLAUDE_CODE_SIMPLE = prevSimple
      if (prevEnableToolSearch === undefined) delete process.env.ENABLE_TOOL_SEARCH
      else process.env.ENABLE_TOOL_SEARCH = prevEnableToolSearch
    }
  })

  test('QueryEngine forwards refreshTools into query() and preserves requiredComputerUse filtering', async () => {
    const cuTool = { name: 'mcp__computer-use__click', isReadOnly: () => true } as Tool
    const otherTool = { name: 'mcp__rea__binary_overview', isReadOnly: () => true } as Tool
    let currentTools: Tools = [cuTool]
    let state = getDefaultAppState()

    let observedRefresh: (() => Tools) | undefined
    const querySpy = spyOn(queryModule, 'query').mockImplementation(async function* (params) {
      observedRefresh = params.toolUseContext.options.refreshTools
      yield createAssistantMessage({ content: 'ok' })
      return { reason: 'completed' } as never
    })

    try {
      const engine = new QueryEngine({
        cwd: tempDir,
        tools: currentTools,
        refreshTools: () => currentTools,
        commands: [],
        mcpClients: [],
        agents: [],
        canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
        getAppState: () => state,
        setAppState: updater => {
          state = updater(state)
        },
        readFileCache: new Map() as never,
        customSystemPrompt: 'fixture',
        userSpecifiedModel: 'claude-sonnet-4-5',
        requiredComputerUse: { unavailableMessage: 'unavailable' },
      })

      for await (const _event of engine.submitMessage('click')) {
        // drain
      }

      expect(observedRefresh).toBeTypeOf('function')
      currentTools = [cuTool, otherTool]
      expect(observedRefresh!().map(t => t.name)).toEqual(['mcp__computer-use__click'])

      // Without requiredComputerUse, refreshTools returns the full refreshed tool pool.
      observedRefresh = undefined
      const unrestrictedEngine = new QueryEngine({
        cwd: tempDir,
        tools: [cuTool],
        refreshTools: () => currentTools,
        commands: [],
        mcpClients: [],
        agents: [],
        canUseTool: async (_tool, input) => ({ behavior: 'allow', updatedInput: input }),
        getAppState: () => state,
        setAppState: updater => {
          state = updater(state)
        },
        readFileCache: new Map() as never,
        customSystemPrompt: 'fixture',
        userSpecifiedModel: 'claude-sonnet-4-5',
      })

      for await (const _event of unrestrictedEngine.submitMessage('run')) {
        // drain
      }
      expect(observedRefresh).toBeTypeOf('function')
      expect(observedRefresh!().map(t => t.name)).toEqual([
        'mcp__computer-use__click',
        'mcp__rea__binary_overview',
      ])
    } finally {
      querySpy.mockRestore()
    }
  })
})
