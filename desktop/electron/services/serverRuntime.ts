import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { countExternalMigrationProcesses } from '../../../src/server/migrationInventory'
import {
  appendHostDiagnostic,
  clearProxyEnv,
  createAdapterPlan,
  createServerPlan,
  ELECTRON_DIAGNOSTICS_FILE_ENV,
  formatStartupError,
  killSidecar,
  POWERSHELL_PATH_OVERRIDE_ENV,
  preferredServerPorts,
  pushStartupLog,
  reserveServerPort,
  sanitizeHostDiagnostic,
  SERVER_BIND_HOST,
  SERVER_CONTROL_HOST,
  SERVER_STARTUP_TIMEOUT_MS,
  spawnSidecar,
  waitForServer,
  withAdapterProxyBridgeEnv,
  withSystemProxyBridgeEnv,
  withSystemProxyErrorEnv,
  windowsPowerShellOverride,
  writeLastServerPort,
  type SidecarChild,
} from './sidecarManager'
import { readDesktopTerminalConfig, resolveDesktopTerminalShell } from './terminal'
import {
  isAdapterConfigured,
  loadConfig,
  type AdapterConfig,
} from '../../../adapters/common/config'
import {
  SystemProxyBridge,
  type SystemProxyBridgeLike,
} from './systemProxyBridge'
import { createPublicAccessDiagnosticWriter, type PublicAccessDiagnosticWriter } from './publicAccessDiagnostics'

type ServerRuntimeOptions = {
  onServerUnavailable?: () => void
  onServerReady?: () => void
  desktopRoot: string
  appRoot?: string
  h5DistDir?: string
  diagnosticsFile?: string
  env?: NodeJS.ProcessEnv
  deps?: Partial<ServerRuntimeDeps>
  resolveSystemProxy?: (url: string) => Promise<string>
  /** Resolves the authenticated loopback Browser Use bridge URL for the server sidecar only. */
  resolveBrowserBridgeUrl?: () => Promise<string | null>
}

type ServerRuntimeDeps = {
  fetch: typeof fetch
  killSidecar: typeof killSidecar
  appendHostDiagnostic: typeof appendHostDiagnostic
  now: () => number
  preferredServerPorts: typeof preferredServerPorts
  reserveServerPort: typeof reserveServerPort
  sleep: (delayMs: number) => Promise<void>
  spawnSidecar: typeof spawnSidecar
  waitForServer: typeof waitForServer
  writeLastServerPort: typeof writeLastServerPort
  createSystemProxyBridge: (resolveSystemProxy: (url: string) => Promise<string>, onDiagnostic?: PublicAccessDiagnosticWriter) => SystemProxyBridgeLike
}

const DEFAULT_SERVER_RUNTIME_DEPS: ServerRuntimeDeps = {
  fetch: (...args) => fetch(...args),
  killSidecar,
  appendHostDiagnostic,
  now: Date.now,
  preferredServerPorts,
  reserveServerPort,
  sleep: delayMs => new Promise(resolve => setTimeout(resolve, delayMs)),
  spawnSidecar,
  waitForServer,
  writeLastServerPort,
  createSystemProxyBridge: (resolveSystemProxy, onDiagnostic) => new SystemProxyBridge(resolveSystemProxy, onDiagnostic),
}

const AUTOMATIC_RESTART_LIMIT = 3
const AUTOMATIC_RESTART_STABLE_MS = 60_000
const AUTOMATIC_RESTART_COOLDOWN_MS = 60_000
const AUTOMATIC_RESTART_BACKOFF_MS = [0, 250, 1_000] as const
const SERVER_SHUTDOWN_TIMEOUT_MS = 15_000
const SERVER_FORCE_EXIT_TIMEOUT_MS = 500

type ServerStartState = {
  child: SidecarChild
  adapterChildren: SidecarChild[]
  childStopped: boolean
  readonly port: number
  readonly url: string
  readonly logs: string[]
  readonly generation: number
  readonly failure: Error | null
  failurePromise: Promise<never>
  fail: (error: Error) => void
}

type ActiveServer = {
  url: string
  child: SidecarChild
  adapterChildren: SidecarChild[]
  startedAt: number
}

type ServerStartInput = {
  child: SidecarChild
  port: number
  url: string
  logs: string[]
  generation: number
}

function createServerStartState(input: ServerStartInput): ServerStartState {
  let failure: Error | null = null
  let rejectFailure!: (error: Error) => void
  const failurePromise = new Promise<never>((_resolve, reject) => {
    rejectFailure = reject
  })
  // A retained start state outlives the call that raced it, so its rejection
  // must never surface as an unhandled rejection (#1746).
  void failurePromise.catch(() => undefined)
  return {
    child: input.child,
    adapterChildren: [],
    childStopped: false,
    port: input.port,
    url: input.url,
    logs: input.logs,
    generation: input.generation,
    get failure() {
      return failure
    },
    failurePromise,
    fail(error) {
      if (failure) return
      failure = error
      rejectFailure(error)
    },
  }
}

