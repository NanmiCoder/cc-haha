import { Database } from 'bun:sqlite'
import type { Stats } from 'node:fs'
import { basename, dirname } from 'node:path'
import { z } from 'zod/v4'
import type { LocalIndexDatabase, LocalIndexReadOperation } from './database.js'
import { prepareManagedDatabasePath } from './managedDatabasePath.js'
import { deserializeSourceFingerprint } from './sourceFingerprint.js'
import { createActivityIndex, type ActivityIndex } from './activityIndex.js'
import type {
  ClaudeCodeStats,
  StatsDateRange,
} from '../../../utils/stats.js'
import type {
  LocalIndexMode,
  LocalIndexStatus,
  PersistedRepositorySession,
  PersistedWorktreeSession,
  SessionListSummary,
  TranscriptEntryLocator,
  TranscriptProjection,
} from './types.js'

export type IndexedSessionRow = {
  transcriptPath: string
  id: string
  title: string
  createdAt: string
  modifiedAt: string
  messageCount: number
  projectPath: string
  workDir: string | null
  agentProfile?: 'standard' | 'lean'
  permissionMode?: string
  runtimeProviderId?: string | null
  runtimeModelId?: string
  effortLevel?: string
  openAIFastMode?: boolean
  repository?: PersistedRepositorySession
  worktreeSession?: PersistedWorktreeSession | null
}

export type SessionIndexPage = {
  sessions: IndexedSessionRow[]
  total: number
}

export type SessionFileMatch = {
  filePath: string
  projectDir: string
}

export type SessionSearchCandidateFilters = {
  project?: string
  modifiedAfterMs?: number
  modifiedBeforeMs?: number
}

export type IndexedSessionSearchCandidate = Pick<
  IndexedSessionRow,
  'transcriptPath' | 'id' | 'title' | 'modifiedAt' | 'projectPath' | 'workDir'
>

export type SessionEntryLocatorPage = {
  source: SessionSourceRecord
  entries: TranscriptEntryLocator[]
}

export type IndexedSessionSnapshot = {
  session: IndexedSessionRow
  source: SessionSourceRecord
}

export interface SessionIndexReader {
  getSessionSuggestionMetadata?(sessionIds: string[]): IndexedSessionRow[] | null
  searchSessionMetadata?(query: string, options?: { limit?: number; offset?: number }): SessionIndexPage | null
  listSessions(options?: {
    project?: string
    limit?: number
    offset?: number
  }): SessionIndexPage
  findSessionFiles(sessionId: string): SessionFileMatch[]
  getSession?(sessionId: string): IndexedSessionRow | null
  getSessionByTranscriptPath?(transcriptPath: string): IndexedSessionSnapshot | null
  findSearchCandidates?(
    filters: SessionSearchCandidateFilters,
  ): IndexedSessionSearchCandidate[] | null
}

export interface LocalIndexGateway extends SessionIndexReader {
  start(): Promise<void>
  stop(): Promise<void>
  getMode(): LocalIndexMode
  getPublicStatus(): LocalIndexStatus
  isSessionScopeReady(): boolean
  /** A file list can reuse an individual summary even when the index cannot own the list. */
  getFileListSummary?: FileListSummaryLookup
  isActivityScopeReady?(): boolean
  getActivityStats?(range: StatsDateRange, now?: Date): ClaudeCodeStats | null
  rebuild(): Promise<LocalIndexStatus>
  updateSessionTitle?(sessionId: string, title: string): boolean
  getSessionEntryLocators?(
    transcriptPath: string,
    entryTypes?: string[],
  ): SessionEntryLocatorPage | null
  /**
   * When every outstanding failure belongs to a single transcript, the paths
   * of those transcripts (empty when there are none). Null when the snapshot
   * as a whole cannot be trusted, or there are too many to overlay.
   */
  getSourceScopedFailurePaths?(): readonly string[] | null
}

export type SessionSourceRecord = {
  path: string
  size: number
  mtimeMs: number
  fileIdentity: string | null
  fingerprint: string
  indexedBytes: number
  parserVersion: number
  state: 'ready' | 'pending' | 'degraded'
  lastErrorCode: string | null
  updatedAtMs: number
}

