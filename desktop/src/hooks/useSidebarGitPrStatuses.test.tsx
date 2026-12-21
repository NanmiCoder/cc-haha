import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionGitPrStatus } from '@/api/sessions'
import { useGitPrStatusStore } from '@/stores/gitPrStatusStore'
import { computeGitPrPollIntervalMs, useSidebarGitPrStatuses } from './useSidebarGitPrStatuses'

const getGitPrStatusesMock = vi.hoisted(() => vi.fn())

vi.mock('@/api/sessions', () => ({
  sessionsApi: {
    getGitPrStatuses: getGitPrStatusesMock,
  },
}))

function makeStatus(
  sessionId: string,
  state: SessionGitPrStatus['state'],
  updatedAt = 1_000,
): SessionGitPrStatus {
  return {
    sessionId,
    workDir: `/repo/${sessionId}`,
    isGitRepo: true,
    branch: 'feat/test',
    defaultBranch: 'main',
    isDefaultBranch: false,
    isDetachedHead: false,
    headSha: 'abc123',
    dirtyFiles: 0,
    ahead: 0,
    behind: 0,
    mergedLocally: state === 'branch_merged_local',
    repoFullName: 'org/repo',
    state,
    pr: null,
    updatedAt,
    ghAvailable: true,
  }
}

describe('computeGitPrPollIntervalMs', () => {
  it('selects 20s when any visible session has pending CI, 60s for open PRs, 90s otherwise', () => {
    expect(
      computeGitPrPollIntervalMs(['s1', 's2'], {
        s1: makeStatus('s1', 'pr_merged'),
        s2: makeStatus('s2', 'pr_open_pending'),
      }),
    ).toBe(20_000)

    expect(
      computeGitPrPollIntervalMs(['s1', 's2'], {
        s1: makeStatus('s1', 'pr_merged'),
        s2: makeStatus('s2', 'pr_ci_failed'),
      }),
    ).toBe(60_000)

    expect(
      computeGitPrPollIntervalMs(['s1', 's2'], {
        s1: makeStatus('s1', 'pr_merged'),
        s2: makeStatus('s2', 'branch_local'),
      }),
    ).toBe(90_000)

    // Newly created PR with UNKNOWN mergeable polls at 20s so CI startup is reflected promptly.
    expect(
      computeGitPrPollIntervalMs(['s1'], {
        s1: {
          ...makeStatus('s1', 'pr_open_ready'),
          pr: {
            number: 12,
            url: 'https://github.com/org/repo/pull/12',
            title: 'new pr',
            state: 'open',
            isDraft: false,
            baseBranch: 'main',
            headBranch: 'feat/test',
            headSha: 'abc123',
            mergeable: 'UNKNOWN',
            mergeStateStatus: 'UNKNOWN',
            reviewDecision: null,
            canMerge: false,
            ciStatus: 'none',
            checks: [],
            checksSummary: { total: 0, passed: 0, failed: 0, pending: 0, failedNames: [] },
            mergedAt: null,
          },
        },
      }),
    ).toBe(20_000)
  })
})

describe('useSidebarGitPrStatuses', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    useGitPrStatusStore.getState().clearStatuses()
    getGitPrStatusesMock.mockReset()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fetches visible session statuses after debounce and forces refresh when a running session becomes idle', async () => {
    getGitPrStatusesMock.mockResolvedValue({
      statuses: {
        s1: makeStatus('s1', 'branch_local', 1_000),
        s2: makeStatus('s2', 'pr_merged', 1_000),
      },
    })

    const { rerender } = renderHook(
      ({ running }: { running: ReadonlySet<string> }) =>
        useSidebarGitPrStatuses({
          sessionIds: ['s1', 's2'],
          activeSessionId: 's1',
          runningSessionIds: running,
          enabled: true,
        }),
      { initialProps: { running: new Set(['s1']) as ReadonlySet<string> } },
    )

    expect(getGitPrStatusesMock).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(150)
      await Promise.resolve()
    })

    expect(getGitPrStatusesMock).toHaveBeenCalledTimes(1)
    expect(getGitPrStatusesMock.mock.calls[0]?.[0]).toEqual(['s1', 's2'])
    expect(useGitPrStatusStore.getState().statusesBySessionId.s2?.state).toBe('pr_merged')

    // Transition s1 from running -> idle triggers an immediate forced refresh for s1.
    getGitPrStatusesMock.mockResolvedValueOnce({
      statuses: {
        s1: makeStatus('s1', 'pr_ci_failed', 2_000),
      },
    })

    await act(async () => {
      rerender({ running: new Set() })
      await Promise.resolve()
    })

    expect(getGitPrStatusesMock).toHaveBeenCalledTimes(2)
    expect(getGitPrStatusesMock.mock.calls[1]?.[0]).toEqual(['s1'])
    expect(getGitPrStatusesMock.mock.calls[1]?.[1]).toEqual({ force: true })
    expect(useGitPrStatusStore.getState().statusesBySessionId.s1?.state).toBe('pr_ci_failed')
  })

  it('refreshes visible sessions on window focus when document is visible', async () => {
    getGitPrStatusesMock.mockResolvedValue({
      statuses: { s1: makeStatus('s1', 'pr_open_ready', 1_000) },
    })

    renderHook(() =>
      useSidebarGitPrStatuses({
        sessionIds: ['s1'],
        activeSessionId: null,
        runningSessionIds: new Set(),
        enabled: true,
      }),
    )

    await act(async () => {
      vi.advanceTimersByTime(150)
      await Promise.resolve()
    })
    expect(getGitPrStatusesMock).toHaveBeenCalledTimes(1)

    await act(async () => {
      vi.advanceTimersByTime(2_500)
      window.dispatchEvent(new Event('focus'))
      await Promise.resolve()
    })
    expect(getGitPrStatusesMock).toHaveBeenCalledTimes(2)
  })

  it('chunks more than 50 session IDs instead of truncating and drops stale responses after clearStatuses', async () => {
    const manyIds = Array.from({ length: 120 }, (_, i) => `sess-${i + 1}`)
    getGitPrStatusesMock.mockImplementation(async (ids: string[]) => ({
      statuses: Object.fromEntries(ids.map((id) => [id, makeStatus(id, 'branch_local', 5_000)])),
    }))

    await useGitPrStatusStore.getState().fetchStatuses(manyIds)

    expect(getGitPrStatusesMock).toHaveBeenCalledTimes(3)
    expect(getGitPrStatusesMock.mock.calls[0]?.[0]).toHaveLength(50)
    expect(getGitPrStatusesMock.mock.calls[1]?.[0]).toHaveLength(50)
    expect(getGitPrStatusesMock.mock.calls[2]?.[0]).toHaveLength(20)
    expect(useGitPrStatusStore.getState().statusesBySessionId['sess-120']?.state).toBe('branch_local')

    // In-flight response settling after clearStatuses() (e.g., server profile switch) must be discarded.
    let resolveStale!: (value: { statuses: Record<string, SessionGitPrStatus> }) => void
    getGitPrStatusesMock.mockImplementationOnce(
      () => new Promise((resolve) => { resolveStale = resolve }),
    )
    const pending = useGitPrStatusStore.getState().fetchStatuses(['old-server-session'])
    useGitPrStatusStore.getState().clearStatuses()
    resolveStale({ statuses: { 'old-server-session': makeStatus('old-server-session', 'pr_merged', 9_000) } })
    await pending

    expect(useGitPrStatusStore.getState().statusesBySessionId['old-server-session']).toBeUndefined()
  })
})
