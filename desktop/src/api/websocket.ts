import type { ClientMessage, ServerMessage } from '../types/chat'
import { getAuthToken, getBaseUrl } from './client'
import { isTouchH5Document } from '../lib/touchH5'
import { canUseLivePreviewPip } from '../lib/livePreviewPipCapability'

type MessageHandler = (msg: ServerMessage) => void
export type WebSocketConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected'
type ConnectionStateHandler = (state: WebSocketConnectionState) => void

const HEARTBEAT_INTERVAL_MS = 30_000
const HEARTBEAT_TIMEOUT_MS = 10_000
const WS_TICKET_TIMEOUT_MS = 5_000
const ADMIN_TOKEN_PREFIX = 'cch_srv_'
const ADMIN_TOKEN_REVOKED_CLOSE_CODE = 4001

type Connection = {
  ws: WebSocket | null
  opening: boolean
  handlers: Set<MessageHandler>
  stateHandlers: Set<ConnectionStateHandler>
  state: WebSocketConnectionState
  reconnectTimer: ReturnType<typeof setTimeout> | null
  reconnectAttempt: number
  pingInterval: ReturnType<typeof setInterval> | null
  pongTimeout: ReturnType<typeof setTimeout> | null
  intentionalClose: boolean
  pendingMessages: ClientMessage[]
}

/**
 * Exchange a long-lived Server Admin Token (`cch_srv_...`) for a single-use
 * 30-second WebSocket ticket so the permanent token never appears in reverse
 * proxy URL logs. Returns null for non-admin tokens or if the server does not
 * support tickets yet (caller falls back to legacy `?token=`).
 */
export async function requestRemoteWsTicket(
  options: { timeoutMs?: number } = {},
): Promise<string | null> {
  const token = getAuthToken()
  if (!token || !token.startsWith(ADMIN_TOKEN_PREFIX)) {
    return null
  }
  const base = getBaseUrl().replace(/\/+$/, '')
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? WS_TICKET_TIMEOUT_MS)
  try {
    const res = await fetch(`${base}/api/server-auth/ws-ticket`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    })
    if (!res.ok) return null
    const body = await res.json().catch(() => null) as { ok?: unknown; ticket?: unknown } | null
    if (body?.ok === true && typeof body.ticket === 'string' && body.ticket.trim().length > 0) {
      return body.ticket.trim()
    }
    return null
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

class WebSocketManager {
  private connections = new Map<string, Connection>()

  isConnected(sessionId: string): boolean {
    const conn = this.connections.get(sessionId)
    return conn?.ws?.readyState === WebSocket.OPEN
  }

  getConnectedSessionIds(): string[] {
    return [...this.connections.keys()]
  }

  connect(sessionId: string) {
    const existing = this.connections.get(sessionId)
    if (
      existing &&
      !existing.intentionalClose &&
      (
        existing.opening ||
        existing.ws?.readyState === WebSocket.OPEN ||
        existing.ws?.readyState === WebSocket.CONNECTING ||
        existing.reconnectTimer !== null
      )
    ) {
      return
    }

    const token = getAuthToken()
    const useTicketExchange = Boolean(token && token.startsWith(ADMIN_TOKEN_PREFIX))

    const conn: Connection = {
      ws: null,
      opening: useTicketExchange,
      handlers: existing?.handlers ?? new Set(),
      stateHandlers: existing?.stateHandlers ?? new Set(),
      state: existing && existing.reconnectAttempt > 0 ? 'reconnecting' : 'connecting',
      reconnectTimer: null,
      reconnectAttempt: existing?.reconnectAttempt ?? 0,
      pingInterval: null,
      pongTimeout: null,
      intentionalClose: false,
      pendingMessages: existing?.pendingMessages ?? [],
    }
    this.connections.set(sessionId, conn)
    this.emitConnectionState(conn, conn.state)

    if (!useTicketExchange) {
      this.openSocket(sessionId, conn, buildSessionWebSocketUrl(sessionId))
      return
    }

    void requestRemoteWsTicket().then((ticket) => {
      if (conn.intentionalClose || this.connections.get(sessionId) !== conn) {
        return
      }
      conn.opening = false
      this.openSocket(sessionId, conn, buildSessionWebSocketUrl(sessionId, { ticket }))
    })
  }

