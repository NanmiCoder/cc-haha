import { fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { describe, expect, it, vi } from 'vitest'
import { SidebarSessionCard } from './SidebarSessionCard'
import type { SessionGitPrStatus } from '@/api/sessions'
import type { SessionListItem } from '@/types/session'
import type { TranslationKey } from '@/i18n'

vi.mock('@/components/tasks/SessionScheduleMark', () => ({
  SessionScheduleMark: () => null,
}))

const t = (key: TranslationKey, params?: Record<string, string | number>) => {
  const dict: Partial<Record<TranslationKey, string>> = {
    'tabs.untitled': 'Untitled',
    'sidebar.worktree': 'worktree',
    'sidebar.missingDir': 'Directory missing',
    'sidebar.sessionRunning': 'Session running',
    'sidebar.sessionNeedsAttention': 'Waiting for your approval',
    'sidebar.sessionStatus.attention': 'Needs you',
    'sidebar.pinnedSessions': 'Pinned',
    'session.lastUpdated': 'last updated {time}',
    'tasks.moreActions': 'More actions',
    'sidebar.gitPr.draft': 'Draft',
    'sidebar.gitPr.ciRunning': 'CI {passed}/{total}',
    'sidebar.gitPr.ciPending': 'CI running',
    'sidebar.gitPr.ciFailed': 'CI failed',
    'sidebar.gitPr.ciFailedCount': 'CI failed ({count})',
    'sidebar.gitPr.ciPassing': 'CI passed',
    'sidebar.gitPr.readyToMerge': 'Ready',
    'sidebar.gitPr.conflict': 'Conflict',
    'sidebar.gitPr.changesRequested': 'Changes requested',
    'sidebar.gitPr.merged': 'Merged',
    'sidebar.gitPr.mergedInto': 'Merged into {branch}',
    'sidebar.gitPr.closed': 'Closed',
    'sidebar.gitPr.localBranch': 'Local branch',
    'sidebar.gitPr.localMergedTag': 'Local',
    'sidebar.gitPr.cleanUpHint': 'Clean',
    'sidebar.gitPr.detailsTitle': 'Git & PR details',
  }
  const raw = dict[key] ?? key
  if (!params) return raw
  return Object.entries(params).reduce(
    (text, [name, value]) => text.replaceAll(`{${name}}`, String(value)),
    raw,
  )
}

function makeSession(overrides: Partial<SessionListItem> = {}): SessionListItem {
  return {
    id: 'session-1',
    title: 'Fix sidebar layout',
    createdAt: new Date(Date.now() - 30 * 60_000).toISOString(),
    modifiedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    messageCount: 3,
    projectPath: '/workspace/alpha',
    projectRoot: '/workspace/alpha',
    workDir: '/workspace/alpha',
    workDirExists: true,
    ...overrides,
  }
}

describe('SidebarSessionCard', () => {
  it('renders a compact project thread card without a metadata row when empty', () => {
    const onClick = vi.fn()
    const onOpenMenu = vi.fn()
    render(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="project"
          isActive
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          onClick={onClick}
          onContextMenu={vi.fn()}
          onOpenMenu={onOpenMenu}
          t={t}
        />
      </div>,
    )

    const row = screen.getByRole('button', { name: /Fix sidebar layout/ })
    expect(row).toHaveClass('pl-8', 'sidebar-session-row--active', 'v6c-raised')
    expect(row).not.toHaveClass('v6c-active-bar')
    expect(within(row).queryByText('worktree')).not.toBeInTheDocument()
    expect(within(row).queryByText('Directory missing')).not.toBeInTheDocument()

    // Hover action swap trigger uses Safari 15-safe focus-within and opens menu without firing row click.
    const more = screen.getByRole('button', { name: 'More actions' })
    expect(more.parentElement).toHaveClass('group-hover/session-row:opacity-100', 'group-focus-within/session-row:opacity-100')
    expect(more.parentElement?.className).not.toContain('has-[')
    fireEvent.click(more)
    expect(onOpenMenu).toHaveBeenCalledTimes(1)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('expands the adaptive metadata row for worktree and missing-directory sessions in task view', () => {
    render(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession({
            workDir: '/workspace/alpha/.claude/worktrees/ui-texture',
            workDirExists: false,
            workspaceState: 'missing',
          })}
          variant="task"
          workspaceLabel="alpha"
          isActive={false}
          isSelected={false}
          isRunning
          needsAttention={false}
          isBatchMode={false}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )

    const row = screen.getByRole('button', { name: /^Fix sidebar layout/ })
    expect(within(row).getByText('alpha')).toBeInTheDocument()
    const worktreeBadge = within(row).getByTestId('sidebar-worktree-badge')
    expect(worktreeBadge).toHaveTextContent('worktree')
    expect(within(worktreeBadge).getByText('worktree')).not.toHaveClass('sr-only')
    expect(within(row).getByText('ui-texture')).toBeInTheDocument()
    expect(within(row).getByText('Directory missing')).toBeInTheDocument()
    expect(within(row).getByLabelText('Session running')).toBeInTheDocument()
  })

  it('keeps the attention badge visible without mounting a competing hover swap button', () => {
    render(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="project"
          isActive={false}
          isSelected={false}
          isRunning
          needsAttention
          isBatchMode={false}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          onOpenMenu={vi.fn()}
          t={t}
        />
      </div>,
    )

    expect(screen.getByLabelText('Waiting for your approval')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument()
  })

  it('shows a subtle Antigravity badge only on antigravity-acp sessions', () => {
    const { rerender } = render(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession({ runtimeProviderId: null })}
          variant="project"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    expect(screen.queryByTestId('sidebar-antigravity-badge')).not.toBeInTheDocument()

    rerender(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession({ runtimeProviderId: 'antigravity-acp' })}
          variant="project"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    expect(screen.getByTestId('sidebar-antigravity-badge')).toBeInTheDocument()
  })

  it('shows a subtle pin indicator when isPinned is true in both task and project variants', () => {
    const { rerender } = render(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="task"
          workspaceLabel="alpha"
          isPinned={false}
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    expect(screen.queryByTestId('sidebar-pinned-badge')).not.toBeInTheDocument()

    rerender(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="task"
          workspaceLabel="alpha"
          isPinned
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    expect(screen.getByTestId('sidebar-pinned-badge')).toHaveAttribute('title', 'Pinned')

    rerender(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="project"
          isPinned
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    expect(screen.getByTestId('sidebar-pinned-badge')).toBeInTheDocument()
  })

  it('renders Option A inline Git/PR status pills for branch, merged, CI failed, and hides clean default branch', () => {
    const baseStatus: SessionGitPrStatus = {
      sessionId: 'session-1',
      workDir: '/workspace/alpha',
      isGitRepo: true,
      branch: 'main',
      defaultBranch: 'main',
      isDefaultBranch: true,
      isDetachedHead: false,
      headSha: 'abc123',
      dirtyFiles: 0,
      ahead: 0,
      behind: 0,
      mergedLocally: false,
      repoFullName: 'NanmiCoder/cc-haha',
      state: 'default_clean',
      pr: null,
      updatedAt: 1_000,
      ghAvailable: true,
    }
    const onHoverStart = vi.fn()
    const onHoverEnd = vi.fn()
    const onOpenPopover = vi.fn()
    const onRowClick = vi.fn()

    // 1. Clean default branch renders no pill
    const { rerender } = render(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="project"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          gitPrStatus={baseStatus}
          onGitPrHoverStart={onHoverStart}
          onGitPrHoverEnd={onHoverEnd}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    expect(screen.queryByTestId('sidebar-git-pr-pill')).not.toBeInTheDocument()

    // 2. Local feature branch shows branch name without inline dirty/ahead counters (shown in popover instead)
    rerender(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="project"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          gitPrStatus={{
            ...baseStatus,
            branch: 'feat/sidebar-pr',
            isDefaultBranch: false,
            dirtyFiles: 2,
            ahead: 1,
            state: 'branch_local',
          }}
          onGitPrHoverStart={onHoverStart}
          onGitPrHoverEnd={onHoverEnd}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    const branchPill = screen.getByTestId('sidebar-git-pr-pill')
    expect(branchPill).toHaveAttribute('data-git-pr-state', 'branch_local')
    expect(within(branchPill).getByText('feat/sidebar-pr')).toBeInTheDocument()
    expect(within(branchPill).queryByTestId('sidebar-git-pr-secondary')).not.toBeInTheDocument()
    expect(within(branchPill).queryByText(/●|↑/)).not.toBeInTheDocument()

    // 3. CI failed shows PR number + failing check count and triggers hover popover callbacks
    rerender(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="project"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          gitPrStatus={{
            ...baseStatus,
            branch: 'fix/lan-stall',
            isDefaultBranch: false,
            state: 'pr_ci_failed',
            pr: {
              number: 430,
              url: 'https://github.com/NanmiCoder/cc-haha/pull/430',
              title: 'fix: lan stall',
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
              checks: [],
              checksSummary: { total: 4, passed: 2, failed: 2, pending: 0, failedNames: ['check:desktop', 'typecheck'] },
              mergedAt: null,
            },
          }}
          onGitPrHoverStart={onHoverStart}
          onGitPrHoverEnd={onHoverEnd}
          onGitPrOpenPopover={onOpenPopover}
          onClick={onRowClick}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    const ciFailPill = screen.getByTestId('sidebar-git-pr-pill')
    expect(ciFailPill).toHaveAttribute('data-git-pr-state', 'pr_ci_failed')
    expect(within(ciFailPill).getByText('#430')).toBeInTheDocument()
    expect(within(ciFailPill).getByText('CI failed (2)')).toBeInTheDocument()
    fireEvent.mouseEnter(ciFailPill)
    expect(onHoverStart).toHaveBeenCalledTimes(1)
    fireEvent.mouseLeave(ciFailPill)
    expect(onHoverEnd).toHaveBeenCalledTimes(1)

    // Keyboard & touch sibling details button opens popover without firing row selection or nesting buttons.
    const detailsTrigger = screen.getByTestId('sidebar-git-pr-details-trigger')
    expect(detailsTrigger).toHaveAttribute('aria-haspopup', 'dialog')
    expect(detailsTrigger.closest('button')).toBe(detailsTrigger)
    fireEvent.click(detailsTrigger)
    expect(onOpenPopover).toHaveBeenCalledTimes(1)
    expect(onRowClick).not.toHaveBeenCalled()

    // 4. Merged PR shows #number · Merged + Clean hint
    rerender(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={makeSession()}
          variant="project"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          gitPrStatus={{
            ...baseStatus,
            branch: 'fix/density',
            isDefaultBranch: false,
            state: 'pr_merged',
            pr: {
              number: 419,
              url: 'https://github.com/NanmiCoder/cc-haha/pull/419',
              title: 'fix: density',
              state: 'merged',
              isDraft: false,
              baseBranch: 'main',
              headBranch: 'fix/density',
              headSha: 'abc123',
              mergeable: null,
              mergeStateStatus: null,
              reviewDecision: null,
              canMerge: false,
              ciStatus: 'none',
              checks: [],
              checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
              mergedAt: '2026-12-04T14:18:00Z',
            },
          }}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    const mergedPill = screen.getByTestId('sidebar-git-pr-pill')
    expect(mergedPill).toHaveAttribute('data-git-pr-state', 'pr_merged')
    expect(within(mergedPill).getByText('#419 · Merged')).toBeInTheDocument()
    expect(within(mergedPill).getByText('Clean')).toBeInTheDocument()
  })

  it('keeps the visible worktree badge alongside branch and PR pills across clean, dirty, and PR states', () => {
    const worktreeSession = makeSession({
      workDir: '/workspace/alpha/.claude/worktrees/desktop-main-65a5d856',
    })
    const baseStatus: SessionGitPrStatus = {
      sessionId: 'session-1',
      workDir: '/workspace/alpha/.claude/worktrees/desktop-main-65a5d856',
      isGitRepo: true,
      branch: 'main',
      defaultBranch: 'main',
      isDefaultBranch: true,
      isDetachedHead: false,
      headSha: 'abc123',
      dirtyFiles: 0,
      ahead: 0,
      behind: 0,
      mergedLocally: false,
      repoFullName: 'NanmiCoder/cc-haha',
      state: 'default_clean',
      pr: null,
      updatedAt: 1_000,
      ghAvailable: true,
    }
    const onHoverStart = vi.fn()
    const onHoverEnd = vi.fn()
    const onOpenPopover = vi.fn()

    // 1. Clean worktree on main still shows both the worktree badge and the branch pill + details trigger
    const { rerender } = render(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={worktreeSession}
          variant="task"
          workspaceLabel="alpha"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          gitPrStatus={baseStatus}
          onGitPrHoverStart={onHoverStart}
          onGitPrHoverEnd={onHoverEnd}
          onGitPrOpenPopover={onOpenPopover}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )

    const worktreeBadge = screen.getByTestId('sidebar-worktree-badge')
    expect(worktreeBadge).toHaveTextContent('worktree')
    expect(worktreeBadge).toHaveAttribute('title', 'worktree · desktop-main-65a5d856')
    const cleanBranchPill = screen.getByTestId('sidebar-git-pr-pill')
    expect(cleanBranchPill).toHaveAttribute('data-git-pr-state', 'default_clean')
    expect(within(cleanBranchPill).getByText('main')).toBeInTheDocument()
    expect(screen.getByTestId('sidebar-git-pr-details-trigger')).toBeInTheDocument()

    // Hovering the worktree badge itself triggers the popover preview callbacks.
    fireEvent.mouseEnter(worktreeBadge)
    expect(onHoverStart).toHaveBeenCalledTimes(1)
    fireEvent.mouseLeave(worktreeBadge)
    expect(onHoverEnd).toHaveBeenCalledTimes(1)

    // 2. Dirty/ahead worktree on main preserves both badges without inline ●/↑ counters
    rerender(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={worktreeSession}
          variant="task"
          workspaceLabel="alpha"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          gitPrStatus={{
            ...baseStatus,
            dirtyFiles: 10,
            ahead: 28,
            state: 'branch_local',
          }}
          onGitPrHoverStart={onHoverStart}
          onGitPrHoverEnd={onHoverEnd}
          onGitPrOpenPopover={onOpenPopover}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    expect(screen.getByTestId('sidebar-worktree-badge')).toHaveTextContent('worktree')
    const dirtyBranchPill = screen.getByTestId('sidebar-git-pr-pill')
    expect(within(dirtyBranchPill).getByText('main')).toBeInTheDocument()
    expect(within(dirtyBranchPill).queryByTestId('sidebar-git-pr-secondary')).not.toBeInTheDocument()

    // 3. Worktree with an open PR still displays the worktree badge next to the PR pill
    rerender(
      <div className="group/session-row relative mb-px">
        <SidebarSessionCard
          session={worktreeSession}
          variant="task"
          workspaceLabel="alpha"
          isActive={false}
          isSelected={false}
          isRunning={false}
          needsAttention={false}
          isBatchMode={false}
          gitPrStatus={{
            ...baseStatus,
            branch: 'fix/lan-stall',
            isDefaultBranch: false,
            state: 'pr_ci_failed',
            pr: {
              number: 430,
              url: 'https://github.com/NanmiCoder/cc-haha/pull/430',
              title: 'fix: lan stall',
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
              checks: [],
              checksSummary: { total: 4, passed: 2, failed: 2, pending: 0, failedNames: ['check:desktop', 'typecheck'] },
              mergedAt: null,
            },
          }}
          onGitPrHoverStart={onHoverStart}
          onGitPrHoverEnd={onHoverEnd}
          onGitPrOpenPopover={onOpenPopover}
          onClick={vi.fn()}
          onContextMenu={vi.fn()}
          t={t}
        />
      </div>,
    )
    expect(screen.getByTestId('sidebar-worktree-badge')).toHaveTextContent('worktree')
    const prPill = screen.getByTestId('sidebar-git-pr-pill')
    expect(within(prPill).getByText('#430')).toBeInTheDocument()
    expect(within(prPill).getByText('CI failed (2)')).toBeInTheDocument()
  })
})
