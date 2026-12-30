/** Le serveur de synchro décrit dans docs/protocole-serveur.md. Il range le coffre sans l'ouvrir. */
import { timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { GuestVaults } from './guests.ts'
import { Invitations, LARGEST_INVITATION } from './invitations.ts'
import { etagOf, type VaultStorage } from './storage.ts'
import { fingerprintOf } from './token.ts'

export const VAULT_PATH = '/api/coffre'
export const INVITATIONS_PATH = `${VAULT_PATH}/invitations`
/** Adresse des coffres créés depuis l'app par une version précédente. */
const FORMER_GUESTS_PATH = '/api/coffres'
export const HEALTH_PATH = '/api/sante'

export interface ServerOptions {
  /** Le coffre principal, et l'empreinte de son jeton. */
  storage: VaultStorage
  fingerprint: string
  /** Ceux des autres personnes, chacun avec le sien. */
  guests: GuestVaults
  maxBytes: number
}

/** Chaque échange peut garder un coffre entier en mémoire. */
const TRANSFERS_AT_ONCE = 4
const TRANSFERS_PER_VAULT = 2
/** Un appareil parti sans prévenir rend sa place. */
const IDLE_TIMEOUT = 60_000

const tokenOf = (request: IncomingMessage) =>
  /^Bearer ([0-9a-f]{64})$/.exec(request.headers.authorization ?? '')?.[1]

/** Rend null si le corps dépasse la limite ; on le lit quand même, pour que la réponse arrive. */
async function readBody(request: IncomingMessage, maxBytes: number) {
  // Taille annoncée : ranger directement à sa place évite d'avoir deux fois un gros coffre en mémoire.
  const announced = Number(request.headers['content-length'])
  const whole = announced <= maxBytes ? Buffer.allocUnsafe(announced) : null
  let chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    if (whole) chunk.copy(whole, size)
    size += chunk.length
    if (whole) continue
    if (size <= maxBytes) chunks.push(chunk)
    else chunks = []
  }
  if (whole) return whole
  return size > maxBytes ? null : Buffer.concat(chunks)
}

