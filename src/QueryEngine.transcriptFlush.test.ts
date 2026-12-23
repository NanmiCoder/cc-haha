import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../scripts/pr/test-environment.js'

const home = mkdtempSync(join(tmpdir(), 'query-engine-transcript-flush-'))
const originalEnv = { ...process.env }
const buildMacros = globalThis as { MACRO?: unknown }
const previousMacro = buildMacros.MACRO
buildMacros.MACRO = { VERSION: 'fixture', BUILD_TIME: 'fixture' }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(
    home,
    {
      TEST_ENABLE_SESSION_PERSISTENCE: '1',
      ANTHROPIC_API_KEY: 'fixture-transcript-flush-key',
      CLAUDE_CODE_EAGER_FLUSH: '1',
      DISABLE_TELEMETRY: '1',
    },
    originalEnv,
  ),
)

const queryModule = await import('./query.js')
const queryContextModule = await import('./utils/queryContext.js')
const sessionStorageModule = await import('./utils/sessionStorage.js')
const logModule = await import('./utils/log.js')
const { QueryEngine } = await import('./QueryEngine.js')
const { getDefaultAppState } = await import('./state/AppStateStore.js')
const { createAssistantMessage } = await import('./utils/messages.js')
const { getSessionId, switchSession } = await import('./bootstrap/state.js')
const { resetSettingsCache, setSessionSettingsCache } = await import('./utils/settings/settingsCache.js')

const previousSessionId = getSessionId()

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
    setAppState: update => {
      state = update(state)
    },
  })
}

function readTranscriptEntries(sessionId: string): Array<Record<string, unknown>> {
  const path = sessionStorageModule.getTranscriptPathForSession(sessionId)
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as Record<string, unknown>)
}

