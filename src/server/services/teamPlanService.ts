import { setTimeout as delay } from 'node:timers/promises'
import { ApiError } from '../middleware/errorHandler.js'
import { sessionService } from './sessionService.js'
import { z } from 'zod/v4'
import { canRecoverTeamPlan, TEAM_PLAN_OWNER_LOST, teamPlanRuntimeSchema, type TeamPlanAction, type TeamPlanIdentity, type TeamPlanRecord } from '../../shared/teamPlan.js'
import { approveTeamPlan, cancelTeamPlan, findTeamPlanForSession, mutateTeamPlan, readTeamPlan, replaceTeamPlan, TeamPlanError } from '../../utils/swarm/teamPlanStore.js'
import { resolvePresetProviderRuntime } from '../../utils/swarm/teamPlanPresetRuntime.js'
import { readTeamFile } from '../../utils/swarm/teamHelpers.js'
import { teamControlIdentity } from '../../utils/swarm/teamRuntimeControlStore.js'
import { getCanonicalTeamTaskListId, withTaskListLifecycleLock } from '../../utils/tasks.js'

const identitySchema = z.object({
  sessionId: z.string().min(1), planId: z.string().min(1), incarnationId: z.string().min(1), expectedRevision: z.number().int().positive(),
})
export const teamPlanActionSchema = identitySchema.extend({ requestId: z.string().min(1), feedback: z.string().optional() })
export const teamPlanPatchRequestSchema = identitySchema.extend({
  members: z.array(z.object({ id: z.string().min(1), agentType: z.string().min(1).optional(), runtime: teamPlanRuntimeSchema.optional() }).strict()).optional(),
  tasks: z.array(z.object({ id: z.string().min(1), ownerId: z.string().min(1) }).strict()).optional(),
}).strict()

export type TeamPlanRuntimeAdapter = {
  validate(plan: TeamPlanRecord): Promise<TeamPlanRecord>
  launch(plan: TeamPlanRecord): Promise<{ memberIds: Record<string, string> }>
  stop(planId: string): Promise<void>
  isRunning?(planId: string): boolean | Promise<boolean>
  /** Re-own an approved team whose owner was lost; its members restart on demand. */
  rehydrate?(plan: TeamPlanRecord): Promise<boolean>
  /** End the plan's team for good; with `unlessStarted`, only one no member joined. */
  end?(plan: TeamPlanRecord, options?: { unlessStarted?: boolean }): Promise<boolean>
  /** Take back a launch whose owner was lost, if it had not started any member. */
  reclaimUnstarted?(plan: TeamPlanRecord): Promise<boolean>
  notifyLeader?(plan: TeamPlanRecord, kind: TeamPlanLeaderNotice): Promise<void>
}
/** What the lead is told: `removed` is a cancel that also removed a team no member joined. */
export type TeamPlanLeaderNotice = 'approved' | 'returned' | 'cancelled' | 'removed' | 'ended'
const defaultRuntime: TeamPlanRuntimeAdapter = {
  isRunning: async id => (await import('./teamPlanRuntime.js')).isTeamPlanRuntimeActive(id),
  rehydrate: async plan => (await import('./teamPlanRuntime.js')).rehydrateTeamPlanRuntimesForSession(plan.sessionId),
  validate: async plan => (await import('./teamPlanRuntime.js')).validateTeamPlanRuntime(plan),
  launch: async plan => (await import('./teamPlanRuntime.js')).launchTeamPlanRuntime(plan),
  end: async (plan, options) => (await import('./teamPlanRuntime.js')).endTeamOfPlan(plan, options),
  reclaimUnstarted: async plan => (await import('./teamPlanRuntime.js')).reclaimUnstartedLaunch(plan),
  notifyLeader: async (plan, kind) => { await (await import('./teamPlanRuntime.js')).notifyTeamPlanLeader(plan, kind) },
  stop: async id => { await (await import('./teamPlanRuntime.js')).stopTeamPlanRuntime(id) },
}

