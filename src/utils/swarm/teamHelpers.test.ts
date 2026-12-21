import { expect, spyOn, test } from 'bun:test'
import * as fs from 'fs/promises'
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  addHiddenPaneId,
  cleanupTeamDirectories,
  getTeamDir,
  getTeamFilePath,
  listLeadTeamMemberIdentities,
  mutateTeamFileAsync,
  readTeamFile,
  removeHiddenPaneId,
  removeMemberByAgentId,
  removeMemberFromTeam,
  removeTeammateFromTeamFile,
  setMemberActive,
  setMemberMode,
  setMultipleMemberModes,
  type TeamFile,
  writeTeamFileAsync,
} from './teamHelpers.js'
import * as lockfile from '../lockfile.js'
import { beginTaskListLifecycle, claimTask, createTask, getCanonicalTeamTaskListId, getTask, getTaskPath, getTasksDir, readTaskListLifecycleState, updateTaskAtomically, withTaskListLifecycleLock } from '../tasks.js'
import { ensureTeamDraft, readTeamPlan, replaceTeamPlan, stageMember } from './teamPlanStore.js'
import { ensureTeamRuntimeControl, mutateTeamRuntimeControl, readTeamRuntimeControl, teamControlIdentity } from './teamRuntimeControlStore.js'
import {
  createPermissionRequest,
  pollForResponse,
  readPendingPermissions,
  readResolvedPermission,
  removeWorkerResponse,
  resolvePermission,
  writePermissionRequest,
} from './permissionSync.js'

const properLockfile: typeof import('proper-lockfile') = require('proper-lockfile')
const lostLock = Object.assign(new Error('team lock compromised'), { code: 'ECOMPROMISED' })
const fixtureLeadSession = 'lead-session'

async function withTeamFixture(
  run: (teamName: string, initial: TeamFile) => Promise<void>,
) {
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  const configDir = await mkdtemp(join(tmpdir(), 'cc-haha-team-writes-'))
  process.env.CLAUDE_CONFIG_DIR = configDir
  const teamName = 'concurrent-team'
  const initial: TeamFile = {
    name: teamName,
    createdAt: 1,
    leadAgentId: `team-lead@${teamName}`,
    leadSessionId: fixtureLeadSession,
    hiddenPaneIds: ['%1'],
    members: [0, 1].map(index => ({
      agentId: `worker-${index}@${teamName}`,
      name: `worker-${index}`,
      joinedAt: 1,
      tmuxPaneId: `%${index}`,
      cwd: configDir,
      subscriptions: [],
    })),
  }
  try {
    await writeTeamFileAsync(teamName, initial)
    await run(teamName, initial)
  } finally {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    await rm(configDir, { recursive: true, force: true })
  }
}

const mutations: Array<{
  name: string
  run: (name: string) => Promise<boolean>
  verify: (team: TeamFile) => void
}> = [
  {
    name: 'setMemberMode',
    run: name => setMemberMode(name, 'worker-0', 'plan'),
    verify: team => expect(team.members[0]?.mode).toBe('plan'),
  },
  {
    name: 'setMultipleMemberModes',
    run: name => setMultipleMemberModes(name, [{ memberName: 'worker-0', mode: 'plan' }]),
    verify: team => expect(team.members[0]?.mode).toBe('plan'),
  },
  {
    name: 'addHiddenPaneId',
    run: name => addHiddenPaneId(name, '%2'),
    verify: team => expect(team.hiddenPaneIds).toEqual(['%1', '%2']),
  },
  {
    name: 'removeHiddenPaneId',
    run: name => removeHiddenPaneId(name, '%1'),
    verify: team => expect(team.hiddenPaneIds).toEqual([]),
  },
  {
    name: 'removeMemberFromTeam',
    run: name => removeMemberFromTeam(name, '%1'),
    verify: team => {
      expect(team.members.some(m => m.name === 'worker-1')).toBe(false)
      expect(team.hiddenPaneIds).toEqual([])
    },
  },
  {
    name: 'removeMemberByAgentId',
    run: name => removeMemberByAgentId(name, `worker-1@${name}`),
    verify: team => expect(team.members.some(m => m.name === 'worker-1')).toBe(false),
  },
  {
    name: 'removeTeammateFromTeamFile',
    run: name => removeTeammateFromTeamFile(name, { name: 'worker-1' }),
    verify: team => expect(team.members.some(m => m.name === 'worker-1')).toBe(false),
  },
]

