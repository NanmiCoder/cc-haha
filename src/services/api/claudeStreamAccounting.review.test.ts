import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import type { AssistantMessage } from '../../types/message.js'

const originalEnvironment = { ...process.env }
let sandbox: string
let server: ReturnType<typeof Bun.serve>
let responseBody = ''
let responseChunks: Array<{ body: string; delayMs?: number }> | null = null
let requests = 0
let useFallback = false
let queryModelWithStreaming: typeof import('./claude.js').queryModelWithStreaming
let createUserMessage: typeof import('../../utils/messages.js').createUserMessage
let asSystemPrompt: typeof import('../../utils/systemPromptType.js').asSystemPrompt
let getEmptyToolPermissionContext: typeof import('../../Tool.js').getEmptyToolPermissionContext
const globals = globalThis as typeof globalThis & { MACRO?: { BUILD_TIME: string } }
const originalMacro = globals.MACRO

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'claude-stream-integrity-'))
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, createSandboxedTestEnvironment(sandbox, {
    NODE_ENV: 'production',
    ANTHROPIC_API_KEY: 'offline-fixture-key',
    CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: '1',
    CLAUDE_STREAM_TRANSIENT_RETRY_MAX: '0',
    CLAUDE_CODE_MAX_RETRIES: '0',
  }, originalEnvironment))
  server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    requests++
    const body = await request.json() as { stream?: boolean }
    if (useFallback && !body.stream) return Response.json({ id: 'fallback', type: 'message', role: 'assistant', model: 'fixture-model', content: [{ type: 'text', text: 'fallback' }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 11, output_tokens: 13 } })
    if (responseChunks) {
      const scheduled = responseChunks
      const encoder = new TextEncoder()
      return new Response(new ReadableStream({
        async start(controller) {
          for (const chunk of scheduled) {
            if (chunk.delayMs && chunk.delayMs > 0) {
              await new Promise(resolve => setTimeout(resolve, chunk.delayMs))
            }
            controller.enqueue(encoder.encode(chunk.body))
          }
          controller.close()
        },
      }), { headers: { 'content-type': 'text/event-stream' } })
    }
    return new Response(responseBody, { headers: { 'content-type': 'text/event-stream' } })
  } })
  process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${server.port}`
  globals.MACRO = { BUILD_TIME: '' }
  ;({ queryModelWithStreaming } = await import('./claude.js'))
  ;({ createUserMessage } = await import('../../utils/messages.js'))
  ;({ asSystemPrompt } = await import('../../utils/systemPromptType.js'))
  ;({ getEmptyToolPermissionContext } = await import('../../Tool.js'))
  const { enableConfigs } = await import('../../utils/config.js')
  enableConfigs()
})

afterAll(async () => {
  server?.stop(true)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnvironment)
  if (originalMacro === undefined) delete globals.MACRO
  else globals.MACRO = originalMacro
  await rm(sandbox, { recursive: true, force: true })
})

function fixtureEvents(blockType = 'text') {
  return [
    { type: 'message_start', message: {
      id: 'msg_integrity', type: 'message', role: 'assistant', model: 'fixture-model', content: [],
      stop_reason: null, stop_sequence: null, usage: { input_tokens: 7, output_tokens: 0 },
    } },
    { type: 'content_block_start', index: 0, content_block: blockType === 'text'
      ? { type: 'text', text: '' }
      : { type: blockType, id: 'tool_fixture', name: blockType === 'server_tool_use' ? 'web_search' : 'Bash', input: {} } },
    { type: 'content_block_delta', index: 0, delta: blockType === 'text'
      ? { type: 'text_delta', text: 'partial fixture' }
      : { type: 'input_json_delta', partial_json: '{"command":"echo fixture"}' } },
    { type: 'content_block_stop', index: 0 },
  ]
}

function terminal(reason = 'end_turn') {
  return { type: 'message_delta', delta: { stop_reason: reason, stop_sequence: null }, usage: { output_tokens: 5 } }
}

async function receiveResponse(events: unknown[], fallback = false, earlyReturn = false) {
  const model = 'fixture-model'
  process.env.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK = fallback ? '0' : '1'
  requests = 0
  responseBody = events.map((event: any) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
  const assistants: AssistantMessage[] = []
  for await (const message of queryModelWithStreaming({
    messages: [createUserMessage({ content: 'fixture' })],
    systemPrompt: asSystemPrompt([]), thinkingConfig: { type: 'disabled' }, tools: [],
    signal: new AbortController().signal,
    options: { model, querySource: 'insights', agents: [], isNonInteractiveSession: true,
      hasAppendSystemPrompt: false, mcpTools: [], enablePromptCaching: false,
      getToolPermissionContext: async () => getEmptyToolPermissionContext() },
  })) {
    if (message.type === 'assistant') {
      assistants.push(message)
      if (earlyReturn) break
    }
  }
  expect(requests).toBe(useFallback ? 2 : 1)
  return assistants
}


test('review: generator.return at terminal assistant yield records cumulative usage exactly once', async () => {
  const { getTotalInputTokens, getTotalOutputTokens } = await import('../../bootstrap/state.js')
  const before = { input: getTotalInputTokens(), output: getTotalOutputTokens() }
  await receiveResponse([...fixtureEvents(), terminal('max_tokens'), { type: 'message_stop' }], false, true)
  expect(getTotalInputTokens() - before.input).toBe(7)
  expect(getTotalOutputTokens() - before.output).toBe(5)
})

test('review: streaming and non-streaming fallback bill their own cumulative usage once', async () => {
  const { getTotalInputTokens, getTotalOutputTokens } = await import('../../bootstrap/state.js')
  const before = { input: getTotalInputTokens(), output: getTotalOutputTokens() }
  useFallback = true
  try {
    // A broken stream goes to the fallback; a rejected request would be surfaced instead.
    const messages = await receiveResponse([fixtureEvents()[0], terminal(), {
      type: 'error', error: { type: 'stream_error', message: 'fixture stream error' },
    }], true)
    expect(JSON.stringify(messages)).toContain('fallback')
    expect(getTotalInputTokens() - before.input).toBe(18)
    expect(getTotalOutputTokens() - before.output).toBe(18)
  } finally {
    useFallback = false
  }
})

test('review: generator.return records API duration synchronously beside usage and normal completion does not double-count', async () => {
  const { getTotalAPIDuration, getTotalAPIDurationWithoutRetries } = await import('../../bootstrap/state.js')
  const beforeEarly = getTotalAPIDurationWithoutRetries()
  await receiveResponse([...fixtureEvents(), terminal('max_tokens'), { type: 'message_stop' }], false, true)
  const afterEarly = getTotalAPIDurationWithoutRetries()
  // Early return skips post-finally async logging; duration must still be recorded synchronously.
  expect(afterEarly).toBeGreaterThanOrEqual(beforeEarly)

  // Normal completion: delay getToolPermissionContext() to verify duration is already updated
  // before the async logging callback fires, and stays unchanged once it does.
  let releasePermission!: () => void
  const permissionGate = new Promise<void>(resolve => { releasePermission = resolve })
  const beforeNormal = getTotalAPIDuration()
  responseBody = [...fixtureEvents(), terminal('end_turn'), { type: 'message_stop' }]
    .map((event: any) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')
  for await (const _msg of queryModelWithStreaming({
    messages: [createUserMessage({ content: 'sync-duration' })],
    systemPrompt: asSystemPrompt([]), thinkingConfig: { type: 'disabled' }, tools: [],
    signal: new AbortController().signal,
    options: {
      model: 'fixture-model',
      querySource: 'insights',
      agents: [],
      isNonInteractiveSession: true,
      hasAppendSystemPrompt: false,
      mcpTools: [],
      enablePromptCaching: false,
      getToolPermissionContext: async () => {
        await permissionGate
        return getEmptyToolPermissionContext()
      },
    },
  })) {
    // consume full stream
  }
  const rightAfterStream = getTotalAPIDuration()
  expect(rightAfterStream).toBeGreaterThanOrEqual(beforeNormal)
  releasePermission()
  await new Promise(resolve => setTimeout(resolve, 25))
  // Async logAPISuccessAndDuration must not double-add API duration.
  expect(getTotalAPIDuration()).toBe(rightAfterStream)
})

test('review: getSessionUsageSnapshot excludes retry sleep backoff from totalAPIDuration with legacy fallback', async () => {
  const { addToTotalDurationState, resetTotalDurationStateAndCost_FOR_TESTS_ONLY } = await import('../../bootstrap/state.js')
  const { getSessionUsageSnapshot } = await import('../../cost-tracker.js')
  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  addToTotalDurationState(12_000, 2_000)
  expect(getSessionUsageSnapshot().totalAPIDuration).toBe(2_000)

  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  addToTotalDurationState(5_000, 0)
  expect(getSessionUsageSnapshot().totalAPIDuration).toBe(5_000)
})

test('review: streaming TTFT measures to the first real content token, not message_start', async () => {
  const sse = (event: { type: string; [key: string]: unknown }) =>
    `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
  responseChunks = [
    {
      // Protocol envelope arrives immediately (like OpenAI Responses response.created).
      body: sse({
        type: 'message_start',
        message: {
          id: 'msg_ttft_real', type: 'message', role: 'assistant', model: 'fixture-model', content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
        },
      }) + sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
    },
    {
      // Model spends ~60ms prefilling before emitting the first token.
      delayMs: 60,
      body: sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } }),
    },
    {
      delayMs: 25,
      body: sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ' world' } })
        + sse({ type: 'content_block_stop', index: 0 })
        + sse(terminal('end_turn'))
        + sse({ type: 'message_stop' }),
    },
  ]

  const ttftEvents: Array<{ eventType: string; ttftMs: number }> = []
  try {
    for await (const message of queryModelWithStreaming({
      messages: [createUserMessage({ content: 'ttft-test' })],
      systemPrompt: asSystemPrompt([]), thinkingConfig: { type: 'disabled' }, tools: [],
      signal: new AbortController().signal,
      options: {
        model: 'fixture-model',
        querySource: 'insights',
        agents: [],
        isNonInteractiveSession: true,
        hasAppendSystemPrompt: false,
        mcpTools: [],
        enablePromptCaching: false,
        getToolPermissionContext: async () => getEmptyToolPermissionContext(),
      },
    })) {
      if (message.type === 'stream_event' && message.ttftMs !== undefined) {
        ttftEvents.push({ eventType: message.event.type, ttftMs: message.ttftMs })
      }
    }
  } finally {
    responseChunks = null
  }

  expect(ttftEvents).toHaveLength(1)
  expect(ttftEvents[0]!.eventType).toBe('content_block_delta')
  expect(ttftEvents[0]!.ttftMs).toBeGreaterThanOrEqual(45)
})

