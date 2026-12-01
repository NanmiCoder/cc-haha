import type { PowerSaveBlocker } from 'electron'
import {
  findCloudflareTunnelToken,
  normalizePublicAccessOrigin,
  readCloudflareTunnelToken,
} from '../../src/lib/desktopHost/publicAccessConfiguration'
import {
  CloudflareTunnelError,
  publishedGatewayOrigin,
  startCloudflareTunnel,
  type CloudflareTunnel,
  type CloudflareTunnelDependencies,
  type CloudflareTunnelErrorCode,
  type CloudflareTunnelOptions,
  type CloudflareTunnelRoute,
} from './cloudflareTunnel'

export type HostTunnelMode = 'quick' | 'named'

export type HostTunnelStartInput = {
  mode: HostTunnelMode
  targetPort: number
  tunnelToken?: string
  customUrl?: string
  keepAwake?: boolean
  proxyUrl?: string
}

export type HostTunnelStatus = {
  running: boolean
  starting: boolean
  mode: HostTunnelMode
  publicUrl: string | null
  targetPort: number | null
  keepAwake: boolean
  error: string | null
  errorCode: CloudflareTunnelErrorCode | null
}

export type HostTunnelManagerOptions = {
  desktopRoot?: string
  binaryPath?: string
  startTunnel?: (
    options: CloudflareTunnelOptions,
    dependencies?: CloudflareTunnelDependencies,
  ) => Promise<CloudflareTunnel>
  powerSaveBlocker?: Pick<PowerSaveBlocker, 'start' | 'stop'>
  resolveProxy?: () => Promise<string | null>
  onState?: (status: HostTunnelStatus) => void
  routeWaitTimeoutMs?: number
}

const DEFAULT_ROUTE_WAIT_TIMEOUT_MS = 10_000
const MIN_LOCAL_PORT = 1024
const MAX_LOCAL_PORT = 65535

function isValidLocalPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= MIN_LOCAL_PORT && port <= MAX_LOCAL_PORT
}

export type ExtractedCloudflareToken = {
  token: string
  tunnelId: string
}

/**
 * Extract a Cloudflare Tunnel Token from either a raw base64 token or a full
 * Cloudflare dashboard command (e.g. `cloudflared service install <token>`).
 */
export function extractCloudflareTunnelToken(rawInput: string | null | undefined): ExtractedCloudflareToken | null {
  if (typeof rawInput !== 'string') return null
  const trimmed = rawInput.trim()
  if (!trimmed) return null

  const direct = readCloudflareTunnelToken(trimmed)
  if (direct) {
    return { token: trimmed, tunnelId: direct.tunnelId }
  }

  const found = findCloudflareTunnelToken(trimmed)
  if (found.status === 'found') {
    return { token: found.token, tunnelId: found.tunnelId }
  }

  return null
}

function classifyError(error: unknown): { code: CloudflareTunnelErrorCode; message: string } {
  if (error instanceof CloudflareTunnelError) {
    return { code: error.code, message: error.message }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'network', message: message || 'Failed to start Cloudflare tunnel' }
}

type ActiveTunnelConfig = {
  mode: HostTunnelMode
  targetPort: number
  tunnelToken?: string
  customUrl?: string
  proxyUrl?: string
}

/**
 * Standalone Cloudflare Tunnel + keep-awake manager for Desktop Host Mode.
 *
 * Strictly isolated from `PublicAccessServer` (17463 phone-only gateway): it
 * always points `cloudflared` directly at the main CC-Haha server sidecar port
 * (`http://127.0.0.1:<targetPort>`) so remote CC-Haha Desktop clients can pair
 * and authenticate with full Server Admin Tokens over HTTPS/WSS.
 */
export class HostTunnelManager {
  private readonly desktopRoot?: string
  private readonly binaryPath?: string
  private readonly startTunnelImpl: NonNullable<HostTunnelManagerOptions['startTunnel']>
  private readonly powerSaveBlocker?: Pick<PowerSaveBlocker, 'start' | 'stop'>
  private readonly resolveProxy?: () => Promise<string | null>
  private readonly onState?: (status: HostTunnelStatus) => void
  private readonly routeWaitTimeoutMs: number

  private generation = 0
  private disposed = false
  private tunnel: CloudflareTunnel | null = null
  private unsubscribeExit: (() => void) | null = null
  private startAbortController: AbortController | null = null
  private activeConfig: ActiveTunnelConfig | null = null
  private blockerId: number | null = null
  private keepAwake = false
  private keepAwakeExplicit = false

  private status: HostTunnelStatus = {
    running: false,
    starting: false,
    mode: 'quick',
    publicUrl: null,
    targetPort: null,
    keepAwake: false,
    error: null,
    errorCode: null,
  }