export type PersistedBackfillState = {
  scope: string
  state: string
  watermark: string | null
  discovered: number
  indexed: number
  degraded: number
  lastErrorCode: string | null
  updatedAtMs: number
}

export interface SessionIndex extends SessionIndexReader, ActivityIndex {
  getSession(sessionId: string): IndexedSessionRow | null
  getSource(path: string): SessionSourceRecord | null
  listSources(): SessionSourceRecord[]
  countSources(): number
  getProjectionSeed(path: string): TranscriptProjection | null
  getBackfillState(scope: string): PersistedBackfillState | null
  updateSessionTitle?(sessionId: string, title: string): boolean
  getSessionEntryLocators(
    transcriptPath: string,
    entryTypes?: string[],
  ): SessionEntryLocatorPage | null
}

type SessionRow = {
  transcript_path: string
  session_id: string
  project_path: string
  title: string
  created_at: string
  modified_at: string
  modified_at_ms: number
  message_count: number
  work_dir: string | null
  agent_profile?: 'standard' | 'lean'
  permission_mode: string | null
  runtime_provider_id: string | null
  runtime_provider_present: number
  runtime_model_id: string | null
  effort_level: string | null
  openai_fast_mode: number | null
  repository_json: string | null
  worktree_session_json: string | null
}

type SourceRow = {
  path: string
  size_bytes: number
  mtime_ms: number
  file_identity: string | null
  prefix_hash: string
  indexed_bytes: number
  parser_version: number
  state: SessionSourceRecord['state']
  last_error_code: string | null
  updated_at_ms: number
}

type BackfillRow = {
  scope: string
  state: string
  watermark: string | null
  discovered: number
  indexed: number
  degraded: number
  last_error_code: string | null
  updated_at_ms: number
}

type SessionEntryRow = {
  ordinal: number
  jsonl_line: number
  byte_start: number
  byte_length: number
  entry_type: string
  message_id: string | null
  role: string | null
  timestamp: string | null
  parent_tool_use_id: string | null
}

function boundedInteger(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(0, Math.trunc(value!))
}

/** A picker query must not scan an unbounded session table synchronously.
 * Past this many rows the page is a lower bound: exact matches already seen
 * stay ranked first, and the caller reports the total as incomplete. */
const UNICODE_METADATA_SCAN_ROWS = 4096

function searchUnicodeSessionMetadata(operation: LocalIndexReadOperation, needle: string, limit: number, offset: number): SessionIndexPage {
  const rank = (row: SessionRow): number => {
    const names = [row.title.toLowerCase(), row.session_id.toLowerCase()]
    if (![...names, row.work_dir?.toLowerCase() ?? '', row.project_path.toLowerCase()].some(value => value.includes(needle))) return -1
    return names.includes(needle) ? 3 : names.some(value => value.startsWith(needle)) ? 2 : names.some(value => value.includes(needle)) ? 1 : 0
  }
  const scan = (visit: (row: SessionRow) => boolean) => {
    let last: SessionRow | undefined
    let scanned = 0
    while (scanned < UNICODE_METADATA_SCAN_ROWS) {
      const rows = operation.all<SessionRow>(`
        SELECT * FROM sessions
        ${last ? 'WHERE modified_at_ms < ? OR (modified_at_ms = ? AND session_id > ?) OR (modified_at_ms = ? AND session_id = ? AND transcript_path > ?)' : ''}
        ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC LIMIT 256
      `, ...(last ? [last.modified_at_ms, last.modified_at_ms, last.session_id, last.modified_at_ms, last.session_id, last.transcript_path] : []))
      for (const row of rows) {
        if (!visit(row)) return
        if (++scanned >= UNICODE_METADATA_SCAN_ROWS) return
      }
      if (rows.length < 256) return
      last = rows[rows.length - 1]
    }
  }
  // One pass. The scan cap bounds how many matches can be retained, so the
  // page can be sliced after ranking instead of scanning the table twice.
  const buckets: SessionRow[][] = [[], [], [], []]
  scan(row => {
    const value = rank(row)
    if (value >= 0) buckets[value]!.push(row)
    return true
  })
  const ordered = [3, 2, 1, 0].flatMap(value => buckets[value]!)
  return { sessions: ordered.slice(offset, offset + limit).map(sessionFromRow), total: ordered.length }
}

