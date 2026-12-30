/**
 * Créer un coffre partagé et y inviter quelqu'un (voir docs/protocole-serveur.md).
 *
 * L'invitation est un lien vers l'app : `…/rejoindre#…`. Le navigateur n'envoie jamais ce qui
 * suit le « # ». Le code permet de prendre une seule fois, sur le serveur, les
 * accès du partage, chiffrés avec la clé, que seul le lien contient.
 */
import { fromBase64, fromUtf8, randomBytes, toBase64, utf8, type Bytes } from '@/crypto/bytes'
import { invitationKey, open, seal } from '@/crypto/vault'
import type { Share } from '@/model/items'
import { ProviderError, UnreachableError } from './provider'
import type { ServerSettings } from './serverProvider'

export type ShareAccess = Pick<Share, 'token' | 'secret'>

export interface Invitation {
  url: string
  code: string
  key: string
  name: string
}

export const JOIN_PATH = '/rejoindre'
const CONTEXT = 'invitation'
const KEY_LENGTH = 32
const TIMEOUT = 30_000

export const looksLikeInvitation = (text: string) => text.includes(`${JOIN_PATH}#`)

/** Sans aucun caractère spécial : ni une messagerie, ni le routeur ne peuvent l'abîmer. */
function writeLink(invitation: Invitation): string {
  const packed = toBase64(utf8(JSON.stringify(invitation)))
  const safe = packed.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  return `${location.origin}${JOIN_PATH}#${safe}`
}

/** Rend null si ce n'est pas une invitation, ou si elle est incomplète. */
export function readInvitation(link: string): Invitation | null {
  if (!looksLikeInvitation(link)) return null
  const packed = link.trim().split('#')[1]!.replaceAll('-', '+').replaceAll('_', '/')
  try {
    const { url, code, key, name } = JSON.parse(fromUtf8(fromBase64(packed))) as Invitation
    // Vérifié ici : une fois prise sur le serveur, elle serait perdue.
    const complete = /^https?:\/\//.test(url) && URL.canParse(url) && code
    if (!complete || fromBase64(key).length !== KEY_LENGTH) return null
    return { url, code, key, name: String(name || 'Partage') }
  } catch {
    return null
  }
}

async function request(method: string, url: string, token: string, body?: Bytes) {
  try {
    const response = await fetch(url, {
      method,
      body,
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(TIMEOUT),
    })
    return { status: response.status, bytes: new Uint8Array(await response.arrayBuffer()) }
  } catch {
    throw new UnreachableError('Serveur injoignable.')
  }
}

const TOO_OLD = [404, 405, 501]
const outdated = () =>
  new ProviderError('Ce serveur ne sait pas encore gérer les partages. Il faut le mettre à jour.')

function refuse(status: number): never {
  if (status === 401 || status === 403) throw new ProviderError('Le serveur refuse le jeton.')
  if (status >= 500) throw new UnreachableError(`Serveur en panne (${status}).`)
  throw new ProviderError(`Réponse inattendue du serveur (${status}).`)
}

/** Demande un coffre vide au serveur, et rend son jeton. Le serveur n'apprend pas son nom. */
export async function requestSharedVault({ url, token }: ServerSettings): Promise<string> {
  const { status, bytes } = await request('POST', url, token)
  if (status === 201) return fromUtf8(bytes)
  if (TOO_OLD.includes(status)) throw outdated()
  if (status === 409)
    throw new ProviderError('Ce serveur ne te laisse pas créer un partage de plus.')
  return refuse(status)
}

export async function createInvitation({ url, token, secret, name }: Share): Promise<string> {
  const key = randomBytes(KEY_LENGTH)
  const access: ShareAccess = { token, secret }
  const sealed = await seal(await invitationKey(key), utf8(JSON.stringify(access)), CONTEXT)
  const { status, bytes } = await request('POST', `${url}/invitations`, token, sealed)
  if (TOO_OLD.includes(status)) throw outdated()
  if (status !== 201) refuse(status)
  return writeLink({ url, code: fromUtf8(bytes), key: toBase64(key), name })
}

/** Le serveur l'oublie aussitôt : elle ne pourra pas resservir. */
export async function takeInvitation({ url, code, key }: Invitation): Promise<ShareAccess> {
  const { status, bytes } = await request('DELETE', `${url}/invitations`, code)
  if (status === 404)
    throw new ProviderError('Cette invitation a déjà servi ou a expiré. Demandes-en une autre.')
  if (status !== 200) refuse(status)
  const opened = await open(await invitationKey(fromBase64(key)), bytes, CONTEXT).catch(() => {
    throw new ProviderError("Ce lien d'invitation est abîmé. Demandes-en un autre.")
  })
  return JSON.parse(fromUtf8(opened)) as ShareAccess
}
