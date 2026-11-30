import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  ANTIGRAVITY_THEME_DIY_SERVER_NAME,
  createAntigravityThemeDiyBridge,
  estimateAntigravityThemeDiyTokens,
  isAntigravityThemeDiyToolName,
  resolveAntigravityThemeDiyToolName,
  type AntigravityThemeDiyBridge,
} from './antigravityThemeDiyBridge.js'
import { ThemeService } from './themeService.js'

const MCP_ACCEPT = 'application/json, text/event-stream'

async function mcpPost(
  bridge: AntigravityThemeDiyBridge,
  body: Record<string, unknown>,
  sessionId?: string,
): Promise<{ status: number; sessionId?: string; json: Record<string, unknown> }> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${bridge.token}`,
    Accept: MCP_ACCEPT,
    'Content-Type': 'application/json',
  }
  if (sessionId) headers['mcp-session-id'] = sessionId
  const res = await fetch(bridge.url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
  const text = await res.text()
  const json = text ? JSON.parse(text) as Record<string, unknown> : {}
  return {
    status: res.status,
    sessionId: res.headers.get('mcp-session-id') ?? undefined,
    json,
  }
}

async function initMcpSession(bridge: AntigravityThemeDiyBridge): Promise<string> {
  const init = await mcpPost(bridge, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'test-client', version: '1.0.0' },
    },
  })
  expect(init.status).toBe(200)
  expect(init.sessionId).toBeTruthy()
  return init.sessionId!
}

describe('antigravityThemeDiyBridge', () => {
  const bridges: AntigravityThemeDiyBridge[] = []
  const tempDirs: string[] = []

  afterEach(async () => {
    while (bridges.length > 0) {
      await bridges.pop()!.close()
    }
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  test('resolves ACP prefixed ThemeDiy tool names back to canonical ThemeDiy', () => {
    expect(resolveAntigravityThemeDiyToolName('mcp_cc-haha-theme-diy_ThemeDiy')).toBe('ThemeDiy')
    expect(resolveAntigravityThemeDiyToolName('mcp_cc-haha-theme-diy_themediy')).toBe('ThemeDiy')
    expect(resolveAntigravityThemeDiyToolName('mcp__cc_haha_theme_diy__ThemeDiy')).toBe('ThemeDiy')
    expect(isAntigravityThemeDiyToolName('mcp_cc-haha-theme-diy_ThemeDiy')).toBe(true)

    expect(resolveAntigravityThemeDiyToolName('mcp_cc-haha-session-reference_ReadSession')).toBeUndefined()
    expect(resolveAntigravityThemeDiyToolName('ThemeDiy')).toBeUndefined()
    expect(isAntigravityThemeDiyToolName(undefined)).toBe(false)
  })

  test('exposes ThemeDiy tool over Streamable HTTP MCP and executes inspect, preview, and save', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cc-haha-agy-theme-diy-'))
    tempDirs.push(dir)
    const service = new ThemeService(dir)
    const bridge = await createAntigravityThemeDiyBridge('side-theme-agy-1', { service })
    bridges.push(bridge)

    expect(bridge.serverName).toBe(ANTIGRAVITY_THEME_DIY_SERVER_NAME)
    expect(bridge.systemPromptAppend).toContain('ThemeDiy')
    expect(bridge.systemPromptAppend).toContain(ANTIGRAVITY_THEME_DIY_SERVER_NAME)
    expect(estimateAntigravityThemeDiyTokens(bridge)).toBeGreaterThan(100)

    const mcpSessionId = await initMcpSession(bridge)

    const listed = await mcpPost(
      bridge,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      mcpSessionId,
    )
    expect(listed.status).toBe(200)
    const tools = ((listed.json.result as { tools: Array<{ name: string }> }).tools)
    expect(tools.map(t => t.name)).toEqual(['ThemeDiy'])

    // Preview a custom theme
    const previewRes = await mcpPost(
      bridge,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'ThemeDiy',
          arguments: {
            action: 'preview',
            name: 'Warm Paper',
            baseGround: 'light',
            tokens: {
              '--cc-bg': '#FAF6EE',
              '--cc-s0': '#F3EDE2',
              '--cc-t1': '#3B3226',
              '--cc-ac': '#A94E28',
            },
          },
        },
      },
      mcpSessionId,
    )
    expect(previewRes.status).toBe(200)
    const previewResult = previewRes.json.result as { isError?: boolean; content: Array<{ text: string }> }
    expect(previewResult.isError).toBeUndefined()
    const previewPayload = JSON.parse(previewResult.content[0]!.text) as { operation: string; hotReloaded: boolean; draft: { name: string } }
    expect(previewPayload.operation).toBe('previewed')
    expect(previewPayload.hotReloaded).toBe(true)
    expect(previewPayload.draft.name).toBe('Warm Paper')

    // Save the active preview
    const saveRes = await mcpPost(
      bridge,
      {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: {
          name: 'ThemeDiy',
          arguments: { action: 'save' },
        },
      },
      mcpSessionId,
    )
    const saveResult = saveRes.json.result as { isError?: boolean; content: Array<{ text: string }> }
    expect(saveResult.isError).toBeUndefined()
    const savePayload = JSON.parse(saveResult.content[0]!.text) as { operation: string; theme: { name: string } }
    expect(savePayload.operation).toBe('saved')
    expect(savePayload.theme.name).toBe('Warm Paper')

    // Reject invalid arguments cleanly
    const badRes = await mcpPost(
      bridge,
      {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'ThemeDiy',
          arguments: { action: 'unknown-action' },
        },
      },
      mcpSessionId,
    )
    const badResult = badRes.json.result as { isError?: boolean; content: Array<{ text: string }> }
    expect(badResult.isError).toBe(true)
    expect(badResult.content[0]!.text).toContain('Invalid arguments')
  })
})
