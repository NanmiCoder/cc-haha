import type { ApiClient } from './client'

export type GitPrLifecycleState =
  | 'default_clean'
  | 'branch_local'
  | 'branch_merged_local'
  | 'pr_draft'
  | 'pr_open_pending'
  | 'pr_ci_failed'
  | 'pr_open_conflict'
  | 'pr_open_ready'
  | 'pr_merged'
  | 'pr_closed'

export type GitPrCiStatus = 'failing' | 'pending' | 'passing' | 'none'

export type GitPrCheckStatus =
  | 'passing'
  | 'failing'
  | 'pending'
  | 'skipped'
  | 'neutral'
  | 'unknown'

export type GitPrCheckItem = {
  name: string
  status: GitPrCheckStatus
  detailsUrl: string | null
  workflow: string | null
}

export type GitPrCheckSummary = {
  total: number
  passed: number
  failed: number
  pending: number
  failedNames: string[]
}

export type GitPrPullRequestInfo = {
  number: number
  url: string
  title: string
  state: 'open' | 'merged' | 'closed'
  isDraft: boolean
  baseBranch: string
  headBranch: string
  headSha: string | null
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null
  mergeStateStatus: string | null
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  canMerge: boolean
  ciStatus: GitPrCiStatus
  checks: GitPrCheckItem[]
  checksSummary: GitPrCheckSummary
  mergedAt: string | null
}

export type SessionGitPrStatus = {
  sessionId: string
  workDir: string
  isGitRepo: boolean
  branch: string | null
  defaultBranch: string | null
  isDefaultBranch: boolean
  isDetachedHead: boolean
  headSha: string | null
  dirtyFiles: number
  ahead: number
  behind: number
  mergedLocally: boolean
  repoFullName: string | null
  state: GitPrLifecycleState
  pr: GitPrPullRequestInfo | null
  updatedAt: number
  ghAvailable: boolean
}

export type GitPrBadgeTone =
  | 'neutral'
  | 'draft'
  | 'info'
  | 'ok'
  | 'attn'
  | 'err'
  | 'merged'
  | 'closed'

export type GitPrBadgeIcon =
  | 'branch'
  | 'pr'
  | 'prDraft'
  | 'prClosed'
  | 'merge'
  | 'ciRunning'
  | 'ciFailed'
  | 'conflict'

export type GitPrBadgeModel = {
  tone: GitPrBadgeTone
  icon: GitPrBadgeIcon
  label: string
  statusLabel: string
  detail: string | null
  mono?: boolean
  strikeThrough?: boolean
}

/** Matches server MAX_GIT_PR_STATUS_BATCH (50 IDs per request). */
export const GIT_PR_BATCH_SIZE = 50

export function isPrMergeConflict(
  pr: GitPrPullRequestInfo | null | undefined,
): boolean {
  return Boolean(
    pr && (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY'),
  )
}

export function isPrChangesRequestedOnly(
  pr: GitPrPullRequestInfo | null | undefined,
): boolean {
  return Boolean(
    pr && pr.reviewDecision === 'CHANGES_REQUESTED' && !isPrMergeConflict(pr),
  )
}

export function sanitizeExternalHttpUrl(
  raw: string | null | undefined,
): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export async function fetchGitPrStatuses(
  client: ApiClient,
  sessionIds: readonly string[],
  options?: { force?: boolean; signal?: AbortSignal },
): Promise<Record<string, SessionGitPrStatus>> {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const raw of sessionIds) {
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    unique.push(id)
  }
  if (!unique.length) return {}

  const merged: Record<string, SessionGitPrStatus> = {}
  for (let offset = 0; offset < unique.length; offset += GIT_PR_BATCH_SIZE) {
    if (options?.signal?.aborted) break
    const chunk = unique.slice(offset, offset + GIT_PR_BATCH_SIZE)
    const response = await client.post<{
      statuses?: Record<string, SessionGitPrStatus>
    }>(
      '/api/sessions/git-pr-status',
      {
        sessionIds: chunk,
        ...(options?.force ? { force: true } : {}),
      },
      options?.signal ? { signal: options.signal } : undefined,
    )
    if (response?.statuses && typeof response.statuses === 'object') {
      Object.assign(merged, response.statuses)
    }
  }
  return merged
}

export type SessionWorktreeInfo = {
  name: string | null
  path: string
}

export type GitPrBadgeOptions = {
  isWorktree?: boolean
  /** Project-header presentation suppresses per-session cleanup hints like "可归档". */
  scope?: 'session' | 'project'
}

