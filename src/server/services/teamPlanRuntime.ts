import { createHash, randomUUID } from 'node:crypto'
import { migrationMaintenance } from '../migrationMaintenance.js'
import { readdirSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { isValidTeamMemberName, teamPlanRecordSchema, type TeamPlanAction, type TeamPlanRecord, type TeamPlanMember, type TeamPlanTask } from '../../shared/teamPlan.js'
import { conversationService } from './conversationService.js'
import { sessionService } from './sessionService.js'
import type { TeamPlanLeaderNotice } from './teamPlanService.js'
import { teamLaunchFailedNotice, teamLaunchedNotice, teamPlanNotice, teamStoppedNotice } from '../../utils/swarm/teamLeadNotice.js'
import { ProviderService } from './providerService.js'
import { CLAUDE_OFFICIAL_PROVIDER_ID } from '../types/provider.js'
import { normalizeExplicitClaudeOfficialModelId } from './claudeOfficialRuntime.js'
import { getModelReasoningCapabilityOverride, isModelReasoningEffort, normalizeModelReasoningEffort } from '../../shared/modelReasoning.js'
import { getPresetDefaultEnv, getPresetReasoningProviderKind } from './providerRuntimeEnv.js'
import { validateTeamPlanPresetSource } from '../../utils/swarm/teamPlanPresetSource.js'
import { readTeamPlan, findTeamPlanForSession, mutateTeamPlan, setRunningMemberRuntime, TeamPlanError, validateTeamPlanGraph } from '../../utils/swarm/teamPlanStore.js'
import { cleanupTeamDirectories, getTeamDir, mutateTeamFileAsync, readTeamFile, type TeamFile } from '../../utils/swarm/teamHelpers.js'
import { getTeamsDir as getTeamsDirectory } from '../../utils/envUtils.js'
import { TEAM_LEAD_NAME } from '../../utils/swarm/constants.js'
import { createTask, deleteTask, listTasks, updateTask, withTaskListLifecycleLock, getCanonicalTeamTaskListId, readTaskListLifecycleState, type Task, type TaskListLifecycleToken } from '../../utils/tasks.js'
import { parseMemberCommand } from '../../utils/swarm/memberCommand.js'
import { readUnreadMessages, readMailboxHistory, markMessagesAsReadByPredicate, writeToMailbox, createIdleNotification, formatTeammateMessages, isShutdownRequest, type TeammateMessage } from '../../utils/teammateMailbox.js'
import { formatTeammateAutoContinuePrompt, isTransientTurnFailure, summarizeTurnFailure, TEAMMATE_AUTO_CONTINUE_DELAYS_MS } from '../../utils/swarm/turnFailure.js'
import { getClaudeAgentModelFamily } from '../../utils/model/agentModelRouting.js'
import { getCanonicalName } from '../../utils/model/model.js'
import { logForDebugging } from '../../utils/debug.js'
import { powerActivityClock } from './powerActivityClock.js'
import { teamService } from './teamService.js'
import { deleteTeamRuntimeControlIfUnstarted, ensureTeamRuntimeControl, mutateTeamRuntimeControl, readTeamRuntimeControl, teamControlIdentity } from '../../utils/swarm/teamRuntimeControlStore.js'
import type { SessionFailureDiagnostics } from './conversationService.js'
import { effectiveTeamRuntimePauseCause, type TeamMemberRuntimeIdentity, type TeamRuntimePauseCause } from '../../shared/teamRuntimeControl.js'

const providerService = new ProviderService()
const essentialTools = ['SendMessage', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate']

const SUPERVISOR_INTERVAL_MS = 250
const WORKER_AUTO_CONTINUE_DELAYS_MS = TEAMMATE_AUTO_CONTINUE_DELAYS_MS
const WORKER_RESTART_WINDOW_MS = 10 * 60_000
const WORKER_MAX_RESTARTS_IN_WINDOW = 3
/** Let a member finish its own bookkeeping before a newly ready task wakes it. */
const UNBLOCKED_TASK_WAKE_DELAY_MS = 3_000
const WORKER_SET_MODEL_TIMEOUT_MS = 30_000
const timing = {
  autoContinueDelaysMs: WORKER_AUTO_CONTINUE_DELAYS_MS,
  unblockedTaskWakeDelayMs: UNBLOCKED_TASK_WAKE_DELAY_MS,
  workerSetModelTimeoutMs: WORKER_SET_MODEL_TIMEOUT_MS,
}

/** Tests shorten the supervisor's real-time backoffs; `null` restores them. */
export function setTeamRuntimeTimingForTests(overrides: Partial<typeof timing> | null): void {
  timing.autoContinueDelaysMs = overrides?.autoContinueDelaysMs ?? WORKER_AUTO_CONTINUE_DELAYS_MS
  timing.unblockedTaskWakeDelayMs = overrides?.unblockedTaskWakeDelayMs ?? UNBLOCKED_TASK_WAKE_DELAY_MS
  timing.workerSetModelTimeoutMs = overrides?.workerSetModelTimeoutMs ?? WORKER_SET_MODEL_TIMEOUT_MS
}
const RESULT_TEXT_LIMIT = 4_000
const FAILURE_REASON_LIMIT = 200

type WorkerAutoContinue = {
  reason: string
  metadata: NonNullable<MemberEntry['autoRetry']>
  timer?: ReturnType<typeof setTimeout>
}

export type WorkerRuntime = {
  processGeneration?: number
  explicitResumeDeliveredAt?: number
  explicitResumeKey?: string
  controlHoldAt?: number
  controlHoldError?: boolean
  member: TeamPlanMember
  sessionId: string
  released: boolean
  starting?: Promise<boolean>
  autoContinueAttempts: number
  autoContinue?: WorkerAutoContinue
  powerOperations?: number
  powerTurnPending?: boolean
  restartHistory: number[]
  /** Automatic restarts stopped after a crash loop; only an explicit message retries. */
  restartsExhausted: boolean
  /** The user's Stop ended this process; resuming it is not a crash restart. */
  stoppedByUser?: boolean
  /** A runtime-owned interruption (not the user's Stop) ended this process. */
  stoppedBySystem?: boolean
  /** Stop provenance kept visible while a user command restarts the member process. */
  commandRestartStop?: { user: boolean; system: boolean }
  /** The app or its server restarted while the member was still at work, ending its process. */
  stoppedByRestart?: boolean
  /** Why the member's last turn ended in a failure nothing retries any more. */
  failure?: string
  /** The lead has not yet been told, with the user's next message, that this member waits to be woken. */
  wakeNoticePending?: boolean
  wokenForTaskIds: Set<string>
  lastResultAt?: number
  /**
   * Approved instructions held back because every task the member owns waits
   * on unfinished work. They go out when one of its tasks becomes ready, or
   * when the user writes to the member, whichever comes first.
   */
  brief?: string
  /** When a shutdown request last reached the member; an approval after it makes its exit an ordinary one. */
  shutdownRequestedAt?: number
  /** The turn in flight answers a shutdown request. */
  shutdownTurnPending?: boolean
  /** The turn in flight is a slash command the user ran in this member's conversation. */
  commandTurnPending?: boolean
  /** A turn has been admitted to this worker process and its result has not finished settling yet. */
  turnInFlight?: boolean
  /** Message keys already accepted by sendMessage while their mailbox read-mark is still settling. */
  deliveredMessageKeys?: Set<string>
}

export type TeamLaunch = {
  controlSequence?: number
  controlResuming?: boolean
  controlError?: string
  pausePending?: boolean
  lastUserIntentAt?: number
  explicitResumeAt?: number
  explicitResumeKey?: string
  parentId: string
  plan: TeamPlanRecord
  createdAt: number
  released: boolean
  /** True once every member has been released and the supervisor owns the team. */
  running: boolean
  children: string[]
  workers: Map<string, WorkerRuntime>
  timer?: ReturnType<typeof setInterval>
  supervising: boolean
  stopped: boolean
  /** Set by a Stop or runtime interruption: hold automatic work until the lead or the user acts again. */
  pausedAt?: number
  /** Why the launch was paused; only a user Stop requires fresh human intent. */
  pauseCause?: TeamRuntimePauseCause
  /** This resume came from runtime-owned recovery, not a fresh human instruction. */
  preserveResumeBudget?: boolean
  /** Whether this resume intent was automatic; controls how member notices describe it. */
  automaticResume?: boolean
  /**
   * When the user next messaged the lead after a Stop. Only lead instructions
   * written since then resume the team: earlier ones were sent before the
   * user's Stop took effect, or in turns the user never asked for.
   */
  resumeAllowedAt?: number
  permissionMode: string
  /** Tasks this launch created. A launch that released no member takes them back. */
  createdTaskIds: string[]
}

const launches = new Map<string, TeamLaunch>()
export const teamRuntimeOwnerId = randomUUID()
const stoppingOperations = new Set<Promise<void>>()
const leadRestorations = new Map<string, Promise<void>>()
const failedLeadRestorations = new Set<string>()
const leadStopRevisions = new Map<string, number>()

export function getTeamRuntimeLaunches(parentId: string, teamName?: string): TeamLaunch[] {
  return [...launches.values()].filter(launch => launch.parentId === parentId && !launch.stopped && (!teamName || launch.plan.teamName === teamName))
}

function admissionOpen(launch: TeamLaunch, sequence = launch.controlSequence ?? 0): boolean {
  return !launch.stopped && launch.pausedAt === undefined && (launch.controlSequence ?? 0) === sequence
}

/** Keep async handoffs owned after a retry timer fires and before a roster write. */
function trackWorkerPowerOperation<T>(worker: WorkerRuntime, operation: () => Promise<T>): Promise<T> {
  worker.powerOperations = (worker.powerOperations ?? 0) + 1
  powerActivityClock.changed()
  return operation().finally(() => {
    worker.powerOperations = (worker.powerOperations ?? 1) - 1
    powerActivityClock.changed()
  })
}
/**
 * How much of a failed launch's error the lead is told. The error can carry a
 * crashed process's output; the team card shows all of it.
 */
const LAUNCH_ERROR_NOTICE_CHARS = 1_500
/** Failed launches (plan id and revision) whose lead has been told. */
const failedLaunchesNoticed = new Set<string>()

function incarnationOf(team: Pick<TeamFile, 'name' | 'leadSessionId' | 'createdAt'>): string {
  return createHash('sha256').update(JSON.stringify([team.name, team.leadSessionId || '', team.createdAt])).digest('hex')
}

/** The concrete provider and model a member runs on, from what was chosen for it. */
async function resolveMemberRuntime(member: TeamPlanMember): Promise<{ runtime: TeamPlanMember['runtime']; providerName: string }> {
  const provider = member.runtime.providerId === CLAUDE_OFFICIAL_PROVIDER_ID ? null : await providerService.getProvider(member.runtime.providerId)
  const requestedModel = member.runtime.modelId.trim()
  const aliases = provider?.models as Record<string, string> | undefined
  if (provider && ['default', 'main', 'fable', 'sonnet', 'opus', 'haiku'].includes(requestedModel) && !aliases?.[requestedModel === 'default' ? 'main' : requestedModel]) throw new Error(`Provider has no mapping for ${requestedModel}`)
  const family = getClaudeAgentModelFamily(requestedModel)
  const mappedFamilyModel = family ? aliases?.[family] || (family === 'fable' ? aliases?.opus : undefined) : undefined
  // Legacy Agent pins follow this member's explicit non-Claude mapping.
  // Claude providers keep the exact version the user selected.
  const presetModel = mappedFamilyModel && !getCanonicalName(mappedFamilyModel).startsWith('claude-')
    ? mappedFamilyModel : requestedModel
  const modelId = provider
    ? (aliases?.[requestedModel === 'default' ? 'main' : requestedModel] || presetModel)
    : normalizeExplicitClaudeOfficialModelId(requestedModel)
  if (!modelId || !/^[^\s\x00-\x1f]+$/.test(modelId) || modelId === 'inherit') throw new Error(`Choose a concrete model for ${member.name}`)
  const requestedEffort = member.runtime.effortLevel
  if (requestedEffort !== undefined && (!isModelReasoningEffort(requestedEffort) || !normalizeModelReasoningEffort(modelId, requestedEffort, provider?.apiFormat ?? 'anthropic', provider ? getModelReasoningCapabilityOverride(modelId, provider.models, getPresetDefaultEnv(provider.presetId)) : undefined, provider ? getPresetReasoningProviderKind(provider.presetId) : undefined))) throw new Error(`Unsupported reasoning effort for ${member.name}`)
  return { runtime: { ...member.runtime, modelId }, providerName: provider?.name ?? 'Claude' }
}

/** Validation is local: checking a proposal never invokes a model or discovers credentials. */
export async function validateTeamPlanRuntime(plan: TeamPlanRecord): Promise<TeamPlanRecord> {
  if (!(await stat(plan.workDir)).isDirectory()) throw new Error('Team working directory is unavailable')
  const team = plan.teamName ? readTeamFile(plan.teamName) : null
  if (plan.teamName && (!team || team.leadSessionId !== plan.sessionId || incarnationOf(team) !== plan.incarnationId)) throw new Error('Team generation no longer exists')
  const members: TeamPlanMember[] = []
  for (const member of plan.members) {
    if (!isValidTeamMemberName(member.name)) throw new Error(`Invalid teammate name: ${member.name}`)
    if (team?.members.some(existing => existing.name === member.name)) throw new Error(`Member already exists: ${member.name}. Message the existing member to give it more work; a stopped member restarts from its saved conversation.`)
    const snapshot = plan.agentCatalog?.[member.agentType]
    if (!snapshot || !snapshot.systemPrompt.trim()) throw new Error(`Agent preset is unavailable: ${member.agentType}`)
    validateTeamPlanPresetSource(snapshot)
    if (snapshot.configurationError) throw new Error(`Agent preset ${member.agentType}: ${snapshot.configurationError}`)
    if (snapshot.permissionMode && snapshot.permissionMode !== 'default' && snapshot.permissionMode !== conversationService.getSessionPermissionMode(plan.sessionId)) throw new Error(`Agent preset ${member.agentType} requires permission mode ${snapshot.permissionMode}; adjust the preset or leader permission mode and submit a new plan`)
    const unsupported = [
      ...(snapshot.isolation ? ['isolation'] : []),
    ]
    if (unsupported.length) throw new Error(`Agent preset ${member.agentType} uses unsupported team worker settings: ${unsupported.join(', ')}`)
    if (snapshot.maxTurns !== undefined && (!Number.isInteger(snapshot.maxTurns) || snapshot.maxTurns < 1)) throw new Error(`Agent preset ${member.agentType} has invalid maxTurns`)
    const { runtime, providerName } = await resolveMemberRuntime(member)

    // These restrictions would break the team's mailbox protocol even if the
    // preset were allowed to execute its task successfully.
    if (snapshot.disallowedTools?.some(tool => essentialTools.includes(tool.split('(')[0]!))) throw new Error(`Agent preset ${member.agentType} disables team communication tools`)
    members.push({ ...member, providerName, runtime, agentSnapshot: structuredClone(snapshot) })
  }
  if (new Set(members.map(member => member.name)).size !== members.length) throw new Error('Teammate names must be unique')
  return { ...plan, members }
}

/** All children must acknowledge the model control before any task is released. */
export async function startTeamWorkersBarrier<T>(
  members: readonly T[],
  prepare: (member: T) => Promise<string>,
  release: (member: T, id: string) => Promise<void>,
  stop: (id: string) => Promise<void>,
): Promise<string[]> {
  const ids: string[] = []
  try {
    for (const member of members) ids.push(await prepare(member))
  } catch (error) {
    await Promise.allSettled(ids.map(stop))
    throw error
  }
  // A release failure is not retried: another worker may already have acted.
  try {
    for (let i = 0; i < members.length; i++) await release(members[i]!, ids[i]!)
  } catch (error) {
    await Promise.allSettled(ids.map(stop))
    throw error
  }
  return ids
}

async function materializeTasks(plan: TeamPlanRecord, created: string[]): Promise<Record<string, string>> {
  const existing = await listTasks(getCanonicalTeamTaskListId(plan.teamName))
  const mapping: Record<string, string> = {}
  for (const task of plan.approvedSnapshot!.tasks) {
    const old = existing.find(entry => entry.metadata?.teamPlanId === plan.planId && entry.metadata?.teamPlanTaskId === task.id)
      ?? existing.find(entry => entry.id === task.id && entry.subject === task.subject && !entry.metadata?.teamPlanId)
    if (old) {
      mapping[task.id] = old.id
      continue
    }
    mapping[task.id] = await createTask(getCanonicalTeamTaskListId(plan.teamName), {
      subject: task.subject, description: task.description ?? '', status: 'pending', blocks: [], blockedBy: [],
      metadata: { teamPlanId: plan.planId, teamPlanTaskId: task.id },
    })
    created.push(mapping[task.id]!)
  }
  for (const task of plan.approvedSnapshot!.tasks) {
    const owner = plan.approvedSnapshot!.members.find(member => member.id === task.ownerId)
    await updateTask(getCanonicalTeamTaskListId(plan.teamName), mapping[task.id]!, {
      subject: task.subject, description: task.description ?? '',
      owner: owner?.name,
      blockedBy: task.dependencies.map(id => mapping[id]!),
      blocks: plan.approvedSnapshot!.tasks.filter(other => other.dependencies.includes(task.id)).map(other => mapping[other.id]!),
      metadata: { ...existing.find(entry => entry.id === mapping[task.id])?.metadata, teamPlanId: plan.planId, teamPlanTaskId: task.id },
    })
  }
  return mapping
}

/**
 * What an approved member is told to do: its preset's opening, its prompt and
 * its shared tasks. Each task names who waits on it (`handOffTo`): a member
 * cannot see that from its own tasks, and without it a result only ever went
 * to the lead, reaching the member that needed it late or not at all.
 */
function memberBrief(member: TeamPlanMember, members: TeamPlanMember[], tasks: TeamPlanTask[], taskMapping: Record<string, string>): string {
  const ownerName = (task: TeamPlanTask) => members.find(candidate => candidate.id === task.ownerId)?.name ?? TEAM_LEAD_NAME
  const assigned = tasks.filter(task => task.ownerId === member.id).map(task => {
    const handOffTo = [...new Set(tasks.filter(other => other.dependencies.includes(task.id)).map(ownerName))].filter(name => name !== member.name)
    return { ...task, id: taskMapping[task.id], dependencies: task.dependencies.map(dep => taskMapping[dep]), ...(handOffTo.length > 0 ? { handOffTo } : {}) }
  })
  const handOff = assigned.some(task => 'handOffTo' in task)
    ? '\n\nWhen you finish a task that has handOffTo: first SendMessage its result to each member listed there, then mark it completed. Their work starts from your message the moment you complete the task.'
    : ''
  return `${member.agentSnapshot?.initialPrompt ? member.agentSnapshot.initialPrompt + "\n" : ""}${member.prompt}\n\nApproved shared tasks (use TaskGet/TaskUpdate; start a task only once all of its dependencies are completed):\n${JSON.stringify(assigned)}${handOff}`
}

function unresolvedTaskIds(tasks: Task[]): Set<string> {
  return new Set(tasks.filter(task => task.status !== 'completed').map(task => task.id))
}

/** Unfinished tasks the member owns whose dependencies are all complete. */
function readyTasksOf(memberName: string, tasks: Task[]): Task[] {
  const unresolved = unresolvedTaskIds(tasks)
  return tasks.filter(task => task.owner === memberName && task.status !== 'completed' && task.blockedBy.every(id => !unresolved.has(id)))
}

/** The member owns unfinished work and all of it waits on other tasks. */
function waitsForDependencies(memberName: string, tasks: Task[]): boolean {
  return tasks.some(task => task.owner === memberName && task.status !== 'completed') && readyTasksOf(memberName, tasks).length === 0
}

// ── Worker failure classification ───────────────────────────────────────────

/** A worker's CLI `result` text after a failed turn (see utils/swarm/turnFailure). */
export const isTransientWorkerFailure = isTransientTurnFailure

function capText(text: string, limit: number): string {
  const clean = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim()
  return clean.length > limit ? `${clean.slice(0, limit)}…` : clean
}

function firstLine(text: string): string {
  return summarizeTurnFailure(text, FAILURE_REASON_LIMIT)
}

// ── Team file updates ───────────────────────────────────────────────────────

type MemberEntry = TeamFile['members'][number]

async function updateWorkerEntry(launch: TeamLaunch, worker: WorkerRuntime, update: (entry: MemberEntry) => MemberEntry, expected = { sequence: launch.controlSequence ?? 0, generation: worker.processGeneration ?? 0 }): Promise<boolean> {
  let updated = false
  try {
    await mutateTeamFileAsync(launch.plan.teamName, team => {
      if (expected && ((launch.controlSequence ?? 0) !== expected.sequence || (worker.processGeneration ?? 0) !== expected.generation)) return
      if (incarnationOf(team) !== launch.plan.incarnationId) return
      const index = team.members.findIndex(entry => entry.sessionId === worker.sessionId)
      if (index === -1) return
      const previous = team.members[index]!
      const next = update(previous)
      if (next === previous) return
      const members = [...team.members]
      members[index] = next
      updated = true
      return { ...team, members }
    })
    return updated
  } catch (error) {
    // The team may have been deleted between ticks; the supervisor notices on its next pass.
    console.warn(`[TeamPlanRuntime] cannot update member ${worker.member.name}:`, error instanceof Error ? error.message : error)
    return false
  }
}

function withoutFailure(entry: MemberEntry): MemberEntry {
  const { lastError: _lastError, autoRetry: _autoRetry, ...rest } = entry as MemberEntry & { lastError?: string; autoRetry?: unknown }
  return rest
}

async function notifyLead(launch: TeamLaunch, worker: WorkerRuntime, options: { idleReason: 'available' | 'failed'; result?: string; failureReason?: string }): Promise<void> {
  const notification = createIdleNotification(worker.member.name, {
    idleReason: options.idleReason,
    ...(options.result ? { result: capText(options.result, RESULT_TEXT_LIMIT) } : {}),
    ...(options.failureReason ? { failureReason: options.failureReason } : {}),
  })
  const write = () => writeToMailbox(TEAM_LEAD_NAME, { from: worker.member.name, timestamp: new Date().toISOString(), text: JSON.stringify(notification) }, launch.plan.teamName)
  // A lost failure notice is exactly how a member silently drops out of a long
  // run, so a contended mailbox gets one more attempt.
  if ((await write()) === false) {
    await new Promise(resolve => setTimeout(resolve, 1_000))
    if ((await write()) === false) console.error(`[TeamPlanRuntime] could not notify the lead about ${worker.member.name}`)
  }
}

// ── Worker processes ────────────────────────────────────────────────────────

function workerSdkUrl(sessionId: string): string {
  const url = new URL(`ws://127.0.0.1:${ProviderService.getServerPort()}/sdk/${sessionId}`)
  url.searchParams.set('token', randomUUID())
  return url.toString()
}

async function startWorkerProcess(launch: TeamLaunch, worker: WorkerRuntime, resume: boolean): Promise<void> {
  const generation = worker.processGeneration = (worker.processGeneration ?? 0) + 1
  worker.turnInFlight = false
  worker.powerTurnPending = false
  worker.commandTurnPending = false
  worker.shutdownTurnPending = false
  const { member } = worker
  const snapshot = member.agentSnapshot
  if (!snapshot) throw new Error(`Missing approved preset for ${member.name}`)
  const tools = snapshot.tools ? [...new Set([...snapshot.tools, ...essentialTools])] : undefined
  // A restarted member follows the lead's current permission mode, like a
  // freshly approved one would.
  if (resume && conversationService.hasSession(launch.parentId)) {
    launch.permissionMode = conversationService.getSessionPermissionMode(launch.parentId)
  }
  let phase: 'start_session' | 'set_model' = 'start_session'
  const startedAt = Date.now()
  let startSessionMs: number | undefined
  try {
    await conversationService.startSession(worker.sessionId, launch.plan.workDir, workerSdkUrl(worker.sessionId), {
      providerId: member.runtime.providerId === CLAUDE_OFFICIAL_PROVIDER_ID ? null : member.runtime.providerId,
      model: member.runtime.modelId,
      effort: member.runtime.effortLevel,
      permissionMode: launch.permissionMode,
      teamWorker: {
        parentSessionId: launch.parentId, teamName: launch.plan.teamName, memberId: member.id, name: member.name,
        systemPrompt: snapshot.systemPrompt, tools,
        agentDefinition: { ...snapshot, initialPrompt: undefined, effort: member.runtime.effortLevel },
        ...(resume ? { resume: true } : {}),
      },
    })
    startSessionMs = Date.now() - startedAt
    phase = 'set_model'
    await conversationService.requestControl(
      worker.sessionId,
      { subtype: 'set_model', model: member.runtime.modelId },
      timing.workerSetModelTimeoutMs,
    )
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    const elapsedMs = Date.now() - startedAt
    let captured: SessionFailureDiagnostics | undefined
    await conversationService.stopSessionAndWait(worker.sessionId, undefined, {
      requireExit: true,
      failureDiagnostic: {
        eventType: 'team_worker_start_failed',
        summary: `Team worker ${member.name} failed during ${phase}: ${reason}`,
        details: {
          teamName: launch.plan.teamName,
          memberName: member.name,
          memberId: member.id,
          parentSessionId: launch.parentId,
          phase,
          resume,
          elapsedMs,
          ...(startSessionMs !== undefined ? { startSessionMs } : {}),
          providerId: member.runtime.providerId,
          model: member.runtime.modelId,
          error: reason,
        },
        onCaptured: (snapshot) => { captured = snapshot },
      },
    })
    if (captured?.capturedOutput && !reason.includes(captured.capturedOutput)) {
      throw new Error(`${reason} (${capText(captured.capturedOutput, 500)})`)
    }
    throw error
  }
  conversationService.onOutput(worker.sessionId, message => {
    if (worker.processGeneration !== generation) return
    if (message?.type !== 'result' || message.parent_tool_use_id) return
    const completed = worker.powerTurnPending && message.is_error === false && (!message.subtype || message.subtype === 'success')
    worker.powerTurnPending = false
    void migrationMaintenance.track(trackWorkerPowerOperation(worker, async () => {
      const continued = await handleWorkerResult(launch, worker, message)
      if (!continued && completed && !launch.stopped && !launch.pausedAt && !worker.stoppedByUser) powerActivityClock.completed()
    })).catch(error => console.error(`[TeamPlanRuntime] cannot record ${member.name}'s turn`, error))
  })
}

/**
 * Restart a member whose process is gone by resuming its own transcript, so a
 * crash, a lead restart or the user's Stop never costs the member its work.
 */
async function restartWorker(launch: TeamLaunch, worker: WorkerRuntime, reason: 'message' | 'user' | 'automatic', canStart?: () => boolean): Promise<boolean> {
  const sequence = launch.controlSequence ?? 0
  canStart ??= () => admissionOpen(launch, sequence) && !launch.pausePending
  if (!canStart()) return false
  if (worker.starting) return worker.starting
  const now = Date.now()
  worker.restartHistory = worker.restartHistory.filter(at => now - at < WORKER_RESTART_WINDOW_MS)
  // Stopping the team is the user's choice, not a crash: however often the
  // user stops and resumes, bringing a member back never trips the guard.
  const resumingFromStop = worker.stoppedByUser === true || worker.stoppedBySystem === true
  worker.stoppedByUser = false
  worker.stoppedBySystem = false
  if (reason === 'message' && !resumingFromStop && (worker.restartsExhausted || worker.restartHistory.length >= WORKER_MAX_RESTARTS_IN_WINDOW)) {
    if (!worker.restartsExhausted) {
      worker.restartsExhausted = true
      await updateWorkerEntry(launch, worker, entry => ({ ...entry, isActive: false, terminated: true, lastError: 'Stopped restarting after repeated exits. A message from the user restarts it.' }))
      await notifyFailure(launch, worker, `${worker.member.name} exited ${worker.restartHistory.length} times in ${WORKER_RESTART_WINDOW_MS / 60_000} minutes; automatic restarts are paused`)
    }
    return false
  }
  if (!resumingFromStop) worker.restartHistory.push(now)
  if (reason === 'user') worker.restartsExhausted = false
  const start = (async () => {
    try {
      // The member is on its way back to work. Until its process is up, a
      // roster that still called it stopped would let the lead end the team
      // (TeamDelete only waits for running members) under the restart.
      await updateWorkerEntry(launch, worker, entry => ({ ...entry, isActive: true, terminated: false }))
      if (!canStart()) return false
      await startWorkerProcess(launch, worker, true)
      // The team was ended, or the user pressed Stop while this process was
      // starting and Stop's kill pass could not see it yet.
      if (launch.stopped || worker.stoppedByUser || !canStart()) {
        await conversationService.stopSessionAndWait(worker.sessionId, undefined, { requireExit: true })
        if (!launch.stopped) await updateWorkerEntry(launch, worker, entry => ({ ...entry, isActive: false, terminated: true }))
        return false
      }
      // Busy again once the next pass hands it what it was restarted for.
      await updateWorkerEntry(launch, worker, entry => withoutFailure({ ...entry, isActive: false, terminated: false }))
      return true
    } catch (error) {
      if (!canStart()) return false
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[TeamPlanRuntime] cannot restart ${worker.member.name}:`, message)
      await updateWorkerEntry(launch, worker, entry => ({ ...entry, isActive: false, terminated: true, lastError: firstLine(`Restart failed: ${message}`) }))
      return false
    } finally {
      worker.starting = undefined
      powerActivityClock.changed()
    }
  })()
  worker.starting = start
  powerActivityClock.changed()
  return start
}

function cancelAutoContinue(worker: WorkerRuntime): void {
  if (worker.autoContinue?.timer) clearTimeout(worker.autoContinue.timer)
  worker.autoContinue = undefined
}

async function autoContinueWorker(
  launch: TeamLaunch,
  worker: WorkerRuntime,
  retry: WorkerAutoContinue,
  fresh: () => boolean,
  expected: { sequence: number; generation: number },
): Promise<void> {
  const sameEpoch = () => (launch.controlSequence ?? 0) === expected.sequence && (worker.processGeneration ?? 0) === expected.generation
  let sent = false
  let claimed = false
  let started = false
  let rosterRolledBack = false
  try {
    if (!fresh() || worker.turnInFlight) return
    // Queued mail resumes the member anyway, with the newer context.
    if ((await readPendingWorkerMessages(worker, launch.plan.teamName)).length > 0 || !fresh() || worker.turnInFlight) return
    worker.turnInFlight = true
    claimed = true
    started = await updateWorkerEntry(launch, worker, entry =>
      fresh() && !entry.isActive ? { ...entry, isActive: true } : entry, expected)
    if (!started || !fresh()) return
    worker.powerTurnPending = true
    const { reason, metadata: { attempt, max } } = retry
    sent = await conversationService.sendMessage(worker.sessionId, formatTeammateAutoContinuePrompt(reason, attempt, max), undefined, { canSend: fresh })
    if (sent || !fresh()) return
    worker.powerTurnPending = false
    // No retry is scheduled any more: report the failure instead of leaving a
    // stale countdown that also keeps a /goal lead waiting on this member.
    const recorded = await updateWorkerEntry(launch, worker, current => {
      if (!fresh()) return current
      const { autoRetry: _autoRetry, ...rest } = current
      return { ...rest, isActive: false, lastError: reason }
    }, expected)
    if (recorded) rosterRolledBack = true
    if (recorded && fresh()) await notifyFailure(launch, worker, `${reason} (could not continue automatically; message ${worker.member.name} to retry)`)
  } finally {
    try {
      if (started && !sent && !rosterRolledBack && sameEpoch() && !launch.stopped && !launch.pausedAt) {
        await updateWorkerEntry(launch, worker, entry => entry.isActive ? { ...entry, isActive: false } : entry, expected)
      }
    } finally {
      if (claimed && !sent && sameEpoch()) {
        worker.turnInFlight = false
        worker.powerTurnPending = false
      }
      if (worker.autoContinue === retry) worker.autoContinue = undefined
    }
  }
}

async function handleWorkerResult(launch: TeamLaunch, worker: WorkerRuntime, message: { is_error?: boolean; result?: unknown }): Promise<boolean> {
  const expected = { sequence: launch.controlSequence ?? 0, generation: worker.processGeneration ?? 0 }
  const fresh = () => (launch.controlSequence ?? 0) === expected.sequence && (worker.processGeneration ?? 0) === expected.generation
  let turnReleased = false
  const releaseTurn = () => {
    if (turnReleased) return
    turnReleased = true
    if (fresh()) worker.turnInFlight = false
  }
  try {
    if (launch.stopped) return false
    const updateEntry = (update: (entry: MemberEntry) => MemberEntry) => updateWorkerEntry(launch, worker, update, expected)
    cancelAutoContinue(worker)
    const resultAt = Date.now()
    worker.lastResultAt = resultAt
    const alive = conversationService.hasSession(worker.sessionId)
    const text = typeof message.result === 'string' ? message.result : ''
    const failed = !alive || message.is_error === true
    const answeredShutdown = worker.shutdownTurnPending === true
    worker.shutdownTurnPending = false
    if (worker.commandTurnPending && alive) {
      // A command the user ran here (/compact, a skill) is not work the lead
      // waits on, so the lead is not told. A command that worked resolves the
      // failure it was run for; the member then waits for its next message.
      worker.commandTurnPending = false
      if (failed) {
        await updateEntry(entry => ({ ...entry, isActive: false, lastError: firstLine(text || 'The command failed') }))
        releaseTurn()
        return false
      }
      worker.autoContinueAttempts = 0
      // The command made room or ran a skill; it did not resume the member's
      // work. Whatever stopped it (an error, the user's Stop, a restart) stays
      // on record, so the lead still hears with the user's next message that
      // this member waits to be woken.
      await updateEntry(entry => withoutFailure({ ...entry, isActive: false }))
      releaseTurn()
      return false
    }
    worker.commandTurnPending = false
    if (launch.pausedAt) {
      // The user's Stop already accounted for this turn; a burst of failure
      // notices would only make the lead restart members the user just halted.
      await updateEntry(entry => ({ ...entry, isActive: false, ...(alive ? {} : { terminated: true }) }))
      releaseTurn()
      return false
    }
    if (!failed) {
      worker.autoContinueAttempts = 0
      clearFailure(worker)
      // Keep the worker active and defer idle_notification while queued mail is
      // immediately handed off into the next turn.
      const handedOff = await deliverQueuedMessagesAfterTurn(launch, worker, expected)
      if (handedOff) {
        turnReleased = true
        return true
      }
      if (!fresh()) return false
      await updateEntry(entry => withoutFailure({ ...entry, isActive: false }))
      releaseTurn()
      if (!fresh()) return false
      await notifyLead(launch, worker, { idleReason: 'available', ...(text ? { result: text } : {}) })
      return false
    }
    const shutdownApproved = !alive && await approvedShutdown(launch, worker)
    if (!fresh()) return false
    if (shutdownApproved) {
      // It left because the lead asked it to and it agreed. Every process exit
      // arrives here as an error result; recording this one as a failure showed
      // a finished team as broken and told the lead its members had crashed.
      worker.autoContinueAttempts = 0
      clearFailure(worker)
      await updateEntry(entry => withoutFailure({ ...entry, isActive: false, terminated: true }))
      releaseTurn()
      return false
    }
    const reason = firstLine(text || 'The member process exited')
    if (alive && answeredShutdown && !isTransientWorkerFailure(text)) {
      // Asked to shut down, it could not even take the turn to answer (its
      // context or its account no longer allows one), and a retry would fail
      // the same way. Do what its approval would have done, so the lead can end
      // the team instead of waiting on a member that can never reply.
      worker.shutdownRequestedAt = undefined
      await conversationService.stopSessionAndWait(worker.sessionId, undefined, { requireExit: true })
      await updateEntry(entry => ({ ...entry, isActive: false, terminated: true, lastError: reason }))
      releaseTurn()
      if (!fresh()) return false
      await notifyFailure(launch, worker, `${worker.member.name} could not answer the shutdown request (${reason}), so the team runtime stopped it. Its conversation is kept.`)
      return false
    }
    if (alive && isTransientWorkerFailure(text) && worker.autoContinueAttempts < timing.autoContinueDelaysMs.length) {
      const attempt = ++worker.autoContinueAttempts
      const nextAt = resultAt + timing.autoContinueDelaysMs[attempt - 1]!
      const retry: WorkerAutoContinue = { reason, metadata: { attempt, max: timing.autoContinueDelaysMs.length, nextAt } }
      worker.autoContinue = retry
      const canContinue = () => worker.autoContinue === retry && fresh() && admissionOpen(launch, expected.sequence)
        && !launch.controlResuming && !launch.pausePending && !migrationMaintenance.isActive && conversationService.hasSession(worker.sessionId)
      // Release turn ownership before the roster write so a newer message can
      // supersede this retry even if the team file lock is contended; the
      // `canContinue()` guard prevents this write from clobbering that turn.
      releaseTurn()
      // A retry checks the roster for idleness. Publish it before arming, even
      // when lock contention means the backoff has already elapsed.
      const published = await updateEntry(entry => canContinue()
        ? { ...entry, isActive: false, lastError: reason, autoRetry: retry.metadata }
        : entry)
      if (!published || !canContinue()) {
        if (worker.autoContinue === retry) cancelAutoContinue(worker)
        return false
      }
      retry.timer = setTimeout(() => {
        void migrationMaintenance.track(trackWorkerPowerOperation(worker, () => autoContinueWorker(launch, worker, retry, canContinue, expected))).catch(error => console.error(`[TeamPlanRuntime] cannot continue ${worker.member.name}`, error))
      }, Math.max(0, nextAt - Date.now()))
      retry.timer.unref?.()
      return false
    }
    const exhausted = alive && isTransientWorkerFailure(text)
    await updateEntry(entry => {
      const { autoRetry: _autoRetry, ...rest } = entry as MemberEntry & { autoRetry?: unknown }
      return { ...rest, isActive: false, lastError: reason, ...(alive ? {} : { terminated: true }) }
    })
    releaseTurn()
    if (!fresh()) return false
    await notifyFailure(launch, worker, alive
      ? exhausted ? `${reason} (automatic retries exhausted; message ${worker.member.name} to continue)` : reason
      : `${worker.member.name}'s process exited (${reason}). Messaging it restarts it from its saved conversation.`)
    return false
  } finally {
    releaseTurn()
  }
}

/**
 * The approval a member writes to the lead before it exits. The mailbox's own
 * isShutdownApproved does not recognise a desktop member's approval, on
 * purpose (see ShutdownApprovedMessageSchema), so the type is read here.
 */
function isShutdownApproval(text: string): boolean {
  try {
    return (JSON.parse(text) as { type?: unknown } | null)?.type === 'shutdown_approved'
  } catch {
    return false
  }
}

/** Whether the member approved the shutdown request it was last given; asked once per request. */
async function approvedShutdown(launch: TeamLaunch, worker: WorkerRuntime): Promise<boolean> {
  const since = worker.shutdownRequestedAt
  if (since === undefined) return false
  // A later exit without a new request is a crash again.
  worker.shutdownRequestedAt = undefined
  const approved = async () => (await readMailboxHistory(TEAM_LEAD_NAME, launch.plan.teamName).catch(() => []))
    .some(message => message.from === worker.member.name && Date.parse(message.timestamp) >= since && isShutdownApproval(message.text))
  if (await approved()) return true
  // The lead may be archiving its inbox at this very moment.
  await new Promise(resolve => setTimeout(resolve, 300))
  return approved()
}

/**
 * A failure nothing retries any more: the lead hears it now through its
 * mailbox, and again with the user's next message, which is when the cause
 * (a usage limit, billing, the network) has usually been dealt with.
 */
async function notifyFailure(launch: TeamLaunch, worker: WorkerRuntime, failureReason: string): Promise<void> {
  worker.failure = failureReason
  worker.wakeNoticePending = true
  await notifyLead(launch, worker, { idleReason: 'failed', failureReason })
}

function clearFailure(worker: WorkerRuntime): void {
  worker.failure = undefined
  worker.wakeNoticePending = false
  worker.stoppedByRestart = false
}

// ── Supervisor ──────────────────────────────────────────────────────────────

function teammateMessageKey(message: TeammateMessage): string {
  return message.id ? `id:${message.id}` : `legacy:${JSON.stringify([message.from, message.timestamp, message.text])}`
}

async function readPendingWorkerMessages(worker: WorkerRuntime, teamName: string): Promise<TeammateMessage[]> {
  const unread = await readUnreadMessages(worker.member.name, teamName)
  const delivered = worker.deliveredMessageKeys
  if (!delivered || delivered.size === 0) return unread
  return unread.filter(message => !delivered.has(teammateMessageKey(message)))
}

async function deliverQueuedMessagesAfterTurn(
  launch: TeamLaunch,
  worker: WorkerRuntime,
  expected: { sequence: number; generation: number },
): Promise<boolean> {
  try {
    const canDeliver = () => !migrationMaintenance.isActive && !launch.pausePending && !launch.controlResuming
      && admissionOpen(launch, expected.sequence)
      && (worker.processGeneration ?? 0) === expected.generation
      && worker.released && !worker.starting && !worker.commandTurnPending
      && conversationService.hasSession(worker.sessionId)
    if (!canDeliver()) return false
    const team = readTeamFile(launch.plan.teamName)
    if (!team || incarnationOf(team) !== launch.plan.incarnationId) return false
    const unread = await readPendingWorkerMessages(worker, launch.plan.teamName)
    if (!canDeliver() || unread.length === 0) return false
    const commandAt = unread.findIndex(message => isUserCommand(message))
    if (commandAt === 0) return false
    const messages = commandAt === -1 ? unread : unread.slice(0, commandAt)
    if (worker.controlHoldAt) {
      const freshInstruction = messages.some(message => {
        const at = Date.parse(message.timestamp)
        return message.from === 'user' ? at >= worker.controlHoldAt! : message.from === TEAM_LEAD_NAME && (launch.lastUserIntentAt ?? 0) > worker.controlHoldAt! && at >= launch.lastUserIntentAt!
      })
      if (!freshInstruction) return false
      worker.controlHoldAt = undefined
      worker.controlHoldError = false
    }
    const held = worker.brief !== undefined && !messages.some(message => message.from === 'user' || isShutdownRequest(message.text))
    if (held) return false
    return await deliverToWorkerOnce(launch, worker, messages, { alreadyInFlight: true })
  } catch (error) {
    console.error(`[TeamPlanRuntime] failed to hand off queued messages to ${worker.member.name}:`, error)
    return false
  }
}

async function deliverToWorker(launch: TeamLaunch, worker: WorkerRuntime, messages: TeammateMessage[], options?: { alreadyInFlight?: boolean; preserveRetryBudget?: boolean }): Promise<boolean> {
  return trackWorkerPowerOperation(worker, () => deliverToWorkerOnce(launch, worker, messages, options))
}

async function deliverToWorkerOnce(
  launch: TeamLaunch,
  worker: WorkerRuntime,
  messages: TeammateMessage[],
  options?: { alreadyInFlight?: boolean; preserveRetryBudget?: boolean },
): Promise<boolean> {
  const sequence = launch.controlSequence ?? 0
  const generation = worker.processGeneration ?? 0
  const stillCurrent = () => admissionOpen(launch, sequence) && (worker.processGeneration ?? 0) === generation
  if (!stillCurrent()) return false
  if (!options?.alreadyInFlight && worker.turnInFlight) return false
  cancelAutoContinue(worker)
  // A new human instruction starts a fresh retry budget: the lead or the user
  // has looked at the failure and decided the member should go on. Runtime
  // recovery only delivers held work; it does not grant another retry cycle.
  if (!options?.preserveRetryBudget) worker.autoContinueAttempts = 0
  // The message replaces any scheduled retry and answers the last failure;
  // the turn it starts records its own outcome.
  worker.stoppedByUser = false
  worker.stoppedBySystem = false
  worker.commandRestartStop = undefined
  worker.turnInFlight = true
  let sent = false
  let rosterActivated = false
  const keys = messages.map(teammateMessageKey)
  const delivered = worker.deliveredMessageKeys ??= new Set()
  let trackedDelivery = false
  const isShutdown = messages.some(message => isShutdownRequest(message.text))
  const previousShutdownRequestedAt = worker.shutdownRequestedAt
  let shutdownArmed = false
  try {
    rosterActivated = await updateWorkerEntry(launch, worker, entry => withoutFailure({ ...entry, isActive: true, terminated: false }), { sequence, generation })
    if (!stillCurrent()) return false
    // A member that has not started yet gets its approved instructions with the
    // first thing it is told, unless that is only to shut down.
    const starts = worker.brief !== undefined && !messages.every(message => isShutdownRequest(message.text))
    if (isShutdown) {
      worker.shutdownRequestedAt = Date.now()
      worker.shutdownTurnPending = true
      shutdownArmed = true
    }
    const text = formatTeammateMessages(messages)
    worker.powerTurnPending = true
    let accepted = false
    try {
      accepted = await conversationService.sendMessage(worker.sessionId, starts ? `${worker.brief}\n\n${text}` : text, undefined, {
        canSend: stillCurrent,
        onCommitted: () => {
          trackedDelivery = true
          for (const key of keys) delivered.add(key)
        },
      })
    } catch (error) {
      console.error(`[TeamPlanRuntime] failed to deliver message to ${worker.member.name}:`, error)
      accepted = false
    }
    if (!accepted) return false
    sent = true
    if (!stillCurrent()) return true
    clearFailure(worker)
    if (starts) {
      worker.brief = undefined
      await updateWorkerEntry(launch, worker, ({ awaitingDependencies: _awaiting, ...entry }) => entry, { sequence, generation })
    }
    const ids = new Set(messages.map(message => message.id).filter(Boolean))
    const legacy = new Set(messages.filter(message => !message.id).map(message => JSON.stringify([message.from, message.timestamp, message.text])))
    await markMessagesAsReadByPredicate(worker.member.name, message => message.id ? ids.has(message.id) : legacy.has(JSON.stringify([message.from, message.timestamp, message.text])), launch.plan.teamName)
      .catch(error => console.error(`[TeamPlanRuntime] failed to mark delivered messages as read for ${worker.member.name}:`, error))
    return true
  } finally {
    try {
      if (!sent && !options?.alreadyInFlight && rosterActivated && stillCurrent()) {
        await updateWorkerEntry(launch, worker, entry => entry.isActive ? { ...entry, isActive: false } : entry, { sequence, generation })
      }
    } finally {
      if (trackedDelivery) for (const key of keys) delivered.delete(key)
      if (!sent && stillCurrent()) {
        worker.powerTurnPending = false
        if (shutdownArmed) {
          worker.shutdownTurnPending = false
          worker.shutdownRequestedAt = previousShutdownRequestedAt
        }
        if (!options?.alreadyInFlight) worker.turnInFlight = false
      }
    }
  }
}

/**
 * Wake an idle member when a task it owns becomes ready (its dependencies just
 * completed). Process members have no poll loop of their own, so without this
 * a dependency chain stalls until the lead happens to notice.
 */
async function wakeForReadyTask(launch: TeamLaunch, worker: WorkerRuntime, entry: MemberEntry | undefined, tasks: Task[]): Promise<void> {
  if (!entry || entry.isActive || worker.turnInFlight || worker.autoContinue || !conversationService.hasSession(worker.sessionId)) return
  if (worker.lastResultAt === undefined || Date.now() - worker.lastResultAt < timing.unblockedTaskWakeDelayMs) return
  const unresolved = unresolvedTaskIds(tasks)
  const ready = tasks.find(task => task.owner === worker.member.name && task.status === 'pending' && !worker.wokenForTaskIds.has(task.id)
    && task.blockedBy.length > 0 && task.blockedBy.every(id => !unresolved.has(id)))
  if (!ready) return
  worker.wokenForTaskIds.add(ready.id)
  await deliverToWorker(launch, worker, [{
    from: 'task-list',
    text: `Task #${ready.id} assigned to you is now ready because its dependencies are complete: ${ready.subject}\nStart it now with TaskUpdate (status in_progress), and mark it completed when done.`,
    timestamp: new Date().toISOString(),
    read: false,
  }])
}

/** The user's slash command, sent as typed so the member's own CLI runs it. */
async function deliverCommandToWorker(launch: TeamLaunch, worker: WorkerRuntime, command: TeammateMessage): Promise<void> {
  const sequence = launch.controlSequence ?? 0
  const generation = worker.processGeneration ?? 0
  const fresh = () => !launch.stopped && !launch.pausePending && (launch.controlSequence ?? 0) === sequence && (worker.processGeneration ?? 0) === generation
  if (!fresh() || worker.turnInFlight) return
  return trackWorkerPowerOperation(worker, async () => {
    if (!fresh() || worker.turnInFlight) return
    if (worker.autoContinue) {
      // A retry was pending; the command takes that turn instead. Like any
      // stopped member it then waits to be woken, and the lead is told so.
      worker.failure ??= worker.autoContinue.reason
      worker.wakeNoticePending = true
    }
    cancelAutoContinue(worker)
    worker.turnInFlight = true
    worker.commandTurnPending = true
    let sent = false
    let rosterActivated = false
    const key = teammateMessageKey(command)
    const delivered = worker.deliveredMessageKeys ??= new Set()
    let trackedDelivery = false
    try {
      rosterActivated = await updateWorkerEntry(launch, worker, entry => ({ ...entry, isActive: true, terminated: false }), { sequence, generation })
      if (!fresh()) return
      let accepted = false
      try {
        accepted = await conversationService.sendMessage(worker.sessionId, command.text.trim(), undefined, {
          canSend: fresh,
          onCommitted: () => {
            trackedDelivery = true
            delivered.add(key)
          },
        })
      } catch (error) {
        console.error(`[TeamPlanRuntime] failed to deliver command to ${worker.member.name}:`, error)
        accepted = false
      }
      if (!accepted) return
      sent = true
      if (!fresh()) return
      await markMessagesAsReadByPredicate(worker.member.name, message => command.id
        ? message.id === command.id
        : message.from === command.from && message.timestamp === command.timestamp && message.text === command.text, launch.plan.teamName)
        .catch(error => console.error(`[TeamPlanRuntime] failed to mark command as read for ${worker.member.name}:`, error))
    } finally {
      try {
        if (!sent && rosterActivated && fresh()) {
          await updateWorkerEntry(launch, worker, entry => entry.isActive ? { ...entry, isActive: false } : entry, { sequence, generation })
        }
      } finally {
        if (trackedDelivery) delivered.delete(key)
        if (!sent && fresh()) {
          worker.commandTurnPending = false
          worker.turnInFlight = false
        }
      }
    }
  })
}

function isUserCommand(message: TeammateMessage): boolean {
  return message.from === 'user' && parseMemberCommand(message.text) !== null
}

function isObsoleteUserCommand(message: TeammateMessage, pausedAt: number): boolean {
  return isUserCommand(message) && Date.parse(message.timestamp) < pausedAt
}

export async function clearObsoleteTeamCommands(
  teamName: string,
  workers: Iterable<WorkerRuntime>,
  pausedAt: number,
): Promise<void> {
  const cleared = await Promise.all([...workers].map(({ member }) => markMessagesAsReadByPredicate(
    member.name, message => isObsoleteUserCommand(message, pausedAt), teamName,
  )))
  if (cleared.includes(false)) throw new TeamPlanError('Could not clear earlier team commands. Try again.', 503)
}

/** Whether this supervisor pass leaves these messages in the inbox (the rules in superviseLaunch). */
function isHeldThisPass(launch: TeamLaunch, worker: WorkerRuntime, messages: TeammateMessage[], leadAlive: boolean): boolean {
  if (launch.pausedAt !== undefined && !hasPausedLaunchResumeMessage(launch, messages)) return true
  if (worker.brief !== undefined && !messages.some(message => message.from === 'user' || isShutdownRequest(message.text))) return true
  return !conversationService.hasSession(worker.sessionId) && !leadAlive && !messages.some(message => message.from === 'user')
}

/**
 * Bring back a stopped member to run a command. The command resumes nothing,
 * so a member the user stopped still counts as stopped by the user once its
 * process is up: the lead hears so with the user's next message.
 */
async function restartForCommand(launch: TeamLaunch, worker: WorkerRuntime): Promise<void> {
  if (worker.starting) return
  const preserved = { user: worker.stoppedByUser === true, system: worker.stoppedBySystem === true }
  const sequence = launch.controlSequence ?? 0
  // A command runs on a paused member without resuming the team. Keep its
  // stop provenance visible during startup, then restore it even when startup
  // fails unless a newer pause took ownership meanwhile.
  worker.commandRestartStop = preserved
  try {
    await restartWorker(launch, worker, 'user', () => !launch.stopped && !launch.pausePending && (launch.controlSequence ?? 0) === sequence)
  } finally {
    if ((launch.controlSequence ?? 0) === sequence) {
      worker.stoppedByUser = preserved.user
      worker.stoppedBySystem = preserved.system
    }
    if (worker.commandRestartStop === preserved) worker.commandRestartStop = undefined
  }
}

/**
 * Give a member that has not started yet its approved instructions once one
 * of its tasks is ready, so it never works ahead of the dependencies the user
 * approved. A Stop or a server restart may have ended its idle process; it
 * starts again for this, as it would for a message.
 */
async function startWhenReady(launch: TeamLaunch, worker: WorkerRuntime, tasks: Task[], held: TeammateMessage[]): Promise<void> {
  if (worker.turnInFlight) return
  const ready = readyTasksOf(worker.member.name, tasks)
  if (ready.length === 0) return
  if (!conversationService.hasSession(worker.sessionId)) {
    void migrationMaintenance.track(restartWorker(launch, worker, 'message'))
    return
  }
  // The instructions already say what is ready; no separate wake follows.
  for (const task of ready) worker.wokenForTaskIds.add(task.id)
  // The members it depends on were told to send their results before
  // completing. When one did not, say so now rather than let this member find
  // out halfway through that it is working without its input.
  const teammates = new Set([...launch.workers.values()].map(other => other.member.name))
  const upstream = new Set(ready.flatMap(task => task.blockedBy).map(id => tasks.find(task => task.id === id)?.owner)
    .filter((owner): owner is string => !!owner && owner !== worker.member.name && teammates.has(owner)))
  const silent = [...upstream].filter(owner => !held.some(message => message.from === owner))
  const missing = silent.length > 0
    ? `\nNothing has reached you from ${silent.join(', ')} yet. If you need ${silent.length === 1 ? 'its' : 'their'} result, ask with SendMessage before you rely on it.`
    : ''
  // What the lead and teammates wrote while it waited (the results it depends
  // on) arrives with its instructions.
  await deliverToWorker(launch, worker, [...held, {
    from: 'task-list',
    text: `Ready now (dependencies complete): ${ready.map(task => `#${task.id} ${task.subject}`).join('; ')}${missing}`,
    timestamp: new Date().toISOString(),
    read: false,
  }])
}

function hasPausedLaunchResumeMessage(launch: TeamLaunch, messages: TeammateMessage[]): boolean {
  if (launch.pausedAt === undefined) return false
  return messages.some(message => {
    const at = Date.parse(message.timestamp)
    if (message.from === 'user') return at >= launch.pausedAt! && !isUserCommand(message)
    if (message.from !== TEAM_LEAD_NAME) return false
    // A runtime-owned interruption did not express the user's intent to stop
    // the team: once the lead is running again its next instruction resumes work.
    if (launch.pauseCause === 'system') return at >= launch.pausedAt!
    return launch.resumeAllowedAt !== undefined && at >= launch.resumeAllowedAt
  })
}

async function superviseLaunch(launch: TeamLaunch): Promise<void> {
  if (migrationMaintenance.isActive || launch.pausePending || launch.controlResuming) return
  const passSequence = launch.controlSequence ?? 0
  const team = readTeamFile(launch.plan.teamName)
  if (!team || incarnationOf(team) !== launch.plan.incarnationId) {
    await stopTeamPlanRuntime(launch.plan.planId)
    return
  }
  const leadAlive = conversationService.hasSession(launch.parentId)
  let tasks: Task[] | undefined
  for (const worker of launch.workers.values()) {
    // A restart in flight delivers on a later pass, once its process is ready;
    // it never holds up the rest of the team.
    if (!worker.released || launch.stopped || worker.starting) continue
    // A worker can be stopped without a result (its lead's session was closed
    // or reaped); keep the roster honest so the UI shows it as stopped.
    const entry = team.members.find(member => member.sessionId === worker.sessionId)
    if (!conversationService.hasSession(worker.sessionId)) {
      const hadTurnInFlight = worker.turnInFlight === true
      worker.turnInFlight = false
      worker.powerTurnPending = false
      worker.commandTurnPending = false
      worker.shutdownTurnPending = false
      if (hadTurnInFlight) powerActivityClock.changed()
      if (entry && entry.terminated !== true) {
        await updateWorkerEntry(launch, worker, current => ({ ...current, isActive: false, terminated: true }))
      }
    }
    // A command the user typed in this member's conversation has the member
    // to itself: nothing else reaches it until the command's turn ends, or the
    // CLI would fold that message into the command's turn and its outcome
    // would never reach the lead.
    if (worker.commandTurnPending) continue
    const pausedAt = launch.pausedAt
    const unread = (await readPendingWorkerMessages(worker, launch.plan.teamName)).filter(message =>
      pausedAt === undefined || !isObsoleteUserCommand(message, pausedAt),
    )
    if ((launch.controlSequence ?? 0) !== passSequence || launch.pausePending || launch.controlResuming) return
    // The command runs on the member's next idle turn, after what is ahead of
    // it in the inbox unless this pass holds that back anyway (a stopped team,
    // a member waiting on its dependencies, a stopped member without a lead).
    // It acts on this member's context and resumes nothing; what follows it
    // waits its turn.
    const commandAt = unread.findIndex(message => isUserCommand(message) && (launch.pausedAt === undefined || Date.parse(message.timestamp) >= launch.pausedAt))
    if (commandAt !== -1 && (commandAt === 0 || isHeldThisPass(launch, worker, unread.slice(0, commandAt), leadAlive))) {
      if (!conversationService.hasSession(worker.sessionId)) {
        void migrationMaintenance.track(restartForCommand(launch, worker))
        continue
      }
      if (worker.turnInFlight || entry?.isActive) continue
      await deliverCommandToWorker(launch, worker, unread[commandAt]!)
      continue
    }
    const messages = commandAt === -1 ? unread : unread.slice(0, commandAt)
    if (pausedAt !== undefined) {
      // Only a new instruction resumes a paused team: the user's own message to
      // a member, or the lead's once the user has spoken to it again.
      if (!hasPausedLaunchResumeMessage(launch, messages)) continue
      const fresh = () => !launch.stopped && (launch.controlSequence ?? 0) === passSequence && !launch.pausePending && !launch.controlResuming
      if (!await markSelectiveTeamResume(launch, pausedAt, fresh) || !fresh()) return
      launch.pausedAt = undefined
      launch.resumeAllowedAt = undefined
      powerActivityClock.changed()
    }
    if (launch.explicitResumeAt && worker.explicitResumeDeliveredAt !== launch.explicitResumeAt && !worker.controlHoldError && leadAlive) {
      tasks ??= await listTasks(getCanonicalTeamTaskListId(launch.plan.teamName)).catch(() => [])
      if (readyTasksOf(worker.member.name, tasks).length > 0) {
        if (worker.turnInFlight || entry?.isActive) continue
        await resumeDeferredTeamMember(launch, worker, passSequence)
        continue
      }
    }
    if (worker.controlHoldAt) {
      const freshInstruction = messages.some(message => {
        const at = Date.parse(message.timestamp)
        return message.from === 'user' ? at >= worker.controlHoldAt! : message.from === TEAM_LEAD_NAME && (launch.lastUserIntentAt ?? 0) > worker.controlHoldAt! && at >= launch.lastUserIntentAt!
      })
      if (!freshInstruction) continue
      worker.controlHoldAt = undefined
      worker.controlHoldError = false
    }
    // A member that waits on dependencies is started by its tasks, or by the
    // user writing to it. What the lead or a teammate sends it meanwhile (a
    // forwarded result, a broadcast) waits in its inbox and arrives with its
    // instructions; starting on such a message would undo the approved order.
    const held = worker.brief !== undefined && !messages.some(message => message.from === 'user' || isShutdownRequest(message.text))
    if (messages.length === 0 || held) {
      if (!leadAlive) continue
      tasks ??= await listTasks(getCanonicalTeamTaskListId(launch.plan.teamName)).catch(() => [])
      if (worker.brief !== undefined) await startWhenReady(launch, worker, tasks, messages)
      else await wakeForReadyTask(launch, worker, entry, tasks)
      continue
    }
    if (!conversationService.hasSession(worker.sessionId)) {
      const fromUser = messages.some(message => message.from === 'user')
      // Without a lead nobody coordinates the restarted member; a direct user
      // message is the exception.
      if (!leadAlive && !fromUser) continue
      void migrationMaintenance.track(restartWorker(launch, worker, fromUser ? 'user' : 'message'))
      continue
    }
    if (worker.turnInFlight) continue
    await deliverToWorker(launch, worker, messages)
  }
}

function startSupervisor(launch: TeamLaunch): void {
  if (launch.timer || migrationMaintenance.isActive) return
  launch.timer = setInterval(() => {
    if (launch.supervising || launch.stopped || migrationMaintenance.isActive) return
    launch.supervising = true
    void migrationMaintenance.track(superviseLaunch(launch))
      .catch(error => { console.error('[TeamPlanRuntime] team supervision failed', error) })
      .finally(() => { launch.supervising = false })
  }, SUPERVISOR_INTERVAL_MS)
  launch.timer.unref?.()
}

// ── Lifecycle hooks ─────────────────────────────────────────────────────────

async function sendTeamSnapshot(parentId: string, teamName: string, createdAt: number): Promise<void> {
  await conversationService.requestControl(parentId, { subtype: 'team_runtime_snapshot', team_name: teamName, created_at: createdAt })
}

/** Stop or a runtime interruption: every member stops now, nothing is lost, a later instruction resumes. */
function pauseLaunchesForLead(parentSessionId: string, cause: TeamRuntimePauseCause = 'user'): { paused: boolean; preservedSessionIds: ReadonlySet<string> } {
  leadStopRevisions.set(parentSessionId, (leadStopRevisions.get(parentSessionId) ?? 0) + 1)
  let paused = false
  const preservedSessionIds = new Set<string>()
  const resumingTeams = new Set([...launches.values()]
    .filter(launch => launch.parentId === parentSessionId && !launch.stopped && launch.running && launch.controlResuming)
    .map(launch => JSON.stringify([launch.plan.teamName, launch.plan.incarnationId])))
  for (const launch of launches.values()) {
    if (launch.parentId !== parentSessionId || launch.stopped || !launch.running) continue
    if (cause !== 'user' && resumingTeams.has(JSON.stringify([launch.plan.teamName, launch.plan.incarnationId]))) {
      // Runtime maintenance must not cancel the resume the user authorized.
      // Treat the whole team as resuming, never hold only one of its launches.
      for (const worker of launch.workers.values()) preservedSessionIds.add(worker.sessionId)
      for (const id of launch.children) preservedSessionIds.add(id)
      continue
    }
    if (!holdTeamRuntimeLaunch(launch, cause)) continue
    paused = true
    // No notice goes to the lead's mailbox: delivering it would start a lead
    // turn right after the user stopped everything. The user's next message
    // carries it instead (noteLeadUserMessage).
    void migrationMaintenance.track(mutateTeamFileAsync(launch.plan.teamName, team => {
      if (incarnationOf(team) !== launch.plan.incarnationId) return
      const sessions = new Set([...launch.workers.values()].map(worker => worker.sessionId))
      return { ...team, members: team.members.map(entry => entry.sessionId && sessions.has(entry.sessionId) ? { ...entry, isActive: false, ...(!conversationService.hasSession(entry.sessionId) ? { terminated: true } : {}) } : entry) }
    })).catch(error => console.error('[TeamPlanRuntime] cannot record the paused team', error))
  }
  return { paused, preservedSessionIds }
}

function restoreTeamRuntimeForLead(parentId: string): Promise<void> {
  const previous = leadRestorations.get(parentId)
  const restoration = (async () => {
    await previous?.catch(() => {})
    const ownedLaunch = () => getTeamRuntimeLaunches(parentId).find(launch => launch.running)
    if (!ownedLaunch()) await rehydrateTeamPlanRuntimesForSession(parentId)
    const launch = ownedLaunch()
    if (launch) await sendTeamSnapshot(parentId, launch.plan.teamName, launch.createdAt)
  })()
  leadRestorations.set(parentId, restoration)
  void migrationMaintenance.track(restoration)
    .then(() => { if (leadRestorations.get(parentId) === restoration) failedLeadRestorations.delete(parentId) })
    .catch(error => {
      if (leadRestorations.get(parentId) === restoration) failedLeadRestorations.add(parentId)
      console.error('[TeamPlanRuntime] cannot restore the team after a lead start', error)
    })
    .finally(() => { if (leadRestorations.get(parentId) === restoration) leadRestorations.delete(parentId) })
  return restoration
}

/** Restore and acknowledge the roster before a fresh user frame can release mail. */
export async function waitForTeamRuntimeLeadReady(parentId: string): Promise<void> {
  let pending = leadRestorations.get(parentId)
  if (!pending && failedLeadRestorations.has(parentId) && conversationService.hasSession(parentId)) pending = restoreTeamRuntimeForLead(parentId)
  while (pending) {
    await pending
    const current = leadRestorations.get(parentId)
    if (current === pending) return
    pending = current
  }
}

/**
 * The user just sent the lead a message. After a Stop this is what allows the
 * lead to resume the team. And whether the team was stopped, members ran into
 * errors (a usage limit, billing, the network, a crash) or an app restart ended
 * them, the lead is told once which members are not running: they keep their
 * saved conversations and do nothing until messaged, so a lead told to
 * "continue" would otherwise wait for them, or redo their work. The lead decides from the user's words whether
 * they go on; nothing is said at the Stop or failure itself, which would start
 * a lead turn the user did not ask for. A launch that failed is reported the
 * same way, once per failure: the lead is not told when it happens and would
 * otherwise take the team it proposed for one that is running.
 */
function workerStopState(worker: WorkerRuntime): { user: boolean; system: boolean } {
  if (worker.stoppedByUser === true || worker.stoppedBySystem === true) {
    return { user: worker.stoppedByUser === true, system: worker.stoppedBySystem === true }
  }
  return { user: worker.commandRestartStop?.user === true, system: worker.commandRestartStop?.system === true }
}

export async function noteLeadUserMessage(parentSessionId: string): Promise<void> {
  const intentAt = Date.now()
  const stopRevision = leadStopRevisions.get(parentSessionId) ?? 0
  const parentFresh = () => (leadStopRevisions.get(parentSessionId) ?? 0) === stopRevision
  await waitForTeamRuntimeLeadReady(parentSessionId)
  if (!parentFresh()) return
  const plan = await findTeamPlanForSession(parentSessionId).catch(() => null)
  if (!parentFresh()) return
  if (plan?.state === 'launch_failed' && !failedLaunchesNoticed.has(`${plan.planId}:${plan.revision}`)) {
    failedLaunchesNoticed.add(`${plan.planId}:${plan.revision}`)
    const error = plan.launch?.error?.trim()
    const failure = error && error.length > LAUNCH_ERROR_NOTICE_CHARS ? `${error.slice(0, LAUNCH_ERROR_NOTICE_CHARS)}…` : error
    const accepted = await conversationService.sendMessage(parentSessionId, teamLaunchFailedNotice(plan.teamName, !!plan.parentPlanId, failure), undefined, { synthetic: true, canSend: parentFresh })
    if (!accepted || !parentFresh()) failedLaunchesNoticed.delete(`${plan.planId}:${plan.revision}`)
  }
  for (const launch of launches.values()) {
    if (launch.parentId !== parentSessionId || launch.stopped) continue
    const sequence = launch.controlSequence ?? 0
    const fresh = () => parentFresh() && !launch.stopped && (launch.controlSequence ?? 0) === sequence
    if (!fresh()) continue
    launch.lastUserIntentAt = intentAt
    if (launch.pausedAt) launch.resumeAllowedAt = intentAt
    const waiting = [...launch.workers.values()].filter(worker => worker.released && worker.wakeNoticePending)
    if (waiting.length === 0) continue
    const stopStates = new Map(waiting.map(worker => [worker, workerStopState(worker)] as const))
    const stoppedByUser = waiting.some(worker => stopStates.get(worker)!.user)
    const stoppedBySystem = !stoppedByUser && waiting.some(worker => stopStates.get(worker)!.system)
    const stoppedByRestart = !stoppedByUser && !stoppedBySystem && waiting.every(worker => worker.stoppedByRestart && !worker.failure)
    const tasks = await listTasks(getCanonicalTeamTaskListId(launch.plan.teamName)).catch(() => [] as Task[])
    if (!fresh()) continue
    for (const worker of waiting) worker.wakeNoticePending = false
    const unresolved = unresolvedTaskIds(tasks)
    const lines = waiting.map(worker => {
      const open = tasks.filter(task => task.owner === worker.member.name && task.status !== 'completed')
      const label = worker.failure ? `${worker.member.name} (stopped on an error: ${worker.failure})`
        : stopStates.get(worker)!.system ? `${worker.member.name} (stopped by a runtime interruption)`
          : worker.stoppedByRestart && !stoppedByRestart ? `${worker.member.name} (stopped when the app restarted)` : worker.member.name
      // A member whose start failed is reported like any other failure.
      if (worker.brief !== undefined && !worker.failure) {
        const ready = readyTasksOf(worker.member.name, tasks)
        const blockers = [...new Set(open.flatMap(task => task.blockedBy.filter(id => unresolved.has(id))))]
        if (ready.length > 0) return `- ${label}: not started yet; ${ready.map(task => `#${task.id} ${task.subject}`).join('; ')} is ready for it, so message it to start`
        if (blockers.length > 0) return `- ${label}: not started yet; it starts by itself once ${blockers.map(id => `#${id}`).join(', ')} ${blockers.length === 1 ? 'is' : 'are'} completed, and messages to it wait until then`
        return `- ${label}: not started yet; no unfinished task`
      }
      return open.length > 0
        ? `- ${label}: ${open.map(task => `#${task.id} ${task.subject} (${task.status})`).join('; ')}`
        : `- ${label}: no unfinished task`
    })
    const accepted = await conversationService.sendMessage(
      parentSessionId,
      teamStoppedNotice(launch.plan.teamName, stoppedByUser ? 'user' : stoppedBySystem ? 'system' : stoppedByRestart ? 'restart' : 'error', lines),
      undefined,
      { synthetic: true, canSend: fresh },
    )
    if (fresh()) for (const worker of waiting) {
      if (accepted) worker.stoppedByRestart = false
      else worker.wakeNoticePending = true
    }
  }
}

/** Ordinary new messages retain selective wake semantics; they never run bulk resume. */
async function markSelectiveTeamResume(launch: TeamLaunch, pausedAt: number, fresh: () => boolean): Promise<boolean> {
  const name = launch.plan.teamName
  const identity = { leadSessionId: launch.parentId, incarnationId: launch.plan.incarnationId }
  return withTaskListLifecycleLock(getCanonicalTeamTaskListId(name), async () => {
    if (!fresh()) return false
    const current = await readTeamRuntimeControl(name, identity)
    if (!current || current.status === 'pausing' || current.status === 'resuming') return false
    const workers = getTeamRuntimeLaunches(launch.parentId, name)
      .filter(owner => owner.plan.incarnationId === identity.incarnationId)
      .flatMap(owner => [...owner.workers.values()])
    await clearObsoleteTeamCommands(name, workers, current.pausedAt ?? pausedAt)
    if (!fresh()) return false
    const resumed = await mutateTeamRuntimeControl(name, { ...identity, expectedEpoch: current.epoch }, control => {
      if (!fresh()) return undefined
      const { pauseCause: _pauseCause, ...rest } = control
      return { ...rest, status: 'partial', pauseBarrier: false, epoch: control.epoch + 1, error: undefined }
    })
    // The mutation returns the current record when its callback declines the
    // write. Only a committed transition owned by this same hold may release
    // the in-memory barrier; a concurrent user Stop keeps its new cause.
    if (!fresh() || resumed.epoch !== current.epoch + 1 || resumed.status !== 'partial' || resumed.pauseCause !== undefined) return false
    launch.pauseCause = undefined
    launch.preserveResumeBudget = false
    launch.automaticResume = false
    return true
  })
}

export function holdTeamRuntimeLaunch(launch: TeamLaunch, cause: TeamRuntimePauseCause = 'user', options: { interruptResuming?: boolean } = {}): boolean {
  if (launch.stopped) return false
  const activeCause = launch.pauseCause ?? (launch.pausedAt !== undefined || launch.controlResuming ? 'user' : undefined)
  if (cause !== 'user') {
    // A pause is a barrier until an explicit resume or fresh instruction.
    // Runtime events may not replace it, including an app-restart barrier,
    // or interrupt the resume it authorized.
    if (launch.controlResuming) {
      if (!options.interruptResuming) return false
    } else if (activeCause !== undefined || launch.pausedAt !== undefined || launch.pausePending) return false
  } else if (launch.pausePending && launch.pauseCause === 'user') return false
  launch.controlSequence = (launch.controlSequence ?? 0) + 1
  launch.pausedAt = Date.now()
  launch.pauseCause = cause
  launch.pausePending = true
  launch.controlError = undefined
  launch.controlResuming = false
  launch.explicitResumeAt = undefined
  launch.explicitResumeKey = undefined
  launch.resumeAllowedAt = undefined
  launch.automaticResume = false
  for (const worker of launch.workers.values()) {
    cancelAutoContinue(worker)
    worker.stoppedByUser = cause === 'user'
    worker.stoppedBySystem = cause === 'system'
    worker.commandRestartStop = undefined
    worker.wakeNoticePending = true
    worker.controlHoldAt = undefined
    worker.controlHoldError = false
    worker.commandTurnPending = false
    worker.shutdownTurnPending = false
    worker.shutdownRequestedAt = undefined
    worker.powerTurnPending = false
    worker.turnInFlight = false
  }
  powerActivityClock.changed()
  return true
}

export async function validateTeamRuntimeMember(worker: WorkerRuntime): Promise<void> {
  await resolveMemberRuntime(worker.member)
}

/** A resume starts only a ready, unfinished member, once. */
export async function resumeTeamRuntimeMember(launch: TeamLaunch, worker: WorkerRuntime, fresh: () => boolean, options: { preserveRetryBudget?: boolean; automatic?: boolean } = {}): Promise<boolean> {
  if (!fresh()) throw new TeamPlanError('Team control changed before member resume')
  if (launch.explicitResumeKey && worker.explicitResumeKey === launch.explicitResumeKey && conversationService.hasSession(worker.sessionId)) return false
  const tasks = await listTasks(getCanonicalTeamTaskListId(launch.plan.teamName))
  const ready = readyTasksOf(worker.member.name, tasks)
  if (!fresh()) throw new TeamPlanError('Team control changed before member resume')
  if (ready.length === 0) return false
  const entry = readTeamFile(launch.plan.teamName)?.members.find(member => member.sessionId === worker.sessionId)
  if ((entry?.isActive || worker.turnInFlight) && conversationService.hasSession(worker.sessionId)) return false
  const held = await readPendingWorkerMessages(worker, launch.plan.teamName)
  if (worker.commandTurnPending || held.some(isUserCommand)) throw new TeamPlanError(`${worker.member.name} has a command waiting; let it finish before resuming work`)
  if (!conversationService.hasSession(worker.sessionId) && !await restartWorker(launch, worker, options.preserveRetryBudget ? 'automatic' : 'user', fresh)) throw new TeamPlanError(`${worker.member.name} could not restart`)
  if (!fresh()) throw new TeamPlanError('Team control changed during member startup')
  worker.controlHoldAt = undefined
  worker.controlHoldError = false
  const resumeNotice = options.automatic
    ? '[Team runtime notice] This team was resumed automatically after a runtime interruption. Continue only your unfinished ready tasks'
    : '[Team runtime notice] The user explicitly resumed this team. Continue only your unfinished ready tasks'
  const accepted = await deliverToWorker(launch, worker, [...held, {
    from: 'team-runtime', timestamp: new Date().toISOString(),
    text: `${resumeNotice} (${ready.map(task => `#${task.id} ${task.subject}`).join('; ')}). Keep previous work and do not repeat completed tasks. Report results to the team lead.`,
  }], { preserveRetryBudget: options.preserveRetryBudget })
  if (!accepted || !fresh()) throw new TeamPlanError(`${worker.member.name} did not accept the resume instruction`)
  worker.explicitResumeDeliveredAt = launch.explicitResumeAt
  worker.explicitResumeKey = launch.explicitResumeKey
  return true
}

/** A newly ready dependency belongs to the same explicit human resume intent. */
async function resumeDeferredTeamMember(launch: TeamLaunch, worker: WorkerRuntime, sequence: number): Promise<void> {
  const fresh = () => admissionOpen(launch, sequence) && !launch.pausePending && !launch.controlResuming
  const identity = { leadSessionId: launch.parentId, incarnationId: launch.plan.incarnationId }
  const control = await readTeamRuntimeControl(launch.plan.teamName, identity)
  const key = control?.resume && JSON.stringify([identity.incarnationId, control.epoch, control.resume.requestId])
  if (!fresh() || !control?.resume || key !== launch.explicitResumeKey || control.resume.epoch !== control.epoch) return
  try {
    await mutateTeamRuntimeControl(launch.plan.teamName, { ...identity, expectedEpoch: control.epoch }, current => ({
      ...current, resume: { ...current.resume!, eligibleSessionIds: [...new Set([...current.resume!.eligibleSessionIds, worker.sessionId])] },
    }))
    if (!fresh()) return
    await validateTeamRuntimeMember(worker)
    if (!await resumeTeamRuntimeMember(launch, worker, fresh, { preserveRetryBudget: launch.preserveResumeBudget === true, automatic: launch.automaticResume === true }) || !fresh()) return
    await mutateTeamRuntimeControl(launch.plan.teamName, { ...identity, expectedEpoch: control.epoch }, current => ({
      ...current, resume: { ...current.resume!, startedSessionIds: [...new Set([...current.resume!.startedSessionIds, worker.sessionId])] },
    }))
  } catch (error) {
    if (!fresh()) return
    const message = error instanceof Error ? error.message : String(error)
    // Once delivered, retry only its receipt on an explicit retry. Re-sending
    // automatically could run the same task twice after a storage failure.
    const delivered = worker.explicitResumeKey === key && conversationService.hasSession(worker.sessionId)
    if (!delivered) await recordTeamRuntimeMemberFailure(launch, worker, message)
    await mutateTeamRuntimeControl(launch.plan.teamName, { ...identity, expectedEpoch: control.epoch }, current => ({
      ...current, status: 'partial', pauseBarrier: false, error: `Some members could not resume: ${worker.member.name}: ${message}`,
      ...(delivered ? {} : { memberErrors: { ...current.memberErrors, [worker.sessionId]: message } }),
    }))
  }
}

export async function recordTeamRuntimeMemberFailure(launch: TeamLaunch, worker: WorkerRuntime, error: string): Promise<void> {
  worker.controlHoldAt = Date.now()
  worker.controlHoldError = true
  await updateWorkerEntry(launch, worker, entry => ({ ...entry, isActive: false, lastError: error, ...(!conversationService.hasSession(worker.sessionId) ? { terminated: true } : {}) }))
}

let hooksInstalled = false
function ensureRuntimeHooks(): void {
  if (hooksInstalled) return
  hooksInstalled = true
  teamService.setWorkerStartingCheck((teamName, incarnationId, sessionId) =>
    [...launches.values()].some(launch => !launch.stopped && launch.plan.teamName === teamName && launch.plan.incarnationId === incarnationId &&
      [...launch.workers.values()].some(worker => worker.sessionId === sessionId && worker.starting)),
  )
  conversationService.addTeamRuntimeListener({
    leadInterrupted: pauseLaunchesForLead,
    sessionStarted: (sessionId, { isTeamWorker }) => {
      // A lead that restarted (provider/permission change, crash, reopen, app
      // restart) lost its in-memory roster; give it back so it can keep
      // coordinating, re-owning the team first if the server restarted.
      const ownedLaunch = () => [...launches.values()].find(item => item.parentId === sessionId && item.running && !item.stopped)
      // Workers never lead a team; skip the disk scan a re-own needs.
      if (!ownedLaunch() && isTeamWorker) return
      void restoreTeamRuntimeForLead(sessionId)
        .then(async () => {
          if (!ownedLaunch()) return
          const { requestAutomaticTeamResume } = await import('./teamRuntimeControlService.js')
          await requestAutomaticTeamResume(sessionId)
        })
        .catch(error => console.error('[TeamPlanRuntime] cannot resume the team after a lead start', error))
    },
  })
}

// ── Public lifecycle ────────────────────────────────────────────────────────

export type TeamMemberRuntimeChange = { providerId: string | null; modelId: string; effortLevel?: string }

export function isReviewedTeamWorker(team: TeamFile, entry: MemberEntry): boolean {
  return entry.agentId !== team.leadAgentId && (entry.planMemberId !== undefined || (team.reviewRequired === true && entry.backendType === 'process'))
}

export function reviewedTeamMembersStopped(team: TeamFile, owners: TeamLaunch[]): boolean {
  // Check the roster too: a bad archive can leave a live process without an owner.
  return !owners.some(owner => owner.pausePending || owner.controlResuming || owner.controlError ||
    [...owner.workers.values()].some(worker => worker.starting || conversationService.hasSession(worker.sessionId))) &&
    !team.members.some(entry => isReviewedTeamWorker(team, entry) && (!entry.sessionId || conversationService.hasSession(entry.sessionId)))
}

/** Saving a paused member changes its approved runtime, never its process. */
export async function changeTeamMemberRuntime(
  teamName: string,
  agentId: string,
  change: TeamMemberRuntimeChange,
  identity: TeamMemberRuntimeIdentity,
): Promise<{ agentId: string; name: string; model: string; providerId: string | null; providerName: string }> {
  const team = readTeamFile(teamName)
  const actual = team && teamControlIdentity(team)
  if (!team || actual?.leadSessionId !== identity.leadSessionId || actual.incarnationId !== identity.incarnationId) throw new TeamPlanError('Team identity changed; refresh before saving')
  await rehydrateTeamPlanRuntimesForSession(identity.leadSessionId, { teamName, allowPartialArchives: true })
  const name = agentId.includes('@') ? agentId.slice(0, agentId.lastIndexOf('@')) : agentId
  if (agentId.includes('@') && agentId !== `${name}@${teamName}`) throw new TeamPlanError('Member identity changed')
  const owners = getTeamRuntimeLaunches(identity.leadSessionId, teamName).filter(owner => owner.running && owner.plan.incarnationId === identity.incarnationId)
  const launch = owners.find(owner => [...owner.workers.values()].some(worker => worker.member.name === name && worker.sessionId === identity.sessionId))
  const worker = launch && [...launch.workers.values()].find(worker => worker.member.name === name && worker.sessionId === identity.sessionId)
  if (!launch || !worker) throw new TeamPlanError('Member identity changed; refresh before saving')
  const requested = { ...worker.member.runtime, providerId: change.providerId ?? CLAUDE_OFFICIAL_PROVIDER_ID, modelId: change.modelId.trim() }
  if (change.effortLevel === undefined) delete requested.effortLevel
  else requested.effortLevel = change.effortLevel
  let resolved: Awaited<ReturnType<typeof resolveMemberRuntime>>
  try { resolved = await resolveMemberRuntime({ ...worker.member, runtime: requested }) }
  catch (error) { throw new TeamPlanError(error instanceof Error ? error.message : String(error), 400) }
  await withTaskListLifecycleLock(getCanonicalTeamTaskListId(teamName), async () => {
    const roster = readTeamFile(teamName)
    const entry = roster?.members.find(member => member.name === name && member.sessionId === identity.sessionId && member.planMemberId === worker.member.id)
    const control = await readTeamRuntimeControl(teamName, identity)
    if (!roster || !entry || !control || launch.stopped || control.revision !== identity.expectedRevision) throw new TeamPlanError('Team control changed; refresh before saving')
    const currentOwners = getTeamRuntimeLaunches(identity.leadSessionId, teamName).filter(owner => owner.plan.incarnationId === identity.incarnationId)
    if (control.status !== 'paused' || !reviewedTeamMembersStopped(roster, currentOwners)) throw new TeamPlanError('Pause the team and wait for every member to stop before changing a model')
    // Reserve the revision before writing either snapshot. A failed/interrupted
    // save cannot leave an old client revision valid for a second mutation.
    await mutateTeamRuntimeControl(teamName, { ...identity, expectedRevision: control.revision }, current => ({ ...current }))
    launch.plan = await setRunningMemberRuntime(teamName, launch.plan.planId, worker.member.id, resolved.runtime, resolved.providerName)
    worker.member = { ...worker.member, runtime: resolved.runtime, providerName: resolved.providerName }
    await mutateTeamFileAsync(teamName, current => {
      if (teamControlIdentity(current).incarnationId !== identity.incarnationId) throw new TeamPlanError('Team identity changed during save')
      const index = current.members.findIndex(member => member.sessionId === identity.sessionId && member.planMemberId === worker.member.id)
      if (index === -1) throw new TeamPlanError('Member identity changed during save')
      const members = [...current.members]
      const next = { ...members[index]!, model: resolved.runtime.modelId, providerId: resolved.runtime.providerId, providerName: resolved.providerName }
      if (resolved.runtime.effortLevel === undefined) delete next.effortLevel
      else next.effortLevel = resolved.runtime.effortLevel
      members[index] = next
      return { ...current, members }
    })
  })
  return { agentId, name, model: resolved.runtime.modelId, providerId: resolved.runtime.providerId === CLAUDE_OFFICIAL_PROVIDER_ID ? null : resolved.runtime.providerId, providerName: resolved.providerName }
}

export function stopTeamPlanRuntime(planId: string, expectedLifecycle?: TaskListLifecycleToken): Promise<void> {
  if (!launches.has(planId)) return Promise.resolve()
  const operation = stopTeamPlanRuntimeOnce(planId, expectedLifecycle)
  stoppingOperations.add(operation)
  void operation.finally(() => {
    stoppingOperations.delete(operation)
    powerActivityClock.changed()
  }).catch(() => {})
  return operation
}

async function stopTeamPlanRuntimeOnce(planId: string, expectedLifecycle?: TaskListLifecycleToken): Promise<void> {
  const launch = launches.get(planId)
  if (!launch) return
  launch.stopped = true
  powerActivityClock.changed()
  if (launch.timer) clearInterval(launch.timer)
  for (const worker of launch.workers.values()) {
    cancelAutoContinue(worker)
    worker.turnInFlight = false
    worker.powerTurnPending = false
  }
  launches.delete(planId)
  if (expectedLifecycle) {
    await Promise.all(launch.children.map(id => conversationService.stopSessionAndWait(id, undefined, { keepTeamWorkers: true, requireExit: true })))
    await Promise.all([...launch.workers.values()].map(worker => worker.starting))
  } else {
    await Promise.allSettled(launch.children.map(id => conversationService.stopSessionAndWait(id)))
  }
  const plan = launch.plan
  const listId = getCanonicalTeamTaskListId(plan.teamName)
  await withTaskListLifecycleLock(listId, async () => {
    if (expectedLifecycle && !await matchesTeamLifecycle(listId, expectedLifecycle)) return
    const team = readTeamFile(plan.teamName)
    if (!team || incarnationOf(team) !== plan.incarnationId) return
    await mutateTeamFileAsync(plan.teamName, current => {
      if (incarnationOf(current) !== plan.incarnationId) return
      return { ...current, members: current.members.flatMap(member => {
        if (!member.sessionId || !launch.children.includes(member.sessionId)) return [member]
        return launch.released ? [{ ...member, isActive: false, terminated: true }] : []
      }) }
    })
    if (launch.released) {
      const tasks = await listTasks(getCanonicalTeamTaskListId(plan.teamName))
      for (const task of tasks.filter(task => task.metadata?.teamPlanId === plan.planId && task.status === 'in_progress')) {
        await updateTask(getCanonicalTeamTaskListId(plan.teamName), task.id, { metadata: { ...task.metadata, teamRuntimeInterrupted: true } })
      }
      return
    }
    // Nothing started, so the team goes back to how it was before approval.
    // Tasks left behind read as work in progress, and a plan revised before it
    // is approved again would leave them unfinished for good.
    for (const id of launch.createdTaskIds) {
      await deleteTask(getCanonicalTeamTaskListId(plan.teamName), id)
        .catch(error => console.error(`[TeamPlanRuntime] cannot take back task #${id} of a launch that did not start`, error))
    }
    const hasOtherReleasedLaunch = getTeamRuntimeLaunches(plan.sessionId, plan.teamName)
      .some(other => other.plan.incarnationId === plan.incarnationId && (other.running || other.released))
    if (!hasOtherReleasedLaunch) {
      await deleteTeamRuntimeControlIfUnstarted(plan.teamName, teamControlIdentity(team))
        .catch(error => console.error('[TeamPlanRuntime] cannot reset runtime control of a launch that did not start', error))
    }
  })
}

export async function launchTeamPlanRuntime(plan: TeamPlanRecord): Promise<{ memberIds: Record<string, string> }> {
  migrationMaintenance.assertAvailable()
  const approved = plan.approvedSnapshot
  if (!approved || approved.revision !== plan.revision - 1 || plan.state !== 'launching') throw new Error('Team plan is not approved for launch')
  ensureRuntimeHooks()
  await conversationService.waitForTeamWorkersStopped(plan.sessionId)
  const durable = await readTeamPlan(plan.teamName)
  if (!durable || durable.planId !== plan.planId || durable.incarnationId !== plan.incarnationId || durable.state !== 'launching' || durable.revision !== plan.revision || durable.approvedSnapshot?.requestId !== approved.requestId) throw new Error('Team launch authorization has been revoked')
  if (launches.has(plan.planId)) throw new Error('Team plan already has a launch in progress')
  if (!conversationService.hasSession(plan.sessionId)) throw new Error('Team leader must be connected before launching')
  const members = approved.members
  const launch: TeamLaunch = {
    parentId: plan.sessionId, plan, createdAt: 0, released: false, running: false, children: [], workers: new Map(),
    supervising: false, stopped: false, permissionMode: conversationService.getSessionPermissionMode(plan.sessionId), createdTaskIds: [],
  }
  launches.set(plan.planId, launch)
  powerActivityClock.changed()
  const memberIds: Record<string, string> = {}
  let taskMapping: Record<string, string> = {}
  let executionStarted = false
  try {
    await withTaskListLifecycleLock(getCanonicalTeamTaskListId(plan.teamName), async () => {
      const team = readTeamFile(plan.teamName)
      if (!team || team.leadSessionId !== plan.sessionId || incarnationOf(team) !== plan.incarnationId) throw new Error('Team generation no longer exists')
      const control = await ensureTeamRuntimeControl(plan.teamName, teamControlIdentity(team), teamRuntimeOwnerId, { approvedLaunch: true })
      if (control.status !== 'running') throw new TeamPlanError('Resume the paused team before adding members')
      await mutateTeamFileAsync(plan.teamName, current => {
        if (incarnationOf(current) !== plan.incarnationId) throw new TeamPlanError('Team generation changed during launch')
        launch.createdAt = current.createdAt
        return { ...current, reviewRequired: true }
      })
    })
    taskMapping = await materializeTasks(plan, launch.createdTaskIds)
    // Every member's process starts now, but one whose tasks all wait on other
    // tasks gets its instructions only once one of them is ready. Handing them
    // out at once let members start before the work they depend on existed.
    const startingTasks = await listTasks(getCanonicalTeamTaskListId(plan.teamName))
    const waiting = new Set(members.filter(member => waitsForDependencies(member.name, startingTasks)).map(member => member.id))
    await startTeamWorkersBarrier(members, async member => {
      if (launch.stopped || !conversationService.hasSession(plan.sessionId)) throw new Error('Team launch cancelled')
      const id = randomUUID()
      launch.children.push(id)
      memberIds[member.id] = id
      const worker: WorkerRuntime = { member, sessionId: id, released: false, autoContinueAttempts: 0, restartHistory: [], restartsExhausted: false, wokenForTaskIds: new Set() }
      launch.workers.set(member.id, worker)
      // Which of possibly many members failed is what the user needs first.
      await startWorkerProcess(launch, worker, false).catch(error => {
        throw new Error(`${member.name} did not start: ${error instanceof Error ? error.message : String(error)}`)
      })
      return id
    }, async (member, id) => {
      if (launch.stopped || !conversationService.hasSession(plan.sessionId)) throw new Error('Team launch cancelled')
      // All processes are ready by the time the first release is reached.
      if (member === members[0]) {
        await withTaskListLifecycleLock(getCanonicalTeamTaskListId(plan.teamName), async () => {
          await mutateTeamFileAsync(plan.teamName, team => {
            if (incarnationOf(team) !== plan.incarnationId) throw new Error('Team generation changed during launch')
            for (const entry of members) {
              if (team.members.some(old => old.name === entry.name)) throw new Error(`Member already exists: ${entry.name}`)
              team.members.push({ agentId: `${entry.name}@${plan.teamName}`, name: entry.name, agentType: entry.agentType,
                model: entry.runtime.modelId, providerId: entry.runtime.providerId, providerName: typeof entry.providerName === 'string' ? entry.providerName : undefined, effortLevel: entry.runtime.effortLevel,
                planMemberId: entry.id, joinedAt: Date.now(), tmuxPaneId: '', cwd: plan.workDir, subscriptions: [],
                sessionId: memberIds[entry.id], backendType: 'process',
                ...(waiting.has(entry.id) ? { isActive: false, awaitingDependencies: true } : { isActive: true }) })
            }
            return team
          })
        })
        await sendTeamSnapshot(plan.sessionId, plan.teamName, launch.createdAt).catch(error => {
          throw new Error(`The team lead did not take over the team: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
      const brief = memberBrief(member, members, approved.tasks, taskMapping)
      await withTaskListLifecycleLock(getCanonicalTeamTaskListId(plan.teamName), async () => {
        const latest = await readTeamPlan(plan.teamName)
        if (launch.stopped || !latest || latest.planId !== plan.planId || latest.incarnationId !== plan.incarnationId || latest.state !== 'launching' || latest.revision !== plan.revision || latest.approvedSnapshot?.requestId !== approved.requestId) throw new Error('Team launch authorization has been revoked')
        executionStarted = true
        launch.released = true
        const worker = launch.workers.get(member.id)
        if (waiting.has(member.id)) {
          // The supervisor delivers it when a task is ready (startWhenReady).
          if (worker) {
            worker.brief = brief
            worker.released = true
          }
          return
        }
        if (worker) {
          worker.powerTurnPending = true
          worker.turnInFlight = true
        }
        const sent = await conversationService.sendMessage(id, brief, undefined, { canSend: () => !launch.stopped })
        if (!sent) {
          if (worker) {
            worker.powerTurnPending = false
            worker.turnInFlight = false
          }
          throw new Error(`Failed to release ${member.name}`)
        }
        if (worker) worker.released = true
      })
    }, id => conversationService.stopSessionAndWait(id))

    // One supervisor owns each worker inbox. SDK serializes user turns; a worker
    // remains connected while idle and wakes when another teammate writes.
    launch.running = true
    powerActivityClock.changed()
    startSupervisor(launch)
    const waitingNames = members.filter(member => waiting.has(member.id)).map(member => member.name)
    await conversationService.sendMessage(plan.sessionId, teamLaunchedNotice(plan.teamName, waitingNames), undefined, { synthetic: true })
    return { memberIds }
  } catch (error) {
    await stopTeamPlanRuntime(plan.planId)
    if (executionStarted) throw new TeamPlanExecutionInterruptedError(error instanceof Error ? error.message : String(error))
    throw error
  }
}

/**
 * A launch whose owner was lost: the app or its server stopped mid-launch.
 * Members join the roster just before the first of them is instructed, so with
 * none of them there and none of its tasks touched, nothing started. Its tasks
 * are taken back, as a failed launch's are, and it can be approved again.
 * Returns whether it had not started.
 */
export async function reclaimUnstartedLaunch(plan: TeamPlanRecord): Promise<boolean> {
  const listId = getCanonicalTeamTaskListId(plan.teamName)
  return withTaskListLifecycleLock(listId, async () => {
    const team = readTeamFile(plan.teamName)
    if (!team || incarnationOf(team) !== plan.incarnationId) return false
    const names = new Set((plan.approvedSnapshot?.members ?? plan.members).map(member => member.name))
    if (team.members.some(member => names.has(member.name))) return false
    const tasks = (await listTasks(listId)).filter(task => task.metadata?.teamPlanId === plan.planId)
    if (tasks.some(task => task.status !== 'pending')) return false
    for (const task of tasks) await deleteTask(listId, task.id)
    await deleteTeamRuntimeControlIfUnstarted(plan.teamName, teamControlIdentity(team))
      .catch(error => console.error('[TeamPlanRuntime] cannot reset runtime control of an unstarted launch', error))
    return true
  })
}

/** Keep released teams resumable while preventing every supervisor wake. */
export async function quiesceTeamPlanRuntimesForMigration(): Promise<void> {
  const parents = new Set([...launches.values()].map(launch => launch.parentId))
  const { pauseReviewedTeamsForParent } = await import('./teamRuntimeControlService.js')
  for (const parent of parents) {
    // Unlike a live runtime interruption, migration may fence an in-flight
    // resume. Persist the system barrier before sessions stop, suppress the
    // in-process automatic retry, and abort quiescence if the barrier failed.
    await pauseReviewedTeamsForParent(parent, 'system', {
      interruptResuming: true,
      requestAutomaticResume: false,
      throwOnError: true,
    })
  }
  for (const launch of launches.values()) {
    if (launch.timer) clearInterval(launch.timer)
    launch.timer = undefined
    for (const worker of launch.workers.values()) cancelAutoContinue(worker)
    if (launch.running) continue
    launch.stopped = true
    const current = await readTeamPlan(launch.plan.teamName)
    if (current?.planId === launch.plan.planId && current.state === 'launching') {
      await mutateTeamPlan(current.teamName, { ...current, expectedRevision: current.revision }, plan => ({
        ...plan, state: launch.released ? 'interrupted' : 'cancelled',
        launch: { ...plan.launch, status: 'failed', executionStarted: launch.released, error: 'Team startup stopped for data migration.' },
      }))
    }
  }
}

const recoveries = new Map<string, { plan: TeamPlanRecord; operation: Promise<TeamPlanRecord | null> }>()

export function isTeamPlanRecoveryPending(team: { teamName: string; incarnationId: string }): boolean {
  return [...recoveries.values()].some(({ plan }) => plan.teamName === team.teamName && plan.incarnationId === team.incarnationId)
}

export async function recoverTeamPlanRuntime(plan: TeamPlanRecord, action: TeamPlanAction): Promise<TeamPlanRecord> {
  if (recoveries.has(plan.planId)) throw new TeamPlanError('Team recovery is already in progress')
  const recovery = migrationMaintenance.track(restoreTeamPlanRuntime(plan, action))
  recoveries.set(plan.planId, { plan, operation: recovery })
  try {
    const restored = await recovery
    if (!restored) throw new TeamPlanError('The original team could not be restored', 422)
    return restored
  } finally {
    recoveries.delete(plan.planId)
  }
}

export async function rehydrateTeamPlanRuntime(plan: TeamPlanRecord): Promise<boolean> {
  if (plan.state !== 'running') return false
  return Boolean(await (recoveries.get(plan.planId)?.operation ?? restoreTeamPlanRuntime(plan)))
}

function reviewedWorkerEntry(team: TeamFile, plan: TeamPlanRecord, member: TeamPlanMember): MemberEntry | undefined {
  const savedId = plan.launch?.memberIds?.[member.id]
  return team.members.find(entry => entry.agentId !== team.leadAgentId && entry.name === member.name &&
    entry.backendType === 'process' && entry.sessionId &&
    (savedId ? entry.sessionId === savedId && (entry.planMemberId === undefined || entry.planMemberId === member.id) : entry.planMemberId === member.id))
}

async function canRestoreReviewedWorker(entry: MemberEntry): Promise<boolean> {
  // A worker still waiting for its first assignment has no conversation yet.
  const id = entry.sessionId!
  return entry.awaitingDependencies === true || conversationService.hasSession(id) || !!await sessionService.findSessionFile(id)
}

const restoreQueues = new Map<string, Promise<void>>()

// A start hook, a control-view read and an explicit recovery may all ask for
// the same plan at once. Serialize their restoration so they cannot construct
// and overwrite different owners for one launch.
async function restoreTeamPlanRuntime(plan: TeamPlanRecord, action?: TeamPlanAction, strict = false): Promise<TeamPlanRecord | null> {
  const previous = restoreQueues.get(plan.planId) ?? Promise.resolve()
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const queued = previous.catch(() => {}).then(() => held)
  restoreQueues.set(plan.planId, queued)
  await previous.catch(() => {})
  try {
    return await restoreTeamPlanRuntimeOnce(plan, action, strict)
  } finally {
    release()
    if (restoreQueues.get(plan.planId) === queued) restoreQueues.delete(plan.planId)
  }
}

// Rebuild the supervisor without starting member processes or sending work.
async function restoreTeamPlanRuntimeOnce(plan: TeamPlanRecord, action?: TeamPlanAction, strict = false): Promise<TeamPlanRecord | null> {
  if (migrationMaintenance.isActive) {
    if (action) throw new TeamPlanError('Team recovery is temporarily unavailable', 503)
    return null
  }
  if (!plan.approvedSnapshot) return null
  const existing = launches.get(plan.planId)
  if (!action && !strict && existing) return plan
  const team = readTeamFile(plan.teamName)
  if (!team || team.leadSessionId !== plan.sessionId || incarnationOf(team) !== plan.incarnationId) return null
  if (action && !plan.approvedSnapshot.members.every(member => reviewedWorkerEntry(team, plan, member))) return null
  if (existing?.running && strict && existing.workers.size === plan.approvedSnapshot.members.length &&
      plan.approvedSnapshot.members.every(member => {
        const known = existing.workers.get(member.id)
        return known?.member.name === member.name && known.sessionId === reviewedWorkerEntry(team, plan, member)?.sessionId
      })) return plan
  const identity = teamControlIdentity(team)
  const priorControl = await readTeamRuntimeControl(plan.teamName, identity)
  const hasOwner = getTeamRuntimeLaunches(plan.sessionId, plan.teamName).some(owner => owner.running && owner.plan.incarnationId === plan.incarnationId)
  if (action && hasOwner && priorControl?.status !== 'paused') throw new TeamPlanError('Pause the team before recovering its members')
  const priorPauseCause = priorControl ? effectiveTeamRuntimePauseCause(priorControl) : undefined
  const pausedByUser = priorPauseCause === 'user'
  const pausedBySystem = priorPauseCause === 'system'
  const workers = new Map<string, WorkerRuntime>()
  let taskMapping: Record<string, string> | undefined
  for (const member of plan.approvedSnapshot.members) {
    const entry = reviewedWorkerEntry(team, plan, member)
    if (!entry?.sessionId) {
      if (strict) return null
      continue
    }
    const sessionId = entry.sessionId
    const known = existing?.workers.get(member.id)
    if (known?.sessionId === sessionId) {
      workers.set(member.id, known)
      continue
    }
    const worker: WorkerRuntime = { member, sessionId, stoppedByUser: pausedByUser, ...(pausedBySystem ? { stoppedBySystem: true } : {}), released: true, autoContinueAttempts: 0, restartHistory: [], restartsExhausted: false, wokenForTaskIds: new Set() }
    // The restart ended a member that was still at work. Nothing wakes it by
    // itself, and the lead would wait for its report: the user's next message
    // tells the lead to wake it (noteLeadUserMessage).
    if (entry.terminated !== true && !conversationService.hasSession(sessionId)) {
      worker.wakeNoticePending = true
      worker.stoppedByRestart = true
    }
    // Still waiting for its first ready task: rebuild the instructions it was approved with.
    if (entry.awaitingDependencies === true) {
      taskMapping ??= Object.fromEntries((await listTasks(getCanonicalTeamTaskListId(plan.teamName)).catch(() => [] as Task[]))
        .filter(task => task.metadata?.teamPlanId === plan.planId && typeof task.metadata?.teamPlanTaskId === 'string')
        .map(task => [task.metadata!.teamPlanTaskId as string, task.id]))
      worker.brief = memberBrief(member, plan.approvedSnapshot.members, plan.approvedSnapshot.tasks, taskMapping)
    }
    workers.set(member.id, worker)
  }
  if (workers.size === 0) return null
  // Do not mutate runtime-control.json before explicit recover passes validation.
  let control = action ? priorControl : await ensureTeamRuntimeControl(plan.teamName, identity, teamRuntimeOwnerId, { recoverOwner: !hasOwner })
  const bySession = new Map([...workers.values()].map(worker => [worker.sessionId, worker.member]))
  const syncRoster = () => mutateTeamFileAsync(plan.teamName, current => {
    if (incarnationOf(current) !== plan.incarnationId) return
    return { ...current, members: current.members.map(entry => {
      const { sessionId } = entry
      if (!sessionId) return entry
      const member = bySession.get(sessionId)
      if (!member) return entry
      const next = { ...entry, model: member.runtime.modelId, providerId: member.runtime.providerId, providerName: member.providerName, effortLevel: member.runtime.effortLevel }
      return !conversationService.hasSession(sessionId) ? { ...next, isActive: false, terminated: true } : next
    }) }
  })
  let pausedAt = control ? (control.pausedAt ?? control.updatedAt) : undefined
  // Do not publish recovery until stale commands are out of the live inboxes.
  const restoredPlan = action ? await mutateTeamPlan(plan.teamName, action, async current => {
    const latest = await readTeamRuntimeControl(plan.teamName, identity)
    const stillHasOwner = getTeamRuntimeLaunches(plan.sessionId, plan.teamName).some(owner => owner.running && owner.plan.incarnationId === plan.incarnationId)
    if (latest?.revision !== priorControl?.revision || latest?.status !== priorControl?.status) {
      throw new TeamPlanError('Team control changed; refresh before continuing')
    }
    if (stillHasOwner && latest?.status !== 'paused') {
      throw new TeamPlanError('Pause the team before recovering its members')
    }
    const roster = readTeamFile(plan.teamName)
    if (!roster || incarnationOf(roster) !== plan.incarnationId) throw new TeamPlanError('The original team could not be restored', 422)
    for (const member of plan.approvedSnapshot!.members) {
      const entry = reviewedWorkerEntry(roster, plan, member)
      if (!entry || entry.sessionId !== workers.get(member.id)?.sessionId || !await canRestoreReviewedWorker(entry)) {
        throw new TeamPlanError('The original team could not be restored', 422)
      }
    }
    const clearBefore = latest ? (latest.status === 'running' ? Date.now() : latest.pausedAt ?? latest.updatedAt) : Date.now()
    await clearObsoleteTeamCommands(plan.teamName, workers.values(), clearBefore)
    control = await ensureTeamRuntimeControl(plan.teamName, identity, teamRuntimeOwnerId, { recoverOwner: !stillHasOwner })
    pausedAt = control.pausedAt ?? control.updatedAt
    await syncRoster()
    return { ...current, state: 'running', launch: { ...current.launch, status: 'running', error: undefined } }
  }) : plan
  if (strict) await syncRoster()
  const registered = launches.get(plan.planId)
  if (registered) {
    if (strict && registered.running && registered.plan.incarnationId === plan.incarnationId) {
      for (const [id, worker] of workers) {
        if (!registered.workers.has(id)) registered.workers.set(id, worker)
      }
      registered.children = [...new Set([...registered.children, ...bySession.keys()])]
    }
    return restoredPlan
  }
  ensureRuntimeHooks()
  const launchPauseCause = control ? effectiveTeamRuntimePauseCause(control) : undefined
  const launch: TeamLaunch = {
    parentId: plan.sessionId, plan: restoredPlan, createdAt: team.createdAt, released: true, running: true,
    ...(launchPauseCause ? { pausedAt, pauseCause: launchPauseCause } : {}),
    children: [...bySession.keys()], workers, supervising: false, stopped: false,
    permissionMode: conversationService.getSessionPermissionMode(plan.sessionId), createdTaskIds: [],
  }
  launches.set(plan.planId, launch)
  if (!action && !strict) await syncRoster().catch(error => {
    logForDebugging(`[TeamPlanRuntime] Could not refresh roster for ${plan.planId}: ${error}`, { level: 'warn' })
  })
  startSupervisor(launch)
  return restoredPlan
}

async function readArchivedTeamPlans(current: TeamPlanRecord): Promise<TeamPlanRecord[]> {
  const dir = getTeamDir(current.teamName)
  const plans: TeamPlanRecord[] = []
  for (const file of await readdir(dir)) {
    if (!/^plan-[a-f0-9-]{36}\.json$/i.test(file)) continue
    try {
      const plan = teamPlanRecordSchema.parse(JSON.parse(await readFile(join(dir, file), 'utf8')))
      if (plan.teamName === current.teamName && plan.sessionId === current.sessionId && plan.incarnationId === current.incarnationId &&
          file === `plan-${plan.planId}.json` && plan.planId !== current.planId) plans.push(plan)
    } catch {
      // Resume checks required archives against the parent links and roster.
    }
  }
  return plans
}

/** Validate the named team even when a view already restored some of its workers. */
export async function restoreReviewedTeamForResume(team: TeamFile): Promise<TeamLaunch[]> {
  const identity = teamControlIdentity(team)
  const incomplete = () => new TeamPlanError('Could not restore all team members. Try again.', 503)
  const current = await readTeamPlan(team.name)
  if (!current || current.teamName !== team.name || current.sessionId !== identity.leadSessionId || current.incarnationId !== identity.incarnationId) throw incomplete()
  const plans = new Map([current, ...await readArchivedTeamPlans(current)].map(plan => [plan.planId, plan]))
  const parents = new Set<string>()
  for (let id = current.parentPlanId; id !== undefined;) {
    const parent = plans.get(id)
    if (id === current.planId || !parent || parent.state !== 'running' || parents.has(id)) throw incomplete()
    parents.add(id)
    id = parent.parentPlanId
  }
  const running = [...plans.values()].filter(plan => plan.state === 'running' && (
    plan.planId === current.planId || parents.has(plan.planId) ||
    plan.approvedSnapshot?.members.some(member => reviewedWorkerEntry(team, plan, member))
  ))
  const expected = new Map<string, Map<string, MemberEntry>>()
  const rosterEntries = new Set<MemberEntry>()
  const sessions = new Set<string>()
  for (const plan of running) {
    const approved = plan.approvedSnapshot
    if (!approved) throw incomplete()
    try {
      validateTeamPlanGraph(approved, true)
    } catch (error) {
      if (!(error instanceof TeamPlanError)) throw error
      throw incomplete()
    }
    const entries = new Map<string, MemberEntry>()
    for (const member of approved.members) {
      const entry = reviewedWorkerEntry(team, plan, member)
      if (!entry?.sessionId || !member.agentSnapshot || sessions.has(entry.sessionId) || entries.has(member.id)) throw incomplete()
      sessions.add(entry.sessionId)
      rosterEntries.add(entry)
      entries.set(member.id, entry)
    }
    if (Object.keys(plan.launch?.memberIds ?? {}).some(id => !entries.has(id))) throw incomplete()
    expected.set(plan.planId, entries)
  }
  if (team.members.some(entry => isReviewedTeamWorker(team, entry) && !rosterEntries.has(entry))) throw incomplete()
  for (const entry of rosterEntries) {
    if (!await canRestoreReviewedWorker(entry)) throw incomplete()
  }

  for (const plan of running) {
    if (recoveries.has(plan.planId) || !await restoreTeamPlanRuntime(plan, undefined, true)) throw incomplete()
  }
  const owners = getTeamRuntimeLaunches(identity.leadSessionId, team.name).filter(owner => owner.running && owner.plan.incarnationId === identity.incarnationId)
  if (owners.length !== expected.size || owners.some(owner => {
    const entries = expected.get(owner.plan.planId)
    return !entries || entries.size !== owner.workers.size || [...owner.workers].some(([id, worker]) => {
      const entry = entries.get(id)
      return !entry || worker.member.name !== entry.name || worker.sessionId !== entry.sessionId
    })
  })) throw incomplete()
  return owners
}

/** Restore every approved launch (current and archived parent plans) of a lead's team. */
export async function rehydrateTeamPlanRuntimesForSession(
  sessionId: string,
  { teamName, allowPartialArchives = false }: { teamName?: string; allowPartialArchives?: boolean } = {},
): Promise<boolean> {
  const current = teamName ? await readTeamPlan(teamName) : await findTeamPlanForSession(sessionId)
  if (!current || current.sessionId !== sessionId || (teamName && current.teamName !== teamName)) return false
  let archives: TeamPlanRecord[] = []
  try { archives = await readArchivedTeamPlans(current) }
  catch (error) {
    if (!allowPartialArchives && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    logForDebugging(`[TeamPlanRuntime] Could not read archives for ${current.teamName}: ${error}`, { level: 'warn' })
  }
  let restored = await rehydrateTeamPlanRuntime(current)
  for (const plan of archives) {
    try {
      if (await rehydrateTeamPlanRuntime(plan)) restored = true
    } catch (error) {
      if (!allowPartialArchives) throw error
      logForDebugging(`[TeamPlanRuntime] Could not restore archived plan ${plan.planId}: ${error}`, { level: 'warn' })
    }
  }
  return restored
}

export async function notifyTeamPlanLeader(plan: TeamPlanRecord, kind: TeamPlanLeaderNotice): Promise<void> {
  // Approval wakes the leader only after launch's readiness barrier and snapshot.
  if (kind === 'approved' || !conversationService.hasSession(plan.sessionId)) return
  await conversationService.sendMessage(plan.sessionId, teamPlanNotice(kind, plan.teamName, plan.feedback), undefined, { synthetic: true })
}

export class TeamPlanExecutionInterruptedError extends Error {
  readonly executionStarted = true
}

/** Tests simulate a server restart: owners vanish, processes and files stay. */
export function forgetTeamPlanRuntimesForTests(): void {
  for (const launch of launches.values()) {
    if (launch.timer) clearInterval(launch.timer)
    for (const worker of launch.workers.values()) cancelAutoContinue(worker)
  }
  launches.clear()
}

export function isTeamPlanRuntimeActive(planId: string): boolean {
  const launch = launches.get(planId)
  // A paused or lead-less team is still owned here: its members restart on
  // demand. Only an explicit stop or a deleted team ends ownership.
  return !!launch && !launch.stopped
}

/** Runtime ownership outlives a lead CLI; callers still check whether its team has work. */
export function listTeamPlanRuntimeParentIds(): string[] {
  return [...new Set([...launches.values()].map(launch => launch.parentId))]
}

/** Whether a lead's approved team has a member mid-turn (keeps an unattended lead alive). */
export function hasActiveTeamWorkForParent(parentSessionId: string): boolean {
  for (const launch of launches.values()) {
    if (launch.parentId !== parentSessionId || launch.stopped || launch.pausedAt) continue
    if (!launch.running) return true
    const team = readTeamFile(launch.plan.teamName)
    for (const worker of launch.workers.values()) {
      if (worker.autoContinue || worker.starting || worker.powerOperations || worker.turnInFlight) return true
      if (!conversationService.hasSession(worker.sessionId)) continue
      if (team?.members.find(entry => entry.sessionId === worker.sessionId)?.isActive) return true
    }
  }
  return false
}

/** Include queued mail and dependency-ready work before the supervisor admits it. */
export async function hasPendingTeamPowerWork(): Promise<boolean> {
  if (stoppingOperations.size > 0 || teamService.hasPendingMemberMessages()) return true
  for (const launch of launches.values()) {
    // Stopping can still be draining worker I/O; do not call that completed.
    if ([...launch.workers.values()].some(worker => worker.starting || worker.powerOperations)) return true
    if (launch.stopped) continue
    if (hasActiveTeamWorkForParent(launch.parentId)) return true
    let tasks: Task[] | undefined
    const leadAlive = conversationService.hasSession(launch.parentId)
    for (const worker of launch.workers.values()) {
      if (!worker.released) continue
      const mail = await readUnreadMessages(worker.member.name, launch.plan.teamName)
      if (launch.pausedAt) {
        // The same queued instruction that resumes the supervisor must block
        // power actions before that supervisor's next timer tick.
        if (hasPausedLaunchResumeMessage(launch, mail)) return true
        continue
      }
      if (mail.length > 0 && (leadAlive || mail.some(message => message.from === 'user'))) return true
      if (leadAlive) {
        tasks ??= await listTasks(getCanonicalTeamTaskListId(launch.plan.teamName))
        if (readyTasksOf(worker.member.name, tasks).some(task =>
          worker.brief !== undefined || (task.blockedBy.length > 0 && !worker.wokenForTaskIds.has(task.id)))) return true
      }
    }
  }
  return false
}

/**
 * Stop the teams a lead owns. With `pauseReleased`, a team that is already
 * running is paused (the user's Stop) rather than ended; a launch that has not
 * finished starting is still revoked.
 */
export async function stopTeamPlanRuntimesForParent(parentSessionId: string, options: { pauseReleased?: boolean; pauseCause?: TeamRuntimePauseCause; pauseHeld?: boolean } = {}): Promise<void> {
  if (options.pauseReleased) {
    const { pauseReviewedTeamsForParent } = await import('./teamRuntimeControlService.js')
    await pauseReviewedTeamsForParent(parentSessionId, options.pauseCause ?? 'user', { alreadyHeld: options.pauseHeld === true })
  }
  const owned = () => [...launches.entries()].filter(([, launch]) => launch.parentId === parentSessionId && !(options.pauseReleased && launch.running))
  const stopOwned = () => Promise.all(owned().map(([planId]) => stopTeamPlanRuntime(planId)))
  const hadReleasedWork = owned().some(([, launch]) => launch.released)
  const endedRunning = owned().filter(([, launch]) => launch.running).map(([, launch]) => launch.plan)
  await stopOwned()
  const plan = await findTeamPlanForSession(parentSessionId)
  if (plan?.state === 'launching') {
    await mutateTeamPlan(plan.teamName, { ...plan, expectedRevision: plan.revision }, current => ({
      ...current, state: hadReleasedWork ? 'interrupted' : 'cancelled',
      launch: { ...current.launch, status: 'failed', executionStarted: hadReleasedWork, error: 'The user stopped team startup.' },
    })).catch(error => {
      // A concurrent approval/cancellation changes the revision; the second
      // ownership pass still revokes any process launch admitted in that window.
      console.error('[TeamPlanRuntime] stopped plan changed concurrently', error)
    })
  }
  // An ended (not paused) running team must not be rehydrated later.
  for (const ended of endedRunning) {
    const latest = await readTeamPlan(ended.teamName).catch(() => null)
    if (latest?.planId !== ended.planId || latest.state !== 'running') continue
    await mutateTeamPlan(latest.teamName, { ...latest, expectedRevision: latest.revision }, current => ({
      ...current, state: 'interrupted', launch: { ...current.launch, status: 'failed', error: 'The team was stopped.' },
    })).catch(error => console.error('[TeamPlanRuntime] cannot record the stopped team', error))
  }
  await stopOwned()
}

/**
 * End a lead's reviewed teams for good (/clear or deleting the session): stop
 * every launch and remove the team and task directories. The lead's CLI no
 * longer deletes them on exit because a desktop lead process restarts often.
 */
export async function endTeamsForParent(parentSessionId: string): Promise<void> {
  let names: string[]
  try {
    names = readdirSync(getTeamsDirectory())
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  const teams = names.map(name => readTeamFile(name))
    .filter((team): team is TeamFile => !!team?.reviewRequired && team.leadSessionId === parentSessionId)
  await Promise.all(teams.map(team => endCapturedTeam(team, parentSessionId)))
}

async function matchesTeamLifecycle(listId: string, expected: TaskListLifecycleToken): Promise<boolean> {
  const { activeIdentity, generation } = await readTaskListLifecycleState(listId)
  return generation === expected.generation && (!activeIdentity || (
    activeIdentity.teamName === expected.identity.teamName &&
    activeIdentity.createdAt === expected.identity.createdAt &&
    activeIdentity.leadSessionId === expected.identity.leadSessionId
  ))
}

async function endCapturedTeam(
  team: TeamFile,
  leadSessionId: string,
  unlessStarted = false,
  assertCanEnd?: () => Promise<void>,
): Promise<boolean> {
  const { name, createdAt } = team
  const incarnationId = incarnationOf(team)
  const listId = getCanonicalTeamTaskListId(name)
  const owners = () => getTeamRuntimeLaunches(leadSessionId, name).filter(owner => owner.plan.incarnationId === incarnationId)
  const capture = await withTaskListLifecycleLock(listId, async () => {
    await assertCanEnd?.()
    const { generation, activeIdentity } = await readTaskListLifecycleState(listId)
    const current = readTeamFile(name)
    if (!current || incarnationOf(current) !== incarnationId || (activeIdentity && (
      activeIdentity.teamName !== name || activeIdentity.createdAt !== createdAt || activeIdentity.leadSessionId !== leadSessionId
    ))) return
    if (unlessStarted && current.members.some(member => member.agentId !== current.leadAgentId)) return
    return {
      lifecycle: { generation, identity: { teamName: name, createdAt, leadSessionId } },
      sessionIds: current.members.flatMap(member => member.agentId !== current.leadAgentId &&
        member.backendType === 'process' && member.sessionId && member.sessionId !== leadSessionId ? [member.sessionId] : []),
    }
  })
  if (!capture) return false
  const { lifecycle, sessionIds } = capture
  let pendingOwners = owners()
  let pendingSessionIds = sessionIds
  let ended = false
  for (let attempt = 0; ; attempt++) {
    const workers = new Set(pendingOwners.flatMap(launch => launch.children))
    await Promise.all([
      ...pendingOwners.map(launch => stopTeamPlanRuntime(launch.plan.planId, lifecycle)),
      ...pendingSessionIds.filter(id => !workers.has(id)).map(id => conversationService.stopSessionAndWait(id, undefined, { keepTeamWorkers: true, requireExit: true })),
    ])
    const result = await withTaskListLifecycleLock(listId, async () => {
      if (!await matchesTeamLifecycle(listId, lifecycle)) return { status: 'aborted' as const }
      const current = readTeamFile(name)
      if (current && incarnationOf(current) !== incarnationId) return { status: 'aborted' as const }
      await assertCanEnd?.()
      const late = owners()
      if (late.length > 0) return { status: 'retry' as const, late }
      await cleanupTeamDirectories(name, lifecycle)
      return { status: 'ended' as const }
    })
    if (result.status === 'aborted') break
    if (result.status === 'ended') {
      ended = true
      break
    }
    if (attempt >= 4) throw new Error(`Team workers kept starting while ending ${name}`)
    pendingOwners = result.late
    pendingSessionIds = []
  }
  if (ended && conversationService.hasSession(leadSessionId)) {
    await conversationService.requestControl(leadSessionId, { subtype: 'team_runtime_ended', team_name: name, created_at: createdAt })
      .catch(error => console.error(`[TeamPlanRuntime] the lead could not drop ended team ${name}`, error))
  }
  return ended
}

/**
 * End one team at the user's request (cancelling a launch that never started,
 * or ending an interrupted team), as /clear does for every team of a lead but
 * keeping the conversation: its members stop, its directories go, and a lead
 * still running drops the team so it can form another. With `unlessStarted`,
 * a team that any member already joined (one a follow-up plan was adding to)
 * is left as it is.
 */
export async function endTeamOfPlan(
  plan: TeamPlanRecord,
  options: { unlessStarted?: boolean; assertCanEnd?: () => Promise<void> } = {},
): Promise<boolean> {
  const team = readTeamFile(plan.teamName)
  if (!team || team.leadSessionId !== plan.sessionId || incarnationOf(team) !== plan.incarnationId) return false
  return endCapturedTeam(team, plan.sessionId, options.unlessStarted, options.assertCanEnd)
}

// Restarts of a lead (and of the server itself) must find the hooks in place
// before any launch happens in this process.
ensureRuntimeHooks()
