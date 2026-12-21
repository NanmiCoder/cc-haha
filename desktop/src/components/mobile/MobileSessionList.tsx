import { SessionScheduleMark } from '@/components/tasks/SessionScheduleMark'
import { useCallback, useId, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { ChevronRight, GitBranch, GitFork, PencilLine, Pin, PinOff, Trash2 } from 'lucide-react'
import { useTranslation, type TranslationKey } from '../../i18n'
import type { SessionGitPrStatus } from '@/api/sessions'
import { Button } from '@/components/ui/Button'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { Input } from '@/components/ui/Input'
import { MobileBottomSheet } from '@/components/ui/MobileBottomSheet'
import { Spinner } from '@/components/ui/Spinner'
import { useLongPress } from '../../hooks/useLongPress'
import { formatRelativeTime } from '../../lib/formatRelativeTime'
import {
  formatGitPrPillPresentation,
  GIT_PR_PILL_TONE_CLASSES,
  GIT_PR_SECONDARY_TEXT_CLASSES,
  selectSessionGitPrStatusesForFlatList,
} from '@/lib/gitPrStatusPresentation'
import { releaseWorkspaceSession } from '../../lib/workspace/releaseSession'
import { useSessionStore } from '../../stores/sessionStore'
import { useChatStore } from '../../stores/chatStore'
import { useTabStore } from '../../stores/tabStore'
import { useUIStore } from '../../stores/uiStore'
import type { SessionListItem } from '../../types/session'
import { SessionAttentionMark } from '../layout/SessionAttentionMark'
import { GitPrStatusIcon } from '../layout/SidebarGitPrPopover'
import { getSessionWorktreeName, isWorktreeSession } from '../layout/sidebarTaskGroups'
import type { MobileSessionGroup, MobileSessionGroupId } from './mobileSessionGroups'

const GROUP_LABEL_KEYS: Record<MobileSessionGroupId, TranslationKey> = {
  attention: 'mobile.group.attention',
  pinned: 'sidebar.taskGroup.pinned',
  running: 'sidebar.taskGroup.running',
  today: 'sidebar.taskGroup.today',
  yesterday: 'sidebar.taskGroup.yesterday',
  last7Days: 'sidebar.taskGroup.last7Days',
  last30Days: 'sidebar.taskGroup.last30Days',
  earlier: 'sidebar.taskGroup.earlier',
}

const EMPTY_PINNED_IDS: ReadonlySet<string> = new Set()

type Props = {
  groups: MobileSessionGroup[]
  runningIds: ReadonlySet<string>
  attentionIds: ReadonlySet<string>
  pinnedIds?: ReadonlySet<string>
  gitPrStatuses?: Record<string, SessionGitPrStatus>
  /** Surface ground the list sits on so sticky group headers blend cleanly. */
  surface?: 'home' | 'pane'
  /** Highlighted row, for the tablet pane where the open session sits beside the list. */
  selectedSessionId?: string | null
  workspaceLabelFor: (session: SessionListItem) => string
  onOpen: (session: SessionListItem) => void
  onTogglePin?: (sessionId: string) => void
  onSessionDeleted?: (sessionId: string) => void
  hasMore?: boolean
  isLoadingMore?: boolean
  loadMoreError?: string | null
  onLoadMore?: () => void
}

/**
 * The phone's session list. Tapping a row opens the session; pressing and
 * holding it opens a sheet with rename and delete, which on the desktop live
 * behind a right click that a phone cannot make.
 */
export function MobileSessionList({
  groups,
  runningIds,
  attentionIds,
  pinnedIds = EMPTY_PINNED_IDS,
  gitPrStatuses,
  surface = 'home',
  selectedSessionId = null,
  workspaceLabelFor,
  onOpen,
  onTogglePin,
  onSessionDeleted,
  hasMore = false,
  isLoadingMore = false,
  loadMoreError = null,
  onLoadMore,
}: Props) {
  const t = useTranslation()
  const [actionSession, setActionSession] = useState<SessionListItem | null>(null)
  const [renaming, setRenaming] = useState<SessionListItem | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [pendingDelete, setPendingDelete] = useState<SessionListItem | null>(null)
  const renameSession = useSessionStore((state) => state.renameSession)
  const deleteSession = useSessionStore((state) => state.deleteSession)
  const addToast = useUIStore((state) => state.addToast)

  const closeActions = useCallback(() => setActionSession(null), [])
  const rowHintId = useId()
  const effectiveGitPrStatuses = useMemo(() => {
    const flatSessions = groups.flatMap((group) => group.sessions)
    return selectSessionGitPrStatusesForFlatList(flatSessions, gitPrStatuses, {
      runningSessionIds: runningIds,
    })
  }, [gitPrStatuses, groups, runningIds])

  const startRename = () => {
    if (!actionSession) return
    setRenameValue(actionSession.title || '')
    setRenaming(actionSession)
    setActionSession(null)
  }

  const submitRename = async (event: FormEvent) => {
    event.preventDefault()
    if (!renaming) return
    const title = renameValue.trim()
    const session = renaming
    setRenaming(null)
    if (!title || title === session.title) return
    try {
      await renameSession(session.id, title)
    } catch {
      addToast({ type: 'error', message: t('mobile.session.renameFailed') })
    }
  }

  const confirmDelete = async () => {
    if (!pendingDelete) return
    const sessionId = pendingDelete.id
    setPendingDelete(null)
    try {
      await deleteSession(sessionId)
    } catch {
      addToast({ type: 'error', message: t('mobile.session.deleteFailed') })
      return
    }
    onSessionDeleted?.(sessionId)
    useChatStore.getState().disconnectSession(sessionId)
    releaseWorkspaceSession(sessionId)
    useTabStore.getState().closeTab(sessionId)
  }

  return (
    <>
      <div data-testid="mobile-session-list" className="flex flex-col pb-3">
        <p id={rowHintId} className="sr-only">{t('mobile.session.actionsHint')}</p>
        {groups.map((group) => (
          <section key={group.id} aria-labelledby={`mobile-session-group-${group.id}`}>
            <h2
              id={`mobile-session-group-${group.id}`}
              className={`sticky top-0 z-[var(--z-raised)] flex items-center gap-1.5 border-b border-[var(--color-border)] px-4 pb-1.5 pt-3 text-[12px] font-medium ${
                surface === 'pane' ? 'bg-[var(--color-surface-sidebar)]' : 'bg-[var(--color-surface)]'
              } ${
                group.id === 'attention'
                  ? 'text-[var(--color-on-warning-container)]'
                  : group.id === 'running'
                    ? 'text-[var(--color-on-info-container)]'
                    : 'text-[var(--color-text-tertiary)]'
              }`}
            >
              {t(GROUP_LABEL_KEYS[group.id])}
              <span className="tabular-nums">· {group.sessions.length}</span>
            </h2>
            <ul className="mx-3 flex flex-col gap-0.5 pt-1">
              {group.sessions.map((session) => (
                <li key={session.id}>
                  <MobileSessionRow
                    session={session}
                    running={runningIds.has(session.id)}
                    waiting={attentionIds.has(session.id)}
                    pinned={group.id === 'pinned' || pinnedIds.has(session.id)}
                    selected={session.id === selectedSessionId}
                    workspaceLabel={workspaceLabelFor(session)}
                    gitPrStatus={effectiveGitPrStatuses[session.id] ?? null}
                    hintId={rowHintId}
                    onOpen={onOpen}
                    onLongPress={setActionSession}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
        {isLoadingMore && (
          <div
            role="status"
            data-testid="mobile-session-list-loading"
            className="flex items-center justify-center gap-1.5 py-3 text-[12px] text-[var(--color-text-tertiary)]"
          >
            <Spinner size={12} />
            <span>{t('common.loading')}</span>
          </div>
        )}
        {!isLoadingMore && loadMoreError && (
          <div
            role="alert"
            data-testid="mobile-session-list-error"
            className="mx-3 mt-1 flex items-center justify-between gap-2 rounded-[var(--radius-control)] px-3 py-2 text-[12px] text-[var(--color-text-secondary)]"
          >
            <span>{t('sidebar.projectHistoryFailed')}</span>
            {onLoadMore ? (
              <Button size="sm" variant="ghost" onClick={onLoadMore}>
                {t('common.retry')}
              </Button>
            ) : null}
          </div>
        )}
        {!isLoadingMore && !loadMoreError && hasMore && onLoadMore && (
          <div className="mx-3 mt-1 flex justify-center">
            <Button
              type="button"
              variant="ghost"
              size="md"
              data-testid="mobile-session-list-load-more"
              onClick={onLoadMore}
            >
              {t('sidebar.archiveLoadMore')}
            </Button>
          </div>
        )}
      </div>

      <MobileBottomSheet
        open={actionSession !== null}
        onClose={closeActions}
        title={<span className="block truncate">{actionSession?.title || t('session.untitled')}</span>}
        ariaLabel={actionSession?.title || t('session.untitled')}
        closeLabel={t('common.close')}
        testId="mobile-session-actions"
      >
        <div className="flex flex-col p-2" role="menu">
          {onTogglePin && actionSession ? (
            <SheetAction
              icon={pinnedIds.has(actionSession.id)
                ? <PinOff size={18} strokeWidth={1.75} aria-hidden="true" />
                : <Pin size={18} strokeWidth={1.75} aria-hidden="true" />}
              onClick={() => {
                const targetId = actionSession.id
                setActionSession(null)
                onTogglePin(targetId)
              }}
            >
              {t(pinnedIds.has(actionSession.id) ? 'sidebar.unpinSession' : 'sidebar.pinSession')}
            </SheetAction>
          ) : null}
          <SheetAction icon={<PencilLine size={18} strokeWidth={1.75} aria-hidden="true" />} onClick={startRename}>
            {t('common.rename')}
          </SheetAction>
          <SheetAction
            danger
            icon={<Trash2 size={18} strokeWidth={1.75} aria-hidden="true" />}
            onClick={() => {
              setPendingDelete(actionSession)
              setActionSession(null)
            }}
          >
            {t('common.delete')}
          </SheetAction>
        </div>
      </MobileBottomSheet>

      <MobileBottomSheet
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        title={t('mobile.session.renameTitle')}
        closeLabel={t('common.close')}
        testId="mobile-session-rename"
      >
        <form className="flex flex-col gap-3 p-4" onSubmit={submitRename}>
          <Input
            label={t('mobile.session.renameLabel')}
            size="xl"
            value={renameValue}
            autoFocus
            onChange={(event) => setRenameValue(event.target.value)}
          />
          <div className="grid grid-cols-2 gap-2">
            <Button type="button" variant="secondary" size="lg" block onClick={() => setRenaming(null)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" variant="primary" size="lg" block disabled={!renameValue.trim()}>
              {t('common.save')}
            </Button>
          </div>
        </form>
      </MobileBottomSheet>

      <ConfirmDialog
        open={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        onConfirm={confirmDelete}
        title={t('common.delete')}
        body={pendingDelete ? t('sidebar.confirmDelete') : ''}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        confirmVariant="danger"
      />
    </>
  )
}

function MobileSessionRow({
  session,
  running,
  waiting,
  pinned = false,
  selected,
  workspaceLabel,
  gitPrStatus = null,
  hintId,
  onOpen,
  onLongPress,
}: {
  session: SessionListItem
  running: boolean
  waiting: boolean
  pinned?: boolean
  selected: boolean
  workspaceLabel: string
  gitPrStatus?: SessionGitPrStatus | null
  hintId: string
  onOpen: (session: SessionListItem) => void
  onLongPress: (session: SessionListItem) => void
}) {
  const t = useTranslation()
  const longPress = useLongPress({ onLongPress: () => onLongPress(session) })
  const relativeTime = formatRelativeTime(session.modifiedAt, t)
  const title = session.title || t('session.untitled')
  const isWorktree = isWorktreeSession(session)
  const worktreeName = isWorktree ? getSessionWorktreeName(session) : null
  const gitPrPresentation = gitPrStatus
    ? formatGitPrPillPresentation(gitPrStatus, t, { isWorktree })
    : null

  return (
    <button
      type="button"
      data-mobile-session-id={session.id}
      aria-current={selected ? 'true' : undefined}
      aria-describedby={hintId}
      onClick={() => onOpen(session)}
      {...longPress}
      className={`v6c-pressable flex min-h-[56px] w-full select-none items-center gap-3 rounded-[var(--radius-control)] px-3 py-2 text-left transition-[background-color,box-shadow] duration-150 ease-out [-webkit-touch-callout:none] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)] ${
        selected
          ? 'v6c-raised'
          : 'hover:bg-[var(--color-surface-hover)] active:bg-[var(--color-surface-hover)]'
      }`}
    >
      {(waiting || running) && (
        <span className="flex h-5 w-5 shrink-0 items-center justify-center">
          {waiting ? (
            <SessionAttentionMark label={t('mobile.session.waiting')} />
          ) : (
            <span role="img" aria-label={t('mobile.session.running')} className="inline-flex text-[var(--color-info)]">
              <Spinner size={14} />
            </span>
          )}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[14px] font-medium leading-5 text-[var(--color-text-primary)]">{title}</span>
        <span className="truncate text-[12px] leading-4 text-[var(--color-text-tertiary)]">
          {[workspaceLabel, relativeTime].filter(Boolean).join(' · ')}
        </span>
        {(isWorktree || (gitPrPresentation && gitPrStatus)) ? (
          <span className="mt-0.5 inline-flex min-w-0 max-w-full items-center gap-1.5">
            {isWorktree ? (
              <span
                data-testid="mobile-worktree-badge"
                className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-xs)] border border-[var(--color-border)] bg-[var(--color-surface-container-high)] px-1.5 py-0.5 text-[11px] font-medium leading-none text-[var(--color-text-secondary)]"
              >
                <GitFork size={11} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                <span>{t('sidebar.worktree')}</span>
              </span>
            ) : null}
            {gitPrPresentation && gitPrStatus ? (
              <span
                data-testid="mobile-git-pr-pill"
                data-git-pr-state={gitPrStatus.state}
                className="inline-flex min-w-0 max-w-full items-center gap-1.5"
              >
                <span
                  className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-xs)] px-1.5 py-0.5 text-[11px] leading-none ${GIT_PR_PILL_TONE_CLASSES[gitPrPresentation.tone]}`}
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
                    data-testid="mobile-git-pr-secondary"
                    className={`shrink-0 whitespace-nowrap text-[11px] leading-none tabular-nums ${GIT_PR_SECONDARY_TEXT_CLASSES[gitPrPresentation.secondaryTone]}`}
                  >
                    {gitPrPresentation.secondaryText}
                  </span>
                ) : null}
              </span>
            ) : isWorktree && worktreeName ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-[var(--radius-xs)] border border-[var(--color-border)] bg-[var(--color-surface-container)] px-1.5 py-0.5 font-mono text-[11px] font-normal leading-none text-[var(--color-text-secondary)]">
                <GitBranch size={11} strokeWidth={1.75} className="shrink-0" aria-hidden="true" />
                <span className="truncate">{worktreeName}</span>
              </span>
            ) : null}
          </span>
        ) : null}
      </span>
      {pinned ? (
        <span
          data-testid="mobile-pinned-badge"
          title={t('sidebar.pinnedSessions')}
          className="inline-flex shrink-0 items-center text-[var(--color-text-tertiary)]"
        >
          <Pin size={13} strokeWidth={1.75} aria-hidden="true" />
        </span>
      ) : null}
      <SessionScheduleMark sessionId={session.id} />
      <ChevronRight size={16} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
    </button>
  )
}

function SheetAction({
  icon,
  danger = false,
  onClick,
  children,
}: {
  icon: ReactNode
  danger?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={`v6c-pressable flex min-h-12 items-center gap-3 rounded-[var(--radius-control)] px-3 text-left text-[15px] transition-colors hover:bg-[var(--color-surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] active:bg-[var(--color-surface-hover)] ${
        danger ? 'text-[var(--color-error)]' : 'text-[var(--color-text-primary)]'
      }`}
    >
      {icon}
      {children}
    </button>
  )
}
