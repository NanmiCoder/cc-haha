import { memo, useMemo, useCallback } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import { LoaderCircle } from 'lucide-react'
import DOMPurify from 'dompurify'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { marked, type Tokens } from 'marked'
// The `md-code-link` variant below is spelled out literally so Tailwind can see
// it; MarkdownRenderer.test.tsx asserts it against CODE_LINK_CLASS.
import {
  AUTHORED_FILE_LINK_ATTRIBUTE,
  cjkAwareAutolink,
  fileRefFromElement,
  fileLinkAttributes,
  FILE_LINK_CLASS,
  guessedFileLinkPaths,
  linkifyFilePaths,
  renderCodespan,
  unwrapFileLinks,
  unwrapGuessedFileLinks,
  type FileLinkVerifier,
} from '@/lib/markdownAutolink'
import { useFileLinkVerification } from '@/hooks/useFileLinkVerification'
import { classifyPreviewLink, installerMenuPath, type PreviewLinkTarget } from '@/lib/previewLinkRouter'
import {
  isMarkdownAudioDestination,
  isSafeMarkdownAudioSource,
  isSafeMarkdownImageSource,
  normalizeMarkdownImageDestination,
} from '@/lib/markdownImages'
import { CodeViewer } from '../chat/CodeViewer'
import { MermaidRenderer } from '../chat/MermaidRenderer'
import { copyTextToClipboard } from '@/lib/clipboard'
import { MarkdownHtml, originalMarkdownImageSource } from '@/components/markdown/MarkdownHtml'
import { t } from '../../i18n'

type Props = {
  content: string
  variant?: 'default' | 'document' | 'compact'
  className?: string
  cache?: boolean
  streaming?: boolean
  installerMenu?: boolean
  onLinkClick?: (href: PreviewLinkTarget, event: ReactMouseEvent<HTMLDivElement>) => boolean | void
  /**
   * Resolve every image source through a policy owned by the calling surface.
   * The workspace preview permits document-relative and remote sources, while
   * finalized assistant prose permits only session-sandboxed local paths.
   * Returning null strips the image. Without a resolver, only blob:/data:
   * sources survive.
   */
  resolveImageSrc?: (src: string) => string | null
  /**
   * Resolve every audio source (Markdown `![label](clip.wav)` embeds and raw
   * `<audio>`/`<source>` tags) through a policy owned by the calling surface.
   * Returning null strips the audio player. Without a resolver, only safe
   * in-memory `blob:`/`data:audio/...` sources survive.
   */
  resolveAudioSrc?: (src: string) => string | null
  /**
   * Called when an image is clicked (not one inside a link, which belongs to the
   * link), with every image in the text in reading order — sources as they load,
   * so a viewer can show them — and the place of the one clicked. An authenticated
   * blob fallback also carries the resolved original source for stable identity.
   */
  onImageClick?: (click: MarkdownImageClick) => void
  /**
   * Check the file links guessed from code spans and prose before they look like
   * links. Until it answers they render as the plain code or text they came from,
   * and the ones it finds missing stay that way. Links the author wrote in
   * Markdown are taken at their word. Without a verifier every guess links.
   */
  fileLinkVerifier?: FileLinkVerifier
}

export type MarkdownImageClick = {
  images: Array<{ src: string; originalSrc?: string; alt: string }>
  index: number
}

type CodeBlock = {
  id: string
  code: string
  language: string | undefined
}

type MathBlock = {
  id: string
  tex: string
  displayMode: boolean
}

type HtmlPart = { type: 'html'; content: string; guessedFilePaths: string[] }
type CodePart = { type: 'code'; block: CodeBlock }
type MarkdownPart = HtmlPart | CodePart