  constructor(options: HostTunnelManagerOptions = {}) {
    this.desktopRoot = options.desktopRoot
    this.binaryPath = options.binaryPath
    this.startTunnelImpl = options.startTunnel ?? startCloudflareTunnel
    this.powerSaveBlocker = options.powerSaveBlocker
    this.resolveProxy = options.resolveProxy
    this.onState = options.onState
    this.routeWaitTimeoutMs = options.routeWaitTimeoutMs ?? DEFAULT_ROUTE_WAIT_TIMEOUT_MS
  }

  getStatus(): HostTunnelStatus {
    return { ...this.status }
  }

  private emitState(): void {
    this.onState?.(this.getStatus())
  }

  private setStatus(patch: Partial<HostTunnelStatus>): void {
    this.status = {
      ...this.status,
      ...patch,
      keepAwake: this.keepAwake,
    }
    this.emitState()
  }

  private syncPowerSaveBlocker(): void {
    const blocker = this.powerSaveBlocker
    if (!blocker) return

    const shouldHold = !this.disposed && this.keepAwake
    try {
      if (shouldHold && this.blockerId === null) {
        this.blockerId = blocker.start('prevent-app-suspension')
      } else if (!shouldHold && this.blockerId !== null) {
        const id = this.blockerId
        this.blockerId = null
        blocker.stop(id)
      }
    } catch {
      // Best-effort OS power assertion; never fail tunnel operations.
    }
  }

  setKeepAwake(enabled: boolean): HostTunnelStatus {
    if (this.disposed) return this.getStatus()
    this.keepAwake = Boolean(enabled)
    this.keepAwakeExplicit = Boolean(enabled)
    this.syncPowerSaveBlocker()
    this.setStatus({ keepAwake: this.keepAwake })
    return this.getStatus()
  }

  private async stopCurrentTunnel(): Promise<void> {
    this.startAbortController?.abort()
    this.startAbortController = null
    this.unsubscribeExit?.()
    this.unsubscribeExit = null
    const existing = this.tunnel
    this.tunnel = null
    this.activeConfig = null
    if (existing) {
      await existing.stop().catch(() => undefined)
    }
  }

  private async resolveNamedPublicUrl(
    tunnel: CloudflareTunnel,
    targetPort: number,
    customUrl: string | undefined,
    signal: AbortSignal,
  ): Promise<string> {
    const deadline = Date.now() + this.routeWaitTimeoutMs
    let seen: CloudflareTunnelRoute[] | null = null

    while (!signal.aborted) {
      const remaining = deadline - Date.now()
      if (remaining <= 0) break

      const routes = await tunnel.publishedRoutes(seen, {
        timeoutMs: remaining,
        signal,
      })
      if (signal.aborted) {
        const abortError = new Error('Cloudflare connection cancelled')
        abortError.name = 'AbortError'
        throw abortError
      }
      if (routes) {
        const origin = publishedGatewayOrigin(routes, targetPort, customUrl)
        if (origin) return origin
      }
      if (routes === seen) break
      seen = routes
    }

    throw new CloudflareTunnelError(
      'route',
      `Cloudflare tunnel did not publish a route pointing to http://127.0.0.1:${targetPort}`,
    )
  }

