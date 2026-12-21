import { afterAll, beforeEach, expect, mock, spyOn, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../scripts/pr/test-environment.js'

const home = mkdtempSync(join(tmpdir(), 'lead-team-finished-'))
const originalEnv = { ...process.env }
for (const key of Object.keys(process.env)) delete process.env[key]
Object.assign(
  process.env,
  createSandboxedTestEnvironment(
    home,
    { CLAUDE_CODE_SIMPLE: '1', CC_HAHA_AGENT_TEAMS_ENABLED: '1' },
    originalEnv,
  ),
)

const CREATED_AT = 1_790_000_000_000

// Each lead turn records its prompt instead of calling a model.
const prompts: Array<{ text: string; isMeta?: boolean }> = []
let onPrompt: ((text: string) => void) | undefined
const queryEngine = await import('../QueryEngine.js')
const originalQueryEngine = { ...queryEngine }
mock.module('../QueryEngine.js', () => ({
  ...queryEngine,
  ask: async function* (params: { prompt: unknown; isMeta?: boolean }) {
    prompts.push({
      text:
        typeof params.prompt === 'string'
          ? params.prompt
          : JSON.stringify(params.prompt),
      isMeta: params.isMeta,
    })
    onPrompt?.(prompts[prompts.length - 1]!.text)
  },
}))

const { __runHeadlessStreamingForTests, TEAM_FINISHED_SETTLE_MS } = await import('./print.js')
const { StructuredIO } = await import('./structuredIO.js')
const { Stream } = await import('../utils/stream.js')
const { getDefaultAppState } = await import('../state/AppStateStore.js')
const commandQueue = await import('../utils/messageQueueManager.js')
const { clearCommandQueue } = commandQueue
const { getSessionId, setIsInteractive, getIsInteractive } = await import(
  '../bootstrap/state.js'
)
const mailbox = await import('../utils/teammateMailbox.js')
const { getTeamDir, readTeamFile, writeTeamFileAsync } = await import('../utils/swarm/teamHelpers.js')
const { ensureTeamRuntimeControl, teamControlIdentity } = await import('../utils/swarm/teamRuntimeControlStore.js')
const tasks = await import('../utils/tasks.js')

const wasInteractive = getIsInteractive()
setIsInteractive(false)
afterAll(() => {
  // mock.restore does not undo mock.module; later files in the same run
  // must see the real QueryEngine.
  mock.module('../QueryEngine.js', () => originalQueryEngine)
  clearCommandQueue()
  setIsInteractive(wasInteractive)
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnv)
  rmSync(home, { recursive: true, force: true })
})

beforeEach(() => {
  prompts.length = 0
  onPrompt = undefined
  clearCommandQueue()
})

/** An approved desktop team whose only task is done and whose worker is idle. */
async function finishedTeam(team: string): Promise<void> {
  await setWorker(team, { isActive: false })
  const listId = tasks.getCanonicalTeamTaskListId(team)
  await tasks.withTaskListLifecycleLock(listId, () =>
    tasks.beginTaskListLifecycle(listId, {
      teamName: team,
      createdAt: CREATED_AT,
      leadSessionId: 'lead-session',
    }),
  )
  await tasks.createTask(listId, {
    subject: 'work',
    description: '',
    status: 'completed',
    blocks: [],
    blockedBy: [],
  })
}

async function setWorker(
  team: string,
  worker: { isActive: boolean; terminated?: boolean },
  leadSessionId = 'lead-session',
): Promise<void> {
  await writeTeamFileAsync(team, {
    name: team,
    createdAt: CREATED_AT,
    leadAgentId: `team-lead@${team}`,
    leadSessionId,
    reviewRequired: true,
    members: [
      { agentId: `team-lead@${team}`, name: 'team-lead', joinedAt: CREATED_AT, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: `worker@${team}`, name: 'worker', joinedAt: CREATED_AT, tmuxPaneId: '', cwd: home, subscriptions: [], backendType: 'process', sessionId: 'worker-session', ...worker },
    ],
  })
}

