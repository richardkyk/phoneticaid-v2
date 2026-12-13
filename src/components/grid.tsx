import { useCursorStore, useSelection } from '@/lib/stores/cursor-store'
import { DocumentStore } from '@/lib/stores/document-store'
import { Fragment } from 'react/jsx-runtime'
import {
  Cell,
  GridPoint,
  Layout,
  positionToGrid,
  rowHighlightRuns,
  rowUnderlineRuns,
} from '@/lib/layout'
import {
  caretRect,
  charRect,
  emphasisDotRect,
  isVertical,
  pinyinRect,
  spanRect,
  underlineRect,
  wordRect,
} from '@/lib/geometry'
import type { Rect } from '@/lib/geometry'
import { rowActiveSegmentRuns } from '@/lib/karaoke'
import { highlightCssColor, styleCssColor } from '@/lib/text-style'
import type { TranscriptSegment } from '@/lib/transcribe/types'
import { cn } from '@/lib/utils'
import type { TextAnalysis } from '@/lib/words'

// absolute positioning for a rect in mm
export const rectStyle = (rect: Rect, document: DocumentStore) => ({
  left: `${rect.x * document.mmX}px`,
  top: `${rect.y * document.mmY}px`,
  width: `${rect.width * document.mmX}px`,
  height: `${rect.height * document.mmY}px`,
})

interface PinyinProps {
  document: DocumentStore
  line: number
  col: number
  index: number
  className?: string
  children: string
}
// the pinyin for the character in a cell
export const Pinyin = (props: PinyinProps) => {
  const { document } = props
  return (
    <div
      data-index={props.index}
      // clicked to pick the character's reading (see editor.tsx)
      data-pinyin=""
      className={cn(
        'absolute justify-center flex items-center font-sans whitespace-nowrap cursor-pointer text-[var(--pinyin-ink)] hover:text-[var(--brand)]',
        props.className,
      )}
      style={{
        ...rectStyle(pinyinRect(document, props.line, props.col), document),
        fontSize: `${document.pinyinSize * document.mmY}px`,
        // pinyin runs down the side of the character in vertical modes
        writingMode: isVertical(document.writingMode)
          ? 'vertical-rl'
          : undefined,
      }}
    >
      {props.children}
    </div>
  )
}

interface GridProps {
  pageIndex: number
  pageRows: Cell[][]
  document: DocumentStore
  analysis: TextAnalysis
  // characters whose pinyin is hidden (see hiddenPinyin)
  hidden: Uint8Array | null
  // the text in the script it's drawn in, null to draw it as typed
  display: string | null
  karaokeActive?: boolean
}
export const Grid = (props: GridProps) => {
  const { document, analysis, hidden, display, karaokeActive } = props
  const vertical = isVertical(document.writingMode)

  return (
    <Fragment>
      {props.pageRows.map((row, i) => {
        return row.map((cell, j) => {
          const char = charRect(document, i, cell.col)
          const reading =
            cell.index === -1 ? '' : (analysis.pinyin[cell.index] ?? '')
          // hidden pinyin keeps its (empty) spot, which is hovered to reveal
          // it and clicked to pick its reading
          const pinyin = hidden?.[cell.index] ? '' : reading
          // the newline cell keeps its marker
          const shown = display?.[cell.index]
          const content = shown && shown !== '\n' ? shown : cell.content

          return (
            <Fragment key={`${i}-${j}`}>
              {document.showPinyin && reading && (
                <Pinyin
                  document={document}
                  line={i}
                  col={cell.col}
                  index={cell.index}
                >
                  {pinyin}
                </Pinyin>
              )}
              <div
                data-index={cell.index}
                data-debug={document.debug ? '' : undefined}
                data-last={cell.col === document.columns ? '' : undefined}
                data-odd={
                  document.debug && cell.pieceIndex % 2 === 0 ? '' : undefined
                }
                data-even={
                  document.debug && cell.pieceIndex % 2 === 1 ? '' : undefined
                }
                className={cn(
                  'absolute data-[highlight]:bg-yellow-100 overflow-hidden print:[[data-debug][data-last]]:hidden data-[last]:opacity-0 data-[odd]:bg-blue-100 data-[even]:bg-red-100 [[data-debug][data-last]]:opacity-100 flex items-center justify-center print:shadow-none shadow-[0_0_0_1px_var(--cell-outline)] text-[var(--ink)] print:text-black',
                  karaokeActive ? 'cursor-pointer' : 'cursor-text',
                  'data-[last]:bg-[repeating-linear-gradient(135deg,theme(colors.gray.200),theme(colors.gray.200)_5px,transparent_5px,transparent_10px)]',
                )}
                style={rectStyle(char, document)}
              >
                <span
                  className="font-chinese"
                  data-underline={cell.style?.underline ? '' : undefined}
                  data-dot={cell.style?.dot ? '' : undefined}
                  data-color={cell.style?.color}
                  data-highlight={cell.style?.highlight}
                  style={{
                    fontSize: `${document.fontSize * document.mmY}px`,
                    color: cell.style?.color
                      ? styleCssColor(cell.style.color)
                      : undefined,
                    // use the font's vertical forms (e.g. punctuation sits top
                    // right), keeping every character upright
                    writingMode: vertical ? 'vertical-rl' : undefined,
                    textOrientation: vertical ? 'upright' : undefined,
                  }}
                >
                  {content}
                </span>
                {document.debug && (
                  <Fragment>
                    <div className="absolute print:hidden text-[10px] left-0 top-0 select-none">
                      ({i},{j})
                    </div>
                    <div className="absolute print:hidden text-[10px] left-0 bottom-0 select-none">
                      {cell.index === -1 && `+${cell.virtual}`}
                      {cell.index !== -1 &&
                        `${cell.index} [${cell.pieceIndex}]`}
                    </div>
                  </Fragment>
                )}
              </div>
            </Fragment>
          )
        })
      })}
    </Fragment>
  )
}

