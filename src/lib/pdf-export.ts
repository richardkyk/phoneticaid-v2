import { z } from 'zod'
import {
  charRect,
  emphasisDotRect,
  isVertical,
  pinyinRect,
  spanRect,
  underlineRect,
} from '@/lib/geometry'
import type { GeometrySettings } from '@/lib/geometry'
import { paginate, rowHighlightRuns, rowUnderlineRuns } from '@/lib/layout'
import type { Cell, Layout } from '@/lib/layout'
import {
  BOLD_FONT_SCALE,
  HIGHLIGHT_COLOR_META,
  HIGHLIGHT_COLORS,
  TEXT_COLOR_META,
  TEXT_COLORS,
} from '@/lib/text-style'
import type { TextAnalysis } from '@/lib/words'

const rectMmSchema = z.object({
  x: z.number().finite().min(-100).max(1000),
  y: z.number().finite().min(-100).max(1000),
  w: z.number().finite().min(0).max(1000),
  h: z.number().finite().min(0).max(1000),
})

const highlightItemSchema = rectMmSchema.extend({
  color: z.enum(HIGHLIGHT_COLORS),
})

const coloredRectSchema = rectMmSchema.extend({
  color: z.enum(TEXT_COLORS).optional(),
})

const textItemSchema = rectMmSchema.extend({
  text: z.string().max(64),
  bold: z.boolean().optional(),
  color: z.enum(TEXT_COLORS).optional(),
})

const pageSchema = z.object({
  wordGroups: z.array(rectMmSchema).max(3000),
  highlights: z.array(highlightItemSchema).max(5000).default([]),
  underlines: z.array(coloredRectSchema).max(5000).default([]),
  emphasisDots: z.array(coloredRectSchema).max(5000).default([]),
  pinyins: z.array(textItemSchema).max(5000),
  chars: z.array(textItemSchema).max(5000),
})

export const pdfExportRequestSchema = z.object({
  title: z.string().max(200),
  pageWidthMm: z.number().finite().min(50).max(600),
  pageHeightMm: z.number().finite().min(50).max(600),
  fontSizeMm: z.number().finite().min(1).max(120),
  pinyinSizeMm: z.number().finite().min(0).max(40),
  vertical: z.boolean(),
  pages: z.array(pageSchema).min(1).max(100),
})

export type PdfExportRequest = z.infer<typeof pdfExportRequestSchema>
export type PdfExportRequestInput = z.input<typeof pdfExportRequestSchema>
export type PdfRectMm = z.infer<typeof rectMmSchema>
export type PdfHighlightItem = z.infer<typeof highlightItemSchema>
export type PdfColoredRect = z.infer<typeof coloredRectSchema>
export type PdfTextItem = z.infer<typeof textItemSchema>
export type PdfPagePayload = z.infer<typeof pageSchema>

export interface PdfDocumentInput extends GeometrySettings {
  columns: number
  showPinyin: boolean
  wordGroups: boolean
  pageWidth: () => number
  pageHeight: () => number
  linesPerPage: () => number
}

const roundMm = (value: number) => Math.round(value * 1000) / 1000

function wordRuns(row: Array<Cell>, analysis: TextAnalysis) {
  const runs: Array<{ word: number; startCol: number; endCol: number }> = []
  for (const cell of row) {
    const word = cell.index === -1 ? -1 : analysis.wordAt[cell.index]
    if (word === -1) continue
    const last = runs.at(-1)
    if (last && last.word === word && last.endCol === cell.col - 1) {
      last.endCol = cell.col
    } else {
      runs.push({ word, startCol: cell.col, endCol: cell.col })
    }
  }
  return runs
}

/**
 * Builds the exact millimeter-positioned page payload from the current
 * document layout, readings, script display, and HSK hiding settings.
 */
