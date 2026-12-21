import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { getClaudeConfigHomeDir } from '../envUtils.js'
import { registerCleanup } from '../cleanupRegistry.js'
import { resolveAgentDesktopBinary } from './agentDesktopBinary.js'

export type AgentDesktopPreviewFrameEvent = {
  event: 'preview_frame'
  data: string
  mimeType: string
  width: number
  height: number
  sequence: number
  windowId?: string
  appName?: string
  title?: string
  cursor?: { x: number; y: number }
}

export type AgentDesktopPreviewStoppedEvent = {
  event: 'preview_stopped'
}

export type AgentDesktopPreviewEvent =
  | AgentDesktopPreviewFrameEvent
  | AgentDesktopPreviewStoppedEvent

export type AgentDesktopPreviewTarget = {
  windowId?: string
  app?: string
  intervalMs?: number
  maxWidth?: number
}

type PreviewChildProcess = Pick<ChildProcess, 'stdin' | 'stdout' | 'kill' | 'once' | 'killed'>

export type AgentDesktopPreviewDeps = {
  platform?: NodeJS.Platform
  resolveBinary?: () => Promise<string | null>
  spawnWorker?: (binaryPath: string, env: NodeJS.ProcessEnv) => PreviewChildProcess
  getStateRoot?: () => string
  registerCleanup?: typeof registerCleanup
  killGraceMs?: number
}

type WorkerState = {
  generation: number
  child: PreviewChildProcess
  buf: string
  exited: boolean
}

const DEFAULT_KILL_GRACE_MS = 500

const listeners = new Set<(event: AgentDesktopPreviewEvent) => void>()
let deps: AgentDesktopPreviewDeps = {}
let worker: WorkerState | null = null
let startingPromise: Promise<void> | null = null
let workerGeneration = 0
let desiredEnabled = false
let desiredTarget: AgentDesktopPreviewTarget = {}
let unregisterCleanup: (() => void) | undefined

function currentPlatform(): NodeJS.Platform {
  return deps.platform ?? process.platform
}

function defaultStateRoot(): string {
  const leaf = currentPlatform() === 'win32' ? 'agent-desktop-private' : 'agent-desktop'
  return path.resolve(getClaudeConfigHomeDir(), '.runtime', leaf)
}

function buildWorkerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('AGENT_DESKTOP_')) {
      delete env[key]
    }
  }
  env.AGENT_DESKTOP_HOME = (deps.getStateRoot ?? defaultStateRoot)()
  env.AGENT_DESKTOP_INTERNAL_PREVIEW_STREAM = '1'
  return env
}

function emitEvent(event: AgentDesktopPreviewEvent): void {
  for (const listener of listeners) {
    try {
      listener(event)
    } catch {}
  }
}

function parsePreviewLine(line: string): AgentDesktopPreviewEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let raw: Record<string, unknown>
  try {
    const parsed = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    raw = parsed as Record<string, unknown>
  } catch {
    return null
  }
  if (raw.event === 'preview_stopped') {
    return { event: 'preview_stopped' }
  }
  if (
    raw.event !== 'preview_frame'
    || typeof raw.data !== 'string'
    || typeof raw.width !== 'number'
    || typeof raw.height !== 'number'
  ) {
    return null
  }
  const cursorObj = raw.cursor && typeof raw.cursor === 'object'
    ? (raw.cursor as Record<string, unknown>)
    : null
  const cursor = cursorObj && typeof cursorObj.x === 'number' && typeof cursorObj.y === 'number'
    ? { x: cursorObj.x, y: cursorObj.y }
    : undefined
  return {
    event: 'preview_frame',
    data: raw.data,
    mimeType: typeof raw.mimeType === 'string' ? raw.mimeType : 'image/jpeg',
    width: raw.width,
    height: raw.height,
    sequence: typeof raw.sequence === 'number' ? raw.sequence : 0,
    ...(typeof raw.windowId === 'string' && raw.windowId.trim() ? { windowId: raw.windowId.trim() } : {}),
    ...(typeof raw.appName === 'string' && raw.appName.trim() ? { appName: raw.appName.trim() } : {}),
    ...(typeof raw.title === 'string' && raw.title.trim() ? { title: raw.title.trim() } : {}),
    ...(cursor ? { cursor } : {}),
  }
}

function sendControlMessage(child: PreviewChildProcess, payload: Record<string, unknown>): boolean {
  try {
    if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) return false
    child.stdin.write(`${JSON.stringify(payload)}\n`)
    return true
  } catch {
    return false
  }
}

