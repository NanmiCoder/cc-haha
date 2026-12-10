import { DesktopUiPreferencesService } from './desktopUiPreferencesService.js'
import type { ComputerUsePreviewEvent } from '../ws/events.js'
import { sendToSession } from '../ws/handler.js'
import {
  registerInProcessComputerUsePreviewRuntime,
  stopComputerUsePreviewOnDisable,
} from '../../utils/computerUse/livePreviewBridge.js'

const MAX_FRAME_DATA_URL_LENGTH = 1_800_000
const MAX_TEXT_LENGTH = 240
const ALLOWED_IMAGE_DATA_URL_PREFIXES = [
  'data:image/jpeg;base64,',
  'data:image/png;base64,',
  'data:image/webp;base64,',
] as const
const WINDOW_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

function isValidImageDataUrl(value: string): boolean {
  if (value.length > MAX_FRAME_DATA_URL_LENGTH) return false
  let payloadStart = -1
  for (const prefix of ALLOWED_IMAGE_DATA_URL_PREFIXES) {
    if (value.startsWith(prefix)) {
      payloadStart = prefix.length
      break
    }
  }
  if (payloadStart < 0 || payloadStart >= value.length) return false
  for (let i = payloadStart; i < value.length; i++) {
    const code = value.charCodeAt(i)
    const isValidBase64Char =
      (code >= 65 && code <= 90)    // A-Z
      || (code >= 97 && code <= 122) // a-z
      || (code >= 48 && code <= 57)  // 0-9
      || code === 43                 // +
      || code === 47                 // /
      || code === 61                 // =
    if (!isValidBase64Char) return false
  }
  return true
}

export type ComputerUsePreviewServiceDeps = {
  isEnabled?: () => Promise<boolean> | boolean
  broadcastToSession?: (sessionId: string, event: ComputerUsePreviewEvent) => boolean
}

function clampText(value: unknown, maxLen = MAX_TEXT_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed
}

function normalizeCursor(value: unknown): { x: number; y: number } | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (
    typeof record.x !== 'number'
    || typeof record.y !== 'number'
    || !Number.isFinite(record.x)
    || !Number.isFinite(record.y)
  ) {
    return undefined
  }
  return {
    x: Math.min(1, Math.max(0, record.x)),
    y: Math.min(1, Math.max(0, record.y)),
  }
}

function sanitizeWindowId(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value)
  }
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || !WINDOW_ID_RE.test(trimmed)) return undefined
  return trimmed
}

export function sanitizeComputerUsePreviewEvent(
  sessionId: string,
  raw: unknown,
): ComputerUsePreviewEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const status = record.status === 'ended' ? 'ended' : record.status === 'active' ? 'active' : null
  if (!status) return null
  const platform =
    record.platform === 'darwin' || record.platform === 'win32' || record.platform === 'linux'
      ? record.platform
      : (process.platform === 'win32' || process.platform === 'linux' ? process.platform : 'darwin')

  let frameDataUrl: string | undefined
  if (typeof record.frameDataUrl === 'string' && isValidImageDataUrl(record.frameDataUrl)) {
    frameDataUrl = record.frameDataUrl
  }

  const windowId = sanitizeWindowId(record.windowId)
  const width = typeof record.width === 'number' && Number.isFinite(record.width) && record.width > 0
    ? Math.round(record.width)
    : undefined
  const height = typeof record.height === 'number' && Number.isFinite(record.height) && record.height > 0
    ? Math.round(record.height)
    : undefined

  return {
    sessionId,
    status,
    platform,
    ...(clampText(record.appName) ? { appName: clampText(record.appName) } : {}),
    ...(clampText(record.bundleId, 200) ? { bundleId: clampText(record.bundleId, 200) } : {}),
    ...(windowId ? { windowId } : {}),
    ...(clampText(record.actionLabel) ? { actionLabel: clampText(record.actionLabel) } : {}),
    ...(frameDataUrl ? { frameDataUrl } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(normalizeCursor(record.cursor) !== undefined ? { cursor: normalizeCursor(record.cursor) } : {}),
    timestamp: typeof record.timestamp === 'number' && Number.isFinite(record.timestamp)
      ? record.timestamp
      : Date.now(),
  }
}

export class ComputerUsePreviewService {
  private readonly isEnabledFn: () => Promise<boolean> | boolean
  private readonly broadcastFn: (sessionId: string, event: ComputerUsePreviewEvent) => boolean

  constructor(deps: ComputerUsePreviewServiceDeps = {}) {
    const uiPrefs = new DesktopUiPreferencesService()
    this.isEnabledFn = deps.isEnabled ?? (() => uiPrefs.isLivePreviewPipEnabled())
    this.broadcastFn = deps.broadcastToSession
      ?? ((sessionId, preview) => sendToSession(sessionId, { type: 'computer_use_preview', preview }))
  }

  async isEnabled(): Promise<boolean> {
    try {
      return (await this.isEnabledFn()) === true
    } catch {
      return false
    }
  }

  async publish(sessionId: string, raw: unknown): Promise<boolean> {
    if (!sessionId) return false
    const sanitized = sanitizeComputerUsePreviewEvent(sessionId, raw)
    if (!sanitized) return false
    // Always allow 'ended' through if the session was previously active, even if
    // the user just toggled the preference off mid-turn; otherwise gate on enabled.
    if (sanitized.status !== 'ended' && !(await this.isEnabled())) {
      return false
    }
    return this.broadcastFn(sessionId, sanitized)
  }
}

let singleton: ComputerUsePreviewService | null = null
let unsubPreferenceChange: (() => void) | null = null

export function getComputerUsePreviewService(): ComputerUsePreviewService {
  if (!singleton) {
    singleton = new ComputerUsePreviewService()
  }
  return singleton
}

export function initComputerUsePreviewService(): ComputerUsePreviewService {
  const service = getComputerUsePreviewService()
  registerInProcessComputerUsePreviewRuntime({
    isEnabled: () => service.isEnabled(),
    isEnabledSync: () => DesktopUiPreferencesService.getCachedLivePreviewPipEnabled() !== false,
    publish: async (event) => {
      await service.publish(event.sessionId, event)
    },
  })
  unsubPreferenceChange?.()
  unsubPreferenceChange = DesktopUiPreferencesService.subscribeLivePreviewPipChange((enabled) => {
    if (!enabled) {
      stopComputerUsePreviewOnDisable()
    }
  })
  return service
}

export async function handleComputerUseLivePreviewApi(
  req: Request,
  caller: string | { sessionId: string },
  service: ComputerUsePreviewService = getComputerUsePreviewService(),
): Promise<Response> {
  const sessionId = typeof caller === 'string' ? caller : caller.sessionId
  if (req.method === 'GET') {
    return Response.json({ enabled: await service.isEnabled() })
  }
  if (req.method === 'POST') {
    let body: unknown
    try {
      body = await req.json()
    } catch {
      return Response.json({ error: 'Invalid JSON payload' }, { status: 400 })
    }
    if (
      body
      && typeof body === 'object'
      && !Array.isArray(body)
      && (body as Record<string, unknown>).action === 'status'
    ) {
      return Response.json({ enabled: await service.isEnabled() })
    }
    const enabled = await service.isEnabled()
    const published = await service.publish(sessionId, body)
    return Response.json({ ok: true, published, enabled })
  }
  return Response.json({ error: 'Method not allowed' }, { status: 405 })
}
