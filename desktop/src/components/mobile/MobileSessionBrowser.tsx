import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Search, Settings, X } from 'lucide-react'
import { useTranslation } from '../../i18n'
import { EmptyState } from '@/components/ui/EmptyState'
import { ErrorState } from '@/components/ui/ErrorState'
import { IconButton } from '@/components/ui/IconButton'
import { SearchField } from '@/components/ui/SearchField'
import { SkeletonRows } from '@/components/ui/Skeleton'
import type { DesktopUiPreferencesResponse } from '../../api/desktopUiPreferences'
import { useSessionListAutoRefresh } from '../../hooks/useSessionListAutoRefresh'
import { useSidebarGitPrStatuses } from '../../hooks/useSidebarGitPrStatuses'
import { useChatStore } from '../../stores/chatStore'
import { useGitPrStatusStore } from '../../stores/gitPrStatusStore'
import {
  resolveProjectDisplayName,
  useProjectDisplayNameRevision,
} from '../../stores/projectDisplayNameStore'
import { useSessionStore } from '../../stores/sessionStore'
import { SETTINGS_TAB_ID, useTabStore } from '../../stores/tabStore'
import { useUIStore } from '../../stores/uiStore'
import type { SessionListItem } from '../../types/session'
import {
  normalizeSidebarProjectPreferences,
  readCachedSidebarProjectPreferences,
  writeStoredProjectHidden,
} from '../layout/sidebarProjectPreferenceStorage'
import {
  getSessionProjectCompareKey,
  getSessionWorkspaceLabel,
  normalizePathKey,
} from '../layout/sidebarTaskGroups'
import { MobileSessionList } from './MobileSessionList'
import { openMobileSession } from './mobileNavigation'
import { resolveNewTaskWorkDir } from './mobileNewTask'
import {
  buildMobileSessionGroups,
  filterMobileSessions,
  listMobileProjectFilters,
} from './mobileSessionGroups'
import { useMobileSessionStatus } from './mobileSessionStatus'
import { useLiveSessionActivity } from './useLiveSessionActivity'

const consumedMobilePreferencesRequests = new WeakSet<Promise<DesktopUiPreferencesResponse>>()

type Props = {
  /**
   * `home` is the phone's first page; `pane` is the tablet's left column,
   * where the open session is shown beside it.
   */
  variant: 'home' | 'pane'
  selectedSessionId?: string | null
  preferencesRequest?: Promise<DesktopUiPreferencesResponse> | null
  onPreferencesConsumed?: (request: Promise<DesktopUiPreferencesResponse>) => void
  /** Starts a new task, in the folder the list suggests (empty: none). */
  onNewTask: (workDir: string) => void
}

/**
 * Header, search, project filter and the status-grouped session list, with
 * the New task button floating over its lower corner: what the phone opens
 * on, and what the tablet keeps on its left.
 */
