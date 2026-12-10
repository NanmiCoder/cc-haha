import type { ComputerUsePreviewEvent } from '../../server/ws/events.js'
import { getImageProcessor } from '../../tools/FileReadTool/imageProcessor.js'
import {
  configureDaemonPreview,
  subscribeDaemonPreviewEvents,
  type DaemonPreviewEvent,
} from './cuHelperDaemon.js'
import {
  configureAgentDesktopPreview,
  subscribeAgentDesktopPreviewEvents,
  updateAgentDesktopPreviewTarget,
  type AgentDesktopPreviewEvent,
} from './agentDesktopPreview.js'

export type ComputerUsePreviewPayloadInput = Omit<ComputerUsePreviewEvent, 'platform' | 'timestamp'> & {
  platform?: 'darwin' | 'win32' | 'linux'
  timestamp?: number
}

type InProcessRuntime = {
  isEnabled: () => Promise<boolean> | boolean
  isEnabledSync?: () => boolean
  publish: (event: ComputerUsePreviewEvent) => Promise<void> | void
}

const PREF_CACHE_TTL_MS = 2_000
const MAX_PREVIEW_FRAME_DATA_URL_BYTES = 1_800_000
const LIVE_PREVIEW_MAX_WIDTH = 1_280
const LIVE_PREVIEW_JPEG_QUALITY = 0.8
const LIVE_PREVIEW_DARWIN_INTERVAL_MS = 150
const LIVE_PREVIEW_WINDOWS_INTERVAL_MS = 160
const FALLBACK_FRAME_MAX_WIDTH = 1_280
const FALLBACK_FRAME_JPEG_QUALITY = 80
const CLI_END_FLUSH_TIMEOUT_MS = 1_500
const OBSERVED_FRAME_SETTLE_TIMEOUT_MS = 500
const BUNDLE_ID_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+){2,}$/

function looksLikeBundleId(value: string | undefined): boolean {
  return Boolean(value && BUNDLE_ID_RE.test(value.trim()))
}

type LiveStreamDelivery = {
  bundleId?: string
  appName?: string
  windowId?: string
}

let inProcessRuntime: InProcessRuntime | null = null
let cachedRemoteEnabled: { value: boolean; fetchedAt: number } | null = null
let activeDaemonSessionId: string | null = null
let activeDaemonActionLabel: string | undefined
let activeDaemonAppName: string | undefined
let activeDaemonBundleId: string | undefined
let activeDaemonWindowId: string | undefined
let activeDaemonUnsub: (() => void) | null = null
let activeWindowsPreviewUnsub: (() => void) | null = null
let activePreviewSessions = new Set<string>()
const sessionPreviewGenerations = new Map<string, number>()
const suppressResultFrameBySession = new Map<string, boolean>()
const inFlightObservedFrames = new Map<string, Set<Promise<void>>>()
const activeLiveStreamBySession = new Map<string, LiveStreamDelivery>()
let pendingBeginPromise: Promise<unknown> | null = null
let cliFlushPromise: Promise<void> | null = null
const cliPendingQueue: Array<{
  endpoint: { serverUrl: string; token: string; sessionId: string }
  event: ComputerUsePreviewEvent
}> = []

function bumpSessionPreviewGeneration(sessionId: string): number {
  const next = (sessionPreviewGenerations.get(sessionId) ?? 0) + 1
  sessionPreviewGenerations.set(sessionId, next)
  return next
}

function isSessionPreviewActive(sessionId: string, expectedGeneration: number | undefined): boolean {
  if (!activePreviewSessions.has(sessionId)) return false
  if (expectedGeneration === undefined) return true
  return sessionPreviewGenerations.get(sessionId) === expectedGeneration
}

function isPreviewRuntimeEnabledSync(): boolean {
  if (inProcessRuntime?.isEnabledSync && !inProcessRuntime.isEnabledSync()) {
    return false
  }
  if (!inProcessRuntime && cachedRemoteEnabled && !cachedRemoteEnabled.value) {
    return false
  }
  return true
}

function currentPlatform(): 'darwin' | 'win32' | 'linux' {
  if (process.platform === 'win32') return 'win32'
  if (process.platform === 'linux') return 'linux'
  return 'darwin'
}

function getCliDesktopEndpoint(): {
  serverUrl: string
  token: string
  sessionId: string
} | null {
  const serverUrl = process.env.CC_HAHA_DESKTOP_SERVER_URL?.trim()
  const token = process.env.CC_HAHA_SESSION_COLLABORATION_TOKEN?.trim()
  const sessionId = process.env.CC_HAHA_SESSION_ID?.trim()
  if (!serverUrl || !token || !sessionId) return null
  return { serverUrl: serverUrl.replace(/\/+$/, ''), token, sessionId }
}

/**
 * Registered once by the Bun desktop server so in-process bridges (such as
 * Antigravity ACP) publish directly to session WebSockets with zero HTTP hop.
 */
export function registerInProcessComputerUsePreviewRuntime(
  runtime: InProcessRuntime | null,
): void {
  inProcessRuntime = runtime
}

