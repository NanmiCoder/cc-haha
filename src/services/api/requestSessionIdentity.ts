import { createHash } from 'crypto'

// UUID URL namespace, used only when the root session identifier is not a UUID.
const URL_NAMESPACE = '6ba7b811-9dad-11d1-80b4-00c04fd430c8'
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Query sources that belong to the main conversation's context trajectory or
 * intentionally fork its full prompt prefix to hit the main prompt cache.
 *
 * Everything else (classifiers like `auto_mode`, small Haiku helpers, token
 * counts, subagents, server-side title/voice/auto-question calls) carries a
 * much smaller, unrelated prompt. Sharing the main `session_id` with those
 * calls makes session-tracking gateways (e.g. Magpie) see sharp token drops on
 * every tool turn, miscounting them as compactions and diluting prompt cache
 * hit rate, and can collide session-keyed prompt caches upstream (#2073).
 */
const MAIN_SESSION_QUERY_SOURCES = new Set<string>([
  'sdk',
  'repl_main_thread',
  'compact',
  // Forked agents that reuse the parent's full cacheSafeParams prefix.
  'session_memory',
  'extract_memories',
  'prompt_suggestion',
  'speculation',
  'side_question',
  'prompt_optimize',
])

export function isMainSessionQuerySource(querySource: string | undefined): boolean {
  const normalized = querySource?.trim()
  if (!normalized) return true
  return (
    MAIN_SESSION_QUERY_SOURCES.has(normalized) ||
    normalized.startsWith('repl_main_thread:')
  )
}

/**
 * Derives a deterministic RFC 4122 UUIDv5 scoped to a root session and sub-stream
 * (e.g. `agent:<id>` or `aux:auto_mode`). Keeping the derived ID deterministic
 * per `(rootSessionId, scope)` preserves prompt-cache affinity across repeated
 * requests of the same subagent or classifier while keeping them separate from
 * the main conversation session.
 */
export function deriveScopedSessionId(rootSessionId: string, scope: string): string {
  const sessionId = rootSessionId.trim()
  const normalizedScope = scope.trim()
  if (!sessionId || !normalizedScope) return sessionId

  const uuidRoot = UUID_PATTERN.test(sessionId)
  const namespace = uuidRoot ? sessionId : URL_NAMESPACE
  const name = uuidRoot
    ? normalizedScope
    : JSON.stringify(['cc-haha', sessionId, normalizedScope])

  const bytes = createHash('sha1')
    .update(Buffer.from(namespace.replaceAll('-', ''), 'hex'))
    .update(name, 'utf8')
    .digest()
    .subarray(0, 16)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function resolveOutboundSessionId({
  rootSessionId,
  querySource,
  agentId,
}: {
  rootSessionId: string
  querySource?: string
  agentId?: string
}): string {
  const trimmedRoot = rootSessionId.trim()
  if (!trimmedRoot) return rootSessionId

  const trimmedAgentId = agentId?.trim()
  if (trimmedAgentId) {
    return deriveScopedSessionId(trimmedRoot, `agent:${trimmedAgentId}`)
  }

  if (isMainSessionQuerySource(querySource)) {
    return trimmedRoot
  }

  return deriveScopedSessionId(trimmedRoot, `aux:${querySource!.trim()}`)
}
