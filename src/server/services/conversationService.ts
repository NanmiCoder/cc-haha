import { sanitizeRetryDiagnosticText } from '../../services/api/errorUtils.js'
import { closeSideChatsForParent, getSideChat, isSideChatId, SIDE_CHAT_BOUNDARY, THEME_DIY_PARENT_SENTINEL } from './sideChatRegistry.js'
import { migrationMaintenance, waitForMigrationExit } from '../migrationMaintenance.js'
import { powerActivityClock } from './powerActivityClock.js'
import { SDKPromptSuggestionActivityMessageSchema } from '../../entrypoints/sdk/coreSchemas.js'
/**
 * ConversationService — CLI subprocess manager
 *
 * Each desktop session owns one CLI subprocess. The subprocess talks back to
 * the desktop server over the SDK WebSocket bridge, while the desktop UI talks
 * to the server over its own client WebSocket.
 */

import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { ProviderService } from './providerService.js'
import { SettingsService } from './settingsService.js'
import type { SessionRuntimeSelection } from '../../shared/sessionDelegation.js'
import type { TeamRuntimePauseCause } from '../../shared/teamRuntimeControl.js'
import {
  OPENAI_CODEX_OAUTH_FILE_ENV_KEY,
  OPENAI_OAUTH_PROVIDER_ENV_KEY,
  isOpenAIOfficialProviderId,
} from './openaiOfficialProvider.js'
import {
  GROK_MODEL_CATALOG_ENV_KEY,
  GROK_OAUTH_FILE_ENV_KEY,
  GROK_OAUTH_PROVIDER_ENV_KEY,
  isGrokOfficialProviderId,
} from './grokOfficialProvider.js'
import {
  DEEPSEEK_OAUTH_FILE_ENV_KEY,
  DEEPSEEK_OAUTH_PROVIDER_ENV_KEY,
} from './deepseekAccountProvider.js'
import {
  OPENAI_CODEX_REASONING_EFFORT_ENV_KEY,
  isOpenAIReasoningEffort,
} from '../../services/openaiAuth/models.js'
import {
  IMAGE_GENERATION_API_KEY_ENV_KEY,
  IMAGE_GENERATION_BASE_URL_ENV_KEY,
  IMAGE_GENERATION_MODEL_ENV_KEY,
  IMAGE_GENERATION_PROVIDER_ID_ENV_KEY,
  IMAGE_GENERATION_PROVIDER_KIND_ENV_KEY,
} from '../../services/imageGeneration/config.js'
import { sessionService, type MessageEntry, type SessionLaunchInfo } from './sessionService.js'
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  ANTIGRAVITY_PROVIDER_ID,
  AntigravityError,
  getAntigravityAuthEpoch,
  isAntigravitySupportedPermissionMode,
  openAntigravityAcp,
  readLocalAntigravityAuthSnapshot,
  terminateAntigravityAcpSubprocess,
  type AntigravityAccountInfo,
  type AntigravitySlashCommand,
} from './antigravityAcp.js'
import {
  AntigravityConversation,
  type AntigravityTurnFinishedInfo,
} from './antigravityConversation.js'
import { antigravityAuxSessionManager } from './antigravityAuxSession.js'
import {
  ANTIGRAVITY_FORK_SYSTEM_PROMPT_APPEND,
  ANTIGRAVITY_SIDE_CHAT_SYSTEM_PROMPT_APPEND,
  loadAntigravityForkSeedContext,
} from './antigravityForkContext.js'
import {
  createAntigravityBrowserUseBridge,
  type AntigravityBrowserUseBridge,
} from './antigravityBrowserUseBridge.js'
import {
  createAntigravityComputerUseBridge,
  type AntigravityComputerUseBridge,
} from './antigravityComputerUseBridge.js'
import {
  buildInlineSessionReferenceFallbackContext,
  createAntigravitySessionReferenceBridge,
  type AntigravitySessionReferenceBridge,
} from './antigravitySessionReferenceBridge.js'
import {
  createAntigravityThemeDiyBridge,
  type AntigravityThemeDiyBridge,
} from './antigravityThemeDiyBridge.js'
import { isBrowserUseEnabled } from '../../services/browserUse/config.js'
import { isComputerUseEnabledForDispatch } from '../../utils/computerUse/skillGate.js'
import { sessionMessageUuid } from '../../utils/sessionMessageInbox.js'
import {
  beginAntigravitySwarmPause,
  completeAntigravitySwarmPause,
  hasAntigravitySwarmOnDiskSync,
  readAntigravitySwarmBoardMaxSeq,
  registerAntigravitySwarmResumeHandler,
  registerAntigravitySwarmRuntimeProbe,
  registerAntigravitySwarmSteerHandler,
  rememberAntigravitySwarmSessionMapping,
  type AntigravitySwarmResumePayload,
  type AntigravitySwarmSteerPayload,
  type AntigravitySwarmSteerResult,
} from './antigravitySwarmAdapter.js'
import { diagnosticsService } from './diagnosticsService.js'
import {
  cleanupDesktopWorktree,
  isMaterializedWorktreeLaunch,
  prepareSessionWorkspace,
  shouldCreateWorktreeForSessionLaunch,
  type PreparedSessionWorkspace,
} from './repositoryLaunchService.js'
import type { PersistedWorktreeSession } from '../../types/logs.js'
import {
  buildClaudeCliArgs,
  resolveClaudeCliLauncher,
} from '../../utils/desktopBundledCli.js'
import {
  ASK_USER_QUESTION_CLARIFY_MESSAGE,
  ASK_USER_QUESTION_CLARIFY_WITH_QUESTIONS_PREFIX,
  PLAN_REJECTION_MESSAGE,
  PLAN_REJECTION_WITH_REASON_PREFIX,
  REJECT_MESSAGE,
  REJECT_MESSAGE_WITH_REASON_PREFIX,
} from '../../constants/messages.js'
import { getClaudeConfigHomeDir } from '../../utils/envUtils.js'
import { resolveRelocatedAttachmentPath } from '../../utils/storageRelocations.js'
import { findCanonicalGitRoot } from '../../utils/git.js'
import { sanitizePath } from '../../utils/path.js'
import { getProcessEnvWithTerminalShellEnvironment } from '../../utils/terminalShellEnvironment.js'
import { attributionHeaderEnvForModel } from './attributionHeaderPolicy.js'
import {
  buildNetworkEnvironment,
  loadNetworkSettings,
  resolveStreamMaxDurationMs,
  resolveStreamToolInputDurationMs,
  SYSTEM_PROXY_URL_ENV,
  type NetworkSettings,
  resolveProviderNetworkSettings,} from './networkSettings.js'
import { readTraceCaptureSettings, traceCaptureService } from './traceCaptureService.js'
import {
  killWindowsProcessTree,
  type WindowsTaskkillSpawn,
} from '../../utils/windowsProcessTree.js'
import { logError } from '../../utils/log.js'
import { normalizeAutoQuestionSettings } from '../../shared/autoQuestionSettings.js'
import { decideAutoQuestionAnswers, type AutoQuestion } from './autoQuestionDecisionService.js'
import {
  createImageMetadataText,
  maybeResizeAndDownsampleImageBuffer,
} from '../../utils/imageResizer.js'

const MAX_CAPTURED_PROCESS_LINES = 80
const MAX_CAPTURED_SDK_MESSAGES = 40
const MAX_CAPTURED_SDK_SUMMARY = 20
export const MAX_CAPTURED_SDK_MESSAGE_BYTES = 64 * 1024
export const MAX_CAPTURED_SDK_TOTAL_BYTES = 512 * 1024
const MAX_CAPTURED_SDK_DIAGNOSTIC_TEXT_BYTES = 4 * 1024
const CONTROL_READY_POLL_MS = 50
/**
 * Short window after an unexpected SDK WebSocket disconnect to let a crashing
 * CLI subprocess resolve `proc.exited` and drain stderr before falling back to
 * a transport-disconnect rejection for in-flight control requests.
 */
const SDK_DISCONNECT_EXIT_GRACE_MS = 150
/**
 * 记住多少条已处理的 SDK 消息 uuid，用来挡掉 CLI 重连时的重放。
 * CLI 侧重放缓冲是 DEFAULT_MAX_BUFFER_SIZE = 1000 条
 * （src/cli/transports/WebSocketTransport.ts），这里留一倍余量，
 * 保证整个缓冲区被重放时每一条都还认得出来。
 */
const MAX_SEEN_SDK_MESSAGE_UUIDS = 2_000
const AUTO_MEMORY_DIRNAME = 'memory'
export const DESKTOP_CLI_GRACEFUL_SHUTDOWN_TIMEOUT_MS = 6_000

/**
 * Severity for a CLI subprocess exit, by exit code.
 *
 * Reaching handleProcessExit already means the process left outside the clean
 * stop path, but the exit code still tells crash from teardown:
 *  - 0            clean exit
 *  - null         terminated by a signal with no numeric code
 *  - 143 (SIGTERM), 137 (SIGKILL): killed — shutdown / user stop / OS reclaim
 * None of these are a crash the user needs flagged in red. Any other non-zero
 * code is a genuine "it died mid-chat" failure and stays an error.
 */
export function cliExitSeverity(code: number | null): 'info' | 'error' {
  if (code === 0 || code === null || code === 143 || code === 137) return 'info'
  return 'error'
}

/**
 * Builds the denial text the CLI hands to the model as tool_result content.
 *
 * The model reads this verbatim, so it has to carry the instruction the desktop
 * UI can't: a plain tool denial means "stop and wait for me", a rejected plan
 * means "keep planning", and a question the user wants to talk over means "ask
 * them what needs clarifying". Both plan renderers (the CLI's
 * renderToolUseRejectedMessage, the desktop's extractPlanPreview) read the plan
 * from the tool input, so nothing here needs to echo the plan back.
 */
export function buildDenyMessage(
  toolName: string | undefined,
  denyMessage: string | undefined,
): string {
  const feedback = denyMessage?.trim()
  if (toolName === 'ExitPlanMode') {
    return feedback
      ? `${PLAN_REJECTION_WITH_REASON_PREFIX}${feedback}`
      : PLAN_REJECTION_MESSAGE
  }
  // "Chat about this" is a denial only in transport terms — the user wants to
  // keep talking, not to stop the turn. REJECT_MESSAGE's "STOP and wait" would
  // contradict that and leave them staring at a silent turn.
  if (toolName === 'AskUserQuestion') {
    return feedback
      ? `${ASK_USER_QUESTION_CLARIFY_WITH_QUESTIONS_PREFIX}${feedback}`
      : ASK_USER_QUESTION_CLARIFY_MESSAGE
  }
  return feedback
    ? `${REJECT_MESSAGE_WITH_REASON_PREFIX}${feedback}`
    : REJECT_MESSAGE
}

export function buildConversationCliSpawnOptions(
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  return {
    cwd,
    env,
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    windowsHide: true,
  } as const
}

type AttachmentRef = {
  type: 'file' | 'image'
  name?: string
  path?: string
  data?: string
  mimeType?: string
  isDirectory?: boolean
}

type UserContentBlock = Record<string, unknown>

type SendMessageOptions = {
  canSend?: () => boolean
  messageUuid?: string
  onCommitted?: () => void
  /**
   * Server-generated input the user did not type (team runtime notices). The
   * CLI then does not treat the turn as user-started, so it skips per-turn
   * extras such as next-prompt suggestions.
   */
  synthetic?: boolean
}

type HandleSdkPayloadOptions = {
  canAcceptPermissionRequest?: (message: any) => boolean
}

type MaterializedAttachments = {
  pathPrefix: string
  imageBlocks: UserContentBlock[]
  imageMetadataTexts: string[]
}

type SessionOutputCallback = (msg: any) => void

type TrackedPermissionRequest = {
  toolName: string
  agentId?: string
  toolUseId?: string
  description?: string
  displayName?: string
  antigravityToolName?: string
  subagentName?: string
  supportsAllowAlways?: boolean
  allowAlwaysLabel?: string
  input: Record<string, unknown>
  permissionSuggestions?: unknown[]
  autoAnswerTimer?: ReturnType<typeof setTimeout>
  autoAnswerAbortController?: AbortController
  autoAnswerCancelled?: boolean
  autoAnswerCreatedAt?: number
  autoAnswerDeadline?: number | null
  autoAnswerGeneration?: number
}

function stripAutomaticQuestionMarker(input: Record<string, unknown>): Record<string, unknown> {
  const metadata = input.metadata
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return input
  const { autoAnswered: _untrusted, ...rest } = metadata as Record<string, unknown>
  return { ...input, metadata: rest }
}

function parseAutoQuestions(input: Record<string, unknown>): AutoQuestion[] | null {
  if (!Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 4) return null
  const questions: AutoQuestion[] = []
  const seenQuestions = new Set<string>()
  for (const value of input.questions) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null
    const question = value as Record<string, unknown>
    if (typeof question.question !== 'string' || !question.question.trim() ||
      seenQuestions.has(question.question) || !Array.isArray(question.options) ||
      question.options.length < 2 || question.options.length > 4) return null
    seenQuestions.add(question.question)
    const options: AutoQuestion['options'] = []
    const seenLabels = new Set<string>()
    for (const item of question.options) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return null
      const option = item as Record<string, unknown>
      if (typeof option.label !== 'string' || !option.label.trim() || seenLabels.has(option.label)) return null
      seenLabels.add(option.label)
      options.push({ label: option.label, ...(typeof option.description === 'string' ? { description: option.description } : {}) })
    }
    questions.push({
      question: question.question,
      options,
      multiSelect: question.multiSelect === true,
    })
  }
  return questions
}

function autoQuestionConversationText(messages: MessageEntry[], includeSidechain = false): string {
  const parts = messages.flatMap((message) => {
    if ((message.type !== 'user' && message.type !== 'assistant') ||
      (!includeSidechain && (message.isSidechain || message.parentToolUseId))) return []
    if (typeof message.content === 'string') return [`${message.type}: ${message.content}`]
    if (!Array.isArray(message.content)) return []
    const text = message.content.flatMap((block) =>
      block && typeof block === 'object' &&
      'type' in block && block.type === 'text' &&
      'text' in block && typeof block.text === 'string' ? [block.text] : [],
    ).join('\n')
    return text ? [`${message.type}: ${text}`] : []
  })
  return parts.join('\n').slice(-4_000)
}

function networkRoutingFingerprint(
  settings: NetworkSettings,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return JSON.stringify({
    timeoutMs: settings.aiRequestTimeoutMs,
    proxyMode: settings.proxy.mode,
    manualProxyUrl: settings.proxy.mode === 'manual' ? settings.proxy.url.trim() : '',
    systemProxyUrl:
      settings.proxy.mode === 'system'
        ? env[SYSTEM_PROXY_URL_ENV]?.trim() || ''
        : '',
    noProxy: env.no_proxy || env.NO_PROXY || '',
  })
}

type SessionProcess = {
  /** A terminating process cannot accept a late permission or user turn. */
  controlRevoked?: boolean
  startedAt?: number
  sdkConnectedAt?: number | null
  lastSdkDisconnect?: { at: number; code?: number; reason?: string } | null
  exitCode?: number | null
  exitHandled?: Promise<void>
  lastControlFailure?: ControlFailureDiagnostics
  runtimeSelection?: SessionRuntimeSelection
  proc: ReturnType<typeof Bun.spawn>
  antigravity?: AntigravityConversation
  antigravityBridge?: AntigravityComputerUseBridge | null
  antigravityBrowserUseBridge?: AntigravityBrowserUseBridge | null
  antigravitySessionReferenceBridge?: AntigravitySessionReferenceBridge | null
  antigravityThemeDiyBridge?: AntigravityThemeDiyBridge | null
  antigravityHistoryDraining?: boolean
  antigravitySwarmPausePending?: boolean
  antigravityConfigUpdateDepth?: number
  antigravityLastTurnUserStarted?: boolean
  antigravitySuggestionAbort?: AbortController
  antigravitySuggestionEpoch?: number
  outputCallbacks: SessionOutputCallback[]
  workDir: string
  permissionMode: string
  /** Last permission mode persisted via `recordSessionPermissionMode`, kept separate from live ACP updates so disconnected broadcasts still flush to disk. */
  persistedPermissionMode?: string
  teamWorker?: TeamWorkerStart
  providerId?: string | null
  claudeFastModeEligible?: boolean
  providerConfigFingerprint?: string
  providerAuth?: { baseUrl: string; apiKey: string; authToken: string }
  networkRoutingFingerprint: string
  networkDerivedFirstTokenTimeout: boolean
  networkDerivedStreamMaxDuration: boolean
  networkDerivedToolInputDuration: boolean
  sdkToken: string
  sdkSocket: { send(data: string): void } | null
  sdkAttached: Promise<void>
  resolveSdkAttached: (() => void) | null
  pendingOutbound: string[]
  startupPending: boolean
  startupExitCode: number | null
  stdoutLines: string[]
  stderrLines: string[]
  outputDrain: Promise<void>
  /**
   * UUID 的 SDK 消息一旦处理过就记在这里，用于挡掉 CLI 重连时的整轮重放。
   * 详见 handleSdkPayload 里的说明。插入顺序即淘汰顺序（Set 保序）。
   */
  seenSdkMessageUuids: Set<string>
  sdkMessages: any[]
  sdkMessageBytes?: number
  initMessage: any | null
  usesOfficialOAuth: boolean
  officialOAuthToken: string | null
  officialOAuthRefreshPromise?: Promise<void>
  pendingPermissionRequests: Map<string, TrackedPermissionRequest>
  autoResolvedRequestIds?: Set<string>
  pendingControlRequests: Map<string, (reason: Error) => void>
  /** Last value sent with `set_prompt_suggestions`; the CLI starts disabled. */
  promptSuggestionsEnabled?: boolean
  promptSuggestionGenerations?: Set<string>
  promptSuggestionExited?: boolean
}

export type ControlFailureDiagnostics = {
  subtype: string
  phase: 'wait_channel_ready' | 'before_send' | 'send' | 'wait_response' | 'sdk_disconnected'
  channelWaitMs: number
  responseWaitMs?: number
  sdkConnected: boolean
  sdkConnectedAt: number | null
  lastSdkDisconnect: { at: number; code?: number; reason?: string } | null
}

export type SessionFailureDiagnostics = {
  capturedOutput: string
  stdoutLineCount: number
  stderrLineCount: number
  exitCode: number | null
  pid: number | null
  sdkConnected: boolean
  sdkConnectedAt: number | null
  sdkConnectElapsedMs: number | null
  lastSdkDisconnect: { at: number; code?: number; reason?: string } | null
  controlFailure: ControlFailureDiagnostics | null
  sdkMessages: unknown[]
}

export type StopSessionFailureDiagnostic = {
  eventType: string
  summary: string
  details?: Record<string, unknown>
  onCaptured?: (snapshot: SessionFailureDiagnostics) => void
}

export type PendingPermissionRequest = {
  requestId: string
  agentId?: string
  toolName: string
  toolUseId?: string
  input: Record<string, unknown>
  description?: string
  displayName?: string
  antigravityToolName?: string
  subagentName?: string
  supportsAllowAlways?: boolean
  allowAlwaysLabel?: string
  autoAnswerDeadline?: number | null
}

export type TeamWorkerStart = {
  parentSessionId: string
  teamName: string
  memberId: string
  name: string
  systemPrompt: string
  tools?: string[]
  agentDefinition?: Record<string, unknown>
  /**
   * Restart a worker whose process stopped by resuming its own transcript.
   * A worker never inherits the parent's launch metadata, so resume is opt-in.
   */
  resume?: boolean
}

/**
 * Hooks for the server-owned Agent Teams runtime. Workers are independent
 * processes, so the lead's process lifecycle must not decide their fate on its
 * own: a lead restart keeps them, and Stop lets the runtime pause them first.
 */
export type TeamRuntimeInterruptResult = {
  paused: boolean
  /** Member sessions this interruption must leave running (an authorized resume). */
  preservedSessionIds?: ReadonlySet<string>
}

export type TeamRuntimeListener = {
  /** Synchronously before Stop kills a lead's workers; true when it paused a running team. */
  leadInterrupted?: (parentSessionId: string, cause: TeamRuntimePauseCause) => boolean | void | TeamRuntimeInterruptResult
  /** After any CLI session finished starting. */
  sessionStarted?: (sessionId: string, info: { isTeamWorker: boolean }) => void
}

export type SessionStartOptions = {
  teamWorker?: TeamWorkerStart
  permissionMode?: string
  model?: string
  effort?: string
  openAIFastMode?: boolean
  thinking?: 'enabled' | 'adaptive' | 'disabled'
  providerId?: string | null
  resumeInterruptedTurn?: boolean
}

export class ConversationStartupError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'WORKDIR_INVALID'
      | 'CLI_AUTH_REQUIRED'
      | 'CLI_SESSION_CONFLICT'
      | 'CLI_START_FAILED'
      | 'CLI_SPAWN_FAILED'
      | 'SESSION_DELETED',
    readonly retryable = false,
  ) {
    super(message)
    this.name = 'ConversationStartupError'
  }
}

/**
 * How a CLI's process tree is stopped. Production uses the real platform,
 * environment and Bun.spawn; tests inject them.
 */
export type ConversationServiceProcessDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  spawnTaskkill?: WindowsTaskkillSpawn
}

export class ConversationService {
  private sessionStopPromises = new Map<string, Promise<void>>()
  private sessions = new Map<string, SessionProcess>()
  private readonly teamWorkerPermissionOrigins = new WeakMap<object, { sessionId: string; process: SessionProcess }>()
  private teamStopOperations = new Map<string, Promise<void>>()
  private teamRuntimeListeners = new Set<TeamRuntimeListener>()
  private slashCommandsListeners = new Set<(sessionId: string, commands: AntigravitySlashCommand[]) => void>()
  private runtimeConfigListeners = new Set<(sessionId: string, selection: SessionRuntimeSelection) => void>()
  private sessionTitleListeners = new Set<(sessionId: string, title: string) => void>()
  private deletedSessions = new Set<string>()
  private providerService = new ProviderService()
  private pendingPermissionModeChanges = new Map<string, Map<string, number>>()
  private promptSuggestionClientSessions = new Set<string>()
  private promptSuggestionsSettingEnabled = false
  // Retired runtimes keep ownership until their actual process exits.
  private promptSuggestionWorkOwners = new Set<SessionProcess>()
  private readonly processDeps: ConversationServiceProcessDeps

  constructor(processDeps: ConversationServiceProcessDeps = {}) {
    this.processDeps = processDeps
  }

  private clearAutoAnswerWait(request: TrackedPermissionRequest | undefined): void {
    if (request?.autoAnswerTimer) clearTimeout(request.autoAnswerTimer)
    request?.autoAnswerAbortController?.abort()
  }

  private clearSessionAutoAnswerWaits(session: SessionProcess): void {
    for (const request of session.pendingPermissionRequests.values()) {
      this.clearAutoAnswerWait(request)
    }
  }

  cancelAutoQuestionAnswer(sessionId: string, requestId: string): void {
    // A team member's question reaches the desktop through its lead's session,
    // so the user's activity arrives there too; it belongs to the member.
    const child = [...this.sessions.entries()].find(([, entry]) => entry.teamWorker?.parentSessionId === sessionId && entry.pendingPermissionRequests.has(requestId))
    if (child) return this.cancelAutoQuestionAnswer(child[0], requestId)
    const session = this.sessions.get(sessionId)
    const request = session?.pendingPermissionRequests.get(requestId)
    if (request?.toolName !== 'AskUserQuestion' || request.autoAnswerCancelled) return
    this.clearAutoAnswerWait(request)
    request.autoAnswerTimer = undefined
    request.autoAnswerAbortController = undefined
    console.info(`[ConversationService] Automatic answer cancelled by user activity: session=${sessionId} request=${requestId}`)
    request.autoAnswerCancelled = true
    request.autoAnswerGeneration = (request.autoAnswerGeneration ?? 0) + 1
    const hadActiveDeadline = typeof request.autoAnswerDeadline === 'number'
    request.autoAnswerDeadline = null
    if (session && hadActiveDeadline) this.publishAutoQuestionDeadline(sessionId, session, requestId, request)
  }