export class ElectronServerRuntime {
  private readonly onServerUnavailable?: () => void
  private readonly onServerReady?: () => void
  private readonly desktopRoot: string
  private readonly appRoot: string
  private readonly h5DistDir: string
  private readonly diagnosticsFile?: string
  private readonly baseEnv: NodeJS.ProcessEnv
  private readonly deps: ServerRuntimeDeps
  private readonly resolveSystemProxy?: (url: string) => Promise<string>
  private readonly resolveBrowserBridgeUrl?: () => Promise<string | null>
  private readonly localAccessToken = randomBytes(32).toString('base64url')
  private readonly petAccessToken = randomBytes(32).toString('base64url')
  private readonly usageWidgetAccessToken = randomBytes(32).toString('base64url')
  /** Authorizes only the hidden P2P host window's loopback endpoint, never the local API. */
  private readonly p2pEndpointToken = randomBytes(32).toString('base64url')
  /** Authorizes only the local server sidecar's loopback Browser Use bridge, never adapters/CLI/renderer. */
  private readonly browserBridgeToken = randomBytes(32).toString('base64url')
  private sidecarEnvPromise: Promise<NodeJS.ProcessEnv> | null = null
  private systemProxyBridge: SystemProxyBridgeLike | null = null
  private systemProxyBridgeUrl: string | null = null
  private server: ActiveServer | null = null
  private adapters: SidecarChild[] = []
  private adapterLabels = new WeakMap<SidecarChild, string>()
  private adapterRestartTarget: 'wechat' | undefined
  private startupError: string | null = null
  private restartAfterExit = false
  private automaticRestartAttempts = 0
  private restartBlockedUntil = 0
  private restartNotBefore = 0
  private startPromise: Promise<string> | null = null
  private lifecycleGeneration = 0
  private startingServer: ServerStartState | null = null
  private adapterRestartPromise: Promise<void> | null = null
  private migrationActive = false
  private migrationQuiescence: Promise<void> | null = null
  private migrationQuiesced = false
  private migrationSourceDir: string | null = null
  private readonly inactiveAdapters = new WeakSet<SidecarChild>()

  constructor(options: ServerRuntimeOptions) {
    this.onServerUnavailable = options.onServerUnavailable
    this.onServerReady = options.onServerReady
    this.desktopRoot = options.desktopRoot
    this.appRoot = options.appRoot ?? options.desktopRoot
    this.h5DistDir = options.h5DistDir ?? path.join(options.desktopRoot, 'dist')
    this.diagnosticsFile = options.diagnosticsFile
    this.baseEnv = options.env ?? process.env
    this.deps = { ...DEFAULT_SERVER_RUNTIME_DEPS, ...options.deps }
    this.resolveSystemProxy = options.resolveSystemProxy
    this.resolveBrowserBridgeUrl = options.resolveBrowserBridgeUrl
  }

  async startServer(): Promise<string> {
    if (this.migrationActive) throw new Error('Data migration is in progress')
    if (this.server) return this.server.url
    if (this.startPromise) return this.startPromise
    this.assertRestartCircuitAllowsStart()

    this.restartAfterExit = false
    const generation = this.lifecycleGeneration
    const restartDelayMs = Math.max(0, this.restartNotBefore - this.deps.now())
    this.startPromise = this.startServerAfterDelay(generation, restartDelayMs)
    try {
      return await this.startPromise
    } finally {
      this.startPromise = null
    }
  }

  async getServerUrl(): Promise<string> {
    if (this.migrationActive) throw new Error('Data migration is in progress')
    if (this.server) return this.server.url
    if (this.startPromise) return await this.startServer()
    this.assertRestartCircuitAllowsStart()
    // A retained start state means the sidecar is alive but not healthy yet
    // (typically a local index rebuild). Retrying must resume probing it, not
    // replay the previous timeout error or spawn a second process (#1746).
    if (this.startupError && !this.restartAfterExit && !this.hasReusablePendingStart()) {
      throw new Error(this.startupError)
    }
    return await this.startServer()
  }

  /** Whether a previously spawned sidecar is still alive and worth re-probing. */
  private hasReusablePendingStart(): boolean {
    const pending = this.startingServer
    return pending !== null &&
      pending.generation === this.lifecycleGeneration &&
      !pending.failure &&
      !pending.childStopped
  }

  getLocalAccessToken(): string {
    return this.localAccessToken
  }

  getPetAccessToken(): string {
    return this.petAccessToken
  }

  getUsageWidgetAccessToken(): string {
    return this.usageWidgetAccessToken
  }

  getP2PEndpointToken(): string {
    return this.p2pEndpointToken
  }

  getBrowserBridgeToken(): string {
    return this.browserBridgeToken
  }

  getActiveServerUrl(): string | null {
    return this.server?.url ?? null
  }

  getSystemProxyBridgeUrl(): string | null {
    return this.systemProxyBridgeUrl
  }

