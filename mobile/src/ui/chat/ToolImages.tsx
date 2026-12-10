import { useContext, useEffect, useMemo, useState } from 'react'
import * as ReactNative from 'react-native'
import { ApiError, type ToolImageVariant } from '../../core/client'
import type { ToolImage } from '../../core/types'
import { Text } from '../Text'
import { Icon, Spinner, useColors } from '../kit'
import { radius } from '../palette'
import { ImagePreview } from './ImagePreview'
import type { PreviewImage } from './attachmentPreview'
import { ChatMediaContext, ToolImageLoaderContext } from './toolImageContext'
import { basenameOfPath, classifyMarkdownLink, sessionMediaImageUrl } from './markdown'
import type { NamedToolImage } from './steps'

const { Image, Keyboard, Platform, Pressable, View } = ReactNative

const TILE_HEIGHT = 112
const STRIP_LIMIT = 6

function isUnavailableError(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 400 || error.status === 403 || error.status === 404)
}

function tileWidth(image: ToolImage) {
  if (!image.width || !image.height) return 150
  return Math.round(Math.min(220, Math.max(72, (TILE_HEIGHT * image.width) / image.height)))
}

function useToolImageUri(image: ToolImage, variant: ToolImageVariant) {
  const loader = useContext(ToolImageLoaderContext)
  const ready = loader?.peek(image, variant)
  const [loaded, setLoaded] = useState<{ key: string; uri?: string; failed: boolean; unavailable: boolean }>()
  const [attempt, setAttempt] = useState(0)
  const key = `${variant}\n${image.url ?? image.data?.length ?? ''}\n${image.version ?? ''}\n${attempt}`
  useEffect(() => {
    if (ready || !loader) return
    let live = true
    loader.load(image, variant).then(
      (uri) => live && setLoaded({ key, uri, failed: false, unavailable: false }),
      (error: unknown) =>
        live && setLoaded({ key, failed: true, unavailable: isUnavailableError(error) })
    )
    return () => {
      live = false
    }
    // `key` covers the image identity, the variant and retries.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, ready, loader])
  const current = loaded?.key === key ? loaded : undefined
  return {
    uri: ready ?? current?.uri,
    // Without a connected computer there is nothing to download from.
    failed: !ready && (!loader || current?.failed === true),
    unavailable: !ready && current?.unavailable === true,
    retry: () => setAttempt((value) => value + 1),
  }
}

function Tile({
  image,
  label,
  optional,
  onOpen,
  onUnavailable,
}: {
  image: ToolImage
  label: string
  optional?: boolean
  onOpen(): void
  onUnavailable?(): void
}) {
  const colors = useColors()
  const { uri, failed, unavailable, retry } = useToolImageUri(image, 'thumb')
  useEffect(() => {
    if (optional && unavailable) onUnavailable?.()
  }, [optional, unavailable, onUnavailable])
  if (optional && unavailable) return null
  const width = tileWidth(image)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={failed ? `${label}，加载失败，点按重试` : `查看${label}`}
      disabled={!uri && !failed}
      onPress={() => {
        if (failed) return retry()
        Keyboard.dismiss()
        onOpen()
      }}
      style={({ pressed }) => ({
        width,
        height: TILE_HEIGHT,
        borderRadius: 10,
        overflow: 'hidden',
        backgroundColor: colors.fill,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: pressed ? 0.7 : 1,
      })}
    >
      {uri ? (
        <Image source={{ uri }} resizeMode="cover" style={{ width, height: TILE_HEIGHT }} />
      ) : failed ? (
        <View style={{ alignItems: 'center', gap: 4, paddingHorizontal: 6 }}>
          <Icon name="image" size={18} color={colors.ink3} />
          <Text style={{ fontSize: 11.5, color: colors.ink3 }}>点按重试</Text>
        </View>
      ) : (
        <Spinner size={14} thickness={2} />
      )}
    </Pressable>
  )
}

/** Thumbnails of tool-produced images (a Read of a screenshot), tap to view full screen. */
export function ToolImageStrip({ images }: { images: NamedToolImage[] }) {
  const colors = useColors()
  const [preview, setPreview] = useState<number | null>(null)
  const [hiddenUrls, setHiddenUrls] = useState<ReadonlySet<string>>(() => new Set())
  const visible = useMemo(
    () => images.filter((entry) => !entry.optional || !entry.image.url || !hiddenUrls.has(entry.image.url)),
    [images, hiddenUrls]
  )
  if (!visible.length) return null
  const shown = visible.slice(0, STRIP_LIMIT)
  const rest = visible.length - shown.length
  const hide = (url: string | undefined) => {
    if (!url) return
    setHiddenUrls((previous) => {
      if (previous.has(url)) return previous
      const next = new Set(previous)
      next.add(url)
      return next
    })
  }
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4, marginBottom: 6 }}>
      {shown.map(({ image, name, optional }, index) => (
        <Tile
          key={`${image.url ?? 'inline'}:${image.version ?? ''}:${index}`}
          image={image}
          label={name}
          optional={optional}
          onOpen={() => setPreview(index)}
          onUnavailable={() => hide(image.url)}
        />
      ))}
      {rest > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`查看其余 ${rest} 张图片`}
          onPress={() => setPreview(STRIP_LIMIT)}
          style={{ height: TILE_HEIGHT, minWidth: 64, borderRadius: 10, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center' }}
        >
          <Text style={{ fontSize: 14, color: colors.ink2 }}>+{rest}</Text>
        </Pressable>
      ) : null}
      {preview !== null ? (
        <ToolImagePreview images={visible} initialIndex={preview} onClose={() => setPreview(null)} />
      ) : null}
    </View>
  )
}

