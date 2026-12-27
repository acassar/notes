/** Le vrai serveur de synchro, sur un port libre et dans un dossier jetable. */
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { GuestVaults } from '../server/guests.ts'
import { createVaultServer, VAULT_PATH } from '../server/server.ts'
import { VaultStorage } from '../server/storage.ts'

export async function startServer(token: string, open = false) {
  const folder = await mkdtemp(join(tmpdir(), 'coffre-'))
  const storage = new VaultStorage(folder)
  await storage.prepare()
  const vaults = new GuestVaults(folder, { maxBytes: 25 * 1024 * 1024, totalBytes: 1024 ** 3 })
  await vaults.prepare()
  const maxBytes = 50 * 1024 * 1024
  const server = createVaultServer({ storage, token, maxBytes, guests: { vaults, open } })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url: origin + VAULT_PATH,
    /** Comme en ligne : le serveur répond sous /api/, à l'adresse de l'app. */
    serveUnder: (page: Page) =>
      page.route(/^http:\/\/localhost:\d+\/api\//, async (route) => {
        const url = origin + new URL(route.request().url()).pathname
        await route.fulfill({ response: await route.fetch({ url }) })
      }),
    content: () => storage.read(),
    stop: async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      await rm(folder, { recursive: true })
    },
  }
}
