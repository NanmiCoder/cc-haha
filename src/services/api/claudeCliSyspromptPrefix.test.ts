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
const { getOriginalCwd, setOriginalCwd } = await import('../../bootstrap/state.js')

const initialOriginalCwd = getOriginalCwd()

beforeAll(() => {
  setOriginalCwd(projectDir)
  enableConfigs()
})

beforeEach(() => {
  requests.length = 0
  delete process.env.CLAUDE_CODE_DISABLE_CLI_SYSPROMPT_PREFIX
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
})
