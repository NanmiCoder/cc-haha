import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _setGlobalConfigCacheForTesting, getProjectPathForConfig } from '../../utils/config.js'
import { getGlobalClaudeFile } from '../../utils/env.js'
import { clearAllCaches } from '../../utils/plugins/cacheUtils.js'
import { resetSettingsCache } from '../../utils/settings/settingsCache.js'
import { __setMcpOAuthRunnerForTests, handleMcpApi, type McpAuthorizeStatusDto } from './mcp.js'

function clearConfigPathCaches() {
  getGlobalClaudeFile.cache?.clear?.()
  getProjectPathForConfig.cache?.clear?.()
  _setGlobalConfigCacheForTesting(null)
}

function makeRequest(method: string, path: string, body?: unknown) {
  const url = new URL(`http://localhost:3456${path}`)
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const req = new Request(url.toString(), init)
  return { req, url, segments: url.pathname.split('/').filter(Boolean) }
}

describe('MCP /authorize endpoints', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let origHome: string | undefined

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'mcp-auth-api-'))
    origConfigDir = process.env.CLAUDE_CONFIG_DIR
    origHome = process.env.HOME
    process.env.CLAUDE_CONFIG_DIR = join(tmpDir, '.claude')
    process.env.HOME = tmpDir
    clearConfigPathCaches()
    clearAllCaches()
    resetSettingsCache()
  })

  afterEach(() => {
    __setMcpOAuthRunnerForTests(undefined)
    clearAllCaches()
    resetSettingsCache()
    if (origConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR
    else process.env.CLAUDE_CONFIG_DIR = origConfigDir
    if (origHome === undefined) delete process.env.HOME
    else process.env.HOME = origHome
    clearConfigPathCaches()
    rmSync(tmpDir, { recursive: true, force: true })
  })

  test('starts OAuth with skipBrowserOpen, surfaces authUrl via POST & GET, and resolves cleanly', async () => {
    // Create an HTTP MCP server in local scope inside tmpDir
    const create = makeRequest('POST', '/api/mcp', {
      name: 'remote-oauth',
      scope: 'local',
      cwd: tmpDir,
      config: { type: 'http', url: 'https://mcp.example.invalid/mcp' },
    })
    const createRes = await handleMcpApi(create.req, create.url, create.segments)
    expect(createRes.status).toBe(201)

    let releaseOAuth!: () => void
    let capturedSkipBrowserOpen: boolean | undefined
    __setMcpOAuthRunnerForTests(async (_name, _config, onAuthUrl, _signal, options) => {
      capturedSkipBrowserOpen = options?.skipBrowserOpen
      onAuthUrl('https://auth.example.invalid/authorize?client_id=test')
      await new Promise<void>((resolve) => {
        releaseOAuth = resolve
      })
    })

    // Initial GET before POST reports idle
    const idleReq = makeRequest('GET', `/api/mcp/remote-oauth/authorize?cwd=${encodeURIComponent(tmpDir)}`)
    const idleRes = await handleMcpApi(idleReq.req, idleReq.url, idleReq.segments)
    expect(idleRes.status).toBe(200)
    expect(await idleRes.json()).toEqual({ status: 'idle' })

    // POST starts flow and immediately returns awaiting-authorization + authUrl
    const startReq = makeRequest('POST', '/api/mcp/remote-oauth/authorize', { cwd: tmpDir })
    const startRes = await handleMcpApi(startReq.req, startReq.url, startReq.segments)
    expect(startRes.status).toBe(202)
    const started = (await startRes.json()) as McpAuthorizeStatusDto
    expect(capturedSkipBrowserOpen).toBe(true)
    expect(started).toEqual({
      status: 'awaiting-authorization',
      authUrl: 'https://auth.example.invalid/authorize?client_id=test',
    })

    // GET reflects awaiting-authorization
    const pollReq = makeRequest('GET', `/api/mcp/remote-oauth/authorize?cwd=${encodeURIComponent(tmpDir)}`)
    const pollRes = await handleMcpApi(pollReq.req, pollReq.url, pollReq.segments)
    expect(pollRes.status).toBe(200)
    expect(await pollRes.json()).toEqual(started)

    // Complete flow
    releaseOAuth()
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 15))
      const checkReq = makeRequest('GET', `/api/mcp/remote-oauth/authorize?cwd=${encodeURIComponent(tmpDir)}`)
      const body = (await (await handleMcpApi(checkReq.req, checkReq.url, checkReq.segments)).json()) as McpAuthorizeStatusDto
      if (body.status === 'authorized' || body.status === 'connected') {
        expect(body.authUrl).toBeUndefined()
        expect(body.server?.name).toBe('remote-oauth')
        return
      }
    }
    throw new Error('OAuth flow did not transition to authorized/connected')
  })

  test('rejects OAuth authorize on stdio servers and missing servers, and sanitizes secret errors', async () => {
    const missingReq = makeRequest('POST', '/api/mcp/nonexistent/authorize', { cwd: tmpDir })
    expect((await handleMcpApi(missingReq.req, missingReq.url, missingReq.segments)).status).toBe(404)

    const createStdio = makeRequest('POST', '/api/mcp', {
      name: 'local-stdio',
      scope: 'local',
      cwd: tmpDir,
      config: { type: 'stdio', command: process.execPath, args: ['-v'] },
    })
    expect((await handleMcpApi(createStdio.req, createStdio.url, createStdio.segments)).status).toBe(201)

    const stdioAuth = makeRequest('POST', '/api/mcp/local-stdio/authorize', { cwd: tmpDir })
    expect((await handleMcpApi(stdioAuth.req, stdioAuth.url, stdioAuth.segments)).status).toBe(400)

    const createHttp = makeRequest('POST', '/api/mcp', {
      name: 'failing-oauth',
      scope: 'local',
      cwd: tmpDir,
      config: { type: 'http', url: 'https://failing.example.invalid/mcp' },
    })
    expect((await handleMcpApi(createHttp.req, createHttp.url, createHttp.segments)).status).toBe(201)

    __setMcpOAuthRunnerForTests(async () => {
      throw new Error('Authorization: Bearer top-secret-oauth-token')
    })

    const failReq = makeRequest('POST', '/api/mcp/failing-oauth/authorize', { cwd: tmpDir })
    const failRes = await handleMcpApi(failReq.req, failReq.url, failReq.segments)
    const body = (await failRes.json()) as McpAuthorizeStatusDto
    expect(body.status).toBe('failed')
    expect(body.error).not.toContain('top-secret-oauth-token')
  })

  test('rejects invalid authUrl schemes/credentials and keeps cancelled flows idle without race-clobbering to failed', async () => {
    const createHttp = makeRequest('POST', '/api/mcp', {
      name: 'hardened-oauth',
      scope: 'local',
      cwd: tmpDir,
      config: { type: 'http', url: 'https://hardened.example.invalid/mcp' },
    })
    expect((await handleMcpApi(createHttp.req, createHttp.url, createHttp.segments)).status).toBe(201)

    // 1. Disallowed javascript:, plaintext http:, and embedded-credential authUrls must fail safely
    for (const badUrl of [
      'javascript:alert(1)',
      'http://192.168.1.1/oauth',
      'https://cloudflare.com:secret@evil.example/oauth',
    ]) {
      __setMcpOAuthRunnerForTests(async (_name, _config, onAuthUrl, signal) => {
        onAuthUrl(badUrl)
        await new Promise<void>((_, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
        })
      })
      const badStart = makeRequest('POST', '/api/mcp/hardened-oauth/authorize', { cwd: tmpDir })
      const badRes = await handleMcpApi(badStart.req, badStart.url, badStart.segments)
      const badBody = (await badRes.json()) as McpAuthorizeStatusDto
      expect(badBody.status).toBe('failed')
      expect(badBody.authUrl).toBeUndefined()
      expect(badBody.error).toContain('Invalid OAuth authorization URL')
    }

    // 2. Cancelling an active flow via DELETE stays idle even when runner rejects after abort
    let runnerAborted = false
    __setMcpOAuthRunnerForTests(async (_name, _config, onAuthUrl, signal) => {
      onAuthUrl('https://auth.example.invalid/authorize')
      await new Promise<void>((_, reject) => {
        signal?.addEventListener(
          'abort',
          () => {
            runnerAborted = true
            setTimeout(() => reject(new Error('aborted late')), 5)
          },
          { once: true },
        )
      })
    })
    const startReq = makeRequest('POST', '/api/mcp/hardened-oauth/authorize', { cwd: tmpDir })
    expect(((await (await handleMcpApi(startReq.req, startReq.url, startReq.segments)).json()) as McpAuthorizeStatusDto).status).toBe('awaiting-authorization')

    const cancelReq = makeRequest('DELETE', `/api/mcp/hardened-oauth/authorize?cwd=${encodeURIComponent(tmpDir)}`)
    const cancelRes = await handleMcpApi(cancelReq.req, cancelReq.url, cancelReq.segments)
    expect(await cancelRes.json()).toEqual({ status: 'idle' })
    expect(runnerAborted).toBe(true)

    await new Promise((r) => setTimeout(r, 25))
    const afterCancel = makeRequest('GET', `/api/mcp/hardened-oauth/authorize?cwd=${encodeURIComponent(tmpDir)}`)
    expect(await (await handleMcpApi(afterCancel.req, afterCancel.url, afterCancel.segments)).json()).toEqual({ status: 'idle' })
  })
})