for (const mutation of mutations) {
  test(`${mutation.name} waits for a spawning writer and preserves both changes`, async () => {
    await withTeamFixture(async (teamName, initial) => {
      const path = getTeamFilePath(teamName)
      const release = await lockfile.lock(path, { lockfilePath: `${path}.lock` })
      let update: Promise<boolean> | undefined
      try {
        // Simulate spawn holding version V while another writer is invoked.
        update = Promise.resolve(mutation.run(teamName))
        const spawned = { ...initial.members[0]!, agentId: 'spawned', name: 'spawned' }
        await fs.writeFile(`${path}.spawn.tmp`, JSON.stringify({
          ...initial, members: [...initial.members, spawned],
        }))
        await fs.rename(`${path}.spawn.tmp`, path)
      } finally {
        await release()
      }
      expect(await update).toBe(true)
      const team = readTeamFile(teamName)!
      expect(team.members.some(m => m.name === 'spawned')).toBe(true)
      mutation.verify(team)
    })
  })
}

test('a lost config lock stops a stale update without losing the team config', async () => {
  await withTeamFixture(async (teamName, initial) => {
    let compromise!: () => void
    const release = spyOn(properLockfile, 'lock').mockImplementationOnce(async (_path, options) => {
      compromise = () => options!.onCompromised!(lostLock)
      return async () => { throw new Error('Must not release the successor’s lock') }
    })
    try {
      await expect(mutateTeamFileAsync(teamName, team => {
        compromise()
        team.description = 'stale change'
      })).rejects.toBe(lostLock)
      expect(readTeamFile(teamName)).toEqual(initial)
    } finally {
      release.mockRestore()
    }
  })
})

test('a lost task lock stops the mutation and releases the task-list lock', async () => {
  await withTeamFixture(async teamName => {
    const id = await createTask(teamName, {
      subject: 'Original', description: '', activeForm: '', status: 'pending', blocks: [], blockedBy: [],
    })
    const realLock = properLockfile.lock
    let compromise!: () => void
    const lock = spyOn(properLockfile, 'lock').mockImplementation(async (path, options) => {
      if (path !== getTaskPath(teamName, id)) return realLock(path, options)
      compromise = () => options!.onCompromised!(lostLock)
      return async () => { throw new Error('Must not release the successor’s lock') }
    })
    try {
      await expect(updateTaskAtomically(teamName, id, () => {
        compromise()
        return { subject: 'Stale change' }
      })).rejects.toBe(lostLock)
      expect((await getTask(teamName, id))?.subject).toBe('Original')
      const followup = await realLock(join(getTaskPath(teamName, id), '..', '.lock'))
      await followup()
    } finally {
      lock.mockRestore()
    }
  })
})

function interruptibleLock() {
  let onLost!: () => void
  const lock = spyOn(properLockfile, 'lock').mockImplementationOnce(async (_path, options) => {
    onLost = () => options!.onCompromised!(lostLock)
    return async () => { throw new Error('Must not release the successor’s lock') }
  })
  return { lose: () => onLost(), restore: () => lock.mockRestore() }
}

async function expectLostLifecycleWrite(target: string, run: () => Promise<unknown>) {
  const lease = interruptibleLock()
  const originalWrite = fs.writeFile
  const write = spyOn(fs, 'writeFile').mockImplementation(async (path, data, options) => {
    await originalWrite(path, data, options)
    if (path === target || String(path).startsWith(`${target}.`)) lease.lose()
  })
  try {
    await expect(run()).rejects.toBe(lostLock)
  } finally {
    write.mockRestore()
    lease.restore()
  }
}

