import type { StoreApi } from 'zustand'
import { wsManager } from '../api/websocket'
import { hasRunningBackgroundTasks } from '../lib/backgroundTasks'
import { isSideChatSession } from '../lib/sideChatSessions'
import {
  areTeamMembersAllStopped,
  isAntigravitySwarmTeamName,
  isTeamPlanTerminal,
  isTeamRunning,
} from '../lib/teamRunning'
import { useCustomThemeStore } from './customThemeStore'
import { useTabStore, type Tab } from './tabStore'
import { useTeamPlanStore } from './teamPlanStore'
import { useTeamStore } from './teamStore'
import { isRecoveringSessionCompletion, type PerSessionState } from './chatStore'

type HiddenSessionChatState = {
  sessions: Record<string, PerSessionState>
  disconnectSession: (sessionId: string, options?: { keepTranscript?: boolean }) => void
}

/**
 * Which sessions a client shows. On the desktop every open tab stays live,
 * active or not. The phone and tablet shells show one page at a time: the
 * rest of their tabs are only a way back, and keep their transcript cached.
 */
export type SessionDisplayScope = 'open-tabs' | 'active-tab'

/** Chat, team, member, subagent and legacy workbench tabs all read their session's socket. */
function tabReferences(tab: Tab): Array<string | undefined> {
  return [tab.sessionId, tab.sourceSessionId, tab.teamLeadSessionId, tab.workbenchSessionId]
}

function shownTabs(scope: SessionDisplayScope): Tab[] {
  const { tabs, activeTabId } = useTabStore.getState()
  if (scope === 'open-tabs') return tabs
  return tabs.filter((tab) => tab.sessionId === activeTabId)
}

function isActiveEphemeralSideSession(sessionId: string): boolean {
  if (!isSideChatSession(sessionId)) return false
  if (sessionId.startsWith('side-theme-')) {
    const themeStore = useCustomThemeStore.getState()
    return themeStore.studioOpen && themeStore.diySessionId === sessionId
  }
  return true
}

function isShown(sessionId: string, scope: SessionDisplayScope): boolean {
  return shownTabs(scope).some((tab) => tabReferences(tab).includes(sessionId))
}

/** The turn is still running, or it is the user's move (a prompt or question). */
export function hasForegroundWork(session: PerSessionState): boolean {
  return session.chatState !== 'idle' ||
    session.isPreparingTurn === true ||
    (session.queuedUserMessages?.length ?? 0) > 0 ||
    session.pendingPermission != null ||
    Object.keys(session.pendingPermissions ?? {}).length > 0 ||
    session.pendingComputerUsePermission != null ||
    Object.keys(session.pendingComputerUsePermissions ?? {}).length > 0
}

/**
 * The CLI reports `running` until its background tasks and the replies their
 * notifications trigger are all done. Before this connection has seen a run
 * state, a background task the session still shows is the best evidence left.
 */
export function isCliStillWorking(session: PerSessionState): boolean {
  if (session.cliRunState) return session.cliRunState === 'running'
  return hasRunningBackgroundTasks(session.backgroundAgentTasks)
}

/**
 * Whether a terminal plan applies to the currently active team rather than an
 * older team/incarnation or a child member-addition plan (`parentPlanId`) whose
 * cancellation/failure leaves the parent team running.
 */
function planTerminatesActiveTeam(
  plan: { state: string; teamName?: string; incarnationId?: string; parentPlanId?: string } | null | undefined,
  activeTeamName: string,
  activeIncarnationId: string | undefined,
): boolean {
  if (!isTeamPlanTerminal(plan) || !plan || plan.parentPlanId) return false
  if (plan.teamName && plan.teamName !== activeTeamName) return false
  if (plan.incarnationId && activeIncarnationId && plan.incarnationId !== activeIncarnationId) {
    return false
  }
  return true
}

/**
 * Whether a hidden session still needs its lead socket for team coordination.
 * Stopped/completed teams and idle Antigravity Swarms keep their team name on
 * disk (and in `teamNameBySession`), so checking `teamNameBySession` blindly
 * would hold the socket open forever once work is paused or finished.
 */
function hasActiveHiddenTeam(sessionId: string): boolean {
  const teamState = useTeamStore.getState()
  const plan = useTeamPlanStore.getState().bySession[sessionId]?.plan
  const latest = teamState.workbenchesBySession[sessionId]?.snapshots.at(-1)
  if (isTeamRunning(plan, latest)) return true
  const activeTeamName = teamState.teamNameBySession[sessionId]
  if (!activeTeamName) return false
  const activeIncarnationId = (
    latest && latest.team.name === activeTeamName ? latest.team.incarnationId : undefined
  )
    ?? teamState.teams.find((entry) => entry.name === activeTeamName)?.incarnationId
    ?? (teamState.activeTeam?.name === activeTeamName ? teamState.activeTeam.incarnationId : undefined)
  const terminatedByPlan = planTerminatesActiveTeam(plan, activeTeamName, activeIncarnationId)
  if (!latest || latest.team.name !== activeTeamName) return !terminatedByPlan
  if (latest.deletedAt) return false
  if (isAntigravitySwarmTeamName(latest.team.name)) return false
  if (terminatedByPlan) return false
  return !areTeamMembersAllStopped(latest.team)
}