async function assertTeamPlanSessionSupported(sessionId: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  const info = await sessionService.getSessionLaunchInfo(sessionId).catch(async error => {
    if (!(error instanceof ApiError) || error.code !== 'HISTORY_CHANGED') throw error
    // A live leader can rewrite its transcript while a plan is under review.
    // Retry this read once; do not repeat an edit/approval or infer a profile.
    await delay(10, undefined, { signal })
    const refreshed = await sessionService.getSessionLaunchInfo(sessionId)
    if (!refreshed?.agentProfile) throw error
    return refreshed
  })
  signal?.throwIfAborted()
  if (info?.agentProfile === 'lean') throw new TeamPlanError('Agent teams are unavailable in lean sessions', 400)
}

/** Only trusted HTTP/UI actions call approve; model tools import the draft store only. */
export class TeamPlanService {
  private launches = new Map<string, Promise<void>>()
  /** Approvals whose plan may already read `launching` before its launch is registered. */
  private approving = new Set<string>()
  private ending = new Set<string>()
  constructor(private runtime: TeamPlanRuntimeAdapter = defaultRuntime) {}
  hasActiveOperations(): boolean { return this.approving.size > 0 || this.launches.size > 0 }
  async getForSession(sessionId: string): Promise<TeamPlanRecord | null> {
    const plan = await findTeamPlanForSession(sessionId)
    if (!plan) return null
    const markLostOwner = async (state: 'launch_failed' | 'interrupted', reason: string) => {
      try {
        return await mutateTeamPlan(plan.teamName, { ...plan, expectedRevision: plan.revision }, current => ({
          ...current, state, launch: { ...current.launch, status: 'failed', error: reason },
        }))
      } catch (error) {
        if (!(error instanceof TeamPlanError) || error.status !== 409 || error.message !== 'Plan changed; refresh before continuing') throw error
        // A launch can finish while this GET is awaiting its lookup/recovery.
        // Return the validated newer snapshot; never replay the recovery write
        // against its new revision or weaken CAS for a human action.
        const current = await findTeamPlanForSession(sessionId)
        if (current && current.sessionId === plan.sessionId && current.teamName === plan.teamName && current.planId === plan.planId &&
            current.incarnationId === plan.incarnationId && current.revision > plan.revision) return current
        throw error
      }
    }
    // A server restart lost ownership of an unfinished launch. Never silently replay it.
    if (plan?.state === 'launching' && !this.launches.has(plan.planId) && !this.approving.has(plan.planId)) {
      // One that had started no member failed like any launch: the user can
      // approve it again. Otherwise work may have started.
      if (await this.runtime.reclaimUnstarted?.(plan).catch(() => false)) {
        return markLostOwner('launch_failed', 'Team startup stopped before any member started, because the app or its server stopped. Review the plan to start it again.')
      }
      return markLostOwner('interrupted', 'Launch ownership was lost. Work may have started and will not be replayed.')
    }
    if (plan?.state === 'running' && this.runtime.isRunning && !await this.runtime.isRunning(plan.planId)) {
      // A server or app restart lost the in-memory owner, not the team: members
      // keep their transcripts and resume when messaged.
      await this.runtime.rehydrate?.(plan).catch(() => false)
      // Restoring an archived launch can fail after the current one is owned.
      if (await this.runtime.isRunning(plan.planId)) return plan
      return markLostOwner('interrupted', TEAM_PLAN_OWNER_LOST)
    }
    return plan
  }
  async update(teamName: string, identity: TeamPlanIdentity, patch: { members?: Array<{ id: string; agentType?: string; runtime?: TeamPlanRecord['leaderRuntime'] }>; tasks?: Array<{ id: string; ownerId: string }> }, signal?: AbortSignal): Promise<TeamPlanRecord> {
    const current = await readTeamPlan(teamName)
    if (!current) throw new TeamPlanError('Plan not found', 404)
    await assertTeamPlanSessionSupported(current.sessionId, signal)
    for (const member of patch.members ?? []) if (!current.members.some(item => item.id === member.id)) throw new TeamPlanError('Unknown member', 400)
    for (const task of patch.tasks ?? []) if (!current.tasks.some(item => item.id === task.id)) throw new TeamPlanError('Unknown task', 400)
    const members = current.members.map(member => {
      const edit = patch.members?.find(item => item.id === member.id)
      if (!edit) return member
      const agentType = edit.agentType ?? member.agentType
      const snapshot = current.agentCatalog?.[agentType]
      if (!snapshot) throw new TeamPlanError('Agent preset is unavailable', 400)
      const presetChanged = agentType !== member.agentType
      const inheritedModel = member.runtime.providerId === current.leaderRuntime.providerId
        ? current.leaderRuntime.modelId : member.runtime.modelId
      const presetModel = snapshot.model && snapshot.model !== 'inherit' ? snapshot.model : inheritedModel
      const suggestedRuntime = resolvePresetProviderRuntime(snapshot)
        ?? { providerId: member.runtime.providerId, modelId: presetModel, ...(snapshot.effortLevel ? { effortLevel: snapshot.effortLevel } : {}) }
      return { ...member, agentType, agentSnapshot: structuredClone(snapshot),
        ...(presetChanged ? { suggestedRuntime } : {}),
        ...(presetChanged && !edit.runtime && member.runtimeSource !== 'human' ? { runtime: suggestedRuntime } : {}),
        ...(edit.runtime ? { runtime: edit.runtime, runtimeSource: 'human' } : {}),
      }
    })
    const tasks = current.tasks.map(task => ({ ...task, ...patch.tasks?.find(item => item.id === task.id) }))
    return replaceTeamPlan(teamName, identity, { members, tasks }, { preserveReview: true })
  }
  private start(plan: TeamPlanRecord): void {
    const operation = this.runtime.launch(plan).then(async result => {
      const current = await readTeamPlan(plan.teamName)
      if (!current || current.planId !== plan.planId || current.state !== 'launching') return
      await mutateTeamPlan(plan.teamName, { ...current, expectedRevision: current.revision }, item => ({ ...item, state: 'running', launch: { ...item.launch, status: 'running', memberIds: result.memberIds } }))
    }).catch(async error => {
      await this.runtime.stop(plan.planId).catch(() => {})
      const current = await readTeamPlan(plan.teamName)
      if (!current || current.planId !== plan.planId || current.state !== 'launching') return
      await mutateTeamPlan(plan.teamName, { ...current, expectedRevision: current.revision }, item => ({ ...item, state: error && typeof error === 'object' && 'executionStarted' in error && error.executionStarted === true ? 'interrupted' : 'launch_failed', launch: { ...item.launch, status: 'failed', error: error instanceof Error ? error.message : String(error) } }))
    }).finally(() => { this.launches.delete(plan.planId) })
    this.launches.set(plan.planId, operation)
    void operation.catch(() => {})
  }
  async approve(teamName: string, action: TeamPlanAction, options: { startLeader?: (sessionId: string) => Promise<void>; signal?: AbortSignal } = {}): Promise<TeamPlanRecord> {
    const current = await readTeamPlan(teamName)
    if (!current) throw new TeamPlanError('Plan not found', 404)
    await assertTeamPlanSessionSupported(current.sessionId, options.signal)
    // Idempotent replay still goes through store identity/incarnation checks.
    let validated = current
    if (current.approvedSnapshot?.requestId !== action.requestId) {
      if (current.planId !== action.planId || current.sessionId !== action.sessionId || current.incarnationId !== action.incarnationId || current.revision !== action.expectedRevision) throw new TeamPlanError('Plan changed; refresh before continuing')
      try { validated = await this.runtime.validate(current) }
      catch (error) { throw new TeamPlanError(error instanceof Error ? error.message : 'Team configuration is unavailable', 400) }
      // The launch needs a connected lead. After an app restart the lead's
      // process is gone until something starts it, and approving a reviewed
      // plan is that something: refusing left the plan unlaunchable.
      if (current.state === 'review_pending' && options.startLeader) {
        options.signal?.throwIfAborted()
        try { await options.startLeader(current.sessionId) }
        catch (error) { throw new TeamPlanError(`Team leader could not start: ${error instanceof Error ? error.message : String(error)}`) }
      }
    }
    // The approval commits `launching` before this call can register the
    // launch; a plan read in between must not take it for an orphaned launch.
    options.signal?.throwIfAborted()
    this.approving.add(current.planId)
    try {
      const result = await approveTeamPlan(teamName, action, action.requestId, validated)
      if (result.committed) this.start(result.plan)
      return result.plan
    } finally {
      this.approving.delete(current.planId)
    }
  }
  private async recover(teamName: string, action: TeamPlanAction): Promise<TeamPlanRecord> {
    const interrupted = await readTeamPlan(teamName)
    if (!interrupted || interrupted.planId !== action.planId || interrupted.sessionId !== action.sessionId || interrupted.incarnationId !== action.incarnationId || interrupted.revision !== action.expectedRevision) {
      throw new TeamPlanError('Plan changed; refresh before continuing')
    }
    if (!canRecoverTeamPlan(interrupted)) throw new TeamPlanError('This team cannot be recovered')
    const { recoverTeamPlanRuntime } = await import('./teamPlanRuntime.js')
    return recoverTeamPlanRuntime(interrupted, action)
  }

