import { describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AntigravityError, readLocalAntigravityAuthSnapshot, type AntigravityAcp } from './antigravityAcp.js'
import {
  AntigravityConversation,
  parseAntigravityExecutorWarning,
} from './antigravityConversation.js'
import { translateCliMessage } from '../ws/handler.js'

type Frame = Record<string, unknown>

function createMockAcp(
  onPrompt: (
    blocks: unknown[],
    helpers: {
      emit: (method: string, params: Frame) => void
      sessionId: string
    },
  ) => Promise<Frame>,
  options?: { sessionId?: string },
) {
  const sessionId = options?.sessionId ?? 'native-retry-session'
  let onMessage: ((method: string, params: Frame, id?: string | number) => void) | undefined
  let cancelledCount = 0
  let closedSignal: string | undefined
  const prompts: unknown[][] = []

  const emit = (method: string, params: Frame) => {
    onMessage?.(method, params)
  }

  const acp = {
    sessionId,
    modelId: 'gemini-4-neon',
    effortLevel: 'high',
    permissionMode: 'default',
    launchedWithBypassPermissions: false,
    supportsImages: true,
    supportsNativeFork: false,
    isOpen: true,
    drained: Promise.resolve(),
    initialAvailableCommands: [],
    set onMessage(fn: typeof onMessage) {
      onMessage = fn
    },
    prompt: (blocks: unknown[]) => {
      prompts.push(blocks)
      return onPrompt(blocks, { emit, sessionId })
    },
    cancel: () => {
      cancelledCount += 1
      return true
    },
    reply: () => true,
    end: () => {},
    close: (signal?: string) => {
      closedSignal = signal ?? 'SIGTERM'
      ;(acp as { isOpen: boolean }).isOpen = false
    },
  } as unknown as AntigravityAcp

  return {
    acp,
    prompts,
    emit,
    sessionId,
    get cancelledCount() {
      return cancelledCount
    },
    get closedSignal() {
      return closedSignal
    },
  }
}