const MERMAID_LANGUAGE = 'mermaid'
const PLAINTEXT_LANGUAGES = new Set(['', 'text', 'plaintext', 'plain'])
const MERMAID_DIAGRAM_START = /^(graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|gitGraph|mindmap|timeline|requirementDiagram|quadrantChart|xychart-beta|sankey-beta|block-beta|packet-beta|architecture|kanban)\b/i
const CODE_FENCE_START = /^ {0,3}(`{3,}|~{3,})/
const MATH_RENDER_CACHE_LIMIT = 200
const mathRenderCache = new Map<string, string>()
const MARKDOWN_SANITIZE_CONFIG = {
  ADD_TAGS: ['use'],
  ADD_ATTR: ['xlink:href'],
  FORBID_TAGS: ['style'],
  FORBID_ATTR: ['style'],
  // Blob URLs are origin-bound object URLs. Remote network URLs are removed
  // below after sanitization, before the markup reaches the renderer.
  ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|blob):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
}

function normalizeCodeLanguage(language: string | undefined): string | undefined {
  const normalized = language?.trim().split(/\s+/)[0]?.toLowerCase()
  return normalized || undefined
}

function looksLikeMermaid(code: string): boolean {
  const firstMeaningfulLine = code
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean)

  return firstMeaningfulLine ? MERMAID_DIAGRAM_START.test(firstMeaningfulLine) : false
}

function shouldRenderAsMermaid(block: CodeBlock): boolean {
  const normalizedLanguage = normalizeCodeLanguage(block.language)

  if (normalizedLanguage === MERMAID_LANGUAGE) {
    return true
  }

  if (!PLAINTEXT_LANGUAGES.has(normalizedLanguage ?? '')) {
    return false
  }

  return looksLikeMermaid(block.code)
}

function MermaidStreamingPlaceholder() {
  return (
    <div
      data-testid="mermaid-streaming-placeholder"
      className="my-4 flex items-center justify-center rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-container-low)] py-8"
    >
      <div className="flex items-center gap-2 text-xs text-[var(--color-text-tertiary)]">
        <LoaderCircle size={14} strokeWidth={1.75} className="animate-spin" aria-hidden="true" />
        {t('chat.generatingDiagram')}
      </div>
    </div>
  )
}

const renderer = new marked.Renderer()

let pendingCodeBlocks: CodeBlock[] = []

renderer.code = function ({ text, lang }: Tokens.Code) {
  const id = `cb-${pendingCodeBlocks.length}`
  pendingCodeBlocks.push({
    id,
    code: text,
    language: normalizeCodeLanguage(lang || undefined),
  })
  return `<div data-codeblock-id="${id}"></div>`
}

renderer.codespan = renderCodespan

const renderDefaultLink = renderer.link
renderer.link = function (token: Tokens.Link) {
  // Explicit Markdown file URLs lose their href during sanitization. Preserve
  // validated local destinations as data, just like automatic file references.
  const target = classifyPreviewLink(token.href)
  if (target.path) {
    return `<a class="${FILE_LINK_CLASS}" ${AUTHORED_FILE_LINK_ATTRIBUTE} ${fileLinkAttributes({ raw: token.href, path: target.path, line: target.line, column: target.column })}>${this.parser.parseInline(token.tokens)}</a>`
  }
  if ('installerMenu' in this.options && this.options.installerMenu === true && installerMenuPath(token.href)) {
    return `<a role="link" data-installer-href="${escapeHtmlAttribute(token.href)}">${this.parser.parseInline(token.tokens)}</a>`
  }
  return renderDefaultLink.call(this, token)
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

// `file:///C:/x.png` and `C:\x.png` lose their source in sanitization as written
// (see normalizeMarkdownImageDestination), and this is the last place the author's
// destination is still separate from the markup around it — and, in `raw`, still
// as written, where the parser has taken the backslashes out of a Windows path.
// Destinations with an audio extension (or inline `data:audio/...`) branch to an
// `<audio>` element here so they render as inline players instead of broken images.
const renderDefaultImage = renderer.image
renderer.image = function (token: Tokens.Image) {
  const href = normalizeMarkdownImageDestination(token.href, token.raw)
  if (isMarkdownAudioDestination(href)) {
    const label = token.tokens?.length
      ? this.parser.parseInline(token.tokens, this.parser.textRenderer)
      : token.text
    const attrs = [
      'controls',
      'preload="metadata"',
      `src="${escapeHtmlAttribute(href)}"`,
      label ? `aria-label="${escapeHtmlAttribute(label)}"` : '',
      token.title ? `title="${escapeHtmlAttribute(token.title)}"` : '',
    ].filter(Boolean).join(' ')
    return `<audio ${attrs}></audio>`
  }
  return renderDefaultImage.call(this, href === token.href ? token : { ...token, href })
}

marked.setOptions({
  breaks: true,
  gfm: true,
})
marked.use({ renderer })
// gfm autolink is already on; this only corrects where a bare URL ends when the
// surrounding text is Chinese. See lib/urlBoundary.ts.
marked.use(cjkAwareAutolink)

function findUnescapedDelimiter(text: string, delimiter: string, fromIndex: number): number {
  let index = text.indexOf(delimiter, fromIndex)
  while (index !== -1) {
    let backslashCount = 0
    for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) {
      backslashCount += 1
    }
    if (backslashCount % 2 === 0) return index
    index = text.indexOf(delimiter, index + delimiter.length)
  }
  return -1
}

function consumeMath(
  content: string,
  mathBlocks: MathBlock[],
  start: number,
  open: string,
  close: string,
  displayMode: boolean,
): { replacement: string; end: number } | null {
  const contentStart = start + open.length
  const end = findUnescapedDelimiter(content, close, contentStart)
  if (end === -1) return null

  const tex = content.slice(contentStart, end)
  if (!tex.trim()) return null
  if (!displayMode && /[\n\r]/.test(tex)) return null
  if (open === '$' && (/\s/.test(content[contentStart] ?? '') || /\s/.test(content[end - 1] ?? ''))) {
    return null
  }

  const id = `math-${mathBlocks.length}`
  mathBlocks.push({ id, tex, displayMode })
  const tag = displayMode ? 'div' : 'span'
  const spacing = displayMode ? '\n\n' : ''
  return {
    replacement: `${spacing}<${tag} data-math-id="${id}"></${tag}>${spacing}`,
    end: end + close.length,
  }
}

