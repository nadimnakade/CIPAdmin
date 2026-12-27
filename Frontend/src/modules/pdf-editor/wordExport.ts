import { Document, Packer, Paragraph, TextRun as WordTextRun } from 'docx'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { TextRun } from './types'
import { cssColorToHex } from './textAppearance'

type PdfTextItem = { str: string; transform: number[] }

function isTextItem(item: unknown): item is PdfTextItem {
  return Boolean(item && typeof item === 'object' && 'str' in item && typeof (item as { str?: unknown }).str === 'string')
}

function toHalfPoints(item: PdfTextItem) {
  const transform = item.transform
  const points = Math.max(6, Math.min(96, Math.hypot(transform[0], transform[1])))
  return Math.round(points * 2)
}

/** Creates an editable DOCX locally from PDF text content. Image-only pages remain empty. */
export async function exportPdfToWord(pdf: PDFDocumentProxy, edits: TextRun[] = []) {
  const paragraphs: Paragraph[] = []
  const editsByPage = new Map<number, TextRun[]>()
  for (const edit of edits) {
    if (!edit.text && !edit.originalText) continue
    const page = editsByPage.get(edit.pageIndex) ?? []
    page.push(edit)
    editsByPage.set(edit.pageIndex, page)
  }

  for (let pageIndex = 0; pageIndex < pdf.numPages; pageIndex += 1) {
    const page = await pdf.getPage(pageIndex + 1)
    const content = await page.getTextContent()
    const items = content.items.filter(isTextItem) as unknown as PdfTextItem[]
    const pageEdits = editsByPage.get(pageIndex) ?? []
    if (!items.length && !pageEdits.length) {
      paragraphs.push(new Paragraph({ children: [new WordTextRun({ text: '[Scanned/image-only page — run OCR in the editor to make it editable.]', italics: true, color: '666666' })] }))
    } else if (pageEdits.length) {
      for (const run of pageEdits) {
        const text = run.text || run.originalText
        paragraphs.push(new Paragraph({ children: [new WordTextRun({
          text,
          bold: run.fontWeight === 'bold',
          italics: run.fontStyle === 'italic',
          size: Math.max(12, Math.round(run.fontSize * 2)),
          color: cssColorToHex(run.color).slice(1),
          font: run.browserFontFamily || run.fontFamily || undefined,
        })] }))
      }
    } else {
      for (const item of items) {
        paragraphs.push(new Paragraph({ children: [new WordTextRun({ text: item.str, size: toHalfPoints(item) })] }))
      }
    }
    if (pageIndex < pdf.numPages - 1) paragraphs.push(new Paragraph({ text: '', pageBreakBefore: true }))
  }

  const doc = new Document({ sections: [{ properties: {}, children: paragraphs }] })
  return Packer.toBlob(doc)
}
