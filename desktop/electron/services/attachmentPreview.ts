import { statSync } from 'node:fs'

/** Longest edge of the preview handed to the renderer. */
export const ATTACHMENT_PREVIEW_MAX_DIMENSION = 256
/** Refuse to decode anything that could not reasonably be a screenshot. */
const MAX_SOURCE_BYTES = 32 * 1024 * 1024

type NativeImageLike = {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  resize(options: { width: number; height: number; quality?: 'good' | 'better' | 'best' }): NativeImageLike
  toDataURL(): string
}

export type AttachmentPreviewRuntime = {
  nativeImage: {
    createFromPath(filePath: string): NativeImageLike
  }
}

/**
 * Builds an in-memory thumbnail for a local image path.
 *
 * The renderer used to preview path-only attachments by asking the local server
 * for `/api/filesystem/file`, which only serves `$HOME`, the OS temp dir and
 * app storage. Files accepted by the composer can live elsewhere (screenshot
 * tools keep their clipboard temp files under their own install dir), and a 403
 * there used to silently degrade the attachment to a filename chip. Reading the
 * bytes in the Electron main process sidesteps that allow-list entirely.
 *
 * Returns `null` for anything that is not a readable, decodable image so the
 * caller can fall back to the existing gallery behavior.
 */
export async function createAttachmentPreviewDataUrl(
  filePath: string,
  runtime?: AttachmentPreviewRuntime,
): Promise<string | null> {
  if (!filePath) return null

  try {
    const stat = statSync(filePath)
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SOURCE_BYTES) return null

    const { nativeImage } = runtime ?? await import('electron')
    const image = nativeImage.createFromPath(filePath)
    if (image.isEmpty()) return null

    const { width, height } = image.getSize()
    if (width <= 0 || height <= 0) return null

    const longest = Math.max(width, height)
    const preview = longest > ATTACHMENT_PREVIEW_MAX_DIMENSION
      ? image.resize({
          width: Math.max(1, Math.round((width * ATTACHMENT_PREVIEW_MAX_DIMENSION) / longest)),
          height: Math.max(1, Math.round((height * ATTACHMENT_PREVIEW_MAX_DIMENSION) / longest)),
          quality: 'good',
        })
      : image

    const dataUrl = preview.toDataURL()
    return dataUrl.startsWith('data:image/') ? dataUrl : null
  } catch (error) {
    console.warn('[attachment-preview] Failed to read image preview', error)
    return null
  }
}
