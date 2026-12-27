import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { PDFDocument, StandardFonts, PDFName, beginText, endText, setFontAndSize, setTextMatrix, showText } from 'pdf-lib'
import { collectPageSourceFonts, prepareSourceText, remapSourceFontForBrowser } from '../../sourceFonts.ts'

const document = await PDFDocument.create()
const font = await document.embedFont(StandardFonts.HelveticaBold)
const page = document.addPage([300, 180])
// The font is nested inside a Form; export must attach that same original ref
// to the page rather than searching only its top-level /Font dictionary.
const form = document.context.flateStream('BT /Source 14 Tf 1 0 0 1 25 90 Tm (ABCD 1234) Tj ET', {
  Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 180], Resources: { Font: { Source: font.ref } },
})
const formRef = document.context.register(form)
page.node.setXObject(PDFName.of('Nested'), formRef)
page.node.addContentStream(document.context.register(document.context.flateStream('q /Nested Do Q')))
const bytes = await document.save()
const rendered = await getDocument({ data: bytes.slice(), fontExtraProperties: true }).promise
try {
  const sourcePage = await rendered.getPage(1)
  const first = await collectPageSourceFonts(sourcePage)
  assert.equal(await collectPageSourceFonts(sourcePage), first, 'Page extraction should be cached')
  const originalFont = [...first.values()][0]
  assert.equal(originalFont.name, 'Helvetica-Bold')
  assert.equal(originalFont.fontWeight, 'bold')
  const output = await PDFDocument.load(bytes)
  const prepared = prepareSourceText(output, 0, originalFont, 'DCBA 4321')
  assert.equal(prepared.ok, true, prepared.reason)
  const originalRef = output.context.lookup(formRef).dict.lookup(PDFName.of('Resources')).lookup(PDFName.of('Font')).get(PDFName.of('Source'))
  assert.equal(prepared.value.fontRef.toString(), originalRef.toString(), 'Export must reuse the original resource')
  assert.equal(prepared.value.encoded.decodeText(), 'DCBA 4321')
  const unkernedWidth = Array.from('DCBA 4321').reduce((sum, char) => sum + font.widthOfTextAtSize(char, 14), 0)
  assert.ok(Math.abs(prepared.value.widthAtSize(14) - unkernedWidth) < 0.001)
  const outputPage = output.getPage(0)
  const key = outputPage.node.newFontDictionary('Inherited', prepared.value.fontRef)
  outputPage.pushOperators(beginText(), setFontAndSize(key, 14), setTextMatrix(1, 0, 0, 1, 25, 30), showText(prepared.value.encoded), endText())
  const reopened = await getDocument({ data: await output.save(), fontExtraProperties: true }).promise
  try {
    const finalPage = await reopened.getPage(1)
    const text = await finalPage.getTextContent()
    await finalPage.getOperatorList()
    const replacement = text.items.find(item => item.str === 'DCBA 4321')
    assert.ok(replacement, 'Reused glyph codes must re-extract to the replacement text')
    assert.equal(finalPage.commonObjs.get(replacement.fontName).name, 'Helvetica-Bold')
    assert.equal(Math.hypot(replacement.transform[2], replacement.transform[3]), 14)
  } finally { await reopened.loadingTask.destroy() }
  const rejected = prepareSourceText(output, 0, originalFont, 'A 🧪')
  assert.equal(rejected.ok, false)
  assert.ok(rejected.missing.includes('🧪'), 'Missing glyph must be explicit, never silently substituted')
} finally { await rendered.loadingTask.destroy() }

// Type0 Identity-H resources use two bytes per code, even for ASCII Unicode.
const compositeDoc = await PDFDocument.create()
const compositePage = compositeDoc.addPage()
const compositeRef = compositeDoc.context.register(compositeDoc.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'ABCDEF+TestFace', Encoding: 'Identity-H' }))
compositePage.node.setFontDictionary(PDFName.of('Test'), compositeRef)
const compositeFont = { id: 'test', name: 'ABCDEF+TestFace', type: 'CIDFontType2', composite: true, fontWeight: 'normal', fontStyle: 'normal', fallbackFamily: 'sans-serif', glyphs: { A: { code: 1234, fontChar: 'A', width: 612 } } }
const composite = prepareSourceText(compositeDoc, 0, compositeFont, 'AA')
assert.equal(composite.ok, true)
assert.equal(composite.value.encoded.asString(), '04d204d2')
assert.equal(composite.value.widthAtSize(10), 12.24)

