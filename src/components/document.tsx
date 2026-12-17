import { getLayout, paginate } from '@/lib/layout'
import { charRect } from '@/lib/geometry'
import {
  canUseKaraoke,
  clampSyncOffsetMs,
  findActiveMarker,
  findActiveSegmentIndex,
  karaokeHighlightTimeMs,
  musicMarkers,
} from '@/lib/karaoke'
import type { DocumentStore } from '@/lib/stores/document-store'
import { useDocumentStore } from '@/lib/stores/document-store'
import { useKaraokeStore } from '@/lib/stores/karaoke-store'
import { Page } from './page'
import { Editor } from './editor'
import { KaraokePlayer } from './karaoke-player'
import { KaraokeView } from './karaoke-view'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { Project } from '@/lib/stores/projects-store'
import { useProjectsStore } from '@/lib/stores/projects-store'
import { PAGE_GAP, pageTop, useCameraStore } from '@/lib/stores/camera-store'
import { useCanvas } from './canvas'
import { ZoomControls } from './zoom-controls'
import type { TextAnalysis } from '@/lib/words'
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
  const karaokePreview = useKaraokeStore((state) => state.preview)
  const karaokeAvailable = canUseKaraoke(project.source) && !project.importJob
  const karaokeActive =
    karaokeStoreActive && karaokeProjectId === project.id && karaokeAvailable
  const segments = project.source?.segments
  const syncOffsetMs = clampSyncOffsetMs(project.source?.syncOffsetMs)
  // nothing is lit once the song has finished
  const lighting = (state: ReturnType<typeof useKaraokeStore.getState>) =>
    karaokeActive && Boolean(segments?.length) && !state.ended
  const activeSegmentIndex = useKaraokeStore((state) =>
    segments && lighting(state)
      ? findActiveSegmentIndex(
          segments,
          karaokeHighlightTimeMs(state.currentMs, syncOffsetMs),
        )
      : -1,
  )
  const markers = musicMarkers(project.source)
  const activeMarker = useKaraokeStore((state) =>
    segments && lighting(state)
      ? findActiveMarker(
          segments,
          markers,
          karaokeHighlightTimeMs(state.currentMs, syncOffsetMs),
        )
      : null,
  )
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

  useEffect(() => {
    if (
      karaokeStoreActive &&
      (karaokeProjectId !== project.id || !karaokeAvailable)
    ) {
      useKaraokeStore.getState().exit()
    }
  }, [karaokeStoreActive, karaokeProjectId, project.id, karaokeAvailable])

  if (karaokeActive) {
    const mode = karaokePreview ? 'view' : 'edit'
    return (
      <div className="relative flex min-h-full flex-1 flex-col bg-[var(--paper-bg)]">
        <div className="relative flex-1">
          <KaraokeView
            project={project}
            document={document}
            analysis={analysis}
            display={display}
            activeSegmentIndex={activeSegmentIndex}
            activeMarker={activeMarker}
            mode={mode}
          />
        </div>
        <KaraokePlayer
          project={project}
          activeSegmentIndex={activeSegmentIndex}
          mode={mode}
          onTogglePreview={() => useKaraokeStore.getState().togglePreview()}
          onExit={() => useKaraokeStore.getState().exit()}
        />
      </div>
    )
  }

  return (
    <DocumentCanvas
      project={project}
      document={document}
      analysis={analysis}
      display={display}
    />
  )
}

interface DocumentCanvasProps {
  project: Project
  document: DocumentStore
  analysis: TextAnalysis
  display: string | null
}

function DocumentCanvas({
  project,
  document,
  analysis,
  display,
}: DocumentCanvasProps) {
  const layout = getLayout(project.pt, document.columns)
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
      <ZoomControls />
    </div>
  )
}
