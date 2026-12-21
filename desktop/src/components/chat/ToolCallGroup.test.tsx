import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ToolCallGroup } from './ToolCallGroup'
import { subagentsApi, type SubagentRunResponse } from '../../api/subagents'
import { useChatStore } from '../../stores/chatStore'
import { useSettingsStore } from '../../stores/settingsStore'
import { useTabStore } from '../../stores/tabStore'
import { useActivityDisplayModeStore } from '../../stores/activityDisplayModeStore'
import type { AgentTaskNotification, UIMessage } from '../../types/chat'

type ToolCall = Extract<UIMessage, { type: 'tool_use' }>
type ToolResult = Extract<UIMessage, { type: 'tool_result' }>

const SESSION_ID = 'session-2156'
const TOOL_USE_ID = 'toolu_agent_2156'

function makeAgentToolCall(overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    id: 'msg-agent-call',
    type: 'tool_use',
    toolName: 'Agent',
    toolUseId: TOOL_USE_ID,
    input: {
      description: 'Audit infrastructure module',
      subagent_type: 'Explore',
      prompt: 'Inspect shared modules',
    },
    timestamp: 1000,
    ...overrides,
  }
}

function makeAsyncLaunchResult(toolUseId = TOOL_USE_ID): ToolResult {
  return {
    id: 'msg-agent-launch',
    type: 'tool_result',
    toolUseId,
    content: 'Async agent launched successfully.\nThe agent is working in the background. You will be notified automatically when it completes.',
    isError: false,
    timestamp: 1500,
  }
}

function makeRunResponse(overrides: Partial<SubagentRunResponse> = {}): SubagentRunResponse {
  return {
    sessionId: SESSION_ID,
    toolUseId: TOOL_USE_ID,
    agentId: 'agent-2156',
    taskId: 'task-2156',
    status: 'completed',
    description: 'Audit infrastructure module',
    messages: [],
    truncated: false,
    source: 'session-history',
    ...overrides,
  }
}

function openResultModal() {
  fireEvent.click(screen.getByRole('button', { name: /dispatched an agent/ }))
  fireEvent.click(screen.getByRole('button', { name: 'View result' }))
}

