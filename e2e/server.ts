/**
 * Le plus petit serveur qui respecte docs/protocole-serveur.md, gardé en mémoire. Il sert aux tests,
 * et de point de départ pour écrire le vrai.
 */
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

export async function startServer(token: string) {
  let vault: Buffer | null = null
  const etag = () => (vault ? `"${createHash('sha256').update(vault).digest('hex')}"` : null)

  const server = createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Methods', 'GET, PUT')
    response.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type, If-Match, If-None-Match',
    )
    response.setHeader('Access-Control-Expose-Headers', 'ETag')
    const answer = (status: number, body?: Buffer) => response.writeHead(status).end(body)

    if (request.method === 'OPTIONS') return answer(204)
    if (request.headers.authorization !== `Bearer ${token}`) return answer(401)

    if (request.method === 'GET') {
      if (!vault) return answer(404)
      response.setHeader('ETag', etag()!)
      return request.headers['if-none-match'] === etag() ? answer(304) : answer(200, vault)
    }
    if (request.method === 'PUT') {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      // Vérifier puis remplacer sans rien attendre entre les deux.
      const free = vault ? request.headers['if-match'] === etag() : !request.headers['if-match']
      if (!free) return answer(412)
      vault = Buffer.concat(chunks)
      response.setHeader('ETag', etag()!)
      return answer(204)
    }
    answer(405)
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/coffre`,
    content: () => vault,
    stop: () => new Promise((resolve) => server.close(resolve)),
  }
}
