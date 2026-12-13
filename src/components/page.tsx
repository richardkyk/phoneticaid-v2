import { DocumentStore } from '@/lib/stores/document-store'
import { Fragment } from 'react/jsx-runtime'
import { Cell, Layout } from '@/lib/layout'
import {
  Cursor,
  Grid,
  Highlight,
  KaraokeHighlight,
  TextDecorations,
  TextHighlights,
} from './grid'
import { memo } from 'react'
import type { TranscriptSegment } from '@/lib/transcribe/types'
import { cn } from '@/lib/utils'
import type { TextAnalysis } from '@/lib/words'
import {
  clearHover,
  RevealedPinyin,
  trackHover,
  useHiddenPinyin,
  WordGroups,
} from './reading-aids'

interface PageProps {
  pageIndex: number
  pageRows: Cell[][]
  layout: Layout
  analysis: TextAnalysis
  // the text in the script it's drawn in, null to draw it as typed
  display: string | null
  document: DocumentStore
  activeSegment?: TranscriptSegment | null
  karaokeActive?: boolean
}
// memoised so pages already in view don't re-render as others come into view
export const Page = memo(function Page(props: PageProps) {
  const document = props.document
  const hidden = useHiddenPinyin(document, props.analysis)

  return (
    <div data-page={props.pageIndex} className="flex justify-center w-full">
      <div
        data-grid
        className={cn(
          'relative shrink-0 rounded-[4px] bg-[var(--paper-bg)] border border-[var(--paper-border)] shadow-[var(--paper-shadow)] select-none outline-none print:rounded-none print:border-0 print:bg-white print:shadow-none page',
          props.karaokeActive ? 'cursor-pointer' : 'cursor-text',
        )}
        style={{
          height: `${document.pageHeight() * document.mmY}px`,
          width: `${document.pageWidth() * document.mmX}px`,
        }}
        onPointerMove={trackHover}
        onPointerDown={trackHover}
        onPointerLeave={clearHover}
      >
        <Margins document={document} />
        <WordGroups
          document={document}
          pageRows={props.pageRows}
          analysis={props.analysis}
          hidden={hidden}
        />
        {props.karaokeActive && (
          <KaraokeHighlight
            document={document}
            pageRows={props.pageRows}
            activeSegment={props.activeSegment ?? null}
          />
        )}
        <TextHighlights document={document} pageRows={props.pageRows} />
        <Grid
          document={document}
          pageIndex={props.pageIndex}
          pageRows={props.pageRows}
          analysis={props.analysis}
          hidden={hidden}
          display={props.display}
          karaokeActive={props.karaokeActive}
        />
        <TextDecorations document={document} pageRows={props.pageRows} />
        <RevealedPinyin
          document={document}
          pageRows={props.pageRows}
          analysis={props.analysis}
          hidden={hidden}
        />
        {!props.karaokeActive && (
          <Fragment>
            <Cursor
              document={document}
              pageIndex={props.pageIndex}
              layout={props.layout}
            />
            <Highlight
              document={document}
              pageIndex={props.pageIndex}
              layout={props.layout}
            />
          </Fragment>
        )}
      </div>
    </div>
  )
})

interface MarginsProps {
  document: DocumentStore
}
const Margins = (props: MarginsProps) => {
  const marginX = props.document.marginX
  const marginY = props.document.marginY

  return (
    <Fragment>
      {/* Margins */}
      <div
        className="border-x border-[var(--margin-guide)] border-dashed absolute inset-y-0 print:hidden"
        style={{
          insetInline: `${marginX * props.document.mmX}px`,
        }}
      ></div>
      <div
        className="border-y border-[var(--margin-guide)] border-dashed absolute inset-x-0 print:hidden"
        style={{
          insetBlock: `${marginY * props.document.mmY}px`,
        }}
      ></div>
    </Fragment>
  )
}
