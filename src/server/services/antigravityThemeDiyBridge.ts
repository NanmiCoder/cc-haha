import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool as McpTool,
} from '@modelcontextprotocol/sdk/types.js'
import { themeDiyInputJSONSchema, themeDiyInputSchema, type ThemeDiyInput } from '../../tools/ThemeDiyTool/schema.js'
import type { AntigravityMcpServerConfig } from './antigravityAcp.js'
import { createAntigravityMcpHttpHost } from './antigravityMcpHttpHost.js'
import type { ThemeService } from './themeService.js'

export const ANTIGRAVITY_THEME_DIY_SERVER_NAME = 'cc-haha-theme-diy'
export const THEME_DIY_TOOL_NAME = 'ThemeDiy' as const

export type AntigravityThemeDiyBridgeDeps = {
  isEnabled?: () => boolean
  service?: ThemeService
  executeAction?: (input: ThemeDiyInput, service?: ThemeService) => Promise<Record<string, unknown>>
}

export type AntigravityThemeDiyBridge = {
  readonly serverName: typeof ANTIGRAVITY_THEME_DIY_SERVER_NAME
  readonly url: string
  readonly token: string
  readonly mcpServerConfig: AntigravityMcpServerConfig
  readonly systemPromptAppend: string
  isEnabled(): boolean
  abortCurrentTurn(): void
  resetTurnAbort(): void
  close(): Promise<void>
}

const THEME_DIY_MCP_TOOL_PREFIX_RE = /^mcp_{1,2}cc[-_]haha[-_]theme[-_]diy_{1,2}themediy$/i

/**
 * Resolve an ACP tool name emitted by `agy acp` for our injected Theme DIY MCP
 * server (e.g. `mcp_cc-haha-theme-diy_ThemeDiy`) back to cc-haha's canonical
 * `ThemeDiy` tool name. Returns `undefined` for any unrelated tool.
 */
export function resolveAntigravityThemeDiyToolName(
  toolName: string | undefined,
): typeof THEME_DIY_TOOL_NAME | undefined {
  if (!toolName) return undefined
  return THEME_DIY_MCP_TOOL_PREFIX_RE.test(toolName.trim()) ? THEME_DIY_TOOL_NAME : undefined
}

export function isAntigravityThemeDiyToolName(toolName: string | undefined): boolean {
  return resolveAntigravityThemeDiyToolName(toolName) !== undefined
}

const THEME_DIY_MCP_TOOLS: readonly McpTool[] = [
  {
    name: THEME_DIY_TOOL_NAME,
    description:
      'Design, live-preview, audit WCAG contrast, save, undo, reset, apply, or delete custom CC-Haha UI color themes in real time.',
    inputSchema: themeDiyInputJSONSchema as unknown as McpTool['inputSchema'],
  },
]

export function buildAntigravityThemeDiyPrompt(): string {
  return [
    `# cc-haha Theme DIY MCP (${ANTIGRAVITY_THEME_DIY_SERVER_NAME})`,
    `Call the \`${THEME_DIY_TOOL_NAME}\` MCP tool provided by \`${ANTIGRAVITY_THEME_DIY_SERVER_NAME}\` (which may appear with an ACP prefix such as \`mcp_cc-haha-theme-diy_ThemeDiy\`) to inspect, hot-reload preview, audit contrast, save, undo, reset, apply, or delete CC-Haha custom UI themes.`,
    'Always use this MCP tool for theme operations — never edit repository CSS files or ~/.claude/settings.json.',
  ].join('\n')
}

let cachedThemeDiySchemaChars: number | undefined

/**
 * Read-only token estimate for the injected Theme DIY MCP prompt + tool schema.
 */
export function estimateAntigravityThemeDiyTokens(
  bridge?: Pick<AntigravityThemeDiyBridge, 'systemPromptAppend'> | null,
): number {
  if (cachedThemeDiySchemaChars === undefined) {
    cachedThemeDiySchemaChars = JSON.stringify(THEME_DIY_MCP_TOOLS).length
  }
  const promptChars = typeof bridge?.systemPromptAppend === 'string' && bridge.systemPromptAppend.length > 0
    ? bridge.systemPromptAppend.length
    : buildAntigravityThemeDiyPrompt().length
  return Math.ceil((promptChars + cachedThemeDiySchemaChars) / 3.5)
}

/**
 * Create a per-session loopback Streamable HTTP MCP bridge exposing cc-haha's
 * `ThemeDiy` tool to `agy acp` so Antigravity models can hot-reload, inspect,
 * and save custom desktop themes directly from Theme DIY Studio.
 */
export async function createAntigravityThemeDiyBridge(
  _sessionId: string,
  deps: AntigravityThemeDiyBridgeDeps = {},
): Promise<AntigravityThemeDiyBridge> {
  const isEnabled = deps.isEnabled ?? (() => true)
  const executeAction = deps.executeAction ?? (async (input: ThemeDiyInput, service?: ThemeService) => {
    const mod = await import('../api/themes.js')
    return mod.executeThemeDiyAction(input, service)
  })

  let turnAbort = new AbortController()

  const createBoundServer = (): Server => {
    const server = new Server(
      { name: ANTIGRAVITY_THEME_DIY_SERVER_NAME, version: '1.0.0' },
      { capabilities: { tools: {} } },
    )

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      if (host.isClosed() || !isEnabled()) return { tools: [] }
      return { tools: [...THEME_DIY_MCP_TOOLS] }
    })

    server.setRequestHandler(CallToolRequestSchema, async (request, extra): Promise<CallToolResult> => {
      if (host.isClosed() || !isEnabled()) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Theme DIY bridge is unavailable.' }],
        }
      }
      const signal = extra?.signal
        ? AbortSignal.any([turnAbort.signal, extra.signal])
        : turnAbort.signal
      if (signal.aborted) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Theme DIY request was cancelled.' }],
        }
      }

      const rawToolName = request.params.name
      if (rawToolName.toLowerCase() !== THEME_DIY_TOOL_NAME.toLowerCase()) {
        return {
          isError: true,
          content: [{ type: 'text', text: `Unknown Theme DIY tool: ${rawToolName}` }],
        }
      }

      const parsed = themeDiyInputSchema.safeParse(request.params.arguments ?? {})
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map(issue => `${issue.path.join('.') || 'input'}: ${issue.message}`)
          .join('; ')
          .slice(0, 1000)
        return {
          isError: true,
          content: [{ type: 'text', text: `Invalid arguments: ${detail}` }],
        }
      }

      try {
        const result = await executeAction(parsed.data, deps.service)
        return {
          content: [{ type: 'text', text: JSON.stringify(result) }],
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          isError: true,
          content: [{ type: 'text', text: message }],
        }
      }
    })

    return server
  }

  const host = createAntigravityMcpHttpHost({
    serverName: ANTIGRAVITY_THEME_DIY_SERVER_NAME,
    createServer: createBoundServer,
    onBeforeClose: () => {
      turnAbort.abort()
    },
  })

  const systemPromptAppend = buildAntigravityThemeDiyPrompt()

  return {
    serverName: ANTIGRAVITY_THEME_DIY_SERVER_NAME,
    url: host.url,
    token: host.token,
    mcpServerConfig: host.mcpServerConfig,
    systemPromptAppend,
    isEnabled: () => !host.isClosed() && isEnabled(),
    abortCurrentTurn: () => {
      turnAbort.abort()
    },
    resetTurnAbort: () => {
      if (!host.isClosed() && turnAbort.signal.aborted) {
        turnAbort = new AbortController()
      }
    },
    close: host.close,
  }
}
