import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { describe, expect, it, vi } from 'vitest'
import type { SessionGitPrStatus } from '@/api/sessions'
import type { TranslationKey } from '@/i18n'
import { SidebarGitPrPopover } from './SidebarGitPrPopover'

const openExternalMock = vi.hoisted(() => vi.fn())
const copyMock = vi.hoisted(() => vi.fn().mockResolvedValue(true))

vi.mock('@/lib/docsLinks', () => ({
  openExternalHttpUrl: openExternalMock,
}))

vi.mock('@/lib/clipboard', () => ({
  copyTextToClipboard: copyMock,
}))

const t = (key: TranslationKey, params?: Record<string, string | number>) => {
  const dict: Partial<Record<TranslationKey, string>> = {
    'sidebar.gitPr.detailsTitle': 'Git & PR details',
    'sidebar.gitPr.copyBranch': 'Copy branch name',
    'sidebar.gitPr.copyWorktreePath': 'Copy worktree path',
    'sidebar.worktree': 'worktree',
    'common.copied': 'Copied',
    'sidebar.gitPr.refresh': 'Refresh Git & PR status',
    'sidebar.gitPr.ciFailed': 'CI failed',
    'sidebar.gitPr.ciFailedCount': 'CI failed ({count})',
    'sidebar.gitPr.checksCount': '{passed}/{total} checks',
    'sidebar.gitPr.fixCiAction': 'Fix CI with Agent',
    'sidebar.gitPr.resolveConflictAction': 'Resolve conflict',
    'sidebar.gitPr.addressReviewAction': 'Address review',
    'sidebar.gitPr.openPr': 'Open PR',
    'sidebar.gitPr.openCheckLog': 'Open {name} check log',
    'sidebar.gitPr.merged': 'Merged',
    'sidebar.gitPr.cleanUpHint': 'Clean',
    'sidebar.gitPr.conflict': 'Conflict',
    'sidebar.gitPr.changesRequested': 'Changes requested',
    'sidebar.archiveSession': 'Archive session',
    'sidebar.gitPr.dirtyFiles': '{count} uncommitted',
    'sidebar.gitPr.commitsAhead': '{count} ahead',
  }
  const raw = dict[key] ?? key
  if (!params) return raw
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    raw,
  )
}

const ANCHOR = { top: 100, right: 270, bottom: 120, left: 40 }

function makeStatus(overrides: Partial<SessionGitPrStatus> = {}): SessionGitPrStatus {
  return {
    sessionId: 's1',
    workDir: '/repo/wt',
    isGitRepo: true,
    branch: 'fix/lan-stall',
    defaultBranch: 'main',
    isDefaultBranch: false,
    isDetachedHead: false,
    headSha: 'abc123',
    dirtyFiles: 0,
    ahead: 0,
    behind: 0,
    mergedLocally: false,
    repoFullName: 'NanmiCoder/cc-haha',
    state: 'pr_ci_failed',
    pr: {
      number: 430,
      url: 'https://github.com/NanmiCoder/cc-haha/pull/430',
      title: 'fix(workspace): avoid blocking watch init',
      state: 'open',
      isDraft: false,
      baseBranch: 'main',
      headBranch: 'fix/lan-stall',
      headSha: 'abc123',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'UNSTABLE',
      reviewDecision: 'APPROVED',
      canMerge: false,
      ciStatus: 'failing',
      checks: [
        { name: 'check:desktop', status: 'failing', detailsUrl: 'https://github.com/NanmiCoder/cc-haha/runs/1', workflow: 'CI' },
        { name: 'check:server', status: 'passing', detailsUrl: 'https://github.com/NanmiCoder/cc-haha/runs/2', workflow: 'CI' },
      ],
      checksSummary: {
        total: 2,
        passed: 1,
        failed: 1,
        pending: 0,
        failedNames: ['check:desktop'],
      },
      mergedAt: null,
    },
    updatedAt: 1000,
    ghAvailable: true,
    ...overrides,
  }
}

