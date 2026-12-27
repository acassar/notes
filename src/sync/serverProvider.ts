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

/** Une minute pour répondre, plus de quoi transférer le coffre à 1 Mbit/s (125 octets par ms). */
const timeFor = (size: number) => 60_000 + size / 125

/** Le protocole attendu est décrit dans docs/protocole-serveur.md. */
export class ServerProvider implements SyncProvider {
  onContact?: () => void
  private cancelled = false
  private controller: AbortController | null = null

  constructor(private readonly settings: ServerSettings) {}

  cancel() {
    this.cancelled = true
    this.controller?.abort()
  }

  private async request(init: {
    method: string
    headers: Record<string, string>
    body?: Bytes
  }): Promise<{ response: Response; bytes: Bytes }> {
    const controller = new AbortController()
    this.controller = controller
    if (this.cancelled) controller.abort()
    const stopAfter = (delay: number) => setTimeout(() => controller.abort(), delay)
    let timer = stopAfter(timeFor(init.body?.length ?? 0))
    let response: Response
    let bytes: Bytes
    try {
      response = await fetch(this.settings.url, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${this.settings.token}` },
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
      })
      this.onContact?.()
      // La taille à recevoir n'est connue que maintenant.
      clearTimeout(timer)
      timer = stopAfter(timeFor(Number(response.headers.get('Content-Length')) || 0))
      bytes = new Uint8Array(await response.arrayBuffer())
    } catch {
      throw new UnreachableError('Serveur injoignable.')
    } finally {
      clearTimeout(timer)
    }
    if (response.status === 401 || response.status === 403)
      throw new ProviderError('Le serveur refuse le jeton.')
    if (response.status === 503)
      throw new UnreachableError('Le serveur est occupé. Nouvel essai dans un instant.')
    if (response.status === 507) throw new UnreachableError("Le serveur n'a plus de place.")
    if (response.status >= 500) throw new UnreachableError(`Serveur en panne (${response.status}).`)
    return { response, bytes }
  }

  private version(response: Response): RemoteVersion {
    const etag = response.headers.get('ETag')
    // Sans ETag visible, deux appareils pourraient s'écraser : mieux vaut s'arrêter net.
    if (!etag)
      throw new ProviderError("Le serveur n'expose pas l'en-tête ETag (voir le protocole).")
    return etag
  }

  async read(known?: RemoteVersion): Promise<RemoteState> {
    const { response, bytes } = await this.request({
      method: 'GET',
      headers: known ? { 'If-None-Match': known } : {},
    })
    if (response.status === 304) return { status: 'unchanged' }
    if (response.status === 404) return { status: 'empty' }
    if (response.status !== 200)
      throw new ProviderError(`Réponse inattendue du serveur (${response.status}).`)
    const version = this.version(response)
    return { status: 'data', bytes, version }
  }

  async write(bytes: Bytes, expected: RemoteVersion | null): Promise<RemoteVersion> {
    const { response } = await this.request({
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
