import { create } from 'zustand'
import { teamsApi } from '../api/teams'
import { ApiError } from '../api/client'
import type { TeamTaskAnchor } from '../api/teams'
import type {
  TeamSummary,
  TeamDetail,
  TeamMember,
  TeamMemberActivity,
  TeamMemberAutoRetry,
  AgentColor,
  TeamWorkbenchSnapshot,
  TeamWorkbenchTimeline,
} from '../types/team'
import { AGENT_COLORS, teamMemberSessionId } from '../types/team'
import type {
  AgentTaskNotification,
  TeamMemberStatus,
  UIMessage,
} from '../types/chat'
import {
  useChatStore,
  extractVisibleTeammateMessages,
  mapHistoryMessagesToUiMessages,
  mergeReconstructedRunActivity,
  reconstructRunActivityFromTranscript,
  type PerSessionState,
} from './chatStore'
import { useTabStore } from './tabStore'
import { releaseWorkspaceSession } from '../lib/workspace/releaseSession'
import { isAntigravitySwarmTeamName } from '../lib/teamRunning'
import { useActivityPanelStore } from './activityPanelStore'
import type { MessageEntry } from '../types/session'
import type { RuntimeSelection } from '../types/runtime'
import { teamRuntimeScope, useTeamRuntimeControlStore } from './teamRuntimeControlStore'

const MEMBER_POLL_INTERVAL_MS = 1500
const MEMBER_TRANSCRIPT_MATCH_WINDOW_MS = 120_000
export const WORKBENCH_HISTORY_LIMIT = 200
export const WORKBENCH_TIMELINE_MAX_BYTES = 8 * 1024 * 1024
export const WORKBENCH_STORE_MAX_BYTES = 24 * 1024 * 1024
const TEAM_DISCOVERY_TTL_MS = 5_000
const ABSENT_WORKBENCH_TTL_MS = 60_000

const workbenchObjectBytes = new WeakMap<object, number>()

/** Generate a synthetic sessionId for team member tabs */
export const memberSessionId = teamMemberSessionId

/** Module-level timer for polling member transcript */
let memberPollTimer: ReturnType<typeof setInterval> | null = null
let polledMemberSessionId: string | null = null
const memberTranscriptCursors = new Map<string, {
  teamName: string
  agentId: string
  incarnationId?: string
  signature: string
  cursor: string
  afterOrdinal: number
}>()
const memberTranscriptEntries = new Map<string, MessageEntry[]>()
// A live tool update can replace a durable row while keeping its id.
const memberDurableTranscriptRows = new WeakSet<UIMessage>()
const memberTranscriptNotifications = new Map<string, AgentTaskNotification[]>()
const memberRefreshGenerations = new Map<string, number>()
const memberRefreshRequests = new Map<string, {
  storeGeneration: number
  lifecycleGeneration: number
  incarnationKey: string
  direction?: 'older'
  token: object
  promise: Promise<void>
}>()
const initialMemberSessionLoads = new Map<string, Promise<void>>()
const workbenchRefreshGenerations = new Map<string, number>()
const workbenchRefreshRequests = new Map<string, {
  storeGeneration: number
  lifecycleGeneration: number
  startClearSequence: number
  dirty: boolean
  promise: Promise<void>
}>()
type AwaitingMemberReply = {
  content: string
  sentAt: number
  baselineMessageKeys: Set<string>
  /**
   * The failure on record when the message went to a failed member (`null`
   * when it had no reason). The message answers that failure, which stays on
   * record until the runtime delivers the message, so only a different one
   * ends the wait.
   */
  failureAtSend?: string | null
}
const awaitingMemberReplies = new Map<string, AwaitingMemberReply[]>()
const teamLifecycleGenerations = new Map<string, number>()
const teamDiscoveryGenerations = new Map<string, number>()
const teamDiscoveryCompletedAt = new Map<string, number>()
const absentWorkbenchCheckedAt = new Map<string, number>()
const deletedTeamNames = new Set<string>()
const deletedTeamIncarnations = new Set<string>()
const deletedTeamLifecycles = new Map<string, {
  leadSessionId?: string
  incarnationId?: string
  createdAt?: number
  deletedAt: number
}>()
const teamRetryTimers = new Map<string, Array<ReturnType<typeof setTimeout>>>()
let teamStoreGeneration = 0
let sessionClearSequence = 0
const sessionClearedAtSequence = new Map<string, number>()

function clearTeamRetryTimers(teamName?: string) {
  const entries = teamName
    ? [[teamName, teamRetryTimers.get(teamName) ?? []] as const]
    : Array.from(teamRetryTimers.entries())
  for (const [name, timers] of entries) {
    timers.forEach(clearTimeout)
    teamRetryTimers.delete(name)
  }
}

function createMemberSessionState() {
  return {
    messages: [] as UIMessage[],
    chatState: 'idle' as const,
    connectionState: 'connected' as const,
    streamingText: '',
    streamingToolInput: '',
    activeToolUseId: null,
    activeToolName: null,
    activeThinkingId: null,
    pendingPermission: null,
    pendingComputerUsePermission: null,
    tokenUsage: { input_tokens: 0, output_tokens: 0 },
    streamingResponseChars: 0,
    elapsedSeconds: 0,
    statusVerb: '',
    slashCommands: [],
    agentTaskNotifications: {},
    backgroundAgentTasks: {},
    historyMutationEpoch: 0,
    agentStreamRevision: 0,
    elapsedTimer: null,
  }
}

function normalizeMemberStatus(status: string | undefined): TeamMember['status'] {
  // The watcher reports a failed member as `error`, the REST roster as `failed`.
  if (status === 'running' || status === 'idle' || status === 'completed' || status === 'error') {
    return status
  }
  return status === 'failed' ? 'error' : 'idle'
}

function normalizeMemberActivity(activity: unknown): TeamMemberActivity | undefined {
  return activity === 'active' ||
    activity === 'idle' ||
    activity === 'exited' ||
    activity === 'stopped' ||
    activity === 'unknown'
    ? activity
    : undefined
}

