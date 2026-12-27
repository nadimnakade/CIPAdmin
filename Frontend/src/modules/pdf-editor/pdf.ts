import { PDFDocument, StandardFonts, rgb, type PDFFont, PDFName, pushGraphicsState, popGraphicsState, concatTransformationMatrix, beginText, endText, setFontAndSize, setTextMatrix, setFillingRgbColor, setCharacterSpacing, setWordSpacing, setCharacterSqueeze, setTextRise, setTextRenderingMode, showText, setGraphicsState } from 'pdf-lib'
import type { TextRun } from './types'
import { prepareSourceText, type PreparedSourceText } from './sourceFonts'
import { prepareSupplementText, prepareFallbackText, prepareIsolatedSourceText } from './fontSupplements'
import { sourceCover } from './textGeometry'
import type { RowBackgroundClear } from './rowEditing'

export class FontPreservationError extends Error {}

function unsupportedGlyph(font: PDFFont, text: string) {
  for (const character of Array.from(text)) {
    try { font.encodeText(character) }
    catch { return `${JSON.stringify(character)} (U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')})` }
  }
  return 'one of the edited characters'
}

function fontKind(family: string, weight: TextRun['fontWeight'], style: TextRun['fontStyle']) {
  const value = family.toLowerCase()
  const bold = weight === 'bold'
  const italic = style === 'italic'
  if (value.includes('courier') || value.includes('mono')) return bold ? italic ? StandardFonts.CourierBoldOblique : StandardFonts.CourierBold : italic ? StandardFonts.CourierOblique : StandardFonts.Courier
  if (value.includes('sans')) return bold ? italic ? StandardFonts.HelveticaBoldOblique : StandardFonts.HelveticaBold : italic ? StandardFonts.HelveticaOblique : StandardFonts.Helvetica
  if (value.includes('times') || value.includes('serif')) return bold ? italic ? StandardFonts.TimesRomanBoldItalic : StandardFonts.TimesRomanBold : italic ? StandardFonts.TimesRomanItalic : StandardFonts.TimesRoman
  return bold ? italic ? StandardFonts.HelveticaBoldOblique : StandardFonts.HelveticaBold : italic ? StandardFonts.HelveticaOblique : StandardFonts.Helvetica
}