export async function isComputerUseLivePreviewEnabled(): Promise<boolean> {
  if (inProcessRuntime) {
    try {
      return (await inProcessRuntime.isEnabled()) === true
    } catch {
      return false
    }
  }
  const endpoint = getCliDesktopEndpoint()
  if (!endpoint) return false

  const now = Date.now()
  if (cachedRemoteEnabled && now - cachedRemoteEnabled.fetchedAt < PREF_CACHE_TTL_MS) {
    return cachedRemoteEnabled.value
  }
  try {
    const res = await fetch(`${endpoint.serverUrl}/api/computer-use/live-preview`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${endpoint.token}`,
        'x-session-id': endpoint.sessionId,
      },
      body: JSON.stringify({ action: 'status' }),
      signal: AbortSignal.timeout(1_500),
    })
    if (!res.ok) {
      cachedRemoteEnabled = { value: false, fetchedAt: now }
      return false
    }
    const body = (await res.json()) as { enabled?: unknown }
    const enabled = body.enabled === true
    cachedRemoteEnabled = { value: enabled, fetchedAt: now }
    return enabled
  } catch {
    cachedRemoteEnabled = { value: false, fetchedAt: now }
    return false
  }
}

function stopActiveDaemonPreview(expectedSessionId?: string): void {
  if (
    expectedSessionId
    && activeDaemonSessionId !== null
    && activeDaemonSessionId !== expectedSessionId
  ) {
    return
  }
  const hadActiveDaemon = activeDaemonSessionId !== null || activeDaemonUnsub !== null
  const hadActiveWindowsPreview = activeWindowsPreviewUnsub !== null
  if (activeDaemonUnsub) {
    activeDaemonUnsub()
    activeDaemonUnsub = null
  }
  if (activeWindowsPreviewUnsub) {
    activeWindowsPreviewUnsub()
    activeWindowsPreviewUnsub = null
  }
  activeDaemonSessionId = null
  activeDaemonActionLabel = undefined
  activeDaemonAppName = undefined
  activeDaemonBundleId = undefined
  activeDaemonWindowId = undefined
  if (expectedSessionId) {
    activeLiveStreamBySession.delete(expectedSessionId)
  } else {
    activeLiveStreamBySession.clear()
  }
  if (process.platform === 'darwin' && hadActiveDaemon) {
    void configureDaemonPreview(false).catch(() => {})
  }
  if (hadActiveWindowsPreview || process.platform === 'win32') {
    void configureAgentDesktopPreview(false).catch(() => {})
  }
}

export function stopComputerUsePreviewOnDisable(): void {
  stopActiveDaemonPreview()
  for (const sessionId of activePreviewSessions) {
    bumpSessionPreviewGeneration(sessionId)
  }
  activePreviewSessions.clear()
  suppressResultFrameBySession.clear()
  inFlightObservedFrames.clear()
  activeLiveStreamBySession.clear()
  for (let i = cliPendingQueue.length - 1; i >= 0; i--) {
    if (cliPendingQueue[i]?.event.status === 'active') {
      cliPendingQueue.splice(i, 1)
    }
  }
}

function enqueueCliPreviewPost(
  endpoint: { serverUrl: string; token: string; sessionId: string },
  event: ComputerUsePreviewEvent,
): Promise<void> {
  if (event.status === 'active') {
    const tail = cliPendingQueue[cliPendingQueue.length - 1]
    if (tail && tail.event.status === 'active' && tail.endpoint.sessionId === endpoint.sessionId) {
      // Latest-frame-wins backpressure: coalesce rapid active frames while
      // preserving an already-queued screenshot and resolved metadata when a
      // metadata-only update follows.
      tail.event = event.frameDataUrl
        ? event
        : {
            ...tail.event,
            ...event,
            ...(event.appName ? { appName: event.appName } : tail.event.appName ? { appName: tail.event.appName } : {}),
            ...(event.bundleId ? { bundleId: event.bundleId } : tail.event.bundleId ? { bundleId: tail.event.bundleId } : {}),
            ...(event.windowId ? { windowId: event.windowId } : tail.event.windowId ? { windowId: tail.event.windowId } : {}),
            ...(tail.event.frameDataUrl ? { frameDataUrl: tail.event.frameDataUrl } : {}),
            ...(tail.event.width !== undefined ? { width: tail.event.width } : {}),
            ...(tail.event.height !== undefined ? { height: tail.event.height } : {}),
            ...(event.cursor !== undefined ? { cursor: event.cursor } : tail.event.cursor !== undefined ? { cursor: tail.event.cursor } : {}),
          }
    } else {
      cliPendingQueue.push({ endpoint, event })
    }
  } else {
    // Drop a trailing frameless active event for this ending turn, while
    // preserving a trailing screenshot so replay captures the final frame.
    const tail = cliPendingQueue[cliPendingQueue.length - 1]
    if (
      tail
      && tail.event.status === 'active'
      && tail.endpoint.sessionId === endpoint.sessionId
      && !tail.event.frameDataUrl
    ) {
      cliPendingQueue.pop()
    }
    cliPendingQueue.push({ endpoint, event })
  }

  if (!cliFlushPromise) {
    cliFlushPromise = drainCliPreviewQueue().finally(() => {
      cliFlushPromise = null
    })
  }
  return cliFlushPromise
}

async function drainCliPreviewQueue(): Promise<void> {
  while (cliPendingQueue.length > 0) {
    const item = cliPendingQueue.shift()!
    try {
      const response = await fetch(`${item.endpoint.serverUrl}/api/computer-use/live-preview`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${item.endpoint.token}`,
          'x-session-id': item.endpoint.sessionId,
        },
        body: JSON.stringify(item.event),
        signal: AbortSignal.timeout(2_000),
      })
      if (response.ok) {
        const data = await response.json().catch(() => null) as { enabled?: boolean } | null
        if (data && data.enabled === false) {
          cachedRemoteEnabled = { value: false, fetchedAt: Date.now() }
          stopComputerUsePreviewOnDisable()
        }
      }
    } catch {
      // Live preview is strictly best-effort and must never fail a tool call.
    }
  }
}

