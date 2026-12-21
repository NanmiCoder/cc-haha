import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, CheckCircle2, Copy, ExternalLink, GitBranch, GitFork, XCircle } from 'lucide-react'
import { useTranslation } from '../../i18n'
import { StatusDot } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { CopyButton } from '@/components/ui/CopyButton'
import { MobileBottomSheet } from '@/components/ui/MobileBottomSheet'
import { Spinner } from '@/components/ui/Spinner'
import type { DesktopUiPreferencesResponse } from '../../api/desktopUiPreferences'
import type { SessionGitPrStatus } from '@/api/sessions'
import { useSidebarGitPrStatuses } from '../../hooks/useSidebarGitPrStatuses'
import { openExternalHttpUrl } from '@/lib/docsLinks'
import { formatRelativeTime } from '../../lib/formatRelativeTime'
import {
  formatGitPrPillPresentation,
  GIT_PR_PILL_TONE_CLASSES,
} from '@/lib/gitPrStatusPresentation'
import { resolveProjectDisplayName } from '../../stores/projectDisplayNameStore'
import { useChatStore } from '../../stores/chatStore'
import { useGitPrStatusStore } from '../../stores/gitPrStatusStore'
import { useSessionStore } from '../../stores/sessionStore'
import { useTabStore } from '../../stores/tabStore'
import { EmptySession } from '../../pages/EmptySession'
import { H5SettingsShellContext, type H5SettingsSubpage } from '../../pages/settings/H5Settings'
import { ContentRouter } from '../layout/ContentRouter'
import { GitPrStatusIcon, type SidebarGitPrPopoverWorktree } from '../layout/SidebarGitPrPopover'
import { getSessionWorkspaceLabel, getSessionWorktreeName, isWorktreeSession } from '../layout/sidebarTaskGroups'
import { ToastContainer } from '../layout/Toast'
import { UpdateChecker } from '../layout/UpdateChecker'
import { WorkspaceHeaderProvider } from '../layout/WorkspaceHeaderContext'
import { MobileSessionBrowser } from './MobileSessionBrowser'
import { MobileNewTaskSheet } from './MobileNewTaskSheet'
import { MobileTopBar } from './MobileTopBar'
import { MobileActivityPill } from './MobileActivityPill'
import { deriveSingleMobileSessionStatus } from './mobileSessionStatus'
import { useLiveSessionActivity } from './useLiveSessionActivity'
import type { MobileShellLayout } from './mobileShellLayout'
import {
  goMobileHome,
  isMobileRoutableTab,
  mobileRouteDepth,
  navigateMobileUp,
  resolveMobileRoute,
  useMobileHistoryGuard,
  type MobileRoute,
} from './mobileNavigation'

type Props = {
  layout: Exclude<MobileShellLayout, 'desktop'>
  preferencesRequest: Promise<DesktopUiPreferencesResponse> | null
  onPreferencesConsumed?: (request: Promise<DesktopUiPreferencesResponse>) => void
}

/** A new task asked for from the list, and the folder it starts in. */
type NewTaskRequest = { workDir: string; id: number }

/**
 * The phone and tablet app frame.
 *
 * Phone: one page at a time. Home is the session list; a session, Settings or
 * a detail page replaces it, with a Back that the system back gesture also
 * drives. A new task rises over the list as a sheet, one level above it.
 *
 * Tablet: the same session list stays on the left and the page sits beside
 * it; a new task is the new-session page on the right.
 */
