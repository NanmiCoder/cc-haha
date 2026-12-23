import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import semver from 'semver'
import {
  getIsInteractive,
  setIsInteractive,
} from '../../bootstrap/state.js'
import { CLAUDE_CODE_COMPAT_VERSION } from '../../constants/claudeCodeCompatibility.js'
import { enableConfigs } from '../../utils/config.js'
import { get3PModelCapabilityOverride } from '../../utils/model/modelSupportOverrides.js'
import { buildProviderManagedEnv } from '../../server/services/providerRuntimeEnv.js'
import { PROVIDER_PRESETS } from '../../server/config/providerPresets.js'
import type { SavedProvider } from '../../server/types/provider.js'
import { queryModelWithStreaming, queryWithModel } from './claude.js'
import { createUserMessage } from '../../utils/messages.js'
import { asSystemPrompt } from '../../utils/systemPromptType.js'
import { getEmptyToolPermissionContext } from '../../Tool.js'
import type { Message } from '../../types/message.js'

function sseEvent(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
}

function successfulResponse(model: string, withThinking = false): string {
  const textIndex = withThinking ? 1 : 0
  return [
    sseEvent('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_required_thinking',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }),
    ...(withThinking ? [
      sseEvent('content_block_start', {
        type: 'content_block_start', index: 0,
        content_block: { type: 'thinking', thinking: '', signature: '' },
      }),
      sseEvent('content_block_delta', {
        type: 'content_block_delta', index: 0,
        delta: { type: 'signature_delta', signature: 'fixture-signature' },
      }),
      sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
    ] : []),
    sseEvent('content_block_start', {
      type: 'content_block_start',
      index: textIndex,
      content_block: { type: 'text', text: '' },
    }),
    sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: textIndex,
      delta: { type: 'text_delta', text: 'OK' },
    }),
    sseEvent('content_block_stop', { type: 'content_block_stop', index: textIndex }),
    sseEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 1 },
    }),
    sseEvent('message_stop', { type: 'message_stop' }),
  ].join('')
}

function truncatedToolResponse(model: string): string {
  return [
    sseEvent('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_truncated_tool',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }),
    sseEvent('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: 'tool_truncated_write',
        name: 'Write',
        input: {},
      },
    }),
    sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: {
        type: 'input_json_delta',
        partial_json: '{"file_path":"/tmp/never-created","content":"unfinished',
      },
    }),
    sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sseEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'max_tokens', stop_sequence: null },
      usage: { output_tokens: 131_072 },
    }),
    sseEvent('message_stop', { type: 'message_stop' }),
  ].join('')
}

function hangingToolResponse(model: string): Response {
  const initialEvents = [
    sseEvent('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_hanging_tool',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }),
    sseEvent('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: 'tool_hanging_write',
        name: 'Write',
        input: {},
      },
    }),
    sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: {
        type: 'input_json_delta',
        partial_json: '{"content":"still growing',
      },
    }),
  ].join('')

  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(initialEvents))
      setTimeout(() => {
        try {
          controller.close()
        } catch {
          // The watchdog cancels the response body before this fallback close.
        }
      }, 250)
    },
  }), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const PROGRESS_EVENT_DELAY_MS = 50
const PROGRESS_IDLE_BUDGET_MS = PROGRESS_EVENT_DELAY_MS * 4

