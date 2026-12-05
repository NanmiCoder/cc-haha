import { create } from 'zustand'

/**
 * The one floating annotation card the transcript shows at a time.
 *
 * `mode` is part of the target rather than a separate flag so ticket 02 can
 * open the same card over a composer reference card without reshaping this
 * store: `openEdit` only differs by carrying `referenceId`/`note`.
 */
export type ChatAnnotationTarget = {
  mode: 'create' | 'edit'
  sessionId: string
  quote: string
  x: number
  y: number
  sourceRole: 'user' | 'assistant'
  messageId: string
  referenceId?: string
  /** Initial note, used when editing an existing annotation. */
  note?: string
}

/** Everything but the mode the card itself supplies. */
export type ChatAnnotationTargetInput = Omit<ChatAnnotationTarget, 'mode'>

type ChatAnnotationStore = {
  target: ChatAnnotationTarget | null
  openCreate: (target: ChatAnnotationTargetInput) => void
  openEdit: (target: ChatAnnotationTargetInput) => void
  close: () => void
}

export const useChatAnnotationStore = create<ChatAnnotationStore>((set) => ({
  target: null,
  openCreate: (target) => set({ target: { ...target, mode: 'create' } }),
  openEdit: (target) => set({ target: { ...target, mode: 'edit' } }),
  close: () => set({ target: null }),
}))
