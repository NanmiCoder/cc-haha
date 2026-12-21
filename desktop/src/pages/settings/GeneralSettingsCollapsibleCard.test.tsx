import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it } from 'vitest'
import { GeneralSettingsCollapsibleCard } from './GeneralSettingsCollapsibleCard'

function ControlledCard({ initialOpen = false }: { initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen)
  return (
    <GeneralSettingsCollapsibleCard
      data-testid="collapsible-card"
      title="Advanced settings"
      description="Low-frequency controls."
      badges={<span>2 items</span>}
      open={open}
      onToggle={() => setOpen((current) => !current)}
    >
      <div>
        <label htmlFor="draft-field">Draft value</label>
        <input id="draft-field" defaultValue="" />
      </div>
    </GeneralSettingsCollapsibleCard>
  )
}

describe('GeneralSettingsCollapsibleCard', () => {
  afterEach(() => cleanup())

  it('starts collapsed with heading level 3 semantics, expands and collapses cleanly, and preserves child state', () => {
    render(<ControlledCard />)

    const trigger = screen.getByRole('button', { name: 'Advanced settings' })
    expect(trigger).toHaveAttribute('type', 'button')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('heading', { level: 3, name: 'Advanced settings' })).toBeInTheDocument()
    expect(screen.getByText('2 items')).toBeInTheDocument()

    const panelId = trigger.getAttribute('aria-controls')
    expect(panelId).toBeTruthy()
    expect(document.getElementById(panelId!)).toHaveAttribute('hidden')
    expect(screen.queryByRole('textbox', { name: 'Draft value' })).not.toBeInTheDocument()

    // Expand and type a draft.
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const input = screen.getByRole('textbox', { name: 'Draft value' })
    fireEvent.change(input, { target: { value: 'keep-me' } })

    // Collapse back down.
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('textbox', { name: 'Draft value' })).not.toBeInTheDocument()

    // Re-expanding retains the child's mounted state.
    fireEvent.click(trigger)
    expect(screen.getByRole('textbox', { name: 'Draft value' })).toHaveValue('keep-me')
  })
})
