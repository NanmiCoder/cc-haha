import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../scripts/pr/test-environment.js'

const home = mkdtempSync(join(tmpdir(), 'query-engine-ttft-'))
const originalEnv = { ...process.env }
const previousMacro = (globalThis as Record<string, unknown>).MACRO
;(globalThis as Record<string, unknown>).MACRO = { VERSION: 'fixture', BUILD_TIME: 'fixture' }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(process.env, createSandboxedTestEnvironment(home, {
  CLAUDE_CODE_SIMPLE: '1',
  DISABLE_TELEMETRY: '1',
}, originalEnv))

const originals = {
  input: { ...await import('./utils/processUserInput/processUserInput.js') },
  storage: { ...await import('./utils/sessionStorage.js') },
  context: { ...await import('./utils/queryContext.js') },
  queryMod: { ...await import('./query.js') },
}

let scriptedEvents: Array<Record<string, unknown>> = []
let onYieldHook: ((event: Record<string, unknown>) => void) | undefined

mock.module('./utils/queryContext.js', () => ({
  ...originals.context,
  fetchSystemPromptParts: async () => ({ defaultSystemPrompt: [], userContext: {}, systemContext: {} }),
}))
mock.module('./utils/processUserInput/processUserInput.js', () => ({
  ...originals.input,
  processUserInput: async () => ({
    messages: [{
      type: 'user',
      uuid: 'u-ttft-1',
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: 'test' },
    }],
    shouldQuery: true,
    allowedTools: [],
  }),
}))
mock.module('./utils/sessionStorage.js', () => ({
  ...originals.storage,
  recordTranscript: async () => {},
  flushSessionStorage: async () => {},
}))
mock.module('./query.js', () => ({
  ...originals.queryMod,
  query: async function* () {
    for (const event of scriptedEvents) {
      yield event as never
      onYieldHook?.(event)
    }
  },
}))

const { QueryEngine } = await import('./QueryEngine.js')
const { getDefaultAppState } = await import('./state/AppStateStore.js')
const { resetTotalDurationStateAndCost_FOR_TESTS_ONLY } = await import('./bootstrap/state.js')
const { getSessionUsageSnapshot } = await import('./cost-tracker.js')

function createEngine() {
  let state = getDefaultAppState()
  return new QueryEngine({
    cwd: home,
    tools: [],
    commands: [],
    mcpClients: [],
    agents: [],
    readFileCache: new Map() as never,
    customSystemPrompt: 'fixture',
    userSpecifiedModel: 'claude-sonnet-4-5',
    thinkingConfig: { type: 'disabled' },
    canUseTool: async () => ({ behavior: 'allow', updatedInput: {} }),
    getAppState: () => state,
    setAppState: update => { state = update(state) },
  })
}

function messageStart() {
  return {
    type: 'stream_event',
    event: {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-5',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
  }
}

function firstTextDelta(ttftMs: number) {
  return {
    type: 'stream_event',
    ttftMs,
    event: {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: 'Hi' },
    },
  }
}

function assistantMsg(text: string, isApiErrorMessage = false) {
  return {
    type: 'assistant',
    uuid: `a-${Math.random().toString(36).slice(2)}`,
    timestamp: new Date().toISOString(),
    isApiErrorMessage,
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-4-5',
      content: [{ type: 'text', text }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    },
  }
}

async function runTurn(events: Array<Record<string, unknown>>, hook?: (event: Record<string, unknown>) => void) {
  scriptedEvents = events
  onYieldHook = hook
  const results: Array<Record<string, unknown>> = []
  for await (const msg of createEngine().submitMessage('hi')) {
    if (msg.type === 'result') results.push(msg as unknown as Record<string, unknown>)
  }
  return results.at(-1)
}

beforeEach(() => {
  resetTotalDurationStateAndCost_FOR_TESTS_ONLY()
  scriptedEvents = []
  onYieldHook = undefined
})

afterAll(() => {
  mock.module('./utils/processUserInput/processUserInput.js', () => originals.input)
  mock.module('./utils/sessionStorage.js', () => originals.storage)
  mock.module('./utils/queryContext.js', () => originals.context)
  mock.module('./query.js', () => originals.queryMod)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  if (previousMacro === undefined) delete (globalThis as Record<string, unknown>).MACRO
  else (globalThis as Record<string, unknown>).MACRO = previousMacro
  rmSync(home, { recursive: true, force: true })
})

