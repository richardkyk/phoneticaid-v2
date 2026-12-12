import * as React from 'react'
import { createPortal } from 'react-dom'
import { MoveHorizontalIcon } from 'lucide-react'
import {
  buildRulerTicks,
  positionScrubMagnifier,
  stepScrubDelta,
  valueToLevelPct,
} from '@/lib/scrub'
import { clamp, cn } from '@/lib/utils'

const LONG_PRESS_MS = 220
const TOUCH_SLOP_PX = 8
const MOUSE_SLOP_PX = 4
const POPOVER_SIZE = { width: 192, height: 68 }
const TICK_SPACING_PX = 8

export interface ScrubFieldProps {
  label: string
  /** Optional short tag inside the left side of the pill (e.g. "X", "Y", "Size"). */
  prefix?: string
  value: number
  onChange: (value: number) => void
  min: number
  max: number
  /** Typical range mapped to the 0..100% level bar fill. Defaults to [min, max]. */
  softMin?: number
  softMax?: number
  step: number
  /** Pixels of horizontal drag per step increment. */
  pxPerStep?: number
  decimalPoints?: number
  unit?: string
  className?: string
}

interface ActiveScrub {
  pointerId: number
  pointerType: string
  startX: number
  startY: number
  startValue: number
  /** True once scrubbing has engaged (after horizontal drag or long-press). */
  engaged: boolean
  /** True when we should show the floating ruler magnifier above the field. */
  showMagnifier: boolean
  moved: boolean
}

function ScrubMagnifier({
  anchorRect,
  label,
  value,
  step,
  min,
  max,
  decimalPoints,
  unit,
}: {
  anchorRect: DOMRect
  label: string
  value: number
  step: number
  min: number
  max: number
  decimalPoints: number
  unit?: string
}) {
  if (typeof document === 'undefined') return null
  const pos = positionScrubMagnifier(
    anchorRect,
    POPOVER_SIZE,
    { width: window.innerWidth, height: window.innerHeight },
    12,
    14,
  )
  const ticks = buildRulerTicks(value, step, min, max, 11, 5, decimalPoints)

  return createPortal(
    <div
      data-scrub-magnifier
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed z-[60] flex flex-col justify-between overflow-hidden rounded-2xl border bg-popover/96 px-3.5 py-2 shadow-xl backdrop-blur-md"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        width: `${POPOVER_SIZE.width}px`,
        height: `${POPOVER_SIZE.height}px`,
      }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-[11px] font-medium text-muted-foreground">
          {label}
        </span>
        <span className="text-sm font-semibold tabular-nums text-foreground">
          {value.toFixed(decimalPoints)}
          {unit && (
            <span className="ml-0.5 text-[11px] font-normal text-muted-foreground">
              {unit}
            </span>
          )}
        </span>
      </div>
      <div
        className="relative h-6 w-full overflow-hidden"
        style={{
          maskImage:
            'linear-gradient(to right, transparent, black 18%, black 82%, transparent)',
          WebkitMaskImage:
            'linear-gradient(to right, transparent, black 18%, black 82%, transparent)',
        }}
      >
        {ticks.map((tick) => (
          <span
            key={tick.offsetSteps}
            className={cn(
              'absolute bottom-0.5 w-px -translate-x-1/2 rounded-full',
              tick.major ? 'h-3.5 bg-foreground/45' : 'h-2 bg-foreground/22',
              !tick.inRange && 'opacity-15',
            )}
            style={{
              left: `calc(50% + ${tick.offsetSteps * TICK_SPACING_PX}px)`,
            }}
          />
        ))}
        <span className="absolute bottom-0 left-1/2 h-5 w-0.5 -translate-x-1/2 rounded-full bg-[var(--brand)]" />
      </div>
    </div>,
    document.body,
  )
}

/**
 * Scrubbable numeric pill with a level fill bar.
 * - Marked `data-vaul-no-drag` so pressing, holding, or scrubbing never drags the drawer.
 * - Desktop: drag horizontally to scrub, click to type, or use arrow keys.
 * - Touch: long-press (220ms) or swipe horizontally to open the floating ruler magnifier
 *   and scrub with live preview; tap to type an exact value; vertical swipes still scroll.
 */
