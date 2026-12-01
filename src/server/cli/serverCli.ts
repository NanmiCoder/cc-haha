import { randomBytes } from 'node:crypto'
import * as os from 'node:os'
import QRCode from 'qrcode'
import { LOCAL_ACCESS_TOKEN_ENV } from '../localAccessAuth.js'
import {
  SERVER_ADMIN_TOKEN_ENV,
  ServerAdminAuthService,
  getServerAuthFilePath,
} from '../services/serverAdminAuthService.js'
import { startManagedAdapters } from '../services/serverAdapterSupervisor.js'
import {
  SERVER_PUBLIC_URL_ENV,
  buildServerConnectUri,
  collectReachableServerAddresses,
  hasOnlyPrivateOrContainerAddresses,
  normalizePublicServerUrl,
  resolveConfiguredPublicServerUrl,
  serverPairingService,
} from '../services/serverPairingService.js'
import {
  SERVER_MODE_ENV,
  SERVER_NO_ADAPTERS_ENV,
  WORKSPACE_ROOTS_ENV,
  getDiscoverableWorkspaceRoots,
} from '../services/serverRuntimeMode.js'

export type ServerCliIo = {
  stdout: (line: string) => void
  stderr: (line: string) => void
  fetchFn?: typeof fetch
  env?: NodeJS.ProcessEnv
}

const DEFAULT_IO: ServerCliIo = {
  stdout: (line) => console.log(line),
  stderr: (line) => console.error(line),
}

function readFlagValue(args: readonly string[], flag: string): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === flag) return args[i + 1]
    if (arg?.startsWith(`${flag}=`)) return arg.slice(flag.length + 1)
  }
  return undefined
}

function collectFlagValues(args: readonly string[], flag: string): string[] {
  const values: string[] = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === flag && args[i + 1]) {
      values.push(args[i + 1]!)
      i += 1
    } else if (arg?.startsWith(`${flag}=`)) {
      const value = arg.slice(flag.length + 1).trim()
      if (value) values.push(value)
    }
  }
  return values
}

function hasFlag(args: readonly string[], ...flags: string[]): boolean {
  return args.some((arg) => flags.includes(arg))
}

export function formatServerCliHelp(): string {
  return [
    'Usage: claude-haha server <command> [options]',
    '',
    'Commands:',
    '  start                  Start standalone CC-Haha Server (headless/remote mode)',
    '  pair                   Generate a 5-minute one-time pairing connect string & QR',
    '  status                 Check server health, capabilities, and configured tokens',
    '  token create           Create a new remote-desktop administrator token',
    '  token list             List configured administrator tokens (metadata only)',
    '  token revoke <id>      Revoke an administrator token by ID or unique prefix',
    '',
    'Start Options:',
    '  --host <host>          Bind address (default: SERVER_HOST or 0.0.0.0)',
    '  --port <port>          Listen port (default: SERVER_PORT or 3456)',
    '  --public-url <url>     Advertised public/domain URL for connect URIs (or CC_HAHA_PUBLIC_URL)',
    '  --workspace-root <dir> Allow browsing an additional workspace directory (repeatable)',
    '  --pair                 Always generate a fresh one-time pairing code on startup',
    '  --no-adapters          Do not supervise configured IM adapter processes',
    '  --cli-path <path>      Override spawned Claude CLI binary path',
    '',
    'Pair, Token & Status Options:',
    '  --name <label>         Display name for `token create` (default: "default")',
    '  --url <base-url>       Target server URL for `status` / `pair` (default: http://127.0.0.1:3456)',
    '  --public-url <url>     Override public/domain URL embedded in pairing connect URI',
    '  --ttl <seconds>        Pairing code lifetime in seconds (30-900, default: 300)',
    '  --token <bearer>       Admin bearer token when querying a running server',
    '  --no-qr                Omit terminal QR code output',
    '  --json                 Print machine-readable JSON output',
  ].join('\n')
}

export async function runServerCli(
  rawArgs: readonly string[],
  io: ServerCliIo = DEFAULT_IO,
): Promise<number> {
  const env = io.env ?? process.env
  const subcommand = rawArgs[0]

  if (!subcommand || subcommand === 'help' || subcommand === '--help' || subcommand === '-h') {
    io.stdout(formatServerCliHelp())
    return 0
  }

  if (subcommand === 'token') {
    return runTokenSubcommand(rawArgs.slice(1), io, env)
  }

  if (subcommand === 'pair') {
    return runPairSubcommand(rawArgs.slice(1), io, env)
  }

  if (subcommand === 'status') {
    return runStatusSubcommand(rawArgs.slice(1), io, env)
  }

  if (subcommand === 'start') {
    return runStartSubcommand(rawArgs.slice(1), io, env)
  }

  io.stderr(`Unknown server command: "${subcommand}"\n\n${formatServerCliHelp()}`)
  return 1
}

