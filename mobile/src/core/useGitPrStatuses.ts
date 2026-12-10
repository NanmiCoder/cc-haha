import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AppState } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { foregroundTransitions, isAppForeground } from './appVisibility'
import type { ApiClient } from './client'
import {
  fetchGitPrStatuses,
  normalizeGitPrWorkDirKey,
  type SessionGitPrStatus,
} from './gitPr'

const POLL_INTERVAL_MS = 30_000
const MAX_CACHED_HOSTS = 8

const hostStatusCache = new Map<string, Record<string, SessionGitPrStatus>>()
const hostCacheListeners = new Set<(hostId: string, next: Record<string, SessionGitPrStatus>) => void>()

function subscribeHostCache(
  listener: (hostId: string, next: Record<string, SessionGitPrStatus>) => void,
): () => void {
  hostCacheListeners.add(listener)
  return () => {
    hostCacheListeners.delete(listener)
  }
}

function readHostCache(hostId: string | null): Record<string, SessionGitPrStatus> {
  if (!hostId) return {}
  return hostStatusCache.get(hostId) ?? {}
}

function writeHostCache(
  hostId: string,
  patch: Record<string, SessionGitPrStatus>,
): Record<string, SessionGitPrStatus> {
  const prev = hostStatusCache.get(hostId) ?? {}
  const next: Record<string, SessionGitPrStatus> = { ...prev }
  const fresherByWorkDir = new Map<string, SessionGitPrStatus>()

  for (const [sessionId, incoming] of Object.entries(patch)) {
    const existing = next[sessionId]
    if (existing && existing.updatedAt > incoming.updatedAt) continue
    next[sessionId] = incoming
    if (incoming.headSha !== null) {
      const workDirKey = normalizeGitPrWorkDirKey(incoming.workDir)
      if (workDirKey) {
        const currentBest = fresherByWorkDir.get(workDirKey)
        if (!currentBest || incoming.updatedAt >= currentBest.updatedAt) {
          fresherByWorkDir.set(workDirKey, incoming)
        }
      }
    }
  }

  if (fresherByWorkDir.size > 0) {
    for (const [sessionId, existing] of Object.entries(next)) {
      if (existing.headSha === null) continue
      const workDirKey = normalizeGitPrWorkDirKey(existing.workDir)
      const fresher = workDirKey ? fresherByWorkDir.get(workDirKey) : undefined
      if (!fresher || existing.updatedAt >= fresher.updatedAt) continue
      next[sessionId] = { ...fresher, sessionId }
    }
  }

  hostStatusCache.delete(hostId)
  hostStatusCache.set(hostId, next)
  if (hostStatusCache.size > MAX_CACHED_HOSTS) {
    const oldest = hostStatusCache.keys().next().value
    if (oldest !== undefined) hostStatusCache.delete(oldest)
  }
  for (const listener of hostCacheListeners) {
    listener(hostId, next)
  }
  return next
}

export function clearGitPrStatusCache(): void {
  hostStatusCache.clear()
}

function uniqueSortedIds(sessionIds: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of sessionIds) {
    const id = raw.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  result.sort()
  return result
}

function subscribeForeground(onChange: (event: 'left' | 'returned') => void): () => void {
  if (typeof AppState?.addEventListener !== 'function') return () => {}
  const track = foregroundTransitions(AppState.currentState)
  const subscription = AppState.addEventListener('change', (nextState) => {
    const event = track(nextState)
    if (event) onChange(event)
  })
  return () => subscription?.remove?.()
}

function isCurrentlyForeground(): boolean {
  const state = AppState?.currentState
  if (!state) return true
  return isAppForeground(state)
}

export function useGitPrStatuses(
  client: ApiClient | null,
  hostId: string | null,
  sessionIds: string[],
): {
  statuses: Record<string, SessionGitPrStatus>
  loading: boolean
  refresh: (force?: boolean) => void
} {
  const ids = useMemo(() => uniqueSortedIds(sessionIds), [sessionIds])
  const idsKey = ids.join('\n')
  const [entry, setEntry] = useState<{
    hostId: string | null
    values: Record<string, SessionGitPrStatus>
  }>(() => ({
    hostId,
    values: readHostCache(hostId),
  }))
  const [loadingState, setLoadingState] = useState<{ hostId: string | null; active: boolean }>({
    hostId,
    active: false,
  })
  const seqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!hostId) return
    return subscribeHostCache((updatedHostId, values) => {
      if (updatedHostId === hostId && mountedRef.current) {
        setEntry({ hostId, values })
      }
    })
  }, [hostId])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [hostId])

  const runFetch = useCallback(
    async (force: boolean) => {
      if (!client || !hostId || !idsKey) return
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const seq = ++seqRef.current
      if (mountedRef.current) setLoadingState({ hostId, active: true })
      try {
        const fetched = await fetchGitPrStatuses(client, idsKey.split('\n'), {
          force,
          signal: controller.signal,
        })
        if (controller.signal.aborted || !mountedRef.current || seq !== seqRef.current) {
          return
        }
        const merged = writeHostCache(hostId, fetched)
        setEntry({ hostId, values: merged })
      } catch {
        // Older desktop servers without git-pr-status or transient network failures degrade silently.
      } finally {
        if (mountedRef.current && seq === seqRef.current) {
          setLoadingState({ hostId, active: false })
        }
      }
    },
    [client, hostId, idsKey],
  )

  useFocusEffect(
    useCallback(() => {
      if (!client || !hostId || !idsKey) return
      let timer: ReturnType<typeof setTimeout> | undefined
      let active = true

      const schedule = () => {
        clearTimeout(timer)
        if (!active || !isCurrentlyForeground()) return
        timer = setTimeout(() => {
          void tick(false)
        }, POLL_INTERVAL_MS)
      }

      const tick = async (force: boolean) => {
        if (!active || !isCurrentlyForeground()) return
        await runFetch(force)
        schedule()
      }

      void tick(false)
      const unsubscribe = subscribeForeground((event) => {
        if (event === 'left') {
          clearTimeout(timer)
          abortRef.current?.abort()
          return
        }
        void tick(false)
      })

      return () => {
        active = false
        clearTimeout(timer)
        unsubscribe()
        abortRef.current?.abort()
        abortRef.current = null
      }
    }, [client, hostId, idsKey, runFetch]),
  )

  const refresh = useCallback(
    (force = true) => {
      void runFetch(force)
    },
    [runFetch],
  )

  const statuses = useMemo(() => {
    if (!hostId) return {}
    return entry.hostId === hostId ? entry.values : readHostCache(hostId)
  }, [entry, hostId])
  const loading = Boolean(hostId && loadingState.hostId === hostId && loadingState.active)

  return { statuses, loading, refresh }
}