function sessionFromRow(row: SessionRow): IndexedSessionRow {
  return {
    transcriptPath: row.transcript_path,
    id: row.session_id,
    projectPath: row.project_path,
    ...summaryFromRow(row),
  }
}

function summaryFromRow(row: SessionRow): SessionListSummary {
  const repository = parseStoredJson<PersistedRepositorySession>(row.repository_json)
  const worktreeSession = row.worktree_session_json === 'null'
    ? null
    : parseStoredJson<PersistedWorktreeSession>(row.worktree_session_json)
  return {
    title: row.title,
    createdAt: row.created_at,
    modifiedAt: row.modified_at,
    messageCount: row.message_count,
    workDir: row.work_dir,
    agentProfile: row.agent_profile ?? 'standard',
    ...(row.permission_mode ? { permissionMode: row.permission_mode } : {}),
    ...(row.runtime_provider_present === 1
      ? { runtimeProviderId: row.runtime_provider_id }
      : {}),
    ...(row.runtime_model_id ? { runtimeModelId: row.runtime_model_id } : {}),
    ...(row.effort_level ? { effortLevel: row.effort_level } : {}),
    ...(row.openai_fast_mode != null ? { openAIFastMode: row.openai_fast_mode === 1 } : {}),
    ...(repository ? { repository } : {}),
    ...(row.worktree_session_json !== null ? { worktreeSession } : {}),
  }
}

export type FileListSummaryLookup = (file: string, stat: Stats) => SessionListSummary | undefined

const COMPATIBLE_LIST_SCHEMA = 10
const COMPATIBLE_LIST_PARSER = 18

// Only the file-list boundary reads rows from a schema we cannot migrate.
// Validate the values used by grouping, workspace resolution and search before
// a single malformed row can reach any of those consumers.
const compatibleSummary = z.object({
  title: z.string(),
  createdAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
  modifiedAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
  messageCount: z.number().int().nonnegative(),
  workDir: z.string().nullable(),
  agentProfile: z.enum(['standard', 'lean']),
  permissionMode: z.string().optional(),
  runtimeProviderId: z.string().nullish(),
  runtimeModelId: z.string().optional(),
  effortLevel: z.string().optional(),
  repository: z.object({
    requestedWorkDir: z.string(),
    repoRoot: z.string(),
    worktree: z.boolean(),
    worktreePath: z.string().optional(),
  }).optional(),
  worktreeSession: z.object({
    originalCwd: z.string(),
    worktreePath: z.string(),
    worktreeName: z.string(),
    sessionId: z.string(),
  }).nullish(),
})

/**
 * The additive v10 layout kept the ordinary session projection. Only reuse that
 * known layout and parser for list summaries. Files still determine membership
 * and freshness. No locators, launch lookups or activity reads use this cache.
 */
export function readCompatibleFileSummaries(scope: string, databasePath: string): FileListSummaryLookup | null {
  prepareManagedDatabasePath({ scope, databasePath, filename: 'index-v1.sqlite' })
  const db = new Database(databasePath, { readonly: true })
  try {
    if (db.query<{ user_version: number }, []>('PRAGMA user_version').get()?.user_version !== COMPATIBLE_LIST_SCHEMA) return null
    const rows = db.query<SessionRow & { prefix_hash: string; is_team_worker: number }, [number]>(`
      SELECT s.transcript_path, s.session_id, s.project_path, s.title, s.created_at,
        s.modified_at, s.message_count, s.work_dir, s.permission_mode, s.agent_profile,
        s.runtime_provider_id, s.runtime_provider_present, s.runtime_model_id,
        s.effort_level, s.openai_fast_mode, s.repository_json, s.worktree_session_json,
        s.is_team_worker, f.prefix_hash
      FROM sessions s JOIN source_files f ON f.path = s.transcript_path
      WHERE f.state = 'ready' AND f.parser_version = ? AND s.session_kind IS NULL
        -- Older writers ignored an empty title after a rename. Only repeated
        -- custom titles are ambiguous. Stop at the second matching entry.
        AND NOT EXISTS (
          SELECT 1 FROM session_entries e INDEXED BY session_entries_kind_idx
          WHERE e.transcript_path = s.transcript_path AND e.entry_type = 'custom-title'
          LIMIT 1 OFFSET 1
        )
      LIMIT 20000
    `).all(COMPATIBLE_LIST_PARSER)
    const summaries = new Map(rows.map(row => [row.transcript_path, row]))
    return (file, stat) => {
      const row = summaries.get(file)
      if (!row || !stat.isFile() || typeof row.prefix_hash !== 'string' ||
        row.project_path !== basename(dirname(file)) || row.session_id !== basename(file, '.jsonl')) return
      const fingerprint = deserializeSourceFingerprint(row.prefix_hash)
      if (!fingerprint || fingerprint.parserVersion !== COMPATIBLE_LIST_PARSER ||
        fingerprint.indexedBytes !== stat.size ||
        fingerprint.size !== stat.size || fingerprint.mtimeMs !== stat.mtimeMs ||
        fingerprint.ctimeMs !== stat.ctimeMs ||
        (fingerprint.fileIdentity !== null && fingerprint.fileIdentity !== `${stat.dev}:${stat.ino}`)) return
      const summary = summaryFromRow(row)
      if ((row.repository_json !== null && !summary.repository) ||
        (row.worktree_session_json !== null && summary.worktreeSession === undefined) ||
        (row.is_team_worker !== 0 && row.is_team_worker !== 1) ||
        !compatibleSummary.safeParse(summary).success) return
      return { ...summary, isTeamWorker: row.is_team_worker === 1 }
    }
  } finally {
    db.close()
  }
}

