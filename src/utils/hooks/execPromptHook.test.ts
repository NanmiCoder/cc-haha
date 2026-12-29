import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import {
  getIsInteractive,
  getSessionId,
  setIsInteractive,
} from '../../bootstrap/state.js'
import type { ToolUseContext } from '../../Tool.js'
import type { PromptHook } from '../settings/types.js'
import { addSessionHook } from './sessionHooks.js'

const queryModelWithoutStreamingMock = mock(async (_params?: {
  signal?: AbortSignal
  options?: { getToolPermissionContext?: () => Promise<unknown> }
}) => ({
  isApiErrorMessage: false as boolean | undefined,
  apiError: undefined as string | undefined,
  error: undefined as string | undefined,
  message: {
    content: [{ type: 'text', text: 'not json' }],
  },
}))

const claudeApi = await import('../../services/api/claude.js')

mock.module('../../services/api/claude.js', () => ({
  ...claudeApi,
  queryModelWithoutStreaming: queryModelWithoutStreamingMock,
}))

const { execPromptHook, resolvePromptHookTimeoutMs } = await import('./execPromptHook.js')
const { executeStopHooks } = await import('../hooks.js')

function makeContext(appStateOverride?: Record<string, unknown>): ToolUseContext {
  let responseLength = 0
  let state: Record<string, unknown> = {
    toolPermissionContext: { mode: 'default' },
    sessionHooks: new Map(),
    ...appStateOverride,
  }
  return {
    abortController: new AbortController(),
    agentId: undefined,
    getAppState: () => state,
    setAppState: (updater: (prev: Record<string, unknown>) => Record<string, unknown>) => {
      state = updater(state)
    },
    options: {
      tools: [],
    },
    setResponseLength: updater => {
      responseLength = updater(responseLength)
    },
  } as unknown as ToolUseContext
}

