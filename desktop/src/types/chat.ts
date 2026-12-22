import type { ScheduledTaskTrigger } from './task'
import type { PermissionMode } from './settings'
import type { RuntimeSelection } from './runtime'
import type { TeamMemberActivity, TeamMemberAutoRetry } from './team'
import type { BrowserTakeoverState, BrowserUseActivityEvent } from '../api/browserUse'
import type { ComputerUsePreviewPayload } from '../stores/livePreviewPipStore'
import type { ThemeStateSnapshot } from '../api/themes'

// Source: src/server/ws/events.ts

// ─── Client → Server ──────────────────────────────────────────────

export type ClientMessage =
  | { type: 'prewarm_session' }
  | { type: 'sync_state' }
  | { type: 'user_message'; content: string; attachments?: AttachmentRef[]; sessionReferences?: Array<{ sessionId: string }> }
  | {
      type: 'permission_response'
      requestId: string
      allowed: boolean
      rule?: string
      updatedInput?: Record<string, unknown>
      denyMessage?: string
      attachments?: AttachmentRef[]
      permissionUpdates?: PermissionUpdate[]
      // Execution-model switch applied together with an ExitPlanMode approval.
      runtimeOverride?: RuntimeSelection
    }
  | {
      type: 'computer_use_permission_response'
      requestId: string
      response: ComputerUsePermissionResponse
    }
  | { type: 'set_permission_mode'; mode: PermissionMode }
  | ({ type: 'set_runtime_config' } & RuntimeSelection)
  | { type: 'stop_generation' }
  | { type: 'ask_user_question_activity'; requestId: string }
  | { type: 'stop_background_task'; taskId: string }
  | { type: 'ping' }

export type AttachmentRef = {
  type: 'file' | 'image'
  name?: string
  path?: string
  data?: string
  mimeType?: string
  isDirectory?: boolean
  lineStart?: number
  lineEnd?: number
  diffSide?: 'old' | 'new'
  hunkId?: string
  note?: string
  referenceKind?: 'chat-selection'
  quote?: string
  selectionNumber?: number
}

export type PermissionUpdate =
  | {
      type: 'addRules' | 'replaceRules' | 'removeRules'
      rules: Array<{ toolName: string; ruleContent?: string }>
      behavior: 'allow' | 'deny' | 'ask'
      destination: 'userSettings' | 'projectSettings' | 'localSettings' | 'session' | 'cliArg'
    }
  | {
      type: 'setMode'
      mode: PermissionMode
      destination: 'userSettings' | 'projectSettings' | 'localSettings' | 'session' | 'cliArg'
    }
  | {
      type: 'addDirectories' | 'removeDirectories'
      directories: string[]
      destination: 'userSettings' | 'projectSettings' | 'localSettings' | 'session' | 'cliArg'
    }

export type UIAttachment = {
  type: 'file' | 'image'
  name: string
  path?: string
  data?: string
  previewUrl?: string
  mimeType?: string
  isDirectory?: boolean
  lineStart?: number
  lineEnd?: number
  diffSide?: 'old' | 'new'
  hunkId?: string
  note?: string
  referenceKind?: 'chat-selection'
  quote?: string
  selectionNumber?: number
}

// ─── Server → Client ──────────────────────────────────────────────

