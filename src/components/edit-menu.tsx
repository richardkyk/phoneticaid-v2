import { flushSync } from 'react-dom'
import { create } from 'zustand'
import { toast } from 'sonner'
import { useCameraStore } from '@/lib/stores/camera-store'
import { useCursorStore } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { usePieceTableStore } from '@/lib/stores/piece-table-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { getLayout } from '@/lib/layout'
import { caretViewportRect } from '@/lib/popover'
import { toDisplayScript } from '@/lib/script'

// px between the menu and the text, clear of a selection handle's knob
const GAP = 20
const HEIGHT = 40

interface EditMenuState {
  // shown above the caret (only Paste and Select All make sense there) or
  // the finger's selection
  open: 'caret' | 'selection' | null
  show: (open: 'caret' | 'selection') => void
  hide: () => void
}
export const useEditMenuStore = create<EditMenuState>((set) => ({
  open: null,
  show: (open) => set({ open }),
  hide: () => set({ open: null }),
}))

// The text field is hidden, so iOS never shows its own Cut/Copy/Paste menu
// for it. This stands in for it on a finger's selection or caret.
export function EditMenu() {
  const open = useEditMenuStore((state) => state.open)
  const document = useDocumentStore()
  const camera = useCameraStore()
  const pt = useProjectsStore((state) => state.getActiveProject().pt)
  const touchSelection = useCursorStore((state) => state.touchSelection)
  useCursorStore((state) => state.selectionStart)
  useCursorStore((state) => state.selectionEnd)
  useCursorStore((state) => state.index)
  useCursorStore((state) => state.virtual)
  const cursor = useCursorStore.getState()
  const selection = cursor.getSelection()

  if (!open) return null
  if (open === 'selection' && (!touchSelection || !selection)) return null

  const layout = getLayout(pt, document.columns)
  const start = caretViewportRect(
    document,
    layout,
    camera,
    selection?.start ?? cursor.getPosition(),
  )
  const end = selection
    ? caretViewportRect(document, layout, camera, selection.end)
    : start
  const top = Math.min(start.top, end.top)
  const bottom = Math.max(start.top + start.height, end.top + end.height)
  if (bottom < 0 || top > camera.viewport.height) return null

  // above the text, as on iOS, unless that's off the top of the view or (for a
  // selection) where its translation goes, which is above it in the lower
  // half of the view
  const fitsAbove = top - GAP - HEIGHT > 0
  const translationAbove = selection && bottom > camera.viewport.height / 2
  const above = fitsAbove && !translationAbove
  const centerX =
    (Math.min(start.left, end.left) + Math.max(start.left, end.left)) / 2

  const items: { label: string; action: () => void }[] = selection
    ? [
        { label: 'Cut', action: cut },
        { label: 'Copy', action: copy },
        { label: 'Paste', action: paste },
        { label: 'Select All', action: selectAll },
      ]
    : [
        { label: 'Paste', action: paste },
        { label: 'Select All', action: selectAll },
      ]

  return (
    <div
      className="absolute z-20 flex -translate-x-1/2 overflow-hidden rounded-lg bg-neutral-800 text-sm text-white shadow-lg select-none [-webkit-touch-callout:none] print:hidden"
      style={{
        left: Math.min(Math.max(centerX, 120), camera.viewport.width - 120),
        height: HEIGHT,
        ...(above ? { top: top - GAP - HEIGHT } : { top: bottom + GAP }),
      }}
      // keeps the keyboard (and the caret) where they are
      onPointerDown={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      {items.map((item, i) => (
        <button
          key={item.label}
          type="button"
          className={
            'px-3 whitespace-nowrap active:bg-neutral-600' +
            (i > 0 ? ' border-l border-neutral-600' : '')
          }
          onPointerDown={(e) => {
            // iOS shows its own Paste button to confirm reading the
            // clipboard, and doesn't repaint until it's answered, so the menu
            // goes invisible (but stays tappable) before then
            if (item.action === paste) {
              e.currentTarget.parentElement!.style.opacity = '0'
            }
          }}
          onClick={(e) => {
            e.stopPropagation()
            flushSync(() => useEditMenuStore.getState().hide())
            item.action()
          }}
        >
          {item.label}
        </button>
      ))}
    </div>
  )
}

// the selection as it's drawn
const selectedText = () =>
  toDisplayScript(
    usePieceTableStore.getState().extractSelection(),
    useDocumentStore.getState().script,
  )

async function writeClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // plain http (the dev server on the LAN) has no clipboard API, so copy
    // from a field that can't raise the keyboard
    const el = document.createElement('textarea')
    el.value = text
    el.readOnly = true
    el.style.position = 'fixed'
    el.style.opacity = '0'
    document.body.appendChild(el)
    el.setSelectionRange(0, text.length)
    const ok = document.execCommand('copy')
    el.remove()
    return ok
  }
}

function copy() {
  const text = selectedText()
  useEditMenuStore.getState().hide()
  void writeClipboard(text).then((ok) => {
    if (!ok) toast.error("Couldn't copy")
  })
}

function cut() {
  const text = selectedText()
  useEditMenuStore.getState().hide()
  void writeClipboard(text).then((ok) => {
    if (ok) usePieceTableStore.getState().deleteAtCursor(0)
    else toast.error("Couldn't cut")
  })
}

function paste() {
  useEditMenuStore.getState().hide()
  if (!navigator.clipboard?.readText) {
    toast.error('Pasting from here needs a secure (https) connection')
    return
  }
  // iOS asks first, with its own Paste button
  navigator.clipboard
    .readText()
    .then((text) => usePieceTableStore.getState().insertAtCursor(text))
    .catch(() => {})
}

function selectAll() {
  const cursor = useCursorStore.getState()
  cursor.selectAll()
  if (!cursor.getSelection()) {
    useEditMenuStore.getState().hide()
    return
  }
  // with handles, so it can be trimmed
  cursor.setTouchSelection(true)
  useEditMenuStore.getState().show('selection')
}