function normalizeMemberLastError(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function normalizeMemberAutoRetry(value: unknown): TeamMemberAutoRetry | undefined {
  if (!value || typeof value !== 'object') return undefined
  const { attempt, max, nextAt } = value as Record<string, unknown>
  return typeof attempt === 'number' && Number.isFinite(attempt) &&
    typeof max === 'number' && Number.isFinite(max) &&
    typeof nextAt === 'number' && Number.isFinite(nextAt)
    ? { attempt, max, nextAt }
    : undefined
}

function toTeamMember(raw: Record<string, unknown>): TeamMember {
  return {
    agentId: (raw.agentId as string) || '',
    name: raw.name as string | undefined,
    role:
      (raw.agentType as string) ||
      (raw.role as string) ||
      (raw.name as string) ||
      (raw.agentId as string) ||
      '',
    status: normalizeMemberStatus(raw.status as string | undefined),
    activity: normalizeMemberActivity(raw.activity),
    // The roster omits both once they clear, so a fresh read always replaces them.
    lastError: normalizeMemberLastError(raw.lastError),
    autoRetry: normalizeMemberAutoRetry(raw.autoRetry),
    currentTask: raw.currentTask as string | undefined,
    color: raw.color as AgentColor | undefined,
    sessionId: raw.sessionId as string | undefined,
    model: typeof raw.model === 'string' ? raw.model : undefined,
    providerId: raw.providerId === null || typeof raw.providerId === 'string' ? raw.providerId : undefined,
    providerName: typeof raw.providerName === 'string' ? raw.providerName : undefined,
    effortLevel: typeof raw.effortLevel === 'string' ? raw.effortLevel : undefined,
  }
}

function toTeamDetail(raw: Record<string, unknown>): TeamDetail {
  const rawMembers = Array.isArray(raw.members) ? raw.members : []
  return {
    name: typeof raw.name === 'string' ? raw.name : '',
    incarnationId: typeof raw.incarnationId === 'string' ? raw.incarnationId : undefined,
    leadAgentId: typeof raw.leadAgentId === 'string' ? raw.leadAgentId : undefined,
    leadSessionId: typeof raw.leadSessionId === 'string' ? raw.leadSessionId : undefined,
    members: rawMembers.map((member) => toTeamMember(member as Record<string, unknown>)),
    createdAt: raw.createdAt != null ? String(raw.createdAt) : undefined,
  }
}

export function teamIdentityKey(team: TeamDetail): string | undefined {
  if (team.incarnationId) return team.incarnationId
  if (!team.createdAt || !team.leadSessionId) return undefined
  return `legacy:${team.name}:${team.leadSessionId}:${team.createdAt}`
}

function memberSessionIdForTeam(team: TeamDetail, member: TeamMember): string {
  return memberSessionId(member.agentId, teamIdentityKey(team))
}

function memberColorsForTeam(team: TeamDetail): Map<string, AgentColor> {
  const colors = new Map<string, AgentColor>()
  team.members.forEach((member, index) => {
    colors.set(member.agentId, AGENT_COLORS[index % AGENT_COLORS.length]!)
  })
  return colors
}

function memberIncarnationKey(team: TeamDetail, member: TeamMember): string {
  return [
    teamIdentityKey(team) ?? team.name,
    member.agentId,
    member.sessionId ?? '',
  ].join('\u0000')
}

function memberMatchesIdentity(member: TeamMember, value: string): boolean {
  const normalized = value.trim().toLowerCase()
  if (!normalized) return false
  return [member.agentId, member.name, member.role]
    .filter((candidate): candidate is string => Boolean(candidate))
    .some((candidate) => {
      const comparable = candidate.trim().toLowerCase()
      return comparable === normalized || comparable.split('@')[0] === normalized.split('@')[0]
    })
}

function snapshotForTeamActivity(
  snapshots: TeamWorkbenchSnapshot[],
  teamName: string,
  startedAt: number,
): TeamWorkbenchSnapshot | undefined {
  const matchingIncarnation = snapshots
    .filter((snapshot) => snapshot.team.name === teamName)
    .map((snapshot) => ({
      snapshot,
      identity: teamIdentityKey(snapshot.team),
      createdAt: teamTimestamp(snapshot.team.createdAt, Number.NEGATIVE_INFINITY),
      deletedAt: snapshot.deletedAt
        ? teamTimestamp(snapshot.deletedAt, Number.POSITIVE_INFINITY)
        : Number.POSITIVE_INFINITY,
    }))
    .filter((candidate) => (
      candidate.createdAt <= startedAt && startedAt <= candidate.deletedAt
    ))
    .sort((left, right) => right.createdAt - left.createdAt)[0]
  if (!matchingIncarnation) return undefined
  return [...snapshots].reverse().find((snapshot) => (
    teamIdentityKey(snapshot.team) === matchingIncarnation.identity
  )) ?? matchingIncarnation.snapshot
}

function mergeTeamMemberStatuses(
  team: TeamDetail,
  incoming: TeamMemberStatus[],
): TeamDetail {
  if (incoming.length === 0) return team
  // A watcher event is a volatile status patch, not an authoritative roster.
  // In particular, never let an identity found in one cached view leak into a
  // different view that did not already know that exact agent id.
  const incomingById = new Map(incoming.map((member) => [member.agentId, member]))
  const members = team.members.map((existing, index): TeamMember => {
    const member = incomingById.get(existing.agentId)
    if (!member) return existing
    return {
      ...existing,
      role: member.role,
      status: normalizeMemberStatus(member.status),
      // The watcher omits whatever it could not determine from the roster
      // alone, so an absent field must not erase what a full team read knew.
      activity: normalizeMemberActivity(member.activity) ?? existing.activity,
      // The failure fields are always sent, as `null` once they clear; only a
      // server that predates them leaves them out.
      lastError: member.lastError === undefined
        ? existing.lastError
        : normalizeMemberLastError(member.lastError),
      autoRetry: member.autoRetry === undefined
        ? existing.autoRetry
        : normalizeMemberAutoRetry(member.autoRetry),
      currentTask: member.currentTask ?? existing.currentTask,
      color: existing.color ?? AGENT_COLORS[index % AGENT_COLORS.length]!,
    }
  })
  return { ...team, members }
}

function teamTimestamp(value: string | undefined, fallback = Date.now()): number {
  if (!value) return fallback
  const numeric = Number(value)
  if (Number.isFinite(numeric)) return numeric
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function teamMatchesLifecycle(
  team: TeamDetail,
  teamName: string,
  leadSessionId?: string,
  identity?: TeamLifecycleIdentity,
): boolean {
  if (team.name !== teamName) return false
  if (identity?.incarnationId) {
    return team.incarnationId === identity.incarnationId
  }
  if (identity?.createdAt !== undefined) {
    return teamTimestamp(team.createdAt, Number.NaN) === identity.createdAt && (
      !leadSessionId || team.leadSessionId === leadSessionId
    )
  }
  if (leadSessionId) return team.leadSessionId === leadSessionId
  return true
}

/**
 * Applies a member's new runtime to `team` only when it is the same incarnation
 * as `target`, so the patch never lands on a later team that reuses the name.
 */
function withMemberRuntime(
  team: TeamDetail,
  target: TeamDetail,
  agentId: string,
  runtime: Pick<TeamMember, 'model' | 'providerId' | 'providerName' | 'effortLevel'>,
): TeamDetail {
  if (team.name !== target.name || teamIdentityKey(team) !== teamIdentityKey(target)) return team
  if (!team.members.some((member) => member.agentId === agentId)) return team
  return {
    ...team,
    members: team.members.map((member) => (
      member.agentId === agentId ? { ...member, ...runtime } : member
    )),
  }
}

function teamIsDeleted(team: TeamDetail): boolean {
  return deletedTeamNames.has(team.name) || Boolean(
    team.incarnationId && deletedTeamIncarnations.has(team.incarnationId),
  )
}

export function teamTaskWindowsForSnapshot(
  snapshot: TeamWorkbenchSnapshot | undefined,
  activeStartedAt: number | undefined,
): Array<{ startedAt: number; endedAt?: number }> {
  const snapshotStartedAt = snapshot?.team.createdAt
    ? teamTimestamp(snapshot.team.createdAt, Number.NaN)
    : Number.NaN
  const startedAt = Number.isFinite(snapshotStartedAt) ? snapshotStartedAt : activeStartedAt
  if (startedAt === undefined) return []

  const snapshotEndedAt = snapshot?.deletedAt
    ? teamTimestamp(snapshot.deletedAt, Number.NaN)
    : Number.NaN
  return [{
    startedAt,
    ...(Number.isFinite(snapshotEndedAt) ? { endedAt: snapshotEndedAt } : {}),
  }]
}

function updateActiveTeamScope(
  teamNameBySession: Record<string, string | undefined>,
  activeTeamStartedAtBySession: Record<string, number | undefined>,
  sessionId: string,
  teamName?: string,
  startedAt?: number,
) {
  const nextNames = { ...teamNameBySession }
  const nextStartedAt = { ...activeTeamStartedAtBySession }
  if (teamName) {
    nextNames[sessionId] = teamName
    nextStartedAt[sessionId] = startedAt ?? Date.now()
  } else {
    delete nextNames[sessionId]
    delete nextStartedAt[sessionId]
  }
  return {
    teamNameBySession: nextNames,
    activeTeamStartedAtBySession: nextStartedAt,
  }
}

function estimateWorkbenchObjectBytes(value: object): number {
  const cached = workbenchObjectBytes.get(value)
  if (cached !== undefined) return cached
  let bytes = 64
  const pending: unknown[] = [value]
  const seen = new Set<object>()
  while (pending.length > 0) {
    const current = pending.pop()
    if (typeof current === 'string') {
      bytes += current.length * 2
    } else if (current && typeof current === 'object') {
      if (seen.has(current)) continue
      seen.add(current)
      bytes += 64
      if (Array.isArray(current)) {
        for (const item of current) pending.push(item)
      } else {
        for (const [key, child] of Object.entries(current)) {
          bytes += 32 + key.length * 2
          pending.push(child)
        }
      }
    } else {
      bytes += 8
    }
  }
  workbenchObjectBytes.set(value, bytes)
  return bytes
}

export function estimateWorkbenchSnapshotBytes(snapshot: TeamWorkbenchSnapshot): number {
  let bytes = 256 + estimateWorkbenchObjectBytes(snapshot.team)
  for (const task of snapshot.tasks) {
    bytes += estimateWorkbenchObjectBytes(task)
  }
  for (const message of snapshot.messages) {
    bytes += estimateWorkbenchObjectBytes(message)
  }
  return bytes
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

function sameWorkbenchMessage(
  left: TeamWorkbenchSnapshot['messages'][number],
  right: TeamWorkbenchSnapshot['messages'][number],
): boolean {
  return (
    left === right || (
      left.id === right.id &&
      left.from === right.from &&
      left.to === right.to &&
      left.kind === right.kind &&
      left.text === right.text &&
      left.timestamp === right.timestamp &&
      left.summary === right.summary &&
      left.color === right.color &&
      left.taskId === right.taskId &&
      left.protocolType === right.protocolType &&
      sameStringArray(left.recipients, right.recipients)
    )
  )
}

function sameWorkbenchTask(
  left: TeamWorkbenchSnapshot['tasks'][number],
  right: TeamWorkbenchSnapshot['tasks'][number],
): boolean {
  return (
    left === right || (
      left.id === right.id &&
      left.subject === right.subject &&
      left.description === right.description &&
      left.activeForm === right.activeForm &&
      left.owner === right.owner &&
      left.status === right.status &&
      left.taskListId === right.taskListId &&
      sameStringArray(left.blocks, right.blocks) &&
      sameStringArray(left.blockedBy, right.blockedBy) &&
      (
        left.metadata === right.metadata ||
        JSON.stringify(left.metadata) === JSON.stringify(right.metadata)
      )
    )
  )
}

function shareSnapshotPayloadReferences(
  snapshot: TeamWorkbenchSnapshot,
  previous: TeamWorkbenchSnapshot | undefined,
): TeamWorkbenchSnapshot {
  if (!previous) return snapshot
  const prevTasksById = new Map(previous.tasks.map((task) => [task.id, task]))
  let reusedAnyTask = false
  const tasks = snapshot.tasks.map((task) => {
    const existing = prevTasksById.get(task.id)
    if (existing && sameWorkbenchTask(existing, task)) {
      reusedAnyTask = true
      return existing
    }
    return task
  })

  const prevMessagesById = new Map(previous.messages.map((message) => [message.id, message]))
  let reusedAnyMessage = false
  const messages = snapshot.messages.map((message) => {
    const existing = prevMessagesById.get(message.id)
    if (existing && sameWorkbenchMessage(existing, message)) {
      reusedAnyMessage = true
      return existing
    }
    return message
  })

  if (!reusedAnyTask && !reusedAnyMessage) return snapshot
  return {
    ...snapshot,
    ...(reusedAnyTask ? { tasks } : {}),
    ...(reusedAnyMessage ? { messages } : {}),
  }
}

function deduplicateTimelineReferences(
  snapshots: TeamWorkbenchSnapshot[],
): TeamWorkbenchSnapshot[] {
  if (snapshots.length <= 1) return snapshots
  const result: TeamWorkbenchSnapshot[] = [snapshots[0]!]
  for (let index = 1; index < snapshots.length; index += 1) {
    result.push(shareSnapshotPayloadReferences(snapshots[index]!, result[index - 1]))
  }
  return result
}

export function boundWorkbenchSnapshots(
  snapshots: TeamWorkbenchSnapshot[],
  maxCount = WORKBENCH_HISTORY_LIMIT,
  maxBytes = WORKBENCH_TIMELINE_MAX_BYTES,
): TeamWorkbenchSnapshot[] {
  const countLimit = Math.max(1, maxCount)
  const trimmedByCount = snapshots.length > countLimit
    ? snapshots.slice(-countLimit)
    : snapshots
  if (trimmedByCount.length <= 1) return trimmedByCount

  const byteLimit = Math.max(1024, maxBytes)
  const retainedReversed: TeamWorkbenchSnapshot[] = []
  let totalBytes = 0
  for (let index = trimmedByCount.length - 1; index >= 0; index -= 1) {
    const snapshot = trimmedByCount[index]!
    const bytes = estimateWorkbenchSnapshotBytes(snapshot)
    if (retainedReversed.length > 0 && totalBytes + bytes > byteLimit) {
      break
    }
    retainedReversed.push(snapshot)
    totalBytes += bytes
  }
  return retainedReversed.length === trimmedByCount.length
    ? trimmedByCount
    : retainedReversed.reverse()
}

function estimateTimelineBytes(timeline: TeamWorkbenchTimeline | undefined): number {
  if (!timeline) return 0
  let total = 0
  for (const snapshot of timeline.snapshots) {
    total += estimateWorkbenchSnapshotBytes(snapshot)
  }
  return total
}

export function boundWorkbenchesBySession(
  workbenchesBySession: Record<string, TeamWorkbenchTimeline | undefined>,
  prioritySessionId?: string,
  maxTotalBytes = WORKBENCH_STORE_MAX_BYTES,
): Record<string, TeamWorkbenchTimeline | undefined> {
  const entries = Object.entries(workbenchesBySession)
  let totalBytes = 0
  const bytesBySession = new Map<string, number>()
  for (const [sessionId, timeline] of entries) {
    const bytes = estimateTimelineBytes(timeline)
    bytesBySession.set(sessionId, bytes)
    totalBytes += bytes
  }
  if (totalBytes <= maxTotalBytes) return workbenchesBySession

  const next: Record<string, TeamWorkbenchTimeline | undefined> = { ...workbenchesBySession }
  // Trim historical frames from non-priority sessions down to their latest
  // snapshot first so cards/member links stay intact while freeing memory.
  for (const [sessionId, timeline] of entries) {
    if (totalBytes <= maxTotalBytes) break
    if (sessionId === prioritySessionId || !timeline || timeline.snapshots.length <= 1) continue
    const latest = timeline.snapshots.at(-1)!
    const prevBytes = bytesBySession.get(sessionId) ?? 0
    const nextBytes = estimateWorkbenchSnapshotBytes(latest)
    next[sessionId] = { ...timeline, snapshots: [latest] }
    bytesBySession.set(sessionId, nextBytes)
    totalBytes -= Math.max(0, prevBytes - nextBytes)
  }

  if (totalBytes > maxTotalBytes && prioritySessionId) {
    const priorityTimeline = next[prioritySessionId]
    if (priorityTimeline && priorityTimeline.snapshots.length > 1) {
      const otherBytes = totalBytes - (bytesBySession.get(prioritySessionId) ?? 0)
      const remainingBudget = Math.max(1024, maxTotalBytes - otherBytes)
      const bounded = boundWorkbenchSnapshots(
        priorityTimeline.snapshots,
        WORKBENCH_HISTORY_LIMIT,
        Math.min(WORKBENCH_TIMELINE_MAX_BYTES, remainingBudget),
      )
      next[prioritySessionId] = { ...priorityTimeline, snapshots: bounded }
    }
  }

  return next
}

function appendWorkbenchSnapshot(
  timeline: TeamWorkbenchTimeline | undefined,
  snapshot: TeamWorkbenchSnapshot,
): TeamWorkbenchTimeline {
  const history = timeline?.snapshots ?? []
  const previous = history.at(-1)
  if (timeline && previous?.version === snapshot.version) {
    const { stoppedWorkerIds } = snapshot
    const changed = !sameStringArray(previous.stoppedWorkerIds ?? [], stoppedWorkerIds ?? [])
    return {
      ...timeline,
      snapshots: changed
        ? [...history.slice(0, -1), { ...previous, stoppedWorkerIds }]
        : history,
      source: 'live',
      loading: false,
      error: null,
    }
  }

  const deduped = shareSnapshotPayloadReferences(snapshot, previous)
  const snapshots = [...history, deduped]
  // Stopped workers are live process state, not part of the replay frame.
  if (previous?.stoppedWorkerIds) {
    const { stoppedWorkerIds: _, ...frame } = previous
    snapshots[snapshots.length - 2] = frame
  }
  return {
    teamName: snapshot.team.name,
    source: 'live',
    snapshots: boundWorkbenchSnapshots(snapshots),
    loading: false,
    error: null,
  }
}

function teamForMemberSession(
  state: Pick<TeamStore, 'activeTeam' | 'memberTeamBySession' | 'workbenchesBySession'>,
  sessionId: string,
): TeamDetail | null {
  const tab = useTabStore.getState().tabs.find((candidate) => candidate.sessionId === sessionId)
  const leadSessionId = tab?.teamLeadSessionId ?? tab?.sourceSessionId
  const tabTeam = leadSessionId
    ? state.workbenchesBySession[leadSessionId]?.snapshots.at(-1)?.team
    : undefined
  if (tabTeam?.members.some((member) => memberSessionIdForTeam(tabTeam, member) === sessionId)) {
    return tabTeam
  }

  const openedTeam = state.memberTeamBySession[sessionId]
  if (openedTeam?.members.some((member) => memberSessionIdForTeam(openedTeam, member) === sessionId)) {
    return openedTeam
  }

  for (const timeline of Object.values(state.workbenchesBySession)) {
    const team = timeline?.snapshots.at(-1)?.team
    if (team?.members.some((member) => memberSessionIdForTeam(team, member) === sessionId)) {
      return team
    }
  }

  return state.activeTeam?.members.some((member) => (
    memberSessionIdForTeam(state.activeTeam!, member) === sessionId
  ))
    ? state.activeTeam
    : null
}

/** A member transcript stays worth polling while its shared run desktop is active. */
function isMemberSessionWatched(memberTabId: string): boolean {
  return useTabStore.getState().activeTabId === memberTabId
}

// What the server delivers to a member's CLI as a command rather than a message.
const MEMBER_COMMAND_SEND = /^\/[a-z0-9][\w:.-]*(?:\s|$)/i

function isMemberCommandSend(content: string): boolean {
  return MEMBER_COMMAND_SEND.test(content.trim())
}

function isPendingMemberMessage(message: UIMessage): message is Extract<UIMessage, { type: 'user_text' }> & { pending: true } {
  return message.type === 'user_text' && message.pending === true
}

type MemberUserEcho = {
  content: string
  timestamp: number
  mailbox: boolean
  key: string
}

/** One mailbox prompt may contain several user sends mixed with peer traffic. */
function memberUserEchoes(message: UIMessage): MemberUserEcho[] {
  if (message.type !== 'user_text') return []
  const key = memberMessageKey(message)
  const envelopes = message.modelContent
    ? extractVisibleTeammateMessages(message.modelContent)
    : []
  if (envelopes.length > 0) {
    return envelopes.flatMap((envelope, index) => envelope.from === 'user' ? [{
      content: envelope.content,
      timestamp: message.timestamp,
      mailbox: true,
      key: `${key}:mailbox:${index}`,
    }] : [])
  }
  if (message.teammateFrom && message.teammateFrom !== 'user') return []
  return [{
    content: message.content,
    timestamp: message.timestamp,
    mailbox: message.teammateFrom === 'user',
    key,
  }]
}

/**
 * Mailbox echoes can arrive minutes later, but cannot predate their send.
 * Direct-persisted rows keep the existing near-send timestamp window.
 */
function echoMatchesSend(echo: MemberUserEcho, content: string, sentAt: number): boolean {
  return echo.content === content && (echo.mailbox
    ? echo.timestamp >= sentAt
    : Math.abs(echo.timestamp - sentAt) <= MEMBER_TRANSCRIPT_MATCH_WINDOW_MS)
}

function pendingMessagesWithoutTranscriptEcho(
  pendingMessages: Array<Extract<UIMessage, { type: 'user_text' }> & { pending: true }>,
  transcriptMessages: UIMessage[],
): UIMessage[] {
  const availableEchoes = transcriptMessages
    .filter(message => !isPendingMemberMessage(message))
    .flatMap(memberUserEchoes)
  return pendingMessages.filter((pendingMessage) => {
    const matchIndex = availableEchoes.findIndex(echo => (
      echoMatchesSend(echo, pendingMessage.content, pendingMessage.timestamp)
    ))
    if (matchIndex < 0) return true
    availableEchoes.splice(matchIndex, 1)
    return false
  })
}

export function mergeMemberTranscriptMessages(
  existingMessages: UIMessage[],
  transcriptMessages: UIMessage[],
  older = false,
): UIMessage[] {
  const existingDurableIds = new Set(
    existingMessages.filter(message => !isPendingMemberMessage(message)).map(message => message.id),
  )
  const seenIds = new Set<string>()
  const durableMessages = transcriptMessages.filter((message) => {
    if (seenIds.has(message.id)) return false
    seenIds.add(message.id)
    return true
  })
  const pending = existingMessages.filter(isPendingMemberMessage)
  const pendingMessages = older ? pending : pendingMessagesWithoutTranscriptEcho(
    pending,
    // Replaying a full transcript must not spend an already seen echo again
    // on a later identical send (or on the second of two queued sends).
    durableMessages.filter(message => !existingDurableIds.has(message.id)),
  )

  return pendingMessages.length > 0
    ? [...durableMessages, ...pendingMessages]
    : durableMessages
}

export function mergeMemberTranscriptDelta(
  existingMessages: UIMessage[],
  deltaMessages: UIMessage[],
): UIMessage[] {
  const durableMessages = existingMessages.filter(message => !isPendingMemberMessage(message))
  const existingIds = new Set(durableMessages.map(message => message.id))
  const appended = deltaMessages.filter((message) => {
    if (existingIds.has(message.id)) return false
    existingIds.add(message.id)
    return true
  })
  const pendingMessages = pendingMessagesWithoutTranscriptEcho(
    existingMessages.filter(isPendingMemberMessage),
    appended,
  )
  return [...durableMessages, ...appended, ...pendingMessages]
}

function latestWorkbenchSnapshotForTeam(
  workbenchesBySession: Record<string, TeamWorkbenchTimeline | undefined>,
  team: TeamDetail,
): TeamWorkbenchSnapshot | undefined {
  const leadTimeline = team.leadSessionId
    ? workbenchesBySession[team.leadSessionId]
    : undefined
  const identity = teamIdentityKey(team)
  const matchesTeam = (snapshot: TeamWorkbenchSnapshot | undefined) => Boolean(
    snapshot &&
    snapshot.team.name === team.name &&
    snapshot.team.leadSessionId === team.leadSessionId &&
    teamIdentityKey(snapshot.team) === identity,
  )
  if (matchesTeam(leadTimeline?.snapshots.at(-1))) {
    return leadTimeline!.snapshots.at(-1)
  }
  return Object.values(workbenchesBySession)
    .find((timeline) => matchesTeam(timeline?.snapshots.at(-1)))
    ?.snapshots.at(-1)
}

/**
 * Whether the member's own run is still producing output, which is what decides
 * if its conversation shows a busy indicator. Owning an `in_progress` task used
 * to stand in for this and kept a teammate marked busy for as long as its
 * umbrella task stayed open.
 *
 * This needs positive evidence, unlike the workbench figure: an unresolved
 * activity would leave a spinner running forever, and a member that really is
 * mid-turn still reads as busy through its unsettled replies.
 *
 * A failed member is not excluded: a member whose failure is still on record
 * while it is active is already working on the message that answers it.
 */
function memberIsWorking(
  member: TeamMember,
  snapshot: TeamWorkbenchSnapshot | undefined,
): boolean {
  if (member.status === 'completed' || snapshot?.deletedAt) {
    return false
  }
  return member.activity === 'active'
}

/**
 * Anchors are append-only records of a task transition, so a repeated cursor
 * page must not duplicate them. Identity is the transition itself.
 */
function mergeTaskAnchors(
  existing: TeamTaskAnchor[],
  incoming: TeamTaskAnchor[],
): TeamTaskAnchor[] {
  const key = (anchor: TeamTaskAnchor) =>
    `${anchor.messageId}\u0000${anchor.taskId}\u0000${anchor.status}`
  const byTransition = new Map(existing.map((anchor) => [key(anchor), anchor]))
  for (const anchor of incoming) byTransition.set(key(anchor), anchor)
  return [...byTransition.values()]
}

function memberMessageKey(message: UIMessage): string {
  const transcriptMessageId = 'transcriptMessageId' in message
    ? message.transcriptMessageId
    : undefined
  return `${message.type}:${transcriptMessageId ?? message.id}`
}

function isMemberTurnMessage(message: UIMessage): boolean {
  return message.type === 'user_text' ||
    message.type === 'assistant_text' ||
    message.type === 'thinking' ||
    message.type === 'tool_use' ||
    message.type === 'tool_result' ||
    message.type === 'permission_request' ||
    message.type === 'error'
}

export function memberReplySettlement(
  messages: UIMessage[],
  awaiting: AwaitingMemberReply,
): { settled: boolean; promptKey?: string } {
  let promptIndex = -1
  let promptKey: string | undefined
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!
    if (isPendingMemberMessage(message) || awaiting.baselineMessageKeys.has(memberMessageKey(message))) continue
    const echo = memberUserEchoes(message).find(candidate => (
      !awaiting.baselineMessageKeys.has(candidate.key) &&
      echoMatchesSend(candidate, awaiting.content, awaiting.sentAt)
    ))
    if (echo) {
      promptIndex = index
      promptKey = echo.key
      break
    }
  }
  if (promptIndex < 0) return { settled: false }

  let turnEnd = messages.length
  // All envelopes in one durable prompt share its reply. Only another row
  // starts a new turn; individual occurrences still settle distinct sends.
  const nextPromptOffset = messages.slice(promptIndex + 1).findIndex(message => (
    memberUserEchoes(message).length > 0
  ))
  if (nextPromptOffset >= 0) {
    turnEnd = promptIndex + 1 + nextPromptOffset
  }
  const turnMessages = messages
    .slice(promptIndex + 1, turnEnd)
    .filter(isMemberTurnMessage)
  const lastMessage = turnMessages.at(-1)
  return {
    settled: lastMessage?.type === 'assistant_text' || lastMessage?.type === 'error',
    promptKey,
  }
}

function removeAwaitingMemberReply(sessionId: string, reply: AwaitingMemberReply) {
  const remainingReplies = (awaitingMemberReplies.get(sessionId) ?? [])
    .filter((candidate) => candidate !== reply)
  if (remainingReplies.length > 0) awaitingMemberReplies.set(sessionId, remainingReplies)
  else awaitingMemberReplies.delete(sessionId)
}

function mergeTranscriptEntries(
  existingEntries: MessageEntry[],
  incomingEntries: MessageEntry[],
  prepend = false,
): MessageEntry[] {
  const seenIds = new Set(existingEntries.map(entry => entry.id))
  const unseen = incomingEntries.filter((entry) => {
    if (seenIds.has(entry.id)) return false
    seenIds.add(entry.id)
    return true
  })
  return prepend ? [...unseen, ...existingEntries] : [...existingEntries, ...unseen]
}

function mergeTranscriptNotifications(
  existing: AgentTaskNotification[],
  incoming: AgentTaskNotification[],
): AgentTaskNotification[] {
  const merged = new Map(existing.map((notification) => [notification.toolUseId, notification]))
  for (const notification of incoming) {
    merged.set(notification.toolUseId, notification)
  }
  return [...merged.values()]
}

type MemberToolMessage = Extract<UIMessage, { type: 'tool_use' | 'tool_result' }>

function memberToolIdentity(message: MemberToolMessage): string {
  const identity = message.originalToolUseId ?? message.toolUseId
  return identity.includes('/') ? identity.slice(identity.lastIndexOf('/') + 1) : identity
}

function memberMessageTimesOverlap(left: UIMessage, right: UIMessage): boolean {
  return Math.abs(left.timestamp - right.timestamp) <= MEMBER_TRANSCRIPT_MATCH_WINDOW_MS
}

function sameSerializableValue(left: unknown, right: unknown): boolean {
  if (left === right) return true
  try {
    const stableStringify = (value: unknown) => JSON.stringify(value, (_key, nested) => {
      if (!nested || typeof nested !== 'object' || Array.isArray(nested)) return nested
      return Object.fromEntries(
        Object.entries(nested).sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey)),
      )
    })
    return stableStringify(left) === stableStringify(right)
  } catch {
    return false
  }
}

