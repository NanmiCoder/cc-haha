import { useMemo, useState } from 'react'
import { Image as ImageIcon, Maximize2 } from 'lucide-react'
import { ErrorState } from '@/components/ui/ErrorState'
import { useTranslation } from '@/i18n'
import { AuthedImage } from './AuthedImage'
import { ImageGalleryModal } from './ImageGalleryModal'
import { isManagedGeneratedImagePath, localImageFileUrl } from '../../lib/attachmentImages'
import {
  collectAssistantOutputMentions,
  selectAssistantOutputTargets,
  type AssistantOutputMention,
  extractMarkdownImageSources,
} from '../../lib/assistantOutputTargets'
import { isAbsoluteLocalPath, previewFsUrl } from '../../lib/handlePreviewLink'
import { normalizeMarkdownImageDestination } from '../../lib/markdownImages'
import { getServerBaseUrl } from '../../lib/desktopRuntime'
import { resolveAbsoluteOpenPath } from '../../lib/systemFileOpen'
import { useDiskConfirmedTargets } from '../../hooks/useDiskConfirmedTargets'

const IMAGE_EXTENSIONS = /\.(png|jpe?g|gif|webp|svg|bmp|avif|ico)$/i
const DISALLOWED_DECODED_PATH_CHARS = /[\x00-\x1f\x7f*?{$]/

/**
 * Decode a local `file://` image URL (including `file://localhost/...`,
 * percent-encoded spaces/CJK, and Windows `file:///C:/...`) into a local path.
 * Rejects remote hosts, malformed escapes, control characters (e.g. printf
 * `%03d`), and glob/template placeholders.
 */
function parseFileImageUrl(rawUrl: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim().replaceAll(' ', '%20'))
  } catch {
    return null
  }
  if (parsed.protocol !== 'file:') return null
  if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return null

  let decoded: string
  try {
    decoded = decodeURIComponent(parsed.pathname)
  } catch {
    return null
  }
  // Reject UNC / network-share paths (`file:////host/share/a.png`, `file:///\\host\share\a.png`).
  if (!decoded || decoded.startsWith('//') || /^\/?\\\\/.test(decoded)) {
    return null
  }
  // Strip the leading `/` before a Windows drive letter AFTER percent-decoding
  // so both `file:///C:/...` and `file:///C%3A/...` normalize to `C:/...`.
  const localPath = decoded.replace(/^\/(?=[A-Za-z]:[\\/])/, '')
  if (!localPath || DISALLOWED_DECODED_PATH_CHARS.test(localPath) || !IMAGE_EXTENSIONS.test(localPath)) {
    return null
  }
  return localPath
}

/**
 * Extracts absolute image file paths (and local `file://` image URLs) from text
 * content. Matches paths like `/Users/.../image.png`, `/tmp/output.jpg`, and
 * `file:///Users/.../image.jpg` (such as Antigravity Markdown artifact links).
 *
 * Wildcards (`*`, `?`) and substitutions (`{name}`, `${id}`, `$NAME`, `%03d`)
 * are not path characters: the character that opens one ends the match. A path
 * like `/tmp/shots/0*.png` or `/tmp/frames/f%03d.png` names a set of files, or a
 * template for one, that no URL can load; taken as a file, it became a red
 * "unable to load" tile under a reply that only quoted it. Brackets stay: real
 * directories use them (`app/[slug]/opengraph-image.png`).
 */
