/** Le serveur de synchro décrit dans docs/protocole-serveur.md. Il range le coffre sans l'ouvrir. */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { NoRoomError, type GuestVaults } from './guests.ts'
import { clientOf, IDLE_TIMEOUT, Limits, timeFor } from './limits.ts'
import { etagOf, type VaultStorage, type WriteResult } from './storage.ts'

export const VAULT_PATH = '/api/coffre'
/** Un coffre par jeton, pour les personnes inscrites. */
export const GUESTS_PATH = '/api/coffres'
/** Ce que l'app demande pour savoir si elle a un serveur à proposer. */
export const ABOUT_PATH = '/api/serveur'
export const HEALTH_PATH = '/api/sante'

export interface ServerOptions {
  storage: VaultStorage
  token: string
  maxBytes: number
  /** `open` : toute personne qui ouvre l'app peut y créer son coffre. */
  guests?: { vaults: GuestVaults; open: boolean }
}

/** Un coffre précis, une fois le droit d'y accéder vérifié. */
interface Access {
  maxBytes: number
  read(): Promise<Buffer | null>
  write(bytes: Buffer, expected: string | null): Promise<WriteResult>
  /** Rend le statut d'un refus. Demandé avant de garder l'envoi en mémoire, puis avec sa taille. */
  refuse?(expected: string | null, size?: number): number | null
}

const digest = (text: string) => createHash('sha256').update(text).digest()

/** Rend null si le corps dépasse la limite ; on le lit quand même, pour que la réponse arrive. */
async function readBody(request: IncomingMessage, maxBytes: number) {
  let chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size <= maxBytes) chunks.push(chunk)
    else chunks = []
  }
  return size > maxBytes ? null : Buffer.concat(chunks)
}

export function createVaultServer({ storage, token, maxBytes, guests }: ServerOptions) {
  // Comparer des empreintes, en temps constant : la durée de réponse ne dit rien du jeton.
  const expectedAuthorization = digest(`Bearer ${token}`)
  const authorized = (request: IncomingMessage) =>
    timingSafeEqual(digest(request.headers.authorization ?? ''), expectedAuthorization)

  const limits = new Limits(guests?.vaults.maxBytes ?? maxBytes)

  const owner: Access = {
    maxBytes,
    read: () => storage.read(),
    write: (bytes, expected) => storage.write(bytes, expected),
  }

  /** Rend null si ce jeton n'ouvre rien et ne peut rien créer. */
  function guest(request: IncomingMessage): Access | null {
    const { vaults, open } = guests!
    const id = vaults.idOf(request.headers.authorization?.replace(/^Bearer /, '') ?? '')
    if (!id || !(open || vaults.has(id))) return null
    const client = clientOf(request)
    return {
      maxBytes: vaults.maxBytes,
      read: () => vaults.read(id),
      write: async (bytes, expected) => {
        if (vaults.has(id)) return vaults.write(id, bytes, expected)
        // Comptée avant d'écrire : des envois simultanés ne passent pas tous sous la limite.
        limits.countCreation(client)
        let written = false
        try {
          const result = await vaults.write(id, bytes, expected)
          written = result.written
          return result
        } finally {
          if (!written) limits.uncountCreation(client)
        }
      },
      refuse: (expected, size = 1) => {
        // Pour un coffre existant, la place se fait au moment d'écrire.
        if (vaults.has(id)) return null
        if (expected) return 412
        if (!limits.mayCreate(client)) return 429
        return vaults.hasRoomForNew(size) ? null : 507
      },
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const answer = (status: number, body?: Buffer | string) => response.writeHead(status).end(body)

    response.setHeader('Cache-Control', 'no-store')
    // L'app peut être ouverte depuis n'importe quelle adresse : c'est le jeton qui protège, et aucun
    // cookie n'est en jeu.
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT')
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, If-Match, If-None-Match',
    )
    response.setHeader('Access-Control-Expose-Headers', 'ETag')

    const path = request.url?.split('?')[0]
    if (path === HEALTH_PATH) return answer(204)
    if (path === ABOUT_PATH) {
      response.setHeader('Content-Type', 'application/json')
      const about = {
        service: 'notes-sync',
        inscriptions: !!guests?.open,
        complet: !!guests && !guests.vaults.hasRoomForNew(),
      }
      return answer(200, JSON.stringify(about))
    }
    const forGuests = !!guests && path === GUESTS_PATH
    if (path !== VAULT_PATH && !forGuests) return answer(404)
    if (request.method === 'OPTIONS') return answer(204)
    if (!forGuests) return authorized(request) ? serve(owner, request, response) : answer(401)

    const access = guest(request)
    if (!access) return answer(401)
    const client = clientOf(request)
    if (!limits.enter(client)) return answer(429)
    // Jusqu'au dernier octet reçu : le coffre reste en mémoire tant que l'appareil le télécharge.
    const timeout = setTimeout(() => request.destroy(), timeFor(access.maxBytes))
    response.setTimeout(IDLE_TIMEOUT, () => request.destroy())
    response.once('close', () => {
      clearTimeout(timeout)
      limits.leave(client)
    })
    return serve(access, request, response)
  }

  async function serve(vault: Access, request: IncomingMessage, response: ServerResponse) {
    const answer = (status: number, body?: Buffer) => response.writeHead(status).end(body)

    if (request.method === 'GET') {
      const content = await vault.read()
      // Un nouveau coffre serait refusé : le dire avant que la personne ne l'ait préparé.
      if (!content) return answer(vault.refuse?.(null) ?? 404)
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
      const expected = ifMatch ?? null
      const refused = vault.refuse?.(expected)
      if (refused) {
        await readBody(request, 0)
        return answer(refused)
      }
      const bytes = await readBody(request, vault.maxBytes)
      if (!bytes) return answer(413)
      if (!bytes.length) return answer(400)
      const tooMuch = vault.refuse?.(expected, bytes.length)
      if (tooMuch) return answer(tooMuch)
      const result = await vault.write(bytes, expected)
      if (!result.written) return answer(412)
      response.setHeader('ETag', result.etag)
      return answer(204)
    }

    response.setHeader('Allow', 'GET, PUT, OPTIONS')
    return answer(405)
  }

  // Node coupe un envoi au bout de cinq minutes : trop court pour un gros coffre sur une connexion
  // lente. Le corps n'est lu qu'après vérification du jeton.
  return createServer({ requestTimeout: 60 * 60_000 }, (request, response) => {
    handle(request, response).catch((error: unknown) => {
      // L'appareil est parti au milieu de l'envoi : rien n'a été écrit, et personne n'écoute plus.
      if (response.destroyed || request.errored) return
      if (error instanceof NoRoomError) return response.writeHead(507).end()
      console.error(error)
      if (response.headersSent) response.destroy()
      else response.writeHead(500).end()
    })
  })
}