  private async end(teamName: string, action: TeamPlanAction): Promise<TeamPlanRecord> {
    if (this.ending.has(teamName)) throw new TeamPlanError('Plan changed; refresh before continuing')
    this.ending.add(teamName)
    try {
      const assertCanEnd = async () => {
        const current = await readTeamPlan(teamName)
        const roster = readTeamFile(teamName)
        if (!current || !roster || teamControlIdentity(roster).incarnationId !== action.incarnationId ||
            current.planId !== action.planId || current.sessionId !== action.sessionId || current.incarnationId !== action.incarnationId || current.revision !== action.expectedRevision) {
          throw new TeamPlanError('Plan changed; refresh before continuing')
        }
        if (current.state !== 'interrupted') throw new TeamPlanError('Only an interrupted team can be ended')
        return current
      }
      const current = await withTaskListLifecycleLock(getCanonicalTeamTaskListId(teamName), assertCanEnd)
      // Cleanup removes the plan on success. Leave it untouched until then so
      // a cleanup failure can be retried using the same action and revision.
      const ended = this.runtime === defaultRuntime
        ? await (await import('./teamPlanRuntime.js')).endTeamOfPlan(current, { assertCanEnd: async () => { await assertCanEnd() } })
        : await this.runtime.end?.(current)
      if (!ended) throw new TeamPlanError('Plan changed; refresh before continuing')
      const plan = { ...current, state: 'cancelled' as const, feedback: action.feedback, revision: current.revision + 1, updatedAt: Date.now() }
      try { await this.runtime.notifyLeader?.(plan, 'ended') } catch { /* The team is already gone. */ }
      return plan
    } finally {
      this.ending.delete(teamName)
    }
  }

