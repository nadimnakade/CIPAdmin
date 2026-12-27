import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { createWorker } from 'tesseract.js'
import { PDFDocument } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { exportEditedPdf } from '../../pdf.ts'

const canvas = createCanvas(900, 200)
const context = canvas.getContext('2d')
context.fillStyle = 'white'
context.fillRect(0, 0, 900, 200)
context.fillStyle = 'black'
context.font = '40px Arial'
context.fillText('Scanned document sample', 40, 100)
const worker = await createWorker('eng')
try {
  const { data } = await worker.recognize(canvas.toBuffer('image/png'), {}, { blocks: true })
  const lines = data.blocks.flatMap(b => b.paragraphs.flatMap(p => p.lines))
  assert.ok(lines.some(line => line.text.includes('Scanned document sample')))
  const line = lines.find(line => line.text.includes('Scanned document sample'))
  assert.ok(line.bbox.x1 > line.bbox.x0)
  const original = await PDFDocument.create()
  const page = original.addPage([450, 100])
  page.drawImage(await original.embedPng(canvas.toBuffer('image/png')), { x: 0, y: 0, width: 450, height: 100 })
  const b = line.bbox
  const edited = await exportEditedPdf(await original.save(), [{
    pageIndex: 0, originalText: line.text, text: 'Corrected document sample',
    pdfX: b.x0 / 2, pdfY: 100 - line.baseline.y0 / 2, pdfWidth: (b.x1-b.x0)/2,
    pdfHeight: 20, fontSize: 20, fontFamily: 'sans-serif', color: 'rgb(0, 0, 0)', angle: 0,
    background: 'rgb(255, 255, 255)',
    cover: { x: b.x0/2-.5, y: 100-b.y1/2-.5, width: (b.x1-b.x0)/2+1, height: (b.y1-b.y0)/2+1 },
  }])
  const reopened = await getDocument({ data: edited }).promise
  const text = await (await reopened.getPage(1)).getTextContent()
  assert.ok(text.items.some(item => item.str === 'Corrected document sample'))
  await reopened.loadingTask.destroy()
  console.log('PASS: image recognition, line boxes, scanned PDF edit and export')
} finally { await worker.terminate() }
