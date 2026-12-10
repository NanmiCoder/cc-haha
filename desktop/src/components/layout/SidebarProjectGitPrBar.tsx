import { Info } from 'lucide-react'
import type { SessionGitPrStatus } from '@/api/sessions'
import { IconButton } from '@/components/ui/IconButton'
import type { TranslationKey } from '@/i18n'
import {
  formatGitPrPillPresentation,
  GIT_PR_PILL_TONE_CLASSES,
  GIT_PR_SECONDARY_TEXT_CLASSES,
} from '@/lib/gitPrStatusPresentation'
import { GitPrStatusIcon } from './SidebarGitPrPopover'

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string

const ICON_STROKE = 1.75

export type SidebarProjectGitPrBarProps = {
  status: SessionGitPrStatus
  isPopoverOpen?: boolean
  disabled?: boolean
  onHoverStart?: (anchorRect: DOMRect) => void
  onHoverEnd?: () => void
  onOpenPopover?: (anchorRect: DOMRect) => void
  t: Translate
}

/**
 * Compact project-level Git branch / PR / CI status strip shown once beneath a
 * project header for its shared main workspace. Isolated worktree sessions keep
 * their own per-session badge on their session cards.
 */
export function SidebarProjectGitPrBar({
  status,
  isPopoverOpen = false,
  disabled = false,
  onHoverStart,
  onHoverEnd,
  onOpenPopover,
  t,
}: SidebarProjectGitPrBarProps) {
  const presentation = formatGitPrPillPresentation(status, t, {
    isWorktree: false,
    scope: 'project',
  })
  if (!presentation) return null

  const showDetailsTrigger = Boolean(!disabled && onOpenPopover)
  const triggerAriaLabel = `${presentation.pillText}${presentation.secondaryText ? ` ${presentation.secondaryText}` : ''} — ${t('sidebar.gitPr.detailsTitle')}`

  return (
    <div
      data-testid="sidebar-project-git-pr-bar"
      className="group/project-git-pr relative mb-1 mt-0.5 flex items-center pl-8 pr-2"
    >
      <button
        type="button"
        disabled={disabled}
        data-testid="sidebar-git-pr-pill"
        data-git-pr-state={status.state}
        aria-haspopup="dialog"
        aria-expanded={isPopoverOpen}
        aria-label={triggerAriaLabel}
        title={status.pr ? `#${status.pr.number} ${status.pr.title}` : (status.branch ?? undefined)}
        onMouseEnter={disabled ? undefined : (event) => onHoverStart?.(event.currentTarget.getBoundingClientRect())}
        onMouseLeave={disabled ? undefined : () => onHoverEnd?.()}
        onClick={(event) => {
          event.stopPropagation()
          onOpenPopover?.(event.currentTarget.getBoundingClientRect())
        }}
        className={`inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-[var(--radius-xs)] text-left transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] disabled:cursor-default disabled:opacity-60 ${
          showDetailsTrigger ? 'pr-5' : ''
        }`}
      >
        <span
          className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-xs)] px-1.5 py-0.5 text-[11px] leading-none ${GIT_PR_PILL_TONE_CLASSES[presentation.tone]}`}
        >
          <GitPrStatusIcon kind={presentation.icon} size={11} />
          <span
            className={`truncate ${presentation.monoPillText ? 'font-mono font-normal' : ''} ${presentation.strikeThrough ? 'line-through' : ''}`}
          >
            {presentation.pillText}
          </span>
        </span>
        {presentation.secondaryText ? (
          <span
            data-testid="sidebar-git-pr-secondary"
            className={`flex-shrink-0 whitespace-nowrap text-[11px] leading-none tabular-nums ${GIT_PR_SECONDARY_TEXT_CLASSES[presentation.secondaryTone]}`}
          >
            {presentation.secondaryText}
          </span>
        ) : null}
      </button>

      {showDetailsTrigger && onOpenPopover ? (
        <span
          className={`absolute right-1.5 top-1/2 -translate-y-1/2 transition-opacity duration-150 ${
            isPopoverOpen
              ? 'pointer-events-auto opacity-100'
              : 'pointer-events-none opacity-0 group-hover/project-git-pr:pointer-events-auto group-hover/project-git-pr:opacity-100 group-focus-within/project-git-pr:pointer-events-auto group-focus-within/project-git-pr:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100'
          }`}
        >
          <IconButton
            icon={<Info size={11} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            label={t('sidebar.gitPr.detailsTitle')}
            size="2xs"
            tone="muted"
            surface="sidebar"
            pressed={isPopoverOpen}
            aria-haspopup="dialog"
            aria-expanded={isPopoverOpen}
            data-testid="sidebar-git-pr-details-trigger"
            onClick={(event) => {
              event.stopPropagation()
              onOpenPopover(event.currentTarget.getBoundingClientRect())
            }}
          />
        </span>
      ) : null}
    </div>
  )
}
