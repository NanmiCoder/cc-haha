/**
 * Resolves the upstream request headers a preset declares for a gateway.
 *
 * Some gateways require the client to identify itself. OpenCode Go, for example,
 * refuses every request with `400 MissingSessionID` unless a stable per-
 * conversation id is sent in `x-opencode-session`, and asks clients to send their
 * own User-Agent rather than a generic HTTP-library name. Both are static except
 * for the per-conversation id, which the proxy already receives from the CLI as
 * `x-claude-code-session-id`.
 *
 * The template lives on the preset (data), never on the saved provider, so it
 * ships with the app version and needs no migration or edit-form control.
 */

import { CLAUDE_CODE_SYSPROMPT_PREFIX } from '../../constants/claudeCodeCompatibility.js'
import { getCcHahaVersion, getClaudeCliUserAgent } from '../../utils/userAgent.js'

export const UPSTREAM_SESSION_ID_PLACEHOLDER = '$SESSION_ID'
export const UPSTREAM_VERSION_PLACEHOLDER = '$VERSION'

/**
 * The client identity the CLI itself sends with every model request.
 *
 * "Test connection" and "fetch models" go straight to the upstream, so without
 * it they arrive as `Bun/x.y.z`. A gateway that only serves programming clients
 * (xingchiapi, agentrouter) refuses that with 403 while chat, which the CLI
 * sends, works fine. A preset's own headers are applied on top of these.
 */
export function probeClientHeaders(): Record<string, string> {
  return { 'User-Agent': getClaudeCliUserAgent(), 'x-app': 'cli' }
}

/**
 * The system block that names the CLI as the client, as the head of a real
 * request's system prompt does. xingchiapi's Claude models check the body for
 * it too: a `claude-cli/` User-Agent alone is still refused (2026-12-01). Only
 * this plain prefix is sent — the billing attribution block that precedes it
 * in a real request carries a per-request client-verification token that a
 * probe has no business inventing.
 */
export function probeSystemBlocks(): Array<{ type: 'text'; text: string }> {
  return [{ type: 'text', text: CLAUDE_CODE_SYSPROMPT_PREFIX }]
}

/**
 * Headers a preset must never set: they describe the proxy↔upstream hop's
 * framing or credential, and letting a preset override them would either break
 * the request or silently redirect the credential.
 */
const BLOCKED_UPSTREAM_HEADERS = new Set([
  'authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'x-amz-security-token',
  'host',
  'content-type',
  'content-length',
  'connection',
])

export type UpstreamHeaderContext = {
  /** Per-conversation id from the inbound request; absent outside a conversation. */
  sessionId?: string | null
}

/**
 * Overlays preset headers onto an outgoing header map, replacing rather than
 * adding.
 *
 * The replacement is case-insensitive on purpose: `Headers` treats `user-agent`
 * and `User-Agent` as one field, so leaving both keys in the map makes fetch send
 * them combined — `"caller, preset"` — which is neither value and silently
 * defeats the point of declaring the header.
 */
export function applyUpstreamHeaders<T extends Record<string, string>>(
  headers: T,
  upstreamHeaders: Record<string, string>,
): T {
  for (const [name, value] of Object.entries(upstreamHeaders)) {
    const lower = name.toLowerCase()
    for (const existing of Object.keys(headers)) {
      if (existing.toLowerCase() === lower) delete headers[existing]
    }
    headers[name] = value
  }
  return headers
}

export function resolveUpstreamHeaders(
  template: Record<string, string> | undefined,
  context: UpstreamHeaderContext = {},
): Record<string, string> {
  if (!template) return {}

  const sessionId = context.sessionId?.trim()
  const resolved: Record<string, string> = {}

  for (const [rawName, rawValue] of Object.entries(template)) {
    const name = rawName.trim()
    if (!name || BLOCKED_UPSTREAM_HEADERS.has(name.toLowerCase())) continue

    // A template that asks for the session id has nothing to send outside a
    // conversation. Omitting the header keeps the upstream's own error visible
    // instead of inventing an identity or sending an empty value.
    if (rawValue.includes(UPSTREAM_SESSION_ID_PLACEHOLDER) && !sessionId) continue

    const value = rawValue
      .split(UPSTREAM_SESSION_ID_PLACEHOLDER).join(sessionId ?? '')
      .split(UPSTREAM_VERSION_PLACEHOLDER).join(getCcHahaVersion())
      .trim()
    if (!value || /[\r\n]/.test(value)) continue

    resolved[name] = value
  }

  return resolved
}