/**
 * Opens on the thumbnail that is already on screen and swaps in each original
 * as it arrives, starting with the one that was tapped. When no thumbnail was
 * preloaded (e.g. tapping a text image link), shows an explicit loading/error
 * modal so the tap always responds and can retry or close cleanly.
 */
export function ToolImagePreview({ images, initialIndex, onClose }: { images: NamedToolImage[]; initialIndex: number; onClose(): void }) {
  const colors = useColors()
  const loader = useContext(ToolImageLoaderContext)
  const [originals, setOriginals] = useState<Record<number, string>>({})
  const [attempt, setAttempt] = useState(0)
  const runKey = `${initialIndex}\n${attempt}\n${images.map((entry) => `${entry.image.url ?? ''}:${entry.image.version ?? ''}`).join('\t')}`
  const [loadState, setLoadState] = useState<{ key: string; failed: boolean }>()
  useEffect(() => {
    if (!loader || !images.length) return
    let live = true
    const order = [initialIndex, ...images.map((_, index) => index).filter((index) => index !== initialIndex)]
    void (async () => {
      let anyLoaded = false
      for (const index of order) {
        const entry = images[index]
        if (!entry) continue
        try {
          const uri = await loader.load(entry.image, 'full')
          if (!live) return
          anyLoaded = true
          setOriginals((previous) => ({ ...previous, [index]: uri }))
        } catch {
          // The thumbnail stays when present; otherwise we surface a retry prompt below.
        }
      }
      if (!live) return
      setLoadState({ key: runKey, failed: !anyLoaded })
    })()
    return () => {
      live = false
    }
  }, [images, initialIndex, loader, runKey])
  const current = loadState?.key === runKey ? loadState : undefined
  const loading = Boolean(loader && images.length) && !current
  const failed = !loader || !images.length || current?.failed === true
  const preview = useMemo(
    () =>
      images.flatMap(({ image, name }, index): PreviewImage[] => {
        const uri = originals[index] ?? loader?.peek(image, 'full') ?? loader?.peek(image, 'thumb')
        return uri ? [{ id: `${image.url ?? 'inline'}:${index}`, name, uri, attachmentIndex: index }] : []
      }),
    [images, loader, originals]
  )
  const start = Math.max(0, preview.findIndex((image) => image.attachmentIndex === initialIndex))
  const OverlayModal = ReactNative.Modal
  const hasPreview = preview.length > 0
  // On iOS UIKit, unmounting one native <Modal> and presenting <ImagePreview>'s fullScreen <Modal>
  // in the same commit drops the second presentation. Dismiss the fallback modal first and mount
  // <ImagePreview> only after onDismiss (with a 250ms fallback timer).
  const useIosModalHandover = Platform?.OS === 'ios' && Boolean(OverlayModal)
  const [fallbackDismissed, setFallbackDismissed] = useState(() => !useIosModalHandover || hasPreview)
  if (useIosModalHandover && !hasPreview && fallbackDismissed) setFallbackDismissed(false)
  useEffect(() => {
    if (!useIosModalHandover || !hasPreview || fallbackDismissed) return
    const timer = setTimeout(() => setFallbackDismissed(true), 250)
    return () => clearTimeout(timer)
  }, [useIosModalHandover, hasPreview, fallbackDismissed])
  useEffect(() => {
    if (Platform?.OS !== 'web' || (hasPreview && fallbackDismissed)) return
    if (typeof document === 'undefined') return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [hasPreview, fallbackDismissed, onClose])
  if (hasPreview && fallbackDismissed) {
    return <ImagePreview images={preview} initialIndex={start} onClose={onClose} />
  }
  const activeName = images[initialIndex]?.name ?? '图片'
  const dialog = (
    <View
      accessibilityViewIsModal
      style={{
        flex: 1,
        backgroundColor: 'rgba(0,0,0,0.72)',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭图片预览"
        onPress={onClose}
        style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}
      />
      <View
        style={{
          width: '100%',
          maxWidth: 300,
          borderRadius: radius.card,
          backgroundColor: colors.cardRaised,
          padding: 20,
          alignItems: 'center',
          gap: 12,
        }}
      >
        {loading && !failed ? (
          <>
            <Spinner size={20} thickness={2.5} />
            <Text numberOfLines={1} style={{ fontSize: 14, color: colors.ink2 }}>
              {`正在加载 ${activeName}…`}
            </Text>
          </>
        ) : (
          <>
            <Icon name="image" size={22} color={colors.ink3} />
            <Text numberOfLines={2} style={{ fontSize: 14, color: colors.ink, textAlign: 'center' }}>
              {`无法加载 ${activeName}`}
            </Text>
            <View style={{ flexDirection: 'row', gap: 16, marginTop: 4 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => setAttempt((value) => value + 1)}
                style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.control, backgroundColor: colors.fill }}
              >
                <Text style={{ fontSize: 14, fontWeight: '500', color: colors.ink }}>重试</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={onClose}
                style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.control, backgroundColor: colors.fill }}
              >
                <Text style={{ fontSize: 14, color: colors.ink2 }}>关闭</Text>
              </Pressable>
            </View>
          </>
        )}
        {loading && !failed ? (
          <Pressable accessibilityRole="button" onPress={onClose} style={{ paddingVertical: 4, paddingHorizontal: 12 }}>
            <Text style={{ fontSize: 13.5, color: colors.ink3 }}>取消</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  )
  return OverlayModal ? (
    <OverlayModal
      visible={!hasPreview}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
      onDismiss={() => {
        if (hasPreview) setFallbackDismissed(true)
      }}
    >
      {dialog}
    </OverlayModal>
  ) : dialog
}

const INLINE_IMAGE_HEIGHT = 200

/**
 * Markdown 正文里的本地图片块（`![alt](/Users/.../shot.png)`）：
 * 通过 `/api/sessions/:id/media-image` 经主控端安全拉取缩略图，点按全屏看原图。
 * 流式未定型阶段（`streaming`）先占位不发请求，避免截断路径触发 404。
 */
export function MarkdownInlineImage({
  src,
  alt,
  href,
  version,
  streaming = false,
}: {
  src: string
  alt: string
  href?: string
  version?: string
  streaming?: boolean
}) {
  const colors = useColors()
  const { sessionId, onOpenUrl } = useContext(ChatMediaContext)
  const url = useMemo(() => (streaming ? null : sessionMediaImageUrl(sessionId, src)), [sessionId, src, streaming])
  const label = alt.trim() || basenameOfPath(src) || '图片'
  const image = useMemo<ToolImage | null>(
    () => (url ? { mimeType: 'image/png', url, ...(version ? { version } : {}) } : null),
    [url, version]
  )
  const [previewOpen, setPreviewOpen] = useState(false)

  if (streaming) {
    return (
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderRadius: radius.inner,
          backgroundColor: colors.fill,
        }}
      >
        <Icon name="image" size={16} color={colors.ink3} />
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13.5, color: colors.ink2 }}>
          {label}
        </Text>
      </View>
    )
  }

  if (!image) {
    const hrefTarget = href ? classifyMarkdownLink(href) : null
    const srcTarget = /^https?:\/\//i.test(src.trim()) ? classifyMarkdownLink(src) : null
    const externalUrl =
      hrefTarget?.kind === 'web'
        ? hrefTarget.url
        : srcTarget?.kind === 'web'
          ? srcTarget.url
          : undefined
    const pill = (
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingHorizontal: 12,
          paddingVertical: 10,
          borderRadius: radius.inner,
          backgroundColor: colors.fill,
        }}
      >
        <Icon name={externalUrl ? 'external-link' : 'image'} size={16} color={externalUrl ? colors.brand : colors.ink3} />
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13.5, color: externalUrl ? colors.brand : colors.ink3 }}>
          {label}
        </Text>
      </View>
    )
    if (externalUrl && onOpenUrl) {
      return (
        <Pressable accessibilityRole="link" onPress={() => onOpenUrl(externalUrl)}>
          {pill}
        </Pressable>
      )
    }
    return pill
  }

  return (
    <MarkdownLoadedImage
      image={image}
      label={label}
      previewOpen={previewOpen}
      onOpen={() => setPreviewOpen(true)}
      onClose={() => setPreviewOpen(false)}
    />
  )
}

