import { expect, test, type Locator } from '@playwright/test'
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readFile } from 'node:fs/promises'

test.use({ viewport: { width: 1500, height: 950 } })

async function appearance(editor: Locator) {
  return editor.evaluate(element => {
    const css = getComputedStyle(element)
    return {
      size: Number.parseFloat(css.fontSize),
      family: css.fontFamily,
      weight: css.fontWeight,
      style: css.fontStyle,
      color: css.color,
      left: Number.parseFloat((element as HTMLElement).style.left),
      baseline: Number.parseFloat((element as HTMLElement).style.top),
    }
  })
}

test('dragging on a rotated page and zooming preserve text appearance and exported PDF coordinates', async ({ page }) => {
  const fontName = StandardFonts.HelveticaBoldOblique
  const fontSize = 14
  const origin = { x: 90, y: 180 }
  const originalText = 'Rotated amount'
  const replacement = 'Rotated edit'
  const fixture = await PDFDocument.create()
  const sheet = fixture.addPage([480, 300])
  sheet.setRotation(degrees(90))
  sheet.drawRectangle({ x: 70, y: 160, width: 200, height: 45, color: rgb(1, 245 / 255, 204 / 255) })
  sheet.drawText(originalText, {
    ...origin,
    size: fontSize,
    font: await fixture.embedFont(fontName),
    color: rgb(166 / 255, 26 / 255, 46 / 255),
  })
  const bytes = await fixture.save()
  const sourceTask = getDocument({ data: bytes.slice() })
  const source = await sourceTask.promise
  try {
    const sourcePage = await source.getPage(1)
    await page.goto('/')
    await page.locator('input[type="file"]').setInputFiles({ name: 'rotated.pdf', mimeType: 'application/pdf', buffer: Buffer.from(bytes) })
    const editor = page.getByRole('textbox', { name: `Edit text: ${originalText}`, exact: true })
    await expect(editor).toBeVisible()
    await editor.focus()
    await editor.fill(replacement)
    const original = await appearance(editor)
    const initialScale = Number.parseFloat((await page.locator('.zoom-control output').textContent())!) / 100
    expect(original.size).toBeCloseTo(fontSize * initialScale, 3)
    expect(original.color).toBe('rgb(166, 26, 46)')
    expect(original.weight).toBe('700')
    expect(original.style).toBe('italic')

    const sourceCover = editor.locator('..').locator('.text-cover')
    await expect(sourceCover).toHaveCSS('background-color', 'rgb(255, 245, 204)')
    const coverBefore = await sourceCover.boundingBox()
    const before = await editor.boundingBox()
    expect(before).toBeTruthy()
    const drag = { x: 20, y: 15 }
    const viewport = sourcePage.getViewport({ scale: initialScale })
    const [x0, y0] = viewport.convertToPdfPoint(0, 0)
    const [x1, y1] = viewport.convertToPdfPoint(drag.x, drag.y)
    const expectedPdf = { x: origin.x + x1 - x0, y: origin.y + y1 - y0 }
    const expectedScreen = viewport.convertToViewportPoint(expectedPdf.x, expectedPdf.y)
    const center = { x: before!.x + before!.width / 2, y: before!.y + before!.height / 2 }
    await page.mouse.move(center.x, center.y)
    await page.mouse.down()
    await page.mouse.move(center.x + drag.x, center.y + drag.y, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await appearance(editor)).left).toBeCloseTo(expectedScreen[0], 2)
    await expect.poll(async () => (await appearance(editor)).baseline).toBeCloseTo(expectedScreen[1], 2)
    const moved = await appearance(editor)
    expect(moved.family).toBe(original.family)
    expect(moved.color).toBe(original.color)
    expect(moved.size).toBeCloseTo(original.size, 3)
    const coverAfter = await sourceCover.boundingBox()
    expect(coverAfter!.x).toBeCloseTo(coverBefore!.x, 2)
    expect(coverAfter!.y).toBeCloseTo(coverBefore!.y, 2)

    await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
    const zoom = Number.parseFloat((await page.locator('.zoom-control output').textContent())!) / 100
    expect(zoom).toBeGreaterThan(initialScale)
    const zoomedViewport = sourcePage.getViewport({ scale: zoom })
    const expectedZoomed = zoomedViewport.convertToViewportPoint(expectedPdf.x, expectedPdf.y)
    await expect(editor).toHaveText(replacement)
    await expect.poll(async () => (await appearance(editor)).size).toBeCloseTo(fontSize * zoom, 3)
    await expect.poll(async () => (await appearance(editor)).left).toBeCloseTo(expectedZoomed[0], 2)
    await expect.poll(async () => (await appearance(editor)).baseline).toBeCloseTo(expectedZoomed[1], 2)
    const zoomed = await appearance(editor)
    expect(zoomed.family).toBe(original.family)
    expect(zoomed.color).toBe(original.color)
    expect(zoomed.weight).toBe(original.weight)
    expect(zoomed.style).toBe(original.style)

    const downloadPromise = page.waitForEvent('download')
    await page.getByRole('button', { name: 'Save PDF', exact: true }).click()
    const download = await downloadPromise
    const exportedTask = getDocument({ data: new Uint8Array(await readFile((await download.path())!)), fontExtraProperties: true })
    const exported = await exportedTask.promise
    try {
      const savedPage = await exported.getPage(1)
      expect(savedPage.rotate).toBe(90)
      const content = await savedPage.getTextContent()
      const operators = await savedPage.getOperatorList()
      const item = content.items.find(item => 'str' in item && item.str === replacement)
      expect(item && 'str' in item).toBeTruthy()
      if (!item || !('str' in item)) throw new Error('Edited text missing from exported PDF')
      expect(item.transform[4]).toBeCloseTo(expectedPdf.x, 3)
      expect(item.transform[5]).toBeCloseTo(expectedPdf.y, 3)
      expect(Math.hypot(item.transform[2], item.transform[3])).toBeCloseTo(fontSize, 3)
      expect(savedPage.commonObjs.get(item.fontName).name).toBe(fontName)
      let fillColor: unknown
      let replacementColor: unknown
      for (let i = 0; i < operators.fnArray.length; i++) {
        if (operators.fnArray[i] === OPS.setFillRGBColor) fillColor = operators.argsArray[i][0]
        if (operators.fnArray[i] === OPS.showText) {
          const text = operators.argsArray[i][0].map((glyph: number | { unicode?: string }) => typeof glyph === 'object' ? glyph.unicode ?? '' : '').join('')
          if (text === replacement) replacementColor = fillColor
        }
      }
      expect(replacementColor).toBe('#a61a2e')
    } finally {
      await exportedTask.destroy()
    }
  } finally {
    await sourceTask.destroy()
  }
})

