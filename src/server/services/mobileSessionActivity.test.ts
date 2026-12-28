import { afterEach, describe, expect, mock, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadMobileSessionActivity, projectMobileSessionActivity } from './mobileSessionActivity.js'
import { getMobileSessionActivity } from './mobileSessionActivityRuntime.js'
import { cronScheduler } from './cronScheduler.js'
import * as sessionCollaborationHost from './sessionCollaborationHost.js'
import { sessionService } from './sessionService.js'
import { getBrowserUseService, resetBrowserUseServiceForTests } from './browserUseService.js'
import { getSessionChatActivityState, listLiveSessionActivity, listMobileSessionActivity } from '../ws/handler.js'
import type { TaskRun } from './cronScheduler.js'

const now = Date.parse('2026-10-24T12:00:00Z')
const completedAt = '2026-10-24T10:00:00Z'
const since = now - 48 * 60 * 60 * 1000
const run = (sessionId: string, overrides: Partial<TaskRun> = {}): TaskRun => ({
  id: `run-${sessionId}`, taskId: 'task', taskName: 'Fixture', prompt: 'No model', sessionId,
  startedAt: '2026-10-24T09:00:00Z', completedAt, status: 'completed', ...overrides,
})

describe('team plans waiting for review', () => {
  test('a finished lead turn whose team plan waits is a decision, not a completed session', () => {
    const rows = projectMobileSessionActivity([
      { id: 'lead', activityState: 'idle', startedAt: 1, lastProgressAt: 2 },
      { id: 'adding', activityState: 'running', startedAt: 3, lastProgressAt: 4 },
      { id: 'approval', activityState: 'waiting', requestId: 'r1', toolName: 'Bash', preview: 'ls' },
    ], [{ id: 'lead', state: 'completed', completedAt }], [], since, [
      { sessionId: 'lead', addition: false },
      { sessionId: 'adding', addition: true },
      { sessionId: 'approval', addition: false },
      { sessionId: 'not-open', addition: false },
    ])
    const byId = new Map(rows.map(row => [row.id, row]))
    expect(byId.get('lead')).toEqual({ id: 'lead', activityState: 'waiting', decision: 'team_plan', preview: '团队组好了，等你确认', startedAt: 1, lastProgressAt: 2 })
    // Members already running keep working; the addition still needs the user.
    expect(byId.get('adding')).toMatchObject({ activityState: 'waiting', decision: 'team_plan', preview: '要追加的成员等你确认' })
    // A tool permission answerable from the list wins.
    expect(byId.get('approval')).toEqual({ id: 'approval', activityState: 'waiting', requestId: 'r1', toolName: 'Bash', preview: 'ls' })
    // The lead process may have exited; the plan still waits.
    expect(byId.get('not-open')).toMatchObject({ activityState: 'waiting', decision: 'team_plan' })
  })

  test('the loader reads plan reviews after live state', async () => {
    const rows = await loadMobileSessionActivity({
      live: () => [{ id: 'lead', activityState: 'idle' }],
      completions: async () => [],
      runs: async () => ({ runs: [], revisionToken: 'r' }) as never,
      teamReviews: async () => [{ sessionId: 'lead', addition: false }],
      now: () => now,
    })
    expect(rows).toEqual([{ id: 'lead', activityState: 'waiting', decision: 'team_plan', preview: '团队组好了，等你确认' }])
  })

  test('runtime drops missing and failing team review summaries while preserving live entries', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'mobile-activity-runtime-'))
    const previous = process.env.CLAUDE_CONFIG_DIR
    try {
      process.env.CLAUDE_CONFIG_DIR = directory
      async function seedTeamReview(teamName: string, sessionId: string, planId: string, parentPlanId?: string) {
        const teamDir = join(directory, 'teams', teamName)
        await mkdir(teamDir, { recursive: true })
        const createdAt = now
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
          ...(parentPlanId ? { parentPlanId } : {}),
          workDir: directory,
          leaderRuntime: { providerId: 'fake', modelId: 'fixture' },
          members: [],
          tasks: [],
          createdAt,
          updatedAt: createdAt,
        }))
      }
      await seedTeamReview('live-team', 'live-session', '22480000-0000-4000-8000-000000000011', '22480000-0000-4000-8000-000000000010')
      await seedTeamReview('ghost-team', 'ghost-session', '22480000-0000-4000-8000-000000000012')
      await seedTeamReview('error-team', 'error-session', '22480000-0000-4000-8000-000000000013')

      spyOn(cronScheduler, 'getRunsPage').mockResolvedValue({ runs: [], revisionToken: 'stable' })
      spyOn(sessionCollaborationHost, 'getSessionCollaborationService').mockResolvedValue({
        listCompletionStates: async () => [],
      } as never)
      const summarySpy = spyOn(sessionService, 'getSessionSummary').mockImplementation(async id => {
        if (id === 'live-session') return { id } as never
        if (id === 'error-session') throw new Error('disk read failure')
        return null
      })

      const rows = await getMobileSessionActivity()
      expect(summarySpy).toHaveBeenCalledTimes(3)
      expect(rows).toEqual([
        { id: 'live-session', activityState: 'waiting', decision: 'team_plan', preview: '要追加的成员等你确认' },
      ])
    } finally {
      mock.restore()
      if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = previous
      await rm(directory, { recursive: true, force: true })
    }
  })
})

