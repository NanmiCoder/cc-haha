import { describe, expect, it } from 'vitest'
import { isMcpToolName, MCP_VISUAL_MAX_ITEMS, parseMcpVisualGallery } from './mcpVisualContent'

const MOTIONSITES_DESIGNS = {
  request: '企业 AI 智能化落地服务商官网——暗色 AI 科技高级感，全站重构',
  designs: [
    {
      id: 'ai-automation',
      title: 'Cognitra',
      category: 'Landing Page',
      kind: 'website',
      access: 'premium',
      preview_url: 'https://cdn.example.test/hero%20sections/animated%20(83).webp',
      url: 'https://motionsites.example/?prompt=ai-automation',
      image: 'https://cdn.example.test/hero%20sections/animated%20(83).webp',
      video: null,
    },
    {
      id: 'ai-workflow-agents',
      title: 'Taskforce',
      category: 'SaaS',
      kind: 'website',
      access: 'free',
      preview_url: 'https://img.example.test/taskforce.webp',
      url: 'https://motionsites.example/?prompt=ai-workflow-agents',
      image: 'https://img.example.test/taskforce.webp',
      video: 'https://cdn.example.test/a/naturezoom.mp4',
    },
    {
      id: 'agent-wave',
      title: 'Vesper',
      category: 'AI',
      kind: 'website',
      access: 'free',
      image: 'https://img.example.test/vesper.webp',
      url: 'https://motionsites.example/?prompt=agent-wave',
      video: null,
    },
  ],
}

describe('isMcpToolName', () => {
  it('matches the mcp__server__tool convention and nothing else', () => {
    expect(isMcpToolName('mcp__motionsites__show_designs')).toBe(true)
    expect(isMcpToolName('mcp__linear__create_issue')).toBe(true)
    expect(isMcpToolName('Bash')).toBe(false)
    expect(isMcpToolName('ImageGen')).toBe(false)
    expect(isMcpToolName('')).toBe(false)
  })
})

describe('parseMcpVisualGallery · the motionsites show_designs shape', () => {
  it('reads designs out of the JSON string a tool_result carries', () => {
    const gallery = parseMcpVisualGallery(JSON.stringify(MOTIONSITES_DESIGNS))
    expect(gallery).not.toBeNull()
    expect(gallery!.items).toHaveLength(3)

    const [cognitra, taskforce, vesper] = gallery!.items
    expect(cognitra!.title).toBe('Cognitra')
    expect(cognitra!.subtitle).toBe('Landing Page')
    expect(cognitra!.badge).toBe('premium')
    expect(cognitra!.imageUrl).toBe('https://cdn.example.test/hero%20sections/animated%20(83).webp')
    expect(cognitra!.videoUrl).toBeUndefined()
    expect(cognitra!.linkUrl).toBe('https://motionsites.example/?prompt=ai-automation')

    expect(taskforce!.videoUrl).toBe('https://cdn.example.test/a/naturezoom.mp4')
    expect(vesper!.badge).toBe('free')
  })

  it('accepts the array-of-blocks and { content } wrappers the sibling extractors tolerate', () => {
    const json = JSON.stringify(MOTIONSITES_DESIGNS)
    const asBlocks = [{ type: 'text', text: json }]
    expect(parseMcpVisualGallery(asBlocks)?.items).toHaveLength(3)
    expect(parseMcpVisualGallery({ content: asBlocks })?.items).toHaveLength(3)
    expect(parseMcpVisualGallery({ content: json })?.items).toHaveLength(3)
  })

  it('reads a root-level array and a nested array the same way', () => {
    const designs = MOTIONSITES_DESIGNS.designs
    expect(parseMcpVisualGallery(JSON.stringify(designs))?.items).toHaveLength(3)
    expect(parseMcpVisualGallery(JSON.stringify({ data: { items: designs } }))?.items).toHaveLength(3)
  })

  it('keeps payload order and numbers the card keys', () => {
    const gallery = parseMcpVisualGallery(JSON.stringify(MOTIONSITES_DESIGNS))!
    expect(gallery.items.map((item) => item.title)).toEqual(['Cognitra', 'Taskforce', 'Vesper'])
    expect(gallery.items[0]!.key).toBe('item-0')
    expect(gallery.items[2]!.key).toBe('item-2')
  })
})

describe('parseMcpVisualGallery · refusing what it cannot show safely', () => {
  it('leaves plain text, prose around JSON, and non-gallery JSON alone', () => {
    expect(parseMcpVisualGallery('11 lines of plain text')).toBeNull()
    expect(parseMcpVisualGallery('Here are the designs: {"designs":[]}')).toBeNull()
    expect(parseMcpVisualGallery(JSON.stringify({ result: 'ok' }))).toBeNull()
    expect(parseMcpVisualGallery(JSON.stringify({ designs: [] }))).toBeNull()
    expect(parseMcpVisualGallery(42)).toBeNull()
    expect(parseMcpVisualGallery(null)).toBeNull()
  })

  it('refuses non-http(s) URL schemes, data URLs, and values that are not URLs', () => {
    const gallery = parseMcpVisualGallery(JSON.stringify({
      designs: [
        { title: 'script', image: 'javascript:alert(1)' },
        { title: 'data', image: 'data:image/png;base64,AAAA' },
        { title: 'file', image: 'file:///etc/passwd' },
        { title: 'path', image: '/workspace/hero.png' },
        { title: 'real', image: 'https://cdn.example.test/real.webp' },
      ],
    }))
    expect(gallery?.items.map((item) => item.title)).toEqual(['real'])
  })

  it('takes a bare url field only when the URL itself names a picture', () => {
    const gallery = parseMcpVisualGallery(JSON.stringify({
      designs: [
        { title: 'picture', url: 'https://cdn.example.test/cover.png' },
        { title: 'page', url: 'https://example.test/design' },
      ],
    }))
    expect(gallery?.items).toHaveLength(1)
    expect(gallery?.items[0]!.imageUrl).toBe('https://cdn.example.test/cover.png')
    // The image is its own destination; no separate link chip.
    expect(gallery?.items[0]!.linkUrl).toBeUndefined()
  })

  it('caps the gallery and drops duplicate items', () => {
    const many = Array.from({ length: MCP_VISUAL_MAX_ITEMS + 5 }, (_, index) => ({
      title: `Design ${index + 1}`,
      image: `https://cdn.example.test/${index}.webp`,
    }))
    expect(parseMcpVisualGallery(JSON.stringify({ designs: many }))?.items).toHaveLength(MCP_VISUAL_MAX_ITEMS)

    const duplicated = [
      { title: 'Same', image: 'https://cdn.example.test/a.webp' },
      { title: 'Same', image: 'https://cdn.example.test/a.webp' },
      { title: 'Other', image: 'https://cdn.example.test/b.webp' },
    ]
    expect(parseMcpVisualGallery(JSON.stringify({ designs: duplicated }))?.items.map((item) => item.title))
      .toEqual(['Same', 'Other'])
  })

  it('keeps hostile JSON from throwing the caller out', () => {
    expect(parseMcpVisualGallery('{"designs": [{')).toBeNull()
    expect(parseMcpVisualGallery('{"designs": 9}')).toBeNull()
    expect(parseMcpVisualGallery('{"designs": "nine"}')).toBeNull()
    expect(parseMcpVisualGallery('null')).toBeNull()
  })
})
