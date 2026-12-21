import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'

const { sessionsApiMock, runtimeMocks } = vi.hoisted(() => ({
  sessionsApiMock: {
    getInspection: vi.fn(),
    // Defaulted rather than bare: every test that opens the breakdown now starts the usage
    // poll, including the ones written before it existed that only care about the context
    // meter. `clearAllMocks` clears calls, not implementations, so this survives beforeEach.
    getSessionUsage: vi.fn(async () => ({ active: true, status: {} })),
  },
  runtimeMocks: {
    isMobileViewport: false,
    isDesktopRuntime: false,
  },
}))

vi.mock('../../hooks/useMobileViewport', () => ({
  useMobileViewport: () => runtimeMocks.isMobileViewport,
}))

vi.mock('../../lib/desktopRuntime', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/desktopRuntime')>()
  return { ...actual, isDesktopRuntime: () => runtimeMocks.isDesktopRuntime }
})

vi.mock('../../api/sessions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/sessions')>()
  return {
    ...actual,
    sessionsApi: {
      ...actual.sessionsApi,
      getInspection: sessionsApiMock.getInspection,
      getSessionUsage: sessionsApiMock.getSessionUsage,
    },
  }
})

import { ContextUsageIndicator } from './ContextUsageIndicator'
import { translate } from '../../i18n'
import { useSettingsStore } from '../../stores/settingsStore'
import { useContextUsageStore } from '@/stores/contextUsageStore'

beforeEach(() => {
  useContextUsageStore.setState({ bySession: {} })
})

