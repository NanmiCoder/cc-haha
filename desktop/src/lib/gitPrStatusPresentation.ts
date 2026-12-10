import type { SessionGitPrStatus } from '@/api/sessions'
import type { TranslationKey } from '@/i18n'

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string

export type GitPrVisualTone =
  | 'neutral'
  | 'draft'
  | 'info'
  | 'success'
  | 'warning'
  | 'danger'
  | 'merged'
  | 'closed'

export type GitPrIconKind =
  | 'branch'
  | 'pr'
  | 'prDraft'
  | 'prClosed'
  | 'merge'
  | 'ciRunning'
  | 'ciFailed'
  | 'conflict'

export type GitPrPillPresentation = {
  tone: GitPrVisualTone
  icon: GitPrIconKind
  pillText: string
  monoPillText: boolean
  secondaryText: string | null
  secondaryTone: GitPrVisualTone
  statusLabel: string
  strikeThrough?: boolean
}

export const GIT_PR_PILL_TONE_CLASSES: Record<GitPrVisualTone, string> = {
  neutral:
    'border border-[var(--color-border)] bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]',
  draft:
    'border border-dashed border-[var(--color-outline)] bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]',
  info:
    'border border-[var(--color-info-container)] bg-[var(--color-info-container)] text-[var(--color-on-info-container)]',
  success:
    'border border-[var(--color-success-container)] bg-[var(--color-success-container)] text-[var(--color-on-success-container)]',
  warning:
    'border border-[var(--color-warning-container)] bg-[var(--color-warning-container)] text-[var(--color-on-warning-container)]',
  danger:
    'border border-[var(--color-error-container)] bg-[var(--color-error-container)] text-[var(--color-on-error-container)] font-medium',
  merged:
    'border border-[var(--color-merged-container)] bg-[var(--color-merged-container)] text-[var(--color-on-merged-container)]',
  closed:
    'border border-[var(--color-border)] bg-[var(--color-surface-container)] text-[var(--color-text-tertiary)]',
}

export const GIT_PR_SECONDARY_TEXT_CLASSES: Record<GitPrVisualTone, string> = {
  neutral: 'text-[var(--color-text-tertiary)]',
  draft: 'text-[var(--color-text-tertiary)]',
  info: 'text-[var(--color-on-info-container)]',
  success: 'text-[var(--color-on-success-container)]',
  warning: 'text-[var(--color-on-warning-container)]',
  danger: 'text-[var(--color-on-error-container)] font-medium',
  merged: 'text-[var(--color-on-merged-container)]',
  closed: 'text-[var(--color-text-tertiary)]',
}

