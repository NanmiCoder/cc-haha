/**
 * Session-level token accounting for the context panel.
 *
 * The four buckets the CLI reports are disjoint: `input_tokens` never includes cached tokens, so
 * summing them counts each token exactly once. (Providers whose wire format folds cache hits into
 * the prompt total are adapted on the way in — see `src/server/proxy/transform/usage.ts`.)
 *
 * The headline number is *new* tokens (uncached input + output), not every cache hit replayed
 * across a long agent loop. Counting cache reads as spend made a 270k-window session look like
 * 40M "total tokens" — the same prompt billed once per tool round.
 */

export type SessionUsageLike = {
  totalInputTokens: number
  totalOutputTokens: number
  totalCacheReadInputTokens: number
  totalCacheCreationInputTokens: number
  totalDecodeDuration?: number
  totalAPIDuration?: number
  totalTtftDuration?: number
  totalTtftCount?: number
  lastTtftDuration?: number | null
}

export type SessionUsageMetrics = {
  /**
   * Uncached input + output. Cache hits are not spend — they are the same prompt seen again —
   * so they stay out of this number.
   */
  totalTokens: number
  /** Prompt-side tokens only: the denominator a cache hit rate is meaningful against. */
  promptTokens: number
  cachedTokens: number
  /** `null` when the session has sent no prompt tokens yet. */
  cacheHitRate: number | null
  /**
   * Output tokens over API wall-clock. `null` when no API duration was reported.
   * Decode-only spans exclude TTFT and read as a peak the user never felt.
   */
  tokensPerSecond: number | null
  /**
   * Mean time to first token in milliseconds across timed requests (`totalTtftDuration / totalTtftCount`).
   * `null` when no request reported a first-token measurement (transcript-only restore,
   * non-streaming fallback, or older runtime omitting `totalTtftCount`).
   */
  avgTtftMs: number | null
  /** Most recent timed request's TTFT in milliseconds, or `null` when unreported. */
  lastTtftMs: number | null
  /** Number of timed requests included in `avgTtftMs`. */
  ttftCount: number
}

function finite(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

function nonNegativeFinite(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * Derives the panel's headline numbers.
 *
 * `tokensPerSecond` divides output tokens by the time the API was actually running, including
 * prefill. A caller that only has a transcript (no API duration) gets `null` rather than a rate
 * computed against wall clock that includes `Bash`.
 *
 * `avgTtftMs` averages first-token wait across `totalTtftCount` measured requests so a long
 * multi-step agent loop never presents a cumulative multi-request sum as one response's TTFT.
 */
export function deriveSessionUsageMetrics(usage: SessionUsageLike): SessionUsageMetrics {
  const input = finite(usage.totalInputTokens)
  const output = finite(usage.totalOutputTokens)
  const cacheRead = finite(usage.totalCacheReadInputTokens)
  const cacheWrite = finite(usage.totalCacheCreationInputTokens)
  const apiMs = finite(usage.totalAPIDuration)
  const rawTtftCount = finite(usage.totalTtftCount)
  const ttftCount = rawTtftCount > 0 ? Math.floor(rawTtftCount) : 0
  const ttftTotalMs = nonNegativeFinite(usage.totalTtftDuration)
  const lastTtftMs = nonNegativeFinite(usage.lastTtftDuration)

  const promptTokens = input + cacheRead + cacheWrite
  return {
    totalTokens: input + output,
    promptTokens,
    cachedTokens: cacheRead,
    cacheHitRate: promptTokens > 0 ? cacheRead / promptTokens : null,
    tokensPerSecond: apiMs > 0 && output > 0 ? output / (apiMs / 1000) : null,
    avgTtftMs: ttftCount > 0 && ttftTotalMs !== null ? ttftTotalMs / ttftCount : null,
    lastTtftMs: ttftCount > 0 ? lastTtftMs : null,
    ttftCount,
  }
}

/**
 * Formats a cache hit rate without ever rounding a partial hit up to a flat 100%.
 *
 * A session at 99.96% is *not* fully cached, and printing "100%" would tell the user something
 * false about both their bill and their prompt stability. Widening the precision is the honest
 * fix; only a rate that is exactly 1 renders as 100%.
 */
export function formatCacheHitRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return '0%'
  if (rate >= 1) return '100%'
  const percent = rate * 100
  const oneDecimal = percent.toFixed(1)
  if (oneDecimal !== '100.0') return `${oneDecimal}%`
  const twoDecimals = percent.toFixed(2)
  // 99.995% and up still rounds to 100.00; floor it so the maximum shown below
  // a true hit is visibly below a true hit.
  return twoDecimals === '100.00' ? '99.99%' : `${twoDecimals}%`
}

/** `100`, `42`, `9.4` — one decimal only while the number is small enough to need it. */
export function formatTokensPerSecond(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '--'
  return value >= 10 ? `${Math.round(value)}` : `${value.toFixed(1)}`
}

/**
 * Formats a time-to-first-token reading compactly for the context stat grid:
 * `380ms` under a second, `1.2s` / `12.4s` under a minute, `1m5s` from there on.
 * Boundary values promote cleanly so `999.6ms` never prints as `1000ms` and `59.96s` never prints
 * as `60.0s`.
 */
export function formatTtftMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '--'
  const roundedMs = Math.round(ms)
  if (roundedMs < 1_000) return `${roundedMs}ms`
  const tenths = Math.round(roundedMs / 100)
  if (tenths < 600) return `${(tenths / 10).toFixed(1)}s`
  const totalSeconds = Math.round(roundedMs / 1_000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}m${seconds}s`
}

/** `1.2M`, `375K`, `812` — compact enough for a stat row, never a lie about magnitude. */
export function formatCompactTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0'
  if (value < 1_000) return `${Math.round(value)}`
  const thousands = value / 1_000
  const decimals = thousands >= 100 ? 0 : 1
  // Rounding can push a value just under the next unit up to a full thousand of the smaller one
  // (999_949 reads as "1000K"); promote it so the row never shows four digits of a smaller unit.
  if (Number(thousands.toFixed(decimals)) >= 1_000) {
    return `${(value / 1_000_000).toFixed(1)}M`
  }
  return `${thousands.toFixed(decimals)}K`
}
