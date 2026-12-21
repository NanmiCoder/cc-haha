import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'

const home = mkdtempSync(join(tmpdir(), 'held-back-result-'))
const originalEnv = { ...process.env }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(home, { CLAUDE_CODE_SIMPLE: '1' }, originalEnv),
)

let askCalls = 0
let askHandler: (params: {
  prompt: unknown
  abortController?: AbortController
}) => AsyncGenerator<Record<string, unknown>> = async function* () {}

const queryEngine = await import('../QueryEngine.js')
const originalQueryEngine = { ...queryEngine }
mock.module('../QueryEngine.js', () => ({
  ...queryEngine,
  ask: async function* (params: {
    prompt: unknown
    abortController?: AbortController
  }) {
    askCalls++
    yield* askHandler(params)
  },
}))

const { __runHeadlessStreamingForTests } = await import('./print.js')
const { StructuredIO } = await import('./structuredIO.js')
const { Stream } = await import('../utils/stream.js')
const { getDefaultAppState } = await import('../state/AppStateStore.js')
const { createTaskStateBase } = await import('../Task.js')
const { enqueueAgentNotification } = await import('../tasks/LocalAgentTask/LocalAgentTask.js')
const { enqueueWorkflowNotification } = await import('../tasks/LocalWorkflowTask/LocalWorkflowTask.js')
const { clearCommandQueue } = await import('../utils/messageQueueManager.js')
const { drainSdkEvents } = await import('../utils/sdkEventQueue.js')
const {
  getIsInteractive,
  getOriginalCwd,
  getSessionId,
  setIsInteractive,
  setOriginalCwd,
} = await import('../bootstrap/state.js')

const wasInteractive = getIsInteractive()
const prevOriginalCwd = getOriginalCwd()
setIsInteractive(false)
setOriginalCwd(home)

afterAll(() => {
  mock.module('../QueryEngine.js', () => originalQueryEngine)
  clearCommandQueue()
  drainSdkEvents()
  setIsInteractive(wasInteractive)
  setOriginalCwd(prevOriginalCwd)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  rmSync(home, { recursive: true, force: true })
})

beforeEach(() => {
  askCalls = 0
  askHandler = async function* () {}
  clearCommandQueue()
  drainSdkEvents()
})

function makeResultMessage(resultText: string) {
  return {
    type: 'result',
    subtype: 'success',
    is_error: false,
    duration_ms: 1,
    duration_api_ms: 1,
    num_turns: 1,
    result: resultText,
    stop_reason: 'end_turn',
    session_id: getSessionId(),
    total_cost_usd: 0,
    usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
    modelUsage: {},
    permission_denials: [],
    uuid: crypto.randomUUID(),
  }
}

async function until(predicate: () => boolean, ms = 5_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!predicate() && Date.now() < deadline) await Bun.sleep(20)
  expect(predicate()).toBe(true)
}

function startHarness() {
  let state = getDefaultAppState()
  const input = new Stream<string>()
  const events: Array<Record<string, unknown>> = []
  const output = __runHeadlessStreamingForTests(
    new StructuredIO(input),
    [],
    [],
    [],
    [],
    (async () => ({ behavior: 'allow', updatedInput: {} })) as never,
    {},
    () => state,
    update => {
      state = update(state)
    },
    [],
    { outputFormat: 'stream-json' },
  )
  const drain = (async () => {
    for await (const event of output) {
      events.push(event as Record<string, unknown>)
    }
  })()
  return {
    input,
    events,
    getState: () => state,
    setState: (update: (prev: typeof state) => typeof state) => {
      state = update(state)
    },
    async close() {
      input.done()
      await drain
    },
  }
}

