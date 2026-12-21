import '@testing-library/jest-dom'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useChatStore } from '@/stores/chatStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import type { UIMessage } from '@/types/chat'
import type { GalleryImage } from '@/components/chat/conversationImageGallery'
import { ToolCallBlock } from './ToolCallBlock'
import { ToolCallGroup } from './ToolCallGroup'
import { useWorkspaceContentStore } from '../../stores/workspaceContentStore'

type GalleryImages = GalleryImage[]

// The real lightbox renders; it is wrapped only to record what it was handed.
const lightbox = vi.hoisted(() => ({ images: [] as GalleryImages }))

vi.mock('./ImageGalleryModal', async () => {
  const actual = await vi.importActual<typeof import('./ImageGalleryModal')>('./ImageGalleryModal')
  const { createElement } = await import('react')
  return {
    ImageGalleryModal: (props: ComponentProps<typeof actual.ImageGalleryModal>) => {
      lightbox.images = props.images as GalleryImages
      return createElement(actual.ImageGalleryModal, props)
    },
  }
})

/** Unmistakable in the DOM if it ever leaks: the base64 of a sentence. */
const MARKER = Buffer.from('UNIQUE_IMAGE_PAYLOAD_MARKER').toString('base64')
const IMAGE_BLOCK = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: MARKER } }
const SVG_BLOCK = {
  type: 'image',
  source: { type: 'base64', media_type: 'image/svg+xml', data: Buffer.from('<svg onload="alert(1)"/>').toString('base64') },
}

let counter = 0
let createObjectURL: ReturnType<typeof vi.fn>
let revokeObjectURL: ReturnType<typeof vi.fn>
const savedUrlMembers = {
  create: Object.getOwnPropertyDescriptor(URL, 'createObjectURL'),
  revoke: Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL'),
}

function restoreUrlMember(name: 'createObjectURL' | 'revokeObjectURL', saved: PropertyDescriptor | undefined) {
  if (saved) Object.defineProperty(URL, name, saved)
  else delete (URL as unknown as Record<string, unknown>)[name]
}

beforeEach(() => {
  counter = 0
  lightbox.images = []
  useSettingsStore.setState({ locale: 'en' })
  useTabStore.setState({ activeTabId: 'active-tab', tabs: [{ sessionId: 'active-tab', title: 'Test', type: 'session' as const, status: 'idle' }] })
  useChatStore.setState({ sessions: {} })
  createObjectURL = vi.fn(() => `blob:tool-image-${(counter += 1)}`)
  revokeObjectURL = vi.fn()
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, writable: true, value: createObjectURL })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revokeObjectURL })
})

afterEach(() => {
  cleanup()
  restoreUrlMember('createObjectURL', savedUrlMembers.create)
  restoreUrlMember('revokeObjectURL', savedUrlMembers.revoke)
})

function disclosureOf(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>('[data-chat-disclosure="true"]')!
}

