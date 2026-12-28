import { spawn, type ChildProcess } from 'node:child_process'
import { connect as netConnect } from 'node:net'
import {
  resolveMiniAppUsePaths,
} from './config.js'
import { ensureBridgePluginFile } from './bridgePlugin.js'
import { MiniAppUseError } from './errors.js'
import type {
  MiniAppLauncherState,
  MiniAppUseConfig,
} from './types.js'

const PROBE_INTERVAL_MS = 250
const PROBE_TIMEOUT_MS = 750
const MAX_LOG_LINES = 40
const MAX_LOG_LINE_LENGTH = 500
const STOP_TIMEOUT_MS = 3_000

export interface BuildWmpfDebuggerArgsOptions {
  config: MiniAppUseConfig
  pluginPath: string
  registryPath: string
}

export function buildWmpfDebuggerArgs(
  options: BuildWmpfDebuggerArgsOptions,
): string[] {
  const args = [
    '--cdp-port',
    String(options.config.cdpPort),
    '--plugin',
    options.pluginPath,
    '--cc-haha-bridge-registry',
    options.registryPath,
  ]
  if (options.config.autoDetect) {
    args.push('--auto-detect')
  }
  return args
}

export function describeMiniAppBridgeCommand(
  options: BuildWmpfDebuggerArgsOptions,
): string[] {
  return buildWmpfDebuggerArgs(options)
}

