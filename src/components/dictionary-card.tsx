import { useEffect, useState } from 'react'
import { Loader } from 'lucide-react'
import { useCameraStore } from '@/lib/stores/camera-store'
import { useCursorStore } from '@/lib/stores/cursor-store'
import { useRevealStore } from '@/lib/stores/reveal-store'
import { useUiStore } from '@/lib/stores/ui-store'
import { useReadingsStore } from '@/lib/stores/readings-store'
import type { DocumentStore } from '@/lib/stores/document-store'
import type { Layout } from '@/lib/layout'
import { popoverStyle } from '@/lib/popover'
import {
  dictionaryForm,
  lookUp,
  shardOf,
  useDictionaryStore,
} from '@/lib/dictionary'
import type { TextAnalysis, Word } from '@/lib/words'
import { toDisplayScript } from '@/lib/script'

const WIDTH = 280
// px between a finger's selection and the card, clear of its handle
const TOUCH_GAP = 24
// how long the pointer rests on a word before its card is shown
const DELAY = 300
// meanings shown per reading
const MAX_MEANINGS = 6

// The word under the pointer (or last tapped) whose card is shown, once it's
// been there a moment. Typing hides it until another word is hovered.
function useCardWord(analysis: TextAnalysis) {
  // only the character, as clicking its pinyin picks its reading
  const hovered = useRevealStore((state) =>
    state.onPinyin || !state.card ? null : state.hovered,
  )
  const word = hovered === null ? -1 : (analysis.wordAt[hovered] ?? -1)
  const [shown, setShown] = useState(-1)

  useEffect(() => {
    setShown(-1)
    if (word === -1) return
    const timer = setTimeout(() => setShown(word), DELAY)
    return () => clearTimeout(timer)
  }, [word])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Alt is for peeking at the pinyin
      if (!['Alt', 'Shift', 'Control', 'Meta'].includes(e.key)) setShown(-1)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  return shown === word ? analysis.words[word] : undefined
}

// the selected word, while it's still selected, when it was looked up
function useLookedUpWord(analysis: TextAnalysis) {
  const lookUp = useRevealStore((state) => state.lookUp)
  const selected = useCursorStore((state) =>
    isLookedUp(lookUp, state.selectionStart?.index, state.selectionEnd?.index),
  )
  if (!selected || !lookUp) return undefined
  return analysis.words[analysis.wordAt[lookUp.start] ?? -1]
}

export const isLookedUp = (
  lookUp: { start: number; end: number } | null,
  a: number | undefined,
  b: number | undefined,
) =>
  !!lookUp &&
  a !== undefined &&
  b !== undefined &&
  Math.min(a, b) === lookUp.start &&
  Math.max(a, b) === lookUp.end

interface DictionaryCardProps {
  document: DocumentStore
  layout: Layout
  analysis: TextAnalysis
}
// The meanings of the word under the pointer, beside it, from CC-CEDICT
// (credited on the card, as its license asks). Not shown while text is
// selected, which has the translation instead, unless the selection's word was
// looked up from the Cut/Copy menu.
export function DictionaryCard(props: DictionaryCardProps) {
  const { document, layout, analysis } = props
  const enabled = useUiStore((state) => state.dictionary)
  const selecting = useCursorStore(
    (state) =>
      !!state.selectionStart &&
      !!state.selectionEnd &&
      state.selectionStart.index !== state.selectionEnd.index,
  )
  // picking a reading has its own popover there
  const picking = useReadingsStore((state) => state.picking !== null)
  const hoveredWord = useCardWord(analysis)
  const lookedUp = useLookedUpWord(analysis)
  const word = lookedUp ?? (selecting ? undefined : hoveredWord)
  if (!enabled || picking || !word) return null
  return (
    <OpenDictionaryCard
      document={document}
      layout={layout}
      analysis={analysis}
      word={word}
      lookedUp={!!lookedUp}
    />
  )
}

interface OpenDictionaryCardProps extends DictionaryCardProps {
  word: Word
  lookedUp: boolean
}
// only mounted while shown, so panning doesn't re-render it while it's hidden
function OpenDictionaryCard(props: OpenDictionaryCardProps) {
  const { document, layout, analysis, word, lookedUp } = props
  const camera = useCameraStore()
  const form = dictionaryForm(word.text)
  const shard = shardOf(form)
  const dictionary = useDictionaryStore((state) => state.shards[shard])

  useEffect(() => {
    useDictionaryStore.getState().load(shard)
  }, [shard])

  const style = lookedUp
    ? popoverStyle(document, layout, camera, word.end - 1, WIDTH, TOUCH_GAP)
    : popoverStyle(document, layout, camera, word.start, WIDTH)
  if (!style) return null

  // one syllable per character, shown run together
  const pinyin = analysis.pinyin.slice(word.start, word.end).join(' ')
  const readings = dictionary ? lookUp(dictionary, form, pinyin) : []

  return (
    <div
      className="pointer-events-none absolute z-10 flex flex-col gap-2 overflow-hidden rounded-lg border bg-popover p-3 text-sm shadow-lg print:hidden"
      style={style}
    >
      <div className="font-chinese text-base">
        {toDisplayScript(word.text, document.script)}
      </div>
      {!dictionary && <Loader className="size-4 animate-spin" />}
      {dictionary && readings.length === 0 && (
        <div>
          <div className="text-xs text-muted-foreground">
            {pinyin.replaceAll(' ', '')}
          </div>
          <div className="italic text-muted-foreground">No meanings listed</div>
        </div>
      )}
      {readings.map((reading) => (
        <div key={reading.pinyin}>
          <div className="text-xs text-muted-foreground">
            {reading.pinyin.replaceAll(' ', '')}
          </div>
          <div>
            {reading.meanings.slice(0, MAX_MEANINGS).join('; ')}
            {reading.meanings.length > MAX_MEANINGS && '…'}
          </div>
        </div>
      ))}
      {readings.length > 0 && (
        <div className="text-[10px] text-muted-foreground">CC-CEDICT</div>
      )}
    </div>
  )
}
