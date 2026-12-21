import type { ActivityTruncatedField, ActivityTruncatedFields, UIMessage } from '../types/chat'

const messageBytes = new WeakMap<UIMessage, number>()

const ACTIVITY_TEXT_FIELDS: readonly ActivityTruncatedField[] = ['prompt', 'result', 'summary', 'description']
export const ACTIVITY_FIELD_MAX_CHARS = 16 * 1024

function detachString(value: string): string {
  // V8 substrings may retain the entire source string's backing storage.
  // Round-trip only the bounded slice so the preview owns its small buffer.
  return new TextDecoder().decode(new TextEncoder().encode(value))
}

function safeSliceEnd(value: string, end: number): number {
  let safeEnd = Math.max(0, Math.min(end, value.length))
  if (safeEnd > 0 && safeEnd < value.length) {
    const prev = value.charCodeAt(safeEnd - 1)
    if (prev >= 0xd800 && prev <= 0xdbff) safeEnd -= 1
  }
  return safeEnd
}

function findUnclosedCodeFence(text: string): string | null {
  let openFenceChar: '`' | '~' | null = null
  let openFenceLen = 0
  const lines = text.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.replace(/^[ \t]{0,3}/, '')
    if (!openFenceChar) {
      const match = trimmed.match(/^(`{3,}|~{3,})(.*)$/)
      if (!match) continue
      const marker = match[1]!
      const info = match[2] ?? ''
      if (marker[0] === '`' && info.includes('`')) continue
      openFenceChar = marker[0] as '`' | '~'
      openFenceLen = marker.length
    } else {
      const closeMatch = trimmed.match(/^(`{3,}|~{3,})[ \t]*$/)
      if (closeMatch && closeMatch[1]![0] === openFenceChar && closeMatch[1]!.length >= openFenceLen) {
        openFenceChar = null
        openFenceLen = 0
      }
    }
  }
  return openFenceChar ? openFenceChar.repeat(openFenceLen) : null
}

function isMarkdownTableLine(line: string): boolean {
  const trimmed = line.trim()
  if (!trimmed) return false
  return trimmed.startsWith('|') || trimmed.includes(' | ')
}

function isSentenceOrClauseStop(char: string): boolean {
  return char === '。' || char === '！' || char === '？' || char === '；' || char === '，' || char === '、'
}

export function copyChatPreview(value: string, maxChars: number, tail = false): string {
  if (maxChars <= 0) return ''
  if (value.length <= maxChars) return value
  const slice = tail ? value.slice(-maxChars) : value.slice(0, safeSliceEnd(value, maxChars))
  return detachString(slice)
}

/**
 * Truncate an activity text field to stay within `maxChars` UTF-16 code units
 * without silently breaking Markdown tables/code fences or surrogate pairs.
 */
export function truncateActivityPreview(value: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (value.length <= maxChars) return value
  if (maxChars === 1) return '…'

  const rawLimit = safeSliceEnd(value, maxChars - 1)
  const rawPrefix = value.slice(0, rawLimit)
  const openFence = findUnclosedCodeFence(rawPrefix)

  if (openFence) {
    const closingSuffix = `\n${openFence}\n\n…`
    if (maxChars > closingSuffix.length + 1) {
      const codeLimit = safeSliceEnd(value, maxChars - closingSuffix.length)
      const lastNewline = value.lastIndexOf('\n', codeLimit)
      const cut = lastNewline >= Math.floor(codeLimit * 0.5) ? lastNewline : codeLimit
      const candidate = value.slice(0, cut).trimEnd()
      if (candidate.length > 0) {
        const stillOpenFence = findUnclosedCodeFence(candidate)
        if (stillOpenFence) {
          const suffix = `\n${stillOpenFence}\n\n…`
          if (candidate.length + suffix.length <= maxChars) {
            return `${detachString(candidate)}${suffix}`
          }
        } else if (candidate.length + 3 <= maxChars) {
          return `${detachString(candidate)}\n\n…`
        }
      }
    }
  }

  if (maxChars >= 5) {
    const blockLimit = safeSliceEnd(value, maxChars - 3)
    const lastNewline = value.lastIndexOf('\n', blockLimit)
    if (lastNewline > 0) {
      const partialLine = value.slice(lastNewline + 1, rawLimit)
      const snapRatio = isMarkdownTableLine(partialLine) ? 0.3 : 0.65
      if (lastNewline >= Math.floor(blockLimit * snapRatio)) {
        const snapped = value.slice(0, lastNewline).trimEnd()
        if (snapped.length > 0 && snapped.length + 3 <= maxChars && !findUnclosedCodeFence(snapped)) {
          return `${detachString(snapped)}\n\n…`
        }
      }
    }
  }

  const minBoundary = Math.floor(rawLimit * 0.8)
  let cut = rawLimit
  for (let index = rawLimit - 1; index >= minBoundary; index -= 1) {
    const char = value[index]!
    if (char === ' ' || char === '\t' || char === '\n') {
      cut = index
      break
    }
    if (isSentenceOrClauseStop(char)) {
      cut = index + 1
      break
    }
  }
  const snapped = value.slice(0, safeSliceEnd(value, cut)).trimEnd()
  const finalPrefix = snapped.length > 0 ? snapped : rawPrefix
  return `${detachString(finalPrefix)}…`
}

/**
 * Max-min fair (water-filling) per-field character limit across populated
 * activity fields. Short and absent fields never waste budget that longer
 * `result` fields can use, while total retained characters stay strictly
 * within `totalBudget`.
 */
function computeWaterFillLimit(lengths: number[], totalBudget: number, perFieldCap: number): number {
  if (lengths.length === 0) return perFieldCap
  if (totalBudget <= 0) return 0
  let cappedSum = 0
  for (const length of lengths) cappedSum += Math.min(length, perFieldCap)
  if (cappedSum <= totalBudget) return perFieldCap

  const sorted = [...lengths].sort((a, b) => a - b)
  let remainingBudget = totalBudget
  for (let index = 0; index < sorted.length; index += 1) {
    const remainingFields = sorted.length - index
    const fairShare = Math.floor(remainingBudget / remainingFields)
    const length = sorted[index]!
    if (length <= fairShare) {
      remainingBudget -= length
    } else {
      return Math.min(perFieldCap, fairShare)
    }
  }
  return perFieldCap
}

/** Estimate retention without serializing or modifying an operational payload. */
export function retainedMessageBytes(message: UIMessage): number {
  const cached = messageBytes.get(message)
  if (cached !== undefined) return cached
  let bytes = 256
  const pending: unknown[] = [message]
  const seen = new Set<object>()
  while (pending.length) {
    const value = pending.pop()
    if (typeof value === 'string') bytes += value.length * 2
    else if (value && typeof value === 'object') {
      if (seen.has(value)) continue
      seen.add(value)
      bytes += 64
      for (const [key, child] of Object.entries(value)) {
        bytes += 32 + key.length * 2
        pending.push(child)
      }
    } else bytes += 8
  }
  messageBytes.set(message, bytes)
  return bytes
}

/**
 * Transcript rows are never evicted from a mounted timeline. The server bounds
 * history by bytes; a text preview is not a valid replacement for a row that
 * feeds replay matching, image/diff rendering, copy and rewind.
 */
export const CHAT_TERMINAL_ACTIVITY_MAX_PER_SESSION = 500
export const CHAT_TERMINAL_ACTIVITY_MAX_TOTAL = 4000
const activityCache = new WeakMap<object, {
  budget: number
  terminalLimit: number
  result: object
  evicted: boolean
}>()

export function didBoundActivityEvict(records: object | undefined): boolean {
  if (!records) return false
  return activityCache.get(records)?.evicted === true
}

// UI projections retain every active lifecycle, plus recent terminal evidence.
// Runtime/provider input and pending permission requests live elsewhere.
export function boundActivityText<T extends object>(
  records: Record<string, T> | undefined,
  budget: number,
  terminalLimit = CHAT_TERMINAL_ACTIVITY_MAX_PER_SESSION,
): Record<string, T> | undefined {
  if (!records) return records
  const cached = activityCache.get(records)
  if (cached?.budget === budget && cached.terminalLimit === terminalLimit) return cached.result as Record<string, T>
  const entries = Object.entries(records)
  const terminal = entries.filter(([, entry]) => {
    const status = (entry as Record<string, unknown>).status
    return status === 'completed' || status === 'failed' || status === 'stopped'
  })
  let result = records
  let evicted = cached?.result === records && cached.evicted
  if (terminal.length > terminalLimit) {
    function time(entry: T): number {
      const value = entry as Record<string, unknown>
      const timestamp = value.updatedAt ?? value.timestamp ?? value.startedAt
      const parsed = typeof timestamp === 'number' ? timestamp : typeof timestamp === 'string' ? Date.parse(timestamp) : 0
      return Number.isFinite(parsed) ? parsed : 0
    }
    // Stable sort keeps insertion order for bookends without timestamps.
    terminal.sort((a, b) => time(a[1]) - time(b[1]))
    const dropped = new Set(terminal.slice(0, terminal.length - terminalLimit).map(([id]) => id))
    result = Object.fromEntries(entries.filter(([id]) => !dropped.has(id)))
    evicted = true
  }
  const retained = result === records ? entries : Object.entries(result)
  const fieldLengths: number[] = []
  for (const [, entry] of retained) {
    const record = entry as Record<string, unknown>
    for (const field of ACTIVITY_TEXT_FIELDS) {
      const value = record[field]
      if (typeof value === 'string' && value.length > 0) {
        fieldLengths.push(value.length)
      }
    }
  }
  const totalCharBudget = Math.max(0, Math.floor(budget / 2))
  const maxChars = computeWaterFillLimit(fieldLengths, totalCharBudget, ACTIVITY_FIELD_MAX_CHARS)
  for (const [id, entry] of retained) {
    let next = entry
    let truncatedFields: ActivityTruncatedFields | undefined
    for (const field of ACTIVITY_TEXT_FIELDS) {
      const value = (entry as Record<string, unknown>)[field]
      if (typeof value !== 'string' || value.length <= maxChars) continue
      if (next === entry) {
        next = { ...entry }
        const existing = (entry as { truncatedFields?: ActivityTruncatedFields }).truncatedFields
        truncatedFields = existing ? { ...existing } : {}
      }
      const target = next as Record<string, unknown>
      target[field] = truncateActivityPreview(value, maxChars)
      truncatedFields![field] = true
    }
    if (next === entry) continue
    ;(next as Record<string, unknown>).truncatedFields = truncatedFields
    if (result === records) result = { ...records }
    result[id] = next
  }
  const memo = { budget, terminalLimit, result, evicted }
  activityCache.set(records, memo)
  activityCache.set(result, memo)
  return result
}
