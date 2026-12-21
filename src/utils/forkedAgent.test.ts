import { describe, expect, test } from 'bun:test'
import type { PromptCommand } from '../commands.js'
import type { ToolUseContext } from '../Tool.js'
import type { AgentDefinition } from '../tools/AgentTool/loadAgentsDir.js'
import { createFileStateCacheWithSizeLimit } from './fileStateCache.js'
import {
  createSubagentContext,
  prepareForkedCommandContext,
  tagInheritedForkMessages,
} from './forkedAgent.js'
import type { Message } from '../types/message.js'

const makeAgent = (agentType: string): AgentDefinition => ({
  agentType,
  whenToUse: `Use ${agentType}`,
  source: 'built-in',
  baseDir: 'built-in',
  getSystemPrompt: () => `${agentType} prompt`,
})

function makeContext(activeAgents: AgentDefinition[]): ToolUseContext {
  return {
    getAppState: () => ({
      toolPermissionContext: {
        alwaysAllowRules: { command: [] },
      },
    }),
    options: {
      agentDefinitions: { activeAgents },
    },
  } as unknown as ToolUseContext
}

test('subagent actions keep the parent’s Computer Use turn identity', () => {
  const parent = {
    ...makeContext([]),
    abortController: new AbortController(),
    computerUseTurn: Symbol(),
    readFileState: createFileStateCacheWithSizeLimit(1),
  }
  const child = createSubagentContext(parent)
  expect(child.computerUseTurn).toBe(parent.computerUseTurn)
  expect(child.abortController).not.toBe(parent.abortController)
})

describe('prepareForkedCommandContext', () => {
  const command: PromptCommand = {
    type: 'prompt',
    progressMessage: 'running',
    contentLength: 0,
    source: 'builtin',
    getPromptForCommand: async (args) => [{ type: 'text', text: args }],
  }

  test('uses explicit agent and prompt overrides for dynamic forked commands', async () => {
    const prepared = await prepareForkedCommandContext(
      command,
      'debugger fix tests',
      makeContext([makeAgent('general-purpose'), makeAgent('debugger')]),
      {
        agentType: 'debugger',
        promptArgs: 'fix tests',
        requireAgentType: true,
      },
    )

    expect(prepared.baseAgent.agentType).toBe('debugger')
    expect(prepared.skillContent).toBe('fix tests')
  })

  test('throws when a required explicit agent is unavailable', async () => {
    await expect(
      prepareForkedCommandContext(
        command,
        'debugger fix tests',
        makeContext([makeAgent('general-purpose')]),
        {
          agentType: 'debugger',
          promptArgs: 'fix tests',
          requireAgentType: true,
        },
      ),
    ).rejects.toThrow('Agent not available: debugger')
  })
})

describe('tagInheritedForkMessages', () => {
  test('stamps forkedFrom on inherited messages without mutating inputs or overwriting existing provenance', () => {
    const inherited = {
      type: 'assistant',
      uuid: '11111111-1111-4111-8111-111111111111',
      message: { id: 'msg_parent', role: 'assistant', content: [], usage: { input_tokens: 100 } },
    } as unknown as Message
    const alreadyForked = {
      type: 'assistant',
      uuid: '22222222-2222-4222-8222-222222222222',
      forkedFrom: { sessionId: 'original-session', messageUuid: 'orig-uuid' },
      message: { id: 'msg_orig', role: 'assistant', content: [], usage: { input_tokens: 50 } },
    } as unknown as Message

    const tagged = tagInheritedForkMessages([inherited, alreadyForked], 'parent-session')

    expect((tagged[0] as unknown as Record<string, unknown>).forkedFrom).toEqual({
      sessionId: 'parent-session',
      messageUuid: '11111111-1111-4111-8111-111111111111',
    })
    expect((inherited as unknown as Record<string, unknown>).forkedFrom).toBeUndefined()
    expect(tagged[1]).toBe(alreadyForked)
    expect((tagged[1] as unknown as Record<string, unknown>).forkedFrom).toEqual({
      sessionId: 'original-session',
      messageUuid: 'orig-uuid',
    })
  })

  test('returns unmodified copy when parentSessionId is empty', () => {
    const message = {
      type: 'user',
      uuid: '33333333-3333-4333-8333-333333333333',
      message: { role: 'user', content: 'hi' },
    } as unknown as Message

    const tagged = tagInheritedForkMessages([message], '')
    expect(tagged).toEqual([message])
    expect((tagged[0] as unknown as Record<string, unknown>).forkedFrom).toBeUndefined()
  })
})