const baseInspection = {
  active: true,
  status: {
    sessionId: 'session-1',
    workDir: '/workspace/project',
    cwd: '/workspace/project',
    permissionMode: 'bypassPermissions' as const,
    model: 'kimi-k2.6',
  },
  context: {
    categories: [{ name: 'Messages', tokens: 42_000, color: '#2D628F' }],
    totalTokens: 42_000,
    maxTokens: 200_000,
    rawMaxTokens: 200_000,
    percentage: 21,
    gridRows: [],
    model: 'kimi-k2.6',
    memoryFiles: [],
    mcpTools: [],
    agents: [],
  },
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

describe('ContextUsageIndicator request behavior', () => {
  const originalVisibility = document.visibilityState

  beforeEach(() => {
    vi.clearAllMocks()
    useSettingsStore.setState({ locale: 'en' })
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })
  })

  afterEach(() => {
    cleanup()
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: originalVisibility,
    })
  })

  it('updates the closed meter within three seconds without stacking slow requests or polling idle and hidden sessions', async () => {
    vi.useFakeTimers()
    try {
      const slow = deferred<typeof baseInspection>()
      sessionsApiMock.getInspection
        .mockResolvedValueOnce(baseInspection)
        .mockReturnValueOnce(slow.promise)
        .mockResolvedValue(baseInspection)
      const { rerender } = render(<ContextUsageIndicator sessionId="session-1" chatState="thinking" messageCount={1} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(sessionsApiMock.getInspection).toHaveBeenLastCalledWith('session-1', expect.objectContaining({ summaryOnly: true }))
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
      await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
      await act(async () => {
        slow.resolve({ ...baseInspection, context: { ...baseInspection.context, totalTokens: 44_000, percentage: 22 } })
        await slow.promise
      })
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('22%')
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
      rerender(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      const callsAfterCompletion = sessionsApiMock.getInspection.mock.calls.length
      await act(async () => { await vi.advanceTimersByTimeAsync(9_000) })
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(callsAfterCompletion)
    } finally {
      vi.useRealTimers()
    }
  })

  it('loads full details once while the open panel keeps polling cheap summaries', async () => {
    vi.useFakeTimers()
    try {
      sessionsApiMock.getInspection.mockResolvedValue(baseInspection)
      render(<ContextUsageIndicator sessionId="session-1" chatState="thinking" messageCount={1} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(sessionsApiMock.getInspection).toHaveBeenLastCalledWith('session-1', expect.objectContaining({ summaryOnly: true }))
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      expect(sessionsApiMock.getInspection).toHaveBeenLastCalledWith('session-1', expect.objectContaining({ summaryOnly: false }))
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      expect(sessionsApiMock.getInspection).toHaveBeenLastCalledWith('session-1', expect.objectContaining({ summaryOnly: true }))
      expect(sessionsApiMock.getInspection.mock.calls.filter(([, options]) => !options.summaryOnly)).toHaveLength(1)
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      expect(sessionsApiMock.getInspection).toHaveBeenLastCalledWith('session-1', expect.objectContaining({ summaryOnly: true }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('refreshes an open panel while its full breakdown is slow, keeps its newest headline and cancels details on close', async () => {
    vi.useFakeTimers()
    try {
      const full = deferred<typeof baseInspection>()
      const reopenedFull = deferred<typeof baseInspection>()
      let summaries = 0
      let details = 0
      sessionsApiMock.getInspection.mockImplementation((_id, options) => {
        if (!options.summaryOnly) return ++details === 1 ? full.promise : reopenedFull.promise
        const totalTokens = 40_000 + ++summaries * 2_000
        return Promise.resolve({ ...baseInspection, context: {
          ...baseInspection.context, summaryOnly: true, categories: [],
          totalTokens, percentage: totalTokens / 2_000,
        } })
      })
      render(<ContextUsageIndicator sessionId="session-1" chatState="thinking" messageCount={1} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      const initialSummaries = summaries
      await act(async () => { await vi.advanceTimersByTimeAsync(6_000) })
      expect(summaries).toBe(initialSummaries + 2)
      expect(details).toBe(1)
      const newestPercent = (40_000 + summaries * 2_000) / 2_000
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent(`${newestPercent}%`)
      const fullSignal = sessionsApiMock.getInspection.mock.calls.find(([, options]) => !options.summaryOnly)?.[1].signal
      expect(fullSignal?.aborted).toBe(false)
      await act(async () => {
        full.resolve({ ...baseInspection, context: { ...baseInspection.context, categories: [
          { name: 'System prompt', tokens: 6_000, color: '#888888' },
          { name: 'Messages', tokens: 36_000, color: '#888888' },
        ] } })
        await full.promise
      })
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent(`${newestPercent}%`)
      fireEvent.click(screen.getByTestId('context-breakdown-toggle'))
      expect(screen.getByText('System prompt')).toBeInTheDocument()
      expect(screen.getByText(new Intl.NumberFormat().format(40_000 + summaries * 2_000 - 6_000))).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      const reopenedSignal = sessionsApiMock.getInspection.mock.calls.filter(([, options]) => !options.summaryOnly)[1]?.[1].signal
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      expect(reopenedSignal?.aborted).toBe(true)
      const beforeClosedPoll = summaries
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      expect(summaries).toBe(beforeClosedPoll + 1)
      expect(details).toBe(2)
      await act(async () => { reopenedFull.resolve(baseInspection); await reopenedFull.promise })
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent(`${(40_000 + summaries * 2_000) / 2_000}%`)
    } finally {
      vi.useRealTimers()
    }
  })

  it('bounds cached category estimates when a newer summary is smaller than the fixed context estimate', async () => {
    vi.useFakeTimers()
    try {
      let totalTokens = 42_000
      sessionsApiMock.getInspection.mockImplementation(async (_id, options) => ({
        ...baseInspection,
        context: { ...baseInspection.context, totalTokens, percentage: totalTokens / 2_000,
          categories: options.summaryOnly ? [] : [
            { name: 'System prompt', tokens: 10_000, color: '#888888' },
            { name: 'Messages', tokens: 32_000, color: '#888888' },
          ],
        },
      }))
      render(<ContextUsageIndicator sessionId="session-1" chatState="thinking" messageCount={1} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      totalTokens = 5_000
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
      fireEvent.click(screen.getByTestId('context-breakdown-toggle'))
      expect(screen.getByText('System prompt').parentElement).toHaveTextContent('5,000')
      expect(screen.queryByText('Messages')).not.toBeInTheDocument()
      expect(screen.getByTestId('context-usage-fill')).toHaveStyle({ width: '2.5%' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not auto-fetch context while the document is hidden', async () => {
    sessionsApiMock.getInspection.mockResolvedValue(baseInspection)
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })

    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionsApiMock.getInspection).not.toHaveBeenCalled()

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    })

    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await Promise.resolve()
    })

    await waitFor(() => {
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)
    })
    expect(sessionsApiMock.getInspection).toHaveBeenCalledWith('session-1', {
      includeContext: true,
      contextOnly: true,
      summaryOnly: true,
      timeout: 6_000,
      signal: expect.any(AbortSignal),
    })
  })

  it('reuses the in-flight auto inspection during session-load rerenders', async () => {
    sessionsApiMock.getInspection.mockImplementation(() => new Promise(() => {}))

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="thinking"
        messageCount={0}
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="thinking"
        messageCount={1}
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)
  })

  it('keeps an unchanged idle reading when the app becomes visible again', async () => {
    vi.useFakeTimers()
    try {
      sessionsApiMock.getInspection.mockResolvedValue(baseInspection)
      render(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />)
      await act(async () => { await vi.advanceTimersByTimeAsync(0) })
      await act(async () => {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
        document.dispatchEvent(new Event('visibilitychange'))
        await vi.advanceTimersByTimeAsync(60_000)
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
        document.dispatchEvent(new Event('visibilitychange'))
      })
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a pending inspection across tab switches and composer remounts', async () => {
    const first = deferred<typeof baseInspection>()
    sessionsApiMock.getInspection.mockReturnValueOnce(first.promise)
    const props = { sessionId: 'session-1', chatState: 'idle' as const, messageCount: 1 }
    const { rerender, unmount } = render(<ContextUsageIndicator {...props} />)
    await waitFor(() => expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1))

    rerender(<ContextUsageIndicator sessionId="unused-session" chatState="idle" messageCount={0} />)
    rerender(<ContextUsageIndicator {...props} />)
    unmount()
    render(<ContextUsageIndicator {...props} />)
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)

    await act(async () => {
      first.resolve(baseInspection)
      await first.promise
    })
    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
  })

  it('stores a response for its own session while another tab is visible', async () => {
    const first = deferred<typeof baseInspection>()
    sessionsApiMock.getInspection
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ ...baseInspection, context: { ...baseInspection.context, percentage: 7 } })
    const { rerender } = render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )
    rerender(<ContextUsageIndicator sessionId="session-2" chatState="idle" messageCount={3} refreshNonce={2} />)
    await waitFor(() => expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('7%'))

    await act(async () => {
      first.resolve(baseInspection)
      await first.promise
    })
    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('7%')
    rerender(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />)
    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
  })

  it('replaces a pending reading if the session gained messages while another tab was visible', async () => {
    const first = deferred<typeof baseInspection>()
    sessionsApiMock.getInspection.mockReturnValueOnce(first.promise).mockResolvedValueOnce({
      ...baseInspection, context: { ...baseInspection.context, percentage: 30 },
    })
    const { rerender } = render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )
    rerender(<ContextUsageIndicator sessionId="unused-session" chatState="idle" messageCount={0} />)
    rerender(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={3} />)
    await waitFor(() => expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('30%'))
    await act(async () => {
      first.resolve(baseInspection)
      await first.promise
    })
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('30%')
  })

  it.each(['message', 'compact', 'runtime', 'completed turn'] as const)(
    'refreshes a cached session changed by a background %s',
    async (change) => {
      const next = deferred<typeof baseInspection>()
      sessionsApiMock.getInspection.mockResolvedValueOnce(baseInspection).mockReturnValueOnce(next.promise)
      const props = {
        sessionId: 'session-1',
        chatState: change === 'completed turn' ? 'thinking' as const : 'idle' as const,
        messageCount: 1,
        refreshNonce: 0,
        runtimeSelectionKey: 'kimi:k2.6',
      }
      const { rerender } = render(<ContextUsageIndicator {...props} />)
      await waitFor(() => expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%'))
      rerender(<ContextUsageIndicator sessionId="unused-session" chatState="idle" messageCount={0} />)
      rerender(<ContextUsageIndicator
        {...props}
        messageCount={change === 'message' ? 2 : 1}
        refreshNonce={change === 'compact' ? 1 : 0}
        runtimeSelectionKey={change === 'runtime' ? 'deepseek:chat' : props.runtimeSelectionKey}
        chatState="idle"
      />)
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
      await act(async () => {
        next.resolve({ ...baseInspection, context: { ...baseInspection.context, percentage: 12 } })
        await next.promise
      })
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('12%')
    },
  )

  it('does not let a pre-compaction request overwrite the cached replacement reading', async () => {
    const first = deferred<typeof baseInspection>()
    sessionsApiMock.getInspection.mockReturnValueOnce(first.promise).mockResolvedValueOnce({
      ...baseInspection,
      context: { ...baseInspection.context, percentage: 5 },
    })
    const { rerender } = render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )
    rerender(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} refreshNonce={1} />)
    await waitFor(() => expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('5%'))
    await act(async () => {
      first.resolve(baseInspection)
      await first.promise
    })
    rerender(<ContextUsageIndicator sessionId="unused-session" chatState="idle" messageCount={0} />)
    rerender(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} refreshNonce={1} />)
    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('5%')
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
  })

  it('does not inspect context for a new session until its first turn starts', async () => {
    sessionsApiMock.getInspection.mockResolvedValue(baseInspection)

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={0}
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionsApiMock.getInspection).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Context usage loading')).not.toBeInTheDocument()
    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('--')
    // No reading yet: a "--" says nothing, so the ring is not drawn at all.
    expect(screen.getByTestId('context-usage-indicator')).not.toBeVisible()

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="thinking"
        messageCount={0}
      />,
    )

    await waitFor(() => {
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)
    })
  })

  it('starts a new auto inspection when the runtime identity changes', async () => {
    sessionsApiMock.getInspection.mockImplementation(() => new Promise(() => {}))

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-chat"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-reasoner"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
  })

  it('loads context when a new session finishes its first turn', async () => {
    sessionsApiMock.getInspection
      .mockResolvedValueOnce({
        active: true,
        status: baseInspection.status,
        errors: { context: 'Context is not ready' },
      })
      .mockResolvedValueOnce(baseInspection)

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="thinking"
        messageCount={1}
      />,
    )

    await waitFor(() => {
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)
    })
    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('--')
    // A session under way shows its ring while the first reading loads.
    expect(screen.getByTestId('context-usage-indicator')).toBeVisible()

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={2}
      />,
    )

    await waitFor(() => {
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })
  })

  it('keeps the last context visible while the switched runtime is still starting', async () => {
    const nextInspection = deferred<typeof baseInspection>()
    sessionsApiMock.getInspection
      .mockResolvedValueOnce(baseInspection)
      .mockReturnValueOnce(nextInspection.promise)
      .mockReturnValueOnce(nextInspection.promise)

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-chat"
        fallbackModelLabel="deepseek-chat"
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-reasoner"
        fallbackModelLabel="deepseek-reasoner"
      />,
    )

    // A runtime switch restarts the CLI. Keep the last confirmed model and
    // percentage together instead of relabeling stale usage as the new model.
    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    expect(screen.queryByLabelText('Context usage loading')).not.toBeInTheDocument()
    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    expect(await screen.findByTestId('context-usage-popover')).toHaveTextContent('kimi-k2.6')
    expect(screen.queryByText('deepseek-reasoner')).not.toBeInTheDocument()

    await act(async () => {
      nextInspection.resolve({
        ...baseInspection,
        status: { ...baseInspection.status, model: 'deepseek-reasoner' },
        context: {
          ...baseInspection.context,
          model: 'deepseek-reasoner',
          percentage: 12,
        },
      })
      await nextInspection.promise
    })

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('12%')
      expect(screen.getByTestId('context-usage-popover')).toHaveTextContent('deepseek-reasoner')
    })
  })

  it('keeps the last context until the replacement runtime signals a refresh', async () => {
    sessionsApiMock.getInspection
      .mockResolvedValueOnce(baseInspection)
      .mockResolvedValueOnce({
        active: true,
        status: { ...baseInspection.status, model: 'deepseek-reasoner' },
        errors: { context: 'CLI session stopped' },
      })
      .mockResolvedValueOnce({
        ...baseInspection,
        status: { ...baseInspection.status, model: 'deepseek-reasoner' },
        context: {
          ...baseInspection.context,
          model: 'deepseek-reasoner',
          percentage: 12,
        },
      })

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-chat"
        fallbackModelLabel="deepseek-chat"
        refreshNonce={0}
      />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-reasoner"
        fallbackModelLabel="deepseek-reasoner"
        refreshNonce={0}
      />,
    )
    await waitFor(() => {
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
    })

    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    // Details only mount while open; assert the meter stayed on the previous
    // percentage before the replacement runtime's forced refresh lands.
    expect(screen.queryByText('Context usage is unavailable for this session.')).not.toBeInTheDocument()

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-reasoner"
        fallbackModelLabel="deepseek-reasoner"
        refreshNonce={1}
      />,
    )

    await waitFor(() => {
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(3)
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('12%')
    })

    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    expect(await screen.findByTestId('context-usage-popover')).toHaveTextContent('deepseek-reasoner')
  })

  it('ignores a stale inspection response after the runtime identity changes', async () => {
    const first = deferred<typeof baseInspection>()
    sessionsApiMock.getInspection
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({
        ...baseInspection,
        context: { ...baseInspection.context, percentage: 21 },
      })

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-chat"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-reasoner"
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    await act(async () => {
      first.resolve({
        ...baseInspection,
        context: { ...baseInspection.context, percentage: 90 },
      })
      await first.promise
    })

    expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    expect(screen.getByTestId('context-usage-indicator')).not.toHaveTextContent('90%')
  })

  it('ignores a stale inspection response when identity changes while hidden', async () => {
    const first = deferred<typeof baseInspection>()
    sessionsApiMock.getInspection.mockReturnValueOnce(first.promise)

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-chat"
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)

    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'hidden',
    })

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        runtimeSelectionKey="deepseek:deepseek-reasoner"
      />,
    )

    await act(async () => {
      first.resolve({
        ...baseInspection,
        context: { ...baseInspection.context, percentage: 90 },
      })
      await first.promise
    })

    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('90%')).not.toBeInTheDocument()
  })

  it('does not show context retained from a different session', async () => {
    sessionsApiMock.getInspection.mockImplementation(async (sessionId: string) => sessionId === 'session-2'
      ? {
        ...baseInspection,
        status: { ...baseInspection.status, sessionId: 'session-2' },
        context: {
          ...baseInspection.context,
          percentage: 7,
        },
      } : baseInspection)

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    rerender(
      <ContextUsageIndicator
        sessionId="session-2"
        chatState="idle"
        messageCount={1}
        fallbackModelLabel="session-2-model"
      />,
    )

    // The meter must not keep the previous session's percentage while the next
    // session's inspection is still in flight / resolving.
    expect(screen.getByTestId('context-usage-indicator')).not.toHaveTextContent('21%')
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('7%')
    })

    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    const popover = await screen.findByTestId('context-usage-popover')
    // The panel headlines the *remaining* window, so session-2's 7% used reads as 93% here.
    expect(popover).toHaveTextContent('93%')
    // session-2 fixture reuses the same model string as session-1; the meter
    // percentage is the session-isolation signal under test.
    expect(popover).not.toHaveTextContent('79%')
  })

  it('forces a fresh inspection when refreshNonce bumps after a compaction (#743)', async () => {
    // First request hangs — simulates an auto refresh that started just
    // before the compact boundary and would resolve with pre-compact data.
    const first = deferred<typeof baseInspection>()
    sessionsApiMock.getInspection
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({
        ...baseInspection,
        context: { ...baseInspection.context, totalTokens: 9_000, percentage: 5 },
      })

    const { rerender } = render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        refreshNonce={0}
      />,
    )

    await act(async () => {
      await Promise.resolve()
    })
    expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)

    rerender(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        refreshNonce={1}
      />,
    )

    // The forced refresh bypasses both the auto-refresh throttle and the
    // in-flight request reuse.
    await waitFor(() => {
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)
    })
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('5%')
    })
  })

  it('retries the forced refresh once when it fails right after compaction (#743)', async () => {
    vi.useFakeTimers()
    try {
      sessionsApiMock.getInspection
        .mockResolvedValueOnce(baseInspection)
        .mockRejectedValueOnce(new Error('Request timed out after 30s'))
        .mockResolvedValueOnce({
          ...baseInspection,
          context: { ...baseInspection.context, totalTokens: 9_000, percentage: 5 },
        })

      const { rerender } = render(
        <ContextUsageIndicator
          sessionId="session-1"
          chatState="idle"
          messageCount={1}
          refreshNonce={0}
        />,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(1)

      rerender(
        <ContextUsageIndicator
          sessionId="session-1"
          chatState="idle"
          messageCount={1}
          refreshNonce={1}
        />,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(2)

      // The CLI was still busy and the forced refresh failed — one delayed
      // retry recovers the meter instead of leaving the stale percentage.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000)
      })
      expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['history rows', 'streaming state'] as const)(
    'keeps the boundary retry when %s change before the forced request fails',
    async (change) => {
      vi.useFakeTimers()
      try {
        const failed = deferred<typeof baseInspection>()
        sessionsApiMock.getInspection
          .mockResolvedValueOnce(baseInspection)
          .mockReturnValueOnce(failed.promise)
        // The active meter now retries after three seconds as well. Keep
        // that poll unavailable so this still exercises the boundary retry.
        if (change === 'streaming state') sessionsApiMock.getInspection.mockResolvedValueOnce({
          active: true, status: baseInspection.status, errors: { context: 'CLI still settling' },
        })
        sessionsApiMock.getInspection.mockResolvedValueOnce({ ...baseInspection, context: { ...baseInspection.context, percentage: 5 } })
        const initialState = change === 'history rows' ? 'idle' as const : 'thinking' as const
        const { rerender } = render(
          <ContextUsageIndicator sessionId="session-1" chatState={initialState} messageCount={1} refreshNonce={0} />,
        )
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })
        rerender(<ContextUsageIndicator sessionId="session-1" chatState={initialState} messageCount={1} refreshNonce={1} />)
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })

        // History hydration and the next streaming frame do not supersede the
        // compact/runtime boundary that still needs its failed request retried.
        rerender(<ContextUsageIndicator
          sessionId="session-1"
          chatState={change === 'streaming state' ? 'streaming' : initialState}
          messageCount={change === 'history rows' ? 2 : 1}
          refreshNonce={1}
        />)
        await act(async () => {
          failed.resolve({ active: true, status: baseInspection.status, errors: { context: 'CLI not ready' } } as never)
          await failed.promise
          await vi.advanceTimersByTimeAsync(5_000)
        })
        expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(change === 'streaming state' ? 4 : 3)
        expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('5%')
      } finally {
        vi.useRealTimers()
      }
    },
  )

  it.each(['session', 'model', 'unmount'] as const)(
    'cancels a boundary retry when its %s changes',
    async (change) => {
      vi.useFakeTimers()
      try {
        const failed = deferred<typeof baseInspection>()
        sessionsApiMock.getInspection.mockResolvedValueOnce(baseInspection).mockReturnValueOnce(failed.promise)
        const { rerender, unmount } = render(
          <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} refreshNonce={0} />,
        )
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })
        rerender(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} refreshNonce={1} />)
        await act(async () => { await vi.advanceTimersByTimeAsync(0) })
        if (change === 'unmount') unmount()
        else if (change === 'session') rerender(
          <ContextUsageIndicator sessionId="unused-session" chatState="idle" messageCount={0} />,
        )
        else {
          sessionsApiMock.getInspection.mockResolvedValueOnce(baseInspection)
          rerender(<ContextUsageIndicator
            sessionId="session-1" chatState="idle" messageCount={1} refreshNonce={1} runtimeSelectionKey="replacement:model"
          />)
        }
        await act(async () => {
          failed.resolve({ active: true, status: baseInspection.status, errors: { context: 'CLI not ready' } } as never)
          await failed.promise
          await vi.advanceTimersByTimeAsync(5_000)
        })
        expect(sessionsApiMock.getInspection).toHaveBeenCalledTimes(change === 'model' ? 3 : 2)
      } finally {
        vi.useRealTimers()
      }
    },
  )
})

