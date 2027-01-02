import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'

const originalEnvironment = { ...process.env }
const sandbox = mkdtempSync(join(tmpdir(), 'claude-cli-prefix-request-'))
const configDir = join(sandbox, '.claude')
const projectDir = join(sandbox, 'project')
mkdirSync(configDir, { recursive: true })
mkdirSync(join(projectDir, '.claude'), { recursive: true })

for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(
    sandbox,
    {
      NODE_ENV: 'production',
      CLAUDE_CONFIG_DIR: configDir,
      ANTHROPIC_API_KEY: 'offline-fixture-key',
      CLAUDE_CODE_ATTRIBUTION_HEADER: '0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
      CLAUDE_CODE_MAX_RETRIES: '0',
    },
    originalEnvironment,
  ),
)

const requests: Array<{ system?: Array<{ type: string; text?: string }> | string }> = []
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  async fetch(request) {
    const body = (await request.json()) as {
      stream?: boolean
      system?: Array<{ type: string; text?: string }> | string
    }
    requests.push(body)
    if (body.stream !== true) {
      return Response.json({
        id: 'msg_side_prefix',
        type: 'message',
        role: 'assistant',
        model: 'deepseek-chat',
        content: [{ type: 'text', text: 'OK' }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      })
    }
    const events = [
      {
        type: 'message_start',
        message: {
          id: 'msg_prefix',
          type: 'message',
          role: 'assistant',
          model: 'deepseek-chat',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'fixture' } },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: 'message_stop' },
    ]
    return new Response(
      events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  },
})

process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`
const globals = globalThis as typeof globalThis & { MACRO?: { BUILD_TIME: string } }
const originalMacro = globals.MACRO
globals.MACRO = { BUILD_TIME: '' }

const { queryModelWithStreaming } = await import('./claude.js')
const { createUserMessage } = await import('../../utils/messages.js')
const { asSystemPrompt } = await import('../../utils/systemPromptType.js')
const { getEmptyToolPermissionContext } = await import('../../Tool.js')
const { enableConfigs } = await import('../../utils/config.js')
const { sideQuery } = await import('../../utils/sideQuery.js')
const { resetSettingsCache } = await import('../../utils/settings/settingsCache.js')
const { resetCliSyspromptPrefixSessionLatch } = await import('../../utils/cliSyspromptPrefixSettings.js')
const { getClaudeAIOAuthTokens } = await import('../../utils/auth.js')
const { withAgentProviderRoute } = await import('../../utils/model/providerEnvScope.js')
const { getOriginalCwd, setOriginalCwd } = await import('../../bootstrap/state.js')

const initialOriginalCwd = getOriginalCwd()

beforeAll(() => {
  setOriginalCwd(projectDir)
  enableConfigs()
})

beforeEach(() => {
  requests.length = 0
  delete process.env.CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`
  process.env.ANTHROPIC_API_KEY = 'offline-fixture-key'
  getClaudeAIOAuthTokens.cache.clear?.()
  rmSync(join(configDir, 'settings.json'), { force: true })
  resetSettingsCache()
  resetCliSyspromptPrefixSessionLatch()
})

afterAll(() => {
  setOriginalCwd(initialOriginalCwd)
  resetSettingsCache()
  resetCliSyspromptPrefixSessionLatch()
  server.stop(true)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnvironment)
  if (originalMacro === undefined) delete globals.MACRO
  else globals.MACRO = originalMacro
  rmSync(sandbox, { recursive: true, force: true })
})

function systemTexts(body: { system?: Array<{ type: string; text?: string }> | string } | undefined): string[] {
  if (!body?.system) return []
  if (typeof body.system === 'string') return [body.system]
  return body.system.map(block => block.text ?? '')
}

async function runMainQuery(customPrompt: string) {
  for await (const _ of queryModelWithStreaming({
    messages: [createUserMessage({ content: 'hello' })],
    systemPrompt: asSystemPrompt([customPrompt]),
    thinkingConfig: { type: 'disabled' },
    tools: [],
    signal: new AbortController().signal,
    options: {
      model: 'deepseek-chat',
      querySource: 'repl_main_thread',
      agents: [],
      isNonInteractiveSession: false,
      hasAppendSystemPrompt: false,
      mcpTools: [],
      enablePromptCaching: false,
      getToolPermissionContext: async () => getEmptyToolPermissionContext(),
    },
  })) {
    // Consume streaming API call.
  }
}

