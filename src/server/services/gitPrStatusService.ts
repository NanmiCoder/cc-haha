import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { findGitRoot, gitExe } from '../../utils/git.js'
import { getProcessEnvWithTerminalShellEnvironment } from '../../utils/terminalShellEnvironment.js'

export type GitPrLifecycleState =
  | 'default_clean'
  | 'branch_local'
  | 'branch_merged_local'
  | 'pr_draft'
  | 'pr_open_pending'
  | 'pr_ci_failed'
  | 'pr_open_conflict'
  | 'pr_open_ready'
  | 'pr_merged'
  | 'pr_closed'

export type GitPrCiStatus = 'failing' | 'pending' | 'passing' | 'none'

export type GitPrCheckStatus =
  | 'passing'
  | 'failing'
  | 'pending'
  | 'skipped'
  | 'neutral'
  | 'unknown'

export type GitPrCheckItem = {
  name: string
  status: GitPrCheckStatus
  detailsUrl: string | null
  workflow: string | null
}

export type GitPrChecksSummary = {
  total: number
  passed: number
  failed: number
  pending: number
  failedNames: string[]
}

export type GitPrPullRequestInfo = {
  number: number
  url: string
  title: string
  state: 'open' | 'merged' | 'closed'
  isDraft: boolean
  baseBranch: string
  headBranch: string
  headSha: string | null
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN' | null
  mergeStateStatus: string | null
  reviewDecision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null
  canMerge: boolean
  ciStatus: GitPrCiStatus
  checks: GitPrCheckItem[]
  checksSummary: GitPrChecksSummary
  mergedAt: string | null
}

export type SessionGitPrStatus = {
  sessionId: string
  workDir: string
  isGitRepo: boolean
  branch: string | null
  defaultBranch: string | null
  isDefaultBranch: boolean
  isDetachedHead: boolean
  headSha: string | null
  dirtyFiles: number
  ahead: number
  behind: number
  mergedLocally: boolean
  repoFullName: string | null
  state: GitPrLifecycleState
  pr: GitPrPullRequestInfo | null
  updatedAt: number
  ghAvailable: boolean
}

export type GitHubRepoRef = {
  hostname: string
  owner: string
  repo: string
  fullName: string
}

export type ParsedPorcelainV2Status = {
  headSha: string | null
  branch: string | null
  isDetachedHead: boolean
  upstream: string | null
  ahead: number
  behind: number
  dirtyFiles: number
}

export type GitCommandOutput = {
  code: number
  stdout: string
}

export type GraphQLFetchResult = {
  status: number
  headers: Record<string, string>
  body: unknown
}

export type SessionGitPrEntry = {
  sessionId: string
  workDir: string
  /** Visible business branch from Desktop/CLI worktree launch metadata, when applicable. */
  businessBranch?: string | null
  /** Physical ephemeral worktree branch name (`worktree-desktop-*`) when materialized. */
  worktreeBranch?: string | null
  /** True when the session has a planned isolated worktree that has not materialized yet. */
  isPlannedUnmaterializedWorktree?: boolean
}

export type GitPrStatusServiceDeps = {
  now?: () => number
  findGitRootFn?: (dir: string) => string | null
  runGit?: (workDir: string, args: string[]) => Promise<GitCommandOutput | null>
  resolveGitHubToken?: (hostname: string) => Promise<string | null>
  fetchGraphQL?: (
    hostname: string,
    token: string,
    query: string,
    variables: Record<string, unknown>,
  ) => Promise<GraphQLFetchResult>
  isGitHubDisabled?: () => boolean
}

type LocalWorkDirSnapshot = {
  workDir: string
  isGitRepo: boolean
  gitCommonDir: string | null
  branch: string | null
  defaultBranch: string | null
  isDefaultBranch: boolean
  isDetachedHead: boolean
  headSha: string | null
  headCommittedAtMs: number | null
  hasUpstream: boolean
  dirtyFiles: number
  ahead: number
  behind: number
  mergedLocally: boolean
  originRepo: GitHubRepoRef | null
  upstreamRepo: GitHubRepoRef | null
  prTargetRepo: GitHubRepoRef | null
  expectedHeadRepo: GitHubRepoRef | null
  fetchedAt: number
}

type RepoMetadataCacheEntry = {
  defaultBranch: string | null
  originRepo: GitHubRepoRef | null
  upstreamRepo: GitHubRepoRef | null
  prTargetRepo: GitHubRepoRef | null
  expectedHeadRepo: GitHubRepoRef | null
  expiresAt: number
}

type PrCacheEntry = {
  pr: GitPrPullRequestInfo | null
  expiresAt: number
  headShaAtFetch: string | null
}

type TokenCacheEntry = {
  token: string | null
  expiresAt: number
}

type RawGraphQLPullRequestNode = {
  number?: number
  url?: string
  title?: string
  state?: string
  isDraft?: boolean
  baseRefName?: string
  headRefName?: string
  headRefOid?: string | null
  mergedAt?: string | null
  closedAt?: string | null
  updatedAt?: string | null
  isCrossRepository?: boolean | null
  headRepository?: { nameWithOwner?: string | null } | null
  headRepositoryOwner?: { login?: string | null } | null
  mergeable?: string | null
  mergeStateStatus?: string | null
  reviewDecision?: string | null
  commits?: {
    nodes?: Array<{
      commit?: {
        oid?: string
        statusCheckRollup?: {
          state?: string | null
          contexts?: {
            totalCount?: number | null
            nodes?: Array<{
              __typename?: string
              name?: string
              status?: string | null
              conclusion?: string | null
              detailsUrl?: string | null
              checkSuite?: {
                workflowRun?: {
                  workflow?: { name?: string | null } | null
                } | null
              } | null
              context?: string
              state?: string | null
              targetUrl?: string | null
            } | null>
          } | null
        } | null
      } | null
    } | null>
  } | null
}

const DEFAULT_GIT_TIMEOUT_MS = 4_000
const DEFAULT_GH_TIMEOUT_MS = 4_000
const DEFAULT_GRAPHQL_TIMEOUT_MS = 8_000
const MAX_CONCURRENT_LOCAL_PROBES = 6
const MAX_BRANCHES_PER_GRAPHQL_BATCH = 20
const LOCAL_CACHE_TTL_MS = 4_000
const REPO_META_CACHE_TTL_MS = 60_000
const TOKEN_SUCCESS_TTL_MS = 5 * 60_000
const TOKEN_MISSING_TTL_MS = 2 * 60_000
const PR_PENDING_TTL_MS = 15_000
const PR_OPEN_TTL_MS = 45_000
const PR_NONE_TTL_MS = 45_000
const PR_CLOSED_TTL_MS = 180_000
const PR_MERGED_TTL_MS = 300_000
const MIN_RATE_LIMIT_BACKOFF_MS = 60_000
const MAX_RATE_LIMIT_BACKOFF_MS = 10 * 60_000

const READY_MERGE_STATES = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE'])

const FAILING_CHECK_CONCLUSIONS = new Set([
  'ACTION_REQUIRED',
  'CANCELLED',
  'FAILURE',
  'STARTUP_FAILURE',
  'TIMED_OUT',
])

const FAILING_STATUS_STATES = new Set(['ERROR', 'FAILURE'])
const PENDING_STATUS_STATES = new Set(['EXPECTED', 'PENDING'])

