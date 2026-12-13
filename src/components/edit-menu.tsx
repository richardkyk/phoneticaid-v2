import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { create } from 'zustand'
import { toast } from 'sonner'
import { useCameraStore } from '@/lib/stores/camera-store'
import { useCursorStore, useSelection } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import {
  deleteAtCursor,
  displayedSelection,
  insertAtCursor,
  setColorSelection,
  toggleBoldSelection,
  useActiveTextStyle,
} from '@/lib/stores/piece-table-store'
import { styleCssColor, TEXT_COLOR_META, TEXT_COLORS } from '@/lib/text-style'
import type { TextColor } from '@/lib/text-style'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useLexiconStore } from '@/lib/hsk'
import { useReadingsStore } from '@/lib/stores/readings-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useTranslateStore } from '@/lib/stores/translate-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { getAnalysis } from '@/lib/words'
import { getLayout } from '@/lib/layout'
import type { Position } from '@/lib/layout'
import { getText } from '@/lib/piece-table'
import { popoverStyle } from '@/lib/popover'
import {
  caretViewportBounds,
  computeEditMenuPosition,
  selectionViewportBounds,
} from '@/lib/edit-menu-layout'
import { MOBILE_HEADER_HEIGHT } from '@/lib/mobile-chrome'
import { useIsMobile } from '@/hooks/use-mobile'
import { isLookedUp } from './dictionary-card'
import { selectableIndexAtCaret, selectWordAtCaret } from './touch-gestures'

// Clearance from the text so the menu never overlaps selection handles (44px
// hit target extends 28px past the text) or touches the caret bar.
const SELECTION_CLEARANCE = 32
const CARET_CLEARANCE = 14
const DEFAULT_MENU_WIDTH = 220
const DEFAULT_MENU_HEIGHT = 40

export type EditMenuMode = 'closed' | 'caret' | 'selection'

interface EditMenuState {
  mode: EditMenuMode
  openCaret: () => void
  openSelection: () => void
  hide: () => void
}

export const useEditMenuStore = create<EditMenuState>((set) => ({
  mode: 'closed',
  openCaret: () => set({ mode: 'caret' }),
  openSelection: () => set({ mode: 'selection' }),
  hide: () => set({ mode: 'closed' }),
}))

// Tracks an in-flight tap inside EditMenu so an iOS Safari blur firing between
// touchend and click does not unmount the menu before onClick runs.
let menuInteracting = false
let menuInteractTimer = 0

export const isEditMenuInteracting = () => menuInteracting

export const markEditMenuInteracting = () => {
  menuInteracting = true
  window.clearTimeout(menuInteractTimer)
  menuInteractTimer = window.setTimeout(() => {
    menuInteracting = false
  }, 600)
}

export const clearEditMenuInteracting = () => {
  menuInteracting = false
  window.clearTimeout(menuInteractTimer)
}

export function EditMenu() {
  const mode = useEditMenuStore((state) => state.mode)
  const touchSelection = useCursorStore((state) => state.touchSelection)
  const selection = useSelection()

  if (mode === 'closed') return null
  if (mode === 'selection') {
    if (!touchSelection || !selection) return null
    return <OpenEditMenu mode="selection" selection={selection} />
  }
  if (selection) return null
  return <OpenEditMenu mode="caret" selection={null} />
}

type OpenEditMenuProps =
  | { mode: 'caret'; selection: null }
  | { mode: 'selection'; selection: { start: Position; end: Position } }