function startLead(team: string, hasContext = true) {
  const leadId = `team-lead@${team}`
  const workerId = `worker@${team}`
  const defaults = getDefaultAppState()
  let state = {
    ...defaults,
    teamContext: hasContext ? {
      teamName: team,
      teamFilePath: join(home, 'teams', team, 'config.json'),
      leadAgentId: leadId,
      teammates: {
        [leadId]: { name: 'team-lead' },
        [workerId]: { name: 'worker' },
      },
    } : undefined,
  } as unknown as typeof defaults
  const input = new Stream<string>()
  const responses = new Set<string>()
  const output = __runHeadlessStreamingForTests(
    new StructuredIO(input),
    [],
    [],
    [],
    [],
    (() => undefined) as never,
    {},
    () => state,
    update => {
      state = update(state)
    },
    [],
    { outputFormat: 'stream-json' } as never,
  )
  const drained = (async () => {
    for await (const message of output) {
      const response = (message as { type?: string; response?: { request_id?: string } })
      if (response.type === 'control_response' && response.response?.request_id) {
        responses.add(response.response.request_id)
      }
    }
  })()
  const send = (message: unknown) => input.enqueue(`${JSON.stringify(message)}\n`)
  return {
    say: (content: string) => send({ type: 'user', message: { role: 'user', content } }),
    endInput: () => input.done(),
    teamName: () => state.teamContext?.teamName,
    async control(subtype: string, fields: Record<string, unknown> = {}) {
      const id = `${subtype}-${Math.random()}`
      send({ type: 'control_request', request_id: id, request: { subtype, ...fields } })
      await until(() => responses.has(id))
    },
    async close() {
      // Without teammates the closing input ends the session instead of
      // asking the lead to shut a team down.
      if (state.teamContext) state = { ...state, teamContext: { ...state.teamContext, teammates: { [leadId]: { name: 'team-lead' } } } } as typeof state
      input.done()
      await drained
      clearCommandQueue()
    },
  }
}

async function until(done: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms
  while (!done() && Date.now() < deadline) await Bun.sleep(20)
  expect(done()).toBe(true)
}

const reminders = () =>
  prompts.filter(prompt => prompt.text.includes('Every task on the shared task list'))

test('restoring a running team wakes an idle lead and delivers its backlog in separate turns', async () => {
  const team = 'restored-lead-mail'
  await setWorker(team, { isActive: true }, getSessionId())
  await ensureTeamRuntimeControl(team, teamControlIdentity(readTeamFile(team)!), 'test-owner', { approvedLaunch: true })
  const reports = ['first', 'second'].map(label => `${label}: ${'x'.repeat(25_000)}`)
  for (const text of reports) {
    expect(await mailbox.writeToMailbox('team-lead', {
      from: 'worker', text, timestamp: new Date().toISOString(),
    }, team)).toBe(true)
  }

  const lead = startLead(team, false)
  try {
    await lead.control('team_runtime_snapshot', { team_name: team, created_at: CREATED_AT })
    await until(() => prompts.length >= reports.length)
    expect(prompts.map(prompt => prompt.text)).toEqual(reports.map(text =>
      `<teammate-message teammate_id="worker">\n${text}\n</teammate-message>`,
    ))
    expect(await mailbox.readUnreadMessages('team-lead', team)).toEqual([])
  } finally {
    await lead.close()
  }
}, 15_000)

test('restoring a paused team keeps unread mail held without waking the idle lead', async () => {
  const team = 'restored-paused-lead-mail'
  await setWorker(team, { isActive: true }, getSessionId())
  const control = await ensureTeamRuntimeControl(team, teamControlIdentity(readTeamFile(team)!), 'test-owner', { approvedLaunch: false })
  expect(control.status).toBe('paused')
  expect(await mailbox.writeToMailbox('team-lead', {
    from: 'worker', text: 'held report', timestamp: new Date().toISOString(),
  }, team)).toBe(true)

  const lead = startLead(team, false)
  try {
    await lead.control('team_runtime_snapshot', { team_name: team, created_at: CREATED_AT })
    await Bun.sleep(600)
    expect(prompts).toEqual([])
    expect((await mailbox.readUnreadMessages('team-lead', team)).map(m => m.text)).toEqual(['held report'])
  } finally {
    await lead.close()
  }
}, 15_000)