function isExactMemberMessageMatch(durable: UIMessage, live: UIMessage): boolean {
  if (durable.type !== live.type) return false
  if (durable.id === live.id) return true

  if (
    (durable.type === 'user_text' || durable.type === 'assistant_text') &&
    (live.type === 'user_text' || live.type === 'assistant_text') &&
    durable.transcriptMessageId &&
    durable.transcriptMessageId === live.transcriptMessageId
  ) {
    return true
  }
  if (
    (durable.type === 'tool_use' || durable.type === 'tool_result') &&
    (live.type === 'tool_use' || live.type === 'tool_result')
  ) {
    return durable.toolUseId === live.toolUseId
  }
  if (durable.type === 'permission_request' && live.type === 'permission_request') {
    return durable.requestId === live.requestId
  }
  if (durable.type === 'background_task' && live.type === 'background_task') {
    return durable.task.taskId === live.task.taskId
  }
  return false
}

function isSemanticMemberMessageMatch(durable: UIMessage, live: UIMessage): boolean {
  if (durable.type !== live.type || !memberMessageTimesOverlap(durable, live)) return false

  if (durable.type === 'user_text' && live.type === 'user_text') {
    if (
      durable.transcriptMessageId &&
      live.transcriptMessageId &&
      durable.transcriptMessageId !== live.transcriptMessageId
    ) return false
    return durable.content.trim() === live.content.trim() &&
      durable.teammateFrom === live.teammateFrom
  }
  if (durable.type === 'assistant_text' && live.type === 'assistant_text') {
    if (
      durable.transcriptMessageId &&
      live.transcriptMessageId &&
      durable.transcriptMessageId !== live.transcriptMessageId
    ) return false
    return durable.content.trim() === live.content.trim()
  }
  if (durable.type === 'thinking' && live.type === 'thinking') {
    return durable.content === live.content
  }
  if (durable.type === 'tool_use' && live.type === 'tool_use') {
    return memberToolIdentity(durable) === memberToolIdentity(live) &&
      durable.toolName === live.toolName &&
      (live.isPending === true || sameSerializableValue(durable.input, live.input))
  }
  if (durable.type === 'tool_result' && live.type === 'tool_result') {
    return memberToolIdentity(durable) === memberToolIdentity(live) &&
      sameSerializableValue(durable.content, live.content)
  }
  return false
}

function mergeDurableMemberMessage(durable: UIMessage, live: UIMessage): UIMessage {
  if (durable.type === 'user_text' && live.type === 'user_text') {
    // A durable echo settles an optimistic direct message. Do not copy the
    // live `pending` flag back over the authoritative transcript entry.
    return durable
  }
  if (durable.type === 'assistant_text' && live.type === 'assistant_text') {
    return {
      ...durable,
      ...live,
      transcriptMessageId: durable.transcriptMessageId ?? live.transcriptMessageId,
    }
  }
  if (durable.type === 'tool_use' && live.type === 'tool_use') {
    // Keep the live id and pending/partial state so the next stream event still
    // upserts this exact row; the terminal transcript read canonicalizes it.
    return { ...durable, ...live }
  }
  if (durable.type === 'tool_result' && live.type === 'tool_result') {
    const durationMs = durable.durationMs ?? live.durationMs
    return { ...durable, ...live, ...(durationMs !== undefined ? { durationMs } : {}) }
  }
  if (durable.type === 'thinking' && live.type === 'thinking') return live
  return durable
}

/**
 * A member transcript request can lose a race to the member's live stream.
 * Durable history remains the ordered base, while live-only output is appended
 * and matching live rows retain their in-progress rendering state.
 */
function mergeDurableMemberTranscriptWithLive(
  durableMessages: UIMessage[],
  liveMessages: UIMessage[],
): UIMessage[] {
  const matches = new Map<number, number>()
  const claimedLive = new Set<number>()

  for (const [durableIndex, durable] of durableMessages.entries()) {
    const liveIndex = liveMessages.findIndex((live, index) => (
      !claimedLive.has(index) && isExactMemberMessageMatch(durable, live)
    ))
    if (liveIndex < 0) continue
    matches.set(durableIndex, liveIndex)
    claimedLive.add(liveIndex)
  }

  // Fuzzy identities (notably fragment-scoped tool ids) can repeat across
  // teammate resumes. Match newest-first and choose the nearest timestamp so a
  // current live call does not attach to an older durable occurrence.
  for (let durableIndex = durableMessages.length - 1; durableIndex >= 0; durableIndex -= 1) {
    if (matches.has(durableIndex)) continue
    const durable = durableMessages[durableIndex]!
    let nearestLiveIndex = -1
    let nearestDistance = Number.POSITIVE_INFINITY
    for (const [liveIndex, live] of liveMessages.entries()) {
      if (claimedLive.has(liveIndex) || !isSemanticMemberMessageMatch(durable, live)) continue
      const distance = Math.abs(durable.timestamp - live.timestamp)
      if (distance < nearestDistance) {
        nearestDistance = distance
        nearestLiveIndex = liveIndex
      }
    }
    if (nearestLiveIndex < 0) continue
    matches.set(durableIndex, nearestLiveIndex)
    claimedLive.add(nearestLiveIndex)
  }

  const merged = durableMessages.map((durable, durableIndex) => {
    const liveIndex = matches.get(durableIndex)
    return liveIndex === undefined
      ? durable
      : mergeDurableMemberMessage(durable, liveMessages[liveIndex]!)
  })
  for (const [liveIndex, live] of liveMessages.entries()) {
    if (!claimedLive.has(liveIndex)) merged.push(live)
  }
  return merged
}

