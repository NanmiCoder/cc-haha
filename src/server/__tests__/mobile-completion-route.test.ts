import { afterEach, beforeEach, expect, test, spyOn, mock } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureSessionCollaborationHost, getSessionCollaborationService, handleSessionCollaborationEvent } from '../services/sessionCollaborationHost.js'
import { cronScheduler } from '../services/cronScheduler.js'
import { handleSessionsApi } from '../api/sessions.js'
import { sanitizePath } from '../../utils/sessionStoragePortable.js'
import { groupDashboard } from '../../../mobile/src/core/dashboard.js'
import type { Session } from '../../../mobile/src/core/types.js'

let directory: string
let previous: string | undefined
let dispose: () => void
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'mobile-completion-route-'))
  previous = process.env.CLAUDE_CONFIG_DIR
  process.env.CLAUDE_CONFIG_DIR = directory
  dispose = configureSessionCollaborationHost('127.0.0.1', 1234)
})
afterEach(async () => {
  dispose()
  mock.restore()
  if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previous
  await rm(directory, { recursive: true, force: true })
})

test('production mobile-status keeps successful completion after runtime/host recovery and a fresh phone snapshot', async () => {
  const service = await getSessionCollaborationService()
  const now = new Date()
  const runs = spyOn(cronScheduler, 'getRunsPage').mockResolvedValue({
    runs: [{ id: 'scheduled-run', taskId: 'task', taskName: 'Fixture', status: 'completed', sessionId: 'scheduled', startedAt: now.toISOString(), completedAt: now.toISOString() }],
    revisionToken: 'stable',
  })
  await handleSessionCollaborationEvent(service, { type: 'user-input', sessionId: 'manual' })
  await handleSessionCollaborationEvent(service, { type: 'output', sessionId: 'manual', message: { type: 'result', subtype: 'success', is_error: false, result: 'Fixture completed', uuid: 'completion-1' } })
  await handleSessionCollaborationEvent(service, { type: 'stopped', sessionId: 'stopped' })
  await handleSessionCollaborationEvent(service, { type: 'output', sessionId: 'stopped', message: { type: 'result', is_error: false, uuid: 'stopped-late-result' } })
  await handleSessionCollaborationEvent(service, { type: 'output', sessionId: 'failed', message: { type: 'result', is_error: true, uuid: 'failed-result' } })
  const sessions = ['manual', 'scheduled', 'stopped', 'failed', 'unknown'].map(id => ({
    id, title: id, createdAt: now.toISOString(), modifiedAt: now.toISOString(), messageCount: 2,
    projectPath: '/fixture', workDir: '/fixture', workDirExists: true,
  } satisfies Session))
  async function snapshot() {
    const url = new URL('http://127.0.0.1/api/sessions/mobile-status')
    const response = await handleSessionsApi(new Request(url), url, ['api', 'sessions', 'mobile-status'])
    expect(response.status).toBe(200)
    return (await response.json()).sessions
  }
  const initial = await snapshot()
  expect(groupDashboard(sessions, initial, now).completedToday).toBe(2)
  dispose()
  dispose = configureSessionCollaborationHost('127.0.0.1', 1234)
  const recovered = await snapshot()
  expect(recovered).toEqual(initial)
  expect(groupDashboard(sessions, recovered, now).completedToday).toBe(2)
  expect(groupDashboard(sessions, [], now).completedToday).toBe(0)
  expect(runs).toHaveBeenCalledTimes(2)
})

test('mobile-status omits orphan review_pending team plans for deleted sessions while keeping live ones', async () => {
  const runs = spyOn(cronScheduler, 'getRunsPage').mockResolvedValue({ runs: [], revisionToken: 'stable' })
  const liveId = '22480000-1111-4222-8333-000000000001'
  const ghostId = '22480000-1111-4222-8333-000000000002'
  const workDir = join(directory, 'workspace')
  await mkdir(workDir, { recursive: true })
  const projectDir = join(directory, 'projects', sanitizePath(workDir))
  await mkdir(projectDir, { recursive: true })
  await writeFile(join(projectDir, `${liveId}.jsonl`), [
    { type: 'session-meta', workDir, permissionMode: 'default' },
    { type: 'user', uuid: 'u1', timestamp: new Date().toISOString(), message: { role: 'user', content: 'Live team lead' } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n')

  async function seedTeamReview(teamName: string, sessionId: string, planId: string) {
    const teamDir = join(directory, 'teams', teamName)
    await mkdir(teamDir, { recursive: true })
    const createdAt = Date.now()
    const incarnationId = createHash('sha256').update(JSON.stringify([teamName, sessionId, createdAt])).digest('hex')
    await writeFile(join(teamDir, 'config.json'), JSON.stringify({
      name: teamName, createdAt, leadAgentId: 'lead', leadSessionId: sessionId, members: [],
    }))
    await writeFile(join(teamDir, 'plan.json'), JSON.stringify({
      schemaVersion: 1,
      planId,
      sessionId,
      teamName,
      incarnationId,
      revision: 1,
      state: 'review_pending',
      workDir,
      leaderRuntime: { providerId: 'fake', modelId: 'fixture' },
      members: [],
      tasks: [],
      createdAt,
      updatedAt: createdAt,
    }))
  }

  await seedTeamReview('live-team', liveId, '22480000-0000-4000-8000-000000000001')
  await seedTeamReview('ghost-team', ghostId, '22480000-0000-4000-8000-000000000002')

  const url = new URL('http://127.0.0.1/api/sessions/mobile-status')
  const response = await handleSessionsApi(new Request(url), url, ['api', 'sessions', 'mobile-status'])
  expect(response.status).toBe(200)
  const payload = await response.json() as { sessions: Array<Record<string, unknown>> }
  expect(payload.sessions.find(row => row.id === ghostId)).toBeUndefined()
  expect(payload.sessions).toContainEqual({
    id: liveId,
    activityState: 'waiting',
    decision: 'team_plan',
    preview: '团队组好了，等你确认',
  })
  expect(runs).toHaveBeenCalledTimes(1)
})
