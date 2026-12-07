import type { WorkspaceChatReference } from '../../stores/workspaceChatContextStore'

/**
 * Highlight registry key for pending annotated chat selections.
 *
 * Distinct from `cc-find-results` / `cc-find-active` so painting or clearing
 * annotations never touches find-in-page highlights.
 */
export const CHAT_ANNOTATION_HIGHLIGHT = 'cc-chat-annotation'
/** Temporary highlight for the quote whose annotation card is currently open. */
export const CHAT_ANNOTATION_DRAFT_HIGHLIGHT = 'cc-chat-annotation-draft'

type TextSegment = {
  node: Text
  start: number
  end: number
}

function escapeAttributeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/**
 * Prefer the explicit id, but tolerate old references that only carry the
 * `chat://<role>/<messageId>` path.
 */
function resolveMessageId(reference: WorkspaceChatReference): string | null {
  if (reference.messageId?.trim()) return reference.messageId
  const match = /^chat:\/\/(?:[^/]+)\/(.+)$/.exec(reference.path ?? '')
  return match?.[1] ?? null
}

function isAnnotatedChatSelection(reference: WorkspaceChatReference): boolean {
  return reference.kind === 'chat-selection' && Boolean(reference.note?.trim()) && Boolean(reference.quote?.trim())
}

// Elements that start a new line when a selection serializes across them.
// `Range.toString()` drops these boundaries, but `Selection.toString()` and the
// rendered transcript both insert a line break, so the quote needs the same
// separator to match.
const BLOCK_LEVEL_SELECTOR = [
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'dialog', 'div',
  'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2',
  'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'nav', 'ol',
  'p', 'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
].join(',')

function nearestBlockElement(node: Text): Element | null {
  let element = node.parentElement
  while (element) {
    if (element.matches(BLOCK_LEVEL_SELECTOR)) return element
    element = element.parentElement
  }
  return null
}

function collectTextSegments(element: Element): { text: string; segments: TextSegment[] } {
  const segments: TextSegment[] = []
  const parts: string[] = []
  let length = 0
  const doc = element.ownerDocument
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT
      if (node.parentElement?.closest('script, style, noscript')) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    },
  })

  let node = walker.nextNode() as Text | null
  let previousBlock: Element | null = null
  let hasPrevious = false
  while (node) {
    const value = node.nodeValue ?? ''
    const block = nearestBlockElement(node)
    // Cross-block selections serialize with a newline. Add a synthetic
    // separator (accounted for in the offsets) so multi-block quotes match;
    // no TextSegment is created for the gap.
    if (hasPrevious && block !== previousBlock) {
      parts.push('\n')
      length += 1
    }
    segments.push({ node, start: length, end: length + value.length })
    parts.push(value)
    length += value.length
    previousBlock = block
    hasPrevious = true
    node = walker.nextNode() as Text | null
  }

  return { text: parts.join(''), segments }
}

/**
 * Build a case-sensitive pattern where every run of whitespace in the quote
 * matches any whitespace run in the rendered text. This lets a quote copied
 * from a selection match across inline nodes and collapsed/newline whitespace.
 */
function buildQuotePattern(quote: string): RegExp | null {
  const normalized = quote.replace(/\s+/g, ' ').trim()
  if (!normalized) return null
  const source = normalized
    .split(' ')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+')
  return new RegExp(source, 'g')
}

function locateStart(segments: TextSegment[], offset: number): { node: Text; offset: number } | null {
  for (const segment of segments) {
    if (offset >= segment.start && offset < segment.end) {
      return { node: segment.node, offset: offset - segment.start }
    }
  }
  return null
}

function locateEnd(segments: TextSegment[], offset: number): { node: Text; offset: number } | null {
  for (const segment of segments) {
    if (offset > segment.start && offset <= segment.end) {
      return { node: segment.node, offset: offset - segment.start }
    }
  }
  return null
}

/** Collect every occurrence of a quote inside one message element. */
function collectQuoteRanges(element: Element, quote: string): Range[] {
  const ranges: Range[] = []
  const pattern = buildQuotePattern(quote)
  if (!pattern) return ranges

  const { text, segments } = collectTextSegments(element)
  if (!text || segments.length === 0) return ranges

  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const start = locateStart(segments, match.index)
    const end = locateEnd(segments, match.index + match[0].length)
    if (start && end) {
      const range = element.ownerDocument.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      ranges.push(range)
    }
    // A zero-length match would otherwise spin forever.
    if (match[0].length === 0) pattern.lastIndex += 1
  }
  return ranges
}

