import { feature } from 'bun:bundle'
import { open } from 'fs/promises'
import { basename, join, sep } from 'path'
import type { ModelUsage } from 'src/entrypoints/agentSdkTypes.js'
import type { Entry, TranscriptMessage } from '../types/logs.js'
import { logForDebugging } from './debug.js'
import { errorMessage, isENOENT } from './errors.js'
import { getFsImplementation } from './fsOperations.js'
import { readJSONLFile } from './json.js'
import { SYNTHETIC_MODEL } from './messages.js'
import { getProjectsDir, isTranscriptMessage } from './sessionStorage.js'
import { extractShotCountFromAssistantContent } from './shotStats.js'
import {
  activeGapMs,
  claimUsageIncrement,
  estimateCostUSD,
  isBillableUsageRecord,
  resolveModelCosts,
  usageRecordKey,
  type PricedTokens,
  type UsageLedger,
} from './usageAccounting.js'
import { jsonParse } from './slowOperations.js'
import {
  getTodayDateString,
  getYesterdayDateString,
  isDateBefore,
  loadStatsCache,
  mergeCacheWithNewStats,
  type PersistedStatsCache,
  saveStatsCache,
  toDateString,
  withStatsCacheLock,
} from './statsCache.js'

export type DailyActivity = {
  date: string // YYYY-MM-DD format
  messageCount: number
  sessionCount: number
  toolCallCount: number
}

export type DailyModelTokens = {
  date: string // YYYY-MM-DD format
  tokensByModel: { [modelName: string]: number } // total tokens (input + output + cache read + cache creation) per model
}

export type StreakInfo = {
  currentStreak: number
  longestStreak: number
  currentStreakStart: string | null
  longestStreakStart: string | null
  longestStreakEnd: string | null
}

export type SessionStats = {
  sessionId: string
  duration: number // in milliseconds
  messageCount: number
  timestamp: string
}

export type ToolUsageMap = { [toolName: string]: number }

export type SkillUsageMap = { [skillName: string]: number }

export type ClaudeCodeStats = {
  // Activity overview
  totalSessions: number
  totalMessages: number
  totalDays: number
  activeDays: number

  // Streaks
  streaks: StreakInfo

  // Daily activity for heatmap
  dailyActivity: DailyActivity[]

  // Daily token usage per model for charts
  dailyModelTokens: DailyModelTokens[]

  // Session info
  longestSession: SessionStats | null

  // Model usage aggregated
  modelUsage: { [modelName: string]: ModelUsage }

  // Tool and skill usage aggregated from assistant tool_use blocks
  toolUsage: ToolUsageMap
  skillUsage: SkillUsageMap

  // Time stats
  firstSessionDate: string | null
  lastSessionDate: string | null
  peakActivityDay: string | null
  peakActivityHour: number | null

  // Models whose tokens are counted but whose dollars are not, because no published rates exist
  // for them (third-party providers). Lets the UI say what the cost figure leaves out instead of
  // presenting a partial total as if it were complete.
  unpricedModels: string[]

  // Speculation time saved
  totalSpeculationTimeSavedMs: number

  // Shot stats (ant-only, gated by SHOT_STATS feature flag)
  shotDistribution?: { [shotCount: number]: number }
  oneShotRate?: number
}

/**
 * Result of processing session files - intermediate stats that can be merged.
 */
export type ProcessedStats = {
  dailyActivity: DailyActivity[]
  dailyModelTokens: DailyModelTokens[]
  modelUsage: { [modelName: string]: ModelUsage }
  toolUsage: ToolUsageMap
  skillUsage: SkillUsageMap
  sessionStats: SessionStats[]
  hourCounts: { [hour: number]: number }
  totalMessages: number
  totalSpeculationTimeSavedMs: number
  shotDistribution?: { [shotCount: number]: number }
}

/**
 * Options for processing session files.
 */
type ProcessOptions = {
  // Only include data from dates >= this date (YYYY-MM-DD format)
  fromDate?: string
  // Only include data from dates <= this date (YYYY-MM-DD format)
  toDate?: string
}

type UsageLike = {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
  cache_creation?: {
    ephemeral_5m_input_tokens?: number
    ephemeral_1h_input_tokens?: number
  }
  server_tool_use?: { web_search_requests?: number }
  speed?: string
}

/** The 5m/1h split when the API sends it, else the legacy aggregate field. */
function cacheCreationTokens(usage: UsageLike): number {
  const split = usage.cache_creation
  if (split) {
    return (
      (split.ephemeral_5m_input_tokens || 0) +
      (split.ephemeral_1h_input_tokens || 0)
    )
  }
  return usage.cache_creation_input_tokens || 0
}

/**
 * Whether `candidate` should replace the current longest session. Ties break on session id rather
 * than on whichever the caller happened to visit first: the two stats paths iterate sessions in
 * different orders (file order vs. indexed order), so an order-dependent tie would make them
 * disagree — and ties are common now that a session with out-of-order timestamps scores 0 rather
 * than a distinct negative span.
 */
function isLongerSession(
  candidate: SessionStats,
  current: SessionStats | null,
): boolean {
  if (!current) return true
  if (candidate.duration !== current.duration) {
    return candidate.duration > current.duration
  }
  return candidate.sessionId < current.sessionId
}

/**
 * Models that contributed tokens but no dollars. Both stats paths funnel through this so the
 * indexed and direct-scan results agree.
 */
function collectUnpricedModels(modelUsage: {
  [modelName: string]: ModelUsage
}): string[] {
  return Object.entries(modelUsage)
    .filter(([model, usage]) => {
      const tokens =
        usage.inputTokens +
        usage.outputTokens +
        usage.cacheReadInputTokens +
        usage.cacheCreationInputTokens
      return tokens > 0 && resolveModelCosts(model) === null
    })
    .map(([model]) => model)
    .sort()
}

function incrementUsageCount(counts: Map<string, number>, name: string) {
  const normalizedName = name.trim()
  if (!normalizedName) return
  counts.set(normalizedName, (counts.get(normalizedName) || 0) + 1)
}