describe('SidebarGitPrPopover', () => {
  it('shows failing checks and wires Fix CI, Open PR, and Refresh actions', () => {
    const onDismiss = vi.fn()
    const onRefresh = vi.fn()
    const onFixCi = vi.fn()

    render(
      <SidebarGitPrPopover
        open
        sessionTitle="LAN workspace stall fix"
        status={makeStatus()}
        anchorRect={ANCHOR}
        onDismiss={onDismiss}
        onRefresh={onRefresh}
        onFixCi={onFixCi}
        t={t}
      />,
    )

    expect(screen.getByRole('dialog', { name: 'Git & PR details' })).toBeInTheDocument()
    expect(screen.getByText('fix/lan-stall')).toBeInTheDocument()
    expect(screen.getByText('check:desktop')).toBeInTheDocument()
    expect(screen.getByText('1/2 checks')).toBeInTheDocument()

    // Each check row exposes a distinct accessible IconButton label rather than duplicate "Open PR" labels.
    fireEvent.click(screen.getByRole('button', { name: 'Open check:desktop check log' }))
    expect(openExternalMock).toHaveBeenCalledWith('https://github.com/NanmiCoder/cc-haha/runs/1')

    fireEvent.click(screen.getByRole('button', { name: 'Refresh Git & PR status' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Fix CI with Agent' }))
    expect(onFixCi).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('offers Archive session for merged PRs and disables it when session is busy', () => {
    const onArchiveSession = vi.fn()
    const onDismiss = vi.fn()

    const { rerender } = render(
      <SidebarGitPrPopover
        open
        sessionTitle="Merged task"
        status={makeStatus({
          state: 'pr_merged',
          pr: {
            ...makeStatus().pr!,
            number: 419,
            state: 'merged',
            ciStatus: 'none',
            checks: [],
            checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
          },
        })}
        anchorRect={ANCHOR}
        canArchive={false}
        onDismiss={onDismiss}
        onRefresh={vi.fn()}
        onArchiveSession={onArchiveSession}
        t={t}
      />,
    )

    expect(screen.getByRole('button', { name: 'Archive session' })).toBeDisabled()

    rerender(
      <SidebarGitPrPopover
        open
        sessionTitle="Merged task"
        status={makeStatus({
          state: 'pr_merged',
          pr: {
            ...makeStatus().pr!,
            number: 419,
            state: 'merged',
            ciStatus: 'none',
            checks: [],
            checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
          },
        })}
        anchorRect={ANCHOR}
        canArchive
        onDismiss={onDismiss}
        onRefresh={vi.fn()}
        onArchiveSession={onArchiveSession}
        t={t}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Archive session' }))
    expect(onArchiveSession).toHaveBeenCalledTimes(1)
  })

  it('shows Address review instead of Resolve conflict for CHANGES_REQUESTED PRs and dismisses on nested scroll or resize', () => {
    const onDismiss = vi.fn()
    const onResolveConflict = vi.fn()
    const onAddressReview = vi.fn()

    render(
      <div>
        <div data-testid="nested-scroller" />
        <SidebarGitPrPopover
          open
          sessionTitle="Review feedback task"
          status={makeStatus({
            state: 'pr_open_conflict',
            pr: {
              ...makeStatus().pr!,
              number: 88,
              mergeable: 'MERGEABLE',
              mergeStateStatus: 'BLOCKED',
              reviewDecision: 'CHANGES_REQUESTED',
              ciStatus: 'passing',
              checks: [],
              checksSummary: { total: 1, passed: 1, failed: 0, pending: 0, failedNames: [] },
            },
          })}
          anchorRect={ANCHOR}
          onDismiss={onDismiss}
          onRefresh={vi.fn()}
          onResolveConflict={onResolveConflict}
          onAddressReview={onAddressReview}
          t={t}
        />
      </div>,
    )

    expect(screen.queryByRole('button', { name: 'Resolve conflict' })).not.toBeInTheDocument()
    const addressBtn = screen.getByRole('button', { name: 'Address review' })
    fireEvent.click(addressBtn)
    expect(onAddressReview).toHaveBeenCalledTimes(1)
    expect(onResolveConflict).not.toHaveBeenCalled()

    // Capture-phase scroll inside a nested container and window resize both dismiss the popover.
    fireEvent.scroll(screen.getByTestId('nested-scroller'))
    fireEvent.resize(window)
    expect(onDismiss).toHaveBeenCalledTimes(3)
  })

  it('displays uncommitted file and ahead commit counts for local branches inside the popover card', () => {
    render(
      <SidebarGitPrPopover
        open
        sessionTitle="Fix README Image Display Bug"
        status={makeStatus({
          branch: 'main',
          defaultBranch: 'main',
          isDefaultBranch: true,
          dirtyFiles: 10,
          ahead: 28,
          state: 'branch_local',
          pr: null,
        })}
        anchorRect={ANCHOR}
        onDismiss={vi.fn()}
        onRefresh={vi.fn()}
        t={t}
      />,
    )

    expect(screen.getByText('10 uncommitted')).toBeInTheDocument()
    expect(screen.getByText('28 ahead')).toBeInTheDocument()
    expect(screen.queryByTestId('sidebar-git-pr-popover-worktree')).not.toBeInTheDocument()
  })

  it('displays worktree metadata and path copy action inside the popover even for a clean default-branch worktree', async () => {
    copyMock.mockClear()
    const worktreePath = '/workspace/alpha/.claude/worktrees/desktop-main-65a5d856'
    render(
      <SidebarGitPrPopover
        open
        sessionTitle="Migrate AgentTeams Features"
        status={makeStatus({
          workDir: worktreePath,
          branch: 'main',
          defaultBranch: 'main',
          isDefaultBranch: true,
          dirtyFiles: 0,
          ahead: 0,
          state: 'default_clean',
          pr: null,
        })}
        worktree={{
          name: 'desktop-main-65a5d856',
          path: worktreePath,
        }}
        anchorRect={ANCHOR}
        onDismiss={vi.fn()}
        onRefresh={vi.fn()}
        t={t}
      />,
    )

    const worktreeRow = screen.getByTestId('sidebar-git-pr-popover-worktree')
    expect(worktreeRow).toHaveTextContent('worktree')
    expect(worktreeRow).toHaveTextContent('desktop-main-65a5d856')
    fireEvent.click(screen.getByRole('button', { name: 'Copy worktree path' }))
    await waitFor(() => expect(copyMock).toHaveBeenCalledWith(worktreePath))
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument()
  })
})
