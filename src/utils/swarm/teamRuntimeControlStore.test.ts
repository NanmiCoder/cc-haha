import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeTeamFileAsync, getTeamDir } from './teamHelpers.js'
import { deleteTeamRuntimeControlIfUnstarted, ensureTeamRuntimeControl, readTeamRuntimeControl, mutateTeamRuntimeControl } from './teamRuntimeControlStore.js'

let home: string
let original: NodeJS.ProcessEnv
const teamName = 'control-fixture'
const identity = { leadSessionId: 'lead', incarnationId: createHash('sha256').update(JSON.stringify([teamName, 'lead', 123])).digest('hex') }
beforeEach(async () => {
  original = { ...process.env }
  home = await mkdtemp(join(tmpdir(), 'team-control-'))
  process.env.HOME = home
  process.env.CLAUDE_CONFIG_DIR = home
  await writeTeamFileAsync(teamName, { name: teamName, createdAt: 123, leadSessionId: 'lead', leadAgentId: 'team-lead@control-fixture', members: [] })
})
afterEach(async () => {
  for (const key of Object.keys(process.env)) if (!(key in original)) delete process.env[key]
  Object.assign(process.env, original)
  await rm(home, { recursive: true, force: true })
})

test('legacy plan migration backs up original files and adopts an owner conservatively paused', async () => {
  const plan = { schemaVersion: 1, state: 'running', future: { preserve: true } }
  await writeFile(join(getTeamDir(teamName), 'plan.json'), JSON.stringify(plan))
  const control = await ensureTeamRuntimeControl(teamName, identity, 'owner-a')
  expect(control).toMatchObject({ schemaVersion: 1, status: 'paused', revision: 1, epoch: 1, ...identity })
  const names = await readdir(getTeamDir(teamName))
  expect(names).toContain('plan.json.bak-before-runtime-control-v1')
  expect(names).toContain('config.json.bak-before-runtime-control-v1')
  expect(JSON.parse(await readFile(join(getTeamDir(teamName), 'plan.json.bak-before-runtime-control-v1'), 'utf8'))).toEqual(plan)
  expect(await ensureTeamRuntimeControl(teamName, identity, 'owner-a')).toEqual(control)
  expect(JSON.parse(await readFile(join(getTeamDir(teamName), 'plan.json'), 'utf8'))).toEqual(plan)
})

test('only a fresh approved launch initializes running; a new owner pauses the same incarnation', async () => {
  const started = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  expect(started.status).toBe('running')
  const stopped = await ensureTeamRuntimeControl(teamName, identity, 'owner-b')
  expect(stopped.status).toBe('paused')
  expect(stopped.epoch).toBeGreaterThan(started.epoch)
  expect(stopped.revision).toBeGreaterThan(started.revision)
  expect(await ensureTeamRuntimeControl(teamName, identity, 'owner-b')).toEqual(stopped)
})

test('a Windows reader can briefly block saving a pause without losing the previous control', async () => {
  const running = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  const original = fs.rename
  const rename = spyOn(fs, 'rename').mockImplementationOnce(async () => {
    expect(await readTeamRuntimeControl(teamName, identity)).toEqual(running)
    throw Object.assign(new Error('sharing violation'), { code: 'EPERM' })
  }).mockImplementation(original)
  try {
    const pause = ensureTeamRuntimeControl(teamName, identity, 'owner-b')
    if (process.platform === 'win32') {
      expect(await pause).toMatchObject({ status: 'paused', revision: running.revision + 1 })
      expect(rename).toHaveBeenCalledTimes(2)
    } else {
      await expect(pause).rejects.toThrow('sharing violation')
      expect(await readTeamRuntimeControl(teamName, identity)).toEqual(running)
    }
  } finally {
    rename.mockRestore()
  }
})

test('control CAS and the actual team identity reject stale revisions and same-name ABA', async () => {
  const current = await ensureTeamRuntimeControl(teamName, identity, 'owner-a')
  const changed = await mutateTeamRuntimeControl(teamName, { ...identity, expectedRevision: current.revision }, value => ({ ...value, error: 'visible failure' }))
  await expect(mutateTeamRuntimeControl(teamName, { ...identity, expectedRevision: current.revision }, value => value)).rejects.toThrow('changed')
  await writeTeamFileAsync(teamName, { name: teamName, createdAt: 124, leadSessionId: 'replacement', leadAgentId: 'team-lead@control-fixture', members: [] })
  await expect(mutateTeamRuntimeControl(teamName, { ...identity, expectedRevision: changed.revision }, value => value)).rejects.toThrow('identity')
})

