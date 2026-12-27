import 'regenerator-runtime/runtime.js'
import type { Font } from '@pdf-lib/fontkit'
import type { PDFFont, PDFDocument } from 'pdf-lib'
import { remapSourceFontForBrowser, type PreparedSourceText, type SourceFont } from './sourceFonts'

/** Full, locally shipped faces are used only where an embedded subset is
 * missing a character. Original glyph mappings and PDF resources stay intact. */
export type FontSupplement = {
  name: string
  data: Uint8Array
  browserFamily?: string
  hasCharacter: (character: string) => boolean
  widthAtSize: (text: string, size: number) => number
}

// Literal URLs let Vite fingerprint the fonts and respect a subfolder deployment.
// See assets/fonts/README.md for the pinned upstream source and SIL OFL license.
const faces = {
  Black: new URL('./assets/fonts/Mulish-Black.ttf', import.meta.url),
  BlackItalic: new URL('./assets/fonts/Mulish-BlackItalic.ttf', import.meta.url),
  Bold: new URL('./assets/fonts/Mulish-Bold.ttf', import.meta.url),
  BoldItalic: new URL('./assets/fonts/Mulish-BoldItalic.ttf', import.meta.url),
  Italic: new URL('./assets/fonts/Mulish-Italic.ttf', import.meta.url),
  Regular: new URL('./assets/fonts/Mulish-Regular.ttf', import.meta.url),
  SemiBold: new URL('./assets/fonts/Mulish-SemiBold.ttf', import.meta.url),
  SemiBoldItalic: new URL('./assets/fonts/Mulish-SemiBoldItalic.ttf', import.meta.url),
}

// Pinned SIL OFL faces; see assets/fonts/README.md. These are consulted only
// when the original PDF resource (and any exact Mulish supplement) lacks glyphs.
const fallbackFaces = {
  'NotoSans-Regular': new URL('./assets/fonts/NotoSans-Regular.ttf', import.meta.url),
  'NotoSans-Bold': new URL('./assets/fonts/NotoSans-Bold.ttf', import.meta.url),
  'NotoSansSymbols-Regular': new URL('./assets/fonts/NotoSansSymbols-Regular.ttf', import.meta.url),
  'NotoSansSymbols2-Regular': new URL('./assets/fonts/NotoSansSymbols2-Regular.ttf', import.meta.url),
  'NotoSansArabic-Regular': new URL('./assets/fonts/NotoSansArabic-Regular.ttf', import.meta.url),
  'NotoSansDevanagari-Regular': new URL('./assets/fonts/NotoSansDevanagari-Regular.ttf', import.meta.url),
  'NotoSansDevanagari-Bold': new URL('./assets/fonts/NotoSansDevanagari-Bold.ttf', import.meta.url),
  'NotoSansBengali-Regular': new URL('./assets/fonts/NotoSansBengali-Regular.ttf', import.meta.url),
  'NotoSansTamil-Regular': new URL('./assets/fonts/NotoSansTamil-Regular.ttf', import.meta.url),
  'NotoSansTelugu-Regular': new URL('./assets/fonts/NotoSansTelugu-Regular.ttf', import.meta.url),
}
type FallbackFace = keyof typeof fallbackFaces

type Face = keyof typeof faces
type LoadedFace = { name: string; data: Uint8Array; font: Font }
type ByteLoader = (url: URL) => Promise<Uint8Array>
const available = new WeakMap<SourceFont, FontSupplement>()
const pending = new WeakMap<SourceFont, Promise<FontSupplement | undefined>>()
const loaded = new Map<Face, Promise<LoadedFace>>()
const fallbackLoaded = new Map<FallbackFace, Promise<LoadedFace>>()
const browserFaces = new Map<string, Promise<string>>()
const embedded = new WeakMap<PDFDocument, Map<string, Promise<PDFFont>>>()
const isolatedSources = new WeakMap<PDFDocument, WeakMap<SourceFont, Promise<PDFFont>>>()
const layoutFeatures = { kern: false, liga: false, clig: false, calt: false }

function matchingFace(source: SourceFont): Face | undefined {
  let name = source.name.replace(/^[A-Z]{6}\+/, '').replace(/[\s_-]/g, '')
  // Some PDF producers append a redundant ,Bold flag to an already named face.
  name = name.replace(/,Bold$/i, '')
  if (!/^Mulish/i.test(name)) return undefined
  let style = name.slice(6)
  if (!style) style = source.fontWeight === 'bold' ? 'Bold' : 'Regular'
  if (source.fontStyle === 'italic' && !/italic$/i.test(style)) style = style === 'Regular' ? 'Italic' : `${style}Italic`
  return Object.keys(faces).find(face => face.toLowerCase() === style.toLowerCase()) as Face | undefined
}

