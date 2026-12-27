/** Le serveur de synchro décrit dans docs/protocole-serveur.md. Il range le coffre sans l'ouvrir. */
import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { etagOf, type VaultStorage } from './storage.ts'

export const VAULT_PATH = '/api/coffre'
export const HEALTH_PATH = '/api/sante'

export interface ServerOptions {
  storage: VaultStorage
  token: string
  maxBytes: number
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

export function createVaultServer({ storage, token, maxBytes }: ServerOptions) {
  // Comparer des empreintes, en temps constant : la durée de réponse ne dit rien du jeton.
  const expectedAuthorization = digest(`Bearer ${token}`)
  const authorized = (request: IncomingMessage) =>
    timingSafeEqual(digest(request.headers.authorization ?? ''), expectedAuthorization)

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const answer = (status: number, body?: Buffer) => response.writeHead(status).end(body)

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
    if (path !== VAULT_PATH) return answer(404)
    if (request.method === 'OPTIONS') return answer(204)
    if (!authorized(request)) return answer(401)

    if (request.method === 'GET') {
      const vault = await storage.read()
      if (!vault) return answer(404)
      const etag = etagOf(vault)
      response.setHeader('ETag', etag)
      if (request.headers['if-none-match'] === etag) return answer(304)
      response.setHeader('Content-Type', 'application/octet-stream')
      response.setHeader('Content-Length', vault.length)
      return answer(200, vault)
    }

    if (request.method === 'PUT') {
      const ifMatch = request.headers['if-match']
      // Sans condition, un appareil pourrait en écraser un autre sans le savoir.
      if (!ifMatch && request.headers['if-none-match'] !== '*') return answer(428)
      const bytes = await readBody(request, maxBytes)
      if (!bytes) return answer(413)
      if (!bytes.length) return answer(400)
      const result = await storage.write(bytes, ifMatch ?? null)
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
      console.error(error)
      if (response.headersSent) response.destroy()
      else response.writeHead(500).end()
    })
  })
}
