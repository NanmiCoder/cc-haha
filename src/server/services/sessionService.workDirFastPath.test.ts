import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { SessionService } from './sessionService.js'
import * as sessionMetadataReader from './sessionMetadataReader.js'
import { openLocalIndexDatabase, type LocalIndexDatabase } from './localIndex/database.js'
import { createLocalIndexCoordinator } from './localIndex/coordinator.js'
import { createSessionIndex, type LocalIndexGateway } from './localIndex/sessionIndex.js'
import {
  createSessionProjector,
  SESSION_SUMMARY_PARSER_VERSION,
} from './localIndex/sessionProjector.js'
import type { LocalIndexMode, LocalIndexStatus } from './localIndex/types.js'
import { sanitizePath } from '../../utils/sessionStoragePortable.js'

const SESSION_ID = '22790001-1111-4111-8111-111111111111'

describe('SessionService workDir localIndex fast path & metadata scan budget', () => {
  let configDir: string
  let previousHome: string | undefined
  let previousConfigDir: string | undefined
  let database: LocalIndexDatabase | undefined

  beforeEach(async () => {
    previousHome = process.env.HOME
    previousConfigDir = process.env.CLAUDE_CONFIG_DIR
    configDir = await fs.mkdtemp(path.join(os.tmpdir(), 'session-workdir-fast-path-'))
    process.env.HOME = configDir
    process.env.CLAUDE_CONFIG_DIR = configDir
    await fs.mkdir(path.join(configDir, 'projects'), { recursive: true })
  })

  afterEach(async () => {
    database?.close()
    database = undefined
    if (previousHome === undefined) delete process.env.HOME
    else process.env.HOME = previousHome
    if (previousConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = previousConfigDir
    await fs.rm(configDir, { recursive: true, force: true })
  })

  async function seedTranscript(options: {
    sessionId?: string
    workDir: string
    projectDirName?: string
    extraLines?: number
    trailingUnterminated?: Record<string, unknown>
    runtimeProviderId?: string | null
    agentProfile?: 'standard' | 'lean'
    modifiedAt?: string
  }) {
    const sessionId = options.sessionId ?? SESSION_ID
    const projectPath = options.projectDirName ?? sanitizePath(options.workDir)
    const dir = path.join(configDir, 'projects', projectPath)
    await fs.mkdir(dir, { recursive: true })
    const filePath = path.join(dir, `${sessionId}.jsonl`)
    const ts = options.modifiedAt ?? '2026-12-01T00:00:00.000Z'
    const entries: unknown[] = [
      { type: 'file-history-snapshot', messageId: 'snap-0', snapshot: { trackedFileBackups: {} } },
      {
        type: 'session-meta',
        isMeta: true,
        workDir: options.workDir,
        ...(options.runtimeProviderId !== undefined ? { runtimeProviderId: options.runtimeProviderId } : {}),
        ...(options.agentProfile ? { agentProfile: options.agentProfile } : {}),
        timestamp: ts,
      },
      {
        type: 'user',
        uuid: 'u-0',
        cwd: options.workDir,
        timestamp: ts,
        message: { role: 'user', content: 'Initial user prompt' },
      },
    ]
    const extra = options.extraLines ?? 40
    for (let i = 1; i <= extra; i += 1) {
      entries.push({
        type: i % 2 === 0 ? 'assistant' : 'user',
        uuid: `m-${i}`,
        cwd: options.workDir,
        timestamp: new Date(Date.parse(ts) + i * 1000).toISOString(),
        message: {
          role: i % 2 === 0 ? 'assistant' : 'user',
          content: `Turn ${i} ${'x'.repeat(2048)}`,
        },
      })
    }
    let body = entries.map(entry => JSON.stringify(entry)).join('\n') + '\n'
    if (options.trailingUnterminated) {
      body += JSON.stringify(options.trailingUnterminated)
    }
    await fs.writeFile(filePath, body, 'utf8')
    return { filePath, projectPath, sessionId }
  }

  async function buildWarmGateway(
    files: Array<{ filePath: string; sessionId: string; projectPath: string; fallbackWorkDir: string }>,
    options: {
      mode?: LocalIndexMode
      state?: LocalIndexStatus['state']
      parserVersion?: number
    } = {},
  ) {
    database = openLocalIndexDatabase({ path: path.join(configDir, 'index-v1.sqlite') })
    const index = createSessionIndex(database)
    const projector = createSessionProjector({
      database,
      index,
      scope: configDir,
      ...(options.parserVersion !== undefined ? { parserVersion: options.parserVersion } : {}),
    })
    for (const file of files) {
      const stat = await fs.stat(file.filePath)
      const projected = await projector.projectSource({
        path: file.filePath,
        sessionId: file.sessionId,
        projectPath: file.projectPath,
        modifiedAtMs: stat.mtimeMs,
        fallbackCreatedAt: stat.birthtime.toISOString(),
        fallbackModifiedAt: stat.mtime.toISOString(),
        fallbackWorkDir: file.fallbackWorkDir,
      })
      expect(projected.kind).toBe('indexed')
    }
    const mode = options.mode ?? 'on'
    const state = options.state ?? 'ready'
    const status: LocalIndexStatus = {
      mode,
      state,
      discovered: files.length,
      indexed: files.length,
      degradedSources: state === 'degraded' ? 1 : 0,
      databaseBytes: 0,
      walBytes: 0,
      lastUpdatedAt: '2026-12-01T01:00:00.000Z',
      lastErrorCode: state === 'degraded' ? 'LOCAL_INDEX_READ_FAILED' : null,
    }
    const gateway: LocalIndexGateway = {
      ...index,
      getMode: () => mode,
      getPublicStatus: () => ({ ...status }),
      isSessionScopeReady: () => state === 'ready',
      start: async () => {},
      stop: async () => {},
      rebuild: async () => status,
    }
    return { gateway, index, status }
  }

  it('resolves getSessionWorkDir and getSessionSummary from a stat-verified warm localIndex without scanning JSONL', async () => {
    const workDir = path.join(configDir, 'workspace-warm')
    await fs.mkdir(workDir, { recursive: true })
    const seeded = await seedTranscript({
      workDir,
      extraLines: 80,
      runtimeProviderId: 'provider-a',
      agentProfile: 'lean',
    })
    const { gateway } = await buildWarmGateway([{ ...seeded, fallbackWorkDir: workDir }])
    const service = new SessionService(gateway)
    const streamSpy = spyOn(sessionMetadataReader, 'streamSessionMetadata')
    try {
      const resolvedWorkDir = await service.getSessionWorkDir(SESSION_ID)
      expect(resolvedWorkDir).toBe(workDir)
      expect(streamSpy).not.toHaveBeenCalled()

      const summary = await service.getSessionSummary(SESSION_ID)
      expect(summary?.workDir).toBe(workDir)
      expect(summary?.runtimeProviderId).toBe('provider-a')
      expect(summary?.agentProfile).toBe('lean')
      expect(streamSpy).not.toHaveBeenCalled()

      const slashContext = await service.getSessionSlashCommandContext(SESSION_ID)
      expect(slashContext).toEqual({
        workDir,
        runtimeProviderId: 'provider-a',
        agentProfile: 'lean',
      })
      expect(streamSpy).not.toHaveBeenCalled()
    } finally {
      streamSpy.mockRestore()
    }
  })

  it('wires getSessionByTranscriptPath through a real LocalIndexCoordinator end-to-end', async () => {
    const workDir = path.join(configDir, 'workspace-real-coordinator')
    await fs.mkdir(workDir, { recursive: true })
    const seeded = await seedTranscript({
      workDir,
      extraLines: 40,
      runtimeProviderId: 'coord-provider',
      agentProfile: 'standard',
    })
    const coordinator = createLocalIndexCoordinator({
      resolveScope: () => configDir,
      resolveDatabasePath: () => path.join(configDir, 'cc-haha', 'db', 'index-v1.sqlite'),
      resolveMode: () => ({ mode: 'on', warningCode: null }),
      createWatcher: () => ({
        start: async () => {},
        stop: async () => {},
        queueTranscriptPath: () => {},
        queueFullSweep: () => {},
        getMetrics: () => ({ eventsReceived: 0, batchesFlushed: 0, coalescedEvents: 0, fullSweeps: 0 }),
      }),
    })
    try {
      await coordinator.start()
      const deadline = Date.now() + 10_000
      while (coordinator.getPublicStatus().state === 'building' && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      expect(coordinator.getPublicStatus().state).toBe('ready')

      const service = new SessionService(coordinator)
      const streamSpy = spyOn(sessionMetadataReader, 'streamSessionMetadata')
      try {
        expect(await service.getSessionWorkDir(SESSION_ID)).toBe(workDir)
        expect(await service.getSessionSlashCommandContext(SESSION_ID)).toEqual({
          workDir,
          runtimeProviderId: 'coord-provider',
          agentProfile: 'standard',
        })
        expect(streamSpy).not.toHaveBeenCalled()

        // Mutate transcript on disk; coordinator's snapshot is immediately rejected by stat check
        const nextDir = path.join(configDir, 'workspace-real-coordinator-updated')
        await fs.mkdir(nextDir, { recursive: true })
        await fs.appendFile(
          seeded.filePath,
          `${JSON.stringify({ type: 'session-meta', isMeta: true, workDir: nextDir, timestamp: '2026-12-05T00:00:00.000Z' })}\n`,
          'utf8',
        )
        expect(await service.getSessionWorkDir(SESSION_ID)).toBe(nextDir)
        expect(streamSpy).toHaveBeenCalledTimes(1)
      } finally {
        streamSpy.mockRestore()
      }
    } finally {
      await coordinator.stop()
    }
  })

  it('invalidates and falls back when a JSONL transcript is appended after indexing', async () => {
    const originalDir = path.join(configDir, 'workspace-original')
    const updatedDir = path.join(configDir, 'workspace-appended-worktree')
    await fs.mkdir(originalDir, { recursive: true })
    await fs.mkdir(updatedDir, { recursive: true })
    const seeded = await seedTranscript({ workDir: originalDir, extraLines: 20 })
    const { gateway } = await buildWarmGateway([{ ...seeded, fallbackWorkDir: originalDir }])
    const service = new SessionService(gateway)

    expect(await service.getSessionWorkDir(SESSION_ID)).toBe(originalDir)

    // External append updates workDir without reconciling localIndex.
    await fs.appendFile(
      seeded.filePath,
      `${JSON.stringify({ type: 'session-meta', isMeta: true, workDir: updatedDir, timestamp: '2026-12-02T00:00:00.000Z' })}\n`,
      'utf8',
    )

    const streamSpy = spyOn(sessionMetadataReader, 'streamSessionMetadata')
    try {
      expect(await service.getSessionWorkDir(SESSION_ID)).toBe(updatedDir)
      expect(streamSpy).toHaveBeenCalledTimes(1)
    } finally {
      streamSpy.mockRestore()
    }
  })

  it('invalidates and falls back when a JSONL transcript is rewritten or atomically replaced', async () => {
    const originalDir = path.join(configDir, 'workspace-before-rewrite')
    const rewrittenDir = path.join(configDir, 'workspace-after-rewrite')
    const replacedDir = path.join(configDir, 'workspace-after-atomic-replace')
    await fs.mkdir(originalDir, { recursive: true })
    await fs.mkdir(rewrittenDir, { recursive: true })
    await fs.mkdir(replacedDir, { recursive: true })
    const seeded = await seedTranscript({ workDir: originalDir, extraLines: 10 })
    const { gateway } = await buildWarmGateway([{ ...seeded, fallbackWorkDir: originalDir }])
    const service = new SessionService(gateway)

    expect(await service.getSessionWorkDir(SESSION_ID)).toBe(originalDir)

    // Full rewrite in place with different content & mtime
    await fs.writeFile(
      seeded.filePath,
      `${JSON.stringify({ type: 'session-meta', isMeta: true, workDir: rewrittenDir, timestamp: '2026-12-02T00:00:00.000Z' })}\n`,
      'utf8',
    )
    expect(await service.getSessionWorkDir(SESSION_ID)).toBe(rewrittenDir)

    // Atomic replacement (new inode via rename)
    const tmpFile = `${seeded.filePath}.tmp`
    await fs.writeFile(
      tmpFile,
      `${JSON.stringify({ type: 'session-meta', isMeta: true, workDir: replacedDir, timestamp: '2026-12-03T00:00:00.000Z' })}\n`,
      'utf8',
    )
    await fs.rename(tmpFile, seeded.filePath)
    expect(await service.getSessionWorkDir(SESSION_ID)).toBe(replacedDir)
  })

  it('falls back cleanly when a session file moves to a different project directory', async () => {
    const oldDir = path.join(configDir, 'workspace-old-location')
    const newDir = path.join(configDir, 'workspace-new-location')
    await fs.mkdir(oldDir, { recursive: true })
    await fs.mkdir(newDir, { recursive: true })
    const seeded = await seedTranscript({ workDir: oldDir, extraLines: 10 })
    const { gateway } = await buildWarmGateway([{ ...seeded, fallbackWorkDir: oldDir }])
    const service = new SessionService(gateway)

    expect(await service.getSessionWorkDir(SESSION_ID)).toBe(oldDir)

    // Move transcript to a new project directory with updated workDir without updating localIndex
    const newProjectDir = path.join(configDir, 'projects', sanitizePath(newDir))
    await fs.mkdir(newProjectDir, { recursive: true })
    const movedFile = path.join(newProjectDir, `${SESSION_ID}.jsonl`)
    await fs.writeFile(
      movedFile,
      `${JSON.stringify({ type: 'session-meta', isMeta: true, workDir: newDir, timestamp: '2026-12-03T00:00:00.000Z' })}\n`,
      'utf8',
    )
    await fs.unlink(seeded.filePath)

    expect(await service.getSessionWorkDir(SESSION_ID)).toBe(newDir)
  })

  it('falls back cleanly when a transcript has an unterminated trailing line (pending index state)', async () => {
    const oldDir = path.join(configDir, 'workspace-complete')
    const trailingDir = path.join(configDir, 'workspace-trailing-unterminated')
    await fs.mkdir(oldDir, { recursive: true })
    await fs.mkdir(trailingDir, { recursive: true })
    const seeded = await seedTranscript({
      workDir: oldDir,
      extraLines: 4,
      trailingUnterminated: { type: 'session-meta', isMeta: true, workDir: trailingDir, timestamp: '2026-12-02T00:00:00.000Z' },
    })
    const { gateway } = await buildWarmGateway([{ ...seeded, fallbackWorkDir: oldDir }])
    const service = new SessionService(gateway)

    const streamSpy = spyOn(sessionMetadataReader, 'streamSessionMetadata')
    try {
      expect(await service.getSessionWorkDir(SESSION_ID)).toBe(trailingDir)
      expect(streamSpy).toHaveBeenCalledTimes(1)
    } finally {
      streamSpy.mockRestore()
    }
  })

  it('resolves the matching transcript row when duplicate session files exist across projects', async () => {
    const oldWorkDir = path.join(configDir, 'dup-old')
    const newWorkDir = path.join(configDir, 'dup-new')
    await fs.mkdir(oldWorkDir, { recursive: true })
    await fs.mkdir(newWorkDir, { recursive: true })
    const oldFile = await seedTranscript({
      workDir: oldWorkDir,
      extraLines: 2,
      modifiedAt: '2026-12-05T00:00:00.000Z',
    })
    const newFile = await seedTranscript({
      workDir: newWorkDir,
      extraLines: 2,
      modifiedAt: '2026-12-01T00:00:00.000Z',
    })
    // Make newFile physically newer on disk while oldFile has a newer semantic modifiedAt.
    const olderMtime = new Date('2026-12-01T00:00:00.000Z')
    const newerMtime = new Date('2026-12-06T00:00:00.000Z')
    await fs.utimes(oldFile.filePath, olderMtime, olderMtime)
    await fs.utimes(newFile.filePath, newerMtime, newerMtime)

    const { gateway } = await buildWarmGateway([
      { ...oldFile, fallbackWorkDir: oldWorkDir },
      { ...newFile, fallbackWorkDir: newWorkDir },
    ])
    const service = new SessionService(gateway)

    const streamSpy = spyOn(sessionMetadataReader, 'streamSessionMetadata')
    try {
      expect(await service.getSessionWorkDir(SESSION_ID)).toBe(newWorkDir)
      expect(streamSpy).not.toHaveBeenCalled()
    } finally {
      streamSpy.mockRestore()
    }
  })

  it('falls back cleanly when localIndex is off, degraded, missing row, outdated parser, or throws', async () => {
    const workDir = path.join(configDir, 'workspace-fallback')
    await fs.mkdir(workDir, { recursive: true })
    const seeded = await seedTranscript({ workDir, extraLines: 10 })

    // 1. Degraded index must fall back to scanning
    const degraded = await buildWarmGateway([{ ...seeded, fallbackWorkDir: workDir }], {
      mode: 'on',
      state: 'degraded',
    })
    const streamSpy = spyOn(sessionMetadataReader, 'streamSessionMetadata')
    try {
      expect(await new SessionService(degraded.gateway).getSessionWorkDir(SESSION_ID)).toBe(workDir)
      expect(streamSpy).toHaveBeenCalledTimes(1)
    } finally {
      streamSpy.mockRestore()
      database?.close()
      database = undefined
    }

    // 2. Outdated parser version must fall back
    const outdated = await buildWarmGateway([{ ...seeded, fallbackWorkDir: workDir }], {
      mode: 'on',
      state: 'ready',
      parserVersion: SESSION_SUMMARY_PARSER_VERSION - 1,
    })
    const outdatedSpy = spyOn(sessionMetadataReader, 'streamSessionMetadata')
    try {
      expect(await new SessionService(outdated.gateway).getSessionWorkDir(SESSION_ID)).toBe(workDir)
      expect(outdatedSpy).toHaveBeenCalledTimes(1)
    } finally {
      outdatedSpy.mockRestore()
      database?.close()
      database = undefined
    }

    // 3. Index mode off must fall back
    const offGateway: LocalIndexGateway = {
      getMode: () => 'off',
      getPublicStatus: () => ({
        mode: 'off',
        state: 'off',
        discovered: 0,
        indexed: 0,
        degradedSources: 0,
        databaseBytes: 0,
        walBytes: 0,
        lastUpdatedAt: null,
        lastErrorCode: null,
      }),
      isSessionScopeReady: () => false,
      listSessions: () => ({ sessions: [], total: 0 }),
      findSessionFiles: () => [],
      start: async () => {},
      stop: async () => {},
      rebuild: async () => { throw new Error('unused') },
    }
    expect(await new SessionService(offGateway).getSessionWorkDir(SESSION_ID)).toBe(workDir)

    // 4. Missing row in ready index must fall back
    const readyEmpty = await buildWarmGateway([], { mode: 'on', state: 'ready' })
    expect(await new SessionService(readyEmpty.gateway).getSessionWorkDir(SESSION_ID)).toBe(workDir)
    database?.close()
    database = undefined

    // 5. Throwing gateway lookup must not fail getSessionWorkDir
    const throwing = await buildWarmGateway([{ ...seeded, fallbackWorkDir: workDir }])
    throwing.gateway.getSessionByTranscriptPath = () => {
      throw new Error('simulated sqlite read failure')
    }
    expect(await new SessionService(throwing.gateway).getSessionWorkDir(SESSION_ID)).toBe(workDir)
  })

  it('avoids per-line JSON.stringify overhead in getMetadataProjection while enforcing the 128KB budget', async () => {
    const workDir = path.join(configDir, 'workspace-budget')
    await fs.mkdir(workDir, { recursive: true })
    await seedTranscript({ workDir, extraLines: 400 })

    const service = new SessionService()
    const stringifySpy = spyOn(JSON, 'stringify')
    try {
      const resolved = await service.getSessionWorkDir(SESSION_ID)
      expect(resolved).toBe(workDir)
      // Previously called JSON.stringify twice per line (>800 calls for 400+ lines).
      expect(stringifySpy.mock.calls.length).toBeLessThan(30)
    } finally {
      stringifySpy.mockRestore()
    }

    // Over-budget workDir (> 128KB) must still be rejected with 413 SESSION_METADATA_TOO_LARGE
    const overBudgetId = '22790002-1111-4111-8111-111111111111'
    const dir = path.join(configDir, 'projects', sanitizePath(workDir))
    await fs.writeFile(
      path.join(dir, `${overBudgetId}.jsonl`),
      `${JSON.stringify({ type: 'session-meta', isMeta: true, workDir: `/${'a'.repeat(140 * 1024)}` })}\n`,
      'utf8',
    )
    await expect(new SessionService().getSessionWorkDir(overBudgetId)).rejects.toMatchObject({
      code: 'SESSION_METADATA_TOO_LARGE',
    })
  })
})