function extractMathFromSegment(segment: string, mathBlocks: MathBlock[]): string {
  let output = ''
  let index = 0

  while (index < segment.length) {
    if (segment[index] === '`') {
      const match = /^`+/.exec(segment.slice(index))
      const ticks = match?.[0] ?? '`'
      const end = segment.indexOf(ticks, index + ticks.length)
      if (end !== -1) {
        output += segment.slice(index, end + ticks.length)
        index = end + ticks.length
        continue
      }
    }

    const displayDollar = segment.startsWith('$$', index)
      ? consumeMath(segment, mathBlocks, index, '$$', '$$', true)
      : null
    if (displayDollar) {
      output += displayDollar.replacement
      index = displayDollar.end
      continue
    }

    const displayBracket = segment.startsWith('\\[', index)
      ? consumeMath(segment, mathBlocks, index, '\\[', '\\]', true)
      : null
    if (displayBracket) {
      output += displayBracket.replacement
      index = displayBracket.end
      continue
    }

    const inlineParen = segment.startsWith('\\(', index)
      ? consumeMath(segment, mathBlocks, index, '\\(', '\\)', false)
      : null
    if (inlineParen) {
      output += inlineParen.replacement
      index = inlineParen.end
      continue
    }

    const inlineDollar = segment[index] === '$' && segment[index + 1] !== '$'
      ? consumeMath(segment, mathBlocks, index, '$', '$', false)
      : null
    if (inlineDollar) {
      output += inlineDollar.replacement
      index = inlineDollar.end
      continue
    }

    output += segment[index]
    index += 1
  }

  return output
}

function extractMath(content: string): { markdown: string; mathBlocks: MathBlock[] } {
  const mathBlocks: MathBlock[] = []
  const lines = content.match(/[^\n]*\n|[^\n]+/g) ?? ['']
  let output = ''
  let pendingMarkdown = ''
  let inFence: string | null = null

  const flushPendingMarkdown = () => {
    if (!pendingMarkdown) return
    output += extractMathFromSegment(pendingMarkdown, mathBlocks)
    pendingMarkdown = ''
  }

  for (const line of lines) {
    const fenceMatch = CODE_FENCE_START.exec(line)
    if (fenceMatch) {
      const marker = fenceMatch[1]!.charAt(0)
      if (!inFence) {
        flushPendingMarkdown()
        inFence = marker
      } else if (inFence === marker) {
        inFence = null
      }
      output += line
      continue
    }

    if (inFence) {
      output += line
    } else {
      pendingMarkdown += line
    }
  }

  flushPendingMarkdown()

  return { markdown: output, mathBlocks }
}

function renderMath(block: MathBlock): string {
  const cacheKey = `${block.displayMode ? 'block' : 'inline'}\0${block.tex}`
  const cached = mathRenderCache.get(cacheKey)
  if (cached) return cached

  try {
    const rendered = katex.renderToString(block.tex, {
      displayMode: block.displayMode,
      output: 'html',
      throwOnError: false,
      strict: false,
      trust: false,
    })
    mathRenderCache.set(cacheKey, rendered)
    if (mathRenderCache.size > MATH_RENDER_CACHE_LIMIT) {
      const firstKey = mathRenderCache.keys().next().value
      if (firstKey) mathRenderCache.delete(firstKey)
    }
    return rendered
  } catch {
    return DOMPurify.sanitize(block.tex)
  }
}

/**
 * Cheap necessary condition for "this text could contain a reference", so prose
 * with none skips the DOM pass entirely, the way it did before #1146.
 *
 * Two alternatives because the two reference shapes look nothing alike: a path
 * needs an extension dot (`app.ts`), while `owner/repo#123` has no dot at all.
 */
const REFERENCE_HINT_RE = /\.[A-Za-z0-9]{1,10}(?![A-Za-z0-9])|\/[\w.-]+#\d/

/**
 * Which file references this render may turn into links.
 *
 * The two are gated differently on purpose: an inline-code reference is already
 * complete when it renders (an unclosed backtick is not a codespan), so it only
 * needs a click handler — while a bare path additionally has to wait for the text
 * to stop growing.
 */
type ReferenceLinking = { bare: boolean; inlineCode: boolean }

/**
 * Rewrite `file://` and Windows drive `src` attributes on `<audio>` and its
 * `<source>` children before DOMPurify runs, so raw `<audio controls src="file:///N:/...">`
 * and `<audio controls src="N:\...">` survive sanitization just like Markdown embeds.
 * Leaves `<img>` untouched so raw HTML image policy stays unchanged.
 */
