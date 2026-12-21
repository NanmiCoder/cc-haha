import { describe, expect, it, mock } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildBatchPullRequestsQuery,
  buildGitHubGraphQLEndpoint,
  deriveLifecycleState,
  GitPrStatusService,
  isValidGitHubHostname,
  parseBatchPullRequestsResponse,
  parseGhHostsYmlHostnames,
  parseGitHubRemoteUrl,
  parsePorcelainV2Status,
  reduceCiStatus,
  resolveGitHubTokenWithEnv,
  sanitizeHttpUrl,
  selectPullRequestForBranch,
  type GitCommandOutput,
  type GitPrPullRequestInfo,
  type GraphQLFetchResult,
} from './gitPrStatusService.js'

function makePr(overrides: Partial<GitPrPullRequestInfo> = {}): GitPrPullRequestInfo {
  return {
    number: 430,
    url: 'https://github.com/NanmiCoder/cc-haha/pull/430',
    title: 'fix: sidebar status',
    state: 'open',
    isDraft: false,
    baseBranch: 'main',
    headBranch: 'fix/sidebar-status',
    headSha: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'APPROVED',
    canMerge: true,
    ciStatus: 'passing',
    checks: [],
    checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
    mergedAt: null,
    ...overrides,
  }
}

describe('parsePorcelainV2Status', () => {
  it('extracts oid, branch, upstream, ahead/behind, and dirty file counts', () => {
    const stdout = [
      '# branch.oid 0123456789abcdef0123456789abcdef01234567',
      '# branch.head feat/sidebar-pr',
      '# branch.upstream origin/feat/sidebar-pr',
      '# branch.ab +3 -1',
      '1 .M N... 100644 100644 100644 abc def src/a.ts',
      '2 R. N... 100644 100644 100644 abc def R100 src/new.ts\tsrc/old.ts',
      '? untracked.txt',
    ].join('\n')

    expect(parsePorcelainV2Status(stdout)).toEqual({
      headSha: '0123456789abcdef0123456789abcdef01234567',
      branch: 'feat/sidebar-pr',
      isDetachedHead: false,
      upstream: 'origin/feat/sidebar-pr',
      ahead: 3,
      behind: 1,
      dirtyFiles: 3,
    })
  })

  it('handles detached HEAD and unborn initial branches', () => {
    expect(
      parsePorcelainV2Status('# branch.oid (initial)\n# branch.head main\n'),
    ).toEqual({
      headSha: null,
      branch: 'main',
      isDetachedHead: false,
      upstream: null,
      ahead: 0,
      behind: 0,
      dirtyFiles: 0,
    })

    expect(
      parsePorcelainV2Status('# branch.oid deadbeef\n# branch.head (detached)\n'),
    ).toEqual({
      headSha: 'deadbeef',
      branch: null,
      isDetachedHead: true,
      upstream: null,
      ahead: 0,
      behind: 0,
      dirtyFiles: 0,
    })
  })
})

describe('parseGitHubRemoteUrl', () => {
  it('parses HTTPS, SSH SCP, ssh://, and GitHub Enterprise remotes', () => {
    expect(parseGitHubRemoteUrl('https://github.com/NanmiCoder/cc-haha.git')).toEqual({
      hostname: 'github.com',
      owner: 'NanmiCoder',
      repo: 'cc-haha',
      fullName: 'NanmiCoder/cc-haha',
    })
    expect(parseGitHubRemoteUrl('git@github.com:NanmiCoder/cc-haha.git')).toEqual({
      hostname: 'github.com',
      owner: 'NanmiCoder',
      repo: 'cc-haha',
      fullName: 'NanmiCoder/cc-haha',
    })
    expect(parseGitHubRemoteUrl('ssh://git@github.example.com/team/app.git')).toEqual({
      hostname: 'github.example.com',
      owner: 'team',
      repo: 'app',
      fullName: 'team/app',
    })
  })

  it('ignores non-GitHub remotes, malformed URLs, and SSRF hostname injections', () => {
    expect(parseGitHubRemoteUrl('git@gitlab.com:team/app.git')).toBeNull()
    expect(parseGitHubRemoteUrl('https://bitbucket.org/team/app.git')).toBeNull()
    expect(parseGitHubRemoteUrl('')).toBeNull()
    expect(parseGitHubRemoteUrl('127.0.0.1?x=github:owner/repo.git')).toBeNull()
    expect(parseGitHubRemoteUrl('127.0.0.1#github:owner/repo.git')).toBeNull()
    expect(parseGitHubRemoteUrl('localhost:owner/repo.git')).toBeNull()
    expect(parseGitHubRemoteUrl('file:///github/owner/repo.git')).toBeNull()
    expect(isValidGitHubHostname('127.0.0.1?x=github')).toBe(false)
    expect(buildGitHubGraphQLEndpoint('127.0.0.1?x=github')).toBeNull()
    expect(buildGitHubGraphQLEndpoint('github.com')).toBe('https://api.github.com/graphql')
    expect(buildGitHubGraphQLEndpoint('github.example.com')).toBe('https://github.example.com/api/graphql')
  })
})