describe('QueryEngine transcript flush before result', () => {
  let querySpy: ReturnType<typeof spyOn<typeof queryModule, 'query'>> | undefined
  let contextSpy: ReturnType<typeof spyOn<typeof queryContextModule, 'fetchSystemPromptParts'>> | undefined
  let recordSpy: ReturnType<typeof spyOn<typeof sessionStorageModule, 'recordTranscript'>> | undefined
  let flushSpy: ReturnType<typeof spyOn<typeof sessionStorageModule, 'flushSessionStorage'>> | undefined
  let logErrorSpy: ReturnType<typeof spyOn<typeof logModule, 'logError'>> | undefined

  beforeEach(() => {
    process.env.CLAUDE_CODE_EAGER_FLUSH = '1'
    sessionStorageModule.resetProjectForTesting()
    sessionStorageModule.clearSessionMessagesCache()
    resetSettingsCache()
    setSessionSettingsCache({ settings: { cleanupPeriodDays: 365 }, errors: [] })
    switchSession(crypto.randomUUID() as ReturnType<typeof getSessionId>)
    contextSpy = spyOn(queryContextModule, 'fetchSystemPromptParts').mockResolvedValue({
      defaultSystemPrompt: [],
      userContext: {},
      systemContext: {},
    } as never)
  })

  afterEach(async () => {
    querySpy?.mockRestore()
    querySpy = undefined
    contextSpy?.mockRestore()
    contextSpy = undefined
    recordSpy?.mockRestore()
    recordSpy = undefined
    flushSpy?.mockRestore()
    flushSpy = undefined
    logErrorSpy?.mockRestore()
    logErrorSpy = undefined
    await sessionStorageModule.flushSessionStorage()
  })

  afterAll(async () => {
    await sessionStorageModule.flushSessionStorage()
    sessionStorageModule.resetProjectForTesting()
    sessionStorageModule.clearSessionMessagesCache()
    resetSettingsCache()
    switchSession(previousSessionId)
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, originalEnv)
    if (previousMacro === undefined) delete buildMacros.MACRO
    else buildMacros.MACRO = previousMacro
    rmSync(home, { recursive: true, force: true })
  })

  test('persists final-turn multi-block assistant messages to disk before yielding result', async () => {
    const sessionId = getSessionId()
    const turn1Thinking = createAssistantMessage({
      content: [{ type: 'thinking', thinking: 'turn 1 thought', signature: 'sig-t1' } as never],
    })
    const turn1Text = createAssistantMessage({ content: 'TURN1_DONE' })
    const turn2Thinking = createAssistantMessage({
      content: [{ type: 'thinking', thinking: 'turn 2 thought', signature: 'sig-t2' } as never],
    })
    const turn2Text = createAssistantMessage({ content: 'TURN2_FINAL_ACK' })
    turn2Text.message.stop_reason = null

    let turn = 0
    querySpy = spyOn(queryModule, 'query').mockImplementation(async function* () {
      turn++
      if (turn === 1) {
        yield turn1Thinking
        yield turn1Text
        return { reason: 'completed' } as never
      }
      yield turn2Thinking
      yield turn2Text
      // Simulate claude.ts mutating stop_reason/usage on message_delta after the
      // content block was yielded and queued for transcript persistence.
      turn2Text.message.stop_reason = 'end_turn'
      yield {
        type: 'stream_event',
        event: {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 7 },
        },
      } as never
      yield {
        type: 'stream_event',
        event: { type: 'message_stop' },
      } as never
      return { reason: 'completed' } as never
    })

    const engine = createEngine()

    for await (const event of engine.submitMessage('Turn 1 prompt')) {
      if (event.type === 'result') {
        const assistantUuids = readTranscriptEntries(sessionId)
          .filter(entry => entry.type === 'assistant')
          .map(entry => entry.uuid)
        expect(assistantUuids).toEqual([turn1Thinking.uuid, turn1Text.uuid])
      }
    }

    let sawTurn2Result = false
    for await (const event of engine.submitMessage('Turn 2 short prompt', { isSynthetic: true })) {
      if (event.type === 'result') {
        sawTurn2Result = true
        // Immediately upon receiving result (no post-result wait or flush),
        // both Turn 2 assistant blocks must already be durable on disk.
        const assistants = readTranscriptEntries(sessionId).filter(
          entry => entry.type === 'assistant',
        )
        expect(assistants.map(entry => entry.uuid)).toEqual([
          turn1Thinking.uuid,
          turn1Text.uuid,
          turn2Thinking.uuid,
          turn2Text.uuid,
        ])
        const finalAssistant = assistants[3] as { message?: { stop_reason?: string } }
        expect(finalAssistant.message?.stop_reason).toBe('end_turn')
      }
    }
    expect(sawTurn2Result).toBe(true)
  })

  test('awaits pending fire-and-forget assistant recordTranscript before flushSessionStorage and result', async () => {
    const assistantMsg = createAssistantMessage({ content: 'SLOW_RECORD_ACK' })
    querySpy = spyOn(queryModule, 'query').mockImplementation(async function* () {
      yield assistantMsg
      return { reason: 'completed' } as never
    })

    let assistantRecordStarted!: () => void
    const recordStarted = new Promise<void>(resolve => {
      assistantRecordStarted = resolve
    })
    let releaseAssistantRecord!: () => void
    const recordGate = new Promise<void>(resolve => {
      releaseAssistantRecord = resolve
    })

    const events: string[] = []
    recordSpy = spyOn(sessionStorageModule, 'recordTranscript').mockImplementation(async (messages) => {
      const hasAssistant = messages.some(m => m.uuid === assistantMsg.uuid)
      if (!hasAssistant) {
        events.push('user-recorded')
        return null
      }
      events.push('assistant-record-started')
      assistantRecordStarted()
      await recordGate
      events.push('assistant-record-finished')
      return assistantMsg.uuid as never
    })
    flushSpy = spyOn(sessionStorageModule, 'flushSessionStorage').mockImplementation(async () => {
      events.push('flush')
    })

    const engine = createEngine()
    // isMeta omits selectable checkpointMessage so flush goes through
    // the eager-flush boundary right before yielding result.
    const iter = engine.submitMessage('Trigger slow assistant record', { isMeta: true })
    let resultSettled = false
    const collectPromise = (async () => {
      let resultEvent: Record<string, unknown> | undefined
      for await (const event of iter) {
        if (event.type === 'result') {
          resultEvent = event as unknown as Record<string, unknown>
          resultSettled = true
        }
      }
      return resultEvent
    })()

    await recordStarted
    // Give the event loop a couple turns — result and post-assistant flush must
    // still be blocked waiting on the in-flight assistant recordTranscript.
    await Bun.sleep(15)
    expect(resultSettled).toBe(false)
    expect(events).toEqual(['user-recorded', 'flush', 'assistant-record-started'])

    releaseAssistantRecord()
    const result = await collectPromise
    expect(result?.subtype).toBe('success')
    expect(events).toEqual([
      'user-recorded',
      'flush',
      'assistant-record-started',
      'assistant-record-finished',
      'flush',
    ])
  })

  test('logs and survives a rejected fire-and-forget recordTranscript without hanging result', async () => {
    const assistantMsg = createAssistantMessage({ content: 'REJECT_RECORD_ACK' })
    querySpy = spyOn(queryModule, 'query').mockImplementation(async function* () {
      yield assistantMsg
      return { reason: 'completed' } as never
    })

    const failure = new Error('simulated transcript write failure')
    recordSpy = spyOn(sessionStorageModule, 'recordTranscript').mockImplementation(async (messages) => {
      if (messages.some(m => m.uuid === assistantMsg.uuid)) {
        await Bun.sleep(5)
        throw failure
      }
      return null
    })
    flushSpy = spyOn(sessionStorageModule, 'flushSessionStorage').mockResolvedValue(undefined)
    logErrorSpy = spyOn(logModule, 'logError').mockImplementation(() => {})

    const engine = createEngine()
    let subtype: string | undefined
    for await (const event of engine.submitMessage('Trigger rejection', { isSynthetic: true })) {
      if (event.type === 'result') subtype = event.subtype
    }

    expect(subtype).toBe('success')
    expect(logErrorSpy).toHaveBeenCalledWith(failure)
  })

  test('flushes non-eager final-turn assistant writes cleanly when shutdown cleanup flushes', async () => {
    delete process.env.CLAUDE_CODE_EAGER_FLUSH
    delete process.env.CLAUDE_CODE_IS_COWORK
    const sessionId = getSessionId()

    const turn1Assistant = createAssistantMessage({ content: 'NON_EAGER_T1' })
    const turn2Assistant = createAssistantMessage({ content: 'NON_EAGER_T2' })
    let turn = 0
    querySpy = spyOn(queryModule, 'query').mockImplementation(async function* () {
      turn++
      if (turn === 2) {
        // Force getSessionMessages to reload from disk before insertMessageChain
        // (same untracked async gap as stat(filePath) in discardDeletedTranscriptHistory).
        sessionStorageModule.clearSessionMessagesCache()
      }
      yield turn === 1 ? turn1Assistant : turn2Assistant
      return { reason: 'completed' } as never
    })

    const engine = createEngine()
    for await (const _ of engine.submitMessage('First prompt')) {
      // drain turn 1
    }
    for await (const event of engine.submitMessage('Second meta prompt', { isMeta: true })) {
      if (event.type === 'result') {
        // Immediate shutdown cleanup flush right upon receiving result
        // (mirrors registerCleanup -> project.flush() on immediate stdin EOF).
        await sessionStorageModule.flushSessionStorage()
      }
    }

    const assistantUuids = readTranscriptEntries(sessionId)
      .filter(entry => entry.type === 'assistant')
      .map(entry => entry.uuid)
    expect(assistantUuids).toEqual([turn1Assistant.uuid, turn2Assistant.uuid])
  })
})