function stallUntilAborted({ signal }: { signal?: AbortSignal } = {}) {
  return new Promise<never>((_resolve, reject) => {
    const onAbort = () => reject(new Error('Request was aborted.'))
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const goalHook = {
  type: 'prompt',
  prompt: [
    '<cc-haha-goal-hook>',
    '<goal-objective>',
    'ship the goal',
    '</goal-objective>',
  ].join('\n'),
  timeout: 1,
} satisfies PromptHook

const ordinaryHook = {
  type: 'prompt',
  prompt: 'ordinary prompt hook',
  timeout: 1,
} satisfies PromptHook

describe('execPromptHook goal failures', () => {
  beforeEach(() => {
    queryModelWithoutStreamingMock.mockClear()
    queryModelWithoutStreamingMock.mockImplementation(async () => ({
      message: {
        content: [{ type: 'text', text: 'not json' }],
      },
    }))
  })

  test('reports invalid /goal evaluator JSON as a non-blocking error instead of looping', async () => {
    const result = await execPromptHook(
      goalHook,
      'Stop',
      'Stop',
      '{}',
      new AbortController().signal,
      makeContext(),
    )

    expect(result.outcome).toBe('non_blocking_error')
    expect(result.preventContinuation).toBeUndefined()
    expect(result.blockingError).toBeUndefined()
    expect(result.message?.attachment.type).toBe('hook_non_blocking_error')
    if (result.message?.attachment.type === 'hook_non_blocking_error') {
      expect(result.message.attachment.stderr).toContain('response was not valid JSON')
      expect(result.message.attachment.stdout).toBe('not json')
    }
  })

  test('preserves upstream API errors without swallowing them as invalid JSON or blocking continuation', async () => {
    const upstreamError =
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"reasoning effort \\"disabled\\" is not supported"}}'
    queryModelWithoutStreamingMock.mockImplementation(async () => ({
      isApiErrorMessage: true,
      error: 'unknown',
      message: {
        content: [{ type: 'text', text: upstreamError }],
      },
    }))

    const result = await execPromptHook(
      goalHook,
      'Stop',
      'Stop',
      '{}',
      new AbortController().signal,
      makeContext(),
    )

    expect(result.outcome).toBe('non_blocking_error')
    expect(result.preventContinuation).toBeUndefined()
    expect(result.blockingError).toBeUndefined()
    expect(result.message?.attachment.type).toBe('hook_non_blocking_error')
    if (result.message?.attachment.type === 'hook_non_blocking_error') {
      expect(result.message.attachment.stderr).toContain('Goal evaluator API error:')
      expect(result.message.attachment.stderr).toContain('reasoning effort')
      expect(result.message.attachment.stderr).not.toContain('not valid JSON')
    }
  })

  test('formats top-level JSON message, plain text, and fallback API error details for goal and ordinary prompt hooks', async () => {
    queryModelWithoutStreamingMock.mockImplementationOnce(async () => ({
      isApiErrorMessage: true,
      message: {
        content: [{ type: 'text', text: 'HTTP 400 {"message":"relay rejected thinking"}' }],
      },
    }))
    const topLevelResult = await execPromptHook(
      goalHook,
      'Stop',
      'Stop',
      '{}',
      new AbortController().signal,
      makeContext(),
    )
    expect(topLevelResult.outcome).toBe('non_blocking_error')
    if (topLevelResult.message?.attachment.type === 'hook_non_blocking_error') {
      expect(topLevelResult.message.attachment.stderr).toBe(
        'Goal evaluator API error: HTTP 400 relay rejected thinking',
      )
    }

    queryModelWithoutStreamingMock.mockImplementationOnce(async () => ({
      isApiErrorMessage: true,
      apiError: 'gateway timeout',
      message: {
        content: [{ type: 'text', text: '' }],
      },
    }))
    const fallbackResult = await execPromptHook(
      ordinaryHook,
      'Stop',
      'Stop',
      '{}',
      new AbortController().signal,
      makeContext(),
    )
    expect(fallbackResult.outcome).toBe('non_blocking_error')
    if (fallbackResult.message?.attachment.type === 'hook_non_blocking_error') {
      expect(fallbackResult.message.attachment.stderr).toBe(
        'Prompt hook API error: gateway timeout',
      )
    }
  })

  test('keeps ordinary prompt hook invalid JSON as a non-blocking hook error', async () => {
    const result = await execPromptHook(
      ordinaryHook,
      'Stop',
      'Stop',
      '{}',
      new AbortController().signal,
      makeContext(),
    )

    expect(result.outcome).toBe('non_blocking_error')
    expect(result.preventContinuation).toBeUndefined()
    expect(result.blockingError).toBeUndefined()
    expect(result.message?.attachment.type).toBe('hook_non_blocking_error')
  })

  test('reports /goal evaluator schema failures as a non-blocking error instead of looping', async () => {
    queryModelWithoutStreamingMock.mockImplementation(async () => ({
      message: {
        content: [{ type: 'text', text: '{"ok":"not boolean"}' }],
      },
    }))

    const result = await execPromptHook(
      goalHook,
      'Stop',
      'Stop',
      '{}',
      new AbortController().signal,
      makeContext(),
    )

    expect(result.outcome).toBe('non_blocking_error')
    expect(result.preventContinuation).toBeUndefined()
    expect(result.blockingError).toBeUndefined()
    expect(result.message?.attachment.type).toBe('hook_non_blocking_error')
    if (result.message?.attachment.type === 'hook_non_blocking_error') {
      expect(result.message.attachment.stderr).toContain('expected schema')
    }
  })

  test('reports /goal evaluator timeout as a non-blocking error when parent signal is omitted', async () => {
    queryModelWithoutStreamingMock.mockImplementation(stallUntilAborted)
    const fastGoalHook: PromptHook = { ...goalHook, timeout: 0.05 }

    const result = await execPromptHook(
      fastGoalHook,
      'Stop',
      'Stop',
      '{}',
      undefined,
      makeContext(),
    )

    expect(result.outcome).toBe('non_blocking_error')
    expect(result.preventContinuation).toBeUndefined()
    expect(result.blockingError).toBeUndefined()
    expect(result.message?.attachment.type).toBe('hook_non_blocking_error')
    if (result.message?.attachment.type === 'hook_non_blocking_error') {
      expect(result.message.attachment.stderr).toContain('evaluation timed out')
    }
    expect(queryModelWithoutStreamingMock).toHaveBeenCalledTimes(2)
  })

  test('retries once on transient /goal evaluator timeout and recovers if retry succeeds', async () => {
    let attempts = 0
    queryModelWithoutStreamingMock.mockImplementation(async (args: { signal?: AbortSignal }) => {
      attempts += 1
      if (attempts === 1) {
        return stallUntilAborted(args)
      }
      return {
        message: {
          content: [{ type: 'text', text: '{"ok": true}' }],
        },
      }
    })
    const fastGoalHook: PromptHook = { ...goalHook, timeout: 0.05 }

    const result = await execPromptHook(
      fastGoalHook,
      'Stop',
      'Stop',
      '{}',
      undefined,
      makeContext(),
    )

    expect(attempts).toBe(2)
    expect(result.outcome).toBe('success')
  })

  test('does not retry /goal evaluator when aborted by caller signal', async () => {
    queryModelWithoutStreamingMock.mockImplementation(stallUntilAborted)
    const fastGoalHook: PromptHook = { ...goalHook, timeout: 5 }
    const controller = new AbortController()
    const abortTimer = setTimeout(() => controller.abort(), 20)

    try {
      const result = await execPromptHook(
        fastGoalHook,
        'Stop',
        'Stop',
        '{}',
        controller.signal,
        makeContext(),
      )
      expect(result.outcome).toBe('cancelled')
      expect(queryModelWithoutStreamingMock).toHaveBeenCalledTimes(1)
    } finally {
      clearTimeout(abortTimer)
    }
  })

  test('cancels immediately without retrying when caller aborts during retry backoff', async () => {
    const controller = new AbortController()
    let attempts = 0
    queryModelWithoutStreamingMock.mockImplementation(async (args?: { signal?: AbortSignal }) => {
      attempts += 1
      return new Promise<never>((_resolve, reject) => {
        const onAbort = () => {
          // Abort caller right after attempt 1 times out, while backoff sleep is active
          setTimeout(() => controller.abort(), 5)
          reject(new Error('Request was aborted.'))
        }
        if (args?.signal?.aborted) {
          onAbort()
          return
        }
        args?.signal?.addEventListener('abort', onAbort, { once: true })
      })
    })
    // 0.4s timeout -> 100ms backoff window, abort fires ~5ms into backoff
    const slowBackoffGoalHook: PromptHook = { ...goalHook, timeout: 0.4 }
    const started = Date.now()
    const result = await execPromptHook(
      slowBackoffGoalHook,
      'Stop',
      'Stop',
      '{}',
      controller.signal,
      makeContext(),
    )

    expect(result.outcome).toBe('cancelled')
    expect(attempts).toBe(1)
    expect(Date.now() - started).toBeLessThan(650)
  })

  test('cancels immediately without calling model when caller signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()

    const result = await execPromptHook(
      goalHook,
      'Stop',
      'Stop',
      '{}',
      controller.signal,
      makeContext(),
    )

    expect(result.outcome).toBe('cancelled')
    expect(queryModelWithoutStreamingMock).toHaveBeenCalledTimes(0)
  })

  test('does not retry ordinary non-goal prompt hooks on timeout and returns cancelled', async () => {
    queryModelWithoutStreamingMock.mockImplementation(stallUntilAborted)
    const fastOrdinaryHook: PromptHook = { ...ordinaryHook, timeout: 0.05 }

    const result = await execPromptHook(
      fastOrdinaryHook,
      'Stop',
      'Stop',
      '{}',
      undefined,
      makeContext(),
    )

    expect(result.outcome).toBe('cancelled')
    expect(queryModelWithoutStreamingMock).toHaveBeenCalledTimes(1)
  })

  test('clamps prompt hook timeouts against 32-bit setTimeout overflow and invalid values', async () => {
    expect(resolvePromptHookTimeoutMs(undefined)).toBe(30_000)
    expect(resolvePromptHookTimeoutMs(0)).toBe(30_000)
    expect(resolvePromptHookTimeoutMs(-5)).toBe(30_000)
    expect(resolvePromptHookTimeoutMs(Number.NaN)).toBe(30_000)
    expect(resolvePromptHookTimeoutMs(Number.POSITIVE_INFINITY)).toBe(30_000)
    expect(resolvePromptHookTimeoutMs(3_000_000)).toBe(2_147_483_647)
    expect(resolvePromptHookTimeoutMs(45)).toBe(45_000)

    // Verify a huge timeout value does not overflow setTimeout into an immediate 1ms abort.
    queryModelWithoutStreamingMock.mockImplementationOnce(async (args?: {
      signal?: AbortSignal
      options?: { getToolPermissionContext?: () => Promise<unknown> }
    }) => {
      await args?.options?.getToolPermissionContext?.()
      await new Promise(resolve => setTimeout(resolve, 25))
      expect(args?.signal?.aborted).toBe(false)
      return {
        message: {
          content: [{ type: 'text', text: '{"ok": false, "reason": "needs more verification"}' }],
        },
      }
    })

    const hugeTimeoutGoalHook: PromptHook = { ...goalHook, timeout: 3_000_000 }
    const result = await execPromptHook(
      hugeTimeoutGoalHook,
      'Stop',
      'Stop',
      '{}',
      undefined,
      makeContext(),
    )

    expect(result.outcome).toBe('blocking')
    expect(result.preventContinuation).toBe(true)
    expect(result.stopReason).toBe('needs more verification')
    expect(result.blockingError?.blockingError).toContain('needs more verification')
  })

  test('reports ordinary prompt hook schema failures as non-blocking error', async () => {
    queryModelWithoutStreamingMock.mockImplementationOnce(async () => ({
      message: {
        content: [{ type: 'text', text: '{"ok":"not boolean"}' }],
      },
    }))

    const result = await execPromptHook(
      ordinaryHook,
      'Stop',
      'Stop',
      '{}',
      new AbortController().signal,
      makeContext(),
    )

    expect(result.outcome).toBe('non_blocking_error')
    if (result.message?.attachment.type === 'hook_non_blocking_error') {
      expect(result.message.attachment.stderr).toContain('Schema validation failed')
    }
  })
})