export function MobileShell({ layout, preferencesRequest, onPreferencesConsumed }: Props) {
  const tabs = useTabStore((state) => state.tabs)
  const activeTabId = useTabStore((state) => state.activeTabId)
  const route = resolveMobileRoute(tabs, activeTabId)
  const activeTab = tabs.find((tab) => tab.sessionId === activeTabId)
  const [newTask, setNewTask] = useState<NewTaskRequest | null>(null)
  const [settingsSubpage, setSettingsSubpage] = useState<H5SettingsSubpage>(null)
  const sheetOpen = layout === 'phone' && newTask !== null
  const inSettingsSubpage = route.kind === 'settings' && settingsSubpage !== null
  const goUp = useCallback(() => {
    if (sheetOpen) setNewTask(null)
    else if (inSettingsSubpage) setSettingsSubpage(null)
    else navigateMobileUp()
  }, [inSettingsSubpage, sheetOpen])
  const goBack = useMobileHistoryGuard(
    mobileRouteDepth(route) + (sheetOpen ? 1 : 0) + (inSettingsSubpage ? 1 : 0),
    true,
    goUp,
  )

  useEffect(() => {
    if (route.kind !== 'settings') setSettingsSubpage(null)
  }, [route.kind])

  const settingsShellBridge = useMemo(
    () => ({ subpage: settingsSubpage, setSubpage: setSettingsSubpage }),
    [settingsSubpage],
  )

  const nextNewTaskId = useRef(0)
  const startNewTask = useCallback((workDir: string) => {
    nextNewTaskId.current += 1
    setNewTask({ workDir, id: nextNewTaskId.current })
    // On a tablet the new-session page is what the right side shows at home.
    if (layout === 'tablet') goMobileHome()
  }, [layout])

  // Sending opens the new session (a slash command may open Settings): the
  // page changing is what takes the sheet away.
  const sheetTabIdRef = useRef(activeTabId)
  useEffect(() => {
    if (sheetTabIdRef.current !== activeTabId && layout === 'phone') setNewTask(null)
    sheetTabIdRef.current = activeTabId
  }, [activeTabId, layout])

  // A desktop-only tab (terminal, scheduled tasks, the team canvas…) restored
  // from storage or opened by a link has no page here: show home instead of a
  // blank frame. The tab itself is kept for when the desktop opens it.
  useEffect(() => {
    if (activeTab && !isMobileRoutableTab(activeTab)) goMobileHome()
  }, [activeTab])

  const showBack = route.kind !== 'home' && (layout === 'phone' || route.kind !== 'session')

  return (
    <div
      data-testid="mobile-shell"
      data-layout={layout}
      className="app-shell app-shell-viewport app-shell--mobile v6c-ambient-shell flex overflow-hidden"
    >
      {layout === 'tablet' ? (
        <aside
          data-testid="mobile-tablet-pane"
          className="v6c-sidebar-glass flex w-[340px] shrink-0 flex-col border-r border-[var(--color-border)]"
        >
          <MobileSessionBrowser
            variant="pane"
            selectedSessionId={route.kind === 'session' ? route.tabId : null}
            preferencesRequest={preferencesRequest}
            onPreferencesConsumed={onPreferencesConsumed}
            onNewTask={startNewTask}
          />
        </aside>
      ) : null}
      <main
        id="content-area"
        className="app-shell-main--mobile v6c-main-canvas flex min-w-0 flex-1 flex-col overflow-hidden"
      >
        {route.kind !== 'home' ? (
          <MobileRouteBar
            route={route}
            layout={layout}
            settingsSubpage={settingsSubpage}
            onBack={showBack ? goBack : undefined}
          />
        ) : null}
        <WorkspaceHeaderProvider>
          <H5SettingsShellContext.Provider value={settingsShellBridge}>
            <ContentRouter
              homePage={layout === 'phone'
                ? (
                  <MobileSessionBrowser
                    variant="home"
                    preferencesRequest={preferencesRequest}
                    onPreferencesConsumed={onPreferencesConsumed}
                    onNewTask={startNewTask}
                  />
                )
                // Keyed so each New task starts clean, in the folder it asked for.
                : <EmptySession key={newTask?.id ?? 0} initialWorkDir={newTask?.workDir} />}
            />
          </H5SettingsShellContext.Provider>
        </WorkspaceHeaderProvider>
      </main>
      {sheetOpen ? <MobileNewTaskSheet key={newTask.id} workDir={newTask.workDir} onCancel={goBack} /> : null}
      <ToastContainer />
      <UpdateChecker />
    </div>
  )
}

