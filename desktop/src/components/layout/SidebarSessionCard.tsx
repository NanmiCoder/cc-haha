import { Check, Ellipsis, Folder, GitBranch, GitFork, Info, Pin } from 'lucide-react'
import type { SessionGitPrStatus } from '@/api/sessions'
import { ModelBrandIcon } from '@/components/composite/ModelBrandIcon'
import { SessionScheduleMark } from '@/components/tasks/SessionScheduleMark'
import { IconButton } from '@/components/ui/IconButton'
import { Spinner } from '@/components/ui/Spinner'
import { ANTIGRAVITY_ACP_PROVIDER_ID } from '@/constants/antigravityAcp'
import { formatRelativeTime } from '@/lib/formatRelativeTime'
import {
  formatGitPrPillPresentation,
  GIT_PR_PILL_TONE_CLASSES,
  GIT_PR_SECONDARY_TEXT_CLASSES,
} from '@/lib/gitPrStatusPresentation'
import { getSessionWorkspaceState } from '@/lib/sessionWorkspace'
import type { TranslationKey } from '@/i18n'
import type { SessionListItem } from '@/types/session'
import { SessionAttentionMark } from './SessionAttentionMark'
import { GitPrStatusIcon } from './SidebarGitPrPopover'
import { getSessionWorktreeName, isWorktreeSession } from './sidebarTaskGroups'

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string

/** V6C raised glass active highlight on the frosted sidebar surface. */
const SIDEBAR_ROW_RAISED =
  'v6c-raised text-[var(--color-text-primary)]'

const ICON_STROKE = 1.75

export type SidebarSessionCardProps = {
  session: SessionListItem
  variant: 'project' | 'task'
  /** Owning project/workspace label, displayed on Line 1 in task view. */
  workspaceLabel?: string
  isPinned?: boolean
  isActive: boolean
  isSelected: boolean
  isRunning: boolean
  needsAttention: boolean
  isBatchMode: boolean
  gitPrStatus?: SessionGitPrStatus | null
  isGitPrPopoverOpen?: boolean
  onGitPrHoverStart?: (session: SessionListItem, anchorRect: DOMRect) => void
  onGitPrHoverEnd?: () => void
  onGitPrOpenPopover?: (session: SessionListItem, anchorRect: DOMRect) => void
  onClick: (event: React.MouseEvent, session: SessionListItem) => void
  onContextMenu: (event: React.MouseEvent, sessionId: string) => void
  onOpenMenu?: (event: React.MouseEvent<HTMLButtonElement>, sessionId: string) => void
  t: Translate
}

/**
 * Adaptive thread card shared by project-grouped and time-bucketed sidebar views.
 *
 * - Task view: Line 1 shows project/workspace + live status/relative time
 *   (`tabular-nums`); Line 2 shows the thread title; Line 3 shows worktree /
 *   missing-dir metadata and collapses completely when empty.
 * - Project view: Line 1 shows the thread title + live status/relative time
 *   aligned under the project folder (`pl-8`); Line 2 shows worktree /
 *   missing-dir badges and collapses compactly when empty.
 * - Hovering or focusing (`focus-within`, Safari 15-safe) swaps the trailing
 *   relative time for a crisp quick-actions trigger with zero layout shift.
 */