describe('AntigravityConversation upstream executor warning handling and retry', () => {
  test('auto-retries transient NOT_FOUND (code 404) without polluting transcript and emits api_retry', async () => {
    const emitted: Frame[] = []
    const persisted: Frame[] = []
    let callCount = 0

    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      callCount += 1
      if (callCount === 1) {
        emit('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_read_1',
            name: 'read_file',
            status: 'completed',
            rawInput: { Path: '/repo/src/core/providers.ts' },
            content: [{ type: 'content', content: { type: 'text', text: 'export const PROVIDERS = {}' } }],
          },
        })
        emit('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n' },
          },
        })
        return { stopReason: 'end_turn', usage: { inputTokens: 120, outputTokens: 15, cachedReadTokens: 283067 } }
      }
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Recovered and completed the V2 standings update.' },
        },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 80, outputTokens: 40, cachedReadTokens: 286000 } }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async entries => { persisted.push(...entries) },
      {
        executorErrorRetryDelayMs: 10,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Update V2 ERP leaderboard UI' }], 'user-1')).toBe(true)
    await conv.pendingTurnCompletion

    // Sent original prompt + 1 automatic continuation prompt
    expect(mock.prompts).toHaveLength(2)
    expect(mock.prompts[0]).toEqual([{ type: 'text', text: 'Update V2 ERP leaderboard UI' }])
    expect(mock.prompts[1]).toEqual([{ type: 'text', text: 'Continue.' }])

    // Emitted structured api_retry that translates cleanly through ws/handler
    const retryEvents = emitted.filter(m => m.type === 'system' && m.subtype === 'api_retry')
    expect(retryEvents).toHaveLength(1)
    expect(retryEvents[0]).toMatchObject({
      type: 'system',
      subtype: 'api_retry',
      attempt: 1,
      max_retries: 2,
      error_status: 404,
      error: 'not_found',
      error_message: 'NOT_FOUND (code 404): Requested entity was not found.',
    })
    expect(translateCliMessage(retryEvents[0], 'sess-404')).toEqual([
      expect.objectContaining({
        type: 'api_retry',
        attempt: 1,
        maxRetries: 2,
        errorStatus: 404,
        errorType: 'not_found',
        errorMessage: 'NOT_FOUND (code 404): Requested entity was not found.',
      }),
    ])

    // Final result succeeded with combined usage and no leaked raw 404 prose or fake user message
    const resultEvent = emitted.find(m => m.type === 'result')
    expect(resultEvent).toMatchObject({
      type: 'result',
      subtype: 'success',
      is_error: false,
      usage: {
        input_tokens: 200,
        output_tokens: 55,
        cache_read_input_tokens: 569067,
      },
    })
    expect(emitted.some(m => m.isApiErrorMessage === true)).toBe(false)

    const persistedText = JSON.stringify(persisted)
    expect(persistedText).toContain('Recovered and completed the V2 standings update.')
    expect(persistedText).not.toContain('NOT_FOUND (code 404)')
    // Must not persist a synthetic "Continue." user turn
    const persistedUserTexts = persisted
      .filter(e => e.type === 'user')
      .flatMap(e => {
        const content = (e.message as { content?: Frame[] } | undefined)?.content ?? []
        return content.filter(b => b.type === 'text').map(b => b.text)
      })
    expect(persistedUserTexts).toEqual(['Update V2 ERP leaderboard UI'])
  })

  test('settles cleanly as structured error without hanging on orphaned background Bash when 404 retries are exhausted', async () => {
    const emitted: Frame[] = []
    const persisted: Frame[] = []

    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      if (mock.prompts.length === 1) {
        // Simulate an orphaned background grep that never completes (like task-64 in b4076cb2)
        emit('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'call_bg_grep_stuck',
            name: 'run_command',
            status: 'in_progress',
            rawInput: { CommandLine: 'grep -rl needle /big/dir' },
          },
        })
      }
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n' },
        },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async entries => { persisted.push(...entries) },
      {
        executorErrorRetryDelayMs: 5,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Run analysis' }], 'user-2')).toBe(true)
    const outcome = await Promise.race([
      conv.pendingTurnCompletion!.then(() => 'settled'),
      new Promise<string>(resolve => setTimeout(() => resolve('timed_out'), 1_500)),
    ])

    expect(outcome).toBe('settled')
    expect(mock.prompts).toHaveLength(3) // 1 initial + 2 retries
    expect(emitted.filter(m => m.type === 'system' && m.subtype === 'api_retry')).toHaveLength(2)

    const apiErrorMsg = emitted.find(m => m.type === 'assistant' && m.isApiErrorMessage === true)
    expect(apiErrorMsg).toMatchObject({
      type: 'assistant',
      error: 'ANTIGRAVITY_TURN_FAILED',
      isApiErrorMessage: true,
      message: {
        content: [{ type: 'text', text: 'NOT_FOUND (code 404): Requested entity was not found.' }],
      },
    })
    const resultEvent = emitted.find(m => m.type === 'result')
    expect(resultEvent).toMatchObject({
      type: 'result',
      subtype: 'error',
      is_error: true,
      result: 'NOT_FOUND (code 404): Requested entity was not found.',
    })
    expect(JSON.stringify(persisted)).not.toContain('NOT_FOUND (code 404)')
  })

  test('a failed prompt with an unfinished tool cannot block the next prompt on the same connection', async () => {
    const emitted: Frame[] = []
    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      if (mock.prompts.length === 1) {
        emit('session/update', {
          sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: 'orphan', name: 'read_file', status: 'in_progress' },
        })
        throw new AntigravityError('ANTIGRAVITY_TURN_FAILED', 'Prompt RPC failed')
      }
      emit('session/update', {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered' } },
      })
      return { stopReason: 'end_turn' }
    })
    const conv = new AntigravityConversation(mock.acp, msg => emitted.push(msg), async () => {})

    expect(conv.send([{ type: 'text', text: 'Read file' }], 'u1')).toBe(true)
    await conv.pendingTurnCompletion
    expect(conv.send([{ type: 'text', text: 'Retry' }], 'u2')).toBe(true)
    await conv.pendingTurnCompletion
    expect(conv.isResponding).toBe(false)
    expect(emitted.filter(m => m.type === 'result').map(m => m.subtype)).toEqual(['error', 'success'])
    expect(conv.send([{ type: 'text', text: 'Next' }], 'u3')).toBe(true)
    await conv.pendingTurnCompletion
  })

  test('ignores late failed-turn tool updates but keeps daemons and waits for the current tool', async () => {
    const persisted: Frame[] = []
    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      const startTool = (toolCallId: string, isDaemon = false) => emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'tool_call', toolCallId, name: 'run_command', status: 'in_progress',
          rawInput: { CommandLine: toolCallId, IsDaemon: isDaemon },
        },
      })
      if (mock.prompts.length === 1) {
        startTool('daemon', true)
        startTool('orphan')
        throw new AntigravityError('ANTIGRAVITY_TURN_FAILED', 'Prompt RPC failed')
      }
      startTool('current')
      return { stopReason: 'end_turn' }
    })
    const conv = new AntigravityConversation(mock.acp, () => {}, async entries => { persisted.push(...entries) })
    const complete = (toolCallId: string) => mock.emit('session/update', {
      sessionId: mock.sessionId,
      update: { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' },
    })

    conv.send([{ type: 'text', text: 'Start tools' }], 'u1')
    await conv.pendingTurnCompletion
    conv.send([{ type: 'text', text: 'Run again' }], 'u2')
    // Drain the mock prompt's microtasks so the current tool alone keeps the turn open.
    await new Promise<void>(resolve => setImmediate(resolve))
    complete('orphan')
    expect(conv.isResponding).toBe(true)
    complete('current')
    await conv.pendingTurnCompletion
    expect(conv.isResponding).toBe(false)
    complete('daemon')
    await conv.pendingTurnCompletion
    const results = persisted.flatMap(entry => {
      const content = (entry.message as { content?: Frame[] })?.content ?? []
      return content.filter(block => block.type === 'tool_result').map(block => block.tool_use_id)
    })
    expect(results).toEqual(['current', 'daemon'])
  })

  test('converts non-retryable quota warning chunk directly into structured error without retrying', async () => {
    const emitted: Frame[] = []

    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 135h32m3s.\n',
          },
        },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 0 } }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async () => {},
      {
        executorErrorRetryDelayMs: 5,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Do work' }], 'user-quota')).toBe(true)
    await conv.pendingTurnCompletion

    expect(mock.prompts).toHaveLength(1)
    expect(emitted.some(m => m.type === 'system' && m.subtype === 'api_retry')).toBe(false)
    expect(emitted.find(m => m.type === 'assistant' && m.isApiErrorMessage === true)).toMatchObject({
      error: 'ANTIGRAVITY_TURN_FAILED',
      isApiErrorMessage: true,
      message: {
        content: [{
          type: 'text',
          text: 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 135h32m3s.',
        }],
      },
    })
    expect(emitted.find(m => m.type === 'result')).toMatchObject({
      subtype: 'error',
      is_error: true,
    })
  })

  test('does not misclassify normal assistant prose containing warning symbols or 404 documentation', async () => {
    const emitted: Frame[] = []
    const persisted: Frame[] = []

    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: '\n⚠ Note: remember to run database migrations before deploying.\n',
          },
        },
      })
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: {
            type: 'text',
            text: 'Also check `NOT_FOUND (code 404): Requested entity was not found.` in the troubleshooting guide.\nLine 2.',
          },
        },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 30, outputTokens: 20 } }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async entries => { persisted.push(...entries) },
      {
        executorErrorRetryDelayMs: 5,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Write release checklist' }], 'user-prose')).toBe(true)
    await conv.pendingTurnCompletion

    expect(mock.prompts).toHaveLength(1)
    expect(emitted.some(m => m.type === 'system' && m.subtype === 'api_retry')).toBe(false)
    expect(emitted.some(m => m.isApiErrorMessage === true)).toBe(false)
    expect(emitted.find(m => m.type === 'result')).toMatchObject({ subtype: 'success', is_error: false })
    expect(JSON.stringify(persisted)).toContain('remember to run database migrations')
    expect(JSON.stringify(persisted)).toContain('troubleshooting guide')
  })

  test('cancelling during retry backoff aborts immediately without sending a retry prompt or SIGKILLing acp', async () => {
    const emitted: Frame[] = []

    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '\n⚠ There was a network issue connecting to the server, please try again.\n' },
        },
      })
      return { stopReason: 'end_turn' }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async () => {},
      {
        executorErrorRetryDelayMs: 5_000,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Slow retry test' }], 'user-cancel')).toBe(true)
    // Wait until api_retry is emitted (entering backoff)
    const deadline = Date.now() + 1_000
    while (!emitted.some(m => m.type === 'system' && m.subtype === 'api_retry') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(emitted.some(m => m.type === 'system' && m.subtype === 'api_retry')).toBe(true)

    const startedCancel = Date.now()
    expect(conv.cancel()).toBe(true)
    await conv.pendingTurnCompletion

    expect(Date.now() - startedCancel).toBeLessThan(500)
    expect(mock.prompts).toHaveLength(1)
    expect(mock.closedSignal).toBeUndefined()
    expect(emitted.some(m => m.isApiErrorMessage === true)).toBe(false)
    expect(emitted.find(m => m.type === 'result')).toMatchObject({ subtype: 'success', is_error: false })
  })

  test('yields cleanly without duplicate Continue prompt when a background task wakes the agent during retry backoff', async () => {
    const emitted: Frame[] = []

    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call_bg_verify',
          name: 'run_command',
          status: 'in_progress',
          rawInput: { CommandLine: 'node scripts/verify.mjs' },
        },
      })
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n' },
        },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 50, outputTokens: 10 } }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async () => {},
      {
        executorErrorRetryDelayMs: 2_000,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Run verification' }], 'user-bg-wakeup')).toBe(true)
    const deadline = Date.now() + 1_000
    while (!emitted.some(m => m.type === 'system' && m.subtype === 'api_retry') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(emitted.some(m => m.type === 'system' && m.subtype === 'api_retry')).toBe(true)

    // Background command finishes during backoff and agy naturally wakes up
    mock.emit('session/update', {
      sessionId: mock.sessionId,
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call_bg_verify',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'all checks passed' } }],
      },
    })
    mock.emit('session/update', {
      sessionId: mock.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Verification finished and passed.' },
      },
    })
    mock.emit('session/update', {
      sessionId: mock.sessionId,
      update: {
        sessionUpdate: 'usage_update',
        used: 1000,
        size: 1_000_000,
      },
    })

    await conv.pendingTurnCompletion

    // Must NOT have sent a redundant Continue. prompt
    expect(mock.prompts).toHaveLength(1)
    expect(emitted.some(m => m.isApiErrorMessage === true)).toBe(false)
    expect(emitted.find(m => m.type === 'result')).toMatchObject({ subtype: 'success', is_error: false })
  })

  test('auto-retries transient Bad Gateway warning during a detached wakeup turn', async () => {
    const emitted: Frame[] = []

    const mock = createMockAcp(async (blocks, { emit, sessionId }) => {
      const text = (blocks[0] as { text?: string } | undefined)?.text ?? ''
      if (text === 'Start build') {
        emit('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Build running in background.' },
          },
        })
        return { stopReason: 'end_turn', usage: { inputTokens: 20, outputTokens: 10 } }
      }
      // Detached retry continuation
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Build report summarized after retry.' },
        },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 40, outputTokens: 25 } }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async () => {},
      {
        executorErrorRetryDelayMs: 10,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Start build' }], 'user-detached-1')).toBe(true)
    await conv.pendingTurnCompletion
    emitted.length = 0

    // Later detached wakeup hits Bad Gateway
    mock.emit('session/update', {
      sessionId: mock.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: '\n⚠ agent executor error: generating and executing: request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": Bad Gateway\n',
        },
      },
    })

    await conv.pendingTurnCompletion

    expect(mock.prompts).toHaveLength(2)
    expect(mock.prompts[1]).toEqual([{ type: 'text', text: 'Continue.' }])
    expect(emitted.find(m => m.type === 'system' && m.subtype === 'api_retry')).toMatchObject({
      attempt: 1,
      max_retries: 2,
      error_status: 502,
      error: 'api_error',
    })
    expect(emitted.find(m => m.type === 'result')).toMatchObject({ subtype: 'success', is_error: false })
    expect(emitted.some(m => m.type === 'system' && m.subtype === 'session_state_changed' && m.state === 'idle')).toBe(true)
  })

  test('steer() during retry backoff aborts the pending retry and takes over cleanly', async () => {
    const emitted: Frame[] = []

    const mock = createMockAcp(async (blocks, { emit, sessionId }) => {
      const text = (blocks[0] as { text?: string } | undefined)?.text ?? ''
      if (text === 'Initial request') {
        emit('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n' },
          },
        })
        return { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } }
      }
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: `Handled steered prompt: ${text}` },
        },
      })
      return { stopReason: 'end_turn', usage: { inputTokens: 25, outputTokens: 15 } }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async () => {},
      {
        executorErrorRetryDelayMs: 5_000,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Initial request' }], 'user-steer-1')).toBe(true)
    const deadline = Date.now() + 1_000
    while (!emitted.some(m => m.type === 'system' && m.subtype === 'api_retry') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
    expect(conv.steer([{ type: 'text', text: 'Switch to plan B' }], 'user-steer-2')).toBe(true)
    await conv.pendingTurnCompletion

    expect(mock.prompts).toEqual([
      [{ type: 'text', text: 'Initial request' }],
      [{ type: 'text', text: 'Switch to plan B' }],
    ])
    expect(emitted.some(m => m.isApiErrorMessage === true)).toBe(false)
    expect(emitted.find(m => m.type === 'result')).toMatchObject({ subtype: 'success', is_error: false })
  })

  test('detached wakeup hitting a non-retryable quota error settles immediately instead of hanging', async () => {
    const emitted: Frame[] = []

    const mock = createMockAcp(async (_blocks, { emit, sessionId }) => {
      emit('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Started background task.' },
        },
      })
      return { stopReason: 'end_turn' }
    })

    const conv = new AntigravityConversation(
      mock.acp,
      msg => emitted.push(msg),
      async () => {},
      {
        executorErrorRetryDelayMs: 10,
        executorErrorMaxRetries: 2,
      },
    )

    expect(conv.send([{ type: 'text', text: 'Run job' }], 'user-detached-quota')).toBe(true)
    await conv.pendingTurnCompletion
    emitted.length = 0

    mock.emit('session/update', {
      sessionId: mock.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h.\n',
        },
      },
    })

    const outcome = await Promise.race([
      conv.pendingTurnCompletion!.then(() => 'settled'),
      new Promise<string>(resolve => setTimeout(() => resolve('timed_out'), 1_000)),
    ])
    expect(outcome).toBe('settled')
    expect(mock.prompts).toHaveLength(1)
    expect(emitted.find(m => m.type === 'result')).toMatchObject({ subtype: 'error', is_error: true })
    expect(emitted.some(m => m.type === 'system' && m.subtype === 'session_state_changed' && m.state === 'idle')).toBe(true)
  })

  test('parseAntigravityExecutorWarning classifies upstream warnings and rejects ordinary prose', () => {
    expect(parseAntigravityExecutorWarning('\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n')).toEqual({
      message: 'NOT_FOUND (code 404): Requested entity was not found.',
      retryable: true,
      errorStatus: 404,
      errorType: 'not_found',
    })
    expect(parseAntigravityExecutorWarning('\n⚠ There was a network issue connecting to the server, please try again.\n')).toEqual({
      message: 'There was a network issue connecting to the server, please try again.',
      retryable: true,
      errorStatus: null,
      errorType: 'connection_error',
    })
    expect(
      parseAntigravityExecutorWarning(
        '\n⚠ agent executor error: generating and executing: request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": Bad Gateway\n',
      ),
    ).toMatchObject({
      retryable: true,
      errorStatus: 502,
      errorType: 'api_error',
    })
    expect(
      parseAntigravityExecutorWarning(
        '\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 135h32m3s.\n',
      ),
    ).toMatchObject({
      retryable: false,
      errorStatus: 429,
      errorType: 'rate_limit',
    })
    expect(parseAntigravityExecutorWarning('\n⚠ INVALID_ARGUMENT (code 400): bad request\n')).toMatchObject({
      retryable: false,
      errorStatus: 400,
    })
    expect(parseAntigravityExecutorWarning('\n⚠ Remember to update the docs.\n')).toBeNull()
    expect(parseAntigravityExecutorWarning('Line 1\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n')).toBeNull()
    expect(parseAntigravityExecutorWarning('NOT_FOUND (code 404): Requested entity was not found.')).toBeNull()
  })

  test('tags quota and RPC quota errors with the bound account and reports mid-turn account switches', async () => {
    const tmpAppDir = await mkdtemp(join(tmpdir(), 'cchaha-agy-retry-acct-'))
    const prevAppDir = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = tmpAppDir
    try {
      const tokenPath = join(tmpAppDir, 'antigravity-oauth-token')
      await mkdir(tmpAppDir, { recursive: true })
      await writeFile(tokenPath, JSON.stringify({
        token: { refresh_token: 'ref-alice', access_token: 'acc-alice' },
        auth_method: 'consumer',
        id_token_email: 'alice@example.com',
      }), 'utf8')
      const snapA = readLocalAntigravityAuthSnapshot()

      // 1) Normal quota warning while still on Account A -> tagged with Account: alice@example.com
      const emittedA: Frame[] = []
      const mockA = createMockAcp(async (_blocks, { emit, sessionId }) => {
        emit('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '\n⚠ Individual quota reached. Resets in 1h.\n' },
          },
        })
        return { stopReason: 'end_turn' }
      })
      Object.assign(mockA.acp, { account: snapA.account, authKey: snapA.authKey, authEpoch: 0 })
      const convA = new AntigravityConversation(mockA.acp, msg => emittedA.push(msg), async () => {})
      expect(convA.send([{ type: 'text', text: 'hi' }], 'u-a')).toBe(true)
      await convA.pendingTurnCompletion
      const errA = emittedA.find(m => m.type === 'assistant' && m.isApiErrorMessage === true) as {
        message?: { content?: Array<{ text?: string }> }
      }
      expect(errA?.message?.content?.[0]?.text).toBe('Individual quota reached. Resets in 1h. (Account: alice@example.com)')

      // 2) Switch local token to Account B mid-turn -> error notes both bound account and new account with reconnect hint
      await writeFile(tokenPath, JSON.stringify({
        token: { refresh_token: 'ref-bob', access_token: 'acc-bob' },
        auth_method: 'consumer',
        id_token_email: 'bob@example.com',
      }), 'utf8')

      const emittedMidSwitch: Frame[] = []
      const mockMidSwitch = createMockAcp(async () => {
        throw new AntigravityError('ANTIGRAVITY_TURN_FAILED', 'Antigravity model quota is exhausted. Try another model or wait for quota refresh.')
      })
      Object.assign(mockMidSwitch.acp, { account: snapA.account, authKey: snapA.authKey, authEpoch: 0 })
      const convMain = new AntigravityConversation(mockMidSwitch.acp, msg => emittedMidSwitch.push(msg), async () => {})
      expect(convMain.send([{ type: 'text', text: 'hi' }], 'u-mid')).toBe(true)
      await convMain.pendingTurnCompletion
      const errMain = emittedMidSwitch.find(m => m.type === 'assistant' && m.isApiErrorMessage === true) as {
        message?: { content?: Array<{ text?: string }> }
      }
      expect(errMain?.message?.content?.[0]?.text).toContain('Account: alice@example.com')
      expect(errMain?.message?.content?.[0]?.text).toContain('bob@example.com')
      expect(errMain?.message?.content?.[0]?.text).toContain('retry to reconnect this session')

      // 3) Side chat hitting quota after external switch -> advises starting a new chat
      const emittedSide: Frame[] = []
      const mockSide = createMockAcp(async (_blocks, { emit, sessionId }) => {
        emit('session/update', {
          sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '\n⚠ Individual quota reached. Resets in 1h.\n' },
          },
        })
        return { stopReason: 'end_turn' }
      })
      Object.assign(mockSide.acp, { account: snapA.account, authKey: snapA.authKey, authEpoch: 0 })
      const convSide = new AntigravityConversation(
        mockSide.acp,
        msg => emittedSide.push(msg),
        async () => {},
        { isSideChat: true },
      )
      expect(convSide.send([{ type: 'text', text: 'hi side' }], 'u-side')).toBe(true)
      await convSide.pendingTurnCompletion
      const errSide = emittedSide.find(m => m.type === 'assistant' && m.isApiErrorMessage === true) as {
        message?: { content?: Array<{ text?: string }> }
      }
      expect(errSide?.message?.content?.[0]?.text).toContain('Account: alice@example.com')
      expect(errSide?.message?.content?.[0]?.text).toContain('bob@example.com')
      expect(errSide?.message?.content?.[0]?.text).toContain('start a new chat')
    } finally {
      if (prevAppDir === undefined) delete process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
      else process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = prevAppDir
      await rm(tmpAppDir, { recursive: true, force: true })
    }
  })
})
