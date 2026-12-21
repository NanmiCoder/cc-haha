import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { formatServerCliHelp, runServerCli } from '../../server/cli/serverCli.js'
import {
  ServerAdminAuthService,
  getServerAuthFilePath,
} from '../../server/services/serverAdminAuthService.js'

describe('claude-haha server CLI subcommands', () => {
  let tempConfigDir: string
  let env: NodeJS.ProcessEnv

  beforeEach(async () => {
    tempConfigDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-server-cli-'))
    env = {
      CLAUDE_CONFIG_DIR: tempConfigDir,
    }
  })

  afterEach(async () => {
    await fs.rm(tempConfigDir, { recursive: true, force: true })
  })

  test('prints server help on --help or empty subcommand', async () => {
    const out: string[] = []
    const err: string[] = []
    const code = await runServerCli(['--help'], {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      env,
    })

    expect(code).toBe(0)
    expect(err).toEqual([])
    expect(out.join('\n')).toBe(formatServerCliHelp())
  })

  test('creates, lists, validates, and revokes named admin tokens storing only SHA-256 hashes', async () => {
    const createOut: string[] = []
    const createCode = await runServerCli(
      ['token', 'create', '--name', 'ubuntu-workstation', '--json'],
      {
        stdout: (line) => createOut.push(line),
        stderr: () => {},
        env,
      },
    )
    expect(createCode).toBe(0)

    const created = JSON.parse(createOut.join('\n')) as {
      ok: boolean
      token: string
      record: { id: string; name: string; tokenHash: string; tokenPreview: string }
    }
    expect(created.ok).toBe(true)
    expect(created.token.startsWith('cch_srv_')).toBe(true)
    expect(created.record.name).toBe('ubuntu-workstation')

    const authFile = getServerAuthFilePath(env)
    const rawOnDisk = await fs.readFile(authFile, 'utf8')
    expect(rawOnDisk).not.toContain(created.token)
    expect(rawOnDisk).toContain(created.record.tokenHash)

    if (process.platform !== 'win32') {
      const stat = await fs.stat(authFile)
      expect(stat.mode & 0o777).toBe(0o600)
    }

    const authService = new ServerAdminAuthService(env)
    expect(await authService.validateToken(created.token)).toBe(true)

    const listOut: string[] = []
    const listCode = await runServerCli(['token', 'list', '--json'], {
      stdout: (line) => listOut.push(line),
      stderr: () => {},
      env,
    })
    expect(listCode).toBe(0)
    const listed = JSON.parse(listOut.join('\n')) as {
      ok: boolean
      tokens: Array<{ id: string; name: string }>
    }
    expect(listed.tokens).toHaveLength(1)
    expect(listed.tokens[0]?.id).toBe(created.record.id)

    const prefix = created.record.id.slice(0, 6)
    const revokeOut: string[] = []
    const revokeCode = await runServerCli(['token', 'revoke', prefix, '--json'], {
      stdout: (line) => revokeOut.push(line),
      stderr: () => {},
      env,
    })
    expect(revokeCode).toBe(0)
    expect(await authService.validateToken(created.token)).toBe(false)

    // Verify background lastUsedAt writes never resurrect concurrently revoked tokens
    for (let i = 0; i < 15; i += 1) {
      const rapid = await authService.createToken(`rapid-${i}`)
      expect(await authService.validateToken(rapid.token)).toBe(true)
      await authService.revokeToken(rapid.record.id)
      expect(await authService.validateToken(rapid.token)).toBe(false)
    }
  })

  test('queries running server health and status via status --json', async () => {
    const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/health')) {
        return new Response(
          JSON.stringify({ status: 'ok', protocolVersion: 1, serverMode: 'remote' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      if (url.endsWith('/api/status')) {
        return new Response(
          JSON.stringify({
            version: '0.9.2',
            protocolVersion: 1,
            serverMode: 'remote',
            authKind: 'remote-desktop',
            hostInfo: { hostname: 'ubuntu-prod', platform: 'linux', arch: 'x64' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }
      return new Response('Not found', { status: 404 })
    }) as typeof fetch

    const out: string[] = []
    const code = await runServerCli(
      ['status', '--url', 'http://127.0.0.1:13456', '--token', 'cch_srv_testtoken1234567890', '--json'],
      {
        stdout: (line) => out.push(line),
        stderr: () => {},
        fetchFn: mockFetch,
        env,
      },
    )

    expect(code).toBe(0)
    const report = JSON.parse(out.join('\n')) as {
      ok: boolean
      status: { authKind: string; hostInfo: { hostname: string } }
    }
    expect(report.ok).toBe(true)
    expect(report.status.authKind).toBe('remote-desktop')
    expect(report.status.hostInfo.hostname).toBe('ubuntu-prod')
  })

  test('rejects unknown subcommands and invalid ports with exit code 1', async () => {
    const err1: string[] = []
    expect(
      await runServerCli(['nope'], {
        stdout: () => {},
        stderr: (line) => err1.push(line),
        env,
      }),
    ).toBe(1)
    expect(err1.join('\n')).toContain('Unknown server command')

    const err2: string[] = []
    expect(
      await runServerCli(['start', '--port', '99999'], {
        stdout: () => {},
        stderr: (line) => err2.push(line),
        env,
      }),
    ).toBe(1)
    expect(err2.join('\n')).toContain('Invalid server port')
  })
})
