import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createSandboxedTestEnvironment,
  removeTestSandbox,
} from '../../../scripts/pr/test-environment'
import { ApiClient } from './client'
import {
  GIT_PR_BATCH_SIZE,
  buildAddressReviewPrompt,
  buildFixCiPrompt,
  buildResolveConflictPrompt,
  fetchGitPrStatuses,
  formatGitPrBadge,
  getSessionWorktreeInfo,
  isWorktreeSession,
  normalizeGitPrWorkDirKey,
  resolveProjectMainGitPrStatus,
  sanitizeExternalHttpUrl,
  selectSessionGitPrStatusesForFlatList,
  type GitPrPullRequestInfo,
  type SessionGitPrStatus,
} from './gitPr'
import type { Host } from './types'

const policyModule = new URL('../../../src/server/publicAccess.ts', import.meta.url).href
const { isPublicBusinessPathAllowed } = (await import(policyModule)) as {
  isPublicBusinessPathAllowed(url: URL, method: string): boolean
}

const host: Host = {
  id: 'host-1',
  name: 'Mac Studio',
  url: 'https://fixture.invalid',
  auth: 'remote',
}

function makePr(overrides: Partial<GitPrPullRequestInfo> = {}): GitPrPullRequestInfo {
  return {
    number: 42,
    url: 'https://github.com/acme/repo/pull/42',
    title: 'Add Git/PR status indicator',
    state: 'open',
    isDraft: false,
    baseBranch: 'main',
    headBranch: 'feat/git-pr',
    headSha: 'abc1234',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: null,
    canMerge: false,
    ciStatus: 'none',
    checks: [],
    checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
    mergedAt: null,
    ...overrides,
  }
}

function makeStatus(overrides: Partial<SessionGitPrStatus> = {}): SessionGitPrStatus {
  return {
    sessionId: 'sess-1',
    workDir: '/repo/app',
    isGitRepo: true,
    branch: 'feat/git-pr',
    defaultBranch: 'main',
    isDefaultBranch: false,
    isDetachedHead: false,
    headSha: 'abc1234',
    dirtyFiles: 0,
    ahead: 0,
    behind: 0,
    mergedLocally: false,
    repoFullName: 'acme/repo',
    state: 'branch_local',
    pr: null,
    updatedAt: 1_700_000_000_000,
    ghAvailable: true,
    ...overrides,
  }
}

describe('fetchGitPrStatuses', () => {
  test('skips network for empty or whitespace-only session IDs', async () => {
    let calls = 0
    const client = new ApiClient(host, 'native_token', {
      fetch: async () => {
        calls++
        throw new Error('should not fetch')
      },
    })
    expect(await fetchGitPrStatuses(client, ['', '   '])).toEqual({})
    expect(calls).toBe(0)
  })

  test('deduplicates and chunks session IDs in batches of 50 and respects force option', async () => {
    const batches: { sessionIds: string[]; force?: boolean }[] = []
    const client = new ApiClient(host, 'native_token', {
      fetch: async (input, init) => {
        const url = new URL(input)
        expect(url.pathname).toBe('/api/sessions/git-pr-status')
        expect(init.method).toBe('POST')
        expect(isPublicBusinessPathAllowed(url, init.method)).toBe(true)
        const parsed = JSON.parse(String(init.body)) as {
          sessionIds: string[]
          force?: boolean
        }
        batches.push(parsed)
        const statuses = Object.fromEntries(
          parsed.sessionIds.map((id) => [id, makeStatus({ sessionId: id })]),
        )
        return {
          ok: true,
          status: 200,
          url: input,
          redirected: false,
          text: async () => JSON.stringify({ statuses }),
        }
      },
    })

    const rawIds = [
      ...Array.from({ length: 105 }, (_, index) => `sess-${index + 1}`),
      'sess-1',
      '  sess-2  ',
      '',
    ]
    const result = await fetchGitPrStatuses(client, rawIds, { force: true })
    expect(GIT_PR_BATCH_SIZE).toBe(50)
    expect(batches.map((b) => b.sessionIds.length)).toEqual([50, 50, 5])
    expect(batches.every((b) => b.force === true)).toBe(true)
    expect(Object.keys(result)).toHaveLength(105)
    expect(result['sess-105']?.sessionId).toBe('sess-105')

    batches.length = 0
    await fetchGitPrStatuses(client, ['sess-a'])
    expect(batches).toEqual([{ sessionIds: ['sess-a'] }])
  })
})

