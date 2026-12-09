import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  openPath: vi.fn(),
  showItemInFolder: vi.fn(),
  list: vi.fn(),
  listForPath: vi.fn(),
  openTarget: vi.fn(),
}))

vi.mock('./desktopHost', () => ({
  getDesktopHost: () => ({ shell: { openPath: mocks.openPath, showItemInFolder: mocks.showItemInFolder } }),
}))

vi.mock('../api/openTargets', () => ({
  openTargetsApi: {
    list: mocks.list,
    listForPath: mocks.listForPath,
    open: mocks.openTarget,
  },
}))

import { openLocalFileWithSystem, resolveAbsoluteOpenPath, revealLocalFileInFileManager } from './systemFileOpen'

describe('systemFileOpen', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.openPath.mockResolvedValue(undefined)
    mocks.showItemInFolder.mockResolvedValue(undefined)
  })

  it('resolves relative files against the session work directory', () => {
    expect(resolveAbsoluteOpenPath('reports/brief.docx', '/work/project')).toBe('/work/project/reports/brief.docx')
    expect(resolveAbsoluteOpenPath('/tmp/brief.docx', '/work/project')).toBe('/tmp/brief.docx')
  })

  it('preserves a Windows UNC target without treating it as workspace-relative', () => {
    expect(resolveAbsoluteOpenPath('\\\\server\\share\\brief.docx', 'C:/repo')).toBe('\\\\server\\share\\brief.docx')
  })

  it('uses the guarded Electron shell bridge when available', async () => {
    await openLocalFileWithSystem('/tmp/brief.docx')

    expect(mocks.openPath).toHaveBeenCalledWith('/tmp/brief.docx')
    expect(mocks.listForPath).not.toHaveBeenCalled()
  })

  it('falls back to the validated server system target outside Electron', async () => {
    mocks.openPath.mockRejectedValue(new Error('desktop unavailable'))
    mocks.listForPath.mockResolvedValue({
      targets: [{ id: 'system-default', kind: 'system_default' }],
    })
    mocks.openTarget.mockResolvedValue({ ok: true })

    await openLocalFileWithSystem('/tmp/brief.docx')

    expect(mocks.listForPath).toHaveBeenCalledWith('/tmp/brief.docx')
    expect(mocks.openTarget).toHaveBeenCalledWith('system-default', '/tmp/brief.docx')
  })

  it('reveals local files via Electron shell.showItemInFolder when available', async () => {
    await revealLocalFileInFileManager('/tmp/brief.pdf')

    expect(mocks.showItemInFolder).toHaveBeenCalledWith('/tmp/brief.pdf')
    expect(mocks.list).not.toHaveBeenCalled()
    expect(mocks.openTarget).not.toHaveBeenCalled()
  })

  it('falls back to the validated server file-manager target when native reveal is unavailable', async () => {
    mocks.showItemInFolder.mockRejectedValue(new Error('desktop unavailable'))
    mocks.list.mockResolvedValue({
      targets: [
        { id: 'vscode', kind: 'ide' },
        { id: 'explorer', kind: 'file_manager' },
      ],
    })
    mocks.openTarget.mockResolvedValue({ ok: true })

    await revealLocalFileInFileManager('C:\\work\\brief.pdf')

    expect(mocks.list).toHaveBeenCalledTimes(1)
    expect(mocks.openTarget).toHaveBeenCalledWith('explorer', 'C:\\work\\brief.pdf')
  })

  it('throws when neither native reveal nor a server file-manager target is available', async () => {
    mocks.showItemInFolder.mockRejectedValue(new Error('desktop unavailable'))
    mocks.list.mockResolvedValue({ targets: [{ id: 'vscode', kind: 'ide' }] })

    await expect(revealLocalFileInFileManager('/tmp/brief.pdf')).rejects.toThrow('No file manager')
    expect(mocks.openTarget).not.toHaveBeenCalled()
  })
})