describe('QueryEngine TTFT accounting', () => {
  test('discards a failed stream TTFT when falling back to non-streaming', async () => {
    let midStreamSnap: ReturnType<typeof getSessionUsageSnapshot> | undefined
    const result = await runTurn([
      messageStart(),
      firstTextDelta(55),
      { type: 'system', subtype: 'streaming_fallback', cause: 'stream_error', uuid: 'sf-1' },
      assistantMsg('fallback reply'),
    ], (event) => {
      if (event.type === 'stream_event' && event.ttftMs === 55) {
        midStreamSnap = getSessionUsageSnapshot()
      }
    })

    expect(midStreamSnap).toMatchObject({ totalTtftCount: 1, totalTtftDuration: 55, lastTtftDuration: 55 })
    expect(getSessionUsageSnapshot()).toMatchObject({
      totalTtftCount: 0,
      totalTtftDuration: 0,
      lastTtftDuration: null,
    })
    expect(result?.ttft_ms).toBe(0)
  })

  test('never commits TTFT when a stream ends in a synthetic API error assistant message', async () => {
    const result = await runTurn([
      messageStart(),
      firstTextDelta(56),
      assistantMsg('API Error: permission_error', true),
    ])

    expect(getSessionUsageSnapshot()).toMatchObject({
      totalTtftCount: 0,
      totalTtftDuration: 0,
      lastTtftDuration: null,
    })
    expect(result?.ttft_ms).toBe(0)
  })

  test('clears in-flight TTFT immediately during stream retry backoff and commits only the succeeding attempt', async () => {
    let duringRetrySnap: ReturnType<typeof getSessionUsageSnapshot> | undefined
    const result = await runTurn([
      messageStart(),
      firstTextDelta(40),
      {
        type: 'system',
        subtype: 'api_error',
        uuid: 'retry-1',
        retryAttempt: 1,
        maxRetries: 2,
        retryInMs: 500,
        error: { status: 529, message: 'overloaded' },
      },
      messageStart(),
      firstTextDelta(75),
      assistantMsg('recovered'),
      { type: 'stream_event', decodeMs: 210, event: { type: 'message_stop' } },
    ], (event) => {
      if (event.type === 'system' && event.subtype === 'api_error') {
        duringRetrySnap = getSessionUsageSnapshot()
      }
    })

    expect(duringRetrySnap).toMatchObject({
      totalTtftCount: 0,
      totalTtftDuration: 0,
      lastTtftDuration: null,
    })
    expect(getSessionUsageSnapshot()).toMatchObject({
      totalTtftCount: 1,
      totalTtftDuration: 75,
      lastTtftDuration: 75,
    })
    expect(result?.ttft_ms).toBe(75)
    expect(result?.decode_ms).toBe(210)
  })

  test('commits TTFT when a valid non-error assistant finishes without message_stop', async () => {
    const result = await runTurn([
      messageStart(),
      firstTextDelta(90),
      assistantMsg('completed without message_stop'),
    ])

    expect(getSessionUsageSnapshot()).toMatchObject({
      totalTtftCount: 1,
      totalTtftDuration: 90,
      lastTtftDuration: 90,
    })
    expect(result?.ttft_ms).toBe(90)
  })

  test('settles pending TTFT and forwards ttft_ms/decode_ms on early error_max_turns exit', async () => {
    const result = await runTurn([
      messageStart(),
      firstTextDelta(82),
      assistantMsg('step output'),
      {
        type: 'attachment',
        uuid: 'att-max-turns',
        attachment: { type: 'max_turns_reached', turnCount: 1, maxTurns: 1 },
      },
    ])

    expect(result?.subtype).toBe('error_max_turns')
    expect(result?.ttft_ms).toBe(82)
    expect(result?.decode_ms).toBe(0)
    expect(getSessionUsageSnapshot()).toMatchObject({
      totalTtftCount: 1,
      totalTtftDuration: 82,
      lastTtftDuration: 82,
    })
  })
})
