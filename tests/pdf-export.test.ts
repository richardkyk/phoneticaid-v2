import { describe, expect, it } from 'vitest'
import { createPieceTable } from '@/lib/piece-table'
import type { PieceTable } from '@/lib/piece-table'
import {
  BOLD_FONT_SCALE,
  HIGHLIGHT_COLOR_META,
  TEXT_COLOR_META,
} from '@/lib/text-style'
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

  it('includes bold and color attributes on styled characters only', () => {
    const pt = createPieceTable('你好世界', [
      { start: 0, end: 1, bold: true },
      { start: 1, end: 2, color: 'blue' },
      { start: 2, end: 3, bold: true, color: 'red' },
    ])
    const doc = makeDocument()
    const layout = getLayout(pt, doc.columns)
    const analysis = getAnalysis(pt, lexicon)

    const payload = buildPdfExportPayload(
      'Styled',
      doc,
      layout,
      analysis,
      null,
      null,
    )

    expect(pdfExportRequestSchema.parse(payload)).toEqual(payload)
    expect(payload.pages[0].chars[0]).toMatchObject({ text: '你', bold: true })
    expect(payload.pages[0].chars[0].color).toBeUndefined()
    expect(payload.pages[0].chars[1]).toMatchObject({
      text: '好',
      color: 'blue',
    })
    expect(payload.pages[0].chars[1].bold).toBeUndefined()
    expect(payload.pages[0].chars[2]).toMatchObject({
      text: '世',
      bold: true,
      color: 'red',
    })
    expect(payload.pages[0].chars[3].bold).toBeUndefined()
    expect(payload.pages[0].chars[3].color).toBeUndefined()
  })

  it('merges highlight and underline runs and emits emphasis dots in payload', () => {
    const pt = createPieceTable('你好世界', [
      { start: 0, end: 2, highlight: 'yellow', underline: true, color: 'red' },
      { start: 2, end: 3, underline: true, dot: true },
      { start: 3, end: 4, dot: true, color: 'blue' },
    ])
    const doc = makeDocument()
    const layout = getLayout(pt, doc.columns)
    const analysis = getAnalysis(pt, lexicon)

    const payload = buildPdfExportPayload(
      'Emphasis',
      doc,
      layout,
      analysis,
      null,
      null,
    )

    expect(pdfExportRequestSchema.parse(payload)).toEqual(payload)
    expect(payload.pages[0].highlights).toHaveLength(1)
    expect(payload.pages[0].highlights[0]).toMatchObject({ color: 'yellow' })
    expect(payload.pages[0].underlines).toHaveLength(2)
    expect(payload.pages[0].underlines[0]).toMatchObject({ color: 'red' })
    expect(payload.pages[0].underlines[1].color).toBeUndefined()
    expect(payload.pages[0].emphasisDots).toHaveLength(2)
    expect(payload.pages[0].emphasisDots[0].color).toBeUndefined()
    expect(payload.pages[0].emphasisDots[1]).toMatchObject({ color: 'blue' })

    // Older payloads omitting the new optional arrays default them to []
    const parsedLegacy = pdfExportRequestSchema.parse({
      title: 'Legacy',
      pageWidthMm: 210,
      pageHeightMm: 297,
      fontSizeMm: 10,
      pinyinSizeMm: 4,
      vertical: false,
      pages: [{ wordGroups: [], pinyins: [], chars: [] }],
    })
    expect(parsedLegacy.pages[0].highlights).toEqual([])
    expect(parsedLegacy.pages[0].underlines).toEqual([])
    expect(parsedLegacy.pages[0].emphasisDots).toEqual([])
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
    expect(html).not.toContain('fonts.googleapis.com')
  })

  it('escapes all special characters cleanly', () => {
    expect(escapeHtml(`a & "b" 'c' <d>`)).toBe(
      'a &amp; &quot;b&quot; &#39;c&#39; &lt;d&gt;',
    )
  })

  it('emits bold Heiti class, optical scale, font stylesheet link, and printHex color styles', () => {
    const html = buildPrintHtml(
      {
        title: 'Styled',
        pageWidthMm: 210,
        pageHeightMm: 297,
        fontSizeMm: 10,
        pinyinSizeMm: 4,
        vertical: false,
        pages: [
          {
            wordGroups: [],
            pinyins: [],
            chars: [
              { x: 15, y: 15, w: 10, h: 10, text: '你', bold: true },
              { x: 26, y: 15, w: 10, h: 10, text: '好', color: 'green' },
              {
                x: 37,
                y: 15,
                w: 10,
                h: 10,
                text: '世',
                bold: true,
                color: 'purple',
              },
              { x: 48, y: 15, w: 10, h: 10, text: '界' },
            ],
          },
        ],
      },
      'https://example.com',
    )

    expect(html).toContain(
      '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@700&family=Noto+Sans+TC:wght@700&display=swap">',
    )
    expect(html).toContain('.ch > span.bold {')
    expect(html).toContain("'Noto Sans TC', 'Noto Sans SC'")
    expect(html).toContain(`font-size: ${10 * BOLD_FONT_SCALE}mm;`)
    expect(html).toContain('<span class="bold">你</span>')
    expect(html).toContain(
      `<span style="color:${TEXT_COLOR_META.green.printHex};">好</span>`,
    )
    expect(html).toContain(
      `<span class="bold" style="color:${TEXT_COLOR_META.purple.printHex};">世</span>`,
    )
    expect(html).toContain('<span>界</span>')
  })

  it('emits highlight, underline, and emphasis dot layers in print HTML', () => {
    const html = buildPrintHtml(
      {
        title: 'Emphasis',
        pageWidthMm: 210,
        pageHeightMm: 297,
        fontSizeMm: 10,
        pinyinSizeMm: 4,
        vertical: false,
        pages: [
          {
            wordGroups: [],
            highlights: [{ x: 15, y: 15, w: 21, h: 10, color: 'yellow' }],
            underlines: [
              { x: 15, y: 24.35, w: 21, h: 0.65, color: 'red' },
              { x: 37, y: 24.35, w: 10, h: 0.65 },
            ],
            emphasisDots: [
              { x: 19.4, y: 24.22, w: 1.2, h: 1.2 },
              { x: 30.4, y: 24.22, w: 1.2, h: 1.2, color: 'blue' },
            ],
            pinyins: [],
            chars: [{ x: 15, y: 15, w: 10, h: 10, text: '你' }],
          },
        ],
      },
      'https://example.com',
    )

    expect(html).toContain(
      `<div class="hl" style="left:15mm;top:15mm;width:21mm;height:10mm;background:${HIGHLIGHT_COLOR_META.yellow.printRgba}"></div>`,
    )
    expect(html).toContain(
      `<div class="ul" style="left:15mm;top:24.35mm;width:21mm;height:0.65mm;background:${TEXT_COLOR_META.red.printHex}"></div>`,
    )
    expect(html).toContain(
      '<div class="ul" style="left:37mm;top:24.35mm;width:10mm;height:0.65mm;background:#000000"></div>',
    )
    expect(html).toContain(
      '<div class="ed" style="left:19.4mm;top:24.22mm;width:1.2mm;height:1.2mm;background:#000000"></div>',
    )
    expect(html).toContain(
      `<div class="ed" style="left:30.4mm;top:24.22mm;width:1.2mm;height:1.2mm;background:${TEXT_COLOR_META.blue.printHex}"></div>`,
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
