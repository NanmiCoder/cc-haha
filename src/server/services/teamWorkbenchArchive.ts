import * as fs from 'fs/promises'
import * as path from 'path'
import * as crypto from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import parser, { type Token } from 'stream-json/parser.js'
import type { TaskInfo } from './taskService.js'
import type {
  TeamDetail,
  TeamMember,
  TeamSummary,
  TeamWorkbenchMessage,
  TeamWorkbenchSnapshot,
} from './teamService.js'

export const TEAM_WORKBENCH_ARCHIVE_LEGACY_SCHEMA_VERSION = 1
export const TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION = 2
export const TEAM_WORKBENCH_ARCHIVE_HISTORY_LIMIT = 200
export const TEAM_WORKBENCH_ARCHIVE_COMPACTED_DELETED_HISTORY_LIMIT = 5
export const TEAM_WORKBENCH_ARCHIVE_MAX_TEAMS = 64
export const TEAM_WORKBENCH_ARCHIVE_ENTRY_MAX_BYTES = 4 * 1024 * 1024
export const TEAM_WORKBENCH_ARCHIVE_FILE_MAX_BYTES = 12 * 1024 * 1024
export const TEAM_WORKBENCH_ARCHIVE_STREAM_THRESHOLD_BYTES = 8 * 1024 * 1024
export const TEAM_WORKBENCH_TIMELINE_RESPONSE_MAX_BYTES = 8 * 1024 * 1024

const STREAM_READ_CHUNK_BYTES = 256 * 1024
const STREAM_INTERN_POOL_MAX_ENTRIES = 50_000
const SNAPSHOT_JSON_ENVELOPE_OVERHEAD_BYTES = 160

export type TeamWorkbenchArchiveBudgetOptions = {
  historyLimit?: number
  compactedDeletedHistoryLimit?: number
  maxTeams?: number
  entryMaxBytes?: number
  fileMaxBytes?: number
  streamThresholdBytes?: number
  timelineResponseMaxBytes?: number
}

export type ResolvedTeamWorkbenchArchiveBudgets = Required<TeamWorkbenchArchiveBudgetOptions>

export type TeamWorkbenchArchiveEntry = {
  teamName: string
  incarnationId: string
  updatedAt: string
  snapshots: TeamWorkbenchSnapshot[]
  [key: string]: unknown
}

export type TeamWorkbenchArchiveDocument = {
  schemaVersion: typeof TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION
  sessionId: string
  updatedAt: string
  teams: TeamWorkbenchArchiveEntry[]
  [key: string]: unknown
}

export type SerializedTeamWorkbenchSnapshotV2 = {
  version: string
  generatedAt: string
  taskListRevision?: number
  terminalTaskFrameId?: string
  deletedAt?: string
  teamRef?: number
  taskRefs?: number[]
  messageRefs?: number[]
  messageAppend?: number[]
  [key: string]: unknown
}

export type SerializedTeamWorkbenchArchiveEntryV2 = {
  teamName: string
  incarnationId: string
  updatedAt: string
  teamPool: TeamDetail[]
  taskPool: TaskInfo[]
  messagePool: TeamWorkbenchMessage[]
  snapshots: SerializedTeamWorkbenchSnapshotV2[]
  [key: string]: unknown
}

export type SerializedTeamWorkbenchArchiveDocumentV2 = {
  schemaVersion: typeof TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION
  sessionId: string
  updatedAt: string
  teams: SerializedTeamWorkbenchArchiveEntryV2[]
  [key: string]: unknown
}

export type ArchiveFileIdentity = {
  size: number
  mtimeMs: number
  ctimeMs: number
  ino: number
}

export type LoadedTeamWorkbenchArchive = {
  document: TeamWorkbenchArchiveDocument
  needsCompaction: boolean
  stat: ArchiveFileIdentity
}

export type CompactedTeamWorkbenchArchive = {
  document: TeamWorkbenchArchiveDocument
  serialized: SerializedTeamWorkbenchArchiveDocumentV2
  json: string
  bytes: number
  compacted: boolean
}

const ROOT_RESERVED_KEYS = new Set(['schemaVersion', 'sessionId', 'updatedAt', 'teams'])
const ENTRY_RESERVED_KEYS = new Set([
  'teamName',
  'incarnationId',
  'updatedAt',
  'snapshots',
  'teamPool',
  'taskPool',
  'messagePool',
])
const SNAPSHOT_RESERVED_KEYS = new Set([
  'version',
  'generatedAt',
  'taskListRevision',
  'terminalTaskFrameId',
  'deletedAt',
  'team',
  'tasks',
  'messages',
  'teamRef',
  'taskRefs',
  'messageRefs',
  'messageAppend',
])

const jsonByteSizeCache = new WeakMap<object, number>()

export function resolveArchiveBudgets(
  options?: TeamWorkbenchArchiveBudgetOptions,
): ResolvedTeamWorkbenchArchiveBudgets {
  return {
    historyLimit: Math.max(1, options?.historyLimit ?? TEAM_WORKBENCH_ARCHIVE_HISTORY_LIMIT),
    compactedDeletedHistoryLimit: Math.max(
      1,
      options?.compactedDeletedHistoryLimit ?? TEAM_WORKBENCH_ARCHIVE_COMPACTED_DELETED_HISTORY_LIMIT,
    ),
    maxTeams: Math.max(1, options?.maxTeams ?? TEAM_WORKBENCH_ARCHIVE_MAX_TEAMS),
    entryMaxBytes: Math.max(1024, options?.entryMaxBytes ?? TEAM_WORKBENCH_ARCHIVE_ENTRY_MAX_BYTES),
    fileMaxBytes: Math.max(1024, options?.fileMaxBytes ?? TEAM_WORKBENCH_ARCHIVE_FILE_MAX_BYTES),
    streamThresholdBytes: Math.max(
      1024,
      options?.streamThresholdBytes ?? TEAM_WORKBENCH_ARCHIVE_STREAM_THRESHOLD_BYTES,
    ),
    timelineResponseMaxBytes: Math.max(
      1024,
      options?.timelineResponseMaxBytes ?? TEAM_WORKBENCH_TIMELINE_RESPONSE_MAX_BYTES,
    ),
  }
}

