import type { Bytes } from '@/crypto/bytes'
import {
  ProviderError,
  RemoteChangedError,
  UnreachableError,
  type RemoteState,
  type RemoteVersion,
  type SyncProvider,
} from './provider'

export interface ServerSettings {
  url: string
  token: string
}

/** Le protocole attendu est décrit dans docs/protocole-serveur.md. */
export class ServerProvider implements SyncProvider {
  constructor(private readonly settings: ServerSettings) {}

  private async request(init: RequestInit & { headers: Record<string, string> }) {
    let response: Response
    try {
      response = await fetch(this.settings.url, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${this.settings.token}` },
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(60_000),
      })
    } catch {
      throw new UnreachableError('Serveur injoignable.')
    }
    if (response.status === 401 || response.status === 403)
      throw new ProviderError('Le serveur refuse le jeton.')
    if (response.status >= 500) throw new UnreachableError(`Serveur en panne (${response.status}).`)
    return response
  }

  private version(response: Response): RemoteVersion {
    const etag = response.headers.get('ETag')
    // Sans ETag visible, deux appareils pourraient s'écraser : mieux vaut s'arrêter net.
    if (!etag)
      throw new ProviderError("Le serveur n'expose pas l'en-tête ETag (voir le protocole).")
    return etag
  }

  async read(known?: RemoteVersion): Promise<RemoteState> {
    const response = await this.request({
      method: 'GET',
      headers: known ? { 'If-None-Match': known } : {},
    })
    if (response.status === 304) return { status: 'unchanged' }
    if (response.status === 404) return { status: 'empty' }
    if (response.status !== 200)
      throw new ProviderError(`Réponse inattendue du serveur (${response.status}).`)
    const version = this.version(response)
    return { status: 'data', bytes: new Uint8Array(await response.arrayBuffer()), version }
  }

  async write(bytes: Bytes, expected: RemoteVersion | null): Promise<RemoteVersion> {
    const response = await this.request({
      method: 'PUT',
      headers: {
        'Content-Type': 'application/octet-stream',
        ...(expected ? { 'If-Match': expected } : { 'If-None-Match': '*' }),
      },
      body: bytes,
    })
    if (response.status === 412) throw new RemoteChangedError()
    if (response.status === 413) throw new ProviderError('Coffre trop gros pour le serveur.')
    if (!response.ok) throw new ProviderError(`Réponse inattendue du serveur (${response.status}).`)
    return this.version(response)
  }
}
