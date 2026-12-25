import { describe, expect, it } from 'vitest'
import { hasUnsentComposerDraft } from './composerDraft'

describe('hasUnsentComposerDraft', () => {
  it('is false for a missing or effectively empty draft', () => {
    expect(hasUnsentComposerDraft(null)).toBe(false)
    expect(hasUnsentComposerDraft(undefined)).toBe(false)
    expect(hasUnsentComposerDraft({ input: '  \n\t', attachments: [], mentions: [] })).toBe(false)
    expect(hasUnsentComposerDraft({ input: '', attachments: [] })).toBe(false)
  })

  it('counts typed text, an attachment, or a mention pill', () => {
    expect(hasUnsentComposerDraft({ input: 'half a message', attachments: [], mentions: [] })).toBe(true)
    expect(hasUnsentComposerDraft({
      input: '',
      attachments: [{ id: 'att-1', name: 'shot.png', type: 'image' }],
    })).toBe(true)
    expect(hasUnsentComposerDraft({
      input: '',
      attachments: [],
      mentions: [{
        label: 'src/',
        path: '/repo/src',
        isDirectory: true,
        tokenOrdinal: 0,
      }],
    })).toBe(true)
  })
})