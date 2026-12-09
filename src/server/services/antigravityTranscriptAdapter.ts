/**
 * AntigravityTranscriptAdapter — Read-only parser for Antigravity CLI transcripts
 * and subagent registries persisted under `<appDataDir>/brain/<conversationId>/`.
 *
 * Strictly read-only: NEVER writes to or mutates `~/.gemini/antigravity-cli/`
 * or `~/.gemini/antigravity/`.
 */

import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { MessageEntry, MessageUsage } from './sessionService.js'

export const ANTIGRAVITY_PROVIDER_ID = 'antigravity-acp'

const DEFAULT_MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024 // 16 MiB safety bound
const SAFE_CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{1,256}$/

export type AntigravityAdapterOptions = {
  appDataDir?: string
  maxBytes?: number
  signal?: AbortSignal
}

export type AntigravityTranscriptUsage = {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  totalTokens?: number
}

export type AntigravityTranscriptStepUsage = {
  model?: string
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}

export type AntigravityTranscriptCheckpointInfo = {
  stepIndex?: number
  summaryTokens: number
  requestTotalTokens: number
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}

export type AntigravityTranscriptUsageSummary = {
  latestStep: AntigravityTranscriptStepUsage
  /** Present when the latest completed context step is a CHECKPOINT with no subsequent PLANNER_RESPONSE yet. */
  trailingCheckpoint?: AntigravityTranscriptCheckpointInfo
  /** Estimated system/tool baseline tokens from the initial PLANNER_RESPONSE when the transcript head was scanned. */
  firstTurnBaselineTokens?: number
  totals: {
    inputTokens: number
    outputTokens: number
    cacheReadInputTokens: number
    cacheCreationInputTokens: number
    totalDuration: number
  }
  truncated: boolean
}

export type AntigravityTranscriptStatus = 'running' | 'completed' | 'failed' | 'unknown'

export type AntigravityTranscriptResult = {
  conversationId: string
  filePath: string
  exists: boolean
  messages: MessageEntry[]
  usage?: AntigravityTranscriptUsage
  model?: string
  effort?: string
  status: AntigravityTranscriptStatus
  lastStepIsToolError?: boolean
  finalResult?: string
  toolUses?: number
  lastToolName?: string
  updatedAt?: string
  truncated: boolean
  historyComplete: boolean
  skippedLines: number
  fileSize: number
  ctimeMs: number
}

export type AntigravitySubagentRecord = {
  conversationId: string
  typeName?: string
  role?: string
  state?: string
  spawnStepIndex?: number
  workspaceUris: string[]
}

export type AntigravityParentSpawnRef = {
  conversationId: string
  role?: string
  typeName?: string
  prompt?: string
  stepIndex: number
  logAbsoluteUri?: string
}

type RawToolCall = {
  id?: unknown
  call_id?: unknown
  name?: unknown
  args?: unknown
  arguments?: unknown
}

type RawTranscriptStep = {
  step_index?: unknown
  source?: unknown
  type?: unknown
  status?: unknown
  created_at?: unknown
  updated_at?: unknown
  content?: unknown
  thinking?: unknown
  thought?: unknown
  model?: unknown
  input_tokens?: unknown
  cache_read_tokens?: unknown
  cache_read_input_tokens?: unknown
  cache_creation_tokens?: unknown
  cache_creation_input_tokens?: unknown
  output_tokens?: unknown
  tool_calls?: unknown
  error?: unknown
}

export function resolveAntigravityAppDataDir(override?: string): string {
  // Never inherit host Antigravity App/IDE's `ANTIGRAVITY_APP_DATA_DIR` (`~/.gemini/antigravity`):
  // `agy acp` is spawned with a stripped env and always persists to `~/.gemini/antigravity-cli`.
  const configured = override?.trim()
    || process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR?.trim()
  if (configured) return path.resolve(configured)
  const userHome =
    (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME)?.trim() ||
    process.env.HOME?.trim() ||
    os.homedir()
  return path.join(userHome, '.gemini', 'antigravity-cli')
}

export function isSafeAntigravityId(value: unknown): value is string {
  return typeof value === 'string' && SAFE_CONVERSATION_ID_RE.test(value)
}

export function antigravityBrainDir(
  conversationId: string,
  appDataDir?: string,
): string | null {
  if (!isSafeAntigravityId(conversationId)) return null
  return path.join(resolveAntigravityAppDataDir(appDataDir), 'brain', conversationId)
}

export function antigravityTranscriptPath(
  conversationId: string,
  appDataDir?: string,
): string | null {
  const brainDir = antigravityBrainDir(conversationId, appDataDir)
  if (!brainDir) return null
  return path.join(brainDir, '.system_generated', 'logs', 'transcript.jsonl')
}

export function antigravityFullTranscriptPath(
  conversationId: string,
  appDataDir?: string,
): string | null {
  const brainDir = antigravityBrainDir(conversationId, appDataDir)
  if (!brainDir) return null
  return path.join(brainDir, '.system_generated', 'logs', 'transcript_full.jsonl')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function normalizeAntigravityTimestamp(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const trimmed = value.trim()
  // Handle "YYYY-MM-DD HH:MM:SS" (seen in board.jsonl) as well as ISO-8601
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)
    ? trimmed.replace(' ', 'T')
    : trimmed
  const parsed = Date.parse(normalized)
  if (!Number.isFinite(parsed)) return undefined
  return new Date(parsed).toISOString()
}

