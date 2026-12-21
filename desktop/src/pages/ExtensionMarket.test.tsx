import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, it, expect, vi } from 'vitest'
import { ExtensionMarket } from './ExtensionMarket'
import { useUIStore } from '@/stores/uiStore'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))
vi.mock('@/pages/Connectors', () => ({
  Connectors: ({
    mode,
    scopeFilter,
    embedded,
    scrollContainer,
    externalQuery,
    onQueryChange,
    installedFilter,
    management,
    focusConnectorId,
  }: {
    mode?: string
    scopeFilter?: string
    management?: boolean
    embedded?: boolean
    scrollContainer?: boolean
    externalQuery?: string
    onQueryChange?: (q: string) => void
    installedFilter?: string
    focusConnectorId?: string
  }) => (
    <div
      data-testid={`catalog-${mode || 'plugins'}`}
      data-scope={scopeFilter}
      data-management={management}
      data-embedded={embedded}
      data-scroll-container={scrollContainer === undefined ? undefined : String(scrollContainer)}
      data-query={externalQuery}
      data-filter={installedFilter}
      data-focus={focusConnectorId}
    >
      {onQueryChange && (
        <button type="button" onClick={() => onQueryChange('pdf')}>set-query-pdf</button>
      )}
    </div>
  ),
}))
vi.mock('@/pages/InstalledSkills', () => ({
  InstalledSkills: ({ embedded, externalQuery }: { embedded?: boolean; externalQuery?: string }) => (
    <div
      data-testid="installed-skills"
      data-embedded={embedded ? 'true' : undefined}
      data-external-query={externalQuery}
    />
  ),
}))
vi.mock('@/components/market/HubSkillsSection', () => ({
  HubSkillsSection: ({
    query,
    onBrowseSkills,
    onManageSkills,
  }: {
    query: string
    onBrowseSkills: () => void
    onManageSkills: () => void
  }) => (
    <div data-testid="hub-all-skills-section" data-query={query}>
      <button type="button" onClick={onBrowseSkills}>browse-skills</button>
      <button type="button" onClick={onManageSkills}>manage-skills</button>
    </div>
  ),
}))
vi.mock('@/pages/Market', () => ({
  Market: ({ featured, onOpenInstalled }: { featured?: React.ReactNode; onOpenInstalled?: () => void }) => (
    <div data-testid="existing-skill-market">
      {featured}
      {onOpenInstalled && (
        <button type="button" onClick={onOpenInstalled}>open-installed-skills</button>
      )}
    </div>
  ),
}))
vi.mock('@/components/connectors/CustomConnectorModal', () => ({
  CustomConnectorModal: ({
    open,
    onSaved,
  }: {
    open: boolean
    onSaved?: (saved: { id: string }) => void
  }) => (open ? (
    <div data-testid="custom-connector-modal">
      <button type="button" onClick={() => onSaved?.({ id: 'custom-crm' })}>save-custom</button>
    </div>
  ) : null),
}))
vi.mock('@/components/connectors/MarketplaceManagerModal', () => ({
  MarketplaceManagerModal: ({ open }: { open: boolean }) => (open ? <div data-testid="marketplace-manager-modal" /> : null),
}))

afterEach(() => {
  cleanup()
  useUIStore.setState({ pendingMarketTarget: null })
})

it('defaults to unified all (connectors + plugins + skills) and switches cleanly across sections', () => {
  render(<ExtensionMarket />)
  expect(screen.getByRole('heading', { level: 1, name: 'sidebar.extensions' })).toBeInTheDocument()
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'all')
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scroll-container', 'false')
  expect(screen.getByTestId('hub-all-skills-section')).toBeInTheDocument()
  expect(screen.queryByTestId('existing-skill-market')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.connectors' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'connectors')
  expect(screen.queryByTestId('hub-all-skills-section')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.plugins' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'plugins')
  expect(screen.queryByTestId('hub-all-skills-section')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.skills' }))
  expect(screen.getByTestId('existing-skill-market')).toBeInTheDocument()
  expect(screen.queryByTestId('catalog-skills')).not.toBeInTheDocument()
  expect(screen.queryByTestId('catalog-plugins')).not.toBeInTheDocument()

  // Clicking "Installed skills" inside the Skills browse view stays inside the Plugins Hub.
  fireEvent.click(screen.getByRole('button', { name: 'open-installed-skills' }))
  expect(screen.getByTestId('installed-skills')).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'extensions.mySkills' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'extensions.browse' }))
  fireEvent.click(screen.getByRole('radio', { name: 'extensions.all' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'all')
  expect(screen.getByTestId('hub-all-skills-section')).toBeInTheDocument()
})

it('opens unified installed management (connectors + plugins + skills), custom connector modal, and marketplace manager', () => {
  render(<ExtensionMarket />)
  fireEvent.click(screen.getByRole('button', { name: 'extensions.myInstalled' }))
  expect(screen.getByRole('heading', { level: 1, name: 'extensions.myInstalled' })).toBeInTheDocument()
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-management', 'true')
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scroll-container', 'false')
  expect(screen.getByTestId('installed-skills')).toHaveAttribute('data-embedded', 'true')
  expect(screen.getAllByRole('radiogroup')).toHaveLength(1)

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.skills' }))
  expect(screen.getByTestId('installed-skills')).toBeInTheDocument()
  expect(screen.queryByTestId('catalog-plugins')).not.toBeInTheDocument()
  expect(screen.queryByTestId('existing-skill-market')).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 1, name: 'extensions.mySkills' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'extensions.browse' }))
  expect(screen.getByTestId('existing-skill-market')).toBeInTheDocument()
  expect(screen.queryByTestId('installed-skills')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'extensions.addCustom' }))
  expect(screen.getByTestId('custom-connector-modal')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'extensions.marketplaces' }))
  expect(screen.getByTestId('marketplace-manager-modal')).toBeInTheDocument()
})

