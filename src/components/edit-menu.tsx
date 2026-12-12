import { create } from 'zustand'
import { toast } from 'sonner'
import { useCameraStore } from '@/lib/stores/camera-store'
import { useCursorStore } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { usePieceTableStore } from '@/lib/stores/piece-table-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useLexiconStore } from '@/lib/hsk'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { getAnalysis } from '@/lib/words'
import { getLayout } from '@/lib/layout'
import type { Position } from '@/lib/layout'
import { caretViewportRect } from '@/lib/popover'
import { toDisplayScript } from '@/lib/script'

// px between the menu and the text, clear of a selection handle's knob
const GAP = 20
const HEIGHT = 40

interface EditMenuState {
  // shown on the finger's selection
  open: boolean
  show: () => void
  hide: () => void
}
export const useEditMenuStore = create<EditMenuState>((set) => ({
  open: false,
  show: () => set({ open: true }),
  hide: () => set({ open: false }),
}))

// iOS only shows its own Cut/Copy menu for selections in a real text field,
// so this stands in for it on a finger's selection. (On the caret, the hidden
// input gets iOS's own menu, see editor.tsx.)
export function EditMenu() {
  const open = useEditMenuStore((state) => state.open)
  const touchSelection = useCursorStore((state) => state.touchSelection)
  useCursorStore((state) => state.selectionStart)
  useCursorStore((state) => state.selectionEnd)
  const selection = useCursorStore.getState().getSelection()

  if (!open || !touchSelection || !selection) return null
  return <OpenEditMenu selection={selection} />
}

// only mounted while shown, so panning doesn't re-render it while it's closed
function OpenEditMenu(props: {
  selection: { start: Position; end: Position }
}) {
  const { selection } = props
  const document = useDocumentStore()
  const camera = useCameraStore()
  const project = useProjectsStore((state) => state.getActiveProject())
  const pt = project.pt
  const lexicon = useLexiconStore((state) => state.lexicon)
  const dictionary = useUiStore((state) => state.dictionary)

  const layout = getLayout(pt, document.columns)
  const start = caretViewportRect(document, layout, camera, selection.start)
  const end = caretViewportRect(document, layout, camera, selection.end)
  const top = Math.min(start.top, end.top)
  const bottom = Math.max(start.top + start.height, end.top + end.height)
  if (bottom < 0 || top > camera.viewport.height) return null

  // above the text, as on iOS, unless that's off the top of the view or where
  // its translation goes, which is above it in the lower half of the view
  const fitsAbove = top - GAP - HEIGHT > 0
  const translationAbove = bottom > camera.viewport.height / 2
  const above = fitsAbove && !translationAbove
  const centerX =
    (Math.min(start.left, end.left) + Math.max(start.left, end.left)) / 2

  // a single word can be looked up in the dictionary
  const analysis = getAnalysis(
    pt,
    lexicon,
    project.readings,
    project.pickedReadings,
  )
  const word = analysis.words[analysis.wordAt[selection.start.index] ?? -1]
  const oneWord =
    !!word &&
    word.start === selection.start.index &&
    word.end === selection.end.index
  const lookUp = () => {
    useEditMenuStore.getState().hide()
    useRevealStore
      .getState()
      .setLookUp({ start: selection.start.index, end: selection.end.index })
  }

  const items = [
    { label: 'Cut', action: cut },
    { label: 'Copy', action: copy },
    ...(dictionary && oneWord ? [{ label: 'Dictionary', action: lookUp }] : []),
    { label: 'Select All', action: selectAll },
  ]

  return (
    <div
      className="absolute z-20 flex -translate-x-1/2 overflow-hidden rounded-lg bg-neutral-800 text-sm text-white shadow-lg select-none [-webkit-touch-callout:none] print:hidden"
      style={{
        left: Math.min(Math.max(centerX, 150), camera.viewport.width - 150),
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
          onClick={(e) => {
            e.stopPropagation()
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
  const selection = useCursorStore.getState().getSelection()
  const pt = useProjectsStore.getState().getActiveProject().pt
  const text = selectedText()
  useEditMenuStore.getState().hide()
  void writeClipboard(text).then((ok) => {
    if (!ok) {
      toast.error("Couldn't cut")
      return
    }
    // only the text that was copied is cut, so a selection or edit made while
    // the clipboard was written is left alone
    const now = useCursorStore.getState().getSelection()
    const unchanged =
      !!selection &&
      !!now &&
      useProjectsStore.getState().getActiveProject().pt === pt &&
      now.start.index === selection.start.index &&
      now.end.index === selection.end.index
    if (unchanged) usePieceTableStore.getState().deleteAtCursor(0)
  })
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
  useEditMenuStore.getState().show()
}
