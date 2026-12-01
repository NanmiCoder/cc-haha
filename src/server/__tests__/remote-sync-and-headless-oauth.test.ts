import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { startServer } from '../index.js'
import { H5AccessService } from '../services/h5AccessService.js'
import { parseOAuthCallbackInput } from '../services/oauthCallbackParser.js'
import { ServerAdminAuthService } from '../services/serverAdminAuthService.js'
import { SERVER_MODE_ENV, WORKSPACE_ROOTS_ENV } from '../services/serverRuntimeMode.js'

describe('remote sync APIs (providers import, skills upload/delete, MCP preflight) and headless OAuth', () => {
  let tempRoot: string
  let configDir: string
  let workspaceDir: string
  let server: ReturnType<typeof startServer> | null = null
  const savedEnv: Record<string, string | undefined> = {}

  const envKeys = [
    'CLAUDE_CONFIG_DIR',
    'HOME',
    'USERPROFILE',
    SERVER_MODE_ENV,
    WORKSPACE_ROOTS_ENV,
    'SERVER_AUTH_REQUIRED',
    'CC_HAHA_LOCAL_ACCESS_TOKEN',
  ]

  beforeEach(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key]
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-remote-sync-'))
    configDir = path.join(tempRoot, '.claude')
    workspaceDir = path.join(tempRoot, 'workspace')
    await fs.mkdir(configDir, { recursive: true })
    await fs.mkdir(workspaceDir, { recursive: true })

    process.env.HOME = tempRoot
    process.env.USERPROFILE = tempRoot
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env[SERVER_MODE_ENV] = 'remote'
    process.env[WORKSPACE_ROOTS_ENV] = workspaceDir
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'local-internal-sync-secret-987654'
  })

  afterEach(async () => {
    server?.stop(true)
    server = null
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    await fs.rm(tempRoot, { recursive: true, force: true })
  })

  test('parses all OAuth manual/relay callback formats', () => {
    expect(parseOAuthCallbackInput({ code: 'abc', state: 'xyz' })).toEqual({ code: 'abc', state: 'xyz' })
    expect(parseOAuthCallbackInput({ callbackInput: 'code123#state456' })).toEqual({ code: 'code123', state: 'state456' })
    expect(
      parseOAuthCallbackInput({ callbackUrl: 'http://localhost:1455/auth/callback?code=c1&state=s1' }),
    ).toEqual({ code: 'c1', state: 's1' })
    expect(parseOAuthCallbackInput({ callbackInput: 'invalid' })).toBeNull()
  })

  test('supports batch provider import, skill upload/delete, MCP preflight, and headless OAuth while blocking h5-browser', async () => {
    const authService = new ServerAdminAuthService()
    const admin = await authService.createToken('sync-admin')

    server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const adminHeaders = {
      Authorization: `Bearer ${admin.token}`,
      'Content-Type': 'application/json',
    }

    // 0. /api/status advertises headlessOAuth: true
    const statusRes = await fetch(`${baseUrl}/api/status`, { headers: adminHeaders })
    expect(statusRes.status).toBe(200)
    const statusJson = await statusRes.json() as { capabilities: { headlessOAuth: boolean } }
    expect(statusJson.capabilities.headlessOAuth).toBe(true)

    // 1. Batch provider import deduplicates, strips loopback manual proxy, activates first, and sets 0600 mode
    const importRes = await fetch(`${baseUrl}/api/providers/import`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        activateFirst: true,
        stripLocalProxy: true,
        providers: [
          {
            presetId: 'custom',
            name: 'Cloud DeepSeek',
            apiKey: 'sk-deepseek-test-key',
            baseUrl: 'https://api.deepseek.example',
            models: { main: 'deepseek-chat', haiku: 'deepseek-chat', sonnet: 'deepseek-chat', opus: 'deepseek-chat' },
            proxy: { mode: 'manual', url: 'http://127.0.0.1:7890' },
          },
          {
            presetId: 'custom',
            name: 'Cloud DeepSeek',
            apiKey: 'sk-deepseek-test-key',
            baseUrl: 'https://api.deepseek.example/',
            models: { main: 'deepseek-chat', haiku: 'deepseek-chat', sonnet: 'deepseek-chat', opus: 'deepseek-chat' },
          },
        ],
      }),
    })
    expect(importRes.status).toBe(201)
    const importBody = await importRes.json() as {
      imported: Array<{ id: string; name: string; proxy?: { mode: string } }>
      skipped: Array<{ name: string; reason: string }>
      activeProviderId: string | null
    }
    expect(importBody.imported).toHaveLength(1)
    expect(importBody.skipped).toEqual([{ name: 'Cloud DeepSeek', reason: 'duplicate' }])
    expect(importBody.imported[0]?.proxy?.mode).toBe('follow_global')
    expect(importBody.activeProviderId).toBe(importBody.imported[0]?.id)

    if (process.platform !== 'win32') {
      const providersStat = await fs.stat(path.join(configDir, 'cc-haha', 'providers.json'))
      expect(providersStat.mode & 0o777).toBe(0o600)
    }

    // 2. Skill upload (safe files + executable bit + skip/overwrite + path traversal blocked + delete)
    const badSkillRes = await fetch(`${baseUrl}/api/skills/upload`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'evil-skill',
        files: [
          { path: '../escape.txt', contentBase64: Buffer.from('nope').toString('base64') },
          { path: 'SKILL.md', contentBase64: Buffer.from('# Hi').toString('base64') },
        ],
      }),
    })
    expect(badSkillRes.status).toBe(400)

    const uploadRes = await fetch(`${baseUrl}/api/skills/upload`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'demo-remote-skill',
        files: [
          {
            path: 'SKILL.md',
            contentBase64: Buffer.from('---\nname: demo-remote-skill\ndescription: Demo skill\n---\nHello').toString('base64'),
          },
          {
            path: 'scripts/run.sh',
            contentBase64: Buffer.from('#!/usr/bin/env bash\necho ok\n').toString('base64'),
            executable: true,
          },
        ],
      }),
    })
    expect(uploadRes.status).toBe(201)
    const uploadedSkillDir = path.join(configDir, 'skills', 'demo-remote-skill')
    const uploadedMd = await fs.readFile(path.join(uploadedSkillDir, 'SKILL.md'), 'utf8')
    expect(uploadedMd).toContain('Demo skill')
    if (process.platform !== 'win32') {
      const scriptStat = await fs.stat(path.join(uploadedSkillDir, 'scripts', 'run.sh'))
      expect(scriptStat.mode & 0o111).toBeGreaterThan(0)
    }

    const skipRes = await fetch(`${baseUrl}/api/skills/upload`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'demo-remote-skill',
        conflictStrategy: 'skip',
        files: [{ path: 'SKILL.md', contentBase64: Buffer.from('changed').toString('base64') }],
      }),
    })
    expect(skipRes.status).toBe(200)
    expect((await skipRes.json() as { status: string }).status).toBe('skipped')

    const deleteRes = await fetch(`${baseUrl}/api/skills/demo-remote-skill`, {
      method: 'DELETE',
      headers: adminHeaders,
    })
    expect(deleteRes.status).toBe(200)
    expect(await fs.stat(uploadedSkillDir).catch(() => null)).toBeNull()

    // 2b. Lowercase `skill.md` uploaded from case-insensitive macOS/Windows is normalized to `SKILL.md`
    const lowerUploadRes = await fetch(`${baseUrl}/api/skills/upload`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'lowercase-entry-skill',
        files: [
          {
            path: 'skill.md',
            contentBase64: Buffer.from('---\nname: lowercase-entry-skill\ndescription: Lowercase test\n---\nBody\n').toString('base64'),
          },
        ],
      }),
    })
    expect(lowerUploadRes.status).toBe(201)
    const normalizedSkillPath = path.join(configDir, 'skills', 'lowercase-entry-skill', 'SKILL.md')
    expect(await fs.readFile(normalizedSkillPath, 'utf8')).toContain('Lowercase test')
    await fetch(`${baseUrl}/api/skills/lowercase-entry-skill`, { method: 'DELETE', headers: adminHeaders })

    // 3. MCP preflight dry-run distinguishes portable HTTP & invalid macOS binary paths
    const preflightRes = await fetch(`${baseUrl}/api/mcp/preflight`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        servers: [
          { name: 'remote-http', config: { type: 'http', url: 'https://mcp.example.com/sse' } },
          { name: 'missing-bin', config: { type: 'stdio', command: '/nonexistent/macos-only-tool-xyz' } },
        ],
      }),
    })
    expect(preflightRes.status).toBe(200)
    const preflightBody = await preflightRes.json() as {
      results: Array<{ name: string; ok: boolean; statusDetail?: string }>
    }
    expect(preflightBody.results.find((r) => r.name === 'remote-http')?.ok).toBe(true)
    expect(preflightBody.results.find((r) => r.name === 'missing-bin')?.ok).toBe(false)

    // 4. Headless OAuth start works without serverPort (Claude manual & OpenAI manual with redirectPort)
    const claudeStart = await fetch(`${baseUrl}/api/haha-oauth/start`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ manual: true }),
    })
    expect(claudeStart.status).toBe(200)
    const claudeBody = await claudeStart.json() as { authorizeUrl: string; state: string; manual: boolean }
    expect(claudeBody.manual).toBe(true)
    expect(claudeBody.authorizeUrl).toContain('platform.claude.com%2Foauth%2Fcode%2Fcallback')

    const openaiStart = await fetch(`${baseUrl}/api/haha-openai-oauth/start`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ manual: true, redirectPort: 1455 }),
    })
    expect(openaiStart.status).toBe(200)
    const openaiBody = await openaiStart.json() as { authorizeUrl: string; redirectUri: string; manual: boolean }
    expect(openaiBody.manual).toBe(true)
    expect(openaiBody.redirectUri).toBe('http://localhost:1455/auth/callback')

    // 5. H5 browser token is blocked from providers/import, skills/upload, and mcp/preflight
    const h5 = await new H5AccessService().enable()
    const h5Headers = {
      Authorization: `Bearer ${h5.token!}`,
      'Content-Type': 'application/json',
      'X-Forwarded-For': '203.0.113.10',
    }
    expect((await fetch(`${baseUrl}/api/providers/import`, { method: 'POST', headers: h5Headers, body: '{}' })).status).toBe(403)
    expect((await fetch(`${baseUrl}/api/skills/upload`, { method: 'POST', headers: h5Headers, body: '{}' })).status).toBe(403)
    expect((await fetch(`${baseUrl}/api/mcp/preflight`, { method: 'POST', headers: h5Headers, body: '{}' })).status).toBe(403)
  })

  test('provider batch import isolates invalid entries, strips RFC1918 proxies, and MCP preflight rejects headersHelper & desktop args paths', async () => {
    const authService = new ServerAdminAuthService()
    const admin = await authService.createToken('sync-admin-2')

    server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const adminHeaders = {
      Authorization: `Bearer ${admin.token}`,
      'Content-Type': 'application/json',
    }

    // 1. Batch provider import keeps valid item when another entry fails Zod validation, and strips RFC1918 manual proxy
    const importRes = await fetch(`${baseUrl}/api/providers/import`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        stripLocalProxy: true,
        providers: [
          {
            presetId: 'custom',
            name: 'Valid Provider',
            apiKey: 'sk-valid-123',
            baseUrl: 'https://api.valid.example',
            models: { main: 'm1', haiku: 'm1', sonnet: 'm1', opus: 'm1' },
            proxy: { mode: 'manual', url: 'http://192.168.1.10:7890' },
          },
          {
            presetId: 'custom',
            name: 'Broken Provider',
            apiKey: 'sk-bad',
            baseUrl: 'not-a-valid-url',
            models: { main: 'm1' },
          },
        ],
      }),
    })
    expect(importRes.status).toBe(201)
    const importBody = await importRes.json() as {
      imported: Array<{ name: string; proxy?: { mode: string } }>
      failed: Array<{ name: string; reason: string }>
    }
    expect(importBody.imported).toHaveLength(1)
    expect(importBody.imported[0]?.name).toBe('Valid Provider')
    expect(importBody.imported[0]?.proxy?.mode).toBe('follow_global')
    expect(importBody.failed).toHaveLength(1)
    expect(importBody.failed[0]?.name).toBe('Broken Provider')

    // 2. MCP preflight rejects headersHelper and hardcoded desktop paths in args
    const pfRes = await fetch(`${baseUrl}/api/mcp/preflight`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        servers: [
          { name: 'with-helper', config: { type: 'http', url: 'https://mcp.example.com', headersHelper: '/usr/local/bin/token.sh' } },
          { name: 'mac-args', config: { type: 'stdio', command: 'node', args: ['/Users/alice/my-mcp/index.js'] } },
        ],
      }),
    })
    expect(pfRes.status).toBe(200)
    const pfBody = await pfRes.json() as { results: Array<{ name: string; ok: boolean; statusDetail?: string }> }
    expect(pfBody.results.find((r) => r.name === 'with-helper')?.ok).toBe(false)
    expect(pfBody.results.find((r) => r.name === 'mac-args')?.ok).toBe(false)
  })

  test('OAuth completeSession preserves session and returns 502 OAUTH_UPSTREAM_NETWORK_ERROR on upstream network failure', async () => {
    const { HahaOAuthService } = await import('../services/hahaOAuthService.js')
    const svc = new HahaOAuthService()
    const session = svc.startSession({ manual: true })

    let attempts = 0
    svc.setExchangeFn(async () => {
      attempts += 1
      if (attempts === 1) {
        const err = new Error('connect ETIMEDOUT 160.79.104.10:443') as Error & { code?: string }
        err.code = 'ETIMEDOUT'
        throw err
      }
      return {
        access_token: 'tok-ok',
        refresh_token: 'ref-ok',
        expires_in: 3600,
        scope: 'user:inference',
      } as never
    })
    svc.setFetchProfileFn(async () => ({ subscriptionType: 'pro' }))

    // First attempt fails with actionable 502 OAUTH_UPSTREAM_NETWORK_ERROR
    await expect(svc.completeSession('auth-code-1', session.state)).rejects.toMatchObject({
      statusCode: 502,
      code: 'OAUTH_UPSTREAM_NETWORK_ERROR',
    })
    // Session was NOT destroyed on network failure, so retry succeeds
    expect(svc.getSession(session.state)).not.toBeNull()
    const tokens = await svc.completeSession('auth-code-1', session.state)
    expect(tokens.accessToken).toBe('tok-ok')
    expect(svc.getSession(session.state)).toBeNull()
  })
})
