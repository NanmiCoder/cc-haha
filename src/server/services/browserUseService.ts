import { randomUUID } from 'node:crypto'
import {
  BrowserUseEngine,
  ChromeConnectionManager,
  isLoopbackHost,
  loadBrowserUseConfig,
  saveBrowserUseConfig,
  type BrowserActResult,
  type BrowserControlState,
  type BrowserControlStatePayload,
  type BrowserCursorPayload,
  type BrowserInspectResult,
  type BrowserNavigateResult,
  type BrowserPreferredTarget,
  type BrowserSnapshotResult,
  type BrowserTabInfo,
  type BrowserTakeoverState,
  type BrowserTargetKind,
  type BrowserUiHooks,
  type BrowserUseActivityEvent,
  type BrowserUseConfig,
  type BrowserUseStatus,
  type BrowserZoomFactors,
  type CdpEventListener,
  type CdpSendOptions,
  type CdpTransport,
  type ChromeConnectionState,
  type DetectedBrowserId,
  type FlatActionStep,
} from '../../services/browserUse/index.js'
import { ApiError } from '../middleware/errorHandler.js'
import { DesktopUiPreferencesService } from './desktopUiPreferencesService.js'
import { getActiveServerMode } from './serverRuntimeMode.js'
import type { ServerMessage } from '../ws/events.js'
import {
  getSessionTurnState,
  isSessionObservedByRemoteClient,
  sendToSession,
  stopSessionTurn,
  submitSessionTurn,
  waitForSessionTurnIdle,
} from '../ws/handler.js'
import type {
  BrowserActInput,
  BrowserInspectInput,
  BrowserNavigateInput,
  BrowserSnapshotInput,
  BrowserTabsInput,
  BrowserTakeoverInput,
} from '../../tools/BrowserUseTool/schemas.js'

const BRIDGE_RPC_TIMEOUT_MS = 30_000

export interface ElectronBridgeConfig {
  baseUrl: string
  wsUrl: string
  token: string
  port: number
}

interface BridgeJsonRpcResponse {
  id: string | number
  result?: unknown
  error?: { code: string; message: string }
}

interface BridgePushEvent {
  event: string
  params: Record<string, unknown>
}

interface BridgeTabDescriptor {
  tabId: string
  sessionId?: string
  url: string
  title: string
  visible?: boolean
  zoomFactor?: number
  appZoomFactor?: number
}

type BridgePushListener = (event: string, params: Record<string, unknown>) => void

export function resolveElectronBridgeConfig(
  env: NodeJS.ProcessEnv = process.env,
): ElectronBridgeConfig | null {
  const rawUrl = env.CC_HAHA_BROWSER_BRIDGE_URL?.trim()
  const token = env.CC_HAHA_BROWSER_BRIDGE_TOKEN?.trim()
  if (!rawUrl || !token) return null

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return null
  }
  if (
    parsed.protocol !== 'http:' ||
    !isLoopbackHost(parsed.hostname) ||
    parsed.username ||
    parsed.password
  ) {
    return null
  }
  const port = Number(parsed.port || '80')
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return null
  }
  const origin = parsed.origin
  const wsOrigin = origin.replace(/^http:/, 'ws:')
  return {
    baseUrl: origin,
    wsUrl: `${wsOrigin}/ws`,
    token,
    port,
  }
}

function parseLoopbackPortFromUrl(raw: string | undefined): number | null {
  if (!raw?.trim()) return null
  try {
    const parsed = new URL(raw.trim())
    if (!isLoopbackHost(parsed.hostname)) return null
    const port = Number(
      parsed.port || (parsed.protocol === 'https:' ? '443' : '80'),
    )
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null
  } catch {
    return null
  }
}

export interface BridgeWebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: unknown) => void): void
}

export interface ElectronBridgeRpcClientOptions {
  config: ElectronBridgeConfig
  fetchFn?: typeof fetch
  webSocketFactory?: (
    url: string,
    headers: Record<string, string>,
  ) => BridgeWebSocketLike
}

/**
 * Authenticated loopback RPC + push-event client talking to Electron Main's
 * `ElectronBrowserBridge` (`desktop/electron/services/browserUseBridge.ts`).
 *
 * Security invariants:
 * - Always sends `Authorization: Bearer <token>`.
 * - NEVER sends an `Origin` header (Electron Bridge rejects any `Origin`).
 * - Connects strictly to loopback (`127.0.0.1` / `localhost` / `[::1]`).
 */