  private openSocket(sessionId: string, conn: Connection, url: string) {
    const ws = new WebSocket(url)
    conn.ws = ws

    ws.onopen = () => {
      const isReconnect = conn.reconnectAttempt > 0
      conn.reconnectAttempt = 0
      this.emitConnectionState(conn, 'connected')
      this.startPingLoop(sessionId, conn)
      while (conn.pendingMessages.length > 0) {
        const msg = conn.pendingMessages.shift()!
        ws.send(JSON.stringify(msg))
      }
      // Ask for authoritative turn state only on an automatic reconnect. This
      // is deliberately queued after pending user messages so the server sees
      // those turns before deciding whether the session is running or idle.
      if (isReconnect) {
        ws.send(JSON.stringify({ type: 'sync_state' } satisfies ClientMessage))
      }
    }

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as ServerMessage
        if (msg.type === 'pong') {
          this.clearPongTimeout(conn)
        }
        for (const handler of conn.handlers) {
          handler(msg)
        }
      } catch {
        // Ignore malformed messages
      }
    }

    ws.onclose = (event) => {
      this.stopPingLoopForConnection(conn)
      if (!conn.intentionalClose && this.connections.get(sessionId) === conn) {
        if (event?.code === ADMIN_TOKEN_REVOKED_CLOSE_CODE) {
          this.emitConnectionState(conn, 'disconnected')
          return
        }
        this.emitConnectionState(conn, 'reconnecting')
        this.scheduleReconnect(sessionId, conn)
      }
    }

    ws.onerror = () => {
      // onclose will fire after onerror
    }
  }

  disconnect(sessionId: string) {
    const conn = this.connections.get(sessionId)
    if (!conn) return

    conn.intentionalClose = true
    conn.opening = false
    this.stopPingLoopForConnection(conn)
    if (conn.reconnectTimer) {
      clearTimeout(conn.reconnectTimer)
      conn.reconnectTimer = null
    }
    conn.pendingMessages = []
    this.emitConnectionState(conn, 'disconnected')

    conn.ws?.close()
    this.connections.delete(sessionId)
  }

  disconnectAll() {
    for (const sessionId of [...this.connections.keys()]) {
      this.disconnect(sessionId)
    }
  }

  send(sessionId: string, message: ClientMessage) {
    let conn = this.connections.get(sessionId)
    if (!conn) {
      this.connect(sessionId)
      conn = this.connections.get(sessionId)
      if (!conn) return
    }

    if (conn.ws?.readyState === WebSocket.OPEN) {
      conn.ws.send(JSON.stringify(message))
      return
    }

    conn.pendingMessages.push(message)

    if (
      !conn.opening &&
      (
        !conn.ws ||
        conn.ws.readyState === WebSocket.CLOSED ||
        conn.ws.readyState === WebSocket.CLOSING
      )
    ) {
      if (!conn.intentionalClose && !conn.reconnectTimer) {
        this.scheduleReconnect(sessionId, conn)
      }
    }
  }

  onMessage(sessionId: string, handler: MessageHandler): () => void {
    const conn = this.connections.get(sessionId)
    if (!conn) return () => {}
    conn.handlers.add(handler)
    return () => { conn.handlers.delete(handler) }
  }

  onConnectionState(sessionId: string, handler: ConnectionStateHandler): () => void {
    const conn = this.connections.get(sessionId)
    if (!conn) return () => {}
    conn.stateHandlers.add(handler)
    handler(conn.state)
    return () => { conn.stateHandlers.delete(handler) }
  }

  clearHandlers(sessionId: string) {
    const conn = this.connections.get(sessionId)
    if (conn) {
      conn.handlers.clear()
      conn.stateHandlers.clear()
    }
  }

  private emitConnectionState(conn: Connection, state: WebSocketConnectionState) {
    conn.state = state
    for (const handler of conn.stateHandlers) handler(state)
  }

  private startPingLoop(sessionId: string, conn: Connection) {
    this.stopPingLoopForConnection(conn)
    if (this.connections.get(sessionId) !== conn) return
    conn.pingInterval = setInterval(() => {
      if (
        this.connections.get(sessionId) !== conn ||
        conn.ws?.readyState !== WebSocket.OPEN
      ) {
        return
      }

      try {
        conn.ws.send(JSON.stringify({ type: 'ping' } satisfies ClientMessage))
      } catch {
        conn.ws.close()
        return
      }

      this.clearPongTimeout(conn)
      conn.pongTimeout = setTimeout(() => {
        conn.pongTimeout = null
        if (
          this.connections.get(sessionId) === conn &&
          conn.ws?.readyState === WebSocket.OPEN
        ) {
          conn.ws.close()
        }
      }, HEARTBEAT_TIMEOUT_MS)
    }, HEARTBEAT_INTERVAL_MS)
  }

  private stopPingLoopForConnection(conn: Connection) {
    if (conn.pingInterval) {
      clearInterval(conn.pingInterval)
      conn.pingInterval = null
    }
    this.clearPongTimeout(conn)
  }

  private clearPongTimeout(conn: Connection) {
    if (conn.pongTimeout) {
      clearTimeout(conn.pongTimeout)
      conn.pongTimeout = null
    }
  }

  private scheduleReconnect(sessionId: string, conn: Connection) {
    if (conn.reconnectTimer) {
      clearTimeout(conn.reconnectTimer)
    }

    const delay = Math.min(1000 * 2 ** conn.reconnectAttempt, 30_000)
    conn.reconnectAttempt++

    conn.reconnectTimer = setTimeout(() => {
      if (this.connections.get(sessionId) === conn && !conn.intentionalClose) {
        conn.reconnectTimer = null
        this.connect(sessionId)
      }
    }, delay)
  }
}

export function buildSessionWebSocketUrl(
  sessionId: string,
  options?: { ticket?: string | null },
) {
  const url = new URL(getBaseUrl())
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const basePath = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '')
  url.pathname = `${basePath}/ws/${encodeURIComponent(sessionId)}`

  const ticket = options?.ticket?.trim() || null
  const token = getAuthToken()
  if (ticket) {
    url.searchParams.set('ticket', ticket)
    url.searchParams.delete('token')
  } else if (token) {
    url.searchParams.set('token', token)
    url.searchParams.delete('ticket')
  } else {
    url.searchParams.delete('token')
    url.searchParams.delete('ticket')
  }
  // Tells the server this composer can show next-prompt suggestions. The
  // touch composer has no Tab key, so it never opts in to the extra request.
  if (isTouchH5Document()) {
    url.searchParams.delete('suggestions')
  } else {
    url.searchParams.set('suggestions', '1')
  }
  // Tells the server this runtime supports the desktop Live Automation PiP so
  // preview frames are only streamed to eligible desktop runtimes.
  if (canUseLivePreviewPip()) {
    url.searchParams.set('livePreview', '1')
  } else {
    url.searchParams.delete('livePreview')
  }

  return url.toString()
}

export const wsManager = new WebSocketManager()
