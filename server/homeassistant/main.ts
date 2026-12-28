/**
 * Point d'entrée de l'add-on Home Assistant : le serveur de synchro, Tailscale pour le joindre en
 * HTTPS, et la page qui donne les liens de connexion.
 */
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadToken } from '../token.ts'
import { createPage } from './page.ts'
import { Processes } from './processes.ts'
import { Tailscale } from './tailscale.ts'
import { Vaults } from './vaults.ts'

/** Les réglages, d'après `schema` dans homeassistant/notes/config.yaml. */
interface Options {
  taille_max_mo: number
  historique_max_mo: number
}

/** Sauvegardé par Home Assistant avec le reste. */
const { HOME_ASSISTANT_DATA = '/data', INGRESS_ADDRESS = '172.30.32.2' } = process.env
const PAGE_PORT = 8099
const SYNC_PORT = 8080
const REFRESH_EVERY = 3000
const EMPTY_TRASH_EVERY = 60 * 60_000

const vaultFolder = join(HOME_ASSISTANT_DATA, 'notes')
const tailscaleFolder = join(HOME_ASSISTANT_DATA, 'tailscale')
const socket = '/tmp/tailscaled.sock'

const options = JSON.parse(
  await readFile(join(HOME_ASSISTANT_DATA, 'options.json'), 'utf8'),
) as Options
await mkdir(vaultFolder, { recursive: true })
await mkdir(tailscaleFolder, { recursive: true, mode: 0o700 })
// Avant de lancer le serveur, pour ne pas le créer deux fois.
const token = await loadToken(vaultFolder)

const processes = new Processes()
const server = processes.keep(
  process.execPath,
  [fileURLToPath(new URL('../main.ts', import.meta.url))],
  {
    DATA_DIR: vaultFolder,
    PORT: String(SYNC_PORT),
    MAX_MB: String(options.taille_max_mo),
    MAX_HISTORIQUE_MB: String(options.historique_max_mo),
  },
)
processes.keep('tailscaled', [
  // Dans le programme lui-même, sans interface réseau : aucun privilège à demander.
  '--tun=userspace-networking',
  `--statedir=${tailscaleFolder}`,
  `--socket=${socket}`,
  '--no-logs-no-support',
])

const tailscale = new Tailscale(socket, `http://127.0.0.1:${SYNC_PORT}`)
const vaults = new Vaults(vaultFolder, token, () => server.restart())
const page = createPage({
  vaults,
  connection: () => tailscale.connection,
  allowedFrom: INGRESS_ADDRESS,
})
page.listen(PAGE_PORT)

let timer: NodeJS.Timeout
async function follow() {
  await tailscale.refresh()
  timer = setTimeout(follow, REFRESH_EVERY)
}
void follow()

const emptyTrash = () =>
  vaults.emptyTrash().catch((error) => console.error('Corbeille non vidée :', error))
void emptyTrash()
setInterval(emptyTrash, EMPTY_TRASH_EVERY)

for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.once(signal, async () => {
    clearTimeout(timer)
    page.close()
    await processes.stop()
    process.exit(0)
  })
