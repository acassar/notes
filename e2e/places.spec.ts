import { expect, test, type Page } from '@playwright/test'
import {
  choosePlace,
  editorText,
  fakeFilePicker,
  finishCreation,
  noteLink,
  readFile,
  unlock,
  writeFile,
  writeNote,
} from './helpers'
import { startServer } from './server'

const placeOf = (page: Page) => page.locator('html').getAttribute('data-place')
const badge = (page: Page) => page.locator('nav button.badge')
const fileText = async (page: Page) => Buffer.from(await readFile(page)).toString('utf8')

const storedText = (page: Page) =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open('notes')
      request.onsuccess = () => resolve(request.result)
    })
    let all = ''
    for (const name of ['items', 'history']) {
      const rows = await new Promise<{ sealed: Uint8Array<ArrayBuffer> }[]>((resolve) => {
        const request = db.transaction(name).objectStore(name).getAll()
        request.onsuccess = () => resolve(request.result)
      })
      for (const row of rows) all += new TextDecoder().decode(row.sealed)
    }
    db.close()
    return all
  })

test('commencer directement dans un fichier chiffré', async ({ page }) => {
  await fakeFilePicker(page)
  await page.goto('/')
  await choosePlace(page, 'Dans un fichier chiffré')
  await page.getByRole('button', { name: 'Créer un nouveau fichier' }).click()
  await finishCreation(page)
  await expect(badge(page)).toContainText('Dans un fichier chiffré')
  await expect(badge(page)).toContainText('Synchronisé')
  expect(await placeOf(page)).toBe('file')
  expect(await fileText(page)).toContain('notes-coffre')
})

test('commencer directement sur un serveur encore vide', async ({ page }) => {
  const server = await startServer('jeton')
  await page.goto('/')
  await choosePlace(page, 'Sur un serveur')
  await page.getByLabel('Adresse du coffre sur le serveur').fill(server.url)
  await page.getByLabel("Jeton d'accès").fill('jeton')
  await page.getByRole('button', { name: 'Continuer' }).click()
  await page.getByRole('button', { name: 'Commencer ici' }).click()
  await finishCreation(page)
  await expect(badge(page)).toContainText('Sur un serveur')
  await expect(badge(page)).toContainText('Synchronisé')
  expect(await placeOf(page)).toBe('server')
  expect(await server.content()).not.toBeNull()
  await server.stop()
})

test('sans chiffrement : lisible, signalé, puis chiffré sans rien perdre', async ({ page }) => {
  await fakeFilePicker(page)
  await page.goto('/')
  await choosePlace(page, 'Sans chiffrement')
  await expect(page.getByRole('note')).toContainText('pourra les lire')
  await page.getByRole('button', { name: 'Créer un fichier lisible' }).click()
  await expect(badge(page)).toContainText('Non chiffré, dans un fichier')
  expect(await placeOf(page)).toBe('plain')
  await expect(page.getByRole('button', { name: 'Verrouiller' })).toBeHidden()

  await writeNote(page, 'Recette', 'motvisible')
  await expect(noteLink(page, 'Recette')).toContainText('motvisible')
  await badge(page).click()
  await expect.poll(() => fileText(page)).toContain('motvisible')
  await page.goto('/')
  await expect(noteLink(page, 'Recette')).toBeVisible()
  expect(await storedText(page)).toContain('motvisible')

  await page.getByRole('link', { name: 'Réglages' }).click()
  await page.getByText('Chiffrer mes notes').click()
  await page.getByLabel('Phrase secrète').fill('une phrase bien longue')
  await page.getByLabel('La même, encore une fois').fill('une phrase bien longue')
  await page.getByRole('button', { name: 'Continuer' }).click()
  await page.getByLabel("Je l'ai rangée en lieu sûr").check()
  await page.getByRole('button', { name: 'Chiffrer mes notes' }).click()
  await expect(page.getByText('Notes chiffrées.')).toBeVisible()
  expect(await placeOf(page)).toBe('file')
  // La copie synchronisée est remplacée, elle aussi.
  expect(await fileText(page)).not.toContain('motvisible')
  expect(await storedText(page)).not.toContain('motvisible')

  await page.goto('/')
  await unlock(page, 'une phrase bien longue')
  await noteLink(page, 'Recette').click()
  await expect(editorText(page)).toContainText('motvisible')

  // Et dans l'autre sens, après confirmation.
  await page.getByRole('link', { name: 'Réglages' }).click()
  await page.getByRole('button', { name: 'Ne plus chiffrer' }).click()
  await page.getByRole('button', { name: 'Enlever le chiffrement' }).click()
  await expect(badge(page).or(page.locator('main button.badge'))).toContainText('Non chiffré')
  // Le badge change avant le fichier : recharger entre les deux couperait son remplacement.
  await expect(page.getByText('Chiffrement enlevé.')).toBeVisible()
  expect(await fileText(page)).toContain('motvisible')
  await page.goto('/')
  await expect(noteLink(page, 'Recette')).toBeVisible()
})

