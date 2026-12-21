import { useEffect, useRef, useState } from 'react'
import { browserUseApi } from '@/api/browserUse'
import { setWorkspaceBrowserPipActive } from '@/lib/workspace/browserGuests'
import { useLivePreviewPipStore } from '@/stores/livePreviewPipStore'

type LiveFrameMsg = {
  type: 'frame'
  tabId: string
  data: string
  format?: string
  width?: number
  height?: number
  url?: string
  title?: string
  controlState?: string
}

type LiveStatusMsg = {
  type: 'status'
  tabId?: string
  url?: string
  title?: string
  connected?: boolean
}

const MAX_RECONNECT_ATTEMPTS = 4
const BASE_RECONNECT_MS = 1_200

export function useBrowserPipStream(options: {
  sessionId: string | null | undefined
  enabled: boolean
  active: boolean
  tabId: string | undefined
  target: 'workspace' | 'chrome' | undefined
  suppressedBySidePanel: boolean
}): void {
  const { sessionId, enabled, active, tabId, target, suppressedBySidePanel } = options
  const wsRef = useRef<WebSocket | null>(null)
  const serverBoundTabIdRef = useRef<string | undefined>(undefined)
  const activeWorkspaceTabIdRef = useRef<string | null>(null)
  const [connectTabId, setConnectTabId] = useState<string | undefined>(tabId)

  const shouldConnect = Boolean(
    enabled
    && active
    && sessionId
    && target
    && !suppressedBySidePanel,
  )

  // Keep connectTabId aligned when an activity explicitly moves to a tab the
  // existing WebSocket has not already been rebound to by the server.
  useEffect(() => {
    if (!shouldConnect) {
      serverBoundTabIdRef.current = undefined
      setConnectTabId(tabId)
      return
    }
    if (tabId && tabId === serverBoundTabIdRef.current) {
      return
    }
    setConnectTabId(tabId)
  }, [shouldConnect, tabId])

  useEffect(() => {
    if (!shouldConnect || !sessionId || !target) return

    const syncActiveWorkspaceTab = (nextTabId: string | null) => {
      const normalized = target === 'workspace' && nextTabId ? nextTabId : null
      if (activeWorkspaceTabIdRef.current === normalized) return
      if (activeWorkspaceTabIdRef.current) {
        setWorkspaceBrowserPipActive(activeWorkspaceTabIdRef.current, false)
      }
      activeWorkspaceTabIdRef.current = normalized
      if (normalized) {
        setWorkspaceBrowserPipActive(normalized, true)
      }
    }

    syncActiveWorkspaceTab(connectTabId ?? null)
    serverBoundTabIdRef.current = connectTabId

    let disposed = false
    let reconnectAttempt = 0
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null

    const closeSocket = () => {
      const ws = wsRef.current
      wsRef.current = null
      if (ws) {
        try {
          ws.close()
        } catch {
          // ignore
        }
      }
    }

    const connect = async () => {
      if (disposed) return
      const targetTab = serverBoundTabIdRef.current ?? connectTabId
      let wsUrl: string
      const wsOptions = { sessionId, target, mode: 'pip' as const }
      try {
        if (typeof browserUseApi.resolveLiveViewWsUrl === 'function') {
          wsUrl = await browserUseApi.resolveLiveViewWsUrl(targetTab, wsOptions)
        } else {
          wsUrl = browserUseApi.buildLiveViewWsUrl(targetTab, wsOptions)
        }
      } catch {
        wsUrl = browserUseApi.buildLiveViewWsUrl(targetTab, wsOptions)
      }
      if (disposed) return

      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onmessage = (event) => {
        if (disposed) return
        try {
          const msg = JSON.parse(String(event.data)) as LiveFrameMsg | LiveStatusMsg
          if (msg.type === 'status') {
            if (msg.connected === true) {
              reconnectAttempt = 0
            }
            if (typeof msg.tabId === 'string' && msg.tabId.trim()) {
              const reboundTabId = msg.tabId.trim()
              serverBoundTabIdRef.current = reboundTabId
              syncActiveWorkspaceTab(reboundTabId)
              useLivePreviewPipStore.getState().syncBrowserStreamTab(sessionId, {
                tabId: reboundTabId,
                target,
                url: msg.url,
                title: msg.title,
              })
            }
            return
          }
          if (msg.type === 'frame' && typeof msg.data === 'string' && msg.data.length > 0) {
            reconnectAttempt = 0
            const frameTabId = msg.tabId || serverBoundTabIdRef.current || connectTabId || ''
            if (frameTabId) {
              serverBoundTabIdRef.current = frameTabId
              syncActiveWorkspaceTab(frameTabId)
            }
            const mime = msg.format === 'png' ? 'image/png' : 'image/jpeg'
            useLivePreviewPipStore.getState().ingestBrowserLiveFrame(sessionId, {
              tabId: frameTabId,
              target,
              dataUrl: `data:${mime};base64,${msg.data}`,
              width: msg.width,
              height: msg.height,
              url: msg.url,
              title: msg.title,
              controlState: msg.controlState,
              timestamp: Date.now(),
            })
          }
        } catch {
          // ignore malformed stream message
        }
      }

      ws.onclose = () => {
        if (wsRef.current === ws) {
          wsRef.current = null
        }
        if (disposed) return
        if (reconnectAttempt < MAX_RECONNECT_ATTEMPTS) {
          reconnectAttempt += 1
          const delay = BASE_RECONNECT_MS * reconnectAttempt
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null
            void connect()
          }, delay)
        }
      }

      ws.onerror = () => {
        // Handled by onclose reconnect backoff
      }
    }

    void connect()

    return () => {
      disposed = true
      syncActiveWorkspaceTab(null)
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      closeSocket()
    }
  }, [connectTabId, sessionId, shouldConnect, target])
}
