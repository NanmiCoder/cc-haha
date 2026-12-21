import { randomUUID } from 'node:crypto'
import { ApiError } from '../middleware/errorHandler.js'
import type { IndexedSessionRow } from './localIndex/sessionIndex.js'
import type { SessionListItem } from './sessionService.js'

export type ProjectHistoryOptions = {
  projectRoot: string
  limit?: number
  cursor?: string
  beforeModifiedAt?: string
  beforeId?: string
  archived?: boolean
}
export type RecentHistoryOptions = {
  limit?: number
  cursor?: string
  beforeModifiedAt?: string
  beforeId?: string
  archived?: boolean
}
export type ProjectPreviewOptions = {
  alwaysIncludeIds?: ReadonlySet<string>
}
export type ProjectHistoryPage = { sessions: SessionListItem[]; nextCursor: string | null }
export type ProjectSessionPreviews = {
  sessions: SessionListItem[]
  projects: Array<{ projectRoot: string; total: number; archivedTotal?: number }>
  total: number
}
export type ProjectHistoryRow = IndexedSessionRow & { logicalProjectRoot: string }
type Snapshot = { identityRevision: string; scope: string; root: string | null; archived: boolean; expiresAt: number; rows: ProjectHistoryRow[] }

const SNAPSHOT_TTL_MS = 5 * 60_000
const SNAPSHOT_LIMIT = 16
const SNAPSHOT_ROW_BUDGET = 50_000
const EMPTY_PINNED_IDS: ReadonlySet<string> = new Set()

/** In-memory order snapshots keep inserts and resumed sessions from shifting pages. */
export class ProjectSessionHistory {
  private catalog: { key: string; expiresAt: number; rows: ProjectHistoryRow[] } | null = null
  private readonly requests = new Map<string, Promise<ProjectHistoryRow[]>>()
  private readonly previewRequests = new Map<string, Promise<ProjectSessionPreviews>>()
  private readonly snapshots = new Map<string, Snapshot>()

  constructor(private readonly source: {
    now: () => number
    scope: () => string
    revision: () => string
    mutation: () => string
    identityRevision?: () => string
    load: () => Promise<ProjectHistoryRow[]>
    hydrate: (row: ProjectHistoryRow, archived: boolean) => Promise<SessionListItem | null>
    archiveIds: () => ReadonlySet<string>
    pinnedIds?: () => ReadonlySet<string>
    pinnedRevision?: () => string
  }) {}

  async list(options: ProjectHistoryOptions): Promise<ProjectHistoryPage> {
    const { projectRoot, cursor, beforeModifiedAt, beforeId } = options
    if (typeof projectRoot !== 'string' || !projectRoot.trim() || projectRoot.length > 8192 || projectRoot.includes('\0')) {
      throw ApiError.badRequest('A valid projectRoot is required')
    }
    const requestedLimit = options.limit ?? 50
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit <= 0) throw ApiError.badRequest('Invalid limit')
    const limit = Math.min(100, requestedLimit)
    const beforeTime = parseHistoryBoundary(cursor, beforeModifiedAt, beforeId)

    const scope = this.source.scope()
    this.prune(scope)
    let snapshotId: string
    let snapshot: Snapshot
    let offset = 0
    if (cursor !== undefined) {
      const decoded = this.decodeCursor(cursor)
      snapshotId = decoded.snapshot
      offset = decoded.offset
      const found = this.snapshots.get(snapshotId)
      if (!found) throw this.expired()
      if (found.identityRevision !== (this.source.identityRevision?.() ?? '')) throw new ApiError(409, 'Project identities changed; retry from the first page', 'PROJECT_HISTORY_CHANGED')
      if (found.scope !== scope || found.root !== projectRoot || found.archived !== Boolean(options.archived)) throw ApiError.badRequest('Cursor does not belong to this project or archive view')
      if (offset > found.rows.length) throw ApiError.badRequest('Invalid cursor position')
      snapshot = found
    } else {
      const catalog = await this.loadCatalog()
      if (scope !== this.source.scope()) throw this.expired()
      const seen = new Set<string>()
      const archiveIds = this.source.archiveIds()
      const rows = catalog.filter((row) => {
        if (row.logicalProjectRoot !== projectRoot || seen.has(row.id) || archiveIds.has(row.id) !== Boolean(options.archived)) return false
        seen.add(row.id)
        if (beforeTime === null) return true
        const time = Date.parse(row.modifiedAt)
        return row.id !== beforeId && (time < beforeTime || (time === beforeTime && row.id.localeCompare(beforeId!) > 0))
      })
      snapshotId = randomUUID()
      snapshot = { identityRevision: this.source.identityRevision?.() ?? '', scope, root: projectRoot, archived: Boolean(options.archived), expiresAt: this.source.now() + SNAPSHOT_TTL_MS, rows }
      this.snapshots.set(snapshotId, snapshot)
      this.prune(scope)
    }

