import { getMobileActivityTiming, mobileActivityClock } from './mobileActivityClock.js'
import { getSideChat, isSideChatId, THEME_DIY_PARENT_SENTINEL, type SideChat } from '../services/sideChatRegistry.js'

function isThemeDiySideChat(side: SideChat | undefined): side is SideChat {
  return Boolean(side && side.parentSessionId === THEME_DIY_PARENT_SENTINEL)
}
import { migrationMaintenance } from '../migrationMaintenance.js'
/**
 * WebSocket connection handler
 *
 * 管理 WebSocket 连接生命周期，处理消息路由。
 * 用户消息通过 CLI 子进程（stream-json 模式）处理，
 * CLI stdout 消息被转换为 ServerMessage 并转发到 WebSocket。
 */

import type { ServerWebSocket } from 'bun'
import { readScheduledTaskMetadata, scheduledTaskDisplayText, type ScheduledTaskMetadata } from '../../utils/scheduledTaskMessage.js'
import { sessionMessageUuid } from '../../utils/sessionMessageInbox.js'
import { parseSessionCollaborationEnvelope } from '../../utils/sessionCollaborationEnvelope.js'
import { isShutdownTeamPrompt } from '../../utils/swarm/teamShutdownPrompt.js'
import { isTeamLeadNotice } from '../../utils/swarm/teamLeadNotice.js'
import {
  admitSessionUserTurn,
  clearAuthorizedSessionReferences,
  emitSessionTurnEvent,
  recordAuthorizedSessionReferences,
  resetAuthorizedSessionReferencesForTests,
} from '../services/sessionTurnEvents.js'
import { ApiError } from '../middleware/errorHandler.js'
import type { SessionRuntimeSelection } from '../../shared/sessionDelegation.js'
import type { TeamRuntimePauseCause } from '../../shared/teamRuntimeControl.js'
import { validateSessionRuntime, resolveSessionRuntime } from '../services/sessionModelCatalog.js'
import { resolveSessionReferenceContext, splitSessionReferenceContext } from '../services/sessionReferenceContext.js'

export type SessionConnection = Pick<ServerWebSocket<WebSocketData>, 'data' | 'send' | 'close'>
import type {
  AgentRunStreamMessage,
  ClientMessage,
  PermissionMode,
  ServerMessage,
  TokenUsage,
  TurnTiming,
} from './events.js'
import { RUNTIME_CONFIG_APPLIED_EVENT } from './events.js'
import { buildPlanContinueMessage } from '../../constants/messages.js'
import * as os from 'node:os'
import {
  ConversationStartupError,
  conversationService,
} from '../services/conversationService.js'
import { endTeamsForParent, hasActiveTeamWorkForParent, listTeamPlanRuntimeParentIds, noteLeadUserMessage, waitForTeamRuntimeLeadReady } from '../services/teamPlanRuntime.js'
import { powerActivityClock } from '../services/powerActivityClock.js'
import { releasePowerActivityLease } from '../services/powerActivityLease.js'
import { computerUseApprovalService } from '../services/computerUseApprovalService.js'
import { peekBrowserUseService } from '../services/browserUseService.js'
import {
  sessionService,
} from '../services/sessionService.js'
import { SettingsService } from '../services/settingsService.js'
import { ProviderService } from '../services/providerService.js'
import {
  ANTIGRAVITY_BYPASS_EXIT_REQUIRES_RESTART,
  ANTIGRAVITY_DEFAULT_MODEL,
  ANTIGRAVITY_PROVIDER_ID,
  AntigravityError,
  formatAntigravityAccountLabel,
  isAntigravitySupportedPermissionMode,
  readLocalAntigravityAuthSnapshot,
  type AntigravityAccountInfo,
} from '../services/antigravityAcp.js'
import { forgetAntigravitySwarmSessionMappingsForSession } from '../services/antigravitySwarmAdapter.js'
import {
  getPresetDefaultEnv,
  getPresetReasoningProviderKind,
  resolveManagedSettingsModelForActiveProvider,
} from '../services/providerRuntimeEnv.js'
import { isOpenAIOfficialProviderId } from '../services/openaiOfficialProvider.js'
import { isGrokOfficialProviderId } from '../services/grokOfficialProvider.js'
import {
  DEEPSEEK_ACCOUNT_PROVIDER,
  isDeepSeekAccountProviderId,
} from '../services/deepseekAccountProvider.js'
import { getDesktopOpenAICodexModelCatalog } from '../services/openaiModelCatalog.js'
import {
  OPENAI_DEFAULT_MAIN_MODEL,
  getOpenAIModelCatalogEntry,
  isOpenAIReasoningEffort,
} from '../../services/openaiAuth/models.js'
import { GROK_DEFAULT_MAIN_MODEL, resolveGrokModel } from '../../services/grokAuth/models.js'
import { getDesktopGrokModelCatalog } from '../services/grokModelCatalog.js'
import { resolveClaudeOfficialRuntimeModel } from '../services/claudeOfficialRuntime.js'
import {
  getModelReasoningCapabilityOverride,
  isModelReasoningEffort,
  MODEL_REASONING_EFFORTS,
  normalizeModelReasoningEffort,
  resolveConfiguredEffortSetting,
  resolveModelReasoningProfile,
} from '../../shared/modelReasoning.js'
import { diagnosticsService } from '../services/diagnosticsService.js'
import {
  buildConversationTitleInput,
  deriveTitle,
  generateTitle,
  resolveTitleLanguagePreference,
  saveAiTitle,
  type TitleConversationTurn,
} from '../services/titleService.js'
import { parseSlashCommand } from '../../utils/slashCommandParsing.js'
import { archiveRemoteSession } from '../../utils/teleport/api.js'
import { shouldCreateWorktreeForSessionLaunch } from '../services/repositoryLaunchService.js'
import { getDisconnectGraceMs } from './disconnectGraceConfig.js'
import {
  isPetClientMessageAllowed,
  toPetServerMessage,
} from '../petAccessPolicy.js'
import {
  activeBackgroundTaskIds,
  activeAgentTasks,
  activeNonAgentTasks,
  authoritativeStoppedTaskIds,
  agentStopRequestedSessions,
  nonAgentStopRequestedSessions,
  runtimeExitStoppedSessions,
  runtimeExitFailedSessions,
  getCliBackgroundTaskLifecycle,
  isAgentTaskType,
  untrackCliBackgroundTask,
  clearAgentRuntimeState,
  markTaskAuthoritativelyStopped,
  hasActiveBackgroundTasks,
  clearAgentStopFinalizationRetry,
  markActiveAgentsStopping,
} from './agentTaskState.js'
import type {
  ActiveAgentTaskState,
  ActiveNonAgentTaskState,
  CliBackgroundTaskLifecycle,
} from './agentTaskState.js'
import {
  ROOT_STREAM_SCOPE,
  extractAssistantStreamTextForTitle,
  extractAssistantMessageTextForTitle,
  cliParentToolUseId,
  cliStreamScope,
  scopedToolUseId,
  extractAssistantText,
  normalizeAskUserQuestionToolResult,
  classifyRuntimeErrorCode,
  toApiRetryServerMessage,
  toStreamingFallbackServerMessage,
  extractLocalCommandOutput,
  isCompactLocalCommandOutput,
  extractLocalCommand,
  extractGoalEvent,
  looksLikeGoalCommandOutput,
  getCompactBoundaryMessage,
  isCompactSummaryMessageContent,
  extractReplayUserText,
  normalizeCliTaskNotification,
} from './cliMessageParsing.js'
import {
  resetCurrentStreamAttempt,
  streamBlockKey,
  rememberActiveBlockScope,
  forgetActiveBlockScope,
  resolveActiveBlockKey,
  pendingToolBlockKey,
  rememberToolParentUseId,
  forgetToolParentUseId,
  consumeToolParentUseId,
} from './streamBlocks.js'
import type {
  SessionStreamState,
} from './streamBlocks.js'
import { projectLiveToolResult } from '../services/toolImageMedia.js'

const settingsService = new SettingsService()
const providerService = new ProviderService()

function buildSdkWebSocketUrl(
  ws: SessionConnection,
  sessionId: string,
): string {
  const url = new URL(`ws://${ws.data.serverHost}:${ws.data.serverPort}/sdk/${sessionId}`)
  url.searchParams.set('token', crypto.randomUUID())
  return url.toString()
}

/**
 * Cache slash commands from CLI init messages, keyed by sessionId.
 */
export type SessionSlashCommand = {
  name: string
  description: string
  argumentHint?: string
}

const sessionSlashCommands = new Map<string, SessionSlashCommand[]>()

/**
 * Timers for delayed session cleanup after client disconnect.
 * If a client reconnects before the timer fires, the timer is cancelled.
 */
// The longest automatic question wait is 30 minutes; leave room for its
// bounded model request before reclaiming a disconnected CLI.
const PENDING_PERMISSION_DISCONNECT_CLEANUP_MS = 31 * 60_000
// A background shell task may legitimately outlive a disconnected client, but
// nothing else bounds one that never emits a terminal notification — so a
// forgotten run_in_background loop would pin the CLI (and its process group)
// forever. Cap that keep-alive at the same order as the permission bound;
// once it elapses with the client still gone, the shared runtime is stopped and
// terminal bookends are published.
const BACKGROUND_TASK_DISCONNECT_MAX_MS = 31 * 60_000
/**
 * Close code for an SDK socket whose token is unknown or superseded. The CLI
 * transport treats 4003 as permanent (WebSocketTransport PERMANENT_CLOSE_CODES)
 * and shuts the runtime down. A retryable code (1008) kept a CLI the server no
 * longer tracks alive forever: the upgrade succeeds before the token check, and
 * every successful open resets the transport's reconnect give-up budget.
 */
const SDK_SOCKET_REJECTED_CLOSE_CODE = 4003
const sessionCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>()
/**
 * Idle-grace decisions that expired while the session's CLI was still starting
 * (issue #1485). stopSession cannot reach a runtime that startSession has not
 * registered yet, so the decision waits for that startup. A reconnect, a newer
 * schedule or runtime cleanup supersedes the pending decision.
 */
const startupDeferredDisconnectCleanups = new Map<string, object>()
const backgroundTaskCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>()
/**
 * Per-session removers for the active-work watcher (issue #764). When the last
 * client disconnects while a turn or background task is still running, we let
 * that work finish instead of killing the CLI, then start the idle grace timer.
 * The remover is also cleared on reconnect/cleanup.
 */
const sessionDisconnectWatchers = new Map<string, () => void>()

/**
 * Track sessions where user requested stop. Until a replacement turn begins
 * or the runtime is cleaned up, this keeps late foreground output from
 * reviving the renderer and suppresses the CLI_ERROR produced by the interrupt.
 */
const sessionStopRequested = new Set<string>()

/**
 * Track user message count and title state per session for auto-title generation.
 */
const sessionTitleState = new Map<string, {
  userMessageCount: number
  hasCustomTitle: boolean
  hasExistingTranscript: boolean
  persistTitleSource: boolean
  firstUserMessage: string
  completedTurns: TitleConversationTurn[]
  activeTurn?: TitleConversationTurn & { count: number }
  startedGenerationKeys: Set<string>
  generationSeq: number
}>()
const antigravityTitleSyncSeq = new Map<string, symbol>()

type RuntimeOverride = {
  providerId: string | null
  modelId: string
  effort?: string
  openAIFastMode?: boolean
  requestedConfig?: { providerId: string | null; modelId: string; effortLevel?: string; openAIFastMode?: boolean }
}
const strictCollaborationRuntimeSessions = new Set<string>()

type ActiveUserTurnState = {
  powerCompletionRecorded?: boolean
  admissionPending?: boolean
  messageSent: boolean
  collaborationAck?: 'queued' | 'consumed'
  sendStarted?: boolean
  interruptBoundaryPending?: boolean
  replacementAfterStop?: boolean
  expectedReplayUuid?: string
  scheduledTask?: ScheduledTaskMetadata
  expectedLocalCommand?: NonNullable<ReturnType<typeof parseSlashCommand>>
  cancelled?: boolean
}




const runtimeOverrides = new Map<string, RuntimeOverride>()
// A rejected optimistic choice must not silently send later prompts to the
// previous process. Keep the rejection until a valid selection or cleanup.
const rejectedRuntimeConfigs = new Map<string, string>()
const activeUserTurns = new Map<string, ActiveUserTurnState>()
// Serialize admission only (metadata/startup/attachment materialization/socket
// write), not the model turn. A following IM text must not replace an attachment
// turn's ownership token before its payload reaches the CLI.
const userAdmissionQueues = new Map<string, { cancelled: boolean; tail: Promise<void> }>()

function cancelQueuedUserAdmissions(sessionId: string): void {
  const queue = userAdmissionQueues.get(sessionId)
  if (queue) queue.cancelled = true
  userAdmissionQueues.delete(sessionId)
}

function enqueueUserAdmission(sessionId: string, run: () => Promise<void>): Promise<void> {
  const previous = userAdmissionQueues.get(sessionId)
  const queue = previous ?? { cancelled: false, tail: Promise.resolve() }
  userAdmissionQueues.set(sessionId, queue)
  // Start the first handler synchronously so Stop/runtime controls can observe
  // its active-turn token even before the first asynchronous admission step.
  const work = previous
    ? previous.tail.then(() => queue.cancelled ? undefined : run())
    : run()
  const tail = work.catch(() => {})
  queue.tail = tail
  void tail.then(() => {
    if (userAdmissionQueues.get(sessionId) === queue && queue.tail === tail) {
      userAdmissionQueues.delete(sessionId)
    }
  })
  return work
}
const activeCliRuns = new Set<string>()
/**
 * CLI runs that delivered their root foreground `result` and are now only
 * waiting on background tasks. print.ts keeps run() (session_state_changed:
 * running) alive in its waiting_for_agents loop until every background task
 * ends, so `idle` never arrives while a background shell still runs. Root
 * model output in the same run (a task-notification follow-up) clears the mark
 * until that follow-up's own root result.
 */
const cliRunsAwaitingBackgroundTasks = new Set<string>()
let nextCliRunForegroundEpoch = 0
const cliRunForegroundEpochs = new Map<string, number>()

function bumpCliRunForegroundEpoch(sessionId: string): number {
  const next = ++nextCliRunForegroundEpoch
  cliRunForegroundEpochs.set(sessionId, next)
  return next
}
const pendingInterruptedTurnResults = new Map<string, number>()
const interruptedTurnResultMessages = new WeakMap<object, string>()
const scheduledTurnResults = new WeakMap<object, { sessionId: string; metadata: ScheduledTaskMetadata }>()
const sessionClearInProgress = new Set<string>()
const deferredRuntimeRestarts = new Map<string, RuntimeOverride>()
const deferredPermissionModes = new Map<string, PermissionMode>()
const permissionModeRequestSeq = new Map<string, number>()
let nextPermissionModeRequestSeq = 0

export type SessionChatActivityState =
  | 'waiting'
  | 'failed'
  | 'review'
  | 'running'
  | 'idle'

/**
 * Pet/activity status deliberately reuses the authoritative WebSocket turn and
 * permission state above. Only failures and the legacy REST queue fallback
 * need their own memory; successful completion returns directly to idle.
 */
const terminalSessionChatStates = new Map<string, 'failed'>()
const legacyQueuedSessionChats = new Set<string>()
const interruptedSessionChats = new Set<string>()

function beginSessionChatActivity(sessionId: string): void {
  powerActivityClock.changed()
  mobileActivityClock.start(sessionId)
  terminalSessionChatStates.delete(sessionId)
  legacyQueuedSessionChats.delete(sessionId)
  interruptedSessionChats.delete(sessionId)
}

function failSessionChatActivity(sessionId: string): void {
  powerActivityClock.changed()
  mobileActivityClock.finish(sessionId)
  legacyQueuedSessionChats.delete(sessionId)
  interruptedSessionChats.delete(sessionId)
  terminalSessionChatStates.set(sessionId, 'failed')
}

function settleSessionChatActivity(sessionId: string, cliMsg: any): void {
  if (cliMsg?.type !== 'result' || isAgentRunMessageFrame(cliMsg)) return
  const turn = activeUserTurns.get(sessionId)
  const unsettled = turn ? !turn.powerCompletionRecorded : legacyQueuedSessionChats.has(sessionId)
  if (unsettled) {
    if (turn) turn.powerCompletionRecorded = true
    if (!turn?.cancelled && !interruptedSessionChats.has(sessionId) && cliMsg.is_error === false
      && (!cliMsg.subtype || cliMsg.subtype === 'success')) powerActivityClock.completed()
    else powerActivityClock.changed()
  }
  mobileActivityClock.finish(sessionId)

  legacyQueuedSessionChats.delete(sessionId)
  if (interruptedSessionChats.has(sessionId)) {
    terminalSessionChatStates.delete(sessionId)
    return
  }
  if (cliMsg.is_error) {
    terminalSessionChatStates.set(sessionId, 'failed')
    return
  }

  // A successful result is complete. Keeping the tab open does not imply that
  // the user has an outstanding review action.
  terminalSessionChatStates.delete(sessionId)
}







function trackCliBackgroundTaskLifecycle(
  sessionId: string,
  cliMsg: any,
): CliBackgroundTaskLifecycle | null {
  const rawTaskId = cliMsg?.type === 'system' && typeof cliMsg.task_id === 'string'
    ? cliMsg.task_id.trim()
    : ''
  if (rawTaskId && authoritativeStoppedTaskIds.get(sessionId)?.has(rawTaskId)) {
    // The lifecycle parser intentionally ignores progress and tool-activity
    // messages. Check the raw task id first so no late task-scoped event can
    // revive an Agent after its durable stopped bookend has been published.
    return {
      taskId: rawTaskId,
      running: false,
      status: 'stopped',
      suppressForward: true,
    }
  }

  const lifecycle = getCliBackgroundTaskLifecycle(cliMsg)
  if (!lifecycle) return null

  const existingNonAgentTask = activeNonAgentTasks.get(sessionId)?.get(lifecycle.taskId)
  if (existingNonAgentTask?.localStopConfirmed) {
    void emitAuthoritativeNonAgentStopped(sessionId, existingNonAgentTask)
    return { ...lifecycle, running: false, status: 'stopped', suppressForward: true }
  }

  const existingAgentTask = activeAgentTasks.get(sessionId)?.get(lifecycle.taskId)
  if (
    lifecycle.running &&
    existingAgentTask?.stopIntent &&
    existingAgentTask.localStopConfirmed
  ) {
    // Once the local task has acknowledged Stop, any queued start/progress
    // event is stale. Do not let it revive Activity or cancel idle cleanup
    // while strict archive/bookend finalization is being retried.
    return {
      ...lifecycle,
      running: false,
      status: 'stopped',
      suppressForward: true,
    }
  }

  if (lifecycle.running) {
    let taskIds = activeBackgroundTaskIds.get(sessionId)
    if (!taskIds) {
      taskIds = new Set()
      activeBackgroundTaskIds.set(sessionId, taskIds)
    }
    if (!taskIds.has(lifecycle.taskId)) powerActivityClock.changed()
    taskIds.add(lifecycle.taskId)
    if (isAgentTaskType(lifecycle.taskType)) {
      let sessionAgentTasks = activeAgentTasks.get(sessionId)
      if (!sessionAgentTasks) {
        sessionAgentTasks = new Map()
        activeAgentTasks.set(sessionId, sessionAgentTasks)
      }
      const existing = sessionAgentTasks.get(lifecycle.taskId)
      if (existing) {
        existing.toolUseId = lifecycle.toolUseId ?? existing.toolUseId
        if (lifecycle.remoteSessionId) existing.remoteSessionId = lifecycle.remoteSessionId
        if (lifecycle.description) existing.description = lifecycle.description
        if (lifecycle.ownerAgentId) existing.ownerAgentId = lifecycle.ownerAgentId
      } else {
        sessionAgentTasks.set(lifecycle.taskId, {
          taskId: lifecycle.taskId,
          taskType: lifecycle.taskType,
          toolUseId: lifecycle.toolUseId ?? lifecycle.taskId,
          ...(lifecycle.remoteSessionId
            ? { remoteSessionId: lifecycle.remoteSessionId }
            : {}),
          ...(lifecycle.description ? { description: lifecycle.description } : {}),
          ...(lifecycle.ownerAgentId ? { ownerAgentId: lifecycle.ownerAgentId } : {}),
          stopIntent: false,
          stopRequested: false,
          localStopConfirmed: false,
          bookendPending: false,
          finalizationRetryCount: 0,
        })
      }
    } else {
      let sessionNonAgentTasks = activeNonAgentTasks.get(sessionId)
      if (!sessionNonAgentTasks) {
        sessionNonAgentTasks = new Map()
        activeNonAgentTasks.set(sessionId, sessionNonAgentTasks)
      }
      const existing = sessionNonAgentTasks.get(lifecycle.taskId)
      if (existing) {
        existing.toolUseId = lifecycle.toolUseId ?? existing.toolUseId
        if (lifecycle.taskType) existing.taskType = lifecycle.taskType
        if (lifecycle.description) existing.description = lifecycle.description
        if (lifecycle.ownerAgentId) existing.ownerAgentId = lifecycle.ownerAgentId
      } else {
        sessionNonAgentTasks.set(lifecycle.taskId, {
          taskId: lifecycle.taskId,
          ...(lifecycle.taskType ? { taskType: lifecycle.taskType } : {}),
          toolUseId: lifecycle.toolUseId ?? lifecycle.taskId,
          ...(lifecycle.description ? { description: lifecycle.description } : {}),
          ...(lifecycle.ownerAgentId ? { ownerAgentId: lifecycle.ownerAgentId } : {}),
        })
      }
    }
    return lifecycle
  }

  const sessionAgentTasks = activeAgentTasks.get(sessionId)
  const agentTask = sessionAgentTasks?.get(lifecycle.taskId)
  if (agentTask?.stopIntent) {
    // A terminal event proves the local Agent process/poller has stopped. Turn
    // it into the same durable synthetic bookend used by the control response
    // so a renderer that disconnected during Stop can reconcile from history.
    // Remote Agents additionally remain gated on strict archive confirmation.
    agentTask.localStopConfirmed = true
    void emitAuthoritativeAgentStopped(sessionId, agentTask)
    return { ...lifecycle, suppressForward: true }
  }

  if (existingNonAgentTask?.stopRequested) {
    existingNonAgentTask.localStopConfirmed = true
    void emitAuthoritativeNonAgentStopped(sessionId, existingNonAgentTask)
    return { ...lifecycle, suppressForward: true }
  }
  if (activeBackgroundTaskIds.get(sessionId)?.has(lifecycle.taskId)) {
    if (lifecycle.status === 'completed') powerActivityClock.completed()
    else powerActivityClock.changed()
  }
  untrackCliBackgroundTask(sessionId, lifecycle.taskId)
  return lifecycle
}


function clearSettledAutonomousStopState(sessionId: string, terminalResultMsg?: unknown): void {
  if (activeUserTurns.has(sessionId) || pendingInterruptedTurnResults.has(sessionId)) return
  if (
    sessionStopRequested.delete(sessionId) &&
    terminalResultMsg &&
    typeof terminalResultMsg === 'object'
  ) {
    interruptedTurnResultMessages.set(terminalResultMsg, sessionId)
  }
  const hasUnconfirmedAgentStop = [...(activeAgentTasks.get(sessionId)?.values() ?? [])].some(
    (task) => !task.localStopConfirmed,
  )
  if (!nonAgentStopRequestedSessions.has(sessionId) && !hasUnconfirmedAgentStop) {
    agentStopRequestedSessions.delete(sessionId)
  }
}

function trackCliRunState(sessionId: string, cliMsg: any): 'running' | 'idle' | null {
  if (cliMsg?.type === 'result' && legacyQueuedSessionChats.has(sessionId)) settleSessionChatActivity(sessionId, cliMsg)
  if (
    cliMsg?.type === 'result' &&
    cliMsg.is_error === true &&
    !conversationService.hasSession(sessionId)
  ) {
    // ConversationService removes a crashed subprocess before publishing its
    // synthetic terminal result. No CLI idle event can follow that exit, so
    // synthesize one for connected clients alongside clearing server state.
    endReplacedCliRun(sessionId)
    clearSettledAutonomousStopState(sessionId, cliMsg)
    return 'idle'
  }
  trackCliRunForegroundBoundary(sessionId, cliMsg)
  if (cliMsg?.type !== 'system' || cliMsg.subtype !== 'session_state_changed') {
    return null
  }
  if (cliMsg.state === 'running') {
    if (!activeCliRuns.has(sessionId)) powerActivityClock.changed()
    activeCliRuns.add(sessionId)
    bumpCliRunForegroundEpoch(sessionId)
    resumeCliRunForeground(sessionId)
    clearSettledStopLatchesForAutonomousRun(sessionId)
    return 'running'
  }
  if (cliMsg.state === 'idle') {
    if (activeCliRuns.has(sessionId)) powerActivityClock.changed()
    activeCliRuns.delete(sessionId)
    cliRunsAwaitingBackgroundTasks.delete(sessionId)
    bumpCliRunForegroundEpoch(sessionId)
    clearSettledAutonomousStopState(sessionId)
    return 'idle'
  }
  return null
}

/**
 * The root `result` leaves a still-running CLI waiting only on background
 * tasks. A new root model turn in that run (a task-notification follow-up
 * starts with system/init and streams root output) takes the mark back, along
 * with any background-only ceiling armed from it, until its own root result.
 */
function trackCliRunForegroundBoundary(sessionId: string, cliMsg: any): void {
  if (cliMsg?.type === 'result') {
    bumpCliRunForegroundEpoch(sessionId)
    if (activeCliRuns.has(sessionId)) cliRunsAwaitingBackgroundTasks.add(sessionId)
    clearSettledAutonomousStopState(sessionId, cliMsg)
    return
  }
  if (isRootModelActivity(cliMsg)) {
    resumeCliRunForeground(sessionId)
    if (conversationService.isAntigravityResponding(sessionId)) {
      clearSettledStopLatchesForAutonomousRun(sessionId)
    }
  }
}

/**
 * Once a prior Stop has finished settling (no active/pending stopped turn and
 * no background agent/shell stops still awaiting confirmation), a newly started
 * autonomous or detached wakeup run must clear residual Stop latches so its
 * live state and output are not swallowed.
 */
function clearSettledStopLatchesForAutonomousRun(sessionId: string): void {
  if (
    activeUserTurns.has(sessionId) ||
    pendingInterruptedTurnResults.has(sessionId) ||
    sessionStopRequested.has(sessionId)
  ) {
    return
  }
  const hasUnconfirmedAgentStop = [...(activeAgentTasks.get(sessionId)?.values() ?? [])].some(
    (task) => !task.localStopConfirmed,
  )
  const hasUnconfirmedNonAgentStop = [...(activeNonAgentTasks.get(sessionId)?.values() ?? [])].some(
    (task) => task.stopRequested && !task.localStopConfirmed,
  )
  if (hasUnconfirmedAgentStop || hasUnconfirmedNonAgentStop) return
  interruptedSessionChats.delete(sessionId)
  agentStopRequestedSessions.delete(sessionId)
  nonAgentStopRequestedSessions.delete(sessionId)
}

function isRootModelActivity(cliMsg: any): boolean {
  if (cliMsg?.type === 'system') return cliMsg.subtype === 'init'
  return (cliMsg?.type === 'assistant' || cliMsg?.type === 'stream_event') &&
    cliParentToolUseId(cliMsg) === undefined
}

function resumeCliRunForeground(sessionId: string): void {
  if (!cliRunsAwaitingBackgroundTasks.delete(sessionId)) return
  bumpCliRunForegroundEpoch(sessionId)
  clearBackgroundTaskDisconnectCeiling(sessionId)
  if (!activeUserTurns.has(sessionId) && !pendingInterruptedTurnResults.has(sessionId)) {
    sessionStopRequested.delete(sessionId)
    interruptedSessionChats.delete(sessionId)
    const hasUnconfirmedAgentStop = [...(activeAgentTasks.get(sessionId)?.values() ?? [])].some(
      (task) => !task.localStopConfirmed,
    )
    if (!nonAgentStopRequestedSessions.has(sessionId) && !hasUnconfirmedAgentStop) {
      agentStopRequestedSessions.delete(sessionId)
    }
  }
}

/**
 * A replaced runtime's own `idle` can be lost: it is rejected with the retired
 * SDK token, or never sent while that CLI shuts down. Left `running`, the run
 * would count as active work forever, so neither the server nor a client that
 * releases a hidden session once its CLI is idle could ever let go (#1485).
 */
function endReplacedCliRun(sessionId: string): void {
  cliRunsAwaitingBackgroundTasks.delete(sessionId)
  bumpCliRunForegroundEpoch(sessionId)
  if (!activeCliRuns.delete(sessionId)) return
  sendToSession(sessionId, {
    type: 'system_notification',
    subtype: 'session_state_changed',
    data: { type: 'system', subtype: 'session_state_changed', state: 'idle' },
  })
}

function hasActiveCliRun(sessionId: string): boolean {
  return activeCliRuns.has(sessionId)
}

function hasActiveSessionWork(sessionId: string): boolean {
  return hasPendingOrActiveUserTurn(sessionId) ||
    hasActiveCliRun(sessionId) ||
    hasActiveBackgroundTasks(sessionId) ||
    conversationService.isAntigravityResponding(sessionId) ||
    // An idle lead still owns a working team; reaping it after the renderer
    // disconnects (sleep, reload) would strand every member mid-task.
    hasActiveTeamWorkForParent(sessionId)
}

/** Archiving changes visibility only; it must never hide work at admission or
 * require stopping a CLI, permission request, background task, or team. */
export function assertSessionCanArchive(sessionId: string): void {
  if (hasActiveSessionWork(sessionId) || getSessionChatActivityState(sessionId) === 'waiting' || legacyQueuedSessionChats.has(sessionId)) {
    throw new ApiError(409, 'Wait for this session to finish before archiving it', 'SESSION_ACTIVE')
  }
}

export function getSessionChatActivityState(sessionId: string): SessionChatActivityState {
  // Pending browser takeover explicitly pauses the session until resumed or
  // aborted (even when user-initiated takeover interrupted the active turn).
  if (peekBrowserUseService()?.hasPendingTakeover(sessionId)) {
    return 'waiting'
  }
  // An explicit stop wins over permission queues that the CLI has not emitted
  // cancellation events for yet. Otherwise the stopped pet would remain stuck
  // in waiting until that asynchronous cleanup arrived.
  if (interruptedSessionChats.has(sessionId)) return 'idle'
  if (
    conversationService.getPendingPermissionRequests(sessionId).length > 0 ||
    computerUseApprovalService.getPendingRequests(sessionId).length > 0
  ) {
    return 'waiting'
  }
  if (
    activeUserTurns.has(sessionId) ||
    hasActiveCliRun(sessionId) ||
    hasActiveBackgroundTasks(sessionId) ||
    conversationService.isAntigravityResponding(sessionId)
  ) return 'running'
  return terminalSessionChatStates.get(sessionId)
    ?? (legacyQueuedSessionChats.has(sessionId) ? 'running' : 'idle')
}

export type LiveSessionActivity = {
  id: string
  activityState: Extract<SessionChatActivityState, 'running' | 'waiting'>
}

/** Power safety uses work ownership, never the visual Stop/failed projection. */
export function hasSessionPowerActivity(): boolean {
  if (conversationService.hasPendingTeamStops() || conversationService.hasPromptSuggestionPowerActivity()) return true
  const ids = new Set([
    ...conversationService.getActiveSessions(), ...activeUserTurns.keys(),
    ...activeCliRuns, ...legacyQueuedSessionChats, ...activeBackgroundTaskIds.keys(),
    ...computerUseApprovalService.getPendingSessionIds(),
    ...runtimeTransitionPromises.keys(), ...sessionStartupPromises.keys(), ...sessionClearInProgress,
  ])
  for (const id of ids) {
    if (activeUserTurns.has(id) || activeCliRuns.has(id) || legacyQueuedSessionChats.has(id)
      || runtimeTransitionPromises.has(id) || sessionStartupPromises.has(id) || sessionClearInProgress.has(id)
      || hasActiveBackgroundTasks(id)
      || conversationService.isAntigravityResponding(id)
      || conversationService.getPendingPermissionRequests(id).length > 0
      || computerUseApprovalService.getPendingRequests(id).length > 0) return true
  }
  return false
}

/**
 * Every session that is working or waiting on the user right now, in one
 * answer. The phone's session list has to sort sessions it never opened a
 * socket to, and asking each one would cost a request per row. Team workers
 * are left out by default: their requests already surface on the lead. The
 * power aggregate also counts team runtime work, including retry backoff.
 */
export function listLiveSessionActivity(options: { includeTeamWorkers?: boolean } = {}): LiveSessionActivity[] {
  const ids = new Set<string>([
    ...conversationService.getActiveSessions(),
    ...activeUserTurns.keys(),
    ...activeCliRuns,
    ...legacyQueuedSessionChats,
    ...(peekBrowserUseService()?.listPendingTakeovers().map(takeover => takeover.sessionId) ?? []),
    // Independent workers can keep working after their lead CLI exits.
    ...(options.includeTeamWorkers ? listTeamPlanRuntimeParentIds() : []),
  ])
  const live: LiveSessionActivity[] = []
  for (const id of ids) {
    // Ephemeral Side Chats never appear in the session list and are tracked by
    // their own popover socket.
    if (isSideChatId(id)) continue
    // Power management must see workers even when their lead's turn is idle.
    // The phone/pet projection still hides them by default.
    if (!options.includeTeamWorkers && conversationService.isTeamWorkerSession(id)) continue
    const activityState = getSessionChatActivityState(id)
    if (activityState === 'running' || activityState === 'waiting') {
      live.push({ id, activityState })
    } else if (options.includeTeamWorkers && hasActiveTeamWorkForParent(id)) {
      // TeamPlanRuntime starts workers outside this handler's turn observer.
      // Its own lifecycle also covers automatic continuation between turns.
      live.push({ id, activityState: 'running' })
    }
  }
  return live
}

function formatBrowserTakeoverPreview(takeover: { reason?: string; message?: string }): string {
  const message = typeof takeover.message === 'string'
    ? takeover.message.replace(/\s+/g, ' ').trim().slice(0, 200)
    : ''
  if (message) return message
  switch (takeover.reason) {
    case 'login':
      return '浏览器需要登录，请在电脑上完成并继续'
    case 'two_factor':
      return '浏览器需要二次验证，请在电脑上完成并继续'
    case 'captcha':
      return '浏览器需要完成验证码，请在电脑上处理并继续'
    case 'payment':
      return '浏览器需要支付确认，请在电脑上处理并继续'
    case 'destructive':
      return '浏览器需要确认敏感操作，请在电脑上处理并继续'
    case 'permission':
      return '浏览器需要权限确认，请在电脑上处理并继续'
    default:
      return '浏览器等待你接管操作'
  }
}

export function listMobileSessionActivity() {
  const browserTakeovers = new Map(
    (peekBrowserUseService()?.listPendingTakeovers() ?? []).map(takeover => [takeover.sessionId, takeover]),
  )
  const ids = new Set([
    ...conversationService.getActiveSessions(), ...activeUserTurns.keys(),
    ...activeCliRuns, ...legacyQueuedSessionChats, ...terminalSessionChatStates.keys(),
    ...activeAgentTasks.keys(), ...activeNonAgentTasks.keys(),
    ...browserTakeovers.keys(),
  ])
  return [...ids]
    .filter(id => !isSideChatId(id) && !conversationService.isTeamWorkerSession(id))
    .map(id => {
    const activityState = getSessionChatActivityState(id)
    const request = activityState === 'waiting' ? conversationService.getPendingPermissionRequests(id)[0] : undefined
    const computerUse = activityState === 'waiting' ? computerUseApprovalService.getPendingRequests(id)[0] : undefined
    const browserTakeover = activityState === 'waiting' ? browserTakeovers.get(id) : undefined
    const timing = getMobileActivityTiming(id)
    const questions = request?.toolName === 'AskUserQuestion' ? request.input.questions : undefined
    const firstQuestion = Array.isArray(questions) ? questions[0] : undefined
    const text = request?.toolName === 'Bash' ? request.input.command : firstQuestion && typeof firstQuestion === 'object' ? firstQuestion.question : undefined
    // Project only the visible decision text; never serialize arbitrary tool input.
    const preview = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
    return {
      id, activityState, ...timing,
      // Only a turn still in flight can stall; a finished turn kept "running" by a
      // background task has no further output to wait for.
      ...(timing ? { stalled: activityState === 'running' && timing.completedAt === undefined && Date.now() - timing.lastProgressAt >= 300000 } : {}),
      ...(request ? {
        requestId: request.requestId,
        toolName: request.toolName,
        preview: preview || (request.toolName === 'AskUserQuestion' ? '等待你回答问题' : request.toolName === 'ExitPlanMode' ? '计划等待确认' : '等待工具权限确认'),
        ...(request.autoAnswerDeadline !== undefined ? { autoAnswerDeadline: request.autoAnswerDeadline } : {}),
      } : computerUse ? {
        requestId: computerUse.requestId,
        toolName: 'ComputerUse',
        preview: '等待电脑操作权限确认',
      } : browserTakeover ? {
        decision: 'browser_takeover' as const,
        preview: formatBrowserTakeoverPreview(browserTakeover),
        browserTakeover: {
          takeoverId: browserTakeover.takeoverId,
          reason: browserTakeover.reason,
        },
      } : {}),
    }
  })
}

/** Compatibility fallback for the legacy REST enqueue endpoint. */
export function markSessionChatQueued(sessionId: string): void {
  beginSessionChatActivity(sessionId)
  legacyQueuedSessionChats.add(sessionId)
}

