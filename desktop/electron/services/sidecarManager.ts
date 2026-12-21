import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { areStorageWritesFrozen } from './storageMaintenance'
import {
  constants as fsConstants,
  closeSync,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import type { Readable, Writable } from 'node:stream'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { isBrowserSafePort } from '../../src/lib/browserSafePort'
import { formatSidecarStartupTimeout } from '../../src/lib/sidecarStartupError'
import { redactDiagnosticText } from '../../../src/server/services/diagnosticRedaction'

export const SERVER_BIND_HOST = '0.0.0.0'
export const SERVER_CONTROL_HOST = '127.0.0.1'
export const SERVER_STARTUP_TIMEOUT_MS = 30_000
export const SERVER_STARTUP_LOG_LIMIT = 80
export const HOST_DIAGNOSTICS_LINE_LIMIT = 80
export const HOST_DIAGNOSTICS_BYTE_LIMIT = 256 * 1024
export const ELECTRON_DIAGNOSTICS_FILE_ENV = 'CC_HAHA_ELECTRON_DIAGNOSTICS_FILE'
export const RIPGREP_PATH_ENV = 'CC_HAHA_RIPGREP_PATH'
const HOST_DIAGNOSTICS_LINE_BYTE_LIMIT = 4096
// Shared with the Tauri shell (src-tauri/src/lib.rs) so both desktop builds
// reuse the same sticky port across restarts (issue #767).
export const SERVER_STATE_FILE = 'desktop-server-state.json'
// Mirrors the server-side fixedPort range (h5AccessService MIN/MAX_FIXED_PORT).
const MIN_FIXED_PORT = 1024
const MAX_FIXED_PORT = 65535
const MAX_PORT_RESERVATION_ATTEMPTS = 128

export type SidecarChild = ChildProcessByStdio<Writable | null, Readable, Readable>

export type SidecarPlan = {
  command: string
  args: string[]
  env: NodeJS.ProcessEnv
}

export type SpawnSidecarDeps = {
  existsSyncFn?: typeof existsSync
  spawnFn?: typeof spawn
}

const PROXY_ENV_KEYS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'http_proxy',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
] as const
export const SYSTEM_PROXY_BRIDGE_ENV = 'CC_HAHA_SYSTEM_PROXY_URL'
export const SYSTEM_PROXY_ERROR_ENV = 'CC_HAHA_SYSTEM_PROXY_ERROR'
const LOOPBACK_NO_PROXY_ENTRIES = ['localhost', '127.0.0.1', '::1'] as const

export function resolveHostTriple(platform = process.platform, arch = process.arch): string {
  if (platform === 'darwin' && arch === 'arm64') return 'aarch64-apple-darwin'
  if (platform === 'darwin' && arch === 'x64') return 'x86_64-apple-darwin'
  if (platform === 'win32' && arch === 'arm64') return 'aarch64-pc-windows-msvc'
  if (platform === 'win32') return 'x86_64-pc-windows-msvc'
  if (platform === 'linux' && arch === 'arm64') return 'aarch64-unknown-linux-gnu'
  if (platform === 'linux') return 'x86_64-unknown-linux-gnu'
  throw new Error(`Unsupported Electron sidecar platform: ${platform}/${arch}`)
}

export function resolveSidecarExecutable(desktopRoot: string, triple = resolveHostTriple()): string {
  const base = path.join(desktopRoot, 'src-tauri', 'binaries', `claude-sidecar-${triple}`)
  return process.platform === 'win32' ? `${base}.exe` : base
}

export function resolveBundledRipgrepExecutable(
  desktopRoot: string,
  triple = resolveHostTriple(),
): string {
  const extension = triple.includes('windows') ? '.exe' : ''
  return path.join(desktopRoot, 'src-tauri', 'binaries', `rg${extension}`)
}

function withBundledRipgrepPath(
  env: NodeJS.ProcessEnv,
  desktopRoot: string,
): NodeJS.ProcessEnv {
  const bundledRipgrep = resolveBundledRipgrepExecutable(desktopRoot)
  const explicitRipgrep = env[RIPGREP_PATH_ENV]?.trim()
  const selectedRipgrep = explicitRipgrep && existsSync(explicitRipgrep)
    ? explicitRipgrep
    : existsSync(bundledRipgrep)
      ? bundledRipgrep
      : null
  if (!selectedRipgrep) return env

  const pathKey = process.platform === 'win32'
    ? Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'Path'
    : 'PATH'
  const currentPath = env[pathKey] ?? ''
  const ripgrepDirectory = path.dirname(selectedRipgrep)
  const nextPath = currentPath
    ? `${currentPath}${path.delimiter}${ripgrepDirectory}`
    : ripgrepDirectory

  return {
    ...env,
    [pathKey]: nextPath,
    [RIPGREP_PATH_ENV]: explicitRipgrep || bundledRipgrep,
  }
}

