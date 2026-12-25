import { beforeEach, describe, expect, it, vi } from 'vitest'

const sessionsApiMock = vi.hoisted(() => ({
  delete: vi.fn(() => Promise.resolve()),
  batchDelete: vi.fn(async (ids: string[]) => ({ successes: ids, failures: [] })),
  list: vi.fn(async () => ({ sessions: [] })),
  getSummary: vi.fn(),
}))
const teamsApiMock = vi.hoisted(() => ({
  sendMemberMessage: vi.fn(async () => ({ ok: true })),
  getMemberTranscript: vi.fn(async () => ({ messages: [] })),
}))
vi.mock('../api/sessions', () => ({ sessionsApi: sessionsApiMock }))
vi.mock('../api/teams', () => ({ teamsApi: teamsApiMock }))

import { ApiError } from '../api/client'
import { createDefaultSessionState, useChatStore } from './chatStore'
import { useSessionStore } from './sessionStore'
import { closeTabsWithPolicy, getNonRunningSessionTabs, getRunningSessionIds, reopenClosedSessionTab } from './tabClose'
import { useTabStore, type Tab } from './tabStore'
import { useTeamPlanStore } from './teamPlanStore'
import { memberSessionId, teamIdentityKey, useTeamStore } from './teamStore'
import { useUIStore } from './uiStore'

const initialSessionState = useSessionStore.getState()
const connectToSession = vi.fn()

function summary(id: string, title = id) {
  return {
    id,
    title,
    createdAt: '2026-10-01T00:00:00.000Z',
    modifiedAt: '2026-10-02T00:00:00.000Z',
    messageCount: 4,
    projectPath: '-workspace-repo',
    workDir: '/workspace/repo',
    workDirExists: true,
  }
}

beforeEach(() => {
  sessionsApiMock.delete.mockReset().mockResolvedValue(undefined)
  useUIStore.setState({ toasts: [] })
  sessionsApiMock.getSummary.mockReset()
  connectToSession.mockReset()
  useTabStore.setState({ tabs: [], activeTabId: null, closedSessionTabs: [] })
  useSessionStore.getState().setPinnedSessionIds([])
  useSessionStore.setState({ ...initialSessionState, sessions: [], pinnedSessionIds: [], historicalSessionIds: new Set() })
  useChatStore.setState({ sessions: {}, connectToSession, disconnectSession: vi.fn() } as never)
  useTeamPlanStore.getState().reset()
  useTeamStore.getState().clearTeam()
})

describe('reopening a closed chat tab', () => {
  it('opens the most recently closed chat and connects to it', async () => {
    useSessionStore.setState({ sessions: [summary('a'), summary('b', 'Session B')] as never })
    useTabStore.setState({ closedSessionTabs: [{ sessionId: 'a', title: 'A' }, { sessionId: 'b', title: 'B' }] })

    await expect(reopenClosedSessionTab()).resolves.toBe(true)

    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(['b'])
    expect(useTabStore.getState().tabs[0]?.title).toBe('Session B')
    expect(useTabStore.getState().activeTabId).toBe('b')
    expect(connectToSession).toHaveBeenCalledWith('b')
    expect(useTabStore.getState().closedSessionTabs).toEqual([{ sessionId: 'a', title: 'A' }])
  })

  it('looks up a chat that is not in the loaded list, and skips one deleted since', async () => {
    useTabStore.setState({ closedSessionTabs: [{ sessionId: 'old', title: 'Old' }, { sessionId: 'deleted', title: 'Gone' }] })
    sessionsApiMock.getSummary.mockImplementation(async (id: string) => {
      if (id === 'deleted') throw new ApiError(404, 'Session not found')
      return summary(id, 'Old session')
    })

    await expect(reopenClosedSessionTab()).resolves.toBe(true)

    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(['old'])
    expect(useTabStore.getState().closedSessionTabs).toEqual([])
  })

  it('skips a chat whose tab is already open again', async () => {
    useSessionStore.setState({ sessions: [summary('a'), summary('b')] as never })
    useTabStore.getState().openTab('b', 'B')
    useTabStore.setState({ closedSessionTabs: [{ sessionId: 'a', title: 'A' }, { sessionId: 'b', title: 'B' }] })

    await reopenClosedSessionTab()

    expect(useTabStore.getState().tabs.map((tab) => tab.sessionId)).toEqual(['b', 'a'])
  })

  it('keeps the entry when the server cannot be reached', async () => {
    useTabStore.setState({ closedSessionTabs: [{ sessionId: 'a', title: 'A' }] })
    sessionsApiMock.getSummary.mockRejectedValue(new Error('offline'))

    await expect(reopenClosedSessionTab()).resolves.toBe(false)

    expect(useTabStore.getState().tabs).toEqual([])
    expect(useTabStore.getState().closedSessionTabs).toEqual([{ sessionId: 'a', title: 'A' }])
  })

  it('does nothing when no chat tab was closed', async () => {
    await expect(reopenClosedSessionTab()).resolves.toBe(false)
    expect(connectToSession).not.toHaveBeenCalled()
  })
})

