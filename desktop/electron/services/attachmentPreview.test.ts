import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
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

function writeImage(name: string, bytes = 8): string {
  const target = path.join(workDir, name)
  writeFileSync(target, Buffer.alloc(bytes, 1))
  return target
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

function makeRuntime(image: ReturnType<typeof fakeImage>): AttachmentPreviewRuntime {
  return { nativeImage: { createFromPath: vi.fn(() => image) } }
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

  it('returns null when the file is missing', async () => {
    const runtime = makeRuntime(fakeImage(10, 10))

    await expect(createAttachmentPreviewDataUrl(path.join(workDir, 'missing.png'), runtime)).resolves.toBeNull()
  })

  it('returns null when the image cannot be decoded', async () => {
    const file = writeImage('broken.png')
    const image = fakeImage(10, 10)
    image.isEmpty = () => true

    await expect(createAttachmentPreviewDataUrl(file, makeRuntime(image))).resolves.toBeNull()
  })
})