export type GitPrSessionLike = {
  id: string
  workDir?: string | null
  projectRoot?: string | null
  modifiedAt?: string | null
}

export type ProjectMainGitPrResolution<T extends GitPrSessionLike = GitPrSessionLike> = {
  status: SessionGitPrStatus
  targetSession: T
}

export function normalizeGitPrWorkDirKey(pathLike: string | null | undefined): string {
  if (!pathLike) return ''
  const trimmed = pathLike.trim()
  if (!trimmed) return ''
  const slashes = trimmed.replace(/\\/g, '/')
  const normalized = slashes.replace(/\/+$/, '') || slashes
  const withoutPrivate = normalized.replace(/^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/, '')
  return /^[A-Za-z]:(?:\/|$)/.test(withoutPrivate) ? withoutPrivate.toLowerCase() : withoutPrivate
}

function normalizePathForCompare(pathLike: string): string {
  return pathLike.replace(/\\/g, '/').replace(/\/+$/, '')
}

function stripPrivateAlias(pathLike: string): string {
  return pathLike.replace(/^\/private(?=\/(?:var|tmp|etc)(?:\/|$))/, '')
}

function isSameOrChildPath(childPath: string, parentPath: string): boolean {
  const child = stripPrivateAlias(normalizePathForCompare(childPath))
  const parent = stripPrivateAlias(normalizePathForCompare(parentPath))
  return child === parent || child.startsWith(`${parent}/`)
}

function pathBasename(pathLike: string): string | null {
  const normalized = normalizePathForCompare(pathLike)
  const segments = normalized.split('/').filter(Boolean)
  return segments[segments.length - 1] ?? null
}

export function isWorktreeSession(
  session: { projectRoot?: string | null; workDir?: string | null } | null | undefined,
): boolean {
  if (!session?.workDir) return false
  if (/[\\/]\.claude[\\/]worktrees[\\/]/.test(session.workDir)) return true
  if (!session.projectRoot || session.workDir === session.projectRoot) return false
  return !isSameOrChildPath(session.workDir, session.projectRoot)
}

