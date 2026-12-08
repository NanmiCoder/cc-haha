import { ListChecks } from 'lucide-react'
import { StatusDot } from '@/components/ui/Badge'
import { IconButton, type IconButtonSize } from '@/components/ui/IconButton'
import { useTranslation } from '../../i18n'
import { useActivityPanelStore } from '../../stores/activityPanelStore'

type SessionActivityButtonProps = {
  sessionId: string
  label?: string
  size?: IconButtonSize
  /** Applies crisp hairline bevel when open (e.g. inside WorkspaceLayoutControls cluster). */
  borderedWhenActive?: boolean
  /**
   * True while an item in the Activity panel (SubAgent, task, workflow, or
   * background process) is actively running. Shows a quiet breathing dot only
   * while the panel is closed — never a persistent numeric badge for settled
   * or failed items.
   */
  hasRunningActivity?: boolean
}

export function SessionActivityButton({
  sessionId,
  label,
  size = 'md',
  borderedWhenActive = false,
  hasRunningActivity = false,
}: SessionActivityButtonProps) {
  const t = useTranslation()
  const resolvedLabel = label ?? t('session.activity.title')
  const isOpen = useActivityPanelStore((state) => state.isOpen(sessionId))
  const toggle = useActivityPanelStore((state) => state.toggle)
  const showRunningDot = hasRunningActivity && !isOpen

  return (
    <IconButton
      icon={(
        <span className="relative inline-flex items-center justify-center">
          <ListChecks size={size === 'sm' ? 15 : 16} strokeWidth={1.75} aria-hidden="true" />
          {showRunningDot ? (
            <StatusDot
              tone="info"
              size="sm"
              pulse
              data-testid="session-activity-running-dot"
              className="pointer-events-none absolute -right-1 -top-1"
            />
          ) : null}
        </span>
      )}
      label={resolvedLabel}
      size={size}
      // An open panel is a pressed toolbar toggle: the neutral selected fill,
      // not a terracotta wash — brand is kept for the send key and selection
      // marks. `pressed` also owns `aria-pressed`.
      tone="muted"
      pressed={isOpen}
      bordered={borderedWhenActive && isOpen}
      aria-expanded={isOpen}
      onClick={() => toggle(sessionId)}
      data-active={isOpen ? 'true' : 'false'}
      data-running={hasRunningActivity ? 'true' : 'false'}
      data-session-activity-trigger="true"
    />
  )
}