export function ScrubField({
  label,
  prefix,
  value,
  onChange,
  min,
  max,
  softMin = min,
  softMax = max,
  step,
  pxPerStep = 10,
  decimalPoints = 0,
  unit,
  className,
}: ScrubFieldProps) {
  const pillRef = React.useRef<HTMLDivElement | null>(null)
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const scrubRef = React.useRef<ActiveScrub | null>(null)
  const timerRef = React.useRef<number | null>(null)

  const [editing, setEditing] = React.useState(false)
  const [draft, setDraft] = React.useState('')
  const [scrubbing, setScrubbing] = React.useState(false)
  const [magnifierRect, setMagnifierRect] = React.useState<DOMRect | null>(null)

  const clearTimer = React.useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  React.useEffect(() => clearTimer, [clearTimer])

  // Synchronously block iOS Safari scroll/rubber-band the instant scrubbing engages
  React.useEffect(() => {
    const el = pillRef.current
    if (!el) return
    const onTouchMove = (e: TouchEvent) => {
      if (scrubRef.current?.engaged) e.preventDefault()
    }
    el.addEventListener('touchmove', onTouchMove, { passive: false })
    return () => el.removeEventListener('touchmove', onTouchMove)
  }, [])

  React.useEffect(() => {
    if (editing) {
      const input = inputRef.current
      input?.focus()
      input?.select()
    }
  }, [editing])

  const engageScrub = (showMagnifier: boolean) => {
    const active = scrubRef.current
    const el = pillRef.current
    if (!active || active.engaged || !el) return
    active.engaged = true
    active.showMagnifier = showMagnifier
    try {
      el.setPointerCapture(active.pointerId)
    } catch {
      // Synthetic events in tests may not have an active pointer to capture
    }
    setScrubbing(true)
    if (showMagnifier) {
      setMagnifierRect(el.getBoundingClientRect())
    }
  }

  const endScrub = () => {
    clearTimer()
    const active = scrubRef.current
    scrubRef.current = null
    setScrubbing(false)
    setMagnifierRect(null)
    return active
  }

  const commitDraft = () => {
    const parsed = Number(draft)
    if (draft.trim() !== '' && Number.isFinite(parsed)) {
      const factor = 10 ** decimalPoints
      const rounded = Math.round(clamp(parsed, min, max) * factor) / factor
      onChange(rounded)
    }
    setEditing(false)
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (editing || e.button !== 0) return
    clearTimer()
    const isTouch = e.pointerType === 'touch'
    scrubRef.current = {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: e.clientX,
      startY: e.clientY,
      startValue: value,
      engaged: false,
      showMagnifier: isTouch,
      moved: false,
    }
    // Long-press opens the floating value magnifier (even before moving horizontally)
    timerRef.current = window.setTimeout(() => {
      engageScrub(true)
    }, LONG_PRESS_MS)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = scrubRef.current
    if (!active || active.pointerId !== e.pointerId) return
    const dx = e.clientX - active.startX
    const dy = e.clientY - active.startY

    if (!active.engaged) {
      const slop =
        active.pointerType === 'touch' ? TOUCH_SLOP_PX : MOUSE_SLOP_PX
      if (Math.hypot(dx, dy) < slop) return
      active.moved = true
      // On touch, vertical swipes belong to the drawer scroll container
      if (active.pointerType === 'touch' && Math.abs(dy) >= Math.abs(dx)) {
        endScrub()
        return
      }
      clearTimer()
      engageScrub(active.pointerType === 'touch')
      // Reset origin so scrubbing starts smoothly without jumping by slop
      active.startX = e.clientX
      return
    }

    const next = stepScrubDelta(
      active.startValue,
      e.clientX - active.startX,
      step,
      pxPerStep,
      min,
      max,
      decimalPoints,
    )
    if (next !== value) {
      onChange(next)
    }
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const active = scrubRef.current
    if (!active || active.pointerId !== e.pointerId) return
    endScrub()
    if (!active.engaged && !active.moved) {
      setDraft(value.toFixed(decimalPoints))
      setEditing(true)
    }
  }

  const handlePointerCancel = () => {
    endScrub()
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (editing) return
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault()
      onChange(
        stepScrubDelta(
          value,
          pxPerStep,
          step,
          pxPerStep,
          min,
          max,
          decimalPoints,
        ),
      )
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault()
      onChange(
        stepScrubDelta(
          value,
          -pxPerStep,
          step,
          pxPerStep,
          min,
          max,
          decimalPoints,
        ),
      )
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setDraft(value.toFixed(decimalPoints))
      setEditing(true)
    }
  }

  const pct = valueToLevelPct(value, softMin, softMax)

  return (
    <>
      <div
        ref={pillRef}
        data-vaul-no-drag
        data-scrub-field
        data-scrubbing={scrubbing ? '' : undefined}
        role="slider"
        tabIndex={editing ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onKeyDown={handleKeyDown}
        onContextMenu={(e) => e.preventDefault()}
        className={cn(
          'relative flex h-8 items-center justify-between gap-1.5 overflow-hidden rounded-lg border bg-background px-2.5 shadow-2xs select-none outline-none transition-shadow',
          scrubbing
            ? 'touch-none cursor-ew-resize border-[var(--brand)]/50 ring-2 ring-[var(--brand)]/25'
            : 'touch-pan-y cursor-ew-resize hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring/40',
          className,
        )}
      >
        {/* Subtle level bar indicating position in the typical working range */}
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute inset-y-0 left-0 bg-[var(--brand)]/14',
            !scrubbing && 'transition-[width] duration-150 ease-out',
            pct > 0 && pct < 100 && 'border-r border-[var(--brand)]/35',
          )}
          style={{ width: `${pct}%` }}
        />

        {editing ? (
          <input
            ref={inputRef}
            data-vaul-no-drag
            type="number"
            inputMode="decimal"
            aria-label={label}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                commitDraft()
              } else if (e.key === 'Escape') {
                e.preventDefault()
                setEditing(false)
              }
            }}
            className="relative z-10 h-full w-full min-w-0 bg-transparent text-right text-base font-medium tabular-nums text-foreground outline-none md:text-xs [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
          />
        ) : (
          <>
            {prefix ? (
              <span className="relative z-10 shrink-0 text-[11px] font-medium text-muted-foreground">
                {prefix}
              </span>
            ) : (
              <MoveHorizontalIcon
                aria-hidden
                className="relative z-10 size-3 shrink-0 text-muted-foreground/65"
              />
            )}
            <span className="relative z-10 ml-auto text-xs font-medium tabular-nums text-foreground">
              {value.toFixed(decimalPoints)}
              {unit && (
                <span className="ml-0.5 text-[10px] font-normal text-muted-foreground">
                  {unit}
                </span>
              )}
            </span>
          </>
        )}
      </div>

      {magnifierRect && (
        <ScrubMagnifier
          anchorRect={magnifierRect}
          label={label}
          value={value}
          step={step}
          min={min}
          max={max}
          decimalPoints={decimalPoints}
          unit={unit}
        />
      )}
    </>
  )
}
