import puppeteer from '@cloudflare/puppeteer'
import type { BrowserWorker } from '@cloudflare/puppeteer'
import {
  buildPrintHtml,
  pdfContentDisposition,
  pdfExportRequestSchema,
} from '@/lib/pdf-export'

// 2 MB JSON cap — enough for dozens of dense pages while guarding Worker memory
const MAX_BODY_BYTES = 2 * 1024 * 1024

export async function handlePdfExport(
  request: Request,
  browserBinding: BrowserWorker | undefined,
): Promise<Response> {
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 })
  }
  if (!browserBinding) {
    return new Response('PDF export is unavailable in this environment', {
      status: 503,
    })
  }

  const contentLength = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    return new Response('Document is too large to export', { status: 413 })
  }

  let bodyText: string
  try {
    bodyText = await request.text()
  } catch {
    return new Response('Invalid request body', { status: 400 })
  }
  if (bodyText.length > MAX_BODY_BYTES) {
    return new Response('Document is too large to export', { status: 413 })
  }

  let json: unknown
  try {
    json = JSON.parse(bodyText)
  } catch {
    return new Response('Invalid JSON payload', { status: 400 })
  }

  const parsed = pdfExportRequestSchema.safeParse(json)
  if (!parsed.success) {
    return new Response('Invalid PDF export payload', { status: 400 })
  }

  const payload = parsed.data
  const origin = new URL(request.url).origin
  const renderUrl = `${origin}/__pdf-render`
  const html = buildPrintHtml(payload, origin)

  const browser = await puppeteer.launch(browserBinding)
  try {
    const page = await browser.newPage()
    // Serve the generated HTML under the Worker's own origin so @font-face
    // requests to /fonts/KaiTi2.woff2 are same-origin (no CORS issues) while
    // aborting any unexpected external requests.
    await page.setRequestInterception(true)
    page.on('request', (req) => {
      const url = req.url()
      if (url === renderUrl) {
        void req.respond({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: html,
        })
      } else if (url.startsWith(`${origin}/fonts/`)) {
        void req.continue()
      } else {
        void req.abort()
      }
    })

    await page.goto(renderUrl, { waitUntil: 'networkidle0' })
    await page.evaluate(async () => {
      await document.fonts.ready
    })

    const pdfBytes = await page.pdf({
      preferCSSPageSize: true,
      printBackground: true,
      margin: { top: 0, right: 0, bottom: 0, left: 0 },
    })

    return new Response(new Uint8Array(pdfBytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': pdfContentDisposition(payload.title),
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'PDF generation failed'
    console.error('[pdf-export] failed:', message)
    return new Response(`PDF export failed: ${message}`, { status: 500 })
  } finally {
    await browser.close()
  }
}
