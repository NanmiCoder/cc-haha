import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { classifyH5Request } from '../h5AccessPolicy.js'
import { startServer } from '../index.js'
import { H5AccessService } from '../services/h5AccessService.js'
import { ServerAdminAuthService } from '../services/serverAdminAuthService.js'
import { SERVER_MODE_ENV, WORKSPACE_ROOTS_ENV } from '../services/serverRuntimeMode.js'

describe('remote standalone server mode & remote-desktop authorization', () => {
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
    'ANTHROPIC_API_KEY',
  ]

  beforeEach(async () => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key]
    }
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-haha-remote-server-'))
    configDir = path.join(tempRoot, '.claude')
    workspaceDir = path.join(tempRoot, 'workspace')
    await fs.mkdir(configDir, { recursive: true })
    await fs.mkdir(workspaceDir, { recursive: true })

    process.env.HOME = tempRoot
    process.env.USERPROFILE = tempRoot
    process.env.CLAUDE_CONFIG_DIR = configDir
    process.env[SERVER_MODE_ENV] = 'remote'
    process.env[WORKSPACE_ROOTS_ENV] = workspaceDir
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'local-internal-secret-token-123456'
  })

  afterEach(async () => {
    server?.stop(true)
    server = null
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key]
      } else {
        process.env[key] = savedEnv[key]
      }
    }
    await fs.rm(tempRoot, { recursive: true, force: true })
  })

  test('enforces admin auth in remote mode, grants remote-desktop management, and isolates h5-browser', async () => {
    const authService = new ServerAdminAuthService()
    const bootstrap = await authService.ensureBootstrapToken({
      host: '0.0.0.0',
      serverMode: 'remote',
    })
    expect(bootstrap.created).toBe(true)
    if (!bootstrap.created) throw new Error('expected bootstrap token')

    // Second bootstrap call is a no-op once a token exists.
    const secondBootstrap = await authService.ensureBootstrapToken({
      host: '0.0.0.0',
      serverMode: 'remote',
    })
    expect(secondBootstrap.created).toBe(false)

    server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`

    // 1. /health is public and advertises protocolVersion & serverMode
    const healthRes = await fetch(`${baseUrl}/health`)
    expect(healthRes.status).toBe(200)
    const healthBody = await healthRes.json() as Record<string, unknown>
    expect(healthBody.status).toBe('ok')
    expect(healthBody.protocolVersion).toBe(1)
    expect(healthBody.serverMode).toBe('remote')

    // 2. Unauthenticated requests in remote mode are rejected with 401 even on loopback
    const unauthStatus = await fetch(`${baseUrl}/api/status`)
    expect(unauthStatus.status).toBe(401)
    const unauthProviders = await fetch(`${baseUrl}/api/providers`)
    expect(unauthProviders.status).toBe(401)

    // 3. Server Admin Token grants remote-desktop identity and bypasses H5 CORS Origin restrictions
    const adminHeaders = {
      Authorization: `Bearer ${bootstrap.token}`,
      Origin: 'https://desktop-client.internal.example',
      'X-Forwarded-Proto': 'https',
    }
    const statusRes = await fetch(`${baseUrl}/api/status`, { headers: adminHeaders })
    expect(statusRes.status).toBe(200)
    expect(statusRes.headers.get('Access-Control-Allow-Origin')).toBe('https://desktop-client.internal.example')
    const statusBody = await statusRes.json() as {
      protocolVersion: number
      serverMode: string
      authKind: string
      capabilities: Record<string, boolean>
      workspaceRoots: string[]
    }
    expect(statusBody.protocolVersion).toBe(1)
    expect(statusBody.serverMode).toBe('remote')
    expect(statusBody.authKind).toBe('remote-desktop')
    expect(statusBody.capabilities.remoteAdmin).toBe(true)
    expect(statusBody.capabilities.filesystemMkdir).toBe(true)
    const realWorkspace = await fs.realpath(workspaceDir)
    expect(statusBody.workspaceRoots).toContain(realWorkspace)

    // 4. remote-desktop can create & read unredacted Providers, manage H5 access, browse --workspace-root, and mkdir
    const createProviderRes = await fetch(`${baseUrl}/api/providers`, {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        presetId: 'custom',
        name: 'Remote Custom Provider',
        apiKey: 'sk-remote-secret-key-9999',
        baseUrl: 'https://api.example.test',
        models: { main: 'model-a', haiku: 'model-a', sonnet: 'model-a', opus: 'model-a' },
      }),
    })
    expect(createProviderRes.status).toBe(201)

    const providersRes = await fetch(`${baseUrl}/api/providers`, { headers: adminHeaders })
    expect(providersRes.status).toBe(200)
    const providersBody = await providersRes.json() as {
      providers: Array<{ name: string; apiKey: string }>
    }
    expect(
      providersBody.providers.find((p) => p.name === 'Remote Custom Provider')?.apiKey,
    ).toBe('sk-remote-secret-key-9999')

    const adminH5SettingsRes = await fetch(`${baseUrl}/api/h5-access`, { headers: adminHeaders })
    expect(adminH5SettingsRes.status).toBe(200)

    const browseRes = await fetch(
      `${baseUrl}/api/filesystem/browse?path=${encodeURIComponent(realWorkspace)}`,
      { headers: adminHeaders },
    )
    expect(browseRes.status).toBe(200)
    const browseBody = await browseRes.json() as { currentPath: string; roots: string[] }
    expect(browseBody.currentPath).toBe(realWorkspace)
    expect(browseBody.roots).toContain(realWorkspace)

    const newProjectDir = path.join(realWorkspace, 'cloud-repo')
    const mkdirRes = await fetch(`${baseUrl}/api/filesystem/mkdir`, {
      method: 'POST',
      headers: { ...adminHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: newProjectDir }),
    })
    expect(mkdirRes.status).toBe(200)
    const stat = await fs.stat(newProjectDir)
    expect(stat.isDirectory()).toBe(true)

    // Bare '/' outside registered roots remains forbidden
    const rootBrowse = await fetch(`${baseUrl}/api/filesystem/browse?path=%2F`, {
      headers: adminHeaders,
    })
    expect(rootBrowse.status).toBe(403)

    //Electron-internal channels remain blocked for remote-desktop
    const migrationRes = await fetch(`${baseUrl}/api/runtime/migration/status`, {
      headers: adminHeaders,
    })
    expect(migrationRes.status).toBe(403)

    const publicAccessControlRes = await fetch(`${baseUrl}/api/public-access/status`, {
      headers: adminHeaders,
    })
    expect(publicAccessControlRes.status).toBe(403)

    // 5. H5 browser token stays confined to restricted h5-browser boundary
    const h5Service = new H5AccessService()
    const enabledH5 = await h5Service.enable()
    expect(enabledH5.token).toBeTruthy()
    const h5Headers = {
      Authorization: `Bearer ${enabledH5.token!}`,
      'X-Forwarded-For': '203.0.113.10',
    }
    const h5Status = await fetch(`${baseUrl}/api/status`, { headers: h5Headers })
    expect(h5Status.status).toBe(200)
    const h5StatusBody = await h5Status.json() as { authKind: string }
    expect(h5StatusBody.authKind).toBe('h5-browser')

    // H5 browser receives redacted apiKey on /api/providers and 403 on desktop-only management APIs
    const h5Providers = await fetch(`${baseUrl}/api/providers`, { headers: h5Headers })
    expect(h5Providers.status).toBe(200)
    const h5ProvidersBody = await h5Providers.json() as {
      providers: Array<{ name: string; apiKey: string; hasApiKey?: boolean }>
    }
    const h5Projected = h5ProvidersBody.providers.find((p) => p.name === 'Remote Custom Provider')
    expect(h5Projected?.apiKey).toBe('')
    expect(h5Projected?.hasApiKey).toBe(true)

    const h5AccessAdminApi = await fetch(`${baseUrl}/api/h5-access`, { headers: h5Headers })
    expect(h5AccessAdminApi.status).toBe(403)

    const h5AdaptersRestart = await fetch(`${baseUrl}/api/adapters/runtime/restart`, {
      method: 'POST',
      headers: h5Headers,
    })
    expect(h5AdaptersRestart.status).toBe(403)
  })

  test('classifies verified internal /sdk/ CLI callbacks as internal-sdk even when proxy headers are present', () => {
    const sdkReq = new Request('http://127.0.0.1:3456/sdk/sess-1?token=sdk-secret', {
      headers: {
        Host: '127.0.0.1:3456',
        'X-Forwarded-For': '10.0.0.2',
      },
    })
    const kind = classifyH5Request(sdkReq, new URL(sdkReq.url), {
      clientAddress: '127.0.0.1',
      internalSdkAuthorized: true,
    })
    expect(kind).toBe('internal-sdk')
  })

  test('allows authenticated remote desktop /local-file previews with H5 disabled and enabled, and blocks ANTHROPIC_API_KEY auth bypass in remote mode', async () => {
    process.env.ANTHROPIC_API_KEY = 'sk-ant-legacy-secret-1234567890'
    const authService = new ServerAdminAuthService()
    const admin = await authService.createToken('preview-admin')

    const sampleFile = path.join(workspaceDir, 'hello.txt')
    await fs.writeFile(sampleFile, 'remote-preview-ok', 'utf8')
    const realSampleFile = await fs.realpath(sampleFile)

    server = startServer(0, '127.0.0.1')
    const baseUrl = `http://127.0.0.1:${server.port}`
    const localFilePath = `/local-file/${realSampleFile.replace(/^\/+/, '')}`
    const adminHeaders = {
      Authorization: `Bearer ${admin.token}`,
      Origin: 'file://',
      'X-Forwarded-For': '192.168.1.99',
    }

    // 1. Standalone remote mode rejects ANTHROPIC_API_KEY as Bearer credential
    const apiKeyBypass = await fetch(`${baseUrl}/api/status`, {
      headers: {
        Authorization: `Bearer ${process.env.ANTHROPIC_API_KEY}`,
        'X-Forwarded-For': '203.0.113.20',
      },
    })
    expect(apiKeyBypass.status).toBe(401)

    // 2. Remote desktop can fetch /local-file when H5 is disabled
    const previewDisabledH5 = await fetch(`${baseUrl}${localFilePath}`, { headers: adminHeaders })
    expect(previewDisabledH5.status).toBe(200)
    expect(await previewDisabledH5.text()).toBe('remote-preview-ok')

    // 3. Remote desktop can still fetch /local-file when H5 is enabled (must not demand H5 token)
    await new H5AccessService().enable()
    const previewEnabledH5 = await fetch(`${baseUrl}${localFilePath}`, { headers: adminHeaders })
    expect(previewEnabledH5.status).toBe(200)
    expect(await previewEnabledH5.text()).toBe('remote-preview-ok')
  })
})
