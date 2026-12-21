import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Modal } from '@/components/ui/Modal'
import { DropdownField, type DropdownFieldOption } from './DropdownField'

afterEach(cleanup)

const OPTIONS: DropdownFieldOption<'none' | 'api-key' | 'oauth'>[] = [
  { value: 'none', label: 'No authentication', description: 'Public or open intranet server' },
  { value: 'api-key', label: 'API key', description: 'Send a secret token in a header or query' },
  { value: 'oauth', label: 'OAuth 2.1', description: 'Browser authorization flow' },
]

describe('DropdownField', () => {
  it('wires its label to a forwardRef button trigger without console warnings and selects portaled options', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const onChange = vi.fn()
    const { container } = render(
      <DropdownField
        label="Authentication"
        options={OPTIONS}
        value="none"
        onChange={onChange}
      />,
    )

    const trigger = screen.getByLabelText('Authentication')
    expect(trigger.tagName).toBe('BUTTON')
    expect(trigger).toHaveAttribute('aria-haspopup', 'listbox')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveTextContent('No authentication')

    fireEvent.click(trigger)
    const listbox = screen.getByRole('listbox', { name: 'Authentication' })
    expect(container).not.toContainElement(listbox)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(within(listbox).getByText('Send a secret token in a header or query')).toBeInTheDocument()

    fireEvent.click(within(listbox).getByRole('option', { name: /API key/ }))
    expect(onChange).toHaveBeenCalledWith('api-key')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('supports keyboard navigation, Escape restoration, validation errors, and disabled state', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <DropdownField
        label="Authentication"
        options={OPTIONS}
        value="none"
        error="Selection required"
        onChange={onChange}
      />,
    )

    const trigger = screen.getByLabelText('Authentication')
    expect(trigger).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('Selection required')

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const listbox = screen.getByRole('listbox')
    fireEvent.keyDown(listbox, { key: 'ArrowDown' })
    fireEvent.keyDown(listbox, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('api-key')

    fireEvent.click(trigger)
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()

    rerender(
      <DropdownField
        label="Authentication"
        options={OPTIONS}
        value="api-key"
        disabled
        onChange={onChange}
      />,
    )
    const disabledTrigger = screen.getByLabelText('Authentication')
    expect(disabledTrigger).toBeDisabled()
    fireEvent.click(disabledTrigger)
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('syncs width on label click and closes only the listbox on Escape inside a Modal', () => {
    const onCloseModal = vi.fn()
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName === 'DIV' && this.querySelector('label')) {
        return { width: 420, height: 60, top: 100, bottom: 160, left: 40, right: 460 } as DOMRect
      }
      return { width: 420, height: 32, top: 128, bottom: 160, left: 40, right: 460 } as DOMRect
    })

    try {
      render(
        <Modal open onClose={onCloseModal} title="Test modal">
          <DropdownField
            label="Authentication"
            options={OPTIONS}
            value="none"
            onChange={vi.fn()}
          />
        </Modal>,
      )

      // Clicking the associated <label> fires click on the trigger and measures wrapper width.
      fireEvent.click(screen.getByText('Authentication'))
      const listbox = screen.getByRole('listbox', { name: 'Authentication' })
      expect(listbox).toHaveStyle({ width: '420px' })

      // First Escape dismisses only the portaled dropdown, leaving the modal open.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      expect(onCloseModal).not.toHaveBeenCalled()
      expect(screen.getByLabelText('Authentication')).toHaveFocus()

      // Second Escape closes the modal itself.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(onCloseModal).toHaveBeenCalledTimes(1)
    } finally {
      rectSpy.mockRestore()
    }
  })
})
