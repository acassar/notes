import { mkdir } from 'node:fs/promises'
import { GuestVaults } from './guests.ts'
import { createVaultServer, VAULT_PATH } from './server.ts'
import { VaultStorage } from './storage.ts'
import { loadAccess } from './token.ts'

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

const { DATA_DIR = './data' } = process.env
const port = Number(process.env.PORT || 8080)
const MEGABYTE = 1024 * 1024
/** L'app ouvre le coffre dans une seule chaîne de texte : plus gros, aucun navigateur n'y arrive. */
const LARGEST_VAULT = 350

function megabytes(name: string, byDefault: number) {
  const value = Number(process.env[name] || byDefault)
  if (!(value > 0)) stop(`${name} doit être un nombre positif.`)
  return value
}
let maxMegabytes = megabytes('MAX_MB', 250)
if (maxMegabytes > LARGEST_VAULT) {
  console.error(`MAX_MB ramené à ${LARGEST_VAULT} : l'app ne sait pas ouvrir un coffre plus gros.`)
  maxMegabytes = LARGEST_VAULT
}
const maxHistoryBytes = megabytes('MAX_HISTORIQUE_MB', 2000) * MEGABYTE

const storage = new VaultStorage(DATA_DIR, maxHistoryBytes)
const { fingerprint } = await mkdir(DATA_DIR, { recursive: true })
  .then(() => storage.prepare())
  .then(() => loadAccess(DATA_DIR))
  .catch((error: Error) => stop(`Dossier ${DATA_DIR} inutilisable : ${error.message}`))

const server = createVaultServer({
  storage,
  fingerprint,
  guests: new GuestVaults(DATA_DIR, maxHistoryBytes),
  maxBytes: maxMegabytes * MEGABYTE,
})
server.listen(port, () => console.log(`Serveur de synchro prêt : port ${port}, ${VAULT_PATH}`))

// Laisse finir l'écriture en cours avant de s'arrêter.
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => server.close())
