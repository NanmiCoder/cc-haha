import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OPEN_TARGET_PREFERENCES_STORAGE_KEY, readOpenTargetPreferences } from '@/lib/openTargetPreferences'
import { useOpenTargetStore } from '@/stores/openTargetStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useWorkspaceContentStore } from '@/stores/workspaceContentStore'
import { browserHost } from '@/lib/desktopHost/browserHost'
import { workspaceOpen } from '@/lib/workspace/openTarget'
import { AssistantOutputTargetCard } from '@/components/chat/AssistantOutputTargetCard'
import { GeneralSettings } from './GeneralSettings'

describe('General settings file link default open mode', () => {
  const openPath = vi.fn().mockResolvedValue(undefined)
  const showItemInFolder = vi.fn().mockResolvedValue(undefined)
  let previousDesktopHost: typeof window.desktopHost

  beforeEach(() => {
    window.localStorage.clear()
    delete document.documentElement.dataset.touchH5
    previousDesktopHost = window.desktopHost
    window.desktopHost = {
      ...browserHost,
      shell: {
        ...browserHost.shell,
        openPath,
        showItemInFolder,
      },
    }
    openPath.mockClear()
    showItemInFolder.mockClear()
    useSettingsStore.setState({
      locale: 'zh',
      fetchOutputStyles: async () => {},
      fetchAppMode: async () => {},
    })
    useOpenTargetStore.setState({
      targets: [],
      editorTargetId: null,
      fileLinkOpenMode: 'workspace',
      ensureTargets: async () => {},
    })
    useWorkspaceContentStore.setState({
      statusBySession: {
        s1: { state: 'ok', workDir: '/work', repoName: 'work', branch: 'main', isGitRepo: false, changedFiles: [] },
      },
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    delete document.documentElement.dataset.touchH5
    if (previousDesktopHost === undefined) Reflect.deleteProperty(window, 'desktopHost')
    else window.desktopHost = previousDesktopHost
    useSettingsStore.setState(useSettingsStore.getInitialState(), true)
    useOpenTargetStore.setState(useOpenTargetStore.getInitialState(), true)
    useWorkspaceContentStore.setState(useWorkspaceContentStore.getInitialState(), true)
  })

  it('renders even when no editors are detected, defaults to workspace preview, and persists changes', () => {
    useOpenTargetStore.setState({ editorTargetId: 'vscode' })
    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '语言与工作流' }))

    const trigger = screen.getByRole('button', { name: '文件链接默认打开方式' })
    expect(trigger).toHaveTextContent('应用内工作台预览')

    // Switch to system default app
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: /系统默认应用/ }))
    expect(trigger).toHaveTextContent('系统默认应用')
    expect(useOpenTargetStore.getState().fileLinkOpenMode).toBe('system')
    expect(readOpenTargetPreferences()).toEqual({
      version: 1,
      editorTargetId: 'vscode',
      fileLinkOpenMode: 'system',
    })

    // Switch to reveal in file manager
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: /在文件管理器中显示/ }))
    expect(trigger).toHaveTextContent('在文件管理器中显示')
    expect(useOpenTargetStore.getState().fileLinkOpenMode).toBe('fileManager')
    expect(JSON.parse(window.localStorage.getItem(OPEN_TARGET_PREFERENCES_STORAGE_KEY)!)).toEqual({
      version: 1,
      editorTargetId: 'vscode',
      fileLinkOpenMode: 'fileManager',
    })
  })

  it('is hidden on touch H5 layouts', () => {
    document.documentElement.dataset.touchH5 = '1'
    render(<GeneralSettings />)
    fireEvent.click(screen.getByRole('tab', { name: '语言与工作流' }))

    expect(screen.queryByRole('button', { name: '文件链接默认打开方式' })).not.toBeInTheDocument()
  })

  it('routes left-clicks on chat file cards according to the selected setting', async () => {
    const workspaceFileSpy = vi.spyOn(workspaceOpen, 'file').mockReturnValue('tab-1')
    const pdfTarget = {
      id: 'file:out/report.pdf',
      kind: 'file' as const,
      title: 'report.pdf',
      subtitle: 'out/report.pdf',
      href: 'out/report.pdf',
      normalizedPath: 'out/report.pdf',
      confidence: 'high' as const,
      source: 'changed-file' as const,
    }

    render(
      <>
        <GeneralSettings />
        <AssistantOutputTargetCard target={pdfTarget} sessionId="s1" workDir="/work" />
      </>,
    )

    fireEvent.click(screen.getByRole('tab', { name: '语言与工作流' }))
    // Choose system default app in Settings, then left-click the file card.
    const trigger = screen.getByRole('button', { name: '文件链接默认打开方式' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: /系统默认应用/ }))
    fireEvent.click(screen.getByText('report.pdf'))

    await waitFor(() => expect(openPath).toHaveBeenCalledWith('/work/out/report.pdf'))
    expect(workspaceFileSpy).not.toHaveBeenCalled()
    expect(showItemInFolder).not.toHaveBeenCalled()

    // Switch to reveal in file manager, then left-click the file card again.
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('option', { name: /在文件管理器中显示/ }))
    fireEvent.click(screen.getByText('report.pdf'))

    await waitFor(() => expect(showItemInFolder).toHaveBeenCalledWith('/work/out/report.pdf'))
    expect(workspaceFileSpy).not.toHaveBeenCalled()
  })
})
