/** 聊天里够用的 Markdown 子集：代码块、标题、列表、引用/提示块、图片、表格、分隔线和段落。 */
export type CalloutTone = 'note' | 'tip' | 'important' | 'warning' | 'caution'

export type MarkdownBlock =
  | { type: 'code'; text: string; lang?: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'list'; ordered: boolean; items: { marker: string; text: string; indent?: number }[] }
  | { type: 'quote'; text: string }
  | { type: 'callout'; tone: CalloutTone; text: string }
  | { type: 'image'; alt: string; src: string; href?: string }
  | { type: 'table'; header: string[]; rows: string[][] }
  | { type: 'rule' }
  | { type: 'paragraph'; text: string }

const listLine = /^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/
// 表格分隔行：| --- | :---: | ---: |（外侧竖线可省）。
const tableRule = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const calloutStart = /^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i

/** 把一行表格拆成单元格：去掉外侧竖线，支持 \| 转义。 */
export function splitTableRow(line: string): string[] {
  const body = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  return body.split(/(?<!\\)\|/).map((cell) => cell.replace(/\\\|/g, '|').trim())
}

/** 从 Markdown 目标 `(dest "optional title")` 或 `(<dest>)` 里取出干净目标。 */
function parseMarkdownDestination(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('<')) {
    const close = trimmed.indexOf('>')
    if (close > 1) return trimmed.slice(1, close).trim()
  }
  const titleMatch = /^(.*?)\s+(?:"[^"]*"|'[^']*')\s*$/.exec(trimmed)
  return (titleMatch ? titleMatch[1]! : trimmed).trim()
}

/** 解析独占一行的图片：`![alt](src)` 或带外层链接的 `[![alt](src)](href)`。 */
function parseStandaloneImageLine(line: string): { alt: string; src: string; href?: string } | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('![') && !trimmed.startsWith('[![')) return null
  if (trimmed.startsWith('![')) {
    const parsed = matchBracketDestination(trimmed, 1)
    if (!parsed || parsed.end !== trimmed.length) return null
    const src = parseMarkdownDestination(parsed.dest)
    return src ? { alt: parsed.label, src } : null
  }
  // `[![alt](src)](href)`
  const inner = matchBracketDestination(trimmed, 2)
  if (!inner || trimmed[inner.end] !== ']' || trimmed[inner.end + 1] !== '(') return null
  const outer = readParenDestination(trimmed, inner.end + 1)
  if (!outer || outer.end !== trimmed.length) return null
  const src = parseMarkdownDestination(inner.dest)
  const href = parseMarkdownDestination(outer.dest)
  return src ? { alt: inner.label, src, ...(href ? { href } : {}) } : null
}

function readParenDestination(text: string, openParen: number): { dest: string; end: number } | null {
  if (text[openParen] !== '(') return null
  let index = openParen + 1
  while (index < text.length && text[index] === ' ') index++
  if (text[index] === '<') {
    const closeAngle = text.indexOf('>', index + 1)
    if (closeAngle < 0) return null
    let cursor = closeAngle + 1
    while (cursor < text.length && text[cursor] !== ')' && text[cursor] !== '\n') cursor++
    if (text[cursor] !== ')') return null
    return { dest: text.slice(openParen + 1, cursor), end: cursor + 1 }
  }
  let depth = 1
  for (let cursor = openParen + 1; cursor < text.length; cursor++) {
    const ch = text[cursor]!
    if (ch === '\n') return null
    if (ch === '\\' && cursor + 1 < text.length) {
      cursor++
      continue
    }
    if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return { dest: text.slice(openParen + 1, cursor), end: cursor + 1 }
    }
  }
  return null
}

