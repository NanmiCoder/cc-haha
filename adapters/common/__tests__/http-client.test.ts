import { describe, it, expect, beforeEach, afterEach, mock } from 'bun:test'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { AdapterHttpClient } from '../http-client.js'

describe('AdapterHttpClient', () => {
  let client: AdapterHttpClient
  const originalFetch = globalThis.fetch

  beforeEach(() => {
    client = new AdapterHttpClient('ws://127.0.0.1:3456')
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('derives HTTP URL from WS URL', () => {
    expect(client.httpBaseUrl).toBe('http://127.0.0.1:3456')

    const secure = new AdapterHttpClient('wss://example.com:443')
    expect(secure.httpBaseUrl).toBe('https://example.com:443')
  })

  it('createSession calls POST /api/sessions', async () => {
    const mockSessionId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890'
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ sessionId: mockSessionId }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }))
      ) as any

      const sessionId = await client.createSession(rootDir)
      expect(sessionId).toBe(mockSessionId)

      const call = (globalThis.fetch as any).mock.calls[0]
      expect(call[0]).toBe('http://127.0.0.1:3456/api/sessions')
      const body = JSON.parse(call[1].body)
      // permissionMode must be omitted so the server can fall back to the
      // user's global default mode at launch (#1169).
      expect(body).toEqual({
        workDir: fs.realpathSync(rootDir),
      })
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('authenticates requests with the desktop local access token', async () => {
    client = new AdapterHttpClient('ws://127.0.0.1:3456', {
      localAccessToken: 'adapter-secret',
    })
    globalThis.fetch = mock(() => Promise.resolve(Response.json({ projects: [] }))) as any

    await client.listRecentProjects()

    const init = (globalThis.fetch as any).mock.calls[0][1] as RequestInit
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer adapter-secret')
  })

  it('acquires and releases local inbound activity with authenticated bounded requests', async () => {
    client = new AdapterHttpClient('ws://127.0.0.1:3456', { localAccessToken: 'fixture-lease-token' })
    const requests: RequestInit[] = []
    globalThis.fetch = mock(async (url, init) => {
      expect(String(url)).toBe('http://127.0.0.1:3456/api/sessions/power-activity-lease')
      requests.push(init!)
      return Response.json({ ok: true })
    }) as unknown as typeof fetch
    expect(await client.acquirePowerActivityLease('adapter:message')).toBe(true)
    await client.releasePowerActivityLease('adapter:message')
    expect(requests.map(init => JSON.parse(String(init.body)))).toEqual([
      { leaseId: 'adapter:message', active: true }, { leaseId: 'adapter:message', active: false },
    ])
    for (const init of requests) {
      expect(init.method).toBe('POST')
      expect(init.redirect).toBe('error')
      expect(init.signal).toBeInstanceOf(AbortSignal)
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer fixture-lease-token')
    }
  })

  it('only treats a 404 lease response as an older server', async () => {
    globalThis.fetch = mock(async () => new Response(null, { status: 404 })) as unknown as typeof fetch
    expect(await client.acquirePowerActivityLease('adapter:message')).toBe(false)
    for (const status of [401, 403, 429, 500]) {
      globalThis.fetch = mock(async () => new Response(null, { status })) as unknown as typeof fetch
      await expect(client.acquirePowerActivityLease('adapter:message')).rejects.toThrow(`(${status})`)
    }
    globalThis.fetch = mock(async () => Response.json({ ok: false })) as unknown as typeof fetch
    await expect(client.acquirePowerActivityLease('adapter:message')).rejects.toThrow('not acknowledged')
    globalThis.fetch = mock(async () => { throw new Error('fixture connection lost') }) as unknown as typeof fetch
    await expect(client.acquirePowerActivityLease('adapter:message')).rejects.toThrow('fixture connection lost')
  })

  it('listRecentProjects calls GET /api/sessions/recent-projects', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    const projectDir = fs.mkdtempSync(path.join(rootDir, 'project-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      const mockProjects = [
        { projectName: 'my-app', realPath: projectDir, sessionCount: 3 },
      ]
      globalThis.fetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({ projects: mockProjects }), {
          headers: { 'Content-Type': 'application/json' },
        }))
      ) as any

      const projects = await client.listRecentProjects()
      expect(projects).toHaveLength(1)
      expect(projects[0].projectName).toBe('my-app')
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  })

  // #1191: /projects showed only the default project on every IM channel because
  // the allowed root was the default work dir itself. With the boundary resolved
  // from the user's home instead, sibling projects must survive the filter.
  it('keeps sibling projects that live outside the default work dir', async () => {
    const homeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'im-home-'))
    try {
      const defaultWorkDir = path.join(homeRoot, 'work', 'my-app')
      const sibling = path.join(homeRoot, 'work', 'other-app')
      const elsewhere = path.join(homeRoot, 'side', 'blog')
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'im-outside-'))
      for (const dir of [defaultWorkDir, sibling, elsewhere]) fs.mkdirSync(dir, { recursive: true })

      // The roots an adapter now gets from resolveAllowedProjectRoots(): the home
      // directory, not the default work dir.
      client = new AdapterHttpClient('ws://127.0.0.1:3456', {
        allowedProjectRoots: [homeRoot, defaultWorkDir],
      })
      globalThis.fetch = mock(() =>
        Promise.resolve(Response.json({
          projects: [
            { projectName: 'my-app', realPath: defaultWorkDir, sessionCount: 9 },
            { projectName: 'other-app', realPath: sibling, sessionCount: 4 },
            { projectName: 'blog', realPath: elsewhere, sessionCount: 2 },
            { projectName: 'not-mine', realPath: outside, sessionCount: 1 },
          ],
        }))
      ) as any

      const projects = await client.listRecentProjects()
      expect(projects.map((p) => p.projectName)).toEqual(['my-app', 'other-app', 'blog'])

      // Picking any of them by name must work too — matchProject shares the filter.
      await expect(client.matchProject('blog')).resolves.toMatchObject({
        project: { projectName: 'blog' },
      })
      // The boundary still holds for anything outside it.
      await expect(client.matchProject('not-mine')).resolves.toEqual({})

      fs.rmSync(outside, { recursive: true, force: true })
    } finally {
      fs.rmSync(homeRoot, { recursive: true, force: true })
    }
  })

  it('filters recent projects before index, name, and fuzzy matching', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    const allowedDir = fs.mkdtempSync(path.join(rootDir, 'allowed-'))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() =>
        Promise.resolve(Response.json({
          projects: [
            { projectName: 'secret', realPath: outsideDir, sessionCount: 2 },
            { projectName: 'allowed', realPath: allowedDir, sessionCount: 1 },
          ],
        }))
      ) as any

      await expect(client.matchProject('1')).resolves.toMatchObject({
        project: { projectName: 'allowed' },
      })
      await expect(client.matchProject('secret')).resolves.toEqual({})
      // An absolute path that exists but sits outside the boundary is a scope
      // refusal, not "not found" — callers must be able to say why (#IM-SCOPE).
      await expect(client.matchProject(outsideDir)).resolves.toEqual({ outOfScope: fs.realpathSync(outsideDir) })
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('matchProject accepts an absolute local project path inside an allowed root without recent history', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    const projectDir = fs.mkdtempSync(path.join(rootDir, 'project-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() => {
        throw new Error('recent projects should not be queried for absolute paths')
      }) as any

      const result = await client.matchProject(projectDir)

      expect(result.project?.realPath).toBe(fs.realpathSync(projectDir))
      expect(result.project?.projectName).toBe(path.basename(projectDir))
      expect((globalThis.fetch as any).mock.calls).toHaveLength(0)
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('matchProject rejects absolute local project paths outside allowed roots', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-project-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() => {
        throw new Error('recent projects should not be queried for rejected absolute paths')
      }) as any

      const result = await client.matchProject(projectDir)

      expect(result.project).toBeUndefined()
      expect(result.ambiguous).toBeUndefined()
      // The path is real; the boundary is the reason. Callers turn this into
      // the scope hint instead of the misleading "not found".
      expect(result.outOfScope).toBe(fs.realpathSync(projectDir))
      expect((globalThis.fetch as any).mock.calls).toHaveLength(0)
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
      fs.rmSync(projectDir, { recursive: true, force: true })
    }
  })

  it('listRecentProjectsWithScope reports how many projects the boundary dropped', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    const allowedDir = fs.mkdtempSync(path.join(rootDir, 'allowed-'))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-out-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() =>
        Promise.resolve(Response.json({
          projects: [
            { projectName: 'allowed', realPath: allowedDir, sessionCount: 1 },
            { projectName: 'secret-a', realPath: outsideDir, sessionCount: 2 },
            { projectName: 'missing-root', realPath: path.join(outsideDir, 'ghost'), sessionCount: 0 },
          ],
        }))
      ) as any

      await expect(client.listRecentProjectsWithScope()).resolves.toEqual({
        projects: [expect.objectContaining({ projectName: 'allowed' })],
        outOfScopeCount: 2,
      })
      // The plain list keeps its shape for callers that do not need the count.
      await expect(client.listRecentProjects()).resolves.toHaveLength(1)
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('createSession throws on server error', async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({ error: 'BAD_REQUEST', message: 'workDir required' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      }))
    ) as any

    expect(client.createSession('')).rejects.toThrow()
  })

  it('sessionExists returns false for deleted sessions', async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({ error: 'NOT_FOUND' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }))
    ) as any

    await expect(client.sessionExists('deleted-session')).resolves.toBe(false)
    expect((globalThis.fetch as any).mock.calls[0][0]).toBe(
      'http://127.0.0.1:3456/api/sessions/deleted-session',
    )
  })

  it('sessionExists accepts the server detail shape for an existing desktop worktree session', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    const workDir = path.join(rootDir, '.claude', 'worktrees', 'existing-task')
    fs.mkdirSync(workDir, { recursive: true })
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() => Promise.resolve(Response.json({
        id: 'desktop-session',
        title: 'Existing desktop task',
        projectRoot: rootDir,
        workDir,
        workDirExists: true,
        permissionMode: 'default',
        messages: [{ role: 'user', content: 'Previous task context' }],
      }))) as any

      await expect(client.sessionExists('desktop-session')).resolves.toBe(true)

      // A removed worktree must not be resumed in a different directory merely
      // because its logical project still exists or a cached flag says it does.
      fs.rmSync(workDir, { recursive: true, force: true })
      await expect(client.sessionExists('desktop-session')).resolves.toBe(false)
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('sessionExists rejects sessions outside the root or using bypassPermissions', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock((url: string) => {
        const unsafe = url.endsWith('/outside')
        return Promise.resolve(Response.json({
          workDir: unsafe ? outsideDir : rootDir,
          permissionMode: unsafe ? 'default' : 'bypassPermissions',
        }))
      }) as any

      await expect(client.sessionExists('outside')).resolves.toBe(false)
      await expect(client.sessionExists('bypass')).resolves.toBe(false)
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  })

  it('getGitInfo calls GET /api/sessions/:id/git-info', async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({
        branch: 'main',
        repoName: 'claude-code-haha',
        workDir: '/repo/claude-code-haha',
        changedFiles: 2,
      }), {
        headers: { 'Content-Type': 'application/json' },
      }))
    ) as any

    const gitInfo = await client.getGitInfo('session-123')
    expect(gitInfo.repoName).toBe('claude-code-haha')
    expect((globalThis.fetch as any).mock.calls[0][0]).toBe(
      'http://127.0.0.1:3456/api/sessions/session-123/git-info',
    )
  })

  it('getTasksForSession calls GET /api/tasks/lists/:id', async () => {
    globalThis.fetch = mock(() =>
      Promise.resolve(new Response(JSON.stringify({
        tasks: [
          { id: '1', subject: 'Fix bug', status: 'in_progress' },
          { id: '2', subject: 'Write docs', status: 'pending' },
        ],
      }), {
        headers: { 'Content-Type': 'application/json' },
      }))
    ) as any

    const tasks = await client.getTasksForSession('session-123')
    expect(tasks).toHaveLength(2)
    expect(tasks[0]?.status).toBe('in_progress')
    expect((globalThis.fetch as any).mock.calls[0][0]).toBe(
      'http://127.0.0.1:3456/api/tasks/lists/session-123',
    )
  })

  it('listSessions calls GET /api/sessions with project and pagination query', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({
          sessions: [
            {
              id: 'session-1',
              title: 'Fix Telegram menu',
              createdAt: '2026-06-09T00:00:00.000Z',
              modifiedAt: '2026-06-09T01:00:00.000Z',
              messageCount: 3,
              projectPath: rootDir,
              projectRoot: rootDir,
              workDir: rootDir,
              workDirExists: true,
              permissionMode: 'default',
            },
            {
              id: 'unsafe-session',
              title: 'Unsafe',
              createdAt: '2026-06-09T00:00:00.000Z',
              modifiedAt: '2026-06-09T01:00:00.000Z',
              messageCount: 1,
              projectPath: rootDir,
              projectRoot: rootDir,
              workDir: rootDir,
              workDirExists: true,
              permissionMode: 'bypassPermissions',
            },
          ],
          total: 2,
        }), {
          headers: { 'Content-Type': 'application/json' },
        }))
      ) as any

      const result = await client.listSessions({ project: rootDir, limit: 10, offset: 5 })

      expect(result.sessions.map((session) => session.id)).toEqual(['session-1'])
      expect(result.total).toBe(2)
      expect((globalThis.fetch as any).mock.calls[0][0]).toBe(
        `http://127.0.0.1:3456/api/sessions?project=${encodeURIComponent(rootDir)}&limit=10&offset=5`,
      )
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('preserves server pagination when an entire page is filtered out', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() => Promise.resolve(Response.json({
        sessions: [{ id: 'unsafe-session', workDir: rootDir, permissionMode: 'bypassPermissions' }],
        total: 6,
      }))) as any

      await expect(client.listSessions({ limit: 1, offset: 0 })).resolves.toEqual({
        sessions: [],
        total: 6,
      })
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  })

  it('lists and activates providers through the server provider API', async () => {
    globalThis.fetch = mock((url: string, init?: RequestInit) => {
      if (url.endsWith('/api/providers') && !init?.method) {
        return Promise.resolve(new Response(JSON.stringify({
          providers: [{ id: 'provider-1', name: 'Provider One', models: { main: 'model-main' } }],
          activeId: null,
        }), {
          headers: { 'Content-Type': 'application/json' },
        }))
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), {
        headers: { 'Content-Type': 'application/json' },
      }))
    }) as any

    const providers = await client.listProviders()
    await client.activateProvider('provider-1')
    await client.activateOfficialProvider()

    expect(providers.providers[0]?.name).toBe('Provider One')
    expect((globalThis.fetch as any).mock.calls[1][0]).toBe(
      'http://127.0.0.1:3456/api/providers/provider-1/activate',
    )
    expect((globalThis.fetch as any).mock.calls[1][1].method).toBe('POST')
    expect((globalThis.fetch as any).mock.calls[2][0]).toBe(
      'http://127.0.0.1:3456/api/providers/official',
    )
  })

  it('lists and sets models through the server models API', async () => {
    globalThis.fetch = mock((url: string, init?: RequestInit) => {
      if (url.endsWith('/api/models') && !init?.method) {
        return Promise.resolve(new Response(JSON.stringify({
          provider: null,
          models: [{ id: 'claude-opus-4-7', name: 'Opus 4.7', description: 'Most capable', context: '1m' }],
        }), {
          headers: { 'Content-Type': 'application/json' },
        }))
      }
      if (url.endsWith('/api/models/current') && !init?.method) {
        return Promise.resolve(new Response(JSON.stringify({
          model: { id: 'claude-opus-4-7', name: 'Opus 4.7', description: 'Most capable', context: '1m' },
        }), {
          headers: { 'Content-Type': 'application/json' },
        }))
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true, model: 'claude-sonnet-4-6' }), {
        headers: { 'Content-Type': 'application/json' },
      }))
    }) as any

    const models = await client.listModels()
    const current = await client.getCurrentModel()
    await client.setCurrentModel('claude-sonnet-4-6')

    expect(models.models[0]?.id).toBe('claude-opus-4-7')
    expect(current.model.id).toBe('claude-opus-4-7')
    expect(JSON.parse((globalThis.fetch as any).mock.calls[2][1].body)).toEqual({
      modelId: 'claude-sonnet-4-6',
    })
  })

  it('lists skills for a cwd through the server skills API', async () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-root-'))
    try {
      client = new AdapterHttpClient('ws://127.0.0.1:3456', { allowedProjectRoots: [rootDir] })
      globalThis.fetch = mock(() =>
        Promise.resolve(new Response(JSON.stringify({
          skills: [
            {
              name: 'reviewer',
              description: 'Review code',
              source: 'user',
              userInvocable: true,
              contentLength: 120,
              hasDirectory: true,
            },
          ],
        }), {
          headers: { 'Content-Type': 'application/json' },
        }))
      ) as any

      const result = await client.listSkills(rootDir)

      expect(result.skills[0]?.name).toBe('reviewer')
      expect((globalThis.fetch as any).mock.calls[0][0]).toBe(
        `http://127.0.0.1:3456/api/skills?cwd=${encodeURIComponent(fs.realpathSync(rootDir))}`,
      )
    } finally {
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  })
})
