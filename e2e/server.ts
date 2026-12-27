/** Le vrai serveur de synchro, sur un port libre et dans un dossier jetable. */
import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createVaultServer, VAULT_PATH } from '../server/server.ts'
import { VaultStorage } from '../server/storage.ts'

export async function startServer(token: string) {
  const folder = await mkdtemp(join(tmpdir(), 'coffre-'))
  const storage = new VaultStorage(folder)
  await storage.prepare()
  const server = createVaultServer({ storage, token, maxBytes: 50 * 1024 * 1024 })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}${VAULT_PATH}`,
    content: () => storage.read(),
    stop: async () => {
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
      await rm(folder, { recursive: true })
    },
  }
}