test('updates preserve unknown control and resume fields, while future schemas are left untouched', async () => {
  const initial = await ensureTeamRuntimeControl(teamName, identity, 'owner-a')
  const path = join(getTeamDir(teamName), 'runtime-control.json')
  const extended = { ...initial, future: { preserved: true }, resume: { requestId: 'human', epoch: initial.epoch, createdAt: 10, eligibleSessionIds: [], startedSessionIds: [], futureResume: true } }
  await writeFile(path, JSON.stringify(extended))
  const next = await mutateTeamRuntimeControl(teamName, { ...identity, expectedRevision: initial.revision }, value => ({ ...value, status: 'paused' }))
  expect(next.future).toEqual({ preserved: true })
  expect(next.resume?.futureResume).toBe(true)
  const future = JSON.stringify({ ...extended, schemaVersion: 77 })
  await writeFile(path, future)
  await expect(readTeamRuntimeControl(teamName, identity)).rejects.toThrow('Unsupported')
  await expect(ensureTeamRuntimeControl(teamName, identity, 'owner-next')).rejects.toThrow('Unsupported')
  expect(await readFile(path, 'utf8')).toBe(future)
})

test('approvedLaunch on an unstarted team resets a foreign-owner or paused sidecar to running instead of deadlocking', async () => {
  await writeTeamFileAsync(teamName, {
    name: teamName,
    createdAt: 123,
    leadSessionId: 'lead',
    leadAgentId: 'team-lead@control-fixture',
    members: [{ agentId: 'team-lead@control-fixture', name: 'team-lead', joinedAt: 123, tmuxPaneId: '', cwd: home, subscriptions: [] }],
  })
  const first = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  expect(first.status).toBe('running')

  // Simulate a server restart after an unstarted launch left runtime-control.json behind.
  const retried = await ensureTeamRuntimeControl(teamName, identity, 'owner-b', { approvedLaunch: true })
  expect(retried.status).toBe('running')
  expect(retried.ownerId).toBe('owner-b')
  expect(retried.pausedAt).toBeUndefined()
  expect(retried.epoch).toBeGreaterThan(first.epoch)
  expect(retried.revision).toBeGreaterThan(first.revision)

  // Also recover an already-paused sidecar (e.g. from an earlier stuck retry) while preserving unknown fields.
  const path = join(getTeamDir(teamName), 'runtime-control.json')
  await writeFile(path, JSON.stringify({
    ...retried,
    status: 'paused',
    pausedAt: 999,
    error: 'stale pause error',
    future: { keep: true },
  }))
  const recovered = await ensureTeamRuntimeControl(teamName, identity, 'owner-c', { approvedLaunch: true })
  expect(recovered.status).toBe('running')
  expect(recovered.ownerId).toBe('owner-c')
  expect(recovered.pausedAt).toBeUndefined()
  expect(recovered.error).toBeUndefined()
  expect(recovered.future).toEqual({ keep: true })

  expect(await deleteTeamRuntimeControlIfUnstarted(teamName, identity)).toBe(true)
  expect(await readTeamRuntimeControl(teamName, identity)).toBeNull()
  expect(await deleteTeamRuntimeControlIfUnstarted(teamName, identity)).toBe(false)
})