export function httpToWebSocketUrl(serverHttpUrl: string): string {
  if (serverHttpUrl.startsWith('http://')) return `ws://${serverHttpUrl.slice('http://'.length)}`
  if (serverHttpUrl.startsWith('https://')) return `wss://${serverHttpUrl.slice('https://'.length)}`
  return serverHttpUrl
}

export type ReserveLocalPortDeps = {
  reserveCandidate?: (bindHost: string) => Promise<number>
}

async function reserveLocalPortCandidate(bindHost: string): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', error => reject(error))
    server.listen(0, bindHost, () => {
      const address = server.address()
      server.close(() => {
        if (!address || typeof address === 'string') {
          reject(new Error('Could not resolve reserved local port'))
          return
        }
        resolve(address.port)
      })
    })
  })
}

export async function reserveLocalPort(
  bindHost = SERVER_BIND_HOST,
  deps: ReserveLocalPortDeps = {},
): Promise<number> {
  const reserveCandidate = deps.reserveCandidate ?? reserveLocalPortCandidate
  for (let attempt = 0; attempt < MAX_PORT_RESERVATION_ATTEMPTS; attempt++) {
    const port = await reserveCandidate(bindHost)
    if (isBrowserSafePort(port)) return port
    console.error(`[desktop] OS assigned browser-blocked server port ${port}; retrying`)
  }
  throw new Error('Could not reserve a browser-safe local port')
}

function canBindPort(bindHost: string, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.listen(port, bindHost, () => {
      server.close(() => resolve(true))
    })
  })
}

/**
 * Try the preferred ports in order (h5Access.fixedPort first, then the port
 * used by the previous run) and fall back to an OS-assigned random port when
 * all of them are taken, so the app always starts.
 */
export async function reserveServerPort(
  bindHost: string,
  preferred: number[],
): Promise<number> {
  for (const port of preferred) {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      console.error(`[desktop] preferred server port ${port} is invalid; skipping`)
      continue
    }
    if (!isBrowserSafePort(port)) {
      console.error(`[desktop] preferred server port ${port} is blocked by browser fetch; skipping`)
      continue
    }
    if (await canBindPort(bindHost, port)) return port
    console.error(`[desktop] preferred server port ${port} unavailable`)
  }
  return await reserveLocalPort(bindHost)
}

export type OrphanSidecarCleanupDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  spawnSyncFn?: typeof spawnSync
  /** Test seam: return candidate PIDs instead of querying the OS. */
  listPids?: (desktopRoot: string) => number[]
}

const ORPHAN_SIDECAR_QUERY_TIMEOUT_MS = 5_000
const ORPHAN_SIDECAR_KILL_TIMEOUT_MS = 5_000
export const ORPHAN_SIDECAR_EXE_ENV = 'CC_HAHA_ORPHAN_SIDECAR_EXE'

