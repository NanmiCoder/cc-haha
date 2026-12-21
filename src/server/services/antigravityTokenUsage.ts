/**
 * AntigravityTokenUsage — Read-only local scanner for Antigravity conversation
 * SQLite databases (`conversations/*.db`) and fallback `transcript*.jsonl` logs.
 *
 * Strictly read-only with respect to `~/.gemini/` and `~/.t3/`: NEVER writes to,
 * checkpoints, or mutates any Antigravity directory. Uses SQLite
 * `file://...?immutable=1` URIs when no active `-wal`/`-shm` sibling exists so
 * reading never touches disk.
 */

import { realpathSync, statSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { Database } from 'bun:sqlite'
import type { ModelUsage } from '../../entrypoints/agentSdkTypes.js'
import { logForDebugging } from '../../utils/debug.js'
import { getCcHahaDir } from '../../utils/envUtils.js'
import { errorMessage } from '../../utils/errors.js'
import {
  countUtcCalendarDaysInclusive,
  processedStatsToClaudeCodeStats,
  resolveStatsDateRange,
  type ClaudeCodeStats,
  type DailyActivity,
  type DailyModelTokens,
  type ProcessedStats,
  type SessionStats,
  type StatsDateRange,
  type StreakInfo,
} from '../../utils/stats.js'
import { isDateBefore, toDateString } from '../../utils/statsCache.js'
import {
  activeGapMs,
  estimateCostUSD,
  resolveModelCosts,
  type PricedTokens,
} from '../../utils/usageAccounting.js'
import type {
  RollingLocalTokenSummary,
  RollingModelTokenUsage,
} from './rollingTokenUsage.js'

const ANTIGRAVITY_GEMINI_SUBDIRS = [
  'antigravity',
  'antigravity-cli',
  'antigravity-ide',
  'antigravity-insiders',
  'antigravity-acp',
] as const

const T3_TIERS = ['userdata', 'dev'] as const
const MAX_SAFE_TOKENS = 1_000_000_000n
const MAX_PROTO_EPOCH_SECS = 32_503_680_000n // Year 3000 sanity bound
const HOT_FILE_GRACE_MS = 2_000
const SCAN_BATCH_SIZE = 4
const MAX_TRANSCRIPT_FALLBACK_BYTES = 64 * 1024 * 1024 // 64 MiB safety bound
const ANTIGRAVITY_DISK_CACHE_VERSION = 2
const ANTIGRAVITY_DISK_CACHE_FILENAME = 'antigravity-token-usage-v1.json'
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: false })

const EFFORT_PAREN_SUFFIX_RE = /\s*\((?:xhigh|high|medium|low|max|minimal|thinking)\)\s*$/i
const EFFORT_HYPHEN_SUFFIX_RE = /-(?:xhigh|high|medium|low|max|minimal|thinking)$/i

const ORCHESTRATOR_MODEL_ALIASES: Record<string, string> = {
  'gemini-pro-orchestrator': 'gemini-4-carbon',
  'gemini-pro-orchestrator-argon': 'gemini-4-argon',
  'gemini-pro-orchestrator-g1-pro': 'gemini-4-argon',
  'gemini-pro-orchestrator-neon': 'gemini-4-neon',
  'gemini-flash-worker-agy': 'gemini-4-hydrogen',
}

type ProtoField =
  | { fieldNum: number; kind: 'varint'; value: bigint }
  | { fieldNum: number; kind: 'bytes'; value: Uint8Array }

type ParsedStepUsage = {
  promptInput: number
  cacheWrite: number
  cacheRead: number
  billedOutput: number
  responseOutput: number | undefined
  thinking: number
}

type AgyGenInfo = {
  model: string | undefined
  lastStepIndex: number | undefined
  usage: ParsedStepUsage | undefined
}

export type AntigravityStepRecord = {
  timestampMs: number
  utcDate: string
  model: string
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}

export type AntigravitySessionScan = {
  sessionUuid: string
  firstTimestampMs: number | null
  lastTimestampMs: number | null
  activeDurationMs: number
  startHour: number | null
  steps: AntigravityStepRecord[]
}

export type AntigravityCandidate = {
  uuid: string
  key: string
  dbPath: string
  walPath: string
  transcriptFull: string
  transcriptCompact: string
}

export type AntigravityScanOptions = {
  now?: Date
  homeDir?: string
  roots?: string[]
  useCache?: boolean
}

type CachedSessionEntry = {
  stamp: string
  hotOnLastScan: boolean
  scan: AntigravitySessionScan
}

type PersistedDiskCache = {
  version: number
  entries: Record<string, { stamp: string; scan: AntigravitySessionScan }>
}

const sessionScanCache = new Map<string, CachedSessionEntry>()
const inFlightScans = new Map<string, Promise<AntigravitySessionScan[]>>()
let loadedDiskCachePath: string | null = null

export function clearAntigravityTokenUsageCache(): void {
  sessionScanCache.clear()
  inFlightScans.clear()
  loadedDiskCachePath = null
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve)
  })
}

// ─── Protobuf decoding ────────────────────────────────────────────────────────

function decodeVarint(buf: Uint8Array, offset: number): [bigint, number] | null {
  let result = 0n
  let pos = offset
  for (let count = 0; count < 10; count += 1) {
    if (pos >= buf.length) return null
    const byte = buf[pos]!
    pos += 1
    if (count === 9 && byte > 1) return null
    result |= BigInt(byte & 0x7f) << BigInt(count * 7)
    if ((byte & 0x80) === 0) {
      return [result, pos]
    }
  }
  return null
}

function parseProtoFields(buf: Uint8Array): ProtoField[] | null {
  const fields: ProtoField[] = []
  let offset = 0
  while (offset < buf.length) {
    const tagPair = decodeVarint(buf, offset)
    if (!tagPair) return null
    const [tag, nextOffset] = tagPair
    offset = nextOffset
    const fieldNumBig = tag >> 3n
    const wireType = Number(tag & 7n)
    if (fieldNumBig <= 0n || fieldNumBig > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null
    }
    const fieldNum = Number(fieldNumBig)

    if (wireType === 0) {
      const valPair = decodeVarint(buf, offset)
      if (!valPair) return null
      fields.push({ fieldNum, kind: 'varint', value: valPair[0] })
      offset = valPair[1]
    } else if (wireType === 2) {
      const lenPair = decodeVarint(buf, offset)
      if (!lenPair) return null
      const [lenBig, afterLen] = lenPair
      offset = afterLen
      const remaining = BigInt(buf.length - offset)
      if (lenBig < 0n || lenBig > remaining) return null
      const len = Number(lenBig)
      fields.push({ fieldNum, kind: 'bytes', value: buf.subarray(offset, offset + len) })
      offset += len
    } else if (wireType === 1) {
      if (buf.length - offset < 8) return null
      offset += 8
    } else if (wireType === 5) {
      if (buf.length - offset < 4) return null
      offset += 4
    } else {
      return null
    }
  }
  return fields
}

