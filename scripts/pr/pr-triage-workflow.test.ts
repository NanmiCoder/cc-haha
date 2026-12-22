import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const WORKFLOW_PATH = '.github/workflows/pr-triage.yml'
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

type MockPull = {
  number: number
  state: 'open' | 'closed'
  labels: Array<{ name: string }>
  base: { ref: string }
  head: { sha: string; repo?: { full_name?: string } | null }
  user?: { login?: string }
}

type MockComment = { id: number; body: string }

function parseWorkflow() {
  const raw = readFileSync(WORKFLOW_PATH, 'utf8')
  const parsed = Bun.YAML.parse(raw) as {
    on: {
      workflow_run?: { workflows: string[]; types: string[] }
      workflow_dispatch?: { inputs?: Record<string, { required?: boolean; type?: string }> }
    }
    permissions: Record<string, string>
    concurrency: { group: string; 'cancel-in-progress': boolean }
    jobs: {
      triage: {
        if?: string
        steps: Array<{ uses?: string; with?: { script?: string } }>
      }
    }
  }
  const script = parsed.jobs.triage.steps[0]?.with?.script
  if (typeof script !== 'string' || !script.trim()) {
    throw new Error('Expected actions/github-script script in pr-triage.yml')
  }
  return { raw, parsed, script }
}

function createHarness(options: {
  pulls?: MockPull[]
  filesByPr?: Record<number, string[]>
  commentsByPr?: Record<number, MockComment[]>
  codeOwners?: string
} = {}) {
  const pulls = new Map((options.pulls || []).map((pr) => [pr.number, structuredClone(pr)]))
  const filesByPr = options.filesByPr || {}
  const commentsByPr = new Map(
    Object.entries(options.commentsByPr || {}).map(([num, list]) => [Number(num), structuredClone(list)])
  )
  const calls = {
    createLabel: [] as string[],
    addLabels: [] as Array<{ issue_number: number; labels: string[] }>,
    removeLabel: [] as Array<{ issue_number: number; name: string }>,
    createComment: [] as Array<{ issue_number: number; body: string }>,
    updateComment: [] as Array<{ comment_id: number; body: string }>,
    getContent: [] as Array<{ path: string; ref: string }>,
    pullsList: 0,
    pullsGet: [] as number[],
  }
  const logs: string[] = []
  const warnings: string[] = []
  let nextCommentId = 1000

  const github = {
    paginate: async <T>(fn: (params: Record<string, unknown>) => Promise<{ data: T[] }>, params: Record<string, unknown>) => {
      const response = await fn(params)
      return response.data
    },
    rest: {
      pulls: {
        list: async () => {
          calls.pullsList += 1
          return { data: [...pulls.values()].filter((pr) => pr.state === 'open').map((pr) => structuredClone(pr)) }
        },
        get: async ({ pull_number }: { pull_number: number }) => {
          calls.pullsGet.push(pull_number)
          const pr = pulls.get(pull_number)
          if (!pr) throw Object.assign(new Error(`PR #${pull_number} not found`), { status: 404 })
          return { data: structuredClone(pr) }
        },
        listFiles: async ({ pull_number }: { pull_number: number }) => ({
          data: (filesByPr[pull_number] || []).map((filename) => ({ filename })),
        }),
      },
      repos: {
        getContent: async ({ path, ref }: { path: string; ref: string }) => {
          calls.getContent.push({ path, ref })
          return {
            data: {
              content: Buffer.from(options.codeOwners || '', 'utf8').toString('base64'),
            },
          }
        },
      },
      issues: {
        createLabel: async ({ name }: { name: string }) => {
          calls.createLabel.push(name)
          throw Object.assign(new Error('already exists'), { status: 422 })
        },
        addLabels: async ({ issue_number, labels }: { issue_number: number; labels: string[] }) => {
          calls.addLabels.push({ issue_number, labels })
          const pr = pulls.get(issue_number)
          if (pr) {
            const existing = new Set(pr.labels.map((label) => label.name))
            for (const label of labels) {
              if (!existing.has(label)) pr.labels.push({ name: label })
            }
          }
        },
        removeLabel: async ({ issue_number, name }: { issue_number: number; name: string }) => {
          calls.removeLabel.push({ issue_number, name })
          const pr = pulls.get(issue_number)
          if (pr) {
            pr.labels = pr.labels.filter((label) => label.name !== name)
          }
        },
        listComments: async ({ issue_number }: { issue_number: number }) => ({
          data: structuredClone(commentsByPr.get(issue_number) || []),
        }),
        createComment: async ({ issue_number, body }: { issue_number: number; body: string }) => {
          calls.createComment.push({ issue_number, body })
          const list = commentsByPr.get(issue_number) || []
          list.push({ id: nextCommentId++, body })
          commentsByPr.set(issue_number, list)
        },
        updateComment: async ({ comment_id, body }: { comment_id: number; body: string }) => {
          calls.updateComment.push({ comment_id, body })
          for (const list of commentsByPr.values()) {
            const comment = list.find((item) => item.id === comment_id)
            if (comment) comment.body = body
          }
        },
      },
    },
  }

  const core = {
    info: (message: string) => logs.push(message),
    warning: (message: string) => warnings.push(message),
  }

  async function run(eventName: string, payload: Record<string, unknown>) {
    const { script } = parseWorkflow()
    const fn = new AsyncFunction('github', 'context', 'core', script)
    await fn(github, { eventName, payload, repo: { owner: 'NanmiCoder', repo: 'cc-haha' } }, core)
  }

  return { pulls, commentsByPr, calls, logs, warnings, run }
}

