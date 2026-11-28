import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

const ModalDepthContext = createContext(0)

function isTopmostModal(dialog: HTMLElement): boolean {
  const openDialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
  let topmost: HTMLElement | null = null
  let maxDepth = -1
  for (const candidate of openDialogs) {
    const depth = Number(candidate.dataset.modalDepth ?? '0')
    if (depth >= maxDepth) {
      maxDepth = depth
      topmost = candidate
    }
  }
  return topmost === dialog
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

type ModalProps = {
  open: boolean
  onClose: () => void
  title?: string
  children: ReactNode
  width?: number
  footer?: ReactNode
  variant?: 'dialog' | 'media' | 'lightbox'
  className?: string
  typography?: 'editorial' | 'interface'
}

export function Modal({
  open,
  onClose,
  title,
  children,
  width = 560,
  footer,
  variant = 'dialog',
  className = '',
  typography = 'editorial',
}: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const depth = useContext(ModalDepthContext)

  useEffect(() => {
    if (!open) return
    const previousFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    const dialog = dialogRef.current
    const firstFocusable = dialog?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR)
    ;(firstFocusable ?? dialog)?.focus()

    return () => {
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      const dialog = dialogRef.current
      if (!dialog) return
      // Only the topmost open modal owns Escape and Tab focus trapping so a
      // nested modal (e.g. a lightbox opened from a preview dialog) closes and
      // traps focus independently without dismissing or stealing focus to the
      // dialog underneath.
      if (!isTopmostModal(dialog)) return

      if (event.key === 'Escape') {
        onClose()
        return
      }
      if (event.key !== 'Tab') return

      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
      if (focusable.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }

      const first = focusable[0]!
      const last = focusable[focusable.length - 1]!
      const focusOutsideDialog = !dialog.contains(document.activeElement)
      if (event.shiftKey && (document.activeElement === first || focusOutsideDialog)) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (document.activeElement === last || focusOutsideDialog)) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div className="fixed inset-0 z-[var(--z-dialog)] flex items-center justify-center [-webkit-app-region:no-drag]">
      {/* Backdrop */}
      <div
        className={`absolute inset-0 transition-opacity duration-200 ${variant === 'lightbox' ? 'bg-[var(--color-lightbox-scrim)]' : 'dialog-backdrop'}`}
        onClick={onClose}
      />

      {/* Modal content */}
      <div
        ref={dialogRef}
        // 20px — the top of the corner scale, reserved for dialogs.
        // `.dialog-panel` provides frosted glass with specular rim + ambient
        // shadow and falls back to opaque `--color-surface-dialog` via `@supports`.
        className={(variant === 'lightbox'
          ? 'relative flex h-dvh w-screen flex-col overflow-hidden text-[var(--color-media-fg)]'
          : variant === 'media'
          ? 'popover-motion relative flex h-[calc(100dvh-24px)] w-[calc(100vw-24px)] flex-col overflow-hidden rounded-[var(--radius-2xl)] bg-[var(--color-media-bg)] text-[var(--color-media-fg)]'
          : 'dialog-panel popover-motion relative flex max-h-[85vh] flex-col rounded-[var(--radius-3xl)]') + (className ? ` ${className}` : '')}
        style={variant === 'lightbox' ? undefined : variant === 'media'
          ? { maxHeight: 'calc(100dvh - 24px)', maxWidth: 'calc(100vw - 24px)' }
          : { width, maxWidth: 'calc(100vw - 48px)' }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-modal-depth={depth}
        tabIndex={-1}
      >
        {title && variant === 'dialog' && (
          <div className="flex items-start justify-between gap-4 px-6 pt-6 pb-0">
            <h2
              // 18px semibold: a dialog title names the task, it is not a page
              // headline. The old 22px bold out-shouted the dialog's own content.
              className="text-[18px] font-semibold leading-7 text-[var(--color-text-primary)]"
              style={{ fontFamily: typography === 'interface' ? 'inherit' : 'var(--font-headline)' }}
            >
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close dialog"
              className="-mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-control)] text-[var(--color-text-tertiary)] transition-[background-color,color,transform] duration-150 hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] motion-reduce:active:scale-100"
            >
              <X size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
          </div>
        )}

        <ModalDepthContext.Provider value={depth + 1}>
          <div className={variant !== 'dialog'
            ? 'min-h-0 flex-1 overflow-hidden'
            : 'scrollbar-autohide flex-1 overflow-y-auto px-6 py-4'}>
            {children}
          </div>

          {footer && (
            <div className="px-6 pb-6 pt-0 flex justify-end gap-2">
              {footer}
            </div>
          )}
        </ModalDepthContext.Provider>
      </div>
    </div>,
    document.body,
  )
}
