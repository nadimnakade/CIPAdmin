import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { PDFDocument, beginText, endText, setFontAndSize, setTextMatrix, showText } from 'pdf-lib'
import { prepareFontSupplement, getFontSupplement, prepareSupplementText } from '../../fontSupplements.ts'
import { exportEditedPdf } from '../../pdf.ts'

const load = async url => new Uint8Array(await readFile(url))
const source = { id: 'test', name: 'Mulish-Black', type: 'Type1', composite: false, fontWeight: 'bold', fontStyle: 'normal', fallbackFamily: 'sans-serif', glyphs: { '8': { code: 56, fontChar: '8', width: 600 } } }
const originalGlyphs = structuredClone(source.glyphs)
const supplement = await prepareFontSupplement(source, load)
assert.ok(supplement, 'The local full Black face must load')
assert.equal(supplement.name, 'Mulish-Black')
assert.equal(getFontSupplement(source), supplement)
assert.deepEqual(source.glyphs, originalGlyphs, 'Supplementation must not mutate the embedded subset mapping')
assert.ok(Array.from('0123456789,.₹').every(char => supplement.hasCharacter(char)))
assert.equal(supplement.hasCharacter('🧪'), false, 'Unknown glyphs must still be rejected')
assert.equal(supplement.widthAtSize('79', 9.6), 11.52, 'Supplement digits must keep the original numeric advance')

for (const face of ['Regular', 'SemiBold', 'Bold', 'Black', 'Italic', 'SemiBoldItalic', 'BoldItalic', 'BlackItalic']) {
  const font = { ...source, name: `ABCDEF+Mulish-${face}`, fontWeight: /Bold|Black/.test(face) ? 'bold' : 'normal', fontStyle: /Italic/.test(face) ? 'italic' : 'normal' }
  const loaded = await prepareFontSupplement(font, load)
  assert.equal(loaded?.name, `Mulish-${face}`, 'The selected source face must resolve without weight substitution')
}
assert.equal(await prepareFontSupplement({ ...source, name: 'Unrelated-Black' }, load), undefined)
assert.equal(await prepareFontSupplement({ ...source, name: 'Mulish-Light' }, load), undefined, 'Unknown face weights must not silently become regular or bold')

const document = await PDFDocument.create()
const page = document.addPage([240, 120])
const prepared = await prepareSupplementText(document, source, '79')
assert.ok(prepared)
assert.equal(prepared.widthAtSize(9.6), 11.52)
assert.equal(await prepareSupplementText(document, source, '🧪'), undefined)
const key = page.node.newFontDictionary('Supplement', prepared.fontRef)
page.pushOperators(beginText(), setFontAndSize(key, 9.6), setTextMatrix(1, 0, 0, 1, 20, 40), showText(prepared.encoded), endText())
const task = getDocument({ data: await document.save(), fontExtraProperties: true })
try {
  const pdf = await task.promise
  const outputPage = await pdf.getPage(1)
  const text = await outputPage.getTextContent()
  await outputPage.getOperatorList()
  const written = text.items.find(item => item.str === '79')
  assert.ok(written, 'Supplement glyphs must remain searchable after export')
  assert.equal(outputPage.commonObjs.get(written.fontName).name, 'Mulish-Black')
  assert.equal(written.height, 9.6)
} finally { await task.destroy() }

// Type0 supplement spaces do not respond to PDF word spacing. Export must
// position each following word explicitly, including right-aligned text.
const spacedDocument = await PDFDocument.create()
spacedDocument.addPage([240, 120])
const spacedSource = await spacedDocument.save()
for (const charSpacing of [0, .75]) {
  const run = {
    id: 'spaced-supplement', pageIndex: 0, originalText: '', text: '7 9',
    pdfX: 20, pdfY: 40, pdfWidth: 100, pdfHeight: 9.6,
    left: 20, top: 0, width: 100, height: 9.6,
    fontSize: 9.6, fontFamily: source.name, fontName: source.id, sourceFont: source,
    fontWeight: source.fontWeight, fontStyle: source.fontStyle,
    textAlign: 'right', color: '#000000', angle: 0, wordSpacing: 5, charSpacing,
  }
  const exported = await exportEditedPdf(spacedSource, [run])
  const exportedTask = getDocument({ data: exported })
  try {
    const exportedPdf = await exportedTask.promise
    const exportedText = await (await exportedPdf.getPage(1)).getTextContent()
    const ink = exportedText.items.filter(item => item.str?.trim())
    const expectedWidth = supplement.widthAtSize(run.text, run.fontSize) + run.wordSpacing + 2 * charSpacing
    const left = ink[0].transform[4]
    const last = ink[ink.length - 1]
    // PDF.js may combine adjacent segments, but its final width includes the
    // inter-word displacement and excludes trailing character spacing.
    const right = last.transform[4] + last.width
    assert.ok(Math.abs(left - (run.pdfX + run.pdfWidth - expectedWidth)) < .001, 'Supplemented text must start at the right-aligned position')
    assert.ok(Math.abs(right - (run.pdfX + run.pdfWidth)) < .001, 'Supplement word spacing must reach the aligned right edge')
    assert.ok(ink.every(item => Math.abs(item.height - 9.6) < .001), 'Spaced supplement segments must retain 9.6pt size')
  } finally { await exportedTask.destroy() }
}
console.log('PASS: local matching-face supplements, exact weight lookup, subset retention, digit metrics, missing-glyph rejection, searchable export and spaced right alignment')
