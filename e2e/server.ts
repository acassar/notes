/** Le vrai serveur de synchro, sur un port libre et dans un dossier jetable. */
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GuestVaults } from '../server/guests.ts'
import { createVaultServer, VAULT_PATH } from '../server/server.ts'
import { fingerprintOf } from '../server/token.ts'
import { VaultStorage } from '../server/storage.ts'

export async function startServer(token: string) {
  const folder = await mkdtemp(join(tmpdir(), 'coffre-'))
  const storage = new VaultStorage(folder)
  await storage.prepare()
  const guests = new GuestVaults(folder)
  const server = createVaultServer({
    storage,
    fingerprint: fingerprintOf(token),
    guests,
    maxBytes: 50 * 1024 * 1024,
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${VAULT_PATH}`,
    /** Rend le jeton d'un coffre ouvert à quelqu'un d'autre. */
    addVault: (name: string) => guests.add(name),
    content: () => storage.read(),
    stop: async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      await rm(folder, { recursive: true })
    },
  }
}