  private publishAutoQuestionDeadline(sessionId: string, session: SessionProcess, requestId: string, request: TrackedPermissionRequest): void {
    const message = {
      type: 'control_request', request_id: requestId,
      request: {
        subtype: 'can_use_tool', tool_name: request.toolName, tool_use_id: request.toolUseId,
        input: request.input, description: request.description, display_name: request.displayName,
        ...(request.antigravityToolName ? { antigravity_tool_name: request.antigravityToolName } : {}),
        ...(request.subagentName ? { subagent_name: request.subagentName } : {}),
        ...(request.supportsAllowAlways !== undefined ? { supports_allow_always: request.supportsAllowAlways } : {}),
        ...(request.allowAlwaysLabel ? { allow_always_label: request.allowAlwaysLabel } : {}),
        auto_answer_deadline: request.autoAnswerDeadline ?? null,
      },
    }
    this.notifyOutputCallbacks(sessionId, session.outputCallbacks, message)
    this.forwardTeamWorkerPermission(sessionId, session, message)
  }

  private forwardTeamWorkerPermission(
    sessionId: string,
    session: SessionProcess,
    message: { request: object },
  ): void {
    if (!session.teamWorker) return
    const { parentSessionId, name, teamName } = session.teamWorker
    const parent = this.sessions.get(parentSessionId)
    if (!parent) return
    const forwarded = {
      ...message,
      request: { ...message.request, agent_id: `${name}@${teamName}`, display_name: name },
    }
    this.teamWorkerPermissionOrigins.set(forwarded, { sessionId, process: session })
    this.notifyOutputCallbacks(parentSessionId, parent.outputCallbacks, forwarded)
  }

  /** Match the exact forwarded frame and its currently authorized worker process. */
  isLiveTeamWorkerPermission(parentSessionId: string, message: { request_id?: unknown }): boolean {
    const origin = this.teamWorkerPermissionOrigins.get(message)
    return origin !== undefined && this.sessions.get(origin.sessionId) === origin.process &&
      origin.process.teamWorker?.parentSessionId === parentSessionId && !origin.process.controlRevoked &&
      typeof message.request_id === 'string' && origin.process.pendingPermissionRequests.has(message.request_id)
  }

  /** Apply setting changes to questions that are already waiting. */
  refreshAutoQuestionSettings(): void {
    for (const [sessionId, session] of this.sessions) {
      for (const [requestId, request] of session.pendingPermissionRequests) {
        if (request.toolName !== 'AskUserQuestion' || request.autoAnswerCancelled) continue
        this.clearAutoAnswerWait(request)
        request.autoAnswerGeneration = (request.autoAnswerGeneration ?? 0) + 1
        request.autoAnswerTimer = undefined
        request.autoAnswerAbortController = undefined
        void this.scheduleAutoQuestionAnswer(sessionId, session, requestId, request)
      }
    }
  }

  private async scheduleAutoQuestionAnswer(
    sessionId: string,
    session: SessionProcess,
    requestId: string,
    request: TrackedPermissionRequest,
  ): Promise<void> {
    if (request.toolName !== 'AskUserQuestion') return
    const generation = request.autoAnswerGeneration ?? 0
    try {
      const settings = normalizeAutoQuestionSettings(
        (await new SettingsService().getUserSettings()).autoQuestion,
      )
      if (request.autoAnswerCancelled ||
        (request.autoAnswerGeneration ?? 0) !== generation || this.sessions.get(sessionId) !== session ||
        session.pendingPermissionRequests.get(requestId) !== request) return
      request.autoAnswerCreatedAt ??= Date.now()
      const previousDeadline = request.autoAnswerDeadline
      const nextDeadline = settings.enabled
        ? request.autoAnswerCreatedAt + settings.timeoutMinutes * 60_000
        : null
      request.autoAnswerDeadline = nextDeadline
      // Only re-broadcast control_request when an actual countdown starts,
      // changes, or withdraws; emitting a no-op null deadline races with quick
      // answers and looks like a fresh prompt to clients.
      if (nextDeadline !== null ? nextDeadline !== previousDeadline : typeof previousDeadline === 'number') {
        this.publishAutoQuestionDeadline(sessionId, session, requestId, request)
      }
      if (request.autoAnswerDeadline === null) return
      const remainingMs = Math.max(0, request.autoAnswerDeadline - Date.now())
      console.info(`[ConversationService] Automatic answer scheduled: session=${sessionId} request=${requestId} remainingMs=${remainingMs}`)
      request.autoAnswerTimer = setTimeout(() => {
        request.autoAnswerTimer = undefined
        void this.autoAnswerQuestion(sessionId, session, requestId, request)
      }, remainingMs)
    } catch (error) {
      console.warn(`[ConversationService] Cannot schedule automatic answer for ${sessionId}:`, error)
    }
  }