export async function exportEditedPdf(source: Uint8Array, edits: TextRun[], backgroundClears: RowBackgroundClear[] = []) {
  const document = await PDFDocument.load(source)
  const fontCache = new Map<string, PDFFont>()
  const backgroundClearedIds = new Set(backgroundClears.flatMap(clear => clear.rowIds))

  for (const clear of backgroundClears) {
    document.getPage(clear.pageIndex).drawRectangle({ x: clear.x, y: clear.y, width: clear.width, height: clear.height, color: rgb(1, 1, 1), borderWidth: 0 })
  }

  // OCR runs are embedded as an invisible text layer even when unchanged,
  // making scanned pages searchable. Edited OCR runs become visible.
  for (const edit of edits.filter((item) => item.text !== item.originalText || item.modified || item.confidence !== undefined || backgroundClearedIds.has(item.id))) {
    const page = document.getPage(edit.pageIndex)
    const radians = edit.angle * Math.PI / 180
    const matrix = edit.textMatrix ?? [Math.cos(radians), Math.sin(radians), -Math.sin(radians), Math.cos(radians)]
    const [a, b, c, d] = matrix
    const segments: (PreparedSourceText & { text: string })[] = []
    const isStandard = Object.values(StandardFonts).includes(edit.sourceFont?.name as StandardFonts)
    if (edit.sourceFont && !isStandard) {
      // Keep supported characters on the original resource. Only genuinely
      // absent glyphs use a bundled full face from the SAME family and weight.
      const parts: { text: string; original: boolean }[] = []
      for (const char of Array.from(edit.text)) {
        const original = !!edit.sourceFont.glyphs[char]
        const last = parts[parts.length - 1]
        // PDF word spacing applies only to one-byte space codes. Type0 source
        // and supplement fonts need a new text position after each space.
        const spaceBoundary = !!edit.wordSpacing && (!original || edit.sourceFont.composite)
          && (char === ' ' || last?.text.endsWith(' '))
        if (last?.original === original && !spaceBoundary) last.text += char
        else parts.push({ text: char, original })
      }
      for (const part of parts) {
        if (part.original) {
          const original = prepareSourceText(document, edit.sourcePageIndex ?? edit.pageIndex, edit.sourceFont, part.text)
          if (original.ok) segments.push({ ...original.value, text: part.text })
          else if (/ambiguous resources/.test(original.reason)) {
            const isolated = await prepareIsolatedSourceText(document, edit.sourceFont, part.text)
              ?? await prepareSupplementText(document, edit.sourceFont, part.text)
            if (!isolated) throw new FontPreservationError(`${original.reason} The embedded font program could not be isolated safely; choose another font.`)
            segments.push({ ...isolated, text: part.text })
          } else throw new FontPreservationError(`${original.reason} Choose a replacement font for this text, or use characters included in the original font.`)
        } else {
          const supplement = await prepareSupplementText(document, edit.sourceFont, part.text)
          if (supplement) segments.push({ ...supplement, text: part.text })
          else {
            // A subsetted embedded font may not contain a newly typed glyph.
            // Keep the original resource for every supported character, then
            // use a deterministic standard fallback for only the missing run
            // instead of blocking the entire export.
            const kind = fontKind(edit.fontFamily, edit.fontWeight, edit.fontStyle)
            let fallback = fontCache.get(kind)
            if (!fallback) { fallback = await document.embedFont(kind); fontCache.set(kind, fallback) }
            try {
              segments.push({ text: part.text, encoded: fallback.encodeText(part.text), fontRef: fallback.ref,
                widthAtSize: size => fallback!.widthOfTextAtSize(part.text, size) })
            } catch {
              const unicode = await prepareFallbackText(document, part.text, edit.fontWeight, edit.fontStyle)
              if (!unicode) throw new FontPreservationError(`No available font can display ${unsupportedGlyph(fallback, part.text)}. Select a font with that character before saving.`)
              segments.push(...unicode)
            }
          }
        }
      }
    } else {
      const kind = fontKind(edit.fontFamily, edit.fontWeight, edit.fontStyle)
      let font = fontCache.get(kind)
      if (!font) { font = await document.embedFont(kind); fontCache.set(kind, font) }
      const parts: { text: string; standard: boolean }[] = []
      for (const char of Array.from(edit.text)) {
        let standard = true
        try { font.encodeText(char) } catch { standard = false }
        const last = parts[parts.length - 1]
        if (last?.standard === standard) last.text += char
        else parts.push({ text: char, standard })
      }
      for (const part of parts) {
        if (part.standard) segments.push({ text: part.text, encoded: font.encodeText(part.text), fontRef: font.ref,
          widthAtSize: size => font!.widthOfTextAtSize(part.text, size) })
        else {
          const unicode = await prepareFallbackText(document, part.text, edit.fontWeight, edit.fontStyle)
          if (!unicode) throw new FontPreservationError(`No available font can display ${unsupportedGlyph(font, part.text)}. Select a font with that character before saving.`)
          segments.push(...unicode)
        }
      }
    }

    // PDF.js exposes the text baseline in PDF coordinates. Cover the old glyphs,
    // then place the replacement on that same baseline.
    const backgroundOnly = backgroundClearedIds.has(edit.id) && edit.text === edit.originalText && !edit.modified
    const visible = backgroundOnly || edit.confidence === undefined || edit.text !== edit.originalText || edit.modified
    if (edit.originalText && visible && !backgroundOnly) {
      if (!edit.cover) page.pushOperators(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, edit.originalPdfX ?? edit.pdfX, edit.originalPdfY ?? edit.pdfY))
      const moved = Math.abs(edit.pdfX - (edit.originalPdfX ?? edit.pdfX)) > .01 || Math.abs(edit.pdfY - (edit.originalPdfY ?? edit.pdfY)) > .01
      page.drawRectangle({ ...(edit.cover ?? sourceCover(edit, moved ? .9 : .3)), color: edit.background ? parseCssColor(edit.background) : rgb(1, 1, 1), opacity: 1, borderWidth: 0 })
      if (!edit.cover) page.pushOperators(popGraphicsState())
    }

    const textWidth = segments.reduce((sum, segment) => sum + segment.widthAtSize(edit.fontSize), 0)
      + Math.max(0, Array.from(edit.text).length - 1) * (edit.charSpacing ?? 0) + (edit.text.match(/ /g)?.length ?? 0) * (edit.wordSpacing ?? 0)
    const availableWidth = edit.pdfWidth / Math.max(.01, Math.hypot(a, b))
    let offset = edit.textAlign === 'center' ? (availableWidth - textWidth) / 2 : edit.textAlign === 'right' ? availableWidth - textWidth : 0
    const color = parseCssColor(edit.color)
    const alpha = visible ? edit.opacity ?? 1 : 0
    const graphicsKey = page.node.newExtGState('EditInk', document.context.obj({ Type: 'ExtGState', ca: alpha, CA: alpha, BM: PDFName.of('Normal') }))
    for (const segment of segments) {
      const fontKey = page.node.newFontDictionary('EditedOriginal', segment.fontRef)
      page.pushOperators(
        pushGraphicsState(), setGraphicsState(graphicsKey), setFillingRgbColor(color.red, color.green, color.blue),
        beginText(), setFontAndSize(fontKey, edit.fontSize), setTextRenderingMode(0),
        setCharacterSpacing(edit.charSpacing ?? 0), setWordSpacing(edit.wordSpacing ?? 0), setCharacterSqueeze(100), setTextRise(0),
        setTextMatrix(a, b, c, d, edit.pdfX + a * offset, edit.pdfY + b * offset), showText(segment.encoded), endText(), popGraphicsState(),
      )
      offset += segment.widthAtSize(edit.fontSize) + Array.from(segment.text).length * (edit.charSpacing ?? 0) + (segment.text.match(/ /g)?.length ?? 0) * (edit.wordSpacing ?? 0)
    }
  }

  return document.save()
}