/** Compatibility reset for the legacy REST stop endpoint. */
export function clearLegacySessionChatState(sessionId: string): void {
  legacyQueuedSessionChats.delete(sessionId)
  terminalSessionChatStates.delete(sessionId)
  interruptedSessionChats.delete(sessionId)
}
const validPermissionModes = new Set<PermissionMode>([
  'default',
  'acceptEdits',
  'plan',
  'bypassPermissions',
  'dontAsk',
  'auto',
])

function isPermissionMode(value: unknown): value is PermissionMode {
  return typeof value === 'string' && validPermissionModes.has(value as PermissionMode)
}

const runtimeTransitionPromises = new Map<string, Promise<void>>()
const sessionStartupPromises = new Map<string, Promise<void>>()
const runtimeOverrideVersions = new Map<string, number>()
const sessionStartupRuntimeVersions = new Map<string, number>()
const lastResolvedStartupWorkDirs = new Map<string, string>()
const prewarmPendingSessions = new Set<string>()
const prewarmedSessions = new Set<string>()
const prewarmIdleTimers = new Map<string, ReturnType<typeof setTimeout>>()
const DEFAULT_PREWARM_IDLE_TIMEOUT_MS = 5 * 60_000
const VALID_CLAUDE_EFFORT_LEVELS = new Set(['low', 'medium', 'high', 'xhigh', 'max'])

async function sendRepositoryStartupStatus(
  ws: SessionConnection,
  sessionId: string,
  reason: 'user_message' | 'prewarm_session',
): Promise<void> {
  if (reason !== 'user_message') return

  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
  const repository = launchInfo?.repository
  if (!repository) return

  if (shouldCreateWorktreeForSessionLaunch(launchInfo)) {
    sendMessage(ws, { type: 'status', state: 'thinking', verb: 'Creating worktree' })
  }
}

export function getSlashCommands(sessionId: string): SessionSlashCommand[] {
  return sessionSlashCommands.get(sessionId) || []
}

function usageNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

/**
 * Generation timings the CLI reports on its `result` message.
 *
 * These used to be dropped here, which is why nothing downstream could say how fast tokens were
 * being produced. `decode_ms` is the one that matters: it spans only the time the model spent
 * emitting tokens, so `output_tokens / decode_ms` is a rate rather than a number diluted by
 * prefill and tool execution. All four are 0/absent together when the turn produced no timed
 * stream (non-streaming fallback, or a CLI too old to report them).
 */
function translateCliTiming(cliMsg: Record<string, unknown>): TurnTiming | undefined {
  const durationMs = usageNumber(cliMsg.duration_ms)
  const durationApiMs = usageNumber(cliMsg.duration_api_ms)
  const decodeMs = usageNumber(cliMsg.decode_ms)
  const ttftMs = usageNumber(cliMsg.ttft_ms)
  if (durationMs === 0 && durationApiMs === 0 && decodeMs === 0 && ttftMs === 0) {
    return undefined
  }
  return {
    duration_ms: durationMs,
    duration_api_ms: durationApiMs,
    ttft_ms: ttftMs,
    decode_ms: decodeMs,
  }
}

function translateCliUsage(usage: unknown): TokenUsage {
  const record = usage && typeof usage === 'object'
    ? usage as Record<string, unknown>
    : {}
  const cacheReadTokens = usageNumber(record.cache_read_input_tokens ?? record.cache_read_tokens)
  const cacheCreationTokens = usageNumber(record.cache_creation_input_tokens ?? record.cache_creation_tokens)

  return {
    input_tokens: usageNumber(record.input_tokens),
    output_tokens: usageNumber(record.output_tokens),
    ...(cacheReadTokens > 0 ? { cache_read_tokens: cacheReadTokens } : {}),
    ...(cacheCreationTokens > 0 ? { cache_creation_tokens: cacheCreationTokens } : {}),
  }
}

export type WebSocketData = {
  sessionId: string
  connectedAt: number
  /** `p2p` is the desktop WebRTC endpoint's relay link; `browser-live` streams CDP screencast frames. */
  channel: 'client' | 'sdk' | 'p2p' | 'browser-live'
  browserLiveTabId?: string
  browserLiveSessionId?: string
  browserLiveTarget?: 'workspace' | 'chrome'
  browserLiveMode?: 'live' | 'pip'
  browserLiveDetach?: () => void
  browserLiveSwitchTab?: (tabId: string) => Promise<string>
  browserLiveClosed?: boolean
  /** True when the WebSocket client connected remotely (remote Desktop or remote H5 browser). */
  remoteClient?: boolean
  clientKind?: 'full' | 'pet'
  /** Only a machine-token authenticated local socket may take over an IM lease. */
  powerActivityLeaseAuthorized?: boolean
  sdkToken: string | null
  serverPort: number
  serverHost: string
  /** The client fetches tool-result images by reference (`?media=ref`). */
  mediaRefs?: boolean
  /** The client shows next-prompt suggestions in its composer (`?suggestions=1`). */
  promptSuggestions?: boolean
  /** The client explicitly opted into live automation preview frames (`?livePreview=1`). */
  livePreview?: boolean
  /** The client opted into a resumable stream (see resumableStreams.ts). */
  resume?: import('./resumableStreams.js').ResumeRequest
  /** This socket's close must end its resumable stream (revoke, origin change, user disable). */
  terminal?: boolean
}

// Active WebSocket clients, grouped by session. Desktop, H5, and IM adapters can
// legitimately watch the same running session at the same time.
const activeSessions = new Map<string, Set<SessionConnection>>()

/**
 * Returns true when at least one active WebSocket client attached to `sessionId`
 * is a remote client (e.g. a laptop connected to a Mac mini Desktop Host or H5).
 */
export function isSessionObservedByRemoteClient(sessionId: string): boolean {
  const clients = activeSessions.get(sessionId)
  if (!clients || clients.size === 0) return false
  for (const client of clients) {
    if (client.data.channel === 'client' && client.data.remoteClient) {
      return true
    }
  }
  return false
}
let activePetClient: SessionConnection | null = null

const clientOutputCallbacks = new Map<
  SessionConnection,
  {
    sessionId: string
    callback: (cliMsg: any) => void
  }
>()
const taskNotificationPersistence = new Map<string, Map<string, Promise<void>>>()
const sessionTranscriptEpochs = new Map<string, number>()

export const handleWebSocket = {
  // SDK user-message replay retains original images even when the provider
  // request uses uploaded file references. Ten 5 MiB images plus their envelope
  // exceed Bun's default 16 MiB frame limit and otherwise reconnect forever,
  // preventing the following result from reaching the renderer.
  maxPayloadLength: 64 * 1024 * 1024,
  open(ws: SessionConnection) {
    const { sessionId, channel, sdkToken } = ws.data

    if (channel === 'sdk') {
      if (!conversationService.authorizeSdkConnection(sessionId, sdkToken)) {
        console.warn(`[WS] Rejected SDK connection for session: ${sessionId}`)
        ws.close(SDK_SOCKET_REJECTED_CLOSE_CODE, 'Invalid SDK token')
        return
      }

      conversationService.attachSdkConnection(sessionId, ws)
      console.log(`[WS] SDK connected for session: ${sessionId}`)
      return
    }

    if (ws.data.clientKind === 'pet') {
      const previousPetClient = activePetClient
      activePetClient = ws
      if (previousPetClient && previousPetClient !== ws) {
        previousPetClient.close(1000, 'Pet session switched')
      }
    }

    console.log(`[WS] Client connected for session: ${sessionId}`)

    // Cancel pending cleanup timer if client reconnects
    const pendingTimer = sessionCleanupTimers.get(sessionId)
    if (pendingTimer) {
      clearTimeout(pendingTimer)
      sessionCleanupTimers.delete(sessionId)
    }
    startupDeferredDisconnectCleanups.delete(sessionId)
    // Cancel any "let the running turn finish, then clean up" watcher too —
    // the session is observed again (issue #764).
    cancelSessionDisconnectWatcher(sessionId)
    clearBackgroundTaskDisconnectCeiling(sessionId)

    addActiveClient(sessionId, ws)
    if (prewarmPendingSessions.has(sessionId) || prewarmedSessions.has(sessionId)) {
      bindPrewarmMetadataCapture(sessionId)
    } else {
      bindClientSessionOutput(sessionId, ws)
    }

    const msg: ServerMessage = { type: 'connected', sessionId }
    sendMessage(ws, msg)
    const liveWorkDir = conversationService.getSessionWorkDir(sessionId)
    if (liveWorkDir) {
      sendMessage(ws, { type: 'system_notification', subtype: 'init', data: { cwd: liveWorkDir } })
    }
    if (conversationService.hasSession(sessionId)) {
      const livePermissionMode = conversationService.getSessionPermissionMode(sessionId)
      if (isPermissionMode(livePermissionMode)) {
        sendMessage(ws, { type: 'permission_mode_changed', mode: livePermissionMode })
      }
    }
    const pendingDeferredMode = deferredPermissionModes.get(sessionId)
    if (pendingDeferredMode) {
      sendMessage(ws, { type: 'permission_mode_pending', mode: pendingDeferredMode, reason: 'after_turn' })
    }
    // The persisted transcript is authoritative for a custom title, while the
    // SQLite session-list projection can still be catching up after startup.
    // Replay the title to the connected renderer so the page header, tab, and
    // sidebar do not wait for the background reconciliation watcher.
    void sessionService.getCustomTitle(sessionId).then((title) => {
      if (!title || !activeSessions.get(sessionId)?.has(ws)) return
      sendMessage(ws, { type: 'session_title_updated', sessionId, title })
    }).catch(() => {
      // A missing or temporarily unreadable transcript must not reject the
      // WebSocket connection; the normal session-list refresh remains a fallback.
    })
    const toolRequestIds = replayPendingPermissionRequests(ws, sessionId)
    const computerUseRequestIds = replayPendingComputerUsePermissionRequests(ws, sessionId)
    sendMessage(ws, {
      type: 'permission_requests_snapshot',
      toolRequestIds,
      computerUseRequestIds,
      turnActive: hasLiveUserTurnForClient(sessionId),
    })
    replayAgentStopFailures(ws, sessionId)
    for (const task of activeNonAgentTasks.get(sessionId)?.values() ?? []) {
      if (task.localStopConfirmed) void emitAuthoritativeNonAgentStopped(sessionId, task)
    }
  },

  message(ws: SessionConnection, rawMessage: string | Buffer) {
    if (ws.data.channel === 'sdk') {
      const { sessionId, sdkToken } = ws.data
      if (!conversationService.authorizeSdkConnection(sessionId, sdkToken)) {
        console.warn(`[WS] Rejected stale SDK message for session: ${sessionId}`)
        ws.close(SDK_SOCKET_REJECTED_CLOSE_CODE, 'Stale SDK token')
        return
      }
      const payload = typeof rawMessage === 'string' ? rawMessage : rawMessage.toString()
      conversationService.handleSdkPayload(sessionId, payload, {
        canAcceptPermissionRequest: (message) =>
          canAcceptPermissionRequestDuringStop(sessionId, message),
      })
      return
    }

    // Raising the SDK receive budget must not raise the renderer input budget.
    // The public-access gateway applies its own smaller limit before this handler.
    if (Buffer.byteLength(rawMessage) > 16 * 1024 * 1024) {
      // A bare 1009 only makes the renderer reconnect, so the turn it tried to
      // send (pasted screenshots travel inline as data URLs) vanished without a
      // trace. Say why first; the close still enforces the budget.
      sendError(
        ws,
        'Message exceeds the 16 MiB limit. Attach large images as files instead of pasting them.',
        'CLIENT_MESSAGE_TOO_LARGE',
      )
      ws.close(1009, 'Client message exceeds 16 MiB')
      return
    }

    try {
      const message = JSON.parse(
        typeof rawMessage === 'string' ? rawMessage : rawMessage.toString()
      ) as ClientMessage

      if (migrationMaintenance.isActive && message.type !== 'ping' && message.type !== 'sync_state') {
        if (message.type === 'user_message') releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
        sendError(ws, 'Data migration is in progress', 'MIGRATION_IN_PROGRESS')
        return
      }

      if (ws.data.clientKind === 'pet' && !isPetClientMessageAllowed(message)) {
        sendError(
          ws,
          `Message type ${(message as { type?: unknown }).type ?? 'unknown'} is not available to the pet window`,
          'PET_CAPABILITY_DENIED',
        )
        return
      }

      switch (message.type) {
        case 'user_message': {
          const activeTurn: ActiveUserTurnState = { messageSent: false }
          const powerLeaseId = message.powerActivityLeaseId
          const clear = getDesktopSlashCommand(message.content)
          // Clear is a cancellation control and must bypass a stalled admission.
          const admission = clear?.commandName === 'clear' && !clear.args.trim()
            ? handleUserMessage(ws, message, activeTurn)
            : enqueueUserAdmission(ws.data.sessionId, () => handleUserMessage(ws, message, activeTurn))
          migrationMaintenance.track(admission).catch((err) => {
            const sessionId = ws.data.sessionId
            void diagnosticsService.recordEvent({
              type: 'ws_user_message_failed',
              severity: 'error',
              sessionId,
              summary: err instanceof Error ? err.message : String(err),
              details: err,
            })
            console.error(`[WS] Unhandled error in handleUserMessage:`, err)
            // A queued/newer turn may have replaced this handler while an
            // earlier await was pending. Only the handler that still owns the
            // active-turn token may terminate the desktop state.
            if (
              activeUserTurns.get(sessionId) === activeTurn &&
              !activeTurn.cancelled
            ) {
              failSessionChatActivity(sessionId)
              releaseUserTurnWithoutResult(sessionId, activeTurn)
              const isAntigravityError = err instanceof AntigravityError
              const errorCode = err instanceof ApiError
                ? err.code
                : isAntigravityError
                  ? err.code
                  : 'USER_TURN_FAILED'
              const errorMessage = err instanceof ApiError || isAntigravityError
                ? err.message
                : 'The request could not be started. Please retry.'
              const retryable = isAntigravityError && err.code === 'ANTIGRAVITY_UNSUPPORTED'
                ? false
                : true
              emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'result', is_error: true, result: isAntigravityError ? err.message : 'The request could not be started.' } })
              const titleState = sessionTitleState.get(sessionId)
              if (titleState) titleState.activeTurn = undefined
              sendMessage(ws, {
                type: 'error',
                message: errorMessage,
                code: errorCode,
                retryable,
              })
              sendMessage(ws, { type: 'status', state: 'idle' })
            }
          }).finally(() => releaseAcceptedPowerLease(ws, powerLeaseId))
          break
        }

        case 'permission_response':
          handlePermissionResponse(ws, message)
          break

        case 'ask_user_question_activity':
          conversationService.cancelAutoQuestionAnswer(ws.data.sessionId, message.requestId)
          break

        case 'computer_use_permission_response':
          handleComputerUsePermissionResponse(ws, message)
          break

        case 'set_permission_mode':
          void migrationMaintenance.track(handleSetPermissionMode(ws, message))
          break

        case 'set_runtime_config':
          void migrationMaintenance.track(handleSetRuntimeConfig(ws, message))
          break

        case 'prewarm_session':
          void migrationMaintenance.track(handlePrewarmSession(ws))
          break

        case 'sync_state':
          sendMessage(ws, {
            type: 'session_state',
            turnState: hasLiveUserTurnForClient(ws.data.sessionId)
              ? 'running'
              : 'idle',
            activeBackgroundTaskIds: [
              ...(activeBackgroundTaskIds.get(ws.data.sessionId) ?? []),
            ],
          })
          break

        case 'stop_generation':
          handleStopGeneration(ws, { reapBackgroundTasks: true })
          break

        case 'stop_background_task':
          void migrationMaintenance.track(handleStopBackgroundTask(ws, message))
          break

        case 'ping':
          sendMessage(ws, { type: 'pong' })
          break

        default:
          sendError(ws, `Unknown message type: ${(message as any).type}`, 'UNKNOWN_TYPE')
      }
    } catch (error) {
      sendError(ws, `Invalid message format: ${error}`, 'PARSE_ERROR')
    }
  },

  close(ws: SessionConnection, code: number, reason: string) {
    const { sessionId, channel } = ws.data

    if (channel === 'sdk') {
      console.log(`[WS] SDK disconnected from session: ${sessionId} (${code}: ${reason})`)
      conversationService.detachSdkConnection(sessionId, ws, { code, reason })
      return
    }

    if (activePetClient === ws) activePetClient = null

    console.log(`[WS] Client disconnected from session: ${sessionId} (${code}: ${reason})`)
    if (!removeActiveClient(sessionId, ws)) {
      console.log(`[WS] Ignoring stale client disconnect for session: ${sessionId}`)
      return
    }
    removeClientOutputCallback(ws)

    if (hasActiveClients(sessionId)) {
      return
    }

    // No clients left. A foreground turn or background task that is still
    // running must finish (issue #764) — never kill it just because a renderer
    // closed. Defer cleanup until all active work completes, then apply the
    // idle grace period. Sessions that are already idle go straight to the timer.
    if (hasActiveSessionWork(sessionId)) {
      // If the CLI runtime is already gone but turn/task bookkeeping lingers,
      // no completion event will ever arrive to clear it. Publish terminal
      // bookends now so a later reconnect does not re-hydrate a ghost "Running".
      // A deliberate restart never reaches here: it stops the runtime without
      // emitting an error result, and startSession re-creates the session.
      if (!conversationService.hasSession(sessionId) && hasTrackedTaskRecords(sessionId)) {
        const knownExit = runtimeExitStoppedSessions.has(sessionId)
        runtimeExitStoppedSessions.add(sessionId)
        if (!knownExit) runtimeExitFailedSessions.add(sessionId)
        activeCliRuns.delete(sessionId)
        cliRunsAwaitingBackgroundTasks.delete(sessionId)
        const turn = activeUserTurns.get(sessionId)
        if (turn && !sessionStartupPromises.has(sessionId)) clearActiveUserTurn(sessionId, turn)
        void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)
        void emitAuthoritativeStoppedForActiveAgents(sessionId)
        scheduleDisconnectCleanup(sessionId)
        return
      }
      // A turn blocked on permission cannot finish without user input. Keep the
      // completion watcher for early cleanup, but also enforce the existing
      // pending-permission maximum so an abandoned prompt cannot pin the CLI.
      if (conversationService.getPendingPermissionRequests(sessionId).length > 0) {
        scheduleDisconnectCleanup(sessionId)
      }
      console.log(`[WS] Session ${sessionId} still running after disconnect; keeping CLI alive until active work finishes`)
      watchTurnCompletionForCleanup(sessionId)
      return
    }

    scheduleDisconnectCleanup(sessionId)
    watchTurnCompletionForCleanup(sessionId)
  },

  drain(ws: SessionConnection) {
    // Backpressure handling - called when the socket is ready to receive more data
  },
}

// ============================================================================
// Message handlers
// ============================================================================

function releaseAcceptedPowerLease(ws: SessionConnection, leaseId: unknown): void {
  if (ws.data.powerActivityLeaseAuthorized === true) releasePowerActivityLease(leaseId)
}

async function handleUserMessage(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'user_message' }>,
  activeTurn: ActiveUserTurnState,
  delivery?: { messageId: string; sourceSessionId?: string; scheduledTask?: ScheduledTaskMetadata; canSend?: () => boolean; beforeSend?: () => Promise<boolean>; signal?: AbortSignal },
) {
  const persistTitleSource = sessionService.shouldPersistSession()
  const { sessionId } = ws.data
  const collaboration = delivery && !delivery.scheduledTask

  const desktopSlashCommand = delivery ? null : getDesktopSlashCommand(message.content)
  if (desktopSlashCommand?.commandName === 'clear' && desktopSlashCommand.args.trim()) {
    sendMessage(ws, {
      type: 'error',
      message: 'The /clear command does not accept arguments.',
      code: 'INVALID_SLASH_COMMAND_ARGS',
    })
    sendMessage(ws, { type: 'status', state: 'idle' })
    return
  }

  if (desktopSlashCommand?.commandName === 'clear') {
    await handleDesktopClearCommand(ws)
    return
  }

  const existingTurn = activeUserTurns.get(sessionId)
  if (conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID &&
    ((existingTurn?.messageSent && !existingTurn.cancelled) || conversationService.isAntigravityResponding(sessionId))) {
    if (delivery) {
      sendError(ws, 'Antigravity is still responding. Stop or wait for the current response before sending another message.', 'ANTIGRAVITY_TURN_BUSY')
      return
    }
    let steerResult: 'steered' | 'busy' | 'not_responding'
    try {
      const steerContent = await resolveSessionReferenceContext(
        message.content,
        message.sessionReferences,
        async id => Boolean(await sessionService.getSessionSummary(id)),
      )
      if (message.sessionReferences?.length) {
        recordAuthorizedSessionReferences(sessionId, message.sessionReferences.map(ref => ref.sessionId))
      }
      steerResult = await conversationService.steerAntigravityMessage(
        sessionId,
        steerContent,
        message.attachments,
        { messageUuid: crypto.randomUUID() },
      )
    } catch (err) {
      releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
      const isAntigravityError = err instanceof AntigravityError
      const isApiError = err instanceof ApiError
      sendMessage(ws, {
        type: 'error',
        message: isApiError || isAntigravityError ? err.message : 'The request could not be sent to Antigravity.',
        code: isApiError ? err.code : isAntigravityError ? err.code : 'ANTIGRAVITY_TURN_BUSY',
        retryable: false,
      })
      return
    }
    if (steerResult === 'steered') {
      releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
      mobileActivityClock.progress(sessionId)
      return
    }
    if (steerResult === 'busy') {
      releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
      sendError(ws, 'Antigravity cannot accept a mid-turn guide right now. Resolve the active prompt or wait for the current response to finish.', 'ANTIGRAVITY_TURN_BUSY')
      return
    }
    const latestTurn = activeUserTurns.get(sessionId)
    if (latestTurn?.messageSent && !latestTurn.cancelled) {
      releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
      sendError(ws, 'Antigravity is still responding. Stop or wait for the current response before sending another message.', 'ANTIGRAVITY_TURN_BUSY')
      return
    }
  }

  // Keep a stopped-turn fence until the replacement replay proves that later
  // output belongs to this turn, while allowing validated input to start its
  // own activity lifecycle.
  beginSessionChatActivity(sessionId)
  clearPrewarmState(sessionId)

  // Send thinking status
  sendMessage(ws, { type: 'status', state: 'thinking', verb: 'Thinking' })

  activeTurn.expectedReplayUuid ??= crypto.randomUUID()
  activeTurn.expectedLocalCommand = desktopSlashCommand ?? undefined
  activeTurn.replacementAfterStop =
    sessionStopRequested.has(sessionId) || agentStopRequestedSessions.has(sessionId)
  activeTurn.admissionPending = !collaboration
  activeUserTurns.set(sessionId, activeTurn)
  releaseAcceptedPowerLease(ws, message.powerActivityLeaseId)
  nonAgentStopRequestedSessions.delete(sessionId)
  clearBackgroundTaskDisconnectCeiling(sessionId)

  const content = await resolveSessionReferenceContext(message.content, message.sessionReferences,
    async id => Boolean(await sessionService.getSessionSummary(id)))
  if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
  if (message.sessionReferences?.length) {
    recordAuthorizedSessionReferences(sessionId, message.sessionReferences.map(ref => ref.sessionId))
  }
  let admission: Awaited<ReturnType<typeof admitSessionUserTurn>> | undefined
  if (!collaboration) {
    try {
      admission = await admitSessionUserTurn(sessionId, () =>
        activeUserTurns.get(sessionId) === activeTurn && !activeTurn.cancelled)
    } catch (error) {
      if (activeUserTurns.get(sessionId) === activeTurn && !activeTurn.cancelled) {
        releaseUserTurnWithoutResult(sessionId, activeTurn)
        sendMessage(ws, {
          type: 'error',
          message: error instanceof Error ? error.message : 'The request could not be started. Please retry.',
          code: error instanceof ApiError ? error.code : 'USER_TURN_FAILED',
          retryable: true,
        })
        sendMessage(ws, { type: 'status', state: 'idle' })
      }
      return
    }
  }
  let titleTurnNumber: number | null = null
  let removeTitleOutputCallback: (() => void) | null = null
  let removeActiveTurnOutputCallback: (() => void) | null = null
  const detachActiveTurnOutput = () => {
    const fn = removeActiveTurnOutputCallback
    removeActiveTurnOutputCallback = null
    fn?.()
  }
  const detachTitleOutput = () => {
    const fn = removeTitleOutputCallback
    removeTitleOutputCallback = null
    fn?.()
  }
  const clearPendingTitleTurn = () => {
    if (titleTurnNumber !== null) {
      discardActiveTitleTurn(sessionId, titleTurnNumber)
      titleTurnNumber = null
    }
  }
  try {
    if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
    activeTurn.admissionPending = false
    if (!collaboration) emitSessionTurnEvent({ type: 'user-input', sessionId })

    const initialRuntimeTransition = await waitForRuntimeTransitionBeforeUserTurn(ws, sessionId)
    if (
      !initialRuntimeTransition.ok ||
      activeUserTurns.get(sessionId) !== activeTurn ||
      activeTurn.cancelled
    ) {
      releaseUserTurnWithoutResult(sessionId, activeTurn)
      return
    }
    if (initialRuntimeTransition.waited) {
      sendMessage(ws, { type: 'status', state: 'thinking', verb: 'Thinking' })
    }

    // Track and emit the first placeholder title before CLI startup/streaming.
    let titleState = sessionTitleState.get(sessionId)
    if (!titleState) {
      const { hasCustomTitle, hasExistingTranscript } = await readTitleStateMetadata(sessionId)
      if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
      titleState = {
        userMessageCount: 0,
        hasCustomTitle,
        hasExistingTranscript,
        persistTitleSource,
        firstUserMessage: '',
        completedTurns: [],
        startedGenerationKeys: new Set<string>(),
        generationSeq: 0,
      }
      sessionTitleState.set(sessionId, titleState)
    }
    const titleInput = delivery?.scheduledTask ? '' : getTitleInputForUserMessage(message.content, desktopSlashCommand)
    titleTurnNumber = null
    if (titleInput) {
      titleState.persistTitleSource &&= persistTitleSource
      titleState.userMessageCount++
      titleTurnNumber = titleState.userMessageCount
      titleState.activeTurn = {
        count: titleTurnNumber,
        userText: titleInput,
        assistantText: '',
      }
      if (titleState.userMessageCount === 1) {
        titleState.firstUserMessage = titleInput
      }
      // Finish the local title write before startup scans and replaces the
      // empty transcript. Concurrent metadata I/O can invalidate those reads.
      await triggerTitleGeneration(ws, sessionId, 'user-message')
    }

    if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return

    // 启动 CLI 子进程（如果还没有）
    try {
      await ensureCliSessionStarted(ws, sessionId, 'user_message')
    } catch (err) {
      if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
      const errMsg = err instanceof Error ? err.message : String(err)
      const code =
        err instanceof ConversationStartupError || err instanceof AntigravityError ? err.code : 'CLI_START_FAILED'
      console.error(`[WS] CLI start failed for ${sessionId}: ${errMsg}`)
      const diagnosticMessage = await buildSessionStartupDiagnosticMessage(sessionId, errMsg)
      if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return
      sendMessage(ws, {
        type: 'error',
        message: diagnosticMessage,
        code,
        retryable:
          err instanceof ConversationStartupError ? err.retryable : false,
      })
      sendMessage(ws, { type: 'status', state: 'idle' })
      failSessionChatActivity(sessionId)
      releaseUserTurnWithoutResult(sessionId, activeTurn)
      if (!collaboration) emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'result', is_error: true, result: diagnosticMessage } })
      return
    }

    if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) {
      stopRuntimeStartedByCancelledAdmission(sessionId, activeTurn)
      return
    }

    const startupRuntimeTransition = await waitForRuntimeTransitionBeforeUserTurn(ws, sessionId)
    if (
      startupRuntimeTransition.ok &&
      activeUserTurns.get(sessionId) === activeTurn &&
      !activeTurn.cancelled
    ) {
      if (startupRuntimeTransition.waited) {
        sendMessage(ws, { type: 'status', state: 'thinking', verb: 'Thinking' })
      }
    } else {
      releaseUserTurnWithoutResult(sessionId, activeTurn)
      return
    }

    bindSessionTurnObserver(sessionId)

    // Register the callback before sending the turn so startup errors are not lost.
    // Keep output muted until the current user turn is enqueued to avoid forwarding
    // any pre-turn SDK chatter as fresh chat history.
    let userMessageSent = false
    const shouldForwardCurrentTurnLocalCommand =
      createCurrentTurnLocalCommandForwarder(desktopSlashCommand)
    removeTitleOutputCallback = titleTurnNumber === null
      ? null
      : bindTitleSessionOutput(ws, sessionId, activeTurn, () => userMessageSent)

    bindAllClientSessionOutputs(sessionId, {
      shouldForward: (cliMsg) => {
        if (
          userMessageSent ||
          (cliMsg.type === 'result' && cliMsg.is_error) ||
          isAgentRunMessageFrame(cliMsg)
        ) {
          return true
        }
        return shouldForwardCurrentTurnLocalCommand(cliMsg)
      },
    })
    removeActiveTurnOutputCallback = bindActiveUserTurnCompletion(ws, sessionId, activeTurn)

    // The renderer may have left while the CLI was still starting, before this
    // turn could flip messageSent=true. The disconnect handler cannot attach an
    // effective output watcher until the ConversationService session exists, so
    // refresh it here, immediately before sending the turn, to observe a
    // permission request that arrives after the disconnect.
    refreshDisconnectedTurnCleanupWatcher(sessionId)

    await waitForTeamRuntimeLeadReady(sessionId)
    activeTurn.sendStarted = true
    const sent = delivery
      ? await (async () => {
          if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) return false
          const request = delivery.scheduledTask
            ? { subtype: 'enqueue_scheduled_task', message_id: delivery.messageId, text: content, scheduled_task: delivery.scheduledTask, start_if_idle: true }
            : { subtype: 'enqueue_session_message', message_id: delivery.messageId, sender_session_id: delivery.sourceSessionId, text: content, start_if_idle: true }
          const result = await conversationService.requestControl(sessionId, request, 10_000, delivery.signal,
            () => activeUserTurns.get(sessionId) === activeTurn && !activeTurn.cancelled && (delivery.canSend?.() ?? true), delivery.beforeSend)
          if (result.status !== 'queued' && result.status !== 'consumed') return false
          activeTurn.collaborationAck = result.status
          activeTurn.messageSent = true
          if (result.status === 'consumed') {
            clearActiveUserTurn(sessionId, activeTurn)
            detachActiveTurnOutput()
          }
          return true
        })()
      : await conversationService.sendMessage(
      sessionId,
      content,
      message.attachments,
      {
        canSend: () =>
          activeUserTurns.get(sessionId) === activeTurn && !activeTurn.cancelled,
        messageUuid: activeTurn.expectedReplayUuid,
        onCommitted: () => {
          activeTurn.messageSent = true
        },
      },
    )
    if (delivery && sent && activeTurn.messageSent && !activeUserTurns.has(sessionId)) return
    if (activeUserTurns.get(sessionId) !== activeTurn || activeTurn.cancelled) {
      // Once onCommitted has run the SDK owns this turn and will still emit its
      // terminal result. Keep the completion callback long enough to consume
      // that boundary; only an admission revoked before the socket write is safe
      // to detach immediately.
      if (!activeTurn.messageSent) detachActiveTurnOutput()
      detachTitleOutput()
      clearPendingTitleTurn()
      if (!activeTurn.messageSent) {
        stopRuntimeStartedByCancelledAdmission(sessionId, activeTurn)
      }
      return
    }
    if (!sent) {
      detachActiveTurnOutput()
      releaseUserTurnWithoutResult(sessionId, activeTurn)
      detachTitleOutput()
      clearPendingTitleTurn()
      sendMessage(ws, {
        type: 'error',
        message: 'CLI process is not running. The session may have ended or the process crashed.',
        code: 'CLI_NOT_RUNNING',
      })
      sendMessage(ws, { type: 'status', state: 'idle' })
      failSessionChatActivity(sessionId)
      if (!collaboration) emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'result', is_error: true, result: 'CLI process is not running.' } })
      return
    }

    userMessageSent = true
    activeTurn.messageSent = true
    if (!collaboration) emitSessionTurnEvent({ type: 'input-committed', sessionId })
    // After the user's own words, so the lead weighs them first.
    if (!delivery) {
      void noteLeadUserMessage(sessionId).catch(error =>
        console.error('[WS] cannot tell the lead about its stopped team members', error),
      )
    }
  } finally {
    if (!activeTurn.messageSent) {
      detachActiveTurnOutput()
      detachTitleOutput()
      clearPendingTitleTurn()
      if (
        activeTurn.cancelled &&
        !hasActiveCliRun(sessionId) &&
        !conversationService.isAntigravityResponding(sessionId)
      ) {
        clearSettledAutonomousStopState(sessionId)
      }
      await admission?.release()
    }
  }
}

/**
 * Wait briefly for an active or cancelling turn (for example Antigravity
 * finishing its post-takeover reply or cancelling after user-initiated
 * Takeover) to settle to `'idle'` before submitting a takeover resume turn.
 */
