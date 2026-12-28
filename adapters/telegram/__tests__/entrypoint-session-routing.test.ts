import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServerWebSocket } from 'bun'
import { SessionStore } from '../../common/session-store.js'
import { WsBridge, type ServerMessage } from '../../common/ws-bridge.js'
import { AttachmentStore } from '../../common/attachment/attachment-store.js'
import { adapterMigrationLifecycle } from '../../common/migration-lifecycle.js'

// Import the actual entrypoint with isolated configuration. Telegram API calls
// terminate in grammY's documented transformer; HTTP and WS use loopback only.
describe('Telegram entrypoint session routing', () => {
  const envKeys = ['CLAUDE_CONFIG_DIR', 'TELEGRAM_BOT_TOKEN', 'ADAPTER_SERVER_URL', 'ADAPTER_ALLOWED_PROJECT_ROOTS', 'ADAPTER_DEFAULT_PROJECT_DIR', 'CLAUDE_ADAPTER_DEFAULT_WORK_DIR', 'CC_HAHA_LOCAL_ACCESS_TOKEN']
  const previousEnv = new Map<string, string | undefined>()
  let directory: string
  let outsideProject: string
  let project: string
  let worktree: string
  let recentProjectsOverride: Array<{ projectName: string; realPath: string; projectPath: string; branch?: string; sessionCount: number }> | undefined
  let entry: typeof import('../index.js')
  let server: ReturnType<typeof Bun.serve<{ sessionId: string }>>
  let store: SessionStore
  let nextId = 100
  const apiCalls: Array<{ method: string; payload: any; messageId?: number }> = []
  const requests: string[] = []
  const messages: Array<{ sessionId: string; message: any }> = []
  const sockets = new Map<string, Set<ServerWebSocket<{ sessionId: string }>>>()
  const sessionPaths = new Map<string, string>()
  const activeLeases = new Set<string>()
  const acceptedLeases: string[] = []
  const protectedDownloads: boolean[] = []
  let permissionDelivery: { requestId: string; gate: Promise<void>; fail: boolean } | undefined

  async function eventually(assertion: () => void): Promise<void> {
    const deadline = Date.now() + 2500
    while (true) {
      try { assertion(); return } catch (error) {
        if (Date.now() >= deadline) throw error
        await new Promise((resolve) => setTimeout(resolve, 10))
      }
    }
  }

  function texts(chatId: number): string[] {
    return apiCalls.filter((call) => call.payload.chat_id === chatId && call.payload.text).map((call) => call.payload.text)
  }

  async function text(chatId: number, value: string, options: { userId?: number; messageId?: number; photo?: boolean } = {}): Promise<void> {
    const messageId = options.messageId ?? nextId++
    const message = {
      message_id: messageId,
      date: 1,
      chat: { id: chatId, type: 'private' },
      from: { id: options.userId ?? 7, is_bot: false, first_name: 'Fixture' },
      ...(options.photo ? {
        photo: [{ file_id: 'fixture-photo', file_unique_id: 'unique', width: 1, height: 1 }],
        caption: value,
      } : {
        text: value,
        ...(value.startsWith('/') ? { entities: [{ type: 'bot_command', offset: 0, length: value.split(' ')[0].length }] } : {}),
      }),
    }
    await entry.bot.handleUpdate({ update_id: messageId, message } as any)
  }

  async function callback(chatId: number, data: string, id = `callback-${nextId++}`): Promise<void> {
    await entry.bot.handleUpdate({
      update_id: nextId++,
      callback_query: {
        id, data, chat_instance: 'fixture',
        from: { id: 7, is_bot: false, first_name: 'Fixture' },
        message: { message_id: 1, date: 1, chat: { id: chatId, type: 'private' }, text: 'fixture menu' },
      },
    } as any)
  }

  function broadcast(sessionId: string, message: unknown): void {
    for (const socket of sockets.get(sessionId) ?? []) socket.send(JSON.stringify(message))
  }

  beforeAll(async () => {
    for (const key of envKeys) previousEnv.set(key, process.env[key])
    directory = realpathSync(mkdtempSync(join(tmpdir(), 'telegram-entry-')))
    outsideProject = realpathSync(mkdtempSync(join(tmpdir(), 'telegram-outside-')))
    project = join(directory, 'repo')
    worktree = join(directory, 'repo-feature')
    mkdirSync(project)
    mkdirSync(worktree)
    for (const id of ['old', 'history', 'running', 'stream']) sessionPaths.set(id, id === 'history' ? worktree : project)
    server = Bun.serve<{ sessionId: string }>({
      hostname: '127.0.0.1', port: 0,
      async fetch(request, server) {
        const url = new URL(request.url)
        requests.push(`${request.method} ${url.pathname}`)
        if (url.pathname.startsWith('/ws/')) {
          if (server.upgrade(request, { data: { sessionId: url.pathname.split('/')[2] } })) return
          return new Response('upgrade failed', { status: 400 })
        }
        if (url.pathname === '/api/sessions/power-activity-lease') {
          const { leaseId, active } = await request.json() as { leaseId: string; active: boolean }
          if (active) activeLeases.add(leaseId)
          else activeLeases.delete(leaseId)
          return Response.json({ ok: true })
        }
        if (url.pathname === '/api/sessions/recent-projects') return Response.json({ projects: recentProjectsOverride ?? [{ projectName: 'repo', realPath: project, projectPath: '-fixture-repo', branch: 'main', sessionCount: 3 }] })
        if (url.pathname === '/api/sessions' && request.method === 'POST') {
          const body = await request.json() as { workDir: string }
          const sessionId = `created-${nextId++}`
          sessionPaths.set(sessionId, body.workDir)
          return Response.json({ sessionId })
        }
        if (url.pathname === '/api/sessions') return Response.json({
          sessions: ['history', 'running', 'old'].map((id, index) => ({ id, title: `${id} title`, createdAt: '2026-01-01', modifiedAt: `2026-06-0${3 - index}`, workDir: sessionPaths.get(id), projectRoot: project, projectPath: '-fixture-repo', workDirExists: true, messageCount: 4 })), total: 3,
        })
        const sessionId = url.pathname.split('/')[3]
        if (sessionPaths.has(sessionId)) return Response.json({ workDir: sessionPaths.get(sessionId), repoName: 'repo', branch: 'main' })
        if (url.pathname === '/api/skills') return Response.json({ skills: [{ name: 'fixture', displayName: 'Fixture', description: 'Fixture skill', source: 'plugin', userInvocable: true }] })
        if (url.pathname === '/api/models/current') return Response.json({ model: { id: 'fixture-model' } })
        if (url.pathname === '/api/tasks') return Response.json({ tasks: [] })
        return new Response('Unexpected fixture endpoint', { status: 404 })
      },
      websocket: {
        open(socket) {
          const peers = sockets.get(socket.data.sessionId) ?? new Set()
          peers.add(socket)
          sockets.set(socket.data.sessionId, peers)
          socket.send(JSON.stringify({ type: 'connected' }))
          socket.send(JSON.stringify({ type: 'permission_requests_snapshot', turnActive: socket.data.sessionId === 'running', toolRequestIds: [], computerUseRequestIds: [] }))
        },
        message(socket, raw) {
          const message = JSON.parse(String(raw))
          messages.push({ sessionId: socket.data.sessionId, message })
          if (typeof message.powerActivityLeaseId === 'string' && activeLeases.delete(message.powerActivityLeaseId)) acceptedLeases.push(message.powerActivityLeaseId)
          if (message.content === '/clear') socket.send(JSON.stringify({ type: 'message_complete' }))
        },
        close(socket) { sockets.get(socket.data.sessionId)?.delete(socket) },
      },
    })
    process.env.CLAUDE_CONFIG_DIR = directory
    process.env.TELEGRAM_BOT_TOKEN = '12345:fixture-token'
    process.env.ADAPTER_SERVER_URL = `ws://127.0.0.1:${server.port}`
    process.env.ADAPTER_ALLOWED_PROJECT_ROOTS = directory
    process.env.ADAPTER_DEFAULT_PROJECT_DIR = project
    process.env.CLAUDE_ADAPTER_DEFAULT_WORK_DIR = project
    process.env.CC_HAHA_LOCAL_ACCESS_TOKEN = 'fixture-local-token'
    writeFileSync(join(directory, 'adapters.json'), JSON.stringify({ telegram: { allowedUsers: [7], defaultWorkDir: project, allowedProjectRoots: [directory] } }))
    store = new SessionStore(join(directory, 'adapter-sessions.json'))
    entry = await import('../index.js')
    entry.bot.botInfo = { id: 12345, is_bot: true, first_name: 'Fixture', username: 'fixture_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_manage_bots: false, can_connect_to_business: false, has_main_web_app: false, has_topics_enabled: false, allows_users_to_create_topics: false }
    entry.bot.api.config.use(async (_previous, method, payload) => {
      const call: { method: string; payload: any; messageId?: number } = { method, payload }
      apiCalls.push(call)
      if (method === 'sendMessage' && permissionDelivery &&
        String((payload as any).text).includes(permissionDelivery.requestId) && (payload as any).reply_markup) {
        await permissionDelivery.gate
        if (permissionDelivery.fail) throw new Error('Fixture permission send failed')
      }
      if (method === 'getFile') {
        // All media is deferred until the authorized inbound lease is held.
        protectedDownloads.push(activeLeases.size > 0)
        throw new Error('Fixture download rejected before network')
      }
      if (['answerCallbackQuery', 'deleteMessage'].includes(method)) {
        return { ok: true, result: true } as any
      }
      const messageId = nextId++
      call.messageId = messageId
      return { ok: true, result: { message_id: messageId, date: 1, chat: { id: (payload as any).chat_id, type: 'private' }, text: (payload as any).text } } as any
    })
  })

  afterAll(async () => {
    entry?.stopTelegramAdapter()
    await server?.stop(true)
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    if (directory) rmSync(directory, { recursive: true, force: true })
    if (outsideProject) rmSync(outsideProject, { recursive: true, force: true })
  })

  it.each([false, true])('deduplicates pending permission delivery and preserves resolution (send fails=%s)', async (fail) => {
    const chatId = fail ? 722 : 721
    const sessionId = `permission-${chatId}`
    sessionPaths.set(sessionId, project)
    store.set(String(chatId), sessionId, project)
    const registrations = spyOn(WsBridge.prototype, 'onServerMessage')
    let handle!: (message: ServerMessage) => Promise<void>
    try {
      await text(chatId, 'Permission fixture')
      handle = registrations.mock.calls.find(([id]) => id === String(chatId))![1] as typeof handle
    } finally {
      registrations.mockRestore()
    }
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const request = { type: 'permission_request', requestId: `duplicate-${chatId}`, toolName: 'Bash', input: {} }
    permissionDelivery = { requestId: request.requestId, gate, fail }
    const first = handle(request).catch(error => error)
    const duplicate = handle(request).catch(error => error)
    const status = async () => {
      const before = texts(chatId).length
      await text(chatId, '/status')
      await eventually(() => expect(texts(chatId).length).toBeGreaterThan(before))
      return texts(chatId).at(-1)!
    }
    try {
      expect(await status()).toContain('审批: 1 个待确认')
      const calls = apiCalls.filter(call => call.payload.chat_id === chatId && call.payload.reply_markup && String(call.payload.text).includes(request.requestId))
      expect(calls).toHaveLength(1)
    } finally {
      release()
      await Promise.all([first, duplicate])
      permissionDelivery = undefined
    }
    // A failed send still leaves the approval available for a manual response.
    expect(await status()).toContain('审批: 1 个待确认')
    await handle({ type: 'permission_requests_snapshot', toolRequestIds: [request.requestId], turnActive: true })
    await handle(request)
    await handle(request)
    expect(apiCalls.filter(call => call.payload.chat_id === chatId && call.payload.reply_markup && String(call.payload.text).includes(request.requestId)))
      .toHaveLength(fail ? 2 : 1)
    expect(await status()).toContain('审批: 1 个待确认')
    await handle({ type: 'permission_resolved', permissionType: 'tool', requestId: request.requestId })
    expect(await status()).not.toContain('待确认')
    await handle({ type: 'message_complete' })
  })

  it('retains the original session and project through reconnect timeout and retries that conversation', async () => {
    const chatId = 709
    store.set(String(chatId), 'history', worktree)
    const originalBinding = store.get(String(chatId))
    const creationsBefore = requests.filter((request) => request === 'POST /api/sessions').length
    const failedOpen = spyOn(WsBridge.prototype, 'waitForOpen').mockImplementationOnce(async function (this: WsBridge, id) {
      this.resetSession(id)
      return false
    })
    try {
      await text(chatId, 'Continue after reconnect')
      expect(store.get(String(chatId))).toEqual(originalBinding)
      expect(requests.filter((request) => request === 'POST /api/sessions').length).toBe(creationsBefore)
      expect(messages.some((item) => item.message.content === 'Continue after reconnect')).toBe(false)
      expect(texts(chatId).at(-1)).toContain('已保留会话和工作目录')
      expect(texts(chatId).at(-1)).not.toContain('/new')

      await text(chatId, 'Retry the original conversation')
      await eventually(() => expect(messages.some((item) => item.sessionId === 'history' && item.message.content === 'Retry the original conversation')).toBe(true))
      expect(store.get(String(chatId))).toEqual(originalBinding)
      expect(requests.filter((request) => request === 'POST /api/sessions').length).toBe(creationsBefore)
      broadcast('history', { type: 'message_complete' })
    } finally {
      failedOpen.mockRestore()
    }
  })

  it('protects media before download and hands the lease to the accepted message', async () => {
    const before = acceptedLeases.length
    const downloadsBefore = protectedDownloads.length
    await text(712, 'protected download caption', { photo: true })
    await eventually(() => expect(acceptedLeases.length).toBe(before + 1))
    expect(protectedDownloads.slice(downloadsBefore)).toEqual([true])
    const requestsBefore = requests.length
    await text(712, 'outsider download', { photo: true, userId: 99 })
    expect(protectedDownloads).toHaveLength(downloadsBefore + 1)
    expect(requests).toHaveLength(requestsBefore)
  })

  it.each(['status', 'stop', 'clear'] as const)('preserves the session and project when /%s cannot reconnect, then retries the original session', async (command) => {
    const chatId = nextId++
    const sessionId = `retry-${command}`
    sessionPaths.set(sessionId, worktree)
    store.set(String(chatId), sessionId, worktree)
    const originalBinding = store.get(String(chatId))
    const creationsBefore = requests.filter((request) => request === 'POST /api/sessions').length
    const sendMessage = spyOn(WsBridge.prototype, 'sendUserMessage')
    const sendStop = spyOn(WsBridge.prototype, 'sendStopGeneration')
    const failedOpen = spyOn(WsBridge.prototype, 'waitForOpen').mockImplementationOnce(async function (this: WsBridge, id) {
      this.resetSession(id)
      return false
    })
    try {
      await text(chatId, `/${command}`)
      // /stop and /clear dispatch asynchronously, so wait for their failure reply.
      await eventually(() => expect(texts(chatId).at(-1)).toContain('已保留会话和工作目录'))
      expect(store.get(String(chatId))).toEqual(originalBinding)
      expect(requests.filter((request) => request === 'POST /api/sessions').length).toBe(creationsBefore)
      expect(sendMessage).not.toHaveBeenCalled()
      expect(sendStop).not.toHaveBeenCalled()
      expect(messages.filter((item) => item.sessionId === sessionId)).toEqual([])
      expect(texts(chatId).at(-1)).not.toContain('/new')

      await text(chatId, `/${command}`)
      await eventually(() => {
        if (command === 'status') {
          expect(texts(chatId).at(-1)).toContain(sessionId)
        } else if (command === 'stop') {
          expect(messages.some((item) => item.sessionId === sessionId && item.message.type === 'stop_generation')).toBe(true)
          expect(texts(chatId).at(-1)).toContain('已发送停止信号')
        } else {
          expect(messages.some((item) => item.sessionId === sessionId && item.message.content === '/clear')).toBe(true)
          expect(texts(chatId).some((value) => value.includes('已清空当前会话上下文'))).toBe(true)
        }
      })
      expect(store.get(String(chatId))).toEqual(originalBinding)
      expect(requests.filter((request) => request === 'POST /api/sessions').length).toBe(creationsBefore)
      expect(failedOpen).toHaveBeenCalledTimes(2)
    } finally {
      failedOpen.mockRestore()
      sendMessage.mockRestore()
      sendStop.mockRestore()
    }
  })

  it('runs registered history commands after authorization and deduplication', async () => {
    const before = requests.length
    await text(701, '/sessions', { userId: 99 })
    expect(texts(701).at(-1)).toContain('未授权')
    expect(requests.length).toBe(before)
    store.set('702', 'old', project)
    await text(702, '/sessions', { messageId: 10001 })
    const afterFirst = requests.length
    await text(702, '/sessions', { messageId: 10001 })
    expect(requests.length).toBe(afterFirst)
    await text(702, '/resume 1')
    expect(store.get('702')?.sessionId).toBe('history')
    expect(store.get('702')?.workDir).toBe(worktree)
    await text(702, 'Continue this history')
    await eventually(() => expect(messages.some((item) => item.sessionId === 'history' && item.message.content === 'Continue this history')).toBe(true))
    await text(702, '/sessions')
    await text(702, '/resume 3')
    expect(store.get('702')?.sessionId).toBe('history')
    expect(texts(702).at(-1)).toContain('/stop')
    broadcast('history', { type: 'message_complete' })
  })

  it('reads active-turn snapshots when resuming history before any status event', async () => {
    store.set('703', 'old', project)
    await text(703, '/sessions')
    await text(703, '/resume 2')
    expect(store.get('703')?.sessionId).toBe('running')
    await text(703, '/sessions')
    await text(703, '1')
    expect(store.get('703')?.sessionId).toBe('running')
    expect(texts(703).at(-1)).toContain('/stop')
  })

  it('serializes menu and text input and clears conflicting selection states', async () => {
    store.set('704', 'old', project)
    await Promise.all([text(704, '/sessions'), text(704, '/resume')])
    expect(texts(704).at(-1)).toContain('选择要恢复的项目')
    await text(704, '/resume 1')
    expect(texts(704).at(-1)).toContain('已过期')
    await callback(704, 'tgsel:resume_project:pick:0', 'dedup-callback')
    const afterFirst = requests.length
    await callback(704, 'tgsel:resume_project:pick:0', 'dedup-callback')
    expect(requests.length).toBe(afterFirst)
    await callback(704, 'tgsel:resume_session:pick:0')
    expect(store.get('704')?.sessionId).toBe('history')
    await text(704, '/sessions')
    await text(704, '/projects')
    await text(704, 'repo')
    expect(store.get('704')?.sessionId).toStartWith('created-')
    expect(store.get('704')?.workDir).toBe(project)
    await text(704, '/projects')
    await text(704, worktree)
    expect(store.get('704')?.workDir).toBe(worktree)
    await text(704, '/new')
    expect(store.get('704')?.workDir).toBe(project)
  })

  it('surfaces out-of-scope projects in /projects, /sessions, /resume, and /new', async () => {
    const inScope = { projectName: 'repo', realPath: project, projectPath: '-fixture-repo', branch: 'main', sessionCount: 3 }
    const outOfScope = { projectName: 'outside', realPath: outsideProject, projectPath: '-outside', branch: 'main', sessionCount: 1 }
    try {
      recentProjectsOverride = [inScope, outOfScope]
      await text(706, '/projects')
      expect(texts(706).at(-1)).toContain('repo')
      expect(texts(706).at(-1)).toContain('另有 1 个项目在 IM 允许的项目范围之外，未显示。')

      await text(706, '/sessions projects')
      expect(texts(706).at(-1)).toContain('repo')
      expect(texts(706).at(-1)).toContain('另有 1 个项目在 IM 允许的项目范围之外，未显示。')
      await text(706, '/cancel')

      await text(706, '/resume')
      expect(texts(706).at(-1)).toContain('repo')
      expect(texts(706).at(-1)).toContain('另有 1 个项目在 IM 允许的项目范围之外，未显示。')

      recentProjectsOverride = [outOfScope]
      await text(706, '/projects')
      expect(texts(706).at(-1)).toContain('找到 1 个项目，但都在 IM 允许的项目范围之外')

      await text(706, `/new ${outsideProject}`)
      expect(texts(706).at(-1)).toContain(`路径存在，但不在 IM 允许的项目范围内：${outsideProject}`)
    } finally {
      recentProjectsOverride = undefined
    }
  })

  it('keeps failed-download captions as conversation content and routes permission callbacks', async () => {
    store.set('705', 'old', project)
    await text(705, '/sessions')
    const logError = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await text(705, '/resume 1', { photo: true })
      expect(logError).toHaveBeenCalled()
    } finally {
      logError.mockRestore()
    }
    expect(store.get('705')?.sessionId).toBe('old')
    await eventually(() => expect(messages.some((item) => item.sessionId === 'old' && item.message.content === '/resume 1')).toBe(true))
    broadcast('old', { type: 'permission_request', requestId: 'fixture-request', toolName: 'Bash', input: { command: 'echo fixture' } })
    await eventually(() => expect(texts(705).some((value) => value.includes('fixture-request'))).toBe(true))
    await callback(705, 'permit:fixture-request:yes')
    await eventually(() => expect(messages.some((item) => item.message.type === 'permission_response' && item.message.requestId === 'fixture-request')).toBe(true))
    broadcast('old', { type: 'message_complete' })
    await text(705, '/clear')
    await eventually(() => expect(messages.some((item) => item.message.content === '/clear')).toBe(true))
  })

  it('updates model and busy state through existing Skill and model menu wiring', async () => {
    store.set('706', 'old', project)
    await text(706, '/model fixture-model')
    await eventually(() => expect(texts(706).some((value) => value.includes('已切换模型'))).toBe(true))
    await text(706, '/skills')
    await eventually(() => expect(texts(706).some((value) => value.includes('当前项目可用 Skills'))).toBe(true))
    await callback(706, 'tgsel:skill:pick:0')
    await text(706, '/sessions')
    await text(706, '/resume 1')
    expect(store.get('706')?.sessionId).toBe('old')
    expect(texts(706).at(-1)).toContain('/stop')
  })

  it('accepts desktop permission resolution and restores history after completion', async () => {
    store.set('707', 'old', project)
    await text(707, 'Need approval')
    broadcast('old', { type: 'permission_request', requestId: 'desktop-request', toolName: 'Bash', input: { command: 'echo fixture' } })
    await eventually(() => expect(texts(707).some((value) => value.includes('desktop-request'))).toBe(true))
    broadcast('old', { type: 'permission_resolved', permissionType: 'tool', requestId: 'desktop-request' })
    broadcast('old', { type: 'message_complete' })
    await text(707, '/status')
    await eventually(() => expect(texts(707).some((value) => value.includes('old'))).toBe(true))
    await text(707, '/stop')
    await eventually(() => expect(messages.some((item) => item.sessionId === 'old' && item.message.type === 'stop_generation')).toBe(true))
    await text(707, '/sessions')
    await text(707, '/resume 1')
    expect(store.get('707')?.sessionId).toBe('history')
    expect(texts(707).at(-1)).toContain('已恢复会话')
  })

  it('delivers a resumed answer and accepts text approval through the same entrypoint', async () => {
    store.set('708', 'stream', project)
    await text(708, 'Show the result')
    await eventually(() => expect(messages.some((item) => item.sessionId === 'stream' && item.message.content === 'Show the result')).toBe(true))
    broadcast('stream', { type: 'status', state: 'thinking', verb: 'Thinking' })
    broadcast('stream', { type: 'thinking', text: 'Checking the previous context' })
    broadcast('stream', { type: 'content_start', blockType: 'text' })
    broadcast('stream', { type: 'content_delta', text: 'Result from the restored session.' })
    broadcast('stream', { type: 'content_start', blockType: 'tool_use' })
    broadcast('stream', { type: 'tool_use_complete' })
    broadcast('stream', { type: 'tool_result' })
    broadcast('stream', { type: 'system_notification', subtype: 'init', data: { model: 'fixture-model' } })
    broadcast('stream', { type: 'permission_request', requestId: 'text-request', toolName: 'Bash', input: { command: 'echo fixture' } })
    await eventually(() => expect(texts(708).some((value) => value.includes('text-request'))).toBe(true))
    await text(708, '/allow text-request')
    await eventually(() => expect(messages.some((item) => item.sessionId === 'stream' && item.message.type === 'permission_response' && item.message.requestId === 'text-request')).toBe(true))
    broadcast('stream', { type: 'message_complete' })
    broadcast('stream', { type: 'error', message: 'Fixture turn failed' })
    await eventually(() => expect(texts(708).some((value) => value.includes('Fixture turn failed'))).toBe(true))
    expect(texts(708).some((value) => value.includes('Result from the restored session.'))).toBe(true)
    expect(texts(708).some((value) => value.includes('Checking the previous context'))).toBe(true)
  })

  it('clears buffered and streamed output state after a mid-turn non-signature error before the next turn', async () => {
    const chatId = 731
    const sessionId = 'error-cleanup'
    sessionPaths.set(sessionId, project)
    store.set(String(chatId), sessionId, project)

    // Turn 1 (streamed text already flushed across the 200-char threshold, then mid-turn error)
    await text(chatId, 'First task')
    await eventually(() => expect(messages.some((item) => item.sessionId === sessionId && item.message.content === 'First task')).toBe(true))
    const streamedPrefix = `Stale streamed prefix ${'x'.repeat(210)}`
    broadcast(sessionId, { type: 'status', state: 'thinking', verb: 'Thinking' })
    broadcast(sessionId, { type: 'content_start', blockType: 'text' })
    broadcast(sessionId, { type: 'content_delta', text: streamedPrefix })
    await eventually(() => expect(apiCalls.some((call) => call.payload.chat_id === chatId && call.method === 'editMessageText' && String(call.payload.text).includes('Stale streamed prefix'))).toBe(true))
    const turn1PlaceholderId = apiCalls.find((call) => call.payload.chat_id === chatId && call.method === 'sendMessage' && call.payload.text === '💭 思考中...')?.messageId
    expect(turn1PlaceholderId).toBeDefined()

    broadcast(sessionId, { type: 'error', message: 'Upstream API failed mid-turn' })
    await eventually(() => expect(texts(chatId).some((value) => value.includes('Upstream API failed mid-turn'))).toBe(true))
    const callsAfterTurn1Error = apiCalls.length

    // Turn 2 (clean succeeding turn directly after Turn 1's streamed mid-turn error)
    await text(chatId, 'Second task')
    await eventually(() => expect(messages.some((item) => item.sessionId === sessionId && item.message.content === 'Second task')).toBe(true))
    broadcast(sessionId, { type: 'status', state: 'thinking', verb: 'Thinking' })
    broadcast(sessionId, { type: 'content_start', blockType: 'text' })
    broadcast(sessionId, { type: 'content_delta', text: 'Fresh answer after streamed error.' })
    broadcast(sessionId, { type: 'message_complete' })
    await eventually(() => expect(apiCalls.slice(callsAfterTurn1Error).some((call) => call.payload.chat_id === chatId && call.method === 'editMessageText' && call.payload.text === 'Fresh answer after streamed error.')).toBe(true))

    const turn2Calls = apiCalls.slice(callsAfterTurn1Error).filter((call) => call.payload.chat_id === chatId)
    const turn2PlaceholderId = turn2Calls.find((call) => call.method === 'sendMessage' && call.payload.text === '💭 思考中...')?.messageId
    expect(turn2PlaceholderId).toBeDefined()
    expect(turn2PlaceholderId).not.toBe(turn1PlaceholderId)
    expect(turn2Calls.filter((call) => call.method === 'editMessageText').every((call) => call.payload.message_id === turn2PlaceholderId)).toBe(true)
    expect(turn2Calls.some((call) => String(call.payload.text ?? '').includes('Stale streamed prefix'))).toBe(false)

    // Turn 3 (short buffered text + mid-turn error followed by message_complete must not flush stale text)
    const callsBeforeTurn3 = apiCalls.length
    await text(chatId, 'Third task')
    await eventually(() => expect(messages.some((item) => item.sessionId === sessionId && item.message.content === 'Third task')).toBe(true))
    broadcast(sessionId, { type: 'status', state: 'thinking', verb: 'Thinking' })
    broadcast(sessionId, { type: 'content_start', blockType: 'text' })
    broadcast(sessionId, { type: 'content_delta', text: 'Unflushed stale fragment' })
    broadcast(sessionId, { type: 'error', message: 'Second upstream failure' })
    broadcast(sessionId, { type: 'message_complete' })
    await eventually(() => expect(texts(chatId).some((value) => value.includes('Second upstream failure'))).toBe(true))
    const turn3PlaceholderId = apiCalls.slice(callsBeforeTurn3).find((call) => call.payload.chat_id === chatId && call.method === 'sendMessage' && call.payload.text === '💭 思考中...')?.messageId
    expect(turn3PlaceholderId).toBeDefined()
    expect(turn3PlaceholderId).not.toBe(turn2PlaceholderId)
    const callsAfterTurn3Error = apiCalls.length

    // Turn 4 (clean succeeding turn after buffered error must not inherit Turn 3 text or placeholder)
    await text(chatId, 'Fourth task')
    await eventually(() => expect(messages.some((item) => item.sessionId === sessionId && item.message.content === 'Fourth task')).toBe(true))
    broadcast(sessionId, { type: 'status', state: 'thinking', verb: 'Thinking' })
    broadcast(sessionId, { type: 'content_start', blockType: 'text' })
    broadcast(sessionId, { type: 'content_delta', text: 'Fresh answer after buffered error.' })
    broadcast(sessionId, { type: 'message_complete' })
    await eventually(() => expect(apiCalls.slice(callsAfterTurn3Error).some((call) => call.payload.chat_id === chatId && call.method === 'editMessageText' && call.payload.text === 'Fresh answer after buffered error.')).toBe(true))

    const turn4Calls = apiCalls.slice(callsAfterTurn3Error).filter((call) => call.payload.chat_id === chatId)
    const turn4PlaceholderId = turn4Calls.find((call) => call.method === 'sendMessage' && call.payload.text === '💭 思考中...')?.messageId
    expect(turn4PlaceholderId).toBeDefined()
    expect(turn4PlaceholderId).not.toBe(turn1PlaceholderId)
    expect(turn4PlaceholderId).not.toBe(turn2PlaceholderId)
    expect(turn4PlaceholderId).not.toBe(turn3PlaceholderId)

    const turn4Edits = turn4Calls.filter((call) => call.method === 'editMessageText')
    expect(turn4Edits.every((call) => call.payload.message_id === turn4PlaceholderId)).toBe(true)
    expect(turn4Calls.some((call) => String(call.payload.text ?? '').includes('Stale streamed prefix'))).toBe(false)
    expect(turn4Calls.some((call) => String(call.payload.text ?? '').includes('Unflushed stale fragment'))).toBe(false)

    // Verify neither Turn 1's nor Turn 3's errored placeholder was ever edited after their respective errors
    const postTurn1EditsToOldPlaceholder = apiCalls
      .slice(callsAfterTurn1Error)
      .filter((call) => call.payload.chat_id === chatId && call.method === 'editMessageText' && call.payload.message_id === turn1PlaceholderId)
    expect(postTurn1EditsToOldPlaceholder).toEqual([])
    const postTurn3EditsToOldPlaceholder = apiCalls
      .slice(callsAfterTurn3Error)
      .filter((call) => call.payload.chat_id === chatId && call.method === 'editMessageText' && call.payload.message_id === turn3PlaceholderId)
    expect(postTurn3EditsToOldPlaceholder).toEqual([])
    expect(apiCalls.slice(callsBeforeTurn3).some((call) => call.payload.chat_id === chatId && String(call.payload.text ?? '').includes('Unflushed stale fragment'))).toBe(false)
  })

  it('starts the registered bot and publishes its menu without external access', async () => {
    const gc = spyOn(AttachmentStore.prototype, 'gc').mockResolvedValue({ removed: 0, bytes: 0 })
    const start = spyOn(entry.bot, 'start').mockImplementation(async (options) => { await options?.onStart?.(entry.bot.botInfo) })
    const previousListeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, process.listeners(signal)]))
    try {
      entry.startTelegramAdapter()
      await eventually(() => expect(apiCalls.some((call) => call.method === 'setMyCommands')).toBe(true))
      expect(gc).toHaveBeenCalledTimes(1)
      expect(start).toHaveBeenCalledTimes(1)
      const commands = apiCalls.find((call) => call.method === 'setMyCommands')!.payload.commands
      expect(commands.some((command: { command: string }) => command.command === 'sessions')).toBe(true)
    } finally {
      for (const [signal, listeners] of previousListeners) {
        for (const listener of process.listeners(signal)) {
          if (!listeners.includes(listener)) process.removeListener(signal, listener)
        }
      }
      start.mockRestore()
      gc.mockRestore()
    }
  })

  it('blocks real update ingress during migration and its registered shutdown waits for polling to stop', async () => {
    let cleanup!: () => Promise<void> | void
    let release!: () => void
    const pendingStop = new Promise<void>(resolve => { release = resolve })
    const register = spyOn(adapterMigrationLifecycle, 'registerShutdown').mockImplementation(callback => { cleanup = callback })
    const start = spyOn(entry.bot, 'start').mockResolvedValue()
    const running = spyOn(entry.bot, 'isRunning').mockReturnValue(true)
    const stop = spyOn(entry.bot, 'stop').mockImplementation(async () => { await pendingStop })
    const gc = spyOn(AttachmentStore.prototype, 'gc').mockResolvedValue({ removed: 0, bytes: 0 })
    const destroy = spyOn(WsBridge.prototype, 'destroy')
    const previousListeners = new Map(['SIGINT', 'SIGTERM'].map(signal => [signal, process.listeners(signal)]))
    try {
      entry.startTelegramAdapter()
      expect(register).toHaveBeenCalledTimes(1)
      Object.defineProperty(adapterMigrationLifecycle, 'isQuiescing', { configurable: true, get: () => true })
      const previousRequests = requests.length
      const previousMessages = messages.length
      await text(710, 'Should remain unadmitted')
      expect(requests).toHaveLength(previousRequests)
      expect(messages).toHaveLength(previousMessages)
      let completed = false
      const stopping = Promise.resolve(cleanup()).then(() => { completed = true })
      await Promise.resolve()
      expect(stop).toHaveBeenCalledTimes(1)
      expect(completed).toBe(false)
      expect(destroy).not.toHaveBeenCalled()
      release()
      await stopping
      expect(destroy).toHaveBeenCalledTimes(1)
    } finally {
      release()
      Reflect.deleteProperty(adapterMigrationLifecycle, 'isQuiescing')
      for (const [signal, listeners] of previousListeners) {
        for (const listener of process.listeners(signal)) {
          if (!listeners.includes(listener)) process.removeListener(signal, listener)
        }
      }
      for (const spy of [destroy, gc, stop, running, start, register]) spy.mockRestore()
    }
  })
})
