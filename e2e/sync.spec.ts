import { expect, test, type Page } from '@playwright/test'
import {
  choosePlace,
  createVault,
  editorText,
  fakeFilePicker,
  finishCreation,
  noteLink,
  PASSPHRASE,
  readFile,
  unlock,
  writeFile,
  writeNote,
} from './helpers'
import { startServer } from './server'

const TOKEN = 'jeton-de-test'

const openFound = async (page: Page) => {
  await page.getByLabel('Leur phrase secrète').fill(PASSPHRASE)
  await page.getByRole('button', { name: 'Ouvrir', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Toutes les notes' })).toBeVisible()
}
const settings = (page: Page) => page.getByRole('link', { name: 'Réglages' }).click()
const syncNow = async (page: Page) => {
  await page.locator('nav button.badge').click()
  await expect(page.locator('nav button.badge.ok')).toBeVisible()
}

test('fichier chiffré : deux appareils, puis un conflit', async ({ page, browser }) => {
  await fakeFilePicker(page)
  await createVault(page)
  await writeNote(page, 'Partagée', 'depuis le premier')
  await settings(page)
  await page.getByRole('button', { name: 'Créer le fichier' }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  const written = Buffer.from(await readFile(page)).toString('latin1')
  expect(written).toContain('notes-coffre')
  expect(written).not.toContain('premier')

  // Le second appareil a son propre stockage : on y dépose le fichier, comme le ferait le NAS.
  const other = await (await browser.newContext()).newPage()
  await fakeFilePicker(other)
  await other.goto('/')
  await writeFile(other, await readFile(page))
  await choosePlace(other, 'Dans un fichier chiffré')
  await other.getByRole('button', { name: 'Ouvrir un fichier existant' }).click()
  await openFound(other)
  await expect(noteLink(other, 'Partagée')).toBeVisible()
  await expect(other.locator('nav button.badge.ok')).toBeVisible()

  // Chacun modifie la même note de son côté.
  await noteLink(other, 'Partagée').click()
  await editorText(other).click()
  await other.keyboard.type('SECOND ')
  await syncNow(other)
  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  await noteLink(page, 'Partagée').click()
  await editorText(page).click()
  await page.keyboard.type('PREMIER ')
  await writeFile(page, await readFile(other))
  await syncNow(page)
  await expect(page.locator('section.list li')).toHaveCount(2)
  await expect(page.locator('section.list')).toContainText('SECOND')
  await expect(page.locator('section.list')).toContainText('PREMIER')
  await expect(page.locator('section.list')).toContainText('(copie en conflit)')
})

test('fichier abîmé : on prévient, puis on répare', async ({ page }) => {
  await fakeFilePicker(page)
  await createVault(page)
  await writeNote(page, 'Solide', 'texte')
  await settings(page)
  await page.getByRole('button', { name: 'Créer le fichier' }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  const good = await readFile(page)
  await writeFile(page, good.slice(0, good.length / 2))
  await page.getByRole('button', { name: 'Synchroniser maintenant' }).click()
  await expect(page.getByText('Le coffre distant est vide ou abîmé.')).toBeVisible()
  await page.getByRole('button', { name: 'Effacer les notes de cet appareil' }).click()
  await expect(
    page.getByText("la copie synchronisée n'est pas à jour ou pas lisible"),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Annuler' }).click()
  await page.getByRole('button', { name: 'Réécrire depuis cet appareil' }).click()
  await page.getByRole('button', { name: 'Réécrire', exact: true }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  expect((await readFile(page)).length).toBeGreaterThan(good.length / 2)
})

test('la synchro reprend toute seule après un déverrouillage', async ({ page }) => {
  await fakeFilePicker(page)
  await createVault(page)
  await settings(page)
  await page.getByRole('button', { name: 'Créer le fichier' }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  const before = (await readFile(page)).length
  await page.goto('/')
  await unlock(page)
  await expect(page.locator('nav button.badge.ok')).toBeVisible()
  await writeNote(page, 'Plus tard', 'x'.repeat(50))
  // Sans rien toucher : l'envoi part quelques secondes après la frappe.
  await expect
    .poll(async () => (await readFile(page)).length, { timeout: 12_000 })
    .toBeGreaterThan(before)
})

test('serveur : même coffre sur deux appareils, et un jeton faux est refusé', async ({
  page,
  browser,
}) => {
  const server = await startServer(TOKEN)
  await createVault(page)
  await writeNote(page, 'En ligne', 'bonjour')
  await settings(page)
  const connect = async (token: string) => {
    await page.getByLabel('Adresse du coffre sur le serveur').fill(server.url)
    await page.getByLabel("Jeton d'accès").fill(token)
    await page.getByRole('button', { name: 'Brancher', exact: true }).click()
  }
  await page.getByRole('button', { name: 'Brancher un serveur' }).click()
  await connect('faux')
  await expect(page.getByRole('alert')).toContainText('Le serveur refuse le jeton.')
  await connect(TOKEN)
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  expect((await server.content())!.toString('latin1')).not.toContain('bonjour')

  const other = await (await browser.newContext()).newPage()
  await other.goto('/')
  await choosePlace(other, 'Sur un serveur')
  // Le lien de connexion remplit les deux champs, et le jeton ne reste pas affiché dans l'adresse.
  await other.getByLabel('Adresse du coffre sur le serveur').click()
  await other.keyboard.type(`${server.url}#${TOKEN}`)
  await other.keyboard.press('Tab')
  await expect(other.getByLabel('Adresse du coffre sur le serveur')).toHaveValue(server.url)
  await expect(other.getByLabel("Jeton d'accès")).toHaveValue(TOKEN)
  await other.getByRole('button', { name: 'Continuer' }).click()
  await openFound(other)
  await noteLink(other, 'En ligne').click()
  await editorText(other).click()
  await other.keyboard.press('End')
  await other.keyboard.type(' à toi')
  await syncNow(other)

  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  await noteLink(page, 'En ligne').click()
  await syncNow(page)
  await expect(editorText(page)).toContainText('bonjour à toi')
  await server.stop()
})

test('serveur muet : le verrouillage n’attend pas, et rien n’est perdu', async ({ page }) => {
  const server = await startServer(TOKEN)
  await createVault(page)
  await writeNote(page, 'Secrète', 'début')
  await settings(page)
  await page.getByRole('button', { name: 'Brancher un serveur' }).click()
  await page.getByLabel('Adresse du coffre sur le serveur').fill(server.url)
  await page.getByLabel("Jeton d'accès").fill(TOKEN)
  await page.getByRole('button', { name: 'Brancher', exact: true }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  const before = await server.content()

  let blocked = 0
  await page.route(server.url, () => void blocked++)
  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  await noteLink(page, 'Secrète').click()
  await editorText(page).click()
  await page.keyboard.type('AJOUT ')
  await page.locator('nav button.badge').click()
  await expect.poll(() => blocked).toBe(1)
  // La synchro qui suit une frappe se met en file : elle ne doit pas partir pendant la fermeture.
  await editorText(page).click()
  await page.keyboard.type('SUITE ')
  await page.waitForTimeout(5500)
  await expect(page.locator('nav button.badge')).toContainText('En attente du serveur')
  await expect(page.locator('nav button.badge')).toContainText('1 note à envoyer')
  await page.getByRole('button', { name: 'Verrouiller' }).click()
  await expect(page.getByLabel('Phrase secrète')).toBeVisible({ timeout: 5000 })
  await expect(editorText(page)).toHaveCount(0)
  expect(blocked).toBe(1)
  expect(await server.content()).toEqual(before)

  await page.unroute(server.url)
  await unlock(page)
  await expect(page.locator('nav button.badge.ok')).toBeVisible()
  await noteLink(page, 'Secrète').click()
  await expect(editorText(page)).toContainText('AJOUT')
  await expect(editorText(page)).toContainText('SUITE')
  expect(await server.content()).not.toEqual(before)
  await server.stop()
})

/** Un disque réseau qui ne répond plus : les lectures restent en suspens jusqu'à `thawDisk`. */
const freezeDisk = (page: Page) =>
  page.evaluate(() => {
    const { getFile } = FileSystemFileHandle.prototype
    const stuck: (() => void)[] = []
    FileSystemFileHandle.prototype.getFile = async function () {
      await new Promise<void>((resolve) => stuck.push(resolve))
      return getFile.call(this)
    }
    Object.assign(window, {
      stuck,
      answerAgain: () => (FileSystemFileHandle.prototype.getFile = getFile),
    })
  })
const thawDisk = (page: Page) =>
  page.evaluate(() => {
    const frozen = window as unknown as { stuck: (() => void)[]; answerAgain: () => void }
    frozen.answerAgain()
    frozen.stuck.forEach((release) => release())
  })

test('disque figé : le verrouillage n’attend pas, et la synchro repart ensuite', async ({
  page,
}) => {
  await fakeFilePicker(page)
  await createVault(page)
  await writeNote(page, 'Avant', 'début')
  await settings(page)
  await page.getByRole('button', { name: 'Créer le fichier' }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  await page.getByRole('link', { name: 'Retour aux notes' }).click()

  await freezeDisk(page)
  await writeNote(page, 'Pendant', 'suite')
  await page.locator('nav button.badge').click()
  await page.waitForFunction(() => (window as unknown as { stuck: unknown[] }).stuck.length > 0)
  await page.getByRole('button', { name: 'Verrouiller' }).click()
  await expect(page.getByLabel('Phrase secrète')).toBeVisible({ timeout: 5000 })

  // L'ancienne lecture aboutit une fois le coffre fermé : elle ne doit plus rien faire.
  await thawDisk(page)
  await unlock(page)
  await expect(page.locator('nav button.badge.ok')).toBeVisible()
  await expect(page.locator('section.list li')).toHaveCount(2)
  await expect(page.getByText("L'enregistrement sur cet appareil a échoué")).toHaveCount(0)
})

test('disque figé : une demande abandonnée en verrouillant n’enlève pas le chiffrement plus tard', async ({
  page,
}) => {
  await fakeFilePicker(page)
  await createVault(page)
  await settings(page)
  await page.getByRole('button', { name: 'Créer le fichier' }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  await freezeDisk(page)
  await page.getByRole('button', { name: 'Ne plus chiffrer' }).click()
  await page.getByRole('button', { name: 'Enlever le chiffrement' }).click()
  await page.waitForFunction(() => (window as unknown as { stuck: unknown[] }).stuck.length > 0)
  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  await page.getByRole('button', { name: 'Verrouiller' }).click()
  await page.evaluate(() => (window as unknown as { answerAgain: () => void }).answerAgain())
  await unlock(page)
  await expect(page.locator('nav button.badge.ok')).toBeVisible()
  await thawDisk(page)
  await page.waitForTimeout(500)
  await expect(page.locator('nav button.badge')).toContainText('Dans un fichier chiffré')
  expect(Buffer.from(await readFile(page)).toString('latin1')).toContain('notes-coffre')
  await expect(page.getByRole('button', { name: 'Verrouiller' })).toBeVisible()
})

test('disque figé : verrouiller pendant le premier branchement prévient au retour', async ({
  page,
}) => {
  await fakeFilePicker(page)
  await createVault(page)
  await settings(page)
  await freezeDisk(page)
  await page.getByRole('button', { name: 'Créer le fichier' }).click()
  await page.waitForFunction(() => (window as unknown as { stuck: unknown[] }).stuck.length > 0)
  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  await page.getByRole('button', { name: 'Verrouiller' }).click()
  await unlock(page)
  await expect(page.getByText("La synchro n'a pas eu le temps de se brancher.")).toBeVisible()
  await thawDisk(page)
  await expect(page.locator('nav button.badge')).toContainText('Sur cet appareil')
})

test('serveur éteint : on voit ce qui attend, même après une fermeture', async ({ page }) => {
  test.slow()
  const server = await startServer(TOKEN)
  await createVault(page)
  await writeNote(page, 'Déjà partie', 'bonjour')
  await settings(page)
  await page.getByRole('button', { name: 'Brancher un serveur' }).click()
  await page.getByLabel('Adresse du coffre sur le serveur').fill(server.url)
  await page.getByLabel("Jeton d'accès").fill(TOKEN)
  await page.getByRole('button', { name: 'Brancher', exact: true }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  await page.getByRole('link', { name: 'Retour aux notes' }).click()

  await page.route(server.url, (route) => route.abort())
  await writeNote(page, 'En retard', 'pas encore')
  const badge = page.locator('nav button.badge')
  const stuck = page.locator('section.list').getByLabel('Pas encore synchronisée')
  const showsLate = async () => {
    await expect(badge).toContainText('En attente du serveur', { timeout: 10_000 })
    await expect(badge).toContainText('1 note à envoyer, dernière synchro : ')
    await expect(stuck).toHaveCount(1)
  }
  await showsLate()
  await page.goto('/')
  await unlock(page)
  await showsLate()
  await settings(page)
  await expect(
    page.getByText(/^Serveur injoignable\. Il reste 1 note à envoyer\..*Dernière synchro/),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Effacer les notes de cet appareil' }).click()
  await expect(page.getByText('Attention, il reste 1 note à envoyer')).toBeVisible()
  await page.getByRole('button', { name: 'Annuler' }).click()

  await page.unroute(server.url)
  await page.getByRole('button', { name: 'Synchroniser maintenant' }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  await expect(stuck).toHaveCount(0)

  // Un carnet n'est pas une note, mais il manque aussi là-bas.
  await page.route(server.url, (route) => route.abort())
  await page.getByRole('button', { name: 'Nouveau carnet' }).click()
  await page.getByLabel('Nom').fill('Cuisine')
  await page.getByRole('button', { name: 'Créer', exact: true }).click()
  await expect(badge).toContainText('des changements à envoyer', { timeout: 10_000 })
  await page.unroute(server.url)
  await badge.click()
  await expect(page.locator('nav button.badge.ok')).toBeVisible()

  // La marque effacée l'est aussi sur l'appareil.
  await page.route(server.url, (route) => route.abort())
  await page.goto('/')
  await unlock(page)
  await expect(badge).toContainText('En attente du serveur')
  await expect(badge).not.toContainText('à envoyer')

  await settings(page)
  await page.getByText('Changer la phrase secrète').click()
  await page.getByLabel('Phrase actuelle').fill(PASSPHRASE)
  await page.getByLabel('Phrase secrète').fill('une autre phrase bien longue')
  await page.getByLabel('La même, encore une fois').fill('une autre phrase bien longue')
  await page.getByRole('button', { name: 'Changer la phrase', exact: true }).click()
  await expect(page.getByText('Il reste des changements à envoyer')).toBeVisible()

  // Débrancher pendant qu'une synchro traîne : elle ne doit pas se rebrancher en finissant.
  await page.unroute(server.url)
  await page.route(server.url, () => {})
  await page.getByRole('button', { name: 'Synchroniser maintenant' }).click()
  await page.getByRole('button', { name: 'Débrancher' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Débrancher' }).click()
  await expect(page.getByRole('button', { name: 'Brancher un serveur' })).toBeVisible()
  await expect(page.locator('main button.badge')).toContainText('Pas de synchro')
  await server.stop()
})

test('sauvegarde : le coffre exporté se réimporte dans un autre', async ({ page, browser }) => {
  await createVault(page)
  await writeNote(page, 'Archivée', 'à garder')
  await settings(page)
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Enregistrer le coffre' }).click()
  const path = await (await downloaded).path()

  const other = await (await browser.newContext()).newPage()
  await createVault(other)
  await settings(other)
  await other.locator('[data-test=coffre]').setInputFiles(path)
  await other.getByLabel('Phrase secrète de ce coffre').fill(PASSPHRASE)
  await other.getByRole('button', { name: 'Importer', exact: true }).click()
  await expect(other.getByText('Notes ajoutées ou mises à jour : 1.')).toBeVisible()
  await other.getByRole('link', { name: 'Retour aux notes' }).click()
  await expect(noteLink(other, 'Archivée')).toBeVisible()
})

test('un autre coffre sur le même serveur, et son lien copié pour le prochain appareil', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const server = await startServer(TOKEN)
  const link = `${server.url}#${await server.addVault('Camille')}`
  await page.goto('/')
  await choosePlace(page, 'Sur un serveur')
  await page.getByLabel('Adresse du coffre sur le serveur').fill(link)
  await page.getByLabel("Jeton d'accès").focus()
  await page.getByRole('button', { name: 'Continuer' }).click()
  await page.getByRole('button', { name: 'Commencer ici' }).click()
  await finishCreation(page)
  await expect(page.locator('nav button.badge.ok')).toBeVisible()
  expect(await server.content()).toBeNull()

  await settings(page)
  await page.getByRole('button', { name: 'Copier le lien de connexion' }).click()
  await expect(page.getByText('Lien copié.')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link)
  await page.getByRole('button', { name: 'Débrancher' }).click()
  await expect(page.getByText('il te faudra ton lien de connexion')).toBeVisible()
  await server.stop()
})

const connectTo = async (page: Page, link: string) => {
  const address = page.getByLabel('Adresse du coffre sur le serveur')
  if (!(await address.isVisible()))
    await page.getByRole('button', { name: 'Brancher un serveur' }).click()
  await address.fill(link)
  await page.getByLabel("Jeton d'accès").focus()
  await page.getByRole('button', { name: 'Brancher', exact: true }).click()
}
const OTHER_PASSPHRASE = 'girafe tambour nuage violet'

test('un autre coffre déjà sur le serveur : les notes se réunissent, après accord', async ({
  page,
  browser,
}) => {
  const server = await startServer(TOKEN)
  const link = `${server.url}#${TOKEN}`
  await createVault(page)
  await writeNote(page, 'Du serveur', 'arrivée avant')
  await settings(page)
  await connectTo(page, link)
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  const before = await server.content()

  const other = await (await browser.newContext()).newPage()
  await createVault(other, OTHER_PASSPHRASE)
  await writeNote(other, "De l'appareil", 'arrivée après')
  await settings(other)
  await other.getByLabel('Rester déverrouillé sur cet appareil').check()

  // Renoncer, ou se tromper de phrase, ne change rien ni ici ni là-bas.
  const dialog = other.getByRole('dialog')
  await connectTo(other, link)
  await expect(dialog.getByRole('note')).toContainText("Si ce coffre n'est pas à toi, annule")
  await expect(dialog.getByRole('note')).toContainText('phrase secrète et la clé de secours')
  await dialog.getByRole('button', { name: 'Annuler' }).click()
  await expect(other.getByRole('alert')).toContainText("Rien n'a été mélangé.")
  await connectTo(other, link)
  await dialog.getByLabel('Phrase secrète de ce coffre').fill(OTHER_PASSPHRASE)
  await dialog.getByRole('button', { name: 'Réunir' }).click()
  await expect(other.getByRole('alert')).toContainText("Ce n'est pas la bonne phrase secrète.")
  expect(await server.content()).toEqual(before)

  await connectTo(other, link)
  await dialog.getByLabel('Phrase secrète de ce coffre').fill(PASSPHRASE)
  await dialog.getByRole('button', { name: 'Réunir' }).click()
  await expect(other.getByText('Notes réunies.')).toBeVisible()
  await expect(other.getByText('Tout est à jour')).toBeVisible()

  // Après un redémarrage : toujours déverrouillé, puis la phrase du coffre rejoint.
  await other.goto('/')
  await expect(noteLink(other, 'Du serveur')).toBeVisible()
  await expect(noteLink(other, "De l'appareil")).toBeVisible()
  await other.getByRole('button', { name: 'Verrouiller' }).click()
  await unlock(other)
  await expect(other.locator('nav button.badge.ok')).toBeVisible()
  await noteLink(other, "De l'appareil").click()
  await expect(editorText(other)).toContainText('arrivée après')

  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  await syncNow(page)
  await expect(noteLink(page, "De l'appareil")).toBeVisible()
  await expect(noteLink(page, 'Du serveur')).toBeVisible()
  await server.stop()
})

test('réunir : des notes chiffrées ne rejoignent pas un coffre lisible, l’inverse les chiffre', async ({
  page,
  browser,
}) => {
  const server = await startServer(TOKEN)
  const link = `${server.url}#${TOKEN}`
  const plain = async (target: Page, title: string) => {
    await target.goto('/')
    await choosePlace(target, 'Sans chiffrement')
    await target.getByRole('button', { name: 'Garder sur cet appareil' }).click()
    await writeNote(target, title, 'motvisible')
    await settings(target)
  }
  await plain(page, 'Lisible')
  await connectTo(page, link)
  await expect(page.getByText('Tout est à jour')).toBeVisible()
  const before = await server.content()

  const secret = await (await browser.newContext()).newPage()
  await createVault(secret)
  await writeNote(secret, 'Secrète', 'motcaché')
  await settings(secret)
  await connectTo(secret, link)
  await expect(secret.getByRole('alert')).toContainText('elles ne sont pas chiffrées')
  expect(await server.content()).toEqual(before)

  // Deux coffres lisibles : une confirmation suffit.
  const second = await (await browser.newContext()).newPage()
  await plain(second, 'Autre lisible')
  await connectTo(second, link)
  await second.getByRole('dialog').getByRole('button', { name: 'Réunir' }).click()
  await expect(second.getByText('Notes réunies.')).toBeVisible()
  expect((await server.content())!.toString()).toContain('Autre lisible')

  // Vers un coffre chiffré : ce qui était lisible ne l'est plus.
  const encryptedLink = `${server.url}#${await server.addVault('Camille')}`
  await connectTo(secret, encryptedLink)
  await expect(secret.getByText('Tout est à jour')).toBeVisible()
  const third = await (await browser.newContext()).newPage()
  await plain(third, 'Bientôt chiffrée')
  await connectTo(third, encryptedLink)
  await third.getByLabel('Phrase secrète de ce coffre').fill(PASSPHRASE)
  await third.getByRole('dialog').getByRole('button', { name: 'Réunir' }).click()
  await expect(third.getByText('Notes réunies.')).toBeVisible()
  await third.goto('/')
  await unlock(third)
  await expect(noteLink(third, 'Secrète')).toBeVisible()
  await expect(noteLink(third, 'Bientôt chiffrée')).toBeVisible()
  await server.stop()
})

/** Supprime une note pour de bon, en partant des réglages et en y revenant. */
const destroy = async (target: Page, title: string) => {
  await target.getByRole('link', { name: 'Retour aux notes' }).click()
  await noteLink(target, title).click()
  await target.getByRole('button', { name: "Plus d'actions" }).click()
  await target.getByRole('button', { name: 'Mettre à la corbeille' }).click()
  await target.getByRole('link', { name: 'Corbeille' }).click()
  await target.getByRole('button', { name: 'Vider la corbeille' }).click()
  await target.getByRole('dialog').getByRole('button', { name: 'Vider' }).click()
  await expect(target.getByText('La corbeille est vide.')).toBeVisible()
  await settings(target)
}

test('réunir : une note supprimée pour de bon dans un coffre reste si l’autre l’avait', async ({
  page,
  browser,
}) => {
  const server = await startServer(TOKEN)
  const link = `${server.url}#${TOKEN}`
  await createVault(page, OTHER_PASSPHRASE)
  await writeNote(page, 'Supprimée ici', 'une')
  await writeNote(page, 'Supprimée là-bas', 'deux')
  await writeNote(page, 'Mise de côté ici', 'trois')
  await writeNote(page, 'Divergente', 'quatre')
  await settings(page)
  const downloaded = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Enregistrer le coffre' }).click()
  const path = await (await downloaded).path()

  const other = await (await browser.newContext()).newPage()
  await createVault(other)
  await settings(other)
  await other.locator('[data-test=coffre]').setInputFiles(path)
  await other.getByLabel('Phrase secrète de ce coffre').fill(OTHER_PASSPHRASE)
  await other.getByRole('button', { name: 'Importer', exact: true }).click()
  await expect(other.getByText('Notes ajoutées ou mises à jour : 4.')).toBeVisible()
  await destroy(other, 'Supprimée là-bas')
  const edit = async (target: Page, title: string, text: string) => {
    await noteLink(target, title).click()
    await editorText(target).click()
    await target.keyboard.type(text)
  }
  await other.getByRole('link', { name: 'Retour aux notes' }).click()
  await edit(other, 'Divergente', 'LÀBAS ')
  await settings(other)
  await connectTo(other, link)
  await expect(other.getByText('Tout est à jour')).toBeVisible()

  await destroy(page, 'Supprimée ici')
  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  // À la corbeille d'un seul côté : elle reste en place, sans perdre ce qui y a été ajouté.
  for (const title of ['Mise de côté ici', 'Divergente']) {
    await edit(page, title, 'AJOUT ')
    await page.getByRole('button', { name: "Plus d'actions" }).click()
    await page.getByRole('button', { name: 'Mettre à la corbeille' }).click()
    await expect(noteLink(page, title)).toHaveCount(0)
  }
  await settings(page)
  await connectTo(page, link)
  await page.getByLabel('Phrase secrète de ce coffre').fill(PASSPHRASE)
  await page.getByRole('dialog').getByRole('button', { name: 'Réunir' }).click()
  await expect(page.getByText('Notes réunies.')).toBeVisible()
  await page.goto('/')
  await unlock(page)
  await other.getByRole('link', { name: 'Retour aux notes' }).click()
  await syncNow(other)
  for (const device of [page, other]) {
    for (const title of ['Supprimée ici', 'Supprimée là-bas', 'Mise de côté ici'])
      await expect(noteLink(device, title)).toBeVisible()
    await expect(noteLink(device, 'Mise de côté ici')).toContainText('AJOUT')
    await expect(noteLink(device, 'Divergente')).toHaveCount(2)
    await expect(noteLink(device, 'Divergente').filter({ hasText: 'AJOUT' })).toHaveCount(1)
    await expect(noteLink(device, 'Divergente').filter({ hasText: 'LÀBAS' })).toHaveCount(1)
  }
  await server.stop()
})

test('réunir : le second appareil de l’ancien coffre suit, sans ramener ce qui a été supprimé', async ({
  page,
  browser,
}) => {
  const server = await startServer(TOKEN)
  const link = `${server.url}#${TOKEN}`
  await createVault(page)
  await settings(page)
  await connectTo(page, link)
  await expect(page.getByText('Tout est à jour')).toBeVisible()

  // Deux appareils sur un même coffre, rangé dans un fichier.
  const first = await (await browser.newContext()).newPage()
  await fakeFilePicker(first)
  await createVault(first, OTHER_PASSPHRASE)
  await writeNote(first, 'Gardée', 'une')
  await writeNote(first, 'Supprimée', 'deux')
  await settings(first)
  await first.getByRole('button', { name: 'Créer le fichier' }).click()
  await expect(first.getByText('Tout est à jour')).toBeVisible()
  const second = await (await browser.newContext()).newPage()
  await fakeFilePicker(second)
  await second.goto('/')
  await writeFile(second, await readFile(first))
  await choosePlace(second, 'Dans un fichier chiffré')
  await second.getByRole('button', { name: 'Ouvrir un fichier existant' }).click()
  await second.getByLabel('Leur phrase secrète').fill(OTHER_PASSPHRASE)
  await second.getByRole('button', { name: 'Ouvrir', exact: true }).click()
  await expect(noteLink(second, 'Supprimée')).toBeVisible()
  await settings(second)

  const join = async (target: Page) => {
    await target.getByRole('button', { name: 'Débrancher' }).click()
    await connectTo(target, link)
    await target.getByLabel('Phrase secrète de ce coffre').fill(PASSPHRASE)
    await target.getByRole('dialog').getByRole('button', { name: 'Réunir' }).click()
    await expect(target.getByText('Notes réunies.')).toBeVisible()
  }
  await join(first)
  await destroy(first, 'Supprimée')
  await first.getByRole('button', { name: 'Synchroniser maintenant' }).click()
  await expect(first.getByText('Tout est à jour')).toBeVisible()
  await join(second)
  await page.getByRole('link', { name: 'Retour aux notes' }).click()
  await syncNow(page)
  await second.getByRole('link', { name: 'Retour aux notes' }).click()
  for (const device of [page, second]) {
    await expect(noteLink(device, 'Gardée')).toBeVisible()
    await expect(noteLink(device, 'Supprimée')).toHaveCount(0)
  }

  // Le coffre réuni peut encore changer de chiffrement.
  await settings(page)
  await page.getByRole('button', { name: 'Ne plus chiffrer' }).click()
  await page.getByRole('button', { name: 'Enlever le chiffrement' }).click()
  await expect(page.getByText('Chiffrement enlevé.')).toBeVisible()
  await server.stop()
})

test('réunir dans un fichier qui contient déjà un autre coffre', async ({ page, browser }) => {
  await fakeFilePicker(page)
  await createVault(page)
  await writeNote(page, 'Du fichier', 'une')
  await settings(page)
  await page.getByRole('button', { name: 'Créer le fichier' }).click()
  await expect(page.getByText('Tout est à jour')).toBeVisible()

  const other = await (await browser.newContext()).newPage()
  await fakeFilePicker(other)
  await createVault(other, OTHER_PASSPHRASE)
  await writeNote(other, "De l'appareil", 'deux')
  await writeFile(other, await readFile(page))
  await settings(other)
  await other.getByRole('button', { name: 'Choisir un fichier existant' }).click()
  await other.getByLabel('Phrase secrète de ce coffre').fill(PASSPHRASE)
  await other.getByRole('dialog').getByRole('button', { name: 'Réunir' }).click()
  await expect(other.getByText('Notes réunies.')).toBeVisible()
  await other.getByRole('link', { name: 'Retour aux notes' }).click()
  await expect(noteLink(other, 'Du fichier')).toBeVisible()
  await expect(noteLink(other, "De l'appareil")).toBeVisible()
})