export function parseAntigravityModelEffort(model: string | undefined): string | undefined {
  if (!model) return undefined
  const match = model.match(/-(xhigh|high|medium|low)$/i)
  return match?.[1]?.toLowerCase()
}

const TRUNCATED_ANTIGRAVITY_JSON_STRING_RE = /^"([\s\S]*?)(\r?\n?<truncated \d+ bytes>)\s*$/
const ANTIGRAVITY_TRUNCATION_MARKER_RE = /\r?\n?<truncated \d+ bytes>\s*$/

export function isTruncatedAntigravityJsonString(value: string): boolean {
  return TRUNCATED_ANTIGRAVITY_JSON_STRING_RE.test(value)
}

export function hasAntigravityTruncationMarker(value: string): boolean {
  return ANTIGRAVITY_TRUNCATION_MARKER_RE.test(value)
}

function trimIncompleteTrailingJsonEscape(prefix: string): string {
  let trimmed = prefix
  // Drop an incomplete `\u`, `\uX`, `\uXX`, `\uXXX` escape at the cut boundary
  // when preceded by an even number of backslashes (so the `\u` is unescaped).
  const incompleteUnicode = trimmed.match(/(\\*)(?:\\u[0-9a-fA-F]{0,3})$/)
  if (incompleteUnicode && (incompleteUnicode[1]!.length % 2 === 0)) {
    trimmed = trimmed.slice(0, trimmed.length - (incompleteUnicode[0].length - incompleteUnicode[1]!.length))
  }
  // Drop a dangling odd trailing backslash left at the cut boundary.
  const trailingSlashes = trimmed.match(/\\+$/)
  if (trailingSlashes && (trailingSlashes[0].length % 2 === 1)) {
    trimmed = trimmed.slice(0, -1)
  }
  return trimmed
}

function unescapePartialJsonString(raw: string): string {
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch !== '\\' || i + 1 >= raw.length) {
      out += ch
      continue
    }
    const next = raw[i + 1]!
    switch (next) {
      case 'n': out += '\n'; i += 1; break
      case 'r': out += '\r'; i += 1; break
      case 't': out += '\t'; i += 1; break
      case 'b': out += '\b'; i += 1; break
      case 'f': out += '\f'; i += 1; break
      case '"': out += '"'; i += 1; break
      case '\\': out += '\\'; i += 1; break
      case '/': out += '/'; i += 1; break
      case 'u': {
        const hex = raw.slice(i + 2, i + 6)
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16))
          i += 5
        } else {
          i = raw.length
        }
        break
      }
      default:
        out += next
        i += 1
        break
    }
  }
  return out
}

/**
 * Antigravity compact `transcript.jsonl` truncates long JSON-encoded string
 * args by slicing mid-string (dropping the closing `"`) and appending
 * `\n<truncated N bytes>`. When `transcript_full.jsonl` is unavailable (or when
 * reading a previously persisted truncated notification), recover the decoded
 * Markdown/text instead of leaking raw `"..."` and literal `\n` escapes.
 */
export function repairTruncatedAntigravityJsonString(value: string): string | null {
  const match = value.match(TRUNCATED_ANTIGRAVITY_JSON_STRING_RE)
  if (!match) return null
  const safePrefix = trimIncompleteTrailingJsonEscape(match[1] ?? '')
  const marker = match[2]!.trim()
  let decoded: string
  try {
    const parsed = JSON.parse(`"${safePrefix}"`)
    decoded = typeof parsed === 'string' ? parsed : unescapePartialJsonString(safePrefix)
  } catch {
    decoded = unescapePartialJsonString(safePrefix)
  }
  const body = decoded.trimEnd()
  return body ? `${body}\n\n${marker}` : marker
}

/**
 * Antigravity compact `transcript.jsonl` stores `tool_calls[].args` values as
 * JSON-encoded strings (e.g. `"\"ls -la\""`, `"5000"`, `"true"`), whereas
 * `transcript_full.jsonl` stores native JSON values directly. Decode compact
 * values safely back into structured values while avoiding double-decoding
 * native values from `transcript_full.jsonl`.
 */
export function decodeAntigravityToolArgs(
  rawArgs: unknown,
  options: { alreadyDecoded?: boolean } = {},
): Record<string, unknown> {
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs)
      if (isRecord(parsed)) return decodeAntigravityToolArgs(parsed, options)
    } catch {
      return { raw: rawArgs }
    }
    return { raw: rawArgs }
  }
  if (!isRecord(rawArgs)) return {}
  if (options.alreadyDecoded) {
    return { ...rawArgs }
  }
  const decoded: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rawArgs)) {
    if (typeof value === 'string') {
      try {
        decoded[key] = JSON.parse(value)
      } catch {
        decoded[key] = repairTruncatedAntigravityJsonString(value) ?? value
      }
    } else {
      decoded[key] = value
    }
  }
  return decoded
}

/**
 * Extract the inner payload from Antigravity `<SYSTEM_MESSAGE>` envelopes:
 * `[Message] timestamp=... sender=... priority=... content=<payload>`
 */
