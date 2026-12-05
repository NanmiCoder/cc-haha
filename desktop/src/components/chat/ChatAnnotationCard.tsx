import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Button } from '@/components/ui/Button'
import { TextArea } from '@/components/ui/TextArea'
import { useSelectionPopoverDismiss, clearWindowSelection } from '@/hooks/useSelectionPopoverDismiss'
import { useTranslation } from '@/i18n'
import { useChatAnnotationStore, type ChatAnnotationTarget } from '@/stores/chatAnnotationStore'
import { useChatStore } from '@/stores/chatStore'
import { useWorkspaceChatContextStore } from '@/stores/workspaceChatContextStore'
import { clearAnnotationDraftHighlight, paintAnnotationDraftHighlight } from './chatAnnotationHighlights'

// Scrolling must not dismiss the card: the note textarea and quote block both
// scroll, and the transcript auto-scrolls while streaming. Outside pointerdown,
// contextmenu, and Escape still close it.
function ignoreScroll() {
  // Intentionally keep the card open while its scroller or the transcript moves.
}

/**
 * Per-transcript host for the floating annotation card. Several MessageLists
 * can be mounted at once (retained main chat, side chat, route layers), and
 * they all read the same global target. Only the list whose session owns the
 * target may render the card; otherwise each host registers its own dismiss
 * handler and clicking the visible card looks "outside" to the others.
 */
export function ChatAnnotationCardHost({ sessionId }: { sessionId: string | null | undefined }) {
  const target = useChatAnnotationStore((state) => state.target)
  if (!target || !sessionId || target.sessionId !== sessionId) return null
  return <ChatAnnotationCard />
}

/**
 * Shared floating annotation card. It reads the single open target from the
 * store, so MessageList renders one through the host for the whole transcript
 * (and the composer can reuse it in ticket 02).
 */
export function ChatAnnotationCard() {
  const target = useChatAnnotationStore((state) => state.target)
  const close = useChatAnnotationStore((state) => state.close)
  if (!target) return null
  // Remount when the open target changes so the note input re-syncs from the
  // new target instead of keeping the previous draft.
  const targetKey = [
    target.mode,
    target.sessionId,
    target.referenceId ?? target.messageId,
    target.x,
    target.y,
    target.quote,
  ].join('\0')
  return <ChatAnnotationCardBody key={targetKey} target={target} onClose={close} />
}

function ChatAnnotationCardBody({
  target,
  onClose,
}: {
  target: ChatAnnotationTarget
  onClose: () => void
}) {
  const t = useTranslation()
  const cardRef = useRef<HTMLDivElement>(null)
  const addReference = useWorkspaceChatContextStore((state) => state.addReference)
  const updateReference = useWorkspaceChatContextStore((state) => state.updateReference)
  const requestComposerFocus = useChatStore((state) => state.requestComposerFocus)
  const [note, setNote] = useState(target.note ?? '')

  // The note field takes focus, which drops the native selection. Keep the
  // quote visibly marked while this card is open instead.
  useLayoutEffect(() => {
    paintAnnotationDraftHighlight(document, target.messageId, target.quote)
    return () => clearAnnotationDraftHighlight()
  }, [target.messageId, target.quote])

  // Treat the card as the popover: clicks inside (textarea, buttons) stay,
  // everything else dismisses. The hook also clears the window selection.
  useSelectionPopoverDismiss({
    active: true,
    popoverRef: cardRef,
    onDismiss: onClose,
    // Keep the draft when the card's own scroller or the transcript scrolls.
    onScroll: ignoreScroll,
  })

  const cancel = useCallback(() => {
    onClose()
    clearWindowSelection()
  }, [onClose])

  const submit = useCallback(() => {
    const trimmed = note.trim()
    if (!trimmed) return
    if (target.mode === 'edit') {
      // Only the note is editable, and the reference is updated by id in place.
      if (!target.referenceId) return
      updateReference(target.sessionId, target.referenceId, { note: trimmed })
    } else {
      addReference(target.sessionId, {
        kind: 'chat-selection',
        path: `chat://${target.sourceRole}/${target.messageId}`,
        name: target.sourceRole === 'assistant'
          ? t('chat.assistantMessageReference')
          : t('chat.userMessageReference'),
        quote: target.quote,
        note: trimmed,
        sourceRole: target.sourceRole,
        messageId: target.messageId,
      })
    }
    onClose()
    clearWindowSelection()
    // Confirming hands the turn back to the user: put the caret in the composer
    // so they can keep typing without reaching for the mouse.
    requestComposerFocus(target.sessionId)
  }, [addReference, note, onClose, requestComposerFocus, t, target, updateReference])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      cancel()
      return
    }
    // Enter confirms, Shift+Enter inserts a newline. The keyCode 229 guard and
    // isComposing check keep IME candidate selection (Chinese, Japanese) from
    // submitting a half-typed note.
    if (event.key !== 'Enter' || event.shiftKey) return
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    submit()
  }, [cancel, submit])

  return createPortal(
    <div
      ref={cardRef}
      role="dialog"
      aria-label={t('chat.annotationTitle')}
      onKeyDown={handleKeyDown}
      className="fixed flex w-[360px] max-w-[calc(100vw-24px)] flex-col gap-2 rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] p-3 shadow-[var(--shadow-overlay)]"
      style={{ left: target.x, top: target.y, zIndex: 'var(--z-popover)' }}
    >
      <blockquote className="max-h-28 overflow-auto whitespace-pre-wrap border-l-2 border-[var(--color-border)] pl-2.5 text-[12px] leading-5 text-[var(--color-text-secondary)]">
        {target.quote}
      </blockquote>
      <TextArea
        autoFocus
        aria-label={t('chat.annotationTitle')}
        placeholder={t('chat.annotationPlaceholder')}
        value={note}
        rows={3}
        maxLength={8000}
        onChange={(event) => setNote(event.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={cancel}>{t('common.cancel')}</Button>
        <Button disabled={!note.trim()} onClick={submit}>
          {target.mode === 'edit' ? t('chat.annotationSave') : t('chat.annotationSubmit')}
        </Button>
      </div>
    </div>,
    document.body,
  )
}