export function buildPdfExportPayload(
  title: string,
  document: PdfDocumentInput,
  layout: Layout,
  analysis: TextAnalysis,
  hidden: Uint8Array | null,
  display: string | null,
): PdfExportRequest {
  const paginated = paginate(layout, document.linesPerPage())
  const pages: Array<PdfPagePayload> = paginated.map((pageRows) => {
    const wordGroups: Array<PdfRectMm> = []
    const highlights: Array<PdfHighlightItem> = []
    const underlines: Array<PdfColoredRect> = []
    const emphasisDots: Array<PdfColoredRect> = []
    const pinyins: Array<PdfTextItem> = []
    const chars: Array<PdfTextItem> = []

    pageRows.forEach((row, line) => {
      if (document.wordGroups && document.showPinyin) {
        for (const run of wordRuns(row, analysis)) {
          const word = analysis.words[run.word]
          if (word.end - word.start > 1 && !hidden?.[word.start]) {
            const rect = spanRect(document, line, run.startCol, run.endCol)
            wordGroups.push({
              x: roundMm(rect.x),
              y: roundMm(rect.y),
              w: roundMm(rect.width),
              h: roundMm(rect.height),
            })
          }
        }
      }

      for (const run of rowHighlightRuns(row, document.columns)) {
        const rect = spanRect(document, line, run.startCol, run.endCol)
        highlights.push({
          x: roundMm(rect.x),
          y: roundMm(rect.y),
          w: roundMm(rect.width),
          h: roundMm(rect.height),
          color: run.highlight,
        })
      }

      for (const run of rowUnderlineRuns(row, document.columns)) {
        const rect = underlineRect(document, line, run.startCol, run.endCol)
        underlines.push({
          x: roundMm(rect.x),
          y: roundMm(rect.y),
          w: roundMm(rect.width),
          h: roundMm(rect.height),
          ...(run.color ? { color: run.color } : {}),
        })
      }

      for (const cell of row) {
        // skip trailing newline marker cell and virtual padding cells
        if (cell.col === document.columns || cell.index === -1) continue

        const reading = analysis.pinyin[cell.index] ?? ''
        const pinyin = hidden?.[cell.index] ? '' : reading
        if (document.showPinyin && pinyin) {
          const pRect = pinyinRect(document, line, cell.col)
          pinyins.push({
            x: roundMm(pRect.x),
            y: roundMm(pRect.y),
            w: roundMm(pRect.width),
            h: roundMm(pRect.height),
            text: pinyin,
          })
        }

        const shown = display?.[cell.index]
        const content = shown && shown !== '\n' ? shown : cell.content
        if (content && content !== '\n' && content.trim() !== '') {
          const cRect = charRect(document, line, cell.col)
          chars.push({
            x: roundMm(cRect.x),
            y: roundMm(cRect.y),
            w: roundMm(cRect.width),
            h: roundMm(cRect.height),
            text: content,
            ...(cell.style?.bold ? { bold: true } : {}),
            ...(cell.style?.color ? { color: cell.style.color } : {}),
          })
          if (cell.style?.dot) {
            const dRect = emphasisDotRect(document, line, cell.col)
            emphasisDots.push({
              x: roundMm(dRect.x),
              y: roundMm(dRect.y),
              w: roundMm(dRect.width),
              h: roundMm(dRect.height),
              ...(cell.style.color ? { color: cell.style.color } : {}),
            })
          }
        }
      }
    })

    return { wordGroups, highlights, underlines, emphasisDots, pinyins, chars }
  })

  return {
    title: title.trim() || 'PhoneticAid',
    pageWidthMm: roundMm(document.pageWidth()),
    pageHeightMm: roundMm(document.pageHeight()),
    fontSizeMm: roundMm(document.fontSize),
    pinyinSizeMm: roundMm(document.pinyinSize),
    vertical: isVertical(document.writingMode),
    pages,
  }
}

export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Sanitizes a project title into a safe `.pdf` filename while preserving
 * readable Unicode (including CJK characters).
 */
