import { useState } from 'react'
import { useDocumentStore } from '@/lib/stores/document-store'
import { Button } from './ui/button'
import {
  ChevronsUpDownIcon,
  InfoIcon,
  LayoutIcon,
  Loader,
  PaletteIcon,
  PanelLeftDashedIcon,
  PrinterIcon,
  SparklesIcon,
  SpeechIcon,
  TypeIcon,
} from 'lucide-react'
import { getLayout, paginate } from '@/lib/layout'
import { cn } from '@/lib/utils'
import { getDisplayText } from '@/lib/script'
import type { Script } from '@/lib/script'
import { isVertical, writingModes } from '@/lib/geometry'
import { Page } from './page'
import { createRoot } from 'react-dom/client'
import type { Root } from 'react-dom/client'
import { Label } from './ui/label'
import { flushSync } from 'react-dom'
import { toast } from 'sonner'
import { CollapsibleToolbar, SettingRow } from './collapsible-toolbar'
import { ScrubField } from './scrub-field'
import { activeAnalysis, useProjectsStore } from '@/lib/stores/projects-store'
import { Switch } from './ui/switch'
import { readingThemes, useUiStore } from '@/lib/stores/ui-store'
import type { ReadingTheme } from '@/lib/stores/ui-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import type { PinyinMode } from '@/lib/words'

interface ControlLabelProps {
  label: string
  // explains the setting, shown on hover or tap on the (i)
  hint?: string
  htmlFor?: string
}
export function ControlLabel({ label, hint, htmlFor }: ControlLabelProps) {
  const [open, setOpen] = useState(false)
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <Label
        htmlFor={htmlFor}
        className="truncate text-xs font-normal text-muted-foreground"
      >
        {label}
      </Label>
      {hint && (
        <Tooltip open={open} onOpenChange={setOpen}>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => setOpen((prev) => !prev)}
              className="shrink-0 rounded-full p-0.5 text-muted-foreground/80 transition-colors hover:text-foreground"
              aria-label={hint}
            >
              <InfoIcon className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" className="max-w-56">
            {hint}
          </TooltipContent>
        </Tooltip>
      )}
    </div>
  )
}

interface SwitchControlProps {
  id: string
  label: string
  hint?: string
  checked: boolean
  onChange: (checked: boolean) => void
}
export function SwitchControl(props: SwitchControlProps) {
  return (
    <div className="flex min-h-7 items-center justify-between gap-2">
      <ControlLabel label={props.label} htmlFor={props.id} hint={props.hint} />
      <Switch
        id={props.id}
        checked={props.checked}
        onCheckedChange={props.onChange}
      />
    </div>
  )
}