describe('deleted sessions are not offered back', () => {
  const closedIds = () => useTabStore.getState().closedSessionTabs.map((tab) => tab.sessionId)

  it('keeps a failed empty-session deletion reopenable and reports the failure', async () => {
    const id = 'failed-placeholder'
    useSessionStore.setState({ sessions: [{ ...summary(id, 'New Session'), messageCount: 0 }] as never })
    useTabStore.getState().openTab(id, 'New Session')
    useChatStore.setState({ sessions: { [id]: { ...createDefaultSessionState(), historyStatus: 'ready' } } } as never)
    sessionsApiMock.delete.mockRejectedValueOnce(new Error('offline'))

    closeTabsWithPolicy(useTabStore.getState().tabs, [], false)

    await vi.waitFor(() => expect(useUIStore.getState().toasts).toHaveLength(1))
    expect(closedIds()).toEqual([id])
    await expect(reopenClosedSessionTab()).resolves.toBe(true)
    expect(useTabStore.getState().activeTabId).toBe(id)
  })

  it.each([true, false])('waits for pending placeholder deletion before reopening (success=%s)', async (success) => {
    const id = `pending-placeholder-${success}`
    useSessionStore.setState({ sessions: [{ ...summary(id, 'New Session'), messageCount: 0 }] as never })
    useTabStore.getState().openTab(id, 'New Session')
    useChatStore.setState({ sessions: { [id]: { ...createDefaultSessionState(), historyStatus: 'ready' } } } as never)
    let finish!: () => void
    sessionsApiMock.delete.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finish = () => success ? resolve() : reject(new Error('offline'))
    }))
    closeTabsWithPolicy(useTabStore.getState().tabs, [], false)
    const reopening = reopenClosedSessionTab()
    expect(connectToSession).not.toHaveBeenCalled()
    finish()
    await expect(reopening).resolves.toBe(!success)
    expect(useTabStore.getState().activeTabId).toBe(success ? null : id)
  })

  it('drops a closed tab once its session is deleted from the sidebar', async () => {
    useSessionStore.setState({ sessions: [summary('del-closed-first'), summary('del-kept')] as never })
    useTabStore.getState().openTab('del-closed-first', 'A')
    useTabStore.getState().openTab('del-kept', 'B')
    useTabStore.getState().closeTab('del-closed-first')
    useTabStore.getState().closeTab('del-kept')

    await useSessionStore.getState().deleteSession('del-closed-first')

    expect(closedIds()).toEqual(['del-kept'])
  })

  it('does not remember a tab the delete flow closes after deleting its session', async () => {
    // The sidebar, batch delete and the phone list all delete first, then close the tab.
    useSessionStore.setState({ sessions: [summary('del-open-1'), summary('del-open-2'), summary('del-open-3')] as never })
    for (const id of ['del-open-1', 'del-open-2', 'del-open-3']) useTabStore.getState().openTab(id, id)

    await useSessionStore.getState().deleteSession('del-open-1')
    useTabStore.getState().closeTab('del-open-1')
    const result = await useSessionStore.getState().deleteSessions(['del-open-2', 'del-open-3'])
    for (const id of result.successes) useTabStore.getState().closeTab(id)

    expect(closedIds()).toEqual([])
    expect(useTabStore.getState().tabs).toEqual([])
  })

  it('does not offer back an unused "New session" deleted when its tab closes', async () => {
    useSessionStore.setState({ sessions: [{ ...summary('del-placeholder', 'New Session'), messageCount: 0 }] as never })
    useTabStore.getState().openTab('del-placeholder', 'New Session')
    useChatStore.setState({
      sessions: { 'del-placeholder': { ...createDefaultSessionState(), historyStatus: 'ready' } },
    } as never)

    closeTabsWithPolicy(useTabStore.getState().tabs, [], false)

    expect(sessionsApiMock.delete).toHaveBeenCalledWith('del-placeholder')
    await vi.waitFor(() => expect(closedIds()).toEqual([]))
  })

  it('does not auto-delete a pinned empty placeholder session when closing its tab', () => {
    const id = 'pinned-empty-placeholder'
    useSessionStore.getState().setPinnedSessionIds([id])
    useSessionStore.setState({ sessions: [{ ...summary(id, 'New Session'), messageCount: 0 }] as never })
    useTabStore.getState().openTab(id, 'New Session')
    useChatStore.setState({ sessions: { [id]: { ...createDefaultSessionState(), historyStatus: 'ready' } } } as never)

    closeTabsWithPolicy(useTabStore.getState().tabs, [], false)

    expect(sessionsApiMock.delete).not.toHaveBeenCalled()
    expect(useSessionStore.getState().pinnedSessionIds).toEqual([id])
    expect(closedIds()).toEqual([id])
  })
})

