import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { beforeEach, describe, expect, it } from 'vitest'
import { useChatAnnotationStore, type ChatAnnotationTargetInput } from '@/stores/chatAnnotationStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useWorkspaceChatContextStore } from '@/stores/workspaceChatContextStore'
import { ChatAnnotationCard } from './ChatAnnotationCard'

const target: ChatAnnotationTargetInput = {
  sessionId: 'session-1',
  quote: 'Quoted chat text',
  x: 10,
  y: 20,
  sourceRole: 'assistant',
  messageId: 'assistant-1',
}

describe('ChatAnnotationCard', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    useChatAnnotationStore.setState({ target: null })
    useWorkspaceChatContextStore.setState(useWorkspaceChatContextStore.getInitialState(), true)
  })

  it('renders nothing while no annotation is being drafted', () => {
    render(<ChatAnnotationCard />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('keeps Add disabled until the note is non-blank', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)

    expect(screen.getByRole('dialog', { name: 'Annotate selection' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()

    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } })
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Needs a clearer name.' } })
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled()
  })

  it('writes one chat-selection reference with quote and note on submit', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Explain this part.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(useWorkspaceChatContextStore.getState().referencesBySession['session-1']).toMatchObject([
      {
        kind: 'chat-selection',
        path: 'chat://assistant/assistant-1',
        name: 'Assistant message',
        quote: 'Quoted chat text',
        note: 'Explain this part.',
        sourceRole: 'assistant',
        messageId: 'assistant-1',
      },
    ])
    expect(useChatAnnotationStore.getState().target).toBeNull()
  })

  it('closes edit mode without writing in ticket 01', () => {
    useChatAnnotationStore.getState().openEdit({ ...target, referenceId: 'reference-1', note: 'Existing note' })
    render(<ChatAnnotationCard />)

    expect(screen.getByRole('textbox')).toHaveValue('Existing note')
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(useWorkspaceChatContextStore.getState().referencesBySession).toEqual({})
    expect(useChatAnnotationStore.getState().target).toBeNull()
  })

  it('cancels without writing a reference', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Discard me.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(useWorkspaceChatContextStore.getState().referencesBySession).toEqual({})
    expect(useChatAnnotationStore.getState().target).toBeNull()
  })
})
