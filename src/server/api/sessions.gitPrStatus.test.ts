import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { execFile as execFileCallback } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createSandboxedTestEnvironment } from '../../../scripts/pr/test-environment.js'

const execFile = promisify(execFileCallback)
const originalEnvironment = { ...process.env }

let sandbox: string
let handleSessionsApi: typeof import('./sessions.js').handleSessionsApi
let sessionService: typeof import('../services/sessionService.js').sessionService
let gitPrStatusService: typeof import('../services/gitPrStatusService.js').gitPrStatusService

async function git(cwd: string, args: string[]) {
  await execFile('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test User',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test User',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  })
}

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), 'git-pr-status-api-'))
  const environment = createSandboxedTestEnvironment(sandbox, {
    DISABLE_TELEMETRY: '1',
    DISABLE_ERROR_REPORTING: '1',
    DISABLE_AUTOUPDATER: '1',
    CC_HAHA_DISABLE_GITHUB_PR_STATUS: '1',
  })
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, environment)

  handleSessionsApi = (await import('./sessions.js')).handleSessionsApi
  sessionService = (await import('../services/sessionService.js')).sessionService
  gitPrStatusService = (await import('../services/gitPrStatusService.js')).gitPrStatusService
  gitPrStatusService.clearCaches()
})

afterAll(async () => {
  gitPrStatusService?.clearCaches()
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, originalEnvironment)
  await rm(sandbox, { recursive: true, force: true })
})

