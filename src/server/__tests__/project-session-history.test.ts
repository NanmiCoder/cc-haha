import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleSessionsApi } from '../api/sessions.js'
import { SessionService } from '../services/sessionService.js'
import { createLocalIndexCoordinator } from '../services/localIndex/coordinator.js'
import { openLocalIndexDatabase, type LocalIndexWriteOperation } from '../services/localIndex/database.js'
import { createSessionIndex, type IndexedSessionRow, type LocalIndexGateway } from '../services/localIndex/sessionIndex.js'
import { createSessionProjector } from '../services/localIndex/sessionProjector.js'
import type { LocalIndexMode, LocalIndexStatus } from '../services/localIndex/types.js'
import { sanitizePath } from '../../utils/sessionStoragePortable.js'

let configDir: string
let projectRoot: string
let previousConfigDir: string | undefined
const idFor = (n: number) => `${String(n).padStart(8, '0')}-bbbb-cccc-dddd-eeeeeeeeeeee`

beforeEach(async () => {
  previousConfigDir = process.env.CLAUDE_CONFIG_DIR
  configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'project-history-'))
  process.env.CLAUDE_CONFIG_DIR = configDir
  projectRoot = path.join(await fs.realpath(configDir), 'project')
  await fs.mkdir(projectRoot, { recursive: true })
})
afterEach(async () => {
  if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
  else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
  await fs.rm(configDir, { recursive: true, force: true })
})

