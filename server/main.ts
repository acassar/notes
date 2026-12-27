import { GuestVaults } from './guests.ts'
import { createVaultServer, VAULT_PATH } from './server.ts'
import { VaultStorage } from './storage.ts'
import { loadToken } from './token.ts'

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

const { DATA_DIR = './data' } = process.env
const port = Number(process.env.PORT || 8080)
const MEGABYTE = 1024 * 1024

function positive(name: string, byDefault: number) {
  const value = Number(process.env[name] || byDefault)
  if (!(value > 0)) stop(`${name} doit être un nombre positif.`)
  return value
}
const maxBytes = positive('MAX_MB', 100) * MEGABYTE
const signups = process.env.INSCRIPTIONS || 'non'
// Une faute de frappe ne doit ni ouvrir le serveur, ni le laisser fermé sans le dire.
if (signups !== 'oui' && signups !== 'non') stop('INSCRIPTIONS doit valoir « oui » ou « non ».')

const storage = new VaultStorage(DATA_DIR)
const vaults = new GuestVaults(DATA_DIR, {
  maxBytes: positive('MAX_MB_INSCRIT', 25) * MEGABYTE,
  totalBytes: positive('MAX_GO_INSCRITS', 5) * 1024 * MEGABYTE,
})
const token = await storage
  .prepare()
  .then(() => vaults.prepare())
  .then(() => loadToken(DATA_DIR))
  .catch((error: Error) => stop(`Dossier ${DATA_DIR} inutilisable : ${error.message}`))

const server = createVaultServer({
  storage,
  token,
  maxBytes,
  guests: { vaults, open: signups === 'oui' },
})
server.listen(port, () => console.log(`Serveur de synchro prêt : port ${port}, ${VAULT_PATH}`))

// Laisse finir l'écriture en cours avant de s'arrêter.
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => server.close())