function parseSystemMessageEnvelope(content: string): {
  isEnvelope: boolean
  sender?: string
  body: string
  isSwarmBoardNudge: boolean
} {
  const tagMatch = content.match(/<SYSTEM_MESSAGE>\s*(\[Message\][\s\S]*?)\s*<\/SYSTEM_MESSAGE>/)
    ?? content.match(/(?:^|\n)<SYSTEM_MESSAGE>\s*([\s\S]*?)\s*<\/SYSTEM_MESSAGE>/)
  if (!tagMatch?.[1]) {
    return { isEnvelope: false, body: content, isSwarmBoardNudge: false }
  }
  const inner = tagMatch[1].trim()
  const messageMatch = inner.match(/^\[Message\]\s+[^\n]*?\bsender=([^\s]+)\s+[^\n]*?\bcontent=([\s\S]*)$/)
  if (!messageMatch) {
    return { isEnvelope: true, body: inner, isSwarmBoardNudge: inner.includes('[swarm] new board message') }
  }
  const sender = messageMatch[1]
  const body = (messageMatch[2] ?? '').trim()
  const isSwarmBoardNudge = body.startsWith('[swarm] new board message')
  return { isEnvelope: true, sender, body, isSwarmBoardNudge }
}

function looksLikeErrorStep(step: RawTranscriptStep, content: string): boolean {
  const status = typeof step.status === 'string' ? step.status.toUpperCase() : ''
  if (status === 'ERROR' || status === 'FAILED' || status === 'CANCELLED') return true
  if (step.error) return true
  if (/\bCommand exited with code [1-9]\d*\./.test(content)) return true
  return false
}

function deriveTranscriptStatus(
  lastStep: RawTranscriptStep | undefined,
  context: {
    lastResolvedToolName?: string
    lastStepToolCallCount: number
    hasPendingToolCalls: boolean
  },
): AntigravityTranscriptStatus {
  if (!lastStep) return 'unknown'
  const status = typeof lastStep.status === 'string' ? lastStep.status.toUpperCase() : ''
  if (status === 'RUNNING' || status === 'PENDING' || status === 'IN_PROGRESS' || status === 'WAITING') {
    return 'running'
  }
  if (status === 'ERROR' || status === 'FAILED') return 'failed'
  if (status === 'DONE' || status === 'COMPLETED' || status === 'SUCCESS') {
    const stepType = typeof lastStep.type === 'string' ? lastStep.type.toUpperCase() : ''
    // A delivered input or a PLANNER_RESPONSE that requested tools means the
    // subagent loop has more work to execute and is still actively running.
    if (stepType === 'SYSTEM_MESSAGE' || stepType === 'USER_INPUT') return 'running'
    if (stepType === 'PLANNER_RESPONSE') {
      return context.lastStepToolCallCount > 0 ? 'running' : 'completed'
    }
    if (stepType === 'GENERIC') {
      if (
        (context.lastResolvedToolName === 'send_message' || context.lastResolvedToolName === 'post_message')
        && !context.hasPendingToolCalls
      ) {
        return 'completed'
      }
      // If the transcript was tail-truncated before the preceding PLANNER_RESPONSE,
      // fall back to the send_message completion envelope text.
      if (!context.lastResolvedToolName && typeof lastStep.content === 'string' && /^Message sent to /i.test(lastStep.content.trim())) {
        return 'completed'
      }
      return 'running'
    }
    return 'completed'
  }
  return 'unknown'
}

export type ParsedAntigravityTranscriptBuffer = Omit<
  AntigravityTranscriptResult,
  'filePath' | 'exists' | 'fileSize' | 'ctimeMs'
>

/**
 * Pure parser for Antigravity `transcript.jsonl` content.
 * Tolerates blank, partial (mid-write), and corrupt JSONL lines.
 */
