import { PDFDocument, rgb } from 'pdf-lib'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { RedactionRect } from './redaction'
import { assertSecureRedactionMode, validateRedactionRect } from './redaction'

export type SecureFlattenOptions = {
  scale?: number
  redactions: RedactionRect[]
}

/** Rebuilds every page as an image. This removes all original text, fonts,
 * annotations and hidden content, making it appropriate for secure redaction.
 * Call from a browser/worker with an OffscreenCanvas or HTML canvas factory. */
export async function secureFlattenPdf(pdf: PDFDocumentProxy, options: SecureFlattenOptions) {
  assertSecureRedactionMode('secure-flatten')
  const scale = Math.max(1, Math.min(options.scale ?? 2, 4))
  const output = await PDFDocument.create()
  output.setTitle('Redacted PDF')
  output.setSubject('Flattened redaction export')
  for (let index = 0; index < pdf.numPages; index++) {
    const page = await pdf.getPage(index + 1)
    const baseViewport = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale })
    const canvas = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
      : Object.assign(document.createElement('canvas'), { width: Math.ceil(viewport.width), height: Math.ceil(viewport.height) })
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Canvas rendering is unavailable for secure flattening.')
    await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context as unknown as CanvasRenderingContext2D, viewport }).promise
    const pageRedactions = options.redactions.filter(rect => rect.pageIndex === index)
    for (const rect of pageRedactions) {
      validateRedactionRect(rect, baseViewport.width, baseViewport.height)
      const [x1, y1] = viewport.convertToViewportPoint(rect.x, rect.y)
      const [x2, y2] = viewport.convertToViewportPoint(rect.x + rect.width, rect.y + rect.height)
      context.fillStyle = '#000000'
      context.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1))
    }
    const blob = 'convertToBlob' in canvas ? await canvas.convertToBlob({ type: 'image/png' }) : await new Promise<Blob>((resolve, reject) => (canvas as HTMLCanvasElement).toBlob(value => value ? resolve(value) : reject(new Error('PNG encoding failed')), 'image/png'))
    const image = await output.embedPng(new Uint8Array(await blob.arrayBuffer()))
    const target = output.addPage([baseViewport.width, baseViewport.height])
    target.drawImage(image, { x: 0, y: 0, width: baseViewport.width, height: baseViewport.height })
  }
  return output.save({ useObjectStreams: true, addDefaultPage: false })
}
