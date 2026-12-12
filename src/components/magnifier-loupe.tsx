import { Fragment } from 'react'
import { create } from 'zustand'
import { charRect, isVertical, pinyinRect, spanRect } from '@/lib/geometry'
import type { Rect } from '@/lib/geometry'
import { useLexiconStore } from '@/lib/hsk'
import { getLayout, positionToGrid } from '@/lib/layout'
import {
  computeMagnifierPosition,
  computeMagnifierTransform,
  loupeDimensions,
  visibleMagnifierWindow,
} from '@/lib/magnifier-layout'
import type { MagnifierTarget } from '@/lib/magnifier-layout'
import { getDisplayText, useScriptStore } from '@/lib/script'
import { pageTop, useCameraStore } from '@/lib/stores/camera-store'
import { useSelection } from '@/lib/stores/cursor-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import type { DocumentStore } from '@/lib/stores/document-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { MOBILE_HEADER_HEIGHT } from '@/lib/mobile-chrome'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { getAnalysis } from '@/lib/words'
import { getHighlightSpans } from './grid'
import { useHiddenPinyin } from './reading-aids'

interface MagnifierState {
  target: MagnifierTarget | null
  show: (target: MagnifierTarget) => void
  hide: () => void
}

export const useMagnifierStore = create<MagnifierState>((set) => ({
  target: null,
  show: (target) => set({ target }),
  hide: () =>
    set((state) => (state.target === null ? state : { target: null })),
}))

const worldRectStyle = (
  rect: Rect,
  pageY: number,
  document: DocumentStore,
) => ({
  left: `${rect.x * document.mmX}px`,
  top: `${pageY + rect.y * document.mmY}px`,
  width: `${rect.width * document.mmX}px`,
  height: `${rect.height * document.mmY}px`,
})

export function MagnifierLoupe() {
  const target = useMagnifierStore((state) => state.target)
  if (!target) return null
  return <OpenMagnifierLoupe target={target} />
}

interface OpenMagnifierLoupeProps {
  target: MagnifierTarget
}