test('cleanup stops at the next deletion after lease loss and reuses the terminal receipt on retry', async () => {
  await withTeamFixture(async (teamName, team) => {
    const taskListId = getCanonicalTeamTaskListId(teamName)
    const lifecycle = await beginTaskListLifecycle(taskListId, {
      teamName, createdAt: team.createdAt, leadSessionId: team.leadSessionId,
    })
    const members = team.members.map(member => ({ ...member, worktreePath: join(member.cwd, member.name) }))
    for (const member of members) await fs.mkdir(member.worktreePath)
    await writeTeamFileAsync(teamName, { ...team, members })
    const taskId = await createTask(taskListId, {
      subject: 'Kept in receipt', description: '', activeForm: '', status: 'pending', blocks: [], blockedBy: [],
    })
    const cleanup = () => cleanupTeamDirectories(teamName, lifecycle, { killOrphanedPanes: true })
    const tasksDir = getTasksDir(taskListId)
    const remove = fs.rm
    for (const [removed, keep] of [
      [members[0]!.worktreePath, members[1]!.worktreePath],
      [tasksDir, getTeamDir(teamName)],
    ] as const) {
      const lease = interruptibleLock()
      const interrupt = spyOn(fs, 'rm').mockImplementation(async (path, options) => {
        await remove(path, options)
        if (path === removed) lease.lose()
      })
      try {
        await expect(cleanup()).rejects.toBe(lostLock)
        expect((await fs.stat(keep)).isDirectory()).toBe(true)
      } finally {
        interrupt.mockRestore()
        lease.restore()
      }
    }
    const { terminals } = await readTaskListLifecycleState(taskListId)
    expect(terminals).toHaveLength(1)
    expect(terminals[0]?.tasks.map(task => task.id)).toContain(taskId)
    expect(await cleanup()).toEqual(terminals[0]!)
    expect(readTeamFile(teamName)).toBeNull()
  })
})

const planRuntime = { providerId: 'fake', modelId: 'fixture' }

test('a lost lifecycle lease leaves the plan untouched and the same edit can be retried', async () => {
  await withTeamFixture(async teamName => {
    const plan = await ensureTeamDraft(teamName, fixtureLeadSession, planRuntime)
    const path = join(getTeamDir(teamName), 'plan.json')
    const original = await fs.readFile(path, 'utf8')
    // Exercise a store write with a lifecycle lease already held by the caller.
    const edit = () => withTaskListLifecycleLock(getCanonicalTeamTaskListId(teamName), () =>
      replaceTeamPlan(teamName, { ...plan, expectedRevision: plan.revision }, { feedback: 'Try again' }),
    )
    await expectLostLifecycleWrite(path, edit)
    expect(await fs.readFile(path, 'utf8')).toBe(original)
    await edit()
    expect(await readTeamPlan(teamName)).toMatchObject({ feedback: 'Try again', revision: plan.revision + 1 })
  })
})

test('a lost lifecycle lease leaves the running plan and archive untouched when staging a member', async () => {
  await withTeamFixture(async teamName => {
    const draft = await ensureTeamDraft(teamName, fixtureLeadSession, planRuntime)
    const running = { ...draft, state: 'running' }
    const dir = getTeamDir(teamName)
    const planPath = join(dir, 'plan.json')
    const archivePath = join(dir, `plan-${running.planId}.json`)
    const original = JSON.stringify(running)
    await fs.writeFile(planPath, original)
    const stage = () => stageMember(teamName, {
      id: 'new-worker', name: 'new-worker', agentType: 'general-purpose', prompt: 'Fixture work', runtime: planRuntime,
    })
    await expectLostLifecycleWrite(archivePath, stage)
    expect(await fs.readFile(planPath, 'utf8')).toBe(original)
    expect((await fs.readdir(dir)).sort()).toEqual(['config.json', 'plan.json'])
    const next = await stage()
    expect(next).toMatchObject({ state: 'draft', parentPlanId: running.planId })
    expect(JSON.parse(await fs.readFile(archivePath, 'utf8'))).toEqual(running)
  })
})

