function plainText(value) {
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim()
}

function legacyHeadingText(tokens) {
  return tokens.map((token) => {
    if (typeof token.text === 'string') return plainText(token.text)
    if (Array.isArray(token.tokens)) return legacyHeadingText(token.tokens)
    return ''
  }).join('')
}

function inlineText(tokens) {
  return tokens.map((token) => {
    if (token.tokens) return inlineText(token.tokens)
    if (token.type === 'html') return ''
    return token.text || ''
  }).join('')
}

export const EXPLICIT_HEADING_ID = /\s*\{#([A-Za-z][A-Za-z0-9_-]*)\}\s*$/

export function parseHeadingAnchor(value) {
  const match = value.match(EXPLICIT_HEADING_ID)
  if (!match) return { explicitId: null, text: value }
  return {
    explicitId: match[1],
    text: value.slice(0, match.index).trimEnd()
  }
}

export function slugifyHeading(value) {
  return plainText(parseHeadingAnchor(value).text)
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, '')
    .trim()
    .replace(/\s+/g, '-')
}

export function getDocHeading(tokens, content) {
  const { explicitId } = parseHeadingAnchor(content)
  // Published fragment URLs used the old per-token trimming, including for inline code.
  const rawLegacyText = legacyHeadingText(tokens) || plainText(content)
  const legacyText = rawLegacyText.replace(EXPLICIT_HEADING_ID, '').trimEnd()
  const rawText = inlineText(tokens).trim() || legacyText
  const text = rawText.replace(EXPLICIT_HEADING_ID, '').trimEnd()
  return {
    text,
    baseSlug: explicitId || slugifyHeading(legacyText) || 'section'
  }
}