function removePersistedMemberStreamingText(
  durableMessages: UIMessage[],
  streamingText: string,
): string {
  if (!streamingText) return streamingText
  const latestDurableText = durableMessages.findLast(
    (message): message is Extract<UIMessage, { type: 'assistant_text' }> => (
      message.type === 'assistant_text'
    ),
  )?.content
  if (!latestDurableText) return streamingText

  if (latestDurableText.endsWith(streamingText)) return ''
  if (streamingText.startsWith(latestDurableText)) {
    return streamingText.slice(latestDurableText.length)
  }
  return streamingText
}

function syncMemberSessionMessages(
  sessionId: string,
  member: TeamMember,
  snapshot: TeamWorkbenchSnapshot | undefined,
  messages: UIMessage[],
  activity?: ReturnType<typeof reconstructRunActivityFromTranscript>,
  requestedMutationEpoch?: number,
  requestedTaskUpdatedAt?: Map<string, number>,
  requestedStreamRevision?: number,
  historyUpdate?: Pick<PerSessionState, 'historyPage' | 'historyWindowed' | 'historyPageLoading' | 'historyError'>,
  transcriptReset = false,
) {
  const isTerminal = member.status === 'completed' || Boolean(snapshot?.deletedAt)
  const failure = member.status === 'error' ? member.lastError ?? null : undefined
  const awaitingReplies = awaitingMemberReplies.get(sessionId) ?? []
  const unsettledReplies: AwaitingMemberReply[] = []
  if (!isTerminal) {
    awaitingReplies.forEach((reply, index) => {
      const settlement = memberReplySettlement(messages, reply)
      if (settlement.promptKey) {
        for (let laterIndex = index + 1; laterIndex < awaitingReplies.length; laterIndex += 1) {
          awaitingReplies[laterIndex]!.baselineMessageKeys.add(settlement.promptKey)
        }
      }
      // A failure recorded after the message went out ends the wait: the turn
      // that would have answered it is over.
      const failedSince = failure !== undefined && failure !== reply.failureAtSend
      // A command runs in the member's own CLI and often answers with no reply
      // at all (/compact records only its summary). Once the transcript shows
      // it ran, the member's own activity says whether it is still busy.
      const commandRan = settlement.promptKey !== undefined && isMemberCommandSend(reply.content)
      if (!settlement.settled && !commandRan && !failedSince) unsettledReplies.push(reply)
    })
  }
  if (unsettledReplies.length === 0) {
    awaitingMemberReplies.delete(sessionId)
  } else if (unsettledReplies.length !== awaitingReplies.length) {
    awaitingMemberReplies.set(sessionId, unsettledReplies)
  }
  const isActive = memberIsWorking(member, snapshot) || unsettledReplies.length > 0
  useChatStore.getState().applyBoundedUpdate((state) => {
    const existing = state.sessions[sessionId]
    const nextState = existing ?? createMemberSessionState()
    const currentStreamRevision = nextState.agentStreamRevision ?? 0
    const preserveLiveConversation = currentStreamRevision > 0 && (
      nextState.chatState !== 'idle' ||
      (
        requestedStreamRevision !== undefined &&
        currentStreamRevision !== requestedStreamRevision
      )
    )
    const streamingText = preserveLiveConversation
      ? removePersistedMemberStreamingText(messages, nextState.streamingText)
      : ''
    const mutationEpochChanged = requestedMutationEpoch !== undefined &&
      (nextState.historyMutationEpoch ?? 0) !== requestedMutationEpoch
    const mergeLiveRows = messages !== nextState.messages && (
      preserveLiveConversation || (transcriptReset && mutationEpochChanged)
    )
    const taskFreshnessChanged = existing && Object.values(
      existing.backgroundAgentTasks ?? {},
    ).some((task) => {
        const requestedAt = requestedTaskUpdatedAt?.get(task.taskId) ?? (
          task.toolUseId ? requestedTaskUpdatedAt?.get(task.toolUseId) : undefined
        )
        return requestedAt === undefined || task.updatedAt > requestedAt
      })
    const preferCurrentActivity = Boolean(mutationEpochChanged || taskFreshnessChanged)
    const mergedActivity = activity && preferCurrentActivity
      ? mergeReconstructedRunActivity(
          {
            agentTaskNotifications: existing?.agentTaskNotifications ?? {},
            backgroundAgentTasks: existing?.backgroundAgentTasks ?? {},
          },
          activity,
          { preferCurrent: true },
        )
      : activity
    if (mergedActivity && preferCurrentActivity) {
      const notifications = { ...mergedActivity.agentTaskNotifications }
      for (const [toolUseId, notification] of Object.entries(notifications)) {
        if (existing?.agentTaskNotifications[toolUseId]) continue
        const runningTask = Object.values(mergedActivity.backgroundAgentTasks).find((task) => (
          task.status === 'running' &&
          (task.toolUseId === toolUseId || task.taskId === notification.taskId)
        ))
        const notificationAt = notification.timestamp
          ? Date.parse(notification.timestamp)
          : Number.NaN
        if (
          runningTask &&
          (!Number.isFinite(notificationAt) || notificationAt < runningTask.startedAt)
        ) {
          delete notifications[toolUseId]
        }
      }
      mergedActivity.agentTaskNotifications = notifications
    }
    return {
      sessions: {
        ...state.sessions,
        [sessionId]: {
          ...nextState,
          ...historyUpdate,
          messages: mergeLiveRows
            ? mergeDurableMemberTranscriptWithLive(messages, nextState.messages.filter(message => (
                !memberDurableTranscriptRows.has(message) && !isPendingMemberMessage(message)
              )))
            : messages,
          ...(activity ? {
            agentTaskNotifications: mergedActivity!.agentTaskNotifications,
            backgroundAgentTasks: mergedActivity!.backgroundAgentTasks,
          } : {}),
          connectionState: 'connected',
          chatState: preserveLiveConversation
            ? nextState.chatState
            : isActive
              ? 'thinking'
              : 'idle',
          ...(preserveLiveConversation ? { streamingText } : {}),
          ...(!preserveLiveConversation ? {
            agentStreamRevision: 0,
            streamingText: '',
            streamingToolInput: '',
            activeToolUseId: null,
            activeToolName: null,
            activeThinkingId: null,
          } : {}),
        },
      },
    }
  })
}

function syncTeamMemberSessions(
  team: TeamDetail,
  snapshot: TeamWorkbenchSnapshot | undefined,
) {
  const sessions = useChatStore.getState().sessions
  for (const member of team.members) {
    const sessionId = memberSessionIdForTeam(team, member)
    const session = sessions[sessionId]
    if (!session) continue
    syncMemberSessionMessages(sessionId, member, snapshot, session.messages)
  }
}

function clearMemberSessionState(sessionIds: Iterable<string>): void {
  const ids = new Set(sessionIds)
  if (ids.size === 0) return
  for (const sessionId of ids) {
    memberTranscriptCursors.delete(sessionId)
    memberTranscriptEntries.delete(sessionId)
    memberTranscriptNotifications.delete(sessionId)
    memberRefreshRequests.delete(sessionId)
    memberRefreshGenerations.set(
      sessionId,
      (memberRefreshGenerations.get(sessionId) ?? 0) + 1,
    )
    initialMemberSessionLoads.delete(sessionId)
    awaitingMemberReplies.delete(sessionId)
  }
  useChatStore.getState().applyBoundedUpdate((state) => {
    const sessions = { ...state.sessions }
    for (const sessionId of ids) delete sessions[sessionId]
    return { sessions }
  })
  useActivityPanelStore.setState((state) => {
    const selectedSectionBySession = { ...state.selectedSectionBySession }
    const dismissedBackgroundTaskKeysBySession = {
      ...state.dismissedBackgroundTaskKeysBySession,
    }
    for (const sessionId of ids) {
      delete selectedSectionBySession[sessionId]
      delete dismissedBackgroundTaskKeysBySession[sessionId]
    }
    return {
      openSessionId: state.openSessionId && ids.has(state.openSessionId)
        ? null
        : state.openSessionId,
      selectedSectionBySession,
      dismissedBackgroundTaskKeysBySession,
    }
  })
}

export type TeamLifecycleIdentity = {
  incarnationId?: string
  createdAt?: number
}

type TeamStore = {
  teams: TeamSummary[]
  activeTeam: TeamDetail | null
  memberColors: Map<string, AgentColor>
  error: string | null
  workbenchesBySession: Record<string, TeamWorkbenchTimeline | undefined>
  workbenchHistoryIndexBySession: Record<string, number | null | undefined>
  teamNameBySession: Record<string, string | undefined>
  activeTeamStartedAtBySession: Record<string, number | undefined>
  memberResumeRevisionBySession: Record<string, number | undefined>
  pendingMemberResumeSendsBySession: Record<string, number | undefined>
  memberTeamBySession: Record<string, TeamDetail | undefined>
  memberSnapshotBySession: Record<string, TeamWorkbenchSnapshot | undefined>
  memberOwnerAgentIdsBySession: Record<string, string[] | undefined>
  /** Task boundaries inside each member conversation, keyed by member session. */
  memberTaskAnchorsBySession: Record<string, TeamTaskAnchor[] | undefined>

  fetchTeams: () => Promise<void>
  fetchTeamDetail: (name: string) => Promise<void>
  fetchTeamForSession: (sessionId: string, options?: { force?: boolean }) => Promise<void>
  fetchWorkbench: (teamName: string) => Promise<void>
  setWorkbenchHistoryIndex: (sessionId: string, index: number | null) => void
  getTeamByMemberSessionId: (sessionId: string) => TeamDetail | null
  getMemberBySessionId: (sessionId: string) => TeamMember | null
  refreshMemberSession: (sessionId: string, direction?: 'older') => Promise<void>
  ensureMemberSession: (sessionId: string) => Promise<void>
  openMemberFromActivity: (
    leadSessionId: string,
    teamName: string,
    memberName: string,
    startedAt: number,
  ) => Promise<boolean>
  openMemberSession: (
    member: TeamMember,
    team?: TeamDetail,
    snapshot?: TeamWorkbenchSnapshot,
  ) => void
  sendMessageToMember: (sessionId: string, content: string) => Promise<void>
  /** Switches a member's model through the team runtime; rejects with the server's error. */
  updateMemberRuntime: (sessionId: string, selection: RuntimeSelection) => Promise<void>
  startMemberPolling: (sessionId: string, force?: boolean) => void
  stopMemberPolling: () => void
  clearSessionState: (sessionId: string, options?: { closeCompanionTabs?: boolean }) => void
  clearTeam: () => void

  // WebSocket handlers
  handleTeamCreated: (
    teamName: string,
    leadSessionId: string,
    identity?: TeamLifecycleIdentity,
  ) => void
  handleTeamUpdate: (
    teamName: string,
    members: TeamMemberStatus[],
    identity?: TeamLifecycleIdentity,
  ) => void
  handleTeamWorkbenchUpdated: (
    teamName: string,
    identity?: TeamLifecycleIdentity,
  ) => void
  handleTeamDeleted: (
    teamName: string,
    leadSessionId?: string,
    identity?: TeamLifecycleIdentity,
  ) => void
}