// Only mounted while open so canvas panning does not re-render it when closed.
function OpenEditMenu(props: OpenEditMenuProps) {
  const { mode, selection } = props
  const document = useDocumentStore()
  const camera = useCameraStore()
  const project = useProjectsStore((state) => state.getActiveProject())
  const pt = project.pt
  const lexicon = useLexiconStore((state) => state.lexicon)
  const dictionary = useUiStore((state) => state.dictionary)
  const narrow = useIsMobile()
  const mobileChromeHidden = useUiStore((state) => state.mobileChromeHidden)
  const cursorIndex = useCursorStore((state) => state.index)
  const cursorVirtual = useCursorStore((state) => state.virtual)
  const cursorAffinity = useCursorStore((state) => state.affinity)
  const translateEnabled = useTranslateStore((state) => state.translate)
  const translateCurrent = useTranslateStore((state) => state.current)
  const translateHistory = useTranslateStore((state) => state.history)
  const revealLookUp = useRevealStore((state) => state.lookUp)
  const revealHovered = useRevealStore((state) => state.hovered)
  const revealOnPinyin = useRevealStore((state) => state.onPinyin)
  const revealCard = useRevealStore((state) => state.card)
  const pickingReading = useReadingsStore((state) => state.picking !== null)

  const wrapperRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [pickingColor, setPickingColor] = useState(false)
  const [menuSize, setMenuSize] = useState({
    width: DEFAULT_MENU_WIDTH,
    height: DEFAULT_MENU_HEIGHT,
  })
  const activeStyle = useActiveTextStyle()
  const showColorBar = mode === 'selection' && pickingColor

  const layout = getLayout(pt, document.columns)
  const analysis = getAnalysis(
    pt,
    lexicon,
    project.readings,
    project.pickedReadings,
  )

  const items: Array<{
    label: string
    action: () => void
    isPaste?: boolean
    active?: boolean
    colorDot?: TextColor | null | 'mixed'
  }> =
    mode === 'caret'
      ? (() => {
          const text = getText(pt)
          const hasSelectableWord =
            selectableIndexAtCaret(text, cursorIndex) >= 0
          return [
            ...(hasSelectableWord
              ? [{ label: 'Select', action: () => void selectWordAtCaret() }]
              : []),
            ...(text.length > 0
              ? [{ label: 'Select All', action: selectAll }]
              : []),
            { label: 'Paste', action: () => void paste(), isPaste: true },
          ]
        })()
      : (() => {
          const word =
            analysis.words[analysis.wordAt[selection.start.index] ?? -1]
          const oneWord =
            !!word &&
            word.start === selection.start.index &&
            word.end === selection.end.index
          const allSelected =
            layout.length > 0 &&
            selection.start.index === 0 &&
            selection.end.index === layout.length
          const translateAction = () => {
            useEditMenuStore.getState().hide()
            useRevealStore.getState().setLookUp(null)
            blurFocusedTextarea()
            useTranslateStore.getState().translateSelection()
          }
          const lookUp = () => {
            useEditMenuStore.getState().hide()
            blurFocusedTextarea()
            useRevealStore.getState().setLookUp({
              start: selection.start.index,
              end: selection.end.index,
            })
          }
          return [
            { label: 'Cut', action: cut },
            { label: 'Copy', action: copy },
            { label: 'Paste', action: () => void paste(), isPaste: true },
            {
              label: 'Bold',
              action: toggleBoldSelection,
              active: activeStyle.bold,
            },
            {
              label: 'Color',
              action: () => setPickingColor(true),
              colorDot: activeStyle.color,
            },
            ...(translateEnabled
              ? [{ label: 'Translate', action: translateAction }]
              : []),
            ...(dictionary && oneWord
              ? [{ label: 'Dictionary', action: lookUp }]
              : []),
            ...(!allSelected && layout.length > 0
              ? [{ label: 'Select All', action: selectAll }]
              : []),
          ]
        })()

  const itemsKey = showColorBar
    ? 'color-bar'
    : items.map((item) => item.label).join('|')

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) {
      setMenuSize((prev) =>
        prev.width === rect.width && prev.height === rect.height
          ? prev
          : { width: rect.width, height: rect.height },
      )
    }
  }, [itemsKey, camera.viewport.width])

  const target =
    mode === 'selection'
      ? selectionViewportBounds(document, layout, camera, selection)
      : caretViewportBounds(document, layout, camera, {
          index: cursorIndex,
          virtual: cursorVirtual,
          affinity: cursorAffinity,
        })

  const usableBottom = Math.max(
    0,
    camera.viewport.height - camera.keyboardHeight,
  )
  if (
    items.length === 0 ||
    target.bottom < 0 ||
    target.top > usableBottom ||
    target.right < 0 ||
    target.left > camera.viewport.width
  ) {
    return null
  }

  let popoverAnchorIndex: number | null = null
  if (mode === 'selection') {
    const lookedUp = isLookedUp(
      revealLookUp,
      selection.start.index,
      selection.end.index,
    )
    const lookedUpWord =
      dictionary && !pickingReading && lookedUp && revealLookUp
        ? analysis.words[analysis.wordAt[revealLookUp.start] ?? -1]
        : undefined
    if (lookedUpWord) {
      popoverAnchorIndex = lookedUpWord.end - 1
    } else if (translateEnabled && translateCurrent && !lookedUp) {
      const translation = Object.values(translateHistory)
        .flat()
        .find((t) => t.id === translateCurrent)
      if (
        translation &&
        selection.start.index === translation.start &&
        selection.end.index === translation.end
      ) {
        popoverAnchorIndex = translation.end - 1
      }
    }
  } else if (
    dictionary &&
    !pickingReading &&
    !revealOnPinyin &&
    revealCard &&
    revealHovered !== null
  ) {
    const hoveredWord = analysis.words[analysis.wordAt[revealHovered] ?? -1]
    if (hoveredWord) popoverAnchorIndex = hoveredWord.start
  }

  const activePopoverStyle =
    popoverAnchorIndex !== null
      ? popoverStyle(document, layout, camera, popoverAnchorIndex, 280)
      : null
  const popoverAbove = Boolean(
    activePopoverStyle && 'bottom' in activePopoverStyle,
  )

  const clearance = mode === 'selection' ? SELECTION_CLEARANCE : CARET_CLEARANCE
  const topInset = narrow && !mobileChromeHidden ? MOBILE_HEADER_HEIGHT : 0
  const pos = computeEditMenuPosition({
    target,
    viewport: camera.viewport,
    keyboardHeight: camera.keyboardHeight,
    menuWidth: menuSize.width,
    menuHeight: menuSize.height,
    clearanceAbove: clearance,
    clearanceBelow: clearance,
    popoverAbove,
    topInset,
  })

  return (
    <div
      ref={wrapperRef}
      className="absolute z-20 select-none [-webkit-touch-callout:none] print:hidden"
      style={{ left: pos.left, top: pos.top }}
      // Keeps keyboard focus and active selection intact without suppressing click.
      onTouchStart={(e) => {
        e.stopPropagation()
        markEditMenuInteracting()
      }}
      onPointerDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
        markEditMenuInteracting()
      }}
      onMouseDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <div
        ref={menuRef}
        className="flex max-w-[calc(100vw-16px)] overflow-x-auto overflow-y-hidden rounded-xl bg-neutral-900/95 text-xs font-medium text-white shadow-xl ring-1 ring-white/10 backdrop-blur-md [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {showColorBar ? (
          <>
            <button
              type="button"
              aria-label="Back"
              className="min-h-10 shrink-0 px-2.5 whitespace-nowrap active:bg-white/20"
              onClick={(e) => {
                e.stopPropagation()
                clearEditMenuInteracting()
                setPickingColor(false)
              }}
            >
              Back
            </button>
            <div className="flex items-center gap-1.5 border-l border-white/15 px-2.5">
              <button
                type="button"
                title="Default color"
                aria-label="Default color"
                aria-pressed={activeStyle.color === null}
                className={
                  'flex size-7 shrink-0 items-center justify-center rounded-full active:bg-white/20' +
                  (activeStyle.color === null ? ' ring-2 ring-white' : '')
                }
                onClick={(e) => {
                  e.stopPropagation()
                  clearEditMenuInteracting()
                  setColorSelection(null)
                }}
              >
                <span
                  className="size-4 rounded-full border border-white/50 bg-neutral-950"
                  aria-hidden="true"
                />
              </button>
              {TEXT_COLORS.map((color) => {
                const meta = TEXT_COLOR_META[color]
                const selected = activeStyle.color === color
                return (
                  <button
                    key={color}
                    type="button"
                    title={meta.label}
                    aria-label={meta.label}
                    aria-pressed={selected}
                    className={
                      'flex size-7 shrink-0 items-center justify-center rounded-full active:bg-white/20' +
                      (selected ? ' ring-2 ring-white' : '')
                    }
                    onClick={(e) => {
                      e.stopPropagation()
                      clearEditMenuInteracting()
                      setColorSelection(color)
                    }}
                  >
                    <span
                      className="size-4 rounded-full ring-1 ring-white/25"
                      style={{ backgroundColor: styleCssColor(color) }}
                      aria-hidden="true"
                    />
                  </button>
                )
              })}
            </div>
          </>
        ) : (
          items.map((item, i) => (
            <button
              key={item.label}
              type="button"
              aria-pressed={item.active !== undefined ? item.active : undefined}
              className={
                'flex min-h-10 shrink-0 items-center gap-1.5 px-2.5 whitespace-nowrap active:bg-white/20' +
                (i > 0 ? ' border-l border-white/15' : '') +
                (item.active ? ' bg-white/20 font-bold' : '')
              }
              onPointerDown={() => {
                // iOS Safari pauses repaints while showing its Paste confirmation
                // pill, so make our menu invisible (still tappable) before click.
                if (item.isPaste && wrapperRef.current) {
                  wrapperRef.current.style.opacity = '0'
                }
              }}
              onPointerCancel={() => {
                if (item.isPaste && wrapperRef.current) {
                  wrapperRef.current.style.opacity = ''
                }
              }}
              onClick={(e) => {
                e.stopPropagation()
                clearEditMenuInteracting()
                if (item.isPaste) {
                  flushSync(() => useEditMenuStore.getState().hide())
                }
                item.action()
              }}
            >
              {item.colorDot && item.colorDot !== 'mixed' && (
                <span
                  className="size-2.5 rounded-full ring-1 ring-white/40"
                  style={{ backgroundColor: styleCssColor(item.colorDot) }}
                  aria-hidden="true"
                />
              )}
              {item.label}
            </button>
          ))
        )}
      </div>
      <div
        aria-hidden
        className="pointer-events-none absolute -translate-x-1/2"
        style={{
          left: pos.arrowLeft,
          ...(pos.placement === 'above'
            ? {
                top: '100%',
                borderLeft: '6px solid transparent',
                borderRight: '6px solid transparent',
                borderTop: '7px solid rgba(23, 23, 23, 0.95)',
              }
            : {
                bottom: '100%',
                borderLeft: '6px solid transparent',
                borderRight: '6px solid transparent',
                borderBottom: '7px solid rgba(23, 23, 23, 0.95)',
              }),
        }}
      />
    </div>
  )
}

