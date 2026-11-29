import * as os from 'node:os'
import * as path from 'node:path'
import {
  listRegisteredFilesystemRoots,
  registerFilesystemAccessRoot,
} from './filesystemAccessRoots.js'

export const SERVER_PROTOCOL_VERSION = 1
export const SERVER_MODE_ENV = 'CC_HAHA_SERVER_MODE'
export const WORKSPACE_ROOTS_ENV = 'CC_HAHA_WORKSPACE_ROOTS'
export const SERVER_NO_ADAPTERS_ENV = 'CC_HAHA_SERVER_NO_ADAPTERS'

export type ServerMode = 'local' | 'remote'

export type ServerCapabilities = {
  remoteAdmin: boolean
  filesystemBrowse: boolean
  filesystemMkdir: boolean
  inlineAttachments: boolean
  managedAdapters: boolean
  remoteTerminal: boolean
  headlessOAuth: boolean
  localOpenWith: boolean
  computerUse: boolean
  workspaceBrowserBridge: boolean
}

export type ServerHostInfo = {
  hostname: string
  platform: NodeJS.Platform
  arch: string
  osRelease: string
}

let activeServerMode: ServerMode = 'local'
let managedAdaptersActive = false

export function normalizeServerMode(raw: string | undefined | null): ServerMode {
  const normalized = raw?.trim().toLowerCase()
  if (normalized === 'remote' || normalized === 'server' || normalized === 'headless') {
    return 'remote'
  }
  return 'local'
}

export function resolveServerModeFromArgsAndEnv(
  args: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): ServerMode {
  const modeFlagIndex = args.indexOf('--mode')
  const modeArg = modeFlagIndex >= 0 ? args[modeFlagIndex + 1] : undefined
  if (modeArg) return normalizeServerMode(modeArg)
  return normalizeServerMode(env[SERVER_MODE_ENV])
}

export function setActiveServerMode(mode: ServerMode): void {
  activeServerMode = mode
}

export function getActiveServerMode(): ServerMode {
  return activeServerMode
}

export function setManagedAdaptersActive(active: boolean): void {
  managedAdaptersActive = active
}

export function isManagedAdaptersActive(): boolean {
  return managedAdaptersActive
}

export function parseWorkspaceRootsInput(
  args: readonly string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const roots: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--workspace-root' && args[i + 1]) {
      roots.push(args[i + 1]!)
      i += 1
    } else if (arg?.startsWith('--workspace-root=')) {
      const value = arg.slice('--workspace-root='.length).trim()
      if (value) roots.push(value)
    }
  }
  const envRoots = env[WORKSPACE_ROOTS_ENV]?.trim()
  if (envRoots) {
    for (const part of envRoots.split(new RegExp(`[${path.delimiter === ';' ? ';' : ':'},]`))) {
      const trimmed = part.trim()
      if (trimmed) roots.push(trimmed)
    }
  }
  return [...new Set(roots.map((entry) => path.resolve(entry)))]
}

export function registerServerWorkspaceRoots(options: {
  serverMode: ServerMode
  args?: readonly string[]
  env?: NodeJS.ProcessEnv
  cwd?: string
}): string[] {
  const configured = parseWorkspaceRootsInput(options.args, options.env)
  for (const root of configured) {
    registerFilesystemAccessRoot(root)
  }
  if (options.serverMode === 'remote') {
    const startupCwd = options.cwd ?? process.cwd()
    if (startupCwd && path.resolve(startupCwd) !== path.parse(startupCwd).root) {
      registerFilesystemAccessRoot(startupCwd)
    }
  }
  return getDiscoverableWorkspaceRoots()
}

export function getDiscoverableWorkspaceRoots(): string[] {
  const home = path.resolve(os.homedir())
  const roots = [home, ...listRegisteredFilesystemRoots()]
  return [...new Set(roots)]
}

export function getServerHostInfo(): ServerHostInfo {
  return {
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
  }
}

export function getServerCapabilities(options?: {
  serverMode?: ServerMode
  env?: NodeJS.ProcessEnv
}): ServerCapabilities {
  const mode = options?.serverMode ?? activeServerMode
  const env = options?.env ?? process.env
  const isLocal = mode === 'local'
  const hasBrowserBridge = Boolean(env.CC_HAHA_BROWSER_BRIDGE_URL?.trim())
  return {
    remoteAdmin: true,
    filesystemBrowse: true,
    filesystemMkdir: true,
    inlineAttachments: true,
    managedAdapters: isLocal || managedAdaptersActive,
    remoteTerminal: false,
    headlessOAuth: false,
    localOpenWith: isLocal,
    computerUse: isLocal && (process.platform === 'darwin' || process.platform === 'win32' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY)),
    workspaceBrowserBridge: isLocal && hasBrowserBridge,
  }
}