export function parsePorcelainV2Status(stdout: string): ParsedPorcelainV2Status {
  let headSha: string | null = null
  let branch: string | null = null
  let isDetachedHead = false
  let upstream: string | null = null
  let ahead = 0
  let behind = 0
  let dirtyFiles = 0

  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.replace(/\r$/, '')
    if (!line) continue

    if (line.startsWith('# branch.oid ')) {
      const value = line.slice('# branch.oid '.length).trim()
      if (value && value !== '(initial)') {
        headSha = value
      }
      continue
    }

    if (line.startsWith('# branch.head ')) {
      const value = line.slice('# branch.head '.length).trim()
      if (value === '(detached)') {
        isDetachedHead = true
        branch = null
      } else if (value) {
        branch = value
      }
      continue
    }

    if (line.startsWith('# branch.upstream ')) {
      const value = line.slice('# branch.upstream '.length).trim()
      upstream = value || null
      continue
    }

    if (line.startsWith('# branch.ab ')) {
      const match = line.match(/^# branch\.ab \+(\d+) -(\d+)/)
      if (match) {
        ahead = Number(match[1]) || 0
        behind = Number(match[2]) || 0
      }
      continue
    }

    if (line.startsWith('# ')) continue

    // Porcelain v2 changed/untracked lines begin with 1, 2, u, or ? followed by space.
    if (/^[12u?] /.test(line)) {
      dirtyFiles += 1
    }
  }

  return {
    headSha,
    branch,
    isDetachedHead,
    upstream,
    ahead,
    behind,
    dirtyFiles,
  }
}

const ALLOWED_REMOTE_PROTOCOLS = new Set(['https:', 'http:', 'ssh:', 'git:'])
const STRICT_DNS_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/
const IPV4_LITERAL_RE = /^\d+(?:\.\d+)+$/
const DESKTOP_WORKTREE_BRANCH_PREFIX = 'worktree-desktop-'

export function isValidGitHubHostname(hostname: string | null | undefined): boolean {
  if (!hostname) return false
  const normalized = hostname.trim().toLowerCase()
  if (!normalized || normalized.length > 253) return false
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) return false
  if (IPV4_LITERAL_RE.test(normalized)) return false
  if (!STRICT_DNS_HOSTNAME_RE.test(normalized)) return false
  return (
    normalized === 'github.com' ||
    normalized.endsWith('.ghe.com') ||
    normalized.includes('github')
  )
}

export function sanitizeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

export function parseGitHubRemoteUrl(remoteUrl: string | null | undefined): GitHubRepoRef | null {
  if (!remoteUrl) return null
  const trimmed = remoteUrl.trim().replace(/\/+$/, '')
  if (!trimmed) return null

  let hostname: string | null = null
  let repoPath: string | null = null

  if (trimmed.includes('://')) {
    try {
      const parsed = new URL(trimmed)
      if (!ALLOWED_REMOTE_PROTOCOLS.has(parsed.protocol)) return null
      hostname = parsed.hostname.toLowerCase()
      repoPath = parsed.pathname.replace(/^\/+/, '')
    } catch {
      return null
    }
  } else {
    // SCP-like SSH syntax: git@github.com:owner/repo.git
    const scpMatch = trimmed.match(/^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):(.+)$/)
    if (!scpMatch) return null
    hostname = scpMatch[1]!.toLowerCase()
    repoPath = scpMatch[2]!.replace(/^\/+/, '')
  }

  if (!hostname || !repoPath) return null
  if (!isValidGitHubHostname(hostname)) {
    return null
  }

  const cleanedPath = repoPath.replace(/\.git$/i, '').replace(/\/+$/, '')
  const segments = cleanedPath.split('/').filter(Boolean)
  if (segments.length < 2) return null

  const owner = segments[0]!
  const repo = segments[1]!
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(repo)) {
    return null
  }

  return {
    hostname,
    owner,
    repo,
    fullName: `${owner}/${repo}`,
  }
}

export function parseGhHostsYmlHostnames(content: string): Set<string> {
  const hosts = new Set<string>()
  for (const rawLine of content.split(/\r?\n/)) {
    if (!rawLine || /^\s/.test(rawLine) || rawLine.startsWith('#')) continue
    const match = rawLine.match(/^["']?([A-Za-z0-9.-]+)["']?\s*:/)
    if (!match) continue
    const host = match[1]!.toLowerCase()
    if (isValidGitHubHostname(host)) {
      hosts.add(host)
    }
  }
  return hosts
}

export function resolveTrustedGitHubEnterpriseHosts(env: Record<string, string>): {
  trustedHosts: Set<string>
  ghHost: string | null
} {
  const trustedHosts = new Set<string>()
  const rawGhHost = env.GH_HOST?.trim().toLowerCase() || null
  const ghHost = rawGhHost && isValidGitHubHostname(rawGhHost) ? rawGhHost : null
  if (ghHost && ghHost !== 'github.com') {
    trustedHosts.add(ghHost)
  }

  const explicitHosts = env.CC_HAHA_GITHUB_HOSTS?.split(',') ?? []
  for (const item of explicitHosts) {
    const candidate = item.trim().toLowerCase()
    if (candidate && candidate !== 'github.com' && isValidGitHubHostname(candidate)) {
      trustedHosts.add(candidate)
    }
  }

  const configDirs: string[] = []
  if (env.GH_CONFIG_DIR?.trim()) {
    configDirs.push(env.GH_CONFIG_DIR.trim())
  } else {
    if (env.XDG_CONFIG_HOME?.trim()) {
      configDirs.push(path.join(env.XDG_CONFIG_HOME.trim(), 'gh'))
    }
    const homeDir = env.HOME?.trim() || env.USERPROFILE?.trim() || os.homedir()
    if (homeDir) {
      configDirs.push(path.join(homeDir, '.config', 'gh'))
      if (process.platform === 'win32' && env.APPDATA?.trim()) {
        configDirs.push(path.join(env.APPDATA.trim(), 'GitHub CLI'))
      }
    }
  }

  for (const dir of configDirs) {
    try {
      const hostsPath = path.join(dir, 'hosts.yml')
      const content = fs.readFileSync(hostsPath, 'utf8')
      for (const host of parseGhHostsYmlHostnames(content)) {
        if (host !== 'github.com') trustedHosts.add(host)
      }
      break
    } catch {
      // Missing or unreadable hosts.yml; continue checking fallbacks.
    }
  }

  return { trustedHosts, ghHost }
}

export function resolveGhExecutable(env: Record<string, string>): string | null {
  const pathValue = env.PATH || env.Path || ''
  if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
    const found = Bun.which('gh', pathValue ? { PATH: pathValue } : undefined)
    if (found) return found
  }
  const fallbackCandidates =
    process.platform === 'darwin'
      ? ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh']
      : process.platform === 'linux'
        ? ['/usr/local/bin/gh', '/usr/bin/gh']
        : []
  for (const candidate of fallbackCandidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // Not present or not executable.
    }
  }
  return null
}

