import { create } from 'zustand'
import { ApiError } from '@/api/client'
import { teamPlansApi, type TeamPlanAction, type TeamPlanEdits } from '@/api/teamPlans'
import type { TeamPlanRecord } from '../../../src/shared/teamPlan'

export type TeamPlanDraft = TeamPlanEdits & { planId: string; revision: number; dirty: boolean; baseline: TeamPlanEdits }
export type TeamPlanEntry = {
  plan: TeamPlanRecord | null
  draft?: TeamPlanDraft
  loading: boolean
  busy: boolean
  error: string | null
  recoveryError?: 'unavailable' | 'retry'
  conflict: boolean
}
const EMPTY: TeamPlanEntry = { plan: null, loading: false, busy: false, error: null, conflict: false }
const reads = new Map<string, Promise<void>>()
// Separate read and write epochs: a forced refresh (e.g. `team_deleted` or WS
// reconnect) must supersede older polls without invalidating an in-flight
// `save`/`act` or stranding `entry.busy = true`.
const readEpochs = new Map<string, number>()
const writeEpochs = new Map<string, number>()
const actionRequests = new Map<string, string>()
let storeEpoch = 0
const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T

function draftFor(plan: TeamPlanRecord): TeamPlanDraft {
  return { planId: plan.planId, revision: plan.revision, members: clone(plan.members), tasks: clone(plan.tasks), baseline: { members: clone(plan.members), tasks: clone(plan.tasks) }, dirty: false }
}

function reconcile(entry: TeamPlanEntry, plan: TeamPlanRecord | null): TeamPlanEntry {
  const draft = entry.draft
  const changed = !!draft && (!plan || plan.planId !== draft.planId || plan.revision !== draft.revision)
  return {
    ...entry, plan, loading: false,
    recoveryError: plan?.planId === entry.plan?.planId && plan?.revision === entry.plan?.revision ? entry.recoveryError : undefined,
    draft: changed && !draft.dirty ? (plan ? draftFor(plan) : undefined) : draft,
    conflict: changed && !!draft?.dirty,
  }
}

type TeamPlanState = {
  bySession: Record<string, TeamPlanEntry>
  refresh: (sessionId: string, options?: { force?: boolean }) => Promise<void>
  beginEdit: (sessionId: string) => void
  edit: (sessionId: string, edits: Partial<TeamPlanEdits>) => void
  discard: (sessionId: string) => void
  reapply: (sessionId: string) => void
  save: (sessionId: string) => Promise<boolean>
  act: (sessionId: string, action: TeamPlanAction, feedback?: string) => Promise<boolean>
  clearSession: (sessionId: string) => void
  reset: () => void
}

/**
 * The team of a session that still needs explicit recovery or cleanup.
 */
export const interruptedTeamNameOf = (sessionId: string | null | undefined) => (state: TeamPlanState): string | undefined => {
  const plan = sessionId ? state.bySession[sessionId]?.plan : null
  return plan?.state === 'interrupted' ? plan.teamName : undefined
}

