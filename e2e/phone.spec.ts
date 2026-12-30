import { expect, test } from '@playwright/test'
import { createVault, editorText, noteLink, unlock, writeNote } from './helpers'

test('sur téléphone : un panneau à la fois, et le bouton retour ramène à la liste', async ({
  page,
}) => {
  await createVault(page)
  await writeNote(page, 'Poche', 'sur le pouce')
  await expect(editorText(page)).toContainText('sur le pouce')
  await expect(noteLink(page, 'Poche')).toBeHidden()
  await page.goBack()
  await expect(noteLink(page, 'Poche')).toBeVisible()
  await expect(editorText(page)).toBeHidden()

  await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('link', { name: 'Favoris' }).click()
  await expect(page.getByRole('heading', { name: 'Favoris' })).toBeVisible()
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
  )
  expect(overflow).toBe(false)
})

test('sur téléphone : souligner la phrase sélectionnée, et la retrouver soulignée', async ({
  page,
}) => {
  await createVault(page)
  await writeNote(page, 'Rappel', 'à ne pas oublier')
  await page.keyboard.press('Control+a')
  const button = page.getByRole('button', { name: 'Souligné' })
  // Visible sans faire défiler la barre.
  await expect(button).toBeInViewport({ ratio: 1 })
  await button.tap()
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  const underlined = editorText(page).locator('u')
  await expect(underlined).toHaveText('à ne pas oublier')
  await expect(underlined).toHaveCSS('text-decoration-line', 'underline')

  await page.goBack()
  await expect(noteLink(page, 'Rappel')).toContainText('à ne pas oublier')
  await page.reload()
  await unlock(page)
  await noteLink(page, 'Rappel').click()
  await expect(underlined).toHaveText('à ne pas oublier')

  await editorText(page).click()
  await page.keyboard.press('Control+a')
  await button.tap()
  await expect(underlined).toHaveCount(0)
})