function sha256Hex(bytes: Buffer | string): string {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function extractExtraFields(
  record: Record<string, unknown>,
  reserved: Set<string>,
): Record<string, unknown> {
  const extras: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (!reserved.has(key) && value !== undefined) {
      extras[key] = value
    }
  }
  return extras
}

export function sameExtraSnapshotFields(
  left: TeamWorkbenchSnapshot,
  right: TeamWorkbenchSnapshot,
): boolean {
  const leftExtras = extractExtraFields(left as Record<string, unknown>, SNAPSHOT_RESERVED_KEYS)
  const rightExtras = extractExtraFields(right as Record<string, unknown>, SNAPSHOT_RESERVED_KEYS)
  const leftKeys = Object.keys(leftExtras)
  const rightKeys = Object.keys(rightExtras)
  if (leftKeys.length !== rightKeys.length) return false
  if (leftKeys.length === 0) return true
  for (const key of leftKeys) {
    if (!(key in rightExtras)) return false
    if (JSON.stringify(leftExtras[key]) !== JSON.stringify(rightExtras[key])) return false
  }
  return true
}

function memberArchiveIdentity(member: TeamMember): string {
  return member.agentId || member.name
}

/**
 * A CLI Team directory is a mutable name, not an identity. The same name can
 * be deleted and recreated (including under the same lead session), so every
 * durable join uses the creation tuple instead of the directory name alone.
 */
export function teamIncarnationId(
  team: Pick<TeamSummary, 'name' | 'createdAt'> & { leadSessionId?: string },
): string {
  return sha256Hex(JSON.stringify([
    team.name,
    team.leadSessionId ?? '',
    Number.isFinite(team.createdAt) ? team.createdAt : 0,
  ]))
}

/**
 * CLI team config is a live roster and removes a teammate as soon as it exits.
 * A workbench archive is a run history, so dropping that member would also
 * orphan every durable task owner and make the member transcript unreachable.
 */
export function carryForwardArchivedMembers(
  snapshot: TeamWorkbenchSnapshot,
  previous: TeamWorkbenchSnapshot | undefined,
): TeamWorkbenchSnapshot {
  if (!previous) return snapshot

  const currentByIdentity = new Map(
    snapshot.team.members.map(member => [memberArchiveIdentity(member), member]),
  )
  const historicalIdentities = new Set<string>()
  const members = previous.team.members.map((historicalMember) => {
    const identity = memberArchiveIdentity(historicalMember)
    historicalIdentities.add(identity)
    const currentMember = currentByIdentity.get(identity)
    if (currentMember) {
      return {
        ...historicalMember,
        ...currentMember,
        ...(currentMember.model === undefined && historicalMember.model !== undefined
          ? { model: historicalMember.model }
          : {}),
      }
    }
    return {
      ...historicalMember,
      status: historicalMember.status === 'failed'
        ? 'failed' as const
        : 'completed' as const,
      activity: 'exited' as const,
    }
  })
  for (const member of snapshot.team.members) {
    if (!historicalIdentities.has(memberArchiveIdentity(member))) members.push(member)
  }

  const team = {
    ...snapshot.team,
    memberCount: members.length,
    activeMemberCount: members.filter(member => member.status === 'running').length,
    members,
  }
  if (JSON.stringify(team) === JSON.stringify(snapshot.team)) return snapshot

  return {
    ...snapshot,
    version: sha256Hex(JSON.stringify({
      team,
      tasks: snapshot.tasks,
      messages: snapshot.messages,
      deletedAt: snapshot.deletedAt,
    })),
    team,
  }
}

