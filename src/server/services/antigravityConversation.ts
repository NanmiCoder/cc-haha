import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import {
  ASK_USER_QUESTION_CLARIFY_MESSAGE,
  ASK_USER_QUESTION_CLARIFY_WITH_QUESTIONS_PREFIX,
} from '../../constants/messages.js'
import {
  acpModeToCcHahaPermissionMode,
  acpObject,
  ANTIGRAVITY_DEFAULT_MODEL,
  AntigravityError,
  configOption,
  formatAntigravityAccountLabel,
  getAntigravityAuthEpoch,
  parseAntigravitySessionTitle,
  parseAvailableCommands,
  readLocalAntigravityAuthSnapshot,
  type AntigravityAcp,
  type AntigravitySlashCommand,
} from './antigravityAcp.js'
import {
  getContextWindowForModel,
  MODEL_CONTEXT_WINDOW_DEFAULT,
} from '../../utils/context.js'
import {
  estimateAntigravityBrowserUseTokens,
  isAntigravityBrowserUseToolName,
  resolveAntigravityBrowserUseToolName,
  type AntigravityBrowserUseBridge,
} from './antigravityBrowserUseBridge.js'
import {
  estimateAntigravityComputerUseTokens,
  isAntigravityComputerUseToolName,
  type AntigravityComputerUseBridge,
} from './antigravityComputerUseBridge.js'
import {
  estimateAntigravitySessionReferenceTokens,
  isAntigravitySessionReferenceToolName,
  resolveAntigravitySessionReferenceToolName,
  type AntigravitySessionReferenceBridge,
} from './antigravitySessionReferenceBridge.js'
import {
  estimateAntigravityThemeDiyTokens,
  isAntigravityThemeDiyToolName,
  resolveAntigravityThemeDiyToolName,
  type AntigravityThemeDiyBridge,
} from './antigravityThemeDiyBridge.js'
import { AntigravityTurnFileTracker } from './antigravityFileSnapshot.js'
import { splitSessionReferenceContext } from './sessionReferenceContext.js'
import {
  antigravityFullTranscriptPath,
  antigravityTranscriptPath,
  parseAntigravityFirstTurnBaseline,
  parseAntigravityTranscriptUsageSummary,
  readAntigravitySubagentRegistry,
  readAntigravityTranscript,
  type AntigravityTranscriptCheckpointInfo,
} from './antigravityTranscriptAdapter.js'

const CANCEL_TIMEOUT_MS = 3_000
const DEFAULT_SUBAGENT_POLL_INTERVAL_MS = 1_000
const DEFAULT_SUBAGENT_WAIT_FLUSH_MS = 1_500
const DEFAULT_INCREMENTAL_FLUSH_MS = 400
const DEFAULT_CHUNK_IDLE_FLUSH_MS = 3_000
const DEFAULT_EXECUTOR_ERROR_MAX_RETRIES = 2
const DEFAULT_EXECUTOR_ERROR_RETRY_DELAY_MS = 1_500
const ANTIGRAVITY_RETRY_CONTINUE_PROMPT = 'Continue.'
const ASYNC_SUBAGENT_LAUNCH_HEADER =
  'Async agent launched successfully.\nThe agent is working in the background. You will be notified automatically when it completes.'
const TRANSCRIPT_BASELINE_SCAN_BYTES = 128 * 1024
const TRANSCRIPT_TAIL_CHUNK_BYTES = 64 * 1024
const TRANSCRIPT_TAIL_MAX_READ_BYTES = 4 * 1024 * 1024
const SAFE_SESSION_ID_RE = /^[A-Za-z0-9_-]{1,256}$/
const ELICITATION_SELECT_KEY_RE = /^q([1-9]\d*)$/
const ELICITATION_OTHER_KEY_RE = /^q([1-9]\d*)_other$/
const ELICITATION_OTHER_DESC_PREFIX = 'Optional free-form answer to: '

export type AntigravityExecutorWarning = {
  message: string
  retryable: boolean
  errorStatus: number | null
  errorType: string
}

const EXECUTOR_WARNING_LINE_RE = /^\n?⚠[ \t]+([^\r\n]+)\n?$/

/**
 * Recognizes standalone upstream executor error chunks injected by `agy acp`
 * (e.g. `\n⚠ NOT_FOUND (code 404): Requested entity was not found.\n`) while
 * leaving ordinary assistant prose containing `⚠` untouched.
 */
export function parseAntigravityExecutorWarning(text: string): AntigravityExecutorWarning | null {
  const match = EXECUTOR_WARNING_LINE_RE.exec(text)
  if (!match) return null
  const message = match[1]!.trim()
  if (!message) return null
  if (
    /\bNOT_FOUND\s*\(code\s+404\):\s*Requested entity was not found\.?/i.test(message) ||
    /\btransport error\s*\(NotFound,\s*HTTP\s*404\)/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: 404, errorType: 'not_found' }
  }
  if (
    /\b(?:Individual|Third-party)\s+quota reached\b/i.test(message) ||
    /\bRESOURCE_EXHAUSTED\s*\(code\s+429\)/i.test(message) ||
    /\bexhausted your (?:quota|capacity)\b/i.test(message)
  ) {
    return { message, retryable: false, errorStatus: 429, errorType: 'rate_limit' }
  }
  if (/\bprepaid balance is insufficient\b|\bprepaid wallet is empty\b/i.test(message)) {
    return { message, retryable: false, errorStatus: 402, errorType: 'billing_error' }
  }
  if (/\bINVALID_ARGUMENT\s*\(code\s+400\)/i.test(message)) {
    return { message, retryable: false, errorStatus: 400, errorType: 'api_error' }
  }
  if (/\bUNAUTHENTICATED\s*\(code\s+401\)/i.test(message)) {
    return { message, retryable: false, errorStatus: 401, errorType: 'authentication_error' }
  }
  if (/\bPERMISSION_DENIED\s*\(code\s+403\)/i.test(message)) {
    return { message, retryable: false, errorStatus: 403, errorType: 'permission_error' }
  }
  if (
    /\bUNAVAILABLE\s*\(code\s+503\)/i.test(message) ||
    /^agent executor error:.*\bService Unavailable\b/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: 503, errorType: 'overloaded_error' }
  }
  if (
    /\bINTERNAL\s*\(code\s+500\)/i.test(message) ||
    /^agent executor error:.*\bInternal Server Error\b/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: 500, errorType: 'api_error' }
  }
  if (
    /\bDEADLINE_EXCEEDED\s*\(code\s+504\)/i.test(message) ||
    /^agent executor error:.*\bGateway Timeout\b/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: 504, errorType: 'timeout_error' }
  }
  if (/^agent executor error:.*\bBad Gateway\b/i.test(message)) {
    return { message, retryable: true, errorStatus: 502, errorType: 'api_error' }
  }
  if (
    /^There was a network issue connecting to the server,\s*please try again\.?$/i.test(message) ||
    /^agent executor error:.*(?:request failed|connection reset|unexpected EOF|TLS handshake timeout|timeout)/i.test(message)
  ) {
    return { message, retryable: true, errorStatus: null, errorType: 'connection_error' }
  }
  return null
}

type Frame = Record<string, unknown>
type Option = { optionId: string; name: string; kind?: unknown }
type ElicitationOption = { constValue: string; title: string }
type ElicitationQuestion = {
  index: number
  selectKey?: string
  otherKey?: string
  question: string
  multiSelect: boolean
  options: ElicitationOption[]
}
type ElicitationPending = {
  id: number | string
  kind: 'elicitation'
  toolUseId: string
  questions: ElicitationQuestion[]
  allowFreeText: boolean
  hasNativeToolCall: boolean
}
type PendingPermission =
  | ({ options: Option[]; toolUseId?: string } & (
      | { id: number | string; question?: string }
      | { promptToolUseId: string; question: string }
    ))
  | ElicitationPending
type PromptQuestion = {
  tool: Frame
  question: string
  options: Option[]
  echo: string
  buffered: string
}
type ResolvedQuestionResult = {
  questions: Frame[]
  answers?: Record<string, string>
  annotations?: Record<string, { notes: string }>
  handedOff?: boolean
  handoffMessage?: string
}

type AccumulatedUsage = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
}

type PromptUsageDetails = AccumulatedUsage & {
  responseOutputTokens: number
  totalTokens: number
}

function createEmptyUsage(): AccumulatedUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
  }
}

function readPromptUsageDetails(rawUsage: unknown): PromptUsageDetails {
  const usage = acpObject(rawUsage)
  const inputTokens = typeof usage?.inputTokens === 'number' && Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0
  const rawOutputTokens = typeof usage?.outputTokens === 'number' && Number.isFinite(usage.outputTokens) ? usage.outputTokens : 0
  const thoughtTokens = typeof usage?.thoughtTokens === 'number' && Number.isFinite(usage.thoughtTokens) ? usage.thoughtTokens : 0
  const cacheReadTokens = typeof usage?.cachedReadTokens === 'number' && Number.isFinite(usage.cachedReadTokens)
    ? usage.cachedReadTokens
    : typeof usage?.cacheReadTokens === 'number' && Number.isFinite(usage.cacheReadTokens)
      ? usage.cacheReadTokens
      : 0
  const cacheCreationTokens = typeof usage?.cachedWriteTokens === 'number' && Number.isFinite(usage.cachedWriteTokens)
    ? usage.cachedWriteTokens
    : typeof usage?.cacheCreationTokens === 'number' && Number.isFinite(usage.cacheCreationTokens)
      ? usage.cacheCreationTokens
      : 0
  const reportedTotalTokens = typeof usage?.totalTokens === 'number' && Number.isFinite(usage.totalTokens) ? usage.totalTokens : undefined
  // Real `agy acp` reports `outputTokens` inclusive of `thoughtTokens` (matching SQLite
  // ModelUsageStats field 3 = thinking + response), with `totalTokens = input + cached + output`.
  // When `totalTokens` proves inclusive semantics, do not add `thoughtTokens` twice.
  const promptSum = inputTokens + cacheReadTokens + cacheCreationTokens
  const thoughtIncludedInOutput =
    thoughtTokens > 0 &&
    rawOutputTokens >= thoughtTokens &&
    reportedTotalTokens !== undefined &&
    reportedTotalTokens > 0 &&
    Math.abs(reportedTotalTokens - (promptSum + rawOutputTokens)) <
      Math.abs(reportedTotalTokens - (promptSum + rawOutputTokens + thoughtTokens))
  const outputTokens = thoughtIncludedInOutput ? rawOutputTokens : rawOutputTokens + thoughtTokens
  const responseOutputTokens = thoughtIncludedInOutput
    ? Math.max(0, rawOutputTokens - thoughtTokens)
    : rawOutputTokens
  const totalTokens = reportedTotalTokens !== undefined && reportedTotalTokens > 0
    ? reportedTotalTokens
    : promptSum + outputTokens
  return {
    inputTokens,
    outputTokens,
    responseOutputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    totalTokens,
  }
}

function readPromptUsage(rawUsage: unknown): AccumulatedUsage {
  const details = readPromptUsageDetails(rawUsage)
  return {
    inputTokens: details.inputTokens,
    outputTokens: details.outputTokens,
    cacheReadTokens: details.cacheReadTokens,
    cacheCreationTokens: details.cacheCreationTokens,
  }
}

function isCheckpointRequestUsage(
  used: number,
  checkpoint: Pick<AntigravityTranscriptCheckpointInfo, 'requestTotalTokens' | 'summaryTokens'>,
): boolean {
  if (checkpoint.requestTotalTokens <= 0) return false
  const promptOnly = Math.max(0, checkpoint.requestTotalTokens - checkpoint.summaryTokens)
  return (
    used === checkpoint.requestTotalTokens ||
    (promptOnly > 0 && used >= promptOnly && used <= checkpoint.requestTotalTokens)
  )
}

function addAccumulatedUsage(target: AccumulatedUsage, delta: AccumulatedUsage): void {
  target.inputTokens += delta.inputTokens
  target.outputTokens += delta.outputTokens
  target.cacheReadTokens += delta.cacheReadTokens
  target.cacheCreationTokens += delta.cacheCreationTokens
}

type Turn = {
  entries: Frame[]
  permissions: Map<string, PendingPermission>
  pendingAskTools: Map<string, Frame>
  resolvedQuestions: Map<string, ResolvedQuestionResult>
  promptQuestion?: PromptQuestion
  promptAnswer?: { toolUseId: string; question: string; label: string }
  chunk?: {
    kind: 'text' | 'thinking'
    text: string
    index: number
    uuid: string
    timestamp: string
    persistedLength: number
  }
  nextIndex: number
  started: number
  apiDurationMs: number
  decodeDurationMs: number
  ttftDurationMs: number
  ttftCount: number
  lastTtftMs?: number
  modelPhaseStart?: number
  decodeStart?: number
  lastChunkAt?: number
  isCompact: boolean
  preCompactTokens: number
  compactCommandXml?: string
  lastUsageUpdateUsed?: number
  lastTranscriptCheckpoint?: AntigravityTranscriptCheckpointInfo
  usedForkSeed?: boolean
  hasOutput: boolean
  userUuid?: string
  detached: boolean
  promptSeq: number
  accumulatedUsage: AccumulatedUsage
  liveTranscriptUsage: AccumulatedUsage
  usedSubagent: boolean
  subagentPhaseStart?: number
  subagentDurationMs: number
  subagentWaitNotified: boolean
  transcriptByteOffset: number
  transcriptPendingLine: string
  transcriptDecoder: StringDecoder
  seenTranscriptSteps: Set<number>
  nativeEnd?: { result: Frame; error?: AntigravityError }
  executorWarning?: AntigravityExecutorWarning
  executorRetryAttempts: number
  retryWaiting: boolean
  activityDuringRetryWait: boolean
  retryTimer?: ReturnType<typeof setTimeout>
  retryAbort?: () => void
  replyOpen: boolean
  finishing: boolean
  cancelled: boolean
  enrichableToolUses: Map<string, { uuid: string; timestamp: string; name: string; input: Frame }>
  flushTimer?: ReturnType<typeof setTimeout>
  appendFailed: boolean
  chunkIdleTimer?: ReturnType<typeof setTimeout>
  cancelTimer?: ReturnType<typeof setTimeout>
  fallbackAbort?: AbortController
  resolve: () => void
}

type ProjectedTool = {
  name: string
  input: Frame
  displayName?: string
  description?: string
  antigravityToolName?: string
  subagentName?: string
  subagentId?: string
  isSubagentInvoke?: boolean
}

export type AntigravityTurnFinishedInfo = {
  cancelled: boolean
  failed: boolean
  isCompact: boolean
  hadOutput: boolean
  permissionMode: string
}

export type AntigravityConversationOptions = {
  computerUseBridge?: AntigravityComputerUseBridge | null
  browserUseBridge?: AntigravityBrowserUseBridge | null
  sessionReferenceBridge?: AntigravitySessionReferenceBridge | null
  themeDiyBridge?: AntigravityThemeDiyBridge | null
  resolveInlineSessionReferences?: (sessionIds: string[], signal?: AbortSignal) => Promise<string | undefined>
  onAvailableCommands?: (commands: AntigravitySlashCommand[]) => void
  onConfigOptionsUpdated?: (config: { modelId?: string; effortLevel?: string; permissionMode?: string; runtimeChanged: boolean }) => void
  onSessionTitleUpdated?: (title: string) => void
  onTurnFinished?: (info: AntigravityTurnFinishedInfo) => void
  antigravityAppDataDir?: string
  subagentPollIntervalMs?: number
  subagentWaitFlushMs?: number
  incrementalFlushMs?: number
  chunkIdleFlushMs?: number
  executorErrorMaxRetries?: number
  executorErrorRetryDelayMs?: number
  pendingForkSeedContext?: string
  onForkSeedConsumed?: () => Promise<void> | void
  isSideChat?: boolean
  sessionId?: string
  workDir?: string
}

type ContextUsageState = {
  used: number
  size?: number
  model?: string
}

type CumulativeUsageState = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  totalAPIDuration: number
  totalDecodeDuration: number
  totalTtftDuration: number
  totalTtftCount: number
  lastTtftDuration: number | null
  totalDuration: number
  totalLinesAdded: number
  totalLinesRemoved: number
}

type ContextCategory = {
  name: string
  tokens: number
  color: string
}

function parseManualCompactPrompt(userContent: Frame[]): { args: string } | null {
  if (userContent.length === 0) return null
  const textParts: string[] = []
  for (const block of userContent) {
    if (block.type !== 'text' || typeof block.text !== 'string') return null
    textParts.push(block.text)
  }
  const trimmed = textParts.join('\n').trim()
  if (!/^\/compact(?:\s|$)/i.test(trimmed)) return null
  return { args: trimmed.slice('/compact'.length).trim() }
}

function formatCompactLocalCommandXml(args: string): string {
  return args
    ? `<command-name>/compact</command-name><command-args>${args}</command-args>`
    : '<command-name>/compact</command-name>'
}

function countUserContentChars(userContent: Frame[]): number {
  let chars = 0
  for (const block of userContent) {
    if (block.type === 'text' && typeof block.text === 'string') {
      chars += block.text.length
    }
  }
  return chars
}

function prependForkSeedToPrompt(seedContext: string, prompt: Frame[]): Frame[] {
  const first = prompt[0]
  if (first?.type === 'text' && typeof first.text === 'string') {
    return [{ ...first, text: `${seedContext}\n\n${first.text}` }, ...prompt.slice(1)]
  }
  return [{ type: 'text', text: seedContext }, ...prompt]
}

function buildContextGridRows(
  categories: ContextCategory[],
  used: number,
  maxTokens: number,
  filledSquares: number,
): Array<Array<{
  color: string
  isFilled: boolean
  categoryName: string
  tokens: number
  percentage: number
  squareFullness: number
}>> {
  const filledCategories = categories.filter(cat => cat.name !== 'Free space' && cat.tokens > 0)
  const counts = new Array<number>(filledCategories.length).fill(0)
  if (filledSquares > 0 && used > 0 && filledCategories.length > 0) {
    const exact = filledCategories.map(cat => (cat.tokens / used) * filledSquares)
    let assigned = 0
    for (let i = 0; i < exact.length; i++) {
      counts[i] = Math.floor(exact[i]!)
      assigned += counts[i]!
    }
    let remainder = filledSquares - assigned
    const order = exact
      .map((val, idx) => ({ idx, frac: val - Math.floor(val) }))
      .sort((a, b) => b.frac - a.frac || a.idx - b.idx)
    for (let i = 0; i < order.length && remainder > 0; i++) {
      counts[order[i]!.idx]! += 1
      remainder -= 1
    }
  }

  const cells: Array<{ color: string; isFilled: boolean; categoryName: string }> = []
  for (let i = 0; i < filledCategories.length; i++) {
    const cat = filledCategories[i]!
    const count = counts[i]!
    for (let j = 0; j < count; j++) {
      cells.push({ color: cat.color, isFilled: true, categoryName: cat.name })
    }
  }
  while (cells.length < 100) {
    cells.push({ color: '#a1a1aa', isFilled: false, categoryName: 'Free space' })
  }

  const tokensPerSquare = Math.round(maxTokens / 100)
  return Array.from({ length: 10 }, (_, row) =>
    Array.from({ length: 10 }, (_, col) => {
      const cell = cells[row * 10 + col]!
      return {
        color: cell.color,
        isFilled: cell.isFilled,
        categoryName: cell.categoryName,
        tokens: tokensPerSquare,
        percentage: 1,
        squareFullness: cell.isFilled ? 1 : 0,
      }
    }),
  )
}

function textContent(value: unknown): string {
  const block = acpObject(value)
  return block?.type === 'text' && typeof block.text === 'string' ? block.text : ''
}

function imageContentBlock(value: unknown): Frame | null {
  const block = acpObject(value)
  if (block?.type !== 'image') return null
  const mimeType = typeof block.mimeType === 'string'
    ? block.mimeType
    : typeof block.mime_type === 'string'
      ? block.mime_type
      : undefined
  const data = typeof block.data === 'string' ? block.data : undefined
  if (mimeType && data) {
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: mimeType,
        data,
      },
    }
  }
  const source = acpObject(block.source)
  if (source?.type === 'base64' && typeof source.media_type === 'string' && typeof source.data === 'string') {
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: source.media_type,
        data: source.data,
      },
    }
  }
  return null
}

function fallbackToolName(tool: Frame): string {
  // ACP 标题是显示文本，不应触发同名的 Claude Code 特殊工具逻辑。
  return typeof tool.title === 'string' && tool.title.trim() ? `Antigravity: ${tool.title}` : 'Antigravity'
}

