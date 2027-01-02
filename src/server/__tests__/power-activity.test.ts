import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test'
import { createHash } from 'node:crypto'
import * as fsPromises from 'node:fs/promises'
import { mkdtemp, mkdir, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { handleSessionsApi } from '../api/sessions.js'
import { conversationService } from '../services/conversationService.js'
import { computerUseApprovalService } from '../services/computerUseApprovalService.js'
import * as teamPlans from '../../utils/swarm/teamPlanStore.js'
import { activeBackgroundTaskIds } from '../ws/agentTaskState.js'
import { cronScheduler } from '../services/cronScheduler.js'
import { CronService } from '../services/cronService.js'
import { hasPowerActivityLeases, releasePowerActivityLease } from '../services/powerActivityLease.js'
import {
  __markActiveTurnForTests, __registerPendingUserTurnForTests,
  __resetWebSocketHandlerStateForTests, __settleActiveTurnForTests,
  getSessionChatActivityState, hasSessionPowerActivity, handleWebSocket, stopSessionTurn, type WebSocketData,
} from '../ws/handler.js'
import type { ServerWebSocket } from 'bun'

type Snapshot = { epoch: string; revision: number; busy: boolean; completionSequence: number; scheduledCompletionSequence: number }
async function snapshot(): Promise<Snapshot> {
  const url = new URL('http://127.0.0.1/api/sessions/power-activity')
  const response = await handleSessionsApi(new Request(url), url, ['api', 'sessions', 'power-activity'])
  expect(response.status).toBe(200)
  return response.json() as Promise<Snapshot>
}

afterEach(() => {
  __resetWebSocketHandlerStateForTests()
  mock.restore()
})

describe('authoritative power activity snapshot', () => {
  it('transfers a local IM lease only after synchronous session admission owns the work', async () => {
    const previous = process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'power-handoff-fixture'
    const leaseId = 'power-handoff:message'
    const url = new URL('http://127.0.0.1/api/sessions/power-activity-lease')
    try {
      const response = await handleSessionsApi(new Request(url, {
        method: 'POST', headers: { Authorization: 'Bearer power-handoff-fixture' },
        body: JSON.stringify({ leaseId, active: true }),
      }), url, ['api', 'sessions', 'power-activity-lease'])
      expect(response.status).toBe(200)
      expect(hasPowerActivityLeases()).toBe(true)
      const ws = {
        data: { sessionId: 'handoff', channel: 'client', clientKind: 'full', powerActivityLeaseAuthorized: true,
          connectedAt: Date.now(), sdkToken: null, serverPort: 0, serverHost: '127.0.0.1' },
        send: mock(() => {}), close: mock(() => {}),
      } as unknown as ServerWebSocket<WebSocketData>
      handleWebSocket.message(ws, JSON.stringify({ type: 'user_message', content: 'fixture', powerActivityLeaseId: leaseId }))
      expect(hasPowerActivityLeases()).toBe(false)
      expect(hasSessionPowerActivity()).toBe(true)
      // Revoke the fixture before asynchronous startup can launch a CLI.
      __settleActiveTurnForTests('handoff', { type: 'result', is_error: true })
      for (let i = 0; i < 10; i++) await Promise.resolve()
      expect((await snapshot()).busy).toBe(false)
    } finally {
      releasePowerActivityLease(leaseId)
      if (previous === undefined) delete process.env.CC_HAHA_LOCAL_ACCESS_TOKEN
      else process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = previous
    }
  })

  it('remembers a successful turn entirely between polls without replaying history', async () => {
    const initial = await snapshot()
    expect(initial.busy).toBe(false)
    __markActiveTurnForTests('fast-remote-turn')
    __settleActiveTurnForTests('fast-remote-turn', { type: 'result', subtype: 'success', is_error: false })
    const completed = await snapshot()
    expect(completed.epoch).toBe(initial.epoch)
    expect(completed.revision).toBeGreaterThan(initial.revision)
    expect(completed.completionSequence).toBe(initial.completionSequence + 1)
    expect(completed.scheduledCompletionSequence).toBe(initial.scheduledCompletionSequence)
    expect(completed.busy).toBe(false)
    __settleActiveTurnForTests('fast-remote-turn', { type: 'result', subtype: 'success', is_error: false })
    expect(await snapshot()).toEqual(completed)
  })

  it('includes unseen main, H5 and IM turns through admission and the last concurrent completion', async () => {
    __registerPendingUserTurnForTests('main-before-cli-start')
    __markActiveTurnForTests('h5-background')
    __markActiveTurnForTests('im-background')
    expect((await snapshot()).busy).toBe(true)
    for (const id of ['main-before-cli-start', 'h5-background']) {
      __settleActiveTurnForTests(id, { type: 'result', is_error: false })
      expect((await snapshot()).busy).toBe(true)
    }
    __settleActiveTurnForTests('im-background', { type: 'result', is_error: false })
    expect((await snapshot()).busy).toBe(false)
  })

  it('does not mistake explicit Stop or failed execution for successful completion', async () => {
    const initial = await snapshot()
    __markActiveTurnForTests('stopped')
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    stopSessionTurn('stopped', 'user')
    __settleActiveTurnForTests('stopped', { type: 'result', is_error: false })
    __markActiveTurnForTests('failed')
    __settleActiveTurnForTests('failed', { type: 'result', is_error: true })
    await conversationService.waitForTeamWorkersStopped('stopped')
    const final = await snapshot()
    expect(final.busy).toBe(false)
    expect(final.revision).toBeGreaterThan(initial.revision)
    expect(final.completionSequence).toBe(initial.completionSequence)
  })

  it('keeps pending Stop confirmation busy until the team lookup finishes without recording a completion', async () => {
    const sessionId = 'stopped-with-pending-team-lookup'
    const initial = await snapshot()
    expect(initial.busy).toBe(false)
    expect(conversationService.hasSession(sessionId)).toBe(false)
    const findTeamPlanForSession = teamPlans.findTeamPlanForSession
    let releaseLookup!: () => void
    const lookupGate = new Promise<void>(resolve => { releaseLookup = resolve })
    let enterLookup!: () => void
    const lookupEntered = new Promise<void>(resolve => { enterLookup = resolve })
    let heldLookup = false
    spyOn(teamPlans, 'findTeamPlanForSession').mockImplementation(async id => {
      if (id === sessionId && !heldLookup) {
        heldLookup = true
        enterLookup()
        await lookupGate
      }
      return findTeamPlanForSession(id)
    })

    __markActiveTurnForTests(sessionId)
    stopSessionTurn(sessionId, 'user')
    const stopped = conversationService.waitForTeamWorkersStopped(sessionId)
    try {
      expect(conversationService.hasPendingTeamStops()).toBe(true)
      expect(await Promise.race([
        lookupEntered.then(() => 'lookup'),
        stopped.then(() => 'stopped'),
      ])).toBe('lookup')
      __settleActiveTurnForTests(sessionId, { type: 'result', is_error: false })
      __markActiveTurnForTests('failed-during-stop-confirmation')
      __settleActiveTurnForTests('failed-during-stop-confirmation', { type: 'result', is_error: true })
      expect(getSessionChatActivityState(sessionId)).toBe('idle')
      const pending = await snapshot()
      expect(pending.busy).toBe(true)
      expect(pending.revision).toBeGreaterThan(initial.revision)
      expect(pending.completionSequence).toBe(initial.completionSequence)
      expect(pending.scheduledCompletionSequence).toBe(initial.scheduledCompletionSequence)
      expect(conversationService.hasPendingTeamStops()).toBe(true)

      releaseLookup()
      await stopped
      expect(conversationService.hasPendingTeamStops()).toBe(false)
      const final = await snapshot()
      expect(final.busy).toBe(false)
      expect(final.revision).toBeGreaterThan(initial.revision)
      expect(final.completionSequence).toBe(initial.completionSequence)
      expect(final.scheduledCompletionSequence).toBe(initial.scheduledCompletionSequence)
    } finally {
      releaseLookup()
      await stopped
    }
  })

  it.each(['Bash', 'AskUserQuestion'])('counts pending %s even when Stop makes the visual session idle', async toolName => {
    __markActiveTurnForTests('waiting')
    spyOn(conversationService, 'hasSession').mockReturnValue(false)
    spyOn(conversationService, 'getActiveSessions').mockReturnValue(['waiting'])
    spyOn(conversationService, 'getPendingPermissionRequests').mockReturnValue([{ requestId: 'decision', toolName, input: {} }])
    stopSessionTurn('waiting', 'user')
    try {
      __settleActiveTurnForTests('waiting', { type: 'result', is_error: true })
      expect(getSessionChatActivityState('waiting')).toBe('idle')
      expect((await snapshot()).busy).toBe(true)
    } finally {
      await conversationService.waitForTeamWorkersStopped('waiting')
    }
  })

  it('retains standalone background Bash and subagent work without a live root process', async () => {
    for (const id of ['background-shell', 'background-subagent']) activeBackgroundTaskIds.set(id, new Set(['task']))
    expect((await snapshot()).busy).toBe(true)
    activeBackgroundTaskIds.delete('background-shell')
    expect((await snapshot()).busy).toBe(true)
    activeBackgroundTaskIds.delete('background-subagent')
    expect((await snapshot()).busy).toBe(false)
  })

  it('blocks on team plan review and Computer Use decisions', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'power-review-block-'))
    const saved = process.env.CLAUDE_CONFIG_DIR
    const teamDir = join(directory, 'teams', 'review-team')
    try {
      process.env.CLAUDE_CONFIG_DIR = directory
      await mkdir(teamDir, { recursive: true })
      const now = Date.now()
      const incarnationId = createHash('sha256').update(JSON.stringify(['review-team', 'review', now])).digest('hex')
      await writeFile(join(teamDir, 'config.json'), JSON.stringify({
        name: 'review-team',
        createdAt: now,
        leadAgentId: 'lead',
        leadSessionId: 'review',
        members: [],
      }))
      const planBase = {
        schemaVersion: 1,
        planId: '00000000-0000-4000-8000-000000000099',
        sessionId: 'review',
        teamName: 'review-team',
        incarnationId,
        revision: 1,
        state: 'review_pending',
        workDir: directory,
        leaderRuntime: { providerId: 'fake', modelId: 'fixture' },
        members: [],
        tasks: [],
        createdAt: now,
        updatedAt: now,
      }
      await writeFile(join(teamDir, 'plan.json'), JSON.stringify(planBase))
      expect((await snapshot()).busy).toBe(true)

      // Stale incarnation is ignored (matches listTeamPlansAwaitingReview semantics).
      await writeFile(join(teamDir, 'plan.json'), JSON.stringify({ ...planBase, incarnationId: 'stale-incarnation' }))
      expect((await snapshot()).busy).toBe(false)

      // Missing config.json for review_pending fails closed.
      await rm(join(teamDir, 'config.json'))
      await writeFile(join(teamDir, 'plan.json'), JSON.stringify(planBase))
      const url = new URL('http://127.0.0.1/api/sessions/power-activity')
      const missingAuthority = await handleSessionsApi(new Request(url), url, ['api', 'sessions', 'power-activity'])
      expect(missingAuthority.status).toBe(500)

      await writeFile(join(teamDir, 'plan.json'), JSON.stringify({ ...planBase, state: 'draft' }))
      spyOn(conversationService, 'getActiveSessions').mockReturnValue(['computer'])
      spyOn(computerUseApprovalService, 'getPendingRequests').mockReturnValue([{ requestId: 'cu' }] as never)
      expect((await snapshot()).busy).toBe(true)
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = saved
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('rejects an unreadable authority instead of returning an idle success', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'power-unreadable-'))
    const saved = process.env.CLAUDE_CONFIG_DIR
    try {
      process.env.CLAUDE_CONFIG_DIR = directory
      await mkdir(join(directory, 'teams', 'fixture'), { recursive: true })
      spyOn(teamPlans, 'readTeamPlan').mockRejectedValue(new Error('fixture unreadable team state'))
      const url = new URL('http://127.0.0.1/api/sessions/power-activity')
      const response = await handleSessionsApi(new Request(url), url, ['api', 'sessions', 'power-activity'])
      expect(response.status).toBe(500)
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = saved
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('includes a real standalone scheduled CLI from admission until exit and records its scheduled completion', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'power-cron-'))
    const saved = { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, CLAUDE_CLI_PATH: process.env.CLAUDE_CLI_PATH, CC_HAHA_LOCAL_INDEX: process.env.CC_HAHA_LOCAL_INDEX }
    const releasePath = join(directory, 'release')
    const readyPath = join(directory, 'ready')
    const cliPath = join(directory, 'fixture-cli.ts')
    let execution: ReturnType<typeof cronScheduler.executeTask> | undefined
    try {
      process.env.CLAUDE_CONFIG_DIR = directory
      process.env.CLAUDE_CLI_PATH = cliPath
      process.env.CC_HAHA_LOCAL_INDEX = 'off'
      await writeFile(cliPath, `import { existsSync, writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(readyPath)}, 'ready')\nwhile (!existsSync(${JSON.stringify(releasePath)})) await Bun.sleep(5)\nconsole.log(JSON.stringify({type:'result', subtype:'success', is_error:false, result:'fixture complete'}))\n`)
      spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Public network forbidden in fixture'))
      const task = await new CronService().createTask({ cron: '* * * * *', prompt: 'fixture', folderPath: directory, recurring: true })
      const initial = await snapshot()
      execution = cronScheduler.executeTask(task)
      expect((await snapshot()).busy).toBe(true)
      for (let attempt = 0; attempt < 1000 && !await stat(readyPath).then(() => true, () => false); attempt++) await Bun.sleep(5)
      expect(await stat(readyPath).then(() => true, () => false)).toBe(true)
      expect(conversationService.getActiveSessions()).toEqual([])
      expect((await snapshot()).busy).toBe(true)
      await writeFile(releasePath, 'release')
      expect((await execution).status).toBe('completed')
      const completed = await snapshot()
      expect(completed.busy).toBe(false)
      expect(completed.scheduledCompletionSequence).toBe(initial.scheduledCompletionSequence + 1)
      expect(completed.completionSequence).toBe(initial.completionSequence + 1)
    } finally {
      await writeFile(releasePath, 'release')
      await execution?.catch(() => {})
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await rm(directory, { recursive: true, force: true })
    }
  }, 15_000)

  it('fails closed on a malformed persisted team plan without altering it', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'power-review-'))
    const saved = process.env.CLAUDE_CONFIG_DIR
    try {
      process.env.CLAUDE_CONFIG_DIR = directory
      await mkdir(join(directory, 'teams', 'fixture'), { recursive: true })
      await writeFile(join(directory, 'teams', 'fixture', 'plan.json'), '{broken')
      const url = new URL('http://127.0.0.1/api/sessions/power-activity')
      const response = await handleSessionsApi(new Request(url), url, ['api', 'sessions', 'power-activity'])
      expect(response.status).toBe(500)
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = saved
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('scans teams/ and each plan.json in a single pass and coalesces concurrent snapshots (#2198)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'power-dedup-'))
    const saved = process.env.CLAUDE_CONFIG_DIR
    const teamsDir = join(directory, 'teams')
    try {
      process.env.CLAUDE_CONFIG_DIR = directory
      for (let i = 0; i < 5; i++) {
        const teamDir = join(teamsDir, `draft-${i}`)
        await mkdir(teamDir, { recursive: true })
        const now = Date.now()
        await writeFile(join(teamDir, 'plan.json'), JSON.stringify({
          schemaVersion: 1,
          planId: `00000000-0000-4000-8000-00000000000${i}`,
          sessionId: `session-${i}`,
          teamName: `draft-${i}`,
          incarnationId: `inc-${i}`,
          revision: 1,
          state: 'draft',
          workDir: directory,
          leaderRuntime: { providerId: 'fake', modelId: 'fixture' },
          members: [],
          tasks: [],
          createdAt: now,
          updatedAt: now,
        }))
      }

      const realReaddir = fsPromises.readdir.bind(fsPromises)
      const realReadFile = fsPromises.readFile.bind(fsPromises)
      let readdirCount = 0
      let planJsonReads = 0
      let releaseReaddir!: () => void
      const readdirGate = new Promise<void>(resolve => { releaseReaddir = resolve })
      let holdFirstReaddir = false

      spyOn(fsPromises, 'readdir').mockImplementation((async (target: unknown, ...rest: unknown[]) => {
        if (String(target) === teamsDir) {
          readdirCount += 1
          if (holdFirstReaddir && readdirCount === 1) {
            await readdirGate
          }
        }
        return (realReaddir as (...args: unknown[]) => ReturnType<typeof fsPromises.readdir>)(target, ...rest)
      }) as typeof fsPromises.readdir)

      spyOn(fsPromises, 'readFile').mockImplementation((async (target: unknown, ...rest: unknown[]) => {
        if (String(target).startsWith(teamsDir) && String(target).endsWith('plan.json')) {
          planJsonReads += 1
        }
        return (realReadFile as (...args: unknown[]) => ReturnType<typeof fsPromises.readFile>)(target, ...rest)
      }) as typeof fsPromises.readFile)

      const single = await snapshot()
      expect(single.busy).toBe(false)
      expect(readdirCount).toBe(1)
      expect(planJsonReads).toBe(5)

      readdirCount = 0
      planJsonReads = 0
      holdFirstReaddir = true
      const p1 = snapshot()
      const p2 = snapshot()
      releaseReaddir()
      const [first, second] = await Promise.all([p1, p2])
      expect(first.busy).toBe(false)
      expect(second.busy).toBe(false)
      expect(readdirCount).toBe(1)
      expect(planJsonReads).toBe(5)
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = saved
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('preserves live-authority revision transitions across coalesced concurrent snapshots (#2198)', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'power-rev-race-'))
    const saved = process.env.CLAUDE_CONFIG_DIR
    const teamsDir = join(directory, 'teams')
    try {
      process.env.CLAUDE_CONFIG_DIR = directory
      await mkdir(join(teamsDir, 'draft-0'), { recursive: true })
      const realReaddir = fsPromises.readdir.bind(fsPromises)
      let entered!: () => void
      const readdirEntered = new Promise<void>(resolve => { entered = resolve })
      let release!: () => void
      const readdirGate = new Promise<void>(resolve => { release = resolve })
      let held = true
      let readdirCalls = 0

      spyOn(fsPromises, 'readdir').mockImplementation((async (target: unknown, ...rest: unknown[]) => {
        if (String(target) === teamsDir) {
          readdirCalls += 1
          if (!held) {
            held = true
            entered()
            await readdirGate
          }
        }
        return (realReaddir as (...args: unknown[]) => ReturnType<typeof fsPromises.readdir>)(target, ...rest)
      }) as typeof fsPromises.readdir)

      const initial = await snapshot()
      expect(initial.busy).toBe(false)
      readdirCalls = 0
      held = false

      const p1 = snapshot()
      await readdirEntered
      const p2 = snapshot()
      // A full turn starts and finishes during the in-flight disk scan.
      __markActiveTurnForTests('mid-scan-turn')
      __settleActiveTurnForTests('mid-scan-turn', { type: 'result', is_error: false })
      release()

      const [first, second] = await Promise.all([p1, p2])
      expect(readdirCalls).toBe(1)
      expect(first.revision).toBeGreaterThan(initial.revision)
      expect(second.revision).toBeGreaterThan(initial.revision)
      expect(first.busy).toBe(true)
      expect(second.busy).toBe(true)

      // In-flight promise must be cleared in finally so the next poll observes idle.
      const after = await snapshot()
      expect(after.busy).toBe(false)
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = saved
      await rm(directory, { recursive: true, force: true })
    }
  })
})