export function useSessionGitPrStatus(
  client: ApiClient | null,
  hostId: string | null,
  sessionId: string | null,
  options?: { refreshTrigger?: number | boolean | string | null },
): {
  status: SessionGitPrStatus | null
  loading: boolean
  refresh: (force?: boolean) => void
} {
  const normalizedId = sessionId?.trim() || null
  const [entry, setEntry] = useState<{
    hostId: string | null
    sessionId: string | null
    status: SessionGitPrStatus | null
  }>(() => ({
    hostId,
    sessionId: normalizedId,
    status: normalizedId ? (readHostCache(hostId)[normalizedId] ?? null) : null,
  }))
  const [loadingState, setLoadingState] = useState<{ scope: string; active: boolean }>({
    scope: `${hostId ?? ''}\0${normalizedId ?? ''}`,
    active: false,
  })
  const seqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const mountedRef = useRef(true)
  const triggerRef = useRef<{
    scope: string
    value: number | boolean | string | null | undefined
  }>({
    scope: `${hostId ?? ''}\0${normalizedId ?? ''}`,
    value: options?.refreshTrigger,
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!hostId || !normalizedId) return
    return subscribeHostCache((updatedHostId, values) => {
      if (updatedHostId === hostId && mountedRef.current) {
        setEntry({
          hostId,
          sessionId: normalizedId,
          status: values[normalizedId] ?? null,
        })
      }
    })
  }, [hostId, normalizedId])

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
      abortRef.current = null
    }
  }, [hostId, normalizedId])

  const runFetch = useCallback(
    async (force: boolean) => {
      if (!client || !hostId || !normalizedId) return
      const scope = `${hostId}\0${normalizedId}`
      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const seq = ++seqRef.current
      if (mountedRef.current) setLoadingState({ scope, active: true })
      try {
        const fetched = await fetchGitPrStatuses(client, [normalizedId], {
          force,
          signal: controller.signal,
        })
        if (controller.signal.aborted || !mountedRef.current || seq !== seqRef.current) {
          return
        }
        const merged = writeHostCache(hostId, fetched)
        setEntry({
          hostId,
          sessionId: normalizedId,
          status: merged[normalizedId] ?? null,
        })
      } catch {
        // Degrade silently when host does not support git-pr-status or is temporarily unreachable.
      } finally {
        if (mountedRef.current && seq === seqRef.current) {
          setLoadingState({ scope, active: false })
        }
      }
    },
    [client, hostId, normalizedId],
  )

  useFocusEffect(
    useCallback(() => {
      if (!client || !hostId || !normalizedId) return
      let timer: ReturnType<typeof setTimeout> | undefined
      let active = true

      const schedule = () => {
        clearTimeout(timer)
        if (!active || !isCurrentlyForeground()) return
        timer = setTimeout(() => {
          void tick(false)
        }, POLL_INTERVAL_MS)
      }

      const tick = async (force: boolean) => {
        if (!active || !isCurrentlyForeground()) return
        await runFetch(force)
        schedule()
      }

      void tick(false)
      const unsubscribe = subscribeForeground((event) => {
        if (event === 'left') {
          clearTimeout(timer)
          abortRef.current?.abort()
          return
        }
        void tick(false)
      })

      return () => {
        active = false
        clearTimeout(timer)
        unsubscribe()
        abortRef.current?.abort()
        abortRef.current = null
      }
    }, [client, hostId, normalizedId, runFetch]),
  )

  const refreshTrigger = options?.refreshTrigger
  useEffect(() => {
    const scope = `${hostId ?? ''}\0${normalizedId ?? ''}`
    if (triggerRef.current.scope !== scope) {
      triggerRef.current = { scope, value: refreshTrigger }
      return
    }
    if (Object.is(triggerRef.current.value, refreshTrigger)) return
    triggerRef.current = { scope, value: refreshTrigger }
    if (!client || !hostId || !normalizedId) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) void runFetch(true)
    })
    return () => {
      cancelled = true
    }
  }, [client, hostId, normalizedId, refreshTrigger, runFetch])

  const refresh = useCallback(
    (force = true) => {
      void runFetch(force)
    },
    [runFetch],
  )

  const scope = `${hostId ?? ''}\0${normalizedId ?? ''}`
  const status = !hostId || !normalizedId
    ? null
    : entry.hostId === hostId && entry.sessionId === normalizedId
      ? entry.status
      : (readHostCache(hostId)[normalizedId] ?? null)
  const loading = Boolean(hostId && normalizedId && loadingState.scope === scope && loadingState.active)

  return { status, loading, refresh }
}
