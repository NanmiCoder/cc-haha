import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { teamPlansApi } from '@/api/teamPlans'
import { useChatStore } from '@/stores/chatStore'
import { useTeamPlanStore } from '@/stores/teamPlanStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useSessionRuntimeStore } from '@/stores/sessionRuntimeStore'
import { useProviderStore } from '@/stores/providerStore'
import { AgentTeamsPlanCard } from './AgentTeamsPlanCard'
import type { TeamPlanRecord } from '../../../../src/shared/teamPlan'

vi.mock('@/api/teamPlans', () => ({ teamPlansApi: { get: vi.fn(), save: vi.fn(), act: vi.fn() } }))
vi.mock('@/components/controls/ModelSelector', () => ({
  ModelSelector: (props: { ariaLabel: string; runtimeSelection: { providerId: string | null; modelId: string; effortLevel?: string; openAIFastMode?: boolean }; onRuntimeSelectionChange: (value: { providerId: string | null; modelId: string; effortLevel?: string; openAIFastMode?: boolean }) => void; onEffortChange?: (level: string) => void; onFastModeChange?: (enabled: boolean) => void; disabled?: boolean; runtimeKey?: string; effortEditable?: boolean; fastModeEditable?: boolean }) => (
    <>
      <button aria-label={props.ariaLabel} disabled={props.disabled} data-runtime-key={props.runtimeKey} onClick={() => props.onRuntimeSelectionChange({ providerId: 'economy', modelId: 'cheap' })}>
        {props.runtimeSelection.providerId ?? 'official'} / {props.runtimeSelection.modelId}
      </button>
      {/* The real selector's effort pill: same runtime, new effort. */}
      {props.effortEditable && (
        <button aria-label={`${props.ariaLabel} effort`} disabled={props.disabled} onClick={() => props.onEffortChange ? props.onEffortChange('low') : props.onRuntimeSelectionChange({ ...props.runtimeSelection, effortLevel: 'low' })}>
          {props.runtimeSelection.effortLevel ?? 'default'}
        </button>
      )}
      {/* The real selector's OpenAI Fast switch, shown only when the picker can persist it. */}
      {props.fastModeEditable && (
        <button aria-label={`${props.ariaLabel} fast`} disabled={props.disabled} onClick={() => props.onFastModeChange
          ? props.onFastModeChange(!props.runtimeSelection.openAIFastMode)
          : props.onRuntimeSelectionChange({ ...props.runtimeSelection, openAIFastMode: !props.runtimeSelection.openAIFastMode })}>
          {props.runtimeSelection.openAIFastMode ? 'fast on' : 'fast off'}
        </button>
      )}
    </>
  ),
}))

function fixture(): TeamPlanRecord {
  return {
    schemaVersion: 1, planId: 'plan', sessionId: 'session', teamName: 'Test team', incarnationId: 'incarnation', revision: 1,
    state: 'review_pending', workDir: '/tmp/fixture', createdAt: 1, updatedAt: 1,
    leaderRuntime: { providerId: 'claude-official', modelId: 'leader' },
    agentCatalog: { engineer: { systemPrompt: 'Engineer', source: 'built-in' }, reviewer: { systemPrompt: 'Review', source: 'userSettings' } },
    members: [
      { id: 'build', name: 'Builder', agentType: 'engineer', prompt: 'Implement', runtime: { providerId: 'fast', modelId: 'small' }, suggestedRuntime: { providerId: 'fast', modelId: 'small' } },
      { id: 'review', name: 'Reviewer', agentType: 'reviewer', prompt: 'Review', runtime: { providerId: 'strong', modelId: 'large' }, suggestedRuntime: { providerId: 'strong', modelId: 'large' } },
    ],
    tasks: [{ id: 'task', subject: 'Implement task', ownerId: 'build', dependencies: [] }],
  }
}

