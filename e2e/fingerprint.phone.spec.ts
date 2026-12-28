import { expect, test, type Page } from '@playwright/test'
import { createVault, noteLink, PASSPHRASE, unlock, writeNote } from './helpers'

/** Un faux lecteur d'empreinte, fourni par Chrome. Avec ou sans l'extension PRF. */
async function addReader(page: Page, hasPrf = true) {
  const client = await page.context().newCDPSession(page)
  await client.send('WebAuthn.enable')
  const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      hasPrf,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  })
  return {
    recognize: (isUserVerified: boolean) =>
      client.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }),
  }
}

/** Recharger verrouille : on repasse par la phrase secrète. */
async function openSettings(page: Page) {
  await page.goto('/reglages')
  await unlock(page)
  await expect(page.getByRole('heading', { name: 'Réglages' })).toBeVisible()
}

async function enable(page: Page, passphrase = PASSPHRASE) {
  await page.getByRole('button', { name: 'Déverrouiller par empreinte' }).click()
  await page.getByRole('dialog').getByLabel('Phrase secrète').fill(passphrase)
  await page.getByRole('dialog').getByRole('button', { name: 'Continuer' }).click()
}

const confirm = (page: Page) => page.getByRole('button', { name: "Activer l'empreinte" }).click()

const useFingerprint = (page: Page) => page.getByRole('button', { name: "Utiliser l'empreinte" })

test("l'empreinte ouvre le coffre, et la phrase secrète aussi", async ({ page }) => {
  const reader = await addReader(page)
  await createVault(page)
  await writeNote(page, 'Poche', 'sur le pouce')
  await page.goBack()
  await expect(noteLink(page, 'Poche')).toContainText('sur le pouce')
  await openSettings(page)
  await page.getByLabel('Rester déverrouillé sur cet appareil').check()

  await enable(page, 'mauvaise phrase')
  await expect(page.getByRole('alert')).toContainText("Ce n'est pas la bonne phrase")
  await enable(page)
  await confirm(page)
  await expect(page.getByRole('button', { name: "Ne plus utiliser l'empreinte" })).toBeVisible()
  // Rester déverrouillé laisserait la clé sans protection sur l'appareil.
  await expect(page.getByLabel('Rester déverrouillé sur cet appareil')).not.toBeChecked()

  await page.goto('/')
  await page.getByLabel('Rester déverrouillé ici').check()
  await useFingerprint(page).click()
  await expect(noteLink(page, 'Poche')).toBeVisible()

  // Resté déverrouillé, comme demandé, jusqu'au verrouillage à la main.
  await page.reload()
  await expect(noteLink(page, 'Poche')).toBeVisible()
  await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('button', { name: 'Verrouiller' }).click()
  await reader.recognize(false)
  await useFingerprint(page).click()
  await expect(page.getByRole('alert')).toContainText("n'a pas été reconnue")
  await openSettings(page)
  await page.getByRole('button', { name: "Ne plus utiliser l'empreinte" }).click()
  await expect(page.getByRole('button', { name: 'Déverrouiller par empreinte' })).toBeVisible()
  await page.goto('/')
  await expect(page.getByLabel('Phrase secrète')).toBeVisible()
  await expect(useFingerprint(page)).toBeHidden()
})

test("sans l'extension PRF, rien n'est activé", async ({ page }) => {
  await addReader(page, false)
  await createVault(page)
  await openSettings(page)
  await enable(page)
  await confirm(page)
  await expect(page.getByRole('alert')).toContainText('ne sait pas protéger le coffre')
  await expect(page.getByRole('button', { name: 'Déverrouiller par empreinte' })).toBeVisible()
  await page.goto('/')
  await expect(page.getByLabel('Phrase secrète')).toBeVisible()
  await expect(useFingerprint(page)).toBeHidden()
})

test("un autre onglet a pris la main pendant l'activation : elle n'enregistre rien", async ({
  page,
  context,
}) => {
  await addReader(page)
  await createVault(page)
  await openSettings(page)
  // La demande d'empreinte reste ouverte jusqu'à ce qu'on la libère.
  await page.evaluate(() => {
    const create = navigator.credentials.create.bind(navigator.credentials)
    navigator.credentials.create = async (options) => {
      await new Promise((resolve) => Object.assign(window, { answer: resolve }))
      return create(options)
    }
  })
  await enable(page)
  await confirm(page)
  await page.waitForFunction(() => 'answer' in window)

  const second = await context.newPage()
  await second.goto('/')
  await second.getByRole('button', { name: 'Continuer ici' }).click()
  await second.getByLabel('Rester déverrouillé ici').check()
  await unlock(second)
  await expect(second.getByRole('heading', { name: 'Toutes les notes' })).toBeVisible()

  await page.bringToFront()
  const logged = page.waitForEvent('console', (message) => message.text().includes('a changé'))
  await page.evaluate(() => (window as unknown as { answer: () => void }).answer())
  await logged
  await second.reload()
  await expect(second.getByRole('heading', { name: 'Toutes les notes' })).toBeVisible()
})

test("sans lecteur d'empreinte, l'option n'est pas proposée", async ({ page }) => {
  await createVault(page)
  await openSettings(page)
  await expect(page.getByRole('heading', { name: 'Empreinte' })).toBeHidden()
})