export type ClipboardReadResult =
  | { status: 'ok'; text: string }
  | { status: 'denied' }
  | { status: 'unavailable' }

export async function writeClipboard(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // fall through to execCommand fallback
    }
  }
  // Plain HTTP (e.g. LAN dev server) lacks the async Clipboard API; copy from
  // a hidden readOnly field sized at 16px so iOS Safari does not auto-zoom.
  const prevActive = document.activeElement as HTMLElement | null
  const el = document.createElement('textarea')
  el.value = text
  el.readOnly = true
  el.style.position = 'fixed'
  el.style.top = '0'
  el.style.left = '0'
  el.style.opacity = '0'
  el.style.fontSize = '16px'
  document.body.appendChild(el)
  el.focus({ preventScroll: true })
  el.setSelectionRange(0, text.length)
  const ok = document.execCommand('copy')
  el.remove()
  if (prevActive && prevActive !== document.activeElement) {
    prevActive.focus({ preventScroll: true })
  }
  return ok
}

export async function readClipboard(): Promise<ClipboardReadResult> {
  if (!navigator.clipboard?.readText) {
    return { status: 'unavailable' }
  }
  try {
    const text = await navigator.clipboard.readText()
    return { status: 'ok', text }
  } catch (err) {
    if (
      err &&
      typeof err === 'object' &&
      'name' in err &&
      err.name === 'NotAllowedError'
    ) {
      return { status: 'denied' }
    }
    return { status: 'unavailable' }
  }
}