async function runTokenSubcommand(
  args: readonly string[],
  io: ServerCliIo,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const action = args[0]
  const jsonOutput = hasFlag(args, '--json')
  const authService = new ServerAdminAuthService(env)

  if (!action || action === 'help' || action === '--help' || action === '-h') {
    io.stdout(formatServerCliHelp())
    return 0
  }

  if (action === 'create') {
    const name = readFlagValue(args.slice(1), '--name')
    const { token, record } = await authService.createToken(name)
    if (jsonOutput) {
      io.stdout(JSON.stringify({ ok: true, token, record }, null, 2))
    } else {
      io.stdout(`Created administrator token "${record.name}" (${record.id}):`)
      io.stdout('')
      io.stdout(`  ${token}`)
      io.stdout('')
      io.stdout('Save this token now — only its SHA-256 hash is stored on disk.')
    }
    return 0
  }

  if (action === 'list') {
    const { envTokenConfigured, tokens } = await authService.listTokens()
    if (jsonOutput) {
      io.stdout(JSON.stringify({
        ok: true,
        authFile: getServerAuthFilePath(env),
        envTokenConfigured,
        tokens,
      }, null, 2))
    } else {
      io.stdout(`Auth file: ${getServerAuthFilePath(env)}`)
      io.stdout(`Env token (${SERVER_ADMIN_TOKEN_ENV}): ${envTokenConfigured ? 'configured' : 'not set'}`)
      if (tokens.length === 0) {
        io.stdout('Stored tokens: none')
      } else {
        io.stdout(`Stored tokens (${tokens.length}):`)
        for (const item of tokens) {
          const used = item.lastUsedAt ? `last used ${item.lastUsedAt}` : 'never used'
          io.stdout(`  - ${item.id}  [${item.name}]  ${item.tokenPreview}  created ${item.createdAt} (${used})`)
        }
      }
    }
    return 0
  }

  if (action === 'revoke') {
    const idArg = args.slice(1).find((item) => !item.startsWith('-'))
    if (!idArg) {
      io.stderr('Usage: claude-haha server token revoke <id>')
      return 1
    }
    try {
      const revoked = await authService.revokeToken(idArg)
      if (jsonOutput) {
        io.stdout(JSON.stringify({ ok: true, revoked }, null, 2))
      } else {
        io.stdout(`Revoked administrator token "${revoked.name}" (${revoked.id})`)
      }
      return 0
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (jsonOutput) {
        io.stdout(JSON.stringify({ ok: false, error: message }))
      } else {
        io.stderr(`Error: ${message}`)
      }
      return 1
    }
  }

  io.stderr(`Unknown token command: "${action}"`)
  return 1
}

async function renderTerminalQr(text: string): Promise<string | null> {
  try {
    return await QRCode.toString(text, { type: 'terminal', small: true })
  } catch {
    return null
  }
}