export const useTeamStore = create<TeamStore>((set, get) => ({
  teams: [],
  activeTeam: null,
  memberColors: new Map(),
  error: null,
  workbenchesBySession: {},
  workbenchHistoryIndexBySession: {},
  teamNameBySession: {},
  activeTeamStartedAtBySession: {},
  memberResumeRevisionBySession: {},
  pendingMemberResumeSendsBySession: {},
  memberTeamBySession: {},
  memberSnapshotBySession: {},
  memberOwnerAgentIdsBySession: {},
  memberTaskAnchorsBySession: {},

  fetchTeams: async () => {
    const storeGeneration = teamStoreGeneration
    set({ error: null })
    try {
      const { teams } = await teamsApi.list()
      if (teamStoreGeneration !== storeGeneration) return
      set({ teams })
    } catch (err) {
      if (teamStoreGeneration !== storeGeneration) return
      set({ error: err instanceof Error ? err.message : String(err) })
    }
  },

  fetchTeamDetail: async (name: string) => {
    if (deletedTeamNames.has(name)) return
    const storeGeneration = teamStoreGeneration
    const lifecycleGeneration = teamLifecycleGenerations.get(name) ?? 0
    const startClearSequence = sessionClearSequence
    set({ error: null })
    try {
      const raw = await teamsApi.get(name) as Record<string, unknown>
      const detail = toTeamDetail(raw)
      const leadCleared = Boolean(
        detail.leadSessionId &&
        (sessionClearedAtSequence.get(detail.leadSessionId) ?? 0) > startClearSequence,
      )
      if (
        deletedTeamNames.has(name) ||
        teamIsDeleted(detail) ||
        leadCleared ||
        teamStoreGeneration !== storeGeneration ||
        (teamLifecycleGenerations.get(name) ?? 0) !== lifecycleGeneration
      ) return
      set((state) => ({
        activeTeam: detail,
        memberColors: memberColorsForTeam(detail),
        ...(detail.leadSessionId ? {
          ...updateActiveTeamScope(
            state.teamNameBySession,
            state.activeTeamStartedAtBySession,
            detail.leadSessionId,
            detail.name,
            teamTimestamp(detail.createdAt),
          ),
        } : {}),
      }))
      syncTeamMemberSessions(
        detail,
        latestWorkbenchSnapshotForTeam(get().workbenchesBySession, detail),
      )
    } catch (err) {
      if (
        deletedTeamNames.has(name) ||
        teamStoreGeneration !== storeGeneration ||
        (teamLifecycleGenerations.get(name) ?? 0) !== lifecycleGeneration
      ) return
      set({ error: err instanceof Error ? err.message : String(err) })
    }
  },

  fetchTeamForSession: async (sessionId, options) => {
    const absentAt = absentWorkbenchCheckedAt.get(sessionId)
    // Re-entering an ordinary session should not repeat a confirmed missing
    // lookup. Reconnect forces a fresh read; expiry also recovers missed events.
    if (!options?.force && absentAt !== undefined && Date.now() - absentAt < ABSENT_WORKBENCH_TTL_MS) return
    absentWorkbenchCheckedAt.delete(sessionId)
    const known = get().workbenchesBySession[sessionId]
    if (known?.snapshots.length) {
      const latest = known.snapshots.at(-1)!
      set((state) => updateActiveTeamScope(
        state.teamNameBySession,
        state.activeTeamStartedAtBySession,
        sessionId,
        latest.deletedAt ? undefined : known.teamName,
        teamTimestamp(latest.team.createdAt),
      ))
      const lastDurableDiscovery = teamDiscoveryCompletedAt.get(sessionId) ?? 0
      if (
        !options?.force &&
        !latest.deletedAt &&
        Date.now() - lastDurableDiscovery < TEAM_DISCOVERY_TTL_MS
      ) return
    }

    const storeGeneration = teamStoreGeneration
    const discoveryGeneration = (teamDiscoveryGenerations.get(sessionId) ?? 0) + 1
    teamDiscoveryGenerations.set(sessionId, discoveryGeneration)
    try {
      const timeline = await teamsApi.getWorkbenchForSession(sessionId)
      if (
        teamStoreGeneration !== storeGeneration ||
        teamDiscoveryGenerations.get(sessionId) !== discoveryGeneration
      ) return
      const snapshots = boundWorkbenchSnapshots(
        deduplicateTimelineReferences(
          timeline.snapshots.slice(-WORKBENCH_HISTORY_LIMIT).map((snapshot) => {
            const team = toTeamDetail(snapshot.team as unknown as Record<string, unknown>)
            if (!team.incarnationId && timeline.incarnationId) {
              team.incarnationId = timeline.incarnationId
            }
            return { ...snapshot, team }
          }),
        ),
      )
      const latest = snapshots.at(-1)
      if (!latest) return
      const detail = latest.team
      const previousTeam = known?.snapshots.at(-1)?.team
      let obsoleteMemberSessionIds: string[] = []
      if (
        previousTeam &&
        teamIdentityKey(previousTeam) !== teamIdentityKey(detail)
      ) {
        obsoleteMemberSessionIds = previousTeam.members.map((member) => (
          memberSessionIdForTeam(previousTeam, member)
        ))
      }
      const deletedLifecycle = deletedTeamLifecycles.get(timeline.teamName)
      const discoveredCreatedAt = detail.createdAt
        ? teamTimestamp(detail.createdAt, Number.NaN)
        : Number.NaN
      const isNewIncarnation = Boolean(
        deletedLifecycle && (
          (
            detail.incarnationId &&
            deletedLifecycle.incarnationId &&
            detail.incarnationId !== deletedLifecycle.incarnationId
          ) ||
          (
            detail.leadSessionId &&
            deletedLifecycle.leadSessionId &&
            detail.leadSessionId !== deletedLifecycle.leadSessionId
          ) ||
          (
            Number.isFinite(discoveredCreatedAt) &&
            discoveredCreatedAt > deletedLifecycle.deletedAt
          )
        ),
      )
      if (
        teamIsDeleted(detail) &&
        !latest.deletedAt &&
        !isNewIncarnation
      ) return
      if (isNewIncarnation) {
        deletedTeamNames.delete(timeline.teamName)
        deletedTeamLifecycles.delete(timeline.teamName)
        teamLifecycleGenerations.set(
          timeline.teamName,
          (teamLifecycleGenerations.get(timeline.teamName) ?? 0) + 1,
        )
      }
      clearMemberSessionState(obsoleteMemberSessionIds)
      for (const obsoleteSessionId of obsoleteMemberSessionIds) {
        releaseWorkspaceSession(obsoleteSessionId)
        useTabStore.getState().closeTab(obsoleteSessionId)
      }
      set((state) => ({
        activeTeam: detail,
        memberColors: memberColorsForTeam(detail),
        memberTeamBySession: Object.fromEntries(
          Object.entries(state.memberTeamBySession).filter(([memberSessionId]) => (
            !obsoleteMemberSessionIds.includes(memberSessionId)
          )),
        ),
        memberSnapshotBySession: Object.fromEntries(
          Object.entries(state.memberSnapshotBySession).filter(([memberSessionId]) => (
            !obsoleteMemberSessionIds.includes(memberSessionId)
          )),
        ),
        memberOwnerAgentIdsBySession: Object.fromEntries(
          Object.entries(state.memberOwnerAgentIdsBySession).filter(([memberSessionId]) => (
            !obsoleteMemberSessionIds.includes(memberSessionId)
          )),
        ),
        ...updateActiveTeamScope(
          state.teamNameBySession,
          state.activeTeamStartedAtBySession,
          sessionId,
          latest.deletedAt ? undefined : timeline.teamName,
          teamTimestamp(detail.createdAt),
        ),
        workbenchesBySession: boundWorkbenchesBySession({
          ...state.workbenchesBySession,
          [sessionId]: {
            teamName: timeline.teamName,
            source: timeline.source,
            snapshots,
            loading: false,
            error: null,
          },
        }, sessionId),
      }))
      syncTeamMemberSessions(detail, latest)
      teamDiscoveryCompletedAt.set(sessionId, Date.now())
    } catch (err) {
      // Only this endpoint's explicit absence is cacheable. Other 404s, server
      // failures and timeouts retain their API diagnostics and remain retryable.
      if (
        teamStoreGeneration === storeGeneration &&
        teamDiscoveryGenerations.get(sessionId) === discoveryGeneration &&
        get().workbenchesBySession[sessionId] === known &&
        err instanceof ApiError &&
        err.status === 404 &&
        err.body !== null &&
        typeof err.body === 'object' &&
        'error' in err.body && err.body.error === 'NOT_FOUND' &&
        'message' in err.body && err.body.message === `No Agent Teams workbench for session: ${sessionId}`
      ) {
        absentWorkbenchCheckedAt.set(sessionId, Date.now())
      }
      // Discovery is supplementary; a failure must not prevent chat from opening.
    }
  },

  fetchWorkbench: async (teamName) => {
    if (deletedTeamNames.has(teamName)) return
    const storeGeneration = teamStoreGeneration
    const lifecycleGeneration = teamLifecycleGenerations.get(teamName) ?? 0
    const startClearSequence = sessionClearSequence
    const existing = workbenchRefreshRequests.get(teamName)
    if (
      existing &&
      existing.storeGeneration === storeGeneration &&
      existing.lifecycleGeneration === lifecycleGeneration &&
      existing.startClearSequence === startClearSequence
    ) {
      existing.dirty = true
      return existing.promise
    }

    const runSingleWorkbenchFetch = async (generation: number) => {
      const knownSessionId = Object.entries(get().workbenchesBySession)
        .find(([, timeline]) => timeline?.teamName === teamName)?.[0]
      if (knownSessionId) {
        set((state) => ({
          workbenchesBySession: {
            ...state.workbenchesBySession,
            [knownSessionId]: {
              ...state.workbenchesBySession[knownSessionId]!,
              loading: true,
              error: null,
            },
          },
        }))
      }

      try {
        const raw = await teamsApi.getWorkbench(teamName)
        const team = toTeamDetail(raw.team as unknown as Record<string, unknown>)
        const sessionId = team.leadSessionId
        if (
          workbenchRefreshGenerations.get(teamName) !== generation ||
          teamStoreGeneration !== storeGeneration ||
          (teamLifecycleGenerations.get(teamName) ?? 0) !== lifecycleGeneration ||
          teamIsDeleted(team) ||
          !sessionId ||
          (sessionClearedAtSequence.get(sessionId) ?? 0) > startClearSequence
        ) return
        const snapshot: TeamWorkbenchSnapshot = { ...raw, team }
        absentWorkbenchCheckedAt.delete(sessionId)

        set((state) => ({
          activeTeam: team,
          memberColors: memberColorsForTeam(team),
          ...updateActiveTeamScope(
            state.teamNameBySession,
            state.activeTeamStartedAtBySession,
            sessionId,
            snapshot.deletedAt ? undefined : team.name,
            teamTimestamp(team.createdAt),
          ),
          workbenchesBySession: boundWorkbenchesBySession({
            ...state.workbenchesBySession,
            [sessionId]: appendWorkbenchSnapshot(
              state.workbenchesBySession[sessionId],
              snapshot,
            ),
          }, sessionId),
        }))
        syncTeamMemberSessions(team, snapshot)
      } catch (err) {
        if (
          workbenchRefreshGenerations.get(teamName) !== generation ||
          teamStoreGeneration !== storeGeneration ||
          (teamLifecycleGenerations.get(teamName) ?? 0) !== lifecycleGeneration ||
          deletedTeamNames.has(teamName)
        ) return
        const message = err instanceof Error ? err.message : String(err)
        const sessionId = Object.entries(get().workbenchesBySession)
          .find(([, timeline]) => timeline?.teamName === teamName)?.[0]
        if (!sessionId) return
        set((state) => ({
          workbenchesBySession: {
            ...state.workbenchesBySession,
            [sessionId]: {
              ...state.workbenchesBySession[sessionId]!,
              loading: false,
              error: message,
            },
          },
        }))
      }
    }

    const entry = {
      storeGeneration,
      lifecycleGeneration,
      startClearSequence,
      dirty: false,
      promise: Promise.resolve(),
    }
    entry.promise = (async () => {
      try {
        let generation = (workbenchRefreshGenerations.get(teamName) ?? 0) + 1
        workbenchRefreshGenerations.set(teamName, generation)
        await runSingleWorkbenchFetch(generation)
        while (
          entry.dirty &&
          !deletedTeamNames.has(teamName) &&
          teamStoreGeneration === storeGeneration &&
          (teamLifecycleGenerations.get(teamName) ?? 0) === lifecycleGeneration &&
          sessionClearSequence === startClearSequence &&
          workbenchRefreshGenerations.get(teamName) === generation
        ) {
          entry.dirty = false
          generation = (workbenchRefreshGenerations.get(teamName) ?? 0) + 1
          workbenchRefreshGenerations.set(teamName, generation)
          await runSingleWorkbenchFetch(generation)
        }
      } finally {
        if (workbenchRefreshRequests.get(teamName) === entry) {
          workbenchRefreshRequests.delete(teamName)
        }
      }
    })()
    workbenchRefreshRequests.set(teamName, entry)
    return entry.promise
  },

  setWorkbenchHistoryIndex: (sessionId, index) => set((state) => {
    const snapshots = state.workbenchesBySession[sessionId]?.snapshots ?? []
    const nextIndex = index === null
      ? null
      : Math.max(0, Math.min(snapshots.length - 1, Math.round(index)))
    return {
      workbenchHistoryIndexBySession: {
        ...state.workbenchHistoryIndexBySession,
        [sessionId]: nextIndex,
      },
    }
  }),

  getTeamByMemberSessionId: (sessionId: string) => teamForMemberSession(get(), sessionId),

  getMemberBySessionId: (sessionId: string) => {
    const team = get().getTeamByMemberSessionId(sessionId)
    if (!team) return null
    return team.members.find((member) => memberSessionIdForTeam(team, member) === sessionId) ?? null
  },

  refreshMemberSession: (sessionId, direction) => {
    const team = get().getTeamByMemberSessionId(sessionId)
    const member = get().getMemberBySessionId(sessionId)
    if (!team || !member) return Promise.resolve()

    const storeGeneration = teamStoreGeneration
    const lifecycleGeneration = teamLifecycleGenerations.get(team.name) ?? 0
    const incarnationKey = memberIncarnationKey(team, member)
    const inFlight = memberRefreshRequests.get(sessionId)
    if (
      inFlight?.storeGeneration === storeGeneration &&
      inFlight.lifecycleGeneration === lifecycleGeneration &&
      inFlight.incarnationKey === incarnationKey
    ) {
      if (direction === 'older' && inFlight.direction !== 'older') {
        const pendingGeneration = memberRefreshGenerations.get(sessionId)
        return inFlight.promise.then(() => {
          if (teamStoreGeneration === storeGeneration && memberRefreshGenerations.get(sessionId) === pendingGeneration) {
            return get().refreshMemberSession(sessionId, direction)
          }
        })
      }
      return inFlight.promise
    }
    const requestedSession = useChatStore.getState().sessions[sessionId]
    const previousCursor = memberTranscriptCursors.get(sessionId)
    const cursorMatchesMember = previousCursor?.teamName === team.name &&
      previousCursor.agentId === member.agentId &&
      previousCursor.incarnationId === teamIdentityKey(team)
    const before = direction === 'older' && cursorMatchesMember ? requestedSession?.historyPage?.nextCursor : undefined
    if (direction === 'older' && !before) return Promise.resolve()

    const generation = (memberRefreshGenerations.get(sessionId) ?? 0) + 1
    memberRefreshGenerations.set(sessionId, generation)
    const requestedMutationEpoch = requestedSession?.historyMutationEpoch ?? 0
    const requestedStreamRevision = requestedSession?.agentStreamRevision ?? 0
    const requestedTaskUpdatedAt = new Map<string, number>()
    for (const task of Object.values(requestedSession?.backgroundAgentTasks ?? {})) {
      requestedTaskUpdatedAt.set(task.taskId, task.updatedAt)
      if (task.toolUseId) requestedTaskUpdatedAt.set(task.toolUseId, task.updatedAt)
    }
    const operation = (async () => {
      try {
        const response = await teamsApi.getMemberTranscript(
          team.name,
          member.agentId,
          {
            ...(cursorMatchesMember ? previousCursor : {}),
            ...(before ? { before } : {}),
            ...(team.leadSessionId ? { leadSessionId: team.leadSessionId } : {}),
            ...(team.incarnationId ? { incarnationId: team.incarnationId } : {}),
          },
        )
        const currentTeam = get().getTeamByMemberSessionId(sessionId)
        const currentMember = get().getMemberBySessionId(sessionId)
        if (
          memberRefreshGenerations.get(sessionId) !== generation ||
          teamStoreGeneration !== storeGeneration ||
          (teamLifecycleGenerations.get(team.name) ?? 0) !== lifecycleGeneration ||
          currentTeam?.name !== team.name ||
          currentMember?.agentId !== member.agentId ||
          memberIncarnationKey(currentTeam, currentMember) !== incarnationKey
        ) return
        const { messages } = response
        const asEntries: MessageEntry[] = messages.map((msg) => ({
          id: msg.id,
          type: msg.type as MessageEntry['type'],
          content: msg.content,
          timestamp: msg.timestamp,
          model: msg.model,
          parentToolUseId: msg.parentToolUseId,
          // Structured tool output drives the richer result renderers; omitting
          // it here flattened every member tool call back to plain text.
          toolUseResult: msg.toolUseResult,
          ...(typeof msg.durationMs === 'number' &&
          Number.isFinite(msg.durationMs) &&
          msg.durationMs >= 0
            ? { durationMs: msg.durationMs }
            : {}),
        }))
        const existingMessages = useChatStore.getState().sessions[sessionId]?.messages ?? []
        const hasIncrementalMetadata = typeof response.signature === 'string' &&
          typeof response.cursor === 'string' &&
          response.afterOrdinal !== undefined
        const canMerge = cursorMatchesMember && !response.reset && hasIncrementalMetadata
        const older = Boolean(before && canMerge)
        const historyPage = response.historyPage ?? (canMerge ? requestedSession?.historyPage : undefined)
        const existingEntries = canMerge ? memberTranscriptEntries.get(sessionId) ?? [] : []
        const existingNotifications = canMerge ? memberTranscriptNotifications.get(sessionId) ?? [] : []
        const incomingNotifications = response.taskNotifications ?? []
        const mergedEntries = mergeTranscriptEntries(existingEntries, asEntries, older)
        const mergedNotifications = older
          ? mergeTranscriptNotifications(incomingNotifications, existingNotifications)
          : mergeTranscriptNotifications(existingNotifications, incomingNotifications)
        memberTranscriptEntries.set(sessionId, mergedEntries)
        memberTranscriptNotifications.set(sessionId, mergedNotifications)
        const incomingOwnerAgentIds = response.ownerAgentIds ?? []
        const incomingTaskAnchors = response.taskAnchors ?? []
        set((state) => ({
          memberOwnerAgentIdsBySession: {
            ...state.memberOwnerAgentIdsBySession,
            [sessionId]: response.reset || !cursorMatchesMember
              ? [...new Set(incomingOwnerAgentIds)]
              : [...new Set([
                  ...(state.memberOwnerAgentIdsBySession[sessionId] ?? []),
                  ...incomingOwnerAgentIds,
                ])],
          },
          // Anchors arrive per cursor page, so a delta appends the same way the
          // transcript does and a reset replaces the whole run.
          memberTaskAnchorsBySession: {
            ...state.memberTaskAnchorsBySession,
            [sessionId]: mergeTaskAnchors(
              response.reset || !cursorMatchesMember
                ? []
                : state.memberTaskAnchorsBySession[sessionId] ?? [],
              incomingTaskAnchors,
            ),
          },
        }))
        // Mapping the complete durable transcript keeps state that spans entries
        // intact across cursor pages (for example a goal command and its output).
        // Pending local sends are merged back only after that projection.
        const transcriptMessages = mapHistoryMessagesToUiMessages(
          mergedEntries,
          { includeTeammateMessages: true },
        )
        for (const message of transcriptMessages) memberDurableTranscriptRows.add(message)
        const currentMutationEpoch = useChatStore.getState().sessions[sessionId]
          ?.historyMutationEpoch ?? 0
        const mergedMessages = !response.reset && !older && currentMutationEpoch !== requestedMutationEpoch
          ? mergeMemberTranscriptDelta(existingMessages, transcriptMessages)
          : mergeMemberTranscriptMessages(existingMessages, transcriptMessages, older)
        const activity = reconstructRunActivityFromTranscript(mergedEntries, mergedNotifications)
        if (hasIncrementalMetadata) {
          memberTranscriptCursors.set(sessionId, {
            teamName: team.name,
            agentId: member.agentId,
            incarnationId: teamIdentityKey(team),
            signature: response.signature!,
            cursor: response.cursor!,
            afterOrdinal: response.afterOrdinal!,
          })
        } else {
          memberTranscriptCursors.delete(sessionId)
        }
        const snapshot = latestWorkbenchSnapshotForTeam(
          get().workbenchesBySession,
          currentTeam,
        ) ?? get().memberSnapshotBySession[sessionId]
        syncMemberSessionMessages(
          sessionId,
          currentMember,
          snapshot,
          mergedMessages,
          activity,
          requestedMutationEpoch,
          requestedTaskUpdatedAt,
          requestedStreamRevision,
          historyPage || requestedSession?.historyPage ? {
            historyPage,
            historyWindowed: Boolean(historyPage?.nextCursor),
            ...(before || !canMerge ? { historyPageLoading: false, historyError: null } : {}),
          } : undefined,
          response.reset,
        )
      } catch (error) {
        const currentTeam = get().getTeamByMemberSessionId(sessionId)
        const currentMember = get().getMemberBySessionId(sessionId)
        if (
          memberRefreshGenerations.get(sessionId) !== generation ||
          teamStoreGeneration !== storeGeneration ||
          (teamLifecycleGenerations.get(team.name) ?? 0) !== lifecycleGeneration ||
          !currentTeam ||
          !currentMember ||
          memberIncarnationKey(currentTeam, currentMember) !== incarnationKey
        ) return
        const existingMessages = useChatStore.getState().sessions[sessionId]?.messages ?? []
        const snapshot = latestWorkbenchSnapshotForTeam(
          get().workbenchesBySession,
          currentTeam,
        ) ?? get().memberSnapshotBySession[sessionId]
        syncMemberSessionMessages(
          sessionId,
          currentMember,
          snapshot,
          existingMessages,
          undefined,
          undefined,
          undefined,
          requestedStreamRevision,
          before ? {
            historyPageLoading: false,
            historyError: error instanceof Error ? error.message : String(error),
          } : undefined,
        )
      }
    })()
    const token = {}
    const request = operation.finally(() => {
      if (memberRefreshRequests.get(sessionId)?.token === token) {
        memberRefreshRequests.delete(sessionId)
      }
    })
    memberRefreshRequests.set(sessionId, {
      storeGeneration,
      lifecycleGeneration,
      incarnationKey,
      direction,
      token,
      promise: request,
    })
    if (before) {
      useChatStore.getState().applyBoundedUpdate(state => ({
        sessions: {
          ...state.sessions,
          [sessionId]: { ...state.sessions[sessionId]!, historyPageLoading: true, historyError: null },
        },
      }))
    }
    return request
  },

  ensureMemberSession: (sessionId) => {
    const existing = initialMemberSessionLoads.get(sessionId)
    if (existing) return existing

    const request = get().refreshMemberSession(sessionId)
    initialMemberSessionLoads.set(sessionId, request)
    void request.finally(() => {
      if (initialMemberSessionLoads.get(sessionId) === request) {
        initialMemberSessionLoads.delete(sessionId)
      }
    })
    return request
  },

  openMemberFromActivity: async (leadSessionId, teamName, memberName, startedAt) => {
    let snapshot = snapshotForTeamActivity(
      get().workbenchesBySession[leadSessionId]?.snapshots ?? [],
      teamName,
      startedAt,
    )
    if (!snapshot) {
      try {
        const timeline = await teamsApi.getWorkbenchForSession(leadSessionId, {
          teamName,
          at: startedAt,
        })
        const snapshots = timeline.snapshots.map((candidate) => {
          const team = toTeamDetail(candidate.team as unknown as Record<string, unknown>)
          if (!team.incarnationId && timeline.incarnationId) {
            team.incarnationId = timeline.incarnationId
          }
          return { ...candidate, team }
        })
        snapshot = snapshotForTeamActivity(snapshots, teamName, startedAt) ?? snapshots.at(-1)
      } catch {
        return false
      }
    }
    if (!snapshot) return false
    const member = snapshot.team.members.find((candidate) => (
      memberMatchesIdentity(candidate, memberName)
    ))
    if (!member || member.agentId === snapshot.team.leadAgentId) return false
    get().openMemberSession(member, snapshot.team, snapshot)
    return true
  },

  openMemberSession: (member: TeamMember, requestedTeam?: TeamDetail, snapshot?: TeamWorkbenchSnapshot) => {
    const team = requestedTeam ?? get().activeTeam
    if (!team) return

    if (get().activeTeam?.name !== team.name) {
      set({ activeTeam: team, memberColors: memberColorsForTeam(team) })
    }

    get().stopMemberPolling()

    const incarnationId = teamIdentityKey(team)
    const sessionId = memberSessionId(member.agentId, incarnationId)
    set((state) => ({
      memberTeamBySession: {
        ...state.memberTeamBySession,
        [sessionId]: team,
      },
      memberSnapshotBySession: snapshot
        ? {
            ...state.memberSnapshotBySession,
            [sessionId]: snapshot,
          }
        : state.memberSnapshotBySession,
    }))
    // Start the expensive transcript lookup in the click turn. The member
    // page's mount effect joins this promise, including React StrictMode's
    // second development mount, instead of launching another filesystem scan.
    void get().ensureMemberSession(sessionId)

    const tabStore = useTabStore.getState()
    const activeTab = tabStore.tabs.find((tab) => tab.sessionId === tabStore.activeTabId)
    const openedSessionId = tabStore.openTeamMemberTab(
      team.leadSessionId ?? team.name,
      member.agentId,
      member.name || member.role,
      activeTab?.type === 'team' ? activeTab.sessionId : undefined,
      incarnationId,
    )
    const activityPanel = useActivityPanelStore.getState()
    const relatedSessionIds = new Set([
      team.leadSessionId,
      ...team.members.map((teamMember) => memberSessionIdForTeam(team, teamMember)),
    ].filter((value): value is string => Boolean(value)))
    const openPanelTeam = activityPanel.openSessionId
      ? get().getTeamByMemberSessionId(activityPanel.openSessionId)
      : null
    if (
      activityPanel.openSessionId && (
        relatedSessionIds.has(activityPanel.openSessionId) ||
        openPanelTeam?.name === team.name
      )
    ) {
      activityPanel.open(openedSessionId)
    }
  },

  sendMessageToMember: async (sessionId, content) => {
    const team = get().getTeamByMemberSessionId(sessionId)
    const member = get().getMemberBySessionId(sessionId)
    if (!team || !member) {
      throw new Error('Team member session is no longer available')
    }
    const incarnationKey = memberIncarnationKey(team, member)

    const messages = useChatStore.getState().sessions[sessionId]?.messages ?? []
    const optimisticMessage = [...messages].reverse().find((message) => (
      isPendingMemberMessage(message) && message.content === content
    ))
    const awaitingReply: AwaitingMemberReply = {
      content,
      sentAt: optimisticMessage?.timestamp ?? Date.now(),
      baselineMessageKeys: new Set(
        messages
          .filter((message) => message.id !== optimisticMessage?.id)
          .map(memberMessageKey),
      ),
      ...(member.status === 'error' ? { failureAtSend: member.lastError ?? null } : {}),
    }
    awaitingMemberReplies.set(sessionId, [
      ...(awaitingMemberReplies.get(sessionId) ?? []),
      awaitingReply,
    ])

    const leadIdForResume = team.leadSessionId && (
      isAntigravitySwarmTeamName(team.name) || !isMemberCommandSend(content)
    )
      ? team.leadSessionId
      : null
    const startStoreGeneration = teamStoreGeneration
    const startClearSequence = sessionClearSequence
    const adjustPendingResume = (
      current: Record<string, number | undefined>,
      leadId: string,
      delta: number,
    ): Record<string, number | undefined> => {
      const nextCount = (current[leadId] ?? 0) + delta
      if (nextCount <= 0) {
        if (!(leadId in current)) return current
        const { [leadId]: _removed, ...rest } = current
        return rest
      }
      return { ...current, [leadId]: nextCount }
    }
    if (leadIdForResume) {
      set((state) => ({
        pendingMemberResumeSendsBySession: adjustPendingResume(
          state.pendingMemberResumeSendsBySession,
          leadIdForResume,
          1,
        ),
      }))
    }

    let settledResumeTracking = false
    try {
      await teamsApi.sendMemberMessage(team.name, member.agentId, content)
      if (
        leadIdForResume &&
        teamStoreGeneration === startStoreGeneration &&
        (sessionClearedAtSequence.get(leadIdForResume) ?? 0) <= startClearSequence
      ) {
        settledResumeTracking = true
        set((state) => ({
          pendingMemberResumeSendsBySession: adjustPendingResume(
            state.pendingMemberResumeSendsBySession,
            leadIdForResume,
            -1,
          ),
          memberResumeRevisionBySession: {
            ...state.memberResumeRevisionBySession,
            [leadIdForResume]: (state.memberResumeRevisionBySession[leadIdForResume] ?? 0) + 1,
          },
        }))
      }
      const currentTeam = get().getTeamByMemberSessionId(sessionId)
      const currentMember = get().getMemberBySessionId(sessionId)
      const snapshot = currentTeam
        ? latestWorkbenchSnapshotForTeam(get().workbenchesBySession, currentTeam) ??
          get().memberSnapshotBySession[sessionId]
        : undefined
      // A message is what brings a failed member back, so its conversation
      // keeps following the transcript like any other member's.
      const sessionIsAvailable = Boolean(currentTeam && currentMember) &&
        memberIncarnationKey(currentTeam!, currentMember!) === incarnationKey &&
        currentMember?.agentId === member.agentId &&
        currentMember.status !== 'completed' &&
        !snapshot?.deletedAt
      if (!sessionIsAvailable) {
        removeAwaitingMemberReply(sessionId, awaitingReply)
        return
      }
      get().startMemberPolling(sessionId, true)
      await get().refreshMemberSession(sessionId)
    } catch (error) {
      removeAwaitingMemberReply(sessionId, awaitingReply)
      throw error
    } finally {
      if (
        leadIdForResume &&
        !settledResumeTracking &&
        teamStoreGeneration === startStoreGeneration &&
        (sessionClearedAtSequence.get(leadIdForResume) ?? 0) <= startClearSequence
      ) {
        set((state) => ({
          pendingMemberResumeSendsBySession: adjustPendingResume(
            state.pendingMemberResumeSendsBySession,
            leadIdForResume,
            -1,
          ),
        }))
      }
    }
  },

  updateMemberRuntime: async (sessionId, selection) => {
    const team = get().getTeamByMemberSessionId(sessionId)
    const member = get().getMemberBySessionId(sessionId)
    const scope = teamRuntimeScope(team)
    if (!team || !member?.sessionId || !scope) {
      throw new Error('Team member session is no longer available')
    }
    const { member: updated } = await useTeamRuntimeControlStore.getState().saveMember(scope, member.agentId, member.sessionId, selection)
    // The picker shows the member's own entry; patch it now rather than leave
    // the old model on screen until the next workbench read lands.
    const runtime = {
      model: updated?.model ?? selection.modelId,
      providerId: updated?.providerId !== undefined ? updated.providerId : selection.providerId,
      providerName: updated?.providerName ?? member.providerName,
      effortLevel: selection.effortLevel,
    }
    set((state) => ({
      activeTeam: state.activeTeam
        ? withMemberRuntime(state.activeTeam, team, member.agentId, runtime)
        : state.activeTeam,
      memberTeamBySession: Object.fromEntries(
        Object.entries(state.memberTeamBySession).map(([memberSessionId, memberTeam]) => [
          memberSessionId,
          memberTeam ? withMemberRuntime(memberTeam, team, member.agentId, runtime) : memberTeam,
        ]),
      ),
      workbenchesBySession: Object.fromEntries(
        Object.entries(state.workbenchesBySession).map(([leadSessionId, timeline]) => {
          const latest = timeline?.snapshots.at(-1)
          if (!timeline || !latest) return [leadSessionId, timeline]
          const patched = withMemberRuntime(latest.team, team, member.agentId, runtime)
          if (patched === latest.team) return [leadSessionId, timeline]
          return [leadSessionId, {
            ...timeline,
            snapshots: [...timeline.snapshots.slice(0, -1), { ...latest, team: patched }],
          }]
        }),
      ),
    }))
    void get().fetchWorkbench(team.name)
  },

  startMemberPolling: (sessionId, force = false) => {
    const member = get().getMemberBySessionId(sessionId)
    if (!member) return

    if (!force && polledMemberSessionId === sessionId && memberPollTimer) {
      return
    }

    get().stopMemberPolling()
    polledMemberSessionId = sessionId
    memberPollTimer = setInterval(() => {
      // The shared agent run desktop is ephemeral. Stop as soon as navigation
      // returns to the workbench so a hidden member cannot keep polling.
      if (!isMemberSessionWatched(sessionId)) {
        get().stopMemberPolling()
        return
      }
      void get().refreshMemberSession(sessionId)
    }, MEMBER_POLL_INTERVAL_MS)
  },

  stopMemberPolling: () => {
    if (memberPollTimer) {
      clearInterval(memberPollTimer)
      memberPollTimer = null
    }
    polledMemberSessionId = null
  },

  clearSessionState: (sessionId, options) => {
    sessionClearSequence += 1
    sessionClearedAtSequence.set(sessionId, sessionClearSequence)
    const state = get()
    const sessionLatest = state.workbenchesBySession[sessionId]?.snapshots.at(-1)
    const sessionIncarnationId = sessionLatest?.team.incarnationId
    const teamName = state.teamNameBySession[sessionId] ?? state.workbenchesBySession[sessionId]?.teamName
    teamDiscoveryGenerations.set(sessionId, (teamDiscoveryGenerations.get(sessionId) ?? 0) + 1)
    teamDiscoveryCompletedAt.delete(sessionId)
    absentWorkbenchCheckedAt.delete(sessionId)
    // Only treat another session as sharing `teamName` when it holds a live,
    // non-deleted team of the same incarnation (never historical/tombstone
    // workbenches retained in unrelated sessions).
    const teamReferencedElsewhere = Boolean(
      teamName && (
        Object.entries(state.teamNameBySession).some(([id, name]) => {
          if (id === sessionId || name !== teamName) return false
          const otherLatest = state.workbenchesBySession[id]?.snapshots.at(-1)
          if (otherLatest?.deletedAt) return false
          const otherIncarnation = otherLatest?.team.incarnationId
          return !sessionIncarnationId || !otherIncarnation || otherIncarnation === sessionIncarnationId
        }) ||
        Object.entries(state.workbenchesBySession).some(([id, wb]) => {
          if (id === sessionId || wb?.teamName !== teamName) return false
          const latest = wb.snapshots.at(-1)
          if (!latest || latest.deletedAt) return false
          if (sessionIncarnationId && latest.team.incarnationId && latest.team.incarnationId !== sessionIncarnationId) {
            return false
          }
          return latest.team.leadSessionId === id
        })
      ),
    )
    if (teamName && !teamReferencedElsewhere) {
      teamLifecycleGenerations.set(teamName, (teamLifecycleGenerations.get(teamName) ?? 0) + 1)
      workbenchRefreshGenerations.set(teamName, (workbenchRefreshGenerations.get(teamName) ?? 0) + 1)
      workbenchRefreshRequests.delete(teamName)
      clearTeamRetryTimers(teamName)
    }
    useTeamRuntimeControlStore.getState().clearSession?.(sessionId)
    const affectedMemberSessionIds = Object.entries(state.memberTeamBySession)
      .filter(([, team]) => Boolean(
        team && (
          team.leadSessionId === sessionId ||
          (!teamReferencedElsewhere && teamName && team.name === teamName)
        ),
      ))
      .map(([memberSession]) => memberSession)
    const affectedMemberSet = new Set(affectedMemberSessionIds)
    // Close companion tabs BEFORE removing `workbenchesBySession` /
    // `memberTeamBySession` so `<AgentTeamsWorkbenchTab />` cannot observe
    // `!hasTimeline` and refetch archived/pre-stop snapshots, and member tabs
    // are not stranded as broken orphan shells.
    if (options?.closeCompanionTabs) {
      const tabStore = useTabStore.getState()
      const companionTabs = (tabStore.tabs ?? []).filter((tab) => (
        tab.sessionId !== sessionId && (
          affectedMemberSet.has(tab.sessionId) ||
          ((tab.type === 'team' || tab.type === 'team-member') && (
            tab.teamLeadSessionId === sessionId ||
            tab.sourceSessionId === sessionId
          ))
        )
      ))
      for (const tab of companionTabs) {
        releaseWorkspaceSession(tab.sessionId)
        tabStore.closeTab?.(tab.sessionId)
      }
    }
    if (affectedMemberSessionIds.length > 0) {
      if (polledMemberSessionId && affectedMemberSessionIds.includes(polledMemberSessionId)) {
        get().stopMemberPolling()
      }
      clearMemberSessionState(affectedMemberSessionIds)
    }
    set((current) => {
      const shouldClearActiveTeam = Boolean(
        current.activeTeam && (
          current.activeTeam.leadSessionId === sessionId ||
          (!teamReferencedElsewhere && teamName && current.activeTeam.name === teamName)
        ),
      )
      const nextTeams = current.teams.filter((summary) => {
        if (!teamReferencedElsewhere && teamName && summary.name === teamName) {
          return Boolean(sessionIncarnationId && summary.incarnationId && summary.incarnationId !== sessionIncarnationId)
        }
        return true
      })
      const teamsChanged = nextTeams.length !== current.teams.length
      if (
        !shouldClearActiveTeam &&
        !teamsChanged &&
        affectedMemberSet.size === 0 &&
        !(sessionId in current.workbenchesBySession) &&
        !(sessionId in current.workbenchHistoryIndexBySession) &&
        !(sessionId in current.teamNameBySession) &&
        !(sessionId in current.activeTeamStartedAtBySession) &&
        !(sessionId in current.memberResumeRevisionBySession) &&
        !(sessionId in current.pendingMemberResumeSendsBySession)
      ) {
        return current
      }
      const { [sessionId]: _wb, ...workbenchesBySession } = current.workbenchesBySession
      const { [sessionId]: _idx, ...workbenchHistoryIndexBySession } = current.workbenchHistoryIndexBySession
      const { [sessionId]: _name, ...teamNameBySession } = current.teamNameBySession
      const { [sessionId]: _started, ...activeTeamStartedAtBySession } = current.activeTeamStartedAtBySession
      const { [sessionId]: _resumeRev, ...memberResumeRevisionBySession } = current.memberResumeRevisionBySession
      const { [sessionId]: _pendingResume, ...pendingMemberResumeSendsBySession } = current.pendingMemberResumeSendsBySession
      const filterMembers = <T,>(record: Record<string, T>) => (
        affectedMemberSet.size === 0
          ? record
          : Object.fromEntries(Object.entries(record).filter(([key]) => !affectedMemberSet.has(key)))
      )
      return {
        ...(teamsChanged ? { teams: nextTeams } : {}),
        ...(shouldClearActiveTeam ? { activeTeam: null, memberColors: new Map() } : {}),
        workbenchesBySession,
        workbenchHistoryIndexBySession,
        teamNameBySession,
        activeTeamStartedAtBySession,
        memberResumeRevisionBySession,
        pendingMemberResumeSendsBySession,
        memberTeamBySession: filterMembers(current.memberTeamBySession),
        memberSnapshotBySession: filterMembers(current.memberSnapshotBySession),
        memberOwnerAgentIdsBySession: filterMembers(current.memberOwnerAgentIdsBySession),
        memberTaskAnchorsBySession: filterMembers(current.memberTaskAnchorsBySession),
      }
    })
  },

  clearTeam: () => {
    teamStoreGeneration += 1
    sessionClearSequence = 0
    sessionClearedAtSequence.clear()
    useTeamRuntimeControlStore.getState().clear()
    get().stopMemberPolling()
    clearMemberSessionState(new Set([
      ...Object.keys(get().memberTeamBySession),
      ...memberTranscriptCursors.keys(),
      ...memberTranscriptEntries.keys(),
    ]))
    memberTranscriptCursors.clear()
    memberTranscriptEntries.clear()
    memberTranscriptNotifications.clear()
    memberRefreshGenerations.clear()
    memberRefreshRequests.clear()
    initialMemberSessionLoads.clear()
    workbenchRefreshGenerations.clear()
    workbenchRefreshRequests.clear()
    awaitingMemberReplies.clear()
    teamLifecycleGenerations.clear()
    teamDiscoveryGenerations.clear()
    teamDiscoveryCompletedAt.clear()
    absentWorkbenchCheckedAt.clear()
    deletedTeamNames.clear()
    deletedTeamIncarnations.clear()
    deletedTeamLifecycles.clear()
    clearTeamRetryTimers()
    set({
      teams: [],
      activeTeam: null,
      error: null,
      memberColors: new Map(),
      workbenchesBySession: {},
      workbenchHistoryIndexBySession: {},
      teamNameBySession: {},
      activeTeamStartedAtBySession: {},
      memberResumeRevisionBySession: {},
      pendingMemberResumeSendsBySession: {},
      memberTeamBySession: {},
      memberSnapshotBySession: {},
      memberOwnerAgentIdsBySession: {},
      memberTaskAnchorsBySession: {},
    })
  },

  handleTeamCreated: (teamName, leadSessionId, identity) => {
    const stateBeforeCreate = get()
    const obsoleteTeams = [
      stateBeforeCreate.activeTeam,
      ...Object.values(stateBeforeCreate.memberTeamBySession),
      ...Object.values(stateBeforeCreate.workbenchesBySession)
        .map((timeline) => timeline?.snapshots.at(-1)?.team),
    ].filter((team): team is TeamDetail => Boolean(
      team &&
      team.name === teamName &&
      !teamMatchesLifecycle(team, teamName, leadSessionId, identity),
    ))
    const obsoleteSessionIds = obsoleteTeams.flatMap((team) => (
      team.members.map((member) => memberSessionIdForTeam(team, member))
    ))
    clearMemberSessionState(obsoleteSessionIds)
    for (const sessionId of obsoleteSessionIds) {
      releaseWorkspaceSession(sessionId)
      useTabStore.getState().closeTab(sessionId)
    }
    deletedTeamNames.delete(teamName)
    if (identity?.incarnationId) {
      deletedTeamIncarnations.delete(identity.incarnationId)
    }
    const deletedLifecycle = deletedTeamLifecycles.get(teamName)
    if (
      !deletedLifecycle?.incarnationId ||
      !identity?.incarnationId ||
      deletedLifecycle.incarnationId === identity.incarnationId
    ) {
      deletedTeamLifecycles.delete(teamName)
    }
    teamLifecycleGenerations.set(
      teamName,
      (teamLifecycleGenerations.get(teamName) ?? 0) + 1,
    )
    teamDiscoveryGenerations.set(
      leadSessionId,
      (teamDiscoveryGenerations.get(leadSessionId) ?? 0) + 1,
    )
    teamDiscoveryCompletedAt.delete(leadSessionId)
    absentWorkbenchCheckedAt.delete(leadSessionId)
    clearTeamRetryTimers(teamName)
    set((s) => ({
      teams: [
        ...s.teams.filter((team) => team.name !== teamName),
        {
          name: teamName,
          memberCount: 0,
          ...(identity?.incarnationId ? { incarnationId: identity.incarnationId } : {}),
          ...(identity?.createdAt !== undefined
            ? { createdAt: String(identity.createdAt) }
            : {}),
        },
      ],
      activeTeam: s.activeTeam && obsoleteTeams.includes(s.activeTeam)
        ? null
        : s.activeTeam,
      memberTeamBySession: Object.fromEntries(
        Object.entries(s.memberTeamBySession).filter(([, team]) => (
          !team || !obsoleteTeams.includes(team)
        )),
      ),
      memberSnapshotBySession: Object.fromEntries(
        Object.entries(s.memberSnapshotBySession).filter(([sessionId]) => (
          !obsoleteSessionIds.includes(sessionId)
        )),
      ),
      memberOwnerAgentIdsBySession: Object.fromEntries(
        Object.entries(s.memberOwnerAgentIdsBySession).filter(([sessionId]) => (
          !obsoleteSessionIds.includes(sessionId)
        )),
      ),
      workbenchesBySession: Object.fromEntries(
        Object.entries(s.workbenchesBySession).filter(([sessionId, timeline]) => {
          if (sessionId !== leadSessionId || !timeline) return true
          const latest = timeline.snapshots.at(-1)
          return Boolean(
            latest &&
            !latest.deletedAt &&
            teamMatchesLifecycle(latest.team, teamName, leadSessionId, identity),
          )
        }),
      ),
      // This lifecycle event arrives before the first workbench request can
      // complete. Record ownership synchronously so TaskCreate/TaskUpdate
      // messages emitted in that window cannot be projected into the lead's
      // run-local Activity panel.
      teamNameBySession: {
        ...s.teamNameBySession,
        [leadSessionId]: teamName,
      },
      activeTeamStartedAtBySession: {
        ...s.activeTeamStartedAtBySession,
        [leadSessionId]: identity?.createdAt ?? Date.now(),
      },
    }))
    const retryClearSequence = sessionClearSequence
    void get().fetchTeamDetail(teamName)
    void get().fetchWorkbench(teamName)
    teamRetryTimers.set(teamName, [1500, 4000, 8000].map((delay) => setTimeout(() => {
      if ((sessionClearedAtSequence.get(leadSessionId) ?? 0) > retryClearSequence) return
      void get().fetchTeamDetail(teamName)
      void get().fetchWorkbench(teamName)
    }, delay)))
  },

  handleTeamUpdate: (teamName, members, identity) => {
    if (members.length === 0) return
    const state = get()
    const knownTeams = [
      state.activeTeam,
      ...Object.values(state.memberTeamBySession),
      ...Object.values(state.workbenchesBySession)
        .map((timeline) => timeline?.snapshots.at(-1)?.team),
    ].filter((team): team is TeamDetail => Boolean(
      team && teamMatchesLifecycle(team, teamName, team.leadSessionId, identity),
    ))
    if (knownTeams.length === 0) {
      void get().fetchTeamDetail(teamName)
      void get().fetchWorkbench(teamName)
      return
    }

    const hasUnknownMembers = knownTeams.some((team) => {
      const knownAgentIds = new Set(team.members.map((member) => member.agentId))
      return members.some((member) => !knownAgentIds.has(member.agentId))
    })
    if (hasUnknownMembers) {
      void get().fetchTeamDetail(teamName)
      void get().fetchWorkbench(teamName)
    }

    set((current) => {
      const activeTeam = current.activeTeam && teamMatchesLifecycle(
        current.activeTeam,
        teamName,
        current.activeTeam.leadSessionId,
        identity,
      )
        ? mergeTeamMemberStatuses(current.activeTeam, members)
        : current.activeTeam
      const memberTeamBySession = Object.fromEntries(
        Object.entries(current.memberTeamBySession).map(([sessionId, memberTeam]) => [
          sessionId,
          memberTeam && teamMatchesLifecycle(
            memberTeam,
            teamName,
            memberTeam.leadSessionId,
            identity,
          )
            ? mergeTeamMemberStatuses(memberTeam, members)
            : memberTeam,
        ]),
      )
      const workbenchesBySession = Object.fromEntries(
        Object.entries(current.workbenchesBySession).map(([sessionId, timeline]) => {
          const latestTeam = timeline?.snapshots.at(-1)?.team
          if (
            !timeline ||
            !latestTeam ||
            !teamMatchesLifecycle(latestTeam, teamName, latestTeam.leadSessionId, identity)
          ) {
            return [sessionId, timeline]
          }
          const snapshots = [...timeline.snapshots]
          const latest = snapshots[snapshots.length - 1]!
          snapshots[snapshots.length - 1] = {
            ...latest,
            team: mergeTeamMemberStatuses(latest.team, members),
          }
          return [sessionId, { ...timeline, snapshots }]
        }),
      )
      return {
        activeTeam,
        ...(activeTeam?.name === teamName
          ? { memberColors: memberColorsForTeam(activeTeam) }
          : {}),
        memberTeamBySession,
        workbenchesBySession,
      }
    })

    const updatedTeam = [
      get().activeTeam,
      ...Object.values(get().memberTeamBySession),
    ].find((team): team is TeamDetail => Boolean(
      team && teamMatchesLifecycle(team, teamName, team.leadSessionId, identity),
    ))
    if (updatedTeam) {
      syncTeamMemberSessions(
        updatedTeam,
        latestWorkbenchSnapshotForTeam(get().workbenchesBySession, updatedTeam),
      )
    }

    const currentTabId = useTabStore.getState().activeTabId
    const currentMemberTeam = currentTabId
      ? get().getTeamByMemberSessionId(currentTabId)
      : null
    if (
      currentTabId &&
      currentMemberTeam &&
      teamMatchesLifecycle(
        currentMemberTeam,
        teamName,
        currentMemberTeam.leadSessionId,
        identity,
      )
    ) {
      void get().refreshMemberSession(currentTabId)
      get().startMemberPolling(currentTabId)
    }
  },

  handleTeamWorkbenchUpdated: (teamName, identity) => {
    const knownTeam = [
      get().activeTeam,
      ...Object.values(get().memberTeamBySession),
      ...Object.values(get().workbenchesBySession)
        .map((timeline) => timeline?.snapshots.at(-1)?.team),
    ].find((team): team is TeamDetail => Boolean(
      team && teamMatchesLifecycle(team, teamName, team.leadSessionId, identity),
    ))
    if (identity?.incarnationId && !knownTeam) return
    void get().fetchTeamDetail(teamName)
    void get().fetchWorkbench(teamName)
  },

  handleTeamDeleted: (teamName, leadSessionId, identity) => {
    const deletedAtTimestamp = Date.now()
    const preciseIdentity = Boolean(identity?.incarnationId || identity?.createdAt !== undefined)
    if (identity?.incarnationId) {
      deletedTeamIncarnations.add(identity.incarnationId)
    } else if (!preciseIdentity) {
      deletedTeamNames.add(teamName)
    }
    const currentState = get()
    const knownTeams = [
      currentState.activeTeam,
      ...Object.values(currentState.memberTeamBySession),
      ...Object.values(currentState.workbenchesBySession)
        .map((timeline) => timeline?.snapshots.at(-1)?.team),
    ].filter((team): team is TeamDetail => team?.name === teamName)
    const matchingTeams = knownTeams.filter((team) => (
      teamMatchesLifecycle(team, teamName, leadSessionId, identity)
    ))
    const summaryConflict = currentState.teams.some((team) => (
      team.name === teamName &&
      identity?.incarnationId &&
      team.incarnationId &&
      team.incarnationId !== identity.incarnationId
    ))
    const hasConflictingNewIncarnation = summaryConflict || knownTeams.some((team) => (
      !teamMatchesLifecycle(team, teamName, leadSessionId, identity)
    ))
    const staleAgainstNewIncarnation = preciseIdentity &&
      matchingTeams.length === 0 &&
      hasConflictingNewIncarnation
    if (staleAgainstNewIncarnation) return

    deletedTeamLifecycles.set(teamName, {
      ...(leadSessionId ? { leadSessionId } : {}),
      ...(identity?.incarnationId ? { incarnationId: identity.incarnationId } : {}),
      ...(identity?.createdAt !== undefined ? { createdAt: identity.createdAt } : {}),
      deletedAt: deletedAtTimestamp,
    })
    if (!hasConflictingNewIncarnation) {
      teamLifecycleGenerations.set(
        teamName,
        (teamLifecycleGenerations.get(teamName) ?? 0) + 1,
      )
      clearTeamRetryTimers(teamName)
      workbenchRefreshGenerations.delete(teamName)
      workbenchRefreshRequests.delete(teamName)
    }
    if (leadSessionId && !hasConflictingNewIncarnation) {
      teamDiscoveryGenerations.set(
        leadSessionId,
        (teamDiscoveryGenerations.get(leadSessionId) ?? 0) + 1,
      )
      teamDiscoveryCompletedAt.delete(leadSessionId)
      absentWorkbenchCheckedAt.delete(leadSessionId)
    }
    const affectedMemberSessionIds = new Set(matchingTeams.flatMap((team) => (
      team.members.map((member) => memberSessionIdForTeam(team, member))
    )))
    if (
      polledMemberSessionId &&
      matchingTeams.includes(get().getTeamByMemberSessionId(polledMemberSessionId)!)
    ) {
      affectedMemberSessionIds.add(polledMemberSessionId)
    }
    if (polledMemberSessionId && affectedMemberSessionIds.has(polledMemberSessionId)) {
      get().stopMemberPolling()
    }
    for (const [sessionId, cursor] of memberTranscriptCursors) {
      if (
        cursor.teamName !== teamName ||
        (
          identity?.incarnationId &&
          cursor.incarnationId !== identity.incarnationId
        )
      ) continue
      affectedMemberSessionIds.add(sessionId)
    }
    clearMemberSessionState(affectedMemberSessionIds)
    set((state) => {
      const deletedAt = new Date(deletedAtTimestamp).toISOString()
      const workbenchesBySession = { ...state.workbenchesBySession }
      for (const [sessionId, timeline] of Object.entries(workbenchesBySession)) {
        if (!timeline || timeline.teamName !== teamName) continue
        const latest = timeline.snapshots.at(-1)
        if (
          !latest ||
          latest.deletedAt ||
          !teamMatchesLifecycle(latest.team, teamName, leadSessionId, identity)
        ) continue
        const tombstone: TeamWorkbenchSnapshot = {
          ...latest,
          version: `${latest.version}:deleted`,
          generatedAt: deletedAt,
          stoppedWorkerIds: undefined,
          deletedAt,
          team: {
            ...latest.team,
            members: latest.team.members.map((member) => ({
              ...member,
              status: 'completed' as const,
            })),
          },
        }
        workbenchesBySession[sessionId] = appendWorkbenchSnapshot(timeline, tombstone)
      }

      const teamScopeSessionIds = Object.entries(state.teamNameBySession)
        .filter(([sessionId, activeTeamName]) => {
          if (activeTeamName !== teamName) return false
          const scopedTeam = state.workbenchesBySession[sessionId]?.snapshots.at(-1)?.team
          return !scopedTeam || teamMatchesLifecycle(
            scopedTeam,
            teamName,
            leadSessionId,
            identity,
          )
        })
        .map(([sessionId]) => sessionId)
      if (leadSessionId) {
        const leadTeam = state.workbenchesBySession[leadSessionId]?.snapshots.at(-1)?.team
        if (
          !leadTeam ||
          teamMatchesLifecycle(leadTeam, teamName, leadSessionId, identity)
        ) {
          teamScopeSessionIds.push(leadSessionId)
        }
      }
      let teamNameBySession = state.teamNameBySession
      let activeTeamStartedAtBySession = state.activeTeamStartedAtBySession
      for (const sessionId of new Set(teamScopeSessionIds)) {
        const nextScope = updateActiveTeamScope(
          teamNameBySession,
          activeTeamStartedAtBySession,
          sessionId,
        )
        teamNameBySession = nextScope.teamNameBySession
        activeTeamStartedAtBySession = nextScope.activeTeamStartedAtBySession
      }

      return {
        teams: state.teams.filter((team) => {
          if (team.name !== teamName) return true
          if (identity?.incarnationId && team.incarnationId) {
            return team.incarnationId !== identity.incarnationId
          }
          if (identity?.createdAt !== undefined && team.createdAt) {
            return teamTimestamp(team.createdAt, Number.NaN) !== identity.createdAt
          }
          return false
        }),
        activeTeam: state.activeTeam && teamMatchesLifecycle(
          state.activeTeam,
          teamName,
          leadSessionId,
          identity,
        )
          ? {
              ...state.activeTeam,
              members: state.activeTeam.members.map((member) => ({
                ...member,
                status: 'completed' as const,
              })),
            }
          : state.activeTeam,
        memberTeamBySession: Object.fromEntries(
          Object.entries(state.memberTeamBySession).map(([sessionId, memberTeam]) => [
            sessionId,
            memberTeam && teamMatchesLifecycle(
              memberTeam,
              teamName,
              leadSessionId,
              identity,
            )
              ? {
                  ...memberTeam,
                  members: memberTeam.members.map((member) => ({
                    ...member,
                    status: 'completed' as const,
                  })),
                }
              : memberTeam,
          ]),
        ),
        teamNameBySession,
        activeTeamStartedAtBySession,
        workbenchesBySession,
      }
    })
    const completedTeam = get().activeTeam
    if (completedTeam?.name === teamName) {
      syncTeamMemberSessions(
        completedTeam,
        latestWorkbenchSnapshotForTeam(get().workbenchesBySession, completedTeam),
      )
    }
  },
}))