test('approvedLaunch still requires resuming when a team with started members is paused or changed owner', async () => {
  await writeTeamFileAsync(teamName, {
    name: teamName,
    createdAt: 123,
    leadSessionId: 'lead',
    leadAgentId: 'team-lead@control-fixture',
    members: [
      { agentId: 'team-lead@control-fixture', name: 'team-lead', joinedAt: 123, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: 'worker@control-fixture', name: 'worker', joinedAt: 124, tmuxPaneId: '', cwd: home, subscriptions: [], backendType: 'process' },
    ],
  })
  const started = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  expect(started.status).toBe('running')

  const foreignOwner = await ensureTeamRuntimeControl(teamName, identity, 'owner-b', { approvedLaunch: true })
  expect(foreignOwner.status).toBe('paused')
  expect(foreignOwner.ownerId).toBe('owner-b')

  const sameOwnerStillPaused = await ensureTeamRuntimeControl(teamName, identity, 'owner-b', { approvedLaunch: true })
  expect(sameOwnerStillPaused.status).toBe('paused')

  expect(await deleteTeamRuntimeControlIfUnstarted(teamName, identity)).toBe(false)
  expect(await readTeamRuntimeControl(teamName, identity)).toEqual(sameOwnerStillPaused)
})
test('new owners preserve user and system pause causes, default legacy pauses to user, and mark running takeover as restart', async () => {
  await writeTeamFileAsync(teamName, {
    name: teamName, createdAt: 123, leadSessionId: 'lead', leadAgentId: 'team-lead@control-fixture',
    members: [
      { agentId: 'team-lead@control-fixture', name: 'team-lead', joinedAt: 123, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: 'worker@control-fixture', name: 'worker', joinedAt: 124, tmuxPaneId: '', cwd: home, subscriptions: [], backendType: 'process' },
    ],
  })
  const path = join(getTeamDir(teamName), 'runtime-control.json')
  const running = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  const paused = async (fields: Record<string, unknown>) => {
    const value = { ...running, ownerId: 'owner-paused', status: 'paused', pausedAt: 500, ...fields }
    await writeFile(path, JSON.stringify(value))
    return value
  }
  // A legacy sidecar has no pauseCause. Its paused state is the user's Stop.
  const legacy = await paused({})
  const adoptedLegacy = await ensureTeamRuntimeControl(teamName, identity, 'owner-b')
  expect(adoptedLegacy).toMatchObject({ ownerId: 'owner-b', status: 'paused', pauseCause: 'user', epoch: legacy.epoch + 1 })
  expect(await ensureTeamRuntimeControl(teamName, identity, 'owner-b')).toEqual(adoptedLegacy)

  for (const pauseCause of ['user', 'system'] as const) {
    const recorded = await paused({ pauseCause })
    const adopted = await ensureTeamRuntimeControl(teamName, identity, `owner-${pauseCause}`)
    expect(adopted).toMatchObject({ ownerId: `owner-${pauseCause}`, status: 'paused', pauseCause, pausedAt: recorded.pausedAt })
    // A resuming record is still protected by its recorded cause until completion.
    await writeFile(path, JSON.stringify({ ...recorded, status: 'resuming', pauseCause, resume: { requestId: 'resume-1', epoch: recorded.epoch, createdAt: 1, eligibleSessionIds: [], startedSessionIds: [] } }))
    const interrupted = await ensureTeamRuntimeControl(teamName, identity, `owner-resuming-${pauseCause}`)
    expect(interrupted).toMatchObject({ ownerId: `owner-resuming-${pauseCause}`, status: 'paused', pauseCause })
  }

  await writeFile(path, JSON.stringify(running))
  const restarted = await ensureTeamRuntimeControl(teamName, identity, 'owner-restart')
  expect(restarted).toMatchObject({ ownerId: 'owner-restart', status: 'paused', pauseCause: 'restart' })
})

test('a failed partial resume keeps its system cause and durable request receipt', async () => {
  const started = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  const resuming = await mutateTeamRuntimeControl(teamName, { ...identity, expectedRevision: started.revision }, current => ({
    ...current, status: 'resuming', pauseCause: 'system', epoch: current.epoch + 1,
    resume: { requestId: 'system-request', epoch: current.epoch + 1, createdAt: 10, eligibleSessionIds: ['worker'], startedSessionIds: [] },
  }))
  expect(resuming.pauseCause).toBe('system')
  const partial = await mutateTeamRuntimeControl(teamName, { ...identity, expectedEpoch: resuming.epoch }, current => ({
    ...current, status: 'partial', error: 'leader did not confirm',
  }))
  expect(partial).toMatchObject({ status: 'partial', pauseCause: 'system', error: 'leader did not confirm', resume: resuming.resume })
  expect(await readTeamRuntimeControl(teamName, identity)).toEqual(partial)
  const retried = await mutateTeamRuntimeControl(teamName, { ...identity, expectedEpoch: partial.epoch }, current => {
    const { pauseCause: _pauseCause, ...rest } = current
    return { ...rest, status: 'running', error: undefined, resume: { ...current.resume!, startedSessionIds: ['worker'] } }
  })
  expect(retried.pauseCause).toBeUndefined()
  expect(retried.resume?.requestId).toBe('system-request')
})

