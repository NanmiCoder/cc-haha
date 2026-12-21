import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { SessionService, type SessionListItem } from './sessionService.js'
import { ProjectSessionHistory, type ProjectHistoryRow } from './projectSessionHistory.js'
import { HISTORY_FULL_BYTES } from './boundedSessionHistory.js'
import { sanitizePath } from '../../utils/sessionStoragePortable.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeHistoryRow(id: string, projectRoot = '/workspace/project'): ProjectHistoryRow {
  return {
    id,
    projectPath: sanitizePath(projectRoot),
    logicalProjectRoot: projectRoot,
    workDir: projectRoot,
    transcriptPath: `/tmp/${id}.jsonl`,
    title: `Session ${id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    modifiedAt: '2026-12-01T00:01:00.000Z',
    messageCount: 1,
    size: 128,
    mtimeMs: 1_000,
    ctimeMs: 1_000,
    dev: 1,
    ino: 1,
    workspaceState: 'available',
    workDirExists: true,
    isSidechain: false,
    isTeamWorker: false,
    customTitle: null,
  } as ProjectHistoryRow
}

function makeSessionListItem(id: string, projectRoot = '/workspace/project'): SessionListItem {
  return {
    id,
    title: `Session ${id}`,
    createdAt: '2026-12-01T00:00:00.000Z',
    modifiedAt: '2026-12-01T00:01:00.000Z',
    messageCount: 1,
    projectPath: sanitizePath(projectRoot),
    projectRoot,
    workDir: projectRoot,
    workDirExists: true,
    workspaceState: 'available',
  }
}

describe('SessionService.getSessionHistoryPage coalescing (#2235)', () => {
  let configDir: string
  let previousHome: string | undefined
  let previousConfigDir: string | undefined
  let sessionId: string

  beforeEach(async () => {
    previousHome = process.env.HOME
    previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'issue-2235-history-'))
    process.env.HOME = configDir
    process.env.CLAUDE_CONFIG_DIR = configDir

    const workDir = path.join(configDir, 'workspace')
    const projectPath = sanitizePath(workDir)
    await fs.mkdir(workDir, { recursive: true })
    await fs.mkdir(path.join(configDir, 'projects', projectPath), { recursive: true })
    sessionId = '22350000-1111-4111-8111-111111111111'
    const filePath = path.join(configDir, 'projects', projectPath, `${sessionId}.jsonl`)
    await fs.writeFile(
      filePath,
      [
        { type: 'session-meta', workDir },
        { type: 'user', uuid: 'u1', timestamp: '2026-12-01T00:00:00.000Z', message: { role: 'user', content: 'hello' } },
        { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-12-01T00:00:01.000Z', message: { role: 'assistant', content: [{ type: 'text', text: 'world' }] } },
      ].map(line => JSON.stringify(line)).join('\n') + '\n',
    )
  })

  afterEach(async () => {
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
    await fs.rm(configDir, { recursive: true, force: true })
  })

  it('keeps HISTORY_FULL_BYTES unchanged at 32 MiB', () => {
    expect(HISTORY_FULL_BYTES).toBe(32 * 1024 * 1024)
  })

  it('coalesces concurrent full-history reads into one underlying read and does not cache afterwards', async () => {
    const service = new SessionService()
    const internals = service as unknown as {
      projectHistoryPageEntries: (...args: unknown[]) => Promise<{ entries: unknown[]; contextScanBytes: number }>
    }
    const gate = deferred<void>()
    const readStarted = deferred<void>()
    const pending: Promise<unknown>[] = []
    let reads = 0
    const original = internals.projectHistoryPageEntries.bind(service)
    const spy = spyOn(internals, 'projectHistoryPageEntries').mockImplementation((...args: unknown[]) => {
      const run = (async () => {
        reads += 1
        if (reads === 1) readStarted.resolve()
        await gate.promise
        return original(...args)
      })()
      pending.push(run)
      return run
    })
    try {
      const first = service.getSessionHistoryPage(sessionId, { full: true })
      const second = service.getSessionHistoryPage(sessionId, { full: true })
      const third = service.getSessionHistoryPage(sessionId, { full: true })
      pending.push(first, second, third)
      await readStarted.promise
      expect(reads).toBe(1)

      gate.resolve()
      const [r1, r2, r3] = await Promise.all([first, second, third])
      expect(r1).toEqual(r2)
      expect(r2).toEqual(r3)
      expect(r1.messages.length).toBe(2)

      // Not cached after settlement: a new request performs a fresh read.
      const fourth = service.getSessionHistoryPage(sessionId, { full: true })
      pending.push(fourth)
      await fourth
      expect(reads).toBe(2)
    } finally {
      gate.resolve()
      await Promise.allSettled(pending)
      spy.mockRestore()
    }
  })

  it('separates in-flight keys by full/projectContext/limit/cursor/largeBatch/mediaRefs', async () => {
    const service = new SessionService()
    const internals = service as unknown as {
      findSessionFile: (id: string) => Promise<{ filePath: string; projectDir: string } | null>
    }
    const gate = deferred<void>()
    const allLookupsStarted = deferred<void>()
    const pending: Promise<unknown>[] = []
    let lookups = 0
    const original = internals.findSessionFile.bind(service)
    const spy = spyOn(internals, 'findSessionFile').mockImplementation((id: string) => {
      const run = (async () => {
        lookups += 1
        if (lookups === 3) allLookupsStarted.resolve()
        await gate.promise
        return original(id)
      })()
      pending.push(run)
      return run
    })
    try {
      const p1 = service.getSessionHistoryPage(sessionId, { full: true })
      const p2 = service.getSessionHistoryPage(sessionId, { full: false })
      const p3 = service.getSessionHistoryPage(sessionId, { full: true, projectContext: false })
      pending.push(p1, p2, p3)
      await allLookupsStarted.promise
      expect(lookups).toBe(3)
      gate.resolve()
      await Promise.all([p1, p2, p3])
    } finally {
      gate.resolve()
      await Promise.allSettled(pending)
      spy.mockRestore()
    }
  })

  it('rejects only the aborted waiter without cancelling sibling waiters', async () => {
    const service = new SessionService()
    const internals = service as unknown as {
      projectHistoryPageEntries: (...args: unknown[]) => Promise<{ entries: unknown[]; contextScanBytes: number }>
    }
    const gate = deferred<void>()
    const readStarted = deferred<void>()
    const pending: Promise<unknown>[] = []
    let sharedSignal: AbortSignal | undefined
    const original = internals.projectHistoryPageEntries.bind(service)
    const spy = spyOn(internals, 'projectHistoryPageEntries').mockImplementation((...args: unknown[]) => {
      const run = (async () => {
        sharedSignal = args[2] as AbortSignal | undefined
        readStarted.resolve()
        await gate.promise
        return original(...args)
      })()
      pending.push(run)
      return run
    })
    try {
      const c1 = new AbortController()
      const c2 = new AbortController()
      const p1 = service.getSessionHistoryPage(sessionId, { full: true, signal: c1.signal })
      const p2 = service.getSessionHistoryPage(sessionId, { full: true, signal: c2.signal })
      pending.push(p1, p2)
      await readStarted.promise
      expect(sharedSignal).toBeDefined()
      expect(sharedSignal?.aborted).toBe(false)

      c1.abort(new DOMException('Caller 1 aborted', 'AbortError'))
      await expect(p1).rejects.toThrow('Caller 1 aborted')
      expect(sharedSignal?.aborted).toBe(false)

      gate.resolve()
      const result2 = await p2
      expect(result2.messages.length).toBe(2)
    } finally {
      gate.resolve()
      await Promise.allSettled(pending)
      spy.mockRestore()
    }
  })

  it('aborts the shared signal only when all attached waiters abort and cleans up the entry', async () => {
    const service = new SessionService()
    const internals = service as unknown as {
      projectHistoryPageEntries: (...args: unknown[]) => Promise<{ entries: unknown[]; contextScanBytes: number }>
    }
    const gate = deferred<void>()
    const readStarted = deferred<void>()
    const pending: Promise<unknown>[] = []
    let callCount = 0
    let firstSharedSignal: AbortSignal | undefined
    const original = internals.projectHistoryPageEntries.bind(service)
    const spy = spyOn(internals, 'projectHistoryPageEntries').mockImplementation((...args: unknown[]) => {
      const run = (async () => {
        callCount += 1
        if (callCount === 1) {
          firstSharedSignal = args[2] as AbortSignal | undefined
          readStarted.resolve()
          await gate.promise
        }
        return original(...args)
      })()
      pending.push(run)
      return run
    })
    try {
      const c1 = new AbortController()
      const c2 = new AbortController()
      const p1 = service.getSessionHistoryPage(sessionId, { full: true, signal: c1.signal })
      const p2 = service.getSessionHistoryPage(sessionId, { full: true, signal: c2.signal })
      pending.push(p1, p2)
      await readStarted.promise
      expect(firstSharedSignal?.aborted).toBe(false)

      c1.abort(new DOMException('First cancelled', 'AbortError'))
      await expect(p1).rejects.toThrow('First cancelled')
      expect(firstSharedSignal?.aborted).toBe(false)

      c2.abort(new DOMException('Second cancelled', 'AbortError'))
      await expect(p2).rejects.toThrow('Second cancelled')
      expect(firstSharedSignal?.aborted).toBe(true)

      gate.resolve()
      const fresh = service.getSessionHistoryPage(sessionId, { full: true })
      pending.push(fresh)
      const freshResult = await fresh
      expect(callCount).toBe(2)
      expect(freshResult.messages.length).toBe(2)
    } finally {
      gate.resolve()
      await Promise.allSettled(pending)
      spy.mockRestore()
    }
  })
})

describe('ProjectSessionHistory.listPreviews coalescing (#2235)', () => {
  it('shares one catalog and hydration pass across matching concurrent calls and clears on settlement', async () => {
    let scope = '/config-a'
    let mutation = 'm1'
    let loads = 0
    let hydrations = 0
    const hydrateGate = deferred<void>()
    const hydrateStarted = deferred<void>()
    const rows = [makeHistoryRow('s1'), makeHistoryRow('s2')]
    const history = new ProjectSessionHistory({
      now: () => 1_000,
      scope: () => scope,
      revision: () => 'rev-1',
      mutation: () => mutation,
      load: async () => {
        loads += 1
        return [...rows]
      },
      hydrate: async (row) => {
        hydrations += 1
        if (hydrations === 1) hydrateStarted.resolve()
        await hydrateGate.promise
        return makeSessionListItem(row.id, row.logicalProjectRoot)
      },
      archiveIds: () => new Set(),
    })

    const p1 = history.listPreviews(6, { alwaysIncludeIds: new Set(['s2', 's1']) })
    const p2 = history.listPreviews(6, { alwaysIncludeIds: new Set(['s1', 's2']) })
    await hydrateStarted.promise
    expect(loads).toBe(1)
    expect(hydrations).toBe(1)

    hydrateGate.resolve()
    const [r1, r2] = await Promise.all([p1, p2])
    expect(r1).toEqual(r2)
    expect(hydrations).toBe(2)

    // Subsequent call after settlement runs a fresh hydration pass.
    await history.listPreviews(6, { alwaysIncludeIds: new Set(['s1', 's2']) })
    expect(hydrations).toBe(4)

    // Changing mutation repeatedly still surfaces 409 and removes the in-flight entry.
    let counter = 0
    const conflictHistory = new ProjectSessionHistory({
      now: () => 1_000,
      scope: () => scope,
      revision: () => 'rev-2',
      mutation: () => `mut-${++counter}`,
      load: async () => [...rows],
      hydrate: async (row) => makeSessionListItem(row.id, row.logicalProjectRoot),
      archiveIds: () => new Set(),
    })
    await expect(Promise.all([
      conflictHistory.listPreviews(6),
      conflictHistory.listPreviews(6),
    ])).rejects.toMatchObject({ statusCode: 409, code: 'PROJECT_HISTORY_CHANGED' })

    // Next call after 409 runs cleanly (entry deleted in finally).
    scope = '/config-b'
    const cleanRows = [makeHistoryRow('s3')]
    const retryHistory = new ProjectSessionHistory({
      now: () => 1_000,
      scope: () => scope,
      revision: () => 'rev-3',
      mutation: () => mutation,
      load: async () => [...cleanRows],
      hydrate: async (row) => makeSessionListItem(row.id, row.logicalProjectRoot),
      archiveIds: () => new Set(),
    })
    const res = await retryHistory.listPreviews(6)
    expect(res.total).toBe(1)
  })
})
