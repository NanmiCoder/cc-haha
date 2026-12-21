import { afterEach, describe, expect, it } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import {
  clearWorkspaceMediaGrantsForTests,
  issueWorkspaceMediaGrant,
  lookupWorkspaceMediaGrant,
} from '../services/workspaceMediaGrant.js'
import { handlePreviewFs } from '../api/previewFs.js'
import { handleLocalFile } from '../api/localFile.js'
import {
  clearFilesystemAccessRootsForTests,
  registerFilesystemAccessRoot,
} from '../services/filesystemAccessRoots.js'

const cleanupDirs = new Set<string>()

afterEach(async () => {
  clearWorkspaceMediaGrantsForTests()
  clearFilesystemAccessRootsForTests()
  for (const dir of cleanupDirs) {
    await fs.rm(dir, { recursive: true, force: true })
  }
  cleanupDirs.clear()
})

describe('workspaceMediaGrant', () => {
  it('binds a grant to its exact route and session, and rejects expired tokens', () => {
    const token = issueWorkspaceMediaGrant({
      route: 'preview-fs',
      sessionId: 's1',
      canonicalPath: '/work/outputs/demo.mp4',
    }, 60_000)

    expect(lookupWorkspaceMediaGrant(token, 'preview-fs', 's1')).toMatchObject({
      route: 'preview-fs',
      sessionId: 's1',
      canonicalPath: '/work/outputs/demo.mp4',
    })
    expect(lookupWorkspaceMediaGrant(token, 'preview-fs', 's2')).toBeNull()
    expect(lookupWorkspaceMediaGrant(token, 'local-file')).toBeNull()

    const expired = issueWorkspaceMediaGrant({
      route: 'local-file',
      canonicalPath: '/outside/demo.mp4',
    }, -1)
    expect(lookupWorkspaceMediaGrant(expired, 'local-file')).toBeNull()
  })

  it('enforces requiredCanonicalPath on handlePreviewFs and handleLocalFile so a token cannot read sibling files', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'media-grant-'))
    cleanupDirs.add(dir)
    const canonicalDir = await fs.realpath(dir)
    const allowedFile = path.join(canonicalDir, 'demo.mp4')
    const siblingFile = path.join(canonicalDir, 'secret.txt')
    await fs.writeFile(allowedFile, 'video-bytes')
    await fs.writeFile(siblingFile, 'secret-bytes')
    registerFilesystemAccessRoot(canonicalDir)

    const okPreview = await handlePreviewFs(
      new URL('http://127.0.0.1:3456/preview-fs/s1/demo.mp4'),
      async () => canonicalDir,
      undefined,
      { requiredCanonicalPath: allowedFile },
    )
    expect(okPreview.status).toBe(200)

    const forbiddenPreview = await handlePreviewFs(
      new URL('http://127.0.0.1:3456/preview-fs/s1/secret.txt'),
      async () => canonicalDir,
      undefined,
      { requiredCanonicalPath: allowedFile },
    )
    expect(forbiddenPreview.status).toBe(403)

    const okLocal = await handleLocalFile(
      new URL(`http://127.0.0.1:3456/local-file${allowedFile}`),
      undefined,
      { requiredCanonicalPath: allowedFile },
    )
    expect(okLocal.status).toBe(200)

    const forbiddenLocal = await handleLocalFile(
      new URL(`http://127.0.0.1:3456/local-file${siblingFile}`),
      undefined,
      { requiredCanonicalPath: allowedFile },
    )
    expect(forbiddenLocal.status).toBe(403)
  })
})
