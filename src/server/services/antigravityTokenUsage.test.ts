import { afterEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  aggregateAntigravityActivityStats,
  aggregateAntigravityRollingTokens,
  clearAntigravityTokenUsageCache,
  collectAntigravityUsageRoots,
  extractAntigravityGenInfo,
  mergeActivityStats,
  mergeRollingLocalTokens,
  parseAntigravityStepUsage,
  prettyAntigravityModelName,
  scanSingleAntigravitySession,
} from './antigravityTokenUsage.js'
import { aggregateRollingLocalTokens } from './rollingTokenUsage.js'
import type { ClaudeCodeStats } from '../../utils/stats.js'

const tempDirs: string[] = []

afterEach(async () => {
  clearAntigravityTokenUsageCache()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(prefix = 'cc-haha-agy-usage-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

// ─── Protobuf test encoders ───────────────────────────────────────────────────

function encodeVarint(value: bigint | number): number[] {
  let v = typeof value === 'bigint' ? value : BigInt(value)
  const out: number[] = []
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n))
    v >>= 7n
  }
  out.push(Number(v))
  return out
}

function encodeVarintField(fieldNum: number, value: bigint | number): number[] {
  return [...encodeVarint((BigInt(fieldNum) << 3n) | 0n), ...encodeVarint(value)]
}

function encodeBytesField(fieldNum: number, payload: Uint8Array | number[] | string): number[] {
  const bytes = typeof payload === 'string'
    ? Array.from(Buffer.from(payload, 'utf8'))
    : Array.from(payload)
  return [...encodeVarint((BigInt(fieldNum) << 3n) | 2n), ...encodeVarint(bytes.length), ...bytes]
}

function makeGenMetadataBlob(options: {
  baseModel?: string
  tieredModel?: string
  lastStepIndex?: number
  usage?: {
    promptInput?: number | bigint
    billedOutput?: number | bigint
    cacheWrite?: number | bigint
    cacheRead?: number | bigint
    thinking?: number | bigint
    responseOutput?: number | bigint
  }
}): Uint8Array {
  const inner: number[] = []
  if (options.usage) {
    const usageBytes: number[] = []
    if (options.usage.promptInput !== undefined) {
      usageBytes.push(...encodeVarintField(2, options.usage.promptInput))
    }
    if (options.usage.billedOutput !== undefined) {
      usageBytes.push(...encodeVarintField(3, options.usage.billedOutput))
    }
    if (options.usage.cacheWrite !== undefined) {
      usageBytes.push(...encodeVarintField(4, options.usage.cacheWrite))
    }
    if (options.usage.cacheRead !== undefined) {
      usageBytes.push(...encodeVarintField(5, options.usage.cacheRead))
    }
    if (options.usage.thinking !== undefined) {
      usageBytes.push(...encodeVarintField(9, options.usage.thinking))
    }
    if (options.usage.responseOutput !== undefined) {
      usageBytes.push(...encodeVarintField(10, options.usage.responseOutput))
    }
    inner.push(...encodeBytesField(4, usageBytes))
  }
  if (options.baseModel) {
    inner.push(...encodeBytesField(19, options.baseModel))
  }
  if (options.lastStepIndex !== undefined) {
    const kv = [
      ...encodeBytesField(1, 'last_step_index'),
      ...encodeBytesField(2, String(options.lastStepIndex)),
    ]
    inner.push(...encodeBytesField(20, kv))
  }
  if (options.tieredModel) {
    inner.push(...encodeBytesField(21, options.tieredModel))
  }
  return Uint8Array.from(encodeBytesField(1, inner))
}

function makeStepMetaBlob(options: {
  timestampSec: number
  promptInput?: number | bigint
  billedOutput?: number | bigint
  cacheWrite?: number | bigint
  cacheRead?: number | bigint
  thinking?: number | bigint
  responseOutput?: number | bigint
  genIdx?: number
  sourceSession?: string
  omitGenRef?: boolean
}): Uint8Array {
  const ts = encodeVarintField(1, options.timestampSec)
  const usage: number[] = [
    // Tag 1 is Model Enum ID and must never be counted as tokens.
    ...encodeVarintField(1, 999999),
  ]
  if (options.promptInput !== undefined) usage.push(...encodeVarintField(2, options.promptInput))
  if (options.billedOutput !== undefined) usage.push(...encodeVarintField(3, options.billedOutput))
  if (options.cacheWrite !== undefined) usage.push(...encodeVarintField(4, options.cacheWrite))
  if (options.cacheRead !== undefined) usage.push(...encodeVarintField(5, options.cacheRead))
  if (options.thinking !== undefined) usage.push(...encodeVarintField(9, options.thinking))
  if (options.responseOutput !== undefined) usage.push(...encodeVarintField(10, options.responseOutput))

  const meta: number[] = [
    ...encodeBytesField(1, ts),
    ...encodeBytesField(9, usage),
  ]
  if (!options.omitGenRef) {
    const genRef: number[] = []
    if (options.genIdx !== undefined && options.genIdx !== 0) {
      genRef.push(...encodeVarintField(3, options.genIdx))
    }
    if (options.sourceSession) {
      genRef.push(...encodeBytesField(4, options.sourceSession))
    }
    meta.push(...encodeBytesField(20, genRef))
  }
  return Uint8Array.from(meta)
}

