import { useCallback, useEffect, useRef, useState } from 'react'
import { getBaseUrl } from '@/api/client'
import {
  desktopUiPreferencesApi,
  type DesktopUiPreferencesResponse,
  type SidebarSessionSectionAction,
  type SidebarSessionSections,
} from '@/api/desktopUiPreferences'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'

export const SIDEBAR_SESSION_SECTIONS = ['history', 'favorites'] as const

const EMPTY_SECTIONS: SidebarSessionSections = {
  history: { ids: [], collapsed: true },
  favorites: { ids: [], collapsed: true },
}

function getServerScope() {
  const { activeProfileId, switchGeneration } = useServerConnectionStore.getState()
  return `${switchGeneration}:${activeProfileId}:${getBaseUrl()}`
}

function withoutSessions(sections: SidebarSessionSections, removed: ReadonlySet<string>): SidebarSessionSections {
  if (removed.size === 0) return sections
  const history = sections.history.ids.filter((id) => !removed.has(id))
  const favorites = sections.favorites.ids.filter((id) => !removed.has(id))
  if (history.length === sections.history.ids.length && favorites.length === sections.favorites.ids.length) return sections
  return { history: { ...sections.history, ids: history }, favorites: { ...sections.favorites, ids: favorites } }
}

export function useSidebarSessionSections(
  request: Promise<DesktopUiPreferencesResponse> | null | undefined,
  onSaveFailed: () => void,
) {
  const [sections, setSections] = useState(EMPTY_SECTIONS)
  const [hydratedRequest, setHydratedRequest] = useState<typeof request>(null)
  const [saving, setSaving] = useState(false)
  const pending = useRef<Set<string> | null>(null)
  const scope = getServerScope()
  const loading = Boolean(request && hydratedRequest !== request)

  useEffect(() => {
    if (!request) return
    let cancelled = false
    void request.then(({ preferences }) => {
      if (!cancelled && getServerScope() === scope) setSections(preferences.sidebar.sessionSections ?? EMPTY_SECTIONS)
    }).catch(() => {}).finally(() => {
      if (!cancelled) setHydratedRequest(request)
    })
    return () => { cancelled = true }
  }, [request, scope])

  const update = async (action: SidebarSessionSectionAction) => {
    if (loading || pending.current || getServerScope() !== scope) return
    const removed = new Set<string>()
    pending.current = removed
    setSaving(true)
    try {
      const { preferences } = await desktopUiPreferencesApi.updateSidebarPreferences({ sessionSectionAction: action })
      if (getServerScope() !== scope) return
      if (!preferences.sidebar.sessionSections) {
        onSaveFailed()
        return
      }
      setSections(withoutSessions(preferences.sidebar.sessionSections, removed))
    } catch {
      if (getServerScope() === scope) onSaveFailed()
    } finally {
      pending.current = null
      setSaving(false)
    }
  }

  const forget = useCallback((ids: readonly string[]) => {
    for (const id of ids) pending.current?.add(id)
    setSections((current) => withoutSessions(current, new Set(ids)))
  }, [])

  return { sections, disabled: loading || saving, update, forget }
}
