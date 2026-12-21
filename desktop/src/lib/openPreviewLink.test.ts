import { waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const openPath = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const showItemInFolder = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const shellOpenExternal = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
// The server's verdict on a document the string check cannot place. Refusing
// (the 403 a path outside the workspace gets) is the default.
const getWorkspaceFile = vi.hoisted(() => vi.fn())
// Whether the file is there at all. Every file is, unless a test says otherwise.
const statWorkspaceFiles = vi.hoisted(() => vi.fn())
const everyFileThere = async (_sessionId: string, paths: string[]) => ({
  files: paths.map((path) => ({ path, state: 'file' as const, mtimeMs: 0 })),
})

const openTargetsList = vi.hoisted(() => vi.fn().mockResolvedValue({ targets: [] }))
vi.mock('../api/openTargets', () => ({
  openTargetsApi: {
    list: openTargetsList,
    listForPath: vi.fn().mockResolvedValue({ targets: [] }),
    open: vi.fn().mockResolvedValue({ ok: true }),
  },
}))

vi.mock('../api/sessions', () => ({
  sessionsApi: { getWorkspaceFile, statWorkspaceFiles },
}))

const addToast = vi.hoisted(() => vi.fn())
vi.mock('../stores/uiStore', () => ({
  useUIStore: { getState: () => ({ addToast }) },
}))

vi.mock('./desktopHost', () => ({
  getDesktopHost: () => ({
    shell: {
      open: shellOpenExternal,
      openPath,
      showItemInFolder,
    },
  }),
}))

vi.mock('./desktopRuntime', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getServerBaseUrl: () => 'http://127.0.0.1:4321',
}))

vi.mock('./workspace/openTarget', () => ({
  workspaceOpen: { file: vi.fn(), browser: vi.fn(), review: vi.fn(), terminal: vi.fn() },
  openWorkspaceTarget: vi.fn(),
}))

vi.mock('../stores/workspaceContentStore', () => ({
  useWorkspaceContentStore: {
    getState: () => ({
      statusBySession: {
        s1: { workDir: '/work' },
        // The server reports the canonical workdir; the chat writes the symlinked form.
        s3: { workDir: '/private/tmp/app' },
      },
    }),
  },
}))

import { openPreviewLink } from './openPreviewLink'
import {
  registerSideChatSession,
  THEME_DIY_PARENT_SENTINEL,
  unregisterSideChatSession,
} from './sideChatSessions'
import { useOpenTargetStore } from '../stores/openTargetStore'
import { useSessionStore } from '../stores/sessionStore'
import { workspaceOpen } from './workspace/openTarget'
import { resetWorkspaceFileStatsForTests, statWorkspacePaths } from './workspaceFileStats'

beforeEach(() => {
  resetWorkspaceFileStatsForTests()
  useOpenTargetStore.setState({ fileLinkOpenMode: 'workspace' })
  useSessionStore.setState({ sessions: [] })
  getWorkspaceFile.mockReset().mockRejectedValue(new Error('403 Path is outside workspace'))
  statWorkspaceFiles.mockReset().mockImplementation(everyFileThere)
})

afterEach(() => {
  openPath.mockReset().mockResolvedValue(undefined)
  showItemInFolder.mockReset().mockResolvedValue(undefined)
  shellOpenExternal.mockReset().mockResolvedValue(undefined)
  openTargetsList.mockReset().mockResolvedValue({ targets: [] })
  useOpenTargetStore.setState({ fileLinkOpenMode: 'workspace' })
  useSessionStore.setState({ sessions: [] })
  vi.mocked(workspaceOpen.file).mockClear()
  vi.mocked(workspaceOpen.browser).mockClear()
  addToast.mockClear()
})