export function MobileSessionBrowser({
  variant,
  selectedSessionId = null,
  preferencesRequest = null,
  onPreferencesConsumed,
  onNewTask,
}: Props) {
  const t = useTranslation()
  const sessions = useSessionStore((state) => state.sessions)
  const isLoading = useSessionStore((state) => state.isLoading)
  const error = useSessionStore((state) => state.error)
  const indexStatus = useSessionStore((state) => state.indexStatus)
  const fetchSessions = useSessionStore((state) => state.fetchSessions)
  const recentHistory = useSessionStore((state) => state.recentHistory)
  const projectHistory = useSessionStore((state) => state.projectHistory)
  const projectSessionTotals = useSessionStore((state) => state.projectSessionTotals)
  const gitPrStatuses = useGitPrStatusStore((state) => state.statusesBySessionId)
  const tabs = useTabStore((state) => state.tabs)
  const chatSessions = useChatStore((state) => state.sessions)
  const projectDisplayNameRevision = useProjectDisplayNameRevision()
  const refreshSessionList = useCallback(async () => {
    await fetchSessions()
    return (useSessionStore.getState().consecutiveRefreshFailures ?? 0) === 0
  }, [fetchSessions])
  const refresh = useSessionListAutoRefresh(
    refreshSessionList,
    indexStatus?.mode === 'on' && indexStatus.state === 'building',
  )
  const {
    hiddenProjectKeys,
    pinnedSessionIds,
    togglePinnedSession,
    prunePinnedSession,
  } = useMobileSidebarPreferences(preferencesRequest, onPreferencesConsumed)
  const pinnedSessionIdSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds])
  const live = useLiveSessionActivity()
  const { runningIds, attentionIds } = useMobileSessionStatus(tabs, chatSessions, live)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [projectKey, setProjectKey] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const workspaceLabelFor = useCallback(
    (session: SessionListItem) => getSessionWorkspaceLabel(session, resolveProjectDisplayName),
    // A renamed project must relabel its rows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectDisplayNameRevision],
  )
  const hiddenProjectCompareKeys = useMemo(
    () => new Set([...hiddenProjectKeys].map(normalizePathKey)),
    [hiddenProjectKeys],
  )
  const visibleSessions = useMemo(
    () => sessions.filter((session) => !session.archived && !hiddenProjectCompareKeys.has(getSessionProjectCompareKey(session))),
    [hiddenProjectCompareKeys, sessions],
  )
  const projectFilters = useMemo(
    () => listMobileProjectFilters(visibleSessions, workspaceLabelFor),
    [visibleSessions, workspaceLabelFor],
  )
  const projectCompareKey = projectKey ? normalizePathKey(projectKey) : null
  const effectiveProjectKey = projectCompareKey
    ? projectFilters.find((filter) => normalizePathKey(filter.key) === projectCompareKey)?.key ?? null
    : null
  const effectiveProjectCompareKey = effectiveProjectKey ? normalizePathKey(effectiveProjectKey) : null
  const filteredSessions = useMemo(
    () => filterMobileSessions(visibleSessions, { projectKey: effectiveProjectKey, query }),
    [effectiveProjectKey, query, visibleSessions],
  )
  const groups = useMemo(
    () => buildMobileSessionGroups(filteredSessions, runningIds, attentionIds, Date.now(), pinnedSessionIds),
    [attentionIds, filteredSessions, pinnedSessionIds, runningIds],
  )
  const renderedSessionIds = useMemo(
    () => groups.flatMap((group) => group.sessions.map((session) => session.id)),
    [groups],
  )
  const sessionsById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions],
  )

  useSidebarGitPrStatuses({
    sessionIds: renderedSessionIds,
    activeSessionId: selectedSessionId,
    runningSessionIds: runningIds,
  })

  const lastMissingLiveFetchKeyRef = useRef('')
  useEffect(() => {
    if (live.size === 0) {
      lastMissingLiveFetchKeyRef.current = ''
      return
    }
    if (isLoading) return
    const missingIds = [...live.keys()].filter((id) => !sessionsById.has(id)).sort()
    if (missingIds.length === 0) {
      lastMissingLiveFetchKeyRef.current = ''
      return
    }
    const missingKey = missingIds.join(',')
    if (lastMissingLiveFetchKeyRef.current === missingKey) return
    lastMissingLiveFetchKeyRef.current = missingKey
    void fetchSessions()
  }, [fetchSessions, isLoading, live, sessionsById])

  useEffect(() => {
    if (effectiveProjectKey !== null) return
    if (!recentHistory.initialized && !recentHistory.isLoading && !recentHistory.error) {
      void useSessionStore.getState().loadMoreRecentSessions()
    }
  }, [effectiveProjectKey, recentHistory.error, recentHistory.initialized, recentHistory.isLoading])

  useEffect(() => () => {
    useSessionStore.getState().releaseRecentHistory()
  }, [])

  useEffect(() => {
    if (searchOpen) searchRef.current?.focus()
  }, [searchOpen])

  const closeSearch = () => {
    setSearchOpen(false)
    setQuery('')
  }

  const openSettings = () => {
    useTabStore.getState().openTab(SETTINGS_TAB_ID, t('sidebar.settings'), 'settings')
  }

  const filtering = Boolean(query.trim()) || effectiveProjectKey !== null
  const showInitialLoading = isLoading && sessions.length === 0
  const projectSessionTotalsByCompareKey = useMemo(() => {
    const totals = new Map<string, number>()
    for (const [key, count] of Object.entries(projectSessionTotals)) {
      const compareKey = normalizePathKey(key)
      totals.set(compareKey, (totals.get(compareKey) ?? 0) + count)
    }
    return totals
  }, [projectSessionTotals])
  const activeProjectHistory = effectiveProjectKey ? projectHistory[effectiveProjectKey] : undefined
  const activeProjectTotal = effectiveProjectCompareKey
    ? projectSessionTotalsByCompareKey.get(effectiveProjectCompareKey)
    : undefined
  const loadedProjectCount = useMemo(
    () => (effectiveProjectCompareKey
      ? visibleSessions.filter((session) => getSessionProjectCompareKey(session) === effectiveProjectCompareKey).length
      : 0),
    [effectiveProjectCompareKey, visibleSessions],
  )
  const hasUnloadedProjectSessions = activeProjectTotal !== undefined && activeProjectTotal > loadedProjectCount
  const hasMore = effectiveProjectKey === null
    ? recentHistory.initialized && recentHistory.hasMore
    : activeProjectHistory
      ? activeProjectHistory.hasMore
      : hasUnloadedProjectSessions
  const isLoadingMore = effectiveProjectKey === null
    ? recentHistory.isLoading && !showInitialLoading
    : Boolean(activeProjectHistory?.isLoading) && !showInitialLoading
  const loadMoreError = effectiveProjectKey === null
    ? recentHistory.error
    : activeProjectHistory?.error ?? null
  const handleLoadMore = useCallback(() => {
    if (effectiveProjectKey === null) {
      void useSessionStore.getState().loadMoreRecentSessions()
      return
    }
    void useSessionStore.getState().loadMoreProjectSessions(effectiveProjectKey)
  }, [effectiveProjectKey])

  return (
    <div
      data-testid={`mobile-session-browser-${variant}`}
      className="relative flex min-h-0 flex-1 flex-col bg-transparent"
    >
      <header
        className={`flex h-14 shrink-0 items-center gap-1 border-b border-[var(--color-border)] pl-4 pr-1.5 ${
          variant === 'home' ? 'surface-glass shadow-[var(--glass-top-rim)]' : ''
        }`}
      >
        <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold leading-tight tracking-tight text-[var(--color-text-primary)]">
          {t('mobile.home.title')}
        </h1>
        <IconButton
          size="2xl"
          tone="secondary"
          surface={variant === 'pane' ? 'sidebar' : 'default'}
          className="rounded-[var(--radius-control)]! v6c-pressable"
          icon={searchOpen
            ? <X size={20} strokeWidth={1.75} aria-hidden="true" />
            : <Search size={20} strokeWidth={1.75} aria-hidden="true" />}
          label={searchOpen ? t('mobile.home.closeSearch') : t('mobile.home.openSearch')}
          aria-expanded={searchOpen}
          onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
        />
        <IconButton
          size="2xl"
          tone="secondary"
          surface={variant === 'pane' ? 'sidebar' : 'default'}
          className="rounded-[var(--radius-control)]! v6c-pressable"
          icon={<Settings size={20} strokeWidth={1.75} aria-hidden="true" />}
          label={t('sidebar.settings')}
          onClick={openSettings}
        />
      </header>

      {searchOpen ? (
        <div className="shrink-0 px-4 pt-2 pb-2">
          <SearchField
            ref={searchRef}
            size="xl"
            label={t('mobile.home.openSearch')}
            clearLabel={t('common.clearSearch')}
            placeholder={t('sidebar.searchPlaceholder')}
            value={query}
            onChange={setQuery}
          />
        </div>
      ) : null}

      {projectFilters.length > 1 ? (
        <div
          role="group"
          aria-label={t('mobile.home.projectFilter')}
          className="flex shrink-0 gap-1.5 overflow-x-auto px-4 pt-2 pb-2 [scrollbar-width:none]"
        >
          <FilterChip active={effectiveProjectKey === null} onClick={() => setProjectKey(null)}>
            {t('mobile.home.allProjects')}
          </FilterChip>
          {projectFilters.map((filter) => (
            <FilterChip
              key={filter.key}
              active={effectiveProjectKey === filter.key}
              onClick={() => setProjectKey(filter.key)}
            >
              {filter.label}
            </FilterChip>
          ))}
        </div>
      ) : null}

      {/* The bottom padding lets the last row scroll clear of the button. */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-24">
        {showInitialLoading ? (
          <div className="px-4 pt-2"><SkeletonRows count={6} divided label={t('common.loading')} /></div>
        ) : error && sessions.length === 0 ? (
          <ErrorState
            title={t('sidebar.sessionListFailed')}
            retryLabel={t('common.retry')}
            onRetry={() => void refresh()}
          />
        ) : groups.length === 0 ? (
          <EmptyState
            title={filtering
              ? t('mobile.home.noMatches')
              : t(variant === 'home' ? 'mobile.home.empty' : 'mobile.home.emptyPane')}
          />
        ) : (
          <MobileSessionList
            groups={groups}
            runningIds={runningIds}
            attentionIds={attentionIds}
            pinnedIds={pinnedSessionIdSet}
            gitPrStatuses={gitPrStatuses}
            surface={variant}
            selectedSessionId={variant === 'pane' ? selectedSessionId : null}
            workspaceLabelFor={workspaceLabelFor}
            onOpen={(session) => openMobileSession(session.id)}
            onTogglePin={togglePinnedSession}
            onSessionDeleted={prunePinnedSession}
            hasMore={hasMore}
            isLoadingMore={isLoadingMore}
            loadMoreError={loadMoreError}
            onLoadMore={handleLoadMore}
          />
        )}
      </div>

      <button
        type="button"
        data-testid="mobile-new-task"
        onClick={() => onNewTask(resolveNewTaskWorkDir(visibleSessions, effectiveProjectKey))}
        className="v6c-send-btn v6c-pressable absolute bottom-5 right-4 z-[var(--z-raised)] inline-flex h-12 items-center gap-1.5 rounded-[var(--radius-control)] pl-4 pr-5 text-[15px] font-medium shadow-[var(--shadow-overlay)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)]"
      >
        <Plus size={18} strokeWidth={1.75} aria-hidden="true" />
        {t('mobile.home.newTask')}
      </button>
    </div>
  )
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`v6c-pressable h-9 max-w-[180px] shrink-0 truncate rounded-[var(--radius-sm)] border px-3 text-[13px] font-medium transition-[background-color,color,border-color,box-shadow] duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
        active
          ? 'v6c-raised border-[var(--color-surface-glass-border)] text-[var(--color-text-primary)]'
          : 'border-[var(--color-border)] bg-transparent text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]'
      }`}
    >
      {children}
    </button>
  )
}

