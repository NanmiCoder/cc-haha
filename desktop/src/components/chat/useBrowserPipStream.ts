import { useEffect, useRef } from 'react'
import { browserUseApi } from '@/api/browserUse'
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
  const shouldConnect = Boolean(
    enabled
    && active
    && sessionId
    && target
    && !suppressedBySidePanel,
  )

  useEffect(() => {
    if (!shouldConnect || !sessionId || !target) return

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
      let wsUrl: string
      const wsOptions = { sessionId, target, mode: 'pip' as const }
      try {
        if (typeof browserUseApi.resolveLiveViewWsUrl === 'function') {
          wsUrl = await browserUseApi.resolveLiveViewWsUrl(tabId, wsOptions)
        } else {
          wsUrl = browserUseApi.buildLiveViewWsUrl(tabId, wsOptions)
        }
      } catch {
        wsUrl = browserUseApi.buildLiveViewWsUrl(tabId, wsOptions)
      }
      if (disposed) return

      const ws = new WebSocket(wsUrl)
      wsRef.current = ws

      ws.onopen = () => {
        if (disposed) return
        reconnectAttempt = 0
      }

      ws.onmessage = (event) => {
        if (disposed) return
        try {
          const msg = JSON.parse(String(event.data)) as LiveFrameMsg | LiveStatusMsg
          if (msg.type === 'frame' && typeof msg.data === 'string' && msg.data.length > 0) {
            const mime = msg.format === 'png' ? 'image/png' : 'image/jpeg'
            useLivePreviewPipStore.getState().ingestBrowserLiveFrame(sessionId, {
              tabId: msg.tabId || tabId || '',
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
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = null
      }
      closeSocket()
    }
  }, [sessionId, shouldConnect, tabId, target])
}