describe('ToolCallBlock · images returned by a tool (#1397)', () => {
  it('shows an image-only shell result as a thumbnail, never as "No output"', () => {
    const { container } = render(
      <ToolCallBlock
        toolName="Bash"
        input={{ command: 'python plot.py', description: 'Plot' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )

    expect(screen.getByRole('button', { name: 'Open image 1 of 1' })).toBeInTheDocument()
    expect(container.textContent).not.toContain('No output')

    fireEvent.click(disclosureOf(container))

    expect(container.textContent).toContain('python plot.py')
    expect(container.textContent).not.toContain('No output')
    // Still exactly one picture: expanding must not add a second copy.
    expect(screen.getAllByRole('img')).toHaveLength(1)
  })

  it('never prints the base64, collapsed or expanded', () => {
    const { container } = render(
      <ToolCallBlock
        toolName="Bash"
        input={{ command: 'python plot.py', description: 'Plot' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )
    expect(container.innerHTML).not.toContain(MARKER)

    fireEvent.click(disclosureOf(container))

    expect(container.innerHTML).not.toContain(MARKER)
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:tool-image-1')
  })

  it('shows the thumbnail while the row is still collapsed', () => {
    const { container } = render(
      <ToolCallBlock
        toolName="Bash"
        input={{ command: 'python plot.py', description: 'Plot' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )

    expect(disclosureOf(container)).toHaveAttribute('aria-expanded', 'false')
    expect(container.querySelector('[data-tool-call-details]')).toBeNull()
    expect(screen.getByRole('button', { name: 'Open image 1 of 1' })).toBeInTheDocument()
  })

  it('keeps the strip outside the disclosure, after the header, in the card chrome', () => {
    const { container } = render(
      <ToolCallBlock
        toolName="mcp__shots__take"
        input={{ url: 'https://example.com' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )

    const card = container.querySelector('[data-tool-call-chrome="card"]')!
    const strip = card.querySelector('[data-tool-result-images]')!
    const header = disclosureOf(container)
    expect(strip).toBeTruthy()
    expect(header.contains(strip)).toBe(false)
    expect(header.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('renders it in the row chrome too, hanging off the row it belongs to', () => {
    const { container } = render(
      <ToolCallBlock
        chrome="row"
        toolName="mcp__shots__take"
        input={{ url: 'https://example.com' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )

    const row = container.querySelector('[data-tool-call-chrome="row"]')!
    const strip = row.querySelector('[data-tool-result-images]')!
    expect(strip).toBeTruthy()
    expect(disclosureOf(container).contains(strip)).toBe(false)
    // The row has no card padding; the strip hangs under the text column, past
    // the 24px icon column and its gap (pl-7), where the expanded details also start.
    expect(strip.className).toMatch(/\bpl-7\b/)
    expect(strip.className).not.toMatch(/\bpx-4\b/)
    expect(screen.getByRole('button', { name: 'Open image 1 of 1' })).toBeInTheDocument()
  })

  it('shows both the text and the picture of a mixed result', () => {
    const { container } = render(
      <ToolCallBlock
        toolName="mcp__shots__take"
        input={{ url: 'https://example.com' }}
        result={{
          content: [{ type: 'text', text: 'Captured example.com' }, IMAGE_BLOCK],
          isError: false,
        }}
      />,
    )

    expect(screen.getByRole('button', { name: 'Open image 1 of 1' })).toBeInTheDocument()
    // One line of output shows in the collapsed header.
    expect(container.textContent).toContain('Captured example.com')

    fireEvent.click(disclosureOf(container))

    expect(container.textContent).toContain('Tool Output')
    expect(container.textContent).toContain('Captured example.com')
    expect(container.innerHTML).not.toContain(MARKER)
    expect(screen.getAllByRole('img')).toHaveLength(1)
  })

  it('still shows a picture that arrives with an error', () => {
    const { container } = render(
      <ToolCallBlock
        toolName="mcp__shots__take"
        input={{ url: 'https://example.com' }}
        result={{ content: [{ type: 'text', text: 'Timed out after 30s' }, IMAGE_BLOCK], isError: true }}
      />,
    )

    expect(container.textContent).toContain('Timed out after 30s')
    expect(screen.getByRole('button', { name: 'Open image 1 of 1' })).toBeInTheDocument()
  })

  it('renders no thumbnail for an image the allowlist refuses, and does not crash', () => {
    const { container } = render(
      <ToolCallBlock
        toolName="mcp__shots__take"
        input={{ url: 'https://example.com' }}
        result={{ content: [SVG_BLOCK], isError: false }}
      />,
    )

    expect(screen.queryByRole('button', { name: /Open image/ })).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(createObjectURL).not.toHaveBeenCalled()
    // It does say something was left out, instead of silently showing nothing.
    expect(screen.getByText('Images not shown: 1')).toBeInTheDocument()
    expect(container.innerHTML).not.toContain('onload')
  })

  it('shows the pictures it can and counts the ones it cannot', () => {
    render(
      <ToolCallBlock
        toolName="mcp__shots__take"
        input={{}}
        result={{ content: [IMAGE_BLOCK, SVG_BLOCK], isError: false }}
      />,
    )

    expect(screen.getAllByRole('img')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Open image 1 of 1' })).toBeInTheDocument()
    expect(screen.getByText('Images not shown: 1')).toBeInTheDocument()
  })

  it('shows nothing for a call that has not returned', () => {
    const { container } = render(
      <ToolCallBlock toolName="Read" input={{ file_path: '/tmp/pic.png' }} isPending />,
    )

    expect(container.querySelector('[data-tool-result-images]')).toBeNull()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it.each([
    ['a plain string', 'const answer = 42'],
    ['text blocks', [{ type: 'text', text: 'line one\nline two' }]],
  ])('leaves %s alone', (_label, content) => {
    const { container } = render(
      <ToolCallBlock toolName="Grep" input={{ pattern: 'answer' }} result={{ content, isError: false }} />,
    )

    expect(container.querySelector('[data-tool-result-images]')).toBeNull()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('does not decode again when the parent rebuilds the result object around the same content', () => {
    // ToolCallGroup builds a fresh { content, isError } on every render.
    const content = [IMAGE_BLOCK]
    const { rerender } = render(
      <ToolCallBlock toolName="mcp__shots__take" input={{}} result={{ content, isError: false }} />,
    )

    rerender(<ToolCallBlock toolName="mcp__shots__take" input={{}} result={{ content, isError: false }} />)

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).not.toHaveBeenCalled()
  })

  it('releases the picture when the row goes away', () => {
    const { unmount } = render(
      <ToolCallBlock toolName="mcp__shots__take" input={{}} result={{ content: [IMAGE_BLOCK], isError: false }} />,
    )

    unmount()

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:tool-image-1')
  })
})

describe('ToolCallBlock · opening a returned image', () => {
  it('opens the lightbox on the clicked picture', () => {
    render(
      <ToolCallBlock toolName="mcp__shots__take" input={{}} result={{ content: [IMAGE_BLOCK, IMAGE_BLOCK], isError: false }} />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open image 2 of 2' }))

    const dialog = screen.getByRole('dialog', { name: 'Image 2 of 2' })
    expect(dialog).toBeInTheDocument()
    expect(dialog.querySelector('img')).toHaveAttribute('src', 'blob:tool-image-2')
    expect(lightbox.images.map((image) => image.src)).toEqual(['blob:tool-image-1', 'blob:tool-image-2'])
  })

  it('offers the original file for a Read of an absolute path', () => {
    render(
      <ToolCallBlock
        toolName="Read"
        input={{ file_path: '/Users/me/project/shots/pic.png' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open image 1 of 1' }))

    expect(lightbox.images).toEqual([
      {
        src: 'blob:tool-image-1', name: 'pic.png', path: '/Users/me/project/shots/pic.png',
        inline: { mediaType: 'image/png', data: MARKER },
      },
    ])
    expect(screen.getByRole('dialog', { name: 'pic.png' })).toBeInTheDocument()
  })

  it('offers no original for a Read of a relative path', () => {
    render(
      <ToolCallBlock
        toolName="Read"
        input={{ file_path: 'shots/pic.png' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open image 1 of 1' }))

    expect(lightbox.images[0]).not.toHaveProperty('path')
  })

  it('offers no original when a tool other than Read merely has a file_path input', () => {
    // A screenshot tool's file_path is where it may have saved to, not a source
    // the returned pixels are a copy of.
    render(
      <ToolCallBlock
        toolName="mcp__shots__take"
        input={{ file_path: '/Users/me/project/shots/pic.png' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open image 1 of 1' }))

    expect(lightbox.images[0]).not.toHaveProperty('path')
  })

  it('offers no original for pictures no file produced', () => {
    render(
      <ToolCallBlock
        toolName="Bash"
        input={{ command: 'python plot.py' }}
        result={{ content: [IMAGE_BLOCK], isError: false }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Open image 1 of 1' }))

    expect(lightbox.images[0]).not.toHaveProperty('path')
  })
})

describe('ToolCallGroup · images returned by a tool', () => {
  const readCall: Extract<UIMessage, { type: 'tool_use' }> = {
    id: 'read-use',
    type: 'tool_use',
    toolName: 'Read',
    toolUseId: 'read-1',
    input: { file_path: '/Users/me/pic.png' },
    timestamp: 1,
  }
  const grepCall: Extract<UIMessage, { type: 'tool_use' }> = {
    id: 'grep-use',
    type: 'tool_use',
    toolName: 'Grep',
    toolUseId: 'grep-1',
    input: { pattern: 'x' },
    timestamp: 2,
  }
  const resultMap = new Map<string, Extract<UIMessage, { type: 'tool_result' }>>([
    ['read-1', { id: 'read-result', type: 'tool_result', toolUseId: 'read-1', content: [IMAGE_BLOCK], isError: false, timestamp: 3 }],
    ['grep-1', { id: 'grep-result', type: 'tool_result', toolUseId: 'grep-1', content: 'none', isError: false, timestamp: 4 }],
  ])

  function renderGroup(toolCalls: Array<Extract<UIMessage, { type: 'tool_use' }>>) {
    return render(
      <ToolCallGroup
        toolCalls={toolCalls}
        resultMap={resultMap}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{}}
      />,
    )
  }

  it('shows the picture of a lone tool call', () => {
    renderGroup([readCall])

    expect(screen.getByRole('button', { name: 'Open image 1 of 1' })).toBeInTheDocument()
  })

  it('shows the picture once a run of several calls is opened', () => {
    renderGroup([readCall, grepCall])

    fireEvent.click(screen.getByTestId('activity-group').querySelector('[data-chat-disclosure="true"]')!)

    expect(screen.getByRole('button', { name: 'Open image 1 of 1' })).toBeInTheDocument()
  })

  it('renders generated image paths inside the subagent result preview modal', () => {
    const artifactPath = '/Users/nanmi/.gemini/antigravity-cli/brain/c35ad68f/shanghai_bund_v3.jpg'
    const agentCall: Extract<UIMessage, { type: 'tool_use' }> = {
      id: 'agent-use',
      type: 'tool_use',
      toolName: 'Agent',
      toolUseId: 'agent-1',
      input: {
        description: 'Silkscreen Poster Generator',
        subagent_type: 'image-generator',
        antigravityToolName: 'invoke_subagent',
      },
      timestamp: 10,
    }
    const agentResults = new Map<string, Extract<UIMessage, { type: 'tool_result' }>>([
      [
        'agent-1',
        {
          id: 'agent-result',
          type: 'tool_result',
          toolUseId: 'agent-1',
          content: 'Created subagent',
          isError: false,
          timestamp: 11,
        },
      ],
    ])
    render(
      <ToolCallGroup
        toolCalls={[agentCall]}
        resultMap={agentResults}
        childToolCallsByParent={new Map()}
        agentTaskNotifications={{
          'agent-1': {
            taskId: 'child-1',
            toolUseId: 'agent-1',
            status: 'completed',
            summary: 'Silkscreen Poster Generator completed',
            result: `Generated poster:\n\n- **Image Path:** \`${artifactPath}\``,
            timestamp: '2026-11-28T16:22:30Z',
          },
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: /dispatched an agent/i }))
    fireEvent.click(screen.getByRole('button', { name: /view result/i }))

    const dialog = screen.getByRole('dialog')
    const img = dialog.querySelector('img')
    expect(img).not.toBeNull()
    expect(img).toHaveAttribute('src', expect.stringContaining(encodeURIComponent(artifactPath)))

    // Opening the lightbox from the result modal and pressing Escape closes
    // only the lightbox, leaving the subagent result modal open.
    fireEvent.click(img!.closest('button')!)
    expect(screen.getAllByRole('dialog')).toHaveLength(2)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Silkscreen Poster Generator' })).toBeInTheDocument()
  })

  it('renders Markdown image embeds and workspace-relative image links inside the subagent result modal', () => {
    useWorkspaceContentStore.setState({
      statusBySession: {
        s1: { state: 'ok', workDir: '/private/tmp', repoName: null, branch: null, isGitRepo: false, changedFiles: [] },
      },
    })
    try {
      const artifactPath = '/Users/nanmi/.gemini/antigravity-cli/brain/c35ad68f/inline_poster.jpg'
      const agentCall: Extract<UIMessage, { type: 'tool_use' }> = {
        id: 'agent-use-2',
        type: 'tool_use',
        toolName: 'Agent',
        toolUseId: 'agent-2',
        input: {
          description: 'Poster Generator',
          subagent_type: 'image-generator',
          antigravityToolName: 'invoke_subagent',
        },
        timestamp: 20,
      }
      const agentResults = new Map<string, Extract<UIMessage, { type: 'tool_result' }>>([
        [
          'agent-2',
          {
            id: 'agent-result-2',
            type: 'tool_result',
            toolUseId: 'agent-2',
            content: 'Created subagent',
            isError: false,
            timestamp: 21,
          },
        ],
      ])
      render(
        <ToolCallGroup
          sessionId="s1"
          toolCalls={[agentCall]}
          resultMap={agentResults}
          childToolCallsByParent={new Map()}
          agentTaskNotifications={{
            'agent-2': {
              taskId: 'child-2',
              toolUseId: 'agent-2',
              status: 'completed',
              summary: 'Poster Generator completed',
              result: `![poster](file://${artifactPath})\n\n[rel.jpg](outputs/rel.jpg)`,
              timestamp: '2026-11-28T16:23:00Z',
            },
          }}
        />,
      )

      fireEvent.click(screen.getByRole('button', { name: /dispatched an agent/i }))
      fireEvent.click(screen.getByRole('button', { name: /view result/i }))

      const dialog = screen.getByRole('dialog')
      const imgs = Array.from(dialog.querySelectorAll('img'))
      expect(imgs).toHaveLength(2)
      expect(imgs[0]).toHaveAttribute('src', expect.stringContaining(`/api/filesystem/file?path=${encodeURIComponent(artifactPath)}`))
      expect(imgs[1]).toHaveAttribute('src', expect.stringContaining('/preview-fs/s1/outputs/rel.jpg'))
    } finally {
      useWorkspaceContentStore.setState({ statusBySession: {} })
    }
  })
})
