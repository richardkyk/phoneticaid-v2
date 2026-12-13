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
  surface?: 'light' | 'dark'
}

export function TextColorSwatches({
  value,
  onSelect,
  onKeepFocus,
  buttonClassName = 'size-5',
  surface = 'light',
}: TextColorSwatchesProps) {
  const darkSurface = surface === 'dark'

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
          darkSurface && 'active:bg-white/20',
          buttonClassName,
        )}
      >
        <span
          className={cn(
            'flex size-4 items-center justify-center rounded-full border',
            darkSurface
              ? 'border-white/50 bg-neutral-950'
              : 'border-foreground/20',
          )}
          style={darkSurface ? undefined : { backgroundColor: 'var(--ink)' }}
          aria-hidden="true"
        >
          {value === null && (
            <CheckIcon
              className={cn('size-2.5 stroke-[3]', darkSurface && 'text-white')}
              style={darkSurface ? undefined : { color: 'var(--paper-bg)' }}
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
              darkSurface && 'active:bg-white/20',
              buttonClassName,
            )}
          >
            <span
              className={cn(
                'flex size-4 items-center justify-center rounded-full ring-1',
                darkSurface
                  ? 'ring-white/25'
                  : 'ring-black/10 dark:ring-white/15',
              )}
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
  surface?: 'light' | 'dark'
}

export function HighlightSwatches({
  value,
  onSelect,
  onKeepFocus,
  buttonClassName = 'size-5',
  surface = 'light',
}: HighlightSwatchesProps) {
  const darkSurface = surface === 'dark'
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
          darkSurface && 'active:bg-white/20',
          buttonClassName,
        )}
      >
        <span
          className={cn(
            'relative flex size-4 items-center justify-center overflow-hidden rounded-full',
            darkSurface
              ? noneActive
                ? 'border-[1.5px] border-white bg-neutral-950'
                : 'border border-white/40 bg-neutral-950'
              : noneActive
                ? 'border-[1.5px] border-[var(--brand)] bg-background'
                : 'border border-foreground/25 bg-background',
          )}
          aria-hidden="true"
        >
          <span
            className={cn(
              'h-[1.5px] w-4 -rotate-45',
              darkSurface
                ? noneActive
                  ? 'bg-white'
                  : 'bg-white/60'
                : noneActive
                  ? 'bg-[var(--brand)]'
                  : 'bg-foreground/45',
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
              darkSurface && 'active:bg-white/20',
              buttonClassName,
            )}
          >
            <span
              className={cn(
                'flex size-4 items-center justify-center rounded-full ring-1',
                darkSurface
                  ? 'ring-white/25'
                  : 'ring-black/10 dark:ring-white/15',
              )}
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
