import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { HiddenProjectsDialog } from '@/components/layout/HiddenProjectsDialog'
import { useSettingsStore } from '@/stores/settingsStore'

const originalLocale = useSettingsStore.getState().locale
beforeAll(() => useSettingsStore.setState({ locale: 'en' }))
afterAll(() => useSettingsStore.setState({ locale: originalLocale }))

function setup() {
  const paths = new Set(['/work/app', '/other/app'])
  const callbacks = { onClose: vi.fn(), onRestore: vi.fn(), onRestoreAll: vi.fn() }
  const { rerender } = render(<HiddenProjectsDialog paths={paths} {...callbacks} />)
  return {
    ...callbacks,
    updatePaths: (next: string[]) => rerender(
      <HiddenProjectsDialog paths={new Set(next)} {...callbacks} />,
    ),
  }
}

describe('HiddenProjectsDialog', () => {
  it('restores the exact path and reflects the remaining projects supplied by the parent', () => {
    const { onRestore, onRestoreAll, updatePaths } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Restore to Sidebar /other/app' }))
    expect(onRestore).toHaveBeenCalledExactlyOnceWith('/other/app')
    expect(onRestoreAll).not.toHaveBeenCalled()

    updatePaths(['/work/app'])
    const dialog = screen.getByRole('dialog', { name: 'Restore hidden projects (1)' })
    expect(within(dialog).getByText('/work/app')).toBeInTheDocument()
    expect(within(dialog).queryByText('/other/app')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: 'Restore all' })).not.toBeInTheDocument()
  })

  it('cancels the nested confirmation without closing the list or restoring anything', () => {
    const { onClose, onRestore, onRestoreAll } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Restore all' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog', { name: 'Restore all' })).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(onRestore).not.toHaveBeenCalled()
    expect(onRestoreAll).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Close dialog' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('restores all only after explicit confirmation with the current count', () => {
    const { onRestore, onRestoreAll, updatePaths } = setup()
    fireEvent.click(screen.getByRole('button', { name: 'Restore all' }))
    updatePaths(['/work/app', '/other/app', '/third/app'])
    const confirmation = screen.getByRole('dialog', { name: 'Restore all' })
    expect(confirmation).toHaveTextContent('Restore all 3 hidden projects?')
    expect(onRestoreAll).not.toHaveBeenCalled()
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Restore all' }))
    expect(onRestoreAll).toHaveBeenCalledTimes(1)
    expect(onRestore).not.toHaveBeenCalled()
  })
})
