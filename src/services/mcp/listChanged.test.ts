import '../../../preload.ts'
import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import {
  PromptListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import type { Command } from '../../commands.js'
import type { Tool } from '../../Tool.js'
import { runWithCwdOverride } from '../../utils/cwd.js'

const suiteHome = mkdtempSync(join(tmpdir(), 'mcp-list-changed-home-'))
const originalEnv = { ...process.env }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(suiteHome, { ANTHROPIC_API_KEY: 'fixture-key' }, originalEnv),
)

const { getGlobalClaudeFile } = await import('../../utils/env.js')
const previousGlobalFileCache = getGlobalClaudeFile.cache
getGlobalClaudeFile.cache = new Map()

const {
  fetchCommandsForClient,
  fetchResourcesForClient,
  fetchToolsForClient,
  refreshToolsForClient,
  setupSdkMcpClients,
} = await import('./client.js')
const mcpConfig = await import('./config.js')
const {
  registerMcpListChangedHandlers,
  waitForPendingMcpToolRefreshes,
} = await import('./listChanged.js')
import type { ConnectedMCPServer, ServerResource } from './types.js'

type MockToolDef = {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
}

type FixtureServer = {
  client: ConnectedMCPServer
  setTools: (tools: MockToolDef[]) => void
  setPrompts: (prompts: Array<{ name: string; description?: string }>) => void
  setResources: (resources: Array<{ name: string; uri: string }>) => void
  setFailToolsList: (fail: boolean | Error) => void
  setToolsListHook: (hook: (() => Promise<void>) | null) => void
  emitNotification: (method: string) => void
  methodCalls: string[]
}

let tempDir: string
const fixtures: ConnectedMCPServer[] = []

async function createSdkFixture(options?: {
  serverName?: string
  capabilities?: Record<string, unknown>
  initialTools?: MockToolDef[]
  projectDir?: string
}): Promise<FixtureServer> {
  const serverName = options?.serverName ?? 'rea'
  let currentTools: MockToolDef[] = options?.initialTools ?? [
    { name: 'discover_tools', description: 'Discover tools', inputSchema: { type: 'object' } },
  ]
  let currentPrompts = [{ name: 'prompt_v1', description: 'v1' }]
  let currentResources = [{ name: 'res_v1', uri: 'rea://v1' }]
  let failToolsList: boolean | Error = false
  let toolsListHook: (() => Promise<void>) | null = null
  const methodCalls: string[] = []

  const capabilities = options?.capabilities ?? {
    tools: { listChanged: true },
    prompts: { listChanged: true },
    resources: { listChanged: true },
  }

  const setup = await runWithCwdOverride(options?.projectDir ?? tempDir, () =>
    setupSdkMcpClients(
      { [serverName]: { type: 'sdk', name: serverName } },
      async (_name, message: JSONRPCMessage) => {
        if (!('method' in message) || !('id' in message)) return message
        methodCalls.push(message.method)
        if (message.method === 'initialize') {
          return {
            jsonrpc: '2.0',
            id: message.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities,
              serverInfo: { name: serverName, version: '1.0.0' },
            },
          }
        }
        if (message.method === 'tools/list') {
          if (toolsListHook) await toolsListHook()
          if (failToolsList) {
            return {
              jsonrpc: '2.0',
              id: message.id,
              error: {
                code: -32000,
                message: failToolsList instanceof Error ? failToolsList.message : 'transient tools/list error',
              },
            }
          }
          return {
            jsonrpc: '2.0',
            id: message.id,
            result: { tools: currentTools },
          }
        }
        if (message.method === 'prompts/list') {
          return {
            jsonrpc: '2.0',
            id: message.id,
            result: { prompts: currentPrompts },
          }
        }
        if (message.method === 'resources/list') {
          return {
            jsonrpc: '2.0',
            id: message.id,
            result: { resources: currentResources },
          }
        }
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {},
        }
      },
    ),
  )

  const client = setup.clients[0]
  if (!client || client.type !== 'connected') {
    throw new Error(`Expected connected fixture client, got ${JSON.stringify(client)}`)
  }
  fixtures.push(client)

  return {
    client,
    methodCalls,
    setTools: next => {
      currentTools = next
    },
    setPrompts: next => {
      currentPrompts = next
    },
    setResources: next => {
      currentResources = next
    },
    setFailToolsList: next => {
      failToolsList = next
    },
    setToolsListHook: next => {
      toolsListHook = next
    },
    emitNotification: method => {
      client.client.transport?.onmessage?.({
        jsonrpc: '2.0',
        method,
      } as JSONRPCMessage)
    },
  }
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'mcp-list-changed-'))
  fetchToolsForClient.cache.clear()
  fetchCommandsForClient.cache.clear()
  fetchResourcesForClient.cache.clear()
})

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(client => client.cleanup().catch(() => {})))
  fetchToolsForClient.cache.clear()
  fetchCommandsForClient.cache.clear()
  fetchResourcesForClient.cache.clear()
  rmSync(tempDir, { recursive: true, force: true })
})