export function extractImagePaths(text: string): string[] {
  // Match angle-bracketed file:// URLs, standard file:// URLs, or plain absolute
  // paths ending with image extensions in document order.
  const regex = /<(file:\/\/[^<>\r\n]+?\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico))(?:[?#][^<>\r\n]*)?>|(?:^|[\s`"'(])(file:\/\/[^\s`"')<>?*{$]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico))(?!\.[A-Za-z0-9_])(?![A-Za-z0-9_])|(?:^|[\s`"'(])(\/?(?:[A-Za-z]:[\\/]|\/)[^\s`"')<>*?{$%]+\.(?:png|jpe?g|gif|webp|svg|bmp|avif|ico))/gim
  const paths: string[] = []
  const seen = new Set<string>()

  let match: RegExpExecArray | null
  while ((match = regex.exec(text)) !== null) {
    const fileUrlMatch = match[1] ?? match[2]
    const rawPath = fileUrlMatch ? parseFileImageUrl(fileUrlMatch) : match[3]?.trim() ?? null
    // Reject UNC network share paths (`//host/share/img.png` or `\\host\share\img.png`).
    if (!rawPath || rawPath.startsWith('//') || rawPath.startsWith('\\\\')) {
      continue
    }
    if (!seen.has(rawPath) && IMAGE_EXTENSIONS.test(rawPath)) {
      seen.add(rawPath)
      paths.push(rawPath)
    }
  }

  return paths
}

function fileName(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath
}

function normalizeImageReference(value: string): string {
  const withoutScheme = normalizeMarkdownImageDestination(value).trim()
  const withoutSuffix = withoutScheme.split('#')[0]!.split('?')[0]!
  let decoded = withoutSuffix
  try {
    decoded = decodeURIComponent(withoutSuffix)
  } catch {
    // Keep malformed escapes comparable without turning them into a URL.
  }
  const slashed = decoded.replaceAll('\\', '/').replace(/^\.\//, '')
  return /^\/([A-Za-z]:\/)/.test(slashed) ? slashed.slice(1) : slashed
}

type GalleryImage = {
  src: string
  name: string
  /** Where the file is, for "open in system app". Relative until the workdir is known. */
  path: string
}

type Props = {
  text: string
  /**
   * When provided, relative workspace image paths (e.g. `outputs/foo/frame.png`)
   * are also rendered inline, served via `/preview-fs/<sessionId>/...`. Absent
   * (ToolResult/ToolCall usage) keeps the legacy absolute-path-only behavior.
   */
  sessionId?: string
  workDir?: string | null
  mentions?: AssistantOutputMention[]
  changedFiles?: string[]
  /** ImageGen outputs already have a dedicated placeholder/result card. */
  suppressManagedGeneratedImages?: boolean
  /**
   * Skip `![alt](...)` Markdown image embeds when a sibling MarkdownRenderer
   * already renders them inline (default `true`). Pass `false` on surfaces
   * without a local-image-resolving MarkdownRenderer (tool outputs, fallback modals).
   */
  deduplicateMarkdownImages?: boolean
}

export function InlineImageGallery({
  text,
  sessionId,
  workDir,
  mentions,
  changedFiles,
  suppressManagedGeneratedImages = false,
  deduplicateMarkdownImages = true,
}: Props) {
  const t = useTranslation()
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const [failureState, setFailureState] = useState(() => ({
    sessionId,
    workDir,
    failed: new Set<string>(),
    unavailable: new Set<string>(),
  }))
  // The same absolute URL can become readable in a different workspace/session.
  if (failureState.sessionId !== sessionId || failureState.workDir !== workDir) {
    setFailureState({ sessionId, workDir, failed: new Set(), unavailable: new Set() })
  }
  const failedSources = failureState.failed

  const markdownImageSources = useMemo(
    () => (deduplicateMarkdownImages
      ? new Set(extractMarkdownImageSources(text).map(normalizeImageReference))
      : new Set<string>()),
    [deduplicateMarkdownImages, text],
  )

  // Absolute paths are explicitly written out in the prose (not guessed), and the
  // turn checkpoint can't see files written via Bash or outside its tracking scope
  // — so they keep the legacy behavior and render unconditionally. changedFiles
  // only steers the relative-target extraction below, where mentions genuinely
  // need to be reconciled against what the turn actually wrote.
  const imagePaths = useMemo(
    () => extractImagePaths(text).filter(
      (imagePath) => (
        !markdownImageSources.has(normalizeImageReference(imagePath)) &&
        (!suppressManagedGeneratedImages || !isManagedGeneratedImagePath(imagePath))
      ),
    ),
    [markdownImageSources, suppressManagedGeneratedImages, text],
  )

  // An empty changedFiles only means "no TRACKED file changed" (Bash writes are
  // invisible to the checkpoint), so it is treated as "no evidence" and falls
  // back to text-only extraction instead of filtering every mention away.
  const changedFileEvidence = changedFiles !== undefined && changedFiles.length === 0 ? undefined : changedFiles

  const extractedRelativeTargets = useMemo(() => sessionId
    ? selectAssistantOutputTargets(mentions ?? collectAssistantOutputMentions(text, { workDir, includeUnconfirmedNames: true }), {
      workDir,
      changedFiles: changedFileEvidence,
      includeUnconfirmedNames: true,
    }).filter(
      (target) => (
        target.kind === 'image' &&
        (!deduplicateMarkdownImages || !target.isMarkdownImage) &&
        !markdownImageSources.has(normalizeImageReference(target.href)) &&
        !markdownImageSources.has(normalizeImageReference(target.normalizedPath ?? '')) &&
        (!suppressManagedGeneratedImages || !isManagedGeneratedImagePath(target.normalizedPath ?? target.href))
      ),
    )
    : [], [changedFileEvidence, deduplicateMarkdownImages, mentions, markdownImageSources, sessionId, suppressManagedGeneratedImages, text, workDir])
  // `截图保存为1.png` may be `1.png` saved by a glued verb, or one CJK name; the
  // workspace listing settles which, as it does for the output cards.
  const relativeTargets = useDiskConfirmedTargets(sessionId, extractedRelativeTargets)

  const images = useMemo<GalleryImage[]>(() => {
    // 1. Absolute paths (legacy behavior) — served via /api/filesystem/file.
    const absolute: GalleryImage[] = imagePaths.map((p) => ({ src: localImageFileUrl(p), name: fileName(p), path: p }))

    if (!sessionId) {
      return absolute
    }

    // 2. Relative workspace images — only when a sessionId is available so we can
    //    build a /preview-fs URL. Reuses the sandboxed target extractor instead of
    //    a bespoke relative-path regex.
    const base = getServerBaseUrl()

    // Dedup: an absolute path inside the workspace can be caught by BOTH sources.
    // Skip a relative target whose basename already appears among the absolute
    // images, and also collapse duplicate relative targets by resolved src.
    const absoluteNames = new Set(absolute.map((img) => img.name))
    const seenSrc = new Set(absolute.map((img) => img.src))
    const relative: GalleryImage[] = []

    for (const target of relativeTargets) {
      const relPath = target.normalizedPath ?? target.href
      const name = fileName(relPath)
      if (absoluteNames.has(name)) {
        continue
      }
      const src = isAbsoluteLocalPath(relPath)
        ? localImageFileUrl(relPath)
        : previewFsUrl(base, sessionId, relPath)
      if (seenSrc.has(src)) {
        continue
      }
      seenSrc.add(src)
      relative.push({ src, name, path: resolveAbsoluteOpenPath(relPath, workDir ?? undefined) })
    }

    return [...absolute, ...relative]
  }, [imagePaths, relativeTargets, sessionId, workDir])

  // A picture the server will not serve — missing, outside the readable roots, not
  // an image — leaves no trace. The reply only named it, and its text still does:
  // a file cleaned out of /tmp, a web route, a name quoted from a log. Only a load
  // that should have worked is an error worth a retry.
  const visibleImages = images.filter((img) => !failureState.unavailable.has(img.src))
  if (visibleImages.length === 0) return null

  return (
    <>
      <div className="mt-3 space-y-2">
        <div className="flex items-center gap-1.5 text-xs text-[var(--color-text-tertiary)]">
          <ImageIcon size={12} strokeWidth={1.75} aria-hidden="true" />
          {t(visibleImages.length === 1 ? 'chat.imageCountOne' : 'chat.imageCountOther', { count: visibleImages.length })}
        </div>
        <div className={`grid gap-2 ${visibleImages.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
          {visibleImages.map((img, i) => failedSources.has(img.src) ? (
            <ErrorState
              key={img.src}
              size="sm"
              title={t('chat.imageLoadFailed')}
              retryLabel={t('common.retry')}
              onRetry={() => setFailureState((previous) => {
                const failed = new Set(previous.failed)
                failed.delete(img.src)
                return { ...previous, failed }
              })}
              detail={(
                <>
                  <span className="block break-all">{img.name}</span>
                  {t('chat.imageLoadFailedHint')}
                </>
              )}
            />
          ) : (
            <button
              key={`${sessionId ?? ''}|${workDir ?? ''}|${img.src}`}
              type="button"
              onClick={() => setActiveIndex(i)}
              className="group/image relative overflow-hidden rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] text-left transition-[border-color] duration-150 hover:border-[var(--color-outline)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-border-focus)]"
            >
              <AuthedImage
                src={img.src}
                alt={img.name}
                loading="lazy"
                className="w-full object-cover"
                style={{ maxHeight: visibleImages.length === 1 ? 400 : 240 }}
                onFailure={(failure) => setFailureState((previous) => ({
                  ...previous,
                  [failure]: new Set(previous[failure]).add(img.src),
                }))}
              />
              <div className="absolute inset-0 flex items-center justify-center bg-black/0 opacity-0 transition-all group-hover/image:bg-black/20 group-hover/image:opacity-100">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--color-surface-container-lowest)] text-[var(--color-text-primary)] shadow-[var(--shadow-dropdown)]">
                  <Maximize2 size={16} strokeWidth={1.75} aria-hidden="true" />
                </span>
              </div>
              <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/60 to-transparent px-2.5 pb-2 pt-6">
                <span className="text-[11px] font-medium text-white/90 drop-shadow-sm">
                  {img.name}
                </span>
              </div>
            </button>
          ))}
        </div>
      </div>

      {activeIndex !== null && activeIndex >= 0 && (
        <ImageGalleryModal
          open={activeIndex !== null}
          images={visibleImages}
          activeIndex={activeIndex}
          onClose={() => setActiveIndex(null)}
          onSelect={setActiveIndex}
        />
      )}
    </>
  )
}
