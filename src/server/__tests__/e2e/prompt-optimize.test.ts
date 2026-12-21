import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSandboxedTestEnvironment } from '../../../../scripts/pr/test-environment.js'

async function eventually<T>(
  read: () => Promise<T>,
  ready: (value: T) => boolean,
  label: string,
): Promise<T> {
  const deadline = Date.now() + 10_000
  let value: T
  do {
    value = await read()
    if (ready(value)) return value
    await Bun.sleep(20)
  } while (Date.now() < deadline)
  throw new Error(`${label}: ${JSON.stringify(value!)}`)
}

test('prompt optimize HTTP controls work on empty, running, and idle sessions without mutating transcript', async () => {
  const home = await mkdtemp(join(tmpdir(), 'prompt-optimize-e2e-'))
  const original = { ...process.env }
  const env = createSandboxedTestEnvironment(home, {
    CLAUDE_CLI_PATH: fileURLToPath(
      new URL('../fixtures/mock-sdk-cli.ts', import.meta.url),
    ),
    CC_HAHA_DISABLE_TERMINAL_SHELL_ENV: '1',
    MOCK_SDK_STREAM_DELAY_MS: '1200',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_AUTOUPDATER: '1',
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  let server: ReturnType<typeof Bun.serve> | undefined
  let socket: WebSocket | undefined
  let shutdown: (() => Promise<void>) | undefined
  try {
    const workDir = join(home, 'project')
    await mkdir(workDir)
    const runtime = await import('../../index.js')
    shutdown = runtime.stopServerRuntimeForShutdown
    server = runtime.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${server.port}`

    async function api(path: string, body?: unknown) {
      const response = await fetch(base + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const data = await response.json()
      if (!response.ok) {
        throw new Error(`${path}: ${response.status} ${JSON.stringify(data)}`)
      }
      return data as any
    }

    const root = await api('/api/sessions', { workDir })
    const endpoint = `/api/sessions/${root.sessionId}/optimize-prompt`

    // Works on a brand-new empty session before any user turn is sent.
    const emptyReqId = crypto.randomUUID()
    const emptyResult = await api(endpoint, {
      requestId: emptyReqId,
      prompt: 'optimize on empty session',
    })
    expect(emptyResult).toEqual({
      requestId: emptyReqId,
      optimizedPrompt: 'Optimized: optimize on empty session (main idle)',
    })

    const events: any[] = []
    socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${root.sessionId}`)
    socket.addEventListener('message', event =>
      events.push(JSON.parse(String(event.data))),
    )
    await eventually(
      async () => events,
      values => values.some(value => value.type === 'connected'),
      'root websocket',
    )

    // Works mid-turn without interrupting the main stream or leaking into WS events.
    socket.send(JSON.stringify({ type: 'user_message', content: 'Main fixture task' }))
    await eventually(
      async () => events,
      values => values.some(value => value.type === 'thinking' || value.type === 'content_start'),
      'main turn started',
    )
    const midTurnId = crypto.randomUUID()
    const midTurn = await api(endpoint, {
      requestId: midTurnId,
      prompt: 'refine next draft',
    })
    expect(midTurn.requestId).toBe(midTurnId)
    expect(midTurn.optimizedPrompt).toBe('Optimized: refine next draft (main running)')

    // Duplicate requestId is rejected.
    const duplicate = await fetch(base + endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: midTurnId, prompt: 'duplicate' }),
    })
    expect(duplicate.status).toBe(409)

    // Cancellation via DELETE aborts only the optimization.
    const cancelId = crypto.randomUUID()
    const pending = fetch(base + endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: cancelId,
        prompt: 'MOCK_SLOW cancelled prompt',
      }),
    })
    await Bun.sleep(100)
    const cancelled = await fetch(`${base}${endpoint}/${cancelId}`, {
      method: 'DELETE',
    })
    expect(await cancelled.json()).toEqual({
      requestId: cancelId,
      cancelled: true,
    })
    expect((await pending).status).toBe(499)

    // Main turn completes uninterrupted.
    await eventually(
      async () => events,
      values => values.some(value => value.type === 'message_complete'),
      'main turn completes',
    )
    expect(events.some(event => event.type === 'error')).toBe(false)
    expect(JSON.stringify(events)).not.toContain('Optimized:')
    expect(JSON.stringify(events)).not.toContain('refine next draft')

    // Idle optimization after a turn.
    const idleResult = await api(endpoint, {
      requestId: crypto.randomUUID(),
      prompt: 'after turn draft',
    })
    expect(idleResult.optimizedPrompt).toBe('Optimized: after turn draft (main idle)')

    // Validation & error boundaries.
    const invalid = await fetch(base + endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: crypto.randomUUID(), prompt: '   ' }),
    })
    expect(invalid.status).toBe(400)

    const oversized = await fetch(base + endpoint, {
      method: 'POST',
      body: 'a'.repeat(256 * 1024 + 1),
    })
    expect(oversized.status).toBe(413)

    const missing = await fetch(
      `${base}/api/sessions/${crypto.randomUUID()}/optimize-prompt`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: crypto.randomUUID(), prompt: 'hello' }),
      },
    )
    expect(missing.status).toBe(404)

    // Unknown session sub-resources must return 404 and never fall through to DELETE /api/sessions/:id.
    const unknownSubresource = await fetch(
      `${base}/api/sessions/${root.sessionId}/unknown-subresource/${crypto.randomUUID()}`,
      { method: 'DELETE' },
    )
    expect(unknownSubresource.status).toBe(404)

    // Transcript never contains ephemeral prompt optimization traffic (and session still exists).
    const transcript = await api(`/api/sessions/${root.sessionId}/messages`)
    expect(JSON.stringify(transcript)).not.toContain('Optimized:')
    expect(JSON.stringify(transcript)).not.toContain('refine next draft')
  } finally {
    socket?.close()
    await shutdown?.()
    server?.stop(true)
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, original)
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)