it('honors pendingMarketTarget directly for plugins, connectors, skills, and all', () => {
  useUIStore.setState({ pendingMarketTarget: null })
  render(<ExtensionMarket />)
  fireEvent.click(screen.getByRole('radio', { name: 'extensions.skills' }))
  fireEvent.click(screen.getByRole('button', { name: 'extensions.mySkills' }))
  expect(screen.getByTestId('installed-skills')).toBeInTheDocument()

  // Settings → Plugins lands on the Plugins section directly.
  act(() => useUIStore.getState().setPendingMarketTarget({ section: 'plugins' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'plugins')
  expect(screen.getByTestId('catalog-plugins')).not.toHaveAttribute('data-management', 'true')
  expect(useUIStore.getState().pendingMarketTarget).toBeNull()

  // Settings → MCP or composer connector action lands on Connectors with focusConnectorId.
  act(() => useUIStore.getState().setPendingMarketTarget({ section: 'connectors', connectorId: 'github' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'connectors')
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-focus', 'github')
  expect(useUIStore.getState().pendingMarketTarget).toBeNull()

  act(() => useUIStore.getState().setPendingMarketTarget({ section: 'skills' }))
  expect(screen.getByTestId('existing-skill-market')).toBeInTheDocument()

  act(() => useUIStore.getState().setPendingMarketTarget({ section: 'all' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'all')
  expect(screen.getByTestId('hub-all-skills-section')).toBeInTheDocument()
})

it('clears search when toggling managing, links search in My plugins All, and focuses custom connectors saved from Plugins or My plugins', () => {
  render(<ExtensionMarket />)

  // Browse All search syncs to HubSkillsSection and resets when toggling managing.
  fireEvent.click(screen.getByRole('button', { name: 'set-query-pdf' }))
  expect(screen.getByTestId('hub-all-skills-section')).toHaveAttribute('data-query', 'pdf')

  fireEvent.click(screen.getByRole('button', { name: 'extensions.myInstalled' }))
  expect(screen.getByTestId('installed-skills')).toHaveAttribute('data-external-query', '')

  // Typing in My plugins -> All drives InstalledSkills via externalQuery (no unlinked double search).
  fireEvent.click(screen.getByRole('button', { name: 'set-query-pdf' }))
  expect(screen.getByTestId('installed-skills')).toHaveAttribute('data-external-query', 'pdf')

  // Returning to Browse clears stale allQuery.
  fireEvent.click(screen.getByRole('button', { name: 'extensions.browse' }))
  expect(screen.getByTestId('hub-all-skills-section')).toHaveAttribute('data-query', '')

  // Leaving All via HubSkillsSection browse callback clears allQuery before returning.
  fireEvent.click(screen.getByRole('button', { name: 'set-query-pdf' }))
  expect(screen.getByTestId('hub-all-skills-section')).toHaveAttribute('data-query', 'pdf')
  fireEvent.click(screen.getByRole('button', { name: 'browse-skills' }))
  expect(screen.getByTestId('existing-skill-market')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('radio', { name: 'extensions.all' }))
  expect(screen.getByTestId('hub-all-skills-section')).toHaveAttribute('data-query', '')

  // Saving a custom connector while in My plugins -> Plugins switches to All and focuses it.
  fireEvent.click(screen.getByRole('button', { name: 'extensions.myInstalled' }))
  fireEvent.click(screen.getByRole('radio', { name: 'extensions.plugins' }))
  fireEvent.click(screen.getByRole('button', { name: 'extensions.addCustom' }))
  fireEvent.click(screen.getByRole('button', { name: 'save-custom' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'all')
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-management', 'true')
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-focus', 'custom-crm')
})