/** 从 `[` 位置解析 `[label](dest)`；遇到换行或未闭合返回 null。 */
function matchBracketDestination(
  text: string,
  openBracket: number
): { label: string; dest: string; end: number } | null {
  if (text[openBracket] !== '[') return null
  let depth = 1
  let closeBracket = -1
  for (let cursor = openBracket + 1; cursor < text.length; cursor++) {
    const ch = text[cursor]!
    if (ch === '\n') return null
    if (ch === '\\' && cursor + 1 < text.length) {
      cursor++
      continue
    }
    if (ch === '[') depth++
    else if (ch === ']') {
      depth--
      if (depth === 0) {
        closeBracket = cursor
        break
      }
    }
  }
  if (closeBracket < 0 || text[closeBracket + 1] !== '(') return null
  const paren = readParenDestination(text, closeBracket + 1)
  if (!paren) return null
  return {
    label: text.slice(openBracket + 1, closeBracket),
    dest: paren.dest,
    end: paren.end,
  }
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  let paragraph: string[] = []
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', text: paragraph.join('\n') })
    paragraph = []
  }
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([^`\s]*)/)
    if (fence) {
      flush()
      const markerChar = fence[1]![0]!
      const markerLen = fence[1]!.length
      const closeFence = new RegExp(`^\\s*${markerChar}{${markerLen},}\\s*$`)
      const code: string[] = []
      index++
      while (index < lines.length && !closeFence.test(lines[index])) {
        code.push(lines[index])
        index++
      }
      blocks.push({ type: 'code', text: code.join('\n'), ...(fence[2] ? { lang: fence[2] } : {}) })
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    const standaloneImage = parseStandaloneImageLine(line)
    if (standaloneImage) {
      flush()
      blocks.push({ type: 'image', ...standaloneImage })
      continue
    }
    if (line.includes('|') && index + 1 < lines.length && lines[index + 1].includes('-') && tableRule.test(lines[index + 1]) && lines[index + 1].includes('|')) {
      flush()
      const header = splitTableRow(line)
      const rows: string[][] = []
      index += 2
      while (index < lines.length && lines[index].trim() && lines[index].includes('|')) {
        const cells = splitTableRow(lines[index])
        // 行比表头短就补空，长就截断，保持矩形。
        rows.push(header.map((_, column) => cells[column] ?? ''))
        index++
      }
      index--
      blocks.push({ type: 'table', header, rows })
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      flush()
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() })
      continue
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush()
      blocks.push({ type: 'rule' })
      continue
    }
    const item = line.match(listLine)
    if (item) {
      flush()
      const rawIndent = item[1].replace(/\t/g, '  ').length
      const indent = Math.min(4, Math.floor(rawIndent / 2))
      const ordered = /\d/.test(item[2])
      const previous = blocks.at(-1)
      const entry = {
        marker: ordered ? item[2].replace(')', '.') : '•',
        text: item[3],
        ...(indent > 0 ? { indent } : {}),
      }
      if (previous?.type === 'list' && previous.ordered === ordered) previous.items.push(entry)
      else blocks.push({ type: 'list', ordered, items: [entry] })
      continue
    }
    const callout = line.match(calloutStart)
    if (callout) {
      flush()
      blocks.push({
        type: 'callout',
        tone: callout[1]!.toLowerCase() as CalloutTone,
        text: callout[2] ?? '',
      })
      continue
    }
    const quote = line.match(/^\s*>\s?(.*)$/)
    if (quote) {
      flush()
      const previous = blocks.at(-1)
      if (previous?.type === 'callout') {
        previous.text = previous.text ? `${previous.text}\n${quote[1]}` : quote[1]
      } else if (previous?.type === 'quote') {
        previous.text += `\n${quote[1]}`
      } else {
        blocks.push({ type: 'quote', text: quote[1] })
      }
      continue
    }
    paragraph.push(line)
  }
  flush()
  return blocks
}

/* ───────────── 流式增量分段解析 ───────────── */

export type StreamingMarkdownCache = {
  settledText: string
  settledBlocks: MarkdownBlock[]
}

const STREAM_CACHE_LIMIT = 8
const recentStreamCaches: StreamingMarkdownCache[] = []

function findStreamCache(settledText: string): StreamingMarkdownCache | undefined {
  let best: StreamingMarkdownCache | undefined
  for (let index = recentStreamCaches.length - 1; index >= 0; index--) {
    const candidate = recentStreamCaches[index]!
    if (candidate.settledText === settledText) return candidate
    if (
      candidate.settledText &&
      settledText.startsWith(candidate.settledText) &&
      (!best || candidate.settledText.length > best.settledText.length)
    ) {
      best = candidate
    }
  }
  return best
}

function rememberStreamCache(entry: StreamingMarkdownCache) {
  if (!entry.settledText) return
  const existing = recentStreamCaches.findIndex(
    (item) => entry.settledText.startsWith(item.settledText)
  )
  if (existing >= 0) recentStreamCaches.splice(existing, 1)
  recentStreamCaches.push(entry)
  if (recentStreamCaches.length > STREAM_CACHE_LIMIT) recentStreamCaches.shift()
}

/**
 * 流式输出时，把正文在最后一个“不在代码块内的空行”处切开：
 * 前半段（settled）已经定型，复用缓存的 MarkdownBlock[] 不必每次 delta 全文重解析；
 * 只有末尾 live 段落随每个 delta 增量解析。
 */
export function parseMarkdownStreaming(
  source: string,
  previous?: StreamingMarkdownCache
): { blocks: MarkdownBlock[]; cache: StreamingMarkdownCache } {
  const normalized = source.replace(/\r\n?/g, '\n')
  // 短消息直接全文解析，避免拆分额外开销。
  if (normalized.length < 400) {
    const blocks = parseMarkdown(normalized)
    return { blocks, cache: { settledText: '', settledBlocks: [] } }
  }
  let inFence = false
  let fenceClose: RegExp | null = null
  let cutOffset = 0
  let cursor = 0
  while (cursor < normalized.length) {
    const nl = normalized.indexOf('\n', cursor)
    const lineEnd = nl === -1 ? normalized.length : nl
    const line = normalized.slice(cursor, lineEnd)
    if (!inFence) {
      const fence = line.match(/^\s*(`{3,}|~{3,})\s*([^`\s]*)/)
      if (fence) {
        inFence = true
        const ch = fence[1]![0]!
        fenceClose = new RegExp(`^\\s*${ch}{${fence[1]!.length},}\\s*$`)
      } else if (!line.trim() && nl !== -1) {
        // 不要在松散列表（项间带空行）或跨空行引用/提示块中间切开，避免流式结束瞬间合并跳变。
        let peek = nl + 1
        while (peek < normalized.length) {
          const nextNl = normalized.indexOf('\n', peek)
          const nextLine = normalized.slice(peek, nextNl === -1 ? normalized.length : nextNl)
          if (nextLine.trim()) {
            if (!listLine.test(nextLine) && !/^\s*>/.test(nextLine)) {
              cutOffset = nl + 1
            }
            break
          }
          if (nextNl === -1) break
          peek = nextNl + 1
        }
      }
    } else if (fenceClose?.test(line)) {
      inFence = false
      fenceClose = null
    }
    if (nl === -1) break
    cursor = nl + 1
  }
  if (cutOffset <= 0) {
    const blocks = parseMarkdown(normalized)
    return { blocks, cache: { settledText: '', settledBlocks: [] } }
  }
  const settledText = normalized.slice(0, cutOffset)
  const liveText = normalized.slice(cutOffset)
  const base = previous ?? findStreamCache(settledText)
  let settledBlocks: MarkdownBlock[]
  if (base && base.settledText === settledText) {
    settledBlocks = base.settledBlocks
  } else if (base && base.settledText && settledText.startsWith(base.settledText)) {
    const deltaSettled = settledText.slice(base.settledText.length)
    settledBlocks = [...base.settledBlocks, ...parseMarkdown(deltaSettled)]
  } else {
    settledBlocks = parseMarkdown(settledText)
  }
  const cache: StreamingMarkdownCache = { settledText, settledBlocks }
  if (!previous) rememberStreamCache(cache)
  const liveBlocks = liveText ? parseMarkdown(liveText) : []
  return {
    blocks: liveBlocks.length ? [...settledBlocks, ...liveBlocks] : settledBlocks,
    cache,
  }
}

/* ───────────── 超长消息的挂载上限 ───────────── */

/**
 * 一条消息是消息列表里的一行，列表虚拟化管不到行内：每个段落、列表项、表格单元格都会
 * 挂成原生视图。安卓上原生视图占 Java 堆（上限通常 256MB），模型重复输出几万段时，
 * 打开或长按这条消息就会 OutOfMemoryError 闪退。所以按大约要挂的原生视图数给每条消息
 * 设上限：超出时只留开头和结尾，中间折叠成可展开的一处。
 */
export type MarkdownLimit = { head: number; tail: number }
export const MARKDOWN_LIMIT: MarkdownLimit = { head: 1500, tail: 500 }
/** 每展开一次开头多挂一份预算，最多挂到这么多；再长的部分只能在电脑上看，展开不能把上限又撑回去。 */
export const MARKDOWN_EXPAND_LIMIT = 6000
export type MarkdownWindow = { head: MarkdownBlock[]; hidden: number; tail: MarkdownBlock[] }

// 与 Message.tsx 的渲染结构对应：列表项 = 行 + 序号 + 容器 + 正文；表格每行 = 行 + 每格（容器 + 正文），外加表框。
const LIST_ITEM_COST = 4
const TABLE_FRAME_COST = 3
const tableRowCost = (block: { header: string[] }) => 1 + block.header.length * 2

/** 拆成可单独取舍的片段：列表按项、表格按行，其余块（含只有表头的表格）整块算一段。 */
type Piece = { block: number; item: number; cost: number }

function markdownPieces(blocks: MarkdownBlock[]): Piece[] {
  const pieces: Piece[] = []
  blocks.forEach((block, index) => {
    if (block.type === 'list')
      block.items.forEach((_, item) => pieces.push({ block: index, item, cost: LIST_ITEM_COST }))
    else if (block.type === 'table' && block.rows.length)
      block.rows.forEach((_, item) => pieces.push({ block: index, item, cost: tableRowCost(block) }))
    else {
      // 只有表头的表格：表头和表框在 pieceCost 里按“开表”计入，这里不重复算。
      const cost =
        block.type === 'table'
          ? 0
          : block.type === 'code' || block.type === 'quote' || block.type === 'callout' || block.type === 'image'
            ? 2
            : 1
      pieces.push({ block: index, item: -1, cost })
    }
  })
  return pieces
}

/** 表格被切开时，每一截都带上表头和表框。 */
function pieceCost(blocks: MarkdownBlock[], piece: Piece, opensTable: boolean) {
  const block = blocks[piece.block]
  return piece.cost + (opensTable && block.type === 'table' ? TABLE_FRAME_COST + tableRowCost(block) : 0)
}

function rebuild(blocks: MarkdownBlock[], pieces: Piece[]): MarkdownBlock[] {
  const out: MarkdownBlock[] = []
  for (let start = 0; start < pieces.length; ) {
    let end = start
    while (end + 1 < pieces.length && pieces[end + 1].block === pieces[start].block) end++
    const block = blocks[pieces[start].block]
    const from = pieces[start].item
    const to = pieces[end].item + 1
    if (from < 0) out.push(block)
    else if (block.type === 'list') out.push({ ...block, items: block.items.slice(from, to) })
    else if (block.type === 'table') out.push({ ...block, rows: block.rows.slice(from, to) })
    else out.push(block)
    start = end + 1
  }
  return out
}

/** 按原生视图预算截出开头和结尾；放得下就原样返回，hidden 是中间折叠的段数。 */
export function windowMarkdown(blocks: MarkdownBlock[], limit: MarkdownLimit): MarkdownWindow {
  const pieces = markdownPieces(blocks)
  let head = 0
  let spent = 0
  while (head < pieces.length) {
    const opens = head === 0 || pieces[head - 1].block !== pieces[head].block
    const cost = pieceCost(blocks, pieces[head], opens)
    if (spent + cost > limit.head) break
    spent += cost
    head++
  }
  if (head === pieces.length) return { head: blocks, hidden: 0, tail: [] }
  let tail = pieces.length
  spent = 0
  while (tail > head) {
    const piece = pieces[tail - 1]
    const opens = tail === pieces.length || pieces[tail].block !== piece.block
    const cost = pieceCost(blocks, piece, opens)
    if (spent + cost > limit.tail) break
    spent += cost
    tail--
  }
  if (tail === head) return { head: blocks, hidden: 0, tail: [] }
  return {
    head: rebuild(blocks, pieces.slice(0, head)),
    hidden: tail - head,
    tail: rebuild(blocks, pieces.slice(tail)),
  }
}

/* ───────────── 表格列宽 ───────────── */

export const TABLE_MIN_COLUMN = 72
export const TABLE_MAX_COLUMN = 320

/**
 * 估算文字的“半角单位”宽度：中日韩、全角标点和 emoji 按 2 个单位，
 * 其余按 1 个。只用来给列宽定初值，不要求精确。
 */
export function textWidthUnits(text: string): number {
  let units = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff)
    units += wide ? 2 : 1
  }
  return units
}

/** 每列按内容估算的自然宽度；用于放不下时判断谁更需要空间。 */
export function naturalColumnWidths(header: string[], rows: string[][]): number[] {
  return header.map((title, column) => {
    let units = textWidthUnits(title)
    for (const row of rows) units = Math.max(units, textWidthUnits(row[column] ?? ''))
    return Math.min(TABLE_MAX_COLUMN, Math.max(TABLE_MIN_COLUMN, Math.ceil(units * 7 + 20)))
  })
}

function roundToTotal(values: number[], total: number): number[] {
  const rounded = values.map((value) => Math.floor(value))
  let left = total - rounded.reduce((sum, value) => sum + value, 0)
  for (let index = 0; left > 0; index = (index + 1) % rounded.length, left--) rounded[index] += 1
  return rounded
}

/**
 * 把自然列宽分配到可用宽度：放得下就按比例铺满整行，放不下就等比压缩、
 * 但每列不低于 `TABLE_MIN_COLUMN`。列实在太多时返回 null，调用方退回横向滚动。
 */
export function fitColumnWidths(natural: number[], available: number): number[] | null {
  const count = natural.length
  if (!count) return []
  if (!(available > 0)) return natural
  const min = TABLE_MIN_COLUMN
  if (available < min * count) return null
  let remaining = available
  let open = natural.map((_, index) => index)
  const widths = new Array<number>(count).fill(0)
  while (open.length) {
    const total = open.reduce((sum, index) => sum + natural[index], 0)
    const scale = remaining / total
    const narrow = open.filter((index) => natural[index] * scale < min)
    if (!narrow.length) {
      for (const index of open) widths[index] = natural[index] * scale
      break
    }
    for (const index of narrow) {
      widths[index] = min
      remaining -= min
    }
    open = open.filter((index) => !narrow.includes(index))
  }
  return roundToTotal(widths, available)
}

export type InlineSegment =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'strike'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string; bold?: boolean; code?: boolean }
  | { type: 'image'; alt: string; src: string }

function pushText(out: InlineSegment[], chunk: string) {
  if (!chunk) return
  const last = out.at(-1)
  if (last?.type === 'text') last.text += chunk
  else out.push({ type: 'text', text: chunk })
}

function findInlineClose(text: string, marker: string, from: number): number {
  const nl = text.indexOf('\n', from)
  const limit = nl === -1 ? text.length : nl
  const close = text.indexOf(marker, from)
  if (close === -1 || close >= limit || close === from) return -1
  return close
}

export function parseInline(text: string): InlineSegment[] {
  const out: InlineSegment[] = []
  let index = 0
  while (index < text.length) {
    const ch = text[index]!

    // 1. 行内代码优先级最高，内部标记不做二次解析。
    if (ch === '`') {
      const close = findInlineClose(text, '`', index + 1)
      if (close > index + 1) {
        out.push({ type: 'code', text: text.slice(index + 1, close) })
        index = close + 1
        continue
      }
      pushText(out, ch)
      index++
      continue
    }

    // 2. 行内图片 ![alt](src)
    if (ch === '!' && text[index + 1] === '[') {
      const parsed = matchBracketDestination(text, index + 1)
      if (parsed) {
        const src = parseMarkdownDestination(parsed.dest)
        if (src) {
          out.push({ type: 'image', alt: parsed.label, src })
          index = parsed.end
          continue
        }
      }
      pushText(out, ch)
      index++
      continue
    }

    // 3. 链接 [label](href)（含 [`code`](href)、[**bold**](href)）
    if (ch === '[') {
      const parsed = matchBracketDestination(text, index)
      if (parsed) {
        const href = parseMarkdownDestination(parsed.dest)
        if (href) {
          let label = parsed.label || href
          let bold = false
          let code = false
          if (label.startsWith('**') && label.endsWith('**') && label.length > 4) {
            label = label.slice(2, -2)
            bold = true
          }
          if (label.startsWith('`') && label.endsWith('`') && label.length > 2) {
            label = label.slice(1, -1)
            code = true
          }
          out.push({
            type: 'link',
            text: label,
            href,
            ...(bold ? { bold: true } : {}),
            ...(code ? { code: true } : {}),
          })
          index = parsed.end
          continue
        }
      }
      pushText(out, ch)
      index++
      continue
    }

    // 4. 加粗 **text**（内部若含链接或行内代码，继续解析为加粗链接/代码，不裸露原始 Markdown）
    if (ch === '*' && text[index + 1] === '*') {
      const close = findInlineClose(text, '**', index + 2)
      if (close > index + 2) {
        const inner = text.slice(index + 2, close)
        if (!inner.includes('*')) {
          if (inner.includes('](') || inner.includes('`')) {
            for (const nested of parseInline(inner)) {
              if (nested.type === 'text') out.push({ type: 'bold', text: nested.text })
              else if (nested.type === 'link') out.push({ ...nested, bold: true })
              else out.push(nested)
            }
          } else {
            out.push({ type: 'bold', text: inner })
          }
          index = close + 2
          continue
        }
      }
      pushText(out, '**')
      index += 2
      continue
    }

    // 5. 删除线 ~~text~~
    if (ch === '~' && text[index + 1] === '~') {
      const close = findInlineClose(text, '~~', index + 2)
      if (close > index + 2) {
        out.push({ type: 'strike', text: text.slice(index + 2, close) })
        index = close + 2
        continue
      }
      pushText(out, '~~')
      index += 2
      continue
    }

    // 6. 斜体 *text*（首尾不能紧贴空白，避免把孤立 * 或乘号误判为斜体）
    if (ch === '*' && text[index + 1] && text[index + 1] !== ' ' && text[index + 1] !== '\n' && text[index + 1] !== '*') {
      const close = findInlineClose(text, '*', index + 1)
      if (close > index + 1 && text[close - 1] !== ' ' && text[close + 1] !== '*') {
        out.push({ type: 'italic', text: text.slice(index + 1, close) })
        index = close + 1
        continue
      }
      pushText(out, ch)
      index++
      continue
    }

    pushText(out, ch)
    index++
  }
  return out
}

