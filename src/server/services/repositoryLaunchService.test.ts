import { afterEach, expect, test } from 'bun:test'
import { execFile as execFileCallback } from 'node:child_process'
import { access, mkdir, mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { clearFilesystemAccessRootsForTests } from './filesystemAccessRoots.js'
import {
  cleanupDesktopWorktree,
  getRepositoryContext,
  prepareSessionWorkspace,
  resolveSessionWorkspaceLaunch,
} from './repositoryLaunchService.js'

const execFile = promisify(execFileCallback)
let fixture: string | undefined

afterEach(async () => {
  clearFilesystemAccessRootsForTests()
  if (fixture) await rm(fixture, { recursive: true, force: true })
  fixture = undefined
})

test('repository context resolves every canonical worktree beyond the directory I/O pool capacity', async () => {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'repository-context-batch-')))
  const main = join(fixture, 'main')
  await mkdir(main)
  const git = async (...args: string[]) => execFile('git', args, {
    cwd: main,
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(fixture!, 'empty-git-config'), GIT_CONFIG_NOSYSTEM: '1' },
  })
  await git('init', '--quiet', '--initial-branch=main')
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '--quiet', '-m', 'fixture')

  const expected = [{ path: main, branch: 'main', current: true }]
  for (let index = 1; index < 20; index++) {
    const directory = join(fixture, `worktree-${String(index).padStart(2, '0')}`)
    const branch = `fixture-${index}`
    await git('worktree', 'add', '--quiet', '-b', branch, directory, 'HEAD')
    expected.push({ path: directory, branch, current: false })
    if (expected.length < 18) continue

    const context = await getRepositoryContext(main)
    expect({ total: expected.length, state: context.state, error: context.error }).toEqual({
      total: expected.length, state: 'ok', error: undefined,
    })
    expect(context.repoRoot).toBe(main)
    expect(context.worktrees).toEqual(expected)
    for (const worktree of expected) {
      expect(context.branches.find(branch => branch.name === worktree.branch)).toMatchObject({
        checkedOut: true, worktreePath: worktree.path, current: worktree.current,
      })
    }
  }
}, 30_000)

test('worktreesOnly returns canonical worktrees and current branch without branch enumeration', async () => {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'repository-context-wt-only-')))
  const main = join(fixture, 'main')
  const linked = join(fixture, 'feat-ui')
  await mkdir(main)
  const git = async (...args: string[]) => execFile('git', args, {
    cwd: main,
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(fixture!, 'empty-git-config'), GIT_CONFIG_NOSYSTEM: '1' },
  })
  await git('init', '--quiet', '--initial-branch=main')
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '--quiet', '-m', 'fixture')
  await git('worktree', 'add', '--quiet', '-b', 'feat/ui', linked, 'HEAD')

  const context = await getRepositoryContext(main, { worktreesOnly: true })
  expect(context.state).toBe('ok')
  expect(context.workDir).toBe(main)
  expect(context.repoRoot).toBe(main)
  expect(context.currentBranch).toBe('main')
  expect(context.branches).toEqual([])
  expect(context.worktrees).toEqual([
    { path: main, branch: 'main', current: true },
    { path: linked, branch: 'feat/ui', current: false },
  ])
})