export type ServerMessage =
  | { type: 'connected'; sessionId: string }
  | {
      type: 'session_state'
      turnState: 'running' | 'idle'
      activeBackgroundTaskIds?: string[]
    }
  | {
      type: 'agent_run_event'
      runAgentId: string
      streamId: string
      targetAgentId: string
      targetAgentScopeId?: string
      event: AgentRunStreamMessage
    }
  | { type: 'content_start'; blockType: 'text' | 'tool_use'; toolName?: string; toolUseId?: string; originalToolUseId?: string; parentToolUseId?: string }
  | { type: 'content_delta'; text?: string; toolInput?: string }
  | { type: 'tool_use_complete'; toolName: string; toolUseId: string; originalToolUseId?: string; input: unknown; parentToolUseId?: string }
  | { type: 'tool_result'; toolUseId: string; originalToolUseId?: string; content: unknown; isError: boolean; parentToolUseId?: string; durationMs?: number }
  | {
      type: 'permission_request'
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
      /** Server epoch milliseconds; null cancels a previously announced automatic-answer timer. */
      autoAnswerDeadline?: number | null
    }
  | {
      type: 'computer_use_permission_request'
      requestId: string
      request: ComputerUsePermissionRequest
    }
  | {
      type: 'permission_resolved'
      requestId: string
      permissionType: 'tool' | 'computer_use'
      allowed?: boolean
    }
  | {
      type: 'permission_requests_snapshot'
      toolRequestIds: string[]
      computerUseRequestIds: string[]
      turnActive: boolean
    }
  | { type: 'user_message_replay'; content: string; scheduledTask?: ScheduledTaskTrigger; sessionReferences?: Array<{ sessionId: string }>; collaboration?: { sourceSessionId: string; messageId?: string } }
  | { type: 'message_complete'; usage: TokenUsage; timing?: TurnTiming; scheduledTask?: ScheduledTaskTrigger }
  /** `complete` marks a whole thinking block; without it `text` is a stream fragment. */
  | { type: 'thinking'; text: string; complete?: boolean }
  | {
      type: 'status'
      state: ChatState
      verb?: string
      attemptStart?: boolean
      /** Re-sent about once a second while a compaction summary streams; absent on the first `compacting` status. */
      compactProgress?: CompactProgress
      /** Explicitly flush any open streaming text block into a settled assistant message. */
      flushStream?: boolean
    }
  | {
      type: 'runtime_config_applied'
      providerId: string | null
      modelId: string
      effortLevel?: string
      openAIFastMode?: boolean
      requestedConfig?: { providerId: string | null; modelId: string; effortLevel?: string; openAIFastMode?: boolean }
    }
  // CLI 回传的权限模式变化（如 ExitPlanMode 退出 plan 后恢复、Shift+Tab）。
  // 桌面端据此把选择器校正回 CLI 的真实权限，避免本地影子值漂移。
  | { type: 'permission_mode_changed'; mode: PermissionMode }
  | { type: 'permission_mode_pending'; mode: PermissionMode; reason: 'after_turn' }
  | {
      type: 'api_retry'
      attempt: number
      maxRetries: number
      retryDelayMs: number
      errorStatus: number | null
      errorType?: string
      errorMessage?: string
      requestId?: string
    }
  // 流式请求失败后的恢复状态：可能安全重试流，也可能降级为非流式请求。
  | { type: 'streaming_fallback'; cause: StreamingFallbackCause }
  | { type: 'error'; message: string; code: string; retryable?: boolean; businessErrorCode?: string; transcriptMessageId?: string; permissionRequestId?: string; scope?: 'permission_mode' }
  | { type: 'background_task_stop_failed'; taskId: string; message: string }
  | { type: 'system_notification'; subtype: string; message?: string; data?: unknown }
  | { type: 'pong' }
  | { type: 'team_update'; teamName: string; members: TeamMemberStatus[]; incarnationId?: string; leadSessionId?: string; createdAt?: number }
  | { type: 'team_plan_updated'; teamName: string; sessionId: string; planId: string; revision: number; state: string; incarnationId: string }
  | { type: 'team_created'; teamName: string; incarnationId?: string; leadSessionId?: string; createdAt?: number }
  | { type: 'team_workbench_updated'; teamName: string; incarnationId?: string; leadSessionId?: string; createdAt?: number }
  | { type: 'team_deleted'; teamName: string; incarnationId?: string; leadSessionId?: string; createdAt?: number }
  | { type: 'task_update'; taskId: string; status: string; progress?: string }
  | { type: 'session_title_updated'; sessionId: string; title: string }
  /**
   * Another process (a terminal CLI run) appended to this session's transcript
   * and the server's local index committed it. Hint only: REST history stays
   * authoritative, so the client probes for new records before refetching.
   */
  | {
    type: 'session_transcript_changed'
    sessionId: string
    modifiedAt: string
    messageCount: number
  }
  /** Predicted next user prompt for the composer; sent after a turn ends. */
  | { type: 'prompt_suggestion'; suggestion: string }
  | { type: 'browser_use_activity'; activity: BrowserUseActivityEvent }
  | { type: 'browser_use_takeover'; takeover: BrowserTakeoverState }
  | { type: 'computer_use_preview'; preview: ComputerUsePreviewPayload }
  | { type: 'theme_state_updated'; snapshot: ThemeStateSnapshot }

export type CompactProgress = {
  /** Cumulative summary characters for the current compaction attempt; restarts from 0 on a CLI retry. */
  outputChars: number
}