function sourceFromRow(row: SourceRow): SessionSourceRecord {
  return {
    path: row.path,
    size: row.size_bytes,
    mtimeMs: row.mtime_ms,
    fileIdentity: row.file_identity,
    fingerprint: row.prefix_hash,
    indexedBytes: row.indexed_bytes,
    parserVersion: row.parser_version,
    state: row.state,
    lastErrorCode: row.last_error_code,
    updatedAtMs: row.updated_at_ms,
  }
}

function parseStoredJson<T>(value: string | null | undefined): T | undefined {
  if (value === null || value === undefined) return undefined
  try {
    return JSON.parse(value) as T
  } catch {
    return undefined
  }
}

function backfillFromRow(row: BackfillRow): PersistedBackfillState {
  return {
    scope: row.scope,
    state: row.state,
    watermark: row.watermark,
    discovered: row.discovered,
    indexed: row.indexed,
    degraded: row.degraded,
    lastErrorCode: row.last_error_code,
    updatedAtMs: row.updated_at_ms,
  }
}

function locatorFromRow(row: SessionEntryRow): TranscriptEntryLocator {
  return {
    ordinal: row.ordinal,
    jsonlLine: row.jsonl_line,
    byteStart: row.byte_start,
    byteLength: row.byte_length,
    entryType: row.entry_type,
    messageId: row.message_id,
    role: row.role,
    timestamp: row.timestamp,
    parentToolUseId: row.parent_tool_use_id,
  }
}

