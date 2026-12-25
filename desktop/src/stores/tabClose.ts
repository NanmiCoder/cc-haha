import { ApiError } from '../api/client'
import { t } from '../i18n'
import { useUIStore } from './uiStore'
import { sessionsApi } from '../api/sessions'
import { hasRunningBackgroundTasks, listRunningBackgroundTasks } from '../lib/backgroundTasks'
import { hasUnsentComposerDraft } from '../lib/composerDraft'
import { getLiveSessionActivitySnapshot } from '../hooks/useLiveSessionActivity'
import { isPlaceholderSessionTitle } from '../lib/sessionTitle'
import { isTeamRunning } from '../lib/teamRunning'
import { releaseWorkspaceSession } from '../lib/workspace/releaseSession'
import { useChatStore } from './chatStore'
import { hasForegroundWork } from './hiddenSessionRelease'
import { useSessionStore } from './sessionStore'
import { useTeamPlanStore } from './teamPlanStore'
import { useTeamRuntimeControlStore } from './teamRuntimeControlStore'
import { useTeamStore } from './teamStore'
import {
  CONNECTORS_TAB_ID,
  MARKET_TAB_ID,
  SCHEDULED_TAB_ID,
  SETTINGS_TAB_ID,
  SUBAGENT_TAB_PREFIX,
  TEAM_MEMBER_TAB_PREFIX,
  TEAM_TAB_PREFIX,
  TERMINAL_TAB_PREFIX,
  WORKBENCH_TAB_PREFIX,
  useTabStore,
  type Tab,
} from './tabStore'

// A reopen must wait for deletion to settle, so it cannot reconnect to a
// placeholder that is about to disappear. Failed deletions remain reopenable.
const pendingEmptySessionDeletions = new Map<string, Promise<boolean>>()
// Lead sessions whose own tab was closed via "Stop & Close" while a companion
// tab (workbench, member, subagent) kept the shared socket alive. Once the last
// companion tab closes too — before the server confirms the stop — finish
// clearing cached team state and disconnecting. Automatically untracked as soon
// as the stop settles, the team resumes/restarts, the lead reopens, or stores
// reset on server switch (#2111).
const stoppedReferencedLeadSessions = new Map<string, () => void>()

function untrackStoppedReferencedLead(leadId: string): boolean {
  const dispose = stoppedReferencedLeadSessions.get(leadId)
  if (!dispose) return false
  stoppedReferencedLeadSessions.delete(leadId)
  dispose()
  return true
}

const EMPTY_CLOSING_IDS: ReadonlySet<string> = new Set()

function hasPendingMemberResumeSend(leadId: string): boolean {
  return (useTeamStore.getState().pendingMemberResumeSendsBySession[leadId] ?? 0) > 0
}

function finishStoppedReferencedLead(leadId: string): void {
  if (hasPendingMemberResumeSend(leadId)) return
  if (!untrackStoppedReferencedLead(leadId)) return
  useTeamPlanStore.getState().clearSession?.(leadId)
  useTeamStore.getState().clearSessionState?.(leadId)
  useChatStore.getState().disconnectSession(leadId)
}