function createAntigravityDb(
  dbPath: string,
  setup: (db: Database) => void,
): void {
  const db = new Database(dbPath)
  try {
    db.exec(`
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
    `)
    setup(db)
  } finally {
    db.close()
  }
}

describe('antigravityTokenUsage protobuf parsing', () => {
  it('resolves orchestrator aliases, strips models/ prefix, and filters sentinel u64::MAX', () => {
    const blob = makeGenMetadataBlob({
      baseModel: 'gemini-pro-orchestrator',
      tieredModel: 'gemini-pro-orchestrator',
      lastStepIndex: 4,
      usage: {
        promptInput: 1200,
        cacheWrite: 300,
        cacheRead: 5000,
        thinking: 18446744073709551615n, // u64::MAX sentinel must be ignored
        responseOutput: 450,
      },
    })

    const info = extractAntigravityGenInfo(blob)
    expect(info).not.toBeNull()
    expect(info?.model).toBe('gemini-4-carbon')
    expect(info?.lastStepIndex).toBe(4)
    expect(info?.usage).toEqual({
      promptInput: 1200,
      cacheWrite: 300,
      cacheRead: 5000,
      billedOutput: 0,
      responseOutput: 450,
      thinking: 0,
    })

    expect(extractAntigravityGenInfo(makeGenMetadataBlob({
      baseModel: 'gemini-pro-orchestrator-neon',
    }))?.model).toBe('gemini-4-neon')

    expect(extractAntigravityGenInfo(makeGenMetadataBlob({
      baseModel: 'gemini-pro-orchestrator-g1-pro',
    }))?.model).toBe('gemini-4-argon')

    expect(extractAntigravityGenInfo(makeGenMetadataBlob({
      baseModel: 'gemini-flash-worker-agy',
    }))?.model).toBe('gemini-4-hydrogen')

    expect(prettyAntigravityModelName('models/gemini-2.5-pro')).toBe('gemini-2.5-pro')
    expect(parseAntigravityStepUsage(Uint8Array.from(encodeVarintField(1, 42)))).toBeNull()
  })
})

