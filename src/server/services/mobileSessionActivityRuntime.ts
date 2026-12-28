import { listMobileSessionActivity } from '../ws/handler.js'
import { cronScheduler } from './cronScheduler.js'
import { getSessionCollaborationService } from './sessionCollaborationHost.js'
import { loadMobileSessionActivity } from './mobileSessionActivity.js'
import { sessionService } from './sessionService.js'
import { listTeamPlansAwaitingReview } from '../../utils/swarm/teamPlanStore.js'

/** Shared by the authenticated phone snapshot and background push delivery. */
export function getMobileSessionActivity() {
  return loadMobileSessionActivity({
    live: listMobileSessionActivity,
    completions: async () => (await getSessionCollaborationService()).listCompletionStates(),
    runs: options => cronScheduler.getRunsPage(options),
    teamReviews: async () => {
      const plans = await listTeamPlansAwaitingReview()
      const resolved = await Promise.allSettled(
        plans.map(async plan => (await sessionService.getSessionSummary(plan.sessionId))
          ? { sessionId: plan.sessionId, addition: !!plan.parentPlanId }
          : null),
      )
      return resolved.flatMap(result =>
        result.status === 'fulfilled' && result.value ? [result.value] : [],
      )
    },
  })
}
