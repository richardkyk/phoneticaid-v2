import { HistoryIcon } from 'lucide-react'
import { useUiStore } from '@/lib/stores/ui-store'
import type { PanelTab } from '@/lib/stores/ui-store'
import { cn } from '@/lib/utils'
import { AccountMenu } from './account-menu'
import { SourceToolbar } from './source-toolbar'
import { Button } from './ui/button'
import {
  LayoutToolbar,
  PinyinToolbar,
  PrintButton,
  SpacingToolbar,
  TextToolbar,
  ThemeMenu,
} from './toolbar'
import { TranslationHistory, TranslationSettings } from './translation-history'

const tabs: Array<{ value: PanelTab; label: string }> = [
  { value: 'settings', label: 'Settings' },
  { value: 'translations', label: 'Translations' },
]

interface SettingsPanelProps {
  className?: string
  inDrawer?: boolean
  bottomInset?: string
}
// Settings and translations for the active project, shown to the right of
// the canvas, or in a drawer from the bottom on narrow screens
export function SettingsPanel(props: SettingsPanelProps) {
  const tab = useUiStore((state) => state.panelTab)
  const setTab = useUiStore((state) => state.setPanelTab)

  return (
    <aside
      className={cn(
        'flex w-[296px] shrink-0 flex-col border-l bg-sidebar print:hidden',
        props.className,
      )}
    >
      <div className="flex h-11 shrink-0 items-stretch justify-between gap-2 border-b px-3.5">
        <div role="tablist" className="flex items-stretch gap-5">
          {tabs.map((t) => {
            const active = tab === t.value
            return (
              <button
                key={t.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.value)}
                className={cn(
                  'relative flex items-center text-xs transition-colors',
                  active
                    ? 'font-semibold text-foreground'
                    : 'font-medium text-muted-foreground hover:text-foreground',
                )}
              >
                {t.label}
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 bottom-0 h-0.5 rounded-t-full bg-[var(--brand)]"
                  />
                )}
              </button>
            )
          })}
        </div>
        {props.inDrawer && (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="icon-sm"
              title="Version history"
              aria-label="Version history"
              onClick={() => {
                useUiStore.getState().setSettingsDrawerOpen(false)
                useUiStore.getState().setVersionHistoryOpen(true)
              }}
            >
              <HistoryIcon />
            </Button>
            <ThemeMenu />
            <PrintButton />
            <AccountMenu icon />
          </div>
        )}
      </div>
      {tab === 'settings' ? (
        <div
          className="min-h-0 flex-1 space-y-3.5 overflow-y-auto overscroll-contain px-3 py-3"
          style={
            props.bottomInset
              ? { paddingBottom: `calc(0.75rem + ${props.bottomInset})` }
              : undefined
          }
        >
          <TextToolbar />
          <PinyinToolbar />
          <LayoutToolbar />
          <SpacingToolbar />
          <SourceToolbar />
        </div>
      ) : (
        // only the history scrolls, under the translation settings
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 px-3 pt-3 pb-2.5">
            <TranslationSettings />
          </div>
          <TranslationHistory bottomInset={props.bottomInset} />
        </div>
      )}
    </aside>
  )
}