describe('formatGitPrBadge', () => {
  test('returns null for null, non-git repo, or clean default branch, while keeping branch badge for clean worktrees', () => {
    const defaultClean = makeStatus({ state: 'default_clean', branch: 'main', isDefaultBranch: true })
    expect(formatGitPrBadge(null)).toBeNull()
    expect(formatGitPrBadge(undefined)).toBeNull()
    expect(formatGitPrBadge(makeStatus({ isGitRepo: false }))).toBeNull()
    expect(formatGitPrBadge(makeStatus({ isGitRepo: false }), { isWorktree: true })).toBeNull()
    expect(formatGitPrBadge(defaultClean)).toBeNull()
    expect(formatGitPrBadge(defaultClean, { isWorktree: true })).toMatchObject({
      tone: 'neutral',
      icon: 'branch',
      label: 'main',
      statusLabel: '本地分支',
      detail: null,
      mono: true,
    })
  })

  test('detects worktree sessions and extracts names consistently with Desktop', () => {
    expect(isWorktreeSession({ projectRoot: '/repo/app', workDir: '/repo/app' })).toBe(false)
    expect(isWorktreeSession({ projectRoot: '/private/var/folders/x/proj', workDir: '/var/folders/x/proj' })).toBe(false)
    expect(getSessionWorktreeInfo({ projectRoot: '/repo/app', workDir: '/repo/app' })).toBeNull()

    expect(
      getSessionWorktreeInfo({
        projectRoot: '/repo/app',
        workDir: '/repo/app/.claude/worktrees/desktop-main-65a5d856',
      }),
    ).toEqual({
      name: 'desktop-main-65a5d856',
      path: '/repo/app/.claude/worktrees/desktop-main-65a5d856',
    })

    expect(
      getSessionWorktreeInfo({
        projectRoot: '/repo/app',
        workDir: '/repo/app-experiment',
      }),
    ).toEqual({
      name: 'app-experiment',
      path: '/repo/app-experiment',
    })
  })

  test('covers all PR and local git lifecycle states', () => {
    // 1. ci_failing (single & multi)
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_ci_failed',
          pr: makePr({
            ciStatus: 'failing',
            checksSummary: { total: 4, passed: 2, failed: 2, pending: 0, failedNames: ['lint', 'unit'] },
          }),
        }),
      ),
    ).toMatchObject({ tone: 'err', icon: 'ciFailed', label: '#42 · CI 失败 (2)', statusLabel: 'CI 失败 (2)' })

    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_ci_failed',
          pr: makePr({
            ciStatus: 'failing',
            checksSummary: { total: 2, passed: 1, failed: 1, pending: 0, failedNames: ['unit'] },
          }),
        }),
      ),
    ).toMatchObject({ tone: 'err', label: '#42 · CI 失败', statusLabel: 'CI 失败' })

    // 2. conflict
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_conflict',
          pr: makePr({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }),
        }),
      ),
    ).toMatchObject({ tone: 'attn', icon: 'conflict', label: '#42 · 有冲突', statusLabel: '有冲突' })

    // 3. changes_requested
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_conflict',
          pr: makePr({ reviewDecision: 'CHANGES_REQUESTED' }),
        }),
      ),
    ).toMatchObject({ tone: 'attn', icon: 'conflict', label: '#42 · 需修改', statusLabel: '需修改' })

    // 4. ci_running
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_pending',
          pr: makePr({
            ciStatus: 'pending',
            checksSummary: { total: 5, passed: 3, failed: 0, pending: 2, failedNames: [] },
          }),
        }),
      ),
    ).toMatchObject({ tone: 'info', icon: 'ciRunning', label: '#42 · CI 3/5', statusLabel: 'CI 3/5' })

    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_pending',
          pr: makePr({ ciStatus: 'pending' }),
        }),
      ),
    ).toMatchObject({ tone: 'info', label: '#42 · CI 运行中' })

    // 5. ready_to_merge
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_ready',
          pr: makePr({ canMerge: true, ciStatus: 'passing', reviewDecision: 'APPROVED' }),
        }),
      ),
    ).toMatchObject({ tone: 'ok', icon: 'pr', label: '#42 · 可合并', statusLabel: '可合并' })

    // 6. approved (not yet canMerge)
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_ready',
          pr: makePr({ canMerge: false, reviewDecision: 'APPROVED', ciStatus: 'none' }),
        }),
      ),
    ).toMatchObject({ tone: 'ok', label: '#42 · 已批准', statusLabel: '已批准' })

    // 6b. ci passing / review required / plain open
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_ready',
          pr: makePr({ canMerge: false, ciStatus: 'passing' }),
        }),
      ),
    ).toMatchObject({ tone: 'ok', label: '#42 · CI 通过' })

    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_ready',
          pr: makePr({ canMerge: false, reviewDecision: 'REVIEW_REQUIRED' }),
        }),
      ),
    ).toMatchObject({ tone: 'info', label: '#42 · 待评审' })

    // 7. open
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_open_ready',
          pr: makePr({ canMerge: false, ciStatus: 'none', reviewDecision: null }),
        }),
      ),
    ).toMatchObject({ tone: 'neutral', label: '#42 · 开启中', statusLabel: '开启中' })

    // 8. draft (dirty counts live in GitPrSheet rather than inline row badge)
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_draft',
          dirtyFiles: 2,
          pr: makePr({ isDraft: true }),
        }),
      ),
    ).toMatchObject({ tone: 'draft', icon: 'prDraft', label: '#42 草稿', detail: null })

    // 9. merged & branch_merged_local
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_merged',
          dirtyFiles: 0,
          pr: makePr({ state: 'merged' }),
        }),
      ),
    ).toMatchObject({ tone: 'merged', icon: 'merge', label: '#42 · 已合并', detail: '可归档' })

    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'branch_merged_local',
          defaultBranch: 'main',
          mergedLocally: true,
        }),
      ),
    ).toMatchObject({ tone: 'merged', icon: 'merge', label: '已合入 main', detail: '本地' })

    // 10. closed
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'pr_closed',
          pr: makePr({ state: 'closed' }),
        }),
      ),
    ).toMatchObject({
      tone: 'closed',
      icon: 'prClosed',
      label: '#42 · 已关闭',
      strikeThrough: true,
    })

    // local branch hides inline ●/↑ counters (shown inside GitPrSheet instead)
    expect(
      formatGitPrBadge(
        makeStatus({
          state: 'branch_local',
          branch: 'feat/mobile-pr',
          dirtyFiles: 3,
          ahead: 2,
        }),
      ),
    ).toMatchObject({
      tone: 'neutral',
      icon: 'branch',
      label: 'feat/mobile-pr',
      mono: true,
      detail: null,
    })
  })
})

