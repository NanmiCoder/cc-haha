import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const clientMocks = vi.hoisted(() => ({
  baseUrl: 'http://127.0.0.1:3456',
  authToken: null as string | null,
}))

vi.mock('./client', () => ({
  getBaseUrl: () => clientMocks.baseUrl,
  getAuthToken: () => clientMocks.authToken,
}))

import { buildSessionWebSocketUrl, wsManager } from './websocket'

type SocketHandler =
  | (() => void)
  | ((event: { data: string }) => void)
  | ((event: { code?: number; reason?: string }) => void)

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static instances: FakeWebSocket[] = []

  readonly url: string
  readyState = FakeWebSocket.CONNECTING
  onopen: SocketHandler | null = null
  onmessage: SocketHandler | null = null
  onclose: SocketHandler | null = null
  onerror: SocketHandler | null = null
  sent: string[] = []

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED
    ;(this.onclose as (() => void) | null)?.()
  }

  open() {
    this.readyState = FakeWebSocket.OPEN
    ;(this.onopen as (() => void) | null)?.()
  }

  fail(code = 1006, reason = '') {
    this.readyState = FakeWebSocket.CLOSED
    ;(this.onclose as ((event: { code?: number; reason?: string }) => void) | null)?.({ code, reason })
  }

  receive(message: unknown) {
    ;(this.onmessage as ((event: { data: string }) => void) | null)?.({
      data: JSON.stringify(message),
    })
  }
}