function trackStoppedReferencedLead(leadId: string): void {
  untrackStoppedReferencedLead(leadId)
  const initialTeamState = useTeamStore.getState()
  const initialTeamName = initialTeamState.teamNameBySession[leadId]
    ?? initialTeamState.workbenchesBySession[leadId]?.teamName
  const initialStartedAt = initialTeamState.activeTeamStartedAtBySession[leadId]
  const initialResumeRevision = initialTeamState.memberResumeRevisionBySession[leadId] ?? 0
  const isCurrentlyRunning = () => isTeamRunning(
    useTeamPlanStore.getState().bySession[leadId]?.plan,
    useTeamStore.getState().workbenchesBySession[leadId]?.snapshots.at(-1),
  )
  if (!isCurrentlyRunning()) return

  const untrack = () => {
    untrackStoppedReferencedLead(leadId)
  }
  const unsubTabs = useTabStore.subscribe?.((state) => {
    if (state.tabs.some((tab) => tab.sessionId === leadId)) {
      untrack()
      return
    }
    const stillReferenced = state.tabs.some((candidate) => (
      candidate.sessionId === leadId ||
      candidate.sourceSessionId === leadId ||
      candidate.teamLeadSessionId === leadId ||
      candidate.workbenchSessionId === leadId
    ))
    // Covers both TabBar closes and direct `closeTab` paths such as
    // `returnFromTeamWorkbench` / `returnFromSubagent`.
    if (!stillReferenced) finishStoppedReferencedLead(leadId)
  })
  const unsubTeams = useTeamStore.subscribe?.((state) => {
    const nextTeamName = state.teamNameBySession[leadId]
      ?? state.workbenchesBySession[leadId]?.teamName
    const nextStartedAt = state.activeTeamStartedAtBySession[leadId]
    const switchedTeam = Boolean(
      (initialTeamName && nextTeamName && nextTeamName !== initialTeamName) ||
      (initialStartedAt !== undefined && nextStartedAt !== undefined && nextStartedAt > initialStartedAt),
    )
    const resumedByMemberMessage =
      (state.memberResumeRevisionBySession[leadId] ?? 0) !== initialResumeRevision
    if (switchedTeam || resumedByMemberMessage || !isCurrentlyRunning()) {
      untrack()
      return
    }
    if (
      (state.pendingMemberResumeSendsBySession[leadId] ?? 0) === 0 &&
      !hasRemainingTabReferencingSession(leadId, EMPTY_CLOSING_IDS)
    ) {
      finishStoppedReferencedLead(leadId)
    }
  })
  const unsubPlans = useTeamPlanStore.subscribe?.(() => {
    if (!isCurrentlyRunning()) untrack()
  })
  const unsubRuntime = useTeamRuntimeControlStore.subscribe?.((state) => {
    for (const [key, entry] of Object.entries(state.byTeam)) {
      if (entry?.operation !== 'resume') continue
      try {
        const parsed = JSON.parse(key) as unknown
        if (Array.isArray(parsed) && parsed[1] === leadId) {
          untrack()
          return
        }
      } catch {
        // Ignore malformed keys.
      }
    }
  })
  stoppedReferencedLeadSessions.set(leadId, () => {
    unsubTabs?.()
    unsubTeams?.()
    unsubPlans?.()
    unsubRuntime?.()
  })
}

export function isSessionTabId(tabId: string | null) {
  if (!tabId) return false
  return tabId !== SETTINGS_TAB_ID &&
    tabId !== SCHEDULED_TAB_ID &&
    tabId !== MARKET_TAB_ID &&
    tabId !== CONNECTORS_TAB_ID &&
    !tabId.startsWith(TERMINAL_TAB_PREFIX) &&
    !tabId.startsWith(WORKBENCH_TAB_PREFIX) &&
    !tabId.startsWith(SUBAGENT_TAB_PREFIX) &&
    !tabId.startsWith(TEAM_TAB_PREFIX) &&
    !tabId.startsWith(TEAM_MEMBER_TAB_PREFIX)
}

export function isSessionTab(tab: Tab | null | undefined) {
  if (!tab) return false
  const tabType = (tab as Partial<Tab>).type
  if (tabType === 'session') return true
  if (tabType) return false
  return isSessionTabId(tab.sessionId)
}