export async function waitForSessionTurnIdle(
  sessionId: string,
  timeoutMs = 8_000,
): Promise<boolean> {
  if (getSessionTurnState(sessionId) === 'idle') return true
  const deadline = Date.now() + Math.max(0, timeoutMs)
  const pendingAntigravity = conversationService.getAntigravityTurnCompletion(sessionId)
  if (pendingAntigravity) {
    const remaining = Math.max(0, deadline - Date.now())
    if (remaining > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          pendingAntigravity,
          new Promise<void>(resolve => {
            timer = setTimeout(resolve, remaining)
          }),
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
    if (getSessionTurnState(sessionId) === 'idle') return true
  }
  while (Date.now() < deadline) {
    if (getSessionTurnState(sessionId) === 'idle') return true
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  return getSessionTurnState(sessionId) === 'idle'
}

/** Shared turn admission for desktop input and independent background sessions. */
export async function submitSessionTurn(
  sessionId: string,
  content: string,
  options: { serverHost: string; serverPort: number; messageId: string; sourceSessionId: string; canSend?: () => boolean },
): Promise<{ status: 'queued' | 'consumed' }> {
  if (options.canSend && !options.canSend()) throw new Error('Session delivery was cancelled')
  if (hasPendingOrActiveUserTurn(sessionId)) throw new Error('Session already has an active turn')
  let failure: string | undefined
  const connection = sessionTurnConnection(sessionId, options, message => {
    if (message.type === 'error') failure = message.message
  })
  const turn: ActiveUserTurnState = { messageSent: false, expectedReplayUuid: sessionMessageUuid(options.messageId) }
  try {
    await handleUserMessage(connection, { type: 'user_message', content }, turn, options)
  } catch (error) {
    if (activeUserTurns.get(sessionId) === turn) {
      releaseUserTurnWithoutResult(sessionId, turn)
      failSessionChatActivity(sessionId)
    }
    throw error
  }
  if (!turn.messageSent) throw new Error(failure ?? 'Session turn was cancelled before delivery')
  if (!turn.collaborationAck) throw new Error('CLI did not acknowledge the session message')
  return { status: turn.collaborationAck }
}

/** Host-only scheduled input uses normal admission and its own provenance. */
export async function submitScheduledTaskTurn(
  sessionId: string,
  content: string,
  options: { serverHost: string; serverPort: number; messageId: string; scheduledTask: ScheduledTaskMetadata; canSend?: () => boolean; beforeSend?: () => Promise<boolean>; signal?: AbortSignal },
): Promise<{ status: 'queued' | 'consumed' }> {
  if (options.signal?.aborted || (options.canSend && !options.canSend())) throw new Error('Scheduled delivery was cancelled')
  const turnState = getSessionTurnState(sessionId, SCHEDULED_TASK_TURN_STATE_OPTIONS)
  if (turnState === 'blocked') throw new Error('Session is blocked on a pending approval or admission')
  if (turnState !== 'idle') throw new Error('Session already has an active turn')
  let failure: string | undefined
  const connection = sessionTurnConnection(sessionId, options, message => {
    if (message.type === 'error') failure = message.message
  })
  const turn: ActiveUserTurnState = { messageSent: false, expectedReplayUuid: sessionMessageUuid(options.messageId), scheduledTask: options.scheduledTask }
  try {
    await handleUserMessage(connection, { type: 'user_message', content }, turn, options)
  } catch (error) {
    if (activeUserTurns.get(sessionId) === turn) {
      releaseUserTurnWithoutResult(sessionId, turn)
      failSessionChatActivity(sessionId)
    }
    throw error
  }
  if (!turn.messageSent || !turn.collaborationAck) throw new Error(failure ?? 'CLI did not acknowledge the scheduled task')
  return { status: turn.collaborationAck }
}

function sessionTurnConnection(
  sessionId: string,
  endpoint: { serverHost: string; serverPort: number },
  observe?: (message: ServerMessage) => void,
): SessionConnection {
  return {
    data: { sessionId, connectedAt: Date.now(), channel: 'client', sdkToken: null, ...endpoint },
    send(data) {
      const message = JSON.parse(String(data)) as ServerMessage
      observe?.(message)
      sendToSession(sessionId, message)
      return 1
    },
    close() {},
  }
}

export function stopSessionTurn(sessionId: string, teamPauseCause: TeamRuntimePauseCause): void {
  handleStopGeneration(sessionTurnConnection(sessionId, { serverHost: '127.0.0.1', serverPort: 0 }), { teamPauseCause })
}

/** User-issued HTTP stop: mirrors WebSocket `stop_generation` including background task reaping. */
export function interruptUserSession(sessionId: string): void {
  if (
    !hasActiveClients(sessionId) &&
    !conversationService.hasSession(sessionId) &&
    !hasActiveSessionWork(sessionId) &&
    !sessionStartupPromises.has(sessionId) &&
    !runtimeTransitionPromises.has(sessionId) &&
    conversationService.getPendingPermissionRequests(sessionId).length === 0 &&
    computerUseApprovalService.getPendingRequests(sessionId).length === 0
  ) {
    cancelQueuedUserAdmissions(sessionId)
    emitSessionTurnEvent({ type: 'stopped', sessionId })
    clearLegacySessionChatState(sessionId)
    return
  }
  handleStopGeneration(
    sessionTurnConnection(sessionId, { serverHost: '127.0.0.1', serverPort: 0 }),
    { reapBackgroundTasks: true },
  )
  if (!hasActiveClients(sessionId)) {
    if (hasActiveSessionWork(sessionId)) {
      if (conversationService.hasSession(sessionId) && !sessionDisconnectWatchers.has(sessionId)) {
        refreshDisconnectedTurnCleanupWatcher(sessionId)
      }
    } else {
      scheduleDisconnectedSessionCleanupIfIdle(sessionId)
    }
  }
}

/** Cancel only the scheduled delivery that still owns this session's turn. */
export function stopScheduledTaskTurn(sessionId: string, messageId: string): void {
  if (activeUserTurns.get(sessionId)?.expectedReplayUuid !== sessionMessageUuid(messageId)) return
  stopSessionTurn(sessionId, 'system')
}

/** Read the applied process snapshot; never substitute the global provider for a stale explicit choice. */
export async function getCollaborationRuntime(sessionId: string): Promise<SessionRuntimeSelection> {
  strictCollaborationRuntimeSessions.add(sessionId)
  const live = conversationService.getSessionRuntimeSelection(sessionId)
  if (live) return resolveSessionRuntime({}, live)
  const selected = runtimeOverrides.get(sessionId)
  if (selected && !deferredRuntimeRestarts.has(sessionId)) return resolveSessionRuntime({}, {
    providerId: selected.providerId, modelId: selected.modelId,
    ...(selected.effort ? { effortLevel: selected.effort } : {}),
    ...(selected.openAIFastMode !== undefined ? { openAIFastMode: selected.openAIFastMode } : {}),
  })
  const saved = await sessionService.getSessionLaunchInfo(sessionId)
  if (saved?.runtimeModelId) return resolveSessionRuntime({}, {
    providerId: saved.runtimeProviderId ?? null, modelId: saved.runtimeModelId,
    ...(saved.effortLevel ? { effortLevel: saved.effortLevel } : {}),
    ...(saved.openAIFastMode !== undefined ? { openAIFastMode: saved.openAIFastMode } : {}),
  })
  const { activeId } = await providerService.listProviders()
  return resolveSessionRuntime({ providerId: activeId }, { providerId: activeId, modelId: 'default' })
}

/** Programmatic user Stop: revoke admissions and wait for process shutdown, not a UI idle frame. */
export async function stopCollaborationRuntime(sessionId: string, teamPauseCause: TeamRuntimePauseCause): Promise<void> {
  await enqueueRuntimeTransition(sessionId, async () => {
    const pendingStartup = sessionStartupPromises.get(sessionId)
    handleStopGeneration(sessionTurnConnection(sessionId, { serverHost: '127.0.0.1', serverPort: 0 }), { reapBackgroundTasks: true, teamPauseCause })
    await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
    if (pendingStartup) {
      await pendingStartup.catch(() => undefined)
      await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
    }
    const activeTurn = activeUserTurns.get(sessionId)
    if (activeTurn?.cancelled) releaseUserTurnWithoutResult(sessionId, activeTurn)
    endReplacedCliRun(sessionId)
    await emitAuthoritativeStoppedForActiveAgents(sessionId)
    await emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)
  })
}

/** Keep HTTP history rewrites in the same queue as startup and runtime changes. */
export async function runSessionRewind<T>(
  sessionId: string,
  rewind: (stopRuntime: () => Promise<void>) => Promise<T>,
): Promise<T> {
  // A later message waiting behind an existing transition is not the turn the
  // rewind interrupted. In particular, a second queued rewind must not cancel it.
  const activeTurn = activeUserTurns.get(sessionId)
  const turnToCancel = !runtimeTransitionPromises.has(sessionId) || activeTurn?.messageSent || activeTurn?.sendStarted
    ? activeTurn
    : undefined
  let result!: T
  let failure: { error: unknown } | undefined
  await enqueueRuntimeTransition(sessionId, async () => {
    try {
      result = await rewind(async () => {
        // The service calls this only after validating the selected target. An
        // invalid rewind must not stop the user's current work.
        if (turnToCancel) {
          turnToCancel.cancelled = true
          releaseUserTurnWithoutResult(sessionId, turnToCancel)
        }
        const pendingStartup = sessionStartupPromises.get(sessionId)
        await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
        if (pendingStartup) {
          // Startup may have been waiting on metadata before a process existed.
          // Drain it and stop again before the transcript can be replaced.
          await pendingStartup.catch(() => undefined)
          await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
        }
        endReplacedCliRun(sessionId)
      })
    } catch (error) {
      // A rejected history request belongs to its HTTP caller. It must not
      // invalidate a later user turn waiting for this transition to settle.
      failure = { error }
    }
  })
  if (failure) throw failure.error
  return result
}

/** Apply an idle worker's complete runtime without a renderer or a speculative CLI launch. */
export async function applyCollaborationRuntime(sessionId: string, selection: SessionRuntimeSelection): Promise<void> {
  strictCollaborationRuntimeSessions.add(sessionId)
  await enqueueRuntimeTransition(sessionId, async () => {
    if (getSessionTurnState(sessionId) !== 'idle') throw ApiError.conflict('Wait for the session to stop before changing its model')
    const runtime = await validateSessionRuntime(selection)
    if (getSessionTurnState(sessionId) !== 'idle') throw ApiError.conflict('Session started while validating its model')
    // Resolve the durable destination before stopping anything; a missing session
    // must not look like a successfully acknowledged selection.
    await resolveRuntimeRestartWorkDir(sessionId)
    await conversationService.stopSessionAndWait(sessionId, undefined, { keepTeamWorkers: true, requireExit: true })
    endReplacedCliRun(sessionId)
    const override: RuntimeOverride = {
      providerId: runtime.providerId, modelId: runtime.modelId,
      ...(runtime.effortLevel ? { effort: runtime.effortLevel } : {}),
      ...(runtime.openAIFastMode !== undefined ? { openAIFastMode: runtime.openAIFastMode } : {}),
    }
    await persistSessionRuntimeConfig(sessionId, override)
    runtimeOverrides.set(sessionId, override)
    runtimeOverrideVersions.set(sessionId, (runtimeOverrideVersions.get(sessionId) ?? 0) + 1)
    deferredRuntimeRestarts.delete(sessionId)
    rejectedRuntimeConfigs.delete(sessionId)
    broadcastAppliedRuntimeConfig(sessionId)
  })
}

export function revokeSessionAdmissionsForMigration(): void {
  for (const sessionId of userAdmissionQueues.keys()) cancelQueuedUserAdmissions(sessionId)
  for (const turn of activeUserTurns.values()) turn.cancelled = true
  for (const timer of prewarmIdleTimers.values()) clearTimeout(timer)
  for (const timer of sessionCleanupTimers.values()) clearTimeout(timer)
  prewarmIdleTimers.clear()
  sessionCleanupTimers.clear()
  startupDeferredDisconnectCleanups.clear()
  for (const remove of sessionDisconnectWatchers.values()) remove()
  sessionDisconnectWatchers.clear()
  for (const tasks of activeAgentTasks.values()) {
    for (const task of tasks.values()) clearAgentStopFinalizationRetry(task)
  }
}

export async function drainSessionWritesForMigration(): Promise<void> {
  await Promise.allSettled([...runtimeTransitionPromises.values(), ...sessionStartupPromises.values()])
  await Promise.all([...taskNotificationPersistence.values()].flatMap(writes => [...writes.values()]))
}

export function isSessionTurnStopped(sessionId: string): boolean {
  return interruptedSessionChats.has(sessionId) || activeUserTurns.get(sessionId)?.cancelled === true
}

export type SessionTurnStateOptions = {
  /** Include CLI runs waiting only on background tasks (`waiting_for_agents`). Defaults to true. */
  includeBackgroundWait?: boolean
  /** Include pending permissions forwarded from child team workers. Defaults to true. */
  includeTeamWorkerPermissions?: boolean
}

export const SCHEDULED_TASK_TURN_STATE_OPTIONS: Readonly<SessionTurnStateOptions> = {
  includeBackgroundWait: false,
  includeTeamWorkerPermissions: false,
}

export function getSessionTurnState(
  sessionId: string,
  options?: SessionTurnStateOptions,
): 'running' | 'blocked' | 'idle' {
  const includeBackgroundWait = options?.includeBackgroundWait ?? true
  const includeTeamWorkerPermissions = options?.includeTeamWorkerPermissions ?? true
  // A manual turn awaiting capacity owns its token, but must not make the
  // collaboration dispatcher treat an unadmitted worker as already running.
  if (activeUserTurns.get(sessionId)?.admissionPending) return 'blocked'
  const pendingPermissions = includeTeamWorkerPermissions
    ? conversationService.getPendingPermissionRequests(sessionId)
    : conversationService.getPendingPermissionRequests(sessionId, { includeTeamWorkers: false })
  if (pendingPermissions.length > 0 ||
    computerUseApprovalService.getPendingRequests(sessionId).length > 0) return 'blocked'
  const cliRunning = activeCliRuns.has(sessionId) &&
    (includeBackgroundWait || !cliRunsAwaitingBackgroundTasks.has(sessionId))
  return hasPendingOrActiveUserTurn(sessionId) ||
    cliRunning ||
    conversationService.isAntigravityResponding(sessionId)
    ? 'running'
    : 'idle'
}

const sessionTurnObservers = new Map<string, (message: any) => void>()
function bindSessionTurnObserver(sessionId: string): void {
  const previous = sessionTurnObservers.get(sessionId)
  if (previous) conversationService.removeOutputCallback(sessionId, previous)
  const callback = (message: any) => {
    // The observer is independent of renderer subscriptions, so background
    // sessions keep their task/permission lifecycle when no page is open.
    if (!hasActiveClients(sessionId)) {
      const cliRunState = trackCliRunState(sessionId, message)
      const taskLifecycle = trackCliBackgroundTaskLifecycle(sessionId, message)
      stopLateAgentTaskIfRequested(sessionId, taskLifecycle)
      stopLateNonAgentTaskIfRequested(sessionId, taskLifecycle)
      closeLateNonAgentTaskAfterRuntimeExit(sessionId, taskLifecycle)
      closeStoppedAgentsAfterRuntimeExit(sessionId, message)
      // Renderer output reaches this through translateCliMessage. A delegated
      // worker starts with no page open, and its init is the only signal that
      // moves its title from the launch placeholder into the worktree transcript.
      cacheSessionInitMetadata(sessionId, message)
      if (!sessionStartupPromises.has(sessionId)) {
        refreshBackgroundTaskDisconnectCeiling(sessionId)
        // Control-only sessions never had a renderer disconnect. Observe their
        // completion after work actually starts; an initial idle frame must
        // not arm cleanup ahead of a side-question/Agent control request.
        if (!sessionDisconnectWatchers.has(sessionId) &&
          (cliRunState === 'running' || taskLifecycle?.running === true)) {
          watchTurnCompletionForCleanup(sessionId)
        }
      }
      if (!taskLifecycle?.suppressForward) {
        const cliPermissionMode = getCliPermissionModeBroadcast(message)
        if (
          cliPermissionMode &&
          !activeSessions.get(sessionId)?.size &&
          !conversationService.isPermissionModeChangePending(sessionId, cliPermissionMode)
        ) {
          handleCliPermissionModeBroadcast(sessionId, message)
        }
        persistThenForwardCliMessage(sessionId, message, () => {})
      }
    }
    queueMicrotask(() => {
      if (sessionTurnObservers.get(sessionId) === callback) {
        emitSessionTurnEvent({ type: 'output', sessionId, message })
      }
    })
  }
  sessionTurnObservers.set(sessionId, callback)
  conversationService.onOutput(sessionId, callback)
}

function clearSessionTurnObserver(sessionId: string): void {
  const callback = sessionTurnObservers.get(sessionId)
  sessionTurnObservers.delete(sessionId)
  if (callback) conversationService.removeOutputCallback(sessionId, callback)
}

function clearActiveUserTurn(sessionId: string, activeTurn: ActiveUserTurnState): void {
  if (activeUserTurns.get(sessionId) === activeTurn) {
    powerActivityClock.changed()
    activeUserTurns.delete(sessionId)
    refreshBackgroundTaskDisconnectCeiling(sessionId)
  }
}

/**
 * Release a user turn that ends without a CLI result (it never reached the
 * CLI). While it was registered, close() armed only an output watcher, and no
 * CLI output will follow, so a session nobody watches would otherwise keep its
 * live CLI with no idle grace at all (issue #1485).
 */
function releaseUserTurnWithoutResult(sessionId: string, activeTurn: ActiveUserTurnState): void {
  if (activeUserTurns.get(sessionId) !== activeTurn) return
  clearActiveUserTurn(sessionId, activeTurn)
  scheduleDisconnectedSessionCleanupIfIdle(sessionId)
}

function matchesActiveTurnReplay(activeTurn: ActiveUserTurnState, cliMsg: any): boolean {
  if (cliMsg?.type === 'system' && cliMsg.subtype === 'session_message_receipt' &&
    cliMsg.status === 'consumed' && (
      cliMsg.source_uuid === activeTurn.expectedReplayUuid ||
      (typeof cliMsg.message_id === 'string' && sessionMessageUuid(cliMsg.message_id) === activeTurn.expectedReplayUuid)
    )) return true
  return cliMsg?.type === 'user' &&
    cliMsg.isReplay === true &&
    typeof cliMsg.uuid === 'string' &&
    cliMsg.uuid === activeTurn.expectedReplayUuid
}

function matchesActiveTurnLocalCommand(
  activeTurn: ActiveUserTurnState,
  cliMsg: any,
): boolean {
  return Boolean(
    activeTurn.expectedLocalCommand &&
    isMatchingCurrentTurnLocalCommand(cliMsg, activeTurn.expectedLocalCommand),
  )
}

function addPendingInterruptedTurnResult(sessionId: string): void {
  pendingInterruptedTurnResults.set(
    sessionId,
    (pendingInterruptedTurnResults.get(sessionId) ?? 0) + 1,
  )
}

function removePendingInterruptedTurnResult(sessionId: string): void {
  const count = pendingInterruptedTurnResults.get(sessionId) ?? 0
  if (count <= 1) {
    pendingInterruptedTurnResults.delete(sessionId)
    return
  }
  pendingInterruptedTurnResults.set(sessionId, count - 1)
}

function forceStopSharedRuntimeForAgentCancellation(sessionId: string): void {
  // A killed runtime cannot emit the foreground turn's interrupted result.
  // Remove that boundary before admitting a replacement (including a local
  // slash command), otherwise its result can be consumed as the dead turn's.
  pendingInterruptedTurnResults.delete(sessionId)
  runtimeExitStoppedSessions.add(sessionId)
  // Losing the CLI cannot confirm every shell descendant stopped: POSIX jobs
  // can create their own process groups, and Windows has no lifetime guard.
  runtimeExitFailedSessions.add(sessionId)
  conversationService.stopSession(sessionId)
  endReplacedCliRun(sessionId)
  clearBackgroundTaskDisconnectCeiling(sessionId)
  cancelSessionDisconnectWatcher(sessionId)
  const stoppedTurn = activeUserTurns.get(sessionId)
  if (
    stoppedTurn?.cancelled &&
    stoppedTurn.replacementAfterStop !== true
  ) {
    clearActiveUserTurn(sessionId, stoppedTurn)
  }
  void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId).then(() => {
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
  })
}

function consumeInterruptedTurnResult(sessionId: string, cliMsg: any): boolean {
  if (!cliMsg || typeof cliMsg !== 'object' || cliMsg.type !== 'result') return false
  if (interruptedTurnResultMessages.get(cliMsg) === sessionId) return true
  if (!pendingInterruptedTurnResults.has(sessionId)) return false
  removePendingInterruptedTurnResult(sessionId)
  interruptedTurnResultMessages.set(cliMsg, sessionId)
  return true
}

function acknowledgeActiveTurnReplay(sessionId: string, cliMsg: any): boolean {
  const activeTurn = activeUserTurns.get(sessionId)
  const replayMatches = activeTurn
    ? matchesActiveTurnReplay(activeTurn, cliMsg)
    : false
  const localCommandMatches = activeTurn && !pendingInterruptedTurnResults.has(sessionId)
    ? matchesActiveTurnLocalCommand(activeTurn, cliMsg)
    : false
  if (
    !activeTurn ||
    activeTurn.cancelled ||
    activeTurn.sendStarted !== true ||
    (!replayMatches && !localCommandMatches)
  ) {
    return false
  }
  if (activeTurn.replacementAfterStop !== true) {
    // A matching receipt/replay can arrive in the same SDK payload batch as
    // control_response before the await continuation flips messageSent.
    if (replayMatches) activeTurn.messageSent = true
    return false
  }

  // The SDK preserves the outbound user-message UUID on normal replays. Pure
  // local slash commands instead expose their parsed command marker after the
  // interrupted result boundary. Either signal proves output now belongs to
  // this replacement turn.
  activeTurn.replacementAfterStop = false
  activeTurn.messageSent = true
  pendingInterruptedTurnResults.delete(sessionId)
  sessionStopRequested.delete(sessionId)
  agentStopRequestedSessions.delete(sessionId)
  nonAgentStopRequestedSessions.delete(sessionId)
  runtimeExitStoppedSessions.delete(sessionId)
  runtimeExitFailedSessions.delete(sessionId)
  return true
}

function stopRuntimeStartedByCancelledAdmission(
  sessionId: string,
  activeTurn: ActiveUserTurnState,
): void {
  if (
    activeTurn.cancelled &&
    !activeUserTurns.has(sessionId) &&
    conversationService.hasSession(sessionId)
  ) {
    conversationService.stopSession(sessionId)
  }
}

function bindActiveUserTurnCompletion(
  ws: SessionConnection,
  sessionId: string,
  activeTurn: ActiveUserTurnState,
): () => void {
  const callback = (cliMsg: any) => {
    const interruptedResult = consumeInterruptedTurnResult(sessionId, cliMsg)
    if (cliMsg?.type === 'result' && activeTurn.scheduledTask && !isAgentRunMessageFrame(cliMsg)) {
      scheduledTurnResults.set(cliMsg, { sessionId, metadata: activeTurn.scheduledTask })
    }
    if (activeTurn.cancelled) {
      if (cliMsg?.type === 'result') {
        const stillOwnsTurn = activeUserTurns.get(sessionId) === activeTurn
        if (
          stillOwnsTurn &&
          interruptedResult &&
          pendingInterruptedTurnResults.has(sessionId)
        ) {
          return
        }
        conversationService.removeOutputCallback(sessionId, callback)
        if (stillOwnsTurn) {
          settleSessionChatActivity(sessionId, cliMsg)
          clearActiveUserTurn(sessionId, activeTurn)
          clearSettledAutonomousStopState(sessionId, cliMsg)
          applyDeferredPermissionModeAfterActiveTurn(ws, sessionId)
        }
      }
      return
    }

    acknowledgeActiveTurnReplay(sessionId, cliMsg)
    if (activeTurn.replacementAfterStop || interruptedResult) return
    mobileActivityClock.progress(sessionId)
    if (
      cliMsg?.type !== 'result' ||
      (!activeTurn.messageSent && !cliMsg.is_error)
    ) return

    settleSessionChatActivity(sessionId, cliMsg)
    conversationService.removeOutputCallback(sessionId, callback)
    clearActiveUserTurn(sessionId, activeTurn)
    // Structurally disarm any prewarm idle timer that a concurrent
    // prewarm_session/user_message flush may have armed on this session: once a
    // turn completes the session is firmly user-owned, so no prewarm reaper
    // should survive — regardless of the order in which the two raced.
    clearPrewarmState(sessionId)
    applyDeferredPermissionModeAfterActiveTurn(ws, sessionId)
    applyDeferredRuntimeRestartAfterActiveTurn(ws, sessionId)
  }

  conversationService.onOutput(sessionId, callback)
  return () => conversationService.removeOutputCallback(sessionId, callback)
}

function shouldDeferRuntimeRestartForActiveTurn(sessionId: string): boolean {
  return activeUserTurns.get(sessionId)?.messageSent === true
}

function applyDeferredPermissionModeAfterActiveTurn(
  ws: SessionConnection,
  sessionId: string,
): void {
  const deferredMode = deferredPermissionModes.get(sessionId)
  if (!deferredMode) return

  deferredPermissionModes.delete(sessionId)
  void enqueueRuntimeTransition(sessionId, async () => {
    if (!conversationService.hasSession(sessionId)) return
    await applyPermissionModeToActiveSession(ws, sessionId, deferredMode)
  })
}

function deferAntigravityPermissionModeRestart(ws: SessionConnection, mode: PermissionMode): boolean {
  const { sessionId } = ws.data
  const completion = conversationService.getAntigravityTurnCompletion(sessionId)
  if (!completion) return false
  // Defer permission-mode restarts (entering or leaving bypass) until any active/detached ACP turn settles.
  deferredPermissionModes.set(sessionId, mode)
  sendToSession(sessionId, { type: 'permission_mode_pending', mode, reason: 'after_turn' })
  void completion.then(current => {
    if (current && deferredPermissionModes.get(sessionId) === mode) {
      applyDeferredPermissionModeAfterActiveTurn(ws, sessionId)
    }
  })
  return true
}

function deferAntigravityRuntimeRestart(ws: SessionConnection, selection: RuntimeOverride): boolean {
  const { sessionId } = ws.data
  const completion = conversationService.getAntigravityTurnCompletion(sessionId)
  if (!completion) return false
  // ACP 后台回复和正在收尾的取消可能不属于当前 WebSocket 输入。
  deferredRuntimeRestarts.set(sessionId, selection)
  void completion.then(current => {
    if (current && deferredRuntimeRestarts.get(sessionId) === selection) {
      applyDeferredRuntimeRestartAfterActiveTurn(ws, sessionId)
    }
  })
  return true
}

function applyDeferredRuntimeRestartAfterActiveTurn(
  ws: SessionConnection,
  sessionId: string,
): void {
  const deferred = deferredRuntimeRestarts.get(sessionId)
  if (!deferred) return

  deferredRuntimeRestarts.delete(sessionId)
  void enqueueRuntimeTransition(sessionId, async () => {
    const currentOverride = runtimeOverrides.get(sessionId)
    if (
      !currentOverride ||
      currentOverride.providerId !== deferred.providerId ||
      currentOverride.modelId !== deferred.modelId ||
      currentOverride.effort !== deferred.effort ||
      !conversationService.hasSession(sessionId)
    ) {
      return
    }
    if (
      currentOverride.providerId === ANTIGRAVITY_PROVIDER_ID &&
      conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID
    ) {
      const liveBefore = conversationService.getSessionRuntimeSelection(sessionId)
      const liveFallbackOverride: RuntimeOverride | undefined = liveBefore
        ? {
            providerId: liveBefore.providerId,
            modelId: liveBefore.modelId ?? ANTIGRAVITY_DEFAULT_MODEL,
            ...(liveBefore.effortLevel ? { effort: liveBefore.effortLevel } : {}),
          }
        : undefined
      const applied = await applyInProcessAntigravityConfig(ws, sessionId, currentOverride, {
        prevOverride: liveFallbackOverride,
        prevOverrideVersion: undefined,
        persistAndBroadcastOnRollback: true,
        broadcastErrorToSession: true,
      })
      if (applied) return
    }
    if (isSideChatId(sessionId)) {
      sendMessage(ws, {
        type: 'error',
        code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE',
        message: 'A temporary side chat cannot restart without losing its history. Open a new side chat to change provider or reasoning effort.',
      })
      return
    }
    await restartSessionWithRuntimeConfig(ws, sessionId)
  })
}

async function applyInProcessAntigravityConfig(
  ws: SessionConnection,
  sessionId: string,
  nextOverride: RuntimeOverride,
  rollback?: {
    prevOverride: RuntimeOverride | undefined
    prevOverrideVersion: number | undefined
    persistAndBroadcastOnRollback?: boolean
    broadcastErrorToSession?: boolean
  },
): Promise<boolean> {
  const beforeLiveSelection = conversationService.getSessionRuntimeSelection(sessionId)
  try {
    const updated = await conversationService.setAntigravityConfig(sessionId, {
      modelId: nextOverride.modelId,
      effortLevel: nextOverride.effort,
    })
    if (!updated) return false
    const afterLiveSelection = conversationService.getSessionRuntimeSelection(sessionId)
    const effectiveOverride: RuntimeOverride = {
      ...nextOverride,
      providerId: ANTIGRAVITY_PROVIDER_ID,
      modelId: afterLiveSelection?.modelId ?? nextOverride.modelId,
      ...(afterLiveSelection?.effortLevel ? { effort: afterLiveSelection.effortLevel } : { effort: undefined }),
    }
    if (!effectiveOverride.effort) delete effectiveOverride.effort
    runtimeOverrides.set(sessionId, effectiveOverride)
    await persistSessionRuntimeConfig(sessionId, effectiveOverride)
    broadcastAppliedRuntimeConfig(sessionId)
    return true
  } catch (err) {
    const afterLiveSelection = conversationService.getSessionRuntimeSelection(sessionId)
    const modelPartiallyApplied =
      afterLiveSelection?.providerId === ANTIGRAVITY_PROVIDER_ID &&
      afterLiveSelection.modelId !== beforeLiveSelection?.modelId
    if (modelPartiallyApplied) {
      const partialOverride: RuntimeOverride = {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId: afterLiveSelection.modelId ?? ANTIGRAVITY_DEFAULT_MODEL,
        ...(afterLiveSelection.effortLevel ? { effort: afterLiveSelection.effortLevel } : {}),
      }
      runtimeOverrides.set(sessionId, partialOverride)
      await persistSessionRuntimeConfig(sessionId, partialOverride).catch(() => undefined)
      broadcastAppliedRuntimeConfig(sessionId)
    } else if (rollback) {
      if (rollback.prevOverride) {
        runtimeOverrides.set(sessionId, rollback.prevOverride)
      } else {
        runtimeOverrides.delete(sessionId)
      }
      if (!rollback.persistAndBroadcastOnRollback) {
        if (rollback.prevOverrideVersion === undefined) {
          runtimeOverrideVersions.delete(sessionId)
        } else {
          runtimeOverrideVersions.set(sessionId, rollback.prevOverrideVersion)
        }
      } else if (rollback.prevOverride) {
        await persistSessionRuntimeConfig(sessionId, rollback.prevOverride).catch(() => undefined)
        broadcastAppliedRuntimeConfig(sessionId)
      }
    }
    const errMsg = err instanceof Error ? err.message : String(err)
    const code = err instanceof AntigravityError ? err.code : 'RUNTIME_CONFIG_INVALID'
    if (rollback?.broadcastErrorToSession) {
      sendToSession(sessionId, { type: 'error', message: errMsg, code })
    } else {
      sendMessage(ws, { type: 'error', message: errMsg, code })
    }
    return true
  }
}

async function handleDesktopClearCommand(
  ws: SessionConnection,
) {
  const { sessionId } = ws.data
  const side = getSideChat(sessionId)
  if (isSideChatId(sessionId) && !isThemeDiySideChat(side)) {
    sendToSession(sessionId, {
      type: 'error',
      message: 'Open a new side chat to clear temporary history',
      code: 'SESSION_CLEAR_FAILED',
    })
    return
  }
  cancelQueuedUserAdmissions(sessionId)
  const turnToCancel = activeUserTurns.get(sessionId)
  if (turnToCancel) turnToCancel.cancelled = true
  await enqueueRuntimeTransition(sessionId, () =>
    performDesktopClearCommand(ws, turnToCancel),
  )
}

async function performDesktopClearCommand(
  ws: SessionConnection,
  turnToCancel: ActiveUserTurnState | undefined,
) {
  const { sessionId } = ws.data

  const workDir = conversationService.getSessionWorkDir(sessionId)
  const permissionMode = conversationService.hasSession(sessionId)
    ? conversationService.getSessionPermissionMode(sessionId)
    : undefined
  const agentTasks = [...(activeAgentTasks.get(sessionId)?.values() ?? [])]
  markActiveAgentsStopping(sessionId)
  sessionClearInProgress.add(sessionId)
  if (turnToCancel) clearActiveUserTurn(sessionId, turnToCancel)
  const activeTitleState = sessionTitleState.get(sessionId)
  if (activeTitleState) activeTitleState.activeTurn = undefined
  const pendingStartup = sessionStartupPromises.get(sessionId)
  if (conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID) {
    await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
  } else {
    conversationService.stopSession(sessionId)
  }
  // Clearing the lead's context ends its reviewed team for good.
  void endTeamsForParent(sessionId).catch(error => console.error(`[WS] Failed to end the cleared session's team: ${error}`))
  pendingInterruptedTurnResults.delete(sessionId)
  // Clearing replaces the transcript, so do not enqueue terminal bookends that
  // could finish after the replacement write and repopulate the cleared file.
  // Detach callbacks before clearing, then archive the captured remote handles
  // on an independent bounded retry path after the transcript replacement.
  conversationService.clearOutputCallbacks(sessionId)
  clearPrewarmState(sessionId)

  if (pendingStartup) {
    await pendingStartup.catch(() => undefined)
    // The startup may have created a runtime after the first stopSession call.
    // Keep the clear transition locked until that stale admission is drained.
    conversationService.stopSession(sessionId)
    conversationService.clearOutputCallbacks(sessionId)
    clearPrewarmState(sessionId)
  }

  const side = getSideChat(sessionId)
  try {
    if (isThemeDiySideChat(side)) {
      side.started = false
      side.cliSessionId = crypto.randomUUID()
    } else {
      await sessionService.clearSessionTranscript(sessionId, workDir || undefined, permissionMode)
    }
    clearAuthorizedSessionReferences(sessionId)
    forgetAntigravitySwarmSessionMappingsForSession(sessionId)
  } catch (err) {
    sessionClearInProgress.delete(sessionId)
    resumeAgentFinalizationAfterFailedClear(sessionId, agentTasks)
    runtimeExitStoppedSessions.add(sessionId)
    await emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)
    const errMsg = err instanceof Error ? err.message : String(err)
    sendToSession(sessionId, {
      type: 'error',
      message: errMsg,
      code: 'SESSION_CLEAR_FAILED',
    })
    sendToSession(sessionId, { type: 'status', state: 'idle' })
    return
  }

  sessionTranscriptEpochs.set(
    sessionId,
    (sessionTranscriptEpochs.get(sessionId) ?? 0) + 1,
  )

  clearAgentRuntimeState(sessionId)
  deferredPermissionModes.delete(sessionId)
  permissionModeRequestSeq.delete(sessionId)
  taskNotificationPersistence.delete(sessionId)
  sessionSlashCommands.delete(sessionId)
  sessionTitleState.delete(sessionId)
  antigravityTitleSyncSeq.delete(sessionId)
  cleanupStreamState(sessionId)
  sessionClearInProgress.delete(sessionId)

  sendToSession(sessionId, {
    type: 'system_notification',
    subtype: 'session_cleared',
    message: 'Conversation cleared',
  })
  sendToSession(sessionId, {
    type: 'message_complete',
    usage: { input_tokens: 0, output_tokens: 0 },
  })
  void stopAgentsForSessionClear(sessionId, agentTasks).then((agentStopResults) => {
    agentStopResults.forEach((stopped, index) => {
      if (stopped) return
      const task = agentTasks[index]
      if (!task) return
      sendToSession(sessionId, {
        type: 'background_task_stop_failed',
        taskId: task.taskId,
        message: 'Conversation cleared, but one or more background Agents could not be fully stopped.',
      })
    })
  })
}