describe('URL sanitization and quick prompts', () => {
  test('only allows http and https external URLs', () => {
    expect(sanitizeExternalHttpUrl('https://github.com/acme/repo/pull/42')).toBe(
      'https://github.com/acme/repo/pull/42',
    )
    expect(sanitizeExternalHttpUrl('http://git.internal/pull/1')).toBe(
      'http://git.internal/pull/1',
    )
    expect(sanitizeExternalHttpUrl('javascript:alert(1)')).toBeNull()
    expect(sanitizeExternalHttpUrl('file:///etc/passwd')).toBeNull()
    expect(sanitizeExternalHttpUrl('data:text/html,hi')).toBeNull()
    expect(sanitizeExternalHttpUrl('not a url')).toBeNull()
    expect(sanitizeExternalHttpUrl('')).toBeNull()
  })

  test('builds contextual quick prompts for failing CI, merge conflicts, and review changes', () => {
    const failing = makeStatus({
      state: 'pr_ci_failed',
      pr: makePr({
        ciStatus: 'failing',
        checksSummary: { total: 2, passed: 1, failed: 1, pending: 0, failedNames: ['typecheck'] },
      }),
    })
    expect(buildFixCiPrompt(failing)).toContain('PR #42')
    expect(buildFixCiPrompt(failing)).toContain('typecheck')
    expect(buildResolveConflictPrompt(failing)).toBeNull()
    expect(buildAddressReviewPrompt(failing)).toBeNull()

    const conflict = makeStatus({
      state: 'pr_open_conflict',
      pr: makePr({ mergeable: 'CONFLICTING', baseBranch: 'develop' }),
    })
    expect(buildResolveConflictPrompt(conflict)).toContain('develop')
    expect(buildAddressReviewPrompt(conflict)).toBeNull()

    const review = makeStatus({
      state: 'pr_open_conflict',
      pr: makePr({ reviewDecision: 'CHANGES_REQUESTED' }),
    })
    expect(buildAddressReviewPrompt(review)).toContain('评审修改意见')
    expect(buildResolveConflictPrompt(review)).toBeNull()

    const merged = makeStatus({
      state: 'pr_merged',
      pr: makePr({ state: 'merged', ciStatus: 'failing' }),
    })
    expect(buildFixCiPrompt(merged)).toBeNull()
  })
})