test('un coffre lisible trouvé là où on en attend un chiffré ne s’ouvre pas sans accord', async ({
  page,
  browser,
}) => {
  await fakeFilePicker(page)
  await page.goto('/')
  await choosePlace(page, 'Sans chiffrement')
  await page.getByRole('button', { name: 'Créer un fichier lisible' }).click()
  await expect(badge(page)).toContainText('Synchronisé')

  const other = await (await browser.newContext()).newPage()
  await fakeFilePicker(other)
  await other.goto('/')
  await writeFile(other, await readFile(page))
  await choosePlace(other, 'Dans un fichier chiffré')
  await other.getByRole('button', { name: 'Ouvrir un fichier existant' }).click()
  await expect(other.getByRole('note')).toContainText('ne les ouvre pas')
  await other.getByRole('button', { name: 'Ouvrir quand même' }).click()
  await expect(badge(other)).toContainText('Non chiffré, dans un fichier')
})

test('un fichier refusé n’est pas gardé comme destination', async ({ page }) => {
  await fakeFilePicker(page)
  await page.goto('/')
  await choosePlace(page, 'Sans chiffrement')
  await page.getByRole('button', { name: 'Ouvrir un fichier existant' }).click()
  await expect(page.getByRole('alert')).toContainText("Ce n'est pas un coffre de Notes.")
  await page.getByRole('button', { name: 'Garder sur cet appareil' }).click()
  await expect(badge(page)).toContainText('Non chiffré, sur cet appareil')
  expect(await readFile(page)).toEqual([])
})

test('rebrancher un fichier chiffré après avoir enlevé le chiffrement demande un accord', async ({
  page,
}) => {
  await fakeFilePicker(page)
  await page.goto('/')
  await choosePlace(page, 'Dans un fichier chiffré')
  await page.getByRole('button', { name: 'Créer un nouveau fichier' }).click()
  await finishCreation(page)
  await expect(badge(page)).toContainText('Synchronisé')
  await page.getByRole('link', { name: 'Réglages' }).click()
  await page.getByRole('button', { name: 'Débrancher' }).click()
  await page.getByRole('button', { name: 'Ne plus chiffrer' }).click()
  await page.getByRole('button', { name: 'Enlever le chiffrement' }).click()
  await expect(page.getByText('Chiffrement enlevé.')).toBeVisible()

  const encrypted = await readFile(page)
  await page.getByRole('button', { name: 'Choisir un fichier existant' }).click()
  await expect(page.getByRole('heading', { name: 'Rendre cette copie lisible ?' })).toBeVisible()
  await page.getByRole('button', { name: 'Annuler' }).click()
  await expect(page.getByRole('alert')).toContainText('La copie distante est encore chiffrée')
  expect(await readFile(page)).toEqual(encrypted)

  await page.getByRole('button', { name: 'Choisir un fichier existant' }).click()
  await page.getByRole('button', { name: 'Rendre lisible' }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  expect(await fileText(page)).toContain('"encrypted":false')
})

test('chiffrer sans pouvoir joindre le serveur échoue avant de montrer la clé de secours', async ({
  page,
}) => {
  const server = await startServer('jeton')
  await page.goto('/')
  await choosePlace(page, 'Sans chiffrement')
  await page.getByRole('button', { name: 'Sur un serveur' }).click()
  await page.getByLabel('Adresse du coffre sur le serveur').fill(server.url)
  await page.getByLabel("Jeton d'accès").fill('jeton')
  await page.getByRole('button', { name: 'Continuer' }).click()
  await page.getByRole('button', { name: 'Commencer ici' }).click()
  await expect(badge(page)).toContainText('Synchronisé')

  const startEncrypting = async () => {
    await page.getByLabel('Phrase secrète').fill('une phrase bien longue')
    await page.getByLabel('La même, encore une fois').fill('une phrase bien longue')
    await page.getByRole('button', { name: 'Continuer' }).click()
  }
  await page.getByRole('link', { name: 'Réglages' }).click()
  await page.getByText('Chiffrer mes notes').click()
  await page.route(server.url, (route) => route.abort())
  await startEncrypting()
  await expect(page.getByRole('alert')).toContainText("La synchro doit d'abord aboutir")
  await expect(page.getByRole('alert')).toBeInViewport()
  await expect(page.locator('output')).toBeHidden()

  // Une fois le serveur revenu, on peut encore renoncer devant la clé.
  await page.unroute(server.url)
  await startEncrypting()
  await page.getByRole('button', { name: 'Annuler, ne rien changer' }).click()
  expect(await placeOf(page)).toBe('plain')
  await server.stop()
})