export function parseAntigravityTranscriptContent(
  conversationId: string,
  text: string,
  options: { truncated?: boolean; historyComplete?: boolean; isFullTranscript?: boolean } = {},
): ParsedAntigravityTranscriptBuffer {
  const messages: MessageEntry[] = []
  const pendingToolCalls: Array<{ id: string; name: string }> = []
  const idPrefix = conversationId.slice(0, 8) || 'agy'

  let skippedLines = 0
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let hasUsage = false
  let latestModel: string | undefined
  let latestTimestamp: string | undefined
  let finalResult: string | undefined
  let sentMessageResult: string | undefined
  let toolUses = 0
  let lastToolName: string | undefined
  let lastResolvedToolName: string | undefined
  let lastStepToolCallCount = 0
  let lastStep: RawTranscriptStep | undefined
  let fallbackIndex = 0

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      skippedLines += 1
      continue
    }
    if (!isRecord(parsed)) {
      skippedLines += 1
      continue
    }

    const step = parsed as RawTranscriptStep
    lastStep = step
    const stepIndex = finiteNumber(step.step_index) ?? fallbackIndex
    fallbackIndex = stepIndex + 1

    const timestamp = normalizeAntigravityTimestamp(step.created_at)
      ?? normalizeAntigravityTimestamp(step.updated_at)
      ?? latestTimestamp
      ?? new Date(0).toISOString()
    if (!latestTimestamp || Date.parse(timestamp) >= Date.parse(latestTimestamp)) {
      latestTimestamp = timestamp
    }

    const stepType = typeof step.type === 'string' ? step.type.toUpperCase() : ''
    const stepSource = typeof step.source === 'string' ? step.source.toUpperCase() : ''
    const model = nonEmptyString(step.model)
    if (model) latestModel = model

    if (stepType === 'PLANNER_RESPONSE') {
      const stepIn = finiteNumber(step.input_tokens)
      const stepOut = finiteNumber(step.output_tokens)
      const stepCache = finiteNumber(step.cache_read_tokens)
      let usage: MessageUsage | undefined
      if (stepIn !== undefined || stepOut !== undefined || stepCache !== undefined) {
        hasUsage = true
        if (stepIn !== undefined) inputTokens += stepIn
        if (stepOut !== undefined) outputTokens += stepOut
        if (stepCache !== undefined) cacheReadTokens += stepCache
        usage = {
          ...(stepIn !== undefined ? { input_tokens: stepIn } : {}),
          ...(stepOut !== undefined ? { output_tokens: stepOut } : {}),
          ...(stepCache !== undefined ? { cache_read_input_tokens: stepCache } : {}),
        }
      }

      const blocks: Array<Record<string, unknown>> = []
      const thinkingText = nonEmptyString(step.thinking) ?? nonEmptyString(step.thought)
      if (thinkingText) {
        blocks.push({ type: 'thinking', thinking: thinkingText })
      }

      const textBody = nonEmptyString(step.content)
      if (textBody) {
        blocks.push({ type: 'text', text: textBody })
        finalResult = textBody
      }

      const rawToolCalls = Array.isArray(step.tool_calls) ? step.tool_calls : []
      let stepToolCalls = 0
      rawToolCalls.forEach((rawTool, toolIndex) => {
        if (!isRecord(rawTool)) return
        const tool = rawTool as RawToolCall
        const name = nonEmptyString(tool.name)
        if (!name) return
        stepToolCalls += 1
        toolUses += 1
        lastToolName = name
        const toolId = nonEmptyString(tool.id)
          ?? nonEmptyString(tool.call_id)
          ?? `ag-${idPrefix}-s${stepIndex}-t${toolIndex}`
        const input = decodeAntigravityToolArgs(tool.args ?? tool.arguments, {
          alreadyDecoded: options.isFullTranscript === true,
        })
        blocks.push({
          type: 'tool_use',
          id: toolId,
          name,
          input,
        })
        pendingToolCalls.push({ id: toolId, name })

        // Antigravity subagents report back via `send_message`, swarm workers via `post_message`.
        if (name === 'send_message' && typeof input.Message === 'string' && input.Message.trim()) {
          sentMessageResult = input.Message.trim()
          finalResult = sentMessageResult
        } else if (name === 'post_message' && typeof input.text === 'string' && input.text.trim()) {
          sentMessageResult = input.text.trim()
          finalResult = sentMessageResult
        }
      })
      lastStepToolCallCount = stepToolCalls
      lastResolvedToolName = undefined

      if (blocks.length > 0) {
        messages.push({
          id: `ag-${idPrefix}-step-${stepIndex}`,
          type: 'assistant',
          content: blocks,
          timestamp,
          ...(model ? { model } : {}),
          ...(usage ? { usage, usageKey: `${conversationId}:${stepIndex}` } : {}),
        })
      }
      continue
    }

    if (stepType === 'GENERIC') {
      const content = typeof step.content === 'string'
        ? step.content
        : step.content !== undefined
          ? JSON.stringify(step.content)
          : ''
      const pending = pendingToolCalls.shift()
      lastResolvedToolName = pending?.name
      lastStepToolCallCount = 0
      if (pending) {
        const isError = looksLikeErrorStep(step, content)
        messages.push({
          id: `ag-${idPrefix}-step-${stepIndex}`,
          type: 'tool_result',
          content: [{
            type: 'tool_result',
            tool_use_id: pending.id,
            content,
            ...(isError ? { is_error: true } : {}),
          }],
          timestamp,
        })
      } else if (content.trim()) {
        messages.push({
          id: `ag-${idPrefix}-step-${stepIndex}`,
          type: stepSource === 'USER_EXPLICIT' ? 'user' : 'system',
          content,
          timestamp,
        })
      }
      continue
    }

    if (stepType === 'USER_INPUT' || stepSource === 'USER_EXPLICIT') {
      sentMessageResult = undefined
      lastResolvedToolName = undefined
      lastStepToolCallCount = 0
      const content = typeof step.content === 'string' ? step.content : ''
      if (content.trim()) {
        messages.push({
          id: `ag-${idPrefix}-step-${stepIndex}`,
          type: 'user',
          content,
          timestamp,
        })
      }
      continue
    }

    if (stepType === 'SYSTEM_MESSAGE') {
      sentMessageResult = undefined
      lastResolvedToolName = undefined
      lastStepToolCallCount = 0
      const rawContent = typeof step.content === 'string' ? step.content : ''
      if (!rawContent.trim()) continue
      const parsedEnvelope = parseSystemMessageEnvelope(rawContent)
      if (!parsedEnvelope.body) continue
      // Surface initial subagent/worker assignments as readable user-position prompts,
      // while keeping wakeup nudges as compact system messages.
      const isAssignment = parsedEnvelope.isEnvelope
        && !parsedEnvelope.isSwarmBoardNudge
        && Boolean(parsedEnvelope.sender)
        && parsedEnvelope.sender !== 'system'
      messages.push({
        id: `ag-${idPrefix}-step-${stepIndex}`,
        type: isAssignment ? 'user' : 'system',
        content: parsedEnvelope.body,
        timestamp,
      })
      continue
    }

    // Fallback for any unrecognized future step types carrying content
    lastResolvedToolName = undefined
    lastStepToolCallCount = 0
    const fallbackContent = typeof step.content === 'string' ? step.content : ''
    if (fallbackContent.trim()) {
      messages.push({
        id: `ag-${idPrefix}-step-${stepIndex}`,
        type: stepSource === 'MODEL' ? 'assistant' : 'system',
        content: stepSource === 'MODEL'
          ? [{ type: 'text', text: fallbackContent }]
          : fallbackContent,
        timestamp,
        ...(model ? { model } : {}),
      })
    }
  }

  const usage: AntigravityTranscriptUsage | undefined = hasUsage
    ? {
        inputTokens,
        outputTokens,
        ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
        totalTokens: inputTokens + outputTokens,
      }
    : undefined

  const effectiveFinalResult = sentMessageResult ?? finalResult

  const lastStepType = typeof lastStep?.type === 'string' ? lastStep.type.toUpperCase() : ''
  const lastStepStatus = typeof lastStep?.status === 'string' ? lastStep.status.toUpperCase() : ''
  const lastStepIsToolError =
    lastStepType === 'GENERIC' && (lastStepStatus === 'ERROR' || lastStepStatus === 'FAILED')

  return {
    conversationId,
    messages,
    ...(usage ? { usage } : {}),
    ...(latestModel ? { model: latestModel } : {}),
    ...(parseAntigravityModelEffort(latestModel) ? { effort: parseAntigravityModelEffort(latestModel) } : {}),
    status: deriveTranscriptStatus(lastStep, {
      lastResolvedToolName,
      lastStepToolCallCount,
      hasPendingToolCalls: pendingToolCalls.length > 0,
    }),
    ...(lastStepIsToolError ? { lastStepIsToolError: true } : {}),
    ...(effectiveFinalResult ? { finalResult: effectiveFinalResult } : {}),
    ...(toolUses > 0 ? { toolUses } : {}),
    ...(lastToolName ? { lastToolName } : {}),
    ...(latestTimestamp ? { updatedAt: latestTimestamp } : {}),
    truncated: options.truncated === true,
    historyComplete: options.historyComplete !== false,
    skippedLines,
  }
}

