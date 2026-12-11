import { afterAll, beforeEach, expect, mock, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'
import { asAgentId } from '../types/ids.js'

const home = mkdtempSync(join(tmpdir(), 'print-idle-wakeup-mailbox-'))
const originalEnv = { ...process.env }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(
    home,
    {
      CLAUDE_CODE_SIMPLE: '1',
      CC_HAHA_AGENT_TEAMS_ENABLED: '1',
      CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
    },
    originalEnv,
  ),
)

const prompts: string[] = []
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
    const prompt =
      typeof params.prompt === 'string'
        ? params.prompt
        : JSON.stringify(params.prompt)
    prompts.push(prompt)
    yield* askHandler(params)
  },
}))

const { __runHeadlessStreamingForTests } = await import('./print.js')
const { StructuredIO } = await import('./structuredIO.js')
const { Stream } = await import('../utils/stream.js')
const { getDefaultAppState } = await import('../state/AppStateStore.js')
const { createTaskStateBase } = await import('../Task.js')
const { enqueueAgentNotification } = await import('../tasks/LocalAgentTask/LocalAgentTask.js')
const { clearCommandQueue, enqueuePendingNotification } = await import('../utils/messageQueueManager.js')
const { drainSdkEvents } = await import('../utils/sdkEventQueue.js')
const {
  getIsInteractive,
  getOriginalCwd,
  getSessionId,
  setIsInteractive,
  setOriginalCwd,
} = await import('../bootstrap/state.js')
const mailbox = await import('../utils/teammateMailbox.js')
const { readTeamFile, writeTeamFileAsync } = await import('../utils/swarm/teamHelpers.js')
const {
  ensureTeamRuntimeControl,
  mutateTeamRuntimeControl,
  teamControlIdentity,
} = await import('../utils/swarm/teamRuntimeControlStore.js')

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
  prompts.length = 0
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

function makeRunningBashTask(taskId: string) {
  return {
    ...createTaskStateBase(taskId, 'local_bash', 'long-lived shell', `tool-${taskId}`),
    type: 'local_bash' as const,
    status: 'running' as const,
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
  }
}

function makeRunningAgentTask(taskId: string) {
  return {
    ...createTaskStateBase(taskId, 'local_agent', 'bg agent', `tool-${taskId}`),
    type: 'local_agent' as const,
    status: 'running' as const,
    agentId: taskId,
    prompt: 'do background work',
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
  }
}

function startHarness(team?: string) {
  const defaults = getDefaultAppState()
  const leadId = team ? `team-lead@${team}` : undefined
  const workerId = team ? `worker@${team}` : undefined
  let state = {
    ...defaults,
    ...(team && leadId && workerId
      ? {
          teamContext: {
            teamName: team,
            teamFilePath: join(home, 'teams', team, 'config.json'),
            leadAgentId: leadId,
            teammates: {
              [leadId]: { name: 'team-lead' },
              [workerId]: { name: 'worker' },
            },
          },
        }
      : {}),
  } as unknown as typeof defaults

  const input = new Stream<string>()
  const events: Array<Record<string, unknown>> = []
  const controlResponses = new Set<string>()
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
    { outputFormat: 'stream-json' } as never,
  )
  const drain = (async () => {
    for await (const event of output) {
      const record = event as Record<string, unknown>
      events.push(record)
      const response = record.response as { request_id?: string } | undefined
      if (record.type === 'control_response' && response?.request_id) {
        controlResponses.add(response.request_id)
      }
    }
  })()

  const send = (message: unknown) => input.enqueue(`${JSON.stringify(message)}\n`)
  return {
    input,
    events,
    getState: () => state,
    setState: (update: (prev: typeof state) => typeof state) => {
      state = update(state)
    },
    say: (content: string) => send({ type: 'user', message: { role: 'user', content } }),
    async control(subtype: string, fields: Record<string, unknown> = {}) {
      const id = `${subtype}-${crypto.randomUUID()}`
      send({ type: 'control_request', request_id: id, request: { subtype, ...fields } })
      await until(() => controlResponses.has(id))
    },
    async close() {
      // Clear active background tasks & teammates so closing stdin terminates cleanly.
      state = {
        ...state,
        tasks: {},
        ...(state.teamContext && leadId
          ? {
              teamContext: {
                ...state.teamContext,
                teammates: { [leadId]: { name: 'team-lead' } },
              },
            }
          : {}),
      } as typeof state
      input.done()
      await drain
      clearCommandQueue()
    },
  }
}