function windowsPowerShellExecutable(env: NodeJS.ProcessEnv): string {
  const systemRoot = getWindowsEnv(env, 'SystemRoot') ?? getWindowsEnv(env, 'windir') ?? 'C:\\Windows'
  return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/**
 * PIDs of sidecars launched from this installation (the server sidecar and its
 * adapter children) whose parent process is gone, excluding the current
 * process and `exclude`.
 *
 * A sidecar orphaned by an abnormal exit keeps the fixed server port and the
 * public-access gateway port bound, so the next launch silently falls back to
 * a random port. These are our own binaries — matched by executable path — so
 * sweeping them cannot touch another application's process.
 *
 * A sidecar whose parent is still alive belongs to a running instance (for
 * example a second window launched with a different --user-data-dir, or this
 * instance's own server during shutdown) and is left alone; only sidecars
 * parented by the current process are included, so the quit sweep can still
 * reap a child that stopAllAndWait failed to stop.
 */
export function listOrphanSidecarPids(
  desktopRoot: string,
  deps: OrphanSidecarCleanupDeps & { exclude?: readonly number[] } = {},
): number[] {
  const exclude = new Set([process.pid, ...(deps.exclude ?? [])])
  const filter = (pids: readonly number[]) => [...new Set(pids)]
    .filter(pid => Number.isSafeInteger(pid) && pid > 0 && !exclude.has(pid))
  if (deps.listPids) return filter(deps.listPids(desktopRoot))
  const platform = deps.platform ?? process.platform
  if (platform !== 'win32') return []
  const executable = resolveSidecarExecutable(desktopRoot)
  // The path travels through the environment instead of the script text:
  // PowerShell also treats U+2018/U+2019 as quote characters, so escaping only
  // ASCII single quotes could let a path with a smart quote break out.
  const script = [
    '$target = $env:' + ORPHAN_SIDECAR_EXE_ENV,
    `$self = ${process.pid}`,
    '$procs = Get-CimInstance Win32_Process',
    '$alive = @{}; foreach ($p in $procs) { $alive[[int]$p.ProcessId] = $true }',
    '$procs | Where-Object { $_.ExecutablePath -and $_.ExecutablePath -ieq $target -and (-not $alive.ContainsKey([int]$_.ParentProcessId) -or [int]$_.ParentProcessId -eq $self) } | ForEach-Object { $_.ProcessId }',
  ].join('; ')
  try {
    const result = (deps.spawnSyncFn ?? spawnSync)(
      windowsPowerShellExecutable(deps.env ?? process.env),
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: ORPHAN_SIDECAR_QUERY_TIMEOUT_MS,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...(deps.env ?? process.env), [ORPHAN_SIDECAR_EXE_ENV]: executable },
      },
    )
    if (result.error || typeof result.stdout !== 'string') return []
    return filter(result.stdout
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => /^\d+$/.test(line))
      .map(line => Number.parseInt(line, 10)))
  } catch {
    return []
  }
}

/**
 * Best-effort sweep of sidecars left behind by a previous run. Called before
 * the server starts and after shutdown, so an orphan never keeps the fixed
 * server port or the public-access gateway port bound across restarts.
 * Never throws; returns how many processes were terminated.
 */
export function killOrphanSidecars(
  desktopRoot: string,
  deps: OrphanSidecarCleanupDeps & { exclude?: readonly number[] } = {},
): number {
  const platform = deps.platform ?? process.platform
  if (platform !== 'win32') return 0
  let pids: number[]
  try {
    pids = listOrphanSidecarPids(desktopRoot, deps)
  } catch {
    return 0
  }
  if (pids.length === 0) return 0
  const spawnSyncFn = deps.spawnSyncFn ?? spawnSync
  let killed = 0
  for (const pid of pids) {
    try {
      const result = spawnSyncFn(
        resolveWindowsTaskkillExecutable(deps.env ?? process.env),
        ['/F', '/T', '/PID', String(pid)],
        { stdio: 'ignore', windowsHide: true, timeout: ORPHAN_SIDECAR_KILL_TIMEOUT_MS },
      )
      if (!result.error && result.status === 0) killed += 1
    } catch {
      // The process already exited (or taskkill raced it): nothing to do.
    }
  }
  return killed
}

export function claudeConfigDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDir = os.homedir(),
): string {
  return env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude')
}

export function electronHostDiagnosticsFile(
  env: NodeJS.ProcessEnv = process.env,
  homeDir = os.homedir(),
): string {
  return path.join(claudeConfigDir(env, homeDir), 'cc-haha', 'diagnostics', 'electron-host.log')
}

/** Parse h5Access.fixedPort out of cc-haha/settings.json contents. */
export function parseH5FixedPort(contents: string): number | null {
  let value: unknown
  try {
    value = JSON.parse(contents)
  } catch {
    return null
  }
  if (!value || typeof value !== 'object') return null
  const h5Access = (value as Record<string, unknown>).h5Access
  if (!h5Access || typeof h5Access !== 'object') return null
  const port = (h5Access as Record<string, unknown>).fixedPort
  if (typeof port !== 'number' || !Number.isInteger(port)) return null
  return port >= MIN_FIXED_PORT && port <= MAX_FIXED_PORT && isBrowserSafePort(port) ? port : null
}