/* ───────────── 本地图片与链接识别（对齐桌面 markdownImages / InlineImageGallery） ───────────── */

const RASTER_IMAGE_EXT = /\.(?:png|jpe?g|gif|webp|avif|bmp)$/i
const DISALLOWED_PATH_CHARS = /[\x00-\x1f\x7f*?{$]/

export function isRasterImagePath(value: string): boolean {
  const withoutSuffix = value.trim().split('#')[0]!.split('?')[0]!
  return RASTER_IMAGE_EXT.test(withoutSuffix)
}

export function basenameOfPath(value: string): string {
  const clean = value.replace(/\\/g, '/').split('#')[0]!.split('?')[0]!.replace(/\/+$/, '')
  return clean.split('/').filter(Boolean).at(-1) ?? clean
}

/**
 * 把 Markdown 里的本地路径或 `file://` URL 规整成服务端可校验的路径；
 * 拒绝远端 URL、UNC 路径、含通配符/控制字符的模板路径和损坏的百分号转义。
 */
export function normalizeLocalMediaPath(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (/^file:\/\//i.test(trimmed)) {
    const withoutScheme = trimmed.replace(/^file:\/\/(?:localhost)?/i, '')
    if (!withoutScheme.startsWith('/')) return null
    const withoutSuffix = withoutScheme.split('#')[0]!.split('?')[0]!
    let decoded = withoutSuffix
    try {
      decoded = decodeURIComponent(withoutSuffix)
    } catch {
      return null
    }
    if (!decoded || decoded.startsWith('//') || /^\/?\\\\/.test(decoded)) return null
    const local = decoded.replace(/^\/(?=[A-Za-z]:[\\/])/, '')
    return !local || DISALLOWED_PATH_CHARS.test(local) ? null : local
  }
  // 拒绝 http(s): / data: / javascript: 等其他 scheme，但保留 Windows 盘符 C:\...
  if (!/^[A-Za-z]:[\\/]/.test(trimmed) && /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null
  if (trimmed.startsWith('//') || trimmed.startsWith('\\\\') || trimmed.startsWith('#')) return null
  const withoutSuffix = trimmed.split('#')[0]!.split('?')[0]!
  let decoded = withoutSuffix
  try {
    decoded = decodeURIComponent(withoutSuffix)
  } catch {
    // 非 `file://` 本地路径可能包含字面量 `%`（如 `100%_pass.png`），解码失败时保留原文。
    decoded = withoutSuffix
  }
  if (!decoded || decoded.startsWith('//') || /^\/?\\\\/.test(decoded)) return null
  const local = decoded.replace(/^\/(?=[A-Za-z]:[\\/])/, '')
  return !local || DISALLOWED_PATH_CHARS.test(local) ? null : local
}

export function sessionMediaImageUrl(sessionId: string | undefined, rawSrc: string): string | null {
  if (!sessionId) return null
  const local = normalizeLocalMediaPath(rawSrc)
  if (!local || !isRasterImagePath(local)) return null
  return `/api/sessions/${encodeURIComponent(sessionId)}/media-image?path=${encodeURIComponent(local)}`
}

export function isLocalFileHref(href: string): boolean {
  const trimmed = href.trim()
  if (/^file:\/\//i.test(trimmed)) return true
  if (/^(?:~\/|\/|[A-Za-z]:[\\/])/.test(trimmed) && !trimmed.startsWith('//')) return true
  return false
}

export type ClassifiedMarkdownLink =
  | { kind: 'web'; url: string }
  | { kind: 'local-image'; path: string; name: string }
  | { kind: 'local-file'; path: string; name: string }
  | { kind: 'other' }

export function classifyMarkdownLink(href: string): ClassifiedMarkdownLink {
  const trimmed = href.trim()
  if (/^(?:https?:\/\/|mailto:)/i.test(trimmed)) {
    return { kind: 'web', url: trimmed }
  }
  if (isLocalFileHref(trimmed)) {
    const local = normalizeLocalMediaPath(trimmed)
    if (!local) return { kind: 'other' }
    const name = basenameOfPath(local)
    if (isRasterImagePath(local)) return { kind: 'local-image', path: local, name }
    return { kind: 'local-file', path: local, name }
  }
  // 相对路径（如 `screenshots/01.png` 或 `src/app.ts`），不含其他协议前缀。
  if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed) && !trimmed.startsWith('#') && !trimmed.startsWith('//')) {
    const local = normalizeLocalMediaPath(trimmed)
    if (!local) return { kind: 'other' }
    const name = basenameOfPath(local)
    if (isRasterImagePath(local)) return { kind: 'local-image', path: local, name }
    if (/[./\\]/.test(local)) return { kind: 'local-file', path: local, name }
  }
  return { kind: 'other' }
}

const IMAGE_PATH_IN_TEXT_RE =
  /<(file:\/\/[^<>\r\n]+?\.(?:png|jpe?g|gif|webp|avif|bmp))(?:[?#][^<>\r\n]*)?>|(?:^|[\s`"'(])(file:\/\/[^\s`"')<>?*{$]+\.(?:png|jpe?g|gif|webp|avif|bmp))(?![A-Za-z0-9_])|(?:^|[\s`"'(])((?:~\/|[A-Za-z]:[\\/]|\/)[^\s`"')<>*?{$%]+\.(?:png|jpe?g|gif|webp|avif|bmp))(?![A-Za-z0-9_])/gim

export type LocalImageRef = { path: string; name: string; url: string }

/** 去掉围栏代码块和行内代码，避免把代码示例里的 `/assets/logo.png` 误判为本地截图。 */
function stripMarkdownCode(source: string): string {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const kept: string[] = []
  let inFence = false
  let fenceClose: RegExp | null = null
  for (const line of lines) {
    if (!inFence) {
      const fence = line.match(/^\s*(`{3,}|~{3,})/)
      if (fence) {
        inFence = true
        const ch = fence[1]![0]!
        fenceClose = new RegExp(`^\\s*${ch}{${fence[1]!.length},}\\s*$`)
        continue
      }
      kept.push(line.replace(/`[^`\n]+`/g, ' '))
    } else if (fenceClose?.test(line)) {
      inFence = false
      fenceClose = null
    }
  }
  return kept.join('\n')
}

/**
 * 提取文本里提到的本地光栅图片路径（`file:///...png`、`/Users/...png`、`~/...png`）。
 * `excludePaths` 用于跳过正文里已经由 `![alt](...)` 原位渲染的图片，避免重复显示。
 */
export function extractLocalImageRefs(
  text: string,
  sessionId: string | undefined,
  excludePaths?: ReadonlySet<string>,
  options: { stripCode?: boolean } = {}
): LocalImageRef[] {
  if (!sessionId || !text) return []
  const scanText = options.stripCode === false ? text : stripMarkdownCode(text)
  const refs: LocalImageRef[] = []
  const seen = new Set<string>(excludePaths)
  const regex = new RegExp(IMAGE_PATH_IN_TEXT_RE.source, IMAGE_PATH_IN_TEXT_RE.flags)
  let match: RegExpExecArray | null
  while ((match = regex.exec(scanText)) !== null) {
    const raw = match[1] ?? match[2] ?? match[3]
    if (!raw) continue
    const local = normalizeLocalMediaPath(raw)
    if (!local || !isRasterImagePath(local) || seen.has(local)) continue
    const url = sessionMediaImageUrl(sessionId, local)
    if (!url) continue
    seen.add(local)
    refs.push({ path: local, name: basenameOfPath(local), url })
  }
  return refs
}

/** 收集正文块里已经由 `![alt](src)` 嵌入的图片路径，供去重。 */
export function collectEmbeddedImagePaths(blocks: readonly MarkdownBlock[]): Set<string> {
  const paths = new Set<string>()
  const add = (src: string) => {
    const local = normalizeLocalMediaPath(src)
    if (local && isRasterImagePath(local)) paths.add(local)
  }
  const scanInline = (text: string) => {
    if (!text.includes('![')) return
    for (const seg of parseInline(text)) {
      if (seg.type === 'image') add(seg.src)
    }
  }
  for (const block of blocks) {
    if (block.type === 'image') add(block.src)
    else if (block.type === 'paragraph' || block.type === 'heading' || block.type === 'quote' || block.type === 'callout')
      scanInline(block.text)
    else if (block.type === 'list') block.items.forEach((item) => scanInline(item.text))
  }
  return paths
}