describe('team running state on tab close (#2111)', () => {
  function seedActiveTeam(sessionId: string) {
    useTabStore.getState().openTab(sessionId, 'Team Lead')
    useChatStore.setState({
      sessions: { [sessionId]: createDefaultSessionState() },
      stopGeneration: vi.fn(),
      disconnectSession: vi.fn(),
    } as never)
    useTeamPlanStore.setState({
      bySession: {
        [sessionId]: {
          plan: { state: 'running', teamName: 'review-team' } as never,
          loading: false,
          busy: false,
          error: null,
          conflict: false,
        },
      },
    })
    useTeamStore.setState({
      teamNameBySession: { [sessionId]: 'review-team' },
      workbenchesBySession: {
        [sessionId]: {
          teamName: 'review-team',
          loading: false,
          error: null,
          snapshots: [{
            version: 'v1',
            generatedAt: '2026-10-18T00:00:00.000Z',
            team: {
              name: 'review-team',
              leadAgentId: 'lead',
              leadSessionId: sessionId,
              createdAt: '2026-10-18T00:00:00.000Z',
              members: [
                { agentId: 'lead', role: 'Lead', status: 'idle', activity: 'idle' },
                { agentId: 'worker', role: 'Worker', status: 'running', activity: 'active' },
              ],
            },
            tasks: [],
            messages: [],
          }],
        },
      },
    } as Partial<ReturnType<typeof useTeamStore.getState>>)
  }

  it('clears cached team state on Stop & Close so closed tabs do not stay stuck running in the sidebar', () => {
    const id = 'team-stop-close'
    seedActiveTeam(id)
    const tabs = useTabStore.getState().tabs
    const runningIds = getRunningSessionIds(tabs)
    expect(runningIds).toEqual([id])

    closeTabsWithPolicy(tabs, runningIds, true)

    expect(useTeamPlanStore.getState().bySession[id]).toBeUndefined()
    expect(useTeamStore.getState().workbenchesBySession[id]).toBeUndefined()
    expect(useTeamStore.getState().teamNameBySession[id]).toBeUndefined()
  })

  it('keeps the shared socket and team cache live on Stop & Close when a companion workbench tab stays open', () => {
    const id = 'team-stop-close-with-workbench'
    seedActiveTeam(id)
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: `__team__${id}`,
          title: 'Agent Teams',
          type: 'team',
          status: 'idle',
          teamLeadSessionId: id,
        },
      ],
    }))
    const leadTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === id)!
    const runningIds = getRunningSessionIds([leadTab])
    expect(runningIds).toEqual([id])

    closeTabsWithPolicy([leadTab], runningIds, true)

    expect(useChatStore.getState().stopGeneration).toHaveBeenCalledWith(id)
    expect(useChatStore.getState().disconnectSession).not.toHaveBeenCalled()
    expect(useTeamPlanStore.getState().bySession[id]?.plan?.state).toBe('running')
    expect(useTeamStore.getState().workbenchesBySession[id]?.teamName).toBe('review-team')

    // Closing the last companion tab before the server's stop poll arrives finishes
    // clearing cached team state and disconnects the hidden lead socket.
    const workbenchTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === `__team__${id}`)!
    closeTabsWithPolicy([workbenchTab], [], false)
    expect(useChatStore.getState().disconnectSession).toHaveBeenCalledWith(id)
    expect(useTeamPlanStore.getState().bySession[id]).toBeUndefined()
    expect(useTeamStore.getState().workbenchesBySession[id]).toBeUndefined()
  })

  it('finishes Stop & Close cleanup when the last companion tab closes via returnFromTeamWorkbench directly', () => {
    const id = 'team-stop-close-return-workbench'
    seedActiveTeam(id)
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: `__team__${id}`,
          title: 'Agent Teams',
          type: 'team',
          status: 'idle',
          teamLeadSessionId: id,
          sourceSessionId: id,
        },
      ],
    }))
    const leadTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === id)!
    closeTabsWithPolicy([leadTab], [id], true)
    expect(useChatStore.getState().disconnectSession).not.toHaveBeenCalled()

    // In-page Back button calls `returnFromTeamWorkbench` -> `closeTab` without going through `closeTabsWithPolicy`.
    useTabStore.getState().returnFromTeamWorkbench(`__team__${id}`)
    expect(useChatStore.getState().disconnectSession).toHaveBeenCalledWith(id)
    expect(useTeamPlanStore.getState().bySession[id]).toBeUndefined()
    expect(useTeamStore.getState().workbenchesBySession[id]).toBeUndefined()
  })

  it('does not disconnect a previously Stop & Closed lead if it was reopened before the companion tab closes', () => {
    const id = 'team-stop-close-then-reopen'
    seedActiveTeam(id)
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: `__team__${id}`,
          title: 'Agent Teams',
          type: 'team',
          status: 'idle',
          teamLeadSessionId: id,
        },
      ],
    }))
    const leadTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === id)!
    closeTabsWithPolicy([leadTab], [id], true)

    // User reopens the lead from the sidebar, then closes it with Keep Running.
    useTabStore.getState().openTab(id, 'Team Lead')
    const reopenedLeadTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === id)!
    closeTabsWithPolicy([reopenedLeadTab], [id], false)

    const workbenchTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === `__team__${id}`)!
    closeTabsWithPolicy([workbenchTab], [], false)
    expect(useChatStore.getState().disconnectSession).not.toHaveBeenCalledWith(id)
    expect(useTeamPlanStore.getState().bySession[id]?.plan?.state).toBe('running')
  })

  it('does not disconnect a team resumed inside an open workbench tab after Stop & Close', () => {
    const id = 'team-stop-close-then-resume'
    seedActiveTeam(id)
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: `__team__${id}`,
          title: 'Agent Teams',
          type: 'team',
          status: 'idle',
          teamLeadSessionId: id,
        },
      ],
    }))
    const leadTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === id)!
    closeTabsWithPolicy([leadTab], [id], true)

    // Server confirms stop (all non-lead members stopped), untracking the pending stop.
    useTeamStore.setState((state) => {
      const current = state.workbenchesBySession[id]!
      const latest = current.snapshots.at(-1)!
      return {
        workbenchesBySession: {
          ...state.workbenchesBySession,
          [id]: {
            ...current,
            snapshots: [{
              ...latest,
              team: {
                ...latest.team,
                members: latest.team.members.map((member) => (
                  member.agentId === 'worker' ? { ...member, status: 'idle', activity: 'stopped' } : member
                )),
              },
            }],
          },
        },
      }
    })
    // User then resumes the team from the workbench tab (worker becomes active again).
    useTeamStore.setState((state) => {
      const current = state.workbenchesBySession[id]!
      const latest = current.snapshots.at(-1)!
      return {
        workbenchesBySession: {
          ...state.workbenchesBySession,
          [id]: {
            ...current,
            snapshots: [{
              ...latest,
              team: {
                ...latest.team,
                members: latest.team.members.map((member) => (
                  member.agentId === 'worker' ? { ...member, status: 'running', activity: 'active' } : member
                )),
              },
            }],
          },
        },
      }
    })

    // Closing the workbench tab must keep the resumed running team alive.
    const workbenchTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === `__team__${id}`)!
    closeTabsWithPolicy([workbenchTab], [], false)
    expect(useChatStore.getState().disconnectSession).not.toHaveBeenCalledWith(id)
    expect(useTeamPlanStore.getState().bySession[id]?.plan?.state).toBe('running')
    expect(useTeamStore.getState().workbenchesBySession[id]?.teamName).toBe('review-team')
  })

  it('does not disconnect a team selectively resumed via sendMessageToMember before the stop poll arrives', async () => {
    const id = 'team-stop-close-then-member-resume'
    seedActiveTeam(id)
    const team = useTeamStore.getState().workbenchesBySession[id]!.snapshots[0]!.team
    const workerTabId = memberSessionId('worker', teamIdentityKey(team))
    useTeamStore.setState({ memberTeamBySession: { [workerTabId]: team } })
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: workerTabId,
          title: 'Worker',
          type: 'team-member',
          status: 'idle',
          teamLeadSessionId: id,
          sourceSessionId: id,
        },
      ],
    }))
    const leadTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === id)!
    closeTabsWithPolicy([leadTab], [id], true)
    expect(useChatStore.getState().disconnectSession).not.toHaveBeenCalled()

    // Before the 3s teamWatcher poll delivers `activity: 'stopped'`, the user sends
    // a follow-up instruction directly to the teammate (selective resume on server).
    await useTeamStore.getState().sendMessageToMember(workerTabId, 'Continue with step 2')

    const memberTab = useTabStore.getState().tabs.find((tab) => tab.sessionId === workerTabId)!
    closeTabsWithPolicy([memberTab], [], false)
    expect(useChatStore.getState().disconnectSession).not.toHaveBeenCalledWith(id)
    expect(useTeamPlanStore.getState().bySession[id]?.plan?.state).toBe('running')
    expect(useTeamStore.getState().workbenchesBySession[id]?.teamName).toBe('review-team')
  })

  it('defers cleanup while a selective member resume is in flight and cleans up if it rejects or was only a Claude slash command', async () => {
    // 1. In-flight resume rejects AFTER the last companion tab already closed -> finishes Stop & Close cleanup.
    const failedId = 'team-stop-close-failed-member-resume'
    seedActiveTeam(failedId)
    const failedTeam = useTeamStore.getState().workbenchesBySession[failedId]!.snapshots[0]!.team
    const failedWorkerTabId = memberSessionId('worker', teamIdentityKey(failedTeam))
    useTeamStore.setState({ memberTeamBySession: { [failedWorkerTabId]: failedTeam } })
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: failedWorkerTabId,
          title: 'Worker',
          type: 'team-member',
          status: 'idle',
          teamLeadSessionId: failedId,
          sourceSessionId: failedId,
        },
      ],
    }))
    closeTabsWithPolicy([useTabStore.getState().tabs.find((tab) => tab.sessionId === failedId)!], [failedId], true)

    let rejectSend!: (error: Error) => void
    teamsApiMock.sendMemberMessage.mockImplementationOnce(() => new Promise((_, reject) => { rejectSend = reject }))
    const pendingSend = useTeamStore.getState().sendMessageToMember(failedWorkerTabId, 'Continue')
    closeTabsWithPolicy([useTabStore.getState().tabs.find((tab) => tab.sessionId === failedWorkerTabId)!], [], false)
    // Deferred while send is still in flight.
    expect(useChatStore.getState().disconnectSession).not.toHaveBeenCalledWith(failedId)

    rejectSend(new Error('503 MAILBOX_UNAVAILABLE'))
    await expect(pendingSend).rejects.toThrow('503 MAILBOX_UNAVAILABLE')
    expect(useChatStore.getState().disconnectSession).toHaveBeenCalledWith(failedId)
    expect(useTeamPlanStore.getState().bySession[failedId]).toBeUndefined()
    expect(useTeamStore.getState().workbenchesBySession[failedId]).toBeUndefined()

    // 2. Claude `/compact` command send does not selectively resume a stopped team -> closing tab cleans up.
    const commandId = 'team-stop-close-command-send'
    seedActiveTeam(commandId)
    const commandTeam = useTeamStore.getState().workbenchesBySession[commandId]!.snapshots[0]!.team
    const commandWorkerTabId = memberSessionId('worker', teamIdentityKey(commandTeam))
    useTeamStore.setState({ memberTeamBySession: { [commandWorkerTabId]: commandTeam } })
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: commandWorkerTabId,
          title: 'Worker',
          type: 'team-member',
          status: 'idle',
          teamLeadSessionId: commandId,
          sourceSessionId: commandId,
        },
      ],
    }))
    closeTabsWithPolicy([useTabStore.getState().tabs.find((tab) => tab.sessionId === commandId)!], [commandId], true)
    await useTeamStore.getState().sendMessageToMember(commandWorkerTabId, '/compact')
    closeTabsWithPolicy([useTabStore.getState().tabs.find((tab) => tab.sessionId === commandWorkerTabId)!], [], false)
    expect(useChatStore.getState().disconnectSession).toHaveBeenCalledWith(commandId)
    expect(useTeamPlanStore.getState().bySession[commandId]).toBeUndefined()

    // 3. Antigravity Swarm `/compact` routes through swarm steering and resumes -> keeps swarm alive on close.
    const swarmId = 'swarm-stop-close-slash-resume'
    const swarmName = 'agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a'
    const swarmTeam = {
      name: swarmName,
      leadAgentId: `coordinator@${swarmName}`,
      leadSessionId: swarmId,
      createdAt: '2026-11-27T00:00:00.000Z',
      members: [
        { agentId: `coordinator@${swarmName}`, name: 'coordinator', role: 'coordinator', status: 'idle' as const, activity: 'idle' as const },
        { agentId: `worker@${swarmName}`, name: 'worker', role: 'worker', status: 'running' as const, activity: 'active' as const },
      ],
    }
    const swarmWorkerTabId = memberSessionId(`worker@${swarmName}`, teamIdentityKey(swarmTeam))
    useTabStore.getState().openTab(swarmId, 'Swarm Lead')
    useChatStore.setState({
      sessions: { [swarmId]: createDefaultSessionState() },
      stopGeneration: vi.fn(),
      disconnectSession: vi.fn(),
    } as never)
    useTeamStore.setState({
      teamNameBySession: { [swarmId]: swarmName },
      memberTeamBySession: { [swarmWorkerTabId]: swarmTeam },
      workbenchesBySession: {
        [swarmId]: {
          teamName: swarmName,
          loading: false,
          error: null,
          snapshots: [{ version: 'v1', generatedAt: '2026-11-27T00:00:00.000Z', team: swarmTeam, tasks: [], messages: [] }],
        },
      },
    } as Partial<ReturnType<typeof useTeamStore.getState>>)
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: swarmWorkerTabId,
          title: 'Worker',
          type: 'team-member',
          status: 'idle',
          teamLeadSessionId: swarmId,
          sourceSessionId: swarmId,
        },
      ],
    }))
    closeTabsWithPolicy([useTabStore.getState().tabs.find((tab) => tab.sessionId === swarmId)!], [swarmId], true)
    await useTeamStore.getState().sendMessageToMember(swarmWorkerTabId, '/compact')
    closeTabsWithPolicy([useTabStore.getState().tabs.find((tab) => tab.sessionId === swarmWorkerTabId)!], [], false)
    expect(useChatStore.getState().disconnectSession).not.toHaveBeenCalledWith(swarmId)
    expect(useTeamStore.getState().workbenchesBySession[swarmId]?.teamName).toBe(swarmName)
  })

  it('preserves cached team state when closing a tab with Keep Running', () => {
    const id = 'team-keep-running'
    seedActiveTeam(id)
    const tabs = useTabStore.getState().tabs
    const runningIds = getRunningSessionIds(tabs)

    closeTabsWithPolicy(tabs, runningIds, false)

    expect(useTeamPlanStore.getState().bySession[id]?.plan?.state).toBe('running')
    expect(useTeamStore.getState().workbenchesBySession[id]?.teamName).toBe('review-team')
  })

  it('clears cached team state and closes companion team tabs when deleting a session', async () => {
    const id = 'team-deleted-session'
    useSessionStore.setState({ sessions: [summary(id, 'Team Lead')] as never })
    seedActiveTeam(id)
    useTabStore.setState((state) => ({
      tabs: [
        ...state.tabs,
        {
          sessionId: `__team__${id}`,
          title: 'Agent Teams',
          type: 'team',
          status: 'idle',
          teamLeadSessionId: id,
        },
      ],
    }))

    await useSessionStore.getState().deleteSession(id)

    expect(useTeamPlanStore.getState().bySession[id]).toBeUndefined()
    expect(useTeamStore.getState().workbenchesBySession[id]).toBeUndefined()
    expect(useTabStore.getState().tabs.some((tab) => tab.sessionId === `__team__${id}`)).toBe(false)
  })

  it('detects running tabs from cliRunState and isPreparingTurn so closing prompts confirmation', () => {
    useChatStore.setState({
      sessions: {
        'cli-running': {
          chatState: 'idle',
          connectionState: 'connected',
          cliRunState: 'running',
          backgroundAgentTasks: {},
        },
        'preparing-turn': {
          chatState: 'idle',
          connectionState: 'connected',
          isPreparingTurn: true,
          backgroundAgentTasks: {},
        },
        'connected-idle': {
          chatState: 'idle',
          connectionState: 'connected',
          backgroundAgentTasks: {},
        },
      } as never,
    })

    const running = getRunningSessionIds([
      { sessionId: 'cli-running', title: 'CLI', type: 'session', status: 'idle' },
      { sessionId: 'preparing-turn', title: 'Prep', type: 'session', status: 'idle' },
      { sessionId: 'connected-idle', title: 'Idle', type: 'session', status: 'idle' },
    ])
    expect(running).toEqual(['cli-running', 'preparing-turn'])
  })
})