export function readH5FixedPort(env: NodeJS.ProcessEnv = process.env): number | null {
  try {
    const settingsPath = path.join(claudeConfigDir(env), 'cc-haha', 'settings.json')
    return parseH5FixedPort(readFileSync(settingsPath, 'utf-8'))
  } catch {
    return null
  }
}

export function readLastServerPort(env: NodeJS.ProcessEnv = process.env): number | null {
  try {
    const statePath = path.join(claudeConfigDir(env), SERVER_STATE_FILE)
    const state: unknown = JSON.parse(readFileSync(statePath, 'utf-8'))
    if (!state || typeof state !== 'object') return null
    const port = (state as Record<string, unknown>).lastPort
    if (typeof port !== 'number' || !Number.isInteger(port)) return null
    return isBrowserSafePort(port) ? port : null
  } catch {
    return null
  }
}

export function writeLastServerPort(port: number, env: NodeJS.ProcessEnv = process.env): void {
  try {
    const dir = claudeConfigDir(env)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, SERVER_STATE_FILE), `${JSON.stringify({ lastPort: port }, null, 2)}\n`, 'utf-8')
  } catch (error) {
    console.error('[desktop] failed to persist server state', error)
  }
}

/** Preferred ports for the next server start: explicit fixed port first, then the sticky last-used port. */
export function preferredServerPorts(env: NodeJS.ProcessEnv = process.env): number[] {
  const ports: number[] = []
  const fixedPort = readH5FixedPort(env)
  if (fixedPort !== null) ports.push(fixedPort)
  const lastPort = readLastServerPort(env)
  if (lastPort !== null && !ports.includes(lastPort)) ports.push(lastPort)
  return ports
}

export async function waitForServer(host: string, port: number, timeoutMs = SERVER_STARTUP_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs
  const healthUrl = `http://${host}:${port}/health`
  let lastError: Error | null = null

  while (Date.now() < deadline) {
    try {
      await assertServerHealth(healthUrl, Math.min(500, Math.max(100, deadline - Date.now())))
      return
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
    await sleep(150)
  }

  // Which failure this is decides what the user can do about it: a port that
  // never opened means the sidecar is still before its bind, while an open port
  // with a silent /health means the event loop is busy (typically a local index
  // rebuild). Collapsing both into one message sent every reader of #1746 down
  // the wrong path.
  throw new Error(formatSidecarStartupTimeout({
    listening: await isPortListening(host, port),
    host,
    port,
    healthUrl,
    timeoutMs,
    lastProbeError: lastError?.message,
  }))
}

/** Best-effort TCP connect probe: distinguishes "not bound yet" from "busy". */
async function isPortListening(host: string, port: number): Promise<boolean> {
  return await new Promise<boolean>(resolve => {
    const socket = net.connect({ host, port })
    const settle = (listening: boolean) => {
      socket.removeAllListeners()
      socket.destroy()
      resolve(listening)
    }
    socket.setTimeout(500, () => settle(false))
    socket.once('connect', () => settle(true))
    socket.once('error', () => settle(false))
  })
}

async function assertServerHealth(healthUrl: string, timeoutMs: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const request = http.get(healthUrl, {
      agent: false,
      headers: {
        Accept: 'application/json',
        Connection: 'close',
      },
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => chunks.push(Buffer.from(chunk)))
      response.on('error', reject)
      response.on('end', () => {
        if (response.statusCode === undefined || response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`healthcheck returned ${response.statusCode ?? 'no status'}`))
          return
        }

        const contentType = response.headers['content-type'] ?? ''
        if (!contentType.toLowerCase().includes('application/json')) {
          reject(new Error(`healthcheck returned non-JSON response from ${healthUrl}`))
          return
        }

        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
          if (!body || typeof body !== 'object' || !('status' in body) || body.status !== 'ok') {
            reject(new Error(`healthcheck returned invalid response from ${healthUrl}`))
            return
          }
          resolve()
        } catch {
          reject(new Error(`healthcheck returned invalid response from ${healthUrl}`))
        }
      })
    })
    request.setTimeout(timeoutMs, () => {
      request.destroy(new Error(`healthcheck timed out after ${timeoutMs}ms`))
    })
    request.on('error', reject)
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function pushStartupLog(logs: string[], line: string) {
  const trimmed = sanitizeHostDiagnostic(line, os.homedir())
  if (!trimmed) return
  if (logs.length >= SERVER_STARTUP_LOG_LIMIT) logs.shift()
  logs.push(trimmed)
}