interface PageLayerProps {
  document: DocumentStore
  pageRows: Cell[][]
}

interface KaraokeHighlightProps {
  document: DocumentStore
  pageRows: Cell[][]
  activeSegment: TranscriptSegment | null
}

export const KaraokeHighlight = ({
  document,
  pageRows,
  activeSegment,
}: KaraokeHighlightProps) => {
  if (!activeSegment) return null
  return (
    <Fragment>
      {pageRows.map((row, line) =>
        rowActiveSegmentRuns(row, document.columns, activeSegment).map(
          (run) => (
            <div
              key={`karaoke-${line}-${run.startCol}-${run.endCol}`}
              data-karaoke-active=""
              className="pointer-events-none absolute rounded-[4px] bg-[var(--brand)]/16 ring-1 ring-[var(--brand)]/35 transition-all duration-150 print:hidden"
              style={rectStyle(
                wordRect(document, line, run.startCol, run.endCol),
                document,
              )}
            />
          ),
        ),
      )}
    </Fragment>
  )
}

export const TextHighlights = ({ document, pageRows }: PageLayerProps) => (
  <Fragment>
    {pageRows.map((row, line) =>
      rowHighlightRuns(row, document.columns).map((run) => (
        <div
          key={`${line}-${run.startCol}-${run.highlight}`}
          data-text-highlight={run.highlight}
          className="pointer-events-none absolute rounded-sm [print-color-adjust:exact]"
          style={{
            ...rectStyle(
              spanRect(document, line, run.startCol, run.endCol),
              document,
            ),
            backgroundColor: highlightCssColor(run.highlight),
          }}
        />
      )),
    )}
  </Fragment>
)

export const TextDecorations = ({ document, pageRows }: PageLayerProps) => (
  <Fragment>
    {pageRows.map((row, line) => (
      <Fragment key={line}>
        {rowUnderlineRuns(row, document.columns).map((run) => (
          <div
            key={`ul-${line}-${run.startCol}`}
            data-text-underline=""
            data-color={run.color}
            className={cn(
              'pointer-events-none absolute rounded-full [print-color-adjust:exact]',
              !run.color && 'print:bg-black',
            )}
            style={{
              ...rectStyle(
                underlineRect(document, line, run.startCol, run.endCol),
                document,
              ),
              backgroundColor: run.color
                ? styleCssColor(run.color)
                : 'var(--ink)',
            }}
          />
        ))}
        {row.map((cell) => {
          if (
            cell.col === document.columns ||
            cell.index === -1 ||
            !cell.style?.dot ||
            cell.content.trim() === ''
          ) {
            return null
          }
          return (
            <div
              key={`dot-${line}-${cell.col}`}
              data-emphasis-dot=""
              data-index={cell.index}
              data-color={cell.style.color}
              className={cn(
                'pointer-events-none absolute rounded-full [print-color-adjust:exact]',
                !cell.style.color && 'print:bg-black',
              )}
              style={{
                ...rectStyle(
                  emphasisDotRect(document, line, cell.col),
                  document,
                ),
                backgroundColor: cell.style.color
                  ? styleCssColor(cell.style.color)
                  : 'var(--ink)',
              }}
            />
          )
        })}
      </Fragment>
    ))}
  </Fragment>
)