export function getSessionWorktreeInfo(
  session: { projectRoot?: string | null; workDir?: string | null } | null | undefined,
): SessionWorktreeInfo | null {
  if (!isWorktreeSession(session) || !session?.workDir) return null
  const match = session.workDir.match(/[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/)
  return {
    name: match?.[1] ?? pathBasename(session.workDir),
    path: session.workDir,
  }
}

export function formatGitPrBadge(
  status: SessionGitPrStatus | null | undefined,
  options?: GitPrBadgeOptions,
): GitPrBadgeModel | null {
  if (!status || !status.isGitRepo) {
    return null
  }
  if (status.state === 'default_clean') {
    if (!options?.isWorktree || !status.branch) return null
    return {
      tone: 'neutral',
      icon: 'branch',
      label: status.branch,
      statusLabel: '本地分支',
      detail: null,
      mono: true,
    }
  }

  const pr = status.pr
  switch (status.state) {
    case 'pr_ci_failed': {
      const failCount = pr?.checksSummary.failed ?? 0
      const statusLabel = failCount > 1 ? `CI 失败 (${failCount})` : 'CI 失败'
      return {
        tone: 'err',
        icon: 'ciFailed',
        label: pr ? `#${pr.number} · ${statusLabel}` : statusLabel,
        statusLabel,
        detail: null,
      }
    }

    case 'pr_open_conflict': {
      const isReviewOnly = isPrChangesRequestedOnly(pr)
      const statusLabel = isReviewOnly ? '需修改' : '有冲突'
      return {
        tone: 'attn',
        icon: 'conflict',
        label: pr ? `#${pr.number} · ${statusLabel}` : statusLabel,
        statusLabel,
        detail: null,
      }
    }

    case 'pr_open_pending': {
      const total = pr?.checksSummary.total ?? 0
      const passed = pr?.checksSummary.passed ?? 0
      const statusLabel = total > 0 ? `CI ${passed}/${total}` : 'CI 运行中'
      return {
        tone: 'info',
        icon: 'ciRunning',
        label: pr ? `#${pr.number} · ${statusLabel}` : statusLabel,
        statusLabel,
        detail: null,
      }
    }

    case 'pr_open_ready': {
      if (pr?.canMerge) {
        const statusLabel = '可合并'
        return {
          tone: 'ok',
          icon: 'pr',
          label: `#${pr.number} · ${statusLabel}`,
          statusLabel,
          detail: null,
        }
      }
      if (pr?.reviewDecision === 'APPROVED') {
        const statusLabel = '已批准'
        return {
          tone: 'ok',
          icon: 'pr',
          label: `#${pr.number} · ${statusLabel}`,
          statusLabel,
          detail: null,
        }
      }
      if (pr?.ciStatus === 'passing') {
        const statusLabel = 'CI 通过'
        return {
          tone: 'ok',
          icon: 'pr',
          label: `#${pr.number} · ${statusLabel}`,
          statusLabel,
          detail: null,
        }
      }
      if (pr?.reviewDecision === 'REVIEW_REQUIRED') {
        const statusLabel = '待评审'
        return {
          tone: 'info',
          icon: 'pr',
          label: `#${pr.number} · ${statusLabel}`,
          statusLabel,
          detail: null,
        }
      }
      const statusLabel = '开启中'
      return {
        tone: 'neutral',
        icon: 'pr',
        label: pr ? `#${pr.number} · ${statusLabel}` : statusLabel,
        statusLabel,
        detail: null,
      }
    }

    case 'pr_draft': {
      const statusLabel = '草稿'
      return {
        tone: 'draft',
        icon: 'prDraft',
        label: pr ? `#${pr.number} ${statusLabel}` : statusLabel,
        statusLabel,
        detail: null,
      }
    }

    case 'pr_merged': {
      const statusLabel = '已合并'
      return {
        tone: 'merged',
        icon: 'merge',
        label: pr ? `#${pr.number} · ${statusLabel}` : statusLabel,
        statusLabel,
        detail:
          options?.scope !== 'project' && status.dirtyFiles === 0 ? '可归档' : null,
      }
    }

    case 'branch_merged_local': {
      const statusLabel = status.defaultBranch
        ? `已合入 ${status.defaultBranch}`
        : '已合并'
      return {
        tone: 'merged',
        icon: 'merge',
        label: statusLabel,
        statusLabel,
        detail: '本地',
      }
    }

    case 'pr_closed': {
      const statusLabel = '已关闭'
      return {
        tone: 'closed',
        icon: 'prClosed',
        label: pr ? `#${pr.number} · ${statusLabel}` : statusLabel,
        statusLabel,
        detail: null,
        strikeThrough: true,
      }
    }

    case 'branch_local': {
      return {
        tone: 'neutral',
        icon: 'branch',
        label: status.branch || '本地分支',
        statusLabel: '本地分支',
        detail: null,
        mono: Boolean(status.branch),
      }
    }

    default:
      return null
  }
}

export function buildFixCiPrompt(status: SessionGitPrStatus): string | null {
  if (!status.pr || status.pr.state !== 'open' || status.pr.ciStatus !== 'failing') {
    return null
  }
  const checks = status.pr.checksSummary.failedNames.join(', ') || 'CI 失败'
  return `PR #${status.pr.number}（${status.pr.url}）的 CI 检查失败（${checks}）。请查看失败日志定位根因、完成修复并验证通过后推送。`
}

export function buildResolveConflictPrompt(
  status: SessionGitPrStatus,
): string | null {
  if (!status.pr || status.pr.state !== 'open' || !isPrMergeConflict(status.pr)) {
    return null
  }
  return `PR #${status.pr.number}（${status.pr.url}）与 ${status.pr.baseBranch} 存在合并冲突。请同步 ${status.pr.baseBranch}、解决冲突并验证通过后推送。`
}

export function buildAddressReviewPrompt(
  status: SessionGitPrStatus,
): string | null {
  if (
    !status.pr ||
    status.pr.state !== 'open' ||
    !isPrChangesRequestedOnly(status.pr)
  ) {
    return null
  }
  return `PR #${status.pr.number}（${status.pr.url}）收到了评审修改意见。请查看具体评审评论、完成修改并验证通过后推送。`
}

function sessionModifiedTimestamp(session: GitPrSessionLike): number {
  const ts = Date.parse(session.modifiedAt ?? '')
  return Number.isFinite(ts) ? ts : 0
}

export function pickPrimaryMainWorkspaceSession<T extends GitPrSessionLike>(
  sessions: readonly T[],
  options?: {
    activeSessionId?: string | null
    runningSessionIds?: ReadonlySet<string>
  },
): T | null {
  let best: T | null = null
  let bestRank = -1
  let bestTs = -1

  for (const session of sessions) {
    if (isWorktreeSession(session)) continue
    const rank =
      options?.activeSessionId && session.id === options.activeSessionId
        ? 2
        : options?.runningSessionIds?.has(session.id)
          ? 1
          : 0
    const ts = sessionModifiedTimestamp(session)
    if (!best || rank > bestRank || (rank === bestRank && ts > bestTs)) {
      best = session
      bestRank = rank
      bestTs = ts
    }
  }

  return best
}

export function resolveProjectMainGitPrStatus<T extends GitPrSessionLike>(
  sessions: readonly T[],
  statusesBySessionId: Record<string, SessionGitPrStatus> | undefined,
  options?: {
    projectWorkDir?: string | null
    activeSessionId?: string | null
    runningSessionIds?: ReadonlySet<string>
  },
): ProjectMainGitPrResolution<T> | null {
  if (!statusesBySessionId) return null
  const mainSessions = sessions.filter((session) => !isWorktreeSession(session))
  if (mainSessions.length === 0) return null

  const targetSession = pickPrimaryMainWorkspaceSession(mainSessions, options)
  if (!targetSession) return null

  const projectWorkDirKey = normalizeGitPrWorkDirKey(options?.projectWorkDir)
  let bestStatus: SessionGitPrStatus | null = null
  let bestScore = -1
  let bestUpdatedAt = -1
  let bestIsTarget = false

  for (const session of mainSessions) {
    const candidate = statusesBySessionId[session.id]
    if (!candidate) continue
    const matchesProjectRoot =
      Boolean(projectWorkDirKey) && normalizeGitPrWorkDirKey(candidate.workDir) === projectWorkDirKey
    const isMaterializedCheckout = candidate.headSha !== null
    const isTarget = session.id === targetSession.id
    const score = (matchesProjectRoot ? 2 : 0) + (isMaterializedCheckout ? 1 : 0)

    if (
      !bestStatus ||
      score > bestScore ||
      (score === bestScore && candidate.updatedAt > bestUpdatedAt) ||
      (score === bestScore && candidate.updatedAt === bestUpdatedAt && isTarget && !bestIsTarget)
    ) {
      bestStatus = candidate
      bestScore = score
      bestUpdatedAt = candidate.updatedAt
      bestIsTarget = isTarget
    }
  }

  if (!bestStatus || !formatGitPrBadge(bestStatus, { isWorktree: false, scope: 'project' })) {
    return null
  }

  return {
    status: bestStatus,
    targetSession,
  }
}

export function selectSessionGitPrStatusesForFlatList<T extends GitPrSessionLike>(
  sessions: readonly T[],
  statusesBySessionId: Record<string, SessionGitPrStatus> | undefined,
  options?: {
    runningSessionIds?: ReadonlySet<string>
    excludedWorkDirKeys?: ReadonlySet<string>
  },
): Record<string, SessionGitPrStatus> {
  if (!statusesBySessionId || sessions.length === 0) return {}

  const selected: Record<string, SessionGitPrStatus> = {}
  type SharedCandidate = {
    session: T
    status: SessionGitPrStatus
    rank: number
    ts: number
    index: number
  }
  const sharedWinnerByWorkDir = new Map<string, SharedCandidate>()
  const freshestStatusByWorkDir = new Map<string, SessionGitPrStatus>()

  sessions.forEach((session, index) => {
    const status = statusesBySessionId[session.id]
    if (!status) return

    if (isWorktreeSession(session)) {
      selected[session.id] = status
      return
    }

    if (!formatGitPrBadge(status, { isWorktree: false })) return

    const workDirKey = normalizeGitPrWorkDirKey(
      status.workDir || session.workDir || session.projectRoot,
    )
    if (workDirKey && options?.excludedWorkDirKeys?.has(workDirKey)) {
      return
    }

    const groupKey = workDirKey || `session:${session.id}`
    const prevFreshest = freshestStatusByWorkDir.get(groupKey)
    if (!prevFreshest || status.updatedAt > prevFreshest.updatedAt) {
      freshestStatusByWorkDir.set(groupKey, status)
    }

    const rank = options?.runningSessionIds?.has(session.id) ? 1 : 0
    const ts = sessionModifiedTimestamp(session)
    const prev = sharedWinnerByWorkDir.get(groupKey)
    if (
      !prev ||
      rank > prev.rank ||
      (rank === prev.rank && ts > prev.ts) ||
      (rank === prev.rank && ts === prev.ts && index < prev.index)
    ) {
      sharedWinnerByWorkDir.set(groupKey, { session, status, rank, ts, index })
    }
  })

  for (const [groupKey, winner] of sharedWinnerByWorkDir.entries()) {
    const freshest = freshestStatusByWorkDir.get(groupKey) ?? winner.status
    selected[winner.session.id] =
      freshest.sessionId === winner.session.id
        ? freshest
        : { ...freshest, sessionId: winner.session.id }
  }

  return selected
}