export function appendHostDiagnostic(
  filePath: string | undefined,
  line: string,
  { homeDir = os.homedir() }: { homeDir?: string } = {},
): void {
  if (areStorageWritesFrozen() || !filePath) return
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`
  let tempDescriptor: number | undefined
  try {
    const sanitized = sanitizeHostDiagnostic(line, homeDir)
    if (!sanitized) return
    const diagnosticsDir = path.dirname(filePath)
    ensurePrivateHostDiagnosticsDirectory(diagnosticsDir)
    assertRegularHostDiagnosticsFileOrMissing(filePath)
    const existing = readHostDiagnosticsTail(filePath)
    const lines = existing.trimEnd()
      ? existing.trimEnd().split('\n').map(entry => sanitizeHostDiagnostic(entry, homeDir)).filter(Boolean)
      : []
    lines.push(sanitized)
    const boundedLines: string[] = []
    let retainedBytes = 0
    for (const entry of lines.slice(-HOST_DIAGNOSTICS_LINE_LIMIT).reverse()) {
      const entryBytes = Buffer.byteLength(entry, 'utf-8') + 1
      if (retainedBytes + entryBytes > HOST_DIAGNOSTICS_BYTE_LIMIT) break
      boundedLines.unshift(entry)
      retainedBytes += entryBytes
    }
    const noFollow = process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW
    tempDescriptor = openSync(
      tempPath,
      fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | noFollow,
      0o600,
    )
    if (!fstatSync(tempDescriptor).isFile()) {
      throw new Error(`Refusing non-regular Electron diagnostics file: ${tempPath}`)
    }
    if (process.platform !== 'win32') fchmodSync(tempDescriptor, 0o600)
    writeFileSync(tempDescriptor, `${boundedLines.join('\n')}\n`, 'utf-8')
    closeSync(tempDescriptor)
    tempDescriptor = undefined
    ensurePrivateHostDiagnosticsDirectory(diagnosticsDir)
    assertRegularHostDiagnosticsFileOrMissing(filePath)
    renameSync(tempPath, filePath)
  } catch {
    if (tempDescriptor !== undefined) {
      try {
        closeSync(tempDescriptor)
      } catch {
        // Best-effort cleanup must not mask the original diagnostics failure.
      }
    }
    try {
      rmSync(tempPath, { force: true })
    } catch {
      // Best-effort cleanup must not mask the original diagnostics failure.
    }
    console.error('[desktop] failed to persist Electron host diagnostics')
  }
}

function ensurePrivateHostDiagnosticsDirectory(directory: string): void {
  const parent = path.dirname(directory)
  const rootBoundary = path.basename(directory) === 'diagnostics' &&
      path.basename(parent) === 'cc-haha'
    ? path.dirname(parent)
    : parent
  mkdirSync(rootBoundary, { recursive: true, mode: 0o700 })
  const boundaryStats = lstatSync(rootBoundary)
  if (
    (!boundaryStats.isDirectory() && !boundaryStats.isSymbolicLink()) ||
    (boundaryStats.isSymbolicLink() && !statSync(rootBoundary).isDirectory())
  ) {
    throw new Error(`Refusing non-directory Electron diagnostics root: ${rootBoundary}`)
  }
  const rootRealPath = realpathSync(rootBoundary)
  const relative = path.relative(rootBoundary, directory)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Refusing Electron diagnostics directory outside its managed root: ${directory}`)
  }

  let current = rootBoundary
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment)
    let stats
    try {
      stats = lstatSync(current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      try {
        mkdirSync(current, { mode: 0o700 })
      } catch (mkdirError) {
        if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError
      }
      stats = lstatSync(current)
    }
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link for Electron diagnostics directory: ${current}`)
    }
    if (!stats.isDirectory()) {
      throw new Error(`Refusing non-directory Electron diagnostics path: ${current}`)
    }
    const currentRealPath = realpathSync(current)
    const realRelative = path.relative(rootRealPath, currentRealPath)
    if (
      realRelative === '..' ||
      realRelative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(realRelative)
    ) {
      throw new Error(`Refusing Electron diagnostics directory outside its managed root: ${current}`)
    }
  }

  const finalStats = lstatSync(directory)
  if (finalStats.isSymbolicLink() || !finalStats.isDirectory()) {
    throw new Error(`Refusing unsafe Electron diagnostics directory: ${directory}`)
  }
  if (process.platform !== 'win32') {
    const descriptor = openSync(
      directory,
      fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW,
    )
    try {
      if (!fstatSync(descriptor).isDirectory()) {
        throw new Error(`Refusing non-directory Electron diagnostics path: ${directory}`)
      }
      fchmodSync(descriptor, 0o700)
    } finally {
      closeSync(descriptor)
    }
  }
}

function assertRegularHostDiagnosticsFileOrMissing(filePath: string): void {
  try {
    const stats = lstatSync(filePath)
    if (stats.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link for Electron diagnostics file: ${filePath}`)
    }
    if (!stats.isFile()) {
      throw new Error(`Refusing non-regular Electron diagnostics file: ${filePath}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

function readHostDiagnosticsTail(filePath: string): string {
  let descriptor: number | undefined
  try {
    const noFollow = process.platform === 'win32' ? 0 : fsConstants.O_NOFOLLOW
    descriptor = openSync(filePath, fsConstants.O_RDONLY | noFollow)
    const size = fstatSync(descriptor).size
    const length = Math.min(size, HOST_DIAGNOSTICS_BYTE_LIMIT)
    const buffer = Buffer.alloc(length)
    const bytesRead = readSync(descriptor, buffer, 0, length, size - length)
    const tail = buffer.subarray(0, bytesRead).toString('utf-8')
    if (size <= length) return tail
    const firstNewline = tail.indexOf('\n')
    return firstNewline >= 0 ? tail.slice(firstNewline + 1) : ''
  } catch {
    return ''
  } finally {
    if (descriptor !== undefined) closeSync(descriptor)
  }
}

export function sanitizeHostDiagnostic(line: string, homeDir = os.homedir()): string {
  let sanitized = redactDiagnosticText(line)
    .replace(/[\r\n]+/g, ' ')
    .replace(/https?:\/\/[^\s<>"')\]}]+/gi, candidate => sanitizeUrlUserinfo(candidate))
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(
      /\b((?:(?:[a-z0-9]+_)*(?:api[_-]?key|auth[_-]?token|access[_-]?token|refresh[_-]?token|session[_-]?token|password|secret))\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      '$1[REDACTED]',
    )
    .replace(/\b(?:sk-(?:ant-api03-|proj-)?|ghp_|cch_srv_|cch_pair_)[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .trimEnd()
  if (homeDir) sanitized = sanitized.replaceAll(homeDir, '[HOME]')
  return truncateUtf8(sanitized, HOST_DIAGNOSTICS_LINE_BYTE_LIMIT)
}

function truncateUtf8(value: string, maxBytes: number): string {
  const buffer = Buffer.from(value, 'utf-8')
  if (buffer.byteLength <= maxBytes) return value
  return buffer.subarray(0, maxBytes).toString('utf-8').replace(/\uFFFD$/, '')
}

function sanitizeUrlUserinfo(candidate: string): string {
  try {
    const url = new URL(candidate)
    if (!url.username && !url.password) return candidate
    return `${url.protocol}//[REDACTED]@${url.host}${url.pathname}${url.search}${url.hash}`
  } catch {
    return '[REDACTED_URL]'
  }
}

