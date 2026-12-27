import { OPS, type PDFPageProxy } from 'pdfjs-dist'
import { PDFDict, PDFHexString, PDFName, PDFRawStream, PDFRef, type PDFDocument } from 'pdf-lib'

export type SourceGlyph = { code: number; fontChar: string; width: number }
export type SourceFont = {
  id: string
  name: string
  type: string
  composite: boolean
  fontWeight: 'normal' | 'medium' | 'bold'
  fontStyle: 'normal' | 'italic'
  fallbackFamily: string
  glyphs: Record<string, SourceGlyph>
  data?: Uint8Array
  browserFamily?: string
}

type RendererFont = {
  name?: string; type?: string; composite?: boolean; fallbackName?: string
  data?: Uint8Array; defaultEncoding?: string[]; differences?: Record<number, string>
  toFontChar?: Map<number, number> | Record<number, number>; widths?: Record<number, number>; defaultWidth?: number
}

const glyphNames: Record<string, string> = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&',
  quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-',
  period: '.', slash: '/', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?',
  at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`',
  braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', zero: '0', one: '1', two: '2', three: '3',
  four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', Euro: '€', sterling: '£', yen: '¥',
  cent: '¢', copyright: '©', registered: '®', trademark: '™', bullet: '•', ellipsis: '…', endash: '–',
  emdash: '—', quoteleft: '‘', quoteright: '’', quotedblleft: '“', quotedblright: '”', degree: '°',
  fi: 'fi', fl: 'fl', minus: '−', multiply: '×', divide: '÷', germandbls: 'ß', AE: 'Æ', ae: 'æ',
  OE: 'Œ', oe: 'œ', Oslash: 'Ø', oslash: 'ø', dotlessi: 'ı', exclamdown: '¡', questiondown: '¿',
}

function glyphUnicode(name: string | undefined): string | undefined {
  if (!name || name === '.notdef') return undefined
  if (name.length === 1) return name
  if (glyphNames[name]) return glyphNames[name]
  if (/^uni(?:[\da-f]{4})+$/i.test(name)) return String.fromCharCode(...(name.slice(3).match(/.{4}/g) ?? []).map(v => parseInt(v, 16)))
  if (/^u[\da-f]{4,6}$/i.test(name)) {
    const point = parseInt(name.slice(1), 16)
    if (point <= 0x10ffff) return String.fromCodePoint(point)
  }
  const accents: Record<string, string> = { acute: '\u0301', grave: '\u0300', circumflex: '\u0302', tilde: '\u0303', dieresis: '\u0308', ring: '\u030a', cedilla: '\u0327', caron: '\u030c', macron: '\u0304' }
  const match = name.match(/^([A-Za-z])(acute|grave|circumflex|tilde|dieresis|ring|cedilla|caron|macron)$/)
  return match ? (match[1] + accents[match[2]]).normalize('NFC') : undefined
}

// FontFaceObject is a renderer API whose extra font fields require
// getDocument({ fontExtraProperties: true }). Never assume those fields exist.
const pageFontCache = new WeakMap<PDFPageProxy, Promise<Map<string, SourceFont>>>()
export function collectPageSourceFonts(page: PDFPageProxy): Promise<Map<string, SourceFont>> {
  let pending = pageFontCache.get(page)
  if (!pending) {
    pending = extractPageSourceFonts(page)
    pageFontCache.set(page, pending)
  }
  return pending
}

async function extractPageSourceFonts(page: PDFPageProxy): Promise<Map<string, SourceFont>> {
  const operators = await page.getOperatorList()
  const result = new Map<string, SourceFont>()
  const getFont = (id: string) => {
    const existing = result.get(id)
    if (existing) return existing
    let renderer: RendererFont
    try { renderer = page.commonObjs.get(id) as RendererFont } catch { return undefined }
    if (!renderer?.name) return undefined
    const name = renderer.name
    const font: SourceFont = {
      id, name, type: renderer.type ?? '', composite: !!renderer.composite,
      fontWeight: /bold|black|heavy|demi|semibold/i.test(name) ? 'bold' : /medium/i.test(name) ? 'medium' : 'normal',
      fontStyle: /italic|oblique/i.test(name) ? 'italic' : 'normal',
      fallbackFamily: renderer.fallbackName ?? 'sans-serif', glyphs: {}, data: renderer.data,
    }
    // Simple-font encoding also gives coverage for characters not used in this
    // page's text. Verify each inferred mapping against the actual font cmap.
    const cmap = renderer.data ? readCmap(renderer.data) : undefined
    if (!font.composite && cmap) {
      const mappings = renderer.toFontChar instanceof Map ? renderer.toFontChar.entries() : Object.entries(renderer.toFontChar ?? {})
      for (const [key, mapped] of mappings) {
        const code = Number(key)
        const unicode = glyphUnicode(renderer.differences?.[code] ?? renderer.defaultEncoding?.[code])
        const width = renderer.widths?.[code] ?? renderer.defaultWidth
        if (unicode && typeof mapped === 'number' && cmap(mapped) && typeof width === 'number' && width > 0) {
          font.glyphs[unicode] = { code, fontChar: String.fromCodePoint(mapped), width }
        }
      }
    }
    result.set(id, font)
    return font
  }
  let current: SourceFont | undefined
  const stack: (SourceFont | undefined)[] = []
  for (let i = 0; i < operators.fnArray.length; i++) {
    const op = operators.fnArray[i]
    const args = operators.argsArray[i]
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) stack.push(current)
    else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) current = stack.pop()
    else if (op === OPS.setFont) current = getFont(String(args[0]))
    else if (op === OPS.showText && current) {
      for (const glyph of args[0] as Array<number | { originalCharCode?: number; unicode?: string; fontChar?: string; width?: number; isInFont?: boolean }>) {
        if (typeof glyph === 'number' || glyph.isInFont === false || !glyph.unicode || /[\p{Cc}\p{Cf}\uFFFD]/u.test(glyph.unicode) || !glyph.fontChar || typeof glyph.originalCharCode !== 'number' || typeof glyph.width !== 'number') continue
        current.glyphs[glyph.unicode] = { code: glyph.originalCharCode, fontChar: glyph.fontChar, width: glyph.width }
      }
    }
  }
  return result
}

export function sourceFontMissingCharacters(font: SourceFont, text: string): string[] {
  return Array.from(new Set(Array.from(text).filter(char => !font.glyphs[char])))
}

/** True when the embedded font program itself advertises the character even
 * if PDF.js did not observe that glyph on the current page. */
export function sourceFontMayCover(font: SourceFont, character: string) {
  if (!font.data || Array.from(character).length !== 1) return false
  const cmap = readCmap(font.data)
  return Boolean(cmap?.(character.codePointAt(0)!))
}

export type PreparedSourceText = {
  encoded: PDFHexString
  fontRef: PDFRef
  widthAtSize: (size: number) => number
}
export type SourceTextResult = { ok: true; value: PreparedSourceText } | { ok: false; reason: string; missing?: string[] }

/** Reuse the original resource and its character codes. No font conversion or
 * replacement is involved, so existing embedded outlines and metrics survive. */
export function prepareSourceText(document: PDFDocument, pageIndex: number, font: SourceFont, text: string): SourceTextResult {
  const missing = sourceFontMissingCharacters(font, text)
  if (missing.length) return { ok: false, reason: `The original font ${font.name} does not contain every replacement character.`, missing }
  const matches = new Map<string, { ref: PDFRef; dict: PDFDict }>()
  const visited = new Set<PDFDict>()
  const visit = (resources: PDFDict | undefined) => {
    if (!resources || visited.has(resources)) return
    visited.add(resources)
    const fonts = resources.lookupMaybe(PDFName.of('Font'), PDFDict)
    for (const [, object] of fonts?.entries() ?? []) {
      const dict = document.context.lookup(object)
      if (!(dict instanceof PDFDict) || dict.lookupMaybe(PDFName.of('BaseFont'), PDFName)?.decodeText() !== font.name) continue
      // The same BaseFont can have both simple and Type0 resources, with
      // incompatible character codes. PDF.js preserves composite identity even
      // when it changes its reported font type to match the embedded program.
      const composite = dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Type0'
      if (composite !== font.composite) continue
      const ref = object instanceof PDFRef ? object : document.context.getObjectRef(dict)
      if (ref) matches.set(ref.toString(), { ref, dict })
      // Direct dictionaries are legal. Register once before referring to them.
      else {
        const registered = document.context.register(dict)
        matches.set(registered.toString(), { ref: registered, dict })
      }
    }
    const forms = resources.lookupMaybe(PDFName.of('XObject'), PDFDict)
    for (const [, object] of forms?.entries() ?? []) {
      const stream = document.context.lookup(object)
      if (stream instanceof PDFRawStream && stream.dict.lookupMaybe(PDFName.of('Subtype'), PDFName)?.decodeText() === 'Form') {
        visit(stream.dict.lookupMaybe(PDFName.of('Resources'), PDFDict))
      }
    }
  }
  visit(document.getPage(pageIndex).node.Resources())
  if (matches.size !== 1) return { ok: false, reason: matches.size ? `The source contains ambiguous resources for ${font.name}.` : `The original resource for ${font.name} could not be located.` }
  const [{ ref, dict }] = [...matches.values()]
  if (font.composite) {
    const object = dict.lookup(PDFName.of('Encoding'))
    const encoding = object instanceof PDFName ? object.decodeText() : undefined
    if (encoding !== 'Identity-H') return { ok: false, reason: `The original font ${font.name} uses an unsupported composite encoding.` }
  }
  const digits = font.composite ? 4 : 2
  const glyphs = Array.from(text, char => font.glyphs[char])
  if (glyphs.some(glyph => glyph.code < 0 || glyph.code >= 16 ** digits)) return { ok: false, reason: 'The source character code is outside the font encoding range.' }
  return { ok: true, value: {
    encoded: PDFHexString.of(glyphs.map(glyph => glyph.code.toString(16).padStart(digits, '0')).join('')),
    fontRef: ref,
    widthAtSize: size => glyphs.reduce((sum, glyph) => sum + glyph.width, 0) * size / 1000,
  } }
}

type SfntTable = { tag: number; offset: number; length: number }
const CMAP = 0x636d6170
const HEAD = 0x68656164

function sfntTables(bytes: Uint8Array): SfntTable[] | undefined {
  if (bytes.byteLength < 12) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const version = view.getUint32(0)
  if (version !== 0x00010000 && version !== 0x4f54544f && version !== 0x74727565) return undefined
  const count = view.getUint16(4)
  if (12 + count * 16 > bytes.byteLength) return undefined
  const tables: SfntTable[] = []
  for (let i = 0; i < count; i++) {
    const start = 12 + i * 16
    const table = { tag: view.getUint32(start), offset: view.getUint32(start + 8), length: view.getUint32(start + 12) }
    if (table.offset + table.length > bytes.byteLength) return undefined
    tables.push(table)
  }
  return tables
}

function readCmap(bytes: Uint8Array): ((point: number) => number) | undefined {
  const table = sfntTables(bytes)?.find(table => table.tag === CMAP)
  if (!table || table.length < 4) return undefined
  const view = new DataView(bytes.buffer, bytes.byteOffset + table.offset, table.length)
  const count = view.getUint16(2)
  const subtables: { offset: number; format: number }[] = []
  if (4 + count * 8 > table.length) return undefined
  for (let i = 0; i < count; i++) {
    const pos = 4 + i * 8
    const platform = view.getUint16(pos)
    const encoding = view.getUint16(pos + 2)
    const offset = view.getUint32(pos + 4)
    if (offset + 2 > table.length || (platform !== 0 && !(platform === 3 && [0, 1, 10].includes(encoding)))) continue
    const format = view.getUint16(offset)
    if ([4, 12].includes(format)) subtables.push({ offset, format })
  }
  subtables.sort((a, b) => b.format - a.format)
  return point => {
    for (const { offset, format } of subtables) {
      if (format === 12 && offset + 16 <= table.length) {
        const groups = view.getUint32(offset + 12)
        if (offset + 16 + groups * 12 > table.length) continue
        for (let i = 0; i < groups; i++) {
          const pos = offset + 16 + i * 12
          const from = view.getUint32(pos), to = view.getUint32(pos + 4)
          if (point >= from && point <= to) return view.getUint32(pos + 8) + point - from
        }
      } else if (format === 4 && point <= 0xffff && offset + 16 <= table.length) {
        const segments = view.getUint16(offset + 6) / 2
        if (offset + 16 + segments * 8 > table.length) continue
        for (let i = 0; i < segments; i++) {
          const end = view.getUint16(offset + 14 + i * 2)
          const start = view.getUint16(offset + 16 + segments * 2 + i * 2)
          if (point < start || point > end) continue
          const delta = view.getInt16(offset + 16 + segments * 4 + i * 2)
          const rangePos = offset + 16 + segments * 6 + i * 2
          const range = view.getUint16(rangePos)
          if (!range) return (point + delta) & 0xffff
          const glyphPos = rangePos + range + (point - start) * 2
          if (glyphPos + 2 > table.length) continue
          const glyph = view.getUint16(glyphPos)
          return glyph ? (glyph + delta) & 0xffff : 0
        }
      }
    }
    return 0
  }
}

/** PDF.js maps many embedded glyphs to private Unicode points. Registering its
 * font bytes directly makes ordinary typed text fall through to another font.
 * Replace only cmap with Unicode mappings, preserving outlines and metrics. */
export function remapSourceFontForBrowser(font: SourceFont): Uint8Array | undefined {
  if (!font.data) return undefined
  const tables = sfntTables(font.data)
  const glyphId = readCmap(font.data)
  if (!tables || !glyphId) return undefined
  const mappings = Object.entries(font.glyphs).flatMap(([unicode, glyph]) => {
    if (Array.from(unicode).length !== 1 || Array.from(glyph.fontChar).length !== 1) return []
    const id = glyphId(glyph.fontChar.codePointAt(0)!)
    return id ? [{ point: unicode.codePointAt(0)!, id }] : []
  }).sort((a, b) => a.point - b.point)
  if (!mappings.length) return undefined
  // A Windows full-Unicode format-12 cmap also supports non-BMP characters.
  const cmap = new Uint8Array(12 + 16 + mappings.length * 12)
  const map = new DataView(cmap.buffer)
  map.setUint16(2, 1); map.setUint16(4, 3); map.setUint16(6, 10); map.setUint32(8, 12)
  map.setUint16(12, 12); map.setUint32(16, cmap.length - 12); map.setUint32(24, mappings.length)
  for (let i = 0; i < mappings.length; i++) {
    const offset = 28 + i * 12
    map.setUint32(offset, mappings[i].point); map.setUint32(offset + 4, mappings[i].point); map.setUint32(offset + 8, mappings[i].id)
  }
  const records = tables.map(table => ({ tag: table.tag, data: table.tag === CMAP ? cmap : font.data!.slice(table.offset, table.offset + table.length) }))
  const align = (value: number) => (value + 3) & ~3
  const bytes = new Uint8Array(12 + records.length * 16 + records.reduce((sum, record) => sum + align(record.data.length), 0))
  bytes.set(font.data.subarray(0, 12))
  const view = new DataView(bytes.buffer)
  let offset = 12 + records.length * 16
  let headOffset: number | undefined
  for (const [index, record] of records.entries()) {
    if (record.tag === HEAD && record.data.length >= 12) { record.data.fill(0, 8, 12); headOffset = offset }
    bytes.set(record.data, offset)
    const entry = 12 + index * 16
    view.setUint32(entry, record.tag); view.setUint32(entry + 4, checksum(bytes, offset, align(record.data.length)))
    view.setUint32(entry + 8, offset); view.setUint32(entry + 12, record.data.length)
    offset += align(record.data.length)
  }
  if (headOffset !== undefined) view.setUint32(headOffset + 8, (0xb1b0afba - checksum(bytes, 0, bytes.length)) >>> 0)
  return bytes
}

function checksum(bytes: Uint8Array, offset: number, length: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let value = 0
  for (let i = offset; i < offset + length; i += 4) value = (value + view.getUint32(i)) >>> 0
  return value
}

const registered = new Map<string, Promise<string | undefined>>()
export async function registerSourceFont(font: SourceFont): Promise<string | undefined> {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return undefined
  // A shared source font can be encountered on several pages with different
  // observed composite glyph sets. Each mapping needs its own browser face.
  const signature = Object.entries(font.glyphs).map(([unicode, glyph]) => `${unicode}:${glyph.code}`).sort().join('|')
  let hash = 2166136261
  for (let i = 0; i < signature.length; i++) hash = Math.imul(hash ^ signature.charCodeAt(i), 16777619)
  const family = `CIPSource_${font.id.replace(/[^a-z\d_]/gi, '_')}_${(hash >>> 0).toString(16)}`
  let pending = registered.get(family)
  if (!pending) {
    pending = (async () => {
      const originalCmap = font.data ? readCmap(font.data) : undefined
      // Fonts such as NotoSans already expose a normal Unicode cmap. Keep
      // those bytes intact so newly typed characters use the complete source
      // face instead of a glyph subset reconstructed from observed text.
      // PDF.js private-use cmaps still need the remapped path below.
      const data = originalCmap?.(65) ? font.data : (remapSourceFontForBrowser(font) ?? font.data)
      if (!data) return undefined
      try {
        const face = new FontFace(family, data.buffer as ArrayBuffer, { weight: font.fontWeight === 'bold' ? '700' : font.fontWeight === 'medium' ? '500' : '400', style: font.fontStyle })
        await face.load()
        document.fonts.add(face)
        return family
      } catch { return undefined }
    })()
    registered.set(family, pending)
  }
  const loaded = await pending
  if (loaded) font.browserFamily = loaded
  return loaded
}
