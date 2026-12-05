import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { ChevronDown, Folder, MessageSquare, MousePointerClick, Pencil, X } from 'lucide-react'
import { useTranslation, type TranslationKey } from '../../i18n'
import { attachmentGallerySources, attachmentImageSource } from '../../lib/attachmentImages'
import { getCachedDesktopImagePreview, readDesktopImagePreview } from '../../lib/composerAttachments'
import { getDesktopHost } from '../../lib/desktopHost'
import { isAbsoluteLocalPath } from '../../lib/handlePreviewLink'
import { buildOpenWithItems, describeFileType, type OpenWithItem } from '../../lib/openWithItems'
import { isRemoteServerMode } from '../../lib/serverModeState'
import type { GalleryImage } from './conversationImageGallery'
import { useOpenTargetStore } from '../../stores/openTargetStore'
import { useUIStore } from '../../stores/uiStore'
import { OpenWithMenu } from '@/components/composite/OpenWithMenu'
import { Badge } from '@/components/ui/Badge'
import { FileTypeIcon } from '@/components/ui/FileTypeIcon'
import { IconButton } from '@/components/ui/IconButton'
import { Tooltip } from '@/components/ui/Tooltip'
import { ImageGalleryModal } from './ImageGalleryModal'

export type AttachmentPreview = {
  id?: string
  type: 'image' | 'file'
  name: string
  path?: string
  data?: string
  mimeType?: string
  previewUrl?: string
  isDirectory?: boolean
  lineStart?: number
  lineEnd?: number
  diffSide?: 'old' | 'new'
  hunkId?: string
  note?: string
  referenceKind?: 'chat-selection'
  quote?: string
  selectionNumber?: number
}

const FILE_ICON_ACCENTS: Record<string, string> = {
  picture_as_pdf: 'var(--color-error)',
  docs: 'var(--color-info)',
  markdown: 'var(--color-code-property)',
  text_snippet: 'var(--color-text-secondary)',
  table_chart: 'var(--color-success)',
  slideshow: 'var(--color-warning)',
  folder_zip: 'var(--color-warning)',
  code: 'var(--color-code-keyword)',
  audio_file: 'var(--color-brand)',
  video_file: 'var(--color-code-function)',
  html: 'var(--color-warning)',
  image: 'var(--color-tertiary)',
  folder: 'var(--color-warning)',
  insert_drive_file: 'var(--color-text-secondary)',
}

function fileIconAccent(icon: string): string {
  return FILE_ICON_ACCENTS[icon] ?? FILE_ICON_ACCENTS.insert_drive_file!
}

type Props = {
  attachments: AttachmentPreview[]
  variant?: 'composer' | 'message'
  onRemove?: (id: string) => void
  /**
   * Composer-only: opens the shared annotation card for a pending annotated
   * chat-selection reference. History galleries pass nothing and stay read-only.
   */
  onEditAnnotation?: (attachment: AttachmentPreview, anchorRect: DOMRect) => void
}

