import { expect, test, type Locator } from '@playwright/test'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readFile } from 'node:fs/promises'

const referencePath = process.env.REFERENCE_PDF

type ReferenceRun = {
  pageNumber: number
  text: string
  sourceFont: string
  fontSize: number
}

async function inspectReference() {
  const bytes = await readFile(referencePath!)
  const loadingTask = getDocument({ data: new Uint8Array(bytes), fontExtraProperties: true })
  const document = await loadingTask.promise
  let transaction: ReferenceRun | undefined
  let coloredAmount: ReferenceRun | undefined
  try {
    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
      const sheet = await document.getPage(pageNumber)
      const content = await sheet.getTextContent()
      const items = content.items.filter(item => 'str' in item)
      const transactionItem = !transaction && items.find(item => item.str === 'EMI INTEREST')
      const totalLabel = items.find(item => /^Total Amount Due on statement dated/i.test(item.str))
      // The supplied statement also has white-row amounts and an earlier edit
      // over the total row. Find this specific table, then use the untouched
      // minimum row immediately below it for the background regression.
      const totalAmount = totalLabel && items.find(item =>
        /^(24|25),000\.00$/.test(item.str)
        && item.transform[4] > totalLabel.transform[4]
        && Math.abs(item.transform[5] - totalLabel.transform[5]) < 1,
      )
      const minimumLabel = totalAmount && items.find(item =>
        /^Minimum Amount Due on statement dated/i.test(item.str)
        && item.transform[5] < totalLabel!.transform[5]
        && totalLabel!.transform[5] - item.transform[5] < 30,
      )
      const minimumAmount = minimumLabel && items.find(item =>
        /^\d[\d,]*\.\d{2}$/.test(item.str)
        && item.transform[4] > minimumLabel.transform[4] + minimumLabel.width
        && Math.abs(item.transform[5] - minimumLabel.transform[5]) < 1,
      )
      if (!transactionItem && !minimumAmount) continue
      await sheet.getOperatorList()
      if (transactionItem) {
        transaction = {
          pageNumber,
          text: transactionItem.str,
          sourceFont: sheet.commonObjs.get(transactionItem.fontName).name,
          fontSize: Math.hypot(transactionItem.transform[2], transactionItem.transform[3]),
        }
      }
      if (minimumAmount && !coloredAmount) {
        coloredAmount = {
          pageNumber,
          text: minimumAmount.str,
          sourceFont: sheet.commonObjs.get(minimumAmount.fontName).name,
          fontSize: Math.hypot(minimumAmount.transform[2], minimumAmount.transform[3]),
        }
      }
      if (transaction && coloredAmount) break
    }
    expect(transaction, 'reference contains a transaction with embedded typography').toBeTruthy()
    expect(coloredAmount, 'reference contains the highlighted minimum-amount table row').toBeTruthy()
    return { bytes, transaction: transaction!, coloredAmount: coloredAmount! }
  } finally {
    await loadingTask.destroy()
  }
}

async function styles(editor: Locator) {
  return editor.evaluate(element => {
    const css = getComputedStyle(element)
    return {
      fontSize: Number.parseFloat(css.fontSize),
      fontFamily: css.fontFamily,
      fontWeight: css.fontWeight,
      fontStyle: css.fontStyle,
      color: css.color,
      background: getComputedStyle(element.parentElement!.querySelector('.text-cover') ?? element).backgroundColor,
    }
  })
}

