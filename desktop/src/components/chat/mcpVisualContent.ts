/**
 * Visual galleries inside an MCP tool_result (#mcp-visual).
 *
 * An MCP tool increasingly answers with structured JSON that carries picture
 * URLs — a design-gallery tool returns
 *
 *   {"request":"…","designs":[{"title":"Cognitra","category":"Landing Page",
 *     "access":"premium","image":"https://…/animated.webp","video":null,
 *     "url":"https://…","preview_url":"https://…"}, …]}
 *
 * and every text extractor in ToolCallBlock reads only `text`, so the answer
 * surfaced as raw JSON lines while the pixels it is about never loaded. This
 * module is the visual counterpart of `toolResultContent.ts` (images) and
 * `parseImageGenerationResult` (a known envelope): it recognises an *unknown*
 * envelope whose items visibly point at pictures, so any MCP server's gallery
 * renders without per-tool wiring.
 *
 * The payload is whatever a third-party MCP server wrote, so nothing is
 * rendered on trust: only http(s) URLs pass, JSON only (a plain-text result
 * never becomes cards), the scanned shape is bounded, and every string that
 * reaches the DOM is length-capped. Parse failures yield null — the caller
 * keeps its raw-text rendering.
 */

export type McpVisualItem = {
  /** Stable within one parse; keys a card and its inline video state. */
  key: string
  title: string
  subtitle?: string
  /** A short tier chip from the payload itself (e.g. `premium`), shown verbatim. */
  badge?: string
  imageUrl: string
  /** A streamable http(s) video; the card plays it inline on demand. */
  videoUrl?: string
  /** A page that is not the image itself, opened in the user's browser. */
  linkUrl?: string
}

export type McpVisualGallery = {
  items: McpVisualItem[]
}

/** Most cards shown for one tool result; the raw JSON stays one expand away. */
export const MCP_VISUAL_MAX_ITEMS = 12

/** Longest single URL considered; anything longer is refused on length alone. */
const MAX_URL_LENGTH = 2048

const MAX_TITLE_LENGTH = 120
const MAX_SUBTITLE_LENGTH = 60
const MAX_BADGE_LENGTH = 24

/** Largest JSON text scanned — a real gallery is kilobytes, not megabytes. */
const MAX_JSON_TEXT_LENGTH = 1_000_000

/** Most array elements inspected when deciding whether an array is a gallery. */
const MAX_SCAN_ITEMS = 200

/** Deepest object nesting searched for the item array (root = 0). */
const MAX_SEARCH_DEPTH = 2

export function isMcpToolName(toolName: string): boolean {
  return toolName.startsWith('mcp__')
}

/**
 * Field names a gallery item's picture is read from, first match wins. `url`
 * is deliberately absent — it usually names a page — except as the extension
 * fallback below.
 */
const IMAGE_FIELDS: readonly string[] = [
  'image',
  'preview_url',
  'previewUrl',
  'thumbnail_url',
  'thumbnailUrl',
  'thumbnail',
  'image_url',
  'imageUrl',
  'cover_url',
  'coverUrl',
  'cover',
  'screenshot_url',
  'screenshotUrl',
  'screenshot',
  'poster',
  'poster_url',
  'posterUrl',
]

const VIDEO_FIELDS: readonly string[] = ['video', 'video_url', 'videoUrl', 'demo_video', 'demoVideo']
const TITLE_FIELDS: readonly string[] = ['title', 'name']
const SUBTITLE_FIELDS: readonly string[] = ['category', 'kind', 'type', 'tag']
const BADGE_FIELDS: readonly string[] = ['access', 'tier', 'plan']
const LINK_FIELDS: readonly string[] = ['link', 'href', 'page_url', 'pageUrl', 'url']

