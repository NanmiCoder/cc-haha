import { useTaskStore } from '@/stores/taskStore'
import { parseScheduledTaskResult, validScheduledTaskTrigger } from '@/lib/scheduledTask'
import type { ScheduledTaskTrigger } from '@/types/task'
import { isInlineImagePath } from '@/lib/attachmentImages'
import { isSideChatSession } from '@/lib/sideChatSessions'
import { CHAT_HISTORY_CACHE_BYTES, historyCacheBytes } from '../lib/chatHistoryCache'
import { normalizeSessionReferences, splitSessionReferenceContext } from '@/lib/sessionReferences'
import { create } from 'zustand'
import { boundActivityText, CHAT_TERMINAL_ACTIVITY_MAX_PER_SESSION, CHAT_TERMINAL_ACTIVITY_MAX_TOTAL, didBoundActivityEvict } from '../lib/chatHistoryBudget'
import { wsManager } from '../api/websocket'
import { sessionsApi, type SessionHistoryPage } from '../api/sessions'
import { ApiError, ApiResponseParseError } from '../api/client'
import { subagentsApi } from '../api/subagents'
import { useTeamPlanStore } from './teamPlanStore'
import { useTeamStore } from './teamStore'
import { useSessionStore } from './sessionStore'
import { useServerConnectionStore } from './serverConnectionStore'
import { useCLITaskStore, type CLITaskSnapshot } from './cliTaskStore'
import { useWorkflowStore } from './workflowStore'
import { isRuntimeSelectionPending, useSessionRuntimeStore } from './sessionRuntimeStore'
import { useProviderStore } from './providerStore'
import { reconcileRuntimeSelection, resolveActiveProviderRuntimeSelection } from '../lib/runtimeSelection'
import { useSettingsStore } from './settingsStore'
import { useUIStore } from './uiStore'
import { useBrowserUseStore } from './browserUseStore'
import { useLivePreviewPipStore } from './livePreviewPipStore'
import { canUseLivePreviewPip } from '../lib/livePreviewPipCapability'
import { ASK_USER_QUESTION_CLARIFY_MESSAGE } from '../../../src/constants/messages'
import { isModelReasoningEffort } from '../../../src/shared/modelReasoning'
import { OPENAI_OFFICIAL_PROVIDER_ID } from '../constants/openaiOfficialProvider'
import { ANTIGRAVITY_ACP_DEFAULT_MODEL_ID, ANTIGRAVITY_ACP_PROVIDER_ID } from '../constants/antigravityAcp'
import { useTabStore } from './tabStore'
import { randomSpinnerVerb } from '../config/spinnerVerbs'
import { notifyDesktop } from '../lib/desktopNotifications'
import { playCompletionSound } from '../lib/completionSound'
import { createUnreadCompletion, recoveredUnreadCompletion, type UnreadCompletion } from '../lib/unreadCompletion'
import { createAsyncRefreshCoalescer } from '../lib/asyncRefreshCoalescer'
import { deriveSessionTitle, isPlaceholderSessionTitle } from '../lib/sessionTitle'
import { formatBytes } from '../lib/formatBytes'
import { checkUserMessageBudget } from '../lib/userMessageBudget'
import { t } from '../i18n'
import {
  VISUAL_SELECTION_BATCH_PROMPT_HEADER,
  VISUAL_SELECTION_PROMPT_FOOTER,
} from '../lib/selectionComposer'
import { hasRunningBackgroundTasks, hasRunningSubagentTasks } from '../lib/backgroundTasks'
import { AGENT_LIFECYCLE_TYPES } from '../types/team'
import type { ComposerAttachment } from '../lib/composerAttachments'
import type { ComposerMention } from '../lib/composerMentions'
import type { MessageEntry } from '../types/session'
import { stripAgentTeamRequest } from '../lib/agentTeamRequest'
import { stripBrowserUseRequest } from '../lib/browserUseRequest'
import type { PermissionMode } from '../types/settings'
import type { RuntimeSelection } from '../types/runtime'
import type {
  ActiveGoalState,
  AgentTaskNotification,
  ApiRetryState,
  AttachmentRef,
  BackgroundAgentTask,
  BackgroundAgentTaskUsage,
  ChatState,
  ClientMessage,
  CompactProgress,
  ComputerUsePermissionRequest,
  ComputerUsePermissionResponse,
  GoalEventAction,
  MemoryEventFile,
  StreamingFallbackState,
  UIAttachment,
  UIMessage,
  ServerMessage,
  TokenUsage,
  PermissionUpdate,
} from '../types/chat'
import type {
  SlashCommandKind,
  SlashCommandOption,
  SlashCommandSource,
} from '../types/slashCommand'
import { getCachedDesktopImagePreview } from '../lib/composerAttachments'

export type DisplayAttachmentRef = AttachmentRef & {
  previewUrl?: string
}

type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting'

function reconcileProviderRuntimeSelection(sessionId: string, selection: RuntimeSelection): RuntimeSelection {
  const providers = useProviderStore.getState()
  const settings = useSettingsStore.getState()
  return reconcileRuntimeSelection(selection, {
    ...providers,
    hasLoadedProviders: providers.hasLoadedProviders && !isSideChatSession(sessionId),
    currentModelId: settings.currentModel?.id,
    defaultEffortLevel: settings.effortLevel,
  })
}

/**
 * A member message the server turned down. A slash command the member's CLI
 * may not run (`/clear`, `/model`) gets the desktop's own localized words,
 * which point at `/compact` and the model picker; anything else keeps the
 * server's message.
 */
function teamMemberMessageFailure(err: unknown): string {
  const body = err instanceof ApiError ? err.body : undefined
  if (body && typeof body === 'object' && (body as { error?: unknown }).error === 'MEMBER_COMMAND_UNSUPPORTED') {
    return t('teams.memberCommandUnsupported')
  }
  return err instanceof Error ? err.message : String(err)
}
type ToolCall = Extract<UIMessage, { type: 'tool_use' }>
type CompactSummaryMessage = Extract<UIMessage, { type: 'compact_summary' }>

export type ComposerDraftState = {
  input: string
  attachments: ComposerAttachment[]
  /** Inline @-mention pills in the draft, in document order. */
  mentions?: ComposerMention[]
}

export type RepositoryLaunchDraftState = {
  workDir: string
  branch: string | null
  useWorktree: boolean
  /**
   * `branch` is one the launch controls chose on their own, not the user's pick.
   * The controls are mounted again whenever the user returns to the chat, so
   * this is what lets them keep following the checkout instead of launching a
   * branch that has gone stale. Memory only, like the rest of the draft.
   */
  branchAutomatic?: boolean
}

export type QueuedUserMessage = {
  sessionReferences?: Array<{ sessionId: string }>
  id: string
  content: string
  attachments?: AttachmentRef[]
  displayContent: string
  displayAttachments?: DisplayAttachmentRef[]
  createdAt: number
}

export type ComposerReferenceInsertion = {
  text: string
  reference?: {
    kind: 'file'
    path: string
    absolutePath?: string
    name: string
    isDirectory?: boolean
  }
  nonce: number
}

export type ComposerPrefillMode = 'replace' | 'append'

export type PendingPermission = {
  requestId: string
  toolName: string
  toolUseId?: string
  input: unknown
  description?: string
  displayName?: string
  antigravityToolName?: string
  subagentName?: string
  supportsAllowAlways?: boolean
  allowAlwaysLabel?: string
  planRuntimeSubmission?: {
    previousSelection?: RuntimeSelection
    stagedSelection?: RuntimeSelection
  }
  planRuntimeError?: string
}

type PendingPermissions = Record<string, PendingPermission>

type PendingComputerUsePermission = {
  requestId: string
  request: ComputerUsePermissionRequest
}

type PendingComputerUsePermissions = Record<string, PendingComputerUsePermission>

export type PendingPermissionModeState = {
  target: PermissionMode
  status: 'applying' | 'deferred'
  requestedAt: number
}

export type PerSessionState = {
  messages: UIMessage[]
  chatState: ChatState
  /** In-memory turn provenance; task notifications are delivered by the task notifier. */
  scheduledTaskTurn?: boolean
  /**
   * The CLI's own run state (`session_state_changed`). A run stays `running`
   * while it waits on background tasks and through the replies their
   * notifications trigger; it turns `idle` only when nothing is left to do.
   * Undefined until this connection has seen one.
   */
  cliRunState?: 'running' | 'idle'
  permissionMode?: PermissionMode
  /**
   * Transient UI transition state for an in-flight or turn-deferred permission
   * switch. Kept separate from the authoritative `permissionMode` so selectors
   * can respond immediately while preserving the last server-confirmed mode
   * for rollback and deferred-turn safety cues.
   */
  pendingPermissionMode?: PendingPermissionModeState | null
  /**
   * The first prompt is waiting for an empty placeholder session to be
   * replaced with its selected branch/worktree session. This is UI-only turn
   * state: no request has been sent to the old session.
   */
  isPreparingTurn?: boolean
  connectionState: ConnectionState
  /** True after the server's authoritative reconnect snapshot has arrived. */
  connectionSnapshotReady?: boolean
  historyStatus?: 'idle' | 'loading' | 'ready' | 'error'
  /** True once durable transcript history has been applied for this lifecycle. */
  historyHydrated?: boolean
  /** True once history or `/clear` confirmed 0 messages; survives transient WS reconnects while empty. */
  confirmedEmptyHistory?: boolean
  /** Incremented when `/clear` (`session_cleared`) or `clearMessages` resets this session ID. */
  clearGeneration?: number
  historyError?: string | null
  historyPage?: SessionHistoryPage['page']
  /** True while the server's byte budget left older rows unloaded. */
  historyWindowed?: boolean
  /** An explicit "load earlier" page request is in flight. */
  historyPageLoading?: boolean
  historyRecoveryStatus?: 'loading' | 'ready' | 'incomplete' | 'error'
  streamingText: string
  streamingToolInput: string
  activeToolUseId: string | null
  activeToolName: string | null
  activeThinkingId: string | null
  /** Most recently received request, retained as a compatibility mirror. */
  pendingPermission: PendingPermission | null
  /** Authoritative set of outstanding SDK permission requests, keyed by request id. */
  pendingPermissions?: PendingPermissions
  /**
   * Permission request ids already answered on the current WebSocket connection.
   * Suppresses stale in-flight re-broadcasts (e.g. auto-question deadline updates
   * or pre-response replays) from re-opening an already-submitted prompt. Cleared
   * when an active socket drops so genuine post-reconnect replays still recover
   * responses lost on a dead socket.
   */
  respondedPermissionRequestIds?: Record<string, true>
  /** Currently displayed Computer Use request; remaining requests stay queued. */
  pendingComputerUsePermission: PendingComputerUsePermission | null
  pendingComputerUsePermissions?: PendingComputerUsePermissions
  /**
   * True when `permission_pending` was entered from `idle` solely for
   * delegated team-worker permission prompt(s) (carrying `displayName`) while
   * this lead session had no active foreground turn. Resolving or cancelling
   * the last prompt restores `'idle'` instead of sticking in `'tool_executing'`
   * or `'thinking'`.
   */
  restoreIdleAfterPermissions?: boolean
  tokenUsage: TokenUsage
  /**
   * Bumped each time a compact boundary arrives. The context usage indicator
   * watches this to force an immediate re-read of the (now much smaller)
   * context instead of waiting for the next API response (#743).
   * Optional: legacy persisted sessions predate the field.
   */
  compactCount?: number
  /** Bumped when the server confirms the selected runtime is applied. */
  runtimeConfigReadyCount?: number
  /**
   * Characters streamed by the assistant during the current turn (text,
   * thinking, tool input). ÷4 approximates output tokens for the streaming
   * indicator — same estimation the CLI spinner uses. Reset on each send.
   */
  streamingResponseChars: number
  /** Boundary used to discard one failed, side-effect-free stream attempt. */
  streamAttemptStartIndex?: number
  streamAttemptStartResponseChars?: number
  elapsedSeconds: number
  statusVerb: string
  apiRetry?: ApiRetryState | null
  // 流式恢复/非流式降级提示（活动回合状态，与 apiRetry 同清除时机）。
  streamingFallback?: StreamingFallbackState | null
  slashCommands: SlashCommandOption[]
  agentTaskNotifications: Record<string, AgentTaskNotification>
  /** True once in-memory terminal-count bounding evicted at least one notification for this session. */
  agentTaskNotificationsEvicted?: boolean
  backgroundAgentTasks?: Record<string, BackgroundAgentTask>
  stoppingBackgroundTaskIds?: Record<string, boolean>
  pendingBackgroundTaskStopFailures?: Record<string, string>
  stopAllSubagentsRequested?: boolean
  /**
   * Client-side stopping fence (#1917): set when the user clicks Stop so dense
   * in-flight DeepSeek `thinking` / `content_delta` / `status: thinking` frames
   * already queued on the WebSocket cannot flip `chatState` back to running
   * before the server's terminal `{ type: 'status', state: 'idle' }` arrives.
   */
  awaitingStopIdle?: boolean
  awaitingReconnectSync?: boolean
  /**
   * Background tasks that ended since the model last started an attempt and
   * whose result goes back to the model. An attempt that starts while the
   * session is idle was not sent by anyone: these results reopened the model.
   */
  pendingBackgroundContinue?: BackgroundContinueTask[]
  /** The notice shown for the current turn, withdrawn if a user turn replays. */
  backgroundContinueNoticeId?: string
  /** A socket gap started before this history lifecycle finished hydration. */
  preHydrationSocketGapPending?: boolean
  historyBootstrapDisabled?: boolean
  historyMutationEpoch?: number
  /** Changes when a directed child stream starts or settles. */
  agentStreamRevision?: number
  replaceHistoryOnCompletion?: boolean
  activeGoal?: ActiveGoalState | null
  activeGoalRevision?: number
  elapsedTimer: ReturnType<typeof setInterval> | null
  composerPrefill?: {
    text: string
    attachments?: UIAttachment[]
    mentions?: ComposerMention[]
    sessionReferences?: Array<{ sessionId: string }>
    mode?: ComposerPrefillMode
    /** Explicit Agent Team armed state carried across draft materialization. */
    agentTeamArmed?: boolean
    nonce: number
  } | null
  composerInsertion?: ComposerReferenceInsertion | null
  composerDraft?: ComposerDraftState | null
  repositoryLaunchDraft?: RepositoryLaunchDraftState | null
  queuedUserMessages?: QueuedUserMessage[]
  /**
   * Predicted next prompt for the empty composer (`prompt_suggestion`). In
   * memory only; cleared when the user sends or the next turn starts.
   */
  promptSuggestion?: string | null
}

const DEFAULT_SESSION_STATE: PerSessionState = {
  messages: [],
  chatState: 'idle',
  pendingPermissionMode: null,
  isPreparingTurn: false,
  connectionState: 'disconnected',
  connectionSnapshotReady: false,
  historyStatus: 'idle',
  historyHydrated: false,
  confirmedEmptyHistory: false,
  clearGeneration: 0,
  historyError: null,
  streamingText: '',
  streamingToolInput: '',
  activeToolUseId: null,
  activeToolName: null,
  activeThinkingId: null,
  pendingPermission: null,
  pendingPermissions: {},
  respondedPermissionRequestIds: {},
  pendingComputerUsePermission: null,
  pendingComputerUsePermissions: {},
  restoreIdleAfterPermissions: false,
  tokenUsage: { input_tokens: 0, output_tokens: 0 },
  compactCount: 0,
  runtimeConfigReadyCount: 0,
  streamingResponseChars: 0,
  elapsedSeconds: 0,
  statusVerb: '',
  apiRetry: null,
  streamingFallback: null,
  slashCommands: [],
  agentTaskNotifications: {},
  backgroundAgentTasks: {},
  stoppingBackgroundTaskIds: {},
  pendingBackgroundTaskStopFailures: {},
  stopAllSubagentsRequested: false,
  awaitingStopIdle: false,
  awaitingReconnectSync: false,
  preHydrationSocketGapPending: false,
  historyBootstrapDisabled: false,
  historyMutationEpoch: 0,
  agentStreamRevision: 0,
  replaceHistoryOnCompletion: false,
  activeGoal: null,
  activeGoalRevision: 0,
  elapsedTimer: null,
  composerPrefill: null,
  composerInsertion: null,
  composerDraft: null,
  repositoryLaunchDraft: null,
  queuedUserMessages: [],
  promptSuggestion: null,
}

export function createDefaultSessionState(): PerSessionState {
  return {
    ...DEFAULT_SESSION_STATE,
    messages: [],
    tokenUsage: { input_tokens: 0, output_tokens: 0 },
    queuedUserMessages: [],
  }
}

function getPendingPermissionRecord(
  session: Pick<PerSessionState, 'pendingPermission' | 'pendingPermissions'>,
): PendingPermissions {
  const pendingPermissions = { ...(session.pendingPermissions ?? {}) }
  if (session.pendingPermission && !pendingPermissions[session.pendingPermission.requestId]) {
    pendingPermissions[session.pendingPermission.requestId] = session.pendingPermission
  }
  return pendingPermissions
}

function getPendingComputerUsePermissionRecord(
  session: Pick<PerSessionState, 'pendingComputerUsePermission' | 'pendingComputerUsePermissions'>,
): PendingComputerUsePermissions {
  const pendingPermissions = { ...(session.pendingComputerUsePermissions ?? {}) }
  if (
    session.pendingComputerUsePermission &&
    !pendingPermissions[session.pendingComputerUsePermission.requestId]
  ) {
    pendingPermissions[session.pendingComputerUsePermission.requestId] =
      session.pendingComputerUsePermission
  }
  return pendingPermissions
}

function getCurrentComputerUsePermission(
  pendingPermissions: PendingComputerUsePermissions,
  currentPermission: PendingComputerUsePermission | null,
): PendingComputerUsePermission | null {
  return (currentPermission
    ? pendingPermissions[currentPermission.requestId]
    : undefined) ?? Object.values(pendingPermissions)[0] ?? null
}

function hasPendingPermissionRequests(session: PerSessionState): boolean {
  return Object.keys(getPendingPermissionRecord(session)).length > 0 ||
    Object.keys(getPendingComputerUsePermissionRecord(session)).length > 0
}

function isDelegatedPermissionRequest(
  permission: Pick<PendingPermission, 'displayName' | 'antigravityToolName' | 'subagentName'>,
): boolean {
  if (permission.subagentName?.trim()) return true
  const displayName = permission.displayName?.trim()
  if (!displayName) return false
  if (displayName === 'Antigravity') return false
  return true
}

function hasOnlyDelegatedPendingPermissions(
  session: Pick<
    PerSessionState,
    'pendingPermission' | 'pendingPermissions' | 'pendingComputerUsePermission' | 'pendingComputerUsePermissions'
  >,
): boolean {
  const pendingPermissions = Object.values(getPendingPermissionRecord(session))
  const pendingComputerUsePermissions = Object.values(getPendingComputerUsePermissionRecord(session))
  return pendingPermissions.length > 0 &&
    pendingComputerUsePermissions.length === 0 &&
    pendingPermissions.every(isDelegatedPermissionRequest)
}

function isDelegatedIdlePending(session: PerSessionState): boolean {
  return session.chatState === 'permission_pending' &&
    session.restoreIdleAfterPermissions === true &&
    hasOnlyDelegatedPendingPermissions(session)
}

function syncIdleTabStatus(
  sessionId: string,
  backgroundAgentTasks: PerSessionState['backgroundAgentTasks'],
): void {
  const tabStore = useTabStore.getState()
  if (hasRunningBackgroundTasks(backgroundAgentTasks)) {
    tabStore.updateTabStatus(sessionId, 'running')
    return
  }
  const currentTab = tabStore.tabs.find((tab) => tab.sessionId === sessionId)
  if (currentTab?.status === 'error') return
  tabStore.updateTabStatus(sessionId, 'idle')
}

function getChatStateAfterPermissionResolution(
  session: PerSessionState,
  hasRemainingPermissions: boolean,
  allowed: boolean | undefined,
): ChatState {
  if (hasRemainingPermissions) return 'permission_pending'
  if (session.restoreIdleAfterPermissions) return 'idle'
  if (allowed === true) return 'tool_executing'
  if (allowed === false) return 'idle'
  return session.chatState === 'permission_pending' ? 'thinking' : session.chatState
}

export function listPendingPermissions(
  session: Pick<PerSessionState, 'pendingPermission' | 'pendingPermissions'> | undefined,
): PendingPermission[] {
  return session ? Object.values(getPendingPermissionRecord(session)) : []
}

/**
 * Whether this session is blocked on an AskUserQuestion the user has to answer.
 * The composer and the question card both read this: while it is true, the card
 * is the only way forward, because nothing else can reach the model until the
 * tool call resolves.
 */
export function hasPendingAskUserQuestion(
  session: Pick<PerSessionState, 'pendingPermission' | 'pendingPermissions'> | undefined,
): boolean {
  return listPendingPermissions(session)
    .some((permission) => permission.toolName === 'AskUserQuestion')
}

export function getPendingPermission(
  session: Pick<PerSessionState, 'pendingPermission' | 'pendingPermissions'> | undefined,
  requestId: string,
): PendingPermission | undefined {
  if (!session) return undefined
  return session.pendingPermissions?.[requestId] ?? (
    session.pendingPermission?.requestId === requestId
      ? session.pendingPermission
      : undefined
  )
}

/**
 * What the user had filled into an AskUserQuestion card, kept so switching tabs
 * (which unmounts the whole session page) or scrolling the card out of the
 * virtualized window does not throw the answers away.
 *
 * Deliberately a top-level store slice rather than part of `PerSessionState`:
 * MessageList and ChatInput both subscribe to the whole session object, so a
 * write there would re-render the message list on every keystroke.
 */
export type AskUserQuestionDraft = {
  activeTab: number
  selections: Record<number, string[]>
  freeTexts: Record<number, string>
  images?: Record<number, ComposerAttachment[]>
  /**
   * Terminal states only this renderer knows about. The server records neither,
   * so without them a remount would resurrect an answerable form — and let the
   * same answer be delivered twice. `submitted` bridges the brief window while
   * async server-side image materialization runs before `tool_result` arrives.
   */
  submitted?: boolean
  sentAsMessage?: boolean
  handedOff?: boolean
}

const MAX_RESPONDED_PERMISSION_REQUEST_IDS = 128

function recordRespondedPermissionRequestId(
  existing: Record<string, true> | undefined,
  requestId: string,
): Record<string, true> {
  const next: Record<string, true> = { ...(existing ?? {}) }
  delete next[requestId]
  next[requestId] = true
  const keys = Object.keys(next)
  if (keys.length <= MAX_RESPONDED_PERMISSION_REQUEST_IDS) return next
  for (const staleKey of keys.slice(0, keys.length - MAX_RESPONDED_PERMISSION_REQUEST_IDS)) {
    delete next[staleKey]
  }
  return next
}

function deleteRespondedPermissionRequestId(
  existing: Record<string, true> | undefined,
  requestId: string,
): Record<string, true> {
  if (!existing || !existing[requestId]) return existing ?? {}
  const next = { ...existing }
  delete next[requestId]
  return next
}

function clearAskUserQuestionDraftSubmissionFlags(
  drafts: Record<string, Record<string, AskUserQuestionDraft>>,
  toolUseId: string,
): Record<string, Record<string, AskUserQuestionDraft>> | null {
  let changed = false
  const nextDrafts = { ...drafts }
  for (const [draftSessionId, byTool] of Object.entries(nextDrafts)) {
    const draft = byTool[toolUseId]
    if (!draft || (!draft.submitted && !draft.handedOff)) continue
    const { submitted: _s, handedOff: _h, ...rest } = draft
    nextDrafts[draftSessionId] = { ...byTool, [toolUseId]: rest }
    changed = true
  }
  return changed ? nextDrafts : null
}

function clearAskUserQuestionDraftsForToolUseIds(
  drafts: Record<string, Record<string, AskUserQuestionDraft>>,
  toolUseIds: string[],
): Record<string, Record<string, AskUserQuestionDraft>> | null {
  const targets = toolUseIds.filter(Boolean)
  if (targets.length === 0) return null
  let changed = false
  const nextDrafts = { ...drafts }
  for (const [draftSessionId, byTool] of Object.entries(nextDrafts)) {
    let sessionChanged = false
    let nextByTool = byTool
    for (const toolUseId of targets) {
      if (!(toolUseId in nextByTool)) continue
      if (!sessionChanged) {
        nextByTool = { ...nextByTool }
        sessionChanged = true
      }
      delete nextByTool[toolUseId]
    }
    if (sessionChanged) {
      nextDrafts[draftSessionId] = nextByTool
      changed = true
    }
  }
  return changed ? nextDrafts : null
}

// Rollback stash for in-flight permission responses carrying attachments. If
// server-side image materialization fails, the pending permission is restored
// so the user can retry without losing their AskUserQuestion draft.
const pendingAttachmentPermissionStash = new Map<
  string,
  { permission: PendingPermission; restoreIdleAfterPermissions: boolean }
>()

// Rollback stash for optimistically appended mid-turn guided messages so a
// non-fatal busy/unsupported rejection does not orphan bubbles or kill the turn.
const pendingGuidedMessageStash = new Map<
  string,
  Array<{ messageId: string; queued: QueuedUserMessage }>
>()

type ChatStore = {
  applyBoundedUpdate: (update: (state: ChatStore) => Partial<ChatStore>) => void
  /** Test-only: register fixture rows as durable so eviction can exercise them. */
  markHistoryRowsDurable: (sessionId: string, rows: UIMessage[]) => void
  sessions: Record<string, PerSessionState>
  /** Kept independently of transcripts so releasing a background socket keeps its unread reply. */
  unreadCompletions: ReadonlyMap<string, UnreadCompletion>
  markSessionCompletionRead: (sessionId: string, expected?: UnreadCompletion) => void
  /** sessionId → toolUseId → draft. In-memory, like `composerDraft`. */
  askUserQuestionDrafts: Record<string, Record<string, AskUserQuestionDraft>>

  setAskUserQuestionDraft: (
    sessionId: string,
    toolUseId: string,
    draft: AskUserQuestionDraft,
  ) => void
  clearAskUserQuestionDraft: (sessionId: string, toolUseId: string) => void
  getSession: (sessionId: string) => PerSessionState
  connectToSession: (
    sessionId: string,
    options?: {
      prewarm?: boolean
      applyRuntimeSelection?: boolean
      minimalBootstrap?: boolean
    },
  ) => void
  /**
   * Closes the session's socket. `keepTranscript` keeps the cached
   * conversation (marked disconnected) for a session that is still open but
   * off screen, so coming back to it redraws at once and only backfills.
   */
  disconnectSession: (sessionId: string, options?: { keepTranscript?: boolean }) => void
  /**
   * Returns `false` when the frame is over the server's input budget: nothing
   * was sent and an error row explains why, so the caller keeps its draft.
   */
  sendMessage: (
    sessionId: string,
    content: string,
    attachments?: AttachmentRef[],
    options?: { sessionReferences?: Array<{ sessionId: string }>; displayContent?: string; displayAttachments?: DisplayAttachmentRef[]; hideDisplayContent?: boolean },
  ) => boolean
  respondToPermission: (
    sessionId: string,
    requestId: string,
    allowed: boolean,
    options?: {
      rule?: string
      updatedInput?: Record<string, unknown>
      denyMessage?: string
      attachments?: AttachmentRef[]
      permissionUpdates?: PermissionUpdate[]
      /** Execution-model switch applied together with an ExitPlanMode approval. */
      runtimeOverride?: RuntimeSelection
    },
  ) => boolean
  recordAskUserQuestionActivity: (sessionId: string, requestId: string) => void
  respondToComputerUsePermission: (
    sessionId: string,
    requestId: string,
    response: ComputerUsePermissionResponse,
  ) => void
  setSessionRuntime: (sessionId: string, selection: RuntimeSelection) => void
  setSessionPermissionMode: (sessionId: string, mode: PermissionMode) => void
  stopGeneration: (sessionId: string) => void
  stopBackgroundTask: (sessionId: string, taskId: string) => void
  loadHistory: (
    sessionId: string,
    options?: { mode?: 'terminal-reconnect' },
  ) => Promise<void>
  /** Load the next older page when the server's byte budget cut history short. */
  loadOlderHistory: (sessionId: string) => Promise<void>
  reloadHistory: (
    sessionId: string,
    guard?: {
      messages: UIMessage[]
      backgroundAgentTasks?: Record<string, BackgroundAgentTask>
    },
    /** Reject errors and skipped/incomplete reloads after a destructive rewind. */
    options?: {
      requireApplied?: boolean
      /**
       * Preserve unpersisted live rows (e.g. startup/turn errors and
       * unconfirmed user prompts) while reconciling durable transcript rows
       * from disk. Leave unset for destructive reloads such as `/rewind`.
       */
      preserveLiveMessages?: boolean
    },
  ) => Promise<void>
  queueComposerPrefill: (
    sessionId: string,
    prefill: {
      text: string
      attachments?: UIAttachment[]
      mentions?: ComposerMention[]
      sessionReferences?: Array<{ sessionId: string }>
      mode?: ComposerPrefillMode
      agentTeamArmed?: boolean
    },
    /** Retain an edit after its committed rewind outlives the source tab. */
    options?: { restoreMissingSession?: boolean },
  ) => void
  /**
   * Drop the last prompt when the CLI never acknowledged it and nothing has
   * answered it, so an edited copy can replace it. False — and nothing removed
   * — once the prompt has been confirmed, answered or followed by another turn.
   */
  discardUnconfirmedUserMessage: (sessionId: string, messageId: string) => boolean
  clearComposerPrefill: (sessionId: string, nonce?: number) => void
  queueComposerInsertion: (
    sessionId: string,
    insertion: Omit<ComposerReferenceInsertion, 'nonce'>,
  ) => void
  clearComposerInsertion: (sessionId: string, nonce?: number) => void
  setComposerDraft: (sessionId: string, draft: ComposerDraftState) => void
  clearComposerDraft: (sessionId: string) => void
  setRepositoryLaunchDraft: (sessionId: string, draft: RepositoryLaunchDraftState) => void
  clearRepositoryLaunchDraft: (sessionId: string) => void
  setPreparingTurn: (sessionId: string, preparing: boolean) => void
  queueUserMessage: (
    sessionId: string,
    message: Omit<QueuedUserMessage, 'id' | 'createdAt'>,
  ) => string
  updateQueuedUserMessage: (
    sessionId: string,
    messageId: string,
    content: string,
    patch?: {
      modelContent?: string
      attachments?: AttachmentRef[]
      displayAttachments?: DisplayAttachmentRef[]
      sessionReferences?: Array<{ sessionId: string }>
    },
  ) => void
  removeQueuedUserMessage: (sessionId: string, messageId: string) => void
  sendQueuedUserMessage: (sessionId: string, messageId: string) => void
  clearMessages: (sessionId: string) => void
  dismissPromptSuggestion: (sessionId: string) => void
  handleServerMessage: (sessionId: string, msg: ServerMessage) => void
}

const TASK_TOOL_NAMES = new Set(['TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList', 'TodoWrite'])
const TASK_STOP_TOOL_NAMES = new Set(['TaskStop', 'KillShell'])
const pendingTaskToolUseIdsBySession = new Map<string, Set<string>>()
/**
 * What the task bar showed before a live TodoWrite from a stream attempt that
 * has not committed. A `stream_retry` re-sends the whole request, so a write
 * the discarded attempt applied never happened and is put back.
 */
const taskBarBeforeAttemptBySession = new Map<string, CLITaskSnapshot>()
const pendingToolParentUseIdsBySession = new Map<string, Map<string, string>>()
type OwnedTaskRouteRegistration = {
  count: number
  eventIdPrefix?: string
}
type OwnedTaskEventTarget = {
  sessionId: string
  eventIdPrefix?: string
}
const runSessionIdsByOwner = new Map<
  string,
  Map<string, Map<string, OwnedTaskRouteRegistration>>
>()
type OwnedTaskEventSubtype = 'task_started' | 'task_progress' | 'task_notification'
type PendingOwnedTaskEvent = {
  subtype: OwnedTaskEventSubtype
  data: Record<string, unknown>
}
const pendingOwnedTaskEvents = new Map<string, Map<string, PendingOwnedTaskEvent[]>>()
const MAX_PENDING_OWNED_TASK_EVENTS = 200
type AgentStreamRouteRegistration = {
  count: number
  eventIdPrefix?: string | 'runAgentId'
}
type AgentStreamEventTarget = {
  sessionId: string
  eventIdPrefix?: string
}
const runSessionIdsByStreamAlias = new Map<
  string,
  Map<string, Map<string, AgentStreamRouteRegistration>>
>()
const pendingAgentRunEvents = new Map<string, Extract<ServerMessage, { type: 'agent_run_event' }>[]>()
const activeAgentStreamIdBySession = new Map<string, string>()
const retiredAgentStreamIdsBySession = new Map<string, Set<string>>()
const MAX_PENDING_AGENT_RUN_EVENTS = 1000
const MAX_RETIRED_AGENT_STREAM_IDS = 32

function ownedTaskRouteKey(ownerAgentId: string, ownerScopeId?: string): string {
  return JSON.stringify([ownerScopeId ?? null, ownerAgentId])
}

function agentStreamRouteKey(targetAgentId: string, targetAgentScopeId?: string): string {
  return JSON.stringify([targetAgentScopeId ?? null, targetAgentId])
}

/**
 * Bind an owning runtime agent to the synthetic chat session that renders its
 * transcript. Owner-scoped task events arrive on the parent session socket;
 * this explicit join routes them to the same store surface the run page uses
 * instead of either leaking them into main or silently throwing them away.
 */
export function registerAgentRunSession(
  sourceSessionId: string,
  runSessionId: string,
  ownerAliases: Array<string | null | undefined>,
  options: {
    ownerScopeId?: string
    eventIdPrefix?: string
    streamScopeId?: string
    streamEventIdPrefix?: string | 'runAgentId'
  } = {},
): () => void {
  const aliases = [...new Set(ownerAliases
    .map((alias) => alias?.trim())
    .filter((alias): alias is string => Boolean(alias)))]
  if (aliases.length === 0) return () => undefined

  const byOwner = runSessionIdsByOwner.get(sourceSessionId) ??
    new Map<string, Map<string, OwnedTaskRouteRegistration>>()
  for (const alias of aliases) {
    const routeKey = ownedTaskRouteKey(alias, options.ownerScopeId)
    const sessions = byOwner.get(routeKey) ?? new Map<string, OwnedTaskRouteRegistration>()
    const existing = sessions.get(runSessionId)
    sessions.set(runSessionId, {
      count: (existing?.count ?? 0) + 1,
      ...(options.eventIdPrefix
        ? { eventIdPrefix: options.eventIdPrefix }
        : existing?.eventIdPrefix
          ? { eventIdPrefix: existing.eventIdPrefix }
          : {}),
    })
    byOwner.set(routeKey, sessions)
  }
  runSessionIdsByOwner.set(sourceSessionId, byOwner)

  const byStreamAlias = runSessionIdsByStreamAlias.get(sourceSessionId) ??
    new Map<string, Map<string, AgentStreamRouteRegistration>>()
  for (const alias of aliases) {
    const routeKey = agentStreamRouteKey(alias, options.streamScopeId)
    const sessions = byStreamAlias.get(routeKey) ?? new Map<string, AgentStreamRouteRegistration>()
    const existing = sessions.get(runSessionId)
    sessions.set(runSessionId, {
      count: (existing?.count ?? 0) + 1,
      ...(options.streamEventIdPrefix
        ? { eventIdPrefix: options.streamEventIdPrefix }
        : existing?.eventIdPrefix
          ? { eventIdPrefix: existing.eventIdPrefix }
          : {}),
    })
    byStreamAlias.set(routeKey, sessions)
  }
  runSessionIdsByStreamAlias.set(sourceSessionId, byStreamAlias)

  // A run page learns its concrete agent id from the first API response, but
  // lifecycle events can beat that response. Replay the bounded owner queue as
  // soon as the explicit join exists so fast workflows do not disappear.
  const pendingByOwner = pendingOwnedTaskEvents.get(sourceSessionId)
  const routeKeys = aliases.map(alias => ownedTaskRouteKey(alias, options.ownerScopeId))
  const pending = routeKeys.flatMap((routeKey) => pendingByOwner?.get(routeKey) ?? [])
  for (const routeKey of routeKeys) pendingByOwner?.delete(routeKey)
  if (pendingByOwner?.size === 0) pendingOwnedTaskEvents.delete(sourceSessionId)
  for (const event of pending) {
    useChatStore.getState().handleServerMessage(sourceSessionId, {
      type: 'system_notification',
      subtype: event.subtype,
      data: event.data,
    })
  }

  replayPendingAgentRunEvents(sourceSessionId)

  return () => {
    const current = runSessionIdsByOwner.get(sourceSessionId)
    if (current) {
      for (const alias of aliases) {
        const routeKey = ownedTaskRouteKey(alias, options.ownerScopeId)
        const sessions = current.get(routeKey)
        const registration = sessions?.get(runSessionId)
        if (registration && registration.count > 1) {
          sessions?.set(runSessionId, { ...registration, count: registration.count - 1 })
        } else {
          sessions?.delete(runSessionId)
        }
        if (sessions?.size === 0) current.delete(routeKey)
      }
      if (current.size === 0) runSessionIdsByOwner.delete(sourceSessionId)
    }

    const currentStreams = runSessionIdsByStreamAlias.get(sourceSessionId)
    if (!currentStreams) return
    for (const alias of aliases) {
      const routeKey = agentStreamRouteKey(alias, options.streamScopeId)
      const sessions = currentStreams.get(routeKey)
      const registration = sessions?.get(runSessionId)
      if (registration && registration.count > 1) {
        sessions?.set(runSessionId, { ...registration, count: registration.count - 1 })
      } else {
        sessions?.delete(runSessionId)
      }
      if (sessions?.size === 0) currentStreams.delete(routeKey)
    }
    if (currentStreams.size === 0) runSessionIdsByStreamAlias.delete(sourceSessionId)
  }
}

function agentStreamTargets(
  sourceSessionId: string,
  event: Extract<ServerMessage, { type: 'agent_run_event' }>,
): AgentStreamEventTarget[] {
  const registrations = runSessionIdsByStreamAlias
    .get(sourceSessionId)
    ?.get(agentStreamRouteKey(event.targetAgentId, event.targetAgentScopeId))
  if (!registrations) return []
  return [...registrations].map(([sessionId, registration]) => ({
    sessionId,
    ...(registration.eventIdPrefix
      ? {
          eventIdPrefix: registration.eventIdPrefix === 'runAgentId'
            ? event.runAgentId
            : registration.eventIdPrefix,
        }
      : {}),
  }))
}

function prefixAgentStreamId(prefix: string, value: string): string {
  return value.startsWith(`${prefix}/`) ? value : `${prefix}/${value}`
}

function projectAgentRunStreamEvent(
  event: Extract<ServerMessage, { type: 'agent_run_event' }>['event'],
  eventIdPrefix: string | undefined,
): Extract<ServerMessage, { type: 'agent_run_event' }>['event'] {
  if (!eventIdPrefix) return event
  if (event.type === 'content_start' && event.toolUseId) {
    return {
      ...event,
      toolUseId: prefixAgentStreamId(eventIdPrefix, event.toolUseId),
      ...(event.parentToolUseId
        ? { parentToolUseId: prefixAgentStreamId(eventIdPrefix, event.parentToolUseId) }
        : {}),
    }
  }
  if (event.type === 'tool_use_complete' || event.type === 'tool_result') {
    return {
      ...event,
      toolUseId: prefixAgentStreamId(eventIdPrefix, event.toolUseId),
      ...(event.parentToolUseId
        ? { parentToolUseId: prefixAgentStreamId(eventIdPrefix, event.parentToolUseId) }
        : {}),
    }
  }
  return event
}

function retireAgentStream(sessionId: string, streamId: string): void {
  const retired = retiredAgentStreamIdsBySession.get(sessionId) ?? new Set<string>()
  retired.add(streamId)
  while (retired.size > MAX_RETIRED_AGENT_STREAM_IDS) {
    const oldest = retired.values().next().value
    if (!oldest) break
    retired.delete(oldest)
  }
  retiredAgentStreamIdsBySession.set(sessionId, retired)
}

function advanceAgentStreamRevision(sessionId: string): void {
  useChatStore.getState().applyBoundedUpdate((state) => ({
    sessions: {
      ...state.sessions,
      [sessionId]: {
        ...(state.sessions[sessionId] ?? createDefaultSessionState()),
        agentStreamRevision: (state.sessions[sessionId]?.agentStreamRevision ?? 0) + 1,
      },
    },
  }))
}

/** Settle a durable terminal only if its read still describes this stream. */
export function settleAgentRunSession(sessionId: string, requestedStreamRevision: number): void {
  const session = useChatStore.getState().sessions[sessionId]
  if (!session || (session.agentStreamRevision ?? 0) !== requestedStreamRevision) return

  const streamId = activeAgentStreamIdBySession.get(sessionId)
  if (streamId) retireAgentStream(sessionId, streamId)
  activeAgentStreamIdBySession.delete(sessionId)
  clearPendingToolInputDelta(sessionId)
  clearPendingTaskToolUseIds(sessionId)
  clearPendingToolParentUseIds(sessionId)
  // Reuse the live idle boundary to drain buffered text, stop the elapsed
  // timer, clear retry/fallback activity and settle the tab's running marker.
  useChatStore.getState().handleServerMessage(sessionId, { type: 'status', state: 'idle' })
}

function dispatchAgentRunEvent(
  sourceSessionId: string,
  event: Extract<ServerMessage, { type: 'agent_run_event' }>,
): boolean {
  const targets = agentStreamTargets(sourceSessionId, event)
  if (targets.length === 0) return false
  for (const target of targets) {
    const isTerminal = event.event.type === 'error' ||
      (event.event.type === 'status' && event.event.state === 'idle')
    const retired = retiredAgentStreamIdsBySession.get(target.sessionId)
    if (retired?.has(event.streamId)) continue

    const activeStreamId = activeAgentStreamIdBySession.get(target.sessionId)
    if (isTerminal) {
      // A foreground run can be superseded by its background continuation.
      // Its delayed terminal must not settle the newer stream.
      if (activeStreamId && activeStreamId !== event.streamId) {
        retireAgentStream(target.sessionId, event.streamId)
        continue
      }
      activeAgentStreamIdBySession.delete(target.sessionId)
      retireAgentStream(target.sessionId, event.streamId)
      if (activeStreamId === event.streamId) advanceAgentStreamRevision(target.sessionId)
    } else if (activeStreamId !== event.streamId) {
      if (activeStreamId) {
        retireAgentStream(target.sessionId, activeStreamId)
        useChatStore.getState().handleServerMessage(target.sessionId, {
          type: 'streaming_fallback',
          cause: 'stream_retry',
        })
      }
      activeAgentStreamIdBySession.set(target.sessionId, event.streamId)
      advanceAgentStreamRevision(target.sessionId)
    }
    useChatStore.getState().handleServerMessage(
      target.sessionId,
      projectAgentRunStreamEvent(event.event, target.eventIdPrefix),
    )
  }
  return true
}

function replayPendingAgentRunEvents(sourceSessionId: string): void {
  const pending = pendingAgentRunEvents.get(sourceSessionId)
  if (!pending?.length) return
  const remaining = pending.filter(event => !dispatchAgentRunEvent(sourceSessionId, event))
  if (remaining.length > 0) pendingAgentRunEvents.set(sourceSessionId, remaining)
  else pendingAgentRunEvents.delete(sourceSessionId)
}

function bufferAgentRunEvent(
  sourceSessionId: string,
  event: Extract<ServerMessage, { type: 'agent_run_event' }>,
): void {
  const pending = pendingAgentRunEvents.get(sourceSessionId) ?? []
  const isTerminal = event.event.type === 'error' ||
    (event.event.type === 'status' && event.event.state === 'idle')
  if (isTerminal) {
    const remaining = pending.filter(candidate => !(
      candidate.streamId === event.streamId &&
      candidate.targetAgentId === event.targetAgentId &&
      candidate.targetAgentScopeId === event.targetAgentScopeId
    ))
    if (remaining.length > 0) pendingAgentRunEvents.set(sourceSessionId, remaining)
    else pendingAgentRunEvents.delete(sourceSessionId)
    return
  }
  pending.push(event)
  if (pending.length > MAX_PENDING_AGENT_RUN_EVENTS) {
    pending.splice(0, pending.length - MAX_PENDING_AGENT_RUN_EVENTS)
  }
  pendingAgentRunEvents.set(sourceSessionId, pending)
}

function taskEventTargets(
  sourceSessionId: string,
  data: Record<string, unknown>,
): OwnedTaskEventTarget[] {
  const ownerAgentId = readNonEmptyString(data, 'owner_agent_id', 'ownerAgentId')
  if (!ownerAgentId) return [{ sessionId: sourceSessionId }]
  const ownerScopeId = readNonEmptyString(data, 'owner_scope_id', 'ownerScopeId')
  return [...(
    runSessionIdsByOwner.get(sourceSessionId)?.get(
      ownedTaskRouteKey(ownerAgentId, ownerScopeId),
    ) ?? new Map<string, OwnedTaskRouteRegistration>()
  )].map(([sessionId, registration]) => ({
    sessionId,
    ...(registration.eventIdPrefix
      ? { eventIdPrefix: registration.eventIdPrefix }
      : {}),
  }))
}

function projectOwnedTaskEventData(
  data: Record<string, unknown>,
  eventIdPrefix: string | undefined,
): Record<string, unknown> {
  if (!eventIdPrefix) return data
  const projected = { ...data }
  for (const key of ['task_id', 'taskId', 'tool_use_id', 'toolUseId'] as const) {
    const value = projected[key]
    if (typeof value !== 'string' || !value.trim()) continue
    projected[key] = value.startsWith(`${eventIdPrefix}/`)
      ? value
      : `${eventIdPrefix}/${value}`
  }
  return projected
}

function bufferUnroutedOwnedTaskEvent(
  sourceSessionId: string,
  subtype: OwnedTaskEventSubtype,
  data: Record<string, unknown>,
): void {
  const ownerAgentId = readNonEmptyString(data, 'owner_agent_id', 'ownerAgentId')
  if (!ownerAgentId) return
  const ownerScopeId = readNonEmptyString(data, 'owner_scope_id', 'ownerScopeId')
  const routeKey = ownedTaskRouteKey(ownerAgentId, ownerScopeId)
  const byOwner = pendingOwnedTaskEvents.get(sourceSessionId) ?? new Map<string, PendingOwnedTaskEvent[]>()
  const events = byOwner.get(routeKey) ?? []
  events.push({ subtype, data: { ...data } })
  if (events.length > MAX_PENDING_OWNED_TASK_EVENTS) {
    events.splice(0, events.length - MAX_PENDING_OWNED_TASK_EVENTS)
  }
  byOwner.set(routeKey, events)
  pendingOwnedTaskEvents.set(sourceSessionId, byOwner)
}

function teamLifecycleIdentity(
  incarnationId: string | undefined,
  createdAt: number | undefined,
): { incarnationId?: string; createdAt?: number } | undefined {
  if (!incarnationId && createdAt === undefined) return undefined
  return {
    ...(incarnationId ? { incarnationId } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
  }
}

function addPendingTaskToolUseId(sessionId: string, toolUseId: string): void {
  const ids = pendingTaskToolUseIdsBySession.get(sessionId) ?? new Set<string>()
  ids.add(toolUseId)
  pendingTaskToolUseIdsBySession.set(sessionId, ids)
}

function consumePendingTaskToolUseId(sessionId: string, toolUseId: string): boolean {
  const ids = pendingTaskToolUseIdsBySession.get(sessionId)
  if (!ids?.has(toolUseId)) return false
  ids.delete(toolUseId)
  if (ids.size === 0) pendingTaskToolUseIdsBySession.delete(sessionId)
  return true
}

function clearPendingTaskToolUseIds(sessionId: string): void {
  pendingTaskToolUseIdsBySession.delete(sessionId)
  taskBarBeforeAttemptBySession.delete(sessionId)
}

function consumeAllPendingTaskToolUseIds(sessionId: string): boolean {
  const hasPendingTaskTools =
    (pendingTaskToolUseIdsBySession.get(sessionId)?.size ?? 0) > 0
  pendingTaskToolUseIdsBySession.delete(sessionId)
  taskBarBeforeAttemptBySession.delete(sessionId)
  return hasPendingTaskTools
}

/** Remember the task bar once, before the attempt's first live TodoWrite changes it. */
function rememberTaskBarBeforeAttempt(sessionId: string): void {
  if (taskBarBeforeAttemptBySession.has(sessionId)) return
  const taskStore = useCLITaskStore.getState()
  if (taskStore.sessionId !== sessionId) return
  taskBarBeforeAttemptBySession.set(sessionId, {
    sessionId,
    tasks: taskStore.tasks,
    completedAndDismissed: taskStore.completedAndDismissed,
    dismissedCompletionKey: taskStore.dismissedCompletionKey,
  })
}

function rememberPendingToolParentUseId(
  sessionId: string,
  toolUseId: string | null | undefined,
  parentToolUseId: string | undefined,
): void {
  if (!toolUseId || !parentToolUseId) return
  const parentUseIds = pendingToolParentUseIdsBySession.get(sessionId) ?? new Map<string, string>()
  parentUseIds.set(toolUseId, parentToolUseId)
  pendingToolParentUseIdsBySession.set(sessionId, parentUseIds)
}

function getPendingToolParentUseId(sessionId: string, toolUseId: string): string | undefined {
  return pendingToolParentUseIdsBySession.get(sessionId)?.get(toolUseId)
}

function consumePendingToolParentUseId(sessionId: string, toolUseId: string): string | undefined {
  const parentUseIds = pendingToolParentUseIdsBySession.get(sessionId)
  if (!parentUseIds) return undefined
  const parentToolUseId = parentUseIds.get(toolUseId)
  parentUseIds.delete(toolUseId)
  if (parentUseIds.size === 0) pendingToolParentUseIdsBySession.delete(sessionId)
  return parentToolUseId
}

function clearPendingToolParentUseIds(sessionId: string): void {
  pendingToolParentUseIdsBySession.delete(sessionId)
}
const AGENT_COMPLETION_NOTIFICATION_PREVIEW_CHARS = 160
const COMPACT_SUMMARY_PREFIX =
  'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.'
const COMPACT_SUMMARY_CUTOFFS = [
  '\n\nIf you need specific details from before compaction',
  '\n\nContinue the conversation from where it left off',
  '\nContinue the conversation from where it left off',
]

let msgCounter = 0
const nextId = () => `msg-${++msgCounter}-${Date.now()}`

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readJsonStringLiteral(source: string, quoteIndex: number): string | undefined {
  if (source[quoteIndex] !== '"') return undefined
  let value = ''
  for (let index = quoteIndex + 1; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\\') {
      const escaped = source[index + 1]
      if (escaped === undefined) return undefined
      value += char + escaped
      index += 1
      continue
    }
    if (char === '"') {
      try {
        return JSON.parse(`"${value}"`) as string
      } catch {
        return value
      }
    }
    value += char
  }
  return undefined
}

function extractPartialJsonStringField(source: string, field: string): string | undefined {
  const key = `"${field}"`
  const keyIndex = source.indexOf(key)
  if (keyIndex < 0) return undefined
  const colonIndex = source.indexOf(':', keyIndex + key.length)
  if (colonIndex < 0) return undefined

  let valueIndex = colonIndex + 1
  while (valueIndex < source.length && /\s/.test(source[valueIndex] ?? '')) {
    valueIndex += 1
  }
  return readJsonStringLiteral(source, valueIndex)
}

function buildPartialToolInputPreview(
  partialInput: string,
  previousInput: unknown,
): Record<string, unknown> {
  const previous = isRecord(previousInput) ? previousInput : {}

  try {
    const complete = JSON.parse(partialInput) as unknown
    if (isRecord(complete)) {
      return { ...previous, ...complete }
    }
  } catch {
    // Keep exposing useful scalar fields while the JSON object is incomplete.
  }

  const preview: Record<string, unknown> = { ...previous }
  for (const field of ['file_path', 'filePath', 'path', 'command', 'pattern', 'url', 'query', 'description']) {
    const value = extractPartialJsonStringField(partialInput, field)
    if (value !== undefined) {
      preview[field] = value
    }
  }
  return preview
}

function upsertToolUseMessage(
  messages: UIMessage[],
  toolUseId: string,
  build: (existing?: ToolCall) => ToolCall,
): UIMessage[] {
  const existingIndex = messages.findIndex(
    (message): message is ToolCall =>
      message.type === 'tool_use' && message.toolUseId === toolUseId,
  )
  if (existingIndex < 0) {
    return [...messages, build()]
  }

  const next = [...messages]
  next[existingIndex] = build(messages[existingIndex] as ToolCall)
  return next
}

function markPendingToolUseMessagesStopped(messages: UIMessage[]): UIMessage[] {
  const resolvedToolUseIds = new Set(
    messages
      .filter((message) => message.type === 'tool_result')
      .map((message) => message.toolUseId),
  )
  let changed = false
  const stoppedMessages = messages.map((message) => {
    if (
      message.type !== 'tool_use' ||
      (!message.isPending && resolvedToolUseIds.has(message.toolUseId))
    ) {
      return message
    }
    changed = true
    return {
      ...message,
      isPending: false,
      status: 'stopped' as const,
    }
  })
  return changed ? stoppedMessages : messages
}

// Streaming throttle for content_delta and thinking deltas. Buffers must be
// per-session because multiple desktop tabs can stream at the same time.
const pendingDeltaBySession = new Map<string, string>()
const flushTimerBySession = new Map<string, ReturnType<typeof setTimeout>>()
const pendingToolInputDeltaBySession = new Map<string, string>()
const toolInputFlushTimerBySession = new Map<string, ReturnType<typeof setTimeout>>()
const pendingThinkingDeltaBySession = new Map<string, string>()
const thinkingFlushTimerBySession = new Map<string, ReturnType<typeof setTimeout>>()
const PENDING_PERMISSION_MODE_TIMEOUT_MS = 15_000
const pendingPermissionModeTimerBySession = new Map<string, ReturnType<typeof setTimeout>>()

function clearPendingPermissionModeTimer(sessionId: string): void {
  const timer = pendingPermissionModeTimerBySession.get(sessionId)
  if (timer !== undefined) {
    clearTimeout(timer)
    pendingPermissionModeTimerBySession.delete(sessionId)
  }
}

function consumePendingThinkingDelta(sessionId: string): string {
  const flushTimer = thinkingFlushTimerBySession.get(sessionId)
  if (flushTimer) {
    clearTimeout(flushTimer)
    thinkingFlushTimerBySession.delete(sessionId)
  }
  const text = pendingThinkingDeltaBySession.get(sessionId) ?? ''
  pendingThinkingDeltaBySession.delete(sessionId)
  return text
}

function appendPendingThinkingDelta(sessionId: string, text: string): void {
  pendingThinkingDeltaBySession.set(
    sessionId,
    `${pendingThinkingDeltaBySession.get(sessionId) ?? ''}${text}`,
  )
}

function clearPendingThinkingDelta(sessionId: string): void {
  const flushTimer = thinkingFlushTimerBySession.get(sessionId)
  if (flushTimer) {
    clearTimeout(flushTimer)
    thinkingFlushTimerBySession.delete(sessionId)
  }
  pendingThinkingDeltaBySession.delete(sessionId)
}

function applyPendingThinkingDeltaToMessages(messages: UIMessage[], text: string): UIMessage[] {
  if (!text) return messages
  const lastIndex = findStreamMergeTargetIndex(messages)
  const last = lastIndex >= 0 ? messages[lastIndex] : undefined
  if (!last || last.type !== 'thinking') return messages
  const updated = [...messages]
  updated[lastIndex] = {
    ...last,
    content: joinThinkingContent(last.content, text, false),
  }
  return updated
}

function consumePendingDelta(sessionId: string): string {
  const flushTimer = flushTimerBySession.get(sessionId)
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimerBySession.delete(sessionId)
  }
  const text = pendingDeltaBySession.get(sessionId) ?? ''
  pendingDeltaBySession.delete(sessionId)
  return text
}

function appendPendingDelta(sessionId: string, text: string): void {
  pendingDeltaBySession.set(
    sessionId,
    `${pendingDeltaBySession.get(sessionId) ?? ''}${text}`,
  )
}

function clearPendingDelta(sessionId: string): void {
  const flushTimer = flushTimerBySession.get(sessionId)
  if (flushTimer) {
    clearTimeout(flushTimer)
    flushTimerBySession.delete(sessionId)
  }
  pendingDeltaBySession.delete(sessionId)
}

function consumePendingToolInputDelta(sessionId: string): string {
  const flushTimer = toolInputFlushTimerBySession.get(sessionId)
  if (flushTimer) {
    clearTimeout(flushTimer)
    toolInputFlushTimerBySession.delete(sessionId)
  }
  const text = pendingToolInputDeltaBySession.get(sessionId) ?? ''
  pendingToolInputDeltaBySession.delete(sessionId)
  return text
}

function appendPendingToolInputDelta(sessionId: string, text: string): void {
  pendingToolInputDeltaBySession.set(
    sessionId,
    `${pendingToolInputDeltaBySession.get(sessionId) ?? ''}${text}`,
  )
}

function clearPendingToolInputDelta(sessionId: string): void {
  const flushTimer = toolInputFlushTimerBySession.get(sessionId)
  if (flushTimer) {
    clearTimeout(flushTimer)
    toolInputFlushTimerBySession.delete(sessionId)
  }
  pendingToolInputDeltaBySession.delete(sessionId)
}

/**
 * 后台（异步）子 agent 的工具活动会带着 parentToolUseId 冒泡进主消息流，但
 * 渲染层把它们折叠进父 agent 卡片、不在主流单独显示（MessageList 的
 * childToolCallsByParent）。合并流式块时必须跳过这些"隐形"消息去看真正的上一
 * 条主流消息，否则主 agent 一段连续的 thinking / 正文会被它们切成好几块 ——
 * 块之间还什么都不显示（#1108）。
 */
function findStreamMergeTargetIndex(messages: UIMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    const isBubbledChildActivity =
      (message.type === 'tool_use' || message.type === 'tool_result') &&
      Boolean(message.parentToolUseId)
    if (!isBubbledChildActivity) return index
  }
  return -1
}

function appendAssistantTextMessage(
  messages: UIMessage[],
  content: string,
  timestamp: number,
  model?: string,
  transcriptMessageId?: string,
): UIMessage[] {
  const trimmedContent = content.trim()
  if (!trimmedContent) return messages

  const lastIndex = findStreamMergeTargetIndex(messages)
  const last = lastIndex >= 0 ? messages[lastIndex] : undefined
  // Wake/reconnect replay can resend persisted assistant text without a
  // transcript id. Ignore chunks that are already present in the hydrated tail.
  if (
    last?.type === 'assistant_text' &&
    last.transcriptMessageId &&
    !transcriptMessageId &&
    last.content.trim().includes(trimmedContent)
  ) {
    return messages
  }
  // 这里曾经还有一道守卫：扫描整个 messages，只要某条 hydrated 回复与来文逐字相同
  // 就丢弃。它必须去掉 —— 内容相等原理上区分不了「重放」和「模型真的又答了一遍同样
  // 的话」。一轮里出现两次「好的」、两次「完成了」、两次同样的一行命令输出毫不稀奇，
  // 而 mergeRestoredTranscriptMessageIds 会按逐字相同把 transcript id 回填到 live
  // 消息上，于是第一条就成了第二条的毒药。用户眼看着流式输出完的回复会在
  // message_complete 时凭空消失，且没有任何路径能找回来。
  //
  // d39e82b62 试过把扫描限定在当前轮次，被 3a630db11 回退：同轮重复照样丢，而且
  // 尾部只要有一条 user_text 就让守卫彻底失效。换任何扫描边界都不成立。
  //
  // 真正挡住重放的是服务端按 uuid 去重（conversationService.isReplayedSdkMessage，
  // 与这道守卫同一个提交 de52656bb 加入）。那里的容量是 2000 条 uuid，而 de52656bb
  // 记录的最坏情况是 858 条消息重放 31 次 —— 858 < 2000，整个重放窗口都在集合里，
  // 逐条按身份挡掉。上面那道尾部子串守卫保留：它只在尾部仍是那条 hydrated 消息时
  // 才生效，够不到一轮之内被工具调用隔开的重复。
  const canMergeIntoLast =
    last?.type === 'assistant_text' &&
    (
      transcriptMessageId
        ? last.transcriptMessageId === transcriptMessageId
        : !last.transcriptMessageId
    )
  if (canMergeIntoLast) {
    const merged: UIMessage = {
      ...last,
      content: last.content + content,
      ...(model ?? last.model ? { model: model ?? last.model } : {}),
      ...(transcriptMessageId ?? last.transcriptMessageId
        ? { transcriptMessageId: transcriptMessageId ?? last.transcriptMessageId }
        : {}),
    }
    const next = [...messages]
    next[lastIndex] = merged
    return next
  }

  return [
    ...messages,
    {
      id: nextId(),
      type: 'assistant_text',
      content,
      timestamp,
      ...(transcriptMessageId ? { transcriptMessageId } : {}),
      ...(model ? { model } : {}),
    },
  ]
}

function extractCompactSummaryContent(content: unknown): string | null {
  if (typeof content !== 'string') return null
  const trimmed = content.trim()
  if (!trimmed.startsWith(COMPACT_SUMMARY_PREFIX)) return null

  let summary = trimmed.slice(COMPACT_SUMMARY_PREFIX.length).trim()
  for (const marker of COMPACT_SUMMARY_CUTOFFS) {
    const index = summary.indexOf(marker)
    if (index >= 0) {
      summary = summary.slice(0, index).trim()
    }
  }
  return summary || null
}

function compactMetadataFromUnknown(data: unknown): Pick<CompactSummaryMessage, 'trigger' | 'preTokens' | 'messagesSummarized'> {
  if (!data || typeof data !== 'object') return {}
  const record = data as Record<string, unknown>
  const trigger = record.trigger === 'manual' || record.trigger === 'auto'
    ? record.trigger
    : undefined
  const preTokens = typeof record.preTokens === 'number'
    ? record.preTokens
    : typeof record.pre_tokens === 'number'
      ? record.pre_tokens
      : undefined
  const messagesSummarized = typeof record.messagesSummarized === 'number'
    ? record.messagesSummarized
    : typeof record.messages_summarized === 'number'
      ? record.messages_summarized
      : undefined

  return {
    ...(trigger ? { trigger } : {}),
    ...(preTokens !== undefined ? { preTokens } : {}),
    ...(messagesSummarized !== undefined ? { messagesSummarized } : {}),
  }
}

function appendOrUpdateTailCompactSummary(
  messages: UIMessage[],
  update: Partial<Omit<CompactSummaryMessage, 'id' | 'type' | 'timestamp'>>,
  timestamp: number,
): UIMessage[] {
  const existingIndex = messages.length - 1
  const existingMessage = messages[existingIndex]
  if (existingMessage?.type === 'compact_summary') {
    const existing = existingMessage
    const next: CompactSummaryMessage = {
      ...existing,
      ...update,
      title: update.title ?? existing.title,
      timestamp: existing.timestamp,
    }
    // Live progress belongs to a running compaction only; a finished divider
    // must not keep showing how far the summary had streamed.
    if (next.phase !== 'compacting') delete next.outputChars
    return [
      ...messages.slice(0, existingIndex),
      next,
      ...messages.slice(existingIndex + 1),
    ]
  }

  return [
    ...messages,
    {
      id: nextId(),
      type: 'compact_summary',
      title: update.title ?? 'Context compacted',
      ...update,
      timestamp,
    },
  ]
}

function normalizeCompactOutputChars(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined
}

/**
 * Starts or refreshes the tail "compacting" divider from a `status` event.
 * The divider's timestamp is the compaction start, so a status that continues
 * a running compaction updates it in place, while any other tail (including a
 * divider of an already finished compaction) gets a fresh divider. A status
 * without progress keeps the last known count of the running compaction.
 */
function upsertCompactingSummaryFromStatus(
  messages: UIMessage[],
  progress: CompactProgress | undefined,
  timestamp: number,
): UIMessage[] {
  const tail = messages[messages.length - 1]
  const continuing = tail?.type === 'compact_summary' && tail.phase === 'compacting'
  const outputChars = normalizeCompactOutputChars(progress?.outputChars)
    ?? (continuing ? tail.outputChars : undefined)
  const update = {
    title: 'Context compacted',
    phase: 'compacting' as const,
    ...(outputChars !== undefined ? { outputChars } : {}),
  }
  if (continuing) return appendOrUpdateTailCompactSummary(messages, update, timestamp)
  return [
    ...messages,
    {
      id: nextId(),
      type: 'compact_summary',
      ...update,
      timestamp,
    },
  ]
}

function dropTailCompactingCompactSummary(messages: UIMessage[]): UIMessage[] {
  const tail = messages[messages.length - 1]
  if (tail?.type === 'compact_summary' && tail.phase === 'compacting') {
    return messages.slice(0, -1)
  }
  return messages
}

function upsertBackgroundTaskMessage(
  messages: UIMessage[],
  task: BackgroundAgentTask,
  timestamp: number,
): UIMessage[] {
  const isSameTaskMessage = (message: UIMessage) =>
    message.type === 'background_task' &&
    (message.task.taskId === task.taskId ||
      (task.workflowRunId && message.task.workflowRunId === task.workflowRunId) ||
      (task.toolUseId && message.task.toolUseId === task.toolUseId))

  if (isAgentBackgroundTask(task)) {
    return messages.filter((message) => !isSameTaskMessage(message))
  }

  const existingIndex = messages.findIndex((message) =>
    isSameTaskMessage(message))
  if (existingIndex === -1) {
    return [...messages, {
      id: `background-task-${task.taskId}`,
      type: 'background_task',
      task,
      timestamp,
    }]
  }

  const existingMessage = messages[existingIndex]
  if (existingMessage?.type !== 'background_task') return messages
  const replacement: UIMessage = {
    ...existingMessage,
    task:
      task.workflowRunId &&
      existingMessage.task.workflowRunId === task.workflowRunId &&
      existingMessage.task.taskId !== task.taskId
        ? task
        : { ...existingMessage.task, ...task },
    timestamp: existingMessage.timestamp || timestamp,
  }
  return messages.flatMap((message, index) => {
    if (index === existingIndex) return [replacement]
    return isSameTaskMessage(message) ? [] : [message]
  })
}

function buildBackgroundTaskSessionUpdate(
  session: PerSessionState,
  backgroundAgentTasks: Record<string, BackgroundAgentTask>,
  task: BackgroundAgentTask | undefined,
  timestamp: number,
): Partial<PerSessionState> {
  const messages = task
    ? upsertBackgroundTaskMessage(session.messages, task, timestamp)
    : session.messages

  return {
    backgroundAgentTasks,
    ...(messages !== session.messages ? { messages } : {}),
  }
}

function mergeBackgroundTaskMessages(
  messages: UIMessage[],
  tasks: Record<string, BackgroundAgentTask>,
): UIMessage[] {
  const merged = Object.values(tasks).reduce(
    (current, task) => upsertBackgroundTaskMessage(current, task, task.updatedAt),
    messages,
  )
  return [...merged].sort((a, b) => a.timestamp - b.timestamp)
}

function isAgentBackgroundTask(task: Pick<BackgroundAgentTask, 'taskType' | 'summary'>): boolean {
  if (task.taskType === 'local_agent' || task.taskType === 'remote_agent' || task.taskType === 'dream') {
    return true
  }
  return /^Agent (?:(?:"[^"]+" )?(completed|was stopped)|(?:"[^"]+" )?failed(?::|$))/.test(
    task.summary ?? '',
  )
}

function isCancellableSubagentTask(task: BackgroundAgentTask): boolean {
  return task.status === 'running' && (
    task.taskType === 'local_agent' || task.taskType === 'remote_agent'
  )
}

function mergeRestoredTerminalGoalEvents(
  messages: UIMessage[],
  restoredMessages: UIMessage[],
): UIMessage[] {
  const existingKeys = new Set(messages
    .filter((message): message is Extract<UIMessage, { type: 'goal_event' }> =>
      message.type === 'goal_event')
    .map((message) => `${message.action}:${message.message ?? ''}:${message.objective ?? ''}`))

  const missingTerminalEvents = restoredMessages.filter((
    message,
  ): message is Extract<UIMessage, { type: 'goal_event' }> =>
    message.type === 'goal_event' &&
    (message.action === 'completed' || message.action === 'cleared') &&
    !existingKeys.has(`${message.action}:${message.message ?? ''}:${message.objective ?? ''}`))

  return missingTerminalEvents.length > 0
    ? [...messages, ...missingTerminalEvents]
    : messages
}

function mergeRestoredTranscriptMessageIds(
  messages: UIMessage[],
  restoredMessages: UIMessage[],
): UIMessage[] {
  const restoredCandidates = restoredMessages.filter((
    message,
  ): message is Extract<UIMessage, { type: 'user_text' | 'assistant_text' }> =>
    (message.type === 'user_text' || message.type === 'assistant_text') &&
    typeof message.transcriptMessageId === 'string' &&
    message.transcriptMessageId.length > 0)

  if (restoredCandidates.length === 0) return messages

  const claimedTranscriptMessageIds = new Set(messages.flatMap((message) => (
    (message.type === 'user_text' || message.type === 'assistant_text') &&
    message.transcriptMessageId
      ? [message.transcriptMessageId]
      : []
  )))
  let restoredCursor = 0
  let currentTurnAssistantTranscriptIds = new Set<string>()
  let changed = false
  const merged = messages.map((message) => {
    if (message.type !== 'user_text' && message.type !== 'assistant_text') {
      return message
    }

    if (message.type === 'user_text') {
      currentTurnAssistantTranscriptIds = new Set<string>()
    }

    if (message.transcriptMessageId) {
      const anchorIndex = restoredCandidates.findIndex((candidate, index) =>
        index >= restoredCursor &&
        candidate.transcriptMessageId === message.transcriptMessageId)
      if (anchorIndex >= 0) restoredCursor = anchorIndex + 1
      if (message.type === 'assistant_text') {
        currentTurnAssistantTranscriptIds.add(message.transcriptMessageId)
      }
      return message
    }

    let matchIndex = restoredCandidates.findIndex((candidate, index) =>
      index >= restoredCursor &&
      !claimedTranscriptMessageIds.has(candidate.transcriptMessageId!) &&
      candidate.type === message.type &&
      candidate.content.trim() === message.content.trim())

    // A repeated reply in the same turn is a replay only when that turn already
    // claimed the matching transcript id. A new user message resets this set, so
    // an identical later turn can still claim its own distinct transcript ids.
    if (matchIndex === -1 && message.type === 'assistant_text') {
      matchIndex = restoredCandidates.findIndex((candidate) =>
        candidate.type === message.type &&
        currentTurnAssistantTranscriptIds.has(candidate.transcriptMessageId!) &&
        candidate.content.trim() === message.content.trim())
    }

    if (matchIndex === -1) return message

    const transcriptMessageId = restoredCandidates[matchIndex]!.transcriptMessageId!
    if (!claimedTranscriptMessageIds.has(transcriptMessageId)) {
      restoredCursor = matchIndex + 1
      claimedTranscriptMessageIds.add(transcriptMessageId)
    }
    if (message.type === 'assistant_text') {
      currentTurnAssistantTranscriptIds.add(transcriptMessageId)
    }
    changed = true
    return {
      ...message,
      transcriptMessageId,
    }
  })

  return changed ? merged : messages
}

function dropDuplicateTranscriptTextMessages(messages: UIMessage[]): UIMessage[] {
  const seen = new Set<string>()
  const deduped: UIMessage[] = []
  let changed = false

  for (const message of messages) {
    if (
      (message.type === 'user_text' || message.type === 'assistant_text') &&
      message.transcriptMessageId
    ) {
      const key = `${message.type}:${message.transcriptMessageId}:${message.content.trim()}`
      if (seen.has(key)) {
        changed = true
        continue
      }
      seen.add(key)
    }

    deduped.push(message)
  }

  return changed ? deduped : messages
}

function collapseDuplicateStoppedStatuses(messages: UIMessage[]): UIMessage[] {
  let changed = false
  const collapsed: UIMessage[] = []
  for (const message of messages) {
    const previous = collapsed.at(-1)
    if (message.type === 'system' && message.generationStopped &&
      previous?.type === 'system' && previous.generationStopped) {
      changed = true
      if (message.transcriptMessageId && !previous.transcriptMessageId) {
        collapsed[collapsed.length - 1] = message
      }
      continue
    }
    collapsed.push(message)
  }
  return changed ? collapsed : messages
}

type ParentLinkedToolMessage = Extract<
  UIMessage,
  { type: 'tool_use' | 'tool_result' }
>

type ParentLinkedToolMergeRecord = {
  toolUseId: string
  messageTypes: Set<ParentLinkedToolMessage['type']>
  liveMessages: Partial<
    Record<ParentLinkedToolMessage['type'], ParentLinkedToolMessage>
  >
}

function parentLinkedToolIdentity(message: UIMessage): {
  parentToolUseId: string
  originalToolUseId: string
  messageType: ParentLinkedToolMessage['type']
} | null {
  if (
    (message.type !== 'tool_use' && message.type !== 'tool_result') ||
    !message.parentToolUseId
  ) {
    return null
  }
  return {
    parentToolUseId: message.parentToolUseId,
    originalToolUseId: message.originalToolUseId ?? message.toolUseId,
    messageType: message.type,
  }
}

function mergeRestoredParentToolMessages(
  messages: UIMessage[],
  restoredMessages: UIMessage[],
): UIMessage[] {
  const liveToolUseIds = new Set<string>()
  const recordsByParent = new Map<
    string,
    Map<string, ParentLinkedToolMergeRecord>
  >()

  for (const message of messages) {
    if (message.type === 'tool_use') liveToolUseIds.add(message.toolUseId)
    const identity = parentLinkedToolIdentity(message)
    if (!identity) continue
    const toolMessage = message as ParentLinkedToolMessage

    let parentRecords = recordsByParent.get(identity.parentToolUseId)
    if (!parentRecords) {
      parentRecords = new Map()
      recordsByParent.set(identity.parentToolUseId, parentRecords)
    }
    const existing = parentRecords.get(identity.originalToolUseId)
    if (existing) {
      existing.messageTypes.add(identity.messageType)
      existing.liveMessages[identity.messageType] = toolMessage
    } else {
      parentRecords.set(identity.originalToolUseId, {
        toolUseId: toolMessage.toolUseId,
        messageTypes: new Set([identity.messageType]),
        liveMessages: { [identity.messageType]: toolMessage },
      })
    }
  }

  const insertBefore = new Map<UIMessage, ParentLinkedToolMessage[]>()
  const insertAfter = new Map<UIMessage, ParentLinkedToolMessage[]>()
  const unanchored: ParentLinkedToolMessage[] = []

  for (const restoredMessage of restoredMessages) {
    const identity = parentLinkedToolIdentity(restoredMessage)
    if (!identity || !liveToolUseIds.has(identity.parentToolUseId)) continue

    let parentRecords = recordsByParent.get(identity.parentToolUseId)
    if (!parentRecords) {
      parentRecords = new Map()
      recordsByParent.set(identity.parentToolUseId, parentRecords)
    }
    const existing = parentRecords.get(identity.originalToolUseId)
    if (existing?.messageTypes.has(identity.messageType)) continue

    const restoredToolMessage = restoredMessage as ParentLinkedToolMessage
    const toolUseId = existing?.toolUseId ?? restoredToolMessage.toolUseId
    const recoveredMessage = toolUseId === restoredToolMessage.toolUseId
      ? restoredToolMessage
      : { ...restoredToolMessage, toolUseId }
    const counterpart = identity.messageType === 'tool_use'
      ? existing?.liveMessages.tool_result
      : existing?.liveMessages.tool_use

    if (counterpart) {
      const insertionMap = identity.messageType === 'tool_use'
        ? insertBefore
        : insertAfter
      const additions = insertionMap.get(counterpart) ?? []
      additions.push(recoveredMessage)
      insertionMap.set(counterpart, additions)
    } else {
      unanchored.push(recoveredMessage)
    }

    if (existing) {
      existing.messageTypes.add(identity.messageType)
    } else {
      parentRecords.set(identity.originalToolUseId, {
        toolUseId,
        messageTypes: new Set([identity.messageType]),
        liveMessages: {},
      })
    }
  }

  if (insertBefore.size === 0 && insertAfter.size === 0 && unanchored.length === 0) {
    return messages
  }

  const merged: UIMessage[] = []
  for (const message of messages) {
    merged.push(...(insertBefore.get(message) ?? []))
    merged.push(message)
    merged.push(...(insertAfter.get(message) ?? []))
  }
  merged.push(...unanchored)
  return merged
}

function mergeRestoredHistoryIntoLiveMessages(
  messages: UIMessage[],
  restoredMessages: UIMessage[],
): UIMessage[] {
  return collapseDuplicateStoppedStatuses(mergeRestoredTerminalGoalEvents(
    mergeRestoredParentToolMessages(
      dropDuplicateTranscriptTextMessages(
        mergeRestoredTranscriptMessageIds(messages, restoredMessages),
      ),
      restoredMessages,
    ),
    restoredMessages,
  ))
}

function nonEmptyHistoryIdentityPart(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function strongHistoryMessageIdentities(message: UIMessage): string[] {
  const identities: string[] = []
  const messageId = nonEmptyHistoryIdentityPart(message.id)
  if (messageId) identities.push(JSON.stringify(['ui', message.type, messageId]))

  if (
    (message.type === 'user_text' || message.type === 'assistant_text') &&
    nonEmptyHistoryIdentityPart(message.transcriptMessageId)
  ) {
    identities.push(JSON.stringify([
      'transcript',
      message.type,
      message.transcriptMessageId!.trim(),
      message.content.trim(),
    ]))
  }

  if (message.type === 'error' && nonEmptyHistoryIdentityPart(message.transcriptMessageId)) {
    identities.push(JSON.stringify(['transcript', 'error', message.transcriptMessageId!.trim()]))
  }

  if (message.type === 'tool_use' || message.type === 'tool_result') {
    const toolUseId = nonEmptyHistoryIdentityPart(message.originalToolUseId) ??
      nonEmptyHistoryIdentityPart(message.toolUseId)
    if (toolUseId) {
      identities.push(JSON.stringify([
        'tool',
        message.type,
        nonEmptyHistoryIdentityPart(message.parentToolUseId) ?? null,
        toolUseId,
      ]))
    }
  }

  if (message.type === 'background_task') {
    const taskId = nonEmptyHistoryIdentityPart(message.task.taskId)
    if (taskId) identities.push(`background-task:${taskId}`)
  }

  // The live notice and its transcript copy name the same finished tasks.
  if (message.type === 'system' && message.backgroundContinueTaskIds?.length) {
    identities.push(JSON.stringify(['background-continue', [...message.backgroundContinueTaskIds].sort()]))
  }

  if (message.type === 'permission_request') {
    const requestId = nonEmptyHistoryIdentityPart(message.requestId)
    if (requestId) identities.push(`permission-request:${requestId}`)
  }

  return identities
}

function rebaseStreamAttemptStartIndex(
  previousMessages: UIMessage[],
  messages: UIMessage[],
  startIndex: number | undefined,
): number | undefined {
  if (startIndex === undefined) return undefined
  // Cold hydration prepends durable rows and can replace a live tool's UI id.
  // Find the surviving attempt by unique identity so retry cleanup cannot
  // mistake recovered history for output from the failed stream attempt.
  const attemptIdentities = new Set(
    previousMessages.slice(startIndex).flatMap(strongHistoryMessageIdentities),
  )
  const matchingIndexes = new Map<string, number | null>()
  for (const [index, message] of messages.entries()) {
    for (const identity of strongHistoryMessageIdentities(message)) {
      if (!attemptIdentities.has(identity)) continue
      matchingIndexes.set(identity, matchingIndexes.has(identity) ? null : index)
    }
  }
  // With no surviving attempt rows, all restored rows precede future deltas.
  let rebasedIndex = messages.length
  for (const index of matchingIndexes.values()) {
    if (index !== null) rebasedIndex = Math.min(rebasedIndex, index)
  }
  return rebasedIndex
}

function didToolFieldChangeAfterRestoredBaseline<K extends keyof ToolCall>(
  liveMessage: ToolCall,
  previousRestoredMessage: ToolCall | undefined,
  field: K,
): boolean {
  return !previousRestoredMessage ||
    !Object.is(liveMessage[field], previousRestoredMessage[field])
}

function mergePendingToolInputDelta(
  restoredInput: unknown,
  previousRestoredInput: unknown,
  liveInput: unknown,
): unknown {
  if (
    !isRecord(restoredInput) ||
    !isRecord(previousRestoredInput) ||
    !isRecord(liveInput)
  ) {
    return liveInput === undefined ? restoredInput : liveInput
  }

  const merged = { ...restoredInput }
  const keys = new Set([
    ...Object.keys(previousRestoredInput),
    ...Object.keys(liveInput),
  ])
  for (const key of keys) {
    if (Object.is(previousRestoredInput[key], liveInput[key])) continue
    if (Object.prototype.hasOwnProperty.call(liveInput, key)) {
      merged[key] = liveInput[key]
    } else {
      delete merged[key]
    }
  }
  return merged
}

function mergeToolInputAfterRestoredBaseline(
  restoredMessage: ToolCall,
  liveMessage: ToolCall,
  previousRestoredMessage: ToolCall | undefined,
  liveInputChanged: boolean,
  livePartialInputChanged: boolean,
): unknown {
  if (!previousRestoredMessage) {
    if (
      liveMessage.isPending &&
      isRecord(restoredMessage.input) &&
      isRecord(liveMessage.input)
    ) {
      return { ...restoredMessage.input, ...liveMessage.input }
    }
    return liveMessage.input === undefined
      ? restoredMessage.input
      : liveMessage.input
  }

  // A non-stopped terminal row came from an authoritative complete/permission
  // event. Its input is newer even if the producer inherited a stale preview.
  if (
    liveMessage.isPending === false &&
    liveMessage.status !== 'stopped' &&
    liveInputChanged &&
    liveMessage.input !== undefined
  ) {
    return liveMessage.input
  }

  // A partial preview copies untouched keys from L1. Rebuild it over L2 so
  // only fields present in the live JSON fragment can outrank newer durable
  // values; an empty content_start preview carries no payload delta at all.
  if (livePartialInputChanged && liveMessage.partialInput !== undefined) {
    return liveMessage.partialInput.trim()
      ? buildPartialToolInputPreview(liveMessage.partialInput, restoredMessage.input)
      : restoredMessage.input
  }
  if (!liveInputChanged) return restoredMessage.input
  if (liveMessage.input === undefined) return restoredMessage.input
  return liveMessage.isPending
    ? mergePendingToolInputDelta(
        restoredMessage.input,
        previousRestoredMessage.input,
        liveMessage.input,
      )
    : liveMessage.input
}

function overlayLiveHistoryMessage(
  restoredMessage: UIMessage,
  liveMessage: UIMessage,
  previousRestoredMessage?: UIMessage,
): UIMessage {
  if (restoredMessage.type === 'tool_use' && liveMessage.type === 'tool_use') {
    const previousRestoredTool = previousRestoredMessage?.type === 'tool_use'
      ? previousRestoredMessage
      : undefined
    const liveToolNameChanged = didToolFieldChangeAfterRestoredBaseline(
      liveMessage,
      previousRestoredTool,
      'toolName',
    )
    const liveToolName = liveToolNameChanged ? liveMessage.toolName.trim() : ''
    const liveInputChanged = didToolFieldChangeAfterRestoredBaseline(
      liveMessage,
      previousRestoredTool,
      'input',
    )
    const livePartialInputChanged = didToolFieldChangeAfterRestoredBaseline(
      liveMessage,
      previousRestoredTool,
      'partialInput',
    )
    const input = mergeToolInputAfterRestoredBaseline(
      restoredMessage,
      liveMessage,
      previousRestoredTool,
      liveInputChanged,
      livePartialInputChanged,
    )
    const isPendingChanged = didToolFieldChangeAfterRestoredBaseline(
      liveMessage,
      previousRestoredTool,
      'isPending',
    )
    const statusChanged = didToolFieldChangeAfterRestoredBaseline(
      liveMessage,
      previousRestoredTool,
      'status',
    )
    const mergedIsPending = previousRestoredTool && !isPendingChanged
      ? restoredMessage.isPending
      : liveMessage.isPending ?? restoredMessage.isPending
    const status = previousRestoredTool
      ? statusChanged
        ? liveMessage.status
        : restoredMessage.status
      : liveMessage.status ?? restoredMessage.status
    const isPending = status === 'stopped' ? false : mergedIsPending
    const partialInput = isPending === false || status === 'stopped'
      ? undefined
      : previousRestoredTool && !livePartialInputChanged
        ? restoredMessage.partialInput
        : previousRestoredTool
          ? liveMessage.partialInput
          : liveMessage.partialInput ?? restoredMessage.partialInput
    const originalToolUseIdChanged = didToolFieldChangeAfterRestoredBaseline(
      liveMessage,
      previousRestoredTool,
      'originalToolUseId',
    )
    const parentToolUseIdChanged = didToolFieldChangeAfterRestoredBaseline(
      liveMessage,
      previousRestoredTool,
      'parentToolUseId',
    )
    return {
      ...restoredMessage,
      toolName: liveToolName && liveToolName !== 'unknown'
        ? liveMessage.toolName
        : restoredMessage.toolName,
      toolUseId: nonEmptyHistoryIdentityPart(liveMessage.toolUseId)
        ? liveMessage.toolUseId
        : restoredMessage.toolUseId,
      originalToolUseId:
        originalToolUseIdChanged &&
        nonEmptyHistoryIdentityPart(liveMessage.originalToolUseId)
          ? liveMessage.originalToolUseId
          : restoredMessage.originalToolUseId,
      parentToolUseId:
        parentToolUseIdChanged &&
        nonEmptyHistoryIdentityPart(liveMessage.parentToolUseId)
          ? liveMessage.parentToolUseId
          : restoredMessage.parentToolUseId,
      input,
      isPending,
      status,
      partialInput,
      id: restoredMessage.id,
      timestamp: restoredMessage.timestamp,
    }
  }
  if (restoredMessage.type === 'tool_result' && liveMessage.type === 'tool_result') {
    const durationMs = restoredMessage.durationMs ?? liveMessage.durationMs
    return {
      ...restoredMessage,
      toolUseId: nonEmptyHistoryIdentityPart(liveMessage.toolUseId)
        ? liveMessage.toolUseId
        : restoredMessage.toolUseId,
      originalToolUseId:
        liveMessage.originalToolUseId ?? restoredMessage.originalToolUseId,
      parentToolUseId: liveMessage.parentToolUseId ?? restoredMessage.parentToolUseId,
      content: liveMessage.content === undefined
        ? restoredMessage.content
        : liveMessage.content,
      isError: liveMessage.isError,
      ...(durationMs !== undefined ? { durationMs } : {}),
      id: restoredMessage.id,
      timestamp: restoredMessage.timestamp,
    }
  }
  return restoredMessage
}

type CoalescibleProseMessage = Extract<UIMessage, { type: 'thinking' | 'assistant_text' | 'user_text' }>

function isCoalescibleProse(message: UIMessage): message is CoalescibleProseMessage {
  return message.type === 'thinking' ||
    message.type === 'assistant_text' ||
    message.type === 'user_text'
}

function sameRestoredProse(live: CoalescibleProseMessage, restored: UIMessage): boolean {
  if (restored.type !== live.type) return false
  // Live thinking concatenates consecutive streamed blocks while history joins
  // them with blank lines, so only the non-whitespace text identifies it.
  if (live.type === 'thinking') {
    return live.content.replace(/\s+/g, '') === restored.content.replace(/\s+/g, '')
  }
  return live.content.trim() === restored.content.trim()
}

/**
 * Thinking has no durable identity, and live text only carries a transcript id
 * once an unchanged cache was hydrated. Without this pass a cold merge keeps
 * the live copy beside its durable copy (issue #1476). A live row is the same
 * output only when both lists put it in the same gap between shared rows and
 * the same number of user turns away from that shared row; equal prose with no
 * shared anchor may still be a genuine newer reply and stays separate.
 */
function coalesceAnchoredLiveProse(
  merged: UIMessage[],
  liveIndexes: number[],
  restoredCount: number,
): void {
  const claimed = new Set(liveIndexes.filter((index) => index < restoredCount))
  const countUserRows = (rows: UIMessage[]) =>
    rows.reduce((count, row) => count + (row.type === 'user_text' ? 1 : 0), 0)
  const liveRowsBetween = (from: number, to: number) =>
    liveIndexes.slice(from, to).map((index) => merged[index]!)

  let previousAnchorOffset = -1
  for (let offset = 0; offset < liveIndexes.length; offset++) {
    const index = liveIndexes[offset]!
    if (index < restoredCount) {
      previousAnchorOffset = offset
      continue
    }
    const liveMessage = merged[index]!
    if (!isCoalescibleProse(liveMessage)) continue

    let nextAnchorOffset = offset + 1
    while (
      nextAnchorOffset < liveIndexes.length &&
      liveIndexes[nextAnchorOffset]! >= restoredCount
    ) nextAnchorOffset++
    const hasNextAnchor = nextAnchorOffset < liveIndexes.length
    if (previousAnchorOffset < 0 && !hasNextAnchor) continue

    const lowerBound = previousAnchorOffset < 0 ? -1 : liveIndexes[previousAnchorOffset]!
    const upperBound = hasNextAnchor ? liveIndexes[nextAnchorOffset]! : restoredCount
    if (upperBound <= lowerBound) continue

    // Count user turns from the preceding shared row when there is one,
    // otherwise back from the following shared row.
    const liveTurnDistance = previousAnchorOffset >= 0
      ? countUserRows(liveRowsBetween(previousAnchorOffset + 1, offset))
      : countUserRows(liveRowsBetween(offset + 1, nextAnchorOffset))
    let matchedIndex: number | undefined
    for (let candidate = lowerBound + 1; candidate < upperBound; candidate++) {
      if (claimed.has(candidate) || !sameRestoredProse(liveMessage, merged[candidate]!)) continue
      const restoredTurnDistance = previousAnchorOffset >= 0
        ? countUserRows(merged.slice(lowerBound + 1, candidate))
        : countUserRows(merged.slice(candidate + 1, upperBound))
      if (restoredTurnDistance !== liveTurnDistance) continue
      matchedIndex = candidate
      break
    }
    if (matchedIndex === undefined) continue

    claimed.add(matchedIndex)
    liveIndexes[offset] = matchedIndex
    previousAnchorOffset = offset
  }
}

function mergeRestoredErrorTranscriptIds(
  messages: UIMessage[],
  restoredMessages: UIMessage[],
): UIMessage[] {
  const restoredErrors = restoredMessages.filter((
    message,
  ): message is Extract<UIMessage, { type: 'error' }> =>
    message.type === 'error' &&
    typeof message.transcriptMessageId === 'string' &&
    message.transcriptMessageId.length > 0)

  if (restoredErrors.length === 0) return messages

  const claimedErrorIds = new Set(messages.flatMap((message) => (
    message.type === 'error' && message.transcriptMessageId
      ? [message.transcriptMessageId]
      : []
  )))
  let restoredCursor = 0
  let changed = false
  const merged = messages.map((message) => {
    if (message.type !== 'error') return message
    if (message.transcriptMessageId) {
      const anchorIndex = restoredErrors.findIndex((candidate, index) =>
        index >= restoredCursor &&
        candidate.transcriptMessageId === message.transcriptMessageId)
      if (anchorIndex >= 0) restoredCursor = anchorIndex + 1
      return message
    }
    const matchIndex = restoredErrors.findIndex((candidate, index) =>
      index >= restoredCursor &&
      !claimedErrorIds.has(candidate.transcriptMessageId!) &&
      candidate.message.trim() === message.message.trim())
    if (matchIndex === -1) return message
    const transcriptMessageId = restoredErrors[matchIndex]!.transcriptMessageId!
    restoredCursor = matchIndex + 1
    claimedErrorIds.add(transcriptMessageId)
    changed = true
    return {
      ...message,
      transcriptMessageId,
    }
  })

  return changed ? merged : messages
}

function mergeNonDestructiveHistoryReload(
  restoredMessages: UIMessage[],
  liveMessages: UIMessage[],
  liveGoalEventsWhileLoading: UIMessage[],
): UIMessage[] {
  const liveGoalEventIds = new Set(liveGoalEventsWhileLoading.map((message) => message.id))
  const matchedLive = dropDuplicateTranscriptTextMessages(
    mergeRestoredErrorTranscriptIds(
      mergeRestoredTranscriptMessageIds(liveMessages, restoredMessages),
      restoredMessages,
    ),
  )
  // Durable foreground output (assistant text, thinking, tool calls/results)
  // comes from disk on an idle reload, while transient client-only rows —
  // startup/turn errors that are never written to JSONL, unconfirmed user
  // prompts from a failed start, stopped notices, and task summaries — must
  // survive background refreshes instead of flashing the chat back to empty.
  const preservedLive = matchedLive.filter((message) => {
    if (message.type === 'error') return true
    if (message.type === 'user_text') {
      return message.awaitingReplay === true || Boolean(message.transcriptMessageId)
    }
    if (message.type === 'task_summary') return true
    if (message.type === 'system') {
      return message.generationStopped === true || Boolean(message.backgroundContinueTaskIds?.length)
    }
    if (message.type === 'goal_event') return liveGoalEventIds.has(message.id)
    return false
  })
  if (preservedLive.length === 0) return restoredMessages
  return mergeColdRestoredHistoryIntoLiveMessages(restoredMessages, preservedLive)
}

function mergeColdRestoredHistoryIntoLiveMessages(
  restoredMessages: UIMessage[],
  liveMessages: UIMessage[],
  previousRestoredMessagesById?: ReadonlyMap<string, UIMessage>,
): UIMessage[] {
  // A live event can arrive after loadHistory starts but before its fetch
  // resolves. Use durable history as the ordered base and only coalesce rows
  // with stable identities. Equal id-less prose may be a genuine newer turn,
  // so a temporary duplicate is safer than dropping user-visible output.
  const merged = [...restoredMessages]
  const liveIndexes: number[] = []
  const messageIndexesByIdentity = new Map<string, number | null>()
  const recordIdentity = (identity: string, index: number) => {
    if (!messageIndexesByIdentity.has(identity)) {
      messageIndexesByIdentity.set(identity, index)
      return
    }
    if (messageIndexesByIdentity.get(identity) !== index) {
      messageIndexesByIdentity.set(identity, null)
    }
  }

  for (const [index, message] of merged.entries()) {
    for (const identity of strongHistoryMessageIdentities(message)) {
      recordIdentity(identity, index)
    }
  }

  for (const liveMessage of liveMessages) {
    const identities = strongHistoryMessageIdentities(liveMessage)
    const identityTargets = identities.reduce<Array<number | null>>((targets, identity) => {
      const target = messageIndexesByIdentity.get(identity)
      if (target !== undefined) targets.push(target)
      return targets
    }, [])
    const matchedIndexes = new Set(identityTargets.filter(
      (index): index is number => index !== null,
    ))
    const matchedIndex = !identityTargets.includes(null) && matchedIndexes.size === 1
      ? matchedIndexes.values().next().value
      : undefined

    if (matchedIndex === undefined) {
      const appendedIndex = merged.push(liveMessage) - 1
      liveIndexes.push(appendedIndex)
      for (const identity of identities) {
        recordIdentity(identity, appendedIndex)
      }
      continue
    }

    liveIndexes.push(matchedIndex)
    const overlaidMessage = overlayLiveHistoryMessage(
      merged[matchedIndex]!,
      liveMessage,
      previousRestoredMessagesById?.get(liveMessage.id),
    )
    merged[matchedIndex] = overlaidMessage
    const overlaidIdentities = new Set([
      ...identities,
      ...strongHistoryMessageIdentities(overlaidMessage),
    ])
    for (const identity of overlaidIdentities) {
      recordIdentity(identity, matchedIndex)
    }
  }

  const restoredCount = restoredMessages.length
  coalesceAnchoredLiveProse(merged, liveIndexes, restoredCount)

  // A bounded REST page is only a suffix of the transcript. Unmatched live
  // rows can be an older cached prefix, not just new output. Place them by
  // shared identities while leaving the durable page's order untouched.
  const earliestTimestamp = restoredMessages.reduce((earliest, message) =>
    Number.isFinite(message.timestamp) ? Math.min(earliest, message.timestamp) : earliest, Infinity)
  const olderPrefix = new Set<number>()
  for (const index of liveIndexes) {
    const timestamp = merged[index]!.timestamp
    if (index < restoredCount || !Number.isFinite(earliestTimestamp) ||
      !Number.isFinite(timestamp) || timestamp >= earliestTimestamp) break
    olderPrefix.add(index)
  }
  const beforeRows = new Map<number, UIMessage[]>()
  const placed = new Set<number>()
  let nextAnchor = restoredCount
  for (let offset = liveIndexes.length - 1; offset >= 0; offset--) {
    const index = liveIndexes[offset]!
    if (index < restoredCount) {
      nextAnchor = Math.min(nextAnchor, index)
      continue
    }
    if (placed.has(index)) continue
    placed.add(index)
    const message = merged[index]!
    // Only a disconnected leading prefix can use timestamps as a fallback.
    // Shared anchors take precedence over clocks, and a later cache row must
    // never jump ahead of an earlier one because its clock moved backwards.
    const before = nextAnchor === restoredCount && olderPrefix.has(index) ? 0 : nextAnchor
    const bucket = beforeRows.get(before) ?? []
    bucket.push(message)
    beforeRows.set(before, bucket)
  }
  const ordered: UIMessage[] = []
  for (let index = 0; index <= restoredCount; index++) {
    ordered.push(...(beforeRows.get(index)?.reverse() ?? []))
    if (index < restoredCount) ordered.push(merged[index]!)
  }
  return collapseDuplicateStoppedStatuses(ordered)
}

function needsTranscriptIdHydrationRetry(session: PerSessionState | undefined): boolean {
  if (!session || session.chatState !== 'idle') return false

  let currentTurnHasHydratedUser = false
  for (const message of session.messages) {
    if (message.type === 'user_text') {
      currentTurnHasHydratedUser = Boolean(message.transcriptMessageId)
      continue
    }
    if (
      currentTurnHasHydratedUser &&
      message.type === 'assistant_text' &&
      !message.transcriptMessageId
    ) {
      return true
    }
  }

  return false
}

function refreshCompletedTranscriptHistory(
  get: () => ChatStore,
  sessionId: string,
): void {
  const lifecycleGeneration = currentHistoryLifecycle(sessionId)
  void get().loadHistory(sessionId).then(() => {
    const session = get().sessions[sessionId]
    if (
      !isCurrentHistoryLifecycle(sessionId, lifecycleGeneration) ||
      session?.historyBootstrapDisabled === true ||
      session?.awaitingReconnectSync === true ||
      !needsTranscriptIdHydrationRetry(session)
    ) return
    setTimeout(() => {
      const retrySession = get().sessions[sessionId]
      if (
        !isCurrentHistoryLifecycle(sessionId, lifecycleGeneration) ||
        retrySession?.historyBootstrapDisabled === true ||
        retrySession?.awaitingReconnectSync === true ||
        !needsTranscriptIdHydrationRetry(retrySession)
      ) return
      void get().loadHistory(sessionId)
    }, 750)
  })
}

const collaborationHistoryRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const refreshSessionListCoalesced = createAsyncRefreshCoalescer(
  () => useSessionStore.getState().fetchSessions(),
)

/** Debounced idle-only transcript refetch for collaboration deliveries. */
function scheduleCollaborationHistoryRefresh(sessionId: string): void {
  if (collaborationHistoryRefreshTimers.has(sessionId)) return
  collaborationHistoryRefreshTimers.set(sessionId, setTimeout(() => {
    collaborationHistoryRefreshTimers.delete(sessionId)
    const store = useChatStore.getState()
    const session = store.sessions[sessionId]
    if (!session || session.chatState !== 'idle') return
    if (session.historyBootstrapDisabled === true || session.awaitingReconnectSync === true) return
    void store.reloadHistory(
      sessionId,
      {
        messages: session.messages,
        backgroundAgentTasks: session.backgroundAgentTasks,
      },
      { preserveLiveMessages: true },
    )
  }, 1200))
}

// ─── Transcripts written by another process (a terminal CLI run) ─────────────

/** Collapses a CLI append burst into one refresh; 4s is a floor, not a delay. */
export const EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS = 1_200
export const EXTERNAL_TRANSCRIPT_REFRESH_MIN_INTERVAL_MS = 4_000

const externalTranscriptRefreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
const externalTranscriptRefreshStartedAt = new Map<string, number>()
const externalTranscriptProbes = new Map<string, AbortController>()

type TranscriptProbeResult = 'changed' | 'unchanged' | 'unknown'

/**
 * Reads only what was appended since the loaded tail. The server's follow
 * cursor is the cheap probe: anchored hashes plus the new records, instead of
 * the whole transcript a full reload would re-read.
 */
async function probeExternalTranscriptTail(
  sessionId: string,
  signal: AbortSignal,
): Promise<TranscriptProbeResult> {
  const cursor = useChatStore.getState().sessions[sessionId]?.historyPage?.tailCursor
  if (!cursor) return 'unknown'
  try {
    const page = await sessionsApi.getHistoryPage(sessionId, { cursor }, { signal })
    // A server that predates the follow cursor answers without a new tail
    // cursor: the records are not trustworthy, so fall back to a full reload.
    if (!page.page?.tailCursor) return 'changed'
    if (page.messages.length > 0) return 'changed'
    return page.page.tailComplete === false ? 'unknown' : 'unchanged'
  } catch (error) {
    if (signal.aborted) return 'unknown'
    // The transcript was rewritten (compaction, rewind): reload the newest page.
    if (error instanceof ApiError && error.status === 409) return 'changed'
    return 'unknown'
  }
}

/**
 * Refetches a session whose transcript another process appended to. The WS
 * hint and the visible-tab poll both land here; only an idle session with a
 * live socket is refreshed, because a running turn owns the timeline and its
 * own completion path already reloads.
 */
async function runExternalTranscriptRefresh(
  sessionId: string,
  probeFailure: 'reload' | 'wait',
): Promise<void> {
  const session = useChatStore.getState().sessions[sessionId]
  if (!session || isSideChatSession(sessionId)) return
  if (session.historyBootstrapDisabled === true || session.awaitingReconnectSync === true) return
  if (session.chatState !== 'idle') return

  const since = Date.now() - (externalTranscriptRefreshStartedAt.get(sessionId) ?? 0)
  if (since < EXTERNAL_TRANSCRIPT_REFRESH_MIN_INTERVAL_MS) {
    // Trailing call so the last append of a burst still lands.
    if (!externalTranscriptRefreshTimers.has(sessionId)) {
      externalTranscriptRefreshTimers.set(sessionId, setTimeout(() => {
        externalTranscriptRefreshTimers.delete(sessionId)
        void runExternalTranscriptRefresh(sessionId, probeFailure)
      }, EXTERNAL_TRANSCRIPT_REFRESH_MIN_INTERVAL_MS - since))
    }
    return
  }
  externalTranscriptRefreshStartedAt.set(sessionId, Date.now())

  const controller = new AbortController()
  externalTranscriptProbes.get(sessionId)?.abort()
  externalTranscriptProbes.set(sessionId, controller)
  try {
    const probe = await probeExternalTranscriptTail(sessionId, controller.signal)
    if (controller.signal.aborted || probe === 'unchanged') return
    if (probe === 'unknown' && probeFailure === 'wait') return
    const current = useChatStore.getState().sessions[sessionId]
    if (!current || current.chatState !== 'idle') return
    if (current.historyBootstrapDisabled === true || current.awaitingReconnectSync === true) return
    await useChatStore.getState().reloadHistory(
      sessionId,
      {
        messages: current.messages,
        backgroundAgentTasks: current.backgroundAgentTasks,
      },
      { preserveLiveMessages: true },
    )
  } catch {
    // Leave the loaded transcript in place; the next hint or poll retries.
  } finally {
    if (externalTranscriptProbes.get(sessionId) === controller) {
      externalTranscriptProbes.delete(sessionId)
    }
  }
}

/** Entry point for the server's `session_transcript_changed` hint. */
export function scheduleExternalTranscriptRefresh(sessionId: string): void {
  if (externalTranscriptRefreshTimers.has(sessionId)) return
  externalTranscriptRefreshTimers.set(sessionId, setTimeout(() => {
    externalTranscriptRefreshTimers.delete(sessionId)
    void runExternalTranscriptRefresh(sessionId, 'reload')
  }, EXTERNAL_TRANSCRIPT_REFRESH_DEBOUNCE_MS))
}

/**
 * Entry point for the visible-tab fallback poll. It exists because the hint is
 * best effort: the index can be off, its watcher can fail on a network volume,
 * and an older server never sends the frame at all.
 */
export function pollExternalTranscript(sessionId: string): void {
  void runExternalTranscriptRefresh(sessionId, 'wait')
}

function reconcileCompletedTranscriptHistory(
  get: () => ChatStore,
  sessionId: string,
  replaceHistory: boolean,
): void {
  const session = get().sessions[sessionId]
  if (
    !session ||
    session.historyBootstrapDisabled === true ||
    session.awaitingReconnectSync === true
  ) return

  if (!replaceHistory) {
    refreshCompletedTranscriptHistory(get, sessionId)
    return
  }

  void get().reloadHistory(
    sessionId,
    {
      messages: session.messages,
      backgroundAgentTasks: session.backgroundAgentTasks,
    },
    { preserveLiveMessages: true },
  )
}

function normalizeMemoryEventFiles(data: unknown): MemoryEventFile[] {
  if (!data || typeof data !== 'object') return []
  const writtenPaths = (data as { writtenPaths?: unknown }).writtenPaths
  if (!Array.isArray(writtenPaths)) return []
  return writtenPaths
    .filter((path): path is string => typeof path === 'string' && path.trim().length > 0)
    .map((path) => ({ path, action: 'saved' as const }))
}

function normalizeMemoryTeamCount(data: unknown): number | undefined {
  if (!data || typeof data !== 'object') return undefined
  const teamCount = (data as { teamCount?: unknown }).teamCount
  return typeof teamCount === 'number' && Number.isFinite(teamCount)
    ? teamCount
    : undefined
}

function normalizeNotificationPreview(content: string): string {
  return content
    .replace(/```[\s\S]*?```/g, ' code block ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~>#-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildAgentCompletionNotification(
  sessionId: string,
  messages: UIMessage[],
  text: string,
): { title: string; body: string; dedupeKey: string } | null {
  const preview = normalizeNotificationPreview(text)
  if (!preview) return null

  const lastAssistant = [...messages].reverse().find((message) => message.type === 'assistant_text')
  const suffix = preview.length > AGENT_COMPLETION_NOTIFICATION_PREVIEW_CHARS ? '...' : ''
  return {
    title: 'cc-haha 已完成回复',
    body: preview.slice(0, AGENT_COMPLETION_NOTIFICATION_PREVIEW_CHARS) + suffix,
    dedupeKey: `agent-completion:${sessionId}:${lastAssistant?.id ?? Date.now()}`,
  }
}

/**
 * Locate the latest assistant/tool output produced during the current turn so
 * completion chimes still fire when streaming text was flushed mid-turn, a turn
 * ended right after tool execution (including after a follow-up `attemptStart`),
 * or the reply only contained an alt-less image.
 */
function findTurnCompletionOutputMessage(messages: UIMessage[]): UIMessage | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (!message) continue
    if (message.type === 'user_text') {
      if (message.optimisticQueued || message.pending) continue
      return undefined
    }
    if (message.type === 'error' || (message.type === 'system' && message.generationStopped)) {
      return undefined
    }
    if (message.type === 'tool_use') {
      return message
    }
    if (message.type === 'assistant_text' && message.content.trim().length > 0) {
      return message
    }
  }
  return undefined
}

function isScheduledTaskTurn(session: PerSessionState): boolean {
  if (session.scheduledTaskTurn === true) return true
  // A renderer can join an already-running turn through durable history rather
  // than its live replay. Ignore unconsumed guides when finding that turn.
  for (let index = session.messages.length - 1; index >= 0; index--) {
    const message = session.messages[index]
    if (message?.type === 'user_text' && !message.optimisticQueued) return !!message.scheduledTask
  }
  return false
}

/** Helper: immutably update a specific session within the sessions record */
function updateSessionIn(
  sessions: Record<string, PerSessionState>,
  sessionId: string,
  updater: (s: PerSessionState) => Partial<PerSessionState>,
): Record<string, PerSessionState> {
  const session = sessions[sessionId]
  if (!session) return sessions
  return { ...sessions, [sessionId]: { ...session, ...updater(session) } }
}

type SlashCommandState = PerSessionState['slashCommands'][number]

function normalizeSlashCommand(command: unknown): SlashCommandState | null {
  if (!command || typeof command !== 'object') return null
  const candidate = command as {
    name?: unknown
    description?: unknown
    argumentHint?: unknown
    kind?: unknown
    source?: unknown
    leanCompatible?: unknown
  }
  if (typeof candidate.name !== 'string' || !candidate.name) return null
  const kind: SlashCommandKind | undefined =
    candidate.kind === 'command' || candidate.kind === 'skill' || candidate.kind === 'agent'
      ? candidate.kind
      : undefined
  const source: SlashCommandSource | undefined =
    candidate.source === 'user' || candidate.source === 'project' || candidate.source === 'plugin'
      ? candidate.source
      : undefined
  return {
    name: candidate.name,
    description: typeof candidate.description === 'string' ? candidate.description : '',
    ...(typeof candidate.argumentHint === 'string' && candidate.argumentHint
      ? { argumentHint: candidate.argumentHint }
      : {}),
    ...(kind ? { kind } : {}),
    ...(source ? { source } : {}),
    ...(candidate.leanCompatible === false ? { leanCompatible: false } : {}),
  }
}

function normalizeSlashCommandList(commands: ReadonlyArray<unknown>): SlashCommandState[] {
  return commands
    .map(normalizeSlashCommand)
    .filter((command): command is SlashCommandState => command !== null)
}

function mergeSlashCommandUpdates(
  current: ReadonlyArray<SlashCommandState>,
  incoming: ReadonlyArray<SlashCommandState>,
): SlashCommandState[] {
  const merged = new Map<string, SlashCommandState>()
  for (const command of current) {
    if (command.name) merged.set(command.name, command)
  }
  for (const command of incoming) {
    if (!command.name) continue
    const currentCommand = merged.get(command.name)
    merged.set(command.name, {
      ...currentCommand,
      ...command,
      ...(command.kind ?? currentCommand?.kind
        ? { kind: command.kind ?? currentCommand?.kind }
        : {}),
      ...(command.source ?? currentCommand?.source
        ? { source: command.source ?? currentCommand?.source }
        : {}),
    })
  }
  return [...merged.values()]
}

function readUsageToken(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function summarizeTokenUsageFromHistory(messages: MessageEntry[]): TokenUsage | null {
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheCreationTokens = 0
  // A reply with thinking + text + a dozen tool_use blocks arrives as fourteen lines that each
  // carry a `usage` object, and the lines need not agree: the first can be zero/partial with the
  // final numbers on a later line. Summing per line is the 2.2x inflation, keeping the first
  // under-counts. The server stamps `usageKey`; per key each field counts at the largest value any
  // line reported and only the excess is added. Lines with no key are always counted whole.
  const counted = new Map<string, [number, number, number, number]>()

  for (const message of messages) {
    const usage = message.usage
    if (!usage) continue
    const current: [number, number, number, number] = [
      readUsageToken(usage.input_tokens),
      readUsageToken(usage.output_tokens),
      readUsageToken(usage.cache_read_input_tokens),
      readUsageToken(usage.cache_creation_input_tokens),
    ]
    const previous = message.usageKey ? counted.get(message.usageKey) : undefined
    const total = previous
      ? (current.map((value, index) => Math.max(value, previous[index]!)) as [number, number, number, number])
      : current
    if (message.usageKey) counted.set(message.usageKey, total)
    inputTokens += total[0] - (previous?.[0] ?? 0)
    outputTokens += total[1] - (previous?.[1] ?? 0)
    cacheReadTokens += total[2] - (previous?.[2] ?? 0)
    cacheCreationTokens += total[3] - (previous?.[3] ?? 0)
  }

  if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheCreationTokens === 0) {
    return null
  }

  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    ...(cacheReadTokens > 0 ? { cache_read_tokens: cacheReadTokens } : {}),
    ...(cacheCreationTokens > 0 ? { cache_creation_tokens: cacheCreationTokens } : {}),
  }
}

function transcriptToolUseIds(messages: MessageEntry[]): Set<string> {
  const ids = new Set<string>()
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content as AssistantHistoryBlock[]) {
      if (block.type !== 'tool_use') continue
      if (block.id) ids.add(block.id)
      if (block.original_tool_use_id) ids.add(block.original_tool_use_id)
    }
  }
  return ids
}

function sessionOwnedActivityToolUseIds(session: PerSessionState | undefined): Set<string> {
  const ids = new Set<string>()
  for (const message of session?.messages ?? []) {
    if (message.type === 'tool_use' && !message.parentToolUseId) {
      ids.add(message.toolUseId)
    }
  }
  for (const task of Object.values(session?.backgroundAgentTasks ?? {})) {
    ids.add(task.taskId)
    if (task.toolUseId) ids.add(task.toolUseId)
  }
  return ids
}

/**
 * A parse failure on a 200 has no status to show, and its raw text
 * ("Unexpected end of JSON input") says nothing a reader can act on. Say what
 * actually happened instead.
 */
function describeHistoryLoadError(error: unknown): string {
  if (error instanceof ApiResponseParseError) {
    return error.tooLarge ? t('session.historyTooLarge') : t('session.historyLoadFailed')
  }
  return error instanceof Error ? error.message : String(error)
}

async function fetchAndMapSessionHistory(
  sessionId: string,
  existingOwnedToolUseIds = new Set<string>(),
  signal?: AbortSignal,
) {
  const response = await sessionsApi.getFullHistory(sessionId, { signal })
  const { page } = response
  const historyComplete = !page || page.historyComplete
  const messages = historyComplete ? response.messages : []
  const taskNotifications = historyComplete ? response.taskNotifications : []
  const uiMessages = mapHistoryMessagesToUiMessages(response.messages)
  // Session history intentionally joins child tool activity back into the
  // parent transcript for the conversation timeline. Activity ownership is
  // narrower: restoring from that joined stream would put a child's shell
  // jobs and notifications into the parent rail after every reload.
  const rootRunMessages = messages.filter((message) => !message.parentToolUseId)
  const rootToolUseIds = transcriptToolUseIds(rootRunMessages)
  const rootShellTasks = reconstructBackgroundShellTasks(rootRunMessages)
  const rootRunNotifications = (taskNotifications ?? []).map((notification) => {
    // After a server restart, a late Stop can only persist the task ID as its
    // tool anchor. Recover the real anchor from this root run's Bash result so
    // the terminal survives cold history loading and links to the right tool.
    const rootShellTask = rootShellTasks[notification.taskId]
    if (
      !notification.ownerAgentId &&
      notification.toolUseId === notification.taskId &&
      rootShellTask?.toolUseId
    ) {
      return { ...notification, toolUseId: rootShellTask.toolUseId }
    }
    return notification
  }).filter(
    (notification) => (
      !notification.ownerAgentId && (
        // workflow_run_id predates owner_agent_id. Keep restoring those
        // legacy root workflow terminals; newly owned child runs carry an
        // explicit owner and are rejected by the guard above.
        Boolean(notification.workflowRunId) ||
        rootToolUseIds.has(notification.toolUseId) ||
        existingOwnedToolUseIds.has(notification.toolUseId) ||
        existingOwnedToolUseIds.has(notification.taskId)
      )
    ),
  )
  const restoredActivity = reconstructRunActivityFromTranscript(
    rootRunMessages,
    rootRunNotifications,
  )
  const restoredGoalState = deriveActiveGoalStateFromMessages(historyComplete ? uiMessages : [])
  return {
    page,
    historyComplete,
    uiMessages,
    activeGoal: restoredGoalState.activeGoal,
    hasRestoredGoalState: restoredGoalState.hasStateEvidence,
    restoredNotifications: restoredActivity.agentTaskNotifications,
    restoredBackgroundTasks: restoredActivity.backgroundAgentTasks,
    lastTodos: extractLastTodoWriteFromHistory(messages),
    hasMessagesAfterTaskCompletion: hasUserMessagesAfterTaskCompletion(messages),
    tokenUsage: summarizeTokenUsageFromHistory(messages),
  }
}

function recoveryMatchesHistorySource(pageVersion: string, recoveryVersion: string): boolean {
  if (pageVersion === recoveryVersion) return true
  const page = pageVersion.split(':')
  const recovery = recoveryVersion.split(':')
  // A newer append-only snapshot can restore an older page. Equal-size
  // rewrites and inode replacements must never restore stale session state.
  return page.length === 4 && recovery.length === 4 && page[0] === recovery[0] && page[1] === recovery[1]
    && Number.isFinite(Number(page[2])) && Number(recovery[2]) > Number(page[2])
}

async function recoverSessionHistory(sessionId: string, sourceVersion: string): Promise<void> {
  historyRecoveryControllers.get(sessionId)?.abort()
  const controller = new AbortController()
  historyRecoveryControllers.set(sessionId, controller)
  const lifecycle = currentHistoryLifecycle(sessionId)
  const baseline = useChatStore.getState().sessions[sessionId]
  if (!baseline) return
  const taskBaseline = useCLITaskStore.getState()
  useChatStore.getState().applyBoundedUpdate((state) => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyRecoveryStatus: 'loading' })) }))
  try {
    const recovery = await sessionsApi.getHistoryRecovery(sessionId, { signal: controller.signal, timeout: 120_000 })
    if (controller.signal.aborted || !isCurrentHistoryLifecycle(sessionId, lifecycle)) return
    if (!recoveryMatchesHistorySource(sourceVersion, recovery.sourceVersion)) {
      useChatStore.getState().applyBoundedUpdate((state) => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyRecoveryStatus: 'incomplete' })) }))
      return
    }
    const complete = recovery.completeness ?? { goal: recovery.status === 'ready', todos: recovery.status === 'ready', activity: recovery.status === 'ready', usage: recovery.status === 'ready' }
    const rootMessages = recovery.messages.filter((message) => !message.parentToolUseId)
    const goal = deriveActiveGoalStateFromMessages(mapHistoryMessagesToUiMessages(rootMessages))
    const activity = reconstructRunActivityFromTranscript(rootMessages, (recovery.taskNotifications ?? []).filter((item) => !item.ownerAgentId))
    useChatStore.getState().applyBoundedUpdate((state) => ({ sessions: updateSessionIn(state.sessions, sessionId, (current) => ({
      historyRecoveryStatus: recovery.status,
      activeGoal: complete.goal && current.activeGoalRevision === baseline.activeGoalRevision ? goal.activeGoal : current.activeGoal,
      tokenUsage: complete.usage && current.tokenUsage === baseline.tokenUsage ? recovery.tokenUsage ?? current.tokenUsage : current.tokenUsage,
      backgroundAgentTasks: complete.activity && current.backgroundAgentTasks === baseline.backgroundAgentTasks
        ? mergeBackgroundAgentTaskRecords(current.backgroundAgentTasks ?? {}, activity.backgroundAgentTasks)
        : current.backgroundAgentTasks,
      agentTaskNotifications: complete.activity && current.agentTaskNotifications === baseline.agentTaskNotifications
        ? mergeAgentTaskNotificationRecords(current.agentTaskNotifications, activity.agentTaskNotifications, current.backgroundAgentTasks ?? {})
        : current.agentTaskNotifications,
    })) }))
    const taskCurrent = useCLITaskStore.getState()
    if (complete.todos && taskCurrent.sessionId === taskBaseline.sessionId && taskCurrent.tasks === taskBaseline.tasks) {
      taskCurrent.setTasksFromTodos(extractLastTodoWriteFromHistory(rootMessages) ?? [], sessionId)
      if (hasUserMessagesAfterTaskCompletion(rootMessages)) taskCurrent.markCompletedAndDismissed(sessionId)
    }
  } catch {
    if (!controller.signal.aborted && isCurrentHistoryLifecycle(sessionId, lifecycle)) {
      useChatStore.getState().applyBoundedUpdate((state) => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyRecoveryStatus: 'error' })) }))
    }
  } finally {
    if (historyRecoveryControllers.get(sessionId) === controller) historyRecoveryControllers.delete(sessionId)
  }
}

type HistoryLoadInFlight = {
  controller: AbortController
  lifecycleGeneration: number
  startedMutationEpoch: number
  promise: Promise<void>
}

type HistoryReloadInFlight = {
  controller: AbortController
  lifecycleGeneration: number
  startedMutationEpoch: number
  guarded: boolean
  requireApplied: boolean
  preserveLiveMessages: boolean
  promise: Promise<void>
}

type TerminalReconnectHistoryBoundary = {
  pendingCompletionMessages?: readonly UIMessage[]
  lifecycleGeneration: number
  preHydrationGap: boolean
  activated: boolean
  latestTerminalBoundaryCaptured: boolean
  baselineMessagesById: Map<string, UIMessage>
  latestTerminalBaselineMessagesById: Map<string, UIMessage>
  /** Durable rows applied by L1 after a pre-hydration gap began. */
  preHydrationRestoredMessagesById: Map<string, UIMessage>
  baselineBackgroundAgentTasks: Record<string, BackgroundAgentTask>
  baselineAgentTaskNotifications: Record<string, AgentTaskNotification>
  snapshotActiveBackgroundTaskIds: Set<string> | null
  snapshotSettledBackgroundAgentTasks: Record<string, BackgroundAgentTask>
  requestedTokenUsage: TokenUsage | undefined
  requestedActiveGoalRevision: number
  requestedTaskStoreSessionId: string | null
  requestedTasks: ReturnType<typeof useCLITaskStore.getState>['tasks']
  requestedReloadCompletionGeneration: number
  latestReconnectTokenUsage: TokenUsage | undefined
  latestReconnectActiveGoalRevision: number
  latestReconnectTaskStoreSessionId: string | null
  latestReconnectTasks: ReturnType<typeof useCLITaskStore.getState>['tasks']
  latestReconnectReloadCompletionGeneration: number
}

const historyLoadsInFlight = new Map<string, HistoryLoadInFlight>()
/** A closed tab still needs the terminal REST result to learn what finished during its socket gap. */
export function isRecoveringSessionCompletion(sessionId: string): boolean {
  return !!terminalReconnectHistoryBoundaries.get(sessionId)?.pendingCompletionMessages && (
    useChatStore.getState().sessions[sessionId]?.awaitingReconnectSync === true || historyLoadsInFlight.has(sessionId)
  )
}
const historyRecoveryControllers = new Map<string, AbortController>()
const historyPageControllers = new Map<string, AbortController>()
// Rows produced by the most recent durable history load, per session. Idle-tab
// eviction only drops a transcript whose every row is still one of these
// objects; anything else may be live state REST has not caught up with yet.
const durableHistoryRows = new Map<string, WeakSet<UIMessage>>()
/** Test-only: register fixture rows as durable so eviction can exercise them. */
function markHistoryRowsDurable(sessionId: string, rows: UIMessage[]) {
  durableHistoryRows.set(sessionId, new WeakSet(rows))
}
// Older-than-budget history is loaded on explicit request only. The timeline
// mounts one array, so every page is prepended to `session.messages` directly.
async function fetchOlderHistoryPage(sessionId: string, cursor: string, signal: AbortSignal): Promise<{ messages: UIMessage[]; page: SessionHistoryPage['page'] }> {
  const response = await sessionsApi.getHistoryPage(sessionId, { cursor }, { signal })
  return { messages: mapHistoryMessagesToUiMessages(response.messages), page: response.page }
}

const historyReloadControllers = new Map<string, AbortController>()
const historyReloadsInFlight = new Map<string, HistoryReloadInFlight>()
const historyReloadGenerations = new Map<string, number>()
const historyReloadCompletionGenerations = new Map<string, number>()
const historyLifecycleGenerations = new Map<string, number>()
const terminalReconnectHistoryBoundaries = new Map<
  string,
  TerminalReconnectHistoryBoundary
>()

function currentHistoryLifecycle(sessionId: string): number {
  return historyLifecycleGenerations.get(sessionId) ?? 0
}

function advanceHistoryLifecycle(sessionId: string): number {
  const nextGeneration = currentHistoryLifecycle(sessionId) + 1
  historyLifecycleGenerations.set(sessionId, nextGeneration)
  historyLoadsInFlight.get(sessionId)?.controller.abort()
  historyLoadsInFlight.delete(sessionId)
  historyReloadControllers.get(sessionId)?.abort()
  historyReloadControllers.delete(sessionId)
  historyReloadsInFlight.delete(sessionId)
  historyRecoveryControllers.get(sessionId)?.abort()
  historyRecoveryControllers.delete(sessionId)
  historyPageControllers.get(sessionId)?.abort()
  historyPageControllers.delete(sessionId)
  terminalReconnectHistoryBoundaries.delete(sessionId)
  return nextGeneration
}

function isCurrentHistoryLifecycle(sessionId: string, generation: number): boolean {
  return currentHistoryLifecycle(sessionId) === generation
}

const slashCommandGenerations = new Map<string, number>()

function currentSlashCommandGeneration(sessionId: string): number {
  return slashCommandGenerations.get(sessionId) ?? 0
}

function advanceSlashCommandGeneration(sessionId: string): number {
  const nextGeneration = currentSlashCommandGeneration(sessionId) + 1
  slashCommandGenerations.set(sessionId, nextGeneration)
  return nextGeneration
}

function isCurrentSlashCommandGeneration(sessionId: string, generation: number): boolean {
  return currentSlashCommandGeneration(sessionId) === generation
}

function isReconnectDiscardableForegroundMessage(message: UIMessage): boolean {
  return message.type === 'assistant_text' ||
    message.type === 'thinking' ||
    message.type === 'tool_use' ||
    message.type === 'tool_result'
}

function liveBackgroundTasksAfterBoundary(
  current: Record<string, BackgroundAgentTask>,
  boundary: TerminalReconnectHistoryBoundary,
): Record<string, BackgroundAgentTask> {
  return Object.fromEntries(Object.entries(current).filter(([key, task]) => {
    const confirmedActive = boundary.snapshotActiveBackgroundTaskIds?.has(task.taskId) ||
      Boolean(
        task.toolUseId &&
        boundary.snapshotActiveBackgroundTaskIds?.has(task.toolUseId),
      )
    const wasSettledBySnapshot =
      boundary.snapshotSettledBackgroundAgentTasks[key] === task
    return confirmedActive || (
      !wasSettledBySnapshot && boundary.baselineBackgroundAgentTasks[key] !== task
    )
  }))
}

function liveAgentTaskNotificationsAfterBoundary(
  current: Record<string, AgentTaskNotification>,
  boundary: TerminalReconnectHistoryBoundary,
): Record<string, AgentTaskNotification> {
  return Object.fromEntries(Object.entries(current).filter(([toolUseId, notification]) =>
    boundary.baselineAgentTaskNotifications[toolUseId] !== notification))
}

function restoredAgentTaskNotificationsAfterBoundary(
  restored: Record<string, AgentTaskNotification>,
  current: Record<string, AgentTaskNotification>,
  liveBackgroundTasks: Record<string, BackgroundAgentTask>,
  boundary: TerminalReconnectHistoryBoundary,
): Record<string, AgentTaskNotification> {
  const deletedIds = new Set([
    ...Object.keys(boundary.baselineAgentTaskNotifications)
      .filter((toolUseId) => !(toolUseId in current)),
  ])
  return Object.fromEntries(Object.entries(restored).filter(([toolUseId, notification]) => {
    if (deletedIds.has(toolUseId)) return false
    const snapshotSaysActive = boundary.snapshotActiveBackgroundTaskIds?.has(toolUseId) ||
      boundary.snapshotActiveBackgroundTaskIds?.has(notification.taskId)
    const liveTaskSaysRunning = Object.values(liveBackgroundTasks).some((task) =>
      task.status === 'running' && (
        task.taskId === notification.taskId ||
        task.toolUseId === toolUseId
      ))
    return !snapshotSaysActive && !liveTaskSaysRunning
  }))
}

function restartBackgroundTaskFromSnapshot(
  task: BackgroundAgentTask,
  now: number,
): BackgroundAgentTask {
  const restarted = { ...task }
  delete restarted.summary
  delete restarted.result
  delete restarted.lastToolName
  delete restarted.outputFile
  delete restarted.usage
  return {
    ...restarted,
    status: 'running',
    startedAt: now,
    updatedAt: now,
  }
}

function applyReconnectActiveTaskSnapshot(
  tasks: Record<string, BackgroundAgentTask>,
  activeTaskIds: Set<string> | null,
): Record<string, BackgroundAgentTask> {
  if (!activeTaskIds) return tasks
  let changed = false
  const settled = Object.fromEntries(Object.entries(tasks).map(([key, task]) => {
    const isActive = activeTaskIds.has(task.taskId) ||
      Boolean(task.toolUseId && activeTaskIds.has(task.toolUseId))
    if (isActive) {
      if (task.status === 'running') return [key, task]
      changed = true
      return [key, restartBackgroundTaskFromSnapshot(task, Date.now())]
    }
    if (task.status !== 'running') return [key, task]
    changed = true
    return [key, { ...task, status: 'completed' as const, updatedAt: Date.now() }]
  }))
  return changed ? settled : tasks
}

function ensureTerminalReconnectHistoryBoundary(
  sessionId: string,
  session: PerSessionState | undefined,
  options?: { activated?: boolean; preHydrationGap?: boolean },
): TerminalReconnectHistoryBoundary | undefined {
  const lifecycleGeneration = currentHistoryLifecycle(sessionId)
  const existing = terminalReconnectHistoryBoundaries.get(sessionId)
  if (existing?.lifecycleGeneration === lifecycleGeneration) {
    if (
      (options?.activated ?? true) &&
      (!existing.activated || !existing.latestTerminalBoundaryCaptured)
    ) {
      const latestTerminalBaselineMessagesById = new Map(
        existing.latestTerminalBaselineMessagesById,
      )
      for (const message of session?.messages ?? []) {
        if (isReconnectDiscardableForegroundMessage(message)) {
          latestTerminalBaselineMessagesById.set(message.id, message)
        }
      }
      const activatedBoundary = {
        ...existing,
        activated: true,
        latestTerminalBoundaryCaptured: true,
        // Once a terminal request starts, its newest boundary becomes the
        // retry baseline as well. If that request fails and a later reconnect
        // is running, its cold backfill must not compare live revisions with
        // values captured before an older socket gap.
        baselineMessagesById: latestTerminalBaselineMessagesById,
        latestTerminalBaselineMessagesById,
        requestedTokenUsage: existing.latestReconnectTokenUsage,
        requestedActiveGoalRevision: existing.latestReconnectActiveGoalRevision,
        requestedTaskStoreSessionId: existing.latestReconnectTaskStoreSessionId,
        requestedTasks: existing.latestReconnectTasks,
        requestedReloadCompletionGeneration:
          existing.latestReconnectReloadCompletionGeneration,
      }
      terminalReconnectHistoryBoundaries.set(sessionId, activatedBoundary)
      return activatedBoundary
    }
    return existing
  }
  if (existing) terminalReconnectHistoryBoundaries.delete(sessionId)
  if (!session) return undefined

  const taskStore = useCLITaskStore.getState()
  const boundary: TerminalReconnectHistoryBoundary = {
    // The permission snapshot can already say idle by the time sync_state
    // arrives. Capture the active turn at disconnect, while it is still known.
    pendingCompletionMessages: options?.activated === false && session.chatState !== 'idle' &&
      !session.awaitingStopIdle && !isScheduledTaskTurn(session) ? session.messages : undefined,
    lifecycleGeneration,
    preHydrationGap: options?.preHydrationGap ?? false,
    activated: options?.activated ?? true,
    latestTerminalBoundaryCaptured: options?.activated ?? true,
    baselineMessagesById: new Map(
      session.messages.map((message) => [message.id, message]),
    ),
    latestTerminalBaselineMessagesById: new Map(
      session.messages.map((message) => [message.id, message]),
    ),
    preHydrationRestoredMessagesById: new Map(),
    baselineBackgroundAgentTasks: session.backgroundAgentTasks ?? {},
    baselineAgentTaskNotifications: session.agentTaskNotifications,
    snapshotActiveBackgroundTaskIds: null,
    snapshotSettledBackgroundAgentTasks: {},
    requestedTokenUsage: session.tokenUsage,
    requestedActiveGoalRevision: session.activeGoalRevision ?? 0,
    requestedTaskStoreSessionId: taskStore.sessionId,
    requestedTasks: taskStore.tasks,
    requestedReloadCompletionGeneration:
      historyReloadCompletionGenerations.get(sessionId) ?? 0,
    latestReconnectTokenUsage: session.tokenUsage,
    latestReconnectActiveGoalRevision: session.activeGoalRevision ?? 0,
    latestReconnectTaskStoreSessionId: taskStore.sessionId,
    latestReconnectTasks: taskStore.tasks,
    latestReconnectReloadCompletionGeneration:
      historyReloadCompletionGenerations.get(sessionId) ?? 0,
  }
  terminalReconnectHistoryBoundaries.set(sessionId, boundary)
  return boundary
}

function rebaseReferenceRecord<T>(
  baseline: Record<string, T>,
  before: Record<string, T>,
  after: Record<string, T>,
): Record<string, T> {
  const rebased = { ...baseline }
  const keys = new Set([
    ...Object.keys(baseline),
    ...Object.keys(before),
    ...Object.keys(after),
  ])
  for (const key of keys) {
    // A changed reference (including deletion) is a post-gap live mutation.
    // Leave its older baseline untouched so the next backfill preserves it.
    if (baseline[key] !== before[key]) continue
    const afterValue = after[key]
    if (afterValue === undefined) delete rebased[key]
    else rebased[key] = afterValue
  }
  return rebased
}

function rebasePreHydrationBoundaryAfterHistoryApply(
  sessionId: string,
  before: Pick<
    PerSessionState,
    'messages' | 'tokenUsage' | 'backgroundAgentTasks' | 'agentTaskNotifications'
  >,
  after: Pick<
    PerSessionState,
    'messages' | 'tokenUsage' | 'backgroundAgentTasks' | 'agentTaskNotifications'
  >,
): void {
  const boundary = terminalReconnectHistoryBoundaries.get(sessionId)
  if (
    !boundary?.preHydrationGap ||
    boundary.lifecycleGeneration !== currentHistoryLifecycle(sessionId)
  ) return

  const postGapMessages = before.messages.filter((message) =>
    boundary.baselineMessagesById.get(message.id) !== message)
  const postGapMessageRefs = new Set(postGapMessages)
  const postGapMessageIds = new Set(postGapMessages.map((message) => message.id))
  const postGapMessageIdentities = new Set(
    postGapMessages.flatMap(strongHistoryMessageIdentities),
  )
  const isPostGapLiveMessage = (message: UIMessage) =>
    postGapMessageRefs.has(message) ||
    postGapMessageIds.has(message.id) ||
    strongHistoryMessageIdentities(message).some((identity) =>
      postGapMessageIdentities.has(identity))

  const baselineMessagesById = new Map(boundary.baselineMessagesById)
  const latestTerminalBaselineMessagesById = new Map(
    boundary.latestTerminalBaselineMessagesById,
  )
  const preHydrationRestoredMessagesById = new Map(
    boundary.preHydrationRestoredMessagesById,
  )
  for (const message of after.messages) {
    if (isPostGapLiveMessage(message)) continue
    // The apply output is made only from the REST rows and the current live
    // array. Anything that is not traceable to a post-gap live row is L1
    // durable state (or an unchanged pre-gap row) and may become baseline.
    baselineMessagesById.set(message.id, message)
    latestTerminalBaselineMessagesById.set(message.id, message)
    if (boundary.baselineMessagesById.get(message.id) !== message) {
      preHydrationRestoredMessagesById.set(message.id, message)
    }
  }

  const tokenUsageWasUnchanged =
    before.tokenUsage === boundary.requestedTokenUsage
  const rebasedBoundary: TerminalReconnectHistoryBoundary = {
    ...boundary,
    baselineMessagesById,
    latestTerminalBaselineMessagesById,
    preHydrationRestoredMessagesById,
    baselineBackgroundAgentTasks: rebaseReferenceRecord(
      boundary.baselineBackgroundAgentTasks,
      before.backgroundAgentTasks ?? {},
      after.backgroundAgentTasks ?? {},
    ),
    baselineAgentTaskNotifications: rebaseReferenceRecord(
      boundary.baselineAgentTaskNotifications,
      before.agentTaskNotifications,
      after.agentTaskNotifications,
    ),
    ...(tokenUsageWasUnchanged
      ? {
          requestedTokenUsage: after.tokenUsage,
          latestReconnectTokenUsage: after.tokenUsage,
        }
      : {}),
  }
  terminalReconnectHistoryBoundaries.set(sessionId, rebasedBoundary)
}

function rebasePreHydrationBoundaryAfterTaskHistoryApply(
  sessionId: string,
  beforeSessionId: string | null,
  beforeTasks: ReturnType<typeof useCLITaskStore.getState>['tasks'],
): void {
  const boundary = terminalReconnectHistoryBoundaries.get(sessionId)
  if (
    !boundary?.preHydrationGap ||
    boundary.lifecycleGeneration !== currentHistoryLifecycle(sessionId) ||
    boundary.requestedTaskStoreSessionId !== beforeSessionId ||
    boundary.requestedTasks !== beforeTasks
  ) return
  const currentTaskStore = useCLITaskStore.getState()
  terminalReconnectHistoryBoundaries.set(sessionId, {
    ...boundary,
    requestedTaskStoreSessionId: currentTaskStore.sessionId,
    requestedTasks: currentTaskStore.tasks,
    latestReconnectTaskStoreSessionId: currentTaskStore.sessionId,
    latestReconnectTasks: currentTaskStore.tasks,
  })
}

function recordReconnectBackgroundTaskSnapshot(
  sessionId: string,
  before: Record<string, BackgroundAgentTask>,
  after: Record<string, BackgroundAgentTask>,
  activeTaskIds: string[],
): void {
  const boundary = terminalReconnectHistoryBoundaries.get(sessionId)
  if (boundary?.lifecycleGeneration !== currentHistoryLifecycle(sessionId)) return

  const snapshotActiveBackgroundTaskIds = new Set(activeTaskIds)
  const snapshotSettledBackgroundAgentTasks = {
    ...boundary.snapshotSettledBackgroundAgentTasks,
  }
  for (const [key, task] of Object.entries(before)) {
    const settledTask = after[key]
    if (task.status !== 'running' || settledTask?.status === 'running') continue
    if (settledTask) snapshotSettledBackgroundAgentTasks[key] = settledTask
  }
  terminalReconnectHistoryBoundaries.set(sessionId, {
    ...boundary,
    snapshotActiveBackgroundTaskIds,
    snapshotSettledBackgroundAgentTasks,
  })
}

function activeGoalAfterHistoryLoad(
  session: PerSessionState,
  requestedRevision: number,
  restoredActiveGoal: ActiveGoalState | null,
  hasRestoredGoalState: boolean,
  authoritative: boolean,
): ActiveGoalState | null {
  if ((session.activeGoalRevision ?? 0) !== requestedRevision) {
    return session.activeGoal ?? null
  }
  if (authoritative || hasRestoredGoalState) return restoredActiveGoal
  return session.activeGoal ?? null
}

async function loadOlderHistoryPage(
  sessionId: string,
  get: () => ChatStore,
  set: (update: (state: ChatStore) => Partial<ChatStore>) => void,
) {
  const session = get().sessions[sessionId]
  const cursor = session?.historyPage?.nextCursor
  if (!session || !cursor || session.historyPageLoading) return
  const lifecycle = currentHistoryLifecycle(sessionId)
  const controller = new AbortController()
  historyPageControllers.get(sessionId)?.abort()
  historyPageControllers.set(sessionId, controller)
  set(state => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyPageLoading: true, historyError: null })) }))
  try {
    const result = await fetchOlderHistoryPage(sessionId, cursor, controller.signal)
    if (controller.signal.aborted || !isCurrentHistoryLifecycle(sessionId, lifecycle)) return
    set(state => ({ sessions: updateSessionIn(state.sessions, sessionId, current => {
      // Prepend into the single mounted array. Rows already present (a live
      // message that has since been persisted) keep their existing object.
      const known = new Set(current.messages.flatMap(strongHistoryMessageIdentities))
      const older = result.messages.filter(message => !strongHistoryMessageIdentities(message).some(identity => known.has(identity)))
      const messages = older.length ? [...older, ...current.messages] : current.messages
      const page = result.page && current.historyPage
        ? { ...current.historyPage, nextCursor: result.page.nextCursor, hasMore: result.page.hasMore,
            historyComplete: result.page.historyComplete && current.historyPage.previousCursor == null,
            omittedOversizedEntries: (current.historyPage.omittedOversizedEntries ?? 0) + (result.page.omittedOversizedEntries ?? 0) }
        : current.historyPage
      return {
        messages,
        historyPage: page,
        historyWindowed: page ? !page.historyComplete : false,
        ...(older.length && current.streamAttemptStartIndex !== undefined
          ? { streamAttemptStartIndex: current.streamAttemptStartIndex + older.length } : {}),
      }
    }) }))
  } catch (error) {
    if (controller.signal.aborted || !isCurrentHistoryLifecycle(sessionId, lifecycle)) return
    set(state => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyError: describeHistoryLoadError(error) })) }))
  } finally {
    if (historyPageControllers.get(sessionId) === controller) {
      historyPageControllers.delete(sessionId)
      set(state => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyPageLoading: false })) }))
    }
  }
}

function shouldPrewarmSession(sessionId: string): boolean {
  const knownSession = useSessionStore.getState().sessions.find((session) => session.id === sessionId)
  return knownSession?.messageCount === 0
}

export const useChatStore = create<ChatStore>((setState, get) => {
  let lastViewedSessionId: string | null = null
  useTabStore.subscribe((tabState, previousTabState) => {
    if (tabState.activeTabId === previousTabState.activeTabId) return
    const previousTab = previousTabState.tabs.find(tab => tab.sessionId === previousTabState.activeTabId)
    if (previousTab?.type === 'session') lastViewedSessionId = previousTab.sessionId
  })
  const set = (update: Partial<ChatStore> | ((state: ChatStore) => Partial<ChatStore>)) => {
    setState((previous) => {
      const patch = typeof update === 'function' ? update(previous) : update
      if (patch === previous || !patch.sessions) return patch
      let sessions = patch.sessions
      const sessionCount = Math.max(1, Object.keys(sessions).length)
      const budget = Math.min(2 * 1024 * 1024, Math.floor(16 * 1024 * 1024 / sessionCount))
      const terminalLimit = Math.min(CHAT_TERMINAL_ACTIVITY_MAX_PER_SESSION, Math.floor(CHAT_TERMINAL_ACTIVITY_MAX_TOTAL / (2 * sessionCount)))
      for (const [id, session] of Object.entries(sessions)) {
        // Only activity projections are trimmed here. The transcript is one
        // array the timeline mounts whole; rows are never evicted from under a
        // visible tab — that eviction is what produced the scroll jumps.
        const activityBudget = Math.floor(budget / 8)
        const tasks = boundActivityText(session.backgroundAgentTasks, activityBudget, terminalLimit)
        const notifications = boundActivityText(session.agentTaskNotifications, activityBudget, terminalLimit)!
        const evicted = Boolean(session.agentTaskNotificationsEvicted || didBoundActivityEvict(notifications))
        if (
          tasks === session.backgroundAgentTasks &&
          notifications === session.agentTaskNotifications &&
          evicted === Boolean(session.agentTaskNotificationsEvicted)
        ) continue
        if (sessions === patch.sessions) sessions = { ...sessions }
        sessions[id] = {
          ...session,
          backgroundAgentTasks: tasks,
          agentTaskNotifications: notifications,
          ...(evicted ? { agentTaskNotificationsEvicted: true } : {}),
        }
      }
      // Bound the aggregate across tabs. Evict oldest-inserted idle caches;
      // re-entry uses the ordinary cold history path on the existing
      // connection and preserves runtime state.
      const tabState = useTabStore.getState()
      const activeTab = tabState.tabs.find(tab => tab.sessionId === tabState.activeTabId)
      const activeIds = new Set([tabState.activeTabId, activeTab?.sourceSessionId, activeTab?.workbenchSessionId, activeTab?.teamLeadSessionId])
      // Keep the chat the user just left warm while a non-chat page is open.
      // Other idle tabs remain eligible, and closing this tab releases it.
      if (activeTab?.type !== 'session' && tabState.tabs.some(tab => tab.type === 'session' && tab.sessionId === lastViewedSessionId)) {
        activeIds.add(lastViewedSessionId)
      }
      const cacheSizes = new Map(Object.entries(sessions).map(([id, session]) => [id, historyCacheBytes(session)]))
      let retainedBytes = [...cacheSizes.values()].reduce((total, bytes) => total + bytes, 0)
      if (retainedBytes > CHAT_HISTORY_CACHE_BYTES) {
        for (const [id, session] of Object.entries(sessions)) {
          if (retainedBytes <= CHAT_HISTORY_CACHE_BYTES) break
          if (activeIds.has(id) || session.chatState !== 'idle' || session.historyHydrated !== true || session.historyStatus !== 'ready' ||
            session.historyBootstrapDisabled || session.historyPageLoading || session.historyRecoveryStatus === 'loading' ||
            session.awaitingReconnectSync || session.preHydrationSocketGapPending || session.isPreparingTurn ||
            session.streamingText || session.streamingToolInput || session.activeToolUseId || session.activeThinkingId ||
            session.pendingPermission || session.pendingComputerUsePermission ||
            Object.keys(session.pendingPermissions ?? {}).length || Object.keys(session.pendingComputerUsePermissions ?? {}).length ||
            session.queuedUserMessages?.length ||
            Object.values(session.backgroundAgentTasks ?? {}).some(task => task.status === 'running')) continue
          const prior = previous.sessions[id]
          if ((historyLoadsInFlight.has(id) || historyReloadControllers.has(id)) && session.messages === prior?.messages) continue
          // historyHydrated can describe an earlier turn. message_complete
          // marks idle before REST has caught up, so only evict rows that are
          // still the exact durable objects the last history load produced.
          const durable = durableHistoryRows.get(id)
          if (!durable || session.messages.some(message => !durable.has(message))) continue
          if (!cacheSizes.get(id)) continue
          if (sessions === patch.sessions) sessions = { ...sessions }
          sessions[id] = {
            ...session,
            messages: [], historyPage: undefined,
            historyHydrated: false, historyStatus: 'idle', historyError: null,
            historyWindowed: false,
          }
          durableHistoryRows.delete(id)
          retainedBytes -= cacheSizes.get(id)!
        }
      }
      return sessions === patch.sessions ? patch : { ...patch, sessions }
    })
  }
  const rejectOversizedMessage = (sessionId: string, message: ClientMessage): boolean => {
    const budget = checkUserMessageBudget(message)
    if (budget.ok) return false
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, (session) => ({
        messages: [...session.messages, {
          id: nextId(), type: 'error',
          message: t('chat.messageTooLarge', { size: formatBytes(budget.bytes), limit: formatBytes(budget.limit) }),
          code: 'MESSAGE_TOO_LARGE', timestamp: Date.now(),
        }],
      })),
    }))
    return true
  }
  return ({
  applyBoundedUpdate: set,
  markHistoryRowsDurable,
  sessions: {},
  unreadCompletions: new Map(),
  markSessionCompletionRead: (sessionId, expected) => {
    const current = get().unreadCompletions
    if (!current.has(sessionId) || (expected && current.get(sessionId) !== expected)) return
    const unreadCompletions = new Map(current)
    unreadCompletions.delete(sessionId)
    set({ unreadCompletions })
  },
  askUserQuestionDrafts: {},

  setAskUserQuestionDraft: (sessionId, toolUseId, draft) => {
    set((state) => {
      const forSession = { ...(state.askUserQuestionDrafts[sessionId] ?? {}) }
      // The card writes on every mount, so an unfinished card must not leave an
      // entry behind for every question the user never touched.
      const hasImages = Boolean(
        draft.images && Object.values(draft.images).some((items) => items.length > 0),
      )
      const isEmpty = Object.keys(draft.selections).length === 0 &&
        Object.keys(draft.freeTexts).length === 0 &&
        !hasImages &&
        !draft.submitted &&
        !draft.sentAsMessage &&
        !draft.handedOff
      if (isEmpty) {
        delete forSession[toolUseId]
      } else {
        forSession[toolUseId] = draft
      }
      return {
        askUserQuestionDrafts: { ...state.askUserQuestionDrafts, [sessionId]: forSession },
      }
    })
  },

  clearAskUserQuestionDraft: (sessionId, toolUseId) => {
    set((state) => {
      const forSession = state.askUserQuestionDrafts[sessionId]
      if (!forSession || !(toolUseId in forSession)) return {}
      const next = { ...forSession }
      delete next[toolUseId]
      return {
        askUserQuestionDrafts: { ...state.askUserQuestionDrafts, [sessionId]: next },
      }
    })
  },

  getSession: (sessionId) => get().sessions[sessionId] ?? createDefaultSessionState(),

  connectToSession: (sessionId, options) => {
    if (isSideChatSession(sessionId)) options = { ...options, minimalBootstrap: true }
    if (!options?.minimalBootstrap) {
      void useCLITaskStore.getState().fetchSessionTasks(sessionId)
    }

    const existing = get().sessions[sessionId]
    if (existing && existing.connectionState !== 'disconnected') {
      const enableHistoryBootstrap =
        existing.historyBootstrapDisabled === true &&
        options?.minimalBootstrap !== true
      if (enableHistoryBootstrap) {
        set((state) => ({
          sessions: updateSessionIn(state.sessions, sessionId, () => ({
            historyBootstrapDisabled: false,
          })),
        }))
      }
      // Automatic reconnect owns history selection until sync_state arrives.
      // A sidebar/navigation re-entry in this window must not start a second,
      // pre-snapshot request.
      if (
        existing.awaitingReconnectSync === true &&
        existing.preHydrationSocketGapPending !== true
      ) return
      if (
        existing.historyHydrated !== true &&
        (existing.historyStatus === 'idle' || existing.historyStatus === 'error') &&
        (enableHistoryBootstrap || existing.historyBootstrapDisabled !== true) &&
        !options?.minimalBootstrap
      ) {
        void get().loadHistory(sessionId)
      }
      return
    }

    advanceHistoryLifecycle(sessionId)

    set((s) => ({
      sessions: {
        ...s.sessions,
        [sessionId]: {
          ...createDefaultSessionState(),
          connectionState: 'connecting',
          connectionSnapshotReady: false,
          messages: existing?.messages ?? [],
          // A new connection lifecycle may have durable transcript rows that
          // were persisted while this renderer was offline. Keep the visible
          // cache, but require one lossless durable backfill for this lifecycle.
          historyHydrated: isSideChatSession(sessionId),
          confirmedEmptyHistory: isSideChatSession(sessionId),
          ...(isSideChatSession(sessionId) ? { historyStatus: 'ready' as const } : {}),
          awaitingReconnectSync: false,
          preHydrationSocketGapPending: false,
          historyBootstrapDisabled: options?.minimalBootstrap === true,
          activeGoal: existing?.activeGoal ?? null,
          slashCommands: existing?.slashCommands ?? [],
          composerDraft: existing?.composerDraft ?? null,
          composerPrefill: existing?.composerPrefill ?? null,
          repositoryLaunchDraft: existing?.repositoryLaunchDraft ?? null,
          queuedUserMessages: existing?.queuedUserMessages ?? [],
          backgroundAgentTasks: existing?.backgroundAgentTasks ?? {},
          agentTaskNotifications: existing?.agentTaskNotifications ?? {},
        },
      },
    }))

    wsManager.clearHandlers(sessionId)
    wsManager.connect(sessionId)
    wsManager.onConnectionState(sessionId, (connectionState) => {
      const currentSession = get().sessions[sessionId]
      if (!currentSession) return
      const currentBoundary = terminalReconnectHistoryBoundaries.get(sessionId)
      const hasCurrentReconnectBoundary =
        currentBoundary?.lifecycleGeneration === currentHistoryLifecycle(sessionId)
      const reconnectSnapshotGapContinued =
        connectionState === 'reconnecting' &&
        currentSession.connectionState === 'connected' &&
        currentSession.awaitingReconnectSync === true
      const preHydrationSocketGapStarted =
        connectionState === 'reconnecting' &&
        (
          currentSession.connectionState === 'connecting' ||
          currentSession.connectionState === 'connected'
        ) &&
        currentSession.awaitingReconnectSync !== true &&
        currentSession.historyHydrated !== true &&
        !hasCurrentReconnectBoundary
      const automaticReconnectStarted =
        connectionState === 'reconnecting' &&
        currentSession.connectionState === 'connected' &&
        !reconnectSnapshotGapContinued &&
        !preHydrationSocketGapStarted
      if (preHydrationSocketGapStarted) {
        // Freeze the pre-gap cache immediately, before connected clients can
        // enqueue user/error rows while sync_state is still in flight. Keep
        // the current lifecycle alive so its first cold REST remains useful.
        ensureTerminalReconnectHistoryBoundary(sessionId, currentSession, {
          activated: false,
          preHydrationGap: true,
        })
      }
      if (automaticReconnectStarted) {
        const pendingTerminalBoundary = hasCurrentReconnectBoundary
          ? currentBoundary
          : undefined
        const nextLifecycleGeneration = advanceHistoryLifecycle(sessionId)
        if (pendingTerminalBoundary) {
          const taskStoreAtReconnect = useCLITaskStore.getState()
          terminalReconnectHistoryBoundaries.set(sessionId, {
            ...pendingTerminalBoundary,
            pendingCompletionMessages: currentSession.chatState !== 'idle' && !currentSession.awaitingStopIdle &&
              !isScheduledTaskTurn(currentSession) ? currentSession.messages : pendingTerminalBoundary.pendingCompletionMessages,
            lifecycleGeneration: nextLifecycleGeneration,
            latestTerminalBoundaryCaptured: false,
            // Foreground transcript rows produced since an earlier failed
            // reconnect are now pre-disconnect state too. A later terminal
            // snapshot may replace them from durable history, while user,
            // error, goal, and background rows remain losslessly preserved.
            baselineMessagesById: new Map([
              ...pendingTerminalBoundary.baselineMessagesById,
              ...currentSession.messages
                .filter(isReconnectDiscardableForegroundMessage)
                .map((message) => [message.id, message] as const),
            ]),
            latestTerminalBaselineMessagesById: new Map([
              ...pendingTerminalBoundary.latestTerminalBaselineMessagesById,
              ...currentSession.messages
                .filter((message) =>
                  isReconnectDiscardableForegroundMessage(message) ||
                  message.type === 'goal_event')
                .map((message) => [message.id, message] as const),
            ]),
            // Background activity present before this newest gap is no longer
            // a live overlay for the next durable snapshot. Only activity that
            // mutates after this reconnect boundary may win per record.
            baselineBackgroundAgentTasks: currentSession.backgroundAgentTasks ?? {},
            baselineAgentTaskNotifications: currentSession.agentTaskNotifications,
            snapshotActiveBackgroundTaskIds: null,
            snapshotSettledBackgroundAgentTasks: {},
            latestReconnectTokenUsage: currentSession.tokenUsage,
            latestReconnectActiveGoalRevision:
              currentSession.activeGoalRevision ?? 0,
            latestReconnectTaskStoreSessionId: taskStoreAtReconnect.sessionId,
            latestReconnectTasks: taskStoreAtReconnect.tasks,
            latestReconnectReloadCompletionGeneration:
              historyReloadCompletionGenerations.get(sessionId) ?? 0,
          })
        } else {
          // Freeze the pre-disconnect cache before any messages from the new
          // socket can arrive. The subsequent durable backfill may replace
          // these rows, but must preserve user/error/progress rows received
          // between reconnecting and sync_state.
          ensureTerminalReconnectHistoryBoundary(sessionId, currentSession, {
            activated: false,
          })
        }
      }
      if (
        automaticReconnectStarted ||
        preHydrationSocketGapStarted ||
        reconnectSnapshotGapContinued
      ) {
        // Raw streaming buffers cannot be replayed safely across a socket gap.
        // Durable history restores completed output after sync_state. A first
        // handshake failure does not advance the history lifecycle here: its
        // normal cold REST remains useful even while the socket is unavailable.
        clearPendingDelta(sessionId)
        clearPendingToolInputDelta(sessionId)
        clearPendingThinkingDelta(sessionId)
        clearPendingTaskToolUseIds(sessionId)
        clearPendingToolParentUseIds(sessionId)
        clearPendingPermissionModeTimer(sessionId)
      }
      set((s) => ({
        sessions: updateSessionIn(s.sessions, sessionId, (session) => {
          const shouldResetRespondedPermissions =
            connectionState === 'disconnected' ||
            (connectionState === 'reconnecting' && session.connectionState === 'connected')
          return {
            connectionState,
            connectionSnapshotReady: false,
            ...(shouldResetRespondedPermissions ? { respondedPermissionRequestIds: {}, pendingPermissionMode: null } : {}),
            ...(automaticReconnectStarted
              ? {
                  historyStatus: 'idle' as const,
                  historyHydrated: false,
                  historyError: null,
                  awaitingReconnectSync: true,
                  preHydrationSocketGapPending: false,
                  scheduledTaskTurn: undefined,
                  streamingText: '',
                  streamingToolInput: '',
                }
              : preHydrationSocketGapStarted
                ? {
                    awaitingReconnectSync: true,
                    preHydrationSocketGapPending: true,
                  }
                : reconnectSnapshotGapContinued
                  ? {
                      // This socket also died before its authoritative snapshot.
                      // Do not concatenate already-flushed partials with a
                      // replay from the next transport attempt.
                      streamingText: '',
                      streamingToolInput: '',
                    }
                  : {}),
            stoppingBackgroundTaskIds:
              connectionState === 'connected' || session.stopAllSubagentsRequested
                ? session.stoppingBackgroundTaskIds
                : {},
          }
        }),
      }))
    })
    wsManager.onMessage(sessionId, (msg) => {
      if (msg.type === 'connected') {
        set((s) => ({ sessions: updateSessionIn(s.sessions, sessionId, () => ({
          connectionState: 'connected',
          connectionSnapshotReady: false,
        })) }))
      }
      get().handleServerMessage(sessionId, msg)
    })

    const runtimeSelection = useSessionRuntimeStore.getState().selections[sessionId]
    if (runtimeSelection && options?.applyRuntimeSelection !== false) {
      get().setSessionRuntime(sessionId, runtimeSelection)
    }
    if (
      options?.prewarm !== false &&
      !sessionId.startsWith('__') &&
      !useTeamStore.getState().getMemberBySessionId(sessionId) &&
      shouldPrewarmSession(sessionId)
    ) {
      wsManager.send(sessionId, { type: 'prewarm_session' })
    }

    if (!options?.minimalBootstrap || isSideChatSession(sessionId)) {
      if (!options?.minimalBootstrap) get().loadHistory(sessionId)
      const slashGeneration = advanceSlashCommandGeneration(sessionId)
      sessionsApi.getSlashCommands(sessionId)
        .then(({ commands }) => {
          if (!isCurrentSlashCommandGeneration(sessionId, slashGeneration)) return
          if (get().sessions[sessionId]) {
            set((s) => ({
              sessions: updateSessionIn(s.sessions, sessionId, () => ({
                slashCommands: normalizeSlashCommandList(commands),
              })),
            }))
          }
        })
        .catch(() => {
          // Keep existing slashCommands when initial discovery fails.
        })
    }
  },

  disconnectSession: (sessionId, options) => {
    const session = get().sessions[sessionId]
    if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
    if (pendingDeltaBySession.has(sessionId)) {
      const text = consumePendingDelta(sessionId)
      set((s) => ({ sessions: updateSessionIn(s.sessions, sessionId, (sess) => ({ streamingText: sess.streamingText + text })) }))
    }
    if (pendingThinkingDeltaBySession.has(sessionId)) {
      const thinkingText = consumePendingThinkingDelta(sessionId)
      if (thinkingText) {
        set((s) => ({
          sessions: updateSessionIn(s.sessions, sessionId, (sess) => ({
            messages: applyPendingThinkingDeltaToMessages(sess.messages, thinkingText),
            streamingResponseChars: sess.streamingResponseChars + thinkingText.length,
          })),
        }))
      }
    }
    clearPendingToolInputDelta(sessionId)
    clearPendingTaskToolUseIds(sessionId)
    clearPendingToolParentUseIds(sessionId)
    clearPendingPermissionModeTimer(sessionId)
    advanceHistoryLifecycle(sessionId)
    advanceSlashCommandGeneration(sessionId)
    useSessionStore.getState().clearLocallyCreatedEmptySession?.(sessionId)
    wsManager.disconnect(sessionId)
    if (options?.keepTranscript) {
      // connectToSession reopens a disconnected session on top of this cache.
      set((s) => ({
        sessions: updateSessionIn(s.sessions, sessionId, () => ({
          connectionState: 'disconnected',
          connectionSnapshotReady: false,
          confirmedEmptyHistory: false,
          respondedPermissionRequestIds: {},
          pendingPermissionMode: null,
          elapsedTimer: null,
        })),
      }))
      return
    }
    set((s) => {
      const { [sessionId]: _, ...rest } = s.sessions
      const { [sessionId]: _drafts, ...remainingDrafts } = s.askUserQuestionDrafts
      return { sessions: rest, askUserQuestionDrafts: remainingDrafts }
    })
  },

  sendMessage: (sessionId, content, attachments, options) => {
    const isMemberSession = !!useTeamStore.getState().getMemberBySessionId(sessionId)
    const subagentTab = useTabStore.getState().tabs.find(
      (tab) => tab.sessionId === sessionId && tab.type === 'subagent',
    )
    const isSubagentSession = Boolean(
      subagentTab?.sourceSessionId && subagentTab.subagentToolUseId,
    )
    const isDirectAgentSession = isMemberSession || isSubagentSession
    const outgoing: ClientMessage = {
      type: 'user_message',
      content,
      attachments,
      ...(options?.sessionReferences?.length ? { sessionReferences: options.sessionReferences } : {}),
    }
    if (!isDirectAgentSession) {
      // The server closes the socket (1009) for a frame over its input budget
      // and the client only reconnects, so the turn vanished without a trace:
      // no bubble, no error. Refuse it before the optimistic row and the title
      // update, and say why where the reply would have appeared.
      if (rejectOversizedMessage(sessionId, outgoing)) return false
      useSessionStore.getState().clearLocallyCreatedEmptySession?.(sessionId)
    }
    const hideDisplayContent = !isDirectAgentSession && options?.hideDisplayContent === true
    const userFacingContent =
      hideDisplayContent
        ? ''
        : options?.displayContent?.trim() || content.trim()
    const modelFacingContent = buildModelContent(content, attachments)
    const visibleAttachments: DisplayAttachmentRef[] | undefined = options?.displayAttachments ?? attachments
    const uiAttachments: UIAttachment[] | undefined =
      visibleAttachments && visibleAttachments.length > 0
        ? visibleAttachments.map((a) => {
            const previewUrl = a.previewUrl ?? (
              a.type === 'image' && !a.data && a.path
                ? getCachedDesktopImagePreview(a.path)
                : undefined
            )
            return {
              type: a.type,
              name: a.name || a.path || a.mimeType || a.type,
              path: a.path,
              data: a.data,
              ...(previewUrl ? { previewUrl } : {}),
              mimeType: a.mimeType,
              lineStart: a.lineStart,
              lineEnd: a.lineEnd,
              diffSide: a.diffSide,
              hunkId: a.hunkId,
              note: a.note,
              quote: a.quote,
              referenceKind: a.referenceKind,
              selectionNumber: a.selectionNumber,
            }
          })
        : undefined

    const taskStore = useCLITaskStore.getState()
    const sessionTasks = taskStore.sessionId === sessionId ? taskStore.tasks : []
    const allTasksDone = sessionTasks.length > 0 && sessionTasks.every((t) => t.status === 'completed')
    const completedTaskSummary = allTasksDone
      ? sessionTasks.map((t) => ({ id: t.id, subject: t.subject, status: t.status, activeForm: t.activeForm }))
      : []

    if (!isDirectAgentSession && allTasksDone) {
      void taskStore.resetCompletedTasks(sessionId)
    }

    if (!isDirectAgentSession) {
      updateOptimisticSessionTitle(sessionId, userFacingContent || content.trim())
    }

    // An explicit send returns to the live conversation; background events do not.
    historyPageControllers.get(sessionId)?.abort()
    historyPageControllers.delete(sessionId)
    set((s) => {
      const session = s.sessions[sessionId] ?? createDefaultSessionState()
      const bufferedThinking = consumePendingThinkingDelta(sessionId)
      const bufferedDelta = consumePendingDelta(sessionId)
      const pendingAssistantText = `${session.streamingText}${bufferedDelta}`
      const now = Date.now()

      const baseMessages = applyPendingThinkingDeltaToMessages(session.messages, bufferedThinking)
      const newMessages = pendingAssistantText.trim()
        ? appendAssistantTextMessage(baseMessages, pendingAssistantText, now)
        : [...baseMessages]
      if (!isDirectAgentSession && allTasksDone) {
        newMessages.push({
          id: nextId(),
          type: 'task_summary',
          tasks: completedTaskSummary,
          timestamp: now,
        })
      }
      newMessages.push({
        id: nextId(),
        type: 'user_text',
        ...(options?.sessionReferences?.length ? { sessionReferences: options.sessionReferences } : {}),
        content: userFacingContent,
        ...(userFacingContent !== modelFacingContent ? { modelContent: modelFacingContent } : {}),
        attachments: isDirectAgentSession ? undefined : uiAttachments,
        timestamp: now,
        ...(isDirectAgentSession ? { pending: true } : { awaitingReplay: true }),
      })

      if (!isDirectAgentSession && session.elapsedTimer) clearInterval(session.elapsedTimer)

      const timer = !isDirectAgentSession
        ? setInterval(() => {
            set((st) => ({ sessions: updateSessionIn(st.sessions, sessionId, (sess) => ({ elapsedSeconds: sess.elapsedSeconds + 1 })) }))
          }, 1000)
        : null

      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...session,
            messages: newMessages,
            confirmedEmptyHistory: false,
            scheduledTaskTurn: false,
            historyPageLoading: false,
            chatState: 'thinking',
            awaitingStopIdle: false,
            restoreIdleAfterPermissions: false,
            pendingBackgroundContinue: [],
            backgroundContinueNoticeId: undefined,
            isPreparingTurn: false,
            promptSuggestion: null,
            historyMutationEpoch: (session.historyMutationEpoch ?? 0) + 1,
            elapsedSeconds: 0,
            replaceHistoryOnCompletion: false,
            streamingText: '',
            streamingResponseChars: 0,
            statusVerb: isDirectAgentSession ? '' : randomSpinnerVerb(),
            apiRetry: null,
            streamingFallback: null,
            elapsedTimer: timer,
            connectionState: isDirectAgentSession ? 'connected' : session.connectionState,
          },
        },
      }
    })

    if (isMemberSession) {
      void useTeamStore.getState().sendMessageToMember(sessionId, userFacingContent)
        .catch((err) => {
          set((s) => ({
            sessions: updateSessionIn(s.sessions, sessionId, (session) => ({
              chatState: 'idle',
              messages: [
                ...session.messages,
                {
                  id: nextId(),
                  type: 'error',
                  message: teamMemberMessageFailure(err),
                  code: 'TEAM_MEMBER_MESSAGE_FAILED',
                  timestamp: Date.now(),
                },
              ],
            })),
          }))
        })
      return true
    }

    if (
      isSubagentSession &&
      subagentTab?.sourceSessionId &&
      subagentTab.subagentToolUseId
    ) {
      void subagentsApi.sendMessage(
        subagentTab.sourceSessionId,
        subagentTab.subagentToolUseId,
        userFacingContent,
        subagentTab.subagentTaskId,
      ).catch((err) => {
        set((s) => ({
          sessions: updateSessionIn(s.sessions, sessionId, (session) => {
            const messages = [...session.messages]
            for (let index = messages.length - 1; index >= 0; index -= 1) {
              const message = messages[index]
              if (
                message?.type === 'user_text' &&
                message.pending === true &&
                message.content === userFacingContent
              ) {
                messages[index] = { ...message, pending: false }
                break
              }
            }
            messages.push({
              id: nextId(),
              type: 'error',
              message: err instanceof Error ? err.message : String(err),
              code: 'SUBAGENT_MESSAGE_FAILED',
              timestamp: Date.now(),
            })
            return { chatState: 'idle', messages }
          }),
        }))
      })
      return true
    }

    const selection = useSessionRuntimeStore.getState().selections[sessionId]
    if (selection) {
      const reconciled = reconcileProviderRuntimeSelection(sessionId, selection)
      if (reconciled !== selection) get().setSessionRuntime(sessionId, selection)
    } else {
      const knownSession = useSessionStore.getState().sessions.find((session) => session.id === sessionId)
      if (knownSession?.runtimeProviderId === ANTIGRAVITY_ACP_PROVIDER_ID) {
        const antigravity = useProviderStore.getState().antigravity
        const modelId = knownSession.runtimeModelId
          ?? antigravity?.currentModelId
          ?? antigravity?.models[0]?.id
          ?? ANTIGRAVITY_ACP_DEFAULT_MODEL_ID
        const matchedModel = antigravity?.models.find((model) => model.id === modelId)
        const supportedEfforts = matchedModel?.supportedReasoningEfforts
        const rawEffort = knownSession.effortLevel ?? antigravity?.currentEffortLevel
        const effortLevel = Array.isArray(supportedEfforts)
          ? (rawEffort && supportedEfforts.includes(rawEffort) ? rawEffort : matchedModel?.defaultReasoningEffort)
          : rawEffort
        const antigravitySelection = reconcileProviderRuntimeSelection(sessionId, {
          providerId: ANTIGRAVITY_ACP_PROVIDER_ID,
          modelId,
          ...(effortLevel ? { effortLevel } : {}),
        })
        useSessionRuntimeStore.getState().setSelection(sessionId, antigravitySelection)
      } else {
        const providers = useProviderStore.getState()
        const settings = useSettingsStore.getState()
        const configuredDefault = resolveActiveProviderRuntimeSelection(
          providers.activeId, settings.activeProviderName, providers.providers, settings.currentModel?.id,
        )
        if (configuredDefault) {
          const defaultSelection = reconcileProviderRuntimeSelection(sessionId, {
            ...configuredDefault, effortLevel: settings.effortLevel,
          })
          useSessionRuntimeStore.getState().setSelection(sessionId, defaultSelection)
          get().setSessionRuntime(sessionId, defaultSelection)
        }
      }
    }
    wsManager.send(sessionId, outgoing)
    return true
  },

  respondToPermission: (sessionId, requestId, allowed, options) => {
    const initialSession = get().sessions[sessionId]
    const pending = getPendingPermission(initialSession, requestId)
    if (pending?.planRuntimeSubmission) return false
    const payload: ClientMessage = {
      type: 'permission_response',
      requestId,
      allowed,
      ...(options?.rule ? { rule: options.rule } : {}),
      ...(options?.updatedInput ? { updatedInput: options.updatedInput } : {}),
      ...(options?.denyMessage ? { denyMessage: options.denyMessage } : {}),
      ...(options?.attachments?.length ? { attachments: options.attachments } : {}),
      ...(options?.permissionUpdates?.length ? { permissionUpdates: options.permissionUpdates } : {}),
      ...(options?.runtimeOverride ? { runtimeOverride: options.runtimeOverride } : {}),
    }
    if (options?.attachments?.length && rejectOversizedMessage(sessionId, payload)) return false
    if (options?.attachments?.length && pending) {
      pendingAttachmentPermissionStash.set(`${sessionId}:${requestId}`, {
        permission: pending,
        restoreIdleAfterPermissions: initialSession?.restoreIdleAfterPermissions === true,
      })
    }
    const submittingPlanRuntime = pending?.toolName === 'ExitPlanMode' && options?.runtimeOverride
    if (submittingPlanRuntime) {
      const runtime = useSessionRuntimeStore.getState()
      const previousSelection = runtime.selections[sessionId]
      runtime.setSelection(sessionId, submittingPlanRuntime)
      const stagedSelection = useSessionRuntimeStore.getState().selections[sessionId]
      const submitted = { ...pending, planRuntimeSubmission: { previousSelection, stagedSelection }, planRuntimeError: undefined }
      set((s) => ({
        sessions: updateSessionIn(s.sessions, sessionId, (session) => ({
          pendingPermissions: { ...getPendingPermissionRecord(session), [requestId]: submitted },
          pendingPermission: session.pendingPermission?.requestId === requestId ? submitted : session.pendingPermission,
        })),
      }))
    }
    wsManager.send(sessionId, payload)
    if (submittingPlanRuntime) return true
    let shouldSyncIdleTabStatus = false
    let clearedElapsedTimer: ReturnType<typeof setInterval> | null = null
    set((s) => ({
      sessions: updateSessionIn(s.sessions, sessionId, (session) => {
        const pendingPermissions = getPendingPermissionRecord(session)
        delete pendingPermissions[requestId]
        const remainingPermissions = Object.values(pendingPermissions)
        const hasRemainingPermissions = remainingPermissions.length > 0 ||
          Object.keys(getPendingComputerUsePermissionRecord(session)).length > 0
        const returningDelegatedIdle = !hasRemainingPermissions && session.restoreIdleAfterPermissions === true
        if (returningDelegatedIdle) {
          shouldSyncIdleTabStatus = true
          if (session.elapsedTimer) clearedElapsedTimer = session.elapsedTimer
        }

        return {
          pendingPermissions,
          pendingPermission: remainingPermissions[remainingPermissions.length - 1] ?? null,
          respondedPermissionRequestIds: recordRespondedPermissionRequestId(
            session.respondedPermissionRequestIds,
            requestId,
          ),
          awaitingStopIdle: false,
          chatState: hasRemainingPermissions
            ? 'permission_pending'
            : returningDelegatedIdle
              ? 'idle'
              : allowed ? 'tool_executing' : 'idle',
          ...(!hasRemainingPermissions ? { restoreIdleAfterPermissions: false } : {}),
          ...(clearedElapsedTimer ? { elapsedTimer: null } : {}),
        }
      }),
    }))
    if (clearedElapsedTimer) clearInterval(clearedElapsedTimer)
    if (shouldSyncIdleTabStatus) {
      const currentSession = get().sessions[sessionId]
      syncIdleTabStatus(sessionId, currentSession?.backgroundAgentTasks)
    }
    return true
  },

  recordAskUserQuestionActivity: (sessionId, requestId) => {
    wsManager.send(sessionId, { type: 'ask_user_question_activity', requestId })
  },

  respondToComputerUsePermission: (sessionId, requestId, response) => {
    wsManager.send(sessionId, {
      type: 'computer_use_permission_response',
      requestId,
      response,
    })
    set((s) => ({
      sessions: updateSessionIn(s.sessions, sessionId, (session) => {
        const pendingComputerUsePermissions = getPendingComputerUsePermissionRecord(session)
        delete pendingComputerUsePermissions[requestId]
        const remainingPermissions = Object.values(pendingComputerUsePermissions)
        const hasRemainingPermissions = Object.keys(getPendingPermissionRecord(session)).length > 0 ||
          remainingPermissions.length > 0

        return {
          pendingComputerUsePermissions,
          pendingComputerUsePermission: getCurrentComputerUsePermission(
            pendingComputerUsePermissions,
            session.pendingComputerUsePermission,
          ),
          awaitingStopIdle: false,
          chatState: hasRemainingPermissions
            ? 'permission_pending'
            : response.userConsented === false ? 'idle' : 'tool_executing',
          ...(!hasRemainingPermissions ? { restoreIdleAfterPermissions: false } : {}),
        }
      }),
    }))
  },

  setSessionRuntime: (sessionId, selection) => {
    const reconciled = reconcileProviderRuntimeSelection(sessionId, selection)
    if (reconciled !== selection) {
      useSessionRuntimeStore.getState().setSelection(sessionId, reconciled)
    }
    wsManager.send(sessionId, {
      type: 'set_runtime_config',
      ...reconciled,
    })
  },

  setSessionPermissionMode: (sessionId, mode) => {
    // Allowed mid-turn: the server applies it to the running CLI, so tool calls
    // after the switch use the new mode without interrupting the turn.
    const session = get().sessions[sessionId]
    if (!session) return
    wsManager.send(sessionId, { type: 'set_permission_mode', mode })
    if (session.permissionMode === mode && !session.pendingPermissionMode) {
      return
    }
    const requestedAt = Date.now()
    clearPendingPermissionModeTimer(sessionId)
    const timer = setTimeout(() => {
      pendingPermissionModeTimerBySession.delete(sessionId)
      const latest = get().sessions[sessionId]
      if (
        latest?.pendingPermissionMode?.status === 'applying' &&
        latest.pendingPermissionMode.requestedAt === requestedAt
      ) {
        set((s) => ({
          sessions: updateSessionIn(s.sessions, sessionId, () => ({
            pendingPermissionMode: null,
          })),
        }))
        useUIStore?.getState().addToast({
          type: 'error',
          message: t('permMode.switchTimeout'),
        })
      }
    }, PENDING_PERMISSION_MODE_TIMEOUT_MS)
    pendingPermissionModeTimerBySession.set(sessionId, timer)
    set((s) => ({
      sessions: updateSessionIn(s.sessions, sessionId, () => ({
        pendingPermissionMode: {
          target: mode,
          status: 'applying',
          requestedAt,
        },
      })),
    }))
  },

  stopGeneration: (sessionId) => {
    const boundary = terminalReconnectHistoryBoundaries.get(sessionId)
    if (boundary) delete boundary.pendingCompletionMessages
    wsManager.send(sessionId, { type: 'stop_generation' })
    if (
      !isSideChatSession(sessionId) &&
      !sessionId.startsWith('__') &&
      (wsManager as { isConnected?: (id: string) => boolean }).isConnected?.(sessionId) === false
    ) {
      void (sessionsApi as { stopChat?: (id: string) => Promise<unknown> }).stopChat?.(sessionId)?.catch(() => {})
    }
    const bufferedThinking = consumePendingThinkingDelta(sessionId)
    const bufferedText = consumePendingDelta(sessionId)
    clearPendingToolInputDelta(sessionId)
    clearPendingTaskToolUseIds(sessionId)
    clearPendingToolParentUseIds(sessionId)
    let hasRunningBackgroundAgents = false
    set((s) => {
      const session = s.sessions[sessionId]
      if (!session) return s
      hasRunningBackgroundAgents = hasRunningBackgroundTasks(session.backgroundAgentTasks)
      if (session.elapsedTimer) clearInterval(session.elapsedTimer)
      const stoppingBackgroundTaskIds = { ...session.stoppingBackgroundTaskIds }
      for (const task of Object.values(session.backgroundAgentTasks ?? {})) {
        if (isCancellableSubagentTask(task)) {
          stoppingBackgroundTaskIds[task.taskId] = true
        }
      }
      const messagesWithThinking = applyPendingThinkingDeltaToMessages(session.messages, bufferedThinking)
      const pendingAssistantText = `${session.streamingText}${bufferedText}`
      const messagesWithFlushedText = pendingAssistantText.trim()
        ? appendAssistantTextMessage(messagesWithThinking, pendingAssistantText, Date.now())
        : messagesWithThinking
      const stoppedMessages = pendingAssistantText.trim()
        ? [...messagesWithFlushedText, {
            id: nextId(),
            type: 'system' as const,
            content: t('chat.generationStopped'),
            generationStopped: true,
            timestamp: Date.now(),
          }]
        : messagesWithFlushedText
      return {
        sessions: {
          ...s.sessions,
          [sessionId]: {
            ...session,
            messages: markPendingToolUseMessagesStopped(stoppedMessages),
            chatState: 'idle',
            ...(session.cliRunState === 'running' && !hasRunningBackgroundAgents
              ? { cliRunState: 'idle' }
              : {}),
            awaitingStopIdle: true,
            promptSuggestion: null,
            activeToolUseId: null,
            activeToolName: null,
            activeThinkingId: null,
            streamingText: '',
            streamingToolInput: '',
            statusVerb: '',
            pendingPermission: null,
            pendingPermissions: {},
            pendingComputerUsePermission: null,
            pendingComputerUsePermissions: {},
            restoreIdleAfterPermissions: false,
            apiRetry: null,
            streamingFallback: null,
            stoppingBackgroundTaskIds,
            stopAllSubagentsRequested: true,
            elapsedTimer: null,
          },
        },
      }
    })
    useTabStore.getState().updateTabStatus(sessionId, hasRunningBackgroundAgents ? 'running' : 'idle')
    useLivePreviewPipStore.getState().markSessionTurnEnded(sessionId)
  },

  stopBackgroundTask: (sessionId, taskId) => {
    const session = get().sessions[sessionId]
    const task = session?.backgroundAgentTasks?.[taskId]
    if (!task || task.status !== 'running' || session?.stoppingBackgroundTaskIds?.[taskId]) return

    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, (current) => ({
        stoppingBackgroundTaskIds: {
          ...current.stoppingBackgroundTaskIds,
          [taskId]: true,
        },
      })),
    }))
    wsManager.send(sessionId, { type: 'stop_background_task', taskId })
  },

  loadHistory: async (sessionId, options) => {
    if (isSideChatSession(sessionId)) {
      set((state) => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyStatus: 'ready', historyHydrated: true })) }))
      return
    }
    if (historyPageControllers.has(sessionId)) {
      historyPageControllers.get(sessionId)?.abort()
      historyPageControllers.delete(sessionId)
      set((state) => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyPageLoading: false })) }))
    }
    const lifecycleGeneration = currentHistoryLifecycle(sessionId)
    const existingLoad = historyLoadsInFlight.get(sessionId)
    if (existingLoad?.lifecycleGeneration === lifecycleGeneration) {
      return existingLoad.promise
    }
    if (existingLoad) {
      existingLoad.controller.abort()
      historyLoadsInFlight.delete(sessionId)
    }
    const controller = new AbortController()
    historyRecoveryControllers.get(sessionId)?.abort()
    historyRecoveryControllers.delete(sessionId)

    // Workflow runs are rebuilt from disk alongside the transcript. Without
    // this, reopening a session that ran a workflow showed no trace of it —
    // the progress stream that populates the panel is live-only.
    void useWorkflowStore.getState().hydrateSession(sessionId)

    const sessionAtLoadStart = get().sessions[sessionId]
    const taskStoreAtLoadStart = useCLITaskStore.getState()
    let terminalReconnectBoundary = terminalReconnectHistoryBoundaries.get(sessionId)
    if (
      terminalReconnectBoundary?.lifecycleGeneration !== lifecycleGeneration
    ) {
      terminalReconnectHistoryBoundaries.delete(sessionId)
      terminalReconnectBoundary = undefined
    }
    if (options?.mode === 'terminal-reconnect') {
      terminalReconnectBoundary = ensureTerminalReconnectHistoryBoundary(
        sessionId,
        sessionAtLoadStart,
        { activated: true },
      )
    }
    // A dormant reconnect boundary still supplies pre-reconnect revision and
    // reference guards. Only an idle/terminal snapshot authorizes discarding
    // its cached message ids.
    const discardBaselineMessages = terminalReconnectBoundary?.activated === true
    const shouldBackfillColdHistory = discardBaselineMessages ||
      sessionAtLoadStart?.historyHydrated !== true
    const reconcileReconnectBackgroundActivity = Boolean(
      terminalReconnectBoundary && shouldBackfillColdHistory,
    )
    const useLatestReconnectBaselines = Boolean(
      terminalReconnectBoundary &&
      (
        options?.mode === 'terminal-reconnect' ||
        (terminalReconnectBoundary.activated && sessionAtLoadStart?.chatState === 'idle')
      ),
    )
    const discardedBaselineMessagesById = useLatestReconnectBaselines &&
      terminalReconnectBoundary
      ? terminalReconnectBoundary.latestTerminalBaselineMessagesById
      : terminalReconnectBoundary?.baselineMessagesById
    const requestedMutationEpoch = sessionAtLoadStart?.historyMutationEpoch ?? 0
    const requestedMessages = sessionAtLoadStart?.messages
    const requestedTokenUsage = terminalReconnectBoundary
      ? useLatestReconnectBaselines
        ? terminalReconnectBoundary.latestReconnectTokenUsage
        : terminalReconnectBoundary.requestedTokenUsage
      : sessionAtLoadStart?.tokenUsage
    const requestedActiveGoalRevision = terminalReconnectBoundary
      ? useLatestReconnectBaselines
        ? terminalReconnectBoundary.latestReconnectActiveGoalRevision
        : terminalReconnectBoundary.requestedActiveGoalRevision
      : sessionAtLoadStart?.activeGoalRevision ?? 0
    const requestedTaskStoreSessionId = terminalReconnectBoundary
      ? useLatestReconnectBaselines
        ? terminalReconnectBoundary.latestReconnectTaskStoreSessionId
        : terminalReconnectBoundary.requestedTaskStoreSessionId
      : taskStoreAtLoadStart.sessionId
    const requestedTasks = terminalReconnectBoundary
      ? useLatestReconnectBaselines
        ? terminalReconnectBoundary.latestReconnectTasks
        : terminalReconnectBoundary.requestedTasks
      : taskStoreAtLoadStart.tasks
    const requestedReloadCompletionGeneration = terminalReconnectBoundary
      ? useLatestReconnectBaselines
        ? terminalReconnectBoundary.latestReconnectReloadCompletionGeneration
        : terminalReconnectBoundary.requestedReloadCompletionGeneration
      : historyReloadCompletionGenerations.get(sessionId) ?? 0
    let load!: Promise<void>
    load = (async () => {
      try {
        set((state) => {
          if (!isCurrentHistoryLifecycle(sessionId, lifecycleGeneration)) return state
          const session = state.sessions[sessionId]
          if (!session) return state
          return {
            sessions: updateSessionIn(state.sessions, sessionId, () => ({
              historyStatus: 'loading',
              historyError: null,
            })),
          }
        })
        const {
          uiMessages,
          page,
          historyComplete,
          activeGoal,
          hasRestoredGoalState,
          restoredNotifications,
          restoredBackgroundTasks,
          lastTodos,
          hasMessagesAfterTaskCompletion,
          tokenUsage,
        } = await fetchAndMapSessionHistory(
          sessionId,
          sessionOwnedActivityToolUseIds(get().sessions[sessionId]),
          controller.signal,
        )
        durableHistoryRows.set(sessionId, new WeakSet(uiMessages))
        let historyApplied = false
        let recoveredCompletion: UnreadCompletion | undefined
        set((state) => {
          if (!isCurrentHistoryLifecycle(sessionId, lifecycleGeneration)) return state
          const session = state.sessions[sessionId]
          if (!session) return state
          const currentPreHydrationBoundary =
            terminalReconnectHistoryBoundaries.get(sessionId)
          const activityReconnectBoundary = terminalReconnectBoundary ?? (
            currentPreHydrationBoundary?.preHydrationGap === true &&
            currentPreHydrationBoundary.lifecycleGeneration === lifecycleGeneration
              ? currentPreHydrationBoundary
              : undefined
          )
          // The first cold request can predate the socket gap that it overlaps.
          // Re-read that dormant boundary at apply time so background task and
          // notification mutations received after the gap still overlay its
          // stale REST snapshot (including explicit notification deletion).
          const reconcileBackgroundActivityAtApply =
            reconcileReconnectBackgroundActivity || Boolean(
              activityReconnectBoundary && shouldBackfillColdHistory,
            )
          const reloadCompletionGenerationChanged =
            (historyReloadCompletionGenerations.get(sessionId) ?? 0) !==
              requestedReloadCompletionGeneration
          if (
            !shouldBackfillColdHistory &&
            (session.historyMutationEpoch ?? 0) !== requestedMutationEpoch
          ) {
            const abortedLoadUpdate = buildAbortedHistoryLoadUpdate(session)
            return Object.keys(abortedLoadUpdate).length > 0
              ? {
                  sessions: updateSessionIn(
                    state.sessions,
                    sessionId,
                    () => abortedLoadUpdate,
                  ),
                }
              : state
          }
          if (reloadCompletionGenerationChanged) {
            return state
          }
          const tokenUsageChangedWhileLoading = shouldBackfillColdHistory &&
            session.tokenUsage !== requestedTokenUsage
          const restoredTokenUsage = discardBaselineMessages && tokenUsage === null
            ? { input_tokens: 0, output_tokens: 0 }
            : tokenUsage
          historyApplied = true
          const before = terminalReconnectBoundary?.pendingCompletionMessages
          if (before && discardBaselineMessages && session.chatState === 'idle') {
            const previousIds = new Set(before.map(row => row.id))
            const hasNewTurn = session.messages.some(row => !previousIds.has(row.id) &&
              (row.type === 'user_text' || row.type === 'error' || (row.type === 'system' && row.generationStopped)))
            if (!hasNewTurn) recoveredCompletion = recoveredUnreadCompletion(before, uiMessages)
          }
          if (session.messages.length > 0) {
            return { sessions: updateSessionIn(state.sessions, sessionId, (s) => {
              const currentBackgroundAgentTasks = reconcileBackgroundActivityAtApply &&
                activityReconnectBoundary
                ? liveBackgroundTasksAfterBoundary(
                    s.backgroundAgentTasks ?? {},
                    activityReconnectBoundary,
                  )
                : s.backgroundAgentTasks ?? {}
              const currentAgentTaskNotifications =
                reconcileBackgroundActivityAtApply && activityReconnectBoundary
                  ? liveAgentTaskNotificationsAfterBoundary(
                      s.agentTaskNotifications,
                      activityReconnectBoundary,
                    )
                  : s.agentTaskNotifications
              const applicableRestoredNotifications =
                reconcileBackgroundActivityAtApply && activityReconnectBoundary
                  ? restoredAgentTaskNotificationsAfterBoundary(
                      restoredNotifications,
                      s.agentTaskNotifications,
                      currentBackgroundAgentTasks,
                      activityReconnectBoundary,
                    )
                  : restoredNotifications
              const backgroundAgentTasks = reconcileBackgroundActivityAtApply &&
                activityReconnectBoundary
                ? mergeBackgroundAgentTaskRecords(
                    applyReconnectActiveTaskSnapshot(
                      restoredBackgroundTasks,
                      activityReconnectBoundary.snapshotActiveBackgroundTaskIds,
                    ),
                    currentBackgroundAgentTasks,
                  )
                : mergeBackgroundAgentTaskRecords(
                    currentBackgroundAgentTasks,
                    restoredBackgroundTasks,
                  )
              const currentLiveMessages = discardBaselineMessages
                ? s.messages.filter((message) =>
                    discardedBaselineMessagesById?.get(message.id) !== message)
                : terminalReconnectBoundary
                  ? s.messages.filter((message) =>
                      terminalReconnectBoundary
                        .preHydrationRestoredMessagesById.get(message.id) !== message &&
                      (
                        !hasRestoredGoalState ||
                        message.type !== 'goal_event' ||
                        discardedBaselineMessagesById?.get(message.id) !== message
                      ))
                : s.messages
              const liveMessages = !discardBaselineMessages &&
                shouldBackfillColdHistory &&
                s.chatState === 'idle' &&
                s.messages === requestedMessages
                ? dropDuplicateTranscriptTextMessages(
                    mergeRestoredTranscriptMessageIds(s.messages, uiMessages),
                  )
                : currentLiveMessages
              const messages = shouldBackfillColdHistory
                ? mergeBackgroundTaskMessages(
                    mergeColdRestoredHistoryIntoLiveMessages(
                      uiMessages,
                      liveMessages,
                      terminalReconnectBoundary?.preHydrationRestoredMessagesById,
                    ),
                    backgroundAgentTasks,
                  )
                : mergeRestoredHistoryIntoLiveMessages(
                    mergeBackgroundTaskMessages(s.messages, backgroundAgentTasks),
                    uiMessages,
                  )
              const agentTaskNotifications = mergeAgentTaskNotificationRecords(
                currentAgentTaskNotifications,
                applicableRestoredNotifications,
                backgroundAgentTasks,
              )
              const nextTokenUsage = tokenUsageChangedWhileLoading
                ? s.tokenUsage
                : restoredTokenUsage ?? s.tokenUsage
              rebasePreHydrationBoundaryAfterHistoryApply(
                sessionId,
                s,
                {
                  messages,
                  tokenUsage: nextTokenUsage,
                  backgroundAgentTasks,
                  agentTaskNotifications,
                },
              )
              return {
                historyStatus: 'ready',
                historyPage: page,
                historyWindowed: !historyComplete,
                historyRecoveryStatus: historyComplete ? 'ready' : 'loading',
                historyHydrated: true,
                confirmedEmptyHistory: messages.length === 0,
                historyError: null,
                ...(shouldBackfillColdHistory ? {
                  streamAttemptStartIndex: rebaseStreamAttemptStartIndex(
                    s.messages,
                    messages,
                    s.streamAttemptStartIndex,
                  ),
                } : {}),
                activeGoal: activeGoalAfterHistoryLoad(
                  s,
                  requestedActiveGoalRevision,
                  activeGoal,
                  hasRestoredGoalState,
                  discardBaselineMessages && historyComplete,
                ),
                agentTaskNotifications,
                ...(discardBaselineMessages && historyComplete ? { agentTaskNotificationsEvicted: false } : {}),
                backgroundAgentTasks,
                tokenUsage: nextTokenUsage,
                ...reconcilePendingBackgroundTaskStopFailures(
                  s,
                  backgroundAgentTasks,
                  messages,
                ),
              }
            }) }
          }
          return { sessions: updateSessionIn(state.sessions, sessionId, (s) => {
            const currentBackgroundAgentTasks = reconcileBackgroundActivityAtApply &&
              activityReconnectBoundary
              ? liveBackgroundTasksAfterBoundary(
                  s.backgroundAgentTasks ?? {},
                  activityReconnectBoundary,
                )
              : s.backgroundAgentTasks ?? {}
            const currentAgentTaskNotifications =
              reconcileBackgroundActivityAtApply && activityReconnectBoundary
                ? liveAgentTaskNotificationsAfterBoundary(
                    s.agentTaskNotifications,
                    activityReconnectBoundary,
                  )
                : s.agentTaskNotifications
            const applicableRestoredNotifications =
              reconcileBackgroundActivityAtApply && activityReconnectBoundary
                ? restoredAgentTaskNotificationsAfterBoundary(
                    restoredNotifications,
                    s.agentTaskNotifications,
                    currentBackgroundAgentTasks,
                    activityReconnectBoundary,
                  )
                : restoredNotifications
            const backgroundAgentTasks = reconcileBackgroundActivityAtApply &&
              activityReconnectBoundary
              ? mergeBackgroundAgentTaskRecords(
                  applyReconnectActiveTaskSnapshot(
                    restoredBackgroundTasks,
                    activityReconnectBoundary.snapshotActiveBackgroundTaskIds,
                  ),
                  currentBackgroundAgentTasks,
                )
              : mergeBackgroundAgentTaskRecords(
                  currentBackgroundAgentTasks,
                  restoredBackgroundTasks,
                )
            const messages = mergeBackgroundTaskMessages(uiMessages, backgroundAgentTasks)
            const agentTaskNotifications = mergeAgentTaskNotificationRecords(
              currentAgentTaskNotifications,
              applicableRestoredNotifications,
              backgroundAgentTasks,
            )
            const nextTokenUsage = tokenUsageChangedWhileLoading
              ? s.tokenUsage
              : restoredTokenUsage ?? s.tokenUsage
            rebasePreHydrationBoundaryAfterHistoryApply(
              sessionId,
              s,
              {
                messages,
                tokenUsage: nextTokenUsage,
                backgroundAgentTasks,
                agentTaskNotifications,
              },
            )
            return {
              historyStatus: 'ready',
              historyPage: page,
              historyWindowed: !historyComplete,
              historyRecoveryStatus: historyComplete ? 'ready' : 'loading',
              historyHydrated: true,
              confirmedEmptyHistory: messages.length === 0,
              historyError: null,
              ...(shouldBackfillColdHistory ? {
                streamAttemptStartIndex: rebaseStreamAttemptStartIndex(
                  s.messages,
                  messages,
                  s.streamAttemptStartIndex,
                ),
              } : {}),
              activeGoal: activeGoalAfterHistoryLoad(
                s,
                requestedActiveGoalRevision,
                activeGoal,
                hasRestoredGoalState,
                discardBaselineMessages && historyComplete,
              ),
              agentTaskNotifications,
              ...(discardBaselineMessages && historyComplete ? { agentTaskNotificationsEvicted: false } : {}),
              backgroundAgentTasks,
              tokenUsage: nextTokenUsage,
              ...reconcilePendingBackgroundTaskStopFailures(
                s,
                backgroundAgentTasks,
                messages,
              ),
            }
          }) }
        })
        if (!historyApplied) return
        if (recoveredCompletion) {
          const unreadCompletions = new Map(get().unreadCompletions).set(sessionId, recoveredCompletion)
          set({ unreadCompletions })
        }
        if (!historyComplete && page) void recoverSessionHistory(sessionId, page.sourceVersion)
        if (
          terminalReconnectBoundary &&
          !terminalReconnectBoundary.preHydrationGap &&
          terminalReconnectHistoryBoundaries.get(sessionId) === terminalReconnectBoundary
        ) {
          terminalReconnectHistoryBoundaries.delete(sessionId)
        }
        const currentTaskStore = useCLITaskStore.getState()
        const taskStoreChangedWhileLoading =
          currentTaskStore.sessionId !== requestedTaskStoreSessionId ||
          currentTaskStore.tasks !== requestedTasks
        if (historyComplete && !taskStoreChangedWhileLoading) {
          if (lastTodos && lastTodos.length > 0) {
            if (
              currentTaskStore.sessionId === sessionId &&
              (
                discardBaselineMessages ||
                terminalReconnectBoundary !== undefined ||
                currentTaskStore.tasks.length === 0
              )
            ) {
              currentTaskStore.setTasksFromTodos(lastTodos, sessionId)
            }
          } else {
            currentTaskStore.setTasksFromTodos([], sessionId)
          }
          if (hasMessagesAfterTaskCompletion) {
            currentTaskStore.markCompletedAndDismissed(sessionId)
          }
          rebasePreHydrationBoundaryAfterTaskHistoryApply(
            sessionId,
            requestedTaskStoreSessionId,
            requestedTasks,
          )
        }
      } catch (error) {
        // Session may not have messages yet
        set((state) => {
          if (!isCurrentHistoryLifecycle(sessionId, lifecycleGeneration)) return state
          const session = state.sessions[sessionId]
          if (!session) return state
          const reloadCompletionGenerationChanged =
            (historyReloadCompletionGenerations.get(sessionId) ?? 0) !==
              requestedReloadCompletionGeneration
          if (
            !shouldBackfillColdHistory &&
            (session.historyMutationEpoch ?? 0) !== requestedMutationEpoch
          ) {
            const abortedLoadUpdate = buildAbortedHistoryLoadUpdate(session)
            return Object.keys(abortedLoadUpdate).length > 0
              ? {
                  sessions: updateSessionIn(
                    state.sessions,
                    sessionId,
                    () => abortedLoadUpdate,
                  ),
                }
              : state
          }
          if (reloadCompletionGenerationChanged) {
            return state
          }
          const pendingFailureUpdate = reconcilePendingBackgroundTaskStopFailures(
            session,
            session.backgroundAgentTasks ?? {},
            session.messages,
          )
          return {
            sessions: updateSessionIn(state.sessions, sessionId, () => ({
              historyStatus: 'error',
              confirmedEmptyHistory: false,
              historyError: describeHistoryLoadError(error),
              ...pendingFailureUpdate,
            })),
          }
        })
      } finally {
        const currentLoad = historyLoadsInFlight.get(sessionId)
        if (
          currentLoad?.promise === load &&
          currentLoad.lifecycleGeneration === lifecycleGeneration
        ) {
          historyLoadsInFlight.delete(sessionId)
        }
      }
    })()

    historyLoadsInFlight.set(sessionId, {
      lifecycleGeneration,
      startedMutationEpoch: requestedMutationEpoch,
      promise: load,
      controller,
    })
    return load
  },

  loadOlderHistory: async (sessionId) => {
    if (isSideChatSession(sessionId)) return
    await loadOlderHistoryPage(sessionId, get, set)
  },

  reloadHistory: async (sessionId, guard, options) => {
    const skipReload = () => {
      if (options?.requireApplied) throw new Error('History reload was not applied')
    }
    if (isSideChatSession(sessionId)) return skipReload()
    const lifecycleGeneration = currentHistoryLifecycle(sessionId)
    const sessionAtReloadStart = get().sessions[sessionId]
    const requestedMutationEpoch = sessionAtReloadStart?.historyMutationEpoch ?? 0
    const preserveLiveMessages = Boolean(options?.preserveLiveMessages)
    const requireApplied = Boolean(options?.requireApplied)
    const guarded = Boolean(guard)
    if (!requireApplied && !guarded) {
      const existingReload = historyReloadsInFlight.get(sessionId)
      if (
        existingReload &&
        existingReload.lifecycleGeneration === lifecycleGeneration &&
        existingReload.startedMutationEpoch === requestedMutationEpoch &&
        !existingReload.requireApplied &&
        !existingReload.guarded &&
        existingReload.preserveLiveMessages === preserveLiveMessages
      ) {
        return existingReload.promise
      }
      const existingLoad = historyLoadsInFlight.get(sessionId)
      if (
        existingLoad &&
        existingLoad.lifecycleGeneration === lifecycleGeneration &&
        existingLoad.startedMutationEpoch === requestedMutationEpoch
      ) {
        return existingLoad.promise
      }
    }
    if (historyPageControllers.has(sessionId)) {
      historyPageControllers.get(sessionId)?.abort()
      historyPageControllers.delete(sessionId)
      set((state) => ({ sessions: updateSessionIn(state.sessions, sessionId, () => ({ historyPageLoading: false })) }))
    }
    const reloadGeneration = (historyReloadGenerations.get(sessionId) ?? 0) + 1
    historyReloadGenerations.set(sessionId, reloadGeneration)
    historyReloadControllers.get(sessionId)?.abort()
    const controller = new AbortController()
    historyReloadControllers.set(sessionId, controller)
    let reloadPromise!: Promise<void>
    reloadPromise = (async () => {
    try {
      const pendingLoad = historyLoadsInFlight.get(sessionId)
      if (pendingLoad?.lifecycleGeneration === lifecycleGeneration) {
        await pendingLoad.promise
      }
      if (!isCurrentHistoryLifecycle(sessionId, lifecycleGeneration) || controller.signal.aborted) return skipReload()
      historyRecoveryControllers.get(sessionId)?.abort()
      historyRecoveryControllers.delete(sessionId)
      // A reload can queue behind a cold load. Capture snapshot baselines only
      // after that load settles so its REST state is not mistaken for a live
      // mutation that should override the newer reload response.
      const sessionAtFetchStart = get().sessions[sessionId]
      const taskStoreAtFetchStart = useCLITaskStore.getState()
      const requestedTokenUsage = sessionAtFetchStart?.tokenUsage
      const requestedActiveGoalRevision =
        sessionAtFetchStart?.activeGoalRevision ?? 0
      const requestedTaskStoreSessionId = taskStoreAtFetchStart.sessionId
      const requestedTasks = taskStoreAtFetchStart.tasks
      const requestedGoalEventIds = new Set(
        (sessionAtFetchStart?.messages ?? [])
          .filter((message) => message.type === 'goal_event')
          .map((message) => message.id),
      )
      const {
        uiMessages,
        page,
        historyComplete,
        activeGoal,
        restoredNotifications,
        restoredBackgroundTasks,
        lastTodos,
        hasMessagesAfterTaskCompletion,
        tokenUsage,
      } = await fetchAndMapSessionHistory(
        sessionId,
        sessionOwnedActivityToolUseIds(get().sessions[sessionId]),
        controller.signal,
      )
      // A partial reload merges existing rows. It cannot prove that a rewound
      // turn disappeared, so strict callers must keep their draft for retry.
      if (options?.requireApplied && !historyComplete) return skipReload()
      durableHistoryRows.set(sessionId, new WeakSet(uiMessages))

      if (
        !isCurrentHistoryLifecycle(sessionId, lifecycleGeneration) ||
        historyReloadGenerations.get(sessionId) !== reloadGeneration
      ) return skipReload()

      if (guard) {
        const current = get().sessions[sessionId]
        const isIdleOrDelegatedIdle = Boolean(
          current && (current.chatState === 'idle' || isDelegatedIdlePending(current)),
        )
        if (
          !current ||
          !isIdleOrDelegatedIdle ||
          (current.historyMutationEpoch ?? 0) !== requestedMutationEpoch
        ) {
          return skipReload()
        }
      }

      let historyApplied = false
      set((state) => {
        if (!isCurrentHistoryLifecycle(sessionId, lifecycleGeneration)) return state
        const session = state.sessions[sessionId]
        if (!session) return state
        if (session.elapsedTimer) clearInterval(session.elapsedTimer)
        const backgroundAgentTasks = mergeBackgroundAgentTaskRecords(
          session.backgroundAgentTasks ?? {},
          restoredBackgroundTasks,
        )
        const activeGoalChangedWhileLoading =
          (session.activeGoalRevision ?? 0) !== requestedActiveGoalRevision
        // Keep only goal events that arrived after this authoritative reload
        // started. Reusing the full live array would also retain stale partial
        // output, while dropping these rows would make the timeline disagree
        // with the guarded activeGoal state (especially after a live clear).
        const liveGoalEventsWhileLoading = session.messages.filter((message) =>
          message.type === 'goal_event' &&
          !requestedGoalEventIds.has(message.id))
        const tokenUsageChangedWhileLoading =
          session.tokenUsage !== requestedTokenUsage
        // A bounded read may omit oversized records (including tool calls).
        // It cannot authoritatively delete rows already received over the live
        // connection when a stopped turn is reconciled with its transcript.
        const reloadedMessages = !historyComplete
          ? mergeColdRestoredHistoryIntoLiveMessages(
              uiMessages,
              session.messages === sessionAtFetchStart?.messages
                ? dropDuplicateTranscriptTextMessages(
                    mergeRestoredErrorTranscriptIds(
                      mergeRestoredTranscriptMessageIds(session.messages, uiMessages),
                      uiMessages,
                    ),
                  )
                : session.messages,
            )
          : options?.preserveLiveMessages
          ? mergeNonDestructiveHistoryReload(
              uiMessages,
              session.messages,
              liveGoalEventsWhileLoading,
            )
          : liveGoalEventsWhileLoading.length > 0
          ? mergeColdRestoredHistoryIntoLiveMessages(
              uiMessages,
              liveGoalEventsWhileLoading,
            )
          : uiMessages
        const messages = mergeBackgroundTaskMessages(
          reloadedMessages,
          backgroundAgentTasks,
        )
        const agentTaskNotifications = mergeAgentTaskNotificationRecords(
          session.agentTaskNotifications,
          restoredNotifications,
          backgroundAgentTasks,
        )
        const nextTokenUsage = tokenUsageChangedWhileLoading
          ? session.tokenUsage
          : tokenUsage ?? session.tokenUsage
        rebasePreHydrationBoundaryAfterHistoryApply(
          sessionId,
          session,
          {
            messages,
            tokenUsage: nextTokenUsage,
            backgroundAgentTasks,
            agentTaskNotifications,
          },
        )
        const preserveDelegatedPermissions =
          session.restoreIdleAfterPermissions === true &&
          hasOnlyDelegatedPendingPermissions(session)
        historyApplied = true
        return {
          sessions: updateSessionIn(state.sessions, sessionId, () => ({
            historyStatus: 'ready',
            historyPage: page,
            historyWindowed: !historyComplete,
            historyRecoveryStatus: historyComplete ? 'ready' : 'loading',
            historyHydrated: true,
            confirmedEmptyHistory: messages.length === 0,
            historyError: null,
            activeGoal: activeGoalChangedWhileLoading || !historyComplete
              ? session.activeGoal ?? null
              : activeGoal,
            agentTaskNotifications,
            backgroundAgentTasks,
            tokenUsage: nextTokenUsage,
            chatState: preserveDelegatedPermissions ? 'permission_pending' : 'idle',
            activeThinkingId: null,
            activeToolUseId: null,
            activeToolName: null,
            streamingText: '',
            streamingToolInput: '',
            ...(preserveDelegatedPermissions
              ? { restoreIdleAfterPermissions: true }
              : {
                  pendingPermission: null,
                  pendingPermissions: {},
                  pendingComputerUsePermission: null,
                  pendingComputerUsePermissions: {},
                  restoreIdleAfterPermissions: false,
                }),
            elapsedTimer: null,
            statusVerb: '',
            apiRetry: null,
            streamingFallback: null,
            ...reconcilePendingBackgroundTaskStopFailures(
              session,
              backgroundAgentTasks,
              messages,
            ),
          })),
        }
      })

      if (!historyApplied) return skipReload()
      if (!historyComplete && page) void recoverSessionHistory(sessionId, page.sourceVersion)
      const terminalReconnectBoundary = terminalReconnectHistoryBoundaries.get(sessionId)
      if (
        terminalReconnectBoundary?.lifecycleGeneration === lifecycleGeneration &&
        !terminalReconnectBoundary.preHydrationGap
      ) {
        terminalReconnectHistoryBoundaries.delete(sessionId)
      }
      if (
        isCurrentHistoryLifecycle(sessionId, lifecycleGeneration) &&
        historyReloadGenerations.get(sessionId) === reloadGeneration
      ) {
        const nextReloadCompletionGeneration =
          (historyReloadCompletionGenerations.get(sessionId) ?? 0) + 1
        historyReloadCompletionGenerations.set(
          sessionId,
          nextReloadCompletionGeneration,
        )
        const preHydrationBoundary = terminalReconnectHistoryBoundaries.get(sessionId)
        if (
          preHydrationBoundary?.preHydrationGap === true &&
          preHydrationBoundary.lifecycleGeneration === lifecycleGeneration
        ) {
          // The recovered-socket load belongs after this successful reload.
          // Rebase its completion guard as well as its transcript/reference
          // baselines, otherwise it will reject itself as older than the
          // authoritative reload that completed during the socket gap.
          terminalReconnectHistoryBoundaries.set(sessionId, {
            ...preHydrationBoundary,
            requestedReloadCompletionGeneration: nextReloadCompletionGeneration,
            latestReconnectReloadCompletionGeneration: nextReloadCompletionGeneration,
          })
        }
      }
      const reloadedSession = get().sessions[sessionId]
      if (reloadedSession) {
        const isForegroundRunning = reloadedSession.chatState !== 'idle' &&
          !isDelegatedIdlePending(reloadedSession)
        if (isForegroundRunning) {
          useTabStore.getState().updateTabStatus(sessionId, 'running')
        } else {
          syncIdleTabStatus(sessionId, reloadedSession.backgroundAgentTasks)
        }
      }

      const currentTaskStore = useCLITaskStore.getState()
      const taskStoreChangedWhileReloading =
        currentTaskStore.sessionId !== requestedTaskStoreSessionId ||
        currentTaskStore.tasks !== requestedTasks
      if (historyComplete && !taskStoreChangedWhileReloading) {
        if (lastTodos && lastTodos.length > 0) {
          currentTaskStore.setTasksFromTodos(lastTodos, sessionId)
        } else {
          currentTaskStore.setTasksFromTodos([], sessionId)
        }
        if (hasMessagesAfterTaskCompletion) {
          currentTaskStore.markCompletedAndDismissed(sessionId)
        }
        rebasePreHydrationBoundaryAfterTaskHistoryApply(
          sessionId,
          requestedTaskStoreSessionId,
          requestedTasks,
        )
      }
    } catch (error) {
      // A stop failure can arrive before the task history that identifies it.
      // If that history request fails, surface the failure instead of leaving it
      // cached forever waiting for a reconciliation that may never happen.
      set((state) => {
        if (
          !isCurrentHistoryLifecycle(sessionId, lifecycleGeneration) ||
          historyReloadGenerations.get(sessionId) !== reloadGeneration
        ) return state
        const session = state.sessions[sessionId]
        if (!session || Object.keys(session.pendingBackgroundTaskStopFailures ?? {}).length === 0) {
          return state
        }
        return {
          sessions: updateSessionIn(state.sessions, sessionId, (current) =>
            reconcilePendingBackgroundTaskStopFailures(
              current,
              current.backgroundAgentTasks ?? {},
              current.messages,
            )),
        }
      })
      if (options?.requireApplied) throw error
    } finally {
      if (historyReloadControllers.get(sessionId) === controller) historyReloadControllers.delete(sessionId)
      if (historyReloadsInFlight.get(sessionId)?.promise === reloadPromise) historyReloadsInFlight.delete(sessionId)
    }
    })()
    historyReloadsInFlight.set(sessionId, {
      controller,
      lifecycleGeneration,
      startedMutationEpoch: requestedMutationEpoch,
      guarded,
      requireApplied,
      preserveLiveMessages,
      promise: reloadPromise,
    })
    return reloadPromise
  },

  queueComposerPrefill: (sessionId, prefill, options) => {
    set((state) => {
      const session = state.sessions[sessionId] ?? (
        options?.restoreMissingSession ? createDefaultSessionState() : undefined
      )
      if (!session) return state
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: {
            ...session,
            composerPrefill: {
              text: prefill.text,
              attachments: prefill.attachments,
              ...(prefill.mentions ? { mentions: prefill.mentions } : {}),
              ...(prefill.sessionReferences ? { sessionReferences: prefill.sessionReferences } : {}),
              ...(typeof prefill.agentTeamArmed === 'boolean' ? { agentTeamArmed: prefill.agentTeamArmed } : {}),
              mode: prefill.mode,
              nonce: Date.now(),
            },
          },
        },
      }
    })
  },

  discardUnconfirmedUserMessage: (sessionId, messageId) => {
    const session = get().sessions[sessionId]
    if (!session || session.chatState !== 'idle') return false
    const index = session.messages.findIndex((message) => message.id === messageId)
    const message = session.messages[index]
    if (message?.type !== 'user_text' || !message.awaitingReplay || message.transcriptMessageId) return false
    const answered = session.messages.slice(index + 1).some((later) =>
      later.type === 'user_text' ||
      later.type === 'assistant_text' ||
      later.type === 'tool_use' ||
      later.type === 'tool_result' ||
      later.type === 'error')
    if (answered) return false
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, (current) => ({
        messages: current.messages.slice(0, index),
        historyMutationEpoch: (current.historyMutationEpoch ?? 0) + 1,
      })),
    }))
    return true
  },

  clearComposerPrefill: (sessionId, nonce) => {
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, (session) => {
        if (nonce !== undefined && session.composerPrefill?.nonce !== nonce) return {}
        return { composerPrefill: null }
      }),
    }))
  },

  queueComposerInsertion: (sessionId, insertion) => {
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, () => ({
        composerInsertion: {
          ...insertion,
          nonce: Date.now(),
        },
      })),
    }))
  },

  clearComposerInsertion: (sessionId, nonce) => {
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, (session) => {
        if (nonce !== undefined && session.composerInsertion?.nonce !== nonce) return {}
        return { composerInsertion: null }
      }),
    }))
  },

  setComposerDraft: (sessionId, draft) => {
    set((state) => {
      const session = state.sessions[sessionId] ?? createDefaultSessionState()
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: {
            ...session,
            composerDraft: draft,
          },
        },
      }
    })
  },

  clearComposerDraft: (sessionId) => {
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, () => ({
        composerDraft: null,
      })),
    }))
  },

  setRepositoryLaunchDraft: (sessionId, draft) => {
    set((state) => {
      const session = state.sessions[sessionId] ?? createDefaultSessionState()
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: {
            ...session,
            repositoryLaunchDraft: draft,
          },
        },
      }
    })
  },

  clearRepositoryLaunchDraft: (sessionId) => {
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, () => ({
        repositoryLaunchDraft: null,
      })),
    }))
  },

  setPreparingTurn: (sessionId, preparing) => {
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, () => ({
        isPreparingTurn: preparing,
      })),
    }))
  },

  queueUserMessage: (sessionId, message) => {
    const id = `queued-user-${Date.now()}-${Math.random().toString(36).slice(2)}`
    set((state) => {
      const session = state.sessions[sessionId] ?? createDefaultSessionState()
      return {
        sessions: {
          ...state.sessions,
          [sessionId]: {
            ...session,
            queuedUserMessages: [
              ...(session.queuedUserMessages ?? []),
              {
                ...message,
                id,
                createdAt: Date.now(),
              },
            ],
          },
        },
      }
    })
    return id
  },

  updateQueuedUserMessage: (sessionId, messageId, content, patch) => {
    const nextDisplayContent = content.trim()
    if (
      !nextDisplayContent &&
      !patch?.modelContent?.trim() &&
      !patch?.attachments?.length &&
      !patch?.displayAttachments?.length
    ) return
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, (session) => ({
        queuedUserMessages: (session.queuedUserMessages ?? []).map((message) => {
          if (message.id !== messageId) return message
          if (!patch) {
            return {
              ...message,
              content: replaceQueuedMessageDisplayContent(message, nextDisplayContent),
              displayContent: nextDisplayContent,
            }
          }
          return {
            ...message,
            content: patch.modelContent ?? nextDisplayContent,
            displayContent: nextDisplayContent,
            attachments: patch.attachments,
            displayAttachments: patch.displayAttachments,
            sessionReferences: patch.sessionReferences,
          }
        }),
      })),
    }))
  },

  removeQueuedUserMessage: (sessionId, messageId) => {
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, (session) => ({
        queuedUserMessages: (session.queuedUserMessages ?? []).filter((message) => message.id !== messageId),
      })),
    }))
  },

  sendQueuedUserMessage: (sessionId, messageId) => {
    const session = get().sessions[sessionId]
    const queuedMessage = (session?.queuedUserMessages ?? []).find((message) => message.id === messageId)
    if (!session || !queuedMessage) return

    if (session.chatState === 'idle') {
      const sent = get().sendMessage(
        sessionId,
        queuedMessage.content,
        queuedMessage.attachments,
        {
          sessionReferences: queuedMessage.sessionReferences,
          displayContent: queuedMessage.displayContent,
          displayAttachments: queuedMessage.displayAttachments,
        },
      )
      if (sent) get().removeQueuedUserMessage(sessionId, messageId)
      return
    }

    const outgoing: ClientMessage = {
      type: 'user_message', content: queuedMessage.content, attachments: queuedMessage.attachments,
      ...(queuedMessage.sessionReferences?.length ? { sessionReferences: queuedMessage.sessionReferences } : {}),
    }
    if (rejectOversizedMessage(sessionId, outgoing)) return

    const now = Date.now()
    const optimisticMessageId = nextId()
    let appendedOptimistic = false
    set((state) => ({
      sessions: updateSessionIn(state.sessions, sessionId, (currentSession) => {
        const pendingText = `${currentSession.streamingText}${consumePendingDelta(sessionId)}`
        const baseMessages = pendingText.trim()
          ? appendAssistantTextMessage(currentSession.messages, pendingText, now)
          : currentSession.messages
        const nextMessages = appendOptimisticQueuedUserMessage(
          baseMessages,
          queuedMessage,
          now,
          optimisticMessageId,
        )
        appendedOptimistic = nextMessages.length > baseMessages.length
        return {
          messages: nextMessages,
          queuedUserMessages: (currentSession.queuedUserMessages ?? [])
            .filter((message) => message.id !== messageId),
          ...(pendingText.trim() ? { streamingText: '' } : {}),
          awaitingStopIdle: false,
          replaceHistoryOnCompletion: false,
        }
      }),
    }))
    if (appendedOptimistic) {
      const stash = pendingGuidedMessageStash.get(sessionId) ?? []
      stash.push({ messageId: optimisticMessageId, queued: queuedMessage })
      pendingGuidedMessageStash.set(sessionId, stash)
    }

    wsManager.send(sessionId, outgoing)
  },

  clearMessages: (sessionId) => {
    get().markSessionCompletionRead(sessionId)
    advanceHistoryLifecycle(sessionId)
    clearPendingTaskToolUseIds(sessionId)
    clearPendingToolParentUseIds(sessionId)
    clearPendingToolInputDelta(sessionId)
    clearPendingThinkingDelta(sessionId)
    pendingOwnedTaskEvents.delete(sessionId)
    pendingAgentRunEvents.delete(sessionId)
    activeAgentStreamIdBySession.delete(sessionId)
    retiredAgentStreamIdsBySession.delete(sessionId)
    pendingGuidedMessageStash.delete(sessionId)
    set((s) => ({ sessions: updateSessionIn(s.sessions, sessionId, (session) => ({
      messages: [],
      scheduledTaskTurn: undefined,
      activeGoal: null,
      streamingText: '',
      chatState: 'idle',
      cliRunState: undefined,
      awaitingStopIdle: false,
      restoreIdleAfterPermissions: false,
      historyStatus: 'ready',
      historyHydrated: true,
      confirmedEmptyHistory: true,
      clearGeneration: (session.clearGeneration ?? 0) + 1,
      historyError: null,
      awaitingReconnectSync: false,
      preHydrationSocketGapPending: false,
      apiRetry: null,
      streamingFallback: null,
      replaceHistoryOnCompletion: false,
      queuedUserMessages: [],
      pendingBackgroundContinue: [],
      backgroundContinueNoticeId: undefined,
      promptSuggestion: null,
    })) }))
  },

  dismissPromptSuggestion: (sessionId) => {
    if (!get().sessions[sessionId]?.promptSuggestion) return
    set((s) => ({ sessions: updateSessionIn(s.sessions, sessionId, () => ({ promptSuggestion: null })) }))
  },

  handleServerMessage: (sessionId, msg) => {
    if (msg.type === 'agent_run_event') {
      if (!dispatchAgentRunEvent(sessionId, msg)) {
        bufferAgentRunEvent(sessionId, msg)
      }
      return
    }
    const update = (updater: (session: PerSessionState) => Partial<PerSessionState>) => {
      set((s) => ({ sessions: updateSessionIn(s.sessions, sessionId, updater) }))
    }
    const ensureElapsedTimer = () => {
      const session = get().sessions[sessionId]
      if (!session || session.elapsedTimer) return
      const timer = setInterval(() => {
        set((st) => ({
          sessions: updateSessionIn(st.sessions, sessionId, (sess) => ({
            elapsedSeconds: sess.elapsedSeconds + 1,
          })),
        }))
      }, 1000)
      update(() => ({ elapsedTimer: timer }))
    }
    const clearElapsedTimer = () => {
      const session = get().sessions[sessionId]
      if (!session?.elapsedTimer) return
      clearInterval(session.elapsedTimer)
      update(() => ({ elapsedTimer: null }))
    }

    switch (msg.type) {
      case 'connected':
        void useTeamPlanStore.getState().refresh(sessionId, { force: true })
        // Team lifecycle broadcasts are transition-only. A reconnect must
        // reconcile against the durable workbench so missed update/delete or
        // same-name recreate events cannot leave a live cache authoritative.
        void useTeamStore.getState().fetchTeamForSession(sessionId, { force: true })
        break

      case 'session_state': {
        let session = get().sessions[sessionId]
        if (!session) break
        const automaticReconnectSnapshot = session.awaitingReconnectSync === true
        const recoveredPreHydrationSocketGap =
          automaticReconnectSnapshot &&
          session.preHydrationSocketGapPending === true
        if (recoveredPreHydrationSocketGap) {
          // Keep the first cold REST useful while the transport is unavailable.
          // Once sync_state arrives, move the boundary captured at gap start to
          // a fresh lifecycle. Do not rebuild it from the now-visible cache:
          // user/error rows received before sync are post-boundary live state.
          const previousLifecycleGeneration = currentHistoryLifecycle(sessionId)
          const preHydrationBoundary = terminalReconnectHistoryBoundaries.get(sessionId)
          const nextLifecycleGeneration = advanceHistoryLifecycle(sessionId)
          if (
            preHydrationBoundary?.preHydrationGap === true &&
            preHydrationBoundary.lifecycleGeneration === previousLifecycleGeneration
          ) {
            terminalReconnectHistoryBoundaries.set(sessionId, {
              ...preHydrationBoundary,
              lifecycleGeneration: nextLifecycleGeneration,
              preHydrationGap: false,
            })
          } else {
            // Defensive fallback for legacy/incomplete state. New gaps always
            // install their dormant boundary in the connection-state callback.
            ensureTerminalReconnectHistoryBoundary(sessionId, session, {
              activated: false,
            })
          }
          session = {
            ...session,
            historyStatus: 'idle',
            historyHydrated: false,
            historyError: null,
            preHydrationSocketGapPending: false,
          }
          update(() => ({
            historyStatus: 'idle',
            historyHydrated: false,
            historyError: null,
            preHydrationSocketGapPending: false,
          }))
        }
        const shouldBackfillSessionHistory = session.historyHydrated !== true
        const historyBootstrapDisabled = session.historyBootstrapDisabled === true
        if (automaticReconnectSnapshot) {
          update(() => ({
            awaitingReconnectSync: false,
            preHydrationSocketGapPending: false,
          }))
          session = {
            ...session,
            awaitingReconnectSync: false,
            preHydrationSocketGapPending: false,
          }
        }

        let reconciledBackgroundTaskSnapshot = false
        if (msg.activeBackgroundTaskIds !== undefined) {
          const reconciled = reconcileBackgroundAgentTasksWithActiveSnapshot(
            session.backgroundAgentTasks ?? {},
            msg.activeBackgroundTaskIds,
            Date.now(),
          )
          const reconciledNotifications =
            clearAgentTaskNotificationsForActiveSnapshot(
              session.agentTaskNotifications,
              msg.activeBackgroundTaskIds,
            )
          reconciledBackgroundTaskSnapshot = reconciled.changed
          recordReconnectBackgroundTaskSnapshot(
            sessionId,
            session.backgroundAgentTasks ?? {},
            reconciled.tasks,
            msg.activeBackgroundTaskIds,
          )
          if (
            reconciled.changed ||
            reconciledNotifications !== session.agentTaskNotifications
          ) {
            update(() => ({
              backgroundAgentTasks: reconciled.tasks,
              agentTaskNotifications: reconciledNotifications,
            }))
            session = {
              ...session,
              backgroundAgentTasks: reconciled.tasks,
              agentTaskNotifications: reconciledNotifications,
            }
          }
        }

        if (msg.turnState === 'running') {
          const boundary = terminalReconnectHistoryBoundaries.get(sessionId)
          if (boundary) delete boundary.pendingCompletionMessages
          // Raw deltas are not replayable across a socket gap. Discard the
          // uncommitted attempt instead of appending new deltas (or a missed
          // stream_retry attempt) to stale text/tool JSON. Persisted completed
          // messages are merged back below while the turn remains running.
          consumePendingDelta(sessionId)
          clearPendingToolInputDelta(sessionId)
          clearPendingThinkingDelta(sessionId)
          clearPendingTaskToolUseIds(sessionId)
          clearPendingToolParentUseIds(sessionId)
          update((current) => {
            const startIndex = Math.max(
              0,
              Math.min(
                current.streamAttemptStartIndex ?? current.messages.length,
                current.messages.length,
              ),
            )
            return {
              messages: [
                ...current.messages.slice(0, startIndex),
                ...current.messages.slice(startIndex).filter((message) =>
                  message.type !== 'assistant_text' &&
                  message.type !== 'thinking' &&
                  !(message.type === 'tool_use' && message.isPending)),
              ],
              chatState: 'thinking',
              awaitingStopIdle: false,
              restoreIdleAfterPermissions: false,
              streamingText: '',
              streamingToolInput: '',
              activeThinkingId: null,
              activeToolUseId: null,
              activeToolName: null,
              streamingResponseChars:
                current.streamAttemptStartResponseChars ?? current.streamingResponseChars,
              streamAttemptStartIndex: undefined,
              streamAttemptStartResponseChars: undefined,
              apiRetry: null,
              streamingFallback: null,
              statusVerb: '',
              replaceHistoryOnCompletion: true,
            }
          })
          useTabStore.getState().updateTabStatus(sessionId, 'running')
          ensureElapsedTimer()
          // A fresh running snapshot keeps the dormant reconnect boundary as
          // revision/reference guards, but does not discard its message ids.
          // An already-activated boundary (a failed terminal backfill followed
          // by a new turn) remains authoritative across this retry as well.
          if (!historyBootstrapDisabled) void get().loadHistory(sessionId)
          break
        }

        const preserveDelegatedPermissions = hasOnlyDelegatedPendingPermissions(session)

        if (session.chatState === 'idle' && !preserveDelegatedPermissions) {
          const shouldClearCliRunState = session.cliRunState === 'running'
            && !hasRunningBackgroundTasks(session.backgroundAgentTasks)
          if (session.awaitingStopIdle || session.restoreIdleAfterPermissions || shouldClearCliRunState) {
            update(() => ({
              ...(session.awaitingStopIdle ? { awaitingStopIdle: false } : {}),
              ...(session.restoreIdleAfterPermissions ? { restoreIdleAfterPermissions: false } : {}),
              ...(shouldClearCliRunState ? { cliRunState: 'idle' } : {}),
            }))
          }
          clearElapsedTimer()
          syncIdleTabStatus(sessionId, session.backgroundAgentTasks)
          useLivePreviewPipStore.getState().markSessionTurnEnded(sessionId)
          if (automaticReconnectSnapshot) {
            // An idle reconnect snapshot is authoritative for everything that
            // predates it. Preserve only rows that arrive after the REST
            // request starts, including concurrent SubAgent progress.
            ensureTerminalReconnectHistoryBoundary(sessionId, session)
            if (!historyBootstrapDisabled) {
              void get().loadHistory(sessionId, { mode: 'terminal-reconnect' })
            }
          } else if (
            !historyBootstrapDisabled &&
            (
            reconciledBackgroundTaskSnapshot ||
            hasRunningSubagentTasks(session.backgroundAgentTasks) ||
            session.stopAllSubagentsRequested
            )
          ) {
            // A terminal task event may have been persisted while this renderer
            // was offline. Reconcile it without overwriting a newly started turn.
            void get().reloadHistory(
              sessionId,
              {
                messages: session.messages,
                backgroundAgentTasks: session.backgroundAgentTasks,
              },
              { preserveLiveMessages: true },
            )
          } else if (!historyBootstrapDisabled && shouldBackfillSessionHistory) {
            // The connection-state callback advances the lifecycle on an
            // automatic reconnect. Wait for sync_state before choosing the
            // history path so running and idle snapshots cannot race two
            // separate REST requests.
            void get().loadHistory(sessionId)
          }
          break
        }

        const bufferedThinking = consumePendingThinkingDelta(sessionId)
        const text = `${session.streamingText}${consumePendingDelta(sessionId)}`
        clearPendingToolInputDelta(sessionId)
        clearPendingTaskToolUseIds(sessionId)
        clearPendingToolParentUseIds(sessionId)
        if (session.elapsedTimer) clearInterval(session.elapsedTimer)
        const messagesWithThinking = applyPendingThinkingDeltaToMessages(session.messages, bufferedThinking)
        const messagesWithText = text.trim()
          ? appendAssistantTextMessage(messagesWithThinking, text, Date.now())
          : messagesWithThinking
        update((current) => ({
          messages: markPendingToolUseMessagesStopped(messagesWithText),
          chatState: preserveDelegatedPermissions ? 'permission_pending' : 'idle',
          ...(current.cliRunState === 'running' && !hasRunningBackgroundTasks(current.backgroundAgentTasks)
            ? { cliRunState: 'idle' }
            : {}),
          awaitingStopIdle: false,
          activeThinkingId: null,
          activeToolUseId: null,
          activeToolName: null,
          ...(preserveDelegatedPermissions
            ? { restoreIdleAfterPermissions: true }
            : {
                pendingPermission: null,
                pendingComputerUsePermission: null,
                restoreIdleAfterPermissions: false,
              }),
          elapsedTimer: null,
          statusVerb: '',
          apiRetry: null,
          streamingFallback: null,
          streamingText: '',
          streamingToolInput: '',
        }))
        const reconciledSession = get().sessions[sessionId]
        syncIdleTabStatus(sessionId, reconciledSession?.backgroundAgentTasks)
        useLivePreviewPipStore.getState().markSessionTurnEnded(sessionId)
        // The terminal event may have arrived while this renderer was offline.
        // Drop the stale baseline for the completed foreground turn, then merge
        // durable history with only rows that arrive after this request starts.
        // This keeps concurrent SubAgent progress or a newly started turn.
        if (reconciledSession && automaticReconnectSnapshot) {
          ensureTerminalReconnectHistoryBoundary(sessionId, reconciledSession)
          if (!reconciledSession.historyBootstrapDisabled) {
            void get().loadHistory(sessionId, { mode: 'terminal-reconnect' })
          }
        } else if (reconciledSession && !reconciledSession.historyBootstrapDisabled) {
          void get().reloadHistory(
            sessionId,
            {
              messages: reconciledSession.messages,
              backgroundAgentTasks: reconciledSession.backgroundAgentTasks,
            },
            { preserveLiveMessages: true },
          )
        }
        break
      }

      case 'status':
        if (msg.state !== 'idle' && get().sessions[sessionId]?.awaitingStopIdle) {
          break
        }
        // A new attempt only starts once the previous one committed or was
        // retried, so its task bar change is no longer undoable.
        if (msg.attemptStart) taskBarBeforeAttemptBySession.delete(sessionId)
        update((session) => {
          const bufferedThinking = (msg.state === 'idle' || msg.state === 'compacting' || msg.flushStream === true)
            ? consumePendingThinkingDelta(sessionId)
            : ''
          const pendingText = `${session.streamingText}${consumePendingDelta(sessionId)}`
          const hasPendingStreamText =
            session.chatState === 'streaming' && pendingText.trim().length > 0
          // Background task progress can arrive while the assistant is still
          // streaming one markdown reply. Keep that turn intact so we do not
          // split formatting markers (for example backticks/strong markers)
          // across separate bubbles.
          const preserveStreamingTurn =
            hasPendingStreamText && msg.state !== 'idle' && msg.state !== 'compacting' && msg.flushStream !== true
          const shouldFlush =
            hasPendingStreamText && (msg.state === 'idle' || msg.state === 'compacting' || msg.flushStream === true)
          let nextMessages = applyPendingThinkingDeltaToMessages(session.messages, bufferedThinking)
          if (shouldFlush) {
            nextMessages = appendAssistantTextMessage(nextMessages, pendingText, Date.now())
          }
          if (msg.state === 'compacting') {
            nextMessages = upsertCompactingSummaryFromStatus(
              nextMessages,
              msg.compactProgress,
              Date.now(),
            )
          } else {
            nextMessages = dropTailCompactingCompactSummary(nextMessages)
          }
          // Results handed back mid-turn ride the next attempt of that turn.
          // An attempt that starts while idle was opened by the results alone.
          const continueTasks = msg.attemptStart ? session.pendingBackgroundContinue ?? [] : []
          const notice = continueTasks.length > 0 && session.chatState === 'idle'
            ? buildBackgroundContinueMessage(continueTasks, Date.now())
            : null
          if (notice) nextMessages = [...nextMessages, notice]
          const preserveDelegatedPermissions = msg.state === 'idle' &&
            hasOnlyDelegatedPendingPermissions(session)
          return {
            ...(continueTasks.length > 0 ? { pendingBackgroundContinue: [] } : {}),
            ...(notice ? { backgroundContinueNoticeId: notice.id } : {}),
            chatState: preserveStreamingTurn
              ? 'streaming'
              : preserveDelegatedPermissions
                ? 'permission_pending'
                : msg.state,
            restoreIdleAfterPermissions: preserveDelegatedPermissions,
            statusVerb: msg.state === 'idle'
              ? ''
              : msg.verb && msg.verb !== 'Thinking'
                ? msg.verb
                : '',
            ...(msg.state === 'idle'
              ? {
                  activeThinkingId: null,
                  awaitingStopIdle: false,
                  ...(session.awaitingStopIdle &&
                    session.cliRunState === 'running' &&
                    !preserveDelegatedPermissions &&
                    !hasRunningBackgroundTasks(session.backgroundAgentTasks)
                    ? { cliRunState: 'idle' }
                    : {}),
                }
              : msg.flushStream === true ? { activeThinkingId: null } : {}),
            ...(msg.state === 'idle' ? { apiRetry: null, streamingFallback: null } : {}),
            // Any new model activity makes the previous turn's prediction stale.
            ...(msg.state !== 'idle' && session.promptSuggestion ? { promptSuggestion: null } : {}),
            ...(msg.attemptStart ? {
              streamAttemptStartIndex: session.messages.length,
              streamAttemptStartResponseChars: session.streamingResponseChars,
            } : {}),
            ...(nextMessages !== session.messages ? { messages: nextMessages } : {}),
            ...(shouldFlush ? {
              streamingText: '',
            } : pendingText !== session.streamingText ? { streamingText: pendingText } : {}),
          }
        })
        if (msg.state !== 'idle') {
          ensureElapsedTimer()
          useTabStore.getState().updateTabStatus(sessionId, 'running')
        } else {
          clearElapsedTimer()
          syncIdleTabStatus(sessionId, get().sessions[sessionId]?.backgroundAgentTasks)
          useLivePreviewPipStore.getState().markSessionTurnEnded(sessionId)
        }
        break

      case 'runtime_config_applied': {
        const selected = useSessionRuntimeStore.getState().selections[sessionId]
        const matchesSelection = (runtime: { providerId: string | null; modelId: string; effortLevel?: string; openAIFastMode?: boolean }) =>
          Boolean(selected) && selected?.providerId === runtime.providerId &&
          selected?.modelId === runtime.modelId && selected?.effortLevel === runtime.effortLevel &&
          (selected?.openAIFastMode ?? false) === (runtime.openAIFastMode ?? false)
        const matchesCurrentSelection = matchesSelection(msg)
        const correctsCurrentSelection = msg.requestedConfig && matchesSelection(msg.requestedConfig)
        // Another client (mobile, CLI) or a server-side rollback applied this
        // runtime. Those broadcasts carry no `requestedConfig`, and when this
        // window has no choice awaiting confirmation the server is authoritative.
        // Adopt it, otherwise this window keeps showing the previous model while
        // the other client already runs on the new one.
        const adoptsRemoteSelection = !matchesCurrentSelection && !correctsCurrentSelection &&
          !msg.requestedConfig && !isRuntimeSelectionPending(selected)
        if (matchesCurrentSelection || correctsCurrentSelection || adoptsRemoteSelection) {
          if (!matchesCurrentSelection) {
            useSessionRuntimeStore.getState().setSelection(sessionId, {
              providerId: msg.providerId, modelId: msg.modelId,
              ...(msg.effortLevel && isModelReasoningEffort(msg.effortLevel) ? { effortLevel: msg.effortLevel } : {}),
              ...(msg.providerId === OPENAI_OFFICIAL_PROVIDER_ID && msg.openAIFastMode !== undefined
                ? { openAIFastMode: msg.openAIFastMode } : {}),
            })
          }
          useSessionRuntimeStore.getState().settleSelection(sessionId, { confirmed: true })
          const settled = useSessionRuntimeStore.getState().selections[sessionId]
          if (settled) {
            useSessionStore.getState().updateSessionRuntime?.(sessionId, settled)
          }
          update((session) => ({
            runtimeConfigReadyCount: (session.runtimeConfigReadyCount ?? 0) + 1,
            messages: session.messages.filter((message) => message.type !== 'error' || message.code !== 'RUNTIME_CONFIG_INVALID'),
          }))
        }
        break
      }

      case 'permission_mode_changed': {
        // CLI 是权限模式的真相来源。这里把它恢复/切换后的权威值校正到本地镜像。
        // 注意：只更新本地状态，**不要**走 setSessionPermissionMode —— 那会把
        // set_permission_mode 再回发给 CLI 形成回环。未知模式直接忽略，避免
        // 选择器拿到无法渲染的值。
        const KNOWN_MODES: PermissionMode[] = ['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions', 'dontAsk']
        if (KNOWN_MODES.includes(msg.mode)) {
          let keptApplying = false
          update((s) => {
            const keepNewerApplying =
              s.pendingPermissionMode?.status === 'applying' &&
              s.pendingPermissionMode.target !== msg.mode &&
              Date.now() - s.pendingPermissionMode.requestedAt < PENDING_PERMISSION_MODE_TIMEOUT_MS
            keptApplying = keepNewerApplying
            return {
              permissionMode: msg.mode,
              pendingPermissionMode: keepNewerApplying ? s.pendingPermissionMode : null,
            }
          })
          if (!keptApplying) {
            clearPendingPermissionModeTimer(sessionId)
          }
          useSessionStore.getState().updateSessionPermissionMode(sessionId, msg.mode)
        }
        break
      }

      case 'permission_mode_pending': {
        const KNOWN_MODES: PermissionMode[] = ['default', 'acceptEdits', 'auto', 'plan', 'bypassPermissions', 'dontAsk']
        if (KNOWN_MODES.includes(msg.mode)) {
          clearPendingPermissionModeTimer(sessionId)
          update((s) => ({
            pendingPermissionMode: {
              target: msg.mode,
              status: 'deferred',
              requestedAt: s.pendingPermissionMode?.requestedAt ?? Date.now(),
            },
          }))
        }
        break
      }

      case 'content_start': {
        const session = get().sessions[sessionId]
        if (!session || session.awaitingStopIdle) break
        // The server keeps a stopped-turn fence until it attributes a replay
        // (or a pure local command's first output) to the replacement turn.
        // Mirror that boundary instead of clearing the SubAgent stop latch on
        // the optimistic send, which may still be rejected or remain pending.
        if (session.stopAllSubagentsRequested) {
          update(() => ({ stopAllSubagentsRequested: false }))
        }
        const bufferedThinking = consumePendingThinkingDelta(sessionId)
        const pendingText = `${session.streamingText}${consumePendingDelta(sessionId)}`
        if (bufferedThinking || (msg.blockType !== 'text' && pendingText.trim())) {
          update((s) => {
            const withThinking = applyPendingThinkingDeltaToMessages(s.messages, bufferedThinking)
            const nextMessages = msg.blockType !== 'text' && pendingText.trim()
              ? appendAssistantTextMessage(withThinking, pendingText, Date.now())
              : withThinking
            return {
              messages: nextMessages,
              ...(bufferedThinking ? { streamingResponseChars: s.streamingResponseChars + bufferedThinking.length } : {}),
              ...(msg.blockType !== 'text' && pendingText.trim() ? { streamingText: '' } : {}),
            }
          })
        }
        if (msg.blockType === 'text') {
          update((s) => ({
            ...(pendingText !== s.streamingText ? { streamingText: pendingText } : {}),
            chatState: 'streaming',
            restoreIdleAfterPermissions: false,
            activeThinkingId: null,
            apiRetry: null,
            streamingFallback: null,
          }))
        } else if (msg.blockType === 'tool_use') {
          clearPendingToolInputDelta(sessionId)
          rememberPendingToolParentUseId(sessionId, msg.toolUseId, msg.parentToolUseId)
          const toolUseId = msg.toolUseId ?? null
          const toolName = msg.toolName ?? 'unknown'
          update((s) => ({
            ...(toolUseId
              ? {
                  messages: upsertToolUseMessage(s.messages, toolUseId, (existing) => ({
                    id: existing?.id ?? nextId(),
                    type: 'tool_use',
                    toolName,
                    toolUseId,
                    originalToolUseId: msg.originalToolUseId ?? existing?.originalToolUseId,
                    input: existing?.input ?? {},
                    timestamp: existing?.timestamp ?? Date.now(),
                    parentToolUseId: msg.parentToolUseId ?? existing?.parentToolUseId,
                    isPending: true,
                    partialInput: existing?.partialInput ?? '',
                  })),
                }
              : {}),
            activeToolUseId: toolUseId,
            activeToolName: toolName,
            streamingToolInput: '',
            chatState: 'tool_executing',
            restoreIdleAfterPermissions: false,
            activeThinkingId: null,
            apiRetry: null,
            streamingFallback: null,
          }))
        }
        ensureElapsedTimer()
        if (!msg.parentToolUseId) {
          useTabStore.getState().updateTabStatus(sessionId, 'running')
        }
        break
      }

      case 'api_retry': {
        if (get().sessions[sessionId]?.awaitingStopIdle) break
        const attempt = Math.max(1, Math.trunc(msg.attempt))
        const maxRetries = Math.max(attempt, Math.trunc(msg.maxRetries))
        const retryDelayMs = Math.max(0, Math.trunc(msg.retryDelayMs))
        update((session) => ({
          apiRetry: {
            attempt,
            maxRetries,
            retryDelayMs,
            errorStatus: msg.errorStatus ?? null,
            errorType: msg.errorType,
            errorMessage: msg.errorMessage,
            requestId: msg.requestId,
            receivedAt: Date.now(),
          },
          chatState: session.chatState === 'idle' ? 'thinking' : session.chatState,
          restoreIdleAfterPermissions: false,
          activeThinkingId: null,
          statusVerb: '',
        }))
        ensureElapsedTimer()
        useTabStore.getState().updateTabStatus(sessionId, 'running')
        break
      }

      case 'streaming_fallback': {
        if (get().sessions[sessionId]?.awaitingStopIdle) break
        if (msg.cause === 'stream_retry') {
          const taskBarBeforeAttempt = taskBarBeforeAttemptBySession.get(sessionId)
          consumePendingDelta(sessionId)
          clearPendingToolInputDelta(sessionId)
          clearPendingThinkingDelta(sessionId)
          clearPendingTaskToolUseIds(sessionId)
          clearPendingToolParentUseIds(sessionId)
          update((session) => {
            const startIndex = Math.max(
              0,
              Math.min(
                session.streamAttemptStartIndex ?? session.messages.length,
                session.messages.length,
              ),
            )
            const resolvedToolUseIds = new Set(session.messages.flatMap((message) => (
              message.type === 'tool_result' ? [message.toolUseId] : []
            )))
            const messages = [
              ...session.messages.slice(0, startIndex),
              ...session.messages.slice(startIndex).filter((message) =>
                message.type !== 'assistant_text' &&
                message.type !== 'thinking' &&
                !(message.type === 'tool_use' && (
                  message.isPending ||
                  // The retry re-sends the whole request, so none of the
                  // attempt's own calls ran, even one the server already
                  // completed at its block stop. Only the root request is
                  // retried here; a sub-agent's call may still be running.
                  (!message.parentToolUseId && !resolvedToolUseIds.has(message.toolUseId))
                ))),
            ]
            return {
              messages,
              streamingText: '',
              streamingToolInput: '',
              activeToolUseId: null,
              activeToolName: null,
              activeThinkingId: null,
              streamingResponseChars:
                session.streamAttemptStartResponseChars ?? session.streamingResponseChars,
              streamAttemptStartIndex: undefined,
              streamAttemptStartResponseChars: undefined,
              streamingFallback: null,
              apiRetry: null,
              chatState: 'thinking',
              restoreIdleAfterPermissions: false,
              statusVerb: '',
            }
          })
          if (taskBarBeforeAttempt) useCLITaskStore.getState().restoreTasks(taskBarBeforeAttempt)
          ensureElapsedTimer()
          useTabStore.getState().updateTabStatus(sessionId, 'running')
          break
        }

        // 进入非流式降级阶段：旧的重试横幅（针对失败的流式请求）已过时，
        // 清掉换成降级提示；后续非流式重试到来的 api_retry 会重新接管显示。
        update((session) => ({
          streamingFallback: {
            cause: msg.cause,
            receivedAt: Date.now(),
          },
          apiRetry: null,
          chatState: session.chatState === 'idle' ? 'thinking' : session.chatState,
          restoreIdleAfterPermissions: false,
          activeThinkingId: null,
          statusVerb: '',
        }))
        ensureElapsedTimer()
        useTabStore.getState().updateTabStatus(sessionId, 'running')
        break
      }

      case 'content_delta':
        if (get().sessions[sessionId]?.awaitingStopIdle) break
        let receivedLiveDelta = false
        if (msg.text !== undefined) {
          if (!get().sessions[sessionId]) break
          receivedLiveDelta = true
          appendPendingDelta(sessionId, msg.text)
          if (!flushTimerBySession.has(sessionId)) {
            const timer = setTimeout(() => {
              const text = pendingDeltaBySession.get(sessionId) ?? ''
              pendingDeltaBySession.delete(sessionId)
              flushTimerBySession.delete(sessionId)
              update((s) => ({
                streamingText: s.streamingText + text,
                streamingResponseChars: s.streamingResponseChars + text.length,
              }))
            }, 50)
            flushTimerBySession.set(sessionId, timer)
          }
        }
        if (msg.toolInput !== undefined) {
          receivedLiveDelta = true
          appendPendingToolInputDelta(sessionId, msg.toolInput)
          if (!toolInputFlushTimerBySession.has(sessionId)) {
            const timer = setTimeout(() => {
              const text = consumePendingToolInputDelta(sessionId)
              if (!text) return
              update((s) => {
                const partialInput = s.streamingToolInput + text
                const activeToolUseId = s.activeToolUseId
                return {
                  streamingToolInput: partialInput,
                  streamingResponseChars: s.streamingResponseChars + text.length,
                  ...(activeToolUseId
                    ? {
                        messages: upsertToolUseMessage(s.messages, activeToolUseId, (existing) => {
                          const toolName = existing?.toolName ?? s.activeToolName ?? 'unknown'
                          return {
                            id: existing?.id ?? nextId(),
                            type: 'tool_use',
                            toolName,
                            toolUseId: activeToolUseId,
                            originalToolUseId: existing?.originalToolUseId,
                            input: buildPartialToolInputPreview(partialInput, existing?.input),
                            timestamp: existing?.timestamp ?? Date.now(),
                            parentToolUseId: existing?.parentToolUseId ?? getPendingToolParentUseId(sessionId, activeToolUseId),
                            isPending: true,
                            partialInput,
                          }
                        }),
                      }
                    : {}),
                }
              })
            }, 50)
            toolInputFlushTimerBySession.set(sessionId, timer)
          }
        }
        if (receivedLiveDelta && get().sessions[sessionId]?.chatState !== 'idle') ensureElapsedTimer()
        break

      case 'thinking': {
        const currentSession = get().sessions[sessionId]
        if (!currentSession || currentSession.awaitingStopIdle) break
        // Coalesce rapid streaming thinking deltas on a 50ms timer (mirroring
        // `content_delta`) once the thinking block is already open. The opening
        // chunk and `complete: true` blocks still commit synchronously so the
        // live thinking indicator appears on the first token with zero latency.
        if (
          msg.complete !== true &&
          currentSession.activeThinkingId &&
          !currentSession.streamingText.trim() &&
          !(pendingDeltaBySession.get(sessionId) ?? '').trim()
        ) {
          const lastIndex = findStreamMergeTargetIndex(currentSession.messages)
          const last = lastIndex >= 0 ? currentSession.messages[lastIndex] : undefined
          if (
            last &&
            last.type === 'thinking' &&
            last.id === currentSession.activeThinkingId &&
            !currentSession.messages.some((message) => message.type === 'thinking' && message.content === msg.text)
          ) {
            appendPendingThinkingDelta(sessionId, msg.text)
            if (!thinkingFlushTimerBySession.has(sessionId)) {
              const timer = setTimeout(() => {
                const text = consumePendingThinkingDelta(sessionId)
                if (!text) return
                update((s) => {
                  const updatedMessages = applyPendingThinkingDeltaToMessages(s.messages, text)
                  if (updatedMessages === s.messages) return {}
                  return {
                    messages: updatedMessages,
                    streamingResponseChars: s.streamingResponseChars + text.length,
                  }
                })
              }, 50)
              thinkingFlushTimerBySession.set(sessionId, timer)
            }
            ensureElapsedTimer()
            break
          }
        }
        // 重放/空块都不该冒出一个新的「已思考」气泡，也不该把会话拖回 thinking 态
        // 或者启动计时器 —— 那正是"打开一个早就结束的会话，它自己开始输出"的观感。
        let skippedThinkingBlock = false
        update((s) => {
          const bufferedThinking = consumePendingThinkingDelta(sessionId)
          const pendingText = `${s.streamingText}${consumePendingDelta(sessionId)}`
          const withThinking = applyPendingThinkingDeltaToMessages(s.messages, bufferedThinking)
          const base = pendingText.trim()
            ? appendAssistantTextMessage(withThinking, pendingText, Date.now())
            : withThinking
          const lastIndex = findStreamMergeTargetIndex(base)
          const last = lastIndex >= 0 ? base[lastIndex] : undefined
          // 服务端两个 thinking 发射点都做了非空过滤，但 `&& delta.thinking` 是真值
          // 判断，纯空白仍能漏过来，落到下面就是一个点开什么都没有的空壳气泡。
          // 只挡整块空白和会新开气泡的空白；正在流式的思考里，单独的空格/换行
          // 增量是正文的一部分，丢掉它会让实时内容和 transcript 对不上（#1476）。
          if (!msg.text.trim() && (msg.complete === true || last?.type !== 'thinking')) {
            skippedThinkingBlock = true
            return {
              messages: base,
              streamingText: '',
              ...(bufferedThinking ? { streamingResponseChars: s.streamingResponseChars + bufferedThinking.length } : {}),
            }
          }
          // 真正的重放源已在服务端按 uuid 挡掉（conversationService.isReplayedSdkMessage）。
          // 这里再兜一道：thinking 没有 transcriptMessageId 之类的身份，任何漏网的
          // 重放都只能靠"整块内容与已有 thinking 逐字相同"来认。流式 delta 是碎片，
          // 不会命中；命中的必然是被整块重发的同一段思考。
          if (base.some((message) => message.type === 'thinking' && message.content === msg.text)) {
            skippedThinkingBlock = true
            return {
              messages: base,
              streamingText: '',
              ...(bufferedThinking ? { streamingResponseChars: s.streamingResponseChars + bufferedThinking.length } : {}),
            }
          }
          if (last && last.type === 'thinking') {
            const updated = [...base]
            updated[lastIndex] = {
              ...last,
              content: joinThinkingContent(last.content, msg.text, msg.complete === true),
            }
            return {
              messages: updated,
              chatState: 'thinking',
              restoreIdleAfterPermissions: false,
              activeThinkingId: last.id,
              streamingText: '',
              streamingResponseChars: s.streamingResponseChars + bufferedThinking.length + msg.text.length,
            }
          }
          const id = nextId()
          return {
            messages: [...base, { id, type: 'thinking', content: msg.text, timestamp: Date.now() }],
            chatState: 'thinking',
            restoreIdleAfterPermissions: false,
            activeThinkingId: id,
            streamingText: '',
            streamingResponseChars: s.streamingResponseChars + bufferedThinking.length + msg.text.length,
          }
        })
        if (!skippedThinkingBlock) {
          ensureElapsedTimer()
          useTabStore.getState().updateTabStatus(sessionId, 'running')
        }
        break
      }

      case 'tool_use_complete': {
        if (get().sessions[sessionId]?.awaitingStopIdle) break
        clearPendingToolInputDelta(sessionId)
        const session = get().sessions[sessionId]
        const toolName = msg.toolName || session?.activeToolName || 'unknown'
        const toolUseId = msg.toolUseId || session?.activeToolUseId || ''
        const parentToolUseId = msg.parentToolUseId ?? getPendingToolParentUseId(sessionId, toolUseId)
        rememberPendingToolParentUseId(sessionId, toolUseId, parentToolUseId)
        update((s) => {
          const bufferedThinking = consumePendingThinkingDelta(sessionId)
          // 流式路径上，工具块的 content_start 已经把待定正文冲刷成一条消息了
          // （见 case 'content_start' 里 blockType !== 'text' 的分支）。但整块兜底
          // 路径只发 tool_use_complete、不发 content_start —— 不在这里补一次冲刷，
          // 工具调用前后的两段正文就会跨消息粘成一条。
          const pendingText = `${s.streamingText}${consumePendingDelta(sessionId)}`
          const withThinking = applyPendingThinkingDeltaToMessages(s.messages, bufferedThinking)
          const base = pendingText.trim()
            ? appendAssistantTextMessage(withThinking, pendingText, Date.now())
            : withThinking
          return {
            messages: toolUseId
              ? upsertToolUseMessage(base, toolUseId, (existing) => ({
                  id: existing?.id ?? nextId(),
                  type: 'tool_use',
                  toolName,
                  toolUseId,
                  originalToolUseId: msg.originalToolUseId ?? existing?.originalToolUseId,
                  input: msg.input,
                  timestamp: existing?.timestamp ?? Date.now(),
                  parentToolUseId,
                  isPending: false,
                }))
              : [...base, {
                  id: nextId(), type: 'tool_use', toolName,
                  toolUseId,
                  originalToolUseId: msg.originalToolUseId,
                  input: msg.input, timestamp: Date.now(), parentToolUseId,
                  isPending: false,
                }],
            streamingText: '',
            activeToolUseId: null, activeToolName: null, activeThinkingId: null, streamingToolInput: '',
          }
        })
        if (!parentToolUseId && toolName === 'TodoWrite' && Array.isArray((msg.input as any)?.todos)) {
          rememberTaskBarBeforeAttempt(sessionId)
          useCLITaskStore.getState().setTasksFromTodos((msg.input as any).todos, sessionId)
        } else if (!parentToolUseId && TASK_TOOL_NAMES.has(toolName)) {
          const useId = msg.toolUseId || session?.activeToolUseId
          if (useId) addPendingTaskToolUseId(sessionId, useId)
        }
        break
      }

      case 'tool_result': {
        if (get().sessions[sessionId]?.awaitingStopIdle) break
        const scheduledResult = parseScheduledTaskResult(findToolUseMessage(get().sessions[sessionId]?.messages ?? [], msg.toolUseId)?.toolName ?? '', msg.content, msg.isError)
        if (scheduledResult?.kind === 'scheduled_task') {
          useTaskStore.getState().applyToolResult(scheduledResult)
          void useTaskStore.getState().fetchTasks()
        }
        const now = Date.now()
        const pendingParentToolUseId = consumePendingToolParentUseId(sessionId, msg.toolUseId)
        const parentToolUseId = msg.parentToolUseId ?? pendingParentToolUseId
        const toolDurationMs =
          typeof msg.durationMs === 'number' && Number.isFinite(msg.durationMs) && msg.durationMs >= 0
            ? msg.durationMs
            : undefined
        update((s) => {
          let messages: UIMessage[] = [...s.messages, {
            id: nextId(), type: 'tool_result', toolUseId: msg.toolUseId,
            originalToolUseId: msg.originalToolUseId,
            content: msg.content, isError: msg.isError, timestamp: now, parentToolUseId,
            ...(toolDurationMs !== undefined ? { durationMs: toolDurationMs } : {}),
          }]
          let backgroundAgentTasks = s.backgroundAgentTasks ?? {}
          const stoppedTask = msg.isError
            ? null
            : getStoppedBackgroundTaskFromToolResult(s.messages, msg.toolUseId, msg.content)
          if (stoppedTask) {
            backgroundAgentTasks = upsertBackgroundAgentTask(backgroundAgentTasks, stoppedTask, now)
            const task = backgroundAgentTasks[stoppedTask.taskId]
            if (task) {
              messages = upsertBackgroundTaskMessage(messages, task, now)
            }
          }
          return {
            messages,
            ...(stoppedTask
              ? {
                  backgroundAgentTasks,
                }
              : {}),
            chatState: parentToolUseId
              ? s.chatState
              : hasPendingPermissionRequests(s)
                ? 'permission_pending'
                : 'thinking',
            activeThinkingId: parentToolUseId ? s.activeThinkingId : null,
          }
        })
        if (!parentToolUseId && get().sessions[sessionId]?.chatState === 'thinking') {
          ensureElapsedTimer()
          useTabStore.getState().updateTabStatus(sessionId, 'running')
        }
        if (consumePendingTaskToolUseId(sessionId, msg.toolUseId)) {
          useCLITaskStore.getState().refreshTasks(sessionId)
        }
        set((state) => {
          const nextDrafts = clearAskUserQuestionDraftsForToolUseIds(
            state.askUserQuestionDrafts,
            [msg.toolUseId, ...(msg.originalToolUseId ? [msg.originalToolUseId] : [])],
          )
          return nextDrafts ? { askUserQuestionDrafts: nextDrafts } : {}
        })
        break
      }

      case 'permission_request':
        if (get().sessions[sessionId]?.awaitingStopIdle) break
        if (get().sessions[sessionId]?.respondedPermissionRequestIds?.[msg.requestId]) break
        notifyDesktop({
          dedupeKey: `permission:${msg.requestId}`,
          cooldownScope: 'permission-prompt',
          requestAttention: true,
          title: 'cc-haha 需要你的确认',
          body: msg.displayName && msg.toolName
            ? `${msg.displayName} 请求使用 ${msg.toolName}，正在等待允许。`
            : msg.toolName
            ? `${msg.toolName} 请求执行，正在等待允许。`
            : '有一个工具请求正在等待允许。',
          target: { type: 'session', sessionId },
        })
        update((s) => {
          const pendingPermission: PendingPermission = {
            requestId: msg.requestId,
            toolName: msg.toolName,
            toolUseId: msg.toolUseId,
            input: msg.input,
            description: msg.description,
            ...(msg.displayName ? { displayName: msg.displayName } : {}),
            ...(msg.antigravityToolName ? { antigravityToolName: msg.antigravityToolName } : {}),
            ...(msg.subagentName ? { subagentName: msg.subagentName } : {}),
            ...(msg.supportsAllowAlways !== undefined ? { supportsAllowAlways: msg.supportsAllowAlways } : {}),
            ...(msg.allowAlwaysLabel ? { allowAlwaysLabel: msg.allowAlwaysLabel } : {}),
          }
          const pendingPermissions = {
            ...getPendingPermissionRecord(s),
            [msg.requestId]: pendingPermission,
          }
          const hasPermissionMessage = s.messages.some((message) =>
            message.type === 'permission_request' && message.requestId === msg.requestId)
          const isAskUserQuestion = msg.toolName === 'AskUserQuestion'
          const allDelegated = hasOnlyDelegatedPendingPermissions({
            pendingPermission,
            pendingPermissions,
            pendingComputerUsePermission: s.pendingComputerUsePermission,
            pendingComputerUsePermissions: s.pendingComputerUsePermissions,
          })
          const restoreIdleAfterPermissions = allDelegated && (
            s.chatState === 'idle' ||
            (s.chatState === 'permission_pending' && s.restoreIdleAfterPermissions === true)
          )

          return {
            pendingPermission,
            pendingPermissions,
            chatState: 'permission_pending',
            restoreIdleAfterPermissions,
            activeThinkingId: null,
            apiRetry: null,
            streamingFallback: null,
            messages:
              isAskUserQuestion && msg.toolUseId
                ? upsertToolUseMessage(s.messages, msg.toolUseId, (existing) => ({
                    id: existing?.id ?? nextId(),
                    type: 'tool_use',
                    toolName: msg.toolName,
                    toolUseId: msg.toolUseId!,
                    originalToolUseId: existing?.originalToolUseId,
                    input: msg.input,
                    timestamp: existing?.timestamp ?? Date.now(),
                    parentToolUseId: existing?.parentToolUseId,
                    isPending: false,
                    partialInput: undefined,
                  }))
                : isAskUserQuestion || hasPermissionMessage
                  ? s.messages
                : [...s.messages, {
                    id: nextId(),
                    type: 'permission_request',
                    requestId: msg.requestId,
                    toolName: msg.toolName,
                    toolUseId: msg.toolUseId,
                    input: msg.input,
                    description: msg.description,
                    ...(msg.displayName ? { displayName: msg.displayName } : {}),
                    ...(msg.antigravityToolName ? { antigravityToolName: msg.antigravityToolName } : {}),
                    ...(msg.subagentName ? { subagentName: msg.subagentName } : {}),
                    ...(msg.supportsAllowAlways !== undefined ? { supportsAllowAlways: msg.supportsAllowAlways } : {}),
                    ...(msg.allowAlwaysLabel ? { allowAlwaysLabel: msg.allowAlwaysLabel } : {}),
                    timestamp: Date.now(),
                  }],
          }
        })
        if (msg.toolName === 'AskUserQuestion' && msg.toolUseId) {
          const toolUseId = msg.toolUseId
          set((state) => {
            const nextDrafts = clearAskUserQuestionDraftSubmissionFlags(state.askUserQuestionDrafts, toolUseId)
            return nextDrafts ? { askUserQuestionDrafts: nextDrafts } : {}
          })
        }
        break

      case 'computer_use_permission_request':
        if (get().sessions[sessionId]?.awaitingStopIdle) break
        notifyDesktop({
          dedupeKey: `computer-use-permission:${msg.requestId}`,
          cooldownScope: 'permission-prompt',
          requestAttention: true,
          title: 'cc-haha 需要你的确认',
          body: msg.request.reason || '操作电脑正在等待允许。',
          target: { type: 'session', sessionId },
        })
        update((session) => {
          const pendingComputerUsePermission = {
            requestId: msg.requestId,
            request: msg.request,
          }
          const pendingComputerUsePermissions = {
            ...getPendingComputerUsePermissionRecord(session),
            [msg.requestId]: pendingComputerUsePermission,
          }
          return {
            pendingComputerUsePermission: getCurrentComputerUsePermission(
              pendingComputerUsePermissions,
              session.pendingComputerUsePermission,
            ),
            pendingComputerUsePermissions,
            chatState: 'permission_pending',
            restoreIdleAfterPermissions: false,
            activeThinkingId: null,
            apiRetry: null,
            streamingFallback: null,
          }
        })
        break

      case 'permission_resolved': {
        pendingAttachmentPermissionStash.delete(`${sessionId}:${msg.requestId}`)
        let shouldSyncIdleTabStatus = false
        update((session) => {
          if (msg.permissionType === 'computer_use') {
            const pendingComputerUsePermissions = getPendingComputerUsePermissionRecord(session)
            if (!pendingComputerUsePermissions[msg.requestId]) return {}
            delete pendingComputerUsePermissions[msg.requestId]
            const remainingPermissions = Object.values(pendingComputerUsePermissions)
            const hasRemainingPermissions = Object.keys(getPendingPermissionRecord(session)).length > 0 ||
              remainingPermissions.length > 0
            if (!hasRemainingPermissions && session.restoreIdleAfterPermissions) {
              shouldSyncIdleTabStatus = true
            }

            return {
              pendingComputerUsePermissions,
              pendingComputerUsePermission: getCurrentComputerUsePermission(
                pendingComputerUsePermissions,
                session.pendingComputerUsePermission,
              ),
              chatState: getChatStateAfterPermissionResolution(
                session,
                hasRemainingPermissions,
                msg.allowed,
              ),
              ...(!hasRemainingPermissions ? { restoreIdleAfterPermissions: false } : {}),
            }
          }

          const pendingPermissions = getPendingPermissionRecord(session)
          if (!pendingPermissions[msg.requestId]) return {}
          delete pendingPermissions[msg.requestId]
          const remainingPermissions = Object.values(pendingPermissions)
          const hasRemainingPermissions = remainingPermissions.length > 0 ||
            Object.keys(getPendingComputerUsePermissionRecord(session)).length > 0
          if (!hasRemainingPermissions && session.restoreIdleAfterPermissions) {
            shouldSyncIdleTabStatus = true
          }
          return {
            pendingPermissions,
            pendingPermission: remainingPermissions[remainingPermissions.length - 1] ?? null,
            chatState: getChatStateAfterPermissionResolution(
              session,
              hasRemainingPermissions,
              msg.allowed,
            ),
            ...(!hasRemainingPermissions ? { restoreIdleAfterPermissions: false } : {}),
          }
        })
        if (shouldSyncIdleTabStatus) {
          clearElapsedTimer()
          const currentSession = get().sessions[sessionId]
          syncIdleTabStatus(sessionId, currentSession?.backgroundAgentTasks)
          useLivePreviewPipStore.getState().markSessionTurnEnded(sessionId)
        }
        break
      }

      case 'permission_requests_snapshot': {
        let shouldSyncIdleTabStatus = false
        let shouldSyncRunningTabStatus = false
        update((session) => {
          if (session.awaitingStopIdle) {
            if (!msg.turnActive) {
              shouldSyncIdleTabStatus = true
            }
            return {
              connectionSnapshotReady: true,
              pendingPermissions: {},
              pendingPermission: null,
              pendingComputerUsePermissions: {},
              pendingComputerUsePermission: null,
              chatState: 'idle',
              ...(session.cliRunState === 'running' && !msg.turnActive && !hasRunningBackgroundTasks(session.backgroundAgentTasks)
                ? { cliRunState: 'idle' }
                : {}),
              restoreIdleAfterPermissions: false,
              ...(!msg.turnActive ? { awaitingStopIdle: false } : {}),
            }
          }
          const toolRequestIds = new Set(msg.toolRequestIds)
          const pendingPermissions = Object.fromEntries(
            Object.entries(getPendingPermissionRecord(session))
              .filter(([requestId]) => toolRequestIds.has(requestId)),
          )
          const computerUseRequestIds = new Set(msg.computerUseRequestIds)
          const pendingComputerUsePermissions = Object.fromEntries(
            Object.entries(getPendingComputerUsePermissionRecord(session))
              .filter(([requestId]) => computerUseRequestIds.has(requestId)),
          )
          const remainingPermissions = Object.values(pendingPermissions)
          const remainingComputerUsePermissions = Object.values(pendingComputerUsePermissions)
          const hasRemainingPermissions = remainingPermissions.length > 0 ||
            remainingComputerUsePermissions.length > 0
          const allRemainingAreDelegated = remainingPermissions.length > 0 &&
            remainingComputerUsePermissions.length === 0 &&
            remainingPermissions.every(isDelegatedPermissionRequest)
          if ((!hasRemainingPermissions && !msg.turnActive) || (allRemainingAreDelegated && !msg.turnActive)) {
            shouldSyncIdleTabStatus = true
          } else if (!hasRemainingPermissions && msg.turnActive) {
            shouldSyncRunningTabStatus = true
          }

          return {
            connectionSnapshotReady: true,
            pendingPermissions,
            pendingPermission: remainingPermissions[remainingPermissions.length - 1] ?? null,
            pendingComputerUsePermissions,
            pendingComputerUsePermission: getCurrentComputerUsePermission(
              pendingComputerUsePermissions,
              session.pendingComputerUsePermission,
            ),
            chatState: hasRemainingPermissions
              ? 'permission_pending'
              : !msg.turnActive
                ? 'idle'
                : session.chatState === 'idle' || session.chatState === 'permission_pending'
                  ? 'thinking'
                  : session.chatState,
            ...(session.cliRunState === 'running' && !msg.turnActive && !hasRunningBackgroundTasks(session.backgroundAgentTasks)
              ? { cliRunState: 'idle' }
              : {}),
            restoreIdleAfterPermissions: hasRemainingPermissions
              ? (msg.turnActive ? false : Boolean(session.restoreIdleAfterPermissions || allRemainingAreDelegated))
              : false,
          }
        })
        if (shouldSyncRunningTabStatus) {
          ensureElapsedTimer()
          useTabStore.getState().updateTabStatus(sessionId, 'running')
        } else if (shouldSyncIdleTabStatus) {
          clearElapsedTimer()
          const currentSession = get().sessions[sessionId]
          syncIdleTabStatus(sessionId, currentSession?.backgroundAgentTasks)
          useLivePreviewPipStore.getState().markSessionTurnEnded(sessionId)
        }
        break
      }

      case 'message_complete': {
        const session = get().sessions[sessionId]
        if (!session) break
        if (consumeAllPendingTaskToolUseIds(sessionId)) {
          const cliTaskStore = useCLITaskStore.getState()
          if (cliTaskStore.sessionId === sessionId) {
            void cliTaskStore.refreshTasks(sessionId)
          }
        }
        const completedAt = Date.now()
        const wasAgentRunning = session.chatState !== 'idle'
        const wasScheduledTaskTurn = validScheduledTaskTrigger(msg.scheduledTask) || isScheduledTaskTurn(session)
        const bufferedThinking = consumePendingThinkingDelta(sessionId)
        const text = `${session.streamingText}${consumePendingDelta(sessionId)}`
        let completionMessages = applyPendingThinkingDeltaToMessages(session.messages, bufferedThinking)
        if (text.trim()) {
          completionMessages = appendAssistantTextMessage(completionMessages, text, completedAt)
          update(() => ({
            messages: completionMessages,
            streamingText: '',
          }))
        } else if (completionMessages !== session.messages || text !== session.streamingText) {
          update(() => ({
            ...(completionMessages !== session.messages ? { messages: completionMessages } : {}),
            streamingText: text,
          }))
        }
        const appendedCompletionMessage = completionMessages !== session.messages
        const finalMessages = markPendingToolUseMessagesStopped(completionMessages)
        const completedReply = wasAgentRunning && appendedCompletionMessage && !wasScheduledTaskTurn
          ? completionMessages[findStreamMergeTargetIndex(completionMessages)]
          : undefined
        const marker = completedReply?.type === 'assistant_text' ? createUnreadCompletion(completionMessages, completedReply) : undefined
        const boundary = terminalReconnectHistoryBoundaries.get(sessionId)
        if (marker && boundary) delete boundary.pendingCompletionMessages
        const notification = marker
          ? buildAgentCompletionNotification(sessionId, finalMessages, text)
          : null
        if (session.elapsedTimer) clearInterval(session.elapsedTimer)
        pendingGuidedMessageStash.delete(sessionId)
        set(state => ({
          unreadCompletions: marker ? new Map(state.unreadCompletions).set(sessionId, marker) : state.unreadCompletions,
          sessions: updateSessionIn(state.sessions, sessionId, current => ({
            messages: finalMessages,
            scheduledTaskTurn: false,
            tokenUsage: msg.usage,
            chatState: 'idle',
            ...(current.awaitingStopIdle &&
              current.cliRunState === 'running' &&
              !hasRunningBackgroundTasks(current.backgroundAgentTasks)
              ? { cliRunState: 'idle' }
              : {}),
            awaitingStopIdle: false,
            activeThinkingId: null,
            pendingPermission: null,
            pendingPermissions: {},
            pendingComputerUsePermission: null,
            pendingComputerUsePermissions: {},
            restoreIdleAfterPermissions: false,
            elapsedTimer: null,
            apiRetry: null,
            streamingFallback: null,
            replaceHistoryOnCompletion: false,
            backgroundContinueNoticeId: undefined,
            historyMutationEpoch: (current.historyMutationEpoch ?? 0) + 1,
          })),
        }))
        syncIdleTabStatus(sessionId, session.backgroundAgentTasks)
        useLivePreviewPipStore.getState().markSessionTurnEnded(sessionId)
        if (notification) {
          void notifyDesktop({
            dedupeKey: notification.dedupeKey,
            cooldownScope: 'agent-completion',
            title: notification.title,
            body: notification.body,
            target: { type: 'session', sessionId },
          })
        }
        if (wasAgentRunning && !wasScheduledTaskTurn && !session.awaitingStopIdle && !isDelegatedIdlePending(session)) {
          const completionOutput = findTurnCompletionOutputMessage(finalMessages)
          const soundDedupeKey = notification?.dedupeKey ??
            (completionOutput ? `agent-completion:${sessionId}:${completionOutput.id}` : null)
          if (soundDedupeKey) {
            void playCompletionSound({ dedupeKey: soundDedupeKey })
          }
        }
        reconcileCompletedTranscriptHistory(
          get,
          sessionId,
          session.replaceHistoryOnCompletion === true,
        )
        for (const queuedMessage of get().sessions[sessionId]?.queuedUserMessages ?? []) {
          get().sendQueuedUserMessage(sessionId, queuedMessage.id)
        }
        break
      }

      case 'user_message_replay': {
        useSessionStore.getState().clearLocallyCreatedEmptySession?.(sessionId)
        update((session) => {
          const bufferedThinking = consumePendingThinkingDelta(sessionId)
          const pendingText = `${session.streamingText}${consumePendingDelta(sessionId)}`
          // Another client's prompt reaches this one only as the CLI's attempt
          // and then this replay, so a notice shown for that attempt was wrong.
          const withThinking = applyPendingThinkingDeltaToMessages(session.messages, bufferedThinking)
          const withoutNotice = session.backgroundContinueNoticeId
            ? withThinking.filter((message) => message.id !== session.backgroundContinueNoticeId)
            : withThinking
          const baseMessages = pendingText.trim()
            ? appendAssistantTextMessage(withoutNotice, pendingText, Date.now())
            : withoutNotice
          const nextMessages = appendReplayedUserMessage(baseMessages, msg.content, Date.now(), msg.sessionReferences, msg.collaboration, msg.scheduledTask)
          const stash = pendingGuidedMessageStash.get(sessionId)
          if (stash?.length) {
            const stillOptimisticIds = new Set(
              nextMessages
                .filter((message) => message.type === 'user_text' && message.optimisticQueued)
                .map((message) => message.id),
            )
            const remaining = stash.filter((entry) => stillOptimisticIds.has(entry.messageId))
            if (remaining.length > 0) pendingGuidedMessageStash.set(sessionId, remaining)
            else pendingGuidedMessageStash.delete(sessionId)
          }
          return {
            pendingBackgroundContinue: [],
            backgroundContinueNoticeId: undefined,
            messages: nextMessages,
            confirmedEmptyHistory: false,
            // A consumed human guide belongs to the existing scheduled turn;
            // only a new ordinary turn restores ordinary reply notifications.
            scheduledTaskTurn: validScheduledTaskTrigger(msg.scheduledTask) ||
              (session.scheduledTaskTurn === true && session.chatState !== 'idle'),
            ...(pendingText.trim() ? { streamingText: '' } : {}),
            activeThinkingId: null,
            replaceHistoryOnCompletion: false,
            stopAllSubagentsRequested: false,
            awaitingStopIdle: false,
            historyMutationEpoch: (session.historyMutationEpoch ?? 0) + 1,
            // Another client (phone, IM, a second window) started a turn: only
            // its own socket gets the thinking status, so drop the stale
            // prediction here rather than at the first streamed event.
            promptSuggestion: null,
          }
        })
        break
      }

      case 'error': {
        const session = get().sessions[sessionId]
        if (session && (msg.permissionRequestId || msg.code === 'RUNTIME_CONFIG_INVALID' || msg.code === 'SIDE_CHAT_RUNTIME_RESTART_UNAVAILABLE')) {
          const pendingPermissions = getPendingPermissionRecord(session)
          // Older servers did not correlate runtime rejections with the plan
          // review. A review awaiting a model change can still retry them.
          const request = msg.permissionRequestId
            ? pendingPermissions[msg.permissionRequestId]
            : Object.values(pendingPermissions).find((pending) => pending.planRuntimeSubmission)
          if (request?.planRuntimeSubmission) {
            const runtime = useSessionRuntimeStore.getState()
            const { previousSelection, stagedSelection } = request.planRuntimeSubmission
            if (runtime.selections[sessionId] === stagedSelection) {
              if (previousSelection) {
                runtime.setSelection(sessionId, previousSelection)
                runtime.settleSelection(sessionId)
              } else {
                runtime.clearSelection(sessionId)
              }
            }
            const rejected = { ...request, planRuntimeSubmission: undefined, planRuntimeError: msg.message }
            update((current) => ({
              pendingPermissions: { ...getPendingPermissionRecord(current), [request.requestId]: rejected },
              pendingPermission: current.pendingPermission?.requestId === request.requestId ? rejected : current.pendingPermission,
              chatState: 'permission_pending',
            }))
            break
          }
          if (msg.code === 'ATTACHMENT_PROCESSING_FAILED' && msg.permissionRequestId) {
            const stashKey = `${sessionId}:${msg.permissionRequestId}`
            const stashedEntry = pendingAttachmentPermissionStash.get(stashKey)
            pendingAttachmentPermissionStash.delete(stashKey)
            if (stashedEntry) {
              const { permission: stashed, restoreIdleAfterPermissions: stashedRestoreIdle } = stashedEntry
              update((current) => {
                const pendingPermissions = { ...getPendingPermissionRecord(current), [stashed.requestId]: stashed }
                const allDelegated = hasOnlyDelegatedPendingPermissions({
                  pendingPermission: stashed,
                  pendingPermissions,
                  pendingComputerUsePermission: current.pendingComputerUsePermission,
                  pendingComputerUsePermissions: current.pendingComputerUsePermissions,
                })
                const restoreIdleAfterPermissions = allDelegated && (
                  current.chatState === 'idle' ||
                  (current.chatState === 'permission_pending' && (
                    current.restoreIdleAfterPermissions === true || stashedRestoreIdle
                  ))
                )
                return {
                  pendingPermissions,
                  pendingPermission: stashed,
                  respondedPermissionRequestIds: deleteRespondedPermissionRequestId(
                    current.respondedPermissionRequestIds,
                    stashed.requestId,
                  ),
                  chatState: 'permission_pending',
                  restoreIdleAfterPermissions,
                }
              })
              if (stashed.toolUseId) {
                const toolUseId = stashed.toolUseId
                set((state) => {
                  const nextDrafts = clearAskUserQuestionDraftSubmissionFlags(state.askUserQuestionDrafts, toolUseId)
                  return nextDrafts ? { askUserQuestionDrafts: nextDrafts } : {}
                })
              }
            }
            useUIStore?.getState().addToast({ type: 'error', message: msg.message })
            break
          }
          if (msg.permissionRequestId) {
            const rejectedRequestId = msg.permissionRequestId
            update((current) => ({
              respondedPermissionRequestIds: deleteRespondedPermissionRequestId(
                current.respondedPermissionRequestIds,
                rejectedRequestId,
              ),
            }))
            break
          }
        }
        if (msg.code === 'RUNTIME_CONFIG_INVALID' || msg.code === 'CLI_RESTART_FAILED') {
          // Let a fresh server snapshot reconcile a rejected optimistic choice.
          useSessionRuntimeStore.getState().settleSelection(sessionId)
        }
        const errorMessage: Extract<UIMessage, { type: 'error' }> = {
          id: nextId(),
          type: 'error',
          message: msg.message,
          code: msg.code,
          ...(msg.transcriptMessageId ? { transcriptMessageId: msg.transcriptMessageId } : {}),
          ...(msg.businessErrorCode ? { businessErrorCode: msg.businessErrorCode } : {}),
          timestamp: Date.now(),
        }
        if (msg.code === 'RUNTIME_CONFIG_INVALID') {
          // Validation rejects the selection before changing the runtime. It
          // neither ends the active turn nor invalidates an in-flight history load.
          update((s) => ({ messages: [...s.messages, errorMessage] }))
          break
        }
        const isPermissionModeRejection =
          msg.scope === 'permission_mode' ||
          msg.code === 'PERMISSION_MODE_CHANGE_FAILED' ||
          msg.code === 'PERMISSION_MODE_INVALID' ||
          msg.code === 'LEAN_CAPABILITY_UNAVAILABLE'
        const guidedStash = pendingGuidedMessageStash.get(sessionId)
        const isNonFatalMidTurnGuideRejection =
          (msg.code === 'ANTIGRAVITY_TURN_BUSY' && session && session.chatState !== 'idle') ||
          (msg.code === 'ANTIGRAVITY_UNSUPPORTED' && Boolean(guidedStash?.length) && session && session.chatState !== 'idle')
        if (isPermissionModeRejection) {
          // A rejected permission-mode switch rolls back the selector cleanly
          // without ending an active turn or discarding streaming output.
          clearPendingPermissionModeTimer(sessionId)
          update((s) => ({
            pendingPermissionMode: null,
            messages: [...s.messages, errorMessage],
          }))
          useUIStore?.getState().addToast({ type: 'error', message: msg.message })
          break
        }
        if (isNonFatalMidTurnGuideRejection) {
          const rejectedGuide = guidedStash?.shift()
          if (guidedStash && guidedStash.length === 0) {
            pendingGuidedMessageStash.delete(sessionId)
          }
          if (rejectedGuide) {
            update((s) => {
              const filteredMessages = s.messages.filter((message) => message.id !== rejectedGuide.messageId)
              const existingQueue = s.queuedUserMessages ?? []
              const shouldRequeue =
                msg.code === 'ANTIGRAVITY_TURN_BUSY' &&
                !existingQueue.some((entry) => entry.id === rejectedGuide.queued.id)
              return {
                messages: filteredMessages,
                ...(shouldRequeue ? { queuedUserMessages: [rejectedGuide.queued, ...existingQueue] } : {}),
              }
            })
            useUIStore?.getState().addToast({ type: 'error', message: msg.message })
          } else {
            update((s) => ({ messages: [...s.messages, errorMessage] }))
          }
          break
        }
        const hadPendingPermissionMode = Boolean(session?.pendingPermissionMode)
        clearPendingPermissionModeTimer(sessionId)
        update((s) => {
          const bufferedThinking = consumePendingThinkingDelta(sessionId)
          const pendingText = `${s.streamingText}${consumePendingDelta(sessionId)}`
          let newMessages = applyPendingThinkingDeltaToMessages(s.messages, bufferedThinking)
          if (pendingText.trim()) {
            newMessages = appendAssistantTextMessage(newMessages, pendingText, Date.now())
          }
          newMessages = dropTailCompactingCompactSummary(newMessages)
          newMessages = [...newMessages, errorMessage]
          return {
            messages: newMessages,
            chatState: 'idle',
            awaitingStopIdle: false,
            activeThinkingId: null,
            streamingText: '',
            statusVerb: '',
            pendingPermission: null,
            pendingPermissions: {},
            pendingComputerUsePermission: null,
            pendingComputerUsePermissions: {},
            pendingPermissionMode: null,
            restoreIdleAfterPermissions: false,
            apiRetry: null,
            streamingFallback: null,
            historyMutationEpoch: (s.historyMutationEpoch ?? 0) + 1,
          }
        })
        if (hadPendingPermissionMode) {
          useUIStore?.getState().addToast({ type: 'error', message: msg.message })
        }
        useTabStore.getState().updateTabStatus(sessionId, 'error')
        useLivePreviewPipStore.getState().markSessionTurnEnded(sessionId)
        {
          const session = get().sessions[sessionId]
          if (session?.elapsedTimer) {
            clearInterval(session.elapsedTimer)
            update(() => ({ elapsedTimer: null }))
          }
        }
        break
      }

      case 'background_task_stop_failed':
        update((session) => {
          const stoppingBackgroundTaskIds = { ...session.stoppingBackgroundTaskIds }
          delete stoppingBackgroundTaskIds[msg.taskId]
          const task = session.backgroundAgentTasks?.[msg.taskId]
          if (!task && session.historyStatus === 'loading') {
            return {
              stoppingBackgroundTaskIds,
              pendingBackgroundTaskStopFailures: {
                ...session.pendingBackgroundTaskStopFailures,
                [msg.taskId]: msg.message,
              },
            }
          }
          const taskAlreadyFinished = task !== undefined && task.status !== 'running'
          return {
            stoppingBackgroundTaskIds,
            ...(taskAlreadyFinished ? {} : {
              messages: [
                ...session.messages,
                {
                  id: nextId(),
                  type: 'error',
                  message: msg.message,
                  code: 'STOP_BACKGROUND_TASK_FAILED',
                  timestamp: Date.now(),
                },
              ],
              historyMutationEpoch: (session.historyMutationEpoch ?? 0) + 1,
            }),
          }
        })
        break

      case 'team_plan_updated':
        if (msg.sessionId === sessionId) void useTeamPlanStore.getState().refresh(sessionId, { force: true })
        break

      case 'team_created':
        useTeamStore.getState().handleTeamCreated(
          msg.teamName,
          msg.leadSessionId ?? sessionId,
          teamLifecycleIdentity(msg.incarnationId, msg.createdAt),
        )
        break
      case 'team_update':
        useTeamStore.getState().handleTeamUpdate(
          msg.teamName,
          msg.members,
          teamLifecycleIdentity(msg.incarnationId, msg.createdAt),
        )
        break
      case 'team_workbench_updated':
        useTeamStore.getState().handleTeamWorkbenchUpdated(
          msg.teamName,
          teamLifecycleIdentity(msg.incarnationId, msg.createdAt),
        )
        break
      case 'team_deleted': {
        const leadSessionId = msg.leadSessionId ?? sessionId
        useTeamStore.getState().handleTeamDeleted(
          msg.teamName,
          leadSessionId,
          teamLifecycleIdentity(msg.incarnationId, msg.createdAt),
        )
        // Team directory deletion removes `plan.json` without emitting
        // `team_plan_updated`; force-reconcile so any pre-delete in-flight
        // refresh is superseded and the deleted plan drops.
        void useTeamPlanStore.getState().refresh(leadSessionId, { force: true })
        break
      }
      case 'task_update':
        break
      case 'prompt_suggestion': {
        const session = get().sessions[sessionId]
        // A late prediction for a turn the user already moved past is stale.
        if (!session || session.chatState !== 'idle' || session.queuedUserMessages?.length) break
        if (session.promptSuggestion === msg.suggestion) break
        update(() => ({ promptSuggestion: msg.suggestion }))
        break
      }
      case 'browser_use_activity':
        useBrowserUseStore.getState().applyActivityEvent(sessionId, msg.activity)
        if (canUseLivePreviewPip()) {
          const currentSession = get().sessions[sessionId]
          const turnActive = Boolean(
            currentSession && (
              currentSession.chatState !== 'idle'
              || Object.values(currentSession.backgroundAgentTasks ?? {}).some((t) => t.status === 'running')
            ),
          )
          useLivePreviewPipStore.getState().ingestBrowserActivity(sessionId, msg.activity, { turnActive })
        }
        break
      case 'browser_use_takeover':
        useBrowserUseStore.getState().applyTakeoverEvent(sessionId, msg.takeover)
        if (canUseLivePreviewPip()) {
          useLivePreviewPipStore.getState().ingestBrowserTakeover(sessionId, msg.takeover)
        }
        break
      case 'computer_use_preview':
        if (canUseLivePreviewPip()) {
          const currentSession = get().sessions[sessionId]
          const turnActive = Boolean(
            currentSession && (
              currentSession.chatState !== 'idle'
              || Object.values(currentSession.backgroundAgentTasks ?? {}).some((t) => t.status === 'running')
            ),
          )
          useLivePreviewPipStore.getState().ingestComputerUseEvent(msg.preview, { turnActive })
        }
        break
      case 'theme_state_updated': {
        const { activeProfileId, switchGeneration } = useServerConnectionStore.getState()
        void import('./customThemeStore').then(({ useCustomThemeStore }) => {
          const current = useServerConnectionStore.getState()
          if (current.activeProfileId !== activeProfileId || current.switchGeneration !== switchGeneration) return
          useCustomThemeStore.getState().applySnapshot(msg.snapshot)
        })
        break
      }
      case 'session_title_updated':
        useSessionStore.getState().updateSessionTitle(msg.sessionId, msg.title)
        useTabStore.getState().updateTabTitle(msg.sessionId, msg.title)
        break
      case 'session_transcript_changed': {
        // Another process wrote this transcript. Refresh the list row from the
        // server (titles/counts/order) and refetch the open transcript only if
        // it is idle; a running turn already streams from this server.
        void refreshSessionListCoalesced()
        scheduleExternalTranscriptRefresh(sessionId)
        break
      }
      case 'system_notification':
        if (msg.subtype === 'init') {
          const cwd = (msg.data as { cwd?: unknown } | undefined)?.cwd
          if (typeof cwd === 'string' && cwd.trim()) {
            useSessionStore.getState().updateSessionWorkDir(sessionId, cwd)
          }
        }
        if (msg.subtype === 'antigravity_account_switched') {
          const data = msg.data as { previousAccount?: unknown; currentAccount?: unknown } | undefined
          const previousAccount = typeof data?.previousAccount === 'string' && data.previousAccount.trim()
            ? data.previousAccount.trim()
            : undefined
          const currentAccount = typeof data?.currentAccount === 'string' && data.currentAccount.trim()
            ? data.currentAccount.trim()
            : undefined
          const toastMessage = previousAccount && currentAccount && previousAccount !== currentAccount
            ? t('chat.antigravityAccountSwitched', { from: previousAccount, to: currentAccount })
            : currentAccount
              ? t('chat.antigravityAccountReconnected', { account: currentAccount })
              : t('chat.antigravityAccountReconnectedGeneric')
          useUIStore.getState().addToast({ type: 'info', message: toastMessage })
          void useProviderStore.getState().syncExternalChanges?.()
          break
        }
        if (msg.subtype === 'fast_mode_status') {
          const data = msg.data as { fastModeState?: unknown; reason?: unknown } | undefined
          if (data?.reason === 'org_disabled' || data?.reason === 'overage_rejected') {
            useSettingsStore.setState({ fastMode: false })
            if (typeof msg.message === 'string' && msg.message.trim()) {
              useUIStore.getState().addToast({ type: 'warning', message: msg.message })
            }
          } else if (data?.fastModeState === 'cooldown' && typeof msg.message === 'string' && msg.message.trim()) {
            useUIStore.getState().addToast({ type: 'info', message: msg.message })
          }
          break
        }
        if (msg.subtype === 'scheduled_tasks_changed') {
          void useTaskStore.getState().fetchTasks()
          break
        }
        if (msg.subtype === 'session_state_changed') {
          const runState = (msg.data as { state?: unknown } | undefined)?.state
          if (runState === 'running' || runState === 'idle') {
            update(() => ({ cliRunState: runState }))
          }
        }
        if (msg.subtype === 'session_collaboration_updated') {
          // Collaboration creates/renames sibling sessions and delivers messages
          // into this transcript; refresh the list so titles resolve. History
          // refetch is only the idle fallback — a busy session already receives
          // the delivery through the live replay stream, and refetching mid-turn
          // on every lifecycle event would churn the streaming view.
          void refreshSessionListCoalesced()
          const target = (msg.data as { sessionId?: unknown } | undefined)?.sessionId
          const affectedId = typeof target === 'string' ? target : sessionId
          const affected = get().sessions[affectedId]
          if (
            affected &&
            affected.chatState === 'idle' &&
            affected.historyBootstrapDisabled !== true &&
            affected.awaitingReconnectSync !== true
          ) {
            scheduleCollaborationHistoryRefresh(affectedId)
          }
        }
        if (msg.subtype === 'slash_commands' && Array.isArray(msg.data)) {
          const slashGeneration = advanceSlashCommandGeneration(sessionId)
          const incomingCommands = normalizeSlashCommandList(msg.data)
          update((session) => ({
            slashCommands: mergeSlashCommandUpdates(session.slashCommands, incomingCommands),
          }))
          void sessionsApi.getSlashCommands(sessionId)
            .then(({ commands }) => {
              if (!isCurrentSlashCommandGeneration(sessionId, slashGeneration)) return
              if (!get().sessions[sessionId]) return
              set((s) => ({
                sessions: updateSessionIn(s.sessions, sessionId, () => ({
                  slashCommands: normalizeSlashCommandList(commands),
                })),
              }))
            })
            .catch(() => {
              // Keep the last known local + CLI union when the authoritative refresh is unavailable.
            })
        }
        if (msg.subtype === 'session_cleared') {
          get().markSessionCompletionRead(sessionId)
          pendingOwnedTaskEvents.delete(sessionId)
          advanceHistoryLifecycle(sessionId)
          advanceSlashCommandGeneration(sessionId)
          const session = get().sessions[sessionId]
          if (session?.elapsedTimer) clearInterval(session.elapsedTimer)
          update(() => ({
            messages: [],
            streamingText: '',
            streamingToolInput: '',
            activeToolUseId: null,
            activeToolName: null,
            activeThinkingId: null,
            pendingPermission: null,
            pendingPermissions: {},
            pendingComputerUsePermission: null,
            pendingComputerUsePermissions: {},
            pendingPermissionMode: null,
            restoreIdleAfterPermissions: false,
            chatState: 'idle',
            cliRunState: undefined,
            elapsedTimer: null,
            elapsedSeconds: 0,
            statusVerb: '',
            apiRetry: null,
            streamingFallback: null,
            tokenUsage: { input_tokens: 0, output_tokens: 0 },
            streamingResponseChars: 0,
            slashCommands: [],
            activeGoal: null,
            backgroundAgentTasks: {},
            stoppingBackgroundTaskIds: {},
            agentTaskNotifications: {},
            agentTaskNotificationsEvicted: false,
            pendingBackgroundTaskStopFailures: {},
            stopAllSubagentsRequested: false,
            awaitingStopIdle: false,
            awaitingReconnectSync: false,
            preHydrationSocketGapPending: false,
            queuedUserMessages: [],
            historyMutationEpoch: (session?.historyMutationEpoch ?? 0) + 1,
            historyStatus: 'ready',
            historyPage: undefined,
            historyWindowed: false,
            historyHydrated: true,
            confirmedEmptyHistory: true,
            clearGeneration: (session?.clearGeneration ?? 0) + 1,
            historyError: null,
          }))
          clearPendingDelta(sessionId)
          clearPendingTaskToolUseIds(sessionId)
          clearPendingToolParentUseIds(sessionId)
          clearPendingPermissionModeTimer(sessionId)
          useCLITaskStore.getState().clearTasks(sessionId)
          useWorkflowStore.getState().clearSession(sessionId)
          useLivePreviewPipStore.getState().clearSession(sessionId)
          useTeamPlanStore.getState().clearSession?.(sessionId)
          useTeamStore.getState().clearSessionState?.(sessionId, { closeCompanionTabs: true })
          useSessionStore.getState().updateSessionTitle(sessionId, 'New Session')
          useSessionStore.getState().updateSessionMessageCount(sessionId, 0)
          useTabStore.getState().updateTabTitle(sessionId, 'New Session')
          useTabStore.getState().updateTabStatus(sessionId, 'idle')
        }
        if (msg.subtype === 'compact_boundary') {
          const metadata = compactMetadataFromUnknown(msg.data)
          update((session) => ({
            chatState: session.chatState === 'compacting' ? 'thinking' : session.chatState,
            statusVerb: session.chatState === 'compacting' ? '' : session.statusVerb,
            compactCount: (session.compactCount ?? 0) + 1,
            messages: appendOrUpdateTailCompactSummary(
              session.messages,
              {
                title: typeof msg.message === 'string' && msg.message.trim()
                  ? msg.message
                  : 'Context compacted',
                phase: 'complete',
                ...metadata,
              },
              Date.now(),
            ),
          }))
        }
        if (msg.subtype === 'compact_summary') {
          const summary = extractCompactSummaryContent(msg.message)
          if (summary) {
            update((session) => ({
              messages: appendOrUpdateTailCompactSummary(
                session.messages,
                {
                  title: 'Context compacted',
                  phase: 'complete',
                  summary,
                  ...compactMetadataFromUnknown(msg.data),
                },
                Date.now(),
              ),
            }))
          }
        }
        if (msg.subtype === 'memory_saved') {
          const files = normalizeMemoryEventFiles(msg.data)
          if (files.length > 0) {
            update((session) => ({
              messages: [
                ...session.messages,
                {
                  id: nextId(),
                  type: 'memory_event',
                  event: 'saved',
                  files,
                  message: msg.message,
                  teamCount: normalizeMemoryTeamCount(msg.data),
                  timestamp: Date.now(),
                },
              ],
            }))
          }
        }
        if (msg.subtype === 'goal_event') {
          const goalEvent = normalizeGoalEventData(msg.data, msg.message)
          if (goalEvent) {
            update((session) => ({
              activeGoal: applyGoalEventToActiveGoal(session.activeGoal ?? null, goalEvent, Date.now()),
              activeGoalRevision: (session.activeGoalRevision ?? 0) +
                (goalEvent.action === 'message' ? 0 : 1),
              historyMutationEpoch: (session.historyMutationEpoch ?? 0) + 1,
              // A Goal cleared event can arrive inside an active Stop boundary
              // (from CLI interrupt). Keep stop fences intact until status:idle
              // or a new authoritative turn clears them.
              ...(goalEvent.action === 'cleared'
                ? {}
                : {
                    stopAllSubagentsRequested: false,
                    awaitingStopIdle: false,
                  }),
              messages: [
                ...session.messages,
                {
                  id: nextId(),
                  type: 'goal_event',
                  ...goalEvent,
                  timestamp: Date.now(),
                },
              ],
            }))
          }
        }
        if (
          (msg.subtype === 'task_started' || msg.subtype === 'task_progress') &&
          msg.data &&
          typeof msg.data === 'object'
        ) {
          const data = msg.data as Record<string, unknown>
          // Workflow ownership is durable even before a detail page has
          // registered its synthetic session. Keep the persisted source
          // session on the run and let the owner selector project it into the
          // detail page; background-task rows below still need the explicit
          // source-owner-to-synthetic join.
          useWorkflowStore.getState().handleTaskEvent(sessionId, msg.subtype, data)
          const targets = taskEventTargets(sessionId, data)
          if (targets.length === 0) {
            bufferUnroutedOwnedTaskEvent(sessionId, msg.subtype, data)
          }
          for (const target of targets) {
            const targetSessionId = target.sessionId
            const taskEvent = normalizeBackgroundAgentTaskEvent(
              projectOwnedTaskEventData(data, target.eventIdPrefix),
              msg.subtype,
            )
            if (!taskEvent || !get().sessions[targetSessionId]) continue
            const now = Date.now()
            let shouldUpdateIdleTabStatus = false
            let hasRunningBackgroundAgentsAfterUpdate = false
            set((state) => ({
              sessions: updateSessionIn(state.sessions, targetSessionId, (targetSession) => {
              const backgroundAgentTasks = upsertBackgroundAgentTask(
                targetSession.backgroundAgentTasks ?? {},
                taskEvent,
                now,
                { workflowAttemptBoundary: msg.subtype === 'task_started' },
              )
              shouldUpdateIdleTabStatus = targetSession.chatState === 'idle'
              hasRunningBackgroundAgentsAfterUpdate = hasRunningBackgroundTasks(backgroundAgentTasks)
              const task = backgroundAgentTasks[taskEvent.taskId]
              const agentTaskNotifications = { ...targetSession.agentTaskNotifications }
              if (msg.subtype === 'task_started') {
                if (taskEvent.toolUseId) {
                  // A resumed task reuses its original tool id. Its previous
                  // terminal notification must not keep the new lifecycle
                  // visually completed while progress is running.
                  delete agentTaskNotifications[taskEvent.toolUseId]
                }
                if (taskEvent.workflowRunId) {
                  for (const [toolUseId, notification] of Object.entries(agentTaskNotifications)) {
                    if (notification.workflowRunId === taskEvent.workflowRunId) {
                      delete agentTaskNotifications[toolUseId]
                    }
                  }
                }
              }
              const stoppingBackgroundTaskIds = { ...targetSession.stoppingBackgroundTaskIds }
              if (
                msg.subtype === 'task_started' &&
                targetSession.stopAllSubagentsRequested &&
                task &&
                isCancellableSubagentTask(task)
              ) {
                stoppingBackgroundTaskIds[task.taskId] = true
              }
              return {
                ...buildBackgroundTaskSessionUpdate(targetSession, backgroundAgentTasks, task, now),
                agentTaskNotifications,
                stoppingBackgroundTaskIds,
                historyMutationEpoch: (targetSession.historyMutationEpoch ?? 0) + 1,
              }
              }),
            }))
            if (shouldUpdateIdleTabStatus) {
              useTabStore.getState().updateTabStatus(
                targetSessionId,
                hasRunningBackgroundAgentsAfterUpdate ? 'running' : 'idle',
              )
            }
          }
        }
        if (
          msg.subtype === 'task_notification' &&
          msg.data &&
          typeof msg.data === 'object'
        ) {
          const data = msg.data as Record<string, unknown>
          useWorkflowStore.getState().handleTaskEvent(sessionId, 'task_notification', data)
          const ownedBySubagent = Boolean(readNonEmptyString(data, 'owner_agent_id', 'ownerAgentId'))
          const targets = taskEventTargets(sessionId, data)
          if (targets.length === 0) {
            bufferUnroutedOwnedTaskEvent(sessionId, 'task_notification', data)
          }
          for (const target of targets) {
            const targetSessionId = target.sessionId
            const projectedData = projectOwnedTaskEventData(data, target.eventIdPrefix)
            const taskEvent = normalizeBackgroundAgentTaskEvent(
              projectedData,
              'task_notification',
            )
            const toolUseId = readNonEmptyString(projectedData, 'tool_use_id', 'toolUseId')
            const taskResult = readNonEmptyString(projectedData, 'result')
            if (!taskEvent || !get().sessions[targetSessionId]) continue
            const now = Date.now()
            let shouldUpdateIdleTabStatus = false
            let hasRunningBackgroundAgentsAfterUpdate = false
            set((state) => ({
              sessions: updateSessionIn(state.sessions, targetSessionId, (session) => {
              const backgroundAgentTasks = upsertBackgroundAgentTask(
                session.backgroundAgentTasks ?? {},
                taskEvent,
                now,
              )
              shouldUpdateIdleTabStatus = session.chatState === 'idle'
              hasRunningBackgroundAgentsAfterUpdate = hasRunningBackgroundTasks(backgroundAgentTasks)
              const task = backgroundAgentTasks[taskEvent.taskId]
              const accepted = Boolean(task)
              const stoppingBackgroundTaskIds = { ...session.stoppingBackgroundTaskIds }
              delete stoppingBackgroundTaskIds[taskEvent.taskId]
              // A task owned by a subagent reports to that subagent, not here.
              const continuesModel = task && !ownedBySubagent &&
                taskResultReachesModel(task, taskEvent.status)
              return {
                ...buildBackgroundTaskSessionUpdate(session, backgroundAgentTasks, task, now),
                ...(continuesModel
                  ? {
                      pendingBackgroundContinue: [
                        ...(session.pendingBackgroundContinue ?? [])
                          .filter((pending) => pending.taskId !== task.taskId),
                        { taskId: task.taskId, summary: taskEvent.summary ?? task.description ?? '' },
                      ],
                    }
                  : {}),
                stoppingBackgroundTaskIds,
                agentTaskNotifications: {
                  ...session.agentTaskNotifications,
                  ...(accepted &&
                  toolUseId &&
                  (taskEvent.status === 'completed' ||
                    taskEvent.status === 'failed' ||
                    taskEvent.status === 'stopped')
                    ? {
                        [toolUseId]: {
                          taskId: taskEvent.taskId,
                          toolUseId,
                          status: taskEvent.status,
                          workflowRunId: taskEvent.workflowRunId,
                          summary: taskEvent.summary,
                          result: taskResult,
                          outputFile: taskEvent.outputFile,
                          usage: taskEvent.usage,
                        },
                      }
                    : {}),
                },
                historyMutationEpoch: (session.historyMutationEpoch ?? 0) + 1,
              }
              }),
            }))
            if (shouldUpdateIdleTabStatus) {
              useTabStore.getState().updateTabStatus(
                targetSessionId,
                hasRunningBackgroundAgentsAfterUpdate ? 'running' : 'idle',
              )
            }
          }
        }
        break
      case 'pong':
        break
    }
  },
  })
})

function updateOptimisticSessionTitle(sessionId: string, content: string): void {
  const title = deriveSessionTitle(content)
  if (!title) return

  const session = useSessionStore.getState().sessions.find((item) => item.id === sessionId)
  if (!session || session.messageCount > 0 || !isPlaceholderSessionTitle(session.title)) return

  useSessionStore.getState().updateSessionTitle(sessionId, title)
  useTabStore.getState().updateTabTitle(sessionId, title)
}

// ─── History mapping helpers ─────────

type AssistantHistoryBlock = { type: string; text?: string; thinking?: string; name?: string; id?: string; original_tool_use_id?: string; input?: unknown }
type UserHistoryBlock = { type: string; text?: string; tool_use_id?: string; original_tool_use_id?: string; content?: unknown; is_error?: boolean; source?: { data?: string; media_type?: string }; mimeType?: string; media_type?: string; name?: string }

const TASK_NOTIFICATION_RE = /^<task-notification>\s*[\s\S]*<\/task-notification>$/i
const GOAL_EVENT_ACTIONS = new Set<GoalEventAction>([
  'created',
  'replaced',
  'status',
  'paused',
  'resumed',
  'completed',
  'cleared',
  'message',
])

/**
 * Check if text is a teammate-message (internal agent-to-agent communication).
 * Uses full open+close tag match to avoid false positives on user text
 * that merely mentions the tag name (e.g., pasting code or discussing the protocol).
 */
function isTeammateMessage(text: string): boolean {
  return text.includes('<teammate-message') && text.includes('</teammate-message>')
}

const SIMPLE_IMAGE_SOURCE_RE = /^\[Image source: (.+)\]$/
const DETAILED_IMAGE_SOURCE_RE = /^\[Image: source: (.+?)(?:, original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.)?\]$/
const IMAGE_RESIZE_METADATA_RE = /^\[Image: original \d+x\d+, displayed at \d+x\d+\. Multiply coordinates by \d+(?:\.\d+)? to map to original image\.\]$/
const VISUAL_SELECTION_PROMPT_HEADER = '请根据截图中编号 1 的蓝色标注修改本地前端。'

type VisualSelectionHistoryItem = {
  number: number
  displayName: string
  selector?: string
  note?: string
}

type VisualSelectionHistoryDisplay = {
  batch: boolean
  items: VisualSelectionHistoryItem[]
}

function getHistoryImageMediaType(block: UserHistoryBlock): string {
  const mediaType = block.source?.media_type ?? block.mimeType ?? block.media_type
  return mediaType?.startsWith('image/') ? mediaType : 'image/png'
}

function normalizeHistoryImageData(data: string | undefined, mediaType: string): string | undefined {
  const trimmed = data?.trim()
  if (!trimmed) return undefined
  if (/^data:image\//i.test(trimmed)) return trimmed
  return `data:${mediaType};base64,${trimmed}`
}

function extractImageMetadataSourcePath(text: string): string | undefined {
  const trimmed = text.trim()
  const simpleMatch = trimmed.match(SIMPLE_IMAGE_SOURCE_RE)
  if (simpleMatch?.[1]) return simpleMatch[1]
  const detailedMatch = trimmed.match(DETAILED_IMAGE_SOURCE_RE)
  if (detailedMatch?.[1]) return detailedMatch[1]
  return undefined
}

function isGeneratedImageMetadataText(text: string): boolean {
  return Boolean(extractImageMetadataSourcePath(text)) || IMAGE_RESIZE_METADATA_RE.test(text.trim())
}

/**
 * Strip the generated image-metadata lines (`[Image source: …]`, resize notes)
 * that the server appends to a user turn's text. The optimistic message never
 * carried them, so live-replay dedupe must normalize them away first — otherwise
 * `findCurrentTurnUserMessageIndex` never matches and the raw prompt leaks in as
 * a duplicate bubble. This was most visible on Windows, where the appended
 * absolute upload path (`[Image source: C:\Users\…\uploads\…png]`) made the
 * mismatch obvious, but it affects any message that carries an image.
 */
export function stripGeneratedImageMetadataLines(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => !isGeneratedImageMetadataText(line))
    .join('\n')
    .trim()
}

function parseVisualSelectionHistoryPrompt(text: string): VisualSelectionHistoryDisplay | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const header = lines[0]?.trim()
  if (header === VISUAL_SELECTION_BATCH_PROMPT_HEADER) {
    const items: VisualSelectionHistoryDisplay['items'] = []
    for (let index = 1; index < lines.length; index += 1) {
      const match = lines[index]?.trim().match(/^\[元素 (\d+)\]$/)
      if (!match) continue
      const number = Number(match[1])
      const endMarker = `[元素 ${number} 结束]`
      const block: string[] = []
      index += 1
      while (index < lines.length && lines[index]?.trim() !== endMarker) {
        block.push(lines[index] ?? '')
        index += 1
      }
      const parsedItem = parseVisualSelectionItem(block, number)
      if (parsedItem) items.push(parsedItem)
    }
    return items.length ? { batch: true, items } : null
  }
  if (header !== VISUAL_SELECTION_PROMPT_HEADER) return null

  const item = parseVisualSelectionItem(lines.slice(1), 1)
  return item ? { batch: false, items: [item] } : null
}

function parseVisualSelectionItem(
  lines: string[],
  number: number,
): VisualSelectionHistoryItem | null {
  let displayName: string | undefined
  let selector: string | undefined
  let note: string | undefined

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? ''
    if (line.startsWith('目标元素：')) {
      displayName = line.slice('目标元素：'.length).trim()
    } else if (line.startsWith('Selector：')) {
      selector = line.slice('Selector：'.length).trim()
    } else if (line === '用户注释：') {
      const noteLines: string[] = []
      for (let noteIndex = index + 1; noteIndex < lines.length; noteIndex += 1) {
        const noteLine = lines[noteIndex] ?? ''
        if (noteLine.trim() === VISUAL_SELECTION_PROMPT_FOOTER) break
        noteLines.push(noteLine)
      }
      const trimmedNote = noteLines.join('\n').trim()
      note = trimmedNote || undefined
      break
    }
  }

  return displayName ? {
    number,
    displayName,
    ...(selector ? { selector } : {}),
    ...(note ? { note } : {}),
  } : null
}

function applyVisualSelectionHistoryDisplay(attachments: UIAttachment[], display: VisualSelectionHistoryDisplay): void {
  const imageAttachments = attachments.filter((attachment) => attachment.type === 'image')
  display.items.forEach((item, index) => {
    const imageAttachment = imageAttachments[index]
    if (!imageAttachment) return
    imageAttachment.name = item.displayName
    if (item.selector) imageAttachment.quote = item.selector
    if (item.note) imageAttachment.note = item.note
    if (display.batch) imageAttachment.selectionNumber = item.number
  })
}

function normalizeHistoryImageAttachment(block: UserHistoryBlock): UIAttachment {
  const mediaType = getHistoryImageMediaType(block)
  return {
    type: 'image',
    name: block.name || 'image',
    data: normalizeHistoryImageData(block.source?.data, mediaType),
    mimeType: mediaType,
  }
}

function applyImageMetadataSourcePaths(attachments: UIAttachment[], sourcePaths: string[]): void {
  let imageIndex = 0
  for (const sourcePath of sourcePaths) {
    const attachment = attachments
      .slice(imageIndex)
      .find((candidate) => candidate.type === 'image')
    if (!attachment) return
    imageIndex = attachments.indexOf(attachment) + 1
    attachment.path = sourcePath
    if (!attachment.name || attachment.name === 'image') {
      attachment.name = getReferenceName(sourcePath)
    }
  }
}

function extractHistoryTextBlocks(content: unknown): string[] {
  if (typeof content === 'string') return [content]
  if (!Array.isArray(content)) return []

  return content
    .flatMap((block) => {
      if (!block || typeof block !== 'object') return []
      const record = block as Record<string, unknown>
      return record.type === 'text' && typeof record.text === 'string'
        ? [record.text]
        : []
    })
    .map((text) => text.trim())
    .filter(Boolean)
}

const COMMAND_METADATA_TAGS = new Set([
  'command-name',
  'command-message',
  'command-args',
  'local-command-caveat',
  'skill-format',
])
const COMMAND_METADATA_BLOCK_RE = /<([a-z][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>\s*/gi

function hasCommandMetadataTag(text: string): boolean {
  return (
    text.includes('<command-name>') ||
    text.includes('<command-message>') ||
    text.includes('<command-args>') ||
    text.includes('<local-command-caveat>') ||
    text.includes('<skill-format>')
  )
}

function isOnlyKnownCommandMetadata(text: string): boolean {
  const remainder = text.replace(COMMAND_METADATA_BLOCK_RE, (match, tag: string) => (
    COMMAND_METADATA_TAGS.has(tag.toLowerCase()) ? '' : match
  ))
  return remainder.trim().length === 0
}

function formatCommandMetadataDisplayText(
  commandName: string,
  args: string,
  skillFormat: boolean,
  commandMessage?: string,
): string {
  if (skillFormat) {
    return `Skill(${commandMessage || commandName.replace(/^\//, '')})`
  }

  const normalizedName = commandName.startsWith('/') ? commandName : `/${commandName}`
  return [normalizedName, args.trim()].filter(Boolean).join(' ')
}

function parseCommandMetadataText(text: string): string | null {
  const trimmed = text.trim()
  if (!hasCommandMetadataTag(trimmed)) return null
  if (!isOnlyKnownCommandMetadata(trimmed)) return null

  const commandName = readXmlTag(trimmed, 'command-name')
  if (!commandName) return null

  const args = readXmlTag(trimmed, 'command-args') ?? ''
  const commandMessage = readXmlTag(trimmed, 'command-message')
  const skillFormat = readXmlTag(trimmed, 'skill-format') === 'true'
  return formatCommandMetadataDisplayText(commandName, args, skillFormat, commandMessage)
}

function getCommandMetadataDisplayText(content: unknown): string | null {
  const textBlocks = extractHistoryTextBlocks(content)
  if (textBlocks.length === 0) return null

  const displayBlocks = textBlocks.map(parseCommandMetadataText)
  if (displayBlocks.some((text) => text === null)) return null
  return displayBlocks.join('\n')
}

function shouldHideCommandMetadataContent(content: unknown): boolean {
  const textBlocks = extractHistoryTextBlocks(content)
  if (textBlocks.length === 0) return false
  if (!textBlocks.some(hasCommandMetadataTag)) return false
  return getCommandMetadataDisplayText(content) === null
}

type BackgroundContinueTask = { taskId: string; summary: string }

const BACKGROUND_CONTINUE_SUMMARY_LIMIT = 160

/**
 * Whether the CLI hands this terminal result back to the model. stopTask
 * suppresses a stopped shell's notification and only emits the SDK bookend,
 * so no turn follows it; a stopped agent still reports its partial result.
 */
function taskResultReachesModel(
  task: BackgroundAgentTask,
  status: BackgroundAgentTask['status'],
): boolean {
  if (status === 'completed' || status === 'failed') return true
  return status === 'stopped' &&
    (task.taskType === 'local_agent' || task.taskType === 'remote_agent')
}

function buildBackgroundContinueNotice(summaries: string[]): string {
  const unique = [...new Set(summaries.map((summary) => {
    const trimmed = summary.trim()
    return trimmed.length > BACKGROUND_CONTINUE_SUMMARY_LIMIT
      ? `${trimmed.slice(0, BACKGROUND_CONTINUE_SUMMARY_LIMIT)}…`
      : trimmed
  }).filter(Boolean))]
  return unique.length > 0
    ? t('chat.backgroundContinue', { summary: unique.join(' · ') })
    : t('chat.backgroundContinueGeneric')
}

/**
 * The line shown where a turn opened by background task results starts.
 * Without it the reply looks like the model woke up on its own long after the
 * chat went idle. The task ids match the live line to its transcript copy.
 */
function buildBackgroundContinueMessage(
  tasks: BackgroundContinueTask[],
  timestamp: number,
  transcriptMessageId?: string,
): Extract<UIMessage, { type: 'system' }> {
  return {
    id: transcriptMessageId ?? nextId(),
    type: 'system',
    content: buildBackgroundContinueNotice(tasks.map((task) => task.summary)),
    backgroundContinueTaskIds: tasks.map((task) => task.taskId),
    ...(transcriptMessageId ? { transcriptMessageId } : {}),
    timestamp,
  }
}

function isTaskNotificationContent(content: unknown): boolean {
  const textBlocks = extractHistoryTextBlocks(content)
  return textBlocks.length > 0 && textBlocks.every((text) => extractTaskNotificationXml(text) !== null)
}

function extractTaskNotificationXml(text: string): string | null {
  const trimmed = text.trim()
  if (TASK_NOTIFICATION_RE.test(trimmed)) return trimmed
  return trimmed.match(/<task-notification>\s*[\s\S]*?<\/task-notification>/i)?.[0] ?? null
}

function decodeXmlText(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

function readXmlTag(xml: string, tag: string): string | undefined {
  const match = xml.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  return match?.[1] ? decodeXmlText(match[1].trim()) : undefined
}

function readNonEmptyString(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function readRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function normalizeHistoryToolResultContent(content: unknown, toolUseResult: unknown): unknown {
  const result = readRecord(toolUseResult)
  if (parseScheduledTaskResult('ScheduledTask', result)) return result
  const answers = readRecord(result?.answers)
  if (result && answers && Array.isArray(result.questions)) {
    const annotations = readRecord(result.annotations)
    return {
      questions: result.questions,
      answers,
      ...(annotations && Object.keys(annotations).length > 0 ? { annotations } : {}),
      ...(result.selectionSource === 'automatic' ? { selectionSource: 'automatic' } : {}),
    }
  }
  if (typeof content === 'string' && content.startsWith(ASK_USER_QUESTION_CLARIFY_MESSAGE)) {
    return {
      handedOff: true,
      message: content,
    }
  }
  return content
}

function isStructuredAskUserQuestionResult(value: unknown): value is Record<string, unknown> {
  const record = readRecord(value)
  if (!record) return false
  if (Array.isArray(record.questions) && readRecord(record.answers)) return true
  return record.handedOff === true
}

function parseJsonRecord(value: unknown): Record<string, unknown> | null {
  const record = readRecord(value)
  if (record) return record
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed.startsWith('{')) return null
  try {
    return readRecord(JSON.parse(trimmed))
  } catch {
    return null
  }
}

function findToolUseMessage(messages: UIMessage[], toolUseId: string): ToolCall | null {
  return messages.find((
    message,
  ): message is ToolCall =>
    message.type === 'tool_use' &&
    message.toolUseId === toolUseId) ?? null
}

function getStoppedBackgroundTaskFromToolResult(
  messages: UIMessage[],
  toolUseId: string,
  content: unknown,
): (Partial<BackgroundAgentTask> & Pick<BackgroundAgentTask, 'taskId' | 'status'>) | null {
  const toolUse = findToolUseMessage(messages, toolUseId)
  if (!toolUse || !TASK_STOP_TOOL_NAMES.has(toolUse.toolName)) return null

  const input = readRecord(toolUse.input) ?? {}
  const output = parseJsonRecord(content) ?? {}
  const taskId = readNonEmptyString(output, 'task_id', 'taskId') ??
    readNonEmptyString(input, 'task_id', 'taskId', 'shell_id', 'shellId')
  if (!taskId) return null

  return {
    taskId,
    status: 'stopped',
    taskType: readNonEmptyString(output, 'task_type', 'taskType'),
    description: readNonEmptyString(output, 'command', 'description', 'message'),
    summary: readNonEmptyString(output, 'message'),
  }
}

function normalizeBackgroundTaskUsage(value: unknown): BackgroundAgentTaskUsage | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const usage: BackgroundAgentTaskUsage = {}
  const totalTokens = record.total_tokens ?? record.totalTokens
  const toolUses = record.tool_uses ?? record.toolUses
  const durationMs = record.duration_ms ?? record.durationMs
  if (typeof totalTokens === 'number') usage.totalTokens = totalTokens
  if (typeof toolUses === 'number') usage.toolUses = toolUses
  if (typeof durationMs === 'number') usage.durationMs = durationMs
  return Object.keys(usage).length > 0 ? usage : undefined
}

function normalizeBackgroundAgentTaskEvent(
  data: unknown,
  subtype: string,
): Partial<BackgroundAgentTask> & Pick<BackgroundAgentTask, 'taskId' | 'status'> | null {
  if (!data || typeof data !== 'object') return null
  const record = data as Record<string, unknown>
  const taskId = readNonEmptyString(record, 'task_id', 'taskId')
  const toolUseId = readNonEmptyString(record, 'tool_use_id', 'toolUseId')
  const id = taskId ?? toolUseId
  if (!id) return null

  const rawStatus = readNonEmptyString(record, 'status')
  const status = rawStatus === 'completed' || rawStatus === 'failed' || rawStatus === 'stopped'
    ? rawStatus
    : rawStatus === 'killed'
      ? 'stopped'
      : subtype === 'task_notification'
        ? 'completed'
        : 'running'

  return {
    taskId: id,
    toolUseId,
    status,
    description: readNonEmptyString(record, 'description', 'message', 'title'),
    taskType: readNonEmptyString(record, 'task_type', 'taskType'),
    workflowName: readNonEmptyString(record, 'workflow_name', 'workflowName'),
    workflowRunId: readNonEmptyString(record, 'workflow_run_id', 'workflowRunId'),
    prompt: readNonEmptyString(record, 'prompt'),
    result: readNonEmptyString(record, 'result'),
    summary: readNonEmptyString(record, 'summary'),
    lastToolName: readNonEmptyString(record, 'last_tool_name', 'lastToolName'),
    outputFile: readNonEmptyString(record, 'output_file', 'outputFile'),
    usage: normalizeBackgroundTaskUsage(record.usage),
  }
}

function upsertBackgroundAgentTask(
  current: Record<string, BackgroundAgentTask>,
  event: Partial<BackgroundAgentTask> & Pick<BackgroundAgentTask, 'taskId' | 'status'>,
  now: number,
  options?: { workflowAttemptBoundary?: boolean },
): Record<string, BackgroundAgentTask> {
  const directExisting = current[event.taskId]
  const workflowRunPeerKeys = event.workflowRunId
    ? Object.keys(current).filter((key) =>
      key !== event.taskId && current[key]?.workflowRunId === event.workflowRunId)
    : []
  const workflowRunMatchKey = !directExisting && event.workflowRunId
    ? workflowRunPeerKeys[0]
    : undefined
  const workflowRunMatch = workflowRunMatchKey
    ? current[workflowRunMatchKey]
    : undefined
  const replacesWorkflowAttempt = Boolean(
    workflowRunMatchKey && workflowRunMatchKey !== event.taskId,
  )

  if (replacesWorkflowAttempt) {
    // task_started is the authoritative boundary between attempts of the same
    // logical workflow. Progress can recover that boundary after reconnect
    // once the known attempt has settled. Everything else is stale activity
    // from the task id that the resume superseded.
    const canReplace =
      event.status === 'running' &&
      (options?.workflowAttemptBoundary || workflowRunMatch?.status !== 'running')
    if (!canReplace) return current
  }

  const toolUseMatchKey = !directExisting && !workflowRunMatchKey && event.toolUseId
    ? Object.keys(current).find((key) =>
      key === event.toolUseId || current[key]?.toolUseId === event.toolUseId)
    : undefined
  const existingKey = directExisting
    ? event.taskId
    : workflowRunMatchKey ?? toolUseMatchKey
  // A resumed workflow is a fresh task snapshot. Carrying the old terminal
  // summary/result/usage into it makes the single surviving row lie about the
  // attempt that is actually running.
  const existing = replacesWorkflowAttempt
    ? undefined
    : existingKey
      ? current[existingKey]
      : undefined
  const next = { ...current }
  if (replacesWorkflowAttempt || options?.workflowAttemptBoundary) {
    for (const key of workflowRunPeerKeys) delete next[key]
  }
  if (existingKey && existingKey !== event.taskId) {
    delete next[existingKey]
  }
  const startsNewLifecycle = Boolean(existing && (
    (existing.status !== 'running' && event.status === 'running') ||
    (existing.status !== 'running' && event.status !== 'running' && hasTerminalTaskPayloadChanged(existing, event))
  ))
  const nextTruncatedFields: NonNullable<BackgroundAgentTask['truncatedFields']> = {}
  for (const field of ['prompt', 'result', 'summary', 'description'] as const) {
    const cameFromEvent = event[field] !== undefined
    if (cameFromEvent ? event.truncatedFields?.[field] : existing?.truncatedFields?.[field]) {
      nextTruncatedFields[field] = true
    }
  }
  return {
    ...next,
    [event.taskId]: {
      taskId: event.taskId,
      toolUseId: event.toolUseId ?? existing?.toolUseId,
      status: event.status,
      description: event.description ?? existing?.description,
      taskType: event.taskType ?? existing?.taskType,
      workflowName: event.workflowName ?? existing?.workflowName,
      workflowRunId: event.workflowRunId ?? existing?.workflowRunId,
      prompt: event.prompt ?? existing?.prompt,
      result: event.result ?? existing?.result,
      summary: event.summary ?? existing?.summary,
      lastToolName: event.lastToolName ?? existing?.lastToolName,
      outputFile: event.outputFile ?? existing?.outputFile,
      usage: event.usage ?? existing?.usage,
      startedAt: startsNewLifecycle ? now : existing?.startedAt ?? now,
      updatedAt: now,
      ...(Object.keys(nextTruncatedFields).length > 0 ? { truncatedFields: nextTruncatedFields } : {}),
    },
  }
}

function reconcileBackgroundAgentTasksWithActiveSnapshot(
  current: Record<string, BackgroundAgentTask>,
  activeTaskIds: string[],
  now: number,
): { tasks: Record<string, BackgroundAgentTask>; changed: boolean } {
  const active = new Set(activeTaskIds)
  let changed = false
  const tasks = Object.fromEntries(
    Object.entries(current).map(([key, task]) => {
      const remainsActive = active.has(task.taskId) ||
        Boolean(task.toolUseId && active.has(task.toolUseId))
      if (remainsActive) {
        if (task.status === 'running') return [key, task]
        changed = true
        return [key, restartBackgroundTaskFromSnapshot(task, now)]
      }
      if (task.status !== 'running') return [key, task]
      changed = true
      // The snapshot proves only that the task settled. History reconciliation
      // below replaces this fallback with failed/stopped when that bookend exists.
      return [key, { ...task, status: 'completed' as const, updatedAt: now }]
    }),
  )
  return { tasks: changed ? tasks : current, changed }
}

function clearAgentTaskNotificationsForActiveSnapshot(
  current: Record<string, AgentTaskNotification>,
  activeTaskIds: string[],
): Record<string, AgentTaskNotification> {
  const active = new Set(activeTaskIds)
  let changed = false
  const notifications = Object.fromEntries(
    Object.entries(current).filter(([toolUseId, notification]) => {
      const keep = !active.has(toolUseId) &&
        !active.has(notification.toolUseId) &&
        !active.has(notification.taskId)
      if (!keep) changed = true
      return keep
    }),
  )
  return changed ? notifications : current
}

function hasTerminalTaskPayloadChanged(
  existing: BackgroundAgentTask,
  event: Partial<BackgroundAgentTask> & Pick<BackgroundAgentTask, 'taskId' | 'status'>,
): boolean {
  return event.summary != null && event.summary !== existing.summary ||
    event.result != null && event.result !== existing.result ||
    event.outputFile != null && event.outputFile !== existing.outputFile ||
    event.usage != null && !areBackgroundTaskUsageEqual(event.usage, existing.usage)
}

function areBackgroundTaskUsageEqual(
  a: BackgroundAgentTaskUsage | undefined,
  b: BackgroundAgentTaskUsage | undefined,
): boolean {
  return a?.totalTokens === b?.totalTokens &&
    a?.toolUses === b?.toolUses &&
    a?.durationMs === b?.durationMs
}

function normalizeGoalEventData(
  data: unknown,
  fallbackMessage?: string,
): Omit<Extract<UIMessage, { type: 'goal_event' }>, 'id' | 'type' | 'timestamp'> | null {
  if (!data || typeof data !== 'object') {
    const message = typeof fallbackMessage === 'string' ? fallbackMessage.trim() : ''
    return message ? { action: 'message', message } : null
  }

  const record = data as Record<string, unknown>
  const action = typeof record.action === 'string' && GOAL_EVENT_ACTIONS.has(record.action as GoalEventAction)
    ? record.action as GoalEventAction
    : 'message'
  const read = (key: string) =>
    typeof record[key] === 'string' && record[key].trim()
      ? record[key].trim()
      : undefined
  return {
    action,
    status: read('status'),
    objective: read('objective'),
    budget: read('budget'),
    elapsed: read('elapsed'),
    continuations: read('continuations'),
    message: read('message') ?? (typeof fallbackMessage === 'string' ? fallbackMessage.trim() : undefined),
  }
}

function applyGoalEventToActiveGoal(
  current: ActiveGoalState | null,
  event: Omit<Extract<UIMessage, { type: 'goal_event' }>, 'id' | 'type' | 'timestamp'>,
  updatedAt: number,
): ActiveGoalState | null {
  if (event.action === 'cleared') return null
  if (
    event.action === 'message' &&
    event.message &&
    /no (active )?goal/i.test(event.message)
  ) {
    return current
  }
  if (event.action === 'message') return current
  const baseGoal = event.action === 'created' || event.action === 'replaced' ? null : current

  return {
    action: event.action,
    status: event.status ?? (event.action === 'completed' ? 'complete' : baseGoal?.status),
    objective: event.objective ?? baseGoal?.objective,
    budget: event.budget ?? baseGoal?.budget,
    elapsed: event.elapsed ?? baseGoal?.elapsed,
    continuations: event.continuations ?? baseGoal?.continuations,
    message: event.message ?? baseGoal?.message,
    updatedAt,
  }
}

function deriveActiveGoalStateFromMessages(messages: UIMessage[]): {
  activeGoal: ActiveGoalState | null
  hasStateEvidence: boolean
} {
  let activeGoal: ActiveGoalState | null = null
  let hasStateEvidence = false
  for (const message of messages) {
    if (message.type !== 'goal_event') continue
    const explicitlyHasNoActiveGoal = message.action === 'message' &&
      Boolean(message.message && /no (active )?goal/i.test(message.message))
    if (message.action === 'message' && !explicitlyHasNoActiveGoal) continue
    hasStateEvidence = true
    activeGoal = explicitlyHasNoActiveGoal
      ? null
      : applyGoalEventToActiveGoal(activeGoal, message, message.timestamp)
  }
  return { activeGoal, hasStateEvidence }
}

function extractLocalCommandText(content: unknown): string | null {
  if (typeof content !== 'string') return null
  return content.trim() || null
}

function parseGoalCommandFromLocalCommand(content: unknown): { name: string; args: string } | null {
  const text = extractLocalCommandText(content)
  if (!text) return null
  const commandName = readXmlTag(text, 'command-name')
  if (!commandName) return null
  return {
    name: commandName.replace(/^\//, ''),
    args: readXmlTag(text, 'command-args') ?? '',
  }
}

function formatVisibleLocalCommand(command: { name: string; args: string }): string {
  const normalizedName = command.name.replace(/^\//, '')
  const args = command.args.trim()
  return `/${normalizedName}${args ? ` ${args}` : ''}`
}

function extractLocalCommandOutputText(content: unknown): string | null {
  const text = extractLocalCommandText(content)
  if (!text) return null
  return readXmlTag(text, 'local-command-stdout') ?? readXmlTag(text, 'local-command-stderr') ?? null
}

function isCompactLocalCommandOutput(output: string): boolean {
  return output.trim() === 'Compacted'
}

function parseGoalEventFromLocalCommandOutput(
  output: string,
  command: { name: string; args: string } | null,
): Omit<Extract<UIMessage, { type: 'goal_event' }>, 'id' | 'type' | 'timestamp'> | null {
  if (command && command.name !== 'goal') return null
  const trimmed = output.trim()
  if (!trimmed) return null

  if (trimmed === 'Goal cleared.' || trimmed.startsWith('Goal cleared:')) return { action: 'cleared', message: trimmed }
  if (trimmed === 'Goal marked complete.') return { action: 'completed', message: trimmed }
  if (trimmed === 'No active goal.') return { action: 'message', message: trimmed }
  if (trimmed.startsWith('Goal continuing:')) {
    return {
      action: 'status',
      status: 'continuing',
      message: trimmed,
    }
  }
  if (trimmed.startsWith('Goal preserved:')) {
    return {
      action: 'status',
      status: 'active',
      message: trimmed,
    }
  }
  if (trimmed.startsWith('Goal set:')) {
    const objective = trimmed.slice('Goal set:'.length).trim()
    return {
      action: 'created',
      status: 'active',
      objective: objective || undefined,
      message: trimmed,
    }
  }

  return command?.name === 'goal' ? { action: 'message', message: trimmed } : null
}

function extractTaskNotification(content: unknown): AgentTaskNotification | null {
  const xml = extractHistoryTextBlocks(content)
    .map((text) => extractTaskNotificationXml(text))
    .find((value): value is string => value !== null)
  if (!xml) return null

  const toolUseId = readXmlTag(xml, 'tool-use-id')
  const rawStatus = readXmlTag(xml, 'status')
  const status = rawStatus === 'killed' ? 'stopped' : rawStatus
  if (
    !toolUseId ||
    (status !== 'completed' && status !== 'failed' && status !== 'stopped')
  ) {
    return null
  }

  const taskId = readXmlTag(xml, 'task-id') || toolUseId
  const workflowRunId = readXmlTag(xml, 'workflow-run-id')
  const summary = readXmlTag(xml, 'summary')
  const result = readXmlTag(xml, 'result')
  const outputFile = readXmlTag(xml, 'output-file')
  return {
    taskId,
    toolUseId,
    status,
    ...(workflowRunId ? { workflowRunId } : {}),
    ...(summary ? { summary } : {}),
    ...(result ? { result } : {}),
    ...(outputFile ? { outputFile } : {}),
  }
}

function agentNotificationRecordFromList(
  notifications: AgentTaskNotification[],
): Record<string, AgentTaskNotification> {
  const records: Record<string, AgentTaskNotification> = {}
  const sorted = [...notifications].sort((a, b) => {
    const aTime = a.timestamp ? new Date(a.timestamp).getTime() : 0
    const bTime = b.timestamp ? new Date(b.timestamp).getTime() : 0
    return aTime - bTime
  })
  for (const notification of sorted) {
    if (notification.workflowRunId) {
      for (const [toolUseId, current] of Object.entries(records)) {
        if (current.workflowRunId === notification.workflowRunId) {
          delete records[toolUseId]
        }
      }
    }
    records[notification.toolUseId] = notification
  }
  return records
}

function backgroundTaskRecordFromNotifications(
  notifications: AgentTaskNotification[],
): Record<string, BackgroundAgentTask> {
  return [...notifications]
    .sort((a, b) => {
      const aTime = a.timestamp ? new Date(a.timestamp).getTime() : 0
      const bTime = b.timestamp ? new Date(b.timestamp).getTime() : 0
      return aTime - bTime
    })
    .reduce<Record<string, BackgroundAgentTask>>((tasks, notification) => {
      const parsedTimestamp = notification.timestamp
        ? new Date(notification.timestamp).getTime()
        : NaN
      const now = Number.isFinite(parsedTimestamp) ? parsedTimestamp : Date.now()
      if (notification.workflowRunId) {
        for (const [taskId, task] of Object.entries(tasks)) {
          if (task.workflowRunId === notification.workflowRunId) delete tasks[taskId]
        }
      }
      return upsertBackgroundAgentTask(tasks, {
        taskId: notification.taskId,
        toolUseId: notification.toolUseId,
        status: notification.status,
        workflowRunId: notification.workflowRunId,
        summary: notification.summary,
        result: notification.result,
        outputFile: notification.outputFile,
        usage: notification.usage,
      }, now)
    }, {})
}

export function mergeBackgroundAgentTaskRecords(
  current: Record<string, BackgroundAgentTask>,
  restored: Record<string, BackgroundAgentTask>,
): Record<string, BackgroundAgentTask> {
  return Object.values(restored).reduce(
    (tasks, task) => {
      const existing =
        tasks[task.taskId] ??
        (task.toolUseId
          ? Object.values(tasks).find((candidate) => candidate.toolUseId === task.toolUseId)
          : undefined) ??
        (task.workflowRunId
          ? Object.values(tasks).find(
            (candidate) => candidate.workflowRunId === task.workflowRunId,
          )
          : undefined)
      const differentWorkflowAttempt = Boolean(
        existing &&
        task.workflowRunId &&
        existing.workflowRunId === task.workflowRunId &&
        existing.taskId !== task.taskId,
      )
      if (
        differentWorkflowAttempt &&
        existing &&
        task.updatedAt < existing.updatedAt
      ) {
        return tasks
      }
      if (
        existing?.status === 'running' &&
        task.status !== 'running' &&
        task.updatedAt < existing.startedAt
      ) {
        return tasks
      }
      if (
        differentWorkflowAttempt &&
        existing &&
        task.workflowRunId
      ) {
        const next = { ...tasks }
        for (const [taskId, candidate] of Object.entries(next)) {
          if (candidate.workflowRunId === task.workflowRunId) delete next[taskId]
        }
        return upsertBackgroundAgentTask(next, task, task.updatedAt)
      }
      return upsertBackgroundAgentTask(tasks, task, task.updatedAt)
    },
    current,
  )
}

function mergeAgentTaskNotificationRecords(
  current: Record<string, AgentTaskNotification>,
  restored: Record<string, AgentTaskNotification>,
  backgroundTasks: Record<string, BackgroundAgentTask>,
): Record<string, AgentTaskNotification> {
  const merged = { ...restored, ...current }
  for (const [toolUseId, existing] of Object.entries(current)) {
    const restoredEntry = restored[toolUseId]
    if (
      existing.truncatedFields &&
      restoredEntry &&
      !restoredEntry.truncatedFields &&
      restoredEntry.taskId === existing.taskId &&
      restoredEntry.status === existing.status
    ) {
      const { truncatedFields: _dropped, ...base } = existing
      merged[toolUseId] = { ...base, ...restoredEntry }
    }
  }
  const survivingWorkflowTaskByRunId = new Map<string, string>()
  for (const task of Object.values(backgroundTasks)) {
    if (task.workflowRunId) {
      survivingWorkflowTaskByRunId.set(task.workflowRunId, task.taskId)
    }
  }
  for (const [toolUseId, notification] of Object.entries(merged)) {
    if (
      notification.workflowRunId &&
      survivingWorkflowTaskByRunId.get(notification.workflowRunId) !== undefined &&
      survivingWorkflowTaskByRunId.get(notification.workflowRunId) !== notification.taskId
    ) {
      delete merged[toolUseId]
    }
  }
  return merged
}

export function mergeReconstructedRunActivity(
  current: {
    agentTaskNotifications: Record<string, AgentTaskNotification>
    backgroundAgentTasks: Record<string, BackgroundAgentTask>
  },
  restored: {
    agentTaskNotifications: Record<string, AgentTaskNotification>
    backgroundAgentTasks: Record<string, BackgroundAgentTask>
  },
  options: { preferCurrent?: boolean } = {},
): {
  agentTaskNotifications: Record<string, AgentTaskNotification>
  backgroundAgentTasks: Record<string, BackgroundAgentTask>
} {
  if (options.preferCurrent) {
    const backgroundAgentTasks = mergeBackgroundAgentTaskRecords(
      restored.backgroundAgentTasks,
      current.backgroundAgentTasks,
    )
    return {
      agentTaskNotifications: mergeAgentTaskNotificationRecords(
        current.agentTaskNotifications,
        restored.agentTaskNotifications,
        backgroundAgentTasks,
      ),
      backgroundAgentTasks,
    }
  }

  const agentTaskNotifications = { ...current.agentTaskNotifications }
  for (const [toolUseId, notification] of Object.entries(restored.agentTaskNotifications)) {
    const runningTask = Object.values(current.backgroundAgentTasks).find((task) => (
      task.status === 'running' &&
      (task.toolUseId === toolUseId || task.taskId === notification.taskId)
    ))
    const restoredAt = notification.timestamp
      ? Date.parse(notification.timestamp)
      : Number.NaN
    if (runningTask && (!Number.isFinite(restoredAt) || restoredAt < runningTask.startedAt)) {
      continue
    }
    agentTaskNotifications[toolUseId] = notification
  }

  const backgroundAgentTasks = mergeBackgroundAgentTaskRecords(
    current.backgroundAgentTasks,
    restored.backgroundAgentTasks,
  )
  return {
    agentTaskNotifications: mergeAgentTaskNotificationRecords(
      agentTaskNotifications,
      {},
      backgroundAgentTasks,
    ),
    backgroundAgentTasks,
  }
}

const BACKGROUND_SHELL_TOOL_NAMES = new Set(['Bash', 'PowerShell'])
const BACKGROUND_SHELL_RESULT_RE = /\bCommand (?:running in background|was manually backgrounded by user|exceeded[^\n]*?\band was moved to the background) with ID:\s*([A-Za-z0-9_-]+)/i

type TranscriptShellToolUse = {
  toolUseId: string
  description: string
  startedAt: number
  allowLegacyTextResult: boolean
}

function transcriptTimestamp(timestamp: string): number {
  const parsed = new Date(timestamp).getTime()
  return Number.isFinite(parsed) ? parsed : Date.now()
}

function shellBackgroundTaskIdFromResult(
  content: unknown,
  toolUseResult: unknown,
  allowLegacyTextResult: boolean,
): string | undefined {
  const structured = readRecord(toolUseResult)
  if (structured) {
    return readNonEmptyString(structured, 'backgroundTaskId', 'background_task_id')
  }
  if (!allowLegacyTextResult) return undefined

  const text = extractHistoryTextBlocks(content).join('\n')
  return text.match(BACKGROUND_SHELL_RESULT_RE)?.[1]
}

function reconstructBackgroundShellTasks(
  messages: MessageEntry[],
): Record<string, BackgroundAgentTask> {
  const shellToolUses = new Map<string, TranscriptShellToolUse>()
  const taskStopInputs = new Map<string, Record<string, unknown>>()
  let tasks: Record<string, BackgroundAgentTask> = {}

  for (const message of messages) {
    if (
      (message.type !== 'assistant' && message.type !== 'tool_use') ||
      !Array.isArray(message.content)
    ) continue

    for (const block of message.content as AssistantHistoryBlock[]) {
      if (block.type !== 'tool_use' || !block.id) continue
      if (TASK_STOP_TOOL_NAMES.has(block.name ?? '')) {
        taskStopInputs.set(block.id, readRecord(block.input) ?? {})
        continue
      }
      if (!BACKGROUND_SHELL_TOOL_NAMES.has(block.name ?? '')) continue
      const input = readRecord(block.input) ?? {}
      const description = readNonEmptyString(input, 'description', 'command')
      if (!description) continue
      shellToolUses.set(block.id, {
        toolUseId: block.id,
        description,
        startedAt: transcriptTimestamp(message.timestamp),
        allowLegacyTextResult: input.run_in_background === true,
      })
    }
  }

  for (const message of messages) {
    if (
      (message.type !== 'user' && message.type !== 'tool_result') ||
      !Array.isArray(message.content)
    ) continue

    for (const block of message.content as UserHistoryBlock[]) {
      if (block.type !== 'tool_result' || !block.tool_use_id) continue
      const taskStopInput = taskStopInputs.get(block.tool_use_id)
      if (taskStopInput) {
        // A TaskStop leaves no task-notification behind, so its own result is
        // the only record that a restored shell stopped running.
        if (block.is_error) continue
        const output = parseJsonRecord(block.content) ?? readRecord(message.toolUseResult) ?? {}
        const taskId = readNonEmptyString(output, 'task_id', 'taskId') ??
          readNonEmptyString(taskStopInput, 'task_id', 'taskId', 'shell_id', 'shellId')
        if (!taskId || !tasks[taskId]) continue
        tasks = upsertBackgroundAgentTask(tasks, {
          taskId,
          status: 'stopped',
          summary: readNonEmptyString(output, 'message'),
        }, transcriptTimestamp(message.timestamp))
        continue
      }
      const shellToolUse = shellToolUses.get(block.tool_use_id)
      if (!shellToolUse) continue
      const taskId = shellBackgroundTaskIdFromResult(
        block.content,
        message.toolUseResult,
        shellToolUse.allowLegacyTextResult,
      )
      if (!taskId) continue

      const event = {
        taskId,
        toolUseId: shellToolUse.toolUseId,
        status: 'running' as const,
        description: shellToolUse.description,
        taskType: 'local_bash',
      }
      tasks = upsertBackgroundAgentTask(tasks, event, shellToolUse.startedAt)
      tasks = upsertBackgroundAgentTask(tasks, event, transcriptTimestamp(message.timestamp))
    }
  }

  return tasks
}

/**
 * Project the activity owned by one transcript into the same state shape used
 * by a live session. Callers must pass the complete transcript for that run.
 */
export function reconstructRunActivityFromTranscript(
  messages: MessageEntry[],
  supplementalNotifications: AgentTaskNotification[] = [],
): {
  agentTaskNotifications: Record<string, AgentTaskNotification>
  backgroundAgentTasks: Record<string, BackgroundAgentTask>
} {
  const agentTaskNotifications = agentNotificationRecordFromList([
    ...Object.values(reconstructAgentNotifications(messages)),
    ...supplementalNotifications,
  ])

  for (const message of messages) {
    if (message.type !== 'user') continue
    const notification = extractTaskNotification(message.content)
    if (!notification) continue
    const existing = agentTaskNotifications[notification.toolUseId]
    if (existing && !existing.timestamp) {
      agentTaskNotifications[notification.toolUseId] = {
        ...existing,
        timestamp: message.timestamp,
      }
    }
  }

  const backgroundAgentTasks = mergeBackgroundAgentTaskRecords(
    reconstructBackgroundShellTasks(messages),
    backgroundTaskRecordFromNotifications(Object.values(agentTaskNotifications)),
  )

  return { agentTaskNotifications, backgroundAgentTasks }
}

function reconcilePendingBackgroundTaskStopFailures(
  session: PerSessionState,
  backgroundAgentTasks: Record<string, BackgroundAgentTask>,
  messages: UIMessage[],
): Pick<
  PerSessionState,
  | 'messages'
  | 'pendingBackgroundTaskStopFailures'
  | 'stoppingBackgroundTaskIds'
  | 'historyMutationEpoch'
> {
  const pendingFailures = { ...session.pendingBackgroundTaskStopFailures }
  const hasPendingFailures = Object.keys(pendingFailures).length > 0
  const stoppingBackgroundTaskIds = { ...session.stoppingBackgroundTaskIds }
  let nextMessages = messages

  for (const [taskId, message] of Object.entries(pendingFailures)) {
    const task = backgroundAgentTasks[taskId]
    if (!task || task.status === 'running') {
      nextMessages = [
        ...nextMessages,
        {
          id: nextId(),
          type: 'error',
          message,
          code: 'STOP_BACKGROUND_TASK_FAILED',
          timestamp: Date.now(),
        },
      ]
    }
    delete pendingFailures[taskId]
    delete stoppingBackgroundTaskIds[taskId]
  }

  return {
    messages: nextMessages,
    pendingBackgroundTaskStopFailures: pendingFailures,
    stoppingBackgroundTaskIds,
    historyMutationEpoch: (session.historyMutationEpoch ?? 0) + (hasPendingFailures ? 1 : 0),
  }
}

function buildAbortedHistoryLoadUpdate(
  session: PerSessionState,
): Partial<PerSessionState> {
  const hasPendingStopFailures =
    Object.keys(session.pendingBackgroundTaskStopFailures ?? {}).length > 0
  return {
    ...(session.historyStatus === 'loading' ? { historyStatus: 'idle' as const } : {}),
    ...(hasPendingStopFailures
      ? reconcilePendingBackgroundTaskStopFailures(
          session,
          session.backgroundAgentTasks ?? {},
          session.messages,
        )
      : {}),
  }
}

const TEAMMATE_CONTENT_REGEX = /<teammate-message\s+teammate_id="([^"]+)"[^>]*>\n?([\s\S]*?)\n?<\/teammate-message>/g

export type VisibleTeammateMessage = { from: string; content: string }

/**
 * Teammate turns carry the sender in the tag; keeping it lets the transcript
 * attribute the message instead of rendering it as an anonymous user turn.
 */
export function extractVisibleTeammateMessages(text: string): VisibleTeammateMessage[] {
  const messages: VisibleTeammateMessage[] = []

  for (const match of text.matchAll(TEAMMATE_CONTENT_REGEX)) {
    const content = match[2]?.trim()
    if (!content) continue

    if (content.startsWith('{') && content.endsWith('}')) {
      try {
        const parsed = JSON.parse(content) as Record<string, unknown>
        if (typeof parsed.type === 'string' && AGENT_LIFECYCLE_TYPES.has(parsed.type)) {
          continue
        }
      } catch {
        // Keep non-JSON payloads that happen to look like JSON.
      }
    }

    messages.push({ from: match[1] ?? '', content })
  }

  return messages
}


function pushAssistantHistoryText(
  messages: UIMessage[],
  content: string,
  timestamp: number,
  model?: string,
  transcriptMessageId?: string,
  stableId?: string,
): void {
  if (!content.trim()) return

  const last = messages[messages.length - 1]
  const canMergeIntoLast =
    last?.type === 'assistant_text' &&
    (
      transcriptMessageId
        ? last.transcriptMessageId === transcriptMessageId
        : !last.transcriptMessageId
    )
  if (canMergeIntoLast) {
    last.content += content
    if (model && !last.model) last.model = model
    if (transcriptMessageId && !last.transcriptMessageId) {
      last.transcriptMessageId = transcriptMessageId
    }
    return
  }

  messages.push({
    id: stableId ?? nextId(),
    type: 'assistant_text',
    content,
    timestamp,
    ...(transcriptMessageId ? { transcriptMessageId } : {}),
    ...(model ? { model } : {}),
  })
}

/**
 * Joins a thinking block onto the one before it.
 *
 * Two granularities arrive under the same `thinking` message: stream fragments, which
 * must be concatenated raw to rebuild one thought, and finished blocks, which are
 * separate thoughts and need a break between them. Gluing the second kind produced
 * "plan the fix carefullythen run tests" — and the test that shipped with it copied
 * that string into its expectation, so the run-together words became the pinned
 * behaviour rather than the bug they were.
 *
 * Merging adjacent blocks into one bubble is deliberate (see the history-mapping
 * test); only the missing separator was not.
 */
export function joinThinkingContent(previous: string, next: string, nextIsWholeBlock: boolean): string {
  if (!nextIsWholeBlock) return previous + next
  if (!previous) return next
  return `${previous}\n\n${next}`
}

function pushAssistantHistoryThinking(
  messages: UIMessage[],
  id: string,
  content: string,
  timestamp: number,
): void {
  // 与流式路径（case 'thinking'）保持同等防护：纯空白块不产生空壳气泡。
  if (!content.trim()) return

  const last = messages[messages.length - 1]
  if (last?.type === 'thinking') {
    // 流式落盘的快照会让同一段思考在 jsonl 里以"整块重发"或"前缀增长"的
    // 形态重复出现，逐字相同直接丢弃，前缀包含则用更全的新块替换旧块。
    // 合并时保留首个块的确定性 id，保证轮询重映射时 React key 稳定。
    if (last.content === content) return
    if (content.startsWith(last.content)) {
      last.content = content
      return
    }
    last.content = joinThinkingContent(last.content, content, true)
    return
  }

  messages.push({ id, type: 'thinking', content, timestamp })
}

type HistoryMappingOptions = {
  includeTeammateMessages?: boolean
}

function buildModelContent(content: string, attachments?: AttachmentRef[]): string {
  const paths = attachments
    ?.map((attachment) => attachment.path)
    .filter((path): path is string => typeof path === 'string' && path.length > 0) ?? []
  const trimmed = content.trim()
  if (paths.length === 0) return trimmed
  const prefix = paths.map((path) => `@"${path}"`).join(' ')
  return `${prefix} ${trimmed || 'Please analyze the attached files.'}`.trim()
}

function getReferenceName(referencePath: string): string {
  const normalized = referencePath.replace(/\\/g, '/').replace(/\/+$/, '')
  const name = normalized.split('/').filter(Boolean).pop()
  return name || referencePath
}

export function extractLeadingFileReferences(text: string): {
  content: string
  attachments?: UIAttachment[]
  modelContent?: string
} {
  const attachments: UIAttachment[] = []
  let remaining = text

  while (true) {
    const match = remaining.match(/^@"([^"]+)"\s*/)
    if (!match?.[1]) break

    attachments.push({
      type: isInlineImagePath(match[1]) ? 'image' : 'file',
      name: getReferenceName(match[1]),
      path: match[1],
    })
    remaining = remaining.slice(match[0].length)
  }

  if (attachments.length === 0) {
    return { content: text }
  }

  return {
    content: remaining.trimStart(),
    attachments,
    modelContent: text,
  }
}

type WorkspaceReferenceHistoryDisplay = {
  content: string
  attachments: UIAttachment[]
}

function parseWorkspaceReferenceLocation(location: string): {
  path: string
  lineStart?: number
  lineEnd?: number
  diffSide?: 'old' | 'new'
} {
  const match = location.match(/^(.*?)(?::(old|new))?:L(\d+)(?:-L(\d+))?$/)
  if (!match?.[1] || !match[3]) return { path: location }

  const lineStart = Number(match[3])
  const lineEnd = Number(match[4] ?? match[3])
  return {
    path: match[1],
    lineStart,
    lineEnd,
    ...(match[2] === 'old' || match[2] === 'new' ? { diffSide: match[2] } : {}),
  }
}

function parseWorkspaceReferenceHistoryPrompt(text: string): WorkspaceReferenceHistoryDisplay | null {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines[0]?.trim() !== 'Referenced workspace context:') return null

  const attachments: UIAttachment[] = []
  let index = 1
  const isLocationHeader = (line: string) => /^@".+":$/.test(line.trim())

  while (index < lines.length) {
    const header = lines[index]?.trim() ?? ''
    const locationMatch = header.match(/^@"(.+)":$/)
    if (!locationMatch?.[1]) break

    const location = parseWorkspaceReferenceLocation(locationMatch[1])
    index += 1

    let note: string | undefined
    if (lines[index]?.trimStart().startsWith('Comment:')) {
      const noteLines = [lines[index]!.trimStart().slice('Comment:'.length).trimStart()]
      index += 1
      while (
        index < lines.length &&
        lines[index]!.trim() !== '' &&
        !/^`{3,}/.test(lines[index]!.trim()) &&
        !isLocationHeader(lines[index]!)
      ) {
        noteLines.push(lines[index]!)
        index += 1
      }
      note = noteLines.join('\n').trim() || undefined
    }

    let quote: string | undefined
    const fenceMatch = lines[index]?.trim().match(/^(`{3,})[^`]*$/)
    if (fenceMatch?.[1]) {
      const fence = fenceMatch[1]
      index += 1
      const quoteLines: string[] = []
      while (index < lines.length && lines[index]?.trim() !== fence) {
        quoteLines.push(lines[index]!)
        index += 1
      }
      if (index >= lines.length) return null
      index += 1
      quote = quoteLines.join('\n').trim() || undefined
    }

    attachments.push({
      type: 'file',
      name: getReferenceName(location.path),
      path: location.path,
      ...(location.lineStart ? { lineStart: location.lineStart } : {}),
      ...(location.lineEnd ? { lineEnd: location.lineEnd } : {}),
      ...(location.diffSide ? { diffSide: location.diffSide } : {}),
      ...(note ? { note } : {}),
      ...(quote ? { quote } : {}),
    })
  }

  if (attachments.length === 0) return null
  while (lines[index]?.trim() === '') index += 1
  return {
    content: lines.slice(index).join('\n').trim(),
    attachments,
  }
}

export function pathsReferToSameFile(left: string | undefined, right: string | undefined): boolean {
  if (!left || !right) return false
  const normalizedLeft = left.replace(/\\/g, '/').replace(/^\.\//, '')
  const normalizedRight = right.replace(/\\/g, '/').replace(/^\.\//, '')
  return (
    normalizedLeft === normalizedRight ||
    normalizedLeft.endsWith(`/${normalizedRight}`) ||
    normalizedRight.endsWith(`/${normalizedLeft}`)
  )
}

type RestoredUserDisplay = {
  sessionReferences?: Array<{ sessionId: string }>
  content: string
  attachments?: UIAttachment[]
  modelContent?: string
}

export function extractRestoredUserDisplay(text: string): RestoredUserDisplay {
  // The Agent Team and Browser Use switches prefix instruction blocks the user never typed.
  const teamRequest = stripAgentTeamRequest(text)
  if (teamRequest.requested) {
    return { ...extractRestoredUserDisplay(teamRequest.content), modelContent: text }
  }
  const browserRequest = stripBrowserUseRequest(text)
  if (browserRequest.requested) {
    return { ...extractRestoredUserDisplay(browserRequest.content), modelContent: text }
  }
  const referenceContext = splitSessionReferenceContext(text)
  if (referenceContext.sessionReferences.length) {
    return { ...extractRestoredUserDisplay(referenceContext.content), sessionReferences: referenceContext.sessionReferences, modelContent: text }
  }
  const leading = extractLeadingFileReferences(text)
  const workspace = parseWorkspaceReferenceHistoryPrompt(leading.content)
  if (!workspace) return leading

  const unmatchedLeading = [...(leading.attachments ?? [])]
  for (const attachment of workspace.attachments) {
    const matchingIndex = unmatchedLeading.findIndex((candidate) =>
      pathsReferToSameFile(candidate.path, attachment.path),
    )
    if (matchingIndex >= 0) unmatchedLeading.splice(matchingIndex, 1)
  }

  const attachments = [...unmatchedLeading, ...workspace.attachments]
  return {
    content: workspace.content,
    attachments: attachments.length > 0 ? attachments : undefined,
    modelContent: text,
  }
}

// ConversationService stores data-only files as `${randomUUID()}-${sanitizedName}`
// and omits successfully inlined images from the replayed text content.
const MATERIALIZED_UPLOAD_NAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-(.+)$/i
const IMAGE_ONLY_REPLAY_FALLBACK = 'Please analyze the attached image.'

function isLikelyInlineImageAttachment(attachment: UIAttachment): boolean {
  if (attachment.type === 'image') return true
  if (attachment.mimeType?.startsWith('image/')) return true
  const candidate = attachment.path ?? attachment.name
  return /\.(png|jpe?g|gif|webp)$/i.test(candidate)
}

function replayAttachmentMatchesCurrent(
  replayAttachment: UIAttachment,
  currentAttachment: UIAttachment,
): boolean {
  if (pathsReferToSameFile(replayAttachment.path, currentAttachment.path)) return true
  if (currentAttachment.path || !replayAttachment.path) return false

  const replayName = getReferenceName(replayAttachment.path)
  const materializedName = replayName.match(MATERIALIZED_UPLOAD_NAME_RE)?.[1]
  if (!materializedName) return false

  const currentName = currentAttachment.name.replace(/[^a-zA-Z0-9._-]/g, '_')
  return Boolean(currentName) && materializedName === currentName
}

function replayAttachmentsMatchCurrent(
  replayAttachments: UIAttachment[],
  currentAttachments: UIAttachment[],
): boolean {
  if (currentAttachments.length === 0) return false

  const unmatchedCurrent = new Set(currentAttachments.map((_, index) => index))
  for (const replayAttachment of replayAttachments) {
    const matchingIndex = currentAttachments.findIndex((currentAttachment, index) =>
      unmatchedCurrent.has(index) && replayAttachmentMatchesCurrent(replayAttachment, currentAttachment),
    )
    if (matchingIndex < 0) return false
    unmatchedCurrent.delete(matchingIndex)
  }

  return [...unmatchedCurrent].every((index) =>
    isLikelyInlineImageAttachment(currentAttachments[index]!),
  )
}

// The server-side replay normalizes whitespace that the optimistic bubble
// keeps verbatim: `readXmlTag` trims <command-args> and
// formatCommandDisplayText re-joins name + args with a single space, so
// `/ego-browser␣␣https://…` replays as `/ego-browser https://…`. HTML
// collapses the extra space anyway, so a literal comparison would append a
// visually identical duplicate bubble. Compare with whitespace runs collapsed.
function collapseWhitespaceRuns(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function replayMatchesCurrentUserMessage(
  message: Extract<UIMessage, { type: 'user_text' }>,
  replayDisplay: RestoredUserDisplay,
  replayModelContent: string,
): boolean {
  const storedModelContent = (message.modelContent ?? message.content).trim()
  // History can hydrate a guide before its delayed replay arrives. It retains
  // the image source/resize notes in modelContent, whereas replay comparison
  // already strips them. Normalize both sides without changing the stored
  // prompt or its attachments.
  const currentModelContent = stripGeneratedImageMetadataLines(storedModelContent) || storedModelContent
  if (currentModelContent === replayModelContent) return true
  if (
    collapseWhitespaceRuns(currentModelContent) === collapseWhitespaceRuns(replayModelContent)
  ) {
    return true
  }

  const currentAttachments = message.attachments ?? []
  if (
    message.content.trim() === '' &&
    replayDisplay.content.trim() === IMAGE_ONLY_REPLAY_FALLBACK &&
    !replayDisplay.attachments?.length &&
    currentAttachments.length > 0 &&
    currentAttachments.every(isLikelyInlineImageAttachment)
  ) {
    return true
  }

  const currentDisplay = extractRestoredUserDisplay(currentModelContent)
  if (
    collapseWhitespaceRuns(currentDisplay.content) !== collapseWhitespaceRuns(replayDisplay.content)
  ) {
    return false
  }

  return replayAttachmentsMatchCurrent(
    replayDisplay.attachments ?? [],
    currentAttachments,
  )
}

export function appendReplayedUserMessage(
  messages: UIMessage[],
  content: string,
  timestamp: number,
  sessionReferences?: Array<{ sessionId: string }>,
  collaboration?: { sourceSessionId: string; messageId?: string },
  scheduledTask?: ScheduledTaskTrigger,
): UIMessage[] {
  if (validScheduledTaskTrigger(scheduledTask)) {
    if (messages.some(message => message.type === 'user_text' && message.scheduledTask?.runId === scheduledTask.runId)) return messages
    return [...messages, { id: `scheduled-run-${scheduledTask.runId}`, type: 'user_text', content, timestamp, scheduledTask }]
  }
  // The replayed text carries server-appended image-metadata lines that the
  // optimistic message never had. Normalize them away (same as the history
  // mapping) so the dedupe below can match the already-rendered message instead
  // of appending the raw prompt — paths and all — as a duplicate bubble.
  const sanitized = stripGeneratedImageMetadataLines(content) || content.trim()
  const parsed = extractRestoredUserDisplay(sanitized)
  const references = normalizeSessionReferences(sessionReferences ?? parsed.sessionReferences)
  const displayContent = parsed.content.trim()
  if (!displayContent && !parsed.attachments?.length) return messages

  const modelContent = parsed.modelContent ?? sanitized
  const currentTurnUserIndex = findCurrentTurnUserMessageIndex(messages, modelContent, parsed)
  if (currentTurnUserIndex >= 0) {
    const optimisticMessage = messages[currentTurnUserIndex]
    if (optimisticMessage?.type === 'user_text' && (optimisticMessage.optimisticQueued || optimisticMessage.awaitingReplay)) {
      const { optimisticQueued: _optimisticQueued, awaitingReplay: _awaitingReplay, ...confirmedMessage } = optimisticMessage
      return [
        ...messages.slice(0, currentTurnUserIndex),
        confirmedMessage,
        ...messages.slice(currentTurnUserIndex + 1),
      ]
    }
    return messages
  }

  return [
    ...messages,
    {
      id: nextId(),
      type: 'user_text',
      content: displayContent,
      ...(references.length ? { sessionReferences: references } : {}),
      ...(collaboration ? { collaboration } : {}),
      ...(parsed.modelContent ? { modelContent: parsed.modelContent } : {}),
      ...(parsed.attachments ? { attachments: parsed.attachments } : {}),
      timestamp,
    },
  ]
}

function appendOptimisticQueuedUserMessage(
  messages: UIMessage[],
  message: QueuedUserMessage,
  timestamp: number,
  id = nextId(),
): UIMessage[] {
  const displayContent = message.displayContent.trim()
  const modelContent = message.content.trim()
  const attachments = mapQueuedDisplayAttachments(message.displayAttachments ?? message.attachments)
  if (!displayContent && !attachments) return messages

  return [
    ...messages,
    {
      id,
      type: 'user_text',
      content: displayContent,
      ...(message.sessionReferences?.length ? { sessionReferences: message.sessionReferences } : {}),
      ...(modelContent && modelContent !== displayContent ? { modelContent } : {}),
      ...(attachments ? { attachments } : {}),
      timestamp,
      optimisticQueued: true,
    },
  ]
}

function mapQueuedDisplayAttachments(attachments?: DisplayAttachmentRef[]): UIAttachment[] | undefined {
  if (!attachments?.length) return undefined
  return attachments.map((attachment) => {
    const previewUrl = attachment.previewUrl ?? (
      attachment.type === 'image' && !attachment.data && attachment.path
        ? getCachedDesktopImagePreview(attachment.path)
        : undefined
    )
    return {
      type: attachment.type,
      name: attachment.name || attachment.path || attachment.mimeType || attachment.type,
      path: attachment.path,
      data: attachment.data,
      ...(previewUrl ? { previewUrl } : {}),
      mimeType: attachment.mimeType,
      isDirectory: attachment.isDirectory,
      lineStart: attachment.lineStart,
      lineEnd: attachment.lineEnd,
      diffSide: attachment.diffSide,
      hunkId: attachment.hunkId,
      note: attachment.note,
      quote: attachment.quote,
      referenceKind: attachment.referenceKind,
      selectionNumber: attachment.selectionNumber,
    }
  })
}

function findCurrentTurnUserMessageIndex(
  messages: UIMessage[],
  modelContent: string,
  replayDisplay: RestoredUserDisplay,
): number {
  // Guides are rendered before the CLI consumes them. The initial prompt's
  // ACK can arrive after several guides, so match outstanding input in send
  // order (including identical prompts), bounded by the current user turn.
  let turnStart = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.type === 'user_text' && !message.optimisticQueued) {
      turnStart = index
      break
    }
  }
  for (let index = turnStart; index < messages.length; index += 1) {
    const message = messages[index]
    if (
      message?.type === 'user_text' &&
      (message.awaitingReplay || message.optimisticQueued) &&
      replayMatchesCurrentUserMessage(message, replayDisplay, modelContent)
    ) return index
  }
  const current = messages[turnStart]
  if (
    current?.type === 'user_text' &&
    replayMatchesCurrentUserMessage(current, replayDisplay, modelContent)
  ) return turnStart
  return -1
}

function replaceQueuedMessageDisplayContent(
  message: QueuedUserMessage,
  nextDisplayContent: string,
): string {
  const currentModelContent = message.content.trim()
  const currentDisplayContent = message.displayContent.trim()
  if (!currentModelContent) return nextDisplayContent
  if (!currentDisplayContent) return `${currentModelContent}\n\n${nextDisplayContent}`
  if (currentModelContent === currentDisplayContent) return nextDisplayContent

  const displaySuffix = `\n\n${currentDisplayContent}`
  if (currentModelContent.endsWith(displaySuffix)) {
    return `${currentModelContent.slice(0, -currentDisplayContent.length)}${nextDisplayContent}`
  }
  if (currentModelContent.endsWith(currentDisplayContent)) {
    return `${currentModelContent.slice(0, -currentDisplayContent.length)}${nextDisplayContent}`
  }
  return `${currentModelContent}\n\n${nextDisplayContent}`
}

/**
 * Reconstruct agentTaskNotifications from history.
 *
 * During a live session, background agents report completion via system_notification
 * events (task_notification). These are NOT persisted in JSONL history. On reload,
 * we reconstruct them by correlating Agent tool_use names with <teammate-message>
 * teammate_ids found in subsequent user messages.
 */
export function reconstructAgentNotifications(messages: MessageEntry[]): Record<string, AgentTaskNotification> {
  const taskNotifications = messages
    .filter((message) => message.type === 'user')
    .map((message) => extractTaskNotification(message.content))
    .filter((notification): notification is AgentTaskNotification => notification !== null)

  // Step 1: Collect Agent tool_use blocks → map agent name to toolUseId
  const agentNameToToolUseId = new Map<string, string>()

  for (const msg of messages) {
    if ((msg.type === 'assistant' || msg.type === 'tool_use') && Array.isArray(msg.content)) {
      for (const block of msg.content as AssistantHistoryBlock[]) {
        if (block.type === 'tool_use' && block.name === 'Agent' && block.id) {
          const input = block.input as Record<string, unknown> | undefined
          const name = input?.name as string | undefined
          // Keep first toolUseId per name (consistent with first-wins for teammateContent)
          if (name && !agentNameToToolUseId.has(name)) agentNameToToolUseId.set(name, block.id)
        }
      }
    }
  }

  if (agentNameToToolUseId.size === 0) {
    return agentNotificationRecordFromList(taskNotifications)
  }

  // Step 2: Extract <teammate-message> content by teammate_id
  // Skip lifecycle messages (shutdown_approved, idle_notification, etc.)
  // which overwrite actual review content if stored later in history
  const teammateContent = new Map<string, string>()
  for (const msg of messages) {
    if (msg.type !== 'user') continue
    const text = typeof msg.content === 'string'
      ? msg.content
      : Array.isArray(msg.content)
        ? (msg.content as Array<{ type?: string; text?: string }>).filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')
        : ''
    if (!text.includes('<teammate-message')) continue
    for (const match of text.matchAll(TEAMMATE_CONTENT_REGEX)) {
      if (match[1] && match[2]) {
        const content = match[2].trim()
        // Skip lifecycle JSON messages (shutdown, idle, terminated notifications)
        if (content.startsWith('{') && content.endsWith('}')) {
          try {
            const parsed = JSON.parse(content) as Record<string, unknown>
            if (typeof parsed.type === 'string' && AGENT_LIFECYCLE_TYPES.has(parsed.type)) continue
          } catch { /* not JSON, keep it */ }
        }
        // Only store the first meaningful content per teammate (avoid overwrite by later lifecycle msgs)
        if (!teammateContent.has(match[1])) {
          teammateContent.set(match[1], content)
        }
      }
    }
  }

  // Step 3: Correlate and build notifications
  const notifications: Record<string, AgentTaskNotification> = {}
  for (const [name, toolUseId] of agentNameToToolUseId) {
    const content = teammateContent.get(name)
    if (content) {
      notifications[toolUseId] = {
        taskId: toolUseId,
        toolUseId,
        status: 'completed',
        summary: content,
      }
    }
  }

  for (const notification of taskNotifications) {
    notifications[notification.toolUseId] = notification
  }

  return notifications
}

export function mapHistoryMessagesToUiMessages(
  messages: MessageEntry[],
  options?: HistoryMappingOptions,
): UIMessage[] {
  const includeTeammateMessages = options?.includeTeammateMessages === true
  const uiMessages: UIMessage[] = []
  let pendingGoalCommand: { name: string; args: string } | null = null

  for (const msg of messages) {
    // A task notification is a system-injected prompt: the background task
    // cards already stand for it. What the assistant does in the turn that
    // answers it (thinking, text, tool calls) is ordinary transcript content
    // and stays visible.
    if (msg.type === 'user' && isTaskNotificationContent(msg.content)) continue
    if (msg.type === 'user') {
      const commandDisplayText = getCommandMetadataDisplayText(msg.content)
      if (commandDisplayText) {
        uiMessages.push({
          id: msg.id || nextId(),
          type: 'user_text',
          content: commandDisplayText,
          ...(msg.id ? { transcriptMessageId: msg.id } : {}),
          timestamp: new Date(msg.timestamp).getTime(),
        })
        continue
      }
      if (shouldHideCommandMetadataContent(msg.content)) {
        continue
      }
    }

    const timestamp = new Date(msg.timestamp).getTime()
    if (
      msg.type === 'system' &&
      msg.content && typeof msg.content === 'object' &&
      (msg.content as { subtype?: unknown }).subtype === 'generation_stopped'
    ) {
      uiMessages.push({
        id: msg.id || nextId(),
        type: 'system',
        content: t('chat.generationStopped'),
        generationStopped: true,
        ...(msg.id ? { transcriptMessageId: msg.id } : {}),
        timestamp,
      })
      continue
    }
    if (
      msg.type === 'system' &&
      msg.content && typeof msg.content === 'object' &&
      (msg.content as { subtype?: unknown }).subtype === 'background_continue'
    ) {
      // The server projects the <task-notification> prompt that opened this
      // turn; its XML never reaches the UI.
      const notifications = (msg.content as { notifications?: unknown }).notifications
      const tasks = (Array.isArray(notifications) ? notifications : []).flatMap((item) => {
        if (!item || typeof item !== 'object') return []
        const { taskId, summary } = item as { taskId?: unknown; summary?: unknown }
        return typeof taskId === 'string' && taskId
          ? [{ taskId, summary: typeof summary === 'string' ? summary : '' }]
          : []
      })
      uiMessages.push(buildBackgroundContinueMessage(tasks, timestamp, msg.id || undefined))
      continue
    }
    if (msg.type === 'system' && typeof msg.content === 'string') {
      if (msg.content.trim() === 'Conversation compacted' || msg.content.trim() === 'Context compacted') {
        const compactMessages = appendOrUpdateTailCompactSummary(
          uiMessages,
          { title: 'Context compacted', phase: 'complete' },
          timestamp,
        )
        uiMessages.splice(0, uiMessages.length, ...compactMessages)
        continue
      }

      const localCommand = parseGoalCommandFromLocalCommand(msg.content)
      if (localCommand) {
        pendingGoalCommand = localCommand
        if (localCommand.name === 'goal') {
          uiMessages.push({
            id: msg.id || nextId(),
            type: 'user_text',
            content: formatVisibleLocalCommand(localCommand),
            timestamp,
          })
        }
        continue
      }

      const localCommandOutput = extractLocalCommandOutputText(msg.content)
      if (localCommandOutput) {
        const goalEvent = parseGoalEventFromLocalCommandOutput(localCommandOutput, pendingGoalCommand)
        pendingGoalCommand = null
        if (goalEvent) {
          uiMessages.push({
            id: msg.id || nextId(),
            type: 'goal_event',
            ...goalEvent,
            timestamp,
          })
        }
        continue
      }
    }
    if (msg.type === 'user' && typeof msg.content === 'string') {
      const localCommandOutput = extractLocalCommandOutputText(msg.content)
      if (localCommandOutput && isCompactLocalCommandOutput(localCommandOutput)) {
        continue
      }

      const compactSummary = extractCompactSummaryContent(msg.content)
      if (compactSummary) {
        const compactMessages = appendOrUpdateTailCompactSummary(
          uiMessages,
          {
            title: 'Context compacted',
            phase: 'complete',
            summary: compactSummary,
          },
          timestamp,
        )
        uiMessages.splice(0, uiMessages.length, ...compactMessages)
        continue
      }

      if (isTeammateMessage(msg.content)) {
        if (!includeTeammateMessages) continue
        const teammateMessages = extractVisibleTeammateMessages(msg.content)
        if (teammateMessages.length === 0) continue
        const sender = teammateMessages[0]!.from
        uiMessages.push({
          id: msg.id || nextId(),
          type: 'user_text',
          content: teammateMessages.map((message) => message.content).join('\n\n'),
          // Preserve envelope occurrences for member-send reconciliation. A
          // mailbox batch is one model prompt but can acknowledge many sends.
          modelContent: msg.content,
          ...(msg.id ? { transcriptMessageId: msg.id } : {}),
          ...(sender ? { teammateFrom: sender } : {}),
          timestamp,
        })
        continue
      }
      const parsed = extractRestoredUserDisplay(msg.content)
      const references = normalizeSessionReferences(msg.sessionReferences ?? parsed.sessionReferences)
      uiMessages.push({
        id: msg.id || nextId(),
        type: 'user_text',
        content: parsed.content,
        ...(references.length ? { sessionReferences: references } : {}),
        ...(msg.collaboration ? { collaboration: msg.collaboration } : {}),
        ...(validScheduledTaskTrigger(msg.scheduledTask) ? { scheduledTask: msg.scheduledTask } : {}),
        ...(msg.id ? { transcriptMessageId: msg.id } : {}),
        ...(parsed.modelContent ? { modelContent: parsed.modelContent } : {}),
        ...(parsed.attachments ? { attachments: parsed.attachments } : {}),
        timestamp,
      })
      continue
    }
    if (msg.type === 'assistant' && (msg.isApiErrorMessage || msg.error)) {
      const message = typeof msg.content === 'string'
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.flatMap((block: unknown) => {
              if (!block || typeof block !== 'object') return []
              const value = block as { type?: unknown; text?: unknown }
              return value.type === 'text' && typeof value.text === 'string' ? [value.text] : []
            }).join('\n')
          : ''
      if (message.trim()) {
        uiMessages.push({
          id: msg.id || nextId(), type: 'error', message,
          code: msg.error || 'API_ERROR',
          ...(msg.id ? { transcriptMessageId: msg.id } : {}),
          ...(msg.businessErrorCode ? { businessErrorCode: msg.businessErrorCode } : {}),
          timestamp,
        })
      }
      continue
    }
    if (msg.type === 'assistant' && typeof msg.content === 'string') {
      if (!msg.content.trim()) continue
      uiMessages.push({
        id: msg.id || nextId(),
        type: 'assistant_text',
        content: msg.content,
        ...(msg.id ? { transcriptMessageId: msg.id } : {}),
        timestamp,
        model: msg.model,
      })
      continue
    }
    if ((msg.type === 'assistant' || msg.type === 'tool_use') && Array.isArray(msg.content)) {
      for (const [blockIndex, block] of (msg.content as AssistantHistoryBlock[]).entries()) {
        if (block.type === 'thinking' && block.thinking) pushAssistantHistoryThinking(uiMessages, `${msg.id}-block-${blockIndex}`, block.thinking, timestamp)
        else if (block.type === 'text' && block.text) {
          pushAssistantHistoryText(
            uiMessages,
            block.text,
            timestamp,
            msg.model,
            msg.id || undefined,
            msg.id ? `${msg.id}-block-${blockIndex}` : undefined,
          )
        }
        else if (block.type === 'tool_use') uiMessages.push({ id: `${msg.id}-block-${blockIndex}`, type: 'tool_use', toolName: block.name ?? 'unknown', toolUseId: block.id ?? '', originalToolUseId: block.original_tool_use_id, input: block.input, timestamp, parentToolUseId: msg.parentToolUseId })
      }
      continue
    }
    if ((msg.type === 'user' || msg.type === 'tool_result') && Array.isArray(msg.content)) {
      const visibleTextParts: string[] = []
      const modelTextParts: string[] = []
      const attachments: UIAttachment[] = []
      const imageSourcePaths: string[] = []
      let teammateSender: string | undefined
      const userBlocks = msg.content as UserHistoryBlock[]
      const hasImageBlock = userBlocks.some((block) => block.type === 'image')
      const toolResultCount = userBlocks.filter((block) => block.type === 'tool_result').length
      const hasAskQuestionToolResult = toolResultCount === 1 && userBlocks.some((block) =>
        block.type === 'tool_result' &&
        isStructuredAskUserQuestionResult(normalizeHistoryToolResultContent(block.content, msg.toolUseResult)),
      )
      const entryDurationMs =
        toolResultCount === 1 &&
        typeof msg.durationMs === 'number' &&
        Number.isFinite(msg.durationMs) &&
        msg.durationMs >= 0
          ? msg.durationMs
          : undefined
      for (const [blockIndex, block] of userBlocks.entries()) {
        if (block.type === 'text' && block.text && isTeammateMessage(block.text)) {
          modelTextParts.push(block.text)
          if (!includeTeammateMessages) continue
          const teammateMessages = extractVisibleTeammateMessages(block.text)
          teammateSender ??= teammateMessages.find((message) => message.from)?.from
          visibleTextParts.push(...teammateMessages.map((message) => message.content))
        } else if (block.type === 'text' && block.text) {
          modelTextParts.push(block.text)
          const canCarryImageMetadata = hasImageBlock || hasAskQuestionToolResult
          const imageSourcePath = canCarryImageMetadata ? extractImageMetadataSourcePath(block.text) : undefined
          if (imageSourcePath) {
            imageSourcePaths.push(imageSourcePath)
          }
          if (!canCarryImageMetadata || !isGeneratedImageMetadataText(block.text)) {
            visibleTextParts.push(block.text)
          }
        }
        else if (block.type === 'image') attachments.push(normalizeHistoryImageAttachment(block))
        else if (block.type === 'file') attachments.push({ type: 'file', name: block.name || 'file' })
        else if (block.type === 'tool_result') uiMessages.push({
          id: `${msg.id}-block-${blockIndex}`,
          type: 'tool_result',
          toolUseId: block.tool_use_id ?? '',
          originalToolUseId: block.original_tool_use_id,
          content: normalizeHistoryToolResultContent(block.content, msg.toolUseResult),
          isError: !!block.is_error,
          timestamp,
          parentToolUseId: msg.parentToolUseId,
          ...(entryDurationMs !== undefined ? { durationMs: entryDurationMs } : {}),
        })
      }
      applyImageMetadataSourcePaths(attachments, imageSourcePaths)
      if (hasAskQuestionToolResult && imageSourcePaths.length > attachments.length) {
        for (let i = attachments.length; i < imageSourcePaths.length; i++) {
          const sourcePath = imageSourcePaths[i]!
          attachments.push({
            type: 'image',
            name: getReferenceName(sourcePath),
            path: sourcePath,
          })
        }
      }
      let consumedAskQuestionAttachments = false
      if (toolResultCount === 1 && visibleTextParts.length === 0 && attachments.length > 0) {
        const lastMessage = uiMessages[uiMessages.length - 1]
        if (lastMessage?.type === 'tool_result' && isStructuredAskUserQuestionResult(lastMessage.content)) {
          lastMessage.content = {
            ...lastMessage.content,
            attachments,
          }
          consumedAskQuestionAttachments = true
        }
      }
      if (!consumedAskQuestionAttachments && (visibleTextParts.length > 0 || attachments.length > 0)) {
        const visibleText = visibleTextParts.join('\n')
        const modelText = modelTextParts.join('\n')
        const visualSelectionDisplay =
          msg.type === 'user' && hasImageBlock
            ? parseVisualSelectionHistoryPrompt(modelText)
            : null
        if (visualSelectionDisplay) {
          applyVisualSelectionHistoryDisplay(attachments, visualSelectionDisplay)
        }
        const parsed = extractRestoredUserDisplay(visibleText)
        const references = normalizeSessionReferences(msg.sessionReferences ?? parsed.sessionReferences)
        const userContent = visualSelectionDisplay
          ? visualSelectionDisplay.batch
            ? t('browser.selection.batchMessage', { count: visualSelectionDisplay.items.length })
            : ''
          : parsed.content
        const modelContent = visualSelectionDisplay || modelText !== visibleText ? modelText : parsed.modelContent
        const allAttachments = [...(parsed.attachments ?? []), ...attachments]
        uiMessages.push({
          id: msg.id || nextId(),
          type: 'user_text',
          content: userContent,
          ...(validScheduledTaskTrigger(msg.scheduledTask) ? { scheduledTask: msg.scheduledTask } : {}),
          ...(references.length ? { sessionReferences: references } : {}),
          ...(msg.id ? { transcriptMessageId: msg.id } : {}),
          ...(modelContent ? { modelContent } : {}),
          ...(teammateSender ? { teammateFrom: teammateSender } : {}),
          attachments: allAttachments.length > 0 ? allAttachments : undefined,
          timestamp,
        })
      }
    }
    if (msg.type === 'system' && msg.content && typeof msg.content === 'object') {
      const subtype = (msg.content as { subtype?: unknown }).subtype
      if (subtype === 'memory_saved') {
        const files = normalizeMemoryEventFiles(msg.content)
        if (files.length > 0) {
          uiMessages.push({
            id: msg.id || nextId(),
            type: 'memory_event',
            event: 'saved',
            files,
            message: typeof (msg.content as { message?: unknown }).message === 'string'
              ? (msg.content as { message: string }).message
              : undefined,
            teamCount: normalizeMemoryTeamCount(msg.content),
            timestamp,
          })
        }
      }
    }
  }
  return uiMessages
}

function extractLastTodoWriteFromHistory(messages: MessageEntry[]): Array<{ content: string; status: string; activeForm?: string }> | null {
  let foundIndex = -1
  let todos: Array<{ content: string; status: string; activeForm?: string }> | null = null
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.parentToolUseId) continue
    if ((msg.type === 'assistant' || msg.type === 'tool_use') && Array.isArray(msg.content)) {
      const blocks = msg.content as AssistantHistoryBlock[]
      for (let j = blocks.length - 1; j >= 0; j--) {
        const block = blocks[j]!
        if (block.type === 'tool_use' && block.name === 'TodoWrite') {
          const input = block.input as { todos?: unknown } | undefined
          if (input && Array.isArray(input.todos)) {
            todos = input.todos as Array<{ content: string; status: string; activeForm?: string }>
            foundIndex = i
            break
          }
        }
      }
      if (todos) break
    }
  }
  if (!todos) return null
  const allDone = todos.every((t) => t.status === 'completed')
  if (allDone) {
    for (let i = foundIndex + 1; i < messages.length; i++) {
      if (messages[i]!.type === 'user' && !messages[i]!.parentToolUseId && messages[i]!.content) return null
    }
  }
  return todos
}

const TASK_RELATED_TOOL_NAMES = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskGet', 'TaskList'])

function hasUserMessagesAfterTaskCompletion(messages: MessageEntry[]): boolean {
  let lastTaskIndex = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!
    if (msg.parentToolUseId) continue
    if ((msg.type === 'assistant' || msg.type === 'tool_use') && Array.isArray(msg.content)) {
      const blocks = msg.content as AssistantHistoryBlock[]
      if (blocks.some((b) => b.type === 'tool_use' && TASK_RELATED_TOOL_NAMES.has(b.name ?? ''))) { lastTaskIndex = i; break }
    }
  }
  if (lastTaskIndex < 0) return false
  for (let i = lastTaskIndex + 1; i < messages.length; i++) {
    if (messages[i]!.type === 'user' && !messages[i]!.parentToolUseId) return true
  }
  return false
}