async function runPairSubcommand(
  args: readonly string[],
  io: ServerCliIo,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  if (hasFlag(args, '--help', '-h')) {
    io.stdout(formatServerCliHelp())
    return 0
  }

  const jsonOutput = hasFlag(args, '--json')
  const noQr = hasFlag(args, '--no-qr')
  const port = env.SERVER_PORT?.trim() || '3456'
  const rawUrl = readFlagValue(args, '--url') || `http://127.0.0.1:${port}`
  const baseUrl = rawUrl.replace(/\/+$/, '')
  const publicUrlFlag = readFlagValue(args, '--public-url')
  let publicUrl: string | null = resolveConfiguredPublicServerUrl(env)
  if (publicUrlFlag !== undefined) {
    const normalized = normalizePublicServerUrl(publicUrlFlag)
    if (!normalized) {
      const msg = `Invalid --public-url: "${publicUrlFlag}" (expected http:// or https:// URL without query/hash)`
      if (jsonOutput) {
        io.stdout(JSON.stringify({ ok: false, error: msg }))
      } else {
        io.stderr(msg)
      }
      return 1
    }
    publicUrl = normalized
  }
  const ttlRaw = readFlagValue(args, '--ttl')
  const ttlSeconds = ttlRaw ? Number.parseInt(ttlRaw, 10) : undefined
  const fetchImpl = io.fetchFn ?? fetch
  const explicitToken = readFlagValue(args, '--token') || env[SERVER_ADMIN_TOKEN_ENV]?.trim() || null

  const authService = new ServerAdminAuthService(env)
  let bearerToken = explicitToken
  let ephemeralTokenId: string | null = null

  try {
    if (!bearerToken) {
      const created = await authService.createToken('__cli-pair-ephemeral__')
      bearerToken = created.token
      ephemeralTokenId = created.record.id
    }

    const res = await fetchImpl(`${baseUrl}/api/server-pair/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bearerToken}`,
      },
      body: JSON.stringify({
        ...(ttlSeconds && Number.isFinite(ttlSeconds) ? { ttlSeconds } : {}),
        ...(publicUrl ? { publicUrl, baseUrl: publicUrl } : {}),
      }),
      signal: AbortSignal.timeout(5_000),
    })

    const body = await res.json().catch(() => null) as Record<string, unknown> | null
    if (!res.ok || !body?.ok) {
      const message = typeof body?.error === 'string'
        ? body.error
        : `Server returned HTTP ${res.status}`
      if (jsonOutput) {
        io.stdout(JSON.stringify({ ok: false, error: message }))
      } else {
        io.stderr(`Failed to generate pairing code from ${baseUrl}: ${message}`)
      }
      return 1
    }

    if (jsonOutput) {
      io.stdout(JSON.stringify(body, null, 2))
      return 0
    }

    const code = String(body.code ?? '')
    const ttl = Number(body.ttlSeconds ?? 300)
    const connectUri = String(body.connectUri ?? '')
    const connectUrls = Array.isArray(body.connectUrls)
      ? body.connectUrls as Array<{ kind?: string; url?: string; connectUri?: string }>
      : []

    io.stdout('========================================================================')
    io.stdout('[CC-Haha Server] One-Time Desktop Pairing (valid for ' + Math.round(ttl / 60) + ' min):')
    io.stdout('')
    io.stdout(`  Pairing Code:  ${code}`)
    if (connectUrls.length > 0) {
      io.stdout('')
      io.stdout('  Paste ONE line into CC-Haha Desktop -> Settings -> Server Connection:')
      for (const entry of connectUrls.slice(0, 3)) {
        const tag =
          entry.kind === 'public'
            ? 'Public   '
            : entry.kind === 'tailscale'
              ? 'Tailscale'
              : entry.kind === 'lan'
                ? 'LAN      '
                : 'Address  '
        io.stdout(`    [${tag}] ${entry.connectUri ?? entry.url ?? ''}`)
      }
    } else if (connectUri) {
      io.stdout(`  Connect URI:   ${connectUri}`)
    }
    const onlyPrivateAddresses =
      body.onlyPrivateAddresses === true ||
      (!publicUrl && !body.publicUrl && connectUrls.length > 0 && connectUrls.every((entry) => entry.kind === 'lan'))
    if (onlyPrivateAddresses) {
      io.stdout('')
      io.stdout('  [Notice] Only private LAN / Docker bridge IP(s) detected.')
      io.stdout('  For cloud servers (Tencent Cloud / Alibaba Cloud / VPS) or Docker,')
      io.stdout('  pass your domain or public address via --public-url or CC_HAHA_PUBLIC_URL:')
      io.stdout('    claude-haha server pair --public-url https://your-domain.example')
    }
    if (!noQr && connectUri) {
      const qr = await renderTerminalQr(connectUri)
      if (qr) {
        io.stdout('')
        io.stdout(qr.trimEnd())
      }
    }
    io.stdout('========================================================================')
    return 0
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (jsonOutput) {
      io.stdout(JSON.stringify({ ok: false, url: baseUrl, error: message }))
    } else {
      io.stderr(`Server unreachable at ${baseUrl}: ${message}`)
    }
    return 1
  } finally {
    if (ephemeralTokenId) {
      await authService.revokeToken(ephemeralTokenId).catch(() => undefined)
    }
  }
}