test('a lost lifecycle lease leaves runtime control untouched and the same edit can be retried', async () => {
  await withTeamFixture(async (teamName, team) => {
    const identity = teamControlIdentity(team)
    const control = await ensureTeamRuntimeControl(teamName, identity, 'owner', { approvedLaunch: true })
    const path = join(getTeamDir(teamName), 'runtime-control.json')
    const original = await fs.readFile(path, 'utf8')
    const pause = () => mutateTeamRuntimeControl(teamName, { ...identity, expectedRevision: control.revision },
      current => ({ ...current, status: 'paused' }),
    )
    await expectLostLifecycleWrite(path, pause)
    expect(await fs.readFile(path, 'utf8')).toBe(original)
    await pause()
    expect(await readTeamRuntimeControl(teamName, identity)).toMatchObject({ status: 'paused', revision: control.revision + 1 })
  })
})

for (const checkAgentBusy of [false, true] as const) {
  test(`claimTask propagates ECOMPROMISED instead of task_not_found (checkAgentBusy=${checkAgentBusy})`, async () => {
    await withTeamFixture(async teamName => {
      const taskListId = getCanonicalTeamTaskListId(teamName)
      const taskId = await createTask(taskListId, {
        subject: 'Claim under lock loss', description: '', activeForm: '', status: 'pending', blocks: [], blockedBy: [],
      })
      const taskPath = getTaskPath(taskListId, taskId)
      const original = await fs.readFile(taskPath, 'utf8')
      const originalLock = properLockfile.lock.bind(properLockfile)
      const lostCallbacks: Array<(err: Error) => void> = []
      const realReleases: Array<() => Promise<void>> = []
      const lockSpy = spyOn(properLockfile, 'lock').mockImplementation(async (path, options) => {
        const release = await originalLock(path, options)
        if (options?.onCompromised && String(path).startsWith(getTasksDir(taskListId))) {
          lostCallbacks.push(options.onCompromised)
          realReleases.push(release)
        }
        return release
      })
      const originalWrite = fs.writeFile
      const writeSpy = spyOn(fs, 'writeFile').mockImplementation(async (path, data, options) => {
        await originalWrite(path, data, options)
        if (String(path).includes('.revision.')) {
          for (const cb of lostCallbacks) cb(lostLock)
        }
      })
      try {
        await expect(claimTask(taskListId, taskId, 'worker-0', { checkAgentBusy })).rejects.toBe(lostLock)
        expect(await fs.readFile(taskPath, 'utf8')).toBe(original)
      } finally {
        writeSpy.mockRestore()
        lockSpy.mockRestore()
        for (const release of realReleases.reverse()) await release().catch(() => {})
      }
      expect(await claimTask(taskListId, taskId, 'worker-0', { checkAgentBusy })).toMatchObject({
        success: true,
        task: { id: taskId, owner: 'worker-0' },
      })
    })
  })
}

test('losing the permission lock leaves the request pending', async () => {
  await withTeamFixture(async teamName => {
    const request = createPermissionRequest({
      teamName, workerId: 'worker-0', workerName: 'worker-0',
      toolName: 'Bash', toolUseId: 'test-tool', input: {}, description: 'Example',
    })
    await writePermissionRequest(request)
    const lock = spyOn(properLockfile, 'lock').mockImplementationOnce(async (_path, options) => {
      options!.onCompromised!(lostLock)
      return async () => { throw new Error('Must not release the successor’s lock') }
    })
    try {
      const decision = { decision: 'approved', resolvedBy: 'leader' } as const
      expect(await resolvePermission(request.id, decision, teamName)).toBe(false)
      expect(await readResolvedPermission(request.id, teamName)).toBeNull()
      expect(await readPendingPermissions(teamName)).toMatchObject([{ id: request.id }])
      expect(await resolvePermission(request.id, decision, teamName)).toBe(true)
    } finally {
      lock.mockRestore()
    }
  })
})

