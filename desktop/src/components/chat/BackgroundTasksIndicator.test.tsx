import '@testing-library/jest-dom/vitest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { BackgroundTasksIndicator, RunningSubagentsIndicator } from './BackgroundTasksIndicator'
import { useTabStore } from '@/stores/tabStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { useActivityPanelStore } from '@/stores/activityPanelStore'
import type { BackgroundAgentTask, UIMessage } from '@/types/chat'

vi.mock('@/i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, string | number>) => {
    if (key === 'chat.backgroundTasks.runningOne') return '1 task running'
    if (key === 'chat.backgroundTasks.runningMany') return `${params?.count} tasks running`
    if (key === 'chat.subagents.runningOne') return '1 SubAgent running'
    if (key === 'chat.subagents.runningMany') return `${params?.count} SubAgents running`
    if (key === 'session.activity.section.backgroundTasks') return 'Background Tasks'
    if (key === 'session.activity.section.subagents') return 'SubAgents'
    return key
  },
}))

const SESSION_ID = 'session-bg-indicator'

function makeTask(overrides: Partial<BackgroundAgentTask> & { taskId: string }): BackgroundAgentTask {
  return {
    status: 'running',
    taskType: 'local_bash',
    description: 'Watch GitHub CI checks for commit 7fae469c3',
    startedAt: 1000,
    updatedAt: 1000,
    ...overrides,
  }
}

