/**
 * TranscriptChangeNotifier -- turns local-index reconciliations of transcripts
 * this server does not own into hints for the clients currently watching them.
 *
 * The desktop's realtime contract is connection-bound: a WebSocket only carries
 * events for turns this server runs. A `claude` session in a terminal on the
 * same machine is a filesystem writer instead, so the local index is the only
 * place that observes it. This notifier bridges that gap without shipping
 * transcript content over the socket: REST history stays the single source of
 * truth for rendered rows, and the frame only says "this session moved".
 *
 * Throttling is cumulative, not debouncing: the first change opens a window and
 * later changes inside it are coalesced into the same frame. A CLI turn appends
 * for tens of seconds, and a per-write reset would delay the frame until the
 * turn ended.
 */

import type { ServerMessage } from '../ws/events.js'
import { hasLiveUserTurnForClient, sendToSession } from '../ws/handler.js'
import type { SourceChange } from './localIndex/coordinator.js'

/** One frame per session per window; the window never resets while open. */
export const TRANSCRIPT_CHANGE_NOTIFY_WINDOW_MS = 800
/** Bounds the pending map if a filesystem storm outruns the flush timer. */
export const TRANSCRIPT_CHANGE_PENDING_LIMIT = 512

export type TranscriptChangeNotifierDependencies = {
  deliver?: (sessionId: string, message: ServerMessage) => boolean
  /** Suppresses hints for a session whose turn this server is already streaming. */
  isSessionTurnLive?: (sessionId: string) => boolean
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
}

export type TranscriptChangeNotifier = {
  notify(changes: readonly SourceChange[]): void
  /** Flush now; used by tests and by shutdown so no frame is lost quietly. */
  flush(): void
  getPendingCount(): number
  dispose(): void
}

function toFrame(change: SourceChange): ServerMessage {
  return {
    type: 'session_transcript_changed',
    sessionId: change.sessionId,
    modifiedAt: change.modifiedAt,
    messageCount: change.messageCount,
  }
}

export function createTranscriptChangeNotifier(
  dependencies: TranscriptChangeNotifierDependencies = {},
): TranscriptChangeNotifier {
  const deliver = dependencies.deliver ?? sendToSession
  const isSessionTurnLive = dependencies.isSessionTurnLive ?? hasLiveUserTurnForClient
  const setTimer = dependencies.setTimer ?? ((callback, delayMs) => {
    const timer = setTimeout(callback, delayMs)
    // A pending hint must not hold the process open during shutdown.
    if (typeof timer === 'object' && timer !== null && 'unref' in timer && typeof timer.unref === 'function') {
      timer.unref()
    }
    return timer
  })
  const clearTimer = dependencies.clearTimer ?? ((timer) => clearTimeout(timer))

  // The newest change per session wins: a client refetch reads the whole file,
  // so an older `messageCount` would only make it look like a regression.
  const pending = new Map<string, SourceChange>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const flush = (): void => {
    if (timer) clearTimer(timer)
    timer = undefined
    if (pending.size === 0) return
    const batch = [...pending.values()]
    pending.clear()
    for (const change of batch) {
      // The server is streaming this turn itself; the client already has it and
      // would only reload its own in-flight transcript.
      if (isSessionTurnLive(change.sessionId)) continue
      try {
        deliver(change.sessionId, toFrame(change))
      } catch {
        // A failing socket must not strand the rest of the batch.
      }
    }
  }

  const schedule = (): void => {
    if (timer) return
    timer = setTimer(flush, TRANSCRIPT_CHANGE_NOTIFY_WINDOW_MS)
  }

  return {
    notify(changes) {
      for (const change of changes) {
        if (!change.sessionId) continue
        pending.set(change.sessionId, change)
      }
      if (pending.size === 0) return
      if (pending.size > TRANSCRIPT_CHANGE_PENDING_LIMIT) {
        // Over budget means the timer is not keeping up; deliver what we have
        // instead of growing the map.
        flush()
        return
      }
      schedule()
    },
    flush,
    getPendingCount() {
      return pending.size
    },
    dispose() {
      if (timer) clearTimer(timer)
      timer = undefined
      pending.clear()
    },
  }
}

export const transcriptChangeNotifier = createTranscriptChangeNotifier()