/**
 * Permission-encrypted PDFs can be rendered by PDF.js but cannot be opened by
 * pdf-lib.  This fallback creates a visual copy from the already-rendered
 * pages and paints edits on top, so passwordless/permission-only documents can
 * still be exported without sending their contents to a server.
 */
export async function exportRasterizedPdf(
  pages: Array<{ canvas: HTMLCanvasElement; width: number; height: number }>,
  edits: TextRun[],
  backgroundClears: RowBackgroundClear[] = [],
) {
  const pdfDocument = await PDFDocument.create()
  for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
    const source = pages[pageIndex]
    const page = pdfDocument.addPage([source.width, source.height])
    const canvas = globalThis.document.createElement('canvas')
    canvas.width = source.canvas.width
    canvas.height = source.canvas.height
    const context = canvas.getContext('2d')!
    context.drawImage(source.canvas, 0, 0)
    const scale = source.canvas.width / source.width
    for (const clear of backgroundClears.filter(item => item.pageIndex === pageIndex))
      clearRasterBackground(context, clear.x * scale, (source.height - clear.y - clear.height) * scale, clear.width * scale, clear.height * scale)
    for (const edit of edits.filter(item => item.pageIndex === pageIndex && (item.modified || item.text !== item.originalText))) {
      const x = edit.pdfX * scale
      const y = (source.height - edit.pdfY) * scale
      const angle = edit.angle * Math.PI / 180
      context.save()
      context.translate(x, y)
      context.rotate(-angle)
      const cover = edit.cover ?? sourceCover(edit)
      if (cover) {
        context.fillStyle = edit.background ?? '#ffffff'
        context.fillRect(cover.x * scale, -cover.y * scale - cover.height * scale, cover.width * scale, cover.height * scale)
      }
      context.font = `${edit.fontStyle === 'italic' ? 'italic ' : ''}${edit.fontWeight === 'bold' ? 'bold ' : ''}${Math.max(1, edit.fontSize * scale)}px ${edit.browserFontFamily ?? edit.fontFamily ?? 'sans-serif'}`
      context.fillStyle = edit.color || '#111111'
      context.textBaseline = 'alphabetic'
      context.fillText(edit.text, 0, 0)
      context.restore()
    }
    const image = await pdfDocument.embedPng(canvas.toDataURL('image/png'))
    page.drawImage(image, { x: 0, y: 0, width: source.width, height: source.height })
  }
  return pdfDocument.save()
}

function clearRasterBackground(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number) {
  const left = Math.max(0, Math.floor(x)), top = Math.max(0, Math.floor(y))
  const w = Math.min(context.canvas.width - left, Math.max(1, Math.ceil(width)))
  const h = Math.min(context.canvas.height - top, Math.max(1, Math.ceil(height)))
  if (w <= 0 || h <= 0) return
  const image = context.getImageData(left, top, w, h)
  const histogram = new Map<number, number>()
  for (let index = 0; index < image.data.length; index += 4) {
    const key = ((image.data[index] >> 4) << 8) | ((image.data[index + 1] >> 4) << 4) | (image.data[index + 2] >> 4)
    histogram.set(key, (histogram.get(key) ?? 0) + 1)
  }
  const dominant = [...histogram].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0xfff
  const background = [((dominant >> 8) & 15) * 17, ((dominant >> 4) & 15) * 17, (dominant & 15) * 17]
  for (let index = 0; index < image.data.length; index += 4) {
    if (Math.hypot(image.data[index] - background[0], image.data[index + 1] - background[1], image.data[index + 2] - background[2]) < 55)
      image.data[index] = image.data[index + 1] = image.data[index + 2] = 255
  }
  context.putImageData(image, left, top)
}

function parseCssColor(value: string) {
  const hex = value.match(/^#([\da-f]{6})$/i)
  if (hex) return rgb(parseInt(hex[1].slice(0, 2), 16) / 255, parseInt(hex[1].slice(2, 4), 16) / 255, parseInt(hex[1].slice(4, 6), 16) / 255)
  const match = value.match(/rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/i)
  if (!match) return rgb(0.08, 0.08, 0.08)
  return rgb(Number(match[1]) / 255, Number(match[2]) / 255, Number(match[3]) / 255)
}

export function downloadBytes(bytes: Uint8Array, filename: string) {
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
