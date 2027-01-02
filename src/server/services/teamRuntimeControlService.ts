import { effectiveTeamRuntimePauseCause, hasUnconfirmedTeamStops, type TeamRuntimeControlAction, type TeamRuntimeControlIdentity, type TeamRuntimeControlRecord, type TeamRuntimeControlView, type TeamRuntimePauseCause } from '../../shared/teamRuntimeControl.js'
import { ensureTeamRuntimeControl, mutateTeamRuntimeControl, readTeamRuntimeControl, teamControlIdentity } from '../../utils/swarm/teamRuntimeControlStore.js'
import { TeamPlanError } from '../../utils/swarm/teamPlanStore.js'
import { mutateTeamFileAsync, readTeamFile } from '../../utils/swarm/teamHelpers.js'
import { getCanonicalTeamTaskListId, listTasks, withTaskListLifecycleLock, type Task } from '../../utils/tasks.js'
import { logForDebugging } from '../../utils/debug.js'
import { conversationService } from './conversationService.js'
import { clearObsoleteTeamCommands, getTeamRuntimeLaunches, holdTeamRuntimeLaunch, isReviewedTeamWorker, isTeamPlanRecoveryPending, rehydrateTeamPlanRuntimesForSession, recordTeamRuntimeMemberFailure, restoreReviewedTeamForResume, resumeTeamRuntimeMember, reviewedTeamMembersStopped, teamRuntimeOwnerId, validateTeamRuntimeMember, waitForTeamRuntimeLeadReady, type TeamLaunch, type WorkerRuntime } from './teamPlanRuntime.js'

type ControlledTeam = {
  name: string
  identity: TeamRuntimeControlIdentity
  createdAt: number
  owners: TeamLaunch[]
  control: TeamRuntimeControlRecord
}
const resumeOperations = new Map<string, Promise<TeamRuntimeControlView>>()

function readyFor(name: string, tasks: Task[]): boolean {
  const unfinished = new Set(tasks.filter(task => task.status !== 'completed').map(task => task.id))
  return tasks.some(task => task.owner === name && task.status !== 'completed' && task.blockedBy.every(id => !unfinished.has(id)))
}

const UNCONFIRMED_STOP_PHRASE = 'have not confirmed that they stopped'

function stopFailureMessage(): string {
  return `Some members ${UNCONFIRMED_STOP_PHRASE}. Pause again before editing or resuming.`
}

async function loadControlledTeam(
  name: string,
  identity: TeamRuntimeControlIdentity,
  { forResume = false, preferExistingControl = false } = {},
): Promise<ControlledTeam | null> {
  const team = readTeamFile(name)
  const actual = team && teamControlIdentity(team)
  if (!team || actual?.leadSessionId !== identity.leadSessionId || actual.incarnationId !== identity.incarnationId) throw new TeamPlanError('Team identity changed; refresh before continuing')
  if (!forResume) await rehydrateTeamPlanRuntimesForSession(identity.leadSessionId, { teamName: name, allowPartialArchives: true })
  const owners = forResume ? await restoreReviewedTeamForResume(team)
    : getTeamRuntimeLaunches(identity.leadSessionId, name).filter(owner => owner.running && owner.plan.incarnationId === identity.incarnationId)
  if (owners.length === 0) return null
  const current = preferExistingControl ? await readTeamRuntimeControl(name, identity) : null
  const control = current?.ownerId === teamRuntimeOwnerId
    ? current
    : await ensureTeamRuntimeControl(name, identity, teamRuntimeOwnerId)
  return { name, identity: { leadSessionId: identity.leadSessionId, incarnationId: identity.incarnationId }, createdAt: team.createdAt, owners, control }
}

function membersOf(team: ControlledTeam): Array<{ owner: TeamLaunch; worker: WorkerRuntime }> {
  return team.owners.flatMap(owner => [...owner.workers.values()].map(worker => ({ owner, worker })))
}