async function runStatusSubcommand(
  args: readonly string[],
  io: ServerCliIo,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const jsonOutput = hasFlag(args, '--json')
  const port = env.SERVER_PORT?.trim() || '3456'
  const rawUrl = readFlagValue(args, '--url') || `http://127.0.0.1:${port}`
  const baseUrl = rawUrl.replace(/\/+$/, '')
  const token = readFlagValue(args, '--token') || env[SERVER_ADMIN_TOKEN_ENV]?.trim() || null
  const fetchImpl = io.fetchFn ?? fetch
  const authService = new ServerAdminAuthService(env)
  const tokenSummary = await authService.listTokens().catch(() => ({
    envTokenConfigured: authService.hasEnvToken(),
    tokens: [],
  }))

  try {
    const healthRes = await fetchImpl(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(5_000),
    })
    const healthBody = await healthRes.json().catch(() => null) as Record<string, unknown> | null
    let statusBody: Record<string, unknown> | null = null
    if (healthRes.ok) {
      const headers: Record<string, string> = {}
      if (token) headers.Authorization = `Bearer ${token}`
      const statusRes = await fetchImpl(`${baseUrl}/api/status`, {
        headers,
        signal: AbortSignal.timeout(5_000),
      }).catch(() => null)
      if (statusRes?.ok) {
        statusBody = await statusRes.json().catch(() => null) as Record<string, unknown> | null
      }
    }

    const report = {
      ok: healthRes.ok && healthBody?.status === 'ok',
      url: baseUrl,
      health: healthBody,
      status: statusBody,
      auth: {
        authFile: getServerAuthFilePath(env),
        envTokenConfigured: tokenSummary.envTokenConfigured,
        storedTokenCount: tokenSummary.tokens.length,
      },
    }

    if (jsonOutput) {
      io.stdout(JSON.stringify(report, null, 2))
    } else {
      io.stdout(`Server URL:      ${baseUrl}`)
      io.stdout(`Health:          ${report.ok ? 'online' : `unhealthy (${healthRes.status})`}`)
      if (statusBody) {
        io.stdout(`Version:         ${String(statusBody.version ?? 'unknown')}`)
        io.stdout(`Mode:            ${String(statusBody.serverMode ?? healthBody?.serverMode ?? 'unknown')}`)
        io.stdout(`Auth Identity:   ${String(statusBody.authKind ?? 'unknown')}`)
        const hostInfo = statusBody.hostInfo as Record<string, unknown> | undefined
        if (hostInfo) {
          io.stdout(`Host:            ${String(hostInfo.hostname ?? '')} (${String(hostInfo.platform ?? '')}/${String(hostInfo.arch ?? '')})`)
        }
      }
      io.stdout(`Admin Tokens:    ${tokenSummary.tokens.length} stored, env=${tokenSummary.envTokenConfigured ? 'set' : 'unset'}`)
    }
    return report.ok ? 0 : 1
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (jsonOutput) {
      io.stdout(JSON.stringify({
        ok: false,
        url: baseUrl,
        error: message,
        auth: {
          authFile: getServerAuthFilePath(env),
          envTokenConfigured: tokenSummary.envTokenConfigured,
          storedTokenCount: tokenSummary.tokens.length,
        },
      }, null, 2))
    } else {
      io.stderr(`Server unreachable at ${baseUrl}: ${message}`)
      io.stderr(`Admin Tokens: ${tokenSummary.tokens.length} stored, env=${tokenSummary.envTokenConfigured ? 'set' : 'unset'}`)
    }
    return 1
  }
}