describe('POST /api/sessions/git-pr-status', () => {
  test('rejects non-POST methods and invalid bodies', async () => {
    const getUrl = new URL('http://localhost/api/sessions/git-pr-status')
    const getRes = await handleSessionsApi(new Request(getUrl, { method: 'GET' }), getUrl, ['api', 'sessions', 'git-pr-status'])
    expect(getRes.status).toBe(405)

    const badRes = await handleSessionsApi(
      new Request(getUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionIds: 'not-an-array' }),
      }),
      getUrl,
      ['api', 'sessions', 'git-pr-status'],
    )
    expect(badRes.status).toBe(400)
  })

  test('returns local git branch, dirty count, and local merge states for real worktrees', async () => {
    const repoDir = join(sandbox, 'repo-main')
    const wtDirtyDir = join(sandbox, 'wt-dirty')
    const wtMergedDir = join(sandbox, 'wt-merged')
    await mkdir(repoDir, { recursive: true })

    await git(repoDir, ['init', '-b', 'main'])
    await writeFile(join(repoDir, 'README.md'), 'hello\n')
    await git(repoDir, ['add', 'README.md'])
    await git(repoDir, ['commit', '-m', 'init'])

    // Create a feature worktree with a local commit + dirty file
    await git(repoDir, ['worktree', 'add', '-b', 'feat/dirty-branch', wtDirtyDir])
    await writeFile(join(wtDirtyDir, 'feature.ts'), 'export const a = 1\n')
    await git(wtDirtyDir, ['add', 'feature.ts'])
    await git(wtDirtyDir, ['commit', '-m', 'feat: add a'])
    await writeFile(join(wtDirtyDir, 'uncommitted.ts'), 'export const b = 2\n')

    // Create another feature branch, commit on it, then merge it into main via --no-ff
    await git(repoDir, ['worktree', 'add', '-b', 'feat/merged-branch', wtMergedDir])
    await writeFile(join(wtMergedDir, 'merged.ts'), 'export const ok = true\n')
    await git(wtMergedDir, ['add', 'merged.ts'])
    await git(wtMergedDir, ['commit', '-m', 'feat: merged change'])
    await git(repoDir, ['merge', '--no-ff', 'feat/merged-branch', '-m', 'Merge feat/merged-branch'])

    const workDirs: Record<string, string> = {
      'session-main': repoDir,
      'session-dirty': wtDirtyDir,
      'session-merged': wtMergedDir,
    }
    const spy = spyOn(sessionService, 'getSessionWorkDir').mockImplementation(async (id: string) => workDirs[id] ?? null)

    try {
      const url = new URL('http://localhost/api/sessions/git-pr-status')
      const res = await handleSessionsApi(
        new Request(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionIds: ['session-main', 'session-dirty', 'session-merged', 'session-missing'],
            force: true,
          }),
        }),
        url,
        ['api', 'sessions', 'git-pr-status'],
      )

      expect(res.status).toBe(200)
      expect(res.headers.get('Cache-Control')).toBe('no-store')
      const payload = (await res.json()) as { statuses: Record<string, { state: string; branch: string | null; dirtyFiles: number; ahead: number; mergedLocally: boolean }> }

      expect(payload.statuses['session-main']?.state).toBe('default_clean')
      expect(payload.statuses['session-main']?.branch).toBe('main')

      expect(payload.statuses['session-dirty']?.state).toBe('branch_local')
      expect(payload.statuses['session-dirty']?.branch).toBe('feat/dirty-branch')
      expect(payload.statuses['session-dirty']?.dirtyFiles).toBe(1)
      expect(payload.statuses['session-dirty']?.ahead).toBe(1)

      expect(payload.statuses['session-merged']?.state).toBe('branch_merged_local')
      expect(payload.statuses['session-merged']?.branch).toBe('feat/merged-branch')
      expect(payload.statuses['session-merged']?.mergedLocally).toBe(true)

      expect(payload.statuses['session-missing']).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
  })

  test('maps materialized worktree-desktop-* branches to business branches via getSessionLaunchInfo', async () => {
    const repoDir = join(sandbox, 'repo-wt-launch')
    const wtMainDir = join(sandbox, 'repo-wt-launch-main')
    await mkdir(repoDir, { recursive: true })

    await git(repoDir, ['init', '-b', 'main'])
    await writeFile(join(repoDir, 'README.md'), 'hi\n')
    await git(repoDir, ['add', 'README.md'])
    await git(repoDir, ['commit', '-m', 'init'])
    await git(repoDir, ['worktree', 'add', '-b', 'worktree-desktop-main-abc12345', wtMainDir])

    const workDirSpy = spyOn(sessionService, 'getSessionWorkDir').mockImplementation(async (id: string) => {
      if (id === 'wt-main-session') return wtMainDir
      return null
    })
    const launchSpy = spyOn(sessionService, 'getSessionLaunchInfo').mockImplementation(async (id: string) => {
      if (id !== 'wt-main-session') return null
      return {
        filePath: join(sandbox, 'wt-main-session.jsonl'),
        projectDir: 'wt-main-session',
        workDir: wtMainDir,
        customTitle: null,
        repository: {
          requestedWorkDir: repoDir,
          repoRoot: repoDir,
          branch: 'main',
          worktree: true,
          baseRef: 'refs/heads/main',
          worktreePath: wtMainDir,
          worktreeBranch: 'worktree-desktop-main-abc12345',
          worktreeSlug: 'desktop-main-abc12345',
        },
        transcriptMessageCount: 1,
      }
    })

    try {
      const url = new URL('http://localhost/api/sessions/git-pr-status')
      const res = await handleSessionsApi(
        new Request(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionIds: ['wt-main-session'], force: true }),
        }),
        url,
        ['api', 'sessions', 'git-pr-status'],
      )
      expect(res.status).toBe(200)
      const payload = (await res.json()) as {
        statuses: Record<string, { state: string; branch: string | null; isDefaultBranch: boolean }>
      }
      expect(payload.statuses['wt-main-session']?.branch).toBe('main')
      expect(payload.statuses['wt-main-session']?.isDefaultBranch).toBe(true)
      expect(payload.statuses['wt-main-session']?.state).toBe('default_clean')
    } finally {
      workDirSpy.mockRestore()
      launchSpy.mockRestore()
    }
  })
})