function normalizeLocalAudioHtmlSources(html: string): string {
  if (!/<(?:audio|source)\b/i.test(html) || typeof document === 'undefined') return html
  const template = document.createElement('template')
  template.innerHTML = html
  let changed = false
  template.content.querySelectorAll<HTMLAudioElement | HTMLSourceElement>('audio[src], source[src]').forEach((node) => {
    if (node.tagName === 'SOURCE' && !node.closest('audio')) return
    const src = node.getAttribute('src')
    if (!src) return
    const normalized = normalizeMarkdownImageDestination(src)
    if (normalized !== src) {
      node.setAttribute('src', normalized)
      changed = true
    }
  })
  return changed ? template.innerHTML : html
}

function enhanceMarkdownHtml(
  html: string,
  mathBlocks: MathBlock[],
  references: ReferenceLinking,
  resolveImageSrc?: (src: string) => string | null,
  resolveAudioSrc?: (src: string) => string | null,
): HtmlPart {
  const cleanHtml = DOMPurify.sanitize(normalizeLocalAudioHtmlSources(html), MARKDOWN_SANITIZE_CONFIG)

  const wantsFilePathLinks = references.bare && REFERENCE_HINT_RE.test(cleanHtml)
  // renderCodespan runs on marked's shared renderer and cannot know whether this
  // surface can handle a click, so when it cannot, its anchors get stripped here.
  const wantsFileLinkStripping = !references.inlineCode && cleanHtml.includes(FILE_LINK_CLASS)
  const needsDomEnhancement = mathBlocks.length > 0
    || wantsFilePathLinks
    || wantsFileLinkStripping
    || /<(?:a|table|img|source|audio)\b/i.test(cleanHtml)
  if (!needsDomEnhancement) {
    return { type: 'html', content: cleanHtml, guessedFilePaths: [] }
  }

  if (typeof document === 'undefined') {
    return { type: 'html', content: cleanHtml, guessedFilePaths: [] }
  }

  // A detached div is not inert: assigning innerHTML can start image requests
  // before the loop below has a chance to reject unsafe sources. Template
  // contents stay inert until inserted into a live document, so filtering here
  // really does preserve the no-request boundary for assistant Markdown.
  const template = document.createElement('template')
  template.innerHTML = cleanHtml
  const container = template.content
  const mathById = new Map(mathBlocks.map((block) => [block.id, block]))

  const resolveAudio = (src: string | null): string | null => {
    if (!src) return null
    if (resolveAudioSrc) return resolveAudioSrc(src)
    return isSafeMarkdownAudioSource(src) ? src : null
  }

  container.querySelectorAll<HTMLAudioElement>('audio').forEach((audio) => {
    let resolved = resolveAudio(audio.getAttribute('src'))
    if (!resolved) {
      for (const source of Array.from(audio.querySelectorAll<HTMLSourceElement>('source'))) {
        resolved = resolveAudio(source.getAttribute('src'))
        if (resolved) break
      }
    }
    if (!resolved) {
      audio.remove()
      return
    }
    audio.setAttribute('src', resolved)
    audio.setAttribute('controls', '')
    audio.setAttribute('preload', 'metadata')
    audio.removeAttribute('autoplay')
    audio.querySelectorAll('source').forEach((source) => source.remove())
  })

  container.querySelectorAll<HTMLImageElement | HTMLSourceElement>('img, source').forEach((image) => {
    const src = image.getAttribute('src')
    if (resolveImageSrc) {
      // The caller maps permitted sources to loadable URLs (or null to strip).
      // Resolution happens here, after sanitization, so raw HTML <img> tags get
      // the same treatment as Markdown images.
      const resolved = src ? resolveImageSrc(src) : null
      if (resolved) image.setAttribute('src', resolved)
      else {
        image.remove()
        return
      }
    } else if (!isSafeMarkdownImageSource(src)) {
      // A source-less <img> still paints a broken placeholder/alt label and can
      // duplicate the sandboxed InlineImageGallery that owns assistant paths.
      // Removing the node keeps the no-request security boundary and leaves one
      // visual owner for the image.
      image.remove()
      return
    }
    // srcset can trigger several independent fetches and is never needed for
    // assistant Markdown. Keep it absent even when an img has a safe src.
    image.removeAttribute('srcset')
  })

  container.querySelectorAll<HTMLElement>('[data-math-id]').forEach((placeholder) => {
    const block = mathById.get(placeholder.dataset.mathId ?? '')
    if (!block) return

    const rendered = document.createElement(block.displayMode ? 'div' : 'span')
    rendered.className = block.displayMode ? 'md-math-display' : 'md-math-inline'
    rendered.innerHTML = renderMath(block)
    placeholder.replaceWith(rendered)
  })

  container.querySelectorAll('table').forEach((table) => {
    if (table.parentElement?.classList.contains('md-table-wrap')) return
    const wrapper = document.createElement('div')
    wrapper.className = 'md-table-wrap'
    table.parentNode?.insertBefore(wrapper, table)
    wrapper.appendChild(table)
  })

  container.querySelectorAll('a[href]').forEach((link) => {
    link.setAttribute('target', '_blank')
    link.setAttribute('rel', 'noreferrer noopener')
  })

  // Last, so it only ever sees text that is not already inside an anchor — and
  // so the `target="_blank"` pass above cannot reach the file links it creates.
  if (wantsFilePathLinks) linkifyFilePaths(container as unknown as HTMLElement)
  else if (wantsFileLinkStripping) unwrapFileLinks(container as unknown as HTMLElement)

  return { type: 'html', content: template.innerHTML, guessedFilePaths: guessedFileLinkPaths(container) }
}