function findBytes(fields: readonly ProtoField[], fieldNum: number): Uint8Array | undefined {
  for (const field of fields) {
    if (field.fieldNum === fieldNum && field.kind === 'bytes') {
      return field.value
    }
  }
  return undefined
}

function findVarint(fields: readonly ProtoField[], fieldNum: number): bigint | undefined {
  for (const field of fields) {
    if (field.fieldNum === fieldNum && field.kind === 'varint') {
      return field.value
    }
  }
  return undefined
}

function decodeUtf8(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes)
}

function safeTok(value: bigint | undefined): number | undefined {
  if (value === undefined || value < 0n || value > MAX_SAFE_TOKENS) {
    return undefined
  }
  return Number(value)
}

/**
 * Canonicalize an Antigravity model string (`base` or human-readable `tiered`
 * like `"Claude Opus 5.5 (High)"` or `"Gemini 4 Neon (XHigh)"`) into a stable,
 * pricing- and merge-compatible model ID (e.g. `"claude-opus-5-5"`,
 * `"gemini-4-neon"`).
 */
export function prettyAntigravityModelName(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.toLowerCase() === 'unknown') return 'antigravity'

  const withoutPrefix = trimmed.replace(/^models\//i, '').trim()
  if (!withoutPrefix) return 'antigravity'

  if (withoutPrefix.toLowerCase().startsWith('model_placeholder_')) {
    return withoutPrefix
  }

  const directAlias = ORCHESTRATOR_MODEL_ALIASES[withoutPrefix.toLowerCase()]
  if (directAlias) return directAlias

  const withoutParenTier = withoutPrefix.replace(EFFORT_PAREN_SUFFIX_RE, '').trim()
  if (!withoutParenTier) return 'antigravity'

  let normalized = withoutParenTier
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')

  const normalizedAlias = ORCHESTRATOR_MODEL_ALIASES[normalized]
  if (normalizedAlias) return normalizedAlias

  normalized = normalized.replace(EFFORT_HYPHEN_SUFFIX_RE, '')

  // Align Claude model versions (`claude-opus-5.5` -> `claude-opus-5-5`) with
  // Claude Code transcripts and `MODEL_TIERS` in `usageAccounting.ts`.
  if (normalized.startsWith('claude-')) {
    normalized = normalized.replace(/(\d+)\.(\d+)/g, '$1-$2')
  }

  return normalized || 'antigravity'
}

function resolveAntigravityModel(inner: readonly ProtoField[]): string | undefined {
  const baseRaw = findBytes(inner, 19)
  const tieredRaw = findBytes(inner, 21)
  const base = baseRaw ? decodeUtf8(baseRaw).trim() || undefined : undefined
  const tiered = tieredRaw ? decodeUtf8(tieredRaw).trim() || undefined : undefined

  const orchestratorModel = base ? ORCHESTRATOR_MODEL_ALIASES[base.toLowerCase()] : undefined
  const filteredTiered = tiered && !(
    orchestratorModel &&
    (
      tiered.toLowerCase().includes('orchestrator') ||
      tiered.toLowerCase() === 'gemini-flash' ||
      tiered.toLowerCase() === 'gemini-flash-worker-agy'
    )
  )
    ? tiered
    : undefined

  for (const candidate of [filteredTiered, orchestratorModel, base]) {
    if (candidate && candidate.toLowerCase() !== 'unknown') {
      return prettyAntigravityModelName(candidate)
    }
  }
  return undefined
}

/**
 * Parse Antigravity protobuf `StepUsage` (used in `gen_metadata` f4 and `steps.metadata` f9):
 * - tag 1: Model Enum ID (NOT tokens — intentionally ignored)
 * - tag 2: fresh prompt input tokens
 * - tag 3: billed total output tokens (fallback when tag 10 is absent)
 * - tag 4: cache creation (write) tokens
 * - tag 5: cache read tokens
 * - tag 9: thinking / reasoning output tokens
 * - tag 10: visible response output tokens
 */
export function parseAntigravityStepUsage(usageBytes: Uint8Array): ParsedStepUsage | null {
  const fields = parseProtoFields(usageBytes)
  if (!fields) return null

  const promptInput = safeTok(findVarint(fields, 2))
  const billedOutput = safeTok(findVarint(fields, 3))
  const cacheWrite = safeTok(findVarint(fields, 4))
  const cacheRead = safeTok(findVarint(fields, 5))
  const thinking = safeTok(findVarint(fields, 9))
  const responseOutput = safeTok(findVarint(fields, 10))

  if (
    promptInput === undefined &&
    billedOutput === undefined &&
    cacheWrite === undefined &&
    cacheRead === undefined &&
    thinking === undefined &&
    responseOutput === undefined
  ) {
    return null
  }

  return {
    promptInput: promptInput ?? 0,
    cacheWrite: cacheWrite ?? 0,
    cacheRead: cacheRead ?? 0,
    billedOutput: billedOutput ?? 0,
    responseOutput,
    thinking: thinking ?? 0,
  }
}

function buildStepTokenCounts(usage: ParsedStepUsage): {
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
} | null {
  const outputTokens = usage.responseOutput !== undefined
    ? usage.responseOutput + usage.thinking
    : usage.billedOutput

  const inputTokens = usage.promptInput
  const cacheReadInputTokens = usage.cacheRead
  const cacheCreationInputTokens = usage.cacheWrite
  const total =
    inputTokens +
    outputTokens +
    cacheReadInputTokens +
    cacheCreationInputTokens

  if (total <= 0) return null
  return {
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    cacheCreationInputTokens,
  }
}

export function extractAntigravityGenInfo(buf: Uint8Array): AgyGenInfo | null {
  const root = parseProtoFields(buf)
  if (!root) return null
  const f1 = findBytes(root, 1)
  if (!f1) return null
  const inner = parseProtoFields(f1)
  if (!inner) return null

  const model = resolveAntigravityModel(inner)
  let lastStepIndex: number | undefined

  for (const field of inner) {
    if (field.fieldNum !== 20 || field.kind !== 'bytes') continue
    const kv = parseProtoFields(field.value)
    if (!kv) continue
    const keyBytes = findBytes(kv, 1)
    const valBytes = findBytes(kv, 2)
    if (!keyBytes || !valBytes) continue
    if (decodeUtf8(keyBytes) === 'last_step_index') {
      const parsed = Number.parseInt(decodeUtf8(valBytes).trim(), 10)
      if (Number.isSafeInteger(parsed)) {
        lastStepIndex = parsed
      }
    }
  }

  const f4 = findBytes(inner, 4)
  const usage = f4 ? parseAntigravityStepUsage(f4) ?? undefined : undefined

  if (!usage && !model) return null
  return { model, lastStepIndex, usage }
}

