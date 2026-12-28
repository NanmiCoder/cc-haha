import { describe, expect, it } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { annotateBoundaryWithPreservedSegment } from '../../services/compact/compact.js'
import type { SerializedMessage } from '../../types/logs.js'
import { createAssistantMessage, createCompactBoundaryMessage, createUserMessage } from '../messages.js'
import { createSessionBranch, deriveFirstPrompt, SessionBranchingError } from '../sessionBranching.js'

describe('sessionBranching', () => {
  it('forks the selected reply with its original parents before a later compaction', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'branch-compact-'))
    try {
      const sourceTranscriptPath = join(dir, 'source.jsonl')
      const prompt = createUserMessage({ content: 'prompt' })
      const reply = createAssistantMessage({ content: 'selected reply' })
      const summary = createUserMessage({ content: 'later summary', isCompactSummary: true })
      const boundary = annotateBoundaryWithPreservedSegment(
        createCompactBoundaryMessage('auto', 100, reply.uuid), summary.uuid, [reply],
      )
      const entries = [
        { ...prompt, parentUuid: null },
        { ...createAssistantMessage({ content: 'other reply' }), parentUuid: prompt.uuid },
        { ...reply, parentUuid: prompt.uuid },
        { ...boundary, parentUuid: null },
        { ...summary, parentUuid: boundary.uuid },
        { ...createAssistantMessage({ content: 'later reply' }), parentUuid: summary.uuid },
      ]
      await writeFile(sourceTranscriptPath, entries.map(entry => JSON.stringify(entry)).join('\n') + '\n')
      const branch = await createSessionBranch({
        sourceSessionId: 'source', sourceTranscriptPath, targetMessageId: reply.uuid,
      })
      expect(branch.serializedMessages.map(message => message.uuid)).toEqual([prompt.uuid, reply.uuid])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('derives a compact branch title from multiline user text', () => {
    const message = {
      type: 'user',
      message: {
        role: 'user',
        content: '  first line\n\nsecond    line  ',
      },
    } as SerializedMessage

    expect(deriveFirstPrompt(message)).toBe('first line second line')
  })

  it('keeps branching errors identifiable by code', () => {
    const error = new SessionBranchingError(
      'INVALID_TARGET',
      'targetMessageId must reference a main conversation message',
    )

    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('SessionBranchingError')
    expect(error.code).toBe('INVALID_TARGET')
  })
})