function toolContentText(content: string | Frame[]): string {
  if (typeof content === 'string') return content
  return content
    .map(block => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
}

function collectToolContentItems(
  items: unknown[],
  textParts: string[],
  imageBlocks: Frame[],
): void {
  for (const value of items) {
    const item = acpObject(value)
    if (!item) continue
    if (item.type === 'content') {
      const text = textContent(item.content)
      if (text) textParts.push(text)
      const image = imageContentBlock(item.content)
      if (image) imageBlocks.push(image)
    } else if (item.type === 'text') {
      const text = textContent(item)
      if (text) textParts.push(text)
    } else if (item.type === 'image') {
      const image = imageContentBlock(item)
      if (image) imageBlocks.push(image)
    } else if (item.type === 'diff' && typeof item.path === 'string') {
      textParts.push(item.path)
    }
  }
}

function toolContent(tool: Frame): string | Frame[] {
  const output = acpObject(tool.rawOutput)
  const commandOutput = output?.combinedOutput ?? output?.combined_output ?? output?.output
  const textParts: string[] = []
  const imageBlocks: Frame[] = []
  if (Array.isArray(tool.content) && tool.content.length > 0) {
    collectToolContentItems(tool.content, textParts, imageBlocks)
  }
  if (Array.isArray(output?.content) && output.content.length > 0) {
    if (textParts.length === 0 && imageBlocks.length === 0) {
      collectToolContentItems(output.content, textParts, imageBlocks)
    } else if (imageBlocks.length === 0) {
      collectToolContentItems(output.content, [], imageBlocks)
    }
  }
  const text = typeof commandOutput === 'string' ? commandOutput : textParts.join('\n')
  if (imageBlocks.length > 0) {
    return [
      ...(text ? [{ type: 'text', text }] : []),
      ...imageBlocks,
    ]
  }
  if (text) return text
  return typeof tool.rawOutput === 'string' ? tool.rawOutput : typeof tool.title === 'string' ? tool.title : ''
}

function toolHasFinished(tool: Frame): boolean {
  return tool.status === 'completed' || tool.status === 'failed'
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

function extractDiffBlock(tool: Frame): { path?: string; oldText?: string; newText?: string } | undefined {
  if (!Array.isArray(tool.content)) return undefined
  for (const item of tool.content) {
    const record = acpObject(item)
    if (record?.type === 'diff') {
      return {
        path: typeof record.path === 'string' ? record.path : undefined,
        oldText: typeof record.oldText === 'string' ? record.oldText : undefined,
        newText: typeof record.newText === 'string' ? record.newText : undefined,
      }
    }
  }
  return undefined
}

function extractLocationPath(tool: Frame): string | undefined {
  if (!Array.isArray(tool.locations)) return undefined
  for (const item of tool.locations) {
    const record = acpObject(item)
    if (typeof record?.path === 'string' && record.path.trim()) return record.path
  }
  return undefined
}

/**
 * Extract child subagent/swarm-worker conversationId from ACP toolCallId prefix.
 * Verified in `agy 1.5.17`: child calls arrive as `<childConversationId>:call_<digits>`.
 */
export function parseSubagentToolCallPrefix(toolCallId: string | undefined): string | undefined {
  if (!toolCallId) return undefined
  const colon = toolCallId.indexOf(':')
  if (colon <= 0) return undefined
  const prefix = toolCallId.slice(0, colon)
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(prefix)) return undefined
  return prefix
}

function isInteractionToolCallId(toolCallId: string | undefined): boolean {
  if (!toolCallId) return false
  if (toolCallId.startsWith('interaction_')) return true
  const prefix = parseSubagentToolCallPrefix(toolCallId)
  return Boolean(prefix && toolCallId.slice(prefix.length + 1).startsWith('interaction_'))
}

function extractSpecificAllowAlwaysLabel(option: Option | undefined): string | undefined {
  const raw = typeof option?.name === 'string' ? option.name.trim() : ''
  if (!raw) return undefined
  if (/^(?:allow\s+always|always\s+allow)$/i.test(raw)) return undefined
  return raw.length > 160 ? `${raw.slice(0, 157)}...` : raw
}

type ProjectedTodoItem = {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

function normalizePlanStepsToTodos(rawSteps: unknown): ProjectedTodoItem[] {
  if (!Array.isArray(rawSteps)) return []
  const todos: ProjectedTodoItem[] = []
  for (const item of rawSteps) {
    const step = acpObject(item)
    if (!step) continue
    const baseText = firstString(step.title, step.content, step.subject, step.text)?.trim()
    if (!baseText) continue
    const rawStatus = typeof step.status === 'string' ? step.status.trim().toLowerCase() : 'pending'
    if (rawStatus === 'done' || rawStatus === 'completed') {
      todos.push({ content: baseText, status: 'completed' })
    } else if (rawStatus === 'in_progress' || rawStatus === 'in-progress' || rawStatus === 'running' || rawStatus === 'active') {
      todos.push({ content: baseText, status: 'in_progress', activeForm: baseText })
    } else if (rawStatus === 'skipped') {
      todos.push({ content: `${baseText} (skipped)`, status: 'completed' })
    } else if (rawStatus === 'failed' || rawStatus === 'error') {
      todos.push({ content: `${baseText} (failed)`, status: 'pending' })
    } else {
      todos.push({ content: baseText, status: 'pending' })
    }
  }
  return todos
}

function joinReplacementChunks(chunks: unknown, key: 'TargetContent' | 'ReplacementContent'): string | undefined {
  if (!Array.isArray(chunks) || chunks.length === 0) return undefined
  const parts = chunks
    .map(acpObject)
    .map(chunk => (typeof chunk?.[key] === 'string' ? chunk[key] as string : ''))
  return parts.join('\n---\n')
}

function readPromptQuestion(tool: Frame): PromptQuestion | undefined {
  if (tool.name !== 'ask_question') return
  const questions = acpObject(tool.rawInput)?.questions
  if (!Array.isArray(questions) || questions.length !== 1) return
  const input = acpObject(questions[0])
  if (!input || typeof input.question !== 'string' || !input.question.trim() || input.is_multi_select !== false) return
  const labels: unknown = input.options
  if (!Array.isArray(labels) || !labels.length || !labels.every((label): label is string => typeof label === 'string' && !!label.trim()) || new Set(labels).size !== labels.length) return
  const options = labels.map((name, index) => ({ name, optionId: String(index + 1) }))
  return {
    tool, question: input.question, options, buffered: '',
    echo: `\n${input.question}\n${options.map(option => `- [${option.optionId}] ${option.name}\n`).join('')}`,
  }
}

function questionInput(question: string, options: Option[]): Frame {
  return {
    allowFreeText: false,
    questions: [{ question, header: 'Antigravity', multiSelect: false, options: options.map(option => ({ label: option.name })) }],
  }
}

function parseElicitationOptions(raw: unknown): ElicitationOption[] {
  if (!Array.isArray(raw)) return []
  const options: ElicitationOption[] = []
  for (const item of raw) {
    const entry = acpObject(item)
    if (entry && typeof entry.const === 'string' && entry.const.length > 0 && typeof entry.title === 'string' && entry.title.trim()) {
      options.push({ constValue: entry.const, title: entry.title })
    }
  }
  return options
}

function parseStringEnumOptions(raw: unknown): ElicitationOption[] {
  if (!Array.isArray(raw)) return []
  const options: ElicitationOption[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      options.push({ constValue: item, title: item })
    }
  }
  return options
}

function parseElicitationForm(params: Frame): { questions: ElicitationQuestion[]; allowFreeText: boolean } | undefined {
  if (params.mode !== 'form') return undefined
  const schema = acpObject(params.requestedSchema)
  const properties = acpObject(schema?.properties)
  if (!properties) return undefined

  type DraftEntry = {
    selectKey?: string
    selectProp?: Frame
    otherKey?: string
    otherProp?: Frame
  }
  const byIndex = new Map<number, DraftEntry>()
  for (const [key, value] of Object.entries(properties)) {
    const prop = acpObject(value)
    if (!prop) return undefined
    const selectMatch = key.match(ELICITATION_SELECT_KEY_RE)
    if (selectMatch) {
      const index = Number(selectMatch[1])
      const draft = byIndex.get(index) ?? {}
      draft.selectKey = key
      draft.selectProp = prop
      byIndex.set(index, draft)
      continue
    }
    const otherMatch = key.match(ELICITATION_OTHER_KEY_RE)
    if (otherMatch) {
      const index = Number(otherMatch[1])
      const draft = byIndex.get(index) ?? {}
      draft.otherKey = key
      draft.otherProp = prop
      byIndex.set(index, draft)
      continue
    }
    // Unrecognized form field: let AGY fall back cleanly rather than misrendering an unknown form.
    return undefined
  }

  const sortedIndices = [...byIndex.keys()].sort((a, b) => a - b)
  if (sortedIndices.length === 0) return undefined

  const fallbackMessage = typeof params.message === 'string' ? params.message.trim() : ''
  const seenQuestions = new Set<string>()
  const questions: ElicitationQuestion[] = []

  for (const index of sortedIndices) {
    const entry = byIndex.get(index)!
    let multiSelect = false
    let options: ElicitationOption[] = []

    if (entry.selectProp) {
      if (entry.selectProp.type === 'array') {
        multiSelect = true
        const items = acpObject(entry.selectProp.items)
        options = parseElicitationOptions(items?.anyOf)
        if (options.length === 0) options = parseStringEnumOptions(items?.enum)
      } else if (entry.selectProp.type === 'string') {
        multiSelect = false
        options = parseElicitationOptions(entry.selectProp.oneOf)
        if (options.length === 0) options = parseStringEnumOptions(entry.selectProp.enum)
      } else {
        return undefined
      }
      if (options.length === 0) return undefined
    }

    if (entry.otherProp && entry.otherProp.type !== 'string') {
      return undefined
    }

    if (options.length === 0 && !entry.otherKey) {
      return undefined
    }

    const selectTitle = typeof entry.selectProp?.title === 'string' ? entry.selectProp.title.trim() : ''
    const selectDesc = typeof entry.selectProp?.description === 'string' ? entry.selectProp.description.trim() : ''
    const otherTitleRaw = typeof entry.otherProp?.title === 'string' ? entry.otherProp.title.trim() : ''
    const otherTitle = otherTitleRaw && otherTitleRaw.toLowerCase() !== 'other' ? otherTitleRaw : ''
    const otherDescRaw = typeof entry.otherProp?.description === 'string' ? entry.otherProp.description.trim() : ''
    const otherDesc = otherDescRaw.startsWith(ELICITATION_OTHER_DESC_PREFIX)
      ? otherDescRaw.slice(ELICITATION_OTHER_DESC_PREFIX.length).trim()
      : ''

    const baseQuestion =
      selectTitle ||
      otherTitle ||
      otherDesc ||
      selectDesc ||
      (sortedIndices.length === 1 && fallbackMessage ? fallbackMessage : '') ||
      `Question ${index}`
    const question = seenQuestions.has(baseQuestion) ? `${baseQuestion} (${index})` : baseQuestion
    seenQuestions.add(question)

    questions.push({
      index,
      ...(entry.selectKey ? { selectKey: entry.selectKey } : {}),
      ...(entry.otherKey ? { otherKey: entry.otherKey } : {}),
      question,
      multiSelect,
      options,
    })
  }

  return {
    questions,
    allowFreeText: questions.some(q => Boolean(q.otherKey)),
  }
}

function buildElicitationQuestionInput(questions: ElicitationQuestion[], allowFreeText: boolean): Frame {
  return {
    allowFreeText,
    allowImages: false,
    questions: questions.map((q, idx) => ({
      question: q.question,
      header: questions.length > 1 ? `Q${idx + 1}` : 'Antigravity',
      multiSelect: q.multiSelect,
      ...(q.options.length > 0 ? { options: q.options.map(option => ({ label: option.title })) } : {}),
    })),
  }
}

function matchMultiSelectOptions(answer: string, options: ElicitationOption[]): string[] | null {
  if (!answer || options.length === 0) return null
  const exact = options.find(option => option.title === answer)
  if (exact) return [exact.constValue]

  const byLongestTitle = [...options].sort((a, b) => b.title.length - a.title.length)
  const matched: string[] = []
  let remaining = answer
  while (remaining.length > 0) {
    const hit = byLongestTitle.find(
      option => remaining === option.title || remaining.startsWith(`${option.title}, `),
    )
    if (!hit) return null
    if (!matched.includes(hit.constValue)) {
      matched.push(hit.constValue)
    }
    remaining = remaining.length === hit.title.length ? '' : remaining.slice(hit.title.length + 2)
  }
  return matched.length > 0 ? matched : null
}

function buildElicitationResponse(
  pending: ElicitationPending,
  updatedInput?: Frame,
): {
  content: Record<string, string | string[]>
  answers: Record<string, string>
  annotations: Record<string, { notes: string }>
} | null {
  const rawAnswers = acpObject(updatedInput?.answers) ?? {}
  const rawAnnotations = acpObject(updatedInput?.annotations) ?? {}
  const content: Record<string, string | string[]> = {}
  const answers: Record<string, string> = {}
  const annotations: Record<string, { notes: string }> = {}

  for (const q of pending.questions) {
    const rawAnswer = typeof rawAnswers[q.question] === 'string' ? (rawAnswers[q.question] as string).trim() : ''
    const noteEntry = acpObject(rawAnnotations[q.question])
    const rawNotes = typeof noteEntry?.notes === 'string' ? noteEntry.notes.trim() : ''

    if (q.options.length === 0) {
      const writeIn = rawAnswer || rawNotes
      if (writeIn) {
        if (!q.otherKey) return null
        content[q.otherKey] = writeIn
        answers[q.question] = rawAnswer || rawNotes
      }
      continue
    }

    if (q.multiSelect) {
      const selectedIds = rawAnswer ? matchMultiSelectOptions(rawAnswer, q.options) : null
      if (selectedIds && q.selectKey) {
        content[q.selectKey] = selectedIds
        answers[q.question] = rawAnswer
        if (rawNotes) {
          if (q.otherKey) content[q.otherKey] = rawNotes
          annotations[q.question] = { notes: rawNotes }
        }
      } else if (rawAnswer) {
        if (!q.otherKey) return null
        content[q.otherKey] = rawNotes ? `${rawAnswer}\n${rawNotes}` : rawAnswer
        answers[q.question] = rawAnswer
        if (rawNotes) annotations[q.question] = { notes: rawNotes }
      } else if (rawNotes) {
        if (!q.otherKey) return null
        content[q.otherKey] = rawNotes
        answers[q.question] = rawNotes
      }
    } else {
      const exact = rawAnswer ? q.options.find(option => option.title === rawAnswer) : undefined
      if (exact && q.selectKey) {
        content[q.selectKey] = exact.constValue
        answers[q.question] = rawAnswer
        if (rawNotes) {
          if (q.otherKey) content[q.otherKey] = rawNotes
          annotations[q.question] = { notes: rawNotes }
        }
      } else if (rawAnswer) {
        if (!q.otherKey) return null
        content[q.otherKey] = rawNotes ? `${rawAnswer}\n${rawNotes}` : rawAnswer
        answers[q.question] = rawAnswer
        if (rawNotes) annotations[q.question] = { notes: rawNotes }
      } else if (rawNotes) {
        if (!q.otherKey) return null
        content[q.otherKey] = rawNotes
        answers[q.question] = rawNotes
      }
    }
  }

  if (Object.keys(content).length === 0) return null
  return { content, answers, annotations }
}

function resolveDefaultAppDataDir(): string {
  // Never inherit host Antigravity App/IDE's `ANTIGRAVITY_APP_DATA_DIR`:
  // `agy acp` runs with stripped env and always persists to `~/.gemini/antigravity-cli`.
  const configured = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR?.trim()
  if (configured) return configured
  return join(homedir(), '.gemini', 'antigravity-cli')
}

type TrackedSubagent = {
  readonly taskId: string
  toolUseId: string
  childId?: string
  description: string
  prompt?: string
  typeName?: string
  role?: string
  startedAt: number
  lastToolUses: number
  lastToolName?: string
  lastTranscriptSize?: number
  lastTranscriptMtimeMs?: number
  lastTranscriptStatus?: 'running' | 'completed' | 'failed' | 'unknown'
  lastFinalResult?: string
  lastTotalTokens?: number
  completed: boolean
}

function projectSubagentLastToolName(rawName: string | undefined): string | undefined {
  if (!rawName) return undefined
  switch (rawName) {
    case 'read_file':
    case 'view_file':
      return 'Read'
    case 'run_command':
      return 'Bash'
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content':
      return 'Edit'
    case 'write_file':
    case 'write_to_file':
      return 'Write'
    case 'list_dir':
    case 'find_by_name':
      return 'Glob'
    case 'grep_search':
      return 'Grep'
    case 'search_web':
      return 'WebSearch'
    default:
      return rawName
  }
}

/** 把外部 Agent 的回合及后续后台输出投影到实时消息与会话历史。 */
export class AntigravityConversation {
  private turn?: Turn
  private turnDone?: Promise<void>
  private appendChain: Promise<void> = Promise.resolve()
  private listening = false
  // 原生工具的寿命可以超过一次 prompt；null 记住已转发的终态，防止重复输出结果。
  private tools = new Map<string, Frame | null>()
  private toolStartedAt = new Map<string, number>()
  private availableCommands: AntigravitySlashCommand[] = []
  private contextUsage?: ContextUsageState
  private firstTurnBaselineTokens?: number
  private firstTurnUserChars?: number
  private baselineDiskChecked = false
  private baselineFromDisk = false
  private resumedContextDiskChecked = false
  private hasLiveContextUpdate = false
  private cumulativeUsage: CumulativeUsageState = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    totalAPIDuration: 0,
    totalDecodeDuration: 0,
    totalTtftDuration: 0,
    totalTtftCount: 0,
    lastTtftDuration: null,
    totalDuration: 0,
    totalLinesAdded: 0,
    totalLinesRemoved: 0,
  }
  private readonly subagentNameCache = new Map<string, string>()
  private readonly claimedSubagentIds = new Set<string>()
  private readonly activeSubagents = new Map<string, TrackedSubagent>()
  private subagentPollTimer?: ReturnType<typeof setInterval>
  private subagentPollPromise?: Promise<void>
  private readonly subagentPollIntervalMs: number
  private readonly subagentWaitFlushMs: number
  private readonly incrementalFlushMs: number
  private readonly chunkIdleFlushMs: number
  private readonly executorErrorMaxRetries: number
  private readonly executorErrorRetryDelayMs: number
  private readonly computerUseBridge?: AntigravityComputerUseBridge | null
  private readonly browserUseBridge?: AntigravityBrowserUseBridge | null
  private readonly sessionReferenceBridge?: AntigravitySessionReferenceBridge | null
  private readonly themeDiyBridge?: AntigravityThemeDiyBridge | null
  private readonly resolveInlineSessionReferences?: (sessionIds: string[], signal?: AbortSignal) => Promise<string | undefined>
  private readonly onAvailableCommands?: (commands: AntigravitySlashCommand[]) => void
  private readonly onConfigOptionsUpdated?: (config: { modelId?: string; effortLevel?: string; permissionMode?: string; runtimeChanged: boolean }) => void
  private readonly onSessionTitleUpdated?: (title: string) => void
  private readonly onTurnFinished?: (info: AntigravityTurnFinishedInfo) => void
  private readonly antigravityAppDataDir: string
  private lastProjectedPlanSignature?: string
  private lastSessionTitle?: string
  private pendingForkSeedContext?: string
  private readonly onForkSeedConsumed?: () => Promise<void> | void
  private readonly isSideChat: boolean
  private readonly fileTracker?: AntigravityTurnFileTracker

  constructor(
    readonly acp: AntigravityAcp,
    private readonly emit: (message: Frame) => void,
    private readonly append: (entries: Frame[]) => Promise<void>,
    options: AntigravityConversationOptions = {},
  ) {
    this.computerUseBridge = options.computerUseBridge
    this.browserUseBridge = options.browserUseBridge
    this.sessionReferenceBridge = options.sessionReferenceBridge
    this.themeDiyBridge = options.themeDiyBridge
    this.resolveInlineSessionReferences = options.resolveInlineSessionReferences
    this.onAvailableCommands = options.onAvailableCommands
    this.onConfigOptionsUpdated = options.onConfigOptionsUpdated
    this.onSessionTitleUpdated = options.onSessionTitleUpdated
    this.onTurnFinished = options.onTurnFinished
    this.antigravityAppDataDir = options.antigravityAppDataDir ?? resolveDefaultAppDataDir()
    this.subagentPollIntervalMs = Math.max(20, options.subagentPollIntervalMs ?? DEFAULT_SUBAGENT_POLL_INTERVAL_MS)
    this.subagentWaitFlushMs = Math.max(0, options.subagentWaitFlushMs ?? DEFAULT_SUBAGENT_WAIT_FLUSH_MS)
    this.incrementalFlushMs = Math.max(0, options.incrementalFlushMs ?? DEFAULT_INCREMENTAL_FLUSH_MS)
    this.chunkIdleFlushMs = Math.max(0, options.chunkIdleFlushMs ?? DEFAULT_CHUNK_IDLE_FLUSH_MS)
    this.executorErrorMaxRetries = Math.max(0, Math.trunc(options.executorErrorMaxRetries ?? DEFAULT_EXECUTOR_ERROR_MAX_RETRIES))
    this.executorErrorRetryDelayMs = Math.max(0, Math.trunc(options.executorErrorRetryDelayMs ?? DEFAULT_EXECUTOR_ERROR_RETRY_DELAY_MS))
    this.pendingForkSeedContext = options.pendingForkSeedContext?.trim() || undefined
    this.onForkSeedConsumed = options.onForkSeedConsumed
    this.isSideChat = options.isSideChat === true
    if (options.sessionId?.trim() && options.workDir?.trim()) {
      this.fileTracker = new AntigravityTurnFileTracker(options.sessionId.trim(), options.workDir.trim())
    }
    acp.onMessage = (method, params, id) => this.receive(method, params, id)
    if (acp.initialContextUsage && (acp.initialContextUsage.used !== undefined || acp.initialContextUsage.size !== undefined)) {
      this.contextUsage = {
        used: acp.initialContextUsage.used ?? 0,
        ...(acp.initialContextUsage.size && acp.initialContextUsage.size > 0
          ? { size: acp.initialContextUsage.size }
          : {}),
      }
    }
    if (acp.initialAvailableCommands.length > 0) {
      this.availableCommands = acp.initialAvailableCommands
      this.onAvailableCommands?.(this.availableCommands)
    }
    if (acp.initialSessionTitle) {
      this.lastSessionTitle = acp.initialSessionTitle
      this.onSessionTitleUpdated?.(acp.initialSessionTitle)
    }
  }

  get isResponding(): boolean {
    return !!this.turn && !this.turn.cancelled
  }

  get pendingTurnCompletion(): Promise<void> | undefined {
    return this.turn ? this.turnDone : undefined
  }

  get slashCommands(): AntigravitySlashCommand[] {
    return this.availableCommands
  }

  private resolveAntigravityTranscriptPath(): string | undefined {
    const nativeSessionId = this.acp.sessionId
    if (!nativeSessionId || !SAFE_SESSION_ID_RE.test(nativeSessionId)) return undefined
    return join(
      this.antigravityAppDataDir,
      'brain',
      nativeSessionId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    )
  }

  private getCurrentTranscriptByteSize(): number {
    const transcriptPath = this.resolveAntigravityTranscriptPath()
    if (!transcriptPath) return 0
    try {
      const size = statSync(transcriptPath).size
      return Number.isFinite(size) && size > 0 ? size : 0
    } catch {
      return 0
    }
  }

  private processLiveTranscriptLine(turn: Turn, rawLine: string): void {
    const line = rawLine.trim()
    if (!line) return
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    const step = acpObject(parsed)
    if (!step) return
    const stepType = typeof step.type === 'string' ? step.type.toUpperCase() : ''
    if (stepType !== 'PLANNER_RESPONSE' && stepType !== 'CHECKPOINT') return
    const status = typeof step.status === 'string' ? step.status.toUpperCase() : ''
    if (status && status !== 'DONE' && status !== 'COMPLETED' && status !== 'SUCCESS') return
    const stepIndex = typeof step.step_index === 'number' && Number.isFinite(step.step_index)
      ? step.step_index
      : undefined
    if (stepIndex !== undefined) {
      if (turn.seenTranscriptSteps.has(stepIndex)) return
      turn.seenTranscriptSteps.add(stepIndex)
    }
    const stepIn = typeof step.input_tokens === 'number' && Number.isFinite(step.input_tokens) && step.input_tokens > 0
      ? step.input_tokens
      : 0
    const stepOut = typeof step.output_tokens === 'number' && Number.isFinite(step.output_tokens) && step.output_tokens > 0
      ? step.output_tokens
      : 0
    const stepCache = typeof step.cache_read_tokens === 'number' && Number.isFinite(step.cache_read_tokens) && step.cache_read_tokens > 0
      ? step.cache_read_tokens
      : 0
    const stepCacheWrite = typeof step.cache_creation_tokens === 'number' && Number.isFinite(step.cache_creation_tokens) && step.cache_creation_tokens > 0
      ? step.cache_creation_tokens
      : 0
    if (stepType === 'CHECKPOINT') {
      const summaryChars = typeof step.content === 'string' ? step.content.trim().length : 0
      const summaryTokens = stepOut > 0
        ? stepOut
        : summaryChars > 0
          ? Math.ceil(summaryChars / 4)
          : 0
      const requestTotalTokens = stepIn + stepCache + stepCacheWrite + stepOut
      const checkpoint: AntigravityTranscriptCheckpointInfo = {
        ...(stepIndex !== undefined ? { stepIndex } : {}),
        summaryTokens,
        requestTotalTokens,
        inputTokens: stepIn,
        outputTokens: stepOut,
        cacheReadInputTokens: stepCache,
        cacheCreationInputTokens: stepCacheWrite,
      }
      turn.lastTranscriptCheckpoint = checkpoint
      if (this.contextUsage && isCheckpointRequestUsage(this.contextUsage.used, checkpoint)) {
        const nextUsed = this.estimatePostCompactContextTokens({
          summaryTokens: checkpoint.summaryTokens,
          preCompactTokens: Math.max(turn.preCompactTokens, this.contextUsage.used),
          maxTokens: this.contextUsage.size,
        })
        if (nextUsed !== undefined) {
          this.contextUsage = {
            ...this.contextUsage,
            used: nextUsed,
          }
        }
      }
      return
    }
    if (stepIn === 0 && stepOut === 0 && stepCache === 0 && stepCacheWrite === 0) return
    turn.lastTranscriptCheckpoint = undefined
    turn.liveTranscriptUsage.inputTokens += stepIn
    turn.liveTranscriptUsage.outputTokens += stepOut
    turn.liveTranscriptUsage.cacheReadTokens += stepCache
    turn.liveTranscriptUsage.cacheCreationTokens += stepCacheWrite
  }

  /**
   * Read-only incremental byte-offset tailer over Antigravity's live `transcript.jsonl`.
   * Each completed internal LLM step (`PLANNER_RESPONSE`) is flushed to disk immediately
   * by `agy`, allowing mid-turn usage & tok/s snapshots before `session/prompt` resolves.
   */
  private pollLiveTurnTranscriptUsage(turn: Turn): void {
    const transcriptPath = this.resolveAntigravityTranscriptPath()
    if (!transcriptPath) return
    let size: number
    try {
      size = statSync(transcriptPath).size
    } catch {
      return
    }
    if (!Number.isFinite(size) || size <= 0) return
    if (size < turn.transcriptByteOffset) {
      turn.transcriptByteOffset = 0
      turn.transcriptPendingLine = ''
      turn.transcriptDecoder = new StringDecoder('utf8')
      turn.seenTranscriptSteps.clear()
      turn.liveTranscriptUsage = createEmptyUsage()
    }
    if (size === turn.transcriptByteOffset) return
    let fd: number | undefined
    try {
      fd = openSync(transcriptPath, 'r')
      let position = turn.transcriptByteOffset
      const readLimit = Math.min(size, position + TRANSCRIPT_TAIL_MAX_READ_BYTES)
      const buffer = Buffer.allocUnsafe(Math.min(TRANSCRIPT_TAIL_CHUNK_BYTES, readLimit - position))
      while (position < readLimit) {
        const toRead = Math.min(buffer.length, readLimit - position)
        const bytesRead = readSync(fd, buffer, 0, toRead, position)
        if (bytesRead <= 0) break
        position += bytesRead
        turn.transcriptByteOffset = position
        let chunk = turn.transcriptDecoder.write(buffer.subarray(0, bytesRead))
        while (chunk.length > 0) {
          const newlineIndex = chunk.indexOf('\n')
          if (newlineIndex < 0) {
            turn.transcriptPendingLine += chunk
            break
          }
          const line = turn.transcriptPendingLine + chunk.slice(0, newlineIndex)
          turn.transcriptPendingLine = ''
          this.processLiveTranscriptLine(turn, line)
          chunk = chunk.slice(newlineIndex + 1)
        }
      }
    } catch {
      // Best-effort read-only poll; ignore transient filesystem errors.
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch { /* ignore */ }
      }
    }
  }

  private resolveLiveUsageTotals(): CumulativeUsageState {
    const turn = this.turn
    if (!turn || turn.finishing) {
      return this.cumulativeUsage
    }
    this.pollLiveTurnTranscriptUsage(turn)
    // `liveTranscriptUsage` accumulates every completed step since `beginTurn()`,
    // while `accumulatedUsage` holds settled usage from any steered prompt in the
    // same turn; taking the per-bucket max avoids double-counting after a steer.
    const inFlightInput = Math.max(turn.accumulatedUsage.inputTokens, turn.liveTranscriptUsage.inputTokens)
    const inFlightOutput = Math.max(turn.accumulatedUsage.outputTokens, turn.liveTranscriptUsage.outputTokens)
    const inFlightCacheRead = Math.max(turn.accumulatedUsage.cacheReadTokens, turn.liveTranscriptUsage.cacheReadTokens)
    const inFlightCacheCreation = Math.max(turn.accumulatedUsage.cacheCreationTokens, turn.liveTranscriptUsage.cacheCreationTokens)
    // Pair completed-step output tokens with completed model-phase API time so an
    // active prefill/thinking phase whose tokens have not landed yet never dilutes tok/s.
    // Fall back to elapsed modelPhaseStart only if step 1 flushed to disk just before
    // the corresponding tool_call paused the phase.
    const inFlightApiDuration = inFlightOutput > 0
      ? (turn.apiDurationMs > 0
        ? turn.apiDurationMs
        : turn.modelPhaseStart !== undefined
          ? Math.max(0, performance.now() - turn.modelPhaseStart)
          : 0)
      : 0
    return {
      inputTokens: this.cumulativeUsage.inputTokens + inFlightInput,
      outputTokens: this.cumulativeUsage.outputTokens + inFlightOutput,
      cacheReadTokens: this.cumulativeUsage.cacheReadTokens + inFlightCacheRead,
      cacheCreationTokens: this.cumulativeUsage.cacheCreationTokens + inFlightCacheCreation,
      totalAPIDuration: Math.round(this.cumulativeUsage.totalAPIDuration + inFlightApiDuration),
      totalDecodeDuration: Math.round(this.cumulativeUsage.totalDecodeDuration + (inFlightOutput > 0 ? turn.decodeDurationMs : 0)),
      totalTtftDuration: Math.round(this.cumulativeUsage.totalTtftDuration + turn.ttftDurationMs),
      totalTtftCount: this.cumulativeUsage.totalTtftCount + turn.ttftCount,
      lastTtftDuration: turn.lastTtftMs !== undefined ? Math.round(turn.lastTtftMs) : this.cumulativeUsage.lastTtftDuration,
      totalDuration: this.cumulativeUsage.totalDuration + Math.max(0, Date.now() - turn.started),
      totalLinesAdded: this.cumulativeUsage.totalLinesAdded,
      totalLinesRemoved: this.cumulativeUsage.totalLinesRemoved,
    }
  }

  private readBaselineFromAntigravityTranscript(): number | undefined {
    const transcriptPath = this.resolveAntigravityTranscriptPath()
    if (!transcriptPath) return undefined
    let fd: number | undefined
    try {
      fd = openSync(transcriptPath, 'r')
      const buffer = Buffer.alloc(TRANSCRIPT_BASELINE_SCAN_BYTES)
      const bytesRead = readSync(fd, buffer, 0, buffer.length, 0)
      if (bytesRead <= 0) return undefined
      let chunk = buffer.subarray(0, bytesRead).toString('utf8')
      if (bytesRead === buffer.length) {
        const lastNewline = chunk.lastIndexOf('\n')
        if (lastNewline >= 0) chunk = chunk.slice(0, lastNewline)
      }
      return parseAntigravityFirstTurnBaseline(chunk)
    } catch {
      return undefined
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch { /* ignore */ }
      }
    }
  }

  private ensureFirstTurnBaselineFromDisk(): void {
    if (this.firstTurnBaselineTokens !== undefined || this.baselineDiskChecked) return
    this.baselineDiskChecked = true
    const fromDisk = this.readBaselineFromAntigravityTranscript()
    if (fromDisk !== undefined) {
      this.firstTurnBaselineTokens = fromDisk
      this.baselineFromDisk = true
    }
  }

  private estimatePostCompactContextTokens(options: {
    summaryTokens: number
    preCompactTokens: number
    maxTokens?: number
    fallbackBaseline?: number
  }): number | undefined {
    this.ensureFirstTurnBaselineFromDisk()
    const maxTokens = options.maxTokens && options.maxTokens > 0
      ? options.maxTokens
      : this.contextUsage?.size && this.contextUsage.size > 0
        ? this.contextUsage.size
        : this.resolveDefaultContextWindow(this.contextUsage?.model)
    let baseline = this.firstTurnBaselineTokens ?? options.fallbackBaseline ?? 0
    if (
      baseline > 0 &&
      options.preCompactTokens > 0 &&
      !this.baselineFromDisk &&
      baseline >= options.preCompactTokens * 0.9 &&
      maxTokens > 0 &&
      baseline > maxTokens * 0.25
    ) {
      // Do not keep an unverified single-turn inflated in-memory baseline (e.g. an unmeasured
      // media attachment or synthetic fixture jumping straight to a huge prompt) baked in.
      baseline = 0
    }
    const estimated = baseline + options.summaryTokens
    if (estimated > 0) {
      return maxTokens > 0 ? Math.min(estimated, maxTokens) : estimated
    }
    return options.preCompactTokens > 0 ? 0 : undefined
  }

  private reconcilePostCompactContextUsage(turn: Turn, finalUsage: PromptUsageDetails): void {
    const observedUsed = turn.lastUsageUpdateUsed
    const preTokens = turn.preCompactTokens
    const turnPromptTokens =
      finalUsage.inputTokens + finalUsage.cacheReadTokens + finalUsage.cacheCreationTokens
    const turnTotalTokens = finalUsage.totalTokens
    const checkpoint = turn.lastTranscriptCheckpoint

    // Real `agy acp` emits `usage_update` directly from the `CHECKPOINT` step's
    // `ModelUsageStats` (the pre-compact summarization request total), or omits
    // `usage_update` on fallback compactions. Detect those stale readings while
    // preserving genuinely post-compact updates from follow-up replies or newer CLIs.
    const observedMatchesSummaryRequest =
      observedUsed !== undefined && (
        (turnTotalTokens > 0 && (
          observedUsed === turnTotalTokens ||
          (turnPromptTokens > 0 && observedUsed === turnPromptTokens)
        )) ||
        (checkpoint !== undefined && isCheckpointRequestUsage(observedUsed, checkpoint))
      )

    const staleAfterCompact =
      observedUsed === undefined ||
      observedMatchesSummaryRequest ||
      (!turn.hasOutput && preTokens > 0 && observedUsed >= preTokens)

    if (!staleAfterCompact) return

    const summaryTokens = finalUsage.responseOutputTokens > 0
      ? finalUsage.responseOutputTokens
      : (checkpoint?.summaryTokens ?? 0)
    const nextUsed = this.estimatePostCompactContextTokens({
      summaryTokens,
      preCompactTokens: Math.max(preTokens, observedUsed ?? 0),
      maxTokens: this.contextUsage?.size,
    })
    if (nextUsed === undefined) return
    const nextSize = this.contextUsage?.size
    this.hasLiveContextUpdate = true
    this.contextUsage = {
      used: nextUsed,
      ...(nextSize !== undefined ? { size: nextSize } : {}),
      ...(this.contextUsage?.model ? { model: this.contextUsage.model } : {}),
    }
  }

  private captureFirstTurnBaseline(observedPromptTokens: number): void {
    if (this.firstTurnBaselineTokens !== undefined || observedPromptTokens <= 0) return
    if (this.contextUsage?.size && this.contextUsage.size > 0 && observedPromptTokens > this.contextUsage.size) return
    this.ensureFirstTurnBaselineFromDisk()
    if (this.firstTurnBaselineTokens !== undefined) return
    const estimatedUserTokens = Math.ceil((this.firstTurnUserChars ?? 0) / 3.5)
    this.firstTurnBaselineTokens = Math.max(0, observedPromptTokens - estimatedUserTokens)
  }

  private resolveDefaultContextWindow(fallbackModel?: string): number {
    const candidates = [this.acp.modelId, fallbackModel]
    for (const candidate of candidates) {
      const modelId = candidate?.trim()
      if (!modelId || modelId === ANTIGRAVITY_DEFAULT_MODEL || modelId === 'Antigravity') continue
      return getContextWindowForModel(modelId)
    }
    return MODEL_CONTEXT_WINDOW_DEFAULT
  }

  private ensureResumedContextUsageFromDisk(): void {
    if (this.resumedContextDiskChecked || this.hasLiveContextUpdate) return
    this.resumedContextDiskChecked = true
    const transcriptPath = this.resolveAntigravityTranscriptPath()
    if (!transcriptPath) return
    let fd: number | undefined
    try {
      const size = statSync(transcriptPath).size
      if (!Number.isFinite(size) || size <= 0) return
      const startOffset = Math.max(0, size - TRANSCRIPT_TAIL_MAX_READ_BYTES)
      const readLength = size - startOffset
      fd = openSync(transcriptPath, 'r')
      const buffer = Buffer.allocUnsafe(readLength)
      const bytesRead = readSync(fd, buffer, 0, readLength, startOffset)
      if (bytesRead <= 0) return
      let slice = buffer.subarray(0, bytesRead)
      if (startOffset > 0) {
        const firstNewline = slice.indexOf(0x0a)
        if (firstNewline >= 0) slice = slice.subarray(firstNewline + 1)
      }
      const summary = parseAntigravityTranscriptUsageSummary(slice.toString('utf8'), startOffset > 0)
      if (!summary) return
      const step = summary.latestStep
      const latestPlannerUsed = step.inputTokens + step.cacheReadInputTokens + step.cacheCreationInputTokens + step.outputTokens
      if (summary.trailingCheckpoint) {
        const existingUsed = this.contextUsage?.used
        const needsReconcile =
          existingUsed === undefined ||
          isCheckpointRequestUsage(existingUsed, summary.trailingCheckpoint) ||
          (latestPlannerUsed > 0 && existingUsed >= latestPlannerUsed)
        if (needsReconcile) {
          const postCompactUsed = this.estimatePostCompactContextTokens({
            summaryTokens: summary.trailingCheckpoint.summaryTokens,
            preCompactTokens: Math.max(existingUsed ?? 0, latestPlannerUsed),
            maxTokens: this.contextUsage?.size,
            fallbackBaseline: summary.firstTurnBaselineTokens,
          })
          if (postCompactUsed !== undefined) {
            this.contextUsage = {
              ...(this.contextUsage ?? {}),
              used: postCompactUsed,
              ...(step.model && !this.contextUsage?.model ? { model: step.model } : {}),
            }
          }
        }
        return
      }
      if (this.contextUsage === undefined && latestPlannerUsed > 0) {
        this.contextUsage = {
          used: latestPlannerUsed,
          ...(step.model ? { model: step.model } : {}),
        }
      }
    } catch {
      // Best-effort read-only fallback when resuming before the first live usage_update.
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd)
        } catch { /* ignore */ }
      }
    }
  }

  getContextUsageSnapshot(): Record<string, unknown> {
    this.ensureFirstTurnBaselineFromDisk()
    this.ensureResumedContextUsageFromDisk()
    const liveUsage = this.resolveLiveUsageTotals()
    const used = this.contextUsage?.used ?? 0
    const maxTokens = this.contextUsage?.size && this.contextUsage.size > 0
      ? this.contextUsage.size
      : this.resolveDefaultContextWindow(this.contextUsage?.model)
    const percentage = maxTokens > 0 ? Math.min(100, Math.round((used / maxTokens) * 100)) : 0
    const freeTokens = Math.max(0, maxTokens - used)
    const filledSquares = Math.min(100, Math.max(0, percentage))

    let categories: ContextCategory[]
    let estimateOnly = false
    if (used > 0 && this.firstTurnBaselineTokens !== undefined && this.firstTurnBaselineTokens > 0) {
      const baseline = Math.min(used, this.firstTurnBaselineTokens)
      const messageTokens = Math.max(0, used - baseline)
      categories = []
      const cuTokens = this.computerUseBridge?.isEnabled()
        ? Math.min(baseline, estimateAntigravityComputerUseTokens(this.computerUseBridge))
        : 0
      const buTokens = this.browserUseBridge?.isEnabled()
        ? Math.min(Math.max(0, baseline - cuTokens), estimateAntigravityBrowserUseTokens(this.browserUseBridge))
        : 0
      const srTokens = this.sessionReferenceBridge?.isEnabled()
        ? Math.min(Math.max(0, baseline - cuTokens - buTokens), estimateAntigravitySessionReferenceTokens(this.sessionReferenceBridge))
        : 0
      const themeDiyTokens = this.themeDiyBridge?.isEnabled()
        ? Math.min(Math.max(0, baseline - cuTokens - buTokens - srTokens), estimateAntigravityThemeDiyTokens(this.themeDiyBridge))
        : 0
      const systemAndToolsTokens = Math.max(0, baseline - cuTokens - buTokens - srTokens - themeDiyTokens)
      if (systemAndToolsTokens > 0) {
        categories.push({ name: 'System & tools', tokens: systemAndToolsTokens, color: '#6366f1' })
      }
      if (cuTokens > 0) {
        categories.push({ name: 'MCP tools (Computer Use)', tokens: cuTokens, color: '#0ea5e9' })
      }
      if (buTokens > 0) {
        categories.push({ name: 'MCP tools (Browser Use)', tokens: buTokens, color: '#14b8a6' })
      }
      if (srTokens > 0) {
        categories.push({ name: 'MCP tools (Session Reference)', tokens: srTokens, color: '#8b5cf6' })
      }
      if (themeDiyTokens > 0) {
        categories.push({ name: 'MCP tools (Theme DIY)', tokens: themeDiyTokens, color: '#ec4899' })
      }
      if (messageTokens > 0) {
        categories.push({ name: 'Messages', tokens: messageTokens, color: '#7c3aed' })
      }
      categories.push({ name: 'Free space', tokens: freeTokens, color: '#a1a1aa' })
      estimateOnly = true
    } else {
      categories = [
        { name: 'Messages', tokens: used, color: '#7c3aed' },
        { name: 'Free space', tokens: freeTokens, color: '#a1a1aa' },
      ]
    }

    return {
      categories,
      totalTokens: used,
      maxTokens,
      rawMaxTokens: maxTokens,
      percentage,
      gridRows: buildContextGridRows(categories, used, maxTokens, filledSquares),
      model: this.acp.modelId ?? 'Antigravity',
      estimateOnly,
      memoryFiles: [],
      mcpTools: [],
      agents: [],
      apiUsage: {
        input_tokens: liveUsage.inputTokens,
        output_tokens: liveUsage.outputTokens,
        cache_creation_input_tokens: liveUsage.cacheCreationTokens,
        cache_read_input_tokens: liveUsage.cacheReadTokens,
      },
    }
  }

  getSessionUsageSnapshot(): Record<string, unknown> {
    const model = this.acp.modelId ?? 'Antigravity'
    const totals = this.resolveLiveUsageTotals()
    return {
      totalCostUSD: 0,
      costDisplay: '$0.00',
      hasUnknownModelCost: true,
      totalAPIDuration: totals.totalAPIDuration,
      totalDecodeDuration: totals.totalDecodeDuration,
      totalTtftDuration: totals.totalTtftDuration,
      totalTtftCount: totals.totalTtftCount,
      lastTtftDuration: totals.lastTtftDuration,
      totalDuration: totals.totalDuration,
      totalLinesAdded: totals.totalLinesAdded,
      totalLinesRemoved: totals.totalLinesRemoved,
      totalInputTokens: totals.inputTokens,
      totalOutputTokens: totals.outputTokens,
      totalCacheReadInputTokens: totals.cacheReadTokens,
      totalCacheCreationInputTokens: totals.cacheCreationTokens,
      totalWebSearchRequests: 0,
      models: [{
        model,
        displayName: model,
        inputTokens: totals.inputTokens,
        outputTokens: totals.outputTokens,
        cacheReadInputTokens: totals.cacheReadTokens,
        cacheCreationInputTokens: totals.cacheCreationTokens,
        webSearchRequests: 0,
        costUSD: 0,
        costDisplay: '$0.00',
        contextWindow: this.contextUsage?.size && this.contextUsage.size > 0
          ? this.contextUsage.size
          : this.resolveDefaultContextWindow(this.contextUsage?.model),
        maxOutputTokens: 0,
      }],
    }
  }

  async waitForCancelledTurn(): Promise<void> {
    if (this.turn?.cancelled) await this.turnDone
  }

  async waitForExit(): Promise<void> {
    await this.acp.drained
    this.listening = false
    this.stopSubagentPoller()
    this.settleRemainingSubagentsAsStopped()
    this.tools.clear()
    this.toolStartedAt.clear()
    void this.computerUseBridge?.releaseLock()
    void this.browserUseBridge?.cleanupAfterTurn()
    const turn = this.turn
    if (turn) {
      turn.fallbackAbort?.abort()
      turn.fallbackAbort = undefined
      this.clearTurnTimers(turn)
      turn.replyOpen = false
      this.cancelPermissions(turn)
      this.maybeFinish(turn)
    }
    await this.turnDone
  }

  flushForShutdown(): Promise<void> | undefined {
    // 不依赖子进程确认取消或主动关闭 stdout；只等本地受控的历史写入。
    if (this.turn) this.clearTurnTimers(this.turn)
    if (this.turn || [...this.tools.values()].some(tool => tool?.status === 'in_progress')) this.cancel()
    this.listening = false
    this.stopSubagentPoller()
    this.settleRemainingSubagentsAsStopped()
    this.acp.end()
    void this.computerUseBridge?.releaseLock()
    void this.browserUseBridge?.cleanupAfterTurn()
    return this.turnDone
  }

  private buildPromptBlocks(userContent: Frame[]): Frame[] {
    const prompt = userContent.flatMap((block): Frame[] => {
      if (block.type === 'text' && typeof block.text === 'string') return [block]
      const source = acpObject(block.source)
      if (block.type === 'image' && source?.type === 'base64' && typeof source.data === 'string' && typeof source.media_type === 'string' && this.acp.supportsImages) {
        return [{ type: 'image', data: source.data, mimeType: source.media_type }]
      }
      return []
    })
    if (prompt.length !== userContent.length) {
      throw new AntigravityError('ANTIGRAVITY_UNSUPPORTED', 'The selected Antigravity CLI cannot receive these attachments.')
    }
    return prompt
  }

  private canSteerTurn(turn: Turn, userContent: Frame[]): boolean {
    if (!this.acp.isOpen || turn.cancelled || turn.finishing) return false
    if (turn.isCompact || parseManualCompactPrompt(userContent)) return false
    if (turn.permissions.size > 0 || turn.promptQuestion || turn.pendingAskTools.size > 0) return false
    return true
  }

  send(userContent: Frame[], uuid: string): boolean {
    if (this.turn || !this.acp.isOpen) return false
    const prompt = this.buildPromptBlocks(userContent)
    this.computerUseBridge?.resetTurnAbort()
    this.browserUseBridge?.resetTurnAbort()
    this.sessionReferenceBridge?.resetTurnAbort()
    this.themeDiyBridge?.resetTurnAbort()
    for (const [id, tool] of this.tools) {
      if (!tool) {
        this.tools.delete(id)
        this.toolStartedAt.delete(id)
      }
    }
    const compactCommand = parseManualCompactPrompt(userContent)
    if (compactCommand) {
      this.ensureFirstTurnBaselineFromDisk()
      this.ensureResumedContextUsageFromDisk()
    }
    const preCompactTokens = compactCommand ? (this.contextUsage?.used ?? 0) : 0
    const forkSeedContext = !compactCommand ? this.pendingForkSeedContext : undefined
    const wirePrompt = forkSeedContext
      ? prependForkSeedToPrompt(forkSeedContext, prompt)
      : prompt
    if (!compactCommand && this.firstTurnBaselineTokens === undefined && this.firstTurnUserChars === undefined) {
      this.firstTurnUserChars = countUserContentChars(wirePrompt)
    }
    const turn = this.beginTurn(false)
    if (forkSeedContext) {
      turn.usedForkSeed = true
    }
    turn.userUuid = uuid
    if (compactCommand) {
      turn.isCompact = true
      turn.preCompactTokens = preCompactTokens
      turn.compactCommandXml = formatCompactLocalCommandXml(compactCommand.args)
    }
    const seq = ++turn.promptSeq
    void this.run(
      turn,
      seq,
      wirePrompt,
      compactCommand
        ? undefined
        : { type: 'user', uuid, timestamp: new Date().toISOString(), message: { role: 'user', content: userContent } },
    )
    return true
  }

  steer(userContent: Frame[], uuid: string): boolean {
    const turn = this.turn
    if (!turn) return false
    const prompt = this.buildPromptBlocks(userContent)
    if (!this.canSteerTurn(turn, userContent)) return false
    turn.fallbackAbort?.abort()
    turn.fallbackAbort = undefined
    this.sessionReferenceBridge?.resetTurnAbort()
    this.themeDiyBridge?.resetTurnAbort()
    this.clearTurnTimers(turn)
    this.pauseModelPhase(turn)
    this.flushChunk(turn)
    turn.enrichableToolUses.clear()
    const user: Frame = {
      type: 'user',
      uuid,
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: userContent },
    }
    const entriesToPersist = [...turn.entries.splice(0), user]
    // Taking ownership with a newer promptSeq prevents the superseded prompt RPC
    // (which agy acp immediately resolves with stopReason: 'end_turn') from
    // prematurely settling this turn.
    turn.nativeEnd = undefined
    turn.executorWarning = undefined
    turn.executorRetryAttempts = 0
    turn.activityDuringRetryWait = false
    turn.replyOpen = false
    turn.userUuid = uuid
    const seq = ++turn.promptSeq
    void this.run(turn, seq, prompt, user, entriesToPersist, true)
    return true
  }

  cancel(): boolean {
    const turn = this.turn
    if (turn?.cancelled) return true
    this.listening = false
    this.stopSubagentPoller()
    this.tools.clear()
    this.toolStartedAt.clear()
    this.computerUseBridge?.abortCurrentTurn()
    this.browserUseBridge?.abortCurrentTurn()
    this.sessionReferenceBridge?.abortCurrentTurn()
    this.themeDiyBridge?.abortCurrentTurn()
    const sent = this.acp.cancel()
    this.settleRemainingSubagentsAsStopped()
    if (!turn) {
      return sent
    }
    turn.fallbackAbort?.abort()
    turn.fallbackAbort = undefined
    this.clearTurnTimers(turn)
    this.pauseModelPhase(turn)
    this.flushSubagentPhase(turn)
    turn.cancelled = true
    if (!turn.nativeEnd) {
      // 截止时间属于 ACP 回合，不受 WebSocket 重连或下一条输入影响。
      turn.cancelTimer = setTimeout(() => {
        if (this.turn === turn) this.acp.close('SIGKILL')
      }, CANCEL_TIMEOUT_MS)
    }
    this.cancelPermissions(turn)
    this.maybeFinish(turn)
    return sent
  }

  respond(requestId: string, allowed: boolean, updatedInput?: Frame, rule?: string, denyMessage?: string): boolean {
    const turn = this.turn
    const pending = turn?.permissions.get(requestId)
    if (!turn || turn.cancelled || !pending) return false
    if ('kind' in pending && pending.kind === 'elicitation') {
      const questionPayload = buildElicitationQuestionInput(pending.questions, pending.allowFreeText)
      const projectedQuestions = questionPayload.questions as Frame[]
      if (allowed) {
        const built = buildElicitationResponse(pending, updatedInput)
        if (!built) return false
        if (!this.acp.reply(pending.id, { action: 'accept', content: built.content })) return false
        turn.resolvedQuestions.set(pending.toolUseId, {
          questions: projectedQuestions,
          answers: built.answers,
          ...(Object.keys(built.annotations).length > 0 ? { annotations: built.annotations } : {}),
        })
      } else {
        const feedback = denyMessage?.trim()
        const firstOtherKey = pending.questions.find(q => q.otherKey)?.otherKey
        if (feedback && firstOtherKey) {
          const clarifyMessage = `${ASK_USER_QUESTION_CLARIFY_WITH_QUESTIONS_PREFIX}${feedback}`
          if (!this.acp.reply(pending.id, { action: 'accept', content: { [firstOtherKey]: clarifyMessage } })) return false
          turn.resolvedQuestions.set(pending.toolUseId, {
            questions: projectedQuestions,
            handedOff: true,
            handoffMessage: clarifyMessage,
          })
        } else {
          if (!this.acp.reply(pending.id, { action: 'decline' })) return false
          if (denyMessage !== undefined) {
            turn.resolvedQuestions.set(pending.toolUseId, {
              questions: projectedQuestions,
              handedOff: true,
              handoffMessage: ASK_USER_QUESTION_CLARIFY_MESSAGE,
            })
          }
        }
      }
      turn.permissions.delete(requestId)
      const isSubagentPermission = Boolean(parseSubagentToolCallPrefix(pending.toolUseId))
      if (!pending.hasNativeToolCall) {
        this.projectToolState(turn, pending.toolUseId, {
          toolCallId: pending.toolUseId,
          status: allowed || Boolean(denyMessage?.trim()) ? 'completed' : 'failed',
        })
      }
      this.maybeResumeModelPhase(turn, performance.now(), isSubagentPermission)
      this.maybeFinish(turn)
      return true
    }
    let choice: Option | undefined
    if (pending.question) {
      const answer = acpObject(updatedInput?.answers)?.[pending.question]
      if (allowed) {
        choice = pending.options.find(option => option.name === answer)
        if (!choice) return false
      }
    } else if (allowed) {
      choice = rule === 'always'
        ? pending.options.find(option => option.kind === 'allow_always') ?? pending.options.find(option => option.kind === 'allow_once')
        : pending.options.find(option => option.kind === 'allow_once') ?? pending.options.find(option => option.kind === 'allow_always')
    } else {
      choice = rule === 'always'
        ? pending.options.find(option => option.kind === 'reject_always') ?? pending.options.find(option => option.kind === 'reject_once')
        : pending.options.find(option => option.kind === 'reject_once') ?? pending.options.find(option => option.kind === 'reject_always')
    }
    if ('promptToolUseId' in pending) {
      if (!this.acp.isOpen) return false
      turn.permissions.delete(requestId)
      if (!choice) return this.cancel()
      turn.promptAnswer = { toolUseId: pending.promptToolUseId, question: pending.question, label: choice.name }
      // AGY 在原请求返回 end_turn 后，才会从下一次 prompt 读取选项编号。
      turn.nativeEnd = undefined
      turn.replyOpen = false
      void this.run(turn, ++turn.promptSeq, [{ type: 'text', text: choice.optionId }])
      return true
    }
    if (!this.replyPermission(pending.id, choice)) return false
    if (allowed && pending.toolUseId) {
      this.toolStartedAt.set(pending.toolUseId, Date.now())
    }
    turn.permissions.delete(requestId)
    this.maybeResumeModelPhase(turn, performance.now(), Boolean(parseSubagentToolCallPrefix(pending.toolUseId)))
    this.maybeFinish(turn)
    return true
  }

  private resolveSubagentName(childConversationId: string): string {
    const cached = this.subagentNameCache.get(childConversationId)
    if (cached) return cached

    const brainDir = join(this.antigravityAppDataDir, 'brain', this.acp.sessionId, '.system_generated')
    try {
      const membersRaw = JSON.parse(readFileSync(join(brainDir, 'swarm', 'members.json'), 'utf8')) as Record<string, unknown>
      const members = acpObject(membersRaw.members)
      if (members) {
        for (const [rosterName, value] of Object.entries(members)) {
          const member = acpObject(value)
          if (member?.conversation_id === childConversationId) {
            this.subagentNameCache.set(childConversationId, rosterName)
            return rosterName
          }
        }
      }
    } catch { /* swarm file absent or unreadable */ }

    try {
      const subagentRaw = JSON.parse(readFileSync(join(brainDir, 'subagents', `${childConversationId}.json`), 'utf8')) as Record<string, unknown>
      const desc = acpObject(subagentRaw.subagentDescriptor)
      const label = firstString(desc?.role, desc?.typeName)
      if (label) {
        this.subagentNameCache.set(childConversationId, label)
        return label
      }
    } catch { /* subagent metadata file absent or unreadable */ }

    return childConversationId.slice(0, 8)
  }

  private extractConversationIdFromText(text: string): string | undefined {
    if (!text) return undefined
    const jsonMatch = text.match(/"(?:conversationId|conversation_id|agentId|agent_id)"\s*:\s*"([A-Za-z0-9_-]{8,128})"/)
    if (jsonMatch?.[1]) return jsonMatch[1]
    const lineMatch = text.match(/(?:^|\n)\s*(?:conversationId|conversation_id|agentId|agent_id)\s*[:=]\s*([A-Za-z0-9_-]{8,128})\b/)
    if (lineMatch?.[1]) return lineMatch[1]
    return undefined
  }

  private resolveChildConversationIdForInvoke(tool: Frame): string | undefined {
    const rawOutput = acpObject(tool.rawOutput)
    const direct = firstString(rawOutput?.conversationId, rawOutput?.conversation_id, rawOutput?.agentId, rawOutput?.agent_id)
    if (direct) {
      this.claimedSubagentIds.add(direct)
      return direct
    }
    const contentText = toolContentText(toolContent(tool))
    const fromContent = this.extractConversationIdFromText(contentText)
    if (fromContent) {
      this.claimedSubagentIds.add(fromContent)
      return fromContent
    }
    if (Array.isArray(tool.content)) {
      for (const item of tool.content) {
        const record = acpObject(item)
        const nested = acpObject(record?.content)
        const candidateId = firstString(
          record?.conversationId,
          record?.conversation_id,
          record?.agentId,
          record?.agent_id,
          nested?.conversationId,
          nested?.conversation_id,
        ) ?? (typeof nested?.text === 'string' ? this.extractConversationIdFromText(nested.text) : undefined)
        if (candidateId) {
          this.claimedSubagentIds.add(candidateId)
          return candidateId
        }
      }
    }
    const rawInput = acpObject(tool.rawInput) ?? acpObject(tool.args) ?? {}
    const expectedType = typeof rawInput.TypeName === 'string' && rawInput.TypeName.trim()
      ? rawInput.TypeName.trim()
      : undefined
    const expectedRole = typeof rawInput.Role === 'string' && rawInput.Role.trim()
      ? rawInput.Role.trim()
      : undefined
    const subagentsDir = join(this.antigravityAppDataDir, 'brain', this.acp.sessionId, '.system_generated', 'subagents')
    try {
      const files = readdirSync(subagentsDir).filter(name => name.endsWith('.json'))
      const candidates: Array<{ id: string; spawnStepIndex: number }> = []
      for (const file of files) {
        try {
          const parsed = JSON.parse(readFileSync(join(subagentsDir, file), 'utf8')) as Record<string, unknown>
          const id = typeof parsed.conversationId === 'string' ? parsed.conversationId : file.slice(0, -5)
          if (!id || this.claimedSubagentIds.has(id)) continue
          const desc = acpObject(parsed.subagentDescriptor)
          const descType = typeof desc?.typeName === 'string' ? desc.typeName : undefined
          const descRole = typeof desc?.role === 'string' ? desc.role : undefined
          // Exclude Swarm workers from invoke_subagent resolution.
          if (descType === 'worker' && descRole?.startsWith('Swarm Worker')) continue
          if (expectedType && descType !== expectedType) continue
          if (expectedRole && descRole !== expectedRole) continue
          candidates.push({
            id,
            spawnStepIndex: typeof parsed.spawnStepIndex === 'number' ? parsed.spawnStepIndex : Number.MAX_SAFE_INTEGER,
          })
        } catch { /* ignore individual malformed file */ }
      }
      candidates.sort((a, b) => a.spawnStepIndex - b.spawnStepIndex || a.id.localeCompare(b.id))
      const winner = candidates[0]
      if (winner) {
        this.claimedSubagentIds.add(winner.id)
        return winner.id
      }
    } catch { /* subagents dir absent */ }
    return undefined
  }

  private projectTool(tool: Frame): ProjectedTool {
    const rawName = typeof tool.name === 'string' && tool.name.trim() ? tool.name.trim() : undefined
    const rawInput = acpObject(tool.rawInput) ?? acpObject(tool.args) ?? {}
    const diff = extractDiffBlock(tool)
    const locationPath = extractLocationPath(tool)
    const toolCallId = typeof tool.toolCallId === 'string' ? tool.toolCallId : undefined
    const subagentId = parseSubagentToolCallPrefix(toolCallId)
    const explicitSubagentName = firstString(
      tool.subagentName,
      acpObject(tool._meta)?.subagentName,
    )
    const subagentName = explicitSubagentName ?? (subagentId ? this.resolveSubagentName(subagentId) : undefined)
    const title = typeof tool.title === 'string' && tool.title.trim() ? tool.title.trim() : undefined

    // Only project root-level update_steps into TodoWrite so subagent checklists
    // cannot overwrite the main session's cliTaskStore task bar.
    if (rawName === 'update_steps' && !subagentId) {
      const todos = normalizePlanStepsToTodos(rawInput.steps)
      if (todos.length > 0) {
        return {
          name: 'TodoWrite',
          input: {
            ...rawInput,
            todos,
            antigravityToolName: 'update_steps',
          },
          displayName: title,
          antigravityToolName: 'update_steps',
          ...(subagentName ? { subagentName } : {}),
        }
      }
    }

    if (rawName === 'invoke_subagent') {
      const description = firstString(rawInput.Role, rawInput.TypeName, title) ?? 'Subagent'
      const prompt = typeof rawInput.Prompt === 'string' ? rawInput.Prompt : ''
      const subagentType = typeof rawInput.TypeName === 'string' ? rawInput.TypeName : undefined
      return {
        name: 'Agent',
        input: {
          ...rawInput,
          description,
          prompt,
          ...(subagentType ? { subagent_type: subagentType } : {}),
          antigravityToolName: 'invoke_subagent',
        },
        displayName: description,
        antigravityToolName: 'invoke_subagent',
        isSubagentInvoke: true,
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    if (rawName === 'run_command') {
      const command = firstString(rawInput.CommandLine, rawInput.command, title) ?? ''
      const description = firstString(rawInput.toolSummary, rawInput.description)
      return {
        name: 'Bash',
        input: {
          ...rawInput,
          command,
          ...(description ? { description } : {}),
        },
        displayName: description ?? title,
        description,
        antigravityToolName: 'run_command',
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    const isEditTool =
      rawName === 'edit_file' ||
      rawName === 'replace_file_content' ||
      rawName === 'multi_replace_file_content' ||
      (tool.kind === 'edit' && diff !== undefined && typeof diff.oldText === 'string')

    if (isEditTool) {
      const filePath = firstString(rawInput.Path, rawInput.TargetFile, rawInput.file_path, diff?.path, locationPath) ?? ''
      const oldString =
        typeof diff?.oldText === 'string' ? diff.oldText
          : typeof rawInput.Target === 'string' ? rawInput.Target
            : typeof rawInput.TargetContent === 'string' ? rawInput.TargetContent
              : joinReplacementChunks(rawInput.ReplacementChunks, 'TargetContent') ?? ''
      const newString =
        typeof diff?.newText === 'string' ? diff.newText
          : typeof rawInput.Replacement === 'string' ? rawInput.Replacement
            : typeof rawInput.ReplacementContent === 'string' ? rawInput.ReplacementContent
              : joinReplacementChunks(rawInput.ReplacementChunks, 'ReplacementContent') ?? ''
      return {
        name: 'Edit',
        input: {
          ...rawInput,
          file_path: filePath,
          old_string: oldString,
          new_string: newString,
        },
        displayName: title,
        antigravityToolName: rawName ?? 'edit_file',
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    const isWriteTool =
      rawName === 'write_file' ||
      rawName === 'write_to_file' ||
      (tool.kind === 'edit' && diff !== undefined && typeof diff.newText === 'string')

    if (isWriteTool) {
      const filePath = firstString(rawInput.Path, rawInput.TargetFile, rawInput.file_path, diff?.path, locationPath) ?? ''
      const content =
        typeof rawInput.Content === 'string' ? rawInput.Content
          : typeof rawInput.CodeContent === 'string' ? rawInput.CodeContent
            : typeof diff?.newText === 'string' ? diff.newText : ''
      return {
        name: 'Write',
        input: {
          ...rawInput,
          file_path: filePath,
          content,
        },
        displayName: title,
        antigravityToolName: rawName ?? 'write_file',
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    if (rawName === 'read_file' || rawName === 'view_file') {
      const filePath = firstString(rawInput.Path, rawInput.AbsolutePath, rawInput.file_path, locationPath) ?? ''
      return {
        name: 'Read',
        input: {
          ...rawInput,
          ...(filePath ? { file_path: filePath } : {}),
        },
        displayName: title,
        antigravityToolName: rawName,
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    if (rawName === 'list_dir' || rawName === 'find_by_name') {
      const targetPath = firstString(rawInput.DirectoryPath, rawInput.SearchDirectory, rawInput.path, locationPath) ?? ''
      const pattern = firstString(rawInput.Pattern, rawInput.pattern) ?? '*'
      return {
        name: 'Glob',
        input: {
          ...rawInput,
          pattern,
          ...(targetPath ? { path: targetPath } : {}),
        },
        displayName: title,
        antigravityToolName: rawName,
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    if (rawName === 'grep_search') {
      const targetPath = firstString(rawInput.SearchPath, rawInput.path, locationPath) ?? ''
      const pattern = firstString(rawInput.Query, rawInput.pattern) ?? ''
      return {
        name: 'Grep',
        input: {
          ...rawInput,
          ...(pattern ? { pattern } : {}),
          ...(targetPath ? { path: targetPath } : {}),
        },
        displayName: title,
        antigravityToolName: rawName,
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    if (rawName === 'search_web') {
      const query = firstString(rawInput.query, rawInput.Query, title) ?? ''
      return {
        name: 'WebSearch',
        input: {
          ...rawInput,
          ...(query ? { query } : {}),
        },
        displayName: title,
        antigravityToolName: rawName,
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    const browserUseToolName = resolveAntigravityBrowserUseToolName(rawName)
    if (browserUseToolName) {
      return {
        name: browserUseToolName,
        input: rawInput,
        displayName: title,
        antigravityToolName: rawName,
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    const sessionReferenceToolName = resolveAntigravitySessionReferenceToolName(rawName)
    if (sessionReferenceToolName) {
      return {
        name: sessionReferenceToolName,
        input: rawInput,
        displayName: title,
        antigravityToolName: rawName,
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    const themeDiyToolName = resolveAntigravityThemeDiyToolName(rawName)
    if (themeDiyToolName) {
      return {
        name: themeDiyToolName,
        input: rawInput,
        displayName: title,
        antigravityToolName: rawName,
        ...(subagentName ? { subagentName } : {}),
        ...(subagentId ? { subagentId } : {}),
      }
    }

    return {
      name: fallbackToolName(tool),
      input: rawInput,
      displayName: title,
      ...(rawName ? { antigravityToolName: rawName } : {}),
      ...(subagentName ? { subagentName } : {}),
      ...(subagentId ? { subagentId } : {}),
    }
  }

  private beginTurn(detached: boolean): Turn {
    const { promise, resolve } = Promise.withResolvers<void>()
    // Isolate a new turn from any rejected appendChain left by a prior failed turn.
    this.appendChain = this.appendChain.catch(() => undefined)
    this.lastProjectedPlanSignature = undefined
    const turn: Turn = {
      entries: [], permissions: new Map(), pendingAskTools: new Map(), resolvedQuestions: new Map(),
      nextIndex: 0, started: Date.now(),
      apiDurationMs: 0, decodeDurationMs: 0, ttftDurationMs: 0, ttftCount: 0, isCompact: false, preCompactTokens: 0, hasOutput: false,
      detached,
      promptSeq: 0,
      accumulatedUsage: createEmptyUsage(),
      liveTranscriptUsage: createEmptyUsage(),
      usedSubagent: false,
      subagentDurationMs: 0,
      subagentWaitNotified: false,
      transcriptByteOffset: this.getCurrentTranscriptByteSize(),
      transcriptPendingLine: '',
      transcriptDecoder: new StringDecoder('utf8'),
      seenTranscriptSteps: new Set(),
      nativeEnd: detached ? { result: {} } : undefined,
      executorRetryAttempts: 0,
      retryWaiting: false,
      activityDuringRetryWait: false,
      replyOpen: false, finishing: false, cancelled: false,
      enrichableToolUses: new Map(),
      appendFailed: false,
      resolve,
    }
    this.turn = turn
    this.turnDone = promise
    if (detached) {
      this.emit({ type: 'system', subtype: 'session_state_changed', state: 'running' })
      this.stream({ type: 'message_start' })
    }
    return turn
  }

  private isSubagentTool(tool: Frame): boolean {
    if (tool.name === 'invoke_subagent' || tool.name === 'swarm') return true
    return Boolean(parseSubagentToolCallPrefix(typeof tool.toolCallId === 'string' ? tool.toolCallId : undefined))
  }

  private hasActiveSubagentTool(): boolean {
    for (const tool of this.tools.values()) {
      if (tool && !toolHasFinished(tool) && this.isSubagentTool(tool)) {
        return true
      }
    }
    return false
  }

  private flushSubagentPhase(turn: Turn, now = performance.now()): void {
    if (turn.subagentPhaseStart === undefined) return
    turn.subagentDurationMs += Math.max(0, now - turn.subagentPhaseStart)
    turn.subagentPhaseStart = undefined
  }

  private hasActiveNonDaemonWork(turn: Turn): boolean {
    if (turn.permissions.size > 0) return true
    for (const tool of this.tools.values()) {
      if (tool && !toolHasFinished(tool) && acpObject(tool.rawInput)?.IsDaemon !== true) {
        return true
      }
    }
    return false
  }

  private startModelPhase(turn: Turn, now = performance.now()): void {
    // Keep modelPhase and subagentPhase strictly disjoint to avoid double-counting overlapping time.
    this.flushSubagentPhase(turn, now)
    if (turn.modelPhaseStart !== undefined) return
    turn.modelPhaseStart = now
    turn.decodeStart = undefined
    turn.lastChunkAt = undefined
  }

  private pauseModelPhase(turn: Turn, now = performance.now()): void {
    if (turn.modelPhaseStart === undefined) return
    turn.apiDurationMs += Math.max(0, now - turn.modelPhaseStart)
    if (turn.decodeStart !== undefined && turn.lastChunkAt !== undefined) {
      turn.decodeDurationMs += Math.max(0, turn.lastChunkAt - turn.decodeStart)
    }
    turn.modelPhaseStart = undefined
    turn.decodeStart = undefined
    turn.lastChunkAt = undefined
  }

  private recordModelFirstResponse(turn: Turn, now = performance.now()): void {
    if (turn.modelPhaseStart === undefined || turn.decodeStart !== undefined) return
    turn.decodeStart = now
    turn.lastChunkAt = now
    const sampleMs = Math.max(0, now - turn.modelPhaseStart)
    turn.ttftDurationMs += sampleMs
    turn.ttftCount += 1
    turn.lastTtftMs = sampleMs
  }

  private recordModelChunk(turn: Turn, now = performance.now()): void {
    turn.subagentWaitNotified = false
    const hadModelPhase = turn.modelPhaseStart !== undefined
    if (!hadModelPhase) {
      this.startModelPhase(turn, now)
    }
    if (turn.decodeStart === undefined) {
      // Record TTFT for every timed model step (initial prompt and each post-tool resume),
      // while refusing to fabricate a 0ms sample when no explicit phase start was observed
      // (for example, after a subagent wake-up).
      if (hadModelPhase) {
        this.recordModelFirstResponse(turn, now)
      } else {
        turn.decodeStart = now
      }
    }
    turn.lastChunkAt = now
  }

  private stopSubagentPoller(): void {
    if (this.subagentPollTimer !== undefined) {
      clearInterval(this.subagentPollTimer)
      this.subagentPollTimer = undefined
    }
  }

  private ensureSubagentPoller(): void {
    if (this.subagentPollTimer !== undefined || this.activeSubagents.size === 0) return
    const timer = setInterval(() => {
      void this.pollActiveSubagents()
    }, this.subagentPollIntervalMs)
    if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
      timer.unref()
    }
    this.subagentPollTimer = timer
  }

  private registerActiveSubagent(
    toolUseId: string,
    childId: string | undefined,
    tool: Frame,
    startedAt: number,
  ): void {
    if (this.activeSubagents.has(toolUseId)) return
    const rawInput = acpObject(tool.rawInput) ?? acpObject(tool.args) ?? {}
    const role = firstString(rawInput.Role, rawInput.role)
    const typeName = firstString(rawInput.TypeName, rawInput.typeName)
    const description = firstString(role, typeName, tool.title) ?? 'Subagent'
    const prompt = firstString(rawInput.Prompt, rawInput.prompt)
    const taskId = childId ?? toolUseId
    const tracked: TrackedSubagent = {
      taskId,
      toolUseId,
      ...(childId ? { childId } : {}),
      description,
      ...(prompt ? { prompt } : {}),
      ...(typeName ? { typeName } : {}),
      ...(role ? { role } : {}),
      startedAt,
      lastToolUses: 0,
      completed: false,
    }
    this.activeSubagents.set(toolUseId, tracked)
    this.emit({
      type: 'system',
      subtype: 'task_started',
      task_id: taskId,
      tool_use_id: toolUseId,
      task_type: 'local_agent',
      description,
      ...(prompt ? { prompt } : {}),
    })
    this.ensureSubagentPoller()
  }

  private completeTrackedSubagent(
    tracked: TrackedSubagent,
    status: 'completed' | 'failed' | 'stopped',
    details?: {
      result?: string
      toolUses?: number
      totalTokens?: number
    },
  ): void {
    if (tracked.completed) return
    tracked.completed = true
    this.activeSubagents.delete(tracked.toolUseId)
    const nowIso = new Date().toISOString()
    const durationMs = Math.max(0, Date.now() - tracked.startedAt)
    const taskId = tracked.taskId
    const resultText = details?.result ?? tracked.lastFinalResult
    const toolUses = details?.toolUses ?? (tracked.lastToolUses > 0 ? tracked.lastToolUses : undefined)
    const totalTokens = details?.totalTokens ?? tracked.lastTotalTokens
    const summary = status === 'completed'
      ? `${tracked.description} completed`
      : status === 'failed'
        ? `${tracked.description} failed`
        : `${tracked.description} stopped`
    const usage: Frame = {
      duration_ms: durationMs,
      ...(typeof toolUses === 'number' ? { tool_uses: toolUses } : {}),
      ...(typeof totalTokens === 'number' ? { total_tokens: totalTokens } : {}),
    }
    this.emit({
      type: 'system',
      subtype: 'task_notification',
      uuid: crypto.randomUUID(),
      task_id: taskId,
      tool_use_id: tracked.toolUseId,
      task_type: 'local_agent',
      status,
      description: tracked.description,
      summary,
      ...(resultText ? { result: resultText } : {}),
      usage,
      timestamp: nowIso,
    })
    if (this.activeSubagents.size === 0) {
      this.stopSubagentPoller()
    }
  }

  private settleRemainingSubagentsAsStopped(): void {
    for (const tracked of [...this.activeSubagents.values()]) {
      this.completeTrackedSubagent(tracked, 'stopped')
    }
    this.stopSubagentPoller()
  }

  private maybeFlushIdleChunkForSubagentWait(now = performance.now()): void {
    const turn = this.turn
    if (
      !turn
      || turn.cancelled
      || turn.finishing
      || turn.nativeEnd
      || this.activeSubagents.size === 0
      || turn.permissions.size > 0
      || this.hasActiveNonDaemonWork(turn)
    ) {
      return
    }
    const idleSince = turn.lastChunkAt ?? turn.modelPhaseStart
    if (idleSince === undefined || now - idleSince < this.subagentWaitFlushMs) return

    const firstTracked = this.activeSubagents.values().next().value as TrackedSubagent | undefined
    const waitVerb = firstTracked?.description ?? 'Subagent'
    if (turn.chunk) {
      this.flushChunk(turn)
      this.flushPersistableEntries(turn)
      turn.subagentWaitNotified = true
      this.emit({
        type: 'system',
        subtype: 'status',
        status: 'waiting_subagent',
        verb: waitVerb,
      })
    } else if (!turn.subagentWaitNotified) {
      turn.subagentWaitNotified = true
      this.emit({
        type: 'system',
        subtype: 'status',
        status: 'waiting_subagent',
        verb: waitVerb,
      })
    }
    if (turn.modelPhaseStart !== undefined) {
      this.pauseModelPhase(turn, idleSince)
    }
    if (turn.subagentPhaseStart === undefined) {
      turn.subagentPhaseStart = idleSince
    }
  }

  private async runSubagentPollPass(): Promise<void> {
    if (this.activeSubagents.size === 0) {
      this.stopSubagentPoller()
      return
    }

    this.maybeFlushIdleChunkForSubagentWait()

    const registry = await readAntigravitySubagentRegistry(this.acp.sessionId, {
      appDataDir: this.antigravityAppDataDir,
    }).catch(() => [])
    const registryById = new Map(registry.map(entry => [entry.conversationId, entry]))

    for (const tracked of [...this.activeSubagents.values()]) {
      if (tracked.completed) continue
      if (!tracked.childId) {
        const eligible = registry.filter(record => (
          !this.claimedSubagentIds.has(record.conversationId)
          && record.state !== 'SUBAGENT_STATE_KILLED'
          && !(record.typeName === 'worker' && record.role?.startsWith('Swarm Worker'))
          && (!tracked.typeName || record.typeName === tracked.typeName)
          && (!tracked.role || record.role === tracked.role)
        ))
        const candidate = eligible.find(record => record.state === 'SUBAGENT_STATE_ALIVE') ?? eligible[0]
        if (candidate) {
          tracked.childId = candidate.conversationId
          this.claimedSubagentIds.add(candidate.conversationId)
        }
      }
      const childId = tracked.childId
      if (!childId) continue

      const registryRecord = registryById.get(childId)
      const fullTranscriptPath = antigravityFullTranscriptPath(childId, this.antigravityAppDataDir)
      const compactTranscriptPath = antigravityTranscriptPath(childId, this.antigravityAppDataDir)
      let transcriptStat: { size: number; mtimeMs: number } | null = null
      for (const candidatePath of [fullTranscriptPath, compactTranscriptPath]) {
        if (!candidatePath) continue
        try {
          const st = statSync(candidatePath)
          if (st.isFile() && (st.size > 0 || candidatePath === compactTranscriptPath)) {
            transcriptStat = { size: st.size, mtimeMs: st.mtimeMs }
            break
          }
        } catch {
          // Try fallback path
        }
      }

      const fileChanged = transcriptStat !== null && (
        transcriptStat.size !== tracked.lastTranscriptSize
        || transcriptStat.mtimeMs !== tracked.lastTranscriptMtimeMs
      )

      if (fileChanged) {
        const parsed = await readAntigravityTranscript(childId, {
          appDataDir: this.antigravityAppDataDir,
        }).catch(() => null)
        if (tracked.completed) continue
        if (parsed?.exists) {
          tracked.lastTranscriptSize = transcriptStat!.size
          tracked.lastTranscriptMtimeMs = transcriptStat!.mtimeMs
          tracked.lastTranscriptStatus = parsed.status
          if (parsed.finalResult) tracked.lastFinalResult = parsed.finalResult
          if (parsed.usage?.totalTokens !== undefined) tracked.lastTotalTokens = parsed.usage.totalTokens

          const projectedLastTool = projectSubagentLastToolName(parsed.lastToolName)
          const nextToolUses = parsed.toolUses ?? tracked.lastToolUses
          if (parsed.status === 'completed') {
            this.completeTrackedSubagent(tracked, 'completed', {
              result: parsed.finalResult,
              toolUses: nextToolUses > 0 ? nextToolUses : undefined,
              totalTokens: parsed.usage?.totalTokens,
            })
            continue
          }
          if (parsed.status === 'failed') {
            if (parsed.lastStepIsToolError && registryRecord?.state === 'SUBAGENT_STATE_ALIVE') {
              // Recoverable mid-run tool error (e.g. non-zero command exit); keep polling.
              tracked.lastTranscriptStatus = 'running'
            } else {
              this.completeTrackedSubagent(tracked, 'failed', {
                result: parsed.finalResult,
                toolUses: nextToolUses > 0 ? nextToolUses : undefined,
                totalTokens: parsed.usage?.totalTokens,
              })
              continue
            }
          }
          if (nextToolUses !== tracked.lastToolUses || projectedLastTool !== tracked.lastToolName) {
            tracked.lastToolUses = nextToolUses
            tracked.lastToolName = projectedLastTool
            this.emit({
              type: 'system',
              subtype: 'task_progress',
              task_id: tracked.taskId,
              tool_use_id: tracked.toolUseId,
              description: tracked.description,
              ...(projectedLastTool ? { last_tool_name: projectedLastTool } : {}),
              usage: {
                duration_ms: Math.max(0, Date.now() - tracked.startedAt),
                ...(nextToolUses > 0 ? { tool_uses: nextToolUses } : {}),
                ...(parsed.usage?.totalTokens !== undefined ? { total_tokens: parsed.usage.totalTokens } : {}),
              },
            })
          }
        }
      }

      if (registryRecord?.state === 'SUBAGENT_STATE_KILLED') {
        this.completeTrackedSubagent(tracked, 'stopped')
      }
    }

    if (this.activeSubagents.size === 0) {
      this.stopSubagentPoller()
    }
  }

  private pollActiveSubagents(): Promise<void> {
    if (this.subagentPollPromise) return this.subagentPollPromise
    const promise = this.runSubagentPollPass().finally(() => {
      if (this.subagentPollPromise === promise) {
        this.subagentPollPromise = undefined
      }
    })
    this.subagentPollPromise = promise
    return promise
  }

  private async hasActiveDiskEvidence(tracked: TrackedSubagent): Promise<boolean> {
    if (!tracked.childId) return false
    const registry = await readAntigravitySubagentRegistry(this.acp.sessionId, {
      appDataDir: this.antigravityAppDataDir,
    }).catch(() => [])
    const entry = registry.find(record => record.conversationId === tracked.childId)
    if (entry?.state === 'SUBAGENT_STATE_ALIVE') return true
    if (tracked.lastTranscriptStatus === 'running') return true
    return false
  }

  private async settleSubagentsOnTurnFinish(turn: Turn, failed: boolean): Promise<void> {
    if (this.activeSubagents.size === 0) return
    if (this.subagentPollPromise) {
      await this.subagentPollPromise.catch(() => undefined)
    }
    if (!turn.cancelled && this.activeSubagents.size > 0) {
      await this.pollActiveSubagents().catch(() => undefined)
    }
    if (this.activeSubagents.size === 0) return
    if (turn.cancelled) {
      this.settleRemainingSubagentsAsStopped()
      return
    }
    if (failed) return
    for (const tracked of [...this.activeSubagents.values()]) {
      if (tracked.completed) continue
      const stillRunningOnDisk = await this.hasActiveDiskEvidence(tracked)
      if (!stillRunningOnDisk) {
        this.completeTrackedSubagent(tracked, 'completed')
      }
    }
    if (this.activeSubagents.size === 0) {
      this.stopSubagentPoller()
    }
  }

  private maybeResumeModelPhase(turn: Turn, now = performance.now(), fromSubagentTool = false): void {
    if (turn.cancelled || turn.finishing || turn.nativeEnd) return
    if (turn.permissions.size === 0 && (this.hasActiveSubagentTool() || (this.activeSubagents.size > 0 && turn.subagentWaitNotified))) {
      if (turn.modelPhaseStart === undefined && turn.subagentPhaseStart === undefined) {
        turn.subagentPhaseStart = now
      }
      return
    }
    // A child subagent/swarm tool finishing does not mean the parent model resumed;
    // starting parent modelPhaseStart here would fold subagent work into parent TTFT.
    if (fromSubagentTool) return
    if (!this.hasActiveNonDaemonWork(turn)) {
      this.startModelPhase(turn, now)
    }
  }

  private replyPermission(id: number | string, choice?: Option): boolean {
    return this.acp.reply(id, {
      outcome: choice ? { outcome: 'selected', optionId: choice.optionId } : { outcome: 'cancelled' },
    })
  }

  private cancelPermissions(turn: Turn): void {
    for (const [requestId, pending] of turn.permissions) {
      if ('kind' in pending && pending.kind === 'elicitation') {
        this.acp.reply(pending.id, { action: 'cancel' })
      } else if ('id' in pending) {
        this.replyPermission(pending.id)
      }
      this.emit({ type: 'control_cancel_request', request_id: requestId })
    }
    turn.permissions.clear()
  }

  private enqueueAppend(entries: Frame[], turn?: Turn): Promise<void> {
    if (entries.length === 0) return this.appendChain
    const batch = entries.slice()
    const next = this.appendChain.catch(() => undefined).then(() => this.append(batch))
    this.appendChain = next
    void next.catch(() => {
      if (turn) turn.appendFailed = true
    })
    return next
  }

  private clearChunkIdleTimer(turn: Turn): void {
    if (turn.chunkIdleTimer !== undefined) {
      clearTimeout(turn.chunkIdleTimer)
      turn.chunkIdleTimer = undefined
    }
  }

  private clearFlushTimer(turn: Turn): void {
    if (turn.flushTimer !== undefined) {
      clearTimeout(turn.flushTimer)
      turn.flushTimer = undefined
    }
  }

  private clearRetryTimer(turn: Turn): void {
    if (turn.retryTimer !== undefined) {
      clearTimeout(turn.retryTimer)
      turn.retryTimer = undefined
    }
    turn.retryWaiting = false
    const abort = turn.retryAbort
    if (abort) {
      turn.retryAbort = undefined
      abort()
    }
  }

  private clearTurnTimers(turn: Turn): void {
    this.clearChunkIdleTimer(turn)
    this.clearFlushTimer(turn)
    this.clearRetryTimer(turn)
  }

  private persistChunkCheckpoint(turn: Turn): void {
    const chunk = turn.chunk
    if (!chunk || chunk.text.length <= chunk.persistedLength || turn.isCompact || turn.cancelled || turn.finishing) return
    chunk.persistedLength = chunk.text.length
    const content: Frame = chunk.kind === 'text'
      ? { type: 'text', text: chunk.text }
      : { type: 'thinking', thinking: chunk.text }
    // Persist a cumulative snapshot under the chunk's stable UUID without closing
    // the live stream block; `sessionService.entriesToMessages` keeps the latest
    // entry per UUID, so reload/mobile views see progress without splitting bubbles.
    turn.entries.push({
      type: 'assistant',
      uuid: chunk.uuid,
      timestamp: chunk.timestamp,
      message: {
        role: 'assistant',
        model: this.acp.modelId ?? 'Antigravity',
        content: [content],
      },
    })
    this.flushPersistableEntries(turn)
  }

  private armChunkIdleFlush(turn: Turn): void {
    this.clearChunkIdleTimer(turn)
    if (this.chunkIdleFlushMs <= 0 || turn.isCompact || turn.cancelled || turn.finishing || !turn.chunk) return
    const timer = setTimeout(() => {
      if (turn.chunkIdleTimer === timer) turn.chunkIdleTimer = undefined
      if (
        this.turn !== turn
        || turn.isCompact
        || turn.cancelled
        || turn.finishing
        || !turn.chunk
        || turn.promptQuestion
      ) {
        return
      }
      this.persistChunkCheckpoint(turn)
    }, this.chunkIdleFlushMs)
    if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
      timer.unref()
    }
    turn.chunkIdleTimer = timer
  }

  private needsCompletionEnrichment(projected: ProjectedTool, tool: Frame): boolean {
    if (toolHasFinished(tool)) return false
    if (tool.kind === 'edit' && projected.name !== 'Edit' && projected.name !== 'Write' && projected.name !== 'MultiEdit') {
      return true
    }
    if (projected.name !== 'Edit' && projected.name !== 'Write' && projected.name !== 'MultiEdit') return false
    const filePath = typeof projected.input.file_path === 'string' ? projected.input.file_path : ''
    if (!filePath) return true
    if (projected.name === 'Edit') {
      const oldString = typeof projected.input.old_string === 'string' ? projected.input.old_string : ''
      const newString = typeof projected.input.new_string === 'string' ? projected.input.new_string : ''
      return !oldString && !newString
    }
    if (projected.name === 'Write') {
      const content = typeof projected.input.content === 'string' ? projected.input.content : ''
      return !content
    }
    return false
  }

  private flushPersistableEntries(turn: Turn): void {
    this.clearFlushTimer(turn)
    if (turn.isCompact || turn.cancelled || turn.finishing || turn.entries.length === 0) return
    const batch = turn.entries.splice(0)
    void this.enqueueAppend(batch, turn).catch(() => undefined)
  }

  private scheduleIncrementalFlush(turn: Turn): void {
    if (turn.isCompact || turn.cancelled || turn.finishing || turn.entries.length === 0) return
    if (turn.flushTimer !== undefined) return
    if (this.incrementalFlushMs === 0) {
      queueMicrotask(() => {
        if (this.turn !== turn || turn.isCompact || turn.cancelled || turn.finishing) return
        this.flushPersistableEntries(turn)
      })
      return
    }
    const timer = setTimeout(() => {
      if (turn.flushTimer === timer) turn.flushTimer = undefined
      if (this.turn !== turn || turn.isCompact || turn.cancelled || turn.finishing) return
      this.flushPersistableEntries(turn)
    }, this.incrementalFlushMs)
    if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
      timer.unref()
    }
    turn.flushTimer = timer
  }

  private async persistTurnSnapshot(snapshot: { snapshotEntry: Frame; insertions: number; deletions: number }): Promise<void> {
    this.cumulativeUsage.totalLinesAdded += snapshot.insertions
    this.cumulativeUsage.totalLinesRemoved += snapshot.deletions
    await this.enqueueAppend([snapshot.snapshotEntry])
  }

  private async finalizeActiveFileSnapshot(): Promise<void> {
    if (!this.fileTracker) return
    const snapshot = await this.fileTracker.completeTurn()
    if (!snapshot) return
    await this.persistTurnSnapshot(snapshot)
  }

  private supportsSessionReferenceMcp(): boolean {
    if (this.acp.supportsHttpMcp === false) return false
    return Boolean(this.sessionReferenceBridge?.isEnabled())
  }

  private async rewriteSessionReferenceFallbackPrompt(
    prompt: Frame[],
    signal?: AbortSignal,
  ): Promise<Frame[]> {
    if (this.supportsSessionReferenceMcp()) return prompt
    let targetIndex = -1
    let parsed: { content: string; sessionReferences?: { sessionId: string }[] } | undefined
    for (let i = prompt.length - 1; i >= 0; i--) {
      const block = prompt[i]
      if (block?.type !== 'text' || typeof block.text !== 'string') continue
      const candidate = splitSessionReferenceContext(block.text)
      if (candidate.sessionReferences?.length) {
        targetIndex = i
        parsed = candidate
        break
      }
    }
    if (targetIndex < 0 || !parsed?.sessionReferences?.length) return prompt

    const sessionIds = parsed.sessionReferences.map(ref => ref.sessionId)
    let inlineContext: string | undefined
    if (this.resolveInlineSessionReferences) {
      try {
        inlineContext = await this.resolveInlineSessionReferences(sessionIds, signal)
      } catch {
        if (signal?.aborted) return prompt
        inlineContext = undefined
      }
    }
    if (signal?.aborted) return prompt
    const fallbackBlock = inlineContext?.trim()
      || [
        '<referenced_sessions_context>',
        'The connected Antigravity CLI version does not support HTTP MCP, so the referenced sessions could not be read automatically. Ask the user to upgrade Antigravity CLI or paste the relevant context.',
        `Referenced session IDs: ${sessionIds.join(', ')}`,
        '</referenced_sessions_context>',
      ].join('\n')
    const rewrittenText = parsed.content ? `${parsed.content}\n\n${fallbackBlock}` : fallbackBlock
    const next = [...prompt]
    next[targetIndex] = { ...prompt[targetIndex]!, text: rewrittenText }
    return next
  }

  private async run(
    turn: Turn,
    seq: number,
    prompt: Frame[],
    user?: Frame,
    entriesToPersist?: Frame[],
    finalizePreviousSnapshot = false,
  ): Promise<void> {
    let error: AntigravityError | undefined
    let result: Frame = {}
    try {
      const userUuid = typeof user?.uuid === 'string' ? user.uuid : turn.userUuid
      const baselinePromise = !turn.isCompact && user && userUuid && this.fileTracker
        ? (finalizePreviousSnapshot
            ? this.fileTracker.transitionTurn(userUuid, snapshot => this.persistTurnSnapshot(snapshot))
            : this.fileTracker.beginTurn(userUuid))
        : undefined
      if (entriesToPersist) await this.enqueueAppend(entriesToPersist)
      else if (user) await this.enqueueAppend([user])
      else if (turn.isCompact) await this.appendChain.catch(() => undefined)
      if (baselinePromise) await baselinePromise
      if (!turn.cancelled) {
        if (turn.isCompact) {
          this.emit({
            type: 'system',
            subtype: 'local_command',
            uuid: turn.userUuid ?? crypto.randomUUID(),
            content: turn.compactCommandXml ?? '<command-name>/compact</command-name>',
          })
          this.emit({ type: 'system', subtype: 'status', status: 'compacting' })
        } else if (user) {
          this.emit({ ...user, isReplay: true })
        }
        let effectivePrompt = prompt
        if (!turn.isCompact) {
          const fallbackController = new AbortController()
          turn.fallbackAbort?.abort()
          turn.fallbackAbort = fallbackController
          try {
            effectivePrompt = await this.rewriteSessionReferenceFallbackPrompt(prompt, fallbackController.signal)
          } finally {
            if (turn.fallbackAbort === fallbackController) {
              turn.fallbackAbort = undefined
            }
          }
          if (seq === 1 && this.firstTurnBaselineTokens === undefined) {
            this.firstTurnUserChars = countUserContentChars(effectivePrompt)
          }
        }
        if (!turn.cancelled && seq === turn.promptSeq) {
          const outcome = await this.executePromptLoop(turn, seq, effectivePrompt)
          result = outcome.result
          error = outcome.error
        }
      }
    } catch (cause) {
      error = this.normalizeTurnFailureError(cause, 'Could not save the Antigravity conversation.')
    } finally {
      if (seq === turn.promptSeq) {
        this.pauseModelPhase(turn)
      }
    }
    if (seq !== turn.promptSeq) {
      addAccumulatedUsage(turn.accumulatedUsage, readPromptUsage(result.usage))
      return
    }
    clearTimeout(turn.cancelTimer)
    this.finishPromptQuestion(turn, result.stopReason === 'end_turn' && !turn.cancelled && !error)
    turn.nativeEnd = { result, error }
    this.maybeFinish(turn)
  }

  private formatAccountScopedErrorMessage(message: string): string {
    const boundLabel = formatAntigravityAccountLabel(this.acp.account)
    const hasTrackedAuth = typeof this.acp.authKey === 'string'
    const liveAuth = hasTrackedAuth ? readLocalAntigravityAuthSnapshot() : undefined
    const accountChanged = Boolean(
      hasTrackedAuth &&
      liveAuth &&
      (liveAuth.authKey !== this.acp.authKey ||
        (typeof this.acp.authEpoch === 'number' && this.acp.authEpoch !== getAntigravityAuthEpoch())),
    )
    const liveLabel = formatAntigravityAccountLabel(liveAuth?.account)
    if (!boundLabel && !accountChanged) return message

    const details: string[] = []
    if (boundLabel && !message.includes(boundLabel)) {
      details.push(`Account: ${boundLabel}`)
    }
    if (accountChanged) {
      const actionHint = this.isSideChat
        ? 'start a new chat to use the new account'
        : 'retry to reconnect this session with the new account'
      if (liveLabel && liveLabel !== boundLabel) {
        details.push(`local Antigravity account switched to ${liveLabel}; ${actionHint}`)
      } else if (liveAuth?.authKey === 'none') {
        details.push('local Antigravity CLI signed out; sign in again and retry')
      } else {
        details.push(`local Antigravity account changed; ${actionHint}`)
      }
    }
    return details.length > 0 ? `${message} (${details.join('; ')})` : message
  }

  private errorForExecutorWarning(warning: AntigravityExecutorWarning): AntigravityError {
    const shouldTagAccount =
      warning.errorType === 'rate_limit' ||
      warning.errorType === 'billing_error' ||
      warning.errorType === 'authentication_error' ||
      warning.errorType === 'permission_error'
    const message = shouldTagAccount
      ? this.formatAccountScopedErrorMessage(warning.message)
      : warning.message
    return new AntigravityError('ANTIGRAVITY_TURN_FAILED', message)
  }

  private normalizeTurnFailureError(cause: unknown, fallbackMessage: string): AntigravityError {
    if (cause instanceof AntigravityError) {
      if (
        cause.code === 'ANTIGRAVITY_TURN_FAILED' &&
        /\b(?:quota|prepaid balance|prepaid wallet|UNAUTHENTICATED|PERMISSION_DENIED)\b/i.test(cause.message)
      ) {
        return new AntigravityError(cause.code, this.formatAccountScopedErrorMessage(cause.message))
      }
      return cause
    }
    return new AntigravityError('ANTIGRAVITY_TURN_FAILED', fallbackMessage)
  }

  private canRetryExecutorWarning(turn: Turn, warning: AntigravityExecutorWarning): boolean {
    return (
      warning.retryable &&
      !turn.cancelled &&
      !turn.isCompact &&
      !turn.promptQuestion &&
      turn.permissions.size === 0 &&
      this.acp.isOpen &&
      turn.executorRetryAttempts < this.executorErrorMaxRetries
    )
  }

  private noteLiveAgentActivity(turn: Turn): void {
    turn.executorWarning = undefined
    if (!turn.retryWaiting) return
    turn.activityDuringRetryWait = true
    turn.replyOpen = true
    this.clearRetryTimer(turn)
  }

  private waitForRetryDelay(turn: Turn, seq: number, delayMs: number): Promise<boolean> {
    if (turn.cancelled || seq !== turn.promptSeq || !this.acp.isOpen) {
      return Promise.resolve(false)
    }
    if (delayMs <= 0) return Promise.resolve(true)
    return new Promise<boolean>(resolve => {
      let settled = false
      const done = (proceed: boolean) => {
        if (settled) return
        settled = true
        if (turn.retryTimer !== undefined) {
          clearTimeout(turn.retryTimer)
          turn.retryTimer = undefined
        }
        turn.retryWaiting = false
        if (turn.retryAbort === abort) turn.retryAbort = undefined
        resolve(proceed)
      }
      const abort = () => done(false)
      turn.retryWaiting = true
      turn.activityDuringRetryWait = false
      turn.retryAbort = abort
      turn.retryTimer = setTimeout(() => {
        done(!turn.cancelled && seq === turn.promptSeq && this.acp.isOpen)
      }, delayMs)
    })
  }

  private async executePromptLoop(
    turn: Turn,
    seq: number,
    initialPrompt: Frame[],
    initialWarning?: AntigravityExecutorWarning,
  ): Promise<{ result: Frame; error?: AntigravityError }> {
    let result: Frame = {}
    let error: AntigravityError | undefined
    let currentPrompt = initialPrompt
    let pendingWarning = initialWarning

    while (!turn.cancelled && seq === turn.promptSeq) {
      if (pendingWarning) {
        const warning = pendingWarning
        pendingWarning = undefined
        if (!this.canRetryExecutorWarning(turn, warning)) {
          error = this.errorForExecutorWarning(warning)
          break
        }
        turn.executorRetryAttempts += 1
        const delayMs = this.executorErrorRetryDelayMs * turn.executorRetryAttempts
        this.emit({
          type: 'system',
          subtype: 'api_retry',
          attempt: turn.executorRetryAttempts,
          max_retries: this.executorErrorMaxRetries,
          retry_delay_ms: delayMs,
          error_status: warning.errorStatus,
          error: warning.errorType,
          error_message: warning.message,
        })
        const proceed = await this.waitForRetryDelay(turn, seq, delayMs)
        if (!proceed) {
          if (turn.activityDuringRetryWait) {
            turn.activityDuringRetryWait = false
          } else if (!turn.cancelled && seq === turn.promptSeq && !this.acp.isOpen) {
            error = new AntigravityError('ANTIGRAVITY_TURN_FAILED', warning.message)
          }
          break
        }
        currentPrompt = [{ type: 'text', text: ANTIGRAVITY_RETRY_CONTINUE_PROMPT }]
      }

      turn.executorWarning = undefined
      this.listening = true
      this.startModelPhase(turn)
      try {
        result = await this.acp.prompt(currentPrompt)
      } finally {
        if (seq === turn.promptSeq) {
          this.pauseModelPhase(turn)
        }
      }
      if (turn.cancelled || seq !== turn.promptSeq) break
      if (result.stopReason === 'refusal') {
        error = new AntigravityError('ANTIGRAVITY_TURN_FAILED', 'Antigravity declined the request.')
        break
      }
      const warning = turn.executorWarning
      if (!warning) break
      turn.executorWarning = undefined
      if (!this.canRetryExecutorWarning(turn, warning)) {
        error = this.errorForExecutorWarning(warning)
        break
      }
      addAccumulatedUsage(turn.accumulatedUsage, readPromptUsage(result.usage))
      result = {}
      pendingWarning = warning
    }
    return { result, error }
  }

  private handleDetachedExecutorWarning(turn: Turn, warning: AntigravityExecutorWarning): void {
    if (turn.cancelled || turn.finishing) return
    if (this.canRetryExecutorWarning(turn, warning)) {
      turn.nativeEnd = undefined
      turn.replyOpen = false
      const seq = ++turn.promptSeq
      void this.runDetachedWarningRetry(turn, seq, warning)
      return
    }
    turn.executorWarning = undefined
    turn.replyOpen = false
    turn.nativeEnd = {
      result: turn.nativeEnd?.result ?? {},
      error: this.errorForExecutorWarning(warning),
    }
  }

  private async runDetachedWarningRetry(
    turn: Turn,
    seq: number,
    warning: AntigravityExecutorWarning,
  ): Promise<void> {
    let result: Frame = {}
    let error: AntigravityError | undefined
    try {
      const outcome = await this.executePromptLoop(
        turn,
        seq,
        [{ type: 'text', text: ANTIGRAVITY_RETRY_CONTINUE_PROMPT }],
        warning,
      )
      result = outcome.result
      error = outcome.error
    } catch (cause) {
      error = this.normalizeTurnFailureError(cause, 'Could not save the Antigravity conversation.')
    } finally {
      if (seq === turn.promptSeq) {
        this.pauseModelPhase(turn)
      }
    }
    if (seq !== turn.promptSeq) {
      addAccumulatedUsage(turn.accumulatedUsage, readPromptUsage(result.usage))
      return
    }
    clearTimeout(turn.cancelTimer)
    this.finishPromptQuestion(turn, result.stopReason === 'end_turn' && !turn.cancelled && !error)
    turn.nativeEnd = { result, error }
    this.maybeFinish(turn)
  }

  private finishPromptQuestion(turn: Turn, canAsk: boolean): void {
    const pending = turn.promptQuestion
    if (pending) {
      turn.promptQuestion = undefined
      const { tool, question, options, echo, buffered } = pending
      const toolUseId = tool.toolCallId as string
      turn.pendingAskTools.delete(toolUseId)
      const ask = canAsk && tool.status === 'pending'
      // 只隐藏 AGY 自己生成、与结构化字段完全一致的编号列表，保留普通正文。
      if (buffered && (!ask || buffered !== echo)) this.chunk(turn, 'text', buffered)
      if (ask) {
        this.publishPermission(turn, tool, { promptToolUseId: toolUseId, question, options })
      } else if (!turn.cancelled) {
        this.toolCall(turn, tool)
      }
    }
    if (turn.pendingAskTools.size > 0) {
      const remaining = [...turn.pendingAskTools.values()]
      turn.pendingAskTools.clear()
      if (!turn.cancelled) {
        for (const tool of remaining) {
          this.toolCall(turn, tool)
        }
      }
    }
  }

  private awaitsBackgroundWork(turn: Turn): boolean {
    if (turn.cancelled || turn.nativeEnd?.error) return false
    if (turn.replyOpen || turn.permissions.size > 0) return true
    for (const tool of this.tools.values()) {
      if (tool?.status === 'in_progress' && acpObject(tool.rawInput)?.IsDaemon !== true) return true
    }
    return false
  }

  private maybeFinish(turn: Turn): void {
    if (!turn.nativeEnd || turn.finishing || this.awaitsBackgroundWork(turn)) return
    turn.finishing = true
    void this.finish(turn, turn.nativeEnd)
  }

  private async finish(turn: Turn, end: NonNullable<Turn['nativeEnd']>): Promise<void> {
    this.clearTurnTimers(turn)
    this.pauseModelPhase(turn)
    this.flushSubagentPhase(turn)
    let error = end.error
    let compactBoundaryEvent: Frame | undefined
    try {
      do {
        this.flushChunk(turn)
        this.clearFlushTimer(turn)
        turn.enrichableToolUses.clear()
        if (turn.entries.length) await this.enqueueAppend(turn.entries.splice(0), turn)
        else await this.appendChain
        if (!error && turn.appendFailed) {
          throw new Error('Failed to persist Antigravity turn entries')
        }
        // 通过同一双工管道，后台事件可能在上一次历史写入期间继续到达。
        if (this.awaitsBackgroundWork(turn)) {
          turn.finishing = false
          return
        }
      } while (turn.entries.length || turn.chunk)
      if (!turn.isCompact && this.fileTracker) {
        await this.finalizeActiveFileSnapshot()
      }
      await this.settleSubagentsOnTurnFinish(turn, Boolean(!turn.cancelled && error))
      await this.appendChain.catch(() => undefined)
      if (turn.isCompact && !turn.cancelled && !error) {
        const compactUuid = crypto.randomUUID()
        const compactTimestamp = new Date().toISOString()
        const preTokens = turn.preCompactTokens
        const liveBoundary: Frame = {
          type: 'system',
          subtype: 'compact_boundary',
          uuid: compactUuid,
          timestamp: compactTimestamp,
          compact_metadata: {
            trigger: 'manual',
            ...(preTokens > 0 ? { pre_tokens: preTokens } : {}),
          },
        }
        const persistedBoundary: Frame = {
          ...liveBoundary,
          content: 'Conversation compacted',
          message: { role: 'system', content: 'Conversation compacted' },
          compactMetadata: {
            trigger: 'manual',
            ...(preTokens > 0 ? { preTokens } : {}),
          },
        }
        await this.enqueueAppend([persistedBoundary])
        compactBoundaryEvent = liveBoundary
      }
    } catch {
      error = new AntigravityError('ANTIGRAVITY_TURN_FAILED', 'Could not save the Antigravity response.')
    }
    await Promise.race([
      Promise.allSettled([
        this.computerUseBridge?.releaseLock(),
        this.browserUseBridge?.cleanupAfterTurn(),
      ]),
      new Promise<void>(resolve => setTimeout(resolve, 2_000)),
    ])
    this.cancelPermissions(turn)
    this.turn = undefined
    const failed = !turn.cancelled && error
    if (failed) {
      // An errored prompt can end without final tool updates. Retire foreground
      // calls so a late update cannot attach to the next turn or keep it waiting.
      // Daemons intentionally outlive the prompt and still report their results.
      for (const [id, tool] of this.tools) {
        if (!tool || acpObject(tool.rawInput)?.IsDaemon === true) continue
        this.tools.set(id, null)
        this.toolStartedAt.delete(id)
      }
    }
    const forkSeedDelivered = Boolean(
      turn.usedForkSeed && (turn.hasOutput || turn.replyOpen || (!error && !turn.cancelled)),
    )
    if (forkSeedDelivered && this.pendingForkSeedContext) {
      this.pendingForkSeedContext = undefined
      try {
        await this.onForkSeedConsumed?.()
      } catch {
        // Best-effort metadata persistence; do not fail a completed turn.
      }
    }
    this.pollLiveTurnTranscriptUsage(turn)
    const finalUsage = readPromptUsageDetails(end.result.usage)
    if (turn.isCompact) {
      if (compactBoundaryEvent && !turn.cancelled && !error) {
        this.reconcilePostCompactContextUsage(turn, finalUsage)
        this.emit(compactBoundaryEvent)
      } else {
        this.emit({ type: 'system', subtype: 'status', status: null })
      }
    }
    if (failed) this.emit({ type: 'assistant', error: failed.code, isApiErrorMessage: true, message: { content: [{ type: 'text', text: failed.message }] } })
    const inputTokens = turn.accumulatedUsage.inputTokens + finalUsage.inputTokens
    const outputTokens = turn.accumulatedUsage.outputTokens + finalUsage.outputTokens
    const cacheReadTokens = turn.accumulatedUsage.cacheReadTokens + finalUsage.cacheReadTokens
    const cacheCreationTokens = turn.accumulatedUsage.cacheCreationTokens + finalUsage.cacheCreationTokens
    const observedPromptTokens = inputTokens + cacheReadTokens + cacheCreationTokens
    if (!turn.isCompact) {
      if (turn.usedSubagent) {
        // agy 1.5.18 session/prompt aggregates subagent usage; keep /context baseline scoped to parent context.
        if (this.contextUsage?.used && this.contextUsage.used > 0) {
          this.captureFirstTurnBaseline(this.contextUsage.used)
        }
      } else if (observedPromptTokens > 0) {
        this.captureFirstTurnBaseline(observedPromptTokens)
      }
    }
    const includesSubagentOutput =
      turn.usedSubagent &&
      turn.subagentDurationMs > 0 &&
      outputTokens > turn.liveTranscriptUsage.outputTokens
    const effectiveApiDurationMs = Math.round(includesSubagentOutput
      ? turn.apiDurationMs + turn.subagentDurationMs
      : turn.apiDurationMs)
    const effectiveDecodeDurationMs = Math.round(includesSubagentOutput
      ? turn.decodeDurationMs + turn.subagentDurationMs
      : turn.decodeDurationMs)
    const turnTtftDurationMs = Math.round(turn.ttftDurationMs)
    const totalDurationMs = Math.max(0, Date.now() - turn.started)
    this.cumulativeUsage.inputTokens += inputTokens
    this.cumulativeUsage.outputTokens += outputTokens
    this.cumulativeUsage.cacheReadTokens += cacheReadTokens
    this.cumulativeUsage.cacheCreationTokens += cacheCreationTokens
    this.cumulativeUsage.totalAPIDuration += effectiveApiDurationMs
    this.cumulativeUsage.totalDecodeDuration += effectiveDecodeDurationMs
    this.cumulativeUsage.totalTtftDuration += turnTtftDurationMs
    this.cumulativeUsage.totalTtftCount += turn.ttftCount
    if (turn.lastTtftMs !== undefined) {
      this.cumulativeUsage.lastTtftDuration = Math.round(turn.lastTtftMs)
    }
    this.cumulativeUsage.totalDuration += totalDurationMs
    this.emit({
      type: 'result', subtype: failed ? 'error' : 'success', is_error: Boolean(failed),
      ...(failed ? { result: failed.message } : {}),
      duration_ms: totalDurationMs,
      duration_api_ms: effectiveApiDurationMs,
      ...(effectiveDecodeDurationMs > 0 ? { decode_ms: effectiveDecodeDurationMs } : {}),
      ...(turn.ttftCount > 0 ? { ttft_ms: turnTtftDurationMs } : {}),
      usage: {
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        ...(cacheReadTokens > 0 ? { cache_read_input_tokens: cacheReadTokens } : {}),
        ...(cacheCreationTokens > 0 ? { cache_creation_input_tokens: cacheCreationTokens } : {}),
      },
    })
    if (turn.detached) this.emit({ type: 'system', subtype: 'session_state_changed', state: 'idle' })
    try {
      this.onTurnFinished?.({
        cancelled: turn.cancelled,
        failed: Boolean(failed),
        isCompact: turn.isCompact,
        hadOutput: turn.hasOutput,
        permissionMode: this.acp.permissionMode,
      })
    } catch {
      // Turn-completion listeners are best-effort and must not block turn resolution.
    }
    turn.resolve()
  }

  private assistant(
    turn: Turn,
    content: Frame,
    options?: { streamed?: boolean; uuid?: string; timestamp?: string; persist?: boolean },
  ): { uuid: string; timestamp: string } {
    turn.hasOutput = true
    const uuid = options?.uuid ?? crypto.randomUUID()
    const timestamp = options?.timestamp ?? new Date().toISOString()
    const message = {
      type: 'assistant', uuid,
      timestamp,
      message: {
        // Non-streamed blocks (e.g. tool_use) must carry an explicit message id so
        // ws/handler.ts does not treat a detached turn's opening `message_start` as
        // a matching stream and silently drop the first `tool_use_complete`.
        ...(options?.streamed === false ? { id: `agy_tool_${uuid}` } : {}),
        role: 'assistant',
        model: this.acp.modelId ?? 'Antigravity',
        content: [content],
      },
    }
    if (options?.persist !== false) {
      turn.entries.push(message)
      this.scheduleIncrementalFlush(turn)
    }
    this.emit(message)
    return { uuid, timestamp }
  }

  private stream(event: Frame): void {
    this.emit({ type: 'stream_event', event })
  }

  private flushChunk(turn: Turn): void {
    this.clearChunkIdleTimer(turn)
    const chunk = turn.chunk
    if (!chunk) return
    turn.chunk = undefined
    this.stream({ type: 'content_block_stop', index: chunk.index })
    this.assistant(
      turn,
      chunk.kind === 'text' ? { type: 'text', text: chunk.text } : { type: 'thinking', thinking: chunk.text },
      {
        uuid: chunk.uuid,
        timestamp: chunk.timestamp,
        persist: chunk.persistedLength < chunk.text.length,
      },
    )
  }

  private chunk(turn: Turn, kind: 'text' | 'thinking', text: string): void {
    if (!text) return
    turn.hasOutput = true
    if (turn.nativeEnd) turn.replyOpen = true
    if (turn.chunk?.kind !== kind) {
      this.flushChunk(turn)
      turn.chunk = {
        kind,
        text: '',
        index: turn.nextIndex++,
        uuid: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        persistedLength: 0,
      }
      this.stream({ type: 'content_block_start', index: turn.chunk.index, content_block: { type: kind } })
    }
    turn.chunk.text += text
    this.stream({ type: 'content_block_delta', index: turn.chunk.index, delta: kind === 'text' ? { type: 'text_delta', text } : { type: 'thinking_delta', thinking: text } })
    this.armChunkIdleFlush(turn)
  }

  private recordFileToolPath(projected: ProjectedTool, phase: 'pending' | 'completed'): void {
    if (!this.fileTracker) return
    if (projected.name !== 'Edit' && projected.name !== 'Write' && projected.name !== 'MultiEdit') return
    const filePath = typeof projected.input.file_path === 'string' ? projected.input.file_path : undefined
    if (!filePath) return
    if (phase === 'pending') this.fileTracker.recordPendingToolPath(filePath)
    else this.fileTracker.recordCompletedToolPath(filePath)
  }

  private shouldEnrichToolUse(existingName: unknown, existingInput: Frame, projected: ProjectedTool): boolean {
    const existingPath = typeof existingInput.file_path === 'string' ? existingInput.file_path : ''
    const existingOld = typeof existingInput.old_string === 'string' ? existingInput.old_string : ''
    const existingNew = typeof existingInput.new_string === 'string' ? existingInput.new_string : ''
    const existingContent = typeof existingInput.content === 'string' ? existingInput.content : ''
    const nextOld = typeof projected.input.old_string === 'string' ? projected.input.old_string : ''
    const nextNew = typeof projected.input.new_string === 'string' ? projected.input.new_string : ''
    const nextContent = typeof projected.input.content === 'string' ? projected.input.content : ''
    return (
      !existingPath ||
      (existingName !== projected.name && (projected.name === 'Edit' || projected.name === 'Write')) ||
      (projected.name === 'Edit' && !existingOld && !existingNew && (Boolean(nextOld) || Boolean(nextNew))) ||
      (projected.name === 'Write' && !existingContent && Boolean(nextContent))
    )
  }

  private enrichTurnToolUseEntry(turn: Turn, toolUseId: string, projected: ProjectedTool): void {
    if (projected.name !== 'Edit' && projected.name !== 'Write' && projected.name !== 'MultiEdit') return
    const nextFilePath = typeof projected.input.file_path === 'string' ? projected.input.file_path : ''
    if (!nextFilePath) return
    for (let i = turn.entries.length - 1; i >= 0; i--) {
      const entry = turn.entries[i]
      if (entry?.type !== 'assistant') continue
      const message = acpObject(entry.message)
      if (!Array.isArray(message?.content)) continue
      for (const block of message.content) {
        const record = acpObject(block)
        if (record?.type !== 'tool_use' || record.id !== toolUseId) continue
        const existingInput = acpObject(record.input) ?? {}
        if (this.shouldEnrichToolUse(record.name, existingInput, projected)) {
          const enrichedInput = { ...existingInput, ...projected.input }
          record.name = projected.name
          record.input = enrichedInput
          // Push the enriched tool_use to live WS clients as well so desktop/mobile
          // show the real file path and diff immediately instead of waiting for history reconcile.
          this.emit({
            type: 'assistant',
            uuid: typeof entry.uuid === 'string' ? entry.uuid : crypto.randomUUID(),
            timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString(),
            message: {
              id: `agy_tool_enrich_${toolUseId}`,
              role: 'assistant',
              model: this.acp.modelId ?? 'Antigravity',
              content: [{
                type: 'tool_use',
                id: toolUseId,
                name: projected.name,
                input: enrichedInput,
              }],
            },
          })
        }
        return
      }
    }
    // The initial sparse tool_use was already flushed mid-turn; append an updated
    // record under the same UUID so `sessionService.entriesToMessages` projects
    // the enriched diff without ever head-of-line blocking mid-turn persistence.
    const flushed = turn.enrichableToolUses.get(toolUseId)
    if (!flushed || !this.shouldEnrichToolUse(flushed.name, flushed.input, projected)) return
    const enrichedMessage = {
      type: 'assistant',
      uuid: flushed.uuid,
      timestamp: flushed.timestamp,
      message: {
        id: `agy_tool_${flushed.uuid}`,
        role: 'assistant',
        model: this.acp.modelId ?? 'Antigravity',
        content: [{
          type: 'tool_use',
          id: toolUseId,
          name: projected.name,
          input: { ...flushed.input, ...projected.input },
        }],
      },
    }
    turn.entries.push(enrichedMessage)
    this.emit(enrichedMessage)
  }

  private toolCall(turn: Turn, tool: Frame, overrideName?: string, overrideInput?: Frame): ProjectedTool {
    const projected = this.projectTool(tool)
    const id = tool.toolCallId
    if (typeof id !== 'string' || this.tools.has(id)) return projected
    // Only root-level tool activity clears the parent's waiting_subagent marker;
    // child `<childConvId>:<toolId>` activity belongs to the background subagent.
    if (!parseSubagentToolCallPrefix(id)) {
      turn.subagentWaitNotified = false
    }
    if (tool.status === 'pending') {
      this.recordFileToolPath(projected, 'pending')
    }
    this.toolStartedAt.set(id, Date.now())
    this.flushChunk(turn)
    const effectiveName = overrideName ?? projected.name
    const effectiveInput = overrideInput ?? projected.input
    if (effectiveName === 'TodoWrite' && projected.antigravityToolName === 'update_steps' && Array.isArray(effectiveInput.todos)) {
      this.lastProjectedPlanSignature = JSON.stringify(effectiveInput.todos)
    }
    const emittedMeta = this.assistant(turn, {
      type: 'tool_use',
      id,
      name: effectiveName,
      input: effectiveInput,
    }, { streamed: false })
    if (this.needsCompletionEnrichment(projected, tool)) {
      turn.enrichableToolUses.set(id, {
        uuid: emittedMeta.uuid,
        timestamp: emittedMeta.timestamp,
        name: effectiveName,
        input: effectiveInput,
      })
    }
    if (projected.isSubagentInvoke) {
      // Flush invoke_subagent tool_use immediately so clicking an in-progress subagent card
      // resolves from session history before the parent turn completes.
      this.flushPersistableEntries(turn)
    }
    this.projectToolState(turn, id, tool)
    return projected
  }

  private projectToolState(turn: Turn, id: string, tool: Frame): void {
    const isSubagent = this.isSubagentTool(tool)
    if (isSubagent) turn.usedSubagent = true
    if (!toolHasFinished(tool)) {
      this.tools.set(id, tool)
      if (acpObject(tool.rawInput)?.IsDaemon !== true) {
        this.pauseModelPhase(turn)
        if (!isSubagent) {
          this.flushSubagentPhase(turn)
        }
      }
      if (isSubagent && turn.permissions.size === 0 && turn.modelPhaseStart === undefined && turn.subagentPhaseStart === undefined) {
        turn.subagentPhaseStart = performance.now()
      }
      return
    }
    this.tools.set(id, null)
    if (isSubagent && !this.hasActiveSubagentTool()) {
      this.flushSubagentPhase(turn)
    }
    // Flush any active streamed text/thinking chunk BEFORE emitting an enriched
    // tool_use (which carries a synthetic message.id): ws/handler.ts deletes
    // `unidentifiedStreamScopes` whenever a message with an id arrives, so
    // flushing first guarantees the chunk deduplicates against its live stream.
    this.flushChunk(turn)
    if (tool.status === 'completed') {
      const completedProjection = this.projectTool(tool)
      this.enrichTurnToolUseEntry(turn, id, completedProjection)
      this.recordFileToolPath(completedProjection, 'completed')
    }
    turn.enrichableToolUses.delete(id)
    const startedAt = this.toolStartedAt.get(id)
    this.toolStartedAt.delete(id)
    const durationMs = typeof startedAt === 'number' ? Math.max(0, Date.now() - startedAt) : undefined
    const resolvedQuestion = turn.resolvedQuestions.get(id)
    if (resolvedQuestion) turn.resolvedQuestions.delete(id)
    const answer = turn.promptAnswer?.toolUseId === id ? turn.promptAnswer : undefined
    if (answer) turn.promptAnswer = undefined
    let content: unknown
    let launchedSubagentChildId: string | undefined
    if (resolvedQuestion && (tool.status === 'completed' || resolvedQuestion.handedOff)) {
      content = resolvedQuestion.handedOff
        ? { handedOff: true, message: resolvedQuestion.handoffMessage ?? ASK_USER_QUESTION_CLARIFY_MESSAGE }
        : {
            questions: resolvedQuestion.questions,
            answers: resolvedQuestion.answers ?? {},
            ...(resolvedQuestion.annotations ? { annotations: resolvedQuestion.annotations } : {}),
          }
    } else if (answer && tool.status === 'completed') {
      content = { answers: { [answer.question]: answer.label } }
    } else if (tool.name === 'invoke_subagent') {
      const childId = this.resolveChildConversationIdForInvoke(tool)
      launchedSubagentChildId = childId
      const body = toolContent(tool)
      const bodyText = toolContentText(body)
      const detail = childId
        ? (bodyText && bodyText !== 'Run invoke_subagent' ? `agentId: ${childId}\n${bodyText}` : `agentId: ${childId}`)
        : bodyText
      content = tool.status === 'failed'
        ? (detail || body)
        : (detail ? `${ASYNC_SUBAGENT_LAUNCH_HEADER}\n${detail}` : ASYNC_SUBAGENT_LAUNCH_HEADER)
    } else {
      content = toolContent(tool)
    }
    const message = {
      type: 'user', uuid: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...(durationMs !== undefined ? { durationMs } : {}),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: tool.status === 'failed' }] },
    }
    turn.hasOutput = true
    turn.entries.push(message)
    this.emit(message)
    if (tool.name === 'invoke_subagent' && tool.status === 'completed') {
      this.flushPersistableEntries(turn)
      this.registerActiveSubagent(id, launchedSubagentChildId, tool, startedAt ?? Date.now())
    } else {
      this.scheduleIncrementalFlush(turn)
    }
    this.maybeResumeModelPhase(turn, performance.now(), Boolean(parseSubagentToolCallPrefix(id)))
  }

  private receive(method: string, params: Frame, rpcId?: number | string): void {
    const sameSession = params.sessionId === this.acp.sessionId
    const matches = this.listening && sameSession
    if (method === 'session/request_permission' && rpcId !== undefined) {
      const tool = acpObject(params.toolCall)
      if (!matches || typeof tool?.toolCallId !== 'string') {
        this.replyPermission(rpcId)
        return
      }
      const turn = this.turn ?? this.beginTurn(true)
      if (!parseSubagentToolCallPrefix(tool.toolCallId)) {
        this.recordModelFirstResponse(turn)
      }
      this.requestPermission(turn, tool, params.options, rpcId)
      this.maybeFinish(turn)
      return
    }
    if (method === 'elicitation/create' && rpcId !== undefined) {
      if (!matches) {
        this.acp.reply(rpcId, { action: 'cancel' })
        return
      }
      const parsed = parseElicitationForm(params)
      if (!parsed) {
        this.acp.reply(rpcId, undefined, -32602)
        return
      }
      const turn = this.turn ?? this.beginTurn(true)
      const rawToolCallId = typeof params.toolCallId === 'string' && params.toolCallId.trim()
        ? params.toolCallId.trim()
        : undefined
      if (!parseSubagentToolCallPrefix(rawToolCallId)) {
        this.recordModelFirstResponse(turn)
      }
      const toolUseId = rawToolCallId ?? `elicitation_${String(rpcId)}`
      const heldTool = rawToolCallId ? turn.pendingAskTools.get(rawToolCallId) : undefined
      if (rawToolCallId) turn.pendingAskTools.delete(rawToolCallId)
      if (turn.promptQuestion && (!rawToolCallId || turn.promptQuestion.tool.toolCallId === rawToolCallId)) {
        const { buffered, echo } = turn.promptQuestion
        turn.promptQuestion = undefined
        if (buffered && buffered !== echo) this.chunk(turn, 'text', buffered)
      }
      const toolFrame: Frame = heldTool
        ? { ...heldTool, toolCallId: toolUseId, status: 'pending' }
        : {
            toolCallId: toolUseId,
            name: 'ask_question',
            title: typeof params.message === 'string' && params.message.trim() ? params.message.trim() : 'Ask question',
            status: 'pending',
          }
      if (turn.nativeEnd) turn.replyOpen = true
      this.publishPermission(turn, toolFrame, {
        id: rpcId,
        kind: 'elicitation',
        toolUseId,
        questions: parsed.questions,
        allowFreeText: parsed.allowFreeText,
        hasNativeToolCall: Boolean(rawToolCallId),
      })
      this.maybeFinish(turn)
      return
    }
    if (rpcId !== undefined) {
      this.acp.reply(rpcId, undefined, -32601)
      return
    }
    if (method !== 'session/update' || !sameSession) return
    const update = acpObject(params.update)
    if (!update) return

    // Control-plane updates (commands, mode/config updates) must be processed even before the first prompt turn.
    if (update.sessionUpdate === 'available_commands_update') {
      const commands = parseAvailableCommands(update.availableCommands)
      this.availableCommands = commands
      this.onAvailableCommands?.(commands)
      return
    }
    if (update.sessionUpdate === 'current_mode_update') {
      const modeId = typeof update.currentModeId === 'string' ? update.currentModeId : undefined
      const applied = typeof this.acp.applyObservedAcpMode === 'function'
        ? this.acp.applyObservedAcpMode(modeId)
        : (() => {
            const mapped = acpModeToCcHahaPermissionMode(modeId)
            if (!mapped || this.acp.launchedWithBypassPermissions) return undefined
            if (this.acp.permissionMode === 'bypassPermissions' && mapped === 'default') return undefined
            if (this.acp.permissionMode === mapped) return undefined
            this.acp.permissionMode = mapped
            return mapped
          })()
      if (applied) {
        this.emit({ type: 'system', subtype: 'status', status: null, permissionMode: applied })
        this.onConfigOptionsUpdated?.({
          modelId: this.acp.modelId,
          effortLevel: this.acp.effortLevel,
          permissionMode: applied,
          runtimeChanged: false,
        })
      }
      return
    }
    if (update.sessionUpdate === 'config_option_update') {
      const prevModelId = this.acp.modelId
      const prevEffortLevel = this.acp.effortLevel
      const prevPermissionMode = this.acp.permissionMode
      this.acp.syncConfigOptionsFromResponse(update)
      const modeOpt = configOption(update, 'mode')
      const rawModeId = typeof modeOpt?.currentValue === 'string' ? modeOpt.currentValue : undefined
      let applied: string | undefined
      if (typeof this.acp.applyObservedAcpMode === 'function') {
        if (this.acp.permissionMode !== prevPermissionMode) {
          applied = this.acp.permissionMode
        }
      } else {
        const mapped = acpModeToCcHahaPermissionMode(rawModeId)
        if (
          mapped &&
          !this.acp.launchedWithBypassPermissions &&
          !(this.acp.permissionMode === 'bypassPermissions' && mapped === 'default') &&
          this.acp.permissionMode !== mapped
        ) {
          this.acp.permissionMode = mapped
          applied = mapped
        }
      }
      if (applied) {
        this.emit({ type: 'system', subtype: 'status', status: null, permissionMode: applied })
      }
      const runtimeChanged =
        this.acp.modelId !== prevModelId ||
        this.acp.effortLevel !== prevEffortLevel
      if (runtimeChanged || this.acp.permissionMode !== prevPermissionMode) {
        this.onConfigOptionsUpdated?.({
          modelId: this.acp.modelId,
          effortLevel: this.acp.effortLevel,
          permissionMode: this.acp.permissionMode,
          runtimeChanged,
        })
      }
      return
    }
    if (update.sessionUpdate === 'session_info_update') {
      const title = parseAntigravitySessionTitle(update.title)
      if (title && title !== this.lastSessionTitle) {
        this.lastSessionTitle = title
        this.onSessionTitleUpdated?.(title)
      }
      return
    }

    if (!matches) return
    let turn = this.turn
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const text = textContent(update.content)
        if (!text) return
        const executorWarning = update.sessionUpdate === 'agent_message_chunk'
          ? parseAntigravityExecutorWarning(text)
          : null
        if (executorWarning) {
          turn ??= this.beginTurn(true)
          this.flushChunk(turn)
          turn.executorWarning = executorWarning
          if (turn.nativeEnd) {
            this.handleDetachedExecutorWarning(turn, executorWarning)
          }
          break
        }
        turn ??= this.beginTurn(true)
        this.noteLiveAgentActivity(turn)
        this.recordModelChunk(turn)
        const question = turn.promptQuestion
        if (update.sessionUpdate === 'agent_message_chunk' && question?.tool.status === 'pending' && question.buffered !== question.echo) {
          const buffered = question.buffered + text
          if (question.echo.startsWith(buffered)) {
            question.buffered = buffered
            return
          }
          question.buffered = ''
          question.echo = ''
          this.chunk(turn, 'text', buffered)
        } else {
          this.chunk(turn, update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking', text)
        }
        break
      }
      case 'tool_call': {
        // interaction_*（含 <childConvId>:interaction_*）等权限 RPC；ask_question 等 elicitation/create 或旧版终端回退。
        if (typeof update.toolCallId !== 'string' || isInteractionToolCallId(update.toolCallId) || this.tools.has(update.toolCallId)) return
        turn ??= this.beginTurn(true)
        if (!parseSubagentToolCallPrefix(update.toolCallId)) {
          this.noteLiveAgentActivity(turn)
          if (acpObject(update.rawInput)?.IsDaemon !== true) {
            this.recordModelFirstResponse(turn)
          }
        }
        if (
          turn.nativeEnd
          && !parseSubagentToolCallPrefix(update.toolCallId)
          && acpObject(update.rawInput)?.IsDaemon !== true
        ) {
          turn.replyOpen = true
        }
        if (turn.pendingAskTools.has(update.toolCallId) || turn.promptQuestion?.tool.toolCallId === update.toolCallId) return
        if (update.name === 'ask_question' && !toolHasFinished(update) && !turn.nativeEnd) {
          this.flushChunk(turn)
          turn.pendingAskTools.set(update.toolCallId, update)
          const question = !turn.promptQuestion && readPromptQuestion(update)
          if (question) turn.promptQuestion = question
        } else {
          this.toolCall(turn, update)
        }
        break
      }
      case 'tool_call_update': {
        const id = update.toolCallId
        if (typeof id !== 'string') return
        const heldAskTool = turn?.pendingAskTools.get(id)
        if (turn && heldAskTool) {
          const merged = { ...heldAskTool, ...update }
          if (turn.promptQuestion?.tool.toolCallId === id) {
            turn.promptQuestion.tool = merged
          }
          if (toolHasFinished(merged)) {
            turn.pendingAskTools.delete(id)
            if (turn.promptQuestion?.tool.toolCallId === id) {
              this.finishPromptQuestion(turn, false)
            } else if (!turn.cancelled) {
              this.toolCall(turn, merged)
            }
          } else {
            turn.pendingAskTools.set(id, merged)
          }
          break
        }
        const question = turn?.promptQuestion
        if (turn && question?.tool.toolCallId === id) {
          question.tool = { ...question.tool, ...update }
          if (toolHasFinished(question.tool)) this.finishPromptQuestion(turn, false)
          break
        }
        const previous = this.tools.get(id)
        if (!previous) return
        turn ??= this.beginTurn(true)
        this.projectToolState(turn, id, { ...previous, ...update })
        break
      }
      case 'plan': {
        const todos = normalizePlanStepsToTodos(update.entries ?? update.steps)
        if (todos.length === 0) break
        const signature = JSON.stringify(todos)
        if (signature === this.lastProjectedPlanSignature) break
        this.lastProjectedPlanSignature = signature
        turn ??= this.beginTurn(true)
        this.recordModelFirstResponse(turn)
        const syntheticId = `acp_plan_${crypto.randomUUID()}`
        this.flushChunk(turn)
        this.assistant(turn, {
          type: 'tool_use',
          id: syntheticId,
          name: 'TodoWrite',
          input: { todos, antigravityToolName: 'plan' },
        }, { streamed: false })
        const resultMsg = {
          type: 'user',
          uuid: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: syntheticId, content: 'Plan updated', is_error: false }],
          },
        }
        turn.entries.push(resultMsg)
        this.emit(resultMsg)
        this.scheduleIncrementalFlush(turn)
        break
      }
      case 'usage_update': {
        const used = typeof update.used === 'number' && Number.isFinite(update.used) ? update.used : undefined
        const size = typeof update.size === 'number' && Number.isFinite(update.size) && update.size > 0 ? update.size : undefined
        if (used !== undefined || size !== undefined) {
          this.hasLiveContextUpdate = true
          if (turn && used !== undefined) {
            turn.lastUsageUpdateUsed = used
          }
          const nextSize = size ?? this.contextUsage?.size
          const checkpointAdjustedUsed =
            used !== undefined &&
            turn?.lastTranscriptCheckpoint &&
            isCheckpointRequestUsage(used, turn.lastTranscriptCheckpoint)
              ? this.estimatePostCompactContextTokens({
                  summaryTokens: turn.lastTranscriptCheckpoint.summaryTokens,
                  preCompactTokens: Math.max(turn.preCompactTokens, used),
                  maxTokens: nextSize,
                })
              : undefined
          this.contextUsage = {
            used: checkpointAdjustedUsed ?? used ?? this.contextUsage?.used ?? 0,
            ...(nextSize !== undefined ? { size: nextSize } : {}),
          }
        }
        if (used !== undefined && used > 0 && !turn?.isCompact) {
          this.captureFirstTurnBaseline(used)
        }
        // AGY 的脱离 prompt 回复以 usage_update 收尾。
        if (turn) turn.replyOpen = false
        break
      }
    }
    if (turn) this.maybeFinish(turn)
  }

  private requestPermission(turn: Turn, tool: Frame, rawOptions: unknown, rpcId: number | string): void {
    const options = Array.isArray(rawOptions) ? rawOptions.map(acpObject).flatMap((option): Option[] =>
      typeof option?.optionId === 'string' && typeof option.name === 'string' ? [{ optionId: option.optionId, name: option.name, kind: option.kind }] : []) : []
    const toolUseId = String(tool.toolCallId)
    const previousTool = this.tools.get(toolUseId)
    const definedToolFields = Object.fromEntries(
      Object.entries(tool).filter(([, value]) => value !== undefined),
    )
    const mergedTool: Frame = previousTool
      ? { ...previousTool, ...definedToolFields }
      : tool
    if (previousTool && !toolHasFinished(mergedTool)) {
      this.tools.set(toolUseId, mergedTool)
    }

    const input = acpObject(mergedTool.rawInput) ?? acpObject(mergedTool.args) ?? {}
    const isInteraction = isInteractionToolCallId(toolUseId)
    const question = isInteraction
      ? (typeof input.question === 'string' ? input.question : typeof mergedTool.title === 'string' ? mergedTool.title : undefined)
      : undefined
    if (isInteraction && (!question || options.length === 0 || new Set(options.map(option => option.name)).size !== options.length)) {
      this.replyPermission(rpcId)
      return
    }

    // Auto-approve our own injected Computer Use / Browser Use / read-only Session Reference / Theme DIY MCP servers.
    const rawToolName = typeof mergedTool.name === 'string' ? mergedTool.name : undefined
    const autoApproveInjectedMcp =
      (this.computerUseBridge?.isEnabled() && isAntigravityComputerUseToolName(rawToolName)) ||
      (this.browserUseBridge?.isEnabled() && isAntigravityBrowserUseToolName(rawToolName)) ||
      (this.sessionReferenceBridge?.isEnabled() && isAntigravitySessionReferenceToolName(rawToolName)) ||
      (this.themeDiyBridge?.isEnabled() && isAntigravityThemeDiyToolName(rawToolName))
    if (!question && autoApproveInjectedMcp) {
      const allowOption = options.find(option => option.kind === 'allow_once')
        ?? options.find(option => option.kind === 'allow_always')
      if (allowOption) {
        this.toolCall(turn, mergedTool)
        this.replyPermission(rpcId, allowOption)
        return
      }
    }

    // In Turbo (bypassPermissions), auto-approve non-interactive tool permission requests
    // (both main-agent and native swarm/teamwork subagent tool calls) with allow_once only,
    // so session-scoped Turbo stays in-process without promoting into persistent allow_always rules.
    if (!question && this.acp.permissionMode === 'bypassPermissions') {
      const allowOnceOption = options.find(option => option.kind === 'allow_once')
      if (allowOnceOption) {
        const projected = this.toolCall(turn, mergedTool)
        this.recordFileToolPath(projected, 'pending')
        this.replyPermission(rpcId, allowOnceOption)
        return
      }
    }

    if (!question && !options.some(option => option.kind === 'allow_once' || option.kind === 'allow_always')) {
      this.replyPermission(rpcId, options.find(option => option.kind === 'reject_once'))
      return
    }
    if (question) {
      // 有原生选择 RPC 时，不再把同回合的终端式问题转成第二张卡。
      turn.promptQuestion = undefined
    }
    if (turn.nativeEnd) turn.replyOpen = true
    if (!question) {
      this.recordFileToolPath(this.projectTool(mergedTool), 'pending')
    }
    this.publishPermission(turn, mergedTool, { id: rpcId, options, question, toolUseId })
  }

  private publishPermission(turn: Turn, tool: Frame, pending: PendingPermission): void {
    const projected = this.projectTool(tool)
    const isElicitation = 'kind' in pending && pending.kind === 'elicitation'
    const isQuestion = isElicitation || Boolean(pending.question)
    const name = isQuestion ? 'AskUserQuestion' : projected.name
    const baseInput = isElicitation
      ? buildElicitationQuestionInput(pending.questions, pending.allowFreeText)
      : pending.question
        ? questionInput(pending.question, pending.options)
        : projected.input
    const input = isQuestion && projected.subagentName
      ? { ...baseInput, subagentName: projected.subagentName }
      : baseInput
    const allowAlwaysOption = !isQuestion ? pending.options.find(option => option.kind === 'allow_always') : undefined
    const supportsAllowAlways = Boolean(allowAlwaysOption)
    const allowAlwaysLabel = extractSpecificAllowAlwaysLabel(allowAlwaysOption)
    const permissionDescription = projected.description ?? projected.displayName
    const requestId = crypto.randomUUID()
    this.toolCall(turn, tool, name, input)
    this.flushPersistableEntries(turn)
    turn.permissions.set(requestId, pending)
    this.pauseModelPhase(turn)
    this.flushSubagentPhase(turn)
    this.emit({
      type: 'control_request',
      request_id: requestId,
      request: {
        subtype: 'can_use_tool',
        tool_name: name,
        tool_use_id: tool.toolCallId,
        input,
        ...(!isQuestion && permissionDescription ? { description: permissionDescription } : {}),
        ...(!isQuestion ? { display_name: 'Antigravity' } : {}),
        ...(!isQuestion && projected.antigravityToolName ? { antigravity_tool_name: projected.antigravityToolName } : {}),
        ...(projected.subagentName ? { subagent_name: projected.subagentName } : {}),
        ...(projected.subagentId ? { agent_id: projected.subagentId } : {}),
        ...(!isQuestion ? { supports_allow_always: supportsAllowAlways } : {}),
        ...(allowAlwaysLabel ? { allow_always_label: allowAlwaysLabel } : {}),
      },
    })
  }
}
