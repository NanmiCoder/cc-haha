import { useId, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { cx } from '@/lib/cx'

export type GeneralSettingsCollapsibleCardProps = {
  title: ReactNode
  description?: ReactNode
  badges?: ReactNode
  open: boolean
  onToggle: () => void
  className?: string
  'data-testid'?: string
  children: ReactNode
}

/**
 * Progressive-disclosure settings card used for low-frequency / advanced blocks
 * inside General Settings. Keeps its body mounted (with `hidden`) when collapsed
 * so background effects and unsaved drafts survive collapsing or tab switches.
 */
export function GeneralSettingsCollapsibleCard({
  title,
  description,
  badges,
  open,
  onToggle,
  className,
  'data-testid': testId,
  children,
}: GeneralSettingsCollapsibleCardProps) {
  const panelId = useId()
  const titleId = useId()

  return (
    <section
      data-testid={testId}
      aria-labelledby={titleId}
      className={cx('mt-7', className)}
    >
      <div className="v6c-glass-card rounded-[var(--radius-xl)] border border-[var(--color-border)]">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          aria-labelledby={titleId}
          onClick={onToggle}
          className={cx(
            'flex w-full items-center justify-between gap-4 px-4 py-3.5 text-left transition-colors duration-150',
            'hover:bg-[var(--color-surface-hover)]',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]',
            open ? 'rounded-t-[var(--radius-xl)]' : 'rounded-[var(--radius-xl)]',
          )}
        >
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-1.5">
              <span
                id={titleId}
                role="heading"
                aria-level={3}
                className="text-[13px] font-medium leading-5 text-[var(--color-text-primary)]"
              >
                {title}
              </span>
              {badges}
            </span>
            {description ? (
              <span className="mt-0.5 block max-w-[68ch] text-xs leading-[1.5] text-[var(--color-text-tertiary)]">
                {description}
              </span>
            ) : null}
          </span>
          <ChevronDown
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
            className={cx(
              'shrink-0 text-[var(--color-text-tertiary)] transition-transform duration-150',
              open && 'rotate-180',
            )}
          />
        </button>

        <div
          id={panelId}
          hidden={!open}
          className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]"
        >
          {children}
        </div>
      </div>
    </section>
  )
}