function parseProtoTimestampMs(tsBytes: Uint8Array): number | null {
  const fields = parseProtoFields(tsBytes)
  if (!fields) return null
  const secs = findVarint(fields, 1)
  if (secs === undefined || secs <= 0n || secs > MAX_PROTO_EPOCH_SECS) {
    return null
  }
  const nanosRaw = findVarint(fields, 2) ?? 0n
  const nanos = nanosRaw > 999_999_999n ? 999_999_999n : nanosRaw
  return Number(secs) * 1000 + Math.floor(Number(nanos) / 1_000_000)
}

// ─── Safe read-only SQLite access ─────────────────────────────────────────────

function hasActiveWalOrShmSync(dbPath: string): boolean {
  const check = (target: string): boolean => {
    try {
      const walStat = statSync(`${target}-wal`)
      if (walStat.isFile() && walStat.size > 0) return true
    } catch {
      // No active WAL file.
    }
    try {
      statSync(`${target}-shm`)
      return true
    } catch {
      return false
    }
  }
  if (check(dbPath)) return true
  try {
    const canonical = realpathSync(dbPath)
    if (canonical !== dbPath && check(canonical)) {
      return true
    }
  } catch {
    // Ignore realpath failure; caller handles missing/unreadable DB.
  }
  return false
}

function encodeSqliteImmutableUri(absPath: string): string {
  const normalized = absPath.replace(/\\/g, '/')
  const prefixed = normalized.startsWith('/') ? normalized : `/${normalized}`
  const encoded = prefixed.replace(/[^A-Za-z0-9\-_.~/:]/g, (char) =>
    Buffer.from(char, 'utf8')
      .reduce((acc, byte) => `${acc}%${byte.toString(16).toUpperCase().padStart(2, '0')}`, ''),
  )
  return `file://${encoded}?immutable=1`
}

function isRetryableSqliteReadError(error: unknown, isImmutable: boolean): boolean {
  const code = String((error as { code?: unknown })?.code ?? '').toUpperCase()
  const message = errorMessage(error).toLowerCase()
  if (
    code.includes('SQLITE_BUSY') ||
    code.includes('SQLITE_LOCKED') ||
    message.includes('database is locked') ||
    message.includes('database is busy')
  ) {
    return true
  }
  if (
    isImmutable &&
    (
      code.includes('SQLITE_CORRUPT') ||
      message.includes('malformed') ||
      message.includes('corrupt')
    )
  ) {
    return true
  }
  return false
}

function openAntigravityDbNormal(dbPath: string): Database {
  const db = new Database(dbPath, { readonly: true })
  try {
    db.exec('PRAGMA busy_timeout = 500')
    db.query('SELECT 1 FROM sqlite_master LIMIT 1').get()
    return db
  } catch (error) {
    try {
      db.close(false)
    } catch {
      // Ignore close error on failed open.
    }
    throw error
  }
}

function openAntigravityDb(dbPath: string): { db: Database; isImmutable: boolean } {
  if (!hasActiveWalOrShmSync(dbPath)) {
    const absPath = path.resolve(dbPath)
    const uri = encodeSqliteImmutableUri(absPath)
    try {
      const db = new Database(uri, { readonly: true })
      try {
        db.query('SELECT 1 FROM sqlite_master LIMIT 1').get()
        return { db, isImmutable: true }
      } catch {
        db.close(false)
      }
    } catch {
      // Fall back to standard read-only open below.
    }
  }
  return { db: openAntigravityDbNormal(dbPath), isImmutable: false }
}

function toUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  return null
}

function readAntigravityGenMetadata(
  db: Database,
  isImmutable: boolean,
): { genModels: Map<number, string>; stepMap: Map<number, AgyGenInfo> } {
  const genModels = new Map<number, string>()
  const stepMap = new Map<number, AgyGenInfo>()

  let rows: Array<{ idx: number; data: unknown }>
  try {
    rows = db.query('SELECT idx, data FROM gen_metadata ORDER BY idx').all() as Array<{
      idx: number
      data: unknown
    }>
  } catch (error) {
    if (isRetryableSqliteReadError(error, isImmutable)) throw error
    return { genModels, stepMap }
  }

  for (const row of rows) {
    const blob = toUint8Array(row.data)
    if (!blob) continue
    const info = extractAntigravityGenInfo(blob)
    if (!info) continue
    if (info.model) {
      genModels.set(row.idx, info.model)
    }
    if (info.usage && info.lastStepIndex !== undefined) {
      stepMap.set(info.lastStepIndex + 1, info)
    }
  }

  return { genModels, stepMap }
}

function readAntigravityStepsTable(
  db: Database,
  sessionUuid: string,
  genModels: ReadonlyMap<number, string>,
  isImmutable: boolean,
): Array<{
  timestampMs: number
  model: string | undefined
  inputTokens: number
  outputTokens: number
  cacheReadInputTokens: number
  cacheCreationInputTokens: number
}> | null {
  let rows: Array<{ metadata: unknown }>
  try {
    rows = db.query(
      'SELECT metadata FROM steps WHERE step_type = 15 AND status = 3 ORDER BY idx',
    ).all() as Array<{ metadata: unknown }>
  } catch (error) {
    if (isRetryableSqliteReadError(error, isImmutable)) throw error
    return null
  }

  const out: Array<{
    timestampMs: number
    model: string | undefined
    inputTokens: number
    outputTokens: number
    cacheReadInputTokens: number
    cacheCreationInputTokens: number
  }> = []
  let sawAnyStepUsage = false
  const sessionUuidLower = sessionUuid.toLowerCase()

  for (const row of rows) {
    const blob = toUint8Array(row.metadata)
    if (!blob) continue
    const meta = parseProtoFields(blob)
    if (!meta) continue
    const usageBytes = findBytes(meta, 9)
    if (!usageBytes) continue
    const parsedUsage = parseAntigravityStepUsage(usageBytes)
    if (!parsedUsage) continue
    sawAnyStepUsage = true

    // Skip forked steps replayed from another session.
    let model: string | undefined
    const genRefBytes = findBytes(meta, 20)
    if (genRefBytes) {
      const genRef = parseProtoFields(genRefBytes)
      if (genRef) {
        const srcBytes = findBytes(genRef, 4)
        if (srcBytes) {
          const src = decodeUtf8(srcBytes).trim()
          if (src && src.toLowerCase() !== sessionUuidLower) {
            continue
          }
        }
        // Proto3 omits scalar fields equal to default 0, so absent tag 3 means gen_idx 0.
        const genIdx = Number(findVarint(genRef, 3) ?? 0n)
        model = genModels.get(genIdx)
      }
    }

    const createdBytes = findBytes(meta, 1)
    if (!createdBytes) continue
    const timestampMs = parseProtoTimestampMs(createdBytes)
    if (timestampMs === null) continue

    const counts = buildStepTokenCounts(parsedUsage)
    if (!counts) continue

    out.push({
      timestampMs,
      model,
      ...counts,
    })
  }

  return sawAnyStepUsage ? out : null
}