describe('ContextUsageIndicator touch target', () => {
  afterEach(() => {
    cleanup()
    runtimeMocks.isMobileViewport = false
    runtimeMocks.isDesktopRuntime = false
  })

  // `compact` is also true on the desktop composer, which narrows for the right
  // panel rather than for touch — so it cannot be the signal that grows this
  // trigger. On the phone shell it sits between two 44px buttons.
  it('keeps the desktop trigger at the 28px toolbar height even when the composer is compact', () => {
    sessionsApiMock.getInspection.mockResolvedValue(baseInspection)

    render(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} compact />)

    const trigger = screen.getByTestId('context-usage-indicator')
    expect(trigger).toHaveClass('h-7')
    expect(trigger).not.toHaveClass('h-11')
  })

  it('grows the trigger to the 44px touch target on the browser H5 shell', () => {
    sessionsApiMock.getInspection.mockResolvedValue(baseInspection)
    runtimeMocks.isMobileViewport = true

    render(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} compact />)

    const trigger = screen.getByTestId('context-usage-indicator')
    expect(trigger).toHaveClass('h-11', 'w-11')
    expect(trigger).not.toHaveClass('h-7')
  })

  it('leaves the desktop shell alone on a narrow Electron window', () => {
    sessionsApiMock.getInspection.mockResolvedValue(baseInspection)
    runtimeMocks.isMobileViewport = true
    runtimeMocks.isDesktopRuntime = true

    render(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} compact />)

    expect(screen.getByTestId('context-usage-indicator')).toHaveClass('h-7')
  })
})

