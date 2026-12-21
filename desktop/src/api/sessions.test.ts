import { afterEach, describe, expect, it, vi } from 'vitest'
import { setBaseUrl } from './client'
import { sessionsApi, type SessionHistoryPage } from './sessions'
import { mapHistoryMessagesToUiMessages } from '@/stores/chatStore'
import type { AgentTaskNotification } from '@/types/chat'
import type { MessageEntry } from '@/types/session'
import fullHistoryReplayPages from './__fixtures__/full-history-replay-pages.json'

describe('sessionsApi', () => {
  afterEach(() => {
    setBaseUrl('http://127.0.0.1:3456')
    vi.restoreAllMocks()
  })

  it('queries archived sessions separately and changes archive state without deleting history', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', {
      headers: { 'Content-Type': 'application/json' },
    }))
    await sessionsApi.list({ archived: true, limit: 50 })
    await sessionsApi.listProjectHistory({ projectRoot: '/workspace/repo', archived: true, limit: 50 })
    await sessionsApi.setArchived('session-1', true)
    await sessionsApi.setArchived('session-1', false)
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:3456/api/sessions?limit=50&archived=true')
    expect(fetchMock.mock.calls[1]?.[0]).toBe('http://127.0.0.1:3456/api/sessions/project-history?projectRoot=%2Fworkspace%2Frepo&limit=50&archived=true')
    expect(fetchMock.mock.calls.slice(2).map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      ['http://127.0.0.1:3456/api/sessions/session-1/archive', 'PATCH', '{"archived":true}'],
      ['http://127.0.0.1:3456/api/sessions/session-1/archive', 'PATCH', '{"archived":false}'],
    ])
  })

  it('lists a project history page without excluding sessions older than 30 days', async () => {
    const session = {
      id: 'old-session',
      title: 'Archived work',
      createdAt: '2020-01-01T00:00:00.000Z',
      modifiedAt: '2020-01-02T00:00:00.000Z',
      messageCount: 12,
      projectPath: '/workspace/older project',
      workDir: '/workspace/older project',
      workDirExists: true,
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
      sessions: [session],
      total: 51,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await sessionsApi.list({ project: session.projectPath, limit: 25, offset: 50 })

    expect(result).toEqual({ sessions: [session], total: 51 })
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:3456/api/sessions?project=%2Fworkspace%2Folder+project&limit=25&offset=50')
    expect(init).toMatchObject({ method: 'GET' })
  })

  it('requests one bounded sidebar preview per project', async () => {
    const response = {
      sessions: [],
      projects: [{ projectRoot: '/workspace/repo', total: 42 }],
      total: 42,
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(response), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    expect(await sessionsApi.list({ view: 'sidebar', perProjectLimit: 6 })).toEqual(response)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'http://127.0.0.1:3456/api/sessions?view=sidebar&perProjectLimit=6',
    )
  })

  it('fetches one historical session summary without requesting its messages', async () => {
    const summary = {
      id: 'historical-session',
      title: 'Old conversation',
      runtimeProviderId: 'fixture-provider',
      runtimeModelId: 'fixture-model',
      permissionMode: 'plan',
      workspaceState: 'worktree_removed',
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(summary), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    expect(await sessionsApi.getSummary(summary.id)).toEqual(summary)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:3456/api/sessions/historical-session/summary')
  })

  it('requests only status from the session inspector', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', {
      headers: { 'Content-Type': 'application/json' },
    }))

    await sessionsApi.getInspection('session-1', { statusOnly: true })

    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:3456/api/sessions/session-1/inspection?statusOnly=1')
  })

  it('requests only the context summary without calculating the breakdown', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('{}', {
      headers: { 'Content-Type': 'application/json' },
    }))
    await sessionsApi.getInspection('session-1', { includeContext: true, contextOnly: true, summaryOnly: true })
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:3456/api/sessions/session-1/inspection?includeContext=1&contextOnly=1&summaryOnly=1')
  })

  it.each([
    [{ projectRoot: '/workspace/repo with spaces', limit: 50, cursor: 'opaque+/=' }, 'projectRoot=%2Fworkspace%2Frepo+with+spaces&limit=50&cursor=opaque%2B%2F%3D'],
    [{ projectRoot: '/workspace/repo', limit: 50, beforeModifiedAt: '2026-08-01T00:00:00.000Z', beforeId: 'boundary-id' }, 'projectRoot=%2Fworkspace%2Frepo&limit=50&beforeModifiedAt=2026-08-01T00%3A00%3A00.000Z&beforeId=boundary-id'],
  ])('requests logical project history with an opaque cursor or initial boundary', async (params, expectedQuery) => {
    const page = { sessions: [], nextCursor: 'next-page' }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(page), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    expect(await sessionsApi.listProjectHistory(params)).toEqual(page)
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`http://127.0.0.1:3456/api/sessions/project-history?${expectedQuery}`)
  })

  it.each(['list', 'summary', 'project'] as const)('cancels an in-flight history %s request when the caller aborts', async (resource) => {
    const controller = new AbortController()
    let requestSignal: AbortSignal | null | undefined
    let resolveFetch!: (response: Response) => void
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementationOnce((_url, init) => {
      requestSignal = init?.signal
      return new Promise<Response>((resolve, reject) => {
        resolveFetch = resolve
        requestSignal?.addEventListener('abort', () => reject(requestSignal?.reason), { once: true })
      })
    })
    const options = { signal: controller.signal }
    const request = (resource === 'list'
      ? sessionsApi.list({ project: '/workspace/repo', limit: 25, offset: 25 }, options)
      : resource === 'summary'
        ? sessionsApi.getSummary('historical-session', options)
        : sessionsApi.listProjectHistory({ projectRoot: '/workspace/repo', limit: 50 }, options)).catch(error => error)

    try {
      expect(requestSignal?.aborted).toBe(false)
      controller.abort()

      expect(requestSignal?.aborted).toBe(true)
      await expect(request).resolves.toMatchObject({ name: 'AbortError' })
      expect(fetchMock).toHaveBeenCalledOnce()
    } finally {
      resolveFetch(new Response(JSON.stringify({ sessions: [], total: 0 })))
      await request
    }
  })

  it('posts branch requests to the session branch endpoint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      sessionId: 'branch-session',
      title: 'Branch',
      workDir: '/workspace/repo',
      sourceSessionId: 'source-session',
      targetMessageId: 'message-1',
    }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    }))

    setBaseUrl('http://127.0.0.1:49237')
    const result = await sessionsApi.branch('source-session', {
      targetMessageId: 'message-1',
      title: 'Branch',
    })

    expect(result.sessionId).toBe('branch-session')
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:49237/api/sessions/source-session/branch')
    expect(init).toMatchObject({
      method: 'POST',
      body: JSON.stringify({
        targetMessageId: 'message-1',
        title: 'Branch',
      }),
    })
  })

  it('deduplicates concurrent Git info requests for the same session', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    let resolveFetch!: (response: Response) => void
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => {
      resolveFetch = resolve
    }))

    const first = sessionsApi.getGitInfo('session-1')
    const second = sessionsApi.getGitInfo('session-1')

    expect(fetchMock).toHaveBeenCalledOnce()
    resolveFetch(new Response(JSON.stringify({
      branch: 'main',
      repoName: 'repo',
      workDir: '/repo',
      changedFiles: 0,
      worktree: null,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const [firstResult, secondResult] = await Promise.all([first, second])
    expect(firstResult).toEqual(secondResult)

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      branch: 'main',
      repoName: 'repo',
      workDir: '/repo',
      changedFiles: 1,
      worktree: null,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    await sessionsApi.getGitInfo('session-1')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('starts a fresh Git request after a directory change and keeps it when the old request settles', async () => {
    const resolvers: Array<(response: Response) => void> = []
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(resolve => resolvers.push(resolve)))
    const old = sessionsApi.getGitInfo('switching-session')
    sessionsApi.invalidateGitInfo('switching-session')
    const fresh = sessionsApi.getGitInfo('switching-session')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    resolvers[0]!(new Response(JSON.stringify({ workDir: '/repo', worktree: null })))
    await old
    const concurrent = sessionsApi.getGitInfo('switching-session')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    resolvers[1]!(new Response(JSON.stringify({ workDir: '/repo/worktree', worktree: { enabled: true } })))
    expect(await fresh).toEqual(await concurrent)
    expect((await fresh).workDir).toBe('/repo/worktree')
  })

  it('notifies subscribed Git info and invalidation listeners and suppresses invalidated stale responses', async () => {
    const resolvers: Array<(response: Response) => void> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise<Response>(resolve => resolvers.push(resolve)))

    const seen: string[] = []
    let invalidations = 0
    const unsubscribe = sessionsApi.subscribeGitInfo(
      'sub-session',
      (info) => {
        seen.push(info.branch ?? 'detached')
      },
      {
        onInvalidate: () => {
          invalidations += 1
        },
      },
    )

    try {
      const stale = sessionsApi.getGitInfo('sub-session')
      sessionsApi.invalidateGitInfo('sub-session')
      expect(invalidations).toBe(1)
      const fresh = sessionsApi.getGitInfo('sub-session')

      resolvers[0]!(new Response(JSON.stringify({
        branch: 'master',
        repoName: 'repo',
        workDir: '/repo',
        changedFiles: 0,
        worktree: null,
      })))
      await stale
      expect(seen).toEqual([])

      resolvers[1]!(new Response(JSON.stringify({
        branch: 'dev_xxxx',
        repoName: 'repo',
        workDir: '/repo',
        changedFiles: 0,
        worktree: null,
      })))
      await fresh
      expect(seen).toEqual(['dev_xxxx'])
    } finally {
      unsubscribe()
    }

    sessionsApi.invalidateGitInfo('sub-session')
    expect(invalidations).toBe(1)

    const afterUnsubscribe = sessionsApi.getGitInfo('sub-session')
    resolvers[2]!(new Response(JSON.stringify({
      branch: 'after-unsubscribe',
      repoName: 'repo',
      workDir: '/repo',
      changedFiles: 0,
      worktree: null,
    })))
    await afterUnsubscribe
    expect(seen).toEqual(['dev_xxxx'])
  })

  it('fetches a single trace call from the call detail endpoint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      call: { id: 'call-1', sessionId: 'session-1' },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await sessionsApi.getTraceCall('session-1', 'call-1')

    expect(result.call.id).toBe('call-1')
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:3456/api/sessions/session-1/trace/calls/call-1')
    expect(init).toMatchObject({ method: 'GET' })
  })

  it('reads pet activity without opening a websocket session', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      state: 'thinking',
      activityState: 'waiting',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await sessionsApi.getChatStatus('session-1')

    expect(result.state).toBe('thinking')
    expect(result.activityState).toBe('waiting')
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:3456/api/sessions/session-1/chat/status')
    expect(init).toMatchObject({ method: 'GET' })
  })

  it('searches the session workspace with an encoded query', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      state: 'ok',
      query: 'Mental Health Controller',
      truncated: false,
      entries: [],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await sessionsApi.searchWorkspace('session-1', 'Mental Health Controller')

    expect(result.query).toBe('Mental Health Controller')
    expect(result.truncated).toBe(false)
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:3456/api/sessions/session-1/workspace/search?query=Mental+Health+Controller')
    expect(init).toMatchObject({ method: 'GET' })
  })

  it('downloads a workspace document as a blob from the raw route with an encoded path', async () => {
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46])
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(bytes, {
      status: 200,
      headers: { 'Content-Type': 'application/pdf' },
    }))

    const blob = await sessionsApi.getWorkspaceRaw('session-1', 'docs/论文 final.pdf')

    expect(blob.size).toBe(bytes.byteLength)
    expect(blob.type).toBe('application/pdf')
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('http://127.0.0.1:3456/api/sessions/session-1/workspace/raw?path=docs%2F%E8%AE%BA%E6%96%87+final.pdf')
    expect(init).toMatchObject({ method: 'GET' })
  })

  it('surfaces a refused document download as an API error instead of a blob', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('too large', { status: 413 }))

    await expect(sessionsApi.getWorkspaceRaw('session-1', 'big.docx')).rejects.toMatchObject({ status: 413 })
  })

  describe('document download timing', () => {
    // A hung transfer must be cut off, but a whole file over a remote link is
    // far slower than the JSON the default two-minute limit is sized for.
    function hangingFetch() {
      const seen: { signal?: AbortSignal } = {}
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
        seen.signal = init?.signal ?? undefined
        seen.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      }))
      return seen
    }

    // What the promise rejected with, without leaving an unawaited assertion behind.
    const settle = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error)

    afterEach(() => {
      vi.useRealTimers()
    })

    it('allows ten minutes rather than the default request timeout', async () => {
      vi.useFakeTimers()
      const seen = hangingFetch()

      const settled = settle(sessionsApi.getWorkspaceRaw('session-1', 'a.pdf'))
      await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
      expect(seen.signal?.aborted).toBe(false)

      await vi.advanceTimersByTimeAsync(1)
      expect(seen.signal?.aborted).toBe(true)
      expect(await settled).toMatchObject({ name: 'AbortError' })
    })

    it('stops as soon as the caller cancels', async () => {
      const seen = hangingFetch()
      const caller = new AbortController()

      const settled = settle(sessionsApi.getWorkspaceRaw('session-1', 'a.pdf', caller.signal))
      expect(seen.signal?.aborted).toBe(false)

      caller.abort()
      expect(seen.signal?.aborted).toBe(true)
      expect(await settled).toMatchObject({ name: 'AbortError' })
    })
  })

  it('preserves optional local index progress from session list responses', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      sessions: [],
      total: 0,
      index: {
        mode: 'on',
        state: 'building',
        discovered: 12,
        indexed: 4,
        degradedSources: 0,
        databaseBytes: 4096,
        walBytes: 0,
        lastUpdatedAt: '2026-07-15T00:00:00.000Z',
        lastErrorCode: null,
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await sessionsApi.list()

    expect(result.index).toMatchObject({
      mode: 'on',
      state: 'building',
      discovered: 12,
      indexed: 4,
    })
  })

  it('requests global recent session history with optional limit, cursor, and archived params', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessions: [], nextCursor: 'cur-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ sessions: [], nextCursor: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    const first = await sessionsApi.listRecentHistory()
    expect(first.nextCursor).toBe('cur-1')
    expect(fetchMock.mock.calls[0]?.[0]).toBe('http://127.0.0.1:3456/api/sessions/recent-history')

    const second = await sessionsApi.listRecentHistory({
      limit: 50,
      beforeModifiedAt: '2026-12-01T00:00:00.000Z',
      beforeId: 'sess-99',
      archived: false,
    })
    expect(second.nextCursor).toBeNull()
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      'http://127.0.0.1:3456/api/sessions/recent-history?limit=50&beforeModifiedAt=2026-12-01T00%3A00%3A00.000Z&beforeId=sess-99&archived=false',
    )
  })
})