export function formatStartupError(message: string, logs: string[]): string {
  const logText = logs.length > 0
    ? logs.join('\n')
    : 'No server stdout/stderr was captured before startup failed.'
  return `${message}\n\nRecent server logs:\n${logText}`
}

export function clearProxyEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...baseEnv }
  for (const key of PROXY_ENV_KEYS) delete env[key]
  delete env[SYSTEM_PROXY_BRIDGE_ENV]
  delete env[SYSTEM_PROXY_ERROR_ENV]
  const noProxy = mergeLoopbackNoProxy(env.no_proxy || env.NO_PROXY)
  return { ...env, NO_PROXY: noProxy, no_proxy: noProxy }
}

export function withSystemProxyBridgeEnv(
  baseEnv: NodeJS.ProcessEnv,
  bridgeUrl: string,
): NodeJS.ProcessEnv {
  return {
    ...clearProxyEnv(baseEnv),
    [SYSTEM_PROXY_BRIDGE_ENV]: bridgeUrl,
  }
}

export function withSystemProxyErrorEnv(
  baseEnv: NodeJS.ProcessEnv,
  error: unknown,
): NodeJS.ProcessEnv {
  const message = error instanceof Error ? error.message : String(error)
  const sanitized = sanitizeHostDiagnostic(message).replace(/\s+/g, ' ').trim()
    || 'unknown bridge startup error'
  return {
    ...clearProxyEnv(baseEnv),
    [SYSTEM_PROXY_ERROR_ENV]: `System proxy bridge unavailable: ${sanitized}`,
  }
}