interface CursorProps {
  document: DocumentStore
  layout: Layout
  pageIndex: number
}
export const Cursor = (props: CursorProps) => {
  const { document, layout } = props

  const focused = useCursorStore((state) => state.focused)
  const selection = useSelection()
  const index = useCursorStore((state) => state.index)
  const virtual = useCursorStore((state) => state.virtual)
  const affinity = useCursorStore((state) => state.affinity)

  const { row, col } = positionToGrid(layout, { index, virtual, affinity })

  const linesPerPage = document.linesPerPage()
  const line = row - props.pageIndex * linesPerPage
  if (line < 0 || line >= linesPerPage) return null

  const rect = caretRect(document, line, col)

  return (
    <Fragment>
      {document.debug && (
        <div className="absolute top-0 left-0 print:hidden">
          {`(${row},${col}) -> ${index}+${virtual} ${affinity}`}
        </div>
      )}
      {focused && !selection && (
        <div
          id="cursor"
          key={`${rect.x}-${rect.y}`}
          className="pointer-events-none absolute bg-[var(--brand)] opacity-100 animate-caret-blink scroll-mb-[100px] print:hidden scroll-mt-[100px]"
          style={rectStyle(rect, document)}
        ></div>
      )}
    </Fragment>
  )
}

type HighlightSpan = { row: number; startCol: number; endCol: number } // inclusive endCol

export function getHighlightSpans(
  start: GridPoint | null,
  end: GridPoint | null,
  maxCols: number,
): HighlightSpan[] {
  if (!start || !end) return []

  // normalize to document order (s <= e)
  const [s, e] =
    start.row < end.row || (start.row === end.row && start.col <= end.col)
      ? [start, end]
      : [end, start]

  // If identical caret positions -> empty selection
  if (s.row === e.row && s.col === e.col) return []

  const spans: HighlightSpan[] = []

  for (let r = s.row; r <= e.row; r++) {
    const startCol = r === s.row ? s.col : 0
    // treat end caret as exclusive, so inclusive endCol is (e.col - 1) on the last row
    const endCol = r === e.row ? e.col - 1 : maxCols - 1

    // skip if the computed end is before start (can happen when e.col === 0)
    if (endCol < startCol) continue

    spans.push({ row: r, startCol, endCol })
  }

  return spans
}

interface HighlightProps {
  pageIndex: number
  document: DocumentStore
  layout: Layout
}
export const Highlight = (props: HighlightProps) => {
  const document = props.document
  const selectionStart = useCursorStore((s) => s.selectionStart)
  const selectionEnd = useCursorStore((s) => s.selectionEnd)

  if (!selectionStart || !selectionEnd) return null

  const linesPerPage = document.linesPerPage()
  const firstLine = props.pageIndex * linesPerPage

  const spans = getHighlightSpans(
    positionToGrid(props.layout, selectionStart),
    positionToGrid(props.layout, selectionEnd),
    document.columns,
  ).filter((x) => x.row >= firstLine && x.row < firstLine + linesPerPage)

  return (
    <>
      {spans.map((span) => (
        <div
          key={`${span.row}-${span.startCol}-${span.endCol}`}
          className="absolute bg-[var(--selection-bg)] pointer-events-none print:hidden"
          style={rectStyle(
            spanRect(
              document,
              span.row - firstLine,
              span.startCol,
              span.endCol,
            ),
            document,
          )}
        />
      ))}
    </>
  )
}
