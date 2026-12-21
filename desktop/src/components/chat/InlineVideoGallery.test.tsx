import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/desktopRuntime', () => ({
  getServerBaseUrl: () => 'http://127.0.0.1:4321',
}))

import { sessionsApi } from '@/api/sessions'
import { resetWorkspaceFileStatsForTests } from '@/lib/workspaceFileStats'
const statWorkspaceFiles = vi.spyOn(sessionsApi, 'statWorkspaceFiles')

beforeEach(() => {
  openPreviewLink.mockClear()
  statWorkspaceFiles.mockImplementation(async (_sessionId, paths) => ({
    files: paths.map((path) => ({ path, state: 'file' as const })),
  }))
})

afterEach(() => {
  resetWorkspaceFileStatsForTests()
  statWorkspaceFiles.mockReset()
})

const openPreviewLink = vi.hoisted(() => vi.fn(() => true))
vi.mock('../../lib/openPreviewLink', () => ({ openPreviewLink }))
vi.mock('../../i18n', () => ({ useTranslation: () => (key: string) => key }))

import { InlineVideoGallery } from './InlineVideoGallery'

describe('InlineVideoGallery', () => {
  it('renders a clickable video card (not an inline <video>) that opens in the workspace preview', async () => {
    const { container } = render(
      <InlineVideoGallery text={'render saved to outputs/demo.mp4'} sessionId="s1" workDir="/w" />,
    )

    expect(await screen.findByText('demo.mp4')).toBeVisible()
    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByText('openWith.fileType.video')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'assistantOutputs.openAria' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: 'outputs/demo.mp4' }, 's1')
    expect(screen.getByRole('button', { name: 'openWith.title' })).toBeVisible()
  })

  it('treats an empty changedFiles as no evidence for relative mentions', async () => {
    render(
      <InlineVideoGallery
        text={'render saved to outputs/demo.mp4'}
        sessionId="s1"
        workDir="/w"
        changedFiles={[]}
      />,
    )

    expect(await screen.findByText('demo.mp4')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'assistantOutputs.openAria' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: 'outputs/demo.mp4' }, 's1')
  })

  it('keeps an outside-workspace changed video clickable via its absolute path', async () => {
    statWorkspaceFiles.mockResolvedValue({
      files: [{ path: '/outside/demo.mp4', state: 'unavailable' }],
    })
    render(
      <InlineVideoGallery
        text={'render saved to demo.mp4'}
        sessionId="s1"
        workDir="/w"
        changedFiles={['/outside/demo.mp4']}
      />,
    )

    expect(await screen.findByText('demo.mp4')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'assistantOutputs.openAria' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: '/outside/demo.mp4' }, 's1')
  })

  it.each([
    ['/outside/direct.mp4', '/outside/direct.mp4'],
    ['D:\\outside\\direct.mp4', 'D:/outside/direct.mp4'],
  ])('renders a directly mentioned changed video at %s', async (filePath, expectedPath) => {
    statWorkspaceFiles.mockResolvedValue({
      files: [{ path: expectedPath, state: 'unavailable' }],
    })
    render(
      <InlineVideoGallery
        text={`render saved to ${filePath}`}
        sessionId="s1"
        workDir="/w"
        changedFiles={[filePath]}
      />,
    )

    expect(await screen.findByText('direct.mp4')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'assistantOutputs.openAria' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: expectedPath }, 's1')
  })

  it('renders an absolute workspace video link only once', async () => {
    render(
      <InlineVideoGallery
        text={'[clip](/w/out/demo.mp4)'}
        sessionId="s1"
        workDir="/w"
        changedFiles={['/w/out/demo.mp4']}
      />,
    )

    expect(await screen.findAllByRole('button', { name: 'assistantOutputs.openAria' })).toHaveLength(1)
  })

  it.each([undefined, []])('renders an external shell video without checkpoint evidence (%j)', async (changedFiles) => {
    statWorkspaceFiles.mockResolvedValue({
      files: [{ path: '/outside/render.mp4', state: 'unavailable' }],
    })
    render(
      <InlineVideoGallery text={'Saved to `/outside/render.mp4`'} sessionId="s1" workDir="/w" changedFiles={changedFiles} />,
    )

    expect(await screen.findByText('render.mp4')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'assistantOutputs.openAria' }))
    expect(openPreviewLink).toHaveBeenCalledWith({ path: '/outside/render.mp4' }, 's1')
  })

  it('hides a video once the workspace confirms the file is missing', async () => {
    statWorkspaceFiles.mockResolvedValue({ files: [{ path: 'outputs/gone.mp4', state: 'missing' }] })
    render(<InlineVideoGallery text="已生成 `outputs/gone.mp4`" sessionId="s1" workDir="/w" />)

    await waitFor(() => expect(statWorkspaceFiles).toHaveBeenCalledWith('s1', ['outputs/gone.mp4']))
    expect(screen.queryByRole('button', { name: 'assistantOutputs.openAria' })).toBeNull()
  })

  it('renders nothing when sessionId is absent', () => {
    const { container } = render(<InlineVideoGallery text={'clip at outputs/demo.mp4'} />)
    expect(container.firstChild).toBeNull()
  })

  it('renders nothing when there are no video paths', () => {
    const { container } = render(
      <InlineVideoGallery text={'just some text and an image outputs/a.png'} sessionId="s1" workDir="/w" />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('deduplicates a repeated video path', async () => {
    render(
      <InlineVideoGallery
        text={'see outputs/demo.mp4 and again outputs/demo.mp4'}
        sessionId="s1"
        workDir="/w"
      />,
    )
    expect(await screen.findAllByRole('button', { name: 'assistantOutputs.openAria' })).toHaveLength(1)
  })
})