for (const stage of ['pending', 'resolved', 'consumed'] as const) {
  test(`permission decision stays consistent on retry after lock loss: ${stage}`, async () => {
    await withTeamFixture(async teamName => {
      const request = createPermissionRequest({
        teamName, workerId: 'worker-0', workerName: 'worker-0',
        toolName: 'Read', toolUseId: 'read-1', input: { file: 'original' }, description: 'Read file',
      })
      await writePermissionRequest(request)
      const published = stage !== 'pending'
      const target = join(getTeamDir(teamName), 'permissions', published ? 'resolved' : 'pending', `${request.id}.json`)
      const move = fs.rename
      const lease = interruptibleLock()
      const interrupt = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        await move(from, to)
        if (to === target) lease.lose()
      })
      try {
        expect(await resolvePermission(request.id, {
          decision: 'approved', resolvedBy: 'leader', updatedInput: { file: 'edited' },
        }, teamName)).toBe(published)
      } finally {
        interrupt.mockRestore()
        lease.restore()
      }
      const pending = await readPendingPermissions(teamName)
      if (published) {
        expect(pending).toEqual([])
      } else {
        expect(pending).toHaveLength(1)
        expect(pending[0]).toMatchObject({ id: request.id, status: 'pending', input: request.input })
        expect(pending[0]?.updatedInput).toBeUndefined()
        expect(pending[0]?.resolvedBy).toBeUndefined()
        expect(await readResolvedPermission(request.id, teamName)).toBeNull()
      }
      if (stage === 'consumed') {
        expect(await pollForResponse(request.id, request.workerName, teamName)).toMatchObject({
          decision: 'approved', updatedInput: { file: 'edited' },
        })
        await removeWorkerResponse(request.id, request.workerName, teamName)
        expect(await readResolvedPermission(request.id, teamName)).toBeNull()
      }
      expect(await resolvePermission(request.id, { decision: 'rejected', resolvedBy: 'worker' }, teamName)).toBe(!published)
      expect(await readPendingPermissions(teamName)).toEqual([])
      const final = await readResolvedPermission(request.id, teamName)
      if (stage === 'consumed') {
        expect(final).toBeNull()
      } else {
        expect(final?.status).toBe(published ? 'approved' : 'rejected')
        expect(final?.updatedInput).toEqual(published ? { file: 'edited' } : undefined)
      }
    })
  })
}

test('readers see the complete old config while a replacement is being written', async () => {
  await withTeamFixture(async (teamName, initial) => {
    const originalWrite = fs.writeFile
    let observed: TeamFile | null | undefined
    const write = spyOn(fs, 'writeFile').mockImplementation(async (path, data, options) => {
      await originalWrite(path, '{', options)
      observed = readTeamFile(teamName)
      await originalWrite(path, data)
    })
    try {
      await mutateTeamFileAsync(teamName, team => { team.description = 'updated' })
      expect(observed).toEqual(initial)
      expect(readTeamFile(teamName)?.description).toBe('updated')
    } finally {
      write.mockRestore()
    }
  })
})

test('initial config is invisible until the complete document is published', async () => {
  await withTeamFixture(async (teamName, initial) => {
    const newName = `${teamName}-new`
    const originalWrite = fs.writeFile
    let observed: TeamFile | null | undefined
    const write = spyOn(fs, 'writeFile').mockImplementation(async (path, data, options) => {
      await originalWrite(path, '{', options)
      observed = readTeamFile(newName)
      await originalWrite(path, data)
    })
    try {
      await writeTeamFileAsync(newName, initial)
      expect(observed).toBeNull()
      expect(readTeamFile(newName)).toEqual(initial)
    } finally {
      write.mockRestore()
    }
  })
})

for (const failure of ['writeFile', 'rename'] as const) {
  test(`${failure} failure preserves config, cleans temporary files and releases the lock`, async () => {
    await withTeamFixture(async (teamName, initial) => {
      const originalWrite = fs.writeFile
      const injectedError = new Error(`injected ${failure} failure`)
      const operation = failure === 'writeFile'
        ? spyOn(fs, 'writeFile').mockImplementation(async (path, _data, options) => {
          await originalWrite(path, '{', options)
          throw injectedError
        })
        : spyOn(fs, 'rename').mockRejectedValue(injectedError)
      try {
        await expect(setMemberMode(teamName, 'worker-0', 'plan')).rejects.toThrow(injectedError.message)
        expect(readTeamFile(teamName)).toEqual(initial)
        expect(await fs.readdir(join(getTeamFilePath(teamName), '..'))).toEqual(['config.json'])
      } finally {
        operation.mockRestore()
      }
      expect(await setMemberMode(teamName, 'worker-0', 'plan')).toBe(true)
      expect(readTeamFile(teamName)?.members[0]?.mode).toBe('plan')
    })
  })
}