/**
 * Read a potentially large file safely within `maxBytes`. When the file exceeds
 * `maxBytes`, reads only the trailing slice starting from the next newline so
 * JSONL parsing stays valid and memory usage remains bounded.
 */
async function readBoundedTextFile(
  filePath: string,
  maxBytes: number,
  signal?: AbortSignal,
): Promise<{
  bytes: Buffer
  text: string
  truncated: boolean
  fileSize: number
  ctimeMs: number
  dev: number
  ino: number
} | null> {
  signal?.throwIfAborted()
  let stat: Awaited<ReturnType<typeof fs.stat>>
  try {
    stat = await fs.stat(filePath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw error
  }
  if (!stat.isFile()) return null

  signal?.throwIfAborted()
  if (stat.size <= maxBytes) {
    const bytes = await fs.readFile(filePath)
    return {
      bytes,
      text: bytes.toString('utf8'),
      truncated: false,
      fileSize: stat.size,
      ctimeMs: stat.ctimeMs,
      dev: stat.dev,
      ino: stat.ino,
    }
  }

  const startOffset = Math.max(0, stat.size - maxBytes)
  const readLength = stat.size - startOffset
  const handle = await fs.open(filePath, 'r')
  try {
    const buf = Buffer.alloc(readLength)
    const { bytesRead } = await handle.read(buf, 0, readLength, startOffset)
    const slice = buf.subarray(0, bytesRead)
    const firstNewline = slice.indexOf(0x0a)
    const aligned = firstNewline >= 0 ? slice.subarray(firstNewline + 1) : slice
    return {
      bytes: aligned,
      text: aligned.toString('utf8'),
      truncated: true,
      fileSize: stat.size,
      ctimeMs: stat.ctimeMs,
      dev: stat.dev,
      ino: stat.ino,
    }
  } finally {
    await handle.close().catch(() => {})
  }
}

export async function readAntigravityTranscript(
  conversationId: string,
  options: AntigravityAdapterOptions = {},
): Promise<AntigravityTranscriptResult | null> {
  const compactPath = antigravityTranscriptPath(conversationId, options.appDataDir)
  if (!compactPath) return null

  const raw = await readAntigravityTranscriptRaw(conversationId, options)
  if (!raw) {
    return {
      conversationId,
      filePath: compactPath,
      exists: false,
      messages: [],
      status: 'unknown',
      truncated: false,
      historyComplete: true,
      skippedLines: 0,
      fileSize: 0,
      ctimeMs: 0,
    }
  }

  const parsed = parseAntigravityTranscriptContent(conversationId, raw.text, {
    truncated: raw.truncated,
    historyComplete: !raw.truncated,
    isFullTranscript: raw.isFullTranscript,
  })
  return {
    ...parsed,
    filePath: raw.filePath,
    exists: true,
    fileSize: raw.fileSize,
    ctimeMs: raw.ctimeMs,
  }
}

const TRANSCRIPT_HEAD_BASELINE_BYTES = 128 * 1024

function positiveTokenCount(value: unknown): number {
  const num = finiteNumber(value)
  return num !== undefined && num > 0 ? num : 0
}

function isCompletedTranscriptStatus(status: unknown): boolean {
  const normalized = typeof status === 'string' ? status.toUpperCase() : ''
  return !normalized || normalized === 'DONE' || normalized === 'COMPLETED' || normalized === 'SUCCESS'
}

/**
 * Estimate Antigravity's fixed system-prompt + tool-declaration baseline from the
 * head of `transcript.jsonl` (first `PLANNER_RESPONSE` prompt minus estimated first
 * user prompt tokens).
 */
export function parseAntigravityFirstTurnBaseline(content: string): number | undefined {
  let firstUserChars: number | undefined
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const step = parsed as RawTranscriptStep
    const stepType = typeof step.type === 'string' ? step.type.toUpperCase() : ''
    const stepSource = typeof step.source === 'string' ? step.source.toUpperCase() : ''
    if (firstUserChars === undefined && (stepType === 'USER_INPUT' || stepSource === 'USER_EXPLICIT')) {
      firstUserChars = typeof step.content === 'string' ? step.content.length : 0
      continue
    }
    if (stepType === 'PLANNER_RESPONSE' && isCompletedTranscriptStatus(step.status)) {
      const observedPromptTokens =
        positiveTokenCount(step.input_tokens) +
        positiveTokenCount(step.cache_read_tokens ?? step.cache_read_input_tokens) +
        positiveTokenCount(step.cache_creation_tokens ?? step.cache_creation_input_tokens)
      if (observedPromptTokens > 0) {
        const estimatedUserTokens = Math.ceil((firstUserChars ?? 0) / 3.5)
        return Math.max(0, observedPromptTokens - estimatedUserTokens)
      }
    }
  }
  return undefined
}

