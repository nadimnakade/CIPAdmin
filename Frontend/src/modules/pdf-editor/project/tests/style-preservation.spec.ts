import { expect as baseExpect, test } from '@playwright/test'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { createCanvas } from '@napi-rs/canvas'

const samples = [
  { text: 'Bold amount 24,000.00', font: StandardFonts.HelveticaBold, size: 14, color: [0, 0, 0], background: [255, 245, 204], weight: '700', style: 'normal' },
  { text: 'White amount 12,820.00', font: StandardFonts.HelveticaBold, size: 18, color: [255, 255, 255], background: [143, 31, 35], weight: '700', style: 'normal' },
  { text: 'Italic transaction', font: StandardFonts.HelveticaOblique, size: 11, color: [166, 26, 46], background: [255, 255, 255], weight: '400', style: 'italic' },
]

test.use({ viewport: { width: 1500, height: 950 } })
const expect = baseExpect.configure({ timeout: 500 })

test('inherits size, face, weight, ink and background through focus, editing and export', async ({ page }) => {
  const fixture = await PDFDocument.create()
  const sheet = fixture.addPage([480, 300])
  const originalWidths: number[] = []
  for (const [index, sample] of samples.entries()) {
    const y = 240 - index * 65
    const [r, g, b] = sample.color.map(channel => channel / 255)
    const [br, bg, bb] = sample.background.map(channel => channel / 255)
    sheet.drawRectangle({ x: 20, y: y - 12, width: 440, height: 44, color: rgb(br, bg, bb) })
    const font = await fixture.embedFont(sample.font)
    originalWidths.push(Array.from(sample.text).reduce((width, char) => width + font.widthOfTextAtSize(char, sample.size), 0))
    sheet.drawText(sample.text, { x: 35, y, size: sample.size, color: rgb(r, g, b), font })
  }
  await page.goto('/')
  await page.locator('input[type="file"]').setInputFiles({ name: 'styles.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await fixture.save()) })
  for (const sample of samples) {
    const editor = page.getByRole('textbox', { name: `Edit text: ${sample.text}`, exact: true })
    await expect(editor).toBeVisible({ timeout: 10_000 })
    await expect(editor.locator('..').locator('.text-cover'), `${sample.text}: no replacement cover before editing`).toHaveCount(0)
    await editor.focus()
    await expect(editor.locator('..').locator('.text-cover'), `${sample.text}: focus keeps original PDF glyphs visible`).toHaveCount(0)
    await expect(editor, `${sample.text}: focus does not repaint with a browser font`).toHaveCSS('color', 'rgba(0, 0, 0, 0)')
    for (const stage of ['focus', 'edit']) {
      if (stage === 'edit') {
        await editor.fill(`${sample.text} updated`)
        await expect(editor.locator('..').locator('.text-cover'), `${sample.text}: replacement cover starts after editing`).toHaveCount(1)
      }
      await expect.soft(editor, `${sample.text}: ${stage} size`).toHaveCSS('font-size', `${sample.size * 1.25}px`)
      await expect.soft(editor, `${sample.text}: ${stage} weight`).toHaveCSS('font-weight', sample.weight)
      await expect.soft(editor, `${sample.text}: ${stage} italic`).toHaveCSS('font-style', sample.style)
      if (stage === 'focus') {
        await expect.soft(editor, `${sample.text}: focus keeps the exact canvas ink`).toHaveCSS('color', 'rgba(0, 0, 0, 0)')
        await expect.soft(editor.locator('..').locator('.text-cover'), `${sample.text}: focus keeps the exact canvas background`).toHaveCount(0)
      } else {
        await expect.soft(editor, `${sample.text}: ${stage} ink`).toHaveCSS('color', `rgb(${sample.color.join(', ')})`)
        await expect.soft(editor.locator('..').locator('.text-cover'), `${sample.text}: ${stage} background`).toHaveCSS('background-color', `rgb(${sample.background.join(', ')})`)
      }
    }
  }
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save PDF' }).click()
  const download = await downloadPromise
  const exported = await getDocument({ data: new Uint8Array(await readFile((await download.path())!)), fontExtraProperties: true, standardFontDataUrl: fileURLToPath(new URL('../node_modules/pdfjs-dist/standard_fonts/', import.meta.url)).replace(/\\/g, '/') }).promise
  try {
    const savedPage = await exported.getPage(1)
    const content = await savedPage.getTextContent()
    await savedPage.getOperatorList()
    const viewport = savedPage.getViewport({ scale: 3 })
    const canvas = createCanvas(viewport.width, viewport.height)
    const context = canvas.getContext('2d')
    await savedPage.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context as unknown as CanvasRenderingContext2D, viewport }).promise
    for (const sample of samples) {
      const item = content.items.find(item => 'str' in item && item.str === `${sample.text} updated`)
      expect(item && 'str' in item).toBeTruthy()
      if (!item || !('str' in item)) continue
      expect(Math.hypot(item.transform[2], item.transform[3])).toBeCloseTo(sample.size, 3)
      const font = savedPage.commonObjs.get(item.fontName)
      expect.soft(font.name).toBe(sample.font)
    }
    for (const [index, sample] of samples.entries()) {
      const y = 240 - index * 65
      const pixel = context.getImageData(36 * 3, (300 - y + 2) * 3, 1, 1).data
      expect.soft(Array.from(pixel.slice(0, 3)), 'exported source cover keeps the page background').toEqual(sample.background)
      // Only inspect new glyphs to the right of the original text, so retained
      // original PDF objects cannot accidentally satisfy the ink assertion.
      const x = Math.ceil((35 + originalWidths[index] + 4) * 3)
      const pixels = context.getImageData(x, (300 - y - sample.size) * 3, 60, sample.size * 3).data
      let solidInk = 0
      for (let p = 0; p < pixels.length; p += 4) if (sample.color.every((color, c) => Math.abs(pixels[p + c] - color) <= 1)) solidInk++
      expect.soft(solidInk, 'new exported glyphs retain the original ink').toBeGreaterThan(5)
    }
  } finally {
    await exported.loadingTask.destroy()
  }
})
