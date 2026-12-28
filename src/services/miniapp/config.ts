import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import { resolveClaudeConfigDir } from '../browserUse/config.js'
import {
  MINIAPP_APP_ID_PATTERN,
  MINIAPP_USE_DEFAULT_CDP_PORT,
  MINIAPP_USE_DEFAULT_CONNECT_TIMEOUT_MS,
  MINIAPP_USE_DEFAULT_STARTUP_TIMEOUT_MS,
  MINIAPP_USE_MAX_CONNECT_TIMEOUT_MS,
  MINIAPP_USE_MAX_STARTUP_TIMEOUT_MS,
  type MiniAppUseConfig,
  type ResolvedMiniAppUsePaths,
} from './types.js'

const CONFIG_FILENAME = 'miniapp-use-config.json'
const CONFIG_TTL_MS = 1_500
const MAX_PATH_LENGTH = 4_096
const MAX_COMMAND_PARTS = 32
const MAX_COMMAND_PART_LENGTH = 2_048

export const DEFAULT_MINIAPP_USE_CONFIG: MiniAppUseConfig = {
  enabled: false,
  cdpPort: MINIAPP_USE_DEFAULT_CDP_PORT,
  autoStart: false,
  autoDetect: false,
  connectTimeoutMs: MINIAPP_USE_DEFAULT_CONNECT_TIMEOUT_MS,
  startupTimeoutMs: MINIAPP_USE_DEFAULT_STARTUP_TIMEOUT_MS,
}

interface CachedConfigEntry {
  path: string
  config: MiniAppUseConfig
  expiresAt: number
}

let cachedEntry: CachedConfigEntry | null = null

export function getMiniAppUseConfigPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(resolveClaudeConfigDir(env), 'cc-haha', CONFIG_FILENAME)
}

export function getDefaultMiniAppRegistryPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(resolveClaudeConfigDir(env), 'cc-haha', 'wmpf-miniapps.json')
}

export function getDefaultMiniAppBridgePluginPath(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return join(
    resolveClaudeConfigDir(env),
    'cc-haha',
    'wmpf-bridge',
    'cc-haha-bridge.mjs',
  )
}

export function resolveMiniAppUsePaths(
  config: Pick<MiniAppUseConfig, 'registryPath' | 'bridgePluginPath'>,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedMiniAppUsePaths {
  return {
    configPath: getMiniAppUseConfigPath(env),
    registryPath: normalizePath(
      config.registryPath,
      getDefaultMiniAppRegistryPath(env),
    ),
    bridgePluginPath: normalizePath(
      config.bridgePluginPath,
      getDefaultMiniAppBridgePluginPath(env),
    ),
  }
}

function normalizePath(value: string | undefined, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed) return fallback
  return normalize(trimmed).normalize('NFC')
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function normalizePort(value: unknown): number {
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 65_535
  ) {
    return value
  }
  return DEFAULT_MINIAPP_USE_CONFIG.cdpPort
}

function normalizeTimeout(
  value: unknown,
  fallback: number,
  max: number,
): number {
  if (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 1_000 &&
    value <= max
  ) {
    return Math.floor(value)
  }
  return fallback
}

function normalizeCommand(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined
  const parts = value
    .filter((part): part is string => typeof part === 'string')
    .map(part => part.trim())
    .filter(part => part.length > 0 && part.length <= MAX_COMMAND_PART_LENGTH)
    .slice(0, MAX_COMMAND_PARTS)
  return parts.length > 0 ? parts : undefined
}

function normalizePathOption(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (
    !trimmed ||
    !isAbsolute(trimmed) ||
    trimmed.length > MAX_PATH_LENGTH ||
    trimmed.includes('\0')
  ) {
    return undefined
  }
  return normalize(trimmed).normalize('NFC')
}

function normalizeAppId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return MINIAPP_APP_ID_PATTERN.test(trimmed) ? trimmed : undefined
}

