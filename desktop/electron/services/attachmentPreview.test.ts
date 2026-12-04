import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ATTACHMENT_PREVIEW_MAX_DIMENSION,
  createAttachmentPreviewDataUrl,
  type AttachmentPreviewRuntime,
} from './attachmentPreview'

let workDir: string

beforeEach(() => {
  workDir = mkdtempSync(path.join(tmpdir(), 'cc-haha-preview-'))
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

function writeBytes(name: string, bytes: Buffer): string {
  const target = path.join(workDir, name)
  writeFileSync(target, bytes)
  return target
}

function writeImage(name: string, byteLength = 8): string {
  return writeBytes(name, Buffer.alloc(byteLength, 1))
}

function fakeImage(width: number, height: number, toDataURL = () => 'data:image/png;base64,AAAA') {
  const image = {
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    resize: vi.fn(),
    toDataURL,
  }
  image.resize.mockImplementation((options: { width: number; height: number }) => ({
    ...image,
    getSize: () => ({ width: options.width, height: options.height }),
  }))
  return image
}

function emptyImage() {
  const image = fakeImage(0, 0)
  image.isEmpty = () => true
  return image
}

function makeRuntime(image: ReturnType<typeof fakeImage>): AttachmentPreviewRuntime {
  return { nativeImage: { createFromBuffer: vi.fn(() => image) } }
}

describe('createAttachmentPreviewDataUrl', () => {
  it('returns the data URL for a small image without resizing', async () => {
    const file = writeImage('small.png')
    const image = fakeImage(120, 80)
    const runtime = makeRuntime(image)

    await expect(createAttachmentPreviewDataUrl(file, runtime)).resolves.toBe('data:image/png;base64,AAAA')
    expect(image.resize).not.toHaveBeenCalled()
  })

  it('downscales so the longest edge fits the preview budget', async () => {
    const file = writeImage('large.png')
    const image = fakeImage(1024, 512)
    const runtime = makeRuntime(image)

    await expect(createAttachmentPreviewDataUrl(file, runtime)).resolves.toBe('data:image/png;base64,AAAA')
    expect(image.resize).toHaveBeenCalledWith({
      width: ATTACHMENT_PREVIEW_MAX_DIMENSION,
      height: ATTACHMENT_PREVIEW_MAX_DIMENSION / 2,
      quality: 'good',
    })
  })

  it('falls back to inline WebP and GIF data URLs when Electron nativeImage cannot decode them', async () => {
    // Electron's `nativeImage` decodes PNG/JPEG/ICO only; Chromium's `<img>` renders WebP and GIF.
    const webpPayload = Buffer.concat([
      Buffer.from('RIFF', 'ascii'),
      Buffer.from([0x10, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP', 'ascii'),
      Buffer.from('VP8 ', 'ascii'),
    ])
    const gifPayload = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary')
    const webpFile = writeBytes('shot.webp', webpPayload)
    const gifFile = writeBytes('anim.gif', gifPayload)

    await expect(createAttachmentPreviewDataUrl(webpFile, makeRuntime(emptyImage())))
      .resolves.toBe(`data:image/webp;base64,${webpPayload.toString('base64')}`)
    await expect(createAttachmentPreviewDataUrl(gifFile, makeRuntime(emptyImage())))
      .resolves.toBe(`data:image/gif;base64,${gifPayload.toString('base64')}`)
  })

  it('returns null when the file is missing, empty, a directory, oversized, or undecodable', async () => {
    const runtime = makeRuntime(fakeImage(10, 10))
    const emptyFile = writeBytes('empty.png', Buffer.alloc(0))
    const subDir = path.join(workDir, 'folder.png')
    mkdirSync(subDir)
    const oversizedFile = writeImage('huge.png', 16)
    truncateSync(oversizedFile, 32 * 1024 * 1024 + 1)
    const brokenFile = writeBytes('broken.webp', Buffer.from('not-an-image', 'utf8'))

    await expect(createAttachmentPreviewDataUrl(path.join(workDir, 'missing.png'), runtime)).resolves.toBeNull()
    await expect(createAttachmentPreviewDataUrl(emptyFile, runtime)).resolves.toBeNull()
    await expect(createAttachmentPreviewDataUrl(subDir, runtime)).resolves.toBeNull()
    await expect(createAttachmentPreviewDataUrl(oversizedFile, runtime)).resolves.toBeNull()
    expect(runtime.nativeImage.createFromBuffer).not.toHaveBeenCalled()

    await expect(createAttachmentPreviewDataUrl(brokenFile, makeRuntime(emptyImage()))).resolves.toBeNull()
  })
})
