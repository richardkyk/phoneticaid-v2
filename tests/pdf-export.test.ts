import { describe, expect, it } from 'vitest'
import type { PieceTable } from '@/lib/piece-table'
import { getLayout } from '@/lib/layout'
import { parseLexicon } from '@/lib/hsk'
import { getAnalysis } from '@/lib/words'
import {
  buildPdfExportPayload,
  buildPrintHtml,
  escapeHtml,
  pdfContentDisposition,
  pdfExportRequestSchema,
  safePdfFilename,
} from '@/lib/pdf-export'
import type { PdfDocumentInput } from '@/lib/pdf-export'

const lexicon = parseLexicon(
  [
    ['你好', 'nǐ hǎo', 1],
    ['世界', 'shì jiè', 2],
    ['武汉', 'wǔ hàn', 4],
  ]
    .map((row) => row.join('\t'))
    .join('\n'),
)

function makePt(text: string): PieceTable {
  return {
    original: text,
    add: '',
    pieces: text ? [{ buffer: 'original', start: 0, length: text.length }] : [],
  }
}

function makeDocument(
  overrides: Partial<PdfDocumentInput> = {},
): PdfDocumentInput {
  return {
    layout: 'landscape',
    columns: 10,
    fontSize: 10,
    pinyinSize: 4,
    pinyinOffset: 0,
    pinyinPosition: 'bottom',
    pinyinSide: 'right',
    writingMode: 'horizontal-ltr',
    gapX: 1,
    gapY: 2,
    marginX: 15,
    marginY: 15,
    showPinyin: true,
    wordGroups: true,
    pageWidth: () => 297,
    pageHeight: () => 210,
    linesPerPage: () => 10,
    ...overrides,
  }
}

describe('buildPdfExportPayload', () => {
  it('produces valid mm coordinates for characters, pinyin, and multi-char word groups', () => {
    const pt = makePt('你好世界')
    const doc = makeDocument()
    const layout = getLayout(pt, doc.columns)
    const analysis = getAnalysis(pt, lexicon)

    const payload = buildPdfExportPayload(
      'Lesson 1',
      doc,
      layout,
      analysis,
      null,
      null,
    )

    expect(pdfExportRequestSchema.parse(payload)).toEqual(payload)
    expect(payload.title).toBe('Lesson 1')
    expect(payload.pageWidthMm).toBe(297)
    expect(payload.pageHeightMm).toBe(210)
    expect(payload.vertical).toBe(false)
    expect(payload.pages).toHaveLength(1)
    expect(payload.pages[0].chars.map((c) => c.text)).toEqual([
      '你',
      '好',
      '世',
      '界',
    ])
    expect(payload.pages[0].pinyins.map((p) => p.text)).toEqual([
      'nǐ',
      'hǎo',
      'shì',
      'jiè',
    ])
    expect(payload.pages[0].wordGroups).toHaveLength(2)
  })

  it('respects hidden pinyin mask and display script overrides', () => {
    const pt = makePt('武汉')
    const doc = makeDocument()
    const layout = getLayout(pt, doc.columns)
    const analysis = getAnalysis(pt, lexicon)
    const hidden = new Uint8Array([1, 0])

    const payload = buildPdfExportPayload(
      '武漢',
      doc,
      layout,
      analysis,
      hidden,
      '武漢',
    )

    expect(payload.pages[0].chars.map((c) => c.text)).toEqual(['武', '漢'])
    // First character pinyin is hidden, second remains
    expect(payload.pages[0].pinyins.map((p) => p.text)).toEqual(['hàn'])
  })

  it('omits pinyin when showPinyin is false', () => {
    const pt = makePt('你好')
    const doc = makeDocument({ showPinyin: false })
    const layout = getLayout(pt, doc.columns)
    const analysis = getAnalysis(pt, undefined)

    const payload = buildPdfExportPayload('', doc, layout, analysis, null, null)

    expect(payload.title).toBe('PhoneticAid')
    expect(payload.pages[0].pinyins).toEqual([])
    expect(payload.pages[0].wordGroups).toEqual([])
  })
})

describe('buildPrintHtml & escaping', () => {
  it('escapes HTML entities and sets @page size and KaiTi2 font origin', () => {
    const html = buildPrintHtml(
      {
        title: '<script>alert(1)</script>',
        pageWidthMm: 210,
        pageHeightMm: 297,
        fontSizeMm: 10,
        pinyinSizeMm: 4,
        vertical: true,
        pages: [
          {
            wordGroups: [{ x: 15, y: 15, w: 10, h: 20 }],
            pinyins: [{ x: 25, y: 15, w: 4, h: 10, text: 'nǐ' }],
            chars: [{ x: 15, y: 15, w: 10, h: 10, text: '<你>' }],
          },
        ],
      },
      'https://phoneticaid-v2.richardzxk.workers.dev/',
    )

    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).toContain('&lt;你&gt;')
    expect(html).toContain('size: 210mm 297mm;')
    expect(html).toContain(
      "url('https://phoneticaid-v2.richardzxk.workers.dev/fonts/KaiTi2.woff2')",
    )
    expect(html).toContain('writing-mode:vertical-rl;text-orientation:upright;')
  })

  it('escapes all special characters cleanly', () => {
    expect(escapeHtml(`a & "b" 'c' <d>`)).toBe(
      'a &amp; &quot;b&quot; &#39;c&#39; &lt;d&gt;',
    )
  })
})

describe('safePdfFilename & Content-Disposition', () => {
  it('preserves CJK titles and strips unsafe path characters', () => {
    expect(safePdfFilename('  下一站: 武漢/第1課  ')).toBe(
      '下一站 武漢 第1課.pdf',
    )
    expect(safePdfFilename('notes.pdf')).toBe('notes.pdf')
    expect(safePdfFilename('   ')).toBe('PhoneticAid.pdf')
  })

  it('builds valid RFC 5987 Content-Disposition for CJK filenames', () => {
    const header = pdfContentDisposition('武漢筆記')
    expect(header).toContain('filename="PhoneticAid.pdf"')
    expect(header).toContain(
      `filename*=UTF-8''${encodeURIComponent('武漢筆記.pdf')}`,
    )
  })
})
