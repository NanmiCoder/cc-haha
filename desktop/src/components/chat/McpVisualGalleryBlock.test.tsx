import '@testing-library/jest-dom'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useSettingsStore } from '../../stores/settingsStore'
import { McpVisualGalleryBlock } from './McpVisualGalleryBlock'
import type { McpVisualGallery } from './mcpVisualContent'

const openExternalHttpUrl = vi.fn().mockResolvedValue(undefined)

vi.mock('@/lib/docsLinks', () => ({
  openExternalHttpUrl: (...args: unknown[]) => openExternalHttpUrl(...args),
}))

function galleryWith(items: Record<string, unknown>[]): McpVisualGallery {
  return { items: items.map((item, index) => ({
    key: `item-${index}`,
    title: typeof item.title === 'string' ? item.title : '',
    subtitle: typeof item.subtitle === 'string' ? item.subtitle : undefined,
    badge: typeof item.badge === 'string' ? item.badge : undefined,
    imageUrl: String(item.imageUrl),
    videoUrl: typeof item.videoUrl === 'string' ? item.videoUrl : undefined,
    linkUrl: typeof item.linkUrl === 'string' ? item.linkUrl : undefined,
  })) }
}

const DESIGNS: McpVisualGallery = galleryWith([
  { title: 'Cognitra', subtitle: 'Landing Page', badge: 'premium', imageUrl: 'https://cdn.example.test/a.webp', linkUrl: 'https://motionsites.example/?prompt=ai-automation' },
  { title: 'Taskforce', subtitle: 'SaaS', imageUrl: 'https://cdn.example.test/b.webp', videoUrl: 'https://cdn.example.test/naturezoom.mp4', linkUrl: 'https://motionsites.example/?prompt=ai-workflow-agents' },
  { title: 'Vesper', subtitle: 'AI', imageUrl: 'https://cdn.example.test/c.webp' },
])

describe('McpVisualGalleryBlock', () => {
  beforeEach(() => {
    useSettingsStore.setState({ locale: 'en' })
    openExternalHttpUrl.mockClear()
  })

  it('shows one card per design with its title, subtitle and payload badge', () => {
    render(<McpVisualGalleryBlock gallery={DESIGNS} />)

    expect(screen.getByTestId('mcp-visual-gallery')).toBeInTheDocument()
    expect(screen.getAllByTestId('mcp-visual-card')).toHaveLength(3)
    expect(screen.getByAltText('Cognitra')).toBeInTheDocument()
    expect(screen.getByText('Landing Page')).toBeInTheDocument()
    expect(screen.getByText('premium')).toBeInTheDocument()
    expect(screen.getByText('3 images')).toBeInTheDocument()
  })

  it('opens the lightbox from a picture card', () => {
    render(<McpVisualGalleryBlock gallery={DESIGNS} />)

    fireEvent.click(screen.getByAltText('Cognitra').closest('button')!)
    expect(screen.getByText('1 / 3')).toBeInTheDocument()
  })

  it('plays a video card inline on click instead of opening the lightbox', () => {
    render(<McpVisualGalleryBlock gallery={DESIGNS} />)

    fireEvent.click(screen.getByAltText('Taskforce').closest('button')!)
    const video = screen.getByTestId('mcp-visual-video')
    expect(video).toHaveAttribute('src', 'https://cdn.example.test/naturezoom.mp4')
    expect(screen.queryByText('1 / 3')).toBeNull()
  })

  it("hands a card's page link to the external opener, not the transcript", () => {
    render(<McpVisualGalleryBlock gallery={DESIGNS} />)

    fireEvent.click(screen.getAllByRole('button', { name: 'Open page' })[0]!)
    expect(openExternalHttpUrl).toHaveBeenCalledWith('https://motionsites.example/?prompt=ai-automation')
  })

  it('falls back to a quiet tile when a remote picture fails to load', async () => {
    render(<McpVisualGalleryBlock gallery={DESIGNS} />)

    fireEvent.error(screen.getByAltText('Vesper'))
    await waitFor(() => expect(screen.getByTestId('mcp-visual-image-failed')).toBeInTheDocument())
    expect(screen.getByText('Unable to load image')).toBeInTheDocument()
  })

  it('keeps a video card playable when only its poster fails to load', async () => {
    render(<McpVisualGalleryBlock gallery={DESIGNS} />)

    fireEvent.error(screen.getByAltText('Taskforce'))
    await waitFor(() => expect(screen.getByText('Unable to load image')).toBeInTheDocument())

    fireEvent.click(screen.getByText('Unable to load image').closest('button')!)
    expect(screen.getByTestId('mcp-visual-video')).toHaveAttribute('src', 'https://cdn.example.test/naturezoom.mp4')
  })

  it('names an untitled item in the interface language instead of showing a blank label', () => {
    useSettingsStore.setState({ locale: 'zh' })
    render(<McpVisualGalleryBlock gallery={galleryWith([{ imageUrl: 'https://cdn.example.test/x.webp' }])} />)

    expect(screen.getByAltText('未命名')).toBeInTheDocument()
    expect(screen.getByText('1 张图片')).toBeInTheDocument()
  })
})
