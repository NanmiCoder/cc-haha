import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { STANDALONE_ADAPTER_NAMES } from './standaloneAdaptersWorker.js'
import { setManagedAdaptersActive } from './serverRuntimeMode.js'

type ManagedAdapterState = {
  serverPort: number
  localAccessToken: string
  children: Map<string, ChildProcess>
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

function spawnAdapterChild(name: string, state: ManagedAdapterState): void {
  const flag = `--${name}`
  const invocation = resolveWorkerInvocation(flag)
  const wsServerUrl = `ws://127.0.0.1:${state.serverPort}`
  const child = spawn(invocation.command, invocation.args, {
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
  child.once('exit', () => {
    if (state.children.get(name) === child) {
      state.children.delete(name)
    }
  })
  child.once('error', (error) => {
    console.error(`[adapters:${name}] process error:`, error.message)
  })
}

export function startManagedAdapters(options: {
  serverPort: number
  localAccessToken: string
}): void {
  if (activeState) return
  const state: ManagedAdapterState = {
    serverPort: options.serverPort,
    localAccessToken: options.localAccessToken,
    children: new Map(),
  }
  activeState = state
  setManagedAdaptersActive(true)
  for (const name of STANDALONE_ADAPTER_NAMES) {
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
    const toStop = names
      .map((name) => state.children.get(name))
      .filter((child): child is ChildProcess => Boolean(child))
    for (const name of names) {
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
  const children = [...state.children.values()]
  state.children.clear()
  await Promise.all(children.map((child) => stopChild(child)))
}