/**
 * A session's socket is what keeps its CLI — and the MCP servers and shells
 * under it — alive: the server reclaims a runtime only after the last client
 * socket of that session closes. "Keep running" on a tab close keeps the
 * socket so the work can finish and still notify, and the phone keeps a
 * socket for every session it has opened, so nothing released them and each
 * held its runtime until the page or the app went away (#1485).
 *
 * Release a session's socket once nothing on screen reads it and the work it
 * was kept for is done. Kept: a pending prompt (the user's move; its
 * notification or the waiting list brings them back), a CLI still running
 * background work, and a team lead, whose socket carries every member's
 * approvals and team events. Side chats are shown by their parent's workspace
 * and released with it. A session that still has a tab keeps its transcript.
 */
export function installHiddenSessionRelease(
  chatStore: Pick<StoreApi<HiddenSessionChatState>, 'getState' | 'subscribe'>,
  { scope = 'open-tabs' }: { scope?: SessionDisplayScope } = {},
): () => void {
  let installed = true
  const scheduled = new Set<string>()

  const releaseIfDone = (sessionId: string) => {
    const { sessions, disconnectSession } = chatStore.getState()
    const session = sessions[sessionId]
    if (
      !session ||
      isShown(sessionId, scope) ||
      isActiveEphemeralSideSession(sessionId) ||
      !wsManager.getConnectedSessionIds().includes(sessionId) ||
      hasForegroundWork(session) ||
      isRecoveringSessionCompletion(sessionId) ||
      isCliStillWorking(session) ||
      hasActiveHiddenTeam(sessionId)
    ) return
    if (sessionId.startsWith('side-theme-')) {
      void useCustomThemeStore.getState().disposeDiySession()
      return
    }
    const stillOpen = isShown(sessionId, 'open-tabs')
    disconnectSession(sessionId, stillOpen ? { keepTranscript: true } : undefined)
  }

  const schedule = (sessionId: string | undefined) => {
    if (!sessionId || scheduled.has(sessionId)) return
    scheduled.add(sessionId)
    // Decide after the current update: the same task may reopen the tab or send
    // a queued message right after the session first looks done.
    queueMicrotask(() => {
      scheduled.delete(sessionId)
      if (installed) releaseIfDone(sessionId)
    })
  }

  // Runs on every chat update, streaming deltas included: compare in place.
  const unsubscribeChat = chatStore.subscribe((state, previous) => {
    if (state.sessions === previous.sessions) return
    for (const sessionId in state.sessions) {
      if (state.sessions[sessionId] !== previous.sessions[sessionId] && !isShown(sessionId, scope)) schedule(sessionId)
    }
  })
  const unsubscribeTabs = useTabStore.subscribe((state, previous) => {
    if (state.tabs === previous.tabs && state.activeTabId === previous.activeTabId) return
    for (const tab of previous.tabs) {
      for (const sessionId of tabReferences(tab)) {
        if (sessionId && !isShown(sessionId, scope)) schedule(sessionId)
      }
    }
  })
  const unsubscribeTeams = useTeamStore.subscribe((state, previous) => {
    if (
      state.teamNameBySession === previous.teamNameBySession &&
      state.workbenchesBySession === previous.workbenchesBySession
    ) return
    for (const sessionId in previous.teamNameBySession) {
      if (!state.teamNameBySession[sessionId] && !isShown(sessionId, scope)) schedule(sessionId)
    }
    if (state.workbenchesBySession !== previous.workbenchesBySession) {
      const workbenchSessionIds = new Set([
        ...Object.keys(previous.workbenchesBySession),
        ...Object.keys(state.workbenchesBySession),
      ])
      for (const sessionId of workbenchSessionIds) {
        if (
          state.workbenchesBySession[sessionId] !== previous.workbenchesBySession[sessionId] &&
          !isShown(sessionId, scope)
        ) {
          schedule(sessionId)
        }
      }
    }
  })
  const unsubscribeTeamPlans = useTeamPlanStore.subscribe((state, previous) => {
    if (state.bySession === previous.bySession) return
    const sessionIds = new Set([...Object.keys(previous.bySession), ...Object.keys(state.bySession)])
    for (const sessionId of sessionIds) {
      if (state.bySession[sessionId] !== previous.bySession[sessionId] && !isShown(sessionId, scope)) {
        schedule(sessionId)
      }
    }
  })
  // Sessions already off screen when this starts, e.g. after the window
  // narrowed into the phone layout.
  for (const sessionId in chatStore.getState().sessions) {
    if (!isShown(sessionId, scope)) schedule(sessionId)
  }

  return () => {
    installed = false
    unsubscribeChat()
    unsubscribeTabs()
    unsubscribeTeams()
    unsubscribeTeamPlans()
  }
}