function OpenMagnifierLoupe({ target }: OpenMagnifierLoupeProps) {
  const document = useDocumentStore()
  const camera = useCameraStore()
  const project = useProjectsStore((state) => state.getActiveProject())
  const lexicon = useLexiconStore((state) => state.lexicon)
  const selection = useSelection()
  const peeking = useRevealStore((state) => state.peeking)
  const narrow = useIsMobile()
  const mobileChromeHidden = useUiStore((state) => state.mobileChromeHidden)
  useScriptStore((state) => state.converters[document.script])

  const layout = getLayout(project.pt, document.columns)
  const analysis = getAnalysis(
    project.pt,
    lexicon,
    project.readings,
    project.pickedReadings,
  )
  const hidden = useHiddenPinyin(document, analysis)
  const display = getDisplayText(project.pt, document.script)

  const vertical = isVertical(document.writingMode)
  const loupeSize = loupeDimensions(document.writingMode)
  const topInset = narrow && !mobileChromeHidden ? MOBILE_HEADER_HEIGHT : 0
  const pos = computeMagnifierPosition({
    fingerX: target.x,
    fingerY: target.y,
    viewport: camera.viewport,
    keyboardHeight: camera.keyboardHeight,
    loupeWidth: loupeSize.width,
    loupeHeight: loupeSize.height,
    topInset,
  })
  const { scale, tx, ty, caretWorld } = computeMagnifierTransform(
    document,
    layout,
    camera.zoom,
    target.pos,
    loupeSize,
  )
  const rows = visibleMagnifierWindow(layout, document, target.pos)

  const pageWidthPx = document.pageWidth() * document.mmX
  const pageHeightPx = document.pageHeight() * document.mmY

  const pageIndices: number[] = []
  const rowLookup = new Map<number, { pageIndex: number; lineInPage: number }>()
  for (const row of rows) {
    if (!pageIndices.includes(row.pageIndex)) pageIndices.push(row.pageIndex)
    rowLookup.set(row.row, {
      pageIndex: row.pageIndex,
      lineInPage: row.lineInPage,
    })
  }

  const highlightSpans = selection
    ? getHighlightSpans(
        positionToGrid(layout, selection.start),
        positionToGrid(layout, selection.end),
        document.columns,
      ).filter((span) => rowLookup.has(span.row))
    : []

  const minThickness = 2 / scale
  const caretWidth = vertical
    ? caretWorld.width
    : Math.max(caretWorld.width, minThickness)
  const caretHeight = vertical
    ? Math.max(caretWorld.height, minThickness)
    : caretWorld.height
  const caretLeft = caretWorld.x - (caretWidth - caretWorld.width) / 2
  const caretTop = caretWorld.y - (caretHeight - caretWorld.height) / 2

  return (
    <div
      data-magnifier=""
      aria-hidden
      className={cn(
        'pointer-events-none absolute z-30 overflow-hidden bg-[var(--paper-bg)] shadow-[0_8px_28px_rgba(0,0,0,0.22)] ring-1 ring-[var(--border)] select-none [-webkit-touch-callout:none] print:hidden',
        vertical ? 'rounded-[28px]' : 'rounded-full',
      )}
      style={{
        left: pos.left,
        top: pos.top,
        width: loupeSize.width,
        height: loupeSize.height,
      }}
    >
      <div
        className="absolute top-0 left-0"
        style={{
          transform: `translate(${tx}px, ${ty}px) scale(${scale})`,
          transformOrigin: '0 0',
        }}
      >
        {pageIndices.map((pageIndex) => (
          <div
            key={`page-${pageIndex}`}
            className="absolute bg-[var(--paper-bg)] shadow-[0_0_0_1px_var(--paper-border)]"
            style={{
              left: 0,
              top: pageTop(pageIndex, pageHeightPx),
              width: pageWidthPx,
              height: pageHeightPx,
            }}
          />
        ))}
        {rows.map((row) => {
          const pageY = pageTop(row.pageIndex, pageHeightPx)
          return row.cells.map((cell) => {
            const reading =
              cell.index === -1 ? '' : (analysis.pinyin[cell.index] ?? '')
            const isHidden = Boolean(hidden?.[cell.index])
            const isRevealed =
              isHidden &&
              (peeking ||
                (selection !== null &&
                  cell.index >= selection.start.index &&
                  cell.index < selection.end.index))
            const showReading =
              document.showPinyin && reading !== '' && (!isHidden || isRevealed)
            const shown = cell.index === -1 ? undefined : display?.[cell.index]
            const content = shown && shown !== '\n' ? shown : cell.content

            return (
              <Fragment key={`${row.row}-${cell.col}`}>
                {showReading && (
                  <div
                    className={cn(
                      'absolute flex items-center justify-center font-sans whitespace-nowrap',
                      isRevealed
                        ? 'text-[var(--brand)]'
                        : 'text-[var(--pinyin-ink)]',
                    )}
                    style={{
                      ...worldRectStyle(
                        pinyinRect(document, row.lineInPage, cell.col),
                        pageY,
                        document,
                      ),
                      fontSize: `${document.pinyinSize * document.mmY}px`,
                      writingMode: vertical ? 'vertical-rl' : undefined,
                    }}
                  >
                    {reading}
                  </div>
                )}
                <div
                  className="absolute flex items-center justify-center overflow-hidden shadow-[0_0_0_1px_var(--cell-outline)] text-[var(--ink)]"
                  style={worldRectStyle(
                    charRect(document, row.lineInPage, cell.col),
                    pageY,
                    document,
                  )}
                >
                  <span
                    className="font-chinese"
                    style={{
                      fontSize: `${document.fontSize * document.mmY}px`,
                      writingMode: vertical ? 'vertical-rl' : undefined,
                      textOrientation: vertical ? 'upright' : undefined,
                    }}
                  >
                    {content}
                  </span>
                </div>
              </Fragment>
            )
          })
        })}
        {highlightSpans.map((span) => {
          const info = rowLookup.get(span.row)!
          const pageY = pageTop(info.pageIndex, pageHeightPx)
          return (
            <div
              key={`hl-${span.row}-${span.startCol}-${span.endCol}`}
              className="absolute bg-[var(--selection-bg)]"
              style={worldRectStyle(
                spanRect(document, info.lineInPage, span.startCol, span.endCol),
                pageY,
                document,
              )}
            />
          )
        })}
        <div
          data-magnifier-caret=""
          className="absolute rounded-full bg-[var(--brand)]"
          style={{
            left: caretLeft,
            top: caretTop,
            width: caretWidth,
            height: caretHeight,
          }}
        />
      </div>
    </div>
  )
}