async function view(team: ControlledTeam): Promise<TeamRuntimeControlView> {
  const current = await readTeamRuntimeControl(team.name, team.identity)
  if (!current) throw new TeamPlanError('Team control is unavailable')
  const tasks = await listTasks(getCanonicalTeamTaskListId(team.name))
  const roster = readTeamFile(team.name)
  const actual = roster && teamControlIdentity(roster)
  if (!roster || actual?.incarnationId !== team.identity.incarnationId || actual.leadSessionId !== team.identity.leadSessionId) throw new TeamPlanError('Team identity changed')
  const owners = getTeamRuntimeLaunches(team.identity.leadSessionId, team.name).filter(owner => owner.plan.incarnationId === team.identity.incarnationId)
  const modelEditable = current.status === 'paused' && reviewedTeamMembersStopped(roster, owners)
  const workersBySession = new Map(membersOf(team).map(pair => [pair.worker.sessionId, pair]))
  let resumeEligibleCount = 0
  const members: TeamRuntimeControlView['members'] = roster.members.filter(entry => isReviewedTeamWorker(roster, entry)).map(entry => {
    const { agentId, name, sessionId, planMemberId } = entry
    const owned = sessionId && workersBySession.get(sessionId)
    if (!owned || owned.worker.member.name !== name || (planMemberId !== undefined && planMemberId !== owned.worker.member.id)) {
      return { agentId, name, sessionId, memberId: planMemberId, status: 'unavailable', modelEditable: false }
    }
    const { owner, worker } = owned
    const open = tasks.some(task => task.owner === name && task.status !== 'completed')
    const ready = readyFor(name, tasks)
    const alreadyAdmitted = (current.status === 'partial' || current.status === 'paused')
      && current.resume?.epoch === current.epoch && current.resume.startedSessionIds.includes(worker.sessionId)
    if (ready && !entry.isActive && !alreadyAdmitted) resumeEligibleCount++
    const error = current.memberErrors?.[worker.sessionId]
    return {
      agentId, name, sessionId, planId: owner.plan.planId, memberId: worker.member.id,
      status: error ? 'failed' : !open ? 'completed' : !ready ? 'waiting' : conversationService.hasSession(worker.sessionId) ? 'running' : 'paused',
      modelEditable: modelEditable && planMemberId === worker.member.id,
      ...(error ? { error } : {}),
    }
  })
  const pauseError = owners.find(owner => owner.controlError)?.controlError
  const incomplete = members.some(member => member.status === 'unavailable')
  const status = owners.some(owner => owner.pausePending) ? 'pausing'
    : pauseError || (incomplete && current.status !== 'pausing' && current.status !== 'resuming') ? 'partial' : current.status
  return {
    schemaVersion: 1, teamName: team.name, ...team.identity, revision: current.revision, epoch: current.epoch, status,
    updatedAt: current.updatedAt, ...((pauseError || current.error) ? { error: pauseError || current.error } : {}), members,
    resumeEligibleCount: incomplete ? 0 : resumeEligibleCount,
  }
}

export async function getTeamRuntimeControlView(name: string, identity: TeamRuntimeControlIdentity): Promise<TeamRuntimeControlView | null> {
  const team = await loadControlledTeam(name, identity, { preferExistingControl: true })
  return team ? view(team) : null
}

/** Align an already-held in-memory launch with the pause barrier that won. */
function adoptPauseBarrier(owners: Iterable<TeamLaunch>, cause: TeamRuntimePauseCause): void {
  for (const owner of owners) {
    owner.pauseCause = cause
    owner.pausedAt ??= Date.now()
    for (const worker of owner.workers.values()) {
      worker.stoppedByUser = cause === 'user'
      worker.stoppedBySystem = cause === 'system'
    }
  }
}

async function stopTeamMembers(team: ControlledTeam, clearBefore: number): Promise<Record<string, string>> {
  const errors: Record<string, string> = {}
  for (const { owner, worker } of membersOf(team)) {
    try {
      await worker.starting
      await conversationService.stopSessionAndWait(worker.sessionId, undefined, { requireExit: true })
      await clearObsoleteTeamCommands(team.name, [worker], clearBefore)
    } catch (error) {
      errors[worker.sessionId] = error instanceof Error ? error.message : String(error)
    }
    if (owner.stopped) continue
  }
  return errors
}

async function markTeamMembersInactive(team: ControlledTeam, unconfirmed: ReadonlySet<string> = new Set()): Promise<void> {
  await mutateTeamFileAsync(team.name, current => {
    if (teamControlIdentity(current).incarnationId !== team.identity.incarnationId) return
    const ids = new Set(membersOf(team).map(({ worker }) => worker.sessionId))
    return { ...current, members: current.members.map(member => {
      if (!member.sessionId || !ids.has(member.sessionId) || unconfirmed.has(member.sessionId)) return member
      const { autoRetry: _retry, ...entry } = member
      return { ...entry, isActive: false, ...(!conversationService.hasSession(member.sessionId) ? { terminated: true } : {}) }
    }) }
  })
}

