import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HubSkillsSection } from './HubSkillsSection'
import { useSkillStore } from '@/stores/skillStore'
import { useMarketStore } from '@/stores/marketStore'
import { useSessionStore } from '@/stores/sessionStore'
import type { SkillMeta } from '@/types/skill'
import type { NormalizedSkill } from '@/types/market'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))

const installedSkill: SkillMeta = {
  name: 'pdf-tools',
  displayName: 'PDF Tools',
  description: 'Split and merge PDF documents',
  source: 'user',
  userInvocable: true,
  contentLength: 400,
  hasDirectory: true,
}

const marketSkill: NormalizedSkill = {
  id: 'clawhub:diagram-kit',
  source: 'clawhub',
  slug: 'diagram-kit',
  name: 'Diagram Kit',
  summary: 'Draw architecture diagrams from specs',
  author: { handle: 'designer' },
  stats: { downloads: 120 },
  tags: ['design'],
  securityStatus: 'verified',
  installState: 'installable',
}

describe('HubSkillsSection', () => {
  const fetchSkills = vi.fn().mockResolvedValue(undefined)
  const fetchList = vi.fn().mockResolvedValue(undefined)

  beforeEach(() => {
    vi.clearAllMocks()
    useSessionStore.setState({ sessions: [], activeSessionId: null })
    useSkillStore.setState({
      skills: [installedSkill],
      skillsContext: '',
      isLoading: false,
      error: null,
      fetchSkills,
    })
    useMarketStore.setState({
      items: [marketSkill],
      isLoading: false,
      error: null,
      fetchList,
    })
  })

  afterEach(cleanup)

  it('renders installed and curated market skills, updates count badge for search, and dispatches callbacks', () => {
    const onBrowseSkills = vi.fn()
    const onManageSkills = vi.fn()
    const onOpenInstalledSkill = vi.fn()
    const onOpenMarketSkill = vi.fn()

    const { rerender } = render(
      <HubSkillsSection
        query=""
        onBrowseSkills={onBrowseSkills}
        onManageSkills={onManageSkills}
        onOpenInstalledSkill={onOpenInstalledSkill}
        onOpenMarketSkill={onOpenMarketSkill}
      />,
    )

    expect(screen.getByRole('heading', { name: 'extensions.allSkillsSection' })).toBeInTheDocument()
    expect(screen.getByText('1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /PDF Tools/ }))
    expect(onOpenInstalledSkill).toHaveBeenCalledWith(installedSkill)

    fireEvent.click(screen.getByRole('button', { name: /Diagram Kit/ }))
    expect(onOpenMarketSkill).toHaveBeenCalledWith(marketSkill)

    fireEvent.click(screen.getByRole('button', { name: 'extensions.manageSkills' }))
    expect(onManageSkills).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'extensions.browseAllSkills' }))
    expect(onBrowseSkills).toHaveBeenCalledTimes(1)

    rerender(
      <HubSkillsSection
        query="diagram"
        onBrowseSkills={onBrowseSkills}
        onManageSkills={onManageSkills}
        onOpenInstalledSkill={onOpenInstalledSkill}
        onOpenMarketSkill={onOpenMarketSkill}
      />,
    )
    expect(screen.queryByRole('button', { name: /PDF Tools/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Diagram Kit/ })).toBeInTheDocument()
    expect(screen.getByText('1')).toBeInTheDocument()
  })

  it('renders loading skeletons while loading and an ErrorState with Retry when loading fails', () => {
    useSkillStore.setState({ skills: [], skillsContext: '', isLoading: true, error: null, fetchSkills })
    useMarketStore.setState({ items: [], isLoading: true, error: null, fetchList })

    const { rerender } = render(
      <HubSkillsSection
        query=""
        onBrowseSkills={vi.fn()}
        onManageSkills={vi.fn()}
        onOpenInstalledSkill={vi.fn()}
        onOpenMarketSkill={vi.fn()}
      />,
    )
    expect(screen.getByRole('status', { name: 'market.loading' })).toBeInTheDocument()
    expect(screen.queryByText('extensions.installedSkillsEmpty')).not.toBeInTheDocument()

    act(() => {
      useSkillStore.setState({ skills: [], isLoading: false, error: 'Skills load failed' })
      useMarketStore.setState({ items: [], isLoading: false, error: null })
    })
    rerender(
      <HubSkillsSection
        query=""
        onBrowseSkills={vi.fn()}
        onManageSkills={vi.fn()}
        onOpenInstalledSkill={vi.fn()}
        onOpenMarketSkill={vi.fn()}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Skills load failed')
    fireEvent.click(screen.getByRole('button', { name: 'market.retry' }))
    expect(fetchSkills).toHaveBeenCalled()
    expect(fetchList).toHaveBeenCalledWith({ reset: true })
  })

  it('refetches workspace skills when currentWorkDir changes even if previous project skills are loaded, and hides cap badge when 0 installed', () => {
    useSkillStore.setState({ skills: [installedSkill], skillsContext: '/workspace/proj-a', isLoading: false, fetchSkills })
    useSessionStore.setState({
      sessions: [
        { id: 's-a', title: 'A', createdAt: '', modifiedAt: '', messageCount: 0, projectPath: '/workspace/proj-a', workDir: '/workspace/proj-a', workDirExists: true },
        { id: 's-b', title: 'B', createdAt: '', modifiedAt: '', messageCount: 0, projectPath: '/workspace/proj-b', workDir: '/workspace/proj-b', workDirExists: true },
      ],
      activeSessionId: 's-b',
    })

    render(
      <HubSkillsSection
        query=""
        onBrowseSkills={vi.fn()}
        onManageSkills={vi.fn()}
        onOpenInstalledSkill={vi.fn()}
        onOpenMarketSkill={vi.fn()}
      />,
    )
    expect(fetchSkills).toHaveBeenCalledWith('/workspace/proj-b')

    act(() => {
      useSkillStore.setState({ skills: [], skillsContext: '/workspace/proj-b' })
    })
    expect(screen.queryByText('1')).not.toBeInTheDocument()
  })

  it('does not loop infinitely when fetchSkills fails without updating skillsContext and keeps ErrorState visible', async () => {
    const failingFetchSkills = vi.fn(async () => {
      useSkillStore.setState({ isLoading: true, error: null })
      await Promise.resolve()
      useSkillStore.setState({ isLoading: false, error: 'network error' })
    })
    useSkillStore.setState({
      skills: [],
      skillsContext: null,
      isLoading: false,
      error: null,
      fetchSkills: failingFetchSkills,
    })
    useMarketStore.setState({
      items: [],
      isLoading: false,
      error: null,
      fetchList,
    })

    render(
      <HubSkillsSection
        query=""
        onBrowseSkills={vi.fn()}
        onManageSkills={vi.fn()}
        onOpenInstalledSkill={vi.fn()}
        onOpenMarketSkill={vi.fn()}
      />,
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(failingFetchSkills).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert')).toHaveTextContent('network error')

    // Explicit Retry triggers a fresh fetch attempt.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'market.retry' }))
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(failingFetchSkills).toHaveBeenCalledTimes(2)
  })

  it('shows an empty state with a browse action when no skills match', () => {
    const onBrowseSkills = vi.fn()
    render(
      <HubSkillsSection
        query="nonexistent-skill-query"
        onBrowseSkills={onBrowseSkills}
        onManageSkills={vi.fn()}
        onOpenInstalledSkill={vi.fn()}
        onOpenMarketSkill={vi.fn()}
      />,
    )

    expect(screen.getByText('settings.skills.noSearchResults')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: 'extensions.browseAllSkills' }).at(-1)!)
    expect(onBrowseSkills).toHaveBeenCalledTimes(1)
  })
})