async function handlePrewarmSession(ws: SessionConnection) {
  const { sessionId } = ws.data
  if (isSideChatId(sessionId)) {
    return
  }
  if (conversationService.hasSession(sessionId) || sessionStartupPromises.has(sessionId)) {
    return
  }

  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)

  // Re-check after async gap: a user_message may have arrived during the await
  // and already started (or is starting) the CLI session. If so, skip prewarm
  // entirely — the user turn owns this session now, and calling markPrewarmed()
  // would arm an idle timer that later kills the active conversation.
  if (conversationService.hasSession(sessionId) || sessionStartupPromises.has(sessionId)) {
    return
  }

  if (launchInfo?.repository) {
    console.log(`[WS] Skipping prewarm for pending repository launch session ${sessionId}`)
    return
  }

  if (launchInfo?.antigravityForkSeedPending) {
    console.log(`[WS] Skipping prewarm for pending Antigravity fork session ${sessionId}`)
    return
  }

  prewarmPendingSessions.add(sessionId)
  void ensureCliSessionStarted(ws, sessionId, 'prewarm_session')
    .then(() => {
      const stillPending = prewarmPendingSessions.delete(sessionId)
      if (!stillPending) return
      // Safety: if a user message arrived and claimed this session while we
      // were waiting for startup, do NOT arm the prewarm idle timer — the
      // session is now owned by the user conversation, not prewarm. Use the
      // turn-registered check (not messageSent) so the CLI-startup window is
      // covered: in the concurrent race the turn is registered but messageSent
      // is still false when this .then runs, which made the old guard dead code.
      if (hasPendingOrActiveUserTurn(sessionId)) {
        return
      }
      bindPrewarmMetadataCapture(sessionId)
      markPrewarmed(sessionId)
    })
    .catch((err) => {
      prewarmPendingSessions.delete(sessionId)
      console.warn(
        `[WS] Prewarm failed for ${sessionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      )
    })
}

const EXIT_PLAN_MODE_TOOL_NAME = 'ExitPlanMode'

function finalizePermissionResponse(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'permission_response' }>,
  contentBlocks?: Record<string, unknown>[],
): void {
  const { sessionId } = ws.data
  const resolved = contentBlocks && contentBlocks.length > 0
    ? conversationService.respondToPermission(
        sessionId,
        message.requestId,
        message.allowed,
        message.rule,
        message.updatedInput,
        message.denyMessage,
        message.permissionUpdates,
        false,
        contentBlocks,
      )
    : conversationService.respondToPermission(
        sessionId,
        message.requestId,
        message.allowed,
        message.rule,
        message.updatedInput,
        message.denyMessage,
        message.permissionUpdates,
      )
  if (resolved) {
    emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'control_response', request_id: message.requestId } })
    sendToSession(sessionId, {
      type: 'permission_resolved',
      requestId: message.requestId,
      permissionType: 'tool',
      allowed: message.allowed,
    })
  } else if (message.allowed && conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID &&
    conversationService.getPendingPermissionToolName(sessionId, message.requestId) === 'AskUserQuestion') {
    sendMessage(ws, {
      type: 'error', code: 'PERMISSION_RESPONSE_INVALID', permissionRequestId: message.requestId,
      message: 'Choose one of the options provided by Antigravity.',
    })
  }
  console.log(`[WS] Permission response for ${message.requestId}: ${message.allowed}`)
}

async function handlePermissionResponseWithAttachments(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'permission_response' }>,
): Promise<void> {
  const { sessionId } = ws.data
  // Cancel any pending auto-answer timer before async image resizing/staging so
  // the server cannot race ahead and auto-resolve the question while images load.
  conversationService.cancelAutoQuestionAnswer(sessionId, message.requestId)
  const contentBlocks = await conversationService.materializePermissionAttachments(
    sessionId,
    message.attachments,
  )
  finalizePermissionResponse(ws, message, contentBlocks)
}

function handlePermissionResponse(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'permission_response' }>
) {
  const { sessionId } = ws.data
  if (typeof message.allowed !== 'boolean') {
    sendError(ws, 'Permission decision must be a boolean.', 'PERMISSION_RESPONSE_INVALID')
    return
  }
  if (
    message.runtimeOverride &&
    conversationService.getPendingPermissionToolName(sessionId, message.requestId) ===
      EXIT_PLAN_MODE_TOOL_NAME
  ) {
    void handlePlanApprovalWithRuntimeOverride(ws, message).catch((err) => {
      // The CLI still owns the pending review. Correlate its rejection so
      // the desktop can keep that review open for another decision.
      console.error(`[WS] Plan permission response with runtime override failed for ${sessionId}:`, err)
      sendMessage(ws, {
        type: 'error',
        message: 'Failed to apply the execution model. The plan is still waiting for approval.',
        code: 'RUNTIME_CONFIG_INVALID',
        permissionRequestId: message.requestId,
      })
    })
    return
  }
  if (Array.isArray(message.attachments) && message.attachments.length > 0) {
    void handlePermissionResponseWithAttachments(ws, message).catch((err) => {
      console.error(`[WS] Failed to process permission response attachments for ${sessionId}:`, err)
      sendMessage(ws, {
        type: 'error',
        message: 'Failed to process attached images. The question is still waiting for your answer.',
        code: 'ATTACHMENT_PROCESSING_FAILED',
        permissionRequestId: message.requestId,
      })
    })
    return
  }
  finalizePermissionResponse(ws, message)
}

/**
 * Extract the session-scoped setMode entry a plan approval may carry, so the
 * approved mode is persisted before the runtime restart reads it back via
 * getRuntimeSettings — the CLI's own status broadcast → persist round-trip can
 * lose the race against our interrupt → restart sequence.
 */
function extractSessionModeUpdate(
  permissionUpdates: unknown[] | undefined,
): PermissionMode | undefined {
  if (!Array.isArray(permissionUpdates)) return undefined
  for (const update of permissionUpdates) {
    if (!update || typeof update !== 'object') continue
    const candidate = update as { type?: unknown; destination?: unknown; mode?: unknown }
    if (
      candidate.type === 'setMode' &&
      candidate.destination === 'session' &&
      isPermissionMode(candidate.mode)
    ) {
      return candidate.mode
    }
  }
  return undefined
}

function waitForTurnResultOrTimeout(
  sessionId: string,
  timeoutMs: number,
): Promise<{ observedPermissionMode?: PermissionMode }> {
  return new Promise((resolve) => {
    let observedPermissionMode: PermissionMode | undefined
    const timeout = setTimeout(() => {
      conversationService.removeOutputCallback(sessionId, callback)
      resolve({ observedPermissionMode })
    }, timeoutMs)
    const callback = (msg: any) => {
      const mode = getCliPermissionModeBroadcast(msg)
      if (mode) {
        observedPermissionMode = mode
      }
      if (msg?.type !== 'result') return
      clearTimeout(timeout)
      conversationService.removeOutputCallback(sessionId, callback)
      resolve({ observedPermissionMode })
    }
    conversationService.onOutput(sessionId, callback)
  })
}

function rejectStartedSideChatProviderChange(
  ws: SessionConnection,
  requestedProviderId: string | null,
  permissionRequestId?: string,
): boolean {
  const { sessionId } = ws.data
  const side = getSideChat(sessionId)
  if (!side?.started || isThemeDiySideChat(side)) return false
  const providerId = runtimeOverrides.get(sessionId)?.providerId ?? side.launchInfo.runtimeProviderId ?? null
  if (providerId === requestedProviderId) return false
  sendMessage(ws, {
    type: 'error',
    code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE',
    message: 'Open a new side chat to change provider or reasoning effort.',
    ...(permissionRequestId ? { permissionRequestId } : {}),
  })
  return true
}

async function handlePlanApprovalWithRuntimeOverride(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'permission_response' }>,
): Promise<void> {
  const { sessionId } = ws.data
  if (rejectStartedSideChatProviderChange(ws, message.runtimeOverride!.providerId, message.requestId)) return
  const normalized = await normalizeRuntimeOverrideInput(message.runtimeOverride!)
  if (!normalized.ok) {
    sendMessage(ws, {
      type: 'error',
      message:
        normalized.reason === 'model'
          ? 'Runtime model selection is invalid.'
          : 'Runtime effort selection is invalid.',
      code: 'RUNTIME_CONFIG_INVALID',
      permissionRequestId: message.requestId,
    })
    return
  }
  let nextOverride = normalized.override

  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
  const prevOverride = runtimeOverrides.get(sessionId)
  // Older ExitPlanMode clients only supply a model. Preserve the existing
  // process-scoped OAuth tier when the approval does not explicitly change it.
  if (isOpenAIOfficialProviderId(nextOverride.providerId) && message.runtimeOverride!.openAIFastMode === undefined) {
    nextOverride = { ...nextOverride, openAIFastMode: prevOverride?.openAIFastMode ?? launchInfo?.openAIFastMode ?? false }
  }
  const currentProviderId = prevOverride?.providerId ?? launchInfo?.runtimeProviderId ?? null
  const currentModelId = prevOverride?.modelId ?? launchInfo?.runtimeModelId ?? undefined
  const currentEffort = prevOverride?.effort ?? launchInfo?.effortLevel ?? undefined

  if ((nextOverride.providerId === ANTIGRAVITY_PROVIDER_ID || currentProviderId === ANTIGRAVITY_PROVIDER_ID) &&
    currentProviderId !== nextOverride.providerId) {
    sendMessage(ws, {
      type: 'error',
      code: 'ANTIGRAVITY_UNSUPPORTED',
      message: 'Start a new chat to switch between Antigravity and Claude Code.',
      permissionRequestId: message.requestId,
    })
    return
  }

  if (
    currentProviderId === nextOverride.providerId &&
    currentModelId === nextOverride.modelId &&
    currentEffort === nextOverride.effort &&
    (prevOverride?.openAIFastMode ?? launchInfo?.openAIFastMode ?? false) === (nextOverride.openAIFastMode ?? false)
  ) {
    rejectedRuntimeConfigs.delete(sessionId)
    finalizePermissionResponse(ws, message)
    return
  }

  const canSwitchAntigravityInProcess =
    conversationService.hasSession(sessionId) &&
    currentProviderId === ANTIGRAVITY_PROVIDER_ID &&
    nextOverride.providerId === ANTIGRAVITY_PROVIDER_ID

  if (isSideChatId(sessionId) && !canSwitchAntigravityInProcess && (currentProviderId !== nextOverride.providerId || (nextOverride.effort !== undefined && nextOverride.effort !== currentEffort) || (prevOverride?.openAIFastMode ?? launchInfo?.openAIFastMode ?? false) !== (nextOverride.openAIFastMode ?? false))) {
    sendMessage(ws, { type: 'error', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE', message: 'Open a new side chat to change provider or reasoning effort.', permissionRequestId: message.requestId })
    return
  }

  const canSwitchInProcess =
    canSwitchAntigravityInProcess || (
      conversationService.hasSession(sessionId) &&
      currentProviderId === nextOverride.providerId &&
      (nextOverride.effort === undefined || nextOverride.effort === currentEffort) &&
      (prevOverride?.openAIFastMode ?? launchInfo?.openAIFastMode ?? false) === (nextOverride.openAIFastMode ?? false)
    )

  if (canSwitchInProcess) {
    // Same provider: the CLI is blocked on this very permission request, so a
    // set_model control request is acked before the allow response frees the
    // turn — the first execution request is guaranteed to read the new model.
    // On failure the transition rejects, the catch in handlePermissionResponse
    // reports it, and the permission stays pending (override untouched).
    await enqueueRuntimeTransition(sessionId, async () => {
      let appliedOverride: RuntimeOverride
      if (canSwitchAntigravityInProcess) {
        if (!await conversationService.setAntigravityConfig(sessionId, {
          modelId: nextOverride.modelId,
          effortLevel: nextOverride.effort,
        })) throw new Error('The planning runtime is no longer available.')
        const afterLive = conversationService.getSessionRuntimeSelection(sessionId)
        appliedOverride = {
          ...nextOverride,
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: afterLive?.modelId ?? nextOverride.modelId,
          ...(afterLive?.effortLevel ? { effort: afterLive.effortLevel } : { effort: undefined }),
        }
        if (!appliedOverride.effort) delete appliedOverride.effort
      } else {
        if (!await conversationService.setModel(sessionId, nextOverride.modelId)) {
          throw new Error('The planning runtime is no longer available.')
        }
        appliedOverride = nextOverride.effort === undefined && currentEffort
          ? { ...nextOverride, effort: currentEffort, requestedConfig: nextOverride.requestedConfig ?? message.runtimeOverride }
          : nextOverride
      }
      rejectedRuntimeConfigs.delete(sessionId)
      runtimeOverrides.set(sessionId, appliedOverride)
      runtimeOverrideVersions.set(
        sessionId,
        (runtimeOverrideVersions.get(sessionId) ?? 0) + 1,
      )
      await persistSessionRuntimeConfig(sessionId, appliedOverride)
      broadcastAppliedRuntimeConfig(sessionId)
    })
    finalizePermissionResponse(ws, message)
    return
  }

  // Cross-provider (or effort change): provider env is fixed at process spawn,
  // so this automates the manual "respond → stop → switch model → continue"
  // flow. The interrupted turn may bill one partial request to the planning
  // model — same as the manual flow.
  const explicitTargetMode = message.allowed
    ? extractSessionModeUpdate(message.permissionUpdates)
    : 'plan'
  await enqueueRuntimeTransition(sessionId, async () => {
    rejectedRuntimeConfigs.delete(sessionId)
    runtimeOverrides.set(sessionId, nextOverride)
    runtimeOverrideVersions.set(
      sessionId,
      (runtimeOverrideVersions.get(sessionId) ?? 0) + 1,
    )
    await persistSessionRuntimeConfig(sessionId, nextOverride)
    if (explicitTargetMode) {
      await persistSessionPermissionMode(sessionId, explicitTargetMode)
    }
  })

  // Register before sending the permission response and interrupt so any
  // permission-mode status broadcast emitted by ExitPlanMode before the
  // interrupted result is captured deterministically.
  const turnSettled = waitForTurnResultOrTimeout(sessionId, 10_000)
  finalizePermissionResponse(ws, message)
  handleStopGeneration(ws, { teamPauseCause: 'system' })
  // Let the CLI write the interrupted result before the restart kills the
  // process. The timeout only bounds a wedged interrupt — the restart's own
  // stopSession is the hard guarantee.
  const { observedPermissionMode } = await turnSettled

  let restarted = false
  await enqueueRuntimeTransition(sessionId, async () => {
    if (message.allowed && !explicitTargetMode) {
      // Plain "Approve plan" carries no explicit setMode update; ExitPlanMode
      // restores prePlanMode ?? 'default'. Persist the mode observed from the
      // old CLI (or fall back to 'default' if interrupted before broadcast while
      // metadata is still 'plan') so restart never relaunches in plan mode.
      let postApprovalMode: PermissionMode | undefined =
        observedPermissionMode && observedPermissionMode !== 'plan'
          ? observedPermissionMode
          : undefined
      if (!postApprovalMode) {
        const persistedMode = await getSessionPermissionMode(sessionId)
        const liveMode = conversationService.getSessionPermissionMode(sessionId)
        if (persistedMode === 'plan' || liveMode === 'plan') {
          postApprovalMode = 'default'
        }
      }
      if (postApprovalMode) {
        await persistSessionPermissionMode(sessionId, postApprovalMode)
      }
    }
    restarted = await restartSessionWithRuntimeConfig(ws, sessionId)
  })
  if (!restarted) return

  const clients = activeSessions.get(sessionId)
  const resumeWs = clients && clients.has(ws) ? ws : clients?.values().next().value
  if (!resumeWs) return
  const resumeTurn: ActiveUserTurnState = { messageSent: false }
  void handleUserMessage(
    resumeWs,
    {
      type: 'user_message',
      content: buildPlanContinueMessage(message.allowed, message.denyMessage),
    },
    resumeTurn,
  ).catch((err) => {
    console.error(`[WS] Failed to auto-continue plan turn for ${sessionId}:`, err)
  })
}

function handleComputerUsePermissionResponse(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'computer_use_permission_response' }>
) {
  const { sessionId } = ws.data
  const ok = computerUseApprovalService.resolveApproval(
    message.requestId,
    message.response,
  )
  if (!ok) {
    console.warn(
      `[WS] Ignored Computer Use permission response for unknown request ${message.requestId} from ${sessionId}`
    )
    return
  }
  sendToSession(sessionId, {
    type: 'permission_resolved',
    requestId: message.requestId,
    permissionType: 'computer_use',
    allowed: message.response.userConsented !== false,
  })
  emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'control_response', request_id: message.requestId } })
}

function reemitDeferredPermissionModeIfPresent(ws: SessionConnection, sessionId: string): void {
  const deferred = deferredPermissionModes.get(sessionId)
  if (deferred) {
    sendMessage(ws, { type: 'permission_mode_pending', mode: deferred, reason: 'after_turn' })
  }
}

async function handleSetPermissionMode(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'set_permission_mode' }>
): Promise<void> {
  const { sessionId } = ws.data
  if (!isPermissionMode(message.mode)) {
    sendMessage(ws, {
      type: 'error',
      message: 'Permission mode is invalid.',
      code: 'PERMISSION_MODE_INVALID',
      scope: 'permission_mode',
    })
    reemitDeferredPermissionModeIfPresent(ws, sessionId)
    return
  }
  // Assign latest-wins sequence synchronously before any `await` so an earlier
  // `plan` request awaiting session metadata can never overtake a newer mode.
  const requestSeq = ++nextPermissionModeRequestSeq
  permissionModeRequestSeq.set(sessionId, requestSeq)
  // Cold sessions must participate in the same transition queue: a following
  // turn or prewarm must not start with stale metadata while this write waits.
  await enqueueRuntimeTransition(sessionId, async () => {
    if (permissionModeRequestSeq.get(sessionId) !== requestSeq) {
      return
    }
    if (message.mode === 'plan' && (await sessionService.getSessionLaunchInfo(sessionId))?.agentProfile === 'lean') {
      if (permissionModeRequestSeq.get(sessionId) !== requestSeq) return
      sendMessage(ws, {
        type: 'error',
        message: 'Plan mode is unavailable in lean sessions. Choose another permission mode.',
        code: 'LEAN_CAPABILITY_UNAVAILABLE',
        scope: 'permission_mode',
      })
      reemitDeferredPermissionModeIfPresent(ws, sessionId)
      return
    }
    if (!isAntigravitySupportedPermissionMode(message.mode)) {
      const runtime = runtimeOverrides.get(sessionId) ?? await sessionService.getSessionLaunchInfo(sessionId)
      if (permissionModeRequestSeq.get(sessionId) !== requestSeq) return
      const providerId = runtime && 'providerId' in runtime ? runtime.providerId : runtime?.runtimeProviderId
      if (providerId === ANTIGRAVITY_PROVIDER_ID) {
        sendMessage(ws, {
          type: 'error',
          code: 'ANTIGRAVITY_UNSUPPORTED',
          scope: 'permission_mode',
          message: `Permission mode "${message.mode}" is not supported by Antigravity.`,
        })
        reemitDeferredPermissionModeIfPresent(ws, sessionId)
        return
      }
    }
    const pendingStartup = sessionStartupPromises.get(sessionId)
    if (pendingStartup) {
      await pendingStartup.catch(() => undefined)
      if (permissionModeRequestSeq.get(sessionId) !== requestSeq) return
      // If startup failed (e.g. background prewarm failure), fall through to
      // cold-session persistence below rather than dropping the mode silently.
    }

    if (permissionModeRequestSeq.get(sessionId) !== requestSeq) {
      return
    }

    if (!conversationService.hasSession(sessionId)) {
      deferredPermissionModes.delete(sessionId)
      if (await persistSessionPermissionMode(sessionId, message.mode)) {
        sendToSession(sessionId, { type: 'permission_mode_changed', mode: message.mode })
      } else {
        sendToSession(sessionId, {
          type: 'error',
          message: `Failed to set permission mode: unable to persist mode "${message.mode}".`,
          code: 'PERMISSION_MODE_CHANGE_FAILED',
          scope: 'permission_mode',
        })
      }
      return
    }

    await applyPermissionModeToActiveSession(ws, sessionId, message.mode)
  })
}

const BYPASS_CAPABILITY_UNAVAILABLE =
  'Cannot set permission mode to bypassPermissions because the session was not launched with --dangerously-skip-permissions'

/**
 * Sessions launched by this desktop build can switch into bypass in-process.
 * A session that was already running before an app update may lack that launch
 * capability, so retain the old restart path only for that exact CLI error.
 */
export function shouldFallbackToPermissionRestart(
  mode: PermissionMode,
  error: unknown,
): boolean {
  const message = error instanceof Error ? error.message : String(error)
  if (mode === 'bypassPermissions') {
    return message.includes(BYPASS_CAPABILITY_UNAVAILABLE)
  }
  return message.includes(ANTIGRAVITY_BYPASS_EXIT_REQUIRES_RESTART)
}

async function applyPermissionModeToActiveSession(
  ws: SessionConnection,
  sessionId: string,
  mode: PermissionMode,
): Promise<void> {
  // The latest choice wins over a restart still waiting for the turn to end.
  deferredPermissionModes.delete(sessionId)
  const currentMode = conversationService.getSessionPermissionMode(sessionId)
  if (currentMode === mode) {
    sendToSession(sessionId, { type: 'permission_mode_changed', mode })
    return
  }
  // The CLI applies set_permission_mode in-process, mid-turn included: tool
  // calls after the switch are checked under the new mode, while a request the
  // user is already looking at stays pending until they answer it.
  try {
    const ok = await conversationService.setPermissionMode(sessionId, mode)
    if (!ok) {
      console.warn(`[WS] Permission mode update fell back after session exit for ${sessionId}`)
      if (!conversationService.hasSession(sessionId) && await persistSessionPermissionMode(sessionId, mode)) {
        sendToSession(sessionId, { type: 'permission_mode_changed', mode })
        return
      }
      sendToSession(sessionId, {
        type: 'error',
        message: 'Failed to set permission mode: session is no longer active.',
        code: 'PERMISSION_MODE_CHANGE_FAILED',
        scope: 'permission_mode',
      })
      return
    }
    await commitConfirmedPermissionMode(sessionId, mode)
  } catch (err) {
    if (!isSideChatId(sessionId) && shouldFallbackToPermissionRestart(mode, err)) {
      // Only the legacy/bypass restart would end the running turn; let it finish first.
      if (deferAntigravityPermissionModeRestart(ws, mode)) {
        return
      }
      if (shouldDeferRuntimeRestartForActiveTurn(sessionId)) {
        deferredPermissionModes.set(sessionId, mode)
        sendToSession(sessionId, { type: 'permission_mode_pending', mode, reason: 'after_turn' })
        return
      }
      await restartSessionWithPermissionMode(ws, sessionId, mode)
      return
    }
    const errMsg = err instanceof Error ? err.message : String(err)
    console.warn(`[WS] Failed to set permission mode for ${sessionId}: ${errMsg}`)
    sendToSession(sessionId, {
      type: 'error',
      message: `Failed to set permission mode: ${errMsg}`,
      code: 'PERMISSION_MODE_CHANGE_FAILED',
      scope: 'permission_mode',
    })
  }
}

/**
 * Shared normalization for runtime overrides arriving over WS
 * (set_runtime_config and the plan-approval runtimeOverride): trims and
 * validates the model id, applies the Grok catalog model fixup, and validates
 * the requested effort against the provider's reasoning profile.
 */
async function normalizeRuntimeOverrideInput(
  input: { providerId: string | null; modelId: string; effortLevel?: string; openAIFastMode?: boolean },
): Promise<
  | { ok: true; override: RuntimeOverride }
  | { ok: false; reason: 'model' | 'effort' }
> {
  let modelId = typeof input.modelId === 'string' ? input.modelId.trim() : ''
  if (!modelId) return { ok: false, reason: 'model' }
  const requestedEffort =
    typeof input.effortLevel === 'string' ? input.effortLevel.trim() : undefined
  if (input.providerId === ANTIGRAVITY_PROVIDER_ID) {
    if (modelId.length > 512) return { ok: false, reason: 'model' }
    if (requestedEffort !== undefined && requestedEffort.length > 0 && !['low', 'medium', 'high', 'xhigh'].includes(requestedEffort)) {
      return { ok: false, reason: 'effort' }
    }
    return {
      ok: true,
      override: {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId,
        ...(requestedEffort ? { effort: requestedEffort } : {}),
      },
    }
  }
  if (typeof input.providerId === 'string') {
    const { providers } = await providerService.listProviders()
    if (!isKnownRuntimeProviderId(input.providerId, providers)) {
      // Reopened tabs can still hold a provider deleted in Settings. Resolve
      // the complete replacement before validating effort or acknowledging it:
      // an effort attached to the deleted provider cannot apply to the new one.
      if (requestedEffort !== undefined && !isModelReasoningEffort(requestedEffort)) {
        return { ok: false, reason: 'effort' }
      }
      const defaults = await getDefaultRuntimeSettings()
      const defaultModel = await resolveDefaultRuntimeModel(defaults)
      return {
        ok: true,
        override: {
          providerId: defaults.providerId ?? null,
          modelId: defaultModel,
          ...(defaults.effort ? { effort: defaults.effort } : {}),
          requestedConfig: {
            providerId: input.providerId,
            modelId,
            ...(requestedEffort !== undefined ? { effortLevel: requestedEffort } : {}),
            ...(typeof input.openAIFastMode === 'boolean' ? { openAIFastMode: input.openAIFastMode } : {}),
          },
        },
      }
    }
  }
  if (isGrokOfficialProviderId(input.providerId)) {
    modelId = (await getGrokReasoningEfforts(modelId)).modelId
  }
  const effortResolution = requestedEffort === undefined
    ? { valid: true, effort: undefined }
    : await resolveRuntimeEffort(input.providerId, modelId, requestedEffort)
  if (!effortResolution.valid) return { ok: false, reason: 'effort' }
  return {
    ok: true,
    override: {
      providerId: input.providerId ?? null,
      modelId,
      ...(effortResolution.effort ? { effort: effortResolution.effort } : {}),
      ...(isOpenAIOfficialProviderId(input.providerId) && typeof input.openAIFastMode === 'boolean'
        ? { openAIFastMode: input.openAIFastMode } : {}),
    },
  }
}

async function handleSetRuntimeConfig(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'set_runtime_config' }>
) {
  const { sessionId } = ws.data
  // Register the transition before remote model-catalog or provider validation.
  // A user message arriving in that async admission window must wait for the
  // selected runtime instead of entering the previous provider's CLI process.
  await enqueueRuntimeTransition(sessionId, async () => {
    // A missing provider may fall back to the active default for durable chats,
    // but that must not disguise a forbidden provider change on a live side chat.
    if (rejectStartedSideChatProviderChange(ws, message.providerId)) return
    if (strictCollaborationRuntimeSessions.has(sessionId)) {
      try { await validateSessionRuntime(message) }
      catch (error) {
        const detail = error instanceof Error ? error.message : 'Runtime selection is unavailable'
        rejectedRuntimeConfigs.set(sessionId, detail)
        sendMessage(ws, { type: 'error', message: detail, code: 'RUNTIME_CONFIG_INVALID' })
        return
      }
    }
    const normalized = await normalizeRuntimeOverrideInput(message)
    if (!normalized.ok) {
      const message = normalized.reason === 'model'
        ? 'Runtime model selection is invalid.'
        : 'Runtime effort selection is invalid.'
      rejectedRuntimeConfigs.set(sessionId, message)
      sendMessage(ws, { type: 'error', message, code: 'RUNTIME_CONFIG_INVALID' })
      return
    }

    const nextOverride = normalized.override
    const launch = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
    const currentSelection = runtimeOverrides.get(sessionId)
    const previous = currentSelection ? currentSelection.providerId : launch?.runtimeProviderId
    const selectingAntigravity = nextOverride.providerId === ANTIGRAVITY_PROVIDER_ID
    const changingAgent = selectingAntigravity !== (previous === ANTIGRAVITY_PROVIDER_ID)
    const side = getSideChat(sessionId)
    const isThemeDiy = isThemeDiySideChat(side)
    const workspaceUnsupported = selectingAntigravity && (
      !launch ||
      launch.agentProfile === 'lean' ||
      (!isThemeDiy && !sessionService.shouldPersistSession())
    )
    const isUnstartedStandaloneSideChat = Boolean(side && !side.started && !side.resumePath)
    const lockedToAnotherAgent = !isThemeDiy && changingAgent && (
      conversationService.hasSession(sessionId) ||
      Boolean(launch?.nativeSessionId) ||
      (launch?.transcriptMessageCount ?? 0) > 0 ||
      (isSideChatId(sessionId) && !isUnstartedStandaloneSideChat)
    )
    if (workspaceUnsupported || lockedToAnotherAgent) {
      const detail = workspaceUnsupported
        ? 'Antigravity requires a standard chat with history enabled.'
        : 'Start a new chat to switch between Antigravity and Claude Code.'
      rejectedRuntimeConfigs.set(sessionId, detail)
      sendMessage(ws, { type: 'error', message: detail, code: 'ANTIGRAVITY_UNSUPPORTED' })
      return
    }
    if (side?.started) {
      const current = runtimeOverrides.get(sessionId)
      const provider = current?.providerId ?? side.launchInfo.runtimeProviderId ?? null
      if (provider === ANTIGRAVITY_PROVIDER_ID && nextOverride.providerId === ANTIGRAVITY_PROVIDER_ID) {
        if (!conversationService.hasSession(sessionId)) {
          if (isThemeDiy) {
            side.started = false
            side.cliSessionId = crypto.randomUUID()
            rejectedRuntimeConfigs.delete(sessionId)
            runtimeOverrides.set(sessionId, nextOverride)
            runtimeOverrideVersions.set(sessionId, (runtimeOverrideVersions.get(sessionId) ?? 0) + 1)
            await persistSessionRuntimeConfig(sessionId, nextOverride)
            broadcastAppliedRuntimeConfig(sessionId)
            return
          }
          sendMessage(ws, { type: 'error', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE', message: 'A temporary side chat cannot restart without losing its history. Open a new side chat to change model or reasoning effort.' })
          return
        }
        rejectedRuntimeConfigs.delete(sessionId)
        const prevOverrideVersion = runtimeOverrideVersions.get(sessionId)
        runtimeOverrides.set(sessionId, nextOverride)
        runtimeOverrideVersions.set(sessionId, (prevOverrideVersion ?? 0) + 1)
        if (deferAntigravityRuntimeRestart(ws, nextOverride)) {
          await persistSessionRuntimeConfig(sessionId, nextOverride)
          return
        }
        const handled = await applyInProcessAntigravityConfig(ws, sessionId, nextOverride, {
          prevOverride: current,
          prevOverrideVersion,
          persistAndBroadcastOnRollback: true,
        })
        if (!handled) {
          if (current) runtimeOverrides.set(sessionId, current)
          else runtimeOverrides.delete(sessionId)
          if (prevOverrideVersion === undefined) runtimeOverrideVersions.delete(sessionId)
          else runtimeOverrideVersions.set(sessionId, prevOverrideVersion)
          sendMessage(ws, { type: 'error', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE', message: 'A temporary side chat cannot restart without losing its history. Open a new side chat to change model or reasoning effort.' })
        }
        return
      }
      const effort = current?.effort ?? side.launchInfo.effortLevel
      const needsRestart = !conversationService.hasSession(sessionId) ||
        provider !== nextOverride.providerId ||
        (nextOverride.effort !== undefined && nextOverride.effort !== effort) ||
        (current?.openAIFastMode ?? side.launchInfo.openAIFastMode ?? false) !== (nextOverride.openAIFastMode ?? false)
      if (needsRestart) {
        if (isThemeDiy) {
          // Theme DIY state lives in ThemeService on the server, so switching between
          // Antigravity and CC-Haha models (or changing provider/effort) can cleanly
          // recycle the underlying subprocess while keeping the live theme draft intact.
          await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
          conversationService.clearOutputCallbacks(sessionId)
          clearPrewarmState(sessionId)
          side.started = false
          side.cliSessionId = crypto.randomUUID()
          rejectedRuntimeConfigs.delete(sessionId)
          runtimeOverrides.set(sessionId, nextOverride)
          runtimeOverrideVersions.set(sessionId, (runtimeOverrideVersions.get(sessionId) ?? 0) + 1)
          await persistSessionRuntimeConfig(sessionId, nextOverride)
          broadcastAppliedRuntimeConfig(sessionId)
          return
        }
        sendMessage(ws, { type: 'error', code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE', message: 'A temporary side chat cannot restart without losing its history. Open a new side chat to change provider or reasoning effort.' })
        return
      }
      await conversationService.setModel(sessionId, nextOverride.modelId)
      rejectedRuntimeConfigs.delete(sessionId)
      runtimeOverrides.set(sessionId, { ...nextOverride, ...(effort ? { effort } : {}) })
      await persistSessionRuntimeConfig(sessionId, runtimeOverrides.get(sessionId)!)
      broadcastAppliedRuntimeConfig(sessionId)
      return
    }
    rejectedRuntimeConfigs.delete(sessionId)
    const prevOverride = runtimeOverrides.get(sessionId)
    if (
      prevOverride &&
      prevOverride.providerId === nextOverride.providerId &&
      prevOverride.modelId === nextOverride.modelId &&
      prevOverride.effort === nextOverride.effort &&
      (prevOverride.openAIFastMode ?? false) === (nextOverride.openAIFastMode ?? false)
    ) {
      // Replayed selections still need confirmation, including the original
      // stale provider that this request resolved to the existing runtime.
      runtimeOverrides.set(sessionId, nextOverride)
      if (!deferredRuntimeRestarts.has(sessionId)) broadcastAppliedRuntimeConfig(sessionId)
      return
    }

    const prevOverrideVersion = runtimeOverrideVersions.get(sessionId)
    runtimeOverrides.set(sessionId, nextOverride)
    runtimeOverrideVersions.set(
      sessionId,
      (prevOverrideVersion ?? 0) + 1,
    )

    if (deferAntigravityRuntimeRestart(ws, nextOverride)) {
      await persistSessionRuntimeConfig(sessionId, nextOverride)
      return
    }
    if (shouldDeferRuntimeRestartForActiveTurn(sessionId)) {
      deferredRuntimeRestarts.set(sessionId, nextOverride)
      await persistSessionRuntimeConfig(sessionId, nextOverride)
      return
    }

    // A spawned process is already registered before its SDK startup settles.
    // Wait for that startup before restarting, otherwise stopping it rejects
    // the first turn that is still awaiting the same startup promise.
    const pendingStartup = sessionStartupPromises.get(sessionId)
    if (pendingStartup) {
      const startupRuntimeVersion = sessionStartupRuntimeVersions.get(sessionId) ?? 0
      const currentRuntimeVersion = runtimeOverrideVersions.get(sessionId) ?? 0
      if (startupRuntimeVersion >= currentRuntimeVersion) {
        await persistSessionRuntimeConfig(sessionId, nextOverride)
        await pendingStartup
        broadcastAppliedRuntimeConfig(sessionId)
        return
      }

      await persistSessionRuntimeConfig(sessionId, nextOverride)
      await pendingStartup.catch(() => undefined)
      const currentOverride = runtimeOverrides.get(sessionId)
      if (
        currentOverride?.providerId !== nextOverride.providerId ||
        currentOverride.modelId !== nextOverride.modelId ||
        currentOverride.effort !== nextOverride.effort ||
        (currentOverride.openAIFastMode ?? false) !== (nextOverride.openAIFastMode ?? false) ||
        !conversationService.hasSession(sessionId)
      ) {
        return
      }
      if (
        nextOverride.providerId === ANTIGRAVITY_PROVIDER_ID &&
        conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID
      ) {
        if (deferAntigravityRuntimeRestart(ws, nextOverride)) {
          return
        }
        const handled = await applyInProcessAntigravityConfig(ws, sessionId, nextOverride, {
          prevOverride,
          prevOverrideVersion,
          persistAndBroadcastOnRollback: true,
        })
        if (handled) return
      }
      if (isSideChatId(sessionId)) {
        const liveRuntime = conversationService.getSessionRuntimeSelection(sessionId)
        const sameProvider = (liveRuntime?.providerId ?? null) === nextOverride.providerId
        const sameEffort = nextOverride.effort === undefined || nextOverride.effort === liveRuntime?.effortLevel
        const sameFast = (liveRuntime?.openAIFastMode ?? false) === (nextOverride.openAIFastMode ?? false)
        if (sameProvider && sameEffort && sameFast && nextOverride.providerId !== ANTIGRAVITY_PROVIDER_ID) {
          await conversationService.setModel(sessionId, nextOverride.modelId)
          broadcastAppliedRuntimeConfig(sessionId)
          return
        }
        if (isThemeDiy && side) {
          await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
          conversationService.clearOutputCallbacks(sessionId)
          clearPrewarmState(sessionId)
          side.started = false
          side.cliSessionId = crypto.randomUUID()
          await persistSessionRuntimeConfig(sessionId, nextOverride)
          broadcastAppliedRuntimeConfig(sessionId)
          return
        }
        if (prevOverride) runtimeOverrides.set(sessionId, prevOverride)
        else runtimeOverrides.delete(sessionId)
        if (prevOverrideVersion === undefined) runtimeOverrideVersions.delete(sessionId)
        else runtimeOverrideVersions.set(sessionId, prevOverrideVersion)
        sendMessage(ws, {
          type: 'error',
          code: 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE',
          message: 'A temporary side chat cannot restart without losing its history. Open a new side chat to change provider or reasoning effort.',
        })
        return
      }
      await restartSessionWithRuntimeConfig(ws, sessionId)
      return
    }

    if (conversationService.hasSession(sessionId)) {
      if (
        nextOverride.providerId === ANTIGRAVITY_PROVIDER_ID &&
        conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID
      ) {
        const handled = await applyInProcessAntigravityConfig(ws, sessionId, nextOverride, {
          prevOverride,
          prevOverrideVersion,
        })
        if (handled) return
      }
      await persistSessionRuntimeConfig(sessionId, nextOverride)
      await restartSessionWithRuntimeConfig(ws, sessionId)
      return
    }

    await persistSessionRuntimeConfig(sessionId, nextOverride)
    broadcastAppliedRuntimeConfig(sessionId)
  })
}

async function restartSessionWithPermissionMode(
  ws: SessionConnection,
  sessionId: string,
  mode: PermissionMode,
): Promise<void> {
  try {
    const workDir = conversationService.getSessionWorkDir(sessionId)
    markActiveAgentsStopping(sessionId)
    runtimeExitStoppedSessions.add(sessionId)
    // Approved team members are independent processes; replacing the lead's
    // process must not end their work.
    if (conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID) {
      await conversationService.stopSessionAndWait(sessionId, undefined, { keepTeamWorkers: true, requireExit: true })
    } else {
      conversationService.stopSession(sessionId, { keepTeamWorkers: true })
    }
    endReplacedCliRun(sessionId)
    await emitAuthoritativeStoppedForActiveAgents(sessionId)
    await emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)

    // Launch with the requested mode in-memory. Persist it only after startup
    // succeeds so a failed bypass restart cannot leave dangerous metadata.
    const runtimeSettings = {
      ...await getRuntimeSettings(sessionId),
      permissionMode: mode,
    }
    const sdkUrl = buildSdkWebSocketUrl(ws, sessionId)
    await conversationService.startSession(sessionId, workDir, sdkUrl, runtimeSettings)
    if (!agentStopRequestedSessions.has(sessionId)) {
      runtimeExitStoppedSessions.delete(sessionId)
      runtimeExitFailedSessions.delete(sessionId)
    }

    await commitConfirmedPermissionMode(sessionId, mode, workDir)
    sendToSession(sessionId, { type: 'status', state: 'idle' })
    console.log(`[WS] Restarted CLI for ${sessionId} with permission mode: ${mode}`)
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    void diagnosticsService.recordEvent({
      type: 'permission_restart_failed',
      severity: 'error',
      sessionId,
      summary: errMsg,
      details: { mode, error: err },
    })
    console.error(`[WS] Failed to restart CLI for ${sessionId}: ${errMsg}`)
    sendToSession(sessionId, {
      type: 'error',
      message: await buildSessionStartupDiagnosticMessage(
        sessionId,
        `Failed to restart session with new permission mode: ${errMsg}`,
      ),
      code: 'CLI_RESTART_FAILED',
    })
    sendToSession(sessionId, { type: 'status', state: 'idle' })
  } finally {
    // A disconnect watcher was bound to the replaced runtime's output.
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
  }
}

async function commitConfirmedPermissionMode(
  sessionId: string,
  mode: PermissionMode,
  knownWorkDir?: string | null,
): Promise<void> {
  const persisted = await persistSessionPermissionMode(sessionId, mode, knownWorkDir)
  if (!persisted) {
    throw new Error(`Unable to persist confirmed permission mode: ${mode}`)
  }
  conversationService.recordSessionPermissionMode(sessionId, mode)
  sendToSession(sessionId, { type: 'permission_mode_changed', mode })
}

async function persistSessionPermissionMode(
  sessionId: string,
  mode: string,
  knownWorkDir?: string | null,
): Promise<boolean> {
  const side = getSideChat(sessionId)
  if (side) {
    side.launchInfo.permissionMode = mode
    return true
  }

  const workDir =
    knownWorkDir ||
    conversationService.getSessionWorkDir(sessionId) ||
    await sessionService.getSessionWorkDir(sessionId).catch(() => null)

  if (!workDir) return false

  await sessionService.appendSessionMetadata(sessionId, {
    workDir,
    permissionMode: mode,
  })
  return true
}

async function persistSessionRuntimeConfig(
  sessionId: string,
  runtime: RuntimeOverride,
): Promise<void> {
  const side = getSideChat(sessionId)
  if (side) {
    side.launchInfo.runtimeProviderId = runtime.providerId
    side.launchInfo.runtimeModelId = runtime.modelId
    if (runtime.effort) {
      side.launchInfo.effortLevel = runtime.effort
    } else {
      delete side.launchInfo.effortLevel
    }
    side.launchInfo.openAIFastMode = isOpenAIOfficialProviderId(runtime.providerId) && runtime.openAIFastMode === true
    if (
      runtime.providerId === ANTIGRAVITY_PROVIDER_ID &&
      side.launchInfo.permissionMode &&
      !isAntigravitySupportedPermissionMode(side.launchInfo.permissionMode)
    ) {
      side.launchInfo.permissionMode = 'bypassPermissions'
    }
    return
  }

  const workDir =
    conversationService.getSessionWorkDir(sessionId) ||
    await sessionService.getSessionWorkDir(sessionId).catch(() => null)

  if (!workDir) return

  await sessionService.appendSessionMetadata(sessionId, {
    workDir,
    runtimeProviderId: runtime.providerId,
    runtimeModelId: runtime.modelId,
    ...(runtime.effort ? { effortLevel: runtime.effort } : {}),
    openAIFastMode: isOpenAIOfficialProviderId(runtime.providerId) && runtime.openAIFastMode === true,
  })
}

function broadcastAppliedRuntimeConfig(sessionId: string): void {
  const runtime = runtimeOverrides.get(sessionId)
  if (!runtime) return
  sendToSession(sessionId, {
    type: RUNTIME_CONFIG_APPLIED_EVENT,
    ...(runtime.requestedConfig ? { requestedConfig: runtime.requestedConfig } : {}),
    providerId: runtime.providerId,
    modelId: runtime.modelId,
    ...(runtime.effort ? { effortLevel: runtime.effort } : {}),
    ...(isOpenAIOfficialProviderId(runtime.providerId)
      ? { openAIFastMode: runtime.openAIFastMode === true } : {}),
  })
}

async function resolveRuntimeRestartWorkDir(sessionId: string): Promise<string> {
  const activeWorkDir = conversationService.getSessionWorkDir(sessionId)
  if (activeWorkDir) return activeWorkDir

  const persistedWorkDir = await sessionService.getSessionWorkDir(sessionId).catch(() => null)
  if (persistedWorkDir) return persistedWorkDir

  throw new Error(`Unable to resolve working directory for session: ${sessionId}`)
}

async function restartSessionWithRuntimeConfig(
  ws: SessionConnection,
  sessionId: string,
): Promise<boolean> {
  try {
    const workDir = await resolveRuntimeRestartWorkDir(sessionId)
    const requested = runtimeOverrides.get(sessionId)
    // 工作目录解析期间，AGY 仍可能开始一段独立的后台回复。
    if (requested && deferAntigravityRuntimeRestart(ws, requested)) return true
    markActiveAgentsStopping(sessionId)
    runtimeExitStoppedSessions.add(sessionId)
    // Approved team members are independent processes; replacing the lead's
    // process must not end their work.
    if (conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID) {
      // 同一个原生会话只能有一个 AGY 进程持有。
      await conversationService.stopSessionAndWait(sessionId, undefined, { keepTeamWorkers: true, requireExit: true })
    } else {
      conversationService.stopSession(sessionId, { keepTeamWorkers: true })
    }
    endReplacedCliRun(sessionId)
    await emitAuthoritativeStoppedForActiveAgents(sessionId)
    await emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)

    const deferredMode = deferredPermissionModes.get(sessionId)
    deferredPermissionModes.delete(sessionId)
    const runtimeSettings = {
      ...await getRuntimeSettings(sessionId),
      ...(deferredMode ? { permissionMode: deferredMode } : {}),
    }
    const sdkUrl = buildSdkWebSocketUrl(ws, sessionId)
    await conversationService.startSession(sessionId, workDir, sdkUrl, runtimeSettings)
    runtimeExitStoppedSessions.delete(sessionId)
    runtimeExitFailedSessions.delete(sessionId)

    if (deferredMode) {
      await persistSessionPermissionMode(sessionId, deferredMode, workDir)
      conversationService.recordSessionPermissionMode(sessionId, deferredMode)
    }
    broadcastAppliedRuntimeConfig(sessionId)
    if (isPermissionMode(runtimeSettings.permissionMode)) {
      sendToSession(sessionId, {
        type: 'permission_mode_changed',
        mode: runtimeSettings.permissionMode,
      })
    }
    sendMessage(ws, { type: 'status', state: 'idle' })
    console.log(`[WS] Restarted CLI for ${sessionId} with runtime override`)
    return true
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err)
    void diagnosticsService.recordEvent({
      type: 'runtime_config_restart_failed',
      severity: 'error',
      sessionId,
      summary: errMsg,
      details: { runtimeOverride: runtimeOverrides.get(sessionId), error: err },
    })
    console.error(`[WS] Failed to restart CLI for ${sessionId} after runtime override: ${errMsg}`)
    sendMessage(ws, {
      type: 'error',
      message: await buildSessionStartupDiagnosticMessage(
        sessionId,
        `Failed to switch provider/model: ${errMsg}`,
      ),
      code: 'CLI_RESTART_FAILED',
    })
    sendMessage(ws, { type: 'status', state: 'idle' })
    return false
  } finally {
    // A disconnect watcher was bound to the replaced runtime's output.
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
  }
}

function handleStopGeneration(
  ws: SessionConnection,
  options: { reapBackgroundTasks?: boolean; teamPauseCause?: 'user' | 'system' } = {},
) {
  const { sessionId } = ws.data
  const teamPauseCause = options.teamPauseCause ?? 'user'
  cancelQueuedUserAdmissions(sessionId)
  emitSessionTurnEvent({ type: 'stopped', sessionId })
  const stoppedTurn = activeUserTurns.get(sessionId)
  const antigravityResponding = conversationService.isAntigravityResponding(sessionId)
  const foregroundCliRunActive =
    (activeCliRuns.has(sessionId) && !cliRunsAwaitingBackgroundTasks.has(sessionId)) ||
    antigravityResponding
  const stoppedForegroundRunEpoch = !stoppedTurn && foregroundCliRunActive
    ? (cliRunForegroundEpochs.get(sessionId) ?? bumpCliRunForegroundEpoch(sessionId))
    : null
  const agentTasks = [...(activeAgentTasks.get(sessionId)?.values() ?? [])]
  // A user-issued Stop ends the whole session's work. Background shell tasks
  // (Bash/PowerShell run_in_background) are tracked as non-Agent tasks, which
  // the Agent-stop bookkeeping below never touches — left alone they keep
  // running after the user asked everything to stop, and keep the CLI alive.
  // Programmatic stops (stopSessionTurn, runtime-config restart) stay narrow.
  const backgroundTasks = options.reapBackgroundTasks === true
    ? [...(activeNonAgentTasks.get(sessionId)?.values() ?? [])]
    : []
  const backgroundTaskIds = backgroundTasks.map((task) => task.taskId)
  console.log(`[WS] Stop generation requested for session: ${sessionId}`)

  if (
    (stoppedTurn && (stoppedTurn.messageSent || stoppedTurn.sendStarted === true)) ||
    foregroundCliRunActive
  ) {
    sessionStopRequested.add(sessionId)
  }
  if (stoppedTurn || foregroundCliRunActive || agentTasks.length > 0) {
    const computerUseRequestIds = computerUseApprovalService
      .getPendingRequests(sessionId)
      .map((request) => request.requestId)
    computerUseApprovalService.cancelSession(sessionId)
    for (const requestId of computerUseRequestIds) {
      sendToSession(sessionId, {
        type: 'permission_resolved',
        requestId,
        permissionType: 'computer_use',
        allowed: false,
      })
    }
  }
  agentStopRequestedSessions.add(sessionId)
  legacyQueuedSessionChats.delete(sessionId)
  terminalSessionChatStates.delete(sessionId)
  interruptedSessionChats.add(sessionId)

  // A turn can be registered while title metadata, CLI startup, or the send
  // acknowledgement is still pending. Revoke that admission token so the
  // suspended handler cannot resume after Stop and enqueue work (or clear the
  // Agent stop latch) behind the user's explicit cancellation.
  if (stoppedTurn && !stoppedTurn.messageSent) {
    stoppedTurn.cancelled = true
    stoppedTurn.replacementAfterStop = false
    releaseUserTurnWithoutResult(sessionId, stoppedTurn)
    applyDeferredPermissionModeAfterActiveTurn(ws, sessionId)
  } else if (stoppedTurn) {
    stoppedTurn.cancelled = true
    stoppedTurn.replacementAfterStop = false
  } else if (!foregroundCliRunActive) {
    applyDeferredPermissionModeAfterActiveTurn(ws, sessionId)
  }

  void Promise.allSettled(
    agentTasks.map((task) => requestStopTrackedAgentTask(sessionId, task, ws)),
  )

  if (options.reapBackgroundTasks) nonAgentStopRequestedSessions.add(sessionId)
  for (const taskId of backgroundTaskIds) {
    stopTrackedBackgroundTask(sessionId, taskId)
  }

  if (
    stoppedTurn &&
    conversationService.hasSession(sessionId) &&
    (!stoppedTurn.messageSent || !stoppedTurn.interruptBoundaryPending)
  ) {
    // First try graceful interrupt via SDK control message
    if (stoppedTurn.messageSent) addPendingInterruptedTurnResult(sessionId)
    const interruptSent = conversationService.sendInterrupt(sessionId, { teamPauseCause })
    if (stoppedTurn.messageSent) {
      if (interruptSent) {
        stoppedTurn.interruptBoundaryPending = true
      } else {
        removePendingInterruptedTurnResult(sessionId)
      }
    }
  } else if (stoppedTurn?.interruptBoundaryPending && conversationService.hasSession(sessionId)) {
    conversationService.pauseTeamWorkers(sessionId, teamPauseCause)
  } else {
    // Team ownership outlives its lead process. Stop must reach the runtime
    // while that process is absent or starting too; an idle UI is not proof
    // that the independent member processes have stopped.
    conversationService.sendInterrupt(sessionId, { teamPauseCause })
  }

  if (
    (stoppedTurn || stoppedForegroundRunEpoch !== null || agentTasks.length > 0 || backgroundTaskIds.length > 0) &&
    conversationService.hasSession(sessionId) &&
    conversationService.getSessionRuntimeSelection(sessionId)?.providerId !== ANTIGRAVITY_PROVIDER_ID
  ) {
    // Force-kill if still running after 3 seconds
    setTimeout(() => {
      const stoppedForegroundStillCurrent = Boolean(
        stoppedTurn &&
        stoppedTurn.cancelled &&
        (
          activeUserTurns.get(sessionId) === stoppedTurn ||
          (
            stoppedTurn.sendStarted === true &&
            !stoppedTurn.messageSent &&
            !activeUserTurns.has(sessionId)
          )
        ),
      ) || Boolean(
        stoppedForegroundRunEpoch !== null &&
        cliRunForegroundEpochs.get(sessionId) === stoppedForegroundRunEpoch &&
        sessionStopRequested.has(sessionId) &&
        activeCliRuns.has(sessionId) &&
        !cliRunsAwaitingBackgroundTasks.has(sessionId) &&
        !activeUserTurns.has(sessionId),
      )
      const stoppedAgentsStillActive =
        agentStopRequestedSessions.has(sessionId) &&
        activeUserTurns.get(sessionId)?.replacementAfterStop !== true &&
        [...(activeAgentTasks.get(sessionId)?.values() ?? [])].some(
          (task) => !task.localStopConfirmed,
        )
      const currentTurn = activeUserTurns.get(sessionId)
      const stoppedBackgroundStillActive =
        nonAgentStopRequestedSessions.has(sessionId) &&
        (!currentTurn || currentTurn === stoppedTurn) &&
        backgroundTasks.some((task) =>
          activeNonAgentTasks.get(sessionId)?.get(task.taskId) === task &&
          !task.localStopConfirmed,
        )
      if (
        (stoppedForegroundStillCurrent || stoppedAgentsStillActive || stoppedBackgroundStillActive) &&
        !migrationMaintenance.isActive &&
        conversationService.hasSession(sessionId)
      ) {
        console.log(`[WS] Force-killing CLI subprocess for session: ${sessionId}`)
        forceStopSharedRuntimeForAgentCancellation(sessionId)
        void emitAuthoritativeStoppedForActiveAgents(sessionId)
      }
    }, 3_000)
  }

  sendToSession(sessionId, { type: 'status', state: 'idle' })
}

async function handleStopBackgroundTask(
  ws: SessionConnection,
  message: Extract<ClientMessage, { type: 'stop_background_task' }>,
): Promise<void> {
  const { sessionId } = ws.data
  const taskId = typeof message.taskId === 'string' ? message.taskId.trim() : ''

  if (!taskId) {
    sendMessage(ws, {
      type: 'background_task_stop_failed',
      taskId,
      message: 'Background task id is required',
    })
    return
  }

  await requestStopBackgroundTask(ws, taskId)
}

async function requestStopBackgroundTask(
  ws: SessionConnection,
  taskId: string,
): Promise<void> {
  const { sessionId } = ws.data
  const trackedAgent = activeAgentTasks.get(sessionId)?.get(taskId)
  if (trackedAgent) {
    await requestStopTrackedAgentTask(sessionId, trackedAgent, ws)
    return
  }

  const tracked = activeNonAgentTasks.get(sessionId)?.get(taskId)
  if (tracked?.localStopConfirmed) {
    await emitAuthoritativeNonAgentStopped(sessionId, tracked)
    return
  }
  // With no CLI process, nothing is running the task any more (it only survives
  // in the history of an exited or external CLI run), so Stop converges it to a
  // terminal record instead of failing with "CLI session is not running".
  if (!conversationService.hasSession(sessionId)) {
    await convergeEvictedBackgroundTaskStop(sessionId, taskId)
    return
  }
  if (tracked) tracked.stopRequested = true
  try {
    const response = await conversationService.requestControl(sessionId, {
      subtype: 'stop_task',
      task_id: taskId,
    })
    if (activeNonAgentTasks.get(sessionId)?.get(taskId) !== tracked) return
    if (response?.reason === 'not_found') {
      await convergeEvictedBackgroundTaskStop(sessionId, taskId)
    } else if (tracked && !tracked.localStopConfirmed &&
      activeNonAgentTasks.get(sessionId)?.get(taskId) === tracked) {
      tracked.localStopConfirmed = true
      tracked.terminalStatus = 'stopped'
      await emitAuthoritativeNonAgentStopped(sessionId, tracked)
    }
  } catch (error) {
    reportBackgroundTaskStopFailure(sessionId, ws, taskId, error)
  }
}

/**
 * Stop a tracked background shell task without an originating socket, for a
 * whole-session Stop. Failures are logged rather than answered to one client,
 * and a late `not_found` is converged to a terminal bookend just like the
 * panel's per-task Stop.
 */
function stopTrackedBackgroundTask(sessionId: string, taskId: string): void {
  const task = activeNonAgentTasks.get(sessionId)?.get(taskId)
  if (!task || task.stopRequested || task.localStopConfirmed) return
  task.stopRequested = true
  void migrationMaintenance.track(conversationService
    .requestControl(sessionId, { subtype: 'stop_task', task_id: taskId })
    .then((response) => {
      if (activeNonAgentTasks.get(sessionId)?.get(taskId) !== task) return
      if (response?.reason === 'not_found') {
        return convergeEvictedBackgroundTaskStop(sessionId, taskId)
      }
      if (!task.localStopConfirmed && activeNonAgentTasks.get(sessionId)?.get(taskId) === task) {
        task.localStopConfirmed = true
        task.terminalStatus = 'stopped'
        return emitAuthoritativeNonAgentStopped(sessionId, task)
      }
    })
    .catch((error) => {
      console.warn(
        `[WS] Failed to stop background task ${taskId} for session ${sessionId}:`,
        error,
      )
    }))
}

function stopLateNonAgentTaskIfRequested(
  sessionId: string,
  lifecycle: CliBackgroundTaskLifecycle | null,
): void {
  if (!lifecycle?.running || isAgentTaskType(lifecycle.taskType) ||
    !nonAgentStopRequestedSessions.has(sessionId) || runtimeExitStoppedSessions.has(sessionId)) return
  const task = activeNonAgentTasks.get(sessionId)?.get(lifecycle.taskId)
  if (!task || task.stopRequested) return
  if (!conversationService.hasSession(sessionId)) {
    runtimeExitStoppedSessions.add(sessionId)
    runtimeExitFailedSessions.add(sessionId)
    void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId, 'failed')
    return
  }
  const stoppedTurn = activeUserTurns.get(sessionId)
  stopTrackedBackgroundTask(sessionId, lifecycle.taskId)
  // A queued shell start can arrive after the original Stop's task snapshot.
  // Its fallback belongs to that Stop, never to a newly admitted user turn.
  setTimeout(() => {
    const currentTurn = activeUserTurns.get(sessionId)
    if (migrationMaintenance.isActive || !nonAgentStopRequestedSessions.has(sessionId) ||
      (currentTurn && currentTurn !== stoppedTurn) || currentTurn?.replacementAfterStop ||
      activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
      task.localStopConfirmed || !conversationService.hasSession(sessionId)) return
    forceStopSharedRuntimeForAgentCancellation(sessionId)
    void emitAuthoritativeStoppedForActiveAgents(sessionId)
  }, 3_000)
}

/**
 * The CLI evicts a shell task the turn after it terminates (and a process
 * restart clears the registry outright), so a Stop that lands late is
 * answered with `not_found`. Persist that terminal state before dropping
 * local tracking and sending the terminal notification
 * clients need to converge an entry they still show as running. Reporting
 * `No task found with ID` here only re-arms the stop button for a task that
 * can never be stopped again.
 */
function convergeEvictedBackgroundTaskStop(sessionId: string, taskId: string): Promise<boolean> {
  let tracked = activeNonAgentTasks.get(sessionId)?.get(taskId)
  if (!tracked) {
    tracked = { taskId, toolUseId: taskId }
    let tasks = activeNonAgentTasks.get(sessionId)
    if (!tasks) {
      tasks = new Map()
      activeNonAgentTasks.set(sessionId, tasks)
    }
    tasks.set(taskId, tracked)
  }
  if (!tracked.localStopConfirmed || !tracked.terminalStatus) {
    tracked.terminalStatus = 'stopped'
    tracked.terminalMessage = true
  }
  tracked.localStopConfirmed = true
  return emitAuthoritativeNonAgentStopped(sessionId, tracked)
}

const AGENT_STOP_CONTROL_TIMEOUT_MS = 3_000
const AUTHORITATIVE_STOP_PERSIST_ATTEMPTS = 3
const AUTHORITATIVE_STOP_PERSIST_TIMEOUT_MS = 1_000
const AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS = [250, 500] as const

async function requestStopTrackedAgentTask(
  sessionId: string,
  task: ActiveAgentTaskState,
  ws?: SessionConnection,
): Promise<void> {
  const current = activeAgentTasks.get(sessionId)?.get(task.taskId)
  if (!current) return
  current.stopIntent = true
  if (current.stopRequested) {
    if (!conversationService.hasSession(sessionId)) {
      current.localStopConfirmed = true
      await emitAuthoritativeAgentStopped(sessionId, current, ws)
    }
    return
  }

  clearAgentStopFinalizationRetry(current)
  current.finalizationRetryCount = 0
  current.stopFailureMessage = undefined
  current.stopRequested = true
  if (current.localStopConfirmed) {
    await emitAuthoritativeAgentStopped(sessionId, current, ws)
    return
  }

  // Start strict remote cancellation immediately instead of waiting for the
  // CLI control channel. The CLI stop closes the local poller; the archive
  // result remains the authority for whether a remote Agent is terminal.
  const remoteArchiveAttempt = current.taskType === 'remote_agent'
    ? ensureRemoteAgentArchive(sessionId, current)
    : undefined

  if (!conversationService.hasSession(sessionId)) {
    current.localStopConfirmed = true
    await emitAuthoritativeAgentStopped(sessionId, current, ws)
    return
  }

  let controlError: unknown
  try {
    await conversationService.requestControl(sessionId, {
      subtype: 'stop_task',
      task_id: current.taskId,
    }, AGENT_STOP_CONTROL_TIMEOUT_MS)
  } catch (error) {
    controlError = error
  }

  const latest = activeAgentTasks.get(sessionId)?.get(current.taskId)
  if (latest !== current) return
  if (controlError === undefined || !conversationService.hasSession(sessionId)) {
    current.localStopConfirmed = true
  }

  if (current.taskType === 'remote_agent') {
    // A force-kill or a newer retry may have replaced this archive attempt.
    if (current.remoteArchive !== remoteArchiveAttempt) return
    const finalized = await emitAuthoritativeAgentStopped(sessionId, current, ws)
    if (
      !finalized &&
      !current.localStopConfirmed &&
      shouldForceStopLatchedAgent(sessionId) &&
      activeAgentTasks.get(sessionId)?.get(current.taskId) === current &&
      conversationService.hasSession(sessionId)
    ) {
      forceStopSharedRuntimeForAgentCancellation(sessionId)
      current.localStopConfirmed = true
    }
    return
  }

  if (current.localStopConfirmed) {
    await emitAuthoritativeAgentStopped(sessionId, current, ws)
    return
  }

  const isAntigravityUnsupportedStop =
    controlError instanceof AntigravityError && controlError.code === 'ANTIGRAVITY_UNSUPPORTED'
  if (isAntigravityUnsupportedStop) {
    current.stopRequested = false
    current.stopIntent = false
    if (shouldForceStopLatchedAgent(sessionId)) {
      // Stop Generation cancels the Antigravity ACP turn gracefully via sendInterrupt();
      // do not force-kill the shared ACP subprocess before cancel() settles its subagents.
      return
    }
    reportAgentStopFailure(sessionId, ws, current, controlError)
    return
  }

  if (
    shouldForceStopLatchedAgent(sessionId) &&
    conversationService.hasSession(sessionId)
  ) {
    forceStopSharedRuntimeForAgentCancellation(sessionId)
    current.localStopConfirmed = true
    await emitAuthoritativeAgentStopped(sessionId, current, ws)
    return
  }

  current.stopRequested = false
  reportAgentStopFailure(sessionId, ws, current, controlError)
}

function shouldForceStopLatchedAgent(sessionId: string): boolean {
  return agentStopRequestedSessions.has(sessionId) &&
    activeUserTurns.get(sessionId)?.replacementAfterStop !== true
}

function ensureRemoteAgentArchive(
  sessionId: string,
  task: ActiveAgentTaskState,
): Promise<boolean> {
  if (task.taskType !== 'remote_agent') return Promise.resolve(true)
  if (task.remoteArchive) return task.remoteArchive
  if (!task.remoteSessionId) {
    task.remoteArchiveError = 'Remote session id is missing'
    console.warn(`[WS] Cannot archive remote Agent ${task.taskId} for ${sessionId}: ${task.remoteArchiveError}`)
    task.remoteArchive = Promise.resolve(false)
    return task.remoteArchive
  }

  task.remoteArchiveError = undefined
  task.remoteArchive = archiveRemoteSession(task.remoteSessionId, { timeoutMs: 1_500 })
    .then(() => true)
    .catch((error) => {
      task.remoteArchiveError = error instanceof Error ? error.message : String(error)
      console.warn(
        `[WS] Failed to archive remote Agent ${task.taskId} for ${sessionId}: ${task.remoteArchiveError}`,
      )
      return false
    })
  return task.remoteArchive
}

function reportBackgroundTaskStopFailure(
  sessionId: string,
  ws: SessionConnection | undefined,
  taskId: string,
  error: unknown,
): void {
  const message = error instanceof Error ? error.message : String(error)
  console.warn(
    `[WS] Failed to stop background task ${taskId} for ${sessionId}: ${message}`,
  )
  const payload: ServerMessage = {
    type: 'background_task_stop_failed',
    taskId,
    message,
  }
  if (ws && activeSessions.get(sessionId)?.has(ws)) {
    sendMessage(ws, payload)
    return
  }
  for (const client of activeSessions.get(sessionId) ?? []) {
    sendMessage(client, payload)
  }
}

function reportAgentStopFailure(
  sessionId: string,
  _ws: SessionConnection | undefined,
  task: ActiveAgentTaskState,
  error: unknown,
): void {
  task.stopFailureMessage = error instanceof Error ? error.message : String(error)
  // Every renderer that issued a concurrent Stop has optimistic local state.
  // Broadcast Agent failures session-wide so no secondary view remains stuck
  // in Stopping while the first request owns the shared finalization attempt.
  reportBackgroundTaskStopFailure(sessionId, undefined, task.taskId, error)
}

function replayAgentStopFailures(
  ws: SessionConnection,
  sessionId: string,
): void {
  for (const task of activeAgentTasks.get(sessionId)?.values() ?? []) {
    if (!task.stopFailureMessage) continue
    sendMessage(ws, {
      type: 'background_task_stop_failed',
      taskId: task.taskId,
      message: task.stopFailureMessage,
    })
  }
}


function scheduleAgentStopFinalizationRetry(
  sessionId: string,
  task: ActiveAgentTaskState,
): void {
  if (migrationMaintenance.isActive) return
  if (!task.localStopConfirmed || task.finalizationRetryTimer !== undefined) return
  const delayMs = AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS[task.finalizationRetryCount]
  if (delayMs !== undefined) {
    task.finalizationRetryCount += 1
    task.finalizationRetryTimer = setTimeout(() => {
      task.finalizationRetryTimer = undefined
      const current = activeAgentTasks.get(sessionId)?.get(task.taskId)
      if (
        current !== task ||
        !current.stopIntent ||
        !current.localStopConfirmed ||
        current.bookendPending
      ) {
        return
      }
      current.stopFailureMessage = undefined
      void migrationMaintenance.track(emitAuthoritativeAgentStopped(sessionId, current))
    }, delayMs)
    if (typeof task.finalizationRetryTimer === 'object') {
      task.finalizationRetryTimer.unref?.()
    }
  }
  scheduleDisconnectedSessionCleanupIfIdle(sessionId)
}

function stopLateAgentTaskIfRequested(
  sessionId: string,
  lifecycle: CliBackgroundTaskLifecycle | null,
): void {
  if (
    !lifecycle?.running ||
    !isAgentTaskType(lifecycle.taskType) ||
    !agentStopRequestedSessions.has(sessionId)
  ) {
    return
  }
  const task = activeAgentTasks.get(sessionId)?.get(lifecycle.taskId)
  // The output callback that observes a late task is not necessarily the
  // client that clicked Stop. Omit a socket so failures broadcast to every
  // connected view and each renderer can clear its optimistic Stopping state.
  if (task) void requestStopTrackedAgentTask(sessionId, task)
}

function closeLateNonAgentTaskAfterRuntimeExit(
  sessionId: string,
  lifecycle: CliBackgroundTaskLifecycle | null,
): void {
  if (
    !lifecycle?.running ||
    isAgentTaskType(lifecycle.taskType) ||
    !runtimeExitStoppedSessions.has(sessionId)
  ) {
    return
  }
  void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId)
}

function emitAuthoritativeAgentStopped(
  sessionId: string,
  task: ActiveAgentTaskState,
  ws?: SessionConnection,
): Promise<boolean> {
  const current = activeAgentTasks.get(sessionId)?.get(task.taskId)
  if (!current) return Promise.resolve(false)
  if (sessionClearInProgress.has(sessionId)) return Promise.resolve(false)
  if (current.finalization) return current.finalization
  if (current.bookendPending) return Promise.resolve(false)
  current.bookendPending = true

  const finalization = migrationMaintenance.track((async (): Promise<boolean> => {
    const remoteArchiveAttempt = current.taskType === 'remote_agent'
      ? ensureRemoteAgentArchive(sessionId, current)
      : undefined
    const stopConfirmed = remoteArchiveAttempt
      ? await remoteArchiveAttempt
      : true

    if (activeAgentTasks.get(sessionId)?.get(current.taskId) !== current) return false
    if (
      remoteArchiveAttempt &&
      current.remoteArchive !== remoteArchiveAttempt
    ) {
      current.bookendPending = false
      return false
    }

    if (!stopConfirmed) {
      current.bookendPending = false
      current.stopRequested = false
      current.remoteArchive = undefined
      reportAgentStopFailure(
        sessionId,
        ws,
        current,
        new Error(current.remoteArchiveError ?? 'Remote Agent stop could not be confirmed'),
      )
      scheduleAgentStopFinalizationRetry(sessionId, current)
      return false
    }

    if (current.taskType === 'remote_agent') {
      current.localStopConfirmed = true
    }

    const cliMsg = {
      type: 'system',
      subtype: 'task_notification',
      task_id: current.taskId,
      tool_use_id: current.toolUseId,
      task_type: current.taskType,
      ...(current.description ? { description: current.description } : {}),
      ...(current.ownerAgentId ? { owner_agent_id: current.ownerAgentId } : {}),
      status: 'stopped',
      summary: current.description
        ? `${current.description} stopped`
        : 'Background Agent stopped',
      timestamp: new Date().toISOString(),
    }

    let persisted = false
    for (let attempt = 0; attempt < AUTHORITATIVE_STOP_PERSIST_ATTEMPTS; attempt++) {
      if (
        sessionClearInProgress.has(sessionId) ||
        activeAgentTasks.get(sessionId)?.get(current.taskId) !== current
      ) {
        current.bookendPending = false
        return false
      }
      const persistence = persistCliTaskNotification(sessionId, cliMsg, {
        propagateFailure: true,
        timeoutMs: AUTHORITATIVE_STOP_PERSIST_TIMEOUT_MS,
      })
      if (!persistence) {
        persisted = true
        break
      }
      try {
        await persistence
        persisted = true
        break
      } catch {
        // The persistence cache drops rejected writes, so the next bounded
        // attempt performs a real retry rather than awaiting the same promise.
      }
    }

    if (activeAgentTasks.get(sessionId)?.get(current.taskId) !== current) return false
    if (!persisted) {
      current.bookendPending = false
      current.stopRequested = false
      reportAgentStopFailure(
        sessionId,
        ws,
        current,
        new Error('Agent stopped, but its terminal state could not be saved'),
      )
      scheduleAgentStopFinalizationRetry(sessionId, current)
      return false
    }

    current.stopFailureMessage = undefined
    markTaskAuthoritativelyStopped(sessionId, current.taskId)
    untrackCliBackgroundTask(sessionId, current.taskId)
    forwardCliMessageToSessionClients(sessionId, cliMsg)
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
    return true
  })()).catch((error): boolean => {
    if (activeAgentTasks.get(sessionId)?.get(current.taskId) !== current) return false
    current.bookendPending = false
    current.stopRequested = false
    reportAgentStopFailure(sessionId, ws, current, error)
    scheduleAgentStopFinalizationRetry(sessionId, current)
    return false
  })

  current.finalization = finalization
  void finalization.then(() => {
    if (current.finalization === finalization) current.finalization = undefined
  })
  return finalization
}

function resumeAgentFinalizationAfterFailedClear(
  sessionId: string,
  tasks: ActiveAgentTaskState[],
): void {
  const pendingFinalizations = tasks.flatMap((task) =>
    task.finalization ? [task.finalization] : [])
  void migrationMaintenance.track(Promise.allSettled(pendingFinalizations).then(() => {
    for (const task of tasks) {
      const current = activeAgentTasks.get(sessionId)?.get(task.taskId)
      if (current !== task) continue
      clearAgentStopFinalizationRetry(current)
      current.stopIntent = true
      current.stopRequested = true
      current.localStopConfirmed = true
      current.bookendPending = false
      current.stopFailureMessage = undefined
      void emitAuthoritativeAgentStopped(sessionId, current)
    }
  }))
}

function emitAuthoritativeStoppedForActiveAgents(sessionId: string): Promise<boolean[]> {
  const tasks = [...(activeAgentTasks.get(sessionId)?.values() ?? [])]
  return Promise.all(tasks.map((task) => {
    task.stopIntent = true
    task.stopRequested = true
    task.localStopConfirmed = true
    return emitAuthoritativeAgentStopped(sessionId, task)
  }))
}

function emitAuthoritativeNonAgentStopped(
  sessionId: string,
  task: ActiveNonAgentTaskState,
): Promise<boolean> {
  if (activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
    sessionClearInProgress.has(sessionId)) return Promise.resolve(false)
  if (task.finalization) return task.finalization
  clearAgentStopFinalizationRetry(task)
  task.localStopConfirmed = true
  task.terminalStatus ??= 'stopped'
  const status = task.terminalStatus
  const cliMsg = {
    type: 'system',
    subtype: 'task_notification',
    task_id: task.taskId,
    tool_use_id: task.toolUseId,
    ...(task.taskType ? { task_type: task.taskType } : {}),
    ...(task.description ? { description: task.description } : {}),
    ...(task.ownerAgentId ? { owner_agent_id: task.ownerAgentId } : {}),
    status,
    ...(task.terminalMessage
      ? { message: task.terminalSummary ?? `${task.description ?? 'Background task'} ${status}` }
      : {}),
    summary: task.terminalSummary ?? `${task.description ?? 'Background task'} ${status}`,
    timestamp: new Date().toISOString(),
  }
  const finalization = migrationMaintenance.track((async () => {
    for (let attempt = 0; attempt < AUTHORITATIVE_STOP_PERSIST_ATTEMPTS; attempt++) {
      if (activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
        sessionClearInProgress.has(sessionId)) return false
      try {
        await (persistCliTaskNotification(sessionId, cliMsg, {
          propagateFailure: true,
          timeoutMs: AUTHORITATIVE_STOP_PERSIST_TIMEOUT_MS,
        }) ?? Promise.resolve())
        if (activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
          sessionClearInProgress.has(sessionId)) return false
        task.stopFailureMessage = undefined
        markTaskAuthoritativelyStopped(sessionId, task.taskId)
        untrackCliBackgroundTask(sessionId, task.taskId)
        forwardCliMessageToSessionClients(sessionId, cliMsg)
        scheduleDisconnectedSessionCleanupIfIdle(sessionId)
        return true
      } catch {
        // A rejected write is evicted from the cache so each attempt retries it.
      }
    }
    if (activeNonAgentTasks.get(sessionId)?.get(task.taskId) !== task ||
      sessionClearInProgress.has(sessionId)) return false
    task.stopFailureMessage = 'Background task ended, but its terminal state could not be saved'
    sendToSession(sessionId, {
      type: 'background_task_stop_failed',
      taskId: task.taskId,
      message: task.stopFailureMessage,
    })
    const retryCount = task.finalizationRetryCount ?? 0
    const delay = AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS[retryCount]
    if (delay !== undefined && !migrationMaintenance.isActive) {
      task.finalizationRetryCount = retryCount + 1
      task.finalizationRetryTimer = setTimeout(() => {
        task.finalizationRetryTimer = undefined
        if (!migrationMaintenance.isActive) void emitAuthoritativeNonAgentStopped(sessionId, task)
      }, delay)
      if (typeof task.finalizationRetryTimer === 'object') task.finalizationRetryTimer.unref?.()
    }
    scheduleDisconnectedSessionCleanupIfIdle(sessionId)
    return false
  })())
  task.finalization = finalization
  void finalization.then(() => {
    if (task.finalization === finalization) task.finalization = undefined
  })
  return finalization
}

function emitStoppedForNonAgentTasksAfterRuntimeExit(
  sessionId: string,
  status: 'stopped' | 'failed' = 'failed',
): Promise<void[]> {
  if (status === 'failed') runtimeExitFailedSessions.add(sessionId)
  const tasks = [...(activeNonAgentTasks.get(sessionId)?.values() ?? [])]
  return Promise.all(tasks.map(async (task) => {
    if (!task.localStopConfirmed || !task.terminalStatus) {
      task.terminalStatus = status
      task.terminalSummary = status === 'failed'
        ? `${task.description ?? task.taskId}: runtime connection lost; task completion could not be confirmed`
        : `${task.description ?? task.taskId} stopped because the runtime exited`
    }
    task.localStopConfirmed = true
    await emitAuthoritativeNonAgentStopped(sessionId, task)
  }))
}

async function stopAgentsForSessionClear(
  sessionId: string,
  tasks: ActiveAgentTaskState[],
): Promise<boolean[]> {
  return Promise.all(tasks.map(async (task) => {
    if (task.taskType === 'local_agent') return true
    if (!task.remoteSessionId) {
      console.warn(
        `[WS] Cannot archive remote Agent ${task.taskId} for ${sessionId}: Remote session id is missing`,
      )
      return false
    }

    for (let attempt = 0; attempt <= AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS.length; attempt++) {
      const archived = await ensureRemoteAgentArchive(sessionId, task)
      if (archived) return true

      task.remoteArchive = undefined
      const retryDelayMs = AGENT_STOP_FINALIZATION_RETRY_DELAYS_MS[attempt]
      if (retryDelayMs === undefined) break
      await new Promise<void>((resolve) => setTimeout(resolve, retryDelayMs))
    }
    return false
  }))
}


function closeStoppedAgentsAfterRuntimeExit(sessionId: string, cliMsg: any): void {
  if (
    cliMsg?.type === 'result' &&
    cliMsg.is_error &&
    !conversationService.hasSession(sessionId)
  ) {
    // A vanished runtime cannot deliver further task results. Record failed
    // shell outcomes instead of claiming their process termination was confirmed;
    // even without a user Stop, reconnects must not rehydrate ghost Running tasks.
    runtimeExitStoppedSessions.add(sessionId)
    runtimeExitFailedSessions.add(sessionId)
    void emitAuthoritativeStoppedForActiveAgents(sessionId)
    void emitStoppedForNonAgentTasksAfterRuntimeExit(sessionId, 'failed')
  }
}

// ============================================================================
// Title generation
// ============================================================================

type TitleGenerationPhase = 'user-message' | 'turn-complete'

const TITLE_STATE_HISTORY_RETRY_DELAYS_MS = [10, 40]

/**
 * Title bookkeeping only needs to know whether the session already has a custom
 * title or transcript messages. Startup's placeholder replacement and /clear
 * rewrite the transcript, so a strict metadata read running concurrently can
 * report HISTORY_CHANGED; that optional lookup must not fail the user's turn.
 * Retry briefly, then continue as a fresh session: saveAiTitle re-checks for a
 * custom title before it writes, so this never replaces one. Any other error
 * still fails the turn.
 */
async function readTitleStateMetadata(
  sessionId: string,
): Promise<{ hasCustomTitle: boolean; hasExistingTranscript: boolean }> {
  for (let attempt = 0; ; attempt++) {
    try {
      const hasCustomTitle = !!(await sessionService.getCustomTitle(sessionId))
      const launchInfo = hasCustomTitle
        ? null
        : await sessionService.getSessionLaunchInfo(sessionId)
      return {
        hasCustomTitle,
        hasExistingTranscript: (launchInfo?.transcriptMessageCount ?? 0) > 0,
      }
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'HISTORY_CHANGED')) throw error
      const delayMs = TITLE_STATE_HISTORY_RETRY_DELAYS_MS[attempt]
      if (delayMs === undefined) {
        console.info(`[Title] ${sessionId} transcript kept changing; continuing without title metadata`)
        return { hasCustomTitle: false, hasExistingTranscript: false }
      }
      await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }
}

function triggerTitleGeneration(
  ws: SessionConnection,
  sessionId: string,
  phase: TitleGenerationPhase,
  completedTurnCount?: number,
): void | Promise<void> {
  const state = sessionTitleState.get(sessionId)
  if (!state || state.hasCustomTitle || state.hasExistingTranscript) return
  if (migrationMaintenance.isActive) return
  // Titles summarize cumulative input. Once it includes a private turn, later
  // refreshes must remain in memory even if retention is enabled again.
  state.persistTitleSource &&= sessionService.shouldPersistSession()
  const persist = state.persistTitleSource

  const count = phase === 'turn-complete'
    ? completedTurnCount ?? state.userMessageCount
    : state.userMessageCount

  if (phase === 'user-message') {
    if (count !== 1) return
    const key = 'placeholder:1'
    if (state.startedGenerationKeys.has(key)) return
    state.startedGenerationKeys.add(key)

    return migrationMaintenance.track((async () => {
      try {
        const text = state.firstUserMessage
        const placeholder = deriveTitle(text)
        if (placeholder) {
          const saved = await saveAiTitle(sessionId, placeholder, persist)
          if (!saved) {
            state.hasCustomTitle = true
            return
          }
          sendSessionTitleUpdated(ws, sessionId, placeholder)
        }
      } catch (err) {
        console.error(`[Title] Failed to derive title for ${sessionId}:`, err)
      }
    })())
  }

  // Generate polished titles after assistant output completes on turn 1 and 3.
  if (count !== 1 && count !== 3) return
  // ACP 回合的 AI 标题由 Antigravity CLI 通过 session_info_update 异步推送，不调用 Claude Code 的模型路由。
  if (conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID) return
  const key = `complete:${count}`
  if (state.startedGenerationKeys.has(key)) return
  state.startedGenerationKeys.add(key)

  const text = buildConversationTitleInput(state.completedTurns)
  const runtimeProviderId = runtimeOverrides.get(sessionId)?.providerId
  const generationSeq = ++state.generationSeq

  void migrationMaintenance.track((async () => {
    try {
      const responseLanguage = await getResponseLanguageSetting()
      const titleLanguagePreference = resolveTitleLanguagePreference(
        state.firstUserMessage,
        responseLanguage,
      )
      const aiTitle = await generateTitle(
        text,
        runtimeProviderId,
        titleLanguagePreference,
        sessionId,
      )
      if (generationSeq !== state.generationSeq) return
      if (aiTitle) {
        const saved = await saveAiTitle(sessionId, aiTitle, persist && state.persistTitleSource)
        if (!saved) {
          state.hasCustomTitle = true
          return
        }
        sendSessionTitleUpdated(ws, sessionId, aiTitle)
      }
    } catch (err) {
      console.error(`[Title] Failed to generate title for ${sessionId}:`, err)
    }
  })())
}

async function getResponseLanguageSetting(): Promise<string | undefined> {
  const userSettings = await settingsService.getUserSettings().catch(() => ({}))
  return typeof userSettings.language === 'string'
    ? userSettings.language
    : undefined
}

async function readSessionTitleMetadataWithRetry(
  sessionId: string,
): Promise<{ customTitle: string | null; goalTitle: string | null; aiTitle: string | null }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sessionService.getSessionTitleMetadata(sessionId)
    } catch (error) {
      if (!(error instanceof ApiError && error.code === 'HISTORY_CHANGED')) throw error
      const delayMs = TITLE_STATE_HISTORY_RETRY_DELAYS_MS[attempt]
      if (delayMs === undefined) {
        return { customTitle: null, goalTitle: null, aiTitle: null }
      }
      await new Promise(resolve => setTimeout(resolve, delayMs))
    }
  }
}

function applyAntigravitySessionTitle(sessionId: string, title: string): void {
  if (!title || migrationMaintenance.isActive || sessionClearInProgress.has(sessionId)) return
  const state = sessionTitleState.get(sessionId)
  if (state?.hasCustomTitle) return

  const persist = (state ? state.persistTitleSource : true) && sessionService.shouldPersistSession()
  const transcriptEpoch = sessionTranscriptEpochs.get(sessionId) ?? 0
  const syncToken = Symbol('antigravity-title-sync')
  antigravityTitleSyncSeq.set(sessionId, syncToken)

  void migrationMaintenance.track((async () => {
    try {
      const titleMeta = await readSessionTitleMetadataWithRetry(sessionId)
      if (antigravityTitleSyncSeq.get(sessionId) !== syncToken) return
      if (migrationMaintenance.isActive || sessionClearInProgress.has(sessionId)) return
      if ((sessionTranscriptEpochs.get(sessionId) ?? 0) !== transcriptEpoch) return
      if (titleMeta.customTitle) {
        const latestState = sessionTitleState.get(sessionId)
        if (latestState) latestState.hasCustomTitle = true
        return
      }
      if (titleMeta.goalTitle) return
      if (persist && titleMeta.aiTitle === title) return

      const effectivePersist =
        persist &&
        (sessionTitleState.get(sessionId)?.persistTitleSource ?? true) &&
        sessionService.shouldPersistSession()
      const saved = await saveAiTitle(sessionId, title, effectivePersist)
      if (antigravityTitleSyncSeq.get(sessionId) !== syncToken) return
      if (migrationMaintenance.isActive || sessionClearInProgress.has(sessionId)) return
      if ((sessionTranscriptEpochs.get(sessionId) ?? 0) !== transcriptEpoch) return
      if (!saved) {
        const latestState = sessionTitleState.get(sessionId)
        if (latestState) latestState.hasCustomTitle = true
        return
      }
      if (conversationService.getSessionRuntimeSelection(sessionId)?.providerId !== ANTIGRAVITY_PROVIDER_ID) return
      sendToSession(sessionId, { type: 'session_title_updated', sessionId, title })
    } catch (err) {
      console.error(`[Title] Failed to sync Antigravity title for ${sessionId}:`, err)
    }
  })())
}

function sendSessionTitleUpdated(
  fallbackWs: SessionConnection,
  sessionId: string,
  title: string,
): void {
  const payload: ServerMessage = { type: 'session_title_updated', sessionId, title }
  const clients = activeSessions.get(sessionId)
  if (!clients?.size) {
    sendMessage(fallbackWs, payload)
    return
  }
  for (const client of clients) {
    sendMessage(client, payload)
  }
}

function bindTitleSessionOutput(
  ws: SessionConnection,
  sessionId: string,
  activeTurn: ActiveUserTurnState,
  shouldProcess: () => boolean,
): () => void {
  const callback = (cliMsg: any) => {
    const interruptedResult = consumeInterruptedTurnResult(sessionId, cliMsg)
    acknowledgeActiveTurnReplay(sessionId, cliMsg)
    if (
      activeUserTurns.get(sessionId) !== activeTurn ||
      activeTurn.cancelled
    ) {
      if (cliMsg?.type === 'result') {
        const stillOwnsTurn = activeUserTurns.get(sessionId) === activeTurn
        if (
          !stillOwnsTurn ||
          !interruptedResult ||
          !pendingInterruptedTurnResults.has(sessionId)
        ) {
          conversationService.removeOutputCallback(sessionId, callback)
        }
      }
      return
    }
    if (activeTurn.replacementAfterStop || interruptedResult) return
    if (!shouldProcess() && !(cliMsg?.type === 'result' && cliMsg?.is_error)) {
      return
    }

    appendAssistantTextForTitle(sessionId, cliMsg)

    if (cliMsg?.type === 'result') {
      conversationService.removeOutputCallback(sessionId, callback)
      const completedTurnCount = completeActiveTitleTurn(sessionId)
      if (!cliMsg.is_error) {
        triggerTitleGeneration(ws, sessionId, 'turn-complete', completedTurnCount ?? undefined)
      }
    }
  }

  conversationService.onOutput(sessionId, callback)
  return () => conversationService.removeOutputCallback(sessionId, callback)
}

function appendAssistantTextForTitle(sessionId: string, cliMsg: any): void {
  const state = sessionTitleState.get(sessionId)
  const activeTurn = state?.activeTurn
  if (!state || !activeTurn) return
  state.persistTitleSource &&= sessionService.shouldPersistSession()

  const streamText = extractAssistantStreamTextForTitle(cliMsg)
  if (streamText) {
    activeTurn.assistantText = `${activeTurn.assistantText ?? ''}${streamText}`
    return
  }

  const assistantText = extractAssistantMessageTextForTitle(cliMsg)
  if (assistantText) {
    activeTurn.assistantText = activeTurn.assistantText
      ? `${activeTurn.assistantText}\n${assistantText}`
      : assistantText
    return
  }

  if (
    cliMsg?.type === 'result' &&
    !cliMsg.is_error &&
    !activeTurn.assistantText &&
    typeof cliMsg.result === 'string'
  ) {
    activeTurn.assistantText = cliMsg.result
  }
}



function completeActiveTitleTurn(sessionId: string): number | null {
  const state = sessionTitleState.get(sessionId)
  const activeTurn = state?.activeTurn
  if (!state || !activeTurn) return null

  state.completedTurns.push({
    userText: activeTurn.userText,
    assistantText: activeTurn.assistantText?.trim(),
  })
  state.activeTurn = undefined
  return activeTurn.count
}

function discardActiveTitleTurn(sessionId: string, count: number | null): void {
  if (count === null) return
  const state = sessionTitleState.get(sessionId)
  if (state?.activeTurn?.count === count) {
    state.activeTurn = undefined
  }
}

// ============================================================================
// CLI message translation
// ============================================================================


/** Per-session state for correlating raw stream events with buffered messages. */

const sessionStreamStates = new Map<string, SessionStreamState>()

function getStreamState(sessionId: string): SessionStreamState {
  let state = sessionStreamStates.get(sessionId)
  if (!state) {
    state = {
      streamedAssistantMessageIds: new Set(),
      unidentifiedStreamScopes: new Set(),
      activeMessageIdsByScope: new Map(),
      activeBlockScopesByIndex: new Map(),
      activeBlockTypes: new Map(),
      activeToolBlocks: new Map(),
      pendingLocalCommand: undefined,
      pendingToolBlocks: new Map(),
      toolParentUseIds: new Map(),
      lastApiError: undefined,
    }
    sessionStreamStates.set(sessionId, state)
  }
  return state
}

function isAgentRunStreamMessage(
  message: ServerMessage,
): message is AgentRunStreamMessage {
  return message.type === 'content_start' ||
    message.type === 'content_delta' ||
    message.type === 'tool_use_complete' ||
    message.type === 'tool_result' ||
    message.type === 'thinking' ||
    message.type === 'status' ||
    message.type === 'api_retry' ||
    message.type === 'streaming_fallback' ||
    message.type === 'error'
}

function translateAgentRunMessage(
  cliMsg: any,
  sessionId: string,
): ServerMessage[] {
  const runAgentId = typeof cliMsg.run_agent_id === 'string'
    ? cliMsg.run_agent_id.trim()
    : ''
  const streamId = typeof cliMsg.stream_id === 'string'
    ? cliMsg.stream_id.trim()
    : ''
  const targetAgentId = typeof cliMsg.target_agent_id === 'string'
    ? cliMsg.target_agent_id.trim()
    : ''
  const targetAgentScopeId = typeof cliMsg.target_agent_scope_id === 'string'
    ? cliMsg.target_agent_scope_id.trim()
    : ''
  if (!runAgentId || !streamId || !targetAgentId) return []

  const route = {
    runAgentId,
    streamId,
    targetAgentId,
    ...(targetAgentScopeId ? { targetAgentScopeId } : {}),
  }
  const streamSessionId = `${sessionId}\u0000agent-run:${streamId}`

  if (cliMsg.event_kind === 'complete') {
    sessionStreamStates.delete(streamSessionId)
    return [{
      type: 'agent_run_event',
      ...route,
      event: { type: 'status', state: 'idle' },
    }]
  }
  if (cliMsg.event_kind === 'cancelled') {
    sessionStreamStates.delete(streamSessionId)
    return [
      {
        type: 'agent_run_event',
        ...route,
        event: { type: 'streaming_fallback', cause: 'stream_retry' },
      },
      {
        type: 'agent_run_event',
        ...route,
        event: { type: 'status', state: 'idle' },
      },
    ]
  }
  if (cliMsg.event_kind === 'error') {
    sessionStreamStates.delete(streamSessionId)
    return [{
      type: 'agent_run_event',
      ...route,
      event: {
        type: 'error',
        message: typeof cliMsg.error === 'string' ? cliMsg.error : 'Agent run failed',
        code: 'AGENT_RUN_ERROR',
      },
    }]
  }
  if (cliMsg.event_kind !== 'message' || !cliMsg.message) return []

  return translateCliMessage(cliMsg.message, streamSessionId)
    .filter(isAgentRunStreamMessage)
    .map(event => ({ type: 'agent_run_event', ...route, event }))
}

/** Clean up stream state when session disconnects */
function cleanupStreamState(sessionId: string) {
  sessionStreamStates.delete(sessionId)
  const agentPrefix = `${sessionId}\u0000agent-run:`
  for (const key of sessionStreamStates.keys()) {
    if (key.startsWith(agentPrefix)) sessionStreamStates.delete(key)
  }
}

function cleanupSessionRuntimeState(
  sessionId: string,
  options?: { preserveRetryableAgentStops?: boolean },
) {
  cancelQueuedUserAdmissions(sessionId)
  mobileActivityClock.delete(sessionId)
  cancelSessionDisconnectWatcher(sessionId)
  startupDeferredDisconnectCleanups.delete(sessionId)
  clearBackgroundTaskDisconnectCeiling(sessionId)
  clearSessionTurnObserver(sessionId)
  clearAgentRuntimeState(sessionId, {
    preserveRetryableStops: options?.preserveRetryableAgentStops,
  })
  cleanupStreamState(sessionId)
  sessionSlashCommands.delete(sessionId)
  sessionTitleState.delete(sessionId)
  antigravityTitleSyncSeq.delete(sessionId)
  runtimeOverrides.delete(sessionId)
  strictCollaborationRuntimeSessions.delete(sessionId)
  rejectedRuntimeConfigs.delete(sessionId)
  activeUserTurns.delete(sessionId)
  activeCliRuns.delete(sessionId)
  cliRunsAwaitingBackgroundTasks.delete(sessionId)
  cliRunForegroundEpochs.delete(sessionId)
  sessionStopRequested.delete(sessionId)
  pendingInterruptedTurnResults.delete(sessionId)
  terminalSessionChatStates.delete(sessionId)
  legacyQueuedSessionChats.delete(sessionId)
  interruptedSessionChats.delete(sessionId)
  deferredRuntimeRestarts.delete(sessionId)
  deferredPermissionModes.delete(sessionId)
  permissionModeRequestSeq.delete(sessionId)
  runtimeTransitionPromises.delete(sessionId)
  sessionStartupPromises.delete(sessionId)
  lastResolvedStartupWorkDirs.delete(sessionId)
  taskNotificationPersistence.delete(sessionId)
  clearPrewarmState(sessionId)
}

function getPrewarmIdleTimeoutMs(): number {
  const raw = process.env.CC_HAHA_PREWARM_IDLE_TIMEOUT_MS
  if (!raw) return DEFAULT_PREWARM_IDLE_TIMEOUT_MS
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed >= 0
    ? parsed
    : DEFAULT_PREWARM_IDLE_TIMEOUT_MS
}

function clearPrewarmState(sessionId: string) {
  prewarmPendingSessions.delete(sessionId)
  prewarmedSessions.delete(sessionId)
  const timer = prewarmIdleTimers.get(sessionId)
  if (timer) {
    clearTimeout(timer)
    prewarmIdleTimers.delete(sessionId)
  }
}

function markPrewarmed(sessionId: string) {
  if (migrationMaintenance.isActive) return
  prewarmedSessions.add(sessionId)
  const timeoutMs = getPrewarmIdleTimeoutMs()
  if (timeoutMs === 0) return

  const existingTimer = prewarmIdleTimers.get(sessionId)
  if (existingTimer) clearTimeout(existingTimer)

  const timer = setTimeout(() => {
    prewarmIdleTimers.delete(sessionId)
    if (!prewarmedSessions.has(sessionId)) return
    const turnActive = hasPendingOrActiveUserTurn(sessionId)
    const hasClients = hasActiveClients(sessionId)
    // Safety guard: never kill a session that has a registered user turn or
    // connected clients. The turn-registered check (not messageSent) covers the
    // CLI-startup window, so a turn racing through startup is protected even if
    // the client has briefly disconnected. The prewarm idle timer is only meant
    // to reclaim truly idle prewarmed sessions — not to interrupt a conversation.
    if (turnActive || hasClients) {
      prewarmedSessions.delete(sessionId)
      return
    }
    console.log(`[WS] Prewarmed session ${sessionId} idle for ${timeoutMs}ms, stopping CLI subprocess`)
    conversationService.stopSession(sessionId)
    prewarmedSessions.delete(sessionId)
  }, timeoutMs)
  prewarmIdleTimers.set(sessionId, timer)
}

function cacheSessionInitMetadata(sessionId: string, cliMsg: any) {
  if (cliMsg?.type !== 'system' || cliMsg.subtype !== 'init') return
  if (typeof cliMsg.cwd === 'string' && cliMsg.cwd.trim()) {
    conversationService.updateSessionWorkDir(sessionId, cliMsg.cwd)
    void migrationMaintenance.track((async () => {
      await sessionService.appendSessionMetadata(sessionId, {
        workDir: cliMsg.cwd,
      })
      await sessionService.deletePlaceholderSessionFiles(sessionId, cliMsg.cwd)
    })())
  }
  if (cliMsg.slash_commands && Array.isArray(cliMsg.slash_commands)) {
    updateSessionSlashCommands(sessionId, cliMsg.slash_commands, { notifyClient: false })
  }
}




function isDuplicateOfLastApiError(
  lastApiError: SessionStreamState['lastApiError'],
  resultMessage: string,
): boolean {
  if (!lastApiError?.message) return false
  if (resultMessage === lastApiError.message) return true
  return (
    resultMessage.includes(lastApiError.message) &&
    /CLI (?:process exited unexpectedly|exited during startup)/i.test(resultMessage)
  )
}


function bindPrewarmMetadataCapture(sessionId: string) {
  for (const msg of conversationService.getRecentSdkMessages(sessionId)) {
    cacheSessionInitMetadata(sessionId, msg)
  }
  if (!conversationService.hasSession(sessionId)) return

  conversationService.clearOutputCallbacks(sessionId)
  conversationService.onOutput(sessionId, (cliMsg) => {
    cacheSessionInitMetadata(sessionId, cliMsg)
  })
}

async function resolveSessionWorkDir(sessionId: string, fallback = os.homedir()): Promise<string> {
  let workDir = fallback
  try {
    const resolved = await sessionService.getSessionWorkDir(sessionId)
    if (resolved) workDir = resolved
    console.log(
      `[WS] resolveSessionWorkDir: sessionId=${sessionId}, resolved workDir=${JSON.stringify(
        resolved,
      )}, will spawn CLI with workDir=${workDir}`,
    )
  } catch (resolveErr) {
    console.warn(
      `[WS] resolveSessionWorkDir: failed to resolve workDir for ${sessionId}, using fallback=${workDir}: ${
        resolveErr instanceof Error ? resolveErr.message : String(resolveErr)
      }`,
    )
  }
  return workDir
}

function wrapAntigravityAccountResumeError(
  error: unknown,
  previousAccount: AntigravityAccountInfo | undefined,
): unknown {
  if (!(error instanceof AntigravityError) || error.code !== 'ANTIGRAVITY_RESUME_FAILED') {
    return error
  }
  const prevLabel = formatAntigravityAccountLabel(previousAccount)
  const nextLabel = formatAntigravityAccountLabel(readLocalAntigravityAuthSnapshot().account)
  const switchDetail = prevLabel && nextLabel && prevLabel !== nextLabel
    ? ` (${prevLabel} → ${nextLabel})`
    : nextLabel
      ? ` (${nextLabel})`
      : prevLabel
        ? ` (was ${prevLabel})`
        : ''
  return new AntigravityError(
    'ANTIGRAVITY_RESUME_FAILED',
    `Antigravity account changed${switchDetail}, and this session could not be resumed under the new account. Start a new chat to continue with the new account.`,
  )
}

function notifyAntigravityAccountReconnected(
  sessionId: string,
  previousAccount: AntigravityAccountInfo | undefined,
  previousAuthKey: string | undefined,
): void {
  const currentAccount = conversationService.getAntigravitySessionAccount(sessionId)
  const currentAuthKey = conversationService.getAntigravitySessionAuthKey(sessionId)
  const previousLabel = formatAntigravityAccountLabel(previousAccount)
  const currentLabel = formatAntigravityAccountLabel(currentAccount)
  const identityChanged =
    (previousAuthKey !== undefined && currentAuthKey !== undefined && previousAuthKey !== currentAuthKey) ||
    previousLabel !== currentLabel
  if (!identityChanged) return

  const message = previousLabel && currentLabel && previousLabel !== currentLabel
    ? `Antigravity account switched (${previousLabel} → ${currentLabel}). Reconnected this session.`
    : currentLabel
      ? `Reconnected this Antigravity session to ${currentLabel}.`
      : 'Reconnected this Antigravity session to the updated Antigravity account.'

  sendToSession(sessionId, {
    type: 'system_notification',
    subtype: 'antigravity_account_switched',
    message,
    data: {
      ...(previousLabel ? { previousAccount: previousLabel } : {}),
      ...(currentLabel ? { currentAccount: currentLabel } : {}),
    },
  })
}

async function ensureCliSessionStarted(
  ws: SessionConnection,
  sessionId: string,
  reason: 'user_message' | 'prewarm_session',
): Promise<void> {
  // Wait before registering startup; a transition may itself await an existing
  // startup. Registering a startup that waits on that transition would deadlock.
  while (runtimeTransitionPromises.has(sessionId) || sessionStartupPromises.has(sessionId)) {
    const pendingTransition = runtimeTransitionPromises.get(sessionId)
    if (pendingTransition) {
      await pendingTransition
      continue
    }
    const pendingStartup = sessionStartupPromises.get(sessionId)
    if (pendingStartup) {
      await pendingStartup
    }
  }

  if (conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID) {
    await conversationService.waitForAntigravityCancellation(sessionId)
    // 如果下一条先等到了取消边界，主动应用尚未排队的模型选择与权限重启。
    if (!conversationService.isAntigravityResponding(sessionId) && !runtimeTransitionPromises.has(sessionId)) {
      applyDeferredRuntimeRestartAfterActiveTurn(ws, sessionId)
      applyDeferredPermissionModeAfterActiveTurn(ws, sessionId)
    }
    while (runtimeTransitionPromises.has(sessionId) || sessionStartupPromises.has(sessionId)) {
      const pendingTransition = runtimeTransitionPromises.get(sessionId)
      if (pendingTransition) {
        await pendingTransition
        continue
      }
      const pendingStartup = sessionStartupPromises.get(sessionId)
      if (pendingStartup) {
        await pendingStartup
      }
    }
  }

  const needsCapabilityRestart =
    reason === 'user_message' &&
    conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID &&
    !conversationService.isAntigravityResponding(sessionId) &&
    conversationService.needsAntigravityCapabilityRestart(sessionId)

  const needsAccountRestart =
    reason === 'user_message' &&
    conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID &&
    !conversationService.isAntigravityResponding(sessionId) &&
    conversationService.needsAntigravityAccountRestart(sessionId)

  if (conversationService.hasSession(sessionId) && !needsCapabilityRestart && !needsAccountRestart) return

  const previousAntigravityAccount = needsAccountRestart
    ? conversationService.getAntigravitySessionAccount(sessionId)
    : undefined
  const previousAntigravityAuthKey = needsAccountRestart
    ? conversationService.getAntigravitySessionAuthKey(sessionId)
    : undefined

  const startupRuntimeVersion = runtimeOverrideVersions.get(sessionId) ?? 0
  sessionStartupRuntimeVersions.set(sessionId, startupRuntimeVersion)

  const startup = (async () => {
    if (needsCapabilityRestart || needsAccountRestart) {
      await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
    }
    const workDir = await resolveSessionWorkDir(sessionId)
    lastResolvedStartupWorkDirs.set(sessionId, workDir)
    const runtimeSettings = await getRuntimeSettings(sessionId)
    const startupSettings = reason === 'prewarm_session'
      ? { ...runtimeSettings, resumeInterruptedTurn: false }
      : runtimeSettings
    const sdkUrl = buildSdkWebSocketUrl(ws, sessionId)
    await sendRepositoryStartupStatus(ws, sessionId, reason)
    console.log(`[WS] Starting CLI for ${sessionId} due to ${reason}`)
    try {
      await conversationService.startSession(sessionId, workDir, sdkUrl, startupSettings)
    } catch (error) {
      throw needsAccountRestart ? wrapAntigravityAccountResumeError(error, previousAntigravityAccount) : error
    }
    if (needsAccountRestart) {
      notifyAntigravityAccountReconnected(sessionId, previousAntigravityAccount, previousAntigravityAuthKey)
    }
    const initMessage = conversationService.getSessionInitMessage(sessionId)
    if (typeof initMessage?.cwd === 'string' && initMessage.cwd.trim()) {
      sendToSession(sessionId, {
        type: 'system_notification',
        subtype: 'init',
        message: `Model: ${initMessage.model || 'unknown'}`,
        data: {
          model: initMessage.model,
          cwd: initMessage.cwd,
        },
      })
    }
    if (initMessage?.slash_commands && Array.isArray(initMessage.slash_commands) && initMessage.slash_commands.length > 0) {
      updateSessionSlashCommands(sessionId, initMessage.slash_commands)
    }
    bindSessionTurnObserver(sessionId)
    runtimeExitStoppedSessions.delete(sessionId)
    runtimeExitFailedSessions.delete(sessionId)
  })()

  sessionStartupPromises.set(sessionId, startup)
  try {
    await startup
  } finally {
    if (sessionStartupPromises.get(sessionId) === startup) {
      sessionStartupPromises.delete(sessionId)
      sessionStartupRuntimeVersions.delete(sessionId)
    }
  }
}

export async function ensureCliSessionStartedForControl(
  sessionId: string,
  requestUrl: URL,
): Promise<void> {
  while (runtimeTransitionPromises.has(sessionId)) {
    await runtimeTransitionPromises.get(sessionId)
  }

  const pendingStartup = sessionStartupPromises.get(sessionId)
  if (pendingStartup) {
    await pendingStartup
    return
  }

  const needsAccountRestart =
    conversationService.getSessionRuntimeSelection(sessionId)?.providerId === ANTIGRAVITY_PROVIDER_ID &&
    !conversationService.isAntigravityResponding(sessionId) &&
    conversationService.needsAntigravityAccountRestart(sessionId)

  if (conversationService.hasSession(sessionId) && !needsAccountRestart) return

  const previousAntigravityAccount = needsAccountRestart
    ? conversationService.getAntigravitySessionAccount(sessionId)
    : undefined
  const previousAntigravityAuthKey = needsAccountRestart
    ? conversationService.getAntigravitySessionAuthKey(sessionId)
    : undefined

  const startupRuntimeVersion = runtimeOverrideVersions.get(sessionId) ?? 0
  sessionStartupRuntimeVersions.set(sessionId, startupRuntimeVersion)

  const startup = (async () => {
    if (needsAccountRestart) {
      await conversationService.stopSessionAndWait(sessionId, undefined, { requireExit: true })
    }
    const workDir = await resolveSessionWorkDir(sessionId)
    lastResolvedStartupWorkDirs.set(sessionId, workDir)
    const runtimeSettings = await getRuntimeSettings(sessionId)
    // A control request can arrive through the paired-phone listener, whose
    // host the CLI cannot connect back to (/sdk needs a local, unpaired
    // socket). A client watching this session already knows the local endpoint.
    const watcher = activeSessions.get(sessionId)?.values().next().value as SessionConnection | undefined
    let sdkUrl: URL
    if (watcher) {
      sdkUrl = new URL(buildSdkWebSocketUrl(watcher, sessionId))
    } else {
      const protocol = requestUrl.protocol === 'https:' ? 'wss:' : 'ws:'
      const authority = requestUrl.hostname === '0.0.0.0'
        ? `127.0.0.1${requestUrl.port ? `:${requestUrl.port}` : ''}`
        : requestUrl.host
      sdkUrl = new URL(
        `${protocol}//${authority}/sdk/${encodeURIComponent(sessionId)}`,
      )
      sdkUrl.searchParams.set('token', crypto.randomUUID())
    }

    console.log(`[WS] Starting CLI for ${sessionId} due to agent_message`)
    try {
      await conversationService.startSession(
        sessionId,
        workDir,
        sdkUrl.toString(),
        { ...runtimeSettings, resumeInterruptedTurn: false },
      )
    } catch (error) {
      throw needsAccountRestart ? wrapAntigravityAccountResumeError(error, previousAntigravityAccount) : error
    }
    if (needsAccountRestart) {
      notifyAntigravityAccountReconnected(sessionId, previousAntigravityAccount, previousAntigravityAuthKey)
    }
    const initMessage = conversationService.getSessionInitMessage(sessionId)
    if (typeof initMessage?.cwd === 'string' && initMessage.cwd.trim()) {
      sendToSession(sessionId, {
        type: 'system_notification',
        subtype: 'init',
        message: `Model: ${initMessage.model || 'unknown'}`,
        data: {
          model: initMessage.model,
          cwd: initMessage.cwd,
        },
      })
    }
    bindSessionTurnObserver(sessionId)
    // Clients may already be watching a cold session. Attach them before
    // resuming workers, whose tool permission requests arrive on the lead.
    bindAllClientSessionOutputs(sessionId)
    runtimeExitStoppedSessions.delete(sessionId)
    runtimeExitFailedSessions.delete(sessionId)
  })()

  sessionStartupPromises.set(sessionId, startup)
  try {
    await startup
  } finally {
    if (sessionStartupPromises.get(sessionId) === startup) {
      sessionStartupPromises.delete(sessionId)
      sessionStartupRuntimeVersions.delete(sessionId)
    }
  }
}

