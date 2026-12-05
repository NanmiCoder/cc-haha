import { expect, spyOn, test } from 'bun:test'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSandboxedTestEnvironment } from '../../../../scripts/pr/test-environment.js'

async function eventually<T>(read: () => Promise<T>, ready: (value: T) => boolean, label: string): Promise<T> {
  const deadline = Date.now() + 10_000
  let value: T
  do {
    value = await read()
    if (ready(value)) return value
    await Bun.sleep(20)
  } while (Date.now() < deadline)
  throw new Error(`${label}: ${JSON.stringify(value!)}`)
}

async function collaborationSandbox(overrides: Record<string, string> = {}) {
  const home = await mkdtemp(join(tmpdir(), 'session-collaboration-e2e-'))
  const original = { ...process.env }
  const env = createSandboxedTestEnvironment(home, {
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', DISABLE_AUTOUPDATER: '1', ...overrides,
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, env)
  return {
    home, configDir: env.CLAUDE_CONFIG_DIR!,
    async cleanup() {
      for (const key of Object.keys(process.env)) delete process.env[key]
      Object.assign(process.env, original)
      await rm(home, { recursive: true, force: true })
    },
  }
}

test('desktop host dispatches independent sessions, exchanges messages, exposes history and stops the group', async () => {
  const { home, cleanup } = await collaborationSandbox({
    CLAUDE_CLI_PATH: fileURLToPath(new URL('../fixtures/mock-sdk-cli.ts', import.meta.url)), MOCK_SDK_STREAM_DELAY_MS: '100',
  })
  let server: ReturnType<typeof Bun.serve> | undefined
  let socket: WebSocket | undefined
  let shutdown: (() => Promise<void>) | undefined
  let restoreStartup = () => {}
  try {
    const workDir = join(home, 'project')
    await mkdir(workDir)
    const runtime = await import('../../index.js')
    shutdown = runtime.stopServerRuntimeForShutdown
    server = runtime.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${server.port}`
    async function api(path: string, body?: unknown, headers?: Record<string, string>) {
      const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
      const data = await response.json()
      if (!response.ok) throw new Error(`${path}: ${response.status} ${JSON.stringify(data)}`)
      return data as any
    }
    const provider = await api('/api/providers', { presetId: 'custom', name: 'Collaboration fixture', apiKey: 'fake-key', baseUrl: 'http://127.0.0.1:1', apiFormat: 'anthropic', models: { main: 'mock-opus', haiku: 'mock-opus', sonnet: 'mock-opus', opus: 'mock-opus' } })
    await api(`/api/providers/${provider.provider?.id ?? provider.id}/activate`, {})
    const root = await api('/api/sessions', { workDir })
    const events: any[] = []
    socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws/${root.sessionId}`)
    socket.addEventListener('message', event => events.push(JSON.parse(String(event.data))))
    await eventually(async () => events, values => values.some(value => value.type === 'connected'), 'root websocket')
    socket.send(JSON.stringify({ type: 'user_message', content: 'Coordinate independent tasks' }))
    await eventually(async () => events, values => values.some(value => value.type === 'message_complete'), 'root initial turn')
    const { conversationService } = await import('../../services/conversationService.js')
    // Read only the synthetic process token minted in this isolated test server.
    const processRecord = (conversationService as unknown as { sessions: Map<string, { sdkToken: string }> }).sessions.get(root.sessionId)!
    const headers = { authorization: `Bearer ${processRecord.sdkToken}`, 'x-session-id': root.sessionId }
    const tool = (action: string, body: unknown) => api(`/api/session-collaboration/${action}`, body, headers)
    const startSession = conversationService.startSession.bind(conversationService)
    // A launched batch can still be starting its CLI. Reproduce that boundary
    // explicitly instead of depending on a fast or slow CI scheduler.
    let releaseStarts!: () => void
    const childStartup = new Promise<void>(resolve => { releaseStarts = resolve })
    const startup = spyOn(conversationService, 'startSession').mockImplementation(async (...args) => {
      if (args[0] !== root.sessionId) await childStartup
      return startSession(...args)
    })
    restoreStartup = () => { releaseStarts(); startup.mockRestore() }
    const proposals = await Promise.all([
      tool('create', { prompt: 'MOCK_RECONNECT_GATE Review alpha', title: 'Alpha session', requestId: 'alpha-create' }),
      tool('create', { prompt: 'MOCK_RECONNECT_GATE Review beta', title: 'Beta session', requestId: 'beta-create' }),
    ])
    expect(proposals.every(batch => batch.state === 'review' && batch.sessions.every((item: any) => !item.sessionId))).toBe(true)
    const children = []
    for (const batch of proposals) {
      const accepted = await api(`/api/session-collaboration/${root.sessionId}/batches/${encodeURIComponent(batch.id)}/confirm`, { expectedRevision: batch.revision })
      expect(['launching', 'launched']).toContain(accepted.state)
      const snapshot = await eventually(() => api(`/api/session-collaboration/${root.sessionId}/delegation`), value => value.batches.some((item: any) => item.id === batch.id && item.state === 'launched'), 'batch launched')
      children.push(snapshot.batches.find((item: any) => item.id === batch.id).sessions[0])
    }
    expect(new Set([root.sessionId, ...children.map(child => child.sessionId)]).size).toBe(3)
    const busyDelivery = await tool('send', { targetSessionId: children[0].sessionId, content: 'Progress while running', messageId: 'busy-message' })
    expect(['queued', 'accepted']).toContain(busyDelivery.status)
    expect(conversationService.hasSession(children[0].sessionId)).toBe(false)
    restoreStartup()
    for (const child of children) {
      await eventually(async () => conversationService.getRecentSdkMessages(child.sessionId),
        messages => messages.some(message => message.type === 'stream_event' && message.event?.type === 'message_start'), 'child CLI reached the stream gate')
    }
    const childToken = (conversationService as unknown as { sessions: Map<string, { sdkToken: string }> }).sessions.get(children[0].sessionId)!.sdkToken
    const peerDelivery = await api('/api/session-collaboration/send', { targetSessionId: children[1].sessionId, content: 'Peer finding from alpha', messageId: 'peer-message' }, { authorization: `Bearer ${childToken}`, 'x-session-id': children[0].sessionId })
    expect(peerDelivery.sourceSessionId).toBe(children[0].sessionId)
    for (const child of children) {
      expect(conversationService.getRecentSdkMessages(child.sessionId).some(message => message.type === 'result')).toBe(false)
      await conversationService.requestControl(child.sessionId, { subtype: 'mock_release_reconnect_stream' }, 1000)
    }
    const groupPath = `/api/session-collaboration/${root.sessionId}/status`
    const completed = await eventually(() => api(groupPath), status => children.every(child => status.members.some((member: any) => member.sessionId === child.sessionId && member.state === 'completed')) && status.messages.filter((message: any) => message.targetSessionId !== root.sessionId).every((message: any) => message.status === 'consumed'), 'children completed')
    expect(completed.members).toHaveLength(3)
    expect(completed.messages.filter((message: any) => message.targetSessionId !== root.sessionId).every((message: any) => message.status === 'consumed')).toBe(true)
    expect(completed.messages.some((message: any) => message.targetSessionId === root.sessionId)).toBe(true)
    const alternate = await api('/api/providers', { presetId: 'custom', name: 'Alternate fixture', apiKey: 'fake-key-2', baseUrl: 'http://127.0.0.1:1', apiFormat: 'anthropic', models: { main: 'mock-opus', haiku: 'mock-opus', sonnet: 'mock-opus', opus: 'mock-opus' } })
    const alternateId = alternate.provider?.id ?? alternate.id
    await tool('send', { targetSessionId: children[0].sessionId, content: 'Finish this turn before changing provider', messageId: 'before-change' })
    const change = await api(`/api/session-collaboration/${root.sessionId}/model-changes`, {
      requestId: 'after-turn-change', mode: 'after_turn', selections: [{ sessionId: children[0].sessionId, runtime: { providerId: alternateId, modelId: 'mock-opus' } }],
    })
    // The route does not wait: when the child's turn ends while the change is
    // being recorded, the change is already applying when the route answers.
    expect(['pending', 'applying', 'applied']).toContain(change.state)
    const changed = await eventually(() => api(`/api/session-collaboration/${root.sessionId}/delegation`), value => value.changes.some((item: any) => item.id === change.id && item.state === 'applied'), 'after-turn provider applied')
    expect(changed.sessions.find((item: any) => item.sessionId === children[0].sessionId)?.runtime).toMatchObject({ providerId: alternateId, modelId: 'mock-opus' })
    const listed = await api('/api/sessions')
    for (const child of children) {
      expect(listed.sessions.some((session: any) => session.id === child.sessionId)).toBe(true)
      const history = await tool('read', { sessionId: child.sessionId, limit: 3 })
      expect(JSON.stringify(history)).toContain('Review')
    }
    const sent = await tool('send', { targetSessionId: children[0].sessionId, content: 'Second assignment', messageId: 'second-assignment' })
    const duplicate = await tool('send', { targetSessionId: children[0].sessionId, content: 'Second assignment', messageId: 'second-assignment' })
    expect(duplicate.id).toBe(sent.id)
    await eventually(() => api(groupPath), status => status.messages.some((message: any) => message.id === sent.id && message.status === 'consumed'), 'followup consumed')
    // Exercise the idle host admission path, where peer text previously ran
    // the desktop /clear command before reaching the CLI's literal inbox.
    await eventually(() => api(groupPath), status => status.members.some((member: any) => member.sessionId === children[0].sessionId && member.state === 'completed'), 'followup completed')
    await tool('send', { targetSessionId: children[0].sessionId, content: '/clear', messageId: 'literal-clear' })
    await eventually(() => api(groupPath), status => status.messages.some((message: any) => message.id === 'literal-clear' && message.status === 'consumed'), 'literal peer command consumed')
    await eventually(() => api(groupPath), status => status.members.some((member: any) => member.sessionId === children[0].sessionId && member.state === 'completed'), 'literal peer command completed')
    const preserved = await tool('read', { sessionId: children[0].sessionId, limit: 10 })
    expect(JSON.stringify(preserved)).toContain('Review alpha')
    expect(JSON.stringify(preserved)).toContain('/clear')
    await api(`/api/session-collaboration/${root.sessionId}/stop`, {})
    const stopped = await api(groupPath)
    expect(stopped.members.every((member: any) => member.stopped)).toBe(true)
    expect(events.some(event => event.type === 'system_notification' && event.subtype === 'session_collaboration_updated')).toBe(true)
  } finally {
    restoreStartup()
    socket?.close()
    await shutdown?.()
    server?.stop(true)
    await cleanup()
  }
}, 30_000)