export function parseMiniAppUseConfig(input: unknown): MiniAppUseConfig {
  const raw = isPlainObject(input) ? input : {}
  const config: MiniAppUseConfig = {
    enabled: readBool(raw.enabled, DEFAULT_MINIAPP_USE_CONFIG.enabled),
    cdpPort: normalizePort(raw.cdpPort),
    autoStart: readBool(raw.autoStart, DEFAULT_MINIAPP_USE_CONFIG.autoStart),
    autoDetect: readBool(raw.autoDetect, DEFAULT_MINIAPP_USE_CONFIG.autoDetect),
    connectTimeoutMs: normalizeTimeout(
      raw.connectTimeoutMs,
      DEFAULT_MINIAPP_USE_CONFIG.connectTimeoutMs,
      MINIAPP_USE_MAX_CONNECT_TIMEOUT_MS,
    ),
    startupTimeoutMs: normalizeTimeout(
      raw.startupTimeoutMs,
      DEFAULT_MINIAPP_USE_CONFIG.startupTimeoutMs,
      MINIAPP_USE_MAX_STARTUP_TIMEOUT_MS,
    ),
  }

  const wmpfCommand = normalizeCommand(raw.wmpfCommand)
  if (wmpfCommand) config.wmpfCommand = wmpfCommand

  const registryPath = normalizePathOption(raw.registryPath)
  if (registryPath) config.registryPath = registryPath

  const bridgePluginPath = normalizePathOption(raw.bridgePluginPath)
  if (bridgePluginPath) config.bridgePluginPath = bridgePluginPath

  const defaultAppId = normalizeAppId(raw.defaultAppId)
  if (defaultAppId) config.defaultAppId = defaultAppId

  if (typeof raw.updatedAt === 'string' && raw.updatedAt.trim()) {
    config.updatedAt = raw.updatedAt.trim()
  }

  return config
}

function readRawConfigFile(configPath: string): Record<string, unknown> | null {
  if (!existsSync(configPath)) {
    return null
  }
  const content = readFileSync(configPath, 'utf8')
  const parsed: unknown = JSON.parse(content)
  if (!isPlainObject(parsed)) {
    throw new Error('Mini program config must be a JSON object')
  }
  return parsed
}

export function invalidateMiniAppUseConfigCache(): void {
  cachedEntry = null
}

/**
 * Loads WeChat mini program automation configuration from
 * `~/.claude/cc-haha/miniapp-use-config.json`. Fail-closed: a missing,
 * unreadable, or malformed file yields `enabled: false` and safe defaults.
 */
export function loadMiniAppUseConfig(
  options: { env?: NodeJS.ProcessEnv; bypassCache?: boolean } = {},
): MiniAppUseConfig {
  const configPath = getMiniAppUseConfigPath(options.env)
  const now = Date.now()
  if (
    !options.bypassCache &&
    cachedEntry &&
    cachedEntry.path === configPath &&
    cachedEntry.expiresAt > now
  ) {
    return { ...cachedEntry.config }
  }

  let config: MiniAppUseConfig
  try {
    const raw = readRawConfigFile(configPath)
    config = raw ? parseMiniAppUseConfig(raw) : { ...DEFAULT_MINIAPP_USE_CONFIG }
  } catch {
    config = { ...DEFAULT_MINIAPP_USE_CONFIG, enabled: false }
  }

  cachedEntry = {
    path: configPath,
    config: { ...config },
    expiresAt: now + CONFIG_TTL_MS,
  }
  return { ...config }
}

/**
 * Atomically saves mini program configuration using a sibling temp file,
 * `0o600` permissions, and rename. Preserves unknown top-level keys already
 * stored in the config file.
 */