export function translateCliMessage(cliMsg: any, sessionId: string): ServerMessage[] {
  if (isAgentRunMessageFrame(cliMsg)) {
    return translateAgentRunMessage(cliMsg, sessionId)
  }
  const streamState = getStreamState(sessionId)
  switch (cliMsg.type) {
    case 'assistant': {
      if (cliMsg.error || cliMsg.isApiErrorMessage) {
        // If the user requested stop, suppress API errors caused by the
        // stream being interrupted (e.g. "Stream ended without receiving
        // any events"). The result message handler also checks this flag,
        // but the assistant error arrives first and would leak to the UI.
        if (sessionStopRequested.has(sessionId)) {
          return []
        }
        const message = extractAssistantText(cliMsg) || cliMsg.error || 'Unknown API error'
        const fallbackCode = typeof cliMsg.error === 'string' ? cliMsg.error : 'API_ERROR'
        const code = classifyRuntimeErrorCode(message, fallbackCode)
        streamState.lastApiError = { message, code }
        return [{
          type: 'error',
          message,
          code,
          ...(typeof cliMsg.uuid === 'string' && cliMsg.uuid.trim()
            ? { transcriptMessageId: cliMsg.uuid }
            : {}),
          ...(typeof cliMsg.businessErrorCode === 'string'
            ? { businessErrorCode: cliMsg.businessErrorCode }
            : {}),
        }]
      }

      // Raw stream events and the buffered assistant carry the same message ID.
      // Deduplicate that exact API message rather than the whole session or
      // parent Agent lifetime, where unrelated subagent progress can interleave.
      if (cliMsg.message?.content && Array.isArray(cliMsg.message.content)) {
        const messages: ServerMessage[] = []
        const parentToolUseId = cliParentToolUseId(cliMsg)
        const streamScope = cliStreamScope(cliMsg)
        const messageId = typeof cliMsg.message.id === 'string'
          ? cliMsg.message.id
          : undefined
        const receivedMatchingStream = messageId
          ? streamState.streamedAssistantMessageIds.has(messageId)
          : streamState.unidentifiedStreamScopes.delete(streamScope)
        if (messageId) streamState.unidentifiedStreamScopes.delete(streamScope)
        if (
          messageId &&
          streamState.activeMessageIdsByScope.get(streamScope) === messageId
        ) {
          streamState.activeMessageIdsByScope.delete(streamScope)
        }

        for (const block of cliMsg.message.content) {
          if (receivedMatchingStream) {
            // Stream events handled most blocks — but any tool_use whose
            // input JSON failed to parse in content_block_stop was deferred.
            // Emit those now with the complete input from the assistant message.
            const pendingKey = block.type === 'tool_use'
              ? pendingToolBlockKey(parentToolUseId, block.id)
              : undefined
            if (pendingKey && streamState.pendingToolBlocks.has(pendingKey)) {
              const pending = streamState.pendingToolBlocks.get(pendingKey)!
              streamState.pendingToolBlocks.delete(pendingKey)
              rememberToolParentUseId(streamState, block.id, pending.parentToolUseId)
              messages.push({
                type: 'tool_use_complete',
                toolName: pending.toolName || block.name,
                toolUseId: scopedToolUseId(pending.parentToolUseId, block.id),
                ...(pending.parentToolUseId ? { originalToolUseId: block.id } : {}),
                input: block.input,
                parentToolUseId: pending.parentToolUseId,
              })
            }
          } else if (block.type === 'tool_use') {
            rememberToolParentUseId(streamState, block.id, parentToolUseId)
            messages.push({
              type: 'tool_use_complete',
              toolName: block.name,
              toolUseId: scopedToolUseId(parentToolUseId, block.id),
              ...(parentToolUseId ? { originalToolUseId: block.id } : {}),
              input: block.input,
              parentToolUseId,
            })
          } else if (!parentToolUseId && block.type === 'thinking' && block.thinking) {
            messages.push({ type: 'thinking', text: block.thinking, complete: true })
          } else if (!parentToolUseId && block.type === 'text' && block.text) {
            messages.push({ type: 'content_start', blockType: 'text' })
            messages.push({ type: 'content_delta', text: block.text })
          }
        }

        return messages
      }
      return []
    }

    case 'user': {
      // Bug #1: 处理 tool_result 消息
      // CLI 发送 type:'user' 消息，其中 content 包含 tool_result 块
      const messages: ServerMessage[] = []

      if (isCompactSummaryMessageContent(cliMsg.message?.content)) {
        messages.push({
          type: 'system_notification',
          subtype: 'compact_summary',
          message: cliMsg.message.content,
          data: {
            isSynthetic: cliMsg.isSynthetic,
          },
        })
      }

      const localCommandOutput = extractLocalCommandOutput(
        cliMsg.message?.content,
      )
      if (localCommandOutput) {
        const pendingLocalCommand = streamState.pendingLocalCommand
        streamState.pendingLocalCommand = undefined
        if (!isCompactLocalCommandOutput(localCommandOutput)) {
          const goalEvent = extractGoalEvent(
            localCommandOutput,
            pendingLocalCommand,
          )
          if (goalEvent) {
            messages.push({
              type: 'system_notification',
              subtype: 'goal_event',
              message: goalEvent.message,
              data: goalEvent,
            })
          } else {
            messages.push({ type: 'content_start', blockType: 'text' })
            messages.push({ type: 'content_delta', text: localCommandOutput })
          }
        }
      }

      if (cliMsg.message?.content && Array.isArray(cliMsg.message.content)) {
        const toolResultBlocks = cliMsg.message.content.filter(
          (block: { type?: unknown }) => block?.type === 'tool_result',
        )
        const singleToolDurationMs =
          toolResultBlocks.length === 1 &&
          typeof cliMsg.durationMs === 'number' &&
          Number.isFinite(cliMsg.durationMs) &&
          cliMsg.durationMs >= 0
            ? cliMsg.durationMs
            : undefined
        for (const block of cliMsg.message.content) {
          if (block.type === 'tool_result') {
            const directParentToolUseId = cliParentToolUseId(cliMsg)
            const parentToolUseId = directParentToolUseId ??
              consumeToolParentUseId(streamState, block.tool_use_id)
            forgetToolParentUseId(
              streamState,
              block.tool_use_id,
              directParentToolUseId,
            )
            messages.push({
              type: 'tool_result',
              toolUseId: scopedToolUseId(parentToolUseId, block.tool_use_id),
              ...(parentToolUseId ? { originalToolUseId: block.tool_use_id } : {}),
              content: normalizeAskUserQuestionToolResult(
                block.content,
                cliMsg.toolUseResult ?? cliMsg.tool_use_result,
                toolResultBlocks.length === 1 ? cliMsg.message.content : undefined,
              ),
              isError: !!block.is_error,
              parentToolUseId,
              ...(singleToolDurationMs !== undefined ? { durationMs: singleToolDurationMs } : {}),
            })
          }
        }
      }

      const scheduledTask = readScheduledTaskMetadata(cliMsg.scheduledTask)
      const replayText = extractReplayUserText(cliMsg)
      if (scheduledTask && replayText) {
        messages.push({ type: 'user_message_replay', content: String(scheduledTaskDisplayText(replayText)), scheduledTask })
      } else if (
        replayText &&
        !isShutdownTeamPrompt(cliMsg.message?.content) &&
        // The server's own team notices to the lead are not the user's words.
        !isTeamLeadNotice(cliMsg.message?.content) &&
        (!cliMsg.isMeta || parseSessionCollaborationEnvelope(replayText))
      ) {
        const collaborationEnvelope = parseSessionCollaborationEnvelope(replayText)
        messages.push(collaborationEnvelope
          ? {
              type: 'user_message_replay',
              content: collaborationEnvelope.text,
              collaboration: { sourceSessionId: collaborationEnvelope.senderSessionId, messageId: collaborationEnvelope.messageId },
            }
          : {
              type: 'user_message_replay',
              ...splitSessionReferenceContext(replayText),
            })
      }

      return messages
    }

    case 'stream_event': {
      const event = cliMsg.event
      if (!event) return []

      switch (event.type) {
        case 'message_start': {
          const scope = cliStreamScope(cliMsg)
          const messageId = typeof event.message?.id === 'string'
            ? event.message.id
            : undefined
          if (messageId) {
            streamState.streamedAssistantMessageIds.add(messageId)
            streamState.activeMessageIdsByScope.set(scope, messageId)
            streamState.unidentifiedStreamScopes.delete(scope)
          } else {
            streamState.unidentifiedStreamScopes.add(scope)
          }
          return [{ type: 'status', state: 'thinking', attemptStart: true }]
        }

        case 'content_block_start': {
          const contentBlock = event.content_block
          if (!contentBlock) return []

          const scope = cliStreamScope(cliMsg)
          if (!streamState.activeMessageIdsByScope.has(scope)) {
            streamState.unidentifiedStreamScopes.add(scope)
          }
          const index = event.index ?? 0
          const blockKey = streamBlockKey(scope, index)
          rememberActiveBlockScope(streamState, index, scope)

          if (contentBlock.type === 'tool_use') {
            const parentToolUseId = cliParentToolUseId(cliMsg) ?? (
              scope === ROOT_STREAM_SCOPE ? undefined : scope
            )
            streamState.activeBlockTypes.set(blockKey, 'tool_use')
            // Track tool info so content_block_stop can emit complete data
            streamState.activeToolBlocks.set(blockKey, {
              toolName: contentBlock.name || '',
              toolUseId: contentBlock.id || '',
              inputJson: '',
              parentToolUseId,
            })
            return [{
              type: 'content_start',
              blockType: 'tool_use',
              toolName: contentBlock.name,
              toolUseId: scopedToolUseId(parentToolUseId, contentBlock.id || ''),
              ...(parentToolUseId ? { originalToolUseId: contentBlock.id } : {}),
              parentToolUseId,
            }]
          }

          if (contentBlock.type === 'thinking' || contentBlock.type === 'redacted_thinking') {
            streamState.activeBlockTypes.set(blockKey, 'thinking')
            return [{ type: 'status', state: 'thinking', verb: 'Thinking' }]
          }

          streamState.activeBlockTypes.set(blockKey, 'text')
          return [{ type: 'content_start', blockType: 'text' }]
        }

        case 'content_block_delta': {
          const delta = event.delta
          if (!delta) return []

          if (delta.type === 'text_delta' && delta.text) {
            return [{ type: 'content_delta', text: delta.text }]
          }
          if (delta.type === 'input_json_delta' && delta.partial_json) {
            // Accumulate tool input JSON
            const index = event.index ?? 0
            const activeBlock = resolveActiveBlockKey(streamState, cliMsg, index)
            const toolBlock = activeBlock
              ? streamState.activeToolBlocks.get(activeBlock.key)
              : undefined
            if (!toolBlock) return []
            toolBlock.inputJson += delta.partial_json
            return [{ type: 'content_delta', toolInput: delta.partial_json }]
          }
          if (delta.type === 'thinking_delta' && delta.thinking) {
            return [{ type: 'thinking', text: delta.thinking }]
          }
          return []
        }

        case 'content_block_stop': {
          const index = event.index ?? 0
          const activeBlock = resolveActiveBlockKey(streamState, cliMsg, index)
          if (!activeBlock) return []
          const blockType = streamState.activeBlockTypes.get(activeBlock.key)
          streamState.activeBlockTypes.delete(activeBlock.key)
          forgetActiveBlockScope(streamState, index, activeBlock.scope)

          if (blockType === 'tool_use') {
            const toolBlock = streamState.activeToolBlocks.get(activeBlock.key)
            streamState.activeToolBlocks.delete(activeBlock.key)
            if (toolBlock) {
              const parentToolUseId =
                cliParentToolUseId(cliMsg) ?? toolBlock.parentToolUseId
              let parsedInput = null
              try { parsedInput = JSON.parse(toolBlock.inputJson) } catch {}

              if (parsedInput !== null) {
                rememberToolParentUseId(streamState, toolBlock.toolUseId, parentToolUseId)
                return [{
                  type: 'tool_use_complete',
                  toolName: toolBlock.toolName,
                  toolUseId: scopedToolUseId(parentToolUseId, toolBlock.toolUseId),
                  ...(parentToolUseId ? { originalToolUseId: toolBlock.toolUseId } : {}),
                  input: parsedInput,
                  parentToolUseId,
                }]
              }

              // JSON parse failed — defer to the assistant message which
              // carries the complete, already-parsed tool input. This is the
              // normal streaming partial-input case, not a fault: keep it at
              // debug so it doesn't surface as a diagnostics warning.
              console.debug(
                `[WS] Tool input JSON parse failed for ${toolBlock.toolName} (${toolBlock.toolUseId}), deferring to assistant message`,
              )
              streamState.pendingToolBlocks.set(
                pendingToolBlockKey(parentToolUseId, toolBlock.toolUseId),
                {
                  toolName: toolBlock.toolName,
                  toolUseId: toolBlock.toolUseId,
                  parentToolUseId,
                },
              )
            }
          }
          return []
        }

        case 'message_stop': {
          // message_stop is handled by the 'result' message
          return []
        }

        case 'message_delta': {
          // message_delta may contain stop_reason or usage updates
          return []
        }

        default:
          return []
      }
    }

    case 'control_request': {
      // 权限请求 — CLI 需要用户授权才能执行工具
      if (cliMsg.request?.subtype === 'can_use_tool') {
        return [{
          type: 'permission_request',
          requestId: cliMsg.request_id,
          toolName: cliMsg.request.tool_name || 'Unknown',
          toolUseId:
            typeof cliMsg.request.tool_use_id === 'string'
              ? cliMsg.request.tool_use_id
              : undefined,
          input: cliMsg.request.input || {},
          description: cliMsg.request.description,
          ...(cliMsg.request.auto_answer_deadline === null || (typeof cliMsg.request.auto_answer_deadline === 'number' && Number.isFinite(cliMsg.request.auto_answer_deadline))
            ? { autoAnswerDeadline: cliMsg.request.auto_answer_deadline } : {}),
          ...(typeof cliMsg.request.display_name === 'string' &&
          cliMsg.request.display_name.trim()
            ? { displayName: cliMsg.request.display_name.trim() }
            : {}),
          ...(typeof cliMsg.request.antigravity_tool_name === 'string' &&
          cliMsg.request.antigravity_tool_name.trim()
            ? { antigravityToolName: cliMsg.request.antigravity_tool_name.trim() }
            : {}),
          ...(typeof cliMsg.request.subagent_name === 'string' &&
          cliMsg.request.subagent_name.trim()
            ? { subagentName: cliMsg.request.subagent_name.trim() }
            : {}),
          ...(typeof cliMsg.request.supports_allow_always === 'boolean'
            ? { supportsAllowAlways: cliMsg.request.supports_allow_always }
            : {}),
          ...(typeof cliMsg.request.allow_always_label === 'string' &&
          cliMsg.request.allow_always_label.trim()
            ? { allowAlwaysLabel: cliMsg.request.allow_always_label.trim() }
            : {}),
        }]
      }
      return []
    }

    case 'control_cancel_request':
      return typeof cliMsg.request_id === 'string'
        ? [{
            type: 'permission_resolved',
            requestId: cliMsg.request_id,
            permissionType: 'tool',
          }]
        : []

    case 'control_response': {
      const requestId = typeof cliMsg.response?.request_id === 'string'
        ? cliMsg.response.request_id
        : typeof cliMsg.request_id === 'string'
          ? cliMsg.request_id
          : null
      if (!requestId) return []
      const behavior = cliMsg.response?.response?.behavior
      return [{
        type: 'permission_resolved',
        requestId,
        permissionType: 'tool',
        ...(behavior === 'allow' || behavior === 'deny'
          ? { allowed: behavior === 'allow' }
          : {}),
      }]
    }

    case 'result': {
      // 对话结果（成功或错误）
      const usage = translateCliUsage(cliMsg.usage)
      const timing = translateCliTiming(cliMsg)
      // Renderer reconnects and consumed human guides cannot recover the root
      // trigger from the last user message. Keep host-owned provenance on the
      // terminal frame, including when admission cleanup runs before forwarding.
      const activeTurn = activeUserTurns.get(sessionId)
      const remembered = scheduledTurnResults.get(cliMsg)
      const scheduledTask = remembered?.sessionId === sessionId
        ? remembered.metadata
        : activeTurn?.scheduledTask
      const completion: ServerMessage = {
        type: 'message_complete', usage,
        ...(timing ? { timing } : {}),
        ...(scheduledTask ? { scheduledTask } : {}),
      }
      // Buffered assistant blocks can arrive as a batch after all raw events
      // for one provider message. Keep deduplication active across the entire
      // batch, then clear it only at the terminal result boundary.
      resetCurrentStreamAttempt(streamState)

      if (cliMsg.is_error) {
        // If the user requested stop, this "error" is just the interrupt
        // result — don't show it as an error in the chat UI.
        // Timing survives an interrupt: the tokens really were generated and paid for,
        // and a cancelled turn is exactly when a client wants to know what it cost.
        if (
          interruptedTurnResultMessages.get(cliMsg) === sessionId ||
          sessionStopRequested.has(sessionId)
        ) {
          return [completion]
        }

        const resultMessage =
          (typeof cliMsg.result === 'string' && cliMsg.result) ||
          (Array.isArray(cliMsg.errors) && cliMsg.errors.length > 0
            ? cliMsg.errors.join('\n')
            : 'Unknown error')
        if (isDuplicateOfLastApiError(streamState.lastApiError, resultMessage)) {
          streamState.lastApiError = undefined
          return [completion]
        }
        // 错误和完成消息都发送
        return [
          {
            type: 'error',
            message: resultMessage,
            code: classifyRuntimeErrorCode(resultMessage, 'CLI_ERROR'),
          },
          completion,
        ]
      }

      streamState.lastApiError = undefined
      return [completion]
    }

    case 'system': {
      // 区分不同的 system 子类型
      const subtype = cliMsg.subtype
      if (subtype === 'api_retry') {
        const apiRetryMessage = toApiRetryServerMessage(cliMsg)
        return apiRetryMessage ? [apiRetryMessage] : []
      }
      if (subtype === 'streaming_fallback') {
        // The next attempt is a new stream or a full non-streaming response;
        // neither should inherit raw-event dedup/tool JSON from the failed one.
        resetCurrentStreamAttempt(streamState)
        return [toStreamingFallbackServerMessage(cliMsg)]
      }
      if (subtype === 'init') {
        // CLI 初始化完成 — 缓存 slash commands 并发送模型信息
        // NOTE: Do NOT send status:idle here — the CLI init fires while
        // processing the first user message, and sending idle would reset
        // the frontend's streaming state prematurely.
        cacheSessionInitMetadata(sessionId, cliMsg)
        const messages: ServerMessage[] = [
          // Send model info as a system notification, not a status change
          {
            type: 'system_notification',
            subtype: 'init',
            message: `Model: ${cliMsg.model || 'unknown'}`,
            data: {
              model: cliMsg.model,
              cwd: cliMsg.cwd,
              ...(cliMsg.fast_mode_state !== undefined ? { fastModeState: cliMsg.fast_mode_state } : {}),
            },
          },
        ]
        // Send slash commands to frontend
        const cmds = sessionSlashCommands.get(sessionId)
        if (cmds && cmds.length > 0) {
          messages.push({
            type: 'system_notification',
            subtype: 'slash_commands',
            data: cmds,
          })
        }
        return messages
      }
      if (subtype === 'fast_mode_status') {
        return [{
          type: 'system_notification',
          subtype: 'fast_mode_status',
          message: typeof cliMsg.message === 'string' ? cliMsg.message : '',
          data: {
            fastModeState: cliMsg.fast_mode_state,
            reason: cliMsg.reason,
            ...(typeof cliMsg.reset_at === 'number' ? { resetAt: cliMsg.reset_at } : {}),
          },
        }]
      }
      if (subtype === 'memory_saved') {
        return [{
          type: 'system_notification',
          subtype: 'memory_saved',
          message: cliMsg.message,
          data: {
            writtenPaths: Array.isArray(cliMsg.writtenPaths) ? cliMsg.writtenPaths : [],
            teamCount: typeof cliMsg.teamCount === 'number' ? cliMsg.teamCount : undefined,
            verb: typeof cliMsg.verb === 'string' ? cliMsg.verb : undefined,
          },
        }]
      }
      if (subtype === 'status') {
        if (cliMsg.status === 'compacting') {
          const outputChars = cliMsg.compact_progress?.output_chars
          return [{
            type: 'status',
            state: 'compacting',
            verb: 'Compacting conversation',
            ...(typeof outputChars === 'number' && Number.isFinite(outputChars)
              ? { compactProgress: { outputChars } }
              : {}),
          }]
        }
        // CLI 在权限模式变化时也会 enqueue 一条 status 事件（status:null +
        // permissionMode），用于把恢复后的真实权限（如 ExitPlanMode 退出 plan、
        // Shift+Tab）广播给前端。它带 status:null 但**不是** thinking 信号，
        // 必须在下面的 null→thinking 兜底之前拦截，否则字段会被丢弃，桌面端
        // 选择器就会一直卡在"计划模式"。
        if (isPermissionMode(cliMsg.permissionMode)) {
          return [{ type: 'permission_mode_changed', mode: cliMsg.permissionMode }]
        }
        if (cliMsg.status === 'waiting_subagent') {
          return [{
            type: 'status',
            state: 'tool_executing',
            verb: typeof cliMsg.verb === 'string' && cliMsg.verb.trim() ? cliMsg.verb.trim() : 'Waiting for subagent',
            flushStream: true,
          }]
        }
        if (cliMsg.status == null) {
          return [{ type: 'status', state: 'thinking', verb: 'Thinking' }]
        }
        return []
      }
      if (subtype === 'hook_started' || subtype === 'hook_response') {
        // Hook 执行中 — 不转发给前端
        return []
      }
      if (subtype === 'local_command' || subtype === 'local_command_output') {
        const localCommand = extractLocalCommand(cliMsg.content ?? cliMsg.message)
        if (localCommand) {
          streamState.pendingLocalCommand = localCommand
          return []
        }

        const localCommandOutput = extractLocalCommandOutput(
          cliMsg.content ?? cliMsg.message,
          { allowUntagged: subtype === 'local_command_output' },
        )
        if (!localCommandOutput) return []
        const goalEvent = extractGoalEvent(
          localCommandOutput,
          streamState.pendingLocalCommand,
        )
        streamState.pendingLocalCommand = undefined
        if (goalEvent) {
          return [{
            type: 'system_notification',
            subtype: 'goal_event',
            message: goalEvent.message,
            data: goalEvent,
          }]
        }
        return [
          { type: 'content_start', blockType: 'text' },
          { type: 'content_delta', text: localCommandOutput },
        ]
      }
      // Bug #7: 处理 task/team system 消息
      if (subtype === 'task_notification') {
        return [{
          type: 'system_notification',
          subtype: 'task_notification',
          message: cliMsg.message || cliMsg.title,
          data: cliMsg,
        }]
      }
      if (subtype === 'task_started') {
        const notification: ServerMessage = {
          type: 'system_notification',
          subtype: 'task_started',
          message: cliMsg.message || cliMsg.description || 'Task started',
          data: cliMsg,
        }
        // AutoDream is detached maintenance work. Keep it visible in Activity,
        // but do not revive the already-completed foreground turn. A late Agent
        // spawned after Stop is also visible until its stop bookend arrives.
        // The same applies to independent non-Agent task lifecycle after Stop:
        // Activity still needs the event, but chat must remain idle.
        if (
          cliMsg.owner_agent_id ||
          cliMsg.task_type === 'dream' ||
          sessionStopRequested.has(sessionId) ||
          agentStopRequestedSessions.has(sessionId) ||
          !hasLiveUserTurnForClient(sessionId)
        ) {
          return [notification]
        }
        return [
          notification,
          {
            type: 'status',
            state: 'tool_executing',
            verb: cliMsg.message || cliMsg.description || 'Task started',
          },
        ]
      }
      if (subtype === 'task_progress') {
        const notification: ServerMessage = {
          type: 'system_notification',
          subtype: 'task_progress',
          message: cliMsg.message || cliMsg.summary || cliMsg.description || 'Task in progress',
          data: cliMsg,
        }
        if (cliMsg.owner_agent_id || !hasLiveUserTurnForClient(sessionId)) return [notification]
        return [
          notification,
          {
            type: 'status',
            state: 'tool_executing',
            verb: cliMsg.message || cliMsg.summary || cliMsg.description || 'Task in progress',
          },
        ]
      }
      if (subtype === 'agent_tool_activity') {
        // Nested Agents belong to their immediate owning run. Their tool
        // cards must not be flattened into the root session transcript.
        if (typeof cliMsg.owner_agent_id === 'string' && cliMsg.owner_agent_id.trim()) {
          return []
        }
        // Tool activity streamed from a background (async) agent. Re-emit as a
        // normal tool_use_complete / tool_result carrying the parent Agent
        // tool_use_id, so the desktop groups it under the agent card exactly
        // like a synchronous subagent (childToolCallsByParent).
        const activity = cliMsg.activity
        const parentToolUseId =
          typeof cliMsg.tool_use_id === 'string' ? cliMsg.tool_use_id : undefined
        if (activity?.kind === 'tool_use') {
          return [{
            type: 'tool_use_complete',
            toolName: activity.tool_name,
            toolUseId: scopedToolUseId(parentToolUseId, activity.tool_use_id),
            originalToolUseId: activity.tool_use_id,
            input: activity.input,
            parentToolUseId,
          }]
        }
        if (activity?.kind === 'tool_result') {
          const activityDurationMs =
            typeof activity.duration_ms === 'number' &&
            Number.isFinite(activity.duration_ms) &&
            activity.duration_ms >= 0
              ? activity.duration_ms
              : undefined
          return [{
            type: 'tool_result',
            toolUseId: scopedToolUseId(parentToolUseId, activity.tool_use_id),
            originalToolUseId: activity.tool_use_id,
            content: activity.content,
            isError: activity.is_error === true,
            parentToolUseId,
            ...(activityDurationMs !== undefined ? { durationMs: activityDurationMs } : {}),
          }]
        }
        return []
      }
      if (subtype === 'session_state_changed') {
        return [{
          type: 'system_notification',
          subtype: 'session_state_changed',
          message: cliMsg.message,
          data: cliMsg,
        }]
      }
      if (subtype === 'compact_boundary') {
        return [{
          type: 'system_notification',
          subtype: 'compact_boundary',
          message: getCompactBoundaryMessage(cliMsg),
          data: cliMsg.compact_metadata ?? cliMsg,
        }]
      }
      // 其他 system 消息
      return []
    }

    case 'prompt_suggestion': {
      const suggestion = typeof cliMsg.suggestion === 'string' ? cliMsg.suggestion.trim() : ''
      return suggestion ? [{ type: 'prompt_suggestion', suggestion }] : []
    }

    default:
      // 未知类型 — 调试输出但不转发
      console.log(`[WS] Unknown CLI message type: ${cliMsg.type}`, JSON.stringify(cliMsg).substring(0, 200))
      return []
  }
}

