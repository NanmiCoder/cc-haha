import { useEffect, useState } from 'react'
import { sessionsApi, type LiveSessionActivity } from '../api/sessions'
import { isDocumentVisible } from './useSessionListAutoRefresh'

export const LIVE_ACTIVITY_POLL_MS = 5_000

export type LiveActivityMap = ReadonlyMap<string, LiveSessionActivity['activityState']>

const EMPTY: LiveActivityMap = new Map()

type Subscriber = (next: LiveActivityMap) => void

const subscribers = new Set<Subscriber>()
let currentActivity: LiveActivityMap = EMPTY
let pollTimer: number | null = null
let activeController: AbortController | null = null
let pollGeneration = 0

function sameLiveActivityMap(a: LiveActivityMap, b: LiveActivityMap): boolean {
  if (a === b) return true
  if (a.size !== b.size) return false
  for (const [id, state] of a) {
    if (b.get(id) !== state) return false
  }
  return true
}

function publishActivity(next: LiveActivityMap): void {
  if (sameLiveActivityMap(currentActivity, next)) return
  currentActivity = next
  for (const listener of subscribers) listener(next)
}

function pollLiveActivity(): void {
  if (subscribers.size === 0 || !isDocumentVisible()) return
  const fetcher = sessionsApi.getLiveStatus
  if (typeof fetcher !== 'function') return
  activeController?.abort()
  const controller = new AbortController()
  activeController = controller
  const generation = pollGeneration
  const request = fetcher(controller.signal)
  if (!request || typeof request.then !== 'function') return
  void request
    .then((response) => {
      if (generation !== pollGeneration || controller.signal.aborted || subscribers.size === 0) return
      const entries = Array.isArray(response?.sessions) ? response.sessions : []
      publishActivity(new Map(entries.map((entry) => [entry.id, entry.activityState])))
    })
    .catch(() => undefined)
}

function startPolling(): void {
  if (pollTimer !== null) return
  pollLiveActivity()
  pollTimer = window.setInterval(pollLiveActivity, LIVE_ACTIVITY_POLL_MS)
  document.addEventListener('visibilitychange', pollLiveActivity)
}

function stopPolling(): void {
  pollGeneration += 1
  activeController?.abort()
  activeController = null
  if (pollTimer !== null) {
    window.clearInterval(pollTimer)
    pollTimer = null
  }
  document.removeEventListener('visibilitychange', pollLiveActivity)
  currentActivity = EMPTY
}

/** Synchronous read of the latest polled server live-status map. */
export function getLiveSessionActivitySnapshot(): LiveActivityMap {
  return currentActivity
}

/** Clear cached live-status state on server switch while keeping active pollers fresh. */
export function resetLiveSessionActivity(): void {
  pollGeneration += 1
  activeController?.abort()
  activeController = null
  publishActivity(EMPTY)
  if (subscribers.size > 0) {
    pollLiveActivity()
  }
}

/**
 * Which sessions the server says are working or waiting right now, across every
 * session — not only the ones this renderer holds an open WebSocket to. Shared
 * across the desktop sidebar, tab bar, and mobile list so multiple subscribers
 * coalesce onto one poll loop.
 *
 * Polls while the page is visible. A failed poll keeps the last answer: one
 * dropped request should not make every badge blink off.
 */
export function useLiveSessionActivity(enabled = true): LiveActivityMap {
  const [activity, setActivity] = useState<LiveActivityMap>(() => (enabled ? currentActivity : EMPTY))

  useEffect(() => {
    if (!enabled) {
      setActivity(EMPTY)
      return
    }
    const listener: Subscriber = (next) => setActivity(next)
    subscribers.add(listener)
    setActivity(currentActivity)
    if (subscribers.size === 1) {
      startPolling()
    }
    return () => {
      subscribers.delete(listener)
      if (subscribers.size === 0) {
        stopPolling()
      }
    }
  }, [enabled])

  return enabled ? activity : EMPTY
}
