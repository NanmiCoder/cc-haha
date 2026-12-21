import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { getSessionId, switchSession } from '../../bootstrap/state.js'
import { asSessionId } from '../../types/ids.js'
import {
  deriveScopedSessionId,
  isMainSessionQuerySource,
  resolveOutboundSessionId,
} from './requestSessionIdentity.js'
import { getAPIMetadata } from './claude.js'
import { getAnthropicClient } from './client.js'

const UUID_V5_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

describe('requestSessionIdentity (#2073)', () => {
  const rootSessionId = '54ed0dee-610a-4a5b-9c8d-1234567890ab'

  test('keeps root session ID for main-thread, compact, and full-prefix forked queries', () => {
    for (const source of [
      undefined,
      '',
      'sdk',
      'repl_main_thread',
      'repl_main_thread:outputStyle:concise',
      'compact',
      'session_memory',
      'extract_memories',
      'prompt_suggestion',
      'speculation',
      'side_question',
      'prompt_optimize',
    ]) {
      expect(isMainSessionQuerySource(source)).toBe(true)
      expect(resolveOutboundSessionId({ rootSessionId, querySource: source })).toBe(rootSessionId)
    }
  })

  test('derives deterministic UUIDv5 session IDs for classifiers, side queries, and utilities', () => {
    const autoModeFirst = resolveOutboundSessionId({ rootSessionId, querySource: 'auto_mode' })
    const autoModeSecond = resolveOutboundSessionId({ rootSessionId, querySource: 'auto_mode' })
    const memdir = resolveOutboundSessionId({ rootSessionId, querySource: 'memdir_relevance' })
    const countTokens = resolveOutboundSessionId({ rootSessionId, querySource: 'count_tokens' })
    const summary = resolveOutboundSessionId({ rootSessionId, querySource: 'tool_use_summary_generation' })

    expect(autoModeFirst).toMatch(UUID_V5_PATTERN)
    expect(autoModeFirst).toBe(autoModeSecond)
    expect(autoModeFirst).not.toBe(rootSessionId)
    expect(memdir).toMatch(UUID_V5_PATTERN)
    expect(memdir).not.toBe(autoModeFirst)
    expect(countTokens).toMatch(UUID_V5_PATTERN)
    expect(countTokens).not.toBe(autoModeFirst)
    expect(summary).toMatch(UUID_V5_PATTERN)
    expect(summary).not.toBe(autoModeFirst)
  })

  test('isolates subagents by agentId even when querySource looks like main thread', () => {
    const agentA = resolveOutboundSessionId({
      rootSessionId,
      querySource: 'agent:builtin',
      agentId: 'agent-1',
    })
    const agentB = resolveOutboundSessionId({
      rootSessionId,
      querySource: 'agent:builtin',
      agentId: 'agent-2',
    })
    const mainWithAgent = resolveOutboundSessionId({
      rootSessionId,
      querySource: 'repl_main_thread',
      agentId: 'agent-1',
    })

    expect(agentA).toMatch(UUID_V5_PATTERN)
    expect(agentA).not.toBe(rootSessionId)
    expect(agentA).toBe(mainWithAgent)
    expect(agentB).not.toBe(agentA)
  })

  test('supports non-UUID root session IDs deterministically', () => {
    const derivedA = deriveScopedSessionId('legacy-session-1', 'aux:auto_mode')
    const derivedB = deriveScopedSessionId('legacy-session-1', 'aux:auto_mode')
    const derivedOther = deriveScopedSessionId('legacy-session-2', 'aux:auto_mode')

    expect(derivedA).toMatch(UUID_V5_PATTERN)
    expect(derivedA).toBe(derivedB)
    expect(derivedA).not.toBe(derivedOther)
  })

  describe('integration with getAPIMetadata and getAnthropicClient', () => {
    const savedSessionId = getSessionId()
    const savedEnv = {
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      ANTHROPIC_AUTH_TOKEN: process.env.ANTHROPIC_AUTH_TOKEN,
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL,
      CC_HAHA_OPENAI_OAUTH_PROVIDER: process.env.CC_HAHA_OPENAI_OAUTH_PROVIDER,
      CC_HAHA_GROK_OAUTH_PROVIDER: process.env.CC_HAHA_GROK_OAUTH_PROVIDER,
      CC_HAHA_DEEPSEEK_OAUTH_PROVIDER: process.env.CC_HAHA_DEEPSEEK_OAUTH_PROVIDER,
    }

    beforeEach(() => {
      switchSession(asSessionId(rootSessionId))
      process.env.ANTHROPIC_AUTH_TOKEN = 'magpie-cc-haha'
      process.env.ANTHROPIC_BASE_URL = 'http://127.0.0.1:3425'
      delete process.env.ANTHROPIC_API_KEY
      delete process.env.CC_HAHA_OPENAI_OAUTH_PROVIDER
      delete process.env.CC_HAHA_GROK_OAUTH_PROVIDER
      delete process.env.CC_HAHA_DEEPSEEK_OAUTH_PROVIDER
    })

    afterEach(() => {
      switchSession(savedSessionId)
      for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    })

    test('stamps matching isolated session_id in both X-Claude-Code-Session-Id header and metadata.user_id', async () => {
      const seenHeaders: Record<string, string | null> = {}
      const fakeFetch: typeof fetch = async (_input, init) => {
        const headers = new Headers(init?.headers)
        seenHeaders.session = headers.get('x-claude-code-session-id')
        return new Response(
          JSON.stringify({
            id: 'msg_test',
            type: 'message',
            role: 'assistant',
            model: 'group/work',
            content: [{ type: 'text', text: 'ok' }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 2 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }

      // Main-thread request keeps the root session ID.
      const mainClient = await getAnthropicClient({
        maxRetries: 0,
        model: 'group/work',
        source: 'sdk',
        fetchOverride: fakeFetch,
      })
      await mainClient.beta.messages.create({
        model: 'group/work',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'hi' }],
        metadata: getAPIMetadata({ querySource: 'sdk' }),
      })
      const mainMetadata = JSON.parse(getAPIMetadata({ querySource: 'sdk' }).user_id) as { session_id: string }
      expect(seenHeaders.session).toBe(rootSessionId)
      expect(mainMetadata.session_id).toBe(rootSessionId)

      // Auto-mode classifier sideQuery uses an isolated deterministic UUIDv5 in both header and metadata.
      const autoModeClient = await getAnthropicClient({
        maxRetries: 0,
        model: 'group/work',
        source: 'auto_mode',
        fetchOverride: fakeFetch,
      })
      await autoModeClient.beta.messages.create({
        model: 'group/work',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'classify bash' }],
        metadata: getAPIMetadata({ querySource: 'auto_mode' }),
      })
      const autoModeMetadata = JSON.parse(getAPIMetadata({ querySource: 'auto_mode' }).user_id) as { session_id: string }
      expect(seenHeaders.session).toMatch(UUID_V5_PATTERN)
      expect(seenHeaders.session).not.toBe(rootSessionId)
      expect(autoModeMetadata.session_id).toBe(seenHeaders.session)

      // Subagent uses an isolated agent-scoped UUIDv5 in both header and metadata.
      const subagentClient = await getAnthropicClient({
        maxRetries: 0,
        model: 'group/work',
        source: 'agent:builtin',
        agentId: 'sub-42',
        fetchOverride: fakeFetch,
      })
      await subagentClient.beta.messages.create({
        model: 'group/work',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'subagent task' }],
        metadata: getAPIMetadata({ querySource: 'agent:builtin', agentId: 'sub-42' }),
      })
      const subagentMetadata = JSON.parse(
        getAPIMetadata({ querySource: 'agent:builtin', agentId: 'sub-42' }).user_id,
      ) as { session_id: string }
      expect(seenHeaders.session).toMatch(UUID_V5_PATTERN)
      expect(seenHeaders.session).not.toBe(rootSessionId)
      expect(seenHeaders.session).not.toBe(autoModeMetadata.session_id)
      expect(subagentMetadata.session_id).toBe(seenHeaders.session)
    })
  })
})
