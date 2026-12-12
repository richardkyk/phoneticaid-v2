import { readingThemes, useUiStore } from '@/lib/stores/ui-store'
import type { PanelTab } from '@/lib/stores/ui-store'
import { cn } from '@/lib/utils'
import { AccountMenu } from './account-menu'
import {
  LayoutToolbar,
  PinyinToolbar,
  PrintButton,
  SpacingToolbar,
  TextToolbar,
} from './toolbar'
import { TranslationHistory, TranslationSettings } from './translation-history'

const tabs: Array<{ value: PanelTab; label: string }> = [
  { value: 'settings', label: 'Settings' },
  { value: 'translations', label: 'Translations' },
]

function ThemePicker() {
  const theme = useUiStore((state) => state.theme)
  const setTheme = useUiStore((state) => state.setTheme)

  return (
    <div className="flex flex-col gap-1.5">
      <div className="px-2 pt-0.5 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
        Appearance
      </div>
      <div className="rounded-xl border bg-card/95 p-2.5 shadow-2xs">
        <div
          role="radiogroup"
          aria-label="Reading theme"
          data-vaul-no-drag
          className="grid h-8 grid-cols-3 divide-x divide-border overflow-hidden rounded-lg border bg-background shadow-2xs"
        >
          {readingThemes.map((option) => {
            const active = theme === option.value
            return (
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setTheme(option.value)}
                className={cn(
                  'flex h-full items-center justify-center gap-1.5 px-2 text-xs transition-colors',
                  active
                    ? 'bg-[var(--brand)]/12 font-semibold text-[var(--brand)]'
                    : 'font-medium text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                )}
              >
                <span
                  className="size-2.5 shrink-0 rounded-full ring-1 ring-foreground/20"
                  style={{ backgroundColor: option.swatch }}
                  aria-hidden="true"
                />
                <span>{option.label}</span>
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

interface SettingsPanelProps {
  className?: string
  inDrawer?: boolean
  scrollable?: boolean
  bottomInset?: string
}
// Settings and translations for the active project, shown to the right of
// the canvas, or in a drawer from the bottom on narrow screens
export function SettingsPanel(props: SettingsPanelProps) {
  const tab = useUiStore((state) => state.panelTab)
  const setTab = useUiStore((state) => state.setPanelTab)
  const scrollable = props.scrollable ?? true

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
            <PrintButton />
            <AccountMenu icon />
          </div>
        )}
      </div>
      {tab === 'settings' ? (
        <div
          className={cn(
            'min-h-0 flex-1 space-y-3.5 px-3 py-3',
            scrollable
              ? 'overflow-y-auto overscroll-contain'
              : 'overflow-y-hidden',
          )}
          style={
            props.bottomInset
              ? { paddingBottom: `calc(0.75rem + ${props.bottomInset})` }
              : undefined
          }
        >
          <ThemePicker />
          <TextToolbar />
          <PinyinToolbar />
          <LayoutToolbar />
          <SpacingToolbar />
        </div>
      ) : (
        // only the history scrolls, under the translation settings
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="shrink-0 px-3 pt-3 pb-2.5">
            <TranslationSettings />
          </div>
          <TranslationHistory
            scrollable={scrollable}
            bottomInset={props.bottomInset}
          />
        </div>
      )}
    </aside>
  )
}