// A font name can identify both a simple CFF font and a composite font. They
// use different character codes and must not make each other ambiguous.
const sharedNameDoc = await PDFDocument.create()
const sharedNamePage = sharedNameDoc.addPage()
const simpleRef = sharedNameDoc.context.register(sharedNameDoc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Mulish-Black' }))
const sharedCompositeRef = sharedNameDoc.context.register(sharedNameDoc.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'Mulish-Black', Encoding: 'Identity-H' }))
const simpleForm = sharedNameDoc.context.flateStream('', {
  Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 300, 180], Resources: { Font: { Simple: simpleRef } },
})
sharedNamePage.node.setXObject(PDFName.of('SimpleForm'), sharedNameDoc.context.register(simpleForm))
sharedNamePage.node.setFontDictionary(PDFName.of('Composite'), sharedCompositeRef)
const simpleFont = { ...compositeFont, id: 'simple', name: 'Mulish-Black', type: 'Type1', composite: false, glyphs: { A: { code: 65, fontChar: 'A', width: 612 } } }
const sharedCompositeFont = { ...compositeFont, name: 'Mulish-Black' }
const sameNamedSimple = prepareSourceText(sharedNameDoc, 0, simpleFont, 'AA')
assert.equal(sameNamedSimple.ok, true, sameNamedSimple.reason)
assert.equal(sameNamedSimple.value.fontRef.toString(), simpleRef.toString())
assert.equal(sameNamedSimple.value.encoded.asString(), '4141')
const sameNamedComposite = prepareSourceText(sharedNameDoc, 0, sharedCompositeFont, 'AA')
assert.equal(sameNamedComposite.ok, true, sameNamedComposite.reason)
assert.equal(sameNamedComposite.value.fontRef.toString(), sharedCompositeRef.toString())
assert.equal(sameNamedComposite.value.encoded.asString(), '04d204d2')

// Composite identity is only a filter: multiple matching simple resources
// remain unsafe even when they share the same name and subtype.
const duplicateSimpleRef = sharedNameDoc.context.register(sharedNameDoc.context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Mulish-Black' }))
sharedNamePage.node.setFontDictionary(PDFName.of('DuplicateSimple'), duplicateSimpleRef)
const ambiguousSimple = prepareSourceText(sharedNameDoc, 0, simpleFont, 'AA')
assert.equal(ambiguousSimple.ok, false)
assert.match(ambiguousSimple.reason, /ambiguous resources/)
assert.equal(prepareSourceText(sharedNameDoc, 0, sharedCompositeFont, 'AA').ok, true)
const duplicateCompositeRef = sharedNameDoc.context.register(sharedNameDoc.context.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: 'Mulish-Black', Encoding: 'Identity-H' }))
sharedNamePage.node.setFontDictionary(PDFName.of('DuplicateComposite'), duplicateCompositeRef)
const ambiguousComposite = prepareSourceText(sharedNameDoc, 0, sharedCompositeFont, 'AA')
assert.equal(ambiguousComposite.ok, false)
assert.match(ambiguousComposite.reason, /ambiguous resources/)

if (process.env.REFERENCE_PDF) {
  const reference = new Uint8Array(await readFile(process.env.REFERENCE_PDF))
  const pdfjs = await getDocument({ data: reference.slice(), fontExtraProperties: true }).promise
  const pdf = await PDFDocument.load(reference)
  try {
    const sourcePage = await pdfjs.getPage(1)
    const fonts = await collectPageSourceFonts(sourcePage)
    let checked = 0
    const browserCases = []
    for (const sourceFont of fonts.values()) {
      const singleGlyphs = Object.keys(sourceFont.glyphs).filter(char => Array.from(char).length === 1)
      if (!singleGlyphs.length) continue
      const text = singleGlyphs.slice(0, 30).join('')
      const original = prepareSourceText(pdf, 0, sourceFont, text)
      assert.equal(original.ok, true, `${sourceFont.name}: ${original.reason}`)
      const remapped = remapSourceFontForBrowser(sourceFont)
      if (sourceFont.data) assert.ok(remapped, `${sourceFont.name}: browser font remap`)
      if (remapped) browserCases.push({ name: sourceFont.name, original: Array.from(sourceFont.data), remapped: Array.from(remapped), text, privateText: Array.from(text, char => sourceFont.glyphs[char].fontChar).join('') })
      checked++
    }
    const { chromium } = await import('playwright')
    const browser = await chromium.launch({ headless: true })
    try {
      const tab = await browser.newPage()
      for (const [index, testCase] of browserCases.entries()) {
        const comparison = await tab.evaluate(async ({ index, testCase }) => {
          const original = new FontFace(`original${index}`, new Uint8Array(testCase.original).buffer)
          const replacement = new FontFace(`replacement${index}`, new Uint8Array(testCase.remapped).buffer)
          await Promise.all([original.load(), replacement.load()])
          document.fonts.add(original); document.fonts.add(replacement)
          const draw = (family, text) => {
            const canvas = document.createElement('canvas')
            canvas.width = 1400; canvas.height = 90
            const context = canvas.getContext('2d')
            context.font = `24px ${family}`
            context.fontKerning = 'none'
            context.fillText(text, 5, 45)
            return { width: context.measureText(text).width, pixels: context.getImageData(0, 0, canvas.width, canvas.height).data }
          }
          const before = draw(`original${index}`, testCase.privateText)
          const after = draw(`replacement${index}`, testCase.text)
          return { samePixels: before.pixels.every((value, i) => value === after.pixels[i]), beforeWidth: before.width, afterWidth: after.width }
        }, { index, testCase })
        assert.equal(comparison.samePixels, true, `${testCase.name}: remapped font must reproduce identical original glyph pixels`)
        assert.ok(Math.abs(comparison.beforeWidth - comparison.afterWidth) < 0.0001, `${testCase.name}: font metrics must remain visually identical`)
      }
    } finally { await browser.close() }
    console.log(`PASS: ${checked} source fonts retain original resources; ${browserCases.length} browser faces have identical glyph pixels and metrics`)
  } finally { await pdfjs.loadingTask.destroy() }
}
console.log('PASS: original font resource reuse, Form resources, same-name resource identity, ambiguity rejection, exact metrics, two-byte Type0 encoding and missing-glyph rejection')
