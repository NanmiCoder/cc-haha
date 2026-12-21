import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { fetchServerImageBlobUrl } from '@/lib/authedImage'
import { openLocalFileWithSystem, reportOpenFailure } from '@/lib/systemFileOpen'
import { VideoPreview } from './VideoPreview'

const getServerBaseUrl = vi.hoisted(() => vi.fn(() => 'http://127.0.0.1:4321'))

vi.mock('@/lib/desktopRuntime', () => ({
  getServerBaseUrl,
}))

vi.mock('@/lib/authedImage', () => ({
  fetchServerImageBlobUrl: vi.fn(),
}))

vi.mock('@/lib/systemFileOpen', () => ({
  openLocalFileWithSystem: vi.fn(),
  reportOpenFailure: vi.fn(),
}))

function stubVideoMetadata(video: HTMLVideoElement, props: { duration: number; videoWidth: number; videoHeight: number }) {
  Object.defineProperty(video, 'duration', { configurable: true, value: props.duration })
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: props.videoWidth })
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: props.videoHeight })
}

describe('VideoPreview', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    getServerBaseUrl.mockReset().mockReturnValue('http://127.0.0.1:4321')
    vi.mocked(fetchServerImageBlobUrl).mockReset()
    vi.mocked(openLocalFileWithSystem).mockReset().mockResolvedValue(undefined)
    vi.mocked(reportOpenFailure).mockReset()
  })

  it('streams a workspace-relative video via /preview-fs with version and media grant, and never autoplays', () => {
    const { container } = render(
      <VideoPreview
        sessionId="s1"
        path="outputs/demo.mp4"
        watchPath="outputs/demo.mp4"
        absolutePath="/work/outputs/demo.mp4"
        size={10 * 1024 * 1024}
        version="1000-10485760"
        mediaToken="grant-abc"
      />,
    )

    const video = container.querySelector('video')!
    expect(video).toHaveAttribute('src', 'http://127.0.0.1:4321/preview-fs/s1/outputs/demo.mp4?v=1000-10485760&mt=grant-abc')
    expect(video).toHaveAttribute('aria-label', 'outputs/demo.mp4')
    expect(video).toHaveAttribute('preload', 'metadata')
    expect(video).not.toHaveAttribute('autoplay')
    expect(screen.getByRole('status')).toHaveTextContent('Loading video...')
  })

  it.each([
    ['/outside/clip.mov', 'http://127.0.0.1:4321/local-file/outside/clip.mov'],
    ['~/Videos/clip.mov', 'http://127.0.0.1:4321/local-file/~/Videos/clip.mov'],
  ])('streams rooted path %s via /local-file', (watchPath, expectedSrc) => {
    const { container } = render(
      <VideoPreview
        sessionId="s1"
        path={watchPath}
        watchPath={watchPath}
        absolutePath={watchPath}
      />,
    )

    expect(container.querySelector('video')).toHaveAttribute('src', expectedSrc)
  })

  it('displays dimensions, duration, and size once metadata loads', () => {
    const { container } = render(
      <VideoPreview
        sessionId="s1"
        path="outputs/demo.mp4"
        size={5 * 1024 * 1024}
      />,
    )

    const video = container.querySelector('video')!
    stubVideoMetadata(video, { duration: 135, videoWidth: 3840, videoHeight: 2160 })
    fireEvent.loadedMetadata(video)

    expect(screen.queryByText('Loading video...')).not.toBeInTheDocument()
    expect(screen.getByText('MP4 · 3840×2160 · 02:15 · 5.0 MB')).toBeInTheDocument()
  })

  it('warns when metadata loads with 0x0 visual dimensions (unsupported video codec)', () => {
    const { container } = render(
      <VideoPreview
        sessionId="s1"
        path="outputs/hevc.mp4"
        absolutePath="/work/outputs/hevc.mp4"
      />,
    )

    const video = container.querySelector('video')!
    stubVideoMetadata(video, { duration: 42, videoWidth: 0, videoHeight: 0 })
    fireEvent.loadedMetadata(video)

    const banner = screen.getByRole('status')
    expect(banner).toHaveTextContent(
      'The video track codec is not supported by the built-in player. Open it with a system app to watch.',
    )
    fireEvent.click(within(banner).getByRole('button', { name: 'Open in system app' }))
    expect(openLocalFileWithSystem).toHaveBeenCalledWith('/work/outputs/hevc.mp4')
  })

  it('offers retry (invoking onRetry) and Open in system app when playback fails', () => {
    const onRetry = vi.fn()
    const { container } = render(
      <VideoPreview
        sessionId="s1"
        path="outputs/demo.mp4"
        absolutePath="/work/outputs/demo.mp4"
        version="v1"
        onRetry={onRetry}
      />,
    )

    fireEvent.error(container.querySelector('video')!)

    expect(container.querySelector('video')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Video preview is unavailable')

    fireEvent.click(screen.getByRole('button', { name: 'Open in system app' }))
    expect(openLocalFileWithSystem).toHaveBeenCalledWith('/work/outputs/demo.mp4')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(container.querySelector('video')).toHaveAttribute(
      'src',
      'http://127.0.0.1:4321/preview-fs/s1/outputs/demo.mp4?v=v1&r=1',
    )
  })

  it('buffers bounded cross-origin HTTPS remote videos into a blob URL to satisfy Electron media-src CSP', async () => {
    getServerBaseUrl.mockReturnValue('https://remote.example.test')
    vi.mocked(fetchServerImageBlobUrl).mockResolvedValue('blob:remote-video-1')
    const originalRevoke = URL.revokeObjectURL
    const revokeSpy = vi.fn()
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeSpy })
    try {
      const { container, unmount } = render(
        <VideoPreview
          sessionId="s1"
          path="outputs/demo.mp4"
          size={10 * 1024 * 1024}
          mediaToken="grant-remote"
        />,
      )

      await waitFor(() => {
        expect(container.querySelector('video')).toHaveAttribute('src', 'blob:remote-video-1')
      })
      expect(fetchServerImageBlobUrl).toHaveBeenCalledWith(
        'https://remote.example.test/preview-fs/s1/outputs/demo.mp4?mt=grant-remote',
        false,
      )

      unmount()
      expect(revokeSpy).toHaveBeenCalledWith('blob:remote-video-1')
    } finally {
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: originalRevoke })
    }
  })

  it('refuses to buffer oversized cross-origin HTTPS remote videos into memory', () => {
    getServerBaseUrl.mockReturnValue('https://remote.example.test')

    render(
      <VideoPreview
        sessionId="s1"
        path="outputs/huge-4k.mp4"
        size={60 * 1024 * 1024}
        mediaToken="grant-huge"
      />,
    )

    expect(fetchServerImageBlobUrl).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Video preview is unavailable')
  })
})
