import { CheckIcon } from 'lucide-react'
import {
  HIGHLIGHT_COLOR_META,
  HIGHLIGHT_COLORS,
  highlightSwatchCssColor,
  styleCssColor,
  TEXT_COLOR_META,
  TEXT_COLORS,
} from '@/lib/text-style'
import type { HighlightColor, TextColor } from '@/lib/text-style'
import { cn } from '@/lib/utils'

export function EmphasisDotIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 3.5v3" />
      <path d="M5.5 6.5h13" />
      <path d="M15 6.5c-.8 3.8-3.1 6.5-7.2 8.2" />
      <path d="M9 6.5c.8 3.8 3.1 6.5 7.2 8.2" />
      <circle cx="12" cy="19.5" r="2" fill="currentColor" stroke="none" />
    </svg>
  )
}

interface TextColorSwatchesProps {
  value: TextColor | null | 'mixed'
  onSelect: (color: TextColor | null, e: React.MouseEvent) => void
  onKeepFocus?: (e: React.SyntheticEvent) => void
  buttonClassName?: string
}

export function TextColorSwatches({
  value,
  onSelect,
  onKeepFocus,
  buttonClassName = 'size-5',
}: TextColorSwatchesProps) {
  return (
    <>
      <button
        type="button"
        title="Default color"
        aria-label="Default color"
        aria-pressed={value === null}
        onPointerDown={onKeepFocus}
        onMouseDown={onKeepFocus}
        onClick={(e) => onSelect(null, e)}
        className={cn(
          'flex shrink-0 items-center justify-center rounded-full transition-transform hover:scale-110',
          buttonClassName,
        )}
      >
        <span
          className="flex size-4 items-center justify-center rounded-full border border-foreground/20"
          style={{ backgroundColor: 'var(--ink)' }}
          aria-hidden="true"
        >
          {value === null && (
            <CheckIcon
              className="size-2.5 stroke-[3]"
              style={{ color: 'var(--paper-bg)' }}
              aria-hidden="true"
            />
          )}
        </span>
      </button>
      {TEXT_COLORS.map((color) => {
        const meta = TEXT_COLOR_META[color]
        const selected = value === color
        return (
          <button
            key={color}
            type="button"
            title={meta.label}
            aria-label={meta.label}
            aria-pressed={selected}
            onPointerDown={onKeepFocus}
            onMouseDown={onKeepFocus}
            onClick={(e) => onSelect(color, e)}
            className={cn(
              'flex shrink-0 items-center justify-center rounded-full transition-transform hover:scale-110',
              buttonClassName,
            )}
          >
            <span
              className="flex size-4 items-center justify-center rounded-full ring-1 ring-black/10 dark:ring-white/15"
              style={{ backgroundColor: styleCssColor(color) }}
              aria-hidden="true"
            >
              {selected && (
                <CheckIcon
                  className="size-2.5 stroke-[3] text-white dark:text-neutral-950"
                  aria-hidden="true"
                />
              )}
            </span>
          </button>
        )
      })}
    </>
  )
}

interface HighlightSwatchesProps {
  value: HighlightColor | null | 'mixed'
  onSelect: (color: HighlightColor | null, e: React.MouseEvent) => void
  onKeepFocus?: (e: React.SyntheticEvent) => void
  buttonClassName?: string
}

export function HighlightSwatches({
  value,
  onSelect,
  onKeepFocus,
  buttonClassName = 'size-5',
}: HighlightSwatchesProps) {
  const noneActive = value === null

  return (
    <>
      <button
        type="button"
        title="No highlight"
        aria-label="No highlight"
        aria-pressed={noneActive}
        onPointerDown={onKeepFocus}
        onMouseDown={onKeepFocus}
        onClick={(e) => onSelect(null, e)}
        className={cn(
          'flex shrink-0 items-center justify-center rounded-full transition-transform hover:scale-110',
          buttonClassName,
        )}
      >
        <span
          className={cn(
            'relative flex size-4 items-center justify-center overflow-hidden rounded-full bg-background',
            noneActive
              ? 'border-[1.5px] border-[var(--brand)]'
              : 'border border-foreground/25',
          )}
          aria-hidden="true"
        >
          <span
            className={cn(
              'h-[1.5px] w-4 -rotate-45',
              noneActive ? 'bg-[var(--brand)]' : 'bg-foreground/45',
            )}
          />
        </span>
      </button>
      {HIGHLIGHT_COLORS.map((color) => {
        const meta = HIGHLIGHT_COLOR_META[color]
        const label = `${meta.label} highlight`
        const selected = value === color
        return (
          <button
            key={color}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={selected}
            onPointerDown={onKeepFocus}
            onMouseDown={onKeepFocus}
            onClick={(e) => onSelect(color, e)}
            className={cn(
              'flex shrink-0 items-center justify-center rounded-full transition-transform hover:scale-110',
              buttonClassName,
            )}
          >
            <span
              className="flex size-4 items-center justify-center rounded-full ring-1 ring-black/10 dark:ring-white/15"
              style={{ backgroundColor: highlightSwatchCssColor(color) }}
              aria-hidden="true"
            >
              {selected && (
                <CheckIcon
                  className="size-2.5 stroke-[3] text-neutral-900"
                  aria-hidden="true"
                />
              )}
            </span>
          </button>
        )
      })}
    </>
  )
}