export async function publishComputerUsePreviewEvent(
  input: ComputerUsePreviewPayloadInput,
): Promise<void> {
  const sessionId = input.sessionId?.trim() || getCliDesktopEndpoint()?.sessionId
  if (!sessionId) return

  const frameDataUrl = input.frameDataUrl && input.frameDataUrl.length <= MAX_PREVIEW_FRAME_DATA_URL_BYTES
    ? input.frameDataUrl
    : undefined

  const event: ComputerUsePreviewEvent = {
    sessionId,
    status: input.status,
    platform: input.platform ?? currentPlatform(),
    ...(input.appName ? { appName: input.appName } : {}),
    ...(input.bundleId ? { bundleId: input.bundleId } : {}),
    ...(input.windowId ? { windowId: input.windowId } : {}),
    ...(input.actionLabel ? { actionLabel: input.actionLabel } : {}),
    ...(frameDataUrl ? { frameDataUrl } : {}),
    ...(typeof input.width === 'number' ? { width: input.width } : {}),
    ...(typeof input.height === 'number' ? { height: input.height } : {}),
    ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
    timestamp: input.timestamp ?? Date.now(),
  }

  if (inProcessRuntime) {
    try {
      await inProcessRuntime.publish(event)
    } catch {
      // Best-effort
    }
    return
  }

  const endpoint = getCliDesktopEndpoint()
  if (!endpoint) return
  const flush = enqueueCliPreviewPost(endpoint, { ...event, sessionId: endpoint.sessionId })
  if (event.status === 'ended') {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      flush,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CLI_END_FLUSH_TIMEOUT_MS)
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer)
    })
  }
}

