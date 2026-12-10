import { create } from 'zustand'

// Hidden pinyin that's being looked at on screen. This is never printed.

interface RevealState {
  // character under the pointer (or last tapped), whose word is revealed
  hovered: number | null
  // the pointer's on its pinyin rather than the character itself
  onPinyin: boolean
  // its word's dictionary card is shown (a finger's tap only reveals pinyin)
  card: boolean
  // the selection whose word's dictionary card was asked for, from the
  // Cut/Copy menu (a finger's way to look a word up)
  lookUp: { start: number; end: number } | null
  // all hidden pinyin is shown while the peek key is held
  peeking: boolean
  setHovered: (index: number | null, onPinyin?: boolean, card?: boolean) => void
  setLookUp: (lookUp: { start: number; end: number } | null) => void
  setPeeking: (peeking: boolean) => void
}

export const useRevealStore = create<RevealState>()((set, get) => ({
  hovered: null,
  onPinyin: false,
  card: true,
  lookUp: null,
  peeking: false,
  setHovered: (hovered, onPinyin = false, card = true) => {
    const state = get()
    if (
      state.hovered !== hovered ||
      state.onPinyin !== onPinyin ||
      state.card !== card
    ) {
      set({ hovered, onPinyin, card })
    }
  },
  setLookUp: (lookUp) => set({ lookUp }),
  setPeeking: (peeking) => {
    if (get().peeking !== peeking) set({ peeking })
  },
}))
