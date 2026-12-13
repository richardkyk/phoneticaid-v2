import { getLayout, paginate, positionToGrid } from '@/lib/layout'
import { charRect } from '@/lib/geometry'
import { canUseKaraoke, findActiveSegmentIndex } from '@/lib/karaoke'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { Page } from './page'
import { Editor } from './editor'
import { KaraokePlayer } from './karaoke-player'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { PAGE_GAP, pageTop, useCameraStore } from '@/lib/stores/camera-store'
import { useCanvas } from './canvas'
import { ZoomControls } from './zoom-controls'
import { getAnalysis } from '@/lib/words'
import { useLexiconStore } from '@/lib/hsk'
import { usePeekKey } from './reading-aids'
import { TranslationPopover } from './translation-popover'
import { DictionaryCard } from './dictionary-card'
import { ReadingPicker } from './reading-picker'
import { getDisplayText, useScriptStore } from '@/lib/script'

// pages rendered either side of the ones in view
const OVERSCAN = 1

export const Document = () => {
  const document = useDocumentStore()
  const project = useProjectsStore((state) => state.getActiveProject())
  const karaokeStoreActive = useKaraokeStore((state) => state.active)
  const karaokeProjectId = useKaraokeStore((state) => state.projectId)
  const karaokeCurrentMs = useKaraokeStore((state) => state.currentMs)
  const karaokeAutoFollow = useKaraokeStore((state) => state.autoFollow)
  const karaokeAvailable = canUseKaraoke(project.source) && !project.importJob
  const karaokeActive =
    karaokeStoreActive && karaokeProjectId === project.id && karaokeAvailable
  const segments = project.source?.segments
  const activeSegmentIndex =
    karaokeActive && segments?.length
      ? findActiveSegmentIndex(segments, karaokeCurrentMs)
      : -1
  const activeSegment =
    activeSegmentIndex >= 0 && segments ? segments[activeSegmentIndex] : null
  const layout = getLayout(project.pt, document.columns)
  // words and their pinyin, redone once the word list has loaded
  const lexicon = useLexiconStore((state) => state.lexicon)
  useEffect(() => {
    useLexiconStore.getState().load()
  }, [])
  const analysis = getAnalysis(
    project.pt,
    lexicon,
    project.readings,
    project.pickedReadings,
  )
  // re-rendered once the converter for the script has loaded
  useScriptStore((state) => state.converters[document.script])
  const display = getDisplayText(project.pt, document.script)
  useEffect(() => {
    useScriptStore.getState().load(document.script)
  }, [document.script])
  usePeekKey()

  const linesPerPage = document.linesPerPage()

  // memoised so the pages' rows stay the same while the pages in view change
  const pages = useMemo(
    () => paginate(layout, linesPerPage),
    [layout, linesPerPage],
  )

  const viewportRef = useRef<HTMLDivElement>(null)
  const worldRef = useRef<HTMLDivElement>(null)
  useCanvas(viewportRef, worldRef)

  // the pages are laid out once at 100%, zooming only moves the camera
  const pageWidth = document.pageWidth() * document.mmX
  const pageHeight = document.pageHeight() * document.mmY
  const contentHeight = pageTop(pages.length, pageHeight) - PAGE_GAP

  const firstChar = charRect(document, 0, 0)
  const startLeft = firstChar.x * document.mmX
  const startRight = (firstChar.x + firstChar.width) * document.mmX
  const startTop = firstChar.y * document.mmY
  const startAlign: 'left' | 'right' =
    document.writingMode === 'horizontal-rtl' ||
    document.writingMode === 'vertical-rl'
      ? 'right'
      : 'left'

  useLayoutEffect(() => {
    useCameraStore.getState().setContent(
      { width: pageWidth, height: contentHeight },
      {
        left: startLeft,
        right: startRight,
        top: startTop,
        align: startAlign,
      },
    )
  }, [pageWidth, contentHeight, startLeft, startRight, startTop, startAlign])

  useEffect(() => {
    if (
      karaokeStoreActive &&
      (karaokeProjectId !== project.id || !karaokeAvailable)
    ) {
      useKaraokeStore.getState().exit()
    }
  }, [karaokeStoreActive, karaokeProjectId, project.id, karaokeAvailable])

  useEffect(() => {
    if (!karaokeActive || !karaokeAutoFollow || !activeSegment) return
    const gridPt = positionToGrid(layout, {
      index: activeSegment.charStart,
      virtual: 0,
      affinity: 'downstream',
    })
    const pageIndex = Math.floor(gridPt.row / linesPerPage)
    const lineInPage = gridPt.row % linesPerPage
    const col = Math.min(gridPt.col, document.columns - 1)
    const rect = charRect(document, lineInPage, col)
    useCameraStore.getState().reveal(
      {
        x: rect.x * document.mmX,
        y: pageTop(pageIndex, pageHeight) + rect.y * document.mmY,
        width: rect.width * document.mmX,
        height: rect.height * document.mmY,
      },
      140,
    )
  }, [
    karaokeActive,
    karaokeAutoFollow,
    activeSegment,
    layout,
    linesPerPage,
    pageHeight,
    document,
  ])

  // only the pages in view are rendered
  const [first, last] = useCameraStore(
    useShallow((camera) => {
      const top = -camera.y / camera.zoom
      const bottom = (camera.viewport.height - camera.y) / camera.zoom
      const toPage = (y: number) =>
        Math.min(
          Math.max(Math.floor(y / (pageHeight + PAGE_GAP)), 0),
          pages.length - 1,
        )
      return [
        Math.max(toPage(top) - OVERSCAN, 0),
        Math.min(toPage(bottom) + OVERSCAN, pages.length - 1),
      ]
    }),
  )

  const visiblePages: number[] = []
  for (let i = first; i <= last; i++) visiblePages.push(i)

  return (
    <div className="relative h-full overflow-hidden">
      <Editor
        viewportRef={viewportRef}
        className="bg-[var(--canvas-bg)] bg-[radial-gradient(var(--canvas-dot)_1px,transparent_1px)]"
      >
        <div
          ref={worldRef}
          className="absolute top-0 left-0 origin-top-left"
          style={{ width: `${pageWidth}px`, height: `${contentHeight}px` }}
        >
          {visiblePages.map((pageIndex) => (
            <div
              key={pageIndex}
              className="absolute left-0 w-full"
              style={{ top: `${pageTop(pageIndex, pageHeight)}px` }}
            >
              {/* in the gap above the page, so it's not part of the page and
                  never prints (printing renders the pages on their own) */}
              <div
                className="pointer-events-none absolute bottom-full flex w-full items-center justify-end text-[11px] text-muted-foreground tabular-nums select-none"
                style={{ height: `${PAGE_GAP}px` }}
              >
                Page {pageIndex + 1} of {pages.length}
              </div>
              <Page
                document={document}
                pageIndex={pageIndex}
                pageRows={pages[pageIndex]}
                layout={layout}
                analysis={analysis}
                display={display}
                activeSegment={activeSegment}
                karaokeActive={karaokeActive}
              />
            </div>
          ))}
        </div>
      </Editor>
      <TranslationPopover
        document={document}
        layout={layout}
        analysis={analysis}
      />
      <DictionaryCard document={document} layout={layout} analysis={analysis} />
      <ReadingPicker document={document} layout={layout} analysis={analysis} />
      {karaokeActive && (
        <KaraokePlayer
          project={project}
          activeSegmentIndex={activeSegmentIndex}
        />
      )}
      <ZoomControls />
    </div>
  )
}