test('wakes an idle main session when a background shell task-notification is enqueued', async () => {
  const harness = startHarness()
  askHandler = async function* (params) {
    const text = String(params.prompt)
    yield makeResultMessage(text.includes('failed-shell-1') ? 'Handled failed shell' : 'Initial turn done')
  }

  try {
    harness.say('initial prompt')
    await until(() =>
      harness.events.some(
        e => e.type === 'system' && e.subtype === 'session_state_changed' && e.state === 'idle',
      ),
    )
    expect(prompts).toHaveLength(1)

    // Enqueue a main-thread failed shell notification while the session is completely idle.
    enqueuePendingNotification({
      mode: 'task-notification',
      value: [
        '<task-notification>',
        '<task-id>failed-shell-1</task-id>',
        '<output-file>/tmp/failed-shell-1.output</output-file>',
        '<status>failed</status>',
        '<summary>Background command "build" failed with exit code 1</summary>',
        '</task-notification>',
      ].join('\n'),
    })

    await until(() => prompts.length === 2)
    expect(prompts[1]).toContain('failed-shell-1')
    expect(prompts[1]).toContain('<status>failed</status>')
    await until(() =>
      harness.events.some(e => e.type === 'result' && e.result === 'Handled failed shell'),
    )
  } finally {
    await harness.close()
  }
}, 15_000)

test('wakes an idle main session for a local_agent notification and ignores child-owned or suppressed notifications', async () => {
  const harness = startHarness()
  askHandler = async function* (params) {
    const text = String(params.prompt)
    yield makeResultMessage(text.includes('IDLE_AGENT_RESULT') ? 'Handled idle agent' : 'Initial turn done')
  }

  try {
    harness.say('initial prompt')
    await until(() =>
      harness.events.some(
        e => e.type === 'system' && e.subtype === 'session_state_changed' && e.state === 'idle',
      ),
    )
    expect(prompts).toHaveLength(1)

    // Child-owned task notification must NOT wake the main session.
    enqueuePendingNotification({
      mode: 'task-notification',
      agentId: asAgentId('nested-parent'),
      value: '<task-notification><task-id>child-task</task-id><status>completed</status><summary>Child done</summary></task-notification>',
    })
    await Bun.sleep(150)
    expect(prompts).toHaveLength(1)

    // Main-thread local_agent notification must wake the idle session and run follow-up.
    enqueuePendingNotification({
      mode: 'task-notification',
      value: [
        '<task-notification>',
        '<task-id>idle-agent-1</task-id>',
        '<task-type>local_agent</task-type>',
        '<output-file>/tmp/idle-agent-1.output</output-file>',
        '<status>completed</status>',
        '<summary>Agent "audit" completed</summary>',
        '<result>IDLE_AGENT_RESULT</result>',
        '</task-notification>',
      ].join('\n'),
    })
    await until(() => prompts.length === 2)
    expect(prompts[1]).toContain('IDLE_AGENT_RESULT')
    await until(() =>
      harness.events.filter(
        e => e.type === 'system' && e.subtype === 'session_state_changed' && e.state === 'idle',
      ).length >= 2,
    )

    // Interrupt suppresses subsequent background task follow-ups while idle.
    await harness.control('interrupt')
    enqueuePendingNotification({
      mode: 'task-notification',
      value: '<task-notification><task-id>suppressed-shell</task-id><status>failed</status><summary>Suppressed</summary></task-notification>',
    })
    await Bun.sleep(200)
    expect(prompts).toHaveLength(2)
    expect(
      harness.events.some(
        e => e.subtype === 'task_notification' && e.task_id === 'suppressed-shell',
      ),
    ).toBe(true)
  } finally {
    await harness.close()
  }
}, 15_000)

