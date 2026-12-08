import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UserConfigForm } from './UserConfigForm'
import type { ConnectorUserConfigField } from '@/types/connector'

vi.mock('@/i18n', () => ({ useTranslation: () => (key: string) => key }))

afterEach(cleanup)

const fields: ConnectorUserConfigField[] = [
  { key: 'apiKey', title: 'API Token', type: 'string', sensitive: true, required: true, placeholder: 'sk-...' },
  { key: 'env', title: 'Environment', type: 'string', options: ['prod', 'staging'], required: true },
  { key: 'timeout', title: 'Timeout (ms)', type: 'number', default: 3000 },
  { key: 'strict', title: 'Strict TLS', type: 'boolean', description: 'Verify certificates' },
]

describe('UserConfigForm', () => {
  it('renders password, select, number, and switch inputs with accessible labels and fires typed changes', () => {
    const onChange = vi.fn()
    render(
      <UserConfigForm
        fields={fields}
        values={{ apiKey: '', env: 'prod', timeout: 5000, strict: false }}
        configuredSecretKeys={['apiKey']}
        onChange={onChange}
      />,
    )

    const tokenInput = screen.getByLabelText('API Token')
    expect(tokenInput).toHaveAttribute('type', 'password')
    expect(screen.getByText('connectors.secretConfigured')).toBeInTheDocument()
    fireEvent.change(tokenInput, { target: { value: 'secret-123' } })
    expect(onChange).toHaveBeenCalledWith('apiKey', 'secret-123')

    const envTrigger = screen.getByLabelText(/Environment/)
    expect(envTrigger.tagName).toBe('BUTTON')
    expect(envTrigger).toHaveTextContent('prod')
    fireEvent.click(envTrigger)
    fireEvent.click(within(screen.getByRole('listbox', { name: 'Environment' })).getByRole('option', { name: 'staging' }))
    expect(onChange).toHaveBeenCalledWith('env', 'staging')

    const timeoutInput = screen.getByLabelText('Timeout (ms)')
    fireEvent.change(timeoutInput, { target: { value: '1200' } })
    expect(onChange).toHaveBeenCalledWith('timeout', 1200)

    const strictSwitch = screen.getByRole('switch', { name: 'Strict TLS' })
    expect(strictSwitch).not.toBeChecked()
    fireEvent.click(strictSwitch)
    expect(onChange).toHaveBeenCalledWith('strict', true)
  })

  it('announces validation errors with role="alert" and marks fields invalid', () => {
    render(
      <UserConfigForm
        fields={[fields[0]!]}
        values={{}}
        invalidFields={{ apiKey: 'Required field' }}
        onChange={vi.fn()}
      />,
    )

    expect(screen.getByLabelText(/API Token/)).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('Required field')
  })
})
