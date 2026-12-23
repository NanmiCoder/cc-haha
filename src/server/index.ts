import { configureScheduledTaskHost } from './services/scheduledTaskHost.js'
import { configureSessionCollaborationHost, getSessionCollaborationService } from './services/sessionCollaborationHost.js'
import { authenticateCollaborationCaller, collaborationToolAction } from './sessionCollaborationAuth.js'
import { handleSessionCollaborationApi } from './api/sessionCollaboration.js'
import { handleScheduledTaskToolsApi } from './api/scheduledTaskTools.js'
import { handleThemeDiyToolsApi } from './api/themes.js'
import { browserUseToolAction, handleBrowserUseToolApi } from './api/browser-use.js'
import { configureBrowserUseHost, getBrowserUseService } from './services/browserUseService.js'
import { handleComputerUseLivePreviewApi, initComputerUsePreviewService } from './services/computerUsePreviewService.js'
/**
 * Claude Code Desktop App — HTTP + WebSocket Server
 *
 * 为桌面端 UI 提供 REST API 和 WebSocket 实时通信。
 * 读写与 CLI 完全相同的文件系统，确保 CLI/UI 数据互通。
 */

import { handleApiRequest } from './router.js'
import { handleWebSocket, revokeSessionAdmissionsForMigration, drainSessionWritesForMigration, type WebSocketData } from './ws/handler.js'
import { createResumableSocketHandler, parseResumeRequest } from './ws/resumableStreams.js'
import { P2PBroker, p2pStateDiagnostic } from './p2p/broker.js'
import type { ServerWebSocket } from 'bun'
import { migrationMaintenance, migrationUnavailableResponse } from './migrationMaintenance.js'
import { countExternalMigrationProcesses } from './migrationInventory.js'
import { handleMigrationRuntimeRequest, isMigrationRuntimePath } from './migrationRuntimeApi.js'
import { quiesceTeamPlanRuntimesForMigration } from './services/teamPlanRuntime.js'
import { ManagedSettingsService } from './services/managedSettingsService.js'
import { resolveCors, withCors, type CorsResolution } from './middleware/cors.js'
import { requireAuth, requireH5Token } from './middleware/auth.js'
import { teamWatcher } from './services/teamWatcher.js'
import { transcriptChangeNotifier } from './services/transcriptChangeNotifier.js'
import { cronScheduler } from './services/cronScheduler.js'
import { handleProxyRequest } from './proxy/handler.js'
import { ProviderService } from './services/providerService.js'
import { handleHahaOAuthCallback } from './api/haha-oauth.js'
import { handleHahaOpenAIOAuthCallback } from './api/haha-openai-oauth.js'
import { handlePreviewFs } from './api/previewFs.js'
import { handleLocalFile } from './api/localFile.js'
import { lookupWorkspaceMediaGrant } from './services/workspaceMediaGrant.js'
import { sessionService } from './services/sessionService.js'
import { localIndexCoordinator } from './services/localIndex/coordinator.js'
import { searchContentCoordinator } from './services/localIndex/searchContentCoordinator.js'
import { conversationService } from './services/conversationService.js'
import { cancelAntigravityLogin } from './services/antigravityAcp.js'
import { OPENAI_CODEX_REDIRECT_PATH } from '../services/openaiAuth/client.js'
import { ensureDesktopCliLauncherInstalled } from './services/desktopCliLauncherService.js'
import { enableConfigs } from '../utils/config.js'
import { diagnosticsService } from './services/diagnosticsService.js'
import { apiPerformanceMonitor } from './services/apiPerformanceMonitor.js'
import { ensurePersistentStorageUpgraded } from './services/persistentStorageMigrations.js'
import { handleStaticH5Request } from './staticH5.js'
import {
  classifyH5Request,
  resolveTrustedRendererOrigin,
  isH5AccessControlPath,
  isLocalCredentialOnlyPath,
  requiresLocalAccessCredential,
  shouldBlockDisabledH5Access,
  shouldRequireH5Token,
  type H5RequestContext,
} from './h5AccessPolicy.js'
import { H5AccessService } from './services/h5AccessService.js'
import { refreshDisconnectGraceMs } from './ws/disconnectGraceConfig.js'
import {
  hasConfiguredLocalAccessToken,
  hasConfiguredPetAccessToken,
  hasConfiguredUsageWidgetAccessToken,
  isLocalAccessAuthorized,
  isP2PEndpointAuthorized,
  isPetAccessAuthorized,
  isUsageWidgetAccessAuthorized,
} from './localAccessAuth.js'
import {
  ServerAdminAuthService,
  isRemoteDesktopAuthorized,
} from './services/serverAdminAuthService.js'
import { serverPairingService, serverWsTicketService } from './services/serverPairingService.js'
import {
  handleServerPairClaim,
  onAdminTokenRevoked,
  resolveAdminTokenId,
} from './api/server-auth.js'
import { stopManagedAdapters } from './services/serverAdapterSupervisor.js'
import {
  SERVER_PROTOCOL_VERSION,
  registerServerWorkspaceRoots,
  resolveServerModeFromArgsAndEnv,
  setActiveServerMode,
} from './services/serverRuntimeMode.js'
import {
  getPetScopedSessionId,
  isPetHttpRequestAllowed,
  isPetSessionInProjection,
  PET_SESSION_LIMIT,
} from './petAccessPolicy.js'
import { isUsageWidgetHttpRequestAllowed } from './usageWidgetAccessPolicy.js'
import { PublicAccessServer, isPublicAccessControlPath } from './publicAccess.js'
import { resolveRemoteAccessProxy, verifyRemoteAccessGateway } from './services/remoteAccessConnectivity.js'
import { configureMcpHostProxy } from './services/networkSettings.js'
import { getMobilePushService, stopMobilePushServices } from './services/mobilePushRuntime.js'
import { settleResponseOnRequestAbort } from './requestLifecycle.js'

function readArgValue(flag: string): string | undefined {
  const args = process.argv.slice(2)
  const index = args.indexOf(flag)
  if (index === -1) return undefined
  return args[index + 1]
}

function hasArgFlag(flag: string): boolean {
  return process.argv.slice(2).includes(flag)
}

function resolveServerOptions() {
  const portArg = readArgValue('--port')
  const port = Number.parseInt(portArg || process.env.SERVER_PORT || '3456', 10)
  const host = readArgValue('--host') || process.env.SERVER_HOST || '127.0.0.1'
  const cliPath = readArgValue('--cli-path')
  const authRequired = hasArgFlag('--auth-required')

  if (cliPath) {
    process.env.CLAUDE_CLI_PATH = cliPath
  }

  return { port, host, authRequired }
}