export function reduceCiStatus(
  nodes: NonNullable<
    NonNullable<
      NonNullable<
        NonNullable<
          NonNullable<RawGraphQLPullRequestNode['commits']>['nodes']
        >[number]
      >['commit']
    >['statusCheckRollup']
  >['contexts'] extends infer C
    ? C extends { nodes?: infer N }
      ? N
      : never
    : never,
  rollupState?: string | null,
): { ciStatus: GitPrCiStatus; checks: GitPrCheckItem[]; checksSummary: GitPrChecksSummary } {
  const checks: GitPrCheckItem[] = []
  const seenNames = new Map<string, number>()

  for (const node of nodes ?? []) {
    if (!node) continue
    let item: GitPrCheckItem | null = null

    if (node.__typename === 'StatusContext') {
      const name = node.context?.trim()
      if (!name) continue
      const upper = node.state?.toUpperCase() ?? ''
      let status: GitPrCheckStatus = 'unknown'
      if (FAILING_STATUS_STATES.has(upper)) status = 'failing'
      else if (PENDING_STATUS_STATES.has(upper)) status = 'pending'
      else if (upper === 'SUCCESS') status = 'passing'
      item = {
        name,
        status,
        detailsUrl: sanitizeHttpUrl(node.targetUrl),
        workflow: null,
      }
    } else if (node.name?.trim()) {
      const name = node.name.trim()
      const runStatus = node.status?.toUpperCase() ?? ''
      const conclusion = node.conclusion?.toUpperCase() ?? ''
      let status: GitPrCheckStatus = 'unknown'

      if (runStatus && runStatus !== 'COMPLETED') {
        status = 'pending'
      } else if (FAILING_CHECK_CONCLUSIONS.has(conclusion)) {
        status = 'failing'
      } else if (conclusion === 'SUCCESS') {
        status = 'passing'
      } else if (conclusion === 'NEUTRAL') {
        status = 'neutral'
      } else if (conclusion === 'SKIPPED') {
        status = 'skipped'
      } else if (!runStatus && !conclusion) {
        status = 'pending'
      }

      item = {
        name,
        status,
        detailsUrl: sanitizeHttpUrl(node.detailsUrl),
        workflow: node.checkSuite?.workflowRun?.workflow?.name ?? null,
      }
    }

    if (!item) continue
    // Keep the latest check node when workflows rerun with identical check names.
    const prevIdx = seenNames.get(item.name)
    if (prevIdx !== undefined) {
      checks[prevIdx] = item
    } else {
      seenNames.set(item.name, checks.length)
      checks.push(item)
    }
  }

  let passed = 0
  let failed = 0
  let pending = 0
  const failedNames: string[] = []

  for (const check of checks) {
    if (check.status === 'failing') {
      failed += 1
      failedNames.push(check.name)
    } else if (check.status === 'pending') {
      pending += 1
    } else if (check.status === 'passing' || check.status === 'neutral' || check.status === 'skipped') {
      passed += 1
    }
  }

  const normalizedRollup = rollupState?.trim().toUpperCase() ?? ''
  let ciStatus: GitPrCiStatus = 'none'
  if (normalizedRollup === 'FAILURE' || normalizedRollup === 'ERROR') {
    ciStatus = 'failing'
  } else if (normalizedRollup === 'PENDING' || normalizedRollup === 'EXPECTED') {
    ciStatus = failed > 0 ? 'failing' : 'pending'
  } else if (normalizedRollup === 'SUCCESS') {
    ciStatus = 'passing'
  } else if (failed > 0) {
    ciStatus = 'failing'
  } else if (pending > 0) {
    ciStatus = 'pending'
  } else if (passed > 0) {
    ciStatus = 'passing'
  } else if (checks.length > 0) {
    ciStatus = 'pending'
  }

  return {
    ciStatus,
    checks,
    checksSummary: {
      total: checks.length,
      passed,
      failed,
      pending,
      failedNames,
    },
  }
}

type NormalizedPullRequestCandidate = {
  pr: GitPrPullRequestInfo
  sortTimestampMs: number
  originalIndex: number
}

function matchesExpectedHeadRepo(
  node: RawGraphQLPullRequestNode,
  targetRepo?: GitHubRepoRef | null,
  expectedHeadRepo?: GitHubRepoRef | null,
): boolean {
  if (!expectedHeadRepo || !targetRepo) return true
  const expectedFullName = expectedHeadRepo.fullName.toLowerCase()
  const expectedOwner = expectedHeadRepo.owner.toLowerCase()
  const sameRepo = targetRepo.fullName.toLowerCase() === expectedFullName
  const headFullName = node.headRepository?.nameWithOwner?.trim().toLowerCase() || null
  const headOwner = node.headRepositoryOwner?.login?.trim().toLowerCase() || null

  if (headFullName) {
    return headFullName === expectedFullName
  }
  if (sameRepo) {
    // Reject cross-repo fork PRs when checking a non-fork repository.
    if (node.isCrossRepository === true) return false
    if (headOwner && headOwner !== expectedOwner) return false
    return true
  }
  // Fork workflow where headRepository may be null (e.g., fork deleted after merge):
  // require cross-repo flag and matching fork owner.
  if (node.isCrossRepository === false) return false
  if (headOwner) return headOwner === expectedOwner
  return false
}

