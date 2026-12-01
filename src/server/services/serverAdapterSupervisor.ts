import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { STANDALONE_ADAPTER_NAMES } from './standaloneAdaptersWorker.js'
import { setManagedAdaptersActive } from './serverRuntimeMode.js'

const DEFAULT_MAX_CONSECUTIVE_CRASHES = 5
const DEFAULT_RESTART_BACKOFF_BASE_MS = 2_000
const DEFAULT_RESTART_BACKOFF_MAX_MS = 60_000
const DEFAULT_STABLE_RUNTIME_RESET_MS = 60_000

type ManagedAdapterState = {
  serverPort: number
  localAccessToken: string
  children: Map<string, ChildProcess>
  intentionalStops: WeakSet<ChildProcess>
  crashCounts: Map<string, number>
  restartTimers: Map<string, ReturnType<typeof setTimeout>>
  spawnFn: typeof spawn
  maxConsecutiveCrashes: number
  restartBackoffBaseMs: number
  restartBackoffMaxMs: number
  stableRuntimeResetMs: number
}

let activeState: ManagedAdapterState | null = null
let restartChain: Promise<void> = Promise.resolve()

function resolveWorkerInvocation(flag: string): { command: string; args: string[] } {
  const currentFile = fileURLToPath(import.meta.url)
  const workerPath = path.join(path.dirname(currentFile), 'standaloneAdaptersWorker.ts')
  if (existsSync(workerPath)) {
    return {
      command: process.execPath,
      args: ['--no-env-file', workerPath, flag],
    }
  }
  // Compiled sidecar / standalone binary fallback (`claude-sidecar` or `claude-haha`)
  return {
    command: process.execPath,
    args: ['cli', '--server-adapters-worker', flag],
  }
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true)
  }
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      cleanup()
      resolve(false)
    }, timeoutMs)
    const onExit = () => {
      cleanup()
      resolve(true)
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.off('exit', onExit)
    }
    child.once('exit', onExit)
  })
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill('SIGTERM')
  } catch {
    return
  }
  const exited = await waitForExit(child, 5_000)
  if (!exited) {
    try {
      child.kill('SIGKILL')
    } catch {
      // Ignore already exited child.
    }
    await waitForExit(child, 500)
  }
}

function clearRestartTimer(state: ManagedAdapterState, name: string): void {
  const timer = state.restartTimers.get(name)
  if (timer) {
    clearTimeout(timer)
    state.restartTimers.delete(name)
  }
}