test('reference transaction keeps its embedded font and size through focus, edit, zoom and export', async ({ page }, testInfo) => {
  test.skip(!referencePath, 'Set REFERENCE_PDF to the supplied local statement')
  test.setTimeout(90_000)
  const { bytes, transaction } = await inspectReference()
  await page.goto('/')
  await page.locator('input[type="file"]').setInputFiles({ name: 'reference.pdf', mimeType: 'application/pdf', buffer: bytes })
  const sheet = page.getByRole('region', { name: `Page ${transaction.pageNumber}`, exact: true })
  const editor = sheet.getByRole('textbox', { name: `Edit text: ${transaction.text}`, exact: true }).first()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  const initialScale = Number.parseFloat((await page.locator('.zoom-control output').textContent())!) / 100
  const originalStyle = await styles(editor)
  expect(originalStyle.fontSize).toBeCloseTo(transaction.fontSize * initialScale, 3)

  await editor.focus()
  const focused = await styles(editor)
  expect(focused.fontSize).toBeCloseTo(originalStyle.fontSize, 3)
  expect(focused.fontFamily).toBe(originalStyle.fontFamily)
  expect(focused.fontWeight).toBe(originalStyle.fontWeight)
  expect(focused.fontStyle).toBe(originalStyle.fontStyle)

  // Reordering the original characters guarantees the embedded subset contains
  // every replacement glyph; the resulting string is unique in this document.
  const replacement = 'INTEREST EMI'
  await editor.fill(replacement)
  const edited = await styles(editor)
  expect(edited.fontSize).toBeCloseTo(originalStyle.fontSize, 3)
  expect(edited.fontFamily).toBe(originalStyle.fontFamily)
  expect(edited.fontWeight).toBe(originalStyle.fontWeight)
  expect(edited.color).toBe(focused.color)
  expect(edited.background).toBe(focused.background)

  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  const zoomedScale = Number.parseFloat((await page.locator('.zoom-control output').textContent())!) / 100
  expect(zoomedScale).toBeGreaterThan(initialScale)
  await expect.poll(async () => (await styles(editor)).fontSize).toBeCloseTo(transaction.fontSize * zoomedScale, 3)
  expect((await styles(editor)).fontFamily).toBe(originalStyle.fontFamily)
  await expect(editor).toHaveText(replacement)
  const screenshotPath = testInfo.outputPath('reference-transaction-edited.png')
  await editor.screenshot({ path: screenshotPath })
  await testInfo.attach('Edited transaction crop', { path: screenshotPath, contentType: 'image/png' })

  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click()
  const download = await downloadPromise
  const exportedTask = getDocument({
    data: new Uint8Array(await readFile((await download.path())!)),
    fontExtraProperties: true,
  })
  const exported = await exportedTask.promise
  try {
    const savedPage = await exported.getPage(transaction.pageNumber)
    const content = await savedPage.getTextContent()
    await savedPage.getOperatorList()
    const replacementItems = content.items.filter(item => 'str' in item && item.str === replacement)
    expect(replacementItems).toHaveLength(1)
    const replacementItem = replacementItems[0]
    if (!('str' in replacementItem)) throw new Error('Replacement is not a text item')
    expect(Math.hypot(replacementItem.transform[2], replacementItem.transform[3])).toBeCloseTo(transaction.fontSize, 3)
    expect(savedPage.commonObjs.get(replacementItem.fontName).name).toBe(transaction.sourceFont)
  } finally {
    await exportedTask.destroy()
  }
})

test('reference highlighted table row keeps pale yellow fill and dark ink when selected and edited', async ({ page }, testInfo) => {
  test.skip(!referencePath, 'Set REFERENCE_PDF to the supplied local statement')
  test.setTimeout(90_000)
  const { bytes, coloredAmount } = await inspectReference()
  await page.goto('/')
  await page.locator('input[type="file"]').setInputFiles({ name: 'reference.pdf', mimeType: 'application/pdf', buffer: bytes })
  const sheet = page.getByRole('region', { name: `Page ${coloredAmount.pageNumber}`, exact: true })
  const editor = sheet.getByRole('textbox', { name: `Edit text: ${coloredAmount.text}`, exact: true }).first()
  await expect(editor).toBeVisible({ timeout: 30_000 })
  await editor.scrollIntoViewIfNeeded()
  await editor.focus()
  const focused = await styles(editor)
  const fill = focused.background.match(/[\d.]+/g)!.map(Number)
  const ink = focused.color.match(/[\d.]+/g)!.map(Number)
  expect(fill[0], 'yellow row retains its red component').toBeGreaterThan(235)
  expect(fill[1], 'yellow row retains its green component').toBeGreaterThan(215)
  expect(fill[2], 'yellow row does not turn white').toBeLessThan(235)
  expect(fill[0] - fill[2], 'row remains visibly yellow').toBeGreaterThan(10)
  expect(Math.max(...ink.slice(0, 3)), 'lettering remains dark').toBeLessThan(80)

  await editor.fill(coloredAmount.text.replace('2', '1'))
  const edited = await styles(editor)
  expect(edited.background).toBe(focused.background)
  expect(edited.color).toBe(focused.color)
  expect(edited.fontFamily).toBe(focused.fontFamily)
  expect(edited.fontWeight).toBe(focused.fontWeight)
  expect(edited.fontSize).toBeCloseTo(focused.fontSize, 3)
  const screenshotPath = testInfo.outputPath('reference-yellow-row-edited.png')
  await editor.screenshot({ path: screenshotPath })
  await testInfo.attach('Edited colored row crop', { path: screenshotPath, contentType: 'image/png' })
})
