import assert from 'node:assert/strict'
import { PDFDocument } from 'pdf-lib'
import { assertPdfBytes, safeStoredName, validatePdfStructure } from '../server/documentPolicy.ts'

assert.equal(safeStoredName('..\\finance:statement?.pdf'), 'finance_statement_.pdf')
assert.throws(() => assertPdfBytes(new TextEncoder().encode('not a pdf')))
const document = await PDFDocument.create()
document.addPage([100, 100])
const bytes = await document.save()
assert.deepEqual(await validatePdfStructure(bytes), { pageCount: 1 })
console.log('PASS: trusted PDF signature, structure, page-count and filename policy')
