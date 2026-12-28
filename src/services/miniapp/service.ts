import { existsSync } from 'node:fs'
import { BrowserUseEngine, DirectCdpWebSocketTransport } from '../browserUse/index.js'
import type {
  BrowserInspectResult,
  BrowserSnapshotResult,
  CdpTransport,
} from '../browserUse/types.js'
import { detectSensitiveActionGuardrail } from '../browserUse/engine.js'
import { registerCleanup } from '../../utils/cleanupRegistry.js'
import {
  getDefaultMiniAppBridgePluginPath,
  loadMiniAppUseConfig,
  resolveMiniAppUsePaths,
  saveMiniAppUseConfig,
} from './config.js'
import { MiniAppUseError } from './errors.js'
import { ensureBridgePluginFile } from './bridgePlugin.js'
import { MiniAppDebuggerLauncher } from './launcher.js'
import { readMiniAppRegistry } from './registry.js'
import {
  MINIAPP_APP_ID_PATTERN,
  type MiniAppActOptions,
  type MiniAppActOutcome,
  type MiniAppConnectionInfo,
  type MiniAppInspectOptions,
  type MiniAppKey,
  type MiniAppRegistryEntry,
  type MiniAppSnapshotOptions,
  type MiniAppTargetInfo,
  type MiniAppTransportFactory,
  type MiniAppUseConfig,
  type MiniAppUseStatus,
} from './types.js'
import { resolveMiniAppTransportUrl } from './url.js'

const CLEANUP_TIMEOUT_MS = 5_000

interface MiniAppConnectionRecord {
  key: MiniAppKey
  appId?: string
  title: string
  url: string
  connectedAt: number
  transport: CdpTransport
  engine: BrowserUseEngine
  removeDisconnectListener?: () => void
}

export interface MiniAppSnapshotOutcome {
  key: MiniAppKey
  appId?: string
  title: string
  url: string
  snapshot: BrowserSnapshotResult
}

export interface MiniAppInspectOutcome {
  key: MiniAppKey
  appId?: string
  title: string
  url: string
  inspection: BrowserInspectResult
}

export interface MiniAppUseServiceOptions {
  env?: NodeJS.ProcessEnv
  launcher?: MiniAppDebuggerLauncher
  transportFactory?: MiniAppTransportFactory
}

let transportFactoryForTests: MiniAppTransportFactory | null = null

export function setMiniAppTransportFactoryForTests(
  factory: MiniAppTransportFactory | null,
): void {
  transportFactoryForTests = factory
}

