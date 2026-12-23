import { describe, expect, test } from 'bun:test'
import type { ServerMessage } from '../ws/events.js'
import type { SourceChange } from './localIndex/coordinator.js'
import {
  createTranscriptChangeNotifier,
  TRANSCRIPT_CHANGE_NOTIFY_WINDOW_MS,
} from './transcriptChangeNotifier.js'

type Timer = { callback: () => void; delayMs: number; cleared: boolean }

function createHarness(options: { liveSessions?: Set<string> } = {}) {
  const timers: Timer[] = []
  const delivered: Array<{ sessionId: string; message: ServerMessage }> = []
  const live = options.liveSessions ?? new Set<string>()
  const notifier = createTranscriptChangeNotifier({
    deliver: (sessionId, message) => {
      delivered.push({ sessionId, message })
      return true
    },
    isSessionTurnLive: (sessionId) => live.has(sessionId),
    setTimer: (callback, delayMs) => {
      const timer: Timer = { callback, delayMs, cleared: false }
      timers.push(timer)
      return timer as unknown as ReturnType<typeof setTimeout>
    },
    clearTimer: (timer) => {
      ;(timer as unknown as Timer).cleared = true
    },
  })
  const runOpenTimer = () => {
    const open = timers.find((timer) => !timer.cleared)
    if (!open) return
    open.cleared = true
    open.callback()
  }
  return { notifier, timers, delivered, runOpenTimer, live }
}

function change(sessionId: string, messageCount = 2): SourceChange {
  return { sessionId, modifiedAt: '2026-01-01T00:00:00.000Z', messageCount }
}

describe('transcript change notifier', () => {
  test('coalesces a burst per session into one hint after one window', () => {
    const harness = createHarness()
    harness.notifier.notify([change('session-a', 1)])
    harness.notifier.notify([change('session-a', 2)])
    harness.notifier.notify([change('session-b', 5)])

    expect(harness.timers).toHaveLength(1)
    expect(harness.timers[0]!.delayMs).toBe(TRANSCRIPT_CHANGE_NOTIFY_WINDOW_MS)
    expect(harness.notifier.getPendingCount()).toBe(2)

    harness.runOpenTimer()

    expect(harness.delivered.map((entry) => entry.sessionId).sort()).toEqual(['session-a', 'session-b'])
    // The newest count wins so a client that refetches never sees a regression.
    expect(harness.delivered.find((entry) => entry.sessionId === 'session-a')?.message).toMatchObject({
      type: 'session_transcript_changed',
      sessionId: 'session-a',
      messageCount: 2,
    })
    expect(harness.notifier.getPendingCount()).toBe(0)
  })

  test('the window does not reset on later changes, so a long CLI turn still reports early', () => {
    const harness = createHarness()
    harness.notifier.notify([change('session-a')])
    harness.notifier.notify([change('session-a')])
    harness.notifier.notify([change('session-a')])
    expect(harness.timers).toHaveLength(1)
  })

  test('drops hints for a session whose turn this server is already streaming', () => {
    const harness = createHarness({ liveSessions: new Set(['session-running']) })
    harness.notifier.notify([change('session-running'), change('session-idle')])
    harness.runOpenTimer()

    expect(harness.delivered.map((entry) => entry.sessionId)).toEqual(['session-idle'])
  })

  test('a live-turn check happens at flush time, not at notify time', () => {
    const harness = createHarness()
    harness.notifier.notify([change('session-a')])
    harness.live.add('session-a')
    harness.runOpenTimer()
    expect(harness.delivered).toEqual([])
  })

  test('a failing delivery does not strand the rest of the batch', async () => {
    const delivered: string[] = []
    const notifier = createTranscriptChangeNotifier({
      deliver: (sessionId) => {
        if (sessionId === 'session-a') throw new Error('socket closed')
        delivered.push(sessionId)
        return true
      },
      isSessionTurnLive: () => false,
      setTimer: (callback) => {
        queueMicrotask(callback)
        return 0 as unknown as ReturnType<typeof setTimeout>
      },
      clearTimer: () => {},
    })
    notifier.notify([change('session-a'), change('session-b')])
    await Bun.sleep(0)
    expect(delivered).toEqual(['session-b'])
  })

  test('flushes immediately once the pending map is over budget', () => {
    const harness = createHarness()
    const changes = Array.from({ length: 600 }, (_, index) => change(`session-${index}`))
    harness.notifier.notify(changes)
    // No timer was left open: the over-budget path delivered synchronously.
    expect(harness.timers).toHaveLength(0)
    expect(harness.delivered).toHaveLength(600)
  })

  test('dispose cancels the window and drops pending changes', () => {
    const harness = createHarness()
    harness.notifier.notify([change('session-a')])
    harness.notifier.dispose()
    expect(harness.timers[0]!.cleared).toBe(true)
    expect(harness.notifier.getPendingCount()).toBe(0)
    expect(harness.delivered).toEqual([])
  })
})