describe('BackgroundTasksIndicator', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useWorkspaceStore.setState({ bySession: {} })
    useTabStore.setState({ activeTabId: SESSION_ID })
    useActivityPanelStore.getState().close(SESSION_ID)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders nothing when there are only finished, internal, or SubAgent tasks', () => {
    const { container } = render(
      <BackgroundTasksIndicator
        sessionId={SESSION_ID}
        backgroundTasks={{
          done: makeTask({ taskId: 'done', status: 'completed' }),
          dream: makeTask({ taskId: 'dream', taskType: 'dream' }),
          teammate: makeTask({ taskId: 'mate', taskType: 'in_process_teammate' }),
          localAgent: makeTask({
            taskId: 'agent-1',
            taskType: 'local_agent',
            toolUseId: 'tool-agent-1',
            description: 'CC-Haha Codebase Researcher',
          }),
          remoteAgent: makeTask({
            taskId: 'agent-2',
            taskType: 'remote_agent',
            toolUseId: 'tool-agent-2',
            description: 'Remote reviewer',
          }),
        }}
        messages={[]}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('shows count, opens hover card on mouse enter, and opens workspace tab on shell task click', () => {
    const messages: UIMessage[] = [
      {
        id: 'm1',
        type: 'tool_use',
        toolName: 'Bash',
        toolUseId: 'tool-ci',
        input: { command: 'gh pr checks 2047 --watch', run_in_background: true },
        timestamp: 900,
      },
    ]

    render(
      <BackgroundTasksIndicator
        sessionId={SESSION_ID}
        backgroundTasks={{
          ci: makeTask({ taskId: 'ci-1', toolUseId: 'tool-ci', description: 'Watch GitHub CI checks for commit 7fae' }),
        }}
        messages={messages}
      />,
    )

    const trigger = screen.getByTestId('background-tasks-indicator')
    expect(trigger).toHaveTextContent('1 task running')
    expect(screen.queryByTestId('background-tasks-popover')).not.toBeInTheDocument()

    fireEvent.mouseEnter(trigger)
    const popover = screen.getByTestId('background-tasks-popover')
    expect(popover).toHaveTextContent('Background Tasks')
    expect(popover).toHaveTextContent('Watch GitHub CI checks for commit 7fae')

    // Moving from trigger into popover keeps it open
    fireEvent.mouseLeave(trigger)
    fireEvent.mouseEnter(popover)
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(screen.getByTestId('background-tasks-popover')).toBeInTheDocument()

    // Clicking the shell task opens the right-hand workspace tab and closes popover
    fireEvent.click(screen.getByTestId('background-tasks-popover-item-ci-1'))
    expect(screen.queryByTestId('background-tasks-popover')).not.toBeInTheDocument()

    const workspace = useWorkspaceStore.getState().getSession(SESSION_ID)
    expect(workspace.layout).toBe('split')
    expect(workspace.tabs).toHaveLength(1)
    expect(workspace.tabs[0]).toMatchObject({
      kind: 'background-task',
      dock: 'side',
      taskId: 'ci-1',
      toolUseId: 'tool-ci',
      title: 'Watch GitHub CI checks for commit 7fae',
    })
  })

  it('excludes running SubAgents from the Background Tasks popover while still routing workflows', () => {
    render(
      <BackgroundTasksIndicator
        sessionId={SESSION_ID}
        backgroundTasks={{
          agent: makeTask({
            taskId: 'agent-1',
            taskType: 'local_agent',
            toolUseId: 'tool-agent',
            description: 'Explore repository',
            startedAt: 1000,
          }),
          wf: makeTask({
            taskId: 'wf-1',
            taskType: 'local_workflow',
            description: 'Nightly audit',
            startedAt: 2000,
          }),
        }}
        messages={[]}
      />,
    )

    const trigger = screen.getByTestId('background-tasks-indicator')
    expect(trigger).toHaveTextContent('1 task running')

    fireEvent.click(trigger)
    expect(screen.queryByTestId('background-tasks-popover-item-agent-1')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('background-tasks-popover-item-wf-1'))
    expect(useActivityPanelStore.getState().isOpen(SESSION_ID)).toBe(true)
  })

  it('opens cleanly when clicking an unfocused trigger and uses V6C glass popover tokens', () => {
    render(
      <BackgroundTasksIndicator
        sessionId={SESSION_ID}
        backgroundTasks={{
          ci: makeTask({ taskId: 'ci-1', description: 'Watch CI' }),
        }}
        messages={[]}
      />,
    )

    const trigger = screen.getByTestId('background-tasks-indicator')
    expect(trigger).toHaveClass('rounded-[var(--radius-control)]')

    // Simulate clicking an unfocused trigger (pointerDown -> mouseDown -> focus -> click).
    // Previously `onFocus` opened the menu and `onClick` immediately toggled it back closed.
    fireEvent.pointerDown(trigger)
    fireEvent.mouseDown(trigger)
    fireEvent.focus(trigger)
    fireEvent.click(trigger)

    const popover = screen.getByTestId('background-tasks-popover')
    expect(popover).toHaveClass('dropdown-glass', 'popover-motion', 'z-[var(--z-dropdown)]', 'rounded-[var(--radius-xl)]', 'p-[5px]')
    expect(screen.getByText('Background Tasks')).toHaveClass('text-[11px]', 'font-semibold')
    expect(screen.getByTestId('background-tasks-popover-item-ci-1')).toHaveClass('rounded-[var(--radius-control)]')

    // Clicking again closes the popover.
    fireEvent.pointerDown(trigger)
    fireEvent.mouseDown(trigger)
    fireEvent.click(trigger)
    expect(screen.queryByTestId('background-tasks-popover')).not.toBeInTheDocument()

    // Keyboard focus without pointer interaction still opens the popover.
    fireEvent.focus(trigger)
    expect(screen.getByTestId('background-tasks-popover')).toBeInTheDocument()
  })

  it('opens the activity panel and adds touch target padding when clicking a shell task on mobile viewport', () => {
    document.documentElement.setAttribute('data-touch-h5', 'true')
    try {
      render(
        <BackgroundTasksIndicator
          sessionId={SESSION_ID}
          backgroundTasks={{
            ci: makeTask({ taskId: 'ci-mobile', taskType: 'local_bash', description: 'Run mobile check' }),
          }}
          messages={[]}
        />,
      )

      const trigger = screen.getByTestId('background-tasks-indicator')
      expect(trigger).toHaveClass('min-h-9')

      fireEvent.click(trigger)
      fireEvent.click(screen.getByTestId('background-tasks-popover-item-ci-mobile'))

      expect(useActivityPanelStore.getState().isOpen(SESSION_ID)).toBe(true)
      expect(useWorkspaceStore.getState().getSession(SESSION_ID).tabs).toHaveLength(0)
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
    }
  })
})