function openAIPlan(options: { builderFast?: boolean; reviewerFast?: boolean; leaderFast?: boolean } = {}): TeamPlanRecord {
  const plan = fixture()
  const runtime = (fast: boolean | undefined) => ({
    providerId: 'openai-official',
    modelId: 'gpt-6-sol',
    ...(fast !== undefined ? { openAIFastMode: fast } : {}),
  })
  plan.leaderRuntime = { providerId: 'openai-official', modelId: 'leader-gpt', ...(options.leaderFast !== undefined ? { openAIFastMode: options.leaderFast } : {}) }
  plan.members[0]!.runtime = runtime(options.builderFast)
  plan.members[0]!.suggestedRuntime = runtime(options.builderFast)
  plan.members[1]!.runtime = runtime(options.reviewerFast)
  plan.members[1]!.suggestedRuntime = runtime(options.reviewerFast)
  return plan
}

beforeEach(() => {
  vi.clearAllMocks()
  useSettingsStore.setState({ locale: 'en' })
  useTeamPlanStore.setState({ bySession: {} })
  useProviderStore.setState({ providers: [] })
  useSessionRuntimeStore.setState({ selections: {} })
  vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: fixture() })
})

async function open() {
  render(<AgentTeamsPlanCard sessionId="session" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Review configuration' }))
}

describe('AgentTeamsPlanCard', () => {
  it('keeps a long team name inside the inherited conversation width', async () => {
    const plan = fixture()
    plan.teamName = 'repository-validation-'.repeat(20)
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan })
    render(<AgentTeamsPlanCard sessionId="session" />)
    const name = await screen.findByRole('heading', { name: plan.teamName })
    expect(name).toHaveClass('truncate')
    expect(name).toHaveAttribute('title', plan.teamName)
    expect(name.closest('section')).toHaveClass('min-w-0', 'max-w-full')
    expect(screen.getByTestId('team-plan-open').parentElement).toHaveClass('flex-wrap')
  })

  it('uses the modal content width for its roster and detail columns', async () => {
    await open()
    const editor = screen.getByRole('dialog').querySelector('.team-plan-editor')!
    expect(editor).toHaveClass('@container')
    const roster = screen.getByRole('navigation')
    const layout = roster.closest('aside')!.parentElement!
    expect(layout).toHaveClass('@min-[760px]:grid-cols-[244px_minmax(0,1fr)]')
    // Detail fields must respond to the remaining column, not the modal width.
    expect(layout.lastElementChild).toHaveClass('@container')
    expect(editor.innerHTML).not.toMatch(/(?:sm|md):grid-cols/)
    const model = screen.getByRole('button', { name: 'Builder · Provider and model' })
    expect(model.parentElement!.parentElement).toHaveClass('@min-[560px]:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]')
  })

  it('focuses one member at a time and preserves edits when navigating the roster', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Builder · Provider and model' }))
    fireEvent.click(screen.getByRole('button', { name: 'Configure Reviewer' }))
    expect(screen.queryByRole('button', { name: 'Builder · Provider and model' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Reviewer · Provider and model' })).toHaveTextContent('strong / large')
    fireEvent.click(screen.getByRole('button', { name: 'Configure Builder' }))
    expect(screen.getByRole('button', { name: 'Builder · Provider and model' })).toHaveTextContent('economy / cheap')
    expect(teamPlansApi.act).not.toHaveBeenCalled()
  })

  it('restores a pending plan with read-only lead and controlled member selection', async () => {
    await open()
    expect(screen.getByText('Lead agent (read-only): Claude official · leader')).toBeInTheDocument()
    expect(screen.getByText('Task complexity: Not provided')).toBeInTheDocument()
    const member = screen.getByRole('button', { name: 'Builder · Provider and model' })
    expect(member).not.toHaveAttribute('data-runtime-key')
    fireEvent.click(member)
    const draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members[0]!.runtime).toEqual({ providerId: 'economy', modelId: 'cheap' })
    expect(draft.members[1]!.runtime.modelId).toBe('large')
    expect(useTeamPlanStore.getState().bySession.session!.plan?.leaderRuntime.modelId).toBe('leader')
    expect(teamPlansApi.save).not.toHaveBeenCalled()
  })

  it('allows task assignment, preset changes, batch model selection and restoration', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Builder · Agent preset' }))
    fireEvent.click(screen.getByRole('option', { name: /reviewer/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Implement task · Assigned member' }))
    fireEvent.click(screen.getByRole('option', { name: /^Reviewer/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Set model for selected members' }))
    let draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.every(member => member.runtime.providerId === 'economy')).toBe(true)
    expect(draft.members[0]!.agentType).toBe('reviewer')
    expect(draft.tasks[0]!.ownerId).toBe('review')
    fireEvent.click(screen.getByRole('button', { name: 'Restore suggested models' }))
    draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.map(member => member.runtime.modelId)).toEqual(['small', 'large'])
  })

  it.each([undefined, 'removed-member'])('shows an unassigned task accurately and blocks approval until assigned (%s)', async ownerId => {
    const plan = fixture()
    plan.tasks[0]!.ownerId = ownerId
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan })
    await open()
    const owner = screen.getByRole('button', { name: 'Implement task · Assigned member' })
    expect(owner).toHaveTextContent('Unassigned')
    expect(screen.getByRole('alert')).toHaveTextContent('Assign this task to a member before approving.')
    expect(screen.getByRole('button', { name: 'Approve and launch' })).toBeDisabled()
    expect(teamPlansApi.act).not.toHaveBeenCalled()
    fireEvent.click(owner)
    fireEvent.click(screen.getByRole('option', { name: /^Reviewer/ }))
    expect(owner).toHaveTextContent('Reviewer')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Approve and launch' })).toBeEnabled()
  })

  it('blocks an old review with an unlaunchable member name and points to revision', async () => {
    const plan = fixture()
    plan.members[0]!.name = 'README Reader'
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan })
    await open()
    expect(screen.getByRole('button', { name: 'Approve and launch' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('README Reader')
    expect(screen.getByRole('alert')).toHaveTextContent('Request a revision')
    expect(teamPlansApi.act).not.toHaveBeenCalled()
  })

  it('follows the current session runtime without switching the lead and falls back to the plan snapshot', async () => {
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Use lead model for selected' }))
    expect(useTeamPlanStore.getState().bySession.session!.draft!.members[0]!.runtime).toEqual(fixture().leaderRuntime)
    const current = { providerId: 'new-provider', modelId: 'new-leader', effortLevel: 'high' as const }
    act(() => { useSessionRuntimeStore.setState({ selections: { session: current } }) })
    expect(screen.getByText('Lead agent (read-only): new-provider · new-leader')).toBeInTheDocument()
    const switchRuntime = vi.spyOn(useChatStore.getState(), 'setSessionRuntime')
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Use lead model for selected' }))
      expect(useTeamPlanStore.getState().bySession.session!.draft!.members.every(member => member.runtime.modelId === 'new-leader' && member.runtime.providerId === 'new-provider' && member.runtime.effortLevel === 'high')).toBe(true)
      expect(useSessionRuntimeStore.getState().selections.session).toBe(current)
      expect(useTeamPlanStore.getState().bySession.session!.plan!.leaderRuntime).toEqual(fixture().leaderRuntime)
      expect(switchRuntime).not.toHaveBeenCalled()
    } finally {
      switchRuntime.mockRestore()
    }
  })

  it('saves before confirming and dismisses the review card and dialog after approval', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Builder · Provider and model' }))
    vi.mocked(teamPlansApi.save).mockResolvedValue({ plan: { ...fixture(), revision: 2 } })
    vi.mocked(teamPlansApi.act).mockResolvedValue({ plan: { ...fixture(), revision: 3, state: 'launching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve and launch' }))
    await waitFor(() => expect(teamPlansApi.act).toHaveBeenCalledOnce())
    expect(vi.mocked(teamPlansApi.act).mock.calls[0]![0].revision).toBe(2)
    expect(screen.queryByRole('button', { name: 'Approve and launch' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Review configuration' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('sets one effort for the selected members without copying a provider or model onto them', async () => {
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Set model for selected members effort' }))
    const draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.map(member => member.runtime)).toEqual([
      { providerId: 'fast', modelId: 'small', effortLevel: 'low' },
      { providerId: 'strong', modelId: 'large', effortLevel: 'low' },
    ])
  })

  it('keeps a member OpenAI Fast choice across member switches and clears it when the provider changes', async () => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: openAIPlan({ builderFast: false }) })
    await open()
    const builderFast = () => screen.getByRole('button', { name: 'Builder · Provider and model fast' })
    expect(builderFast()).toHaveTextContent('fast off')

    fireEvent.click(builderFast())
    expect(useTeamPlanStore.getState().bySession.session!.draft!.members[0]!.runtime).toEqual({
      providerId: 'openai-official', modelId: 'gpt-6-sol', openAIFastMode: true,
    })

    // Navigating away and back re-reads the saved draft, so the switch stays on.
    fireEvent.click(screen.getByRole('button', { name: 'Configure Reviewer' }))
    fireEvent.click(screen.getByRole('button', { name: 'Configure Builder' }))
    expect(builderFast()).toHaveTextContent('fast on')

    // Switching to another provider emits a runtime with no Fast flag, and the
    // draft must not retain the old value.
    fireEvent.click(screen.getByRole('button', { name: 'Builder · Provider and model' }))
    expect(useTeamPlanStore.getState().bySession.session!.draft!.members[0]!.runtime).toEqual({
      providerId: 'economy', modelId: 'cheap',
    })
    expect(builderFast()).toHaveTextContent('fast off')
  })

  it('copies the full runtime including OpenAI Fast when a batch model change is applied', async () => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: openAIPlan({ builderFast: false, reviewerFast: false }) })
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Set model for selected members fast' }))
    const draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.map(member => member.runtime)).toEqual([
      { providerId: 'openai-official', modelId: 'gpt-6-sol', openAIFastMode: true },
      { providerId: 'openai-official', modelId: 'gpt-6-sol', openAIFastMode: true },
    ])
  })

  it('toggles batch OpenAI Fast without copying models or touching non-official members', async () => {
    const plan = openAIPlan({ builderFast: false, reviewerFast: false })
    plan.members[0]!.runtime = { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'low', openAIFastMode: false }
    plan.members[1]!.runtime = { providerId: 'openai-official', modelId: 'gpt-6-luna', effortLevel: 'high', openAIFastMode: false }
    plan.members.push({
      id: 'ops', name: 'Ops', agentType: 'reviewer', prompt: 'Operate',
      runtime: { providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'high' },
      suggestedRuntime: { providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'high' },
    })
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan })
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    const fast = () => screen.getByRole('button', { name: 'Set model for selected members fast' })

    fireEvent.click(fast())
    let draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.map(member => member.runtime)).toEqual([
      { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'low', openAIFastMode: true },
      { providerId: 'openai-official', modelId: 'gpt-6-luna', effortLevel: 'high', openAIFastMode: true },
      { providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'high' },
    ])
    expect(fast()).toHaveTextContent('fast on')

    fireEvent.click(fast())
    draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.map(member => member.runtime)).toEqual([
      { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'low', openAIFastMode: false },
      { providerId: 'openai-official', modelId: 'gpt-6-luna', effortLevel: 'high', openAIFastMode: false },
      { providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'high' },
    ])
  })

  it('keeps each member own OpenAI Fast state when batching effort', async () => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: openAIPlan({ builderFast: true, reviewerFast: false }) })
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Set model for selected members effort' }))
    const draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.map(member => member.runtime)).toEqual([
      { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'low', openAIFastMode: true },
      { providerId: 'openai-official', modelId: 'gpt-6-sol', effortLevel: 'low', openAIFastMode: false },
    ])
  })

  it('copies the leader current OpenAI Fast state when following the leader', async () => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: openAIPlan({ builderFast: false, reviewerFast: false, leaderFast: true }) })
    await open()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Use lead model for selected' }))
    const draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.map(member => member.runtime)).toEqual([
      { providerId: 'openai-official', modelId: 'leader-gpt', openAIFastMode: true },
      { providerId: 'openai-official', modelId: 'leader-gpt', openAIFastMode: true },
    ])
  })

  it('follows the live session runtime Fast state instead of the stale plan snapshot', async () => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: openAIPlan({ builderFast: false, reviewerFast: false, leaderFast: false }) })
    await open()
    act(() => {
      useSessionRuntimeStore.setState({ selections: { session: { providerId: 'openai-official', modelId: 'leader-gpt', effortLevel: 'high', openAIFastMode: true } } })
    })
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Use lead model for selected' }))
    const draft = useTeamPlanStore.getState().bySession.session!.draft!
    expect(draft.members.map(member => member.runtime)).toEqual([
      { providerId: 'openai-official', modelId: 'leader-gpt', effortLevel: 'high', openAIFastMode: true },
      { providerId: 'openai-official', modelId: 'leader-gpt', effortLevel: 'high', openAIFastMode: true },
    ])
  })

  it('lets the reviewer set a member effort and saves it with the provider and model before approval', async () => {
    await open()
    expect(screen.getByRole('button', { name: 'Builder · Provider and model effort' })).toHaveTextContent('default')
    fireEvent.click(screen.getByRole('button', { name: 'Builder · Provider and model effort' }))
    expect(screen.getByRole('button', { name: 'Builder · Provider and model effort' })).toHaveTextContent('low')
    vi.mocked(teamPlansApi.save).mockResolvedValue({ plan: { ...fixture(), revision: 2 } })
    vi.mocked(teamPlansApi.act).mockResolvedValue({ plan: { ...fixture(), revision: 3, state: 'launching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve and launch' }))

    await waitFor(() => expect(teamPlansApi.act).toHaveBeenCalledOnce())
    const [, edits] = vi.mocked(teamPlansApi.save).mock.calls[0]!
    expect(edits.members[0]!.runtime).toEqual({ providerId: 'fast', modelId: 'small', effortLevel: 'low' })
    expect(edits.members[1]!.runtime).toEqual({ providerId: 'strong', modelId: 'large' })
  })

  it('keeps local choices after background revision change and blocks stale approval', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Builder · Provider and model' }))
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), revision: 2 } })
    await act(async () => { await useTeamPlanStore.getState().refresh('session') })
    expect(screen.getByRole('button', { name: 'Approve and launch' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Builder · Provider and model' })).toHaveTextContent('economy / cheap')
    fireEvent.click(screen.getByRole('button', { name: 'Apply my edits to latest plan' }))
    expect(screen.getByRole('button', { name: 'Approve and launch' })).toBeEnabled()
  })

  it('requires saving preset changes before approval and never retries interrupted execution', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Builder · Agent preset' }))
    fireEvent.click(screen.getByRole('option', { name: /reviewer/ }))
    expect(screen.getByRole('button', { name: 'Approve and launch' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeEnabled()
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), revision: 2, state: 'interrupted' } })
    await act(async () => { await useTeamPlanStore.getState().refresh('session') })
    expect(screen.queryByRole('button', { name: 'Approve and launch' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Review again' })).not.toBeInTheDocument()
  })

  it('requires feedback to request revision and does not launch on close', async () => {
    await open()
    fireEvent.click(screen.getByText('Request revision', { selector: 'summary' }))
    expect(screen.getByRole('button', { name: 'Request revision' })).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox', { name: 'Revision feedback (required to return)' }), { target: { value: 'Split implementation and review' } })
    vi.mocked(teamPlansApi.act).mockResolvedValue({ plan: { ...fixture(), revision: 2, state: 'draft' } })
    fireEvent.click(screen.getByRole('button', { name: 'Request revision' }))
    await waitFor(() => expect(teamPlansApi.act).toHaveBeenCalled())
    expect(vi.mocked(teamPlansApi.act).mock.calls[0]!.slice(1)).toEqual(['return', expect.any(String), 'Split implementation and review'])
  })
  it.each(['draft', 'review_pending', 'cancelled'] as const)('keeps Stop available for existing workers while the incremental plan is %s', async state => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), state, parentPlanId: 'previous-running-plan' } })
    const stop = vi.spyOn(useChatStore.getState(), 'stopGeneration').mockImplementation(() => {})
    try {
      await open()
      fireEvent.click(screen.getByRole('button', { name: 'Stop team and main task' }))
      expect(stop).toHaveBeenCalledExactlyOnceWith('session')
      expect(screen.getByRole('button', { name: 'Stopping team and main task…' })).toBeDisabled()
      expect(teamPlansApi.act).not.toHaveBeenCalled()
    } finally {
      stop.mockRestore()
    }
  })

  it.each(['launching', 'running'] as const)('does not restore the pinned review for an already approved %s plan', async state => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), state } })
    const { container } = render(<AgentTeamsPlanCard sessionId="session" />)
    await waitFor(() => expect(useTeamPlanStore.getState().bySession.session?.plan?.state).toBe(state))
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('lets a failed launch be cancelled, after which the card goes away', async () => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), state: 'launch_failed', launch: { status: 'failed', error: 'CLI session exited before the control request completed' } } })
    const { container } = render(<AgentTeamsPlanCard sessionId="session" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review configuration' }))
    expect(screen.getByRole('button', { name: 'Review again' })).toBeEnabled()
    vi.mocked(teamPlansApi.act).mockResolvedValue({ plan: { ...fixture(), revision: 2, state: 'cancelled' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel team' }))
    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(vi.mocked(teamPlansApi.act).mock.calls[0]!.slice(1)).toEqual(['cancel', expect.any(String), undefined])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('lets an interrupted team be ended', async () => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), state: 'interrupted', launch: { status: 'failed', error: 'The worker runtime was interrupted.' } } })
    const { container } = render(<AgentTeamsPlanCard sessionId="session" />)
    fireEvent.click(await screen.findByRole('button', { name: 'Review configuration' }))
    expect(screen.queryByRole('button', { name: 'Cancel team' })).not.toBeInTheDocument()
    vi.mocked(teamPlansApi.act).mockResolvedValue({ plan: { ...fixture(), revision: 2, state: 'cancelled' } })
    fireEvent.click(screen.getByRole('button', { name: 'End team' }))
    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(vi.mocked(teamPlansApi.act).mock.calls[0]!.slice(1)).toEqual(['end', expect.any(String), undefined])
  })

  it('shows nothing for a cancelled team plan', async () => {
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), state: 'cancelled' } })
    const { container } = render(<AgentTeamsPlanCard sessionId="session" />)
    await waitFor(() => expect(useTeamPlanStore.getState().bySession.session?.plan?.state).toBe('cancelled'))
    expect(container).toBeEmptyDOMElement()
  })

  it('restores review access after a launch failure or new review without reopening the approved dialog', async () => {
    await open()
    vi.mocked(teamPlansApi.act).mockResolvedValue({ plan: { ...fixture(), revision: 2, state: 'launching' } })
    fireEvent.click(screen.getByRole('button', { name: 'Approve and launch' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Review configuration' })).not.toBeInTheDocument())
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), revision: 3, state: 'launch_failed', launch: { status: 'failed', error: 'Launch unavailable' } } })
    await act(async () => { await useTeamPlanStore.getState().refresh('session') })
    expect(screen.getByRole('button', { name: 'Review configuration' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Review configuration' }))
    expect(screen.getByRole('button', { name: 'Review again' })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Launch unavailable')
    vi.mocked(teamPlansApi.get).mockResolvedValue({ plan: { ...fixture(), revision: 4, state: 'review_pending' } })
    await act(async () => { await useTeamPlanStore.getState().refresh('session') })
    expect(screen.getByRole('button', { name: 'Approve and launch' })).toBeEnabled()
  })

})