// ============================================================================
// Helpers
// ============================================================================








function sendMessage(ws: SessionConnection, message: ServerMessage) {
  let outgoing = ws.data.clientKind === 'pet'
    ? toPetServerMessage(message)
    : message
  if (!outgoing) return
  if (outgoing.type === 'computer_use_preview' && !ws.data.livePreview) {
    return
  }
  if (
    outgoing.type === 'browser_use_activity' &&
    ws.data.mediaRefs &&
    !ws.data.livePreview &&
    'screenshotDataUrl' in outgoing.activity
  ) {
    const { screenshotDataUrl: _screenshotDataUrl, ...activity } = outgoing.activity
    outgoing = { ...outgoing, activity }
  }
  if (outgoing.type === 'tool_result' && ws.data.mediaRefs) {
    outgoing = projectLiveToolResult(outgoing, ws.data.sessionId)
  }
  ws.send(JSON.stringify(outgoing))
}

function sendError(ws: SessionConnection, message: string, code: string) {
  sendMessage(ws, { type: 'error', message, code })
}

/**
 * Idle disconnect cleanup delay. A session waiting on a pending permission
 * keeps the long 30-minute window so a transient renderer disconnect does not
 * abort a prompt the user is about to answer. Otherwise we honor the
 * user-configured grace period (issue #764).
 */