function copy() {
  const text = displayedSelection()
  useEditMenuStore.getState().hide()
  void writeClipboard(text).then((ok) => {
    if (!ok) toast.error("Couldn't copy")
  })
}

function cut() {
  const selection = useCursorStore.getState().getSelection()
  const pt = useProjectsStore.getState().getActiveProject().pt
  const text = displayedSelection()
  useEditMenuStore.getState().hide()
  void writeClipboard(text).then((ok) => {
    if (!ok) {
      toast.error("Couldn't cut")
      return
    }
    // Only delete if selection and document have not changed while writing.
    const now = useCursorStore.getState().getSelection()
    const unchanged =
      !!selection &&
      !!now &&
      useProjectsStore.getState().getActiveProject().pt === pt &&
      now.start.index === selection.start.index &&
      now.end.index === selection.end.index
    if (unchanged) deleteAtCursor(0)
  })
}

async function paste() {
  // Hide before reading so iOS's native Paste confirmation pill never overlaps our menu.
  useEditMenuStore.getState().hide()
  const result = await readClipboard()
  if (result.status === 'ok') {
    if (result.text.length > 0) insertAtCursor(result.text)
    return
  }
  if (result.status === 'unavailable') {
    toast('Use your keyboard to paste (menu Paste requires HTTPS)')
  }
}

function blurFocusedTextarea() {
  if (document.activeElement instanceof HTMLTextAreaElement) {
    document.activeElement.blur()
  }
}

function selectAll() {
  const cursor = useCursorStore.getState()
  cursor.selectAll()
  if (!cursor.getSelection()) {
    useEditMenuStore.getState().hide()
    return
  }
  cursor.setTouchSelection(true)
  useEditMenuStore.getState().openSelection()
}
