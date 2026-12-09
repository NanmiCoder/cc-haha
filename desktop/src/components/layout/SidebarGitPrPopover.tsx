import { useRef } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  GitBranch,
  GitFork,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  MessageSquareCode,
  RefreshCw,
  Wrench,
  XCircle,
} from 'lucide-react'
import type { SessionGitPrStatus } from '@/api/sessions'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { IconButton } from '@/components/ui/IconButton'
import { Spinner } from '@/components/ui/Spinner'
import { useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissable } from '@/hooks/useDismissable'
import type { TranslationKey } from '@/i18n'
import { openExternalHttpUrl } from '@/lib/docsLinks'
import {
  formatGitPrPillPresentation,
  GIT_PR_PILL_TONE_CLASSES,
  isPrChangesRequestedOnly,
  isPrMergeConflict,
  type GitPrIconKind,
} from '@/lib/gitPrStatusPresentation'

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string

const ICON_STROKE = 1.75
const POPOVER_WIDTH = 304
const VIEWPORT_MARGIN = 12
const HORIZONTAL_GAP = 10

export function GitPrStatusIcon({
  kind,
  size = 11,
  className = 'flex-shrink-0',
}: {
  kind: GitPrIconKind
  size?: number
  className?: string
}) {
  switch (kind) {
    case 'ciRunning':
      return <Spinner size={size} className={className} />
    case 'ciFailed':
      return <XCircle size={size} strokeWidth={ICON_STROKE} className={className} aria-hidden="true" />
    case 'conflict':
      return <AlertTriangle size={size} strokeWidth={ICON_STROKE} className={className} aria-hidden="true" />
    case 'merge':
      return <GitMerge size={size} strokeWidth={ICON_STROKE} className={className} aria-hidden="true" />
    case 'prDraft':
      return <GitPullRequestDraft size={size} strokeWidth={ICON_STROKE} className={className} aria-hidden="true" />
    case 'prClosed':
      return <GitPullRequestClosed size={size} strokeWidth={ICON_STROKE} className={className} aria-hidden="true" />
    case 'pr':
      return <GitPullRequest size={size} strokeWidth={ICON_STROKE} className={className} aria-hidden="true" />
    case 'branch':
    default:
      return <GitBranch size={size} strokeWidth={ICON_STROKE} className={className} aria-hidden="true" />
  }
}

export type SidebarGitPrPopoverWorktree = {
  name: string | null
  path: string
}

export type SidebarGitPrPopoverProps = {
  open: boolean
  sessionTitle: string
  status: SessionGitPrStatus
  worktree?: SidebarGitPrPopoverWorktree | null
  anchorRect: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>
  preferLeft?: boolean
  isRefreshing?: boolean
  canArchive?: boolean
  onMouseEnter?: () => void
  onMouseLeave?: () => void
  onDismiss: () => void
  onRefresh: () => void
  onFixCi?: () => void
  onResolveConflict?: () => void
  onAddressReview?: () => void
  onArchiveSession?: () => void
  t: Translate
}

