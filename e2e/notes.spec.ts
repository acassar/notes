import { expect, test } from '@playwright/test'
import { createVault, editorText, noteLink, unlock, writeNote } from './helpers'

test('écrire, ranger, chercher, jeter et retrouver', async ({ page }) => {
  await createVault(page)
  await writeNote(page, 'Forêt', '## Balade{Enter}')
  await page.keyboard.press('Enter')
  await page.keyboard.type('[ ] prendre la gourde')
  await expect(editorText(page).getByRole('checkbox')).toBeVisible()

  await page.getByLabel('Ajouter un tag').fill('#sorties')
  await page.getByLabel('Ajouter un tag').press('Enter')
  await expect(page.getByRole('link', { name: 'sorties 1' })).toBeVisible()

  await page.getByRole('button', { name: 'Nouveau carnet' }).click()
  await page.getByLabel('Nom').fill('Week-ends')
  await page.getByRole('button', { name: 'Créer' }).click()
  await writeNote(page, 'Plage', 'crème solaire')
  await page.getByRole('link', { name: 'Toutes les notes' }).click()

  await page.getByRole('searchbox').fill('foret GOURDE')
  await expect(noteLink(page, 'Forêt')).toBeVisible()
  await expect(noteLink(page, 'Plage')).toBeHidden()
  await page.getByRole('searchbox').fill('')

  await noteLink(page, 'Plage').click()
  await expect(page.getByLabel('Carnet').locator('option:checked')).toHaveText('Week-ends')
  await page.getByRole('button', { name: "Plus d'actions" }).click()
  await page.getByRole('button', { name: 'Mettre à la corbeille' }).click()
  await expect(noteLink(page, 'Plage')).toBeHidden()
  await page.getByRole('link', { name: 'Corbeille' }).click()
  await noteLink(page, 'Plage').click()
  await page.getByRole('button', { name: 'Restaurer' }).click()
  await page.getByRole('link', { name: 'Toutes les notes' }).click()
  await expect(noteLink(page, 'Plage')).toBeVisible()
})

test('rien ne traîne en clair, et seule la bonne phrase rouvre', async ({ page }) => {
  await createVault(page)
  await writeNote(page, 'Journal', 'motintrouvable')
  await expect(noteLink(page, 'Journal')).toContainText('motintrouvable')
  await page.getByRole('button', { name: 'Verrouiller' }).click()
  await expect(page.getByRole('heading', { name: 'Tes notes sont verrouillées' })).toBeVisible()

  const stored = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('notes')
      request.onsuccess = () => resolve(request.result)
    })
    let all = JSON.stringify(localStorage)
    for (const name of db.objectStoreNames) {
      const rows = await new Promise<unknown[]>((resolve) => {
        const request = db.transaction(name).objectStore(name).getAll()
        request.onsuccess = () => resolve(request.result)
      })
      all += JSON.stringify(rows, (_key, value) =>
        value instanceof Uint8Array ? new TextDecoder('latin1').decode(value) : value,
      )
    }
    return all
  })
  expect(stored).toContain('vaultId')
  expect(stored).not.toContain('motintrouvable')
  expect(stored).not.toContain('Journal')

  await unlock(page, 'mauvaise phrase')
  await expect(page.getByRole('alert')).toContainText("Ce n'est pas la bonne phrase")
  await unlock(page)
  await noteLink(page, 'Journal').click()
  await expect(editorText(page)).toContainText('motintrouvable')
})

test('la clé de secours rouvre après un oubli', async ({ page }) => {
  const recoveryKey = await createVault(page)
  await writeNote(page, 'Précieuse', 'texte')
  await expect(noteLink(page, 'Précieuse')).toContainText('texte')
  await page.reload()
  await page.getByRole('button', { name: "J'ai oublié ma phrase" }).click()
  await page.getByLabel('Clé de secours').fill(recoveryKey)
  await page.getByLabel('Phrase secrète').fill('une toute nouvelle phrase')
  await page.getByLabel('La même, encore une fois').fill('une toute nouvelle phrase')
  await page.getByRole('button', { name: 'Changer la phrase et ouvrir' }).click()
  await expect(noteLink(page, 'Précieuse')).toBeVisible()
  await page.reload()
  await unlock(page, 'une toute nouvelle phrase')
  await expect(noteLink(page, 'Précieuse')).toBeVisible()
})

test('marche hors ligne après la première visite', async ({ page, context }) => {
  await createVault(page)
  await writeNote(page, 'Train', 'sans réseau')
  await expect(noteLink(page, 'Train')).toContainText('sans réseau')
  await page.evaluate(() => navigator.serviceWorker.ready)
  await context.setOffline(true)
  await page.reload()
  await unlock(page)
  await noteLink(page, 'Train').click()
  await expect(editorText(page)).toContainText('sans réseau')
})

test('un seul onglet à la fois, sans perdre la dernière frappe', async ({ page, context }) => {
  await createVault(page)
  const second = await context.newPage()
  await second.goto('/')
  await expect(second.getByText('ouvert dans un autre onglet')).toBeVisible()
  await writeNote(page, 'Relais', 'tapé juste avant')
  await second.getByRole('button', { name: 'Continuer ici' }).click()
  await unlock(second)
  await expect(noteLink(second, 'Relais')).toContainText('tapé juste avant')
  await expect(page.getByText('ouvert dans un autre onglet')).toBeVisible()
})

test('joindre une image, exporter, relire une version passée', async ({ page }) => {
  await createVault(page)
  await writeNote(page, 'Photo', 'légende')
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Image', exact: true }).click()
  await (await chooser).setFiles('public/pwa-192x192.png')
  const image = editorText(page).locator('img[data-picture]')
  await expect(image).toBeVisible()
  await expect.poll(() => image.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(192)

  await page.getByRole('button', { name: "Plus d'actions" }).click()
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Exporter en Markdown' }).click()
  expect((await downloaded).suggestedFilename()).toBe('Photo.zip')

  await page.reload()
  await unlock(page)
  await editorText(page).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.type('tout remplacé')
  await expect(noteLink(page, 'Photo')).toContainText('tout remplacé')
  await page.getByRole('button', { name: "Plus d'actions" }).click()
  await page.getByRole('button', { name: 'Versions précédentes' }).click()
  await page.locator('summary').first().click()
  await page.getByRole('button', { name: 'Restaurer cette version' }).first().click()
  await expect(editorText(page)).toContainText('légende')
  await expect(image).toBeVisible()
})
