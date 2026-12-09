import { describe, expect, it } from 'vitest'
import type { SessionGitPrStatus } from '@/api/sessions'
import type { TranslationKey } from '@/i18n'
import {
  buildAddressReviewPrompt,
  buildFixCiPrompt,
  buildResolveConflictPrompt,
  formatGitPrPillPresentation,
  shouldShowGitPrPill,
} from './gitPrStatusPresentation'

const t = (key: TranslationKey, params?: Record<string, string | number>) => {
  const dict: Partial<Record<TranslationKey, string>> = {
    'sidebar.gitPr.draft': 'Draft',
    'sidebar.gitPr.ciRunning': 'CI {passed}/{total}',
    'sidebar.gitPr.ciPending': 'CI running',
    'sidebar.gitPr.ciFailed': 'CI failed',
    'sidebar.gitPr.ciFailedCount': 'CI failed ({count})',
    'sidebar.gitPr.ciPassing': 'CI passed',
    'sidebar.gitPr.readyToMerge': 'Ready',
    'sidebar.gitPr.reviewRequired': 'In review',
    'sidebar.gitPr.open': 'Open',
    'sidebar.gitPr.conflict': 'Conflict',
    'sidebar.gitPr.changesRequested': 'Changes requested',
    'sidebar.gitPr.merged': 'Merged',
    'sidebar.gitPr.mergedInto': 'Merged into {branch}',
    'sidebar.gitPr.closed': 'Closed',
    'sidebar.gitPr.localBranch': 'Local branch',
    'sidebar.gitPr.localMergedTag': 'Local',
    'sidebar.gitPr.cleanUpHint': 'Clean',
    'sidebar.gitPr.fixCiPrompt': 'Fix #{number} ({url}): {checks}',
    'sidebar.gitPr.resolveConflictPrompt': 'Rebase #{number} ({url}) onto {base}',
    'sidebar.gitPr.addressReviewPrompt': 'Address review #{number} ({url})',
  }
  const raw = dict[key] ?? key
  if (!params) return raw
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    raw,
  )
}

function makeBase(overrides: Partial<SessionGitPrStatus> = {}): SessionGitPrStatus {
  return {
    sessionId: 's1',
    workDir: '/repo/wt',
    isGitRepo: true,
    branch: 'feat/demo',
    defaultBranch: 'main',
    isDefaultBranch: false,
    isDetachedHead: false,
    headSha: 'abc',
    dirtyFiles: 0,
    ahead: 0,
    behind: 0,
    mergedLocally: false,
    repoFullName: 'org/repo',
    state: 'branch_local',
    pr: null,
    updatedAt: 100,
    ghAvailable: true,
    ...overrides,
  }
}

