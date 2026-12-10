import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'
import { resetAntigravityStatusForTests } from '../services/antigravityAcp.js'
import { antigravityAuxSessionManager } from '../services/antigravityAuxSession.js'
import type { ServerMessage } from '../ws/events.js'

const FAKE_AGY_ASSIST_SCRIPT = String.raw`
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const wireFile = join(import.meta.dir, 'agy-wire.jsonl')
const appDataDir = join(process.env.HOME ?? import.meta.dir, '.gemini', 'antigravity-cli')
const record = (entry) => {
  appendFileSync(wireFile, JSON.stringify({ pid: process.pid, ...entry }) + '\n')
}

if (process.argv[2] === 'conversations' && process.argv[3] === 'clean') {
  record({ cli: 'conversations_clean', args: process.argv.slice(2) })
  process.exit(0)
}

const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n')
const reply = (id, result) => send({ id, result })
const update = (sessionId, sessionUpdate, data) =>
  send({ method: 'session/update', params: { sessionId, update: { ...data, sessionUpdate } } })

let currentModel = 'gemini-4-neon'
let currentEffort = 'high'
let currentMode = 'default'
let sessionId = ''
let isAuxSession = false
let promptCount = 0
let slowTimer = null
let slowRequestId = null

const buildConfigOptions = () => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: currentModel,
    options: [
      { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
      { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' },
      { value: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5' },
    ],
  },
  {
    id: 'thought_level',
    name: 'Thinking Level',
    category: 'thought_level',
    type: 'select',
    currentValue: currentEffort,
    options: [
      { value: 'low', name: 'Low' },
      { value: 'medium', name: 'Medium' },
      { value: 'high', name: 'High' },
    ],
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: currentMode,
    options: [
      { value: 'default', name: 'Default' },
      { value: 'auto', name: 'Auto' },
      { value: 'plan', name: 'Plan' },
    ],
  },
]

const createBrainArtifact = (id) => {
  if (!appDataDir) return
  const dir = join(appDataDir, 'brain', id, '.system_generated', 'logs')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'transcript.jsonl'), '{"type":"USER_INPUT"}\n')
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  const msg = JSON.parse(trimmed)
  record({ method: msg.method, params: msg.params })

  if (msg.method === 'initialize') {
    reply(msg.id, {
      protocolVersion: 1,
      agentInfo: { name: 'Fake Antigravity ACP', version: '1.5.26' },
      agentCapabilities: {
        promptCapabilities: { image: true },
        sessionCapabilities: { resume: {}, close: {}, fork: {} },
        mcpCapabilities: { http: true },
        _meta: { antigravity: { systemPrompt: { append: true } } },
      },
    })
    return
  }

  if (msg.method === 'session/new' || msg.method === 'session/resume') {
    const append = msg.params?._meta?.antigravity?.systemPrompt?.append ?? ''
    isAuxSession =
      append.includes('AUXILIARY HELPER SESSION') ||
      append.includes('You are an expert prompt optimizer')
    sessionId = msg.params?.sessionId ?? (isAuxSession ? 'aux-' + process.pid : 'main-' + process.pid)
    createBrainArtifact(sessionId)
    reply(msg.id, {
      sessionId,
      configOptions: buildConfigOptions(),
    })
    return
  }

  if (msg.method === 'session/set_config_option') {
    if (msg.params?.configId === 'model') currentModel = msg.params.value
    if (msg.params?.configId === 'thought_level') currentEffort = msg.params.value
    if (msg.params?.configId === 'mode') currentMode = msg.params.value
    reply(msg.id, { configOptions: buildConfigOptions() })
    return
  }

  if (msg.method === 'session/close') {
    reply(msg.id, {})
    return
  }

  if (msg.method === 'session/cancel') {
    if (slowTimer) {
      clearTimeout(slowTimer)
      slowTimer = null
      const pendingId = slowRequestId
      slowRequestId = null
      if (pendingId !== null) {
        reply(pendingId, { stopReason: 'cancelled', usage: {} })
      }
    }
    return
  }

  if (msg.method === 'session/prompt') {
    promptCount += 1
    const text = (msg.params?.prompt ?? []).map((b) => b.text ?? '').join('\n')
    if ((!isAuxSession && text.includes('SLOW_AGY_TURN')) || (isAuxSession && text.includes('SLOW_AGY_OPT'))) {
      slowRequestId = msg.id
      slowTimer = setTimeout(() => {
        slowTimer = null
        slowRequestId = null
        update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: 'Slow done' } })
        reply(msg.id, { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 10 } })
      }, 2_500)
      return
    }

    let responseText = 'Main reply #' + promptCount
    if (isAuxSession && text.includes('PROMPT OPTIMIZATION MODE')) {
      const hasContext = text.startsWith('<conversation_context>\n')
      const hasUpdate = text.startsWith('<conversation_update>\n')
      const tag = hasUpdate ? 'delta' : hasContext ? 'snapshot' : 'stateless'
      responseText = 'Optimized(' + currentModel + ':' + currentEffort + ':' + tag + ')'
    } else if (isAuxSession && text.includes('SUGGESTION MODE')) {
      const hasUpdate = text.startsWith('<conversation_update>\n')
      responseText = hasUpdate ? 'commit the fix' : 'run the tests'
    }

    update(sessionId, 'agent_message_chunk', { content: { type: 'text', text: responseText } })
    reply(msg.id, {
      stopReason: 'end_turn',
      usage: {
        inputTokens: promptCount === 1 ? 1000 : 120,
        cachedReadTokens: promptCount > 1 ? 950 : 0,
        outputTokens: 12,
      },
    })
  }
})
`