describe('executeStopHooks explicit prompt hook timeout', () => {
  let prevInteractive = false

  beforeEach(() => {
    prevInteractive = getIsInteractive()
    setIsInteractive(false)
    queryModelWithoutStreamingMock.mockClear()
    queryModelWithoutStreamingMock.mockImplementation(stallUntilAborted)
  })

  afterEach(() => {
    setIsInteractive(prevInteractive)
  })

  test('reports evaluation timed out for /goal hook with explicit timeout instead of silently cancelling or looping', async () => {
    const context = makeContext()
    const fastGoalHook: PromptHook = { ...goalHook, timeout: 0.05 }
    addSessionHook(context.setAppState, getSessionId(), 'Stop', '', fastGoalHook)

    const results = []
    for await (const result of executeStopHooks(
      'default',
      context.abortController.signal,
      undefined,
      false,
      undefined,
      context,
      [],
    )) {
      results.push(result)
    }

    expect(results.some(result => result.blockingError)).toBe(false)
    expect(results.some(result => result.preventContinuation)).toBe(false)
    const timeoutError = results.find(
      result =>
        result.message?.type === 'attachment' &&
        result.message.attachment.type === 'hook_non_blocking_error',
    )
    expect(timeoutError).toBeDefined()
    if (
      timeoutError?.message?.type === 'attachment' &&
      timeoutError.message.attachment.type === 'hook_non_blocking_error'
    ) {
      expect(timeoutError.message.attachment.command).toContain('<cc-haha-goal-hook>')
      expect(timeoutError.message.attachment.stderr).toContain('evaluation timed out')
    }
  })

  test('keeps user abort as cancelled without turning it into a timeout continuation', async () => {
    const context = makeContext()
    const slowGoalHook: PromptHook = { ...goalHook, timeout: 5 }
    addSessionHook(context.setAppState, getSessionId(), 'Stop', '', slowGoalHook)

    const abortTimer = setTimeout(() => context.abortController.abort(), 30)
    const results = []
    try {
      for await (const result of executeStopHooks(
        'default',
        context.abortController.signal,
        undefined,
        false,
        undefined,
        context,
        [],
      )) {
        results.push(result)
      }
    } finally {
      clearTimeout(abortTimer)
    }

    expect(results.some(result => result.blockingError)).toBe(false)
    expect(results.some(result => result.preventContinuation)).toBe(false)
  })
})
