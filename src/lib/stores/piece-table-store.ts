import {
  deleteRange,
  formatRange,
  getRangeStyleState,
  getText,
  insertText,
  PieceTable,
  styleAt,
} from '../piece-table'
import {
  joinSegmentsAt,
  shiftMarkersForEdit,
  shiftSegmentsForEdit,
} from '../karaoke'
import { normalisePosition, Position } from '../layout'
import { toDisplayScript } from '../script'
import type { TranscriptSegment } from '../transcribe/types'
import { mergeStyle, normalizeStyle } from '../text-style'
import type {
  HighlightColor,
  TextColor,
  TextStyle,
  TextStylePatch,
} from '../text-style'
import { currentLayout, useCursorStore, useSelection } from './cursor-store'
import { useDocumentStore } from './document-store'
import { useHistoryStore } from './history-store'
import { useProjectsStore } from './projects-store'

// The edits in piece-table.ts replace pieces rather than change them, so a
// copy of the list is enough to keep the original as it was
const copy = (pt: PieceTable): PieceTable => ({
  ...pt,
  pieces: pt.pieces.slice(),
})

interface TextEdit {
  at: number
  deleted: number
  inserted: number
}

function shiftSegments(
  segments: ReadonlyArray<TranscriptSegment>,
  originalPt: PieceTable,
  pt: PieceTable,
  edit: TextEdit,
) {
  const shifted = shiftSegmentsForEdit(
    segments,
    edit.at,
    edit.deleted,
    edit.inserted,
  )
  const joinedLines =
    edit.deleted > 0 &&
    getText(originalPt)
      .slice(edit.at, edit.at + edit.deleted)
      .includes('\n')
  return joinedLines ? joinSegmentsAt(shifted, getText(pt), edit.at) : shifted
}

// Commits the new piece table and cursor, recording the change in the history.
// Transcript segments point into the text by character offset, so they move
// with the edit to keep karaoke timing on the right lines.
function commit(
  originalPt: PieceTable,
  before: Position,
  pt: PieceTable,
  after: Position,
  edit: TextEdit,
) {
  const setActiveProjectAttribute =
    useProjectsStore.getState().setActiveProjectAttribute
  const originalSource = useProjectsStore.getState().getActiveProject().source
  const source =
    originalSource?.segments || originalSource?.markers
      ? {
          ...originalSource,
          ...(originalSource.segments && {
            segments: shiftSegments(
              originalSource.segments,
              originalPt,
              pt,
              edit,
            ),
          }),
          ...(originalSource.markers && {
            markers: shiftMarkersForEdit(
              originalSource.markers,
              edit.at,
              edit.deleted,
              edit.inserted,
            ),
          }),
        }
      : originalSource
  const apply = (next: PieceTable, nextSource: typeof source) =>
    setActiveProjectAttribute(
      nextSource ? { pt: next, source: nextSource } : { pt: next },
    )

  useHistoryStore.getState().push({
    undo: () => {
      apply(originalPt, originalSource)
      useCursorStore.getState().setCursor(before)
    },
    redo: () => {
      apply(pt, source)
      useCursorStore.getState().setCursor(after)
    },
  })

  apply(pt, source)
  useCursorStore.getState().resetSelection()
  useCursorStore.getState().setCursor(after)
}

export interface ActiveTextStyle {
  underline: boolean
  dot: boolean
  color: TextColor | null | 'mixed'
  highlight: HighlightColor | null | 'mixed'
}

export function getActiveTextStyle(
  pt: PieceTable,
  selection: { start: Position; end: Position } | null,
  cursorIndex: number,
  pendingStyle: TextStyle | null,
): ActiveTextStyle {
  if (selection && selection.start.index < selection.end.index) {
    const { allUnderline, allDot, commonColor, commonHighlight } =
      getRangeStyleState(pt, selection.start.index, selection.end.index)
    return {
      underline: allUnderline,
      dot: allDot,
      color: commonColor,
      highlight: commonHighlight,
    }
  }
  const style =
    pendingStyle !== null
      ? normalizeStyle(pendingStyle)
      : styleAt(pt, cursorIndex)
  return {
    underline: Boolean(style?.underline),
    dot: Boolean(style?.dot),
    color: style?.color ?? null,
    highlight: style?.highlight ?? null,
  }
}

export function useActiveTextStyle(): ActiveTextStyle {
  const pt = useProjectsStore((state) => state.getActiveProject().pt)
  const selection = useSelection()
  const index = useCursorStore((state) => state.index)
  const pendingStyle = useCursorStore((state) => state.pendingStyle)
  return getActiveTextStyle(pt, selection, index, pendingStyle)
}

export function extractSelection() {
  const selection = useCursorStore.getState().getSelection()
  if (!selection) return ''

  const project = useProjectsStore.getState().getActiveProject()
  return getText(project.pt, selection.start.index, selection.end.index)
}

// the selection as it's drawn, which is what's copied
export const displayedSelection = () =>
  toDisplayScript(extractSelection(), useDocumentStore.getState().script)