function sameNumberArray(left: readonly number[], right: readonly number[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function isNumberArrayPrefix(prefix: readonly number[], candidate: readonly number[]): boolean {
  if (prefix.length > candidate.length) return false
  for (let index = 0; index < prefix.length; index += 1) {
    if (prefix[index] !== candidate[index]) return false
  }
  return true
}

function internIntoPool<T>(pool: T[], indexByKey: Map<string, number>, value: T): number {
  const key = JSON.stringify(value)
  const existing = indexByKey.get(key)
  if (existing !== undefined) return existing
  const nextIndex = pool.length
  pool.push(value)
  indexByKey.set(key, nextIndex)
  return nextIndex
}

export function serializeArchiveEntryV2(
  entry: TeamWorkbenchArchiveEntry,
): SerializedTeamWorkbenchArchiveEntryV2 {
  const teamPool: TeamDetail[] = []
  const teamIndex = new Map<string, number>()
  const taskPool: TaskInfo[] = []
  const taskIndex = new Map<string, number>()
  const messagePool: TeamWorkbenchMessage[] = []
  const messageIndex = new Map<string, number>()

  let prevTeamRef: number | undefined
  let prevTaskRefs: number[] = []
  let prevMessageRefs: number[] = []

  const snapshots: SerializedTeamWorkbenchSnapshotV2[] = entry.snapshots.map((snapshot) => {
    const teamRef = internIntoPool(teamPool, teamIndex, snapshot.team)
    const taskRefs = snapshot.tasks.map((task) => internIntoPool(taskPool, taskIndex, task))
    const messageRefs = snapshot.messages.map((message) => (
      internIntoPool(messagePool, messageIndex, message)
    ))

    const extras = extractExtraFields(snapshot as Record<string, unknown>, SNAPSHOT_RESERVED_KEYS)
    const frame: SerializedTeamWorkbenchSnapshotV2 = {
      ...extras,
      version: snapshot.version,
      generatedAt: snapshot.generatedAt,
      ...(snapshot.taskListRevision !== undefined ? { taskListRevision: snapshot.taskListRevision } : {}),
      ...(snapshot.terminalTaskFrameId !== undefined ? { terminalTaskFrameId: snapshot.terminalTaskFrameId } : {}),
      ...(snapshot.deletedAt !== undefined ? { deletedAt: snapshot.deletedAt } : {}),
    }

    if (teamRef !== prevTeamRef) {
      frame.teamRef = teamRef
      prevTeamRef = teamRef
    }

    if (!sameNumberArray(taskRefs, prevTaskRefs)) {
      frame.taskRefs = taskRefs
      prevTaskRefs = taskRefs
    }

    if (!sameNumberArray(messageRefs, prevMessageRefs)) {
      if (
        prevMessageRefs.length > 0 &&
        messageRefs.length > prevMessageRefs.length &&
        isNumberArrayPrefix(prevMessageRefs, messageRefs)
      ) {
        frame.messageAppend = messageRefs.slice(prevMessageRefs.length)
      } else {
        frame.messageRefs = messageRefs
      }
      prevMessageRefs = messageRefs
    }

    return frame
  })

  const entryExtras = extractExtraFields(entry as Record<string, unknown>, ENTRY_RESERVED_KEYS)
  return {
    ...entryExtras,
    teamName: entry.teamName,
    incarnationId: entry.incarnationId,
    updatedAt: entry.updatedAt,
    teamPool,
    taskPool,
    messagePool,
    snapshots,
  }
}

function normalizeTeamDetail(
  teamRecord: Record<string, unknown>,
  fallbackTeamName: string,
): { team: TeamDetail; incarnationId: string; changed: boolean } {
  const createdAt = typeof teamRecord.createdAt === 'number'
    ? teamRecord.createdAt
    : Number(teamRecord.createdAt)
  const existingIncarnation = stringValue(teamRecord.incarnationId)
  const incarnationId = existingIncarnation ?? teamIncarnationId({
    name: stringValue(teamRecord.name) ?? fallbackTeamName,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    leadSessionId: stringValue(teamRecord.leadSessionId),
  })
  if (existingIncarnation) {
    return {
      team: teamRecord as TeamDetail,
      incarnationId,
      changed: false,
    }
  }
  return {
    team: {
      ...teamRecord,
      incarnationId,
    } as TeamDetail,
    incarnationId,
    changed: true,
  }
}

function validPoolIndices(value: unknown, poolLength: number): { indices: number[]; dropped: boolean } {
  if (!Array.isArray(value)) return { indices: [], dropped: true }
  const indices: number[] = []
  let dropped = false
  for (const item of value) {
    if (typeof item === 'number' && Number.isSafeInteger(item) && item >= 0 && item < poolLength) {
      indices.push(item)
    } else {
      dropped = true
    }
  }
  return { indices, dropped }
}

function internObject<T>(pool: Map<string, T>, value: T): T {
  const key = JSON.stringify(value)
  const existing = pool.get(key)
  if (existing !== undefined) return existing
  if (pool.size < STREAM_INTERN_POOL_MAX_ENTRIES) {
    pool.set(key, value)
  }
  return value
}

export function decodeRawArchiveDocument(
  raw: Record<string, unknown>,
  sessionId: string,
): { document: TeamWorkbenchArchiveDocument; needsCompaction: boolean } | null {
  const schemaVersion = raw.schemaVersion
  if (
    (schemaVersion !== TEAM_WORKBENCH_ARCHIVE_LEGACY_SCHEMA_VERSION &&
      schemaVersion !== TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION) ||
    raw.sessionId !== sessionId ||
    !Array.isArray(raw.teams)
  ) {
    return null
  }

  let needsCompaction = schemaVersion !== TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION
  const groupedTeams = new Map<string, TeamWorkbenchArchiveEntry>()

  for (const value of raw.teams) {
    const entry = objectValue(value)
    const teamName = stringValue(entry?.teamName)
    const updatedAt = stringValue(entry?.updatedAt)
    if (!entry || !teamName || !updatedAt || !Array.isArray(entry.snapshots)) {
      needsCompaction = true
      continue
    }

    const entryExtras = extractExtraFields(entry, ENTRY_RESERVED_KEYS)
    const isV2Entry =
      schemaVersion === TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION ||
      Array.isArray(entry.teamPool) ||
      Array.isArray(entry.taskPool) ||
      Array.isArray(entry.messagePool)

    const rawTeamPool = Array.isArray(entry.teamPool) ? entry.teamPool : []
    const rawTaskPool = Array.isArray(entry.taskPool) ? entry.taskPool : []
    const rawMessagePool = Array.isArray(entry.messagePool) ? entry.messagePool : []
    const normalizedTeamPool = rawTeamPool.map((item) => {
      const record = objectValue(item)
      if (!record) return null
      const normalized = normalizeTeamDetail(record, teamName)
      if (normalized.changed) needsCompaction = true
      return normalized
    })
    const normalizedTaskPool = rawTaskPool.map((item) => (objectValue(item) as TaskInfo | null))
    const normalizedMessagePool = rawMessagePool.map((item) => (
      objectValue(item) as TeamWorkbenchMessage | null
    ))

    const v1TeamIntern = new Map<string, TeamDetail>()
    const v1TaskIntern = new Map<string, TaskInfo>()
    const v1MessageIntern = new Map<string, TeamWorkbenchMessage>()

    let currentTeamNormalized: { team: TeamDetail; incarnationId: string } | undefined
    let currentTasks: TaskInfo[] = []
    let currentMessages: TeamWorkbenchMessage[] = []
    const seenKeysForEntry = new Set<string>()

    for (const snapshotValue of entry.snapshots) {
      const record = objectValue(snapshotValue)
      const version = stringValue(record?.version)
      const generatedAt = stringValue(record?.generatedAt)
      if (!record || !version || !generatedAt) {
        needsCompaction = true
        continue
      }

      let team: TeamDetail | undefined
      let incarnationId: string | undefined
      let tasks: TaskInfo[] | undefined
      let messages: TeamWorkbenchMessage[] | undefined

      if (
        isV2Entry &&
        !Array.isArray(record.tasks) &&
        !Array.isArray(record.messages) &&
        !objectValue(record.team)
      ) {
        if (record.teamRef !== undefined) {
          if (
            typeof record.teamRef === 'number' &&
            Number.isSafeInteger(record.teamRef) &&
            record.teamRef >= 0 &&
            record.teamRef < normalizedTeamPool.length &&
            normalizedTeamPool[record.teamRef]
          ) {
            currentTeamNormalized = normalizedTeamPool[record.teamRef]!
          } else {
            needsCompaction = true
            continue
          }
        }
        if (!currentTeamNormalized) {
          needsCompaction = true
          continue
        }
        team = currentTeamNormalized.team
        incarnationId = currentTeamNormalized.incarnationId

        if (record.taskRefs !== undefined) {
          const { indices, dropped } = validPoolIndices(record.taskRefs, normalizedTaskPool.length)
          if (dropped) needsCompaction = true
          currentTasks = indices
            .map((idx) => normalizedTaskPool[idx])
            .filter((item): item is TaskInfo => item !== null)
        }
        tasks = currentTasks

        if (record.messageRefs !== undefined) {
          const { indices, dropped } = validPoolIndices(record.messageRefs, normalizedMessagePool.length)
          if (dropped) needsCompaction = true
          currentMessages = indices
            .map((idx) => normalizedMessagePool[idx])
            .filter((item): item is TeamWorkbenchMessage => item !== null)
        } else if (record.messageAppend !== undefined) {
          const { indices, dropped } = validPoolIndices(record.messageAppend, normalizedMessagePool.length)
          if (dropped) needsCompaction = true
          const appended = indices
            .map((idx) => normalizedMessagePool[idx])
            .filter((item): item is TeamWorkbenchMessage => item !== null)
          currentMessages = appended.length > 0 ? [...currentMessages, ...appended] : currentMessages
        }
        messages = currentMessages
      } else {
        // Legacy v1 inline snapshot (or mixed fallback).
        if (isV2Entry) needsCompaction = true
        const teamRecord = objectValue(record.team)
        if (!teamRecord || !Array.isArray(record.tasks) || !Array.isArray(record.messages)) {
          needsCompaction = true
          continue
        }
        const normalized = normalizeTeamDetail(teamRecord, teamName)
        if (normalized.changed) needsCompaction = true
        team = internObject(v1TeamIntern, normalized.team)
        incarnationId = normalized.incarnationId
        tasks = (record.tasks as TaskInfo[]).map((task) => internObject(v1TaskIntern, task))
        messages = (record.messages as TeamWorkbenchMessage[]).map((message) => (
          internObject(v1MessageIntern, message)
        ))
        currentTeamNormalized = { team, incarnationId }
        currentTasks = tasks
        currentMessages = messages
      }

      const snapshotExtras = extractExtraFields(record, SNAPSHOT_RESERVED_KEYS)
      const rawSnapshot: TeamWorkbenchSnapshot = {
        ...snapshotExtras,
        version,
        generatedAt,
        ...(typeof record.taskListRevision === 'number' ? { taskListRevision: record.taskListRevision } : {}),
        ...(typeof record.terminalTaskFrameId === 'string'
          ? { terminalTaskFrameId: record.terminalTaskFrameId }
          : {}),
        ...(typeof record.deletedAt === 'string' ? { deletedAt: record.deletedAt } : {}),
        team,
        tasks,
        messages,
      }

      const key = `${teamName}\u0000${incarnationId}`
      seenKeysForEntry.add(key)
      const existing = groupedTeams.get(key)
      const snapshot = carryForwardArchivedMembers(
        rawSnapshot,
        existing?.snapshots.at(-1),
      )
      if (snapshot !== rawSnapshot) needsCompaction = true

      if (existing?.snapshots.at(-1)?.version === snapshot.version) {
        needsCompaction = true
        continue
      }

      const snapshots = [...(existing?.snapshots ?? []), snapshot]
      groupedTeams.set(key, {
        ...entryExtras,
        ...(existing ?? {}),
        teamName,
        incarnationId,
        updatedAt: snapshot.generatedAt,
        snapshots,
      })
    }

    if (seenKeysForEntry.size > 1) {
      needsCompaction = true
    }
    if (seenKeysForEntry.size === 0) {
      needsCompaction = true
    }
  }

  const teams = [...groupedTeams.values()]
  const rootExtras = extractExtraFields(raw, ROOT_RESERVED_KEYS)
  return {
    document: {
      ...rootExtras,
      schemaVersion: TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
      sessionId,
      updatedAt: stringValue(raw.updatedAt) ?? teams.at(-1)?.updatedAt ?? new Date(0).toISOString(),
      teams,
    },
    needsCompaction,
  }
}

type StreamFrame = {
  container: Record<string, unknown> | unknown[]
  isArray: boolean
  pendingKey?: string
  keyFromParent?: string
  teamIntern?: Map<string, TeamDetail>
  taskIntern?: Map<string, TaskInfo>
  messageIntern?: Map<string, TeamWorkbenchMessage>
  byIncarnation?: Map<string, TeamWorkbenchSnapshot[]>
}

function internStreamedV1Snapshot(
  snapshotRecord: Record<string, unknown>,
  entryFrame: StreamFrame,
  historyLimit: number,
): boolean {
  const teamRecord = objectValue(snapshotRecord.team)
  if (
    !teamRecord ||
    !Array.isArray(snapshotRecord.tasks) ||
    !Array.isArray(snapshotRecord.messages) ||
    !stringValue(snapshotRecord.version) ||
    !stringValue(snapshotRecord.generatedAt)
  ) {
    return false
  }

  entryFrame.teamIntern ??= new Map()
  entryFrame.taskIntern ??= new Map()
  entryFrame.messageIntern ??= new Map()
  entryFrame.byIncarnation ??= new Map()

  const fallbackTeamName = stringValue((entryFrame.container as Record<string, unknown>).teamName) ?? ''
  if (!stringValue(teamRecord.incarnationId) && !stringValue(teamRecord.name) && !fallbackTeamName) {
    return false
  }
  const normalizedTeam = normalizeTeamDetail(teamRecord, fallbackTeamName)
  const team = internObject(entryFrame.teamIntern, normalizedTeam.team)
  const tasks = (snapshotRecord.tasks as TaskInfo[]).map((task) => (
    internObject(entryFrame.taskIntern!, task)
  ))
  const messages = (snapshotRecord.messages as TeamWorkbenchMessage[]).map((message) => (
    internObject(entryFrame.messageIntern!, message)
  ))

  const rawSnapshot: TeamWorkbenchSnapshot = {
    ...snapshotRecord,
    version: snapshotRecord.version as string,
    generatedAt: snapshotRecord.generatedAt as string,
    team,
    tasks,
    messages,
  }

  const incarnationKey = normalizedTeam.incarnationId
  const list = entryFrame.byIncarnation.get(incarnationKey) ?? []
  const snapshot = carryForwardArchivedMembers(rawSnapshot, list.at(-1))
  if (list.at(-1)?.version !== snapshot.version) {
    list.push(snapshot)
    if (list.length > historyLimit) {
      const trimmed = trimSnapshotsToCount(list, historyLimit)
      entryFrame.byIncarnation.set(incarnationKey, trimmed)
    } else {
      entryFrame.byIncarnation.set(incarnationKey, list)
    }
  }
  return true
}

/**
 * Stream-parse an oversized archive file (e.g. a multi-hundred-MB legacy v1
 * file) in bounded chunks so the event loop stays responsive and duplicated
 * message/task payloads are interned one snapshot at a time instead of holding
 * the entire uncompacted JSON tree in RAM.
 */
async function streamParseArchiveJson(
  filePath: string,
  historyLimit: number,
): Promise<Record<string, unknown> | null> {
  const handle = await fs.open(filePath, 'r')
  const jsonStream = parser.asStream({ streamValues: false })
  const decoder = new StringDecoder('utf8')

  const stack: StreamFrame[] = []
  let rootValue: unknown
  let parseError: unknown

  const isInsideTeamSnapshotsArray = (): boolean => (
    stack.length === 4 &&
    !stack[0]!.isArray &&
    stack[1]!.isArray &&
    stack[1]!.keyFromParent === 'teams' &&
    !stack[2]!.isArray &&
    stack[3]!.isArray &&
    stack[3]!.keyFromParent === 'snapshots'
  )

  const attachValue = (value: unknown) => {
    const parent = stack.at(-1)
    if (!parent) {
      rootValue = value
      return
    }
    if (parent.isArray) {
      ;(parent.container as unknown[]).push(value)
    } else if (parent.pendingKey !== undefined) {
      ;(parent.container as Record<string, unknown>)[parent.pendingKey] = value
      parent.pendingKey = undefined
    }
  }

  jsonStream.on('error', (error: unknown) => {
    parseError ??= error
  })

  jsonStream.on('data', (token: Token) => {
    if (parseError) return
    switch (token.name) {
      case 'startObject': {
        const parent = stack.at(-1)
        const keyFromParent = parent && !parent.isArray ? parent.pendingKey : undefined
        const obj: Record<string, unknown> = {}
        const streamingSnapshot = isInsideTeamSnapshotsArray()
        if (!streamingSnapshot) {
          attachValue(obj)
        }
        stack.push({ container: obj, isArray: false, keyFromParent })
        break
      }
      case 'endObject': {
        const closed = stack.pop()
        if (!closed) return
        if (isInsideTeamSnapshotsArray()) {
          const entryFrame = stack[2]!
          const snapshotObj = closed.container as Record<string, unknown>
          if (!internStreamedV1Snapshot(snapshotObj, entryFrame, historyLimit)) {
            ;(stack[3]!.container as unknown[]).push(snapshotObj)
          }
        } else if (
          stack.length === 2 &&
          !stack[0]!.isArray &&
          stack[1]!.isArray &&
          stack[1]!.keyFromParent === 'teams' &&
          closed.byIncarnation &&
          closed.byIncarnation.size > 0
        ) {
          const entryObj = closed.container as Record<string, unknown>
          const existingSnapshots = Array.isArray(entryObj.snapshots) ? entryObj.snapshots : []
          const flattened: unknown[] = [...existingSnapshots]
          for (const snapshots of closed.byIncarnation.values()) {
            flattened.push(...snapshots)
          }
          entryObj.snapshots = flattened
          closed.teamIntern?.clear()
          closed.taskIntern?.clear()
          closed.messageIntern?.clear()
          closed.byIncarnation.clear()
        }
        break
      }
      case 'startArray': {
        const parent = stack.at(-1)
        const keyFromParent = parent && !parent.isArray ? parent.pendingKey : undefined
        const arr: unknown[] = []
        attachValue(arr)
        stack.push({ container: arr, isArray: true, keyFromParent })
        break
      }
      case 'endArray':
        stack.pop()
        break
      case 'keyValue': {
        const parent = stack.at(-1)
        if (parent && !parent.isArray) {
          parent.pendingKey = token.value
        }
        break
      }
      case 'stringValue':
        attachValue(token.value)
        break
      case 'numberValue':
        attachValue(Number(token.value))
        break
      case 'trueValue':
        attachValue(true)
        break
      case 'falseValue':
        attachValue(false)
        break
      case 'nullValue':
        attachValue(null)
        break
    }
  })

  try {
    const buffer = Buffer.allocUnsafe(STREAM_READ_CHUNK_BYTES)
    let position = 0
    while (!parseError) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) break
      position += bytesRead
      const chunkText = decoder.write(buffer.subarray(0, bytesRead))
      if (chunkText) {
        await new Promise<void>((resolve) => {
          jsonStream.write(chunkText, () => resolve())
        })
      }
      // Yield between chunks so HTTP/WS requests never stall while migrating a large legacy archive.
      await new Promise<void>((resolve) => setImmediate(resolve))
    }

    if (!parseError) {
      const trailing = decoder.end()
      await new Promise<void>((resolve) => {
        jsonStream.once('end', resolve)
        jsonStream.once('error', () => resolve())
        jsonStream.end(trailing)
      })
    }

    if (parseError) return null
    return objectValue(rootValue)
  } finally {
    jsonStream.destroy()
    await handle.close().catch(() => {})
  }
}

