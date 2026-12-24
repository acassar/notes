import { expect, test } from '@playwright/test'
import { createVault, editorText, noteLink, writeNote } from './helpers'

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