/** The lead SDK channel is optional. Physical member exits determine paused. */
export async function pauseReviewedTeamsForParent(
  parentId: string,
  cause: TeamRuntimePauseCause = 'user',
  options: { alreadyHeld?: boolean; interruptResuming?: boolean; requestAutomaticResume?: boolean; throwOnError?: boolean } = {},
): Promise<void> {
  await rehydrateTeamPlanRuntimesForSession(parentId)
  const names = new Set(getTeamRuntimeLaunches(parentId).filter(owner => owner.running).map(owner => owner.plan.teamName))
  for (const name of names) {
    const roster = readTeamFile(name)
    if (!roster || roster.leadSessionId !== parentId) continue
    // Read resumability before taking the lifecycle lock. A resume's final
    // mutation can hold that lock; a runtime interruption arriving during it
    // still belongs to the resuming team and must not turn into a later pause.
    const earlyControl = cause === 'user' ? null
      : await readTeamRuntimeControl(name, teamControlIdentity(roster)).catch(() => null)
    const earlyResuming = cause !== 'user' && (earlyControl?.status === 'resuming'
      || getTeamRuntimeLaunches(parentId, name).some(owner => owner.controlResuming))
    if (earlyResuming && !options.interruptResuming) continue
    const team = await loadControlledTeam(name, teamControlIdentity(roster))
    if (!team) continue
    const resuming = earlyResuming || team.control.status === 'resuming' || team.owners.some(owner => owner.controlResuming)
    // A runtime interruption never cancels an authorized resume, whether the
    // durable record or only this owner has observed the resume yet. Migration
    // is the one caller allowed to fence it because the process is stopping.
    if (cause !== 'user' && resuming && !options.interruptResuming) continue
    const interruptingResume = cause !== 'user' && resuming && options.interruptResuming === true
    if (interruptingResume) {
      // A durable resuming record may have outlived the owner flag. Mark it
      // before taking the synchronous hold; the pause resets the flag again.
      for (const owner of team.owners) if (!owner.stopped) owner.controlResuming = true
    }
    // Only a user Stop may replace an existing pause barrier. A runtime
    // interruption must not downgrade a user Stop or an app-restart barrier.
    const existingCause = effectiveTeamRuntimePauseCause(team.control)
    if (cause !== 'user' && !interruptingResume && existingCause !== undefined) {
      // pauseLaunchesForLead may already have taken this call's in-memory hold
      // before the durable barrier was read. The durable barrier wins, so
      // align only that exact hold. A runtime interruption still stops any
      // member a paused team let run (for example a /compact command), while
      // preserving the winning barrier instead of downgrading its cause.
      const heldByThisCall = team.owners.filter(owner => !owner.stopped && options.alreadyHeld
        && owner.pausePending && owner.pauseCause === cause)
      adoptPauseBarrier(heldByThisCall, existingCause)
      let stopErrors: Record<string, string> | undefined
      try {
        const errors = await stopTeamMembers(team, Date.now())
        stopErrors = errors
        await markTeamMembersInactive(team, new Set(Object.keys(errors)))
        const failed = Object.keys(errors).length > 0
        const message = failed ? stopFailureMessage() : undefined
        if (failed) for (const owner of team.owners) owner.controlError = message
        let published = false
        await mutateTeamRuntimeControl(name, team.identity, current => {
          if (effectiveTeamRuntimePauseCause(current) !== existingCause) return undefined
          // A normal runtime interruption of an already-confirmed pause must
          // not rewrite (or bump) an unchanged control record. Only publish a
          // new failure or clear one that is still on record.
          if (!failed && !hasUnconfirmedTeamStops(current)) return undefined
          published = true
          return { ...current, memberErrors: failed ? errors : undefined, error: message }
        })
        if (published || !failed) for (const owner of team.owners) owner.controlError = message
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error)
        const message = stopErrors && Object.keys(stopErrors).length > 0
          ? `Could not confirm the team pause: some members ${UNCONFIRMED_STOP_PHRASE}. ${detail}. Pause again before editing or resuming.`
          : `Could not record the team pause outcome: ${detail}. Pause again before editing or resuming.`
        for (const owner of team.owners) owner.controlError = message
        // The first write can fail after a member refused to stop. Leave a
        // durable barrier for recovery instead of keeping the gate only in
        // memory. A concurrent writer that changed the winning barrier owns
        // the record now; the in-memory controlError still blocks this owner.
        await mutateTeamRuntimeControl(name, team.identity, current => {
          if (effectiveTeamRuntimePauseCause(current) !== existingCause) return undefined
          return {
            ...current, status: 'partial', pauseCause: existingCause, pauseBarrier: true,
            ...(stopErrors !== undefined ? { memberErrors: stopErrors } : {}), error: message,
          }
        }).catch(() => {})
        if (options.throwOnError) throw error
      } finally {
        for (const owner of heldByThisCall) owner.pausePending = false
      }
      if (options.requestAutomaticResume !== false && heldByThisCall.length > 0 && cause === 'system' && existingCause === 'system' && !team.owners.some(owner => owner.controlError)) {
        void requestAutomaticTeamResume(parentId, name)
      }
      continue
    }
    let held = false
    const ownedHolds: TeamLaunch[] = []
    for (const owner of team.owners) {
      if (owner.stopped) continue
      if (options.alreadyHeld) {
        // pauseLaunchesForLead and this durable pause are one Stop. Adopt only
        // that exact in-memory hold: a user Stop may have upgraded it during
        // the awaits above, and a second runtime interrupt must not duplicate
        // the same shutdown.
        if (owner.pausePending && owner.pauseCause === cause) {
          held = true
          ownedHolds.push(owner)
        }
        // A user Stop still owns the durable half even if its in-memory hold
        // was missing or carried an older cause. Re-establish that barrier
        // rather than skipping the write and leaving pausePending behind.
        else if (cause === 'user' && holdTeamRuntimeLaunch(owner, 'user')) {
          held = true
          ownedHolds.push(owner)
        }
        continue
      }
      if (holdTeamRuntimeLaunch(owner, cause, { interruptResuming: interruptingResume })) {
        held = true
        ownedHolds.push(owner)
      }
    }
    if (!held) continue
    const sequences = team.owners.map(owner => [owner, owner.controlSequence ?? 0] as const)
    const fresh = () => sequences.every(([owner, sequence]) => !owner.stopped && owner.controlSequence === sequence)
    const pausedAt = Math.max(...team.owners.map(owner => owner.pausedAt ?? Date.now()))
    let stopErrors: Record<string, string> | undefined
    try {
      let pauseWritten = false
      const stopping = await mutateTeamRuntimeControl(name, team.identity, current => {
        if (cause !== 'user' && !interruptingResume && effectiveTeamRuntimePauseCause(current) !== undefined) return undefined
        pauseWritten = true
        const epoch = current.epoch + 1
        // Migration may interrupt an in-flight resume. Keep its delivery
        // identity aligned to the new epoch so automatic recovery continues
        // that same attempt instead of sending its members another turn.
        const resume = interruptingResume && current.resume?.epoch === current.epoch
          ? { ...current.resume, epoch }
          : current.resume
        return {
          ...current, status: 'pausing', epoch, pausedAt, pauseCause: cause, pauseBarrier: true,
          memberErrors: undefined, error: undefined, ...(resume !== undefined ? { resume } : {}),
        }
      })
      // The callback runs under the lifecycle lock and only sets this flag when
      // it returns a transition for this call to write. Comparing against the
      // loaded snapshot's epoch would mistake a concurrent owner/pause for a
      // lost write and strand the record in pausing.
      const committed = pauseWritten && stopping.status === 'pausing' && stopping.pauseCause === cause
      if (!committed) {
        const winner = effectiveTeamRuntimePauseCause(stopping)
        // Another process persisted a barrier while this pause loaded. Put
        // that winning barrier in memory before dropping this attempt. This
        // is an upgrade of the hold already taken above, not a second pause
        // with a new control sequence; finally() releases its pending state.
        if (cause !== 'user' && winner !== undefined) adoptPauseBarrier(ownedHolds, winner)
        continue
      }
      const errors = await stopTeamMembers(team, pausedAt)
      stopErrors = errors
      if (!fresh()) continue
      await markTeamMembersInactive(team, new Set(Object.keys(errors)))
      const failedStops = Object.keys(errors).length > 0
      await mutateTeamRuntimeControl(name, { ...team.identity, expectedEpoch: stopping.epoch }, current => ({
        ...current, status: interruptingResume || failedStops ? 'partial' : 'paused',
        pauseBarrier: true,
        memberErrors: failedStops ? errors : undefined,
        // Keep the request and its aligned receipts across both outcomes. With
        // every member stopped, recovery re-admits only members whose sessions
        // are gone. An unconfirmed stop remains carried and cannot auto-retry
        // until the user pauses again and confirms the stop.
        error: failedStops ? 'Some members have not confirmed that they stopped. Pause again before editing models.'
          : interruptingResume ? 'The team resume was interrupted by a runtime interruption.' : undefined,
      }))
    } catch (error) {
      if (fresh()) {
        const detail = error instanceof Error ? error.message : String(error)
        const message = stopErrors && Object.keys(stopErrors).length > 0
          ? `Could not confirm the team pause: some members ${UNCONFIRMED_STOP_PHRASE}. ${detail}. Pause again before editing or resuming.`
          : `Could not confirm the team pause: ${detail}. Pause again before editing or resuming.`
        for (const owner of team.owners) owner.controlError = message
        // A transient storage failure must stay visible and retryable. Even
        // when this write also fails, the owner keeps its conservative gate.
        await mutateTeamRuntimeControl(name, team.identity, current => {
          const currentCause = effectiveTeamRuntimePauseCause(current)
          if (cause !== 'user' && currentCause !== undefined && currentCause !== cause) return undefined
          // Keep only a barrier that was already committed. A failed system
          // pause on a completed partial or a running record stays visibly
          // partial without turning its saved receipt into an unfinished one.
          // A user Stop still owns its barrier.
          const pauseCause = cause === 'user' ? 'user' : current.pauseCause
          const pauseBarrier = cause === 'user' || currentCause !== undefined
          return {
            ...current, status: 'partial', pauseBarrier, ...(pauseCause !== undefined ? { pauseCause } : {}),
            ...(stopErrors !== undefined ? { memberErrors: stopErrors } : {}), error: message,
          }
        }).catch(() => {})
      }
      if (options.throwOnError && fresh()) throw error
    } finally {
      if (fresh()) {
        for (const owner of team.owners) owner.pausePending = false
        // The lead may already have started while this pause was stopping
        // members. Reconcile only after the control state and memory gate are
        // both settled; a later lead start is the other wake-up edge.
        if (options.requestAutomaticResume !== false && cause === 'system') void requestAutomaticTeamResume(parentId, name)
      }
    }
  }
}