export async function readArchiveFileIdentity(
  filePath: string,
): Promise<ArchiveFileIdentity | null> {
  try {
    const stat = await fs.stat(filePath)
    return {
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ctimeMs: stat.ctimeMs,
      ino: stat.ino,
    }
  } catch {
    return null
  }
}

export function sameArchiveFileIdentity(
  left: ArchiveFileIdentity,
  right: ArchiveFileIdentity,
): boolean {
  return (
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs &&
    left.ino === right.ino
  )
}

export async function readTeamWorkbenchArchiveFile(
  filePath: string,
  sessionId: string,
  budgets: ResolvedTeamWorkbenchArchiveBudgets,
): Promise<LoadedTeamWorkbenchArchive | null> {
  try {
    const stat = await readArchiveFileIdentity(filePath)
    if (!stat) return null

    const raw = stat.size > budgets.streamThresholdBytes
      ? await streamParseArchiveJson(filePath, budgets.historyLimit)
      : objectValue(JSON.parse(await fs.readFile(filePath, 'utf8')))
    if (!raw) return null

    const decoded = decodeRawArchiveDocument(raw, sessionId)
    if (!decoded) return null

    const needsCompaction =
      decoded.needsCompaction ||
      stat.size > budgets.fileMaxBytes ||
      decoded.document.teams.length > budgets.maxTeams ||
      decoded.document.teams.some((entry) => entry.snapshots.length > budgets.historyLimit)

    return {
      document: decoded.document,
      needsCompaction,
      stat,
    }
  } catch {
    return null
  }
}