  async start(input: HostTunnelStartInput): Promise<HostTunnelStatus> {
    if (this.disposed) {
      throw new Error('HostTunnelManager has been disposed')
    }
    if (input.mode !== 'quick' && input.mode !== 'named') {
      const error = new CloudflareTunnelError('configuration', 'Unsupported Cloudflare tunnel mode')
      this.setStatus({ running: false, starting: false, error: error.message, errorCode: error.code })
      throw error
    }
    if (!isValidLocalPort(input.targetPort)) {
      const error = new CloudflareTunnelError('configuration', `Invalid target server port: ${String(input.targetPort)}`)
      this.setStatus({ running: false, starting: false, error: error.message, errorCode: error.code })
      throw error
    }

    let extractedToken: string | undefined
    let normalizedCustomUrl: string | undefined
    if (input.mode === 'named') {
      const extracted = extractCloudflareTunnelToken(input.tunnelToken)
      if (!extracted) {
        const error = new CloudflareTunnelError(
          'token',
          'A valid Cloudflare Tunnel Token (or cloudflared install command containing one) is required',
        )
        this.setStatus({ running: false, starting: false, error: error.message, errorCode: error.code })
        throw error
      }
      extractedToken = extracted.token

      if (input.customUrl?.trim()) {
        const parsed = normalizePublicAccessOrigin(input.customUrl)
        if (!parsed) {
          const error = new CloudflareTunnelError('configuration', 'Custom tunnel URL must be a valid https:// origin')
          this.setStatus({ running: false, starting: false, error: error.message, errorCode: error.code })
          throw error
        }
        normalizedCustomUrl = parsed
      }
    }

    const generation = ++this.generation
    await this.stopCurrentTunnel()
    if (this.disposed || generation !== this.generation) {
      return this.getStatus()
    }

    if (input.keepAwake !== undefined) {
      this.keepAwake = Boolean(input.keepAwake)
      this.keepAwakeExplicit = Boolean(input.keepAwake)
    } else if (!this.keepAwake) {
      this.keepAwake = true
    }
    this.syncPowerSaveBlocker()

    const controller = new AbortController()
    this.startAbortController = controller
    this.setStatus({
      running: false,
      starting: true,
      mode: input.mode,
      publicUrl: null,
      targetPort: input.targetPort,
      error: null,
      errorCode: null,
    })

    let startedTunnel: CloudflareTunnel | null = null
    try {
      const proxyUrl = input.proxyUrl?.trim()
        || (this.resolveProxy ? (await this.resolveProxy().catch(() => null)) ?? undefined : undefined)
      if (this.disposed || generation !== this.generation || controller.signal.aborted) {
        return this.getStatus()
      }

      startedTunnel = await this.startTunnelImpl(
        {
          mode: input.mode,
          localPort: input.targetPort,
          ...(extractedToken ? { token: extractedToken } : {}),
          ...(proxyUrl ? { proxyUrl } : {}),
          signal: controller.signal,
        },
        {
          ...(this.desktopRoot ? { desktopRoot: this.desktopRoot } : {}),
          ...(this.binaryPath ? { binaryPath: this.binaryPath } : {}),
        },
      )

      if (this.disposed || generation !== this.generation || controller.signal.aborted) {
        await startedTunnel.stop().catch(() => undefined)
        return this.getStatus()
      }

      const publicUrl = input.mode === 'quick'
        ? startedTunnel.url
        : await this.resolveNamedPublicUrl(startedTunnel, input.targetPort, normalizedCustomUrl, controller.signal)

      if (!publicUrl) {
        throw new CloudflareTunnelError('network', 'Cloudflare tunnel started without a public HTTPS URL')
      }

      if (this.disposed || generation !== this.generation || controller.signal.aborted) {
        await startedTunnel.stop().catch(() => undefined)
        return this.getStatus()
      }

      this.tunnel = startedTunnel
      this.startAbortController = null
      this.activeConfig = {
        mode: input.mode,
        targetPort: input.targetPort,
        tunnelToken: extractedToken,
        customUrl: normalizedCustomUrl,
        proxyUrl,
      }
      this.unsubscribeExit = startedTunnel.onExit(() => {
        if (generation !== this.generation || this.tunnel !== startedTunnel) return
        this.tunnel = null
        this.unsubscribeExit = null
        this.activeConfig = null
        if (!this.keepAwakeExplicit) {
          this.keepAwake = false
          this.syncPowerSaveBlocker()
        }
        this.setStatus({
          running: false,
          starting: false,
          publicUrl: null,
          error: 'Cloudflare tunnel disconnected unexpectedly',
          errorCode: 'network',
        })
      })

      this.setStatus({
        running: true,
        starting: false,
        mode: input.mode,
        publicUrl,
        targetPort: input.targetPort,
        error: null,
        errorCode: null,
      })
      return this.getStatus()
    } catch (error) {
      if (startedTunnel && this.tunnel !== startedTunnel) {
        await startedTunnel.stop().catch(() => undefined)
      }
      if (this.disposed || generation !== this.generation) {
        return this.getStatus()
      }
      this.startAbortController = null
      if (!this.keepAwakeExplicit) {
        this.keepAwake = false
        this.syncPowerSaveBlocker()
      }
      const classified = classifyError(error)
      this.setStatus({
        running: false,
        starting: false,
        publicUrl: null,
        error: classified.message,
        errorCode: classified.code,
      })
      throw error
    }
  }

  async stop(): Promise<HostTunnelStatus> {
    this.generation += 1
    await this.stopCurrentTunnel()
    if (!this.keepAwakeExplicit) {
      this.keepAwake = false
      this.syncPowerSaveBlocker()
    }
    this.setStatus({
      running: false,
      starting: false,
      publicUrl: null,
      targetPort: null,
      error: null,
      errorCode: null,
    })
    return this.getStatus()
  }

  async reattach(newTargetPort: number): Promise<HostTunnelStatus> {
    if (this.disposed) return this.getStatus()
    if (!isValidLocalPort(newTargetPort)) {
      throw new CloudflareTunnelError('configuration', `Invalid target server port: ${String(newTargetPort)}`)
    }
    const config = this.activeConfig
    if (!this.tunnel || !config) {
      return this.getStatus()
    }
    if (config.targetPort === newTargetPort) {
      return this.getStatus()
    }
    return this.start({
      mode: config.mode,
      targetPort: newTargetPort,
      tunnelToken: config.tunnelToken,
      customUrl: config.customUrl,
      keepAwake: this.keepAwake,
      proxyUrl: config.proxyUrl,
    })
  }

  async dispose(): Promise<void> {
    this.disposed = true
    this.generation += 1
    this.keepAwake = false
    this.keepAwakeExplicit = false
    this.syncPowerSaveBlocker()
    await this.stopCurrentTunnel()
    this.status = {
      running: false,
      starting: false,
      mode: this.status.mode,
      publicUrl: null,
      targetPort: null,
      keepAwake: false,
      error: null,
      errorCode: null,
    }
  }
}