describe('ToolCallGroup Agent result modal (#2156)', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useSettingsStore.setState({ locale: 'en' })
    useActivityDisplayModeStore.setState({ mode: 'compact' })
    useTabStore.setState({
      activeTabId: SESSION_ID,
      tabs: [{ sessionId: SESSION_ID, title: 'Test', type: 'session' as const, status: 'idle' }],
    })
    useChatStore.setState({ sessions: {} })
  })

  it('opens an untruncated subagent report without fetching from the server or showing a truncation banner', () => {
    const getRunByTool = vi.spyOn(subagentsApi, 'getRunByTool')
    const notification: AgentTaskNotification = {
      taskId: 'task-2156',
      toolUseId: TOOL_USE_ID,
      status: 'completed',
      summary: 'Audit finished',
      result: 'Full untruncated report body.',
    }

    render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{ [TOOL_USE_ID]: notification }}
      />,
    )

    openResultModal()

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Full untruncated report body.')).toBeTruthy()
    expect(within(dialog).queryByTestId('agent-result-loading')).toBeNull()
    expect(within(dialog).queryByTestId('agent-result-truncation-notice')).toBeNull()
    expect(getRunByTool).not.toHaveBeenCalled()
  })

  it('fetches the full untruncated report on demand when the in-memory notification result is truncated', async () => {
    let resolveRun!: (run: SubagentRunResponse) => void
    const getRunByTool = vi.spyOn(subagentsApi, 'getRunByTool').mockImplementation(
      () => new Promise((resolve) => { resolveRun = resolve }),
    )
    const truncatedNotification: AgentTaskNotification = {
      taskId: 'task-2156',
      toolUseId: TOOL_USE_ID,
      status: 'completed',
      summary: 'Audit finished',
      result: 'Partial preview line\n\n…',
      truncatedFields: { result: true },
    }

    render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{ [TOOL_USE_ID]: truncatedNotification }}
      />,
    )

    openResultModal()

    const dialog = screen.getByRole('dialog')
    expect(await within(dialog).findByTestId('agent-result-loading')).toBeTruthy()
    expect(within(dialog).getByText(/Partial preview line/)).toBeTruthy()
    expect(getRunByTool).toHaveBeenCalledWith(
      SESSION_ID,
      TOOL_USE_ID,
      'task-2156',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )

    resolveRun(makeRunResponse({
      result: 'Complete server report with trailing section 99-tail.',
    }))

    await waitFor(() => {
      expect(within(dialog).getByText('Complete server report with trailing section 99-tail.')).toBeTruthy()
    })
    expect(within(dialog).queryByTestId('agent-result-loading')).toBeNull()
    expect(within(dialog).queryByTestId('agent-result-truncation-notice')).toBeNull()
  })

  it('surfaces a truncation notice with retry and open-run fallback when fetching the full result fails', async () => {
    const onOpenAgentRun = vi.fn()
    const getRunByTool = vi.spyOn(subagentsApi, 'getRunByTool')
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(makeRunResponse({
        result: 'Recovered complete report after retry.',
      }))

    render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        onOpenAgentRun={onOpenAgentRun}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{
          [TOOL_USE_ID]: {
            taskId: 'task-2156',
            toolUseId: TOOL_USE_ID,
            status: 'completed',
            result: 'Truncated preview\n\n…',
            truncatedFields: { result: true },
          },
        }}
      />,
    )

    openResultModal()

    const dialog = screen.getByRole('dialog')
    const notice = await within(dialog).findByTestId('agent-result-truncation-notice')
    expect(notice.textContent).toContain('truncated in memory')
    // Keeps the truncated preview readable underneath the warning banner.
    expect(within(dialog).getByText(/Truncated preview/)).toBeTruthy()

    // Retry recovers the full report cleanly.
    fireEvent.click(within(notice).getByRole('button', { name: 'Retry' }))
    await waitFor(() => {
      expect(within(dialog).getByText('Recovered complete report after retry.')).toBeTruthy()
    })
    expect(getRunByTool).toHaveBeenCalledTimes(2)
    expect(within(dialog).queryByTestId('agent-result-truncation-notice')).toBeNull()
  })

  it('does not replace a truncated result with an async launch placeholder and links to Open run when full result is unavailable', async () => {
    const onOpenAgentRun = vi.fn()
    vi.spyOn(subagentsApi, 'getRunByTool').mockResolvedValue(
      makeRunResponse({
        result: 'Async agent launched successfully.\nThe agent is working in the background. You will be notified automatically when it completes.',
        summary: 'Short summary only',
      }),
    )

    render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        onOpenAgentRun={onOpenAgentRun}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{
          [TOOL_USE_ID]: {
            taskId: 'task-2156',
            toolUseId: TOOL_USE_ID,
            status: 'completed',
            result: 'Truncated report content\n\n…',
            truncatedFields: { result: true },
          },
        }}
      />,
    )

    openResultModal()

    const dialog = screen.getByRole('dialog')
    const notice = await within(dialog).findByTestId('agent-result-truncation-notice')
    expect(within(dialog).getByText(/Truncated report content/)).toBeTruthy()
    expect(within(dialog).queryByText(/Async agent launched successfully/)).toBeNull()

    fireEvent.click(within(notice).getByRole('button', { name: 'Open run' }))
    expect(onOpenAgentRun).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      toolUseId: TOOL_USE_ID,
      title: 'Audit infrastructure module',
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('shows a truncation notice immediately when sessionId is unavailable for on-demand fetching', () => {
    const getRunByTool = vi.spyOn(subagentsApi, 'getRunByTool')
    render(
      <ToolCallGroup
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{
          [TOOL_USE_ID]: {
            taskId: 'task-2156',
            toolUseId: TOOL_USE_ID,
            status: 'completed',
            result: 'Trimmed local preview…',
            truncatedFields: { result: true },
          },
        }}
      />,
    )

    openResultModal()

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByTestId('agent-result-truncation-notice')).toBeTruthy()
    expect(within(dialog).getByText('Trimmed local preview…')).toBeTruthy()
    expect(getRunByTool).not.toHaveBeenCalled()
  })

  it('keeps View result available and fetches full content when an async subagent notification was evicted from memory', async () => {
    const getRunByTool = vi.spyOn(subagentsApi, 'getRunByTool').mockResolvedValue(
      makeRunResponse({
        result: 'Full report restored after notification eviction.',
      }),
    )

    render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{}}
        agentTaskNotificationsEvicted
      />,
    )

    openResultModal()

    const dialog = screen.getByRole('dialog')
    await waitFor(() => {
      expect(within(dialog).getByText('Full report restored after notification eviction.')).toBeTruthy()
    })
    expect(getRunByTool).toHaveBeenCalledWith(
      SESSION_ID,
      TOOL_USE_ID,
      undefined,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
    expect(within(dialog).queryByTestId('agent-result-truncation-notice')).toBeNull()
  })

  it('fetches the full report when only a truncated task summary is cached and surfaces unavailable notice for evicted runs with no server result', async () => {
    vi.spyOn(subagentsApi, 'getRunByTool').mockResolvedValueOnce(
      makeRunResponse({
        summary: 'Complete summary recovered from run.',
      }),
    )

    const { unmount } = render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{
          [TOOL_USE_ID]: {
            taskId: 'task-2156',
            toolUseId: TOOL_USE_ID,
            status: 'completed',
            summary: 'Truncated sum…',
            truncatedFields: { summary: true },
          },
        }}
      />,
    )

    openResultModal()
    const summaryDialog = screen.getByRole('dialog')
    await waitFor(() => {
      expect(within(summaryDialog).getByText('Complete summary recovered from run.')).toBeTruthy()
    })
    unmount()

    vi.spyOn(subagentsApi, 'getRunByTool').mockResolvedValueOnce(
      makeRunResponse({
        result: undefined,
        summary: undefined,
      }),
    )

    render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{}}
        agentTaskNotificationsEvicted
      />,
    )

    openResultModal()
    const evictedDialog = screen.getByRole('dialog')
    const notice = await within(evictedDialog).findByTestId('agent-result-truncation-notice')
    expect(notice.textContent).toContain('no longer cached in memory')

    const openSubagentTab = vi.spyOn(useTabStore.getState(), 'openSubagentTab')
    fireEvent.click(within(notice).getByRole('button', { name: 'Open run' }))
    expect(openSubagentTab).toHaveBeenCalledWith(SESSION_ID, TOOL_USE_ID, 'Audit infrastructure module')
  })

  it('renders a synchronous Agent tool_result immediately without fetching even when agentTaskNotificationsEvicted is true', () => {
    const getRunByTool = vi.spyOn(subagentsApi, 'getRunByTool')
    const syncResult: ToolResult = {
      id: 'msg-agent-sync-result',
      type: 'tool_result',
      toolUseId: TOOL_USE_ID,
      content: 'Complete synchronous agent output.',
      isError: false,
      timestamp: 2000,
    }

    render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, syncResult]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{}}
        agentTaskNotificationsEvicted
      />,
    )

    openResultModal()

    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Complete synchronous agent output.')).toBeTruthy()
    expect(within(dialog).queryByTestId('agent-result-loading')).toBeNull()
    expect(within(dialog).queryByTestId('agent-result-truncation-notice')).toBeNull()
    expect(getRunByTool).not.toHaveBeenCalled()
  })

  it('aborts an in-flight full-result fetch when the modal closes early', () => {
    let requestSignal: AbortSignal | undefined
    vi.spyOn(subagentsApi, 'getRunByTool').mockImplementation((_session, _tool, _task, options) => {
      requestSignal = options?.signal
      return new Promise(() => {})
    })

    render(
      <ToolCallGroup
        sessionId={SESSION_ID}
        toolCalls={[makeAgentToolCall()]}
        resultMap={new Map([[TOOL_USE_ID, makeAsyncLaunchResult()]])}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{
          [TOOL_USE_ID]: {
            taskId: 'task-2156',
            toolUseId: TOOL_USE_ID,
            status: 'completed',
            result: 'Trimmed preview…',
            truncatedFields: { result: true },
          },
        }}
      />,
    )

    openResultModal()
    expect(requestSignal).toBeDefined()
    expect(requestSignal?.aborted).toBe(false)

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(requestSignal?.aborted).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