/**
 * Protected indices in an incarnation's timeline:
 * - Always the latest snapshot.
 * - If the latest snapshot is a deletion tombstone, also the newest preceding
 *   non-deleted snapshot so late terminal reconciliation can still enrich it.
 */
function protectedSnapshotIndices(snapshots: TeamWorkbenchSnapshot[]): number[] {
  if (snapshots.length === 0) return []
  const latestIndex = snapshots.length - 1
  const latest = snapshots[latestIndex]!
  if (!latest.deletedAt) return [latestIndex]
  for (let index = latestIndex - 1; index >= 0; index -= 1) {
    if (!snapshots[index]!.deletedAt) {
      return [index, latestIndex]
    }
  }
  return [latestIndex]
}

export function trimSnapshotsToCount(
  snapshots: TeamWorkbenchSnapshot[],
  maxCount: number,
): TeamWorkbenchSnapshot[] {
  const limit = Math.max(1, maxCount)
  if (snapshots.length <= limit) return snapshots
  const protectedIndices = new Set(protectedSnapshotIndices(snapshots))
  const retainedIndices = new Set<number>(protectedIndices)
  for (let index = snapshots.length - 1; index >= 0 && retainedIndices.size < limit; index -= 1) {
    retainedIndices.add(index)
  }
  return [...retainedIndices]
    .sort((left, right) => left - right)
    .map((index) => snapshots[index]!)
}