async function readAntigravityHeadBaseline(
  filePath: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  signal?.throwIfAborted()
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined
  try {
    handle = await fs.open(filePath, 'r')
    const buf = Buffer.alloc(TRANSCRIPT_HEAD_BASELINE_BYTES)
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0)
    if (bytesRead <= 0) return undefined
    let chunk = buf.subarray(0, bytesRead).toString('utf8')
    if (bytesRead === buf.length) {
      const lastNewline = chunk.lastIndexOf('\n')
      if (lastNewline >= 0) chunk = chunk.slice(0, lastNewline)
    }
    return parseAntigravityFirstTurnBaseline(chunk)
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * Extract the latest completed LLM step's context usage and cumulative totals
 * from Antigravity's native `transcript.jsonl` content.
 *
 * Each completed `PLANNER_RESPONSE` step represents one parent-session model
 * call (excluding subagent totals and naturally reflecting any internal
 * auto-compaction drops). A trailing completed `CHECKPOINT` step (compaction
 * with no subsequent `PLANNER_RESPONSE` yet) is surfaced separately so callers
 * can compute post-compaction context instead of displaying stale pre-compact
 * summarization request totals.
 */
export function parseAntigravityTranscriptUsageSummary(
  content: string,
  truncated = false,
): AntigravityTranscriptUsageSummary | null {
  let latestStep: AntigravityTranscriptStepUsage | null = null
  let trailingCheckpoint: AntigravityTranscriptCheckpointInfo | undefined
  let firstUserChars: number | undefined
  let firstTurnBaselineTokens: number | undefined
  let totalInput = 0
  let totalOutput = 0
  let totalCacheRead = 0
  let totalCacheCreation = 0
  let firstStepAt: number | null = null
  let lastStepAt: number | null = null
  const seenStepIndexes = new Set<number>()

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const step = parsed as RawTranscriptStep
    const stepType = typeof step.type === 'string' ? step.type.toUpperCase() : ''
    const stepSource = typeof step.source === 'string' ? step.source.toUpperCase() : ''
    if (!truncated && firstUserChars === undefined && (stepType === 'USER_INPUT' || stepSource === 'USER_EXPLICIT')) {
      firstUserChars = typeof step.content === 'string' ? step.content.length : 0
      continue
    }
    if (stepType !== 'PLANNER_RESPONSE' && stepType !== 'CHECKPOINT') continue
    if (!isCompletedTranscriptStatus(step.status)) continue

    const stepIndex = finiteNumber(step.step_index)
    if (stepIndex !== undefined) {
      if (seenStepIndexes.has(stepIndex)) continue
      seenStepIndexes.add(stepIndex)
    }

    const inputTokens = positiveTokenCount(step.input_tokens)
    const outputTokens = positiveTokenCount(step.output_tokens)
    const cacheReadInputTokens = positiveTokenCount(step.cache_read_tokens ?? step.cache_read_input_tokens)
    const cacheCreationInputTokens = positiveTokenCount(step.cache_creation_tokens ?? step.cache_creation_input_tokens)
    const promptTokens = inputTokens + cacheReadInputTokens + cacheCreationInputTokens
    const stepTotalTokens = promptTokens + outputTokens

    if (stepType === 'CHECKPOINT') {
      const summaryContentChars = typeof step.content === 'string' ? step.content.trim().length : 0
      const summaryTokens = outputTokens > 0
        ? outputTokens
        : summaryContentChars > 0
          ? Math.ceil(summaryContentChars / 4)
          : 0
      trailingCheckpoint = {
        ...(stepIndex !== undefined ? { stepIndex } : {}),
        summaryTokens,
        requestTotalTokens: stepTotalTokens,
        inputTokens,
        outputTokens,
        cacheReadInputTokens,
        cacheCreationInputTokens,
      }
      if (stepTotalTokens > 0) {
        totalInput += inputTokens
        totalOutput += outputTokens
        totalCacheRead += cacheReadInputTokens
        totalCacheCreation += cacheCreationInputTokens
        const ts = normalizeAntigravityTimestamp(step.updated_at) ?? normalizeAntigravityTimestamp(step.created_at)
        if (ts) {
          const time = Date.parse(ts)
          if (!Number.isNaN(time)) {
            firstStepAt = firstStepAt === null ? time : Math.min(firstStepAt, time)
            lastStepAt = lastStepAt === null ? time : Math.max(lastStepAt, time)
          }
        }
      }
      continue
    }

    if (stepTotalTokens === 0) {
      continue
    }

    if (!truncated && firstTurnBaselineTokens === undefined && promptTokens > 0) {
      const estimatedUserTokens = Math.ceil((firstUserChars ?? 0) / 3.5)
      firstTurnBaselineTokens = Math.max(0, promptTokens - estimatedUserTokens)
    }

    const model = nonEmptyString(step.model)?.trim()
    if (promptTokens > 0 || !latestStep) {
      latestStep = {
        ...(model ? { model } : {}),
        inputTokens,
        outputTokens,
        cacheReadInputTokens,
        cacheCreationInputTokens,
      }
    }
    if (promptTokens > 0) {
      trailingCheckpoint = undefined
    }

    totalInput += inputTokens
    totalOutput += outputTokens
    totalCacheRead += cacheReadInputTokens
    totalCacheCreation += cacheCreationInputTokens

    const ts = normalizeAntigravityTimestamp(step.updated_at) ?? normalizeAntigravityTimestamp(step.created_at)
    if (ts) {
      const time = Date.parse(ts)
      if (!Number.isNaN(time)) {
        firstStepAt = firstStepAt === null ? time : Math.min(firstStepAt, time)
        lastStepAt = lastStepAt === null ? time : Math.max(lastStepAt, time)
      }
    }
  }

  if (!latestStep && !trailingCheckpoint) return null

  return {
    latestStep: latestStep ?? {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    },
    ...(trailingCheckpoint ? { trailingCheckpoint } : {}),
    ...(firstTurnBaselineTokens !== undefined ? { firstTurnBaselineTokens } : {}),
    totals: {
      inputTokens: totalInput,
      outputTokens: totalOutput,
      cacheReadInputTokens: totalCacheRead,
      cacheCreationInputTokens: totalCacheCreation,
      totalDuration: firstStepAt !== null && lastStepAt !== null ? Math.max(0, lastStepAt - firstStepAt) : 0,
    },
    truncated,
  }
}