function parseIsoTimestampMs(value: string | null | undefined): number {
  if (!value) return 0
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function normalizePullRequestNode(node: RawGraphQLPullRequestNode): GitPrPullRequestInfo | null {
  const safeUrl = sanitizeHttpUrl(node.url)
  if (typeof node.number !== 'number' || !safeUrl || !node.headRefName || !node.baseRefName) {
    return null
  }
  const upperState = node.state?.toUpperCase()
  const state: 'open' | 'merged' | 'closed' =
    upperState === 'MERGED' ? 'merged' : upperState === 'CLOSED' ? 'closed' : 'open'
  const isDraft = Boolean(node.isDraft)
  const latestCommit = node.commits?.nodes?.[0]?.commit
  const rollup = latestCommit?.statusCheckRollup
  const rollupNodes = rollup?.contexts?.nodes ?? []
  const { ciStatus, checks, checksSummary } = state === 'open'
    ? reduceCiStatus(rollupNodes, rollup?.state)
    : {
        ciStatus: 'none' as GitPrCiStatus,
        checks: [] as GitPrCheckItem[],
        checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
      }

  const mergeableUpper = node.mergeable?.toUpperCase()
  const mergeable =
    mergeableUpper === 'MERGEABLE' || mergeableUpper === 'CONFLICTING' || mergeableUpper === 'UNKNOWN'
      ? mergeableUpper
      : null
  const mergeStateStatus = node.mergeStateStatus ? node.mergeStateStatus.toUpperCase() : null
  const reviewUpper = node.reviewDecision?.toUpperCase()
  const reviewDecision =
    reviewUpper === 'APPROVED' || reviewUpper === 'CHANGES_REQUESTED' || reviewUpper === 'REVIEW_REQUIRED'
      ? reviewUpper
      : null

  const canMerge =
    state === 'open' &&
    !isDraft &&
    mergeable === 'MERGEABLE' &&
    ciStatus !== 'failing' &&
    ciStatus !== 'pending' &&
    reviewDecision !== 'CHANGES_REQUESTED' &&
    (mergeStateStatus === null || READY_MERGE_STATES.has(mergeStateStatus))

  return {
    number: node.number,
    url: safeUrl,
    title: node.title ?? `#${node.number}`,
    state,
    isDraft,
    baseBranch: node.baseRefName,
    headBranch: node.headRefName,
    headSha: node.headRefOid ?? latestCommit?.oid ?? null,
    mergeable,
    mergeStateStatus,
    reviewDecision,
    canMerge,
    ciStatus,
    checks,
    checksSummary,
    mergedAt: node.mergedAt ?? null,
  }
}

export function selectPullRequestForBranch(
  nodes: RawGraphQLPullRequestNode[],
  branchName: string,
  options?: {
    targetRepo?: GitHubRepoRef | null
    expectedHeadRepo?: GitHubRepoRef | null
    localHeadSha?: string | null
  },
): GitPrPullRequestInfo | null {
  const candidates: NormalizedPullRequestCandidate[] = []
  nodes.forEach((rawNode, index) => {
    if (!matchesExpectedHeadRepo(rawNode, options?.targetRepo, options?.expectedHeadRepo)) {
      return
    }
    const pr = normalizePullRequestNode(rawNode)
    if (!pr || pr.headBranch !== branchName) return
    const sortTimestampMs =
      parseIsoTimestampMs(rawNode.mergedAt) ||
      parseIsoTimestampMs(rawNode.closedAt) ||
      parseIsoTimestampMs(rawNode.updatedAt)
    candidates.push({ pr, sortTimestampMs, originalIndex: index })
  })

  if (candidates.length === 0) return null

  // An active OPEN PR always wins for the branch.
  const openCandidate = candidates.find((candidate) => candidate.pr.state === 'open')
  if (openCandidate) return openCandidate.pr

  const compareTerminal = (a: NormalizedPullRequestCandidate, b: NormalizedPullRequestCandidate): number => {
    if (a.sortTimestampMs !== b.sortTimestampMs) {
      return b.sortTimestampMs - a.sortTimestampMs
    }
    if (a.pr.state !== b.pr.state) {
      if (a.pr.state === 'merged') return -1
      if (b.pr.state === 'merged') return 1
    }
    return a.originalIndex - b.originalIndex
  }

  // Among terminal PRs (MERGED / CLOSED), an exact HEAD SHA match wins first;
  // otherwise pick the most recently merged/closed PR instead of letting an
  // older MERGED PR unconditionally shadow a newer CLOSED PR.
  if (options?.localHeadSha) {
    const exactShaMatches = candidates
      .filter((candidate) => candidate.pr.headSha === options.localHeadSha)
      .sort(compareTerminal)
    if (exactShaMatches.length > 0) {
      return exactShaMatches[0]!.pr
    }
  }

  candidates.sort(compareTerminal)
  return candidates[0]?.pr ?? null
}

export function deriveLifecycleState(input: {
  isGitRepo: boolean
  branch: string | null
  isDefaultBranch: boolean
  headSha: string | null
  dirtyFiles: number
  mergedLocally: boolean
  pr: GitPrPullRequestInfo | null
  ahead?: number
  hasUpstream?: boolean
  headCommittedAtMs?: number | null
  headIsAncestorOfPrHead?: boolean
}): GitPrLifecycleState {
  if (!input.isGitRepo || !input.branch) {
    return 'default_clean'
  }

  if (input.isDefaultBranch) {
    return input.dirtyFiles > 0 || (input.ahead ?? 0) > 0 ? 'branch_local' : 'default_clean'
  }

  const { pr } = input
  if (pr) {
    if (pr.state === 'open') {
      if (pr.isDraft) return 'pr_draft'
      if (pr.ciStatus === 'failing') return 'pr_ci_failed'
      const hasConflictOrChangesRequested =
        pr.mergeable === 'CONFLICTING' ||
        pr.mergeStateStatus === 'DIRTY' ||
        pr.reviewDecision === 'CHANGES_REQUESTED'
      if (hasConflictOrChangesRequested) return 'pr_open_conflict'
      if (pr.ciStatus === 'pending') return 'pr_open_pending'
      return 'pr_open_ready'
    }

    if (pr.state === 'merged') {
      if (input.dirtyFiles > 0) {
        return 'branch_local'
      }
      if (input.mergedLocally || input.headIsAncestorOfPrHead) {
        return 'pr_merged'
      }
      if (pr.headSha && input.headSha && pr.headSha !== input.headSha) {
        // Unpushed local commits ahead of tracking branch always indicate live post-merge work.
        if (input.hasUpstream && (input.ahead ?? 0) > 0) {
          return 'branch_local'
        }
        const mergedAtMs = parseIsoTimestampMs(pr.mergedAt)
        if (mergedAtMs > 0 && input.headCommittedAtMs != null) {
          // Local HEAD was committed after the PR merged -> live post-merge work.
          if (input.headCommittedAtMs > mergedAtMs + 60_000) {
            return 'branch_local'
          }
          // Freshly recreated branch pointing at default branch tip (0 commits ahead, no upstream).
          if (!input.hasUpstream && (input.ahead ?? 0) === 0) {
            return 'branch_local'
          }
          // Clean local checkout at an older commit predating merge (e.g. GitHub "Update branch" + Squash merge).
          return 'pr_merged'
        }
        return 'branch_local'
      }
      return 'pr_merged'
    }

    if (pr.state === 'closed') {
      if (input.dirtyFiles > 0) return 'branch_local'
      if (input.mergedLocally) return 'branch_merged_local'
      if (pr.headSha && input.headSha && pr.headSha !== input.headSha) {
        return 'branch_local'
      }
      return 'pr_closed'
    }
  }

  if (input.mergedLocally && input.dirtyFiles === 0) {
    return 'branch_merged_local'
  }

  return 'branch_local'
}

export function buildBatchPullRequestsQuery(branches: string[]): {
  query: string
  variables: Record<string, unknown>
} {
  const varDecls = ['$owner: String!', '$repo: String!']
  const fields: string[] = []
  const variables: Record<string, unknown> = {}

  branches.forEach((branch, index) => {
    const varName = `b${index}`
    varDecls.push(`$${varName}: String!`)
    variables[varName] = branch
    fields.push(
      `b${index}: pullRequests(headRefName: $${varName}, first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) {
        nodes {
          number
          url
          title
          state
          isDraft
          baseRefName
          headRefName
          headRefOid
          mergedAt
          closedAt
          updatedAt
          isCrossRepository
          headRepository {
            nameWithOwner
          }
          headRepositoryOwner {
            login
          }
          mergeable
          mergeStateStatus
          reviewDecision
          commits(last: 1) {
            nodes {
              commit {
                oid
                statusCheckRollup {
                  state
                  contexts(last: 100) {
                    totalCount
                    nodes {
                      __typename
                      ... on CheckRun {
                        name
                        status
                        conclusion
                        detailsUrl
                        checkSuite {
                          workflowRun {
                            workflow { name }
                          }
                        }
                      }
                      ... on StatusContext {
                        context
                        state
                        targetUrl
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }`,
    )
  })

  const query = `query(${varDecls.join(', ')}) {
    repository(owner: $owner, name: $repo) {
      ${fields.join('\n')}
    }
  }`

  return { query, variables }
}

export function parseBatchPullRequestsResponse(
  body: unknown,
  branches: string[],
  options?: {
    targetRepo?: GitHubRepoRef | null
    expectedHeadRepo?: GitHubRepoRef | null
    localHeadShaByBranch?: ReadonlyMap<string, string | null>
  },
): Map<string, GitPrPullRequestInfo | null> {
  const result = new Map<string, GitPrPullRequestInfo | null>()
  const repoObj =
    body &&
    typeof body === 'object' &&
    'data' in body &&
    body.data &&
    typeof body.data === 'object' &&
    'repository' in body.data
      ? (body.data as { repository?: Record<string, { nodes?: RawGraphQLPullRequestNode[] } | null> | null }).repository
      : null

  branches.forEach((branch, index) => {
    const nodes = repoObj?.[`b${index}`]?.nodes ?? []
    result.set(
      branch,
      selectPullRequestForBranch(nodes, branch, {
        targetRepo: options?.targetRepo,
        expectedHeadRepo: options?.expectedHeadRepo,
        localHeadSha: options?.localHeadShaByBranch?.get(branch) ?? null,
      }),
    )
  })

  return result
}

async function defaultRunGit(workDir: string, args: string[]): Promise<GitCommandOutput | null> {
  let proc: Bun.Subprocess<'ignore', 'pipe', 'ignore'> | null = null
  let timeout: ReturnType<typeof setTimeout> | null = null

  try {
    proc = Bun.spawn([gitExe(), '-c', 'core.fsmonitor=false', ...args], {
      cwd: workDir,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      windowsHide: true,
    })

    const output = new Response(proc.stdout)
      .text()
      .then(async (stdout) => ({
        code: await proc!.exited,
        stdout,
      }))
      .catch(() => null)

    const timedOut = new Promise<null>((resolve) => {
      timeout = setTimeout(() => {
        try {
          proc?.kill()
        } catch {
          // Already exited.
        }
        resolve(null)
      }, DEFAULT_GIT_TIMEOUT_MS)
    })

    return await Promise.race([output, timedOut])
  } catch {
    return null
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

type SpawnGhAuthToken = (
  ghExecutable: string,
  args: string[],
  env: Record<string, string>,
) => Promise<string | null>

async function spawnGhAuthTokenDefault(
  ghExecutable: string,
  args: string[],
  env: Record<string, string>,
): Promise<string | null> {
  let proc: Bun.Subprocess<'ignore', 'pipe', 'ignore'> | null = null
  let timeout: ReturnType<typeof setTimeout> | null = null

  try {
    proc = Bun.spawn([ghExecutable, ...args], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
      env,
      windowsHide: true,
    })

    const output = new Response(proc.stdout)
      .text()
      .then(async (stdout) => ((await proc!.exited) === 0 ? stdout.trim() || null : null))
      .catch(() => null)

    const timedOut = new Promise<null>((resolve) => {
      timeout = setTimeout(() => {
        try {
          proc?.kill()
        } catch {
          // Already exited.
        }
        resolve(null)
      }, DEFAULT_GH_TIMEOUT_MS)
    })

    return await Promise.race([output, timedOut])
  } catch {
    return null
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

export async function resolveGitHubTokenWithEnv(
  hostname: string,
  env: Record<string, string>,
  deps?: {
    resolveGhBin?: (env: Record<string, string>) => string | null
    spawnGh?: SpawnGhAuthToken
  },
): Promise<string | null> {
  const normalizedHost = hostname.trim().toLowerCase()
  if (!isValidGitHubHostname(normalizedHost)) {
    return null
  }

  const resolveGhBin = deps?.resolveGhBin ?? resolveGhExecutable
  const spawnGh = deps?.spawnGh ?? spawnGhAuthTokenDefault

  if (normalizedHost === 'github.com') {
    const envToken = env.GH_TOKEN?.trim() || env.GITHUB_TOKEN?.trim()
    if (envToken) return envToken
    const ghBin = resolveGhBin(env)
    if (!ghBin) return null
    return await spawnGh(ghBin, ['auth', 'token', '--hostname', 'github.com'], env)
  }

  // Non-github.com hosts (GitHub Enterprise Server) MUST be explicitly trusted by
  // the user's gh hosts.yml, GH_HOST, or CC_HAHA_GITHUB_HOSTS before invoking `gh`
  // or sending any credential, preventing arbitrary git remote SSRF/token exfiltration.
  const { trustedHosts, ghHost } = resolveTrustedGitHubEnterpriseHosts(env)
  if (!trustedHosts.has(normalizedHost)) {
    return null
  }

  if (ghHost === normalizedHost) {
    const enterpriseEnvToken =
      env.GH_ENTERPRISE_TOKEN?.trim() || env.GITHUB_ENTERPRISE_TOKEN?.trim()
    if (enterpriseEnvToken) return enterpriseEnvToken
  }

  const ghBin = resolveGhBin(env)
  if (!ghBin) return null

  const childEnv: Record<string, string> = { ...env }
  if (ghHost !== normalizedHost) {
    // Strip global GH_ENTERPRISE_TOKEN when querying a host trusted via hosts.yml
    // so `gh auth token --hostname` only returns credentials bound to that host.
    delete childEnv.GH_ENTERPRISE_TOKEN
    delete childEnv.GITHUB_ENTERPRISE_TOKEN
  }

  return await spawnGh(ghBin, ['auth', 'token', '--hostname', normalizedHost], childEnv)
}

async function defaultResolveGitHubToken(hostname: string): Promise<string | null> {
  const env = await getProcessEnvWithTerminalShellEnvironment()
  return await resolveGitHubTokenWithEnv(hostname, env)
}

export function buildGitHubGraphQLEndpoint(hostname: string): string | null {
  const normalizedHost = hostname.trim().toLowerCase()
  if (!isValidGitHubHostname(normalizedHost)) return null
  const candidate =
    normalizedHost === 'github.com'
      ? 'https://api.github.com/graphql'
      : `https://${normalizedHost}/api/graphql`
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'https:') return null
    if (normalizedHost === 'github.com') {
      if (parsed.hostname !== 'api.github.com' || parsed.pathname !== '/graphql') return null
    } else if (parsed.hostname !== normalizedHost || parsed.pathname !== '/api/graphql') {
      return null
    }
    return parsed.toString()
  } catch {
    return null
  }
}

async function defaultFetchGraphQL(
  hostname: string,
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<GraphQLFetchResult> {
  const endpoint = buildGitHubGraphQLEndpoint(hostname)
  if (!endpoint) {
    return { status: 400, headers: {}, body: null }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DEFAULT_GRAPHQL_TIMEOUT_MS)
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/vnd.github+json',
        'User-Agent': 'cc-haha-desktop',
      },
      body: JSON.stringify({ query, variables }),
      signal: controller.signal,
    })
    const headers: Record<string, string> = {}
    response.headers.forEach((value, key) => {
      headers[key.toLowerCase()] = value
    })
    let body: unknown = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    return { status: response.status, headers, body }
  } finally {
    clearTimeout(timer)
  }
}