describe('gitPrStatusPresentation', () => {
  it('hides default_clean for regular sessions and non-git statuses, but keeps branch pill for clean worktrees', () => {
    const defaultClean = makeBase({ state: 'default_clean', branch: 'main', isDefaultBranch: true })
    expect(shouldShowGitPrPill(defaultClean)).toBe(false)
    expect(shouldShowGitPrPill(makeBase({ isGitRepo: false }))).toBe(false)
    expect(shouldShowGitPrPill(makeBase({ isGitRepo: false }), { isWorktree: true })).toBe(false)
    expect(formatGitPrPillPresentation(defaultClean, t)).toBeNull()

    expect(shouldShowGitPrPill(defaultClean, { isWorktree: true })).toBe(true)
    expect(formatGitPrPillPresentation(defaultClean, t, { isWorktree: true })).toMatchObject({
      tone: 'neutral',
      icon: 'branch',
      pillText: 'main',
      monoPillText: true,
      secondaryText: null,
      statusLabel: 'Local branch',
    })
  })

  it('formats all Option A states cleanly', () => {
    expect(
      formatGitPrPillPresentation(makeBase({ state: 'branch_merged_local', mergedLocally: true }), t),
    ).toMatchObject({
      tone: 'merged',
      icon: 'merge',
      pillText: 'Merged into main',
      secondaryText: 'Local',
    })

    expect(
      formatGitPrPillPresentation(
        makeBase({ state: 'branch_local', branch: 'main', isDefaultBranch: true, dirtyFiles: 10, ahead: 28 }),
        t,
      ),
    ).toMatchObject({
      tone: 'neutral',
      icon: 'branch',
      pillText: 'main',
      monoPillText: true,
      secondaryText: null,
    })

    expect(
      formatGitPrPillPresentation(
        makeBase({
          state: 'pr_draft',
          dirtyFiles: 3,
          ahead: 2,
          pr: {
            number: 99,
            url: 'https://github.com/org/repo/pull/99',
            title: 'wip',
            state: 'open',
            isDraft: true,
            baseBranch: 'main',
            headBranch: 'feat/demo',
            headSha: 'abc',
            mergeable: 'MERGEABLE',
            mergeStateStatus: 'DRAFT',
            reviewDecision: null,
            canMerge: false,
            ciStatus: 'none',
            checks: [],
            checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
            mergedAt: null,
          },
        }),
        t,
      ),
    ).toMatchObject({
      tone: 'draft',
      icon: 'prDraft',
      pillText: '#99 Draft',
      secondaryText: null,
    })

    expect(
      formatGitPrPillPresentation(
        makeBase({
          state: 'pr_open_pending',
          pr: {
            number: 431,
            url: 'https://github.com/org/repo/pull/431',
            title: 'perf',
            state: 'open',
            isDraft: false,
            baseBranch: 'main',
            headBranch: 'feat/demo',
            headSha: 'abc',
            mergeable: 'MERGEABLE',
            mergeStateStatus: 'BLOCKED',
            reviewDecision: null,
            canMerge: false,
            ciStatus: 'pending',
            checks: [],
            checksSummary: { total: 6, passed: 3, failed: 0, pending: 3, failedNames: [] },
            mergedAt: null,
          },
        }),
        t,
      ),
    ).toMatchObject({
      tone: 'info',
      icon: 'ciRunning',
      pillText: '#431',
      secondaryText: 'CI 3/6',
    })

    expect(
      formatGitPrPillPresentation(
        makeBase({
          state: 'pr_open_conflict',
          pr: {
            number: 88,
            url: 'https://github.com/org/repo/pull/88',
            title: 'conflict',
            state: 'open',
            isDraft: false,
            baseBranch: 'main',
            headBranch: 'feat/demo',
            headSha: 'abc',
            mergeable: 'CONFLICTING',
            mergeStateStatus: 'DIRTY',
            reviewDecision: null,
            canMerge: false,
            ciStatus: 'passing',
            checks: [],
            checksSummary: { total: 2, passed: 2, failed: 0, pending: 0, failedNames: [] },
            mergedAt: null,
          },
        }),
        t,
      ),
    ).toMatchObject({
      tone: 'warning',
      icon: 'conflict',
      pillText: '#88 · Conflict',
    })

    expect(
      formatGitPrPillPresentation(
        makeBase({
          state: 'pr_closed',
          pr: {
            number: 412,
            url: 'https://github.com/org/repo/pull/412',
            title: 'old',
            state: 'closed',
            isDraft: false,
            baseBranch: 'main',
            headBranch: 'feat/demo',
            headSha: 'abc',
            mergeable: null,
            mergeStateStatus: null,
            reviewDecision: null,
            canMerge: false,
            ciStatus: 'none',
            checks: [],
            checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
            mergedAt: null,
          },
        }),
        t,
      ),
    ).toMatchObject({
      tone: 'closed',
      icon: 'prClosed',
      pillText: '#412 · Closed',
      strikeThrough: true,
    })
  })

  it('does not falsely claim CI passed when 0 checks exist and PR cannot merge yet', () => {
    expect(
      formatGitPrPillPresentation(
        makeBase({
          state: 'pr_open_ready',
          pr: {
            number: 431,
            url: 'https://github.com/org/repo/pull/431',
            title: 'just created',
            state: 'open',
            isDraft: false,
            baseBranch: 'main',
            headBranch: 'feat/demo',
            headSha: 'abc',
            mergeable: 'UNKNOWN',
            mergeStateStatus: 'UNKNOWN',
            reviewDecision: null,
            canMerge: false,
            ciStatus: 'none',
            checks: [],
            checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
            mergedAt: null,
          },
        }),
        t,
      ),
    ).toMatchObject({
      tone: 'neutral',
      pillText: '#431 · Open',
    })

    expect(
      formatGitPrPillPresentation(
        makeBase({
          state: 'pr_open_ready',
          pr: {
            number: 432,
            url: 'https://github.com/org/repo/pull/432',
            title: 'awaiting review',
            state: 'open',
            isDraft: false,
            baseBranch: 'main',
            headBranch: 'feat/demo',
            headSha: 'abc',
            mergeable: 'MERGEABLE',
            mergeStateStatus: 'BLOCKED',
            reviewDecision: 'REVIEW_REQUIRED',
            canMerge: false,
            ciStatus: 'none',
            checks: [],
            checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
            mergedAt: null,
          },
        }),
        t,
      ),
    ).toMatchObject({
      tone: 'info',
      pillText: '#432 · In review',
    })
  })

  it('builds distinct Fix CI, Resolve Conflict, and Address Review prompts for Harness sessions', () => {
    const failedStatus = makeBase({
      state: 'pr_ci_failed',
      pr: {
        number: 430,
        url: 'https://github.com/org/repo/pull/430',
        title: 'fix',
        state: 'open',
        isDraft: false,
        baseBranch: 'main',
        headBranch: 'feat/demo',
        headSha: 'abc',
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'UNSTABLE',
        reviewDecision: null,
        canMerge: false,
        ciStatus: 'failing',
        checks: [],
        checksSummary: { total: 2, passed: 1, failed: 1, pending: 0, failedNames: ['check:desktop'] },
        mergedAt: null,
      },
    })
    const conflictStatus = makeBase({
      state: 'pr_open_conflict',
      pr: {
        ...failedStatus.pr!,
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
        ciStatus: 'passing',
      },
    })
    const reviewStatus = makeBase({
      state: 'pr_open_conflict',
      pr: {
        ...failedStatus.pr!,
        number: 88,
        url: 'https://github.com/org/repo/pull/88',
        mergeable: 'MERGEABLE',
        mergeStateStatus: 'BLOCKED',
        reviewDecision: 'CHANGES_REQUESTED',
        ciStatus: 'passing',
      },
    })

    expect(buildFixCiPrompt(failedStatus, t)).toBe(
      'Fix #430 (https://github.com/org/repo/pull/430): check:desktop',
    )
    expect(buildResolveConflictPrompt(conflictStatus, t)).toBe(
      'Rebase #430 (https://github.com/org/repo/pull/430) onto main',
    )
    expect(buildAddressReviewPrompt(conflictStatus, t)).toBeNull()
    expect(buildResolveConflictPrompt(reviewStatus, t)).toBeNull()
    expect(buildAddressReviewPrompt(reviewStatus, t)).toBe(
      'Address review #88 (https://github.com/org/repo/pull/88)',
    )
  })
})