export function SidebarSessionCard({
  session,
  variant,
  workspaceLabel,
  isPinned = false,
  isActive,
  isSelected,
  isRunning,
  needsAttention,
  isBatchMode,
  gitPrStatus,
  isGitPrPopoverOpen = false,
  onGitPrHoverStart,
  onGitPrHoverEnd,
  onGitPrOpenPopover,
  onClick,
  onContextMenu,
  onOpenMenu,
  t,
}: SidebarSessionCardProps) {
  const isAntigravity = session.runtimeProviderId === ANTIGRAVITY_ACP_PROVIDER_ID
  const isWorktree = isWorktreeSession(session)
  const isMissingDir = getSessionWorkspaceState(session) === 'missing'
  const worktreeName = isWorktree ? getSessionWorktreeName(session) : null
  const gitPrPresentation = gitPrStatus
    ? formatGitPrPillPresentation(gitPrStatus, t, { isWorktree })
    : null
  const hasMetadataRow = Boolean(gitPrPresentation) || isWorktree || isMissingDir
  const title = session.title || t('tabs.untitled')
  const showHoverSwap = Boolean(!isBatchMode && !needsAttention && onOpenMenu)
  const showGitPrDetailsTrigger = Boolean(
    gitPrPresentation && gitPrStatus && onGitPrOpenPopover && !isBatchMode,
  )

  const pinnedMark = isPinned ? (
    <span
      data-testid="sidebar-pinned-badge"
      title={t('sidebar.pinnedSessions')}
      className="inline-flex shrink-0 items-center text-[var(--color-text-tertiary)]"
    >
      <Pin size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />
    </span>
  ) : null

  const antigravityMark = isAntigravity ? (
    <span
      data-testid="sidebar-antigravity-badge"
      title={t('settings.providers.antigravity.name')}
      className="inline-flex shrink-0 items-center text-[var(--color-text-tertiary)]"
    >
      <ModelBrandIcon providerId={ANTIGRAVITY_ACP_PROVIDER_ID} size={12} />
    </span>
  ) : null

  const relativeTime = formatRelativeTime(session.modifiedAt, t)
  const updatedLabel = t('session.lastUpdated', { time: relativeTime })

  const stateClass = isSelected
    ? `sidebar-session-row--selected ${SIDEBAR_ROW_RAISED}${isActive ? ' v6c-active-bar' : ''} font-medium`
    : isActive
      ? `sidebar-session-row--active ${SIDEBAR_ROW_RAISED} v6c-active-bar font-medium`
      : 'sidebar-session-row--idle text-[var(--color-text-secondary)] hover:bg-[var(--color-sidebar-item-hover)] hover:text-[var(--color-text-primary)]'

  const metaSwapClass = showHoverSwap
    ? 'transition-opacity duration-150 group-hover/session-row:opacity-0 group-focus-within/session-row:opacity-0'
    : ''

  const statusMeta = (
    <span
      className={`ml-auto flex h-4 flex-shrink-0 items-center justify-end gap-1 whitespace-nowrap text-[11px] font-normal tabular-nums text-[var(--color-text-tertiary)] ${metaSwapClass}`}
      title={updatedLabel}
    >
      {needsAttention ? (
        <span className="flex min-w-0 items-center gap-1 font-medium text-[var(--color-on-warning-container)]">
          <SessionAttentionMark label={t('sidebar.sessionNeedsAttention')} />
          <span aria-hidden="true" className="max-w-[88px] truncate">
            {t('sidebar.sessionStatus.attention')}
          </span>
        </span>
      ) : (
        <>
          {isRunning && (
            <span
              className="inline-flex h-4 w-4 flex-shrink-0 items-center justify-center text-[var(--color-info)]"
              aria-label={t('sidebar.sessionRunning')}
              title={t('sidebar.sessionRunning')}
            >
              <Spinner size={12} />
            </span>
          )}
          <span className="flex-shrink-0">{relativeTime}</span>
        </>
      )}
    </span>
  )

  const metadataRow = hasMetadataRow ? (
    <span
      className={`mt-1 flex min-w-0 flex-wrap items-center gap-1.5 ${variant === 'task' ? 'order-3' : ''} ${showGitPrDetailsTrigger ? 'pr-5' : ''}`}
    >
      {(isWorktree || (gitPrPresentation && gitPrStatus)) ? (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
          {isWorktree ? (
            <span
              data-testid="sidebar-worktree-badge"
              className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-xs)] border border-[var(--color-border)] bg-[var(--color-surface-container-high)] px-1.5 py-0.5 text-[11px] font-medium leading-none text-[var(--color-text-secondary)]"
              title={worktreeName ? `${t('sidebar.worktree')} · ${worktreeName}` : t('sidebar.worktree')}
              onMouseEnter={
                gitPrPresentation && gitPrStatus
                  ? (event) => onGitPrHoverStart?.(session, event.currentTarget.getBoundingClientRect())
                  : undefined
              }
              onMouseLeave={gitPrPresentation && gitPrStatus ? () => onGitPrHoverEnd?.() : undefined}
            >
              <GitFork size={11} strokeWidth={ICON_STROKE} className="shrink-0" aria-hidden="true" />
              <span>{t('sidebar.worktree')}</span>
            </span>
          ) : null}
          {gitPrPresentation && gitPrStatus ? (
            <span
              data-testid="sidebar-git-pr-pill"
              data-git-pr-state={gitPrStatus.state}
              className="inline-flex min-w-0 max-w-full items-center gap-1.5"
              onMouseEnter={(event) => onGitPrHoverStart?.(session, event.currentTarget.getBoundingClientRect())}
              onMouseLeave={() => onGitPrHoverEnd?.()}
            >
              <span
                className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-xs)] px-1.5 py-0.5 text-[11px] leading-none ${GIT_PR_PILL_TONE_CLASSES[gitPrPresentation.tone]}`}
                title={gitPrStatus.pr ? `#${gitPrStatus.pr.number} ${gitPrStatus.pr.title}` : (gitPrStatus.branch ?? undefined)}
              >
                <GitPrStatusIcon kind={gitPrPresentation.icon} size={11} />
                <span
                  className={`truncate ${gitPrPresentation.monoPillText ? 'font-mono font-normal' : ''} ${gitPrPresentation.strikeThrough ? 'line-through' : ''}`}
                >
                  {gitPrPresentation.pillText}
                </span>
              </span>
              {gitPrPresentation.secondaryText ? (
                <span
                  data-testid="sidebar-git-pr-secondary"
                  className={`flex-shrink-0 whitespace-nowrap text-[11px] leading-none tabular-nums ${GIT_PR_SECONDARY_TEXT_CLASSES[gitPrPresentation.secondaryTone]}`}
                >
                  {gitPrPresentation.secondaryText}
                </span>
              ) : null}
            </span>
          ) : isWorktree && worktreeName ? (
            <span
              className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-xs)] border border-[var(--color-border)] bg-[var(--color-surface-container)] px-1.5 py-0.5 font-mono text-[11px] font-normal leading-none text-[var(--color-text-secondary)]"
              title={session.workDir ?? worktreeName}
            >
              <GitBranch size={11} strokeWidth={ICON_STROKE} className="flex-shrink-0" aria-hidden="true" />
              <span className="truncate">{worktreeName}</span>
            </span>
          ) : null}
        </span>
      ) : null}
      {isMissingDir && (
        <span
          className="inline-flex items-center rounded-[var(--radius-xs)] bg-[var(--color-warning-container)] px-1.5 py-0.5 text-[11px] font-normal leading-none text-[var(--color-on-warning-container)]"
          title={session.workDir ?? ''}
        >
          {t('sidebar.missingDir')}
        </span>
      )}
    </span>
  ) : null

  const batchCheckbox = isBatchMode ? (
    <span
      className={`flex h-4 w-4 flex-shrink-0 items-center justify-center rounded-[var(--radius-xs)] border transition-colors ${
        isSelected
          ? 'border-[var(--color-brand)] bg-[var(--color-brand)] text-[var(--color-on-primary)]'
          : 'border-[var(--color-border-strong)] bg-[var(--color-surface)]'
      }`}
      aria-hidden="true"
    >
      {isSelected && <Check size={12} strokeWidth={ICON_STROKE} aria-hidden="true" />}
    </span>
  ) : null

  return (
    <>
      <button
        type="button"
        onClick={(event) => onClick(event, session)}
        onContextMenu={(event) => onContextMenu(event, session.id)}
        className={`
          group/session flex w-full flex-col rounded-[var(--radius-control)] py-1.5 min-h-[30px] text-left transition-[background,color,box-shadow] duration-150
          focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--color-surface-sidebar)]
          ${variant === 'project' ? 'pl-8 pr-2' : 'pl-3 pr-2.5'}
          ${stateClass}
        `}
        aria-pressed={isBatchMode ? isSelected : undefined}
        title={title}
      >
        {variant === 'task' ? (
          <>
            {/* Kept first in DOM so accessible names lead with the thread title;
                CSS order renders the project/time header as visual Line 1. */}
            <span className="order-2 flex min-w-0 items-center gap-1.5">
              {batchCheckbox}
              <span className={`min-w-0 flex-1 truncate text-[13px] leading-[18px] ${isActive || isSelected ? 'font-medium' : ''}`}>
                {title}
              </span>
              {pinnedMark}
              {antigravityMark}
              <SessionScheduleMark sessionId={session.id} />
            </span>
            <span className="order-1 mb-0.5 flex min-w-0 items-center gap-1.5 text-[11px] font-normal text-[var(--color-text-secondary)]">
              <Folder size={11} strokeWidth={ICON_STROKE} className="flex-shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{workspaceLabel}</span>
              {statusMeta}
            </span>
            {metadataRow}
          </>
        ) : (
          <>
            <span className="flex min-w-0 items-center gap-1.5">
              {batchCheckbox}
              <span className="min-w-0 flex-1 truncate text-[13px] leading-[18px]">
                {title}
              </span>
              {pinnedMark}
              {antigravityMark}
              <SessionScheduleMark sessionId={session.id} />
              {statusMeta}
            </span>
            {metadataRow}
          </>
        )}
      </button>

      {showGitPrDetailsTrigger && onGitPrOpenPopover ? (
        <span
          className={`absolute bottom-1 right-1.5 transition-opacity duration-150 ${
            isGitPrPopoverOpen
              ? 'pointer-events-auto opacity-100'
              : 'pointer-events-none opacity-0 group-hover/session-row:pointer-events-auto group-hover/session-row:opacity-100 group-focus-within/session-row:pointer-events-auto group-focus-within/session-row:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100'
          }`}
        >
          <IconButton
            icon={<Info size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            label={t('sidebar.gitPr.detailsTitle')}
            size="2xs"
            tone="muted"
            surface="sidebar"
            pressed={isGitPrPopoverOpen}
            aria-haspopup="dialog"
            aria-expanded={isGitPrPopoverOpen}
            data-testid="sidebar-git-pr-details-trigger"
            onClick={(event) => {
              event.stopPropagation()
              onGitPrOpenPopover(session, event.currentTarget.getBoundingClientRect())
            }}
          />
        </span>
      ) : null}

      {showHoverSwap && onOpenMenu ? (
        <span
          className={`pointer-events-none absolute right-1.5 ${variant === 'task' ? 'top-1' : 'top-[5px]'} opacity-0 transition-opacity duration-150 group-hover/session-row:pointer-events-auto group-hover/session-row:opacity-100 group-focus-within/session-row:pointer-events-auto group-focus-within/session-row:opacity-100`}
        >
          <IconButton
            icon={<Ellipsis size={13} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            label={t('tasks.moreActions')}
            size="2xs"
            tone="muted"
            surface="sidebar"
            showTooltip={false}
            onClick={(event) => {
              event.stopPropagation()
              onOpenMenu(event, session.id)
            }}
          />
        </span>
      ) : null}
    </>
  )
}
