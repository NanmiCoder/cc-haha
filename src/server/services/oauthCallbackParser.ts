/**
 * Parse OAuth authorization callbacks submitted manually or relayed by the
 * desktop app when authenticating a headless / remote server.
 *
 * Supported formats:
 * - Explicit `{ code, state }`
 * - Anthropic manual copy format: `<code>#<state>`
 * - Full redirect URL: `http://localhost:1455/auth/callback?code=...&state=...`
 * - Query fragment: `code=...&state=...`
 */
export function parseOAuthCallbackInput(input: {
  code?: unknown
  state?: unknown
  callbackUrl?: unknown
  callbackInput?: unknown
}): { code: string; state: string } | null {
  const directCode = typeof input.code === 'string' ? input.code.trim() : ''
  const directState = typeof input.state === 'string' ? input.state.trim() : ''
  if (directCode && directState) {
    return { code: directCode, state: directState }
  }

  const raw =
    (typeof input.callbackUrl === 'string' ? input.callbackUrl.trim() : '') ||
    (typeof input.callbackInput === 'string' ? input.callbackInput.trim() : '') ||
    directCode
  if (!raw) return null

  // 1. Full URL (`http://localhost:.../?code=...&state=...`)
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw)
      const code = parsed.searchParams.get('code')?.trim() ?? ''
      const state = parsed.searchParams.get('state')?.trim() || directState
      if (code && state) return { code, state }
    } catch {
      return null
    }
  }

  // 2. Query-string fragment (`?code=...&state=...` or `code=...&state=...`)
  if (raw.includes('code=')) {
    const cleaned = raw.replace(/^[?#]+/, '')
    const params = new URLSearchParams(cleaned)
    const code = params.get('code')?.trim() ?? ''
    const state = params.get('state')?.trim() || directState
    if (code && state) return { code, state }
  }

  // 3. Anthropic manual copy-paste format (`<code>#<state>`)
  const hashIdx = raw.indexOf('#')
  if (hashIdx > 0 && hashIdx < raw.length - 1) {
    const code = raw.slice(0, hashIdx).trim()
    const state = raw.slice(hashIdx + 1).trim()
    if (code && state) return { code, state }
  }

  return null
}