const SERVER_OPTIONS = resolveServerOptions()
const PORT = SERVER_OPTIONS.port
const HOST = SERVER_OPTIONS.host
const SEARCH_INDEX_PRIMARY_WAIT_MS = 30_000
const SEARCH_INDEX_PRIMARY_POLL_MS = 50
export const HTTP_CONNECTION_IDLE_TIMEOUT_SECONDS = 0

type BackgroundIndexStartupOptions = {
  startPrimary?: () => Promise<void>
  getPrimaryState?: () => string
  startSearch?: () => Promise<void>
  wait?: () => Promise<void>
  now?: () => number
  maxPrimaryWaitMs?: number
  signal?: AbortSignal
}

/** Give the session-list projection first access to cold-start I/O. */
export async function startBackgroundIndexesInPriorityOrder(
  options: BackgroundIndexStartupOptions = {},
): Promise<void> {
  const startPrimary = options.startPrimary ?? (() => localIndexCoordinator.start())
  const getPrimaryState = options.getPrimaryState ?? (
    () => localIndexCoordinator.getPublicStatus().state
  )
  const startSearch = options.startSearch ?? (() => searchContentCoordinator.start())
  const wait = options.wait ?? (
    () => new Promise<void>(resolve => setTimeout(resolve, SEARCH_INDEX_PRIMARY_POLL_MS))
  )
  const now = options.now ?? Date.now
  const deadline = now() + Math.max(
    0,
    options.maxPrimaryWaitMs ?? SEARCH_INDEX_PRIMARY_WAIT_MS,
  )

  await startPrimary()
  while (
    !options.signal?.aborted &&
    getPrimaryState() === 'building' &&
    now() < deadline
  ) await wait()
  if (!options.signal?.aborted) await startSearch()
}

const publicAccessServers = new Set<PublicAccessServer>()

let backgroundIndexStartupController: AbortController | undefined
let backgroundIndexStartup: Promise<void> | undefined

function beginBackgroundIndexStartup(): void {
  backgroundIndexStartupController?.abort()
  const controller = new AbortController()
  backgroundIndexStartupController = controller
  const operation = startBackgroundIndexesInPriorityOrder({
    signal: controller.signal,
  }).catch(() => undefined)
  backgroundIndexStartup = operation
  void operation.finally(() => {
    if (backgroundIndexStartup === operation) backgroundIndexStartup = undefined
  })
}

function corsRejectedResponse(cors: CorsResolution): Response {
  return Response.json(
    { error: 'CORS origin not allowed' },
    { status: 403, headers: cors.headers },
  )
}

function h5AccessControlRejectedResponse(): Response {
  return Response.json(
    {
      error: 'Forbidden',
      message: 'H5 access settings can only be changed from the local desktop app.',
    },
    { status: 403 },
  )
}

function localCredentialRejectedResponse(): Response {
  return Response.json(
    {
      error: 'Forbidden',
      message: 'This action can only be performed from the local desktop app.',
    },
    { status: 403 },
  )
}

function h5AccessDisabledResponse(): Response {
  return Response.json(
    {
      error: 'Forbidden',
      message: 'H5 access is disabled. Enable H5 access from the local desktop app first.',
    },
    { status: 403 },
  )
}

function isH5AccessControlRequest(
  req: Request,
  url: URL,
  context: H5RequestContext,
): boolean {
  if (
    !isH5AccessControlPath(url.pathname) &&
    !isLocalCredentialOnlyPath(url.pathname)
  ) {
    return false
  }

  // Chromium omits Authorization from preflight. Let only the configured dev
  // renderer's local H5 control-plane preflight reach CORS; the real request
  // still passes the process-credential check below. Other credential-only
  // endpoints keep their existing policy.
  if (
    isH5AccessControlPath(url.pathname) &&
    req.method === 'OPTIONS' &&
    context.trustedRendererOrigin &&
    req.headers.get('Origin') === context.trustedRendererOrigin &&
    req.headers.has('Access-Control-Request-Method') &&
    classifyH5Request(req, url, context) === 'local-trusted'
  ) {
    return false
  }

  if (requiresLocalAccessCredential(url.pathname, context)) {
    return true
  }

  const kind = classifyH5Request(req, url, context)
  return kind !== 'local-trusted' && kind !== 'remote-desktop'
}