function spawnAdapterChild(name: string, state: ManagedAdapterState): void {
  clearRestartTimer(state, name)
  const flag = `--${name}`
  const invocation = resolveWorkerInvocation(flag)
  const wsServerUrl = `ws://127.0.0.1:${state.serverPort}`
  const spawnedAt = Date.now()
  const child = state.spawnFn(invocation.command, invocation.args, {
    env: {
      ...process.env,
      SERVER_URL: wsServerUrl,
      CC_HAHA_LOCAL_ACCESS_TOKEN: state.localAccessToken,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  state.children.set(name, child)

  child.stdout?.on('data', (chunk: Buffer) => {
    const text = String(chunk).trimEnd()
    if (text) console.log(`[adapters:${name}] ${text}`)
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = String(chunk).trimEnd()
    if (text) console.error(`[adapters:${name}] ${text}`)
  })
  child.once('exit', (code, signal) => {
    if (state.children.get(name) === child) {
      state.children.delete(name)
    }
    // Skip auto-restart when supervisor stopped, child was intentionally
    // stopped/restarted, or exited cleanly with code 0 (unconfigured adapter).
    if (activeState !== state || state.intentionalStops.has(child)) {
      return
    }
    if (code === 0 && signal === null) {
      state.crashCounts.delete(name)
      return
    }
    const uptimeMs = Date.now() - spawnedAt
    const previousCrashes = uptimeMs >= state.stableRuntimeResetMs ? 0 : (state.crashCounts.get(name) ?? 0)
    const nextCrashes = previousCrashes + 1
    state.crashCounts.set(name, nextCrashes)
    if (nextCrashes > state.maxConsecutiveCrashes) {
      console.error(
        `[adapters:${name}] crashed ${nextCrashes} times consecutively (code=${code}, signal=${signal}); halting auto-restart until manual restart.`,
      )
      return
    }
    const delayMs = Math.min(
      state.restartBackoffMaxMs,
      state.restartBackoffBaseMs * (2 ** (nextCrashes - 1)),
    )
    console.warn(
      `[adapters:${name}] exited unexpectedly (code=${code}, signal=${signal}); restarting in ${delayMs}ms (attempt ${nextCrashes}/${state.maxConsecutiveCrashes})`,
    )
    const timer = setTimeout(() => {
      state.restartTimers.delete(name)
      if (activeState !== state) return
      spawnAdapterChild(name, state)
    }, delayMs)
    timer.unref?.()
    state.restartTimers.set(name, timer)
  })
  child.once('error', (error) => {
    console.error(`[adapters:${name}] process error:`, error.message)
  })
}

export function startManagedAdapters(options: {
  serverPort: number
  localAccessToken: string
  adapterNames?: readonly string[]
  spawnFn?: typeof spawn
  maxConsecutiveCrashes?: number
  restartBackoffBaseMs?: number
  restartBackoffMaxMs?: number
  stableRuntimeResetMs?: number
}): void {
  if (activeState) return
  const state: ManagedAdapterState = {
    serverPort: options.serverPort,
    localAccessToken: options.localAccessToken,
    children: new Map(),
    intentionalStops: new WeakSet(),
    crashCounts: new Map(),
    restartTimers: new Map(),
    spawnFn: options.spawnFn ?? spawn,
    maxConsecutiveCrashes: options.maxConsecutiveCrashes ?? DEFAULT_MAX_CONSECUTIVE_CRASHES,
    restartBackoffBaseMs: options.restartBackoffBaseMs ?? DEFAULT_RESTART_BACKOFF_BASE_MS,
    restartBackoffMaxMs: options.restartBackoffMaxMs ?? DEFAULT_RESTART_BACKOFF_MAX_MS,
    stableRuntimeResetMs: options.stableRuntimeResetMs ?? DEFAULT_STABLE_RUNTIME_RESET_MS,
  }
  activeState = state
  setManagedAdaptersActive(true)
  for (const name of options.adapterNames ?? STANDALONE_ADAPTER_NAMES) {
    spawnAdapterChild(name, state)
  }
}

export async function restartManagedAdapters(target?: 'wechat'): Promise<boolean> {
  const state = activeState
  if (!state) {
    // Desktop Host Mode: Electron Main owns the adapter sidecars and exposes an
    // authenticated loopback bridge (`CC_HAHA_BROWSER_BRIDGE_URL`) to the server.
    const bridgeUrl = process.env.CC_HAHA_BROWSER_BRIDGE_URL?.trim()
    const bridgeToken = process.env.CC_HAHA_BROWSER_BRIDGE_TOKEN?.trim()
    if (bridgeUrl && bridgeToken) {
      try {
        const res = await fetch(`${bridgeUrl.replace(/\/+$/, '')}/host/adapters/restart`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${bridgeToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(target ? { target } : {}),
          signal: AbortSignal.timeout(15_000),
        })
        return res.ok
      } catch {
        return false
      }
    }
    return false
  }
  const run = restartChain.catch(() => undefined).then(async () => {
    if (activeState !== state) return
    const names = target ? [target] : [...STANDALONE_ADAPTER_NAMES]
    const toStop: ChildProcess[] = []
    for (const name of names) {
      clearRestartTimer(state, name)
      state.crashCounts.delete(name)
      const child = state.children.get(name)
      if (child) {
        state.intentionalStops.add(child)
        toStop.push(child)
      }
      state.children.delete(name)
    }
    await Promise.all(toStop.map((child) => stopChild(child)))
    if (activeState !== state) return
    for (const name of names) {
      spawnAdapterChild(name, state)
    }
  })
  restartChain = run
  await run
  return true
}

export async function stopManagedAdapters(): Promise<void> {
  const state = activeState
  if (!state) return
  activeState = null
  setManagedAdaptersActive(false)
  for (const timer of state.restartTimers.values()) {
    clearTimeout(timer)
  }
  state.restartTimers.clear()
  const children = [...state.children.values()]
  for (const child of children) {
    state.intentionalStops.add(child)
  }
  state.children.clear()
  await Promise.all(children.map((child) => stopChild(child)))
}
