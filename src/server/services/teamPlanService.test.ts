import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TeamPlanService } from './teamPlanService.js'
import { sessionService } from './sessionService.js'
import { ApiError } from '../middleware/errorHandler.js'
import { approveTeamPlan, ensureTeamDraft, readTeamPlan, replaceTeamPlan, stageMember, submitTeamPlan } from '../../utils/swarm/teamPlanStore.js'
import * as teamPlanStore from '../../utils/swarm/teamPlanStore.js'
import { writeTeamFileAsync } from '../../utils/swarm/teamHelpers.js'
import type { TeamPlanRecord } from '../../shared/teamPlan.js'
const saved = { home: process.env.HOME, config: process.env.CLAUDE_CONFIG_DIR }
let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'team-plan-service-'))
  process.env.HOME = root
  process.env.CLAUDE_CONFIG_DIR = root
  await writeTeamFileAsync('review', { name: 'review', createdAt: 1, leadAgentId: 'lead', leadSessionId: 'session', members: [] })
})
afterEach(async () => {
  if (saved.home === undefined) delete process.env.HOME
  else process.env.HOME = saved.home
  if (saved.config === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = saved.config
  await rm(root, { recursive: true, force: true })
})
const identity = (plan: TeamPlanRecord) => ({ planId: plan.planId, sessionId: plan.sessionId, incarnationId: plan.incarnationId, expectedRevision: plan.revision, requestId: 'request' })
async function ready() {
  const runtime = { providerId: 'fake', modelId: 'fixture' }
  await ensureTeamDraft('review', 'session', runtime)
  const plan = await stageMember('review', { id: 'worker', name: 'Worker', agentType: 'general-purpose', prompt: 'fixture', runtime })
  const complete = await replaceTeamPlan('review', identity(plan), { tasks: [{ id: 't1', subject: 'fixture task', ownerId: 'worker', dependencies: [] }] })
  return submitTeamPlan('review', identity(complete))
}
async function settle(state: string) {
  for (let i = 0; i < 100; i++) {
    const plan = await readTeamPlan('review')
    if (plan?.state === state) return plan
    await Bun.sleep(5)
  }
  throw new Error(`Plan did not reach ${state}`)
}
test('approval launches once and returns frozen selected runtime to executor', async () => {
  let calls = 0
  let release!: () => void
  const barrier = new Promise<void>(resolve => { release = resolve })
  const service = new TeamPlanService({ validate: async plan => plan, launch: async plan => {
    calls++
    expect(plan.approvedSnapshot?.members[0]?.runtime.modelId).toBe('fixture')
    await barrier
    return { memberIds: { worker: 'child-1' } }
  }, stop: async () => {} })
  const plan = await ready()
  expect((await service.approve('review', identity(plan))).state).toBe('launching')
  await service.approve('review', identity(plan))
  expect(calls).toBe(1)
  release()
  expect((await settle('running')).launch?.memberIds).toEqual({ worker: 'child-1' })
})
test.each(['lean', 'missing', 'changing', 'aborted'] as const)('profile read recovery cannot edit or approve if metadata is %s', async (condition) => {
  const plan = await ready()
  const validate = async (_plan: TeamPlanRecord) => { throw new Error('must not validate an unavailable plan') }
  const service = new TeamPlanService({ validate, launch: async () => { throw new Error('must not launch') }, stop: async () => {} })
  const conflict = new ApiError(409, 'Session changed during recovery; retry', 'HISTORY_CHANGED')
  const retry = condition === 'lean' ? {
    filePath: join(root, 'leader.jsonl'), projectDir: 'review', workDir: root, transcriptMessageCount: 1,
    customTitle: null, agentProfile: 'lean' as const,
  } : null

  for (const operation of ['edit', 'approve'] as const) {
    const controller = new AbortController()
    const profileRead = spyOn(sessionService, 'getSessionLaunchInfo').mockImplementationOnce(async () => {
      if (condition === 'aborted') controller.abort()
      throw conflict
    })
    if (condition === 'changing') profileRead.mockRejectedValueOnce(conflict)
    else profileRead.mockResolvedValueOnce(retry)
    try {
      const change = operation === 'edit'
        ? service.update('review', identity(plan), { members: [] }, controller.signal)
        : service.approve('review', identity(plan), { signal: controller.signal })
      if (condition === 'lean') await expect(change).rejects.toMatchObject({ status: 400, message: 'Agent teams are unavailable in lean sessions' })
      else if (condition === 'aborted') await expect(change).rejects.toMatchObject({ name: 'AbortError' })
      else await expect(change).rejects.toBe(conflict)
      expect(profileRead).toHaveBeenCalledTimes(condition === 'aborted' ? 1 : 2)
      expect(await readTeamPlan('review')).toMatchObject({ revision: plan.revision, state: 'review_pending' })
    } finally { profileRead.mockRestore() }
  }
})

test('approval recovers a transient metadata conflict and still rejects a canceled plan', async () => {
  const plan = await ready()
  let launches = 0
  const service = new TeamPlanService({ validate: async item => item, launch: async () => {
    launches++
    return { memberIds: { worker: 'child-1' } }
  }, stop: async () => {} })
  const profileRead = spyOn(sessionService, 'getSessionLaunchInfo')
    .mockRejectedValueOnce(new ApiError(409, 'Session changed during recovery; retry', 'HISTORY_CHANGED'))
    .mockImplementationOnce(async () => {
      await service.action('review', 'cancel', identity(plan))
      return { filePath: join(root, 'leader.jsonl'), projectDir: 'review', workDir: root, transcriptMessageCount: 1,
        customTitle: null, agentProfile: 'standard' }
    })
  try {
    await expect(service.approve('review', identity(plan))).rejects.toMatchObject({ status: 409, message: 'Plan changed; review it again' })
    expect((await readTeamPlan('review'))?.state).toBe('cancelled')
    expect(launches).toBe(0)
  } finally { profileRead.mockRestore() }
})

test('a plan read while the approval is committing does not orphan the launch', async () => {
  let launches = 0
  const service = new TeamPlanService({ validate: async item => item, launch: async () => {
    launches++
    return { memberIds: { worker: 'child-1' } }
  }, stop: async () => {} })
  const plan = await ready()
  const commit = teamPlanStore.approveTeamPlan
  // The UI polls the plan while the approval runs: this read lands after the
  // plan already says `launching` but before the launch is registered.
  const approval = spyOn(teamPlanStore, 'approveTeamPlan').mockImplementation(async (...args: Parameters<typeof commit>) => {
    const result = await commit(...args)
    await service.getForSession('session')
    return result
  })
  try {
    expect((await service.approve('review', identity(plan))).state).toBe('launching')
  } finally {
    approval.mockRestore()
  }
  expect((await settle('running')).launch?.memberIds).toEqual({ worker: 'child-1' })
  expect(launches).toBe(1)
})
test('validation failure starts no process; launch failure requires explicit review retry', async () => {
  let calls = 0
  const plan = await ready()
  const invalid = new TeamPlanService({ validate: async () => { throw new Error('missing model') }, launch: async () => { calls++; return { memberIds: {} } }, stop: async () => {} })
  await expect(invalid.approve('review', identity(plan))).rejects.toThrow('missing model')
  expect(calls).toBe(0)
  expect((await readTeamPlan('review'))?.state).toBe('review_pending')
  const service = new TeamPlanService({ validate: async item => item, launch: async () => { throw new Error('fixture launch failed') }, stop: async () => {} })
  await service.approve('review', identity(plan))
  const failed = await settle('launch_failed')
  expect(failed.launch?.error).toBe('fixture launch failed')
  expect((await service.action('review', 'retry', identity(failed))).state).toBe('review_pending')
})
test('approving after an app restart starts the disconnected lead before launching', async () => {
  // The real launch refuses a lead without a process ("Team leader must be
  // connected before launching"); after a restart nothing had started it.
  let leaderConnected = false
  const started: string[] = []
  const service = new TeamPlanService({ validate: async item => item, launch: async () => {
    if (!leaderConnected) throw new Error('Team leader must be connected before launching')
    return { memberIds: { worker: 'child-1' } }
  }, stop: async () => {} })
  const startLeader = async (sessionId: string) => { started.push(sessionId); leaderConnected = true }
  const plan = await ready()
  expect((await service.approve('review', identity(plan), { startLeader })).state).toBe('launching')
  expect((await settle('running')).launch?.memberIds).toEqual({ worker: 'child-1' })
  // A replayed approval is already launching: it starts no second lead.
  await service.approve('review', identity(plan), { startLeader })
  expect(started).toEqual(['session'])
})
test('a lead that cannot start leaves the plan reviewable and launches nothing', async () => {
  let launches = 0
  const service = new TeamPlanService({ validate: async item => item, launch: async () => { launches++; return { memberIds: {} } }, stop: async () => {} })
  const plan = await ready()
  await expect(service.approve('review', identity(plan), { startLeader: async () => { throw new Error('CLI runtime crashed during startup (code 3)') } }))
    .rejects.toThrow('Team leader could not start: CLI runtime crashed during startup (code 3)')
  expect(launches).toBe(0)
  const pending = await readTeamPlan('review')
  expect(pending?.state).toBe('review_pending')
  // Once the lead can start, the same reviewed plan approves without a retry step.
  expect((await service.approve('review', identity(pending!), { startLeader: async () => {} })).state).toBe('launching')
  await settle('running')
  expect(launches).toBe(1)
})
test('cold server observes durable pending launch as interrupted instead of replaying', async () => {
  const plan = await ready()
  await approveTeamPlan('review', identity(plan), 'request', plan)
  const service = new TeamPlanService({ validate: async item => item, launch: async () => { throw new Error('must never launch') }, stop: async () => {} })
  expect((await service.getForSession('session'))?.state).toBe('interrupted')
})
test('a launch cut off before any member started fails like any launch and can be approved again', async () => {
  const plan = await ready()
  await approveTeamPlan('review', identity(plan), 'request', plan)
  const reclaimed: string[] = []
  const cold = new TeamPlanService({
    validate: async item => item, launch: async () => { throw new Error('must never launch') }, stop: async () => {},
    reclaimUnstarted: async item => { reclaimed.push(item.planId); return true },
  })
  const failed = await cold.getForSession('session')
  expect(failed?.state).toBe('launch_failed')
  expect(failed?.launch?.error).toContain('before any member started')
  expect(reclaimed).toEqual([plan.planId])
  // Nothing replays by itself; the user's retry goes back to review.
  expect((await cold.action('review', 'retry', identity(failed!))).state).toBe('review_pending')

  // One that may have started a member stays interrupted.
  const started = await readTeamPlan('review')
  await approveTeamPlan('review', identity(started!), 'second-request', started!)
  const maybeStarted = new TeamPlanService({
    validate: async item => item, launch: async () => { throw new Error('must never launch') }, stop: async () => {},
    reclaimUnstarted: async () => false,
  })
  expect((await maybeStarted.getForSession('session'))?.state).toBe('interrupted')
})

test('UI update only edits allocation, freezes catalog preset and marks human route', async () => {
  const plan = await ready()
  const withCatalog = await replaceTeamPlan('review', identity(plan), { agentCatalog: { specialist: { systemPrompt: 'specialist system', tools: ['Read'] } } })
  const service = new TeamPlanService({ validate: async item => item, launch: async () => ({ memberIds: {} }), stop: async () => {} })
  const edited = await service.update('review', identity(withCatalog), { members: [{ id: 'worker', agentType: 'specialist', runtime: { providerId: 'cheap', modelId: 'economy' } }] })
  expect(edited.members[0]?.agentSnapshot?.systemPrompt).toBe('specialist system')
  expect(edited.members[0]?.prompt).toBe('fixture')
  expect(edited.members[0]?.runtimeSource).toBe('human')
  const { teamPlanPatchRequestSchema } = await import('./teamPlanService.js')
  expect(teamPlanPatchRequestSchema.safeParse({ ...identity(plan), requestId: undefined, members: [{ id: 'worker', prompt: 'injected' }] }).success).toBe(false)
  expect(teamPlanPatchRequestSchema.safeParse({ ...identity(plan), leaderRuntime: { providerId: 'other', modelId: 'other' } }).success).toBe(false)
})
test('return and cancel send trusted leader control exactly once per revision', async () => {
  const controls: string[] = []
  const service = new TeamPlanService({ validate: async item => item, launch: async () => ({ memberIds: {} }), stop: async () => {}, notifyLeader: async (_plan, kind) => { controls.push(kind) } })
  const plan = await ready()
  const returned = await service.action('review', 'return', { ...identity(plan), feedback: 'Use economy model' })
  expect(returned.feedback).toBe('Use economy model')
  await expect(service.action('review', 'return', identity(plan))).rejects.toThrow('changed')
  await service.action('review', 'cancel', identity(returned))
  expect(controls).toEqual(['returned', 'cancelled'])
})

test('a failed launch can be cancelled, which removes a team no member joined', async () => {
  const notices: string[] = []
  const ended: Array<{ planId: string; options?: { unlessStarted?: boolean } }> = []
  const service = new TeamPlanService({
    validate: async item => item, launch: async () => { throw new Error('CLI session exited before the control request completed') }, stop: async () => {},
    end: async (plan, options) => { ended.push({ planId: plan.planId, options }); return true },
    notifyLeader: async (_plan, kind) => { notices.push(kind) },
  })
  await service.approve('review', identity(await ready()))
  const failed = await settle('launch_failed')
  expect((await service.action('review', 'cancel', identity(failed))).state).toBe('cancelled')
  expect(ended).toEqual([{ planId: failed.planId, options: { unlessStarted: true } }])
  expect(notices).toEqual(['removed'])
})

test('only an interrupted team can be ended, and ending removes it', async () => {
  const notices: string[] = []
  const ended: Array<{ options?: { unlessStarted?: boolean } }> = []
  const service = new TeamPlanService({
    validate: async item => item, launch: async () => { throw Object.assign(new Error('release interrupted'), { executionStarted: true }) }, stop: async () => {},
    end: async (_plan, options) => { ended.push({ options }); return true },
    notifyLeader: async (_plan, kind) => { notices.push(kind) },
  })
  const plan = await ready()
  await expect(service.action('review', 'end', identity(plan))).rejects.toThrow('Only an interrupted team can be ended')
  await service.approve('review', identity(plan))
  const interrupted = await settle('interrupted')
  expect((await service.action('review', 'end', identity(interrupted))).state).toBe('cancelled')
  // Its members did start, so it is ended whole rather than only if unstarted.
  expect(ended).toEqual([{ options: undefined }])
  expect(notices).toEqual(['ended'])
})

test('failed End leaves the interrupted action retryable at the same revision', async () => {
  const { getTeamDir } = await import('../../utils/swarm/teamHelpers.js')
  const notices: string[] = []
  let attempts = 0
  const service = new TeamPlanService({
    validate: async plan => plan,
    launch: async () => { throw Object.assign(new Error('release interrupted'), { executionStarted: true }) },
    stop: async () => {},
    end: async () => {
      if (++attempts === 1) throw new Error('task cleanup failed')
      await rm(getTeamDir('review'), { recursive: true })
      return true
    },
    notifyLeader: async (_plan, kind) => { notices.push(kind) },
  })
  const pending = await ready()
  await service.approve('review', identity(pending))
  const interrupted = await settle('interrupted')
  const action = identity(interrupted)
  await expect(service.action('review', 'end', action)).rejects.toThrow('task cleanup failed')
  expect(await readTeamPlan('review')).toEqual(interrupted)
  expect(notices).toEqual([])
  await expect(service.action('review', 'end', { ...action, expectedRevision: action.expectedRevision - 1 })).rejects.toThrow('Plan changed')

  const concurrent = await Promise.allSettled([
    service.action('review', 'end', action),
    service.action('review', 'end', action),
  ])
  expect(concurrent.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(attempts).toBe(2)
  expect(await readTeamPlan('review')).toBeNull()
  expect(notices).toEqual(['ended'])
})

test('partial execution failure and lost running process cannot replay approved work', async () => {
  const plan = await ready()
  const service = new TeamPlanService({ validate: async item => item, launch: async () => { throw Object.assign(new Error('release interrupted'), { executionStarted: true }) }, stop: async () => {} })
  await service.approve('review', identity(plan))
  const interrupted = await settle('interrupted')
  await expect(service.action('review', 'retry', identity(interrupted))).rejects.toThrow('Only failed launches')
  const { mutateTeamPlan } = await import('../../utils/swarm/teamPlanStore.js')
  await mutateTeamPlan('review', identity(interrupted), current => ({ ...current, state: 'running' }))
  const restarted = new TeamPlanService({ validate: async item => item, launch: async () => ({ memberIds: {} }), stop: async () => {}, isRunning: () => false })
  expect((await restarted.getForSession('session'))?.state).toBe('interrupted')
})

test('preset switches recalculate suggestion under same provider and preserve human selections', async () => {
  const plan = await ready()
  const withCatalog = await replaceTeamPlan('review', identity(plan), { agentCatalog: { specialist: { systemPrompt: 'specialist', model: 'fast-model', effortLevel: 'low' }, architect: { systemPrompt: 'architect', model: 'large-model', effortLevel: 'high' } } })
  const service = new TeamPlanService({ validate: async item => item, launch: async () => ({ memberIds: {} }), stop: async () => {} })
  const changed = await service.update('review', identity(withCatalog), { members: [{ id: 'worker', agentType: 'specialist' }] })
  expect(changed.members[0]?.runtime).toEqual({ providerId: 'fake', modelId: 'fast-model', effortLevel: 'low' })
  const human = await service.update('review', identity(changed), { members: [{ id: 'worker', runtime: { providerId: 'other', modelId: 'chosen' } }] })
  const switched = await service.update('review', identity(human), { members: [{ id: 'worker', agentType: 'architect' }] })
  expect(switched.members[0]?.runtime).toEqual({ providerId: 'other', modelId: 'chosen' })
  expect(switched.members[0]?.suggestedRuntime).toEqual({ providerId: 'other', modelId: 'large-model', effortLevel: 'high' })
})

test.each([
  ['fake', 'leader-model'],
  ['other', 'member-model'],
])('an inherit preset keeps the correct model under provider %s', async (providerId, expectedModel) => {
  const plan = await ready()
  const withCatalog = await replaceTeamPlan('review', identity(plan), {
    leaderRuntime: { providerId: 'fake', modelId: 'leader-model' },
    agentCatalog: { inherited: { systemPrompt: 'inherited instructions', model: 'inherit' } },
    members: [{ ...plan.members[0]!, runtime: { providerId, modelId: 'member-model' } }],
  })
  const service = new TeamPlanService({ validate: async item => item, launch: async () => ({ memberIds: {} }), stop: async () => {} })
  const changed = await service.update('review', identity(withCatalog), { members: [{ id: 'worker', agentType: 'inherited' }] })
  expect(changed.members[0]?.runtime).toEqual({ providerId, modelId: expectedModel })
  expect(changed.members[0]?.suggestedRuntime).toEqual({ providerId, modelId: expectedModel })
})


test('launch transitions preserve future persisted launch metadata', async () => {
  const { mutateTeamPlan } = await import('../../utils/swarm/teamPlanStore.js')
  const plan = await ready()
  const enriched = await mutateTeamPlan('review', identity(plan), current => ({ ...current, launch: { status: 'pending', futureLaunch: { retained: true } } }))
  const service = new TeamPlanService({ validate: async item => item, launch: async () => ({ memberIds: { worker: 'fixture-child' } }), stop: async () => {} })
  await service.approve('review', identity(enriched))
  const running = await settle('running')
  expect(running.launch?.futureLaunch).toEqual({ retained: true })
  const cold = new TeamPlanService({ validate: async item => item, launch: async () => ({ memberIds: {} }), stop: async () => {}, isRunning: () => false })
  const interrupted = await cold.getForSession('session')
  expect(interrupted?.launch?.futureLaunch).toEqual({ retained: true })
  expect(interrupted?.state).toBe('interrupted')
})

test.each([false, true])('keeps a restored running team even when archive recovery fails: %s', async archiveFailed => {
  const plan = await ready()
  const service = new TeamPlanService({ validate: async item => item, launch: async () => ({ memberIds: { worker: 'fixture-child' } }), stop: async () => {} })
  await service.approve('review', identity(plan))
  await settle('running')
  let owned = false
  const rehydrated: string[] = []
  const restarted = new TeamPlanService({
    validate: async item => item, launch: async () => ({ memberIds: {} }), stop: async () => {},
    isRunning: () => owned,
    rehydrate: async item => {
      rehydrated.push(item.planId)
      owned = true
      if (archiveFailed) throw new Error('Archived launch unavailable')
      return true
    },
  })
  expect((await restarted.getForSession('session'))?.state).toBe('running')
  expect(rehydrated).toHaveLength(1)
  expect((await readTeamPlan('review'))?.state).toBe('running')

  owned = false
  const unrecoverable = new TeamPlanService({
    validate: async item => item, launch: async () => ({ memberIds: {} }), stop: async () => {},
    isRunning: () => false, rehydrate: async () => false,
  })
  expect((await unrecoverable.getForSession('session'))?.state).toBe('interrupted')
})

test('a GET whose launching snapshot completes during lookup returns the advanced plan without orphaning it', async () => {
  const pending = await ready()
  let release!: () => void
  const launchBarrier = new Promise<void>(resolve => { release = resolve })
  let launches = 0, stops = 0
  const service = new TeamPlanService({ validate: async item => item, launch: async () => {
    launches++
    await launchBarrier
    return { memberIds: { worker: 'fixture-child' } }
  }, stop: async () => { stops++ }, isRunning: () => true, reclaimUnstarted: async () => false })
  await service.approve('review', identity(pending))
  const find = teamPlanStore.findTeamPlanForSession
  let heldSnapshot: TeamPlanRecord | null = null
  let delayed = false
  const lookup = spyOn(teamPlanStore, 'findTeamPlanForSession').mockImplementation(async id => {
    const observed = await find(id)
    if (!delayed && observed?.state === 'launching') {
      delayed = true
      heldSnapshot = observed
      release()
      await settle('running')
      for (let i = 0; service.hasActiveOperations() && i < 100; i++) await Bun.sleep(1)
      expect(service.hasActiveOperations()).toBe(false)
    }
    return observed
  })
  try {
    const result = await service.getForSession('session')
    expect(heldSnapshot?.state).toBe('launching')
    expect(result?.state).toBe('running')
    expect(result?.planId).toBe(heldSnapshot?.planId)
    expect(result!.revision).toBeGreaterThan(heldSnapshot!.revision)
    expect((await readTeamPlan('review'))?.state).toBe('running')
    expect(launches).toBe(1)
    expect(stops).toBe(0)
  } finally { lookup.mockRestore(); release() }
})

test('GET observation recovery does not relax stale human approval or update revisions', async () => {
  const stale = await ready()
  await teamPlanStore.mutateTeamPlan('review', identity(stale), current => ({ ...current, feedback: 'newer human review' }))
  let launches = 0
  const service = new TeamPlanService({ validate: async item => item, launch: async () => { launches++; return { memberIds: {} } }, stop: async () => {} })
  await expect(service.approve('review', identity(stale))).rejects.toThrow('Plan changed; refresh before continuing')
  await expect(service.update('review', identity(stale), { members: [] })).rejects.toThrow('Plan changed; refresh before continuing')
  expect(launches).toBe(0)
})

test.each([false, true])('GET preserves a conflict without its exact advancing revision proof (other error: %s)', async otherError => {
  const plan = await ready()
  await approveTeamPlan('review', identity(plan), 'request', plan)
  const service = new TeamPlanService({ validate: async item => item, launch: async () => { throw new Error('must not replay') }, stop: async () => {} })
  const mutate = teamPlanStore.mutateTeamPlan
  const conflict = new teamPlanStore.TeamPlanError(otherError ? 'Other persisted plan conflict' : 'Plan changed; refresh before continuing')
  const recovery = spyOn(teamPlanStore, 'mutateTeamPlan').mockImplementation(async (name, currentIdentity) => {
    if (otherError) await mutate(name, currentIdentity, current => ({ ...current, state: 'running', launch: { ...current.launch, status: 'running' } }))
    throw conflict
  })
  try {
    await expect(service.getForSession('session')).rejects.toBe(conflict)
    expect(recovery).toHaveBeenCalledTimes(1)
    expect((await readTeamPlan('review'))?.state).toBe(otherError ? 'running' : 'launching')
  } finally { recovery.mockRestore() }
})

test('cancelling an unapproved child draft restores the archived running parent plan without stopping or ending the running team (#2158)', async () => {
  const notices: string[] = []
  const stopped: string[] = []
  const ended: string[] = []
  const service = new TeamPlanService({
    validate: async item => item,
    launch: async () => ({ memberIds: { worker: 'child-1' } }),
    stop: async planId => { stopped.push(planId) },
    end: async plan => { ended.push(plan.planId); return true },
    notifyLeader: async (_plan, kind) => { notices.push(kind) },
  })

  const parentSubmitted = await ready()
  await service.approve('review', identity(parentSubmitted))
  const runningParent = await settle('running')

  // Staging a new member on a running team archives the running parent plan and creates a child draft.
  const childDraft = await stageMember('review', {
    id: 'extra-worker',
    name: 'ExtraWorker',
    agentType: 'general-purpose',
    prompt: 'Accidental draft member',
    runtime: { providerId: 'fake', modelId: 'fixture' },
  })
  expect(childDraft.state).toBe('draft')
  expect(childDraft.parentPlanId).toBe(runningParent.planId)

  const afterCancel = await service.action('review', 'cancel', identity(childDraft))
  expect(afterCancel.planId).toBe(runningParent.planId)
  expect(afterCancel.state).toBe('running')
  expect(afterCancel.members.map(m => m.id)).toEqual(['worker'])
  expect(afterCancel.approvedSnapshot?.members.map(m => m.id)).toEqual(['worker'])
  expect(await readTeamPlan('review')).toMatchObject({
    planId: runningParent.planId,
    state: 'running',
  })
  // Only the discarded child draft's planId is passed to stop(); the running parent team is neither stopped nor ended.
  expect(stopped).toEqual([childDraft.planId])
  expect(ended).toEqual([])
  expect(notices).toEqual(['cancelled'])
})
