import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RemoteWindowModeDialog } from './RemoteWindowModeDialog'
import { useServerConnectionStore } from '@/stores/serverConnectionStore'

describe('RemoteWindowModeDialog', () => {
  const answerSpy = vi.fn().mockResolvedValue(true)
  const cancelSpy = vi.fn()

  beforeEach(() => {
    answerSpy.mockClear()
    cancelSpy.mockClear()
    useServerConnectionStore.setState({
      pendingWindowModeChoice: { targetProfileId: 'srv-ubuntu', targetName: 'Ubuntu Cloud' },
      switching: false,
      answerWindowModeChoice: answerSpy,
      cancelPendingWindowModeChoice: cancelSpy,
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('offers only the two window choices and cancel, never a stop option', async () => {
    render(<RemoteWindowModeDialog />)

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toMatch(/Ubuntu Cloud/)

    expect(screen.getByRole('button', { name: /Open in new window/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Switch in this window/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Cancel$/i })).toBeInTheDocument()
    // Opening a window never tears down the local service, so this path must
    // not present a way to stop it.
    expect(screen.queryByRole('button', { name: /stop local/i })).toBeNull()
  })

  it('answers with the chosen mode and does not remember unless ticked', async () => {
    render(<RemoteWindowModeDialog />)
    await screen.findByRole('dialog')

    fireEvent.click(screen.getByRole('button', { name: /Open in new window/i }))
    await waitFor(() => expect(answerSpy).toHaveBeenCalledWith('newWindow', false))
  })

  it('remembers the choice only when the checkbox is ticked', async () => {
    render(<RemoteWindowModeDialog />)
    await screen.findByRole('dialog')

    fireEvent.click(screen.getByRole('checkbox', { name: /Remember my choice/i }))
    fireEvent.click(screen.getByRole('button', { name: /Switch in this window/i }))

    await waitFor(() => expect(answerSpy).toHaveBeenCalledWith('currentWindow', true))
  })

  it('cancels without recording any choice', async () => {
    render(<RemoteWindowModeDialog />)
    await screen.findByRole('dialog')

    fireEvent.click(screen.getByRole('checkbox', { name: /Remember my choice/i }))
    fireEvent.click(screen.getByRole('button', { name: /^Cancel$/i }))

    expect(cancelSpy).toHaveBeenCalledTimes(1)
    expect(answerSpy).not.toHaveBeenCalled()
  })

  it('renders nothing when no choice is pending', () => {
    useServerConnectionStore.setState({ pendingWindowModeChoice: null })

    render(<RemoteWindowModeDialog />)

    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('clears a ticked box between questions so a later dialog starts fresh', async () => {
    const { rerender } = render(<RemoteWindowModeDialog />)
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('checkbox', { name: /Remember my choice/i }))
    expect(screen.getByRole('checkbox', { name: /Remember my choice/i })).toBeChecked()

    // Answering resets the per-question checkbox.
    fireEvent.click(screen.getByRole('button', { name: /Open in new window/i }))
    await waitFor(() => expect(answerSpy).toHaveBeenCalledWith('newWindow', true))

    useServerConnectionStore.setState({
      pendingWindowModeChoice: { targetProfileId: 'srv-other', targetName: 'Other' },
    })
    rerender(<RemoteWindowModeDialog />)

    expect(screen.getByRole('checkbox', { name: /Remember my choice/i })).not.toBeChecked()
  })
})
