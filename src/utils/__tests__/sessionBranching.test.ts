import { describe, expect, it } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { annotateBoundaryWithPreservedSegment } from '../../services/compact/compact.js'
import type { SerializedMessage } from '../../types/logs.js'
import { parseJSONL } from '../json.js'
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

  it('handles broken and cyclic parent chains cleanly and rejects non-transcript or unknown targets', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'branch-edge-cases-'))
    try {
      const brokenPath = join(dir, 'broken.jsonl')
      const p1 = createUserMessage({ content: 'first' })
      const r1 = createAssistantMessage({ content: 'first reply' })
      const orphan = createUserMessage({ content: 'orphan' })
      const orphanReply = createAssistantMessage({ content: 'orphan reply' })
      await writeFile(
        brokenPath,
        [
          { type: 'progress', uuid: 'progress-only', parentUuid: null },
          { ...p1, parentUuid: null, timestamp: '2026-01-01T00:00:01.000Z' },
          { ...r1, parentUuid: p1.uuid, timestamp: '2026-01-01T00:00:02.000Z' },
          { ...orphan, parentUuid: 'missing-parent-uuid', timestamp: '2026-01-01T00:00:03.000Z' },
          { ...orphanReply, parentUuid: orphan.uuid, timestamp: '2026-01-01T00:00:04.000Z' },
        ].map(entry => JSON.stringify(entry)).join('\n') + '\n',
      )

      const beforeBreak = await createSessionBranch({
        sourceSessionId: 'broken',
        sourceTranscriptPath: brokenPath,
        targetMessageId: r1.uuid,
      })
      expect(beforeBreak.serializedMessages.map(m => m.uuid)).toEqual([p1.uuid, r1.uuid])

      const afterBreak = await createSessionBranch({
        sourceSessionId: 'broken',
        sourceTranscriptPath: brokenPath,
        targetMessageId: orphanReply.uuid,
      })
      expect(afterBreak.serializedMessages.map(m => m.uuid)).toEqual([orphan.uuid, orphanReply.uuid])

      const latestWithoutTarget = await createSessionBranch({
        sourceSessionId: 'broken',
        sourceTranscriptPath: brokenPath,
      })
      expect(latestWithoutTarget.serializedMessages.map(m => m.uuid)).toEqual([orphan.uuid, orphanReply.uuid])

      for (const badTarget of ['unknown-uuid', 'progress-only']) {
        await expect(
          createSessionBranch({
            sourceSessionId: 'broken',
            sourceTranscriptPath: brokenPath,
            targetMessageId: badTarget,
          }),
        ).rejects.toMatchObject({ code: 'INVALID_TARGET' })
      }

      const cyclePath = join(dir, 'cycle.jsonl')
      const c1 = createUserMessage({ content: 'cycle a' })
      const c2 = createAssistantMessage({ content: 'cycle b' })
      await writeFile(
        cyclePath,
        [
          { ...c1, parentUuid: c2.uuid, timestamp: '2026-01-01T00:00:01.000Z' },
          { ...c2, parentUuid: c1.uuid, timestamp: '2026-01-01T00:00:02.000Z' },
        ].map(entry => JSON.stringify(entry)).join('\n') + '\n',
      )
      const cyclicBranch = await createSessionBranch({
        sourceSessionId: 'cycle',
        sourceTranscriptPath: cyclePath,
        targetMessageId: c2.uuid,
      })
      const saved = parseJSONL<{ uuid?: string; parentUuid?: string | null }>(
        await readFile(cyclicBranch.forkPath),
      ).filter(entry => entry.uuid)
      expect(saved.map(entry => [entry.uuid, entry.parentUuid])).toEqual([
        [c1.uuid, null],
        [c2.uuid, c1.uuid],
      ])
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