async function runStartSubcommand(
  args: readonly string[],
  io: ServerCliIo,
  env: NodeJS.ProcessEnv,
): Promise<number> {
  if (hasFlag(args, '--help', '-h')) {
    io.stdout(formatServerCliHelp())
    return 0
  }

  const host = readFlagValue(args, '--host') || env.SERVER_HOST?.trim() || '0.0.0.0'
  const portRaw = readFlagValue(args, '--port') || env.SERVER_PORT?.trim() || '3456'
  const port = Number.parseInt(portRaw, 10)
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    io.stderr(`Invalid server port: ${portRaw}`)
    return 1
  }

  const cliPath = readFlagValue(args, '--cli-path')
  if (cliPath) env.CLAUDE_CLI_PATH = cliPath

  const publicUrlFlag = readFlagValue(args, '--public-url')
  let publicUrl = resolveConfiguredPublicServerUrl(env)
  if (publicUrlFlag !== undefined) {
    const normalized = normalizePublicServerUrl(publicUrlFlag)
    if (!normalized) {
      io.stderr(`Invalid --public-url: "${publicUrlFlag}" (expected http:// or https:// URL without query/hash)`)
      return 1
    }
    publicUrl = normalized
    env[SERVER_PUBLIC_URL_ENV] = normalized
  }

  const workspaceRoots = collectFlagValues(args, '--workspace-root')
  if (workspaceRoots.length > 0) {
    const existing = env[WORKSPACE_ROOTS_ENV]?.trim()
    env[WORKSPACE_ROOTS_ENV] = existing
      ? `${existing},${workspaceRoots.join(',')}`
      : workspaceRoots.join(',')
  }

  const disableAdapters =
    hasFlag(args, '--no-adapters') ||
    env[SERVER_NO_ADAPTERS_ENV] === '1'

  env[SERVER_MODE_ENV] = 'remote'
  env.SERVER_HOST = host
  env.SERVER_PORT = String(port)
  env.SERVER_AUTH_REQUIRED = '1'

  if (!env[LOCAL_ACCESS_TOKEN_ENV]?.trim()) {
    env[LOCAL_ACCESS_TOKEN_ENV] = randomBytes(32).toString('base64url')
  }

  const authService = new ServerAdminAuthService(env)
  const bootstrap = await authService.ensureBootstrapToken({
    host,
    serverMode: 'remote',
  })
  if (bootstrap.created) {
    io.stdout('========================================================================')
    io.stdout('[CC-Haha Server] Generated initial administrator token ("bootstrap"):')
    io.stdout('')
    io.stdout(`  ${bootstrap.token}`)
    io.stdout('')
    io.stdout('Copy this token into CC-Haha Desktop -> Settings -> Server Connection.')
    io.stdout('Manage tokens anytime with: claude-haha server token list | create | revoke')
    io.stdout('========================================================================')
  }

  const { startServer } = await import('../index.js')
  const server = startServer(port, host)
  const actualPort = server.port
  const addresses = collectReachableServerAddresses(actualPort, { publicUrl })
  const wantPair = bootstrap.created || hasFlag(args, '--pair')
  const noQr = hasFlag(args, '--no-qr')

  if (addresses.length > 0) {
    io.stdout('[CC-Haha Server] Reachable addresses:')
    for (const entry of addresses.slice(0, 4)) {
      const tag =
        entry.kind === 'public'
          ? 'Public   '
          : entry.kind === 'tailscale'
            ? 'Tailscale'
            : entry.kind === 'lan'
              ? 'LAN      '
              : 'Address  '
      io.stdout(`  [${tag}] ${entry.url}`)
    }
  }

  if (wantPair) {
    const pairing = serverPairingService.createPairingCode({ ttlMs: 10 * 60_000 })
    const hostname = os.hostname()
    const roots = getDiscoverableWorkspaceRoots()
    const defaultWorkDir = roots[1] ?? roots[0] ?? null
    const primaryUrl = publicUrl || addresses[0]?.url || `http://127.0.0.1:${actualPort}`
    const primaryUri = buildServerConnectUri({
      baseUrl: primaryUrl,
      name: hostname,
      defaultWorkDir,
      pairCode: pairing.code,
    })

    io.stdout('========================================================================')
    io.stdout('[CC-Haha Server] Quick Connect (one-time pairing, expires in 10 min):')
    io.stdout('')
    io.stdout('  Paste this single line into CC-Haha Desktop -> Settings -> Server Connection:')
    io.stdout(`  ${primaryUri}`)
    if (addresses.length > 1) {
      for (const extra of addresses.slice(1, 3)) {
        const extraUri = buildServerConnectUri({
          baseUrl: extra.url,
          name: hostname,
          defaultWorkDir,
          pairCode: pairing.code,
        })
        const tag =
          extra.kind === 'public'
            ? 'Public'
            : extra.kind === 'tailscale'
              ? 'Tailscale'
              : extra.kind === 'lan'
                ? 'LAN'
                : 'Alt'
        io.stdout(`  [${tag}] ${extraUri}`)
      }
    }
    if (!publicUrl && hasOnlyPrivateOrContainerAddresses(addresses)) {
      io.stdout('')
      io.stdout('  [Notice] Only private LAN / Docker bridge IP(s) detected.')
      io.stdout('  For cloud servers (Tencent Cloud / Alibaba Cloud / VPS) or Docker,')
      io.stdout('  set CC_HAHA_PUBLIC_URL or run: claude-haha server pair --public-url https://your-domain.example')
    }
    if (!noQr) {
      const qr = await renderTerminalQr(primaryUri)
      if (qr) {
        io.stdout('')
        io.stdout(qr.trimEnd())
      }
    }
    io.stdout('  Need a fresh pairing code later? Run: claude-haha server pair')
    io.stdout('========================================================================')
  }

  if (!disableAdapters) {
    startManagedAdapters({
      serverPort: actualPort,
      localAccessToken: env[LOCAL_ACCESS_TOKEN_ENV]!,
    })
  }

  // Keep standalone server alive until process termination signals handle shutdown.
  await new Promise<void>(() => {})
  return 0
}