describe('openPreviewLink for a document the workspace can draw', () => {
  it('previews a workspace-relative document, which the server resolves against the workdir', async () => {
    expect(openPreviewLink('out/thesis.pdf', 's1')).toBe(true)

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'out/thesis.pdf', {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it('previews a Word document the same way as a PDF', async () => {
    expect(openPreviewLink('out/thesis.docx', 's1')).toBe(true)

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'out/thesis.docx', {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it.each(['out/budget.xlsx', 'out/legacy.xls'])('previews an Excel workbook (%s) the same way', async (path) => {
    expect(openPreviewLink(path, 's1')).toBe(true)

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', path, {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it('keeps a Word document outside the session directory with the system application, as a PDF', async () => {
    expect(openPreviewLink('/Users/x/Documents/thesis.docx', 's1')).toBe(true)

    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/Users/x/Documents/thesis.docx'))
    expect(workspaceOpen.file).not.toHaveBeenCalled()
  })

  it('previews an absolute path that sits inside the session directory', async () => {
    openPreviewLink('/work/out/thesis.pdf', 's1')

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', '/work/out/thesis.pdf', {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it.each([
    ['an absolute path outside the session directory', '/Users/x/Documents/thesis.pdf'],
    ['a home-relative path, which the server cannot resolve against the workdir', '~/Documents/thesis.pdf'],
    ['a path on another drive', 'D:\\papers\\thesis.pdf'],
  ])('keeps %s with the system application, since the preview would open onto a 403', async (_label, href) => {
    expect(openPreviewLink(href, 's1')).toBe(true)

    await waitFor(() => expect(openPath).toHaveBeenCalledTimes(1))
    expect(workspaceOpen.file).not.toHaveBeenCalled()
  })

  it.each([
    ['a relative path that climbs out of the session directory', '../shared/spec.pdf', '/work/../shared/spec.pdf'],
    ['one that climbs out from further down', 'out/../../shared/table.xlsx', '/work/out/../../shared/table.xlsx'],
  ])('keeps %s with the system application, as it does the same path written out', async (_label, href, opened) => {
    // The server resolves it against the workdir and refuses what lands outside.
    expect(openPreviewLink(href, 's1')).toBe(true)

    await waitFor(() => expect(openPath).toHaveBeenCalledWith(opened))
    expect(workspaceOpen.file).not.toHaveBeenCalled()
  })

  it('still previews a relative document that only steps out of a folder and back in', async () => {
    openPreviewLink('out/../out/thesis.pdf', 's1')

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'out/../out/thesis.pdf', {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it('keeps an absolute document with the system application while the workdir is still unknown and the server refuses it', async () => {
    // Session s2 has no workspace status yet, so the string check cannot place the
    // path; the server's refusal is what sends it to the system app.
    openPreviewLink('/Users/x/Documents/thesis.pdf', 's2')

    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/Users/x/Documents/thesis.pdf'))
    expect(getWorkspaceFile).toHaveBeenCalledWith('s2', '/Users/x/Documents/thesis.pdf')
    expect(workspaceOpen.file).not.toHaveBeenCalled()
  })

  it('previews an absolute document the server accepts even though the workdir has not loaded yet', async () => {
    getWorkspaceFile.mockResolvedValue({ state: 'ok', path: '/work/out/thesis.pdf' })

    openPreviewLink('/work/out/thesis.pdf', 's2')

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s2', '/work/out/thesis.pdf', {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it('previews a document written through a symlink of the canonical workdir (/tmp vs /private/tmp)', async () => {
    // Regression: the output card for `/tmp/app/report.pdf` opened the system app,
    // because the session's canonical workdir is `/private/tmp/app` and the string
    // comparison called the document outside the workspace.
    getWorkspaceFile.mockResolvedValue({ state: 'ok', path: '/tmp/app/report.pdf' })

    expect(openPreviewLink('/tmp/app/report.pdf', 's3')).toBe(true)

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s3', '/tmp/app/report.pdf', {}))
    expect(getWorkspaceFile).toHaveBeenCalledWith('s3', '/tmp/app/report.pdf')
    expect(openPath).not.toHaveBeenCalled()
  })

  it('does not ask the server when the path is plainly inside the workdir', async () => {
    openPreviewLink('/work/out/thesis.pdf', 's1')

    expect(getWorkspaceFile).not.toHaveBeenCalled()
  })

  it('still previews a relative document while the workdir is unknown', async () => {
    openPreviewLink('out/thesis.pdf', 's2')

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s2', 'out/thesis.pdf', {}))
  })

  it('applies only to documents: source files outside the workdir open in the code view as before', async () => {
    openPreviewLink('/Users/x/notes/app.ts', 's1')

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', '/Users/x/notes/app.ts', {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it('leaves formats without a viewer with the system application, inside the workdir too', async () => {
    openPreviewLink('out/launch.pptx', 's1')

    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/work/out/launch.pptx'))
    expect(workspaceOpen.file).not.toHaveBeenCalled()
  })

  it('opens an outside-workspace Antigravity file:// image with the system app instead of a 403 workspace tab', async () => {
    const artifact = '/Users/nanmi/.gemini/antigravity-cli/brain/c35ad68f/shanghai_bund_v3.jpg'
    expect(openPreviewLink(`file://${artifact}`, 's1')).toBe(true)

    await waitFor(() => expect(openPath).toHaveBeenCalledWith(artifact))
    expect(getWorkspaceFile).toHaveBeenCalledWith('s1', artifact)
    expect(workspaceOpen.file).not.toHaveBeenCalled()
  })

  it('still previews workspace images in the workspace panel', async () => {
    expect(openPreviewLink('outputs/poster.jpg', 's1')).toBe(true)

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'outputs/poster.jpg', {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it('previews workspace videos in the right-side workspace panel', async () => {
    expect(openPreviewLink('outputs/demo.mp4', 's1')).toBe(true)

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'outputs/demo.mp4', {}))
    expect(openPath).not.toHaveBeenCalled()
  })

  it('opens an outside-workspace video with the system app when the server refuses workspace access', async () => {
    expect(openPreviewLink('/Users/x/Videos/demo.mp4', 's1')).toBe(true)

    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/Users/x/Videos/demo.mp4'))
    expect(getWorkspaceFile).toHaveBeenCalledWith('s1', '/Users/x/Videos/demo.mp4')
    expect(workspaceOpen.file).not.toHaveBeenCalled()
  })

  it('previews workspace audio in the right-side workspace panel and falls back outside the workspace', async () => {
    expect(openPreviewLink('outputs/voiceover.wav', 's1')).toBe(true)
    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'outputs/voiceover.wav', {}))

    vi.mocked(workspaceOpen.file).mockClear()
    expect(openPreviewLink('/Users/x/Audio/voiceover.wav', 's1')).toBe(true)
    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/Users/x/Audio/voiceover.wav'))
    expect(workspaceOpen.file).not.toHaveBeenCalled()
  })
})

describe('openPreviewLink', () => {
  it('resolves an Office artifact against the session directory and opens it with the system app', async () => {
    expect(openPreviewLink('outputs/brief.pptx', 's1')).toBe(true)

    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/work/outputs/brief.pptx'))
  })

  it('opens a CJK-named markdown in the workspace instead of ignoring the click', async () => {
    // The output card for `README-拍摄大纲.md` rendered but its click returned
    // false: the path parser was ASCII-only and the router answered `ignored`.
    expect(openPreviewLink('README-拍摄大纲.md', 's1')).toBe(true)
    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'README-拍摄大纲.md', {}))
  })
})

describe('openPreviewLink for a file that is not there', () => {
  it('opens no tab and says it could not open the file', async () => {
    statWorkspaceFiles.mockImplementation(async (_sessionId: string, paths: string[]) => ({
      files: paths.map((path) => ({ path, state: 'missing' as const })),
    }))

    expect(openPreviewLink('docs/开题报告2.docx', 's1')).toBe(true)

    await waitFor(() => expect(addToast).toHaveBeenCalledWith({ type: 'error', message: expect.stringContaining('开题报告2.docx') }))
    expect(workspaceOpen.file).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('opens at once a file the reply already found on disk', async () => {
    await statWorkspacePaths('s1', ['src/app.ts'])

    openPreviewLink('src/app.ts:7', 's1')

    expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'src/app.ts', { line: 7 })
    expect(statWorkspaceFiles).toHaveBeenCalledTimes(1)
  })

  it('still opens a file the workspace may not judge, as before', async () => {
    statWorkspaceFiles.mockImplementation(async (_sessionId: string, paths: string[]) => ({
      files: paths.map((path) => ({ path, state: 'unavailable' as const })),
    }))

    openPreviewLink('/Users/x/notes/app.ts', 's1')

    await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', '/Users/x/notes/app.ts', {}))
    expect(addToast).not.toHaveBeenCalled()
  })
})

describe('openPreviewLink from a side chat session', () => {
  it('routes markdown, document, HTML, and system-file links through the parent workspace session', async () => {
    const sideChatId = 'side-preview-links'
    registerSideChatSession(sideChatId, 's1', '/work')
    try {
      expect(openPreviewLink('Step5-三平台发布文案.md', sideChatId)).toBe(true)
      await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', 'Step5-三平台发布文案.md', {}))
      expect(statWorkspaceFiles).toHaveBeenCalledWith('s1', ['Step5-三平台发布文案.md'])

      expect(openPreviewLink('/work/out/thesis.pdf', sideChatId)).toBe(true)
      await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s1', '/work/out/thesis.pdf', {}))
      expect(getWorkspaceFile).not.toHaveBeenCalled()

      expect(openPreviewLink('report.html', sideChatId)).toBe(true)
      expect(workspaceOpen.browser).toHaveBeenCalledWith('s1', 'http://127.0.0.1:4321/preview-fs/s1/report.html')

      expect(openPreviewLink('outputs/brief.pptx', sideChatId)).toBe(true)
      await waitFor(() => expect(openPath).toHaveBeenCalledWith('/work/outputs/brief.pptx'))
    } finally {
      unregisterSideChatSession(sideChatId)
    }
  })

  it('falls back to the registered side-chat workDir when parent workspace status has not loaded yet', async () => {
    const sideChatId = 'side-unloaded-parent-status'
    // s2 has no entry in statusBySession in this test fixture.
    registerSideChatSession(sideChatId, 's2', '/unloaded-work')
    try {
      expect(openPreviewLink('/unloaded-work/out/thesis.pdf', sideChatId)).toBe(true)
      await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith('s2', '/unloaded-work/out/thesis.pdf', {}))
      expect(getWorkspaceFile).not.toHaveBeenCalled()

      expect(openPreviewLink('outputs/brief.pptx', sideChatId)).toBe(true)
      await waitFor(() => expect(openPath).toHaveBeenCalledWith('/unloaded-work/outputs/brief.pptx'))
    } finally {
      unregisterSideChatSession(sideChatId)
    }
  })

  it('keeps a Theme DIY side chat scoped to its own session ID and workDir', async () => {
    const diyId = 'side-diy-links'
    registerSideChatSession(diyId, THEME_DIY_PARENT_SENTINEL, '/tmp/diy')
    try {
      expect(openPreviewLink('preview.md', diyId)).toBe(true)
      await waitFor(() => expect(workspaceOpen.file).toHaveBeenCalledWith(diyId, 'preview.md', {}))
      expect(statWorkspaceFiles).toHaveBeenCalledWith(diyId, ['preview.md'])

      expect(openPreviewLink('theme.pptx', diyId)).toBe(true)
      await waitFor(() => expect(openPath).toHaveBeenCalledWith('/tmp/diy/theme.pptx'))
    } finally {
      unregisterSideChatSession(diyId)
    }
  })
})

describe('openPreviewLink respecting fileLinkOpenMode preference', () => {
  it('opens workspace documents, images, code, and HTML with system default app in system mode', async () => {
    useOpenTargetStore.setState({ fileLinkOpenMode: 'system' })

    expect(openPreviewLink('out/thesis.pdf', 's1')).toBe(true)
    expect(openPreviewLink('outputs/poster.jpg', 's1')).toBe(true)
    expect(openPreviewLink('src/app.ts:42', 's1')).toBe(true)
    expect(openPreviewLink('out/report.html', 's1')).toBe(true)
    expect(openPreviewLink('outputs/brief.pptx', 's1')).toBe(true)

    await waitFor(() => expect(openPath).toHaveBeenCalledTimes(5))
    expect(openPath).toHaveBeenNthCalledWith(1, '/work/out/thesis.pdf')
    expect(openPath).toHaveBeenNthCalledWith(2, '/work/outputs/poster.jpg')
    expect(openPath).toHaveBeenNthCalledWith(3, '/work/src/app.ts')
    expect(openPath).toHaveBeenNthCalledWith(4, '/work/out/report.html')
    expect(openPath).toHaveBeenNthCalledWith(5, '/work/outputs/brief.pptx')
    expect(workspaceOpen.file).not.toHaveBeenCalled()
    expect(workspaceOpen.browser).not.toHaveBeenCalled()
    expect(showItemInFolder).not.toHaveBeenCalled()
  })

  it('reveals local files in the OS file manager in fileManager mode without opening the workbench', async () => {
    useOpenTargetStore.setState({ fileLinkOpenMode: 'fileManager' })

    expect(openPreviewLink('out/thesis.pdf', 's1')).toBe(true)
    expect(openPreviewLink('out/report.html', 's1')).toBe(true)
    expect(openPreviewLink('outputs/brief.pptx', 's1')).toBe(true)
    expect(openPreviewLink('D:\\reports\\summary.xlsx', 's1')).toBe(true)

    await waitFor(() => expect(showItemInFolder).toHaveBeenCalledTimes(4))
    expect(showItemInFolder).toHaveBeenNthCalledWith(1, '/work/out/thesis.pdf')
    expect(showItemInFolder).toHaveBeenNthCalledWith(2, '/work/out/report.html')
    expect(showItemInFolder).toHaveBeenNthCalledWith(3, '/work/outputs/brief.pptx')
    expect(showItemInFolder).toHaveBeenNthCalledWith(4, 'D:\\reports\\summary.xlsx')
    expect(workspaceOpen.file).not.toHaveBeenCalled()
    expect(workspaceOpen.browser).not.toHaveBeenCalled()
    expect(openPath).not.toHaveBeenCalled()
  })

  it('keeps localhost and remote URLs unaffected when fileLinkOpenMode is system or fileManager', () => {
    for (const mode of ['system', 'fileManager'] as const) {
      useOpenTargetStore.setState({ fileLinkOpenMode: mode })
      expect(openPreviewLink('http://localhost:5173/', 's1')).toBe(true)
      expect(workspaceOpen.browser).toHaveBeenLastCalledWith('s1', 'http://localhost:5173/')
      expect(openPreviewLink('https://example.com', 's1')).toBe(true)
      expect(shellOpenExternal).toHaveBeenLastCalledWith('https://example.com/')
    }
    expect(openPath).not.toHaveBeenCalled()
    expect(showItemInFolder).not.toHaveBeenCalled()
  })

  it('falls back to sessionStore workDir when workspace status has not loaded yet', async () => {
    useOpenTargetStore.setState({ fileLinkOpenMode: 'fileManager' })
    useSessionStore.setState({
      sessions: [{ id: 's2', workDir: '/session-root' } as never],
    })

    expect(openPreviewLink('docs/report.pdf', 's2')).toBe(true)

    await waitFor(() => expect(showItemInFolder).toHaveBeenCalledWith('/session-root/docs/report.pdf'))
  })

  it('reports an error toast when revealing a missing file fails in fileManager mode', async () => {
    useOpenTargetStore.setState({ fileLinkOpenMode: 'fileManager' })
    showItemInFolder.mockRejectedValueOnce(new Error('ENOENT'))

    expect(openPreviewLink('docs/missing-report.pdf', 's1')).toBe(true)

    await waitFor(() => expect(addToast).toHaveBeenCalledWith({
      type: 'error',
      message: expect.stringContaining('missing-report.pdf'),
    }))
  })
})