function mergeUsageCounts(
  ...sources: Array<Record<string, number> | undefined>
): Record<string, number> {
  const merged: Record<string, number> = {}
  for (const source of sources) {
    for (const [name, count] of Object.entries(source ?? {})) {
      if (typeof count !== 'number' || count <= 0) continue
      merged[name] = (merged[name] || 0) + count
    }
  }
  return merged
}

function getSkillNameFromToolInput(toolName: string, input: unknown) {
  if (toolName !== 'Skill') return null
  if (
    typeof input === 'object' &&
    input !== null &&
    'skill' in input &&
    typeof (input as { skill: unknown }).skill === 'string'
  ) {
    return (input as { skill: string }).skill
  }
  return null
}

function isDateInRange(
  date: string,
  fromDate?: string,
  toDate?: string,
): boolean {
  if (fromDate && isDateBefore(date, fromDate)) return false
  if (toDate && isDateBefore(toDate, date)) return false
  return true
}

function getMessageDateKey(
  message: Pick<TranscriptMessage, 'timestamp'>,
): string | null {
  const messageTimestamp = new Date(message.timestamp)
  if (isNaN(messageTimestamp.getTime())) return null
  return toDateString(messageTimestamp)
}

/**
 * Process session files and extract stats.
 * Can filter by date range.
 */