export class ElectronBridgeRpcClient {
  readonly config: ElectronBridgeConfig
  private readonly fetchFn: typeof fetch
  private readonly webSocketFactory?: ElectronBridgeRpcClientOptions['webSocketFactory']
  private ws: BridgeWebSocketLike | null = null
  private wsConnected = false
  private closed = false
  private nextId = 1
  private readonly wsPending = new Map<
    string | number,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
      abortCleanup?: () => void
    }
  >()
  private readonly wsOpenWaiters: Array<() => void> = []
  private readonly pushListeners = new Set<BridgePushListener>()
  private readonly disconnectListeners = new Set<(reason: string) => void>()

  constructor(options: ElectronBridgeRpcClientOptions) {
    this.config = options.config
    this.fetchFn = options.fetchFn ?? globalThis.fetch
    this.webSocketFactory = options.webSocketFactory
  }

  onPushEvent(listener: BridgePushListener): () => void {
    this.pushListeners.add(listener)
    return () => {
      this.pushListeners.delete(listener)
    }
  }

  onDisconnect(listener: (reason: string) => void): () => void {
    this.disconnectListeners.add(listener)
    return () => {
      this.disconnectListeners.delete(listener)
    }
  }

  isConnected(): boolean {
    return !this.closed
  }

  private flushOpenWaiters(): void {
    while (this.wsOpenWaiters.length > 0) {
      const waiter = this.wsOpenWaiters.shift()
      waiter?.()
    }
  }

  private rejectAllWsPending(reason: string): void {
    for (const [id, pending] of this.wsPending.entries()) {
      this.wsPending.delete(id)
      clearTimeout(pending.timer)
      pending.abortCleanup?.()
      pending.reject(new Error(reason))
    }
  }

  ensureEventStream(): void {
    if (this.closed || this.ws) return
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.token}`,
    }

    let socket: BridgeWebSocketLike
    try {
      if (this.webSocketFactory) {
        socket = this.webSocketFactory(this.config.wsUrl, headers)
      } else {
        // Bun's WebSocket constructor accepts `{ headers }` and omits `Origin`.
        const WsCtor = globalThis.WebSocket as unknown as new (
          url: string,
          init?: { headers?: Record<string, string> },
        ) => BridgeWebSocketLike
        socket = new WsCtor(this.config.wsUrl, { headers })
      }
    } catch {
      return
    }

    this.ws = socket
    socket.addEventListener('open', () => {
      this.wsConnected = true
      this.flushOpenWaiters()
    })
    socket.addEventListener('message', rawEvent => {
      const data =
        typeof (rawEvent as { data?: unknown })?.data === 'string'
          ? (rawEvent as { data: string }).data
          : String((rawEvent as { data?: unknown })?.data ?? '')
      if (!data) return
      try {
        const parsed = JSON.parse(data) as Partial<
          BridgePushEvent & BridgeJsonRpcResponse
        >
        if (parsed.id !== undefined && this.wsPending.has(parsed.id)) {
          const pending = this.wsPending.get(parsed.id)!
          this.wsPending.delete(parsed.id)
          clearTimeout(pending.timer)
          pending.abortCleanup?.()
          if (parsed.error) {
            pending.reject(
              new Error(
                `Electron Browser Bridge WS error (${parsed.error.code}): ${parsed.error.message}`,
              ),
            )
          } else {
            pending.resolve(parsed.result ?? {})
          }
          return
        }
        if (typeof parsed.event === 'string') {
          const params =
            parsed.params && typeof parsed.params === 'object'
              ? parsed.params
              : {}
          for (const listener of this.pushListeners) {
            try {
              listener(parsed.event, params)
            } catch {
              // Isolate listener failures
            }
          }
        }
      } catch {
        // Ignore malformed bridge frames
      }
    })
    socket.addEventListener('close', () => {
      const wasConnected = this.wsConnected
      this.wsConnected = false
      if (this.ws === socket) {
        this.ws = null
      }
      this.flushOpenWaiters()
      this.rejectAllWsPending('Electron Browser Bridge socket closed')
      if (wasConnected) {
        for (const listener of this.disconnectListeners) {
          try {
            listener('Electron Browser Bridge socket closed')
          } catch {
            // Isolate
          }
        }
      }
    })
    socket.addEventListener('error', () => {
      this.wsConnected = false
      this.flushOpenWaiters()
    })
  }

  private async waitForWsReady(maxWaitMs = 500): Promise<boolean> {
    this.ensureEventStream()
    if (this.ws && this.wsConnected && this.ws.readyState === 1) {
      return true
    }
    if (!this.ws || this.ws.readyState !== 0) {
      return false
    }
    await new Promise<void>(resolve => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(finish, maxWaitMs)
      this.wsOpenWaiters.push(finish)
    })
    return Boolean(this.ws && this.wsConnected && this.ws.readyState === 1)
  }

  /**
   * Sends a JSON-RPC request over the Bridge WebSocket when connected so
   * Electron Main associates CDP leases with this WS connection and
   * automatically releases them if the server sidecar crashes. Falls back to
   * HTTP `POST /rpc` only when the WS is unavailable.
   */
  async rpcOverWs<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    if (this.closed) {
      throw new Error('Electron Browser Bridge client is closed')
    }
    const wsReady = await this.waitForWsReady()
    if (!wsReady || !this.ws) {
      return this.rpc<T>(method, params, options)
    }

    const id = this.nextId++
    const timeoutMs = options.timeoutMs ?? BRIDGE_RPC_TIMEOUT_MS
    const socket = this.ws

    return new Promise<T>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new Error(`Electron Browser Bridge WS ${method} aborted`))
        return
      }
      const timer = setTimeout(() => {
        if (!this.wsPending.delete(id)) return
        abortCleanup?.()
        reject(
          new Error(
            `Electron Browser Bridge WS ${method} timed out after ${timeoutMs}ms`,
          ),
        )
      }, timeoutMs)

      let abortCleanup: (() => void) | undefined
      if (options.signal) {
        const onAbort = () => {
          if (!this.wsPending.delete(id)) return
          clearTimeout(timer)
          reject(new Error(`Electron Browser Bridge WS ${method} aborted`))
        }
        options.signal.addEventListener('abort', onAbort, { once: true })
        abortCleanup = () =>
          options.signal?.removeEventListener('abort', onAbort)
      }

      this.wsPending.set(id, {
        resolve: value => resolve(value as T),
        reject,
        timer,
        abortCleanup,
      })

      try {
        socket.send(JSON.stringify({ id, method, params }))
      } catch (err) {
        if (this.wsPending.delete(id)) {
          clearTimeout(timer)
          abortCleanup?.()
          reject(err instanceof Error ? err : new Error(String(err)))
        }
      }
    })
  }

  async rpc<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    options: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<T> {
    if (this.closed) {
      throw new Error('Electron Browser Bridge client is closed')
    }
    this.ensureEventStream()

    const id = this.nextId++
    const timeoutMs = options.timeoutMs ?? BRIDGE_RPC_TIMEOUT_MS
    const signal = options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)])
      : AbortSignal.timeout(timeoutMs)

    const response = await this.fetchFn(`${this.config.baseUrl}/rpc`, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id, method, params }),
      signal,
    })

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(
        `Electron Browser Bridge RPC ${method} failed (${response.status})${text ? `: ${text.slice(0, 300)}` : ''}`,
      )
    }

    const payload = (await response.json()) as BridgeJsonRpcResponse
    if (payload.error) {
      throw new Error(
        `Electron Browser Bridge ${method} error (${payload.error.code}): ${payload.error.message}`,
      )
    }
    return (payload.result ?? {}) as T
  }

  async close(): Promise<void> {
    this.closed = true
    this.wsConnected = false
    this.flushOpenWaiters()
    this.rejectAllWsPending('BrowserUseService disposed')
    const socket = this.ws
    this.ws = null
    if (socket) {
      try {
        socket.close(1000, 'BrowserUseService disposed')
      } catch {
        // Ignore close errors
      }
    }
  }
}

/**
 * `CdpTransport` implementation backed by Electron Main's loopback
 * `ElectronBrowserBridge` (`cdp.acquire`, `cdp.release`, `cdp.send`, `cdp.event`).
 */
export class ElectronDebuggerTransport implements CdpTransport {
  readonly kind: BrowserTargetKind = 'workspace'
  private readonly eventListeners = new Set<CdpEventListener>()
  private readonly leases = new Map<string, string>()
  private readonly pendingLeases = new Map<
    string,
    Promise<{ leaseId: string; zoomFactor: number; appZoomFactor: number }>
  >()
  private readonly leaseGenerations = new Map<string, number>()
  private readonly unsubPush: () => void
  private readonly onLeaseAcquired?: (tabId: string) => void

  constructor(
    private readonly client: ElectronBridgeRpcClient,
    options: { onLeaseAcquired?: (tabId: string) => void } = {},
  ) {
    this.onLeaseAcquired = options.onLeaseAcquired
    this.unsubPush = client.onPushEvent((event, params) => {
      if (event !== 'cdp.event') return
      const tabId = typeof params.tabId === 'string' ? params.tabId : undefined
      const method = typeof params.method === 'string' ? params.method : ''
      if (!method) return
      const eventParams =
        params.params && typeof params.params === 'object'
          ? (params.params as Record<string, unknown>)
          : {}
      if (method === 'Inspector.detached' && tabId) {
        this.leases.delete(tabId)
      }
      for (const listener of this.eventListeners) {
        try {
          listener(method, eventParams, tabId)
        } catch {
          // Isolate listener errors
        }
      }
    })
  }

  hasLease(tabId: string): boolean {
    return this.leases.has(tabId) || this.pendingLeases.has(tabId)
  }

  async acquireLease(tabId: string): Promise<{
    leaseId: string
    zoomFactor: number
    appZoomFactor: number
  }> {
    const existingPending = this.pendingLeases.get(tabId)
    if (existingPending) {
      return existingPending
    }
    const generation = (this.leaseGenerations.get(tabId) ?? 0) + 1
    this.leaseGenerations.set(tabId, generation)
    const pending = (async () => {
      const res = await this.client.rpcOverWs<{
        leaseId: string
        tabId: string
        zoomFactor?: number
        appZoomFactor?: number
      }>('cdp.acquire', { tabId })
      if (this.leaseGenerations.get(tabId) !== generation) {
        // releaseLease ran while acquire was in flight — immediately release
        // the orphaned lease instead of keeping the debugger attached.
        if (res.leaseId) {
          void this.client
            .rpcOverWs('cdp.release', { tabId, leaseId: res.leaseId })
            .catch(() => {})
        }
        return {
          leaseId: '',
          zoomFactor: res.zoomFactor ?? 1,
          appZoomFactor: res.appZoomFactor ?? 1,
        }
      }
      if (res.leaseId) {
        this.leases.set(tabId, res.leaseId)
      }
      this.onLeaseAcquired?.(tabId)
      return {
        leaseId: res.leaseId,
        zoomFactor: res.zoomFactor ?? 1,
        appZoomFactor: res.appZoomFactor ?? 1,
      }
    })()
    this.pendingLeases.set(tabId, pending)
    try {
      return await pending
    } finally {
      if (this.pendingLeases.get(tabId) === pending) {
        this.pendingLeases.delete(tabId)
      }
    }
  }

  async releaseLease(tabId: string): Promise<void> {
    this.leaseGenerations.set(tabId, (this.leaseGenerations.get(tabId) ?? 0) + 1)
    this.pendingLeases.delete(tabId)
    const leaseId = this.leases.get(tabId)
    this.leases.delete(tabId)
    try {
      await this.client.rpcOverWs('cdp.release', {
        tabId,
        ...(leaseId ? { leaseId } : {}),
      })
    } catch {
      // Best-effort release
    }
  }

  async releaseAllLeases(): Promise<void> {
    const tabIds = [...this.leases.keys()]
    await Promise.allSettled(tabIds.map(tabId => this.releaseLease(tabId)))
  }

  async send<T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    options?: CdpSendOptions,
  ): Promise<T> {
    const tabId = options?.sessionId
    if (!tabId) {
      throw new Error(`ElectronDebuggerTransport requires tabId (sessionId) for ${method}`)
    }
    let leaseId = this.leases.get(tabId)
    if (!leaseId) {
      const acquired = await this.acquireLease(tabId)
      leaseId = acquired.leaseId
    }
    return this.client.rpc<T>(
      'cdp.send',
      {
        tabId,
        method,
        ...(params ? { params } : {}),
        ...(leaseId ? { leaseId } : {}),
      },
      { timeoutMs: options?.timeoutMs, signal: options?.signal },
    )
  }

  onEvent(listener: CdpEventListener): () => void {
    this.eventListeners.add(listener)
    return () => {
      this.eventListeners.delete(listener)
    }
  }

  onDisconnect(listener: (reason: string) => void): () => void {
    return this.client.onDisconnect(listener)
  }

  isConnected(): boolean {
    return this.client.isConnected()
  }

  async close(): Promise<void> {
    this.unsubPush()
    await this.releaseAllLeases()
  }
}

export interface BrowserUseServiceDependencies {
  env?: NodeJS.ProcessEnv
  serverHost?: string
  serverPort?: number
  blockedLoopbackPorts?: number[]
  bridgeClient?: ElectronBridgeRpcClient | null
  chromeManager?: ChromeConnectionManager
  broadcastToSession?: (sessionId: string, message: ServerMessage) => boolean
  submitResumeTurn?: (sessionId: string, content: string) => Promise<void>
  stopSession?: (sessionId: string) => void
  waitForSessionIdle?: (sessionId: string, timeoutMs?: number) => Promise<boolean>
  isRemoteSession?: (sessionId: string) => boolean
  isLivePreviewPipEnabled?: () => Promise<boolean> | boolean
}

interface SessionTabOwnership {
  target: BrowserTargetKind
  tabId: string
  sessionId: string
  agentId?: string
}

export type RemoteBrowserLiveTabSummary = {
  tabId: string
  url: string
  title: string
  active: boolean
}

export type RemoteBrowserLiveFrameMessage = {
  type: 'frame'
  tabId: string
  data: string
  format: 'jpeg'
  width: number
  height: number
  url: string
  title: string
  controlState: BrowserControlState
}

export type RemoteBrowserLiveStatusMessage = {
  type: 'status'
  tabId: string
  url: string
  title: string
  controlState: BrowserControlState
  connected: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  tabs?: RemoteBrowserLiveTabSummary[]
  error?: string
  actionError?: string
}

export type RemoteBrowserLiveEvent =
  | RemoteBrowserLiveFrameMessage
  | RemoteBrowserLiveStatusMessage

export type RemoteBrowserLiveInputEvent =
  | {
    type: 'mouse'
    eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved'
    x: number
    y: number
    button?: 'left' | 'right' | 'middle'
    clickCount?: number
    modifiers?: number
  }
  | {
    type: 'wheel'
    x: number
    y: number
    deltaX: number
    deltaY: number
  }
  | {
    type: 'key'
    eventType: 'keyDown' | 'keyUp'
    key: string
    code?: string
    text?: string
    windowsVirtualKeyCode?: number
    modifiers?: number
  }
  | {
    type: 'text'
    text: string
  }
  | {
    type: 'navigate'
    url: string
  }
  | {
    type: 'back'
  }
  | {
    type: 'forward'
  }
  | {
    type: 'reload'
  }
  | {
    type: 'refresh'
  }

const LIVE_SCREENCAST_QUALITY = 76
const LIVE_SCREENCAST_EVERY_NTH_FRAME = 1
const LIVE_SCREENCAST_MIN_FRAME_INTERVAL_MS = 80
const LIVE_SCREENCAST_KEEPALIVE_MS = 22_000
const LIVE_SCREENCAST_FALLBACK_POLL_MS = 600
const LIVE_SCREENCAST_STALE_MS = 1_000
const LIVE_SCREENCAST_POST_ACTION_DELAY_MS = 180

function frameFingerprint(data: string): string {
  const len = data.length
  if (len <= 96) return `${len}:${data}`
  const mid = Math.floor(len / 2)
  return `${len}:${data.slice(0, 32)}:${data.slice(mid - 16, mid + 16)}:${data.slice(len - 32)}`
}

interface LiveViewerHandle {
  id: string
  target: BrowserTargetKind
  pipMode: boolean
  send: (msg: RemoteBrowserLiveEvent) => void
  isCongested?: () => boolean
  followActive: boolean
  sessionId?: string
  minFrameIntervalMs: number
  keepaliveIntervalMs: number
  fallbackPollIntervalMs: number
  onTabChanged?: (tabId: string) => void
}

interface ActiveLiveScreencast {
  tabId: string
  target: BrowserTargetKind
  pipMode: boolean
  cdpSessionId: string
  viewers: Map<string, LiveViewerHandle>
  unsubEvent: () => void
  keepaliveTimer?: ReturnType<typeof setInterval>
  fallbackPollTimer?: ReturnType<typeof setInterval>
  pendingFlushTimer?: ReturnType<typeof setTimeout>
  postActionCaptureTimer?: ReturnType<typeof setTimeout>
  pendingFrame: RemoteBrowserLiveFrameMessage | null
  lastFrame: RemoteBrowserLiveFrameMessage | null
  lastFrameSentAt: number
  lastScreencastFrameAt: number
  lastFrameFingerprint: string
  captureInFlight: boolean
  minFrameIntervalMs: number
  lastUrl: string
  lastTitle: string
  canGoBack: boolean
  canGoForward: boolean
}

interface LiveViewerConnection {
  viewer: LiveViewerHandle
  tabId: string
  detached: boolean
  rebinding: boolean
}

export class BrowserUseService {
  private readonly env: NodeJS.ProcessEnv
  private serverHost: string
  private serverPort: number
  private readonly extraBlockedPorts: Set<number>
  private readonly broadcastFn: (
    sessionId: string,
    message: ServerMessage,
  ) => boolean
  private readonly submitResumeTurnFn?: (
    sessionId: string,
    content: string,
  ) => Promise<void>
  private readonly stopSessionFn: (sessionId: string) => void
  private readonly waitForSessionIdleFn: (
    sessionId: string,
    timeoutMs?: number,
  ) => Promise<boolean>
  private readonly isRemoteSessionFn: (sessionId: string) => boolean
  private readonly isLivePreviewPipEnabledFn: () => Promise<boolean> | boolean

  private bridgeClient: ElectronBridgeRpcClient | null = null
  private workspaceTransport: ElectronDebuggerTransport | null = null
  private workspaceEngine: BrowserUseEngine | null = null
  private unsubBridgeEvents: (() => void) | null = null

  private readonly chromeManager: ChromeConnectionManager
  private chromeEngine: BrowserUseEngine | null = null
  private chromeEngineTransport: CdpTransport | null = null

  // Track which tab each (sessionId, agentId) last operated on
  private readonly sessionTabs = new Map<string, SessionTabOwnership>()
  // Track ALL tabs touched per (sessionId, agentId) so multi-tab turns never leak leases
  private readonly sessionTouchedTabs = new Map<
    string,
    Map<string, BrowserTargetKind>
  >()
  // Track active takeover per sessionId
  private readonly sessionTakeovers = new Map<string, BrowserTakeoverState>()
  // Synchronous in-flight guard so concurrent resume/abort calls stay strictly idempotent
  private readonly settlingTakeovers = new Set<string>()
  // Serialized lazy auto-launch/auto-connect guard for remote/headless servers
  private autoConnectPromise: Promise<void> | null = null
  // Ref-counted CDP Page.startScreencast streams keyed by tabId
  private readonly liveScreencasts = new Map<string, ActiveLiveScreencast>()
  // Active viewer connections keyed by viewerId so follow-active viewers can switch tabs dynamically
  private readonly liveViewConnections = new Map<string, LiveViewerConnection>()

  constructor(deps: BrowserUseServiceDependencies = {}) {
    this.env = deps.env ?? process.env
    this.serverHost = deps.serverHost ?? '127.0.0.1'
    this.serverPort = deps.serverPort ?? 0
    this.extraBlockedPorts = new Set(deps.blockedLoopbackPorts ?? [])
    this.broadcastFn = deps.broadcastToSession ?? sendToSession
    this.submitResumeTurnFn = deps.submitResumeTurn
    this.stopSessionFn = deps.stopSession ?? stopSessionTurn
    this.waitForSessionIdleFn = deps.waitForSessionIdle ?? waitForSessionTurnIdle
    this.isRemoteSessionFn = deps.isRemoteSession ?? isSessionObservedByRemoteClient
    const uiPrefs = new DesktopUiPreferencesService(this.env.CLAUDE_CONFIG_DIR)
    this.isLivePreviewPipEnabledFn = deps.isLivePreviewPipEnabled ?? (() => uiPrefs.isLivePreviewPipEnabled())

    const config = loadBrowserUseConfig({ env: this.env, bypassCache: true })
    this.chromeManager =
      deps.chromeManager ??
      new ChromeConnectionManager({
        env: this.env,
        customExecutablePath: config.chromeBinaryPath,
        customUserDataDir: config.chromeUserDataDir,
      })

    if (deps.bridgeClient !== undefined) {
      if (deps.bridgeClient) {
        this.attachBridgeClient(deps.bridgeClient)
      }
    } else {
      const bridgeConfig = resolveElectronBridgeConfig(this.env)
      if (bridgeConfig) {
        this.attachBridgeClient(new ElectronBridgeRpcClient({ config: bridgeConfig }))
      }
    }
  }

  configureHost(serverHost: string, serverPort: number): void {
    this.serverHost = serverHost
    this.serverPort = serverPort
    this.syncBlockedPorts()
  }

  private getBlockedLoopbackPorts(): number[] {
    const ports = new Set<number>(this.extraBlockedPorts)
    if (this.serverPort > 0) ports.add(this.serverPort)
    if (this.bridgeClient?.config.port) ports.add(this.bridgeClient.config.port)

    const envUrlKeys = [
      'CC_HAHA_BROWSER_BRIDGE_URL',
      'CC_HAHA_DESKTOP_SERVER_URL',
      'CC_HAHA_SYSTEM_PROXY_URL',
      'HTTP_PROXY',
      'HTTPS_PROXY',
    ]
    for (const key of envUrlKeys) {
      const port = parseLoopbackPortFromUrl(this.env[key])
      if (port) ports.add(port)
    }

    const config = loadBrowserUseConfig({ env: this.env })
    for (const port of config.blockedLoopbackPorts ?? []) {
      ports.add(port)
    }

    return [...ports].sort((a, b) => a - b)
  }

  private syncBlockedPorts(): void {
    const ports = this.getBlockedLoopbackPorts()
    this.workspaceEngine?.navigationGuard.setBlockedLoopbackPorts(ports)
    this.chromeEngine?.navigationGuard.setBlockedLoopbackPorts(ports)
  }

  private attachBridgeClient(client: ElectronBridgeRpcClient): void {
    this.bridgeClient = client
    this.extraBlockedPorts.add(client.config.port)
    this.workspaceTransport = new ElectronDebuggerTransport(client, {
      onLeaseAcquired: tabId => {
        this.workspaceEngine?.resetTabDomains(tabId)
      },
    })
    this.workspaceEngine = new BrowserUseEngine({
      transport: this.workspaceTransport,
      blockedLoopbackPorts: this.getBlockedLoopbackPorts(),
      noInPageOverlay: true,
      uiHooks: this.createWorkspaceUiHooks(client),
    })

    this.unsubBridgeEvents = client.onPushEvent((event, params) => {
      if (event === 'tab.closed') {
        const tabId = typeof params.tabId === 'string' ? params.tabId : ''
        if (tabId) {
          this.workspaceEngine?.unregisterTab(tabId)
          this.handleWorkspaceTabClosed(tabId)
          void this.workspaceTransport?.releaseLease(tabId)
        }
        return
      }
      if (event === 'ui.takeover') {
        const tabId = typeof params.tabId === 'string' ? params.tabId : ''
        const action = typeof params.action === 'string' ? params.action : ''
        const reason = typeof params.reason === 'string' ? params.reason : undefined
        void this.handleBridgeUserAction(tabId, action, reason)
      }
    })
  }

  private createWorkspaceUiHooks(client: ElectronBridgeRpcClient): BrowserUiHooks {
    return {
      moveCursor: async (payload: BrowserCursorPayload, signal?: AbortSignal) => {
        const config = loadBrowserUseConfig({ env: this.env })
        if (!config.showCursorOverlay) {
          return { arrived: true, skipped: true }
        }
        try {
          const res = await client.rpc<{
            moveId: string
            arrived: boolean
            skipped: boolean
          }>(
            'ui.moveCursor',
            {
              tabId: payload.tabId,
              ...(payload.moveId ? { moveId: payload.moveId } : {}),
              x: payload.x,
              y: payload.y,
              ...(payload.targetBox ? { targetRect: payload.targetBox } : {}),
              ...(payload.durationMs !== undefined
                ? { durationMs: payload.durationMs }
                : {}),
              ...(payload.label ? { label: payload.label } : {}),
            },
            { timeoutMs: 2_000, signal },
          )
          return { arrived: res.arrived !== false, skipped: res.skipped === true }
        } catch {
          return { arrived: true, skipped: true }
        }
      },
      clickRipple: async (payload: BrowserCursorPayload) => {
        const config = loadBrowserUseConfig({ env: this.env })
        if (!config.showCursorOverlay) return
        try {
          await client.rpc(
            'ui.clickRipple',
            { tabId: payload.tabId, x: payload.x, y: payload.y },
            { timeoutMs: 1_000 },
          )
        } catch {
          // Best-effort visual feedback
        }
      },
      setControlState: async (payload: BrowserControlStatePayload) => {
        const config = loadBrowserUseConfig({ env: this.env })
        const autoReveal = await this.shouldRevealWorkspacePanel(config)
        try {
          await client.rpc(
            'ui.controlState',
            {
              tabId: payload.tabId,
              state: payload.state,
              ...(payload.label ? { actionLabel: payload.label } : {}),
              ...(payload.takeoverMessage || payload.takeoverReason
                ? {
                    takeoverReason:
                      payload.takeoverMessage ?? payload.takeoverReason,
                  }
                : {}),
              ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
              showOverlay: config.showCursorOverlay,
              autoReveal,
            },
            { timeoutMs: 2_000 },
          )
        } catch {
          // Best-effort UI sync
        }
      },
      getZoomFactors: async (tabId: string): Promise<BrowserZoomFactors> => {
        try {
          const res = await client.rpc<{
            zoomFactor?: number
            appZoomFactor?: number
          }>('tabs.zoom', { tabId }, { timeoutMs: 1_500 })
          return {
            pageZoomFactor: res.zoomFactor ?? 1,
            appZoomFactor: res.appZoomFactor ?? 1,
          }
        } catch {
          return { pageZoomFactor: 1, appZoomFactor: 1 }
        }
      },
      onActivity: event => {
        this.handleEngineActivity(event)
      },
    }
  }

  private handleEngineActivity(event: BrowserUseActivityEvent): void {
    const sessionId =
      event.sessionId ?? this.findSessionIdForTab(event.tabId)
    if (!sessionId) return

    const enriched: BrowserUseActivityEvent = {
      ...event,
      sessionId,
    }
    this.broadcastFn(sessionId, {
      type: 'browser_use_activity',
      activity: enriched,
    })

    if (event.takeover) {
      const takeover: BrowserTakeoverState = {
        ...event.takeover,
        sessionId,
      }
      if (takeover.status === 'pending') {
        this.sessionTakeovers.set(sessionId, takeover)
      } else {
        this.sessionTakeovers.delete(sessionId)
      }
      this.broadcastFn(sessionId, {
        type: 'browser_use_takeover',
        takeover,
      })
    }

    if ((event.target === 'chrome' || event.target === 'workspace') && event.tabId) {
      const stream = this.liveScreencasts.get(event.tabId)
      if (stream && stream.target === event.target) {
        if (event.url) stream.lastUrl = event.url
        if (event.title !== undefined) stream.lastTitle = event.title
        if (event.status === 'completed' || event.status === 'paused') {
          this.scheduleFallbackCapture(stream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
        }
      }
      void this.rebindFollowViewersToTab(event.tabId, event.target, sessionId)
    }
  }

  private async handleBridgeUserAction(
    tabId: string,
    action: string,
    reason?: string,
  ): Promise<void> {
    const sessionId = this.findSessionIdForTab(tabId)
    if (!sessionId) return

    if (action === 'takeover') {
      const normalizedMessage =
        !reason || reason.trim() === '' || reason.trim() === 'user_requested'
          ? 'User took over browser control.'
          : reason.trim()
      if (this.workspaceEngine) {
        const takeover = await this.workspaceEngine.requestTakeover({
          tabId,
          reason: 'user_requested',
          message: normalizedMessage,
          sessionId,
        })
        this.sessionTakeovers.set(sessionId, { ...takeover, sessionId })
      }
      // Stop the active turn immediately so the agent cannot issue a follow-up
      // BrowserNavigate/BrowserAct and slam the shield back over the user.
      try {
        this.stopSessionFn(sessionId)
      } catch {
        // Best-effort turn interrupt
      }
      return
    }

    if (action === 'resume') {
      await this.resumeTakeover({ sessionId })
      return
    }

    if (action === 'stop' || action === 'cancel') {
      await this.abortTakeover({
        sessionId,
        reason:
          action === 'stop'
            ? 'user_stopped'
            : reason || 'User cancelled browser control',
      })
    }
  }

  private recordTabOwnership(
    sessionId: string,
    agentId: string | undefined,
    target: BrowserTargetKind,
    tabId: string,
  ): void {
    const key = this.scopeKey(sessionId, agentId)
    this.sessionTabs.set(key, { target, tabId, sessionId, agentId })
    let touched = this.sessionTouchedTabs.get(key)
    if (!touched) {
      touched = new Map()
      this.sessionTouchedTabs.set(key, touched)
    }
    touched.set(tabId, target)
  }

  private findSessionIdForTab(tabId: string): string | undefined {
    const registeredOwner = this.workspaceEngine?.getTab(tabId)?.ownerSessionId
    if (registeredOwner) return registeredOwner
    for (const ownership of this.sessionTabs.values()) {
      if (ownership.tabId === tabId) return ownership.sessionId
    }
    for (const [key, tabs] of this.sessionTouchedTabs.entries()) {
      if (tabs.has(tabId)) return key.split('::')[0]
    }
    for (const [sessionId, takeover] of this.sessionTakeovers) {
      if (takeover.tabId === tabId) return sessionId
    }
    return undefined
  }

  private clearTrackedTab(tabId: string): void {
    for (const [key, ownership] of [...this.sessionTabs.entries()]) {
      if (ownership.tabId === tabId) {
        this.sessionTabs.delete(key)
      }
    }
    for (const [key, touched] of [...this.sessionTouchedTabs.entries()]) {
      touched.delete(tabId)
      if (touched.size === 0) {
        this.sessionTouchedTabs.delete(key)
      }
    }
  }

  private scopeKey(sessionId: string, agentId?: string): string {
    return `${sessionId}::${agentId || 'main'}`
  }

  getConfig(): BrowserUseConfig {
    return loadBrowserUseConfig({ env: this.env, bypassCache: true })
  }

  updateConfig(patch: Partial<BrowserUseConfig>): BrowserUseConfig {
    const updated = saveBrowserUseConfig(patch, { env: this.env })
    this.chromeManager.updateOptions({
      customExecutablePath: updated.chromeBinaryPath,
      customUserDataDir: updated.chromeUserDataDir,
    })
    this.syncBlockedPorts()
    this.chromeEngine?.setNoInPageOverlay(!updated.showCursorOverlay)
    return updated
  }

  async getStatus(): Promise<BrowserUseStatus> {
    const config = this.getConfig()
    const chrome = this.chromeManager.getState()
    const workspaceAvailable = Boolean(
      this.bridgeClient && this.workspaceEngine && this.bridgeClient.isConnected(),
    )

    const tabs: BrowserTabInfo[] = []
    if (workspaceAvailable && this.workspaceEngine) {
      try {
        const res = await this.bridgeClient!.rpc<{
          tabs?: BridgeTabDescriptor[]
        }>('tabs.list', {}, { timeoutMs: 2_000 })
        for (const t of res.tabs ?? []) {
          const existing = this.workspaceEngine.getTab(t.tabId)
          this.workspaceEngine.registerTab({
            ...(existing ?? {}),
            tabId: t.tabId,
            target: 'workspace',
            url: t.url,
            title: t.title,
            active: t.visible ?? existing?.active ?? false,
            ...(t.sessionId || existing?.ownerSessionId
              ? { ownerSessionId: t.sessionId ?? existing?.ownerSessionId }
              : {}),
            cdpSessionId: t.tabId,
          })
        }
      } catch {
        // Keep last known tabs if bridge is momentarily busy
      }
      tabs.push(...this.workspaceEngine.listTabs())
    }
    if (this.chromeEngine && this.chromeManager.getTransport()?.isConnected()) {
      tabs.push(...this.chromeEngine.listTabs())
    }

    const activeTakeover =
      this.workspaceEngine?.getActiveTakeover() ??
      this.chromeEngine?.getActiveTakeover() ??
      [...this.sessionTakeovers.values()].find(t => t.status === 'pending') ??
      null

    const controlState: BrowserControlState =
      activeTakeover?.status === 'pending'
        ? 'takeover'
        : this.workspaceEngine?.getControlState() === 'active' ||
            this.chromeEngine?.getControlState() === 'active'
          ? 'active'
          : 'idle'

    let activeTarget: BrowserTargetKind | null = null
    if (config.preferredTarget === 'chrome') {
      activeTarget =
        chrome.mode === 'live_attach' || chrome.mode === 'managed'
          ? 'chrome'
          : null
    } else if (config.preferredTarget === 'workspace') {
      activeTarget = workspaceAvailable ? 'workspace' : null
    } else if (chrome.mode === 'live_attach' || chrome.mode === 'managed') {
      activeTarget = 'chrome'
    } else if (workspaceAvailable) {
      activeTarget = 'workspace'
    }

    const activeTabId =
      activeTakeover?.tabId ??
      tabs.find(t => t.active)?.tabId ??
      tabs[0]?.tabId

    return {
      enabled: config.enabled,
      preferredTarget: config.preferredTarget,
      activeTarget,
      workspaceAvailable,
      chrome,
      controlState,
      ...(activeTabId ? { activeTabId } : {}),
      activeTakeover,
      tabs,
      config,
    }
  }

  async connectChrome(options: {
    browserId?: DetectedBrowserId
    timeoutMs?: number
  } = {}): Promise<{ chrome: ChromeConnectionState; status: BrowserUseStatus }> {
    const chrome = await this.chromeManager.connectLiveAttach(options)
    this.syncChromeEngine()
    const status = await this.getStatus()
    return { chrome, status }
  }

  async launchManagedChrome(options: {
    browserId?: DetectedBrowserId
    headless?: boolean
  } = {}): Promise<{ chrome: ChromeConnectionState; status: BrowserUseStatus }> {
    const config = this.getConfig()
    const isHeadlessLinux =
      process.platform === 'linux' &&
      !this.env.DISPLAY?.trim() &&
      !this.env.WAYLAND_DISPLAY?.trim()
    const chrome = await this.chromeManager.launchManagedChrome({
      browserId: options.browserId,
      headless: options.headless ?? (isHeadlessLinux ? true : config.managedChromeHeadless),
    })
    this.syncChromeEngine()
    const status = await this.getStatus()
    return { chrome, status }
  }

  async connectRemoteCdp(
    cdpUrl?: string,
  ): Promise<{ chrome: ChromeConnectionState; status: BrowserUseStatus }> {
    const config = this.getConfig()
    const targetUrl =
      cdpUrl?.trim() ||
      config.chromeCdpUrl?.trim() ||
      this.env.CC_HAHA_CHROME_CDP_URL?.trim() ||
      ''
    if (!targetUrl) {
      throw ApiError.badRequest('chromeCdpUrl or CC_HAHA_CHROME_CDP_URL is required')
    }
    const chrome = await this.chromeManager.connectRemoteCdp(targetUrl)
    this.syncChromeEngine()
    const status = await this.getStatus()
    return { chrome, status }
  }

  async disconnectChrome(): Promise<BrowserUseStatus> {
    this.stopAllLiveScreencasts()
    if (this.chromeEngine) {
      this.chromeEngine.dispose()
      this.chromeEngine = null
      this.chromeEngineTransport = null
    }
    await this.chromeManager.disconnect()
    return this.getStatus()
  }

  private async maybeAutoConnectChromeForRemote(
    requested?: BrowserPreferredTarget,
    options?: { forceRemoteSession?: boolean },
  ): Promise<void> {
    const config = this.getConfig()
    if (!config.enabled) return
    const pref = requested && requested !== 'auto' ? requested : config.preferredTarget
    if (pref === 'workspace') return
    if (this.chromeManager.getTransport()?.isConnected()) return

    const isRemoteContext = getActiveServerMode() === 'remote' || options?.forceRemoteSession === true
    const workspaceReady = Boolean(
      this.bridgeClient && this.workspaceEngine && this.bridgeClient.isConnected(),
    )
    if (pref === 'auto' && workspaceReady && !isRemoteContext) return

    const cdpUrl = config.chromeCdpUrl?.trim() || this.env.CC_HAHA_CHROME_CDP_URL?.trim() || ''
    const allowManagedAutoLaunch =
      config.autoLaunchManagedChrome === true ||
      (isRemoteContext && config.autoLaunchManagedChrome !== false)

    if (!cdpUrl && !allowManagedAutoLaunch) return

    if (!this.autoConnectPromise) {
      this.autoConnectPromise = (async () => {
        try {
          if (cdpUrl) {
            const state = await this.chromeManager.connectRemoteCdp(cdpUrl)
            if (state.mode === 'managed') {
              this.syncChromeEngine()
              return
            }
          }
          if (allowManagedAutoLaunch) {
            const detected = this.chromeManager.detectBrowsers()
            if (detected.length > 0) {
              const isHeadlessLinux =
                process.platform === 'linux' &&
                !this.env.DISPLAY?.trim() &&
                !this.env.WAYLAND_DISPLAY?.trim()
              await this.chromeManager.launchManagedChrome({
                headless: isHeadlessLinux ? true : config.managedChromeHeadless,
              })
              this.syncChromeEngine()
            }
          }
        } catch {
          // Resolve will throw the standard descriptive 503/409 error below.
        } finally {
          this.autoConnectPromise = null
        }
      })()
    }
    await this.autoConnectPromise
  }

  private async resolveTargetWithAutoConnect(
    requested?: BrowserPreferredTarget,
    sessionId?: string,
  ): Promise<BrowserTargetKind> {
    const isRemoteSession = Boolean(sessionId && this.isRemoteSessionFn(sessionId))
    // Remote clients (e.g. a laptop connected to a LAN Mac mini) cannot view or
    // interact with the host's local Electron Workspace Browser, so always route
    // remote-observed sessions to streamable Chrome even if an older client or
    // prompt requested `workspace`.
    const effectiveRequested: BrowserPreferredTarget | undefined =
      isRemoteSession
        ? 'chrome'
        : requested
    try {
      return this.resolveTarget(effectiveRequested)
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === 'NO_BROWSER_TARGET_AVAILABLE' || error.code === 'CHROME_NOT_CONNECTED')
      ) {
        await this.maybeAutoConnectChromeForRemote(effectiveRequested, {
          forceRemoteSession: isRemoteSession,
        })
        return this.resolveTarget(effectiveRequested)
      }
      throw error
    }
  }

  private syncChromeEngine(): BrowserUseEngine | null {
    const transport = this.chromeManager.getTransport()
    if (!transport || !transport.isConnected()) {
      if (this.chromeEngine) {
        this.chromeEngine.dispose()
        this.chromeEngine = null
        this.chromeEngineTransport = null
      }
      return null
    }
    if (this.chromeEngine && this.chromeEngineTransport === transport) {
      return this.chromeEngine
    }
    this.chromeEngine?.dispose()
    const config = this.getConfig()
    this.chromeEngineTransport = transport
    this.chromeEngine = new BrowserUseEngine({
      transport,
      blockedLoopbackPorts: this.getBlockedLoopbackPorts(),
      noInPageOverlay: !config.showCursorOverlay,
      uiHooks: {
        onActivity: event => this.handleEngineActivity(event),
      },
    })
    return this.chromeEngine
  }

  private resolveTarget(requested?: BrowserPreferredTarget): BrowserTargetKind {
    const config = this.getConfig()
    if (!config.enabled) {
      throw new ApiError(
        403,
        'Browser Use is disabled. Enable it in Settings or the Composer "+" menu first.',
        'BROWSER_USE_DISABLED',
      )
    }

    const pref = requested && requested !== 'auto' ? requested : config.preferredTarget
    const chromeReady = Boolean(this.chromeManager.getTransport()?.isConnected())
    const workspaceReady = Boolean(
      this.bridgeClient && this.workspaceEngine && this.bridgeClient.isConnected(),
    )

    if (pref === 'chrome') {
      if (!chromeReady) {
        throw new ApiError(
          409,
          'System Chrome is not connected. Connect Chrome or launch Managed Chrome in Settings -> Browser Use.',
          'CHROME_NOT_CONNECTED',
        )
      }
      return 'chrome'
    }

    if (pref === 'workspace') {
      if (!workspaceReady) {
        throw new ApiError(
          503,
          'Workspace Browser bridge is unavailable in this environment.',
          'WORKSPACE_BROWSER_UNAVAILABLE',
        )
      }
      return 'workspace'
    }

    // 'auto': prefer connected Chrome if explicitly connected, else Workspace Browser
    if (chromeReady) return 'chrome'
    if (workspaceReady) return 'workspace'

    throw new ApiError(
      503,
      'No Browser Use target is ready. Open the Desktop app for Workspace Browser or connect Chrome in Settings.',
      'NO_BROWSER_TARGET_AVAILABLE',
    )
  }

  private async ensureTargetTab(options: {
    target: BrowserTargetKind
    tabId?: string
    url?: string
    sessionId: string
    agentId?: string
  }): Promise<{ engine: BrowserUseEngine; tab: BrowserTabInfo }> {
    const key = this.scopeKey(options.sessionId, options.agentId)
    const remembered = this.sessionTabs.get(key)
    const rememberedTabId =
      remembered && remembered.target === options.target
        ? remembered.tabId
        : undefined
    let desiredTabId = options.tabId ?? rememberedTabId

    if (options.target === 'workspace') {
      if (!this.bridgeClient || !this.workspaceEngine) {
        throw new ApiError(
          503,
          'Workspace Browser bridge is unavailable',
          'WORKSPACE_BROWSER_UNAVAILABLE',
        )
      }
      // Never allow one session to hijack a workspace browser tab owned by a
      // different session (e.g., from a stale or cross-session tabId).
      if (desiredTabId) {
        const known = this.workspaceEngine.getTab(desiredTabId)
        if (known?.ownerSessionId && known.ownerSessionId !== options.sessionId) {
          const fallbackKnown = rememberedTabId
            ? this.workspaceEngine.getTab(rememberedTabId)
            : null
          desiredTabId =
            rememberedTabId &&
            (!fallbackKnown?.ownerSessionId ||
              fallbackKnown.ownerSessionId === options.sessionId)
              ? rememberedTabId
              : undefined
        }
      }
      const config = this.getConfig()
      const revealWorkbench = await this.shouldRevealWorkspacePanel(config)
      if (options.url) {
        this.workspaceEngine.navigationGuard.assertAllowed(options.url)
      }
      const ensured = await this.bridgeClient.rpc<BridgeTabDescriptor>(
        'tabs.ensure',
        {
          sessionId: options.sessionId,
          ...(desiredTabId ? { tabId: desiredTabId } : {}),
          ...(options.url ? { url: options.url } : {}),
          focus: true,
          revealWorkbench,
        },
      )
      if (ensured.sessionId && ensured.sessionId !== options.sessionId) {
        throw new ApiError(
          409,
          `Workspace browser tab ${ensured.tabId} belongs to another session`,
          'WORKSPACE_TAB_SESSION_MISMATCH',
        )
      }
      const tab = this.workspaceEngine.registerTab({
        tabId: ensured.tabId,
        target: 'workspace',
        url: ensured.url || options.url || 'about:blank',
        title: ensured.title || '',
        active: true,
        ownerSessionId: ensured.sessionId ?? options.sessionId,
        ownerAgentId: options.agentId,
        cdpSessionId: ensured.tabId,
      })
      this.recordTabOwnership(
        options.sessionId,
        options.agentId,
        'workspace',
        tab.tabId,
      )
      return { engine: this.workspaceEngine, tab }
    }

    // System / Managed Chrome
    const engine = this.syncChromeEngine()
    const transport = this.chromeManager.getTransport()
    if (!engine || !transport) {
      throw new ApiError(409, 'System Chrome is not connected', 'CHROME_NOT_CONNECTED')
    }

    if (options.url) {
      engine.navigationGuard.assertAllowed(options.url)
    }

    let tab = desiredTabId ? engine.getTab(desiredTabId) : null
    if (!tab && this.chromeManager.getState().mode === 'managed') {
      // In Managed Isolated Chrome (owned exclusively by cc-haha), reuse the
      // initial blank `about:blank` tab if nobody owns it yet so Live View never
      // gets stranded watching an orphaned blank Tab #1 while the agent works on Tab #2.
      try {
        const targetRes = await transport.send<{
          targetInfos?: Array<{ targetId: string; type: string; title: string; url: string }>
        }>('Target.getTargets', undefined, { timeoutMs: 3_000 })
        const reusableBlank = (targetRes.targetInfos ?? []).find((t) => {
          if (t.type !== 'page') return false
          if (t.url !== 'about:blank' && t.url !== '') return false
          const existing = engine.getTab(t.targetId)
          return !existing?.ownerSessionId || existing.ownerSessionId === options.sessionId
        })
        if (reusableBlank) {
          const existing = engine.getTab(reusableBlank.targetId)
          let cdpSessionId = existing?.cdpSessionId
          if (!cdpSessionId) {
            const attached = await transport.send<{ sessionId: string }>(
              'Target.attachToTarget',
              { targetId: reusableBlank.targetId, flatten: true },
            )
            cdpSessionId = attached.sessionId
          }
          this.chromeManager.pinTab(reusableBlank.targetId)
          tab = engine.registerTab({
            ...(existing ?? {}),
            tabId: reusableBlank.targetId,
            target: 'chrome',
            targetId: reusableBlank.targetId,
            cdpSessionId,
            url: options.url ?? reusableBlank.url ?? 'about:blank',
            title: existing?.title ?? '',
            active: true,
            pinned: true,
            ownerSessionId: options.sessionId,
            ownerAgentId: options.agentId,
          })
          if (options.url && options.url !== 'about:blank') {
            await transport.send('Page.navigate', { url: options.url }, { sessionId: cdpSessionId, timeoutMs: 10_000 }).catch(() => {})
          }
        }
      } catch {
        // Fall back to creating a fresh target below
      }
    }
    if (!tab) {
      // Tab Pinning: in Live Attach mode, create and pin a dedicated agent tab
      // so we never hijack the user's active browser tab!
      const created = await transport.send<{ targetId: string }>(
        'Target.createTarget',
        { url: options.url ?? 'about:blank' },
      )
      const attached = await transport.send<{ sessionId: string }>(
        'Target.attachToTarget',
        { targetId: created.targetId, flatten: true },
      )
      this.chromeManager.pinTab(created.targetId)
      tab = engine.registerTab({
        tabId: created.targetId,
        target: 'chrome',
        targetId: created.targetId,
        cdpSessionId: attached.sessionId,
        url: options.url ?? 'about:blank',
        title: '',
        active: true,
        pinned: true,
        ownerSessionId: options.sessionId,
        ownerAgentId: options.agentId,
      })
    } else if (!tab.cdpSessionId) {
      const targetId = tab.targetId ?? tab.tabId
      const attached = await transport.send<{ sessionId: string }>(
        'Target.attachToTarget',
        { targetId, flatten: true },
      )
      tab = engine.registerTab({
        ...tab,
        cdpSessionId: attached.sessionId,
        ownerSessionId: options.sessionId,
        ownerAgentId: options.agentId,
      })
    }

    // Activate the tab so Chrome's compositor ticks for Page.startScreencast.
    void transport.send('Target.activateTarget', { targetId: tab.targetId ?? tab.tabId }, { timeoutMs: 2_000 }).catch(() => {})
    if (tab.cdpSessionId) {
      void transport.send('Page.bringToFront', undefined, { sessionId: tab.cdpSessionId, timeoutMs: 2_000 }).catch(() => {})
    }

    this.recordTabOwnership(
      options.sessionId,
      options.agentId,
      'chrome',
      tab.tabId,
    )
    void this.rebindFollowViewersToTab(tab.tabId, 'chrome', options.sessionId)
    return { engine, tab }
  }

  async executeTabs(
    input: BrowserTabsInput & {
      sessionId: string
      agentId?: string
      signal?: AbortSignal
    },
  ): Promise<Record<string, unknown>> {
    const target = await this.resolveTargetWithAutoConnect(input.target, input.sessionId)

    if (target === 'workspace') {
      if (!this.bridgeClient || !this.workspaceEngine) {
        throw new ApiError(503, 'Workspace Browser bridge is unavailable')
      }
      if (input.action === 'list') {
        const res = await this.bridgeClient.rpc<{ tabs?: BridgeTabDescriptor[] }>(
          'tabs.list',
          { sessionId: input.sessionId },
          { signal: input.signal },
        )
        const tabs: BrowserTabInfo[] = []
        for (const t of res.tabs ?? []) {
          const existing = this.workspaceEngine.getTab(t.tabId)
          const ownerSessionId = t.sessionId ?? existing?.ownerSessionId
          if (ownerSessionId && ownerSessionId !== input.sessionId) {
            continue
          }
          tabs.push(
            this.workspaceEngine.registerTab({
              ...(existing ?? {}),
              tabId: t.tabId,
              target: 'workspace',
              url: t.url,
              title: t.title,
              active: t.visible ?? false,
              ownerSessionId: ownerSessionId ?? input.sessionId,
              cdpSessionId: t.tabId,
            }),
          )
        }
        return { target, tabs }
      }
      if (input.action === 'open') {
        if (input.url) {
          this.workspaceEngine.navigationGuard.assertAllowed(input.url)
        }
        const config = this.getConfig()
        const revealWorkbench = await this.shouldRevealWorkspacePanel(config)
        const ensured = await this.bridgeClient.rpc<BridgeTabDescriptor>(
          'tabs.ensure',
          {
            sessionId: input.sessionId,
            createNew: true,
            ...(input.url ? { url: input.url } : {}),
            focus: true,
            revealWorkbench,
          },
          { signal: input.signal },
        )
        if (ensured.sessionId && ensured.sessionId !== input.sessionId) {
          throw new ApiError(
            409,
            `Workspace browser tab ${ensured.tabId} belongs to another session`,
            'WORKSPACE_TAB_SESSION_MISMATCH',
          )
        }
        const tab = this.workspaceEngine.registerTab({
          tabId: ensured.tabId,
          target: 'workspace',
          url: ensured.url || input.url || 'about:blank',
          title: ensured.title || '',
          active: true,
          ownerSessionId: ensured.sessionId ?? input.sessionId,
          ownerAgentId: input.agentId,
          cdpSessionId: ensured.tabId,
        })
        this.recordTabOwnership(
          input.sessionId,
          input.agentId,
          'workspace',
          tab.tabId,
        )
        void this.rebindFollowViewersToTab(tab.tabId, 'workspace', input.sessionId)
        return {
          target,
          tab,
          tabs: this.workspaceEngine
            .listTabs()
            .filter(t => t.ownerSessionId === input.sessionId),
        }
      }
      if (input.action === 'focus') {
        if (!input.tabId) throw ApiError.badRequest('tabId is required for focus')
        const existing = this.workspaceEngine.getTab(input.tabId)
        if (existing?.ownerSessionId && existing.ownerSessionId !== input.sessionId) {
          throw new ApiError(
            403,
            `Workspace browser tab ${input.tabId} belongs to another session`,
            'WORKSPACE_TAB_SESSION_MISMATCH',
          )
        }
        const config = this.getConfig()
        const revealWorkbench = await this.shouldRevealWorkspacePanel(config)
        await this.bridgeClient.rpc(
          'tabs.focus',
          {
            tabId: input.tabId,
            sessionId: input.sessionId,
            revealWorkbench,
          },
          { signal: input.signal },
        )
        const tab = this.workspaceEngine.setActiveTab(input.tabId)
        this.recordTabOwnership(
          input.sessionId,
          input.agentId,
          'workspace',
          input.tabId,
        )
        void this.rebindFollowViewersToTab(input.tabId, 'workspace', input.sessionId)
        return { ok: true, target, tabId: input.tabId, ...(tab ? { tab } : {}) }
      }
      if (input.action === 'close') {
        if (!input.tabId) throw ApiError.badRequest('tabId is required for close')
        const existing = this.workspaceEngine.getTab(input.tabId)
        if (existing?.ownerSessionId && existing.ownerSessionId !== input.sessionId) {
          throw new ApiError(
            403,
            `Workspace browser tab ${input.tabId} belongs to another session`,
            'WORKSPACE_TAB_SESSION_MISMATCH',
          )
        }
        await this.bridgeClient.rpc(
          'tabs.close',
          { tabId: input.tabId, sessionId: input.sessionId },
          { signal: input.signal },
        )
        await this.workspaceTransport?.releaseLease(input.tabId)
        this.workspaceEngine.unregisterTab(input.tabId)
        this.handleWorkspaceTabClosed(input.tabId)
        return { ok: true, target, tabId: input.tabId }
      }
    }

    // Chrome target
    const engine = this.syncChromeEngine()
    const transport = this.chromeManager.getTransport()
    if (!engine || !transport) {
      throw new ApiError(409, 'System Chrome is not connected')
    }

    if (input.action === 'list') {
      const { targetInfos } = await transport.send<{
        targetInfos?: Array<{
          targetId: string
          type: string
          title: string
          url: string
        }>
      }>('Target.getTargets', undefined, { signal: input.signal })
      const tabs = (targetInfos ?? [])
        .filter(t => t.type === 'page')
        .map(t =>
          engine.registerTab({
            ...(engine.getTab(t.targetId) ?? {}),
            tabId: t.targetId,
            target: 'chrome',
            targetId: t.targetId,
            url: t.url,
            title: t.title,
            active: engine.getTab()?.tabId === t.targetId,
            pinned: this.chromeManager.isTabPinned(t.targetId),
          }),
        )
      return { target, tabs }
    }
    if (input.action === 'open') {
      if (input.url) {
        engine.navigationGuard.assertAllowed(input.url)
      }
      const created = await transport.send<{ targetId: string }>(
        'Target.createTarget',
        { url: input.url ?? 'about:blank' },
        { signal: input.signal },
      )
      const attached = await transport.send<{ sessionId: string }>(
        'Target.attachToTarget',
        { targetId: created.targetId, flatten: true },
        { signal: input.signal },
      )
      this.chromeManager.pinTab(created.targetId)
      const tab = engine.registerTab({
        tabId: created.targetId,
        target: 'chrome',
        targetId: created.targetId,
        cdpSessionId: attached.sessionId,
        url: input.url ?? 'about:blank',
        title: '',
        active: true,
        pinned: true,
        ownerSessionId: input.sessionId,
        ownerAgentId: input.agentId,
      })
      this.recordTabOwnership(
        input.sessionId,
        input.agentId,
        'chrome',
        tab.tabId,
      )
      void transport.send('Target.activateTarget', { targetId: tab.tabId }, { timeoutMs: 2_000 }).catch(() => {})
      void this.rebindFollowViewersToTab(tab.tabId, 'chrome', input.sessionId)
      return { target, tab, tabs: engine.listTabs() }
    }
    if (input.action === 'focus') {
      if (!input.tabId) throw ApiError.badRequest('tabId is required for focus')
      await transport.send(
        'Target.activateTarget',
        { targetId: input.tabId },
        { signal: input.signal },
      )
      const tab = engine.setActiveTab(input.tabId)
      void this.rebindFollowViewersToTab(input.tabId, 'chrome', input.sessionId)
      return { ok: true, target, tabId: input.tabId, ...(tab ? { tab } : {}) }
    }
    if (input.action === 'close') {
      if (!input.tabId) throw ApiError.badRequest('tabId is required for close')
      await transport.send(
        'Target.closeTarget',
        { targetId: input.tabId },
        { signal: input.signal },
      )
      engine.unregisterTab(input.tabId)
      this.chromeManager.unpinTab(input.tabId)
      this.clearTrackedTab(input.tabId)
      await this.handleChromeTabClosed(input.tabId)
      return { ok: true, target, tabId: input.tabId }
    }
    throw ApiError.badRequest(`Unsupported tabs action: ${String(input.action)}`)
  }

  async executeNavigate(
    input: BrowserNavigateInput & {
      sessionId: string
      agentId?: string
      signal?: AbortSignal
    },
  ): Promise<BrowserNavigateResult> {
    const target = await this.resolveTargetWithAutoConnect(input.target, input.sessionId)
    const { engine, tab } = await this.ensureTargetTab({
      target,
      tabId: input.tabId,
      sessionId: input.sessionId,
      agentId: input.agentId,
    })
    return engine.navigate({
      tabId: tab.tabId,
      url: input.url,
      action: input.action,
      waitUntil: input.waitUntil,
      timeoutMs: input.timeoutMs,
      sessionId: input.sessionId,
      agentId: input.agentId,
      signal: input.signal,
    })
  }

  async executeSnapshot(
    input: BrowserSnapshotInput & {
      sessionId: string
      agentId?: string
      signal?: AbortSignal
    },
  ): Promise<BrowserSnapshotResult> {
    const target = await this.resolveTargetWithAutoConnect(input.target, input.sessionId)
    const { engine, tab } = await this.ensureTargetTab({
      target,
      tabId: input.tabId,
      sessionId: input.sessionId,
      agentId: input.agentId,
    })
    return engine.snapshot({
      tabId: tab.tabId,
      diff: input.diff,
      screenshot: input.screenshot,
      screenshotFormat: input.screenshotFormat,
      includeNonInteractive: input.includeNonInteractive,
      maxNodes: input.maxNodes,
      sessionId: input.sessionId,
      agentId: input.agentId,
      signal: input.signal,
    })
  }

  async executeAct(
    input: BrowserActInput & {
      sessionId: string
      agentId?: string
      signal?: AbortSignal
    },
  ): Promise<BrowserActResult> {
    const target = await this.resolveTargetWithAutoConnect(input.target, input.sessionId)
    const { engine, tab } = await this.ensureTargetTab({
      target,
      tabId: input.tabId,
      sessionId: input.sessionId,
      agentId: input.agentId,
    })
    return engine.act({
      tabId: tab.tabId,
      steps: input.steps as FlatActionStep[],
      stopOnNavigation: input.stopOnNavigation,
      autoTakeoverOnSensitive: input.autoTakeoverOnSensitive,
      sessionId: input.sessionId,
      agentId: input.agentId,
      signal: input.signal,
    })
  }

  async executeInspect(
    input: BrowserInspectInput & {
      sessionId: string
      agentId?: string
      signal?: AbortSignal
    },
  ): Promise<BrowserInspectResult> {
    const target = await this.resolveTargetWithAutoConnect(input.target, input.sessionId)
    const { engine, tab } = await this.ensureTargetTab({
      target,
      tabId: input.tabId,
      sessionId: input.sessionId,
      agentId: input.agentId,
    })
    return engine.inspect({
      tabId: tab.tabId,
      kind: input.kind,
      selector: input.selector,
      expression: input.expression,
      limit: input.limit,
      maxChars: input.maxChars,
      sessionId: input.sessionId,
      agentId: input.agentId,
      signal: input.signal,
    })
  }

  async executeTakeover(
    input: BrowserTakeoverInput & {
      sessionId: string
      agentId?: string
    },
  ): Promise<BrowserTakeoverState> {
    const target = await this.resolveTargetWithAutoConnect(input.target, input.sessionId)
    const { engine, tab } = await this.ensureTargetTab({
      target,
      tabId: input.tabId,
      sessionId: input.sessionId,
      agentId: input.agentId,
    })
    const takeover = await engine.requestTakeover({
      tabId: tab.tabId,
      reason: input.reason,
      message: input.message,
      sessionId: input.sessionId,
      agentId: input.agentId,
    })
    this.sessionTakeovers.set(input.sessionId, {
      ...takeover,
      sessionId: input.sessionId,
    })
    return takeover
  }

  getPendingTakeover(sessionId: string): BrowserTakeoverState | null {
    const tracked = this.sessionTakeovers.get(sessionId)
    if (tracked?.status === 'pending') {
      return { ...tracked, sessionId }
    }
    const workspaceTakeover = this.workspaceEngine?.getActiveTakeover({ sessionId })
    if (
      workspaceTakeover?.status === 'pending' &&
      workspaceTakeover.sessionId === sessionId
    ) {
      return { ...workspaceTakeover, sessionId }
    }
    const chromeTakeover = this.chromeEngine?.getActiveTakeover({ sessionId })
    if (
      chromeTakeover?.status === 'pending' &&
      chromeTakeover.sessionId === sessionId
    ) {
      return { ...chromeTakeover, sessionId }
    }
    return null
  }

  listPendingTakeovers(): Array<BrowserTakeoverState & { sessionId: string }> {
    const bySession = new Map<string, BrowserTakeoverState & { sessionId: string }>()
    for (const [sessionId, takeover] of this.sessionTakeovers) {
      if (takeover.status === 'pending') {
        bySession.set(sessionId, { ...takeover, sessionId })
      }
    }
    for (const engine of [this.workspaceEngine, this.chromeEngine]) {
      for (const takeover of engine?.getActiveTakeovers() ?? []) {
        if (
          takeover.status === 'pending' &&
          takeover.sessionId &&
          !bySession.has(takeover.sessionId)
        ) {
          bySession.set(takeover.sessionId, { ...takeover, sessionId: takeover.sessionId })
        }
      }
    }
    return [...bySession.values()]
  }

  hasPendingTakeover(sessionId: string): boolean {
    return this.getPendingTakeover(sessionId) !== null
  }

  private claimPendingTakeover(
    sessionId: string,
    takeoverId?: string,
  ): BrowserTakeoverState | null {
    if (this.settlingTakeovers.has(sessionId)) {
      return null
    }
    const candidates: Array<BrowserTakeoverState | null | undefined> = [
      this.sessionTakeovers.get(sessionId),
      this.workspaceEngine?.getActiveTakeover({ sessionId, takeoverId }),
      this.chromeEngine?.getActiveTakeover({ sessionId, takeoverId }),
    ]
    const match = candidates.find(candidate => {
      if (!candidate || candidate.status !== 'pending') return false
      if (candidate.sessionId && candidate.sessionId !== sessionId) return false
      if (takeoverId && candidate.takeoverId !== takeoverId) return false
      return true
    })
    if (!match) {
      return null
    }
    this.settlingTakeovers.add(sessionId)
    this.sessionTakeovers.delete(sessionId)
    return { ...match, sessionId }
  }

  async resumeTakeover(options: {
    sessionId: string
    takeoverId?: string
    note?: string
  }): Promise<{
    resumed: boolean
    turnResumed?: boolean
    resumeError?: string
    takeover?: BrowserTakeoverState
  }> {
    const claimed = this.claimPendingTakeover(
      options.sessionId,
      options.takeoverId,
    )
    if (!claimed) {
      return { resumed: false }
    }

    try {
      let resumed: BrowserTakeoverState | null = null
      if (
        this.workspaceEngine?.getActiveTakeover({
          takeoverId: claimed.takeoverId,
        })
      ) {
        resumed = await this.workspaceEngine.resumeTakeover(claimed.takeoverId)
      }
      if (
        !resumed &&
        this.chromeEngine?.getActiveTakeover({
          takeoverId: claimed.takeoverId,
        })
      ) {
        resumed = await this.chromeEngine.resumeTakeover(claimed.takeoverId)
      }

      if (!resumed) {
        resumed = { ...claimed, status: 'resumed' }
        this.broadcastFn(options.sessionId, {
          type: 'browser_use_takeover',
          takeover: resumed,
        })
      }
      this.broadcastLiveViewStatus(claimed.tabId, 'active')

      const resumeMessage = options.note
        ? `[Browser Use] The user completed the manual browser takeover (${options.note}). Call BrowserSnapshot to observe the updated page and continue.`
        : '[Browser Use] The user completed the manual browser takeover. Call BrowserSnapshot to observe the updated page and continue.'

      let turnResumed = false
      let resumeError: string | undefined
      if (this.submitResumeTurnFn) {
        try {
          await this.submitResumeTurnFn(options.sessionId, resumeMessage)
          turnResumed = true
        } catch (err) {
          resumeError = err instanceof Error ? err.message : String(err)
          console.warn(
            `[BrowserUse] Failed to submit resume turn for ${options.sessionId}: ${resumeError}`,
          )
        }
      } else if (
        this.serverPort > 0 &&
        (getSessionTurnState(options.sessionId) === 'idle' ||
          (await this.waitForSessionIdleFn(options.sessionId, 8_000)))
      ) {
        try {
          await submitSessionTurn(options.sessionId, resumeMessage, {
            serverHost: this.serverHost,
            serverPort: this.serverPort,
            messageId: randomUUID(),
            sourceSessionId: options.sessionId,
          })
          turnResumed = true
        } catch (err) {
          resumeError = err instanceof Error ? err.message : String(err)
          console.warn(
            `[BrowserUse] Failed to submit resume turn for ${options.sessionId}: ${resumeError}`,
          )
        }
      }

      return {
        resumed: true,
        turnResumed,
        ...(resumeError ? { resumeError } : {}),
        takeover: resumed,
      }
    } finally {
      this.settlingTakeovers.delete(options.sessionId)
    }
  }

  private async releaseTabScope(
    tabs: Map<string, BrowserTargetKind>,
  ): Promise<number> {
    let released = 0
    for (const [tabId, target] of tabs.entries()) {
      released += 1
      if (target === 'workspace') {
        await this.workspaceEngine?.releaseControl(tabId)
        await this.workspaceTransport?.releaseLease(tabId)
        this.workspaceEngine?.resetTabDomains(tabId)
      } else if (target === 'chrome') {
        await this.chromeEngine?.releaseControl(tabId)
      }
    }
    return released
  }

  private async releaseAllTabsForSession(sessionId: string): Promise<number> {
    const prefix = `${sessionId}::`
    const tabsToRelease = new Map<string, BrowserTargetKind>()
    for (const [key, touched] of [...this.sessionTouchedTabs.entries()]) {
      if (!key.startsWith(prefix)) continue
      for (const [tabId, target] of touched.entries()) {
        tabsToRelease.set(tabId, target)
      }
      this.sessionTouchedTabs.delete(key)
    }
    for (const [key, ownership] of [...this.sessionTabs.entries()]) {
      if (!key.startsWith(prefix)) continue
      tabsToRelease.set(ownership.tabId, ownership.target)
    }
    return this.releaseTabScope(tabsToRelease)
  }

  async abortTakeover(options: {
    sessionId: string
    takeoverId?: string
    reason?: string
  }): Promise<{ takeover?: BrowserTakeoverState; stopped?: boolean }> {
    const isStopRequest = options.reason === 'user_stopped'
    const alreadySettling = this.settlingTakeovers.has(options.sessionId)
    const claimed = this.claimPendingTakeover(
      options.sessionId,
      options.takeoverId,
    )
    if (!claimed) {
      if (alreadySettling) {
        return {}
      }
      const releasedCount = await this.releaseAllTabsForSession(
        options.sessionId,
      )
      if (isStopRequest || releasedCount > 0) {
        try {
          this.stopSessionFn(options.sessionId)
        } catch {
          // Best-effort turn stop
        }
        return { stopped: true }
      }
      return {}
    }

    try {
      let aborted: BrowserTakeoverState | null = null
      if (
        this.workspaceEngine?.getActiveTakeover({
          takeoverId: claimed.takeoverId,
        })
      ) {
        aborted = await this.workspaceEngine.abortTakeover(claimed.takeoverId)
      }
      if (
        !aborted &&
        this.chromeEngine?.getActiveTakeover({
          takeoverId: claimed.takeoverId,
        })
      ) {
        aborted = await this.chromeEngine.abortTakeover(claimed.takeoverId)
      }

      if (!aborted) {
        aborted = {
          ...claimed,
          status: 'aborted',
          ...(options.reason ? { message: options.reason } : {}),
        }
        this.broadcastFn(options.sessionId, {
          type: 'browser_use_takeover',
          takeover: aborted,
        })
      }
      this.broadcastLiveViewStatus(claimed.tabId, 'idle')

      if (isStopRequest) {
        await this.releaseAllTabsForSession(options.sessionId)
        try {
          this.stopSessionFn(options.sessionId)
        } catch {
          // Best-effort turn stop
        }
      }

      return { takeover: aborted, ...(isStopRequest ? { stopped: true } : {}) }
    } finally {
      this.settlingTakeovers.delete(options.sessionId)
    }
  }

  async cleanupAfterTurn(options: {
    sessionId: string
    agentId?: string
  }): Promise<{ ok: true; preservedTakeover: boolean }> {
    const activeTakeover = this.sessionTakeovers.get(options.sessionId)
    if (
      activeTakeover &&
      activeTakeover.status === 'pending' &&
      (!options.agentId || !activeTakeover.agentId || activeTakeover.agentId === options.agentId)
    ) {
      return { ok: true, preservedTakeover: true }
    }

    const key = this.scopeKey(options.sessionId, options.agentId)
    const touched = this.sessionTouchedTabs.get(key)
    const tabsToRelease = new Map<string, BrowserTargetKind>(touched ?? [])
    this.sessionTouchedTabs.delete(key)

    const lastOwnership = this.sessionTabs.get(key)
    if (lastOwnership) {
      tabsToRelease.set(lastOwnership.tabId, lastOwnership.target)
    }

    if (tabsToRelease.size === 0) {
      return { ok: true, preservedTakeover: false }
    }

    await this.releaseTabScope(tabsToRelease)
    return { ok: true, preservedTakeover: false }
  }

  async requestTakeoverFromUi(options: {
    tabId?: string
    sessionId?: string
    reason?: string
  }): Promise<{ takeover: BrowserTakeoverState; sessionId: string; tabId: string }> {
    const resolvedSessionId =
      options.sessionId?.trim() ||
      (options.tabId ? this.findSessionIdForTab(options.tabId) : undefined) ||
      [...this.sessionTabs.values()].pop()?.sessionId
    if (!resolvedSessionId) {
      throw ApiError.notFound('No active browser session found to take over')
    }

    const message =
      !options.reason || options.reason.trim() === '' || options.reason.trim() === 'user_requested'
        ? 'User took over browser control.'
        : options.reason.trim()

    let tabId = options.tabId?.trim()
    let engine: BrowserUseEngine | null = null

    if (tabId && this.chromeEngine?.getTab(tabId)) {
      engine = this.chromeEngine
    } else if (tabId && this.workspaceEngine?.getTab(tabId)) {
      engine = this.workspaceEngine
    } else {
      const owned = [...this.sessionTabs.values()].find((entry) => entry.sessionId === resolvedSessionId)
      if (owned) {
        tabId = owned.tabId
        engine = owned.target === 'chrome' ? this.chromeEngine : this.workspaceEngine
      } else if (this.chromeEngine) {
        const activeChromeTab = this.chromeEngine.getTab()
        if (activeChromeTab) {
          tabId = activeChromeTab.tabId
          engine = this.chromeEngine
        }
      }
    }

    if (!engine || !tabId) {
      throw ApiError.notFound('No active browser tab found for takeover')
    }

    const takeover = await engine.requestTakeover({
      tabId,
      reason: 'user_requested',
      message,
      sessionId: resolvedSessionId,
    })
    const enriched = { ...takeover, sessionId: resolvedSessionId }
    this.sessionTakeovers.set(resolvedSessionId, enriched)
    this.broadcastLiveViewStatus(tabId, 'takeover')

    try {
      this.stopSessionFn(resolvedSessionId)
    } catch {
      // Best-effort turn interrupt
    }

    return { takeover: enriched, sessionId: resolvedSessionId, tabId }
  }

  private clearLiveStreamTimers(stream: ActiveLiveScreencast): void {
    if (stream.keepaliveTimer) {
      clearInterval(stream.keepaliveTimer)
      stream.keepaliveTimer = undefined
    }
    if (stream.fallbackPollTimer) {
      clearInterval(stream.fallbackPollTimer)
      stream.fallbackPollTimer = undefined
    }
    if (stream.pendingFlushTimer) {
      clearTimeout(stream.pendingFlushTimer)
      stream.pendingFlushTimer = undefined
    }
    if (stream.postActionCaptureTimer) {
      clearTimeout(stream.postActionCaptureTimer)
      stream.postActionCaptureTimer = undefined
    }
    stream.pendingFrame = null
  }

  private async listChromeLiveTabs(activeTabId?: string): Promise<RemoteBrowserLiveTabSummary[]> {
    const transport = this.chromeManager.getTransport()
    const engine = this.chromeEngine
    if (!transport || !transport.isConnected()) return []
    try {
      const targetRes = await transport.send<{
        targetInfos?: Array<{ targetId: string; type: string; title: string; url: string }>
      }>('Target.getTargets', undefined, { timeoutMs: 2_500 })
      const pages = (targetRes.targetInfos ?? []).filter((t) => t.type === 'page')
      return pages.map((t) => {
        const tracked = engine?.getTab(t.targetId)
        return {
          tabId: t.targetId,
          url: tracked?.url && tracked.url !== 'about:blank' ? tracked.url : (t.url || 'about:blank'),
          title: tracked?.title || t.title || '',
          active: activeTabId ? t.targetId === activeTabId : Boolean(tracked?.active),
        }
      })
    } catch {
      // Fall back to engine-tracked tabs only when Target.getTargets fails
      return (engine?.listTabs() ?? []).map((t) => ({
        tabId: t.tabId,
        url: t.url || 'about:blank',
        title: t.title || '',
        active: activeTabId ? t.tabId === activeTabId : t.active,
      }))
    }
  }

  private sendFrameToViewers(
    stream: ActiveLiveScreencast,
    msg: RemoteBrowserLiveFrameMessage,
    onlyViewerId?: string,
  ): void {
    if (onlyViewerId) {
      const viewer = stream.viewers.get(onlyViewerId)
      if (!viewer || viewer.isCongested?.()) return
      try {
        viewer.send(msg)
      } catch {
        // ignore viewer send error
      }
      return
    }
    for (const viewer of stream.viewers.values()) {
      if (viewer.isCongested?.()) continue
      try {
        viewer.send(msg)
      } catch {
        // ignore viewer send error
      }
    }
  }

  private emitScreencastFrame(
    stream: ActiveLiveScreencast,
    msg: RemoteBrowserLiveFrameMessage,
  ): void {
    stream.lastFrame = msg
    stream.lastFrameFingerprint = frameFingerprint(msg.data)
    const now = Date.now()
    const elapsed = now - stream.lastFrameSentAt
    if (stream.minFrameIntervalMs > 0 && elapsed < stream.minFrameIntervalMs) {
      // Trailing-edge coalescing: retain the latest frame and flush once the
      // rate-limit window opens so the final settled paint of a navigation,
      // scroll, or click is NEVER dropped permanently.
      stream.pendingFrame = msg
      if (!stream.pendingFlushTimer) {
        const delay = Math.max(1, stream.minFrameIntervalMs - elapsed)
        stream.pendingFlushTimer = setTimeout(() => {
          stream.pendingFlushTimer = undefined
          const pending = stream.pendingFrame
          stream.pendingFrame = null
          if (!pending || stream.viewers.size === 0) return
          if (this.liveScreencasts.get(stream.tabId) !== stream) return
          stream.lastFrameSentAt = Date.now()
          this.sendFrameToViewers(stream, pending)
        }, delay)
        stream.pendingFlushTimer.unref?.()
      }
      return
    }
    if (stream.pendingFlushTimer) {
      clearTimeout(stream.pendingFlushTimer)
      stream.pendingFlushTimer = undefined
    }
    stream.pendingFrame = null
    stream.lastFrameSentAt = now
    this.sendFrameToViewers(stream, msg)
  }

  private async shouldRevealWorkspacePanel(config: BrowserUseConfig): Promise<boolean> {
    if (!config.autoOpenWorkspacePanel) return false
    try {
      const pipEnabled = await this.isLivePreviewPipEnabledFn()
      return !pipEnabled
    } catch {
      return config.autoOpenWorkspacePanel
    }
  }

  private getLiveTransportAndEngine(target: BrowserTargetKind): {
    transport: CdpTransport | null
    engine: BrowserUseEngine | null
  } {
    if (target === 'workspace') {
      return {
        transport: this.workspaceTransport,
        engine: this.workspaceEngine,
      }
    }
    return {
      transport: this.chromeManager.getTransport(),
      engine: this.chromeEngine,
    }
  }

  private async captureFallbackFrame(
    stream: ActiveLiveScreencast,
    options?: { force?: boolean; onlyViewerId?: string },
  ): Promise<void> {
    if (stream.viewers.size === 0) return
    if (this.liveScreencasts.get(stream.tabId) !== stream) return
    if (!options?.onlyViewerId && stream.captureInFlight) return

    const { transport, engine } = this.getLiveTransportAndEngine(stream.target)
    if (!transport || !transport.isConnected() || !engine) return
    if (
      stream.target === 'workspace'
      && !options?.force
      && !this.workspaceTransport?.hasLease(stream.cdpSessionId)
      && engine.getControlState(stream.tabId) === 'idle'
    ) {
      // Do not re-acquire a CDP lease for background polling after turn cleanup
      // has already released the workspace tab lease.
      return
    }

    if (!options?.onlyViewerId) {
      stream.captureInFlight = true
    }
    try {
      const [metrics, shot] = await Promise.all([
        transport
          .send<{
            cssLayoutViewport?: { clientWidth?: number; clientHeight?: number }
            layoutViewport?: { clientWidth?: number; clientHeight?: number }
          }>('Page.getLayoutMetrics', undefined, { sessionId: stream.cdpSessionId, timeoutMs: 2_000 })
          .catch(() => null),
        transport.send<{ data?: string }>(
          'Page.captureScreenshot',
          { format: 'jpeg', quality: LIVE_SCREENCAST_QUALITY, fromSurface: true },
          { sessionId: stream.cdpSessionId, timeoutMs: 3_000 },
        ),
      ])
      if (!shot?.data) return
      if (this.liveScreencasts.get(stream.tabId) !== stream) return
      if (options?.onlyViewerId && !stream.viewers.has(options.onlyViewerId)) return
      if (!options?.onlyViewerId && stream.viewers.size === 0) return

      const fp = frameFingerprint(shot.data)
      if (!options?.force && !options?.onlyViewerId && fp === stream.lastFrameFingerprint) {
        return
      }

      const viewport = metrics?.cssLayoutViewport ?? metrics?.layoutViewport
      const width =
        typeof viewport?.clientWidth === 'number' && viewport.clientWidth > 0
          ? viewport.clientWidth
          : (stream.lastFrame?.width ?? 1280)
      const height =
        typeof viewport?.clientHeight === 'number' && viewport.clientHeight > 0
          ? viewport.clientHeight
          : (stream.lastFrame?.height ?? 800)
      const latestTab = engine.getTab(stream.tabId)
      const url = latestTab?.url || stream.lastUrl
      const title = latestTab?.title || stream.lastTitle
      stream.lastUrl = url
      stream.lastTitle = title

      const msg: RemoteBrowserLiveFrameMessage = {
        type: 'frame',
        tabId: stream.tabId,
        data: shot.data,
        format: 'jpeg',
        width,
        height,
        url,
        title,
        controlState: engine.getControlState(stream.tabId),
      }
      stream.lastFrame = msg
      stream.lastFrameFingerprint = fp
      stream.lastFrameSentAt = Date.now()
      this.sendFrameToViewers(stream, msg, options?.onlyViewerId)
    } catch {
      // Best-effort fallback capture; connection loss is handled by disconnect events
    } finally {
      if (!options?.onlyViewerId) {
        stream.captureInFlight = false
      }
    }
  }

  private scheduleFallbackCapture(
    stream: ActiveLiveScreencast,
    delayMs = LIVE_SCREENCAST_POST_ACTION_DELAY_MS,
  ): void {
    if (stream.viewers.size === 0) return
    const scheduledAt = Date.now()
    if (stream.postActionCaptureTimer) {
      clearTimeout(stream.postActionCaptureTimer)
    }
    stream.postActionCaptureTimer = setTimeout(() => {
      stream.postActionCaptureTimer = undefined
      if (this.liveScreencasts.get(stream.tabId) !== stream) return
      if (stream.viewers.size === 0) return
      // Skip if Chrome's push screencast already delivered a newer frame
      if (stream.lastScreencastFrameAt >= scheduledAt) return
      void this.captureFallbackFrame(stream)
    }, delayMs)
    stream.postActionCaptureTimer.unref?.()
  }

  private async syncLiveTabMetadata(stream: ActiveLiveScreencast): Promise<void> {
    if (this.liveScreencasts.get(stream.tabId) !== stream) return
    const { transport, engine } = this.getLiveTransportAndEngine(stream.target)
    if (!transport || !transport.isConnected() || !engine) return
    if (
      stream.target === 'workspace'
      && !this.workspaceTransport?.hasLease(stream.cdpSessionId)
      && engine.getControlState(stream.tabId) === 'idle'
    ) {
      return
    }
    const [titleRes, histRes, tabs] = await Promise.all([
      transport
        .send<{ result?: { value?: string } }>(
          'Runtime.evaluate',
          { expression: 'document.title || ""', returnByValue: true },
          { sessionId: stream.cdpSessionId, timeoutMs: 2_000 },
        )
        .catch(() => null),
      transport
        .send<{ currentIndex?: number; entries?: Array<{ id: number; url: string; title?: string }> }>(
          'Page.getNavigationHistory',
          undefined,
          { sessionId: stream.cdpSessionId, timeoutMs: 2_000 },
        )
        .catch(() => null),
      stream.target === 'chrome' ? this.listChromeLiveTabs(stream.tabId) : Promise.resolve(undefined),
    ])
    if (this.liveScreencasts.get(stream.tabId) !== stream) return

    const histEntries = histRes?.entries ?? []
    const histIdx = typeof histRes?.currentIndex === 'number' ? histRes.currentIndex : -1
    const currentHist = histIdx >= 0 ? histEntries[histIdx] : undefined
    const nextUrl = currentHist?.url || stream.lastUrl
    const evalTitle = typeof titleRes?.result?.value === 'string' ? titleRes.result.value : ''
    const nextTitle = evalTitle || currentHist?.title || stream.lastTitle
    if (histIdx >= 0 && histEntries.length > 0) {
      stream.canGoBack = histIdx > 0
      stream.canGoForward = histIdx < histEntries.length - 1
    }
    stream.lastUrl = nextUrl
    stream.lastTitle = nextTitle
    const existing = engine.getTab(stream.tabId)
    if (existing) {
      engine.registerTab({ ...existing, url: nextUrl, title: nextTitle })
    }
    this.broadcastLiveViewStatus(stream.tabId, engine.getControlState(stream.tabId), {
      url: nextUrl,
      title: nextTitle,
      canGoBack: stream.canGoBack,
      canGoForward: stream.canGoForward,
      tabs,
    })
  }

  getLiveTabControlState(tabId?: string): BrowserControlState {
    if (tabId) {
      const stream = this.liveScreencasts.get(tabId)
      if (stream?.target === 'workspace') {
        return this.workspaceEngine?.getControlState(tabId) ?? 'idle'
      }
    }
    return this.chromeEngine?.getControlState(tabId)
      ?? this.workspaceEngine?.getControlState(tabId)
      ?? 'idle'
  }

  private broadcastLiveViewStatus(
    tabId: string,
    controlState: BrowserControlState,
    overrides?: {
      url?: string
      title?: string
      canGoBack?: boolean
      canGoForward?: boolean
      tabs?: RemoteBrowserLiveTabSummary[]
      actionError?: string
    },
  ): void {
    const stream = this.liveScreencasts.get(tabId)
    if (!stream || stream.viewers.size === 0) return
    const { engine } = this.getLiveTransportAndEngine(stream.target)
    const currentTab = engine?.getTab(tabId)
    if (overrides?.url) stream.lastUrl = overrides.url
    if (overrides?.title !== undefined) stream.lastTitle = overrides.title
    if (overrides?.canGoBack !== undefined) stream.canGoBack = overrides.canGoBack
    if (overrides?.canGoForward !== undefined) stream.canGoForward = overrides.canGoForward
    const msg: RemoteBrowserLiveStatusMessage = {
      type: 'status',
      tabId,
      url: overrides?.url ?? currentTab?.url ?? stream.lastUrl,
      title: overrides?.title ?? currentTab?.title ?? stream.lastTitle,
      controlState,
      connected: true,
      canGoBack: stream.canGoBack,
      canGoForward: stream.canGoForward,
      ...(overrides?.tabs ? { tabs: overrides.tabs } : {}),
      ...(overrides?.actionError ? { actionError: overrides.actionError } : {}),
    }
    for (const viewer of stream.viewers.values()) {
      try {
        viewer.send(msg)
      } catch {
        // ignore viewer send error
      }
    }
  }

  private async resolveChromeLiveTab(
    requestedTabId?: string,
    sessionId?: string,
    options?: { strictTabMatch?: boolean; strictSessionScope?: boolean },
  ): Promise<{
    transport: CdpTransport
    engine: BrowserUseEngine
    tab: BrowserTabInfo
  }> {
    if (this.autoConnectPromise) {
      await this.autoConnectPromise.catch(() => {})
    }
    const transport = this.chromeManager.getTransport()
    const engine = this.syncChromeEngine()
    if (!transport || !transport.isConnected() || !engine) {
      throw new ApiError(
        409,
        'System Chrome is not connected for live view.',
        'CHROME_NOT_CONNECTED',
      )
    }
    const normalized = requestedTabId && requestedTabId !== 'active' ? requestedTabId : undefined
    const strict = Boolean(options?.strictTabMatch && normalized)
    const strictSession = Boolean(options?.strictSessionScope && sessionId)
    let tab: BrowserTabInfo | null = normalized ? engine.getTab(normalized) : null

    if (tab && strictSession && tab.ownerSessionId && tab.ownerSessionId !== sessionId) {
      throw new ApiError(
        403,
        `Chrome browser tab ${tab.tabId} belongs to another session`,
        'CHROME_TAB_SESSION_MISMATCH',
      )
    }

    if (!tab && !normalized && sessionId) {
      // Prefer the active Chrome tab owned by this chat session
      const owned = [...this.sessionTabs.values()]
        .reverse()
        .find((entry) => entry.sessionId === sessionId && entry.target === 'chrome')
      if (owned) {
        tab = engine.getTab(owned.tabId)
      }
      if (!tab) {
        tab = engine.listTabs().find((t) => t.ownerSessionId === sessionId) ?? null
      }
    }

    if (!tab && !normalized && !strictSession) {
      const active = engine.getTab()
      const allTracked = engine.listTabs()
      const nonBlankTracked = allTracked.find((t) => t.url && t.url !== 'about:blank')
      tab =
        (active && active.url && active.url !== 'about:blank' ? active : null) ??
        nonBlankTracked ??
        active ??
        allTracked[0] ??
        null
    }

    if (!tab && (!strictSession || Boolean(normalized))) {
      const targetRes = await transport.send<{
        targetInfos?: Array<{ targetId: string; type: string; title: string; url: string }>
      }>('Target.getTargets', undefined, { timeoutMs: 5_000 })
      const pageTargets = (targetRes.targetInfos ?? []).filter((t) => t.type === 'page')
      const pageTarget = strict || strictSession
        ? pageTargets.find((t) => t.targetId === normalized)
        : (normalized ? pageTargets.find((t) => t.targetId === normalized) : null) ??
          pageTargets.find((t) => t.url && t.url !== 'about:blank') ??
          pageTargets[0]
      if (pageTarget) {
        tab = engine.registerTab({
          tabId: pageTarget.targetId,
          target: 'chrome',
          url: pageTarget.url || 'about:blank',
          title: pageTarget.title || '',
          active: true,
        })
      }
    }

    if (!tab) {
      throw ApiError.notFound(
        strict
          ? `Chrome tab "${normalized}" is no longer open`
          : 'No active Chrome tab available for live view',
      )
    }

    if (!tab.cdpSessionId) {
      const attached = await transport.send<{ sessionId?: string }>(
        'Target.attachToTarget',
        { targetId: tab.tabId, flatten: true },
        { timeoutMs: 5_000 },
      )
      if (!attached?.sessionId) {
        throw ApiError.internal('Failed to attach CDP session to Chrome tab')
      }
      tab = engine.registerTab({
        ...tab,
        cdpSessionId: attached.sessionId,
      })
    }

    return { transport, engine, tab }
  }

  private async resolveWorkspaceLiveTab(
    requestedTabId?: string,
    sessionId?: string,
  ): Promise<{
    transport: CdpTransport
    engine: BrowserUseEngine
    tab: BrowserTabInfo
  }> {
    if (!this.workspaceTransport || !this.workspaceEngine || !this.bridgeClient) {
      throw new ApiError(
        409,
        'Workspace browser is not connected for live view.',
        'WORKSPACE_NOT_CONNECTED',
      )
    }
    const normalized = requestedTabId && requestedTabId !== 'active' ? requestedTabId : undefined
    let tab: BrowserTabInfo | null = normalized ? this.workspaceEngine.getTab(normalized) : null

    if (tab && sessionId && tab.ownerSessionId && tab.ownerSessionId !== sessionId) {
      throw new ApiError(
        403,
        `Workspace browser tab ${tab.tabId} belongs to another session`,
        'WORKSPACE_TAB_SESSION_MISMATCH',
      )
    }

    if (!tab && !normalized && sessionId) {
      const owned = [...this.sessionTabs.values()]
        .reverse()
        .find((entry) => entry.sessionId === sessionId && entry.target === 'workspace')
      if (owned) {
        tab = this.workspaceEngine.getTab(owned.tabId)
      }
      if (!tab) {
        tab = this.workspaceEngine.listTabs().find((t) => t.ownerSessionId === sessionId) ?? null
      }
    }

    // Only allow cross-session fallback when no sessionId scope was requested.
    if (!tab && !normalized && !sessionId) {
      tab = this.workspaceEngine.getTab() ?? this.workspaceEngine.listTabs()[0] ?? null
    }

    if (!tab) {
      const listed = await this.bridgeClient
        .rpc<{ tabs?: BridgeTabDescriptor[] }>(
          'tabs.list',
          sessionId ? { sessionId } : {},
          { timeoutMs: 3_000 },
        )
        .catch(() => null)
      const candidates = listed?.tabs ?? []
      const scopedCandidates = sessionId
        ? candidates.filter((t) => !t.sessionId || t.sessionId === sessionId)
        : candidates
      const match = (normalized ? scopedCandidates.find((t) => t.tabId === normalized) : null)
        ?? (sessionId ? candidates.find((t) => t.sessionId === sessionId) : null)
        ?? (!sessionId ? candidates[0] : undefined)
      if (match) {
        tab = this.workspaceEngine.registerTab({
          tabId: match.tabId,
          target: 'workspace',
          url: match.url || 'about:blank',
          title: match.title || '',
          active: true,
          ownerSessionId: match.sessionId ?? sessionId,
          cdpSessionId: match.tabId,
        })
      }
    }

    if (!tab) {
      throw ApiError.notFound('No active Workspace browser tab available for live view')
    }

    if (!tab.cdpSessionId) {
      tab = this.workspaceEngine.registerTab({
        ...tab,
        cdpSessionId: tab.tabId,
      })
    }

    return {
      transport: this.workspaceTransport,
      engine: this.workspaceEngine,
      tab,
    }
  }

  private async resolveLiveTab(
    target: BrowserTargetKind,
    requestedTabId?: string,
    sessionId?: string,
    options?: { strictTabMatch?: boolean; strictSessionScope?: boolean },
  ): Promise<{
    transport: CdpTransport
    engine: BrowserUseEngine
    tab: BrowserTabInfo
  }> {
    if (target === 'workspace') {
      return this.resolveWorkspaceLiveTab(requestedTabId, sessionId)
    }
    return this.resolveChromeLiveTab(requestedTabId, sessionId, options)
  }

  private getScreencastParams(pipMode: boolean): Record<string, unknown> {
    return pipMode
      ? {
          format: 'jpeg',
          quality: 74,
          maxWidth: 960,
          maxHeight: 600,
          everyNthFrame: 2,
        }
      : {
          format: 'jpeg',
          quality: LIVE_SCREENCAST_QUALITY,
          maxWidth: 1280,
          maxHeight: 800,
          everyNthFrame: LIVE_SCREENCAST_EVERY_NTH_FRAME,
        }
  }

  private async ensureLiveScreencastForTab(
    transport: CdpTransport,
    engine: BrowserUseEngine,
    tab: BrowserTabInfo,
    options: {
      target: BrowserTargetKind
      pipMode?: boolean
      minFrameIntervalMs: number
      keepaliveIntervalMs: number
      fallbackPollIntervalMs: number
    },
  ): Promise<ActiveLiveScreencast> {
    const tabId = tab.tabId
    const cdpSessionId = tab.cdpSessionId!
    const wantPipMode = options.pipMode === true
    const existing = this.liveScreencasts.get(tabId)
    if (existing) {
      // If a full-resolution interactive viewer attaches to a stream started in
      // compact PiP mode, upgrade the screencast resolution and cadence in-place.
      if (existing.pipMode && !wantPipMode) {
        existing.pipMode = false
        existing.minFrameIntervalMs = Math.min(existing.minFrameIntervalMs, options.minFrameIntervalMs)
        const hdParams = this.getScreencastParams(false)
        if (existing.target === 'chrome') {
          void transport.send('Target.activateTarget', { targetId: tabId }, { timeoutMs: 2_000 }).catch(() => {})
          void transport.send('Page.bringToFront', undefined, { sessionId: cdpSessionId, timeoutMs: 2_000 }).catch(() => {})
        }
        await transport
          .send('Page.startScreencast', hdParams, { sessionId: cdpSessionId, timeoutMs: 5_000 })
          .catch(() => {})
      }
      return existing
    }

    const viewers = new Map<string, LiveViewerHandle>()
    const activeStream: ActiveLiveScreencast = {
      tabId,
      target: options.target,
      pipMode: wantPipMode,
      cdpSessionId,
      viewers,
      unsubEvent: () => {},
      pendingFrame: null,
      lastFrame: null,
      lastFrameSentAt: 0,
      lastScreencastFrameAt: 0,
      lastFrameFingerprint: '',
      captureInFlight: false,
      minFrameIntervalMs: options.minFrameIntervalMs,
      lastUrl: tab.url,
      lastTitle: tab.title,
      canGoBack: false,
      canGoForward: false,
    }

    activeStream.unsubEvent = transport.onEvent((method, params, sessionId) => {
      if (method === 'Target.targetDestroyed') {
        if (params.targetId === tabId) {
          engine.unregisterTab(tabId)
          if (options.target === 'chrome') {
            this.chromeManager.unpinTab(tabId)
            void this.handleChromeTabClosed(tabId)
          } else {
            this.handleWorkspaceTabClosed(tabId)
          }
        }
        return
      }
      if (method === 'Target.detachedFromTarget') {
        const detachedSession = typeof params.sessionId === 'string' ? params.sessionId : undefined
        const detachedTarget = typeof params.targetId === 'string' ? params.targetId : undefined
        if (detachedSession === cdpSessionId || detachedTarget === tabId) {
          engine.unregisterTab(tabId)
          if (options.target === 'chrome') {
            this.chromeManager.unpinTab(tabId)
            void this.handleChromeTabClosed(tabId)
          } else {
            this.handleWorkspaceTabClosed(tabId)
          }
        }
        return
      }
      if (method === 'Target.targetInfoChanged') {
        const info = params.targetInfo && typeof params.targetInfo === 'object'
          ? (params.targetInfo as Record<string, unknown>)
          : null
        if (info?.targetId === tabId) {
          const nextUrl = typeof info.url === 'string' ? info.url : activeStream.lastUrl
          const nextTitle = typeof info.title === 'string' ? info.title : activeStream.lastTitle
          const current = engine.getTab(tabId)
          if (current) {
            engine.registerTab({ ...current, url: nextUrl, title: nextTitle })
          }
          this.broadcastLiveViewStatus(tabId, engine.getControlState(tabId), {
            url: nextUrl,
            title: nextTitle,
          })
        }
        return
      }
      if (sessionId !== cdpSessionId) return
      if (method === 'Inspector.detached') {
        if (options.target === 'chrome') {
          engine.unregisterTab(tabId)
          this.chromeManager.unpinTab(tabId)
          void this.handleChromeTabClosed(tabId)
        }
        return
      }
      if (method === 'Page.frameNavigated') {
        const frame = params.frame && typeof params.frame === 'object'
          ? (params.frame as Record<string, unknown>)
          : null
        const nextUrl = frame && !frame.parentId && typeof frame.url === 'string' ? frame.url : ''
        if (nextUrl) {
          activeStream.lastUrl = nextUrl
          const current = engine.getTab(tabId)
          if (current) {
            engine.registerTab({ ...current, url: nextUrl })
          }
          this.broadcastLiveViewStatus(tabId, engine.getControlState(tabId), { url: nextUrl })
          this.scheduleFallbackCapture(activeStream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
        }
        return
      }
      if (method === 'Page.navigatedWithinDocument') {
        const nextUrl = typeof params.url === 'string' ? params.url : ''
        if (nextUrl) {
          activeStream.lastUrl = nextUrl
          const current = engine.getTab(tabId)
          if (current) {
            engine.registerTab({ ...current, url: nextUrl })
          }
          void this.syncLiveTabMetadata(activeStream)
          this.scheduleFallbackCapture(activeStream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
        }
        return
      }
      if (method === 'Page.loadEventFired' || method === 'Page.domContentEventFired') {
        void this.syncLiveTabMetadata(activeStream)
        this.scheduleFallbackCapture(activeStream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
        return
      }
      if (method !== 'Page.screencastFrame') return
      const data = typeof params.data === 'string' ? params.data : ''
      const frameSessionId = typeof params.sessionId === 'number' ? params.sessionId : undefined
      const metadata = (params.metadata && typeof params.metadata === 'object'
        ? params.metadata
        : {}) as Record<string, unknown>
      if (frameSessionId !== undefined) {
        void transport
          .send('Page.screencastFrameAck', { sessionId: frameSessionId }, { sessionId: cdpSessionId, timeoutMs: 2_000 })
          .catch(() => {})
      }
      if (!data) return
      activeStream.lastScreencastFrameAt = Date.now()
      const currentTab = engine.getTab(tabId)
      const width = typeof metadata.deviceWidth === 'number' && metadata.deviceWidth > 0 ? metadata.deviceWidth : 1280
      const height = typeof metadata.deviceHeight === 'number' && metadata.deviceHeight > 0 ? metadata.deviceHeight : 800
      activeStream.lastUrl = currentTab?.url ?? activeStream.lastUrl
      activeStream.lastTitle = currentTab?.title ?? activeStream.lastTitle
      const msg: RemoteBrowserLiveFrameMessage = {
        type: 'frame',
        tabId,
        data,
        format: 'jpeg',
        width,
        height,
        url: activeStream.lastUrl,
        title: activeStream.lastTitle,
        controlState: engine.getControlState(tabId),
      }
      this.emitScreencastFrame(activeStream, msg)
    })

    if (options.keepaliveIntervalMs > 0) {
      activeStream.keepaliveTimer = setInterval(() => {
        this.broadcastLiveViewStatus(tabId, engine.getControlState(tabId))
      }, options.keepaliveIntervalMs)
      activeStream.keepaliveTimer.unref?.()
    }

    if (options.fallbackPollIntervalMs > 0) {
      activeStream.fallbackPollTimer = setInterval(() => {
        if (activeStream.viewers.size === 0 || activeStream.captureInFlight) return
        if (Date.now() - activeStream.lastScreencastFrameAt < LIVE_SCREENCAST_STALE_MS) return
        void this.captureFallbackFrame(activeStream)
      }, options.fallbackPollIntervalMs)
      activeStream.fallbackPollTimer.unref?.()
    }

    this.liveScreencasts.set(tabId, activeStream)

    try {
      const screencastParams = this.getScreencastParams(wantPipMode)

      if (options.target === 'workspace') {
        await transport.send('Page.enable', undefined, { sessionId: cdpSessionId, timeoutMs: 5_000 }).catch(() => {})
        await transport
          .send('Page.startScreencast', screencastParams, { sessionId: cdpSessionId, timeoutMs: 5_000 })
          .catch(() => {
            // If screencast cannot start on a parked guest, keep the fallback screenshot poller active.
          })
      } else {
        // Activate and bring the tab to front so Chromium produces compositor
        // frames for Page.startScreencast instead of idling as a background tab.
        await Promise.allSettled([
          transport.send('Target.activateTarget', { targetId: tabId }, { timeoutMs: 2_000 }),
          transport.send('Page.bringToFront', undefined, { sessionId: cdpSessionId, timeoutMs: 2_000 }),
          transport.send('Page.enable', undefined, { sessionId: cdpSessionId, timeoutMs: 5_000 }),
        ])
        await transport.send(
          'Page.startScreencast',
          screencastParams,
          { sessionId: cdpSessionId, timeoutMs: 5_000 },
        )
      }
    } catch (err) {
      this.clearLiveStreamTimers(activeStream)
      activeStream.unsubEvent()
      this.liveScreencasts.delete(tabId)
      throw err
    }

    return activeStream
  }

  private detachViewerFromStream(tabId: string, viewerId: string): void {
    const active = this.liveScreencasts.get(tabId)
    if (!active) return
    active.viewers.delete(viewerId)
    if (active.viewers.size === 0) {
      this.clearLiveStreamTimers(active)
      active.unsubEvent()
      this.liveScreencasts.delete(tabId)
      if (active.target === 'workspace') {
        // Only send Page.stopScreencast while an active CDP lease is held;
        // sending without a lease would auto-acquire a fresh un-released lease
        // after turn cleanup has already detached the debugger.
        if (this.workspaceTransport?.isConnected() && this.workspaceTransport.hasLease(active.cdpSessionId)) {
          void this.workspaceTransport
            .send('Page.stopScreencast', undefined, { sessionId: active.cdpSessionId, timeoutMs: 2_000 })
            .catch(() => {})
            .finally(() => {
              if (
                !this.liveScreencasts.has(active.tabId)
                && this.workspaceEngine?.getControlState(active.tabId) === 'idle'
                && this.workspaceTransport?.hasLease(active.cdpSessionId)
              ) {
                void this.workspaceTransport.releaseLease(active.cdpSessionId)
              }
            })
        }
      } else {
        const { transport: currentTransport } = this.getLiveTransportAndEngine(active.target)
        if (currentTransport?.isConnected()) {
          void currentTransport
            .send('Page.stopScreencast', undefined, { sessionId: active.cdpSessionId, timeoutMs: 2_000 })
            .catch(() => {})
        }
      }
      return
    }

    // If all remaining viewers are compact PiP viewers and the stream was
    // previously upgraded to HD, step back down to compact PiP cadence.
    if (!active.pipMode && [...active.viewers.values()].every((v) => v.pipMode)) {
      active.pipMode = true
      active.minFrameIntervalMs = Math.min(
        ...[...active.viewers.values()].map((v) => v.minFrameIntervalMs),
      )
      const { transport: currentTransport } = this.getLiveTransportAndEngine(active.target)
      if (
        currentTransport?.isConnected()
        && (active.target !== 'workspace' || this.workspaceTransport?.hasLease(active.cdpSessionId))
      ) {
        void currentTransport
          .send('Page.startScreencast', this.getScreencastParams(true), {
            sessionId: active.cdpSessionId,
            timeoutMs: 3_000,
          })
          .catch(() => {})
      }
    }
  }

  private handleWorkspaceTabClosed(closedTabId: string): void {
    this.clearTrackedTab(closedTabId)
    const deadStream = this.liveScreencasts.get(closedTabId)
    if (deadStream && deadStream.target === 'workspace') {
      this.clearLiveStreamTimers(deadStream)
      deadStream.unsubEvent()
      this.liveScreencasts.delete(closedTabId)
    }

    for (const conn of [...this.liveViewConnections.values()]) {
      if (conn.detached || conn.viewer.target !== 'workspace' || conn.tabId !== closedTabId) {
        continue
      }
      try {
        conn.viewer.send({
          type: 'status',
          tabId: closedTabId,
          url: '',
          title: '',
          controlState: 'idle',
          connected: false,
          error: 'The watched Workspace browser tab was closed.',
        })
      } catch {
        // Ignore viewer send error
      }
    }
  }

  private async handleChromeTabClosed(
    closedTabId: string,
    preferredFallbackTabId?: string | null,
  ): Promise<void> {
    this.clearTrackedTab(closedTabId)
    const deadStream = this.liveScreencasts.get(closedTabId)
    if (deadStream) {
      this.clearLiveStreamTimers(deadStream)
      deadStream.unsubEvent()
      this.liveScreencasts.delete(closedTabId)
    }

    const orphanedConns = [...this.liveViewConnections.values()].filter(
      (conn) => !conn.detached && conn.tabId === closedTabId,
    )
    if (orphanedConns.length > 0) {
      let fallbackTabId = preferredFallbackTabId && preferredFallbackTabId !== closedTabId
        ? preferredFallbackTabId
        : null
      if (!fallbackTabId) {
        const remaining = (await this.listChromeLiveTabs()).filter((t) => t.tabId !== closedTabId)
        fallbackTabId = remaining[0]?.tabId ?? null
      }
      for (const conn of orphanedConns) {
        if (conn.detached) continue
        if (fallbackTabId) {
          conn.rebinding = true
          try {
            await this.switchViewerConnectionToTab(conn, fallbackTabId)
          } catch {
            if (!conn.detached) {
              conn.viewer.send({
                type: 'status',
                tabId: closedTabId,
                url: '',
                title: '',
                controlState: 'idle',
                connected: false,
                tabs: [],
                error: 'The watched Chrome tab was closed.',
              })
            }
          } finally {
            conn.rebinding = false
          }
        } else {
          conn.viewer.send({
            type: 'status',
            tabId: closedTabId,
            url: '',
            title: '',
            controlState: 'idle',
            connected: false,
            tabs: [],
            error: 'The watched Chrome tab was closed.',
          })
        }
      }
    }

    // Refresh tab strip on any remaining active streams so closed tabs vanish immediately.
    for (const stream of this.liveScreencasts.values()) {
      if (stream.viewers.size > 0) {
        void this.syncLiveTabMetadata(stream)
      }
    }
  }

  private async switchViewerConnectionToTab(
    conn: LiveViewerConnection,
    nextTabId: string,
  ): Promise<string> {
    if (conn.detached) return conn.tabId
    const existingStream = this.liveScreencasts.get(nextTabId)
    if (conn.tabId === nextTabId && existingStream) {
      await this.syncLiveTabMetadata(existingStream)
      return conn.tabId
    }
    const prevTabId = conn.tabId
    const target = conn.viewer.target
    const { transport, engine, tab } = await this.resolveLiveTab(target, nextTabId, conn.viewer.sessionId)
    if (conn.detached) return prevTabId
    const nextStream = await this.ensureLiveScreencastForTab(transport, engine, tab, {
      target,
      pipMode: conn.viewer.pipMode,
      minFrameIntervalMs: conn.viewer.minFrameIntervalMs,
      keepaliveIntervalMs: conn.viewer.keepaliveIntervalMs,
      fallbackPollIntervalMs: conn.viewer.fallbackPollIntervalMs,
    })
    if (conn.detached) {
      this.detachViewerFromStream(tab.tabId, conn.viewer.id)
      return prevTabId
    }

    nextStream.viewers.set(conn.viewer.id, conn.viewer)
    conn.tabId = tab.tabId
    if (prevTabId && prevTabId !== tab.tabId) {
      this.detachViewerFromStream(prevTabId, conn.viewer.id)
    }
    conn.viewer.onTabChanged?.(tab.tabId)

    const tabs = target === 'chrome' ? await this.listChromeLiveTabs(tab.tabId) : undefined
    if (conn.detached) return tab.tabId
    conn.viewer.send({
      type: 'status',
      tabId: tab.tabId,
      url: tab.url,
      title: tab.title,
      controlState: engine.getControlState(tab.tabId),
      connected: true,
      canGoBack: nextStream.canGoBack,
      canGoForward: nextStream.canGoForward,
      ...(tabs ? { tabs } : {}),
    })
    if (nextStream.lastFrame) {
      this.sendFrameToViewers(nextStream, nextStream.lastFrame, conn.viewer.id)
    }
    void this.captureFallbackFrame(nextStream, { force: true, onlyViewerId: conn.viewer.id })
    void this.syncLiveTabMetadata(nextStream)
    return tab.tabId
  }

  private async rebindFollowViewersToTab(
    newTabId: string,
    target: BrowserTargetKind,
    sessionId?: string,
  ): Promise<void> {
    if (this.liveViewConnections.size === 0) return
    const candidates = [...this.liveViewConnections.values()].filter((conn) =>
      !conn.detached &&
      !conn.rebinding &&
      conn.viewer.target === target &&
      conn.viewer.followActive &&
      conn.tabId !== newTabId &&
      (!conn.viewer.sessionId || !sessionId || conn.viewer.sessionId === sessionId),
    )
    if (candidates.length === 0) return
    for (const conn of candidates) {
      conn.rebinding = true
      try {
        await this.switchViewerConnectionToTab(conn, newTabId)
      } catch {
        // Keep current stream intact if rebind fails transiently
      } finally {
        conn.rebinding = false
      }
    }
  }

  async attachLiveView(
    requestedTabId: string | undefined,
    listener: (event: RemoteBrowserLiveEvent) => void,
    options?: {
      target?: BrowserTargetKind
      pipMode?: boolean
      isCongested?: () => boolean
      minFrameIntervalMs?: number
      keepaliveIntervalMs?: number
      fallbackPollIntervalMs?: number
      sessionId?: string
      followActive?: boolean
      onTabChanged?: (tabId: string) => void
    },
  ): Promise<{
    tabId: string
    detach: () => void
    switchToTab: (nextTabId: string) => Promise<string>
  }> {
    const target: BrowserTargetKind = options?.target ?? 'chrome'
    const pipMode = options?.pipMode === true
    const followActive =
      options?.followActive ??
      (!requestedTabId || requestedTabId === 'active' || Boolean(options?.sessionId))
    const { transport, engine, tab } = await this.resolveLiveTab(
      target,
      requestedTabId,
      options?.sessionId,
      { strictSessionScope: pipMode },
    )
    const tabId = tab.tabId
    const viewerId = randomUUID()
    const minFrameIntervalMs = options?.minFrameIntervalMs
      ?? (pipMode ? 160 : LIVE_SCREENCAST_MIN_FRAME_INTERVAL_MS)
    const keepaliveIntervalMs = options?.keepaliveIntervalMs ?? LIVE_SCREENCAST_KEEPALIVE_MS
    const fallbackPollIntervalMs = options?.fallbackPollIntervalMs ?? LIVE_SCREENCAST_FALLBACK_POLL_MS

    const stream = await this.ensureLiveScreencastForTab(transport, engine, tab, {
      target,
      pipMode,
      minFrameIntervalMs,
      keepaliveIntervalMs,
      fallbackPollIntervalMs,
    })

    const viewer: LiveViewerHandle = {
      id: viewerId,
      target,
      pipMode,
      send: listener,
      isCongested: options?.isCongested,
      followActive,
      sessionId: options?.sessionId,
      minFrameIntervalMs,
      keepaliveIntervalMs,
      fallbackPollIntervalMs,
      onTabChanged: options?.onTabChanged,
    }
    const conn: LiveViewerConnection = {
      viewer,
      tabId,
      detached: false,
      rebinding: false,
    }
    this.liveViewConnections.set(viewerId, conn)
    stream.viewers.set(viewerId, viewer)

    listener({
      type: 'status',
      tabId,
      url: tab.url,
      title: tab.title,
      controlState: engine.getControlState(tabId),
      connected: true,
      canGoBack: stream.canGoBack,
      canGoForward: stream.canGoForward,
    })

    if (stream.lastFrame) {
      this.sendFrameToViewers(stream, stream.lastFrame, viewerId)
    }

    // Emit one immediate screenshot with actual viewport dimensions (via
    // Page.getLayoutMetrics) so static idle pages display right away without
    // coordinate skew on non-1280x800 headless viewports (e.g. 800x600).
    void this.captureFallbackFrame(stream, { force: true, onlyViewerId: viewerId })
    void this.syncLiveTabMetadata(stream)

    const detach = () => {
      if (conn.detached) return
      conn.detached = true
      this.liveViewConnections.delete(viewerId)
      this.detachViewerFromStream(conn.tabId, viewerId)
    }

    const switchToTab = async (nextTabId: string): Promise<string> => {
      return this.switchViewerConnectionToTab(conn, nextTabId)
    }

    return { tabId, detach, switchToTab }
  }

  async openLiveTab(url?: string): Promise<string> {
    const transport = this.chromeManager.getTransport()
    const engine = this.syncChromeEngine()
    if (!transport || !transport.isConnected() || !engine) {
      throw new ApiError(409, 'System Chrome is not connected for live view.', 'CHROME_NOT_CONNECTED')
    }
    const targetUrl = url?.trim()
      ? engine.navigationGuard.assertAllowed(url.trim()).href
      : 'about:blank'
    const created = await transport.send<{ targetId: string }>(
      'Target.createTarget',
      { url: targetUrl },
      { timeoutMs: 5_000 },
    )
    const attached = await transport.send<{ sessionId: string }>(
      'Target.attachToTarget',
      { targetId: created.targetId, flatten: true },
      { timeoutMs: 5_000 },
    )
    this.chromeManager.pinTab(created.targetId)
    engine.registerTab({
      tabId: created.targetId,
      target: 'chrome',
      targetId: created.targetId,
      cdpSessionId: attached.sessionId,
      url: targetUrl,
      title: '',
      active: true,
      pinned: true,
    })
    void transport.send('Target.activateTarget', { targetId: created.targetId }, { timeoutMs: 2_000 }).catch(() => {})
    return created.targetId
  }

  async closeLiveTab(
    tabId: string,
    activeViewerTabId?: string,
  ): Promise<{ closed: boolean; nextTabId: string | null; closedActive: boolean }> {
    const transport = this.chromeManager.getTransport()
    const engine = this.syncChromeEngine()
    if (!transport || !transport.isConnected() || !engine) {
      throw new ApiError(409, 'System Chrome is not connected for live view.', 'CHROME_NOT_CONNECTED')
    }
    const tabsBefore = await this.listChromeLiveTabs(activeViewerTabId ?? tabId)
    if (tabsBefore.length <= 1) {
      // Keep at least one tab open so closing the last tab navigates to blank instead of killing Chrome.
      await this.dispatchLiveInput(tabId, { type: 'navigate', url: 'about:blank' }).catch(() => {})
      const activeStream = this.liveScreencasts.get(activeViewerTabId ?? tabId)
      if (activeStream) {
        await this.syncLiveTabMetadata(activeStream)
      }
      return { closed: false, nextTabId: activeViewerTabId ?? tabId, closedActive: false }
    }
    await transport.send('Target.closeTarget', { targetId: tabId }, { timeoutMs: 5_000 })
    engine.unregisterTab(tabId)
    this.chromeManager.unpinTab(tabId)
    const remaining = tabsBefore.filter((t) => t.tabId !== tabId)
    const closedActive = !activeViewerTabId || activeViewerTabId === tabId
    const nextTabId = closedActive ? (remaining[0]?.tabId ?? null) : activeViewerTabId
    await this.handleChromeTabClosed(tabId, nextTabId)
    return { closed: true, nextTabId, closedActive }
  }

  async dispatchLiveInput(
    requestedTabId: string | undefined,
    event: RemoteBrowserLiveInputEvent,
  ): Promise<void> {
    const strictTabMatch = Boolean(requestedTabId && requestedTabId !== 'active')
    const { transport, engine, tab } = await this.resolveChromeLiveTab(
      requestedTabId,
      undefined,
      { strictTabMatch },
    )
    const sessionId = tab.cdpSessionId!
    const stream = this.liveScreencasts.get(tab.tabId)

    if (event.type === 'mouse') {
      const button = event.button ?? 'left'
      await transport.send(
        'Input.dispatchMouseEvent',
        {
          type: event.eventType,
          x: Math.round(event.x),
          y: Math.round(event.y),
          button: event.eventType === 'mouseMoved' ? 'none' : button,
          clickCount: event.clickCount ?? (event.eventType === 'mouseMoved' ? 0 : 1),
          modifiers: event.modifiers ?? 0,
        },
        { sessionId, timeoutMs: 3_000 },
      )
      if (stream && event.eventType !== 'mouseMoved') {
        this.scheduleFallbackCapture(stream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
      }
      return
    }

    if (event.type === 'wheel') {
      await transport.send(
        'Input.dispatchMouseEvent',
        {
          type: 'mouseWheel',
          x: Math.round(event.x),
          y: Math.round(event.y),
          deltaX: Math.round(event.deltaX),
          deltaY: Math.round(event.deltaY),
        },
        { sessionId, timeoutMs: 3_000 },
      )
      if (stream) {
        this.scheduleFallbackCapture(stream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
      }
      return
    }

    if (event.type === 'key') {
      await transport.send(
        'Input.dispatchKeyEvent',
        {
          type: event.eventType,
          key: event.key,
          ...(event.code ? { code: event.code } : {}),
          ...(event.text ? { text: event.text, unmodifiedText: event.text } : {}),
          ...(event.windowsVirtualKeyCode !== undefined ? { windowsVirtualKeyCode: event.windowsVirtualKeyCode } : {}),
          modifiers: event.modifiers ?? 0,
        },
        { sessionId, timeoutMs: 3_000 },
      )
      if (stream && event.eventType === 'keyUp') {
        this.scheduleFallbackCapture(stream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
      }
      return
    }

    if (event.type === 'text') {
      if (event.text) {
        await transport.send(
          'Input.insertText',
          { text: event.text },
          { sessionId, timeoutMs: 3_000 },
        )
        if (stream) {
          this.scheduleFallbackCapture(stream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
        }
      }
      return
    }

    if (event.type === 'navigate') {
      const targetHref = event.url === 'about:blank'
        ? 'about:blank'
        : engine.navigationGuard.assertAllowed(event.url).href
      const navRes = await transport.send<{ errorText?: string }>(
        'Page.navigate',
        { url: targetHref },
        { sessionId, timeoutMs: 10_000 },
      )
      if (navRes?.errorText) {
        throw new Error(`Navigation failed: ${navRes.errorText}`)
      }
      const currentTab = engine.getTab(tab.tabId)
      if (currentTab) {
        engine.registerTab({ ...currentTab, url: targetHref })
      }
      this.broadcastLiveViewStatus(tab.tabId, engine.getControlState(tab.tabId), {
        url: targetHref,
      })
      if (stream) {
        this.scheduleFallbackCapture(stream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
      }
      return
    }

    if (event.type === 'back' || event.type === 'forward') {
      const hist = await transport.send<{
        currentIndex?: number
        entries?: Array<{ id: number; url: string; title?: string }>
      }>('Page.getNavigationHistory', undefined, { sessionId, timeoutMs: 3_000 })
      const idx = hist.currentIndex ?? 0
      const targetIdx = event.type === 'back' ? idx - 1 : idx + 1
      const entry = hist.entries?.[targetIdx]
      if (!entry) return
      if (entry.url && entry.url !== 'about:blank') {
        engine.navigationGuard.assertAllowed(entry.url)
      }
      await transport.send(
        'Page.navigateToHistoryEntry',
        { entryId: entry.id },
        { sessionId, timeoutMs: 10_000 },
      )
      if (stream) {
        void this.syncLiveTabMetadata(stream)
        this.scheduleFallbackCapture(stream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
      }
      return
    }

    if (event.type === 'reload') {
      await transport.send('Page.reload', {}, { sessionId, timeoutMs: 10_000 })
      if (stream) {
        this.scheduleFallbackCapture(stream, LIVE_SCREENCAST_POST_ACTION_DELAY_MS)
      }
      return
    }

    if (event.type === 'refresh') {
      if (stream) {
        await Promise.allSettled([
          this.captureFallbackFrame(stream, { force: true }),
          this.syncLiveTabMetadata(stream),
        ])
      }
    }
  }

  private stopAllLiveScreencasts(): void {
    const transport = this.chromeManager.getTransport()
    for (const conn of this.liveViewConnections.values()) {
      conn.detached = true
    }
    this.liveViewConnections.clear()
    for (const active of this.liveScreencasts.values()) {
      this.clearLiveStreamTimers(active)
      active.unsubEvent()
      if (transport?.isConnected()) {
        void transport
          .send('Page.stopScreencast', undefined, { sessionId: active.cdpSessionId, timeoutMs: 1_500 })
          .catch(() => {})
      }
    }
    this.liveScreencasts.clear()
  }

  async dispose(): Promise<void> {
    this.stopAllLiveScreencasts()
    this.unsubBridgeEvents?.()
    this.unsubBridgeEvents = null
    this.workspaceEngine?.dispose()
    this.workspaceEngine = null
    await this.workspaceTransport?.close().catch(() => {})
    this.workspaceTransport = null
    await this.bridgeClient?.close().catch(() => {})
    this.bridgeClient = null
    this.chromeEngine?.dispose()
    this.chromeEngine = null
    this.chromeEngineTransport = null
    await this.chromeManager.disconnect().catch(() => {})
    this.sessionTabs.clear()
    this.sessionTouchedTabs.clear()
    this.sessionTakeovers.clear()
    this.settlingTakeovers.clear()
  }
}

let singletonService: BrowserUseService | null = null

export function getBrowserUseService(): BrowserUseService {
  if (!singletonService) {
    singletonService = new BrowserUseService()
  }
  return singletonService
}

/** Read-only peek that never lazily constructs the BrowserUseService singleton. */
export function peekBrowserUseService(): BrowserUseService | null {
  return singletonService
}

export function configureBrowserUseHost(
  serverHost: string,
  serverPort: number,
): () => void {
  const service = getBrowserUseService()
  service.configureHost(serverHost, serverPort)
  return () => {
    void service.dispose()
    if (singletonService === service) {
      singletonService = null
    }
  }
}

export function resetBrowserUseServiceForTests(): void {
  if (singletonService) {
    void singletonService.dispose()
    singletonService = null
  }
}