/** Unwrap the guessed file links `keep` turns down, on markup already sanitized. */
function filterGuessedFileLinks(part: HtmlPart, keep: (path: string) => boolean): HtmlPart {
  if (part.guessedFilePaths.every(keep) || typeof document === 'undefined') return part
  const template = document.createElement('template')
  template.innerHTML = part.content
  unwrapGuessedFileLinks(template.content, keep)
  return { ...part, content: template.innerHTML }
}

function parseMarkdown(content: string, installerMenu = false): { html: string; codeBlocks: CodeBlock[]; mathBlocks: MathBlock[] } {
  pendingCodeBlocks = []
  const { markdown, mathBlocks } = extractMath(content)
  const options = { async: false as const, installerMenu }
  const html = marked.parse(markdown, options)
  const codeBlocks = [...pendingCodeBlocks]
  pendingCodeBlocks = []
  return { html, codeBlocks, mathBlocks }
}

type MarkdownParseResult = ReturnType<typeof parseMarkdown>

type CacheEntry = {
  parsed: MarkdownParseResult
  chars: number
}

const FINALIZED_CACHE_MAX_ENTRIES = 200
const FINALIZED_CACHE_MAX_CHARS = 8_000_000
const STREAMING_CACHE_MAX_ENTRIES = 4

const finalizedMarkdownCache = new Map<string, CacheEntry>()
const streamingMarkdownCache = new Map<string, CacheEntry>()
let finalizedMarkdownCacheChars = 0