describe('resolveGitHubTokenWithEnv security & shell env', () => {
  it('blocks untrusted GitHub-like hostnames from leaking GH_ENTERPRISE_TOKEN and trusts hosts.yml / GH_HOST safely', async () => {
    const tempGhConfig = mkdtempSync(join(tmpdir(), 'gh-hosts-test-'))
    try {
      writeFileSync(
        join(tempGhConfig, 'hosts.yml'),
        'github.com:\n  user: alice\ngithub.corp.example:\n  user: alice\n',
      )

      const spawnGh = mock(async (_bin: string, _args: string[], env: Record<string, string>) => {
        return env.GH_ENTERPRISE_TOKEN ? `leaked:${env.GH_ENTERPRISE_TOKEN}` : 'stored-host-token'
      })

      // 1. Untrusted attacker domain containing "github" MUST NEVER spawn gh or return GH_ENTERPRISE_TOKEN
      const untrusted = await resolveGitHubTokenWithEnv(
        'evil-github.attacker.example',
        {
          GH_CONFIG_DIR: tempGhConfig,
          GH_ENTERPRISE_TOKEN: 'secret-ent-token',
          PATH: '/opt/homebrew/bin:/usr/bin',
        },
        { resolveGhBin: () => '/opt/homebrew/bin/gh', spawnGh },
      )
      expect(untrusted).toBeNull()
      expect(spawnGh).not.toHaveBeenCalled()

      // 2. Host trusted via hosts.yml invokes gh with GH_ENTERPRISE_TOKEN stripped from child env
      const fromHostsYml = await resolveGitHubTokenWithEnv(
        'github.corp.example',
        {
          GH_CONFIG_DIR: tempGhConfig,
          GH_ENTERPRISE_TOKEN: 'secret-ent-token',
          PATH: '/opt/homebrew/bin:/usr/bin',
        },
        { resolveGhBin: () => '/opt/homebrew/bin/gh', spawnGh },
      )
      expect(fromHostsYml).toBe('stored-host-token')
      expect(spawnGh).toHaveBeenCalledTimes(1)
      expect(spawnGh.mock.calls[0]?.[0]).toBe('/opt/homebrew/bin/gh')
      expect(spawnGh.mock.calls[0]?.[1]).toEqual(['auth', 'token', '--hostname', 'github.corp.example'])
      expect(spawnGh.mock.calls[0]?.[2]?.GH_ENTERPRISE_TOKEN).toBeUndefined()

      // 3. Explicit GH_HOST match permits GH_ENTERPRISE_TOKEN directly
      const fromGhHost = await resolveGitHubTokenWithEnv(
        'github.explicit.example',
        {
          GH_CONFIG_DIR: tempGhConfig,
          GH_HOST: 'github.explicit.example',
          GH_ENTERPRISE_TOKEN: 'explicit-ent-token',
        },
        { resolveGhBin: () => '/opt/homebrew/bin/gh', spawnGh },
      )
      expect(fromGhHost).toBe('explicit-ent-token')

      // 4. github.com reads GH_TOKEN from merged shell env (packaged macOS app support)
      const fromMergedShellEnv = await resolveGitHubTokenWithEnv(
        'github.com',
        { GH_TOKEN: 'shell-gh-token', GH_CONFIG_DIR: tempGhConfig },
        { resolveGhBin: () => null, spawnGh },
      )
      expect(fromMergedShellEnv).toBe('shell-gh-token')

      expect(parseGhHostsYmlHostnames('github.com:\n  user: a\n127.0.0.1:\n  user: b\ngithub.corp.example:\n  user: c\n')).toEqual(
        new Set(['github.com', 'github.corp.example']),
      )
    } finally {
      rmSync(tempGhConfig, { recursive: true, force: true })
    }
  })
})