async function createDefaultTransport(options: {
  wsUrl: string
  connectTimeoutMs: number
  signal?: AbortSignal
}): Promise<CdpTransport> {
  const transport = new DirectCdpWebSocketTransport({
    wsUrl: options.wsUrl,
    // Reuse the Chrome/frame engine: WMPF exposes the page renderer as a
    // standard CDP session, so the same snapshot/act pipeline applies. The
    // in-page cursor overlay stays disabled for mini programs.
    kind: 'chrome',
    connectTimeoutMs: options.connectTimeoutMs,
  })
  await transport.connect(options.signal)
  return transport
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

function setupHint(status: MiniAppUseStatus): string {
  const plugin = status.paths.bridgePluginPath
  const registry = status.paths.registryPath
  const port = status.config.cdpPort
  if (status.launcher.running || status.launcher.status === 'starting') {
    return [
      `WMPFDebugger is starting or running on 127.0.0.1:${port}, but no mini program is registered yet:`,
      '1. Open the mini program in WeChat for Windows or macOS.',
      '2. If it is already open, check the WMPFDebugger console for injection errors or a WeChat version mismatch.',
      'Read docs/desktop/miniapp-use.md for troubleshooting.',
    ].join('\n')
  }
  return [
    'WeChat mini program automation needs WMPFDebugger running on this machine:',
    `1. Open the mini program in WeChat for Windows or macOS.`,
    `2. Start WMPFDebugger and load the cc-haha bridge plugin:`,
    `   wmpfdebugger --cdp-port ${port} --plugin "${plugin}" --cc-haha-bridge-registry "${registry}"`,
    '3. Or set "wmpfCommand" and "autoStart: true" in the mini program configuration so cc-haha starts it.',
    'Read docs/desktop/miniapp-use.md for the full setup.',
  ].join('\n')
}

export class MiniAppUseService {
  private readonly env: NodeJS.ProcessEnv
  private readonly launcher: MiniAppDebuggerLauncher
  private readonly transportFactoryOverride?: MiniAppTransportFactory
  private readonly connections = new Map<MiniAppKey, MiniAppConnectionRecord>()
  private cleanupRegistered = false

  constructor(options: MiniAppUseServiceOptions = {}) {
    this.env = options.env ?? process.env
    this.launcher =
      options.launcher ?? new MiniAppDebuggerLauncher({ env: this.env })
    this.transportFactoryOverride = options.transportFactory
  }

  getConfig(): MiniAppUseConfig {
    return loadMiniAppUseConfig({ env: this.env })
  }

  updateConfig(patch: Partial<MiniAppUseConfig>): MiniAppUseConfig {
    const previous = this.getConfig()
    const next = saveMiniAppUseConfig(patch, { env: this.env })
    const portChanged = previous.cdpPort !== next.cdpPort
    const commandChanged =
      JSON.stringify(previous.wmpfCommand ?? []) !==
        JSON.stringify(next.wmpfCommand ?? []) ||
      previous.autoStart !== next.autoStart ||
      previous.autoDetect !== next.autoDetect
    if (portChanged || previous.enabled !== next.enabled) {
      this.disconnectAll()
    }
    if (commandChanged || !next.enabled) {
      void this.launcher.stop()
    }
    if (next.enabled) {
      try {
        ensureBridgePluginFile({
          pluginPath: next.bridgePluginPath,
          env: this.env,
        })
      } catch {
        // A missing custom plugin path is reported by status, connect, and launch.
      }
    }
    return next
  }

  async getStatus(): Promise<MiniAppUseStatus> {
    const config = this.getConfig()
    const paths = resolveMiniAppUsePaths(config, this.env)
    if (config.enabled) {
      try {
        ensureBridgePluginFile({
          pluginPath: config.bridgePluginPath,
          env: this.env,
        })
      } catch {
        // A missing custom plugin path is reported by connect/launch instead.
      }
    }
    const registry = readMiniAppRegistry(paths.registryPath)
    const launcher = this.launcher.getState()
    const connections = [...this.connections.values()].map(record => ({
      key: record.key,
      ...(record.appId ? { appId: record.appId } : {}),
      title: record.title,
      url: record.url,
      connectedAt: record.connectedAt,
    }))

    const miniapps = this.buildMiniAppsList(
      registry,
      launcher,
      connections,
    )
    const status: MiniAppUseStatus = {
      enabled: config.enabled,
      config,
      paths: {
        ...paths,
        bridgePluginExists: existsSync(paths.bridgePluginPath),
      },
      registry,
      launcher,
      connections,
      miniapps,
    }
    if (miniapps.length === 0) status.setupHint = setupHint(status)
    return status
  }

  async listMiniApps(): Promise<MiniAppTargetInfo[]> {
    return (await this.getStatus()).miniapps
  }

  /**
   * Starts the configured WMPFDebugger sidecar if autoStart is on. Status
   * requests stay read-only; tools call this before looking for miniapps.
   */
  async startDebugger(signal?: AbortSignal): Promise<MiniAppUseStatus> {
    const config = this.getConfig()
    this.assertEnabled(config)
    let status = await this.getStatus()
    if (status.launcher.running) return status
    if (!config.autoStart) return status
    await this.ensureLauncher(config, status, signal)
    status = await this.waitForMiniApps(config, signal, 3_000)
    return status
  }

  private async waitForMiniApps(
    config: MiniAppUseConfig,
    signal?: AbortSignal,
    timeoutMs = Math.min(config.startupTimeoutMs, 15_000),
  ): Promise<MiniAppUseStatus> {
    const deadline = Date.now() + timeoutMs
    let status = await this.getStatus()
    while (status.miniapps.length === 0 && Date.now() < deadline) {
      if (signal?.aborted) break
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }, 250)
        const onAbort = () => {
          clearTimeout(timer)
          resolve()
        }
        signal?.addEventListener('abort', onAbort, { once: true })
      })
      status = await this.getStatus()
    }
    return status
  }

  private buildMiniAppsList(
    registry: ReturnType<typeof readMiniAppRegistry>,
    launcher: ReturnType<MiniAppDebuggerLauncher['getState']>,
    connections: MiniAppConnectionInfo[],
  ): MiniAppTargetInfo[] {
    const live = new Map<MiniAppKey, MiniAppConnectionInfo>()
    for (const connection of connections) {
      live.set(connection.key, connection)
    }

    const registryEntries =
      registry.available && !registry.stale ? registry.miniapps : []
    const logEntries: MiniAppRegistryEntry[] =
      launcher.running || launcher.status === 'starting'
        ? launcher.discovered.map(item => ({
            key: item.appId ?? item.id,
            id: item.id,
            ...(item.appId ? { appId: item.appId } : {}),
            title: '',
            url: '',
          }))
        : []

    const result = new Map<MiniAppKey, MiniAppTargetInfo>()
    for (const entry of registryEntries) {
      result.set(entry.key, {
        key: entry.key,
        ...(entry.appId ? { appId: entry.appId } : {}),
        title: entry.title,
        url: entry.url,
        connected: live.has(entry.key),
        source: live.has(entry.key) ? 'live' : 'registry',
      })
    }
    for (const entry of logEntries) {
      if (!result.has(entry.key)) {
        result.set(entry.key, {
          key: entry.key,
          ...(entry.appId ? { appId: entry.appId } : {}),
          title: entry.title,
          url: entry.url,
          connected: live.has(entry.key),
          source: live.has(entry.key) ? 'live' : 'log',
        })
      }
    }
    for (const connection of connections) {
      const existing = result.get(connection.key)
      result.set(connection.key, {
        key: connection.key,
        ...(connection.appId ? { appId: connection.appId } : {}),
        title: connection.title || existing?.title || '',
        url: connection.url || existing?.url || '',
        connected: true,
        source: 'live',
      })
    }
    return [...result.values()].sort((a, b) => {
      if (a.connected !== b.connected) return a.connected ? -1 : 1
      return a.key.localeCompare(b.key)
    })
  }

  private assertEnabled(config: MiniAppUseConfig): void {
    if (!config.enabled) {
      throw new MiniAppUseError(
        'miniapp_disabled',
        'WeChat mini program automation is disabled. Enable "WeChat Mini Program Use" in cc-haha settings, or set enabled=true in ~/.claude/cc-haha/miniapp-use-config.json.',
      )
    }
  }

  private resolveKnownEntry(
    key: MiniAppKey,
    status: MiniAppUseStatus,
  ): MiniAppRegistryEntry | undefined {
    const registryEntries =
      status.registry.available && !status.registry.stale
        ? status.registry.miniapps
        : []
    return (
      registryEntries.find(entry => entry.key === key) ??
      status.launcher.discovered
        .map(item => ({
          key: item.appId ?? item.id,
          id: item.id,
          ...(item.appId ? { appId: item.appId } : {}),
          title: '',
          url: '',
        }))
        .find(entry => entry.key === key) ??
      (key === status.config.defaultAppId
        ? { key, appId: key, title: '', url: '' }
        : undefined)
    )
  }

  async resolveMiniAppKey(
    requested?: string,
    signal?: AbortSignal,
  ): Promise<{
    key: MiniAppKey
    config: MiniAppUseConfig
    status: MiniAppUseStatus
  }> {
    const config = this.getConfig()
    this.assertEnabled(config)
    let status = await this.getStatus()
    const requestedKey = requested?.trim()

    if (requestedKey) {
      const direct = status.miniapps.find(
        target => target.key === requestedKey || target.appId === requestedKey,
      )
      const key = direct?.key ?? requestedKey
      this.ensureCleanup()
      return { key, config, status }
    }

    const defaultAppId = config.defaultAppId
    if (defaultAppId) {
      const key =
        status.connections.find(connection => connection.appId === defaultAppId)
          ?.key ?? defaultAppId
      this.ensureCleanup()
      return { key, config, status }
    }

    if (status.connections.length === 1) {
      this.ensureCleanup()
      return { key: status.connections[0]!.key, config, status }
    }

    if (status.miniapps.length === 0 && config.autoStart) {
      await this.ensureLauncher(config, status, signal)
      status = await this.waitForMiniApps(config, signal)
    }

    const candidates = status.miniapps
    if (candidates.length === 1) {
      this.ensureCleanup()
      return { key: candidates[0]!.key, config, status }
    }

    const listing = status.miniapps
      .map(target => `- ${target.key}${target.title ? ` (${target.title})` : ''}`)
      .join('\n')
    throw new MiniAppUseError(
      candidates.length === 0 ? 'miniapp_not_connected' : 'miniapp_not_found',
      [
        candidates.length === 0
          ? 'No WeChat mini program is connected.'
          : 'Several mini programs are connected; pass appId to choose one.',
        listing ? `Connected mini programs:\n${listing}` : '',
        setupHint(status),
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
  }

  private async ensureLauncher(config: MiniAppUseConfig, status: MiniAppUseStatus, signal?: AbortSignal): Promise<void> {
    if (this.launcher.isRunning()) return
    if (!config.autoStart) return
    if (!config.wmpfCommand) {
      throw new MiniAppUseError(
        'miniapp_launch_failed',
        [
          'autoStart is enabled but no WMPFDebugger command is configured.',
          setupHint(status),
        ].join('\n\n'),
      )
    }
    this.ensureCleanup()
    await this.launcher.start(config, { signal })
  }

  private async ensureConnection(
    key: MiniAppKey,
    config: MiniAppUseConfig,
    status: MiniAppUseStatus,
    signal?: AbortSignal,
  ): Promise<MiniAppConnectionRecord> {
    const existing = this.connections.get(key)
    if (existing && existing.transport.isConnected()) {
      return existing
    }
    if (existing) {
      this.dropConnection(key)
    }

    await this.ensureLauncher(config, status, signal)
    this.ensureCleanup()

    const freshStatus = await this.getStatus()
    const entry = this.resolveKnownEntry(key, freshStatus)
    const appId =
      entry?.appId ?? (MINIAPP_APP_ID_PATTERN.test(key) ? key : undefined)
    let transport: CdpTransport
    try {
      const factory = this.transportFactoryOverride ?? transportFactoryForTests
      transport = factory
        ? await factory({
            wsUrl: resolveMiniAppTransportUrl(key, config.cdpPort),
            connectTimeoutMs: config.connectTimeoutMs,
            signal,
          })
        : await createDefaultTransport({
            wsUrl: resolveMiniAppTransportUrl(key, config.cdpPort),
            connectTimeoutMs: config.connectTimeoutMs,
            signal,
          })
    } catch (error) {
      if (signal?.aborted) throw error
      throw new MiniAppUseError(
        'miniapp_connect_failed',
        [
          `Cannot connect to WeChat mini program "${key}" through WMPFDebugger on 127.0.0.1:${config.cdpPort}: ${(error as Error).message}`,
          setupHint(status),
        ].join('\n\n'),
        { cause: error },
      )
    }

    if (!transport.isConnected()) {
      await transport.close().catch(() => {})
      throw new MiniAppUseError(
        'miniapp_connect_failed',
        `WMPFDebugger did not keep the CDP session for "${key}" open.\n\n${setupHint(status)}`,
      )
    }

    const engine = new BrowserUseEngine({
      transport,
      defaultTabId: key,
      noInPageOverlay: true,
    })
    const url = entry?.url ?? ''
    const title = entry?.title ?? ''
    engine.registerTab({
      tabId: key,
      target: 'chrome',
      url,
      title,
      active: true,
    })

    const record: MiniAppConnectionRecord = {
      key,
      ...(appId ? { appId } : {}),
      title,
      url,
      connectedAt: Date.now(),
      transport,
      engine,
    }
    const offDisconnect = transport.onDisconnect?.(() => {
      if (this.connections.get(key) !== record) return
      this.dropConnection(key)
    })
    if (offDisconnect) {
      record.removeDisconnectListener = offDisconnect
    }
    this.connections.set(key, record)
    return record
  }

  async snapshot(options: MiniAppSnapshotOptions = {}): Promise<MiniAppSnapshotOutcome> {
    const { key, config, status } = await this.resolveMiniAppKey(
      options.appId,
      options.signal,
    )
    const record = await this.ensureConnection(key, config, status, options.signal)
    const snapshot = await record.engine.snapshot({
      tabId: key,
      diff: options.diff,
      screenshot: options.screenshot,
      screenshotFormat: options.screenshotFormat,
      includeNonInteractive: options.includeNonInteractive,
      maxNodes: options.maxNodes,
      signal: options.signal,
    })
    if (snapshot.title) record.title = snapshot.title
    if (snapshot.url) record.url = snapshot.url
    return {
      key,
      ...(record.appId ? { appId: record.appId } : {}),
      title: record.title,
      url: record.url,
      snapshot,
    }
  }

  async act(options: MiniAppActOptions): Promise<MiniAppActOutcome> {
    const { key, config, status } = await this.resolveMiniAppKey(
      options.appId,
      options.signal,
    )
    const record = await this.ensureConnection(key, config, status, options.signal)

    if (!options.confirmSensitive) {
      for (const [index, step] of options.steps.entries()) {
        const refEntry = step.ref
          ? record.engine.refStore.getRef(key, step.ref)
          : undefined
        const guardrail = detectSensitiveActionGuardrail(
          step,
          refEntry,
          record.url,
          record.title,
        )
        if (!guardrail) continue
        return {
          blocked: true,
          code: 'sensitive_action_requires_confirmation',
          key,
          ...(record.appId ? { appId: record.appId } : {}),
          message: `${guardrail.message} Ask the user to confirm in the chat (they can also act directly in WeChat), then retry the same step with confirmSensitive=true.`,
          stepIndex: index,
          stepAction: step.action,
          ...(step.label ? { stepLabel: truncate(step.label, 200) } : {}),
        }
      }
    }

    const result = await record.engine.act({
      tabId: key,
      steps: options.steps,
      stopOnNavigation: options.stopOnNavigation ?? true,
      autoTakeoverOnSensitive: false,
      signal: options.signal,
    })
    if (result.title) record.title = result.title
    if (result.url) record.url = result.url
    return {
      ...result,
      key,
      ...(record.appId ? { appId: record.appId } : {}),
    }
  }

  async inspect(options: MiniAppInspectOptions): Promise<MiniAppInspectOutcome> {
    const { key, config, status } = await this.resolveMiniAppKey(
      options.appId,
      options.signal,
    )
    const record = await this.ensureConnection(key, config, status, options.signal)
    const inspection = await record.engine.inspect({
      tabId: key,
      kind: options.kind,
      selector: options.selector,
      expression: options.expression,
      limit: options.limit,
      maxChars: options.maxChars,
      signal: options.signal,
    })
    return {
      key,
      ...(record.appId ? { appId: record.appId } : {}),
      title: record.title,
      url: record.url,
      inspection,
    }
  }

  disconnect(key: MiniAppKey): boolean {
    return this.dropConnection(key)
  }

  disconnectAll(): void {
    for (const key of [...this.connections.keys()]) {
      this.dropConnection(key)
    }
  }

  private dropConnection(key: MiniAppKey): boolean {
    const record = this.connections.get(key)
    if (!record) return false
    this.connections.delete(key)
    record.removeDisconnectListener?.()
    record.engine.dispose()
    void record.transport.close().catch(() => {})
    return true
  }

  private ensureCleanup(): void {
    if (this.cleanupRegistered) return
    this.cleanupRegistered = true
    registerCleanup(
      async () => {
        this.disconnectAll()
        await this.launcher.stop()
      },
      { timeoutMs: CLEANUP_TIMEOUT_MS },
    )
  }

  async dispose(): Promise<void> {
    this.disconnectAll()
    await this.launcher.stop()
  }
}

let singleton: MiniAppUseService | null = null

export function getMiniAppUseService(): MiniAppUseService {
  if (!singleton) {
    singleton = new MiniAppUseService()
  }
  return singleton
}

export function setMiniAppUseServiceForTests(
  service: MiniAppUseService | null,
): void {
  singleton = service
}

export async function resetMiniAppUseServiceForTests(): Promise<void> {
  if (!singleton) return
  const service = singleton
  singleton = null
  await service.dispose()
}

export {
  getDefaultMiniAppBridgePluginPath,
  setupHint,
  type MiniAppActOutcome,
}