function MarkdownLoadedImage({
  image,
  label,
  previewOpen,
  onOpen,
  onClose,
}: {
  image: ToolImage
  label: string
  previewOpen: boolean
  onOpen(): void
  onClose(): void
}) {
  const colors = useColors()
  const { uri, failed, retry } = useToolImageUri(image, 'thumb')
  const [aspect, setAspect] = useState<number | null>(null)
  const previewImages = useMemo<NamedToolImage[]>(() => [{ image, name: label }], [image, label])

  useEffect(() => {
    if (!uri) return
    let live = true
    Image.getSize(
      uri,
      (width, height) => {
        if (live && width > 0 && height > 0) setAspect(width / height)
      },
      () => {
        /* 拿不到尺寸就保持默认高度 */
      }
    )
    return () => {
      live = false
    }
  }, [uri])

  return (
    <View style={{ gap: 6 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={failed ? `${label}，加载失败，点按重试` : `查看图片 ${label}`}
        disabled={!uri && !failed}
        onPress={() => {
          if (failed) return retry()
          Keyboard.dismiss()
          onOpen()
        }}
        style={({ pressed }) => ({
          width: '100%',
          minHeight: uri ? undefined : 140,
          borderRadius: radius.inner,
          borderWidth: 1,
          borderColor: colors.hair,
          overflow: 'hidden',
          backgroundColor: colors.fill,
          alignItems: 'center',
          justifyContent: 'center',
          opacity: pressed ? 0.8 : 1,
        })}
      >
        {uri ? (
          <Image
            source={{ uri }}
            resizeMode="contain"
            style={
              aspect
                ? { width: '100%', aspectRatio: Math.max(0.55, Math.min(2.6, aspect)), maxHeight: 360 }
                : { width: '100%', height: INLINE_IMAGE_HEIGHT }
            }
          />
        ) : failed ? (
          <View style={{ alignItems: 'center', gap: 6, paddingVertical: 24, paddingHorizontal: 16 }}>
            <Icon name="image" size={20} color={colors.ink3} />
            <Text numberOfLines={1} style={{ fontSize: 13, color: colors.ink2 }}>
              {label}
            </Text>
            <Text style={{ fontSize: 12, color: colors.ink3 }}>加载失败，点按重试</Text>
          </View>
        ) : (
          <View style={{ alignItems: 'center', gap: 8, paddingVertical: 28 }}>
            <Spinner size={16} thickness={2} />
            <Text numberOfLines={1} style={{ fontSize: 12.5, color: colors.ink3, paddingHorizontal: 16 }}>
              {label}
            </Text>
          </View>
        )}
      </Pressable>
      {uri && label ? (
        <Text numberOfLines={2} style={{ fontSize: 12.5, lineHeight: 17, color: colors.ink3 }}>
          {label}
        </Text>
      ) : null}
      {previewOpen ? <ToolImagePreview images={previewImages} initialIndex={0} onClose={onClose} /> : null}
    </View>
  )
}
