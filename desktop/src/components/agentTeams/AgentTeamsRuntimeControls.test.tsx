import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPENAI_OFFICIAL_PROVIDER_ID } from '@/constants/openaiOfficialProvider'
import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTeamStore } from '@/stores/teamStore'
import { useTeamRuntimeControlStore } from '@/stores/teamRuntimeControlStore'
import type { TeamDetail } from '@/types/team'
import type { RuntimeSelection } from '@/types/runtime'
import type { TeamRuntimeControlView } from '../../../../src/shared/teamRuntimeControl'
import { AgentTeamsRuntimeControls } from './AgentTeamsRuntimeControls'

const mocks = vi.hoisted(() => ({
  getRuntimeControl: vi.fn(), resumeRuntime: vi.fn(), updateMemberRuntime: vi.fn(), getWorkbench: vi.fn(),
  nextSelection: { providerId: 'new-provider', modelId: 'new-model', effortLevel: 'high' } as RuntimeSelection,
}))
vi.mock('@/api/teams', () => ({ teamsApi: { ...mocks, list: vi.fn(), get: vi.fn(), getWorkbenchForSession: vi.fn(), getMemberTranscript: vi.fn(), sendMemberMessage: vi.fn(), delete: vi.fn() } }))
vi.mock('@/components/controls/ModelSelector', () => ({
  ModelSelector: ({ ariaLabel, disabled, runtimeSelection, onRuntimeSelectionChange, onEffortChange, onFastModeChange, fastModeEditable }: {
    ariaLabel?: string; disabled?: boolean; runtimeSelection?: RuntimeSelection
    onRuntimeSelectionChange: (selection: RuntimeSelection) => void
    onEffortChange?: (level: 'high') => void; onFastModeChange?: (enabled: boolean) => void; fastModeEditable?: boolean
  }) => <div>
    <button type="button" aria-label={ariaLabel} disabled={disabled} data-model={runtimeSelection?.modelId} data-fast={String(runtimeSelection?.openAIFastMode)} data-fast-editable={String(fastModeEditable)} onClick={() => onRuntimeSelectionChange(mocks.nextSelection)}>{ariaLabel}</button>
    {onEffortChange && <button type="button" aria-label={`${ariaLabel} effort`} disabled={disabled} onClick={() => onEffortChange('high')}>{ariaLabel} effort</button>}
    {onFastModeChange && <button type="button" aria-label={`${ariaLabel} fast`} disabled={disabled} data-fast={String(runtimeSelection?.openAIFastMode)} onClick={() => onFastModeChange(!runtimeSelection?.openAIFastMode)}>{ariaLabel} fast</button>}
  </div>,
}))

const team: TeamDetail = {
  name: 'review-team', leadSessionId: 'lead-session', incarnationId: 'incarnation-one', leadAgentId: 'team-lead@review-team',
  members: [
    { agentId: 'team-lead@review-team', name: 'team-lead', role: 'lead', status: 'idle', model: 'lead-model', sessionId: 'lead-session' },
    { agentId: 'reader@review-team', name: 'reader', role: 'researcher', status: 'idle', activity: 'stopped', model: 'reader-model', providerId: 'old-provider', sessionId: 'reader-cli' },
    { agentId: 'writer@review-team', name: 'writer', role: 'writer', status: 'idle', activity: 'stopped', model: 'writer-model', providerId: 'old-provider', sessionId: 'writer-cli' },
  ],
}

function fastModeTeam(): TeamDetail {
  return {
    ...team,
    members: team.members.map(member => member.agentId === team.leadAgentId ? member : {
      ...member,
      model: member.agentId === 'reader@review-team' ? 'gpt-6-sol' : 'gpt-6-luna',
      providerId: OPENAI_OFFICIAL_PROVIDER_ID,
      effortLevel: 'low',
      openAIFastMode: true,
    }),
  }
}

function control(status: TeamRuntimeControlView['status'] = 'paused', revision = 5): TeamRuntimeControlView {
  return {
    schemaVersion: 1, teamName: team.name, leadSessionId: 'lead-session', incarnationId: 'incarnation-one',
    revision, epoch: 2, status, updatedAt: 1, resumeEligibleCount: 2,
    members: [
      { agentId: 'reader@review-team', sessionId: 'reader-cli', planId: 'initial-plan', memberId: 'reader', name: 'reader', status: 'paused' },
      { agentId: 'writer@review-team', sessionId: 'writer-cli', planId: 'added-plan', memberId: 'writer', name: 'writer', status: 'paused' },
    ],
  }
}