function getDisconnectCleanupDelayMs(sessionId: string): number {
  return conversationService.getPendingPermissionRequests(sessionId).length > 0
    ? PENDING_PERMISSION_DISCONNECT_CLEANUP_MS
    : getDisconnectGraceMs()
}

/**
 * Whether a user turn has been registered for this session and not yet settled,
 * INCLUDING the CLI-startup window before messageSent flips true. handleUserMessage
 * registers the turn in its synchronous prefix (activeUserTurns.set), well before
 * the message is actually sent. Checking the registration is not blind to that
 * window, so the prewarm idle timer can neither arm on nor fire against a
 * session a user turn has already claimed — even when a concurrent
 * prewarm_session/user_message flush inverts their ordering.
 */
function hasPendingOrActiveUserTurn(sessionId: string): boolean {
  return activeUserTurns.has(sessionId)
}

function hasLiveUserTurnForClient(sessionId: string): boolean {
  const activeTurn = activeUserTurns.get(sessionId)
  if (activeTurn && !activeTurn.cancelled) return true
  if (sessionStopRequested.has(sessionId) || interruptedSessionChats.has(sessionId)) return false
  if (conversationService.isAntigravityResponding(sessionId)) return true
  return activeCliRuns.has(sessionId) && !cliRunsAwaitingBackgroundTasks.has(sessionId)
}

/**
 * Start the idle grace timer for a disconnected, idle session. If no client
 * reconnects before it fires, the CLI subprocess is stopped.
 */
function scheduleDisconnectCleanup(sessionId: string): void {
  if (migrationMaintenance.isActive) return
  computerUseApprovalService.cancelSession(sessionId)
  // A newer schedule owns the decision a startup-deferred one was waiting on.
  startupDeferredDisconnectCleanups.delete(sessionId)

  const existing = sessionCleanupTimers.get(sessionId)
  if (existing) clearTimeout(existing)

  const cleanupDelayMs = getDisconnectCleanupDelayMs(sessionId)
  const cleanupTimer = setTimeout(() => {
    sessionCleanupTimers.delete(sessionId)
    finishDisconnectCleanup(sessionId, cleanupDelayMs)
  }, cleanupDelayMs)
  sessionCleanupTimers.set(sessionId, cleanupTimer)
}

/**
 * Decide an expired idle grace. A CLI that is still starting — first start or
 * a runtime restart — is not registered with ConversationService yet:
 * stopSession would be a no-op, and runtime cleanup would drop the startup's
 * own bookkeeping, leaving the runtime it is about to spawn with no timer at
 * all (issue #1485). Wait for that startup, then apply the same rules.
 */
function finishDisconnectCleanup(
  sessionId: string,
  cleanupDelayMs: number,
  settledStartup?: Promise<void>,
): void {
  if (migrationMaintenance.isActive || hasActiveClients(sessionId)) return

  const pendingStartup = sessionStartupPromises.get(sessionId) ?? runtimeTransitionPromises.get(sessionId)
  if (pendingStartup && pendingStartup !== settledStartup) {
    const decision = {}
    startupDeferredDisconnectCleanups.set(sessionId, decision)
    console.log(`[WS] Session ${sessionId} idle grace expired while its CLI was starting; deciding once startup settles`)
    const decideAfterStartup = () => {
      if (startupDeferredDisconnectCleanups.get(sessionId) !== decision) return
      startupDeferredDisconnectCleanups.delete(sessionId)
      finishDisconnectCleanup(sessionId, cleanupDelayMs, pendingStartup)
    }
    void pendingStartup.then(decideAfterStartup, decideAfterStartup)
    return
  }

  const permissionBoundExpired = conversationService
    .getPendingPermissionRequests(sessionId).length > 0
  if (
    !permissionBoundExpired &&
    hasActiveSessionWork(sessionId)
  ) {
    console.log(`[WS] Session ${sessionId} became active during its idle grace period; keeping CLI alive`)
    watchTurnCompletionForCleanup(sessionId)
    return
  }

  console.log(`[WS] Session ${sessionId} not reconnected after ${cleanupDelayMs}ms, stopping CLI subprocess`)
  if (permissionBoundExpired) {
    const turn = activeUserTurns.get(sessionId)
    if (turn) {
      turn.cancelled = true
      turn.replacementAfterStop = false
    }
    forceStopSharedRuntimeForAgentCancellation(sessionId)
    void emitAuthoritativeStoppedForActiveAgents(sessionId)
    return
  }
  conversationService.stopSession(sessionId)
  cleanupSessionRuntimeState(sessionId, { preserveRetryableAgentStops: true })
}

function scheduleDisconnectedSessionCleanupIfIdle(sessionId: string): void {
  refreshBackgroundTaskDisconnectCeiling(sessionId)
  if (
    hasActiveClients(sessionId) ||
    hasActiveSessionWork(sessionId)
  ) {
    return
  }

  cancelSessionDisconnectWatcher(sessionId)
  scheduleDisconnectCleanup(sessionId)
  watchTurnCompletionForCleanup(sessionId)
}

/**
 * Keep a session with active foreground/background work alive after the last
 * client leaves, and start the idle grace timer only once all work completes
 * (issue #764). If a client reconnects first, the watcher is torn down.
 */
function watchTurnCompletionForCleanup(sessionId: string): void {
  if (migrationMaintenance.isActive) return
  cancelSessionDisconnectWatcher(sessionId)

  const onComplete = (cliMsg: any) => {
    const cliRunState = trackCliRunState(sessionId, cliMsg)
    const taskLifecycle = trackCliBackgroundTaskLifecycle(sessionId, cliMsg)
    stopLateAgentTaskIfRequested(sessionId, taskLifecycle)
    stopLateNonAgentTaskIfRequested(sessionId, taskLifecycle)
    closeLateNonAgentTaskAfterRuntimeExit(sessionId, taskLifecycle)
    closeStoppedAgentsAfterRuntimeExit(sessionId, cliMsg)
    refreshBackgroundTaskDisconnectCeiling(sessionId)
    if (
      (cliRunState === 'running' || taskLifecycle?.running) &&
      !hasActiveClients(sessionId)
    ) {
      // A pending permission uses a hard 30-minute disconnect bound. A late
      // background task may outlive (or never emit) its terminal notification,
      // so it must not turn that bound into an unbounded watcher. Ordinary idle
      // grace timers are still cancelled while observed work is running.
      if (conversationService.getPendingPermissionRequests(sessionId).length === 0) {
        const cleanupTimer = sessionCleanupTimers.get(sessionId)
        if (cleanupTimer) clearTimeout(cleanupTimer)
        sessionCleanupTimers.delete(sessionId)
        // Arm the hard ceiling for a non-Agent background task that never
        // reports back. Running Agent tasks keep their existing handling: only
        // they can prove their own stop through the Agent finalization path.
        refreshBackgroundTaskDisconnectCeiling(sessionId)
      }
      return
    }
    if (
      cliMsg?.type === 'control_request' &&
      cliMsg.request?.subtype === 'can_use_tool' &&
      !hasActiveClients(sessionId)
    ) {
      // The permission request may arrive after the renderer disconnected.
      // ConversationService records it before notifying this callback, so the
      // cleanup delay resolves to the bounded pending-permission window.
      scheduleDisconnectCleanup(sessionId)
      return
    }

    const foregroundTurnCompleted = cliMsg?.type === 'result'
    const cliRunCompleted = cliRunState === 'idle'
    const backgroundTaskCompleted = taskLifecycle?.running === false
    if (!foregroundTurnCompleted && !cliRunCompleted && !backgroundTaskCompleted) return
    if (hasActiveCliRun(sessionId)) return
    if (hasActiveBackgroundTasks(sessionId) || hasActiveTeamWorkForParent(sessionId)) return
    if (
      !foregroundTurnCompleted &&
      !cliRunCompleted &&
      hasPendingOrActiveUserTurn(sessionId)
    ) return

    cancelSessionDisconnectWatcher(sessionId)
    clearBackgroundTaskDisconnectCeiling(sessionId)
    // All observed work finished while still disconnected — fall back to the
    // bounded idle timer rather than stopping the CLI immediately.
    if (!hasActiveClients(sessionId)) {
      scheduleDisconnectCleanup(sessionId)
    }
  }

  refreshBackgroundTaskDisconnectCeiling(sessionId)
  conversationService.onOutput(sessionId, onComplete)
  sessionDisconnectWatchers.set(sessionId, () => {
    conversationService.removeOutputCallback(sessionId, onComplete)
  })
}

/**
 * Re-arm the disconnect watcher once CLI startup has completed. A client can
 * leave during the startup window, when the user turn is registered but the
 * ConversationService session (and therefore its output callback list) does
 * not exist yet.
 */
function refreshDisconnectedTurnCleanupWatcher(sessionId: string): void {
  if (
    hasActiveClients(sessionId) ||
    !hasActiveSessionWork(sessionId)
  ) return

  const pendingTimer = sessionCleanupTimers.get(sessionId)
  if (pendingTimer) {
    clearTimeout(pendingTimer)
    sessionCleanupTimers.delete(sessionId)
  }
  watchTurnCompletionForCleanup(sessionId)
}

/** Remove any pending active-work completion watcher for a session. */
function cancelSessionDisconnectWatcher(sessionId: string): void {
  const remove = sessionDisconnectWatchers.get(sessionId)
  if (remove) {
    remove()
    sessionDisconnectWatchers.delete(sessionId)
  }
}

/**
 * Arm the hard ceiling for a disconnected session kept alive only by background
 * shell tasks. Idempotent: an already-armed ceiling is left in place so the
 * clock measures from the first observation, not from the latest event.
 */
function isDisconnectedBackgroundOnlySession(sessionId: string): boolean {
  return !migrationMaintenance.isActive &&
    !hasActiveClients(sessionId) &&
    hasTrackedNonAgentTasks(sessionId) &&
    !hasPendingOrActiveUserTurn(sessionId) &&
    // print.ts reports the run as running until its background tasks end; once
    // the root result is in, that run is waiting on them alone.
    (!hasActiveCliRun(sessionId) || cliRunsAwaitingBackgroundTasks.has(sessionId)) &&
    (activeAgentTasks.get(sessionId)?.size ?? 0) === 0 &&
    !hasActiveTeamWorkForParent(sessionId) &&
    conversationService.getPendingPermissionRequests(sessionId).length === 0 &&
    computerUseApprovalService.getPendingRequests(sessionId).length === 0
}

function refreshBackgroundTaskDisconnectCeiling(sessionId: string): void {
  if (isDisconnectedBackgroundOnlySession(sessionId)) {
    armBackgroundTaskDisconnectCeiling(sessionId)
  } else {
    clearBackgroundTaskDisconnectCeiling(sessionId)
  }
}

function armBackgroundTaskDisconnectCeiling(sessionId: string): void {
  if (backgroundTaskCleanupTimers.has(sessionId)) return
  const timer = setTimeout(() => {
    if (backgroundTaskCleanupTimers.get(sessionId) !== timer) return
    backgroundTaskCleanupTimers.delete(sessionId)
    if (!isDisconnectedBackgroundOnlySession(sessionId)) return
    console.log(
      `[WS] Session ${sessionId} kept alive by background tasks for ${BACKGROUND_TASK_DISCONNECT_MAX_MS}ms without a client; stopping CLI subprocess`,
    )
    forceStopSharedRuntimeForAgentCancellation(sessionId)
    void emitAuthoritativeStoppedForActiveAgents(sessionId)
  }, BACKGROUND_TASK_DISCONNECT_MAX_MS)
  backgroundTaskCleanupTimers.set(sessionId, timer)
}

function clearBackgroundTaskDisconnectCeiling(sessionId: string): void {
  const timer = backgroundTaskCleanupTimers.get(sessionId)
  if (timer) {
    clearTimeout(timer)
    backgroundTaskCleanupTimers.delete(sessionId)
  }
}

/**
 * Any tracked task record, Agent or not. Used to decide whether a dead runtime
 * left behind ghost "Running" entries that need a terminal bookend.
 */
function hasTrackedTaskRecords(sessionId: string): boolean {
  return (activeNonAgentTasks.get(sessionId)?.size ?? 0) > 0 ||
    (activeAgentTasks.get(sessionId)?.size ?? 0) > 0
}

/**
 * Non-Agent background shell tasks only (Bash/Dream/workflow). Unlike
 * {@link hasActiveBackgroundTasks}, this never counts an Agent task, whose
 * lifecycle is owned by the Agent finalization path.
 */
function hasTrackedNonAgentTasks(sessionId: string): boolean {
  return [...(activeNonAgentTasks.get(sessionId)?.values() ?? [])]
    .some((task) => !task.localStopConfirmed)
}

function replayPendingPermissionRequests(
  ws: SessionConnection,
  sessionId: string,
): string[] {
  const requests = conversationService.getPendingPermissionRequests(sessionId)
  for (const request of requests) {
    sendMessage(ws, {
      type: 'permission_request',
      requestId: request.requestId,
      toolName: request.toolName,
      ...(request.toolUseId ? { toolUseId: request.toolUseId } : {}),
      input: request.input,
      ...(request.description ? { description: request.description } : {}),
      ...(request.displayName ? { displayName: request.displayName } : {}),
      ...(request.antigravityToolName ? { antigravityToolName: request.antigravityToolName } : {}),
      ...(request.subagentName ? { subagentName: request.subagentName } : {}),
      ...(request.supportsAllowAlways !== undefined ? { supportsAllowAlways: request.supportsAllowAlways } : {}),
      ...(request.allowAlwaysLabel ? { allowAlwaysLabel: request.allowAlwaysLabel } : {}),
      ...(request.autoAnswerDeadline !== undefined ? { autoAnswerDeadline: request.autoAnswerDeadline } : {}),
    })
  }
  return requests.map((request) => request.requestId)
}

function replayPendingComputerUsePermissionRequests(
  ws: SessionConnection,
  sessionId: string,
): string[] {
  const requests = computerUseApprovalService.getPendingRequests(sessionId)
  for (const request of requests) {
    sendMessage(ws, {
      type: 'computer_use_permission_request',
      requestId: request.requestId,
      request,
    })
  }
  return requests.map((request) => request.requestId)
}

function getDesktopSlashCommand(content: string): ReturnType<typeof parseSlashCommand> {
  const parsed = parseSlashCommand(content.trim())
  if (!parsed || parsed.isMcp) return null
  return parsed
}

function getTitleInputForUserMessage(
  content: string,
  command: ReturnType<typeof parseSlashCommand>,
): string | null {
  if (command?.commandName === 'compact') return null
  if (command?.commandName !== 'goal') return content

  const args = command.args.trim()
  if (!args || args === 'clear') return null
  return args
}

export function createCurrentTurnLocalCommandForwarder(
  command: ReturnType<typeof parseSlashCommand>,
): (cliMsg: any) => boolean {
  let awaitingCurrentTurnLocalCommandOutput = false

  return (cliMsg: any) => {
    if (command && isMatchingCurrentTurnLocalCommand(cliMsg, command)) {
      awaitingCurrentTurnLocalCommandOutput = true
      return true
    }
    if (command?.commandName === 'goal' && isLocalCommandOutputMessage(cliMsg)) {
      const output = extractLocalCommandOutput(
        cliMsg.content ?? cliMsg.message,
        { allowUntagged: cliMsg.subtype === 'local_command_output' },
      )
      if (output && looksLikeGoalCommandOutput(output)) {
        awaitingCurrentTurnLocalCommandOutput = false
        return true
      }
    }
    if (
      awaitingCurrentTurnLocalCommandOutput &&
      isLocalCommandOutputMessage(cliMsg)
    ) {
      awaitingCurrentTurnLocalCommandOutput = false
      return true
    }
    return false
  }
}

function isMatchingCurrentTurnLocalCommand(
  cliMsg: any,
  command: NonNullable<ReturnType<typeof parseSlashCommand>>,
): boolean {
  if (cliMsg?.type !== 'system' || cliMsg?.subtype !== 'local_command') {
    return false
  }
  const localCommand = extractLocalCommand(cliMsg.content ?? cliMsg.message)
  if (!localCommand) return false
  return (
    localCommand.name === command.commandName &&
    localCommand.args.trim() === command.args.trim()
  )
}

function isLocalCommandOutputMessage(cliMsg: any): boolean {
  if (
    cliMsg?.type !== 'system' ||
    (cliMsg?.subtype !== 'local_command' &&
      cliMsg?.subtype !== 'local_command_output')
  ) {
    return false
  }
  return extractLocalCommandOutput(
    cliMsg.content ?? cliMsg.message,
    { allowUntagged: cliMsg.subtype === 'local_command_output' },
  ) !== null
}












function addActiveClient(
  sessionId: string,
  ws: SessionConnection,
): void {
  let clients = activeSessions.get(sessionId)
  if (!clients) {
    clients = new Set()
    activeSessions.set(sessionId, clients)
  }
  clients.add(ws)
  syncPromptSuggestionClient(sessionId)
}