function MobileRouteBar({
  route,
  layout,
  settingsSubpage,
  onBack,
}: {
  route: Exclude<MobileRoute, { kind: 'home' }>
  layout: Exclude<MobileShellLayout, 'desktop'>
  settingsSubpage: H5SettingsSubpage
  onBack?: () => void
}) {
  const t = useTranslation()
  const tab = useTabStore((state) => state.tabs.find((candidate) => candidate.sessionId === route.tabId))

  if (route.kind === 'settings') {
    if (settingsSubpage === 'providers') {
      return <MobileTopBar title={t('settings.tab.providers')} onBack={onBack} backLabel={t('h5Settings.allSettings')} />
    }
    if (settingsSubpage === 'activity') {
      return <MobileTopBar title={t('settings.tab.activity')} onBack={onBack} backLabel={t('h5Settings.allSettings')} />
    }
    return <MobileTopBar title={t('sidebar.settings')} onBack={onBack} backLabel={t('mobile.nav.backToSessions')} />
  }
  if (route.kind === 'detail') {
    return <MobileTopBar title={tab?.title || t('session.untitled')} onBack={onBack} activeSessionId={route.parentSessionId} />
  }
  return (
    <MobileSessionBar
      sessionId={route.tabId}
      fallbackTitle={tab?.title}
      pollGitPr={layout === 'phone'}
      onBack={onBack}
    />
  )
}

const EMPTY_RUNNING_IDS: ReadonlySet<string> = new Set()

function MobileSessionBar({
  sessionId,
  fallbackTitle,
  pollGitPr,
  onBack,
}: {
  sessionId: string
  fallbackTitle?: string
  pollGitPr: boolean
  onBack?: () => void
}) {
  const t = useTranslation()
  const session = useSessionStore((state) => state.sessions.find((candidate) => candidate.id === sessionId))
  const tab = useTabStore((state) => state.tabs.find((candidate) => candidate.sessionId === sessionId))
  const chat = useChatStore((state) => state.sessions[sessionId])
  const live = useLiveSessionActivity()
  const { running, waiting } = deriveSingleMobileSessionStatus(sessionId, tab, chat, live)
  const singleSessionIds = useMemo(() => [sessionId], [sessionId])
  const runningIds = useMemo(
    () => (running ? new Set([sessionId]) : EMPTY_RUNNING_IDS),
    [running, sessionId],
  )
  useSidebarGitPrStatuses({
    sessionIds: singleSessionIds,
    activeSessionId: sessionId,
    runningSessionIds: runningIds,
    enabled: pollGitPr,
  })
  const gitPrStatus = useGitPrStatusStore((state) => state.statusesBySessionId[sessionId] ?? null)
  const isWorktree = Boolean(session && isWorktreeSession(session))
  const worktree = useMemo<SidebarGitPrPopoverWorktree | null>(
    () => (session && isWorktree && session.workDir
      ? { name: getSessionWorktreeName(session), path: session.workDir }
      : null),
    [isWorktree, session],
  )
  const gitPrPresentation = useMemo(
    () => (gitPrStatus ? formatGitPrPillPresentation(gitPrStatus, t, { isWorktree }) : null),
    [gitPrStatus, isWorktree, t],
  )
  const [gitPrSheetOpen, setGitPrSheetOpen] = useState(false)

  useEffect(() => {
    setGitPrSheetOpen(false)
  }, [sessionId])

  useEffect(() => {
    if (!gitPrPresentation) setGitPrSheetOpen(false)
  }, [gitPrPresentation])

  let subtitle: ReactNode = null
  if (waiting) {
    subtitle = (
      <span className="flex items-center gap-1.5 font-medium text-[var(--color-on-warning-container)]">
        <StatusDot tone="warning" />
        {t('mobile.session.waiting')}
      </span>
    )
  } else if (running) {
    subtitle = (
      <span className="flex items-center gap-1.5 font-medium text-[var(--color-on-info-container)]">
        <StatusDot tone="info" pulse />
        {t('mobile.session.running')}
      </span>
    )
  } else if (session) {
    subtitle = (
      <span className="truncate">
        {[getSessionWorkspaceLabel(session, resolveProjectDisplayName), formatRelativeTime(session.modifiedAt, t)]
          .filter(Boolean)
          .join(' · ')}
      </span>
    )
  }

  return (
    <>
      <MobileTopBar
        title={session?.title || fallbackTitle || t('session.untitled')}
        subtitle={subtitle}
        onBack={onBack}
        backLabel={t('mobile.nav.backToSessions')}
        activeSessionId={sessionId}
        trailing={(
          <>
            {gitPrPresentation && gitPrStatus ? (
              <button
                type="button"
                data-testid="mobile-session-git-pr-pill"
                data-git-pr-state={gitPrStatus.state}
                aria-haspopup="dialog"
                aria-expanded={gitPrSheetOpen}
                aria-label={gitPrStatus.pr ? `#${gitPrStatus.pr.number} ${gitPrPresentation.statusLabel}` : gitPrPresentation.pillText}
                onClick={() => setGitPrSheetOpen(true)}
                className="v6c-pressable flex h-11 max-w-[136px] shrink-0 items-center px-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
              >
                <span
                  className={`inline-flex h-7 max-w-full items-center gap-1 rounded-[var(--radius-sm)] px-2 text-[11px] leading-none ${GIT_PR_PILL_TONE_CLASSES[gitPrPresentation.tone]}`}
                >
                  {isWorktree && gitPrPresentation.icon === 'branch' ? (
                    <GitFork size={11} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                  ) : (
                    <GitPrStatusIcon kind={gitPrPresentation.icon} size={11} />
                  )}
                  <span
                    className={`truncate ${gitPrPresentation.monoPillText ? 'font-mono font-normal' : ''} ${gitPrPresentation.strikeThrough ? 'line-through' : ''}`}
                  >
                    {gitPrPresentation.pillText}
                  </span>
                </span>
              </button>
            ) : null}
            <MobileActivityPill sessionId={sessionId} />
          </>
        )}
      />
      {gitPrStatus && gitPrPresentation ? (
        <MobileGitPrSheet
          open={gitPrSheetOpen}
          status={gitPrStatus}
          worktree={worktree}
          onClose={() => setGitPrSheetOpen(false)}
        />
      ) : null}
    </>
  )
}