test('new owners carry a live resume receipt into the new epoch without reviving stale or completed ones', async () => {
  await writeTeamFileAsync(teamName, {
    name: teamName, createdAt: 123, leadSessionId: 'lead', leadAgentId: 'team-lead@control-fixture',
    members: [
      { agentId: 'team-lead@control-fixture', name: 'team-lead', joinedAt: 123, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: 'worker@control-fixture', name: 'worker', joinedAt: 124, tmuxPaneId: '', cwd: home, subscriptions: [], backendType: 'process' },
    ],
  })
  const path = join(getTeamDir(teamName), 'runtime-control.json')
  const running = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })

  for (const status of ['paused', 'resuming'] as const) {
    const resumed = {
      requestId: `resume-${status}`, epoch: 7, createdAt: 10,
      eligibleSessionIds: ['worker'], startedSessionIds: ['worker'], futureResume: true,
    }
    await writeFile(path, JSON.stringify({
      ...running, ownerId: 'owner-old', status, epoch: 7, revision: 10, pausedAt: 500,
      pauseCause: 'system', resume: resumed,
    }))
    const adopted = await ensureTeamRuntimeControl(teamName, identity, `owner-${status}`)
    expect(adopted).toMatchObject({ ownerId: `owner-${status}`, status: 'paused', epoch: 8 })
    expect(adopted.resume).toEqual({ ...resumed, epoch: 8 })
  }

  // A completed resume with member failures is not a pause barrier. A new
  // owner keeps that meaning instead of turning it into a user Stop.
  const partialResume = {
    requestId: 'resume-partial', epoch: 7, createdAt: 10,
    eligibleSessionIds: ['worker'], startedSessionIds: ['worker'], futureResume: true,
  }
  await writeFile(path, JSON.stringify({
    ...running, ownerId: 'owner-old', status: 'partial', epoch: 7, revision: 10,
    pausedAt: 500, error: 'worker failed', memberErrors: { worker: 'validation failed' }, resume: partialResume,
  }))
  const adoptedPartial = await ensureTeamRuntimeControl(teamName, identity, 'owner-partial')
  expect(adoptedPartial).toMatchObject({
    ownerId: 'owner-partial', status: 'partial', epoch: 8, revision: 11,
    error: 'worker failed', memberErrors: { worker: 'validation failed' },
    pauseBarrier: false,
  })
  expect(adoptedPartial.pauseCause).toBeUndefined()
  expect(adoptedPartial.pausedAt).toBeUndefined()
  expect(adoptedPartial.resume).toEqual({ ...partialResume, epoch: 8 })
  expect(await ensureTeamRuntimeControl(teamName, identity, 'owner-partial')).toEqual(adoptedPartial)

  // A pause already superseded this resume: takeover must not promote it.
  const stale = {
    requestId: 'resume-stale', epoch: 8, createdAt: 10,
    eligibleSessionIds: ['worker'], startedSessionIds: ['worker'],
  }
  await writeFile(path, JSON.stringify({
    ...running, ownerId: 'owner-stale', status: 'paused', epoch: 9, revision: 20,
    pausedAt: 500, pauseCause: 'system', resume: stale,
  }))
  const adoptedStale = await ensureTeamRuntimeControl(teamName, identity, 'owner-stale-next')
  expect(adoptedStale).toMatchObject({ status: 'paused', epoch: 10, resume: stale })

  // A running team's resume already completed: restarting it is not a continuation.
  const completed = {
    requestId: 'resume-completed', epoch: 11, createdAt: 10,
    eligibleSessionIds: ['worker'], startedSessionIds: ['worker'],
  }
  await writeFile(path, JSON.stringify({
    ...running, ownerId: 'owner-completed', status: 'running', epoch: 11, revision: 30,
    resume: completed,
  }))
  const restarted = await ensureTeamRuntimeControl(teamName, identity, 'owner-restarted')
  expect(restarted).toMatchObject({ status: 'paused', pauseCause: 'restart', epoch: 12, resume: completed })
})

test('new owners keep a system-paused partial visible and preserve its errors and live receipt', async () => {
  await writeTeamFileAsync(teamName, {
    name: teamName, createdAt: 123, leadSessionId: 'lead', leadAgentId: 'team-lead@control-fixture',
    members: [
      { agentId: 'team-lead@control-fixture', name: 'team-lead', joinedAt: 123, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: 'worker@control-fixture', name: 'worker', joinedAt: 124, tmuxPaneId: '', cwd: home, subscriptions: [], backendType: 'process' },
    ],
  })
  const path = join(getTeamDir(teamName), 'runtime-control.json')
  const running = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  const resume = {
    requestId: 'resume-partial-system', epoch: 7, createdAt: 10,
    eligibleSessionIds: ['worker'], startedSessionIds: ['worker'],
  }
  await writeFile(path, JSON.stringify({
    ...running, ownerId: 'owner-old', status: 'partial', epoch: 7, revision: 10,
    pausedAt: 500, pauseCause: 'system', error: 'worker did not stop',
    memberErrors: { worker: 'stop failed' }, resume,
  }))
  const adopted = await ensureTeamRuntimeControl(teamName, identity, 'owner-next')
  expect(adopted).toMatchObject({
    ownerId: 'owner-next', status: 'partial', pauseCause: 'system', pausedAt: 500,
    error: 'worker did not stop', memberErrors: { worker: 'stop failed' }, epoch: 8, revision: 11,
  })
  expect(adopted.resume).toEqual({ ...resume, epoch: 8 })
  expect(await ensureTeamRuntimeControl(teamName, identity, 'owner-next')).toEqual(adopted)
})