test('prepareSessionWorkspace records originalHeadCommit and cleanupDesktopWorktree removes only managed worktrees and branches', async () => {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'repository-cleanup-wt-')))
  const main = join(fixture, 'main')
  const outside = join(fixture, 'outside-dir')
  await mkdir(main)
  await mkdir(outside)
  const git = async (...args: string[]) => execFile('git', args, {
    cwd: main,
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(fixture!, 'empty-git-config'), GIT_CONFIG_NOSYSTEM: '1' },
  })
  await git('init', '--quiet', '--initial-branch=main')
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '--quiet', '-m', 'fixture')
  const headSha = (await git('rev-parse', 'HEAD')).stdout.trim()

  const prepared = await prepareSessionWorkspace(main, { branch: 'main', worktree: true }, '12345678-aaaa-bbbb-cccc-1234567890ab')
  expect(prepared.repository?.worktree).toBe(true)
  expect(prepared.repository?.originalHeadCommit).toBe(headSha)
  expect(prepared.repository?.worktreePath).toBe(prepared.workDir)
  expect(prepared.repository?.worktreeBranch).toBe('worktree-desktop-main-12345678')

  // Guard: refuses paths outside .claude/worktrees and non-desktop branches
  await git('branch', 'user-feature')
  await cleanupDesktopWorktree(main, outside, 'user-feature')
  await expect(access(outside)).resolves.toBeNull()
  const branchesBefore = (await git('branch', '--list', 'user-feature')).stdout.trim()
  expect(branchesBefore).toBe('user-feature')

  // Guard: refuses symlinks even inside .claude/worktrees
  const symlinkPath = join(main, '.claude', 'worktrees', 'desktop-symlink-12345678')
  await symlink(outside, symlinkPath)
  await cleanupDesktopWorktree(main, symlinkPath, 'user-feature')
  await expect(access(outside)).resolves.toBeNull()
  await rm(symlinkPath, { force: true })

  // Guard: refuses non-desktop leaf names inside .claude/worktrees
  const nonDesktopDir = join(main, '.claude', 'worktrees', 'manual-worktree')
  await mkdir(nonDesktopDir, { recursive: true })
  await cleanupDesktopWorktree(main, nonDesktopDir, 'user-feature')
  await expect(access(nonDesktopDir)).resolves.toBeNull()
  await rm(nonDesktopDir, { recursive: true, force: true })

  // Managed worktree and branch are cleanly removed
  await cleanupDesktopWorktree(main, prepared.workDir, prepared.repository?.worktreeBranch)
  await expect(access(prepared.workDir)).rejects.toThrow()
  const desktopBranch = (await git('branch', '--list', 'worktree-desktop-main-12345678')).stdout.trim()
  expect(desktopBranch).toBe('')

  // Guard: refuses when .claude/worktrees itself is a symlink pointing outside the repo
  await rm(join(main, '.claude', 'worktrees'), { recursive: true, force: true })
  const escapedTarget = join(outside, 'desktop-escaped-12345678')
  await mkdir(escapedTarget, { recursive: true })
  await symlink(outside, join(main, '.claude', 'worktrees'))
  await cleanupDesktopWorktree(main, join(main, '.claude', 'worktrees', 'desktop-escaped-12345678'), 'worktree-desktop-main-12345678')
  await expect(access(escapedTarget)).resolves.toBeNull()
})

test('resolveSessionWorkspaceLaunch omits pending branch switch when already on the requested non-worktree branch', async () => {
  fixture = await realpath(await mkdtemp(join(tmpdir(), 'repository-launch-current-branch-')))
  const main = join(fixture, 'main')
  await mkdir(main)
  const git = async (...args: string[]) => execFile('git', args, {
    cwd: main,
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(fixture!, 'empty-git-config'), GIT_CONFIG_NOSYSTEM: '1' },
  })
  await git('init', '--quiet', '--initial-branch=main')
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '--quiet', '-m', 'initial')
  await git('branch', 'feature/other')

  // Already checked out on `main` without worktree isolation: no deferred `git switch` should be persisted.
  const sameBranch = await resolveSessionWorkspaceLaunch(main, { branch: 'main', worktree: false }, '12345678-aaaa-bbbb-cccc-1234567890ab')
  expect(sameBranch).toEqual({ workDir: main })

  // Switching to a different branch still plans a deferred non-worktree branch switch.
  const differentBranch = await resolveSessionWorkspaceLaunch(main, { branch: 'feature/other', worktree: false }, '12345678-aaaa-bbbb-cccc-1234567890ab')
  expect(differentBranch.repository).toMatchObject({
    requestedWorkDir: main,
    repoRoot: main,
    branch: 'feature/other',
    worktree: false,
    baseRef: 'feature/other',
  })

  // Isolated worktree on the current branch still plans a managed worktree.
  const isolated = await resolveSessionWorkspaceLaunch(main, { branch: 'main', worktree: true }, '12345678-aaaa-bbbb-cccc-1234567890ab')
  expect(isolated.repository).toMatchObject({
    branch: 'main',
    worktree: true,
  })

  // Detached HEAD requesting an explicit branch still plans a deferred branch switch.
  await git('switch', '--detach')
  const fromDetached = await resolveSessionWorkspaceLaunch(main, { branch: 'main', worktree: false }, '12345678-aaaa-bbbb-cccc-1234567890ab')
  expect(fromDetached.repository).toMatchObject({
    branch: 'main',
    worktree: false,
  })
})