export async function readAntigravityTranscriptUsageSummary(
  conversationId: string,
  options: AntigravityAdapterOptions = {},
): Promise<AntigravityTranscriptUsageSummary | null> {
  const filePath = antigravityTranscriptPath(conversationId, options.appDataDir)
  if (!filePath) return null
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_TRANSCRIPT_BYTES
  const file = await readBoundedTextFile(filePath, maxBytes, options.signal)
  if (!file) return null
  const summary = parseAntigravityTranscriptUsageSummary(file.text, file.truncated)
  if (summary?.trailingCheckpoint && summary.firstTurnBaselineTokens === undefined && file.truncated) {
    const headBaseline = await readAntigravityHeadBaseline(filePath, options.signal)
    if (headBaseline !== undefined) {
      summary.firstTurnBaselineTokens = headBaseline
    }
  }
  return summary
}

export async function readAntigravityTranscriptRaw(
  conversationId: string,
  options: AntigravityAdapterOptions = {},
): Promise<{
  filePath: string
  bytes: Buffer
  text: string
  truncated: boolean
  fileSize: number
  ctimeMs: number
  dev: number
  ino: number
  isFullTranscript: boolean
} | null> {
  const fullPath = antigravityFullTranscriptPath(conversationId, options.appDataDir)
  const compactPath = antigravityTranscriptPath(conversationId, options.appDataDir)
  if (!compactPath || !fullPath) return null
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_TRANSCRIPT_BYTES
  const fullFile = await readBoundedTextFile(fullPath, maxBytes, options.signal)
  if (fullFile && fullFile.fileSize > 0) {
    return { filePath: fullPath, ...fullFile, isFullTranscript: true }
  }
  const compactFile = await readBoundedTextFile(compactPath, maxBytes, options.signal)
  if (compactFile) {
    return { filePath: compactPath, ...compactFile, isFullTranscript: false }
  }
  if (fullFile) {
    return { filePath: fullPath, ...fullFile, isFullTranscript: true }
  }
  return null
}