test('standalone stop_task on local_agent with >150ms abort unwind emits exactly 1 result while local_bash stays alive', async () => {
  const harness = startHarness()
  const bashId = 'bg-bash-keepalive'
  const agentId = 'bg-agent-slow-unwind'
  const agentAbort = new AbortController()
  let unwindTimer: ReturnType<typeof setTimeout> | undefined

  agentAbort.signal.addEventListener(
    'abort',
    () => {
      // Simulate >150ms async unwind before catch (AbortError) calls enqueueAgentNotification.
      unwindTimer = setTimeout(() => {
        enqueueAgentNotification({
          taskId: agentId,
          description: 'slow unwind agent',
          status: 'killed',
          setAppState: harness.setState,
          toolUseId: 'tool-slow-agent',
          finalMessage: 'partial work before stop',
        })
      }, 250)
    },
    { once: true },
  )

  askHandler = async function* (params) {
    if (askCalls === 1) {
      harness.setState(prev => ({
        ...prev,
        tasks: {
          ...prev.tasks,
          [bashId]: {
            ...createTaskStateBase(bashId, 'local_bash', 'long-lived bash', 'tool-bash'),
            type: 'local_bash',
            status: 'running',
            command: 'sleep 30',
            completionStatusSentInAttachment: false,
            shellCommand: {
              background: () => false,
              result: new Promise(() => {}),
              kill: () => Promise.resolve(),
              status: 'backgrounded',
              cleanup: () => {},
              taskOutput: {} as never,
            },
            lastReportedTotalLines: 0,
            isBackgrounded: true,
          },
          [agentId]: {
            ...createTaskStateBase(agentId, 'local_agent', 'slow unwind agent', 'tool-slow-agent'),
            type: 'local_agent',
            status: 'running',
            agentId,
            prompt: 'do work',
            selectedAgent: { agentType: 'general-purpose' } as never,
            agentType: 'general-purpose',
            abortController: agentAbort,
            retrieved: false,
            lastReportedToolCount: 0,
            lastReportedTokenCount: 0,
            isBackgrounded: true,
            pendingMessages: [],
            retain: false,
            diskLoaded: false,
          },
        },
      }))
      yield makeResultMessage('Turn 1 held result')
      return
    }
    expect(String(params.prompt)).toContain('partial work before stop')
    yield makeResultMessage('Follow-up after stopped agent')
  }

  try {
    harness.input.enqueue(
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'start tasks' } })}\n`,
    )
    await until(() => askCalls === 1 && harness.getState().tasks[agentId]?.status === 'running')
    await Bun.sleep(150)
    expect(harness.events.filter(e => e.type === 'result')).toHaveLength(0)

    // Standalone stop_task WITHOUT interrupt: agent transitions to status='killed'
    // with notified=false immediately, then unwinds for 250ms before notifying.
    harness.input.enqueue(
      `${JSON.stringify({
        type: 'control_request',
        request_id: 'stop-agent-only',
        request: { subtype: 'stop_task', task_id: agentId },
      })}\n`,
    )

    await until(() => askCalls === 2 && harness.events.some(e => e.type === 'result'))
    await Bun.sleep(150)

    const results = harness.events.filter(e => e.type === 'result')
    expect(results).toHaveLength(1)
    expect(results[0]?.result).toBe('Follow-up after stopped agent')
    expect(harness.getState().tasks[bashId]?.status).toBe('running')
  } finally {
    if (unwindTimer) clearTimeout(unwindTimer)
    if (harness.getState().tasks[bashId]?.status === 'running') {
      harness.input.enqueue(
        `${JSON.stringify({
          type: 'control_request',
          request_id: 'stop-bash',
          request: { subtype: 'stop_task', task_id: bashId },
        })}\n`,
      )
    }
    await harness.close()
  }
}, 15_000)

test('local_workflow completion with >150ms disk write gap emits exactly 1 result while local_bash stays alive', async () => {
  const harness = startHarness()
  const bashId = 'bg-bash-wf-keepalive'
  const workflowId = 'bg-wf-disk-gap'
  let wfTimer: ReturnType<typeof setTimeout> | undefined

  askHandler = async function* (params) {
    if (askCalls === 1) {
      harness.setState(prev => ({
        ...prev,
        tasks: {
          ...prev.tasks,
          [bashId]: {
            ...createTaskStateBase(bashId, 'local_bash', 'long-lived bash', 'tool-bash-wf'),
            type: 'local_bash',
            status: 'running',
            command: 'sleep 30',
            completionStatusSentInAttachment: false,
            shellCommand: {
              background: () => false,
              result: new Promise(() => {}),
              kill: () => Promise.resolve(),
              status: 'backgrounded',
              cleanup: () => {},
              taskOutput: {} as never,
            },
            lastReportedTotalLines: 0,
            isBackgrounded: true,
          },
          [workflowId]: {
            ...createTaskStateBase(workflowId, 'local_workflow', 'demo workflow', 'tool-wf'),
            type: 'local_workflow',
            status: 'running',
            summary: 'demo workflow',
            agentCount: 1,
            totalTokens: 10,
            totalToolCalls: 1,
            logs: [],
          } as never,
        },
      }))
      yield makeResultMessage('Turn 1 held workflow result')
      return
    }
    expect(String(params.prompt)).toContain(workflowId)
    yield makeResultMessage('Follow-up after workflow completion')
  }

  try {
    harness.input.enqueue(
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'start workflow' } })}\n`,
    )
    await until(() => askCalls === 1 && harness.getState().tasks[workflowId]?.status === 'running')
    await Bun.sleep(150)
    expect(harness.events.filter(e => e.type === 'result')).toHaveLength(0)

    // Simulate completeWorkflowTask: status becomes 'completed' with notified=false
    // while writeWorkflowOutput runs for 250ms before enqueueWorkflowNotification.
    harness.setState(prev => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        [workflowId]: {
          ...prev.tasks[workflowId]!,
          status: 'completed',
          endTime: Date.now(),
        } as never,
      },
    }))

    wfTimer = setTimeout(() => {
      enqueueWorkflowNotification({
        taskId: workflowId,
        summary: 'demo workflow completed',
        status: 'completed',
        agentCount: 1,
        totalTokens: 10,
        totalToolCalls: 1,
        durationMs: 250,
        setAppState: harness.setState,
        toolUseId: 'tool-wf',
      })
    }, 250)

    await until(() => askCalls === 2 && harness.events.some(e => e.type === 'result'))
    await Bun.sleep(150)

    const results = harness.events.filter(e => e.type === 'result')
    expect(results).toHaveLength(1)
    expect(results[0]?.result).toBe('Follow-up after workflow completion')
    expect(harness.getState().tasks[bashId]?.status).toBe('running')
  } finally {
    if (wfTimer) clearTimeout(wfTimer)
    if (harness.getState().tasks[bashId]?.status === 'running') {
      harness.input.enqueue(
        `${JSON.stringify({
          type: 'control_request',
          request_id: 'stop-bash-wf',
          request: { subtype: 'stop_task', task_id: bashId },
        })}\n`,
      )
    }
    await harness.close()
  }
}, 15_000)