afterAll(() => {
  getGlobalClaudeFile.cache = previousGlobalFileCache
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  rmSync(suiteHome, { recursive: true, force: true })
})

describe('MCP list_changed notifications and refresh coordination', () => {
  test('refreshes cache and delivers added, removed, and updated tools on tools/list_changed', async () => {
    const fixture = await createSdkFixture({
      initialTools: [
        { name: 'discover_tools', description: 'Discover v1', inputSchema: { type: 'object' } },
        { name: 'stale_hot', description: 'Will be removed', inputSchema: { type: 'object' } },
      ],
    })
    const updates: Tool[][] = []
    registerMcpListChangedHandlers([fixture.client], {
      onToolsChanged: (_client, tools) => {
        updates.push(tools)
      },
    })

    const initialListCalls = fixture.methodCalls.filter(m => m === 'tools/list').length
    const before = await fetchToolsForClient(fixture.client)
    expect(before.map(t => t.name)).toEqual(['mcp__rea__discover_tools', 'mcp__rea__stale_hot'])

    fixture.setTools([
      { name: 'discover_tools', description: 'Discover v2', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
      { name: 'binary_overview', description: 'Inspect binary', inputSchema: { type: 'object' } },
    ])
    fixture.emitNotification('notifications/tools/list_changed')

    await waitForPendingMcpToolRefreshes([fixture.client])

    expect(updates).toHaveLength(1)
    expect(updates[0]!.map(t => t.name)).toEqual(['mcp__rea__discover_tools', 'mcp__rea__binary_overview'])
    expect(await updates[0]![0]!.description({} as never, {} as never)).toBe('Discover v2')

    // Cache must be updated atomically so fetchToolsForClient does not issue a duplicate RPC.
    const after = await fetchToolsForClient(fixture.client)
    expect(after.map(t => t.name)).toEqual(['mcp__rea__discover_tools', 'mcp__rea__binary_overview'])
    expect(fixture.methodCalls.filter(m => m === 'tools/list')).toHaveLength(initialListCalls + 1)
  })

  test('preserves previous cached tools and does not overwrite state when tools/list fails transiently', async () => {
    const fixture = await createSdkFixture({
      initialTools: [
        { name: 'discover_tools', description: 'Discover', inputSchema: { type: 'object' } },
      ],
    })
    const updates: Tool[][] = []
    registerMcpListChangedHandlers([fixture.client], {
      onToolsChanged: (_client, tools) => {
        updates.push(tools)
      },
    })

    const before = await fetchToolsForClient(fixture.client)
    expect(before.map(t => t.name)).toEqual(['mcp__rea__discover_tools'])

    fixture.setFailToolsList(new Error('temporary RPC error'))
    fixture.emitNotification('notifications/tools/list_changed')
    await waitForPendingMcpToolRefreshes([fixture.client])

    expect(updates).toHaveLength(0)
    const afterFailure = await fetchToolsForClient(fixture.client)
    expect(afterFailure).toBe(before)

    // Subsequent notification recovers cleanly once server succeeds again.
    fixture.setFailToolsList(false)
    fixture.setTools([
      { name: 'discover_tools', description: 'Discover', inputSchema: { type: 'object' } },
      { name: 'binary_overview', description: 'Inspect binary', inputSchema: { type: 'object' } },
    ])
    fixture.emitNotification('notifications/tools/list_changed')
    await waitForPendingMcpToolRefreshes([fixture.client])

    expect(updates).toHaveLength(1)
    expect(updates[0]!.map(t => t.name)).toEqual(['mcp__rea__discover_tools', 'mcp__rea__binary_overview'])
  })

  test('coalesces bursty tools/list_changed notifications and waits for the final catalog', async () => {
    const fixture = await createSdkFixture()
    const updates: string[][] = []
    registerMcpListChangedHandlers([fixture.client], {
      onToolsChanged: (_client, tools) => {
        updates.push(tools.map(t => t.name))
      },
    })

    let releaseFirst!: () => void
    let firstStarted!: () => void
    const firstStartedPromise = new Promise<void>(resolve => {
      firstStarted = resolve
    })
    let callNum = 0
    fixture.setToolsListHook(async () => {
      callNum++
      if (callNum === 1) {
        firstStarted()
        await new Promise<void>(resolve => {
          releaseFirst = resolve
        })
      }
    })

    fixture.setTools([
      { name: 'discover_tools', inputSchema: { type: 'object' } },
      { name: 'tool_v2', inputSchema: { type: 'object' } },
    ])
    fixture.emitNotification('notifications/tools/list_changed')
    await firstStartedPromise

    // Emit two more notifications while the first tools/list is still in flight.
    fixture.setTools([
      { name: 'discover_tools', inputSchema: { type: 'object' } },
      { name: 'tool_v2', inputSchema: { type: 'object' } },
      { name: 'tool_v3', inputSchema: { type: 'object' } },
    ])
    fixture.emitNotification('notifications/tools/list_changed')
    fixture.emitNotification('notifications/tools/list_changed')

    const waitPromise = waitForPendingMcpToolRefreshes([fixture.client])
    releaseFirst()
    await waitPromise

    // Coalesced into 2 sequential tools/list calls (not 3 racing ones) and latest state wins.
    expect(callNum).toBe(2)
    expect(updates.at(-1)).toEqual([
      'mcp__rea__discover_tools',
      'mcp__rea__tool_v2',
      'mcp__rea__tool_v3',
    ])
  })

  test('handles tools/list_changed when server omits listChanged flag but respects explicit listChanged: false', async () => {
    const omittedCap = await createSdkFixture({
      serverName: 'omitted',
      capabilities: { tools: {} },
    })
    const optedOut = await createSdkFixture({
      serverName: 'opted-out',
      capabilities: { tools: { listChanged: false } },
    })

    const spyOptedOut = spyOn(optedOut.client.client, 'setNotificationHandler')
    const received: string[] = []
    registerMcpListChangedHandlers([omittedCap.client, optedOut.client], {
      onToolsChanged: (client, tools) => {
        received.push(`${client.name}:${tools.map(t => t.name).join(',')}`)
      },
    })

    expect(spyOptedOut).not.toHaveBeenCalledWith(ToolListChangedNotificationSchema, expect.anything())

    omittedCap.setTools([
      { name: 'discover_tools', inputSchema: { type: 'object' } },
      { name: 'binary_overview', inputSchema: { type: 'object' } },
    ])
    omittedCap.emitNotification('notifications/tools/list_changed')
    await waitForPendingMcpToolRefreshes([omittedCap.client])

    expect(received).toEqual(['omitted:mcp__omitted__discover_tools,mcp__omitted__binary_overview'])
    spyOptedOut.mockRestore()
  })

  test('waitForPendingMcpToolRefreshes bounds hung refreshes via AbortSignal and timeoutMs and scopes by client', async () => {
    const hung = await createSdkFixture({ serverName: 'hung' })
    const healthy = await createSdkFixture({ serverName: 'healthy' })
    let releaseHung!: () => void
    hung.setToolsListHook(
      () =>
        new Promise<void>(resolve => {
          releaseHung = resolve
        }),
    )

    registerMcpListChangedHandlers([hung.client, healthy.client], {
      onToolsChanged: () => {},
    })

    hung.emitNotification('notifications/tools/list_changed')

    // Unrelated client list returns immediately without waiting on hung client.
    const t0 = Date.now()
    await waitForPendingMcpToolRefreshes([healthy.client], { timeoutMs: 2_000 })
    expect(Date.now() - t0).toBeLessThan(200)

    // AbortSignal unblocks immediately.
    const controller = new AbortController()
    const abortWait = waitForPendingMcpToolRefreshes([hung.client], {
      signal: controller.signal,
      timeoutMs: 5_000,
    })
    controller.abort()
    await abortWait

    // Timeout unblocks cleanly.
    await waitForPendingMcpToolRefreshes([hung.client], { timeoutMs: 25 })

    releaseHung()
    await waitForPendingMcpToolRefreshes([hung.client], { timeoutMs: 1_000 })
  })

  test('registers prompts and resources list_changed handlers and is idempotent per client/callback pair', async () => {
    const fixture = await createSdkFixture()
    const setHandlerSpy = spyOn(fixture.client.client, 'setNotificationHandler')
    const promptUpdates: Command[][] = []
    const resourceUpdates: ServerResource[][] = []
    const callbacks = {
      onToolsChanged: () => {},
      onPromptsChanged: (_client: ConnectedMCPServer, commands: Command[]) => {
        promptUpdates.push(commands)
      },
      onResourcesChanged: (_client: ConnectedMCPServer, resources: ServerResource[]) => {
        resourceUpdates.push(resources)
      },
    }

    registerMcpListChangedHandlers([fixture.client], callbacks)
    expect(setHandlerSpy).toHaveBeenCalledTimes(3)
    expect(setHandlerSpy).toHaveBeenCalledWith(ToolListChangedNotificationSchema, expect.any(Function))
    expect(setHandlerSpy).toHaveBeenCalledWith(PromptListChangedNotificationSchema, expect.any(Function))
    expect(setHandlerSpy).toHaveBeenCalledWith(ResourceListChangedNotificationSchema, expect.any(Function))

    // Second registration with same client & callbacks is a no-op.
    registerMcpListChangedHandlers([fixture.client], callbacks)
    expect(setHandlerSpy).toHaveBeenCalledTimes(3)

    // force: true re-registers.
    registerMcpListChangedHandlers([fixture.client], callbacks, { force: true })
    expect(setHandlerSpy).toHaveBeenCalledTimes(6)

    fixture.setPrompts([{ name: 'prompt_v2', description: 'v2' }])
    fixture.setResources([{ name: 'res_v2', uri: 'rea://v2' }])
    fixture.emitNotification('notifications/prompts/list_changed')
    fixture.emitNotification('notifications/resources/list_changed')

    await Bun.sleep(25)
    expect(promptUpdates.at(-1)?.[0]?.name).toContain('prompt_v2')
    expect(resourceUpdates.at(-1)?.[0]?.name).toBe('res_v2')

    setHandlerSpy.mockRestore()
  })

  test('ignores tools/list_changed when the server is disabled for execution', async () => {
    const fixture = await createSdkFixture()
    const disabledSpy = spyOn(mcpConfig, 'isMcpServerDisabledForExecution').mockReturnValue(true)
    const updates: Tool[][] = []
    try {
      registerMcpListChangedHandlers([fixture.client], {
        onToolsChanged: (_client, tools) => {
          updates.push(tools)
        },
      })
      const callsBefore = fixture.methodCalls.filter(m => m === 'tools/list').length
      fixture.emitNotification('notifications/tools/list_changed')
      await waitForPendingMcpToolRefreshes([fixture.client])
      expect(updates).toHaveLength(0)
      expect(fixture.methodCalls.filter(m => m === 'tools/list')).toHaveLength(callsBefore)
    } finally {
      disabledSpy.mockRestore()
    }
  })

  test('refreshToolsForClient rejects on strict tools/list failure without clearing cache and applies connector disabled filtering', async () => {
    const fixture = await createSdkFixture({
      initialTools: [
        { name: 'discover_tools', inputSchema: { type: 'object' } },
        { name: 'disabled_tool', inputSchema: { type: 'object' } },
      ],
    })
    const initial = await fetchToolsForClient(fixture.client)
    fixture.setFailToolsList(new Error('boom'))
    await expect(refreshToolsForClient(fixture.client)).rejects.toThrow()
    expect(await fetchToolsForClient(fixture.client)).toBe(initial)

    fixture.setFailToolsList(false)
    const disabledSpy = spyOn(mcpConfig, 'getConnectorDisabledMcpToolNames').mockReturnValue([
      'mcp__rea__disabled_tool',
    ])
    try {
      const refreshed = await refreshToolsForClient(fixture.client)
      expect(refreshed.map(t => t.name)).toEqual(['mcp__rea__discover_tools'])
    } finally {
      disabledSpy.mockRestore()
    }
  })

  test('handles cold cache, mid-refresh disablement, consecutive failures, pre-aborted wait, and prompt/resource guardrails', async () => {
    const fixture = await createSdkFixture()
    const updates: Tool[][] = []
    let disabled = false
    let disableOnSecondCall = false
    const disabledSpy = spyOn(mcpConfig, 'isMcpServerDisabledForExecution').mockImplementation(() => disabled)

    try {
      // Clear cache so previousToolsPromise is undefined on first tools/list_changed.
      fetchToolsForClient.cache.clear()
      registerMcpListChangedHandlers([fixture.client], {
        onToolsChanged: (_client, tools) => updates.push(tools),
        onPromptsChanged: () => {
          throw new Error('prompt callback failed')
        },
        onResourcesChanged: () => {
          throw new Error('resource callback failed')
        },
      })

      fixture.emitNotification('notifications/tools/list_changed')
      await waitForPendingMcpToolRefreshes([fixture.client])
      expect(updates).toHaveLength(1)

      // Mid-refresh disablement discards the result before invoking onToolsChanged.
      fixture.setToolsListHook(async () => {
        if (disableOnSecondCall) disabled = true
      })
      disableOnSecondCall = true
      fixture.emitNotification('notifications/tools/list_changed')
      await waitForPendingMcpToolRefreshes([fixture.client])
      expect(updates).toHaveLength(1)

      // Disabled prompts/resources notifications return early.
      fixture.emitNotification('notifications/prompts/list_changed')
      fixture.emitNotification('notifications/resources/list_changed')
      await Bun.sleep(15)

      // Re-enable and exercise prompt/resource error catch paths.
      disabled = false
      disableOnSecondCall = false
      fixture.setToolsListHook(null)
      fixture.emitNotification('notifications/prompts/list_changed')
      fixture.emitNotification('notifications/resources/list_changed')
      await Bun.sleep(20)

      // Consecutive failures while dirty stop at MAX_CONSECUTIVE_REFRESH_FAILURES.
      let releaseFirstFailure!: () => void
      let firstFailureStarted!: () => void
      const firstFailureStartedPromise = new Promise<void>(resolve => {
        firstFailureStarted = resolve
      })
      let attempts = 0
      fixture.setFailToolsList(new Error('persistent failure'))
      fixture.setToolsListHook(async () => {
        attempts++
        if (attempts === 1) {
          firstFailureStarted()
          await new Promise<void>(resolve => {
            releaseFirstFailure = resolve
          })
        }
      })
      fixture.emitNotification('notifications/tools/list_changed')
      await firstFailureStartedPromise
      fixture.emitNotification('notifications/tools/list_changed')

      // Pre-aborted signal returns immediately without waiting.
      const preAborted = new AbortController()
      preAborted.abort()
      await waitForPendingMcpToolRefreshes([fixture.client], { signal: preAborted.signal })

      releaseFirstFailure()
      await waitForPendingMcpToolRefreshes([fixture.client])
      expect(attempts).toBe(2)
    } finally {
      disabledSpy.mockRestore()
    }
  })
})