export function createSessionIndex(database: LocalIndexDatabase): SessionIndex {
  const activityIndex = createActivityIndex(database)
  return {
    ...activityIndex,
    listSessions(options): SessionIndexPage {
      const limit = boundedInteger(options?.limit, 50)
      const offset = boundedInteger(options?.offset, 0)
      const project = options?.project

      return database.read(operation => {
        const total = project === undefined
          ? operation.get<{ total: number }>('SELECT COUNT(*) AS total FROM sessions WHERE is_team_worker = 0')?.total ?? 0
          : operation.get<{ total: number }>(
            'SELECT COUNT(*) AS total FROM sessions WHERE is_team_worker = 0 AND project_path = ?',
            project,
          )?.total ?? 0
        const rows = project === undefined
          ? operation.all<SessionRow>(`
              SELECT transcript_path, session_id, project_path, title, created_at,
                modified_at, message_count, work_dir, permission_mode, agent_profile,
                runtime_provider_id, runtime_provider_present,
                runtime_model_id, effort_level, openai_fast_mode,
                repository_json, worktree_session_json
              FROM sessions
              WHERE is_team_worker = 0
              ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC
              LIMIT ? OFFSET ?
            `, limit, offset)
          : operation.all<SessionRow>(`
              SELECT transcript_path, session_id, project_path, title, created_at,
                modified_at, message_count, work_dir, permission_mode, agent_profile,
                runtime_provider_id, runtime_provider_present,
                runtime_model_id, effort_level, openai_fast_mode,
                repository_json, worktree_session_json
              FROM sessions
              WHERE is_team_worker = 0 AND project_path = ?
              ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC
              LIMIT ? OFFSET ?
            `, project, limit, offset)

        return { sessions: rows.map(sessionFromRow), total }
      })
    },

    getSessionSuggestionMetadata(sessionIds): IndexedSessionRow[] {
      const ids = [...new Set(sessionIds)].slice(0, 100)
      if (!ids.length) return []
      return database.read(operation => operation.all<SessionRow>(`
        SELECT transcript_path, session_id, project_path, title, created_at,
          modified_at, message_count, work_dir, permission_mode, agent_profile,
          runtime_provider_id, runtime_provider_present, runtime_model_id,
          effort_level, openai_fast_mode, repository_json, worktree_session_json
        FROM sessions WHERE session_id IN (${ids.map(() => '?').join(',')})
        ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC
        LIMIT 100
      `, ...ids).map(sessionFromRow))
    },

    searchSessionMetadata(query, options): SessionIndexPage {
      const needle = query.trim().toLowerCase()
      const limit = Math.min(100, Math.max(1, boundedInteger(options?.limit, 30)))
      const offset = boundedInteger(options?.offset, 0)
      return database.read(operation => {
        // Bun SQLite's built-in lower() only folds ASCII. Keep common English
        // and uncased scripts on SQL, and scan metadata in bounded batches when
        // matching non-ASCII letters needs the same Unicode folding as JS.
        if (Array.from(needle).some(char => char.codePointAt(0)! > 127 && char.toLowerCase() !== char.toUpperCase())) {
          return searchUnicodeSessionMetadata(operation, needle, limit, offset)
        }
        // These Unicode capitals lowercase into ASCII (or an ASCII prefix),
        // so even an ASCII query must consider them on the fast path.
        const lower = (column: string) => `replace(replace(lower(${column}), 'K', 'k'), 'İ', 'i̇')`
        const title = lower('title')
        const sessionId = lower('session_id')
        const where = `instr(${title}, ?) > 0 OR instr(${sessionId}, ?) > 0 OR instr(${lower("coalesce(work_dir, '')")}, ?) > 0 OR instr(${lower('project_path')}, ?) > 0`
        const total = operation.get<{ total: number }>(`SELECT COUNT(*) AS total FROM sessions WHERE ${where}`, needle, needle, needle, needle)?.total ?? 0
        const rows = operation.all<SessionRow>(`
          SELECT transcript_path, session_id, project_path, title, created_at,
            modified_at, message_count, work_dir, permission_mode, agent_profile,
            runtime_provider_id, runtime_provider_present, runtime_model_id,
            effort_level, openai_fast_mode, repository_json, worktree_session_json
          FROM sessions WHERE ${where}
          ORDER BY CASE
            WHEN ? = '' THEN 0
            WHEN ${title} = ? OR ${sessionId} = ? THEN 3
            WHEN instr(${title}, ?) = 1 OR instr(${sessionId}, ?) = 1 THEN 2
            WHEN instr(${title}, ?) > 0 OR instr(${sessionId}, ?) > 0 THEN 1
            ELSE 0 END DESC,
            modified_at_ms DESC, session_id ASC, transcript_path ASC
          LIMIT ? OFFSET ?
        `, needle, needle, needle, needle, needle, needle, needle, needle, needle, needle, needle, limit, offset)
        return { sessions: rows.map(sessionFromRow), total }
      })
    },

    findSessionFiles(sessionId): SessionFileMatch[] {
      return database.read(operation => operation.all<{
        transcript_path: string
        project_path: string
      }>(`
          SELECT sessions.transcript_path, sessions.project_path
          FROM sessions
          JOIN source_files ON source_files.path = sessions.transcript_path
          WHERE sessions.session_id = ?
          ORDER BY source_files.mtime_ms DESC, sessions.transcript_path ASC
        `, sessionId).map(row => ({
        filePath: row.transcript_path,
        projectDir: row.project_path,
      })))
    },

    getSession(sessionId): IndexedSessionRow | null {
      return database.read(operation => {
        const row = operation.get<SessionRow>(`
          SELECT transcript_path, session_id, project_path, title, created_at,
            modified_at, message_count, work_dir, permission_mode, agent_profile,
            runtime_provider_id, runtime_provider_present,
            runtime_model_id, effort_level, openai_fast_mode,
            repository_json, worktree_session_json
          FROM sessions
          WHERE session_id = ?
          ORDER BY modified_at_ms DESC, transcript_path ASC
          LIMIT 1
        `, sessionId)
        return row ? sessionFromRow(row) : null
      })
    },

    getSessionByTranscriptPath(transcriptPath): IndexedSessionSnapshot | null {
      return database.read(operation => {
        const row = operation.get<SessionRow & SourceRow>(`
          SELECT sessions.transcript_path, sessions.session_id,
            sessions.project_path, sessions.title, sessions.created_at,
            sessions.modified_at, sessions.message_count, sessions.work_dir,
            sessions.permission_mode, sessions.agent_profile,
            sessions.runtime_provider_id, sessions.runtime_provider_present,
            sessions.runtime_model_id, sessions.effort_level,
            sessions.openai_fast_mode, sessions.repository_json,
            sessions.worktree_session_json,
            source_files.path, source_files.size_bytes, source_files.mtime_ms,
            source_files.file_identity, source_files.prefix_hash,
            source_files.indexed_bytes, source_files.parser_version,
            source_files.state, source_files.last_error_code,
            source_files.updated_at_ms
          FROM sessions
          JOIN source_files ON source_files.path = sessions.transcript_path
          WHERE sessions.transcript_path = ?
        `, transcriptPath)
        return row
          ? { session: sessionFromRow(row), source: sourceFromRow(row) }
          : null
      })
    },

    updateSessionTitle(sessionId, title): boolean {
      return database.write(operation => operation.run(
        'UPDATE sessions SET title = ? WHERE session_id = ?',
        title,
        sessionId,
      ).changes > 0)
    },

    findSearchCandidates(filters): IndexedSessionSearchCandidate[] {
      const clauses: string[] = []
      const values: Array<string | number> = []
      if (filters.project !== undefined) {
        clauses.push('project_path = ?')
        values.push(filters.project)
      }
      if (filters.modifiedAfterMs !== undefined) {
        clauses.push('modified_at_ms >= ?')
        values.push(filters.modifiedAfterMs)
      }
      if (filters.modifiedBeforeMs !== undefined) {
        clauses.push('modified_at_ms <= ?')
        values.push(filters.modifiedBeforeMs)
      }
      const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
      return database.read(operation => operation.all<Pick<
        SessionRow,
        | 'transcript_path'
        | 'session_id'
        | 'project_path'
        | 'title'
        | 'modified_at'
        | 'work_dir'
      >>(`
          SELECT transcript_path, session_id, project_path, title,
            modified_at, work_dir
          FROM sessions
          ${where}
          ORDER BY modified_at_ms DESC, session_id ASC, transcript_path ASC
        `, ...values).map(row => ({
        transcriptPath: row.transcript_path,
        id: row.session_id,
        title: row.title,
        modifiedAt: row.modified_at,
        projectPath: row.project_path,
        workDir: row.work_dir,
      })))
    },

    getSource(path): SessionSourceRecord | null {
      return database.read(operation => {
        const row = operation.get<SourceRow>(`
          SELECT path, size_bytes, mtime_ms, file_identity, prefix_hash,
            indexed_bytes, parser_version, state, last_error_code, updated_at_ms
          FROM source_files
          WHERE path = ?
        `, path)
        return row ? sourceFromRow(row) : null
      })
    },

    listSources(): SessionSourceRecord[] {
      return database.read(operation => operation.all<SourceRow>(`
          SELECT path, size_bytes, mtime_ms, file_identity, prefix_hash,
            indexed_bytes, parser_version, state, last_error_code, updated_at_ms
          FROM source_files
          ORDER BY path ASC
        `).map(sourceFromRow))
    },

    countSources(): number {
      return database.read(operation => operation.get<{ count: number }>(`
          SELECT COUNT(*) AS count
          FROM source_files
        `)?.count ?? 0)
    },

    getProjectionSeed(path): TranscriptProjection | null {
      return database.read(operation => {
        const row = operation.get<SessionRow & {
          indexed_bytes: number
          size_bytes: number
        }>(`
          SELECT sessions.transcript_path, sessions.session_id,
            sessions.project_path, sessions.title, sessions.created_at,
            sessions.modified_at, sessions.modified_at_ms,
            sessions.message_count, sessions.work_dir,
            sessions.permission_mode, sessions.agent_profile, sessions.runtime_provider_id,
            sessions.runtime_provider_present,
            sessions.runtime_model_id, sessions.effort_level, sessions.openai_fast_mode,
            sessions.repository_json, sessions.worktree_session_json,
            source_files.indexed_bytes, source_files.size_bytes
          FROM sessions
          JOIN source_files ON source_files.path = sessions.transcript_path
          WHERE sessions.transcript_path = ?
        `, path)
        if (!row) return null
        const repository = parseStoredJson<NonNullable<TranscriptProjection['summary']['repository']>>(
          row.repository_json,
        )
        const worktreeSession = row.worktree_session_json === 'null'
          ? null
          : parseStoredJson<NonNullable<TranscriptProjection['summary']['worktreeSession']>>(
            row.worktree_session_json,
          )
        return {
          summary: {
            title: row.title,
            createdAt: row.created_at,
            modifiedAt: row.modified_at,
            messageCount: row.message_count,
            workDir: row.work_dir,
            agentProfile: row.agent_profile ?? 'standard',
            ...(row.permission_mode ? { permissionMode: row.permission_mode } : {}),
            ...(row.runtime_provider_present === 1
              ? { runtimeProviderId: row.runtime_provider_id }
              : {}),
            ...(row.runtime_model_id ? { runtimeModelId: row.runtime_model_id } : {}),
            ...(row.effort_level ? { effortLevel: row.effort_level } : {}),
            ...(row.openai_fast_mode != null ? { openAIFastMode: row.openai_fast_mode === 1 } : {}),
            ...(repository ? { repository } : {}),
            ...(row.worktree_session_json !== null
              ? { worktreeSession }
              : {}),
          },
          indexedBytes: row.indexed_bytes,
          pendingTailBytes: row.size_bytes - row.indexed_bytes,
          // v1 intentionally does not persist reducer internals. A process restart
          // therefore rebuilds this source before accepting a later append.
          malformedLineCount: 0,
        }
      })
    },

    getBackfillState(scope): PersistedBackfillState | null {
      return database.read(operation => {
        const row = operation.get<BackfillRow>(`
          SELECT scope, state, watermark, discovered, indexed, degraded,
            last_error_code, updated_at_ms
          FROM backfill_state
          WHERE scope = ?
        `, scope)
        return row ? backfillFromRow(row) : null
      })
    },

    getSessionEntryLocators(transcriptPath, entryTypes): SessionEntryLocatorPage | null {
      const normalizedTypes = entryTypes === undefined
        ? undefined
        : [...new Set(entryTypes.filter(type => type.length > 0))].slice(0, 32)
      return database.read(operation => {
        const source = operation.get<SourceRow>(`
          SELECT path, size_bytes, mtime_ms, file_identity, prefix_hash,
            indexed_bytes, parser_version, state, last_error_code, updated_at_ms
          FROM source_files
          WHERE path = ?
        `, transcriptPath)
        if (!source) return null

        let rows: SessionEntryRow[]
        if (normalizedTypes === undefined) {
          rows = operation.all<SessionEntryRow>(`
            SELECT ordinal, jsonl_line, byte_start, byte_length, entry_type,
              message_id, role, timestamp, parent_tool_use_id
            FROM session_entries
            WHERE transcript_path = ?
            ORDER BY ordinal ASC
          `, transcriptPath)
        } else if (normalizedTypes.length === 0) {
          rows = []
        } else {
          const placeholders = normalizedTypes.map(() => '?').join(', ')
          rows = operation.all<SessionEntryRow>(`
            SELECT ordinal, jsonl_line, byte_start, byte_length, entry_type,
              message_id, role, timestamp, parent_tool_use_id
            FROM session_entries
            WHERE transcript_path = ? AND entry_type IN (${placeholders})
            ORDER BY ordinal ASC
          `, transcriptPath, ...normalizedTypes)
        }

        return {
          source: sourceFromRow(source),
          entries: rows.map(locatorFromRow),
        }
      })
    },
  }
}