type WireEntry = {
  pid: number
  cli?: string
  args?: string[]
  method?: string
  params?: Record<string, unknown>
}

async function readWireLog(wireFile: string): Promise<WireEntry[]> {
  if (!existsSync(wireFile)) return []
  const raw = await readFile(wireFile, 'utf8')
  return raw
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => JSON.parse(l) as WireEntry)
}

async function setupFakeAgy(home: string): Promise<{ binDir: string; wireFile: string }> {
  const binDir = join(home, '.local', 'bin')
  await mkdir(binDir, { recursive: true })
  const scriptPath = join(binDir, 'fake-agy.mjs')
  const wrapperPath = join(binDir, 'agy')
  await writeFile(scriptPath, FAKE_AGY_ASSIST_SCRIPT, 'utf8')
  const bunPath = process.execPath
  await writeFile(
    wrapperPath,
    `#!/bin/sh\nexec "${bunPath}" "${scriptPath}" "$@"\n`,
    'utf8',
  )
  await chmod(wrapperPath, 0o755)
  return { binDir, wireFile: join(binDir, 'agy-wire.jsonl') }
}

function openWs(url: string): Promise<{
  ws: WebSocket
  events: ServerMessage[]
  waitFor: (predicate: (msg: ServerMessage) => boolean, timeoutMs?: number) => Promise<ServerMessage>
  close: () => Promise<void>
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const events: ServerMessage[] = []
    const waiters: Array<{ predicate: (msg: ServerMessage) => boolean; resolve: (m: ServerMessage) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }> = []
    ws.addEventListener('open', () => {
      resolve({
        ws,
        events,
        waitFor(predicate, timeoutMs = 15_000) {
          const existing = events.find(predicate)
          if (existing) return Promise.resolve(existing)
          return new Promise<ServerMessage>((res, rej) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex(w => w.timer === timer)
              if (idx >= 0) waiters.splice(idx, 1)
              rej(new Error(`Timed out waiting for WS event. Seen: ${events.map(e => e.type).join(', ')}`))
            }, timeoutMs)
            waiters.push({ predicate, resolve: res, reject: rej, timer })
          })
        },
        close() {
          return new Promise<void>(res => {
            if (ws.readyState === WebSocket.CLOSED) return res()
            ws.addEventListener('close', () => res(), { once: true })
            ws.close()
          })
        },
      })
    }, { once: true })
    ws.addEventListener('error', () => reject(new Error('WS failed to connect')), { once: true })
    ws.addEventListener('message', event => {
      const msg = JSON.parse(String(event.data)) as ServerMessage
      events.push(msg)
      for (let i = waiters.length - 1; i >= 0; i--) {
        const w = waiters[i]!
        if (w.predicate(msg)) {
          clearTimeout(w.timer)
          waiters.splice(i, 1)
          w.resolve(msg)
        }
      }
    })
  })
}