  /** Cancel removes an unstarted team; End removes an interrupted team. */
  async action(teamName: string, kind: 'return' | 'cancel' | 'retry' | 'recover' | 'end', action: TeamPlanAction): Promise<TeamPlanRecord> {
    if (kind === 'recover') return this.recover(teamName, action)
    if (kind === 'end') return this.end(teamName, action)
    if (kind === 'retry') {
      const plan = await mutateTeamPlan(teamName, action, current => {
        if (current.state !== 'launch_failed') throw new TeamPlanError('Only failed launches can retry')
        return { ...current, state: 'review_pending', approvedSnapshot: undefined, launch: undefined }
      })
      return plan
    }
    if (kind === 'cancel') {
      const { plan, cancelledPlan, restoredParent } = await cancelTeamPlan(teamName, action, action.feedback)
      let notice: TeamPlanLeaderNotice = 'cancelled'
      await this.runtime.stop(cancelledPlan.planId)
      if (!restoredParent && await this.runtime.end?.(cancelledPlan, { unlessStarted: true })) notice = 'removed'
      try {
        await this.runtime.notifyLeader?.(cancelledPlan, notice)
      } catch (error) {
        if (notice === 'removed' || restoredParent) return plan
        return mutateTeamPlan(teamName, { ...plan, expectedRevision: plan.revision }, current => ({ ...current, controlDeliveryError: error instanceof Error ? error.message : String(error) }))
      }
      return plan
    }
    const plan = await mutateTeamPlan(teamName, action, current => {
      if (current.state !== 'draft' && current.state !== 'review_pending') throw new TeamPlanError('Only a pending plan can return to planning')
      return { ...current, state: 'draft', feedback: action.feedback }
    })
    try {
      await this.runtime.notifyLeader?.(plan, 'returned')
    } catch (error) {
      // The control transition already committed. Preserve the delivery failure
      // on the durable draft instead of inviting a duplicate control action.
      return mutateTeamPlan(teamName, { ...plan, expectedRevision: plan.revision }, current => ({ ...current, controlDeliveryError: error instanceof Error ? error.message : String(error) }))
    }
    return plan
  }
}
export const teamPlanService = new TeamPlanService()