export function AttachmentGallery({ attachments, variant = 'message', onRemove, onEditAnnotation }: Props) {
  const t = useTranslation()
  const [activeImageIndex, setActiveImageIndex] = useState<number | null>(null)
  const [openWith, setOpenWith] = useState<{ items: OpenWithItem[]; anchor: DOMRect; triggerEl: HTMLElement } | null>(null)
  // A path-backed preview can fail (file moved, or outside the paths the local
  // server is allowed to serve); those attachments fall back to the file card.
  const [unloadableImageSources, setUnloadableImageSources] = useState<ReadonlySet<string>>(() => new Set())
  const [fallbackPreviewsByPath, setFallbackPreviewsByPath] = useState<ReadonlyMap<string, string>>(() => new Map())
  const attemptedPreviewPathsRef = useRef<Set<string>>(new Set())
  const mountedRef = useRef(true)
  const desktopHost = getDesktopHost()

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const resolveEffectiveAttachment = useCallback((attachment: AttachmentPreview): AttachmentPreview => {
    if (attachment.type !== 'image' || attachment.previewUrl || attachment.data || !attachment.path) {
      return attachment
    }
    const fallback = fallbackPreviewsByPath.get(attachment.path) ?? getCachedDesktopImagePreview(attachment.path)
    return fallback ? { ...attachment, previewUrl: fallback } : attachment
  }, [fallbackPreviewsByPath])

  const { images, imageIndexBySlot } = useMemo(() => {
    const nextImages: GalleryImage[] = []
    const nextIndexBySlot = new Map<number, number>()
    attachments.forEach((attachment, slot) => {
      if (attachment.type !== 'image') return
      const sources = attachmentGallerySources(resolveEffectiveAttachment(attachment))
      if (!sources || unloadableImageSources.has(sources.src)) return
      nextIndexBySlot.set(slot, nextImages.length)
      nextImages.push({
        ...sources,
        name: attachment.name,
        ...(attachment.path ? { path: attachment.path } : {}),
      })
    })
    return { images: nextImages, imageIndexBySlot: nextIndexBySlot }
  }, [attachments, resolveEffectiveAttachment, unloadableImageSources])
  // Keep the layout decision tied to the authored attachment set, not to
  // transient load failures. Otherwise a two-image thumbnail row jumps to a
  // large single-image layout when one source errors and falls back to a card.
  const previewableImageCount = useMemo(
    () => attachments.filter((attachment) => (
      attachment.type === 'image' && Boolean(attachmentImageSource(resolveEffectiveAttachment(attachment)))
    )).length,
    [attachments, resolveEffectiveAttachment],
  )

  const markImageUnloadable = (src: string) => {
    setUnloadableImageSources((previous) => {
      if (previous.has(src)) return previous
      const next = new Set(previous)
      next.add(src)
      return next
    })
  }

  const handleImageError = (attachment: AttachmentPreview, src: string) => {
    markImageUnloadable(src)
    const filePath = attachment.path
    if (
      desktopHost.isDesktop
      && !isRemoteServerMode()
      && !attachment.previewUrl
      && !attachment.data
      && filePath
      && !fallbackPreviewsByPath.has(filePath)
      && !attemptedPreviewPathsRef.current.has(filePath)
    ) {
      attemptedPreviewPathsRef.current.add(filePath)
      void readDesktopImagePreview(filePath).then((previewUrl) => {
        if (!mountedRef.current || !previewUrl) return
        setFallbackPreviewsByPath((previous) => {
          if (previous.get(filePath) === previewUrl) return previous
          const next = new Map(previous)
          next.set(filePath, previewUrl)
          return next
        })
      })
    }
  }

  // Past its height cap the composer tray scrolls, so a card added out of view
  // would look as if the add did nothing. Scroll just far enough to show the
  // newest one. Not always the last card: uploads are listed ahead of
  // references. Every composer attachment carries an id.
  const composerTrayRef = useRef<HTMLDivElement>(null)
  // The gallery mounts only after the first attachment is added, so its first
  // render must be compared with an empty tray rather than skipped.
  const shownAttachmentIdsRef = useRef<ReadonlyArray<string | undefined>>([])
  useLayoutEffect(() => {
    const ids = attachments.map((attachment) => attachment.id)
    const shown = shownAttachmentIdsRef.current
    shownAttachmentIdsRef.current = ids
    const tray = composerTrayRef.current
    if (!tray) return
    let addedIndex = -1
    for (let index = ids.length - 1; index >= 0 && addedIndex < 0; index -= 1) {
      if (ids[index] && !shown.includes(ids[index])) addedIndex = index
    }
    // Adding a reference that is already attached moves its card to the end.
    if (addedIndex < 0 && ids.length === shown.length && ids[ids.length - 1] !== shown[shown.length - 1]) {
      addedIndex = ids.length - 1
    }
    const card = tray.children[addedIndex]
    if (!card) return
    const trayBox = tray.getBoundingClientRect()
    const cardBox = card.getBoundingClientRect()
    if (cardBox.bottom > trayBox.bottom) tray.scrollTop += cardBox.bottom - trayBox.bottom
    else if (cardBox.top < trayBox.top) tray.scrollTop -= trayBox.top - cardBox.top
  }, [attachments])

  if (attachments.length === 0) return null

  const isComposer = variant === 'composer'
  const isSelectionBatch = !isComposer && attachments.length > 1 && attachments.every((attachment) =>
    attachment.type === 'image' && typeof attachment.selectionNumber === 'number')

  const showOpenFailure = (name: string) => {
    useUIStore.getState().addToast({
      type: 'error',
      message: t('attachments.openFailed', { name }),
    })
  }

  const openLocalAttachment = (attachment: AttachmentPreview) => {
    if (!attachment.path) return
    void desktopHost.shell.openPath(attachment.path).catch(() => showOpenFailure(attachment.name))
  }

  const openAttachmentWith = (
    event: ReactMouseEvent<HTMLButtonElement>,
    attachment: AttachmentPreview,
  ) => {
    event.stopPropagation()
    if (!attachment.path) return
    if (openWith) {
      setOpenWith(null)
      return
    }

    const triggerEl = event.currentTarget
    const anchor = triggerEl.getBoundingClientRect()
    void (async () => {
      const targets = await useOpenTargetStore.getState().getTargetsForPath(attachment.path!)
      const items = buildOpenWithItems(
        { kind: 'file', absolutePath: attachment.path! },
        targets,
        {
          openInAppBrowser: () => {},
          openSystem: (path) => {
            void desktopHost.shell.openPath(path).catch(() => showOpenFailure(attachment.name))
          },
          openWorkspacePreview: () => {},
          openTarget: (targetId, path) => {
            void useOpenTargetStore.getState().openTarget(targetId, path)
              .catch(() => showOpenFailure(attachment.name))
          },
          t: (key, vars) => t(key as TranslationKey, vars),
        },
      )
      if (items.length > 0) setOpenWith({ items, anchor, triggerEl })
    })()
  }

  return (
    <>
      {isSelectionBatch ? (
        <div
          data-testid="preview-selection-batch"
          aria-label={t('attachments.selectionBatch', { count: attachments.length })}
          className="grid w-full max-w-[520px] grid-cols-2 gap-px overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-border)]"
        >
          {attachments.map((attachment, index) => {
            const effective = resolveEffectiveAttachment(attachment)
            const src = attachmentImageSource(effective)
            if (!src || unloadableImageSources.has(src)) return null
            const isLastOddItem = attachments.length % 2 === 1 && index === attachments.length - 1
            const note = attachment.note?.trim()
            return (
              <button
                key={attachment.id || `${attachment.name}-${index}`}
                type="button"
                data-selection-number={attachment.selectionNumber}
                aria-label={t('attachments.selectionItem', {
                  number: attachment.selectionNumber!,
                  name: attachment.name,
                })}
                title={note || attachment.name}
                onClick={() => setActiveImageIndex(imageIndexBySlot.get(index) ?? null)}
                className={[
                  'group/selection min-w-0 bg-[var(--color-surface-container-low)] text-left',
                  'focus-visible:relative focus-visible:z-[1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]',
                  isLastOddItem ? 'col-span-2' : '',
                ].join(' ')}
              >
                <span className="relative block h-28 overflow-hidden bg-[var(--color-surface)] after:pointer-events-none after:absolute after:inset-0 after:ring-1 after:ring-inset after:ring-[var(--color-border)]">
                  <img
                    src={src}
                    alt=""
                    onError={() => handleImageError(attachment, src)}
                    className="h-full w-full object-cover transition-transform duration-150 group-hover/selection:scale-[1.015] motion-reduce:transition-none"
                  />
                  <Badge
                    tone="brand"
                    size="sm"
                    pill={false}
                    mono
                    bordered
                    className="absolute left-2 top-2 shadow-[var(--shadow-card)]"
                  >
                    {attachment.selectionNumber}
                  </Badge>
                </span>
                <span className="flex min-h-11 min-w-0 items-center gap-2 border-t border-[var(--color-border)] px-2.5 py-1.5">
                  <span className="shrink-0 font-mono text-[11px] font-medium text-[var(--color-text-secondary)]">
                    {attachment.name}
                  </span>
                  {note && (
                    <span className="min-w-0 truncate text-[11px] text-[var(--color-text-tertiary)]">
                      {note}
                    </span>
                  )}
                </span>
              </button>
            )
          })}
        </div>
      ) : (
      // The composer's cards wrap, so without a cap every few references add a
      // row and the composer grows until the transcript above it is gone
      // (#1838). Two rows and part of a third stay in view; the rest scroll.
      // `p-1` gives the image remove badges, which sit 4px outside their
      // thumbnail, room inside the scroll box; `-m-1` keeps the cards in place.
      <div
        ref={isComposer ? composerTrayRef : undefined}
        data-testid={isComposer ? 'composer-attachment-tray' : undefined}
        className={isComposer
          ? 'scrollbar-autohide -m-1 flex max-h-[min(188px,24dvh)] flex-wrap items-center gap-2 overflow-y-auto overscroll-contain p-1'
          : 'flex max-w-full flex-wrap justify-end gap-2'}
      >
        {attachments.map((attachment, index) => {
          const effective = resolveEffectiveAttachment(attachment)
          const imageSrc = attachment.type === 'image' ? attachmentImageSource(effective) : undefined

          if (imageSrc && !unloadableImageSources.has(imageSrc)) {
            const src = imageSrc
            const selectionNote = attachment.note?.trim()
            const hasSelectionNote = !isComposer && !!selectionNote
            return (
              <div
                key={attachment.id || `${attachment.name}-${index}`}
                className={isComposer ? 'group relative' : 'relative flex max-w-full flex-col items-end gap-1.5'}
              >
                <button
                  type="button"
                  aria-label={t('attachments.open', { name: attachment.name })}
                  onClick={() => setActiveImageIndex(imageIndexBySlot.get(index) ?? null)}
                  className={
                    isComposer
                      ? 'relative overflow-hidden rounded-[var(--radius-card-inner)] bg-[var(--color-surface-container-low)] after:pointer-events-none after:absolute after:inset-0 after:rounded-[var(--radius-card-inner)] after:ring-1 after:ring-inset after:ring-[var(--color-border)]'
                      : 'relative overflow-hidden rounded-[var(--radius-card-inner)] bg-[var(--color-surface-container-low)] text-left after:pointer-events-none after:absolute after:inset-0 after:rounded-[var(--radius-card-inner)] after:ring-1 after:ring-inset after:ring-[var(--color-border)] hover:after:ring-[var(--color-outline)] motion-reduce:transition-none'
                  }
                >
                  <img
                    src={src}
                    alt={attachment.name}
                    onError={() => handleImageError(attachment, src)}
                    className={
                      isComposer
                        ? 'h-16 w-16 object-cover'
                        : previewableImageCount === 1
                          ? 'max-h-[340px] w-full max-w-[360px] object-cover'
                          : 'h-28 w-28 object-cover'
                    }
                  />
                </button>
                {hasSelectionNote && (
                  // `delay={0}` reproduces the CSS-transition tooltip this
                  // replaced, which appeared the moment the pointer landed.
                  <Tooltip
                    placement="top-end"
                    delay={0}
                    className="max-w-[min(340px,calc(100vw-3rem))] text-[13px]"
                    content={
                      <>
                        <span className="block text-[11px] font-medium opacity-70">
                          {t('attachments.selectionNoteTitle')}
                        </span>
                        <span className="mt-1 block whitespace-pre-wrap break-words">
                          {selectionNote}
                        </span>
                      </>
                    }
                  >
                    <span
                      aria-label={t('attachments.selectionNote', { note: selectionNote })}
                      title={selectionNote}
                      tabIndex={0}
                      className={[
                        'inline-flex h-7 max-w-[260px] items-center gap-1.5 rounded-[var(--radius-sm)] border',
                        'border-[var(--color-border)] bg-[var(--color-surface-container-low)] px-2.5',
                        'text-[12px] font-medium leading-none text-[var(--color-text-primary)]',
                        'transition-colors hover:border-[var(--color-primary-fixed-dim)] hover:bg-[var(--color-surface-container)]',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)] focus-visible:ring-offset-2',
                      ].join(' ')}
                    >
                      <MousePointerClick size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-[var(--color-text-tertiary)]" />
                      <span className="min-w-0 truncate">{attachment.name}</span>
                    </span>
                  </Tooltip>
                )}
                {onRemove && attachment.id && (
                  <button
                    type="button"
                    onClick={() => onRemove(attachment.id!)}
                    className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-error)] text-[var(--color-on-error)] opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
                    aria-label={t('attachments.remove', { name: attachment.name })}
                  >
                    <X size={12} strokeWidth={1.75} aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          }

          if (attachment.diffSide) {
            const lineRange = attachment.lineStart
              ? `L${attachment.lineStart}${attachment.lineEnd && attachment.lineEnd !== attachment.lineStart ? `-L${attachment.lineEnd}` : ''}`
              : ''
            const location = [
              attachment.path || attachment.name,
              '·',
              t(`workspace.diffReview.side.${attachment.diffSide}`),
              lineRange,
            ]
              .filter(Boolean)
              .join(' ')
            const note = attachment.note?.trim()
            const quotePreview = attachment.quote?.trim().replace(/\s+/g, ' ')

            return (
              <div
                key={attachment.id || `${attachment.name}-${index}`}
                data-testid="diff-comment-card"
                className="group/diff-comment flex max-w-[min(420px,100%)] min-w-[240px] items-start gap-2 rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-2.5 py-2 text-left"
              >
                <MessageSquare aria-hidden="true" size={15} className="mt-0.5 shrink-0 text-[var(--color-text-tertiary)]" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[11px] font-medium text-[var(--color-text-tertiary)]">
                    {location}
                  </span>
                  {note && (
                    <span className="mt-0.5 block text-[13px] font-medium leading-5 text-[var(--color-text-primary)]">
                      {note}
                    </span>
                  )}
                  {quotePreview && (
                    <span className="mt-0.5 block truncate font-mono text-[11px] leading-4 text-[var(--color-text-tertiary)]">
                      {quotePreview}
                    </span>
                  )}
                </span>
                {onRemove && attachment.id && (
                  <IconButton
                    icon={<X aria-hidden="true" size={14} />}
                    label={t('attachments.remove', { name: attachment.name })}
                    size="2xs"
                    tone="muted"
                    onClick={() => onRemove(attachment.id!)}
                  />
                )}
              </div>
            )
          }

          if (attachment.referenceKind === 'chat-selection') {
            // A chat annotation is a note about a passage, not a file. Show the
            // quoted passage first and the user's note under it, with no role
            // header: the card only needs the marked text and what the user
            // typed. Rendering it through the file card made it read like an
            // attachment: a document icon, the role as a file name, and the
            // quote as a path-like monospace line.
            const selectionNote = attachment.note?.trim()
            const selectionQuote = attachment.quote?.trim().replace(/\s+/g, ' ')
            const canEditSelection = !!onEditAnnotation && !!selectionNote
            return (
              <div
                key={attachment.id || `${attachment.name}-${index}`}
                data-annotation-reference-card="true"
                className={[
                  'group/file flex w-full max-w-[360px] min-w-0 items-start gap-2.5 rounded-[var(--radius-lg)]',
                  'border border-[var(--color-border)] bg-[var(--color-surface-container-lowest)] px-2.5 py-2 text-left text-[var(--color-text-secondary)]',
                ].join(' ')}
              >
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface)] text-[var(--color-text-tertiary)] shadow-[inset_0_0_0_1px_var(--color-border)]"
                >
                  <MessageSquare size={15} strokeWidth={1.75} />
                </span>
                <span className="min-w-0 flex-1">
                  {selectionQuote && (
                    <span className="line-clamp-2 block text-[13px] leading-5 text-[var(--color-text-primary)]">
                      {selectionQuote}
                    </span>
                  )}
                  {selectionNote && (
                    <span className="mt-1 line-clamp-2 block whitespace-pre-wrap break-words border-l-2 border-[var(--color-border)] pl-2 text-[12px] leading-[1.45] text-[var(--color-text-tertiary)]">
                      {selectionNote}
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-0.5">
                  {canEditSelection && (
                    <IconButton
                      icon={<Pencil size={14} strokeWidth={1.75} aria-hidden="true" />}
                      label={t('attachments.editAnnotation', { name: attachment.name })}
                      size="2xs"
                      tone="muted"
                      shape="circle"
                      onClick={(event) => {
                        event.stopPropagation()
                        const card = event.currentTarget.closest('[data-annotation-reference-card]')
                        onEditAnnotation!(
                          attachment,
                          card?.getBoundingClientRect() ?? event.currentTarget.getBoundingClientRect(),
                        )
                      }}
                    />
                  )}
                  {onRemove && attachment.id && (
                    <IconButton
                      icon={<X size={14} strokeWidth={1.75} aria-hidden="true" />}
                      label={t('attachments.remove', { name: attachment.name })}
                      size="2xs"
                      tone="muted"
                      shape="circle"
                      onClick={() => onRemove(attachment.id!)}
                    />
                  )}
                </span>
              </div>
            )
          }

          const lineLabel = attachment.lineStart
            ? `:L${attachment.lineStart}${attachment.lineEnd && attachment.lineEnd !== attachment.lineStart ? `-L${attachment.lineEnd}` : ''}`
            : ''
          const quotePreview = attachment.quote?.trim().replace(/\s+/g, ' ')
          const hasQuotePreview = !!quotePreview
          const note = attachment.note?.trim()
          const typeInfo = describeFileType(attachment.path || attachment.name)
          const fileIcon = attachment.isDirectory ? 'folder' : typeInfo.icon
          const typeLabel = attachment.isDirectory
            ? t('openWith.fileType.file')
            : typeInfo.ext || t(typeInfo.categoryKey as TranslationKey)
          const canOpenLocally =
            !isComposer &&
            !!attachment.path &&
            isAbsoluteLocalPath(attachment.path) &&
            desktopHost.isDesktop &&
            desktopHost.capabilities.shell

          const fileVisual = (
            <>
              <span
                aria-hidden="true"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-surface)] shadow-[inset_0_0_0_1px_var(--color-border)]"
                style={{ color: fileIconAccent(fileIcon) }}
              >
                {attachment.isDirectory
                  ? <Folder size={18} strokeWidth={1.75} aria-hidden="true" />
                  : <FileTypeIcon path={attachment.path || attachment.name} size={20} />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block min-w-0 max-w-[260px] truncate text-[13px] font-medium leading-5 text-[var(--color-text-primary)]">
                  {attachment.name}{lineLabel}
                </span>
                <span className="block truncate text-[11px] leading-4 text-[var(--color-text-tertiary)]">
                  {typeLabel}
                </span>
                {note && (
                  <span className="mt-0.5 block max-w-[320px] whitespace-pre-wrap break-words text-[13px] leading-5 text-[var(--color-text-primary)]">
                    {note}
                  </span>
                )}
                {hasQuotePreview && (
                  <span className="mt-0.5 block max-w-[320px] truncate font-mono text-[11px] leading-4 text-[var(--color-text-tertiary)]">
                    {quotePreview}
                  </span>
                )}
              </span>
            </>
          )

          if (canOpenLocally) return (
            <div
              key={attachment.id || `${attachment.name}-${index}`}
              data-file-extension={typeInfo.ext || undefined}
              className={[
                'group/file inline-flex max-w-full min-w-[220px] items-stretch overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border)]',
                'bg-[var(--color-surface-container-lowest)] text-[var(--color-text-secondary)]',
                'transition-colors hover:border-[var(--color-outline)] hover:bg-[var(--color-surface-container)]',
              ].join(' ')}
            >
              <button
                type="button"
                onClick={() => openLocalAttachment(attachment)}
                aria-label={t('attachments.open', { name: attachment.name })}
                title={attachment.path}
                className="flex min-h-12 min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
              >
                {fileVisual}
              </button>
              <button
                type="button"
                onClick={(event) => openAttachmentWith(event, attachment)}
                aria-label={t('openWith.title')}
                title={t('openWith.title')}
                className="flex w-9 shrink-0 items-center justify-center border-l border-[var(--color-border)] text-[var(--color-text-tertiary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-border-focus)]"
              >
                <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
          )

          return (
            <div
              key={attachment.id || `${attachment.name}-${index}`}
              data-file-extension={typeInfo.ext || undefined}
              className={[
                'group/file inline-flex max-w-full min-w-0 items-center gap-2.5 border border-[var(--color-border)]',
                'rounded-[var(--radius-lg)] bg-[var(--color-surface-container-lowest)] px-2.5 py-1.5 text-[var(--color-text-secondary)]',
              ].join(' ')}
            >
              {fileVisual}
              {onRemove && attachment.id && (
                <IconButton
                  icon={<X size={14} strokeWidth={1.75} aria-hidden="true" />}
                  label={t('attachments.remove', { name: attachment.name })}
                  size="2xs"
                  tone="muted"
                  shape="circle"
                  className={hasQuotePreview ? 'mt-0.5' : 'ml-0.5'}
                  onClick={() => onRemove(attachment.id!)}
                />
              )}
            </div>
          )
        })}
      </div>
      )}

      {activeImageIndex !== null && activeImageIndex >= 0 && (
        <ImageGalleryModal
          open={activeImageIndex !== null}
          images={images}
          activeIndex={activeImageIndex}
          onClose={() => setActiveImageIndex(null)}
          onSelect={setActiveImageIndex}
        />
      )}
      {openWith && (
        <OpenWithMenu
          items={openWith.items}
          anchor={openWith.anchor}
          triggerEl={openWith.triggerEl}
          onClose={() => setOpenWith(null)}
        />
      )}
    </>
  )
}