export type AgentRunStreamMessage =
  | { type: 'content_start'; blockType: 'text' | 'tool_use'; toolName?: string; toolUseId?: string; originalToolUseId?: string; parentToolUseId?: string }
  | { type: 'content_delta'; text?: string; toolInput?: string }
  | { type: 'tool_use_complete'; toolName: string; toolUseId: string; originalToolUseId?: string; input: unknown; parentToolUseId?: string }
  | { type: 'tool_result'; toolUseId: string; originalToolUseId?: string; content: unknown; isError: boolean; parentToolUseId?: string; durationMs?: number }
  | { type: 'thinking'; text: string; complete?: boolean }
  | { type: 'status'; state: ChatState; verb?: string; attemptStart?: boolean }
  | { type: 'api_retry'; attempt: number; maxRetries: number; retryDelayMs: number; errorStatus: number | null; errorType?: string; errorMessage?: string; requestId?: string }
  | { type: 'streaming_fallback'; cause: StreamingFallbackCause }
  | { type: 'error'; message: string; code: string; retryable?: boolean; businessErrorCode?: string }

export type TokenUsage = {
  input_tokens: number
  output_tokens: number
  cache_read_tokens?: number
  cache_creation_tokens?: number
}

/** Mirrors the server's `TurnTiming`: milliseconds, `decode_ms` excludes prefill and tools. */
export type TurnTiming = {
  duration_ms: number
  duration_api_ms: number
  ttft_ms: number
  decode_ms: number
}

export type ChatState = 'idle' | 'thinking' | 'compacting' | 'tool_executing' | 'streaming' | 'permission_pending'

export type ApiRetryState = {
  attempt: number
  maxRetries: number
  retryDelayMs: number
  errorStatus: number | null
  errorType?: string
  errorMessage?: string
  requestId?: string
  receivedAt: number
}

export type StreamingFallbackCause = 'watchdog' | 'stream_error' | '404_stream_creation' | 'stream_retry' | 'unknown'

// 活动回合状态（与 apiRetry 同生命周期），不进消息历史。
export type StreamingFallbackState = {
  cause: StreamingFallbackCause
  receivedAt: number
}

export type TeamMemberStatus = {
  agentId: string
  role: string
  status: 'running' | 'idle' | 'completed' | 'error'
  /**
   * Omitted when the watcher cannot tell from the roster alone, so a receiver
   * keeps whatever the last full team read established.
   */
  activity?: TeamMemberActivity
  currentTask?: string
  /** Why the last turn failed; `null` says the member has recovered. */
  lastError?: string | null
  /** A pending automatic continuation; `null` once it has settled. */
  autoRetry?: TeamMemberAutoRetry | null
}

export type ComputerUseGrantFlags = {
  clipboardRead: boolean
  clipboardWrite: boolean
  systemKeyCombos: boolean
}

export type ComputerUseResolvedApp = {
  bundleId: string
  displayName: string
  path?: string
  iconDataUrl?: string
}

export type ComputerUseResolvedAppRequest = {
  requestedName: string
  resolved?: ComputerUseResolvedApp
  isSentinel: boolean
  alreadyGranted: boolean
  proposedTier: 'read' | 'click' | 'full'
}

export type ComputerUsePermissionRequest = {
  requestId: string
  reason: string
  apps: ComputerUseResolvedAppRequest[]
  requestedFlags: Partial<ComputerUseGrantFlags>
  screenshotFiltering: 'native' | 'none'
  tccState?: {
    accessibility: boolean
    screenRecording: boolean
  }
  willHide?: Array<{ bundleId: string; displayName: string }>
  autoUnhideEnabled?: boolean
}

export type ComputerUsePermissionResponse = {
  granted: Array<{
    bundleId: string
    displayName: string
    grantedAt: number
    tier?: 'read' | 'click' | 'full'
  }>
  denied: Array<{
    bundleId: string
    reason: 'user_denied' | 'not_installed'
  }>
  flags: ComputerUseGrantFlags
  userConsented?: boolean
}

export type ActivityTruncatedField = 'prompt' | 'result' | 'summary' | 'description'

export type ActivityTruncatedFields = Partial<Record<ActivityTruncatedField, true>>