test('a user message arriving while claimed mail prepares a turn preempts the mail and returns it to the inbox', async () => {
  const team = 'preempted-lead-mail'
  await setWorker(team, { isActive: true }, getSessionId())
  await ensureTeamRuntimeControl(team, teamControlIdentity(readTeamFile(team)!), 'test-owner', { approvedLaunch: true })
  expect(await mailbox.writeToMailbox('team-lead', {
    from: 'worker', text: 'deferred report', timestamp: new Date().toISOString(),
  }, team)).toBe(true)

  const lead = startLead(team, false)
  const realClaim = mailbox.claimMailboxMessages
  let preempted = false
  const claim = spyOn(mailbox, 'claimMailboxMessages').mockImplementation(async (...args: Parameters<typeof realClaim>) => {
    const claimed = await realClaim(...args)
    if (!preempted && claimed && claimed.length > 0) {
      preempted = true
      // Enqueue a user turn right as run(leadMail) is about to prepare its turn.
      queueMicrotask(() => lead.say('user goes first'))
    }
    return claimed
  })
  try {
    await lead.control('team_runtime_snapshot', { team_name: team, created_at: CREATED_AT })
    await until(() => prompts.length >= 2)
    expect(prompts.map(prompt => prompt.text)).toEqual([
      'user goes first',
      '<teammate-message teammate_id="worker">\ndeferred report\n</teammate-message>',
    ])
    expect(await mailbox.readUnreadMessages('team-lead', team)).toEqual([])
  } finally {
    claim.mockRestore()
    await lead.close()
  }
}, 15_000)

test('a mailbox poll released after its lead closes cannot enqueue another turn', async () => {
  const team = 'closed-lead-poll'
  await finishedTeam(team)
  let releaseRead!: () => void
  let readStarted!: () => void
  const started = new Promise<void>(resolve => { readStarted = resolve })
  const released = new Promise<void>(resolve => { releaseRead = resolve })
  const realRead = mailbox.readUnreadMessages
  let held = false
  const read = spyOn(mailbox, 'readUnreadMessages').mockImplementation(async (...args: Parameters<typeof realRead>) => {
    if (args[1] === team && !held) {
      held = true
      readStarted()
      await released
      return []
    }
    return realRead(...args)
  })
  const lead = startLead(team)
  let closed = false
  let unsubscribe: (() => void) | undefined
  try {
    lead.say('prior turn')
    await Promise.race([started, Bun.sleep(3000).then(() => { throw new Error('mailbox read did not start') })])
    await lead.close()
    closed = true
    prompts.length = 0
    clearCommandQueue()
    const enqueued: unknown[] = []
    unsubscribe = commandQueue.subscribeToCommandQueue(() => {
      enqueued.push(...commandQueue.getCommandQueue().map(command => command.value))
    })
    releaseRead()
    // Drain the released read's continuations. The subscriber observes even a
    // stale command that run() immediately consumes from the global queue.
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(enqueued).toEqual([])
    expect(prompts).toEqual([])
  } finally {
    releaseRead()
    read.mockRestore()
    unsubscribe?.()
    if (!closed) await lead.close()
    clearCommandQueue()
  }
}, 10_000)

test('closing input during a turn still lets the lead shut down its team', async () => {
  const team = 'input-closed-team'
  await finishedTeam(team)
  const lead = startLead(team)
  let closed: Promise<void> | undefined
  onPrompt = text => {
    if (text === 'finish the team') lead.endInput()
    else if (text.includes('Shut down your team and prepare your final response')) closed = lead.close()
  }
  try {
    lead.say('finish the team')
    await until(() => closed !== undefined)
    await closed
    expect(prompts.map(prompt => prompt.text)).toHaveLength(2)
    expect(prompts[0]!.text).toBe('finish the team')
    expect(prompts[1]!.isMeta).toBe(true)
    expect(prompts[1]!.text).toContain('Shut down your team and prepare your final response')
  } finally {
    onPrompt = undefined
    await lead.close()
  }
}, 10_000)