function originFromUrl(value: string | null): string | null {
  if (!value) {
    return null
  }

  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

export function startServer(port = PORT, host = HOST) {
  // Everything before this point is module loading. When a host reports that
  // the sidecar "never started listening", this line splits that time from
  // the work below that still runs before Bun.serve binds (#1746).
  console.log(`[Server] modules loaded ${Math.round(performance.now())} ms after process start; binding ${host}:${port}`)
  if (process.env.CC_HAHA_MIGRATION_VALIDATION === '1') migrationMaintenance.beginValidation()
  if (!migrationMaintenance.isActive) enableConfigs()
  const trustedRendererOrigin = resolveTrustedRendererOrigin(process.env.CC_HAHA_TRUSTED_RENDERER_ORIGIN)
  // Warm the synchronous disconnect-grace cache from managed settings so the
  // first client disconnect honors the configured value (issue #764).
  if (!migrationMaintenance.isActive) void refreshDisconnectGraceMs()
  // Don't hijack the global console / process handlers under `bun test`:
  // a test that boots the server would otherwise route every test-side
  // console.error/warn into the user's real diagnostics file.
  if (process.env.NODE_ENV !== 'test' && !migrationMaintenance.isActive) {
    diagnosticsService.installConsoleCapture()
    diagnosticsService.installProcessCapture()
  }
  let serverPort = port
  const localConnectHost =
    host === '0.0.0.0' || host === '127.0.0.1' || host === 'localhost'
      ? '127.0.0.1'
      : host

  const serverMode = resolveServerModeFromArgsAndEnv()
  setActiveServerMode(serverMode)
  registerServerWorkspaceRoots({ serverMode })

  // Chromium can keep HTTP/1.1 sockets pooled longer than Bun's request idle
  // timeout. On Windows, reusing a socket after Bun timed it out can leave the
  // request waiting for response headers until the renderer's 120s deadline.
  // Let the client own the lifetime of these local pooled connections instead.
  /**
   * Explicit deployment auth remains a stronger override than H5-scoped
   * request gating. Standalone remote server mode always enforces explicit auth.
   */
  const forceAuth =
    SERVER_OPTIONS.authRequired ||
    process.env.SERVER_AUTH_REQUIRED === '1' ||
    serverMode === 'remote'
  if (serverMode === 'remote' && !migrationMaintenance.isActive) {
    void new ServerAdminAuthService().ensureBootstrapToken({ host, serverMode }).then((bootstrap) => {
      if (bootstrap.created) {
        console.log(`[Server] Generated initial administrator token ("bootstrap"): ${bootstrap.token}`)
      }
    }).catch(() => undefined)
  }
  const h5AccessService = new H5AccessService()

  // One stream registry for both listeners: a client reattaches on whichever
  // path it can reach, and the gateway can end a revoked device's streams.
  const sessionSockets = createResumableSocketHandler(handleWebSocket)
  // Phone ↔ desktop direct connections, signaled through the gateway and
  // carried by the desktop's WebRTC endpoint (see p2p/broker.ts).
  let p2pBroker: P2PBroker | undefined
  const publicAccess = new PublicAccessServer({
    resolveProxy: resolveRemoteAccessProxy,
    verifyGateway: verifyRemoteAccessGateway,
    onOriginChanged: ({ url, sign, isCurrent }) => {
      if (migrationMaintenance.isActive) return
      void getMobilePushService().notifyAddressChanged(url, sign, isCurrent).catch(() => {})
    },
    onDisabled: () => {
      getMobilePushService().cancelPendingAddressChange()
    },
    handleApiRequest: (request, url, context) => migrationMaintenance.isActive
      ? Promise.resolve(migrationUnavailableResponse())
      : migrationMaintenance.track(handleApiRequest(request, url, context)),
    handleStatic: handleStaticH5Request,
    websocket: sessionSockets,
    terminateDeviceStreams: deviceId => {
      sessionSockets.terminateIdentity(deviceId)
      p2pBroker?.closeDevice(deviceId)
    },
    p2p: () => p2pBroker,
    serverPort: () => serverPort,
  })
  p2pBroker = new P2PBroker({
    gateway: () => publicAccess.tunnel(),
    onState: event => { void diagnosticsService.recordEvent(p2pStateDiagnostic(event)) },
  })
  const broker = p2pBroker
  // Track active remote-desktop WebSockets by Admin Token ID so revoking a token
  // immediately severs all live chat & browser-live streams bound to that token.
  type TrackedWebSocketData = WebSocketData & { adminTokenId?: string; terminal?: boolean }
  const adminTokenSockets = new Map<string, Set<ServerWebSocket<TrackedWebSocketData>>>()
  const trackAdminTokenSocket = (ws: ServerWebSocket<TrackedWebSocketData>) => {
    const tokenId = ws.data.adminTokenId
    if (!tokenId) return
    let set = adminTokenSockets.get(tokenId)
    if (!set) {
      set = new Set()
      adminTokenSockets.set(tokenId, set)
    }
    set.add(ws)
  }
  const untrackAdminTokenSocket = (ws: ServerWebSocket<TrackedWebSocketData>) => {
    const tokenId = ws.data.adminTokenId
    if (!tokenId) return
    const set = adminTokenSockets.get(tokenId)
    if (!set) return
    set.delete(ws)
    if (set.size === 0) adminTokenSockets.delete(tokenId)
  }
  const disposeAdminTokenRevoked = onAdminTokenRevoked((tokenId) => {
    const sockets = adminTokenSockets.get(tokenId)
    if (!sockets) return
    adminTokenSockets.delete(tokenId)
    for (const ws of [...sockets]) {
      ws.data.terminal = true
      try {
        ws.close(4001, 'Admin token revoked')
      } catch {
        // already closed
      }
    }
  })

  // The main port carries session sockets, P2P relay, and admin browser live view.
  const mainSockets = {
    ...sessionSockets,
    open(ws: ServerWebSocket<WebSocketData>) {
      trackAdminTokenSocket(ws as ServerWebSocket<TrackedWebSocketData>)
      if (ws.data.channel === 'p2p') {
        broker.attachEndpoint(ws)
      } else if (ws.data.channel === 'browser-live') {
        ws.data.browserLiveClosed = false
        const requestedTabId = ws.data.browserLiveTabId
        void getBrowserUseService()
          .attachLiveView(
            requestedTabId,
            (msg) => {
              if (ws.data.browserLiveClosed) return
              try {
                ws.send(JSON.stringify(msg))
              } catch {
                // socket closed
              }
            },
            {
              sessionId: ws.data.browserLiveSessionId,
              target: ws.data.browserLiveTarget,
              pipMode: ws.data.browserLiveMode === 'pip',
              followActive:
                !requestedTabId ||
                requestedTabId === 'active' ||
                Boolean(ws.data.browserLiveSessionId),
              onTabChanged: (nextTabId) => {
                ws.data.browserLiveTabId = nextTabId
              },
              isCongested: () => {
                const buffered = (ws as unknown as { getBufferedAmount?: () => number }).getBufferedAmount?.() ?? 0
                return buffered > 512 * 1024
              },
            },
          )
          .then(({ tabId, detach, switchToTab }) => {
            // If the WebSocket closed while attachLiveView was awaiting CDP
            // round-trips, immediately release the screencast viewer so
            // Page.stopScreencast is sent and nothing leaks.
            if (ws.data.browserLiveClosed || ws.readyState !== 1) {
              detach()
              return
            }
            ws.data.browserLiveTabId = tabId
            ws.data.browserLiveDetach = detach
            ws.data.browserLiveSwitchTab = switchToTab
          })
          .catch((err) => {
            if (ws.data.browserLiveClosed) return
            try {
              ws.send(JSON.stringify({
                type: 'status',
                tabId: ws.data.browserLiveTabId ?? '',
                url: '',
                title: '',
                controlState: 'idle',
                connected: false,
                error: err instanceof Error ? err.message : String(err),
              }))
              ws.close(1011, 'Live view unavailable')
            } catch {
              // ignore
            }
          })
      } else {
        sessionSockets.open(ws)
      }
    },
    message(ws: ServerWebSocket<WebSocketData>, message: string | Buffer) {
      if (ws.data.channel === 'p2p') {
        broker.receive(ws, String(message))
      } else if (ws.data.channel === 'browser-live') {
        const reportActionError = (err: unknown) => {
          if (ws.data.browserLiveClosed) return
          try {
            ws.send(JSON.stringify({
              type: 'status',
              tabId: ws.data.browserLiveTabId ?? '',
              url: '',
              title: '',
              controlState: getBrowserUseService().getLiveTabControlState(ws.data.browserLiveTabId),
              connected: true,
              actionError: err instanceof Error ? err.message : String(err),
            }))
          } catch {
            // socket closed
          }
        }
        try {
          const parsed = JSON.parse(String(message)) as Record<string, unknown>
          const service = getBrowserUseService()
          if (parsed.type === 'takeover') {
            void service
              .requestTakeoverFromUi({
                tabId: ws.data.browserLiveTabId,
                sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : ws.data.browserLiveSessionId,
                reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
              })
              .catch(reportActionError)
            return
          }
          if (parsed.type === 'switch_tab' && typeof parsed.tabId === 'string' && parsed.tabId.trim()) {
            const switcher = ws.data.browserLiveSwitchTab
            if (switcher) {
              void switcher(parsed.tabId.trim())
                .then((nextTabId) => {
                  ws.data.browserLiveTabId = nextTabId
                })
                .catch(reportActionError)
            }
            return
          }
          if (parsed.type === 'new_tab') {
            const nextUrl = typeof parsed.url === 'string' ? parsed.url : undefined
            void service
              .openLiveTab(nextUrl)
              .then(async (newTabId) => {
                const switcher = ws.data.browserLiveSwitchTab
                if (switcher) {
                  ws.data.browserLiveTabId = await switcher(newTabId)
                }
              })
              .catch(reportActionError)
            return
          }
          if (parsed.type === 'close_tab' && typeof parsed.tabId === 'string' && parsed.tabId.trim()) {
            const targetTabId = parsed.tabId.trim()
            void service
              .closeLiveTab(targetTabId, ws.data.browserLiveTabId)
              .then(async (result) => {
                const switcher = ws.data.browserLiveSwitchTab
                if (result.closedActive && result.nextTabId && switcher) {
                  ws.data.browserLiveTabId = await switcher(result.nextTabId)
                }
              })
              .catch(reportActionError)
            return
          }
          void service
            .dispatchLiveInput(ws.data.browserLiveTabId, parsed as Parameters<ReturnType<typeof getBrowserUseService>['dispatchLiveInput']>[1])
            .catch(reportActionError)
        } catch {
          // ignore malformed input messages
        }
      } else {
        sessionSockets.message(ws, message)
      }
    },
    close(ws: ServerWebSocket<WebSocketData>, code: number, reason: string) {
      untrackAdminTokenSocket(ws as ServerWebSocket<TrackedWebSocketData>)
      if (ws.data.channel === 'p2p') {
        broker.detachEndpoint(ws)
      } else if (ws.data.channel === 'browser-live') {
        ws.data.browserLiveClosed = true
        ws.data.browserLiveDetach?.()
        ws.data.browserLiveDetach = undefined
        ws.data.browserLiveSwitchTab = undefined
      } else {
        sessionSockets.close(ws, code, reason)
      }
    },
    drain(ws: ServerWebSocket<WebSocketData>) {
      if (ws.data.channel !== 'p2p' && ws.data.channel !== 'browser-live') {
        sessionSockets.drain(ws)
      }
    },
  }
  publicAccessServers.add(publicAccess)
  if (!migrationMaintenance.isActive) getMobilePushService().start(
    id => [...publicAccessServers].some(remote => remote.isDeviceActive(id)),
    id => [...publicAccessServers].some(remote => remote.isDevicePaired(id)),
  )
  let server: ReturnType<typeof Bun.serve<WebSocketData>>

  // Index startup runs after `Bun.serve` (see below), never before it. Opening
  // SQLite and scanning `source_files` happen before the first `await` inside
  // `localIndexCoordinator.start()`, so doing that here kept the port unbound
  // for the whole synchronous pass — every host probe then looked like a dead
  // sidecar (issue #1746). Requests that need the index still await it in the
  // `fetch` handler.
  try {
    server = Bun.serve<WebSocketData>({
      port,
      hostname: host,
      idleTimeout: HTTP_CONNECTION_IDLE_TIMEOUT_SECONDS,

      async fetch(req, server) {
        const pathname = new URL(req.url).pathname
        if (isMigrationRuntimePath(pathname)) {
          return handleMigrationRuntimeRequest(req, server.requestIP(req)?.address ?? null, {
            preview: migrationRuntimePreview,
            quiesce: quiesceServerRuntimeForMigration,
            recover: quiesceServerRuntimeForRecovery,
            activate: async () => {
              migrationMaintenance.activateValidation()
              delete process.env.CC_HAHA_MIGRATION_VALIDATION
              enableConfigs()
              void refreshDisconnectGraceMs()
              if (process.env.NODE_ENV !== 'test') {
                diagnosticsService.installConsoleCapture()
                diagnosticsService.installProcessCapture()
              }
              beginBackgroundIndexStartup()
              teamWatcher.start()
              installTranscriptChangeNotifier()
              cronScheduler.start()
            },
          })
        }
        if (migrationMaintenance.isActive && pathname !== '/health' &&
          (migrationMaintenance.isValidation || !pathname.startsWith('/sdk/'))) return migrationUnavailableResponse()
        return migrationMaintenance.track((async () => {
        const url = new URL(req.url)
        if (url.pathname === '/api/public-access/p2p/endpoint') {
          // The desktop's own WebRTC endpoint (a hidden Electron window): loopback
          // and its own per-launch token only. The public gateway never serves it.
          const address = server.requestIP(req)?.address ?? ''
          if (!isP2PEndpointAuthorized(url.searchParams.get('endpointToken'), address)) return new Response('Forbidden', { status: 403 })
          if (server.upgrade(req, { data: { sessionId: 'p2p', connectedAt: Date.now(), channel: 'p2p', sdkToken: null, serverPort, serverHost: localConnectHost } })) return undefined
          return new Response('WebSocket upgrade failed', { status: 400 })
        }
        if (isPublicAccessControlPath(url.pathname)) return publicAccess.control(req)

        // Startup probes must not wait on migrations, config reads, or auth.
        // Electron deliberately uses this endpoint to decide when the sidecar
        // is ready, so keep it independent of every other runtime subsystem.
        if (url.pathname === '/health') {
          return Response.json(
            {
              status: 'ok',
              timestamp: new Date().toISOString(),
              protocolVersion: SERVER_PROTOCOL_VERSION,
              serverMode,
            },
            {
              headers: {
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'no-store',
              },
            },
          )
        }

        if (!migrationMaintenance.isActive) {
          await localIndexCoordinator.start().catch(() => undefined)
          await ensurePersistentStorageUpgraded()
        }

        // Unauthenticated short-lived pairing exchange: protected by single-use
        // 80-bit code + 5-attempt lockout in ServerPairingService.
        // Do not reflect arbitrary cross-site browser Origins (claimPairing runs in
        // Electron Main with no Origin header) so malicious web pages cannot trigger
        // the 5-attempt lockout during a pairing window.
        if (url.pathname === '/api/server-pair/claim') {
          const pairOrigin = req.headers.get('Origin')
          const isForeignBrowserOrigin =
            Boolean(pairOrigin) &&
            pairOrigin !== 'file://' &&
            pairOrigin !== 'null' &&
            pairOrigin !== url.origin
          if (isForeignBrowserOrigin) {
            return Response.json(
              { error: 'Cross-origin browser pairing claim is not allowed', code: 'PAIRING_ORIGIN_FORBIDDEN' },
              { status: 403 },
            )
          }
          const pairCorsHeaders: Record<string, string> = pairOrigin
            ? {
                'Access-Control-Allow-Origin': pairOrigin,
                'Access-Control-Allow-Methods': 'POST, OPTIONS',
                'Access-Control-Allow-Headers': 'Content-Type',
                Vary: 'Origin',
              }
            : {}
          if (req.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: pairCorsHeaders })
          }
          const resp = await handleServerPairClaim(req)
          for (const [k, v] of Object.entries(pairCorsHeaders)) {
            resp.headers.set(k, v)
          }
          return resp
        }
        if (url.pathname === '/api/scheduled-task-tools') {
          const caller = authenticateCollaborationCaller(req, (id, token) => conversationService.authorizeSdkConnection(id, token))
          if (!caller) return Response.json({ error: 'Invalid session credential' }, { status: 401 })
          return handleScheduledTaskToolsApi(req, caller)
        }
        if (url.pathname === '/api/theme-diy-tools') {
          const caller = authenticateCollaborationCaller(req, (id, token) => conversationService.authorizeSdkConnection(id, token))
          if (!caller) return Response.json({ error: 'Invalid session credential' }, { status: 401 })
          return handleThemeDiyToolsApi(req, caller)
        }
        const collaborationAction = collaborationToolAction(url.pathname)
        if (collaborationAction) {
          const caller = authenticateCollaborationCaller(req, (id, token) => conversationService.authorizeSdkConnection(id, token))
          if (!caller) return Response.json({ error: 'Invalid session credential' }, { status: 401 })
          return handleSessionCollaborationApi(req, collaborationAction, caller, await getSessionCollaborationService())
        }
        const browserUseAction = browserUseToolAction(url.pathname)
        if (browserUseAction) {
          const caller = authenticateCollaborationCaller(req, (id, token) => conversationService.authorizeSdkConnection(id, token))
          if (!caller) return Response.json({ error: 'Invalid session credential' }, { status: 401 })
          return handleBrowserUseToolApi(req, browserUseAction, caller, getBrowserUseService())
        }
        if (url.pathname === '/api/computer-use/live-preview') {
          const caller = authenticateCollaborationCaller(req, (id, token) => conversationService.authorizeSdkConnection(id, token))
          if (!caller) return Response.json({ error: 'Invalid session credential' }, { status: 401 })
          return handleComputerUseLivePreviewApi(req, { sessionId: caller })
        }
        const origin = req.headers.get('Origin')
        const clientAddress = server.requestIP(req)?.address ?? null
        const localTokenOverride = url.searchParams.get('localToken') ?? url.searchParams.get('token')
        // Browser WebSockets cannot set Authorization headers. Keep the pet
        // query-token exception scoped to /ws; REST pet access remains bearer-only.
        const petTokenOverride = url.pathname.startsWith('/ws/')
          ? url.searchParams.get('token')
          : null
        const petAccessAuthorized = isPetAccessAuthorized(req, petTokenOverride)
        if (petAccessAuthorized && !isPetHttpRequestAllowed(req, url)) {
          return Response.json(
            {
              error: 'Forbidden',
              message: 'The pet token cannot access this capability.',
            },
            { status: 403 },
          )
        }
        const usageWidgetAccessAuthorized = isUsageWidgetAccessAuthorized(req)
        if (usageWidgetAccessAuthorized && !isUsageWidgetHttpRequestAllowed(req, url)) {
          return Response.json(
            {
              error: 'Forbidden',
              message: 'The usage widget token cannot access this capability.',
            },
            { status: 403 },
          )
        }
        const petScopedSessionId = petAccessAuthorized
          ? getPetScopedSessionId(url.pathname)
          : null
        if (petScopedSessionId) {
          const projection = await sessionService.listSessions({
            limit: PET_SESSION_LIMIT,
            offset: 0,
          })
          if (!isPetSessionInProjection(petScopedSessionId, projection.sessions)) {
            return Response.json(
              {
                error: 'Forbidden',
                message: 'The pet token cannot access this session.',
              },
              { status: 403 },
            )
          }
        }
        const sdkSessionId = url.pathname.startsWith('/sdk/')
          ? url.pathname.split('/').pop() || ''
          : ''
        const sdkToken = url.searchParams.get('token')
        const localAccessAuthorized =
          isLocalAccessAuthorized(req, localTokenOverride) ||
          petAccessAuthorized ||
          usageWidgetAccessAuthorized
        const isWsUpgradePath = url.pathname.startsWith('/ws/')
        const wsTicketParam = isWsUpgradePath ? url.searchParams.get('ticket') : null
        const wsTicketResult =
          wsTicketParam && !sdkSessionId && !localAccessAuthorized
            ? serverWsTicketService.consumeTicket(wsTicketParam)
            : null
        const wsTicketAuthorized = Boolean(wsTicketResult?.valid)
        const remoteDesktopAuthorized =
          !sdkSessionId && !localAccessAuthorized
            ? wsTicketAuthorized || await isRemoteDesktopAuthorized(req, localTokenOverride)
            : false
        let wsAdminTokenId: string | null = wsTicketResult?.valid ? wsTicketResult.tokenId : null
        if (isWsUpgradePath && remoteDesktopAuthorized && !wsTicketAuthorized) {
          const authHeader = req.headers.get('Authorization')
          const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null
          wsAdminTokenId = await resolveAdminTokenId(localTokenOverride?.trim() || bearer)
        }
        const h5RequestContext = {
          clientAddress,
          trustedRendererOrigin,
          localAccessTokenConfigured:
            hasConfiguredLocalAccessToken() ||
            hasConfiguredPetAccessToken() ||
            hasConfiguredUsageWidgetAccessToken(),
          localAccessAuthorized,
          remoteDesktopAuthorized,
          internalSdkAuthorized: Boolean(
            sdkSessionId && sdkToken && conversationService.authorizeSdkConnection(sdkSessionId, sdkToken),
          ),
        }
        const h5Settings = await h5AccessService.getSettings()
        const h5PublicOrigin = originFromUrl(h5Settings.publicBaseUrl)
        // Remote Desktop clients send browser CORS preflight OPTIONS without
        // Authorization headers. When this host accepts Remote Desktop Admin
        // Tokens (Host Mode or standalone remote server), let Authorization
        // preflight proceed to 204 so the real request can present its Bearer
        // token and be strictly verified by the gates below.
        const requestedCorsHeaders = (req.headers.get('Access-Control-Request-Headers') ?? '')
          .toLowerCase()
          .split(',')
          .map((item) => item.trim())
        const isRemoteDesktopPreflight =
          req.method === 'OPTIONS' &&
          requestedCorsHeaders.includes('authorization') &&
          (
            forceAuth ||
            serverPairingService.hasActivePairing() ||
            await new ServerAdminAuthService().hasConfiguredAuth()
          )
        const cors = await resolveCors(origin, url.origin, {
          h5Enabled: h5Settings.enabled && !remoteDesktopAuthorized && !isRemoteDesktopPreflight,
          allowNullOrigin: remoteDesktopAuthorized || isRemoteDesktopPreflight || localAccessAuthorized,
          isOriginAllowed: async (candidateOrigin) =>
            candidateOrigin === h5PublicOrigin ||
            await h5AccessService.isOriginAllowed(candidateOrigin),
        })
        const previewFsSessionId = url.pathname.startsWith('/preview-fs/')
          ? (() => {
              const rest = url.pathname.slice('/preview-fs/'.length)
              const slash = rest.indexOf('/')
              if (slash <= 0) return null
              try {
                return decodeURIComponent(rest.slice(0, slash))
              } catch {
                return null
              }
            })()
          : null
        const workspaceMediaGrant =
          (req.method === 'GET' || req.method === 'HEAD')
            ? url.pathname.startsWith('/preview-fs/') && previewFsSessionId
              ? lookupWorkspaceMediaGrant(url.searchParams.get('mt'), 'preview-fs', previewFsSessionId)
              : url.pathname.startsWith('/local-file/')
                ? lookupWorkspaceMediaGrant(url.searchParams.get('mt'), 'local-file')
                : null
            : null

        const authRequired = !workspaceMediaGrant && shouldRequireH5Token({
          request: req,
          url,
          h5Enabled: h5Settings.enabled,
          context: h5RequestContext,
        })
        const h5AccessDisabledBlocked = !isRemoteDesktopPreflight && !workspaceMediaGrant && shouldBlockDisabledH5Access({
          request: req,
          url,
          h5Enabled: h5Settings.enabled,
          explicitAuthRequired: forceAuth,
          context: h5RequestContext,
        })
        const h5AccessControlBlocked = !isRemoteDesktopPreflight && isH5AccessControlRequest(req, url, h5RequestContext)

        // The configured dev renderer's preflight is classified as local-trusted.
        // All other browser origins still pass through these capability gates.
        if (h5AccessControlBlocked) {
          return isLocalCredentialOnlyPath(url.pathname)
            ? localCredentialRejectedResponse()
            : h5AccessControlRejectedResponse()
        }

        if (h5AccessDisabledBlocked) {
          return h5AccessDisabledResponse()
        }

        // Handle CORS preflight
        if (req.method === 'OPTIONS') {
          if (cors.rejected) {
            return corsRejectedResponse(cors)
          }
          return new Response(null, { status: 204, headers: cors.headers })
        }

        // Remote Browser Use interactive live screencast WebSocket (Admin / Local-trusted only)
        if (url.pathname.startsWith('/ws/browser-use-live/')) {
          if (cors.rejected) {
            return corsRejectedResponse(cors)
          }
          const liveRequestKind = classifyH5Request(req, url, h5RequestContext)
          if (liveRequestKind !== 'local-trusted' && liveRequestKind !== 'remote-desktop') {
            return withCors(
              Response.json({ error: 'Desktop-only capability' }, { status: 403 }),
              cors,
            )
          }
          if (forceAuth && !localAccessAuthorized && !remoteDesktopAuthorized) {
            return withCors(
              Response.json({ error: 'Unauthorized' }, { status: 401 }),
              cors,
            )
          }
          const rawTabId = decodeURIComponent(url.pathname.slice('/ws/browser-use-live/'.length))
          const rawLiveSessionId = url.searchParams.get('sessionId')?.trim() || ''
          const browserLiveSessionId =
            rawLiveSessionId && /^[0-9a-zA-Z_-]{1,64}$/.test(rawLiveSessionId)
              ? rawLiveSessionId
              : undefined
          const rawTarget = url.searchParams.get('target')?.trim()
          const browserLiveTarget =
            rawTarget === 'workspace' || rawTarget === 'chrome' ? rawTarget : undefined
          const rawMode = url.searchParams.get('mode')?.trim()
          const browserLiveMode = rawMode === 'pip' ? 'pip' : 'live'
          const upgraded = server.upgrade(req, {
            data: {
              sessionId: 'browser-live',
              connectedAt: Date.now(),
              channel: 'browser-live',
              browserLiveTabId: rawTabId || 'active',
              ...(browserLiveSessionId ? { browserLiveSessionId } : {}),
              ...(browserLiveTarget ? { browserLiveTarget } : {}),
              browserLiveMode,
              sdkToken: null,
              serverPort,
              serverHost: localConnectHost,
              ...(wsAdminTokenId ? { adminTokenId: wsAdminTokenId } : {}),
            } as TrackedWebSocketData,
          })
          if (upgraded) return undefined
          return new Response('WebSocket upgrade failed', { status: 400 })
        }

        // WebSocket upgrade
        if (url.pathname.startsWith('/ws/')) {
          if (cors.rejected) {
            return corsRejectedResponse(cors)
          }

          // Enforce authentication when required
          if (!petAccessAuthorized && authRequired) {
            const authError = await requireH5Token(req, url.searchParams.get('token'))
            if (authError) {
              return withCors(authError, cors)
            }
          } else if (!petAccessAuthorized && forceAuth && !wsTicketAuthorized) {
            const authError = await requireAuth(req, url.searchParams.get('token'))
            if (authError) {
              return withCors(authError, cors)
            }
          }

          // Validate session ID format
          const sessionId = url.pathname.split('/').pop() || ''
          if (!sessionId || !/^[0-9a-zA-Z_-]{1,64}$/.test(sessionId)) {
            return new Response('Invalid session ID', { status: 400 })
          }
          const wsRequestKind = classifyH5Request(req, url, h5RequestContext)
          const upgraded = server.upgrade(req, {
            data: {
              sessionId,
              connectedAt: Date.now(),
              channel: 'client',
              clientKind: petAccessAuthorized ? 'pet' : 'full',
              remoteClient: wsRequestKind === 'remote-desktop' || wsRequestKind === 'h5-browser',
              powerActivityLeaseAuthorized: !petAccessAuthorized && isLocalAccessAuthorized(req, localTokenOverride),
              sdkToken: null,
              serverPort,
              serverHost: localConnectHost,
              mediaRefs: url.searchParams.get('media') === 'ref',
              promptSuggestions: !petAccessAuthorized && url.searchParams.get('suggestions') === '1',
              livePreview:
                !petAccessAuthorized &&
                url.searchParams.get('livePreview') === '1' &&
                (wsRequestKind === 'local-trusted' || wsRequestKind === 'remote-desktop'),
              ...(petAccessAuthorized ? {} : { resume: parseResumeRequest(url.searchParams) }),
              ...(wsAdminTokenId ? { adminTokenId: wsAdminTokenId } : {}),
            } as TrackedWebSocketData,
          })
          if (upgraded) return undefined
          return new Response('WebSocket upgrade failed', { status: 400 })
        }

        // Internal SDK WebSocket used by the spawned Claude CLI.
        if (url.pathname.startsWith('/sdk/')) {
          if (classifyH5Request(req, url, h5RequestContext) !== 'internal-sdk') {
            return h5AccessControlRejectedResponse()
          }

          if (cors.rejected) {
            return corsRejectedResponse(cors)
          }

          if (forceAuth && !h5RequestContext.internalSdkAuthorized) {
            const authError = await requireAuth(req, url.searchParams.get('token'))
            if (authError) {
              return withCors(authError, cors)
            }
          }

          const sessionId = url.pathname.split('/').pop() || ''
          if (!sessionId || !/^[0-9a-zA-Z_-]{1,64}$/.test(sessionId)) {
            return new Response('Invalid session ID', { status: 400 })
          }
          const upgraded = server.upgrade(req, {
            data: {
              sessionId,
              connectedAt: Date.now(),
              channel: 'sdk',
              clientKind: 'full',
              sdkToken: url.searchParams.get('token'),
              serverPort,
              serverHost: localConnectHost,
            },
          })
          if (upgraded) return undefined
          return new Response('WebSocket upgrade failed', { status: 400 })
        }

        if (url.pathname === '/callback') {
          return handleHahaOAuthCallback(url)
        }

        if (
          url.pathname === OPENAI_CODEX_REDIRECT_PATH ||
          url.pathname === '/callback/openai'
        ) {
          return handleHahaOpenAIOAuthCallback(url)
        }

        // Preview filesystem — serve sandboxed workspace files for a session.
        if (url.pathname.startsWith('/preview-fs/')) {
          if (cors.rejected) {
            return corsRejectedResponse(cors)
          }

          if (authRequired) {
            const authError = await requireH5Token(req)
            if (authError) {
              return withCors(authError, cors)
            }
          } else if (forceAuth && !workspaceMediaGrant) {
            const authError = await requireAuth(req)
            if (authError) {
              return withCors(authError, cors)
            }
          }

          const response = await handlePreviewFs(
            url,
            async (sessionId) =>
              conversationService.getSessionWorkDir(sessionId) ||
              (await sessionService.getSessionWorkDir(sessionId)) ||
              null,
            req.headers,
            workspaceMediaGrant
              ? { requiredCanonicalPath: workspaceMediaGrant.canonicalPath }
              : undefined,
          )
          return withCors(response, cors)
        }

        // Local filesystem — serve an ABSOLUTE local file ($HOME/tmp/registered
        // roots sandbox) so `file://` links / AI-emitted absolute paths open in
        // the in-app browser. Gated identically to /preview-fs above.
        if (url.pathname.startsWith('/local-file/')) {
          if (cors.rejected) {
            return corsRejectedResponse(cors)
          }

          if (authRequired) {
            const authError = await requireH5Token(req)
            if (authError) {
              return withCors(authError, cors)
            }
          } else if (forceAuth && !workspaceMediaGrant) {
            const authError = await requireAuth(req)
            if (authError) {
              return withCors(authError, cors)
            }
          }

          const response = await handleLocalFile(
            url,
            req.headers,
            workspaceMediaGrant
              ? { requiredCanonicalPath: workspaceMediaGrant.canonicalPath }
              : undefined,
          )
          return withCors(response, cors)
        }

        // REST API
        if (url.pathname.startsWith('/api/')) {
          if (cors.rejected) {
            return corsRejectedResponse(cors)
          }

          // Enforce authentication when required
          if (!petAccessAuthorized && authRequired) {
            const authError = await requireH5Token(req)
            if (authError) {
              return withCors(authError, cors)
            }
          } else if (!petAccessAuthorized && forceAuth) {
            const authError = await requireAuth(req)
            if (authError) {
              return withCors(authError, cors)
            }
          }

          try {
            const requestKind = classifyH5Request(req, url, h5RequestContext)
            const response = await settleResponseOnRequestAbort(
              req,
              handleApiRequest(req, url, {
                remoteBrowser: requestKind === 'h5-browser',
                requestKind,
                serverPort,
              }),
            )
            return withCors(response, cors)
          } catch (error) {
            void diagnosticsService.recordEvent({
              type: 'api_request_failed',
              severity: 'error',
              summary: error instanceof Error ? error.message : String(error),
              details: { path: url.pathname, method: req.method, error },
            })
            console.error('[Server] API error:', error)
            return withCors(Response.json(
              { error: 'Internal server error' },
              { status: 500 },
            ), cors)
          }
        }

        // Proxy — protocol-translating reverse proxy for OpenAI-compatible APIs
        if (url.pathname.startsWith('/proxy/')) {
          if (cors.rejected) {
            return corsRejectedResponse(cors)
          }

          if (authRequired) {
            const authError = await requireH5Token(req)
            if (authError) {
              return withCors(authError, cors)
            }
          } else if (forceAuth) {
            const authError = await requireAuth(req)
            if (authError) {
              return withCors(authError, cors)
            }
          }
          try {
            const response = await handleProxyRequest(req, url)
            return withCors(response, cors)
          } catch (error) {
            void diagnosticsService.recordEvent({
              type: 'proxy_request_failed',
              severity: 'error',
              summary: error instanceof Error ? error.message : String(error),
              details: { path: url.pathname, method: req.method, error },
            })
            console.error('[Server] Proxy error:', error)
            return withCors(Response.json(
              { type: 'error', error: { type: 'api_error', message: 'Internal proxy error' } },
              { status: 500 },
            ), cors)
          }
        }

        // Static H5 shell/assets are non-secret bootstrap content and must load
        // before the browser can read the QR token; API/proxy/ws stay protected above.
        const staticResponse = await handleStaticH5Request(req, url)
        if (staticResponse) {
          return staticResponse
        }

        return new Response('Not Found', { status: 404 })
        })())
      },

      websocket: mainSockets,
    })
    const disposeCollaboration = configureSessionCollaborationHost(localConnectHost, server.port)
    const disposeScheduledTaskHost = configureScheduledTaskHost(localConnectHost, server.port)
    const disposeBrowserUseHost = configureBrowserUseHost(localConnectHost, server.port)
    initComputerUsePreviewService()
    const disposeMcpHostProxy = configureMcpHostProxy()
    const stop = server.stop.bind(server)
    server.stop = (closeActiveConnections?: boolean) => {
      disposeAdminTokenRevoked()
      adminTokenSockets.clear()
      apiPerformanceMonitor.stop()
      disposeCollaboration()
      disposeScheduledTaskHost()
      disposeBrowserUseHost()
      disposeMcpHostProxy()
      publicAccess.disable()
      broker.closeAll()
      publicAccessServers.delete(publicAccess)
      return stop(closeActiveConnections)
    }
    serverPort = server.port
    ProviderService.setServerPort(serverPort)
    apiPerformanceMonitor.start()
  } catch (error) {
    publicAccess.disable()
    publicAccessServers.delete(publicAccess)
    const message = error instanceof Error && error.message
      ? error.message
      : `Failed to start server. Is port ${port} in use?`
    throw new Error(message, { cause: error })
  }

  // Bun.serve is already accepting requests. Both projections remain
  // background work; session-list metadata gets priority on a cold start so
  // full-text backfill cannot make the sidebar slower on low-memory machines.
  if (!migrationMaintenance.isActive) beginBackgroundIndexStartup()

  // Start watching ~/.claude/teams/ for real-time WebSocket push
  if (!migrationMaintenance.isActive) teamWatcher.start()

  // A terminal CLI writes this server's transcripts without telling it. The
  // index already reconciles them; forward that fact to connected clients.
  if (!migrationMaintenance.isActive) installTranscriptChangeNotifier()

  // Start the cron scheduler to execute scheduled tasks
  if (!migrationMaintenance.isActive) cronScheduler.start()

  if (!migrationMaintenance.isActive) void ensureDesktopCliLauncherInstalled().catch((error) => {
    console.error(
        '[desktop-cli-launcher] failed to install bundled launcher:',
        error instanceof Error ? error.message : error,
    )
  })

  console.log(`[Server] Claude Code API server running at http://${host}:${serverPort}`)
  return server
}