export function saveMiniAppUseConfig(
  patch: Partial<MiniAppUseConfig>,
  options: { env?: NodeJS.ProcessEnv } = {},
): MiniAppUseConfig {
  assertMiniAppUseConfigPatch(patch)
  const configPath = getMiniAppUseConfigPath(options.env)
  const dir = dirname(configPath)
  mkdirSync(dir, { recursive: true })

  let existingRaw: Record<string, unknown> = {}
  try {
    const raw = readRawConfigFile(configPath)
    if (raw) {
      existingRaw = { ...raw }
    }
  } catch {
    existingRaw = {}
  }

  const merged = parseMiniAppUseConfig({
    ...existingRaw,
    ...patch,
  })
  const mergedConfig: MiniAppUseConfig = {
    ...merged,
    updatedAt: patch.updatedAt ?? new Date().toISOString(),
  }

  const mergedDisk: Record<string, unknown> = {
    ...existingRaw,
    enabled: mergedConfig.enabled,
    cdpPort: mergedConfig.cdpPort,
    autoStart: mergedConfig.autoStart,
    autoDetect: mergedConfig.autoDetect,
    connectTimeoutMs: mergedConfig.connectTimeoutMs,
    startupTimeoutMs: mergedConfig.startupTimeoutMs,
    updatedAt: mergedConfig.updatedAt,
  }

  for (const key of [
    'wmpfCommand',
    'registryPath',
    'bridgePluginPath',
    'defaultAppId',
  ] as const) {
    if (!(key in patch)) {
      if (key in existingRaw) {
        mergedDisk[key] = existingRaw[key]
      }
      continue
    }
    const value = patch[key]
    if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) {
      delete mergedDisk[key]
    } else {
      mergedDisk[key] = value
    }
  }

  const serialized = `${JSON.stringify(mergedDisk, null, 2)}\n`
  const tempPath = join(
    dir,
    `.${CONFIG_FILENAME}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  )

  try {
    writeFileSync(tempPath, serialized, { encoding: 'utf8', mode: 0o600 })
    try {
      chmodSync(tempPath, 0o600)
    } catch {
      // Best-effort on platforms where chmod is restricted
    }
    renameSync(tempPath, configPath)
  } catch (err) {
    try {
      if (existsSync(tempPath)) {
        unlinkSync(tempPath)
      }
    } catch {
      // Ignore cleanup errors
    }
    throw err
  }

  cachedEntry = {
    path: configPath,
    config: { ...mergedConfig },
    expiresAt: Date.now() + CONFIG_TTL_MS,
  }
  return { ...mergedConfig }
}

export function assertMiniAppUseConfigPatch(
  patch: Partial<MiniAppUseConfig>,
): void {
  if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') {
    throw new Error('enabled must be a boolean')
  }
  if (
    patch.cdpPort !== undefined &&
    (!Number.isInteger(patch.cdpPort) ||
      patch.cdpPort < 1 ||
      patch.cdpPort > 65_535)
  ) {
    throw new Error('cdpPort must be an integer between 1 and 65535')
  }
  if (patch.autoStart !== undefined && typeof patch.autoStart !== 'boolean') {
    throw new Error('autoStart must be a boolean')
  }
  if (patch.autoDetect !== undefined && typeof patch.autoDetect !== 'boolean') {
    throw new Error('autoDetect must be a boolean')
  }
  if (
    patch.connectTimeoutMs !== undefined &&
    (!Number.isFinite(patch.connectTimeoutMs) ||
      patch.connectTimeoutMs < 1_000 ||
      patch.connectTimeoutMs > MINIAPP_USE_MAX_CONNECT_TIMEOUT_MS)
  ) {
    throw new Error('connectTimeoutMs must be between 1000 and 120000')
  }
  if (
    patch.startupTimeoutMs !== undefined &&
    (!Number.isFinite(patch.startupTimeoutMs) ||
      patch.startupTimeoutMs < 1_000 ||
      patch.startupTimeoutMs > MINIAPP_USE_MAX_STARTUP_TIMEOUT_MS)
  ) {
    throw new Error('startupTimeoutMs must be between 1000 and 180000')
  }
  if (patch.wmpfCommand !== undefined) {
    if (
      !Array.isArray(patch.wmpfCommand) ||
      patch.wmpfCommand.length === 0 ||
      patch.wmpfCommand.length > MAX_COMMAND_PARTS ||
      patch.wmpfCommand.some(
        part =>
          typeof part !== 'string' ||
          !part.trim() ||
          part.length > MAX_COMMAND_PART_LENGTH,
      )
    ) {
      throw new Error('wmpfCommand must be a non-empty array of short strings')
    }
  }
  for (const key of ['registryPath', 'bridgePluginPath'] as const) {
    const value = patch[key]
    if (value === undefined) continue
    if (
      typeof value !== 'string' ||
      !isAbsolute(value.trim()) ||
      value.length > MAX_PATH_LENGTH ||
      value.includes('\0')
    ) {
      throw new Error(`${key} must be an absolute path`)
    }
  }
  if (
    patch.defaultAppId !== undefined &&
    !MINIAPP_APP_ID_PATTERN.test(patch.defaultAppId)
  ) {
    throw new Error('defaultAppId must look like a WeChat AppID (wx...)')
  }
}

export function isMiniAppUseEnabled(
  options: { env?: NodeJS.ProcessEnv; bypassCache?: boolean } = {},
): boolean {
  return loadMiniAppUseConfig(options).enabled === true
}