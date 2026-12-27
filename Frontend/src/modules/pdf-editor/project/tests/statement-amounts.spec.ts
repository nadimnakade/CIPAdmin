import { expect, test } from '@playwright/test'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readFile } from 'node:fs/promises'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const reference = process.env.ORIGINAL_STATEMENT
test.use({ viewport: { width: 1500, height: 1000 } })
test.setTimeout(90_000)

async function originalTotal() {
  const bytes = await readFile(reference!)
  const task = getDocument({ data: new Uint8Array(bytes), fontExtraProperties: true })
  try {
    const doc = await task.promise
    const page = await doc.getPage(1)
    const text = await page.getTextContent()
    const item = text.items.find(item => 'str' in item && item.str === '86,231.44')
    if (!item || !('str' in item)) throw new Error('Expected total not present in reference statement')
    await page.getOperatorList()
    const viewport = page.getViewport({ scale: 1.25 })
    const [x, baseline] = viewport.convertToViewportPoint(item.transform[4], item.transform[5])
    return { bytes, x, baseline, width: item.width * 1.25, size: Math.hypot(item.transform[2], item.transform[3]), font: page.commonObjs.get(item.fontName).name }
  } finally { await task.destroy() }
}

async function whiteInk(screenshot: Buffer) {
  const image = await loadImage(screenshot)
  const canvas = createCanvas(image.width, image.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0)
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data
  const points: [number, number][] = []
  for (let p = 0; p < pixels.length; p += 4) {
    if (pixels[p] > 210 && pixels[p + 1] > 210 && pixels[p + 2] > 210) points.push([(p / 4) % image.width, Math.floor(p / 4 / image.width)])
  }
  return {
    count: points.length,
    left: Math.min(...points.map(([x]) => x)), right: Math.max(...points.map(([x]) => x)),
    top: Math.min(...points.map(([, y]) => y)), bottom: Math.max(...points.map(([, y]) => y)),
  }
}

test('selecting the original white amount retains its visible glyph size and baseline', async ({ page }, info) => {
  test.skip(!reference, 'Set ORIGINAL_STATEMENT to the unedited local statement')
  const source = await originalTotal()
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: source.bytes })
  const editor = page.getByRole('textbox', { name: 'Edit text: 86,231.44', exact: true }).first()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  await page.addStyleTag({ content: '.text-run { outline: none !important; caret-color: transparent !important; }' })
  const capture = async () => {
    await editor.scrollIntoViewIfNeeded()
    const bounds = await page.locator('.pdf-page').first().boundingBox()
    return page.screenshot({ clip: { x: bounds!.x + source.x, y: bounds!.y + source.baseline - source.size * 1.5, width: source.width + 3, height: source.size * 2 } })
  }
  const before = await capture()
  await editor.focus()
  const after = await capture()
  await info.attach('Original amount', { body: before, contentType: 'image/png' })
  await info.attach('Focused amount', { body: after, contentType: 'image/png' })
  const originalInk = await whiteInk(before), focusedInk = await whiteInk(after)
  expect(focusedInk.count).toBeGreaterThan(originalInk.count * .8)
  expect(focusedInk.count).toBeLessThan(originalInk.count * 1.2)
  for (const axis of ['left', 'right', 'top', 'bottom'] as const) {
    expect(Math.abs(focusedInk[axis] - originalInk[axis]), `focused glyph ${axis} must not move`).toBeLessThanOrEqual(1)
  }
})

test('Alt+Arrow nudges the selected amount without moving the caret', async ({ page }) => {
  test.skip(!reference, 'Set ORIGINAL_STATEMENT to the unedited local statement')
  const source = await originalTotal()
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: source.bytes })
  const editor = page.getByRole('textbox', { name: 'Edit text: 86,231.44', exact: true }).first()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  const before = await editor.boundingBox()
  await editor.focus()
  await editor.press('Alt+ArrowRight')
  await expect.poll(async () => (await editor.boundingBox())!.x).toBeGreaterThan(before!.x + .5)
  await editor.press('Shift+Alt+ArrowDown')
  await expect.poll(async () => (await editor.boundingBox())!.y).toBeGreaterThan(before!.y + .5)
})