/**
 * Route local-index transcript changes to the clients watching those sessions.
 * Idempotent: the migration-activation path can install it a second time.
 */
let transcriptChangeNotifierInstalled = false

export function installTranscriptChangeNotifier(): void {
  if (transcriptChangeNotifierInstalled) return
  transcriptChangeNotifierInstalled = true
  localIndexCoordinator.setSourceChangeListener(changes => transcriptChangeNotifier.notify(changes))
}

export function uninstallTranscriptChangeNotifier(): void {
  if (!transcriptChangeNotifierInstalled) return
  transcriptChangeNotifierInstalled = false
  localIndexCoordinator.setSourceChangeListener(null)
  transcriptChangeNotifier.dispose()
}

// ─── Graceful shutdown: kill all CLI subprocesses on exit ────────────────────

let shutdownInProgress: Promise<void> | null = null
let migrationQuiescence: Promise<void> | undefined

async function migrationRuntimePreview() {
  const owned = [...conversationService.getProcessIds(), ...cronScheduler.getProcessIds()]
  return { activeTasks: owned.length, externalProcesses: await countExternalMigrationProcesses(owned) }
}

export function quiesceServerRuntimeForMigration(ignoreExternalProcesses = false): Promise<void> {
  if (migrationQuiescence) return migrationQuiescence
  migrationMaintenance.begin()
  revokeSessionAdmissionsForMigration()
  const operation = (async () => {
    const inventory = await migrationRuntimePreview()
    if (!ignoreExternalProcesses && inventory.externalProcesses > 0) throw new Error('Close external CLI sessions before migrating data')
    for (const remote of publicAccessServers) remote.disable()
    await stopMobilePushServices()
    await quiesceTeamPlanRuntimesForMigration()
    await Promise.all([teamWatcher.stopAndWait(), cronScheduler.stopAndWait(), conversationService.stopForMigration()])
    await migrationMaintenance.drain()
    await drainSessionWritesForMigration()
    backgroundIndexStartupController?.abort()
    await Promise.all([localIndexCoordinator.stop(), searchContentCoordinator.stop(), backgroundIndexStartup])
    await sessionService.drainForMigration()
    await ManagedSettingsService.drainForMigration()
    await diagnosticsService.drainForMigration()
  })()
  migrationQuiescence = operation
  return operation
}

