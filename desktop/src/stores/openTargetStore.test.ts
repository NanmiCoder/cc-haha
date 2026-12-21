import { beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  list: vi.fn(),
  listForPath: vi.fn(),
  open: vi.fn(),
}))

vi.mock('../api/openTargets', () => ({
  openTargetsApi: apiMocks,
}))

describe('openTargetStore', () => {
  beforeEach(async () => {
    vi.resetModules()
    apiMocks.list.mockReset()
    apiMocks.listForPath.mockReset()
    apiMocks.open.mockReset()
  })

  it('caches detected targets inside the TTL', async () => {
    const { useOpenTargetStore } = await import('./openTargetStore')
    apiMocks.list.mockResolvedValue({
      platform: 'darwin',
      targets: [{ id: 'finder', kind: 'file_manager', label: 'Finder', icon: 'finder', platform: 'darwin' }],
      primaryTargetId: 'finder',
      cachedAt: 1,
      ttlMs: 60_000,
    })

    await useOpenTargetStore.getState().refreshTargets()
    await useOpenTargetStore.getState().ensureTargets()

    expect(apiMocks.list).toHaveBeenCalledTimes(1)
    expect(useOpenTargetStore.getState().primaryTargetId).toBe('finder')
  })

  it('remembers the last successful target for this runtime', async () => {
    const { useOpenTargetStore } = await import('./openTargetStore')
    apiMocks.list.mockResolvedValue({
      platform: 'darwin',
      targets: [{ id: 'vscode', kind: 'ide', label: 'VS Code', icon: 'vscode', platform: 'darwin' }],
      primaryTargetId: 'vscode',
      cachedAt: 1,
      ttlMs: 60_000,
    })
    apiMocks.open.mockResolvedValue({ ok: true, targetId: 'vscode', path: '/repo' })

    await useOpenTargetStore.getState().refreshTargets()
    await useOpenTargetStore.getState().openTarget('vscode', '/repo')

    expect(useOpenTargetStore.getState().lastSuccessfulTargetId).toBe('vscode')
  })

  it('falls back to defaults when nothing was ever stored', async () => {
    // The key is new, so every existing installation reads it missing. That has
    // to be an ordinary "not configured", never an error.
    const { useOpenTargetStore, readOpenTargetPreferences } = await import('./openTargetStore')

    expect(readOpenTargetPreferences()).toEqual({
      version: 1,
      editorTargetId: null,
      fileLinkOpenMode: 'workspace',
    })
    expect(useOpenTargetStore.getState().editorTargetId).toBeNull()
    expect(useOpenTargetStore.getState().fileLinkOpenMode).toBe('workspace')
  })

  it('defaults fileLinkOpenMode to workspace when reading a legacy editor-only fixture', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockReturnValue(
      JSON.stringify({ version: 1, editorTargetId: 'vscode' }),
    )
    try {
      const { useOpenTargetStore, readOpenTargetPreferences } = await import('./openTargetStore')
      expect(readOpenTargetPreferences()).toEqual({
        version: 1,
        editorTargetId: 'vscode',
        fileLinkOpenMode: 'workspace',
      })
      expect(useOpenTargetStore.getState().editorTargetId).toBe('vscode')
      expect(useOpenTargetStore.getState().fileLinkOpenMode).toBe('workspace')
    } finally {
      getItem.mockRestore()
    }
  })

  it('falls back when the stored preference is unreadable rather than throwing', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockReturnValue('{ not json')
    try {
      const { readOpenTargetPreferences } = await import('./openTargetStore')
      expect(readOpenTargetPreferences()).toEqual({
        version: 1,
        editorTargetId: null,
        fileLinkOpenMode: 'workspace',
      })
    } finally {
      getItem.mockRestore()
    }
  })

  it('round-trips preferred editor and file link open mode without clobbering each other', async () => {
    const store = new Map<string, string>()
    const getItem = vi.spyOn(Storage.prototype, 'getItem')
      .mockImplementation((key) => store.get(key) ?? null)
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
      .mockImplementation((key, value) => { store.set(key, value) })
    try {
      const { useOpenTargetStore, readOpenTargetPreferences } = await import('./openTargetStore')

      useOpenTargetStore.getState().setEditorTargetId('sublime')
      useOpenTargetStore.getState().setFileLinkOpenMode('system')

      expect(useOpenTargetStore.getState().editorTargetId).toBe('sublime')
      expect(useOpenTargetStore.getState().fileLinkOpenMode).toBe('system')
      expect(readOpenTargetPreferences()).toEqual({
        version: 1,
        editorTargetId: 'sublime',
        fileLinkOpenMode: 'system',
      })

      useOpenTargetStore.getState().setEditorTargetId('cursor')
      expect(readOpenTargetPreferences()).toEqual({
        version: 1,
        editorTargetId: 'cursor',
        fileLinkOpenMode: 'system',
      })

      useOpenTargetStore.getState().setFileLinkOpenMode('fileManager')
      expect(useOpenTargetStore.getState().fileLinkOpenMode).toBe('fileManager')
      expect(readOpenTargetPreferences()).toEqual({
        version: 1,
        editorTargetId: 'cursor',
        fileLinkOpenMode: 'fileManager',
      })
    } finally {
      getItem.mockRestore()
      setItem.mockRestore()
    }
  })

  it('queries targets for the concrete path without replacing project targets', async () => {
    const { useOpenTargetStore } = await import('./openTargetStore')
    apiMocks.listForPath.mockResolvedValue({
      targets: [{ id: 'application:pages', kind: 'application', label: 'Pages', icon: 'application', platform: 'darwin' }],
    })

    await expect(useOpenTargetStore.getState().getTargetsForPath('/tmp/brief.docx'))
      .resolves.toMatchObject([{ kind: 'application', label: 'Pages' }])
    expect(apiMocks.listForPath).toHaveBeenCalledWith('/tmp/brief.docx')
  })
})
