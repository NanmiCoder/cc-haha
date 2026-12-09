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
        secondaryText: status.dirtyFiles === 0 ? t('sidebar.gitPr.cleanUpHint') : null,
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
