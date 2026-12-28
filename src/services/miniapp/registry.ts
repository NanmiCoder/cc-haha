import { existsSync, readFileSync, statSync } from 'node:fs'
import { MINIAPP_APP_ID_PATTERN, type MiniAppRegistryEntry, type MiniAppRegistryState } from './types.js'

const MAX_REGISTRY_BYTES = 512 * 1024
const MAX_ENTRIES = 50
const REGISTRY_VERSION = 1
const KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

interface CachedRegistryEntry {
  mtimeMs: number
  size: number
  state: MiniAppRegistryState
}

const cache = new Map<string, CachedRegistryEntry>()

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sanitizeText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  let out = ''
  for (const ch of value.trim()) {
    const code = ch.charCodeAt(0)
    out += code < 32 || code === 127 ? ' ' : ch
    if (out.length >= maxLength) break
  }
  return out
}

function sanitizeOptionalId(value: unknown): string | undefined {
  const text = sanitizeText(value, 64)
  return text ? text : undefined
}

export function isMiniAppDebuggerProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code
    return code !== 'ESRCH'
  }
}

function parseEntry(raw: unknown): MiniAppRegistryEntry | null {
  if (!isPlainObject(raw)) return null
  const id = sanitizeOptionalId(raw.id)
  const rawAppId = sanitizeOptionalId(raw.appId)
  const appId = rawAppId && MINIAPP_APP_ID_PATTERN.test(rawAppId) ? rawAppId : undefined
  const urlText = sanitizeText(raw.url, 2_000)
  const urlAppId = /servicewechat\.com\/(wx[0-9a-zA-Z]{4,40})\//.exec(urlText)?.[1]
  const rawKey = sanitizeOptionalId(raw.key)
  const key =
    (rawKey && KEY_PATTERN.test(rawKey) ? rawKey : undefined) ??
    appId ??
    urlAppId ??
    (id && KEY_PATTERN.test(id) ? id : undefined)
  if (!key) return null

  const entry: MiniAppRegistryEntry = {
    key,
    title: sanitizeText(raw.title, 200),
    url: urlText,
  }
  if (id) entry.id = id
  const effectiveAppId = appId ?? urlAppId
  if (effectiveAppId) entry.appId = effectiveAppId
  const connectedAt = normalizeTimestamp(raw.connectedAt)
  if (connectedAt !== undefined) entry.connectedAt = connectedAt
  const targetId = sanitizeOptionalId(raw.targetId)
  if (targetId) entry.targetId = targetId
  return entry
}

function normalizeTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return undefined
  }
  return Math.floor(value)
}

function unavailable(path: string, error?: string): MiniAppRegistryState {
  return {
    path,
    available: false,
    stale: false,
    miniapps: [],
    ...(error ? { error } : {}),
  }
}

/**
 * Reads the registry written by the cc-haha WMPFDebugger bridge plugin.
 *
 * The file is a local coordination artifact, never a trust boundary: every
 * field is sanitized and every entry is re-validated. A registry whose
 * WMPFDebugger process is gone is reported as stale instead of surfacing
 * mini programs that can no longer be reached.
 */
export function readMiniAppRegistry(registryPath: string): MiniAppRegistryState {
  if (!existsSync(registryPath)) {
    cache.delete(registryPath)
    return unavailable(registryPath)
  }

  let stat: ReturnType<typeof statSync>
  try {
    stat = statSync(registryPath)
  } catch (error) {
    cache.delete(registryPath)
    return unavailable(registryPath, (error as Error).message)
  }
  if (!stat.isFile() || stat.size > MAX_REGISTRY_BYTES) {
    cache.delete(registryPath)
    return unavailable(registryPath, 'Registry file is not a small JSON file')
  }

  const cached = cache.get(registryPath)
  if (
    cached &&
    cached.mtimeMs === stat.mtimeMs &&
    cached.size === stat.size
  ) {
    const state = cloneState(cached.state)
    // Process liveness changes without touching the file, so it must be
    // recomputed even on a cache hit.
    state.stale =
      state.available &&
      state.pid !== undefined &&
      !isMiniAppDebuggerProcessAlive(state.pid)
    return state
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(registryPath, 'utf8'))
  } catch (error) {
    const state = unavailable(registryPath, (error as Error).message)
    cache.set(registryPath, { mtimeMs: stat.mtimeMs, size: stat.size, state })
    return cloneState(state)
  }

  if (
    !isPlainObject(parsed) ||
    parsed.version !== REGISTRY_VERSION ||
    !Array.isArray(parsed.miniapps)
  ) {
    const state = unavailable(registryPath, 'Unsupported registry format')
    cache.set(registryPath, { mtimeMs: stat.mtimeMs, size: stat.size, state })
    return cloneState(state)
  }

  const pid =
    typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0
      ? parsed.pid
      : undefined
  const updatedAt = normalizeTimestamp(parsed.updatedAt)
  const entries: MiniAppRegistryEntry[] = []
  const seen = new Set<string>()
  for (const raw of parsed.miniapps.slice(0, MAX_ENTRIES)) {
    const entry = parseEntry(raw)
    if (!entry) continue
    if (seen.has(entry.key)) continue
    seen.add(entry.key)
    entries.push(entry)
  }

  const state: MiniAppRegistryState = {
    path: registryPath,
    available: true,
    stale: pid !== undefined && !isMiniAppDebuggerProcessAlive(pid),
    miniapps: entries,
    ...(pid !== undefined ? { pid } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  }
  cache.set(registryPath, { mtimeMs: stat.mtimeMs, size: stat.size, state })
  return cloneState(state)
}

function cloneState(state: MiniAppRegistryState): MiniAppRegistryState {
  return {
    ...state,
    miniapps: state.miniapps.map(entry => ({ ...entry })),
  }
}

export function invalidateMiniAppRegistryCache(registryPath?: string): void {
  if (registryPath) {
    cache.delete(registryPath)
    return
  }
  cache.clear()
}