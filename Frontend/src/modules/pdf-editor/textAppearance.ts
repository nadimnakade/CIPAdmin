import { OPS, type PDFPageProxy } from 'pdfjs-dist'

type TextPaint = { color?: string; opacity: number; fontName: string; fontSize: number; charSpacing: number; wordSpacing: number }
type PaintState = TextPaint & { stroke?: string; mode: number }

/** Keep text paint separate from page/table fills. TextContent intentionally
 * omits color; read the actual text graphics state rather than averaging ink. */
export async function collectTextPaints(page: PDFPageProxy) {
  const operators = await page.getOperatorList()
  let state: PaintState = { color: '#000000', stroke: '#000000', opacity: 1, fontName: '', fontSize: 0, charSpacing: 0, wordSpacing: 0, mode: 0 }
  const stack: PaintState[] = []
  const streams = new Map<string, { text: string; paints: TextPaint[]; cursor: number }>()
  const normalize = (text: string) => text.normalize('NFKC').replace(/\s/g, '')
  for (let i = 0; i < operators.fnArray.length; i++) {
    const op = operators.fnArray[i]
    const args = operators.argsArray[i] ?? []
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) stack.push({ ...state })
    else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) state = stack.pop() ?? state
    else if (op === OPS.setFont) { state.fontName = args[0]; state.fontSize = args[1] }
    else if (op === OPS.setFillRGBColor) state.color = cssRgb(args)
    else if (op === OPS.setStrokeRGBColor) state.stroke = cssRgb(args)
    else if (op === OPS.setFillColorN) state.color = undefined // Pattern: use local pixels.
    else if (op === OPS.setCharSpacing) state.charSpacing = args[0]
    else if (op === OPS.setWordSpacing) state.wordSpacing = args[0]
    else if (op === OPS.setTextRenderingMode) state.mode = args[0]
    else if (op === OPS.setGState) {
      for (const [key, value] of args[0] ?? []) {
        if (key === 'ca') state.opacity = value
        if (key === 'Font') { state.fontName = value[0]; state.fontSize = value[1] }
      }
    } else if (op === OPS.showText || op === OPS.showSpacedText || op === OPS.nextLineShowText || op === OPS.nextLineSetSpacingShowText) {
      const glyphs = args[args.length - 1]
      if (!Array.isArray(glyphs)) continue
      const text = normalize(glyphs.map(glyph => typeof glyph === 'object' && glyph ? glyph.unicode ?? '' : '').join(''))
      const stream = streams.get(state.fontName) ?? { text: '', paints: [], cursor: 0 }
      stream.text += text
      const color = (state.mode & 3) === 1 ? state.stroke : (state.mode & 3) === 3 ? undefined : state.color
      for (let j = 0; j < text.length; j++) stream.paints.push({ ...state, color })
      streams.set(state.fontName, stream)
    }
  }
  return (fontName: string, text: string): TextPaint | undefined => {
    const stream = streams.get(fontName)
    const normalized = normalize(text)
    if (!stream || !normalized) return undefined
    const start = stream.text.indexOf(normalized, stream.cursor)
    if (start < 0) return undefined
    stream.cursor = start + normalized.length
    const paint = stream.paints[start]
    // A merged run with multiple ink colors cannot be represented by one
    // solid CSS color. Do not assign an unrelated later paint operation.
    return stream.paints.slice(start, stream.cursor).every(item => item.color === paint.color && item.opacity === paint.opacity) ? paint : undefined
  }
}

function cssRgb(args: unknown[]): string | undefined {
  // Current PDF.js normalizes device RGB/gray/CMYK to a CSS color string.
  if (typeof args[0] === 'string') return args[0]
  if (args.length >= 3 && args.slice(0, 3).every(value => typeof value === 'number')) {
    return `rgb(${args.slice(0, 3).map(value => Math.round(Number(value))).join(', ')})`
  }
  return undefined
}

export function cssColorToHex(value: string): string {
  if (/^#[\da-f]{6}$/i.test(value)) return value
  if (/^#[\da-f]{3}$/i.test(value)) return `#${[...value.slice(1)].map(channel => channel + channel).join('')}`
  const channels = value.match(/[\d.]+/g)?.slice(0, 3)
  return channels?.length === 3 ? `#${channels.map(channel => Math.min(255, Math.max(0, Math.round(Number(channel)))).toString(16).padStart(2, '0')).join('')}` : '#000000'
}