export const useTeamPlanStore = create<TeamPlanState>((set, get) => {
  const update = (id: string, fn: (entry: TeamPlanEntry) => TeamPlanEntry) => set(state => ({
    bySession: { ...state.bySession, [id]: fn(state.bySession[id] ?? EMPTY) },
  }))
  const fail = async (id: string, error: unknown, generation: number, writeEpoch: number, action?: TeamPlanAction) => {
    if (generation !== storeEpoch || writeEpochs.get(id) !== writeEpoch) return
    const recoveryError = action !== 'recover' ? undefined : error instanceof ApiError && error.status === 422 ? 'unavailable' : 'retry'
    update(id, entry => ({
      ...entry,
      busy: false,
      loading: false,
      recoveryError,
      error: recoveryError ? null : error instanceof Error ? error.message : String(error),
    }))
    if (error instanceof ApiError && error.status === 409) {
      await reads.get(id)
      if (generation !== storeEpoch || writeEpochs.get(id) !== writeEpoch) return
      await get().refresh(id)
    }
  }
  return {
    bySession: {},
    refresh: (id, options) => {
      const pending = reads.get(id)
      if (pending && !options?.force) return pending
      if (options?.force) {
        readEpochs.set(id, (readEpochs.get(id) ?? 0) + 1)
        reads.delete(id)
      }
      const generation = storeEpoch
      const readEpoch = readEpochs.get(id) ?? 0
      update(id, entry => ({ ...entry, loading: true }))
      let request: Promise<void> | undefined
      let settled = false
      request = (async () => {
        try {
          const { plan } = await teamPlansApi.get(id)
          if (generation !== storeEpoch || readEpoch !== (readEpochs.get(id) ?? 0)) return
          update(id, entry => reconcile(entry, plan))
        } catch (error) {
          if (generation !== storeEpoch || readEpoch !== (readEpochs.get(id) ?? 0)) return
          update(id, entry => ({ ...entry, loading: false, error: error instanceof Error ? error.message : String(error) }))
        } finally {
          settled = true
          if (request && reads.get(id) === request) reads.delete(id)
        }
      })()
      if (!settled) reads.set(id, request)
      return request
    },
    beginEdit: id => update(id, entry => ({ ...entry, draft: entry.draft ?? (entry.plan ? draftFor(entry.plan) : undefined) })),
    edit: (id, edits) => update(id, entry => entry.draft
      ? { ...entry, draft: { ...entry.draft, ...clone(edits), dirty: true }, error: null }
      : entry),
    discard: id => update(id, entry => ({ ...entry, draft: entry.plan ? draftFor(entry.plan) : undefined, conflict: false, error: null })),
    reapply: id => update(id, entry => {
      if (!entry.plan || !entry.draft || entry.plan.planId !== entry.draft.planId) return entry
      const previous = entry.draft
      return {
        ...entry, conflict: false, error: null,
        draft: {
          ...draftFor(entry.plan), dirty: true,
          members: entry.plan.members.map(member => {
            const old = previous.members.find(row => row.id === member.id)
            const baseline = previous.baseline.members.find(row => row.id === member.id)
            if (!old || !baseline) return member
            return {
              ...member,
              ...(old.agentType !== baseline.agentType ? { agentType: old.agentType } : {}),
              ...(JSON.stringify(old.runtime) !== JSON.stringify(baseline.runtime) ? { runtime: old.runtime } : {}),
            }
          }),
          tasks: entry.plan.tasks.map(task => {
            const old = previous.tasks.find(row => row.id === task.id)
            const baseline = previous.baseline.tasks.find(row => row.id === task.id)
            return old && baseline && old.ownerId !== baseline.ownerId ? { ...task, ownerId: old.ownerId } : task
          }),
        },
      }
    }),
    save: async id => {
      const entry = get().bySession[id]
      if (!entry?.plan || !entry.draft || entry.busy || entry.conflict) return false
      if (!entry.draft.dirty) return true
      const generation = storeEpoch
      const writeEpoch = (writeEpochs.get(id) ?? 0) + 1
      writeEpochs.set(id, writeEpoch)
      readEpochs.set(id, (readEpochs.get(id) ?? 0) + 1)
      update(id, current => ({ ...current, busy: true, error: null }))
      try {
        const { plan } = await teamPlansApi.save(entry.plan, { members: entry.draft.members, tasks: entry.draft.tasks })
        if (generation !== storeEpoch || writeEpochs.get(id) !== writeEpoch) return false
        // Polls started during this mutation may still carry the previous revision.
        readEpochs.set(id, (readEpochs.get(id) ?? 0) + 1)
        update(id, current => ({ ...current, plan, draft: draftFor(plan), conflict: false, busy: false, loading: false }))
        return true
      } catch (error) {
        await fail(id, error, generation, writeEpoch)
        return false
      }
    },
    act: async (id, action, feedback) => {
      let entry = get().bySession[id]
      if (!entry?.plan || entry.busy || entry.conflict) return false
      if ((action === 'approve' || action === 'retry') && entry.draft?.dirty) {
        if (!await get().save(id)) return false
        entry = get().bySession[id]
      }
      if (!entry?.plan) return false
      const plan = entry.plan
      const key = `${id}:${plan.planId}:${plan.revision}:${action}`
      const requestId = actionRequests.get(key) ?? crypto.randomUUID()
      actionRequests.set(key, requestId)
      const generation = storeEpoch
      const writeEpoch = (writeEpochs.get(id) ?? 0) + 1
      writeEpochs.set(id, writeEpoch)
      readEpochs.set(id, (readEpochs.get(id) ?? 0) + 1)
      update(id, current => ({ ...current, busy: true, error: null, recoveryError: undefined }))
      try {
        const { plan: next } = await teamPlansApi.act(plan, action, requestId, feedback)
        if (generation !== storeEpoch || writeEpochs.get(id) !== writeEpoch) return false
        actionRequests.delete(key)
        readEpochs.set(id, (readEpochs.get(id) ?? 0) + 1)
        update(id, current => ({ ...current, plan: next, draft: draftFor(next), busy: false, loading: false, conflict: false }))
        return true
      } catch (error) {
        await fail(id, error, generation, writeEpoch, action)
        return false
      }
    },
    clearSession: (id) => {
      readEpochs.set(id, (readEpochs.get(id) ?? 0) + 1)
      writeEpochs.set(id, (writeEpochs.get(id) ?? 0) + 1)
      reads.delete(id)
      const prefix = `${id}:`
      for (const key of actionRequests.keys()) {
        if (key.startsWith(prefix)) actionRequests.delete(key)
      }
      set(state => {
        if (!(id in state.bySession)) return state
        const { [id]: _, ...bySession } = state.bySession
        return { bySession }
      })
    },
    reset: () => {
      storeEpoch += 1
      reads.clear()
      readEpochs.clear()
      writeEpochs.clear()
      actionRequests.clear()
      set({ bySession: {} })
    },
  }
})
