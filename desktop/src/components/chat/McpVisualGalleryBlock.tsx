import { useMemo, useState } from 'react'
import { ExternalLink, Image as ImageIcon, Play } from 'lucide-react'

import { Badge } from '@/components/ui/Badge'
import { IconButton } from '@/components/ui/IconButton'
import { useTranslation } from '@/i18n'
import { openExternalHttpUrl } from '@/lib/docsLinks'
import { AuthedImage } from './AuthedImage'
import { ImageGalleryModal } from './ImageGalleryModal'
import type { McpVisualGallery, McpVisualItem } from './mcpVisualContent'

type GalleryImage = { src: string; name: string }

type Props = {
  gallery: McpVisualGallery
}

const CARD_GRID_CLASS = 'grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-3'

/**
 * The pictures an MCP tool answered with, as cards.
 *
 * A structured result (see `mcpVisualContent.ts`) is its own display
 * component: the payload names the picture, the tier chip and the page it
 * belongs to, so the transcript shows the designs instead of the JSON that
 * describes them — the same "the pixels are the answer" treatment the tool
 * image strip got (#1397). Cards with a `video` field keep a poster and load
 * the player only on click, the way `InlineVideoGallery` keeps heavy players
 * out of the stream until asked for.
 */
export function McpVisualGalleryBlock({ gallery }: Props) {
  const t = useTranslation()
  const [failedSources, setFailedSources] = useState<ReadonlySet<string>>(() => new Set())
  const [activeVideoKey, setActiveVideoKey] = useState<string | null>(null)
  const [activeLightboxIndex, setActiveLightboxIndex] = useState<number | null>(null)

  const lightboxImages = useMemo<GalleryImage[]>(
    () => gallery.items.map((item) => ({ src: item.imageUrl, name: item.title })),
    [gallery.items],
  )

  const markFailed = (src: string) => {
    setFailedSources((previous) => {
      if (previous.has(src)) return previous
      const next = new Set(previous)
      next.add(src)
      return next
    })
  }

  return (
    <div data-testid="mcp-visual-gallery" className="min-w-0">
      <div className="mb-2 flex min-h-5 items-center gap-1.5 text-[12px] text-[var(--color-text-tertiary)]">
        <ImageIcon aria-hidden size={14} strokeWidth={1.75} className="shrink-0" />
        <span>
          {t(gallery.items.length === 1 ? 'chat.imageCountOne' : 'chat.imageCountOther', {
            count: gallery.items.length,
          })}
        </span>
      </div>

      <div className={CARD_GRID_CLASS}>
        {gallery.items.map((item, index) => (
          <McpVisualCard
            key={item.key}
            item={item}
            failed={failedSources.has(item.imageUrl)}
            videoActive={activeVideoKey === item.key}
            onImageFailure={() => markFailed(item.imageUrl)}
            onOpenLightbox={() => setActiveLightboxIndex(index)}
            onPlayVideo={() => setActiveVideoKey(item.key)}
          />
        ))}
      </div>

      {activeLightboxIndex !== null && lightboxImages[activeLightboxIndex] ? (
        <ImageGalleryModal
          open
          images={lightboxImages}
          activeIndex={activeLightboxIndex}
          onClose={() => setActiveLightboxIndex(null)}
          onSelect={setActiveLightboxIndex}
        />
      ) : null}
    </div>
  )
}

function McpVisualCard({
  item,
  failed,
  videoActive,
  onImageFailure,
  onOpenLightbox,
  onPlayVideo,
}: {
  item: McpVisualItem
  failed: boolean
  videoActive: boolean
  onImageFailure: () => void
  onOpenLightbox: () => void
  onPlayVideo: () => void
}) {
  const t = useTranslation()
  const title = item.title || t('tool.mcpVisualUntitled')

  return (
    <div className="flex min-w-0 flex-col">
      {videoActive && item.videoUrl ? (
        // Click-to-play: the player mounts only once asked for, so a gallery of
        // nine designs never opens nine streams at once.
        <video
          data-testid="mcp-visual-video"
          src={item.videoUrl}
          poster={item.imageUrl}
          controls
          autoPlay
          playsInline
          className="aspect-[16/10] w-full rounded-[var(--radius-lg)] border border-[var(--color-border-separator)] bg-[var(--color-surface-container-low)] object-contain"
        />
      ) : failed && !item.videoUrl ? (
        <div
          data-testid="mcp-visual-image-failed"
          className="flex aspect-[16/10] w-full flex-col items-center justify-center gap-1.5 rounded-[var(--radius-lg)] border border-[var(--color-border-separator)] bg-[var(--color-surface-container-low)] px-3 text-center"
        >
          <ImageIcon aria-hidden size={17} strokeWidth={1.75} className="shrink-0 text-[var(--color-text-tertiary)]" />
          <span className="line-clamp-2 text-[11px] leading-relaxed text-[var(--color-text-tertiary)]">
            {t('chat.imageLoadFailed')}
          </span>
        </div>
      ) : (
        <button
          type="button"
          data-testid="mcp-visual-card"
          onClick={item.videoUrl ? onPlayVideo : onOpenLightbox}
          title={title}
          className="group/card relative aspect-[16/10] w-full overflow-hidden rounded-[var(--radius-lg)] border border-[var(--color-border-separator)] bg-[var(--color-surface-container-low)] text-left transition-[border-color,transform] duration-200 hover:border-[var(--color-outline)] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
        >
          {failed ? (
            // The poster is gone, but the video is its own request and may well
            // play — keep the card alive rather than swap it for a dead tile.
            <span className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-3 text-center">
              <ImageIcon aria-hidden size={17} strokeWidth={1.75} className="shrink-0 text-[var(--color-text-tertiary)]" />
              <span className="line-clamp-2 text-[11px] leading-relaxed text-[var(--color-text-tertiary)]">
                {t('chat.imageLoadFailed')}
              </span>
            </span>
          ) : (
            <AuthedImage
              src={item.imageUrl}
              alt={title}
              loading="lazy"
              referrerPolicy="no-referrer"
              onFailure={onImageFailure}
              className="h-full w-full object-cover transition-transform duration-300 group-hover/card:scale-[1.025]"
            />
          )}
          {item.videoUrl ? (
            <span className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <span className="flex h-9 w-9 items-center justify-center rounded-full border border-[var(--color-border-separator)] bg-[var(--color-surface)] text-[var(--color-text-primary)] opacity-90 shadow-[var(--shadow-card)] transition-opacity duration-200 group-hover/card:opacity-100">
                <Play aria-hidden size={15} strokeWidth={1.75} className="translate-x-[1px]" />
              </span>
            </span>
          ) : null}
          {item.badge ? (
            <span className="absolute left-2 top-2">
              <Badge size="xs" variant="soft" tone="neutral" bordered title={item.badge}>
                {item.badge}
              </Badge>
            </span>
          ) : null}
        </button>
      )}

      <div className="mt-1.5 flex min-w-0 items-center gap-1">
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium text-[var(--color-text-primary)]" title={title}>
            {title}
          </div>
          {item.subtitle ? (
            <div className="truncate text-[12px] text-[var(--color-text-tertiary)]" title={item.subtitle}>
              {item.subtitle}
            </div>
          ) : null}
        </div>
        {item.linkUrl ? (
          <IconButton
            icon={<ExternalLink aria-hidden size={13} strokeWidth={1.75} />}
            label={t('tool.mcpVisualOpenLink')}
            size="2xs"
            onClick={() => { void openExternalHttpUrl(item.linkUrl!) }}
          />
        ) : null}
      </div>
    </div>
  )
}