async function seed(n: number, options: { root?: string; workDir?: string; timestamp?: string } = {}): Promise<IndexedSessionRow> {
  const root = options.root ?? projectRoot
  const workDir = options.workDir ?? root
  const projectPath = sanitizePath(workDir)
  const transcriptPath = path.join(configDir, 'projects', projectPath, `${idFor(n)}.jsonl`)
  const timestamp = options.timestamp ?? new Date(Date.UTC(2020, 0, 1, 0, 0, 1000 - n)).toISOString()
  const worktreeSession = workDir !== root ? {
    originalCwd: root, worktreePath: workDir, worktreeName: 'old', sessionId: idFor(n),
  } : undefined
  await fs.mkdir(path.dirname(transcriptPath), { recursive: true })
  await fs.writeFile(transcriptPath, [
    { type: 'session-meta', workDir, permissionMode: 'plan', runtimeProviderId: 'fixture', runtimeModelId: 'fixture-model' },
    ...(worktreeSession ? [{ type: 'worktree-state', worktreeSession }] : []),
    { type: 'user', timestamp, uuid: `message-${n}`, message: { role: 'user', content: `History ${n}` } },
  ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
  return { transcriptPath, id: idFor(n), title: `History ${n}`, createdAt: timestamp, modifiedAt: timestamp, messageCount: 1, projectPath, workDir, worktreeSession, permissionMode: 'plan', runtimeProviderId: 'fixture', runtimeModelId: 'fixture-model' }
}

function gateway(rows: IndexedSessionRow[], mode: LocalIndexMode, state: LocalIndexStatus['state'] = 'ready'): LocalIndexGateway {
  const status = { mode, state, discovered: rows.length, indexed: rows.length, degradedSources: 0, databaseBytes: 0, walBytes: 0, lastUpdatedAt: '2026-01-01T00:00:00.000Z', lastErrorCode: null }
  return {
    getMode: () => mode, getPublicStatus: () => status, isSessionScopeReady: () => state === 'ready',
    start: async () => {}, stop: async () => {}, rebuild: async () => status,
    listSessions: (options) => ({ sessions: rows.slice(options?.offset ?? 0, (options?.offset ?? 0) + (options?.limit ?? 50)), total: rows.length }),
    findSessionFiles: (id) => rows.filter(row => row.id === id).map(row => ({ filePath: row.transcriptPath, projectDir: row.projectPath })),
    getSession: (id) => rows.find(row => row.id === id) ?? null,
  }
}

function request(params: Record<string, string>, method = 'GET') {
  const url = new URL(`http://127.0.0.1/api/sessions/project-history?${new URLSearchParams(params)}`)
  return handleSessionsApi(new Request(url, { method }), url, ['api', 'sessions', 'project-history'])
}

function recentRequest(params: Record<string, string> = {}, method = 'GET') {
  const url = new URL(`http://127.0.0.1/api/sessions/recent-history?${new URLSearchParams(params)}`)
  return handleSessionsApi(new Request(url, { method }), url, ['api', 'sessions', 'recent-history'])
}

function sidebarRequest(params: Record<string, string>) {
  const url = new URL(`http://127.0.0.1/api/sessions?${new URLSearchParams(params)}`)
  return handleSessionsApi(new Request(url), url, ['api', 'sessions'])
}

async function newerIndex(rows: IndexedSessionRow[], customize: (db: LocalIndexWriteOperation) => void) {
  const databasePath = path.join(configDir, 'cc-haha', 'db', 'index-v1.sqlite')
  const database = openLocalIndexDatabase({ path: databasePath, scope: configDir })
  try {
    const index = createSessionIndex(database)
    const projector = createSessionProjector({ database, index, scope: configDir, parserVersion: 18 })
    for (const row of rows) {
      await projector.projectSource({
        path: row.transcriptPath, sessionId: row.id, projectPath: row.projectPath,
        fallbackCreatedAt: row.createdAt, fallbackModifiedAt: row.modifiedAt,
        fallbackWorkDir: row.workDir, modifiedAtMs: Date.parse(row.modifiedAt),
      })
    }
    database.write(db => {
      db.exec('ALTER TABLE sessions ADD COLUMN session_kind TEXT; PRAGMA user_version = 10')
      customize(db)
    })
  } finally { database.close() }
  const clock = { now: 0 }
  const log: string[] = []
  const coordinator = createLocalIndexCoordinator({
    resolveMode: () => ({ mode: 'on', warningCode: null }),
    resolveScope: () => configDir,
    resolveDatabasePath: () => databasePath,
    now: () => clock.now,
    log: line => log.push(line),
  })
  const service = new SessionService(coordinator)
  const internals = service as unknown as { scanSessionListSummary: (file: string, ...args: unknown[]) => Promise<unknown> }
  const scan = spyOn(internals, 'scanSessionListSummary')
  return { service, coordinator, databasePath, clock, log, scan }
}

describe('logical project session history', () => {
  it('reuses only unchanged file summaries for sidebar, reference search and tab restore with a newer additive index', async () => {
    const rows = await Promise.all([0, 1, 2, 3, 4].map(n => seed(n)))
    const { service, coordinator, databasePath, clock, log, scan } = await newerIndex(rows, db => {
      db.run('UPDATE source_files SET prefix_hash = ? WHERE path = ?', 'unknown', rows[4]!.transcriptPath)
    })
    const before = await fs.readFile(databasePath)
    await fs.appendFile(rows[1]!.transcriptPath, JSON.stringify({ type: 'custom-title', customTitle: 'Updated' }) + '\n')
    await fs.unlink(rows[2]!.transcriptPath)
    const added = await seed(5)
    try {
      await coordinator.start()
      await coordinator.start()
      expect(coordinator.getPublicStatus()).toMatchObject({ state: 'degraded', lastErrorCode: 'SCHEMA_UNSUPPORTED' })
      const [sidebar, tabs] = await Promise.all([service.listProjectPreviews(), service.listSessions({ limit: 200 })])
      for (const result of [sidebar, tabs]) {
        expect(result.sessions.map(row => row.title)).toEqual(['History 0', 'Updated', 'History 3', 'History 4', 'History 5'])
        expect(result.total).toBe(5)
      }
      expect(scan.mock.calls.map(call => call[0]).sort()).toEqual([rows[1]!.transcriptPath, rows[4]!.transcriptPath, added.transcriptPath].sort())
      expect(log.filter(line => line.startsWith('opening '))).toHaveLength(1)
      expect(coordinator.isSessionScopeReady()).toBe(false)
      expect(coordinator.getSessionEntryLocators?.(rows[0]!.transcriptPath)).toBeNull()
      // An older saved tab outside the first page and the time-limited picker
      // must not start another transcript pass after startup.
      scan.mockClear()
      expect((await service.listSessions({ limit: 1 })).sessions.map(row => row.id)).toEqual([idFor(0)])
      expect((await service.getSessionSummary(idFor(3)))?.title).toBe('History 3')
      expect((await service.searchSessionMetadata(idFor(0))).sessions.map(row => row.id)).toEqual([idFor(0)])
      expect(scan).not.toHaveBeenCalled()
      clock.now += 5001
      await coordinator.start()
      expect(log.filter(line => line.startsWith('opening '))).toHaveLength(2)
      await fs.appendFile(rows[0]!.transcriptPath, JSON.stringify({ type: 'custom-title', customTitle: 'Changed later' }) + '\n')
      expect((await service.searchSessionMetadata('Changed later')).sessions.map(row => row.id)).toEqual([idFor(0)])
      expect(scan.mock.calls.map(call => call[0])).toEqual([rows[0]!.transcriptPath])
    } finally {
      scan.mockRestore()
      await coordinator.stop()
    }
    expect((await fs.readFile(databasePath)).equals(before)).toBe(true)
  })

  it('falls back per file when newer index rows contain invalid workspace or search metadata', async () => {
    const rows = await Promise.all([0, 1, 2, 3, 4].map(n => seed(n)))
    const { service, coordinator, scan } = await newerIndex(rows, db => {
      db.run('UPDATE sessions SET repository_json = ? WHERE session_id = ?', '{"repoRoot":42}', idFor(1))
      db.run('UPDATE sessions SET worktree_session_json = ? WHERE session_id = ?', '{"originalCwd":[]}', idFor(2))
      db.run('UPDATE sessions SET repository_json = ? WHERE session_id = ?', '{', idFor(3))
      db.run('UPDATE sessions SET title = ? WHERE session_id = ?', new Uint8Array([1]), idFor(4))
    })
    try {
      await coordinator.start()
      for (const result of [await service.listProjectPreviews(), await service.listSessions()]) {
        expect(result.sessions.map(item => item.title)).toEqual(rows.map(row => row.title))
        expect(result.sessions.every(item => item.projectRoot === projectRoot)).toBe(true)
      }
      expect((await service.searchSessionMetadata('History')).total).toBe(rows.length)
      expect(scan.mock.calls.map(call => call[0]).sort()).toEqual(rows.slice(1).map(row => row.transcriptPath).sort())
    } finally {
      scan.mockRestore()
      await coordinator.stop()
    }
  })

  it('ignores a stale projected title after an external title clear in an existing newer index', async () => {
    const rows = await Promise.all([0, 1].map(n => seed(n)))
    const title = (customTitle: string) => JSON.stringify({ type: 'custom-title', customTitle }) + '\n'
    const staleTitle = 'Cleared custom title'
    await fs.appendFile(rows[0]!.transcriptPath, title(staleTitle) + title(''))
    await fs.appendFile(rows[1]!.transcriptPath, title('Kept'))
    const { service, coordinator, scan } = await newerIndex(rows, db => {
      // Simulate an already persisted projection from a writer that ignored empty titles.
      db.run('UPDATE sessions SET title = ? WHERE session_id = ?', staleTitle, idFor(0))
    })
    try {
      await coordinator.start()
      for (const result of [await service.listProjectPreviews(), await service.listSessions()]) {
        expect(result.sessions.map(row => row.title)).toEqual(['History 0', 'Kept'])
      }
      expect((await service.getSessionSummary(idFor(0)))?.title).toBe('History 0')
      expect((await service.searchSessionMetadata(staleTitle)).total).toBe(0)
      expect(scan.mock.calls.map(call => call[0])).toEqual([rows[0]!.transcriptPath])
    } finally {
      scan.mockRestore()
      await coordinator.stop()
    }
  })

  it('hydrates only a bounded preview for every logical project', async () => {
    const anotherRoot = path.join(configDir, 'another-project')
    const rows = await Promise.all([
      seed(0),
      seed(1),
      seed(2),
      seed(3, { root: anotherRoot }),
      seed(4, { root: anotherRoot }),
      seed(5, { root: anotherRoot }),
    ])
    const service = new SessionService(gateway(rows, 'on'))
    const internals = service as unknown as { hydrateIndexedSession: (...args: unknown[]) => Promise<unknown> }
    const hydrate = spyOn(internals, 'hydrateIndexedSession')
    try {
      const preview = await service.listProjectPreviews(2)

      expect(preview.sessions.map(session => session.id)).toEqual([
        idFor(0), idFor(1), idFor(3), idFor(4),
      ])
      expect(preview.projects).toEqual([
        { projectRoot, total: 3 },
        { projectRoot: anotherRoot, total: 3 },
      ])
      expect(preview.total).toBe(6)
      expect(hydrate).toHaveBeenCalledTimes(4)
    } finally { hydrate.mockRestore() }
  })

  it('validates sidebar preview limits at the API boundary', async () => {
    await seed(0)
    const response = await sidebarRequest({ view: 'sidebar', perProjectLimit: '1' })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      sessions: [expect.objectContaining({ id: idFor(0) })],
      projects: [{ projectRoot, total: 1 }],
      total: 1,
    })
    for (const params of [
      { view: 'unknown' },
      { view: 'sidebar', perProjectLimit: '0' },
      { view: 'sidebar', perProjectLimit: '2junk' },
    ]) expect((await sidebarRequest(params)).status).toBe(400)
  })

  it('overlays runtime metadata from the unread tail of a pending source, refreshed off the request path', async () => {
    const row = await seed(0)
    const indexedBytes = (await fs.stat(row.transcriptPath)).size
    let progress: { state: 'ready' | 'pending' | 'degraded'; indexedBytes: number } = { state: 'pending', indexedBytes }
    const index: LocalIndexGateway = { ...gateway([row], 'on'), getSourceProgress: () => progress }
    const service = new SessionService(index)
    const internals = service as unknown as { overlayRefreshSettled: () => Promise<void> }
    const append = (entry: Record<string, unknown>) =>
      fs.appendFile(row.transcriptPath, JSON.stringify({ type: 'session-meta', ...entry }) + '\n')
    // A hydrate only ever queues a refresh and returns the index's current
    // runtime; it never folds the tail itself. Settle the background queue,
    // then hydrate again to observe what it folded.
    const runtime = async () => {
      await service.listSessions()
      await internals.overlayRefreshSettled()
      const [session] = (await service.listSessions()).sessions
      return [session?.runtimeProviderId, session?.runtimeModelId, session?.effortLevel]
    }

    expect(await runtime()).toEqual(['fixture', 'fixture-model', undefined])
    await append({ runtimeProviderId: 'tail', runtimeModelId: 'tail-model', effortLevel: 'max' })
    expect(await runtime()).toEqual(['tail', 'tail-model', 'max'])
    await append({ runtimeProviderId: 'newer', runtimeModelId: 'newer-model' })
    expect(await runtime()).toEqual(['newer', 'newer-model', undefined])
    progress = { state: 'ready', indexedBytes }
    expect(await runtime()).toEqual(['fixture', 'fixture-model', undefined])
  })

  it('never blocks a hydrate on the tail fold, and folds pending sources one at a time', async () => {
    const rowA = await seed(0)
    const rowB = await seed(1)
    const indexedBytesByPath = new Map([
      [rowA.transcriptPath, (await fs.stat(rowA.transcriptPath)).size],
      [rowB.transcriptPath, (await fs.stat(rowB.transcriptPath)).size],
    ])
    await fs.appendFile(rowA.transcriptPath, JSON.stringify({ type: 'session-meta', runtimeProviderId: 'tail-a', runtimeModelId: 'tail-a-model' }) + '\n')
    await fs.appendFile(rowB.transcriptPath, JSON.stringify({ type: 'session-meta', runtimeProviderId: 'tail-b', runtimeModelId: 'tail-b-model' }) + '\n')
    const index: LocalIndexGateway = {
      ...gateway([rowA, rowB], 'on'),
      getSourceProgress: (filePath: string) => ({ state: 'pending' as const, indexedBytes: indexedBytesByPath.get(filePath)! }),
    }
    const service = new SessionService(index)
    const internals = service as unknown as {
      refreshUnindexedRuntimeOverlay: (filePath: string, base: unknown) => Promise<unknown>
      overlayRefreshSettled: () => Promise<void>
    }
    let concurrent = 0
    let maxConcurrent = 0
    const original = internals.refreshUnindexedRuntimeOverlay.bind(service)
    const spy = spyOn(internals, 'refreshUnindexedRuntimeOverlay').mockImplementation(async (filePath: string, base: unknown) => {
      concurrent += 1
      maxConcurrent = Math.max(maxConcurrent, concurrent)
      try {
        return await original(filePath, base)
      } finally {
        concurrent -= 1
      }
    })
    try {
      // The first hydrate must not wait on the fold: it still sees the
      // index's known runtime, not what is sitting in the unread tail.
      const first = (await service.listSessions()).sessions
      expect(first.map(session => session.runtimeProviderId).sort()).toEqual(['fixture', 'fixture'])
      await internals.overlayRefreshSettled()
      expect(maxConcurrent).toBe(1)
      const second = (await service.listSessions()).sessions
      expect(second.find(session => session.id === rowA.id)?.runtimeProviderId).toBe('tail-a')
      expect(second.find(session => session.id === rowB.id)?.runtimeProviderId).toBe('tail-b')
    } finally { spy.mockRestore() }
  })

  it.each(['off', 'on', 'shadow'] as const)('groups root, external and removed worktree transcripts in %s mode', async (mode) => {
    const rows = [
      await seed(0),
      await seed(1, { workDir: path.join(configDir, 'external-worktree') }),
      await seed(2, { workDir: path.join(projectRoot, '.claude', 'worktrees', 'removed') }),
      await seed(3, { root: path.join(configDir, 'another-project') }),
    ]
    const service = new SessionService(gateway(rows, mode))
    const fullDetail = spyOn(service, 'getSession')
    const internals = service as unknown as { readJsonlFile: (...args: unknown[]) => Promise<unknown>; hydrateIndexedSession: (...args: unknown[]) => Promise<unknown> }
    const fullRead = spyOn(internals, 'readJsonlFile')
    const hydrate = spyOn(internals, 'hydrateIndexedSession')
    try {
      const first = await service.listProjectHistory({ projectRoot, limit: 2 })
      expect(first.sessions.map(session => session.id)).toEqual([idFor(0), idFor(1)])
      expect(hydrate).toHaveBeenCalledTimes(2)
      const second = await service.listProjectHistory({ projectRoot, limit: 2, cursor: first.nextCursor! })
      expect(second.sessions.map(session => session.id)).toEqual([idFor(2)])
      expect(second.sessions[0]).toMatchObject({ projectRoot, workspaceState: 'worktree_removed', runtimeModelId: 'fixture-model' })
      expect(second.nextCursor).toBeNull()
      expect(fullDetail).not.toHaveBeenCalled()
      expect(fullRead).not.toHaveBeenCalled()
    } finally { fullDetail.mockRestore(); fullRead.mockRestore(); hydrate.mockRestore() }
  })

  it('keeps snapshot ordering across insertions and reordering while omitting deleted rows', async () => {
    const rows = await Promise.all([0, 1, 2, 3, 4].map(n => seed(n)))
    const service = new SessionService(gateway(rows, 'off'))
    const first = await service.listProjectHistory({ projectRoot, limit: 2 })
    await seed(9, { timestamp: '2026-01-01T00:00:00.000Z' })
    await fs.appendFile(rows[3]!.transcriptPath, `${JSON.stringify({ type: 'user', timestamp: '2026-02-01T00:00:00.000Z', message: { role: 'user', content: 'Updated' } })}\n`)
    await service.deleteSession(idFor(2))
    const second = await service.listProjectHistory({ projectRoot, limit: 2, cursor: first.nextCursor! })
    expect(second.sessions.map(session => session.id)).toEqual([idFor(3), idFor(4)])
    expect(second.nextCursor).toBeNull()
  })

  it('bounds work across a deleted snapshot tail and advances empty pages', async () => {
    const rows = await Promise.all(Array.from({ length: 8 }, (_, n) => seed(n)))
    const service = new SessionService(gateway(rows, 'on'))
    const first = await service.listProjectHistory({ projectRoot, limit: 1 })
    await Promise.all(rows.slice(1, 6).map(row => fs.unlink(row.transcriptPath)))
    const internals = service as unknown as { validateIndexedTranscriptPath: (...args: unknown[]) => Promise<unknown> }
    const validate = spyOn(internals, 'validateIndexedTranscriptPath')
    try {
      const second = await service.listProjectHistory({ projectRoot, limit: 2, cursor: first.nextCursor! })
      expect(second.sessions).toEqual([])
      expect(second.nextCursor).not.toBeNull()
      expect(validate).toHaveBeenCalledTimes(4)
      const third = await service.listProjectHistory({ projectRoot, limit: 2, cursor: second.nextCursor! })
      expect(third.sessions.map(session => session.id)).toEqual([idFor(6), idFor(7)])
      expect(third.nextCursor).toBeNull()
    } finally { validate.mockRestore() }
  })

  it('uses complete file metadata while the on index is degraded', async () => {
    const rows = await Promise.all([0, 1, 2].map(n => seed(n)))
    const index = gateway(rows.slice(0, 1), 'on', 'degraded')
    const readIndex = spyOn(index, 'listSessions')
    try {
      const page = await new SessionService(index).listProjectHistory({ projectRoot })
      expect(page.sessions.map(session => session.id)).toEqual(rows.map(row => row.id))
      expect(readIndex).not.toHaveBeenCalled()
    } finally { readIndex.mockRestore() }
  })

  it('serves sidebar previews from a degraded index and reads only the failed transcripts from disk', async () => {
    const rows = await Promise.all([0, 1, 2, 3].map(n => seed(n)))
    // Row 1's index row is stale (its transcript was rewritten after its last
    // successful projection); row 2 never reached the index.
    const indexed = [rows[0]!, { ...rows[1]!, title: 'Stale 1', modifiedAt: '2030-01-01T00:00:00.000Z' }, rows[3]!]
    const failedPaths = [rows[1]!.transcriptPath, rows[2]!.transcriptPath]
    const index: LocalIndexGateway = {
      ...gateway(indexed, 'on', 'degraded'),
      getSourceScopedFailurePaths: () => failedPaths,
    }
    const service = new SessionService(index)
    const readIndex = spyOn(index, 'listSessions')
    const internals = service as unknown as { scanSessionListSummary: (filePath: string, ...args: unknown[]) => Promise<unknown> }
    const scan = spyOn(internals, 'scanSessionListSummary')
    try {
      const preview = await service.listProjectPreviews(6)
      expect(preview.sessions.map(session => [session.id, session.title])).toEqual(
        rows.map((row, n) => [row.id, `History ${n}`]),
      )
      expect(preview.projects).toEqual([{ projectRoot, total: 4 }])
      expect(readIndex).toHaveBeenCalled()
      expect(scan.mock.calls.map(call => call[0]).sort()).toEqual([...failedPaths].sort())
    } finally { readIndex.mockRestore(); scan.mockRestore() }
  })

  it('keeps scanning files for a degraded index whose failure is not tied to one transcript', async () => {
    const rows = await Promise.all([0, 1, 2].map(n => seed(n)))
    const index: LocalIndexGateway = {
      ...gateway(rows.slice(0, 1), 'on', 'degraded'),
      getSourceScopedFailurePaths: () => null,
    }
    const readIndex = spyOn(index, 'listSessions')
    try {
      const page = await new SessionService(index).listProjectHistory({ projectRoot })
      expect(page.sessions.map(session => session.id)).toEqual(rows.map(row => row.id))
      expect(readIndex).not.toHaveBeenCalled()
    } finally { readIndex.mockRestore() }
  })

  it('keeps building project history on indexed rows instead of scanning every JSONL', async () => {
    const rows = await Promise.all([0, 1, 2].map(n => seed(n)))
    const index = gateway(rows.slice(0, 1), 'on', 'building')
    const service = new SessionService(index)
    const internals = service as unknown as { scanSessionListSummary: (...args: unknown[]) => Promise<unknown> }
    const scan = spyOn(internals, 'scanSessionListSummary')
    try {
      const page = await service.listProjectHistory({ projectRoot })
      expect(page.sessions.map(session => session.id)).toEqual([rows[0]!.id])
      expect(scan).not.toHaveBeenCalled()
    } finally { scan.mockRestore() }
  })

  it('shows the first indexed row on the next sidebar poll before the sweep finishes', async () => {
    let now = 0
    const rows: IndexedSessionRow[] = []
    const index = gateway(rows, 'on', 'building')
    const service = new SessionService(index, { now: () => now })
    expect((await service.listProjectPreviews()).sessions).toEqual([])
    rows.push(await seed(0))
    // lastUpdatedAt only changes at the end of the sweep.
    now += 1500
    expect((await service.listProjectPreviews()).sessions.map(row => row.id)).toEqual([idFor(0)])
  })

  it('discards a catalog built across a metadata mutation from another service', async () => {
    const rows = [await seed(0)]
    const index = gateway(rows, 'off')
    const reader = new SessionService(index)
    const writer = new SessionService(index)
    const internals = reader as unknown as { resolveProjectRootFromSessionMetadata: (...args: unknown[]) => Promise<string> }
    let release!: () => void
    let started!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    const blocked = new Promise<void>(resolve => { release = resolve })
    const root = spyOn(internals, 'resolveProjectRootFromSessionMetadata').mockImplementationOnce(async () => {
      started()
      await blocked
      return projectRoot
    })
    try {
      const pending = reader.listProjectHistory({ projectRoot })
      await entered
      await writer.renameSession(idFor(0), 'New authoritative title')
      release()
      const page = await pending
      expect(page.sessions[0]?.title).toBe('New authoritative title')
    } finally { release(); root.mockRestore() }
  })

  it('coalesces concurrent catalog scans and does not fully scan ready indexed transcripts', async () => {
    const rows = await Promise.all([0, 1, 2].map(n => seed(n)))
    const index = gateway(rows, 'on')
    const service = new SessionService(index)
    const readIndex = spyOn(index, 'listSessions')
    const internals = service as unknown as { scanSessionListSummary: (...args: unknown[]) => Promise<unknown> }
    const scan = spyOn(internals, 'scanSessionListSummary')
    try {
      const [first, second] = await Promise.all([
        service.listProjectHistory({ projectRoot, limit: 1 }),
        service.listProjectHistory({ projectRoot, limit: 1 }),
      ])
      expect(first.sessions).toEqual(second.sessions)
      expect(readIndex).toHaveBeenCalledTimes(1)
      expect(scan).not.toHaveBeenCalled()
    } finally { readIndex.mockRestore(); scan.mockRestore() }
  })

  it('skips a known recent prefix using activity time and ascending id ties', async () => {
    const timestamp = '2020-01-01T00:00:00.000Z'
    const rows = await Promise.all([0, 1, 2, 3].map(n => seed(n, { timestamp })))
    await seed(1, { workDir: path.join(configDir, 'duplicate-old-worktree'), timestamp: '2019-01-01T00:00:00.000Z' })
    const service = new SessionService(gateway(rows, 'off'))
    const page = await service.listProjectHistory({ projectRoot, limit: 2, beforeModifiedAt: timestamp, beforeId: idFor(1) })
    expect(page.sessions.map(session => session.id)).toEqual([idFor(2), idFor(3)])
    expect(page.nextCursor).toBeNull()
  })

  it('rejects expired and cross-project cursors and returns an empty terminal page', async () => {
    let now = 0
    const rows = await Promise.all([0, 1].map(n => seed(n)))
    const service = new SessionService(gateway(rows, 'off'), { now: () => now })
    const first = await service.listProjectHistory({ projectRoot, limit: 1 })
    await expect(service.listProjectHistory({ projectRoot: '/other', cursor: first.nextCursor! })).rejects.toMatchObject({ statusCode: 400 })
    now = 300_001
    await expect(service.listProjectHistory({ projectRoot, cursor: first.nextCursor! })).rejects.toMatchObject({ statusCode: 409 })
    expect(await service.listProjectHistory({ projectRoot: '/empty' })).toEqual({ sessions: [], nextCursor: null })
  })

  it('evicts old snapshot cursors without truncating a newer project history', async () => {
    const rows = await Promise.all([0, 1].map(n => seed(n)))
    const service = new SessionService(gateway(rows, 'off'))
    const first = await service.listProjectHistory({ projectRoot, limit: 1 })
    let newest = first
    for (let count = 0; count < 16; count += 1) newest = await service.listProjectHistory({ projectRoot, limit: 1 })
    await expect(service.listProjectHistory({ projectRoot, cursor: first.nextCursor! })).rejects.toMatchObject({ statusCode: 409 })
    expect((await service.listProjectHistory({ projectRoot, cursor: newest.nextCursor! })).sessions.map(session => session.id)).toEqual([idFor(1)])
  })

  it('clamps API pages, validates inputs and shares distinct-root resolution work', async () => {
    await Promise.all(Array.from({ length: 102 }, (_, n) => seed(n)))
    const result = await request({ projectRoot, limit: '1000' })
    expect(result.status).toBe(200)
    expect((await result.json()).sessions).toHaveLength(100)
    for (const params of [
      {}, { projectRoot: '' }, { projectRoot, limit: '-1' }, { projectRoot, limit: '2junk' },
      { projectRoot, cursor: 'not-a-cursor' }, { projectRoot, beforeId: idFor(0) },
    ]) expect((await request(params)).status).toBe(400)
    expect((await request({ projectRoot }, 'POST')).status).toBe(405)
    const service = new SessionService()
    const internals = service as unknown as { resolveProjectRootFromSessionMetadata: (...args: unknown[]) => Promise<unknown> }
    const roots = spyOn(internals, 'resolveProjectRootFromSessionMetadata')
    try {
      await service.listProjectHistory({ projectRoot, limit: 1 })
      // One catalog root resolution, plus hydration of the single returned row.
      expect(roots).toHaveBeenCalledTimes(2)
      await service.listProjectHistory({ projectRoot, limit: 1 })
      expect(roots).toHaveBeenCalledTimes(3)
    } finally { roots.mockRestore() }
  })
})