describe('RunningSubagentsIndicator', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useWorkspaceStore.setState({ bySession: {} })
    useTabStore.setState({ activeTabId: SESSION_ID })
    useActivityPanelStore.getState().close(SESSION_ID)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders nothing when no SubAgents are running', () => {
    const { container } = render(
      <RunningSubagentsIndicator
        sessionId={SESSION_ID}
        backgroundTasks={{
          shell: makeTask({ taskId: 'ci-1', taskType: 'local_bash' }),
          wf: makeTask({ taskId: 'wf-1', taskType: 'local_workflow' }),
          doneAgent: makeTask({ taskId: 'agent-done', taskType: 'local_agent', status: 'completed' }),
        }}
        messages={[]}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('uses SubAgents semantics and opens the SubAgent run on click', () => {
    const onOpenAgentRun = vi.fn()
    render(
      <RunningSubagentsIndicator
        sessionId={SESSION_ID}
        backgroundTasks={{
          shell: makeTask({ taskId: 'ci-1', taskType: 'local_bash', description: 'Watch CI' }),
          agent1: makeTask({
            taskId: 'agent-1',
            taskType: 'local_agent',
            toolUseId: 'tool-agent-1',
            description: 'CC-Haha Codebase Researcher',
            startedAt: 1000,
          }),
          agent2: makeTask({
            taskId: 'agent-2',
            taskType: 'remote_agent',
            toolUseId: 'tool-agent-2',
            description: 'Security Auditor',
            startedAt: 2000,
          }),
        }}
        messages={[]}
        onOpenAgentRun={onOpenAgentRun}
      />,
    )

    const trigger = screen.getByTestId('running-subagents-indicator')
    expect(trigger).toHaveTextContent('2 SubAgents running')

    fireEvent.mouseEnter(trigger)
    const popover = screen.getByTestId('running-subagents-popover')
    expect(popover).toHaveTextContent('SubAgents')
    expect(popover).toHaveTextContent('CC-Haha Codebase Researcher')
    expect(popover).toHaveTextContent('Security Auditor')
    expect(screen.queryByTestId('running-subagents-popover-item-ci-1')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('running-subagents-popover-item-agent-1'))
    expect(screen.queryByTestId('running-subagents-popover')).not.toBeInTheDocument()
    expect(onOpenAgentRun).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      taskId: 'agent-1',
      toolUseId: 'tool-agent-1',
      title: 'CC-Haha Codebase Researcher',
    })
  })

  it('opens a subagent tab when onOpenAgentRun is omitted and falls back to Activity when toolUseId is missing', () => {
    const openSubagentTab = vi.fn(() => 'subagent-tab-1')
    const originalOpenSubagentTab = useTabStore.getState().openSubagentTab
    useTabStore.setState({ openSubagentTab })
    try {
      const { rerender } = render(
        <RunningSubagentsIndicator
          sessionId={SESSION_ID}
          backgroundTasks={{
            agent1: makeTask({
              taskId: 'agent-1',
              taskType: 'local_agent',
              toolUseId: 'tool-agent-1',
              description: 'CC-Haha Codebase Researcher',
            }),
          }}
          messages={[]}
        />,
      )

      const trigger = screen.getByTestId('running-subagents-indicator')
      expect(trigger).toHaveTextContent('1 SubAgent running')

      fireEvent.click(trigger)
      fireEvent.click(screen.getByTestId('running-subagents-popover-item-agent-1'))
      expect(openSubagentTab).toHaveBeenCalledWith(
        SESSION_ID,
        'tool-agent-1',
        'CC-Haha Codebase Researcher',
        'agent-1',
      )
      expect(useActivityPanelStore.getState().isOpen('subagent-tab-1')).toBe(true)

      useActivityPanelStore.getState().close()
      rerender(
        <RunningSubagentsIndicator
          sessionId={SESSION_ID}
          backgroundTasks={{
            agentNoTool: makeTask({
              taskId: 'agent-no-tool',
              taskType: 'local_agent',
              toolUseId: undefined,
              description: 'Detached SubAgent',
            }),
          }}
          messages={[]}
        />,
      )

      fireEvent.click(screen.getByTestId('running-subagents-indicator'))
      fireEvent.click(screen.getByTestId('running-subagents-popover-item-agent-no-tool'))
      expect(useActivityPanelStore.getState().isOpen(SESSION_ID)).toBe(true)
    } finally {
      useTabStore.setState({ openSubagentTab: originalOpenSubagentTab })
    }
  })
})
