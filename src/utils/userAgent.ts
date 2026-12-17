/**
 * User-Agent string helpers.
 *
 * Kept dependency-free so SDK-bundled code (bridge, cli/transports) can
 * import without pulling in auth.ts and its transitive dependency tree.
 */

import {
  CLAUDE_CODE_COMPAT_VERSION,
  CLAUDE_CODE_WIRE_ENTRYPOINT,
} from '../constants/claudeCodeCompatibility.js'

export function getClaudeCodeUserAgent(): string {
  return `claude-code/${CLAUDE_CODE_COMPAT_VERSION}`
}

/**
 * The User-Agent the CLI sends with model requests, without the per-request
 * workload / SDK suffixes getUserAgent() appends. Callers outside the CLI's own
 * request path use it so their requests carry the same client identity.
 */
export function getClaudeCliUserAgent(): string {
  return `claude-cli/${CLAUDE_CODE_COMPAT_VERSION} (external, ${CLAUDE_CODE_WIRE_ENTRYPOINT})`
}

/**
 * Version of this application, for upstreams that expect a client to identify
 * itself. `APP_VERSION` is what the desktop and server entry points set at
 * runtime (see api/status.ts, diagnosticsService); `MACRO` is the local-build
 * fallback that preload.ts installs from `CLAUDE_CODE_LOCAL_VERSION`. Neither is
 * guaranteed to exist when this module is evaluated outside those entry points
 * (tests, plain ts runners), so both are guarded rather than assumed.
 */
export function getCcHahaVersion(): string {
  const fromEnv = process.env.APP_VERSION?.trim()
  if (fromEnv) return fromEnv
  return typeof MACRO !== 'undefined' && MACRO.VERSION ? MACRO.VERSION : 'dev'
}
