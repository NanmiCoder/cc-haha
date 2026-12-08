/**
 * Tracks the span over which a single API response was emitting tokens.
 *
 * Tokens/sec is only meaningful as `output_tokens / decode_ms` when the denominator excludes the
 * prefill wait and every tool round-trip. So the span opens at the first *generated* delta rather
 * than at request start, and it closes when the stream terminates — the same measurement the
 * session projections make host-side in DeepSeek Harness.
 *
 * A stream that ends without `message_stop` reports 0, meaning "unknown", not "instant": the
 * response was truncated, and a partial span would both understate the rate the model was
 * actually running at and invite a caller to divide by a number that describes nothing.
 */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null
}

function hasNonEmptyString(value: unknown): boolean {
  return typeof value === 'string' && value.length > 0
}

/**
 * Whether an Anthropic-shaped SSE event carries the model's first real output token for TTFT
 * measurement (mirroring DeepSeek Harness's `isTokenDelta` across text, reasoning, and tool calls).
 *
 * Protocol envelopes (`message_start`, `ping`, empty role/block starts, `message_delta`,
 * `message_stop`) return false: proxies such as OpenAI Responses emit `message_start` on
 * `response.created` long before prefill finishes.
 */
export function isFirstTokenStreamEvent(event: unknown): boolean {
  const raw = asRecord(event)
  if (!raw || typeof raw.type !== 'string') return false

  if (raw.type === 'content_block_delta') {
    const delta = asRecord(raw.delta)
    if (!delta || typeof delta.type !== 'string') return false
    switch (delta.type) {
      case 'text_delta':
        return hasNonEmptyString(delta.text)
      case 'thinking_delta':
        return hasNonEmptyString(delta.thinking)
      case 'input_json_delta':
        return hasNonEmptyString(delta.partial_json)
      case 'connector_text_delta':
        return hasNonEmptyString(delta.connector_text)
      default:
        return false
    }
  }

  if (raw.type === 'content_block_start') {
    const block = asRecord(raw.content_block)
    if (!block || typeof block.type !== 'string') return false
    switch (block.type) {
      // Name-bearing tool calls count as first output even for zero-argument tools that emit
      // no non-empty input_json_delta.
      case 'tool_use':
      case 'server_tool_use':
        return hasNonEmptyString(block.name)
      // Encrypted reasoning items (e.g. OpenAI Codex OAuth) arrive as redacted_thinking blocks
      // without streaming thinking_delta events.
      case 'redacted_thinking':
        return hasNonEmptyString(block.data)
      // Defensive: some SDK/gateway paths inline initial text or thinking on content_block_start.
      case 'text':
        return hasNonEmptyString(block.text)
      case 'thinking':
        return hasNonEmptyString(block.thinking)
      default:
        return false
    }
  }

  return false
}

export class StreamDecodeSpan {
  private firstContentDeltaAt: number | null = null

  /** Call at the top of each attempt — a retried request starts a fresh span. */
  reset(): void {
    this.firstContentDeltaAt = null
  }

  /**
   * Record one stream event.
   *
   * `isFirstContentDelta` is the watchdog's transition flag, which is exactly "the first token
   * was generated"; the span needs no inspection of its own.
   */
  record(isFirstContentDelta: boolean, now: number): void {
    if (isFirstContentDelta && this.firstContentDeltaAt === null) {
      this.firstContentDeltaAt = now
    }
  }

  /** Milliseconds since the first generated delta, or 0 when no span ever opened. */
  elapsedMs(now: number): number {
    if (this.firstContentDeltaAt === null) return 0
    return Math.max(0, now - this.firstContentDeltaAt)
  }
}