it('refreshes indexed history and resolves parent and child rows separately after project registration', async () => {
  const child = path.join(projectRoot, 'projects', '输入法')
  await fs.mkdir(path.join(projectRoot, '.git'), { recursive: true })
  await fs.mkdir(child, { recursive: true })
  const rows = [await seed(900), await seed(901, { root: child }), await seed(902, { root: child })]
  for (const row of rows) row.repository = { requestedWorkDir: row.workDir!, repoRoot: projectRoot, branch: 'fixture', worktree: false, baseRef: 'main' }
  const service = new SessionService(gateway(rows, 'on'))
  expect((await service.listProjectHistory({ projectRoot })).sessions).toHaveLength(3)
  const { DesktopUiPreferencesService } = await import('../services/desktopUiPreferencesService.js')
  await new DesktopUiPreferencesService().updateProjectDirectories({ workDir: child, additionalDirectories: [], createProject: true })
  expect((await service.listProjectHistory({ projectRoot })).sessions.map(session => session.id)).toEqual([idFor(900)])
  expect((await service.listProjectHistory({ projectRoot: child })).sessions.map(session => session.id)).toEqual([idFor(901), idFor(902)])
  expect((await service.listProjectPreviews()).projects).toEqual([{ projectRoot, total: 1 }, { projectRoot: child, total: 2 }])
})

