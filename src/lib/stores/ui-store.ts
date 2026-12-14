import { create } from 'zustand'
import { persist } from 'zustand/middleware'

// View state that isn't part of a project (shared by all projects)

export type PanelTab = 'settings' | 'translations'
export type ReadingTheme = 'jade' | 'paper' | 'night'

export const readingThemes: Array<{
  value: ReadingTheme
  label: string
  swatch: string
}> = [
  { value: 'jade', label: 'Jade', swatch: '#1f7a63' },
  { value: 'paper', label: 'Paper', swatch: '#e8decb' },
  { value: 'night', label: 'Night', swatch: '#1c2320' },
]

interface UiState {
  settingsOpen: boolean
  // on narrow screens the panel is a sheet from the bottom instead, starting
  // closed
  settingsDrawerOpen: boolean
  // which tab of the right panel is shown
  panelTab: PanelTab
  // visual reading theme across workspace, overview, and controls
  theme: ReadingTheme
  // a card with the meanings of the word under the pointer (or tapped)
  dictionary: boolean
  // mobile top header & bottom zoom controls auto-hide on downward touch pan
  mobileChromeHidden: boolean
  // cloud version history dialog (ephemeral, not persisted)
  versionHistoryOpen: boolean
  toggleSettings: () => void
  setSettingsDrawerOpen: (open: boolean) => void
  setPanelTab: (tab: PanelTab) => void
  setTheme: (theme: ReadingTheme) => void
  toggleDictionary: () => void
  setMobileChromeHidden: (hidden: boolean) => void
  setVersionHistoryOpen: (open: boolean) => void
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      settingsOpen: true,
      settingsDrawerOpen: false,
      panelTab: 'settings',
      theme: 'jade',
      dictionary: true,
      mobileChromeHidden: false,
      versionHistoryOpen: false,
      toggleSettings: () => set({ settingsOpen: !get().settingsOpen }),
      setSettingsDrawerOpen: (settingsDrawerOpen) =>
        set({ settingsDrawerOpen }),
      setPanelTab: (panelTab) => set({ panelTab }),
      setTheme: (theme) => set({ theme }),
      toggleDictionary: () => set({ dictionary: !get().dictionary }),
      setMobileChromeHidden: (mobileChromeHidden) => {
        if (get().mobileChromeHidden !== mobileChromeHidden) {
          set({ mobileChromeHidden })
        }
      },
      setVersionHistoryOpen: (versionHistoryOpen) =>
        set({ versionHistoryOpen }),
    }),
    {
      name: 'ui-settings',
      partialize: (state) => ({
        settingsOpen: state.settingsOpen,
        panelTab: state.panelTab,
        theme: state.theme,
        dictionary: state.dictionary,
      }),
      merge: (persisted, current) => {
        const stored = persisted as Partial<UiState> | undefined
        const validTheme = readingThemes.some((t) => t.value === stored?.theme)
          ? (stored!.theme as ReadingTheme)
          : current.theme
        return {
          ...current,
          ...stored,
          theme: validTheme,
        }
      },
    },
  ),
)