test('delivers team-lead mailbox messages while waiting on a background local_bash task', async () => {
  const team = 'bg-bash-lead-mail'
  const harness = startHarness(team)
  const bashId = 'bg-bash-keepalive-team'

  askHandler = async function* (params) {
    const text = String(params.prompt)
    if (text === 'start bg bash') {
      harness.setState(prev => ({
        ...prev,
        tasks: {
          ...prev.tasks,
          [bashId]: makeRunningBashTask(bashId) as never,
        },
      }))
      yield makeResultMessage('Background bash running')
      return
    }
    yield makeResultMessage(`Processed: ${text}`)
  }

  try {
    harness.say('start bg bash')
    await until(() => prompts.length === 1 && harness.getState().tasks[bashId]?.status === 'running')
    await Bun.sleep(150)

    // Teammate reports while the lead is parked in waiting_for_agents on local_bash.
    expect(
      await mailbox.writeToMailbox(
        'team-lead',
        { from: 'worker', text: 'Progress report from worker', timestamp: new Date().toISOString() },
        team,
      ),
    ).toBe(true)

    await until(() => prompts.length === 2)
    expect(prompts[1]).toContain('Progress report from worker')
    expect(await mailbox.readUnreadMessages('team-lead', team)).toEqual([])
    expect(harness.getState().tasks[bashId]?.status).toBe('running')
  } finally {
    await harness.close()
  }
}, 15_000)

test('delivers team-lead mailbox messages while waiting on a background local_agent without breaking deferred agent follow-up', async () => {
  const team = 'bg-agent-lead-mail'
  const harness = startHarness(team)
  const agentId = 'bg-agent-keepalive-team'

  askHandler = async function* (params) {
    const text = String(params.prompt)
    if (text === 'start bg agent') {
      harness.setState(prev => ({
        ...prev,
        tasks: {
          ...prev.tasks,
          [agentId]: makeRunningAgentTask(agentId) as never,
        },
      }))
      yield makeResultMessage('Turn 1 held result')
      return
    }
    if (text.includes('Worker error report')) {
      yield makeResultMessage('Handled worker error while subagent still runs')
      return
    }
    yield makeResultMessage('Final follow-up after subagent')
  }

  try {
    harness.say('start bg agent')
    await until(() => prompts.length === 1 && harness.getState().tasks[agentId]?.status === 'running')
    await Bun.sleep(150)

    // Teammate sends a report while the background subagent is still running.
    expect(
      await mailbox.writeToMailbox(
        'team-lead',
        { from: 'worker', text: 'Worker error report', timestamp: new Date().toISOString() },
        team,
      ),
    ).toBe(true)

    await until(() => prompts.length === 2)
    expect(prompts[1]).toContain('Worker error report')
    expect(await mailbox.readUnreadMessages('team-lead', team)).toEqual([])
    expect(harness.getState().tasks[agentId]?.status).toBe('running')

    // Now the background subagent finishes; its deferred notification still triggers a follow-up turn.
    harness.setState(prev => ({
      ...prev,
      tasks: {
        ...prev.tasks,
        [agentId]: {
          ...prev.tasks[agentId]!,
          status: 'completed',
          endTime: Date.now(),
        } as never,
      },
    }))
    enqueueAgentNotification({
      taskId: agentId,
      description: 'bg agent',
      status: 'completed',
      setAppState: harness.setState,
      toolUseId: `tool-${agentId}`,
      finalMessage: 'BG_AGENT_FINAL_OUTPUT',
    })

    await until(() => prompts.length === 3)
    expect(prompts[2]).toContain('BG_AGENT_FINAL_OUTPUT')
    await until(() =>
      harness.events.some(e => e.type === 'result' && e.result === 'Final follow-up after subagent'),
    )
  } finally {
    await harness.close()
  }
}, 15_000)