describe('reduceCiStatus', () => {
  it('prioritizes failing over pending over passing and deduplicates reruns', () => {
    const result = reduceCiStatus([
      {
        __typename: 'CheckRun',
        name: 'check:desktop',
        status: 'COMPLETED',
        conclusion: 'FAILURE',
        detailsUrl: 'https://github.com/org/repo/runs/1',
        checkSuite: { workflowRun: { workflow: { name: 'CI' } } },
      },
      {
        __typename: 'CheckRun',
        name: 'check:server',
        status: 'IN_PROGRESS',
        conclusion: null,
        detailsUrl: 'https://github.com/org/repo/runs/2',
      },
      {
        __typename: 'StatusContext',
        context: 'vercel/preview',
        state: 'SUCCESS',
        targetUrl: 'https://vercel.com/preview',
      },
    ])

    expect(result.ciStatus).toBe('failing')
    expect(result.checksSummary).toEqual({
      total: 3,
      passed: 1,
      failed: 1,
      pending: 1,
      failedNames: ['check:desktop'],
    })

    // A later rerun of the same failing check that passes flips overall status to passing.
    const rerunPassed = reduceCiStatus([
      { __typename: 'CheckRun', name: 'check:desktop', status: 'COMPLETED', conclusion: 'FAILURE' },
      { __typename: 'CheckRun', name: 'check:desktop', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'check:docs', status: 'COMPLETED', conclusion: 'SKIPPED' },
    ])
    expect(rerunPassed.ciStatus).toBe('passing')
    expect(rerunPassed.checksSummary).toEqual({
      total: 2,
      passed: 2,
      failed: 0,
      pending: 0,
      failedNames: [],
    })

    // Authoritative statusCheckRollup.state catches failures beyond fetched check slice and strips unsafe URLs.
    const rollupFailed = reduceCiStatus(
      [
        {
          __typename: 'StatusContext',
          context: 'third-party/status',
          state: 'SUCCESS',
          targetUrl: 'javascript:alert(1)',
        },
        {
          __typename: 'StatusContext',
          context: 'custom/scheme',
          state: 'SUCCESS',
          targetUrl: 'vscode://evil/open',
        },
      ],
      'FAILURE',
    )
    expect(rollupFailed.ciStatus).toBe('failing')
    expect(rollupFailed.checks.map((c) => c.detailsUrl)).toEqual([null, null])
    expect(sanitizeHttpUrl('mailto:test@example.com')).toBeNull()
    expect(sanitizeHttpUrl('https://github.com/org/repo/runs/1')).toBe('https://github.com/org/repo/runs/1')
  })
})