test('decimal font size control scales once in the editor and exports the exact point size', async ({ page }) => {
  const fontName = StandardFonts.HelveticaBold
  const originalSize = 9.25
  const chosenSize = 12.75
  const originalText = 'Decimal size sample'
  const fixture = await PDFDocument.create()
  const sheet = fixture.addPage([420, 300])
  sheet.drawText(originalText, { x: 45, y: 220, size: originalSize, font: await fixture.embedFont(fontName), color: rgb(0, 0, 0) })
  await page.goto('/')
  await page.locator('input[type="file"]').setInputFiles({ name: 'decimal.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await fixture.save()) })
  const editor = page.getByRole('textbox', { name: `Edit text: ${originalText}`, exact: true })
  await expect(editor).toBeVisible()
  await editor.focus()
  const initial = await appearance(editor)
  const scale = Number.parseFloat((await page.locator('.zoom-control output').textContent())!) / 100
  expect(initial.size).toBeCloseTo(originalSize * scale, 3)
  const sizeControl = page.getByRole('spinbutton', { name: 'Size', exact: true })
  await expect(sizeControl).toHaveValue(String(originalSize))
  await sizeControl.fill(String(chosenSize))
  await expect.poll(async () => (await appearance(editor)).size).toBeCloseTo(chosenSize * scale, 3)
  expect((await appearance(editor)).family).toBe(initial.family)
  expect((await appearance(editor)).weight).toBe(initial.weight)
  // A style-only edit must export even when the text itself is unchanged.
  await expect(editor).toHaveText(originalText)

  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  const zoom = Number.parseFloat((await page.locator('.zoom-control output').textContent())!) / 100
  await expect.poll(async () => (await appearance(editor)).size).toBeCloseTo(chosenSize * zoom, 3)
  await expect(sizeControl).toHaveValue(String(chosenSize))

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click()
  const download = await downloadPromise
  const exportedTask = getDocument({ data: new Uint8Array(await readFile((await download.path())!)), fontExtraProperties: true })
  const exported = await exportedTask.promise
  try {
    const savedPage = await exported.getPage(1)
    const content = await savedPage.getTextContent()
    await savedPage.getOperatorList()
    const candidates = content.items.filter(item => 'str' in item && item.str === originalText)
    // The visual replacement is appended after the covered original content.
    const replacement = candidates.at(-1)
    expect(candidates.length).toBeGreaterThan(1)
    if (!replacement || !('str' in replacement)) throw new Error('Resized text missing from exported PDF')
    expect(Math.hypot(replacement.transform[2], replacement.transform[3])).toBeCloseTo(chosenSize, 3)
    expect(savedPage.commonObjs.get(replacement.fontName).name).toBe(fontName)
    expect(replacement.transform[4]).toBeCloseTo(45, 3)
    expect(replacement.transform[5]).toBeCloseTo(220, 3)
  } finally {
    await exportedTask.destroy()
  }
})
