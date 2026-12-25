import type { ComposerDraftState } from '../stores/chatStore'

/**
 * Whether a draft holds something the person would lose with the tab: typed
 * text, an attachment, or an @-mention. The composer keeps drafts in memory
 * only, and closing a tab drops the session state that holds them.
 *
 * The tab limit and "close non-running tabs" both ask this before taking a tab
 * away, so the two cannot disagree about what counts as unsent content.
 */
export function hasUnsentComposerDraft(draft: ComposerDraftState | null | undefined): boolean {
  if (!draft) return false
  return draft.input.trim() !== '' ||
    draft.attachments.length > 0 ||
    (draft.mentions?.length ?? 0) > 0
}