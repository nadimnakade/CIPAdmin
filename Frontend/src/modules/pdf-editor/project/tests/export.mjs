import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { exportEditedPdf } from '../../pdf.ts'
import { sourceCover } from '../../textGeometry.ts'

const malformedMetrics = { pdfHeight: 9.6, pdfWidth: 45.6288, ascent: 0, descent: 0 }
const cover = sourceCover(malformedMetrics)
assert.ok(cover.height > 10, 'Zero/zero font metrics must not produce a baseline-only source cover')
assert.ok(cover.y + cover.height > 8, 'Cover must reach the original capital/digit height')
assert.ok(cover.y < 0, 'Cover must include pixels below the baseline')
assert.deepEqual(sourceCover({ ...malformedMetrics, ascent: .9, descent: -.25 }), {
  x: -.3, y: -.25 * 9.6 - .3, width: 45.6288 + .6, height: ( .9 - -.25) * 9.6 + .6,
}, 'Valid font metrics must remain authoritative')

const source = await PDFDocument.create()
const page = source.addPage()
page.drawText('Original', { x: 72, y: 700, size: 18, font: await source.embedFont(StandardFonts.Helvetica) })
const bytes = await exportEditedPdf(await source.save(), [{
  id: 'test', pageIndex: 0, originalText: 'Original', text: 'A much longer replacement',
  pdfX: 72, pdfY: 700, pdfWidth: 70, pdfHeight: 18,
  left: 72, top: 100, width: 70, height: 18,
  fontSize: 18, fontFamily: 'sans-serif', fontName: 'test', color: 'rgb(0, 0, 0)', angle: 0,
}])
const reopened = await getDocument({ data: bytes }).promise
const content = await (await reopened.getPage(1)).getTextContent()
const replacement = content.items.find(item => item.str === 'A much longer replacement')
assert.ok(replacement, 'Replacement must survive export and re-extraction')
assert.equal(content.styles[replacement.fontName].fontFamily, 'sans-serif', 'Sans must not become Times')
assert.equal(Math.hypot(replacement.transform[2], replacement.transform[3]), 18, 'Longer edits must keep font size')
await reopened.loadingTask.destroy()
console.log('PASS: exported replacement retains sans-serif and 18pt size')
