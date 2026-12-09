import { act, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { it, expect, vi } from 'vitest'
import { ExtensionMarket } from './ExtensionMarket'
import { useUIStore } from '@/stores/uiStore'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))
vi.mock('@/pages/Connectors', () => ({
  Connectors: ({
    mode,
    scopeFilter,
    embedded,
    externalQuery,
    installedFilter,
    management,
    focusConnectorId,
  }: {
    mode?: string
    scopeFilter?: string
    management?: boolean
    embedded?: boolean
    externalQuery?: string
    installedFilter?: string
    focusConnectorId?: string
  }) => (
    <div
      data-testid={`catalog-${mode || 'plugins'}`}
      data-scope={scopeFilter}
      data-management={management}
      data-embedded={embedded}
      data-query={externalQuery}
      data-filter={installedFilter}
      data-focus={focusConnectorId}
    />
  ),
}))
vi.mock('@/pages/InstalledSkills', () => ({ InstalledSkills: () => <div data-testid="installed-skills" /> }))
vi.mock('@/pages/Market', () => ({ Market: ({ featured }: { featured?: React.ReactNode }) => <div data-testid="existing-skill-market">{featured}</div> }))
vi.mock('@/components/connectors/CustomConnectorModal', () => ({
  CustomConnectorModal: ({ open }: { open: boolean }) => (open ? <div data-testid="custom-connector-modal" /> : null),
}))
vi.mock('@/components/connectors/MarketplaceManagerModal', () => ({
  MarketplaceManagerModal: ({ open }: { open: boolean }) => (open ? <div data-testid="marketplace-manager-modal" /> : null),
}))

it('defaults to all and switches between connectors, plugins, and skills in the unified hub', () => {
  render(<ExtensionMarket />)
  expect(screen.getByRole('heading', { name: 'sidebar.extensions' })).toBeInTheDocument()
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'all')
  expect(screen.queryByTestId('existing-skill-market')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.connectors' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'connectors')

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.plugins' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'plugins')

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.skills' }))
  expect(screen.getByTestId('existing-skill-market')).toBeInTheDocument()
  expect(screen.queryByTestId('catalog-skills')).not.toBeInTheDocument()
  expect(screen.queryByTestId('catalog-plugins')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.all' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-scope', 'all')
})

it('opens installed management, custom connector modal, and marketplace manager from the header', () => {
  render(<ExtensionMarket />)
  fireEvent.click(screen.getByRole('button', { name: 'extensions.myInstalled' }))
  expect(screen.getByRole('heading', { name: 'extensions.myInstalled' })).toBeInTheDocument()
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-management', 'true')
  expect(screen.getAllByRole('radiogroup')).toHaveLength(1)

  fireEvent.click(screen.getByRole('radio', { name: 'extensions.skills' }))
  expect(screen.getByTestId('installed-skills')).toBeInTheDocument()
  expect(screen.queryByTestId('existing-skill-market')).not.toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'extensions.mySkills' })).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'extensions.browse' }))
  expect(screen.getByTestId('existing-skill-market')).toBeInTheDocument()
  expect(screen.queryByTestId('installed-skills')).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'extensions.addCustom' }))
  expect(screen.getByTestId('custom-connector-modal')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'extensions.marketplaces' }))
  expect(screen.getByTestId('marketplace-manager-modal')).toBeInTheDocument()
})

it('opens at the section and connector the composer menu asked for, once', () => {
  useUIStore.setState({ pendingMarketTarget: null })
  render(<ExtensionMarket />)
  fireEvent.click(screen.getByRole('radio', { name: 'extensions.skills' }))
  fireEvent.click(screen.getByRole('button', { name: 'extensions.mySkills' }))
  expect(screen.getByTestId('installed-skills')).toBeInTheDocument()

  // Already open in a tab: the request still lands, in the catalog view.
  act(() => useUIStore.getState().setPendingMarketTarget({ section: 'plugins', connectorId: 'github' }))
  expect(screen.getByTestId('catalog-plugins')).toHaveAttribute('data-focus', 'github')
  expect(screen.getByTestId('catalog-plugins')).not.toHaveAttribute('data-management', 'true')
  expect(useUIStore.getState().pendingMarketTarget).toBeNull()

  act(() => useUIStore.getState().setPendingMarketTarget({ section: 'skills' }))
  expect(screen.getByTestId('existing-skill-market')).toBeInTheDocument()
})
