import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { Brain, FileText, SquareTerminal } from 'lucide-react'
import { ActivityLiveFeed, ThinkingLiveFeed } from './ActivityLiveFeed'
import { ThinkingBlock } from './ThinkingBlock'
import type { LiveActivityFeedSnapshot } from './activityGroupModel'
import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'

function makeSnapshot(overrides: Partial<LiveActivityFeedSnapshot> = {}): LiveActivityFeedSnapshot {
  return {
    prev: {
      stepKey: 'tool-read-1',
      kind: 'tool',
      action: 'Read',
      detail: 'StatusBarController.swift',
      detailMono: true,
      icon: FileText,
      durationMs: 14,
    },
    curr: {
      stepKey: 'tool-bash-2',
      kind: 'tool',
      action: 'Run',
      detail: 'swift test --parallel',
      detailMono: true,
      icon: SquareTerminal,
      isStreamingThinking: false,
    },
    isWaitingGap: false,
    ...overrides,
  }
}

describe('ActivityLiveFeed (V1-A)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-08T00:00:00Z'))
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState({ sessions: {} })
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    useChatStore.setState({ sessions: {} })
  })

  it('renders the 2-row V1-A cascade with 1.5px rail drop, finished previous row, and active shimmer row', () => {
    const onExpand = vi.fn()
    render(<ActivityLiveFeed snapshot={makeSnapshot()} stepCount={4} onExpand={onExpand} />)

    const feed = screen.getByTestId('activity-live-feed')
    const prevRow = feed.querySelector('[data-activity-live-prev="true"]')
    const currRow = feed.querySelector('[data-activity-live-label="true"]')
    const railDrop = feed.querySelector('[data-activity-rail-drop]')

    expect(prevRow).toHaveTextContent('Read')
    expect(prevRow).toHaveTextContent('StatusBarController.swift')
    expect(prevRow).toHaveTextContent('14ms')
    expect(currRow).toHaveTextContent('Run')
    expect(currRow).toHaveTextContent('swift test --parallel')
    expect(currRow?.querySelector('.codex-shimmer-text')).toHaveTextContent('Run')
    expect(railDrop).toHaveAttribute('data-pulse', 'a')

    fireEvent.click(feed)
    expect(onExpand).toHaveBeenCalledTimes(1)
  })

  it('flips cascade parity only on new step keys and throttles rapid rail pulses', () => {
    const initial = makeSnapshot({
      curr: {
        stepKey: 'think-1',
        kind: 'thinking',
        action: 'Thinking',
        detail: 'Checking display observer',
        detailMono: false,
        icon: Brain,
        isStreamingThinking: true,
      },
    })
    const { rerender } = render(<ActivityLiveFeed snapshot={initial} stepCount={2} onExpand={() => {}} />)

    const feed = screen.getByTestId('activity-live-feed')
    const railDrop = () => feed.querySelector('[data-activity-rail-drop]')
    const currRow = () => feed.querySelector('[data-activity-live-label="true"]')

    expect(railDrop()).toHaveAttribute('data-pulse', 'a')
    expect(currRow()).not.toHaveAttribute('data-cascade')
    expect(currRow()?.querySelector('.activity-live-cursor')).not.toBeNull()

    // Streaming delta within the same thinking step inside the throttle window:
    // must not re-cascade or strobe-pulse.
    vi.advanceTimersByTime(150)
    rerender(
      <ActivityLiveFeed
        snapshot={makeSnapshot({
          curr: {
            stepKey: 'think-1',
            kind: 'thinking',
            action: 'Thinking',
            detail: 'Checking display observer and visibleFrame offset cache on DPI switch',
            detailMono: false,
            icon: Brain,
            isStreamingThinking: true,
          },
        })}
        stepCount={2}
        onExpand={() => {}}
      />,
    )
    expect(railDrop()).toHaveAttribute('data-pulse', 'a')
    expect(currRow()).not.toHaveAttribute('data-cascade')

    // After throttle window expires, next step cascades cleanly and flips rail pulse parity.
    vi.advanceTimersByTime(600)
    rerender(<ActivityLiveFeed snapshot={makeSnapshot()} stepCount={3} onExpand={() => {}} />)
    expect(railDrop()).toHaveAttribute('data-pulse', 'b')
    expect(currRow()).toHaveAttribute('data-cascade', 'a')
  })

  it('suppresses rail drop pulse during an inter-step waiting gap while preserving the previous completed row', () => {
    const waiting = makeSnapshot({
      curr: {
        stepKey: 'waiting:4',
        kind: 'waiting',
        action: 'Waiting for next step…',
        detail: '',
        detailMono: false,
        icon: Brain,
        isStreamingThinking: false,
      },
      isWaitingGap: true,
    })
    render(<ActivityLiveFeed snapshot={waiting} stepCount={4} onExpand={() => {}} />)

    const feed = screen.getByTestId('activity-live-feed')
    expect(feed.querySelector('[data-activity-rail-drop]')).not.toHaveAttribute('data-pulse')
    expect(feed.querySelector('[data-activity-live-prev="true"]')).toHaveTextContent('StatusBarController.swift')
    expect(feed.querySelector('[data-activity-live-label="true"]')).toHaveTextContent('Waiting for next step…')
  })

  it('omits the previous row and renders a min-h-9 button in singleRow (phone sheet) mode', () => {
    render(<ActivityLiveFeed snapshot={makeSnapshot()} stepCount={4} singleRow onExpand={() => {}} />)

    const feed = screen.getByTestId('activity-live-feed')
    expect(feed.tagName).toBe('BUTTON')
    expect(feed).toHaveAttribute('type', 'button')
    expect(feed).toHaveClass('min-h-9')
    expect(feed.querySelector('[data-activity-live-prev="true"]')).toBeNull()
    expect(feed.querySelector('[data-activity-live-label="true"]')).toHaveTextContent('swift test --parallel')
  })

  it('surfaces live token count from chatStore without requiring parent props', () => {
    useChatStore.setState({
      sessions: {
        'sess-live': {
          streamingResponseChars: 8_000,
        } as never,
      },
    })

    render(
      <ActivityLiveFeed
        snapshot={makeSnapshot()}
        stepCount={4}
        sessionId="sess-live"
        onExpand={() => {}}
      />,
    )

    expect(screen.getByTestId('activity-live-feed').querySelector('[data-activity-live-tokens]')).toHaveTextContent('↓ 2k')

    act(() => {
      useChatStore.setState({
        sessions: {
          'sess-live': {
            streamingResponseChars: 8_400,
          } as never,
        },
      })
    })

    expect(screen.getByTestId('activity-live-feed').querySelector('[data-activity-live-tokens]')).toHaveTextContent('↓ 2.1k')
  })
})