/** Chat tabs whose turn, background tasks or Agent Team are still going. */
export function getRunningSessionIds(targetTabs: Tab[]): string[] {
  const chatSessions = useChatStore.getState().sessions
  const teamPlans = useTeamPlanStore.getState().bySession
  const teamWorkbenches = useTeamStore.getState().workbenchesBySession
  const liveActivity = getLiveSessionActivitySnapshot()
  return targetTabs
    .filter((tab) => isSessionTab(tab))
    .filter((tab) => {
      const sessionState = chatSessions[tab.sessionId]
      if (sessionState && (
        sessionState.chatState !== 'idle' ||
        sessionState.isPreparingTurn === true ||
        sessionState.cliRunState === 'running' ||
        hasRunningBackgroundTasks(sessionState.backgroundAgentTasks)
      )) {
        return true
      }
      if (sessionState?.connectionState !== 'connected' && liveActivity.has(tab.sessionId)) {
        return true
      }
      // The lead can be idle while its teammates are mid-turn (#1524).
      return isTeamRunning(teamPlans[tab.sessionId]?.plan, teamWorkbenches[tab.sessionId]?.snapshots.at(-1))
    })
    .map((tab) => tab.sessionId)
}

/**
 * Chat tabs "Close Non-Running" may take away: no turn, queued message,
 * background task, live activity, Agent Team, pending approval, or unsent
 * composer content, and no running dot on the tab itself. Every rule here is
 * one that would otherwise keep the session alive elsewhere in the app, so the
 * command can never stop work it was meant to leave running.
 *
 * Non-chat tabs are deliberately left alone: a terminal or the Settings page is
 * not a conversation.
 */
export function getNonRunningSessionTabs(targetTabs: Tab[]): Tab[] {
  const sessions = useChatStore.getState().sessions
  const runningIds = new Set(getRunningSessionIds(targetTabs))
  return targetTabs.filter((tab) => {
    if (!isSessionTab(tab)) return false
    // The dot on the strip says running, so this action must not disagree.
    if (tab.status === 'running' || runningIds.has(tab.sessionId)) return false
    const session = sessions[tab.sessionId]
    if (!session) return true
    return !hasForegroundWork(session) && !hasUnsentComposerDraft(session.composerDraft)
  })
}

function hasRemainingTabReferencingSession(
  sessionId: string,
  closingIds: ReadonlySet<string>,
): boolean {
  return useTabStore.getState().tabs.some((candidate) => (
    !closingIds.has(candidate.sessionId) && (
      candidate.sessionId === sessionId ||
      candidate.sourceSessionId === sessionId ||
      candidate.teamLeadSessionId === sessionId ||
      candidate.workbenchSessionId === sessionId
    )
  ))
}

/**
 * Everything closing a tab does. A running chat listed in `runningSessionIds`
 * keeps its socket so the work can finish, unless `stopRunning` stops it first.
 * The session itself is never deleted, except an unused "New session".
 */