export function withAdapterProxyBridgeEnv(
  baseEnv: NodeJS.ProcessEnv,
  bridgeUrl: string,
): NodeJS.ProcessEnv {
  const env = clearProxyEnv(baseEnv)
  return {
    ...env,
    HTTP_PROXY: bridgeUrl,
    HTTPS_PROXY: bridgeUrl,
    http_proxy: bridgeUrl,
    https_proxy: bridgeUrl,
    ALL_PROXY: bridgeUrl,
    all_proxy: bridgeUrl,
  }
}

function mergeLoopbackNoProxy(existing: string | undefined): string {
  const entries = (existing ?? '')
    .split(/[,\s]+/)
    .map(entry => entry.trim())
    .filter(Boolean)
  // A wildcard already includes loopback. Keep it standalone so sidecar and
  // adapter proxy clients retain its bypass-all meaning.
  if (entries.includes('*')) return '*'
  const lowerEntries = new Set(entries.map(entry => entry.toLowerCase()))

  for (const entry of LOOPBACK_NO_PROXY_ENTRIES) {
    if (!lowerEntries.has(entry.toLowerCase())) entries.push(entry)
  }

  return entries.join(',')
}

// The agent's PowerShellTool reads this env var to honor the user's chosen shell
// (mirrors src/utils/shell/powershellDetection.ts). Without it the agent would
// re-autodetect PowerShell instead of using the shell the user picked in the UI.
export const POWERSHELL_PATH_OVERRIDE_ENV = 'CLAUDE_CODE_POWERSHELL_PATH'

/**
 * Map a resolved Windows shell path to a PowerShell override for the sidecar env.
 * Returns the path only on Windows when it points at pwsh/powershell, so that a
 * cmd.exe or non-PowerShell custom shell selection does not get misreported as a
 * PowerShell override. Matches the consumer's isPowerShellExecutablePath check.
 */
export function windowsPowerShellOverride(
  shellPath: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (platform !== 'win32') return null
  const trimmed = shellPath?.trim()
  if (!trimmed) return null
  const base = trimmed.split(/[\\/]/).pop()?.toLowerCase().replace(/\.exe$/, '')
  return base === 'pwsh' || base === 'powershell' ? trimmed : null
}

export function buildSidecarEnv(baseEnv: NodeJS.ProcessEnv, h5DistDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    CLAUDE_H5_AUTO_PUBLIC_URL: '1',
    CLAUDE_H5_DIST_DIR: h5DistDir,
  }
  const configDir = baseEnv.CLAUDE_CONFIG_DIR
  if (configDir) {
    const cacheDir = path.join(configDir, 'Cache')
    mkdirSync(cacheDir, { recursive: true })
    env.CLAUDE_CONFIG_DIR = configDir
    env.XDG_CACHE_HOME = cacheDir
  }
  return env
}

export function createServerPlan({
  desktopRoot,
  appRoot,
  port,
  bindHost = SERVER_BIND_HOST,
  h5DistDir = path.join(desktopRoot, 'dist'),
  env = process.env,
}: {
  desktopRoot: string
  appRoot: string
  port: number
  bindHost?: string
  h5DistDir?: string
  env?: NodeJS.ProcessEnv
}): SidecarPlan {
  return {
    command: resolveSidecarExecutable(desktopRoot),
    args: ['server', '--app-root', appRoot, '--host', bindHost, '--port', String(port)],
    env: buildSidecarEnv(withBundledRipgrepPath(env, desktopRoot), h5DistDir),
  }
}

/** IM adapters the sidecar can start; mirrors `ADAPTERS` in claude-sidecar.ts. */
export const ADAPTER_FLAGS = [
  '--feishu',
  '--telegram',
  '--wechat',
  '--dingtalk',
  '--whatsapp',
  '--wecom',
  '--qq',
  '--slack',
] as const

export type AdapterFlag = (typeof ADAPTER_FLAGS)[number]

