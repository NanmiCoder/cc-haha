import { useId, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import type { SidebarSessionSection, SidebarSessionSections } from '@/api/desktopUiPreferences'
import type { TranslationKey } from '@/i18n'
import type { SessionListItem } from '@/types/session'
import { SIDEBAR_SESSION_SECTIONS } from '@/components/layout/useSidebarSessionSections'

export function SidebarSessionSectionsList({ sections, sessions, disabled, onToggle, onReorder, renderSession, t }: {
  sections: SidebarSessionSections
  disabled: boolean
  sessions: ReadonlyMap<string, SessionListItem>
  onToggle: (section: SidebarSessionSection) => void
  onReorder: (section: SidebarSessionSection, source: string, target: string) => void
  renderSession: (session: SessionListItem) => ReactNode
  t: (key: TranslationKey) => string
}) {
  const id = useId()
  const [drag, setDrag] = useState<{ section: SidebarSessionSection; source: string; target?: string } | null>(null)

  return SIDEBAR_SESSION_SECTIONS.map((section) => {
    const { collapsed, ids } = sections[section]
    const label = t(`sidebar.sessionSection.${section}`)
    const rows = ids.flatMap((sessionId) => {
      const session = sessions.get(sessionId)
      return session && !session.archived ? [session] : []
    })
    return (
      <section key={section} aria-label={label} className="mt-2 border-t border-[var(--color-border)] pt-1">
        <button
          type="button"
          disabled={disabled}
          aria-expanded={!collapsed}
          aria-controls={`${id}-${section}`}
          onClick={() => onToggle(section)}
          className="flex h-7 w-full items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-left text-[12px] font-semibold text-[var(--color-text-secondary)] hover:bg-[var(--color-sidebar-item-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        >
          {label}
          <ChevronRight size={12} strokeWidth={1.75} className={collapsed ? '' : 'rotate-90'} aria-hidden="true" />
        </button>
        <div id={`${id}-${section}`} hidden={collapsed}>
          {!collapsed && (rows.length === 0 ? (
            <p className="px-2 py-1 text-[12px] text-[var(--color-text-tertiary)]">{t('sidebar.sessionSection.empty')}</p>
          ) : rows.map((session) => (
            <div
              key={session.id}
              draggable={!disabled}
              data-section-session-id={session.id}
              className={`group/session-row relative mb-px last:mb-0 ${drag?.section === section && drag.target === session.id ? 'ring-1 ring-[var(--color-border-focus)] rounded-[var(--radius-control)]' : ''}`}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('text/plain', session.id)
                setDrag({ section, source: session.id })
              }}
              onDragOver={(event) => {
                if (drag?.section !== section || drag.source === session.id) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'move'
                if (drag.target !== session.id) setDrag({ ...drag, target: session.id })
              }}
              onDrop={(event) => {
                if (drag?.section !== section) return
                event.preventDefault()
                onReorder(section, drag.source, session.id)
                setDrag(null)
              }}
              onDragEnd={() => setDrag(null)}
            >
              {renderSession(session)}
            </div>
          )))}
        </div>
      </section>
    )
  })
}
