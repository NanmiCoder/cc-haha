import { create } from 'zustand'
import {
  persistCompletionSoundPreference,
  primeCompletionSound,
  readCompletionSoundPreference,
} from '@/lib/completionSound'

type CompletionSoundState = {
  enabled: boolean
  setEnabled: (enabled: boolean) => void
}

export const useCompletionSoundStore = create<CompletionSoundState>((set) => ({
  enabled: readCompletionSoundPreference(),
  setEnabled: (enabled) => {
    if (persistCompletionSoundPreference(enabled)) {
      set({ enabled })
      if (enabled) primeCompletionSound()
      return
    }
    set({ enabled: readCompletionSoundPreference() })
  },
}))