export type AgentTaskNotification = {
  taskId: string
  toolUseId: string
  /** Runtime agent whose transcript owns this lifecycle. Undefined is root or legacy. */
  ownerAgentId?: string
  status: 'completed' | 'failed' | 'stopped'
  workflowRunId?: string
  summary?: string
  result?: string
  outputFile?: string
  usage?: BackgroundAgentTaskUsage
  timestamp?: string
  /** Fields trimmed by the in-memory activity budget; full text remains on disk. */
  truncatedFields?: ActivityTruncatedFields
}

export type BackgroundAgentTaskUsage = {
  totalTokens?: number
  toolUses?: number
  durationMs?: number
}

export type BackgroundAgentTask = {
  taskId: string
  toolUseId?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  description?: string
  taskType?: string
  workflowName?: string
  workflowRunId?: string
  prompt?: string
  result?: string
  summary?: string
  lastToolName?: string
  outputFile?: string
  usage?: BackgroundAgentTaskUsage
  startedAt: number
  updatedAt: number
  /** Fields trimmed by the in-memory activity budget; full text remains on disk. */
  truncatedFields?: ActivityTruncatedFields
}

export type MemoryEventFile = {
  path: string
  action?: 'saved' | 'updated' | 'created' | 'deleted' | 'loaded' | 'failed'
  summary?: string
}

export type GoalEventAction = 'created' | 'replaced' | 'status' | 'paused' | 'resumed' | 'completed' | 'cleared' | 'message'

export type ActiveGoalState = {
  action: Exclude<GoalEventAction, 'cleared' | 'message'>
  status?: string
  objective?: string
  budget?: string
  elapsed?: string
  continuations?: string
  message?: string
  updatedAt: number
}

// ─── UI Message model (rendered in MessageList) ───────────────────

export type TaskSummaryItem = {
  id: string
  subject: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

export type UIMessage =
  /**
   * `teammateFrom` marks a turn that arrived from another agent rather than
   * from the person at the keyboard. Without it a teammate's instruction and
   * the user's own prompt render identically, which is what flattened the
   * member transcript.
   */
  | { id: string; type: 'user_text'; content: string; scheduledTask?: ScheduledTaskTrigger; sessionReferences?: Array<{ sessionId: string }>; collaboration?: { sourceSessionId: string; messageId?: string }; modelContent?: string; transcriptMessageId?: string; timestamp: number; attachments?: UIAttachment[]; pending?: boolean; optimisticQueued?: boolean; awaitingReplay?: boolean; teammateFrom?: string }
  | { id: string; type: 'assistant_text'; content: string; transcriptMessageId?: string; timestamp: number; model?: string }
  | { id: string; type: 'thinking'; content: string; timestamp: number }
  | {
      id: string
      type: 'tool_use'
      toolName: string
      toolUseId: string
      originalToolUseId?: string
      input: unknown
      timestamp: number
      parentToolUseId?: string
      isPending?: boolean
      status?: 'stopped'
      partialInput?: string
    }
  | { id: string; type: 'tool_result'; toolUseId: string; originalToolUseId?: string; content: unknown; isError: boolean; timestamp: number; parentToolUseId?: string; durationMs?: number }
  | { id: string; type: 'background_task'; task: BackgroundAgentTask; timestamp: number }
  | {
      id: string
      type: 'system'
      content: string
      generationStopped?: boolean
      /** Background tasks whose results started this turn without a user send. */
      backgroundContinueTaskIds?: string[]
      transcriptMessageId?: string
      timestamp: number
    }
  | {
      id: string
      type: 'compact_summary'
      title: string
      phase?: 'compacting' | 'complete'
      summary?: string
      trigger?: 'manual' | 'auto'
      preTokens?: number
      messagesSummarized?: number
      /** Summary characters generated so far; only meaningful while `phase` is `compacting`. */
      outputChars?: number
      timestamp: number
    }
  | {
      id: string
      type: 'goal_event'
      action: GoalEventAction
      status?: string
      objective?: string
      budget?: string
      elapsed?: string
      continuations?: string
      message?: string
      timestamp: number
    }
  | {
      id: string
      type: 'memory_event'
      event: 'saved' | 'updated' | 'loaded' | 'failed'
      files: MemoryEventFile[]
      message?: string
      teamCount?: number
      timestamp: number
    }
  | {
      id: string
      type: 'permission_request'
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
      timestamp: number
    }
  | { id: string; type: 'error'; message: string; code: string; businessErrorCode?: string; transcriptMessageId?: string; timestamp: number }
  | { id: string; type: 'task_summary'; tasks: TaskSummaryItem[]; timestamp: number }