async function mapWithLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workers = Math.min(limit, items.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (;;) {
        const index = nextIndex++
        if (index >= items.length) return
        results[index] = await worker(items[index]!)
      }
    }),
  )
  return results
}

function getPrCacheTtlMs(pr: GitPrPullRequestInfo | null): number {
  if (!pr) return PR_NONE_TTL_MS
  if (pr.state === 'merged') return PR_MERGED_TTL_MS
  if (pr.state === 'closed') return PR_CLOSED_TTL_MS
  if (pr.ciStatus === 'pending') return PR_PENDING_TTL_MS
  return PR_OPEN_TTL_MS
}

function parseRateLimitBackoffMs(headers: Record<string, string>, nowMs: number): number {
  const retryAfter = Number(headers['retry-after'])
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(MAX_RATE_LIMIT_BACKOFF_MS, Math.max(MIN_RATE_LIMIT_BACKOFF_MS, retryAfter * 1000))
  }
  const resetEpoch = Number(headers['x-ratelimit-reset'])
  if (Number.isFinite(resetEpoch) && resetEpoch > 0) {
    const delta = resetEpoch * 1000 - nowMs
    if (delta > 0) {
      return Math.min(MAX_RATE_LIMIT_BACKOFF_MS, Math.max(MIN_RATE_LIMIT_BACKOFF_MS, delta))
    }
  }
  return MIN_RATE_LIMIT_BACKOFF_MS
}

function isGraphQLRateLimitError(body: unknown): boolean {
  if (!body || typeof body !== 'object' || !('errors' in body)) return false
  const errors = (body as { errors?: unknown }).errors
  if (!Array.isArray(errors)) return false
  return errors.some((entry) => {
    if (!entry || typeof entry !== 'object') return false
    const type = String((entry as { type?: unknown }).type ?? '').toUpperCase()
    const message = String((entry as { message?: unknown }).message ?? '').toLowerCase()
    return type === 'RATE_LIMITED' || message.includes('rate limit')
  })
}

export class GitPrStatusService {
  private readonly now: () => number
  private readonly findGitRootFn: (dir: string) => string | null
  private readonly runGit: (workDir: string, args: string[]) => Promise<GitCommandOutput | null>
  private readonly resolveGitHubTokenFn: (hostname: string) => Promise<string | null>
  private readonly fetchGraphQL: (
    hostname: string,
    token: string,
    query: string,
    variables: Record<string, unknown>,
  ) => Promise<GraphQLFetchResult>
  private readonly isGitHubDisabled: () => boolean

  private readonly localCache = new Map<string, LocalWorkDirSnapshot>()
  private readonly localInFlight = new Map<string, Promise<LocalWorkDirSnapshot>>()
  private readonly repoMetaCache = new Map<string, RepoMetadataCacheEntry>()
  private readonly tokenCache = new Map<string, TokenCacheEntry>()
  private readonly tokenInFlight = new Map<string, Promise<string | null>>()
  private readonly prCache = new Map<string, PrCacheEntry>()
  private readonly prInFlight = new Map<string, Promise<Map<string, GitPrPullRequestInfo | null>>>()
  private readonly hostBackoffUntil = new Map<string, number>()

  constructor(deps: GitPrStatusServiceDeps = {}) {
    this.now = deps.now ?? (() => Date.now())
    this.findGitRootFn = deps.findGitRootFn ?? ((dir) => findGitRoot(dir))
    this.runGit = deps.runGit ?? defaultRunGit
    this.resolveGitHubTokenFn = deps.resolveGitHubToken ?? defaultResolveGitHubToken
    this.fetchGraphQL = deps.fetchGraphQL ?? defaultFetchGraphQL
    this.isGitHubDisabled =
      deps.isGitHubDisabled ??
      (() => process.env.CC_HAHA_DISABLE_GITHUB_PR_STATUS === '1')
  }

  clearCaches(): void {
    this.localCache.clear()
    this.localInFlight.clear()
    this.repoMetaCache.clear()
    this.tokenCache.clear()
    this.tokenInFlight.clear()
    this.prCache.clear()
    this.prInFlight.clear()
    this.hostBackoffUntil.clear()
  }