function removeActiveClient(
  sessionId: string,
  ws: SessionConnection,
): boolean {
  const clients = activeSessions.get(sessionId)
  if (!clients?.has(ws)) return false
  clients.delete(ws)
  if (clients.size === 0) {
    activeSessions.delete(sessionId)
  }
  syncPromptSuggestionClient(sessionId)
  return true
}

function syncPromptSuggestionClient(sessionId: string): void {
  const clients = activeSessions.get(sessionId)
  const present = clients ? [...clients].some((client) => client.data.promptSuggestions === true) : false
  conversationService.setPromptSuggestionClientPresent(sessionId, present)
}

function hasActiveClients(sessionId: string): boolean {
  return (activeSessions.get(sessionId)?.size ?? 0) > 0
}

function removeClientOutputCallback(ws: SessionConnection): void {
  const entry = clientOutputCallbacks.get(ws)
  if (!entry) return
  conversationService.removeOutputCallback(entry.sessionId, entry.callback)
  clientOutputCallbacks.delete(ws)
}


function boundTaskNotificationPersistence(
  persistence: Promise<void>,
  timeoutMs: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out saving task notification after ${timeoutMs}ms`))
    }, timeoutMs)
    if (typeof timer === 'object') timer.unref?.()

    persistence.then(
      () => {
        clearTimeout(timer)
        resolve()
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

function persistCliTaskNotification(
  sessionId: string,
  cliMsg: any,
  options?: { propagateFailure?: boolean; timeoutMs?: number },
): Promise<void> | null {
  const notification = normalizeCliTaskNotification(cliMsg)
  if (!notification) return null

  let sessionWrites = taskNotificationPersistence.get(sessionId)
  if (!sessionWrites) {
    sessionWrites = new Map()
    taskNotificationPersistence.set(sessionId, sessionWrites)
  }
  const eventKey = typeof cliMsg.uuid === 'string' && cliMsg.uuid
    ? cliMsg.uuid
    : JSON.stringify(notification)
  const existing = sessionWrites.get(eventKey)
  if (existing) return existing

  const persistence = sessionService.appendSessionTaskNotification(sessionId, notification)
  const boundedPersistence = options?.timeoutMs === undefined
    ? persistence
    : boundTaskNotificationPersistence(persistence, options.timeoutMs)
  const write = boundedPersistence
    .catch((error) => {
      sessionWrites?.delete(eventKey)
      console.warn(
        `[WS] Failed to persist task notification for ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      if (options?.propagateFailure) throw error
    })
  sessionWrites.set(eventKey, write)
  return write
}

export const __persistCliTaskNotificationForTests = persistCliTaskNotification

function persistThenForwardCliMessage(
  sessionId: string,
  cliMsg: any,
  forward: () => void,
): void {
  const persistence = persistCliTaskNotification(sessionId, cliMsg)
  if (!persistence) {
    forward()
    return
  }

  void persistence
    .then(forward)
    .catch((error) => {
      console.warn(
        `[WS] Failed to forward persisted task notification for ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    })
}

function forwardCliMessageToClient(
  sessionId: string,
  ws: SessionConnection,
  cliMsg: any,
): void {
  handleCliPermissionModeBroadcast(sessionId, cliMsg)
  const serverMsgs = translateCliMessage(cliMsg, sessionId)
  for (const msg of serverMsgs) sendMessage(ws, msg)
  // Completing the leader turn clears renderer prompts; independent workers
  // may still be awaiting an answer, so restore them after that boundary.
  if (serverMsgs.some(msg => msg.type === 'message_complete')) replayPendingPermissionRequests(ws, sessionId)
}

function forwardCliMessageToSessionClients(sessionId: string, cliMsg: any): void {
  const clients = activeSessions.get(sessionId)
  if (!clients || clients.size === 0) return
  handleCliPermissionModeBroadcast(sessionId, cliMsg)
  const serverMsgs = translateCliMessage(cliMsg, sessionId)
  for (const ws of clients) {
    for (const msg of serverMsgs) sendMessage(ws, msg)
    if (serverMsgs.some(msg => msg.type === 'message_complete')) replayPendingPermissionRequests(ws, sessionId)
  }
}

function bindAllClientSessionOutputs(
  sessionId: string,
  options?: {
    shouldForward?: (cliMsg: any) => boolean
  },
): void {
  const clients = activeSessions.get(sessionId)
  if (!clients) return
  for (const ws of clients) {
    bindClientSessionOutput(sessionId, ws, options)
  }
}

function bindClientSessionOutput(
  sessionId: string,
  ws: SessionConnection,
  options?: {
    shouldForward?: (cliMsg: any) => boolean
  },
) {
  if (!conversationService.hasSession(sessionId)) return

  removeClientOutputCallback(ws)

  const callback = (cliMsg: any) => {
    consumeInterruptedTurnResult(sessionId, cliMsg)
    acknowledgeActiveTurnReplay(sessionId, cliMsg)
    const transcriptEpoch = sessionTranscriptEpochs.get(sessionId) ?? 0
    trackCliRunState(sessionId, cliMsg)
    const taskLifecycle = trackCliBackgroundTaskLifecycle(sessionId, cliMsg)
    stopLateAgentTaskIfRequested(sessionId, taskLifecycle)
    stopLateNonAgentTaskIfRequested(sessionId, taskLifecycle)
    closeLateNonAgentTaskAfterRuntimeExit(sessionId, taskLifecycle)
    closeStoppedAgentsAfterRuntimeExit(sessionId, cliMsg)
    if (taskLifecycle?.suppressForward) return
    const replacementAwaitingBoundary =
      activeUserTurns.get(sessionId)?.replacementAfterStop === true
    const stoppedTurnTerminalResult =
      cliMsg?.type === 'result' &&
      (sessionStopRequested.has(sessionId) || interruptedTurnResultMessages.get(cliMsg) === sessionId) &&
      !replacementAwaitingBoundary &&
      !pendingInterruptedTurnResults.has(sessionId)
    if (
      shouldSuppressCliOutputDuringStop(sessionId, cliMsg, taskLifecycle) &&
      !stoppedTurnTerminalResult
    ) {
      // Until the interrupted result and the replacement's own replay establish
      // an ordering boundary, unscoped output may still belong to the old
      // generation. Once that boundary settles, only its terminal result may
      // pass to every renderer. Task lifecycle must pass so Stop can close
      // Agents, and permission resolutions must pass so open prompts can close.
      if (cliMsg?.type === 'system' && cliMsg.subtype === 'init') {
        // A tool may finish changing cwd after Stop. Keep workspace metadata
        // authoritative while the stopped generation's chat output stays fenced.
        cacheSessionInitMetadata(sessionId, cliMsg)
        sendMessage(ws, { type: 'system_notification', subtype: 'init', data: { cwd: cliMsg.cwd } })
      }
      return
    }
    if (options?.shouldForward && !options.shouldForward(cliMsg)) {
      return
    }

    const cliPermissionMode = getCliPermissionModeBroadcast(cliMsg)
    if (
      cliPermissionMode &&
      conversationService.isPermissionModeChangePending(sessionId, cliPermissionMode)
    ) {
      return
    }

    const forward = () => {
      if ((sessionTranscriptEpochs.get(sessionId) ?? 0) !== transcriptEpoch) return
      if (!activeSessions.get(sessionId)?.has(ws)) return
      forwardCliMessageToClient(sessionId, ws, cliMsg)
    }

    persistThenForwardCliMessage(sessionId, cliMsg, forward)
  }

  clientOutputCallbacks.set(ws, { sessionId, callback })
  conversationService.onOutput(sessionId, callback)
}

function hasStoppedTurnBoundary(sessionId: string): boolean {
  return sessionStopRequested.has(sessionId) ||
    activeUserTurns.get(sessionId)?.replacementAfterStop === true
}

function isAgentRunMessageFrame(cliMsg: any): boolean {
  return cliMsg?.type === 'system' && cliMsg.subtype === 'agent_run_message'
}

function isAgentScopedPermissionRequest(cliMsg: any): boolean {
  return cliMsg?.type === 'control_request' &&
    cliMsg.request?.subtype === 'can_use_tool' &&
    typeof cliMsg.request.agent_id === 'string' &&
    cliMsg.request.agent_id.trim().length > 0
}

function canAcceptPermissionRequestDuringStop(sessionId: string, cliMsg: any): boolean {
  if (hasStoppedTurnBoundary(sessionId)) return false
  if (!agentStopRequestedSessions.has(sessionId)) return true
  return !isAgentScopedPermissionRequest(cliMsg)
}

function isGoalClearedCliMessage(cliMsg: any): boolean {
  if (!isLocalCommandOutputMessage(cliMsg)) return false
  const output = extractLocalCommandOutput(
    cliMsg.content ?? cliMsg.message,
    { allowUntagged: cliMsg.subtype === 'local_command_output' },
  )
  if (!output) return false
  const trimmed = output.trim()
  return trimmed === 'Goal cleared.' || trimmed.startsWith('Goal cleared:')
}

function shouldSuppressCliOutputDuringStop(
  sessionId: string,
  cliMsg: any,
  taskLifecycle: CliBackgroundTaskLifecycle | null,
): boolean {
  if (taskLifecycle !== null) return false
  if (isGoalClearedCliMessage(cliMsg)) return false
  // Permission mode broadcasts (e.g. ExitPlanMode restoring prePlanMode right
  // before a cross-provider restart interrupt) are authoritative session state,
  // not stopped-turn foreground chat output.
  if (getCliPermissionModeBroadcast(cliMsg) !== null) return false
  // Team workers have independent SDK tokens and Stop revokes their prompt
  // rights before exit. A newly resumed worker can request approval while the
  // lead's stopped-turn fence is still protecting the lead's own old output.
  if (isAgentScopedPermissionRequest(cliMsg) && conversationService.isLiveTeamWorkerPermission(sessionId, cliMsg)) return false
  if (isAgentRunMessageFrame(cliMsg)) {
    return agentStopRequestedSessions.has(sessionId) && cliMsg.event_kind === 'message'
  }
  if (
    cliMsg?.type === 'control_cancel_request' ||
    cliMsg?.type === 'control_response' ||
    (cliMsg?.type === 'system' && cliMsg.subtype === 'session_state_changed' && cliMsg.state === 'idle')
  ) {
    return false
  }
  if (hasStoppedTurnBoundary(sessionId)) return true
  if (!agentStopRequestedSessions.has(sessionId)) return false
  if (cliMsg?.type === 'control_request') {
    return isAgentScopedPermissionRequest(cliMsg)
  }
  if (cliMsg?.type === 'system' && cliMsg.subtype === 'task_progress') {
    const taskId = typeof cliMsg.task_id === 'string' ? cliMsg.task_id.trim() : ''
    return isAgentTaskType(cliMsg.task_type) ||
      Boolean(taskId && activeAgentTasks.get(sessionId)?.has(taskId))
  }
  return true
}

function getCliPermissionModeBroadcast(cliMsg: any): PermissionMode | null {
  if (
    cliMsg?.type === 'system' &&
    cliMsg.subtype === 'status' &&
    isPermissionMode(cliMsg.permissionMode)
  ) {
    return cliMsg.permissionMode
  }
  return null
}

function handleCliPermissionModeBroadcast(sessionId: string, cliMsg: any): void {
  const mode = getCliPermissionModeBroadcast(cliMsg)
  if (!mode) return

  const lastRecorded =
    conversationService.getPersistedSessionPermissionMode?.(sessionId) ??
    conversationService.getSessionPermissionMode(sessionId)
  if (lastRecorded === mode) return

  if (!conversationService.recordSessionPermissionMode(sessionId, mode)) return
  void migrationMaintenance.track(persistSessionPermissionMode(sessionId, mode)).catch((err) => {
    console.warn(`[WS] Failed to persist CLI permission mode broadcast for ${sessionId}:`, err)
  })
}

type RuntimeSettings = {
  permissionMode?: string
  model?: string
  effort?: string
  openAIFastMode?: boolean
  thinking?: 'disabled'
  providerId?: string | null
}

async function getDefaultOpenAIReasoningEffort(modelId: string): Promise<string> {
  const catalog = await getDesktopOpenAICodexModelCatalog()
  return getOpenAIModelCatalogEntry(modelId, catalog)?.defaultReasoningEffort ?? 'medium'
}

async function getGrokReasoningEfforts(modelId: string): Promise<{
  modelId: string
  defaultEffort?: string
  supportedEfforts: string[]
}> {
  const catalog = await getDesktopGrokModelCatalog()
  const resolvedModelId = resolveGrokModel(modelId)
  const model = catalog.find((entry) => entry.value === resolvedModelId)
  return {
    // A refreshed selection can outlive the in-memory catalog. Only known
    // compatibility aliases may change its ID; another model's metadata must
    // never turn a concrete saved model into the bundled default.
    modelId: resolvedModelId,
    ...(model?.reasoningEffort ? { defaultEffort: model.reasoningEffort } : {}),
    supportedEfforts: model?.supportsReasoningEffort === false
      ? []
      : model?.reasoningEfforts ?? [...MODEL_REASONING_EFFORTS],
  }
}

async function resolveRuntimeEffort(
  providerId: string | null | undefined,
  modelId: string,
  effort: string,
): Promise<{ valid: boolean; effort?: string }> {
  if (isGrokOfficialProviderId(providerId)) {
    const { supportedEfforts } = await getGrokReasoningEfforts(modelId)
    return supportedEfforts.includes(effort)
      ? { valid: true, effort }
      : { valid: false }
  }
  if (providerId === null || providerId === undefined) {
    return VALID_CLAUDE_EFFORT_LEVELS.has(effort)
      ? { valid: true, effort }
      : { valid: false }
  }
  if (isOpenAIOfficialProviderId(providerId)) {
    if (!isOpenAIReasoningEffort(effort)) {
      return { valid: false }
    }

    const catalog = await getDesktopOpenAICodexModelCatalog()
    const model = getOpenAIModelCatalogEntry(modelId, catalog)
    return !model || model.supportedReasoningEfforts.includes(effort)
      ? { valid: true, effort }
      : { valid: false }
  }

  if (!isModelReasoningEffort(effort)) return { valid: false }
  const provider = await providerService.getProvider(providerId).catch(() => null)
  if (!provider) return { valid: false }
  const providerKind = getPresetReasoningProviderKind(provider.presetId)
  const normalizedEffort = normalizeModelReasoningEffort(
    modelId,
    effort,
    provider.apiFormat ?? 'anthropic',
    getModelReasoningCapabilityOverride(
      modelId,
      provider.models,
      getPresetDefaultEnv(provider.presetId),
    ),
    providerKind,
  )
  if (providerKind === 'zhipu_standard_api' && !normalizedEffort) {
    return { valid: false }
  }
  return {
    valid: true,
    ...(normalizedEffort ? { effort: normalizedEffort } : {}),
  }
}

async function normalizeSavedProviderRuntimeEffort(
  providerId: string,
  modelId: string,
  effort: string | undefined,
): Promise<string | undefined> {
  const provider = await providerService.getProvider(providerId).catch(() => null)
  if (!provider) return effort

  const apiFormat = provider.apiFormat ?? 'anthropic'
  const capabilitiesOverride = getModelReasoningCapabilityOverride(
    modelId,
    provider.models,
    getPresetDefaultEnv(provider.presetId),
  )
  const providerKind = getPresetReasoningProviderKind(provider.presetId)
  const profile = resolveModelReasoningProfile(
    modelId,
    apiFormat,
    capabilitiesOverride,
    providerKind,
  )
  const normalizedEffort = effort && isModelReasoningEffort(effort)
    ? normalizeModelReasoningEffort(
      modelId,
      effort,
      apiFormat,
      capabilitiesOverride,
      providerKind,
    )
    : undefined
  return normalizedEffort ?? profile?.defaultReasoningEffort ?? effort
}

function isKnownRuntimeProviderId(
  providerId: string,
  providers: Array<{ id: string }>,
): boolean {
  return (
    isOpenAIOfficialProviderId(providerId) ||
    isGrokOfficialProviderId(providerId) ||
    isDeepSeekAccountProviderId(providerId) ||
    providers.some((provider) => provider.id === providerId)
  )
}

export async function getRuntimeSettings(sessionId?: string): Promise<RuntimeSettings> {
  const launchInfo = sessionId
    ? await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
    : null
  const sessionPermissionMode = sessionId
    ? launchInfo?.permissionMode ?? await getSessionPermissionMode(sessionId)
    : undefined
  const persistedRuntimeOverride =
    launchInfo?.runtimeModelId || launchInfo?.runtimeProviderId === ANTIGRAVITY_PROVIDER_ID
      ? {
          providerId: launchInfo.runtimeProviderId ?? null,
          modelId: launchInfo.runtimeModelId ?? ANTIGRAVITY_DEFAULT_MODEL,
          ...(launchInfo.effortLevel ? { effort: launchInfo.effortLevel } : {}),
          openAIFastMode: launchInfo.openAIFastMode === true,
        }
      : undefined
  const runtimeOverride = sessionId
    ? runtimeOverrides.get(sessionId) ?? persistedRuntimeOverride
    : undefined
  if (runtimeOverride) {
    if (runtimeOverride.providerId === ANTIGRAVITY_PROVIDER_ID) {
      return {
        model: runtimeOverride.modelId,
        providerId: ANTIGRAVITY_PROVIDER_ID,
        ...(runtimeOverride.effort ? { effort: runtimeOverride.effort } : {}),
        permissionMode: sessionPermissionMode ?? 'default',
      }
    }
    if (sessionId && strictCollaborationRuntimeSessions.has(sessionId)) {
      await resolveSessionRuntime({}, { providerId: runtimeOverride.providerId, modelId: runtimeOverride.modelId,
        ...(runtimeOverride.effort ? { effortLevel: runtimeOverride.effort } : {}),
        ...(runtimeOverride.openAIFastMode !== undefined ? { openAIFastMode: runtimeOverride.openAIFastMode } : {}),
      })
    }
    if (typeof runtimeOverride.providerId === 'string') {
      const { providers } = await providerService.listProviders()
      const providerExists = isKnownRuntimeProviderId(runtimeOverride.providerId, providers)
      if (!providerExists) {
        if (sessionId && strictCollaborationRuntimeSessions.has(sessionId)) throw ApiError.conflict('The selected collaboration provider is unavailable; choose another model')
        console.warn(
          `[WS] Ignoring stale runtime provider id for ${sessionId}: ${runtimeOverride.providerId}`,
        )
        runtimeOverrides.delete(sessionId!)
        const defaults = await getDefaultRuntimeSettings()
        return {
          ...defaults,
          model: await resolveDefaultRuntimeModel(defaults),
          permissionMode: sessionPermissionMode ?? defaults.permissionMode,
        }
      }
    }

    const userSettings = await settingsService.getUserSettings()
    const thinking = resolveDesktopThinkingMode(
      userSettings,
      runtimeOverride.providerId,
    )
    let effort = runtimeOverride.effort
    if (isOpenAIOfficialProviderId(runtimeOverride.providerId)) {
      const catalog = await getDesktopOpenAICodexModelCatalog()
      const model = getOpenAIModelCatalogEntry(runtimeOverride.modelId, catalog)
      // Saved selections may outlive a model's supported effort catalog. The
      // explicit WS selection path stays strict; restoration uses its default.
      effort = effort && isOpenAIReasoningEffort(effort) &&
        (!model || model.supportedReasoningEfforts.includes(effort))
        ? effort
        : model?.defaultReasoningEffort ?? 'medium'
    } else if (isGrokOfficialProviderId(runtimeOverride.providerId)) {
      const grokEffort = await getGrokReasoningEfforts(runtimeOverride.modelId)
      if (sessionId && strictCollaborationRuntimeSessions.has(sessionId) && grokEffort.modelId !== runtimeOverride.modelId) throw ApiError.conflict('The selected collaboration model is unavailable; choose another model')
      runtimeOverride.modelId = grokEffort.modelId
      effort = effort && grokEffort.supportedEfforts.includes(effort)
        ? effort
        : grokEffort.defaultEffort
    } else if (typeof runtimeOverride.providerId === 'string') {
      effort = await normalizeSavedProviderRuntimeEffort(
        runtimeOverride.providerId,
        runtimeOverride.modelId,
        effort,
      )
    } else if (runtimeOverride.providerId === null) {
      runtimeOverride.modelId = await resolveClaudeOfficialRuntimeModel(
        runtimeOverride.modelId,
      ) ?? runtimeOverride.modelId
    }

    return {
      permissionMode: sessionPermissionMode ?? await settingsService.getPermissionMode().catch(() => undefined),
      model: runtimeOverride.modelId,
      effort,
      thinking,
      providerId: runtimeOverride.providerId,
      openAIFastMode: isOpenAIOfficialProviderId(runtimeOverride.providerId) && runtimeOverride.openAIFastMode === true,
    }
  }

  if (sessionId && strictCollaborationRuntimeSessions.has(sessionId)) {
    const { activeId } = await providerService.listProviders()
    await resolveSessionRuntime({ providerId: activeId }, { providerId: activeId, modelId: 'default' })
  }
  const defaults = await getDefaultRuntimeSettings()
  return {
    ...defaults,
    permissionMode: sessionPermissionMode ?? defaults.permissionMode,
    effort: launchInfo?.effortLevel ?? defaults.effort,
  }
}

async function getSessionPermissionMode(sessionId: string): Promise<string | undefined> {
  const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
  return launchInfo?.permissionMode
}

async function resolveDefaultRuntimeModel(runtime: RuntimeSettings): Promise<string> {
  if (runtime.model) return runtime.model
  if (runtime.providerId) {
    return (await providerService.getProviderRuntimeEnv(runtime.providerId)).ANTHROPIC_MODEL
  }
  return (await providerService.getOfficialProviderModels('claude-official')).main
}

async function getDefaultRuntimeSettings(): Promise<RuntimeSettings> {
  // Check if a custom provider is active
  const { providers, activeId } = await providerService.listProviders()
  let resolvedActiveId = activeId
  if (activeId && !isKnownRuntimeProviderId(activeId, providers)) {
    console.warn(`[WS] Active provider id is stale, falling back to official provider: ${activeId}`)
    resolvedActiveId = null
    await providerService.activateOfficial()
  }

  const userSettings = await settingsService.getUserSettings()
  const providerSettings = resolvedActiveId
    ? await providerService.getManagedSettings()
    : undefined
  const activeProvider = resolvedActiveId
    ? providers.find((provider) => provider.id === resolvedActiveId)
    : undefined
  const managedModel = resolvedActiveId && providerSettings
    ? resolveManagedSettingsModelForActiveProvider(providerSettings, resolvedActiveId, activeProvider)
    : undefined
  const modelContext = resolvedActiveId
    ? managedModel?.modelContext
    : (typeof userSettings.modelContext === 'string' && userSettings.modelContext.trim()
      ? userSettings.modelContext
      : undefined)
  let effort: string | undefined =
    resolveConfiguredEffortSetting(userSettings, {
      allowAntMaxEffortLevel: process.env.USER_TYPE === 'ant',
    }) ??
    (typeof userSettings.effort === 'string' && userSettings.effort.trim()
      ? userSettings.effort
      : undefined)
  const thinking = resolveDesktopThinkingMode(userSettings, resolvedActiveId)

  let model: string | undefined
  if (resolvedActiveId) {
    // Provider is active — only consult provider-managed cc-haha settings when
    // owned by and in sync with the active provider.
    const baseModel = managedModel?.model ?? ''
    if (baseModel) {
      model = baseModel
      if (modelContext) model += `:${modelContext}`
    }
    if (isOpenAIOfficialProviderId(resolvedActiveId)) {
      model = model || OPENAI_DEFAULT_MAIN_MODEL
      effort = await getDefaultOpenAIReasoningEffort(model)
    } else if (isGrokOfficialProviderId(resolvedActiveId)) {
      model = model || GROK_DEFAULT_MAIN_MODEL
      effort = (await getGrokReasoningEfforts(model)).defaultEffort
    } else if (isDeepSeekAccountProviderId(resolvedActiveId)) {
      // Built-in, so absent from the saved list; its models are the preset's.
      model = model || DEEPSEEK_ACCOUNT_PROVIDER.models.main
      effort = await normalizeSavedProviderRuntimeEffort(resolvedActiveId, model, effort)
    } else {
      effort = await normalizeSavedProviderRuntimeEffort(
        resolvedActiveId,
        model ?? activeProvider?.models.main ?? '',
        effort,
      )
    }
  } else {
    // Claude Official is represented by a null provider id. Only a valid
    // desktop-managed Claude OAuth token activates the subscription-aware
    // resolver; API-key/PAYG and original third-party settings keep the old path.
    const baseModel =
      typeof userSettings.model === 'string' && userSettings.model.trim()
        ? userSettings.model
        : undefined
    const claudeOfficialModel = await resolveClaudeOfficialRuntimeModel(baseModel)
    model = claudeOfficialModel
      ?? (baseModel ? (modelContext ? `${baseModel}:${modelContext}` : baseModel) : undefined)
  }

  return {
    permissionMode: await settingsService.getPermissionMode().catch(() => undefined),
    model,
    effort,
    thinking,
    providerId: resolvedActiveId,
  }
}

function resolveDesktopThinkingMode(
  settings: Record<string, unknown>,
  providerId?: string | null,
): 'disabled' | undefined {
  if (isOpenAIOfficialProviderId(providerId)) return undefined
  return settings.alwaysThinkingEnabled === false ? 'disabled' : undefined
}

async function buildSessionStartupDiagnosticMessage(
  sessionId: string,
  cause: string,
): Promise<string> {
  const lines = [
    cause,
    '',
    'Desktop service diagnostics:',
    `- sessionId: ${sessionId}`,
  ]

  try {
    const recentWorkDir = lastResolvedStartupWorkDirs.get(sessionId)
    const workDir =
      recentWorkDir ||
      conversationService.getSessionWorkDir(sessionId) ||
      await sessionService.getSessionWorkDir(sessionId)
    lines.push(`- workDir: ${workDir ?? '(unknown)'}`)
  } catch (err) {
    lines.push(`- workDir: failed to resolve (${err instanceof Error ? err.message : String(err)})`)
  }

  const runtimeOverride = runtimeOverrides.get(sessionId)
  if (runtimeOverride) {
    lines.push(`- runtimeOverride.providerId: ${runtimeOverride.providerId ?? '(official)'}`)
    lines.push(`- runtimeOverride.modelId: ${runtimeOverride.modelId}`)
    lines.push(`- runtimeOverride.effort: ${runtimeOverride.effort ?? '(auto)'}`)
  } else {
    lines.push('- runtimeOverride: (none)')
  }

  try {
    const { providers, activeId } = await providerService.listProviders()
    lines.push(`- activeProviderId: ${activeId ?? '(official)'}`)
    lines.push(`- configuredProviders: ${providers.length}`)
    if (providers.length > 0) {
      lines.push(
        `- providerIndex: ${providers
          .map((provider) => `${provider.name} (${provider.id})`)
          .join(', ')}`,
      )
    }
  } catch (err) {
    lines.push(`- providers: failed to read (${err instanceof Error ? err.message : String(err)})`)
  }

  return lines.join('\n')
}

function enqueueRuntimeTransition(
  sessionId: string,
  transition: () => Promise<void>,
): Promise<void> {
  const previous = runtimeTransitionPromises.get(sessionId) ?? Promise.resolve()
  const next = previous
    .catch(() => {})
    .then(transition)
    .finally(() => {
      if (runtimeTransitionPromises.get(sessionId) === next) {
        runtimeTransitionPromises.delete(sessionId)
      }
    })
  runtimeTransitionPromises.set(sessionId, next)
  return next
}

async function waitForRuntimeTransitionBeforeUserTurn(
  ws: SessionConnection,
  sessionId: string,
): Promise<{ ok: boolean; waited: boolean }> {
  let waited = false
  let pendingRuntimeTransition = runtimeTransitionPromises.get(sessionId)
  while (pendingRuntimeTransition) {
    waited = true
    try {
      await pendingRuntimeTransition
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      void diagnosticsService.recordEvent({
        type: 'runtime_transition_failed',
        severity: 'error',
        sessionId,
        summary: errMsg,
        details: err,
      })
      console.error(`[WS] Runtime transition failed before handling user message for ${sessionId}: ${errMsg}`)
      sendMessage(ws, {
        type: 'error',
        message: `Failed to switch provider/model: ${errMsg}`,
        code: 'CLI_RESTART_FAILED',
      })
      sendMessage(ws, { type: 'status', state: 'idle' })
      failSessionChatActivity(sessionId)
      return { ok: false, waited }
    }

    const nextTransition = runtimeTransitionPromises.get(sessionId)
    pendingRuntimeTransition =
      nextTransition && nextTransition !== pendingRuntimeTransition
        ? nextTransition
        : undefined
  }

  const rejectedConfig = rejectedRuntimeConfigs.get(sessionId)
  if (rejectedConfig) {
    const message = `The message was not sent. ${rejectedConfig} Select a valid model and reasoning effort, then retry.`
    sendMessage(ws, { type: 'error', message, code: 'USER_TURN_FAILED', retryable: true })
    sendMessage(ws, { type: 'status', state: 'idle' })
    failSessionChatActivity(sessionId)
    emitSessionTurnEvent({ type: 'output', sessionId, message: { type: 'result', is_error: true, result: message } })
    return { ok: false, waited }
  }

  return { ok: true, waited }
}

/**
 * Send a message to a specific session's WebSocket (for use by services)
 */
export function sendToSession(sessionId: string, message: ServerMessage): boolean {
  const clients = activeSessions.get(sessionId)
  if (!clients || clients.size === 0) return false
  for (const ws of clients) {
    sendMessage(ws, message)
  }
  return true
}

export function updateSessionSlashCommands(
  sessionId: string,
  commands: unknown[],
  options: { notifyClient?: boolean } = {},
): SessionSlashCommand[] {
  const normalized = commands
    .map(normalizeSessionSlashCommand)
    .filter((command): command is SessionSlashCommand => command !== null)

  sessionSlashCommands.set(sessionId, normalized)

  if (options.notifyClient !== false) {
    sendToSession(sessionId, {
      type: 'system_notification',
      subtype: 'slash_commands',
      data: normalized,
    })
  }

  return normalized
}

conversationService.onSlashCommandsUpdated((sessionId, commands) => {
  updateSessionSlashCommands(sessionId, commands)
})

conversationService.onRuntimeConfigUpdated((sessionId, selection) => {
  // Never overwrite a user's queued deferred runtime switch while a turn is finishing.
  if (deferredRuntimeRestarts.has(sessionId)) return
  const existing = runtimeOverrides.get(sessionId)
  const nextOverride: RuntimeOverride = {
    ...(existing?.requestedConfig ? { requestedConfig: existing.requestedConfig } : {}),
    providerId: selection.providerId,
    modelId: selection.modelId ?? ANTIGRAVITY_DEFAULT_MODEL,
    ...(selection.effortLevel ? { effort: selection.effortLevel } : {}),
  }
  runtimeOverrides.set(sessionId, nextOverride)
  void persistSessionRuntimeConfig(sessionId, nextOverride).catch(() => undefined)
  broadcastAppliedRuntimeConfig(sessionId)
})

conversationService.onSessionTitleUpdated((sessionId, title) => {
  applyAntigravitySessionTitle(sessionId, title)
})

function normalizeSessionSlashCommand(command: unknown): SessionSlashCommand | null {
  if (typeof command === 'string') {
    return command.trim() ? { name: command, description: '' } : null
  }
  if (!command || typeof command !== 'object') return null

  const record = command as {
    name?: unknown
    command?: unknown
    description?: unknown
    argumentHint?: unknown
  }
  const name =
    typeof record.name === 'string'
      ? record.name
      : typeof record.command === 'string'
        ? record.command
        : ''
  if (!name.trim()) return null

  return {
    name,
    description: typeof record.description === 'string' ? record.description : '',
    ...(typeof record.argumentHint === 'string' ? { argumentHint: record.argumentHint } : {}),
  }
}

export function closeSessionConnection(sessionId: string, reason = 'session closed'): boolean {
  const cleanupTimer = sessionCleanupTimers.get(sessionId)
  if (cleanupTimer) {
    clearTimeout(cleanupTimer)
    sessionCleanupTimers.delete(sessionId)
  }
  computerUseApprovalService.cancelSession(sessionId)
  conversationService.clearOutputCallbacks(sessionId)
  cleanupSessionRuntimeState(sessionId)

  const clients = activeSessions.get(sessionId)
  if (!clients || clients.size === 0) return false

  activeSessions.delete(sessionId)
  syncPromptSuggestionClient(sessionId)
  for (const ws of clients) {
    if (activePetClient === ws) activePetClient = null
    clientOutputCallbacks.delete(ws)
    ws.close(1000, reason)
  }
  return true
}

export function getActiveSessionIds(): string[] {
  return Array.from(activeSessions.keys())
}

export function __resetWebSocketHandlerStateForTests(): void {
  for (const sessionId of userAdmissionQueues.keys()) cancelQueuedUserAdmissions(sessionId)
  mobileActivityClock.clear()
  strictCollaborationRuntimeSessions.clear()
  for (const timer of sessionCleanupTimers.values()) clearTimeout(timer)
  for (const timer of backgroundTaskCleanupTimers.values()) clearTimeout(timer)
  for (const timer of prewarmIdleTimers.values()) clearTimeout(timer)
  for (const remove of sessionDisconnectWatchers.values()) remove()
  for (const tasks of activeAgentTasks.values()) {
    for (const task of tasks.values()) clearAgentStopFinalizationRetry(task)
  }
  activeSessions.clear()
  activePetClient = null
  clientOutputCallbacks.clear()
  taskNotificationPersistence.clear()
  antigravityTitleSyncSeq.clear()
  sessionTranscriptEpochs.clear()
  sessionCleanupTimers.clear()
  startupDeferredDisconnectCleanups.clear()
  backgroundTaskCleanupTimers.clear()
  sessionDisconnectWatchers.clear()
  prewarmPendingSessions.clear()
  prewarmedSessions.clear()
  prewarmIdleTimers.clear()
  activeUserTurns.clear()
  activeCliRuns.clear()
  cliRunsAwaitingBackgroundTasks.clear()
  nextCliRunForegroundEpoch = 0
  cliRunForegroundEpochs.clear()
  activeBackgroundTaskIds.clear()
  activeAgentTasks.clear()
  activeNonAgentTasks.clear()
  authoritativeStoppedTaskIds.clear()
  agentStopRequestedSessions.clear()
  nonAgentStopRequestedSessions.clear()
  runtimeExitStoppedSessions.clear()
  runtimeExitFailedSessions.clear()
  pendingInterruptedTurnResults.clear()
  sessionClearInProgress.clear()
  sessionStopRequested.clear()
  terminalSessionChatStates.clear()
  legacyQueuedSessionChats.clear()
  interruptedSessionChats.clear()
  runtimeTransitionPromises.clear()
  sessionStartupPromises.clear()
  for (const [sessionId, callback] of sessionTurnObservers) {
    conversationService.removeOutputCallback(sessionId, callback)
  }
  sessionTurnObservers.clear()
  runtimeOverrides.clear()
  rejectedRuntimeConfigs.clear()
  runtimeOverrideVersions.clear()
  deferredRuntimeRestarts.clear()
  deferredPermissionModes.clear()
  permissionModeRequestSeq.clear()
  resetAuthorizedSessionReferencesForTests()
}

export function __markPrewarmPendingForTests(sessionId: string): void {
  prewarmPendingSessions.add(sessionId)
}

/** Test hook: mark a session as mid-turn so disconnect keeps the CLI alive. */
export function __markActiveTurnForTests(sessionId: string): void {
  beginSessionChatActivity(sessionId)
  activeUserTurns.set(sessionId, { messageSent: true })
}

/**
 * Test hook: register a user turn still in the pre-send (messageSent:false)
 * window — i.e. the CLI-startup window before messageSent becomes true.
 */
export function __registerPendingUserTurnForTests(sessionId: string): void {
  beginSessionChatActivity(sessionId)
  activeUserTurns.set(sessionId, { messageSent: false })
}

/** Test hook: hold user admission in the shared CLI-startup seam. */
export function __registerPendingSessionStartupForTests(
  sessionId: string,
  startup: Promise<void>,
): void {
  sessionStartupPromises.set(sessionId, startup)
  const clearStartup = () => {
    if (sessionStartupPromises.get(sessionId) === startup) {
      sessionStartupPromises.delete(sessionId)
    }
  }
  void startup.then(clearStartup, clearStartup)
}

/** Test hook: put a deterministic barrier ahead of user/clear admission. */
export function __enqueueRuntimeTransitionForTests(
  sessionId: string,
  transition: Promise<void>,
): Promise<void> {
  return enqueueRuntimeTransition(sessionId, () => transition)
}

export function __resolveRuntimeRestartWorkDirForTests(sessionId: string): Promise<string> {
  return resolveRuntimeRestartWorkDir(sessionId)
}

/** Test hook: settle a registered turn through the same CLI-result seam. */
export function __settleActiveTurnForTests(sessionId: string, cliMsg: any): void {
  settleSessionChatActivity(sessionId, cliMsg)
  activeUserTurns.delete(sessionId)
}

/** Test hook: simulate CLI startup completing after the last client left. */
export function __refreshDisconnectedTurnCleanupWatcherForTests(sessionId: string): void {
  refreshDisconnectedTurnCleanupWatcher(sessionId)
}

/** Test hook: arm the prewarm idle timer for a session, as markPrewarmed does. */
export function __markPrewarmedForTests(sessionId: string): void {
  markPrewarmed(sessionId)
}