// ─── Root & candidate discovery ───────────────────────────────────────────────

function resolveDefaultHomeDir(override?: string): string {
  if (override?.trim()) return path.resolve(override.trim())
  const envHome = process.env.HOME?.trim() || process.env.USERPROFILE?.trim()
  return envHome ? path.resolve(envHome) : os.homedir()
}

async function hasAntigravityStorage(baseDir: string): Promise<boolean> {
  for (const sub of ['conversations', 'brain']) {
    try {
      const info = await fs.stat(path.join(baseDir, sub))
      if (info.isDirectory()) return true
    } catch {
      // Directory missing.
    }
  }
  return false
}

export async function collectAntigravityUsageRoots(
  options: { homeDir?: string; roots?: string[] } = {},
): Promise<string[]> {
  if (options.roots !== undefined) {
    return deduplicateDirs(options.roots)
  }

  const candidateDirs: string[] = []
  // Only honor process-level CC_HAHA_ANTIGRAVITY_APP_DATA_DIR when callers did
  // not pass an explicit isolated `homeDir`.
  if (options.homeDir === undefined) {
    const configuredAppDataDir = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR?.trim()
    if (configuredAppDataDir) {
      candidateDirs.push(path.resolve(configuredAppDataDir))
    }
  }

  const homeDir = resolveDefaultHomeDir(options.homeDir)
  const geminiDir = path.join(homeDir, '.gemini')
  for (const sub of ANTIGRAVITY_GEMINI_SUBDIRS) {
    candidateDirs.push(path.join(geminiDir, sub))
  }

  for (const tier of T3_TIERS) {
    const t3Parent = path.join(homeDir, '.t3', tier, 'providers', 'antigravity')
    try {
      const entries = await fs.readdir(t3Parent, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        candidateDirs.push(path.join(t3Parent, entry.name, 'antigravity-acp'))
      }
    } catch {
      // Optional T3 Code profile dir missing.
    }
  }

  const existing: string[] = []
  for (const dir of candidateDirs) {
    if (await hasAntigravityStorage(dir)) {
      existing.push(dir)
    }
  }
  return deduplicateDirs(existing)
}

async function deduplicateDirs(dirs: readonly string[]): Promise<string[]> {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const dir of dirs) {
    const resolved = path.resolve(dir)
    let canonical = resolved
    try {
      canonical = await fs.realpath(resolved)
    } catch {
      // Keep resolved path when realpath fails.
    }
    if (!seen.has(canonical)) {
      seen.add(canonical)
      unique.push(resolved)
    }
  }
  return unique
}

async function statOptionalFile(
  filePath: string,
): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const info = await fs.stat(filePath)
    if (!info.isFile()) return null
    return { size: info.size, mtimeMs: info.mtimeMs }
  } catch {
    return null
  }
}

export async function collectAntigravityCandidates(
  roots: readonly string[],
  options: { cutoffMtimeMs?: number } = {},
): Promise<Array<{ candidate: AntigravityCandidate; stamp: string; hot: boolean }>> {
  const seenSessions = new Set<string>()
  const worklist: Array<{ candidate: AntigravityCandidate; stamp: string; hot: boolean }> = []
  const scanStartedMs = Date.now()
  const cutoffMtimeMs = options.cutoffMtimeMs

  for (const baseDir of roots) {
    const convDir = path.join(baseDir, 'conversations')
    const brainDir = path.join(baseDir, 'brain')
    const localSeen = new Set<string>()
    const uuids: string[] = []

    try {
      const convEntries = await fs.readdir(convDir, { withFileTypes: true })
      for (const entry of convEntries) {
        if ((!entry.isFile() && !entry.isSymbolicLink()) || !entry.name.toLowerCase().endsWith('.db')) {
          continue
        }
        const stem = entry.name.slice(0, -3)
        const key = stem.toLowerCase()
        if (stem && !localSeen.has(key)) {
          localSeen.add(key)
          uuids.push(stem)
        }
      }
    } catch {
      // Conversations dir may not exist.
    }

    try {
      const brainEntries = await fs.readdir(brainDir, { withFileTypes: true })
      for (const entry of brainEntries) {
        if (!entry.isDirectory()) continue
        const key = entry.name.toLowerCase()
        if (entry.name && !localSeen.has(key)) {
          localSeen.add(key)
          uuids.push(entry.name)
        }
      }
    } catch {
      // Brain dir may not exist.
    }

    uuids.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))

    for (const uuid of uuids) {
      const key = uuid.toLowerCase()
      if (seenSessions.has(key)) continue

      const dbPath = path.join(convDir, `${uuid}.db`)
      const walPath = `${dbPath}-wal`
      const logsDir = path.join(brainDir, uuid, '.system_generated', 'logs')
      const transcriptFull = path.join(logsDir, 'transcript_full.jsonl')
      const transcriptCompact = path.join(logsDir, 'transcript.jsonl')

      const [dbStat, walStat, fullStat, compactStat] = await Promise.all([
        statOptionalFile(dbPath),
        statOptionalFile(walPath),
        statOptionalFile(transcriptFull),
        statOptionalFile(transcriptCompact),
      ])

      if (!dbStat) continue

      const stats = [dbStat, walStat, fullStat, compactStat]
      let maxMtimeMs = 0
      for (const info of stats) {
        if (info && info.mtimeMs > maxMtimeMs) maxMtimeMs = info.mtimeMs
      }
      if (cutoffMtimeMs !== undefined && maxMtimeMs < cutoffMtimeMs) {
        continue
      }

      seenSessions.add(key)
      const hot = scanStartedMs - maxMtimeMs < HOT_FILE_GRACE_MS
      const stamp = stats
        .map((info) => (info ? `${info.size}:${Math.trunc(info.mtimeMs)}` : '-'))
        .join('|')

      worklist.push({
        candidate: {
          uuid,
          key,
          dbPath,
          walPath,
          transcriptFull,
          transcriptCompact,
        },
        stamp,
        hot,
      })
    }
  }

  return worklist
}

