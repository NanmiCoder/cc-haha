import { useShallow } from 'zustand/react/shallow'
import {
  decodeActiveTeamPlanDescriptor,
  encodeActiveTeamPlanDescriptor,
  isTeamRunning,
  type TeamRunningPlan,
} from '../lib/teamRunning'
import { useTeamPlanStore } from '../stores/teamPlanStore'
import { useTeamStore } from '../stores/teamStore'

function collectActivePlanDescriptors(
  bySession: Readonly<Record<string, { plan?: TeamRunningPlan | null } | undefined>>,
  sessionIds?: readonly string[],
): Record<string, string> {
  const result: Record<string, string> = {}
  const keys = sessionIds ?? Object.keys(bySession)
  for (const sessionId of keys) {
    const descriptor = encodeActiveTeamPlanDescriptor(bySession[sessionId]?.plan)
    if (descriptor !== null) {
      result[sessionId] = descriptor
    }
  }
  return result
}

/**
 * Sessions whose Agent Team is still working (see `isTeamRunning`).
 *
 * When `sessionIds` is provided (e.g. open tabs in `TabBar`), only those
 * sessions are watched so updates to closed tabs never re-render the caller.
 * When omitted (e.g. `Sidebar`), only active keys in the two team stores are
 * scanned (O(team sessions) instead of O(all sidebar sessions)).
 *
 * Two narrow selectors keep the returned id list referentially stable via
 * `useShallow`, so streaming tokens and roster polls that change nothing here
 * never re-render the caller (#1480).
 */
export function useTeamRunningSessionIds(sessionIds?: readonly string[]): string[] {
  const planActiveDescriptors = useTeamPlanStore(useShallow((state) =>
    collectActivePlanDescriptors(state.bySession, sessionIds)))
  return useTeamStore(useShallow((state) => {
    const keys = sessionIds ?? Array.from(new Set([
      ...Object.keys(planActiveDescriptors),
      ...Object.keys(state.workbenchesBySession),
    ])).sort()
    return keys.filter((sessionId) => {
      const plan = decodeActiveTeamPlanDescriptor(planActiveDescriptors[sessionId])
      const latest = state.workbenchesBySession[sessionId]?.snapshots.at(-1)
      return isTeamRunning(plan, latest)
    })
  }))
}