test('deleting the white total completely covers its original glyphs on the red panel', async ({ page }, info) => {
  test.skip(!reference, 'Set ORIGINAL_STATEMENT to the unedited local statement')
  const source = await originalTotal()
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: source.bytes })
  const editor = page.getByRole('textbox', { name: 'Edit text: 86,231.44', exact: true }).first()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  await editor.scrollIntoViewIfNeeded()
  await editor.fill('')
  await editor.blur()
  await editor.scrollIntoViewIfNeeded()
  const bounds = await page.locator('.pdf-page').first().boundingBox()
  const clip = { x: bounds!.x + source.x + 1, y: bounds!.y + source.baseline - source.size * 1.25, width: source.width - 2, height: source.size * 1.4 }
  const screenshot = await page.screenshot({ clip })
  await info.attach('Deleted total on original red panel', { body: screenshot, contentType: 'image/png' })
  const image = await loadImage(screenshot)
  const canvas = createCanvas(image.width, image.height)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0)
  const pixels = ctx.getImageData(0, 0, image.width, image.height).data
  let remainingInk = 0
  for (let p = 0; p < pixels.length; p += 4) if (pixels[p] > 210 && pixels[p + 1] > 210 && pixels[p + 2] > 210) remainingInk++
  expect(remainingInk, 'no white original amount should remain after deletion').toBeLessThan(3)
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click()
  const download = await downloadPromise
  const task = getDocument({ data: new Uint8Array(await readFile((await download.path())!)) })
  try {
    const saved = await (await task.promise).getPage(1)
    const viewport = saved.getViewport({ scale: 2.5 })
    const canvas = createCanvas(viewport.width, viewport.height)
    const context = canvas.getContext('2d')
    await saved.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context as unknown as CanvasRenderingContext2D, viewport }).promise
    const pixels = context.getImageData(source.x * 2 + 2, (source.baseline - source.size * 1.25) * 2, source.width * 2 - 4, source.size * 2.8).data
    let ink = 0
    for (let p = 0; p < pixels.length; p += 4) if (pixels[p] > 210 && pixels[p + 1] > 210 && pixels[p + 2] > 210) ink++
    expect(ink, 'saved PDF completely covers the deleted original text').toBeLessThan(3)
  } finally { await task.destroy() }
})

test('the original Mulish Black amount accepts previously unused digits and exports in the same face', async ({ page }, info) => {
  test.skip(!reference, 'Set ORIGINAL_STATEMENT to the unedited local statement')
  const source = await originalTotal()
  await page.goto('/')
  await page.locator('input[type=file]').setInputFiles({ name: 'statement.pdf', mimeType: 'application/pdf', buffer: source.bytes })
  const editor = page.getByRole('textbox', { name: 'Edit text: 86,231.44', exact: true }).first()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  await editor.fill('15,597.00')
  await expect(page.locator('.font-notice')).toHaveCount(0)
  await expect(page.locator('.font-supplement-info')).toContainText('Mulish-Black')
  await expect(editor).toHaveCSS('font-size', `${source.size * 1.25}px`)
  await expect(editor).toHaveCSS('color', 'rgb(255, 255, 255)')
  await editor.blur()
  await editor.scrollIntoViewIfNeeded()
  const bounds = await page.locator('.pdf-page').first().boundingBox()
  await page.screenshot({ path: info.outputPath('edited-amount-preview.png'), clip: {
    x: bounds!.x + source.x - 2, y: bounds!.y + source.baseline - source.size * 1.5,
    width: source.width + 6, height: source.size * 2,
  } })
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click()
  const download = await downloadPromise
  const task = getDocument({ data: new Uint8Array(await readFile((await download.path())!)), fontExtraProperties: true })
  try {
    const doc = await task.promise
    const saved = await doc.getPage(1)
    const content = await saved.getTextContent()
    await saved.getOperatorList()
    // Missing digits may form a separate text item using the matching full
    // face; existing glyphs must still use the original embedded resource.
    const items = content.items.filter(item => 'str' in item)
    const replacement = [] as typeof items
    let text = ''
    while (text.length < '15,597.00'.length && items.length) {
      const item = items.pop()!
      replacement.unshift(item)
      text = item.str + text
    }
    expect(text).toBe('15,597.00')
    for (const item of replacement) {
      expect(Math.hypot(item.transform[2], item.transform[3])).toBeCloseTo(source.size, 3)
      expect(saved.commonObjs.get(item.fontName).name.replace(/^[A-Z]{6}\+/, '')).toBe(source.font.replace(/^[A-Z]{6}\+/, ''))
    }
    // Check segment advances, not just names: changing font resources must not
    // insert gaps or overlap the neighboring original glyph segments.
    for (let index = 1; index < replacement.length; index++) {
      const previous = replacement[index - 1]
      expect(replacement[index].transform[4]).toBeCloseTo(previous.transform[4] + previous.width, 2)
      expect(replacement[index].transform[5]).toBeCloseTo(previous.transform[5], 3)
    }
    const viewport = saved.getViewport({ scale: 1.25 })
    const canvas = createCanvas(viewport.width, viewport.height)
    const context = canvas.getContext('2d')
    await saved.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context as unknown as CanvasRenderingContext2D, viewport }).promise
    const crop = createCanvas(Math.ceil(source.width + 6), Math.ceil(source.size * 2))
    crop.getContext('2d').drawImage(canvas, source.x - 2, source.baseline - source.size * 1.5, crop.width, crop.height, 0, 0, crop.width, crop.height)
    const exportedCrop = crop.toBuffer('image/png')
    await info.attach('Exported replacement amount', { body: exportedCrop, contentType: 'image/png' })
    const ink = await whiteInk(exportedCrop)
    expect(ink.count, 'exported replacement remains white on the red panel').toBeGreaterThan(120)
  } finally { await task.destroy() }
})