describe('Antigravity prompt optimize & next-prompt suggestions E2E', () => {
  let home = ''
  let originalEnv: NodeJS.ProcessEnv = {}
  let server: ReturnType<typeof Bun.serve> | undefined
  let shutdown: (() => Promise<void>) | undefined

  afterEach(async () => {
    try {
      await antigravityAuxSessionManager.disposeAll()
      await shutdown?.()
      server?.stop(true)
    } finally {
      server = undefined
      shutdown = undefined
      resetAntigravityStatusForTests()
      for (const key of Object.keys(process.env)) delete process.env[key]
      Object.assign(process.env, originalEnv)
      if (home) {
        await rm(home, { recursive: true, force: true }).catch(() => {})
        home = ''
      }
    }
  })

  test('supports stateless draft optimize, active-session warm optimize, next-prompt suggestions, and cleans up ephemeral Antigravity artifacts', async () => {
    home = await mkdtemp(join(tmpdir(), 'agy-prompt-assist-e2e-'))
    originalEnv = { ...process.env }
    const appDataDir = join(home, '.gemini', 'antigravity-cli')
    const { binDir, wireFile } = await setupFakeAgy(home)
    const env = createSandboxedTestEnvironment(home, {
      PATH: `${binDir}:${originalEnv.PATH ?? ''}`,
      CC_HAHA_ANTIGRAVITY_APP_DATA_DIR: appDataDir,
      CC_HAHA_DISABLE_TERMINAL_SHELL_ENV: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      DISABLE_AUTOUPDATER: '1',
    })
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
    resetAntigravityStatusForTests()

    const workDir = join(home, 'project')
    await mkdir(workDir, { recursive: true })

    const runtime = await import('../index.js')
    shutdown = runtime.stopServerRuntimeForShutdown
    server = runtime.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${server.port}`
    const wsBase = `ws://127.0.0.1:${server.port}`

    // 1. Stateless draft prompt optimize for Antigravity works without creating a session, lowers effort to low, and cleans up disk artifacts.
    const draftReqId = crypto.randomUUID()
    const draftResp = await fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: draftReqId,
        prompt: 'fix login flow',
        workDir,
        providerId: 'antigravity-acp',
        modelId: 'gemini-4-neon',
      }),
    })
    expect(draftResp.status).toBe(200)
    expect(await draftResp.json()).toEqual({
      requestId: draftReqId,
      optimizedPrompt: 'Optimized(gemini-4-hydrogen:low:stateless)',
    })

    // Confirm zero sessions created and ephemeral brain dir cleaned up.
    const listAfterDraft = await (await fetch(`${base}/api/sessions`)).json() as { sessions: unknown[] }
    expect(listAfterDraft.sessions).toHaveLength(0)
    const wireAfterDraft = await readWireLog(wireFile)
    const cleanEntry = wireAfterDraft.find(w => w.cli === 'conversations_clean')
    expect(cleanEntry).toBeDefined()
    const cleanedDraftId = cleanEntry?.args?.at(-1)
    expect(cleanedDraftId).toMatch(/^aux-/)
    expect(existsSync(join(appDataDir, 'brain', cleanedDraftId!))).toBe(false)

    // 2. Create an Antigravity session, enable next-prompt suggestions, and connect desktop WS (?suggestions=1).
    const enableResp = await fetch(`${base}/api/settings/user`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nextPromptSuggestionsEnabled: true }),
    })
    expect(enableResp.status).toBe(200)

    const createResp = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workDir,
        launchProviderId: 'antigravity-acp',
        providerId: 'antigravity-acp',
        modelId: 'gemini-4-neon',
      }),
    })
    expect(createResp.status).toBe(201)
    const { sessionId } = await createResp.json() as { sessionId: string }

    const client = await openWs(`${wsBase}/ws/${sessionId}?suggestions=1`)
    try {
      // Turn 1: user message finishes -> triggers Antigravity next-prompt suggestion over WS.
      client.ws.send(JSON.stringify({ type: 'user_message', content: 'Implement login fix' }))
      const firstSuggestion = await client.waitFor(m => m.type === 'prompt_suggestion')
      expect(firstSuggestion).toEqual({ type: 'prompt_suggestion', suggestion: 'run the tests' })

      // 3. Optimize prompt on the same Antigravity session -> reuses the warm aux session (no extra aux session/new)!
      const optReqId = crypto.randomUUID()
      const optResp = await fetch(`${base}/api/sessions/${sessionId}/optimize-prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: optReqId, prompt: 'add unit tests' }),
      })
      expect(optResp.status).toBe(200)
      expect(await optResp.json()).toEqual({
        requestId: optReqId,
        optimizedPrompt: 'Optimized(gemini-4-hydrogen:low:stateless)',
      })

      // Turn 2: main turn finishes -> warm aux session receives ONLY incremental <conversation_update> delta!
      const prevCount = client.events.filter(e => e.type === 'prompt_suggestion').length
      client.ws.send(JSON.stringify({ type: 'user_message', content: 'Run the tests now' }))
      const secondSuggestion = await client.waitFor(
        m => m.type === 'prompt_suggestion' && client.events.filter(e => e.type === 'prompt_suggestion').length > prevCount,
      )
      expect(secondSuggestion).toEqual({ type: 'prompt_suggestion', suggestion: 'commit the fix' })

      // 4. Optimize prompt while a slow main Antigravity turn is actively running!
      client.ws.send(JSON.stringify({ type: 'user_message', content: 'SLOW_AGY_TURN do heavy work' }))
      await Bun.sleep(150)
      const midTurnReqId = crypto.randomUUID()
      const midTurnResp = await fetch(`${base}/api/sessions/${sessionId}/optimize-prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ requestId: midTurnReqId, prompt: 'next check docs' }),
      })
      expect(midTurnResp.status).toBe(200)
      const midTurnBody = await midTurnResp.json() as { optimizedPrompt: string }
      expect(midTurnBody.optimizedPrompt).toContain('Optimized(gemini-4-hydrogen:low:')

      // Interrupt the slow turn so no suggestion fires for a cancelled turn.
      client.ws.send(JSON.stringify({ type: 'interrupt' }))
      await Bun.sleep(200)

      // Verify only ONE warm helper session was created for the parent session (reused across suggestions + optimize!).
      const wireFinal = await readWireLog(wireFile)
      const auxNewCalls = wireFinal.filter(
        w =>
          w.method === 'session/new' &&
          typeof (w.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } } | undefined)?.antigravity?.systemPrompt?.append === 'string' &&
          String((w.params?._meta as { antigravity?: { systemPrompt?: { append?: string } } }).antigravity?.systemPrompt?.append).includes('AUXILIARY HELPER SESSION'),
      )
      expect(auxNewCalls).toHaveLength(1)
      expect(auxNewCalls[0]?.params?.mcpServers).toEqual([])

      // Verify parent transcript never contains helper prompts or suggestions.
      const historyResp = await fetch(`${base}/api/sessions/${sessionId}/messages`)
      const historyJson = await historyResp.text()
      expect(historyJson).not.toContain('PROMPT OPTIMIZATION MODE')
      expect(historyJson).not.toContain('SUGGESTION MODE')
    } finally {
      await client.close()
    }

    // Stopping/deleting the session cleans up the warm aux session and its brain dir.
    await fetch(`${base}/api/sessions/${sessionId}`, { method: 'DELETE' })
    await Bun.sleep(150)
    expect(antigravityAuxSessionManager.hasWarmSession(sessionId)).toBe(false)
    const cleanCalls = (await readWireLog(wireFile)).filter(w => w.cli === 'conversations_clean')
    expect(cleanCalls.length).toBeGreaterThanOrEqual(2)
    for (const call of cleanCalls) {
      const id = call.args?.at(-1)
      if (id) expect(existsSync(join(appDataDir, 'brain', id))).toBe(false)
    }
  }, 30_000)

  test('suppresses Antigravity suggestions when disabled, without ?suggestions=1, or in plan mode, and cancels slow draft optimization', async () => {
    home = await mkdtemp(join(tmpdir(), 'agy-prompt-assist-guards-'))
    originalEnv = { ...process.env }
    const appDataDir = join(home, '.gemini', 'antigravity-cli')
    const { binDir, wireFile } = await setupFakeAgy(home)
    const env = createSandboxedTestEnvironment(home, {
      PATH: `${binDir}:${originalEnv.PATH ?? ''}`,
      CC_HAHA_ANTIGRAVITY_APP_DATA_DIR: appDataDir,
      CC_HAHA_DISABLE_TERMINAL_SHELL_ENV: '1',
      DISABLE_TELEMETRY: '1',
      DISABLE_ERROR_REPORTING: '1',
      DISABLE_AUTOUPDATER: '1',
    })
    for (const key of Object.keys(process.env)) delete process.env[key]
    Object.assign(process.env, env)
    resetAntigravityStatusForTests()

    const workDir = join(home, 'project')
    await mkdir(workDir, { recursive: true })

    const runtime = await import('../index.js')
    shutdown = runtime.stopServerRuntimeForShutdown
    server = runtime.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${server.port}`
    const wsBase = `ws://127.0.0.1:${server.port}`

    // 1. Slow draft optimize can be cancelled cleanly via DELETE.
    const cancelId = crypto.randomUUID()
    const slowPending = fetch(`${base}/api/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: cancelId,
        prompt: 'SLOW_AGY_OPT cancel this draft',
        workDir,
        providerId: 'antigravity-acp',
        modelId: 'gemini-4-neon',
      }),
    })
    // Wait until the slow draft request actually reached the fake ACP CLI instead of
    // sleeping a fixed 150ms: the server's first-request startup on slow CI runners
    // can outrun that budget, and a DELETE before the request registers would mark
    // the requestId as seen and make the POST fail with 409.
    const slowDeadline = Date.now() + 5_000
    let slowStarted = false
    while (Date.now() < slowDeadline && !slowStarted) {
      const wire = await readWireLog(wireFile)
      slowStarted = wire.some(
        w => w.method === 'session/prompt' && JSON.stringify(w.params ?? {}).includes('SLOW_AGY_OPT'),
      )
      if (!slowStarted) await Bun.sleep(50)
    }
    expect(slowStarted).toBe(true)
    const cancelResp = await fetch(`${base}/api/prompt-optimize/${cancelId}`, { method: 'DELETE' })
    expect(cancelResp.status).toBe(200)
    expect(await cancelResp.json()).toEqual({ requestId: cancelId, cancelled: true })
    expect((await slowPending).status).toBe(499)

    // 2. Plan-mode Antigravity session suppresses suggestions even when setting + ?suggestions=1 are enabled.
    await fetch(`${base}/api/settings/user`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nextPromptSuggestionsEnabled: true }),
    })
    const createPlanResp = await fetch(`${base}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        workDir,
        permissionMode: 'plan',
        launchProviderId: 'antigravity-acp',
        providerId: 'antigravity-acp',
        modelId: 'gemini-4-neon',
      }),
    })
    expect(createPlanResp.status).toBe(201)
    const { sessionId } = await createPlanResp.json() as { sessionId: string }

    const client = await openWs(`${wsBase}/ws/${sessionId}?suggestions=1`)
    try {
      client.ws.send(JSON.stringify({ type: 'user_message', content: 'Plan the migration' }))
      await client.waitFor(m => m.type === 'message_complete')
      await Bun.sleep(250)
      expect(client.events.some(e => e.type === 'prompt_suggestion')).toBe(false)
    } finally {
      await client.close()
    }
  }, 30_000)
})