export function isPrMergeConflict(pr: SessionGitPrStatus['pr']): boolean {
  return Boolean(pr && (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY'))
}

export function isPrChangesRequestedOnly(pr: SessionGitPrStatus['pr']): boolean {
  return Boolean(pr && pr.reviewDecision === 'CHANGES_REQUESTED' && !isPrMergeConflict(pr))
}

export type GitPrPresentationOptions = {
  isWorktree?: boolean
  /** Project-header presentation suppresses per-session cleanup hints like "Clean"/"可归档". */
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

function isGitPrWorktreeSession(session: GitPrSessionLike | null | undefined): boolean {
  if (!session?.workDir) return false
  if (/[\\/]\.claude[\\/]worktrees[\\/]/.test(session.workDir)) return true
  if (!session.projectRoot) return false
  const workKey = normalizeGitPrWorkDirKey(session.workDir)
  const rootKey = normalizeGitPrWorkDirKey(session.projectRoot)
  if (!workKey || !rootKey || workKey === rootKey) return false
  if (rootKey === '/') return false
  return !workKey.startsWith(`${rootKey}/`)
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
    if (isGitPrWorktreeSession(session)) continue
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
  const mainSessions = sessions.filter((session) => !isGitPrWorktreeSession(session))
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

  if (!bestStatus || !shouldShowGitPrPill(bestStatus, { isWorktree: false })) {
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

    if (isGitPrWorktreeSession(session)) {
      selected[session.id] = status
      return
    }

    if (!shouldShowGitPrPill(status, { isWorktree: false })) return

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

export function shouldShowGitPrPill(
  status: SessionGitPrStatus | null | undefined,
  options?: GitPrPresentationOptions,
): boolean {
  if (!status || !status.isGitRepo) return false
  return status.state !== 'default_clean' || Boolean(options?.isWorktree && status.branch)
}

export function formatGitPrPillPresentation(
  status: SessionGitPrStatus,
  t: Translate,
  options?: GitPrPresentationOptions,
): GitPrPillPresentation | null {
  if (!shouldShowGitPrPill(status, options)) return null

  const pr = status.pr
  switch (status.state) {
    case 'default_clean': {
      return {
        tone: 'neutral',
        icon: 'branch',
        pillText: status.branch || t('sidebar.gitPr.localBranch'),
        monoPillText: Boolean(status.branch),
        secondaryText: null,
        secondaryTone: 'neutral',
        statusLabel: t('sidebar.gitPr.localBranch'),
      }
    }
    case 'pr_ci_failed': {
      const failCount = pr?.checksSummary.failed ?? 0
      const failText =
        failCount > 1
          ? t('sidebar.gitPr.ciFailedCount', { count: failCount })
          : t('sidebar.gitPr.ciFailed')
      return {
        tone: 'danger',
        icon: 'ciFailed',
        pillText: pr ? `#${pr.number}` : failText,
        monoPillText: Boolean(pr),
        secondaryText: pr ? failText : null,
        secondaryTone: 'danger',
        statusLabel: failText,
      }
    }

    case 'pr_open_pending': {
      const total = pr?.checksSummary.total ?? 0
      const passed = pr?.checksSummary.passed ?? 0
      const ciText =
        total > 0
          ? t('sidebar.gitPr.ciRunning', { passed, total })
          : t('sidebar.gitPr.ciPending')
      return {
        tone: 'info',
        icon: 'ciRunning',
        pillText: pr ? `#${pr.number}` : ciText,
        monoPillText: Boolean(pr),
        secondaryText: pr ? ciText : null,
        secondaryTone: 'info',
        statusLabel: ciText,
      }
    }

    case 'pr_open_conflict': {
      const isReviewChange = isPrChangesRequestedOnly(pr)
      const label = t(isReviewChange ? 'sidebar.gitPr.changesRequested' : 'sidebar.gitPr.conflict')
      return {
        tone: 'warning',
        icon: 'conflict',
        pillText: pr ? `#${pr.number} · ${label}` : label,
        monoPillText: false,
        secondaryText: null,
        secondaryTone: 'warning',
        statusLabel: label,
      }
    }

    case 'pr_open_ready': {
      if (pr?.canMerge) {
        const label = t('sidebar.gitPr.readyToMerge')
        return {
          tone: 'success',
          icon: 'pr',
          pillText: `#${pr.number} · ${label}`,
          monoPillText: false,
          secondaryText: null,
          secondaryTone: 'success',
          statusLabel: label,
        }
      }
      if (pr?.ciStatus === 'passing') {
        const label = t('sidebar.gitPr.ciPassing')
        return {
          tone: 'success',
          icon: 'pr',
          pillText: `#${pr.number} · ${label}`,
          monoPillText: false,
          secondaryText: null,
          secondaryTone: 'success',
          statusLabel: label,
        }
      }
      if (pr?.reviewDecision === 'REVIEW_REQUIRED') {
        const label = t('sidebar.gitPr.reviewRequired')
        return {
          tone: 'info',
          icon: 'pr',
          pillText: `#${pr.number} · ${label}`,
          monoPillText: false,
          secondaryText: null,
          secondaryTone: 'info',
          statusLabel: label,
        }
      }
      const label = t('sidebar.gitPr.open')
      return {
        tone: 'neutral',
        icon: 'pr',
        pillText: pr ? `#${pr.number} · ${label}` : label,
        monoPillText: false,
        secondaryText: null,
        secondaryTone: 'neutral',
        statusLabel: label,
      }
    }

    case 'pr_draft': {
      const draftLabel = t('sidebar.gitPr.draft')
      return {
        tone: 'draft',
        icon: 'prDraft',
        pillText: pr ? `#${pr.number} ${draftLabel}` : draftLabel,
        monoPillText: false,
        secondaryText: null,
        secondaryTone: 'neutral',
        statusLabel: draftLabel,
      }
    }

    case 'pr_merged': {
      const mergedLabel = t('sidebar.gitPr.merged')
      return {
        tone: 'merged',
        icon: 'merge',
        pillText: pr ? `#${pr.number} · ${mergedLabel}` : mergedLabel,
        monoPillText: false,
        secondaryText:
          options?.scope !== 'project' && status.dirtyFiles === 0
            ? t('sidebar.gitPr.cleanUpHint')
            : null,
        secondaryTone: 'merged',
        statusLabel: mergedLabel,
      }
    }

    case 'branch_merged_local': {
      const label = status.defaultBranch
        ? t('sidebar.gitPr.mergedInto', { branch: status.defaultBranch })
        : t('sidebar.gitPr.merged')
      return {
        tone: 'merged',
        icon: 'merge',
        pillText: label,
        monoPillText: false,
        secondaryText: t('sidebar.gitPr.localMergedTag'),
        secondaryTone: 'merged',
        statusLabel: label,
      }
    }

    case 'pr_closed': {
      const closedLabel = t('sidebar.gitPr.closed')
      return {
        tone: 'closed',
        icon: 'prClosed',
        pillText: pr ? `#${pr.number} · ${closedLabel}` : closedLabel,
        monoPillText: false,
        secondaryText: null,
        secondaryTone: 'closed',
        statusLabel: closedLabel,
        strikeThrough: true,
      }
    }

    case 'branch_local': {
      return {
        tone: 'neutral',
        icon: 'branch',
        pillText: status.branch || t('sidebar.gitPr.localBranch'),
        monoPillText: Boolean(status.branch),
        secondaryText: null,
        secondaryTone: 'neutral',
        statusLabel: t('sidebar.gitPr.localBranch'),
      }
    }

    default:
      return null
  }
}

export function buildFixCiPrompt(status: SessionGitPrStatus, t: Translate): string | null {
  if (!status.pr) return null
  const checks = status.pr.checksSummary.failedNames.join(', ') || t('sidebar.gitPr.ciFailed')
  return t('sidebar.gitPr.fixCiPrompt', {
    number: status.pr.number,
    url: status.pr.url,
    checks,
  })
}

export function buildResolveConflictPrompt(status: SessionGitPrStatus, t: Translate): string | null {
  if (!status.pr || !isPrMergeConflict(status.pr)) return null
  return t('sidebar.gitPr.resolveConflictPrompt', {
    number: status.pr.number,
    url: status.pr.url,
    base: status.pr.baseBranch,
  })
}

export function buildAddressReviewPrompt(status: SessionGitPrStatus, t: Translate): string | null {
  if (!status.pr || !isPrChangesRequestedOnly(status.pr)) return null
  return t('sidebar.gitPr.addressReviewPrompt', {
    number: status.pr.number,
    url: status.pr.url,
  })
}