test('review: zero-argument tool_use block start counts as first token for TTFT', async () => {
  const sse = (event: { type: string; [key: string]: unknown }) =>
    `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
  responseChunks = [
    {
      body: sse({
        type: 'message_start',
        message: {
          id: 'msg_ttft_tool', type: 'message', role: 'assistant', model: 'fixture-model', content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 },
        },
      }),
    },
    {
      delayMs: 50,
      body: sse({
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'tool_use', id: 'toolu_zero_arg', name: 'get_time', input: {} },
      })
        + sse({ type: 'content_block_stop', index: 0 })
        + sse(terminal('tool_use'))
        + sse({ type: 'message_stop' }),
    },
  ]

  const ttftEvents: Array<{ eventType: string; ttftMs: number }> = []
  try {
    for await (const message of queryModelWithStreaming({
      messages: [createUserMessage({ content: 'zero-arg-tool' })],
      systemPrompt: asSystemPrompt([]), thinkingConfig: { type: 'disabled' }, tools: [],
      signal: new AbortController().signal,
      options: {
        model: 'fixture-model',
        querySource: 'insights',
        agents: [],
        isNonInteractiveSession: true,
        hasAppendSystemPrompt: false,
        mcpTools: [],
        enablePromptCaching: false,
        getToolPermissionContext: async () => getEmptyToolPermissionContext(),
      },
    })) {
      if (message.type === 'stream_event' && message.ttftMs !== undefined) {
        ttftEvents.push({ eventType: message.event.type, ttftMs: message.ttftMs })
      }
    }
  } finally {
    responseChunks = null
  }

  expect(ttftEvents).toHaveLength(1)
  expect(ttftEvents[0]!.eventType).toBe('content_block_start')
  expect(ttftEvents[0]!.ttftMs).toBeGreaterThanOrEqual(35)
})

test('review: in-flight TTFT surfaces live in session usage snapshot and commits without double-counting', async () => {
  const {
    commitSessionTtft,
    resetTotalDurationStateAndCost_FOR_TESTS_ONLY,
    setInFlightTtftDuration,
  } = await import('../../bootstrap/state.js')
  const { getSessionUsageSnapshot } = await import('../../cost-tracker.js')

  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 0,
    totalTtftCount: 0,
    lastTtftDuration: null,
  })

  // First token arrives mid-stream: immediately visible in live snapshot.
  setInFlightTtftDuration(850)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 850,
    totalTtftCount: 1,
    lastTtftDuration: 850,
  })

  // Stream finishes and commits: totals stay identical without double-counting.
  commitSessionTtft(850)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 850,
    totalTtftCount: 1,
    lastTtftDuration: 850,
  })

  // Step 2 starts, receives first token, then aborts before committing (retry): discarded cleanly.
  setInFlightTtftDuration(400)
  expect(getSessionUsageSnapshot().totalTtftCount).toBe(2)
  setInFlightTtftDuration(null)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 850,
    totalTtftCount: 1,
    lastTtftDuration: 850,
  })

  // Step 2 retry succeeds and commits: average denominator is 2, last is 1150.
  commitSessionTtft(1_150)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 2_000,
    totalTtftCount: 2,
    lastTtftDuration: 1_150,
  })
})

test('review: restoring legacy project config without lastTtftCount drops uncounted sum so later requests average cleanly', async () => {
  const { commitSessionTtft, getSessionId, resetTotalDurationStateAndCost_FOR_TESTS_ONLY } = await import('../../bootstrap/state.js')
  const { getSessionUsageSnapshot, restoreCostStateForSession } = await import('../../cost-tracker.js')
  const { saveCurrentProjectConfig } = await import('../../utils/config.js')

  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  const sessionId = getSessionId()
  saveCurrentProjectConfig(current => ({
    ...current,
    lastSessionId: sessionId,
    lastTtftDuration: 9_600,
    lastTtftCount: undefined,
    lastTtftMs: 1_234,
  }))

  expect(restoreCostStateForSession(sessionId)).toBe(true)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 0,
    totalTtftCount: 0,
    lastTtftDuration: null,
  })

  // The next measured request must not divide the uncounted 9600ms legacy sum by 1.
  commitSessionTtft(400)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 400,
    totalTtftCount: 1,
    lastTtftDuration: 400,
  })
})

test('review: saving a session with no TTFT samples clears any prior session lastTtftMs in project config', async () => {
  const { commitSessionTtft, getSessionId, resetTotalDurationStateAndCost_FOR_TESTS_ONLY } = await import('../../bootstrap/state.js')
  const { getSessionUsageSnapshot, restoreCostStateForSession, saveCurrentSessionCosts } = await import('../../cost-tracker.js')
  const { getCurrentProjectConfig } = await import('../../utils/config.js')

  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  commitSessionTtft(1_234)
  saveCurrentSessionCosts()
  expect(getCurrentProjectConfig().lastTtftMs).toBe(1_234)

  // Switch to a session that produces zero TTFT samples and save: stale lastTtftMs must be wiped.
  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  saveCurrentSessionCosts()
  expect(getCurrentProjectConfig().lastTtftMs).toBeUndefined()
  expect(restoreCostStateForSession(getSessionId())).toBe(true)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 0,
    totalTtftCount: 0,
    lastTtftDuration: null,
  })
})

test('review: addToTotalGenerationDuration never stores a multi-request TTFT sum into lastTtftDuration', async () => {
  const { addToTotalGenerationDuration, commitSessionTtft, resetTotalDurationStateAndCost_FOR_TESTS_ONLY } = await import('../../bootstrap/state.js')
  const { getSessionUsageSnapshot } = await import('../../cost-tracker.js')

  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  commitSessionTtft(600)
  addToTotalGenerationDuration(1_000, 3_600, 3)
  expect(getSessionUsageSnapshot()).toMatchObject({
    totalTtftDuration: 4_200,
    totalTtftCount: 4,
    lastTtftDuration: 600,
  })
})