export function safePdfFilename(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const base = cleaned || 'PhoneticAid'
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`
}

/**
 * Builds an RFC 5987 Content-Disposition header with an ASCII fallback plus
 * full UTF-8 filename for CJK titles.
 */
export function pdfContentDisposition(title: string): string {
  const filename = safePdfFilename(title)
  const baseWithoutExt = filename.slice(0, -4)
  const asciiBase =
    baseWithoutExt
      .replace(/[^\x20-\x7e]/g, '')
      .replace(/"/g, '')
      .trim() || 'PhoneticAid'
  const encoded = encodeURIComponent(filename)
  return `attachment; filename="${asciiBase}.pdf"; filename*=UTF-8''${encoded}`
}

/**
 * Renders a self-contained static HTML document matching PhoneticAid's print
 * stylesheet, using exact CSS millimeter coordinates and the hosted KaiTi2 font.
 */
export function buildPrintHtml(
  payload: PdfExportRequestInput,
  fontOrigin: string,
): string {
  const safeOrigin = fontOrigin.replace(/\/+$/, '')
  const pagesHtml = payload.pages
    .map((page) => {
      const groups = page.wordGroups
        .map(
          (g) =>
            `<div class="wg" style="left:${g.x}mm;top:${g.y}mm;width:${g.w}mm;height:${g.h}mm"></div>`,
        )
        .join('')
      const highlights = (page.highlights ?? [])
        .map(
          (h) =>
            `<div class="hl" style="left:${h.x}mm;top:${h.y}mm;width:${h.w}mm;height:${h.h}mm;background:${HIGHLIGHT_COLOR_META[h.color].printRgba}"></div>`,
        )
        .join('')
      const pinyins = page.pinyins
        .map(
          (p) =>
            `<div class="py" style="left:${p.x}mm;top:${p.y}mm;width:${p.w}mm;height:${p.h}mm">${escapeHtml(p.text)}</div>`,
        )
        .join('')
      const chars = page.chars
        .map((c) => {
          const classAttr = c.bold ? ' class="bold"' : ''
          const styleAttr = c.color
            ? ` style="color:${TEXT_COLOR_META[c.color].printHex};"`
            : ''
          return `<div class="ch" style="left:${c.x}mm;top:${c.y}mm;width:${c.w}mm;height:${c.h}mm"><span${classAttr}${styleAttr}>${escapeHtml(c.text)}</span></div>`
        })
        .join('')
      const underlines = (page.underlines ?? [])
        .map(
          (u) =>
            `<div class="ul" style="left:${u.x}mm;top:${u.y}mm;width:${u.w}mm;height:${u.h}mm;background:${u.color ? TEXT_COLOR_META[u.color].printHex : '#000000'}"></div>`,
        )
        .join('')
      const emphasisDots = (page.emphasisDots ?? [])
        .map(
          (d) =>
            `<div class="ed" style="left:${d.x}mm;top:${d.y}mm;width:${d.w}mm;height:${d.h}mm;background:${d.color ? TEXT_COLOR_META[d.color].printHex : '#000000'}"></div>`,
        )
        .join('')
      return `<section class="page">${groups}${highlights}${pinyins}${chars}${underlines}${emphasisDots}</section>`
    })
    .join('')

  const hasBold = payload.pages.some((page) => page.chars.some((c) => c.bold))
  const boldFontLink = hasBold
    ? '\n<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@700&family=Noto+Sans+TC:wght@700&display=swap">'
    : ''
  const verticalCharCss = payload.vertical
    ? 'writing-mode:vertical-rl;text-orientation:upright;'
    : ''
  const verticalPinyinCss = payload.vertical ? 'writing-mode:vertical-rl;' : ''

  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8">
<title>${escapeHtml(payload.title)}</title>${boldFontLink}
<style>
@font-face {
  font-family: 'KaiTi2';
  src: url('${escapeHtml(safeOrigin)}/fonts/KaiTi2.woff2') format('woff2');
  font-weight: normal;
  font-style: normal;
  font-display: block;
}
@page {
  size: ${payload.pageWidthMm}mm ${payload.pageHeightMm}mm;
  margin: 0;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
.page {
  position: relative;
  width: ${payload.pageWidthMm}mm;
  height: ${payload.pageHeightMm}mm;
  background: #ffffff;
  overflow: hidden;
  break-after: page;
  page-break-after: always;
}
.page:last-child {
  break-after: auto;
  page-break-after: auto;
}
.wg {
  position: absolute;
  border-radius: 0.6mm;
  background: rgba(31, 122, 99, 0.1);
}
.hl {
  position: absolute;
  border-radius: 0.6mm;
}
.ul,
.ed {
  position: absolute;
  border-radius: 9999px;
}
.py {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  font-family: -apple-system, BlinkMacSystemFont, 'Noto Sans', 'DejaVu Sans', 'Liberation Sans', sans-serif;
  font-size: ${payload.pinyinSizeMm}mm;
  line-height: 1;
  color: #525252;
  ${verticalPinyinCss}
}
.ch {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  color: #000000;
}
.ch > span {
  font-family: 'KaiTi2', serif;
  font-size: ${payload.fontSizeMm}mm;
  line-height: 1;
  ${verticalCharCss}
}
.ch > span.bold {
  font-family: 'Noto Sans TC', 'Noto Sans SC', 'Noto Sans CJK TC', 'Noto Sans CJK SC', 'PingFang TC', 'PingFang SC', sans-serif;
  font-weight: 700;
  font-size: ${roundMm(payload.fontSizeMm * BOLD_FONT_SCALE)}mm;
}
</style>
</head>
<body>${pagesHtml}</body>
</html>`
}