export function createAdapterPlan({
  desktopRoot,
  appRoot,
  serverUrl,
  flag,
  h5DistDir = path.join(desktopRoot, 'dist'),
  env = process.env,
}: {
  desktopRoot: string
  appRoot: string
  serverUrl: string
  flag: AdapterFlag
  h5DistDir?: string
  env?: NodeJS.ProcessEnv
}): SidecarPlan {
  return {
    command: resolveSidecarExecutable(desktopRoot),
    args: ['adapters', '--app-root', appRoot, flag],
    env: {
      ...buildSidecarEnv(withBundledRipgrepPath(env, desktopRoot), h5DistDir),
      ADAPTER_SERVER_URL: httpToWebSocketUrl(serverUrl),
    },
  }
}

// Synchronous spawn errors that mean the sidecar file exists but the OS refused
// to run it (Node reports EACCES/ENOENT asynchronously instead). On Windows
// EFTYPE is ERROR_BAD_EXE_FORMAT: a truncated or replaced binary, typically
// left by an interrupted install or a security tool (#1486).
const UNEXECUTABLE_SIDECAR_ERROR_CODES = new Set(['EFTYPE', 'ENOEXEC', 'EPERM', 'EBUSY', 'UNKNOWN'])

export function spawnSidecar(plan: SidecarPlan, deps: SpawnSidecarDeps = {}): SidecarChild {
  const exists = deps.existsSyncFn ?? existsSync
  if (!exists(plan.command)) {
    throw new Error(`Electron sidecar binary not found: ${plan.command}. Run "cd desktop && bun run build:sidecars" first.`)
  }
  try {
    return (deps.spawnFn ?? spawn)(plan.command, plan.args, {
      env: plan.env,
      stdio: [plan.env.CC_HAHA_MIGRATION_CONTROL === '1' && plan.args[0] === 'adapters' ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    }) as SidecarChild
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (typeof code !== 'string' || !UNEXECUTABLE_SIDECAR_ERROR_CODES.has(code)) throw error
    throw new Error(
      `Electron sidecar could not be executed (${code}): ${plan.command}. The file may be damaged, incomplete, or blocked by security software. Reinstall cc-haha with the full installer, and allow its install directory in your security software if this keeps happening.`,
      { cause: error },
    )
  }
}

export type KillSidecarDeps = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  spawnAsync?: typeof spawn
  spawnSyncFn?: typeof spawnSync
}

function getWindowsEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const normalizedName = name.toLowerCase()
  return Object.entries(env)
    .find(([key, value]) => key.toLowerCase() === normalizedName && value)?.[1]
}

export function resolveWindowsTaskkillExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = getWindowsEnv(env, 'SystemRoot') ?? getWindowsEnv(env, 'windir')
  return systemRoot
    ? path.win32.join(systemRoot, 'System32', 'taskkill.exe')
    : 'taskkill.exe'
}

function fallbackToDirectSidecarKill(child: SidecarChild, error: unknown) {
  console.error('[desktop] taskkill failed; falling back to direct sidecar termination', error)
  try {
    child.kill()
  } catch (fallbackError) {
    console.error('[desktop] direct sidecar termination failed', fallbackError)
  }
}

/**
 * Terminate a sidecar process. On Windows we shell out to `taskkill /T` to also
 * reap the child process tree (the Bun sidecar spawns workers). Pass `sync=true`
 * during app shutdown so the kill completes before the process exits — otherwise
 * the async `taskkill` is fire-and-forget and can leave orphaned processes.
 */
export function killSidecar(child: SidecarChild, sync = false, deps: KillSidecarDeps = {}) {
  const platform = deps.platform ?? process.platform
  if (platform === 'win32' && child.pid) {
    const command = resolveWindowsTaskkillExecutable(deps.env)
    const args = ['/F', '/T', '/PID', String(child.pid)]
    const options = { stdio: 'ignore', windowsHide: true } as const
    if (sync) {
      try {
        const result = (deps.spawnSyncFn ?? spawnSync)(command, args, options)
        if (result.error) fallbackToDirectSidecarKill(child, result.error)
      } catch (error) {
        fallbackToDirectSidecarKill(child, error)
      }
    } else {
      try {
        const killer = (deps.spawnAsync ?? spawn)(command, args, options)
        killer.once('error', error => fallbackToDirectSidecarKill(child, error))
      } catch (error) {
        fallbackToDirectSidecarKill(child, error)
      }
    }
    return
  }
  child.kill()
}