describe('AgentTeamsRuntimeControls', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.nextSelection = { providerId: 'new-provider', modelId: 'new-model', effortLevel: 'high' }
    useSettingsStore.setState({ locale: 'en' })
    useChatStore.setState(useChatStore.getInitialState(), true)
    useTeamStore.getState().clearTeam()
    useTeamStore.setState({ activeTeam: team })
    useTeamRuntimeControlStore.getState().clear()
    mocks.getRuntimeControl.mockResolvedValue({ control: control() })
    mocks.resumeRuntime.mockResolvedValue({ control: control('running', 6) })
    mocks.getWorkbench.mockImplementation(async () => ({ version: 'v2', generatedAt: '2026-11-12T00:00:00.000Z', team: useTeamStore.getState().activeTeam, tasks: [], messages: [] }))
  })
  afterEach(() => {
    cleanup()
    useTeamRuntimeControlStore.getState().clear()
    useTeamStore.getState().clearTeam()
    useChatStore.setState(useChatStore.getInitialState(), true)
  })

  it('shows a confirmed paused state with a separate explicit team resume action', async () => {
    render(<AgentTeamsRuntimeControls team={team} />)
    expect(await screen.findByText('Team paused')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resume team (2)' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Edit member models' })).toBeEnabled()
    expect(mocks.resumeRuntime).not.toHaveBeenCalled()
  })

  it('uses the parent Stop path and keeps editing locked until the server confirms pause', async () => {
    mocks.getRuntimeControl.mockResolvedValue({ control: control('running') })
    const stop = vi.fn()
    useChatStore.setState({ stopGeneration: stop })
    render(<AgentTeamsRuntimeControls team={team} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Pause team and main task' }))
    expect(stop).toHaveBeenCalledWith('lead-session')
    expect(screen.getByRole('button', { name: 'Edit member models' })).toBeDisabled()
    expect(mocks.resumeRuntime).not.toHaveBeenCalled()

    mocks.getRuntimeControl.mockResolvedValue({ control: control('paused', 6) })
    await act(async () => {
      await useTeamRuntimeControlStore.getState().refresh({ teamName: team.name, leadSessionId: 'lead-session', incarnationId: 'incarnation-one' })
    })
    expect(screen.getByRole('button', { name: 'Edit member models' })).toBeEnabled()
  })

  it('still offers explicit coordination recovery with no ready unfinished members', async () => {
    mocks.getRuntimeControl.mockResolvedValue({ control: { ...control(), resumeEligibleCount: 0, members: control().members.map(member => ({ ...member, status: 'completed' })) } })
    render(<AgentTeamsRuntimeControls team={team} />)
    expect(await screen.findByRole('button', { name: 'Resume team (0)' })).toBeEnabled()
    expect(mocks.resumeRuntime).not.toHaveBeenCalled()
  })

  it.each(['pausing', 'resuming', 'partial'] as const)('does not enable model edits in %s', async status => {
    mocks.getRuntimeControl.mockResolvedValue({ control: control(status) })
    render(<AgentTeamsRuntimeControls team={team} />)
    expect(await screen.findByRole('button', { name: 'Edit member models' })).toBeDisabled()
  })

  it('shows partial failures and retries the same explicit resume request', async () => {
    const failed = { ...control('partial', 6), error: 'writer could not restart', members: [{ ...control().members[1]!, status: 'failed' as const, error: 'writer could not restart' }] }
    mocks.resumeRuntime.mockResolvedValueOnce({ control: failed }).mockResolvedValueOnce({ control: control('running', 7) })
    render(<AgentTeamsRuntimeControls team={team} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Resume team (2)' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('writer could not restart')
    fireEvent.click(screen.getByRole('button', { name: 'Retry team resume (2)' }))
    await waitFor(() => expect(mocks.resumeRuntime).toHaveBeenCalledTimes(2))
    expect(mocks.resumeRuntime.mock.calls[1]![1].requestId).toBe(mocks.resumeRuntime.mock.calls[0]![1].requestId)
  })

  it('keeps Pause available while an explicit resume is pending', async () => {
    let complete!: (response: { control: TeamRuntimeControlView }) => void
    mocks.resumeRuntime.mockReturnValue(new Promise<{ control: TeamRuntimeControlView }>(resolve => { complete = resolve }))
    const stop = vi.fn()
    useChatStore.setState({ stopGeneration: stop })
    render(<AgentTeamsRuntimeControls team={team} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Resume team (2)' }))
    await waitFor(() => expect(mocks.resumeRuntime).toHaveBeenCalledTimes(1))
    const pause = screen.getByRole('button', { name: 'Pause team and main task' })
    expect(pause).toBeEnabled()
    fireEvent.click(pause)
    expect(stop).toHaveBeenCalledWith('lead-session')
    await act(async () => { complete({ control: control('running', 6) }) })
    expect(screen.getByText('Pausing team…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit member models' })).toBeDisabled()
  })

  it('saves selected member runtimes sequentially without touching the lead or starting work', async () => {
    let revision = 5
    mocks.updateMemberRuntime.mockImplementation(async (_teamName: string, agentId: string, value: { modelId: string; providerId: string }) => ({
      ok: true, member: { agentId, model: value.modelId, providerId: value.providerId, providerName: 'New provider' }, control: control('paused', ++revision),
    }))
    const stop = vi.fn()
    useChatStore.setState({ stopGeneration: stop })
    render(<AgentTeamsRuntimeControls team={team} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit member models' }))
    const dialog = screen.getByRole('dialog', { name: 'Edit member models' })
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Model for selected members' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save models' }))
    await waitFor(() => expect(mocks.updateMemberRuntime).toHaveBeenCalledTimes(2))
    expect(mocks.updateMemberRuntime.mock.calls.map(call => [call[1], call[2].expectedRevision, call[2].sessionId])).toEqual([
      ['reader@review-team', 5, 'reader-cli'], ['writer@review-team', 6, 'writer-cli'],
    ])
    expect(useTeamStore.getState().activeTeam?.members.find(member => member.agentId === team.leadAgentId)?.model).toBe('lead-model')
    expect(mocks.resumeRuntime).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  })

  it('shows and saves a member Fast mode from the paused editor', async () => {
    const fastTeam = fastModeTeam()
    useTeamStore.setState({ activeTeam: fastTeam })
    mocks.updateMemberRuntime.mockImplementation(async (_teamName: string, agentId: string, value: RuntimeSelection) => ({
      ok: true,
      member: { agentId, model: value.modelId, providerId: value.providerId, ...(value.openAIFastMode !== undefined ? { openAIFastMode: value.openAIFastMode } : {}) },
      control: control('paused', 6),
    }))
    render(<AgentTeamsRuntimeControls team={fastTeam} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit member models' }))
    const selector = screen.getByRole('button', { name: 'reader · Provider and model' })
    expect(selector).toHaveAttribute('data-fast', 'true')
    expect(selector).toHaveAttribute('data-fast-editable', 'true')

    mocks.nextSelection = { providerId: OPENAI_OFFICIAL_PROVIDER_ID, modelId: 'gpt-6-luna', effortLevel: 'high', openAIFastMode: true }
    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('button', { name: 'Save models' }))
    await waitFor(() => expect(mocks.updateMemberRuntime).toHaveBeenCalledTimes(1))
    expect(mocks.updateMemberRuntime.mock.calls[0]![2]).toMatchObject({ modelId: 'gpt-6-luna', openAIFastMode: true })
  })

  it('clears Fast from the draft when the new provider is not ChatGPT Official', async () => {
    const fastTeam = fastModeTeam()
    useTeamStore.setState({ activeTeam: fastTeam })
    mocks.updateMemberRuntime.mockImplementation(async (_teamName: string, agentId: string, value: RuntimeSelection) => ({
      ok: true,
      member: { agentId, model: value.modelId, providerId: value.providerId, ...(value.openAIFastMode !== undefined ? { openAIFastMode: value.openAIFastMode } : {}) },
      control: control('paused', 6),
    }))
    render(<AgentTeamsRuntimeControls team={fastTeam} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit member models' }))

    mocks.nextSelection = { providerId: 'zhipu', modelId: 'glm-5.3', effortLevel: 'high' }
    fireEvent.click(screen.getByRole('button', { name: 'reader · Provider and model' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save models' }))

    await waitFor(() => expect(mocks.updateMemberRuntime).toHaveBeenCalledTimes(1))
    expect(mocks.updateMemberRuntime.mock.calls[0]![2]).not.toHaveProperty('openAIFastMode')
    await waitFor(() => expect(useTeamStore.getState().activeTeam?.members.find(member => member.agentId === 'reader@review-team')?.openAIFastMode).toBeUndefined())
  })

  it('keeps each member Fast mode when batch-changing effort', async () => {
    const fastTeam = fastModeTeam()
    useTeamStore.setState({ activeTeam: fastTeam })
    mocks.updateMemberRuntime.mockImplementation(async (_teamName: string, agentId: string, value: RuntimeSelection) => ({
      ok: true,
      member: { agentId, model: value.modelId, providerId: value.providerId, ...(value.openAIFastMode !== undefined ? { openAIFastMode: value.openAIFastMode } : {}) },
      control: control('paused', 6),
    }))
    render(<AgentTeamsRuntimeControls team={fastTeam} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit member models' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Model for selected members effort' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save models' }))

    await waitFor(() => expect(mocks.updateMemberRuntime).toHaveBeenCalledTimes(2))
    expect(mocks.updateMemberRuntime.mock.calls.map(call => [call[2].effortLevel, call[2].openAIFastMode])).toEqual([
      ['high', true], ['high', true],
    ])
  })

  it('toggles batch Fast only for selected official members without copying their models', async () => {
    const mixed = fastModeTeam()
    mixed.members = mixed.members.map(member => {
      if (member.agentId === 'reader@review-team') return { ...member, model: 'gpt-6-sol', effortLevel: 'low', openAIFastMode: false }
      if (member.agentId === 'writer@review-team') return { ...member, model: 'gpt-6-luna', effortLevel: 'high', openAIFastMode: false }
      return member
    })
    mixed.members.push({ agentId: 'other@review-team', name: 'other', role: 'engineer', status: 'idle', activity: 'stopped', model: 'glm-5.3', providerId: 'zhipu', effortLevel: 'high', sessionId: 'other-cli' })
    useTeamStore.setState({ activeTeam: mixed })
    mocks.getRuntimeControl.mockResolvedValue({ control: {
      ...control(), resumeEligibleCount: 3,
      members: [...control().members, { agentId: 'other@review-team', sessionId: 'other-cli', planId: 'initial-plan', memberId: 'other', name: 'other', status: 'paused' }],
    } })
    mocks.updateMemberRuntime.mockImplementation(async (_teamName: string, agentId: string, value: RuntimeSelection) => ({
      ok: true,
      member: { agentId, model: value.modelId, providerId: value.providerId, ...(value.openAIFastMode !== undefined ? { openAIFastMode: value.openAIFastMode } : {}) },
      control: control('paused', 6),
    }))
    render(<AgentTeamsRuntimeControls team={mixed} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit member models' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Model for selected members fast' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save models' }))

    await waitFor(() => expect(mocks.updateMemberRuntime).toHaveBeenCalledTimes(2))
    expect(mocks.updateMemberRuntime.mock.calls.map(call => call[1])).toEqual(['reader@review-team', 'writer@review-team'])
    expect(mocks.updateMemberRuntime.mock.calls.map(call => call[2])).toMatchObject([
      { providerId: OPENAI_OFFICIAL_PROVIDER_ID, modelId: 'gpt-6-sol', effortLevel: 'low', openAIFastMode: true },
      { providerId: OPENAI_OFFICIAL_PROVIDER_ID, modelId: 'gpt-6-luna', effortLevel: 'high', openAIFastMode: true },
    ])
  })

  it('copies the selected batch runtime Fast mode onto every selected member', async () => {
    const fastTeam = fastModeTeam()
    fastTeam.members = fastTeam.members.map(member => member.agentId === 'writer@review-team'
      ? { ...member, openAIFastMode: undefined }
      : member)
    useTeamStore.setState({ activeTeam: fastTeam })
    mocks.updateMemberRuntime.mockImplementation(async (_teamName: string, agentId: string, value: RuntimeSelection) => ({
      ok: true,
      member: { agentId, model: value.modelId, providerId: value.providerId, ...(value.openAIFastMode !== undefined ? { openAIFastMode: value.openAIFastMode } : {}) },
      control: control('paused', 6),
    }))
    render(<AgentTeamsRuntimeControls team={fastTeam} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit member models' }))
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all members' }))

    mocks.nextSelection = { providerId: OPENAI_OFFICIAL_PROVIDER_ID, modelId: 'gpt-6-luna', effortLevel: 'low', openAIFastMode: true }
    fireEvent.click(screen.getByRole('button', { name: 'Model for selected members' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save models' }))

    await waitFor(() => expect(mocks.updateMemberRuntime).toHaveBeenCalledTimes(2))
    expect(mocks.updateMemberRuntime.mock.calls.map(call => call[2].openAIFastMode)).toEqual([true, true])
  })

  it('makes replay and archived views read only without fetching active runtime controls', () => {
    render(<AgentTeamsRuntimeControls team={team} readOnly />)
    expect(screen.queryByRole('button', { name: 'Resume team (2)' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Pause team and main task' })).not.toBeInTheDocument()
    expect(mocks.getRuntimeControl).not.toHaveBeenCalled()
  })

  it('does not let a previous incarnations save close or rewrite a replacement editor', async () => {
    let complete!: (value: unknown) => void
    mocks.updateMemberRuntime.mockReturnValue(new Promise(resolve => { complete = resolve }))
    const { rerender } = render(<AgentTeamsRuntimeControls team={team} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit member models' }))
    fireEvent.click(screen.getByRole('button', { name: 'reader · Provider and model' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save models' }))
    await waitFor(() => expect(mocks.updateMemberRuntime).toHaveBeenCalledTimes(1))

    const replacement = { ...team, incarnationId: 'replacement', members: team.members.map(member => ({
      ...member, sessionId: member.agentId === team.leadAgentId ? member.sessionId : `${member.sessionId}-next`,
    })) }
    mocks.getRuntimeControl.mockResolvedValue({ control: {
      ...control(), incarnationId: 'replacement', members: control().members.map(member => ({ ...member, sessionId: `${member.sessionId}-next` })),
    } })
    useTeamStore.setState({ activeTeam: replacement })
    rerender(<AgentTeamsRuntimeControls team={replacement} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Edit member models' }))
    await act(async () => { complete({ ok: true, member: { agentId: 'reader@review-team', model: 'new-model' }, control: control('paused', 6) }) })
    expect(screen.getByRole('dialog', { name: 'Edit member models' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'reader · Provider and model' })).toHaveAttribute('data-model', 'reader-model')
  })

  it('supports Pause and Resume for Antigravity Swarm while hiding member model editing', async () => {
    const swarmTeam: TeamDetail = {
      name: 'agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a',
      leadSessionId: 'lead-session',
      incarnationId: 'swarm-incarnation',
      leadAgentId: 'coordinator@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a',
      members: [
        { agentId: 'coordinator@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a', name: 'coordinator', role: 'coordinator', status: 'idle', model: 'gemini-4-neon', sessionId: 'native-1' },
        { agentId: 'reader@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a', name: 'reader', role: 'worker', status: 'idle', activity: 'stopped', model: 'gemini-4-neon', sessionId: 'worker-1' },
      ],
    }
    const swarmControl = (status: TeamRuntimeControlView['status'], revision = 2): TeamRuntimeControlView => ({
      schemaVersion: 1,
      teamName: swarmTeam.name,
      leadSessionId: 'lead-session',
      incarnationId: 'swarm-incarnation',
      revision,
      epoch: 1,
      status,
      updatedAt: 1,
      resumeEligibleCount: 1,
      members: [
        { agentId: 'reader@agy-swarm-0679f85e-556a-45da-82fa-d22c2c16206a', sessionId: 'worker-1', planId: swarmTeam.name, memberId: 'reader', name: 'reader', status: status === 'running' ? 'running' : 'paused' },
      ],
    })
    mocks.getRuntimeControl.mockResolvedValue({ control: swarmControl('paused', 2) })
    mocks.resumeRuntime.mockResolvedValue({ control: swarmControl('running', 3) })
    useTeamStore.setState({ activeTeam: swarmTeam })

    render(<AgentTeamsRuntimeControls team={swarmTeam} />)
    expect(await screen.findByText('Team paused')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit member models' })).not.toBeInTheDocument()

    const resumeBtn = screen.getByRole('button', { name: 'Resume team (1)' })
    expect(resumeBtn).toBeEnabled()
    fireEvent.click(resumeBtn)
    await waitFor(() => expect(mocks.resumeRuntime).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('Team running')).toBeInTheDocument()
  })
})
