import { describe, expect, it } from 'vitest'
import type { TeamMember, TeamWorkbenchSnapshot } from '../types/team'
import {
  areTeamMembersAllStopped,
  decodeActiveTeamPlanDescriptor,
  encodeActiveTeamPlanDescriptor,
  isAntigravitySwarmPaused,
  isAntigravitySwarmRunning,
  isTeamPlanActive,
  isTeamPlanTerminal,
  isTeamRunning,
} from './teamRunning'

const LEAD: TeamMember = { agentId: 'lead', role: 'Lead', status: 'idle', activity: 'idle' }

function snapshot(...members: TeamMember[]): Pick<TeamWorkbenchSnapshot, 'team'> {
  return {
    team: {
      name: 'review-team',
      leadAgentId: 'lead',
      leadSessionId: 'lead-session',
      createdAt: '2026-10-18T00:00:00.000Z',
      members: [LEAD, ...members],
    },
  }
}

const worker = (patch: Partial<TeamMember>): TeamMember => ({
  agentId: 'worker', role: 'Worker', status: 'running', activity: 'active', ...patch,
})

describe('isTeamPlanActive', () => {
  it.each(['launching', 'running'])('is true while the plan is %s', (state) => {
    expect(isTeamPlanActive({ state })).toBe(true)
  })

  it.each(['draft', 'review_pending', 'launch_failed', 'cancelled', 'interrupted'])(
    'is false once the plan is %s',
    (state) => {
      expect(isTeamPlanActive({ state })).toBe(false)
    },
  )

  it('is false without a plan', () => {
    expect(isTeamPlanActive(undefined)).toBe(false)
    expect(isTeamPlanActive(null)).toBe(false)
  })
})

describe('isTeamPlanTerminal and active plan descriptor encoding', () => {
  it.each(['cancelled', 'interrupted', 'launch_failed', 'completed'])('treats %s as terminal', (state) => {
    expect(isTeamPlanTerminal({ state })).toBe(true)
  })

  it.each(['draft', 'review_pending', 'launching', 'running'])('treats %s as non-terminal', (state) => {
    expect(isTeamPlanTerminal({ state })).toBe(false)
  })

  it('round-trips launching and running plans while ignoring inactive plans', () => {
    const launching = encodeActiveTeamPlanDescriptor({ state: 'launching', teamName: 'alpha', incarnationId: 'inc-2' })
    const running = encodeActiveTeamPlanDescriptor({ state: 'running', teamName: 'alpha', incarnationId: 'inc-2' })
    expect(launching).not.toBe(running)
    expect(decodeActiveTeamPlanDescriptor(launching)).toEqual({ state: 'launching', teamName: 'alpha', incarnationId: 'inc-2' })
    expect(decodeActiveTeamPlanDescriptor(running)).toEqual({ state: 'running', teamName: 'alpha', incarnationId: 'inc-2' })
    expect(encodeActiveTeamPlanDescriptor({ state: 'cancelled', teamName: 'alpha' })).toBeNull()
    expect(decodeActiveTeamPlanDescriptor(null)).toBeUndefined()
  })
})

