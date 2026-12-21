import { isInlineImagePath } from './attachmentImages'
import { isDesktopRuntime } from './desktopRuntime'
import { getDesktopHost } from './desktopHost'
import { isRemoteServerMode } from './serverModeState'

export type ComposerAttachment = {
  id: string
  name: string
  type: 'image' | 'file'
  path?: string
  mimeType?: string
  previewUrl?: string
  data?: string
  isDirectory?: boolean
  lineStart?: number
  lineEnd?: number
  diffSide?: 'old' | 'new'
  hunkId?: string
  note?: string
  referenceKind?: 'chat-selection'
  quote?: string
}

function nextAttachmentId() {
  return `att-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function getFileNameFromPath(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/g, '')
  return normalized.split(/[\\/]/).filter(Boolean).pop() || filePath
}

export function pathToComposerAttachment(filePath: string): ComposerAttachment {
  return {
    id: nextAttachmentId(),
    // Path-only attachments still have to be classified, otherwise a pasted image
    // renders as a generic file chip instead of a preview (the gallery resolves the
    // preview from the path via the local server, so the payload stays path-only).
    type: isInlineImagePath(filePath) ? 'image' : 'file',
    name: getFileNameFromPath(filePath),
    path: filePath,
  }
}

export function pathsToComposerAttachments(filePaths: string[]): ComposerAttachment[] {
  return filePaths
    .filter((filePath) => typeof filePath === 'string' && filePath.length > 0)
    .map(pathToComposerAttachment)
}

const MAX_CACHED_DESKTOP_PREVIEWS = 128
const desktopImagePreviewCache = new Map<string, string>()

export function rememberDesktopImagePreview(filePath: string, previewUrl: string): void {
  if (!filePath || !previewUrl) return
  if (desktopImagePreviewCache.has(filePath)) {
    desktopImagePreviewCache.delete(filePath)
  } else if (desktopImagePreviewCache.size >= MAX_CACHED_DESKTOP_PREVIEWS) {
    const oldestKey = desktopImagePreviewCache.keys().next().value
    if (oldestKey !== undefined) desktopImagePreviewCache.delete(oldestKey)
  }
  desktopImagePreviewCache.set(filePath, previewUrl)
}

export function getCachedDesktopImagePreview(filePath: string | undefined): string | undefined {
  if (!filePath || !isDesktopRuntime() || isRemoteServerMode()) return undefined
  return desktopImagePreviewCache.get(filePath)
}

export function clearDesktopImagePreviewCache(): void {
  desktopImagePreviewCache.clear()
}

export async function readDesktopImagePreview(filePath: string): Promise<string | null> {
  const host = getDesktopHost()
  if (!host.isDesktop || isRemoteServerMode() || !filePath) return null

  const fresh = await host.files.readImagePreview(filePath).catch(() => null)
  if (fresh) {
    rememberDesktopImagePreview(filePath, fresh)
    return fresh
  }
  return desktopImagePreviewCache.get(filePath) ?? null
}

type DesktopPreviewCandidate = {
  type: 'image' | 'file'
  path?: string
  data?: string
  previewUrl?: string
}

/**
 * Fills `previewUrl` for path-only images by reading them in the desktop host.
 *
 * The gallery's server-backed preview only serves `$HOME`, the OS temp dir and
 * app storage. Files the composer already accepted can live elsewhere (screenshot
 * tools keep clipboard temp files under their own install dir), and a 403 there
 * silently degraded the attachment to a filename chip. A small in-memory
 * thumbnail sidesteps that allow-list and survives the source file being cleaned.
 */
export async function withDesktopImagePreviews<T extends DesktopPreviewCandidate>(
  attachments: T[],
): Promise<T[]> {
  const host = getDesktopHost()
  if (!host.isDesktop || isRemoteServerMode()) return attachments

  return Promise.all(attachments.map(async (attachment) => {
    if (attachment.type !== 'image' || attachment.data || !attachment.path) {
      return attachment
    }
    if (attachment.previewUrl) {
      if (/^data:image\//i.test(attachment.previewUrl)) {
        rememberDesktopImagePreview(attachment.path, attachment.previewUrl)
      }
      return attachment
    }
    const previewUrl = await readDesktopImagePreview(attachment.path)
    return previewUrl ? { ...attachment, previewUrl } : attachment
  }))
}

export function dataTransferHasFiles(dataTransfer: DataTransfer): boolean {
  const types = Array.from(dataTransfer.types ?? [])
  const items = Array.from(dataTransfer.items ?? [])
  return (
    types.includes('Files') ||
    dataTransfer.files.length > 0 ||
    items.some((item) => item.kind === 'file')
  )
}

export function getDataTransferFiles(dataTransfer: DataTransfer): File[] {
  const files = Array.from(dataTransfer.files ?? [])
  const itemFiles = Array.from(dataTransfer.items ?? []).flatMap((item) => {
    if (item.kind !== 'file') return []
    const file = item.getAsFile()
    return file ? [file] : []
  })
  return itemFiles.length > files.length ? itemFiles : files
}

export async function dataTransferToComposerAttachments(dataTransfer: DataTransfer): Promise<ComposerAttachment[]> {
  return filesToComposerAttachments(getDataTransferFiles(dataTransfer))
}

const SUPPORTED_INLINE_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
])

export function isSupportedImageFile(file: Pick<File, 'type' | 'name'>): boolean {
  const mime = file.type.trim().toLowerCase()
  if (mime) return SUPPORTED_INLINE_IMAGE_MIME_TYPES.has(mime)
  return isInlineImagePath(file.name)
}

export async function selectNativeFileAttachments(): Promise<ComposerAttachment[] | null> {
  const host = getDesktopHost()
  if (!host.isDesktop || !host.capabilities.dialogs || isRemoteServerMode()) return null

  try {
    const selected = await host.dialogs.open({
      multiple: true,
      directory: false,
    })
    const paths = normalizeDialogSelection(selected)
    return withDesktopImagePreviews(pathsToComposerAttachments(paths))
  } catch (error) {
    console.warn('[attachments] Native file picker failed; falling back to browser file input', error)
    return null
  }
}

export async function selectNativeImageAttachments(): Promise<ComposerAttachment[] | null> {
  const host = getDesktopHost()
  if (!host.isDesktop || !host.capabilities.dialogs || isRemoteServerMode()) return null

  try {
    const selected = await host.dialogs.open({
      multiple: true,
      directory: false,
      filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
    })
    const paths = normalizeDialogSelection(selected)
    const images = pathsToComposerAttachments(paths).filter((attachment) => attachment.type === 'image')
    return withDesktopImagePreviews(images)
  } catch (error) {
    console.warn('[attachments] Native image picker failed; falling back to browser file input', error)
    return null
  }
}

export async function filesToComposerAttachments(files: FileList | File[]): Promise<ComposerAttachment[]> {
  const entries = Array.from(files)
  const attachments = await Promise.all(entries.map(fileToComposerAttachment))
  return withDesktopImagePreviews(
    attachments.filter((attachment): attachment is ComposerAttachment => !!attachment),
  )
}

function normalizeDialogSelection(selected: string | string[] | null): string[] {
  if (!selected) return []
  const paths = Array.isArray(selected) ? selected : [selected]
  return paths.filter((filePath) => typeof filePath === 'string' && filePath.length > 0)
}

function getNativeFilePath(file: File): string | undefined {
  const path = getDesktopHost().files.getPathForFile(file)
  return path.length > 0 ? path : undefined
}

async function fileToComposerAttachment(file: File): Promise<ComposerAttachment | null> {
  const nativePath = isDesktopRuntime() && !isRemoteServerMode() ? getNativeFilePath(file) : undefined
  if (nativePath) {
    return pathToComposerAttachment(nativePath)
  }

  const isImage = file.type.startsWith('image/')
  const data = await readFileAsDataUrl(file)
  return {
    id: nextAttachmentId(),
    name: file.name,
    type: isImage ? 'image' : 'file',
    mimeType: file.type || undefined,
    previewUrl: isImage ? data : undefined,
    data,
  }
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(reader.error ?? new Error(`Failed to read ${file.name}`))
    reader.readAsDataURL(file)
  })
}