describe('CLI system prompt identity prefix opt-out on third-party providers', () => {
  test('includes the CLI identity prefix by default', async () => {
    await runMainQuery('You are a custom non-Claude assistant.')
    expect(requests).toHaveLength(1)
    const texts = systemTexts(requests[0])
    expect(texts[0]).toBe("You are Claude Code, Anthropic's official CLI for Claude.")
    expect(texts[1]).toBe('You are a custom non-Claude assistant.')
  })

  test('omits the CLI identity prefix when CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX=1', async () => {
    process.env.CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX = '1'
    await runMainQuery('You are a custom non-Claude assistant.')
    expect(requests).toHaveLength(1)
    const texts = systemTexts(requests[0])
    expect(texts).toEqual(['You are a custom non-Claude assistant.'])
  })

  test('omits the CLI identity prefix in sideQuery without emitting empty text blocks', async () => {
    process.env.CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX = '1'
    await sideQuery({
      model: 'deepseek-chat',
      system: 'Custom classifier prompt.',
      messages: [{ role: 'user', content: 'Classify' }],
      max_tokens: 64,
      thinking: false,
      querySource: 'permission_explainer',
    })
    expect(requests).toHaveLength(1)
    const texts = systemTexts(requests[0])
    expect(texts).toEqual(['Custom classifier prompt.'])
  })

  test('omits the CLI identity prefix when includeCliSyspromptPrefix is false in user settings', async () => {
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ includeCliSyspromptPrefix: false }),
    )
    resetSettingsCache()
    resetCliSyspromptPrefixSessionLatch()
    await runMainQuery('You are a custom non-Claude assistant.')
    expect(requests).toHaveLength(1)
    const texts = systemTexts(requests[0])
    expect(texts).toEqual(['You are a custom non-Claude assistant.'])

    requests.length = 0
    await sideQuery({
      model: 'deepseek-chat',
      system: 'Custom side prompt.',
      messages: [{ role: 'user', content: 'Classify' }],
      max_tokens: 64,
      thinking: false,
      querySource: 'permission_explainer',
    })
    expect(requests).toHaveLength(1)
    expect(systemTexts(requests[0])).toEqual(['Custom side prompt.'])
  })

  test('sideQuery honors provider route CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX and isolates route from session env', async () => {
    const ollamaRoute = {
      providerId: 'ollama-fixture',
      providerName: 'Ollama Fixture',
      model: 'qwen3-coder',
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
        ANTHROPIC_API_KEY: 'ollama-route-key',
        CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX: '1',
      },
    }

    for await (const _ of withAgentProviderRoute(ollamaRoute, (async function* () {
      await sideQuery({
        model: 'qwen3-coder',
        system: 'Custom routed side prompt.',
        messages: [{ role: 'user', content: 'Classify' }],
        max_tokens: 64,
        thinking: false,
        querySource: 'permission_explainer',
      })
      yield 1
    })())) {
      // Drain generator.
    }
    expect(requests).toHaveLength(1)
    expect(systemTexts(requests[0])).toEqual(['Custom routed side prompt.'])

    // Session env=1 must not leak into a routed provider whose own env omits the flag.
    requests.length = 0
    process.env.CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX = '1'
    const codingPlanRoute = {
      providerId: 'coding-plan-fixture',
      providerName: 'Coding Plan Fixture',
      model: 'coding-model',
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
        ANTHROPIC_API_KEY: 'coding-plan-route-key',
      },
    }

    for await (const _ of withAgentProviderRoute(codingPlanRoute, (async function* () {
      await sideQuery({
        model: 'coding-model',
        system: 'Coding plan side prompt.',
        messages: [{ role: 'user', content: 'Classify' }],
        max_tokens: 64,
        thinking: false,
        querySource: 'permission_explainer',
      })
      yield 1
    })())) {
      // Drain generator.
    }
    expect(requests).toHaveLength(1)
    expect(systemTexts(requests[0])).toEqual([
      "You are Claude Code, Anthropic's official CLI for Claude.",
      'Coding plan side prompt.',
    ])
  })

  test('queryModelWithStreaming keeps the CLI prefix for Claude OAuth session requests inside a third-party SubAgent', async () => {
    delete process.env.ANTHROPIC_BASE_URL
    delete process.env.ANTHROPIC_API_KEY
    process.env.CLAUDE_CODE_OAUTH_TOKEN = 'fixture-claude-oauth-token'
    getClaudeAIOAuthTokens.cache.clear?.()
    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ includeCliSyspromptPrefix: false }),
    )
    resetSettingsCache()
    resetCliSyspromptPrefixSessionLatch()

    const capturedViaFetch: Array<{ system?: Array<{ type: string; text?: string }> | string }> = []
    const fetchOverride: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        system?: Array<{ type: string; text?: string }> | string
      }
      capturedViaFetch.push(body)
      const events = [
        {
          type: 'message_start',
          message: {
            id: 'msg_oauth_session',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-4-6',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 0 },
          },
        },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
        { type: 'content_block_stop', index: 0 },
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 1 },
        },
        { type: 'message_stop' },
      ]
      return new Response(
        events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }

    const deepseekRoute = {
      providerId: 'deepseek-fixture',
      providerName: 'DeepSeek Fixture',
      model: 'deepseek-chat',
      env: {
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
        ANTHROPIC_API_KEY: 'deepseek-route-key',
      },
    }

    for await (const _ of withAgentProviderRoute(deepseekRoute, (async function* () {
      for await (const event of queryModelWithStreaming({
        messages: [createUserMessage({ content: 'hello' })],
        systemPrompt: asSystemPrompt(['Session Claude prompt.']),
        thinkingConfig: { type: 'disabled' },
        tools: [],
        signal: new AbortController().signal,
        options: {
          model: 'claude-sonnet-4-6',
          querySource: 'repl_main_thread',
          agents: [],
          isNonInteractiveSession: false,
          hasAppendSystemPrompt: false,
          mcpTools: [],
          enablePromptCaching: false,
          fetchOverride,
          getToolPermissionContext: async () => getEmptyToolPermissionContext(),
        },
      })) {
        yield event
      }
    })())) {
      // Consume streaming API call.
    }

    expect(capturedViaFetch).toHaveLength(1)
    expect(systemTexts(capturedViaFetch[0])).toEqual([
      "You are Claude Code, Anthropic's official CLI for Claude.",
      'Session Claude prompt.',
    ])
  })
})