export function closeTabsWithPolicy(targetTabs: Tab[], runningSessionIds: string[], stopRunning: boolean): void {
  const runningSessionSet = new Set(runningSessionIds)
  const closingIds = new Set(targetTabs.map((tab) => tab.sessionId))
  const companionLeadIds = new Set<string>()
  const leadsToTrackAfterClose: string[] = []

  for (const tab of targetTabs) {
    if (isSessionTab(tab)) {
      const isRunning = runningSessionSet.has(tab.sessionId)
      const stillReferenced = hasRemainingTabReferencingSession(tab.sessionId, closingIds)
      if (isRunning && stopRunning) {
        const chat = useChatStore.getState()
        const runningTasks = listRunningBackgroundTasks(chat.sessions[tab.sessionId]?.backgroundAgentTasks)
        chat.stopGeneration(tab.sessionId)
        // The dialog counts background tasks as the session running, but
        // stopGeneration only reaches the foreground turn and Agent tasks (and
        // marks the latter as stopping, which stopBackgroundTask skips). A shell
        // command would outlive "Stop & Close" and keep the reopened session
        // running. Both must go out before disconnectSession closes the socket.
        for (const task of runningTasks) {
          chat.stopBackgroundTask(tab.sessionId, task.taskId)
        }
        // Only clear cached team state when we are also disconnecting this
        // session's socket below. If a companion team/member/subagent tab stays
        // open, the shared socket stays live so it receives the real post-stop
        // team updates instead of triggering a premature pre-stop refetch (#2111).
        if (!stillReferenced) {
          untrackStoppedReferencedLead(tab.sessionId)
          useTeamPlanStore.getState().clearSession?.(tab.sessionId)
          useTeamStore.getState().clearSessionState?.(tab.sessionId)
        } else {
          leadsToTrackAfterClose.push(tab.sessionId)
        }
      } else {
        untrackStoppedReferencedLead(tab.sessionId)
      }
      if ((!isRunning || stopRunning) && !stillReferenced) {
        // Auto-delete only when both server metadata and the loaded transcript
        // confirm this is an empty placeholder. Missing state can mean a timed-out
        // recovery load, so treating it as empty risks deleting a real session.
        const sessionEntry = useSessionStore.getState().sessions.find((s) => s.id === tab.sessionId)
        const chatEntry = useChatStore.getState().sessions[tab.sessionId]
        if (
          sessionEntry?.messageCount === 0 &&
          isPlaceholderSessionTitle(sessionEntry.title) &&
          !useSessionStore.getState().pinnedSessionIds.includes(tab.sessionId) &&
          chatEntry?.historyStatus === 'ready' &&
          chatEntry.messages.length === 0
        ) {
          if (!pendingEmptySessionDeletions.has(tab.sessionId)) {
            const deletion = useSessionStore.getState().deleteSession(tab.sessionId)
              .then(() => true)
              .catch((error: unknown) => {
                console.error('[tabs] Empty session deletion failed:', error)
                useUIStore.getState().addToast({ type: 'error', message: t('tabs.emptySessionDeleteFailed') })
                return false
              })
              .finally(() => { pendingEmptySessionDeletions.delete(tab.sessionId) })
            pendingEmptySessionDeletions.set(tab.sessionId, deletion)
          }
        }
        useChatStore.getState().disconnectSession(tab.sessionId)
      }
      releaseWorkspaceSession(tab.sessionId)
    } else {
      for (const refId of [tab.sourceSessionId, tab.teamLeadSessionId, tab.workbenchSessionId]) {
        if (refId) companionLeadIds.add(refId)
      }
    }
    useTabStore.getState().closeTab(tab.sessionId)
  }

  for (const leadId of companionLeadIds) {
    if (closingIds.has(leadId)) continue
    const openTabs = useTabStore.getState().tabs
    if (openTabs.some((candidate) => candidate.sessionId === leadId)) {
      untrackStoppedReferencedLead(leadId)
      continue
    }
    if (!hasRemainingTabReferencingSession(leadId, closingIds)) {
      finishStoppedReferencedLead(leadId)
    }
  }

  for (const leadId of leadsToTrackAfterClose) {
    trackStoppedReferencedLead(leadId)
  }
}

/**
 * Brings back the most recently closed chat tab that still has a session.
 * Entries whose session was deleted since are dropped on the way.
 */
export async function reopenClosedSessionTab(): Promise<boolean> {
  for (;;) {
    const closed = useTabStore.getState().takeClosedSessionTab()
    if (!closed) return false
    const deletion = pendingEmptySessionDeletions.get(closed.sessionId)
    if (deletion && await deletion) continue
    if (useTabStore.getState().tabs.some((tab) => tab.sessionId === closed.sessionId)) continue

    let session = useSessionStore.getState().sessions.find((s) => s.id === closed.sessionId)
    if (!session) {
      try {
        session = await sessionsApi.getSummary(closed.sessionId)
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) continue
        // Unreachable server: keep the entry for the next try.
        useTabStore.getState().rememberClosedSessionTab(closed)
        return false
      }
    }
    untrackStoppedReferencedLead(session.id)
    useSessionStore.getState().openHistoricalSession(session)
    useChatStore.getState().connectToSession(session.id)
    return true
  }
}