describe('ContextUsageIndicator presentation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useSettingsStore.setState({ locale: 'en' })
    runtimeMocks.isMobileViewport = false
    runtimeMocks.isDesktopRuntime = false
    sessionsApiMock.getInspection.mockResolvedValue(baseInspection)
    // jsdom reports zero-size rects; give the trigger a real anchor so the
    // portalled popover can compute a non-null position on open.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 700,
      y: 500,
      top: 500,
      left: 700,
      right: 780,
      bottom: 532,
      width: 80,
      height: 32,
      toJSON: () => ({}),
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('opens a body-portalled popover on desktop click and closes on outside press', async () => {
    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })
    const trigger = screen.getByTestId('context-usage-indicator')
    expect(trigger).toHaveClass('h-7')
    // The desktop toolbar shows the ring and the percentage side by side; the
    // number is visible text in mono 11, not just the accessible name.
    const percent = within(trigger).getByText('21%')
    expect(percent).not.toHaveClass('sr-only')
    expect(percent).toHaveClass('font-mono', 'text-[11px]')
    expect(within(trigger).getByTestId('context-usage-ring')).toBeInTheDocument()
    expect(screen.queryByTestId('context-usage-popover')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    const popover = await screen.findByTestId('context-usage-popover')
    expect(popover).toBeInTheDocument()
    expect(popover).toHaveTextContent('kimi-k2.6')
    // The category list is collapsed behind the breakdown toggle; the segmented bar is the
    // always-visible summary of the same data.
    expect(popover).not.toHaveTextContent('Messages')
    // 42,000 of 200,000 is 21% of the track, in the brand color — not an empty grey bar.
    const fill = screen.getByTestId('context-usage-fill')
    expect(fill).toHaveStyle({ width: '21%' })
    expect(fill.className).toContain('bg-[var(--color-brand)]')
    expect(screen.getByTestId('context-segmented-bar')).toHaveAttribute('aria-valuenow', '21')
    expect(document.body.contains(popover)).toBe(true)
    expect(screen.queryByTestId('context-usage-sheet')).not.toBeInTheDocument()

    fireEvent.pointerDown(document.body)
    await waitFor(() => {
      expect(screen.queryByTestId('context-usage-popover')).not.toBeInTheDocument()
    })
  })

  it('reveals the category breakdown only after expanding its toggle', async () => {
    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    const popover = await screen.findByTestId('context-usage-popover')
    const toggle = await screen.findByTestId('context-breakdown-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(popover).not.toHaveTextContent('Messages')

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(popover).toHaveTextContent('Messages')
    expect(popover).toHaveTextContent('42,000')
  })

  it('fills the meter from used tokens, not from a category color', async () => {
    sessionsApiMock.getInspection.mockResolvedValue({
      ...baseInspection,
      context: {
        ...baseInspection.context,
        // What the CLI actually sends: a terminal theme key, which is not a CSS color.
        categories: [{ name: 'Messages', tokens: 20_000, color: 'purple_FOR_SUBAGENTS_ONLY' }],
        totalTokens: 172_787,
        rawMaxTokens: 1_000_000,
        percentage: 17,
      },
    })

    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('17%')
    })
    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    await screen.findByTestId('context-usage-popover')

    const fill = screen.getByTestId('context-usage-fill')
    expect(fill).toHaveStyle({ width: '17.2787%' })
    expect(fill).not.toHaveAttribute('style', expect.stringContaining('purple_FOR_SUBAGENTS_ONLY'))
  })

  it('says where the session compacts on its own, and says nothing when it does not report it', async () => {
    sessionsApiMock.getInspection.mockResolvedValue({
      ...baseInspection,
      context: { ...baseInspection.context, rawMaxTokens: 1_000_000, autoCompactThreshold: 967_000 },
    })
    const { unmount } = render(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />)
    await waitFor(() => expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%'))
    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    expect(await screen.findByTestId('context-auto-compact')).toHaveTextContent('Compacts automatically at about 967,000')
    unmount()

    useContextUsageStore.setState({ bySession: {} })
    sessionsApiMock.getInspection.mockResolvedValue(baseInspection)
    render(<ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />)
    await waitFor(() => expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%'))
    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    await screen.findByTestId('context-usage-popover')
    expect(screen.queryByTestId('context-auto-compact')).not.toBeInTheDocument()
  })

  it('uses the bottom sheet when the composer is compact (Workbench / narrow column)', async () => {
    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
        compact
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    expect(await screen.findByTestId('context-usage-sheet')).toBeInTheDocument()
    expect(screen.getByTestId('context-usage-details')).toHaveAttribute('data-variant', 'sheet')
    expect(screen.queryByTestId('context-usage-popover')).not.toBeInTheDocument()
  })

  it('uses the bottom sheet on the browser H5 shell even when not compact', async () => {
    runtimeMocks.isMobileViewport = true

    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    fireEvent.click(screen.getByTestId('context-usage-indicator'))
    expect(await screen.findByTestId('context-usage-sheet')).toBeInTheDocument()
    expect(screen.queryByTestId('context-usage-popover')).not.toBeInTheDocument()
  })

  it.each([
    {
      locale: 'en' as const,
      expectedTitle: 'Context: 30% used · 70% remaining',
      expectedAria: 'Context usage 30%',
      expectedSummary: 'Used 312,580 (30%) · Window 1,048,576',
    },
    {
      locale: 'zh' as const,
      expectedTitle: '上下文已用 30% · 剩余 70%',
      expectedAria: '上下文用量 30%',
      expectedSummary: '已使用 312,580 (30%) · 窗口 1,048,576',
    },
  ])('clarifies used vs remaining percentages on trigger tooltip and details card in $locale (#2079)', async ({
    locale,
    expectedTitle,
    expectedAria,
    expectedSummary,
  }) => {
    useSettingsStore.setState({ locale })
    sessionsApiMock.getInspection.mockResolvedValue({
      ...baseInspection,
      context: {
        ...baseInspection.context,
        totalTokens: 312_580,
        maxTokens: 1_048_576,
        rawMaxTokens: 1_048_576,
        percentage: 30,
      },
    })

    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )

    const trigger = screen.getByTestId('context-usage-indicator')
    await waitFor(() => {
      expect(within(trigger).getByText('30%')).toBeInTheDocument()
    })
    expect(trigger).toHaveAttribute('title', expectedTitle)
    expect(trigger).toHaveAttribute('aria-label', expectedAria)

    fireEvent.click(trigger)
    const popover = await screen.findByTestId('context-usage-popover')
    expect(within(popover).getByTestId('context-remaining')).toHaveTextContent('70%')
    expect(within(popover).getByTestId('context-usage-summary')).toHaveTextContent(expectedSummary)
  })

  it('falls back trigger title to the non-ready aria label while loading or unavailable (#2079)', async () => {
    sessionsApiMock.getInspection.mockImplementationOnce(() => new Promise(() => {}))

    const { unmount } = render(
      <ContextUsageIndicator
        sessionId="session-loading"
        chatState="thinking"
        messageCount={1}
      />,
    )

    const loadingTrigger = screen.getByTestId('context-usage-indicator')
    expect(loadingTrigger).toHaveAttribute('aria-label', 'Context usage loading')
    expect(loadingTrigger).toHaveAttribute('title', 'Context usage loading')
    unmount()

    useSettingsStore.setState({ locale: 'zh' })
    sessionsApiMock.getInspection.mockResolvedValueOnce({
      active: true,
      status: baseInspection.status,
      errors: { context: 'unavailable' },
    })

    render(
      <ContextUsageIndicator
        sessionId="session-unavailable"
        chatState="idle"
        messageCount={1}
      />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveAttribute('title', '上下文用量不可用')
    })
    expect(screen.getByTestId('context-usage-indicator')).toHaveAttribute('aria-label', '上下文用量不可用')
  })

  it.each([
    { percentage: 0, used: '0%', remaining: '100%' },
    { percentage: 100, used: '100%', remaining: '0%' },
    { percentage: 0.4, used: '0.4%', remaining: '99.6%' },
    { percentage: 2.4, used: '2.4%', remaining: '97.6%' },
    { percentage: 30.5, used: '31%', remaining: '69%' },
    { percentage: 99.6, used: '100%', remaining: '0%' },
  ])('keeps used and remaining percentages exact complements for $percentage% (#2079)', async ({
    percentage,
    used,
    remaining,
  }) => {
    sessionsApiMock.getInspection.mockResolvedValue({
      ...baseInspection,
      context: {
        ...baseInspection.context,
        totalTokens: 50_000,
        maxTokens: 200_000,
        rawMaxTokens: 200_000,
        percentage,
      },
    })

    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )

    const trigger = screen.getByTestId('context-usage-indicator')
    await waitFor(() => {
      expect(within(trigger).getByText(used)).toBeInTheDocument()
    })
    expect(trigger).toHaveAttribute('title', `Context: ${used} used · ${remaining} remaining`)

    fireEvent.click(trigger)
    const popover = await screen.findByTestId('context-usage-popover')
    expect(within(popover).getByTestId('context-remaining')).toHaveTextContent(remaining)
    expect(within(popover).getByTestId('context-usage-summary')).toHaveTextContent(`Used 50,000 (${used}) · Window 200,000`)
  })

  it('withholds percentages consistently across trigger, tooltip, headline, and summary when rawMaxTokens is 0 (#2079)', async () => {
    sessionsApiMock.getInspection.mockResolvedValue({
      ...baseInspection,
      context: {
        ...baseInspection.context,
        totalTokens: 5_000,
        maxTokens: 0,
        rawMaxTokens: 0,
        percentage: 0,
      },
    })

    render(
      <ContextUsageIndicator
        sessionId="session-1"
        chatState="idle"
        messageCount={1}
      />,
    )

    const trigger = screen.getByTestId('context-usage-indicator')
    await waitFor(() => {
      expect(trigger).toHaveAttribute('aria-label', 'Context')
    })
    expect(within(trigger).getByText('--')).toBeInTheDocument()
    expect(trigger).toHaveAttribute('title', 'Context')
    expect(within(trigger).getByTestId('context-usage-ring').querySelectorAll('circle')).toHaveLength(1)

    fireEvent.click(trigger)
    const popover = await screen.findByTestId('context-usage-popover')
    expect(within(popover).getByTestId('context-remaining')).toHaveTextContent('--')
    expect(within(popover).queryByTestId('context-segmented-bar')).not.toBeInTheDocument()
    const summary = within(popover).getByTestId('context-usage-summary')
    expect(summary).toHaveTextContent('Used 5,000 · Window --')
    expect(summary).not.toHaveTextContent('(0%)')
  })

  it('interpolates contextIndicator.tooltip used and remaining placeholders across all 5 locales (#2079)', () => {
    for (const locale of ['en', 'zh', 'zh-TW', 'jp', 'kr'] as const) {
      const text = translate(locale, 'contextIndicator.tooltip', { used: '30%', remaining: '70%' })
      expect(text, `${locale} tooltip missing translation`).not.toBe('contextIndicator.tooltip')
      expect(text, `${locale} tooltip missing used%`).toContain('30%')
      expect(text, `${locale} tooltip missing remaining%`).toContain('70%')
      expect(text, `${locale} tooltip left unreplaced placeholder`).not.toMatch(/\{used\}|\{remaining\}/)
    }
  })
})