/**
 * Pure quote -> Range derivation for pending annotated chat selections.
 * Returns nothing for references without a note (plain "Add to chat").
 */
export function resolveAnnotationRanges(
  root: ParentNode,
  references: WorkspaceChatReference[],
): Range[] {
  const ranges: Range[] = []
  const seen = new Set<string>()
  const nodeIds = new WeakMap<Node, number>()
  let nextNodeId = 0

  const nodeId = (node: Node) => {
    const existing = nodeIds.get(node)
    if (existing !== undefined) return existing
    const id = nextNodeId++
    nodeIds.set(node, id)
    return id
  }

  for (const reference of references) {
    if (!isAnnotatedChatSelection(reference)) continue
    const messageId = resolveMessageId(reference)
    if (!messageId) continue

    const element = root.querySelector(
      `[data-chat-message-id="${escapeAttributeValue(messageId)}"]`,
    )
    if (!element) continue

    for (const range of collectQuoteRanges(element, reference.quote ?? '')) {
      const key = `${nodeId(range.startContainer)}:${range.startOffset}-${nodeId(range.endContainer)}:${range.endOffset}`
      if (seen.has(key)) continue
      seen.add(key)
      ranges.push(range)
    }
  }

  return ranges
}

function paintHighlight(key: string, ranges: Range[]): void {
  const highlights = (globalThis.CSS as any)?.highlights as Map<string, unknown> | undefined
  const HighlightCtor = (globalThis as any).Highlight
  if (!highlights || !HighlightCtor) return

  if (ranges.length === 0) {
    highlights.delete(key)
    return
  }

  const highlight = new HighlightCtor()
  for (const range of ranges) highlight.add(range)
  highlights.set(key, highlight)
}

/** Paint the ranges through the CSS Custom Highlight API, when available. */
export function paintAnnotationHighlights(ranges: Range[]): void {
  paintHighlight(CHAT_ANNOTATION_HIGHLIGHT, ranges)
}

/**
 * Keep the quote visibly highlighted while its annotation card is open:
 * focus moves into the note field, so the native selection is gone by then.
 * Uses its own key so it never disturbs pending-annotation or find highlights.
 */
export function paintAnnotationDraftHighlight(root: ParentNode, messageId: string, quote: string): void {
  if (!messageId || !quote.trim()) {
    paintHighlight(CHAT_ANNOTATION_DRAFT_HIGHLIGHT, [])
    return
  }
  const element = root.querySelector(
    `[data-chat-message-id="${escapeAttributeValue(messageId)}"]`,
  )
  paintHighlight(
    CHAT_ANNOTATION_DRAFT_HIGHLIGHT,
    element ? collectQuoteRanges(element, quote) : [],
  )
}

export function clearAnnotationDraftHighlight(): void {
  const highlights = (globalThis.CSS as any)?.highlights as Map<string, unknown> | undefined
  highlights?.delete(CHAT_ANNOTATION_DRAFT_HIGHLIGHT)
}

/**
 * Ranges contributed by each mounted transcript. Several MessageLists can be
 * alive at once (retained main chat, side chat, route layers), and they all
 * share the single CSS highlight key, so each paints into its own slot and the
 * union is repainted. Without this, an empty list would delete the key another
 * list had just painted.
 */
const annotationHighlightRangesByOwner = new Map<string, Range[]>()

function repaintAnnotationHighlightsFromOwners(): void {
  const ranges: Range[] = []
  for (const ownerRanges of annotationHighlightRangesByOwner.values()) {
    ranges.push(...ownerRanges)
  }
  paintAnnotationHighlights(ranges)
}

/** Store/replace one owner's ranges and repaint the union of every owner. */
export function setAnnotationHighlightRanges(ownerId: string, ranges: Range[]): void {
  annotationHighlightRangesByOwner.set(ownerId, ranges)
  repaintAnnotationHighlightsFromOwners()
}

/** Drop one owner's ranges and repaint what remains (empty deletes the key). */
export function removeAnnotationHighlightOwner(ownerId: string): void {
  if (!annotationHighlightRangesByOwner.delete(ownerId)) return
  repaintAnnotationHighlightsFromOwners()
}

/** Remove only the annotation highlight; find-in-page keys are untouched. */
export function clearAnnotationHighlights(): void {
  const highlights = (globalThis.CSS as any)?.highlights as Map<string, unknown> | undefined
  highlights?.delete(CHAT_ANNOTATION_HIGHLIGHT)
}
