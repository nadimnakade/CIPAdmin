import type { PageViewport } from 'pdfjs-dist'
import type { TextRun } from './types'
import { getFontSupplement } from './fontSupplements'

/** Project stored PDF coordinates at the current zoom. Never store CSS pixels
 * as the authoritative font size or position. */
export function projectRun(run: TextRun, viewport: PageViewport) {
  const [left, baseline] = viewport.convertToViewportPoint(run.pdfX, run.pdfY)
  const radians = run.angle * Math.PI / 180
  const [a, b, c, d] = run.textMatrix ?? [Math.cos(radians), Math.sin(radians), -Math.sin(radians), Math.cos(radians)]
  const [va, vb, vc, vd] = viewport.transform
  const scale = Math.hypot(vc, vd)
  return {
    left, baseline, scale,
    matrix: [(va * a + vc * b) / scale, (vb * a + vd * b) / scale, -(va * c + vc * d) / scale, -(vb * c + vd * d) / scale],
  }
}

export function sourceCover(run: TextRun, padding = .3) {
  // Some embedded CFF fonts report 0/0 vertical metrics (notably Mulish Black
  // in bank statements). Those are missing metrics, not zero-height glyphs.
  // A baseline-only cover leaves the old text visible underneath every edit.
  const valid = Number.isFinite(run.ascent) && Number.isFinite(run.descent)
    && run.ascent! > 0 && run.descent! <= 0 && run.ascent! > run.descent!
  const ascent = valid ? run.ascent! : .85
  const descent = valid ? run.descent! : -.2
  return {
    x: -padding,
    y: descent * run.pdfHeight - padding,
    width: (run.originalPdfWidth ?? run.pdfWidth) / Math.max(.01, Math.hypot(...(run.textMatrix?.slice(0, 2) ?? [1, 0]) as [number, number])) + padding * 2,
    height: (ascent - descent) * run.pdfHeight + padding * 2,
  }
}

let measureContext: CanvasRenderingContext2D | null = null
export function browserMetrics(run: TextRun, scale: number) {
  measureContext ??= document.createElement('canvas').getContext('2d')
  const size = run.fontSize * scale
  const supplement = run.sourceFont && getFontSupplement(run.sourceFont)
  const family = [run.browserFontFamily, supplement?.browserFamily].filter(Boolean).join(', ') || cssFontFamily(run.fontFamily)
  if (measureContext) {
    measureContext.font = `${run.fontStyle} ${cssFontWeight(run.fontWeight)} ${size}px ${family}`
    measureContext.fontKerning = 'none'
  }
  const metrics = measureContext?.measureText('Hg')
  const ascent = metrics?.fontBoundingBoxAscent ?? size * .85
  const descent = metrics?.fontBoundingBoxDescent ?? size * .2
  return { family, ascent, lineHeight: ascent + descent, size }
}

/** PDF font descriptors commonly use the semantic label `medium`, but CSS
 * only accepts `normal`, `bold`, or a numeric weight. Passing `medium` makes
 * the browser silently fall back to 400 and changes glyph widths on edit. */
export function cssFontWeight(weight: TextRun['fontWeight']) {
  return weight === 'bold' ? 700 : weight === 'medium' ? 500 : 400
}

export function cssFontFamily(name: string) {
  if (/^(sans-serif|serif|monospace)$/.test(name)) return name
  if (/courier|mono/i.test(name)) return '"Courier New", monospace'
  if (/times|serif/i.test(name) && !/sans/i.test(name)) return '"Times New Roman", serif'
  if (/helvetica|arial|sans/i.test(name)) return 'Arial, Helvetica, sans-serif'
  return `${JSON.stringify(name.replace(/^[A-Z]{6}\+/, '').replace(/[-,](Bold|Regular|Italic|Oblique).*$/i, ''))}, Arial, sans-serif`
}