test('useGitPrStatuses & useSessionGitPrStatus isolate host cache and force-refresh on refreshTrigger change', () => {
  const sandboxHome = mkdtempSync(join(tmpdir(), 'mobile-git-pr-hooks-'))
  const script = `
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    const React = require(${JSON.stringify(import.meta.resolve('react'))})
    mock.module(${JSON.stringify(fileURLToPath(new URL('../../../node_modules/react/index.js', import.meta.url)))}, () => React)
    const createReconciler = require(${JSON.stringify(fileURLToPath(new URL('../../../node_modules/react-reconciler/index.js', import.meta.url)))})
    const { ConcurrentRoot, DefaultEventPriority } = require(${JSON.stringify(fileURLToPath(new URL('../../../node_modules/react-reconciler/constants.js', import.meta.url)))})
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const noop = () => {}
    let priority = 0
    const renderer = createReconciler({
      supportsMutation: true, supportsPersistence: false, supportsHydration: false, isPrimaryRenderer: true,
      getRootHostContext: () => ({}), getChildHostContext: () => ({}), getPublicInstance: value => value,
      prepareForCommit: () => null, resetAfterCommit: noop, preparePortalMount: noop, clearContainer: noop,
      shouldSetTextContent: () => false, createInstance: () => ({}), createTextInstance: () => ({}),
      appendInitialChild: noop, finalizeInitialChildren: () => false, appendChild: noop,
      appendChildToContainer: noop, removeChild: noop, removeChildFromContainer: noop,
      insertBefore: noop, insertInContainerBefore: noop, commitUpdate: noop, commitTextUpdate: noop,
      scheduleTimeout: setTimeout, cancelTimeout: clearTimeout, noTimeout: -1,
      supportsMicrotasks: true, scheduleMicrotask: queueMicrotask,
      getCurrentUpdatePriority: () => priority, setCurrentUpdatePriority: value => { priority = value },
      resolveUpdatePriority: () => priority || DefaultEventPriority,
      maySuspendCommit: () => false, preloadInstance: () => true, startSuspendingCommit: noop,
      suspendInstance: noop, waitForCommitToBeReady: () => null,
      NotPendingTransition: null, HostTransitionContext: React.createContext(null),
      resetFormInstance: noop, requestPostPaintCallback: noop, shouldAttemptEagerTransition: () => false,
      trackSchedulerEvent: noop, resolveEventType: () => null, resolveEventTimeStamp: () => -1.1,
      detachDeletedInstance: noop,
    })
    mock.module(${JSON.stringify(import.meta.resolve('react-native'))}, () => ({
      AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    }))
    mock.module(${JSON.stringify(import.meta.resolve('expo-router'))}, () => ({
      useFocusEffect(effect) {
        React.useEffect(() => effect(), [effect])
      },
    }))
    const calls = []
    let clock = 1_000
    mock.module(${JSON.stringify(import.meta.resolve('./gitPr'))}, () => ({
      normalizeGitPrWorkDirKey: (p) => (p ? p.trim().replace(/\\\\/g, '/').replace(/\\/+$/, '') : ''),
      fetchGitPrStatuses: async (client, sessionIds, opts) => {
        calls.push({ host: client.host.id, sessionIds, force: Boolean(opts?.force) })
        const ts = ++clock
        return Object.fromEntries(
          sessionIds.map(id => [id, {
            sessionId: id,
            workDir: '/repo',
            isGitRepo: true,
            branch: client.host.id + '-' + id + (opts?.force ? '-forced' : ''),
            defaultBranch: 'main',
            isDefaultBranch: false,
            isDetachedHead: false,
            headSha: 'abc',
            dirtyFiles: 0,
            ahead: 0,
            behind: 0,
            mergedLocally: false,
            repoFullName: null,
            state: 'branch_local',
            pr: null,
            updatedAt: ts,
            ghAvailable: true,
          }])
        )
      },
    }))
    const { useGitPrStatuses, useSessionGitPrStatus, clearGitPrStatusCache } = await import(${JSON.stringify(import.meta.resolve('./useGitPrStatuses'))})
    clearGitPrStatusCache()

    let listResult, sessionResult, setState
    const hostA = { host: { id: 'host-a' } }
    const hostB = { host: { id: 'host-b' } }
    function Harness() {
      const [state, update] = React.useState({
        client: hostA,
        hostId: 'host-a',
        sessionId: 's1',
        ids: ['s1', 's2'],
        trigger: 0,
      })
      setState = update
      listResult = useGitPrStatuses(state.client, state.hostId, state.ids)
      sessionResult = useSessionGitPrStatus(state.client, state.hostId, state.sessionId, {
        refreshTrigger: state.trigger,
      })
      return null
    }
    const reportError = error => { throw error }
    const root = renderer.createContainer({}, ConcurrentRoot, null, false, null, 'git-pr-hooks', reportError, reportError, reportError, noop)
    const act = async fn => {
      await React.act(async () => {
        await fn()
        for (let i = 0; i < 6; i++) await Promise.resolve()
      })
    }
    await act(() => renderer.updateContainer(React.createElement(Harness), root, null, noop))
    assert.equal(listResult.statuses.s1.branch, 'host-a-s1')
    assert.equal(sessionResult.status.branch, 'host-a-s1')
    assert.equal(calls.some(c => c.force), false, 'initial mount must not force-refresh')

    // Changing refreshTrigger triggers a { force: true } refresh for the session,
    // and propagates the fresher checkout snapshot to sibling cached sessions in the same workDir.
    await act(() => setState(prev => ({ ...prev, trigger: 1 })))
    assert.equal(sessionResult.status.branch, 'host-a-s1-forced')
    assert.equal(listResult.statuses.s2.branch, 'host-a-s1-forced')
    assert.equal(listResult.statuses.s2.sessionId, 's2')
    assert.equal(calls.at(-1).force, true)

    // Switching hosts clears prior host statuses immediately and fetches for the new host.
    await act(() => setState(prev => ({ ...prev, client: hostB, hostId: 'host-b' })))
    assert.equal(listResult.statuses.s1.branch, 'host-b-s1')
    assert.equal(sessionResult.status.branch, 'host-b-s1')

    await act(() => renderer.updateContainer(null, root, null, noop))
  `
  try {
    const result = spawnSync(process.execPath, ['--no-env-file', '-e', script], {
      cwd: sandboxHome,
      env: { ...createSandboxedTestEnvironment(sandboxHome), NODE_ENV: 'test' },
      encoding: 'utf8',
      timeout: 10000,
    })
    if (result.status !== 0) {
      throw new Error(
        `Git/PR hooks test failed: ${result.error?.message ?? ''}\n${result.stdout}\n${result.stderr}`,
      )
    }
    expect(result.status).toBe(0)
  } finally {
    removeTestSandbox(sandboxHome, 'git pr hooks')
  }
}, 15000)

