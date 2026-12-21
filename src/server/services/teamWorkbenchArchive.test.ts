import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import type { TeamWorkbenchSnapshot } from './teamService.js'
import {
  TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
  boundHydratedWorkbenchSnapshots,
  compactTeamWorkbenchArchiveDocument,
  decodeRawArchiveDocument,
  readTeamWorkbenchArchiveFile,
  resolveArchiveBudgets,
  sameExtraSnapshotFields,
  serializeArchiveEntryV2,
  teamIncarnationId,
  trimSnapshotsToCount,
  type TeamWorkbenchArchiveDocument,
  type TeamWorkbenchArchiveEntry,
} from './teamWorkbenchArchive.js'

let tmpDir: string

function makeSnapshot(
  sessionId: string,
  teamName: string,
  createdAt: number,
  frame: number,
  options: {
    deletedAt?: string
    messageCount?: number
    payloadChars?: number
    extra?: Record<string, unknown>
  } = {},
): TeamWorkbenchSnapshot {
  const incarnationId = teamIncarnationId({ name: teamName, createdAt, leadSessionId: sessionId })
  const generatedAt = options.deletedAt ?? new Date(createdAt + frame * 1000).toISOString()
  const messageCount = options.messageCount ?? 1
  const payloadChars = options.payloadChars ?? 120
  return {
    ...(options.extra ?? {}),
    version: `${teamName}-v${frame}${options.deletedAt ? ':deleted' : ''}`,
    generatedAt,
    taskListRevision: frame,
    ...(options.deletedAt ? { deletedAt: options.deletedAt } : {}),
    team: {
      name: teamName,
      createdAt,
      incarnationId,
      leadAgentId: `team-lead@${teamName}`,
      leadSessionId: sessionId,
      memberCount: 1,
      activeMemberCount: options.deletedAt ? 0 : 1,
      members: [{
        agentId: `team-lead@${teamName}`,
        name: 'team-lead',
        status: options.deletedAt ? 'completed' : 'running',
        activity: options.deletedAt ? 'exited' : 'active',
        joinedAt: createdAt,
        cwd: '/tmp/project',
      }],
    },
    tasks: [{
      id: '1',
      subject: `Task ${teamName} #${frame}`,
      description: 't'.repeat(payloadChars),
      status: options.deletedAt ? 'completed' : 'in_progress',
      blocks: [],
      blockedBy: [],
      taskListId: teamName,
    }],
    messages: Array.from({ length: messageCount }, (_, idx) => ({
      id: `mailbox:${teamName}-f${frame}-m${idx}`,
      from: 'worker',
      to: 'team-lead',
      recipients: ['team-lead'],
      kind: 'direct' as const,
      text: `msg-${frame}-${idx}-${'m'.repeat(payloadChars)}`,
      timestamp: generatedAt,
    })),
  }
}

function makeEntry(
  sessionId: string,
  teamName: string,
  createdAt: number,
  snapshots: TeamWorkbenchSnapshot[],
): TeamWorkbenchArchiveEntry {
  return {
    teamName,
    incarnationId: teamIncarnationId({ name: teamName, createdAt, leadSessionId: sessionId }),
    updatedAt: snapshots.at(-1)?.generatedAt ?? new Date(createdAt).toISOString(),
    snapshots,
  }
}