describe('antigravityTokenUsage SQLite scanning', () => {
  it('reads completed planner steps read-only without creating WAL/SHM, handles proto3 gen_idx=0, and skips forked steps', async () => {
    const root = await makeTempDir()
    const convDir = path.join(root, 'conversations')
    await fs.mkdir(convDir, { recursive: true })
    const dbPath = path.join(convDir, 'sess-gen0.db')
    const ts0 = Math.floor(Date.parse('2026-11-20T10:00:00.000Z') / 1000)
    const ts1 = Math.floor(Date.parse('2026-11-20T10:05:00.000Z') / 1000)
    const ts2 = Math.floor(Date.parse('2026-11-20T10:12:00.000Z') / 1000)

    createAntigravityDb(dbPath, (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ baseModel: 'gemini-pro-orchestrator' }),
      )
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        1,
        makeGenMetadataBlob({ baseModel: 'claude-opus-4-6' }),
      )

      // Step 0: proto3 omitted gen_idx (defaults to 0 -> gemini-4-carbon), response + thinking
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({
          timestampSec: ts0,
          promptInput: 1000,
          cacheWrite: 200,
          cacheRead: 8000,
          responseOutput: 250,
          thinking: 150,
          sourceSession: 'sess-gen0',
        }),
      )

      // Step 1: empty gen_ref (defaults to gen_idx=0 -> gemini-4-carbon), billedOutput fallback
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        1,
        makeStepMetaBlob({
          timestampSec: ts1,
          promptInput: 400,
          billedOutput: 300,
          thinking: 100,
        }),
      )

      // Step 2: explicit gen_idx=1 -> claude-opus-4-6
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        2,
        makeStepMetaBlob({
          timestampSec: ts2,
          promptInput: 500,
          responseOutput: 200,
          genIdx: 1,
        }),
      )

      // Step 3: forked step from another session -> must be skipped
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        3,
        makeStepMetaBlob({
          timestampSec: ts2 + 60,
          promptInput: 99999,
          responseOutput: 99999,
          sourceSession: 'parent-session-other',
        }),
      )

      // Step 4: non-completed step (status=1) -> must be skipped
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 1, ?)').run(
        4,
        makeStepMetaBlob({
          timestampSec: ts2 + 120,
          promptInput: 88888,
          responseOutput: 88888,
        }),
      )
    })

    const scan = await scanSingleAntigravitySession({
      uuid: 'sess-gen0',
      key: 'sess-gen0',
      dbPath,
      walPath: `${dbPath}-wal`,
      transcriptFull: path.join(root, 'missing-full.jsonl'),
      transcriptCompact: path.join(root, 'missing.jsonl'),
    })

    expect(scan.steps).toHaveLength(3)
    expect(scan.steps[0]).toMatchObject({
      utcDate: '2026-11-20',
      model: 'gemini-4-carbon',
      inputTokens: 1000,
      cacheCreationInputTokens: 200,
      cacheReadInputTokens: 8000,
      outputTokens: 400, // 250 visible + 150 thinking
    })
    expect(scan.steps[1]).toMatchObject({
      utcDate: '2026-11-20',
      model: 'gemini-4-carbon',
      inputTokens: 400,
      outputTokens: 300, // billedOutput already includes thinking
    })
    expect(scan.steps[2]).toMatchObject({
      utcDate: '2026-11-20',
      model: 'claude-opus-4-6',
      inputTokens: 500,
      outputTokens: 200,
    })
    expect(scan.activeDurationMs).toBe(12 * 60 * 1000)

    // Strictly read-only: no -wal or -shm files created beside the DB.
    await expect(fs.stat(`${dbPath}-wal`)).rejects.toThrow()
    await expect(fs.stat(`${dbPath}-shm`)).rejects.toThrow()
  })

  it('falls back to gen_metadata + transcript_full.jsonl when steps table has no usage', async () => {
    const root = await makeTempDir()
    const convDir = path.join(root, 'conversations')
    const logsDir = path.join(root, 'brain', 'legacy-sess', '.system_generated', 'logs')
    await fs.mkdir(convDir, { recursive: true })
    await fs.mkdir(logsDir, { recursive: true })

    const dbPath = path.join(convDir, 'legacy-sess.db')
    createAntigravityDb(dbPath, (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({
          baseModel: 'gemini-pro-orchestrator-neon',
          lastStepIndex: 2, // maps to transcript step_index = 3
          usage: {
            promptInput: 600,
            cacheRead: 4000,
            responseOutput: 120,
            thinking: 80,
          },
        }),
      )
    })

    const transcriptFull = path.join(logsDir, 'transcript_full.jsonl')
    await fs.writeFile(
      transcriptFull,
      [
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          status: 'RUNNING',
          step_index: 3,
          created_at: '2026-11-21T08:00:00.000Z',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          status: 'DONE',
          step_index: 3,
          created_at: '2026-11-21T08:01:00.000Z',
        }),
      ].join('\n'),
      'utf8',
    )

    const scan = await scanSingleAntigravitySession({
      uuid: 'legacy-sess',
      key: 'legacy-sess',
      dbPath,
      walPath: `${dbPath}-wal`,
      transcriptFull,
      transcriptCompact: path.join(logsDir, 'transcript.jsonl'),
    })

    expect(scan.steps).toHaveLength(1)
    expect(scan.steps[0]).toMatchObject({
      utcDate: '2026-11-21',
      model: 'gemini-4-neon',
      inputTokens: 600,
      cacheReadInputTokens: 4000,
      outputTokens: 200,
    })
  })

  it('discovers roots across antigravity & antigravity-cli, deduplicates UUIDs, and aggregates activity & rolling windows', async () => {
    const fakeHome = await makeTempDir('cc-haha-agy-home-')
    const ideConv = path.join(fakeHome, '.gemini', 'antigravity', 'conversations')
    const cliConv = path.join(fakeHome, '.gemini', 'antigravity-cli', 'conversations')
    await fs.mkdir(ideConv, { recursive: true })
    await fs.mkdir(cliConv, { recursive: true })

    const now = new Date('2026-11-25T15:00:00.000Z')
    const recentTs = Math.floor(Date.parse('2026-11-25T13:30:00.000Z') / 1000)
    const oldTs = Math.floor(Date.parse('2026-11-10T10:00:00.000Z') / 1000)

    // Session A in IDE dir (recent, within 5h window)
    createAntigravityDb(path.join(ideConv, 'shared-uuid.db'), (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ baseModel: 'gemini-pro-orchestrator' }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({
          timestampSec: recentTs,
          promptInput: 1000,
          cacheRead: 3000,
          responseOutput: 500,
        }),
      )
    })

    // Duplicate UUID in CLI dir — must be deduplicated, never double-counted.
    createAntigravityDb(path.join(cliConv, 'SHARED-UUID.db'), (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ baseModel: 'gemini-pro-orchestrator' }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({
          timestampSec: recentTs,
          promptInput: 1000,
          cacheRead: 3000,
          responseOutput: 500,
        }),
      )
    })

    // Session B in CLI dir (15 days ago — included in '30d'/'all', excluded from '7d' and 5h rolling)
    const cliOldDb = path.join(cliConv, 'cli-old.db')
    createAntigravityDb(cliOldDb, (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ baseModel: 'gemini-pro-orchestrator-neon' }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({
          timestampSec: oldTs,
          promptInput: 2000,
          responseOutput: 400,
        }),
      )
    })

    const roots = await collectAntigravityUsageRoots({ homeDir: fakeHome })
    expect(roots).toHaveLength(2)

    const allStats = await aggregateAntigravityActivityStats('all', { homeDir: fakeHome, now })
    expect(allStats.totalSessions).toBe(2)
    expect(allStats.activeDays).toBe(2)
    expect(allStats.modelUsage['gemini-4-carbon']).toMatchObject({
      inputTokens: 1000,
      cacheReadInputTokens: 3000,
      outputTokens: 500,
    })
    expect(allStats.modelUsage['gemini-4-neon']).toMatchObject({
      inputTokens: 2000,
      outputTokens: 400,
    })
    expect(allStats.unpricedModels).toEqual(['gemini-4-carbon', 'gemini-4-neon'])

    const stats7d = await aggregateAntigravityActivityStats('7d', { homeDir: fakeHome, now })
    expect(stats7d.totalSessions).toBe(1)
    expect(Object.keys(stats7d.modelUsage)).toEqual(['gemini-4-carbon'])

    const rolling = await aggregateAntigravityRollingTokens({
      homeDir: fakeHome,
      now,
      windowHours: 5,
    })
    expect(rolling.totalTokens).toBe(4500)
    expect(rolling.inputTokens).toBe(1000)
    expect(rolling.cacheReadTokens).toBe(3000)
    expect(rolling.outputTokens).toBe(500)
    expect(rolling.sessionCount).toBe(1)
    expect(rolling.turnCount).toBe(1)
    expect(rolling.byModel).toHaveLength(1)
    expect(rolling.byModel[0]?.model).toBe('gemini-4-carbon')
  })

  it('merges Claude and Antigravity activity stats and rolling token windows cleanly', () => {
    const now = new Date('2026-11-25T12:00:00.000Z')
    const claudeStats: ClaudeCodeStats = {
      totalSessions: 2,
      totalMessages: 20,
      totalDays: 2,
      activeDays: 1,
      streaks: {
        currentStreak: 0,
        longestStreak: 1,
        currentStreakStart: null,
        longestStreakStart: '2026-11-24',
        longestStreakEnd: '2026-11-24',
      },
      dailyActivity: [{ date: '2026-11-24', sessionCount: 2, messageCount: 20, toolCallCount: 6 }],
      dailyModelTokens: [{ date: '2026-11-24', tokensByModel: { 'claude-sonnet-4-6': 10_000 } }],
      longestSession: {
        sessionId: 'claude-1',
        duration: 60_000,
        messageCount: 12,
        timestamp: '2026-11-24T09:00:00.000Z',
      },
      modelUsage: {
        'claude-sonnet-4-6': {
          inputTokens: 4000,
          outputTokens: 1000,
          cacheReadInputTokens: 5000,
          cacheCreationInputTokens: 0,
          webSearchRequests: 0,
          costUSD: 0.05,
          contextWindow: 0,
          maxOutputTokens: 0,
        },
      },
      toolUsage: { Read: 6 },
      skillUsage: { 'git-commit-pr': 1 },
      firstSessionDate: '2026-11-24T09:00:00.000Z',
      lastSessionDate: '2026-11-24T10:00:00.000Z',
      peakActivityDay: '2026-11-24',
      peakActivityHour: 9,
      unpricedModels: [],
      totalSpeculationTimeSavedMs: 1200,
    }

    const agyStats: ClaudeCodeStats = {
      totalSessions: 1,
      totalMessages: 8,
      totalDays: 1,
      activeDays: 1,
      streaks: {
        currentStreak: 1,
        longestStreak: 1,
        currentStreakStart: '2026-11-25',
        longestStreakStart: '2026-11-25',
        longestStreakEnd: '2026-11-25',
      },
      dailyActivity: [{ date: '2026-11-25', sessionCount: 1, messageCount: 8, toolCallCount: 0 }],
      dailyModelTokens: [{ date: '2026-11-25', tokensByModel: { 'gemini-4-carbon': 25_000 } }],
      longestSession: {
        sessionId: 'antigravity:s1',
        duration: 180_000,
        messageCount: 8,
        timestamp: '2026-11-25T10:00:00.000Z',
      },
      modelUsage: {
        'gemini-4-carbon': {
          inputTokens: 5000,
          outputTokens: 2000,
          cacheReadInputTokens: 18_000,
          cacheCreationInputTokens: 0,
          webSearchRequests: 0,
          costUSD: 0,
          contextWindow: 0,
          maxOutputTokens: 0,
        },
      },
      toolUsage: {},
      skillUsage: {},
      firstSessionDate: '2026-11-25T10:00:00.000Z',
      lastSessionDate: '2026-11-25T10:03:00.000Z',
      peakActivityDay: '2026-11-25',
      peakActivityHour: 10,
      unpricedModels: ['gemini-4-carbon'],
      totalSpeculationTimeSavedMs: 0,
    }

    const merged = mergeActivityStats(claudeStats, agyStats, now)
    expect(merged.totalSessions).toBe(3)
    expect(merged.totalMessages).toBe(28)
    expect(merged.activeDays).toBe(2)
    expect(merged.streaks.currentStreak).toBe(2)
    expect(merged.streaks.longestStreak).toBe(2)
    expect(merged.longestSession?.sessionId).toBe('antigravity:s1')
    expect(merged.unpricedModels).toEqual(['gemini-4-carbon'])
    expect(merged.toolUsage).toEqual({ Read: 6 })
    expect(merged.skillUsage).toEqual({ 'git-commit-pr': 1 })
    expect(merged.dailyModelTokens).toHaveLength(2)

    const mergedRolling = mergeRollingLocalTokens(
      {
        windowHours: 5,
        since: '2026-11-25T07:00:00.000Z',
        until: '2026-11-25T12:00:00.000Z',
        totalTokens: 1000,
        inputTokens: 700,
        outputTokens: 300,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        turnCount: 2,
        sessionCount: 1,
        byModel: [{
          model: 'claude-sonnet-4-6',
          inputTokens: 700,
          outputTokens: 300,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          totalTokens: 1000,
          turnCount: 2,
        }],
      },
      {
        windowHours: 5,
        since: '2026-11-25T07:00:00.000Z',
        until: '2026-11-25T12:00:00.000Z',
        totalTokens: 5000,
        inputTokens: 1000,
        outputTokens: 500,
        cacheReadTokens: 3500,
        cacheCreationTokens: 0,
        turnCount: 3,
        sessionCount: 1,
        byModel: [{
          model: 'gemini-4-carbon',
          inputTokens: 1000,
          outputTokens: 500,
          cacheReadTokens: 3500,
          cacheCreationTokens: 0,
          totalTokens: 5000,
          turnCount: 3,
        }],
      },
    )
    expect(mergedRolling.totalTokens).toBe(6000)
    expect(mergedRolling.sessionCount).toBe(2)
    expect(mergedRolling.turnCount).toBe(5)
    expect(mergedRolling.byModel.map((row) => row.model)).toEqual([
      'gemini-4-carbon',
      'claude-sonnet-4-6',
    ])
  })

  it('reads active WAL databases and merges Antigravity tokens into aggregateRollingLocalTokens', async () => {
    const root = await makeTempDir('cc-haha-agy-wal-')
    const projectsDir = path.join(root, 'projects')
    const proj = path.join(projectsDir, 'demo')
    const agyRoot = path.join(root, 'antigravity-cli')
    const convDir = path.join(agyRoot, 'conversations')
    await fs.mkdir(proj, { recursive: true })
    await fs.mkdir(convDir, { recursive: true })

    const now = new Date('2026-11-26T18:00:00.000Z')
    const recentTs = Math.floor(Date.parse('2026-11-26T17:15:00.000Z') / 1000)

    // Write one Claude JSONL turn
    const claudeFile = path.join(proj, 'claude-sess.jsonl')
    await fs.writeFile(
      claudeFile,
      `${JSON.stringify({
        type: 'assistant',
        version: '2.1.0',
        sessionId: 'claude-sess',
        requestId: 'req-1',
        timestamp: '2026-11-26T17:00:00.000Z',
        message: {
          id: 'msg-1',
          model: 'claude-sonnet-4-6',
          usage: { input_tokens: 600, output_tokens: 400 },
        },
      })}\n`,
      'utf8',
    )
    await fs.utimes(claudeFile, now, now)

    // Create an active WAL-mode Antigravity DB (keep writer open so -wal/-shm exist during read)
    const dbPath = path.join(convDir, 'wal-sess.db')
    const writer = new Database(dbPath)
    try {
      writer.exec('PRAGMA journal_mode = WAL;')
      writer.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
      `)
      writer.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ baseModel: 'gemini-pro-orchestrator-neon' }),
      )
      writer.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({
          timestampSec: recentTs,
          promptInput: 1500,
          cacheRead: 3500,
          responseOutput: 500,
        }),
      )

      const merged = await aggregateRollingLocalTokens({
        windowHours: 5,
        now,
        projectsDir,
        antigravityRoots: [agyRoot],
      })
      expect(merged.totalTokens).toBe(6500)
      expect(merged.inputTokens).toBe(2100)
      expect(merged.outputTokens).toBe(900)
      expect(merged.cacheReadTokens).toBe(3500)
      expect(merged.sessionCount).toBe(2)
      expect(merged.turnCount).toBe(2)
      expect(merged.byModel.map((row) => row.model)).toEqual([
        'gemini-4-neon',
        'claude-sonnet-4-6',
      ])
    } finally {
      writer.close()
    }
  })

  it('invalidates cached session stats when the DB is updated', async () => {
    const root = await makeTempDir('cc-haha-agy-cache-')
    const convDir = path.join(root, 'conversations')
    await fs.mkdir(convDir, { recursive: true })
    const dbPath = path.join(convDir, 'cache-sess.db')
    const now = new Date('2026-11-26T18:00:00.000Z')
    const pastMtime = new Date(Date.now() - 10_000)
    const stepTs = Math.floor(Date.parse('2026-11-26T12:00:00.000Z') / 1000)

    createAntigravityDb(dbPath, (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ baseModel: 'gemini-pro-orchestrator' }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({ timestampSec: stepTs, promptInput: 1000, responseOutput: 200 }),
      )
    })
    await fs.utimes(dbPath, pastMtime, pastMtime)

    const first = await aggregateAntigravityActivityStats('all', { roots: [root], now })
    expect(first.modelUsage['gemini-4-carbon']?.inputTokens).toBe(1000)

    // Warm cache hit
    const second = await aggregateAntigravityActivityStats('all', { roots: [root], now })
    expect(second.modelUsage['gemini-4-carbon']?.inputTokens).toBe(1000)

    // Append a second step to the DB -> mtime/size changes -> cache invalidates
    const writer = new Database(dbPath)
    try {
      writer.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        1,
        makeStepMetaBlob({ timestampSec: stepTs + 60, promptInput: 750, responseOutput: 150 }),
      )
    } finally {
      writer.close()
    }

    const third = await aggregateAntigravityActivityStats('all', { roots: [root], now })
    expect(third.modelUsage['gemini-4-carbon']?.inputTokens).toBe(1750)
  })

  it('canonicalizes real-world human-readable tiered model names so Claude models are priced and effort tiers merge', async () => {
    expect(prettyAntigravityModelName('Claude Opus 5.5 (High)')).toBe('claude-opus-5-5')
    expect(prettyAntigravityModelName('Claude Sonnet 5.5 (Medium)')).toBe('claude-sonnet-5-5')
    expect(prettyAntigravityModelName('Claude Sonnet 5.5 (Low)')).toBe('claude-sonnet-5-5')
    expect(prettyAntigravityModelName('Claude Opus 4.6 (Thinking)')).toBe('claude-opus-4-6')
    expect(prettyAntigravityModelName('Gemini 4 Neon (High)')).toBe('gemini-4-neon')
    expect(prettyAntigravityModelName('Gemini 4 Neon (XHigh)')).toBe('gemini-4-neon')
    expect(prettyAntigravityModelName('gemini-4-neon')).toBe('gemini-4-neon')
    expect(prettyAntigravityModelName('GPT-OSS 120B (Medium)')).toBe('gpt-oss-120b')

    const root = await makeTempDir('cc-haha-agy-tiered-')
    const convDir = path.join(root, 'conversations')
    await fs.mkdir(convDir, { recursive: true })
    const dbPath = path.join(convDir, 'tiered-sess.db')
    const now = new Date('2026-11-26T18:00:00.000Z')
    const ts = Math.floor(Date.parse('2026-11-26T14:00:00.000Z') / 1000)

    createAntigravityDb(dbPath, (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({
          baseModel: 'claude-opus-5-5-high',
          tieredModel: 'Claude Opus 5.5 (High)',
        }),
      )
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        1,
        makeGenMetadataBlob({
          baseModel: 'gemini-pro-orchestrator-neon',
          tieredModel: 'Gemini 4 Neon (High)',
        }),
      )
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        2,
        makeGenMetadataBlob({
          baseModel: 'gemini-pro-orchestrator-neon',
          tieredModel: 'Gemini 4 Neon (XHigh)',
        }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({ timestampSec: ts, promptInput: 1_000_000, responseOutput: 100_000, genIdx: 0 }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        1,
        makeStepMetaBlob({ timestampSec: ts + 60, promptInput: 500, responseOutput: 200, genIdx: 1 }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        2,
        makeStepMetaBlob({ timestampSec: ts + 120, promptInput: 800, responseOutput: 300, genIdx: 2 }),
      )
    })

    const stats = await aggregateAntigravityActivityStats('all', { roots: [root], now })
    expect(Object.keys(stats.modelUsage).sort()).toEqual(['claude-opus-5-5', 'gemini-4-neon'])
    expect(stats.modelUsage['claude-opus-5-5']?.costUSD).toBeGreaterThan(0)
    expect(stats.unpricedModels).toEqual(['gemini-4-neon'])
    expect(stats.modelUsage['gemini-4-neon']).toMatchObject({
      inputTokens: 1300,
      outputTokens: 500,
    })
  })

  it('does not cache transient DB read failures so a subsequent retry succeeds with identical stamp', async () => {
    const root = await makeTempDir('cc-haha-agy-retry-cache-')
    const convDir = path.join(root, 'conversations')
    await fs.mkdir(convDir, { recursive: true })
    const dbPath = path.join(convDir, 'retry-sess.db')
    const now = new Date('2026-11-26T18:00:00.000Z')
    const settledMtime = new Date(Date.now() - 10_000)
    const ts = Math.floor(Date.parse('2026-11-26T12:00:00.000Z') / 1000)

    createAntigravityDb(dbPath, (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ baseModel: 'gemini-pro-orchestrator' }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({ timestampSec: ts, promptInput: 2500, responseOutput: 500 }),
      )
    })
    await fs.utimes(dbPath, settledMtime, settledMtime)

    // Make the DB unreadable to simulate a transient open error without changing size/mtime.
    await fs.chmod(dbPath, 0o000)
    try {
      const failedAttempt = await aggregateAntigravityActivityStats('all', { roots: [root], now })
      expect(failedAttempt.totalSessions).toBe(0)
    } finally {
      await fs.chmod(dbPath, 0o644)
      await fs.utimes(dbPath, settledMtime, settledMtime)
    }

    const recoveredAttempt = await aggregateAntigravityActivityStats('all', { roots: [root], now })
    expect(recoveredAttempt.totalSessions).toBe(1)
    expect(recoveredAttempt.modelUsage['gemini-4-carbon']?.inputTokens).toBe(2500)
  })

  it('ignores CC_HAHA_ANTIGRAVITY_APP_DATA_DIR when an explicit isolated homeDir is passed', async () => {
    const fakeHome = await makeTempDir('cc-haha-agy-isolated-home-')
    const leakedDir = await makeTempDir('cc-haha-agy-leaked-env-')
    await fs.mkdir(path.join(fakeHome, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true })
    await fs.mkdir(path.join(leakedDir, 'conversations'), { recursive: true })

    const prevEnv = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
    process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = leakedDir
    try {
      const isolatedRoots = await collectAntigravityUsageRoots({ homeDir: fakeHome })
      expect(isolatedRoots).toHaveLength(1)
      expect(isolatedRoots[0]).toBe(path.join(fakeHome, '.gemini', 'antigravity-cli'))
    } finally {
      if (prevEnv === undefined) delete process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
      else process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = prevEnv
    }
  })

  it('detects active WAL files behind symlinked DBs and falls back past 0-byte transcript files', async () => {
    const root = await makeTempDir('cc-haha-agy-edges-')
    const targetDir = path.join(root, 'target')
    const convDir = path.join(root, 'linked', 'conversations')
    const logsDir = path.join(root, 'linked', 'brain', 'empty-fb', '.system_generated', 'logs')
    await fs.mkdir(targetDir, { recursive: true })
    await fs.mkdir(convDir, { recursive: true })
    await fs.mkdir(logsDir, { recursive: true })

    const ts = Math.floor(Date.parse('2026-11-26T15:00:00.000Z') / 1000)

    // (a) Symlinked DB whose real target has an active WAL file.
    const realDbPath = path.join(targetDir, 'real-wal.db')
    const linkDbPath = path.join(convDir, 'real-wal.db')
    const writer = new Database(realDbPath)
    try {
      writer.exec('PRAGMA journal_mode = WAL;')
      writer.exec(`
        CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
        CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
      `)
      writer.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ baseModel: 'gemini-pro-orchestrator' }),
      )
      writer.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({ timestampSec: ts, promptInput: 900, responseOutput: 100 }),
      )
      await fs.symlink(realDbPath, linkDbPath)

      const scan = await scanSingleAntigravitySession({
        uuid: 'real-wal',
        key: 'real-wal',
        dbPath: linkDbPath,
        walPath: `${linkDbPath}-wal`,
        transcriptFull: path.join(root, 'missing-full.jsonl'),
        transcriptCompact: path.join(root, 'missing.jsonl'),
      })
      expect(scan.steps).toHaveLength(1)
      expect(scan.steps[0]?.inputTokens).toBe(900)
    } finally {
      writer.close()
    }

    // (b) 0-byte transcript.jsonl falls back to non-empty transcript_full.jsonl.
    const legacyDbPath = path.join(convDir, 'empty-fb.db')
    createAntigravityDb(legacyDbPath, (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({
          tieredModel: 'Gemini 4 Neon (High)',
          lastStepIndex: 0,
          usage: { promptInput: 400, responseOutput: 100 },
        }),
      )
    })
    const compactPath = path.join(logsDir, 'transcript.jsonl')
    const fullPath = path.join(logsDir, 'transcript_full.jsonl')
    await fs.writeFile(compactPath, '', 'utf8')
    await fs.writeFile(
      fullPath,
      `${JSON.stringify({
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        step_index: 1,
        created_at: '2026-11-26T15:10:00.000Z',
      })}\n`,
      'utf8',
    )

    const fallbackScan = await scanSingleAntigravitySession({
      uuid: 'empty-fb',
      key: 'empty-fb',
      dbPath: legacyDbPath,
      walPath: `${legacyDbPath}-wal`,
      transcriptFull: fullPath,
      transcriptCompact: compactPath,
    })
    expect(fallbackScan.steps).toHaveLength(1)
    expect(fallbackScan.steps[0]?.model).toBe('gemini-4-neon')
    expect(fallbackScan.steps[0]?.inputTokens).toBe(400)
  })

  it('coalesces concurrent scans, persists regenerable disk cache, and weights peakActivityHour by session count', async () => {
    const fakeHome = await makeTempDir('cc-haha-agy-diskcache-')
    const claudeDir = path.join(fakeHome, '.claude')
    const convDir = path.join(fakeHome, '.gemini', 'antigravity-cli', 'conversations')
    await fs.mkdir(claudeDir, { recursive: true })
    await fs.mkdir(convDir, { recursive: true })

    const now = new Date('2026-11-26T18:00:00.000Z')
    const settledMtime = new Date(Date.now() - 10_000)
    const ts = Math.floor(Date.parse('2026-11-26T14:00:00.000Z') / 1000)
    const dbPath = path.join(convDir, 'disk-cache-sess.db')

    createAntigravityDb(dbPath, (db) => {
      db.query('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
        0,
        makeGenMetadataBlob({ tieredModel: 'Gemini 4 Carbon (High)' }),
      )
      db.query('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, 15, 3, ?)').run(
        0,
        makeStepMetaBlob({ timestampSec: ts, promptInput: 3000, responseOutput: 1000 }),
      )
    })
    await fs.utimes(dbPath, settledMtime, settledMtime)

    const prevHome = process.env.HOME
    const prevUserProfile = process.env.USERPROFILE
    const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR
    const prevAppData = process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
    process.env.HOME = fakeHome
    process.env.USERPROFILE = fakeHome
    process.env.CLAUDE_CONFIG_DIR = claudeDir
    delete process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
    clearAntigravityTokenUsageCache()

    try {
      const [a, b] = await Promise.all([
        aggregateAntigravityActivityStats('all', { now }),
        aggregateAntigravityActivityStats('all', { now }),
      ])
      expect(a).toEqual(b)
      expect(a.modelUsage['gemini-4-carbon']?.inputTokens).toBe(3000)

      const cacheFile = path.join(claudeDir, 'cc-haha', 'cache', 'antigravity-token-usage-v1.json')
      const diskPayload = JSON.parse(await fs.readFile(cacheFile, 'utf8')) as {
        version: number
        entries: Record<string, unknown>
      }
      expect(diskPayload.version).toBe(2)
      expect(Object.keys(diskPayload.entries)).toContain(dbPath)

      // Clear in-memory cache and verify reload from disk cache works seamlessly.
      clearAntigravityTokenUsageCache()
      const reloaded = await aggregateAntigravityActivityStats('all', { now })
      expect(reloaded.modelUsage['gemini-4-carbon']?.inputTokens).toBe(3000)
    } finally {
      clearAntigravityTokenUsageCache()
      if (prevHome === undefined) delete process.env.HOME
      else process.env.HOME = prevHome
      if (prevUserProfile === undefined) delete process.env.USERPROFILE
      else process.env.USERPROFILE = prevUserProfile
      if (prevClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = prevClaudeDir
      if (prevAppData === undefined) delete process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR
      else process.env.CC_HAHA_ANTIGRAVITY_APP_DATA_DIR = prevAppData
    }

    // peakActivityHour picks the side with more sessions.
    const merged = mergeActivityStats(
      {
        totalSessions: 1,
        totalMessages: 2,
        totalDays: 1,
        activeDays: 1,
        streaks: { currentStreak: 0, longestStreak: 1, currentStreakStart: null, longestStreakStart: '2026-11-25', longestStreakEnd: '2026-11-25' },
        dailyActivity: [{ date: '2026-11-25', sessionCount: 1, messageCount: 2, toolCallCount: 0 }],
        dailyModelTokens: [],
        longestSession: null,
        modelUsage: {},
        toolUsage: {},
        skillUsage: {},
        firstSessionDate: '2026-11-25T09:00:00.000Z',
        lastSessionDate: '2026-11-25T09:01:00.000Z',
        peakActivityDay: '2026-11-25',
        peakActivityHour: 9,
        unpricedModels: [],
        totalSpeculationTimeSavedMs: 0,
      },
      {
        totalSessions: 5,
        totalMessages: 20,
        totalDays: 1,
        activeDays: 1,
        streaks: { currentStreak: 1, longestStreak: 1, currentStreakStart: '2026-11-26', longestStreakStart: '2026-11-26', longestStreakEnd: '2026-11-26' },
        dailyActivity: [{ date: '2026-11-26', sessionCount: 5, messageCount: 20, toolCallCount: 0 }],
        dailyModelTokens: [],
        longestSession: null,
        modelUsage: {},
        toolUsage: {},
        skillUsage: {},
        firstSessionDate: '2026-11-26T22:00:00.000Z',
        lastSessionDate: '2026-11-26T22:30:00.000Z',
        peakActivityDay: '2026-11-26',
        peakActivityHour: 22,
        unpricedModels: [],
        totalSpeculationTimeSavedMs: 0,
      },
      now,
    )
    expect(merged.peakActivityHour).toBe(22)
  })
})