describe('ThinkingLiveFeed (V1-A)', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
  })

  afterEach(() => {
    cleanup()
  })

  it('renders the latest 2 thinking lines with blinking cursor and triggers expand on click', () => {
    const onExpand = vi.fn()
    render(
      <ThinkingLiveFeed
        lines={['Checking StatusBarController.swift', 'Found stale visibleFrame cache']}
        onExpand={onExpand}
      />,
    )

    const feed = screen.getByTestId('thinking-live-feed')
    expect(feed.tagName).toBe('BUTTON')
    expect(feed).toHaveAttribute('type', 'button')
    expect(feed.querySelector('[data-thinking-live-prev="true"]')).toHaveTextContent('Checking StatusBarController.swift')
    expect(feed.querySelector('[data-thinking-live-curr="true"]')).toHaveTextContent('Found stale visibleFrame cache')
    expect(feed.querySelector('.activity-live-cursor')).not.toBeNull()

    fireEvent.click(feed)
    expect(onExpand).toHaveBeenCalledTimes(1)
  })

  it('uses singleRow min-h-9 button when ThinkingBlock renders in touch/mobile viewport', () => {
    document.documentElement.setAttribute('data-touch-h5', 'true')
    try {
      render(
        <ThinkingBlock
          isActive
          content={'Checking StatusBarController.swift\nFound stale visibleFrame cache'}
        />,
      )
      const feed = screen.getByTestId('thinking-live-feed')
      expect(feed.tagName).toBe('BUTTON')
      expect(feed).toHaveClass('min-h-9')
      expect(feed.querySelector('[data-thinking-live-prev="true"]')).toBeNull()
      expect(feed.querySelector('[data-thinking-live-curr="true"]')).toHaveTextContent('Found stale visibleFrame cache')
    } finally {
      document.documentElement.removeAttribute('data-touch-h5')
    }
  })
})