interface SegmentedControlProps<T extends string> {
  label: string
  value: T
  options: ReadonlyArray<{ value: T; label: string; ariaLabel?: string }>
  onChange: (value: T) => void
  hint?: string
}
function SegmentedControl<T extends string>({
  label,
  value,
  options,
  onChange,
  hint,
}: SegmentedControlProps<T>) {
  return (
    <div className="flex items-center justify-between gap-2">
      <ControlLabel label={label} hint={hint} />
      <div
        role="radiogroup"
        aria-label={label}
        className="inline-flex h-8 shrink-0 items-stretch divide-x divide-border overflow-hidden rounded-lg border bg-background shadow-2xs"
      >
        {options.map((option) => {
          const active = option.value === value
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={option.ariaLabel ?? option.label}
              onClick={() => onChange(option.value)}
              className={cn(
                'flex h-full items-center justify-center px-2 text-xs whitespace-nowrap transition-colors',
                active
                  ? 'bg-[var(--brand)]/12 font-semibold text-[var(--brand)]'
                  : 'font-medium text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )}
            >
              {option.label}
            </button>
          )
        })}
      </div>
    </div>
  )
}

interface SelectControlProps<T extends string> {
  label: string
  value: T
  // shortLabel is shown on the button when the label is too long for it
  options: ReadonlyArray<{ value: T; label: string; shortLabel?: string }>
  onChange: (value: T) => void
  hint?: string
}
function SelectControl<T extends string>({
  label,
  value,
  options,
  onChange,
  hint,
}: SelectControlProps<T>) {
  const selected = options.find((o) => o.value === value)
  return (
    <div className="flex items-center justify-between gap-2">
      <ControlLabel label={label} hint={hint} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-28 justify-between rounded-lg border bg-background px-2.5 text-xs font-medium shadow-2xs hover:bg-accent/50 dark:hover:bg-accent/50"
          >
            <span className="truncate">
              {selected?.shortLabel ?? selected?.label}
            </span>
            <ChevronsUpDownIcon className="size-3 shrink-0 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(v) => onChange(v as T)}
          >
            {options.map((option) => (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                className="text-xs"
              >
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

interface DisabledProps {
  disabled: boolean
  children: React.ReactNode
}
// Greys out controls that have no effect
function Disabled({ disabled, children }: DisabledProps) {
  if (!disabled) return <>{children}</>
  return (
    <div inert className="border-b border-border/60 opacity-45 last:border-b-0">
      {children}
    </div>
  )
}

// the pages being printed, unmounted before the next print replaces them
let printRoot: Root | null = null

interface PrintButtonProps {
  className?: string
}
// Renders every page into a container that's only shown when printing (see
// styles.css) and prints straight from the click, as iOS Safari ignores
// print() once the tap has been handled
export function PrintButton(props: PrintButtonProps) {
  const handlePrint = () => {
    // left in place after printing, as iOS reports the print finished before
    // it has used the pages, so it's replaced on the next print instead
    printRoot?.unmount()
    printRoot = null
    document.getElementById('print-root')?.remove()
    const container = document.createElement('div')
    container.id = 'print-root'
    document.body.appendChild(container)

    const documentStore = useDocumentStore.getState()
    const { pt } = useProjectsStore.getState().getActiveProject()
    const layout = getLayout(pt, documentStore.columns)
    const analysis = activeAnalysis()
    const display = getDisplayText(pt, documentStore.script)
    const linesPerPage = documentStore.linesPerPage()
    const pages = paginate(layout, linesPerPage)

    const root = createRoot(container)
    printRoot = root
    flushSync(() =>
      root.render(
        <>
          {pages.map((p, i) => (
            <Page
              key={i}
              document={documentStore}
              pageIndex={i}
              pageRows={p}
              layout={layout}
              analysis={analysis}
              display={display}
            />
          ))}
        </>,
      ),
    )
    // browsers built into other apps (e.g. Arc Search on iOS) quietly ignore
    // print(), and never get as far as beforeprint
    let printing = false
    const handleBeforePrint = () => (printing = true)
    window.addEventListener('beforeprint', handleBeforePrint, { once: true })
    window.print()
    setTimeout(() => {
      window.removeEventListener('beforeprint', handleBeforePrint)
      if (!printing) {
        toast.error("This browser can't print", {
          description: 'Open the page in Safari or Chrome to print it.',
        })
      }
    }, 1000)
  }

  return (
    <Button
      variant="ghost"
      onClick={handlePrint}
      size="icon-sm"
      title="Print"
      aria-label="Print"
      className={props.className}
    >
      <PrinterIcon className="size-4" />
    </Button>
  )
}

export function ThemeMenu() {
  const theme = useUiStore((state) => state.theme)
  const setTheme = useUiStore((state) => state.setTheme)

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          title="Appearance"
          aria-label="Appearance"
        >
          <PaletteIcon className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Appearance
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={theme}
          onValueChange={(value) => setTheme(value as ReadingTheme)}
        >
          {readingThemes.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              className="gap-2 text-xs"
            >
              <span
                className="size-2.5 shrink-0 rounded-full ring-1 ring-foreground/20"
                style={{ backgroundColor: option.swatch }}
                aria-hidden="true"
              />
              <span>{option.label}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const SCRIPT_SEGMENTS: ReadonlyArray<{
  value: Script
  label: string
  ariaLabel: string
}> = [
  { value: 'original', label: 'Typed', ariaLabel: 'As typed' },
  { value: 'simplified', label: '简', ariaLabel: 'Simplified' },
  { value: 'traditional', label: '繁', ariaLabel: 'Traditional' },
]

export function TextToolbar() {
  const { fontSize, script, setDocumentAttribute } = useDocumentStore()

  return (
    <CollapsibleToolbar name="Text" icon={<TypeIcon />}>
      <SettingRow>
        <div className="flex items-center justify-between gap-2">
          <ControlLabel label="Font size" />
          <ScrubField
            label="Font size"
            value={fontSize}
            onChange={(v) => setDocumentAttribute({ fontSize: v })}
            min={1}
            max={100}
            step={1}
            pxPerStep={12}
            unit="mm"
            className="w-28"
          />
        </div>
      </SettingRow>
      <SettingRow>
        <SegmentedControl
          label="Characters"
          hint="Shows the text in simplified or traditional characters. What you typed is kept, so you can switch back."
          value={script}
          options={SCRIPT_SEGMENTS}
          onChange={(v) => setDocumentAttribute({ script: v })}
        />
      </SettingRow>
    </CollapsibleToolbar>
  )
}

export function LayoutToolbar() {
  const { columns, layout, writingMode, setDocumentAttribute } =
    useDocumentStore()
  const countLabel = isVertical(writingMode) ? 'Rows' : 'Columns'

  return (
    <CollapsibleToolbar name="Layout" icon={<LayoutIcon />}>
      <SettingRow>
        <div className="flex items-center justify-between gap-2">
          <ControlLabel label={countLabel} />
          <ScrubField
            label={countLabel}
            value={columns}
            onChange={(v) => setDocumentAttribute({ columns: v })}
            min={1}
            max={50}
            step={1}
            pxPerStep={12}
            className="w-28"
          />
        </div>
      </SettingRow>
      <SettingRow>
        <SegmentedControl
          label="Orientation"
          value={layout}
          options={[
            { value: 'portrait', label: 'Portrait' },
            { value: 'landscape', label: 'Landscape' },
          ]}
          onChange={(v) => setDocumentAttribute({ layout: v })}
        />
      </SettingRow>
      <SettingRow>
        <SelectControl
          label="Direction"
          value={writingMode}
          options={writingModes}
          onChange={(v) => setDocumentAttribute({ writingMode: v })}
        />
      </SettingRow>
    </CollapsibleToolbar>
  )
}

export function SpacingToolbar() {
  const { gapX, gapY, marginX, marginY, setDocumentAttribute } =
    useDocumentStore()

  return (
    <CollapsibleToolbar name="Spacing" icon={<PanelLeftDashedIcon />}>
      <SettingRow>
        <div className="space-y-1.5">
          <ControlLabel label="Margins" />
          <div className="grid grid-cols-2 gap-2">
            <ScrubField
              label="Margin X"
              prefix="X"
              value={marginX}
              onChange={(v) => setDocumentAttribute({ marginX: v })}
              min={0}
              max={80}
              step={5}
              pxPerStep={16}
              unit="mm"
            />
            <ScrubField
              label="Margin Y"
              prefix="Y"
              value={marginY}
              onChange={(v) => setDocumentAttribute({ marginY: v })}
              min={0}
              max={80}
              step={5}
              pxPerStep={16}
              unit="mm"
            />
          </div>
        </div>
      </SettingRow>
      <SettingRow>
        <div className="space-y-1.5">
          <ControlLabel label="Gaps" />
          <div className="grid grid-cols-2 gap-2">
            <ScrubField
              label="Gap X"
              prefix="X"
              value={gapX}
              onChange={(v) => setDocumentAttribute({ gapX: v })}
              min={0}
              max={30}
              step={0.1}
              pxPerStep={10}
              decimalPoints={1}
              unit="mm"
            />
            <ScrubField
              label="Gap Y"
              prefix="Y"
              value={gapY}
              onChange={(v) => setDocumentAttribute({ gapY: v })}
              min={0}
              max={30}
              step={0.1}
              pxPerStep={10}
              decimalPoints={1}
              unit="mm"
            />
          </div>
        </div>
      </SettingRow>
    </CollapsibleToolbar>
  )
}

// HSK levels whose words can have their pinyin hidden
const HSK_LEVELS = [1, 2, 3, 4, 5, 6]

// the pinyin setting as a single choice: 'all', 'none' or an HSK level
const pinyinChoice = (mode: PinyinMode, level: number) =>
  mode === 'unknown' ? String(level) : mode

const pinyinChoiceLabel = (choice: string) => {
  if (choice === 'all') return 'None'
  if (choice === 'none') return 'All'
  return `HSK ${choice}`
}

// The pinyin and what's shown to help reading. Pages print the way they're
// shown, while hidden pinyin revealed by hovering, tapping, selecting or
// holding Alt isn't.
export function PinyinToolbar() {
  const {
    showPinyin,
    pinyinPosition,
    pinyinSide,
    pinyinSize,
    pinyinOffset,
    writingMode,
    wordGroups,
    pinyinMode,
    hskLevel,
    setDocumentAttribute,
  } = useDocumentStore()
  const { dictionary, toggleDictionary } = useUiStore()
  const readingsProgress = useReadingsStore((state) => state.progress)
  const vertical = isVertical(writingMode)
  const choice = pinyinChoice(pinyinMode, hskLevel)

  const setChoice = (value: string) => {
    if (value === 'all' || value === 'none') {
      setDocumentAttribute({ pinyinMode: value })
    } else {
      setDocumentAttribute({ pinyinMode: 'unknown', hskLevel: Number(value) })
    }
  }

  // which side of the character, the options depending on the writing mode
  const position = !showPinyin ? 'off' : vertical ? pinyinSide : pinyinPosition
  const positions = vertical
    ? [
        { value: 'right', label: 'Right' },
        { value: 'left', label: 'Left' },
      ]
    : [
        { value: 'top', label: 'Above' },
        { value: 'bottom', label: 'Below' },
      ]
  const setPosition = (value: string) => {
    if (value === 'off') setDocumentAttribute({ showPinyin: false })
    else if (vertical) {
      setDocumentAttribute({
        showPinyin: true,
        pinyinSide: value as 'left' | 'right',
      })
    } else {
      setDocumentAttribute({
        showPinyin: true,
        pinyinPosition: value as 'top' | 'bottom',
      })
    }
  }

  return (
    <CollapsibleToolbar name="Pinyin" icon={<SpeechIcon />}>
      <SettingRow>
        <SegmentedControl
          label="Position"
          hint="Off hides the pinyin but keeps its room on each line, e.g. for writing it in by hand."
          value={position}
          options={[...positions, { value: 'off', label: 'Off' }]}
          onChange={setPosition}
        />
      </SettingRow>
      <SettingRow>
        <div className="grid grid-cols-2 gap-2">
          <ScrubField
            label="Pinyin size"
            prefix="Size"
            value={pinyinSize}
            onChange={(v) => setDocumentAttribute({ pinyinSize: v })}
            min={0}
            max={20}
            step={0.1}
            pxPerStep={10}
            decimalPoints={1}
          />
          <ScrubField
            label="Pinyin offset"
            prefix="Off"
            value={pinyinOffset}
            onChange={(v) => setDocumentAttribute({ pinyinOffset: v })}
            min={0}
            max={20}
            step={0.1}
            pxPerStep={10}
            decimalPoints={1}
          />
        </div>
      </SettingRow>
      {/* pinyin that isn't shown can't be hidden or grouped */}
      <Disabled disabled={!showPinyin}>
        <SettingRow>
          <SelectControl
            label="HSK level"
            hint="Pinyin is hidden for words at your HSK level and below. Hover or tap a word, or hold Alt, to see it."
            value={choice}
            options={['all', ...HSK_LEVELS.map(String), 'none'].map(
              (value) => ({ value, label: pinyinChoiceLabel(value) }),
            )}
            onChange={setChoice}
          />
        </SettingRow>
        <SettingRow>
          <SwitchControl
            id="word-groups"
            label="Group words"
            hint="A faint background behind each word of more than one character, for words still showing their pinyin."
            checked={wordGroups}
            onChange={(v) => setDocumentAttribute({ wordGroups: v })}
          />
        </SettingRow>
      </Disabled>
      <SettingRow>
        <div className="flex items-center justify-between gap-2">
          <ControlLabel
            label="AI readings"
            hint="Asks AI which reading characters like 得 (de, děi) and 还 (hái, huán) have here, using the translation provider. Each paragraph is checked once, until it's edited."
          />
          <Button
            variant="ghost"
            size="sm"
            className="h-8 w-28 gap-1.5 rounded-lg border border-[var(--brand)]/25 bg-[var(--brand)]/10 text-xs font-medium text-[var(--brand)] shadow-none hover:bg-[var(--brand)]/16 hover:text-[var(--brand)] dark:hover:bg-[var(--brand)]/20"
            disabled={!!readingsProgress}
            onClick={() => useReadingsStore.getState().check()}
          >
            {readingsProgress ? (
              <>
                <Loader className="size-3 animate-spin" />
                {readingsProgress.total > 1 &&
                  `${readingsProgress.done + 1}/${readingsProgress.total}`}
              </>
            ) : (
              <>
                <SparklesIcon className="size-3" />
                Check
              </>
            )}
          </Button>
        </div>
      </SettingRow>
      <SettingRow>
        <SwitchControl
          id="dictionary"
          label="Dictionary"
          hint="Rest the pointer on a word, or tap it, to see its meanings. Click or tap pinyin to change its reading."
          checked={dictionary}
          onChange={() => toggleDictionary()}
        />
      </SettingRow>
    </CollapsibleToolbar>
  )
}