test('GitPrBadge and GitPrSheet validate PR URLs and dispatch contextual quick prompts', () => {
  const sandboxHome = mkdtempSync(join(tmpdir(), 'mobile-git-pr-sheet-'))
  const script = `
    import assert from 'node:assert/strict'
    import { mock } from 'bun:test'
    const React = require(${JSON.stringify(import.meta.resolve('react'))})
    mock.module(${JSON.stringify(import.meta.resolve('react'))}, () => ({
      ...React,
      default: React,
      useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
      useEffect: () => {},
    }))
    mock.module(${JSON.stringify(import.meta.resolve('react-native'))}, () => ({
      Platform: { OS: 'web' },
      Pressable: 'Pressable',
      View: 'View',
    }))
    mock.module(${JSON.stringify(import.meta.resolve('../ui/Text'))}, () => ({
      Text: 'Text',
    }))
    mock.module(${JSON.stringify(import.meta.resolve('../ui/kit'))}, () => ({
      Button: 'Button',
      Icon: 'Icon',
      Mono: 'Mono',
      Sheet: 'Sheet',
      Spinner: 'Spinner',
      TextButton: 'TextButton',
      useColors: () => ({
        card: '#FAFAFA',
        hair: '#E8E8E8',
        fill: '#EFEFEF',
        ink: '#1A1C1F',
        ink2: '#4E4E4E',
        ink3: '#666666',
        ok: '#008A36',
        okSoft: '#EBF7F0',
        okInk: '#00692A',
        err: '#BA2623',
        errSoft: '#FDF0F0',
        errInk: '#911E1B',
        attnSoft: '#FDF2EB',
        attnInk: '#923B0F',
        run: '#0169CC',
        runSoft: '#D9ECFF',
        runTint: '#EBF5FF',
        ty: '#6819C4',
        borderStrong: '#D4D4D4',
      }),
    }))
    const { GitPrBadge, GitPrSheet } = await import(${JSON.stringify(import.meta.resolve('../ui/chat/GitPrSheet'))})

    function findAll(node, pred, out = []) {
      if (!node || typeof node !== 'object') return out
      if (pred(node)) out.push(node)
      for (const child of [node.props?.children].flat(Infinity)) findAll(child, pred, out)
      return out
    }

    const baseStatus = {
      sessionId: 's1',
      workDir: '/repo',
      isGitRepo: true,
      branch: 'feat/fix-ci',
      defaultBranch: 'main',
      isDefaultBranch: false,
      isDetachedHead: false,
      headSha: 'abc',
      dirtyFiles: 1,
      ahead: 2,
      behind: 0,
      mergedLocally: false,
      repoFullName: 'acme/repo',
      state: 'pr_ci_failed',
      pr: {
        number: 77,
        url: 'https://github.com/acme/repo/pull/77',
        title: 'Fix flaky tests',
        state: 'open',
        isDraft: false,
        baseBranch: 'main',
        headBranch: 'feat/fix-ci',
        headSha: 'abc',
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'CLEAN',
        reviewDecision: null,
        canMerge: false,
        ciStatus: 'failing',
        checks: [{ name: 'unit', status: 'failing', detailsUrl: 'https://github.com/acme/repo/runs/1', workflow: 'CI' }],
        checksSummary: { total: 2, passed: 1, failed: 1, pending: 0, failedNames: ['unit'] },
        mergedAt: null,
      },
      updatedAt: 1,
      ghAvailable: true,
    }

    assert.equal(GitPrBadge({ status: { ...baseStatus, state: 'default_clean', pr: null } }), null)
    const badgeTree = GitPrBadge({ status: baseStatus, compact: true })
    assert.ok(JSON.stringify(badgeTree).includes('#77 · CI 失败'))

    // Clean worktree renders both worktree badge and branch pill, and fallback works when status is absent.
    const worktreeInfo = {
      name: 'desktop-main-65a5d856',
      path: '/repo/.claude/worktrees/desktop-main-65a5d856',
    }
    const cleanWorktreeBadge = GitPrBadge({
      status: { ...baseStatus, branch: 'main', isDefaultBranch: true, state: 'default_clean', pr: null },
      worktree: worktreeInfo,
      compact: true,
    })
    const cleanWorktreeJson = JSON.stringify(cleanWorktreeBadge)
    assert.ok(cleanWorktreeJson.includes('worktree-badge'))
    assert.ok(cleanWorktreeJson.includes('"main"'))

    const fallbackWorktreeBadge = GitPrBadge({
      status: null,
      worktree: worktreeInfo,
      compact: true,
    })
    const fallbackJson = JSON.stringify(fallbackWorktreeBadge)
    assert.ok(fallbackJson.includes('worktree-badge'))
    assert.ok(fallbackJson.includes('desktop-main-65a5d856'))

    const openedUrls = []
    const quickPrompts = []
    let closed = 0
    const sheetTree = GitPrSheet({
      visible: true,
      onClose: () => { closed++ },
      status: baseStatus,
      worktree: worktreeInfo,
      onOpenUrl: (url) => openedUrls.push(url),
      onQuickPrompt: (prompt) => quickPrompts.push(prompt),
    })
    const sheetJson = JSON.stringify(sheetTree)
    assert.ok(sheetJson.includes('1 处未提交 · 领先 2 个提交'))
    assert.ok(sheetJson.includes('git-pr-sheet-worktree'))
    assert.ok(sheetJson.includes('desktop-main-65a5d856'))
    assert.ok(sheetJson.includes('复制 worktree 路径'))
    const openPrButton = findAll(sheetTree, n => n.type === 'Button' && n.props?.title === '打开 PR')[0]
    assert.ok(openPrButton, 'valid https PR URL renders 打开 PR button')
    openPrButton.props.onPress()
    assert.deepEqual(openedUrls, ['https://github.com/acme/repo/pull/77'])

    const fixCiButton = findAll(sheetTree, n => n.type === 'Button' && n.props?.title === '让 Agent 修复 CI')[0]
    assert.ok(fixCiButton, 'failing CI renders quick prompt action')
    fixCiButton.props.onPress()
    assert.equal(quickPrompts.length, 1)
    assert.ok(quickPrompts[0].includes('PR #77'))
    assert.equal(closed, 1)

    // Unsafe PR URL must NOT render 打开 PR button.
    const unsafeSheet = GitPrSheet({
      visible: true,
      onClose: () => {},
      status: {
        ...baseStatus,
        pr: { ...baseStatus.pr, url: 'javascript:alert(1)' },
      },
      onOpenUrl: (url) => openedUrls.push(url),
    })
    assert.equal(findAll(unsafeSheet, n => n.type === 'Button' && n.props?.title === '打开 PR').length, 0)
  `
  try {
    const result = spawnSync(process.execPath, ['--no-env-file', '-e', script], {
      cwd: sandboxHome,
      env: { ...createSandboxedTestEnvironment(sandboxHome), NODE_ENV: 'test' },
      encoding: 'utf8',
      timeout: 10000,
    })
    if (result.status !== 0) {
      throw new Error(
        `GitPrSheet test failed: ${result.error?.message ?? ''}\n${result.stdout}\n${result.stderr}`,
      )
    }
    expect(result.status).toBe(0)
  } finally {
    removeTestSandbox(sandboxHome, 'git pr sheet')
  }
}, 15000)

