import { useEffect } from 'react'
import { pollExternalTranscript } from '../stores/chatStore'
import { isDocumentVisible } from './useSessionListAutoRefresh'

/**
 * Fallback poll for a transcript another process may be appending to (a
 * `claude` run in a terminal on the same machine). The server pushes
 * `session_transcript_changed` when its local index sees the write, but the
 * push is best effort: the index can be off, its watcher can fail on a network
 * volume, and an older server never sends the frame. This poll asks the follow
 * cursor for only what was appended since the loaded tail, so an idle tab costs
 * a few kilobytes per tick and no refetch at all when nothing changed.
 */
export const EXTERNAL_TRANSCRIPT_POLL_MS = 15_000

export function useExternalTranscriptSync(sessionId: string | null, enabled = true): void {
  useEffect(() => {
    if (!sessionId || !enabled) return
    const timer = window.setInterval(() => {
      if (!isDocumentVisible()) return
      pollExternalTranscript(sessionId)
    }, EXTERNAL_TRANSCRIPT_POLL_MS)
    return () => window.clearInterval(timer)
  }, [sessionId, enabled])
}