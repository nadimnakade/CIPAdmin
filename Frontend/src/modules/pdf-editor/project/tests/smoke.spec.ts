import { test, expect } from '@playwright/test'

test('opens the private PDF editor upload screen', async ({ page }) => {
  await page.goto('/')
  await expect(page).toHaveTitle('CIP_PDF_EDITOR')
  await expect(page.getByRole('button', { name: /Choose PDF/i })).toBeVisible()
  await expect(page.getByText('Private, open-source PDF tools')).toBeVisible()
})

test('exposes the PDF upload input', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('input[type="file"]')).toHaveAttribute('accept', /application\/pdf/)
})
