import { createVaultServer, VAULT_PATH } from './server.ts'
import { VaultStorage } from './storage.ts'
import { loadToken } from './token.ts'

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

const { DATA_DIR = './data' } = process.env
const port = Number(process.env.PORT || 8080)
const maxMegabytes = Number(process.env.MAX_MB || 100)
if (!(maxMegabytes > 0)) stop('MAX_MB doit être un nombre positif.')

const storage = new VaultStorage(DATA_DIR)
const token = await storage
  .prepare()
  .then(() => loadToken(DATA_DIR))
  .catch((error: Error) => stop(`Dossier ${DATA_DIR} inutilisable : ${error.message}`))

const server = createVaultServer({ storage, token, maxBytes: maxMegabytes * 1024 * 1024 })
server.listen(port, () => console.log(`Serveur de synchro prêt : port ${port}, ${VAULT_PATH}`))

// Laisse finir l'écriture en cours avant de s'arrêter.
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => server.close())