test('without local_bash, waits for sibling agent stop_task unwind and delivers one combined follow-up', async () => {
  const harness = startHarness()
  const agentAId = 'bg-agent-sibling-a'
  const agentBId = 'bg-agent-sibling-b'
  const agentBAbort = new AbortController()
  let unwindTimer: ReturnType<typeof setTimeout> | undefined
  let followUpPrompt = ''

  agentBAbort.signal.addEventListener(
    'abort',
    () => {
      unwindTimer = setTimeout(() => {
        enqueueAgentNotification({
          taskId: agentBId,
          description: 'sibling B',
          status: 'killed',
          setAppState: harness.setState,
          toolUseId: 'tool-sibling-b',
          finalMessage: 'SIBLING_B_PARTIAL',
        })
      }, 250)
    },
    { once: true },
  )

  askHandler = async function* (params) {
    if (askCalls === 1) {
      harness.setState(prev => ({
        ...prev,
        tasks: {
          ...prev.tasks,
          [agentAId]: {
            ...createTaskStateBase(agentAId, 'local_agent', 'sibling A', 'tool-sibling-a'),
            type: 'local_agent',
            status: 'running',
            agentId: agentAId,
            prompt: 'work A',
            selectedAgent: { agentType: 'general-purpose' } as never,
            agentType: 'general-purpose',
            abortController: new AbortController(),
            retrieved: false,
            lastReportedToolCount: 0,
            lastReportedTokenCount: 0,
            isBackgrounded: true,
            pendingMessages: [],
            retain: false,
            diskLoaded: false,
          },
          [agentBId]: {
            ...createTaskStateBase(agentBId, 'local_agent', 'sibling B', 'tool-sibling-b'),
            type: 'local_agent',
            status: 'running',
            agentId: agentBId,
            prompt: 'work B',
            selectedAgent: { agentType: 'general-purpose' } as never,
            agentType: 'general-purpose',
            abortController: agentBAbort,
            retrieved: false,
            lastReportedToolCount: 0,
            lastReportedTokenCount: 0,
            isBackgrounded: true,
            pendingMessages: [],
            retain: false,
            diskLoaded: false,
          },
        },
      }))
      yield makeResultMessage('Turn 1 held result (2 agents)')
      return
    }
    followUpPrompt = String(params.prompt)
    yield makeResultMessage('Combined follow-up for A and B')
  }

  try {
    harness.input.enqueue(
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'start two agents' } })}\n`,
    )
    await until(() => askCalls === 1 && harness.getState().tasks[agentBId]?.status === 'running')
    await Bun.sleep(150)

    // Agent A finishes first and gets deferred while Agent B is still running.
    harness.setState(prev => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        [agentAId]: {
          ...prev.tasks[agentAId]!,
          status: 'completed',
          endTime: Date.now(),
        } as never,
      },
    }))
    enqueueAgentNotification({
      taskId: agentAId,
      description: 'sibling A',
      status: 'completed',
      setAppState: harness.setState,
      toolUseId: 'tool-sibling-a',
      finalMessage: 'SIBLING_A_RESULT',
    })
    await Bun.sleep(150)
    expect(askCalls).toBe(1)
    expect(harness.events.filter(e => e.type === 'result')).toHaveLength(0)

    // Standalone stop_task on Agent B (with no local_bash running) sets status='killed',
    // notified=false immediately and unwinds 250ms before enqueueAgentNotification.
    harness.input.enqueue(
      `${JSON.stringify({
        type: 'control_request',
        request_id: 'stop-sibling-b',
        request: { subtype: 'stop_task', task_id: agentBId },
      })}\n`,
    )

    await until(() => askCalls === 2 && harness.events.some(e => e.type === 'result'))
    await Bun.sleep(150)

    expect(followUpPrompt).toContain('SIBLING_A_RESULT')
    expect(followUpPrompt).toContain('SIBLING_B_PARTIAL')
    const results = harness.events.filter(e => e.type === 'result')
    expect(results).toHaveLength(1)
    expect(results[0]?.result).toBe('Combined follow-up for A and B')
  } finally {
    if (unwindTimer) clearTimeout(unwindTimer)
    await harness.close()
  }
}, 15_000)

test('without local_bash, waits for single local_workflow disk-write gap without stranding notification', async () => {
  const harness = startHarness()
  const workflowId = 'bg-wf-no-bash'
  let wfTimer: ReturnType<typeof setTimeout> | undefined

  askHandler = async function* (params) {
    if (askCalls === 1) {
      harness.setState(prev => ({
        ...prev,
        tasks: {
          ...prev.tasks,
          [workflowId]: {
            ...createTaskStateBase(workflowId, 'local_workflow', 'solo workflow', 'tool-solo-wf'),
            type: 'local_workflow',
            status: 'running',
            summary: 'solo workflow',
            agentCount: 1,
            totalTokens: 10,
            totalToolCalls: 1,
            logs: [],
          } as never,
        },
      }))
      yield makeResultMessage('Turn 1 held solo workflow result')
      return
    }
    expect(String(params.prompt)).toContain(workflowId)
    yield makeResultMessage('Solo workflow follow-up result')
  }

  try {
    harness.input.enqueue(
      `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'start solo workflow' } })}\n`,
    )
    await until(() => askCalls === 1 && harness.getState().tasks[workflowId]?.status === 'running')
    await Bun.sleep(150)
    expect(harness.events.filter(e => e.type === 'result')).toHaveLength(0)

    harness.setState(prev => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        [workflowId]: {
          ...prev.tasks[workflowId]!,
          status: 'completed',
          endTime: Date.now(),
        } as never,
      },
    }))

    wfTimer = setTimeout(() => {
      enqueueWorkflowNotification({
        taskId: workflowId,
        summary: 'solo workflow completed',
        status: 'completed',
        agentCount: 1,
        totalTokens: 10,
        totalToolCalls: 1,
        durationMs: 250,
        setAppState: harness.setState,
        toolUseId: 'tool-solo-wf',
      })
    }, 250)

    await until(() => askCalls === 2 && harness.events.some(e => e.type === 'result'))
    await Bun.sleep(150)

    const results = harness.events.filter(e => e.type === 'result')
    expect(results).toHaveLength(1)
    expect(results[0]?.result).toBe('Solo workflow follow-up result')
  } finally {
    if (wfTimer) clearTimeout(wfTimer)
    await harness.close()
  }
}, 15_000)
