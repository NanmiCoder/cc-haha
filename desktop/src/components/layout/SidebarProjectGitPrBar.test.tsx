import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { describe, expect, it, vi } from 'vitest'
import type { SessionGitPrStatus } from '@/api/sessions'
import type { TranslationKey } from '@/i18n'
import { SidebarProjectGitPrBar } from './SidebarProjectGitPrBar'

const t = (key: TranslationKey, params?: Record<string, string | number>) => {
  const dict: Partial<Record<TranslationKey, string>> = {
    'sidebar.gitPr.ciRunning': 'CI {passed}/{total}',
    'sidebar.gitPr.ciPending': 'CI running',
    'sidebar.gitPr.merged': 'Merged',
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

function makeStatus(overrides: Partial<SessionGitPrStatus> = {}): SessionGitPrStatus {
  return {
    sessionId: 's1',
    workDir: '/workspace/cc-haha',
    isGitRepo: true,
    branch: 'release/v0.9.5',
    defaultBranch: 'main',
    isDefaultBranch: false,
    isDetachedHead: false,
    headSha: 'abc1234',
    dirtyFiles: 0,
    ahead: 0,
    behind: 0,
    mergedLocally: false,
    repoFullName: 'NanmiCoder/cc-haha',
    state: 'pr_open_pending',
    pr: {
      number: 2166,
      url: 'https://github.com/NanmiCoder/cc-haha/pull/2166',
      title: 'release: v0.9.5',
      state: 'open',
      isDraft: false,
      baseBranch: 'main',
      headBranch: 'release/v0.9.5',
      headSha: 'abc1234',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'BLOCKED',
      reviewDecision: null,
      canMerge: false,
      ciStatus: 'pending',
      checks: [],
      checksSummary: { total: 20, passed: 5, failed: 0, pending: 15, failedNames: [] },
      mergedAt: null,
    },
    updatedAt: 2_000,
    ghAvailable: true,
    ...overrides,
  }
}

describe('SidebarProjectGitPrBar', () => {
  it('renders nothing for default_clean main workspace', () => {
    const { container } = render(
      <SidebarProjectGitPrBar
        status={makeStatus({ branch: 'main', isDefaultBranch: true, state: 'default_clean', pr: null })}
        t={t}
      />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('renders the project-level PR pill, handles hover/click triggers, and uses type="button"', () => {
    const onHoverStart = vi.fn()
    const onHoverEnd = vi.fn()
    const onOpenPopover = vi.fn()

    render(
      <SidebarProjectGitPrBar
        status={makeStatus()}
        onHoverStart={onHoverStart}
        onHoverEnd={onHoverEnd}
        onOpenPopover={onOpenPopover}
        t={t}
      />,
    )

    const pill = screen.getByTestId('sidebar-git-pr-pill')
    expect(pill).toHaveAttribute('type', 'button')
    expect(pill).toHaveAttribute('data-git-pr-state', 'pr_open_pending')
    expect(pill).toHaveTextContent('#2166')
    expect(screen.getByTestId('sidebar-git-pr-secondary')).toHaveTextContent('CI 5/20')

    fireEvent.mouseEnter(pill)
    expect(onHoverStart).toHaveBeenCalledTimes(1)
    fireEvent.mouseLeave(pill)
    expect(onHoverEnd).toHaveBeenCalledTimes(1)

    fireEvent.click(pill)
    expect(onOpenPopover).toHaveBeenCalledTimes(1)

    const detailsTrigger = screen.getByTestId('sidebar-git-pr-details-trigger')
    expect(detailsTrigger).toHaveAccessibleName('Git & PR details')
    fireEvent.click(detailsTrigger)
    expect(onOpenPopover).toHaveBeenCalledTimes(2)
  })

  it('suppresses per-session cleanUpHint on merged PRs at project scope', () => {
    render(
      <SidebarProjectGitPrBar
        status={makeStatus({
          state: 'pr_merged',
          dirtyFiles: 0,
          pr: { ...makeStatus().pr!, state: 'merged', ciStatus: 'none' },
        })}
        t={t}
      />,
    )

    expect(screen.getByTestId('sidebar-git-pr-pill')).toHaveTextContent('#2166 · Merged')
    expect(screen.queryByTestId('sidebar-git-pr-secondary')).not.toBeInTheDocument()
  })

  it('disables trigger interactions in batch mode', () => {
    const onHoverStart = vi.fn()
    const onOpenPopover = vi.fn()

    render(
      <SidebarProjectGitPrBar
        status={makeStatus()}
        disabled
        onHoverStart={onHoverStart}
        onOpenPopover={onOpenPopover}
        t={t}
      />,
    )

    const pill = screen.getByTestId('sidebar-git-pr-pill')
    expect(pill).toBeDisabled()
    fireEvent.mouseEnter(pill)
    expect(onHoverStart).not.toHaveBeenCalled()
    expect(screen.queryByTestId('sidebar-git-pr-details-trigger')).not.toBeInTheDocument()
  })
})
