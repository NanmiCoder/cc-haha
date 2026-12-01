import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useSettingsStore } from '@/stores/settingsStore'
import { fetchServerImageBlobUrl } from '@/lib/authedImage'
import { openLocalFileWithSystem, reportOpenFailure } from '@/lib/systemFileOpen'
import { AudioPreview } from './AudioPreview'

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

describe('AudioPreview', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    getServerBaseUrl.mockReset().mockReturnValue('http://127.0.0.1:4321')
    vi.mocked(fetchServerImageBlobUrl).mockReset()
    vi.mocked(openLocalFileWithSystem).mockReset().mockResolvedValue(undefined)
    vi.mocked(reportOpenFailure).mockReset()
  })

  it('streams a workspace-relative audio file via /preview-fs with version and media grant', () => {
    const { container } = render(
      <AudioPreview
        sessionId="s1"
        path="outputs/voiceover.wav"
        watchPath="outputs/voiceover.wav"
        absolutePath="/work/outputs/voiceover.wav"
        size={2 * 1024 * 1024}
        version="2000-2097152"
        mediaToken="grant-xyz"
      />,
    )

    const audio = container.querySelector('audio')!
    expect(audio).toHaveAttribute('src', 'http://127.0.0.1:4321/preview-fs/s1/outputs/voiceover.wav?v=2000-2097152&mt=grant-xyz')
    expect(audio).toHaveAttribute('aria-label', 'outputs/voiceover.wav')
    expect(audio).not.toHaveAttribute('autoplay')
    expect(screen.getByRole('status')).toHaveTextContent('Loading audio...')
  })

  it('displays duration and file size once metadata loads', () => {
    const { container } = render(
      <AudioPreview
        sessionId="s1"
        path="outputs/voiceover.mp3"
        size={1536 * 1024}
      />,
    )

    const audio = container.querySelector('audio')!
    Object.defineProperty(audio, 'duration', { configurable: true, value: 75 })
    fireEvent.loadedMetadata(audio)

    expect(screen.queryByText('Loading audio...')).not.toBeInTheDocument()
    expect(screen.getAllByText('MP3 · 01:15 · 1.5 MB').length).toBeGreaterThan(0)
  })

  it('offers retry (invoking onRetry) and Open in system app when playback fails without buffering blobs', () => {
    const onRetry = vi.fn()
    const { container } = render(
      <AudioPreview
        sessionId="s1"
        path="outputs/voiceover.flac"
        absolutePath="/work/outputs/voiceover.flac"
        version="v2"
        onRetry={onRetry}
      />,
    )

    fireEvent.error(container.querySelector('audio')!)

    expect(container.querySelector('audio')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Audio preview is unavailable')

    fireEvent.click(screen.getByRole('button', { name: 'Open in system app' }))
    expect(openLocalFileWithSystem).toHaveBeenCalledWith('/work/outputs/voiceover.flac')

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
    expect(container.querySelector('audio')).toHaveAttribute(
      'src',
      'http://127.0.0.1:4321/preview-fs/s1/outputs/voiceover.flac?v=v2&r=1',
    )
  })

  it('buffers bounded cross-origin HTTPS remote audio into a blob URL and rejects oversized remote audio without buffering', async () => {
    getServerBaseUrl.mockReturnValue('https://remote.example.test')
    vi.mocked(fetchServerImageBlobUrl).mockResolvedValue('blob:remote-audio-1')

    const { container, rerender } = render(
      <AudioPreview
        sessionId="s1"
        path="outputs/voice.mp3"
        size={4 * 1024 * 1024}
        mediaToken="grant-audio"
      />,
    )

    await waitFor(() => {
      expect(container.querySelector('audio')).toHaveAttribute('src', 'blob:remote-audio-1')
    })

    vi.mocked(fetchServerImageBlobUrl).mockClear()
    rerender(
      <AudioPreview
        sessionId="s1"
        path="outputs/huge-master.wav"
        size={80 * 1024 * 1024}
        mediaToken="grant-huge-audio"
      />,
    )

    expect(fetchServerImageBlobUrl).not.toHaveBeenCalled()
    expect(screen.getByRole('status')).toHaveTextContent('Audio preview is unavailable')
  })
})