function progressingToolResponse(model: string): Response {
  const events = [
    sseEvent('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_progressing_tool',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }),
    sseEvent('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: 'tool_progressing_bash',
        name: 'Bash',
        input: {},
      },
    }),
    ...['{', '"command"', ':', '"echo OK"', '}'].map(partialJson =>
      sseEvent('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'input_json_delta', partial_json: partialJson },
      }),
    ),
    sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sseEvent('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 5 },
    }),
    sseEvent('message_stop', { type: 'message_stop' }),
  ]
  let nextEvent = 0
  let cancelled = false

  return new Response(new ReadableStream({
    async pull(controller) {
      if (nextEvent > 0) await Bun.sleep(PROGRESS_EVENT_DELAY_MS)
      if (cancelled) return
      controller.enqueue(new TextEncoder().encode(events[nextEvent]))
      nextEvent += 1
      if (nextEvent === events.length) controller.close()
    },
    cancel() {
      cancelled = true
    },
  }), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function tricklingToolResponse(model: string): Response {
  const initialEvents = [
    sseEvent('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_trickling_tool',
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    }),
    sseEvent('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: {
        type: 'tool_use',
        id: 'tool_trickling_write',
        name: 'Write',
        input: {},
      },
    }),
    sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: '{"content":"' },
    }),
  ].join('')
  const progressEvent = sseEvent('content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: 'x' },
  })
  let sentInitialEvents = false
  let cancelled = false

  return new Response(new ReadableStream({
    async pull(controller) {
      if (sentInitialEvents) await Bun.sleep(10)
      if (cancelled) return
      controller.enqueue(new TextEncoder().encode(
        sentInitialEvents ? progressEvent : initialEvents,
      ))
      sentInitialEvents = true
    },
    cancel() {
      cancelled = true
    },
  }), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

const ENV_KEYS = [
  'NODE_ENV',
  'HOME',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  'CLAUDE_CODE_EFFORT_LEVEL',
  'CLAUDE_CODE_ALWAYS_ENABLE_EFFORT',
  'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS',
  'CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK',
  'CLAUDE_ENABLE_STREAM_WATCHDOG',
  'CLAUDE_STREAM_IDLE_TIMEOUT_MS',
  'CLAUDE_STREAM_MAX_DURATION_MS',
  'CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS',
] as const

async function captureQueryRequest({
  model,
  pinnedModel,
  capabilities,
  effortValue,
  configureCapabilityOverrides = true,
  globalThinkingEnabled,
  provider,
  responseFactory,
  continuationSystemPrompts,
  thinkingBudget,
  localProxy = false,
  env,
}: {
  model: string
  pinnedModel?: string
  capabilities?: string
  effortValue?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  configureCapabilityOverrides?: boolean
  globalThinkingEnabled?: boolean
  provider?: SavedProvider
  responseFactory?: (model: string, body: Record<string, unknown>, headers: Headers) => Response
  continuationSystemPrompts?: string[][]
  thinkingBudget?: number
  localProxy?: boolean
  env?: Readonly<Record<string, string | undefined>>
}): Promise<{
  content: unknown
  apiError: string | undefined
  error: string | undefined
  requests: Array<Record<string, unknown>>
  requestHeaders: Array<Headers>
}> {
  const requests: Array<Record<string, unknown>> = []
  const requestHeaders: Array<Headers> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      requestHeaders.push(new Headers(request.headers))
      const body = await request.json() as Record<string, unknown>
      requests.push(body)
      return responseFactory?.(model, body, request.headers) ?? new Response(successfulResponse(model), {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })
  const configDir = await mkdtemp(join(tmpdir(), 'cc-haha-required-thinking-'))
  const managedEnv = provider
    ? buildProviderManagedEnv({
        ...provider,
        baseUrl: `http://127.0.0.1:${server.port}`,
      })
    : {}
  const requestedEnv = { ...managedEnv, ...env }
  const envKeys = [...new Set([...ENV_KEYS, ...Object.keys(requestedEnv)])]
  const originalEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]))
  const globals = globalThis as typeof globalThis & { MACRO?: { BUILD_TIME: string } }
  const originalMacro = globals.MACRO
  const originalIsInteractive = getIsInteractive()

  try {
    globals.MACRO = { BUILD_TIME: '' }
    setIsInteractive(false)
    process.env.NODE_ENV = 'production'
    process.env.HOME = configDir
    process.env.CLAUDE_CONFIG_DIR = configDir
    if (globalThinkingEnabled !== undefined) {
      await writeFile(
        join(configDir, 'settings.json'),
        JSON.stringify({ alwaysThinkingEnabled: globalThinkingEnabled }),
      )
    }
    delete process.env.CLAUDE_CODE_USE_BEDROCK
    delete process.env.CLAUDE_CODE_USE_VERTEX
    delete process.env.CLAUDE_CODE_USE_FOUNDRY
    delete process.env.CLAUDE_CODE_EFFORT_LEVEL
    delete process.env.CLAUDE_CODE_ALWAYS_ENABLE_EFFORT
    delete process.env.CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS
    process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}${localProxy ? "/proxy/providers/fixture" : ""}`
    delete process.env.ANTHROPIC_AUTH_TOKEN
    process.env.ANTHROPIC_API_KEY = 'loopback-test-key'
    process.env.ANTHROPIC_MODEL = model
    delete process.env.ANTHROPIC_DEFAULT_FABLE_MODEL
    delete process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL
    delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL
    delete process.env.ANTHROPIC_DEFAULT_OPUS_MODEL
    delete process.env.ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES
    delete process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES
    delete process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES
    delete process.env.ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES
    if (configureCapabilityOverrides && capabilities !== undefined) {
      process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = pinnedModel ?? model
      process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES =
        capabilities
    }
    for (const [key, value] of Object.entries(requestedEnv)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    clearCapabilityCache()
    enableConfigs()

    const options = {
      model,
      querySource: 'insights' as const,
      agents: [],
      isNonInteractiveSession: true,
      hasAppendSystemPrompt: false,
      mcpTools: [],
      effortValue,
    }
    let result
    if (continuationSystemPrompts || thinkingBudget !== undefined) {
      const history: Message[] = []
      for (const [index, systemPrompt] of [[], ...(continuationSystemPrompts ?? [])].entries()) {
        history.push(createUserMessage({ content: index === 0 ? 'Reply exactly OK' : 'Continue' }))
        const assistants = []
        for await (const message of queryModelWithStreaming({
          messages: history,
          systemPrompt: asSystemPrompt(systemPrompt),
          thinkingConfig: thinkingBudget === undefined
            ? { type: 'disabled' }
            : { type: 'enabled', budgetTokens: thinkingBudget },
          tools: [],
          signal: new AbortController().signal,
          options: {
            ...options,
            enablePromptCaching: false,
            getToolPermissionContext: async () => getEmptyToolPermissionContext(),
          },
        })) {
          if (message.type === 'assistant') assistants.push(message)
        }
        history.push(...assistants)
        result = assistants.at(-1)
      }
    } else {
      result = await queryWithModel({
        userPrompt: 'Reply exactly OK',
        signal: new AbortController().signal,
        options,
      })
    }
    if (!result) throw new Error('No assistant response received')

    return {
      content: result.message.content,
      apiError: result.apiError,
      error: result.error,
      requests,
      requestHeaders,
    }
  } finally {
    for (const key of envKeys) {
      const value = originalEnv[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (originalMacro === undefined) delete globals.MACRO
    else globals.MACRO = originalMacro
    setIsInteractive(originalIsInteractive)
    server.stop(true)
    clearCapabilityCache()
    await rm(configDir, { recursive: true, force: true })
  }
}

test('does not replay a policy-blocked stream through non-streaming fallback', async () => {
  let calls = 0
  const result = await captureQueryRequest({
    model: 'gpt-6-astra',
    continuationSystemPrompts: [],
    responseFactory: model => {
      calls += 1
      return new Response(calls === 1 ? sseEvent('error', {
        type: 'error',
        error: { type: 'permission_error', code: 'cyber_policy', message: 'Request blocked by safety policy' },
      }) : successfulResponse(model), {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })
  expect(result.requests).toHaveLength(1)
  expect(JSON.stringify(result.content)).toContain('Request blocked by safety policy')
})

test('keeps required-thinking models enabled when the caller requests disabled thinking', async () => {
  const { content, requests } = await captureQueryRequest({
    model: 'k3',
    capabilities: 'thinking,required_thinking,effort,max_effort',
  })

  expect(content).toEqual([{ type: 'text', text: 'OK' }])
  expect(requests).toHaveLength(1)
  expect(requests[0]?.model).toBe('k3')
  expect(requests[0]?.thinking).toMatchObject({ type: 'enabled' })
}, 10_000)

for (const slot of ['sonnet', 'opus'] as const) {
  test(`OpenRouter ${slot} preserves its model ID and required thinking when thinking is disabled`, async () => {
    const preset = PROVIDER_PRESETS.find(candidate => candidate.id === 'openrouter')!
    const model = preset.defaultModels[slot]
    const { content, requests, requestHeaders } = await captureQueryRequest({
      model,
      provider: {
        id: 'openrouter-request-fixture', presetId: preset.id, name: preset.name,
        baseUrl: preset.baseUrl, apiFormat: preset.apiFormat, authStrategy: preset.authStrategy,
        apiKey: 'fake-openrouter-key', models: preset.defaultModels,
      },
      configureCapabilityOverrides: false,
      globalThinkingEnabled: false,
    })

    expect(content).toEqual([{ type: 'text', text: 'OK' }])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe(model)
    expect(requests[0]?.thinking).toEqual({ type: 'adaptive' })
    expect(requests[0]?.max_tokens).toBe(128_000)
    expect(requestHeaders[0]?.get('authorization')).toBe('Bearer fake-openrouter-key')
    expect(requestHeaders[0]?.get('x-api-key')).toBeNull()
  }, 10_000)
}

for (const slot of ['opus', 'sonnet', 'fable'] as const) {
  test(`ModelGo ${slot} preserves its dotted model ID and required thinking when thinking is disabled`, async () => {
    const preset = PROVIDER_PRESETS.find(candidate => candidate.id === 'modelgo')!
    const model = preset.defaultModels[slot]!
    const { content, requests, requestHeaders } = await captureQueryRequest({
      model,
      provider: {
        id: 'modelgo-request-fixture', presetId: preset.id, name: preset.name,
        baseUrl: preset.baseUrl, apiFormat: preset.apiFormat, authStrategy: preset.authStrategy,
        apiKey: 'fake-modelgo-key', models: preset.defaultModels,
      },
      configureCapabilityOverrides: false,
      globalThinkingEnabled: false,
    })

    expect(content).toEqual([{ type: 'text', text: 'OK' }])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe(model)
    expect(requests[0]?.thinking).toEqual(
      slot === 'fable'
        ? { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } }
        : { type: 'adaptive' },
    )
    expect(requests[0]?.max_tokens).toBe(128_000)
    expect(requestHeaders[0]?.get('authorization')).toBe('Bearer fake-modelgo-key')
    expect(requestHeaders[0]?.get('x-api-key')).toBeNull()
  }, 10_000)
}

for (const slot of ['opus', 'sonnet', 'fable'] as const) {
  test(`Code Duo ${slot} preserves its model ID and required thinking when thinking is disabled`, async () => {
    const preset = PROVIDER_PRESETS.find(candidate => candidate.id === 'codeduo')!
    const model = preset.defaultModels[slot]!
    const { content, requests, requestHeaders } = await captureQueryRequest({
      model,
      provider: {
        id: 'codeduo-request-fixture', presetId: preset.id, name: preset.name,
        baseUrl: preset.baseUrl, apiFormat: preset.apiFormat, authStrategy: preset.authStrategy,
        apiKey: 'fake-codeduo-key', models: preset.defaultModels,
      },
      configureCapabilityOverrides: false,
      globalThinkingEnabled: false,
    })

    expect(content).toEqual([{ type: 'text', text: 'OK' }])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe(model)
    expect(requests[0]?.thinking).toEqual(
      slot === 'fable'
        ? { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } }
        : { type: 'adaptive' },
    )
    expect(requests[0]?.max_tokens).toBe(128_000)
    expect(requestHeaders[0]?.get('authorization')).toBe('Bearer fake-codeduo-key')
    expect(requestHeaders[0]?.get('x-api-key')).toBeNull()
  }, 10_000)
}

for (const effortValue of ['xhigh', 'max'] as const) {
  test(`OpenRouter Haiku caps ${effortValue} effort when thinking is disabled`, async () => {
    const preset = PROVIDER_PRESETS.find(candidate => candidate.id === 'openrouter')!
    const model = preset.defaultModels.haiku
    const { content, requests } = await captureQueryRequest({
      model,
      provider: {
        id: 'openrouter-haiku-fixture', presetId: preset.id, name: preset.name,
        baseUrl: preset.baseUrl, apiFormat: preset.apiFormat, authStrategy: preset.authStrategy,
        apiKey: 'fake-openrouter-key', models: preset.defaultModels,
      },
      configureCapabilityOverrides: false,
      globalThinkingEnabled: false,
      effortValue,
    })
    expect(content).toEqual([{ type: 'text', text: 'OK' }])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe(model)
    expect(requests[0]?.thinking).toEqual({ type: 'disabled' })
    expect(requests[0]?.output_config).toEqual({ effort: 'high' })
  }, 10_000)
}

test('derives GLM 5.3 standard API request controls from the provider-managed environment', async () => {
  const provider = {
    id: 'provider-zhipu',
    presetId: 'zhipuglm',
    name: 'Zhipu GLM',
    apiKey: 'loopback-test-key',
    authStrategy: 'auth_token',
    baseUrl: 'https://open.bigmodel.cn/api/anthropic',
    apiFormat: 'anthropic',
    runtimeKind: 'anthropic_compatible',
    models: {
      main: 'glm-5.3-flash[1m]',
      haiku: 'glm-5.3-flash[1m]',
      sonnet: 'glm-5.3[1m]',
      opus: 'glm-5.3[1m]',
    },
  } satisfies SavedProvider

  const { content, requests } = await captureQueryRequest({
    model: 'glm-5.3-flash[1m]',
    provider,
    configureCapabilityOverrides: false,
    globalThinkingEnabled: false,
    effortValue: 'low',
    responseFactory: (model, body) => {
      const thinking = body.thinking as { type?: unknown } | undefined
      const outputConfig = body.output_config as { effort?: unknown } | undefined
      if (
        thinking?.type !== 'enabled' ||
        !['low', 'high', 'max'].includes(String(outputConfig?.effort))
      ) {
        return Response.json({
          type: 'error',
          error: {
            type: 'invalid_request_error',
            code: '1210',
            message: '[1210][API 调用参数有误，请检查文档。]',
          },
        }, { status: 400 })
      }
      return new Response(successfulResponse(model), {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })

  expect(content).toEqual([{ type: 'text', text: 'OK' }])
  expect(requests).toHaveLength(1)
  expect(requests[0]?.model).toBe('glm-5.3-flash')
  expect(requests[0]?.thinking).toMatchObject({ type: 'enabled' })
  expect(requests[0]?.output_config).toEqual({ effort: 'low' })
}, 10_000)

test('keeps request effort when thinking is explicitly disabled', async () => {
  const { requests } = await captureQueryRequest({
    model: 'effort-model',
    capabilities: 'thinking,effort,max_effort',
    effortValue: 'low',
  })

  expect(requests).toHaveLength(1)
  expect(requests[0]?.thinking).toEqual({ type: 'disabled' })
  expect(requests[0]?.output_config).toEqual({ effort: 'low' })
}, 10_000)

test('sends effort through the final request when a pinned model adds a 1M marker', async () => {
  const { requests, requestHeaders } = await captureQueryRequest({
    model: 'deepseek-v4-flash',
    pinnedModel: 'deepseek-v4-flash[1m]',
    capabilities: 'thinking,effort,adaptive_thinking,xhigh_effort,max_effort',
    effortValue: 'low',
  })

  expect(requests).toHaveLength(1)
  expect(requests[0]?.model).toBe('deepseek-v4-flash')
  expect(requests[0]?.output_config).toEqual({ effort: 'low' })
  expect(requests[0]?.thinking).toEqual({ type: 'disabled' })
  expect(requestHeaders[0]?.get('anthropic-beta')).toContain('effort-2025-11-24')
}, 10_000)

test('keeps explicit GPT effort in the final direct-relay request when beta headers are disabled', async () => {
  const { requests, requestHeaders } = await captureQueryRequest({
    model: 'gpt-5.6-sol[1m]',
    configureCapabilityOverrides: false,
    effortValue: 'xhigh',
    env: {
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: '1',
    },
  })

  expect(requests).toHaveLength(1)
  expect(requests[0]?.model).toBe('gpt-5.6-sol')
  expect(requests[0]?.output_config).toEqual({ effort: 'xhigh' })
  expect(requestHeaders[0]?.get('anthropic-beta')).toBeNull()
}, 10_000)

test('normalizes a disabled parent thinking mode to adaptive for Fable', async () => {
  const { requests } = await captureQueryRequest({
    model: 'claude-fable-5',
    configureCapabilityOverrides: false,
  })

  expect(requests).toHaveLength(1)
  expect(requests[0]?.thinking).toEqual({ type: 'adaptive' })
  expect(requests[0]?.thinking).not.toEqual({ type: 'disabled' })
}, 10_000)

for (const [fableModel, disableBetas, disableAdaptive] of [
  ['claude-fable-5-1', false, false], ['claude-fable-5-1', true, false], ['claude-fable-5-1', false, true],
  ['claude-fable-5-2', false, false], ['claude-fable-5-2', true, false], ['claude-fable-5-2', false, true],
] as const) {
  test(`keeps ${fableModel} replay usable after a system change (disable betas: ${disableBetas}, adaptive: ${disableAdaptive})`, async () => {
    let originalSystem: string | undefined
    let responseIndex = 0
    const { content, requests, requestHeaders } = await captureQueryRequest({
      model: fableModel,
      configureCapabilityOverrides: false,
      continuationSystemPrompts: [[], ['Additional working directories: /tmp/project-two']],
      env: {
        CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: disableBetas ? '1' : undefined,
        CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: disableAdaptive ? '1' : undefined,
      },
      responseFactory: (model, body, headers) => {
        const system = JSON.stringify(body.system)
        const changed = originalSystem !== undefined && system !== originalSystem
        originalSystem ??= system
        const thinking = body.thinking as { block_binding?: { prefix_mismatch_behavior?: string } }
        if (changed && (
          thinking?.block_binding?.prefix_mismatch_behavior !== 'drop_block' ||
          !headers.get('anthropic-beta')?.includes('thinking-binding-controls-2026-08-01')
        )) {
          return Response.json({ type: 'error', error: {
            type: 'invalid_request_error', message: 'The block is bound to a different conversation',
          } }, { status: 400 })
        }
        const response = successfulResponse(model, true).replaceAll('msg_required_thinking', `msg_replay_${responseIndex++}`)
        return new Response(response, { headers: { 'content-type': 'text/event-stream' } })
      },
    })

    expect(content).toContainEqual({ type: 'text', text: 'OK' })
    expect(requests).toHaveLength(3)
    for (let index = 0; index < requests.length; index++) {
      expect(requests[index]?.model).toBe(fableModel)
      expect(requests[index]?.thinking).toEqual({
        type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' },
      })
      expect(requestHeaders[index]?.get('anthropic-beta')).toContain('thinking-binding-controls-2026-08-01')
    }
    for (const request of requests.slice(1)) {
      expect(JSON.stringify(request.messages)).toContain('fixture-signature')
    }
  }, 10_000)
}

test('drops a tool call truncated at the output-token boundary', async () => {
  const { content, apiError, error, requests } = await captureQueryRequest({
    model: 'deepseek-v4-flash',
    configureCapabilityOverrides: false,
    responseFactory: model => new Response(truncatedToolResponse(model), {
      headers: { 'content-type': 'text/event-stream' },
    }),
  })

  expect(requests).toHaveLength(1)
  expect(content).toEqual([
    expect.objectContaining({
      type: 'text',
      text: expect.stringContaining('tool call was truncated'),
    }),
  ])
  expect(content).not.toContainEqual(expect.objectContaining({ type: 'tool_use' }))
  expect(apiError).toBeUndefined()
  expect(error).toBe('max_output_tokens')
}, 10_000)

test('aborts a tool input that stops progressing without completing', async () => {
  const { content, error, requests } = await captureQueryRequest({
    model: 'deepseek-v4-flash',
    configureCapabilityOverrides: false,
    responseFactory: hangingToolResponse,
    env: {
      CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
      CLAUDE_ENABLE_STREAM_WATCHDOG: '1',
      CLAUDE_STREAM_IDLE_TIMEOUT_MS: '1000',
      CLAUDE_STREAM_MAX_DURATION_MS: '1000',
      CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS: '20',
    },
  })

  expect(requests).toHaveLength(1)
  expect(content).toEqual([
    expect.objectContaining({
      type: 'text',
      text: expect.stringContaining('Tool input generation exceeded'),
    }),
  ])
  expect(error).toBe('server_error')
}, 10_000)

test('allows a progressing tool input to outlive its inactivity budget', async () => {
  const { content, error, requests } = await captureQueryRequest({
    model: 'deepseek-v4-flash',
    configureCapabilityOverrides: false,
    responseFactory: progressingToolResponse,
    env: {
      CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
      CLAUDE_ENABLE_STREAM_WATCHDOG: '1',
      CLAUDE_STREAM_IDLE_TIMEOUT_MS: '1000',
      CLAUDE_STREAM_MAX_DURATION_MS: '1000',
      // Five JSON chunks plus the closing event outlive this idle budget,
      // while individual gaps tolerate instrumentation/scheduler overhead.
      CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS: String(PROGRESS_IDLE_BUDGET_MS),
    },
  })

  expect(requests).toHaveLength(1)
  expect(content).toEqual([
    expect.objectContaining({
      type: 'tool_use',
      name: 'Bash',
      input: { command: 'echo OK' },
    }),
  ])
  expect(error).toBeUndefined()
}, 10_000)

test('bounds a tool input that keeps progressing but never completes', async () => {
  const { content, error, requests } = await captureQueryRequest({
    model: 'deepseek-v4-flash',
    configureCapabilityOverrides: false,
    responseFactory: tricklingToolResponse,
    env: {
      CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
      CLAUDE_ENABLE_STREAM_WATCHDOG: '1',
      CLAUDE_STREAM_IDLE_TIMEOUT_MS: '1000',
      CLAUDE_STREAM_MAX_DURATION_MS: '200',
      CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS: '100',
    },
  })

  expect(requests).toHaveLength(1)
  expect(content).toEqual([
    expect.objectContaining({
      type: 'text',
      text: expect.stringContaining('Stream max duration exceeded'),
    }),
  ])
  expect(error).toBe('server_error')
}, 10_000)

// The upstream emits tool JSON one complete key/value at a time and only pings
// while a long value (a file `content`) is being generated. The SDK drops pings,
// so the client sees a silent gap either inside the tool input or after it.
function silentGapToolResponse(
  gap: 'inside_tool_input' | 'after_tool_input',
  gapMs: number,
) {
  return (model: string): Response => {
    const encoder = new TextEncoder()
    const toolEvents = (partialJson: string) => sseEvent('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: partialJson },
    })
    const start = [
      sseEvent('message_start', {
        type: 'message_start',
        message: {
          id: 'msg_silent_tool_value',
          type: 'message',
          role: 'assistant',
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      }),
      sseEvent('content_block_start', {
        type: 'content_block_start',
        index: 0,
        content_block: {
          type: 'tool_use',
          id: 'tool_silent_value',
          name: 'Bash',
          input: {},
        },
      }),
      toolEvents('{"command":'),
    ]
    const closeTool = [
      toolEvents('"echo OK"}'),
      sseEvent('content_block_stop', { type: 'content_block_stop', index: 0 }),
    ]
    const finish = [
      sseEvent('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'tool_use', stop_sequence: null },
        usage: { output_tokens: 5 },
      }),
      sseEvent('message_stop', { type: 'message_stop' }),
    ]
    const beforeGap = gap === 'inside_tool_input' ? start : [...start, ...closeTool]
    const afterGap = gap === 'inside_tool_input' ? [...closeTool, ...finish] : finish
    let timer: ReturnType<typeof setInterval> | undefined
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(beforeGap.join('')))
        const startedAt = Date.now()
        timer = setInterval(() => {
          try {
            if (Date.now() - startedAt >= gapMs) {
              clearInterval(timer)
              controller.enqueue(encoder.encode(afterGap.join('')))
              controller.close()
              return
            }
            controller.enqueue(encoder.encode(sseEvent('ping', { type: 'ping' })))
          } catch {
            // The watchdog cancels the response body.
            clearInterval(timer)
          }
        }, 40)
      },
      cancel() {
        if (timer) clearInterval(timer)
      },
    }), {
      headers: { 'content-type': 'text/event-stream' },
    })
  }
}

// Desktop ratio: idle (240s) is shorter than the tool-input budget, which
// follows the request timeout. The silent gap falls between the two.
const SILENT_GAP_ENV = {
  CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
  CLAUDE_ENABLE_STREAM_WATCHDOG: '1',
  CLAUDE_STREAM_IDLE_TIMEOUT_MS: '300',
  CLAUDE_STREAM_MAX_DURATION_MS: '10000',
  CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS: '3000',
}
const SILENT_GAP_MS = 600

test('lets a silent tool input value outlive the idle budget within its own budget (#1536)', async () => {
  const { content, error, requests } = await captureQueryRequest({
    model: 'deepseek-v4-flash',
    configureCapabilityOverrides: false,
    responseFactory: silentGapToolResponse('inside_tool_input', SILENT_GAP_MS),
    env: SILENT_GAP_ENV,
  })

  expect(requests).toHaveLength(1)
  expect(content).toEqual([
    expect.objectContaining({
      type: 'tool_use',
      name: 'Bash',
      input: { command: 'echo OK' },
    }),
  ])
  expect(error).toBeUndefined()
}, 10_000)

test('restores the idle budget once the tool input is complete (#1536)', async () => {
  const { content, error } = await captureQueryRequest({
    model: 'deepseek-v4-flash',
    configureCapabilityOverrides: false,
    responseFactory: silentGapToolResponse('after_tool_input', SILENT_GAP_MS),
    env: SILENT_GAP_ENV,
  })

  expect(content).toEqual([
    expect.objectContaining({
      type: 'text',
      text: expect.stringContaining('Provider stream stalled'),
    }),
  ])
  expect(error).toBe('server_error')
}, 10_000)

function clearCapabilityCache() {
  ;(get3PModelCapabilityOverride as typeof get3PModelCapabilityOverride & {
    cache?: { clear?: () => void }
  }).cache?.clear?.()
}


test('marks model defaults separately from explicit proxy output budgets', async () => {
  const defaults = await captureQueryRequest({ model: 'fixture-output-model', localProxy: true,
    configureCapabilityOverrides: false,
    env: { CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: undefined, CLAUDE_CODE_MAX_OUTPUT_TOKENS: undefined },
  })
  expect(defaults.requests[0]?.max_tokens).toBe(32_000)
  expect(defaults.requestHeaders[0]?.get('x-cc-haha-output-budget-source')).toBe('default')

  const configured = await captureQueryRequest({ model: 'fixture-output-model', localProxy: true,
    configureCapabilityOverrides: false,
    env: { CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: '131072', CLAUDE_CODE_MAX_OUTPUT_TOKENS: undefined },
  })
  expect(configured.requests[0]?.max_tokens).toBe(131_072)
  expect(configured.requestHeaders[0]?.get('x-cc-haha-output-budget-source')).toBe('explicit')
}, 10_000)

test('does not attach internal budget provenance to direct provider requests', async () => {
  const { requestHeaders } = await captureQueryRequest({ model: 'fixture-output-model',
    configureCapabilityOverrides: false,
  })
  expect(requestHeaders[0]?.has('x-cc-haha-output-budget-source')).toBe(false)
}, 10_000)

test('honors explicit provider output budget on direct requests without leaking provenance', async () => {
  const { requests, requestHeaders } = await captureQueryRequest({ model: 'fixture-output-model',
    configureCapabilityOverrides: false,
    env: { CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: '131072', CLAUDE_CODE_MAX_OUTPUT_TOKENS: undefined },
  })
  expect(requests[0]?.max_tokens).toBe(131_072)
  expect(requestHeaders[0]?.has('x-cc-haha-output-budget-source')).toBe(false)
}, 10_000)

test('invalid global output overrides fall back to the configured provider budget', async () => {
  for (const globalBudget of ['0', 'NaN', 'garbage', '1.5', '123bad', '64']) {
    const result = await captureQueryRequest({ model: 'fixture-output-model', localProxy: true,
      configureCapabilityOverrides: false,
      env: { CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: '96000', CLAUDE_CODE_MAX_OUTPUT_TOKENS: globalBudget },
    })
    expect(result.requests[0]?.max_tokens).toBe(globalBudget === '64' ? 64 : 96_000)
    expect(result.requestHeaders[0]?.get('x-cc-haha-output-budget-source')).toBe('explicit')
  }
}, 10_000)

for (const effortValue of ['low', 'high', 'xhigh', 'max'] as const) {
  test(`Opus 5 caps ${effortValue} effort when thinking is disabled`, async () => {
    const { requests } = await captureQueryRequest({
      model: 'claude-opus-5',
      capabilities: 'thinking,effort,adaptive_thinking,xhigh_effort,max_effort',
      effortValue,
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.thinking).toEqual({ type: 'disabled' })
    expect(requests[0]?.output_config).toEqual({
      effort: effortValue === 'xhigh' || effortValue === 'max' ? 'high' : effortValue,
    })
  }, 10_000)
}

for (const effortValue of ['medium', 'high', 'xhigh', 'max'] as const) {
  test(`Haiku 5.5 caps ${effortValue} effort when thinking is disabled`, async () => {
    const { requests } = await captureQueryRequest({
      model: 'claude-haiku-5-5',
      capabilities: 'thinking,effort,adaptive_thinking,xhigh_effort,max_effort',
      effortValue,
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.thinking).toEqual({ type: 'disabled' })
    expect(requests[0]?.output_config).toEqual({
      effort: effortValue === 'xhigh' || effortValue === 'max' ? 'high' : effortValue,
    })
  }, 10_000)
}

for (const effortValue of ['low', 'medium', 'high', 'xhigh', 'max'] as const) {
  test(`MiniMax M4 sends adaptive thinking and ${effortValue} effort`, async () => {
    const model = 'MiniMax-M4'
    const { requests } = await captureQueryRequest({
      model,
      provider: {
        id: 'minimax-test', presetId: 'minimax', name: 'MiniMax',
        apiKey: 'loopback-test-key', authStrategy: 'auth_token',
        baseUrl: 'https://provider.example.invalid',
        apiFormat: 'anthropic', runtimeKind: 'anthropic_compatible',
        models: { main: model, sonnet: model, opus: model, haiku: model },
      },
      configureCapabilityOverrides: false,
      globalThinkingEnabled: false,
      env: { CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: '1' },
      effortValue,
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe(model)
    expect(requests[0]?.thinking).toEqual({ type: 'adaptive' })
    expect(requests[0]?.output_config).toEqual({ effort: effortValue })
  }, 10_000)
}

test('Opus 5 preserves max effort with adaptive thinking enabled', async () => {
  const { requests } = await captureQueryRequest({
    model: 'claude-opus-5',
    capabilities: 'thinking,required_thinking,effort,adaptive_thinking,xhigh_effort,max_effort',
    effortValue: 'max',
  })
  expect(requests).toHaveLength(1)
  expect(requests[0]?.thinking).toEqual({ type: 'adaptive' })
  expect(requests[0]?.output_config).toEqual({ effort: 'max' })
}, 10_000)

for (const disableAdaptive of [false, true]) {
  test(`Opus 5.5 requires adaptive thinking with optional adaptive disabled=${disableAdaptive}`, async () => {
    const { content, requests, requestHeaders } = await captureQueryRequest({
      model: 'claude-opus-5-5',
      configureCapabilityOverrides: false,
      globalThinkingEnabled: false,
      env: {
        CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: disableAdaptive ? '1' : undefined,
        CLAUDE_CODE_ATTRIBUTION_HEADER: '1',
        CLAUDE_CODE_ALWAYS_ENABLE_EFFORT: '1',
      },
    })
    expect(content).toContainEqual({ type: 'text', text: 'OK' })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe('claude-opus-5-5')
    expect(requests[0]?.thinking).toEqual({ type: 'adaptive' })
    expect(requests[0]?.max_tokens).toBe(128_000)
    expect(requests[0]?.output_config).toEqual({ effort: 'medium' })
    expect(requestHeaders[0]?.get('anthropic-beta')).not.toContain('thinking-binding-controls-2026-08-01')
    expect(requestHeaders[0]?.get('user-agent')).toContain(
      `claude-cli/${CLAUDE_CODE_COMPAT_VERSION} (external, cli`,
    )
    expect(JSON.stringify(requests[0]?.system)).toContain(
      `cc_version=${CLAUDE_CODE_COMPAT_VERSION}`,
    )
    expect(JSON.stringify(requests[0]?.system)).toContain('cc_entrypoint=cli;')
    // The SDK release the Claude Code CLI ships (2.1.321 uses 0.128.0); its
    // stainless headers are part of the request's client identity.
    expect(requestHeaders[0]?.get('x-stainless-package-version')).toBe('0.128.0')
  }, 10_000)
}

test('Fable 5.2 sends >= 2.1.290 Claude Code wire identity on streaming requests', async () => {
  const { content, requests, requestHeaders } = await captureQueryRequest({
    model: 'claude-fable-5-2',
    configureCapabilityOverrides: false,
    env: {
      CLAUDE_CODE_ATTRIBUTION_HEADER: '1',
    },
    responseFactory: (model, body, headers) => {
      const uaVersion = headers.get('user-agent')?.match(/^claude-cli\/(\d+\.\d+\.\d+)\b/)?.[1]
      const ccVersion = JSON.stringify(body.system).match(
        /x-anthropic-billing-header: cc_version=(\d+\.\d+\.\d+)\.[0-9a-f]+; cc_entrypoint=cli;/,
      )?.[1]
      if (!uaVersion || !ccVersion || semver.lt(uaVersion, '2.1.290') || semver.lt(ccVersion, '2.1.290')) {
        return Response.json({
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message: `Claude Code ${uaVersion ?? ccVersion ?? 'unknown'} does not support this model; version 2.1.290 or newer is required. Run 'claude update', or update the Claude desktop app, then try again.`,
          },
        }, { status: 400 })
      }
      return new Response(successfulResponse(model), {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })

  expect(content).toContainEqual({ type: 'text', text: 'OK' })
  expect(requests).toHaveLength(1)
  expect(requests[0]?.model).toBe('claude-fable-5-2')
  expect(semver.gte(CLAUDE_CODE_COMPAT_VERSION, '2.1.290')).toBe(true)
  expect(requestHeaders[0]?.get('user-agent')).toContain(
    `claude-cli/${CLAUDE_CODE_COMPAT_VERSION} (external, cli`,
  )
  expect(JSON.stringify(requests[0]?.system)).toContain(
    `cc_version=${CLAUDE_CODE_COMPAT_VERSION}.`,
  )
  expect(JSON.stringify(requests[0]?.system)).toContain('cc_entrypoint=cli;')
  expect(requestHeaders[0]?.get('x-stainless-package-version')).toBe('0.128.0')
}, 10_000)

for (const disableAdaptive of [false, true]) {
  test(`Sonnet 5.5 never sends disabled thinking, with optional adaptive disabled=${disableAdaptive}`, async () => {
    const { content, requests } = await captureQueryRequest({
      model: 'claude-sonnet-5-5',
      configureCapabilityOverrides: false,
      globalThinkingEnabled: false,
      env: {
        CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: disableAdaptive ? '1' : undefined,
        CLAUDE_CODE_ALWAYS_ENABLE_EFFORT: '1',
      },
    })
    expect(content).toContainEqual({ type: 'text', text: 'OK' })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe('claude-sonnet-5-5')
    expect(requests[0]?.thinking).toEqual({ type: 'adaptive' })
    expect(requests[0]?.max_tokens).toBe(128_000)
    expect(requests[0]?.output_config).toEqual({ effort: 'medium' })
  }, 10_000)
}

test('Opus 5.5 keeps adaptive thinking on a provider when optional adaptive thinking is disabled', async () => {
  // Generic provider capabilities omit required_thinking; a user-level
  // CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING must not turn that into budget thinking.
  const provider = {
    id: 'provider-modelflare',
    presetId: 'custom',
    name: 'Modelflare',
    apiKey: 'loopback-test-key',
    authStrategy: 'auth_token',
    baseUrl: 'https://provider.example.invalid',
    apiFormat: 'anthropic',
    runtimeKind: 'anthropic_compatible',
    models: {
      main: 'claude-opus-5-5[1m]',
      haiku: 'claude-haiku-5-5[1m]',
      sonnet: 'claude-sonnet-5-5[1m]',
      opus: 'claude-opus-5-5[1m]',
    },
  } satisfies SavedProvider

  const { content, requests } = await captureQueryRequest({
    model: 'claude-opus-5-5[1m]',
    provider,
    configureCapabilityOverrides: false,
    thinkingBudget: 2048,
    env: { CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: '1' },
    responseFactory: (model, body) => {
      if ((body.thinking as { type?: unknown } | undefined)?.type !== 'adaptive') {
        return Response.json({
          type: 'error',
          error: {
            type: 'invalid_request_error',
            message: 'claude-opus-5-5 requires adaptive thinking; omit thinking or use thinking.type=adaptive and output_config.effort',
          },
        }, { status: 400 })
      }
      return new Response(successfulResponse(model), {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })

  expect(content).toEqual([{ type: 'text', text: 'OK' }])
  expect(requests).toHaveLength(1)
  expect(requests[0]?.thinking).toEqual({ type: 'adaptive' })
}, 10_000)

// Optional adaptive opt-out on a provider-managed environment. Claude models the
// API rejects budget_tokens for keep adaptive; every other model keeps the
// requested manual budget exactly as before.
const MANUAL_BUDGET = { type: 'enabled', budget_tokens: 2048 }
for (const [model, expectedThinking] of [
  ['claude-opus-5-5', { type: 'adaptive' }],
  ['claude-sonnet-5-5', { type: 'adaptive' }],
  ['claude-haiku-5-5', { type: 'adaptive' }],
  ['claude-fable-5-2', { type: 'adaptive' }],
  ['claude-fable-5-1', { type: 'adaptive' }],
  ['claude-opus-5', { type: 'adaptive' }],
  ['claude-sonnet-5', { type: 'adaptive' }],
  ['claude-opus-4-8', { type: 'adaptive' }],
  ['claude-opus-4-7', { type: 'adaptive' }],
  ['claude-opus-4-6', MANUAL_BUDGET],
  ['claude-sonnet-4-6', MANUAL_BUDGET],
  ['deepseek-v4-pro', MANUAL_BUDGET],
  ['minimax-m3', MANUAL_BUDGET],
  ['glm-5.3', MANUAL_BUDGET],
  ['kimi-k3', MANUAL_BUDGET],
  ['doubao-seed-2-0-pro', MANUAL_BUDGET],
  ['hunyuan-t1-latest', MANUAL_BUDGET],
] as const) {
  test(`${model} thinking with optional adaptive disabled on a provider`, async () => {
    const provider = {
      id: 'provider-anthropic-compatible',
      presetId: 'custom',
      name: 'Anthropic compatible',
      apiKey: 'loopback-test-key',
      authStrategy: 'auth_token',
      baseUrl: 'https://provider.example.invalid',
      apiFormat: 'anthropic',
      runtimeKind: 'anthropic_compatible',
      models: { main: model, haiku: model, sonnet: model, opus: model },
    } satisfies SavedProvider

    const { requests } = await captureQueryRequest({
      model,
      provider,
      configureCapabilityOverrides: false,
      thinkingBudget: 2048,
      env: { CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: '1' },
    })
    expect(requests).toHaveLength(1)
    expect(requests[0]?.thinking).toMatchObject(expectedThinking)
  }, 10_000)
}

test('Opus 5.5 respects an explicit third-party capability opt-out', async () => {
  const { requests } = await captureQueryRequest({
    model: 'claude-opus-5-5',
    capabilities: '',
    globalThinkingEnabled: false,
  })
  expect(requests).toHaveLength(1)
  expect(requests[0]?.thinking).toBeUndefined()
  expect(requests[0]?.output_config).toBeUndefined()
}, 10_000)

for (const budget of [1, 100, 1000, 1024, 1025, 4096]) {
  test(`keeps direct output budget ${budget} compatible with optional manual thinking`, async () => {
    const { requests, requestHeaders, apiError } = await captureQueryRequest({
      model: 'claude-sonnet-4-20250514',
      configureCapabilityOverrides: false,
      thinkingBudget: 2048,
      env: { CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: String(budget), CLAUDE_CODE_MAX_OUTPUT_TOKENS: undefined },
    })
    expect(apiError).toBeUndefined()
    expect(requests[0]?.max_tokens).toBe(budget)
    expect(requests[0]?.thinking).toEqual(budget <= 1024
      ? { type: 'disabled' }
      : { type: 'enabled', budget_tokens: Math.min(2048, budget - 1) })
    expect(requests[0]?.temperature).toBe(budget <= 1024 ? 1 : undefined)
    expect(requestHeaders[0]?.has('x-cc-haha-output-budget-source')).toBe(false)
  })
}

test('retains required adaptive thinking with a small direct output budget', async () => {
  const { requests } = await captureQueryRequest({
    model: 'claude-opus-5-5',
    configureCapabilityOverrides: false,
    env: { CLAUDE_CODE_PROVIDER_MAX_OUTPUT_TOKENS: '100', CLAUDE_CODE_MAX_OUTPUT_TOKENS: undefined },
  })
  expect(requests[0]?.max_tokens).toBe(100)
  expect(requests[0]?.thinking).toMatchObject({ type: 'adaptive' })
})