describe('wsManager reconnect buffering', () => {
  const originalWebSocket = globalThis.WebSocket

  beforeEach(() => {
    vi.useFakeTimers()
    clientMocks.baseUrl = 'http://127.0.0.1:3456'
    clientMocks.authToken = null
    FakeWebSocket.instances = []
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket
    wsManager.disconnectAll()
  })

  afterEach(() => {
    wsManager.disconnectAll()
    globalThis.WebSocket = originalWebSocket
    vi.useRealTimers()
  })

  it('replays queued messages after an unexpected reconnect', async () => {
    wsManager.connect('session-reconnect')
    const states: string[] = []
    wsManager.onConnectionState('session-reconnect', state => states.push(state))

    const firstSocket = FakeWebSocket.instances[0]
    expect(firstSocket?.url).toContain('/ws/session-reconnect')

    firstSocket!.open()
    wsManager.send('session-reconnect', { type: 'user_message', content: 'first' })
    expect(firstSocket!.sent).toEqual([
      JSON.stringify({ type: 'user_message', content: 'first' }),
    ])

    firstSocket!.fail()
    wsManager.send('session-reconnect', { type: 'user_message', content: 'queued while offline' })

    await vi.advanceTimersByTimeAsync(1000)

    const secondSocket = FakeWebSocket.instances[1]
    expect(secondSocket).toBeDefined()
    secondSocket!.open()

    expect(secondSocket!.sent).toEqual([
      JSON.stringify({ type: 'user_message', content: 'queued while offline' }),
      JSON.stringify({ type: 'sync_state' }),
    ])
    expect(states).toEqual(['connecting', 'connected', 'reconnecting', 'reconnecting', 'connected'])
  })

  it('closes and reconnects a half-open socket when a pong never arrives', async () => {
    wsManager.connect('session-half-open')
    const firstSocket = FakeWebSocket.instances[0]!
    firstSocket.open()

    await vi.advanceTimersByTimeAsync(30_000)
    expect(firstSocket.sent).toContain(JSON.stringify({ type: 'ping' }))

    await vi.advanceTimersByTimeAsync(10_000)
    expect(firstSocket.readyState).toBe(FakeWebSocket.CLOSED)

    await vi.advanceTimersByTimeAsync(1000)
    expect(FakeWebSocket.instances).toHaveLength(2)
  })

  it('keeps a healthy socket open when the server answers the heartbeat', async () => {
    wsManager.connect('session-heartbeat')
    const socket = FakeWebSocket.instances[0]!
    socket.open()

    await vi.advanceTimersByTimeAsync(30_000)
    socket.receive({ type: 'pong' })
    await vi.advanceTimersByTimeAsync(10_000)

    expect(socket.readyState).toBe(FakeWebSocket.OPEN)
    expect(FakeWebSocket.instances).toHaveLength(1)
  })

  it('does not let a stale socket close stop the replacement heartbeat', async () => {
    wsManager.connect('session-stale-close')
    const firstSocket = FakeWebSocket.instances[0]!
    firstSocket.open()
    firstSocket.fail()

    await vi.advanceTimersByTimeAsync(1000)
    const secondSocket = FakeWebSocket.instances[1]!
    secondSocket.open()

    // A browser may deliver a duplicate or delayed close callback for the
    // replaced socket. It must not clear the replacement connection's timer.
    firstSocket.fail()
    await vi.advanceTimersByTimeAsync(30_000)

    expect(secondSocket.sent).toContain(JSON.stringify({ type: 'ping' }))
  })

  it('builds websocket URLs from http and encodes token query params', () => {
    clientMocks.baseUrl = 'http://10.0.0.2:3456'
    clientMocks.authToken = 'h5 token/with?chars'

    expect(buildSessionWebSocketUrl('session-reconnect')).toBe(
      'ws://10.0.0.2:3456/ws/session-reconnect?token=h5+token%2Fwith%3Fchars&suggestions=1',
    )
  })

  it('upgrades https backends to wss', () => {
    clientMocks.baseUrl = 'https://remote.example.com'

    expect(buildSessionWebSocketUrl('secure-session')).toBe(
      'wss://remote.example.com/ws/secure-session?suggestions=1',
    )
  })

  it('preserves reverse-proxy subpaths when building websocket URLs', () => {
    clientMocks.baseUrl = 'https://public.example.com/app'

    expect(buildSessionWebSocketUrl('s1')).toBe(
      'wss://public.example.com/app/ws/s1?suggestions=1',
    )
  })

  it('opts the desktop composer in to prompt suggestions and live preview, but not touch or H5 browsers', () => {
    const originalDesktopHost = window.desktopHost
    try {
      clientMocks.baseUrl = 'http://127.0.0.1:3456'
      clientMocks.authToken = null
      delete (window as { desktopHost?: unknown }).desktopHost

      const localDesk = new URL(buildSessionWebSocketUrl('desk'))
      expect(localDesk.searchParams.get('suggestions')).toBe('1')
      expect(localDesk.searchParams.get('livePreview')).toBe('1')

      // Touch-H5 never opts in to prompt suggestions or live preview.
      document.documentElement.setAttribute('data-touch-h5', '')
      try {
        const touch = new URL(buildSessionWebSocketUrl('touch'))
        expect(touch.searchParams.has('suggestions')).toBe(false)
        expect(touch.searchParams.has('livePreview')).toBe(false)
      } finally {
        document.documentElement.removeAttribute('data-touch-h5')
      }

      // LAN desktop H5 browser (no desktopHost, non-loopback) omits livePreview.
      clientMocks.baseUrl = 'http://192.168.1.5:3456'
      clientMocks.authToken = 'h5-token'
      expect(new URL(buildSessionWebSocketUrl('lan-h5')).searchParams.has('livePreview')).toBe(false)

      // Loopback browser authenticated via H5 token omits livePreview.
      clientMocks.baseUrl = 'http://127.0.0.1:3456'
      clientMocks.authToken = 'h5-token'
      expect(new URL(buildSessionWebSocketUrl('loopback-h5')).searchParams.has('livePreview')).toBe(false)

      // Electron desktop runtime opts in to livePreview even over remote HTTPS.
      ;(window as { desktopHost?: unknown }).desktopHost = { isDesktop: true }
      clientMocks.baseUrl = 'https://code.example.com'
      clientMocks.authToken = 'cch_srv_admin_token'
      expect(
        new URL(buildSessionWebSocketUrl('remote-desk', { ticket: 'wst_1' })).searchParams.get('livePreview'),
      ).toBe('1')
    } finally {
      if (originalDesktopHost === undefined) {
        delete (window as { desktopHost?: unknown }).desktopHost
      } else {
        window.desktopHost = originalDesktopHost
      }
    }
  })

  it('prefers single-use ticket query param over permanent admin token when provided', () => {
    clientMocks.baseUrl = 'https://code.example.com'
    clientMocks.authToken = 'cch_srv_permanent_secret_token'

    const url = buildSessionWebSocketUrl('s-ticket', { ticket: 'wst_ephemeral_123' })
    expect(url).toBe('wss://code.example.com/ws/s-ticket?ticket=wst_ephemeral_123&suggestions=1')
    expect(url).not.toContain('cch_srv_permanent_secret_token')
  })

  it('exchanges cch_srv_ admin tokens for a short-lived WS ticket and falls back to token on error', async () => {
    const originalFetch = globalThis.fetch
    try {
      clientMocks.baseUrl = 'https://code.example.com'
      clientMocks.authToken = 'cch_srv_permanent_secret_token'

      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, ticket: 'wst_short_lived_1' }),
      }) as unknown as typeof fetch

      wsManager.connect('remote-ticket-ok')
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
      expect(FakeWebSocket.instances[0]!.url).toContain('ticket=wst_short_lived_1')
      expect(FakeWebSocket.instances[0]!.url).not.toContain('cch_srv_permanent_secret_token')

      // When the server closes with 4001 (Admin token revoked), do not auto-reconnect
      const states: string[] = []
      wsManager.onConnectionState('remote-ticket-ok', (s) => states.push(s))
      FakeWebSocket.instances[0]!.open()
      FakeWebSocket.instances[0]!.fail(4001, 'Admin token revoked')
      await vi.advanceTimersByTimeAsync(5_000)
      expect(FakeWebSocket.instances).toHaveLength(1)
      expect(states[states.length - 1]).toBe('disconnected')

      // Fallback to legacy ?token= if the ticket endpoint returns 404 (older server)
      globalThis.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 404,
      }) as unknown as typeof fetch

      wsManager.connect('remote-ticket-fallback')
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2))
      expect(FakeWebSocket.instances[1]!.url).toContain('token=cch_srv_permanent_secret_token')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
