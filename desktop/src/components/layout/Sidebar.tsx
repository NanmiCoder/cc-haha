import { forwardRef, useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Archive, Bell, CalendarClock, Check, ChevronRight, Clock, Copy, Download, Ellipsis, Folder, FolderOpen, FolderPlus, ListChecks, Pencil, Pin, PinOff, Plus, Puzzle, RefreshCw, RotateCcw, Search, Settings, Smartphone, SquarePen, Trash2, X } from 'lucide-react'
import { releaseWorkspaceSession } from '../../lib/workspace/releaseSession'
import { useSessionStore } from '../../stores/sessionStore'
import { useUIStore, type SidebarPosition } from '../../stores/uiStore'
import { useTranslation, type TranslationKey } from '../../i18n'
import { BrandSeal } from '@/components/composite/BrandSeal'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { EmptyState } from '@/components/ui/EmptyState'
import { IconButton } from '@/components/ui/IconButton'
import { Kbd } from '@/components/ui/Kbd'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { Tooltip } from '@/components/ui/Tooltip'
import { useAnchoredPosition } from '@/hooks/useAnchoredPosition'
import { useDismissable } from '@/hooks/useDismissable'
import { GlobalSearchModal } from '../search/GlobalSearchModal'
import { FindInPageModal } from '../search/FindInPageModal'
import { HiddenProjectsDialog } from '@/components/layout/HiddenProjectsDialog'
import { ProjectEditorModal, type ProjectEditorSubmission } from './ProjectEditorModal'
import { ServerEnvironmentSwitcher } from './ServerEnvironmentSwitcher'
import { hasCustomWindowControls } from './WindowControls'
import { SidebarSessionCard } from './SidebarSessionCard'
import { SidebarGitPrPopover } from './SidebarGitPrPopover'
import { SidebarProjectGitPrBar } from './SidebarProjectGitPrBar'
import { SidebarTaskList } from './SidebarTaskList'
import { useGitPrStatusStore } from '@/stores/gitPrStatusStore'
import { useSidebarGitPrStatuses } from '@/hooks/useSidebarGitPrStatuses'
import {
  buildAddressReviewPrompt,
  buildFixCiPrompt,
  buildResolveConflictPrompt,
  normalizeGitPrWorkDirKey,
  pickPrimaryMainWorkspaceSession,
  resolveProjectMainGitPrStatus,
  selectSessionGitPrStatusesForFlatList,
  type ProjectMainGitPrResolution,
} from '@/lib/gitPrStatusPresentation'
import { SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT } from '../../lib/sessionListPagination'
import { ProjectSessionList, notifyProjectHistoryAtSidebarBottom } from '@/components/layout/ProjectSessionList'
import { ArchivedSessionsPanel } from '@/components/layout/ArchivedSessionsPanel'
import { SidebarMenuItem } from '@/components/layout/SidebarMenuItem'
import { ApiError } from '@/api/client'
import {
  buildSidebarTaskGroups,
  getSessionProjectCompareKey,
  getSessionProjectKey,
  getSessionWorkspaceLabel,
  getSessionWorktreeName,
  isWorktreeSession,
  normalizePathForCompare,
  normalizePathKey,
  projectTitle,
} from './sidebarTaskGroups'
import type { SessionListItem } from '../../types/session'
import { useTabStore, SETTINGS_TAB_ID, SCHEDULED_TAB_ID, MARKET_TAB_ID, CONNECTORS_TAB_ID } from '../../stores/tabStore'
import { useChatStore } from '../../stores/chatStore'
import { useShallow } from 'zustand/react/shallow'
import { useOpenTargetStore } from '../../stores/openTargetStore'
import {
  resetProjectDisplayName,
  resolveProjectDisplayName,
  setProjectDisplayName,
  useProjectDisplayNameRevision,
} from '../../stores/projectDisplayNameStore'
import {
  desktopUiPreferencesApi,
  type DesktopUiPreferencesResponse,
  type SidebarProjectPreferences,
} from '../../api/desktopUiPreferences'
import { getDesktopHost } from '../../lib/desktopHost'
import { hasRunningBackgroundTasks } from '../../lib/backgroundTasks'
import { collectAttentionIds } from '../../lib/sessionAttention'
import { getSessionSeedWorkDir } from '../../lib/sessionWorkspace'
import { detectPlatform } from '../../lib/workspace/shortcuts'
import {
  buildSidebarProjectPreferences,
  hasSidebarProjectPreferences,
  normalizeProjectKeyList,
  normalizeSidebarProjectPreferences,
  readCachedSidebarProjectPreferences,
  readStoredProjectCollapsed,
  readStoredProjectHidden,
  readStoredProjectOrder,
  readStoredProjectOrganization,
  readStoredProjectPins,
  readStoredProjectSortBy,
  writeCachedSidebarProjectPreferences,
  writeStoredProjectCollapsed,
  type SidebarProjectOrganization,
  type SidebarProjectSortBy,
} from './sidebarProjectPreferenceStorage'
import { useSessionListAutoRefresh } from '../../hooks/useSessionListAutoRefresh'
import { useLiveSessionActivity } from '../../hooks/useLiveSessionActivity'
import { useSidebarTransition } from '../../hooks/useSidebarTransition'
import { useTeamRunningSessionIds } from '@/hooks/useTeamRunningSessionIds'
import { runSessionMarkdownAction, type SessionMarkdownActionMode } from '@/lib/sessionMarkdown'
import { copyTextToClipboard } from '@/lib/clipboard'
import { SERVER_CONNECTION_UI_ENABLED } from '@/lib/serverModeState'
import { useServerConnectionStore } from '../../stores/serverConnectionStore'

const desktopHost = getDesktopHost()
const isDesktopRuntime = desktopHost.isDesktop
const MOD_KEY = detectPlatform() === 'mac' ? '⌘' : 'Ctrl+'
/** V6C raised glass active highlight on the frosted sidebar surface. */
const SIDEBAR_ROW_RAISED =
  'v6c-raised text-[var(--color-text-primary)]'
const ICON_STROKE = 1.75
const PROJECT_GROUP_VISIBLE_COUNT = SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT
// Long enough to notice a mistaken archive and take it back.
const ARCHIVE_UNDO_DURATION_MS = 6000

type SidebarHeaderMenuType = 'main' | 'organize' | 'sort' | 'create'

type ProjectGroup = {
  key: string
  title: string
  subtitle: string | null
  workDir: string | undefined
  sessions: SessionListItem[]
}

type ProjectEditorState =
  | {
    mode: 'create'
    sourceFolder: string
    logicalRoot: string
    suggestedName: string
  }
  | {
    mode: 'edit'
    logicalRoot: string
  }

type SidebarProps = {
  desktopUiPreferencesRequest?: Promise<DesktopUiPreferencesResponse> | null
  onDesktopUiPreferencesConsumed?: (request: Promise<DesktopUiPreferencesResponse>) => void
}

type SessionScrollAnchor = {
  sessionId: string
  topOffset: number
}

function openInFileManagerKey(platform: string | null): TranslationKey {
  switch (platform) {
    case 'darwin':
      return 'sidebar.openInFileManager.darwin'
    case 'win32':
      return 'sidebar.openInFileManager.win32'
    case 'linux':
      return 'sidebar.openInFileManager.linux'
    default:
      return 'sidebar.openInFileManager.default'
  }
}

