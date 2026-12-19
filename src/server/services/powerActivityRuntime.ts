import { hasSessionPowerActivity } from '../ws/handler.js'
import { migrationMaintenance } from '../migrationMaintenance.js'
import { hasSideQuestionPowerActivity } from '../api/sideQuestions.js'
import { hasPromptOptimizePowerActivity } from '../api/promptOptimize.js'
import { hasSessionCollaborationPowerActivity } from './sessionCollaborationHost.js'
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import type { TeamPlanRecord } from '../../shared/teamPlan.js'
import { readTeamPlan } from '../../utils/swarm/teamPlanStore.js'
import { getTeamsDir } from '../../utils/envUtils.js'
import { readTeamFileAsync } from '../../utils/swarm/teamHelpers.js'
import { cronScheduler } from './cronScheduler.js'
import { hasPendingTeamPowerWork } from './teamPlanRuntime.js'
import { teamPlanService } from './teamPlanService.js'
import { hasPowerActivityLeases } from './powerActivityLease.js'
import { powerActivityClock, type PowerActivitySnapshot } from './powerActivityClock.js'

let inFlightSnapshot: Promise<PowerActivitySnapshot> | null = null

async function readPowerTeamReviews(): Promise<TeamPlanRecord[]> {
  // The phone intentionally skips corrupt plans. Power management must not
  // interpret that forgiving presentation as proof there are no decisions.
  let names: string[]
  try { names = await readdir(getTeamsDir()) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    names = []
  }
  const plans = await Promise.all(names.map(async name => {
    const plan = await readTeamPlan(name)
    if (!plan || plan.state !== 'review_pending') return null
    const team = await readTeamFileAsync(name)
    if (!team) {
      throw new Error('Pending team review authority is unavailable')
    }
    if (team.leadSessionId !== plan.sessionId) return null
    const incarnationId = createHash('sha256')
      .update(JSON.stringify([team.name, team.leadSessionId ?? '', team.createdAt]))
      .digest('hex')
    return incarnationId === plan.incarnationId ? plan : null
  }))
  const latest = new Map<string, TeamPlanRecord>()
  for (const plan of plans) {
    if (!plan) continue
    const known = latest.get(plan.sessionId)
    if (!known || plan.updatedAt > known.updatedAt) latest.set(plan.sessionId, plan)
  }
  return [...latest.values()]
}

async function readPowerActivitySnapshot(before: number): Promise<PowerActivitySnapshot> {
  const [reviews, teamWork] = await Promise.all([
    readPowerTeamReviews(),
    hasPendingTeamPowerWork(),
  ])
  const busy = migrationMaintenance.isActive || reviews.length > 0 || teamWork || teamPlanService.hasActiveOperations()
    || cronScheduler.hasActiveWork() || hasSessionPowerActivity() || hasPowerActivityLeases()
    || hasSideQuestionPowerActivity() || hasPromptOptimizePowerActivity() || hasSessionCollaborationPowerActivity()
  const snapshot = powerActivityClock.read(busy)
  if (snapshot.revision !== before) snapshot.busy = true
  return snapshot
}

/** Read live authority last; any producer change during disk reads invalidates idle. */
export async function getPowerActivitySnapshot(): Promise<PowerActivitySnapshot> {
  const before = powerActivityClock.read(false).revision
  let pending = inFlightSnapshot
  if (!pending) {
    pending = readPowerActivitySnapshot(before).finally(() => {
      if (inFlightSnapshot === pending) inFlightSnapshot = null
    })
    inFlightSnapshot = pending
  }
  const snapshot = await pending
  if (snapshot.revision !== before || powerActivityClock.read(false).revision !== before) {
    return { ...snapshot, busy: true }
  }
  return { ...snapshot }
}