test('a lead that stops after its members approve the shutdown is reminded again, to delete the team', async () => {
  const team = 'finished-team'
  await finishedTeam(team)
  const lead = startLead(team)
  try {
    lead.say('report the result')
    await until(() => reminders().length === 1)
    // Hidden from the chat, and it names the member still running.
    expect(reminders()[0]!.isMeta).toBe(true)
    expect(reminders()[0]!.text).toContain('send each of worker its own shutdown_request')

    // Nothing changed: no second reminder, however long the lead stays idle.
    await Bun.sleep(TEAM_FINISHED_SETTLE_MS + 1_000)
    expect(reminders()).toHaveLength(1)

    // The lead shut the member down; its approval reaches the lead, which
    // then stops without calling TeamDelete.
    await setWorker(team, { isActive: false, terminated: true })
    // Written as a desktop member's SendMessage writes it.
    const approval = JSON.stringify(mailbox.createShutdownApprovedMessage({
      requestId: `shutdown-1@worker`,
      from: 'worker',
      backendType: 'process',
    }))
    await mailbox.writeToMailbox('team-lead', { from: 'worker', text: approval, timestamp: new Date().toISOString() }, team)

    await until(() => reminders().length === 2)
    expect(reminders()[1]!.isMeta).toBe(true)
    expect(reminders()[1]!.text).toContain('every teammate has already stopped, so call TeamDelete')
    // The approval was read first, as its own turn.
    const order = prompts.map(prompt =>
      prompt.isMeta ? 'reminder' : prompt.text.includes('shutdown_approved') ? 'approval' : prompt.text,
    )
    expect(order).toEqual(['report the result', 'reminder', 'approval', 'reminder'])
  } finally {
    await lead.close()
  }
}, 30_000)

test('a paused team is not reminded while the host holds its lead', async () => {
  const team = 'paused-finished-team'
  await finishedTeam(team)
  const lead = startLead(team)
  try {
    lead.say('start')
    await until(() => prompts.length === 1)
    await lead.control('team_plan_pause')

    await Bun.sleep(TEAM_FINISHED_SETTLE_MS + 1_500)
    expect(prompts.map(prompt => prompt.text)).toEqual(['start'])
  } finally {
    await lead.close()
  }
}, 30_000)

test('a delayed End leaves the same-name successor attached to the lead', async () => {
  const team = 'same-name-successor'
  await setWorker(team, { isActive: false }, getSessionId())
  const original = readTeamFile(team)!
  const successor = { ...original, createdAt: original.createdAt + 1 }
  await writeTeamFileAsync(team, successor)
  const lead = startLead(team, false)
  try {
    await lead.control('team_runtime_snapshot', { team_name: team, created_at: successor.createdAt })
    expect(lead.teamName()).toBe(team)
    await lead.control('team_runtime_ended', { team_name: team, created_at: original.createdAt })
    await lead.control('team_runtime_ended', { team_name: team })
    expect(lead.teamName()).toBe(team)
    rmSync(getTeamDir(team), { recursive: true, force: true })
    await lead.control('team_runtime_ended', { team_name: team, created_at: original.createdAt })
    expect(lead.teamName()).toBe(team)
    await lead.control('team_runtime_ended', { team_name: team, created_at: successor.createdAt })
    expect(lead.teamName()).toBeUndefined()
  } finally {
    await lead.close()
  }
}, 30_000)

test('a matching End detaches the old lead after another lead creates a same-name team', async () => {
  const team = 'same-name-new-lead'
  await setWorker(team, { isActive: false }, getSessionId())
  const original = readTeamFile(team)!
  const lead = startLead(team, false)
  try {
    await lead.control('team_runtime_snapshot', { team_name: team, created_at: original.createdAt })
    expect(lead.teamName()).toBe(team)
    rmSync(getTeamDir(team), { recursive: true, force: true })
    const successor = { ...original, createdAt: original.createdAt + 1, leadSessionId: 'other-lead' }
    await writeTeamFileAsync(team, successor)
    await lead.control('team_runtime_ended', { team_name: team, created_at: original.createdAt })
    expect(lead.teamName()).toBeUndefined()
    expect(readTeamFile(team)).toEqual(successor)
  } finally {
    await lead.close()
  }
}, 30_000)

test('a lead lets go of a team the host ended, and only that team', async () => {
  const team = 'host-ended-team'
  await finishedTeam(team)
  const lead = startLead(team)
  try {
    await lead.control('team_runtime_ended', { team_name: 'another-team' })
    expect(lead.teamName()).toBe(team)
    rmSync(getTeamDir(team), { recursive: true, force: true })
    await lead.control('team_runtime_ended', { team_name: team })
    expect(lead.teamName()).toBeUndefined()
  } finally {
    await lead.close()
  }
}, 30_000)