describe('full session history assembly', () => {
  afterEach(() => vi.restoreAllMocks())

  const page = (id: string, cursor: string | null, extra = {}) => ({
    messages: [{ id, type: 'assistant', content: id }],
    taskNotifications: [{ taskId: id }],
    page: {
      nextCursor: cursor,
      hasMore: cursor !== null,
      historyComplete: false,
      sourceVersion: 'fixture-version',
      scannedBytes: 10,
      omittedOversizedEntries: 0,
      ...extra,
    },
  })
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })

  it('joins every raw page chronologically before returning and clears transport cursors', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(page('result', 'middle')))
      .mockResolvedValueOnce(response(page('call', 'oldest', { previousCursor: 'newer' })))
      .mockResolvedValueOnce(response(page('user', null, { previousCursor: 'middle' })))
    const result = await sessionsApi.getFullHistory('fixture')
    expect(result.messages.map(message => message.id)).toEqual(['user', 'call', 'result'])
    expect(result.taskNotifications?.map(notice => notice.taskId)).toEqual(['user', 'call', 'result'])
    expect(result.page).toMatchObject({ nextCursor: null, hasMore: false, historyComplete: true, scannedBytes: 30 })
    expect(fetchMock.mock.calls.map(call => call[0])).toEqual([
      'http://127.0.0.1:3456/api/sessions/fixture/messages?mode=full',
      'http://127.0.0.1:3456/api/sessions/fixture/messages?cursor=middle&batch=large',
      'http://127.0.0.1:3456/api/sessions/fixture/messages?cursor=oldest&batch=large',
    ])
  })

  // Captured from the real loopback reader for a synthetic 35,410,048-byte
  // transcript with 60 records / 58 UUIDs. Only opaque cursors and sourceVersion
  // are normalized; the five response slices reproduce the full-budget seam.
  it('projects replayed thinking and tool records once after joining real history pages (#1876)', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    for (const captured of fullHistoryReplayPages) fetchMock.mockResolvedValueOnce(response(captured))

    const result = await sessionsApi.getFullHistory('fixture')
    expect(fetchMock).toHaveBeenCalledTimes(5)
    expect(result.messages).toHaveLength(58)
    const ui = mapHistoryMessagesToUiMessages(result.messages)
    expect(new Set(ui.map(message => message.id)).size).toBe(ui.length)
    expect(ui.filter(message => message.type === 'thinking')).toHaveLength(1)
    expect(ui.filter(message => message.type === 'tool_use')).toHaveLength(1)
    expect(ui.filter(message => message.type === 'tool_result')).toHaveLength(1)
    expect(mapHistoryMessagesToUiMessages(result.messages).map(message => message.id)).toEqual(ui.map(message => message.id))
    expect(result.page).toMatchObject({ nextCursor: null, hasMore: false, historyComplete: true })
  })

  it('keeps the last replay record in chronological position with its parent tool metadata', async () => {
    const oldCall: MessageEntry = {
      id: 'call', type: 'assistant', parentToolUseId: 'old-parent',
      content: [{ type: 'tool_use', id: 'shared-tool', name: 'Read', input: {} }],
      timestamp: '2026-11-01T00:00:00Z',
    }
    const newCall: MessageEntry = {
      ...oldCall, parentToolUseId: 'new-parent',
      content: [{ type: 'tool_use', id: 'shared-tool', name: 'Read', input: { file_path: '/fixture/new.txt' } }],
    }
    const prompt: MessageEntry = { id: 'prompt', type: 'user', content: 'Same body', timestamp: oldCall.timestamp }
    const answer: MessageEntry = { id: 'answer', type: 'assistant', content: 'Same body', timestamp: oldCall.timestamp }
    const older: SessionHistoryPage = { ...page('unused', null), messages: [oldCall, prompt], taskNotifications: [] }
    const newer: SessionHistoryPage = { ...page('unused', 'older'), messages: [answer, newCall], taskNotifications: [] }
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response(newer)).mockResolvedValueOnce(response(older))

    expect((await sessionsApi.getFullHistory('fixture')).messages).toEqual([prompt, answer, newCall])
  })

  it('deduplicates three-page message replays and cross-page task notifications by owner and tool identity', async () => {
    const timestamp = '2026-11-01T00:00:00Z'
    const replayedOldest: MessageEntry = { id: 'replayed', type: 'assistant', content: 'v1', parentToolUseId: 'p1', timestamp }
    const replayedMiddle: MessageEntry = { id: 'replayed', type: 'assistant', content: 'v2', parentToolUseId: 'p2', timestamp }
    const replayedNewest: MessageEntry = { id: 'replayed', type: 'assistant', content: 'v3', parentToolUseId: 'p3', timestamp }
    const oldestAnchor: MessageEntry = { id: 'anchor-1', type: 'user', content: 'first', timestamp }
    const middleAnchor: MessageEntry = { id: 'anchor-2', type: 'user', content: 'second', timestamp }
    const newestAnchor: MessageEntry = { id: 'anchor-3', type: 'user', content: 'third', timestamp }

    const rootOld: AgentTaskNotification = { taskId: 'task-root', toolUseId: 'shared-tool', status: 'stopped', summary: 'queued' }
    const rootMid: AgentTaskNotification = { taskId: 'task-root', toolUseId: 'shared-tool', status: 'failed', summary: 'retrying' }
    const rootNew: AgentTaskNotification = { taskId: 'task-root', toolUseId: 'shared-tool', status: 'completed', summary: 'root-final' }
    const agentAOld: AgentTaskNotification = { taskId: 'task-a', toolUseId: 'shared-tool', ownerAgentId: 'agent-a', status: 'stopped', summary: 'a-v1' }
    const agentANew: AgentTaskNotification = { taskId: 'task-a', toolUseId: 'shared-tool', ownerAgentId: 'agent-a', status: 'completed', summary: 'a-final' }
    const agentBOnly: AgentTaskNotification = { taskId: 'task-b', toolUseId: 'shared-tool', ownerAgentId: 'agent-b', status: 'completed', summary: 'b-final' }
    const blankNotice: AgentTaskNotification = { taskId: 'legacy-blank', toolUseId: '  ', status: 'completed' }

    const oldest: SessionHistoryPage = {
      ...page('unused', null),
      messages: [replayedOldest, oldestAnchor],
      taskNotifications: [rootOld, agentAOld, blankNotice],
    }
    const middle: SessionHistoryPage = {
      ...page('unused', 'oldest'),
      messages: [replayedMiddle, middleAnchor],
      taskNotifications: [rootMid, agentBOnly],
    }
    const newest: SessionHistoryPage = {
      ...page('unused', 'middle'),
      messages: [newestAnchor, replayedNewest],
      taskNotifications: [agentANew, rootNew],
    }
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(newest))
      .mockResolvedValueOnce(response(middle))
      .mockResolvedValueOnce(response(oldest))

    const result = await sessionsApi.getFullHistory('fixture')
    expect(result.messages).toEqual([oldestAnchor, middleAnchor, newestAnchor, replayedNewest])
    expect(result.taskNotifications).toEqual([blankNotice, agentBOnly, agentANew, rootNew])
  })

  it('preserves equal bodies, shared tool ids, and records without a usable message identity', async () => {
    const message = (id: unknown, type: MessageEntry['type'] = 'user'): MessageEntry => ({
      id: id as string, type,
      content: type === 'assistant'
        ? [{ type: 'tool_use', id: 'same-tool', name: 'Read', input: {} }]
        : 'Same body',
      timestamp: '2026-11-01T00:00:00Z',
    })
    const olderMessages = [message('first'), message('first-call', 'assistant'), message(undefined), message(''), message('  ')]
    const newerMessages = [message('second'), message('second-call', 'assistant'), message(undefined), message(''), message('  ')]
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response({ ...page('unused', 'older'), messages: newerMessages }))
      .mockResolvedValueOnce(response({ ...page('unused', null), messages: olderMessages }))

    const result = await sessionsApi.getFullHistory('fixture')
    // JSON transport omits an absent id; keep those weak records independently.
    expect(result.messages).toEqual(JSON.parse(JSON.stringify([...olderMessages, ...newerMessages])))
  })

  it('keeps the single-request fast path', async () => {
    const original = page('all', null, { historyComplete: true })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response(original))
    expect(await sessionsApi.getFullHistory('fixture')).toEqual(original)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it.each([
    [{ omittedOversizedEntries: 2 }, { omittedOversizedEntries: 3 }, 5, false],
    [{}, { contentTruncated: true }, 0, true],
  ])('retains incomplete-content evidence after exhausting cursors', async (newestExtra, oldestExtra, omitted, truncated) => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(page('new', 'older', newestExtra)))
      .mockResolvedValueOnce(response(page('old', null, oldestExtra)))
    expect((await sessionsApi.getFullHistory('fixture')).page).toMatchObject({
      hasMore: false, historyComplete: false, omittedOversizedEntries: omitted, contentTruncated: truncated,
    })
  })

  it('rejects a changed source instead of returning a mixed transcript', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(page('new', 'older')))
      .mockResolvedValueOnce(response(page('old', null, { sourceVersion: 'changed' })))
    await expect(sessionsApi.getFullHistory('fixture')).rejects.toThrow('Session history changed')
  })

  it('rejects a cursor cycle instead of looping forever', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(page('new', 'older')))
      .mockResolvedValueOnce(response(page('old', 'older')))
    await expect(sessionsApi.getFullHistory('fixture')).rejects.toThrow('cursor did not advance')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('rejects a failed continuation without exposing its successfully loaded tail', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(page('new', 'older')))
      .mockResolvedValueOnce(response({ error: 'HISTORY_CHANGED', message: 'Rewritten' }, 409))
    await expect(sessionsApi.getFullHistory('fixture')).rejects.toThrow()
  })

  it('forwards cancellation into an in-flight continuation', async () => {
    const controller = new AbortController()
    let continuationStarted!: () => void
    const started = new Promise<void>(resolve => { continuationStarted = resolve })
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response(page('new', 'older')))
      .mockImplementationOnce((_url, init) => new Promise<Response>((_resolve, reject) => {
        expect(init?.signal).toBeDefined()
        init?.signal?.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
        continuationStarted()
      }))
    const request = sessionsApi.getFullHistory('fixture', { signal: controller.signal })
    await started
    controller.abort()
    await expect(request).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('honors cancellation before starting a continuation', async () => {
    const controller = new AbortController()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      controller.abort()
      return response(page('new', 'older'))
    })
    await expect(sessionsApi.getFullHistory('fixture', { signal: controller.signal })).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('posts immediate session stop to /api/sessions/:id/chat/stop', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response({ ok: true }))
    await expect(sessionsApi.stopChat('session-1917')).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/sessions/session-1917/chat/stop'),
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('posts and cancels stateless draft prompt optimization requests', async () => {
    const controller = new AbortController()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(response({ requestId: 'req-draft-1', optimizedPrompt: 'Refined draft prompt' }))
      .mockResolvedValueOnce(response({ requestId: 'req-draft-1', cancelled: true }))

    await expect(
      sessionsApi.optimizeDraftPrompt(
        {
          requestId: 'req-draft-1',
          prompt: 'draft prompt',
          workDir: '/workspace/repo',
          providerId: 'provider-1',
          modelId: 'claude-sonnet-4-5',
        },
        controller.signal,
      ),
    ).resolves.toEqual({ requestId: 'req-draft-1', optimizedPrompt: 'Refined draft prompt' })

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining('/api/prompt-optimize'),
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          requestId: 'req-draft-1',
          prompt: 'draft prompt',
          workDir: '/workspace/repo',
          providerId: 'provider-1',
          modelId: 'claude-sonnet-4-5',
        }),
      }),
    )

    await expect(sessionsApi.cancelOptimizeDraftPrompt('req-draft-1')).resolves.toEqual({
      requestId: 'req-draft-1',
      cancelled: true,
    })
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('/api/prompt-optimize/req-draft-1'),
      expect.objectContaining({ method: 'DELETE' }),
    )
  })
})