  async getStatusesForSessions(
    entries: SessionGitPrEntry[],
    options?: { force?: boolean },
  ): Promise<Record<string, SessionGitPrStatus>> {
    const force = Boolean(options?.force)
    if (entries.length === 0) return {}

    // Layer 1: deduplicate unique workDirs and probe local git in bounded parallel.
    const uniqueWorkDirs = [...new Set(entries.map((entry) => path.resolve(entry.workDir)))]
    const localSnapshots = await mapWithLimit(
      uniqueWorkDirs,
      MAX_CONCURRENT_LOCAL_PROBES,
      (workDir) => this.probeLocalWorkDir(workDir, force),
    )
    const snapshotByWorkDir = new Map<string, LocalWorkDirSnapshot>()
    uniqueWorkDirs.forEach((workDir, index) => {
      snapshotByWorkDir.set(workDir, localSnapshots[index]!)
    })

    // Resolve per-session effective branch / worktree view before Layer 2 batching,
    // because isolated cc-haha worktrees map synthetic `worktree-desktop-*` branches
    // back to their business branch and unmaterialized worktrees must not inherit
    // the main checkout's live branch or dirty state.
    type ResolvedEntry = {
      entry: SessionGitPrEntry
      snap: LocalWorkDirSnapshot
      branch: string | null
      isDefaultBranch: boolean
      isDetachedHead: boolean
      headSha: string | null
      headCommittedAtMs: number | null
      hasUpstream: boolean
      dirtyFiles: number
      ahead: number
      behind: number
      mergedLocally: boolean
      shouldQueryPr: boolean
      repoBatchKey: string | null
    }

    const resolvedEntries: ResolvedEntry[] = []
    for (const entry of entries) {
      const resolvedDir = path.resolve(entry.workDir)
      const snap = snapshotByWorkDir.get(resolvedDir)
      if (!snap) continue

      let branch = snap.branch
      let isDefaultBranch = snap.isDefaultBranch
      let isDetachedHead = snap.isDetachedHead
      let headSha = snap.headSha
      let headCommittedAtMs = snap.headCommittedAtMs
      let hasUpstream = snap.hasUpstream
      let dirtyFiles = snap.dirtyFiles
      let ahead = snap.ahead
      let behind = snap.behind
      let mergedLocally = snap.mergedLocally

      if (snap.isGitRepo && entry.isPlannedUnmaterializedWorktree) {
        branch = entry.businessBranch ?? null
        isDefaultBranch = Boolean(branch && snap.defaultBranch && branch === snap.defaultBranch)
        isDetachedHead = false
        headSha = null
        headCommittedAtMs = null
        hasUpstream = false
        dirtyFiles = 0
        ahead = 0
        behind = 0
        mergedLocally = false
      } else if (
        snap.isGitRepo &&
        entry.businessBranch &&
        entry.worktreeBranch &&
        snap.branch === entry.worktreeBranch
      ) {
        branch = entry.businessBranch
        isDefaultBranch = Boolean(branch && snap.defaultBranch && branch === snap.defaultBranch)
      }

      const isSyntheticWorktreeBranch = Boolean(
        branch && branch.startsWith(DESKTOP_WORKTREE_BRANCH_PREFIX),
      )
      const targetRepo = snap.prTargetRepo
      const expectedHeadRepo = snap.expectedHeadRepo
      const repoBatchKey =
        targetRepo && expectedHeadRepo
          ? `${targetRepo.hostname}/${targetRepo.fullName.toLowerCase()}|${expectedHeadRepo.fullName.toLowerCase()}`
          : targetRepo
            ? `${targetRepo.hostname}/${targetRepo.fullName.toLowerCase()}|*`
            : null
      const shouldQueryPr = Boolean(
        snap.isGitRepo &&
          branch &&
          !isDefaultBranch &&
          !isSyntheticWorktreeBranch &&
          targetRepo &&
          repoBatchKey,
      )

      resolvedEntries.push({
        entry,
        snap,
        branch,
        isDefaultBranch,
        isDetachedHead,
        headSha,
        headCommittedAtMs,
        hasUpstream,
        dirtyFiles,
        ahead,
        behind,
        mergedLocally,
        shouldQueryPr,
        repoBatchKey,
      })
    }

    // Layer 2: group non-default GitHub branches by (targetRepo, expectedHeadRepo) and fetch PR+CI in batch GraphQL.
    const prByRepoBranch = new Map<string, GitPrPullRequestInfo | null>()
    const ghAvailableByHost = new Map<string, boolean>()

    if (!this.isGitHubDisabled()) {
      const batchesByRepo = new Map<
        string,
        {
          targetRepo: GitHubRepoRef
          expectedHeadRepo: GitHubRepoRef | null
          branches: Map<string, string | null>
        }
      >()

      for (const item of resolvedEntries) {
        if (!item.shouldQueryPr || !item.repoBatchKey || !item.snap.prTargetRepo || !item.branch) {
          continue
        }
        let bucket = batchesByRepo.get(item.repoBatchKey)
        if (!bucket) {
          bucket = {
            targetRepo: item.snap.prTargetRepo,
            expectedHeadRepo: item.snap.expectedHeadRepo,
            branches: new Map(),
          }
          batchesByRepo.set(item.repoBatchKey, bucket)
        }
        if (!bucket.branches.has(item.branch) || item.headSha) {
          bucket.branches.set(item.branch, item.headSha)
        }
      }

      await Promise.all(
        [...batchesByRepo.entries()].map(async ([repoKey, { targetRepo, expectedHeadRepo, branches }]) => {
          const token = await this.getCachedToken(targetRepo.hostname)
          ghAvailableByHost.set(targetRepo.hostname, Boolean(token))
          if (!token) return

          const branchList = [...branches.keys()]
          const toFetch: string[] = []
          const nowMs = this.now()

          for (const branch of branchList) {
            const cacheKey = `${repoKey}#${branch}`
            const cached = this.prCache.get(cacheKey)
            const headSha = branches.get(branch) ?? null
            const headChanged =
              Boolean(cached && cached.headShaAtFetch && headSha && cached.headShaAtFetch !== headSha)
            if (!force && cached && cached.expiresAt > nowMs && !headChanged) {
              prByRepoBranch.set(cacheKey, cached.pr)
            } else {
              toFetch.push(branch)
            }
          }

          if (toFetch.length === 0) return

          const backoffUntil = this.hostBackoffUntil.get(targetRepo.hostname) ?? 0
          if (backoffUntil > nowMs) {
            // Serve stale cached entries while backing off on rate limit.
            for (const branch of toFetch) {
              const cacheKey = `${repoKey}#${branch}`
              const stale = this.prCache.get(cacheKey)
              if (stale) prByRepoBranch.set(cacheKey, stale.pr)
            }
            return
          }

          const fetched = await this.fetchRepoBranchesBatch(
            targetRepo,
            expectedHeadRepo,
            repoKey,
            token,
            toFetch,
            branches,
          )
          for (const branch of toFetch) {
            const cacheKey = `${repoKey}#${branch}`
            if (fetched.has(branch)) {
              const pr = fetched.get(branch) ?? null
              prByRepoBranch.set(cacheKey, pr)
              this.prCache.set(cacheKey, {
                pr,
                expiresAt: this.now() + getPrCacheTtlMs(pr),
                headShaAtFetch: branches.get(branch) ?? null,
              })
            } else {
              const stale = this.prCache.get(cacheKey)
              if (stale) prByRepoBranch.set(cacheKey, stale.pr)
            }
          }
        }),
      )
    }

    const updatedAt = this.now()
    const statuses: Record<string, SessionGitPrStatus> = {}

    for (const item of resolvedEntries) {
      const { entry, snap } = item
      const pr =
        item.shouldQueryPr && item.repoBatchKey && item.branch
          ? (prByRepoBranch.get(`${item.repoBatchKey}#${item.branch}`) ?? null)
          : null
      const ghAvailable = snap.prTargetRepo
        ? Boolean(ghAvailableByHost.get(snap.prTargetRepo.hostname))
        : false

      let headIsAncestorOfPrHead = false
      if (
        pr?.state === 'merged' &&
        pr.headSha &&
        item.headSha &&
        pr.headSha !== item.headSha &&
        item.dirtyFiles === 0 &&
        !item.mergedLocally &&
        !entry.isPlannedUnmaterializedWorktree
      ) {
        const ancestorCheck = await this.runGit(snap.workDir, [
          'merge-base',
          '--is-ancestor',
          item.headSha,
          pr.headSha,
        ])
        headIsAncestorOfPrHead = ancestorCheck?.code === 0
      }

      const state = deriveLifecycleState({
        isGitRepo: snap.isGitRepo,
        branch: item.branch,
        isDefaultBranch: item.isDefaultBranch,
        headSha: item.headSha,
        dirtyFiles: item.dirtyFiles,
        mergedLocally: item.mergedLocally,
        ahead: item.ahead,
        hasUpstream: item.hasUpstream,
        headCommittedAtMs: item.headCommittedAtMs,
        headIsAncestorOfPrHead,
        pr,
      })

      // Never attach a stale merged/closed PR when lifecycle stepped back to local branch / default clean.
      const attachedPr =
        state === 'default_clean' || state === 'branch_local' || state === 'branch_merged_local'
          ? null
          : pr

      statuses[entry.sessionId] = {
        sessionId: entry.sessionId,
        workDir: entry.workDir,
        isGitRepo: snap.isGitRepo,
        branch: item.branch,
        defaultBranch: snap.defaultBranch,
        isDefaultBranch: item.isDefaultBranch,
        isDetachedHead: item.isDetachedHead,
        headSha: item.headSha,
        dirtyFiles: item.dirtyFiles,
        ahead: item.ahead,
        behind: item.behind,
        mergedLocally: item.mergedLocally,
        repoFullName: snap.prTargetRepo?.fullName ?? null,
        state,
        pr: attachedPr,
        updatedAt,
        ghAvailable,
      }
    }

    return statuses
  }

