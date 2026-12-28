import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stat = vi.hoisted(() => vi.fn())
const copy = vi.hoisted(() => vi.fn())
const open = vi.hoisted(() => vi.fn())
vi.mock('../api/sessions', () => ({ sessionsApi: { statWorkspaceFiles: stat } }))
vi.mock('./clipboard', () => ({ copyTextToClipboard: copy }))

const getTargetsForPath = vi.hoisted(() => vi.fn())
vi.mock('../stores/openTargetStore', () => ({
  useOpenTargetStore: {
    getState: () => ({ getTargetsForPath, openTarget: open, editorTargetId: null }),
  },
}))

vi.mock('./desktopRuntime', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getServerBaseUrl: () => 'http://127.0.0.1:4321',
}))

import { buildOpenWithMenuItemsForHref } from './openWithMenuItems'
import { registerSideChatSession, unregisterSideChatSession } from './sideChatSessions'
import { workspaceOpen } from './workspace/openTarget'
import { useUIStore } from '../stores/uiStore'

const t = (key: string, vars?: Record<string, string>) => (
  vars ? `${key}:${Object.values(vars).join(',')}` : key
)

describe('buildOpenWithMenuItemsForHref', () => {
  beforeEach(() => {
    getTargetsForPath.mockReset()
    useUIStore.setState({ toasts: [] })
  })

  afterEach(() => {
    useUIStore.setState({ toasts: [] })
  })

  const options = { sessionId: 's1', workDir: 'D:/lab', installerOnly: true, t }
  const path = 'D:/lab/dist/a.exe'

  it.each(['', 'relative', '//host/share', 'D:/lab/../other'])('拒绝无法安全解析的根目录 %s 并提示', async workDir => {
    expect(await buildOpenWithMenuItemsForHref('dist/a.exe', { ...options, workDir })).toEqual([])
    expect(getTargetsForPath).not.toHaveBeenCalled()
    expect(useUIStore.getState().toasts).toHaveLength(1)
  })

  it.each(['missing', 'unavailable'])('无法确认普通文件时不调用系统 %s', async state => {
    stat.mockResolvedValue({ files: [{ path, state }] })
    const items = await buildOpenWithMenuItemsForHref(path, options)
    expect(items.map(item => item.id)).toEqual(['copy-path', 'copy-name'])
    expect(getTargetsForPath).not.toHaveBeenCalled()
    expect(useUIStore.getState().toasts).toHaveLength(1)
  })

  it('菜单显示后文件被移动则不再发起定位', async () => {
    stat.mockResolvedValueOnce({ files: [{ path, state: 'file' }] })
      .mockResolvedValueOnce({ files: [{ path, state: 'missing' }] })
    getTargetsForPath.mockResolvedValue([{ id: 'explorer', kind: 'file_manager', platform: 'win32' }])
    const items = await buildOpenWithMenuItemsForHref(path, options)
    await items.find(item => item.id === 'fm:explorer')!.onSelect()
    expect(open).not.toHaveBeenCalled()
    expect(useUIStore.getState().toasts).toHaveLength(1)
  })

  it('工作区查询异常时只保留文本操作', async () => {
    stat.mockRejectedValueOnce(new Error('工作区不可用'))
    const items = await buildOpenWithMenuItemsForHref(path, options)
    expect(items.map(item => item.id)).toEqual(['copy-path', 'copy-name'])
    expect(getTargetsForPath).not.toHaveBeenCalled()
    expect(useUIStore.getState().toasts).toHaveLength(1)
  })

  it('资源管理器拒绝和复制失败均显示错误', async () => {
    stat.mockResolvedValue({ files: [{ path, state: 'file' }] })
    getTargetsForPath.mockResolvedValue([{ id: 'explorer', kind: 'file_manager', platform: 'win32' }])
    const items = await buildOpenWithMenuItemsForHref(path, options)
    open.mockRejectedValue(new Error('已移动'))
    copy.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('权限'))
    for (const id of ['fm:explorer', 'copy-path', 'copy-name']) {
      await items.find(item => item.id === id)!.onSelect()
    }
    expect(useUIStore.getState().toasts.map(item => item.type)).toEqual(['error', 'error', 'error'])
  })

  it('says which file could not be opened instead of quietly not opening a menu', async () => {
    // A deliverable card carries a path taken from prose, so it can outlive the
    // file. The server refuses a path that is not there; that rejection used to
    // land in a floating promise and the click did nothing at all.
    getTargetsForPath.mockRejectedValue(new Error('Path does not exist: /w/gone.xlsx'))

    const items = await buildOpenWithMenuItemsForHref('gone.xlsx', {
      sessionId: 's1',
      workDir: '/w',
      t,
    })

    expect(items).toEqual([])
    // The real string, so the assertion covers the copy actually reaching the user
    // with the file named — not just that some toast was queued.
    expect(useUIStore.getState().toasts.at(-1)).toMatchObject({
      type: 'error',
      message: 'Could not open gone.xlsx. The file may have been moved or deleted.',
    })
  })

  it('builds the menu and stays quiet when the path resolves', async () => {
    getTargetsForPath.mockResolvedValue([
      { id: 'system-default', kind: 'system_default', label: 'System default', icon: 'system', platform: 'darwin' },
      { id: 'finder', kind: 'file_manager', label: 'Finder', icon: 'finder', platform: 'darwin' },
    ])

    const items = await buildOpenWithMenuItemsForHref('report.xlsx', {
      sessionId: 's1',
      workDir: '/w',
      t,
    })

    expect(items.map((item) => item.id)).toContain('system')
    expect(items.map((item) => item.id)).toContain('fm:finder')
    expect(useUIStore.getState().toasts).toEqual([])
  })

  it('does not consult the server for a URL reference', async () => {
    const items = await buildOpenWithMenuItemsForHref('https://example.com', {
      sessionId: 's1',
      t,
    })

    expect(items.map((item) => item.id)).toEqual(['in-app', 'system'])
    expect(getTargetsForPath).not.toHaveBeenCalled()
    expect(useUIStore.getState().toasts).toEqual([])
  })

  it('resolves side chat links against the parent workspace session and registered workDir', async () => {
    const sideChatId = 'side-open-with'
    registerSideChatSession(sideChatId, 's1', '/w')
    const fileSpy = vi.spyOn(workspaceOpen, 'file').mockReturnValue('wt-1')
    const browserSpy = vi.spyOn(workspaceOpen, 'browser').mockReturnValue('wt-2')
    getTargetsForPath.mockResolvedValue([
      { id: 'system-default', kind: 'system_default', label: 'System default', icon: 'system', platform: 'darwin' },
    ])
    try {
      const mdItems = await buildOpenWithMenuItemsForHref('Step5-三平台发布文案.md', {
        sessionId: sideChatId,
        t,
      })
      expect(getTargetsForPath).toHaveBeenCalledWith('/w/Step5-三平台发布文案.md')
      const previewItem = mdItems.find((item) => item.id === 'preview')
      expect(previewItem).toBeDefined()
      previewItem!.onSelect()
      expect(fileSpy).toHaveBeenCalledWith('s1', 'Step5-三平台发布文案.md')

      const htmlItems = await buildOpenWithMenuItemsForHref('report.html', {
        sessionId: sideChatId,
        t,
      })
      const inAppItem = htmlItems.find((item) => item.id === 'in-app')
      expect(inAppItem).toBeDefined()
      inAppItem!.onSelect()
      expect(browserSpy).toHaveBeenCalledWith('s1', 'http://127.0.0.1:4321/preview-fs/s1/report.html')
    } finally {
      fileSpy.mockRestore()
      browserSpy.mockRestore()
      unregisterSideChatSession(sideChatId)
    }
  })
})