test('delegation polling quarantines a zero-filled store once and the same host can persist new work', async () => {
  const { home, configDir, cleanup } = await collaborationSandbox()
  const directory = join(configDir, 'cc-haha', 'session-collaboration')
  const statePath = join(directory, 'state.json')
  const original = Buffer.alloc(612)
  let server: ReturnType<typeof Bun.serve> | undefined
  let shutdown: (() => Promise<void>) | undefined
  try {
    await mkdir(directory, { recursive: true })
    await writeFile(statePath, original)
    const runtime = await import('../../index.js')
    const { diagnosticsService } = await import('../../services/diagnosticsService.js')
    shutdown = runtime.stopServerRuntimeForShutdown
    server = runtime.startServer(0, '127.0.0.1')
    const base = `http://127.0.0.1:${server.port}`
    const created = await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workDir: home }) })
    expect(created.ok).toBe(true)
    const { sessionId } = await created.json()
    const route = `/api/session-collaboration/${sessionId}/delegation`
    const poll = () => fetch(base + route)
    const responses = await Promise.all([poll(), poll()])
    responses.push(await poll())
    expect(responses.map(r => r.status)).toEqual([200, 200, 200])
    const snapshots = await Promise.all(responses.map(r => r.json()))
    const backup = snapshots[0].stateResetBackup
    expect(backup).toMatch(/^state\.json\.corrupt-/)
    for (const snapshot of snapshots) {
      expect(snapshot).toMatchObject({ stateResetBackup: backup, batches: [], status: { revision: 0, members: [], messages: [] } })
    }
    // Polling alone must not create a replacement file (or another backup).
    expect(await readdir(directory)).toEqual([backup])
    expect(await readFile(join(directory, backup))).toEqual(original)
    await diagnosticsService.drainForMigration()
    const events = (await readFile(diagnosticsService.getDiagnosticsPath(), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(events.filter(e => e.type === 'session_collaboration_state_reset')).toHaveLength(1)
    expect(events.filter(e => e.type === 'api_request_failed' && e.details?.path === route)).toHaveLength(0)

    const stopped = await fetch(`${base}/api/session-collaboration/${sessionId}/stop`, { method: 'POST' })
    expect(stopped.status).toBe(200)
    expect(JSON.parse(await readFile(statePath, 'utf8')).members[sessionId].stopped).toBe(true)
    expect((await (await poll()).json()).status.members).toMatchObject([{ sessionId, stopped: true }])
    expect(await readFile(join(directory, backup))).toEqual(original)
  } finally {
    await shutdown?.()
    server?.stop(true)
    await cleanup()
  }
})