/** Extract a concise human-readable action summary and target app name from CU tool arguments. */
export function summarizeComputerUseAction(
  toolName: string,
  args: unknown,
): { appName?: string; bundleId?: string; windowId?: string; actionLabel: string } {
  const record = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const normalizedTool = toolName.trim().toLowerCase()

  if (normalizedTool === 'js') {
    const code = typeof record.code === 'string' ? record.code : ''
    const getAppMatch = /cua\.getApp\(\s*["'`]([^"'`]+)["'`]\s*\)/.exec(code)
    const appName = getAppMatch?.[1]?.trim()
    const bundleId = looksLikeBundleId(appName) ? appName : undefined
    const targetMeta = {
      appName,
      ...(bundleId ? { bundleId } : {}),
    }

    if (/\.drag\s*\(/.test(code)) return { ...targetMeta, actionLabel: appName ? `Drag in ${appName}` : 'Drag' }
    if (/\.typeText\s*\(|\.paste\s*\(/.test(code)) return { ...targetMeta, actionLabel: appName ? `Type in ${appName}` : 'Type text' }
    if (/\.pressKey\s*\(/.test(code)) return { ...targetMeta, actionLabel: appName ? `Press key in ${appName}` : 'Press key' }
    if (/\.click\s*\(/.test(code)) return { ...targetMeta, actionLabel: appName ? `Click in ${appName}` : 'Click' }
    if (/\.scroll\s*\(/.test(code)) return { ...targetMeta, actionLabel: appName ? `Scroll ${appName}` : 'Scroll' }
    if (/\.getAXStateAndScreenshot\s*\(|\.getScreenshot\s*\(/.test(code)) {
      return { ...targetMeta, actionLabel: appName ? `Inspect ${appName}` : 'Capture window' }
    }
    if (/\.getAXState\s*\(/.test(code)) {
      return { ...targetMeta, actionLabel: appName ? `Read UI of ${appName}` : 'Read accessibility tree' }
    }
    if (appName) return { ...targetMeta, actionLabel: `Operate ${appName}` }
    return { actionLabel: 'Run Computer Use script' }
  }

  if (normalizedTool === 'js_reset') {
    return { actionLabel: 'Reset Computer Use session' }
  }

  if (normalizedTool === 'desktop') {
    const command = typeof record.command === 'string' ? record.command.trim() : ''
    const extracted = extractDesktopTargetFromArgs(command, record.args)
    const appName = extracted.appName
      || (typeof record.app === 'string' ? record.app.trim() : undefined)
      || (typeof record.title === 'string' ? record.title.trim() : undefined)
      || undefined
    const windowId = extracted.windowId
    const displayTarget = appName || windowId
    const label = command
      ? (displayTarget ? `${command} · ${displayTarget}` : command)
      : (displayTarget ? `Operate ${displayTarget}` : 'Operate desktop')
    return {
      ...(appName ? { appName } : {}),
      ...(windowId ? { windowId } : {}),
      actionLabel: label,
    }
  }

  return { actionLabel: toolName }
}

function extractDesktopTargetFromArgs(
  command: string,
  args: unknown,
): { appName?: string; windowId?: string } {
  if (!Array.isArray(args)) return {}
  let appName: string | undefined
  let windowId: string | undefined
  const appFlags = new Set(['--app', '--title', '-a'])
  const windowFlags = new Set(['--window', '--window-id'])
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]
    if (typeof raw !== 'string') continue
    const token = raw.trim()
    if (appFlags.has(token)) {
      const next = args[i + 1]
      if (typeof next === 'string' && next.trim() && !next.trim().startsWith('-')) {
        appName ??= next.trim()
      }
      continue
    }
    if (windowFlags.has(token)) {
      const next = args[i + 1]
      if (typeof next === 'string' && next.trim() && !next.trim().startsWith('-')) {
        windowId ??= next.trim()
      }
      continue
    }
    for (const prefix of ['--app=', '--title=']) {
      if (token.startsWith(prefix)) {
        const value = token.slice(prefix.length).trim()
        if (value) appName ??= value
      }
    }
    for (const prefix of ['--window=', '--window-id=']) {
      if (token.startsWith(prefix)) {
        const value = token.slice(prefix.length).trim()
        if (value) windowId ??= value
      }
    }
  }
  const normalizedCommand = command.toLowerCase()
  const firstPositional = args.find(
    (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0 && !entry.trim().startsWith('-'),
  )?.trim()
  if (firstPositional) {
    if ((normalizedCommand === 'launch' || normalizedCommand === 'close-app') && !appName) {
      appName = firstPositional
    } else if (
      (normalizedCommand === 'focus-window' || normalizedCommand === 'resize-window' || normalizedCommand === 'move-window')
      && !windowId
    ) {
      windowId = firstPositional
    }
  }
  return { appName, windowId }
}

function shouldSuppressResultFrame(toolName: string, args: unknown): boolean {
  if (toolName.trim().toLowerCase() !== 'desktop') return false
  const record = args && typeof args === 'object' ? (args as Record<string, unknown>) : {}
  const command = typeof record.command === 'string' ? record.command.trim().toLowerCase() : ''
  return command === 'clipboard-get'
}

/** Pull the last base64 image block from an MCP tool result for fallback / Windows-Linux live frames. */
export function extractPreviewFrameFromToolContent(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  for (let i = content.length - 1; i >= 0; i--) {
    const item = content[i]
    if (!item || typeof item !== 'object') continue
    const block = item as Record<string, unknown>
    if (block.type === 'image') {
      if (typeof block.data === 'string' && block.data.length > 0) {
        const mimeType = typeof block.mimeType === 'string' ? block.mimeType : 'image/jpeg'
        return `data:${mimeType};base64,${block.data}`
      }
      const source = block.source && typeof block.source === 'object'
        ? (block.source as Record<string, unknown>)
        : null
      if (source && typeof source.data === 'string' && source.data.length > 0) {
        const mediaType = typeof source.media_type === 'string' ? source.media_type : 'image/jpeg'
        return `data:${mediaType};base64,${source.data}`
      }
    }
  }
  return undefined
}

function hasActiveLiveStreamForTarget(
  sessionId: string,
  target: { appName?: string; bundleId?: string; windowId?: string },
): boolean {
  const stream = activeLiveStreamBySession.get(sessionId)
  if (!stream) return false
  const bundleId = target.bundleId?.trim() || undefined
  const windowId = target.windowId?.trim() || undefined
  const appName = target.appName?.trim() || undefined
  if (bundleId && stream.bundleId && bundleId !== stream.bundleId) {
    return false
  }
  if (windowId && stream.windowId && windowId !== stream.windowId) {
    return false
  }
  if (!bundleId && !windowId && appName && stream.appName && appName !== stream.appName) {
    return false
  }
  return true
}

function handleDaemonPreviewEvent(event: DaemonPreviewEvent): void {
  const sessionId = activeDaemonSessionId
  if (!sessionId) return
  if (event.event === 'preview_stopped') {
    activeLiveStreamBySession.delete(sessionId)
    return
  }
  if (inProcessRuntime?.isEnabledSync && !inProcessRuntime.isEnabledSync()) {
    stopActiveDaemonPreview(sessionId)
    return
  }
  if (!inProcessRuntime && cachedRemoteEnabled && !cachedRemoteEnabled.value) {
    stopActiveDaemonPreview(sessionId)
    return
  }
  const windowId = event.windowId !== undefined ? String(event.windowId) : undefined
  if (event.appName) {
    activeDaemonAppName = event.appName
  }
  if (event.bundleId) {
    activeDaemonBundleId = event.bundleId
  }
  if (windowId) {
    activeDaemonWindowId = windowId
  }
  // Sequence 0 is a one-shot seed capture; sequence >= 1 proves the dedicated
  // SCStream is actively delivering live frames, so competing get_app_state /
  // tool-result screenshots must not oscillate over it at a different scale.
  if (event.sequence >= 1) {
    activeLiveStreamBySession.set(sessionId, {
      bundleId: event.bundleId ?? activeDaemonBundleId,
      appName: event.appName ?? activeDaemonAppName,
      windowId: windowId ?? activeDaemonWindowId,
    })
  }
  const dataUrl = `data:${event.mimeType};base64,${event.data}`
  void publishComputerUsePreviewEvent({
    sessionId,
    status: 'active',
    platform: 'darwin',
    appName: event.appName ?? activeDaemonAppName,
    bundleId: event.bundleId ?? activeDaemonBundleId,
    windowId: windowId ?? activeDaemonWindowId,
    actionLabel: activeDaemonActionLabel,
    frameDataUrl: dataUrl,
    width: event.width,
    height: event.height,
    cursor: event.cursor ?? null,
  })
}

async function prepareFallbackPreviewFrame(
  dataUrl: string,
  dims?: { width?: number; height?: number },
): Promise<{ dataUrl: string; width?: number; height?: number } | null> {
  if (dataUrl.length <= MAX_PREVIEW_FRAME_DATA_URL_BYTES) {
    return {
      dataUrl,
      ...(dims?.width !== undefined ? { width: dims.width } : {}),
      ...(dims?.height !== undefined ? { height: dims.height } : {}),
    }
  }
  const match = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
  if (!match?.[1]) return null
  try {
    const imageProcessor = await getImageProcessor()
    const { data, info } = await imageProcessor(Buffer.from(match[1], 'base64'))
      .resize({ width: FALLBACK_FRAME_MAX_WIDTH, withoutEnlargement: true })
      .jpeg({ quality: FALLBACK_FRAME_JPEG_QUALITY })
      .toBuffer({ resolveWithObject: true })
    const encoded = `data:image/jpeg;base64,${data.toString('base64')}`
    if (encoded.length > MAX_PREVIEW_FRAME_DATA_URL_BYTES) return null
    return {
      dataUrl: encoded,
      width: info.width,
      height: info.height,
    }
  } catch {
    return null
  }
}

function applyTargetMetadata(next: {
  appName?: string
  bundleId?: string
  windowId?: string
}): { changed: boolean; targetSwitched: boolean; appName?: string; bundleId?: string; windowId?: string } {
  const rawName = next.appName?.trim() || undefined
  const rawBundleId = next.bundleId?.trim() || (looksLikeBundleId(rawName) ? rawName : undefined)
  const rawWindowId = next.windowId?.trim() || undefined
  const prevAppName = activeDaemonAppName
  const prevBundleId = activeDaemonBundleId
  const prevWindowId = activeDaemonWindowId

  const bundleSwitched = Boolean(rawBundleId && activeDaemonBundleId && rawBundleId !== activeDaemonBundleId)
  const nameSwitchedWithoutBundle = Boolean(
    rawName
    && !rawBundleId
    && activeDaemonAppName
    && rawName !== activeDaemonAppName,
  )
  const windowSwitched = Boolean(rawWindowId && activeDaemonWindowId && rawWindowId !== activeDaemonWindowId)

  if (bundleSwitched) {
    activeDaemonBundleId = rawBundleId
    activeDaemonAppName = rawName ?? rawBundleId
    activeDaemonWindowId = rawWindowId
  } else {
    if (rawBundleId) {
      activeDaemonBundleId = rawBundleId
    } else if (nameSwitchedWithoutBundle) {
      activeDaemonBundleId = undefined
    }
    if (rawWindowId) {
      activeDaemonWindowId = rawWindowId
    } else if (nameSwitchedWithoutBundle) {
      activeDaemonWindowId = undefined
    }
    if (rawName) {
      const sameBundleRawFallback = Boolean(
        looksLikeBundleId(rawName)
        && activeDaemonBundleId === rawName
        && activeDaemonAppName
        && !looksLikeBundleId(activeDaemonAppName),
      )
      if (!sameBundleRawFallback) {
        activeDaemonAppName = rawName
      }
    } else if (rawBundleId && !activeDaemonAppName) {
      activeDaemonAppName = rawBundleId
    }
  }

  return {
    changed:
      activeDaemonAppName !== prevAppName
      || activeDaemonBundleId !== prevBundleId
      || activeDaemonWindowId !== prevWindowId,
    targetSwitched: bundleSwitched || nameSwitchedWithoutBundle || windowSwitched,
    appName: activeDaemonAppName,
    bundleId: activeDaemonBundleId,
    windowId: activeDaemonWindowId,
  }
}

/**
 * Propagate resolved native target identity (`displayName` / `bundleId` / `windowId`)
 * from `resolve_app_target`, AX-only `get_app_state` reads, or Windows/Linux
 * `agent-desktop` commands so the PiP header and focus button stay accurate.
 */
export async function updateComputerUsePreviewTarget(options: {
  appName?: string
  bundleId?: string
  windowId?: string
}): Promise<void> {
  if (!options.appName?.trim() && !options.bundleId?.trim() && !options.windowId?.trim()) return
  if (pendingBeginPromise) {
    await pendingBeginPromise.catch(() => {})
  }
  const sessionId = activeDaemonSessionId
    || (activePreviewSessions.size === 1 ? [...activePreviewSessions][0] : undefined)
  if (!sessionId || !activePreviewSessions.has(sessionId)) return
  if (!isPreviewRuntimeEnabledSync()) {
    stopActiveDaemonPreview(sessionId)
    return
  }
  const { changed, targetSwitched, appName, bundleId, windowId } = applyTargetMetadata(options)
  if (targetSwitched) {
    activeLiveStreamBySession.delete(sessionId)
  }
  if (process.platform === 'win32' || activeWindowsPreviewUnsub) {
    updateAgentDesktopPreviewTarget({
      ...(windowId ? { windowId } : {}),
      ...(appName ? { app: appName } : {}),
    })
  }
  if (!changed) return
  await publishComputerUsePreviewEvent({
    sessionId,
    status: 'active',
    appName,
    bundleId,
    windowId,
    actionLabel: activeDaemonActionLabel,
  })
}

/**
 * Forward a screenshot captured internally by `get_app_state` (e.g. during
 * `cua.getApp()` / `app.getAXState()`, where the REPL hides the image from the
 * model's final text-only content) so the PiP and keyframe replay always show
 * frames even if SCStream hasn't ticked yet or is unavailable.
 */
export async function publishComputerUseObservedFrame(options: {
  base64: string
  mimeType?: string
  width?: number
  height?: number
  appName?: string
  bundleId?: string
  windowId?: string
}): Promise<void> {
  if (!options.base64) return
  if (pendingBeginPromise) {
    await pendingBeginPromise.catch(() => {})
  }
  const sessionId = activeDaemonSessionId
    || (activePreviewSessions.size === 1 ? [...activePreviewSessions][0] : undefined)
  if (!sessionId || !activePreviewSessions.has(sessionId)) return
  if (!isPreviewRuntimeEnabledSync()) {
    stopActiveDaemonPreview(sessionId)
    return
  }
  const generation = sessionPreviewGenerations.get(sessionId)
  const initialMeta = applyTargetMetadata({
    appName: options.appName,
    bundleId: options.bundleId,
    windowId: options.windowId,
  })
  if (initialMeta.targetSwitched) {
    activeLiveStreamBySession.delete(sessionId)
  }
  if (
    hasActiveLiveStreamForTarget(sessionId, {
      appName: initialMeta.appName,
      bundleId: initialMeta.bundleId,
      windowId: initialMeta.windowId,
    })
  ) {
    if (initialMeta.changed) {
      await publishComputerUsePreviewEvent({
        sessionId,
        status: 'active',
        appName: initialMeta.appName,
        bundleId: initialMeta.bundleId,
        windowId: initialMeta.windowId,
        actionLabel: activeDaemonActionLabel,
      })
    }
    return
  }

  const task = (async () => {
    const mimeType = options.mimeType === 'image/jpeg'
      || options.mimeType === 'image/webp'
      || options.mimeType === 'image/png'
      ? options.mimeType
      : 'image/png'
    const prepared = await prepareFallbackPreviewFrame(
      `data:${mimeType};base64,${options.base64}`,
      { width: options.width, height: options.height },
    )
    if (!prepared) return
    // Re-check turn ownership, preview preference, and live-stream takeover
    // after async compression so an observed frame can never overtake turn end
    // or flash a different resolution over an active live stream.
    if (!isSessionPreviewActive(sessionId, generation)) return
    if (!isPreviewRuntimeEnabledSync()) {
      stopActiveDaemonPreview(sessionId)
      return
    }
    const { appName, bundleId, windowId } = applyTargetMetadata({
      appName: options.appName,
      bundleId: options.bundleId,
      windowId: options.windowId,
    })
    if (hasActiveLiveStreamForTarget(sessionId, { appName, bundleId, windowId })) {
      return
    }
    await publishComputerUsePreviewEvent({
      sessionId,
      status: 'active',
      appName,
      bundleId,
      windowId,
      actionLabel: activeDaemonActionLabel,
      frameDataUrl: prepared.dataUrl,
      ...(prepared.width !== undefined ? { width: prepared.width } : {}),
      ...(prepared.height !== undefined ? { height: prepared.height } : {}),
    })
  })()

  let tracked = inFlightObservedFrames.get(sessionId)
  if (!tracked) {
    tracked = new Set()
    inFlightObservedFrames.set(sessionId, tracked)
  }
  tracked.add(task)
  try {
    await task
  } finally {
    tracked.delete(task)
    if (tracked.size === 0 && inFlightObservedFrames.get(sessionId) === tracked) {
      inFlightObservedFrames.delete(sessionId)
    }
  }
}

function handleAgentDesktopPreviewEvent(event: AgentDesktopPreviewEvent): void {
  const sessionId = activeDaemonSessionId
  if (!sessionId) return
  if (event.event === 'preview_stopped') {
    activeLiveStreamBySession.delete(sessionId)
    return
  }
  if (inProcessRuntime?.isEnabledSync && !inProcessRuntime.isEnabledSync()) {
    stopActiveDaemonPreview(sessionId)
    return
  }
  if (!inProcessRuntime && cachedRemoteEnabled && !cachedRemoteEnabled.value) {
    stopActiveDaemonPreview(sessionId)
    return
  }
  const displayName = event.appName || event.title
  if (displayName) {
    activeDaemonAppName = displayName
  }
  if (event.windowId) {
    activeDaemonWindowId = event.windowId
  }
  if (event.sequence >= 1) {
    activeLiveStreamBySession.set(sessionId, {
      appName: displayName ?? activeDaemonAppName,
      windowId: event.windowId ?? activeDaemonWindowId,
    })
  }
  const dataUrl = `data:${event.mimeType};base64,${event.data}`
  void publishComputerUsePreviewEvent({
    sessionId,
    status: 'active',
    platform: 'win32',
    appName: displayName ?? activeDaemonAppName,
    windowId: event.windowId ?? activeDaemonWindowId,
    actionLabel: activeDaemonActionLabel,
    frameDataUrl: dataUrl,
    width: event.width,
    height: event.height,
    cursor: event.cursor ?? null,
  })
}

function ensureWindowsPreviewSubscribed(sessionId: string): void {
  activeDaemonSessionId = sessionId
  if (!activeWindowsPreviewUnsub) {
    activeWindowsPreviewUnsub = subscribeAgentDesktopPreviewEvents(handleAgentDesktopPreviewEvent)
  }
}

function ensureDaemonPreviewSubscribed(sessionId: string): void {
  activeDaemonSessionId = sessionId
  if (!activeDaemonUnsub) {
    activeDaemonUnsub = subscribeDaemonPreviewEvents(handleDaemonPreviewEvent)
  }
}

export async function beginComputerUsePreviewToolCall(options: {
  sessionId?: string
  toolName: string
  args: unknown
}): Promise<{
  enabled: boolean
  sessionId?: string
  appName?: string
  actionLabel: string
  suppressResultFrame?: boolean
}> {
  const run = (async () => {
    const summary = summarizeComputerUseAction(options.toolName, options.args)
    const suppressResultFrame = shouldSuppressResultFrame(options.toolName, options.args)
    const enabled = await isComputerUseLivePreviewEnabled()
    const sessionId = options.sessionId?.trim() || getCliDesktopEndpoint()?.sessionId
    if (!enabled || !sessionId) {
      if (!enabled) {
        stopActiveDaemonPreview(sessionId)
      }
      return { enabled: false, sessionId, ...summary, ...(suppressResultFrame ? { suppressResultFrame: true } : {}) }
    }

    if (!activePreviewSessions.has(sessionId)) {
      bumpSessionPreviewGeneration(sessionId)
      activePreviewSessions.add(sessionId)
    }
    suppressResultFrameBySession.set(sessionId, suppressResultFrame)
    activeDaemonActionLabel = summary.actionLabel
    if (summary.appName || summary.bundleId || summary.windowId) {
      const targetMeta = applyTargetMetadata({
        appName: summary.appName,
        bundleId: summary.bundleId,
        windowId: summary.windowId,
      })
      if (targetMeta.targetSwitched) {
        activeLiveStreamBySession.delete(sessionId)
      }
    }

    if (process.platform === 'darwin') {
      ensureDaemonPreviewSubscribed(sessionId)
      void configureDaemonPreview(true, {
        intervalMs: LIVE_PREVIEW_DARWIN_INTERVAL_MS,
        maxWidth: LIVE_PREVIEW_MAX_WIDTH,
        jpegQuality: LIVE_PREVIEW_JPEG_QUALITY,
      }).catch(() => {})
    } else if (process.platform === 'win32') {
      ensureWindowsPreviewSubscribed(sessionId)
      void configureAgentDesktopPreview(true, {
        intervalMs: LIVE_PREVIEW_WINDOWS_INTERVAL_MS,
        maxWidth: LIVE_PREVIEW_MAX_WIDTH,
        ...(activeDaemonWindowId || summary.windowId ? { windowId: activeDaemonWindowId ?? summary.windowId } : {}),
        ...(activeDaemonAppName || summary.appName ? { app: activeDaemonAppName ?? summary.appName } : {}),
      }).catch(() => {})
    }

    await publishComputerUsePreviewEvent({
      sessionId,
      status: 'active',
      appName: activeDaemonAppName ?? summary.appName,
      bundleId: activeDaemonBundleId ?? summary.bundleId,
      windowId: activeDaemonWindowId ?? summary.windowId,
      actionLabel: summary.actionLabel,
    })

    return { enabled: true, sessionId, ...summary, ...(suppressResultFrame ? { suppressResultFrame: true } : {}) }
  })()

  pendingBeginPromise = run
  try {
    return await run
  } finally {
    if (pendingBeginPromise === run) {
      pendingBeginPromise = null
    }
  }
}

export async function completeComputerUsePreviewToolCall(options: {
  enabled: boolean
  sessionId?: string
  appName?: string
  actionLabel?: string
  content: unknown
  suppressResultFrame?: boolean
}): Promise<void> {
  if (!options.enabled || !options.sessionId) return
  if (!activePreviewSessions.has(options.sessionId)) return
  if (!isPreviewRuntimeEnabledSync()) {
    stopActiveDaemonPreview(options.sessionId)
    return
  }
  const generation = sessionPreviewGenerations.get(options.sessionId)
  const observedTasks = inFlightObservedFrames.get(options.sessionId)
  if (observedTasks && observedTasks.size > 0) {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled([...observedTasks]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, OBSERVED_FRAME_SETTLE_TIMEOUT_MS)
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer)
    })
  }
  if (!isSessionPreviewActive(options.sessionId, generation)) return
  if (options.suppressResultFrame || suppressResultFrameBySession.get(options.sessionId)) {
    return
  }
  if (
    hasActiveLiveStreamForTarget(options.sessionId, {
      appName: activeDaemonAppName ?? options.appName,
      bundleId: activeDaemonBundleId,
      windowId: activeDaemonWindowId,
    })
  ) {
    return
  }
  const rawFrameDataUrl = extractPreviewFrameFromToolContent(options.content)
  if (!rawFrameDataUrl) return
  const prepared = await prepareFallbackPreviewFrame(rawFrameDataUrl)
  if (!prepared) return
  if (!isSessionPreviewActive(options.sessionId, generation)) return
  if (!isPreviewRuntimeEnabledSync()) {
    stopActiveDaemonPreview(options.sessionId)
    return
  }
  if (
    hasActiveLiveStreamForTarget(options.sessionId, {
      appName: activeDaemonAppName ?? options.appName,
      bundleId: activeDaemonBundleId,
      windowId: activeDaemonWindowId,
    })
  ) {
    return
  }
  await publishComputerUsePreviewEvent({
    sessionId: options.sessionId,
    status: 'active',
    appName: activeDaemonAppName ?? options.appName,
    bundleId: activeDaemonBundleId,
    windowId: activeDaemonWindowId,
    actionLabel: options.actionLabel,
    frameDataUrl: prepared.dataUrl,
    ...(prepared.width !== undefined ? { width: prepared.width } : {}),
    ...(prepared.height !== undefined ? { height: prepared.height } : {}),
  })
}

export async function endComputerUsePreviewTurn(sessionIdOverride?: string): Promise<void> {
  const explicitSessionId = sessionIdOverride?.trim() || undefined
  const sessionId = explicitSessionId
    || activeDaemonSessionId
    || getCliDesktopEndpoint()?.sessionId
    || undefined

  // Never let a non-owning or lock-rejected session tear down another active
  // session's daemon preview stream.
  if (explicitSessionId && activeDaemonSessionId && activeDaemonSessionId !== explicitSessionId) {
    if (!activePreviewSessions.has(explicitSessionId)) {
      return
    }
  } else {
    stopActiveDaemonPreview(explicitSessionId)
  }

  if (!sessionId || !activePreviewSessions.has(sessionId)) {
    return
  }
  bumpSessionPreviewGeneration(sessionId)
  activePreviewSessions.delete(sessionId)
  suppressResultFrameBySession.delete(sessionId)
  inFlightObservedFrames.delete(sessionId)
  activeLiveStreamBySession.delete(sessionId)
  await publishComputerUsePreviewEvent({
    sessionId,
    status: 'ended',
  })
}

export function __resetLivePreviewBridgeForTests(): void {
  inProcessRuntime = null
  cachedRemoteEnabled = null
  activeDaemonSessionId = null
  activeDaemonActionLabel = undefined
  activeDaemonAppName = undefined
  activeDaemonBundleId = undefined
  activeDaemonWindowId = undefined
  activeDaemonUnsub?.()
  activeDaemonUnsub = null
  activeWindowsPreviewUnsub?.()
  activeWindowsPreviewUnsub = null
  activePreviewSessions.clear()
  sessionPreviewGenerations.clear()
  suppressResultFrameBySession.clear()
  inFlightObservedFrames.clear()
  activeLiveStreamBySession.clear()
  pendingBeginPromise = null
  cliFlushPromise = null
  cliPendingQueue.length = 0
}