export function Sidebar({
  desktopUiPreferencesRequest,
  onDesktopUiPreferencesConsumed,
}: SidebarProps) {
  const t = useTranslation()
  const sessions = useSessionStore((s) => s.sessions)
  const projectHistory = useSessionStore((s) => s.projectHistory)
  const recentHistory = useSessionStore((s) => s.recentHistory)
  const projectSessionTotals = useSessionStore((s) => s.projectSessionTotals)
  const projectArchivedTotals = useSessionStore((s) => s.projectArchivedTotals)
  const isLoading = useSessionStore((s) => s.isLoading)
  const indexStatus = useSessionStore((s) => s.indexStatus)
  const indexBuilding = indexStatus?.mode === 'on' && indexStatus.state === 'building'
  const fetchSessions = useSessionStore((s) => s.fetchSessions)
  const deleteSession = useSessionStore((s) => s.deleteSession)
  const deleteSessions = useSessionStore((s) => s.deleteSessions)
  const isBatchMode = useSessionStore((s) => s.isBatchMode)
  const selectedSessionIds = useSessionStore((s) => s.selectedSessionIds)
  const enterBatchMode = useSessionStore((s) => s.enterBatchMode)
  const exitBatchMode = useSessionStore((s) => s.exitBatchMode)
  const toggleSessionSelected = useSessionStore((s) => s.toggleSessionSelected)
  const selectSessions = useSessionStore((s) => s.selectSessions)
  const deselectSessions = useSessionStore((s) => s.deselectSessions)
  const renameSession = useSessionStore((s) => s.renameSession)
  const setSessionArchived = useSessionStore((s) => s.setSessionArchived)
  const setSessionsArchived = useSessionStore((s) => s.setSessionsArchived)
  const addToast = useUIStore((s) => s.addToast)
  const sidebarOpen = useUIStore((s) => s.sidebarOpen)
  const sidebarPosition = useUIStore((s) => s.sidebarPosition)
  const setSidebarOpen = useUIStore((s) => s.setSidebarOpen)
  const toggleSidebar = useUIStore((s) => s.toggleSidebar)
  const activeModal = useUIStore((s) => s.activeModal)
  const openModal = useUIStore((s) => s.openModal)
  const closeModal = useUIStore((s) => s.closeModal)
  const activeTabId = useTabStore((s) => s.activeTabId)
  const tabs = useTabStore((s) => s.tabs)
  const activeSettingsTab = useUIStore((s) => s.activeSettingsTab)
  const isRemoteMode = useServerConnectionStore((s) => s.activeMode === 'remote')
  const showPhoneConnection = getDesktopHost().isDesktop
  const showServerEnvironmentSwitcher = SERVER_CONNECTION_UI_ENABLED && showPhoneConnection
  const phoneConnectionActive = showPhoneConnection && activeTabId === SETTINGS_TAB_ID && activeSettingsTab === 'h5Access'
  // Only which sessions are running or waiting, never the session map itself:
  // that changes on every streamed token of every session, and re-rendering the
  // whole project tree for each one kept the window busy while long runs
  // streamed (#1480). `useShallow` keeps an unchanged id list from re-rendering.
  const runningChatSessionIds = useChatStore(useShallow((s) =>
    Object.keys(s.sessions).filter((sessionId) => {
      const sessionState = s.sessions[sessionId]!
      return (
        sessionState.chatState !== 'idle' ||
        sessionState.isPreparingTurn === true ||
        sessionState.cliRunState === 'running' ||
        hasRunningBackgroundTasks(sessionState.backgroundAgentTasks)
      )
    })))
  const connectedChatSessionIds = useChatStore(useShallow((s) =>
    Object.keys(s.sessions).filter((sessionId) => s.sessions[sessionId]?.connectionState === 'connected'),
  ))
  const attentionSessionIdList = useChatStore(useShallow((s) => collectAttentionIds(s.sessions)))
  const liveActivity = useLiveSessionActivity()
  const closeTab = useTabStore((s) => s.closeTab)
  const disconnectSession = useChatStore((s) => s.disconnectSession)
  const fileManagerPlatform = useOpenTargetStore((s) => (
    s.platform ?? s.targets.find((target) => target.kind === 'file_manager')?.platform ?? null
  ))
  const ensureOpenTargets = useOpenTargetStore((s) => s.ensureTargets)
  const [contextMenu, setContextMenu] = useState<{ id: string; x: number; y: number; anchorTop?: number } | null>(null)
  // Archived sessions replace the project list in place, for one project or all.
  const [archiveView, setArchiveView] = useState<{ projectRoot?: string } | null>(null)
  const [projectContextMenu, setProjectContextMenu] = useState<{ key: string; x: number; y: number } | null>(null)
  const [projectHeaderMenu, setProjectHeaderMenu] = useState<{ type: SidebarHeaderMenuType; x: number; y: number } | null>(null)
  const [projectHeaderSubmenu, setProjectHeaderSubmenu] = useState<{ type: 'organize' | 'sort'; x: number; y: number } | null>(null)
  const [pendingDeleteSessionId, setPendingDeleteSessionId] = useState<string | null>(null)
  const [pendingBatchDeleteSessionIds, setPendingBatchDeleteSessionIds] = useState<string[] | null>(null)
  const [isBatchDeleting, setIsBatchDeleting] = useState(false)
  const [isBatchArchiving, setIsBatchArchiving] = useState(false)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [lastSelectedSessionId, setLastSelectedSessionId] = useState<string | null>(null)
  const [expandedProjectKeys, setExpandedProjectKeys] = useState<Set<string>>(new Set())
  const [collapsedProjectKeys, setCollapsedProjectKeys] = useState<Set<string>>(() => readStoredProjectCollapsed())
  const collapsedProjectCompareKeys = useMemo(
    () => new Set([...collapsedProjectKeys].map(normalizePathKey)),
    [collapsedProjectKeys],
  )
  const [projectOrder, setProjectOrder] = useState<string[]>(() => readStoredProjectOrder())
  const [pinnedProjectKeys, setPinnedProjectKeys] = useState<string[]>(() => readStoredProjectPins())
  const pinnedProjectCompareKeySet = useMemo(
    () => new Set(pinnedProjectKeys.map(normalizePathKey)),
    [pinnedProjectKeys],
  )
  const pinnedSessionIds = useSessionStore((s) => s.pinnedSessionIds)
  const [showHiddenProjects, setShowHiddenProjects] = useState(false)
  const [hiddenProjectKeys, setHiddenProjectKeys] = useState<Set<string>>(() => readStoredProjectHidden())
  const hiddenProjectCompareKeys = useMemo(
    () => new Set([...hiddenProjectKeys].map(normalizePathKey)),
    [hiddenProjectKeys],
  )
  const projectSessionTotalsByCompareKey = useMemo(() => {
    const totals = new Map<string, number>()
    for (const [key, count] of Object.entries(projectSessionTotals)) {
      const compareKey = normalizePathKey(key)
      totals.set(compareKey, (totals.get(compareKey) ?? 0) + count)
    }
    return totals
  }, [projectSessionTotals])
  const [projectOrganization, setProjectOrganizationState] = useState<SidebarProjectOrganization>(() => readStoredProjectOrganization())
  const [projectSortBy, setProjectSortByState] = useState<SidebarProjectSortBy>(() => readStoredProjectSortBy())
  const [draggingProjectKey, setDraggingProjectKey] = useState<string | null>(null)
  const [projectDropTarget, setProjectDropTarget] = useState<{ key: string; position: 'before' | 'after' } | null>(null)
  const [projectEditor, setProjectEditor] = useState<ProjectEditorState | null>(null)
  const [projectEditorError, setProjectEditorError] = useState<string | null>(null)
  const [projectEditorLoading, setProjectEditorLoading] = useState(false)
  const [highlightedProject, setHighlightedProject] = useState<{ key: string; nonce: number } | null>(null)
  const [hoveredGitPr, setHoveredGitPr] = useState<
    | {
        kind: 'session'
        sessionId: string
        anchorRect: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>
        pinned?: boolean
      }
    | {
        kind: 'project'
        projectKey: string
        sessionId: string
        title: string
        anchorRect: Pick<DOMRect, 'top' | 'right' | 'bottom' | 'left'>
        pinned?: boolean
      }
    | null
  >(null)
  const gitPrShowTimerRef = useRef<number | null>(null)
  const gitPrHideTimerRef = useRef<number | null>(null)
  const gitPrStatuses = useGitPrStatusStore((s) => s.statusesBySessionId)
  const refreshingGitPrIds = useGitPrStatusStore((s) => s.refreshingSessionIds)
  const projectDisplayNameRevision = useProjectDisplayNameRevision()
  const suppressProjectClickRef = useRef<string | null>(null)
  const pendingLocateProjectKeyRef = useRef<string | null>(null)
  const highlightProjectNonceRef = useRef(0)
  const highlightProjectTimerRef = useRef<number | null>(null)
  const sessionContextMenuRef = useRef<HTMLDivElement>(null)
  const projectContextMenuRef = useRef<HTMLDivElement>(null)
  const projectHeaderMenuRef = useRef<HTMLDivElement>(null)
  const projectHeaderSubmenuRef = useRef<HTMLDivElement>(null)
  const projectHeaderActionsRef = useRef<HTMLDivElement>(null)
  const sidebarPreferenceRevisionRef = useRef(0)
  const pinnedSessionIdsRef = useRef<string[]>(pinnedSessionIds)
  pinnedSessionIdsRef.current = pinnedSessionIds
  useEffect(() => {
    useSessionStore.getState().hydratePinnedSessionsFromCache()
  }, [])
  const sessionScrollAreaRef = useRef<HTMLDivElement>(null)
  const pendingSessionScrollAnchorRef = useRef<SessionScrollAnchor | null>(null)
  const refreshSessionList = useCallback(async () => {
    await fetchSessions()
    return (useSessionStore.getState().consecutiveRefreshFailures ?? 0) === 0
  }, [fetchSessions])
  const refreshSessionsNow = useSessionListAutoRefresh(refreshSessionList, indexBuilding)

  useEffect(() => useSessionStore.subscribe((nextState, previousState) => {
    if (nextState.sessions === previousState.sessions) return

    pendingSessionScrollAnchorRef.current = null
    if (
      nextState.indexStatus === previousState.indexStatus
      || nextState.indexStatus?.mode !== 'on'
      || nextState.indexStatus.state !== 'building'
    ) {
      return
    }

    const scrollArea = sessionScrollAreaRef.current
    if (!scrollArea || scrollArea.scrollTop <= 0) return
    pendingSessionScrollAnchorRef.current = readFirstVisibleSessionAnchor(scrollArea)
  }), [])

  useLayoutEffect(() => {
    const anchor = pendingSessionScrollAnchorRef.current
    pendingSessionScrollAnchorRef.current = null
    if (!anchor) return

    const scrollArea = sessionScrollAreaRef.current
    if (!scrollArea || scrollArea.scrollTop <= 0) return
    const row = findSessionRow(scrollArea, anchor.sessionId)
    if (!row) return

    const topOffset = row.getBoundingClientRect().top - scrollArea.getBoundingClientRect().top
    const delta = topOffset - anchor.topOffset
    if (Number.isFinite(delta) && delta !== 0) {
      scrollArea.scrollTop += delta
    }
  }, [sessions])

  useEffect(() => {
    if (!contextMenu) return
    if (!sidebarOpen) setContextMenu(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sidebarOpen])

  useEffect(() => {
    if (!projectContextMenu || isRemoteMode) return
    void ensureOpenTargets()
  }, [ensureOpenTargets, isRemoteMode, projectContextMenu])

  const closeAllSidebarMenus = useCallback(() => {
    setContextMenu(null)
    setProjectContextMenu(null)
    setProjectHeaderMenu(null)
    setProjectHeaderSubmenu(null)
    setHoveredGitPr(null)
  }, [])

  const hasOpenSidebarMenu = contextMenu !== null || projectContextMenu !== null || projectHeaderMenu !== null || projectHeaderSubmenu !== null

  // Each menu already stops propagation on its own container, so listing them
  // as "inside" reproduces the previous behavior. `triggerRef` covers the two
  // project-header buttons: without it their own click would reopen the menu
  // this hook just closed.
  useDismissable({
    open: hasOpenSidebarMenu,
    refs: [sessionContextMenuRef, projectContextMenuRef, projectHeaderMenuRef, projectHeaderSubmenuRef],
    triggerRef: projectHeaderActionsRef,
    onDismiss: closeAllSidebarMenus,
  })

  // Scope scroll dismissal to the sidebar's own scroll container instead of
  // `useDismissable`'s global capture scroll listener, so live chat streaming
  // auto-scroll in `#content-area` does not dismiss open sidebar menus.
  useEffect(() => {
    if (!hasOpenSidebarMenu) return
    const scrollArea = sessionScrollAreaRef.current
    window.addEventListener('resize', closeAllSidebarMenus)
    scrollArea?.addEventListener('scroll', closeAllSidebarMenus)
    return () => {
      window.removeEventListener('resize', closeAllSidebarMenus)
      scrollArea?.removeEventListener('scroll', closeAllSidebarMenus)
    }
  }, [closeAllSidebarMenus, hasOpenSidebarMenu])

  const isRightSidebar = sidebarPosition === 'right'

  const sessionContextMenuPosition = useAnchoredPosition({
    open: contextMenu !== null,
    anchorRect: {
      top: contextMenu?.anchorTop ?? contextMenu?.y ?? 0,
      bottom: contextMenu?.y ?? 0,
      left: contextMenu?.x ?? 0,
      right: contextMenu?.x ?? 0,
    },
    floatingRef: sessionContextMenuRef,
    placement: isRightSidebar ? 'bottom-end' : 'bottom-start',
    offset: 0,
    clampHeight: true,
  })

  // Open archive tabs keep their metadata in the store, outside the default list.
  const filteredSessions = useMemo(() => sessions.filter((session) => !session.archived), [sessions])
  const pinnedSessionIdSet = useMemo(() => new Set(pinnedSessionIds), [pinnedSessionIds])
  const visiblePinnedSessions = useMemo(() => {
    if (pinnedSessionIds.length === 0) return []
    const visibleById = new Map<string, SessionListItem>()
    for (const session of filteredSessions) {
      if (hiddenProjectCompareKeys.size > 0 && hiddenProjectCompareKeys.has(getSessionProjectCompareKey(session))) continue
      visibleById.set(session.id, session)
    }
    const ordered: SessionListItem[] = []
    for (const id of pinnedSessionIds) {
      const session = visibleById.get(id)
      if (session) ordered.push(session)
    }
    return ordered
  }, [filteredSessions, hiddenProjectCompareKeys, pinnedSessionIds])
  const visiblePinnedSessionIdSet = useMemo(
    () => new Set(visiblePinnedSessions.map((session) => session.id)),
    [visiblePinnedSessions],
  )
  const visiblePinnedSessionIds = useMemo(
    () => visiblePinnedSessions.map((session) => session.id),
    [visiblePinnedSessions],
  )

  const projectGroups = useMemo(
    () => groupByProject(filteredSessions, projectSortBy, resolveProjectDisplayName, projectArchivedTotals),
    [filteredSessions, projectDisplayNameRevision, projectSortBy, projectArchivedTotals],
  )
  const orderedProjectGroups = useMemo(
    () => applyProjectOrder(projectGroups, projectOrder, pinnedProjectKeys, projectOrganization, projectSortBy),
    [projectGroups, projectOrder, pinnedProjectKeys, projectOrganization, projectSortBy],
  )
  const visibleProjectGroups = useMemo(() => {
    if (hiddenProjectCompareKeys.size === 0) return orderedProjectGroups
    return orderedProjectGroups.filter((project) => (
      !hiddenProjectCompareKeys.has(normalizePathKey(project.key))
    ))
  }, [hiddenProjectCompareKeys, orderedProjectGroups])
  /**
   * 任务视图和「整理侧边栏 → 按时间顺序」是同一个状态：铃铛亮 ⟺ 组织方式是
   * `time`。这个选项本来就承诺按时间排，此前却仍旧按工作区分组，两个入口指向
   * 一份持久化偏好比再引入一个平行开关更省事，也不会有两处互相说不通的状态。
   */
  const isTaskView = projectOrganization === 'time'
  const showInitialLoading = (isLoading || (isTaskView && recentHistory.isLoading)) && sessions.length === 0
  const showRefreshLoading = showInitialLoading
  // Every index state is an implementation detail of how the list is loaded,
  // not something the user acts on. Even `degraded` only changes the source
  // the list is read from — the rows, their order, and search results stay
  // identical — so it stays silent in both the visible sidebar and the live
  // region instead of taking a row to explain itself.
  const selectedCount = selectedSessionIds.size
  const batchArchiveLabel = isBatchMode ? t('sidebar.batchArchiveSelected', { count: selectedCount }) : ''
  const batchDeleteLabel = isBatchMode ? t('sidebar.batchDeleteSelected', { count: selectedCount }) : ''
  const sessionsById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions],
  )
  // A lead whose own turn is idle while its teammates still work (#2111).
  // Merged into `runningSessionIds` so the row spinner, task-view grouping, and
  // single/batch archive guards stay consistent with the tab bar (#1524).
  const teamRunningSessionIds = useTeamRunningSessionIds()
  const connectedChatSessionIdSet = useMemo(() => new Set(connectedChatSessionIds), [connectedChatSessionIds])
  const { runningSessionIds, attentionSessionIds } = useMemo(() => {
    const running = new Set<string>()
    const attention = new Set<string>(attentionSessionIdList)
    for (const tab of tabs) {
      if (tab.type === 'session' && tab.status === 'running') running.add(tab.sessionId)
    }
    for (const sessionId of runningChatSessionIds) running.add(sessionId)
    for (const sessionId of teamRunningSessionIds) running.add(sessionId)
    // Merge server-reported live activity for sessions this renderer does not
    // hold a connected socket to (restored unvisited tabs, backgrounded runs,
    // detached Antigravity ACP wakeups, or sessions active in another window).
    for (const [sessionId, state] of liveActivity) {
      if (connectedChatSessionIdSet.has(sessionId)) continue
      if (state === 'waiting') {
        attention.add(sessionId)
        running.add(sessionId)
      } else {
        running.add(sessionId)
      }
    }
    return { runningSessionIds: running, attentionSessionIds: attention }
  }, [attentionSessionIdList, connectedChatSessionIdSet, liveActivity, runningChatSessionIds, tabs, teamRunningSessionIds])
  const lastMissingLiveFetchKeyRef = useRef('')
  useEffect(() => {
    if (liveActivity.size === 0) {
      lastMissingLiveFetchKeyRef.current = ''
      return
    }
    if (isLoading) return
    const missingIds = [...liveActivity.keys()].filter((id) => !sessionsById.has(id)).sort()
    if (missingIds.length === 0) {
      lastMissingLiveFetchKeyRef.current = ''
      return
    }
    const missingKey = missingIds.join(',')
    if (lastMissingLiveFetchKeyRef.current === missingKey) return
    lastMissingLiveFetchKeyRef.current = missingKey
    void fetchSessions()
  }, [fetchSessions, isLoading, liveActivity, sessionsById])
  useEffect(() => {
    if (!isTaskView || archiveView) return
    if (!recentHistory.initialized && !recentHistory.isLoading && !recentHistory.error) {
      void useSessionStore.getState().loadMoreRecentSessions()
    }
  }, [archiveView, isTaskView, recentHistory.error, recentHistory.initialized, recentHistory.isLoading])
  useEffect(() => {
    if (isTaskView) return
    useSessionStore.getState().releaseRecentHistory()
  }, [isTaskView])
  useEffect(() => () => {
    useSessionStore.getState().releaseRecentHistory()
  }, [])
  // Row times ("10m ago") and the task view's day buckets read the clock. They
  // used to refresh as a side effect of re-rendering on every streamed token;
  // a minute tick keeps them current without that.
  const [clockMinute, setClockMinute] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setClockMinute(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const taskGroups = useMemo(() => {
    if (!isTaskView) return []
    // 隐藏的项目在任务视图里也要隐藏，否则两个视图对「有哪些会话」说法不一致。
    const visibleSessions = hiddenProjectCompareKeys.size === 0
      ? filteredSessions
      : filteredSessions.filter((session) => !hiddenProjectCompareKeys.has(getSessionProjectCompareKey(session)))
    // `clockMinute` only schedules the regrouping; the buckets read the clock now.
    void clockMinute
    return buildSidebarTaskGroups(visibleSessions, runningSessionIds, Date.now(), pinnedSessionIds)
  }, [clockMinute, filteredSessions, hiddenProjectCompareKeys, isTaskView, pinnedSessionIds, runningSessionIds])
  // Batch Shift+Click range selection must follow visual rendered order so
  // adjacent rows in the Pinned section or across projects never select
  // intermediate unpinned or hidden-project rows by timestamp.
  const renderedSessionIds = useMemo(() => {
    if (isTaskView) {
      return taskGroups.flatMap((group) => group.sessions.map((session) => session.id))
    }
    const ids = [...visiblePinnedSessionIds]
    for (const project of visibleProjectGroups) {
      if (collapsedProjectCompareKeys.has(normalizePathKey(project.key))) continue
      const unpinnedSessions = visiblePinnedSessionIdSet.size === 0
        ? project.sessions
        : project.sessions.filter((session) => !visiblePinnedSessionIdSet.has(session.id))
      const visibleItems = getVisibleProjectSessions(
        unpinnedSessions,
        expandedProjectKeys.has(project.key),
        activeTabId,
        attentionSessionIds,
      )
      for (const session of visibleItems) ids.push(session.id)
    }
    return ids
  }, [
    activeTabId,
    attentionSessionIds,
    collapsedProjectCompareKeys,
    expandedProjectKeys,
    isTaskView,
    taskGroups,
    visiblePinnedSessionIdSet,
    visiblePinnedSessionIds,
    visibleProjectGroups,
  ])
  const visibleBatchSessionIds = useMemo(() => {
    if (isTaskView) {
      return taskGroups.flatMap((group) => group.sessions.map((session) => session.id))
    }
    const ids = [...visiblePinnedSessionIds]
    for (const project of visibleProjectGroups) {
      for (const session of project.sessions) {
        if (!visiblePinnedSessionIdSet.has(session.id)) ids.push(session.id)
      }
    }
    return ids
  }, [isTaskView, taskGroups, visiblePinnedSessionIdSet, visiblePinnedSessionIds, visibleProjectGroups])
  const workspaceLabelFor = useCallback(
    (session: SessionListItem) => getSessionWorkspaceLabel(session, resolveProjectDisplayName),
    // 改过的项目名要跟着变；与 projectGroups 同一个 revision 依赖。
    [projectDisplayNameRevision],
  )
  const pendingBatchDeleteSessions = useMemo(
    () => (pendingBatchDeleteSessionIds ?? [])
      .map((sessionId) => sessionsById.get(sessionId))
      .filter((session): session is SessionListItem => Boolean(session)),
    [pendingBatchDeleteSessionIds, sessionsById],
  )
  const expanded = sidebarOpen
  const activeSessionTabId = useMemo(() => {
    if (!activeTabId) return null
    const current = tabs.find((tab) => tab.sessionId === activeTabId)
    return current?.type === 'session' ? current.sessionId : null
  }, [activeTabId, tabs])

  const projectMainGitPrByKey = useMemo(() => {
    if (isTaskView) return new Map<string, ProjectMainGitPrResolution<SessionListItem>>()
    const resolved = new Map<string, ProjectMainGitPrResolution<SessionListItem>>()
    for (const project of visibleProjectGroups) {
      const entry = resolveProjectMainGitPrStatus(project.sessions, gitPrStatuses, {
        projectWorkDir: project.workDir,
        activeSessionId: activeTabId,
        runningSessionIds,
      })
      if (entry) resolved.set(project.key, entry)
    }
    return resolved
  }, [activeTabId, gitPrStatuses, isTaskView, runningSessionIds, visibleProjectGroups])

  const coveredProjectMainWorkDirKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const project of visibleProjectGroups) {
      const entry = projectMainGitPrByKey.get(project.key)
      if (!entry) continue
      const statusDirKey = normalizeGitPrWorkDirKey(entry.status.workDir)
      if (statusDirKey) keys.add(statusDirKey)
      const projectDirKey = normalizeGitPrWorkDirKey(project.workDir)
      if (projectDirKey) keys.add(projectDirKey)
    }
    return keys
  }, [projectMainGitPrByKey, visibleProjectGroups])

  const pinnedGitPrStatuses = useMemo(
    () => (
      isTaskView
        ? {}
        : selectSessionGitPrStatusesForFlatList(visiblePinnedSessions, gitPrStatuses, {
            runningSessionIds,
            excludedWorkDirKeys: coveredProjectMainWorkDirKeys,
          })
    ),
    [coveredProjectMainWorkDirKeys, gitPrStatuses, isTaskView, runningSessionIds, visiblePinnedSessions],
  )

  const taskViewGitPrStatuses = useMemo(() => {
    if (!isTaskView) return {}
    const flatSessions = taskGroups.flatMap((group) => group.sessions)
    return selectSessionGitPrStatusesForFlatList(flatSessions, gitPrStatuses, {
      runningSessionIds,
    })
  }, [gitPrStatuses, isTaskView, runningSessionIds, taskGroups])

  const gitPrTrackedSessionIds = useMemo(() => {
    if (!expanded || archiveView) return []
    if (isTaskView) return renderedSessionIds
    const ids = [...renderedSessionIds]
    const seen = new Set(ids)
    for (const project of visibleProjectGroups) {
      const primaryMainSession = pickPrimaryMainWorkspaceSession(project.sessions)
      if (primaryMainSession && !seen.has(primaryMainSession.id)) {
        seen.add(primaryMainSession.id)
        ids.push(primaryMainSession.id)
      }
    }
    return ids
  }, [archiveView, expanded, isTaskView, renderedSessionIds, visibleProjectGroups])

  useSidebarGitPrStatuses({
    sessionIds: gitPrTrackedSessionIds,
    activeSessionId: activeSessionTabId,
    runningSessionIds,
    enabled: (expanded && !archiveView) || Boolean(activeSessionTabId),
  })

  const clearGitPrHoverTimers = useCallback(() => {
    if (gitPrShowTimerRef.current !== null) {
      window.clearTimeout(gitPrShowTimerRef.current)
      gitPrShowTimerRef.current = null
    }
    if (gitPrHideTimerRef.current !== null) {
      window.clearTimeout(gitPrHideTimerRef.current)
      gitPrHideTimerRef.current = null
    }
  }, [])

  const handleGitPrDismiss = useCallback(() => {
    clearGitPrHoverTimers()
    setHoveredGitPr(null)
  }, [clearGitPrHoverTimers])

  useEffect(() => () => clearGitPrHoverTimers(), [clearGitPrHoverTimers])

  useEffect(() => {
    if (!expanded || hasOpenSidebarMenu) {
      clearGitPrHoverTimers()
      setHoveredGitPr(null)
    }
  }, [clearGitPrHoverTimers, expanded, hasOpenSidebarMenu])

  const handleGitPrHoverStart = useCallback((session: SessionListItem, rect: DOMRect) => {
    if (hasOpenSidebarMenu || isBatchMode) return
    clearGitPrHoverTimers()
    const anchorRect = { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left }
    gitPrShowTimerRef.current = window.setTimeout(() => {
      setHoveredGitPr((current) => (
        current?.pinned
          ? current
          : { kind: 'session', sessionId: session.id, anchorRect, pinned: false }
      ))
    }, 220)
  }, [clearGitPrHoverTimers, hasOpenSidebarMenu, isBatchMode])

  const handleGitPrHoverEnd = useCallback(() => {
    clearGitPrHoverTimers()
    gitPrHideTimerRef.current = window.setTimeout(() => {
      setHoveredGitPr((current) => (current?.pinned ? current : null))
    }, 160)
  }, [clearGitPrHoverTimers])

  const handleGitPrOpenPopover = useCallback((session: SessionListItem, rect: DOMRect) => {
    if (hasOpenSidebarMenu || isBatchMode) return
    clearGitPrHoverTimers()
    const anchorRect = { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left }
    setHoveredGitPr((current) => (
      current?.kind === 'session' && current.sessionId === session.id && current.pinned
        ? null
        : { kind: 'session', sessionId: session.id, anchorRect, pinned: true }
    ))
  }, [clearGitPrHoverTimers, hasOpenSidebarMenu, isBatchMode])

  const handleProjectGitPrHoverStart = useCallback((
    projectKey: string,
    title: string,
    sessionId: string,
    rect: DOMRect,
  ) => {
    if (hasOpenSidebarMenu || isBatchMode) return
    clearGitPrHoverTimers()
    const anchorRect = { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left }
    gitPrShowTimerRef.current = window.setTimeout(() => {
      setHoveredGitPr((current) => (
        current?.pinned
          ? current
          : { kind: 'project', projectKey, title, sessionId, anchorRect, pinned: false }
      ))
    }, 220)
  }, [clearGitPrHoverTimers, hasOpenSidebarMenu, isBatchMode])

  const handleProjectGitPrOpenPopover = useCallback((
    projectKey: string,
    title: string,
    sessionId: string,
    rect: DOMRect,
  ) => {
    if (hasOpenSidebarMenu || isBatchMode) return
    clearGitPrHoverTimers()
    const anchorRect = { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left }
    setHoveredGitPr((current) => (
      current?.kind === 'project' && current.projectKey === projectKey && current.pinned
        ? null
        : { kind: 'project', projectKey, title, sessionId, anchorRect, pinned: true }
    ))
  }, [clearGitPrHoverTimers, hasOpenSidebarMenu, isBatchMode])

  const handleGitPrPopoverMouseEnter = useCallback(() => {
    clearGitPrHoverTimers()
  }, [clearGitPrHoverTimers])

  const handleGitPrPromptAction = useCallback((sessionId: string, promptText: string | null) => {
    if (!promptText) return
    const targetSession = sessionsById.get(sessionId)
    if (targetSession) {
      useSessionStore.getState().openHistoricalSession(targetSession)
    }
    useChatStore.getState().connectToSession(sessionId)
    useChatStore.getState().queueComposerPrefill(
      sessionId,
      { text: promptText, mode: 'append' },
      { restoreMissingSession: true },
    )
  }, [sessionsById])
  // Only the packaged app has a version worth showing; the browser host
  // answers with a placeholder.
  const [appVersion, setAppVersion] = useState<string | null>(null)
  useEffect(() => {
    if (!isDesktopRuntime) return
    let cancelled = false
    Promise.resolve()
      .then(() => desktopHost.app.getVersion())
      .then((version) => {
        if (!cancelled && typeof version === 'string' && version.trim()) setAppVersion(version.trim())
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const applySidebarProjectPreferences = useCallback((
    preferences: SidebarProjectPreferences,
    options?: { authoritative?: boolean },
  ) => {
    const normalized = normalizeSidebarProjectPreferences(preferences)
    setProjectOrder(normalized.projectOrder)
    setPinnedProjectKeys(normalized.pinnedProjects)
    if (options?.authoritative) {
      useSessionStore.getState().hydratePinnedSessionsFromPreferences(normalized.pinnedSessions, {
        authoritative: true,
      })
    }
    setHiddenProjectKeys(new Set(normalized.hiddenProjects))
    setProjectOrganizationState(normalized.projectOrganization)
    setProjectSortByState(normalized.projectSortBy)
  }, [])

  const persistSidebarProjectPreferences = useCallback((
    preferences: SidebarProjectPreferences,
    serverPatch?: Partial<SidebarProjectPreferences>,
  ) => {
    const normalized = normalizeSidebarProjectPreferences(preferences)
    sidebarPreferenceRevisionRef.current += 1
    writeCachedSidebarProjectPreferences(normalized)
    if (desktopUiPreferencesRequest) {
      const request = desktopUiPreferencesRequest
      queueMicrotask(() => onDesktopUiPreferencesConsumed?.(request))
    }
    // Send field-scoped patches so project-level sidebar edits on Desktop
    // never overwrite `pinnedSessions` modified from Mobile/H5 (and vice versa).
    const payload: Partial<SidebarProjectPreferences> = serverPatch ?? {
      projectOrder: normalized.projectOrder,
      pinnedProjects: normalized.pinnedProjects,
      hiddenProjects: normalized.hiddenProjects,
      projectOrganization: normalized.projectOrganization,
      projectSortBy: normalized.projectSortBy,
    }
    return desktopUiPreferencesApi.updateSidebarPreferences(payload).catch(() => undefined)
  }, [desktopUiPreferencesRequest, onDesktopUiPreferencesConsumed])

  const restoreHiddenProjectForWorkDir = useCallback((workDir: string | null | undefined, exact = false) => {
    if (!workDir) return
    setHiddenProjectKeys((current) => {
      const next = new Set([...current].filter((projectKey) => exact
        ? normalizePathKey(projectKey) !== normalizePathKey(workDir)
        : !projectPathMatches(projectKey, workDir)))
      if (next.size === current.size) return current
      persistSidebarProjectPreferences(buildSidebarProjectPreferences(
        projectOrder,
        pinnedProjectKeys,
        next,
        projectOrganization,
        projectSortBy,
        pinnedSessionIdsRef.current,
      ))
      return next
    })
  }, [persistSidebarProjectPreferences, pinnedProjectKeys, projectOrder, projectOrganization, projectSortBy])

  useEffect(() => {
    if (!desktopUiPreferencesRequest) return

    let cancelled = false
    const request = desktopUiPreferencesRequest
    const startRevision = sidebarPreferenceRevisionRef.current

    void request
      .then((response) => {
        if (cancelled) return
        if (startRevision !== sidebarPreferenceRevisionRef.current) return

        const localPreferences = readCachedSidebarProjectPreferences()
        const serverPreferences = normalizeSidebarProjectPreferences(response.preferences.sidebar)
        const effectivePreferences = response.exists ? serverPreferences : localPreferences

        applySidebarProjectPreferences(effectivePreferences, { authoritative: response.exists })
        if (!response.exists && serverPreferences.pinnedSessions.length > 0) {
          useSessionStore.getState().hydratePinnedSessionsFromPreferences(serverPreferences.pinnedSessions, {
            authoritative: true,
          })
        }
        writeCachedSidebarProjectPreferences({
          ...effectivePreferences,
          pinnedSessions: useSessionStore.getState().pinnedSessionIds,
        })

        if (!response.exists && hasSidebarProjectPreferences(localPreferences)) {
          // Omit `pinnedSessions` from legacy localStorage backfill: pins are
          // server-authoritative in `session-pins.json`, so backfilling local
          // cache would race startup and could upload pins across servers.
          void desktopUiPreferencesApi.updateSidebarPreferences({
            projectOrder: localPreferences.projectOrder,
            pinnedProjects: localPreferences.pinnedProjects,
            hiddenProjects: localPreferences.hiddenProjects,
            projectOrganization: localPreferences.projectOrganization,
            projectSortBy: localPreferences.projectSortBy,
          }).catch(() => undefined)
        }
      })
      .catch(() => {
        // The sidebar remains usable with the local cache if the server is still booting.
      })
      .finally(() => {
        if (!cancelled) onDesktopUiPreferencesConsumed?.(request)
      })

    return () => {
      cancelled = true
    }
  }, [applySidebarProjectPreferences, desktopUiPreferencesRequest, onDesktopUiPreferencesConsumed])

  const handleContextMenu = useCallback((e: React.MouseEvent, id: string) => {
    e.preventDefault()
    if (isBatchMode) return
    setProjectContextMenu(null)
    setProjectHeaderMenu(null)
    setProjectHeaderSubmenu(null)
    setContextMenu({ id, x: e.clientX, y: e.clientY })
  }, [isBatchMode])

  const handleOpenSessionMenu = useCallback((event: React.MouseEvent<HTMLButtonElement>, id: string) => {
    if (isBatchMode) return
    const rect = event.currentTarget.getBoundingClientRect()
    setProjectContextMenu(null)
    setProjectHeaderMenu(null)
    setProjectHeaderSubmenu(null)
    setContextMenu({ id, x: rect.right, y: rect.bottom + 4, anchorTop: rect.top - 4 })
  }, [isBatchMode])

  const handleProjectDragStart = useCallback((event: React.DragEvent, projectKey: string) => {
    if (isBatchMode || (!pinnedProjectCompareKeySet.has(normalizePathKey(projectKey)) && projectOrganization === 'project')) {
      event.preventDefault()
      return
    }
    suppressProjectClickRef.current = projectKey
    setDraggingProjectKey(projectKey)
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', projectKey)
  }, [isBatchMode, pinnedProjectCompareKeySet, projectOrganization])

  const handleProjectDragOver = useCallback((event: React.DragEvent<HTMLElement>, projectKey: string) => {
    const sourceProjectKey = draggingProjectKey || event.dataTransfer.getData('text/plain')
    if (!sourceProjectKey || normalizePathKey(sourceProjectKey) === normalizePathKey(projectKey)) return
    const sourcePinned = pinnedProjectCompareKeySet.has(normalizePathKey(sourceProjectKey))
    const targetPinned = pinnedProjectCompareKeySet.has(normalizePathKey(projectKey))
    if (sourcePinned !== targetPinned || (!sourcePinned && projectOrganization === 'project')) {
      setProjectDropTarget((current) => (current ? null : current))
      return
    }
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    const position = getProjectDropPosition(event)
    setProjectDropTarget((current) => (
      current?.key === projectKey && current.position === position
        ? current
        : { key: projectKey, position }
    ))
  }, [draggingProjectKey, pinnedProjectCompareKeySet, projectOrganization])

  const clearProjectDragState = useCallback(() => {
    setDraggingProjectKey(null)
    setProjectDropTarget(null)
    window.setTimeout(() => {
      suppressProjectClickRef.current = null
    }, 0)
  }, [])

  const handleProjectDrop = useCallback((event: React.DragEvent<HTMLElement>, targetProjectKey: string) => {
    event.preventDefault()
    const sourceProjectKey = draggingProjectKey || event.dataTransfer.getData('text/plain')
    const dropPosition = projectDropTarget?.key === targetProjectKey
      ? projectDropTarget.position
      : getProjectDropPosition(event)
    if (!sourceProjectKey || normalizePathKey(sourceProjectKey) === normalizePathKey(targetProjectKey)) {
      clearProjectDragState()
      return
    }

    const sourcePinned = pinnedProjectCompareKeySet.has(normalizePathKey(sourceProjectKey))
    const targetPinned = pinnedProjectCompareKeySet.has(normalizePathKey(targetProjectKey))
    if (sourcePinned !== targetPinned || (!sourcePinned && projectOrganization === 'project')) {
      clearProjectDragState()
      return
    }

    if (sourcePinned) {
      const nextPinned = moveProjectKey(
        pinnedProjectKeys,
        sourceProjectKey,
        targetProjectKey,
        dropPosition,
      )
      const pinnedUnchanged = nextPinned.length === pinnedProjectKeys.length
        && nextPinned.every((key, index) => key === pinnedProjectKeys[index])
      if (!pinnedUnchanged) {
        setPinnedProjectKeys(nextPinned)
        persistSidebarProjectPreferences(buildSidebarProjectPreferences(
          projectOrder,
          nextPinned,
          hiddenProjectKeys,
          projectOrganization,
          projectSortBy,
          pinnedSessionIdsRef.current,
        ))
      }
      clearProjectDragState()
      return
    }

    const unpinnedProjectKeys = orderedProjectGroups
      .filter((project) => !pinnedProjectCompareKeySet.has(normalizePathKey(project.key)))
      .map((project) => project.key)
    const nextOrder = moveProjectKey(
      unpinnedProjectKeys,
      sourceProjectKey,
      targetProjectKey,
      dropPosition,
    )
    setProjectOrder(nextOrder)
    persistSidebarProjectPreferences(buildSidebarProjectPreferences(nextOrder, pinnedProjectKeys, hiddenProjectKeys, projectOrganization, projectSortBy, pinnedSessionIdsRef.current))
    clearProjectDragState()
  }, [clearProjectDragState, draggingProjectKey, hiddenProjectKeys, orderedProjectGroups, persistSidebarProjectPreferences, pinnedProjectKeys, pinnedProjectCompareKeySet, projectDropTarget, projectOrder, projectOrganization, projectSortBy])

  const openDraftForWorkDir = useCallback((workDir?: string) => {
    // Do not allocate a standard server session before the user can choose
    // the immutable agent profile in the new-chat composer.
    useUIStore.getState().startNewSessionDraft(workDir)
    const draft = useUIStore.getState().newSessionDraft
    restoreHiddenProjectForWorkDir(draft?.workDir ?? workDir)
    // An empty draft has just moved to the requested project. Only one holding
    // unsent content stays where it was, and that is worth saying.
    if (draft && workDir !== undefined && draft.workDir !== workDir) {
      addToast({ type: 'info', message: t('sidebar.draftResumed') })
    }
    useSessionStore.getState().setActiveSession(null)
    useTabStore.getState().setActiveTab(null)
  }, [addToast, restoreHiddenProjectForWorkDir, t])

  // "New session" and its Cmd+N shortcut: a session in the project of the
  // chat on screen, with profile selection before its first send.
  const createSessionInCurrentProject = useCallback(() => {
    const currentTabId = useTabStore.getState().activeTabId
    const currentSession = currentTabId
      ? useSessionStore.getState().sessions.find((s) => s.id === currentTabId)
      : null
    const workDir = getSessionSeedWorkDir(currentSession)
      ?? (!currentTabId ? useUIStore.getState().newSessionDraft?.workDir : undefined)
    void openDraftForWorkDir(workDir)
  }, [openDraftForWorkDir])
  const newSessionRequest = useUIStore((s) => s.newSessionRequest)
  const handledNewSessionRequest = useRef(newSessionRequest)
  useEffect(() => {
    if (newSessionRequest === handledNewSessionRequest.current) return
    handledNewSessionRequest.current = newSessionRequest
    createSessionInCurrentProject()
  }, [createSessionInCurrentProject, newSessionRequest])

  const openProjectHeaderMenu = useCallback((event: React.MouseEvent, type: SidebarHeaderMenuType) => {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    const width = type === 'create' ? 250 : 270
    setProjectContextMenu(null)
    setContextMenu(null)
    setProjectHeaderSubmenu(null)
    setProjectHeaderMenu({
      type,
      x: Math.max(10, Math.min(rect.right - width, window.innerWidth - width - 10)),
      y: rect.bottom + 8,
    })
  }, [])

  const openProjectHeaderSubmenu = useCallback((event: React.MouseEvent, type: 'organize' | 'sort') => {
    event.stopPropagation()
    const rect = event.currentTarget.getBoundingClientRect()
    const width = type === 'sort' ? 230 : 260
    const fitsRight = rect.right + 8 + width <= window.innerWidth - 10
    const preferredX = fitsRight ? rect.right + 8 : rect.left - width - 8
    setProjectHeaderSubmenu({
      type,
      x: Math.max(10, Math.min(preferredX, window.innerWidth - width - 10)),
      y: Math.max(10, Math.min(rect.top - 8, window.innerHeight - 170)),
    })
  }, [])

  const updateProjectOrganization = useCallback((organization: SidebarProjectOrganization) => {
    setProjectHeaderMenu(null)
    setProjectHeaderSubmenu(null)
    setProjectOrganizationState(organization)
    const nextOrder = organization === 'project' || organization === 'time' ? [] : projectOrder
    if (nextOrder !== projectOrder) setProjectOrder(nextOrder)
    persistSidebarProjectPreferences(buildSidebarProjectPreferences(
      nextOrder,
      pinnedProjectKeys,
      hiddenProjectKeys,
      organization,
      projectSortBy,
      pinnedSessionIdsRef.current,
    ))
  }, [hiddenProjectKeys, persistSidebarProjectPreferences, pinnedProjectKeys, projectOrder, projectSortBy])

  /**
   * 关掉任务视图要回到「上一次用的分组方式」，而不是硬回默认值：按项目排过的
   * 人切一次任务视图再切回来，不该被悄悄改成近期项目。
   */
  const lastGroupedOrganizationRef = useRef<SidebarProjectOrganization>('recentProject')
  useEffect(() => {
    if (projectOrganization !== 'time') lastGroupedOrganizationRef.current = projectOrganization
  }, [projectOrganization])

  const toggleTaskView = useCallback(() => {
    updateProjectOrganization(isTaskView ? lastGroupedOrganizationRef.current : 'time')
  }, [isTaskView, updateProjectOrganization])

  const updateProjectSortBy = useCallback((sortBy: SidebarProjectSortBy) => {
    setProjectHeaderMenu(null)
    setProjectHeaderSubmenu(null)
    setProjectSortByState(sortBy)
    const nextOrder: string[] = []
    setProjectOrder(nextOrder)
    persistSidebarProjectPreferences(buildSidebarProjectPreferences(
      nextOrder,
      pinnedProjectKeys,
      hiddenProjectKeys,
      projectOrganization,
      sortBy,
      pinnedSessionIdsRef.current,
    ))
  }, [hiddenProjectKeys, persistSidebarProjectPreferences, pinnedProjectKeys, projectOrganization])

  const closeProjectEditor = useCallback(() => {
    setProjectEditor(null)
    setProjectEditorError(null)
  }, [])

  const openProjectCreator = useCallback(() => {
    setProjectHeaderMenu(null)
    setProjectHeaderSubmenu(null)
    setProjectEditorError(null)
    setProjectEditor({
      mode: 'create',
      sourceFolder: '',
      logicalRoot: '',
      suggestedName: '',
    })
  }, [])

  const updateProjectCreatorSourceFolder = useCallback((sourceFolder: string) => {
    setProjectEditor((current) => current?.mode === 'create'
      ? {
        ...current,
        sourceFolder,
        logicalRoot: sourceFolder,
        suggestedName: sourceFolder ? projectTitle(sourceFolder) : '',
      }
      : current)
  }, [])

  const submitProjectCreation = useCallback(async ({ name, sourceFolder, additionalDirectories }: ProjectEditorSubmission) => {
    setProjectEditorLoading(true)
    setProjectEditorError(null)
    try {
      const project = await desktopUiPreferencesApi.updateProjectDirectories(sourceFolder, additionalDirectories, { createProject: true })
      const sessionId = await useSessionStore.getState().createSession(sourceFolder)
      restoreHiddenProjectForWorkDir(project.projectKey, true)

      useTabStore.getState().openTab(sessionId, t('sidebar.newSession'))
      useChatStore.getState().connectToSession(sessionId)
      closeProjectEditor()

      try {
        await saveProjectDisplayName(project.projectKey, name)
      } catch (displayNameError) {
        addToast({
          type: 'error',
          message: displayNameError instanceof Error
            ? displayNameError.message
            : t('sidebar.projectEditor.actionFailed'),
        })
      }
    } catch (error) {
      setProjectEditorError(error instanceof Error ? error.message : t('sidebar.sessionListFailed'))
    } finally {
      setProjectEditorLoading(false)
    }
  }, [addToast, closeProjectEditor, restoreHiddenProjectForWorkDir, t])

  const openProjectEditor = useCallback((project: ProjectGroup) => {
    if (project.key === 'unknown' || !project.workDir) return
    setProjectContextMenu(null)
    setProjectEditorError(null)
    setProjectEditor({ mode: 'edit', logicalRoot: project.key })
  }, [])

  const submitProjectEdit = useCallback(async ({ name, logicalRoot, additionalDirectories }: ProjectEditorSubmission) => {
    setProjectEditorLoading(true)
    setProjectEditorError(null)
    try {
      await desktopUiPreferencesApi.updateProjectDirectories(logicalRoot, additionalDirectories)
      await saveProjectDisplayName(logicalRoot, name)
      closeProjectEditor()
    } catch (error) {
      setProjectEditorError(error instanceof Error ? error.message : t('sidebar.sessionListFailed'))
    } finally {
      setProjectEditorLoading(false)
    }
  }, [closeProjectEditor, t])

  const restoreProjectFolderName = useCallback(async (logicalRoot: string) => {
    setProjectEditorLoading(true)
    setProjectEditorError(null)
    try {
      await resetProjectDisplayName(logicalRoot)
    } catch (error) {
      setProjectEditorError(error instanceof Error ? error.message : t('sidebar.sessionListFailed'))
      throw error
    } finally {
      setProjectEditorLoading(false)
    }
  }, [t])

  const togglePinnedSession = useCallback((sessionId: string) => {
    setContextMenu(null)
    const nextPinned = !useSessionStore.getState().pinnedSessionIds.includes(sessionId)
    void useSessionStore.getState().setSessionPinned(sessionId, nextPinned).catch(() => {
      addToast({ type: 'error', message: t('sidebar.pinSessionFailed') })
    })
  }, [addToast, t])

  const prunePinnedSessions = useCallback((deletedIds: readonly string[]) => {
    useSessionStore.getState().pruneLocalPinnedSessions(deletedIds)
  }, [])

  const togglePinnedProject = useCallback((projectKey: string) => {
    setProjectContextMenu(null)
    const targetCompareKey = normalizePathKey(projectKey)
    setPinnedProjectKeys((current) => {
      const next = current.some((key) => normalizePathKey(key) === targetCompareKey)
        ? current.filter((key) => normalizePathKey(key) !== targetCompareKey)
        : normalizeProjectKeyList([projectKey, ...current])
      persistSidebarProjectPreferences(buildSidebarProjectPreferences(projectOrder, next, hiddenProjectKeys, projectOrganization, projectSortBy, pinnedSessionIdsRef.current))
      return next
    })
  }, [hiddenProjectKeys, persistSidebarProjectPreferences, projectOrder, projectOrganization, projectSortBy])

  useEffect(() => {
    if (hiddenProjectKeys.size === 0) setShowHiddenProjects(false)
  }, [hiddenProjectKeys.size])

  const openHiddenProjects = () => {
    setProjectHeaderMenu(null)
    setProjectHeaderSubmenu(null)
    setShowHiddenProjects(true)
  }

  const restoreAllHiddenProjects = useCallback(() => {
    setShowHiddenProjects(false)
    setHiddenProjectKeys((current) => {
      if (current.size === 0) return current
      const next = new Set<string>()
      persistSidebarProjectPreferences(buildSidebarProjectPreferences(
        projectOrder,
        pinnedProjectKeys,
        next,
        projectOrganization,
        projectSortBy,
        pinnedSessionIdsRef.current,
      ))
      return next
    })
  }, [persistSidebarProjectPreferences, pinnedProjectKeys, projectOrder, projectOrganization, projectSortBy])

  const toggleHiddenProject = useCallback((project: ProjectGroup) => {
    const targetCompareKey = normalizePathKey(project.key)
    const wasHidden = hiddenProjectCompareKeys.has(targetCompareKey)
    setProjectContextMenu(null)
    setHiddenProjectKeys((current) => {
      const next = new Set(current)
      let removed = false
      for (const key of current) {
        if (normalizePathKey(key) === targetCompareKey) {
          next.delete(key)
          removed = true
        }
      }
      if (!removed) {
        next.add(project.key)
      }
      persistSidebarProjectPreferences(buildSidebarProjectPreferences(projectOrder, pinnedProjectKeys, next, projectOrganization, projectSortBy, pinnedSessionIdsRef.current))
      return next
    })
    if (!wasHidden) {
      addToast({
        type: 'info',
        message: t('sidebar.projectHidden', { project: project.title }),
      })
    }
  }, [addToast, hiddenProjectCompareKeys, persistSidebarProjectPreferences, pinnedProjectKeys, projectOrder, projectOrganization, projectSortBy, t])

  const hideProjectFromSidebar = useCallback((project: ProjectGroup) => {
    const targetCompareKey = normalizePathKey(project.key)
    setProjectContextMenu(null)
    if (hiddenProjectCompareKeys.has(targetCompareKey)) return

    setHiddenProjectKeys((current) => {
      if ([...current].some((key) => normalizePathKey(key) === targetCompareKey)) return current
      const next = new Set(current)
      next.add(project.key)
      persistSidebarProjectPreferences(buildSidebarProjectPreferences(projectOrder, pinnedProjectKeys, next, projectOrganization, projectSortBy, pinnedSessionIdsRef.current))
      return next
    })
    addToast({
      type: 'info',
      message: t('sidebar.projectHidden', { project: project.title }),
    })
  }, [addToast, hiddenProjectCompareKeys, persistSidebarProjectPreferences, pinnedProjectKeys, projectOrder, projectOrganization, projectSortBy, t])

  const copyRemoteProjectPath = useCallback(async (project: ProjectGroup) => {
    setProjectContextMenu(null)
    if (!project.workDir) return
    const ok = await copyTextToClipboard(project.workDir)
    addToast({
      type: ok ? 'success' : 'error',
      message: ok ? t('serverConnection.remotePathCopied') : t('common.copyFailed'),
    })
  }, [addToast, t])

  const openProjectInFileManager = useCallback(async (project: ProjectGroup) => {
    setProjectContextMenu(null)
    try {
      if (!project.workDir) {
        throw new Error(t('sidebar.openInFileManagerUnavailable'))
      }
      const store = useOpenTargetStore.getState()
      await store.ensureTargets()
      const latest = useOpenTargetStore.getState()
      const target = latest.targets.find((item) => item.id === 'finder')
        ?? latest.targets.find((item) => item.kind === 'file_manager')
      if (!target) {
        throw new Error(t('sidebar.openInFileManagerUnavailable'))
      }
      await latest.openTarget(target.id, project.workDir)
    } catch (error) {
      addToast({
        type: 'error',
        message: error instanceof Error ? error.message : t('sidebar.openInFileManagerFailed'),
      })
    }
  }, [addToast, t])

  const handleDelete = useCallback((id: string) => {
    setContextMenu(null)
    setPendingDeleteSessionId(id)
  }, [])

  const handleMarkdown = useCallback((id: string, mode: SessionMarkdownActionMode) => {
    setContextMenu(null)
    const session = sessions.find((item) => item.id === id)
    if (!session) return
    void runSessionMarkdownAction({
      sessionId: session.id,
      title: session.title || t('tabs.untitled'),
      mode,
      addToast,
      t,
    })
  }, [addToast, sessions, t])

  const restoreArchivedSessions = useCallback(async (ids: string[]) => {
    const { failures } = await setSessionsArchived(ids, false)
    if (failures.length > 0) addToast({ type: 'error', message: t('sidebar.archiveRestoreFailed') })
  }, [addToast, setSessionsArchived, t])

  const handleArchive = useCallback(async (id: string) => {
    setContextMenu(null)
    const title = sessions.find((session) => session.id === id)?.title || t('tabs.untitled')
    try {
      await setSessionArchived(id, true)
    } catch (error) {
      addToast({
        type: 'error',
        message: t(error instanceof ApiError && error.status === 409 ? 'sidebar.archiveBusy' : 'sidebar.archiveFailed'),
      })
      return
    }
    addToast({
      type: 'success',
      message: t('sidebar.archivedToast', { title }),
      duration: ARCHIVE_UNDO_DURATION_MS,
      action: { label: t('common.undo'), onClick: () => void restoreArchivedSessions([id]) },
    })
  }, [addToast, restoreArchivedSessions, sessions, setSessionArchived, t])

  const confirmDelete = useCallback(async () => {
    if (!pendingDeleteSessionId) return
    const sessionId = pendingDeleteSessionId
    await deleteSession(sessionId)
    prunePinnedSessions([sessionId])
    disconnectSession(sessionId)
    releaseWorkspaceSession(sessionId)
    closeTab(sessionId)
    setPendingDeleteSessionId(null)
  }, [closeTab, deleteSession, disconnectSession, pendingDeleteSessionId, prunePinnedSessions])

  const handleBatchSessionClick = useCallback((event: React.MouseEvent, id: string) => {
    if (event.shiftKey && lastSelectedSessionId) {
      const start = renderedSessionIds.indexOf(lastSelectedSessionId)
      const end = renderedSessionIds.indexOf(id)
      if (start >= 0 && end >= 0) {
        const [from, to] = start < end ? [start, end] : [end, start]
        selectSessions(renderedSessionIds.slice(from, to + 1))
        setLastSelectedSessionId(id)
        return
      }
    }

    toggleSessionSelected(id)
    setLastSelectedSessionId(id)
  }, [lastSelectedSessionId, renderedSessionIds, selectSessions, toggleSessionSelected])

  /** 两个视图共用一份「点会话行」的行为，避免任务视图漏掉批量模式这一支。 */
  const handleSessionRowClick = useCallback((event: React.MouseEvent, session: SessionListItem) => {
    if (isBatchMode) {
      handleBatchSessionClick(event, session.id)
      return
    }
    useSessionStore.getState().openHistoricalSession(session)
    useChatStore.getState().connectToSession(session.id)
  }, [handleBatchSessionClick, isBatchMode])

  const handleExitBatchMode = useCallback(() => {
    exitBatchMode()
    setLastSelectedSessionId(null)
    setPendingBatchDeleteSessionIds(null)
  }, [exitBatchMode])

  const openArchiveView = useCallback((projectRoot?: string) => {
    closeAllSidebarMenus()
    if (isBatchMode) handleExitBatchMode()
    setArchiveView({ projectRoot })
  }, [closeAllSidebarMenus, handleExitBatchMode, isBatchMode])

  const handleBatchArchive = useCallback(async (ids: string[]) => {
    // Running or waiting sessions would be refused one by one; skip them up
    // front and count them with the server's refusals.
    const busyIds = ids.filter((id) => runningSessionIds.has(id) || attentionSessionIds.has(id))
    const eligibleIds = ids.filter((id) => !busyIds.includes(id))
    setIsBatchArchiving(true)
    try {
      const { successes, failures } = eligibleIds.length > 0
        ? await setSessionsArchived(eligibleIds, true)
        : { successes: [], failures: [] }
      if (successes.length > 0) {
        addToast({
          type: 'success',
          message: t('sidebar.batchArchiveSucceeded', { count: successes.length }),
          duration: ARCHIVE_UNDO_DURATION_MS,
          action: { label: t('common.undo'), onClick: () => void restoreArchivedSessions(successes) },
        })
      }
      const failedCount = busyIds.length + failures.length
      if (failedCount > 0) {
        addToast({ type: 'error', message: t('sidebar.batchArchiveFailed', { count: failedCount }) })
      } else {
        handleExitBatchMode()
      }
    } finally {
      setIsBatchArchiving(false)
    }
  }, [addToast, attentionSessionIds, handleExitBatchMode, restoreArchivedSessions, runningSessionIds, setSessionsArchived, t])

  const requestBatchDelete = useCallback((ids: string[]) => {
    if (ids.length === 0) return
    setPendingBatchDeleteSessionIds([...new Set(ids)])
  }, [])

  const confirmBatchDelete = useCallback(async () => {
    const ids = pendingBatchDeleteSessionIds ?? []
    if (ids.length === 0) return

    setIsBatchDeleting(true)
    try {
      const result = await deleteSessions(ids)
      prunePinnedSessions(result.successes)
      for (const sessionId of result.successes) {
        disconnectSession(sessionId)
        releaseWorkspaceSession(sessionId)
        closeTab(sessionId)
      }

      if (result.failures.length > 0) {
        addToast({
          type: 'error',
          message: t('sidebar.batchDeleteFailed', { count: result.failures.length }),
        })
      } else {
        addToast({
          type: 'success',
          message: t('sidebar.batchDeleteSucceeded', { count: result.successes.length }),
        })
        handleExitBatchMode()
      }
      setPendingBatchDeleteSessionIds(null)
    } catch (error) {
      addToast({
        type: 'error',
        message: error instanceof Error ? error.message : t('sidebar.batchDeleteFailed', { count: ids.length }),
      })
    } finally {
      setIsBatchDeleting(false)
    }
  }, [addToast, closeTab, deleteSessions, disconnectSession, handleExitBatchMode, pendingBatchDeleteSessionIds, prunePinnedSessions, t])

  const toggleGroupSelection = useCallback((ids: string[]) => {
    const allSelected = ids.every((id) => selectedSessionIds.has(id))
    if (allSelected) {
      deselectSessions(ids)
    } else {
      selectSessions(ids)
    }
  }, [deselectSessions, selectSessions, selectedSessionIds])

  const toggleProjectCollapsed = useCallback((projectKey: string) => {
    if (suppressProjectClickRef.current === projectKey) {
      suppressProjectClickRef.current = null
      return
    }
    const targetCompareKey = normalizePathKey(projectKey)
    setCollapsedProjectKeys((current) => {
      const next = new Set(current)
      let removed = false
      for (const key of current) {
        if (normalizePathKey(key) === targetCompareKey) {
          next.delete(key)
          removed = true
        }
      }
      if (!removed) {
        next.add(projectKey)
      }
      writeStoredProjectCollapsed(next)
      return next
    })
  }, [])

  const handleLocateProject = useCallback((projectKey: string) => {
    if (!useUIStore.getState().sidebarOpen) setSidebarOpen(true)
    setArchiveView(null)

    const nextOrganization = isTaskView ? lastGroupedOrganizationRef.current : projectOrganization
    const nextOrder = isTaskView && nextOrganization === 'project' ? [] : projectOrder
    const normalizedTarget = normalizePathKey(projectKey)
    const nextHidden = new Set(
      [...hiddenProjectKeys].filter(
        (key) => normalizePathKey(key) !== normalizedTarget,
      ),
    )
    const organizationChanged = nextOrganization !== projectOrganization
    const hiddenChanged = nextHidden.size !== hiddenProjectKeys.size

    if (organizationChanged) {
      setProjectHeaderMenu(null)
      setProjectHeaderSubmenu(null)
      setProjectOrganizationState(nextOrganization)
      if (nextOrder !== projectOrder) setProjectOrder(nextOrder)
    }
    if (hiddenChanged) {
      setHiddenProjectKeys(nextHidden)
    }
    if (organizationChanged || hiddenChanged) {
      persistSidebarProjectPreferences(buildSidebarProjectPreferences(
        nextOrder,
        pinnedProjectKeys,
        nextHidden,
        nextOrganization,
        projectSortBy,
        pinnedSessionIdsRef.current,
      ))
    }

    const nextCollapsed = new Set(
      [...collapsedProjectKeys].filter((key) => normalizePathKey(key) !== normalizedTarget),
    )
    if (nextCollapsed.size !== collapsedProjectKeys.size) {
      setCollapsedProjectKeys(nextCollapsed)
      writeStoredProjectCollapsed(nextCollapsed)
    }

    pendingLocateProjectKeyRef.current = projectKey
    const nextNonce = ++highlightProjectNonceRef.current
    if (highlightProjectTimerRef.current !== null) {
      window.clearTimeout(highlightProjectTimerRef.current)
    }
    setHighlightedProject({ key: projectKey, nonce: nextNonce })
    highlightProjectTimerRef.current = window.setTimeout(() => {
      setHighlightedProject((latest) => (latest?.nonce === nextNonce ? null : latest))
      highlightProjectTimerRef.current = null
    }, 1800)
  }, [
    collapsedProjectCompareKeys,
    hiddenProjectKeys,
    isTaskView,
    persistSidebarProjectPreferences,
    pinnedProjectKeys,
    projectOrder,
    projectOrganization,
    projectSortBy,
    setSidebarOpen,
  ])

  useEffect(() => () => {
    if (highlightProjectTimerRef.current !== null) {
      window.clearTimeout(highlightProjectTimerRef.current)
    }
  }, [])

  useEffect(() => {
    const targetKey = pendingLocateProjectKeyRef.current
    if (!targetKey || !sidebarOpen || isTaskView || archiveView) return
    if (!visibleProjectGroups.some((project) => project.key === targetKey)) {
      pendingLocateProjectKeyRef.current = null
      return
    }
    const scrollArea = sessionScrollAreaRef.current
    if (!scrollArea) return
    const sections = scrollArea.querySelectorAll<HTMLElement>('[data-sidebar-project-key]')
    let targetSection: HTMLElement | null = null
    for (const section of sections) {
      if (section.dataset.sidebarProjectKey === targetKey) {
        targetSection = section
        break
      }
    }
    if (!targetSection) {
      pendingLocateProjectKeyRef.current = null
      return
    }
    pendingLocateProjectKeyRef.current = null
    const headerButton = targetSection.querySelector<HTMLButtonElement>('[data-sidebar-project-header]')
    // Scroll the header button rather than the whole section so tall expanded
    // project groups do not push their title and highlight ring above the viewport.
    ;(headerButton ?? targetSection).scrollIntoView?.({ block: 'center', behavior: 'smooth' })
    headerButton?.focus({ preventScroll: true })
  }, [archiveView, highlightedProject, isTaskView, sidebarOpen, visibleProjectGroups])

  const toggleProjectSessionExpansion = useCallback((projectKey: string, shouldLoadMore = false) => {
    setExpandedProjectKeys((current) => {
      const next = new Set(current)
      if (next.has(projectKey)) {
        next.delete(projectKey)
      } else {
        next.add(projectKey)
      }
      return next
    })
    if (shouldLoadMore) {
      void useSessionStore.getState().loadMoreProjectSessions(projectKey)
    }
  }, [])

  const handleStartRename = useCallback((id: string, currentTitle: string) => {
    setContextMenu(null)
    setRenamingId(id)
    setRenameValue(currentTitle)
  }, [])

  const handleFinishRename = useCallback(async () => {
    if (renamingId && renameValue.trim()) {
      await renameSession(renamingId, renameValue.trim())
    }
    setRenamingId(null)
    setRenameValue('')
  }, [renamingId, renameValue, renameSession])

  const cancelRename = useCallback(() => {
    setRenamingId(null)
    setRenameValue('')
  }, [])

  useEffect(() => {
    if (!isBatchMode) return

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]')) return

      if (event.key === 'Escape') {
        handleExitBatchMode()
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
        event.preventDefault()
        selectSessions(visibleBatchSessionIds)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [handleExitBatchMode, isBatchMode, selectSessions, visibleBatchSessionIds])

  const isMacDesktop = getDesktopHost().isDesktop && detectPlatform() === 'mac'
  const reserveMacTrafficLights = isMacDesktop && !isRightSidebar
  const reserveWindowsControls = hasCustomWindowControls() && isRightSidebar
  const reserveRailTopBar = reserveMacTrafficLights || reserveWindowsControls
  const sidebarTransition = useSidebarTransition(expanded)
  const expandedLayerRef = useCallback((node: HTMLDivElement | null) => {
    if (node) node.inert = sidebarTransition.expandedExiting
  }, [sidebarTransition.expandedExiting])
  const railLayerRef = useCallback((node: HTMLDivElement | null) => {
    if (node) node.inert = sidebarTransition.railExiting
  }, [sidebarTransition.railExiting])

  const renderPrimaryNav = (collapsed: boolean, activeLayer: boolean, extraClassName = '') => {
    const iconSize = collapsed ? 16 : 15
    return (
      <div
        data-testid={activeLayer ? 'sidebar-primary-nav' : undefined}
        className={`${collapsed ? 'mt-0.5 flex flex-col items-center gap-1.5' : 'flex flex-none flex-col gap-0.5 px-2 pb-1.5'}${extraClassName ? ` ${extraClassName}` : ''}`}
      >
        <NavItem
          active={activeTabId === SCHEDULED_TAB_ID}
          collapsed={collapsed}
          label={t('sidebar.scheduled')}
          tooltipPlacement={isRightSidebar ? 'bottom-end' : 'bottom-start'}
          onClick={() => {
            useTabStore.getState().openTab(SCHEDULED_TAB_ID, t('sidebar.scheduled'), 'scheduled')
          }}
          icon={<CalendarClock size={iconSize} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        >
          {t('sidebar.scheduled')}
        </NavItem>
        {showPhoneConnection && (
          <NavItem
            active={phoneConnectionActive}
            collapsed={collapsed}
            label={t('settings.tab.h5Access')}
            tooltipPlacement={isRightSidebar ? 'bottom-end' : 'bottom-start'}
            onClick={() => {
              useUIStore.getState().setPendingSettingsTab('h5Access')
              useUIStore.getState().setActiveSettingsTab('h5Access')
              useTabStore.getState().openTab(SETTINGS_TAB_ID, t('sidebar.settings'), 'settings')
            }}
            icon={<Smartphone size={iconSize} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          >
            {t('settings.tab.h5Access')}
          </NavItem>
        )}
        <NavItem
          active={activeTabId === MARKET_TAB_ID || activeTabId === CONNECTORS_TAB_ID}
          collapsed={collapsed}
          label={t('sidebar.extensions')}
          tooltipPlacement={isRightSidebar ? 'bottom-end' : 'bottom-start'}
          onClick={() => {
            useTabStore.getState().openTab(MARKET_TAB_ID, t('sidebar.extensions'), 'market')
          }}
          icon={<Puzzle size={iconSize} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        >
          {t('sidebar.extensions')}
        </NavItem>
      </div>
    )
  }

  const renderSettingsDock = (collapsed: boolean, activeLayer: boolean, extraClassName = '') => {
    const iconSize = collapsed ? 16 : 15
    return (
      <div
        data-testid={activeLayer ? 'sidebar-settings-dock' : undefined}
        className={`sidebar-settings-dock absolute bottom-0 left-0 right-0 flex items-center border-t border-[var(--color-border)] p-2 ${
          collapsed ? 'justify-center' : 'gap-1'
        }${extraClassName ? ` ${extraClassName}` : ''}`}
      >
        <div className={collapsed ? 'flex' : 'flex min-w-0 flex-1'}>
          <NavItem
            active={activeTabId === SETTINGS_TAB_ID && !phoneConnectionActive}
            collapsed={collapsed}
            label={t('sidebar.settings')}
            tooltip={appVersion ? `${t('sidebar.settings')} · v${appVersion}` : t('sidebar.settings')}
            tooltipPlacement={isRightSidebar ? 'top-end' : 'top-start'}
            icon={<Settings size={iconSize} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => {
              if (showPhoneConnection && activeSettingsTab === 'h5Access') {
                useUIStore.getState().setPendingSettingsTab(null)
                useUIStore.getState().setActiveSettingsTab('general')
              }
              useTabStore.getState().openTab(SETTINGS_TAB_ID, t('sidebar.settings'), 'settings')
            }}
          >
            {t('sidebar.settings')}
          </NavItem>
        </div>
        {!collapsed && appVersion ? (
          <Tooltip placement="top-end" appearance="surface" content={`cc-haha v${appVersion}`}>
            <span
              data-testid={activeLayer ? 'sidebar-app-version' : undefined}
              className="shrink-0 cursor-default px-2 font-mono text-[11px] tabular-nums text-[var(--color-text-tertiary)]"
            >
              v{appVersion}
            </span>
          </Tooltip>
        ) : null}
      </div>
    )
  }

  const expandedLayerActive = !sidebarTransition.expandedExiting
  const railLayerActive = !sidebarTransition.railExiting

  return (
    <aside
      className="sidebar-panel relative h-full select-none"
      data-state={expanded ? 'open' : 'closed'}
      data-position={sidebarPosition}
      data-transition-phase={sidebarTransition.phase}
      aria-label={t('sidebar.regionLabel')}
    >
      {sidebarTransition.renderExpanded && (
        <div
          ref={expandedLayerRef}
          data-sidebar-layer="expanded"
          data-sidebar-layer-state={
            sidebarTransition.expandedExiting
              ? 'exiting'
              : sidebarTransition.expandedEntering
                ? 'entering'
                : 'settled'
          }
          aria-hidden={sidebarTransition.expandedExiting || undefined}
          className={`sidebar-layer sidebar-layer--expanded ${
            sidebarTransition.expandedExiting
              ? 'sidebar-layer--expanded-exiting pointer-events-none'
              : sidebarTransition.expandedEntering
                ? 'sidebar-layer--expanded-entering'
                : ''
          }`}
        >
          <div
            data-testid={expandedLayerActive ? 'sidebar-title-region' : undefined}
            data-desktop-drag-region={expandedLayerActive ? true : undefined}
            style={reserveMacTrafficLights
              ? { paddingLeft: 'calc(88px / var(--app-zoom, 1))' }
              : reserveWindowsControls
                ? { paddingRight: '142px' }
                : undefined}
            className={`sidebar-band sidebar-band--header flex h-[52px] shrink-0 items-center ${
              isRightSidebar
                ? `pl-2 ${reserveWindowsControls ? '' : 'pr-2.5'}`
                : `pr-2 ${reserveMacTrafficLights ? '' : 'pl-2.5'}`
            }`}
          >
            {isRightSidebar ? (
              <div className="flex w-full min-w-0 items-center justify-between gap-1.5">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={toggleSidebar}
                    data-testid={expandedLayerActive ? 'sidebar-collapse-button' : undefined}
                    className="sidebar-toggle-button sidebar-toggle-button--open flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-control)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface-sidebar)]"
                    aria-label={t('sidebar.collapse')}
                    title={t('sidebar.collapse')}
                    tabIndex={expandedLayerActive ? undefined : -1}
                  >
                    <SidebarToggleIcon collapsed={false} position={sidebarPosition} />
                  </button>
                  <div
                    data-testid={expandedLayerActive ? 'sidebar-brand-slot' : undefined}
                    className="flex min-w-0 items-center gap-2"
                  >
                    <span className="truncate text-[15px] font-semibold leading-5 tracking-tight text-[var(--color-text-primary)]">
                      cc-<span className="text-[var(--color-brand)]">haha</span>
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <a
                    href="https://github.com/NanmiCoder/cc-haha"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-sidebar-item-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                    title="GitHub"
                    tabIndex={expandedLayerActive ? undefined : -1}
                    aria-hidden={!expandedLayerActive || undefined}
                  >
                    <GitHubIcon />
                  </a>
                </div>
              </div>
            ) : (
              <div className="flex w-full items-center justify-between gap-2">
                {/* Expanded, the wordmark sits cleanly beside the macOS traffic lights
                    (x ≈ 16..76 DIPs on macOS 26+, 16..68 DIPs on earlier releases, unscaled
                    by webContents zoom) inside the shared 52px window topbar. */}
                <div
                  data-testid={expandedLayerActive ? 'sidebar-brand-slot' : undefined}
                  className="flex min-w-0 items-center gap-2"
                >
                  <span className="truncate text-[15px] font-semibold leading-5 tracking-tight text-[var(--color-text-primary)]">
                    cc-<span className="text-[var(--color-brand)]">haha</span>
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <a
                    href="https://github.com/NanmiCoder/cc-haha"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-sidebar-item-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                    title="GitHub"
                    tabIndex={expandedLayerActive ? undefined : -1}
                    aria-hidden={!expandedLayerActive || undefined}
                  >
                    <GitHubIcon />
                  </a>
                  <button
                    type="button"
                    onClick={toggleSidebar}
                    data-testid={expandedLayerActive ? 'sidebar-collapse-button' : undefined}
                    className="sidebar-toggle-button sidebar-toggle-button--open flex h-7 w-7 items-center justify-center rounded-[var(--radius-control)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface-sidebar)]"
                    aria-label={t('sidebar.collapse')}
                    title={t('sidebar.collapse')}
                    tabIndex={expandedLayerActive ? undefined : -1}
                  >
                    <SidebarToggleIcon collapsed={false} position={sidebarPosition} />
                  </button>
                </div>
              </div>
            )}
          </div>

          <div
            data-testid={expandedLayerActive ? 'sidebar-search-controls-section' : undefined}
            className="sidebar-band sidebar-band--search sidebar-section sidebar-section--visible relative z-[var(--z-sticky)] flex-none px-2 pb-1.5 pt-1"
            style={{ overflow: 'visible' }}
          >
            <div className="flex h-8 items-center gap-1">
              <button
                type="button"
                onClick={() => openModal('globalSearch')}
                className="v6c-field flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--radius-card-inner)] pl-2.5 pr-1.5 text-left text-[12px] text-[var(--color-text-tertiary)] transition-[background-color,color,box-shadow] duration-150 hover:text-[var(--color-text-secondary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--color-surface-sidebar)]"
                aria-label={t('search.global.trigger')}
                title={t('search.global.trigger')}
              >
                <Search size={13} strokeWidth={ICON_STROKE} className="pointer-events-none shrink-0" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{t('search.global.trigger')}</span>
                <Kbd size="xs" appearance="subtle">{MOD_KEY}K</Kbd>
              </button>
              <IconButton
                icon={<Bell size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                label={t('sidebar.taskView')}
                onClick={toggleTaskView}
                size="md"
                tone="muted"
                pressed={isTaskView}
                bordered={isTaskView}
                surface="sidebar"
                data-testid={expandedLayerActive ? 'sidebar-task-view-toggle' : undefined}
              />
              <Tooltip
                placement="bottom-end"
                appearance="surface"
                content={(
                  <span className="flex items-center gap-2 whitespace-nowrap font-medium">
                    {t('sidebar.newSession')}
                    <Kbd size="xs">{MOD_KEY}N</Kbd>
                  </span>
                )}
              >
                <IconButton
                  icon={<Plus size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                  label={t('sidebar.newSession')}
                  showTooltip={false}
                  onClick={createSessionInCurrentProject}
                  size="md"
                  tone="default"
                  filled
                  surface="sidebar"
                  data-testid={expandedLayerActive ? 'sidebar-new-session-button' : undefined}
                />
              </Tooltip>
            </div>
          </div>

          {showServerEnvironmentSwitcher && (
            <div className="sidebar-band sidebar-band--nav flex-none">
              <ServerEnvironmentSwitcher expanded activeLayer={expandedLayerActive} />
            </div>
          )}

          {renderPrimaryNav(false, expandedLayerActive, 'sidebar-band sidebar-band--nav')}

          <div
            data-testid={expandedLayerActive ? 'sidebar-session-list-section' : undefined}
            className="sidebar-band sidebar-band--list sidebar-section sidebar-section--visible flex flex-1 min-h-0 flex-col"
          >
            {isBatchMode && (
              <div className="v6c-glass-card mx-2 mb-1 mt-1.5 rounded-[var(--radius-lg)] border border-[var(--color-border)] p-2">
                <div className="flex items-center gap-1 pl-1">
                  <span className="min-w-0 flex-1 text-[12px] font-medium tabular-nums text-[var(--color-text-primary)]">
                    {t('sidebar.batchSelectedCount', { count: selectedCount })}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (visibleBatchSessionIds.every((id) => selectedSessionIds.has(id))) {
                        deselectSessions(visibleBatchSessionIds)
                      } else {
                        selectSessions(visibleBatchSessionIds)
                      }
                    }}
                    disabled={visibleBatchSessionIds.length === 0}
                    className="h-6 flex-shrink-0 rounded-[var(--radius-sm)] px-1.5 text-[11px] font-medium text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] disabled:opacity-50"
                  >
                    {visibleBatchSessionIds.length > 0 && visibleBatchSessionIds.every((id) => selectedSessionIds.has(id))
                      ? t('sidebar.batchDeselectAll')
                      : t('sidebar.batchSelectAll')}
                  </button>
                  <IconButton
                    icon={<X size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                    label={t('sidebar.batchExit')}
                    onClick={handleExitBatchMode}
                    size="xs"
                    tone="muted"
                  />
                </div>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  <Button
                    variant="secondary"
                    size="base"
                    icon={<Archive size={14} strokeWidth={ICON_STROKE} className="shrink-0" aria-hidden="true" />}
                    className="min-w-0 whitespace-nowrap tabular-nums"
                    title={batchArchiveLabel}
                    onClick={() => void handleBatchArchive([...selectedSessionIds])}
                    disabled={selectedCount === 0 || isBatchArchiving}
                    loading={isBatchArchiving}
                  >
                    <span className="min-w-0 truncate">{batchArchiveLabel}</span>
                  </Button>
                  <Button
                    variant="danger"
                    size="base"
                    icon={<Trash2 size={14} strokeWidth={ICON_STROKE} className="shrink-0" aria-hidden="true" />}
                    className="min-w-0 whitespace-nowrap tabular-nums"
                    title={batchDeleteLabel}
                    onClick={() => requestBatchDelete([...selectedSessionIds])}
                    disabled={selectedCount === 0 || isBatchArchiving}
                  >
                    <span className="min-w-0 truncate">{batchDeleteLabel}</span>
                  </Button>
                </div>
              </div>
            )}
            <ScrollArea
              ref={sessionScrollAreaRef}
              autohide
              fadeTop
              fadeBottom
              onScroll={(event) => {
                const el = event.currentTarget
                if (isTaskView && !archiveView) {
                  const history = useSessionStore.getState().recentHistory
                  if (
                    history.initialized &&
                    history.hasMore &&
                    !history.isLoading &&
                    !history.error &&
                    el.scrollHeight - el.clientHeight - el.scrollTop <= 96
                  ) {
                    void useSessionStore.getState().loadMoreRecentSessions()
                  }
                  return
                }
                notifyProjectHistoryAtSidebarBottom(el)
              }}
              onScrollCapture={() => {
                clearGitPrHoverTimers()
                setHoveredGitPr((current) => (current ? null : current))
              }}
              data-testid="sidebar-session-scroll-area"
              className="sidebar-scroll-area group/sidebar-list min-h-0 flex-1 px-2 pb-16 pt-1"
            >
              {/* Refresh and batch-manage used to sit beside the search box as
                  two full-size bordered buttons, which made them read as peers
                  of search. They are list maintenance, so they live with the
                  list: in this section header, revealed on hover like its other
                  actions. The header stays
                  rendered while the first load is in flight, so a stuck load can
                  still be retried by hand. */}
              {!archiveView && (
                <ProjectHeaderActions
                  title={isTaskView ? t('sidebar.tasks') : t('sidebar.projects')}
                  menuLabel={t('sidebar.projectMenu')}
                  createLabel={t('sidebar.newProject')}
                  refreshLabel={t('sidebar.refreshSessions')}
                  refreshing={showRefreshLoading}
                  onRefresh={() => void refreshSessionsNow()}
                  batchLabel={isBatchMode ? t('sidebar.batchExit') : t('sidebar.batchManage')}
                  batchActive={isBatchMode}
                  onToggleBatch={isBatchMode ? handleExitBatchMode : enterBatchMode}
                  onOpenMenu={(event) => openProjectHeaderMenu(event, 'main')}
                  onOpenCreate={(event) => openProjectHeaderMenu(event, 'create')}
                  actionsRef={projectHeaderActionsRef}
                />
              )}
              {archiveView ? null : showInitialLoading ? (
                <div className="px-2 py-4 text-center text-[12px] text-[var(--color-text-tertiary)]">
                  {t('common.loading')}
                </div>
              ) : filteredSessions.length === 0 && !(isTaskView && recentHistory.error) && (isTaskView || visibleProjectGroups.length === 0) && (
                <div className="px-2 py-2">
                  <EmptyState variant="inline" title={t('sidebar.noSessions')} />
                </div>
              )}
              {archiveView ? (
                <ArchivedSessionsPanel projectRoot={archiveView.projectRoot} onBack={() => setArchiveView(null)} />
              ) : isTaskView ? (
                <SidebarTaskList
                  groups={taskGroups}
                  activeTabId={activeTabId}
                  runningSessionIds={runningSessionIds}
                  attentionSessionIds={attentionSessionIds}
                  pinnedSessionIds={pinnedSessionIdSet}
                  selectedSessionIds={selectedSessionIds}
                  isBatchMode={isBatchMode}
                  renamingId={renamingId}
                  renameValue={renameValue}
                  workspaceLabelFor={workspaceLabelFor}
                  onRenameChange={setRenameValue}
                  onFinishRename={handleFinishRename}
                  onCancelRename={cancelRename}
                  onSessionClick={handleSessionRowClick}
                  onSessionContextMenu={handleContextMenu}
                  onSessionOpenMenu={handleOpenSessionMenu}
                  gitPrStatuses={taskViewGitPrStatuses}
                  openGitPrSessionId={hoveredGitPr?.kind === 'session' ? hoveredGitPr.sessionId : null}
                  onGitPrHoverStart={handleGitPrHoverStart}
                  onGitPrHoverEnd={handleGitPrHoverEnd}
                  onGitPrOpenPopover={handleGitPrOpenPopover}
                  hasMore={recentHistory.initialized && recentHistory.hasMore}
                  isLoadingMore={recentHistory.isLoading && !showInitialLoading}
                  loadMoreError={recentHistory.error}
                  onLoadMore={() => void useSessionStore.getState().loadMoreRecentSessions()}
                  t={t}
                />
              ) : (
                <>
                  {visiblePinnedSessions.length > 0 && (() => {
                    const pinnedSelectedCount = visiblePinnedSessionIds.filter((id) => selectedSessionIds.has(id)).length
                    return (
                      <section
                        data-testid="sidebar-pinned-sessions-section"
                        aria-label={t('sidebar.pinnedSessions')}
                        className="mb-3"
                      >
                        <div className="flex h-7 items-center gap-1.5 px-2">
                          <Pin size={12} strokeWidth={ICON_STROKE} className="flex-shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
                          <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-[var(--color-text-secondary)]">
                            {t('sidebar.pinnedSessions')}
                          </span>
                          {isBatchMode ? (
                            <button
                              type="button"
                              onClick={() => toggleGroupSelection(visiblePinnedSessionIds)}
                              className={`h-6 rounded-[var(--radius-sm)] px-1.5 text-[11px] font-medium transition-colors hover:bg-[var(--color-sidebar-item-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
                                pinnedSelectedCount > 0
                                  ? 'text-[var(--color-text-primary)]'
                                  : 'text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]'
                              }`}
                              aria-label={t('sidebar.batchSelectGroup', { group: t('sidebar.pinnedSessions') })}
                            >
                              {pinnedSelectedCount === visiblePinnedSessionIds.length
                                ? t('sidebar.batchDeselectAll')
                                : t('sidebar.batchSelectAll')}
                            </button>
                          ) : (
                            <span
                              data-testid="sidebar-pinned-sessions-count"
                              className="flex-shrink-0 text-[11px] font-medium tabular-nums text-[var(--color-text-tertiary)]"
                            >
                              {visiblePinnedSessions.length}
                            </span>
                          )}
                        </div>
                        <div className="mt-px">
                          {visiblePinnedSessions.map((session) => (
                            <div
                              key={session.id}
                              data-sidebar-session-id={session.id}
                              className="group/session-row relative mb-px last:mb-0"
                            >
                              {renamingId === session.id ? (
                                <input
                                  autoFocus
                                  aria-label={t('common.rename')}
                                  value={renameValue}
                                  onChange={(e) => setRenameValue(e.target.value)}
                                  onBlur={handleFinishRename}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleFinishRename()
                                    if (e.key === 'Escape') cancelRename()
                                  }}
                                  className="v6c-field h-[30px] w-full rounded-[var(--radius-control)] border border-[var(--color-border-focus)] px-2 text-[13px] text-[var(--color-text-primary)] outline-none"
                                />
                              ) : (
                                <SidebarSessionCard
                                  session={session}
                                  variant="task"
                                  workspaceLabel={workspaceLabelFor(session)}
                                  isPinned
                                  isActive={session.id === activeTabId}
                                  isSelected={selectedSessionIds.has(session.id)}
                                  isRunning={runningSessionIds.has(session.id)}
                                  needsAttention={attentionSessionIds.has(session.id)}
                                  isBatchMode={isBatchMode}
                                  gitPrStatus={pinnedGitPrStatuses[session.id] ?? null}
                                  isGitPrPopoverOpen={hoveredGitPr?.kind === 'session' && hoveredGitPr.sessionId === session.id}
                                  onGitPrHoverStart={handleGitPrHoverStart}
                                  onGitPrHoverEnd={handleGitPrHoverEnd}
                                  onGitPrOpenPopover={handleGitPrOpenPopover}
                                  onClick={handleSessionRowClick}
                                  onContextMenu={handleContextMenu}
                                  onOpenMenu={handleOpenSessionMenu}
                                  t={t}
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      </section>
                    )
                  })()}
                  {visibleProjectGroups.map((project) => {
                    const projectCompareKey = normalizePathKey(project.key)
                    const projectCollapsed = collapsedProjectCompareKeys.has(projectCompareKey)
                    const sessionsExpanded = expandedProjectKeys.has(project.key)
                    const unpinnedSessions = visiblePinnedSessionIdSet.size === 0
                      ? project.sessions
                      : project.sessions.filter((session) => !visiblePinnedSessionIdSet.has(session.id))
                    const visibleItems = projectCollapsed
                      ? []
                      : getVisibleProjectSessions(unpinnedSessions, sessionsExpanded, activeTabId, attentionSessionIds)
                    const hiddenCount = unpinnedSessions.length - visibleItems.length
                    const projectSessionTotal = projectSessionTotalsByCompareKey.get(projectCompareKey)
                    // Kept in the list only by its archive: no session left to show.
                    const archiveOnly = project.sessions.length === 0 && !projectSessionTotal
                    const hasUnloadedSessions = projectSessionTotal === undefined
                      ? false
                      : projectSessionTotal > project.sessions.length
                    const showSessionFoldControl = unpinnedSessions.length > PROJECT_GROUP_VISIBLE_COUNT ||
                      hasUnloadedSessions ||
                      (sessionsExpanded && project.sessions.length > PROJECT_GROUP_VISIBLE_COUNT)
                    const groupIds = unpinnedSessions.map((session) => session.id)
                    const groupSelectedCount = groupIds.filter((id) => selectedSessionIds.has(id)).length
                const history = projectHistory[project.key]
                const isProjectDragging = draggingProjectKey === project.key
                const isProjectPinned = pinnedProjectCompareKeySet.has(projectCompareKey)
                const canDragProject = !isBatchMode && (isProjectPinned || projectOrganization !== 'project')
                const dropBefore = projectDropTarget?.key === project.key && projectDropTarget.position === 'before'
                const dropAfter = projectDropTarget?.key === project.key && projectDropTarget.position === 'after'
                const projectMainGitPr = projectMainGitPrByKey.get(project.key) ?? null
                const isProjectGitPrPopoverOpen =
                  hoveredGitPr?.kind === 'project' && hoveredGitPr.projectKey === project.key
                const isHighlightedProject = highlightedProject !== null
                  && normalizePathKey(highlightedProject.key) === projectCompareKey
                return (
                  <section
                    key={project.key}
                    data-testid={`sidebar-project-group-${domSafeProjectKey(project.key)}`}
                    data-sidebar-project-key={project.key}
                    onDragOver={(event) => handleProjectDragOver(event, project.key)}
                    onDrop={(event) => handleProjectDrop(event, project.key)}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                        setProjectDropTarget((current) => current?.key === project.key ? null : current)
                      }
                    }}
                    className={`group/project relative mb-2 transition-opacity ${isProjectDragging ? 'opacity-50' : ''}`}
                  >
                    {dropBefore && (
                      <div className="pointer-events-none absolute -top-1 left-1 right-1 z-[var(--z-raised)] h-0.5 rounded-full bg-[var(--color-brand)]" />
                    )}
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        data-sidebar-project-header
                        draggable={canDragProject}
                        onDragStart={(event) => handleProjectDragStart(event, project.key)}
                        onDragEnd={clearProjectDragState}
                        onClick={() => toggleProjectCollapsed(project.key)}
                        data-state={projectCollapsed ? 'closed' : 'open'}
                        className={`flex h-7 min-w-0 flex-1 ${canDragProject ? 'cursor-grab active:cursor-grabbing' : 'cursor-pointer'} items-center gap-2 rounded-[var(--radius-control)] px-2 text-left transition-colors hover:bg-[var(--color-sidebar-item-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
                          isHighlightedProject
                            ? 'v6c-raised text-[var(--color-text-primary)]'
                            : ''
                        }`}
                        aria-expanded={!projectCollapsed}
                        aria-label={t(projectCollapsed ? 'sidebar.expandProject' : 'sidebar.collapseProject', { project: project.title })}
                        title={project.subtitle || project.title}
                      >
                        <span
                          data-testid={`sidebar-project-icon-${domSafeProjectKey(project.key)}`}
                          data-icon-state={projectCollapsed ? 'closed' : 'open'}
                          className="flex h-4 w-4 flex-shrink-0 items-center justify-center text-[var(--color-text-tertiary)]"
                        >
                          {projectCollapsed ? (
                            <Folder size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          ) : (
                            <FolderOpen size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />
                          )}
                        </span>
                        <span
                          className={`min-w-0 flex-1 truncate text-[12px] font-semibold ${
                            isHighlightedProject
                              ? 'text-[var(--color-text-primary)]'
                              : 'text-[var(--color-text-secondary)]'
                          }`}
                        >
                          {project.title}
                        </span>
                        {isProjectPinned && (
                          <Pin size={12} strokeWidth={ICON_STROKE} className="flex-shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
                        )}
                        {!isBatchMode && !archiveOnly && (
                          <span
                            data-testid={`sidebar-project-count-${domSafeProjectKey(project.key)}`}
                            className="flex-shrink-0 text-[11px] font-medium tabular-nums text-[var(--color-text-tertiary)] group-hover/project:hidden group-focus-within/project:hidden"
                          >
                            {projectSessionTotal ?? project.sessions.length}
                          </span>
                        )}
                      </button>
                      <div className="flex flex-shrink-0 items-center gap-1">
                        {isBatchMode && !archiveOnly && groupIds.length > 0 && (
                          <button
                            type="button"
                            onClick={() => toggleGroupSelection(groupIds)}
                            className={`h-6 rounded-[var(--radius-sm)] px-1.5 text-[11px] font-medium transition-colors hover:bg-[var(--color-sidebar-item-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] ${
                              groupSelectedCount > 0
                                ? 'text-[var(--color-text-primary)]'
                                : 'text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]'
                            }`}
                            aria-label={t('sidebar.batchSelectGroup', { group: project.title })}
                          >
                            {groupSelectedCount === groupIds.length
                              ? t('sidebar.batchDeselectAll')
                              : t('sidebar.batchSelectAll')}
                          </button>
                        )}
                        {!isBatchMode && (
                          // Revealed on row hover or keyboard focus (Safari 15-safe focus-within).
                          <div className="flex items-center pointer-events-none max-w-0 gap-0.5 overflow-hidden opacity-0 transition-opacity duration-150 group-hover/project:pointer-events-auto group-hover/project:max-w-none group-hover/project:overflow-visible group-hover/project:opacity-100 group-focus-within/project:pointer-events-auto group-focus-within/project:max-w-none group-focus-within/project:overflow-visible group-focus-within/project:opacity-100">
                            <IconButton
                              icon={<Ellipsis size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                              label={t('sidebar.projectActions', { project: project.title })}
                              onClick={(event) => {
                                event.stopPropagation()
                                setContextMenu(null)
                                setProjectContextMenu({ key: project.key, x: event.clientX, y: event.clientY })
                              }}
                              size="sm"
                              tone="muted"
                              surface="sidebar"
                            />
                            <IconButton
                              icon={<SquarePen size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                              label={t('sidebar.newSessionInProject', { project: project.title })}
                              onClick={(event) => {
                                event.stopPropagation()
                                void openDraftForWorkDir(project.workDir)
                              }}
                              size="sm"
                              tone="muted"
                              surface="sidebar"
                            />
                          </div>
                        )}
                      </div>
                    </div>
                    {projectMainGitPr && (
                      <SidebarProjectGitPrBar
                        status={projectMainGitPr.status}
                        isPopoverOpen={isProjectGitPrPopoverOpen}
                        disabled={isBatchMode}
                        onHoverStart={(rect) =>
                          handleProjectGitPrHoverStart(
                            project.key,
                            project.title,
                            projectMainGitPr.targetSession.id,
                            rect,
                          )}
                        onHoverEnd={handleGitPrHoverEnd}
                        onOpenPopover={(rect) =>
                          handleProjectGitPrOpenPopover(
                            project.key,
                            project.title,
                            projectMainGitPr.targetSession.id,
                            rect,
                          )}
                        t={t}
                      />
                    )}
                    {!projectCollapsed && (
                      <div className="mt-px">
                        <ProjectSessionList
                          projectKey={project.key}
                          outerScrollRef={sessionScrollAreaRef}
                          testId={`sidebar-project-session-list-${domSafeProjectKey(project.key)}`}
                          expanded={sessionsExpanded}
                          hasHiddenSessions={hiddenCount > 0 || hasUnloadedSessions}
                          itemCount={visibleItems.length}
                          nextCursor={history?.nextCursor}
                          isLoading={history?.isLoading ?? false}
                          hasMore={history?.hasMore ?? (projectSessionTotal === undefined || hasUnloadedSessions)}
                          error={history?.error}
                          onExpand={() => setExpandedProjectKeys((current) => new Set([...current, project.key]))}
                          onLoadMore={() => useSessionStore.getState().loadMoreProjectSessions(project.key)}
                          onRelease={() => useSessionStore.getState().releaseProjectHistory(project.key)}
                        >
                          {visibleItems.map((session) => (
                            <div
                              key={session.id}
                              data-sidebar-session-id={session.id}
                              className="group/session-row relative mb-px last:mb-0"
                            >
                              {renamingId === session.id ? (
                                <input
                                  autoFocus
                                  aria-label={t('common.rename')}
                                  value={renameValue}
                                  onChange={(e) => setRenameValue(e.target.value)}
                                  onBlur={handleFinishRename}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleFinishRename()
                                    if (e.key === 'Escape') cancelRename()
                                  }}
                                  className="v6c-field h-[30px] w-full rounded-[var(--radius-control)] border border-[var(--color-border-focus)] pl-[31px] pr-2 text-[13px] text-[var(--color-text-primary)] outline-none"
                                />
                              ) : (
                                <SidebarSessionCard
                                  session={session}
                                  variant="project"
                                  isActive={session.id === activeTabId}
                                  isSelected={selectedSessionIds.has(session.id)}
                                  isRunning={runningSessionIds.has(session.id)}
                                  needsAttention={attentionSessionIds.has(session.id)}
                                  isBatchMode={isBatchMode}
                                  gitPrStatus={isWorktreeSession(session) ? (gitPrStatuses[session.id] ?? null) : null}
                                  isGitPrPopoverOpen={hoveredGitPr?.kind === 'session' && hoveredGitPr.sessionId === session.id}
                                  onGitPrHoverStart={handleGitPrHoverStart}
                                  onGitPrHoverEnd={handleGitPrHoverEnd}
                                  onGitPrOpenPopover={handleGitPrOpenPopover}
                                  onClick={handleSessionRowClick}
                                  onContextMenu={handleContextMenu}
                                  onOpenMenu={handleOpenSessionMenu}
                                  t={t}
                                />
                              )}
                            </div>
                          ))}
                        </ProjectSessionList>
                        {archiveOnly && (
                          // Every session here is archived. The project keeps its
                          // place; its menu opens the archive.
                          <div className="flex h-[30px] items-center pl-8 pr-2 text-[12px] text-[var(--color-text-tertiary)]">
                            {t('sidebar.projectAllArchived')}
                          </div>
                        )}
                        {showSessionFoldControl && (
                          <div className="mt-px flex justify-start">
                            <button
                              type="button"
                              onClick={() => toggleProjectSessionExpansion(
                                project.key,
                                !sessionsExpanded && hiddenCount === 0 && hasUnloadedSessions,
                              )}
                              className="inline-flex h-7 items-center justify-start rounded-[var(--radius-control)] pl-8 pr-2 text-[12px] text-[var(--color-text-tertiary)] transition-colors hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
                              aria-expanded={sessionsExpanded}
                            >
                              {sessionsExpanded
                                ? t('sidebar.showFewerSessions')
                                : t('sidebar.showMoreSessions')}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                    {dropAfter && (
                      <div className="pointer-events-none absolute -bottom-1 left-1 right-1 z-[var(--z-raised)] h-0.5 rounded-full bg-[var(--color-brand)]" />
                    )}
                  </section>
                    )
                  })}
                </>
              )}
            </ScrollArea>
          </div>

          {renderSettingsDock(false, expandedLayerActive, 'sidebar-band sidebar-band--dock')}
        </div>
      )}

      {sidebarTransition.renderRail && (
        <div
          ref={railLayerRef}
          data-sidebar-layer="rail"
          data-sidebar-layer-state={
            sidebarTransition.railExiting
              ? 'exiting'
              : sidebarTransition.railEntering
                ? 'entering'
                : 'settled'
          }
          aria-hidden={sidebarTransition.railExiting || undefined}
          className={`sidebar-layer sidebar-layer--rail ${
            sidebarTransition.railExiting
              ? 'sidebar-layer--rail-exiting pointer-events-none'
              : sidebarTransition.railEntering
                ? 'sidebar-layer--rail-entering'
                : ''
          }`}
        >
          <div
            data-testid={railLayerActive ? 'sidebar-title-region' : undefined}
            data-desktop-drag-region={railLayerActive ? true : undefined}
            className={`px-2 pb-2 ${reserveRailTopBar ? 'pt-[52px]' : 'pt-3'}`}
          >
            <div className="flex w-full flex-col items-center gap-2">
              <div
                data-testid={railLayerActive ? 'sidebar-brand-slot' : undefined}
                className="flex min-w-0 items-center justify-center"
              >
                <BrandSeal size="sm" />
              </div>
              <div className="flex shrink-0 flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={toggleSidebar}
                  data-testid={railLayerActive ? 'sidebar-expand-button' : undefined}
                  className="sidebar-toggle-button sidebar-toggle-button--collapsed flex h-8 w-8 items-center justify-center rounded-[var(--radius-control)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface-sidebar)]"
                  aria-label={t('sidebar.expand')}
                  title={t('sidebar.expand')}
                  tabIndex={railLayerActive ? undefined : -1}
                >
                  <SidebarToggleIcon collapsed position={sidebarPosition} />
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-1 flex-col items-center gap-1.5 px-2 pt-1">
            <Tooltip
              placement={isRightSidebar ? 'bottom-end' : 'bottom-start'}
              appearance="surface"
              content={(
                <span className="flex items-center gap-2 whitespace-nowrap font-medium">
                  {t('sidebar.newSession')}
                  <Kbd size="xs">{MOD_KEY}N</Kbd>
                </span>
              )}
            >
              <IconButton
                icon={<Plus size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                label={t('sidebar.newSession')}
                showTooltip={false}
                onClick={createSessionInCurrentProject}
                size="lg"
                tone="default"
                filled
                surface="sidebar"
              />
            </Tooltip>
            {showServerEnvironmentSwitcher && (
              <ServerEnvironmentSwitcher expanded={false} activeLayer={railLayerActive} />
            )}
            {renderPrimaryNav(true, railLayerActive)}
            {/* Kept clamped and removed from AT/tab order while collapsed. */}
            <span className="sidebar-copy sidebar-copy--hidden inline-flex" aria-hidden="true">
              <IconButton
                icon={<Bell size={15} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                label={t('sidebar.taskView')}
                onClick={toggleTaskView}
                size="sm"
                tone="muted"
                pressed={isTaskView}
                surface="sidebar"
                tabIndex={-1}
                data-testid={railLayerActive ? 'sidebar-task-view-toggle' : undefined}
              />
            </span>
          </div>

          {renderSettingsDock(true, railLayerActive)}
        </div>
      )}

      {hoveredGitPr && (() => {
        if (hoveredGitPr.kind === 'project') {
          const projectMain = projectMainGitPrByKey.get(hoveredGitPr.projectKey)
          const targetSessionId = projectMain?.targetSession.id ?? hoveredGitPr.sessionId
          const hoveredStatus = projectMain?.status ?? gitPrStatuses[targetSessionId]
          if (!hoveredStatus) return null
          return (
            <SidebarGitPrPopover
              open
              sessionTitle={hoveredGitPr.title}
              status={hoveredStatus}
              worktree={null}
              anchorRect={hoveredGitPr.anchorRect}
              preferLeft={isRightSidebar}
              isRefreshing={Boolean(refreshingGitPrIds[targetSessionId])}
              canArchive={false}
              onMouseEnter={handleGitPrPopoverMouseEnter}
              onMouseLeave={handleGitPrHoverEnd}
              onDismiss={handleGitPrDismiss}
              onRefresh={() => void useGitPrStatusStore.getState().fetchStatuses([targetSessionId], { force: true })}
              onFixCi={() => handleGitPrPromptAction(targetSessionId, buildFixCiPrompt(hoveredStatus, t))}
              onResolveConflict={() => handleGitPrPromptAction(targetSessionId, buildResolveConflictPrompt(hoveredStatus, t))}
              onAddressReview={() => handleGitPrPromptAction(targetSessionId, buildAddressReviewPrompt(hoveredStatus, t))}
              t={t}
            />
          )
        }
        const hoveredSession = sessionsById.get(hoveredGitPr.sessionId)
        const hoveredStatus = gitPrStatuses[hoveredGitPr.sessionId]
        if (!hoveredSession || !hoveredStatus) return null
        const canArchive = !runningSessionIds.has(hoveredSession.id) && !attentionSessionIds.has(hoveredSession.id)
        const hoveredWorktree = isWorktreeSession(hoveredSession) && hoveredSession.workDir
          ? {
              name: getSessionWorktreeName(hoveredSession),
              path: hoveredSession.workDir,
            }
          : null
        return (
          <SidebarGitPrPopover
            open
            sessionTitle={hoveredSession.title || t('tabs.untitled')}
            status={hoveredStatus}
            worktree={hoveredWorktree}
            anchorRect={hoveredGitPr.anchorRect}
            preferLeft={isRightSidebar}
            isRefreshing={Boolean(refreshingGitPrIds[hoveredSession.id])}
            canArchive={canArchive}
            onMouseEnter={handleGitPrPopoverMouseEnter}
            onMouseLeave={handleGitPrHoverEnd}
            onDismiss={handleGitPrDismiss}
            onRefresh={() => void useGitPrStatusStore.getState().fetchStatuses([hoveredSession.id], { force: true })}
            onFixCi={() => handleGitPrPromptAction(hoveredSession.id, buildFixCiPrompt(hoveredStatus, t))}
            onResolveConflict={() => handleGitPrPromptAction(hoveredSession.id, buildResolveConflictPrompt(hoveredStatus, t))}
            onAddressReview={() => handleGitPrPromptAction(hoveredSession.id, buildAddressReviewPrompt(hoveredStatus, t))}
            onArchiveSession={() => void handleArchive(hoveredSession.id)}
            t={t}
          />
        )
      })()}

      {contextMenu && createPortal(
        <div
          ref={sessionContextMenuRef}
          role="menu"
          className="dropdown-glass popover-motion fixed z-[var(--z-dropdown)] min-w-[180px] overflow-y-auto rounded-[var(--radius-xl)] p-[5px] [-webkit-app-region:no-drag]"
          style={sessionContextMenuPosition.style}
        >
          <SidebarMenuItem
            icon={pinnedSessionIdSet.has(contextMenu.id)
              ? <PinOff size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />
              : <Pin size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => togglePinnedSession(contextMenu.id)}
          >
            {t(pinnedSessionIdSet.has(contextMenu.id) ? 'sidebar.unpinSession' : 'sidebar.pinSession')}
          </SidebarMenuItem>
          <SidebarMenuItem
            icon={<Pencil size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => {
              const session = sessions.find((s) => s.id === contextMenu.id)
              handleStartRename(contextMenu.id, session?.title || '')
            }}
          >
            {t('common.rename')}
          </SidebarMenuItem>
          <SidebarMenuItem
            icon={<Copy size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => handleMarkdown(contextMenu.id, 'copy')}
          >
            {t('sidebar.copyMarkdown')}
          </SidebarMenuItem>
          <SidebarMenuItem
            icon={<Download size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => handleMarkdown(contextMenu.id, 'export')}
          >
            {t('sidebar.exportMarkdown')}
          </SidebarMenuItem>
          <SidebarMenuItem
            icon={<Archive size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            disabled={runningSessionIds.has(contextMenu.id) || attentionSessionIds.has(contextMenu.id)}
            title={runningSessionIds.has(contextMenu.id) || attentionSessionIds.has(contextMenu.id) ? t('sidebar.archiveBusy') : undefined}
            onClick={() => void handleArchive(contextMenu.id)}
          >
            {t('sidebar.archiveSession')}
          </SidebarMenuItem>
          <div className="mx-1 my-1 border-t border-[var(--color-border)]" role="separator" />
          <SidebarMenuItem
            icon={<Trash2 size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
            onClick={() => handleDelete(contextMenu.id)}
            danger
          >
            {t('common.delete')}
          </SidebarMenuItem>
        </div>,
        document.body,
      )}

      {projectContextMenu && (() => {
        const project = orderedProjectGroups.find((group) => group.key === projectContextMenu.key)
        if (!project) return null
        const projectCompareKey = normalizePathKey(project.key)
        const pinned = pinnedProjectCompareKeySet.has(projectCompareKey)
        const hidden = hiddenProjectCompareKeys.has(projectCompareKey)
        return createPortal(
          <div
            ref={projectContextMenuRef}
            role="menu"
            className="dropdown-glass popover-motion fixed z-[var(--z-dropdown)] min-w-[230px] overflow-hidden rounded-[var(--radius-xl)] p-[5px] [-webkit-app-region:no-drag]"
            style={positionProjectMenu(projectContextMenu.x, projectContextMenu.y)}
            onClick={(event) => event.stopPropagation()}
          >
            {project.key !== 'unknown' && project.workDir && (
              <SidebarMenuItem
                icon={<SquarePen size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                onClick={() => openProjectEditor(project)}
              >
                {t('sidebar.projectEditor.editTitle')}
              </SidebarMenuItem>
            )}
            <SidebarMenuItem
              icon={<Archive size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => openArchiveView(project.key)}
            >
              {t('sidebar.archivedSessions')}
            </SidebarMenuItem>
            <SidebarMenuItem
              icon={pinned ? <PinOff size={16} strokeWidth={ICON_STROKE} aria-hidden="true" /> : <Pin size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => togglePinnedProject(project.key)}
            >
              {t(pinned ? 'sidebar.unpinProject' : 'sidebar.pinProject')}
            </SidebarMenuItem>
            {isRemoteMode ? (
              <SidebarMenuItem
                icon={<Copy size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                onClick={() => void copyRemoteProjectPath(project)}
              >
                {t('serverConnection.copyRemotePath')}
              </SidebarMenuItem>
            ) : (
              <SidebarMenuItem
                icon={<FolderOpen size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
                onClick={() => void openProjectInFileManager(project)}
              >
                {t(openInFileManagerKey(fileManagerPlatform))}
              </SidebarMenuItem>
            )}
            <SidebarMenuItem
              icon={hidden ? <RotateCcw size={16} strokeWidth={ICON_STROKE} aria-hidden="true" /> : <X size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
              onClick={() => toggleHiddenProject(project)}
              danger={!hidden}
            >
              {t(hidden ? 'sidebar.restoreProjectToSidebar' : 'sidebar.hideProjectFromSidebar')}
            </SidebarMenuItem>
          </div>,
          document.body,
        )
      })()}

      {showHiddenProjects && hiddenProjectKeys.size > 0 && (
        <HiddenProjectsDialog
          paths={hiddenProjectKeys}
          onClose={() => setShowHiddenProjects(false)}
          onRestore={path => restoreHiddenProjectForWorkDir(path, true)}
          onRestoreAll={restoreAllHiddenProjects}
        />
      )}

      {projectHeaderMenu && createPortal(
        <ProjectHeaderMenu
          ref={projectHeaderMenuRef}
          type={projectHeaderMenu.type}
          x={projectHeaderMenu.x}
          y={projectHeaderMenu.y}
          organization={projectOrganization}
          sortBy={projectSortBy}
          onOpenSubmenu={openProjectHeaderSubmenu}
          onSetOrganization={updateProjectOrganization}
          onSetSortBy={updateProjectSortBy}
          onCreateBlank={() => void openDraftForWorkDir('')}
          onUseExistingFolder={openProjectCreator}
          onRestoreHiddenProjects={openHiddenProjects}
          onOpenArchives={() => openArchiveView()}
          hiddenProjectCount={hiddenProjectKeys.size}
          t={t}
        />,
        document.body,
      )}

      {projectHeaderSubmenu && createPortal(
        <ProjectHeaderMenu
          ref={projectHeaderSubmenuRef}
          type={projectHeaderSubmenu.type}
          x={projectHeaderSubmenu.x}
          y={projectHeaderSubmenu.y}
          organization={projectOrganization}
          sortBy={projectSortBy}
          onOpenSubmenu={openProjectHeaderSubmenu}
          onSetOrganization={updateProjectOrganization}
          onSetSortBy={updateProjectSortBy}
          onCreateBlank={() => void openDraftForWorkDir('')}
          onUseExistingFolder={openProjectCreator}
          onRestoreHiddenProjects={openHiddenProjects}
          onOpenArchives={() => openArchiveView()}
          hiddenProjectCount={hiddenProjectKeys.size}
          t={t}
        />,
        document.body,
      )}

      {projectEditor?.mode === 'create' && (
        <ProjectEditorModal
          open
          mode="create"
          sourceFolder={projectEditor.sourceFolder}
          logicalRoot={projectEditor.logicalRoot}
          suggestedName={projectEditor.suggestedName}
          loading={projectEditorLoading}
          error={projectEditorError}
          onClose={closeProjectEditor}
          onSourceFolderChange={updateProjectCreatorSourceFolder}
          onSubmit={submitProjectCreation}
        />
      )}
      {projectEditor?.mode === 'edit' && (() => {
        const customDisplayName = resolveProjectDisplayName(projectEditor.logicalRoot)
        const project = orderedProjectGroups.find((group) => group.key === projectEditor.logicalRoot)
        return (
          <ProjectEditorModal
            open
            mode="edit"
            logicalRoot={projectEditor.logicalRoot}
            initialName={customDisplayName ?? undefined}
            suggestedName={projectTitle(projectEditor.logicalRoot)}
            loading={projectEditorLoading}
            error={projectEditorError}
            onClose={closeProjectEditor}
            onSubmit={submitProjectEdit}
            onRestoreFolderName={customDisplayName
              ? () => restoreProjectFolderName(projectEditor.logicalRoot)
              : undefined}
            onRemoveFromSidebar={project
              ? () => {
                hideProjectFromSidebar(project)
                closeProjectEditor()
              }
              : undefined}
          />
        )
      })()}

      <ConfirmDialog
        open={pendingDeleteSessionId !== null}
        onClose={() => setPendingDeleteSessionId(null)}
        onConfirm={confirmDelete}
        title={t('common.delete')}
        body={pendingDeleteSessionId ? t('sidebar.confirmDelete') : ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
      />
      <ConfirmDialog
        open={pendingBatchDeleteSessionIds !== null}
        onClose={() => {
          if (!isBatchDeleting) setPendingBatchDeleteSessionIds(null)
        }}
        onConfirm={confirmBatchDelete}
        title={t('common.delete')}
        body={(
          <div className="space-y-3">
            <p className="text-sm leading-6 text-[var(--color-text-secondary)]">
              {t('sidebar.batchDeleteConfirm', { count: pendingBatchDeleteSessionIds?.length ?? 0 })}
            </p>
            <div>
              <div className="mb-1.5 text-xs font-medium text-[var(--color-text-primary)]">
                {t('sidebar.batchDeleteConfirmBody')}
              </div>
              <ul className="max-h-40 space-y-1 overflow-y-auto rounded-[var(--radius-md)] bg-[var(--color-surface-container)] p-2">
                {pendingBatchDeleteSessions.slice(0, 5).map((session) => (
                  <li key={session.id} className="truncate text-xs text-[var(--color-text-secondary)]">
                    {session.title || t('tabs.untitled')}
                  </li>
                ))}
                {(pendingBatchDeleteSessionIds?.length ?? 0) > 5 && (
                  <li className="text-xs text-[var(--color-text-tertiary)]">
                    {t('sidebar.batchDeleteMore', { count: (pendingBatchDeleteSessionIds?.length ?? 0) - 5 })}
                  </li>
                )}
              </ul>
            </div>
          </div>
        )}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
        loading={isBatchDeleting}
      />

      <GlobalSearchModal
        open={activeModal === 'globalSearch'}
        onClose={closeModal}
        onSelectProject={handleLocateProject}
      />
      <FindInPageModal open={activeModal === 'findInPage'} onClose={closeModal} />
    </aside>
  )
}

function readFirstVisibleSessionAnchor(scrollArea: HTMLElement): SessionScrollAnchor | null {
  const scrollRect = scrollArea.getBoundingClientRect()
  const rows = scrollArea.querySelectorAll<HTMLElement>('[data-sidebar-session-id]')
  for (const row of rows) {
    const rowRect = row.getBoundingClientRect()
    if (rowRect.bottom <= scrollRect.top || rowRect.top >= scrollRect.bottom) continue
    const sessionId = row.dataset.sidebarSessionId
    if (!sessionId) continue
    return {
      sessionId,
      topOffset: rowRect.top - scrollRect.top,
    }
  }
  return null
}

function findSessionRow(scrollArea: HTMLElement, sessionId: string): HTMLElement | null {
  const rows = scrollArea.querySelectorAll<HTMLElement>('[data-sidebar-session-id]')
  for (const row of rows) {
    if (row.dataset.sidebarSessionId === sessionId) return row
  }
  return null
}

function ProjectHeaderActions({
  title,
  menuLabel,
  createLabel,
  refreshLabel,
  refreshing,
  onRefresh,
  batchLabel,
  batchActive,
  onToggleBatch,
  onOpenMenu,
  onOpenCreate,
  actionsRef,
}: {
  title: string
  menuLabel: string
  createLabel: string
  refreshLabel: string
  refreshing: boolean
  onRefresh: () => void
  batchLabel: string
  batchActive: boolean
  onToggleBatch: () => void
  onOpenMenu: (event: React.MouseEvent) => void
  onOpenCreate: (event: React.MouseEvent) => void
  /** Handed to `useDismissable` as the trigger, so opening does not self-close. */
  actionsRef: React.RefObject<HTMLDivElement>
}) {
  const size = 'xs'
  return (
    <div
      data-testid="sidebar-projects-header"
      className="group/sidebar-projects flex h-7 items-center justify-between pl-2 pr-0.5"
    >
      <div className="text-[12px] font-semibold text-[var(--color-text-tertiary)]">
        {title}
      </div>
      {/* Hover-revealed anywhere over the list, not only this row — and held
          open while batch mode is on, so the pressed toggle that ends it
          stays in sight. */}
      <div
        ref={actionsRef}
        className={`flex items-center gap-0.5 transition-opacity focus-within:opacity-100 ${batchActive ? 'opacity-100' : 'opacity-0'} group-hover/sidebar-projects:opacity-100 group-hover/sidebar-list:opacity-100`}
      >
        <IconButton
          icon={<RefreshCw size={14} strokeWidth={ICON_STROKE} className={refreshing ? 'animate-spin' : undefined} aria-hidden="true" />}
          label={refreshLabel}
          onClick={onRefresh}
          size={size}
          tone="muted"
          surface="sidebar"
        />
        <IconButton
          icon={batchActive
            ? <X size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />
            : <ListChecks size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          label={batchLabel}
          onClick={onToggleBatch}
          size={size}
          tone="muted"
          surface="sidebar"
          pressed={batchActive}
        />
        <IconButton
          icon={<Ellipsis size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          label={menuLabel}
          onClick={onOpenMenu}
          size={size}
          tone="muted"
          surface="sidebar"
        />
        <IconButton
          icon={<FolderPlus size={14} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          label={createLabel}
          onClick={onOpenCreate}
          size={size}
          tone="muted"
          surface="sidebar"
        />
      </div>
    </div>
  )
}

/**
 * `forwardRef` because `useDismissable` needs the rendered menu element to tell
 * an inside click from an outside one. Without it the hook only ever sees
 * "outside" and the menu closes the moment any item is pressed.
 */
const ProjectHeaderMenu = forwardRef<HTMLDivElement, {
  type: SidebarHeaderMenuType
  x: number
  y: number
  organization: SidebarProjectOrganization
  sortBy: SidebarProjectSortBy
  onOpenSubmenu: (event: React.MouseEvent, type: 'organize' | 'sort') => void
  onSetOrganization: (organization: SidebarProjectOrganization) => void
  onSetSortBy: (sortBy: SidebarProjectSortBy) => void
  onCreateBlank: () => void
  onUseExistingFolder: () => void
  onRestoreHiddenProjects: () => void
  onOpenArchives: () => void
  hiddenProjectCount: number
  t: ReturnType<typeof useTranslation>
}>(function ProjectHeaderMenu({
  type,
  x,
  y,
  organization,
  sortBy,
  onOpenSubmenu,
  onSetOrganization,
  onSetSortBy,
  onCreateBlank,
  onUseExistingFolder,
  onRestoreHiddenProjects,
  onOpenArchives,
  hiddenProjectCount,
  t,
}, ref) {
  const width = type === 'sort' ? 230 : type === 'create' ? 250 : 270
  const style: React.CSSProperties = { left: x, top: y, width }
  const className = 'dropdown-glass popover-motion fixed z-[var(--z-dropdown)] overflow-hidden rounded-[var(--radius-xl)] p-[5px] [-webkit-app-region:no-drag]'

  if (type === 'create') {
    return (
      <div ref={ref} role="menu" className={className} style={style} onClick={(event) => event.stopPropagation()}>
        <HeaderMenuItem icon={<SquarePen size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />} onClick={onCreateBlank}>
          {t('sidebar.newBlankSession')}
        </HeaderMenuItem>
        <HeaderMenuItem icon={<FolderOpen size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />} onClick={onUseExistingFolder}>
          {t('sidebar.useExistingFolder')}
        </HeaderMenuItem>
      </div>
    )
  }

  if (type === 'organize') {
    return (
      <div ref={ref} role="menu" className={className} style={style} onClick={(event) => event.stopPropagation()}>
        <HeaderMenuItem icon={<Folder size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />} checked={organization === 'project'} onClick={() => onSetOrganization('project')}>
          {t('sidebar.organizeByProject')}
        </HeaderMenuItem>
        <HeaderMenuItem icon={<FolderOpen size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />} checked={organization === 'recentProject'} onClick={() => onSetOrganization('recentProject')}>
          {t('sidebar.organizeByRecentProject')}
        </HeaderMenuItem>
        <HeaderMenuItem icon={<Clock size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />} checked={organization === 'time'} onClick={() => onSetOrganization('time')}>
          {t('sidebar.organizeByTime')}
        </HeaderMenuItem>
      </div>
    )
  }

  if (type === 'sort') {
    return (
      <div ref={ref} role="menu" className={className} style={style} onClick={(event) => event.stopPropagation()}>
        <HeaderMenuItem icon={<Clock size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />} checked={sortBy === 'createdAt'} onClick={() => onSetSortBy('createdAt')}>
          {t('sidebar.sortByCreatedAt')}
        </HeaderMenuItem>
        <HeaderMenuItem icon={<RefreshCw size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />} checked={sortBy === 'updatedAt'} onClick={() => onSetSortBy('updatedAt')}>
          {t('sidebar.sortByUpdatedAt')}
        </HeaderMenuItem>
      </div>
    )
  }

  return (
    <div ref={ref} role="menu" className={className} style={style} onClick={(event) => event.stopPropagation()}>
      <HeaderMenuItem
        icon={<Folder size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        trailing
        onMouseEnter={(event) => onOpenSubmenu(event, 'organize')}
        onClick={(event) => onOpenSubmenu(event, 'organize')}
      >
        {t('sidebar.organizeSidebar')}
      </HeaderMenuItem>
      <HeaderMenuItem
        icon={<Clock size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
        trailing
        onMouseEnter={(event) => onOpenSubmenu(event, 'sort')}
        onClick={(event) => onOpenSubmenu(event, 'sort')}
      >
        {t('sidebar.sortCondition')}
      </HeaderMenuItem>
      {hiddenProjectCount > 0 && (
        <HeaderMenuItem
          icon={<RotateCcw size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />}
          onClick={onRestoreHiddenProjects}
        >
          {t('sidebar.restoreHiddenProjects', { count: hiddenProjectCount })}
        </HeaderMenuItem>
      )}
      <HeaderMenuItem icon={<Archive size={16} strokeWidth={ICON_STROKE} aria-hidden="true" />} onClick={onOpenArchives}>
        {t('sidebar.archivedSessions')}
      </HeaderMenuItem>
    </div>
  )
})

function HeaderMenuItem({
  icon,
  children,
  onClick,
  onMouseEnter,
  checked = false,
  trailing = false,
}: {
  icon: React.ReactNode
  children: React.ReactNode
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  onMouseEnter?: (event: React.MouseEvent<HTMLButtonElement>) => void
  checked?: boolean
  trailing?: boolean
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      onMouseEnter={onMouseEnter}
      className={`flex h-8 w-full items-center gap-2.5 rounded-[var(--radius-control)] px-2.5 text-left text-[13px] text-[var(--color-text-primary)] transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:bg-[var(--color-surface-hover)] ${checked ? 'v6c-row-highlight font-medium' : ''}`}
    >
      <span className="flex h-4 w-4 shrink-0 items-center justify-center text-[var(--color-text-tertiary)]">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {checked && <Check size={14} strokeWidth={ICON_STROKE} className="shrink-0 text-[var(--color-brand)]" aria-hidden="true" />}
      {trailing && !checked && (
        <ChevronRight size={14} strokeWidth={ICON_STROKE} className="shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
      )}
    </button>
  )
}

function groupByProject(
  sessions: SessionListItem[],
  sortBy: SidebarProjectSortBy,
  displayNameForProject: (projectKey: string) => string | null,
  archivedTotals: Record<string, number>,
): ProjectGroup[] {
  const groupsByKey = new Map<string, { fallbackKey: string; sessions: SessionListItem[] }>()
  for (const session of sessions) {
    const rawKey = getSessionProjectKey(session)
    const compareKey = normalizePathKey(rawKey)
    const entry = groupsByKey.get(compareKey)
    if (entry) {
      entry.sessions.push(session)
    } else {
      groupsByKey.set(compareKey, { fallbackKey: rawKey, sessions: [session] })
    }
  }
  for (const [root, count] of Object.entries(archivedTotals)) {
    if (count > 0) {
      const compareKey = normalizePathKey(root)
      if (!groupsByKey.has(compareKey)) {
        groupsByKey.set(compareKey, { fallbackKey: root, sessions: [] })
      }
    }
  }

  const groups = [...groupsByKey.values()].map(({ fallbackKey, sessions: items }) => {
    const sortedSessions = [...items].sort((a, b) => compareSessionsByTimestamp(a, b, sortBy))
    const newest = sortedSessions[0]
    const key = newest ? getSessionProjectKey(newest) : fallbackKey
    const projectRoot = newest?.projectRoot || newest?.workDir || key
    return {
      key,
      title: displayNameForProject(key) || projectTitle(projectRoot),
      subtitle: projectSubtitle(projectRoot, key),
      workDir: projectRoot || newest?.workDir || undefined,
      sessions: sortedSessions,
    }
  })

  return groups.sort((a, b) => compareSessionsByTimestamp(a.sessions[0], b.sessions[0], sortBy))
}

function applyProjectOrder(
  groups: ProjectGroup[],
  projectOrder: string[],
  pinnedProjects: readonly string[],
  organization: SidebarProjectOrganization,
  sortBy: SidebarProjectSortBy,
): ProjectGroup[] {
  const pinnedIndex = new Map<string, number>()
  for (const key of pinnedProjects) {
    const compareKey = normalizePathKey(key)
    if (!pinnedIndex.has(compareKey)) pinnedIndex.set(compareKey, pinnedIndex.size)
  }
  const orderIndex = new Map<string, number>()
  for (const key of projectOrder) {
    const compareKey = normalizePathKey(key)
    if (!orderIndex.has(compareKey)) orderIndex.set(compareKey, orderIndex.size)
  }
  return [...groups].sort((a, b) => {
    const aCompareKey = normalizePathKey(a.key)
    const bCompareKey = normalizePathKey(b.key)
    const aPinnedIndex = pinnedIndex.get(aCompareKey)
    const bPinnedIndex = pinnedIndex.get(bCompareKey)
    if (aPinnedIndex !== undefined && bPinnedIndex !== undefined) {
      return aPinnedIndex - bPinnedIndex
    }
    if (aPinnedIndex !== undefined) return -1
    if (bPinnedIndex !== undefined) return 1
    if (organization === 'project') {
      const titleOrder = a.title.localeCompare(b.title)
      return titleOrder || a.key.localeCompare(b.key)
    }
    const aIndex = orderIndex.get(aCompareKey)
    const bIndex = orderIndex.get(bCompareKey)
    if (aIndex !== undefined && bIndex !== undefined) return aIndex - bIndex
    if (aIndex !== undefined) return -1
    if (bIndex !== undefined) return 1
    return compareSessionsByTimestamp(a.sessions[0], b.sessions[0], sortBy)
  })
}

function moveProjectKey(
  projectKeys: string[],
  sourceKey: string,
  targetKey: string,
  position: 'before' | 'after',
): string[] {
  const sourceCompareKey = normalizePathKey(sourceKey)
  const targetCompareKey = normalizePathKey(targetKey)
  const withoutSource = projectKeys.filter((key) => normalizePathKey(key) !== sourceCompareKey)
  const targetIndex = withoutSource.findIndex((key) => normalizePathKey(key) === targetCompareKey)
  if (targetIndex < 0) return projectKeys
  const insertIndex = position === 'before' ? targetIndex : targetIndex + 1
  return [
    ...withoutSource.slice(0, insertIndex),
    sourceKey,
    ...withoutSource.slice(insertIndex),
  ]
}

function getProjectDropPosition(event: React.DragEvent<HTMLElement>): 'before' | 'after' {
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientY <= rect.top + rect.height / 2 ? 'before' : 'after'
}

function isDriveRootComparisonPath(value: string): boolean {
  return /^[a-z]:\/?$/i.test(value)
}

function projectPathMatches(projectKey: string, workDir: string): boolean {
  const normalizedProjectKey = normalizePathKey(projectKey)
  const normalizedWorkDir = normalizePathKey(workDir)

  if (normalizedProjectKey === normalizedWorkDir) return true
  if (isDriveRootComparisonPath(normalizedProjectKey)) return false
  return normalizedWorkDir.startsWith(`${normalizedProjectKey}/`)
}

function getVisibleProjectSessions(
  sessions: SessionListItem[],
  expanded: boolean,
  activeSessionId: string | null,
  attentionSessionIds: ReadonlySet<string>,
): SessionListItem[] {
  if (expanded || sessions.length <= PROJECT_GROUP_VISIBLE_COUNT) return sessions

  const visible = sessions.slice(0, PROJECT_GROUP_VISIBLE_COUNT)
  // 折叠掉的行是要人自己去翻的。当前打开的会话不该被翻到看不见，正在等人的会话
  // 更不该：手机上没有 tab 栏，汉堡按钮上的提示点指向的就是抽屉里这一行，
  // 折叠起来等于信号在最后一步断了。它们按列表原有顺序排在前几行之后。
  // 只管已经加载进列表的行：侧边栏每个项目只预取最近
  // `SIDEBAR_PROJECT_SESSION_PREVIEW_LIMIT` 条，更早的会话在列表里根本没有行，
  // 桌面上由 tab 栏兜底，手机上要展开历史后才看得到。
  const pinned = sessions
    .slice(PROJECT_GROUP_VISIBLE_COUNT)
    .filter((session) => session.id === activeSessionId || attentionSessionIds.has(session.id))
  return pinned.length > 0 ? [...visible, ...pinned] : visible
}

function compareSessionsByTimestamp(
  a: SessionListItem | undefined,
  b: SessionListItem | undefined,
  sortBy: SidebarProjectSortBy,
): number {
  return getSessionTimestamp(b, sortBy) - getSessionTimestamp(a, sortBy)
}

function getSessionTimestamp(session: SessionListItem | undefined, sortBy: SidebarProjectSortBy): number {
  const value = sortBy === 'createdAt' ? session?.createdAt : session?.modifiedAt
  const timestamp = new Date(value ?? 0).getTime()
  return Number.isFinite(timestamp) ? timestamp : 0
}

async function saveProjectDisplayName(projectKey: string, displayName: string): Promise<void> {
  const defaultDisplayName = projectTitle(projectKey).trim().replace(/\s+/g, ' ')
  if (displayName === defaultDisplayName) {
    await resetProjectDisplayName(projectKey)
    return
  }
  if (resolveProjectDisplayName(projectKey) === displayName) return
  await setProjectDisplayName(projectKey, displayName)
}

function projectSubtitle(projectRoot: string | null | undefined, fallbackKey: string): string | null {
  if (!projectRoot) return fallbackKey === 'unknown' ? null : fallbackKey
  return compactProjectPath(projectRoot)
}

function compactProjectPath(pathLike: string): string {
  const normalized = normalizePathForCompare(pathLike)
  const segments = normalized.split('/').filter(Boolean)
  if (segments.length <= 3) return normalized
  return `.../${segments.slice(-3, -1).join('/')}`
}

function domSafeProjectKey(projectKey: string): string {
  return projectKey.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'unknown'
}

function positionProjectMenu(clientX: number, clientY: number): React.CSSProperties {
  if (typeof window === 'undefined') return { left: clientX, top: clientY }
  const width = 230
  const height = 280
  return {
    left: Math.max(8, Math.min(clientX, window.innerWidth - width - 8)),
    top: Math.max(8, Math.min(clientY, window.innerHeight - height - 8)),
  }
}

function NavItem({
  active,
  collapsed,
  label,
  tooltip,
  tooltipPlacement = 'bottom-start',
  onClick,
  icon,
  shortcut,
  children,
}: {
  active: boolean
  collapsed: boolean
  label: string
  tooltip?: string
  tooltipPlacement?: 'top-start' | 'top-end' | 'bottom-start' | 'bottom-end'
  onClick: () => void
  icon: React.ReactNode
  /** Shown as a kbd on hover; desktop only. */
  shortcut?: string
  children: React.ReactNode
}) {
  const button = (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      className={`
        group/nav flex items-center text-[13px] transition-[background-color,color,box-shadow] duration-150
        focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--color-surface-sidebar)]
        ${collapsed ? 'h-9 w-9 justify-center rounded-[var(--radius-control)] px-0 py-0' : 'h-[30px] w-full min-w-0 gap-2.5 rounded-[var(--radius-control)] px-2'}
        ${active
          ? `${SIDEBAR_ROW_RAISED} font-medium`
          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-sidebar-item-hover)] hover:text-[var(--color-text-primary)]'
        }
      `}
    >
      <span className={`flex h-4 w-4 flex-shrink-0 items-center justify-center ${active ? 'text-[var(--color-text-primary)]' : 'text-[var(--color-text-tertiary)] group-hover/nav:text-[var(--color-text-secondary)]'}`}>
        {icon}
      </span>
      <span className={`sidebar-copy min-w-0 flex-1 text-left ${collapsed ? 'sidebar-copy--hidden' : 'sidebar-copy--visible'}`}>
        {children}
      </span>
      {shortcut && !collapsed ? (
        <span className="opacity-0 transition-opacity group-hover/nav:opacity-100 group-focus-visible/nav:opacity-100 group-focus-within/nav:opacity-100">
          <Kbd size="xs" appearance="subtle">{shortcut}</Kbd>
        </span>
      ) : null}
    </button>
  )

  if (!collapsed) return button
  return (
    <Tooltip placement={tooltipPlacement} appearance="surface" content={tooltip ?? label}>
      {button}
    </Tooltip>
  )
}

function GitHubIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
    </svg>
  )
}

function SidebarToggleIcon({ collapsed, position = 'left' }: { collapsed: boolean; position?: SidebarPosition }) {
  const pointsRight = position === 'right' ? !collapsed : collapsed
  return (
    <svg
      width={collapsed ? 16 : 14}
      height={collapsed ? 16 : 14}
      viewBox="0 0 14 14"
      fill="none"
      className={`sidebar-toggle-icon ${collapsed ? 'sidebar-toggle-icon--collapsed' : 'sidebar-toggle-icon--open'}`}
      aria-hidden="true"
    >
      <path
        d={pointsRight ? 'M5 3 9 7l-4 4' : 'M9 3 5 7l4 4'}
        className="sidebar-toggle-chevron"
      />
    </svg>
  )
}
