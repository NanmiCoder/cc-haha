import { readFile, stat } from 'node:fs/promises'

/** Longest edge of the preview handed to the renderer. */
export const ATTACHMENT_PREVIEW_MAX_DIMENSION = 256
/** Refuse to decode anything that could not reasonably be a screenshot. */
const MAX_SOURCE_BYTES = 32 * 1024 * 1024
/** Raw base64 budget for formats Chromium renders but `nativeImage` cannot resize (WebP/GIF). */
const MAX_PASSTHROUGH_PREVIEW_BYTES = 8 * 1024 * 1024

type NativeImageLike = {
  isEmpty(): boolean
  getSize(): { width: number; height: number }
  resize(options: { width: number; height: number; quality?: 'good' | 'better' | 'best' }): NativeImageLike
  toDataURL(): string
}

export type AttachmentPreviewRuntime = {
  nativeImage: {
    createFromBuffer(buffer: Buffer): NativeImageLike
  }
}

function detectPassthroughImageMime(bytes: Buffer): 'image/gif' | 'image/webp' | null {
  if (bytes.length >= 6) {
    const gifHeader = bytes.toString('ascii', 0, 6)
    if (gifHeader === 'GIF87a' || gifHeader === 'GIF89a') return 'image/gif'
  }
  if (
    bytes.length >= 12
    && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp'
  }
  return null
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
    const fileStat = await stat(filePath)
    if (!fileStat.isFile() || fileStat.size === 0 || fileStat.size > MAX_SOURCE_BYTES) return null

    const bytes = await readFile(filePath)
    if (bytes.length === 0 || bytes.length > MAX_SOURCE_BYTES) return null

    const { nativeImage } = runtime ?? await import('electron')
    const image = nativeImage.createFromBuffer(bytes)
    if (!image.isEmpty()) {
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
    }

    if (bytes.length <= MAX_PASSTHROUGH_PREVIEW_BYTES) {
      const passthroughMime = detectPassthroughImageMime(bytes)
      if (passthroughMime) {
        return `data:${passthroughMime};base64,${bytes.toString('base64')}`
      }
    }

    return null
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      console.warn('[attachment-preview] Failed to read image preview', error)
    }
    return null
  }
}