    return this.hydrateSnapshotPage(snapshotId, snapshot, offset, limit, scope)
  }

  /** Browse sessions across all projects in global reverse-chronological order. */
  async listRecent(options: RecentHistoryOptions = {}): Promise<ProjectHistoryPage> {
    const { cursor, beforeModifiedAt, beforeId } = options
    const requestedLimit = options.limit ?? 50
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit <= 0) throw ApiError.badRequest('Invalid limit')
    const limit = Math.min(100, requestedLimit)
    const beforeTime = parseHistoryBoundary(cursor, beforeModifiedAt, beforeId)

    const scope = this.source.scope()
    this.prune(scope)
    let snapshotId: string
    let snapshot: Snapshot
    let offset = 0
    if (cursor !== undefined) {
      const decoded = this.decodeCursor(cursor)
      snapshotId = decoded.snapshot
      offset = decoded.offset
      const found = this.snapshots.get(snapshotId)
      if (!found) throw this.expired()
      if (found.identityRevision !== (this.source.identityRevision?.() ?? '')) throw new ApiError(409, 'Project identities changed; retry from the first page', 'PROJECT_HISTORY_CHANGED')
      if (found.scope !== scope || found.root !== null || found.archived !== Boolean(options.archived)) throw ApiError.badRequest('Cursor does not belong to this history view')
      if (offset > found.rows.length) throw ApiError.badRequest('Invalid cursor position')
      snapshot = found
    } else {
      const catalog = await this.loadCatalog()
      if (scope !== this.source.scope()) throw this.expired()
      const seen = new Set<string>()
      const archiveIds = this.source.archiveIds()
      const rows = catalog.filter((row) => {
        if (seen.has(row.id) || archiveIds.has(row.id) !== Boolean(options.archived)) return false
        seen.add(row.id)
        if (beforeTime === null) return true
        const time = Date.parse(row.modifiedAt)
        return row.id !== beforeId && (time < beforeTime || (time === beforeTime && row.id.localeCompare(beforeId!) > 0))
      })
      snapshotId = randomUUID()
      snapshot = { identityRevision: this.source.identityRevision?.() ?? '', scope, root: null, archived: Boolean(options.archived), expiresAt: this.source.now() + SNAPSHOT_TTL_MS, rows }
      this.snapshots.set(snapshotId, snapshot)
      this.prune(scope)
    }

    return this.hydrateSnapshotPage(snapshotId, snapshot, offset, limit, scope)
  }

  private async hydrateSnapshotPage(
    snapshotId: string,
    snapshot: Snapshot,
    offset: number,
    limit: number,
    scope: string,
  ): Promise<ProjectHistoryPage> {
    // Keep validation and hydration page-sized. Deleted files consume a cursor
    // position but not a rendered row, so sparse pages still make progress.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (snapshot.identityRevision !== (this.source.identityRevision?.() ?? '')) throw new ApiError(409, 'Project identities changed; retry from the first page', 'PROJECT_HISTORY_CHANGED')
      const mutation = this.source.mutation()
      const archiveIds = this.source.archiveIds()
      const sessions: SessionListItem[] = []
      let nextOffset = offset
      while (nextOffset < snapshot.rows.length && sessions.length < limit && nextOffset - offset < limit * 2) {
        const row = snapshot.rows[nextOffset++]!
        if (archiveIds.has(row.id) !== snapshot.archived) continue
        const session = await this.source.hydrate(row, snapshot.archived)
        if (session) sessions.push(session)
      }
      if (mutation !== this.source.mutation()) continue
      if (scope !== this.source.scope()) throw this.expired()
      snapshot.expiresAt = this.source.now() + SNAPSHOT_TTL_MS
      this.snapshots.delete(snapshotId)
      this.snapshots.set(snapshotId, snapshot)
      this.prune(scope)
      return {
        sessions,
        nextCursor: nextOffset < snapshot.rows.length
          ? Buffer.from(JSON.stringify({ snapshot: snapshotId, offset: nextOffset })).toString('base64url')
          : null,
      }
    }
    throw new ApiError(409, 'Project history changed during loading; retry from the first page', 'PROJECT_HISTORY_CHANGED')
  }

  /** Return only the newest rows needed to paint each sidebar project group. */
  async listPreviews(requestedLimit = 6, options?: ProjectPreviewOptions): Promise<ProjectSessionPreviews> {
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit <= 0) {
      throw ApiError.badRequest('Invalid per-project limit')
    }
    const limit = Math.min(20, requestedLimit)
    const scope = this.source.scope()
    const alwaysIncludeIds = options?.alwaysIncludeIds
    const sortedAlwaysInclude = alwaysIncludeIds && alwaysIncludeIds.size > 0
      ? [...alwaysIncludeIds].sort()
      : []
    const requestKey = JSON.stringify([scope, limit, sortedAlwaysInclude])
    const existing = this.previewRequests.get(requestKey)
    if (existing) return existing

    const request = this.runListPreviews(scope, limit, sortedAlwaysInclude)
    this.previewRequests.set(requestKey, request)
    try {
      return await request
    } finally {
      if (this.previewRequests.get(requestKey) === request) {
        this.previewRequests.delete(requestKey)
      }
    }
  }

  private async runListPreviews(
    scope: string,
    limit: number,
    sortedAlwaysInclude: readonly string[],
  ): Promise<ProjectSessionPreviews> {
    const alwaysIncludeIds = sortedAlwaysInclude.length > 0 ? new Set(sortedAlwaysInclude) : undefined

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const mutation = this.source.mutation()
      const pinnedRevision = this.source.pinnedRevision?.() ?? ''
      const catalog = await this.loadCatalog()
      if (scope !== this.source.scope()) throw this.expired()
      const archiveIds = this.source.archiveIds()
      const pinnedIds = this.source.pinnedIds?.() ?? EMPTY_PINNED_IDS

      const grouped = new Map<string, { total: number; archivedTotal: number; rows: ProjectHistoryRow[]; seen: Set<string> }>()
      const pinnedRows: ProjectHistoryRow[] = []
      const seenPinnedIds = new Set<string>()
      const alwaysIncludeRows: ProjectHistoryRow[] = []
      const seenAlwaysIncludeIds = new Set<string>()
      for (const row of catalog) {
        let project = grouped.get(row.logicalProjectRoot)
        if (!project) {
          project = { total: 0, archivedTotal: 0, rows: [], seen: new Set() }
          grouped.set(row.logicalProjectRoot, project)
        }
        if (project.seen.has(row.id)) continue
        project.seen.add(row.id)
        if (archiveIds.has(row.id)) {
          project.archivedTotal += 1
          continue
        }
        project.total += 1
        // Pinned rows are always hydrated separately so pinning the newest
        // sessions in a project never starves its unpinned preview budget.
        if (pinnedIds.has(row.id)) {
          if (!seenPinnedIds.has(row.id)) {
            seenPinnedIds.add(row.id)
            pinnedRows.push(row)
          }
          continue
        }
        if (alwaysIncludeIds?.has(row.id) && !seenAlwaysIncludeIds.has(row.id)) {
          seenAlwaysIncludeIds.add(row.id)
          alwaysIncludeRows.push(row)
        }
        // Keep a bounded fallback tail so a handful of stale index rows do not
        // leave an otherwise healthy project preview empty.
        if (project.rows.length < limit * 2) project.rows.push(row)
      }

      const sessions: SessionListItem[] = []
      const attemptedIds = new Set<string>()
      for (const project of grouped.values()) {
        let hydrated = 0
        for (const row of project.rows) {
          attemptedIds.add(row.id)
          const session = await this.source.hydrate(row, false)
          if (session) {
            sessions.push(session)
            hydrated += 1
          }
          if (hydrated >= limit) break
        }
      }
      // Always hydrate non-archived pinned sessions and live running/waiting
      // sessions even when they have aged past a project's preview window.
      for (const row of [...pinnedRows, ...alwaysIncludeRows]) {
        if (attemptedIds.has(row.id)) continue
        attemptedIds.add(row.id)
        const session = await this.source.hydrate(row, false)
        if (session) sessions.push(session)
      }
      if (mutation !== this.source.mutation() || pinnedRevision !== (this.source.pinnedRevision?.() ?? '')) continue
      if (scope !== this.source.scope()) throw this.expired()

      sessions.sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt) || a.id.localeCompare(b.id))
      const projects = [...grouped.entries()].map(([projectRoot, project]) => ({
        projectRoot,
        total: project.total,
        ...(project.archivedTotal > 0 ? { archivedTotal: project.archivedTotal } : {}),
      }))
      return {
        sessions,
        projects,
        total: projects.reduce((sum, project) => sum + project.total, 0),
      }
    }
    throw new ApiError(409, 'Project history changed during loading; retry', 'PROJECT_HISTORY_CHANGED')
  }

  private async loadCatalog(): Promise<ProjectHistoryRow[]> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const key = this.source.revision()
      if (this.catalog?.key === key && this.catalog.expiresAt > this.source.now()) return this.catalog.rows
      let request = this.requests.get(key)
      if (!request) {
        request = this.source.load()
        this.requests.set(key, request)
      }
      let rows: ProjectHistoryRow[]
      try { rows = await request } finally {
        if (this.requests.get(key) === request) this.requests.delete(key)
      }
      if (key !== this.source.revision()) continue
      rows.sort((a, b) => Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt) || a.id.localeCompare(b.id) || a.transcriptPath.localeCompare(b.transcriptPath))
      // A building index can commit its first row before its revision changes.
      // Let the next sidebar poll see it rather than caching an empty launch.
      this.catalog = rows.length ? { key, expiresAt: this.source.now() + 5000, rows } : null
      return rows
    }
    throw new ApiError(409, 'Project history changed during loading; retry from the first page', 'PROJECT_HISTORY_CHANGED')
  }

  private decodeCursor(cursor: string): { snapshot: string; offset: number } {
    try {
      if (typeof cursor !== 'string' || cursor.length > 256 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error()
      const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
      if (!value || typeof value.snapshot !== 'string' || !/^[0-9a-f-]{36}$/.test(value.snapshot) || !Number.isSafeInteger(value.offset) || value.offset < 0) throw new Error()
      return value
    } catch { throw ApiError.badRequest('Invalid project history cursor') }
  }

  private expired() {
    return new ApiError(409, 'Project history cursor expired; retry from the first page', 'PROJECT_HISTORY_CURSOR_EXPIRED')
  }

  private prune(scope: string) {
    for (const [id, snapshot] of this.snapshots) {
      if (snapshot.scope !== scope || snapshot.expiresAt <= this.source.now()) this.snapshots.delete(id)
    }
    let rows = [...this.snapshots.values()].reduce((total, snapshot) => total + snapshot.rows.length, 0)
    // A single unusually large project remains browsable; the budget evicts
    // other snapshots instead of silently truncating its history.
    while (this.snapshots.size > SNAPSHOT_LIMIT || (rows > SNAPSHOT_ROW_BUDGET && this.snapshots.size > 1)) {
      const oldest = this.snapshots.keys().next().value!
      rows -= this.snapshots.get(oldest)!.rows.length
      this.snapshots.delete(oldest)
    }
  }
}

function parseHistoryBoundary(
  cursor: string | undefined,
  beforeModifiedAt: string | undefined,
  beforeId: string | undefined,
): number | null {
  if ((beforeModifiedAt === undefined) !== (beforeId === undefined) || (cursor !== undefined && beforeId !== undefined)) {
    throw ApiError.badRequest('Use beforeModifiedAt and beforeId together on the first page only')
  }
  const beforeTime = beforeModifiedAt === undefined ? null : Date.parse(beforeModifiedAt)
  if (beforeTime !== null && (!Number.isFinite(beforeTime) || typeof beforeId !== 'string' || !beforeId || beforeId.length > 256 || beforeId.includes('\0'))) {
    throw ApiError.badRequest('Invalid history boundary')
  }
  return beforeTime
}