describe('PR triage workflow comment', () => {
  test('keeps AI review out of the deterministic quality contract', () => {
    const workflow = readFileSync(WORKFLOW_PATH, 'utf8')

    expect(workflow).toContain('Hard merge gates come from the deterministic GitHub Actions contract lanes above.')
    expect(workflow).not.toContain('@dosubot')
  })

  test('runs via workflow_run and workflow_dispatch without pull_request_target or untrusted code execution', () => {
    const { raw, parsed, script } = parseWorkflow()

    expect(raw).not.toContain('pull_request_target')
    expect(raw).not.toContain('actions/checkout')
    expect(raw).not.toContain('bun install')
    expect(raw).not.toContain('pull_request.head.sha')
    expect(raw).not.toContain('--allow-live')
    expect(raw).not.toContain('secrets.')

    expect(parsed.on.workflow_run).toEqual({
      workflows: ['PR Quality'],
      types: ['requested', 'completed'],
    })
    expect(parsed.on.workflow_dispatch?.inputs?.pr_number?.required).toBe(false)
    expect(parsed.permissions).toEqual({
      contents: 'read',
      issues: 'write',
      'pull-requests': 'write',
    })
    expect(parsed.concurrency).toEqual({
      group: 'pr-triage-${{ github.event.workflow_run.head_sha || github.event.inputs.pr_number || github.run_id }}',
      'cancel-in-progress': true,
    })
    expect(parsed.jobs.triage.if).toBe("github.event_name == 'workflow_dispatch' || github.event.workflow_run.event == 'pull_request'")
    // Confirms the embedded script compiles cleanly as an async function body.
    expect(() => new AsyncFunction('github', 'context', 'core', script)).not.toThrow()
  })

  test('exempts CODEOWNER-authored CLI core changes using base-branch CODEOWNERS', () => {
    const workflow = readFileSync(WORKFLOW_PATH, 'utf8')

    expect(workflow).toContain("path: '.github/CODEOWNERS', ref: pr.base.ref")
    expect(workflow).toContain("const cliCoreApproved = currentLabels.has('allow-cli-core-change') || authorIsCodeOwner")
    expect(workflow).toContain('if (cliCoreFiles.length > 0 && !cliCoreApproved) {')
  })

  test('surfaces missing-test and coverage-baseline policy branches', () => {
    const workflow = readFileSync(WORKFLOW_PATH, 'utf8')

    expect(workflow).toContain("'allow-missing-tests': 'c2e0c6'")
    expect(workflow).toContain("'allow-coverage-baseline-change': 'c2e0c6'")
    expect(workflow).toContain('See `PR Quality / scope-plan`; it is the single source of truth for selected jobs.')
    expect(workflow).not.toContain('requiredChecks.push(')
    expect(workflow).toContain('Coverage baseline policy')
    expect(workflow).toContain('coveragePolicyFiles')
    expect(workflow).toContain('Root runtime product files changed without a matching root runtime test file in the PR.')
    expect(workflow).toContain('BLOCKING unless \\`allow-missing-tests\\` is applied')
  })

  test('skips workflow_run events that are not pull_request (such as push to main)', async () => {
    const harness = createHarness()

    await harness.run('workflow_run', {
      workflow_run: { event: 'push', head_sha: 'abc123', pull_requests: [] },
    })

    expect(harness.logs).toEqual(['Skipping workflow_run with event=push'])
    expect(harness.calls.pullsList).toBe(0)
    expect(harness.calls.pullsGet).toEqual([])
    expect(harness.calls.createLabel).toEqual([])
    expect(harness.calls.addLabels).toEqual([])
    expect(harness.calls.createComment).toEqual([])
  })

  test('resolves fork PRs by head_sha and head_repository when pull_requests is empty', async () => {
    const harness = createHarness({
      pulls: [
        {
          number: 42,
          state: 'open',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'deadbeef', repo: { full_name: 'fork-user/cc-haha' } },
          user: { login: 'fork-user' },
        },
        {
          number: 43,
          state: 'open',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'deadbeef', repo: { full_name: 'other-fork/cc-haha' } },
          user: { login: 'other-fork' },
        },
      ],
      filesByPr: {
        42: ['desktop/src/App.tsx', 'desktop/src/App.test.tsx'],
      },
    })

    await harness.run('workflow_run', {
      workflow_run: {
        event: 'pull_request',
        head_sha: 'deadbeef',
        head_repository: { full_name: 'fork-user/cc-haha' },
        pull_requests: [],
      },
    })

    expect(harness.calls.pullsList).toBe(1)
    expect(harness.calls.pullsGet).toEqual([42])
    expect(harness.calls.addLabels).toEqual([
      { issue_number: 42, labels: ['area:desktop'] },
    ])
    expect(harness.calls.createComment).toHaveLength(1)
    expect(harness.calls.createComment[0]?.issue_number).toBe(42)
    expect(harness.calls.createComment[0]?.body).toContain('**Changed areas:** area:desktop')
  })

  test('is idempotent on repeated workflow_run calls to prevent PR Quality label loops', async () => {
    const harness = createHarness({
      pulls: [
        {
          number: 7,
          state: 'open',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'sha-7', repo: { full_name: 'NanmiCoder/cc-haha' } },
          user: { login: 'contributor' },
        },
      ],
      filesByPr: {
        7: ['desktop/src/App.tsx', 'desktop/src/App.test.tsx'],
      },
    })

    const payload = {
      workflow_run: {
        event: 'pull_request',
        head_sha: 'sha-7',
        head_repository: { full_name: 'NanmiCoder/cc-haha' },
        pull_requests: [{ number: 7 }],
      },
    }

    await harness.run('workflow_run', payload)
    expect(harness.calls.addLabels).toHaveLength(1)
    expect(harness.calls.createComment).toHaveLength(1)

    harness.calls.addLabels.length = 0
    harness.calls.removeLabel.length = 0
    harness.calls.createComment.length = 0
    harness.calls.updateComment.length = 0

    await harness.run('workflow_run', payload)
    expect(harness.calls.addLabels).toEqual([])
    expect(harness.calls.removeLabel).toEqual([])
    expect(harness.calls.createComment).toEqual([])
    expect(harness.calls.updateComment).toEqual([])
    expect(harness.logs).toContain('PR #7: triage summary already up to date')
  })

  test('uses base-branch CODEOWNERS and removes stale needs-maintainer-approval when override label is added', async () => {
    const harness = createHarness({
      codeOwners: '* @maintainer-user\n',
      pulls: [
        {
          number: 11,
          state: 'open',
          labels: [{ name: 'area:cli-core' }, { name: 'needs-maintainer-approval' }, { name: 'allow-cli-core-change' }],
          base: { ref: 'release/1.0' },
          head: { sha: 'sha-11', repo: { full_name: 'fork/cc-haha' } },
          user: { login: 'contributor' },
        },
        {
          number: 12,
          state: 'open',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'sha-12', repo: { full_name: 'NanmiCoder/cc-haha' } },
          user: { login: 'maintainer-user' },
        },
      ],
      filesByPr: {
        11: ['src/tools/DemoTool.ts', 'src/tools/DemoTool.test.ts'],
        12: ['src/tools/DemoTool.ts', 'src/tools/DemoTool.test.ts'],
      },
    })

    await harness.run('workflow_dispatch', { inputs: { pr_number: '11' } })
    expect(harness.calls.getContent).toContainEqual({ path: '.github/CODEOWNERS', ref: 'release/1.0' })
    expect(harness.calls.addLabels).toEqual([])
    expect(harness.calls.removeLabel).toEqual([{ issue_number: 11, name: 'needs-maintainer-approval' }])
    expect(harness.calls.createComment[0]?.body).toContain('No CLI-core policy block detected.')

    await harness.run('workflow_dispatch', { inputs: { pr_number: '12' } })
    expect(harness.calls.addLabels).toEqual([{ issue_number: 12, labels: ['area:cli-core'] }])
    expect(harness.calls.createComment[1]?.body).toContain('CLI-core change authored by a CODEOWNER; no override label needed.')
  })

  test('skips closed PRs and handles missing matches cleanly', async () => {
    const harness = createHarness({
      pulls: [
        {
          number: 99,
          state: 'closed',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'sha-99', repo: { full_name: 'NanmiCoder/cc-haha' } },
          user: { login: 'contributor' },
        },
      ],
    })

    await harness.run('workflow_run', {
      workflow_run: {
        event: 'pull_request',
        head_sha: 'sha-99',
        pull_requests: [{ number: 99 }],
      },
    })
    await harness.run('workflow_run', {
      workflow_run: {
        event: 'pull_request',
        head_sha: 'no-match-sha',
        pull_requests: [],
      },
    })

    expect(harness.logs).toContain('Skipping PR #99 because state=closed')
    expect(harness.logs).toContain('No open PR found matching workflow_run head_sha=no-match-sha')
    expect(harness.calls.addLabels).toEqual([])
    expect(harness.calls.createComment).toEqual([])
  })

  test('workflow_dispatch without pr_number triages all open PRs and ensures managed labels once', async () => {
    const harness = createHarness({
      pulls: [
        {
          number: 20,
          state: 'open',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'sha-20', repo: { full_name: 'NanmiCoder/cc-haha' } },
          user: { login: 'user-a' },
        },
        {
          number: 21,
          state: 'open',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'sha-21', repo: { full_name: 'NanmiCoder/cc-haha' } },
          user: { login: 'user-b' },
        },
      ],
      filesByPr: {
        20: ['docs/guide.md'],
        21: ['adapters/slack.ts', 'adapters/slack.test.ts'],
      },
    })

    await harness.run('workflow_dispatch', { inputs: { pr_number: '' } })

    expect(harness.calls.pullsList).toBe(1)
    expect(harness.calls.pullsGet).toEqual([20, 21])
    expect(harness.calls.createLabel).toHaveLength(10)
    expect(harness.calls.addLabels).toEqual([
      { issue_number: 20, labels: ['area:docs'] },
      { issue_number: 21, labels: ['area:adapters'] },
    ])
    expect(harness.calls.createComment).toHaveLength(2)
  })

  test('workflow_dispatch rejects invalid pr_number input', async () => {
    const harness = createHarness()

    await expect(
      harness.run('workflow_dispatch', { inputs: { pr_number: '12abc' } })
    ).rejects.toThrow('Invalid pr_number input: 12abc')
    await expect(
      harness.run('workflow_dispatch', { inputs: { pr_number: '0' } })
    ).rejects.toThrow('Invalid pr_number input: 0')
  })

  test('triages multiple open PRs sharing the same head_sha', async () => {
    const harness = createHarness({
      pulls: [
        {
          number: 30,
          state: 'open',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'shared-sha', repo: { full_name: 'fork/cc-haha' } },
          user: { login: 'fork' },
        },
        {
          number: 31,
          state: 'open',
          labels: [],
          base: { ref: 'main' },
          head: { sha: 'shared-sha', repo: { full_name: 'fork/cc-haha' } },
          user: { login: 'fork' },
        },
      ],
      filesByPr: {
        30: ['docs/a.md'],
        31: ['docs/b.md'],
      },
    })

    await harness.run('workflow_run', {
      workflow_run: {
        event: 'pull_request',
        head_sha: 'shared-sha',
        head_repository: { full_name: 'fork/cc-haha' },
        pull_requests: [],
      },
    })

    expect(harness.logs).toContain('Multiple open PRs (#30, #31) match head_sha=shared-sha; triaging each.')
    expect(harness.calls.pullsGet).toEqual([30, 31])
    expect(harness.calls.createComment).toHaveLength(2)
  })
})