describe('pending browser takeover mobile activity', () => {
  afterEach(() => {
    mock.restore()
    resetBrowserUseServiceForTests()
  })

  test('a pending browser takeover overrides stale completion and stays prioritized over team plan reviews', () => {
    const rows = projectMobileSessionActivity(
      [
        {
          id: 'browser-sess',
          activityState: 'waiting',
          decision: 'browser_takeover',
          preview: 'Complete 2FA in browser',
          browserTakeover: { takeoverId: 'tk-1', reason: 'two_factor' },
        },
      ],
      [{ id: 'browser-sess', state: 'completed', completedAt }],
      [],
      since,
      [{ sessionId: 'browser-sess', addition: false }],
    )
    expect(rows).toEqual([
      {
        id: 'browser-sess',
        activityState: 'waiting',
        decision: 'browser_takeover',
        preview: 'Complete 2FA in browser',
        browserTakeover: { takeoverId: 'tk-1', reason: 'two_factor' },
      },
    ])
  })

  test('surfaces pending BrowserUseService takeovers in chat, live, and mobile activity snapshots until cleared', () => {
    const service = getBrowserUseService()
    const pending = {
      takeoverId: 'tk-login-1',
      tabId: 'tab-1',
      target: 'chrome' as const,
      sessionId: 'sess-browser-wait',
      reason: 'login' as const,
      message: 'Please sign in to GitHub and click Resume.',
      url: 'https://github.com/login?secret=must-not-leak',
      createdAt: now,
      status: 'pending' as const,
    }
    const listSpy = spyOn(service, 'listPendingTakeovers').mockReturnValue([pending])
    const hasSpy = spyOn(service, 'hasPendingTakeover').mockImplementation(
      (sessionId) => sessionId === pending.sessionId,
    )

    expect(getSessionChatActivityState(pending.sessionId)).toBe('waiting')
    expect(listLiveSessionActivity()).toContainEqual({
      id: pending.sessionId,
      activityState: 'waiting',
    })
    const mobileRow = listMobileSessionActivity().find((row) => row.id === pending.sessionId)
    expect(mobileRow).toEqual({
      id: pending.sessionId,
      activityState: 'waiting',
      decision: 'browser_takeover',
      preview: 'Please sign in to GitHub and click Resume.',
      browserTakeover: {
        takeoverId: 'tk-login-1',
        reason: 'login',
      },
    })
    expect(JSON.stringify(mobileRow)).not.toContain('must-not-leak')

    // Clearing the pending takeover returns the session to idle.
    listSpy.mockReturnValue([])
    hasSpy.mockReturnValue(false)
    expect(getSessionChatActivityState(pending.sessionId)).toBe('idle')
    expect(listMobileSessionActivity().some((row) => row.id === pending.sessionId)).toBe(false)
  })
})

