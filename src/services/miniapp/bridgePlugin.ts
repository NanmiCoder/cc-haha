import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, normalize } from 'node:path'
import {
  getDefaultMiniAppBridgePluginPath,
} from './config.js'
import { BRIDGE_PLUGIN_SOURCE } from './bridgePluginSource.js'
import { MiniAppUseError } from './errors.js'

export interface BridgePluginFileResult {
  path: string
  exists: boolean
  /** True when cc-haha owns and refreshes this file. */
  managed: boolean
  updated: boolean
}

function isFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile()
  } catch {
    return false
  }
}

function writeFileAtomically(filePath: string, content: string): void {
  const dir = dirname(filePath)
  mkdirSync(dir, { recursive: true })
  const tempPath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  try {
    writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 })
    try {
      chmodSync(tempPath, 0o600)
    } catch {
      // Best-effort on platforms where chmod is restricted
    }
    renameSync(tempPath, filePath)
  } catch (error) {
    try {
      if (existsSync(tempPath)) {
        unlinkSync(tempPath)
      }
    } catch {
      // Ignore cleanup errors
    }
    throw error
  }
}

/**
 * Ensures the bundled WMPFDebugger bridge plugin exists on disk.
 *
 * The default path is managed by cc-haha: its content is refreshed whenever
 * the bundled source changes. An explicitly configured `bridgePluginPath` is
 * treated as user-owned and is never overwritten.
 */
export function ensureBridgePluginFile(
  options: {
    pluginPath?: string
    env?: NodeJS.ProcessEnv
  } = {},
): BridgePluginFileResult {
  const defaultPath = getDefaultMiniAppBridgePluginPath(options.env)
  const resolvedPath = options.pluginPath
    ? normalize(options.pluginPath).normalize('NFC')
    : defaultPath
  const managed = resolvedPath === defaultPath

  if (!managed) {
    if (!isFile(resolvedPath)) {
      throw new MiniAppUseError(
        'miniapp_plugin_missing',
        `The configured WMPFDebugger bridge plugin does not exist: ${resolvedPath}`,
      )
    }
    return { path: resolvedPath, exists: true, managed: false, updated: false }
  }

  let current: string | null = null
  try {
    current = readFileSync(resolvedPath, 'utf8')
  } catch {
    current = null
  }
  if (current === BRIDGE_PLUGIN_SOURCE) {
    return { path: resolvedPath, exists: true, managed: true, updated: false }
  }

  writeFileAtomically(resolvedPath, BRIDGE_PLUGIN_SOURCE)
  return { path: resolvedPath, exists: true, managed: true, updated: true }
}

export function bridgePluginExists(
  options: { pluginPath?: string; env?: NodeJS.ProcessEnv } = {},
): boolean {
  const path = options.pluginPath
    ? normalize(options.pluginPath).normalize('NFC')
    : getDefaultMiniAppBridgePluginPath(options.env)
  return isFile(path)
}