/**
 * Projects hidden on the desktop sync from desktop UI preferences when
 * reachable (LAN), while pinned conversations live in `useSessionStore` and
 * sync through `/api/sessions` so both LAN and remote paired H5 stay in sync.
 */
function useMobileSidebarPreferences(
  preferencesRequest: Promise<DesktopUiPreferencesResponse> | null,
  onPreferencesConsumed?: (request: Promise<DesktopUiPreferencesResponse>) => void,
) {
  const t = useTranslation()
  const addToast = useUIStore((state) => state.addToast)
  const [hiddenProjectKeys, setHiddenProjectKeys] = useState<ReadonlySet<string>>(
    () => new Set(readCachedSidebarProjectPreferences().hiddenProjects),
  )
  const pinnedSessionIds = useSessionStore((state) => state.pinnedSessionIds)

  useEffect(() => {
    useSessionStore.getState().hydratePinnedSessionsFromCache()
  }, [])

  useEffect(() => {
    if (!preferencesRequest || consumedMobilePreferencesRequests.has(preferencesRequest)) return
    let cancelled = false
    const request = preferencesRequest
    void request
      .then((response) => {
        if (cancelled) return
        consumedMobilePreferencesRequests.add(request)
        const preferences = normalizeSidebarProjectPreferences(response.preferences.sidebar)
        if (!response.exists) {
          if (preferences.pinnedSessions.length > 0) {
            useSessionStore.getState().hydratePinnedSessionsFromPreferences(preferences.pinnedSessions, {
              authoritative: true,
            })
          }
          return
        }
        const nextHidden = new Set(preferences.hiddenProjects)
        setHiddenProjectKeys(nextHidden)
        writeStoredProjectHidden(nextHidden)
        useSessionStore.getState().hydratePinnedSessionsFromPreferences(preferences.pinnedSessions, {
          authoritative: true,
        })
      })
      .catch(() => {
        // Remote paired H5 intentionally returns 403 on `/api/desktop-ui/preferences`;
        // pinned conversations still sync via `GET /api/sessions?view=sidebar`.
        if (!cancelled) consumedMobilePreferencesRequests.add(request)
      })
      .finally(() => {
        if (!cancelled) onPreferencesConsumed?.(request)
      })
    return () => {
      cancelled = true
    }
  }, [onPreferencesConsumed, preferencesRequest])

  const togglePinnedSession = useCallback((sessionId: string) => {
    const nextPinned = !useSessionStore.getState().pinnedSessionIds.includes(sessionId)
    void useSessionStore.getState().setSessionPinned(sessionId, nextPinned).catch(() => {
      addToast({ type: 'error', message: t('sidebar.pinSessionFailed') })
    })
  }, [addToast, t])

  const prunePinnedSession = useCallback((sessionId: string) => {
    useSessionStore.getState().pruneLocalPinnedSessions([sessionId])
  }, [])

  return {
    hiddenProjectKeys,
    pinnedSessionIds,
    togglePinnedSession,
    prunePinnedSession,
  }
}