function minimalProtectedSnapshots(snapshots: TeamWorkbenchSnapshot[]): TeamWorkbenchSnapshot[] {
  return protectedSnapshotIndices(snapshots).map((index) => snapshots[index]!)
}

function measureEntryV2(entry: TeamWorkbenchArchiveEntry): {
  serialized: SerializedTeamWorkbenchArchiveEntryV2
  bytes: number
} {
  const serialized = serializeArchiveEntryV2(entry)
  return {
    serialized,
    bytes: Buffer.byteLength(JSON.stringify(serialized), 'utf8'),
  }
}

function trimEntryMessagesToBudget(
  entry: TeamWorkbenchArchiveEntry,
  maxBytes: number,
): { entry: TeamWorkbenchArchiveEntry; serialized: SerializedTeamWorkbenchArchiveEntryV2; bytes: number } {
  const candidates: TeamWorkbenchSnapshot[][] = [
    minimalProtectedSnapshots(entry.snapshots),
  ]
  if (candidates[0]!.length > 1) {
    candidates.push([entry.snapshots.at(-1)!])
  }

  for (const baseSnapshots of candidates) {
    const maxMessageCount = Math.max(...baseSnapshots.map((snapshot) => snapshot.messages.length), 0)
    let low = 0
    let high = maxMessageCount
    let best: {
      entry: TeamWorkbenchArchiveEntry
      serialized: SerializedTeamWorkbenchArchiveEntryV2
      bytes: number
    } | null = null

    while (low <= high) {
      const keepMessages = Math.floor((low + high) / 2)
      const trimmedSnapshots = baseSnapshots.map((snapshot) => (
        snapshot.messages.length <= keepMessages
          ? snapshot
          : {
              ...snapshot,
              messages: keepMessages === 0 ? [] : snapshot.messages.slice(-keepMessages),
            }
      ))
      const candidateEntry: TeamWorkbenchArchiveEntry = {
        ...entry,
        snapshots: trimmedSnapshots,
      }
      const measured = measureEntryV2(candidateEntry)
      if (measured.bytes <= maxBytes) {
        best = { entry: candidateEntry, ...measured }
        low = keepMessages + 1
      } else {
        high = keepMessages - 1
      }
    }

    if (best) return best
  }

  // Absolute fallback: keep the latest snapshot with empty messages if even the
  // non-message payload exceeds an unusually tiny configured budget.
  const latest = entry.snapshots.at(-1)!
  const fallbackEntry: TeamWorkbenchArchiveEntry = {
    ...entry,
    snapshots: [{ ...latest, messages: [] }],
  }
  return { entry: fallbackEntry, ...measureEntryV2(fallbackEntry) }
}