test('boolean mutations preserve missing and no-op behavior without writing', async () => {
  await withTeamFixture(async (teamName, initial) => {
    const write = spyOn(fs, 'writeFile')
    try {
      for (const mutation of mutations) expect(await mutation.run('missing-team')).toBe(false)
      expect(await setMemberMode(teamName, 'unknown', 'plan')).toBe(false)
      expect(await removeMemberByAgentId(teamName, 'unknown')).toBe(false)
      expect(await removeMemberFromTeam(teamName, '%unknown')).toBe(false)
      expect(await removeTeammateFromTeamFile(teamName, {})).toBe(false)
      expect(await removeTeammateFromTeamFile(teamName, { name: 'unknown' })).toBe(false)
      expect(await addHiddenPaneId(teamName, '%1')).toBe(true)
      expect(await removeHiddenPaneId(teamName, '%unknown')).toBe(true)
      expect(await setMultipleMemberModes(teamName, [])).toBe(true)
      expect(write).not.toHaveBeenCalled()
      expect(readTeamFile(teamName)).toEqual(initial)
    } finally {
      write.mockRestore()
    }
  })
})

test('mixed concurrent mutations preserve members, modes, panes and unknown fields', async () => {
  await withTeamFixture(async (teamName, initial) => {
    const extended = { ...initial, futureField: { enabled: true } }
    await writeTeamFileAsync(teamName, extended)
    await Promise.all([
      mutateTeamFileAsync(teamName, team => {
        team.members.push({ ...initial.members[0]!, name: 'spawned', agentId: 'spawned' })
      }),
      setMemberMode(teamName, 'worker-0', 'plan'),
      setMemberActive(teamName, 'worker-0', true),
      removeMemberByAgentId(teamName, initial.members[1]!.agentId),
      addHiddenPaneId(teamName, '%2'),
    ])
    const updated = readTeamFile(teamName)!
    expect(updated.members.map(m => m.name)).toEqual(['worker-0', 'spawned'])
    expect(updated.members[0]).toMatchObject({ mode: 'plan', isActive: true })
    expect(updated.hiddenPaneIds).toEqual(['%1', '%2'])
    expect(updated).toHaveProperty('futureField', { enabled: true })
  })
})

test('Windows replacement retries transient sharing failures without removing live config', async () => {
  await withTeamFixture(async (teamName, initial) => {
    const originalRename = fs.rename
    let attempts = 0
    const rename = spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      expect(readTeamFile(teamName)).toEqual(initial)
      if (attempts++ === 0) throw Object.assign(new Error('sharing violation'), { code: 'EPERM' })
      await originalRename(from, to)
    })
    try {
      if (process.platform === 'win32') {
        expect(await setMemberMode(teamName, 'worker-0', 'plan')).toBe(true)
        expect(attempts).toBe(2)
        expect(readTeamFile(teamName)?.members[0]?.mode).toBe('plan')
      } else {
        await expect(setMemberMode(teamName, 'worker-0', 'plan')).rejects.toThrow('sharing violation')
        expect(attempts).toBe(1)
      }
    } finally {
      rename.mockRestore()
    }
  })
})

test('persistent sharing failure has bounded retries and preserves the last good config', async () => {
  await withTeamFixture(async (teamName, initial) => {
    const rename = spyOn(fs, 'rename').mockRejectedValue(
      Object.assign(new Error('sharing violation'), { code: 'EPERM' }),
    )
    try {
      await expect(setMemberMode(teamName, 'worker-0', 'plan')).rejects.toThrow('sharing violation')
      expect(rename).toHaveBeenCalledTimes(process.platform === 'win32' ? 6 : 1)
      expect(readTeamFile(teamName)).toEqual(initial)
      expect(await fs.readdir(join(getTeamFilePath(teamName), '..'))).toEqual(['config.json'])
    } finally {
      rename.mockRestore()
    }
  })
})

