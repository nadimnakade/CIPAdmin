import { createWorker } from 'tesseract.js'
import type { PDFPageProxy } from 'pdfjs-dist'
import type { TextRun } from './types'
import { estimateInkColor } from './textColor'

export async function analyzePageWithOcr(canvas: HTMLCanvasElement, onProgress?: (value: number) => void) {
  const worker = await createWorker('eng', 1, {
    logger: (message) => {
      if (message.status === 'recognizing text' && typeof message.progress === 'number') onProgress?.(message.progress)
    },
  })
  try {
    const result = await worker.recognize(canvas, {}, { blocks: true })
    return result.data
  } finally {
    await worker.terminate()
  }
}

export async function recognizePdfPage(page: PDFPageProxy, pageIndex: number, progress: (value: number) => void): Promise<TextRun[]> {
  const viewport = page.getViewport({ scale: 2, rotation: 0 })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  if (canvas.width * canvas.height > 24000000) throw new Error('This page is too large for local OCR.')
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  try {
    await page.render({ canvas, canvasContext: context, viewport }).promise
    const result = await analyzePageWithOcr(canvas, progress)
    const runs: TextRun[] = []
    for (const block of result.blocks ?? []) for (const paragraph of block.paragraphs) for (const line of paragraph.lines) {
      if (!line.text.trim()) continue
      const { x0, y0, x1, y1 } = line.bbox
      const [x, y] = viewport.convertToPdfPoint(x0, line.baseline.y0)
      const [cx, cy] = viewport.convertToPdfPoint(x0, y1)
      const pixels = context.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)).data
      // Most frequent pixel is the local paper color for plain scans.
      const colors = new Map<string, number>()
      for (let i = 0; i < pixels.length; i += 4) {
        const color = `rgb(${pixels[i]}, ${pixels[i + 1]}, ${pixels[i + 2]})`
        colors.set(color, (colors.get(color) ?? 0) + 1)
      }
      const background = [...colors].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'rgb(255, 255, 255)'
      const fontSize = (y1 - y0) / 2 / .9
      runs.push({ id: `ocr-${pageIndex}-${runs.length}`, pageIndex, originalText: line.text.trim(), text: line.text.trim(),
        pdfX: x, pdfY: y, pdfWidth: (x1 - x0) / 2, pdfHeight: fontSize,
        left: 0, top: 0, width: 0, height: 0, fontSize, fontFamily: 'sans-serif', fontName: 'OCR estimate', fontWeight: 'normal', fontStyle: 'normal', textAlign: 'left',
        angle: 0, color: estimateInkColor(pixels), background, confidence: line.confidence,
        cover: { x: cx - .5, y: cy - .5, width: (x1 - x0) / 2 + 1, height: (y1 - y0) / 2 + 1 },
      })
    }
    return runs
  } finally { canvas.width = 0; canvas.height = 0 }
}