describe('Close Non-Running', () => {
  const backgroundTask = {
    taskId: 'task-1',
    toolUseId: 'tool-1',
    status: 'running',
    taskType: 'local_bash',
    description: 'bun test',
    startedAt: 1,
    updatedAt: 2,
  }
  const pendingPermission = {
    requestId: 'r1',
    toolName: 'Bash',
    toolUseId: 'tu-1',
    input: {},
  }

  function seedSessions() {
    useChatStore.setState({
      sessions: {
        idle: { ...createDefaultSessionState(), connectionState: 'connected' },
        streaming: { ...createDefaultSessionState(), connectionState: 'connected', chatState: 'streaming' },
        background: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          backgroundAgentTasks: { [backgroundTask.taskId]: backgroundTask },
        },
        waiting: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          pendingPermission,
          pendingPermissions: { [pendingPermission.requestId]: pendingPermission },
        },
        queued: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          queuedUserMessages: [{ id: 'q1', content: 'next' }],
        },
        draft: {
          ...createDefaultSessionState(),
          connectionState: 'connected',
          composerDraft: { input: 'half written', attachments: [], mentions: [] },
        },
      },
    } as never)
  }

  it('takes only the chats that hold no work, and never a non-chat tab', () => {
    seedSessions()
    const tabs: Tab[] = [
      { sessionId: 'idle', title: 'Idle', type: 'session', status: 'idle' },
      { sessionId: 'streaming', title: 'Streaming', type: 'session', status: 'idle' },
      { sessionId: 'background', title: 'Background', type: 'session', status: 'idle' },
      { sessionId: 'waiting', title: 'Waiting', type: 'session', status: 'idle' },
      { sessionId: 'queued', title: 'Queued', type: 'session', status: 'idle' },
      { sessionId: 'draft', title: 'Draft', type: 'session', status: 'idle' },
      { sessionId: '__settings__', title: 'Settings', type: 'settings', status: 'idle' },
    ]

    expect(getNonRunningSessionTabs(tabs).map((tab) => tab.sessionId)).toEqual(['idle'])
  })

  it('keeps a tab the strip marks running even when its chat state already says idle', () => {
    seedSessions()
    const tabs: Tab[] = [
      { sessionId: 'idle', title: 'Idle', type: 'session', status: 'idle' },
      { sessionId: 'marked-running', title: 'Marked running', type: 'session', status: 'running' },
    ]

    expect(getNonRunningSessionTabs(tabs).map((tab) => tab.sessionId)).toEqual(['idle'])
  })
})