function fnv1aHash(value: string): number {
  let hash = 2166136261 >>> 0
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function buildMarkdownCacheKey(content: string): string {
  return `${content.length}:${fnv1aHash(content).toString(36)}`
}

function evictFinalizedMarkdownEntries(): void {
  while (
    finalizedMarkdownCache.size > FINALIZED_CACHE_MAX_ENTRIES ||
    finalizedMarkdownCacheChars > FINALIZED_CACHE_MAX_CHARS
  ) {
    const oldestKey = finalizedMarkdownCache.keys().next().value
    if (typeof oldestKey !== 'string') break
    const entry = finalizedMarkdownCache.get(oldestKey)
    finalizedMarkdownCache.delete(oldestKey)
    if (entry) finalizedMarkdownCacheChars -= entry.chars
  }
}

function evictStreamingMarkdownEntries(): void {
  while (streamingMarkdownCache.size > STREAMING_CACHE_MAX_ENTRIES) {
    const oldestKey = streamingMarkdownCache.keys().next().value
    if (typeof oldestKey !== 'string') break
    streamingMarkdownCache.delete(oldestKey)
  }
}

function getCachedMarkdownParse(content: string, streaming: boolean, installerMenu = false): MarkdownParseResult {
  const cache = streaming ? streamingMarkdownCache : finalizedMarkdownCache
  const key = (installerMenu ? 'installer:' : '') + buildMarkdownCacheKey(content)
  const cached = cache.get(key)
  if (cached) {
    cache.delete(key)
    cache.set(key, cached)
    return cached.parsed
  }

  const parsed = parseMarkdown(content, installerMenu)
  const entry: CacheEntry = { parsed, chars: content.length }
  cache.set(key, entry)

  if (streaming) {
    evictStreamingMarkdownEntries()
  } else {
    finalizedMarkdownCacheChars += content.length
    evictFinalizedMarkdownEntries()
  }

  return parsed
}

/** The images finalized prose can render, without mounting rows or starting requests. */
export function extractResolvedMarkdownImageSources(
  content: string,
  resolveImageSrc?: (src: string) => string | null,
): string[] {
  // Most transcript rows have no pictures. Avoid parsing and sanitizing their
  // entire text when opening a conversation gallery over a long history.
  if ((!content.includes('![') && !/<(?:img|image)\b/i.test(content)) || typeof document === 'undefined') return []
  const { html, mathBlocks } = getCachedMarkdownParse(content, false)
  const part = enhanceMarkdownHtml(html, mathBlocks, { bare: false, inlineCode: false }, resolveImageSrc)
  const template = document.createElement('template')
  template.innerHTML = part.content
  return Array.from(template.content.querySelectorAll('img')).flatMap((image) => {
    const src = image.getAttribute('src')
    return src ? [src] : []
  })
}

export const __markdownParseCacheInternals = {
  finalizedSize: () => finalizedMarkdownCache.size,
  streamingSize: () => streamingMarkdownCache.size,
  finalizedChars: () => finalizedMarkdownCacheChars,
  hasFinalized: (content: string) => finalizedMarkdownCache.has(buildMarkdownCacheKey(content)),
  hasStreaming: (content: string) => streamingMarkdownCache.has(buildMarkdownCacheKey(content)),
  reset: () => {
    finalizedMarkdownCache.clear()
    streamingMarkdownCache.clear()
    finalizedMarkdownCacheChars = 0
  },
}

/**
 * `md-file-link` (#1146) is styled as a quieter sibling of a URL link: a dotted
 * underline instead of solid, which distinguishes "opens in the workbench" from
 * "leaves the app" without adding a third colour. It deliberately does NOT get
 * `font-mono` — a monospaced run of ASCII inside Chinese prose is both jarring
 * and wider, and the extra width was pushing long paths onto a second line. The
 * inline-code form still reads as monospace because `prose-code` styles the
 * `<code>` inside it.
 */
const BASE_PROSE_CLASSES = `markdown-prose prose prose-sm min-w-0 max-w-none break-words [overflow-wrap:anywhere] text-[var(--color-text-primary)]
  prose-headings:text-[var(--color-text-primary)] prose-headings:font-semibold prose-headings:font-[var(--font-headline)]
  prose-p:my-2 prose-p:leading-relaxed
  prose-p:break-words prose-p:[overflow-wrap:anywhere]
  prose-code:text-[13px] prose-code:text-[var(--color-code-fg)] prose-code:font-mono prose-code:font-normal prose-code:bg-[var(--color-surface-container)] prose-code:px-[5px] prose-code:py-px prose-code:rounded-[var(--radius-sm)] prose-code:before:hidden prose-code:after:hidden
  prose-pre:!bg-transparent prose-pre:!p-0 prose-pre:!shadow-none
  prose-a:text-[var(--color-text-accent)] prose-a:[overflow-wrap:anywhere]
  prose-a:underline prose-a:decoration-[1px] prose-a:underline-offset-[3px] prose-a:decoration-[var(--color-text-accent)] prose-a:hover:decoration-[2px]
  [&_a.md-code-link]:no-underline [&_a.md-code-link_code]:text-[var(--color-text-accent)] [&_a.md-code-link:hover_code]:underline
  [&_a.md-file-link]:cursor-pointer [&_a.md-file-link]:decoration-dotted [&_a.md-file-link:hover]:decoration-solid
  prose-strong:text-[var(--color-text-primary)]
  prose-ul:my-2 prose-ol:my-2 prose-ul:pl-5 prose-ol:pl-5 prose-ul:list-outside prose-ol:list-outside
  prose-li:my-0.5
  prose-table:my-0 prose-table:w-full prose-table:table-auto prose-table:text-[13px]
  prose-th:bg-[var(--color-surface-container)] prose-th:px-3 prose-th:py-2 prose-th:text-left prose-th:text-xs prose-th:font-semibold prose-th:text-[var(--color-text-secondary)] prose-th:whitespace-normal prose-th:break-words prose-th:align-top prose-th:border-b prose-th:border-[var(--color-border)]
  prose-td:px-3 prose-td:py-2 prose-td:border-b prose-td:border-[var(--color-border)] prose-td:whitespace-normal prose-td:break-words prose-td:align-top
  [&_.katex]:[white-space:nowrap] [&_.katex]:[overflow-wrap:normal] [&_.katex]:[word-break:normal]
  [&_.md-math-inline]:inline-flex [&_.md-math-inline]:max-w-full [&_.md-math-inline]:overflow-x-auto [&_.md-math-inline]:[vertical-align:-0.08em] [&_.md-math-inline_.katex]:text-[1.02em]
  [&_.md-math-display]:my-5 [&_.md-math-display]:flex [&_.md-math-display]:max-w-full [&_.md-math-display]:justify-center [&_.md-math-display]:overflow-x-auto [&_.md-math-display]:px-1 [&_.md-math-display]:py-2 [&_.md-math-display]:[scrollbar-width:thin]
  [&_.md-math-display_.katex-display]:m-0 [&_.md-math-display_.katex]:text-[1.14em] [&_.md-math-display_.katex-html]:min-w-max
  [&_.md-table-wrap]:my-4 [&_.md-table-wrap]:overflow-x-auto [&_.md-table-wrap]:rounded-[var(--radius-md)] [&_.md-table-wrap]:border [&_.md-table-wrap]:border-[var(--color-border)] [&_.md-table-wrap]:bg-[var(--color-surface-container-lowest)]`

const DOCUMENT_PROSE_CLASSES = `
  prose-p:text-[15px] prose-p:leading-7
  prose-headings:scroll-mt-6 prose-headings:tracking-[-0.01em]
  prose-h1:mb-4 prose-h1:text-[22px] prose-h1:font-semibold prose-h1:leading-tight
  prose-h2:mt-8 prose-h2:mb-3 prose-h2:border-b prose-h2:border-[var(--color-border)] prose-h2:pb-2 prose-h2:text-lg prose-h2:font-semibold
  prose-h3:mt-6 prose-h3:mb-2 prose-h3:text-[15px] prose-h3:font-semibold
  prose-h4:mt-5 prose-h4:mb-2 prose-h4:text-sm prose-h4:font-semibold
  prose-blockquote:my-4 prose-blockquote:border-l-2 prose-blockquote:border-[var(--color-outline)] prose-blockquote:pl-4 prose-blockquote:font-normal prose-blockquote:not-italic prose-blockquote:text-[var(--color-text-secondary)]
  prose-hr:my-6 prose-hr:border-[var(--color-border)]
  prose-img:rounded-[var(--radius-md)] prose-img:border prose-img:border-[var(--color-border)]
  prose-kbd:rounded-[var(--radius-xs)] prose-kbd:border prose-kbd:border-[var(--color-border)] prose-kbd:bg-[var(--color-surface-container-lowest)] prose-kbd:px-1 prose-kbd:py-0 prose-kbd:font-mono prose-kbd:text-[11px] prose-kbd:font-normal prose-kbd:text-[var(--color-text-tertiary)] prose-kbd:shadow-none
  prose-ul:pl-5 prose-ul:[&>li]:marker:text-[var(--color-text-tertiary)]
  prose-ol:pl-5 prose-ol:[&>li]:marker:text-[var(--color-text-tertiary)]
  prose-li:my-1.5
  prose-table:my-0
  [&_.md-math-display]:my-6 [&_.md-math-display_.katex]:text-[1.18em]`

const COMPACT_PROSE_CLASSES = `
  prose-p:my-1 prose-p:text-xs prose-p:leading-5 prose-p:text-[var(--color-text-secondary)]
  prose-headings:mt-2 prose-headings:mb-1 prose-headings:leading-snug
  prose-h1:text-[15px] prose-h2:text-sm prose-h3:text-xs prose-h4:text-xs
  prose-blockquote:my-2 prose-blockquote:border-l-2 prose-blockquote:border-[var(--color-outline)] prose-blockquote:pl-3 prose-blockquote:font-normal prose-blockquote:not-italic prose-blockquote:text-[var(--color-text-secondary)]
  prose-code:text-[12px]
  prose-ul:my-1 prose-ol:my-1 prose-ul:pl-4 prose-ol:pl-4
  prose-li:my-0.5 prose-li:text-xs prose-li:leading-5 prose-li:text-[var(--color-text-secondary)]
  prose-table:text-xs
  [&_.md-math-display]:my-2 [&_.md-math-display]:py-1 [&_.md-math-display_.katex]:text-[1.04em]
  [&_.md-table-wrap]:my-2`

function getProseClasses(variant: 'default' | 'document' | 'compact', className?: string, zoomableImages = false) {
  return [
    BASE_PROSE_CLASSES,
    variant === 'document' ? DOCUMENT_PROSE_CLASSES : '',
    variant === 'compact' ? COMPACT_PROSE_CLASSES : '',
    // Only where a click on the picture does something.
    zoomableImages ? '[&_img]:cursor-zoom-in' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')
}

function reportImageClick(
  target: HTMLElement | null,
  container: HTMLElement,
  onImageClick: (click: MarkdownImageClick) => void,
): void {
  const clicked = target?.closest<HTMLImageElement>('img')
  if (!clicked || !container.contains(clicked)) return
  const images = Array.from(container.querySelectorAll<HTMLImageElement>('img')).filter((image) => !image.hidden && image.getAttribute('src'))
  const index = images.indexOf(clicked)
  if (index < 0) return
  onImageClick({
    images: images.map((image) => {
      const src = image.getAttribute('src')!
      const originalSrc = originalMarkdownImageSource(image)
      return {
        src,
        ...(originalSrc && originalSrc !== src ? { originalSrc } : {}),
        alt: image.getAttribute('alt') ?? '',
      }
    }),
    index,
  })
}

export const MarkdownRenderer = memo(function MarkdownRenderer({ content, variant = 'default', className, cache = true, streaming = false, installerMenu = false, onLinkClick, resolveImageSrc, resolveAudioSrc, onImageClick, fileLinkVerifier }: Props) {
  const { html, codeBlocks, mathBlocks } = useMemo(
    () => cache ? getCachedMarkdownParse(content, streaming, installerMenu) : parseMarkdown(content, installerMenu),
    [cache, content, streaming, installerMenu],
  )
  const proseClasses = useMemo(
    () => getProseClasses(variant, className, Boolean(onImageClick)),
    [variant, className, onImageClick],
  )

  const parts = useMemo(() => {
    // A reference may only become a link where a click can actually be handled.
    // Most of this component's callers (release notes, agent prompts, thinking
    // blocks, plan previews, the markdown file preview) pass no handler at all,
    // and a link there would look live and do nothing. This also closes the
    // streaming hole: MessageList's streaming renderer gets no sessionId, hence no
    // handler, so a paragraph the model finished before calling a tool stays plain
    // even though `chatState` has already moved off 'streaming'.
    //
    // Bare paths wait for the text to be final on top of that — a path has no
    // closing delimiter, so mid-stream `desktop/src/lib/foo.ts` is itself a valid
    // reference that changes again as `x` and `:42` arrive, flickering through
    // three targets on one line.
    const canOpenReferences = Boolean(onLinkClick)
    const references: ReferenceLinking = {
      bare: canOpenReferences && !streaming,
      inlineCode: canOpenReferences,
    }

    if (codeBlocks.length === 0) {
      return [enhanceMarkdownHtml(html, mathBlocks, references, resolveImageSrc, resolveAudioSrc)]
    }

    const result: MarkdownPart[] = []
    let remaining = html

    for (const block of codeBlocks) {
      const marker = `<div data-codeblock-id="${block.id}"></div>`
      const idx = remaining.indexOf(marker)
      if (idx === -1) continue

      const before = remaining.slice(0, idx)
      if (before) {
        result.push(enhanceMarkdownHtml(before, mathBlocks, references, resolveImageSrc, resolveAudioSrc))
      }
      result.push({ type: 'code', block })
      remaining = remaining.slice(idx + marker.length)
    }

    if (remaining) {
      result.push(enhanceMarkdownHtml(remaining, mathBlocks, references, resolveImageSrc, resolveAudioSrc))
    }

    return result
  }, [html, codeBlocks, mathBlocks, streaming, onLinkClick, resolveImageSrc, resolveAudioSrc])

  // A guessed link is a promise the file is there. Ask once the markup is final;
  // the guesses look like plain code until then, and stay so if the file is not.
  const guessedFilePaths = useMemo(
    () => parts.flatMap((part) => part.type === 'html' ? part.guessedFilePaths : []),
    [parts],
  )
  const missingFilePaths = useFileLinkVerification(fileLinkVerifier, guessedFilePaths)
  const visibleParts = useMemo(() => {
    if (!fileLinkVerifier || guessedFilePaths.length === 0) return parts
    const keep = (path: string) => missingFilePaths !== null && !missingFilePaths.has(path)
    return parts.map((part) => part.type === 'html' ? filterGuessedFileLinks(part, keep) : part)
  }, [fileLinkVerifier, guessedFilePaths.length, missingFilePaths, parts])

  const handleClick = useCallback(async (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null
    const button = target?.closest<HTMLButtonElement>('[data-copy-code]')
    if (!button) {
      const link = target?.closest<HTMLAnchorElement>('a[href], a[data-file-path]')
      if (!link) {
        // A picture in a link is the link's; a bare one opens in the viewer.
        if (onImageClick) reportImageClick(target, event.currentTarget, onImageClick)
        return
      }
      if (!onLinkClick) return

      const handled = onLinkClick(fileRefFromElement(link) ?? link.getAttribute('href') ?? '', event)
      if (handled) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }

    const text = button.getAttribute('data-copy-code')
    if (!text) return

    const copied = await copyTextToClipboard(text)
    if (!copied) return

    const original = button.textContent
    button.textContent = t('common.copied')
    window.setTimeout(() => {
      button.textContent = original
    }, 1500)
  }, [onImageClick, onLinkClick])

  if (codeBlocks.length === 0) {
    return (
      <MarkdownHtml
        className={proseClasses}
        html={visibleParts[0]?.type === 'html' ? visibleParts[0].content : ''}
        onClick={handleClick}
      />
    )
  }

  return (
    <div className={proseClasses} onClick={handleClick}>
      {visibleParts.map((part, i) =>
        part.type === 'html' ? (
          <MarkdownHtml key={i} html={part.content} />
        ) : shouldRenderAsMermaid(part.block) ? (
          streaming ? (
            <MermaidStreamingPlaceholder key={part.block.id} />
          ) : (
            <MermaidRenderer key={part.block.id} code={part.block.code} />
          )
        ) : (
          <div key={part.block.id} className="my-4">
            <CodeViewer
              code={part.block.code}
              language={part.block.language}
            />
          </div>
        )
      )}
    </div>
  )
})
