import { afterAll, afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { getSessionId, switchSession } from '../bootstrap/state.js'
import type { SessionId } from '../types/ids.js'
import { createAttachmentMessage } from '../utils/attachments.js'

let hookResults: Array<Record<string, unknown>> = []

const actualHooks = await import('../utils/hooks.js')
const originalHooks = { ...actualHooks }
mock.module('../utils/hooks.js', () => ({
  ...actualHooks,
  executeStopHooks: async function* () {
    for (const result of hookResults) yield result
  },
}))
afterAll(() => {
  mock.module('../utils/hooks.js', () => originalHooks)
  mock.restore()
})

const {
  clearThreadGoalHook,
  getThreadGoal,
  setThreadGoalHook,
} = await import('../goals/goalState.js')
const { handleStopHooks } = await import('./stopHooks.js')

let prevSessionId: SessionId
let threadId: SessionId

function makeContext() {
  const appState = {
    sessionHooks: new Map(),
    toolPermissionContext: { mode: 'default' },
    tasks: {},
  }
  const toolUseContext = {
    getAppState: () => appState,
    setAppState: (updater: (prev: typeof appState) => typeof appState) => {
      updater(appState)
    },
    abortController: new AbortController(),
    options: { tools: [], mainLoopModel: 'fixture-model' },
  }
  return { appState, toolUseContext }
}

beforeEach(() => {
  prevSessionId = getSessionId()
  threadId = `goal-timeout-stop-${crypto.randomUUID()}` as SessionId
  switchSession(threadId)
  hookResults = []
})

afterEach(() => {
  switchSession(prevSessionId)
})

test('preserves active /goal without looping when evaluator times out transiently', async () => {
  const { appState, toolUseContext } = makeContext()
  const goal = setThreadGoalHook(toolUseContext as never, threadId, 'keep working until tests pass')

  hookResults = [
    {
      message: createAttachmentMessage({
        type: 'hook_non_blocking_error',
        hookName: 'Stop',
        toolUseID: 'hook-timeout-1',
        hookEvent: 'Stop',
        command: goal.hook.prompt,
        stderr: 'Goal evaluator failed: evaluation timed out',
        stdout: '',
        exitCode: 1,
      }),
    },
  ]

  try {
    const yielded: unknown[] = []
    const gen = handleStopHooks([], [], [] as never, {}, {}, toolUseContext as never, 'sdk')
    let step = await gen.next()
    while (!step.done) {
      yielded.push(step.value)
      step = await gen.next()
    }

    const serialized = JSON.stringify(yielded)
    expect(step.value).toEqual({ blockingErrors: [], preventContinuation: false })
    expect(getThreadGoal(threadId)?.objective).toBe('keep working until tests pass')
    expect(appState.sessionHooks.get(threadId)?.hooks.Stop?.[0]?.hooks).toHaveLength(1)
    expect(serialized).toContain('Goal preserved: Goal evaluator failed: evaluation timed out')
    expect(serialized).not.toContain('Goal cleared:')
  } finally {
    clearThreadGoalHook(toolUseContext as never, threadId)
  }
})

test('still clears active /goal on permanent evaluator errors', async () => {
  const { appState, toolUseContext } = makeContext()
  const goal = setThreadGoalHook(toolUseContext as never, threadId, 'finish release')

  hookResults = [
    {
      message: createAttachmentMessage({
        type: 'hook_non_blocking_error',
        hookName: 'Stop',
        toolUseID: 'hook-error-1',
        hookEvent: 'Stop',
        command: goal.hook.prompt,
        stderr: 'Goal evaluator API error: 400 invalid_request_error',
        stdout: '',
        exitCode: 1,
      }),
    },
  ]

  try {
    const yielded: unknown[] = []
    const gen = handleStopHooks([], [], [] as never, {}, {}, toolUseContext as never, 'sdk')
    let step = await gen.next()
    while (!step.done) {
      yielded.push(step.value)
      step = await gen.next()
    }

    const serialized = JSON.stringify(yielded)
    expect(step.value).toEqual({ blockingErrors: [], preventContinuation: false })
    expect(getThreadGoal(threadId)).toBeNull()
    expect(appState.sessionHooks.get(threadId)?.hooks.Stop).toBeUndefined()
    expect(serialized).toContain('Goal cleared: Goal evaluator API error: 400 invalid_request_error')
    expect(serialized).not.toContain('Goal preserved:')
  } finally {
    clearThreadGoalHook(toolUseContext as never, threadId)
  }
})

test('preserves goal across transient timeout so next turn evaluates and explicit /goal clear removes it', async () => {
  const { appState, toolUseContext } = makeContext()
  const goal = setThreadGoalHook(toolUseContext as never, threadId, 'ship migration safely')

  // Turn 1: transient evaluator timeout preserves the goal without auto-continuing.
  hookResults = [
    {
      message: createAttachmentMessage({
        type: 'hook_non_blocking_error',
        hookName: 'Stop',
        toolUseID: 'hook-timeout-turn-1',
        hookEvent: 'Stop',
        command: goal.hook.prompt,
        stderr: 'Goal evaluator failed: evaluation timed out',
        stdout: '',
        exitCode: 1,
      }),
    },
  ]

  try {
    const turn1Yielded: unknown[] = []
    const gen1 = handleStopHooks([], [], [] as never, {}, {}, toolUseContext as never, 'sdk')
    let step1 = await gen1.next()
    while (!step1.done) {
      turn1Yielded.push(step1.value)
      step1 = await gen1.next()
    }
    expect(step1.value).toEqual({ blockingErrors: [], preventContinuation: false })
    expect(getThreadGoal(threadId)?.objective).toBe('ship migration safely')
    expect(JSON.stringify(turn1Yielded)).toContain('Goal preserved: Goal evaluator failed: evaluation timed out')

    // Turn 2: evaluator succeeds on next user turn -> emits Goal marked complete.
    hookResults = [
      {
        message: createAttachmentMessage({
          type: 'hook_success',
          hookName: 'Stop',
          toolUseID: 'hook-success-turn-2',
          hookEvent: 'Stop',
          command: goal.hook.prompt,
          content: '',
        }),
      },
    ]

    const turn2Yielded: unknown[] = []
    const gen2 = handleStopHooks([], [], [] as never, {}, {}, toolUseContext as never, 'sdk')
    let step2 = await gen2.next()
    while (!step2.done) {
      turn2Yielded.push(step2.value)
      step2 = await gen2.next()
    }
    expect(step2.value).toEqual({ blockingErrors: [], preventContinuation: false })
    expect(JSON.stringify(turn2Yielded)).toContain('Goal marked complete.')

    // Explicit clear removes a preserved goal and unregisters its Stop hook.
    const cleared = clearThreadGoalHook(toolUseContext as never, threadId)
    expect(cleared?.objective).toBe('ship migration safely')
    expect(getThreadGoal(threadId)).toBeNull()
    expect(appState.sessionHooks.get(threadId)?.hooks.Stop).toBeUndefined()
  } finally {
    clearThreadGoalHook(toolUseContext as never, threadId)
  }
})

test('still clears active /goal when an upstream API error mentions evaluation timed out', async () => {
  const { appState, toolUseContext } = makeContext()
  const goal = setThreadGoalHook(toolUseContext as never, threadId, 'finish release')

  hookResults = [
    {
      message: createAttachmentMessage({
        type: 'hook_non_blocking_error',
        hookName: 'Stop',
        toolUseID: 'hook-api-err-1',
        hookEvent: 'Stop',
        command: goal.hook.prompt,
        stderr: 'Goal evaluator API error: 400 evaluation timed out',
        stdout: '',
        exitCode: 1,
      }),
    },
  ]

  try {
    const yielded: unknown[] = []
    const gen = handleStopHooks([], [], [] as never, {}, {}, toolUseContext as never, 'sdk')
    let step = await gen.next()
    while (!step.done) {
      yielded.push(step.value)
      step = await gen.next()
    }

    const serialized = JSON.stringify(yielded)
    expect(step.value).toEqual({ blockingErrors: [], preventContinuation: false })
    expect(getThreadGoal(threadId)).toBeNull()
    expect(appState.sessionHooks.get(threadId)?.hooks.Stop).toBeUndefined()
    expect(serialized).toContain('Goal cleared: Goal evaluator API error: 400 evaluation timed out')
    expect(serialized).not.toContain('Goal preserved:')
  } finally {
    clearThreadGoalHook(toolUseContext as never, threadId)
  }
})