describe('ContextUsageIndicator session usage', () => {
  const usageInspection = (usage: Record<string, unknown>) => ({
    active: true,
    status: baseInspection.status,
    context: baseInspection.context,
    usage,
  })

  const baseUsage = {
    source: 'current_process' as const,
    totalCostUSD: 1.23,
    costDisplay: '$1.23',
    hasUnknownModelCost: false,
    totalAPIDuration: 42_000,
    totalDecodeDuration: 12_000,
    totalTtftDuration: 3_000,
    totalTtftCount: 2,
    lastTtftDuration: 1_200,
    totalDuration: 300,
    totalLinesAdded: 0,
    totalLinesRemoved: 0,
    totalInputTokens: 1_000,
    totalOutputTokens: 2_400,
    totalCacheReadInputTokens: 9_000,
    totalCacheCreationInputTokens: 0,
    totalWebSearchRequests: 0,
    models: [],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    runtimeMocks.isMobileViewport = false
    runtimeMocks.isDesktopRuntime = false
    useSettingsStore.setState({ locale: 'en' })
    sessionsApiMock.getInspection.mockResolvedValue(baseInspection)
    sessionsApiMock.getSessionUsage.mockResolvedValue(usageInspection(baseUsage))
  })

  afterEach(() => {
    cleanup()
  })

  it('does not poll session usage while the breakdown is closed', async () => {
    render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )

    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    // The poll is a per-open cost. Fetching for a panel nobody opened would put a CLI control
    // round-trip on every session for no visible benefit.
    expect(sessionsApiMock.getSessionUsage).not.toHaveBeenCalled()
  })

  it('renders lifetime totals once the breakdown opens', async () => {
    render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })

    fireEvent.click(screen.getByTestId('context-usage-indicator'))

    // Cache reads stay in the hit-rate row; they are not a separate headline.
    expect(await screen.findByTestId('session-cache-hit')).toHaveTextContent('90.0%')
    // 2400 output / 42s API time, including prefill — not the 12s decode span (200 tok/s).
    expect(screen.getByTestId('session-speed')).toHaveTextContent('57')
    expect(screen.getByTestId('session-speed')).toHaveTextContent('tok/s')
    // 3000ms TTFT summed across 2 requests -> 1.5s average, with tooltip surfacing avg + latest + count.
    expect(screen.getByTestId('session-ttft')).toHaveTextContent('1.5s')
    expect(screen.getByTestId('session-ttft')).toHaveAttribute('title', 'Avg TTFT 1.5s · Latest 1.2s (2 requests)')
    expect(screen.queryByTestId('session-ttft-detail')).not.toBeInTheDocument()
    expect(screen.getByTestId('session-cost')).toHaveTextContent('$1.23')
    expect(sessionsApiMock.getSessionUsage).toHaveBeenCalledWith('session-1', expect.anything())
  })

  it('renders TTFT detail subline inside the mobile sheet so touch users see latest TTFT without hover', async () => {
    runtimeMocks.isMobileViewport = true
    try {
      render(
        <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
      )
      await waitFor(() => {
        expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
      })
      fireEvent.click(screen.getByTestId('context-usage-indicator'))

      expect(await screen.findByTestId('session-ttft')).toHaveTextContent('1.5s')
      expect(screen.getByTestId('session-ttft-detail')).toHaveTextContent('Avg TTFT 1.5s · Latest 1.2s (2 requests)')
    } finally {
      runtimeMocks.isMobileViewport = false
    }
  })

  it('withholds the TTFT reading when totalTtftCount is zero or absent', async () => {
    sessionsApiMock.getSessionUsage.mockResolvedValue(usageInspection({
      ...baseUsage,
      totalTtftDuration: 3_000,
      totalTtftCount: 0,
      lastTtftDuration: null,
    }))

    render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })
    fireEvent.click(screen.getByTestId('context-usage-indicator'))

    expect(await screen.findByTestId('session-ttft')).toHaveTextContent('--')
    expect(screen.getByTestId('session-ttft')).not.toHaveAttribute('title')
  })

  it('renders live TTFT mid-turn even before final turn tokens settle', async () => {
    sessionsApiMock.getSessionUsage.mockResolvedValue(usageInspection({
      ...baseUsage,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadInputTokens: 0,
      totalAPIDuration: 0,
      totalDecodeDuration: 0,
      totalTtftDuration: 640,
      totalTtftCount: 1,
      lastTtftDuration: 640,
    }))

    render(
      <ContextUsageIndicator sessionId="session-1" chatState="thinking" messageCount={1} />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })
    fireEvent.click(screen.getByTestId('context-usage-indicator'))

    expect(await screen.findByTestId('session-ttft')).toHaveTextContent('640ms')
    expect(screen.getByTestId('session-ttft')).toHaveAttribute('title', 'Time to first token 640ms (1 request)')
    expect(screen.getByTestId('session-speed')).toHaveTextContent('--')
  })

  it('never reports a partial cache as a perfect one', async () => {
    sessionsApiMock.getSessionUsage.mockResolvedValue(usageInspection({
      ...baseUsage,
      totalInputTokens: 4,
      totalCacheReadInputTokens: 9_996,
    }))

    render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })
    fireEvent.click(screen.getByTestId('context-usage-indicator'))

    expect(await screen.findByTestId('session-cache-hit')).toHaveTextContent('99.96%')
    expect(screen.getByTestId('session-cache-hit')).not.toHaveTextContent('100%')
  })

  it('withholds the speed reading when the session reported no API duration', async () => {
    // Transcript-sourced usage has no request timing. Showing a number here would mean
    // dividing by session wall clock, which includes tool execution.
    sessionsApiMock.getSessionUsage.mockResolvedValue(usageInspection({
      ...baseUsage,
      totalAPIDuration: 0,
      totalDecodeDuration: 0,
    }))

    render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })
    fireEvent.click(screen.getByTestId('context-usage-indicator'))

    expect(await screen.findByTestId('session-speed')).toHaveTextContent('--')
    expect(screen.getByTestId('session-speed')).not.toHaveTextContent('tok/s')
  })

  it('hides the block entirely for a session that has produced nothing', async () => {
    sessionsApiMock.getSessionUsage.mockResolvedValue(usageInspection({
      ...baseUsage,
      totalInputTokens: 0,
      totalOutputTokens: 0,
      totalCacheReadInputTokens: 0,
      totalDecodeDuration: 0,
      totalTtftDuration: 0,
      totalTtftCount: 0,
      lastTtftDuration: null,
    }))

    render(
      <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
    )
    await waitFor(() => {
      expect(screen.getByTestId('context-usage-indicator')).toHaveTextContent('21%')
    })
    fireEvent.click(screen.getByTestId('context-usage-indicator'))

    await screen.findByTestId('context-usage-popover')
    // An all-zero row would read as a measurement rather than an absence.
    expect(screen.queryByTestId('session-speed')).not.toBeInTheDocument()
    expect(screen.queryByTestId('session-ttft')).not.toBeInTheDocument()
    expect(screen.queryByTestId('session-cache-hit')).not.toBeInTheDocument()
    expect(screen.queryByTestId('session-cost')).not.toBeInTheDocument()
  })

  it('does not stack polls behind a request that has not answered yet', async () => {
    vi.useFakeTimers()
    try {
      // A stuck CLI control: the request never settles, so every tick would pile another
      // round-trip on top of it if the timer were the only gate.
      sessionsApiMock.getSessionUsage.mockImplementation(() => new Promise(() => {}))

      render(
        <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      // Three poll intervals, including the one that fires while the first request is open.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_000)
      })

      expect(sessionsApiMock.getSessionUsage).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('polls while open and stops when the panel closes', async () => {
    vi.useFakeTimers()
    try {
      render(
        <ContextUsageIndicator sessionId="session-1" chatState="idle" messageCount={1} />,
      )
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })

      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0)
      })
      expect(sessionsApiMock.getSessionUsage).toHaveBeenCalledTimes(1)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_000)
      })
      expect(sessionsApiMock.getSessionUsage.mock.calls.length).toBeGreaterThanOrEqual(3)

      const callsWhileOpen = sessionsApiMock.getSessionUsage.mock.calls.length
      fireEvent.click(screen.getByTestId('context-usage-indicator'))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(9_000)
      })

      // Nothing keeps ticking after the popover is dismissed — the timer is owned by the
      // open state, not by the component's lifetime.
      expect(sessionsApiMock.getSessionUsage.mock.calls.length).toBe(callsWhileOpen)
    } finally {
      vi.useRealTimers()
    }
  })
})