describe('pinned session preview hydration', () => {
  it('always hydrates non-archived pinned sessions older than perProjectLimit without duplicating recent ones or including archived pins', async () => {
    const rows = await Promise.all(Array.from({ length: 10 }, (_, n) => seed(n)))
    const { DesktopUiPreferencesService } = await import('../services/desktopUiPreferencesService.js')
    const { writeSessionArchive } = await import('../../utils/sessionArchiveStore.js')
    const prefs = new DesktopUiPreferencesService()
    // Pin #1 (inside top-2), #3 (inside limit*2 fallback tail but past limit),
    // #8 (far past limit*2), and #9 (pinned + archived).
    await prefs.updateSidebarPreferences({
      pinnedSessions: [idFor(8), idFor(3), idFor(1), idFor(9)],
    })
    writeSessionArchive(configDir, idFor(9), true)

    const service = new SessionService(gateway(rows, 'on'))
    const internals = service as unknown as { hydrateIndexedSession: (...args: unknown[]) => Promise<unknown> }
    const hydrate = spyOn(internals, 'hydrateIndexedSession')
    try {
      const preview = await service.listProjectPreviews(2)
      // Pinned rows do not consume the per-project unpinned preview budget:
      // unpinned top-2 are #0 and #2, plus non-archived pinned #1, #3, #8.
      expect(preview.sessions.map(session => session.id)).toEqual([
        idFor(0), idFor(1), idFor(2), idFor(3), idFor(8),
      ])
      expect(preview.projects).toEqual([
        { projectRoot, total: 9, archivedTotal: 1 },
      ])
      expect(preview.total).toBe(9)
      expect(hydrate).toHaveBeenCalledTimes(5)

      // Updating pinnedSessions invalidates immediately on the next preview call without rebuilding catalog.
      await prefs.updateSidebarPreferences({
        pinnedSessions: [idFor(7)],
      })
      const updated = await service.listProjectPreviews(2)
      expect(updated.sessions.map(session => session.id)).toEqual([
        idFor(0), idFor(1), idFor(7),
      ])
    } finally {
      hydrate.mockRestore()
    }
  })

  it('keeps perProjectLimit unpinned sessions hydrated even when all newest sessions in a project are pinned', async () => {
    const rows = await Promise.all(Array.from({ length: 14 }, (_, n) => seed(n)))
    const { DesktopUiPreferencesService } = await import('../services/desktopUiPreferencesService.js')
    await new DesktopUiPreferencesService().updateSidebarPreferences({
      pinnedSessions: [idFor(0), idFor(1), idFor(2), idFor(3), idFor(4), idFor(5)],
    })

    const service = new SessionService(gateway(rows, 'on'))
    const preview = await service.listProjectPreviews(6)

    // 6 pinned (#0..#5) + 6 newest unpinned (#6..#11), never starving the project list.
    expect(preview.sessions.map(session => session.id)).toEqual(
      Array.from({ length: 12 }, (_, n) => idFor(n)),
    )
    expect(preview.projects).toEqual([{ projectRoot, total: 14 }])
    expect(preview.total).toBe(14)
  })

  it('retries preview hydration when pinned sessions change mid-flight', async () => {
    const rows = await Promise.all(Array.from({ length: 8 }, (_, n) => seed(n)))
    const { DesktopUiPreferencesService } = await import('../services/desktopUiPreferencesService.js')
    const prefs = new DesktopUiPreferencesService()
    await prefs.updateSidebarPreferences({ pinnedSessions: [idFor(6)] })

    const service = new SessionService(gateway(rows, 'on'))
    const internals = service as unknown as {
      hydrateIndexedSession: (row: IndexedSessionRow, ...args: unknown[]) => Promise<unknown>
    }
    const original = internals.hydrateIndexedSession.bind(service)
    let mutated = false
    const hydrate = spyOn(internals, 'hydrateIndexedSession').mockImplementation(async (row, ...rest) => {
      if (!mutated && row.id === idFor(6)) {
        mutated = true
        await prefs.updateSidebarPreferences({ pinnedSessions: [idFor(7)] })
      }
      return original(row, ...rest)
    })
    try {
      const preview = await service.listProjectPreviews(2)
      expect(preview.sessions.map(session => session.id)).toEqual([
        idFor(0), idFor(1), idFor(7),
      ])
    } finally {
      hydrate.mockRestore()
    }
  })

  it('always hydrates non-archived alwaysIncludeIds without consuming perProjectLimit or duplicating rows', async () => {
    const rows = await Promise.all(Array.from({ length: 10 }, (_, n) => seed(n)))
    const { writeSessionArchive } = await import('../../utils/sessionArchiveStore.js')
    writeSessionArchive(configDir, idFor(9), true)

    const service = new SessionService(gateway(rows, 'on'))
    const preview = await service.listProjectPreviews(2, {
      alwaysIncludeIds: new Set([idFor(0), idFor(7), idFor(9)]),
    })

    // #0 is already in top-2 (no duplicate), #1 stays in top-2, #7 is hydrated past limit,
    // and archived #9 is excluded from active sidebar previews.
    expect(preview.sessions.map(session => session.id)).toEqual([
      idFor(0), idFor(1), idFor(7),
    ])
    expect(preview.projects).toEqual([
      { projectRoot, total: 9, archivedTotal: 1 },
    ])
  })

  it('includes live active sessions older than perProjectLimit in GET /api/sessions?view=sidebar', async () => {
    await Promise.all(Array.from({ length: 8 }, (_, n) => seed(n)))
    const { __markActiveTurnForTests, __resetWebSocketHandlerStateForTests } = await import('../ws/handler.js')
    __markActiveTurnForTests(idFor(7))
    try {
      const response = await sidebarRequest({ view: 'sidebar', perProjectLimit: '2' })
      expect(response.status).toBe(200)
      const body = await response.json() as { sessions: Array<{ id: string }>; liveSessionIds?: string[] }
      const ids = body.sessions.map(session => session.id)
      expect(ids).toContain(idFor(0))
      expect(ids).toContain(idFor(1))
      expect(ids).toContain(idFor(7))
      expect(ids.filter(id => id === idFor(7))).toHaveLength(1)
      expect(body.liveSessionIds).toContain(idFor(7))
    } finally {
      __resetWebSocketHandlerStateForTests()
    }
  })
})