async function fetchBytes(url: URL): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Unable to load font supplement (${response.status}).`)
  return new Uint8Array(await response.arrayBuffer())
}

async function loadFace(face: Face, loader: ByteLoader): Promise<LoadedFace> {
  const [data, fontkit] = await Promise.all([loader(faces[face]), loadFontkit()])
  const font = fontkit.create(data)
  const expected = `Mulish-${face}`
  if (font.postscriptName !== expected) throw new Error(`Font supplement is not the expected ${expected} face.`)
  return { name: expected, data, font }
}

async function loadFontkit(): Promise<typeof import('@pdf-lib/fontkit')> {
  const module = await import('@pdf-lib/fontkit')
  // Vite selects fontkit's ESM entry, while Node loads its CommonJS entry.
  return typeof module.create === 'function' ? module : module.default
}

function faceHasCharacter(font: Font, character: string): boolean {
  if (Array.from(character).length !== 1) return false
  const point = character.codePointAt(0)!
  if (!font.hasGlyphForCodePoint(point)) return false
  const glyph = font.glyphForCodePoint(point)
  // A cmap entry alone is insufficient: PDF subsets can retain cmap entries
  // whose outlines were removed. Spaces legitimately have no ink.
  return glyph.id !== 0 && (/^\s$/u.test(character) || glyph.path.toSVG().length > 0)
}

async function registerBrowserFace(face: LoadedFace, source: SourceFont): Promise<string | undefined> {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return undefined
  const family = `CIPSupplement_${face.name.replace(/[^a-z\d]/gi, '_')}_${source.fontWeight}_${source.fontStyle}`
  let loading = browserFaces.get(family)
  if (!loading) {
    loading = (async () => {
      // The outlines already encode the exact weight (e.g. 900 Black). Expose
      // the same CSS descriptor as the source so the browser never synthesizes it.
      const browserFace = new FontFace(family, face.data.slice().buffer, {
        weight: source.fontWeight === 'bold' ? '700' : '400', style: source.fontStyle,
      })
      await browserFace.load()
      document.fonts.add(browserFace)
      return family
    })()
    browserFaces.set(family, loading)
  }
  return loading
}

export function getFontSupplement(source: SourceFont): FontSupplement | undefined {
  return available.get(source)
}

/** Optional byte loader is useful for local Node verification; the application
 * fetches only its own versioned assets and never contacts a font provider. */
export function prepareFontSupplement(source: SourceFont, loader: ByteLoader = fetchBytes): Promise<FontSupplement | undefined> {
  let loading = pending.get(source)
  if (loading) return loading
  loading = (async () => {
    const match = matchingFace(source)
    if (!match) return undefined
    try {
      let faceLoading = loaded.get(match)
      if (!faceLoading) {
        faceLoading = loadFace(match, loader)
        loaded.set(match, faceLoading)
        void faceLoading.catch(() => loaded.delete(match))
      }
      const face = await faceLoading
      const browserFamily = await registerBrowserFace(face, source)
      const supplement: FontSupplement = {
        name: face.name, data: face.data, browserFamily,
        hasCharacter: character => faceHasCharacter(face.font, character),
        widthAtSize: (text, size) => Array.from(text).reduce((width, char) => width + face.font.glyphForCodePoint(char.codePointAt(0)!).advanceWidth, 0) * size / face.font.unitsPerEm,
      }
      available.set(source, supplement)
      return supplement
    } catch {
      // The existing missing-character diagnostic remains actionable when an
      // exact face is unknown or the local font asset could not be loaded.
      return undefined
    }
  })()
  pending.set(source, loading)
  return loading
}

/** Prepare only a segment missing from the source subset. Callers keep source
 * segments separate and retain their original glyph metrics and resources. */
export async function prepareSupplementText(document: PDFDocument, source: SourceFont, text: string): Promise<PreparedSourceText | undefined> {
  const supplement = getFontSupplement(source) ?? await prepareFontSupplement(source)
  if (!supplement || Array.from(text).some(char => !supplement.hasCharacter(char))) return undefined
  let documentFonts = embedded.get(document)
  if (!documentFonts) { documentFonts = new Map(); embedded.set(document, documentFonts) }
  let fontLoading = documentFonts.get(supplement.name)
  if (!fontLoading) {
    fontLoading = (async () => {
      document.registerFontkit(await loadFontkit())
      return document.embedFont(supplement.data, { subset: true, customName: supplement.name, features: layoutFeatures })
    })()
    documentFonts.set(supplement.name, fontLoading)
  }
  const font = await fontLoading
  return { encoded: font.encodeText(text), fontRef: font.ref, widthAtSize: size => font.widthOfTextAtSize(text, size) }
}

/** When a page contains several distinct resources with the same BaseFont
 * name, do not guess a resource ref. Embed PDF.js's extracted program instead;
 * its cmap is remapped to the observed Unicode glyphs without changing outlines. */
export async function prepareIsolatedSourceText(document: PDFDocument, source: SourceFont, text: string): Promise<PreparedSourceText | undefined> {
  if (!source.data || Array.from(text).some(char => !source.glyphs[char])) return undefined
  let documentFonts = isolatedSources.get(document)
  if (!documentFonts) { documentFonts = new WeakMap(); isolatedSources.set(document, documentFonts) }
  let loading = documentFonts.get(source)
  if (!loading) {
    loading = (async () => {
      const data = remapSourceFontForBrowser(source)
      if (!data) throw new Error('The extracted font program cannot be remapped safely.')
      document.registerFontkit(await loadFontkit())
      return document.embedFont(data, { subset: true, features: layoutFeatures })
    })()
    documentFonts.set(source, loading)
    void loading.catch(() => documentFonts!.delete(source))
  }
  try {
    const font = await loading
    return { encoded: font.encodeText(text), fontRef: font.ref, widthAtSize: size => font.widthOfTextAtSize(text, size) }
  } catch { return undefined }
}

async function loadFallback(name: FallbackFace): Promise<LoadedFace> {
  let pendingFace = fallbackLoaded.get(name)
  if (!pendingFace) {
    pendingFace = (async () => {
      const [data, fontkit] = await Promise.all([fetchBytes(fallbackFaces[name]), loadFontkit()])
      const font = fontkit.create(data)
      if (font.postscriptName !== name) throw new Error(`Unexpected fallback font: ${font.postscriptName}`)
      return { name, data, font }
    })()
    fallbackLoaded.set(name, pendingFace)
    void pendingFace.catch(() => fallbackLoaded.delete(name))
  }
  return pendingFace
}

async function embedFallback(document: PDFDocument, candidate: LoadedFace, text: string): Promise<PreparedSourceText> {
  let documentFonts = embedded.get(document)
  if (!documentFonts) { documentFonts = new Map(); embedded.set(document, documentFonts) }
  let fontLoading = documentFonts.get(candidate.name)
  if (!fontLoading) {
    fontLoading = (async () => {
      document.registerFontkit(await loadFontkit())
      return document.embedFont(candidate.data, { subset: true, customName: candidate.name, features: layoutFeatures })
    })()
    documentFonts.set(candidate.name, fontLoading)
  }
  const font = await fontLoading
  return { encoded: font.encodeText(text), fontRef: font.ref, widthAtSize: size => font.widthOfTextAtSize(text, size) }
}

/** Return contiguous runs in locally bundled fonts. A missing glyph is
 * explicit, never replaced by a .notdef box or a silently chosen PDF font. */
export async function prepareFallbackText(document: PDFDocument, text: string, weight: 'normal' | 'medium' | 'bold', style: 'normal' | 'italic'): Promise<(PreparedSourceText & { text: string })[] | undefined> {
  const mulish: Face = weight === 'bold' ? (style === 'italic' ? 'BoldItalic' : 'Bold')
    : weight === 'medium' ? (style === 'italic' ? 'SemiBoldItalic' : 'SemiBold')
      : (style === 'italic' ? 'Italic' : 'Regular')
  let mulishLoading = loaded.get(mulish)
  if (!mulishLoading) {
    mulishLoading = loadFace(mulish, fetchBytes)
    loaded.set(mulish, mulishLoading)
    void mulishLoading.catch(() => loaded.delete(mulish))
  }
  const candidates: LoadedFace[] = []
  try { candidates.push(await mulishLoading) } catch { /* Try the other local faces. */ }
  const names: FallbackFace[] = [
    weight === 'bold' ? 'NotoSans-Bold' : 'NotoSans-Regular',
    'NotoSansSymbols-Regular', 'NotoSansSymbols2-Regular', 'NotoSansArabic-Regular',
    weight === 'bold' ? 'NotoSansDevanagari-Bold' : 'NotoSansDevanagari-Regular',
    'NotoSansBengali-Regular', 'NotoSansTamil-Regular', 'NotoSansTelugu-Regular',
  ]
  const runs: { face: LoadedFace; text: string }[] = []
  for (const character of Array.from(text)) {
    let candidate = candidates.find(face => faceHasCharacter(face.font, character))
    for (const name of names) {
      if (candidate) break
      try {
        const face = await loadFallback(name)
        if (!candidates.includes(face)) candidates.push(face)
        if (faceHasCharacter(face.font, character)) candidate = face
      } catch { /* A failed asset cannot make an unsupported glyph look supported. */ }
    }
    if (!candidate) return undefined
    const last = runs[runs.length - 1]
    if (last?.face === candidate) last.text += character
    else runs.push({ face: candidate, text: character })
  }
  return Promise.all(runs.map(async run => ({ ...await embedFallback(document, run.face, run.text), text: run.text })))
}
