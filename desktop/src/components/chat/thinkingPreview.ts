const THINKING_PREVIEW_MAX_CHARS = 160
/** A short line ending in a colon is a heading for what comes after it. */
const THINKING_OPENER_MAX_CHARS = 24

function cleanThinkingLines(content: string): string[] {
  const lines: string[] = []
  for (const rawLine of content.split('\n')) {
    const line = rawLine
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replace(/^[-*+]\s+/, '')
      .replace(/^>\s*/, '')
      .replace(/^\d+\.\s+/, '')
      .trim()
    if (!line || line === '---') continue
    lines.push(line)
  }
  return lines
}

/**
 * One line of reasoning for a collapsed thinking row or live progress header,
 * stripped of markdown syntax. Follows the tail while streaming so the reader
 * sees what the model is thinking now, and settles onto the opening line once
 * complete (skipping bare headings ending with a colon).
 */
export function thinkingPreview(content: string, options: { streaming?: boolean } = {}): string {
  const lines = cleanThinkingLines(content)
  if (lines.length === 0) return ''

  const picked = options.streaming
    ? lines[lines.length - 1]!
    : pickSettledPreviewLine(lines)

  return picked.length > THINKING_PREVIEW_MAX_CHARS
    ? `${picked.slice(0, THINKING_PREVIEW_MAX_CHARS)}…`
    : picked
}

/**
 * Last `maxLines` non-empty cleaned lines of a live thinking block for the
 * collapsed V1-A two-row cascade preview under standalone `ThinkingBlock`.
 */
export function thinkingTailLines(content: string, maxLines = 2): string[] {
  if (maxLines <= 0) return []
  const lines = cleanThinkingLines(content)
  if (lines.length === 0) return []
  return lines.slice(-maxLines).map((line) => (
    line.length > THINKING_PREVIEW_MAX_CHARS
      ? `${line.slice(0, THINKING_PREVIEW_MAX_CHARS)}…`
      : line
  ))
}

function pickSettledPreviewLine(lines: string[]): string {
  const first = lines[0]!
  const isBareHeading = first.length <= THINKING_OPENER_MAX_CHARS && /[:：]$/.test(first)
  return isBareHeading ? lines[1] ?? first : first
}