test('new owners keep a paused record with unconfirmed stops as a barrier partial', async () => {
  await writeTeamFileAsync(teamName, {
    name: teamName, createdAt: 123, leadSessionId: 'lead', leadAgentId: 'team-lead@control-fixture',
    members: [
      { agentId: 'team-lead@control-fixture', name: 'team-lead', joinedAt: 123, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: 'worker@control-fixture', name: 'worker', joinedAt: 124, tmuxPaneId: '', cwd: home, subscriptions: [], backendType: 'process' },
    ],
  })
  const path = join(getTeamDir(teamName), 'runtime-control.json')
  const running = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  const resume = {
    requestId: 'resume-after-unconfirmed-stop', epoch: 7, createdAt: 10,
    eligibleSessionIds: ['worker'], startedSessionIds: ['worker'],
  }
  const error = 'Some members have not confirmed that they stopped. Pause again before editing or resuming.'
  await writeFile(path, JSON.stringify({
    ...running, ownerId: 'owner-old', status: 'paused', epoch: 7, revision: 10,
    pausedAt: 500, pauseCause: 'user', pauseBarrier: true, error,
    memberErrors: { worker: 'stop failed' }, resume,
  }))
  const adopted = await ensureTeamRuntimeControl(teamName, identity, 'owner-next')
  expect(adopted).toMatchObject({
    ownerId: 'owner-next', status: 'partial', pauseCause: 'user', pauseBarrier: true,
    pausedAt: 500, error, memberErrors: { worker: 'stop failed' }, epoch: 8, revision: 11,
  })
  expect(adopted.resume).toEqual({ ...resume, epoch: 8 })
  expect(await ensureTeamRuntimeControl(teamName, identity, 'owner-next')).toEqual(adopted)

  // An older owner could persist only the stop-failure text. Do not launder
  // that record into a clean pause merely because memberErrors is absent.
  await writeFile(path, JSON.stringify({
    ...running, ownerId: 'owner-old-error-only', status: 'paused', epoch: 9, revision: 12,
    pausedAt: 600, pauseCause: 'user', pauseBarrier: true, error,
  }))
  const legacy = await ensureTeamRuntimeControl(teamName, identity, 'owner-after-error-only')
  expect(legacy).toMatchObject({
    ownerId: 'owner-after-error-only', status: 'partial', pauseCause: 'user', pauseBarrier: true,
    pausedAt: 600, error, epoch: 10, revision: 13,
  })
  expect(legacy.memberErrors).toBeUndefined()
})

test('new owners keep an unmarked legacy partial as a user pause barrier', async () => {
  await writeTeamFileAsync(teamName, {
    name: teamName, createdAt: 123, leadSessionId: 'lead', leadAgentId: 'team-lead@control-fixture',
    members: [
      { agentId: 'team-lead@control-fixture', name: 'team-lead', joinedAt: 123, tmuxPaneId: '', cwd: home, subscriptions: [] },
      { agentId: 'worker@control-fixture', name: 'worker', joinedAt: 124, tmuxPaneId: '', cwd: home, subscriptions: [], backendType: 'process' },
    ],
  })
  const path = join(getTeamDir(teamName), 'runtime-control.json')
  const running = await ensureTeamRuntimeControl(teamName, identity, 'owner-a', { approvedLaunch: true })
  const { pauseBarrier: _pauseBarrier, ...legacyRunning } = running
  const staleResume = {
    requestId: 'legacy-resume', epoch: 7, createdAt: 10,
    eligibleSessionIds: ['worker'], startedSessionIds: ['worker'],
  }
  await writeFile(path, JSON.stringify({
    ...legacyRunning, ownerId: 'owner-old', status: 'partial', epoch: 7, revision: 10,
    pausedAt: 500, error: 'Could not confirm the team pause: storage failed',
    memberErrors: { worker: 'stop failed' }, resume: staleResume,
  }))
  const adopted = await ensureTeamRuntimeControl(teamName, identity, 'owner-next')
  expect(adopted).toMatchObject({
    ownerId: 'owner-next', status: 'partial', pauseCause: 'user', pauseBarrier: true,
    pausedAt: 500, epoch: 8, revision: 11,
    error: 'Could not confirm the team pause: storage failed',
    memberErrors: { worker: 'stop failed' },
  })
  expect(adopted.resume).toEqual({ ...staleResume, epoch: 8 })
  expect(await ensureTeamRuntimeControl(teamName, identity, 'owner-next')).toEqual(adopted)
})