function MobileGitPrSheet({
  open,
  status,
  worktree = null,
  onClose,
}: {
  open: boolean
  status: SessionGitPrStatus
  worktree?: SidebarGitPrPopoverWorktree | null
  onClose: () => void
}) {
  const t = useTranslation()
  const presentation = formatGitPrPillPresentation(status, t, { isWorktree: Boolean(worktree) })
  const pr = status.pr
  const checksSummary = pr?.checksSummary
  const visibleChecks = pr?.checks.slice(0, 6) ?? []

  return (
    <MobileBottomSheet
      open={open}
      onClose={onClose}
      title={t('sidebar.gitPr.detailsTitle')}
      closeLabel={t('common.close')}
      testId="mobile-git-pr-sheet"
    >
      <div className="flex flex-col gap-3 p-4">
        {status.branch ? (
          <div className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]">
            <GitBranch size={13} strokeWidth={1.75} className="shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
            <span className="min-w-0 truncate font-mono">{status.branch}</span>
            {status.defaultBranch && status.branch !== status.defaultBranch ? (
              <span className="shrink-0 font-mono text-[var(--color-text-tertiary)]">
                → {status.defaultBranch}
              </span>
            ) : null}
          </div>
        ) : null}

        {worktree ? (
          <div
            data-testid="mobile-git-pr-sheet-worktree"
            className="flex items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]"
          >
            <GitFork size={13} strokeWidth={1.75} className="shrink-0 text-[var(--color-text-tertiary)]" aria-hidden="true" />
            <span className="shrink-0 rounded-[var(--radius-xs)] border border-[var(--color-border)] bg-[var(--color-surface-container-high)] px-1.5 py-0.5 text-[11px] font-medium leading-none text-[var(--color-text-secondary)]">
              {t('sidebar.worktree')}
            </span>
            <span className="min-w-0 flex-1 truncate font-mono" title={worktree.path}>
              {worktree.name || worktree.path}
            </span>
            <CopyButton
              text={worktree.path}
              label={t('sidebar.gitPr.copyWorktreePath')}
              copiedLabel={t('common.copied')}
              displayLabel={<Copy size={12} strokeWidth={1.75} aria-hidden="true" />}
              displayCopiedLabel={<Check size={12} strokeWidth={1.75} aria-hidden="true" />}
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[var(--radius-xs)] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
            />
          </div>
        ) : null}

        {presentation ? (
          <div className="flex items-center justify-between gap-2">
            <span
              className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-sm)] px-2 py-1 text-[12px] leading-none ${GIT_PR_PILL_TONE_CLASSES[presentation.tone]}`}
            >
              <GitPrStatusIcon kind={presentation.icon} size={12} />
              <span className={presentation.monoPillText ? 'truncate font-mono font-normal' : 'truncate'}>
                {pr ? `#${pr.number} · ${presentation.statusLabel}` : presentation.pillText}
              </span>
            </span>
            {checksSummary && checksSummary.total > 0 ? (
              <span className="shrink-0 text-[12px] tabular-nums text-[var(--color-text-tertiary)]">
                {t('sidebar.gitPr.checksCount', { passed: checksSummary.passed, total: checksSummary.total })}
              </span>
            ) : null}
          </div>
        ) : null}

        {pr ? (
          <p className="text-[14px] leading-5 text-[var(--color-text-primary)]">{pr.title}</p>
        ) : null}

        {checksSummary && checksSummary.total > 0 ? (
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-container-high)]">
            {checksSummary.passed > 0 ? <div style={{ flexGrow: checksSummary.passed }} className="h-full bg-[var(--color-success)]" /> : null}
            {checksSummary.failed > 0 ? <div style={{ flexGrow: checksSummary.failed }} className="h-full bg-[var(--color-error)]" /> : null}
            {checksSummary.pending > 0 ? <div style={{ flexGrow: checksSummary.pending }} className="h-full bg-[var(--color-info)]" /> : null}
          </div>
        ) : null}

        {visibleChecks.length > 0 ? (
          <div className="flex flex-col gap-1">
            {visibleChecks.map((check) => {
              const isFailing = check.status === 'failing'
              const isPending = check.status === 'pending'
              const rowClass = isFailing
                ? 'bg-[var(--color-error-container)] text-[var(--color-on-error-container)]'
                : 'bg-[var(--color-surface-container)] text-[var(--color-text-secondary)]'
              return (
                <div
                  key={check.name}
                  className={`flex items-center gap-1.5 rounded-[var(--radius-sm)] px-2.5 py-1.5 text-[12px] ${rowClass}`}
                >
                  {isFailing ? (
                    <XCircle size={12} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                  ) : isPending ? (
                    <Spinner size={12} className="shrink-0 text-[var(--color-info)]" />
                  ) : (
                    <CheckCircle2 size={12} strokeWidth={1.75} className="shrink-0 text-[var(--color-success)]" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1 truncate font-mono">{check.name}</span>
                </div>
              )
            })}
          </div>
        ) : null}

        {(status.dirtyFiles > 0 || status.ahead > 0 || status.behind > 0) ? (
          <div className="flex flex-wrap items-center gap-2 text-[12px] tabular-nums text-[var(--color-text-tertiary)]">
            {status.dirtyFiles > 0 ? <span>{t('sidebar.gitPr.dirtyFiles', { count: status.dirtyFiles })}</span> : null}
            {status.ahead > 0 ? <span>{t('sidebar.gitPr.commitsAhead', { count: status.ahead })}</span> : null}
            {status.behind > 0 ? <span>{t('sidebar.gitPr.commitsBehind', { count: status.behind })}</span> : null}
          </div>
        ) : null}

        {pr ? (
          <Button
            type="button"
            variant="secondary"
            size="lg"
            block
            data-testid="mobile-git-pr-open-link"
            onClick={() => {
              void openExternalHttpUrl(pr.url)
              onClose()
            }}
          >
            <ExternalLink size={14} strokeWidth={1.75} aria-hidden="true" />
            {t('sidebar.gitPr.openPr')}
          </Button>
        ) : null}
      </div>
    </MobileBottomSheet>
  )
}