describe('isTeamRunning (#1524)', () => {
  const running = { state: 'running' }

  it('is true while a teammate is mid-turn even though the lead is idle', () => {
    expect(isTeamRunning(running, snapshot(worker({})))).toBe(true)
  })

  it('stays true while a teammate is merely idle: the team is launched and can pick up work', () => {
    expect(isTeamRunning(running, snapshot(worker({ status: 'idle', activity: 'idle' })))).toBe(true)
  })

  it('is false after Stop paused the team: every member stopped', () => {
    expect(isTeamRunning(running, snapshot(worker({ status: 'idle', activity: 'stopped' })))).toBe(false)
  })

  it('is false when every member has exited', () => {
    expect(isTeamRunning(running, snapshot(worker({ activity: 'exited' })))).toBe(false)
    expect(isTeamRunning(running, snapshot(worker({ status: 'completed', activity: 'idle' })))).toBe(false)
  })

  it('is true when only some members are stopped', () => {
    const roster = snapshot(
      worker({ agentId: 'a', activity: 'stopped', status: 'idle' }),
      worker({ agentId: 'b', activity: 'active' }),
    )
    expect(isTeamRunning(running, roster)).toBe(true)
  })

  it('is false once the plan is no longer running, whatever the roster says', () => {
    expect(isTeamRunning({ state: 'cancelled' }, snapshot(worker({})))).toBe(false)
    expect(isTeamRunning(null, snapshot(worker({})))).toBe(false)
  })

  it('trusts the plan when no roster has loaded yet', () => {
    expect(isTeamRunning(running, undefined)).toBe(true)
  })

  it('is false when the matching team snapshot has a deletedAt tombstone even with only the lead in the roster', () => {
    const tombstone = { ...snapshot(), deletedAt: '2026-10-18T00:05:00.000Z' }
    expect(isTeamRunning({ state: 'running', teamName: 'review-team' }, tombstone)).toBe(false)
    expect(isTeamRunning(running, tombstone)).toBe(false)
  })

  it('does not let an older deleted team tombstone suppress a newer launching plan (different name or new incarnation)', () => {
    const oldTombstone = {
      team: { ...snapshot(worker({ status: 'idle', activity: 'stopped' })).team, incarnationId: 'inc-1' },
      deletedAt: '2026-10-18T00:05:00.000Z',
    }
    expect(isTeamRunning({ state: 'launching', teamName: 'next-team' }, oldTombstone)).toBe(true)
    expect(isTeamRunning({ state: 'launching', teamName: 'review-team', incarnationId: 'inc-2' }, oldTombstone)).toBe(true)
    expect(isTeamRunning({ state: 'running', teamName: 'review-team', incarnationId: 'inc-1' }, oldTombstone)).toBe(false)
  })
})

describe('areTeamMembersAllStopped', () => {
  it('ignores the lead and refuses to judge an empty roster', () => {
    expect(areTeamMembersAllStopped(snapshot().team)).toBe(false)
    expect(areTeamMembersAllStopped(undefined)).toBe(false)
  })
})

describe('Antigravity Swarm running and paused detection', () => {
  function swarmSnapshot(
    members: TeamMember[],
    deletedAt?: string,
  ): Pick<TeamWorkbenchSnapshot, 'team'> & { deletedAt?: string } {
    return {
      deletedAt,
      team: {
        name: 'agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a',
        leadAgentId: 'coordinator@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a',
        leadSessionId: 'lead-session',
        createdAt: '2026-11-27T00:00:00.000Z',
        members: [
          {
            agentId: 'coordinator@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a',
            name: 'coordinator',
            role: 'coordinator',
            status: 'idle',
            activity: 'idle',
          },
          ...members,
        ],
      },
    }
  }

  it('treats an Antigravity Swarm with a working worker as running even without a Claude team plan', () => {
    const snap = swarmSnapshot([worker({ agentId: 'worker@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a', status: 'running', activity: 'active' })])
    expect(isAntigravitySwarmRunning(snap)).toBe(true)
    expect(isAntigravitySwarmPaused(snap)).toBe(false)
    expect(isTeamRunning(null, snap)).toBe(true)
  })

  it('treats a paused Antigravity Swarm (all unfinished workers stopped) as paused and not running', () => {
    const snap = swarmSnapshot([
      worker({ agentId: 'worker@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a', status: 'idle', activity: 'stopped' }),
      worker({ agentId: 'done@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a', status: 'completed', activity: 'exited' }),
    ])
    expect(isAntigravitySwarmRunning(snap)).toBe(false)
    expect(isAntigravitySwarmPaused(snap)).toBe(true)
    expect(isTeamRunning(null, snap)).toBe(false)
  })

  it('does not treat a completed/exited or deleted Antigravity Swarm as running or paused', () => {
    const exited = swarmSnapshot([
      worker({ agentId: 'done@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a', status: 'completed', activity: 'exited' }),
    ])
    expect(isAntigravitySwarmRunning(exited)).toBe(false)
    expect(isAntigravitySwarmPaused(exited)).toBe(false)

    const deleted = swarmSnapshot(
      [worker({ agentId: 'worker@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a', status: 'running', activity: 'active' })],
      '2026-11-27T01:00:00.000Z',
    )
    expect(isAntigravitySwarmRunning(deleted)).toBe(false)
    expect(isAntigravitySwarmPaused(deleted)).toBe(false)
  })
})