export function resumeReviewedTeam(
  name: string,
  action: TeamRuntimeControlAction,
  startLeader: (sessionId: string) => Promise<void>,
  options: { preserveRetryBudget?: boolean; automatic?: boolean } = {},
): Promise<TeamRuntimeControlView> {
  const key = JSON.stringify([name, action.leadSessionId, action.incarnationId, action.requestId])
  const existing = resumeOperations.get(key)
  if (existing) return existing
  const operation = resumeOnce(name, action, startLeader, options)
  resumeOperations.set(key, operation)
  void operation.finally(() => { if (resumeOperations.get(key) === operation) resumeOperations.delete(key) }).catch(() => {})
  return operation
}

async function resumeOnce(name: string, action: TeamRuntimeControlAction, startLeader: (sessionId: string) => Promise<void>, options: { preserveRetryBudget?: boolean; automatic?: boolean } = {}): Promise<TeamRuntimeControlView> {
  const listId = getCanonicalTeamTaskListId(name)
  const { team, tasks } = await withTaskListLifecycleLock(listId, async () => {
    const tasks = await listTasks(listId, { strict: true }).catch(error => {
      logForDebugging(`[TeamRuntimeControl] Could not read tasks for ${name}: ${error}`, { level: 'warn' })
      throw new TeamPlanError('Could not load team tasks. Try again.', 503)
    })
    const team = await loadControlledTeam(name, action, { forResume: true })
    return { team, tasks }
  })
  if (!team) throw new TeamPlanError('No reviewed process team can resume here', 404)
  const previous = team.control
  const replay = previous.resume?.requestId === action.requestId
  if (replay && previous.resume?.epoch !== previous.epoch) throw new TeamPlanError('That resume intent was superseded by a pause')
  if (replay && previous.status === 'running') return view(team)
  if (!replay && previous.revision !== action.expectedRevision) throw new TeamPlanError('Team control changed; refresh before resuming')
  const pauseError = team.owners.find(owner => owner.controlError)?.controlError
  if (pauseError) throw new TeamPlanError(pauseError)
  if (hasUnconfirmedTeamStops(previous)) throw new TeamPlanError('Some members have not confirmed that they stopped. Pause again before editing or resuming.')
  if (!['paused', 'partial'].includes(previous.status) || team.owners.some(owner => owner.pausePending || owner.controlResuming)) throw new TeamPlanError('Wait for the team to finish stopping before resuming')
  const roster = readTeamFile(name)
  const liveResume = previous.resume?.epoch === previous.epoch && (previous.status === 'partial' || previous.status === 'paused')
  const continuation = replay || liveResume
  const previousKey = previous.resume && JSON.stringify([action.incarnationId, previous.epoch, previous.resume.requestId])
  // A page reload may create a different HTTP request ID for the same visible
  // partial retry. Keep its durable admission and any delivered receipt still
  // held by this owner, instead of charging those members a second turn.
  // A delivery receipt only suppresses another turn while the process that
  // accepted it is still alive. After a restart or a forced migration stop,
  // a dead session with unfinished ready work must be restarted and continued
  // once; its old receipt is replaced below when that delivery settles.
  const liveDelivery = (sessionId: string) => conversationService.hasSession(sessionId)
  const carried = continuation ? new Set([
    ...previous.resume!.startedSessionIds,
    ...membersOf(team).filter(({ worker }) => worker.explicitResumeKey === previousKey).map(({ worker }) => worker.sessionId),
  ].filter(liveDelivery)) : new Set<string>()
  const candidates = membersOf(team).filter(({ worker }) => {
    if (carried.has(worker.sessionId) || worker.starting || !readyFor(worker.member.name, tasks)) return false
    const entry = roster?.members.find(member => member.sessionId === worker.sessionId)
    // A missing process is recoverable even if its roster entry still says
    // active. A live process mid-turn must finish before another turn.
    return !(liveDelivery(worker.sessionId) && (entry?.isActive === true || worker.turnInFlight === true))
  })
  const at = continuation ? previous.resume!.createdAt : Date.now()
  const eligible = [...new Set([...(continuation ? previous.resume!.eligibleSessionIds : []), ...candidates.map(({ worker }) => worker.sessionId)])]
  // Capture ownership before the first await that reserves this intent.
  // A Stop during that write must not be mistaken for our starting epoch.
  const sequences = team.owners.map(owner => [owner, owner.controlSequence ?? 0] as const)
  const fresh = () => sequences.every(([owner, sequence]) => !owner.stopped && (owner.controlSequence ?? 0) === sequence && !owner.pausePending)
  // Publish the in-memory resume fence before the first durable write. Runtime
  // interruptions consult it synchronously (including while stopping child
  // processes), so a record already visible as resuming must never look idle.
  for (const owner of team.owners) owner.controlResuming = true
  let begun: TeamRuntimeControlRecord
  try {
    begun = await mutateTeamRuntimeControl(name, { ...team.identity, expectedRevision: previous.revision }, async current => {
      if (!fresh() || isTeamPlanRecoveryPending({ teamName: name, incarnationId: action.incarnationId }) ||
          getTeamRuntimeLaunches(action.leadSessionId, name).some(owner => owner.running && owner.plan.incarnationId === action.incarnationId && !team.owners.includes(owner))) {
        throw new TeamPlanError('Team changed during recovery; refresh before resuming')
      }
      await clearObsoleteTeamCommands(name, membersOf(team).map(({ worker }) => worker), current.pausedAt ?? current.updatedAt)
      if (!fresh()) throw new TeamPlanError('Team control changed; the newer pause takes precedence')
      // Keep the pause cause until this resume actually finishes. A timeout or
      // rejection must not erase a system pause's retry eligibility (or a user
      // Stop's barrier) merely because an attempt was started.
      return {
        ...current, status: 'resuming', epoch: continuation ? current.epoch : current.epoch + 1, error: undefined,
        pauseBarrier: true,
        resume: { ...current.resume, requestId: action.requestId, epoch: continuation ? current.epoch : current.epoch + 1, createdAt: at, eligibleSessionIds: eligible, startedSessionIds: [...carried] },
      }
    })
  } catch (error) {
    if (fresh()) for (const owner of team.owners) owner.controlResuming = false
    throw error
  }
  const resumeKey = JSON.stringify([action.incarnationId, begun.epoch, action.requestId])
  const delivered = new Set([...begun.resume!.startedSessionIds, ...membersOf(team).filter(({ worker }) => worker.explicitResumeKey === resumeKey).map(({ worker }) => worker.sessionId)].filter(liveDelivery))
  if (!fresh()) throw new TeamPlanError('Team control changed; the newer pause takes precedence')
  const errors: Record<string, string> = {}
  try {
    for (const { worker } of candidates) {
      if (delivered.has(worker.sessionId)) continue
      try { await validateTeamRuntimeMember(worker) }
      catch (error) { errors[worker.sessionId] = error instanceof Error ? error.message : String(error) }
    }
    if (!fresh()) throw new TeamPlanError('Team control changed before leader startup')
    await startLeader(action.leadSessionId)
    await waitForTeamRuntimeLeadReady(action.leadSessionId)
    if (!fresh()) throw new TeamPlanError('Team control changed during leader startup')
    const request = { subtype: 'team_runtime_resume', team_name: name, created_at: team.createdAt, incarnation_id: action.incarnationId, epoch: begun.epoch, request_id: action.requestId }
    const ack = await conversationService.requestControl(action.leadSessionId, request, 30_000, undefined, fresh, async () => {
      const current = await readTeamRuntimeControl(name, team.identity)
      return fresh() && current?.status === 'resuming' && current.epoch === begun.epoch && current.resume?.requestId === action.requestId
    })
    if (!fresh() || ack.team_name !== name || ack.incarnation_id !== action.incarnationId || ack.epoch !== begun.epoch || ack.request_id !== action.requestId) throw new TeamPlanError('The leader did not confirm this team resume intent')
    for (const owner of team.owners) {
      owner.pausedAt = undefined
      owner.resumeAllowedAt = undefined
      owner.explicitResumeAt = at
      owner.explicitResumeKey = resumeKey
      owner.preserveResumeBudget = options.preserveRetryBudget === true
      owner.automaticResume = options.automatic === true
      for (const worker of owner.workers.values()) {
        if (delivered.has(worker.sessionId)) {
          worker.explicitResumeKey = resumeKey
          worker.explicitResumeDeliveredAt = at
        } else worker.controlHoldAt = at
      }
    }
    for (const { owner, worker } of candidates) {
      if (!eligible.includes(worker.sessionId) || delivered.has(worker.sessionId)) continue
      if (!fresh()) throw new TeamPlanError('Team control changed during resume')
      try {
        if (errors[worker.sessionId]) throw new Error(errors[worker.sessionId])
        const sent = await resumeTeamRuntimeMember(owner, worker, fresh, { preserveRetryBudget: options.preserveRetryBudget === true, automatic: options.automatic === true })
        if (sent) {
          delivered.add(worker.sessionId)
          await mutateTeamRuntimeControl(name, { ...team.identity, expectedEpoch: begun.epoch }, current => ({ ...current, resume: { ...current.resume!, startedSessionIds: [...new Set([...current.resume!.startedSessionIds, worker.sessionId])] } }))
        }
      } catch (error) {
        if (!fresh()) throw new TeamPlanError('Team control changed during member startup')
        // The message reached this process already. Keep it active and retry
        // only the durable receipt below, never the paid/model turn itself.
        if (worker.explicitResumeKey === resumeKey && liveDelivery(worker.sessionId)) { delivered.add(worker.sessionId); continue }
        errors[worker.sessionId] = error instanceof Error ? error.message : String(error)
        await recordTeamRuntimeMemberFailure(owner, worker, errors[worker.sessionId]!)
      }
    }
    await mutateTeamRuntimeControl(name, { ...team.identity, expectedEpoch: begun.epoch }, current => {
      // A Stop may have arrived after the leader acknowledged but before this
      // completion write. Do not publish running or erase its user barrier.
      if (!fresh()) return undefined
      // Reaching the final write means the leader confirmed the intent and
      // every eligible member was handled. Member-level validation failures
      // are visible as partial, but must not make every later lead start retry
      // the same permanent error automatically.
      const { pauseCause: _pauseCause, ...rest } = current
      return {
        ...rest, status: Object.keys(errors).length ? 'partial' : 'running', pauseBarrier: false,
        memberErrors: errors,
        resume: { ...current.resume!, startedSessionIds: [...new Set([...current.resume!.startedSessionIds, ...delivered])] },
        error: Object.keys(errors).length ? 'Some members could not resume. Their conversations are kept; retry this resume or pause to edit their models.' : undefined,
      }
    })
    if (!fresh()) throw new TeamPlanError('Team control changed; the newer pause takes precedence')
    // Only this still-owning attempt may release the in-memory barrier. A
    // Stop that arrived during the completion write already replaced it.
    for (const owner of team.owners) owner.pauseCause = undefined
  } catch (error) {
    if (!fresh()) throw new TeamPlanError('Team control changed; the newer pause takes precedence')
    await mutateTeamRuntimeControl(name, { ...team.identity, expectedEpoch: begun.epoch }, current => ({
      ...current, status: 'partial', pauseBarrier: true, error: error instanceof Error ? error.message : String(error),
    }))
    // The attempt failed before completion. Keep pauseCause so a system pause
    // can retry (and a user pause stays protected) until the protocol finishes.
  } finally {
    if (fresh()) for (const owner of team.owners) owner.controlResuming = false
  }
  return view(team)
}