const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|avif)(?:[?#]|$)/i

/**
 * Pull the displayable gallery out of a tool_result `content`.
 *
 * Accepts the JSON string, the array of API content blocks, and the
 * `{ content: [...] }` wrapper the sibling extractors tolerate. Never throws:
 * content it cannot make sense of yields null.
 */
export function parseMcpVisualGallery(content: unknown): McpVisualGallery | null {
  const value = parseContentValue(content)
  const array = findVisualArray(value)
  if (!array) return null
  const items = readItems(array)
  return items.length > 0 ? { items } : null
}

function parseContentValue(content: unknown): unknown {
  if (typeof content === 'string') return parseJson(content)
  if (Array.isArray(content)) return parseJson(textOfBlocks(content))
  if (isRecord(content)) {
    const inner = (content as { content?: unknown }).content
    if (typeof inner === 'string') return parseJson(inner)
    if (Array.isArray(inner)) return parseJson(textOfBlocks(inner))
    return content
  }
  return null
}

function parseJson(text: string): unknown {
  const trimmed = text.trim()
  if (trimmed.length > MAX_JSON_TEXT_LENGTH) return null
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null
  try {
    return JSON.parse(trimmed)
  } catch {
    return null
  }
}

function textOfBlocks(blocks: readonly unknown[]): string {
  return blocks
    .map((block) => (isRecord(block) && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n')
}

/** Depth-first sweep for the largest array whose items point at pictures. */
function findVisualArray(value: unknown): readonly unknown[] | null {
  const candidates: (readonly unknown[])[] = []
  collectVisualArrays(value, 0, candidates)
  let best: readonly unknown[] | null = null
  let bestCount = 0
  for (const candidate of candidates) {
    const count = countVisualItems(candidate)
    // First-wins on ties, so the payload's own field order decides.
    if (count > bestCount) {
      best = candidate
      bestCount = count
    }
  }
  return best
}

function collectVisualArrays(value: unknown, depth: number, out: (readonly unknown[])[]): void {
  if (Array.isArray(value)) {
    if (looksLikeVisualArray(value)) out.push(value)
    return
  }
  if (!isRecord(value) || depth >= MAX_SEARCH_DEPTH) return
  for (const child of Object.values(value)) {
    collectVisualArrays(child, depth + 1, out)
  }
}

function looksLikeVisualArray(array: readonly unknown[]): boolean {
  if (array.length === 0 || array.length > MAX_SCAN_ITEMS) return false
  return array.some((item) => isRecord(item) && readImageUrl(item) !== null)
}

function countVisualItems(array: readonly unknown[]): number {
  let count = 0
  for (const item of array) {
    if (isRecord(item) && readImageUrl(item) !== null) count += 1
    if (count >= MCP_VISUAL_MAX_ITEMS) break
  }
  return count
}

function readItems(array: readonly unknown[]): McpVisualItem[] {
  const items: McpVisualItem[] = []
  const seen = new Set<string>()
  for (const entry of array) {
    if (items.length >= MCP_VISUAL_MAX_ITEMS) break
    if (!isRecord(entry)) continue
    const imageUrl = readImageUrl(entry)
    if (!imageUrl) continue
    const videoUrl = readUrlField(entry, VIDEO_FIELDS) ?? undefined
    const pageUrl = readUrlField(entry, LINK_FIELDS)
    const linkUrl = pageUrl !== null && pageUrl !== imageUrl ? pageUrl : undefined
    const title = firstStringField(entry, TITLE_FIELDS, MAX_TITLE_LENGTH)
    const dedupeKey = `${imageUrl}\n${videoUrl ?? ''}\n${title}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    items.push({
      key: `item-${items.length}`,
      title,
      subtitle: firstStringField(entry, SUBTITLE_FIELDS, MAX_SUBTITLE_LENGTH) || undefined,
      badge: firstStringField(entry, BADGE_FIELDS, MAX_BADGE_LENGTH) || undefined,
      imageUrl,
      videoUrl,
      linkUrl,
    })
  }
  return items
}

function readImageUrl(item: Record<string, unknown>): string | null {
  const named = readUrlField(item, IMAGE_FIELDS)
  if (named) return named
  // A bare `{ url }` item is only a picture when the URL itself names one.
  const bare = readUrlField(item, ['url'])
  return bare !== null && IMAGE_EXTENSION.test(bare) ? bare : null
}

function readUrlField(item: Record<string, unknown>, fields: readonly string[]): string | null {
  for (const field of fields) {
    const url = httpUrlString(item[field])
    if (url) return url
  }
  return null
}

/** An http(s) URL string within the length cap; every other value is refused. */
function httpUrlString(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null
    return parsed.toString()
  } catch {
    return null
  }
}

function firstStringField(item: Record<string, unknown>, fields: readonly string[], cap: number): string {
  for (const field of fields) {
    const value = item[field]
    if (typeof value !== 'string') continue
    const trimmed = value.trim()
    if (!trimmed) continue
    return trimmed.length <= cap ? trimmed : `${trimmed.slice(0, cap)}…`
  }
  return ''
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