export function createVaultServer({ storage, fingerprint, guests, maxBytes }: ServerOptions) {
  // Comparer des empreintes, en temps constant : la durée de réponse ne dit rien du jeton.
  const expected = Buffer.from(fingerprint)
  function authorized({ headers: { authorization = '' } }: IncomingMessage) {
    if (!authorization.startsWith('Bearer ')) return false
    const given = Buffer.from(fingerprintOf(authorization.slice('Bearer '.length)))
    // Un fichier « jeton » abîmé à la main n'ouvre rien, mais n'arrête pas les autres coffres.
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  const invitations = new Invitations()
  const transfers = new Map<VaultStorage, number>()

  /** Rend faux si trop d'échanges sont en cours : l'appareil réessaiera. */
  function takePlace(vault: VaultStorage, request: IncomingMessage, response: ServerResponse) {
    const total = [...transfers.values()].reduce((sum, count) => sum + count, 0)
    const count = transfers.get(vault) ?? 0
    if (total >= TRANSFERS_AT_ONCE || count >= TRANSFERS_PER_VAULT) return false
    transfers.set(vault, count + 1)
    response.setTimeout(IDLE_TIMEOUT, () => request.destroy())
    // Jusqu'au dernier octet reçu, et pas seulement jusqu'à la fin de la lecture du disque.
    response.once('close', () => {
      const left = transfers.get(vault)! - 1
      if (left) transfers.set(vault, left)
      else transfers.delete(vault)
    })
    return true
  }

  /** Le coffre que ce jeton ouvre. */
  async function vaultFor(request: IncomingMessage) {
    if (authorized(request)) return storage
    const guestToken = tokenOf(request)
    return guestToken ? guests.find(guestToken) : null
  }

  async function handleInvitation(
    request: IncomingMessage,
    answer: (status: number, body?: Buffer | string) => void,
  ) {
    const token = tokenOf(request)
    if (!token) return answer(401)
    // Prendre l'invitation la supprime : le lien, resté dans une conversation, n'ouvre plus rien.
    if (request.method === 'DELETE') {
      const content = invitations.take(token)
      return content ? answer(200, content) : answer(404)
    }
    if (request.method !== 'POST') return answer(405)
    if (authorized(request) || !(await guests.find(token))) return answer(401)
    const id = fingerprintOf(token)
    // Le coffre de quelqu'un ne se partage pas : seulement ceux créés pour ça.
    if (!(await guests.isShared(id))) return answer(403)
    const content = await readBody(request, LARGEST_INVITATION)
    if (!content) return answer(413)
    if (!content.length) return answer(400)
    return answer(201, invitations.add(id, content))
  }

  /** Un nouveau coffre à partager, pour qui a déjà le sien sur ce serveur. Rend son jeton. */
  async function createShared(request: IncomingMessage) {
    const creator = authorized(request) ? fingerprint : fingerprintOf(tokenOf(request)!)
    if (await guests.isShared(creator)) return null
    return guests.addShared(creator)
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const answer = (status: number, body?: Buffer | string) => response.writeHead(status).end(body)

    response.setHeader('Cache-Control', 'no-store')
    // L'app peut être ouverte depuis n'importe quelle adresse : c'est le jeton qui protège, et aucun
    // cookie n'est en jeu.
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, DELETE')
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, If-Match, If-None-Match',
    )
    response.setHeader('Access-Control-Expose-Headers', 'ETag')

    const path = request.url?.split('?')[0]
    if (path === HEALTH_PATH) return answer(204)
    if (path === INVITATIONS_PATH || path === `${FORMER_GUESTS_PATH}/invitations`) {
      if (request.method === 'OPTIONS') return answer(204)
      return handleInvitation(request, answer)
    }
    if (path !== VAULT_PATH && path !== FORMER_GUESTS_PATH) return answer(404)
    if (request.method === 'OPTIONS') return answer(204)
    const vault = await vaultFor(request)
    if (!vault) return answer(401)
    if (request.method === 'POST') {
      const token = await createShared(request)
      return token ? answer(201, token) : answer(409)
    }
    // Parti pendant la recherche du coffre : « close » est déjà passé, sa place ne serait jamais rendue.
    if (response.destroyed || request.destroyed) return
    if (!takePlace(vault, request, response)) return answer(503)

    if (request.method === 'GET') {
      const content = await vault.read()
      if (!content) return answer(404)
      const etag = etagOf(content)
      response.setHeader('ETag', etag)
      if (request.headers['if-none-match'] === etag) return answer(304)
      response.setHeader('Content-Type', 'application/octet-stream')
      response.setHeader('Content-Length', content.length)
      return answer(200, content)
    }

    if (request.method === 'PUT') {
      const ifMatch = request.headers['if-match']
      // Sans condition, un appareil pourrait en écraser un autre sans le savoir.
      if (!ifMatch && request.headers['if-none-match'] !== '*') return answer(428)
      const bytes = await readBody(request, maxBytes)
      if (!bytes) return answer(413)
      if (!bytes.length) return answer(400)
      const result = await vault.write(bytes, ifMatch ?? null)
      if (!result.written) return answer(412)
      response.setHeader('ETag', result.etag)
      return answer(204)
    }

    response.setHeader('Allow', 'GET, PUT, POST, OPTIONS')
    return answer(405)
  }

  // Node coupe un envoi au bout de cinq minutes : trop court pour un gros coffre sur une connexion
  // lente. Le corps n'est lu qu'après vérification du jeton.
  return createServer({ requestTimeout: 60 * 60_000 }, (request, response) => {
    handle(request, response).catch((error: unknown) => {
      // L'appareil est parti au milieu de l'envoi : rien n'a été écrit, et personne n'écoute plus.
      if (response.destroyed || request.errored) return
      console.error(error)
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC' && !response.headersSent)
        return response.writeHead(507).end()
      if (response.headersSent) response.destroy()
      else response.writeHead(500).end()
    })
  })
}