  getOwnedProcessIds(): number[] {
    return [this.server?.child, this.startingServer?.child, ...this.adapters]
      .map(child => child?.pid).filter((pid): pid is number => typeof pid === 'number' && pid > 0)
  }

  async getMigrationPreview(): Promise<{ activeTasks: number; externalProcesses: number }> {
    if (this.migrationQuiesced) {
      return { activeTasks: 0, externalProcesses: await countExternalMigrationProcesses([], this.migrationSourceDir!) }
    }
    return await this.requestMigrationControl('preview', 'GET') as { activeTasks: number; externalProcesses: number }
  }

  async validateMigrationStartup(): Promise<void> {
    const result = await this.requestMigrationControl('validate', 'GET')
    if (result.valid !== true) throw new Error('Migrated data failed runtime validation')
  }

  async activateAfterMigrationValidation(): Promise<void> {
    const result = await this.requestMigrationControl('activate', 'POST')
    if (result.activated !== true) throw new Error('Migration runtime activation failed')
    delete this.baseEnv.CC_HAHA_MIGRATION_VALIDATION
    this.sidecarEnvPromise = null
    if (this.server) await this.startAdaptersSidecars(this.server.url, undefined, this.server)
  }

  quiesceForMigration(): Promise<void> {
    if (this.migrationQuiescence) return this.migrationQuiescence
    if (!this.server || this.startingServer || this.startPromise) return Promise.reject(new Error('Server startup must finish before migration'))
    this.migrationActive = true
    this.migrationSourceDir = (this.baseEnv.CLAUDE_CONFIG_DIR ?? path.join(homedir(), '.claude')).normalize('NFC')
    this.migrationQuiescence = this.quiesceForMigrationOnce()
    return this.migrationQuiescence
  }

  private async quiesceForMigrationOnce(): Promise<void> {
    const server = this.server!
    const result = await this.requestMigrationControl('quiesce', 'POST', server.url)
    if (result.quiesced !== true) throw new Error('Server did not confirm safe migration shutdown')
    await Promise.all([...server.adapterChildren].map(child => quiesceAdapterForMigration(child, this.localAccessToken, () => this.inactiveAdapters.has(child))))
    const exited = waitForSidecarExit(server.child, SERVER_SHUTDOWN_TIMEOUT_MS)
    // Clear ownership before termination so exit listeners cannot restart the server.
    this.onServerUnavailable?.()
    ++this.lifecycleGeneration
    this.server = null
    this.adapters = []
    server.adapterChildren.splice(0)
    this.deps.killSidecar(server.child, process.platform === 'win32')
    if (!await exited) throw new Error('Server process did not exit after migration shutdown')
    this.migrationQuiesced = true
    this.stopSystemProxyBridge()
  }

  async resumeAfterMigration(): Promise<void> {
    if (this.migrationActive && this.server) {
      const result = await this.requestMigrationControl('recover', 'POST')
      if (result.quiesced !== true) throw new Error('Source runtime did not confirm safe recovery shutdown')
      await Promise.all([...this.server.adapterChildren].map(child => quiesceAdapterForMigration(child, this.localAccessToken, () => this.inactiveAdapters.has(child))))
    }
    if (this.server || this.startingServer || this.adapters.length > 0) await this.stopAllAndWait()
    this.migrationActive = false
    this.migrationQuiescence = null
    this.migrationQuiesced = false
    this.migrationSourceDir = null
    this.sidecarEnvPromise = null
    this.startupError = null
    this.restartBlockedUntil = 0
    this.restartAfterExit = false
    await this.startServer()
  }

