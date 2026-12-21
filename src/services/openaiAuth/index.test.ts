import { describe, expect, test } from 'bun:test'
import { HTML_ERROR, HTML_SUCCESS } from './index.js'

describe('OpenAI OAuth callback HTML branding', () => {
  test('uses cc-haha consistently in both success and error callback pages', () => {
    expect(HTML_SUCCESS).toContain('cc-haha OpenAI Authorization Successful')
    expect(HTML_SUCCESS).toContain('return to cc-haha.')
    expect(HTML_SUCCESS).not.toContain('Claude Code Haha')

    expect(HTML_ERROR).toContain('cc-haha OpenAI Authorization Failed')
    expect(HTML_ERROR).toContain('return to cc-haha.')
    expect(HTML_ERROR).not.toContain('Claude Code Haha')
  })
})
