import { expect, test, type Page } from '@playwright/test'
import {
  choosePlace,
  createVault,
  editorText,
  noteLink,
  PASSPHRASE,
  unlock,
  writeNote,
} from './helpers'
import { startServer } from './server'

const TOKEN = 'a'.repeat(64)

const settings = (page: Page) => page.getByRole('link', { name: 'Réglages' }).click()
const back = (page: Page) => page.getByRole('link', { name: 'Retour aux notes' }).click()
const connect = async (page: Page, link: string) => {
  await page.getByRole('button', { name: 'Brancher un serveur' }).click()
  await page.getByLabel('Adresse du coffre sur le serveur').fill(link)
  await page.getByLabel("Jeton d'accès").focus()
  await page.getByRole('button', { name: 'Brancher', exact: true }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
}
const createShare = async (page: Page, name: string) => {
  await page.getByRole('button', { name: 'Créer un partage' }).click()
  await page.getByLabel('Nom').fill(name)
  await page.getByRole('button', { name: 'Créer', exact: true }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
}
const invite = async (page: Page) => {
  await page.getByRole('button', { name: 'Inviter' }).click()
  await expect(page.getByAltText("Code QR de l'invitation")).toBeVisible()
  return page.getByLabel("Lien d'invitation").inputValue()
}
const menu = async (page: Page, action: string) => {
  await page.getByRole('button', { name: "Plus d'actions" }).click()
  await page.getByRole('button', { name: action }).click()
}
/** La synchro part au retour au premier plan : inutile d'attendre la minute. */
const syncShares = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
const list = (page: Page) => page.locator('section.list')

test('partager une note : invitation, étiquette, modification, puis fin du partage', async ({
  page,
  browser,
}) => {
  test.slow()
  const server = await startServer(TOKEN)
  const sent: string[] = []
  page.on('request', (request) => sent.push(request.url(), request.postData() ?? ''))
  await createVault(page)
  await writeNote(page, 'Journal', 'rien que pour moi')
  await writeNote(page, 'Courses', 'du pain')
  await settings(page)
  await connect(page, `${server.url}#${TOKEN}`)
  await createShare(page, 'Toi & moi + 1 %')
  const link = await invite(page)
  await back(page)
  await noteLink(page, 'Courses').click()
  await menu(page, 'Partager dans « Toi & moi + 1 % »')
  await expect(noteLink(page, 'Courses')).toContainText('Toi & moi + 1 %')
  await expect(noteLink(page, 'Journal')).not.toContainText('Toi & moi + 1 %')

  // La personne invitée n'a encore rien : elle crée son coffre, puis l'invitation s'ouvre.
  const other = await (await browser.newContext()).newPage()
  await other.goto(link)
  await expect(other.getByText('Tu as reçu une invitation')).toBeVisible()
  await choosePlace(other, 'Sur cet appareil')
  await other.getByLabel('Phrase secrète').fill(PASSPHRASE)
  await other.getByLabel('La même, encore une fois').fill(PASSPHRASE)
  await other.getByRole('button', { name: 'Chiffrer mes notes' }).click()
  await other.getByLabel("Je l'ai rangée en lieu sûr").check()
  await other.getByRole('button', { name: 'Ouvrir mes notes' }).click()
  await expect(
    other.getByRole('heading', { name: 'Rejoindre « Toi & moi + 1 % » ?' }),
  ).toBeVisible()
  await other.getByRole('button', { name: 'Rejoindre', exact: true }).click()
  await expect(other.getByRole('heading', { name: 'Toi & moi + 1 %' })).toBeVisible()
  await expect(async () => {
    await syncShares(page)
    await syncShares(other)
    await expect(noteLink(other, 'Courses')).toBeVisible({ timeout: 1000 })
  }).toPass()
  expect(other.url()).not.toContain('#')
  await other.getByRole('link', { name: 'Toutes les notes' }).click()
  await writeNote(other, 'À part', 'chez l’autre')
  await expect(list(other).locator('li')).toHaveCount(2)

  // Un changement arrive jusque dans la note ouverte.
  await noteLink(other, 'Courses').click()
  await editorText(other).click()
  await other.keyboard.press('End')
  await other.keyboard.type(' et du lait')
  await expect(async () => {
    await syncShares(other)
    await syncShares(page)
    await expect(editorText(page)).toContainText('du pain et du lait', { timeout: 1000 })
  }).toPass()
  await expect(list(page).locator('li')).toHaveCount(2)

  // La même invitation ne sert pas deux fois.
  const third = await (await browser.newContext()).newPage()
  await createVault(third)
  await settings(third)
  await third.getByRole('button', { name: 'Rejoindre un partage' }).click()
  await third.getByLabel("Lien d'invitation").fill(link)
  await third.getByRole('button', { name: 'Continuer' }).click()
  await third.getByRole('button', { name: 'Rejoindre', exact: true }).click()
  await expect(third.getByRole('alert')).toContainText('a déjà servi ou a expiré')

  // Fin du partage : chacun garde sa note, sans étiquette, et elles ne se suivent plus.
  await menu(page, 'Ne plus partager')
  await page.getByRole('dialog').getByRole('button', { name: 'Ne plus partager' }).click()
  await expect(noteLink(page, 'Courses')).not.toContainText('Toi & moi + 1 %')
  await expect(async () => {
    await syncShares(page)
    await syncShares(other)
    await expect(noteLink(other, 'Courses')).not.toContainText('Toi & moi + 1 %', { timeout: 1000 })
  }).toPass()
  await expect(editorText(other)).toContainText('du pain et du lait')

  const traffic = sent.join('\n')
  for (const secret of ['Toi & moi + 1 %', 'Courses', 'du pain', new URL(link).hash.slice(1)])
    expect(traffic).not.toContain(secret)
  await server.stop()
})

test('le partage suit la personne sur ses appareils, et reste après un verrouillage', async ({
  page,
  browser,
}) => {
  test.slow()
  const server = await startServer(TOKEN)
  await createVault(page)
  await settings(page)
  await connect(page, `${server.url}#${TOKEN}`)
  // Le coffre partagé arrive au serveur, mais sa réponse se perd : recommencer suffit.
  let lost = 0
  await page.route(`${server.url}`, async (route) => {
    const { authorization } = route.request().headers()
    if (route.request().method() !== 'PUT' || authorization!.includes(TOKEN) || lost++)
      return route.continue()
    await route.fetch()
    await route.abort()
  })
  await page.getByRole('button', { name: 'Créer un partage' }).click()
  await page.getByLabel('Nom').fill('Voyage')
  await page.getByRole('button', { name: 'Créer', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Serveur injoignable')
  await createShare(page, 'Voyage')
  expect(lost).toBe(2)
  await page.unroute(`${server.url}`)
  await back(page)
  await page.getByRole('link', { name: 'Voyage' }).click()
  // Créée depuis le partage, la note y est tout de suite.
  await writeNote(page, 'Valise', 'passeport')
  await expect(noteLink(page, 'Valise')).toContainText('Voyage')
  await page.locator('nav button.badge').click()
  await expect(page.locator('nav button.badge.ok')).toBeVisible()

  const phone = await (await browser.newContext()).newPage()
  await phone.goto('/')
  await choosePlace(phone, 'Sur un serveur')
  await phone.getByLabel('Adresse du coffre sur le serveur').fill(`${server.url}#${TOKEN}`)
  await phone.getByLabel("Jeton d'accès").focus()
  await phone.getByRole('button', { name: 'Continuer' }).click()
  await phone.getByLabel('Leur phrase secrète').fill(PASSPHRASE)
  await phone.getByRole('button', { name: 'Ouvrir', exact: true }).click()
  await expect(noteLink(phone, 'Valise')).toContainText('Voyage')
  await settings(phone)
  // Recharger avant la fin du branchement laisserait l'appareil sans serveur.
  await expect(phone.getByText('1 note. À jour')).toBeVisible()
  await phone.reload()
  await unlock(phone)
  await expect(phone.getByText('1 note. À jour')).toBeVisible()

  // Sans chiffrement, la clé du partage serait lisible.
  await phone.getByRole('button', { name: 'Ne plus chiffrer' }).click()
  await expect(phone.getByRole('alert')).toContainText("Quitte d'abord tes partages")
  await phone.getByRole('button', { name: 'Quitter' }).click()
  await phone.getByRole('dialog').getByRole('button', { name: 'Quitter' }).click()
  await back(phone)
  await expect(noteLink(phone, 'Valise')).toBeVisible()
  await expect(noteLink(phone, 'Valise')).not.toContainText('Voyage')
  await server.stop()
})

test('sans serveur à soi, et une invitation collée au mauvais endroit', async ({ page }) => {
  const server = await startServer(TOKEN)
  await createVault(page)
  await settings(page)
  await page.getByRole('button', { name: 'Créer un partage' }).click()
  const address = page.getByLabel('Adresse du coffre sur le serveur')
  await address.fill(`http://localhost/rejoindre#abc`)
  await page.getByLabel("Jeton d'accès").focus()
  await expect(page.getByRole('alert')).toContainText("C'est une invitation à un partage")
  await address.fill(`${server.url}#${TOKEN}`)
  await page.getByLabel("Jeton d'accès").focus()
  await page.getByRole('button', { name: 'Utiliser ce serveur' }).click()
  await page.getByLabel('Nom').fill('Atelier')
  await page.getByRole('button', { name: 'Créer', exact: true }).click()
  await expect(page.getByText('0 note. À jour')).toBeVisible()
  // Le coffre personnel n'est pas passé par là.
  expect(await server.content()).toBeNull()
  await server.stop()
})