async function processSessionFiles(
  sessionFiles: string[],
  options: ProcessOptions = {},
): Promise<ProcessedStats> {
  const { fromDate, toDate } = options
  const fs = getFsImplementation()

  const dailyActivityMap = new Map<string, DailyActivity>()
  const dailySessionIdsMap = new Map<string, Set<string>>()
  const dailyModelTokensMap = new Map<string, { [modelName: string]: number }>()
  const sessions: SessionStats[] = []
  const hourCounts = new Map<number, number>()
  let totalMessages = 0
  let totalSpeculationTimeSavedMs = 0
  const modelUsageAgg: { [modelName: string]: ModelUsage } = {}
  const toolUsageMap = new Map<string, number>()
  const skillUsageMap = new Map<string, number>()
  const shotDistributionMap = feature('SHOT_STATS')
    ? new Map<number, number>()
    : undefined
  // Track parent sessions that already recorded a shot count (dedup across subagents)
  const sessionsWithShotCount = new Set<string>()
  // Deduplicate billable usage records across ALL transcripts in this scan, not just within a
  // single file. Forked subagents such as `agent-acompact-*.jsonl` copy the parent's full
  // message history with identical (message.id, requestId) pairs; keeping one shared ledger
  // ensures each API reply is counted once at its per-field maximum regardless of how many
  // transcripts contain it, matching the local SQLite activity index.
  const usageLedger: UsageLedger = new Map()
  const keyedUsageRecords = new Map<
    string,
    {
      date: string
      model: string
      speed: string | undefined
      tokens: Required<PricedTokens>
    }
  >()
  const unkeyedModelBuckets = new Map<
    string,
    {
      date: string
      model: string
      inputTokens: number
      outputTokens: number
      cacheReadInputTokens: number
      cacheCreationInputTokens: number
      webSearchRequests: number
      costUSD: number
    }
  >()

  const getDailyActivity = (date: string): DailyActivity => {
    let activity = dailyActivityMap.get(date)
    if (!activity) {
      activity = {
        date,
        messageCount: 0,
        sessionCount: 0,
        toolCallCount: 0,
      }
      dailyActivityMap.set(date, activity)
    }
    return activity
  }

  const markSessionActiveOnDate = (date: string, parentSessionId: string) => {
    let sessionIds = dailySessionIdsMap.get(date)
    if (!sessionIds) {
      sessionIds = new Set()
      dailySessionIdsMap.set(date, sessionIds)
    }
    sessionIds.add(parentSessionId)
    getDailyActivity(date)
  }

  // Process session files in parallel batches for better performance
  const BATCH_SIZE = 20
  for (let i = 0; i < sessionFiles.length; i += BATCH_SIZE) {
    const batch = sessionFiles.slice(i, i + BATCH_SIZE)
    const results = await Promise.all(
      batch.map(async sessionFile => {
        try {
          // If we have a fromDate filter, skip files that haven't been modified since then
          if (fromDate) {
            try {
              const fileStat = await fs.stat(sessionFile)
              const fileModifiedDate = toDateString(fileStat.mtime)
              if (isDateBefore(fileModifiedDate, fromDate)) {
                return {
                  sessionFile,
                  entries: null,
                  error: null,
                  skipped: true,
                }
              }
            } catch {
              // If we can't stat the file, try to read it anyway
            }
          }
          const entries = await readJSONLFile<Entry>(sessionFile)
          return { sessionFile, entries, error: null, skipped: false }
        } catch (error) {
          return { sessionFile, entries: null, error, skipped: false }
        }
      }),
    )

    for (const { sessionFile, entries, error, skipped } of results) {
      if (skipped) continue
      if (error || !entries) {
        logForDebugging(
          `Failed to read session file ${sessionFile}: ${errorMessage(error)}`,
        )
        continue
      }

      const sessionId = basename(sessionFile, '.jsonl')
      const messages: TranscriptMessage[] = []
      let runtimeProviderId: string | null | undefined
      let sessionSpeculationTimeSavedMs = 0

      for (const entry of entries) {
        if (isTranscriptMessage(entry)) {
          messages.push(entry)
        } else if (entry.type === 'speculation-accept') {
          sessionSpeculationTimeSavedMs += entry.timeSavedMs
        } else if ((entry as Record<string, unknown>).type === 'session-meta') {
          const record = entry as Record<string, unknown>
          if (
            record.runtimeProviderId === null ||
            typeof record.runtimeProviderId === 'string'
          ) {
            runtimeProviderId = record.runtimeProviderId
          }
        }
      }

      if (messages.length === 0) continue

      // Subagent transcripts mark all messages as sidechain. We still want
      // their token usage counted, but not as separate sessions.
      const isSubagentFile = sessionFile.includes(`${sep}subagents${sep}`)

      // Antigravity ACP sessions persist wrapper transcripts here without
      // `message.usage` while their native SQLite DBs hold the authoritative
      // activity and token records. Exclude pure Antigravity ACP wrappers from
      // Claude stats so they neither pollute `source=claude` nor double-count
      // sessions/messages in `source=all`.
      if (!isSubagentFile && runtimeProviderId === 'antigravity-acp') {
        const hasBillableClaudeUsage = messages.some(message => {
          if (message.isSidechain || message.type !== 'assistant') return false
          if (!message.message?.usage) return false
          const model = message.message.model || 'unknown'
          if (model === SYNTHETIC_MODEL) return false
          if (getMessageDateKey(message) === null) return false
          const record = message as unknown as Record<string, unknown>
          return isBillableUsageRecord({
            version: record.version,
            sessionId: record.sessionId,
            requestId: record.requestId,
            messageId: (message.message as { id?: unknown } | undefined)?.id,
            forkedFrom: record.forkedFrom,
          })
        })
        if (!hasBillableClaudeUsage) continue
      }

      totalSpeculationTimeSavedMs += sessionSpeculationTimeSavedMs
      // The owning session is the directory just above `subagents/`. Taking two levels up instead
      // breaks for workflow agents, which nest one group deeper
      // (`<session>/subagents/workflows/<wf_id>/agent-*.jsonl`) and would be attributed to a
      // session literally named "workflows".
      const pathSegments = sessionFile.split(sep)
      const subagentsIndex = pathSegments.indexOf('subagents')
      const parentSessionId = isSubagentFile && subagentsIndex > 0
        ? pathSegments[subagentsIndex - 1]!
        : sessionId

      // Extract shot count from PR attribution in gh pr create calls (ant-only)
      // This must run before the sidechain filter since subagent transcripts
      // mark all messages as sidechain
      if (feature('SHOT_STATS') && shotDistributionMap) {
        if (!sessionsWithShotCount.has(parentSessionId)) {
          const shotCount = extractShotCountFromMessages(messages)
          if (shotCount !== null) {
            sessionsWithShotCount.add(parentSessionId)
            shotDistributionMap.set(
              shotCount,
              (shotDistributionMap.get(shotCount) || 0) + 1,
            )
          }
        }
      }

      // Filter out sidechain messages for session metadata (duration, counts).
      // For subagent files, use all messages since they're all sidechain.
      const mainMessages = isSubagentFile
        ? messages
        : messages.filter(m => !m.isSidechain)
      if (mainMessages.length === 0) continue

      const firstMessage = mainMessages[0]!
      const lastMessage = mainMessages.at(-1)!

      const firstTimestamp = new Date(firstMessage.timestamp)
      const lastTimestamp = new Date(lastMessage.timestamp)

      // Skip sessions with malformed timestamps — some transcripts on disk
      // have entries missing the timestamp field (e.g. partial/remote writes).
      // new Date(undefined) produces an Invalid Date, and toDateString() would
      // throw RangeError: Invalid Date on .toISOString().
      if (isNaN(firstTimestamp.getTime()) || isNaN(lastTimestamp.getTime())) {
        logForDebugging(
          `Skipping session with invalid timestamp: ${sessionFile}`,
        )
        continue
      }

      const dateKey = toDateString(firstTimestamp)
      const includeSessionInRange = isDateInRange(dateKey, fromDate, toDate)

      // Session-level aggregates still represent newly started top-level
      // sessions. Daily activity is tracked below by each message date so token
      // totals and visible per-day session counts share one date bucket.
      if (!isSubagentFile && includeSessionInRange) {
        // Time actually worked, not `last - first`: a session picked up the next morning spans
        // the whole night, and reporting that as task length produced figures like "436 hours".
        let duration = 0
        let previousMessageMs: number | null = null
        for (const message of mainMessages) {
          const messageMs = new Date(message.timestamp).getTime()
          if (!Number.isFinite(messageMs)) continue
          duration += activeGapMs(previousMessageMs, messageMs)
          previousMessageMs = messageMs
        }

        sessions.push({
          sessionId,
          duration,
          messageCount: mainMessages.length,
          timestamp: firstMessage.timestamp,
        })

        totalMessages += mainMessages.length

        const hour = firstTimestamp.getHours()
        hourCounts.set(hour, (hourCounts.get(hour) || 0) + 1)
      }

      // Process messages for tool usage and model stats
      for (const message of mainMessages) {
        const messageDateKey = getMessageDateKey(message)
        const includeMessageInRange =
          messageDateKey !== null &&
          isDateInRange(messageDateKey, fromDate, toDate)

        if (includeMessageInRange && messageDateKey !== null) {
          markSessionActiveOnDate(messageDateKey, parentSessionId)
          if (!isSubagentFile) {
            getDailyActivity(messageDateKey).messageCount++
          }
        }

        if (message.type === 'assistant') {
          const content = message.message?.content
          if (
            includeMessageInRange &&
            messageDateKey !== null &&
            Array.isArray(content)
          ) {
            for (const block of content) {
              if (block.type === 'tool_use') {
                getDailyActivity(messageDateKey).toolCallCount++
                if (typeof block.name === 'string') {
                  incrementUsageCount(toolUsageMap, block.name)
                  const skillName = getSkillNameFromToolInput(
                    block.name,
                    block.input,
                  )
                  if (skillName) {
                    incrementUsageCount(skillUsageMap, skillName)
                  }
                }
              }
            }
          }

          // Track model usage if available (skip synthetic messages)
          if (message.message?.usage) {
            const usage = message.message.usage
            const model = message.message.model || 'unknown'

            // Skip synthetic messages - they are internal and shouldn't appear in stats
            if (model === SYNTHETIC_MODEL) {
              continue
            }

            if (!includeMessageInRange || messageDateKey === null) {
              continue
            }

            const record = message as unknown as Record<string, unknown>
            const identity = {
              version: record.version,
              sessionId: record.sessionId,
              requestId: record.requestId,
              messageId: (message.message as { id?: unknown } | undefined)?.id,
              forkedFrom: record.forkedFrom,
            }
            if (!isBillableUsageRecord(identity)) {
              continue
            }

            const webSearchRequests =
              (usage as UsageLike).server_tool_use?.web_search_requests || 0
            const tokens: PricedTokens = {
              inputTokens: usage.input_tokens || 0,
              outputTokens: usage.output_tokens || 0,
              cacheReadInputTokens: usage.cache_read_input_tokens || 0,
              cacheCreationInputTokens: cacheCreationTokens(usage),
              webSearchRequests,
            }
            const speed = (usage as UsageLike).speed
            const key = usageRecordKey(identity)
            const increment = claimUsageIncrement(usageLedger, key, tokens)

            if (key !== null) {
              const existing = keyedUsageRecords.get(key)
              if (!existing) {
                keyedUsageRecords.set(key, {
                  date: messageDateKey,
                  model,
                  speed,
                  tokens: increment.total,
                })
              } else {
                existing.tokens = increment.total
                if (messageDateKey < existing.date) existing.date = messageDateKey
                if (model < existing.model) existing.model = model
                if (speed && (!existing.speed || speed > existing.speed)) {
                  existing.speed = speed
                }
              }
            } else {
              const bucketKey = `${messageDateKey}\0${model}`
              let bucket = unkeyedModelBuckets.get(bucketKey)
              if (!bucket) {
                bucket = {
                  date: messageDateKey,
                  model,
                  inputTokens: 0,
                  outputTokens: 0,
                  cacheReadInputTokens: 0,
                  cacheCreationInputTokens: 0,
                  webSearchRequests: 0,
                  costUSD: 0,
                }
                unkeyedModelBuckets.set(bucketKey, bucket)
              }
              bucket.inputTokens += increment.delta.inputTokens
              bucket.outputTokens += increment.delta.outputTokens
              bucket.cacheReadInputTokens += increment.delta.cacheReadInputTokens
              bucket.cacheCreationInputTokens += increment.delta.cacheCreationInputTokens
              bucket.webSearchRequests += increment.delta.webSearchRequests
              const recordCost = estimateCostUSD(model, increment.total, speed)
              if (recordCost !== null) {
                bucket.costUSD += recordCost
              }
            }
          }
        }
      }
    }
  }

  // Finalize deduplicated keyed records and unkeyed buckets in deterministic (date, model) order
  // so direct scan and the local SQLite activity index produce identical totals and dollars.
  const dailyModelBuckets = new Map<
    string,
    {
      date: string
      model: string
      inputTokens: number
      outputTokens: number
      cacheReadInputTokens: number
      cacheCreationInputTokens: number
      webSearchRequests: number
      costUSD: number
    }
  >()
  const getDailyModelBucket = (date: string, model: string) => {
    const bucketKey = `${date}\0${model}`
    let bucket = dailyModelBuckets.get(bucketKey)
    if (!bucket) {
      bucket = {
        date,
        model,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        webSearchRequests: 0,
        costUSD: 0,
      }
      dailyModelBuckets.set(bucketKey, bucket)
    }
    return bucket
  }

  const sortedKeyedEntries = Array.from(keyedUsageRecords.entries()).sort(
    ([leftKey], [rightKey]) => (leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0),
  )
  for (const [, entry] of sortedKeyedEntries) {
    const bucket = getDailyModelBucket(entry.date, entry.model)
    bucket.inputTokens += entry.tokens.inputTokens
    bucket.outputTokens += entry.tokens.outputTokens
    bucket.cacheReadInputTokens += entry.tokens.cacheReadInputTokens
    bucket.cacheCreationInputTokens += entry.tokens.cacheCreationInputTokens
    bucket.webSearchRequests += entry.tokens.webSearchRequests
    // A model with no published rates (every third-party provider) contributes tokens but
    // no dollars — a null must never be folded in as a zero.
    const totalCost = estimateCostUSD(entry.model, entry.tokens, entry.speed)
    if (totalCost !== null) {
      bucket.costUSD += totalCost
    }
  }

  for (const entry of unkeyedModelBuckets.values()) {
    const bucket = getDailyModelBucket(entry.date, entry.model)
    bucket.inputTokens += entry.inputTokens
    bucket.outputTokens += entry.outputTokens
    bucket.cacheReadInputTokens += entry.cacheReadInputTokens
    bucket.cacheCreationInputTokens += entry.cacheCreationInputTokens
    bucket.webSearchRequests += entry.webSearchRequests
    bucket.costUSD += entry.costUSD
  }

  const sortedDailyModelBuckets = Array.from(dailyModelBuckets.values()).sort(
    (left, right) =>
      left.date < right.date
        ? -1
        : left.date > right.date
          ? 1
          : left.model < right.model
            ? -1
            : left.model > right.model
              ? 1
              : 0,
  )
  for (const bucket of sortedDailyModelBuckets) {
    if (!modelUsageAgg[bucket.model]) {
      modelUsageAgg[bucket.model] = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheCreationInputTokens: 0,
        webSearchRequests: 0,
        costUSD: 0,
        contextWindow: 0,
        maxOutputTokens: 0,
      }
    }
    modelUsageAgg[bucket.model]!.inputTokens += bucket.inputTokens
    modelUsageAgg[bucket.model]!.outputTokens += bucket.outputTokens
    modelUsageAgg[bucket.model]!.cacheReadInputTokens += bucket.cacheReadInputTokens
    modelUsageAgg[bucket.model]!.cacheCreationInputTokens += bucket.cacheCreationInputTokens
    modelUsageAgg[bucket.model]!.webSearchRequests += bucket.webSearchRequests
    modelUsageAgg[bucket.model]!.costUSD += bucket.costUSD

    // Track daily tokens per model
    const totalTokens =
      bucket.inputTokens +
      bucket.outputTokens +
      bucket.cacheReadInputTokens +
      bucket.cacheCreationInputTokens
    if (totalTokens > 0) {
      const dayTokens = dailyModelTokensMap.get(bucket.date) || {}
      dayTokens[bucket.model] = (dayTokens[bucket.model] || 0) + totalTokens
      dailyModelTokensMap.set(bucket.date, dayTokens)
    }
  }

  for (const [date, sessionIds] of dailySessionIdsMap) {
    getDailyActivity(date).sessionCount = sessionIds.size
  }

  return {
    dailyActivity: Array.from(dailyActivityMap.values()).sort((a, b) =>
      a.date.localeCompare(b.date),
    ),
    dailyModelTokens: Array.from(dailyModelTokensMap.entries())
      .map(([date, tokensByModel]) => ({ date, tokensByModel }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    modelUsage: modelUsageAgg,
    toolUsage: Object.fromEntries(toolUsageMap),
    skillUsage: Object.fromEntries(skillUsageMap),
    sessionStats: sessions,
    hourCounts: Object.fromEntries(hourCounts),
    totalMessages,
    totalSpeculationTimeSavedMs,
    ...(feature('SHOT_STATS') && shotDistributionMap
      ? { shotDistribution: Object.fromEntries(shotDistributionMap) }
      : {}),
  }
}

/**
 * Depth a `subagents/` tree is walked. Plain subagents sit directly under it; a workflow nests
 * them one group directory deeper. The bound keeps an unexpected deep tree from turning file
 * discovery into a full filesystem walk.
 */
const SUBAGENT_SCAN_MAX_DEPTH = 3

/** Every `agent-*.jsonl` beneath one session's `subagents/` directory, at any nesting level. */
async function collectSubagentFiles(
  directory: string,
  depth = 1,
): Promise<string[]> {
  const fs = getFsImplementation()
  let entries
  try {
    entries = await fs.readdir(directory)
  } catch {
    // No subagents directory for this session, or it became unreadable — nothing to collect.
    return []
  }

  const files: string[] = []
  const nestedDirs: string[] = []
  for (const dirent of entries) {
    if (dirent.isFile()) {
      if (dirent.name.startsWith('agent-') && dirent.name.endsWith('.jsonl')) {
        files.push(join(directory, dirent.name))
      }
      continue
    }
    if (dirent.isDirectory() && depth < SUBAGENT_SCAN_MAX_DEPTH) {
      nestedDirs.push(join(directory, dirent.name))
    }
  }
  const nested = await Promise.all(
    nestedDirs.map(nestedDir => collectSubagentFiles(nestedDir, depth + 1)),
  )
  return [...files, ...nested.flat()]
}

/**
 * Get all session files from all project directories.
 * Includes both main session files and subagent transcript files.
 */
async function getAllSessionFiles(): Promise<string[]> {
  const projectsDir = getProjectsDir()
  const fs = getFsImplementation()

  // Get all project directories
  let allEntries
  try {
    allEntries = await fs.readdir(projectsDir)
  } catch (e) {
    if (isENOENT(e)) return []
    throw e
  }
  const projectDirs = allEntries
    .filter(dirent => dirent.isDirectory())
    .map(dirent => join(projectsDir, dirent.name))

  // Collect all session files from all projects in parallel
  const projectResults = await Promise.all(
    projectDirs.map(async projectDir => {
      try {
        const entries = await fs.readdir(projectDir)

        // Collect main session files (*.jsonl directly in project dir)
        const mainFiles = entries
          .filter(dirent => dirent.isFile() && dirent.name.endsWith('.jsonl'))
          .map(dirent => join(projectDir, dirent.name))

        // Collect subagent files from session subdirectories in parallel.
        // Structure: {projectDir}/{sessionId}/subagents/agent-{agentId}.jsonl, plus workflow
        // agents one group deeper at subagents/workflows/{workflowId}/agent-{agentId}.jsonl.
        const sessionDirs = entries.filter(dirent => dirent.isDirectory())
        const subagentResults = await Promise.all(
          sessionDirs.map(sessionDir =>
            collectSubagentFiles(join(projectDir, sessionDir.name, 'subagents')),
          ),
        )

        return [...mainFiles, ...subagentResults.flat()]
      } catch (error) {
        logForDebugging(
          `Failed to read project directory ${projectDir}: ${errorMessage(error)}`,
        )
        return []
      }
    }),
  )

  return projectResults.flat()
}

/**
 * Convert a PersistedStatsCache to ClaudeCodeStats by computing derived fields.
 */
function cacheToStats(
  cache: PersistedStatsCache,
  todayStats: ProcessedStats | null,
): ClaudeCodeStats {
  // Merge cache with today's stats
  const dailyActivityMap = new Map<string, DailyActivity>()
  for (const day of cache.dailyActivity) {
    dailyActivityMap.set(day.date, { ...day })
  }
  if (todayStats) {
    for (const day of todayStats.dailyActivity) {
      const existing = dailyActivityMap.get(day.date)
      if (existing) {
        existing.messageCount += day.messageCount
        existing.sessionCount += day.sessionCount
        existing.toolCallCount += day.toolCallCount
      } else {
        dailyActivityMap.set(day.date, { ...day })
      }
    }
  }

  const dailyModelTokensMap = new Map<string, { [model: string]: number }>()
  for (const day of cache.dailyModelTokens) {
    dailyModelTokensMap.set(day.date, { ...day.tokensByModel })
  }
  if (todayStats) {
    for (const day of todayStats.dailyModelTokens) {
      const existing = dailyModelTokensMap.get(day.date)
      if (existing) {
        for (const [model, tokens] of Object.entries(day.tokensByModel)) {
          existing[model] = (existing[model] || 0) + tokens
        }
      } else {
        dailyModelTokensMap.set(day.date, { ...day.tokensByModel })
      }
    }
  }

  // Merge model usage
  const modelUsage = { ...cache.modelUsage }
  if (todayStats) {
    for (const [model, usage] of Object.entries(todayStats.modelUsage)) {
      if (modelUsage[model]) {
        modelUsage[model] = {
          inputTokens: modelUsage[model]!.inputTokens + usage.inputTokens,
          outputTokens: modelUsage[model]!.outputTokens + usage.outputTokens,
          cacheReadInputTokens:
            modelUsage[model]!.cacheReadInputTokens +
            usage.cacheReadInputTokens,
          cacheCreationInputTokens:
            modelUsage[model]!.cacheCreationInputTokens +
            usage.cacheCreationInputTokens,
          webSearchRequests:
            modelUsage[model]!.webSearchRequests + usage.webSearchRequests,
          costUSD: modelUsage[model]!.costUSD + usage.costUSD,
          contextWindow: Math.max(
            modelUsage[model]!.contextWindow,
            usage.contextWindow,
          ),
          maxOutputTokens: Math.max(
            modelUsage[model]!.maxOutputTokens,
            usage.maxOutputTokens,
          ),
        }
      } else {
        modelUsage[model] = { ...usage }
      }
    }
  }

  const toolUsage = mergeUsageCounts(cache.toolUsage, todayStats?.toolUsage)
  const skillUsage = mergeUsageCounts(cache.skillUsage, todayStats?.skillUsage)

  // Merge hour counts
  const hourCountsMap = new Map<number, number>()
  for (const [hour, count] of Object.entries(cache.hourCounts)) {
    hourCountsMap.set(parseInt(hour, 10), count)
  }
  if (todayStats) {
    for (const [hour, count] of Object.entries(todayStats.hourCounts)) {
      const hourNum = parseInt(hour, 10)
      hourCountsMap.set(hourNum, (hourCountsMap.get(hourNum) || 0) + count)
    }
  }

  // Calculate derived stats
  const dailyActivityArray = Array.from(dailyActivityMap.values()).sort(
    (a, b) => a.date.localeCompare(b.date),
  )
  const streaks = calculateStreaks(dailyActivityArray)

  const dailyModelTokens = Array.from(dailyModelTokensMap.entries())
    .map(([date, tokensByModel]) => ({ date, tokensByModel }))
    .sort((a, b) => a.date.localeCompare(b.date))

  // Compute session aggregates: combine cache aggregates with today's stats
  const totalSessions =
    cache.totalSessions + (todayStats?.sessionStats.length || 0)
  const totalMessages = cache.totalMessages + (todayStats?.totalMessages || 0)

  // Find longest session (compare cache's longest with today's sessions)
  let longestSession = cache.longestSession
  if (todayStats) {
    for (const session of todayStats.sessionStats) {
      if (isLongerSession(session, longestSession)) {
        longestSession = session
      }
    }
  }

  // Find first/last session dates
  let firstSessionDate = cache.firstSessionDate
  let lastSessionDate: string | null = null
  if (todayStats) {
    for (const session of todayStats.sessionStats) {
      if (!firstSessionDate || session.timestamp < firstSessionDate) {
        firstSessionDate = session.timestamp
      }
      if (!lastSessionDate || session.timestamp > lastSessionDate) {
        lastSessionDate = session.timestamp
      }
    }
  }
  // If no today sessions, derive lastSessionDate from dailyActivity
  if (!lastSessionDate && dailyActivityArray.length > 0) {
    lastSessionDate = dailyActivityArray.at(-1)!.date
  }

  const peakActivityDay =
    dailyActivityArray.length > 0
      ? dailyActivityArray.reduce((max, d) =>
          d.messageCount > max.messageCount ? d : max,
        ).date
      : null

  const peakActivityHour =
    hourCountsMap.size > 0
      ? Array.from(hourCountsMap.entries()).reduce((max, [hour, count]) =>
          count > max[1] ? [hour, count] : max,
        )[0]
      : null

  const totalDays = countUtcCalendarDaysInclusive(firstSessionDate, lastSessionDate)

  const totalSpeculationTimeSavedMs =
    cache.totalSpeculationTimeSavedMs +
    (todayStats?.totalSpeculationTimeSavedMs || 0)

  const result: ClaudeCodeStats = {
    totalSessions,
    totalMessages,
    totalDays,
    activeDays: dailyActivityMap.size,
    streaks,
    dailyActivity: dailyActivityArray,
    dailyModelTokens,
    longestSession,
    modelUsage,
    unpricedModels: collectUnpricedModels(modelUsage),
    toolUsage,
    skillUsage,
    firstSessionDate,
    lastSessionDate,
    peakActivityDay,
    peakActivityHour,
    totalSpeculationTimeSavedMs,
  }

  if (feature('SHOT_STATS')) {
    const shotDistribution: { [shotCount: number]: number } = {
      ...(cache.shotDistribution || {}),
    }
    if (todayStats?.shotDistribution) {
      for (const [count, sessions] of Object.entries(
        todayStats.shotDistribution,
      )) {
        const key = parseInt(count, 10)
        shotDistribution[key] = (shotDistribution[key] || 0) + sessions
      }
    }
    result.shotDistribution = shotDistribution
    const totalWithShots = Object.values(shotDistribution).reduce(
      (sum, n) => sum + n,
      0,
    )
    result.oneShotRate =
      totalWithShots > 0
        ? Math.round(((shotDistribution[1] || 0) / totalWithShots) * 100)
        : 0
  }

  return result
}

/**
 * Aggregates stats from all Claude Code sessions across all projects.
 * Uses a disk cache to avoid reprocessing historical data.
 */
export async function aggregateClaudeCodeStats(): Promise<ClaudeCodeStats> {
  const allSessionFiles = await getAllSessionFiles()

  if (allSessionFiles.length === 0) {
    return getEmptyStats()
  }

  // Use lock to prevent race conditions with background cache updates
  const updatedCache = await withStatsCacheLock(async () => {
    // Load the cache
    const cache = await loadStatsCache()
    const yesterday = getYesterdayDateString()

    // Determine what needs to be processed
    // - If no cache: process everything up to yesterday, then today separately
    // - If cache exists: process from day after lastComputedDate to yesterday, then today
    let result = cache

    if (!cache.lastComputedDate) {
      // No cache - process all historical data (everything before today)
      logForDebugging('Stats cache empty, processing all historical data')
      const historicalStats = await processSessionFiles(allSessionFiles, {
        toDate: yesterday,
      })

      if (
        historicalStats.sessionStats.length > 0 ||
        historicalStats.dailyActivity.length > 0
      ) {
        result = mergeCacheWithNewStats(cache, historicalStats, yesterday)
        await saveStatsCache(result)
      }
    } else if (isDateBefore(cache.lastComputedDate, yesterday)) {
      // Cache is stale - process new days
      // Process from day after lastComputedDate to yesterday
      const nextDay = getNextDay(cache.lastComputedDate)
      logForDebugging(
        `Stats cache stale (${cache.lastComputedDate}), processing ${nextDay} to ${yesterday}`,
      )
      const newStats = await processSessionFiles(allSessionFiles, {
        fromDate: nextDay,
        toDate: yesterday,
      })

      if (
        newStats.sessionStats.length > 0 ||
        newStats.dailyActivity.length > 0
      ) {
        result = mergeCacheWithNewStats(cache, newStats, yesterday)
        await saveStatsCache(result)
      } else {
        // No new data, but update lastComputedDate
        result = { ...cache, lastComputedDate: yesterday }
        await saveStatsCache(result)
      }
    }

    return result
  })

  // Always process today's data live (it's incomplete)
  // This doesn't need to be in the lock since it doesn't modify the cache
  const today = getTodayDateString()
  const todayStats = await processSessionFiles(allSessionFiles, {
    fromDate: today,
    toDate: today,
  })

  // Combine cache with today's stats
  return cacheToStats(updatedCache, todayStats)
}

export type StatsDateRange = '7d' | '30d' | 'all'

export type ResolvedStatsDateRange = {
  fromDate?: string
  toDate?: string
}

const UTC_DAY_MS = 24 * 60 * 60 * 1000

export function countUtcCalendarDaysInclusive(
  first: string | null,
  last: string | null,
): number {
  if (!first || !last) return 0
  const firstDate = new Date(first)
  const lastDate = new Date(last)
  if (Number.isNaN(firstDate.getTime()) || Number.isNaN(lastDate.getTime())) return 0
  const firstDay = Date.UTC(
    firstDate.getUTCFullYear(),
    firstDate.getUTCMonth(),
    firstDate.getUTCDate(),
  )
  const lastDay = Date.UTC(
    lastDate.getUTCFullYear(),
    lastDate.getUTCMonth(),
    lastDate.getUTCDate(),
  )
  if (lastDay < firstDay) return 0
  return Math.floor((lastDay - firstDay) / UTC_DAY_MS) + 1
}

export function resolveStatsDateRange(
  range: StatsDateRange,
  now: Date = new Date(),
): ResolvedStatsDateRange {
  if (range === 'all') return {}
  const daysBack = range === '7d' ? 7 : 30
  const fromDate = new Date(now)
  fromDate.setUTCDate(now.getUTCDate() - daysBack + 1)
  return {
    fromDate: toDateString(fromDate),
    toDate: toDateString(now),
  }
}

/**
 * Aggregates stats for a specific date range.
 * For 'all', uses the cached aggregation. For other ranges, processes files directly.
 */
export async function aggregateClaudeCodeStatsForRange(
  range: StatsDateRange,
  options: { now?: Date } = {},
): Promise<ClaudeCodeStats> {
  if (range === 'all') {
    return aggregateClaudeCodeStats()
  }

  const allSessionFiles = await getAllSessionFiles()
  if (allSessionFiles.length === 0) {
    return getEmptyStats()
  }

  // Calculate fromDate based on range
  const { fromDate: fromDateStr, toDate: toDateStr } = resolveStatsDateRange(
    range,
    options.now ?? new Date(),
  )

  // Process session files for the date range
  const stats = await processSessionFiles(allSessionFiles, {
    fromDate: fromDateStr,
    toDate: toDateStr,
  })

  return processedStatsToClaudeCodeStats(stats, options.now ?? new Date())
}

/**
 * Convert ProcessedStats to ClaudeCodeStats.
 * Used for filtered date ranges that bypass the cache.
 */
export function processedStatsToClaudeCodeStats(
  stats: ProcessedStats,
  now: Date = new Date(),
  options: { shotStatsEnabled?: boolean } = {},
): ClaudeCodeStats {
  const dailyActivitySorted = stats.dailyActivity
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))
  const dailyModelTokensSorted = stats.dailyModelTokens
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date))

  // Calculate streaks from daily activity
  const streaks = calculateStreaks(dailyActivitySorted, now)

  // Find longest session
  let longestSession: SessionStats | null = null
  for (const session of stats.sessionStats) {
    if (isLongerSession(session, longestSession)) {
      longestSession = session
    }
  }

  // Find first/last session dates
  let firstSessionDate: string | null = null
  let lastSessionDate: string | null = null
  for (const session of stats.sessionStats) {
    if (!firstSessionDate || session.timestamp < firstSessionDate) {
      firstSessionDate = session.timestamp
    }
    if (!lastSessionDate || session.timestamp > lastSessionDate) {
      lastSessionDate = session.timestamp
    }
  }

  // Peak activity day
  const peakActivityDay =
    dailyActivitySorted.length > 0
      ? dailyActivitySorted.reduce((max, d) =>
          d.messageCount > max.messageCount ? d : max,
        ).date
      : null

  // Peak activity hour
  const hourEntries = Object.entries(stats.hourCounts)
  const peakActivityHour =
    hourEntries.length > 0
      ? parseInt(
          hourEntries.reduce((max, [hour, count]) =>
            count > parseInt(max[1].toString()) ? [hour, count] : max,
          )[0],
          10,
        )
      : null

  // Total days in range
  const totalDays = countUtcCalendarDaysInclusive(firstSessionDate, lastSessionDate)

  const result: ClaudeCodeStats = {
    totalSessions: stats.sessionStats.length,
    totalMessages: stats.totalMessages,
    totalDays,
    activeDays: stats.dailyActivity.length,
    streaks,
    dailyActivity: dailyActivitySorted,
    dailyModelTokens: dailyModelTokensSorted,
    longestSession,
    modelUsage: stats.modelUsage,
    unpricedModels: collectUnpricedModels(stats.modelUsage),
    toolUsage: stats.toolUsage,
    skillUsage: stats.skillUsage,
    firstSessionDate,
    lastSessionDate,
    peakActivityDay,
    peakActivityHour,
    totalSpeculationTimeSavedMs: stats.totalSpeculationTimeSavedMs,
  }

  let shotStatsEnabled = options.shotStatsEnabled === true
  if (options.shotStatsEnabled === undefined && feature('SHOT_STATS')) {
    shotStatsEnabled = true
  }
  if (shotStatsEnabled && stats.shotDistribution) {
    result.shotDistribution = stats.shotDistribution
    const totalWithShots = Object.values(stats.shotDistribution).reduce(
      (sum, n) => sum + n,
      0,
    )
    result.oneShotRate =
      totalWithShots > 0
        ? Math.round(((stats.shotDistribution[1] || 0) / totalWithShots) * 100)
        : 0
  }

  return result
}

