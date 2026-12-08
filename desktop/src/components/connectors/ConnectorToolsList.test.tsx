import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectorToolsList } from './ConnectorToolsList'
import type { ConnectorToolInfo } from '@/types/connector'

vi.mock('@/i18n', () => ({
  useTranslation: () => (key: string, params?: Record<string, string | number>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
}))

afterEach(cleanup)

describe('ConnectorToolsList', () => {
  it('renders empty state with refresh action when no tools are discovered', () => {
    const onRefresh = vi.fn()
    render(<ConnectorToolsList tools={[]} onToggle={vi.fn()} onRefresh={onRefresh} />)

    expect(screen.getByText('connectors.tools.empty')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'connectors.tools.refresh' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('shows read-only, destructive, and open-world badges and toggles individual tools', () => {
    const onToggle = vi.fn()
    const tools: ConnectorToolInfo[] = [
      { name: 'list_orders', description: 'List recent orders', enabled: true, readOnly: true },
      { name: 'delete_order', description: 'Delete an order', enabled: false, destructive: true, openWorld: true },
    ]
    render(<ConnectorToolsList tools={tools} onToggle={onToggle} />)

    expect(screen.getByText('list_orders')).toBeInTheDocument()
    expect(screen.getByText('connectors.tools.readOnly')).toBeInTheDocument()
    expect(screen.getByText('connectors.tools.destructive')).toBeInTheDocument()
    expect(screen.getByText('connectors.tools.openWorld')).toBeInTheDocument()

    const listSwitch = screen.getByRole('switch', { name: 'list_orders' })
    expect(listSwitch).toBeChecked()
    fireEvent.click(listSwitch)
    expect(onToggle).toHaveBeenCalledWith('list_orders', false)

    const deleteSwitch = screen.getByRole('switch', { name: 'delete_order' })
    expect(deleteSwitch).not.toBeChecked()
    fireEvent.click(deleteSwitch)
    expect(onToggle).toHaveBeenCalledWith('delete_order', true)
  })

  it('filters large tool lists with the search input', () => {
    const tools: ConnectorToolInfo[] = Array.from({ length: 8 }, (_, idx) => ({
      name: idx === 0 ? 'query_invoice' : `tool_${idx}`,
      description: idx === 0 ? 'Search invoices' : `Tool number ${idx}`,
      enabled: true,
    }))
    render(<ConnectorToolsList tools={tools} onToggle={vi.fn()} />)

    fireEvent.change(screen.getByRole('searchbox', { name: 'connectors.tools.search' }), {
      target: { value: 'invoice' },
    })
    expect(screen.getByText('query_invoice')).toBeInTheDocument()
    expect(screen.queryByText('tool_1')).not.toBeInTheDocument()
  })
})
