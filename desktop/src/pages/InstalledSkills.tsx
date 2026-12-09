import { useEffect } from 'react'
import { cx } from '@/lib/cx'
import { EXTENSION_PAGE_COLUMN } from '@/components/market/pageLayout'
import { SkillList } from '@/components/skills/SkillList'
import { SkillDetail } from '@/components/skills/SkillDetail'
import { useSkillStore } from '@/stores/skillStore'
import { useSessionStore } from '@/stores/sessionStore'

/** Reuses Settings' installed skill browser and its existing uninstall flow. */
export function InstalledSkills({
  embedded = false,
  externalQuery,
  focusSkill,
  onFocusSkillHandled,
}: {
  embedded?: boolean
  externalQuery?: string
  focusSkill?: { source: string; name: string }
  onFocusSkillHandled?: () => void
} = {}) {
  const selectedSkill = useSkillStore((state) => state.selectedSkill)
  const selectedSkillContext = useSkillStore((state) => state.selectedSkillContext)
  const isDetailLoading = useSkillStore((state) => state.isDetailLoading)
  const fetchSkillDetail = useSkillStore((state) => state.fetchSkillDetail)
  const clearSelection = useSkillStore((state) => state.clearSelection)
  const currentWorkDir = useSessionStore((state) =>
    state.sessions.find((session) => session.id === state.activeSessionId)?.workDir || '',
  )

  // Settings and this view share selection. Enter at the list, and invalidate
  // pending detail requests whenever the active project changes or we leave.
  useEffect(() => {
    if (!focusSkill) clearSelection()
    return clearSelection
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clearSelection, currentWorkDir])

  useEffect(() => {
    if (!focusSkill) return
    void fetchSkillDetail(focusSkill.source, focusSkill.name, currentWorkDir || undefined, 'skills')
    onFocusSkillHandled?.()
  }, [focusSkill, fetchSkillDetail, currentWorkDir, onFocusSkillHandled])

  const showingDetail = selectedSkillContext === currentWorkDir && (selectedSkill || isDetailLoading)
  // The detail page scrolls and pads itself; the list borrows the extensions
  // page column so its search box starts on the page head's edge.
  if (showingDetail) return <SkillDetail embedded />
  if (embedded) return <SkillList compact externalQuery={externalQuery} />
  return <div className="scrollbar-autohide min-h-0 flex-1 overflow-y-auto"><div className={cx(EXTENSION_PAGE_COLUMN, 'pb-10 pt-5')}><SkillList compact externalQuery={externalQuery} /></div></div>
}