  private async probeLocalWorkDir(workDir: string, force: boolean): Promise<LocalWorkDirSnapshot> {
    const nowMs = this.now()
    if (!force) {
      const cached = this.localCache.get(workDir)
      if (cached && nowMs - cached.fetchedAt < LOCAL_CACHE_TTL_MS) {
        return cached
      }
      const inFlight = this.localInFlight.get(workDir)
      if (inFlight) return inFlight
    }

    const run = this.computeLocalWorkDir(workDir).finally(() => {
      if (this.localInFlight.get(workDir) === run) {
        this.localInFlight.delete(workDir)
      }
    })
    this.localInFlight.set(workDir, run)
    const snapshot = await run
    this.localCache.set(workDir, snapshot)
    return snapshot
  }

  private async computeLocalWorkDir(workDir: string): Promise<LocalWorkDirSnapshot> {
    const fetchedAt = this.now()
    const gitRoot = this.findGitRootFn(workDir)
    if (!gitRoot) {
      return {
        workDir,
        isGitRepo: false,
        gitCommonDir: null,
        branch: null,
        defaultBranch: null,
        isDefaultBranch: false,
        isDetachedHead: false,
        headSha: null,
        headCommittedAtMs: null,
        hasUpstream: false,
        dirtyFiles: 0,
        ahead: 0,
        behind: 0,
        mergedLocally: false,
        originRepo: null,
        upstreamRepo: null,
        prTargetRepo: null,
        expectedHeadRepo: null,
        fetchedAt,
      }
    }

    const [statusOut, commonDirOut, headTimeOut] = await Promise.all([
      this.runGit(workDir, ['status', '--porcelain=v2', '--branch', '--ignore-submodules=dirty']),
      this.runGit(workDir, ['rev-parse', '--git-common-dir']),
      this.runGit(workDir, ['log', '-1', '--format=%ct', 'HEAD']),
    ])

    if (!statusOut || statusOut.code !== 0) {
      return {
        workDir,
        isGitRepo: false,
        gitCommonDir: null,
        branch: null,
        defaultBranch: null,
        isDefaultBranch: false,
        isDetachedHead: false,
        headSha: null,
        headCommittedAtMs: null,
        hasUpstream: false,
        dirtyFiles: 0,
        ahead: 0,
        behind: 0,
        mergedLocally: false,
        originRepo: null,
        upstreamRepo: null,
        prTargetRepo: null,
        expectedHeadRepo: null,
        fetchedAt,
      }
    }

    const parsed = parsePorcelainV2Status(statusOut.stdout)
    const rawCommonDir = commonDirOut?.code === 0 ? commonDirOut.stdout.trim() : ''
    const gitCommonDir = rawCommonDir ? path.resolve(workDir, rawCommonDir) : gitRoot
    const headCommitSec =
      headTimeOut?.code === 0 ? Number.parseInt(headTimeOut.stdout.trim(), 10) : Number.NaN
    const headCommittedAtMs =
      Number.isFinite(headCommitSec) && headCommitSec > 0 ? headCommitSec * 1000 : null

    const repoMeta = await this.getRepoMetadata(workDir, gitCommonDir)
    const defaultBranch = repoMeta.defaultBranch
    const isDefaultBranch = Boolean(parsed.branch && defaultBranch && parsed.branch === defaultBranch)

    let ahead = parsed.ahead
    let behind = parsed.behind

    // When a new local branch has no upstream tracking branch yet, measure ahead/behind against defaultBranch.
    if (parsed.branch && !isDefaultBranch && !parsed.upstream && defaultBranch) {
      const defaultRef = await this.resolveDefaultBranchRef(workDir, defaultBranch)
      if (defaultRef) {
        const abOut = await this.runGit(workDir, ['rev-list', '--left-right', '--count', `${defaultRef}...HEAD`])
        if (abOut?.code === 0) {
          const [behindStr, aheadStr] = abOut.stdout.trim().split(/\s+/)
          behind = Number(behindStr) || 0
          ahead = Number(aheadStr) || 0
        }
      }
    }

    const mergedLocally =
      parsed.branch && !isDefaultBranch && parsed.dirtyFiles === 0 && parsed.headSha && defaultBranch
        ? await this.detectLocalMerge(workDir, parsed.headSha, defaultBranch)
        : false

    return {
      workDir,
      isGitRepo: true,
      gitCommonDir,
      branch: parsed.branch,
      defaultBranch,
      isDefaultBranch,
      isDetachedHead: parsed.isDetachedHead,
      headSha: parsed.headSha,
      headCommittedAtMs,
      hasUpstream: Boolean(parsed.upstream),
      dirtyFiles: parsed.dirtyFiles,
      ahead,
      behind,
      mergedLocally,
      originRepo: repoMeta.originRepo,
      upstreamRepo: repoMeta.upstreamRepo,
      prTargetRepo: repoMeta.prTargetRepo,
      expectedHeadRepo: repoMeta.expectedHeadRepo,
      fetchedAt,
    }
  }

