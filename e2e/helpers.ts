import { expect, type Page } from '@playwright/test'

export const PASSPHRASE = 'cheval agrafe batterie correct'

export const choosePlace = (page: Page, name: string) =>
  page.getByRole('listitem').getByRole('button', { name }).click()

/** Rend la clé de secours affichée. */
export async function createVault(page: Page, passphrase = PASSPHRASE) {
  await page.goto('/')
  await choosePlace(page, 'Sur cet appareil')
  return finishCreation(page, passphrase)
}

/** Depuis le choix de la phrase jusqu'aux notes. */
export async function finishCreation(page: Page, passphrase = PASSPHRASE) {
  await page.getByLabel('Phrase secrète').fill(passphrase)
  await page.getByLabel('La même, encore une fois').fill(passphrase)
  await page.getByRole('button', { name: 'Chiffrer mes notes' }).click()
  const recoveryKey = (await page.locator('output').textContent())!.trim()
  await page.getByLabel("Je l'ai rangée en lieu sûr").check()
  await page.getByRole('button', { name: 'Ouvrir mes notes' }).click()
  await expect(page.getByRole('heading', { name: 'Toutes les notes' })).toBeVisible()
  return recoveryKey
}

export async function unlock(page: Page, passphrase = PASSPHRASE) {
  await page.getByLabel('Phrase secrète').fill(passphrase)
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
}

export async function writeNote(page: Page, title: string, text: string) {
  await page.getByRole('button', { name: 'Nouvelle note' }).click()
  await page.getByLabel('Titre', { exact: true }).and(page.locator('textarea')).fill(title)
  await page.getByLabel('Texte de la note').click()
  await page.keyboard.type(text)
}

export const noteLink = (page: Page, title: string) =>
  page.locator('section.list').getByRole('link', { name: title })

export const editorText = (page: Page) => page.getByLabel('Texte de la note')

/**
 * Le sélecteur de fichiers du système ne se pilote pas : on rend à sa place un vrai fichier du
 * stockage privé du navigateur, avec la même API de lecture et d'écriture.
 */
export const fakeFilePicker = (page: Page) =>
  page.addInitScript(() => {
    const pick = async () =>
      (await navigator.storage.getDirectory()).getFileHandle('nas.coffre', { create: true })
    Object.assign(window, {
      showSaveFilePicker: pick,
      showOpenFilePicker: async () => [await pick()],
    })
  })

export const readFile = (page: Page): Promise<number[]> =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    for (let attempt = 1; ; attempt++) {
      try {
        const file = await (await root.getFileHandle('nas.coffre')).getFile()
        return [...new Uint8Array(await file.arrayBuffer())]
      } catch (error) {
        // Pendant que l'app remplace le fichier, il disparaît un instant : on relit le nouveau.
        const replaced =
          error instanceof DOMException &&
          ['NotReadableError', 'NotFoundError'].includes(error.name)
        if (!replaced || attempt === 20) throw error
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }
  })

export const writeFile = (page: Page, bytes: number[]) =>
  page.evaluate(async (content) => {
    const root = await navigator.storage.getDirectory()
    const handle = await root.getFileHandle('nas.coffre', { create: true })
    const writable = await handle.createWritable()
    await writable.write(new Uint8Array(content))
    await writable.close()
  }, bytes)
