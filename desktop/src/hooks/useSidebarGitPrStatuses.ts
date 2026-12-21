import { useEffect, useMemo, useRef } from 'react'
import { useGitPrStatusStore } from '@/stores/gitPrStatusStore'
import type { SessionGitPrStatus } from '@/api/sessions'

const INITIAL_DEBOUNCE_MS = 120
const POLL_PENDING_CI_MS = 20_000
const POLL_OPEN_PR_MS = 60_000
const POLL_LOCAL_ONLY_MS = 90_000
const FOCUS_REFRESH_THROTTLE_MS = 2_000

const OPEN_PR_STATES = new Set<SessionGitPrStatus['state']>([
  'pr_draft',
  'pr_open_pending',
  'pr_ci_failed',
  'pr_open_conflict',
  'pr_open_ready',
])

export function computeGitPrPollIntervalMs(
  sessionIds: readonly string[],
  statusesBySessionId: Record<string, SessionGitPrStatus>,
): number {
  let hasOpenPr = false
  for (const id of sessionIds) {
    const status = statusesBySessionId[id]
    if (!status) continue
    if (
      status.state === 'pr_open_pending' ||
      (status.state === 'pr_open_ready' && status.pr?.mergeable === 'UNKNOWN')
    ) {
      return POLL_PENDING_CI_MS
    }
    if (OPEN_PR_STATES.has(status.state)) hasOpenPr = true
  }
  return hasOpenPr ? POLL_OPEN_PR_MS : POLL_LOCAL_ONLY_MS
}

export function useSidebarGitPrStatuses(options: {
  sessionIds: readonly string[]
  activeSessionId: string | null
  runningSessionIds: ReadonlySet<string>
  enabled?: boolean
}): void {
  const { sessionIds, activeSessionId, runningSessionIds, enabled = true } = options
  const fetchStatuses = useGitPrStatusStore((s) => s.fetchStatuses)
  const statusesBySessionId = useGitPrStatusStore((s) => s.statusesBySessionId)

  const targetIds = useMemo(() => {
    const unique: string[] = []
    const seen = new Set<string>()
    if (activeSessionId) {
      seen.add(activeSessionId)
      unique.push(activeSessionId)
    }
    for (const id of sessionIds) {
      if (!id || seen.has(id)) continue
      seen.add(id)
      unique.push(id)
    }
    return unique
  }, [activeSessionId, sessionIds])

  const targetKey = targetIds.join('\0')
  const targetIdsRef = useRef(targetIds)
  targetIdsRef.current = targetIds

  // 1. Debounced fetch when visible session set changes.
  useEffect(() => {
    if (!enabled || targetIdsRef.current.length === 0) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void fetchStatuses(targetIdsRef.current, { signal: controller.signal })
    }, INITIAL_DEBOUNCE_MS)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [enabled, fetchStatuses, targetKey])

  // 2. Immediate forced refresh when any tracked session finishes a turn (running -> idle).
  const previousRunningRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!enabled) {
      previousRunningRef.current = new Set(runningSessionIds)
      return
    }
    const previous = previousRunningRef.current
    const finishedIds: string[] = []
    for (const id of previous) {
      if (!runningSessionIds.has(id) && targetIdsRef.current.includes(id)) {
        finishedIds.push(id)
      }
    }
    previousRunningRef.current = new Set(runningSessionIds)
    if (finishedIds.length > 0) {
      void fetchStatuses(finishedIds, { force: true })
    }
  }, [enabled, fetchStatuses, runningSessionIds])

  // 3. Adaptive background polling (20s when CI pending, 60s for open PRs, 90s otherwise).
  const pollIntervalMs = useMemo(
    () => computeGitPrPollIntervalMs(targetIds, statusesBySessionId),
    [statusesBySessionId, targetIds],
  )

  useEffect(() => {
    if (!enabled || targetIdsRef.current.length === 0) return
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void fetchStatuses(targetIdsRef.current)
    }, pollIntervalMs)
    return () => window.clearInterval(timer)
  }, [enabled, fetchStatuses, pollIntervalMs, targetKey])

  // 4. Refresh visible sessions on window focus / tab return (throttled).
  const lastFocusRefreshAtRef = useRef(0)
  useEffect(() => {
    if (!enabled || targetIdsRef.current.length === 0) return
    const handleReturn = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastFocusRefreshAtRef.current < FOCUS_REFRESH_THROTTLE_MS) return
      lastFocusRefreshAtRef.current = now
      void fetchStatuses(targetIdsRef.current)
    }
    window.addEventListener('focus', handleReturn)
    document.addEventListener('visibilitychange', handleReturn)
    return () => {
      window.removeEventListener('focus', handleReturn)
      document.removeEventListener('visibilitychange', handleReturn)
    }
  }, [enabled, fetchStatuses, targetKey])
}