function probeLoopbackPort(port: number): Promise<boolean> {
  return new Promise(resolve => {
    let settled = false
    const socket = netConnect({ host: '127.0.0.1', port })
    const finish = (reachable: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(reachable)
    }
    socket.setTimeout(PROBE_TIMEOUT_MS)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new MiniAppUseError('miniapp_connect_failed', 'Mini program launch aborted'))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new MiniAppUseError('miniapp_connect_failed', 'Mini program launch aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface MiniAppLauncherDependencies {
  env?: NodeJS.ProcessEnv
  spawnProcess?: typeof spawn
  probePort?: (port: number) => Promise<boolean>
}

/**
 * Owns the optional WMPFDebugger sidecar that cc-haha starts itself.
 *
 * cc-haha never ships WMPFDebugger. This launcher only runs a command the user
 * configured, passes the bundled bridge plugin, and waits for the CDP proxy
 * loopback port to accept connections before the service connects.
 */
export class MiniAppDebuggerLauncher {
  private readonly env: NodeJS.ProcessEnv
  private readonly spawnProcess: typeof spawn
  private readonly probePort: (port: number) => Promise<boolean>

  private child: ChildProcess | null = null
  private startPromise: Promise<void> | null = null
  private startId = 0
  private state: MiniAppLauncherState = {
    configured: false,
    running: false,
    status: 'stopped',
    recentLog: [],
    discovered: [],
  }
  private logLines: string[] = []
  private lineBuffer = ''
  private readonly discovered = new Map<string, { id: string; appId?: string }>()

  constructor(dependencies: MiniAppLauncherDependencies = {}) {
    this.env = dependencies.env ?? process.env
    this.spawnProcess = dependencies.spawnProcess ?? spawn
    this.probePort = dependencies.probePort ?? probeLoopbackPort
  }

  getState(): MiniAppLauncherState {
    return {
      ...this.state,
      recentLog: [...this.state.recentLog],
      discovered: [...this.discovered.values()],
    }
  }

  isRunning(): boolean {
    return this.child !== null && this.state.running
  }

  async start(
    config: MiniAppUseConfig,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    if (this.isRunning()) return
    if (this.startPromise) return this.startPromise

    this.startPromise = this.startInternal(config, options.signal)
    try {
      await this.startPromise
    } finally {
      this.startPromise = null
    }
  }

  private async startInternal(
    config: MiniAppUseConfig,
    signal?: AbortSignal,
  ): Promise<void> {
    const startId = ++this.startId
    const command = config.wmpfCommand
    if (!command || command.length === 0) {
      throw new MiniAppUseError(
        'miniapp_launch_failed',
        'WMPFDebugger is not configured. Set "wmpfCommand" in the mini program configuration, or start WMPFDebugger yourself with the cc-haha bridge plugin.',
      )
    }

    const paths = resolveMiniAppUsePaths(config, this.env)
    const plugin = ensureBridgePluginFile({
      pluginPath: config.bridgePluginPath,
      env: this.env,
    })
    const args = buildWmpfDebuggerArgs({
      config,
      pluginPath: plugin.path,
      registryPath: paths.registryPath,
    })

    this.logLines = []
    this.lineBuffer = ''
    this.discovered.clear()
    this.state = {
      configured: true,
      running: false,
      status: 'starting',
      recentLog: [],
      discovered: [],
    }

    let child: ChildProcess
    try {
      child = this.spawnProcess(command[0]!, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
        // Keep the full process environment for PATH/SystemRoot while letting
        // an injected env (tests, embedded callers) override config lookups.
        env: { ...process.env, ...this.env },
      })
    } catch (error) {
      this.state = {
        ...this.state,
        status: 'failed',
        error: (error as Error).message,
      }
      throw new MiniAppUseError(
        'miniapp_launch_failed',
        `Cannot start WMPFDebugger: ${(error as Error).message}`,
        { cause: error },
      )
    }

    this.child = child
    this.state = {
      ...this.state,
      pid: child.pid,
    }

    let exitInfo: { value: { code: number | null; signal: NodeJS.Signals | null } | null } = {
      value: null,
    }
    let spawnError: { value: Error | null } = { value: null }
    const exited = new Promise<void>(resolve => {
      child.once('exit', (code, exitSignal) => {
        exitInfo.value = { code, signal: exitSignal }
        if (this.child === child) {
          this.child = null
          this.state = {
            ...this.state,
            running: false,
            status: code === 0 || exitSignal === 'SIGTERM' ? 'exited' : 'failed',
            ...(code !== 0 && exitSignal !== 'SIGTERM'
              ? { error: this.tailLog() }
              : {}),
          }
          this.discovered.clear()
        }
        resolve()
      })
    })

    child.once('error', error => {
      spawnError.value = error
      this.state = {
        ...this.state,
        running: false,
        status: 'failed',
        error: error.message,
      }
      if (this.child === child) {
        this.child = null
      }
    })

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk: string) => {
      this.consumeLog(chunk)
    })

    const deadline = Date.now() + config.startupTimeoutMs
    let reachable = false
    while (Date.now() < deadline) {
      if (spawnError.value) {
        await this.stop()
        throw new MiniAppUseError(
          'miniapp_launch_failed',
          `Cannot start WMPFDebugger: ${spawnError.value.message}`,
          { cause: spawnError.value },
        )
      }
      if (signal?.aborted) {
        await this.stop()
        throw new MiniAppUseError('miniapp_launch_failed', 'Mini program launch aborted')
      }
      if (exitInfo.value) break
      if (await this.probePort(config.cdpPort)) {
        reachable = true
        break
      }
      await sleep(PROBE_INTERVAL_MS, signal)
    }

    if (startId !== this.startId) {
      throw new MiniAppUseError(
        'miniapp_launch_failed',
        'WMPFDebugger was stopped before its CDP proxy became ready.',
      )
    }
    if (!reachable) {
      const detail = this.tailLog()
      const failure = spawnError.value
      const exitedBeforeReady = exitInfo.value !== null
      await this.stop()
      throw new MiniAppUseError(
        'miniapp_launch_failed',
        failure
          ? `Cannot start WMPFDebugger: ${failure.message}`
          : exitedBeforeReady
            ? `WMPFDebugger exited before its CDP proxy became ready${detail ? `:\n${detail}` : '.'}`
            : `Timed out after ${config.startupTimeoutMs}ms waiting for WMPFDebugger on 127.0.0.1:${config.cdpPort}${detail ? `:\n${detail}` : '.'}`,
      )
    }

    this.state = {
      ...this.state,
      configured: true,
      running: true,
      status: 'running',
      pid: child.pid,
      error: undefined,
    }
  }

  async stop(): Promise<void> {
    this.startId += 1
    const child = this.child
    this.child = null
    this.discovered.clear()
    this.logLines = []
    this.lineBuffer = ''
    this.state = {
      configured: this.state.configured,
      running: false,
      status: 'stopped',
      recentLog: [],
      discovered: [],
    }
    if (!child) return

    const exited = new Promise<void>(resolve => {
      child.once('exit', () => resolve())
      child.once('close', () => resolve())
    })
    try {
      child.kill('SIGTERM')
    } catch {
      return
    }
    await Promise.race([
      exited,
      new Promise<void>(resolve => setTimeout(resolve, STOP_TIMEOUT_MS)),
    ])
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL')
      } catch {
        // Already gone
      }
    }
  }

  private consumeLog(chunk: string): void {
    this.lineBuffer += chunk
    const lines = this.lineBuffer.split(/\r?\n/)
    this.lineBuffer = lines.pop() ?? ''
    for (const line of lines) {
      this.recordLine(line)
    }
    if (this.lineBuffer.length > MAX_LOG_LINE_LENGTH) {
      this.recordLine(this.lineBuffer)
      this.lineBuffer = ''
    }
  }

  private recordLine(rawLine: string): void {
    const line = rawLine.trim()
    if (!line) return
    const capped = line.slice(0, MAX_LOG_LINE_LENGTH)
    this.logLines.push(capped)
    if (this.logLines.length > MAX_LOG_LINES) {
      this.logLines.splice(0, this.logLines.length - MAX_LOG_LINES)
    }
    this.state = {
      ...this.state,
      recentLog: [...this.logLines],
    }
    this.parseMiniAppLine(capped)
  }

  private parseMiniAppLine(line: string): void {
    const match = /^\[miniapp\] #(\d+)(?:\s+(wx[0-9a-zA-Z]{4,40}))?\s+(connected|disconnected)$/.exec(
      line,
    )
    if (!match) return
    const id = match[1]!
    const appId = match[2]
    if (match[3] === 'disconnected') {
      this.discovered.delete(id)
    } else {
      this.discovered.set(id, {
        id,
        ...(appId ? { appId } : {}),
      })
    }
    this.state = {
      ...this.state,
      discovered: [...this.discovered.values()],
    }
  }

  private tailLog(): string {
    return this.logLines.slice(-8).join('\n')
  }
}