export function SidebarGitPrPopover({
  open,
  sessionTitle,
  status,
  worktree = null,
  anchorRect,
  preferLeft = false,
  isRefreshing = false,
  canArchive = false,
  onMouseEnter,
  onMouseLeave,
  onDismiss,
  onRefresh,
  onFixCi,
  onResolveConflict,
  onAddressReview,
  onArchiveSession,
  t,
}: SidebarGitPrPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null)

  useDismissable({
    open,
    refs: [popoverRef],
    onDismiss,
    closeOnViewportChange: true,
  })

  const anchoredPosition = useAnchoredPosition({
    open,
    anchorRect,
    floatingRef: popoverRef,
    placement: preferLeft ? 'left-start' : 'right-start',
    offset: HORIZONTAL_GAP,
    viewportMargin: VIEWPORT_MARGIN,
    flip: true,
    shift: true,
    clampHeight: true,
  })

  if (!open) return null

  const presentation = formatGitPrPillPresentation(status, t, { isWorktree: Boolean(worktree) })
  const pr = status.pr
  const checksSummary = pr?.checksSummary
  const visibleChecks = pr?.checks.slice(0, 6) ?? []

  const showFixCi = status.state === 'pr_ci_failed' && Boolean(onFixCi) && Boolean(pr)
  const showResolveConflict =
    status.state === 'pr_open_conflict' && isPrMergeConflict(pr) && Boolean(onResolveConflict)
  const showAddressReview =
    status.state === 'pr_open_conflict' && isPrChangesRequestedOnly(pr) && Boolean(onAddressReview)
  const showArchive =
    (status.state === 'pr_merged' || status.state === 'branch_merged_local' || status.state === 'pr_closed') &&
    Boolean(onArchiveSession)
  const hasActions = showFixCi || showResolveConflict || showAddressReview || showArchive || Boolean(pr)

  const content = (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={t('sidebar.gitPr.detailsTitle')}
      data-testid="sidebar-git-pr-popover"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onClick={(event) => event.stopPropagation()}
      style={{
        ...anchoredPosition.style,
        width: POPOVER_WIDTH,
      }}
      className="dropdown-glass popover-motion fixed z-[var(--z-popover)] overflow-y-auto rounded-[var(--radius-xl)] p-3 text-[var(--color-text-primary)] [-webkit-app-region:no-drag]"
    >
      <div className="flex items-start justify-between gap-2 pb-2 border-b border-[var(--color-border)]">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-semibold leading-5 text-[var(--color-text-primary)]">
            {sessionTitle}
          </div>
          {status.branch && (
            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-[var(--color-text-secondary)]">
              <GitBranch size={11} strokeWidth={ICON_STROKE} className="flex-shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
              <span className="min-w-0 truncate font-mono">{status.branch}</span>
              {status.defaultBranch && status.branch !== status.defaultBranch && (
                <span className="flex-shrink-0 font-mono text-[var(--color-text-tertiary)]">
                  → {status.defaultBranch}
                </span>
              )}
              <CopyButton
                text={status.branch}
                label={t('sidebar.gitPr.copyBranch')}
                copiedLabel={t('common.copied')}
                displayLabel={<Copy size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                displayCopiedLabel={<Check size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-[var(--radius-xs)] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
              />
            </div>
          )}
          {worktree && (
            <div
              data-testid="sidebar-git-pr-popover-worktree"
              className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[var(--color-text-secondary)]"
            >
              <GitFork size={11} strokeWidth={ICON_STROKE} className="flex-shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
              <span className="flex-shrink-0 rounded-[var(--radius-xs)] border border-[var(--color-border)] bg-[var(--color-surface-container-high)] px-1 py-0.5 text-[11px] font-medium leading-none text-[var(--color-text-secondary)]">
                {t('sidebar.worktree')}
              </span>
              <span className="min-w-0 flex-1 truncate font-mono" title={worktree.path}>
                {worktree.name || worktree.path}
              </span>
              <CopyButton
                text={worktree.path}
                label={t('sidebar.gitPr.copyWorktreePath')}
                copiedLabel={t('common.copied')}
                displayLabel={<Copy size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                displayCopiedLabel={<Check size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-[var(--radius-xs)] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
              />
            </div>
          )}
        </div>
        <IconButton
          icon={<RefreshCw size={13} strokeWidth={ICON_STROKE} className={isRefreshing ? 'animate-spin' : undefined} aria-hidden="true" />}
          label={t('sidebar.gitPr.refresh')}
          size="2xs"
          tone="muted"
          onClick={onRefresh}
        />
      </div>

      {presentation && (
        <div className={hasActions ? 'py-2.5 border-b border-[var(--color-border)]' : 'pt-2.5'}>
          <div className="flex items-center justify-between gap-2">
            <span
              className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-sm)] px-1.5 py-0.5 text-[11px] leading-4 ${GIT_PR_PILL_TONE_CLASSES[presentation.tone]}`}
            >
              <GitPrStatusIcon kind={presentation.icon} size={11} />
              <span className={presentation.monoPillText ? 'truncate font-mono' : 'truncate'}>
                {pr ? `#${pr.number} · ${presentation.statusLabel}` : presentation.pillText}
              </span>
            </span>
            {checksSummary && checksSummary.total > 0 && (
              <span className="flex-shrink-0 text-[11px] tabular-nums text-[var(--color-text-tertiary)]">
                {t('sidebar.gitPr.checksCount', { passed: checksSummary.passed, total: checksSummary.total })}
              </span>
            )}
          </div>

          {pr && (
            <div className="mt-1.5 line-clamp-2 text-[12px] leading-4 text-[var(--color-text-secondary)]">
              {pr.title}
            </div>
          )}

          {checksSummary && checksSummary.total > 0 && (
            <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-container-high)]">
              {checksSummary.passed > 0 && (
                <div
                  style={{ flexGrow: checksSummary.passed }}
                  className="h-full bg-[var(--color-success)]"
                />
              )}
              {checksSummary.failed > 0 && (
                <div
                  style={{ flexGrow: checksSummary.failed }}
                  className="h-full bg-[var(--color-error)]"
                />
              )}
              {checksSummary.pending > 0 && (
                <div
                  style={{ flexGrow: checksSummary.pending }}
                  className="h-full bg-[var(--color-info)]"
                />
              )}
            </div>
          )}

          {visibleChecks.length > 0 && (
            <div className="mt-2 flex flex-col gap-1">
              {visibleChecks.map((check) => {
                const isFailing = check.status === 'failing'
                const isPending = check.status === 'pending'
                const rowClass = isFailing
                  ? 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                  : 'bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]'
                return (
                  <div
                    key={check.name}
                    className={`flex items-center justify-between gap-1.5 rounded-[var(--radius-xs)] px-2 py-1 text-[11px] ${rowClass}`}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {isFailing ? (
                        <XCircle size={11} strokeWidth={ICON_STROKE} className="flex-shrink-0" aria-hidden="true" />
                      ) : isPending ? (
                        <Spinner size={11} className="flex-shrink-0 text-[var(--color-info)]" />
                      ) : (
                        <CheckCircle2 size={11} strokeWidth={ICON_STROKE} className="flex-shrink-0 text-[var(--color-success)]" aria-hidden="true" />
                      )}
                      <span className="truncate font-mono">{check.name}</span>
                    </span>
                    {check.detailsUrl && (
                      <IconButton
                        icon={<ExternalLink size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                        label={t('sidebar.gitPr.openCheckLog', { name: check.name })}
                        size="2xs"
                        tone={isFailing ? 'danger' : 'muted'}
                        className={
                          isFailing
                            ? '!text-[var(--color-on-error-container)] hover:bg-[var(--color-error-soft-hover)]'
                            : undefined
                        }
                        onClick={() => void openExternalHttpUrl(check.detailsUrl!)}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {(status.dirtyFiles > 0 || status.ahead > 0 || status.behind > 0) && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-[var(--color-text-tertiary)]">
              {status.dirtyFiles > 0 && (
                <span>{t('sidebar.gitPr.dirtyFiles', { count: status.dirtyFiles })}</span>
              )}
              {status.ahead > 0 && (
                <span>{t('sidebar.gitPr.commitsAhead', { count: status.ahead })}</span>
              )}
              {status.behind > 0 && (
                <span>{t('sidebar.gitPr.commitsBehind', { count: status.behind })}</span>
              )}
            </div>
          )}
        </div>
      )}

      {hasActions && (
        <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
          {showFixCi && (
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                onFixCi?.()
                onDismiss()
              }}
            >
              <Wrench size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {t('sidebar.gitPr.fixCiAction')}
            </Button>
          )}
          {showResolveConflict && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                onResolveConflict?.()
                onDismiss()
              }}
            >
              <Wrench size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {t('sidebar.gitPr.resolveConflictAction')}
            </Button>
          )}
          {showAddressReview && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                onAddressReview?.()
                onDismiss()
              }}
            >
              <MessageSquareCode size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {t('sidebar.gitPr.addressReviewAction')}
            </Button>
          )}
          {showArchive && (
            <Button
              size="sm"
              variant="secondary"
              disabled={!canArchive}
              onClick={() => {
                onArchiveSession?.()
                onDismiss()
              }}
            >
              <Archive size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {t('sidebar.archiveSession')}
            </Button>
          )}
          {pr && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void openExternalHttpUrl(pr.url)
                onDismiss()
              }}
            >
              <ExternalLink size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />
              {t('sidebar.gitPr.openPr')}
            </Button>
          )}
        </div>
      )}
    </div>
  )

  return createPortal(content, document.body)
}
