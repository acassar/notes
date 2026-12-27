import { expect, test, type Page } from '@playwright/test'
import { choosePlace, noteLink, PASSPHRASE, writeNote } from './helpers'
import { startServer } from './server'

test.use({ permissions: ['clipboard-read', 'clipboard-write'] })

const synced = (page: Page) => expect(page.locator('nav button.badge.ok')).toBeVisible()

async function signUp(page: Page) {
  await choosePlace(page, 'Sur un serveur')
  await page.getByRole('button', { name: 'Créer mon coffre ici' }).click()
  await page.getByLabel('Phrase secrète').fill(PASSPHRASE)
  await page.getByLabel('La même, encore une fois').fill(PASSPHRASE)
  await page.getByRole('button', { name: 'Chiffrer mes notes' }).click()
  const link = (await page.locator('code').textContent())!.trim()
  await page.getByLabel('Je les ai rangés en lieu sûr').check()
  await page.getByRole('button', { name: 'Ouvrir mes notes' }).click()
  await expect(page.getByRole('heading', { name: 'Toutes les notes' })).toBeVisible()
  return link
}

test('le serveur de l’app est proposé, et le lien retrouve le coffre ailleurs', async ({
  page,
  browser,
}) => {
  const server = await startServer('jeton', true)
  await server.serveUnder(page)
  await page.goto('/')
  const link = await signUp(page)
  expect(link).toMatch(/^http:\/\/localhost:\d+\/api\/coffres#[0-9a-f]{64}$/)
  await synced(page)
  await writeNote(page, 'Chez Adrien', 'bonjour')
  await page.locator('nav button.badge').click()
  await synced(page)
  await page.getByRole('link', { name: 'Réglages' }).click()
  await page.getByRole('button', { name: 'Copier le lien de connexion' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link)
  // Le coffre du propriétaire n'est pas touché.
  expect(await server.content()).toBeNull()

  const other = await (await browser.newContext()).newPage()
  await server.serveUnder(other)
  await other.goto('/')
  await choosePlace(other, 'Sur un serveur')
  await other.getByText("J'ai déjà un lien, ou mon propre serveur").click()
  await other.getByLabel('Adresse du coffre sur le serveur').fill(link)
  await other.getByLabel("Jeton d'accès").focus()
  await other.getByRole('button', { name: 'Continuer' }).click()
  await other.getByLabel('Leur phrase secrète').fill(PASSPHRASE)
  await other.getByRole('button', { name: 'Ouvrir', exact: true }).click()
  await expect(noteLink(other, 'Chez Adrien')).toBeVisible()

  // Rien de lisible sur le serveur de quelqu'un d'autre.
  await page.getByRole('button', { name: 'Ne plus chiffrer' }).click()
  await expect(page.getByRole('alert')).toContainText("il n'accepte que des notes chiffrées")
  await page.getByRole('button', { name: 'Débrancher' }).click()
  await expect(page.getByText('il te faudra ton lien de connexion')).toBeVisible()
  await server.stop()
})

test('sans chiffrement, le serveur partagé n’est ni proposé ni accepté', async ({ page }) => {
  const server = await startServer('jeton', true)
  await server.serveUnder(page)
  await page.goto('/')
  await choosePlace(page, 'Sans chiffrement')
  await page.getByRole('button', { name: 'Sur un serveur' }).click()
  await page
    .getByLabel('Adresse du coffre sur le serveur')
    .fill(`http://localhost:4173/api/coffres#${'a'.repeat(64)}`)
  await expect(page.getByRole('button', { name: 'Créer mon coffre ici' })).toBeHidden()
  await page.getByLabel("Jeton d'accès").focus()
  await page.getByRole('button', { name: 'Continuer' }).click()
  await expect(page.getByRole('heading', { name: 'Aucun coffre à ce lien' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Commencer ici' })).toBeHidden()
  await server.stop()
})

test('serveur fermé : l’adresse est déjà remplie, il ne manque que le jeton', async ({ page }) => {
  const server = await startServer('jeton')
  await server.serveUnder(page)
  await page.goto('/')
  await choosePlace(page, 'Sur un serveur')
  await expect(page.getByText('demande le lien à la personne qui le tient')).toBeVisible()
  await expect(page.getByLabel('Adresse du coffre sur le serveur')).toHaveValue(
    'http://localhost:4173/api/coffre',
  )
  // Le lien collé remplace l'adresse déjà remplie, même curseur au milieu.
  await page.evaluate(() => navigator.clipboard.writeText('http://localhost:4173/api/coffre#jeton'))
  await page.getByLabel('Adresse du coffre sur le serveur').click()
  await page.keyboard.press('Home')
  await page.keyboard.press('ControlOrMeta+v')
  await expect(page.getByLabel("Jeton d'accès")).toHaveValue('jeton')
  await page.getByRole('button', { name: 'Continuer' }).click()
  await expect(page.getByRole('button', { name: 'Commencer ici' })).toBeVisible()
  await server.stop()
})

test('coupure au premier envoi : le lien noté reste le bon', async ({ page }) => {
  const server = await startServer('jeton', true)
  await server.serveUnder(page)
  await page.goto('/')
  const cut = (url: URL) => url.pathname === '/api/coffres'
  await page.route(cut, (route) =>
    route.request().method() === 'PUT' ? route.abort() : route.fallback(),
  )
  const link = await signUp(page)
  await expect(page.getByText("L'app réessaiera toute seule")).toBeVisible()

  // Tant que rien n'est arrivé, l'app ne prétend pas le contraire.
  await page.getByRole('link', { name: 'Réglages' }).click()
  await page.getByRole('button', { name: 'Effacer les notes de cet appareil' }).click()
  await expect(page.getByText('Tes notes ne sont que sur cet appareil')).toBeVisible()
  await page.getByRole('button', { name: 'Annuler' }).click()

  // Même après avoir fermé l'app.
  await page.goto('/')
  await page.unroute(cut)
  await page.getByLabel('Phrase secrète').fill(PASSPHRASE)
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
  await synced(page)
  const [url, token] = link.split('#')
  const status = await page.evaluate(
    async ([address, secret]) =>
      (await fetch(address!, { headers: { Authorization: `Bearer ${secret}` } })).status,
    [url, token],
  )
  expect(status).toBe(200)
  await server.stop()
})
