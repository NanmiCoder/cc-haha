import { fireEvent, render, screen } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useChatAnnotationStore, type ChatAnnotationTargetInput } from '@/stores/chatAnnotationStore'
import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useWorkspaceChatContextStore } from '@/stores/workspaceChatContextStore'
import { ChatAnnotationCard, ChatAnnotationCardHost } from './ChatAnnotationCard'
import { CHAT_ANNOTATION_DRAFT_HIGHLIGHT } from './chatAnnotationHighlights'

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
    useChatStore.setState(useChatStore.getInitialState(), true)
    useChatStore.setState({
      sessions: { 'session-1': useChatStore.getState().getSession('session-1') },
    })
    useWorkspaceChatContextStore.setState(useWorkspaceChatContextStore.getInitialState(), true)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps the note field labelled but drops the redundant visible title', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)

    expect(screen.queryByText('Annotate selection')).toBeNull()
    expect(screen.getByRole('textbox')).toHaveAttribute('aria-label', 'Annotate selection')
  })

  it('highlights the selected quote while the card is open and clears on unmount', () => {
    const highlights = new Map<string, { ranges: Range[] }>()
    class TestHighlight {
      ranges: Range[] = []
      add(range: Range) {
        this.ranges.push(range)
      }
    }
    vi.stubGlobal('CSS', { highlights })
    vi.stubGlobal('Highlight', TestHighlight)
    const message = document.createElement('div')
    message.setAttribute('data-chat-message-id', 'assistant-1')
    message.textContent = 'Quoted chat text with more context.'
    document.body.appendChild(message)

    useChatAnnotationStore.getState().openCreate(target)
    const view = render(<ChatAnnotationCard />)

    expect(highlights.get(CHAT_ANNOTATION_DRAFT_HIGHLIGHT)?.ranges[0]?.toString())
      .toBe('Quoted chat text')

    view.unmount()
    expect(highlights.has(CHAT_ANNOTATION_DRAFT_HIGHLIGHT)).toBe(false)
    message.remove()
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

  it('asks the owning composer to take focus after confirming', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Explain this part.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))

    expect(useChatStore.getState().sessions['session-1']?.composerFocusRequest).toEqual(expect.any(Number))
  })

  it('does not ask for composer focus when cancelling', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(useChatStore.getState().sessions['session-1']?.composerFocusRequest ?? null).toBeNull()
  })

  it('prefills the existing note in edit mode and updates the same reference in place', () => {
    useWorkspaceChatContextStore.getState().addReference('session-1', {
      id: 'reference-1',
      kind: 'chat-selection',
      path: 'chat://assistant/assistant-1',
      name: 'Assistant message',
      quote: 'Quoted chat text',
      note: 'Existing note',
      sourceRole: 'assistant',
      messageId: 'assistant-1',
    })
    const updateReference = vi.spyOn(useWorkspaceChatContextStore.getState(), 'updateReference')
    useChatAnnotationStore.getState().openEdit({ ...target, referenceId: 'reference-1', note: 'Existing note' })
    render(<ChatAnnotationCard />)

    expect(screen.getByRole('textbox')).toHaveValue('Existing note')
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Revised note  ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save annotation' }))

    expect(updateReference).toHaveBeenCalledTimes(1)
    expect(updateReference).toHaveBeenCalledWith('session-1', 'reference-1', { note: 'Revised note' })
    const references = useWorkspaceChatContextStore.getState().referencesBySession['session-1'] ?? []
    expect(references).toHaveLength(1)
    expect(references[0]).toMatchObject({
      id: 'reference-1',
      quote: 'Quoted chat text',
      note: 'Revised note',
      sourceRole: 'assistant',
      messageId: 'assistant-1',
    })
    expect(useChatAnnotationStore.getState().target).toBeNull()
  })

  it('submits on Enter and leaves Shift+Enter for a newline', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)
    const textbox = screen.getByRole('textbox')
    fireEvent.change(textbox, { target: { value: 'First line' } })

    // Shift+Enter is a newline, so the note is neither submitted nor closed.
    fireEvent.keyDown(textbox, { key: 'Enter', shiftKey: true })
    expect(useChatAnnotationStore.getState().target).not.toBeNull()
    expect(useWorkspaceChatContextStore.getState().referencesBySession).toEqual({})

    fireEvent.keyDown(textbox, { key: 'Enter' })
    expect(useChatAnnotationStore.getState().target).toBeNull()
    expect(useWorkspaceChatContextStore.getState().referencesBySession['session-1']).toMatchObject([
      { quote: 'Quoted chat text', note: 'First line' },
    ])
  })

  it('does not submit on Enter while an IME composition is active', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)
    const textbox = screen.getByRole('textbox')
    fireEvent.change(textbox, { target: { value: '输入中' } })

    fireEvent.keyDown(textbox, { key: 'Enter', isComposing: true })

    expect(useChatAnnotationStore.getState().target).not.toBeNull()
    expect(useWorkspaceChatContextStore.getState().referencesBySession).toEqual({})
  })

  it('keeps Save disabled in edit mode when the note is cleared or blank', () => {
    useChatAnnotationStore.getState().openEdit({ ...target, referenceId: 'reference-1', note: 'Existing note' })
    render(<ChatAnnotationCard />)

    expect(screen.getByRole('button', { name: 'Save annotation' })).toBeEnabled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '   ' } })
    expect(screen.getByRole('button', { name: 'Save annotation' })).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } })
    expect(screen.getByRole('button', { name: 'Save annotation' })).toBeDisabled()
  })

  it('cancels edit mode without writing anything', () => {
    useWorkspaceChatContextStore.getState().addReference('session-1', {
      id: 'reference-1',
      kind: 'chat-selection',
      path: 'chat://assistant/assistant-1',
      name: 'Assistant message',
      quote: 'Quoted chat text',
      note: 'Existing note',
      sourceRole: 'assistant',
      messageId: 'assistant-1',
    })
    useChatAnnotationStore.getState().openEdit({ ...target, referenceId: 'reference-1', note: 'Existing note' })
    render(<ChatAnnotationCard />)

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Discard me.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    const references = useWorkspaceChatContextStore.getState().referencesBySession['session-1'] ?? []
    expect(references).toHaveLength(1)
    expect(references[0]?.note).toBe('Existing note')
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

  it('labels edit mode with Save annotation instead of Add', () => {
    useChatAnnotationStore.getState().openEdit({ ...target, referenceId: 'reference-1', note: 'Existing note' })
    render(<ChatAnnotationCard />)

    expect(screen.getByRole('button', { name: 'Save annotation' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
  })

  it('keeps the open card and its typed note when the document scrolls', () => {
    useChatAnnotationStore.getState().openCreate(target)
    render(<ChatAnnotationCard />)

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Keep this draft.' } })
    fireEvent.scroll(document)

    expect(screen.getByRole('dialog', { name: 'Annotate selection' })).toBeInTheDocument()
    expect(screen.getByRole('textbox')).toHaveValue('Keep this draft.')
    expect(useChatAnnotationStore.getState().target).not.toBeNull()
  })

  it('renders the card only in the transcript that owns the target session', () => {
    useChatAnnotationStore.getState().openCreate(target)

    const { rerender } = render(<ChatAnnotationCardHost sessionId="session-2" />)
    expect(screen.queryByRole('dialog')).toBeNull()

    rerender(<ChatAnnotationCardHost sessionId="session-1" />)
    expect(screen.getByRole('dialog', { name: 'Annotate selection' })).toBeInTheDocument()

    rerender(<ChatAnnotationCardHost sessionId={undefined} />)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