/**
 * Get the next day after a given date string (YYYY-MM-DD format).
 */
function getNextDay(dateStr: string): string {
  const date = new Date(`${dateStr}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return toDateString(date)
}

function calculateStreaks(
  dailyActivity: DailyActivity[],
  now: Date = new Date(),
): StreakInfo {
  if (dailyActivity.length === 0) {
    return {
      currentStreak: 0,
      longestStreak: 0,
      currentStreakStart: null,
      longestStreakStart: null,
      longestStreakEnd: null,
    }
  }

  const today = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ))

  // Calculate current streak (working backwards from today)
  let currentStreak = 0
  let currentStreakStart: string | null = null
  const checkDate = new Date(today)

  // Build a set of active dates for quick lookup
  const activeDates = new Set(dailyActivity.map(d => d.date))

  while (true) {
    const dateStr = toDateString(checkDate)
    if (!activeDates.has(dateStr)) {
      break
    }
    currentStreak++
    currentStreakStart = dateStr
    checkDate.setUTCDate(checkDate.getUTCDate() - 1)
  }

  // Calculate longest streak
  let longestStreak = 0
  let longestStreakStart: string | null = null
  let longestStreakEnd: string | null = null

  if (dailyActivity.length > 0) {
    const sortedDates = Array.from(activeDates).sort()
    let tempStreak = 1
    let tempStart = sortedDates[0]!

    for (let i = 1; i < sortedDates.length; i++) {
      const prevDate = new Date(sortedDates[i - 1]!)
      const currDate = new Date(sortedDates[i]!)

      const dayDiff = Math.round(
        (currDate.getTime() - prevDate.getTime()) / (1000 * 60 * 60 * 24),
      )

      if (dayDiff === 1) {
        tempStreak++
      } else {
        if (tempStreak > longestStreak) {
          longestStreak = tempStreak
          longestStreakStart = tempStart
          longestStreakEnd = sortedDates[i - 1]!
        }
        tempStreak = 1
        tempStart = sortedDates[i]!
      }
    }

    // Check final streak
    if (tempStreak > longestStreak) {
      longestStreak = tempStreak
      longestStreakStart = tempStart
      longestStreakEnd = sortedDates.at(-1)!
    }
  }

  return {
    currentStreak,
    longestStreak,
    currentStreakStart,
    longestStreakStart,
    longestStreakEnd,
  }
}

/**
 * Extract the shot count from PR attribution text in a `gh pr create` Bash call.
 * The attribution format is: "N-shotted by model-name"
 * Returns the shot count, or null if not found.
 */
function extractShotCountFromMessages(
  messages: TranscriptMessage[],
): number | null {
  for (const m of messages) {
    if (m.type !== 'assistant') continue
    const shotCount = extractShotCountFromAssistantContent(m.message?.content)
    if (shotCount !== null) return shotCount
  }
  return null
}

// Transcript message types — must match isTranscriptMessage() in sessionStorage.ts.
// The canonical dateKey (see processSessionFiles) reads mainMessages[0].timestamp,
// where mainMessages = entries.filter(isTranscriptMessage).filter(!isSidechain).
// This peek must extract the same value to be a safe skip optimization.
const TRANSCRIPT_MESSAGE_TYPES = new Set([
  'user',
  'assistant',
  'attachment',
  'system',
  'progress',
])

/**
 * Peeks at the head of a session file to get the session start date.
 * Uses a small 4 KB read to avoid loading the full file.
 *
 * Session files typically begin with non-transcript entries (`mode`,
 * `file-history-snapshot`, `attribution-snapshot`) before the first transcript
 * message, so we scan lines until we hit one. Each complete line is JSON-parsed
 * — naive string search is unsafe here because `file-history-snapshot` entries
 * embed a nested `snapshot.timestamp` carrying the *previous* session's date
 * (written by copyFileHistoryForResume), which would cause resumed sessions to
 * be miscategorised as old and silently dropped from stats.
 *
 * Returns a YYYY-MM-DD string, or null if no transcript message fits in the
 * head (caller falls through to the full read — safe default).
 */
export async function readSessionStartDate(
  filePath: string,
): Promise<string | null> {
  try {
    const fd = await open(filePath, 'r')
    try {
      const buf = Buffer.allocUnsafe(4096)
      const { bytesRead } = await fd.read(buf, 0, buf.length, 0)
      if (bytesRead === 0) return null
      const head = buf.toString('utf8', 0, bytesRead)

      // Only trust complete lines — the 4KB boundary may bisect a JSON entry.
      const lastNewline = head.lastIndexOf('\n')
      if (lastNewline < 0) return null

      for (const line of head.slice(0, lastNewline).split('\n')) {
        if (!line) continue
        let entry: {
          type?: unknown
          timestamp?: unknown
          isSidechain?: unknown
        }
        try {
          entry = jsonParse(line)
        } catch {
          continue
        }
        if (typeof entry.type !== 'string') continue
        if (!TRANSCRIPT_MESSAGE_TYPES.has(entry.type)) continue
        if (entry.isSidechain === true) continue
        if (typeof entry.timestamp !== 'string') return null
        const date = new Date(entry.timestamp)
        if (Number.isNaN(date.getTime())) return null
        return toDateString(date)
      }
      return null
    } finally {
      await fd.close()
    }
  } catch {
    return null
  }
}

function getEmptyStats(): ClaudeCodeStats {
  return {
    totalSessions: 0,
    totalMessages: 0,
    totalDays: 0,
    activeDays: 0,
    streaks: {
      currentStreak: 0,
      longestStreak: 0,
      currentStreakStart: null,
      longestStreakStart: null,
      longestStreakEnd: null,
    },
    dailyActivity: [],
    dailyModelTokens: [],
    longestSession: null,
    modelUsage: {},
    toolUsage: {},
    skillUsage: {},
    unpricedModels: [],
    firstSessionDate: null,
    lastSessionDate: null,
    peakActivityDay: null,
    peakActivityHour: null,
    totalSpeculationTimeSavedMs: 0,
  }
}