  private async requestMigrationControl(path: string, method: 'GET' | 'POST', url = this.server?.url): Promise<Record<string, unknown>> {
    if (!url) throw new Error('Server is unavailable')
    const response = await this.deps.fetch(`${url}/api/runtime/migration/${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.localAccessToken}` },
      signal: AbortSignal.timeout(60_000),
    })
    const result = await response.json() as Record<string, unknown>
    if (!response.ok) throw new Error(typeof result.error === 'string' ? result.error : 'Migration runtime control failed')
    return result
  }

  restartAdaptersSidecars(target?: 'wechat'): Promise<void> {
    if (this.migrationActive || this.baseEnv.CC_HAHA_MIGRATION_VALIDATION === '1') return Promise.reject(new Error('Data migration is in progress'))
    if (this.adapterRestartPromise) {
      return this.adapterRestartTarget === target ? this.adapterRestartPromise
        : this.adapterRestartPromise.then(() => this.restartAdaptersSidecars(target))
    }
    this.adapterRestartTarget = target
    const operation = this.restartAdaptersSidecarsOnce(target)
    const tracked = operation.finally(() => {
      if (this.adapterRestartPromise === tracked) this.adapterRestartPromise = null
    })
    this.adapterRestartPromise = tracked
    return tracked
  }

  private async restartAdaptersSidecarsOnce(target?: 'wechat'): Promise<void> {
    const serverUrl = await this.getServerUrl()
    const server = this.server
    if (!server || server.url !== serverUrl) return
    if (target === 'wechat') {
      const response = await this.deps.fetch(`${serverUrl}/api/adapters/wechat/runtime/invalidate`, {
        method: 'POST', headers: { Authorization: `Bearer ${this.localAccessToken}` },
        signal: AbortSignal.timeout(5_000),
      })
      if (!response.ok) throw new Error('Unable to reset WeChat connection state')
    }
    const children = server.adapterChildren.filter(child => !target || this.adapterLabels.get(child) === target)
    const exits = children.map(child => waitForSidecarExit(child, 5_000))
    for (const child of children) this.deps.killSidecar(child)
    const results = await Promise.all(exits)
    const stopped = children.filter((_child, index) => results[index])
    this.removeOwnedAdapters(server.adapterChildren, stopped)
    this.removeOwnedAdapters(this.adapters, stopped)
    if (results.some(exited => !exited)) throw new Error('Adapter process has not stopped; retry after it exits')
    await this.startAdaptersSidecars(serverUrl, undefined, server, target)
  }

  stopAll(sync = false) {
    this.onServerUnavailable?.()
    ++this.lifecycleGeneration
    this.restartNotBefore = 0
    const starting = this.startingServer
    if (starting) {
      this.startingServer = null
      this.stopAdaptersForStart(starting, sync)
      if (this.server?.child === starting.child) this.server = null
      starting.fail(new Error('server startup stopped'))
      if (!starting.childStopped) {
        starting.childStopped = true
        this.deps.killSidecar(starting.child, sync)
      }
    }
    this.stopAdaptersSidecars(sync)
    if (this.server) {
      this.deps.killSidecar(this.server.child, sync)
      this.server = null
    }
    this.stopSystemProxyBridge()
  }

  async stopAllAndWait(timeoutMs = SERVER_SHUTDOWN_TIMEOUT_MS): Promise<void> {
    const serverChildren = new Set<SidecarChild>()
    for (const child of this.adapters) serverChildren.add(child)
    if (this.startingServer) serverChildren.add(this.startingServer.child)
    if (this.server) serverChildren.add(this.server.child)
    const exitWaits = new Map(
      [...serverChildren].map(child => [child, waitForSidecarExit(child, timeoutMs)]),
    )

    this.stopAll(process.platform === 'win32')

    const results = await Promise.all(
      [...exitWaits].map(async ([child, exited]) => ({ child, exited: await exited })),
    )
    const stillRunning = results.filter(result => !result.exited).map(result => result.child)
    if (stillRunning.length === 0) return

    for (const child of stillRunning) {
      if (process.platform === 'win32') this.deps.killSidecar(child, true)
      else child.kill('SIGKILL')
    }
    const forced = await Promise.all(
      stillRunning.map(child => waitForSidecarExit(child, SERVER_FORCE_EXIT_TIMEOUT_MS)),
    )
    if (forced.some(exited => !exited)) throw new Error('Runtime processes did not exit')
  }

  private async startServerAfterDelay(generation: number, delayMs: number): Promise<string> {
    if (delayMs > 0) await this.deps.sleep(delayMs)
    this.assertCurrentGeneration(generation)
    return await this.startServerOnce(generation)
  }

  private async startServerOnce(generation: number): Promise<string> {
    // A sidecar from a previous, timed-out attempt is still alive. Probing it
    // again is the whole recovery: the local index rebuild that made it slow is
    // cumulative, so the same process finishes it instead of restarting from
    // zero (#1746).
    const pending = this.hasReusablePendingStart() ? this.startingServer : null
    if (pending) return await this.awaitPendingServer(pending)

    // Prefer the configured fixed port, then the previous run's port, so
    // phone bookmarks / QR codes / reverse proxies survive restarts (#767).
    const port = await this.deps.reserveServerPort(
      SERVER_BIND_HOST,
      this.deps.preferredServerPorts(this.baseEnv),
    )
    const url = `http://${SERVER_CONTROL_HOST}:${port}`
    const logs: string[] = []
    const browserBridgeUrl = this.resolveBrowserBridgeUrl
      ? await this.resolveBrowserBridgeUrl().catch(error => {
          const message = error instanceof Error ? error.message : String(error)
          console.error(`[desktop] failed to start browser use bridge for server sidecar: ${sanitizeHostDiagnostic(message)}`)
          return null
        })
      : null
    const env = this.withServerAccessTokens(await this.resolveSidecarBaseEnv(), browserBridgeUrl)
    this.assertCurrentGeneration(generation)
    const plan = createServerPlan({
      desktopRoot: this.desktopRoot,
      appRoot: this.appRoot,
      port,
      h5DistDir: this.h5DistDir,
      env: this.diagnosticsFile
        ? { ...env, [ELECTRON_DIAGNOSTICS_FILE_ENV]: this.diagnosticsFile }
        : env,
    })

    let startState: ServerStartState
    try {
      const child = this.deps.spawnSidecar(plan)
      startState = createServerStartState({ child, port, url, logs, generation })
      this.startingServer = startState
      this.captureLogs(child, 'claude-server', logs, (code, signal) => {
        this.handleServerExit(child, code, signal, logs)
      }, error => {
        this.handleServerError(child, error, logs)
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.deps.appendHostDiagnostic(this.diagnosticsFile, `[claude-server] [startup-error] ${message}`)
      this.startupError = formatStartupError(message, logs)
      throw new Error(this.startupError)
    }

    return await this.awaitPendingServer(startState)
  }

  /**
   * Wait for an already spawned sidecar to report healthy. A startup timeout is
   * a retryable state, not a reason to kill the process: the child stays owned
   * by `startingServer` so the next `getServerUrl()` re-probes it (#1746).
   */
  private async awaitPendingServer(startState: ServerStartState): Promise<string> {
    const { child, port, url, logs, generation } = startState

    try {
      this.assertCurrentGeneration(generation)
      this.startingServer = startState
      await Promise.race([
        this.deps.waitForServer(SERVER_CONTROL_HOST, port, SERVER_STARTUP_TIMEOUT_MS),
        startState.failurePromise,
      ])
      if (startState.failure) throw startState.failure
      if (this.baseEnv.CC_HAHA_MIGRATION_VALIDATION !== '1') this.deps.writeLastServerPort(port, this.baseEnv)
      this.server = {
        url,
        child,
        adapterChildren: startState.adapterChildren,
        startedAt: this.deps.now(),
      }
      const activeServer = this.server
      this.startupError = null
      this.stopAdaptersSidecars()
      if (this.baseEnv.CC_HAHA_MIGRATION_VALIDATION !== '1') {
        await Promise.race([
          this.startAdaptersSidecars(url, startState, activeServer),
          startState.failurePromise,
        ])
      }
      if (startState.failure) throw startState.failure
      this.startingServer = null
      this.onServerReady?.()
      return url
    } catch (error) {
      if (startState.failure) {
        // The child reported its own failure; it is already gone.
        if (this.startingServer === startState) this.startingServer = null
        throw new Error(this.startupError ?? startState.failure.message)
      }
      if (this.server?.child === child) {
        // Published, but adapter startup failed. Keep the previous contract of
        // tearing down rather than advertising a URL without its adapters.
        this.server = null
        this.stopAdaptersForStart(startState)
        if (!startState.childStopped) {
          startState.childStopped = true
          this.deps.killSidecar(child)
        }
        if (this.startingServer === startState) this.startingServer = null
      } else if (!this.hasReusablePendingStart()) {
        if (this.startingServer === startState) this.startingServer = null
        this.stopAdaptersForStart(startState)
      }
      const message = error instanceof Error ? error.message : String(error)
      this.deps.appendHostDiagnostic(this.diagnosticsFile, `[claude-server] [startup-error] ${message}`)
      this.startupError = formatStartupError(message, logs)
      throw new Error(this.startupError)
    }
  }

  private assertCurrentGeneration(generation: number): void {
    if (generation !== this.lifecycleGeneration) throw new Error('server startup stopped')
  }

  /**
   * Read adapter credentials, or null when they cannot be read.
   *
   * Returning null deliberately falls back to spawning every adapter: a
   * config that cannot be parsed should not silently disable working
   * integrations. The sidecar still refuses to start uncredentialed adapters.
   */
  private readAdapterConfig(): AdapterConfig | null {
    try {
      return loadConfig({ configDir: this.baseEnv.CLAUDE_CONFIG_DIR, strict: true })
    } catch (error) {
      console.error('[desktop] failed to read adapter config; starting all adapters', error)
      return null
    }
  }

  private async startAdaptersSidecars(
    serverUrl: string,
    startState?: ServerStartState,
    activeServer?: ActiveServer,
    target?: 'wechat',
  ): Promise<void> {
    const baseEnv: NodeJS.ProcessEnv = { ...this.withLocalAccessToken(await this.resolveSidecarBaseEnv()), CC_HAHA_MIGRATION_CONTROL: '1' }
    const bridgeUrl = baseEnv.CC_HAHA_SYSTEM_PROXY_URL
    const env = bridgeUrl
      ? withAdapterProxyBridgeEnv(baseEnv, bridgeUrl)
      : baseEnv
    const isCurrentGeneration = () => {
      if (startState?.failure) return false
      if (activeServer && this.server !== activeServer) return false
      return true
    }
    if (!isCurrentGeneration()) return
    const ownedAdapters = startState?.adapterChildren
      ?? activeServer?.adapterChildren
    // Spawning an adapter without credentials costs a process launch and
    // produces a guaranteed exit(1), so ask the same question the sidecar
    // would ask on startup before paying for it.
    const adapterConfig = this.readAdapterConfig()
    for (const [label, flag] of [
      ['feishu', '--feishu'],
      ['telegram', '--telegram'],
      ['wechat', '--wechat'],
      ['dingtalk', '--dingtalk'],
      ['whatsapp', '--whatsapp'],
      ['wecom', '--wecom'],
      ['qq', '--qq'],
      ['slack', '--slack'],
    ] as const) {
      if (target && label !== target) continue
      if (!isCurrentGeneration()) break
      if (adapterConfig && !isAdapterConfigured(adapterConfig, label)) continue
      try {
        const child = this.deps.spawnSidecar(createAdapterPlan({
          desktopRoot: this.desktopRoot,
          appRoot: this.appRoot,
          h5DistDir: this.h5DistDir,
          serverUrl,
          flag,
          env,
        }))
        if (!isCurrentGeneration()) {
          this.deps.killSidecar(child)
          break
        }
        this.captureLogs(child, `claude-adapters:${label}`)
        this.adapterLabels.set(child, label)
        this.adapters.push(child)
        ownedAdapters?.push(child)
      } catch (error) {
        console.error(`[desktop] failed to start ${label} adapter sidecar`, error)
        if (target) throw error
      }
    }
  }

  private stopAdaptersSidecars(sync = false) {
    const children = this.adapters.splice(0)
    this.removeOwnedAdapters(this.server?.adapterChildren, children)
    this.removeOwnedAdapters(this.startingServer?.adapterChildren, children)
    for (const child of children) {
      this.deps.killSidecar(child, sync)
    }
  }

  private withLocalAccessToken(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    return {
      ...env,
      CC_HAHA_LOCAL_ACCESS_TOKEN: this.localAccessToken,
    }
  }

  private withServerAccessTokens(
    env: NodeJS.ProcessEnv,
    browserBridgeUrl?: string | null,
  ): NodeJS.ProcessEnv {
    const next: NodeJS.ProcessEnv = {
      ...this.withLocalAccessToken(env),
      CC_HAHA_PET_ACCESS_TOKEN: this.petAccessToken,
      CC_HAHA_USAGE_WIDGET_ACCESS_TOKEN: this.usageWidgetAccessToken,
      CC_HAHA_P2P_ENDPOINT_TOKEN: this.p2pEndpointToken,
    }
    if (browserBridgeUrl) {
      next.CC_HAHA_BROWSER_BRIDGE_URL = browserBridgeUrl
      next.CC_HAHA_BROWSER_BRIDGE_TOKEN = this.browserBridgeToken
    }
    return next
  }

  private removeOwnedAdapters(owned: SidecarChild[] | undefined, removed: SidecarChild[]) {
    if (!owned?.length || !removed.length) return
    const removedSet = new Set(removed)
    const retained = owned.filter(child => !removedSet.has(child))
    owned.splice(0, owned.length, ...retained)
  }

  private stopAdaptersForStart(startState: ServerStartState, sync = false) {
    this.stopAdapterChildren(startState.adapterChildren, sync)
  }

  private captureLogs(
    child: SidecarChild,
    label: string,
    startupLogs?: string[],
    onExit?: (code: number | null, signal: NodeJS.Signals | null) => void,
    onError?: (error: Error) => void,
  ) {
    let adapterControlBuffer = ''
    child.stdout.on('data', chunk => {
      if (label.startsWith('claude-adapters:')) {
        adapterControlBuffer = (adapterControlBuffer + String(chunk)).slice(-16_384)
        const lines = adapterControlBuffer.split('\n')
        adapterControlBuffer = lines.pop() ?? ''
        for (const entry of lines) {
          try {
            if (JSON.parse(entry)?.type === 'migration_adapter_inactive') this.inactiveAdapters.add(child)
          } catch { /* Platform log output is not a control marker. */ }
        }
      }
      const line = String(chunk).trimEnd()
      if (!line) return
      console.log(`[${label}] ${line}`)
      this.deps.appendHostDiagnostic(this.diagnosticsFile, `[${label}] [stdout] ${line}`)
      if (startupLogs) pushStartupLog(startupLogs, `[stdout] ${line}`)
    })
    child.stderr.on('data', chunk => {
      const line = String(chunk).trimEnd()
      if (!line) return
      console.error(`[${label}] ${line}`)
      this.deps.appendHostDiagnostic(this.diagnosticsFile, `[${label}] [stderr] ${line}`)
      if (startupLogs) pushStartupLog(startupLogs, `[stderr] ${line}`)
    })
    child.on('exit', (code, signal) => {
      const line = `sidecar exited (code=${code}, signal=${signal})`
      console.log(`[${label}] ${line}`)
      this.deps.appendHostDiagnostic(this.diagnosticsFile, `[${label}] [exit] ${line}`)
      if (startupLogs) pushStartupLog(startupLogs, `[exit] ${line}`)
      onExit?.(code, signal)
    })
    child.on('error', error => {
      const message = error instanceof Error ? error.message : String(error)
      const line = `sidecar process error: ${message}`
      console.error(`[${label}] ${sanitizeHostDiagnostic(line)}`)
      this.deps.appendHostDiagnostic(this.diagnosticsFile, `[${label}] [process-error] ${line}`)
      if (startupLogs) pushStartupLog(startupLogs, `[process-error] ${line}`)
      onError?.(error instanceof Error ? error : new Error(message))
    })
  }

  private handleServerExit(
    child: SidecarChild,
    code: number | null,
    signal: NodeJS.Signals | null,
    logs: string[],
  ) {
    this.handleServerFailure(
      child,
      `server sidecar exited after spawn (code=${code}, signal=${signal})`,
      logs,
    )
  }

  private handleServerError(child: SidecarChild, error: Error, logs: string[]) {
    this.handleServerFailure(
      child,
      `server sidecar process error after spawn: ${sanitizeHostDiagnostic(error.message)}`,
      logs,
    )
  }

  private handleServerFailure(child: SidecarChild, message: string, logs: string[]) {
    const active = this.server?.child === child
    const starting = this.startingServer?.child === child
    if (!active && !starting) return
    if (this.migrationActive) {
      if (active) this.server = null
      return
    }
    this.onServerUnavailable?.()
    const failedServer = active ? this.server : null
    if (active) {
      const adapterChildren = this.server!.adapterChildren
      this.server = null
      this.stopAdapterChildren(adapterChildren)
    }
    this.restartAfterExit = true
    this.startupError = formatStartupError(message, logs)
    if (starting) {
      // The process is gone; a later retry must spawn a fresh one instead of
      // re-probing (and then killing) the dead child.
      this.startingServer!.childStopped = true
      this.startingServer!.fail(new Error(message))
    }
    if (failedServer && !starting) {
      const now = this.deps.now()
      if (now - failedServer.startedAt >= AUTOMATIC_RESTART_STABLE_MS) {
        this.automaticRestartAttempts = 0
      }
      if (this.automaticRestartAttempts >= AUTOMATIC_RESTART_LIMIT) {
        this.openAutomaticRestartCircuit(message, logs, now)
        return
      }
      const attempt = ++this.automaticRestartAttempts
      const backoffMs = AUTOMATIC_RESTART_BACKOFF_MS[attempt - 1] ?? 0
      this.restartNotBefore = now + backoffMs
      const restartGeneration = this.lifecycleGeneration
      void this.startServer().catch((error) => {
        if (this.lifecycleGeneration === restartGeneration) {
          // Keep a later renderer recovery request eligible to retry if this
          // immediate restart lost a port-release race or failed transiently.
          this.restartAfterExit = true
        }
        const detail = sanitizeHostDiagnostic(error instanceof Error ? error.message : String(error))
        console.error(`[desktop] failed to restart server sidecar after exit: ${detail}`)
      })
    }
  }

  private openAutomaticRestartCircuit(message: string, logs: string[], now: number) {
    this.restartAfterExit = false
    this.restartNotBefore = 0
    this.restartBlockedUntil = now + AUTOMATIC_RESTART_COOLDOWN_MS
    const circuitMessage = `automatic restart paused after ${AUTOMATIC_RESTART_LIMIT} consecutive crashes; retry in ${AUTOMATIC_RESTART_COOLDOWN_MS / 1_000} seconds`
    this.startupError = formatStartupError(`${message}; ${circuitMessage}`, logs)
    this.deps.appendHostDiagnostic(
      this.diagnosticsFile,
      `[claude-server] [restart-circuit-open] ${circuitMessage}`,
    )
    console.error(`[desktop] ${circuitMessage}`)
  }

  private assertRestartCircuitAllowsStart() {
    if (this.restartBlockedUntil === 0) return
    if (this.deps.now() < this.restartBlockedUntil) {
      throw new Error(this.startupError ?? 'automatic restart paused')
    }
    this.restartBlockedUntil = 0
    this.automaticRestartAttempts = 0
    this.restartAfterExit = true
  }

  private stopAdapterChildren(children: SidecarChild[], sync = false) {
    for (const child of children.splice(0)) {
      const index = this.adapters.indexOf(child)
      if (index >= 0) this.adapters.splice(index, 1)
      this.deps.killSidecar(child, sync)
    }
  }

  private async resolveSidecarBaseEnv(): Promise<NodeJS.ProcessEnv> {
    this.sidecarEnvPromise ??= this.resolveSidecarBaseEnvOnce()
    return await this.sidecarEnvPromise
  }

  private async resolveSidecarBaseEnvOnce(): Promise<NodeJS.ProcessEnv> {
    const baseEnv = { ...clearProxyEnv(this.baseEnv) }
    // Never let adapters or other non-server sidecars inherit bridge credentials.
    delete baseEnv.CC_HAHA_BROWSER_BRIDGE_URL
    delete baseEnv.CC_HAHA_BROWSER_BRIDGE_TOKEN
    if (!this.resolveSystemProxy) return this.applyPowerShellOverride(baseEnv)

    const bridge = this.deps.createSystemProxyBridge(this.resolveSystemProxy,
      this.diagnosticsFile ? createPublicAccessDiagnosticWriter(this.diagnosticsFile, this.deps.appendHostDiagnostic) : undefined)
    this.systemProxyBridge = bridge
    try {
      const bridgeUrl = await bridge.start()
      if (this.systemProxyBridge !== bridge) {
        throw new Error('system proxy bridge startup was stopped')
      }
      this.systemProxyBridgeUrl = bridgeUrl
      return this.applyPowerShellOverride(withSystemProxyBridgeEnv(baseEnv, bridgeUrl))
    } catch (error) {
      if (this.systemProxyBridge === bridge) {
        this.systemProxyBridge = null
        this.systemProxyBridgeUrl = null
        await bridge.stop().catch(() => {})
      }
      const message = error instanceof Error ? error.message : String(error)
      console.error(`[desktop] failed to start system proxy bridge for sidecars: ${sanitizeHostDiagnostic(message)}`)
      return this.applyPowerShellOverride(withSystemProxyErrorEnv(baseEnv, error))
    }
  }

  private stopSystemProxyBridge(): void {
    const bridge = this.systemProxyBridge
    this.systemProxyBridge = null
    this.systemProxyBridgeUrl = null
    this.sidecarEnvPromise = null
    if (bridge) void bridge.stop()
  }

  // On Windows, forward the user's chosen PowerShell to the agent sidecar so its
  // PowerShellTool honors the same shell as the UI terminal (regression from the
  // Tauri build, where this lived in src-tauri/src/lib.rs). Best-effort: never
  // block sidecar startup, and never override an explicitly set env var.
  private applyPowerShellOverride(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    if (process.platform !== 'win32' || env[POWERSHELL_PATH_OVERRIDE_ENV]) return env
    try {
      const shell = resolveDesktopTerminalShell('win32', readDesktopTerminalConfig(env))
      const override = windowsPowerShellOverride(shell, 'win32')
      if (override) return { ...env, [POWERSHELL_PATH_OVERRIDE_ENV]: override }
    } catch {
      // Misconfigured custom shell etc. — fall through to the unmodified env.
    }
    return env
  }
}

async function quiesceAdapterForMigration(child: SidecarChild, token: string, isInactive: () => boolean): Promise<void> {
  if (child.exitCode != null || child.signalCode != null) return
  if (!child.stdin) throw new Error('Adapter has no graceful migration control channel')
  const requestId = randomBytes(16).toString('hex')
  const exited = waitForSidecarExit(child, SERVER_SHUTDOWN_TIMEOUT_MS)
  let buffer = ''
  let remove = () => {}
  let failControl = () => {}
  const acknowledged = isInactive() ? Promise.resolve(true) : new Promise<boolean>(resolve => {
    const finish = (value: boolean) => {
      remove()
      resolve(value)
    }
    // A credential-gated sidecar can close stdin before its inactive marker
    // reaches stdout. Keep waiting for that marker and positive process exit.
    failControl = () => {}
    const onData = (chunk: Buffer) => {
      buffer = (buffer + chunk.toString()).slice(-16_384)
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        try {
          const message = JSON.parse(line)
          if (message.type === 'migration_adapter_inactive') finish(true)
          if (message.requestId === requestId && message.type === 'migration_quiesced') finish(true)
          if (message.requestId === requestId && message.type === 'migration_quiesce_failed') finish(false)
        } catch { /* Ordinary sidecar logs are not control acknowledgements. */ }
      }
    }
    const timer = setTimeout(() => finish(false), SERVER_SHUTDOWN_TIMEOUT_MS)
    remove = () => {
      clearTimeout(timer)
      child.stdout.removeListener('data', onData)
      child.stdin?.removeListener('error', failControl)
    }
    child.stdout.on('data', onData)
    child.stdin!.on('error', failControl)
  })
  try {
    if (!isInactive()) {
      child.stdin.write(JSON.stringify({ type: 'migration_quiesce', requestId, token }) + '\n', error => {
        if (error) failControl()
      })
    }
  } catch {
    failControl()
  }
  const [ack, didExit] = await Promise.all([acknowledged, exited])
  remove()
  if (!ack || !didExit || (child.exitCode != null && child.exitCode !== 0)) throw new Error('Adapter did not confirm a clean migration shutdown')
}

function waitForSidecarExit(child: SidecarChild, timeoutMs: number): Promise<boolean> {
  if (child.exitCode != null || child.signalCode != null) return Promise.resolve(true)

  return new Promise(resolve => {
    let settled = false
    const finish = (exited: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.removeListener('exit', onExit)
      child.removeListener('error', onError)
      resolve(exited)
    }
    const onExit = () => finish(true)
    const onError = () => finish(child.exitCode != null || child.signalCode != null)
    const timer = setTimeout(() => finish(false), timeoutMs)
    child.once('exit', onExit)
    child.once('error', onError)
  })
}