test('draft prompt optimize route works without creating sessions for saved providers and ephemeral Claude Official', async () => {
  const home = await mkdtemp(join(tmpdir(), 'draft-prompt-optimize-e2e-'))
  const original = { ...process.env }
  const pathWithoutAgy = (original.PATH ?? '')
    .split(delimiter)
    .filter(dir => dir && !existsSync(join(dir, 'agy')) && !existsSync(join(dir, 'agy.exe')))
    .join(delimiter)
  const env = createSandboxedTestEnvironment(home, {
    PATH: pathWithoutAgy,
    CLAUDE_CLI_PATH: fileURLToPath(
      new URL('../fixtures/mock-sdk-cli.ts', import.meta.url),
    ),
    CC_HAHA_DISABLE_TERMINAL_SHELL_ENV: '1',
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_AUTOUPDATER: '1',
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)

  let mockUpstream: ReturnType<typeof Bun.serve> | undefined
  let server: ReturnType<typeof Bun.serve> | undefined
  let shutdown: (() => Promise<void>) | undefined
  try {
    const workDir = join(home, 'draft-project')
    await mkdir(workDir)

    mockUpstream = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(req) {
        const payload = await req.json() as {
          model?: string
          system?: string
          messages?: Array<{ content?: string }>
        }
        const userText = payload.messages?.[0]?.content ?? ''
        if (userText.includes('SLOW_DRAFT_REQUEST')) {
          await Bun.sleep(2_000)
        }
        return Response.json({
          id: 'msg_draft_opt',
          type: 'message',
          role: 'assistant',
          model: payload.model ?? 'claude-sonnet-4-5',
          content: [
            {
              type: 'text',
              text: `Draft optimized (${payload.model})`,
            },
          ],
          stop_reason: 'end_turn',
          usage: { input_tokens: 10, output_tokens: 8 },
        })
      },
    })

    const { ProviderService } = await import('../../services/providerService.js')
    const providerService = new ProviderService()
    const savedProvider = await providerService.addProvider({
      presetId: 'custom',
      name: 'Loopback Anthropic',
      apiKey: 'sk-draft-test',
      baseUrl: `http://127.0.0.1:${mockUpstream.port}`,
      models: {
        main: 'claude-sonnet-4-5',
        haiku: 'claude-haiku-4-5',
        sonnet: 'claude-sonnet-4-5',
        opus: 'claude-opus-4-5',
      },
    })
    await providerService.activateProvider(savedProvider.id)

    const { hahaOAuthService } = await import('../../services/hahaOAuthService.js')
    await hahaOAuthService.saveTokens({
      accessToken: 'sk-ant-oat01-fixture-token',
      refreshToken: 'sk-ant-ort01-fixture-refresh',
      expiresAt: Date.now() + 60 * 60 * 1000,
      scopes: ['user:inference'],
      subscriptionType: 'max',
    })

    const runtime = await import('../../index.js')
    shutdown = runtime.stopServerRuntimeForShutdown
    server = runtime.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${server.port}`

    // 1. Saved provider optimizes directly without creating any session.
    const savedReqId = crypto.randomUUID()
    const savedResp = await fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: savedReqId,
        prompt: 'fix build error',
        workDir,
        providerId: savedProvider.id,
        modelId: 'claude-opus-4-5',
      }),
    })
    expect(savedResp.status).toBe(200)
    expect(await savedResp.json()).toEqual({
      requestId: savedReqId,
      optimizedPrompt: 'Draft optimized (claude-opus-4-5)',
    })

    // 2. Duplicate requestId returns 409.
    const duplicate = await fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: savedReqId,
        prompt: 'duplicate',
      }),
    })
    expect(duplicate.status).toBe(409)

    // 3. Cancellation via DELETE aborts the in-flight draft optimization.
    const cancelId = crypto.randomUUID()
    const pending = fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: cancelId,
        prompt: 'SLOW_DRAFT_REQUEST cancel me',
        workDir,
      }),
    })
    await Bun.sleep(100)
    const cancelled = await fetch(`${base}/api/prompt-optimize/${cancelId}`, {
      method: 'DELETE',
    })
    expect(await cancelled.json()).toEqual({
      requestId: cancelId,
      cancelled: true,
    })
    expect((await pending).status).toBe(499)

    // 4. Antigravity providerId without `agy` installed in sandboxed PATH/HOME returns 409 ANTIGRAVITY_NOT_INSTALLED.
    const agyResp = await fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        prompt: 'hello',
        providerId: 'antigravity-acp',
      }),
    })
    expect(agyResp.status).toBe(409)
    expect(await agyResp.json()).toMatchObject({ error: 'ANTIGRAVITY_NOT_INSTALLED' })

    // 5. Explicit providerId: null runs ephemeral Claude Official CLI without persisting a session.
    const claudeReqId = crypto.randomUUID()
    const claudeResp = await fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: claudeReqId,
        prompt: 'draft via claude official',
        workDir,
        providerId: null,
        modelId: 'claude-sonnet-5-5',
      }),
    })
    expect(claudeResp.status).toBe(200)
    expect(await claudeResp.json()).toEqual({
      requestId: claudeReqId,
      optimizedPrompt: 'Optimized: draft via claude official (main idle)',
    })

    // 5b. Cancelling an in-flight ephemeral Claude Official optimization aborts cleanly.
    const slowClaudeReqId = crypto.randomUUID()
    const slowClaudePending = fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: slowClaudeReqId,
        prompt: 'MOCK_SLOW cancel ephemeral claude',
        workDir,
        providerId: null,
      }),
    })
    await Bun.sleep(150)
    const slowClaudeCancel = await fetch(`${base}/api/prompt-optimize/${slowClaudeReqId}`, {
      method: 'DELETE',
    })
    expect(slowClaudeCancel.status).toBe(200)
    expect(await slowClaudeCancel.json()).toEqual({
      requestId: slowClaudeReqId,
      cancelled: true,
    })
    expect((await slowClaudePending).status).toBe(499)

    // 5c. Without Claude OAuth login, explicit providerId: null returns 401.
    await hahaOAuthService.deleteTokens()
    const unauthClaudeResp = await fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: crypto.randomUUID(),
        prompt: 'draft without claude login',
        workDir,
        providerId: null,
      }),
    })
    expect(unauthClaudeResp.status).toBe(401)

    // 6. Invalid input, bad UUID, extra route segments, and unsupported methods return 400/404/405.
    const invalid = await fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ requestId: crypto.randomUUID(), prompt: '   ' }),
    })
    expect(invalid.status).toBe(400)

    const badDelete = await fetch(`${base}/api/prompt-optimize/not-a-uuid`, {
      method: 'DELETE',
    })
    expect(badDelete.status).toBe(400)

    const tooDeep = await fetch(`${base}/api/prompt-optimize/${crypto.randomUUID()}/extra`, {
      method: 'DELETE',
    })
    expect(tooDeep.status).toBe(404)

    const unsupportedMethod = await fetch(`${base}/api/prompt-optimize`, {
      method: 'GET',
    })
    expect(unsupportedMethod.status).toBe(405)

    // 7. No persisted session was ever created by draft optimization.
    const listResp = await fetch(`${base}/api/sessions`)
    expect(listResp.status).toBe(200)
    const listData = await listResp.json() as { sessions: unknown[] }
    expect(listData.sessions).toEqual([])
  } finally {
    await shutdown?.()
    server?.stop(true)
    mockUpstream?.stop(true)
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, original)
    await rm(home, { recursive: true, force: true })
  }
}, 30_000)