export function insertAtCursor(text: string) {
  text = text.replace(/\r\n?/g, '\n')
  if (text.length === 0) return

  const project = useProjectsStore.getState().getActiveProject()
  if (!project.id) return

  const cursor = useCursorStore.getState()
  const originalPt = project.pt
  const pt = copy(originalPt)
  const before = cursor.getPosition()

  let at = normalisePosition(currentLayout(), before)
  const selection = cursor.getSelection()
  const effectiveStyle =
    cursor.pendingStyle !== null
      ? (normalizeStyle(cursor.pendingStyle) ?? null)
      : selection && selection.start.index < selection.end.index
        ? (styleAt(originalPt, selection.start.index + 1) ?? null)
        : undefined

  if (selection) {
    deleteRange(pt, selection.start.index, selection.end.index)
    at = selection.start
  }

  // typing past the end of a line fills the gap with spaces, a newline
  // just breaks the line where the text ends
  const padding = text === '\n' ? '' : ' '.repeat(at.virtual)
  if (padding.length > 0) {
    insertText(pt, at.index, padding, null)
  }
  insertText(pt, at.index + padding.length, text, effectiveStyle)

  commit(
    originalPt,
    before,
    pt,
    {
      index: at.index + padding.length + text.length,
      virtual: 0,
      affinity: 'upstream',
    },
    {
      at: at.index,
      deleted: selection ? selection.end.index - selection.start.index : 0,
      inserted: padding.length + text.length,
    },
  )
}

export function formatSelection(patch: TextStylePatch) {
  const project = useProjectsStore.getState().getActiveProject()
  if (!project.id) return

  const cursor = useCursorStore.getState()
  const selection = cursor.getSelection()
  if (selection && selection.start.index < selection.end.index) {
    const originalPt = project.pt
    const pt = copy(originalPt)
    if (!formatRange(pt, selection.start.index, selection.end.index, patch)) {
      return
    }

    const setActiveProjectAttribute =
      useProjectsStore.getState().setActiveProjectAttribute
    const { start, end } = selection
    const touch = cursor.touchSelection
    const restoreSelection = () => {
      const nextCursor = useCursorStore.getState()
      nextCursor.selectRange(start.index, end.index, false)
      nextCursor.setTouchSelection(touch)
    }

    useHistoryStore.getState().push({
      undo: () => {
        setActiveProjectAttribute({ pt: originalPt })
        restoreSelection()
      },
      redo: () => {
        setActiveProjectAttribute({ pt })
        restoreSelection()
      },
    })

    setActiveProjectAttribute({ pt })
    return
  }

  const pos = normalisePosition(currentLayout(), cursor.getPosition())
  const current = cursor.pendingStyle ?? styleAt(project.pt, pos.index)
  cursor.setPendingStyle(mergeStyle(current, patch) ?? {})
}

function toggleFlagSelection(flag: 'underline' | 'dot') {
  const project = useProjectsStore.getState().getActiveProject()
  if (!project.id) return
  const cursor = useCursorStore.getState()
  const pos = normalisePosition(currentLayout(), cursor.getPosition())
  const active = getActiveTextStyle(
    project.pt,
    cursor.getSelection(),
    pos.index,
    cursor.pendingStyle,
  )
  formatSelection({ [flag]: !active[flag] })
}

export function toggleUnderlineSelection() {
  toggleFlagSelection('underline')
}

export function toggleDotSelection() {
  toggleFlagSelection('dot')
}

export function setColorSelection(color: TextColor | null) {
  formatSelection({ color })
}

export function setHighlightSelection(color: HighlightColor | null) {
  formatSelection({ highlight: color })
}

export function deleteAtCursor(length: number) {
  const project = useProjectsStore.getState().getActiveProject()
  if (!project.id) return

  const cursor = useCursorStore.getState()
  const originalPt = project.pt
  const pt = copy(originalPt)
  const before = cursor.getPosition()

  const selection = cursor.getSelection()
  if (selection) {
    const { start, end } = selection
    if (start.index === end.index) {
      // the selection only covers empty cells, so there is nothing to delete
      cursor.resetSelection()
      cursor.setCursor(start)
      return
    }
    deleteRange(pt, start.index, end.index)
    commit(
      originalPt,
      before,
      pt,
      { ...start, virtual: 0 },
      { at: start.index, deleted: end.index - start.index, inserted: 0 },
    )
    return
  }

  if (length === 0) return

  const pos = normalisePosition(currentLayout(), before)
  if (pos.virtual > 0) {
    // in the empty cells past the end of a line, just move back a cell
    cursor.setCursor({ ...pos, virtual: pos.virtual - 1 })
    return
  }
  if (pos.index === 0) return

  const start = Math.max(0, pos.index - length)
  deleteRange(pt, start, pos.index)
  commit(
    originalPt,
    before,
    pt,
    { index: start, virtual: 0, affinity: 'downstream' },
    { at: start, deleted: pos.index - start, inserted: 0 },
  )
}