  private async autoAnswerQuestion(
    sessionId: string,
    session: SessionProcess,
    requestId: string,
    request: TrackedPermissionRequest,
  ): Promise<void> {
    if (request.autoAnswerCancelled || this.sessions.get(sessionId) !== session ||
      session.pendingPermissionRequests.get(requestId) !== request) return
    const skip = (reason: string) => {
      console.info(`[ConversationService] Automatic answer left pending: session=${sessionId} request=${requestId} reason=${reason}`)
    }
    const controller = new AbortController()
    request.autoAnswerAbortController = controller
    try {
      const settings = normalizeAutoQuestionSettings(
        (await new SettingsService().getUserSettings()).autoQuestion,
      )
      if (!settings.enabled) return skip('disabled')
      const questions = parseAutoQuestions(request.input)
      if (!questions) return skip('invalid_questions')
      const { messages } = await sessionService.getSessionHistoryPage(sessionId, {
        limit: 60,
        projectContext: false,
      }).catch(() => ({ messages: [] }))
      const rootContext = autoQuestionConversationText(messages)
      const agentContext = request.agentId
        ? autoQuestionConversationText(
            (await sessionService.getSubagentTranscript(sessionId, request.agentId, { bounded: true })
              .catch(() => ({ messages: [] }))).messages.slice(-60),
            true,
          )
        : ''
      const conversationText = request.agentId
        ? `${rootContext.slice(-2_000)}\n${agentContext.slice(-2_000)}`
        : rootContext
      if (!(request.agentId ? agentContext.trim() : rootContext.trim())) return skip('missing_context')
      const launchInfo = await sessionService.getSessionLaunchInfo(sessionId).catch(() => null)
      const providerId = session.providerId !== undefined
        ? session.providerId
        : launchInfo?.runtimeProviderId ?? null
      if (providerId === null && session.usesOfficialOAuth === false) return skip('missing_provider')
      // The CLI keeps its launch-time provider configuration. Never send its
      // conversation to a provider address or account edited while it waited.
      if (providerId && session.providerConfigFingerprint) {
        const current = await this.providerService.getProvider(providerId)
        if (JSON.stringify(current) !== session.providerConfigFingerprint) return skip('provider_changed')
      }
      console.info(`[ConversationService] Automatic answer decision started: session=${sessionId} request=${requestId}`)
      const answers = await decideAutoQuestionAnswers({
        questions,
        conversationText,
        providerId,
        sessionId,
        signal: controller.signal,
      })
      if (!answers) return skip('no_valid_model_answer')
      if (request.autoAnswerCancelled || controller.signal.aborted || this.sessions.get(sessionId) !== session ||
        session.pendingPermissionRequests.get(requestId) !== request) return
      if (!normalizeAutoQuestionSettings(
        (await new SettingsService().getUserSettings()).autoQuestion,
      ).enabled || controller.signal.aborted) return

      const metadata = request.input.metadata
      const resolved = this.respondToPermission(sessionId, requestId, true, undefined, {
        ...request.input,
        answers,
        metadata: {
          ...(metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}),
          autoAnswered: true,
        },
      }, undefined, undefined, true)
      if (!resolved) return
      session.autoResolvedRequestIds ??= new Set()
      session.autoResolvedRequestIds.add(requestId)
      this.notifyOutputCallbacks(sessionId, session.outputCallbacks, {
        type: 'control_response',
        response: { request_id: requestId, response: { behavior: 'allow' } },
      })
    } catch (error) {
      console.warn(`[ConversationService] Automatic answer failed for ${sessionId}:`, error)
    } finally {
      if (request.autoAnswerAbortController === controller) {
        request.autoAnswerAbortController = undefined
      }
    }
  }

  private trackPendingPermissionModeChange(sessionId: string, mode: string, delta: 1 | -1): void {
    const sessionChanges = this.pendingPermissionModeChanges.get(sessionId) ?? new Map<string, number>()
    const nextCount = (sessionChanges.get(mode) ?? 0) + delta
    if (nextCount > 0) {
      sessionChanges.set(mode, nextCount)
      this.pendingPermissionModeChanges.set(sessionId, sessionChanges)
      return
    }
    sessionChanges.delete(mode)
    if (sessionChanges.size === 0) {
      this.pendingPermissionModeChanges.delete(sessionId)
    }
  }

  isPermissionModeChangePending(sessionId: string, mode: string): boolean {
    return (this.pendingPermissionModeChanges.get(sessionId)?.get(mode) ?? 0) > 0
  }

  private buildSessionCliArgs(
    sessionId: string,
    sdkUrl: string,
    shouldResume: boolean,
    options?: SessionStartOptions,
    repository?: PreparedSessionWorkspace['repository'],
    agentProfile: 'standard' | 'lean' = 'standard',
    additionalDirectories: readonly string[] = [],
  ): string[] {
    const side = getSideChat(sessionId)
    const dangerousMode = process.env.CLAUDE_DANGEROUS_MODE === '1'
    const worktreeArgs =
      !shouldResume && repository?.worktree
        ? [
            '--worktree',
            repository.worktreeSlug || repository.worktreeBranch || repository.branch,
            '--worktree-base-ref',
            repository.baseRef,
          ]
        : []

    return this.resolveCliArgs([
      '--print',
      '--agent-profile', agentProfile,
      '--verbose',
      '--sdk-url',
      sdkUrl,
      '--enable-auth-status',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      // Desktop chat depends on partial assistant deltas; without this the
      // server only sees the completed assistant message at turn end.
      '--include-partial-messages',
      ...(side
        ? (side.resumePath
            ? ['--resume', side.resumePath, '--resume-session-at', side.resumeAt, '--fork-session', '--session-id', side.cliSessionId, '--no-session-persistence', '--append-system-prompt', side.systemPromptAppend ?? SIDE_CHAT_BOUNDARY]
            : ['--session-id', side.cliSessionId, '--no-session-persistence', '--append-system-prompt', side.systemPromptAppend ?? SIDE_CHAT_BOUNDARY])
        : shouldResume ? ['--resume', sessionId] : ['--session-id', sessionId]),
      ...(options?.teamWorker ? [
        '--agent-id', `${options.teamWorker.name}@${options.teamWorker.teamName}`,
        '--agent-name', options.teamWorker.name,
        '--team-name', options.teamWorker.teamName,
        '--parent-session-id', options.teamWorker.parentSessionId,
        // The member process already runs on its approved provider; a preset's
        // pinned provider must not reroute the member's own model again.
        '--agents', JSON.stringify({ [options.teamWorker.name]: { ...options.teamWorker.agentDefinition, description: 'Approved team member', prompt: options.teamWorker.systemPrompt, model: options?.model, provider: undefined, tools: options.teamWorker.tools } }),
        '--agent', options.teamWorker.name,
        ...(Array.isArray(options.teamWorker.agentDefinition?.disallowedTools) && options.teamWorker.agentDefinition.disallowedTools.length
          ? ['--disallowedTools', options.teamWorker.agentDefinition.disallowedTools.join(',')]
          : []),
        ...(typeof options.teamWorker.agentDefinition?.maxTurns === 'number'
          ? ['--max-turns', String(options.teamWorker.agentDefinition.maxTurns)]
          : []),
        ...(options.teamWorker.tools && !options.teamWorker.tools.includes('*')
          ? ['--tools', [...new Set([...options.teamWorker.tools, 'SendMessage', 'TaskCreate', 'TaskGet', 'TaskList', 'TaskUpdate'])].join(',')]
          : []),
      ] : []),
      ...worktreeArgs,
      ...additionalDirectories.flatMap(directory => ['--add-dir', directory]),
      '--replay-user-messages',
      ...this.getRuntimeArgs(options),
      ...this.getPermissionArgs(options?.permissionMode, dangerousMode),
    ])
  }

  async startSession(
    sessionId: string,
    workDir: string,
    sdkUrl: string,
    options?: SessionStartOptions,
  ): Promise<void> {
    migrationMaintenance.assertAvailable()
    if (this.deletedSessions.has(sessionId)) {
      throw new ConversationStartupError(
        `Session was deleted before startup completed: ${sessionId}`,
        'SESSION_DELETED',
      )
    }
    if (this.sessions.has(sessionId)) return
    // Re-read so an edit made outside the settings API applies to new CLIs.
    this.promptSuggestionsSettingEnabled = await new SettingsService().getNextPromptSuggestionsEnabled()

    const side = getSideChat(sessionId)
    if (isSideChatId(sessionId) && (!side || side.closed || side.started)) {
      throw new ConversationStartupError('This temporary side chat has expired. Open a new side chat.', 'SESSION_DELETED')
    }
    if (options?.teamWorker && (await sessionService.getSessionLaunchInfo(options.teamWorker.parentSessionId))?.agentProfile === 'lean') {
      throw new ConversationStartupError('Agent teams are unavailable in lean sessions', 'LEAN_CAPABILITY_UNAVAILABLE')
    }
    const launchInfo = options?.teamWorker ? null : await sessionService.getSessionLaunchInfo(sessionId)
    const isAntigravity = options?.providerId === ANTIGRAVITY_PROVIDER_ID
    const additionalDirectories = (options?.teamWorker
      ? (await sessionService.getSessionLaunchInfo(options.teamWorker.parentSessionId))?.additionalDirectories
      : launchInfo?.additionalDirectories) ?? []
    const isUnstartedStandaloneSideChat = Boolean(side && !side.started && !side.resumePath)
    if (isAntigravity && (!launchInfo || (side && !isUnstartedStandaloneSideChat && side.launchInfo.runtimeProviderId !== ANTIGRAVITY_PROVIDER_ID) || options?.teamWorker || launchInfo.agentProfile === 'lean')) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', 'Antigravity requires a standard chat session.')
    }
    if (isAntigravity && !sessionService.shouldPersistSession()) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', 'Antigravity CLI keeps its own history and is unavailable when session history is disabled.')
    }
    if (launchInfo?.agentProfile === 'lean' && (options?.permissionMode ?? launchInfo.permissionMode) === 'plan') {
      throw new ConversationStartupError('Plan mode is unavailable in lean sessions. Choose another permission mode before continuing.', 'LEAN_CAPABILITY_UNAVAILABLE')
    }
    const shouldResume = options?.teamWorker
      ? options.teamWorker.resume === true && !!await sessionService.findSessionFile(sessionId)
      : !!launchInfo && launchInfo.transcriptMessageCount > 0
    const shouldReplacePlaceholder =
      !isAntigravity && !side && !!launchInfo && launchInfo.transcriptMessageCount === 0
    const shouldCreateWorktree =
      !!launchInfo && shouldCreateWorktreeForSessionLaunch(launchInfo)
    const hasMaterializedWorktree =
      !!launchInfo && isMaterializedWorktreeLaunch(launchInfo)

    if (this.deletedSessions.has(sessionId)) {
      throw new ConversationStartupError(
        `Session was deleted before startup completed: ${sessionId}`,
        'SESSION_DELETED',
      )
    }

    if (!fs.existsSync(workDir) || !fs.statSync(workDir).isDirectory()) {
      throw new ConversationStartupError(
        `Working directory does not exist or is not a directory: ${workDir}`,
        'WORKDIR_INVALID',
      )
    }

    if (shouldReplacePlaceholder) {
      // A collaboration session is named before its first turn starts. Replacing
      // that empty launch placeholder must not erase the only title copy before
      // the CLI creates the real worktree transcript. User-initiated /clear does
      // not pass a title and therefore keeps its existing reset semantics.
      await sessionService.clearSessionTranscript(
        sessionId,
        workDir,
        undefined,
        launchInfo.customTitle,
      )
      // Replacing the empty placeholder must not erase the session's runtime
      // choice before its first turn writes a real transcript.
      if (launchInfo.runtimeModelId) {
        await sessionService.appendSessionMetadata(sessionId, {
          workDir,
          runtimeProviderId: launchInfo.runtimeProviderId,
          runtimeModelId: launchInfo.runtimeModelId,
          ...(launchInfo.effortLevel ? { effortLevel: launchInfo.effortLevel } : {}),
          ...(launchInfo.openAIFastMode !== undefined ? { openAIFastMode: launchInfo.openAIFastMode } : {}),
        })
      }
    }

    let launchWorkDir = workDir
    let launchRepository = launchInfo?.repository
    let createdAntigravityWorktree:
      | {
          repoRoot: string
          worktreePath: string
          worktreeBranch?: string
          worktreeSession: PersistedWorktreeSession
          committed?: boolean
        }
      | undefined
    if (shouldCreateWorktree && launchRepository?.worktree) {
      const sourceWorkDir = launchRepository.requestedWorkDir || launchRepository.repoRoot || workDir
      if (isAntigravity && !side) {
        const preparedWorkspace = await prepareSessionWorkspace(
          sourceWorkDir,
          {
            branch: launchRepository.branch,
            worktree: true,
          },
          sessionId,
        )
        launchWorkDir = preparedWorkspace.workDir
        launchRepository = preparedWorkspace.repository
        if (preparedWorkspace.repository?.worktreePath && preparedWorkspace.repository.worktreeSlug) {
          createdAntigravityWorktree = {
            repoRoot: preparedWorkspace.repository.repoRoot,
            worktreePath: preparedWorkspace.repository.worktreePath,
            worktreeBranch: preparedWorkspace.repository.worktreeBranch,
            worktreeSession: {
              originalCwd: preparedWorkspace.repository.requestedWorkDir,
              worktreePath: preparedWorkspace.repository.worktreePath,
              worktreeName: preparedWorkspace.repository.worktreeSlug,
              ...(preparedWorkspace.repository.worktreeBranch
                ? { worktreeBranch: preparedWorkspace.repository.worktreeBranch }
                : {}),
              originalBranch: preparedWorkspace.repository.branch,
              ...(preparedWorkspace.repository.originalHeadCommit
                ? { originalHeadCommit: preparedWorkspace.repository.originalHeadCommit }
                : {}),
              sessionId,
            },
          }
        }
      } else {
        launchWorkDir = sourceWorkDir
      }
    } else if (!shouldResume && launchRepository && !hasMaterializedWorktree) {
      const preparedWorkspace = await prepareSessionWorkspace(
        workDir,
        {
          branch: launchRepository.branch,
          worktree: false,
        },
        sessionId,
      )
      launchWorkDir = preparedWorkspace.workDir
      launchRepository = preparedWorkspace.repository
    }

    if (isAntigravity && launchInfo) {
      try {
        if (!fs.existsSync(launchWorkDir) || !fs.statSync(launchWorkDir).isDirectory()) {
          throw new ConversationStartupError(
            `Working directory does not exist or is not a directory: ${launchWorkDir}`,
            'WORKDIR_INVALID',
          )
        }
        await this.startAntigravitySession(
          sessionId,
          launchWorkDir,
          launchRepository,
          launchInfo,
          additionalDirectories,
          options,
          createdAntigravityWorktree,
        )
      } catch (error) {
        if (
          createdAntigravityWorktree &&
          (!createdAntigravityWorktree.committed || this.deletedSessions.has(sessionId))
        ) {
          await cleanupDesktopWorktree(
            createdAntigravityWorktree.repoRoot,
            createdAntigravityWorktree.worktreePath,
            createdAntigravityWorktree.worktreeBranch,
          ).catch(() => {})
        }
        throw error
      }
      return
    }

    if (!shouldCreateWorktree && launchRepository?.worktree) {
      launchRepository = {
        ...launchRepository,
        worktree: false,
      }
    }

    if (!fs.existsSync(launchWorkDir) || !fs.statSync(launchWorkDir).isDirectory()) {
      throw new ConversationStartupError(
        `Working directory does not exist or is not a directory: ${launchWorkDir}`,
        'WORKDIR_INVALID',
      )
    }

    // `--resume` finds the conversation only from the folder that holds it.
    // After EnterWorktree that is not where the CLI works; the resumed CLI
    // re-enters the worktree itself from the transcript's worktree state.
    const cliCwd = shouldResume && !side && !options?.teamWorker
      ? await sessionService.resolveResumeLaunchDir(sessionId, launchWorkDir)
      : launchWorkDir

    const args = this.buildSessionCliArgs(
      sessionId,
      sdkUrl,
      shouldResume,
      options,
      launchRepository,
      launchInfo?.agentProfile ?? 'standard',
      additionalDirectories,
    )

    console.log(
      `[ConversationService] Starting CLI for ${sessionId}, cwd: ${cliCwd} (process.cwd()=${process.cwd()}, CALLER_DIR will be pinned to workDir)`,
    )

    // IMPORTANT (Bug#5): 必须覆盖子进程继承的 CALLER_DIR / PWD。
    // preload.ts 顶层读 process.env.CALLER_DIR 并调用 process.chdir(CALLER_DIR)。
    // 在 bundled 桌面端里，server sidecar 被 Tauri 从 cwd=/ 启动，claude-sidecar.ts
    // 在 server/cli 模式入口把 CALLER_DIR 默认设成 process.cwd()（即 '/'），
    // 随后这个 env 被完整继承到 Bun.spawn 的 CLI 子进程；即使这里显式传了
    // cwd: workDir，CLI 子进程里 preload.ts 还是会 chdir('/')，结果把
    // STATE.cwd / "Primary working directory" 打回根目录，IM 会话里 AI 感知的
    // 工作目录就变成 `/`。把 CALLER_DIR / PWD 显式覆盖成 workDir，preload.ts
    // chdir 后落到正确目录。
    //
    const networkSettings = await loadNetworkSettings()
    const networkRuntimeMetadata = {
      firstTokenTimeoutDerived: false,
      streamMaxDurationDerived: false,
      toolInputDurationDerived: false,
    }
    const providerCapture: { fingerprint?: string } = {}
    const childEnv = await this.buildChildEnv(
      cliCwd,
      sdkUrl,
      options,
      networkSettings,
      networkRuntimeMetadata,
      providerCapture,
    )
    if (options?.teamWorker) {
      delete childEnv.CLAUDE_CODE_SUBAGENT_MODEL
      delete childEnv.CLAUDE_CODE_EFFORT_LEVEL
      delete childEnv.CLAUDE_CODE_RESUME_INTERRUPTED_TURN
      childEnv.CC_HAHA_TEAM_WORKER = '1'
      childEnv.CC_HAHA_TEAM_WORKER_PRESET_TYPE = typeof options.teamWorker.agentDefinition?.agentType === 'string' ? options.teamWorker.agentDefinition.agentType : options.teamWorker.name
      childEnv.CC_HAHA_TEAM_WORKER_PRESET_SOURCE = typeof options.teamWorker.agentDefinition?.source === 'string' ? options.teamWorker.agentDefinition.source : 'flagSettings'
      childEnv.CC_HAHA_TEAM_WORKER_OMIT_CLAUDE_MD = options.teamWorker.agentDefinition?.omitClaudeMd === true ? '1' : '0'
      childEnv.CC_HAHA_TRANSCRIPT_ENTRYPOINT = 'claude-desktop-team-worker'
    }
    if (side) {
      delete childEnv.CLAUDE_CODE_RESUME_INTERRUPTED_TURN
      childEnv.CC_HAHA_TRACE_API_CALLS = '0'
      delete childEnv.CLAUDE_CODE_DIAGNOSTICS_FILE
      childEnv.CC_HAHA_PROMPT_SNAPSHOT = '0'
    }
    if (side?.closed) throw new ConversationStartupError('This temporary side chat has expired. Open a new side chat.', 'SESSION_DELETED')
    // A delete can land during any await above (transcript reset, workspace,
    // network settings, child env); spawning now would start a CLI for a
    // session that no longer exists.
    if (this.deletedSessions.has(sessionId)) {
      throw new ConversationStartupError(
        `Session was deleted before startup completed: ${sessionId}`,
        'SESSION_DELETED',
      )
    }
    const usesOfficialOAuth = this.shouldMarkManagedOAuth(options?.providerId)

    let proc: ReturnType<typeof Bun.spawn>
    migrationMaintenance.assertAvailable()
    // Another start registered a CLI for this session while this one was
    // awaiting. Overwriting the entry would leave that process running with
    // no owner, so retire it the way a runtime restart does (approved team
    // members keep running) and continue with this newer start.
    const registered = this.sessions.get(sessionId)
    if (registered) {
      console.warn(
        `[ConversationService] Replacing CLI pid ${registered.proc.pid} for ${sessionId}: a newer start reached spawn`,
      )
      this.stopSession(sessionId, { keepTeamWorkers: true })
    }
    try {
      proc = Bun.spawn(args, buildConversationCliSpawnOptions(cliCwd, childEnv))
      if (side) side.started = true
    } catch (spawnErr) {
      void diagnosticsService.recordEvent({
        type: 'cli_spawn_failed',
        severity: 'error',
        sessionId,
        summary: spawnErr instanceof Error ? spawnErr.message : String(spawnErr),
        details: {
          workDir,
          permissionMode: options?.permissionMode || 'default',
          providerId: options?.providerId ?? null,
          model: options?.model ?? null,
          error: spawnErr,
        },
      })
      throw new ConversationStartupError(
        `Failed to spawn CLI in ${cliCwd}: ${
          spawnErr instanceof Error ? spawnErr.message : String(spawnErr)
        }`,
        'CLI_SPAWN_FAILED',
      )
    }

    let resolveSdkAttached: (() => void) | null = null
    const sdkAttached = new Promise<void>((resolve) => {
      resolveSdkAttached = resolve
    })
    const session: SessionProcess = {
      proc,
      startedAt: Date.now(),
      sdkConnectedAt: null,
      lastSdkDisconnect: null,
      exitCode: null,
      teamWorker: options?.teamWorker,
      outputCallbacks: [],
      workDir: launchWorkDir,
      permissionMode: options?.permissionMode || 'default',
      providerId: options?.providerId,
      claudeFastModeEligible: childEnv.CLAUDE_CODE_DISABLE_FAST_MODE !== '1',
      runtimeSelection: options?.model ? {
        providerId: options.providerId ?? null, modelId: options.model,
        ...(options.effort ? { effortLevel: options.effort } : {}),
        ...(options.openAIFastMode !== undefined ? { openAIFastMode: options.openAIFastMode } : {}),
      } : undefined,
      providerConfigFingerprint: providerCapture.fingerprint,
      ...(typeof options?.providerId === 'string' && {
        providerAuth: {
          baseUrl: childEnv.ANTHROPIC_BASE_URL ?? '',
          apiKey: childEnv.ANTHROPIC_API_KEY ?? '',
          authToken: childEnv.ANTHROPIC_AUTH_TOKEN ?? '',
        },
      }),
      networkRoutingFingerprint: networkRoutingFingerprint(networkSettings, childEnv),
      networkDerivedFirstTokenTimeout: networkRuntimeMetadata.firstTokenTimeoutDerived,
      networkDerivedStreamMaxDuration: networkRuntimeMetadata.streamMaxDurationDerived,
      networkDerivedToolInputDuration: networkRuntimeMetadata.toolInputDurationDerived,
      sdkToken: this.getSdkTokenFromUrl(sdkUrl),
      sdkSocket: null,
      seenSdkMessageUuids: new Set<string>(),
      sdkAttached,
      resolveSdkAttached,
      pendingOutbound: [],
      startupPending: true,
      startupExitCode: null,
      stdoutLines: [],
      stderrLines: [],
      outputDrain: Promise.resolve(),
      sdkMessages: [],
      sdkMessageBytes: 0,
      initMessage: null,
      usesOfficialOAuth,
      officialOAuthToken: childEnv.CLAUDE_CODE_OAUTH_TOKEN ?? null,
      pendingPermissionRequests: new Map(),
      autoResolvedRequestIds: new Set(),
      pendingControlRequests: new Map(),
    }
    this.sessions.set(sessionId, session)
    this.syncPromptSuggestions(sessionId)

    session.outputDrain = Promise.all([
      this.readProcessOutputStream(sessionId, proc.stdout, 'stdout'),
      this.readProcessOutputStream(sessionId, proc.stderr, 'stderr'),
    ]).then(() => undefined)

    session.exitHandled = proc.exited.then((code) =>
      this.handleProcessExit(sessionId, proc, code),
    )

    const STARTUP_GRACE_MS = 3000
    let startupGraceTimer: ReturnType<typeof setTimeout> | undefined
    const earlyExitCode = await Promise.race([
      proc.exited,
      session.sdkAttached.then(() => null),
      new Promise<null>((resolve) =>
        startupGraceTimer = setTimeout(() => resolve(null), STARTUP_GRACE_MS),
      ),
    ])
    if (startupGraceTimer) clearTimeout(startupGraceTimer)

    const currentSession = this.sessions.get(sessionId)
    if (currentSession && currentSession !== session) {
      // A newer start retired this process while it was still starting and
      // now owns the session. Its exit is not a startup failure: tearing down,
      // retrying or writing metadata here would act on the newer CLI.
      console.log(`[ConversationService] CLI startup for ${sessionId} was superseded by a newer start`)
      return
    }

    const startupExitCode = earlyExitCode ?? session.startupExitCode
    if (startupExitCode !== null) {
      await this.waitForProcessOutputDrain(session)
      const startupError = this.buildStartupError(sessionId, startupExitCode)
      this.clearSessionAutoAnswerWaits(session)
      this.sessions.delete(sessionId)

      if (this.clearStaleLock(sessionId)) {
        console.log(
          `[ConversationService] Removed stale lock for ${sessionId}, retrying...`,
        )
        return this.startSession(sessionId, workDir, sdkUrl, options)
      }

      console.error(
        `[ConversationService] CLI exited with code ${startupExitCode} for ${sessionId}: ${startupError.message}`,
      )
      void diagnosticsService.recordEvent({
        type: 'cli_start_failed',
        severity: 'error',
        sessionId,
        summary: startupError.message,
        details: {
          code: startupError.code,
          exitCode: startupExitCode,
          retryable: startupError.retryable,
          workDir: launchWorkDir,
          permissionMode: options?.permissionMode || 'default',
          providerId: options?.providerId ?? null,
          model: options?.model ?? null,
          capturedOutput: this.buildCapturedProcessOutputDetail(session),
          sdkMessages: this.summarizeSdkMessages(session.sdkMessages),
        },
      })
      throw startupError
    }

    session.startupPending = false

    const shouldPersistRuntimeMetadata =
      options?.providerId !== undefined ||
      !!options?.model ||
      !!options?.effort
    if (!options?.teamWorker && (shouldReplacePlaceholder || !launchInfo || shouldPersistRuntimeMetadata)) {
      // system/init can move a newly-created session into its worktree while
      // startup is still awaiting the SDK. Once that authoritative cwd is
      // known, never recreate a late metadata placeholder in launchWorkDir.
      const metadataWorkDir = this.getSessionWorkDir(sessionId) || launchWorkDir
      await sessionService.appendSessionMetadata(sessionId, {
        workDir: metadataWorkDir,
        additionalDirectories,
        customTitle: launchInfo?.customTitle ?? null,
        repository: launchRepository,
        permissionMode: options?.permissionMode || launchInfo?.permissionMode,
        ...(options?.providerId !== undefined
          ? { runtimeProviderId: options.providerId }
          : {}),
        ...(options?.model ? { runtimeModelId: options.model } : {}),
        ...(options?.effort ? { effortLevel: options.effort } : {}),
      })
      // Startup resumes once the SDK socket attaches, usually before init, so
      // init can move the session while this write is in flight. If it lands
      // after init's own write, restore init's cwd and drop the placeholder.
      const initWorkDir = this.getSessionWorkDir(sessionId)
      if (initWorkDir && initWorkDir !== metadataWorkDir) {
        await sessionService.appendSessionMetadata(sessionId, { workDir: initWorkDir })
        await sessionService.deletePlaceholderSessionFiles(sessionId, initWorkDir)
      }
    }

    console.log(`[ConversationService] CLI started successfully for ${sessionId}`)
    for (const listener of this.teamRuntimeListeners) {
      try {
        listener.sessionStarted?.(sessionId, { isTeamWorker: Boolean(options?.teamWorker) })
      } catch (error) {
        console.error('[ConversationService] Team runtime start hook failed', error)
      }
    }
  }

  private async startAntigravitySession(
    sessionId: string,
    workDir: string,
    repository: SessionLaunchInfo['repository'],
    launchInfo: SessionLaunchInfo,
    additionalDirectories: string[],
    options?: SessionStartOptions,
    createdWorktree?: {
      repoRoot: string
      worktreePath: string
      worktreeBranch?: string
      worktreeSession: PersistedWorktreeSession
      committed?: boolean
    },
  ): Promise<void> {
    const side = getSideChat(sessionId)
    const isSideChat = Boolean(side)
    const assertSessionAvailable = () => {
      migrationMaintenance.assertAvailable()
      if (side && (side.closed || side.started)) {
        throw new ConversationStartupError('This temporary side chat has expired. Open a new side chat.', 'SESSION_DELETED')
      }
      if (this.deletedSessions.has(sessionId)) throw new ConversationStartupError('Session was deleted before startup completed', 'SESSION_DELETED')
    }
    const rollbackCreatedWorktree = async () => {
      if (!createdWorktree) return
      const activeSession = this.sessions.get(sessionId)
      if (activeSession && path.resolve(activeSession.workDir) === path.resolve(createdWorktree.worktreePath)) {
        return
      }
      await cleanupDesktopWorktree(
        createdWorktree.repoRoot,
        createdWorktree.worktreePath,
        createdWorktree.worktreeBranch,
      ).catch(() => {})
    }
    assertSessionAvailable()
    if (this.sessions.has(sessionId)) {
      await rollbackCreatedWorktree()
      return
    }
    const modelId = options?.model ?? launchInfo.runtimeModelId ?? ANTIGRAVITY_DEFAULT_MODEL
    const effortLevel = options?.effort ?? launchInfo.effortLevel
    const permissionMode = options?.permissionMode ?? launchInfo.permissionMode ?? 'default'
    const forkSeedPending = !isSideChat && launchInfo.antigravityForkSeedPending === true
    // While fork context seeding is still pending — or for an ephemeral side chat —
    // never try to `session/resume` a parent or unprompted native session; always
    // open a clean `session/new` so the first prompt seeds the conversation.
    const nativeId = isSideChat || forkSeedPending ? undefined : launchInfo.nativeSessionId
    if (!isSideChat && !nativeId && launchInfo.transcriptMessageCount > 0 && !forkSeedPending) {
      throw new AntigravityError('ANTIGRAVITY_RESUME_FAILED', 'This history is not linked to an Antigravity session. Start a new chat for Antigravity.')
    }
    const loadedForkSeed = forkSeedPending
      ? await loadAntigravityForkSeedContext(launchInfo.filePath)
      : undefined
    const pendingForkSeedContext = isSideChat
      ? side?.antigravitySeedContext
      : loadedForkSeed?.status === 'loaded'
        ? loadedForkSeed.context
        : undefined
    const retainForkSeedPending = forkSeedPending && loadedForkSeed?.status !== 'empty'

    const isThemeDiySession = side?.parentSessionId === THEME_DIY_PARENT_SENTINEL
    let bridge = await createAntigravityComputerUseBridge(sessionId)
    let browserUseBridge: AntigravityBrowserUseBridge | null = null
    let sessionReferenceBridge: AntigravitySessionReferenceBridge | null = null
    let themeDiyBridge: AntigravityThemeDiyBridge | null = null
    const closeBridges = async () => {
      await Promise.allSettled([
        bridge?.close(),
        browserUseBridge?.close(),
        sessionReferenceBridge?.close(),
        themeDiyBridge?.close(),
      ])
    }
    try {
      browserUseBridge = await createAntigravityBrowserUseBridge(sessionId)
      sessionReferenceBridge = await createAntigravitySessionReferenceBridge(sessionId)
      if (isThemeDiySession) {
        themeDiyBridge = await createAntigravityThemeDiyBridge(sessionId)
      }
    } catch (error) {
      await closeBridges()
      throw error
    }
    const mcpServers = [
      ...(bridge ? [bridge.mcpServerConfig] : []),
      ...(browserUseBridge ? [browserUseBridge.mcpServerConfig] : []),
      ...(sessionReferenceBridge ? [sessionReferenceBridge.mcpServerConfig] : []),
      ...(themeDiyBridge ? [themeDiyBridge.mcpServerConfig] : []),
    ]
    const httpMcpSystemPromptParts = [
      bridge?.systemPromptAppend,
      browserUseBridge?.systemPromptAppend,
      sessionReferenceBridge?.systemPromptAppend,
      themeDiyBridge?.systemPromptAppend,
    ].filter((part): part is string => Boolean(part))
    const httpMcpSystemPromptAppend = httpMcpSystemPromptParts.length > 0
      ? httpMcpSystemPromptParts.join('\n\n')
      : undefined
    const systemPromptParts = [
      ...(isSideChat ? [side?.systemPromptAppend ?? SIDE_CHAT_BOUNDARY] : []),
      ...(pendingForkSeedContext
        ? [isSideChat ? ANTIGRAVITY_SIDE_CHAT_SYSTEM_PROMPT_APPEND : ANTIGRAVITY_FORK_SYSTEM_PROMPT_APPEND]
        : []),
    ].filter((part): part is string => Boolean(part))
    const systemPromptAppend = systemPromptParts.length > 0 ? systemPromptParts.join('\n\n') : undefined

    let acp: Awaited<ReturnType<typeof openAntigravityAcp>>
    try {
      acp = await openAntigravityAcp(workDir, {
        nativeSessionId: nativeId,
        modelId,
        effortLevel,
        permissionMode,
        additionalDirectories,
        mcpServers,
        systemPromptAppend,
        httpMcpSystemPromptAppend,
        waitForExitOnError: Boolean(createdWorktree),
      })
    } catch (error) {
      await closeBridges()
      throw error
    }

    if (!acp.supportsHttpMcp) {
      await closeBridges()
      bridge = null
      browserUseBridge = null
      sessionReferenceBridge = null
      themeDiyBridge = null
      if (isThemeDiySession) {
        await terminateAntigravityAcpSubprocess(acp)
        throw new AntigravityError(
          'ANTIGRAVITY_UNSUPPORTED',
          'Current Antigravity CLI version does not support HTTP MCP required for Theme DIY. Update Antigravity CLI or choose another model.',
        )
      }
    }

    const effectiveEffortLevel = acp.hasEffortConfig ? effortLevel : undefined
    try {
      assertSessionAvailable()
      if (this.sessions.has(sessionId)) {
        await terminateAntigravityAcpSubprocess(acp)
        await closeBridges()
        await rollbackCreatedWorktree()
        return
      }
      await sessionService.appendSessionMetadata(sessionId, {
        workDir,
        repository,
        ...(createdWorktree
          ? {
              worktreeSession: createdWorktree.worktreeSession,
              removeOldPlaceholders: true,
            }
          : {}),
        permissionMode: acp.permissionMode,
        ...(isSideChat ? {} : { nativeSessionId: acp.sessionId }),
        runtimeProviderId: ANTIGRAVITY_PROVIDER_ID,
        runtimeModelId: modelId,
        ...(effectiveEffortLevel ? { effortLevel: effectiveEffortLevel } : {}),
        ...(forkSeedPending ? { antigravityForkSeedPending: retainForkSeedPending } : {}),
      })
      if (createdWorktree) {
        createdWorktree.committed = true
      }
      assertSessionAvailable()
      if (this.sessions.has(sessionId)) {
        await terminateAntigravityAcpSubprocess(acp)
        await closeBridges()
        return
      }
    } catch (error) {
      await terminateAntigravityAcpSubprocess(acp)
      await closeBridges()
      if (createdWorktree) {
        if (this.deletedSessions.has(sessionId)) {
          await sessionService.deleteSessionFile(sessionId).catch(() => {})
        } else if (!createdWorktree.committed) {
          // Restore single-placeholder invariant if metadata creation failed partway.
          await sessionService.deletePlaceholderSessionFiles(sessionId, launchInfo.workDir).catch(() => {})
        }
      }
      throw error
    }

    const initMessage = {
      type: 'system',
      subtype: 'init',
      cwd: workDir,
      model: acp.modelId ?? modelId,
      slash_commands: acp.initialAvailableCommands,
    }
    const session: SessionProcess = {
      proc: acp.proc,
      workDir,
      permissionMode: acp.permissionMode,
      persistedPermissionMode: acp.permissionMode,
      providerId: ANTIGRAVITY_PROVIDER_ID,
      antigravityBridge: bridge,
      antigravityBrowserUseBridge: browserUseBridge,
      antigravitySessionReferenceBridge: sessionReferenceBridge,
      antigravityThemeDiyBridge: themeDiyBridge,
      runtimeSelection: {
        providerId: ANTIGRAVITY_PROVIDER_ID,
        modelId,
        ...(effectiveEffortLevel ? { effortLevel: effectiveEffortLevel } : {}),
      },
      outputCallbacks: [],
      outputDrain: acp.drained,
      sdkToken: '',
      sdkSocket: null,
      sdkAttached: Promise.resolve(),
      resolveSdkAttached: null,
      pendingOutbound: [],
      seenSdkMessageUuids: new Set(),
      sdkMessages: [initMessage],
      initMessage,
      startupPending: false,
      startupExitCode: null,
      stdoutLines: [],
      stderrLines: [],
      networkRoutingFingerprint: '',
      networkDerivedFirstTokenTimeout: false,
      networkDerivedStreamMaxDuration: false,
      networkDerivedToolInputDuration: false,
      usesOfficialOAuth: false,
      officialOAuthToken: null,
      pendingPermissionRequests: new Map(),
      pendingControlRequests: new Map(),
    }
    const ownsSession = () => this.sessions.get(sessionId) === session
    const current = () => ownsSession() && !session.controlRevoked
    if (side) {
      side.started = true
      side.antigravitySeedContext = undefined
    }
    this.sessions.set(sessionId, session)
    this.syncPromptSuggestions(sessionId)
    session.antigravity = new AntigravityConversation(
      acp,
      message => {
        if (current()) this.handleSdkPayload(sessionId, JSON.stringify(message))
      },
      isSideChat
        ? async () => {}
        : messages => sessionService.appendAntigravityMessages(
            sessionId,
            acp.sessionId,
            messages,
            () => ownsSession() && (!session.controlRevoked || session.antigravityHistoryDraining === true),
          ),
      {
        isSideChat,
        computerUseBridge: bridge,
        browserUseBridge,
        sessionReferenceBridge,
        themeDiyBridge,
        resolveInlineSessionReferences: (sessionIds, signal) =>
          buildInlineSessionReferenceFallbackContext(sessionIds, { callerSessionId: sessionId, signal }),
        ...(pendingForkSeedContext ? {
          pendingForkSeedContext,
          ...(!isSideChat ? {
            onForkSeedConsumed: async () => {
              if (!ownsSession() || session.controlRevoked) return
              await sessionService.appendSessionMetadata(sessionId, {
                workDir,
                repository,
                permissionMode: acp.permissionMode,
                nativeSessionId: acp.sessionId,
                runtimeProviderId: ANTIGRAVITY_PROVIDER_ID,
                runtimeModelId: acp.modelId ?? modelId,
                ...(acp.effortLevel ? { effortLevel: acp.effortLevel } : {}),
                antigravityForkSeedPending: false,
              })
            },
          } : {}),
        } : {}),
        ...(!isSideChat ? {
          sessionId,
          workDir,
          onSessionTitleUpdated: (title: string) => {
            if (!current()) return
            for (const listener of this.sessionTitleListeners) {
              try {
                listener(sessionId, title)
              } catch (error) {
                console.error('[ConversationService] Session title listener failed', error)
              }
            }
          },
          onTurnFinished: (info: AntigravityTurnFinishedInfo) => {
            if (!current()) return
            this.maybeStartAntigravityPromptSuggestion(sessionId, session, info)
          },
        } : {}),
        onAvailableCommands: (commands: AntigravitySlashCommand[]) => {
          session.initMessage = {
            ...session.initMessage,
            type: 'system',
            subtype: 'init',
            cwd: session.workDir,
            model: acp.modelId ?? modelId,
            slash_commands: commands,
          }
          if (current()) {
            for (const listener of this.slashCommandsListeners) {
              try {
                listener(sessionId, commands)
              } catch (error) {
                console.error('[ConversationService] Slash commands listener failed', error)
              }
            }
          }
        },
        onConfigOptionsUpdated: (config) => {
          if (config.permissionMode && isAntigravitySupportedPermissionMode(config.permissionMode)) {
            session.permissionMode = config.permissionMode
          }
          if (!config.runtimeChanged) return
          const nextModelId = config.modelId ?? session.runtimeSelection?.modelId ?? ANTIGRAVITY_DEFAULT_MODEL
          const nextSelection: SessionRuntimeSelection = {
            providerId: ANTIGRAVITY_PROVIDER_ID,
            modelId: nextModelId,
            ...(config.effortLevel ? { effortLevel: config.effortLevel } : {}),
          }
          session.runtimeSelection = nextSelection
          if (session.initMessage) {
            session.initMessage = { ...session.initMessage, model: nextModelId }
          }
          if (current() && !(session.antigravityConfigUpdateDepth && session.antigravityConfigUpdateDepth > 0)) {
            for (const listener of this.runtimeConfigListeners) {
              try {
                listener(sessionId, nextSelection)
              } catch (error) {
                console.error('[ConversationService] Runtime config listener failed', error)
              }
            }
          }
        },
      },
    )
    if (!isSideChat) rememberAntigravitySwarmSessionMapping(acp.sessionId, sessionId)
    void acp.proc.exited.then(async () => {
      this.cancelAntigravityPromptSuggestion(sessionId, session)
      await session.antigravity!.waitForExit()
      await Promise.allSettled([
        session.antigravityBridge?.close(),
        session.antigravityBrowserUseBridge?.close(),
        session.antigravitySessionReferenceBridge?.close(),
        session.antigravityThemeDiyBridge?.close(),
        ...(!isSideChat ? [antigravityAuxSessionManager.disposeSession(sessionId)] : []),
      ])
      if (current()) this.sessions.delete(sessionId)
    })
  }

  addTeamRuntimeListener(listener: TeamRuntimeListener): () => void {
    this.teamRuntimeListeners.add(listener)
    return () => this.teamRuntimeListeners.delete(listener)
  }

  onSlashCommandsUpdated(listener: (sessionId: string, commands: AntigravitySlashCommand[]) => void): () => void {
    this.slashCommandsListeners.add(listener)
    return () => this.slashCommandsListeners.delete(listener)
  }

  onRuntimeConfigUpdated(listener: (sessionId: string, selection: SessionRuntimeSelection) => void): () => void {
    this.runtimeConfigListeners.add(listener)
    return () => this.runtimeConfigListeners.delete(listener)
  }

  onSessionTitleUpdated(listener: (sessionId: string, title: string) => void): () => void {
    this.sessionTitleListeners.add(listener)
    return () => this.sessionTitleListeners.delete(listener)
  }

  onOutput(sessionId: string, callback: (msg: any) => void): void {
    const session = this.sessions.get(sessionId)
    if (session) {
      session.outputCallbacks.push(callback)
    }
  }

  clearOutputCallbacks(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (session) {
      session.outputCallbacks = []
    }
  }

  removeOutputCallback(sessionId: string, callback: (msg: any) => void): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    session.outputCallbacks = session.outputCallbacks.filter((entry) => entry !== callback)
  }

  getRecentSdkMessages(sessionId: string): any[] {
    return [...(this.sessions.get(sessionId)?.sdkMessages ?? [])]
  }

  getSessionInitMessage(sessionId: string): any | null {
    return this.sessions.get(sessionId)?.initMessage ?? null
  }

  isAntigravityResponding(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.antigravity?.isResponding === true
  }

  /**
   * True when an idle Antigravity session's attached Browser Use or Computer Use
   * MCP bridges no longer match current Settings (either enabled or disabled
   * mid-session), so restarting via ACP `session/resume` reconciles MCP servers
   * and injected system prompts before the next user turn.
   */
  needsAntigravityCapabilityRestart(sessionId: string): boolean {
    if (isSideChatId(sessionId)) return false
    const session = this.sessions.get(sessionId)
    if (!session?.antigravity || session.controlRevoked) return false
    if (!session.antigravity.acp.supportsHttpMcp) return false
    if (Boolean(session.antigravityBrowserUseBridge) !== isBrowserUseEnabled()) return true
    if (Boolean(session.antigravityBridge) !== isComputerUseEnabledForDispatch()) return true
    return false
  }

  /**
   * True when an idle Antigravity session's ACP subprocess was spawned under a
   * different local account or auth epoch than the current Antigravity CLI
   * sign-in, so restarting via ACP `session/resume` rebinds it before the next turn.
   */
  needsAntigravityAccountRestart(sessionId: string): boolean {
    if (isSideChatId(sessionId)) return false
    const session = this.sessions.get(sessionId)
    if (!session?.antigravity || session.controlRevoked) return false
    const acp = session.antigravity.acp
    if (acp.authEpoch !== getAntigravityAuthEpoch()) return true
    return acp.authKey !== readLocalAntigravityAuthSnapshot().authKey
  }

  getAntigravitySessionAccount(sessionId: string): AntigravityAccountInfo | undefined {
    const session = this.sessions.get(sessionId)
    if (!session?.antigravity || session.controlRevoked) return undefined
    return session.antigravity.acp.account
  }

  getAntigravitySessionAuthKey(sessionId: string): string | undefined {
    const session = this.sessions.get(sessionId)
    if (!session?.antigravity || session.controlRevoked) return undefined
    return session.antigravity.acp.authKey
  }

  getAntigravityTurnCompletion(sessionId: string): Promise<boolean> | undefined {
    const session = this.sessions.get(sessionId)
    if (!session?.antigravity || session.controlRevoked) return
    return session.antigravity.pendingTurnCompletion?.then(() =>
      this.sessions.get(sessionId) === session && !session.controlRevoked)
  }

  async waitForAntigravityCancellation(sessionId: string): Promise<void> {
    const pendingSwarmStop = this.teamStopOperations.get(sessionId)
    if (pendingSwarmStop) {
      await pendingSwarmStop
    }
    const session = this.sessions.get(sessionId)
    if (!session?.antigravity || session.controlRevoked) return
    await session.antigravity.waitForCancelledTurn()
    if (this.sessions.get(sessionId) === session && !session.controlRevoked && !session.antigravity.acp.isOpen) {
      await this.stopSessionAndWait(sessionId, undefined, { requireExit: true })
    }
  }

  hasActiveAntigravitySwarmRuntime(nativeSessionId: string): boolean {
    for (const session of this.sessions.values()) {
      if (
        !session.controlRevoked
        && session.antigravity?.acp.sessionId === nativeSessionId
        && session.antigravity.acp.isOpen
      ) {
        return true
      }
    }
    return false
  }

  async setAntigravityConfig(
    sessionId: string,
    config: { modelId?: string; effortLevel?: string },
  ): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session?.antigravity || session.controlRevoked || !session.antigravity.acp.isOpen) return false
    const acp = session.antigravity.acp
    session.antigravityConfigUpdateDepth = (session.antigravityConfigUpdateDepth ?? 0) + 1
    try {
      if (config.modelId) {
        await acp.setModel(config.modelId)
        if (this.sessions.get(sessionId) !== session) return false
        const supportedEfforts = acp.availableEfforts
        const previousEffort = session.runtimeSelection?.effortLevel
        const preservedEffort = supportedEfforts.length === 0
          ? undefined
          : acp.effortLevel
            ?? (previousEffort && supportedEfforts.includes(previousEffort) ? previousEffort : undefined)
        session.runtimeSelection = {
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: config.modelId,
          ...(preservedEffort ? { effortLevel: preservedEffort } : {}),
        }
        if (session.initMessage) {
          session.initMessage = { ...session.initMessage, model: acp.modelId ?? config.modelId }
        }
      }
      // Skip stale effortLevel when switching to a model without thought_level (e.g. Orchestrator).
      if (config.effortLevel && (!config.modelId || acp.hasEffortConfig)) {
        await acp.setEffortLevel(config.effortLevel)
        if (this.sessions.get(sessionId) !== session) return false
        session.runtimeSelection = {
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: config.modelId ?? session.runtimeSelection?.modelId ?? ANTIGRAVITY_DEFAULT_MODEL,
          effortLevel: config.effortLevel,
        }
      }
      if (this.sessions.get(sessionId) !== session) return false
      if (!config.modelId && !config.effortLevel) {
        session.runtimeSelection = {
          providerId: ANTIGRAVITY_PROVIDER_ID,
          modelId: session.runtimeSelection?.modelId ?? ANTIGRAVITY_DEFAULT_MODEL,
          ...(session.runtimeSelection?.effortLevel ? { effortLevel: session.runtimeSelection.effortLevel } : {}),
        }
      }
      if (session.initMessage) {
        session.initMessage = { ...session.initMessage, model: acp.modelId ?? session.runtimeSelection?.modelId ?? ANTIGRAVITY_DEFAULT_MODEL }
      }
      return true
    } finally {
      session.antigravityConfigUpdateDepth = Math.max(0, (session.antigravityConfigUpdateDepth ?? 1) - 1)
    }
  }

  async steerAntigravityMessage(
    sessionId: string,
    content: string,
    attachments?: AttachmentRef[],
    options?: { messageUuid?: string },
  ): Promise<'steered' | 'busy' | 'not_responding'> {
    if (migrationMaintenance.isActive) return 'busy'
    const userContent = await this.buildUserContent(content, sessionId, attachments)
    const session = this.sessions.get(sessionId)
    if (!session?.antigravity || session.controlRevoked || migrationMaintenance.isActive) {
      return 'not_responding'
    }
    if (!session.antigravity.isResponding) {
      return 'not_responding'
    }
    this.cancelAntigravityPromptSuggestion(sessionId, session)
    const steered = session.antigravity.steer(userContent, options?.messageUuid ?? crypto.randomUUID())
    if (steered) {
      session.antigravityLastTurnUserStarted = true
    }
    return steered ? 'steered' : 'busy'
  }

  async steerAntigravitySwarmMember(
    payload: AntigravitySwarmSteerPayload,
  ): Promise<AntigravitySwarmSteerResult> {
    let targetSessionId = payload.sessionId
    let session = targetSessionId ? this.sessions.get(targetSessionId) : undefined
    if (!session || session.antigravity?.acp.sessionId !== payload.nativeSessionId) {
      session = undefined
      for (const [id, candidate] of this.sessions.entries()) {
        if (candidate.antigravity?.acp.sessionId === payload.nativeSessionId) {
          targetSessionId = id
          session = candidate
          break
        }
      }
    }
    if (!targetSessionId || !session?.antigravity || session.controlRevoked || !session.antigravity.acp.isOpen) {
      return { routed: false, reason: 'unavailable' }
    }
    if (session.antigravity.isResponding) {
      const steerOutcome = await this.steerAntigravityMessage(targetSessionId, payload.formattedPrompt)
      if (steerOutcome === 'steered') {
        return {
          routed: true,
          delivery: 'steering',
          formattedPrompt: payload.formattedPrompt,
        }
      }
      if (steerOutcome === 'busy') {
        return { routed: false, reason: 'busy' }
      }
      // The active turn settled while preparing the steer; fall through to start a fresh turn.
    }
    const sent = await this.sendMessage(targetSessionId, payload.formattedPrompt)
    if (!sent) {
      return {
        routed: false,
        reason: session.antigravity.isResponding ? 'busy' : 'unavailable',
      }
    }
    const currentTargetId = targetSessionId
    const currentSession = session
    if (this.sessions.get(currentTargetId) === currentSession && !currentSession.controlRevoked) {
      this.handleSdkPayload(
        currentTargetId,
        JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'running' }),
      )
      const completion = currentSession.antigravity.pendingTurnCompletion
      if (completion) {
        void completion.finally(() => {
          if (this.sessions.get(currentTargetId) === currentSession && !currentSession.controlRevoked) {
            this.handleSdkPayload(
              currentTargetId,
              JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle' }),
            )
          }
        })
      }
    }
    return {
      routed: true,
      delivery: 'steering',
      formattedPrompt: payload.formattedPrompt,
    }
  }

  async resumeAntigravitySwarmSession(
    payload: AntigravitySwarmResumePayload,
  ): Promise<{ routed: boolean; error?: string }> {
    let targetSessionId = payload.sessionId
    let session = targetSessionId ? this.sessions.get(targetSessionId) : undefined
    if (!session || session.antigravity?.acp.sessionId !== payload.nativeSessionId) {
      session = undefined
      for (const [id, candidate] of this.sessions.entries()) {
        if (candidate.antigravity?.acp.sessionId === payload.nativeSessionId) {
          targetSessionId = id
          session = candidate
          break
        }
      }
    }
    if (!targetSessionId || !session?.antigravity || session.controlRevoked || !session.antigravity.acp.isOpen) {
      return { routed: false, error: 'Antigravity session is not running. Retry resuming the swarm.' }
    }
    if (session.antigravity.isResponding) {
      return { routed: false, error: 'Antigravity is already processing a turn. Wait for it to settle and retry.' }
    }
    const sent = await this.sendMessage(targetSessionId, payload.prompt, undefined, { synthetic: true })
    if (!sent) {
      return { routed: false, error: 'Could not deliver the swarm resume prompt to Antigravity.' }
    }
    const currentTargetId = targetSessionId
    const currentSession = session
    if (this.sessions.get(currentTargetId) === currentSession && !currentSession.controlRevoked) {
      this.handleSdkPayload(
        currentTargetId,
        JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'running' }),
      )
      const completion = currentSession.antigravity.pendingTurnCompletion
      if (completion) {
        void completion.finally(() => {
          if (this.sessions.get(currentTargetId) === currentSession && !currentSession.controlRevoked) {
            this.handleSdkPayload(
              currentTargetId,
              JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle' }),
            )
          }
        })
      }
    }
    return { routed: true }
  }

  async sendMessage(
    sessionId: string,
    content: string,
    attachments?: AttachmentRef[],
    options?: SendMessageOptions,
  ): Promise<boolean> {
    if (migrationMaintenance.isActive) return false
    const userContent = await this.buildUserContent(content, sessionId, attachments)
    let session = this.sessions.get(sessionId)
    if (session?.antigravity) {
      await session.antigravity.waitForCancelledTurn()
      if (this.sessions.get(sessionId) !== session || session.controlRevoked || migrationMaintenance.isActive || (options?.canSend && !options.canSend())) return false
      this.cancelAntigravityPromptSuggestion(sessionId, session)
      const sent = session.antigravity.send(userContent, options?.messageUuid ?? crypto.randomUUID())
      if (sent) {
        session.antigravityLastTurnUserStarted = options?.synthetic !== true
        options?.onCommitted?.()
      }
      return sent
    }
    if (session && !await this.refreshNetworkEnvironmentBeforeTurn(sessionId, session)) {
      return false
    }
    session = this.sessions.get(sessionId)
    if (session && !await this.refreshProviderCredentialsBeforeTurn(sessionId, session)) {
      return false
    }
    session = this.sessions.get(sessionId)
    if (session) {
      await this.refreshOfficialOAuthTokenBeforeTurn(sessionId, session)
    }
    // Building attachments and refreshing network settings or credentials
    // can all suspend this call. Stop may revoke the owning desktop turn while
    // one of those awaits is pending, so check ownership at the last possible
    // point before writing the user message to the SDK socket.
    if (migrationMaintenance.isActive || (options?.canSend && !options.canSend())) return false
    const sent = this.sendSdkMessage(sessionId, {
      type: 'user',
      ...(options?.messageUuid ? { uuid: options.messageUuid } : {}),
      message: {
        role: 'user',
        content: userContent,
      },
      parent_tool_use_id: null,
      session_id: '',
      ...(options?.synthetic ? { isSynthetic: true } : {}),
    })
    if (sent) options?.onCommitted?.()
    return sent
  }

  private async refreshProviderCredentialsBeforeTurn(
    sessionId: string,
    session: SessionProcess,
  ): Promise<boolean> {
    // ChatGPT and Grok CLIs read OAuth credentials from their token files directly.
    if (
      !session.providerId ||
      !session.providerAuth ||
      isOpenAIOfficialProviderId(session.providerId) ||
      isGrokOfficialProviderId(session.providerId)
    ) return true
    let env: Record<string, string>
    try {
      env = await this.providerService.getProviderRuntimeEnv(session.providerId)
    } catch {
      // A removed provider must not silently switch this session to another one.
      return this.sessions.get(sessionId) === session
    }
    if (this.sessions.get(sessionId) !== session) return false
    // A credential saved for a new address must never reach the old endpoint.
    if ((env.ANTHROPIC_BASE_URL ?? '') !== session.providerAuth.baseUrl) return true
    const apiKey = env.ANTHROPIC_API_KEY ?? ''
    const authToken = env.ANTHROPIC_AUTH_TOKEN ?? ''
    if (apiKey === session.providerAuth.apiKey && authToken === session.providerAuth.authToken) return true
    const sent = this.sendSdkMessage(sessionId, {
      type: 'update_environment_variables',
      variables: { ANTHROPIC_API_KEY: apiKey, ANTHROPIC_AUTH_TOKEN: authToken },
    })
    if (sent) session.providerAuth = { ...session.providerAuth, apiKey, authToken }
    return sent
  }

  private async refreshNetworkEnvironmentBeforeTurn(
    sessionId: string,
    session: SessionProcess,
  ): Promise<boolean> {
    // The session may pin a provider whose proxy override diverges from the
    // global network settings; the hot update must keep honoring it.
    const sessionProvider = session.providerId
      ? await this.providerService.getProvider(session.providerId).catch(() => null)
      : null
    const settings = resolveProviderNetworkSettings(
      await loadNetworkSettings(),
      sessionProvider?.proxy,
    )
    const baseEnv = await getProcessEnvWithTerminalShellEnvironment()
    const networkEnv = buildNetworkEnvironment(settings, baseEnv)
    const fingerprint = networkRoutingFingerprint(settings, {
      ...baseEnv,
      ...networkEnv,
    })

    if (this.sessions.get(sessionId) !== session) return false
    if (!session.networkRoutingFingerprint) {
      session.networkRoutingFingerprint = fingerprint
      return true
    }
    if (session.networkRoutingFingerprint === fingerprint) return true

    const noProxy = networkEnv.no_proxy || networkEnv.NO_PROXY || ''
    const variables: Record<string, string> = {
      ...networkEnv,
      NO_PROXY: noProxy,
      no_proxy: noProxy,
    }
    if (session.networkDerivedFirstTokenTimeout) {
      variables.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS = networkEnv.API_TIMEOUT_MS
    }
    // The CLI re-reads this per request, so the fix for #1307 must reach a
    // session that is already running — otherwise the user sees the 600s error,
    // raises the timeout, retries in the same conversation and hits it again.
    if (session.networkDerivedStreamMaxDuration) {
      variables.CLAUDE_STREAM_MAX_DURATION_MS = String(
        resolveStreamMaxDurationMs(networkEnv.API_TIMEOUT_MS),
      )
    }

    if (session.networkDerivedToolInputDuration) {
      variables.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS = String(
        resolveStreamToolInputDurationMs(networkEnv.API_TIMEOUT_MS),
      )
    }

    const sent = this.sendSdkMessage(sessionId, {
      type: 'update_environment_variables',
      variables,
    })
    if (sent && this.sessions.get(sessionId) === session) {
      session.networkRoutingFingerprint = fingerprint
    }
    return sent
  }

  async materializePermissionAttachments(
    sessionId: string,
    attachments?: AttachmentRef[],
  ): Promise<UserContentBlock[]> {
    if (!attachments || attachments.length === 0) return []
    const materialized = await this.materializeAttachments(sessionId, attachments)
    const blocks: UserContentBlock[] = []
    blocks.push(...materialized.imageBlocks)
    for (const metadataText of materialized.imageMetadataTexts) {
      blocks.push({ type: 'text', text: metadataText })
    }
    const fallbackMatches = [...materialized.pathPrefix.matchAll(/@"([^"]+)"/g)]
    for (const match of fallbackMatches) {
      const fallbackPath = match[1]?.trim()
      if (fallbackPath) {
        blocks.push({ type: 'text', text: `[Image source: ${fallbackPath}]` })
      }
    }
    if (blocks.length === 0) {
      throw new Error('Failed to materialize attached images')
    }
    return blocks
  }

  respondToPermission(
    sessionId: string,
    requestId: string,
    allowed: boolean,
    rule?: string,
    updatedInput?: Record<string, unknown>,
    denyMessage?: string,
    permissionUpdates?: unknown[],
    automaticQuestionAnswer = false,
    contentBlocks?: UserContentBlock[],
  ): boolean {
    const child = [...this.sessions.entries()].find(([, entry]) => entry.teamWorker?.parentSessionId === sessionId && entry.pendingPermissionRequests.has(requestId))
    if (child) return this.respondToPermission(child[0], requestId, allowed, rule, updatedInput, denyMessage, permissionUpdates, automaticQuestionAnswer, contentBlocks)
    const session = this.sessions.get(sessionId)
    if (session?.autoResolvedRequestIds?.has(requestId)) return false
    const pendingRequest = session?.pendingPermissionRequests.get(requestId)
    if (session?.antigravity) {
      if (session.controlRevoked || !session.antigravity.respond(requestId, allowed, updatedInput, rule, denyMessage)) return false
      this.clearAutoAnswerWait(pendingRequest)
      if (session.pendingPermissionRequests.delete(requestId)) powerActivityClock.changed()
      return true
    }
    this.clearAutoAnswerWait(pendingRequest)
    if (session) {
      if (session.pendingPermissionRequests.delete(requestId)) powerActivityClock.changed()
    }

    const extraBlocks = Array.isArray(contentBlocks) && contentBlocks.length > 0
      ? { contentBlocks }
      : {}

    return this.sendSdkMessage(sessionId, {
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: requestId,
        response: allowed
          ? {
              behavior: 'allow',
              updatedInput: pendingRequest?.toolName === 'AskUserQuestion' && !automaticQuestionAnswer
                ? stripAutomaticQuestionMarker(updatedInput ?? {})
                : updatedInput ?? {},
              ...extraBlocks,
              ...(Array.isArray(permissionUpdates) && permissionUpdates.length > 0
                ? { updatedPermissions: permissionUpdates }
                : rule === 'always' && pendingRequest
                ? {
                    updatedPermissions: [
                      ...normalizeSessionPermissionUpdates(
                        pendingRequest.permissionSuggestions,
                        pendingRequest.toolName,
                      ),
                    ],
                  }
                : {}),
            }
          : {
              behavior: 'deny',
              // No `interrupt`: the denial travels back to the model as a
              // tool_result so it can acknowledge the rejection and stop on its
              // own. Aborting the turn instead (#1051) kept the model from ever
              // seeing the denial, so a rejected tool ended the turn silently.
              // REJECT_MESSAGE carries the "STOP and wait for the user"
              // instruction that the abort used to enforce; 'User denied via UI'
              // was a debug string the model had no way to act on.
              // ExitPlanMode is the exception — rejecting it means "keep
              // planning", so the model is told to revise rather than stop.
              message: buildDenyMessage(pendingRequest?.toolName, denyMessage),
              ...extraBlocks,
            },
      },
    })
  }

  async setPermissionMode(sessionId: string, mode: string, timeoutMs = 10_000): Promise<boolean> {
    if (mode === 'plan' && (await sessionService.getSessionLaunchInfo(sessionId))?.agentProfile === 'lean') throw new Error('Plan mode is unavailable in lean sessions. Choose another permission mode.')
    const activeSession = this.sessions.get(sessionId)
    if (!activeSession) return false
    if (activeSession.antigravity) {
      if (activeSession.controlRevoked) return false
      this.trackPendingPermissionModeChange(sessionId, mode, 1)
      try {
        await activeSession.antigravity.acp.setPermissionMode(mode)
        if (this.sessions.get(sessionId) !== activeSession) return false
        activeSession.permissionMode = activeSession.antigravity.acp.permissionMode
        return true
      } finally {
        this.trackPendingPermissionModeChange(sessionId, mode, -1)
      }
    }
    this.trackPendingPermissionModeChange(sessionId, mode, 1)

    let confirmationSettled = false
    let confirmationTimeout: ReturnType<typeof setTimeout> | undefined
    let handleOutput: ((msg: any) => void) | undefined
    let rejectConfirmation: ((reason?: unknown) => void) | undefined
    const cleanupConfirmation = () => {
      if (confirmationTimeout !== undefined) clearTimeout(confirmationTimeout)
      if (handleOutput) this.removeOutputCallback(sessionId, handleOutput)
    }
    const cancelConfirmation = (reason: unknown) => {
      if (confirmationSettled) return
      confirmationSettled = true
      cleanupConfirmation()
      rejectConfirmation?.(reason)
    }
    const confirmation = new Promise<void>((resolve, reject) => {
      rejectConfirmation = reject
      handleOutput = (msg: any) => {
        if (
          msg?.type !== 'system' ||
          msg.subtype !== 'status' ||
          msg.permissionMode !== mode
        ) {
          return
        }

        confirmationSettled = true
        cleanupConfirmation()
        resolve()
      }
      this.onOutput(sessionId, handleOutput)
    })
    // requestControl can reject before the confirmation promise is awaited.
    // Attach a handler immediately so a later confirmation timeout is never unhandled.
    void confirmation.catch(() => undefined)

    try {
      const startedAt = Date.now()
      await this.requestControl(sessionId, {
        subtype: 'set_permission_mode',
        mode,
      }, timeoutMs)
      if (!confirmationSettled) {
        const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt))
        confirmationTimeout = setTimeout(() => {
          cancelConfirmation(new Error(`Timed out waiting for permission mode confirmation: ${mode}`))
        }, remainingMs)
      }
      await confirmation

      return this.sessions.has(sessionId)
    } catch (err) {
      cancelConfirmation(err)
      throw err
    } finally {
      this.trackPendingPermissionModeChange(sessionId, mode, -1)
    }
  }

  recordSessionPermissionMode(sessionId: string, mode: string): boolean {
    const session = this.sessions.get(sessionId)
    if (!session) return false
    session.permissionMode = mode
    session.persistedPermissionMode = mode
    return true
  }

  getPendingPermissionToolName(sessionId: string, requestId: string): string | undefined {
    return this.sessions.get(sessionId)?.pendingPermissionRequests.get(requestId)?.toolName
      ?? [...this.sessions.values()].find(child => child.teamWorker?.parentSessionId === sessionId && child.pendingPermissionRequests.has(requestId))?.pendingPermissionRequests.get(requestId)?.toolName
  }

  /**
   * In-process main-loop model switch via the SDK set_model control request.
   * Only the model name changes — provider env is fixed at process spawn, so
   * this is only valid when the target model belongs to the session's current
   * provider. The ack resolves before the CLI's next API request is built, so
   * sending this while the CLI is blocked on a permission decision is
   * race-free (unlike sending it after the allow response).
   */
  async setModel(sessionId: string, model: string, timeoutMs = 10_000): Promise<boolean> {
    const session = this.sessions.get(sessionId)
    if (!session) return false
    if (session.antigravity) {
      if (session.controlRevoked) return false
      await session.antigravity.acp.setModel(model)
      if (this.sessions.get(sessionId) !== session) return false
      session.runtimeSelection = { ...session.runtimeSelection, providerId: ANTIGRAVITY_PROVIDER_ID, modelId: model }
      return true
    }
    await this.requestControl(sessionId, {
      subtype: 'set_model',
      model,
    }, timeoutMs)
    if (this.sessions.get(sessionId) !== session) return false
    session.runtimeSelection = { ...session.runtimeSelection, providerId: session.providerId ?? null, modelId: model }
    return true
  }

  /** The process's acknowledged runtime, unaffected by a queued next-turn selection. */
  getSessionRuntimeSelection(sessionId: string): SessionRuntimeSelection | undefined {
    const session = this.sessions.get(sessionId)
    if (!session) return undefined
    const modelId = session.runtimeSelection?.modelId ?? session.initMessage?.model
    if (typeof modelId !== 'string' || !modelId) return undefined
    return { ...session.runtimeSelection, providerId: session.providerId ?? null, modelId }
  }

  setMaxThinkingTokens(sessionId: string, maxThinkingTokens: number | null): boolean {
    return this.sendSdkMessage(sessionId, {
      type: 'control_request',
      request_id: crypto.randomUUID(),
      request: {
        subtype: 'set_max_thinking_tokens',
        max_thinking_tokens: maxThinkingTokens,
      },
    })
  }

  /**
   * Next-prompt suggestions cost one extra model request per turn, so the CLI
   * only generates them while the user setting is on and a client that can
   * show them (the desktop composer) is watching the session. IM adapters,
   * the phone app and team workers never trigger the extra request.
   */
  setPromptSuggestionClientPresent(sessionId: string, present: boolean): void {
    if (present) this.promptSuggestionClientSessions.add(sessionId)
    else this.promptSuggestionClientSessions.delete(sessionId)
    this.syncPromptSuggestions(sessionId)
  }

  async refreshPromptSuggestionsSetting(): Promise<void> {
    this.promptSuggestionsSettingEnabled = await new SettingsService().getNextPromptSuggestionsEnabled()
    for (const sessionId of this.sessions.keys()) {
      this.syncPromptSuggestions(sessionId)
    }
  }

  private syncPromptSuggestions(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session) return
    const enabled = this.promptSuggestionsSettingEnabled &&
      !session.teamWorker &&
      !isSideChatId(sessionId) &&
      this.promptSuggestionClientSessions.has(sessionId)
    if ((session.promptSuggestionsEnabled ?? false) === enabled) return
    session.promptSuggestionsEnabled = enabled
    if (session.antigravity) {
      if (!enabled) {
        this.cancelAntigravityPromptSuggestion(sessionId, session)
      }
      return
    }
    this.sendSdkMessage(sessionId, {
      type: 'control_request',
      request_id: crypto.randomUUID(),
      request: { subtype: 'set_prompt_suggestions', enabled },
    })
  }

  private cancelAntigravityPromptSuggestion(sessionId: string, session?: SessionProcess): void {
    const target = session ?? this.sessions.get(sessionId)
    if (!target?.antigravity) return
    target.antigravitySuggestionEpoch = (target.antigravitySuggestionEpoch ?? 0) + 1
    target.antigravitySuggestionAbort?.abort()
    target.antigravitySuggestionAbort = undefined
    antigravityAuxSessionManager.cancelSuggestion(sessionId)
  }

  private maybeStartAntigravityPromptSuggestion(
    sessionId: string,
    session: SessionProcess,
    info: AntigravityTurnFinishedInfo,
  ): void {
    const userStarted = session.antigravityLastTurnUserStarted === true
    session.antigravityLastTurnUserStarted = false
    if (!session.promptSuggestionsEnabled) return
    if (isSideChatId(sessionId) || session.teamWorker) return
    if (!sessionService.shouldPersistSession()) return
    if (!userStarted || info.cancelled || info.failed || info.isCompact || !info.hadOutput) return
    if (info.permissionMode === 'plan' || session.permissionMode === 'plan') return
    if (session.pendingPermissionRequests.size > 0) return

    this.cancelAntigravityPromptSuggestion(sessionId, session)
    const epoch = (session.antigravitySuggestionEpoch ?? 0) + 1
    session.antigravitySuggestionEpoch = epoch
    const abort = new AbortController()
    session.antigravitySuggestionAbort = abort

    const generationId = crypto.randomUUID()
    const isStillCurrent = () =>
      this.sessions.get(sessionId) === session &&
      !session.controlRevoked &&
      session.promptSuggestionsEnabled === true &&
      session.antigravitySuggestionEpoch === epoch &&
      !abort.signal.aborted &&
      session.antigravity?.isResponding !== true

    this.handleSdkPayload(
      sessionId,
      JSON.stringify({
        type: 'system',
        subtype: 'prompt_suggestion_activity',
        generation_id: generationId,
        active: true,
        uuid: crypto.randomUUID(),
        session_id: sessionId,
      }),
    )

    void (async () => {
      try {
        const transcriptPath =
          (await sessionService.findSessionFile(sessionId))?.filePath ||
          (await sessionService.getSessionLaunchInfo(sessionId))?.filePath
        if (!isStillCurrent() || !transcriptPath) return
        const result = await antigravityAuxSessionManager.suggestNextPrompt({
          sessionId,
          workDir: session.workDir,
          transcriptPath,
          modelId: session.runtimeSelection?.modelId ?? session.antigravity?.acp.modelId,
          signal: abort.signal,
        })
        if (!result?.suggestion || !isStillCurrent()) return
        this.handleSdkPayload(
          sessionId,
          JSON.stringify({
            type: 'prompt_suggestion',
            suggestion: result.suggestion,
            uuid: crypto.randomUUID(),
            session_id: sessionId,
          }),
        )
      } catch (error) {
        if (!abort.signal.aborted) {
          console.warn(
            `[ConversationService] Antigravity prompt suggestion failed for ${sessionId}:`,
            error,
          )
        }
      } finally {
        if (session.antigravitySuggestionAbort === abort) {
          session.antigravitySuggestionAbort = undefined
        }
        this.trackPromptSuggestionActivity(session, generationId, false)
      }
    })()
  }

  setMaxThinkingTokensForActiveSessions(maxThinkingTokens: number | null): number {
    let sent = 0
    for (const sessionId of this.getActiveSessions()) {
      if (this.setMaxThinkingTokens(sessionId, maxThinkingTokens)) {
        sent += 1
      }
    }
    return sent
  }

  setFastMode(sessionId: string, enabled: boolean): boolean {
    return this.sendSdkMessage(sessionId, {
      type: 'control_request',
      request_id: crypto.randomUUID(),
      request: {
        subtype: 'set_fast_mode',
        enabled,
      },
    })
  }

  setFastModeForActiveSessions(enabled: boolean): number {
    let sent = 0
    for (const sessionId of this.getActiveSessions()) {
      const session = this.sessions.get(sessionId)
      if (session?.claudeFastModeEligible === false) continue
      if (this.setFastMode(sessionId, enabled)) {
        sent += 1
      }
    }
    return sent
  }

  pauseTeamWorkers(sessionId: string, cause: TeamRuntimePauseCause = 'user'): boolean {
    // Stop ends all team activity immediately, but an approved team that is
    // already working is paused rather than destroyed: the runtime marks its
    // members as stopped before their processes die, and a later message
    // from the lead or the user resumes each member from its own transcript.
    let pausedTeam = false
    const preservedSessionIds = new Set<string>()
    for (const listener of this.teamRuntimeListeners) {
      try {
        const result = listener.leadInterrupted?.(sessionId, cause)
        if (result === true) pausedTeam = true
        else if (result && typeof result === 'object') {
          if (result.paused) pausedTeam = true
          for (const id of result.preservedSessionIds ?? []) preservedSessionIds.add(id)
        }
      } catch (error) {
        console.error('[ConversationService] Team runtime interrupt hook failed', error)
      }
    }
    const childStops = [...this.sessions]
      .filter(([, child]) => child.teamWorker?.parentSessionId === sessionId)
      // A runtime interruption must not kill the members of an authorized
      // resume. The runtime reports those sessions; a user Stop preserves none.
      .filter(([childId]) => cause === 'user' || !preservedSessionIds.has(childId))
      .map(([childId]) => this.stopSessionAndWait(childId, undefined, { requireExit: true }))
    // Keep rejected physical-exit confirmations owned until the queued team
    // operation records its partial state; never report a vanished map as exit.
    const childrenStopped = Promise.allSettled(childStops)
    const stop = (this.teamStopOperations.get(sessionId) ?? Promise.resolve()).then(async () => {
      const runtime = await import('./teamPlanRuntime.js')
      await runtime.stopTeamPlanRuntimesForParent(sessionId, { pauseReleased: true, pauseCause: cause, pauseHeld: pausedTeam })
      await childrenStopped
    }).catch(error => {
      console.error('[ConversationService] Failed to revoke interrupted team launch', error)
    }).finally(() => {
      if (this.teamStopOperations.get(sessionId) === stop) this.teamStopOperations.delete(sessionId)
    })
    this.teamStopOperations.set(sessionId, stop)
    return pausedTeam
  }

  private pauseAntigravitySwarmOnInterrupt(
    sessionId: string,
    session: SessionProcess,
    nativeSessionId: string,
  ): void {
    if (session.antigravitySwarmPausePending) return
    if (!hasAntigravitySwarmOnDiskSync(nativeSessionId)) return
    session.antigravitySwarmPausePending = true
    const pauseToken = beginAntigravitySwarmPause(nativeSessionId)
    const stop = (this.teamStopOperations.get(sessionId) ?? Promise.resolve()).then(async () => {
      try {
        await session.antigravity?.waitForCancelledTurn()
        if (this.sessions.get(sessionId) === session) {
          await this.stopSessionAndWait(sessionId, undefined, { requireExit: true })
        }
        const boardMaxSeq = await readAntigravitySwarmBoardMaxSeq(nativeSessionId)
        completeAntigravitySwarmPause(nativeSessionId, pauseToken, { boardMaxSeq })
      } catch (error) {
        const message = `Could not confirm Antigravity swarm stop: ${error instanceof Error ? error.message : String(error)}. Pause again before resuming.`
        completeAntigravitySwarmPause(nativeSessionId, pauseToken, { error: message })
      } finally {
        session.antigravitySwarmPausePending = false
      }
    }).finally(() => {
      if (this.teamStopOperations.get(sessionId) === stop) {
        this.teamStopOperations.delete(sessionId)
      }
    })
    this.teamStopOperations.set(sessionId, stop)
  }

  sendInterrupt(sessionId: string, options?: { teamPauseCause?: TeamRuntimePauseCause }): boolean {
    const session = this.sessions.get(sessionId)
    if (session?.antigravity) {
      if (session.controlRevoked) return false
      this.cancelAntigravityPromptSuggestion(sessionId, session)
      const nativeSessionId = session.antigravity.acp.sessionId
      const cancelled = session.antigravity.cancel()
      this.pauseAntigravitySwarmOnInterrupt(sessionId, session, nativeSessionId)
      return cancelled
    }
    const pausedTeam = this.pauseTeamWorkers(sessionId, options?.teamPauseCause ?? 'user')
    // A paused team's lead also holds the mail its members sent before the
    // Stop until the user speaks again; acting on it would start lead turns,
    // and restart members, that the user just stopped.
    return this.sendSdkMessage(sessionId, {
      type: 'control_request',
      request_id: crypto.randomUUID(),
      request: { subtype: pausedTeam ? 'team_plan_pause' : 'interrupt' },
    })
  }

  async waitForTeamWorkersStopped(sessionId: string): Promise<void> {
    await this.teamStopOperations.get(sessionId)
  }

  private isControlChannelReady(session: SessionProcess): boolean {
    return Boolean(session.sdkSocket)
  }

  private async waitForControlChannelReady(
    sessionId: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const startedAt = Date.now()
    const checkReady = () => {
      if (signal?.aborted) throw controlRequestAbortReason(signal)
      const session = this.sessions.get(sessionId)
      if (!session || session.controlRevoked) {
        throw new Error('CLI session is not running')
      }
      return this.isControlChannelReady(session)
    }

    while (true) {
      if (checkReady()) return
      const remainingMs = timeoutMs - (Date.now() - startedAt)
      if (remainingMs <= 0) break
      await waitForControlPoll(Math.min(CONTROL_READY_POLL_MS, remainingMs), signal)
    }

    if (checkReady()) return
    throw new Error('Timed out waiting for CLI control channel to become ready')
  }

  async requestControl(
    sessionId: string,
    request: Record<string, unknown>,
    timeoutMs = 10_000,
    signal?: AbortSignal,
    canSend?: () => boolean,
    beforeSend?: () => Promise<boolean>,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) {
      return Promise.reject(controlRequestAbortReason(signal))
    }
    const activeSession = this.sessions.get(sessionId)
    if (!activeSession) {
      return Promise.reject(new Error('CLI session is not running'))
    }
    if (activeSession.antigravity) {
      if (request.subtype === 'get_context_usage') {
        return activeSession.antigravity.getContextUsageSnapshot()
      }
      if (request.subtype === 'get_session_usage') {
        return activeSession.antigravity.getSessionUsageSnapshot()
      }
      if (request.subtype === 'enqueue_session_message') {
        if (request.sender_session_id !== sessionId) {
          throw new AntigravityError(
            'ANTIGRAVITY_UNSUPPORTED',
            'Cross-session collaboration messages are unavailable in an Antigravity session.',
          )
        }
        if (request.start_if_idle !== true) {
          return { status: 'busy' }
        }
        const text = typeof request.text === 'string' ? request.text : ''
        if (!text.trim()) {
          return { status: 'rejected', error: 'Empty session message' }
        }
        if (timeoutMs > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined
          let onAbort: (() => void) | undefined
          try {
            await Promise.race([
              activeSession.antigravity.waitForCancelledTurn(),
              new Promise<void>((_resolve, reject) => {
                timer = setTimeout(() => reject(new Error('Timed out waiting for Antigravity turn cancellation')), timeoutMs)
                if (signal) {
                  onAbort = () => reject(controlRequestAbortReason(signal))
                  signal.addEventListener('abort', onAbort, { once: true })
                }
              }),
            ])
          } finally {
            if (timer) clearTimeout(timer)
            if (signal && onAbort) signal.removeEventListener('abort', onAbort)
          }
        } else {
          await activeSession.antigravity.waitForCancelledTurn()
        }
        if (signal?.aborted) {
          throw controlRequestAbortReason(signal)
        }
        if (
          this.sessions.get(sessionId) !== activeSession ||
          activeSession.controlRevoked ||
          migrationMaintenance.isActive ||
          (canSend && !canSend())
        ) {
          return { status: 'cancelled' }
        }
        if (beforeSend && !(await beforeSend())) {
          return { status: 'cancelled' }
        }
        if (signal?.aborted) {
          throw controlRequestAbortReason(signal)
        }
        if (
          this.sessions.get(sessionId) !== activeSession ||
          activeSession.controlRevoked ||
          migrationMaintenance.isActive ||
          (canSend && !canSend())
        ) {
          return { status: 'cancelled' }
        }
        const rawMessageId = typeof request.message_id === 'string' ? request.message_id.trim() : ''
        const replayUuid = rawMessageId ? sessionMessageUuid(rawMessageId) : crypto.randomUUID()
        this.cancelAntigravityPromptSuggestion(sessionId, activeSession)
        const sent = activeSession.antigravity.send([{ type: 'text', text }], replayUuid)
        if (sent) {
          activeSession.antigravityLastTurnUserStarted = false
        }
        return sent ? { status: 'queued' } : { status: 'busy' }
      }
      if (request.subtype === 'stop_task') {
        throw new AntigravityError(
          'ANTIGRAVITY_UNSUPPORTED',
          'Stopping an individual subagent is not supported in Antigravity sessions. Stop the active turn instead.',
        )
      }
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', 'This Claude Code action is unavailable in an Antigravity session.')
    }

    const subtype = String(request.subtype ?? 'control')
    const channelWaitStartedAt = Date.now()
    try {
      await this.waitForControlChannelReady(sessionId, timeoutMs, signal)
    } catch (error) {
      const current = this.sessions.get(sessionId)
      if (current === activeSession) {
        current.lastControlFailure = {
          subtype,
          phase: 'wait_channel_ready',
          channelWaitMs: Date.now() - channelWaitStartedAt,
          sdkConnected: Boolean(current.sdkSocket),
          sdkConnectedAt: current.sdkConnectedAt ?? null,
          lastSdkDisconnect: current.lastSdkDisconnect ?? null,
        }
      }
      throw error
    }
    const channelWaitMs = Date.now() - channelWaitStartedAt
    const session = this.sessions.get(sessionId)
    if (!session) {
      throw new Error('CLI session is not running')
    }
    if (request.subtype === 'enqueue_scheduled_task') {
      // Scheduled work starts a user turn through the control channel. A live
      // CLI must receive changed provider proxy/timeouts just like sendMessage.
      // Refresh before the durable delivery receipt, and recheck ownership after
      // the asynchronous settings read so cancellation cannot enqueue stale work.
      if (signal?.aborted) throw controlRequestAbortReason(signal)
      if (canSend && !canSend()) throw new Error('Scheduled delivery was cancelled')
      if (!await this.refreshNetworkEnvironmentBeforeTurn(sessionId, session)) {
        throw new Error('CLI session is not running')
      }
      if (signal?.aborted) throw controlRequestAbortReason(signal)
      if (this.sessions.get(sessionId) !== session || (canSend && !canSend())) {
        throw new Error('Scheduled delivery was cancelled')
      }
    }
    if (beforeSend && !await beforeSend()) throw new Error('Scheduled task changed before delivery')
    // Keep the control-response timeout independent from how long the process
    // took to connect its SDK WebSocket during cold startup.
    const responseTimeoutMs = Math.max(1, timeoutMs)
    const responseStartedAt = Date.now()
    const requestId = crypto.randomUUID()
    return new Promise((resolve, reject) => {
      let settled = false
      let timeout: ReturnType<typeof setTimeout>

      const finish = (fn: () => void) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        signal?.removeEventListener('abort', handleAbort)
        session.outputCallbacks = session.outputCallbacks.filter((entry) => entry !== handleOutput)
        session.pendingControlRequests?.delete(requestId)
        fn()
      }

      const handleAbort = () => {
        finish(() => reject(controlRequestAbortReason(signal!)))
      }

      const handleOutput = (msg: any) => {
        if (
          msg?.type !== 'control_response' ||
          msg.response?.request_id !== requestId
        ) {
          return
        }

        if (msg.response.subtype === 'error') {
          finish(() => reject(new Error(String(msg.response.error || 'Control request failed'))))
          return
        }

        finish(() => resolve(
          msg.response.response && typeof msg.response.response === 'object'
            ? msg.response.response as Record<string, unknown>
            : {},
        ))
      }

      timeout = setTimeout(() => {
        session.lastControlFailure = {
          subtype,
          phase: 'wait_response',
          channelWaitMs,
          responseWaitMs: Date.now() - responseStartedAt,
          sdkConnected: Boolean(session.sdkSocket),
          sdkConnectedAt: session.sdkConnectedAt ?? null,
          lastSdkDisconnect: session.lastSdkDisconnect ?? null,
        }
        finish(() => reject(new Error(
          `Timed out waiting for ${subtype} response`,
        )))
      }, responseTimeoutMs)
      session.outputCallbacks.push(handleOutput)
      const pendingControlRequests = session.pendingControlRequests ?? new Map<string, (reason: Error) => void>()
      session.pendingControlRequests = pendingControlRequests
      pendingControlRequests.set(requestId, (reason) => {
        if (reason.message.startsWith('CLI SDK connection closed')) {
          session.lastControlFailure = {
            subtype,
            phase: 'sdk_disconnected',
            channelWaitMs,
            responseWaitMs: Date.now() - responseStartedAt,
            sdkConnected: Boolean(session.sdkSocket),
            sdkConnectedAt: session.sdkConnectedAt ?? null,
            lastSdkDisconnect: session.lastSdkDisconnect ?? null,
          }
        }
        finish(() => reject(reason))
      })
      signal?.addEventListener('abort', handleAbort, { once: true })
      if (signal?.aborted) {
        handleAbort()
        return
      }
      const allowed = (!canSend || canSend()) && this.sessions.get(sessionId) === session
      const channelOpen = this.isControlChannelReady(session)
      const sent = allowed && channelOpen && this.sendSdkMessage(sessionId, {
        type: 'control_request',
        request_id: requestId,
        request,
      })
      if (!sent) {
        session.lastControlFailure = {
          subtype,
          phase: 'send',
          channelWaitMs,
          responseWaitMs: Date.now() - responseStartedAt,
          sdkConnected: Boolean(session.sdkSocket),
          sdkConnectedAt: session.sdkConnectedAt ?? null,
          lastSdkDisconnect: session.lastSdkDisconnect ?? null,
        }
        finish(() => reject(new Error(
          allowed && !channelOpen
            ? this.buildSdkDisconnectMessage(session, session.lastSdkDisconnect)
            : 'CLI session is not running',
        )))
      }
    })
  }

  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }

  isAntigravitySession(sessionId: string): boolean {
    return Boolean(this.sessions.get(sessionId)?.antigravity)
  }

  /** Team workers report through their lead: their requests already count there. */
  isTeamWorkerSession(sessionId: string): boolean {
    return Boolean(this.sessions.get(sessionId)?.teamWorker)
  }

  getSessionWorkDir(sessionId: string): string {
    const session = this.sessions.get(sessionId)
    return session?.workDir || ''
  }

  updateSessionWorkDir(sessionId: string, workDir: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || !workDir.trim()) return
    session.workDir = workDir
  }

  getSessionPermissionMode(sessionId: string): string {
    const session = this.sessions.get(sessionId)
    return session?.antigravity?.acp.permissionMode || session?.permissionMode || 'default'
  }

  getPersistedSessionPermissionMode(sessionId: string): string | undefined {
    const session = this.sessions.get(sessionId)
    if (!session) return undefined
    return session.persistedPermissionMode ?? session.permissionMode
  }

  getPendingPermissionRequests(
    sessionId: string,
    options?: { includeTeamWorkers?: boolean },
  ): PendingPermissionRequest[] {
    const session = this.sessions.get(sessionId)
    if (!session) return []

    const includeTeamWorkers = options?.includeTeamWorkers ?? true
    const entries = includeTeamWorkers
      ? [
          ...session.pendingPermissionRequests.entries(),
          ...[...this.sessions.values()]
            .filter(child => child.teamWorker?.parentSessionId === sessionId)
            .flatMap(child => [...child.pendingPermissionRequests.entries()]),
        ]
      : [...session.pendingPermissionRequests.entries()]

    return entries.map(([requestId, request]) => ({
      requestId,
      ...(request.agentId ? { agentId: request.agentId } : {}),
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
    }))
  }

  authorizeSdkConnection(
    sessionId: string,
    token: string | null | undefined,
  ): boolean {
    const session = this.sessions.get(sessionId)
    return Boolean(session && !session.controlRevoked && token && token === session.sdkToken)
  }

  attachSdkConnection(
    sessionId: string,
    socket: { send(data: string): void },
  ): boolean {
    const session = this.sessions.get(sessionId)
    if (!session || session.controlRevoked || session.antigravity) return false

    session.sdkSocket = socket
    session.sdkConnectedAt = Date.now()
    session.resolveSdkAttached?.()
    session.resolveSdkAttached = null
    while (session.pendingOutbound.length > 0) {
      const line = session.pendingOutbound.shift()
      if (line) {
        socket.send(line)
      }
    }
    return true
  }

  detachSdkConnection(
    sessionId: string,
    socket: { send(data: string): void },
    closeInfo?: { code?: number; reason?: string },
  ): void {
    const session = this.sessions.get(sessionId)
    if (session?.sdkSocket !== socket) return
    session.sdkSocket = null
    const disconnectInfo = {
      at: Date.now(),
      ...(closeInfo?.code !== undefined ? { code: closeInfo.code } : {}),
      ...(closeInfo?.reason ? { reason: closeInfo.reason } : {}),
    }
    session.lastSdkDisconnect = disconnectInfo
    if (session.controlRevoked) return
    const pending = session.pendingControlRequests
    if (!pending || pending.size === 0) return

    const inflight = [...pending.entries()]
    const rejectDisconnected = () => {
      if (this.sessions.get(sessionId) !== session || session.controlRevoked) return
      const error = new Error(this.buildSdkDisconnectMessage(session, disconnectInfo))
      for (const [requestId, cancel] of inflight) {
        if (pending.get(requestId) !== cancel) continue
        pending.delete(requestId)
        cancel(error)
      }
    }

    const procExited = session.proc?.exited
    if (!procExited || typeof procExited.then !== 'function') {
      rejectDisconnected()
      return
    }

    void (async () => {
      let exited = false
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        exited = await Promise.race([
          procExited.then(() => true, () => true),
          new Promise<boolean>((resolve) => {
            timer = setTimeout(() => resolve(false), SDK_DISCONNECT_EXIT_GRACE_MS)
            timer.unref?.()
          }),
        ])
      } finally {
        if (timer) clearTimeout(timer)
      }
      if (exited && session.exitHandled) {
        await session.exitHandled.catch(() => undefined)
      }
      rejectDisconnected()
    })()
  }

  private buildSdkDisconnectMessage(
    session: SessionProcess,
    disconnectInfo?: { code?: number; reason?: string } | null,
  ): string {
    const closeSuffix = disconnectInfo?.code !== undefined
      ? ` (${disconnectInfo.code}${disconnectInfo.reason ? `: ${disconnectInfo.reason}` : ''})`
      : ''
    const captured = this.buildCapturedProcessOutputDetail(session)
    return captured
      ? `CLI SDK connection closed before the control request completed${closeSuffix}: ${captured}`
      : `CLI SDK connection closed before the control request completed${closeSuffix}`
  }

  /**
   * CLI 的 WebSocketTransport 在每次重连成功后会把它的整个发送缓冲区重放一遍，
   * 并且明确假定「The server deduplicates by UUID」
   * （src/cli/transports/WebSocketTransport.ts:204）。这个契约以前没有实现：
   * 笔记本睡眠导致连接断开后（该 transport 有专门的睡眠检测，会无限重置重连预算），
   * CLI 重连时会把最多 1000 条**早已完成**的消息重新推上来，server 原样转发给前端，
   * 前端便把一整轮结束很久的对话当成实时输出重新渲染一遍 —— 表现为满屏「已思考」。
   *
   * 只有带 uuid 的消息才会进入 CLI 的重放缓冲（同文件 write()），所以这里也只按
   * uuid 判重；没有 uuid 的消息（如 control_request）本就不会被重放，照常处理。
   */
  private isReplayedSdkMessage(session: SessionProcess, msg: any): boolean {
    const uuid = typeof msg?.uuid === 'string' ? msg.uuid : ''
    if (!uuid) return false

    // 会话对象并非只有 startSession 一条构造路径，缺字段时按空集合起步而不是抛错。
    const seen = session.seenSdkMessageUuids ?? new Set<string>()
    session.seenSdkMessageUuids = seen
    if (seen.has(uuid)) return true

    if (seen.size >= MAX_SEEN_SDK_MESSAGE_UUIDS) {
      // Set 保持插入顺序，最早进来的就是最该淘汰的。
      const oldest = seen.values().next().value
      if (oldest !== undefined) seen.delete(oldest)
    }
    seen.add(uuid)
    return false
  }

  handleSdkPayload(
    sessionId: string,
    rawPayload: string,
    options?: HandleSdkPayloadOptions,
  ): void {
    const session = this.sessions.get(sessionId)
    if (!session || session.controlRevoked) return

    const lines = rawPayload
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)

    for (const line of lines) {
      try {
        const msg = JSON.parse(line)
        if (this.isReplayedSdkMessage(session, msg)) continue
        if (msg?.type === 'system' && msg.subtype === 'prompt_suggestion_activity') {
          const activity = SDKPromptSuggestionActivityMessageSchema().safeParse(msg)
          if (activity.success) {
            this.trackPromptSuggestionActivity(session, activity.data.generation_id, activity.data.active)
          }
          continue
        }
        if (
          msg?.type === 'system' &&
          msg.subtype === 'api_retry' &&
          Number(msg.error_status) === 401
        ) {
          this.recoverOfficialOAuthAfter401(sessionId, session)
        }
        if (
          msg?.type === 'control_request' &&
          msg.request?.subtype === 'can_use_tool' &&
          typeof msg.request_id === 'string' &&
          options?.canAcceptPermissionRequest?.(msg) === false
        ) {
          // Stop may win while a permission request is already queued on the
          // SDK transport. Reject it at the service boundary so it is neither
          // persisted as pending nor replayed to a reconnecting renderer.
          this.respondToPermission(sessionId, msg.request_id, false)
          continue
        }
        this.retainSdkMessage(session, msg, Buffer.byteLength(line, 'utf-8'))
        const sdkError = this.extractSdkErrorEvent(msg)
        if (sdkError) {
          void diagnosticsService.recordEvent({
            type: sdkError.type,
            // A retry the CLI is still attempting is a recoverable state, not an error; the
            // exhausted request is recorded separately as an error.
            severity: sdkError.type === 'sdk_api_retry' ? 'info' : 'error',
            sessionId,
            summary: sdkError.summary,
            details: sdkError.details,
          })
          if (sdkError.type === 'sdk_api_retry') {
            void traceCaptureService.recordEvent({
              sessionId,
              phase: 'api_retry',
              severity: 'warning',
              title: 'API request retry',
              message: sdkError.summary,
              metadata: sdkError.details,
            }).catch(() => {})
          }
        }
        if (msg?.type === 'system' && msg.subtype === 'init') {
          session.initMessage = msg
        }
        if (
          msg?.type === 'control_request' &&
          msg.request?.subtype === 'can_use_tool' &&
          typeof msg.request_id === 'string'
        ) {
          const request: TrackedPermissionRequest = {
            toolName:
              typeof msg.request.tool_name === 'string'
                ? msg.request.tool_name
                : 'Unknown',
            agentId: session.teamWorker ? `${session.teamWorker.name}@${session.teamWorker.teamName}` : typeof msg.request.agent_id === 'string' && msg.request.agent_id.trim()
              ? msg.request.agent_id.trim()
              : undefined,
            toolUseId:
              typeof msg.request.tool_use_id === 'string' && msg.request.tool_use_id.trim()
                ? msg.request.tool_use_id
                : undefined,
            input: stripAutomaticQuestionMarker(
              msg.request.input && typeof msg.request.input === 'object'
                ? (msg.request.input as Record<string, unknown>)
                : {},
            ),
            description:
              typeof msg.request.description === 'string' && msg.request.description.trim()
                ? msg.request.description
                : undefined,
            displayName: session.teamWorker ? session.teamWorker.name :
              typeof msg.request.display_name === 'string' && msg.request.display_name.trim()
                ? msg.request.display_name.trim()
                : undefined,
            antigravityToolName:
              typeof msg.request.antigravity_tool_name === 'string' && msg.request.antigravity_tool_name.trim()
                ? msg.request.antigravity_tool_name.trim()
                : undefined,
            subagentName:
              typeof msg.request.subagent_name === 'string' && msg.request.subagent_name.trim()
                ? msg.request.subagent_name.trim()
                : undefined,
            supportsAllowAlways:
              typeof msg.request.supports_allow_always === 'boolean'
                ? msg.request.supports_allow_always
                : undefined,
            allowAlwaysLabel:
              typeof msg.request.allow_always_label === 'string' && msg.request.allow_always_label.trim()
                ? msg.request.allow_always_label.trim()
                : undefined,
            permissionSuggestions: Array.isArray(msg.request.permission_suggestions)
              ? msg.request.permission_suggestions
              : undefined,
            autoAnswerCreatedAt: Date.now(),
          }
          this.clearAutoAnswerWait(session.pendingPermissionRequests.get(msg.request_id))
          session.pendingPermissionRequests.set(msg.request_id, request)
          powerActivityClock.changed()
          if (!session.antigravity) void this.scheduleAutoQuestionAnswer(sessionId, session, msg.request_id, request)
        }
        if (
          (msg?.type === 'control_cancel_request' || msg?.type === 'control_response') &&
          typeof msg.request_id === 'string'
        ) {
          this.clearAutoAnswerWait(session.pendingPermissionRequests.get(msg.request_id))
          if (session.pendingPermissionRequests.delete(msg.request_id)) powerActivityClock.changed()
        }
        if (
          msg?.type === 'control_response' &&
          typeof msg.response?.request_id === 'string'
        ) {
          this.clearAutoAnswerWait(session.pendingPermissionRequests.get(msg.response.request_id))
          if (session.pendingPermissionRequests.delete(msg.response.request_id)) powerActivityClock.changed()
        }
        if (session.teamWorker && msg?.type === 'control_request' && msg.request?.subtype === 'can_use_tool') {
          this.forwardTeamWorkerPermission(sessionId, session, msg)
        }
        this.notifyOutputCallbacks(sessionId, session.outputCallbacks, msg)
      } catch {
        console.warn(
          `[ConversationService] Ignoring malformed SDK payload for ${sessionId}`,
        )
      }
    }
  }

  hasPromptSuggestionPowerActivity(): boolean {
    return this.promptSuggestionWorkOwners.size > 0
  }

  private trackPromptSuggestionActivity(session: SessionProcess, generationId: string, active: boolean): void {
    if (session.promptSuggestionExited || session.proc.exitCode != null) return
    if (!session.promptSuggestionGenerations) {
      if (!active) return
      session.promptSuggestionGenerations = new Set()
      void session.proc.exited.then(() => {
        session.promptSuggestionExited = true
        session.promptSuggestionGenerations?.clear()
        if (this.promptSuggestionWorkOwners.delete(session)) powerActivityClock.changed()
      }, () => {})
    }
    const generations = session.promptSuggestionGenerations
    if (active) {
      if (generations.has(generationId)) return
      generations.add(generationId)
      this.promptSuggestionWorkOwners.add(session)
    } else {
      if (!generations.delete(generationId)) return
      if (generations.size === 0) this.promptSuggestionWorkOwners.delete(session)
    }
    powerActivityClock.changed()
  }

  private notifyOutputCallbacks(
    sessionId: string,
    callbacks: Array<(msg: any) => void>,
    message: any,
  ): void {
    for (const callback of [...callbacks]) {
      try {
        callback(message)
      } catch (error) {
        console.warn(
          `[ConversationService] Output callback failed for ${sessionId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
      }
    }
  }

  private retainSdkMessage(
    session: SessionProcess,
    message: any,
    rawBytes: number,
  ): void {
    const retainedMessage = rawBytes <= MAX_CAPTURED_SDK_MESSAGE_BYTES
      ? message
      : this.compactSdkMessageForRetention(message, rawBytes)
    const retainedBytes = this.capturedSdkMessageBytes(retainedMessage)
    let totalBytes = session.sdkMessageBytes
      ?? session.sdkMessages.reduce(
        (total, existing) => total + this.capturedSdkMessageBytes(existing),
        0,
      )

    session.sdkMessages.push(retainedMessage)
    totalBytes += retainedBytes
    while (
      session.sdkMessages.length > MAX_CAPTURED_SDK_MESSAGES
      || totalBytes > MAX_CAPTURED_SDK_TOTAL_BYTES
    ) {
      const removed = session.sdkMessages.shift()
      if (removed === undefined) break
      totalBytes -= this.capturedSdkMessageBytes(removed)
    }
    session.sdkMessageBytes = Math.max(0, totalBytes)
  }

  private capturedSdkMessageBytes(message: any): number {
    return Buffer.byteLength(JSON.stringify(message), 'utf-8')
  }

  private compactSdkMessageForRetention(message: any, originalBytes: number): Record<string, unknown> {
    if (!message || typeof message !== 'object') {
      return { type: 'unknown', truncated: true, originalBytes }
    }

    const compact: Record<string, unknown> = {
      type: typeof message.type === 'string' ? message.type : 'unknown',
      truncated: true,
      originalBytes,
    }
    if (typeof message.subtype === 'string') compact.subtype = message.subtype
    if (typeof message.is_error === 'boolean') compact.is_error = message.is_error
    if (typeof message.isApiErrorMessage === 'boolean') {
      compact.isApiErrorMessage = message.isApiErrorMessage
    }
    for (const field of ['status', 'error', 'result'] as const) {
      const value = this.truncateSdkDiagnosticText(message[field])
      if (value !== undefined) compact[field] = value
    }
    if (Array.isArray(message.errors)) {
      compact.errors = message.errors
        .slice(0, 5)
        .map((value: unknown) => this.truncateSdkDiagnosticText(value))
        .filter((value: string | undefined): value is string => value !== undefined)
    }

    const assistantText = this.extractAssistantText(message)
    if (assistantText) {
      compact.message = {
        content: [{
          type: 'text',
          text: this.truncateSdkDiagnosticText(assistantText),
        }],
      }
    } else {
      const messageText = this.truncateSdkDiagnosticText(message.message)
      if (messageText !== undefined) compact.message = messageText
    }
    return compact
  }

  private truncateSdkDiagnosticText(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    if (Buffer.byteLength(value, 'utf-8') <= MAX_CAPTURED_SDK_DIAGNOSTIC_TEXT_BYTES) {
      return value
    }
    const prefixBytes = Buffer.from(
      value.slice(0, MAX_CAPTURED_SDK_DIAGNOSTIC_TEXT_BYTES),
      'utf-8',
    )
    const truncated = prefixBytes
      .subarray(0, MAX_CAPTURED_SDK_DIAGNOSTIC_TEXT_BYTES)
      .toString('utf-8')
      .replace(/\uFFFD$/, '')
    return `${truncated}\n[truncated]`
  }

  private cancelPendingControlRequests(
    session: SessionProcess,
    reason = new Error('CLI session stopped'),
  ): void {
    if (session.teamWorker) {
      const parent = this.sessions.get(session.teamWorker.parentSessionId)
      if (parent) {
        for (const requestId of session.pendingPermissionRequests.keys()) {
          this.notifyOutputCallbacks(session.teamWorker.parentSessionId, parent.outputCallbacks, { type: 'control_cancel_request', request_id: requestId })
        }
      }
    }
    const pending = session.pendingControlRequests
    if (!pending || pending.size === 0) return
    for (const cancel of [...pending.values()]) {
      cancel(reason)
    }
    pending.clear()
  }

  /**
   * `keepTeamWorkers` is for restarting a lead's process (runtime or
   * permission change): approved team members are independent processes and
   * keep working while the lead's process is replaced.
   */
  stopSession(sessionId: string, options?: { keepTeamWorkers?: boolean }): void {
    if (!options?.keepTeamWorkers) {
      for (const [childId, child] of this.sessions) {
        if (child.teamWorker?.parentSessionId === sessionId) this.stopSession(childId)
      }
    }
    const session = this.sessions.get(sessionId)
    if (!session) return

    this.cancelAntigravityPromptSuggestion(sessionId, session)
    this.cancelPendingControlRequests(session)
    this.clearSessionAutoAnswerWaits(session)
    this.sessions.delete(sessionId)
    void session.antigravityBridge?.close()
    void session.antigravityBrowserUseBridge?.close()
    void session.antigravitySessionReferenceBridge?.close()
    void session.antigravityThemeDiyBridge?.close()
    if (session.antigravity && !isSideChatId(sessionId)) {
      void antigravityAuxSessionManager.disposeSession(sessionId)
    }
    this.killProcess(sessionId, session)
  }

  async stopSessionAndWait(
    sessionId: string,
    timeoutMs = DESKTOP_CLI_GRACEFUL_SHUTDOWN_TIMEOUT_MS,
    options?: {
      keepTeamWorkers?: boolean
      requireExit?: boolean
      failureDiagnostic?: StopSessionFailureDiagnostic
    },
  ): Promise<void> {
    const pending = this.sessionStopPromises.get(sessionId)
    if (pending) return pending
    const operation = this.stopSessionAndWaitOnce(sessionId, timeoutMs, options)
    this.sessionStopPromises.set(sessionId, operation)
    try { await operation }
    finally {
      if (this.sessionStopPromises.get(sessionId) === operation) this.sessionStopPromises.delete(sessionId)
    }
  }

  private async stopSessionAndWaitOnce(
    sessionId: string,
    timeoutMs: number,
    options?: {
      keepTeamWorkers?: boolean
      requireExit?: boolean
      failureDiagnostic?: StopSessionFailureDiagnostic
    },
  ): Promise<void> {
    if (!options?.keepTeamWorkers) {
      for (const [childId, child] of this.sessions) {
        if (child.teamWorker?.parentSessionId === sessionId) await this.stopSessionAndWait(childId, timeoutMs, options)
      }
    }
    const session = this.sessions.get(sessionId)
    if (!session) return

    session.controlRevoked = true
    session.pendingOutbound.length = 0
    this.cancelAntigravityPromptSuggestion(sessionId, session)
    this.cancelPendingControlRequests(session)
    this.clearSessionAutoAnswerWaits(session)
    session.pendingPermissionRequests.clear()
    if (!options?.requireExit) this.sessions.delete(sessionId)
    if (session.antigravity && isSideChatId(sessionId)) {
      session.antigravity.cancel()
      await session.antigravity.acp.closeSession(1_000)
    }
    try {
      await this.stopProcessAndWait(sessionId, session, timeoutMs, options?.requireExit)
    } finally {
      if (options?.failureDiagnostic) {
        const snapshot = this.collectSessionFailureDiagnostics(session)
        options.failureDiagnostic.onCaptured?.(snapshot)
        this.recordControlledStopFailureDiagnostics(sessionId, session, options.failureDiagnostic, snapshot)
      }
    }
    await Promise.allSettled([
      session.antigravityBridge?.close(),
      session.antigravityBrowserUseBridge?.close(),
      session.antigravitySessionReferenceBridge?.close(),
      session.antigravityThemeDiyBridge?.close(),
      ...(session.antigravity && !isSideChatId(sessionId)
        ? [antigravityAuxSessionManager.disposeSession(sessionId)]
        : []),
    ])
    if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId)
  }

  private collectSessionFailureDiagnostics(session: SessionProcess): SessionFailureDiagnostics {
    const capturedOutput = this.buildCapturedProcessOutputDetail(session)
    const sdkConnectedAt = session.sdkConnectedAt ?? null
    const sdkConnectElapsedMs =
      typeof session.startedAt === 'number' && typeof sdkConnectedAt === 'number'
        ? Math.max(0, sdkConnectedAt - session.startedAt)
        : null
    return {
      capturedOutput,
      stdoutLineCount: session.stdoutLines?.length ?? 0,
      stderrLineCount: session.stderrLines?.length ?? 0,
      exitCode: session.exitCode ?? session.proc?.exitCode ?? null,
      pid: typeof session.proc?.pid === 'number' ? session.proc.pid : null,
      sdkConnected: sdkConnectedAt !== null || Boolean(session.sdkSocket),
      sdkConnectedAt,
      sdkConnectElapsedMs,
      lastSdkDisconnect: session.lastSdkDisconnect ?? null,
      controlFailure: session.lastControlFailure ?? null,
      sdkMessages: this.summarizeSdkMessages(session.sdkMessages ?? []),
    }
  }

  private recordControlledStopFailureDiagnostics(
    sessionId: string,
    session: SessionProcess,
    failureDiagnostic: StopSessionFailureDiagnostic,
    snapshot: SessionFailureDiagnostics,
  ): void {
    const controlPhase = snapshot.controlFailure?.phase ?? 'none'
    const disconnectDesc = snapshot.lastSdkDisconnect
      ? ` sdkDisconnectCode=${snapshot.lastSdkDisconnect.code ?? 'unknown'}`
      : ''
    const outputPreview = snapshot.capturedOutput
      ? ` output=${this.redactProcessOutput(snapshot.capturedOutput.slice(0, 500).replace(/\s+/g, ' '))}`
      : ' output=<empty>'
    console.error(
      `[ConversationService] ${failureDiagnostic.summary} ` +
      `(session=${sessionId}, pid=${snapshot.pid ?? 'unknown'}, exitCode=${snapshot.exitCode ?? 'null'}, ` +
      `sdkConnected=${snapshot.sdkConnected}, sdkConnectMs=${snapshot.sdkConnectElapsedMs ?? 'n/a'}, ` +
      `controlPhase=${controlPhase}, channelWaitMs=${snapshot.controlFailure?.channelWaitMs ?? 'n/a'}, ` +
      `responseWaitMs=${snapshot.controlFailure?.responseWaitMs ?? 'n/a'}${disconnectDesc}${outputPreview})`,
    )
    void diagnosticsService.recordEvent({
      type: failureDiagnostic.eventType,
      severity: 'error',
      sessionId,
      summary: failureDiagnostic.summary,
      details: {
        ...failureDiagnostic.details,
        workDir: session.workDir,
        permissionMode: session.permissionMode,
        pid: snapshot.pid,
        exitCode: snapshot.exitCode,
        sdkConnected: snapshot.sdkConnected,
        sdkConnectedAt: snapshot.sdkConnectedAt,
        sdkConnectElapsedMs: snapshot.sdkConnectElapsedMs,
        lastSdkDisconnect: snapshot.lastSdkDisconnect,
        controlFailure: snapshot.controlFailure,
        stdoutLineCount: snapshot.stdoutLineCount,
        stderrLineCount: snapshot.stderrLineCount,
        capturedOutput: snapshot.capturedOutput,
        sdkMessages: snapshot.sdkMessages,
      },
    })
  }

  stopAllSessions(): void {
    for (const sessionId of this.getActiveSessions()) {
      this.stopSession(sessionId)
    }
    void antigravityAuxSessionManager.disposeAll()
  }

  async stopAllSessionsAndWait(
    timeoutMs = DESKTOP_CLI_GRACEFUL_SHUTDOWN_TIMEOUT_MS,
  ): Promise<void> {
    const activeSessions = Array.from(this.sessions.entries())
    if (activeSessions.length === 0) {
      await antigravityAuxSessionManager.disposeAll()
      return
    }

    await Promise.all(activeSessions.map(async ([sessionId, session]) => {
      this.cancelAntigravityPromptSuggestion(sessionId, session)
      this.cancelPendingControlRequests(session)
      if (session.antigravity) {
        // 先撤销控制和实时输出（不能在关停时触发延迟重启），但保留历史写入所有权。
        session.controlRevoked = true
        session.antigravityHistoryDraining = true
      } else {
        this.sessions.delete(sessionId)
      }
      const history = session.antigravity?.flushForShutdown()
      await Promise.all([
        this.stopProcessAndWait(sessionId, session, timeoutMs),
        history,
        session.antigravityBridge?.close(),
        session.antigravityBrowserUseBridge?.close(),
        session.antigravitySessionReferenceBridge?.close(),
        session.antigravityThemeDiyBridge?.close(),
      ])
      if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId)
    }))
    await antigravityAuxSessionManager.disposeAll()
  }

  private async stopProcessAndWait(
    sessionId: string,
    session: SessionProcess,
    timeoutMs: number,
    requireExit = false,
  ): Promise<void> {
    this.killProcess(sessionId, session, 'SIGTERM')

    const exited = await Promise.race([
      session.proc.exited.then(() => true, () => !requireExit),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), timeoutMs)),
    ])
    if (!exited) {
      this.killProcess(sessionId, session, 'SIGKILL')
      const killed = await Promise.race([
        session.proc.exited.then(() => true, () => !requireExit),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ])
      if (requireExit && !killed) throw new Error(`CLI process did not confirm exit for session: ${sessionId}`)
    }
    await this.waitForProcessOutputDrain(session, timeoutMs)
  }

  private killProcess(
    sessionId: string,
    session: SessionProcess,
    signal?: NodeJS.Signals,
  ): void {
    const platform = this.processDeps.platform ?? process.platform
    const pid = session.proc.pid
    if (platform === 'win32' && pid > 0 && session.proc.exitCode == null) {
      // Windows has no signals: proc.kill() is TerminateProcess on the CLI
      // alone. Its MCP servers (`cmd /c npx …` → node), shells and their
      // children survive it and lose the parent link that `taskkill /T`
      // follows, so the tree must be stopped while the CLI still anchors it.
      void killWindowsProcessTree(pid, {
        env: this.processDeps.env,
        spawn: this.processDeps.spawnTaskkill,
      }).then((stopped) => {
        if (stopped) return
        console.warn(
          `[ConversationService] taskkill could not stop the CLI process tree for ${sessionId}; terminating the CLI only`,
        )
        this.signalProcess(sessionId, session, signal)
      })
      return
    }
    this.signalProcess(sessionId, session, signal)
  }

  private signalProcess(
    sessionId: string,
    session: SessionProcess,
    signal?: NodeJS.Signals,
  ): void {
    try {
      session.proc.kill(signal)
    } catch (error) {
      console.warn(
        `[ConversationService] Failed to kill CLI subprocess for ${sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
    }
  }

  markSessionDeleted(sessionId: string): void {
    for (const childId of closeSideChatsForParent(sessionId)) {
      if (this.sessions.get(childId)?.antigravity) {
        void this.stopSessionAndWait(childId)
      } else {
        this.stopSession(childId)
      }
    }
    this.deletedSessions.add(sessionId)
    this.stopSession(sessionId)
    void antigravityAuxSessionManager.disposeSession(sessionId)
  }

  markSessionsDeleted(sessionIds: string[]): void {
    for (const sessionId of sessionIds) {
      this.markSessionDeleted(sessionId)
    }
  }

  unmarkSessionDeleted(sessionId: string): void {
    this.deletedSessions.delete(sessionId)
  }

  unmarkSessionsDeleted(sessionIds: string[]): void {
    for (const sessionId of sessionIds) {
      this.unmarkSessionDeleted(sessionId)
    }
  }

  getActiveSessions(): string[] {
    return Array.from(this.sessions.keys())
  }

  hasPendingTeamStops(): boolean { return this.teamStopOperations.size > 0 }

  getProcessIds(): number[] {
    return [...this.sessions.values()].map(session => session.proc.pid).filter(pid => pid > 0)
  }

  async stopForMigration(): Promise<void> {
    const sessions = [...this.sessions.entries()]
    await Promise.all(sessions.map(async ([sessionId, session]) => {
      if (session.antigravity) {
        await this.stopSessionAndWait(sessionId, undefined, { requireExit: true })
        return
      }
      if (session.proc.exitCode == null) {
        await this.requestControl(sessionId, { subtype: 'end_session', reason: 'data_migration' }, 10_000)
      }
      const exited = await waitForMigrationExit(session.proc.exited)
      if (!exited) throw new Error(`CLI process did not exit: ${sessionId}`)
      await session.outputDrain
      this.sessions.delete(sessionId)
    }))
    await Promise.all([...this.teamStopOperations.values()])
  }

  private async readProcessOutputStream(
    sessionId: string,
    stream: ReadableStream | null | undefined,
    streamName: 'stdout' | 'stderr',
  ): Promise<void> {
    if (!stream) return

    const reader = stream.getReader()
    const decoder = new TextDecoder()

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        const text = decoder.decode(value, { stream: true })
        if (!text.trim()) continue

        const session = this.sessions.get(sessionId)
        if (session) {
          for (const line of text
            .split('\n')
            .map((entry) => entry.trim())
            .filter(Boolean)) {
            const lines =
              streamName === 'stderr' ? session.stderrLines : session.stdoutLines
            lines.push(this.redactProcessOutput(line))
            if (lines.length > MAX_CAPTURED_PROCESS_LINES) {
              lines.splice(0, lines.length - MAX_CAPTURED_PROCESS_LINES)
            }
          }
        }

        const logLine = this.redactProcessOutput(text.trim())
        if (streamName === 'stderr') {
          console.error(`[CLI:${sessionId}:stderr] ${logLine}`)
        } else {
          console.log(`[CLI:${sessionId}:stdout] ${logLine}`)
        }
      }
    } catch {
      // Process output read failures should not kill the session.
    }
  }

  private async waitForProcessOutputDrain(
    session: SessionProcess,
    timeoutMs = 250,
  ): Promise<void> {
    const outputDrain = session.outputDrain ?? Promise.resolve()
    await Promise.race([
      outputDrain.catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ])
  }

  private sendSdkMessage(
    sessionId: string,
    payload: Record<string, unknown>,
  ): boolean {
    const session = this.sessions.get(sessionId)
    if (!session || session.controlRevoked || session.antigravity) return false

    const line = JSON.stringify(payload) + '\n'
    if (session.sdkSocket) {
      session.sdkSocket.send(line)
    } else {
      session.pendingOutbound.push(line)
    }
    return true
  }

  private async handleProcessExit(
    sessionId: string,
    proc: SessionProcess['proc'],
    code: number,
  ): Promise<void> {
    console.log(
      `[ConversationService] CLI process for ${sessionId} exited with code ${code}`,
    )

    const activeSession = this.sessions.get(sessionId)
    if (activeSession?.proc === proc) {
      // A confirmed-exit stop retains its map entry until the process leaves.
      // It is still an intentional stop, not a second crashed model turn.
      if (activeSession.controlRevoked) {
        activeSession.exitCode ??= code
        return
      }
      // A lead process that dies on its own (crash, OOM, provider SDK fault)
      // must not take its approved team with it: members are independent
      // processes, their messages queue in the lead's mailbox, and the next
      // lead start receives the team snapshot again. Explicit stops (close,
      // delete, /clear) still stop workers through stopSession.
      if (activeSession.startupPending) {
        this.cancelPendingControlRequests(
          activeSession,
          new Error('CLI session exited before the control request completed'),
        )
        activeSession.startupExitCode = code
        return
      }
      await this.waitForProcessOutputDrain(activeSession)
      const exitError = this.buildRuntimeExitMessage(sessionId, code)
      // A caller waiting on the process (a team member's startup) has to say
      // why it is gone, not only that it is.
      this.cancelPendingControlRequests(
        activeSession,
        new Error(`CLI session exited before the control request completed. ${exitError}`),
      )
      void diagnosticsService.recordEvent({
        type: 'cli_runtime_exit',
        severity: cliExitSeverity(code),
        sessionId,
        summary: exitError,
        details: {
          exitCode: code,
          workDir: activeSession.workDir,
          permissionMode: activeSession.permissionMode,
          capturedOutput: this.buildCapturedProcessOutputDetail(activeSession),
          sdkMessages: this.summarizeSdkMessages(activeSession.sdkMessages),
        },
      })
      const callbacks = [...activeSession.outputCallbacks]
      this.clearSessionAutoAnswerWaits(activeSession)
      this.sessions.delete(sessionId)
      this.notifyOutputCallbacks(sessionId, callbacks, {
        type: 'result',
        subtype: 'error',
        is_error: true,
        result: exitError,
        usage: { input_tokens: 0, output_tokens: 0 },
        session_id: sessionId,
      })
    }
  }

  private getPermissionArgs(
    mode: string | undefined,
    dangerousMode: boolean,
  ): string[] {
    if (dangerousMode) {
      return ['--dangerously-skip-permissions']
    }

    const resolvedMode = mode || 'default'
    if (resolvedMode === 'bypassPermissions') {
      return ['--dangerously-skip-permissions']
    }

    const args = [
      '--allow-dangerously-skip-permissions',
      '--permission-mode',
      resolvedMode,
    ]
    return args
  }

  private getRuntimeArgs(options: SessionStartOptions | undefined): string[] {
    const args: string[] = []

    if (options?.model) {
      args.push('--model', options.model)
    }

    if (options?.effort && !isOpenAIOfficialProviderId(options.providerId)) {
      args.push('--effort', options.effort)
    }

    if (options?.thinking && !isOpenAIOfficialProviderId(options.providerId)) {
      args.push('--thinking', options.thinking)
    }

    return args
  }

  private async buildChildEnv(
    workDir: string,
    sdkUrl?: string,
    options?: SessionStartOptions,
    networkSettingsOverride?: NetworkSettings,
    networkRuntimeMetadata?: {
      firstTokenTimeoutDerived: boolean
      streamMaxDurationDerived: boolean
      toolInputDurationDerived: boolean
    },
    providerCapture?: { fingerprint?: string },
  ): Promise<Record<string, string>> {
    // Provider isolation: when Desktop has its own provider config/index,
    // strip inherited provider env vars so the child CLI reads fresh values
    // from ~/.claude/cc-haha/settings.json instead of stale process.env.
    //
    // If the user never configured a Desktop provider and only launched the
    // app/server with ANTHROPIC_* env vars, keep those env vars so Windows
    // dev-mode and env-only setups can still authenticate successfully.
    const PROVIDER_ENV_KEYS = [
      'ANTHROPIC_API_KEY',
      'ANTHROPIC_BASE_URL',
      'ANTHROPIC_AUTH_TOKEN',
      'CLAUDE_CODE_SUBAGENT_MODEL',
      'ENABLE_TOOL_SEARCH',
      'ANTHROPIC_MODEL',
      'ANTHROPIC_DEFAULT_FABLE_MODEL',
      'ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION',
      'ANTHROPIC_DEFAULT_FABLE_MODEL_NAME',
      'ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
      'CC_HAHA_SEND_DISABLED_THINKING',
      'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS',
      'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
      'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE',
      'CLAUDE_CODE_ATTRIBUTION_HEADER',
      'CLAUDE_CODE_MODEL_CONTEXT_WINDOWS',
      OPENAI_OAUTH_PROVIDER_ENV_KEY,
      OPENAI_CODEX_OAUTH_FILE_ENV_KEY,
      OPENAI_CODEX_REASONING_EFFORT_ENV_KEY,
      'CC_HAHA_OPENAI_FAST_MODE',
      'CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK',
      GROK_OAUTH_PROVIDER_ENV_KEY,
      GROK_OAUTH_FILE_ENV_KEY,
      GROK_MODEL_CATALOG_ENV_KEY,
      DEEPSEEK_OAUTH_PROVIDER_ENV_KEY,
      DEEPSEEK_OAUTH_FILE_ENV_KEY,
      IMAGE_GENERATION_PROVIDER_KIND_ENV_KEY,
      IMAGE_GENERATION_PROVIDER_ID_ENV_KEY,
      IMAGE_GENERATION_BASE_URL_ENV_KEY,
      IMAGE_GENERATION_API_KEY_ENV_KEY,
      IMAGE_GENERATION_MODEL_ENV_KEY,
    ] as const

    const cleanEnv = await getProcessEnvWithTerminalShellEnvironment()
    if (networkRuntimeMetadata) {
      networkRuntimeMetadata.firstTokenTimeoutDerived =
        !cleanEnv.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS
      networkRuntimeMetadata.streamMaxDurationDerived =
        !cleanEnv.CLAUDE_STREAM_MAX_DURATION_MS
      networkRuntimeMetadata.toolInputDurationDerived =
        !cleanEnv.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS
    }
    delete cleanEnv.CC_HAHA_SESSION_COLLABORATION_TOKEN
    delete cleanEnv.CC_HAHA_BROWSER_BRIDGE_TOKEN
    delete cleanEnv.CC_HAHA_BROWSER_BRIDGE_URL
    delete cleanEnv.CC_HAHA_SESSION_ID
    delete cleanEnv.CLAUDE_CODE_OAUTH_TOKEN
    delete cleanEnv.CLAUDE_CODE_ACCOUNT_UUID
    delete cleanEnv.CC_HAHA_OPENAI_FAST_MODE
    if (options?.resumeInterruptedTurn === false) {
      delete cleanEnv.CLAUDE_CODE_RESUME_INTERRUPTED_TURN
    }
    delete cleanEnv.CC_HAHA_TRACE_PROVIDER_ID
    delete cleanEnv.CC_HAHA_TRACE_PROVIDER_NAME
    delete cleanEnv.CC_HAHA_TRACE_PROVIDER_FORMAT
    if (this.shouldStripInheritedProviderEnv(options?.providerId)) {
      for (const key of PROVIDER_ENV_KEYS) {
        delete cleanEnv[key]
      }
    }

    let desktopServerUrl: string | undefined
    if (sdkUrl) {
      try {
        const parsed = new URL(sdkUrl)
        desktopServerUrl = `http://${parsed.host}`
      } catch {
        desktopServerUrl = undefined
      }
    }

    // A Magpie session runs any model in Magpie's catalog; write the catalog's
    // current windows and reply limits back first so the env built below carries them.
    await this.providerService.refreshMagpieProvider(
      typeof options?.providerId === 'string' ? options.providerId : null,
    )
    const explicitProvider =
      typeof options?.providerId === 'string'
        ? await this.providerService.getProvider(options.providerId)
        : null
    if (explicitProvider && providerCapture) {
      providerCapture.fingerprint = JSON.stringify(explicitProvider)
    }
    const explicitProviderEnv = explicitProvider
      ? await this.providerService.getProviderRuntimeEnv(explicitProvider.id)
      : null
    if (explicitProviderEnv) delete explicitProviderEnv.CC_HAHA_OPENAI_FAST_MODE
    const networkEnv = buildNetworkEnvironment(
      resolveProviderNetworkSettings(
        networkSettingsOverride ?? await loadNetworkSettings(),
        explicitProvider?.proxy,
      ),
      cleanEnv,
    )
    // The overall-duration cap has to scale with the user's "请求超时" or raising
    // that setting can never extend a long response — the cap is a wall-clock
    // budget that no chunk resets, so a slow local model that legitimately
    // thinks past it is killed mid-stream (#1307). The floor keeps the existing
    // 600s protection from being TIGHTENED when the user configures a short
    // first-byte budget (a lower cap would kill legitimate long responses even
    // earlier); the per-turn hot update below mirrors this for live turns.
    const streamMaxDurationMs = resolveStreamMaxDurationMs(networkEnv.API_TIMEOUT_MS)
    const traceCaptureEnabled = (await readTraceCaptureSettings()).enabled
    const agentTeamsEnabled = await new SettingsService().getAgentTeamsEnabled()
    if (explicitProviderEnv && options?.model?.trim()) {
      explicitProviderEnv.ANTHROPIC_MODEL = options.model.trim()
    }
    const attributionHeaderEnv = attributionHeaderEnvForModel(
      options?.model?.trim() ||
        explicitProviderEnv?.ANTHROPIC_MODEL ||
        cleanEnv.ANTHROPIC_MODEL,
    )

    let cliDiagnosticsPath: string | undefined
    try {
      await diagnosticsService.prepareCliDiagnosticsStorage()
      cliDiagnosticsPath = diagnosticsService.getCliDiagnosticsPath()
    } catch {
      // Diagnostics must never block session startup or point the child at an
      // unsafe path when private storage could not be prepared.
    }

    return {
      ...cleanEnv,
      CLAUDE_CODE_ENABLE_TASKS: '1',
      // Resolve the same preference shown in General before launching the CLI.
      CC_HAHA_AGENT_TEAMS_ENABLED: agentTeamsEnabled ? '1' : '0',
      CC_HAHA_TEAM_REVIEW_REQUIRED: sdkUrl ? '1' : cleanEnv.CC_HAHA_TEAM_REVIEW_REQUIRED || '0',
      CC_HAHA_TEAM_LEADER_RUNTIME: JSON.stringify({ providerId: options?.providerId ?? 'claude-official', modelId: options?.model || explicitProviderEnv?.ANTHROPIC_MODEL || cleanEnv.ANTHROPIC_MODEL || 'default', ...(options?.effort ? { effortLevel: options.effort } : {}) }),
      CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: '1',
      // Desktop must fail stuck provider streams instead of leaving the UI running forever.
      CLAUDE_ENABLE_STREAM_WATCHDOG: cleanEnv.CLAUDE_ENABLE_STREAM_WATCHDOG || '1',
      // Third-party providers can stay silent for minutes mid-stream (thinking
      // phases emit no SSE bytes, and many gateways never send pings), so the
      // CLI's 90s idle default kills healthy streams (#766). 240s still frees
      // a truly dead connection without shooting slow ones.
      CLAUDE_STREAM_IDLE_TIMEOUT_MS: cleanEnv.CLAUDE_STREAM_IDLE_TIMEOUT_MS || '240000',
      // Overall wall-clock cap for one streaming response, NOT reset by chunks.
      // The 240s idle timer above is reset by every SSE event, so an upstream
      // that trickles content deltas (e.g. a huge tool_use input_json_delta)
      // just under 240s apart keeps it alive forever and the request hangs with
      // no completion (#766: "卡住" with slowly growing tokens). This independent
      // cap frees such a stream after a fixed duration regardless of trickle.
      // It tracks the user's "请求超时" (never below MIN_STREAM_MAX_DURATION_MS)
      // so that raising the timeout also extends legitimately long responses,
      // and a provider preset's own CLAUDE_STREAM_MAX_DURATION_MS still wins
      // via the explicitProviderEnv spread below (#1307).
      CLAUDE_STREAM_MAX_DURATION_MS:
        cleanEnv.CLAUDE_STREAM_MAX_DURATION_MS || String(streamMaxDurationMs),
      // Abort a local tool call when its JSON arguments stop making progress.
      // Healthy input_json_delta events reset this budget; the independent full
      // response cap above still bounds a stream that trickles forever. The
      // upstream emits tool JSON one complete key/value at a time, so writing a
      // long `content` string is silent until that value is finished: the
      // budget follows the user's "请求超时" instead of a fixed 120s (#1536).
      CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS:
        cleanEnv.CLAUDE_STREAM_TOOL_INPUT_MAX_DURATION_MS ||
        String(resolveStreamToolInputDurationMs(networkEnv.API_TIMEOUT_MS)),
      // Time-to-first-token budget: how long to wait for the FIRST streamed
      // chunk after response headers arrive. The idle timer above is the wrong
      // knob for slow prefill — it kills healthy local/3P models that take
      // minutes to emit their first token (#826). Tie this to the user's
      // request-timeout setting (API_TIMEOUT_MS, from networkEnv) so raising
      // "请求超时" actually extends how long we wait for the first token. The
      // CLI switches to the shorter idle budget once tokens start flowing.
      CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS:
        cleanEnv.CLAUDE_STREAM_FIRST_TOKEN_TIMEOUT_MS || networkEnv.API_TIMEOUT_MS,
      // When a stream does get aborted, retry as streaming instead of falling
      // back to non-streaming: a non-streaming request must wait for the FULL
      // generation before the first response byte, so slow providers can never
      // finish inside API_TIMEOUT_MS — the fallback loops 5-minute aborts
      // forever while the UI shows "running" (#766). It can also double-run
      // tools (upstream inc-4258).
      CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK: cleanEnv.CLAUDE_CODE_DISABLE_NONSTREAMING_FALLBACK || '1',
      ...(cliDiagnosticsPath ? { CLAUDE_CODE_DIAGNOSTICS_FILE: cliDiagnosticsPath } : {}),
      CLAUDE_COWORK_MEMORY_PATH_OVERRIDE: this.resolveDesktopAutoMemoryPath(workDir),
      CALLER_DIR: workDir,
      PWD: workDir,
      ...(sdkUrl
        ? {
            // Runtime config changes restart the SDK child as soon as its result
            // arrives. Flush the completed turn first so the replacement can
            // reliably choose --resume and load the context (#1033).
            CLAUDE_CODE_EAGER_FLUSH: cleanEnv.CLAUDE_CODE_EAGER_FLUSH || '1',
            // The CLI may keep processing internally after an SDK `result`
            // (for example, a completed background Agent can enqueue one last
            // model follow-up). Desktop cleanup must use the CLI's authoritative
            // running/idle boundary or a disconnected renderer can kill that
            // follow-up after the fixed idle grace period.
            CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
            CC_HAHA_COMPUTER_USE_HOST_BUNDLE_ID: 'com.claude-code-haha.desktop',
          }
        : {}),
      ...(sdkUrl && traceCaptureEnabled
        ? { CC_HAHA_TRACE_API_CALLS: '1' }
        : {}),
      ...(sdkUrl && traceCaptureEnabled && explicitProvider
        ? {
            CC_HAHA_TRACE_PROVIDER_ID: explicitProvider.id,
            CC_HAHA_TRACE_PROVIDER_NAME: explicitProvider.name,
            CC_HAHA_TRACE_PROVIDER_FORMAT: explicitProvider.apiFormat ?? 'anthropic',
          }
        : {}),
      ...(desktopServerUrl
        ? {
            CC_HAHA_DESKTOP_SERVER_URL: desktopServerUrl,
            CC_HAHA_SESSION_COLLABORATION_TOKEN: new URL(sdkUrl!).searchParams.get('token') ?? '',
            CC_HAHA_SESSION_ID: new URL(sdkUrl!).pathname.split('/').pop() ?? '',
          }
        : {}),
      ...(sdkUrl
        ? {
            CC_HAHA_DESKTOP_AWAIT_MCP: '1',
            CC_HAHA_DESKTOP_AWAIT_MCP_TIMEOUT_MS: '5000',
          }
        : {}),
      // Tell the CLI entrypoint to skip project .env loading. Provider env
      // should come from Desktop-managed config or inherited launch env, not
      // be reintroduced from the repo's .env file.
      CC_HAHA_SKIP_DOTENV: '1',
      // Keep the SDK runtime identity for auth and client behavior, but stamp
      // desktop-owned transcripts with an entrypoint visible to Claude /resume.
      CC_HAHA_TRANSCRIPT_ENTRYPOINT: 'claude-desktop',
      ...(explicitProviderEnv
        ? { CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1' }
        : {}),
      ...(explicitProvider &&
      (explicitProvider.apiFormat ?? 'anthropic') === 'anthropic' &&
      explicitProvider.disableExperimentalBetas !== true
        ? { CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK: '1' }
        : {}),
      ...(
        (options?.providerId !== undefined && options?.providerId !== null && !explicitProvider) ||
        (explicitProvider &&
          ((explicitProvider.apiFormat ?? 'anthropic') !== 'anthropic' ||
            explicitProvider.disableExperimentalBetas === true))
          ? { CLAUDE_CODE_DISABLE_FAST_MODE: '1' }
          : {}
      ),
      // "官方" 模式 (cc-haha/settings.json 没 provider env) 下,把 CLI 标记为
      // managed-OAuth,让它忽略外部 ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN
      // 残留、只走用户 /login 的 OAuth token。自定义 provider 模式绝不能设,
      // 否则 CLI 会忽略 provider 的 AUTH_TOKEN、错误地走 OAuth 打到第三方
      // endpoint。详见 src/utils/auth.ts isManagedOAuthContext()。
      ...(explicitProviderEnv ?? {}),
      ...(
        isOpenAIOfficialProviderId(options?.providerId) &&
        isOpenAIReasoningEffort(options?.effort)
          ? { [OPENAI_CODEX_REASONING_EFFORT_ENV_KEY]: options.effort }
          : {}
      ),
      ...(isOpenAIOfficialProviderId(options?.providerId) && options?.openAIFastMode === true
        ? { CC_HAHA_OPENAI_FAST_MODE: '1' } : {}),
      ...networkEnv,
      ...(this.shouldMarkManagedOAuth(options?.providerId)
        ? await this.buildOfficialOAuthEnv()
        : {}),
      ...attributionHeaderEnv,
    }
  }

  private resolveDesktopAutoMemoryPath(workDir: string): string {
    const memoryProjectRoot = fs.existsSync(workDir)
      ? findCanonicalGitRoot(workDir) ?? workDir
      : workDir
    return (
      path.join(
        getClaudeConfigHomeDir(),
        'projects',
        sanitizePath(memoryProjectRoot),
        AUTO_MEMORY_DIRNAME,
      ) + path.sep
    ).normalize('NFC')
  }

  /**
   * 官方模式下构造 CLI 子进程的 auth env:
   * - CLAUDE_CODE_ENTRYPOINT=claude-desktop 让 CLI 忽略外部残留 ANTHROPIC_* env
   * - 如果 haha 自管的 oauth.json 里有可用 token,注入 CLAUDE_CODE_OAUTH_TOKEN
   *   让 CLI 直接拿 env 里的 token,不碰 Keychain,绕开 macOS ACL 静默拒绝
   *   (这是 DMG 安装 .app 后 403 "Request not allowed" 的唯一根治方案)
   */
  private async buildOfficialOAuthEnv(): Promise<Record<string, string>> {
    const env: Record<string, string> = {
      CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
      // Desktop injects CLAUDE_CODE_OAUTH_TOKEN without user:profile scope, so
      // the pre-flight /api/claude_code_penguin_mode org probe would fail and
      // falsely block fast mode; the Messages API still enforces org/billing.
      CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK: '1',
    }
    try {
      // deferred import: avoids instantiating the OAuth singleton on every
      // ConversationService construction — only loaded when official mode hits.
      const { hahaOAuthService } = await import('./hahaOAuthService.js')
      const token = await hahaOAuthService.ensureFreshAccessToken()
      if (token) {
        env.CLAUDE_CODE_OAUTH_TOKEN = token
        const accountUuid = await hahaOAuthService.getAccountUuid(token)
        if (accountUuid) env.CLAUDE_CODE_ACCOUNT_UUID = accountUuid
      }
    } catch (err) {
      console.error(
        '[conversationService] ensureFreshAccessToken failed:',
        err instanceof Error ? err.message : err,
      )
    }
    return env
  }

  private async refreshOfficialOAuthTokenBeforeTurn(
    sessionId: string,
    session: SessionProcess,
  ): Promise<void> {
    if (!session.usesOfficialOAuth) return

    let token: string | null = null
    try {
      const { hahaOAuthService } = await import('./hahaOAuthService.js')
      token = await hahaOAuthService.ensureFreshAccessToken()
    } catch (err) {
      console.error(
        '[conversationService] refresh official OAuth token before turn failed:',
        err instanceof Error ? err.message : err,
      )
      return
    }

    if (!token || token === session.officialOAuthToken) return

    session.officialOAuthToken = token
    this.sendSdkMessage(sessionId, {
      type: 'update_environment_variables',
      variables: { CLAUDE_CODE_OAUTH_TOKEN: token },
    })
  }

  private recoverOfficialOAuthAfter401(
    sessionId: string,
    session: SessionProcess,
  ): void {
    if (!session.usesOfficialOAuth || !session.officialOAuthToken) return
    if (session.officialOAuthRefreshPromise) return

    const rejectedToken = session.officialOAuthToken
    const recovery = (async () => {
      try {
        const { hahaOAuthService } = await import('./hahaOAuthService.js')
        const tokens = await hahaOAuthService.recoverFromUnauthorized(rejectedToken)
        if (
          !tokens?.accessToken ||
          tokens.accessToken === rejectedToken ||
          this.sessions.get(sessionId) !== session ||
          session.officialOAuthToken !== rejectedToken
        ) {
          return
        }

        session.officialOAuthToken = tokens.accessToken
        this.sendSdkMessage(sessionId, {
          type: 'update_environment_variables',
          variables: { CLAUDE_CODE_OAUTH_TOKEN: tokens.accessToken },
        })
      } catch (err) {
        console.error(
          '[conversationService] recover official OAuth token after 401 failed:',
          err instanceof Error ? err.message : err,
        )
      }
    })()

    session.officialOAuthRefreshPromise = migrationMaintenance.track(recovery)
    void recovery.finally(() => {
      if (session.officialOAuthRefreshPromise === recovery) {
        session.officialOAuthRefreshPromise = undefined
      }
    })
  }

  private shouldStripInheritedProviderEnv(providerId?: string | null): boolean {
    if (providerId !== undefined) {
      return true
    }

    const configDir =
      process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
    const ccHahaDir = path.join(configDir, 'cc-haha')
    const providersIndexPath = path.join(ccHahaDir, 'providers.json')
    const settingsPath = path.join(ccHahaDir, 'settings.json')

    if (fs.existsSync(providersIndexPath)) {
      return true
    }

    try {
      const raw = fs.readFileSync(settingsPath, 'utf-8')
      const parsed = JSON.parse(raw) as { env?: Record<string, string> }
      const env = parsed.env ?? {}
      return [
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_AUTH_TOKEN',
        'ENABLE_TOOL_SEARCH',
        'ANTHROPIC_MODEL',
        'ANTHROPIC_DEFAULT_FABLE_MODEL',
        'ANTHROPIC_DEFAULT_FABLE_MODEL_DESCRIPTION',
        'ANTHROPIC_DEFAULT_FABLE_MODEL_NAME',
        'ANTHROPIC_DEFAULT_FABLE_MODEL_SUPPORTED_CAPABILITIES',
        'ANTHROPIC_DEFAULT_HAIKU_MODEL',
        'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
        'ANTHROPIC_DEFAULT_SONNET_MODEL',
        'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
        'ANTHROPIC_DEFAULT_OPUS_MODEL',
        'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
        'CC_HAHA_SEND_DISABLED_THINKING',
        'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
        'CLAUDE_AUTOCOMPACT_PCT_OVERRIDE',
        'CLAUDE_CODE_ATTRIBUTION_HEADER',
        'CLAUDE_CODE_MODEL_CONTEXT_WINDOWS',
        OPENAI_OAUTH_PROVIDER_ENV_KEY,
        OPENAI_CODEX_OAUTH_FILE_ENV_KEY,
        GROK_OAUTH_PROVIDER_ENV_KEY,
        GROK_OAUTH_FILE_ENV_KEY,
        GROK_MODEL_CATALOG_ENV_KEY,
        DEEPSEEK_OAUTH_PROVIDER_ENV_KEY,
        DEEPSEEK_OAUTH_FILE_ENV_KEY,
        IMAGE_GENERATION_PROVIDER_KIND_ENV_KEY,
        IMAGE_GENERATION_PROVIDER_ID_ENV_KEY,
        IMAGE_GENERATION_BASE_URL_ENV_KEY,
        IMAGE_GENERATION_API_KEY_ENV_KEY,
        IMAGE_GENERATION_MODEL_ENV_KEY,
      ].some((key) => typeof env[key] === 'string' && env[key]!.trim().length > 0)
    } catch {
      return false
    }
  }

  /**
   * 只有当用户处于"官方"模式(没有激活任何自定义 provider)时,才把 CLI 标记为
   * managed-OAuth。激活自定义 provider 时 settings.json 里有 ANTHROPIC_AUTH_TOKEN;
   * 这种情况下 CLI 必须按 token 路径走第三方 endpoint,不能被 managed 规则
   * 强制切 OAuth。
   *
   * 默认 (读不到 settings.json) 按"官方"处理 — 即使用户从未用过 cc-haha
   * provider 管理,也希望官方 OAuth 能正常工作。
   */
  private shouldMarkManagedOAuth(providerId?: string | null): boolean {
    if (providerId === null) {
      return true
    }
    if (typeof providerId === 'string') {
      return false
    }

    const configDir =
      process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
    const settingsPath = path.join(configDir, 'cc-haha', 'settings.json')
    try {
      const raw = fs.readFileSync(settingsPath, 'utf-8')
      const parsed = JSON.parse(raw) as { env?: Record<string, string> }
      const env = parsed.env ?? {}
      if (env[OPENAI_OAUTH_PROVIDER_ENV_KEY] === '1') {
        return false
      }
      if (env[GROK_OAUTH_PROVIDER_ENV_KEY] === '1') {
        return false
      }
      if (env[DEEPSEEK_OAUTH_PROVIDER_ENV_KEY] === '1') {
        return false
      }
      const hasProviderEnv = [
        'ANTHROPIC_API_KEY',
        'ANTHROPIC_AUTH_TOKEN',
        'ANTHROPIC_BASE_URL',
      ].some(
        (key) =>
          typeof env[key] === 'string' && env[key]!.trim().length > 0,
      )
      return !hasProviderEnv
    } catch {
      return true
    }
  }

  private resolveCliArgs(
    baseArgs: string[],
    platform: NodeJS.Platform = process.platform,
  ): string[] {
    const launcher = resolveClaudeCliLauncher({
      cliPath: process.env.CLAUDE_CLI_PATH,
      execPath: process.execPath,
    })

    if (!launcher) {
      if (platform === 'win32') {
        return [
          process.execPath,
          '--feature=TRANSCRIPT_CLASSIFIER',
          '--feature=POWERSHELL_AUTO_MODE',
          '--preload',
          path.resolve(import.meta.dir, '../../../preload.ts'),
          path.resolve(import.meta.dir, '../../entrypoints/cli.tsx'),
          ...baseArgs,
        ]
      }
      return [path.resolve(import.meta.dir, '../../../bin/claude-haha'), ...baseArgs]
    }

    return buildClaudeCliArgs(launcher, baseArgs, process.env.CLAUDE_APP_ROOT)
  }

  private clearStaleLock(sessionId: string): boolean {
    const lockDir = path.join(
      process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
      '.lock',
    )
    const lockFile = path.join(lockDir, sessionId)
    if (!fs.existsSync(lockFile)) {
      return false
    }

    try {
      fs.unlinkSync(lockFile)
      return true
    } catch {
      return false
    }
  }

  private buildStartupError(
    sessionId: string,
    exitCode: number,
  ): ConversationStartupError {
    const session = this.sessions.get(sessionId)
    const capturedOutput = this.buildCapturedProcessOutputDetail(session)
    const recentMessages = session?.sdkMessages ?? []
    const resultMessage = [...recentMessages]
      .reverse()
      .find((msg) => msg?.type === 'result' && msg.is_error)
    const assistantApiError = [...recentMessages]
      .reverse()
      .find((msg) => this.isAssistantApiErrorMessage(msg))
    const authStatus = [...recentMessages]
      .reverse()
      .find((msg) => msg?.type === 'auth_status')
    const detail =
      this.extractStartupDetail(resultMessage) ||
      this.extractAssistantApiErrorDetail(assistantApiError) ||
      this.extractStartupDetail(authStatus) ||
      capturedOutput

    if (
      /(not logged in|run \/login|sign in again|login required|unauthenticated|logged_out)/i.test(
        detail,
      )
    ) {
      return new ConversationStartupError(
        'Desktop chat could not start because Claude CLI is not authenticated. Run `./bin/claude-haha /login` or provide valid API credentials, then retry.',
        'CLI_AUTH_REQUIRED',
      )
    }

    if (/session id .*already in use/i.test(detail)) {
      return new ConversationStartupError(
        `Session ${sessionId} is already in use by another CLI process or transcript.`,
        'CLI_SESSION_CONFLICT',
        true,
      )
    }

    const normalizedDetail = detail.trim()
    // A Bun crash report identifies a runtime failure, not its cause. Preserve
    // the panic and report URL without inferring memory exhaustion from the
    // platform, exit code, or process memory snapshot.
    if (/Bun has crashed/i.test(normalizedDetail) && /\bWindows\b/.test(normalizedDetail)) {
      return new ConversationStartupError(
        `CLI runtime crashed during startup (code ${exitCode}). Include the crash output and diagnostics when reporting this problem. Crash output: ${normalizedDetail}`,
        'CLI_START_FAILED',
        true,
      )
    }
    return new ConversationStartupError(
      normalizedDetail
        ? `CLI exited during startup (code ${exitCode}): ${normalizedDetail}`
        : `CLI exited during startup with code ${exitCode}; no CLI stderr/stdout or SDK error payload was captured before exit.`,
      'CLI_START_FAILED',
      true,
    )
  }

  private buildRuntimeExitMessage(sessionId: string, exitCode: number): string {
    const session = this.sessions.get(sessionId)
    const capturedOutput = this.buildCapturedProcessOutputDetail(session)
    const recentMessages = session?.sdkMessages ?? []
    const resultMessage = [...recentMessages]
      .reverse()
      .find((msg) => msg?.type === 'result' && msg.is_error)
    const assistantApiError = [...recentMessages]
      .reverse()
      .find((msg) => this.isAssistantApiErrorMessage(msg))
    const authStatus = [...recentMessages]
      .reverse()
      .find((msg) => msg?.type === 'auth_status')
    const detail =
      this.extractStartupDetail(resultMessage) ||
      this.extractAssistantApiErrorDetail(assistantApiError) ||
      this.extractStartupDetail(authStatus) ||
      capturedOutput

    return detail
      ? `CLI process exited unexpectedly (code ${exitCode}): ${detail}`
      : `CLI process exited unexpectedly with code ${exitCode}; no CLI stderr/stdout or SDK error payload was captured before exit.`
  }

  private buildCapturedProcessOutputDetail(
    session: SessionProcess | undefined,
  ): string {
    if (!session) return ''

    const stderrText = (session.stderrLines ?? []).join('\n').trim()
    const stdoutText = (session.stdoutLines ?? []).join('\n').trim()

    if (stderrText && stdoutText) {
      return `stderr:\n${stderrText}\nstdout:\n${stdoutText}`
    }

    return stderrText || stdoutText
  }

  private redactProcessOutput(line: string): string {
    return line
      .replace(/(ANTHROPIC_(?:API_KEY|AUTH_TOKEN)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
      .replace(/((?:api[_-]?key|auth[_-]?token|access[_-]?token)\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]')
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+/gi, '$1[REDACTED]')
  }

  private extractStartupDetail(message: any): string {
    if (!message) return ''

    if (typeof message.result === 'string') return message.result
    if (typeof message.status === 'string') return message.status
    if (typeof message.message === 'string') return message.message

    if (Array.isArray(message?.errors)) {
      return message.errors
        .filter((value: unknown): value is string => typeof value === 'string')
        .join('\n')
    }

    return ''
  }

  private isAssistantApiErrorMessage(message: any): boolean {
    return (
      message?.type === 'assistant' &&
      (message.isApiErrorMessage === true || typeof message.error === 'string')
    )
  }

  private extractAssistantApiErrorDetail(message: any): string {
    if (!this.isAssistantApiErrorMessage(message)) return ''

    const text = this.extractAssistantText(message)
    const error = typeof message.error === 'string' ? message.error : ''
    if (text && error) return `${error}: ${text}`
    return text || error
  }

  private extractAssistantText(message: any): string {
    const content = message?.message?.content
    if (!Array.isArray(content)) return ''
    const textBlock = content.find(
      (block: unknown): block is { type: string; text: string } =>
        !!block &&
        typeof block === 'object' &&
        (block as { type?: unknown }).type === 'text' &&
        typeof (block as { text?: unknown }).text === 'string',
    )
    return textBlock?.text || ''
  }

  private extractSdkErrorEvent(message: any): {
    type: string
    summary: string
    details: Record<string, unknown>
  } | null {
    if (message?.type === 'system' && message.subtype === 'api_retry') {
      const detail = typeof message.error_message === 'string' ? message.error_message : ''
      return {
        type: 'sdk_api_retry',
        summary: sanitizeRetryDiagnosticText(detail || `API request retry: ${message.error ?? 'unknown'}`),
        details: {
          attempt: message.attempt,
          maxRetries: message.max_retries,
          retryDelayMs: message.retry_delay_ms,
          errorStatus: message.error_status,
          error: message.error,
          requestId: typeof message.request_id === 'string' ? sanitizeRetryDiagnosticText(message.request_id) : undefined,
          messageUuid: message.uuid,
        },
      }
    }

    if (this.isAssistantApiErrorMessage(message)) {
      const summary = this.redactProcessOutput(
        this.extractAssistantApiErrorDetail(message) || 'Assistant API error',
      )
      return {
        type: 'sdk_api_error',
        summary,
        details: {
          sdkType: message.type,
          error: typeof message.error === 'string' ? message.error : undefined,
          isApiErrorMessage: message.isApiErrorMessage === true,
          messageText: this.extractAssistantText(message)
            ? this.redactProcessOutput(this.extractAssistantText(message))
            : undefined,
          errorDetails:
            typeof message.errorDetails === 'string'
              ? this.redactProcessOutput(message.errorDetails)
              : undefined,
        },
      }
    }

    if (message?.type === 'result' && message.is_error) {
      const summary = this.redactProcessOutput(
        this.extractStartupDetail(message) || 'SDK result error',
      )
      return {
        type: 'sdk_result_error',
        summary,
        details: {
          sdkType: message.type,
          subtype: message.subtype,
          isError: true,
          result:
            typeof message.result === 'string'
              ? this.redactProcessOutput(message.result)
              : undefined,
          status:
            typeof message.status === 'string'
              ? this.redactProcessOutput(message.status)
              : undefined,
          usage: message.usage,
        },
      }
    }

    return null
  }

  private summarizeSdkMessages(messages: any[]): unknown[] {
    return messages.slice(-MAX_CAPTURED_SDK_SUMMARY).map((message) => {
      if (!message || typeof message !== 'object') {
        return { type: 'unknown' }
      }
      return {
        type: typeof message.type === 'string' ? message.type : 'unknown',
        ...(typeof message.subtype === 'string' ? { subtype: message.subtype } : {}),
        ...(typeof message.is_error === 'boolean' ? { is_error: message.is_error } : {}),
        ...(this.isSafeSdkStatus(message.status) ? { status: message.status } : {}),
        ...(this.sdkErrorCategory(message) ? { errorCategory: this.sdkErrorCategory(message) } : {}),
      }
    })
  }

  private isSafeSdkStatus(value: unknown): value is string {
    return typeof value === 'string' && /^(?:failed|error|success|completed|cancelled|canceled|pending|running)$/i.test(value)
  }

  private sdkErrorCategory(message: any): string | undefined {
    if (message?.type === 'assistant' && (message.isApiErrorMessage === true || message.error !== undefined)) {
      return 'api_error'
    }
    if (message?.type === 'result' && message.is_error === true) return 'result_error'
    if (message?.type === 'auth_status') return 'authentication'
    return undefined
  }

  private async buildUserContent(
    content: string,
    sessionId: string,
    attachments?: AttachmentRef[],
  ): Promise<UserContentBlock[]> {
    const materialized = await this.materializeAttachments(sessionId, attachments)
    const trimmed = content.trim()
    const text = materialized.pathPrefix
      ? `${materialized.pathPrefix}${trimmed || 'Please analyze the attached files.'}`.trim()
      : trimmed

    const blocks: UserContentBlock[] = text
      ? [{ type: 'text', text }]
      : materialized.imageBlocks.length > 0
        ? [{ type: 'text', text: 'Please analyze the attached image.' }]
        : []

    blocks.push(...materialized.imageBlocks)
    for (const metadataText of materialized.imageMetadataTexts) {
      blocks.push({ type: 'text', text: metadataText })
    }

    return blocks.length > 0 ? blocks : [{ type: 'text', text: '' }]
  }

  private async materializeAttachments(
    sessionId: string,
    attachments?: AttachmentRef[],
  ): Promise<MaterializedAttachments> {
    const empty = (): MaterializedAttachments => ({
      pathPrefix: '',
      imageBlocks: [],
      imageMetadataTexts: [],
    })

    if (!attachments || attachments.length === 0) {
      return empty()
    }

    const uploadDir = path.join(
      process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
      'uploads',
      sessionId,
    )

    const savedPaths: string[] = []
    const imageBlocks: UserContentBlock[] = []
    const imageMetadataTexts: string[] = []
    for (const originalAttachment of attachments) {
      const attachment = originalAttachment.path
        ? { ...originalAttachment, path: resolveRelocatedAttachmentPath(originalAttachment.path) }
        : originalAttachment
      if (this.shouldInlineImageAttachment(attachment)) {
        const image = await this.materializeImageAttachment(attachment, uploadDir)
        if (image) {
          imageBlocks.push(image.block)
          if (image.metadataText) imageMetadataTexts.push(image.metadataText)
          continue
        }
      }

      if (attachment.path) {
        savedPaths.push(attachment.path)
        continue
      }

      if (!attachment.data) continue

      const parsed = this.parseAttachmentData(attachment.data)
      if (!parsed) continue

      const ext = this.getAttachmentExtension({
        ...attachment,
        mimeType: attachment.mimeType ?? parsed.mimeType,
      })
      const fileName = this.sanitizeAttachmentName(attachment.name, attachment.type, ext)
      const outPath = this.writeUploadAttachment(uploadDir, fileName, parsed.payload)
      savedPaths.push(outPath)
    }

    return {
      pathPrefix: savedPaths.length > 0
        ? savedPaths.map((filePath) => `@"${filePath}"`).join(' ') + ' '
        : '',
      imageBlocks,
      imageMetadataTexts,
    }
  }

  private parseAttachmentData(data: string): { payload: Buffer; mimeType?: string } | null {
    const match = data.match(/^data:([^;,]+)?;base64,(.*)$/)
    const encoded = match ? match[2] : data

    try {
      return {
        payload: Buffer.from(encoded ?? '', 'base64'),
        mimeType: match?.[1],
      }
    } catch {
      return null
    }
  }

  private async materializeImageAttachment(
    attachment: AttachmentRef,
    uploadDir: string,
  ): Promise<{ block: UserContentBlock; metadataText?: string } | null> {
    const source = this.readImageAttachmentPayload(attachment)
    if (!source) {
      return null
    }

    try {
      const resized = await maybeResizeAndDownsampleImageBuffer(
        source.payload,
        source.payload.length,
        source.ext,
      )
      const normalizedExt = this.normalizeImageExtension(resized.mediaType)
      const storedName = this.replaceFileExtension(
        this.sanitizeAttachmentName(attachment.name, attachment.type, normalizedExt),
        normalizedExt,
      )
      // Always stage the normalized bytes. ImageGen only accepts session uploads
      // and prior generated outputs, so an attachment can be edited without
      // granting the tool arbitrary filesystem read/upload access.
      const sourcePath = this.writeUploadAttachment(
        uploadDir,
        storedName,
        resized.buffer,
      )
      const metadataText = resized.dimensions
        ? createImageMetadataText(resized.dimensions, sourcePath)
        : sourcePath
          ? `[Image source: ${sourcePath}]`
          : undefined

      return {
        block: {
          type: 'image',
          source: {
            type: 'base64',
            media_type: `image/${normalizedExt}`,
            data: resized.buffer.toString('base64'),
          },
        },
        metadataText: metadataText ?? undefined,
      }
    } catch (error) {
      logError(error)
      console.warn(
        `[ConversationService] Failed to inline image attachment ${attachment.name ?? '<unnamed>'}; falling back to file path`,
      )
      return null
    }
  }

  private readImageAttachmentPayload(
    attachment: AttachmentRef,
  ): { payload: Buffer; ext: string; sourcePath?: string } | null {
    if (attachment.data) {
      const parsed = this.parseAttachmentData(attachment.data)
      if (!parsed) return null
      return {
        payload: parsed.payload,
        ext: this.getAttachmentExtension({
          ...attachment,
          mimeType: attachment.mimeType ?? parsed.mimeType,
        }),
      }
    }

    if (!attachment.path || attachment.isDirectory) {
      return null
    }

    try {
      return {
        payload: fs.readFileSync(attachment.path),
        ext: this.getAttachmentExtension(attachment),
        sourcePath: attachment.path,
      }
    } catch (error) {
      logError(error)
      return null
    }
  }

  private shouldInlineImageAttachment(attachment: AttachmentRef): boolean {
    if (attachment.isDirectory) return false
    if (attachment.type === 'image') return true
    if (attachment.mimeType?.startsWith('image/')) return true
    const candidate = attachment.path ?? attachment.name ?? ''
    return /\.(png|jpe?g|gif|webp)$/i.test(candidate)
  }

  private writeUploadAttachment(uploadDir: string, fileName: string, payload: Buffer): string {
    fs.mkdirSync(uploadDir, { recursive: true })
    const outPath = path.join(uploadDir, `${crypto.randomUUID()}-${fileName}`)
    fs.writeFileSync(outPath, payload)
    return outPath
  }

  private normalizeImageExtension(ext: string): string {
    const clean = ext.split('/').pop()?.split('+')[0]?.toLowerCase() || 'png'
    return clean === 'jpg' ? 'jpeg' : clean
  }

  private replaceFileExtension(fileName: string, ext: string): string {
    const cleanExt = this.normalizeImageExtension(ext)
    const base = fileName.replace(/\.[a-z0-9]+$/i, '')
    return `${base}.${cleanExt}`
  }

  private getAttachmentExtension(attachment: AttachmentRef): string {
    const byName = attachment.name?.match(/\.([a-z0-9]+)$/i)?.[1]
    if (byName) return byName

    const byPath = attachment.path?.match(/\.([a-z0-9]+)$/i)?.[1]
    if (byPath) return byPath

    const byMime = attachment.mimeType?.split('/')[1]?.split('+')[0]
    if (byMime) return byMime

    return attachment.type === 'image' ? 'png' : 'bin'
  }

  private sanitizeAttachmentName(
    name: string | undefined,
    type: AttachmentRef['type'],
    ext: string,
  ): string {
    const fallback = `${type}-attachment.${ext}`
    const normalized = (name || fallback).replace(/[^a-zA-Z0-9._-]/g, '_')
    return normalized || fallback
  }

  private getSdkTokenFromUrl(sdkUrl: string): string {
    const url = new URL(sdkUrl)
    return url.searchParams.get('token') || ''
  }
}

function controlRequestAbortReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  return new DOMException('The operation was aborted', 'AbortError')
}

function waitForControlPoll(timeoutMs: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return new Promise((resolve) => setTimeout(resolve, timeoutMs))
  if (signal.aborted) return Promise.reject(controlRequestAbortReason(signal))

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      signal.removeEventListener('abort', handleAbort)
      resolve()
    }, timeoutMs)
    const handleAbort = () => {
      clearTimeout(timeout)
      reject(controlRequestAbortReason(signal))
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    if (signal.aborted) handleAbort()
  })
}

function normalizeSessionPermissionUpdates(
  suggestions: unknown[] | undefined,
  toolName: string,
) {
  if (Array.isArray(suggestions) && suggestions.length > 0) {
    return suggestions.map((suggestion) => {
      if (!suggestion || typeof suggestion !== 'object') {
        return suggestion
      }
      return {
        ...suggestion,
        destination: 'session',
      }
    })
  }

  return [
    {
      type: 'addRules',
      rules: [{ toolName }],
      behavior: 'allow',
      destination: 'session',
    },
  ]
}

export const conversationService = new ConversationService()
registerAntigravitySwarmSteerHandler((payload) => conversationService.steerAntigravitySwarmMember(payload))
registerAntigravitySwarmRuntimeProbe((nativeSessionId) => conversationService.hasActiveAntigravitySwarmRuntime(nativeSessionId))
registerAntigravitySwarmResumeHandler((payload) => conversationService.resumeAntigravitySwarmSession(payload))
