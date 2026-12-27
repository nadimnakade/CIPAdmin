import { expect, test } from '@playwright/test'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readFile } from 'node:fs/promises'

const referencePath = process.env.REFERENCE_PDF

test('edits and exports the supplied multipage statement', async ({ page }) => {
  test.skip(!referencePath, 'Set REFERENCE_PDF to a local statement path')
  const source = await readFile(referencePath!)
  await page.goto('/')
  await page.locator('input[type="file"]').setInputFiles({
    name: 'reference.pdf', mimeType: 'application/pdf', buffer: source,
  })

  const editable = page.getByRole('textbox', { name: /Edit text: .*25,000\.00/ }).first()
  await expect(editable).toBeVisible({ timeout: 30_000 })
  await editable.fill('24,500.00')
  await expect(page.getByText('1 edits')).toBeVisible()
  const box = await editable.boundingBox()
  expect(box).toBeTruthy()
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await page.mouse.down()
  await page.mouse.move(box!.x + box!.width / 2 + 12, box!.y + box!.height / 2, { steps: 3 })
  await page.mouse.up()
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save PDF' }).click()
  const download = await downloadPromise
  const exported = await readFile((await download.path())!)
  const pdf = await getDocument({ data: new Uint8Array(exported) }).promise
  expect(pdf.numPages).toBeGreaterThan(1)
  let found = false
  for (let index = 1; index <= pdf.numPages; index += 1) {
    const text = await (await pdf.getPage(index)).getTextContent()
    if (text.items.some(item => 'str' in item && item.str.includes('24,500.00'))) found = true
  }
  expect(found).toBe(true)
})