describe('persistent mobile completion projection', () => {
  test('runtime idle/finished clocks and old completed records never invent successful completion', () => {
    const rows = projectMobileSessionActivity([
      { id: 'stopped', activityState: 'idle', completedAt: now },
      { id: 'failed', activityState: 'failed', completedAt: now },
      { id: 'unknown', activityState: 'idle' },
    ], [{ id: 'old', state: 'completed' }], [], since)
    expect(rows.every(row => row.completedAt === undefined)).toBe(true)
    expect(rows.some(row => row.id === 'old')).toBe(false)
  })

  test('durable and scheduled evidence survives absent runtimes, deduplicates by session and honors live work', () => {
    const rows = projectMobileSessionActivity([
      { id: 'manual', activityState: 'idle', completedAt: 1 },
      { id: 'waiting', activityState: 'waiting', requestId: 'approval', preview: 'Real pending request' },
    ], [
      { id: 'manual', state: 'completed', completedAt },
      { id: 'closed', state: 'completed', completedAt },
      { id: 'waiting', state: 'completed', completedAt },
      { id: 'stopped', state: 'stopped', completedAt },
    ], [run('manual'), run('scheduled'), run('stopped'), run('failed', { status: 'failed' }), run('unknown-time', { completedAt: undefined }), run('timeout', { status: 'timeout' })], since)
    expect(rows.filter(row => row.completedAt).map(row => row.id).sort()).toEqual(['closed', 'manual', 'scheduled'])
    expect(rows.find(row => row.id === 'manual')?.completedAt).toBe(Date.parse(completedAt))
    expect(rows.filter(row => row.id === 'manual')).toHaveLength(1)
    expect(rows.find(row => row.id === 'waiting')).toEqual({ id: 'waiting', activityState: 'waiting', requestId: 'approval', preview: 'Real pending request' })
  })

  test('new failed scheduled result cannot inherit an earlier successful run on the same session', () => {
    expect(projectMobileSessionActivity([], [], [run('same'), run('same', { id: 'new-run', startedAt: '2026-10-24T11:00:00Z', status: 'failed' })], since)).toEqual([])
  })

  test('all scheduled pages are consumed before the final live snapshot, without cloning collaboration messages', async () => {
    const calls: string[] = []
    const rows = await loadMobileSessionActivity({
      now: () => now,
      runs: async options => {
        expect(options).toMatchObject({ summaryOnly: true, completedAfterMs: since, limit: 500 })
        calls.push(options?.cursor ?? 'first')
        return options?.cursor
          ? { runs: [run('second')], revisionToken: 'stable' }
          : { runs: [run('first')], nextCursor: 'next', revisionToken: 'stable' }
      },
      completions: async () => { calls.push('completion'); return [{ id: 'manual', state: 'completed', completedAt }] },
      live: () => { calls.push('live'); return [] },
    })
    expect(calls).toEqual(['first', 'next', 'completion', 'live'])
    expect(rows.map(row => row.id)).toEqual(['first', 'second', 'manual'])
  })

  test('a moving or stuck scheduled cursor fails explicitly instead of returning partial totals', async () => {
    for (const reset of [false, true]) {
      let reads = 0
      await expect(loadMobileSessionActivity({
        now: () => now, completions: async () => [], live: () => [],
        runs: async () => ({ runs: [], nextCursor: 'same', revisionToken: 'v1', ...(reset && ++reads > 1 ? { reset: true } : {}) }),
      })).rejects.toThrow(reset ? 'Scheduled history changed' : 'Scheduled history cursor did not advance')
    }
  })
})