function buildTargetMessage(target: AgentDesktopPreviewTarget): Record<string, unknown> {
  return {
    type: 'target',
    ...(target.windowId ? { window_id: target.windowId } : {}),
    ...(target.app ? { app: target.app } : {}),
    ...(typeof target.intervalMs === 'number' ? { interval_ms: target.intervalMs } : {}),
    ...(typeof target.maxWidth === 'number' ? { max_width: target.maxWidth } : {}),
  }
}

function teardownWorker(active: WorkerState): void {
  if (worker === active) {
    worker = null
  }
  if (active.exited) return
  sendControlMessage(active.child, { type: 'stop' })
  try {
    active.child.stdin?.end()
  } catch {}
  const graceMs = deps.killGraceMs ?? DEFAULT_KILL_GRACE_MS
  const timer = setTimeout(() => {
    if (!active.exited && !active.child.killed) {
      try {
        active.child.kill()
      } catch {}
    }
  }, graceMs)
  timer.unref?.()
}

export function subscribeAgentDesktopPreviewEvents(
  listener: (event: AgentDesktopPreviewEvent) => void,
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function stopAgentDesktopPreview(): void {
  desiredEnabled = false
  desiredTarget = {}
  workerGeneration++
  if (worker) {
    teardownWorker(worker)
  }
}

export function updateAgentDesktopPreviewTarget(target: AgentDesktopPreviewTarget): void {
  const nextWindowId = target.windowId?.trim() || undefined
  const nextApp = target.app?.trim() || undefined
  if (!nextWindowId && !nextApp && target.intervalMs === undefined && target.maxWidth === undefined) {
    return
  }
  if (nextWindowId || nextApp) {
    desiredTarget = {
      ...desiredTarget,
      windowId: nextWindowId ?? (nextApp && nextApp !== desiredTarget.app ? undefined : desiredTarget.windowId),
      app: nextApp ?? desiredTarget.app,
    }
  }
  if (target.intervalMs !== undefined) desiredTarget.intervalMs = target.intervalMs
  if (target.maxWidth !== undefined) desiredTarget.maxWidth = target.maxWidth

  if (desiredEnabled && worker && !worker.exited) {
    sendControlMessage(worker.child, buildTargetMessage(desiredTarget))
  }
}

export async function configureAgentDesktopPreview(
  enabled: boolean,
  target?: AgentDesktopPreviewTarget,
): Promise<boolean> {
  if (!enabled) {
    stopAgentDesktopPreview()
    return false
  }
  if (currentPlatform() !== 'win32') {
    return false
  }

  desiredEnabled = true
  if (target) {
    updateAgentDesktopPreviewTarget(target)
  }

  if (worker && !worker.exited) {
    sendControlMessage(worker.child, buildTargetMessage(desiredTarget))
    return true
  }

  if (startingPromise) {
    await startingPromise.catch(() => {})
    return Boolean(worker && !worker.exited)
  }

  const generation = ++workerGeneration
  const run = (async () => {
    const resolveBin = deps.resolveBinary ?? (() => resolveAgentDesktopBinary({ platform: currentPlatform() }))
    const binaryPath = await resolveBin()
    if (!binaryPath || !desiredEnabled || generation !== workerGeneration) {
      return
    }
    const spawnWorker = deps.spawnWorker ?? ((bin, env) => spawn(bin, [], {
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    }))
    const child = spawnWorker(binaryPath, buildWorkerEnv())
    const state: WorkerState = {
      generation,
      child,
      buf: '',
      exited: false,
    }
    worker = state
    unregisterCleanup ??= (deps.registerCleanup ?? registerCleanup)(() => {
      stopAgentDesktopPreview()
    })

    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (worker !== state) return
      state.buf += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      let nl: number
      while ((nl = state.buf.indexOf('\n')) >= 0) {
        const line = state.buf.slice(0, nl)
        state.buf = state.buf.slice(nl + 1)
        const parsed = parsePreviewLine(line)
        if (parsed) {
          emitEvent(parsed)
        }
      }
    })
    const markExited = () => {
      state.exited = true
      if (worker === state) {
        worker = null
      }
    }
    child.once('exit', markExited)
    child.once('error', markExited)

    if (!desiredEnabled || generation !== workerGeneration) {
      teardownWorker(state)
      return
    }
    sendControlMessage(child, buildTargetMessage(desiredTarget))
  })()

  startingPromise = run
  try {
    await run
  } finally {
    if (startingPromise === run) {
      startingPromise = null
    }
  }
  return Boolean(worker && !worker.exited)
}

export function __setAgentDesktopPreviewDepsForTests(next: AgentDesktopPreviewDeps): void {
  deps = next
}

export function __resetAgentDesktopPreviewForTests(): void {
  stopAgentDesktopPreview()
  listeners.clear()
  deps = {}
  startingPromise = null
  unregisterCleanup?.()
  unregisterCleanup = undefined
}
