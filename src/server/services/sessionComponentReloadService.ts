import { conversationService } from './conversationService.js'
import { sessionService } from './sessionService.js'
import { updateSessionSlashCommands } from '../ws/handler.js'

export type SessionComponentReloadSummary = {
  applied: boolean
  reason?: 'not_running' | 'unsupported_runtime' | 'failed'
  commands: number
  agents: number
  plugins: number
  mcpServers: number
  errors: number
  error?: string
}

function isAntigravityUnsupportedError(error: unknown): boolean {
  return (
    Boolean(error) &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ANTIGRAVITY_UNSUPPORTED'
  )
}

/**
 * Refresh the disk-backed commands, agents, plugins, and MCP state captured by
 * an already-running CLI session. The control request updates the session in
 * place, so callers do not need to restart or replace the conversation.
 */
export async function reloadSessionComponents(
  sessionId: string,
  requiredMcpServer?: string,
  requiredPlugin?: { pluginId: string, skillName: string },
): Promise<SessionComponentReloadSummary> {
  if (!conversationService.hasSession(sessionId)) {
    return emptySummary('not_running')
  }
  if (conversationService.isAntigravitySession?.(sessionId)) {
    return emptySummary('unsupported_runtime')
  }

  // A lean CLI has no MCP runtime, so it cannot be required to have loaded a
  // connector's server. Its plugin and skill are still required: lean runs skills.
  const mcpServerToVerify = requiredMcpServer &&
    (await sessionService.getSessionLaunchInfo(sessionId).catch(() => null))?.agentProfile !== 'lean'
    ? requiredMcpServer
    : undefined

  if (conversationService.isAntigravitySession?.(sessionId)) {
    return emptySummary('unsupported_runtime')
  }

  try {
    const response = await conversationService.requestControl(
      sessionId,
      { subtype: 'reload_plugins' },
      120_000,
    )
    const commands = Array.isArray(response.commands) ? response.commands : []
    const normalizedCommands = updateSessionSlashCommands(sessionId, commands)
    let mcpServers = response.mcpServers

    // All connectors publish a skill entry point, including native CLIs and
    // skill bundles. A plugin on disk does not prove that this chat loaded it.
    if (requiredPlugin && (
      !Array.isArray(response.plugins) || !response.plugins.some(plugin => plugin?.source === requiredPlugin.pluginId) ||
      !commands.some(command => command?.name === requiredPlugin.skillName)
    )) {
      throw new Error('Connector plugin and skill are not available in the active task')
    }

    if (mcpServerToVerify && !hasServerTools(mcpServers, mcpServerToVerify)) {
      // OAuth can finish in the desktop server while this CLI still holds a
      // needs-auth connection and cached credentials. Reconnect in that process
      // so it reads fresh credentials and replaces its actual query tools.
      await conversationService.requestControl(sessionId, {
        subtype: 'mcp_reconnect', serverName: mcpServerToVerify,
      }, 120_000)
      const status = await conversationService.requestControl(sessionId, { subtype: 'mcp_status' }, 30_000)
      mcpServers = status.mcpServers
      if (!hasServerTools(mcpServers, mcpServerToVerify)) {
        throw new Error('Connector tools are not available in the active task')
      }
    }

    return {
      applied: true,
      commands: normalizedCommands.length,
      agents: Array.isArray(response.agents) ? response.agents.length : 0,
      plugins: Array.isArray(response.plugins) ? response.plugins.length : 0,
      mcpServers: Array.isArray(mcpServers) ? mcpServers.length : 0,
      errors: typeof response.error_count === 'number' ? response.error_count : 0,
    }
  } catch (error) {
    if (isAntigravityUnsupportedError(error)) {
      return emptySummary('unsupported_runtime')
    }
    return {
      ...emptySummary('failed'),
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function hasServerTools(servers: unknown, name: string): boolean {
  return Array.isArray(servers) && servers.some(server =>
    server?.name === name && server.status === 'connected' &&
    // The local OAuth helper is not evidence of a discovered business tool.
    Array.isArray(server.tools) && server.tools.some((tool: { name?: unknown } | null) =>
      typeof tool?.name === 'string' && tool.name.length > 0 && tool.name !== 'authenticate',
    ),
  )
}

function emptySummary(
  reason: 'not_running' | 'unsupported_runtime' | 'failed',
): SessionComponentReloadSummary {
  return {
    applied: false,
    reason,
    commands: 0,
    agents: 0,
    plugins: 0,
    mcpServers: 0,
    errors: 0,
  }
}