describe('selectPullRequestForBranch & deriveLifecycleState', () => {
  it('prefers OPEN over MERGED over CLOSED for the same branch', () => {
    const selected = selectPullRequestForBranch(
      [
        {
          number: 10,
          url: 'https://github.com/a/b/pull/10',
          title: 'Old merged',
          state: 'MERGED',
          isDraft: false,
          baseRefName: 'main',
          headRefName: 'feat/x',
        },
        {
          number: 11,
          url: 'https://github.com/a/b/pull/11',
          title: 'Active open',
          state: 'OPEN',
          isDraft: false,
          baseRefName: 'main',
          headRefName: 'feat/x',
        },
      ],
      'feat/x',
    )
    expect(selected?.number).toBe(11)
    expect(selected?.state).toBe('open')
  })

  it('covers branch, merged, CI failed, conflict, draft, closed, and post-merge edit safety', () => {
    // 1. Clean default branch stays silent
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'main',
        isDefaultBranch: true,
        headSha: 'aaa',
        dirtyFiles: 0,
        mergedLocally: false,
        pr: null,
      }),
    ).toBe('default_clean')

    // 2. Plain feature branch (no PR)
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'feat/demo',
        isDefaultBranch: false,
        headSha: 'aaa',
        dirtyFiles: 2,
        mergedLocally: false,
        pr: null,
      }),
    ).toBe('branch_local')

    // 3. Local merge without PR
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'feat/demo',
        isDefaultBranch: false,
        headSha: 'aaa',
        dirtyFiles: 0,
        mergedLocally: true,
        pr: null,
      }),
    ).toBe('branch_merged_local')

    // 4. CI failed beats ready/conflict
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'fix/sidebar-status',
        isDefaultBranch: false,
        headSha: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
        dirtyFiles: 0,
        mergedLocally: false,
        pr: makePr({ ciStatus: 'failing', mergeable: 'CONFLICTING' }),
      }),
    ).toBe('pr_ci_failed')

    // 5. Conflict / changes requested
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'fix/sidebar-status',
        isDefaultBranch: false,
        headSha: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
        dirtyFiles: 0,
        mergedLocally: false,
        pr: makePr({ ciStatus: 'passing', mergeable: 'CONFLICTING' }),
      }),
    ).toBe('pr_open_conflict')

    // 6. Merged PR
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'fix/sidebar-status',
        isDefaultBranch: false,
        headSha: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
        dirtyFiles: 0,
        mergedLocally: false,
        pr: makePr({ state: 'merged', ciStatus: 'none' }),
      }),
    ).toBe('pr_merged')

    // 7. Safety guard: PR merged, then user adds a new commit on the same branch -> back to branch_local
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'fix/sidebar-status',
        isDefaultBranch: false,
        headSha: 'ffff999900001111222233334444555566667777',
        dirtyFiles: 0,
        mergedLocally: false,
        pr: makePr({ state: 'merged', ciStatus: 'none' }),
      }),
    ).toBe('branch_local')

    // 8. Closed without merge (matching headSha)
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'fix/sidebar-status',
        isDefaultBranch: false,
        headSha: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
        dirtyFiles: 0,
        mergedLocally: false,
        pr: makePr({ state: 'closed', ciStatus: 'none' }),
      }),
    ).toBe('pr_closed')

    // 9. Closed PR with new commits (diverged headSha) steps back to branch_local instead of misleading pr_closed
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'fix/sidebar-status',
        isDefaultBranch: false,
        headSha: 'newcommit00001111222233334444555566667777',
        dirtyFiles: 0,
        mergedLocally: false,
        pr: makePr({ state: 'closed', ciStatus: 'none' }),
      }),
    ).toBe('branch_local')

    // 10. GitHub "Update branch" + Squash merge: local HEAD predates mergedAt with no unpushed commits -> stays pr_merged
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'fix/sidebar-status',
        isDefaultBranch: false,
        headSha: 'c1-before-update-branch',
        dirtyFiles: 0,
        mergedLocally: false,
        hasUpstream: true,
        ahead: 0,
        headCommittedAtMs: Date.parse('2026-12-04T14:00:00Z'),
        pr: makePr({
          state: 'merged',
          headSha: 'c2-after-update-branch',
          mergedAt: '2026-12-04T14:18:00Z',
          ciStatus: 'none',
        }),
      }),
    ).toBe('pr_merged')

    // 11. Post-merge commit newer than mergedAt -> steps back to branch_local
    expect(
      deriveLifecycleState({
        isGitRepo: true,
        branch: 'fix/sidebar-status',
        isDefaultBranch: false,
        headSha: 'c3-after-merge',
        dirtyFiles: 0,
        mergedLocally: false,
        hasUpstream: true,
        ahead: 1,
        headCommittedAtMs: Date.parse('2026-12-04T15:00:00Z'),
        pr: makePr({
          state: 'merged',
          headSha: 'c2-after-update-branch',
          mergedAt: '2026-12-04T14:18:00Z',
          ciStatus: 'none',
        }),
      }),
    ).toBe('branch_local')
  })

  it('prefers newer CLOSED over older MERGED unless localHeadSha matches the merged PR, and filters cross-fork PRs', () => {
    const targetRepo = { hostname: 'github.com', owner: 'NanmiCoder', repo: 'cc-haha', fullName: 'NanmiCoder/cc-haha' }
    const nodes = [
      {
        number: 20,
        url: 'https://github.com/NanmiCoder/cc-haha/pull/20',
        title: 'Newer closed',
        state: 'CLOSED',
        isDraft: false,
        baseRefName: 'main',
        headRefName: 'feat/reused',
        headRefOid: 'sha-20',
        closedAt: '2026-12-05T10:00:00Z',
        isCrossRepository: false,
        headRepository: { nameWithOwner: 'NanmiCoder/cc-haha' },
      },
      {
        number: 10,
        url: 'https://github.com/NanmiCoder/cc-haha/pull/10',
        title: 'Older merged',
        state: 'MERGED',
        isDraft: false,
        baseRefName: 'main',
        headRefName: 'feat/reused',
        headRefOid: 'sha-10',
        mergedAt: '2026-12-01T10:00:00Z',
        isCrossRepository: false,
        headRepository: { nameWithOwner: 'NanmiCoder/cc-haha' },
      },
    ]

    expect(
      selectPullRequestForBranch(nodes, 'feat/reused', { targetRepo, expectedHeadRepo: targetRepo })?.number,
    ).toBe(20)
    expect(
      selectPullRequestForBranch(nodes, 'feat/reused', {
        targetRepo,
        expectedHeadRepo: targetRepo,
        localHeadSha: 'sha-10',
      })?.number,
    ).toBe(10)

    // Stranger's fork PR on same branch name is rejected when inspecting main repo.
    const forkNodes = [
      {
        number: 99,
        url: 'https://github.com/NanmiCoder/cc-haha/pull/99',
        title: 'Stranger fork PR',
        state: 'OPEN',
        isDraft: false,
        baseRefName: 'main',
        headRefName: 'fix/typo',
        isCrossRepository: true,
        headRepository: { nameWithOwner: 'stranger/cc-haha' },
        headRepositoryOwner: { login: 'stranger' },
      },
    ]
    expect(
      selectPullRequestForBranch(forkNodes, 'fix/typo', {
        targetRepo,
        expectedHeadRepo: targetRepo,
      }),
    ).toBeNull()
  })
})

