import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAT_ANNOTATION_DRAFT_HIGHLIGHT,
  CHAT_ANNOTATION_HIGHLIGHT,
  clearAnnotationDraftHighlight,
  clearAnnotationHighlights,
  paintAnnotationDraftHighlight,
  paintAnnotationHighlights,
  removeAnnotationHighlightOwner,
  resolveAnnotationRanges,
  setAnnotationHighlightRanges,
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
  removeAnnotationHighlightOwner('owner-a')
  removeAnnotationHighlightOwner('owner-b')
  clearAnnotationDraftHighlight()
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

  it('resolves a quote spanning sibling block elements', () => {
    const root = renderRoot(
      '<div data-chat-message-id="message-1"><p>alpha</p><p>beta</p></div>',
    )

    const ranges = resolveAnnotationRanges(root, [
      makeReference({ quote: 'alpha\nbeta' }),
    ])

    expect(ranges).toHaveLength(1)
    // Range.toString() concatenates text nodes only; the cross-node span is
    // the point (the synthetic newline lives in the intermediate text model).
    expect(ranges[0]!.toString()).toBe('alphabeta')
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
    expect(() => setAnnotationHighlightRanges('owner-a', [range])).not.toThrow()
    expect(() => removeAnnotationHighlightOwner('owner-a')).not.toThrow()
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

describe('annotation draft highlight', () => {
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

  it('marks the open quote under its own key and clears only that key', () => {
    const highlights = makeHighlightMock()
    const findHighlight = { ranges: [] as Range[] }
    highlights.set('cc-find-results', findHighlight)
    const root = renderRoot('<div data-chat-message-id="message-1">The target text appears here.</div>')

    paintAnnotationDraftHighlight(root, 'message-1', 'target text')

    expect(highlights.get(CHAT_ANNOTATION_DRAFT_HIGHLIGHT)?.ranges.map((range) => range.toString()))
      .toEqual(['target text'])
    expect(highlights.has(CHAT_ANNOTATION_HIGHLIGHT)).toBe(false)
    expect(highlights.get('cc-find-results')).toBe(findHighlight)

    clearAnnotationDraftHighlight()

    expect(highlights.has(CHAT_ANNOTATION_DRAFT_HIGHLIGHT)).toBe(false)
    expect(highlights.get('cc-find-results')).toBe(findHighlight)
  })

  it('paints nothing when the message is not mounted', () => {
    const highlights = makeHighlightMock()

    paintAnnotationDraftHighlight(document, 'missing-message', 'target text')

    expect(highlights.has(CHAT_ANNOTATION_DRAFT_HIGHLIGHT)).toBe(false)
  })

  it('does nothing when the CSS Custom Highlight API is unavailable', () => {
    vi.stubGlobal('CSS', {})
    vi.stubGlobal('Highlight', undefined)

    expect(() => paintAnnotationDraftHighlight(document, 'message-1', 'target text')).not.toThrow()
    expect(() => clearAnnotationDraftHighlight()).not.toThrow()
  })
})

describe('annotation highlight owner registry', () => {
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

  function twoNodeRanges() {
    const root = renderRoot('<div><span>alpha</span><span>beta</span></div>')
    const spans = root.querySelectorAll('span')
    return [
      textRange(spans[0]!.firstChild!, 0, 5),
      textRange(spans[1]!.firstChild!, 0, 4),
    ] as const
  }

  it('merges ranges from multiple owners into the shared key', () => {
    const highlights = makeHighlightMock()
    const [rangeA, rangeB] = twoNodeRanges()

    setAnnotationHighlightRanges('owner-a', [rangeA])
    setAnnotationHighlightRanges('owner-b', [rangeB])

    expect(highlights.get(CHAT_ANNOTATION_HIGHLIGHT)?.ranges).toEqual([rangeA, rangeB])
  })

  it('keeps the other owner when one owner is removed', () => {
    const highlights = makeHighlightMock()
    const [rangeA, rangeB] = twoNodeRanges()

    setAnnotationHighlightRanges('owner-a', [rangeA])
    setAnnotationHighlightRanges('owner-b', [rangeB])
    removeAnnotationHighlightOwner('owner-a')

    expect(highlights.get(CHAT_ANNOTATION_HIGHLIGHT)?.ranges).toEqual([rangeB])
  })

  it('deletes the shared key once the last owner is removed', () => {
    const highlights = makeHighlightMock()
    const [rangeA, rangeB] = twoNodeRanges()

    setAnnotationHighlightRanges('owner-a', [rangeA])
    setAnnotationHighlightRanges('owner-b', [rangeB])
    removeAnnotationHighlightOwner('owner-a')
    removeAnnotationHighlightOwner('owner-b')

    expect(highlights.has(CHAT_ANNOTATION_HIGHLIGHT)).toBe(false)
  })

  it('clears an owner by replacing it with an empty range list', () => {
    const highlights = makeHighlightMock()
    const [rangeA] = twoNodeRanges()

    setAnnotationHighlightRanges('owner-a', [rangeA])
    expect(highlights.has(CHAT_ANNOTATION_HIGHLIGHT)).toBe(true)

    setAnnotationHighlightRanges('owner-a', [])

    expect(highlights.has(CHAT_ANNOTATION_HIGHLIGHT)).toBe(false)
  })
})