const autoResumeQueues = new Map<string, Promise<void>>()

/**
 * Reconcile a runtime-owned pause only after both facts exist: the pause has
 * finished writing its control state, and the lead process is available.
 * Callers report those facts; the queue supplies ordering and never polls.
 */
async function autoResumeSystemPausedTeam(parentId: string, name: string): Promise<void> {
  const owners = getTeamRuntimeLaunches(parentId, name).filter(owner => owner.running)
  if (owners.length === 0) return
  const roster = readTeamFile(name)
  if (!roster || roster.leadSessionId !== parentId) return
  const identity = teamControlIdentity(roster)
  if (owners.some(owner => owner.plan.incarnationId !== identity.incarnationId)) return
  const control = await readTeamRuntimeControl(name, identity).catch(() => null)
  if (!control || control.pauseCause !== 'system') return
  // An unconfirmed stop must never wake a member that may still be alive.
  if (hasUnconfirmedTeamStops(control)) return
  // A clean pause can auto-resume. A partial pause that never finished stopping
  // its members must stay visible for an explicit pause; only an unfinished
  // resume attempt (identified by its durable receipt at this epoch) retries.
  const unfinishedResume = control.status === 'partial' && control.resume?.epoch === control.epoch
  if (control.status !== 'paused' && !unfinishedResume) return
  if (owners.some(owner => owner.pausePending || owner.controlResuming || (owner.pauseCause !== undefined && owner.pauseCause !== 'system'))) return
  if (!conversationService.hasSession(parentId)) return
  // Reuse the receipt of an unfinished attempt. A retry after a leader timeout
  // or a lost member receipt must refer to the same delivery, never bill the
  // same member turn again under a fresh random request ID.
  const requestId = control.resume?.epoch === control.epoch
    ? control.resume.requestId
    : `auto-resume-${identity.incarnationId}-${control.epoch}`
  try {
    await resumeReviewedTeam(name, {
      leadSessionId: parentId,
      incarnationId: identity.incarnationId,
      expectedRevision: control.revision,
      requestId,
    }, async () => {}, { preserveRetryBudget: true, automatic: true })
  } catch (error) {
    // Leave partial/error and pauseCause in place. A later lead start may try
    // again; this failure does not schedule a tight retry of its own.
    logForDebugging(`[TeamRuntimeControl] Auto-resume failed for ${name}: ${error}`, { level: 'warn' })
  }
}

/**
 * Request automatic recovery for system-paused teams. Pause settlement and
 * lead startup both call this. Requests are serialized per team so a lead
 * that started while pausing is still reconciled after the pause commits.
 */
export function autoResumeQueueSizeForTests(): number {
  return autoResumeQueues.size
}

export function requestAutomaticTeamResume(parentId: string, teamName?: string): Promise<void> {
  const names = teamName ? [teamName] : [...new Set(getTeamRuntimeLaunches(parentId)
    .filter(owner => owner.running && owner.pauseCause === 'system')
    .map(owner => owner.plan.teamName))]
  const requests = names.map(name => {
    const key = JSON.stringify([parentId, name])
    const previous = autoResumeQueues.get(key) ?? Promise.resolve()
    const next = previous.catch(() => {})
      .then(() => autoResumeSystemPausedTeam(parentId, name))
      .catch(error => console.error(`[TeamRuntimeControl] cannot reconcile auto-resume for ${name}`, error))
    const settled = next.finally(() => { if (autoResumeQueues.get(key) === settled) autoResumeQueues.delete(key) })
    autoResumeQueues.set(key, settled)
    return settled
  })
  return Promise.all(requests).then(() => {})
}