test('holds team-lead mailbox during team_plan_pause while waiting on background tasks and delivers on team_runtime_resume', async () => {
  const team = 'bg-bash-pause-resume'
  const createdAt = 1_790_000_000_000
  await writeTeamFileAsync(team, {
    name: team,
    createdAt,
    leadAgentId: `team-lead@${team}`,
    leadSessionId: getSessionId(),
    reviewRequired: true,
    members: [
      { agentId: `team-lead@${team}`, name: 'team-lead', joinedAt: createdAt, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: `worker@${team}`, name: 'worker', joinedAt: createdAt, tmuxPaneId: '', cwd: home, subscriptions: [], backendType: 'process', sessionId: 'worker-session', isActive: true },
    ],
  })
  const identity = teamControlIdentity(readTeamFile(team)!)
  await ensureTeamRuntimeControl(team, identity, 'test-owner', { approvedLaunch: true })

  const harness = startHarness(team)
  const bashId = 'bg-bash-pause-keepalive'
  askHandler = async function* (params) {
    if (String(params.prompt) === 'start bg bash') {
      harness.setState(prev => ({
        ...prev,
        tasks: {
          ...prev.tasks,
          [bashId]: makeRunningBashTask(bashId) as never,
        },
      }))
    }
    yield makeResultMessage('ok')
  }

  try {
    harness.say('start bg bash')
    await until(() => prompts.length === 1 && harness.getState().tasks[bashId]?.status === 'running')

    await harness.control('team_plan_pause')
    await mutateTeamRuntimeControl(team, identity, current => ({
      ...current,
      status: 'paused',
      epoch: current.epoch + 1,
    }))

    expect(
      await mailbox.writeToMailbox(
        'team-lead',
        { from: 'worker', text: 'Held while paused', timestamp: new Date().toISOString() },
        team,
      ),
    ).toBe(true)
    await Bun.sleep(650)
    expect(prompts).toHaveLength(1)
    expect((await mailbox.readUnreadMessages('team-lead', team)).map(m => m.text)).toEqual(['Held while paused'])

    const resumed = await mutateTeamRuntimeControl(team, identity, current => ({
      ...current,
      status: 'resuming',
      epoch: current.epoch + 1,
      resume: {
        requestId: 'resume-req-1',
        epoch: current.epoch + 1,
        createdAt: Date.now(),
        eligibleSessionIds: [],
        startedSessionIds: [],
      },
    }))
    await harness.control('team_runtime_resume', {
      team_name: team,
      created_at: createdAt,
      incarnation_id: identity.incarnationId,
      epoch: resumed.epoch,
      request_id: 'resume-req-1',
    })

    await until(() => prompts.length === 2)
    expect(prompts[1]).toContain('Held while paused')
    expect(await mailbox.readUnreadMessages('team-lead', team)).toEqual([])
  } finally {
    await harness.close()
  }
}, 15_000)

test('does not wake a disposed session when a task-notification is enqueued after shutdown', async () => {
  const harness = startHarness()
  askHandler = async function* () {
    yield makeResultMessage('done')
  }

  harness.say('only turn')
  await until(() =>
    harness.events.some(
      e => e.type === 'system' && e.subtype === 'session_state_changed' && e.state === 'idle',
    ),
  )
  await harness.close()
  expect(prompts).toHaveLength(1)

  enqueuePendingNotification({
    mode: 'task-notification',
    value: '<task-notification><task-id>late-after-close</task-id><status>completed</status><summary>Late</summary></task-notification>',
  })
  await Bun.sleep(150)
  expect(prompts).toHaveLength(1)
  clearCommandQueue()
}, 15_000)

test('suppressed idle task-notification after a plain interrupt does not block team-lead mailbox delivery', async () => {
  const team = 'interrupt-suppressed-notif-mail'
  const harness = startHarness(team)
  askHandler = async function* () {
    yield makeResultMessage('ok')
  }

  try {
    harness.say('start')
    await until(() =>
      harness.events.some(
        e => e.type === 'system' && e.subtype === 'session_state_changed' && e.state === 'idle',
      ),
    )
    await harness.control('interrupt')

    // Suppressed task-notification arrives while idle; it must not wake ask()
    // AND must not block teammate mail from being delivered.
    enqueuePendingNotification({
      mode: 'task-notification',
      value: '<task-notification><task-id>suppressed-bg</task-id><status>failed</status><summary>Suppressed</summary></task-notification>',
    })
    expect(
      await mailbox.writeToMailbox(
        'team-lead',
        { from: 'worker', text: 'Report after plain interrupt', timestamp: new Date().toISOString() },
        team,
      ),
    ).toBe(true)

    await until(() => prompts.length === 2)
    expect(prompts[1]).toContain('Report after plain interrupt')
    expect(await mailbox.readUnreadMessages('team-lead', team)).toEqual([])
  } finally {
    await harness.close()
  }
}, 15_000)