/**
 * Read `<appDataDir>/brain/<parentConversationId>/.system_generated/subagents/*.json`.
 * This is the authoritative immediate-on-spawn registry for both standalone
 * subagents (`invoke_subagent`) and Swarm workers.
 */
export async function readAntigravitySubagentRegistry(
  parentConversationId: string,
  options: AntigravityAdapterOptions = {},
): Promise<AntigravitySubagentRecord[]> {
  options.signal?.throwIfAborted()
  const brainDir = antigravityBrainDir(parentConversationId, options.appDataDir)
  if (!brainDir) return []

  const subagentsDir = path.join(brainDir, '.system_generated', 'subagents')
  let files: string[]
  try {
    files = await fs.readdir(subagentsDir)
  } catch {
    return []
  }

  const records: AntigravitySubagentRecord[] = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    options.signal?.throwIfAborted()
    try {
      const raw = JSON.parse(
        await fs.readFile(path.join(subagentsDir, file), 'utf8'),
      ) as Record<string, unknown>
      const conversationId = nonEmptyString(raw.conversationId)
        ?? file.replace(/\.json$/, '')
      if (!isSafeAntigravityId(conversationId)) continue
      const descriptor = isRecord(raw.subagentDescriptor) ? raw.subagentDescriptor : null
      const workspaceUris = Array.isArray(raw.workspaceUris)
        ? raw.workspaceUris.filter((u): u is string => typeof u === 'string' && u.length > 0)
        : []
      records.push({
        conversationId,
        ...(nonEmptyString(descriptor?.typeName) ? { typeName: descriptor!.typeName as string } : {}),
        ...(nonEmptyString(descriptor?.role) ? { role: descriptor!.role as string } : {}),
        ...(nonEmptyString(raw.state) ? { state: raw.state as string } : {}),
        ...(finiteNumber(raw.spawnStepIndex) !== undefined ? { spawnStepIndex: raw.spawnStepIndex as number } : {}),
        workspaceUris,
      })
    } catch {
      // Skip malformed or mid-write registry entries
    }
  }

  return records.sort((left, right) => (
    (left.spawnStepIndex ?? Number.MAX_SAFE_INTEGER) - (right.spawnStepIndex ?? Number.MAX_SAFE_INTEGER)
    || left.conversationId.localeCompare(right.conversationId)
  ))
}

/**
 * Fallback discovery: scan parent's Antigravity `transcript.jsonl` for
 * `invoke_subagent` calls followed by a `GENERIC` step containing
 * `conversationId` / `logAbsoluteUri`.
 */
export async function readAntigravityParentSubagentSpawns(
  parentConversationId: string,
  options: AntigravityAdapterOptions = {},
): Promise<AntigravityParentSpawnRef[]> {
  const raw = await readAntigravityTranscriptRaw(parentConversationId, options)
  if (!raw) return []

  const spawns: AntigravityParentSpawnRef[] = []
  const pendingInvocations: Array<{
    role?: string
    typeName?: string
    prompt?: string
    stepIndex: number
  }> = []

  let fallbackIndex = 0
  for (const rawLine of raw.text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      continue
    }
    if (!isRecord(parsed)) continue
    const step = parsed as RawTranscriptStep
    const stepIndex = finiteNumber(step.step_index) ?? fallbackIndex
    fallbackIndex = stepIndex + 1
    const stepType = typeof step.type === 'string' ? step.type.toUpperCase() : ''

    if (stepType === 'PLANNER_RESPONSE' && Array.isArray(step.tool_calls)) {
      for (const rawTool of step.tool_calls) {
        if (!isRecord(rawTool)) continue
        const name = nonEmptyString((rawTool as RawToolCall).name)
        if (name !== 'invoke_subagent') continue
        const args = decodeAntigravityToolArgs((rawTool as RawToolCall).args ?? (rawTool as RawToolCall).arguments, {
          alreadyDecoded: raw.isFullTranscript,
        })
        pendingInvocations.push({
          role: nonEmptyString(args.Role) ?? nonEmptyString(args.role),
          typeName: nonEmptyString(args.TypeName) ?? nonEmptyString(args.typeName),
          prompt: nonEmptyString(args.Prompt) ?? nonEmptyString(args.prompt),
          stepIndex,
        })
      }
      continue
    }

    if (stepType === 'GENERIC' && pendingInvocations.length > 0 && typeof step.content === 'string') {
      const convIdMatch = step.content.match(/"conversationId"\s*:\s*"([A-Za-z0-9_-]+)"/)
        ?? step.content.match(/conversationId\s*[:=]\s*([A-Za-z0-9_-]+)/)
      const logUriMatch = step.content.match(/"logAbsoluteUri"\s*:\s*"([^"]+)"/)
      if (convIdMatch?.[1] && isSafeAntigravityId(convIdMatch[1])) {
        const inv = pendingInvocations.shift()!
        spawns.push({
          conversationId: convIdMatch[1],
          role: inv.role,
          typeName: inv.typeName,
          prompt: inv.prompt,
          stepIndex: inv.stepIndex,
          ...(logUriMatch?.[1] ? { logAbsoluteUri: logUriMatch[1] } : {}),
        })
      }
    }
  }

  return spawns
}
