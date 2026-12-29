import {
  PromptListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { feature } from 'bun:bundle'
import type { Command } from '../../commands.js'
import type { Tool } from '../../Tool.js'
import { errorMessage } from '../../utils/errors.js'
import { logMCPDebug, logMCPError } from '../../utils/log.js'
import {
  type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  logEvent,
} from '../analytics/index.js'
import {
  fetchCommandsForClient,
  fetchResourcesForClient,
  fetchToolsForClient,
  getMcpClientCacheKey,
  getMcpClientProject,
  refreshToolsForClient,
} from './client.js'
import { isMcpServerDisabledForExecution } from './config.js'
import type {
  ConnectedMCPServer,
  MCPServerConnection,
  ServerResource,
} from './types.js'

/* eslint-disable @typescript-eslint/no-require-imports */
const fetchMcpSkillsForClient = feature('MCP_SKILLS')
  ? (
      require('../../skills/mcpSkills.js') as typeof import('../../skills/mcpSkills.js')
    ).fetchMcpSkillsForClient
  : null
const clearSkillIndexCache = feature('EXPERIMENTAL_SKILL_SEARCH')
  ? (
      require('../skillSearch/localSearch.js') as typeof import('../skillSearch/localSearch.js')
    ).clearSkillIndexCache
  : null
/* eslint-enable @typescript-eslint/no-require-imports */

export type McpListChangedCallbacks = {
  onToolsChanged: (client: ConnectedMCPServer, tools: Tool[]) => void
  onPromptsChanged?: (client: ConnectedMCPServer, commands: Command[]) => void
  onResourcesChanged?: (
    client: ConnectedMCPServer,
    resources: ServerResource[],
    commands?: Command[],
  ) => void
}

type PendingToolsRefresh = {
  dirty: boolean
  promise: Promise<void>
}

const DEFAULT_PENDING_TOOLS_REFRESH_TIMEOUT_MS = 5_000
const MAX_CONSECUTIVE_REFRESH_FAILURES = 2

// Keyed by the underlying MCP SDK Client object so reconnects (new Client
// instances) automatically re-register while repeated per-turn scans stay O(1).
const registeredCallbacksByClient = new WeakMap<object, McpListChangedCallbacks>()
const pendingToolsRefreshes = new Map<object, PendingToolsRefresh>()

function logToolsListChangedEvent(
  previousToolsPromise: Promise<Tool[]> | undefined,
  newCount: number,
): void {
  const emit = (previousCount?: number) => {
    logEvent('tengu_mcp_list_changed', {
      type: 'tools' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      ...(previousCount !== undefined ? { previousCount } : {}),
      newCount,
    })
  }
  if (!previousToolsPromise) {
    emit()
    return
  }
  previousToolsPromise.then(
    previousTools => emit(previousTools.length),
    () => emit(),
  )
}

function scheduleToolsRefresh(
  connection: ConnectedMCPServer,
  onToolsChanged: (client: ConnectedMCPServer, tools: Tool[]) => void,
): Promise<void> {
  const key = connection.client
  const existing = pendingToolsRefreshes.get(key)
  if (existing) {
    existing.dirty = true
    return existing.promise
  }

  const state: PendingToolsRefresh = {
    dirty: true,
    promise: Promise.resolve(),
  }

  const run = async (): Promise<void> => {
    let consecutiveFailures = 0
    try {
      while (state.dirty) {
        state.dirty = false
        const projectCwd = getMcpClientProject(connection)
        if (isMcpServerDisabledForExecution(connection.name, projectCwd)) {
          return
        }
        logMCPDebug(
          connection.name,
          'Received tools/list_changed notification, refreshing tools',
        )
        const previousToolsPromise = fetchToolsForClient.cache.get(
          getMcpClientCacheKey(connection),
        )
        try {
          const newTools = await refreshToolsForClient(connection)
          consecutiveFailures = 0
          logToolsListChangedEvent(previousToolsPromise, newTools.length)
          if (isMcpServerDisabledForExecution(connection.name, projectCwd)) {
            return
          }
          onToolsChanged(connection, newTools)
        } catch (error) {
          consecutiveFailures++
          logMCPError(
            connection.name,
            `Failed to refresh tools after list_changed notification: ${errorMessage(error)}`,
          )
          if (consecutiveFailures >= MAX_CONSECUTIVE_REFRESH_FAILURES) {
            return
          }
        }
      }
    } finally {
      if (pendingToolsRefreshes.get(key) === state) {
        pendingToolsRefreshes.delete(key)
      }
    }
  }

  pendingToolsRefreshes.set(key, state)
  state.promise = run()
  return state.promise
}

async function refreshPromptsAndSkills(
  connection: ConnectedMCPServer,
): Promise<Command[]> {
  fetchCommandsForClient.cache.delete(getMcpClientCacheKey(connection))
  const [mcpPrompts, mcpSkills] = await Promise.all([
    fetchCommandsForClient(connection),
    feature('MCP_SKILLS')
      ? fetchMcpSkillsForClient!(connection)
      : Promise.resolve([]),
  ])
  return [...mcpPrompts, ...mcpSkills]
}

/**
 * Registers MCP notifications/{tools,prompts,resources}/list_changed handlers
 * on connected MCP clients. Shared by both interactive (REPL) and headless
 * (`-p` / sidecar / SDK) modes.
 *
 * Idempotent per `(connection.client, callbacks)` pair unless `force` is set.
 */
export function registerMcpListChangedHandlers(
  clients: readonly MCPServerConnection[],
  callbacks: McpListChangedCallbacks,
  options?: { force?: boolean },
): void {
  for (const connection of clients) {
    if (
      connection.type !== 'connected' ||
      typeof connection.client?.setNotificationHandler !== 'function'
    ) {
      continue
    }
    if (
      !options?.force &&
      registeredCallbacksByClient.get(connection.client) === callbacks
    ) {
      continue
    }
    registeredCallbacksByClient.set(connection.client, callbacks)

    // Register for any tool-capable server unless it explicitly opted out with
    // listChanged: false. Static servers that never emit the notification incur
    // no extra RPCs; dynamic servers that omit listChanged: true still work.
    if (
      connection.capabilities?.tools &&
      connection.capabilities.tools.listChanged !== false
    ) {
      connection.client.setNotificationHandler(
        ToolListChangedNotificationSchema,
        () => scheduleToolsRefresh(connection, callbacks.onToolsChanged),
      )
    }

    if (
      callbacks.onPromptsChanged &&
      connection.capabilities?.prompts?.listChanged
    ) {
      const onPromptsChanged = callbacks.onPromptsChanged
      connection.client.setNotificationHandler(
        PromptListChangedNotificationSchema,
        async () => {
          const projectCwd = getMcpClientProject(connection)
          if (isMcpServerDisabledForExecution(connection.name, projectCwd)) {
            return
          }
          logMCPDebug(
            connection.name,
            'Received prompts/list_changed notification, refreshing prompts',
          )
          logEvent('tengu_mcp_list_changed', {
            type: 'prompts' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          })
          try {
            const commands = await refreshPromptsAndSkills(connection)
            if (isMcpServerDisabledForExecution(connection.name, projectCwd)) {
              return
            }
            onPromptsChanged(connection, commands)
            clearSkillIndexCache?.()
          } catch (error) {
            logMCPError(
              connection.name,
              `Failed to refresh prompts after list_changed notification: ${errorMessage(error)}`,
            )
          }
        },
      )
    }

    if (
      callbacks.onResourcesChanged &&
      connection.capabilities?.resources?.listChanged
    ) {
      const onResourcesChanged = callbacks.onResourcesChanged
      connection.client.setNotificationHandler(
        ResourceListChangedNotificationSchema,
        async () => {
          const projectCwd = getMcpClientProject(connection)
          if (isMcpServerDisabledForExecution(connection.name, projectCwd)) {
            return
          }
          logMCPDebug(
            connection.name,
            'Received resources/list_changed notification, refreshing resources',
          )
          logEvent('tengu_mcp_list_changed', {
            type: 'resources' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          })
          try {
            fetchResourcesForClient.cache.delete(getMcpClientCacheKey(connection))
            const skillsEnabled = feature('MCP_SKILLS') ? true : false
            if (skillsEnabled) fetchMcpSkillsForClient!.cache.delete(connection.name)
            const [newResources, refreshedCommands] = await Promise.all([
              fetchResourcesForClient(connection),
              skillsEnabled ? refreshPromptsAndSkills(connection) : Promise.resolve(undefined),
            ])
            if (isMcpServerDisabledForExecution(connection.name, projectCwd)) {
              return
            }
            onResourcesChanged(connection, newResources, refreshedCommands)
            if (skillsEnabled) clearSkillIndexCache?.()
          } catch (error) {
            logMCPError(
              connection.name,
              `Failed to refresh resources after list_changed notification: ${errorMessage(error)}`,
            )
          }
        },
      )
    }
  }
}

/**
 * Waits for any in-flight tools/list_changed refreshes on the given MCP
 * clients to settle and publish their updated tools before the next model turn.
 *
 * When no refresh is pending, resolves after a single microtask with no timers.
 */
export async function waitForPendingMcpToolRefreshes(
  clients: readonly MCPServerConnection[],
  options?: {
    signal?: AbortSignal
    timeoutMs?: number
  },
): Promise<void> {
  const connectedClientObjs = new Set<object>()
  for (const connection of clients) {
    if (connection.type === 'connected' && connection.client) {
      connectedClientObjs.add(connection.client)
    }
  }
  if (connectedClientObjs.size === 0) {
    return
  }

  // Yield one microtask so any notifications/tools/list_changed already read
  // off the transport (dispatched by @modelcontextprotocol/sdk via
  // Promise.resolve().then(...)) have invoked their handler and registered in
  // pendingToolsRefreshes.
  await Promise.resolve()

  const collectPending = (): Promise<void>[] => {
    const pending: Promise<void>[] = []
    for (const clientObj of connectedClientObjs) {
      const entry = pendingToolsRefreshes.get(clientObj)
      if (entry) {
        pending.push(entry.promise)
      }
    }
    return pending
  }

  let pending = collectPending()
  if (pending.length === 0) {
    return
  }

  const signal = options?.signal
  if (signal?.aborted) {
    return
  }

  const timeoutMs =
    options?.timeoutMs ?? DEFAULT_PENDING_TOOLS_REFRESH_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined

  try {
    const stopPromise = new Promise<'stopped'>(resolve => {
      if (timeoutMs > 0) {
        timer = setTimeout(() => resolve('stopped'), timeoutMs)
      }
      if (signal) {
        onAbort = () => resolve('stopped')
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })

    while (pending.length > 0) {
      const outcome = await Promise.race([
        Promise.allSettled(pending).then(() => 'settled' as const),
        stopPromise,
      ])
      if (outcome === 'stopped') {
        logMCPDebug(
          'mcp',
          signal?.aborted
            ? 'Aborted waiting for pending tools/list_changed refresh'
            : `Timed out waiting ${timeoutMs}ms for pending tools/list_changed refresh`,
        )
        return
      }
      pending = collectPending()
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
  }
}
