import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAT_ANNOTATION_HIGHLIGHT,
  clearAnnotationHighlights,
  paintAnnotationHighlights,
  resolveAnnotationRanges,
} from './chatAnnotationHighlights'
import type { WorkspaceChatReference } from '../../stores/workspaceChatContextStore'

function makeReference(overrides: Partial<WorkspaceChatReference> = {}): WorkspaceChatReference {
  return {
    id: 'ref-1',
    kind: 'chat-selection',
    path: 'chat://assistant/message-1',
    name: 'Assistant message',
    quote: 'target text',
    note: 'fix this',
    messageId: 'message-1',
    ...overrides,
  }
}

function renderRoot(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  document.body.appendChild(root)
  return root
}

function textRange(node: Node, start: number, end: number): Range {
  const range = document.createRange()
  range.setStart(node, start)
  range.setEnd(node, end)
  return range
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('resolveAnnotationRanges', () => {
  it('resolves a quote contained in one text node', () => {
    const root = renderRoot('<div data-chat-message-id="message-1">The target text appears here.</div>')

    const ranges = resolveAnnotationRanges(root, [makeReference()])

    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.toString()).toBe('target text')
  })

  it('collects every occurrence of a quote inside one message', () => {
    const root = renderRoot('<div data-chat-message-id="message-1">alpha beta alpha beta alpha</div>')

    const ranges = resolveAnnotationRanges(root, [
      makeReference({ quote: 'alpha beta' }),
    ])

    expect(ranges.map((range) => range.toString())).toEqual(['alpha beta', 'alpha beta'])
  })

  it('resolves a quote spanning multiple inline text nodes', () => {
    const root = renderRoot(
      '<div data-chat-message-id="message-1"><p>Start <strong>bold move</strong> end</p></div>',
    )

    const ranges = resolveAnnotationRanges(root, [
      makeReference({ quote: 'Start bold move end' }),
    ])

    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.toString()).toBe('Start bold move end')
    expect(ranges[0]!.startContainer).not.toBe(ranges[0]!.endContainer)
  })

  it('matches across whitespace and newline differences', () => {
    const root = renderRoot(
      '<div data-chat-message-id="message-1"><p>Alpha\n      beta\n    gamma</p></div>',
    )

    const ranges = resolveAnnotationRanges(root, [
      makeReference({ quote: 'Alpha beta gamma' }),
    ])

    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.toString()).toContain('Alpha')
  })

  it('falls back to parsing the message id out of chat paths', () => {
    const root = renderRoot('<div data-chat-message-id="user-9">A user authored line.</div>')

    const ranges = resolveAnnotationRanges(root, [
      makeReference({
        messageId: undefined,
        path: 'chat://user/user-9',
        quote: 'user authored',
      }),
    ])

    expect(ranges).toHaveLength(1)
    expect(ranges[0]!.toString()).toBe('user authored')
  })

  it('returns nothing when the message or quote is missing', () => {
    const root = renderRoot('<div data-chat-message-id="message-1">Some text.</div>')

    expect(resolveAnnotationRanges(root, [makeReference({ messageId: 'missing', path: 'chat://assistant/missing' })])).toEqual([])
    expect(resolveAnnotationRanges(root, [makeReference({ quote: undefined })])).toEqual([])
    expect(resolveAnnotationRanges(root, [makeReference({ quote: 'not in this message' })])).toEqual([])
  })

  it('excludes references without a note, including whitespace-only notes', () => {
    const root = renderRoot('<div data-chat-message-id="message-1">The target text appears here.</div>')

    expect(resolveAnnotationRanges(root, [makeReference({ note: undefined })])).toEqual([])
    expect(resolveAnnotationRanges(root, [makeReference({ note: '   ' })])).toEqual([])
  })

  it('dedupes identical references so the same range is registered once', () => {
    const root = renderRoot('<div data-chat-message-id="message-1">The target text appears here.</div>')
    const reference = makeReference()

    const ranges = resolveAnnotationRanges(root, [reference, { ...reference, id: 'ref-2' }])

    expect(ranges).toHaveLength(1)
  })
})

describe('paintAnnotationHighlights', () => {
  function makeHighlightMock() {
    const highlights = new Map<string, { ranges: Range[]; priority?: number }>()
    class TestHighlight {
      ranges: Range[] = []
      priority?: number

      add(range: Range) {
        this.ranges.push(range)
      }
    }
    vi.stubGlobal('CSS', { highlights })
    vi.stubGlobal('Highlight', TestHighlight)
    return highlights
  }

  it('does nothing when the CSS Custom Highlight API is unavailable', () => {
    vi.stubGlobal('CSS', {})
    vi.stubGlobal('Highlight', undefined)
    const root = renderRoot('<div data-chat-message-id="message-1">target text</div>')
    const range = textRange(root.firstChild!.firstChild!, 0, 6)

    expect(() => paintAnnotationHighlights([range])).not.toThrow()
    expect(() => paintAnnotationHighlights([])).not.toThrow()
    expect(() => clearAnnotationHighlights()).not.toThrow()
  })

  it('sets only its own highlight key and clears only that key', () => {
    const highlights = makeHighlightMock()
    const findHighlight = { ranges: [] as Range[] }
    highlights.set('cc-find-results', findHighlight)
    const root = renderRoot('<div data-chat-message-id="message-1">target text</div>')
    const range = textRange(root.firstChild!.firstChild!, 0, 6)

    paintAnnotationHighlights([range])

    expect(highlights.get(CHAT_ANNOTATION_HIGHLIGHT)?.ranges).toEqual([range])

    clearAnnotationHighlights()

    expect(highlights.has(CHAT_ANNOTATION_HIGHLIGHT)).toBe(false)
    expect(highlights.get('cc-find-results')).toBe(findHighlight)
  })

  it('deletes the highlight entry when painted with an empty range list', () => {
    const highlights = makeHighlightMock()
    const root = renderRoot('<div data-chat-message-id="message-1">target text</div>')
    paintAnnotationHighlights([textRange(root.firstChild!.firstChild!, 0, 6)])
    expect(highlights.has(CHAT_ANNOTATION_HIGHLIGHT)).toBe(true)

    paintAnnotationHighlights([])

    expect(highlights.has(CHAT_ANNOTATION_HIGHLIGHT)).toBe(false)
  })
})
