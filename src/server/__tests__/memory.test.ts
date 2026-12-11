import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { handleMemoryApi } from '../api/memory.js'
import { sanitizePath } from '../../utils/path.js'

let tmpDir: string
let originalConfigDir: string | undefined
let originalHome: string | undefined
let originalUserProfile: string | undefined

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'claude-memory-api-'))
  originalConfigDir = process.env.CLAUDE_CONFIG_DIR
  originalHome = process.env.HOME
  originalUserProfile = process.env.USERPROFILE
  process.env.CLAUDE_CONFIG_DIR = tmpDir
  process.env.HOME = tmpDir
  process.env.USERPROFILE = tmpDir
})

afterEach(async () => {
  if (originalConfigDir !== undefined) {
    process.env.CLAUDE_CONFIG_DIR = originalConfigDir
  } else {
    delete process.env.CLAUDE_CONFIG_DIR
  }
  if (originalHome !== undefined) {
    process.env.HOME = originalHome
  } else {
    delete process.env.HOME
  }
  if (originalUserProfile !== undefined) {
    process.env.USERPROFILE = originalUserProfile
  } else {
    delete process.env.USERPROFILE
  }
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('memory API', () => {
  it('does not fabricate a current memory project when no memory directory exists', async () => {
    const cwd = path.join(tmpDir, 'fresh-install', 'app')

    const projectsRes = await request('GET', `/api/memory/projects?cwd=${encodeURIComponent(cwd)}`)
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; isCurrent: boolean; exists: boolean; fileCount: number }>
    }

    expect(projectsBody.projects).toEqual([])
  })

  it('lists current project memory files with frontmatter metadata', async () => {
    const cwd = path.join(tmpDir, 'workspace', 'app')
    const projectId = sanitizePath(cwd)
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    await fs.mkdir(path.join(memoryDir, 'notes'), { recursive: true })
    await fs.writeFile(
      path.join(memoryDir, 'MEMORY.md'),
      [
        '---',
        'type: project',
        'description: Stable project conventions.',
        '---',
        '',
        '# Project Memory',
      ].join('\n'),
    )
    await fs.writeFile(path.join(memoryDir, 'notes', 'manual.md'), '# Manual')

    const projectsRes = await request('GET', `/api/memory/projects?cwd=${encodeURIComponent(cwd)}`)
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; isCurrent: boolean; fileCount: number }>
    }
    expect(projectsBody.projects[0]).toMatchObject({
      id: projectId,
      isCurrent: true,
      fileCount: 2,
    })

    const filesRes = await request('GET', `/api/memory/files?projectId=${encodeURIComponent(projectId)}`)
    expect(filesRes.status).toBe(200)
    const filesBody = await filesRes.json() as {
      files: Array<{ path: string; type?: string; description?: string; isIndex: boolean }>
    }
    expect(filesBody.files[0]).toMatchObject({
      path: 'MEMORY.md',
      type: 'project',
      description: 'Stable project conventions.',
      isIndex: true,
    })
    expect(filesBody.files.some((file) => file.path === 'notes/manual.md')).toBe(true)
  })

  it('uses session metadata for project labels when sanitized paths contain non-ascii characters', async () => {
    const cwd = path.join(tmpDir, '中文 项目', 'GLM', '5V', 'turbo')
    const projectId = sanitizePath(cwd)
    const projectDir = path.join(tmpDir, 'projects', projectId)
    const memoryDir = path.join(projectDir, 'memory')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(path.join(memoryDir, 'MEMORY.md'), '# Project Memory')
    await fs.writeFile(
      path.join(projectDir, 'session.jsonl'),
      JSON.stringify({
        type: 'user',
        cwd,
        message: { role: 'user', content: 'hello' },
      }) + '\n',
    )

    const projectsRes = await request('GET', '/api/memory/projects')
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; label: string }>
    }

    const project = projectsBody.projects.find((item) => item.id === projectId)
    expect(project).toMatchObject({ label: cwd })
  })

  it('recovers project labels from existing directories when no session metadata exists', async () => {
    const cwd = path.join(tmpDir, '个人自媒体', '314', 'opus4', 'PicTacticAgent')
    const projectId = sanitizePath(cwd)
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    await fs.mkdir(cwd, { recursive: true })
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(path.join(memoryDir, 'MEMORY.md'), '# Project Memory')

    const projectsRes = await request('GET', '/api/memory/projects')
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; label: string }>
    }

    const project = projectsBody.projects.find((item) => item.id === projectId)
    expect(project).toMatchObject({ label: cwd })
  })

  it('reads and writes only markdown files inside the project memory directory', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))

    const writeRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'notes/project.md',
      content: '# Edited Memory\n',
    })
    expect(writeRes.status).toBe(200)

    const filePath = path.join(tmpDir, 'projects', projectId, 'memory', 'notes', 'project.md')
    expect(await fs.readFile(filePath, 'utf-8')).toBe('# Edited Memory\n')

    const readRes = await request('GET', `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=notes%2Fproject.md`)
    expect(readRes.status).toBe(200)
    const body = await readRes.json() as { file: { path: string; content: string } }
    expect(body.file).toMatchObject({
      path: 'notes/project.md',
      content: '# Edited Memory\n',
    })
  })

  it('rejects malformed request bodies and absolute memory paths as bad requests', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))

    for (const body of [null, [], 'memory']) {
      const response = await request('PUT', '/api/memory/file', body)
      expect(response.status).toBe(400)
    }

    for (const memoryPath of ['/absolute.md', 'C:\\Users\\fixture\\absolute.md']) {
      const response = await request('PUT', '/api/memory/file', {
        projectId,
        path: memoryPath,
        content: '# Must not be written',
      })
      expect(response.status).toBe(400)
    }
  })

  it('rejects stale and concurrent saves instead of silently overwriting newer content', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    const filePath = path.join(memoryDir, 'MEMORY.md')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(filePath, '# Original\n')
    const original = await fs.stat(filePath)
    const expected = {
      expectedUpdatedAt: original.mtime.toISOString(),
      expectedBytes: original.size,
    }

    const [first, second] = await Promise.all([
      request('PUT', '/api/memory/file', {
        projectId,
        path: 'MEMORY.md',
        content: '# First writer\n',
        ...expected,
      }),
      request('PUT', '/api/memory/file', {
        projectId,
        path: 'MEMORY.md',
        content: '# Second writer\n',
        ...expected,
      }),
    ])

    expect([first.status, second.status].sort()).toEqual([200, 409])
    const savedContent = await fs.readFile(filePath, 'utf-8')
    expect(['# First writer\n', '# Second writer\n']).toContain(savedContent)

    const stale = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'MEMORY.md',
      content: '# Stale overwrite\n',
      ...expected,
    })
    expect(stale.status).toBe(409)
    expect(await fs.readFile(filePath, 'utf-8')).toBe(savedContent)
  })

  it('keeps the old file intact when an atomic replacement cannot be created', async () => {
    if (process.platform === 'win32') return

    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    const filePath = path.join(memoryDir, 'MEMORY.md')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.writeFile(filePath, '# Original\n')
    await fs.chmod(filePath, 0o600)
    await fs.chmod(memoryDir, 0o500)
    const consoleError = spyOn(console, 'error').mockImplementation(() => undefined)

    try {
      const response = await request('PUT', '/api/memory/file', {
        projectId,
        path: 'MEMORY.md',
        content: '# Replacement\n',
      })
      expect(response.status).toBe(500)
      expect(await fs.readFile(filePath, 'utf-8')).toBe('# Original\n')
    } finally {
      consoleError.mockRestore()
      await fs.chmod(memoryDir, 0o700)
    }
  })

  it('enforces the editable file size boundary for writes and reads', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    await fs.mkdir(memoryDir, { recursive: true })

    const exact = 'a'.repeat(512 * 1024)
    const exactResponse = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'exact.md',
      content: exact,
    })
    expect(exactResponse.status).toBe(200)

    const oversizedResponse = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'oversized.md',
      content: `${exact}a`,
    })
    expect(oversizedResponse.status).toBe(400)

    await fs.writeFile(path.join(memoryDir, 'external.md'), `${exact}a`)
    const readResponse = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=external.md`,
    )
    expect(readResponse.status).toBe(400)
  })

  it('rejects traversal and symlink escapes', async () => {
    const projectId = sanitizePath(path.join(tmpDir, 'workspace', 'app'))
    const memoryDir = path.join(tmpDir, 'projects', projectId, 'memory')
    const outsideDir = path.join(tmpDir, 'outside')
    await fs.mkdir(memoryDir, { recursive: true })
    await fs.mkdir(outsideDir, { recursive: true })
    await fs.symlink(outsideDir, path.join(memoryDir, 'linked'), 'dir')

    const traversalRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: '../outside.md',
      content: 'escape',
    })
    expect(traversalRes.status).toBe(400)

    const symlinkRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'linked/outside.md',
      content: 'escape',
    })
    expect(symlinkRes.status).toBe(400)
    await expect(fs.readFile(path.join(outsideDir, 'outside.md'), 'utf-8')).rejects.toThrow()
  })

  it('supports a symlinked or junctioned memory directory pointing outside the project directory', async () => {
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
    const cwd = path.join(tmpDir, 'workspace', 'linked-app')
    const projectId = sanitizePath(cwd)
    const projectDir = path.join(tmpDir, 'projects', projectId)
    const externalMemoryDir = path.join(tmpDir, 'external-repo', '.auto-memory')
    await fs.mkdir(projectDir, { recursive: true })
    await fs.mkdir(path.join(externalMemoryDir, 'notes'), { recursive: true })
    await fs.writeFile(
      path.join(externalMemoryDir, 'MEMORY.md'),
      [
        '---',
        'type: project',
        'description: Synced repo memory.',
        '---',
        '',
        '# Synced Memory',
      ].join('\n'),
    )
    await fs.writeFile(path.join(externalMemoryDir, 'notes', 'existing.md'), '# Existing\n')
    await fs.symlink(externalMemoryDir, path.join(projectDir, 'memory'), dirLinkType)

    const projectsRes = await request('GET', `/api/memory/projects?cwd=${encodeURIComponent(cwd)}`)
    expect(projectsRes.status).toBe(200)
    const projectsBody = await projectsRes.json() as {
      projects: Array<{ id: string; isCurrent: boolean; exists: boolean; fileCount: number }>
    }
    expect(projectsBody.projects[0]).toMatchObject({
      id: projectId,
      isCurrent: true,
      exists: true,
      fileCount: 2,
    })

    const filesRes = await request('GET', `/api/memory/files?projectId=${encodeURIComponent(projectId)}`)
    expect(filesRes.status).toBe(200)
    const filesBody = await filesRes.json() as {
      files: Array<{ path: string; type?: string; description?: string; isIndex: boolean }>
    }
    expect(filesBody.files[0]).toMatchObject({
      path: 'MEMORY.md',
      type: 'project',
      description: 'Synced repo memory.',
      isIndex: true,
    })
    expect(filesBody.files.some((file) => file.path === 'notes/existing.md')).toBe(true)

    const readRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=notes%2Fexisting.md`,
    )
    expect(readRes.status).toBe(200)
    const readBody = await readRes.json() as { file: { path: string; content: string } }
    expect(readBody.file).toMatchObject({
      path: 'notes/existing.md',
      content: '# Existing\n',
    })

    const missingRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=missing.md`,
    )
    expect(missingRes.status).toBe(404)

    const missingProjectRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(sanitizePath(path.join(tmpDir, 'workspace', 'no-memory')))}&path=MEMORY.md`,
    )
    expect(missingProjectRes.status).toBe(404)

    const createRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'topics/created.md',
      content: '# Created in External Dir\n',
    })
    expect(createRes.status).toBe(200)
    expect(await fs.readFile(path.join(externalMemoryDir, 'topics', 'created.md'), 'utf-8')).toBe(
      '# Created in External Dir\n',
    )

    const readCreatedRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=topics%2Fcreated.md`,
    )
    expect(readCreatedRes.status).toBe(200)
    const readCreatedBody = await readCreatedRes.json() as { file: { content: string } }
    expect(readCreatedBody.file.content).toBe('# Created in External Dir\n')

    const readIndexRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=MEMORY.md`,
    )
    expect(readIndexRes.status).toBe(200)
    const readIndexBody = await readIndexRes.json() as {
      file: { updatedAt: string; bytes: number }
    }
    const updateRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'MEMORY.md',
      content: '# Updated Synced Memory\n',
      expectedUpdatedAt: readIndexBody.file.updatedAt,
      expectedBytes: readIndexBody.file.bytes,
    })
    expect(updateRes.status).toBe(200)
    expect(await fs.readFile(path.join(externalMemoryDir, 'MEMORY.md'), 'utf-8')).toBe(
      '# Updated Synced Memory\n',
    )
  })

  it('still rejects nested symlinks escaping outside a symlinked memory directory', async () => {
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
    const cwd = path.join(tmpDir, 'workspace', 'linked-escape')
    const projectId = sanitizePath(cwd)
    const projectDir = path.join(tmpDir, 'projects', projectId)
    const externalMemoryDir = path.join(tmpDir, 'external-repo', 'memory')
    const outsideDir = path.join(tmpDir, 'outside-secret')
    await fs.mkdir(projectDir, { recursive: true })
    await fs.mkdir(externalMemoryDir, { recursive: true })
    await fs.mkdir(outsideDir, { recursive: true })
    await fs.writeFile(path.join(externalMemoryDir, 'MEMORY.md'), '# Safe\n')
    await fs.writeFile(path.join(outsideDir, 'secret.md'), '# Top Secret\n')
    await fs.symlink(externalMemoryDir, path.join(projectDir, 'memory'), dirLinkType)
    await fs.symlink(outsideDir, path.join(externalMemoryDir, 'escape-dir'), dirLinkType)
    await fs.symlink(
      path.join(outsideDir, 'missing-dir'),
      path.join(externalMemoryDir, 'broken-dir'),
      dirLinkType,
    )

    const filesRes = await request('GET', `/api/memory/files?projectId=${encodeURIComponent(projectId)}`)
    expect(filesRes.status).toBe(200)
    const filesBody = await filesRes.json() as { files: Array<{ path: string }> }
    expect(filesBody.files.map((file) => file.path)).toEqual(['MEMORY.md'])

    const readEscapeDirRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=escape-dir%2Fsecret.md`,
    )
    expect(readEscapeDirRes.status).toBe(400)
    expect(await readEscapeDirRes.json()).toMatchObject({
      message: 'Path escapes memory directory',
    })

    const readEscapeMissingRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=escape-dir%2Fmissing.md`,
    )
    expect(readEscapeMissingRes.status).toBe(400)

    const writeEscapeDirRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'escape-dir/written.md',
      content: '# Escape\n',
    })
    expect(writeEscapeDirRes.status).toBe(400)
    await expect(fs.readFile(path.join(outsideDir, 'written.md'), 'utf-8')).rejects.toThrow()

    const writeEscapeNestedDirRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'escape-dir/new-sub/written.md',
      content: '# Escape\n',
    })
    expect(writeEscapeNestedDirRes.status).toBe(400)
    await expect(fs.stat(path.join(outsideDir, 'new-sub'))).rejects.toThrow()

    const writeBrokenDirRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'broken-dir/written.md',
      content: '# Escape\n',
    })
    expect(writeBrokenDirRes.status).toBe(400)

    if (process.platform !== 'win32') {
      await fs.symlink(
        path.join(outsideDir, 'secret.md'),
        path.join(externalMemoryDir, 'escape-file.md'),
      )
      await fs.symlink(
        path.join(outsideDir, 'missing.md'),
        path.join(externalMemoryDir, 'broken-file.md'),
      )
      await fs.symlink(
        path.join(externalMemoryDir, 'loop'),
        path.join(externalMemoryDir, 'loop'),
      )

      const readEscapeFileRes = await request(
        'GET',
        `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=escape-file.md`,
      )
      expect(readEscapeFileRes.status).toBe(400)

      const writeEscapeFileRes = await request('PUT', '/api/memory/file', {
        projectId,
        path: 'escape-file.md',
        content: '# Overwrite Secret\n',
      })
      expect(writeEscapeFileRes.status).toBe(400)
      expect(await fs.readFile(path.join(outsideDir, 'secret.md'), 'utf-8')).toBe('# Top Secret\n')

      const writeBrokenFileRes = await request('PUT', '/api/memory/file', {
        projectId,
        path: 'broken-file.md',
        content: '# Broken Link Write\n',
      })
      expect(writeBrokenFileRes.status).toBe(400)
      await expect(fs.stat(path.join(outsideDir, 'missing.md'))).rejects.toThrow()

      const readLoopRes = await request(
        'GET',
        `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=loop%2Fa.md`,
      )
      expect(readLoopRes.status).toBe(400)
    }
  })

  it('still rejects a symlinked project directory escaping the projects root', async () => {
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
    const cwd = path.join(tmpDir, 'workspace', 'escaped-project')
    const projectId = sanitizePath(cwd)
    const projectsDir = path.join(tmpDir, 'projects')
    const outsideProjectDir = path.join(tmpDir, 'outside-project')
    await fs.mkdir(projectsDir, { recursive: true })
    await fs.mkdir(path.join(outsideProjectDir, 'memory'), { recursive: true })
    await fs.writeFile(path.join(outsideProjectDir, 'memory', 'MEMORY.md'), '# Outside\n')
    await fs.symlink(outsideProjectDir, path.join(projectsDir, projectId), dirLinkType)

    const filesRes = await request('GET', `/api/memory/files?projectId=${encodeURIComponent(projectId)}`)
    expect(filesRes.status).toBe(400)
    expect(await filesRes.json()).toMatchObject({
      message: 'Path escapes memory directory',
    })

    const readRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=MEMORY.md`,
    )
    expect(readRes.status).toBe(400)

    const writeRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'MEMORY.md',
      content: '# Escape\n',
    })
    expect(writeRes.status).toBe(400)
    expect(await fs.readFile(path.join(outsideProjectDir, 'memory', 'MEMORY.md'), 'utf-8')).toBe(
      '# Outside\n',
    )
  })

  it('handles broken symlink and non-directory memory entries cleanly', async () => {
    const dirLinkType = process.platform === 'win32' ? 'junction' : 'dir'
    const cwd = path.join(tmpDir, 'workspace', 'broken-link-app')
    const projectId = sanitizePath(cwd)
    const projectDir = path.join(tmpDir, 'projects', projectId)
    await fs.mkdir(projectDir, { recursive: true })
    await fs.symlink(
      path.join(tmpDir, 'nonexistent-memory-target'),
      path.join(projectDir, 'memory'),
      dirLinkType,
    )

    const projectsRes = await request('GET', `/api/memory/projects?cwd=${encodeURIComponent(cwd)}`)
    expect(projectsRes.status).toBe(200)
    expect(await projectsRes.json()).toEqual({ projects: [] })

    const filesRes = await request('GET', `/api/memory/files?projectId=${encodeURIComponent(projectId)}`)
    expect(filesRes.status).toBe(400)
    expect(await filesRes.json()).toMatchObject({
      message: 'Memory directory symlink target is missing or not a directory',
    })

    const readRes = await request(
      'GET',
      `/api/memory/file?projectId=${encodeURIComponent(projectId)}&path=MEMORY.md`,
    )
    expect(readRes.status).toBe(400)
    expect(await readRes.json()).toMatchObject({
      message: 'Memory directory symlink target is missing or not a directory',
    })

    const writeRes = await request('PUT', '/api/memory/file', {
      projectId,
      path: 'MEMORY.md',
      content: '# Should not 500\n',
    })
    expect(writeRes.status).toBe(400)
    expect(await writeRes.json()).toMatchObject({
      message: 'Memory directory symlink target is missing or not a directory',
    })

    const fileMemoryProjectId = sanitizePath(path.join(tmpDir, 'workspace', 'file-memory-app'))
    const fileMemoryProjectDir = path.join(tmpDir, 'projects', fileMemoryProjectId)
    await fs.mkdir(fileMemoryProjectDir, { recursive: true })
    await fs.writeFile(path.join(fileMemoryProjectDir, 'memory'), 'not a directory')

    const nonDirFilesRes = await request(
      'GET',
      `/api/memory/files?projectId=${encodeURIComponent(fileMemoryProjectId)}`,
    )
    expect(nonDirFilesRes.status).toBe(400)
    expect(await nonDirFilesRes.json()).toMatchObject({
      message: 'Memory path is not a directory',
    })

    if (process.platform !== 'win32') {
      const fileTarget = path.join(tmpDir, 'regular-file.txt')
      await fs.writeFile(fileTarget, 'not a dir')
      const symlinkFileMemoryProjectId = sanitizePath(
        path.join(tmpDir, 'workspace', 'symlink-file-memory-app'),
      )
      const symlinkFileMemoryProjectDir = path.join(tmpDir, 'projects', symlinkFileMemoryProjectId)
      await fs.mkdir(symlinkFileMemoryProjectDir, { recursive: true })
      await fs.symlink(fileTarget, path.join(symlinkFileMemoryProjectDir, 'memory'))

      const symlinkFileRes = await request(
        'GET',
        `/api/memory/files?projectId=${encodeURIComponent(symlinkFileMemoryProjectId)}`,
      )
      expect(symlinkFileRes.status).toBe(400)
      expect(await symlinkFileRes.json()).toMatchObject({
        message: 'Memory directory symlink target is missing or not a directory',
      })
    }

    const brokenProjectId = sanitizePath(path.join(tmpDir, 'workspace', 'broken-project-dir'))
    await fs.symlink(
      path.join(tmpDir, 'nonexistent-project-target'),
      path.join(tmpDir, 'projects', brokenProjectId),
      dirLinkType,
    )
    const brokenProjectRes = await request('PUT', '/api/memory/file', {
      projectId: brokenProjectId,
      path: 'MEMORY.md',
      content: '# Should not 500\n',
    })
    expect(brokenProjectRes.status).toBe(400)

    const fileProjectId = sanitizePath(path.join(tmpDir, 'workspace', 'file-project-dir'))
    await fs.writeFile(path.join(tmpDir, 'projects', fileProjectId), 'not a dir')
    const fileProjectRes = await request('PUT', '/api/memory/file', {
      projectId: fileProjectId,
      path: 'MEMORY.md',
      content: '# Should not 500\n',
    })
    expect(fileProjectRes.status).toBe(400)
  })
})

function request(method: string, pathname: string, body?: unknown): Promise<Response> {
  const url = new URL(pathname, 'http://localhost:3456')
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return handleMemoryApi(
    new Request(url.toString(), init),
    url,
    url.pathname.split('/').filter(Boolean),
  )
}