  private async getRepoMetadata(
    workDir: string,
    gitCommonDir: string,
  ): Promise<{
    defaultBranch: string | null
    originRepo: GitHubRepoRef | null
    upstreamRepo: GitHubRepoRef | null
    prTargetRepo: GitHubRepoRef | null
    expectedHeadRepo: GitHubRepoRef | null
  }> {
    const nowMs = this.now()
    const cached = this.repoMetaCache.get(gitCommonDir)
    if (cached && cached.expiresAt > nowMs) {
      return {
        defaultBranch: cached.defaultBranch,
        originRepo: cached.originRepo,
        upstreamRepo: cached.upstreamRepo,
        prTargetRepo: cached.prTargetRepo,
        expectedHeadRepo: cached.expectedHeadRepo,
      }
    }

    const [symRefOut, upstreamSymRefOut, originOut, upstreamOut] = await Promise.all([
      this.runGit(workDir, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']),
      this.runGit(workDir, ['symbolic-ref', '--quiet', 'refs/remotes/upstream/HEAD']),
      this.runGit(workDir, ['remote', 'get-url', 'origin']),
      this.runGit(workDir, ['remote', 'get-url', 'upstream']),
    ])

    let defaultBranch: string | null = null
    if (symRefOut?.code === 0) {
      const trimmed = symRefOut.stdout.trim()
      const prefix = 'refs/remotes/origin/'
      if (trimmed.startsWith(prefix)) {
        defaultBranch = trimmed.slice(prefix.length) || null
      }
    }
    if (!defaultBranch && upstreamSymRefOut?.code === 0) {
      const trimmed = upstreamSymRefOut.stdout.trim()
      const prefix = 'refs/remotes/upstream/'
      if (trimmed.startsWith(prefix)) {
        defaultBranch = trimmed.slice(prefix.length) || null
      }
    }

    if (!defaultBranch) {
      for (const candidate of ['main', 'master']) {
        const refCheck = await this.runGit(workDir, ['rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`])
        if (refCheck?.code === 0) {
          defaultBranch = candidate
          break
        }
      }
    }

    const originRepo = originOut?.code === 0 ? parseGitHubRemoteUrl(originOut.stdout) : null
    const upstreamRepo = upstreamOut?.code === 0 ? parseGitHubRemoteUrl(upstreamOut.stdout) : null
    // In a standard GitHub Fork workflow (`origin` = personal fork, `upstream` = base repo on same host),
    // cross-repo PRs live on `upstream` while head branches come from `origin`.
    const isForkWorkflow = Boolean(
      originRepo &&
        upstreamRepo &&
        originRepo.hostname === upstreamRepo.hostname &&
        originRepo.fullName.toLowerCase() !== upstreamRepo.fullName.toLowerCase(),
    )
    const prTargetRepo = isForkWorkflow ? upstreamRepo : (originRepo ?? upstreamRepo)
    const expectedHeadRepo = isForkWorkflow ? originRepo : prTargetRepo

    this.repoMetaCache.set(gitCommonDir, {
      defaultBranch,
      originRepo,
      upstreamRepo,
      prTargetRepo,
      expectedHeadRepo,
      expiresAt: nowMs + REPO_META_CACHE_TTL_MS,
    })

    return { defaultBranch, originRepo, upstreamRepo, prTargetRepo, expectedHeadRepo }
  }

  private async resolveDefaultBranchRef(workDir: string, defaultBranch: string): Promise<string | null> {
    for (const candidate of [
      `refs/remotes/upstream/${defaultBranch}`,
      `refs/remotes/origin/${defaultBranch}`,
      `refs/heads/${defaultBranch}`,
    ]) {
      const check = await this.runGit(workDir, ['rev-parse', '--verify', '--quiet', candidate])
      if (check?.code === 0 && check.stdout.trim()) {
        return candidate
      }
    }
    return null
  }

  /**
   * Conservative local-only merge detector (avoids false positives on freshly branched checkouts):
   * 1) `HEAD` is a non-first parent of a merge commit on `defaultRef` (`git merge --no-ff`), OR
   * 2) `git cherry <defaultRef> HEAD` emits >=1 patch lines and EVERY patch is prefixed with `- `
   *    (meaning every unique commit on this branch already has an equivalent commit in `defaultRef`).
   */
  private async detectLocalMerge(
    workDir: string,
    headSha: string,
    defaultBranch: string,
  ): Promise<boolean> {
    const defaultRef = await this.resolveDefaultBranchRef(workDir, defaultBranch)
    if (!defaultRef) return false

    const defaultShaOut = await this.runGit(workDir, ['rev-parse', '--verify', '--quiet', defaultRef])
    const defaultSha = defaultShaOut?.code === 0 ? defaultShaOut.stdout.trim() : ''
    if (!defaultSha || defaultSha === headSha) {
      return false
    }

    // Check 1: recent merge commits on defaultRef whose 2nd+ parent equals HEAD.
    const mergesOut = await this.runGit(workDir, ['log', '--merges', '--format=%P', '-n', '50', defaultRef])
    if (mergesOut?.code === 0) {
      for (const line of mergesOut.stdout.split('\n')) {
        const parents = line.trim().split(/\s+/)
        if (parents.length >= 2 && parents.slice(1).includes(headSha)) {
          return true
        }
      }
    }

    // Check 2: patch-equivalent commits via `git cherry` (handles local rebase / cherry-pick).
    const cherryOut = await this.runGit(workDir, ['cherry', defaultRef, 'HEAD'])
    if (cherryOut?.code === 0) {
      const lines = cherryOut.stdout
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      if (lines.length > 0 && lines.every((line) => line.startsWith('- '))) {
        return true
      }
    }

    return false
  }

  private async getCachedToken(hostname: string): Promise<string | null> {
    const nowMs = this.now()
    const cached = this.tokenCache.get(hostname)
    if (cached && cached.expiresAt > nowMs) {
      return cached.token
    }

    const existing = this.tokenInFlight.get(hostname)
    if (existing) return existing

    const pending = this.resolveGitHubTokenFn(hostname)
      .then((token) => {
        this.tokenCache.set(hostname, {
          token,
          expiresAt: this.now() + (token ? TOKEN_SUCCESS_TTL_MS : TOKEN_MISSING_TTL_MS),
        })
        return token
      })
      .catch(() => {
        this.tokenCache.set(hostname, {
          token: null,
          expiresAt: this.now() + TOKEN_MISSING_TTL_MS,
        })
        return null
      })
      .finally(() => {
        if (this.tokenInFlight.get(hostname) === pending) {
          this.tokenInFlight.delete(hostname)
        }
      })

    this.tokenInFlight.set(hostname, pending)
    return pending
  }

  private async fetchRepoBranchesBatch(
    targetRepo: GitHubRepoRef,
    expectedHeadRepo: GitHubRepoRef | null,
    repoKey: string,
    token: string,
    branches: string[],
    localHeadShaByBranch: ReadonlyMap<string, string | null>,
  ): Promise<Map<string, GitPrPullRequestInfo | null>> {
    const combined = new Map<string, GitPrPullRequestInfo | null>()

    for (let i = 0; i < branches.length; i += MAX_BRANCHES_PER_GRAPHQL_BATCH) {
      const slice = branches.slice(i, i + MAX_BRANCHES_PER_GRAPHQL_BATCH).sort()
      const flightKey = `${repoKey}::${slice.join('\0')}`
      let req = this.prInFlight.get(flightKey)
      if (!req) {
        req = this.executeSingleBatch(
          targetRepo,
          expectedHeadRepo,
          token,
          slice,
          localHeadShaByBranch,
        ).finally(() => {
          if (this.prInFlight.get(flightKey) === req) {
            this.prInFlight.delete(flightKey)
          }
        })
        this.prInFlight.set(flightKey, req)
      }
      const chunkMap = await req
      for (const [branch, pr] of chunkMap.entries()) {
        combined.set(branch, pr)
      }
    }

    return combined
  }

  private async executeSingleBatch(
    targetRepo: GitHubRepoRef,
    expectedHeadRepo: GitHubRepoRef | null,
    token: string,
    branches: string[],
    localHeadShaByBranch: ReadonlyMap<string, string | null>,
  ): Promise<Map<string, GitPrPullRequestInfo | null>> {
    const { query, variables } = buildBatchPullRequestsQuery(branches)
    try {
      const response = await this.fetchGraphQL(targetRepo.hostname, token, query, {
        ...variables,
        owner: targetRepo.owner,
        repo: targetRepo.repo,
      })

      if (response.status === 401) {
        // Token revoked or expired; invalidate cache and back off briefly.
        this.tokenCache.delete(targetRepo.hostname)
        return new Map()
      }

      if (response.status === 403 || response.status === 429 || isGraphQLRateLimitError(response.body)) {
        const backoffMs = parseRateLimitBackoffMs(response.headers, this.now())
        this.hostBackoffUntil.set(targetRepo.hostname, this.now() + backoffMs)
        return new Map()
      }

      if (response.status < 200 || response.status >= 300) {
        return new Map()
      }

      return parseBatchPullRequestsResponse(response.body, branches, {
        targetRepo,
        expectedHeadRepo,
        localHeadShaByBranch,
      })
    } catch {
      return new Map()
    }
  }
}

export const gitPrStatusService = new GitPrStatusService()