test('setMemberActive preserves concurrent updates to different members', async () => {
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  const configDir = await mkdtemp(join(tmpdir(), 'cc-haha-member-active-'))
  process.env.CLAUDE_CONFIG_DIR = configDir

  try {
    const teamName = 'concurrent-team'
    const members: TeamFile['members'] = Array.from(
      { length: 3 },
      (_, index) => ({
        agentId: `worker-${index}@${teamName}`,
        name: `worker-${index}`,
        joinedAt: Date.now(),
        tmuxPaneId: '',
        cwd: process.cwd(),
        subscriptions: [],
        backendType: 'in-process',
        isActive: false,
      }),
    )
    await writeTeamFileAsync(teamName, {
      name: teamName,
      createdAt: Date.now(),
      leadAgentId: `team-lead@${teamName}`,
      members,
    })

    await Promise.all(
      members.map(member => setMemberActive(teamName, member.name, true)),
    )

    const updated = readTeamFile(teamName)
    expect(updated?.members).toHaveLength(members.length)
    expect(updated?.members.every(member => member.isActive === true)).toBe(
      true,
    )
  } finally {
    if (originalConfigDir === undefined) {
      delete process.env.CLAUDE_CONFIG_DIR
    } else {
      process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    }
    await rm(configDir, { recursive: true, force: true })
  }
})

test('a desktop-hosted lead exit keeps its reviewed team; a terminal lead exit still cleans up', async () => {
  const originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  const originalReview = process.env.CC_HAHA_TEAM_REVIEW_REQUIRED
  const configDir = await mkdtemp(join(tmpdir(), 'cc-haha-team-session-cleanup-'))
  process.env.CLAUDE_CONFIG_DIR = configDir
  const { cleanupSessionTeams, registerTeamForSessionCleanup, unregisterTeamForSessionCleanup, getTeamDir } = await import('./teamHelpers.js')
  const { beginTaskListLifecycle, getCanonicalTeamTaskListId } = await import('../tasks.js')
  const teamName = 'desktop-owned'
  try {
    const createdAt = Date.now()
    const lifecycle = await beginTaskListLifecycle(getCanonicalTeamTaskListId(teamName), { teamName, createdAt, leadSessionId: 'lead-session' })
    await writeTeamFileAsync(teamName, { name: teamName, createdAt, leadAgentId: `team-lead@${teamName}`, leadSessionId: 'lead-session', reviewRequired: true, members: [] })
    registerTeamForSessionCleanup(teamName, lifecycle)

    // The desktop replaces the lead process on provider/permission changes,
    // crashes and reopen; the server owns the team's end of life.
    process.env.CC_HAHA_TEAM_REVIEW_REQUIRED = '1'
    await cleanupSessionTeams()
    expect(readTeamFile(teamName)?.name).toBe(teamName)

    delete process.env.CC_HAHA_TEAM_REVIEW_REQUIRED
    await cleanupSessionTeams()
    expect(readTeamFile(teamName)).toBeNull()
    await expect(fs.access(getTeamDir(teamName))).rejects.toThrow()
  } finally {
    unregisterTeamForSessionCleanup(teamName)
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir
    if (originalReview === undefined) delete process.env.CC_HAHA_TEAM_REVIEW_REQUIRED
    else process.env.CC_HAHA_TEAM_REVIEW_REQUIRED = originalReview
    await rm(configDir, { recursive: true, force: true })
  }
})

test("lists every address of a lead's own team members and nothing from other teams", async () => {
  await withTeamFixture(async (teamName, initial) => {
    await writeTeamFileAsync(teamName, {
      ...initial,
      leadSessionId: 'lead-session',
      members: [
        { ...initial.members[0]!, name: 'team-lead', agentId: `team-lead@${teamName}` },
        { ...initial.members[1]!, sessionId: 'worker-session' },
      ],
    })
    await writeTeamFileAsync('other-team', {
      ...initial,
      name: 'other-team',
      leadSessionId: 'another-lead',
    })

    expect(await listLeadTeamMemberIdentities('lead-session')).toEqual([
      'worker-1',
      `worker-1@${teamName}`,
      'worker-session',
    ])
    expect(await listLeadTeamMemberIdentities('nobody')).toEqual([])
  })
})