describe('GitPrStatusService', () => {
  it('batches multiple branches in one repo into a single GraphQL request and deduplicates workDirs', async () => {
    let clock = 1_000_000
    const gitCalls: Array<{ workDir: string; args: string[] }> = []
    const gqlCalls: Array<{ query: string; variables: Record<string, unknown> }> = []

    const runGit = async (workDir: string, args: string[]): Promise<GitCommandOutput | null> => {
      gitCalls.push({ workDir, args })
      const cmd = args.join(' ')
      if (cmd.startsWith('status --porcelain=v2')) {
        if (workDir === '/repo/wt-ci') {
          return {
            code: 0,
            stdout: '# branch.oid sha-ci\n# branch.head fix/ci-fail\n# branch.upstream origin/fix/ci-fail\n# branch.ab +0 -0\n',
          }
        }
        if (workDir === '/repo/wt-merged') {
          return {
            code: 0,
            stdout: '# branch.oid sha-merged\n# branch.head feat/done\n# branch.upstream origin/feat/done\n# branch.ab +0 -0\n',
          }
        }
        if (workDir === '/repo/wt-local') {
          return {
            code: 0,
            stdout: '# branch.oid sha-local\n# branch.head feat/wip\n1 .M N... 100644 100644 100644 a b src/x.ts\n',
          }
        }
      }
      if (cmd === 'rev-parse --git-common-dir') return { code: 0, stdout: '/repo/.git\n' }
      if (cmd === 'symbolic-ref --quiet refs/remotes/origin/HEAD') {
        return { code: 0, stdout: 'refs/remotes/origin/main\n' }
      }
      if (cmd === 'remote get-url origin') {
        return { code: 0, stdout: 'https://github.com/NanmiCoder/cc-haha.git\n' }
      }
      if (cmd === 'remote get-url upstream') return { code: 2, stdout: '' }
      if (cmd === 'rev-parse --verify --quiet refs/remotes/origin/main') {
        return { code: 0, stdout: 'sha-main\n' }
      }
      if (cmd === 'rev-list --left-right --count refs/remotes/origin/main...HEAD') {
        return { code: 0, stdout: '0\t2\n' }
      }
      if (cmd.startsWith('log --merges')) return { code: 0, stdout: '' }
      if (cmd.startsWith('cherry ')) return { code: 0, stdout: '' }
      return { code: 1, stdout: '' }
    }

    const fetchGraphQL = async (
      _hostname: string,
      _token: string,
      query: string,
      variables: Record<string, unknown>,
    ): Promise<GraphQLFetchResult> => {
      gqlCalls.push({ query, variables })
      const repoData: Record<string, { nodes: unknown[] }> = {}
      for (const [k, v] of Object.entries(variables)) {
        if (!/^b\d+$/.test(k)) continue
        if (v === 'fix/ci-fail') {
          repoData[k] = {
            nodes: [
              {
                number: 430,
                url: 'https://github.com/NanmiCoder/cc-haha/pull/430',
                title: 'fix: lan stall',
                state: 'OPEN',
                isDraft: false,
                baseRefName: 'main',
                headRefName: 'fix/ci-fail',
                headRefOid: 'sha-ci',
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'UNSTABLE',
                reviewDecision: 'APPROVED',
                commits: {
                  nodes: [
                    {
                      commit: {
                        oid: 'sha-ci',
                        statusCheckRollup: {
                          contexts: {
                            nodes: [
                              { __typename: 'CheckRun', name: 'check:desktop', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/NanmiCoder/cc-haha/runs/1' },
                              { __typename: 'CheckRun', name: 'check:server', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/NanmiCoder/cc-haha/runs/2' },
                            ],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            ],
          }
        } else if (v === 'feat/done') {
          repoData[k] = {
            nodes: [
              {
                number: 419,
                url: 'https://github.com/NanmiCoder/cc-haha/pull/419',
                title: 'feat: done',
                state: 'MERGED',
                isDraft: false,
                baseRefName: 'main',
                headRefName: 'feat/done',
                headRefOid: 'sha-merged',
                mergedAt: '2026-12-04T14:18:00Z',
              },
            ],
          }
        } else {
          repoData[k] = { nodes: [] }
        }
      }
      return { status: 200, headers: {}, body: { data: { repository: repoData } } }
    }

    const service = new GitPrStatusService({
      now: () => clock,
      findGitRootFn: () => '/repo',
      runGit,
      resolveGitHubToken: async () => 'fake-token',
      fetchGraphQL,
      isGitHubDisabled: () => false,
    })

    const result = await service.getStatusesForSessions([
      { sessionId: 's-ci-1', workDir: '/repo/wt-ci' },
      { sessionId: 's-ci-2', workDir: '/repo/wt-ci' }, // duplicate workDir
      { sessionId: 's-merged', workDir: '/repo/wt-merged' },
      { sessionId: 's-local', workDir: '/repo/wt-local' },
    ])

    // All 3 unique branches in one repo fetched in a single GraphQL batch!
    expect(gqlCalls).toHaveLength(1)
    // Duplicate workDir only probed once for status
    expect(
      gitCalls.filter((c) => c.workDir === '/repo/wt-ci' && c.args[0] === 'status'),
    ).toHaveLength(1)

    expect(result['s-ci-1']?.state).toBe('pr_ci_failed')
    expect(result['s-ci-1']?.pr?.checksSummary.failedNames).toEqual(['check:desktop'])
    expect(result['s-ci-2']?.state).toBe('pr_ci_failed')
    expect(result['s-merged']?.state).toBe('pr_merged')
    expect(result['s-merged']?.pr?.number).toBe(419)
    expect(result['s-local']?.state).toBe('branch_local')
    expect(result['s-local']?.dirtyFiles).toBe(1)
    expect(result['s-local']?.ahead).toBe(2)

    // Within PR cache TTL (10s later), even after local cache expires, GraphQL is NOT re-called.
    clock += 10_000
    await service.getStatusesForSessions([{ sessionId: 's-merged', workDir: '/repo/wt-merged' }])
    expect(gqlCalls).toHaveLength(1)
  })

  it('detects local merge via merge commit parent or git cherry without false positives on fresh behind branches', async () => {
    const runGit = async (workDir: string, args: string[]): Promise<GitCommandOutput | null> => {
      const cmd = args.join(' ')
      if (cmd.startsWith('status --porcelain=v2')) {
        if (workDir === '/repo/merged-noff') {
          return { code: 0, stdout: '# branch.oid sha-feat-1\n# branch.head feat/local-merge\n' }
        }
        if (workDir === '/repo/merged-cherry') {
          return { code: 0, stdout: '# branch.oid sha-feat-2\n# branch.head feat/rebased\n' }
        }
        if (workDir === '/repo/fresh-behind') {
          return { code: 0, stdout: '# branch.oid sha-old-main\n# branch.head feat/fresh\n' }
        }
      }
      if (cmd === 'rev-parse --git-common-dir') return { code: 0, stdout: '/repo/.git\n' }
      if (cmd === 'symbolic-ref --quiet refs/remotes/origin/HEAD') return { code: 1, stdout: '' }
      if (cmd === 'rev-parse --verify --quiet refs/heads/main') return { code: 0, stdout: 'sha-main-tip\n' }
      if (cmd === 'rev-parse --verify --quiet refs/remotes/origin/main') return { code: 1, stdout: '' }
      if (cmd === 'remote get-url origin') return { code: 1, stdout: '' }
      if (cmd === 'remote get-url upstream') return { code: 1, stdout: '' }
      if (cmd.startsWith('rev-list --left-right')) return { code: 0, stdout: '2\t0\n' }
      if (cmd.startsWith('log --merges')) {
        return { code: 0, stdout: 'sha-parent-1 sha-feat-1\n' }
      }
      if (cmd === 'cherry refs/heads/main HEAD') {
        if (workDir === '/repo/merged-cherry') {
          return { code: 0, stdout: '- sha-feat-2\n' }
        }
        // Fresh behind branch emits empty git cherry output -> must NOT be marked merged!
        return { code: 0, stdout: '' }
      }
      return { code: 1, stdout: '' }
    }

    const service = new GitPrStatusService({
      findGitRootFn: () => '/repo',
      runGit,
      isGitHubDisabled: () => true,
    })

    const res = await service.getStatusesForSessions([
      { sessionId: 'm1', workDir: '/repo/merged-noff' },
      { sessionId: 'm2', workDir: '/repo/merged-cherry' },
      { sessionId: 'fresh', workDir: '/repo/fresh-behind' },
    ])

    expect(res.m1?.state).toBe('branch_merged_local')
    expect(res.m2?.state).toBe('branch_merged_local')
    expect(res.fresh?.state).toBe('branch_local')
    expect(res.fresh?.mergedLocally).toBe(false)
  })

  it('backs off on HTTP 403 rate limit and gracefully degrades to local git state', async () => {
    let clock = 500_000
    const fetchGraphQL = mock(async (): Promise<GraphQLFetchResult> => ({
      status: 403,
      headers: { 'retry-after': '120' },
      body: { message: 'API rate limit exceeded' },
    }))

    const service = new GitPrStatusService({
      now: () => clock,
      findGitRootFn: () => '/repo',
      runGit: async (_wd, args) => {
        const cmd = args.join(' ')
        if (cmd.startsWith('status --porcelain=v2')) {
          return { code: 0, stdout: '# branch.oid sha-1\n# branch.head feat/rate-limit\n' }
        }
        if (cmd === 'rev-parse --git-common-dir') return { code: 0, stdout: '/repo/.git\n' }
        if (cmd === 'symbolic-ref --quiet refs/remotes/origin/HEAD') {
          return { code: 0, stdout: 'refs/remotes/origin/main\n' }
        }
        if (cmd === 'remote get-url origin') return { code: 0, stdout: 'git@github.com:org/repo.git\n' }
        if (cmd === 'rev-parse --verify --quiet refs/remotes/origin/main') return { code: 0, stdout: 'sha-main\n' }
        return { code: 0, stdout: '' }
      },
      resolveGitHubToken: async () => 'fake-token',
      fetchGraphQL,
      isGitHubDisabled: () => false,
    })

    const first = await service.getStatusesForSessions([{ sessionId: 's1', workDir: '/repo/wt' }])
    expect(first.s1?.state).toBe('branch_local')
    expect(fetchGraphQL).toHaveBeenCalledTimes(1)

    // 30s later (still inside 120s backoff), force refresh should NOT hammer GitHub API again.
    clock += 30_000
    const second = await service.getStatusesForSessions(
      [{ sessionId: 's1', workDir: '/repo/wt' }],
      { force: true },
    )
    expect(second.s1?.state).toBe('branch_local')
    expect(fetchGraphQL).toHaveBeenCalledTimes(1)
  })

  it('builds and parses batched GraphQL queries cleanly', () => {
    const { query, variables } = buildBatchPullRequestsQuery(['feat/a', 'fix/b'])
    expect(query).toContain('b0: pullRequests(headRefName: $b0')
    expect(query).toContain('b1: pullRequests(headRefName: $b1')
    expect(variables).toEqual({ b0: 'feat/a', b1: 'fix/b' })

    const parsed = parseBatchPullRequestsResponse(
      {
        data: {
          repository: {
            b0: { nodes: [] },
            b1: {
              nodes: [
                {
                  number: 7,
                  url: 'https://github.com/org/repo/pull/7',
                  title: 'Fix B',
                  state: 'OPEN',
                  isDraft: true,
                  baseRefName: 'main',
                  headRefName: 'fix/b',
                },
              ],
            },
          },
        },
      },
      ['feat/a', 'fix/b'],
    )
    expect(parsed.get('feat/a')).toBeNull()
    expect(parsed.get('fix/b')?.isDraft).toBe(true)
  })

  it('maps isolated desktop worktrees to business branches, isolates unmaterialized worktrees, clears stale PR on local fallback, and supports fork upstream PRs', async () => {
    const gqlTargets: Array<{ owner: unknown; repo: unknown; branch: unknown }> = []

    const runGit = async (workDir: string, args: string[]): Promise<GitCommandOutput | null> => {
      const cmd = args.join(' ')
      if (cmd.startsWith('status --porcelain=v2')) {
        if (workDir === '/repo/wt-main') {
          return { code: 0, stdout: '# branch.oid sha-main\n# branch.head worktree-desktop-main-8db9765b\n' }
        }
        if (workDir === '/repo/wt-feat') {
          return { code: 0, stdout: '# branch.oid sha-feat\n# branch.head worktree-desktop-feat-foo-12345678\n' }
        }
        if (workDir === '/repo/main-checkout') {
          return {
            code: 0,
            stdout: '# branch.oid sha-dirty-main-checkout\n# branch.head feat/unrelated\n1 .M N... 100644 100644 100644 a b src/a.ts\n',
          }
        }
        if (workDir === '/fork/wt-pr') {
          return { code: 0, stdout: '# branch.oid sha-fork\n# branch.head feat/fork-pr\n# branch.upstream origin/feat/fork-pr\n# branch.ab +0 -0\n' }
        }
        if (workDir === '/repo/wt-post-merge') {
          return {
            code: 0,
            stdout: '# branch.oid sha-post-merge\n# branch.head feat/reused-after-merge\n# branch.upstream origin/feat/reused-after-merge\n# branch.ab +1 -0\n',
          }
        }
      }
      if (cmd === 'log -1 --format=%ct HEAD') {
        if (workDir === '/repo/wt-post-merge') {
          return { code: 0, stdout: `${Math.floor(Date.parse('2026-12-05T10:00:00Z') / 1000)}\n` }
        }
        return { code: 0, stdout: `${Math.floor(Date.parse('2026-12-04T10:00:00Z') / 1000)}\n` }
      }
      if (cmd === 'rev-parse --git-common-dir') {
        return { code: 0, stdout: workDir.startsWith('/fork') ? '/fork/.git\n' : '/repo/.git\n' }
      }
      if (cmd === 'symbolic-ref --quiet refs/remotes/origin/HEAD') {
        return { code: 0, stdout: 'refs/remotes/origin/main\n' }
      }
      if (cmd === 'symbolic-ref --quiet refs/remotes/upstream/HEAD') {
        return { code: 0, stdout: 'refs/remotes/upstream/main\n' }
      }
      if (cmd === 'remote get-url origin') {
        return {
          code: 0,
          stdout: workDir.startsWith('/fork')
            ? 'git@github.com:alice/cc-haha.git\n'
            : 'https://github.com/NanmiCoder/cc-haha.git\n',
        }
      }
      if (cmd === 'remote get-url upstream') {
        return workDir.startsWith('/fork')
          ? { code: 0, stdout: 'https://github.com/NanmiCoder/cc-haha.git\n' }
          : { code: 2, stdout: '' }
      }
      if (cmd.startsWith('rev-parse --verify --quiet refs/remotes/')) {
        return { code: 0, stdout: 'sha-main\n' }
      }
      if (cmd.startsWith('rev-list --left-right --count')) {
        return workDir === '/repo/wt-main'
          ? { code: 0, stdout: '0\t0\n' }
          : { code: 0, stdout: '0\t1\n' }
      }
      if (cmd.startsWith('log --merges') || cmd.startsWith('cherry ')) return { code: 0, stdout: '' }
      if (cmd.startsWith('merge-base --is-ancestor')) return { code: 1, stdout: '' }
      return { code: 1, stdout: '' }
    }

    const fetchGraphQL = async (
      _hostname: string,
      _token: string,
      _query: string,
      variables: Record<string, unknown>,
    ): Promise<GraphQLFetchResult> => {
      const repoData: Record<string, { nodes: unknown[] }> = {}
      for (const [k, v] of Object.entries(variables)) {
        if (!/^b\d+$/.test(k)) continue
        gqlTargets.push({ owner: variables.owner, repo: variables.repo, branch: v })
        if (v === 'feat/foo') {
          repoData[k] = {
            nodes: [
              {
                number: 501,
                url: 'https://github.com/NanmiCoder/cc-haha/pull/501',
                title: 'feat: foo',
                state: 'OPEN',
                isDraft: false,
                baseRefName: 'main',
                headRefName: 'feat/foo',
                headRefOid: 'sha-feat',
                isCrossRepository: false,
                headRepository: { nameWithOwner: 'NanmiCoder/cc-haha' },
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
              },
            ],
          }
        } else if (v === 'feat/fork-pr') {
          repoData[k] = {
            nodes: [
              {
                number: 777,
                url: 'https://github.com/NanmiCoder/cc-haha/pull/777',
                title: 'Bob fork PR (should be ignored)',
                state: 'OPEN',
                isDraft: false,
                baseRefName: 'main',
                headRefName: 'feat/fork-pr',
                isCrossRepository: true,
                headRepository: { nameWithOwner: 'bob/cc-haha' },
                headRepositoryOwner: { login: 'bob' },
              },
              {
                number: 778,
                url: 'https://github.com/NanmiCoder/cc-haha/pull/778',
                title: 'Alice fork PR',
                state: 'OPEN',
                isDraft: false,
                baseRefName: 'main',
                headRefName: 'feat/fork-pr',
                headRefOid: 'sha-fork',
                isCrossRepository: true,
                headRepository: { nameWithOwner: 'alice/cc-haha' },
                headRepositoryOwner: { login: 'alice' },
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
              },
            ],
          }
        } else if (v === 'feat/reused-after-merge') {
          repoData[k] = {
            nodes: [
              {
                number: 419,
                url: 'https://github.com/NanmiCoder/cc-haha/pull/419',
                title: 'Old merged PR',
                state: 'MERGED',
                isDraft: false,
                baseRefName: 'main',
                headRefName: 'feat/reused-after-merge',
                headRefOid: 'sha-old-merged',
                mergedAt: '2026-12-04T14:00:00Z',
                isCrossRepository: false,
                headRepository: { nameWithOwner: 'NanmiCoder/cc-haha' },
              },
            ],
          }
        } else {
          repoData[k] = { nodes: [] }
        }
      }
      return { status: 200, headers: {}, body: { data: { repository: repoData } } }
    }

    const service = new GitPrStatusService({
      findGitRootFn: (dir) => (dir.startsWith('/fork') ? '/fork' : '/repo'),
      runGit,
      resolveGitHubToken: async () => 'fake-token',
      fetchGraphQL,
      isGitHubDisabled: () => false,
    })

    const res = await service.getStatusesForSessions([
      {
        sessionId: 'wt-main-clean',
        workDir: '/repo/wt-main',
        businessBranch: 'main',
        worktreeBranch: 'worktree-desktop-main-8db9765b',
      },
      {
        sessionId: 'wt-feat-pr',
        workDir: '/repo/wt-feat',
        businessBranch: 'feat/foo',
        worktreeBranch: 'worktree-desktop-feat-foo-12345678',
      },
      {
        sessionId: 'wt-planned-main',
        workDir: '/repo/main-checkout',
        businessBranch: 'main',
        isPlannedUnmaterializedWorktree: true,
      },
      {
        sessionId: 'fork-session',
        workDir: '/fork/wt-pr',
      },
      {
        sessionId: 'post-merge-local',
        workDir: '/repo/wt-post-merge',
      },
    ])

    // Clean worktree-desktop-main-* stays silent & never queried on GraphQL.
    expect(res['wt-main-clean']?.state).toBe('default_clean')
    expect(res['wt-main-clean']?.branch).toBe('main')
    expect(gqlTargets.some((t) => String(t.branch).startsWith('worktree-desktop-'))).toBe(false)

    // Feature worktree maps to business branch feat/foo and finds PR #501.
    expect(res['wt-feat-pr']?.branch).toBe('feat/foo')
    expect(res['wt-feat-pr']?.state).toBe('pr_open_ready')
    expect(res['wt-feat-pr']?.pr?.number).toBe(501)

    // Unmaterialized worktree does NOT inherit main-checkout's dirty feat/unrelated branch.
    expect(res['wt-planned-main']?.state).toBe('default_clean')
    expect(res['wt-planned-main']?.branch).toBe('main')
    expect(res['wt-planned-main']?.dirtyFiles).toBe(0)

    // Fork workflow queries upstream NanmiCoder/cc-haha and picks Alice's PR #778 (ignoring Bob's #777).
    expect(gqlTargets.some((t) => t.owner === 'NanmiCoder' && t.repo === 'cc-haha' && t.branch === 'feat/fork-pr')).toBe(true)
    expect(gqlTargets.some((t) => t.owner === 'alice')).toBe(false)
    expect(res['fork-session']?.pr?.number).toBe(778)

    // Post-merge local work steps back to branch_local AND clears stale status.pr so popover won't contradict.
    expect(res['post-merge-local']?.state).toBe('branch_local')
    expect(res['post-merge-local']?.pr).toBeNull()
  })
})