export async function quiesceServerRuntimeForRecovery(): Promise<void> {
  if (migrationQuiescence) {
    try {
      await migrationQuiescence
      return
    } catch {
      migrationQuiescence = undefined
    }
  }
  // Recovery restarts the source runtime; it never authorizes copying while
  // another process still owns that directory.
  await quiesceServerRuntimeForMigration(true)
}

export async function stopServerRuntimeForShutdown(
  options: { waitForCli?: boolean } = {},
): Promise<void> {
  await getBrowserUseService().dispose().catch(() => {})
  await stopManagedAdapters()
  await stopMobilePushServices()
  for (const remote of publicAccessServers) remote.disable()
  publicAccessServers.clear()
  teamWatcher.stop()
  uninstallTranscriptChangeNotifier()
  cronScheduler.stop()
  cancelAntigravityLogin()
  backgroundIndexStartupController?.abort()
  const pendingIndexStartup = backgroundIndexStartup
  await Promise.all([
    localIndexCoordinator.stop(),
    searchContentCoordinator.stop(),
    pendingIndexStartup,
  ])

  const active = conversationService.getActiveSessions()
  if (active.length > 0) {
    console.log(`[Server] Shutting down — killing ${active.length} CLI subprocess(es)`)
    if (options.waitForCli === false) {
      conversationService.stopAllSessions()
    } else {
      await conversationService.stopAllSessionsAndWait()
    }
  }
}

function cleanupAllSessions() {
  void stopServerRuntimeForShutdown({ waitForCli: false })
}

async function cleanupAllSessionsAndWait() {
  await stopServerRuntimeForShutdown({ waitForCli: true })
}

function shutdownAndExit(signal: 'SIGTERM' | 'SIGINT', exitCode: number) {
  if (shutdownInProgress) return

  shutdownInProgress = (async () => {
    console.log(`[Server] Received ${signal}`)
    await cleanupAllSessionsAndWait()
    process.exit(exitCode)
  })().catch((error) => {
    console.error(
      `[Server] ${signal} shutdown cleanup failed:`,
      error instanceof Error ? error.message : error,
    )
    process.exit(1)
  })
}

process.on('SIGTERM', () => {
  shutdownAndExit('SIGTERM', 0)
})

process.on('SIGINT', () => {
  shutdownAndExit('SIGINT', 0)
})

process.on('exit', () => {
  cleanupAllSessions()
})

// Direct execution
if (import.meta.main) {
  startServer()
}