describe('project main-workspace resolution and flat-list deduplication', () => {
  test('suppresses 可归档 detail for project-scoped merged PR badges', () => {
    const merged: SessionGitPrStatus = {
      sessionId: 's1',
      workDir: '/repo',
      isGitRepo: true,
      branch: 'release/v0.9.5',
      defaultBranch: 'main',
      isDefaultBranch: false,
      isDetachedHead: false,
      headSha: 'abc',
      dirtyFiles: 0,
      ahead: 0,
      behind: 0,
      mergedLocally: false,
      repoFullName: 'acme/repo',
      state: 'pr_merged',
      pr: makePr({ number: 2166, state: 'merged', ciStatus: 'none' }),
      updatedAt: 100,
      ghAvailable: true,
    }

    expect(formatGitPrBadge(merged)?.detail).toBe('可归档')
    expect(formatGitPrBadge(merged, { scope: 'project' })?.detail).toBeNull()
  })

  test('hoists one project main-workspace status and deduplicates flat lists by shared workDir', () => {
    const sessions = [
      { id: 'main-old', workDir: '/repo', projectRoot: '/repo', modifiedAt: '2026-12-09T08:00:00Z' },
      { id: 'main-new', workDir: '/repo/', projectRoot: '/repo', modifiedAt: '2026-12-09T10:00:00Z' },
      {
        id: 'wt-1',
        workDir: '/repo/.claude/worktrees/desktop-main-111',
        projectRoot: '/repo',
        modifiedAt: '2026-12-09T09:00:00Z',
      },
    ]
    const makeMain = (sessionId: string, updatedAt: number): SessionGitPrStatus => ({
      sessionId,
      workDir: '/repo',
      isGitRepo: true,
      branch: 'release/v0.9.5',
      defaultBranch: 'main',
      isDefaultBranch: false,
      isDetachedHead: false,
      headSha: 'abc',
      dirtyFiles: 0,
      ahead: 0,
      behind: 0,
      mergedLocally: false,
      repoFullName: 'acme/repo',
      state: 'pr_open_pending',
      pr: makePr({
        number: 2166,
        ciStatus: 'pending',
        checksSummary: { total: 20, passed: 5, failed: 0, pending: 15, failedNames: [] },
      }),
      updatedAt,
      ghAvailable: true,
    })
    const statuses: Record<string, SessionGitPrStatus> = {
      'main-old': makeMain('main-old', 2_000),
      'main-new': makeMain('main-new', 1_000),
      'wt-1': {
        ...makeMain('wt-1', 1_500),
        workDir: '/repo/.claude/worktrees/desktop-main-111',
        branch: 'main',
        isDefaultBranch: true,
        state: 'default_clean',
        pr: null,
      },
    }

    const projectMain = resolveProjectMainGitPrStatus(sessions, statuses, { projectWorkDir: '/repo' })
    expect(projectMain?.targetSession.id).toBe('main-new')
    expect(projectMain?.status.updatedAt).toBe(2_000)

    const flat = selectSessionGitPrStatusesForFlatList(sessions, statuses)
    expect(Object.keys(flat).sort()).toEqual(['main-new', 'wt-1'])
    expect(flat['main-new']?.updatedAt).toBe(2_000)

    const excluded = selectSessionGitPrStatusesForFlatList(sessions, statuses, {
      excludedWorkDirKeys: new Set([normalizeGitPrWorkDirKey('/repo')]),
    })
    expect(Object.keys(excluded)).toEqual(['wt-1'])
  })
})
