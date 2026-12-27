import { expect, test } from '@playwright/test'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readFile } from 'node:fs/promises'

test('uploads, edits, and exports a searchable PDF', async ({ page }) => {
  const fixture = await PDFDocument.create()
  const sheet = fixture.addPage([400, 300])
  const font = await fixture.embedFont(StandardFonts.Helvetica)
  sheet.drawText('Original invoice', { x: 40, y: 230, size: 18, font })

  await page.goto('/')
  await page.locator('input[type="file"]').setInputFiles({
    name: 'invoice.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await fixture.save()),
  })

  const editable = page.getByRole('textbox', { name: 'Edit text: Original invoice' })
  await expect(editable).toBeVisible()
  await editable.fill('Updated invoice')
  await expect(page.getByText('1 edits')).toBeVisible()

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save PDF' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('invoice-edited.pdf')
  const outputPath = await download.path()
  expect(outputPath).toBeTruthy()
  const saved = await getDocument({ data: new Uint8Array(await readFile(outputPath!)) }).promise
  const content = await (await saved.getPage(1)).getTextContent()
  expect(content.items.some(item => 'str' in item && item.str.includes('Updated invoice'))).toBe(true)
})