test('routes teammate permission requests and shutdown approvals while waiting on a background task', async () => {
  const team = 'bg-bash-protocol-mail'
  const createdAt = 1_790_000_000_000
  await writeTeamFileAsync(team, {
    name: team,
    createdAt,
    leadAgentId: `team-lead@${team}`,
    leadSessionId: getSessionId(),
    members: [
      { agentId: `team-lead@${team}`, name: 'team-lead', joinedAt: createdAt, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: `worker@${team}`, name: 'worker', joinedAt: createdAt, tmuxPaneId: '', cwd: home, subscriptions: [] },
    ],
  })

  const harness = startHarness(team)
  const bashId = 'bg-bash-protocol-keepalive'
  askHandler = async function* (params) {
    if (String(params.prompt) === 'start bg bash') {
      harness.setState(prev => ({
        ...prev,
        tasks: {
          ...prev.tasks,
          [bashId]: makeRunningBashTask(bashId) as never,
        },
      }))
    }
    yield makeResultMessage('ok')
  }

  try {
    harness.say('start bg bash')
    await until(() => prompts.length === 1 && harness.getState().tasks[bashId]?.status === 'running')
    await Bun.sleep(150)

    // 1. Permission-only mailbox batch is routed immediately without starting a model turn.
    const permissionRequest = JSON.stringify({
      type: 'permission_request',
      request_id: 'perm-bg-1',
      agent_id: 'worker',
      tool_name: 'Bash',
      tool_use_id: 'toolu_perm_bg_1',
      description: 'Run tests',
      input: { command: 'echo ok' },
      permission_suggestions: [],
    })
    expect(
      await mailbox.writeToMailbox(
        'team-lead',
        { from: 'worker', text: permissionRequest, timestamp: new Date().toISOString() },
        team,
      ),
    ).toBe(true)

    // Wait for the async permission bridge to claim the request and write its response to worker's mailbox.
    let workerMessages: Awaited<ReturnType<typeof mailbox.readUnreadMessages>> = []
    const permDeadline = Date.now() + 5_000
    while (workerMessages.length === 0 && Date.now() < permDeadline) {
      workerMessages = await mailbox.readUnreadMessages('worker', team)
      if (workerMessages.length === 0) await Bun.sleep(20)
    }
    expect(await mailbox.readUnreadMessages('team-lead', team)).toEqual([])
    expect(workerMessages).toHaveLength(1)
    expect(workerMessages[0]!.text).toContain('permission_response')
    expect(prompts).toHaveLength(1)

    // 2. shutdown_approved removes the teammate from team file & AppState and delivers the turn.
    const approval = JSON.stringify(
      mailbox.createShutdownApprovedMessage({
        requestId: 'shutdown-bg-1@worker',
        from: 'worker',
        backendType: 'in-process',
      }),
    )
    expect(
      await mailbox.writeToMailbox(
        'team-lead',
        { from: 'worker', text: approval, timestamp: new Date().toISOString() },
        team,
      ),
    ).toBe(true)

    await until(() => prompts.length === 2)
    expect(prompts[1]).toContain('shutdown_approved')
    expect(harness.getState().teamContext?.teammates?.[`worker@${team}`]).toBeUndefined()
    expect(readTeamFile(team)?.members.some(m => m.name === 'worker')).toBe(false)

    // Wait one poll cycle with no remaining active teammates so waiting_for_agents caches the stop state cleanly.
    await Bun.sleep(600)
    expect(prompts).toHaveLength(2)
    expect(harness.getState().tasks[bashId]?.status).toBe('running')
  } finally {
    await harness.close()
  }
}, 15_000)
