import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Tool } from '../Tool.js'
import * as mcpClient from '../services/mcp/client.js'
import type { ConnectedMCPServer } from '../services/mcp/types.js'
import { getDefaultAppState } from '../state/AppStateStore.js'
import {
  mergeStartupPluginMcpState,
  pruneManagedStartupMcpState,
  reconcileMcpServers,
  type DynamicMcpState,
} from './print.js'

const name = 'plugin:office-supabase:service'
const config = { type: 'http' as const, url: 'http://127.0.0.1:1/original', scope: 'dynamic' as const }
const oldTools = [
  { name: 'mcp__plugin_office-supabase_service__authenticate' },
  { name: 'mcp__plugin_office-supabase_service__list_tables' },
] as Tool[]
const unrelated = { name: 'mcp__plugin_other_service__lookup' } as Tool
const fresh = { name: 'mcp__plugin_office-supabase_service__list_projects' } as Tool
let root: string
let previousConfigDir: string | undefined

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'mcp-plugin-reconcile-'))
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = root
  spyOn(mcpClient, 'clearServerCache').mockResolvedValue(undefined)
  spyOn(mcpClient, 'connectToServer').mockImplementation(async (serverName, serverConfig) => ({
    name: serverName, config: serverConfig, type: 'connected', capabilities: {},
    client: {} as ConnectedMCPServer['client'], cleanup: async () => {},
  }))
  spyOn(mcpClient, 'fetchToolsForClient').mockResolvedValue([fresh])
})

afterEach(async () => {
  mock.restore()
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  await rm(root, { recursive: true, force: true })
})

function fixture() {
  const dynamic: DynamicMcpState = {
    clients: [{ name, config, type: 'needs-auth' }],
    configs: { [name]: config },
    tools: [...oldTools],
  }
  let state = getDefaultAppState()
  state = { ...state, mcp: { ...state.mcp, clients: [...dynamic.clients], tools: [...oldTools, unrelated] } }
  return {
    dynamic,
    state: () => state,
    setState: (update: (previous: typeof state) => typeof state) => { state = update(state) },
  }
}

test('removing a plugin MCP server clears business and authentication tools from both pools', async () => {
  const f = fixture()
  const result = await reconcileMcpServers({}, f.dynamic, f.setState)
  expect(result.newState.tools).toEqual([])
  expect(f.state().mcp.tools).toEqual([unrelated])
  expect(result.newState.clients).toEqual([])
  expect(result.response.removed).toEqual([name])
  expect(mcpClient.connectToServer).not.toHaveBeenCalled()
})

test('replacing a plugin MCP connection publishes only fresh tools while preserving other servers', async () => {
  const f = fixture()
  const result = await reconcileMcpServers({ [name]: { ...config, url: 'http://127.0.0.1:1/replacement' } }, f.dynamic, f.setState)
  expect(result.newState.tools).toEqual([fresh])
  expect(f.state().mcp.tools).toEqual([unrelated, fresh])
  expect(result.newState.clients.map(client => client.type)).toEqual(['connected'])
  expect(mcpClient.clearServerCache).toHaveBeenCalledWith(name, config)
})

test('adding a plugin server replaces its stale startup authentication tool in app state', async () => {
  const f = fixture()
  const result = await reconcileMcpServers({ [name]: config }, { clients: [], tools: [], configs: {} }, f.setState)
  expect(result.newState.tools).toEqual([fresh])
  expect(f.state().mcp.tools).toEqual([unrelated, fresh])
})

test('startup plugin server removed on reload_plugins cleans up client, cache, appState, and startup snapshot', async () => {
  const cleanup = mock(async () => {})
  const startupPluginClient: ConnectedMCPServer = {
    name,
    config,
    type: 'connected',
    capabilities: {},
    client: {} as ConnectedMCPServer['client'],
    cleanup,
  }
  const nonPluginClient: ConnectedMCPServer = {
    name: 'local-db',
    config: { type: 'http', url: 'http://127.0.0.1:2/db', scope: 'project' },
    type: 'connected',
    capabilities: {},
    client: {} as ConnectedMCPServer['client'],
    cleanup: async () => {},
  }
  const builtInTool = { name: 'Read' } as Tool
  const nonPluginTool = { name: 'mcp__local-db__query', mcpInfo: { serverName: 'local-db', toolName: 'query' } } as Tool
  const startupPluginTool = {
    name: 'mcp__plugin_office-supabase_service__list_tables',
    mcpInfo: { serverName: name, toolName: 'list_tables' },
  } as Tool

  let state = getDefaultAppState()
  state = {
    ...state,
    mcp: {
      ...state.mcp,
      clients: [startupPluginClient, nonPluginClient],
      tools: [startupPluginTool, nonPluginTool],
      resources: { [name]: [{ uri: 'test://r', name: 'r', server: name }], 'local-db': [{ uri: 'db://t', name: 't', server: 'local-db' }] },
    },
  }
  const setState = (update: (prev: typeof state) => typeof state) => { state = update(state) }

  // Dynamic state starts empty at session boot; reload_plugins seeds startup plugin:* servers before diffing.
  const emptyDynamic: DynamicMcpState = { clients: [], tools: [], configs: {} }
  const seeded = mergeStartupPluginMcpState(
    emptyDynamic,
    [startupPluginClient, nonPluginClient],
    [builtInTool, startupPluginTool, nonPluginTool],
  )
  expect(Object.keys(seeded.configs)).toEqual([name])

  // Plugin is now disabled / deleted / trust-stale, so desiredConfigs omits it.
  const result = await reconcileMcpServers({}, seeded, setState)
  expect(cleanup).toHaveBeenCalledTimes(1)
  expect(mcpClient.clearServerCache).toHaveBeenCalledWith(name, config)
  expect(result.response.removed).toEqual([name])
  expect(result.newState.clients).toEqual([])
  expect(result.newState.tools).toEqual([])
  expect(state.mcp.clients.map(c => c.name)).toEqual(['local-db'])
  expect(state.mcp.tools).toEqual([nonPluginTool])
  expect(state.mcp.resources).toEqual({ 'local-db': [{ uri: 'db://t', name: 't', server: 'local-db' }] })

  // Pruning startup closure snapshots removes the retired plugin tool while keeping built-in & non-plugin tools.
  const managed = new Set([...Object.keys(seeded.configs), ...Object.keys(result.newState.configs)])
  const pruned = pruneManagedStartupMcpState(
    [builtInTool, startupPluginTool, nonPluginTool],
    [startupPluginClient, nonPluginClient],
    managed,
  )
  expect(pruned.tools).toEqual([builtInTool, nonPluginTool])
  expect(pruned.clients.map(c => c.name)).toEqual(['local-db'])
})

test('reconcileMcpServers reconnects needs-auth server on reload even when config URL is unchanged', async () => {
  const f = fixture()
  const result = await reconcileMcpServers({ [name]: config }, f.dynamic, f.setState)
  expect(mcpClient.clearServerCache).toHaveBeenCalledWith(name, config)
  expect(mcpClient.connectToServer).toHaveBeenCalledTimes(1)
  expect(result.newState.clients.map(c => c.type)).toEqual(['connected'])
  expect(result.newState.tools).toEqual([fresh])
  expect(f.state().mcp.tools).toEqual([unrelated, fresh])
})