describe('global recent session history', () => {
  it('paginates sessions across multiple projects in global reverse-chronological order and isolates archived rows', async () => {
    const anotherRoot = path.join(configDir, 'another-project')
    await fs.mkdir(anotherRoot, { recursive: true })
    const rows = await Promise.all([
      seed(0, { root: projectRoot }),
      seed(1, { root: anotherRoot }),
      seed(2, { root: projectRoot }),
      seed(3, { root: projectRoot }),
      seed(4, { root: anotherRoot }),
      seed(5, { root: projectRoot }),
    ])
    const { writeSessionArchive } = await import('../../utils/sessionArchiveStore.js')
    writeSessionArchive(configDir, idFor(3), true)

    const service = new SessionService(gateway(rows, 'on'))
    const first = await service.listRecentHistory({ limit: 2 })
    expect(first.sessions.map(session => session.id)).toEqual([idFor(0), idFor(1)])
    expect(first.nextCursor).toBeTruthy()

    const second = await service.listRecentHistory({ limit: 2, cursor: first.nextCursor! })
    expect(second.sessions.map(session => session.id)).toEqual([idFor(2), idFor(4)])
    expect(second.nextCursor).toBeTruthy()

    const third = await service.listRecentHistory({ limit: 2, cursor: second.nextCursor! })
    expect(third.sessions.map(session => session.id)).toEqual([idFor(5)])
    expect(third.nextCursor).toBeNull()

    const archived = await service.listRecentHistory({ limit: 10, archived: true })
    expect(archived.sessions.map(session => session.id)).toEqual([idFor(3)])
    expect(archived.nextCursor).toBeNull()
  })

  it('rejects expired and cross-view cursors and validates GET /api/sessions/recent-history', async () => {
    let now = 0
    const rows = await Promise.all([0, 1, 2].map(n => seed(n)))
    const service = new SessionService(gateway(rows, 'off'), { now: () => now })

    const recentFirst = await service.listRecentHistory({ limit: 1 })
    const projectFirst = await service.listProjectHistory({ projectRoot, limit: 1 })

    // Cross-view cursor isolation: project cursor rejected by recent-history and vice versa.
    await expect(service.listRecentHistory({ cursor: projectFirst.nextCursor! })).rejects.toMatchObject({ statusCode: 400 })
    await expect(service.listProjectHistory({ projectRoot, cursor: recentFirst.nextCursor! })).rejects.toMatchObject({ statusCode: 400 })

    // Snapshot TTL expiry returns 409.
    now = 300_001
    await expect(service.listRecentHistory({ cursor: recentFirst.nextCursor! })).rejects.toMatchObject({ statusCode: 409 })

    // HTTP route validation, clamping, and method enforcement.
    const ok = await recentRequest({ limit: '2' })
    expect(ok.status).toBe(200)
    const page1 = await ok.json() as { sessions: Array<{ id: string }>; nextCursor: string | null }
    expect(page1.sessions.map(session => session.id)).toEqual([idFor(0), idFor(1)])
    expect(page1.nextCursor).toBeTruthy()

    const ok2 = await recentRequest({ limit: '2', cursor: page1.nextCursor! })
    expect(ok2.status).toBe(200)
    const page2 = await ok2.json() as { sessions: Array<{ id: string }>; nextCursor: string | null }
    expect(page2.sessions.map(session => session.id)).toEqual([idFor(2)])
    expect(page2.nextCursor).toBeNull()

    // Boundary resume (beforeModifiedAt + beforeId) skips already-loaded pages on a fresh snapshot.
    const resumed = await recentRequest({
      limit: '2',
      beforeModifiedAt: rows[1]!.modifiedAt,
      beforeId: idFor(1),
    })
    expect(resumed.status).toBe(200)
    const resumedBody = await resumed.json() as { sessions: Array<{ id: string }>; nextCursor: string | null }
    expect(resumedBody.sessions.map(session => session.id)).toEqual([idFor(2)])
    expect(resumedBody.nextCursor).toBeNull()

    for (const params of [
      { limit: '-1' },
      { limit: '2junk' },
      { cursor: 'not-a-cursor' },
      { beforeId: idFor(0) },
      { cursor: page1.nextCursor!, beforeModifiedAt: rows[0]!.modifiedAt, beforeId: idFor(0) },
    ]) {
      expect((await recentRequest(params)).status).toBe(400)
    }
    expect((await recentRequest({}, 'POST')).status).toBe(405)
  })
})