describe('teamWorkbenchArchive', () => {
  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-team-archive-'))
  })

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  it('compares extra snapshot fields accurately', () => {
    const base = makeSnapshot('s1', 't1', 1700000000000, 0)
    expect(sameExtraSnapshotFields(base, base)).toBe(true)
    expect(sameExtraSnapshotFields(
      { ...base, futureA: { nested: 1 } } as TeamWorkbenchSnapshot,
      { ...base, futureA: { nested: 1 } } as TeamWorkbenchSnapshot,
    )).toBe(true)
    expect(sameExtraSnapshotFields(
      { ...base, futureA: 1 } as TeamWorkbenchSnapshot,
      { ...base, futureA: 2 } as TeamWorkbenchSnapshot,
    )).toBe(false)
    expect(sameExtraSnapshotFields(
      { ...base, futureA: 1 } as TeamWorkbenchSnapshot,
      { ...base, futureB: 1 } as TeamWorkbenchSnapshot,
    )).toBe(false)
    expect(sameExtraSnapshotFields(
      { ...base, futureA: 1 } as TeamWorkbenchSnapshot,
      base,
    )).toBe(false)
  })

  it('rejects unsupported schema versions and recovers gracefully from malformed v2 entries and refs', () => {
    const sessionId = 'malformed-session'
    expect(decodeRawArchiveDocument({ schemaVersion: 99, sessionId, teams: [] }, sessionId)).toBeNull()
    expect(decodeRawArchiveDocument({ schemaVersion: 2, sessionId: 'other', teams: [] }, sessionId)).toBeNull()

    const validSnap = makeSnapshot(sessionId, 'alpha', 1700000000000, 0)
    const entryV2 = serializeArchiveEntryV2(makeEntry(sessionId, 'alpha', 1700000000000, [validSnap]))

    const decoded = decodeRawArchiveDocument({
      schemaVersion: TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
      sessionId,
      updatedAt: validSnap.generatedAt,
      teams: [
        'not-an-entry',
        { teamName: 'empty', updatedAt: validSnap.generatedAt, snapshots: [] },
        {
          ...entryV2,
          snapshots: [
            null,
            { version: 'no-team-yet', generatedAt: validSnap.generatedAt },
            { version: 'bad-team-ref', generatedAt: validSnap.generatedAt, teamRef: 999 },
            ...entryV2.snapshots,
            // Consecutive duplicate version should be skipped and trigger needsCompaction.
            ...entryV2.snapshots,
            // Out-of-range task/message indices + messageAppend invalid ref should drop bad refs without crashing.
            {
              version: 'partial-refs',
              generatedAt: new Date(1700000005000).toISOString(),
              taskRefs: [0, 999],
              messageRefs: [0, -1],
            },
            {
              version: 'partial-append',
              generatedAt: new Date(1700000006000).toISOString(),
              messageAppend: [0, 999],
            },
            // Inline legacy snapshot embedded inside a v2 entry should still decode and flag compaction.
            makeSnapshot(sessionId, 'alpha', 1700000000000, 3),
            // Malformed inline snapshot should be ignored.
            { version: 'bad-inline', generatedAt: new Date(1700000007000).toISOString(), team: {}, tasks: 'bad', messages: [] },
          ],
        },
      ],
    }, sessionId)

    expect(decoded).not.toBeNull()
    expect(decoded!.needsCompaction).toBe(true)
    expect(decoded!.document.teams).toHaveLength(1)
    expect(decoded!.document.teams[0]!.snapshots.map((s) => s.version)).toEqual([
      'alpha-v0',
      'partial-refs',
      'partial-append',
      'alpha-v3',
    ])
  })

  it('enforces maxTeams, Stage 4a/4b deleted compaction, Stage 4d live shrinking, and emergency message trimming', () => {
    const sessionId = 'compaction-stages-session'
    const baseTime = 1700001000000

    // Stage 3: maxTeams evicts oldest deleted incarnations while keeping live ones.
    const stage3Doc: TeamWorkbenchArchiveDocument = {
      schemaVersion: TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
      sessionId,
      updatedAt: new Date(baseTime + 100_000).toISOString(),
      teams: [
        makeEntry(sessionId, 'empty-entry', baseTime, []),
        makeEntry(sessionId, 'del-1', baseTime + 1_000, [
          makeSnapshot(sessionId, 'del-1', baseTime + 1_000, 0, { deletedAt: new Date(baseTime + 2_000).toISOString() }),
        ]),
        makeEntry(sessionId, 'del-2', baseTime + 3_000, [
          makeSnapshot(sessionId, 'del-2', baseTime + 3_000, 0, { deletedAt: new Date(baseTime + 4_000).toISOString() }),
        ]),
        makeEntry(sessionId, 'del-3', baseTime + 5_000, [
          makeSnapshot(sessionId, 'del-3', baseTime + 5_000, 0, { deletedAt: new Date(baseTime + 6_000).toISOString() }),
        ]),
        makeEntry(sessionId, 'live-1', baseTime + 7_000, [
          makeSnapshot(sessionId, 'live-1', baseTime + 7_000, 0),
        ]),
      ],
    }
    const stage3Result = compactTeamWorkbenchArchiveDocument(
      stage3Doc,
      resolveArchiveBudgets({ maxTeams: 2, entryMaxBytes: 100_000, fileMaxBytes: 200_000 }),
    )
    expect(stage3Result.compacted).toBe(true)
    expect(stage3Result.document.teams.map((entry) => entry.teamName)).toEqual(['del-3', 'live-1'])

    // Stage 4b: deleted incarnation compacts from >compactedDeletedHistoryLimit -> compactedDeletedHistoryLimit -> [base, latest].
    const deletedSnaps = [
      ...Array.from({ length: 6 }, (_, frame) => makeSnapshot(sessionId, 'del-compact', baseTime, frame, { payloadChars: 350 })),
      makeSnapshot(sessionId, 'del-compact', baseTime, 6, {
        deletedAt: new Date(baseTime + 7_000).toISOString(),
        payloadChars: 350,
      }),
    ]
    const liveSnaps = Array.from({ length: 6 }, (_, frame) => (
      makeSnapshot(sessionId, 'live-big', baseTime + 20_000, frame, { payloadChars: 350 })
    ))
    const stage4Doc: TeamWorkbenchArchiveDocument = {
      schemaVersion: TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
      sessionId,
      updatedAt: liveSnaps.at(-1)!.generatedAt,
      teams: [
        makeEntry(sessionId, 'del-compact', baseTime, deletedSnaps),
        makeEntry(sessionId, 'live-big', baseTime + 20_000, liveSnaps),
      ],
    }
    const stage4bResult = compactTeamWorkbenchArchiveDocument(
      stage4Doc,
      resolveArchiveBudgets({
        historyLimit: 10,
        compactedDeletedHistoryLimit: 4,
        entryMaxBytes: 50_000,
        fileMaxBytes: 7_500,
      }),
    )
    expect(stage4bResult.compacted).toBe(true)
    expect(stage4bResult.bytes).toBeLessThanOrEqual(7_500)
    expect(stage4bResult.document.teams.some((entry) => entry.teamName === 'live-big')).toBe(true)

    // Stage 4d: multiple live incarnations exceed fileMaxBytes -> trims live incarnations directly.
    const twoLiveDoc: TeamWorkbenchArchiveDocument = {
      schemaVersion: TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
      sessionId,
      updatedAt: liveSnaps.at(-1)!.generatedAt,
      teams: [
        makeEntry(sessionId, 'live-a', baseTime, Array.from({ length: 8 }, (_, i) => (
          makeSnapshot(sessionId, 'live-a', baseTime, i, { payloadChars: 400 })
        ))),
        makeEntry(sessionId, 'live-b', baseTime + 10_000, Array.from({ length: 8 }, (_, i) => (
          makeSnapshot(sessionId, 'live-b', baseTime + 10_000, i, { payloadChars: 400 })
        ))),
      ],
    }
    const stage4dResult = compactTeamWorkbenchArchiveDocument(
      twoLiveDoc,
      resolveArchiveBudgets({
        historyLimit: 5,
        entryMaxBytes: 50_000,
        fileMaxBytes: 5_000,
      }),
    )
    expect(stage4dResult.compacted).toBe(true)
    expect(stage4dResult.bytes).toBeLessThanOrEqual(5_000)
    expect(stage4dResult.document.teams).toHaveLength(2)

    // Emergency fallback when even minimal [base, latest] with giant payload exceeds tiny entryMaxBytes.
    const giantDeletedEntry = makeEntry(sessionId, 'giant-del', baseTime, [
      makeSnapshot(sessionId, 'giant-del', baseTime, 0, { messageCount: 6, payloadChars: 900 }),
      makeSnapshot(sessionId, 'giant-del', baseTime, 1, {
        deletedAt: new Date(baseTime + 2_000).toISOString(),
        messageCount: 6,
        payloadChars: 900,
      }),
    ])
    const emergencyResult = compactTeamWorkbenchArchiveDocument(
      {
        schemaVersion: TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
        sessionId,
        updatedAt: giantDeletedEntry.updatedAt,
        teams: [giantDeletedEntry],
      },
      resolveArchiveBudgets({ entryMaxBytes: 1024, fileMaxBytes: 2048 }),
    )
    expect(emergencyResult.compacted).toBe(true)
    expect(emergencyResult.document.teams[0]!.snapshots.at(-1)?.deletedAt).toBeDefined()

    // Protected tombstone base preservation in trimSnapshotsToCount.
    const tombstoneOnly = [
      makeSnapshot(sessionId, 'tomb', baseTime, 0, { deletedAt: new Date(baseTime + 1_000).toISOString() }),
      makeSnapshot(sessionId, 'tomb', baseTime, 1, { deletedAt: new Date(baseTime + 2_000).toISOString() }),
    ]
    expect(trimSnapshotsToCount(tombstoneOnly, 1)).toHaveLength(1)
    expect(boundHydratedWorkbenchSnapshots(tombstoneOnly.slice(0, 1), 1024)).toHaveLength(1)
  })

  it('stream-parses oversized archives with booleans, nulls, historyLimit trimming, and malformed JSON rejection', async () => {
    const sessionId = 'stream-edge-session'
    const baseTime = 1700002000000
    const snapshots = Array.from({ length: 6 }, (_, frame) => (
      makeSnapshot(sessionId, 'stream-team', baseTime, frame, {
        payloadChars: 400,
        extra: { flagFalse: false, flagTrue: true, nullableField: null },
      })
    ))
    const filePath = path.join(tmpDir, 'oversized.json')
    await fs.writeFile(filePath, JSON.stringify({
      schemaVersion: 1,
      sessionId,
      updatedAt: snapshots.at(-1)!.generatedAt,
      rootFlag: false,
      rootNull: null,
      teams: [{
        teamName: 'stream-team',
        incarnationId: snapshots[0]!.team.incarnationId,
        updatedAt: snapshots.at(-1)!.generatedAt,
        snapshots: [
          ...snapshots,
          // Non-v1 snapshot object inside streamed array falls back cleanly.
          { version: 'ignored-incomplete', generatedAt: snapshots[0]!.generatedAt },
        ],
      }],
    }), 'utf8')

    const loaded = await readTeamWorkbenchArchiveFile(
      filePath,
      sessionId,
      resolveArchiveBudgets({ streamThresholdBytes: 1024, historyLimit: 3 }),
    )
    expect(loaded).not.toBeNull()
    expect(loaded!.needsCompaction).toBe(true)
    expect(loaded!.document.rootFlag).toBe(false)
    expect(loaded!.document.rootNull).toBeNull()
    expect(loaded!.document.teams[0]!.snapshots).toHaveLength(3)
    expect(loaded!.document.teams[0]!.snapshots.at(-1)?.version).toBe('stream-team-v5')

    // Malformed oversized JSON returns null cleanly.
    const corruptPath = path.join(tmpDir, 'corrupt.json')
    await fs.writeFile(corruptPath, `{"schemaVersion":1,"sessionId":"${sessionId}","pad":"${'x'.repeat(2048)}","broken":`, 'utf8')
    const corruptLoaded = await readTeamWorkbenchArchiveFile(
      corruptPath,
      sessionId,
      resolveArchiveBudgets({ streamThresholdBytes: 1024 }),
    )
    expect(corruptLoaded).toBeNull()
  })
})