// ─── Regenerable incremental disk cache ───────────────────────────────────────

function getDiskCachePath(): string {
  return path.join(getCcHahaDir(), 'cache', ANTIGRAVITY_DISK_CACHE_FILENAME)
}

async function ensureDiskCacheLoaded(): Promise<string> {
  const cachePath = getDiskCachePath()
  if (loadedDiskCachePath === cachePath) return cachePath

  loadedDiskCachePath = cachePath
  try {
    const raw = await fs.readFile(cachePath, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<PersistedDiskCache>
    if (
      parsed.version !== ANTIGRAVITY_DISK_CACHE_VERSION ||
      !parsed.entries ||
      typeof parsed.entries !== 'object'
    ) {
      return cachePath
    }
    for (const [dbPath, entry] of Object.entries(parsed.entries)) {
      if (
        !entry ||
        typeof entry.stamp !== 'string' ||
        !entry.scan ||
        typeof entry.scan.sessionUuid !== 'string' ||
        !Array.isArray(entry.scan.steps)
      ) {
        continue
      }
      if (!sessionScanCache.has(dbPath)) {
        sessionScanCache.set(dbPath, {
          stamp: entry.stamp,
          hotOnLastScan: false,
          scan: entry.scan,
        })
      }
    }
  } catch {
    // Missing or corrupt regenerable cache — ignore and rebuild cleanly.
  }
  return cachePath
}

async function persistDiskCache(cachePath: string): Promise<void> {
  const entries: PersistedDiskCache['entries'] = {}
  for (const [dbPath, entry] of sessionScanCache) {
    if (entry.hotOnLastScan) continue
    entries[dbPath] = { stamp: entry.stamp, scan: entry.scan }
  }
  const payload: PersistedDiskCache = {
    version: ANTIGRAVITY_DISK_CACHE_VERSION,
    entries,
  }
  const tempPath = `${cachePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  try {
    await fs.mkdir(path.dirname(cachePath), { recursive: true })
    await fs.writeFile(tempPath, JSON.stringify(payload), 'utf-8')
    await fs.rename(tempPath, cachePath)
  } catch (error) {
    logForDebugging(
      `Failed to persist Antigravity token usage cache ${cachePath}: ${errorMessage(error)}`,
    )
    await fs.rm(tempPath, { force: true }).catch(() => undefined)
  }
}

// ─── Single-session scanning ──────────────────────────────────────────────────

async function scanTranscriptFallback(
  transcriptFull: string,
  transcriptCompact: string,
  stepMap: ReadonlyMap<number, AgyGenInfo>,
): Promise<AntigravityStepRecord[]> {
  // Prefer lightweight `transcript.jsonl` first (it carries the exact
  // `PLANNER_RESPONSE` step_index/status/created_at lines without multi-MB tool
  // outputs); fall back to `transcript_full.jsonl` when compact is missing,
  // empty, or yields no completed planner steps.
  const latestByStep = new Map<number, number>()
  for (const candidatePath of [transcriptCompact, transcriptFull]) {
    const fileInfo = await statOptionalFile(candidatePath)
    if (!fileInfo || fileInfo.size <= 0 || fileInfo.size > MAX_TRANSCRIPT_FALLBACK_BYTES) {
      continue
    }
    let raw: string
    try {
      raw = await fs.readFile(candidatePath, 'utf-8')
    } catch {
      continue
    }
    if (!raw.trim()) continue

    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || !trimmed.includes('PLANNER_RESPONSE')) continue
      let parsed: Record<string, unknown>
      try {
        parsed = JSON.parse(trimmed) as Record<string, unknown>
      } catch {
        continue
      }
      if (parsed.type !== 'PLANNER_RESPONSE') continue
      if (typeof parsed.status === 'string' && parsed.status !== 'DONE') continue
      if (typeof parsed.step_index !== 'number' || !Number.isInteger(parsed.step_index)) continue
      if (typeof parsed.created_at !== 'string') continue
      const timestampMs = Date.parse(parsed.created_at)
      if (!Number.isFinite(timestampMs)) continue
      latestByStep.set(parsed.step_index, timestampMs)
    }

    if (latestByStep.size > 0) break
  }

  if (latestByStep.size === 0) return []

  const orderedStepIndices = [...latestByStep.keys()].sort((a, b) => a - b)
  const out: AntigravityStepRecord[] = []
  let currentModel = 'antigravity'

  for (const stepIndex of orderedStepIndices) {
    const info = stepMap.get(stepIndex)
    if (!info?.usage) continue
    if (info.model) {
      currentModel = prettyAntigravityModelName(info.model)
    }
    const counts = buildStepTokenCounts(info.usage)
    if (!counts) continue
    const timestampMs = latestByStep.get(stepIndex)!
    out.push({
      timestampMs,
      utcDate: toDateString(new Date(timestampMs)),
      model: currentModel,
      ...counts,
    })
  }

  return out
}

async function tryScanSingleAntigravitySession(
  candidate: AntigravityCandidate,
): Promise<{ scan: AntigravitySessionScan; ok: boolean }> {
  const empty: AntigravitySessionScan = {
    sessionUuid: candidate.uuid,
    firstTimestampMs: null,
    lastTimestampMs: null,
    activeDurationMs: 0,
    startHour: null,
    steps: [],
  }

  let stepMap: Map<number, AgyGenInfo>
  let rawSteps: ReturnType<typeof readAntigravityStepsTable>

  const readFromDb = (db: Database, isImmutable: boolean) => {
    const { genModels, stepMap: map } = readAntigravityGenMetadata(db, isImmutable)
    const steps = readAntigravityStepsTable(db, candidate.uuid, genModels, isImmutable)
    return { stepMap: map, rawSteps: steps }
  }

  try {
    const opened = openAntigravityDb(candidate.dbPath)
    try {
      const result = readFromDb(opened.db, opened.isImmutable)
      stepMap = result.stepMap
      rawSteps = result.rawSteps
    } catch (error) {
      if (opened.isImmutable && isRetryableSqliteReadError(error, true)) {
        try {
          opened.db.close(false)
        } catch {
          // Ignore close error before retry.
        }
        const retryDb = openAntigravityDbNormal(candidate.dbPath)
        try {
          const result = readFromDb(retryDb, false)
          stepMap = result.stepMap
          rawSteps = result.rawSteps
        } finally {
          try {
            retryDb.close(false)
          } catch {
            // Ignore close error.
          }
        }
      } else {
        throw error
      }
    } finally {
      try {
        opened.db.close(false)
      } catch {
        // Already closed on retry path.
      }
    }
  } catch (error) {
    logForDebugging(
      `Failed to read Antigravity session DB ${candidate.dbPath}: ${errorMessage(error)}`,
    )
    return { scan: empty, ok: false }
  }

  let steps: AntigravityStepRecord[] = []
  if (rawSteps !== null) {
    let currentModel = 'antigravity'
    for (const step of rawSteps) {
      if (step.model) {
        currentModel = prettyAntigravityModelName(step.model)
      }
      steps.push({
        timestampMs: step.timestampMs,
        utcDate: toDateString(new Date(step.timestampMs)),
        model: currentModel,
        inputTokens: step.inputTokens,
        outputTokens: step.outputTokens,
        cacheReadInputTokens: step.cacheReadInputTokens,
        cacheCreationInputTokens: step.cacheCreationInputTokens,
      })
    }
  } else if (stepMap.size > 0) {
    steps = await scanTranscriptFallback(
      candidate.transcriptFull,
      candidate.transcriptCompact,
      stepMap,
    )
  }

  if (steps.length === 0) return { scan: empty, ok: true }

  let firstTimestampMs = steps[0]!.timestampMs
  let lastTimestampMs = steps[0]!.timestampMs
  let activeDurationMs = 0
  let previousMs: number | null = null

  for (const step of steps) {
    if (step.timestampMs < firstTimestampMs) firstTimestampMs = step.timestampMs
    if (step.timestampMs > lastTimestampMs) lastTimestampMs = step.timestampMs
    activeDurationMs += activeGapMs(previousMs, step.timestampMs)
    previousMs = step.timestampMs
  }

  return {
    ok: true,
    scan: {
      sessionUuid: candidate.uuid,
      firstTimestampMs,
      lastTimestampMs,
      activeDurationMs,
      startHour: new Date(firstTimestampMs).getHours(),
      steps,
    },
  }
}

export async function scanSingleAntigravitySession(
  candidate: AntigravityCandidate,
): Promise<AntigravitySessionScan> {
  const { scan } = await tryScanSingleAntigravitySession(candidate)
  return scan
}

async function scanAntigravitySessions(
  options: AntigravityScanOptions & { cutoffMtimeMs?: number } = {},
): Promise<AntigravitySessionScan[]> {
  const roots = await collectAntigravityUsageRoots(options)
  if (roots.length === 0) return []

  const useCache = options.useCache !== false
  const useDiskCache = useCache && options.roots === undefined && options.homeDir === undefined
  const cutoffBucket = options.cutoffMtimeMs !== undefined
    ? Math.floor(options.cutoffMtimeMs / 60_000)
    : 'all'
  const flightKey = `${roots.join('\0')}\x01${cutoffBucket}\x01${useCache ? '1' : '0'}`
  const existingFlight = inFlightScans.get(flightKey)
  if (existingFlight) return existingFlight

  const operation = (async (): Promise<AntigravitySessionScan[]> => {
    const diskCachePath = useDiskCache ? await ensureDiskCacheLoaded() : null
    const candidates = await collectAntigravityCandidates(roots, {
      cutoffMtimeMs: options.cutoffMtimeMs,
    })
    if (candidates.length === 0) return []

    const scans: AntigravitySessionScan[] = []
    const toScan: Array<{ candidate: AntigravityCandidate; stamp: string; hot: boolean }> = []
    const seenCacheKeys = new Set<string>()

    for (const item of candidates) {
      const cacheKey = item.candidate.dbPath
      seenCacheKeys.add(cacheKey)
      if (useCache) {
        const cached = sessionScanCache.get(cacheKey)
        if (cached && !cached.hotOnLastScan && !item.hot && cached.stamp === item.stamp) {
          if (cached.scan.steps.length > 0) scans.push(cached.scan)
          continue
        }
      }
      toScan.push(item)
    }

    let diskDirty = false
    for (let i = 0; i < toScan.length; i += SCAN_BATCH_SIZE) {
      if (i > 0) await yieldToEventLoop()
      const batch = toScan.slice(i, i + SCAN_BATCH_SIZE)
      const results = await Promise.all(
        batch.map(async (item) => ({
          item,
          result: await tryScanSingleAntigravitySession(item.candidate),
        })),
      )
      for (const { item, result } of results) {
        // Never cache failed DB reads: transient SQLITE_BUSY/EMFILE errors must
        // be retried on the next scan instead of poisoning the cache.
        if (useCache && result.ok) {
          sessionScanCache.set(item.candidate.dbPath, {
            stamp: item.stamp,
            hotOnLastScan: item.hot,
            scan: result.scan,
          })
          if (!item.hot) diskDirty = true
        }
        if (result.scan.steps.length > 0) scans.push(result.scan)
      }
    }

    // Prune deleted DB entries during full scans to keep memory and disk cache bounded.
    if (useDiskCache && options.cutoffMtimeMs === undefined) {
      for (const key of sessionScanCache.keys()) {
        if (!seenCacheKeys.has(key)) {
          sessionScanCache.delete(key)
          diskDirty = true
        }
      }
    }

    if (diskCachePath && diskDirty) {
      await persistDiskCache(diskCachePath)
    }

    return scans
  })()

  inFlightScans.set(flightKey, operation)
  try {
    return await operation
  } finally {
    if (inFlightScans.get(flightKey) === operation) {
      inFlightScans.delete(flightKey)
    }
  }
}

// ─── Activity stats & rolling token aggregation ──────────────────────────────

function isDateInRange(date: string, fromDate?: string, toDate?: string): boolean {
  if (fromDate && isDateBefore(date, fromDate)) return false
  if (toDate && isDateBefore(toDate, date)) return false
  return true
}

function emptyModelUsage(): ModelUsage {
  return {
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

export async function aggregateAntigravityActivityStats(
  range: StatsDateRange,
  options: AntigravityScanOptions = {},
): Promise<ClaudeCodeStats> {
  const now = options.now ?? new Date()
  const { fromDate, toDate } = resolveStatsDateRange(range, now)
  const cutoffMtimeMs = fromDate
    ? Date.parse(`${fromDate}T00:00:00.000Z`)
    : undefined

  const scans = await scanAntigravitySessions({
    ...options,
    cutoffMtimeMs,
  })

  const dailyActivityMap = new Map<string, DailyActivity>()
  const dailySessionIdsMap = new Map<string, Set<string>>()
  const dailyModelTokensMap = new Map<string, Record<string, number>>()
  const modelUsageAgg: Record<string, ModelUsage> = {}
  const sessionStats: SessionStats[] = []
  const hourCounts: Record<number, number> = {}
  let totalMessages = 0

  const getDailyActivity = (date: string): DailyActivity => {
    let entry = dailyActivityMap.get(date)
    if (!entry) {
      entry = { date, messageCount: 0, sessionCount: 0, toolCallCount: 0 }
      dailyActivityMap.set(date, entry)
    }
    return entry
  }

  for (const scan of scans) {
    if (scan.steps.length === 0 || scan.firstTimestampMs === null) continue

    const sessionStartDate = toDateString(new Date(scan.firstTimestampMs))
    if (isDateInRange(sessionStartDate, fromDate, toDate)) {
      sessionStats.push({
        sessionId: `antigravity:${scan.sessionUuid}`,
        duration: scan.activeDurationMs,
        messageCount: scan.steps.length,
        timestamp: new Date(scan.firstTimestampMs).toISOString(),
      })
      totalMessages += scan.steps.length
      if (scan.startHour !== null) {
        hourCounts[scan.startHour] = (hourCounts[scan.startHour] ?? 0) + 1
      }
    }

    for (const step of scan.steps) {
      if (!isDateInRange(step.utcDate, fromDate, toDate)) continue

      const daily = getDailyActivity(step.utcDate)
      daily.messageCount += 1
      let sessionsOnDay = dailySessionIdsMap.get(step.utcDate)
      if (!sessionsOnDay) {
        sessionsOnDay = new Set<string>()
        dailySessionIdsMap.set(step.utcDate, sessionsOnDay)
      }
      sessionsOnDay.add(scan.sessionUuid)

      const modelUsage = modelUsageAgg[step.model] ?? emptyModelUsage()
      modelUsage.inputTokens += step.inputTokens
      modelUsage.outputTokens += step.outputTokens
      modelUsage.cacheReadInputTokens += step.cacheReadInputTokens
      modelUsage.cacheCreationInputTokens += step.cacheCreationInputTokens

      const priced: PricedTokens = {
        inputTokens: step.inputTokens,
        outputTokens: step.outputTokens,
        cacheReadInputTokens: step.cacheReadInputTokens,
        cacheCreationInputTokens: step.cacheCreationInputTokens,
      }
      const stepCost = estimateCostUSD(step.model, priced)
      if (stepCost !== null) {
        modelUsage.costUSD += stepCost
      }
      modelUsageAgg[step.model] = modelUsage

      const stepTotal =
        step.inputTokens +
        step.outputTokens +
        step.cacheReadInputTokens +
        step.cacheCreationInputTokens
      if (stepTotal > 0) {
        const dayModels = dailyModelTokensMap.get(step.utcDate) ?? {}
        dayModels[step.model] = (dayModels[step.model] ?? 0) + stepTotal
        dailyModelTokensMap.set(step.utcDate, dayModels)
      }
    }
  }

  for (const [date, sessionIds] of dailySessionIdsMap) {
    getDailyActivity(date).sessionCount = sessionIds.size
  }

  const processed: ProcessedStats = {
    dailyActivity: [...dailyActivityMap.values()].sort((a, b) => a.date.localeCompare(b.date)),
    dailyModelTokens: [...dailyModelTokensMap.entries()]
      .map(([date, tokensByModel]) => ({ date, tokensByModel }))
      .sort((a, b) => a.date.localeCompare(b.date)),
    modelUsage: modelUsageAgg,
    toolUsage: {},
    skillUsage: {},
    sessionStats,
    hourCounts,
    totalMessages,
    totalSpeculationTimeSavedMs: 0,
  }

  return processedStatsToClaudeCodeStats(processed, now)
}

export async function aggregateAntigravityRollingTokens(
  options: AntigravityScanOptions & { windowHours?: number } = {},
): Promise<RollingLocalTokenSummary> {
  const windowHours = options.windowHours ?? 5
  const now = options.now ?? new Date()
  const nowMs = now.getTime()
  const cutoffMs = nowMs - windowHours * 60 * 60 * 1000

  const scans = await scanAntigravitySessions({
    ...options,
    cutoffMtimeMs: cutoffMs,
  })

  const modelMap = new Map<string, RollingModelTokenUsage>()
  const activeSessions = new Set<string>()
  let inputTokens = 0
  let outputTokens = 0
  let cacheReadTokens = 0
  let cacheCreationTokens = 0
  let turnCount = 0

  for (const scan of scans) {
    for (const step of scan.steps) {
      if (step.timestampMs < cutoffMs || step.timestampMs > nowMs + 60_000) {
        continue
      }
      const stepTotal =
        step.inputTokens +
        step.outputTokens +
        step.cacheReadInputTokens +
        step.cacheCreationInputTokens
      if (stepTotal <= 0) continue

      inputTokens += step.inputTokens
      outputTokens += step.outputTokens
      cacheReadTokens += step.cacheReadInputTokens
      cacheCreationTokens += step.cacheCreationInputTokens
      turnCount += 1
      activeSessions.add(scan.sessionUuid)

      const existing = modelMap.get(step.model) ?? {
        model: step.model,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        totalTokens: 0,
        turnCount: 0,
      }
      existing.inputTokens += step.inputTokens
      existing.outputTokens += step.outputTokens
      existing.cacheReadTokens += step.cacheReadInputTokens
      existing.cacheCreationTokens += step.cacheCreationInputTokens
      existing.totalTokens += stepTotal
      existing.turnCount += 1
      modelMap.set(step.model, existing)
    }
  }

  const byModel = [...modelMap.values()].sort((a, b) => b.totalTokens - a.totalTokens)
  const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens

  return {
    windowHours,
    since: new Date(cutoffMs).toISOString(),
    until: now.toISOString(),
    totalTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    turnCount,
    sessionCount: activeSessions.size,
    byModel,
  }
}

// ─── Merging helpers ──────────────────────────────────────────────────────────

function calculateMergedStreaks(
  dailyActivity: readonly DailyActivity[],
  now: Date,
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

  const activeDates = new Set(dailyActivity.map((day) => day.date))
  const today = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ))

  let currentStreak = 0
  let currentStreakStart: string | null = null
  const cursor = new Date(today)
  while (true) {
    const dateKey = toDateString(cursor)
    if (!activeDates.has(dateKey)) break
    currentStreak += 1
    currentStreakStart = dateKey
    cursor.setUTCDate(cursor.getUTCDate() - 1)
  }

  const sortedDates = [...activeDates].sort()
  let longestStreak = 1
  let longestStreakStart: string | null = sortedDates[0] ?? null
  let longestStreakEnd: string | null = sortedDates[0] ?? null
  let tempStreak = 1
  let tempStart = sortedDates[0]!

  for (let i = 1; i < sortedDates.length; i += 1) {
    const prevDate = new Date(sortedDates[i - 1]!)
    const currDate = new Date(sortedDates[i]!)
    const dayDiff = Math.round(
      (currDate.getTime() - prevDate.getTime()) / (1000 * 60 * 60 * 24),
    )
    if (dayDiff === 1) {
      tempStreak += 1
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
  if (tempStreak > longestStreak) {
    longestStreak = tempStreak
    longestStreakStart = tempStart
    longestStreakEnd = sortedDates.at(-1)!
  }

  return {
    currentStreak,
    longestStreak,
    currentStreakStart,
    longestStreakStart,
    longestStreakEnd,
  }
}

function isLongerSession(candidate: SessionStats | null, current: SessionStats | null): boolean {
  if (!candidate) return false
  if (!current) return true
  if (candidate.duration !== current.duration) {
    return candidate.duration > current.duration
  }
  return candidate.sessionId < current.sessionId
}

function mergeCountMaps(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>,
): Record<string, number> {
  const merged: Record<string, number> = { ...left }
  for (const [key, count] of Object.entries(right)) {
    if (count > 0) {
      merged[key] = (merged[key] ?? 0) + count
    }
  }
  return merged
}

export function mergeActivityStats(
  primary: ClaudeCodeStats,
  secondary: ClaudeCodeStats,
  now: Date = new Date(),
): ClaudeCodeStats {
  const dailyActivityMap = new Map<string, DailyActivity>()
  for (const source of [primary.dailyActivity, secondary.dailyActivity]) {
    for (const day of source) {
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
  const dailyActivity = [...dailyActivityMap.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  )

  const dailyModelTokensMap = new Map<string, Record<string, number>>()
  for (const source of [primary.dailyModelTokens, secondary.dailyModelTokens]) {
    for (const day of source) {
      const existing = dailyModelTokensMap.get(day.date) ?? {}
      for (const [model, tokens] of Object.entries(day.tokensByModel)) {
        if (tokens > 0) {
          existing[model] = (existing[model] ?? 0) + tokens
        }
      }
      if (Object.keys(existing).length > 0) {
        dailyModelTokensMap.set(day.date, existing)
      }
    }
  }
  const dailyModelTokens: DailyModelTokens[] = [...dailyModelTokensMap.entries()]
    .map(([date, tokensByModel]) => ({ date, tokensByModel }))
    .sort((a, b) => a.date.localeCompare(b.date))

  const modelUsage: Record<string, ModelUsage> = {}
  for (const source of [primary.modelUsage, secondary.modelUsage]) {
    for (const [model, usage] of Object.entries(source)) {
      const existing = modelUsage[model]
      if (existing) {
        existing.inputTokens += usage.inputTokens
        existing.outputTokens += usage.outputTokens
        existing.cacheReadInputTokens += usage.cacheReadInputTokens
        existing.cacheCreationInputTokens += usage.cacheCreationInputTokens
        existing.webSearchRequests += usage.webSearchRequests
        existing.costUSD += usage.costUSD
        existing.contextWindow = Math.max(existing.contextWindow, usage.contextWindow)
        existing.maxOutputTokens = Math.max(existing.maxOutputTokens, usage.maxOutputTokens)
      } else {
        modelUsage[model] = { ...usage }
      }
    }
  }

  const unpricedModels = Object.entries(modelUsage)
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

  const longestSession = isLongerSession(secondary.longestSession, primary.longestSession)
    ? secondary.longestSession
    : primary.longestSession

  let firstSessionDate = primary.firstSessionDate
  if (
    secondary.firstSessionDate &&
    (!firstSessionDate || secondary.firstSessionDate < firstSessionDate)
  ) {
    firstSessionDate = secondary.firstSessionDate
  }

  let lastSessionDate = primary.lastSessionDate
  if (
    secondary.lastSessionDate &&
    (!lastSessionDate || secondary.lastSessionDate > lastSessionDate)
  ) {
    lastSessionDate = secondary.lastSessionDate
  }

  const peakActivityDay = dailyActivity.length > 0
    ? dailyActivity.reduce((max, day) => (day.messageCount > max.messageCount ? day : max)).date
    : null

  const peakActivityHour = secondary.totalSessions > primary.totalSessions
    ? (secondary.peakActivityHour ?? primary.peakActivityHour)
    : (primary.peakActivityHour ?? secondary.peakActivityHour)

  return {
    totalSessions: primary.totalSessions + secondary.totalSessions,
    totalMessages: primary.totalMessages + secondary.totalMessages,
    totalDays: countUtcCalendarDaysInclusive(firstSessionDate, lastSessionDate),
    activeDays: dailyActivity.length,
    streaks: calculateMergedStreaks(dailyActivity, now),
    dailyActivity,
    dailyModelTokens,
    longestSession,
    modelUsage,
    unpricedModels,
    toolUsage: mergeCountMaps(primary.toolUsage, secondary.toolUsage),
    skillUsage: mergeCountMaps(primary.skillUsage, secondary.skillUsage),
    firstSessionDate,
    lastSessionDate,
    peakActivityDay,
    peakActivityHour,
    totalSpeculationTimeSavedMs:
      primary.totalSpeculationTimeSavedMs + secondary.totalSpeculationTimeSavedMs,
    ...(primary.shotDistribution ? { shotDistribution: primary.shotDistribution } : {}),
    ...(primary.oneShotRate !== undefined ? { oneShotRate: primary.oneShotRate } : {}),
  }
}

export function mergeRollingLocalTokens(
  primary: RollingLocalTokenSummary,
  secondary: RollingLocalTokenSummary,
): RollingLocalTokenSummary {
  const modelMap = new Map<string, RollingModelTokenUsage>()
  for (const source of [primary.byModel, secondary.byModel]) {
    for (const row of source) {
      const existing = modelMap.get(row.model)
      if (existing) {
        existing.inputTokens += row.inputTokens
        existing.outputTokens += row.outputTokens
        existing.cacheReadTokens += row.cacheReadTokens
        existing.cacheCreationTokens += row.cacheCreationTokens
        existing.totalTokens += row.totalTokens
        existing.turnCount += row.turnCount
      } else {
        modelMap.set(row.model, { ...row })
      }
    }
  }

  const inputTokens = primary.inputTokens + secondary.inputTokens
  const outputTokens = primary.outputTokens + secondary.outputTokens
  const cacheReadTokens = primary.cacheReadTokens + secondary.cacheReadTokens
  const cacheCreationTokens = primary.cacheCreationTokens + secondary.cacheCreationTokens

  return {
    windowHours: primary.windowHours,
    since: primary.since,
    until: primary.until,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    turnCount: primary.turnCount + secondary.turnCount,
    sessionCount: primary.sessionCount + secondary.sessionCount,
    byModel: [...modelMap.values()].sort((a, b) => b.totalTokens - a.totalTokens),
  }
}