function compactEntryToBudget(
  entry: TeamWorkbenchArchiveEntry,
  historyLimit: number,
  entryMaxBytes: number,
): {
  entry: TeamWorkbenchArchiveEntry
  serialized: SerializedTeamWorkbenchArchiveEntryV2
  bytes: number
  compacted: boolean
} {
  let compacted = false
  let workingSnapshots = entry.snapshots
  if (workingSnapshots.length > historyLimit) {
    workingSnapshots = trimSnapshotsToCount(workingSnapshots, historyLimit)
    compacted = true
  }

  const workingEntry: TeamWorkbenchArchiveEntry = compacted
    ? { ...entry, snapshots: workingSnapshots }
    : entry
  const initialMeasured = measureEntryV2(workingEntry)
  if (initialMeasured.bytes <= entryMaxBytes) {
    return { entry: workingEntry, ...initialMeasured, compacted }
  }

  // Binary search the maximum number of snapshots (preserving protected tail)
  // that fit within entryMaxBytes.
  const minProtectedCount = protectedSnapshotIndices(workingSnapshots).length
  let low = minProtectedCount
  let high = workingSnapshots.length - 1
  let best: {
    entry: TeamWorkbenchArchiveEntry
    serialized: SerializedTeamWorkbenchArchiveEntryV2
    bytes: number
  } | null = null

  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const candidateSnapshots = trimSnapshotsToCount(workingSnapshots, mid)
    const candidateEntry: TeamWorkbenchArchiveEntry = {
      ...entry,
      snapshots: candidateSnapshots,
    }
    const measured = measureEntryV2(candidateEntry)
    if (measured.bytes <= entryMaxBytes) {
      best = { entry: candidateEntry, ...measured }
      low = mid + 1
    } else {
      high = mid - 1
    }
  }

  if (best) {
    return { ...best, compacted: true }
  }

  const trimmedMessages = trimEntryMessagesToBudget(workingEntry, entryMaxBytes)
  return { ...trimmedMessages, compacted: true }
}

function isDeletedEntry(entry: TeamWorkbenchArchiveEntry): boolean {
  return Boolean(entry.snapshots.at(-1)?.deletedAt)
}

function entrySortTime(entry: TeamWorkbenchArchiveEntry): number {
  const updated = Date.parse(entry.updatedAt)
  if (Number.isFinite(updated)) return updated
  const created = entry.snapshots.at(-1)?.team.createdAt
  return typeof created === 'number' && Number.isFinite(created) ? created : 0
}

function buildSerializedDocument(
  document: TeamWorkbenchArchiveDocument,
  serializedTeams: SerializedTeamWorkbenchArchiveEntryV2[],
): {
  serialized: SerializedTeamWorkbenchArchiveDocumentV2
  json: string
  bytes: number
} {
  const rootExtras = extractExtraFields(document as Record<string, unknown>, ROOT_RESERVED_KEYS)
  const serialized: SerializedTeamWorkbenchArchiveDocumentV2 = {
    ...rootExtras,
    schemaVersion: TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
    sessionId: document.sessionId,
    updatedAt: document.updatedAt,
    teams: serializedTeams,
  }
  const json = JSON.stringify(serialized)
  return {
    serialized,
    json,
    bytes: Buffer.byteLength(json, 'utf8'),
  }
}

export function compactTeamWorkbenchArchiveDocument(
  document: TeamWorkbenchArchiveDocument,
  budgets: ResolvedTeamWorkbenchArchiveBudgets,
): CompactedTeamWorkbenchArchive {
  let compacted = false
  type WorkingTeam = {
    entry: TeamWorkbenchArchiveEntry
    serialized: SerializedTeamWorkbenchArchiveEntryV2
    bytes: number
  }

  // Stage 1 & 2: per-incarnation count + byte budget.
  let teams: WorkingTeam[] = document.teams
    .filter((entry) => entry.snapshots.length > 0)
    .map((entry) => {
      const result = compactEntryToBudget(entry, budgets.historyLimit, budgets.entryMaxBytes)
      if (result.compacted) compacted = true
      return {
        entry: result.entry,
        serialized: result.serialized,
        bytes: result.bytes,
      }
    })

  if (teams.length !== document.teams.length) {
    compacted = true
  }

  // Stage 3: per-session incarnation count cap (evict oldest deleted first,
  // preserving live incarnations over deleted ones).
  if (teams.length > budgets.maxTeams) {
    compacted = true
    const indexed = teams.map((team, index) => ({ team, index }))
    indexed.sort((left, right) => {
      const leftDeleted = isDeletedEntry(left.team.entry) ? 0 : 1
      const rightDeleted = isDeletedEntry(right.team.entry) ? 0 : 1
      if (leftDeleted !== rightDeleted) return leftDeleted - rightDeleted
      return (
        entrySortTime(left.team.entry) - entrySortTime(right.team.entry) ||
        left.team.entry.incarnationId.localeCompare(right.team.entry.incarnationId)
      )
    })
    const evictedIndices = new Set(
      indexed.slice(0, teams.length - budgets.maxTeams).map((item) => item.index),
    )
    teams = teams.filter((_, index) => !evictedIndices.has(index))
  }

  const measureDocument = () => buildSerializedDocument(
    document,
    teams.map((item) => item.serialized),
  )

  let current = measureDocument()

  // Stage 4a: compact older deleted incarnations down to compactedDeletedHistoryLimit.
  if (current.bytes > budgets.fileMaxBytes) {
    const deletedOrder = teams
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => isDeletedEntry(item.entry))
      .sort((left, right) => entrySortTime(left.item.entry) - entrySortTime(right.item.entry))

    for (const { index } of deletedOrder) {
      if (current.bytes <= budgets.fileMaxBytes) break
      const target = teams[index]!
      if (target.entry.snapshots.length <= budgets.compactedDeletedHistoryLimit) continue
      const trimmedSnapshots = trimSnapshotsToCount(
        target.entry.snapshots,
        budgets.compactedDeletedHistoryLimit,
      )
      const nextEntry: TeamWorkbenchArchiveEntry = {
        ...target.entry,
        snapshots: trimmedSnapshots,
      }
      teams[index] = { entry: nextEntry, ...measureEntryV2(nextEntry) }
      compacted = true
      current = measureDocument()
    }
  }

  // Stage 4b: compact older deleted incarnations down to minimal protected frames ([base, latest]).
  if (current.bytes > budgets.fileMaxBytes) {
    const deletedOrder = teams
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => isDeletedEntry(item.entry))
      .sort((left, right) => entrySortTime(left.item.entry) - entrySortTime(right.item.entry))

    for (const { index } of deletedOrder) {
      if (current.bytes <= budgets.fileMaxBytes) break
      const target = teams[index]!
      const minimal = minimalProtectedSnapshots(target.entry.snapshots)
      if (minimal.length >= target.entry.snapshots.length) continue
      const nextEntry: TeamWorkbenchArchiveEntry = {
        ...target.entry,
        snapshots: minimal,
      }
      teams[index] = { entry: nextEntry, ...measureEntryV2(nextEntry) }
      compacted = true
      current = measureDocument()
    }
  }

  // Stage 4c: evict oldest deleted incarnations while still over file budget.
  if (current.bytes > budgets.fileMaxBytes) {
    while (current.bytes > budgets.fileMaxBytes && teams.length > 1) {
      const deletedIndices = teams
        .map((item, index) => ({ item, index }))
        .filter(({ item }) => isDeletedEntry(item.entry))
        .sort((left, right) => entrySortTime(left.item.entry) - entrySortTime(right.item.entry))
      if (deletedIndices.length === 0) break
      teams.splice(deletedIndices[0]!.index, 1)
      compacted = true
      current = measureDocument()
    }
  }

  // Stage 4d: trim older frames from live incarnations if still over file budget.
  if (current.bytes > budgets.fileMaxBytes) {
    const liveOrder = teams
      .map((item, index) => ({ item, index }))
      .sort((left, right) => right.item.bytes - left.item.bytes)

    for (const { index } of liveOrder) {
      if (current.bytes <= budgets.fileMaxBytes) break
      const target = teams[index]!
      const otherBytes = current.bytes - target.bytes
      const remainingBudget = Math.max(1024, budgets.fileMaxBytes - otherBytes)
      const shrunk = compactEntryToBudget(
        target.entry,
        target.entry.snapshots.length,
        Math.min(budgets.entryMaxBytes, remainingBudget),
      )
      if (shrunk.bytes < target.bytes) {
        teams[index] = {
          entry: shrunk.entry,
          serialized: shrunk.serialized,
          bytes: shrunk.bytes,
        }
        compacted = true
        current = measureDocument()
      }
    }
  }

  const rootExtras = extractExtraFields(document as Record<string, unknown>, ROOT_RESERVED_KEYS)
  const finalDocument: TeamWorkbenchArchiveDocument = {
    ...rootExtras,
    schemaVersion: TEAM_WORKBENCH_ARCHIVE_SCHEMA_VERSION,
    sessionId: document.sessionId,
    updatedAt: document.updatedAt,
    teams: teams.map((item) => item.entry),
  }

  return {
    document: finalDocument,
    serialized: current.serialized,
    json: current.json,
    bytes: current.bytes,
    compacted,
  }
}

export async function writeCompactedArchiveJson(
  filePath: string,
  json: string,
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`
  try {
    await fs.writeFile(temporaryPath, json, 'utf8')
    await fs.rename(temporaryPath, filePath)
  } catch (error) {
    await fs.unlink(temporaryPath).catch(() => {})
    throw error
  }
}

function cachedObjectJsonBytes(value: object): number {
  const cached = jsonByteSizeCache.get(value)
  if (cached !== undefined) return cached
  const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8')
  jsonByteSizeCache.set(value, bytes)
  return bytes
}

export function estimateHydratedSnapshotBytes(snapshot: TeamWorkbenchSnapshot): number {
  let bytes = SNAPSHOT_JSON_ENVELOPE_OVERHEAD_BYTES + cachedObjectJsonBytes(snapshot.team)
  for (const task of snapshot.tasks) {
    bytes += cachedObjectJsonBytes(task) + 1
  }
  for (const message of snapshot.messages) {
    bytes += cachedObjectJsonBytes(message) + 1
  }
  return bytes
}

/**
 * Bound the hydrated timeline returned over HTTP so a 200-frame archive with
 * large cumulative messages never forces a multi-tens-of-megabytes synchronous
 * JSON.stringify/JSON.parse round-trip. Always retains at least the latest
 * snapshot (and as many contiguous recent frames as fit inside maxBytes).
 */
export function boundHydratedWorkbenchSnapshots(
  snapshots: TeamWorkbenchSnapshot[],
  maxBytes: number,
): TeamWorkbenchSnapshot[] {
  if (snapshots.length <= 1) return snapshots
  const budget = Math.max(1024, maxBytes)
  const retainedReversed: TeamWorkbenchSnapshot[] = []
  let totalBytes = 0

  for (let index = snapshots.length - 1; index >= 0; index -= 1) {
    const snapshot = snapshots[index]!
    const snapshotBytes = estimateHydratedSnapshotBytes(snapshot)
    if (retainedReversed.length > 0 && totalBytes + snapshotBytes > budget) {
      break
    }
    retainedReversed.push(snapshot)
    totalBytes += snapshotBytes
  }

  return retainedReversed.length === snapshots.length
    ? snapshots
    : retainedReversed.reverse()
}
