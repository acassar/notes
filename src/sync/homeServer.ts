/** Le serveur installé à la même adresse que l'app : celui qu'elle propose d'office. */
import { randomBytes } from '@/crypto/bytes'
import { ProviderError } from './provider'
import type { ServerSettings } from './serverProvider'

const OWNER_PATH = '/api/coffre'
const GUESTS_PATH = '/api/coffres'

export interface HomeServer {
  /** Toute personne peut y créer son coffre. Sinon, il faut le lien de qui l'héberge. */
  open: boolean
  /** Plus de place pour un nouveau coffre. */
  full: boolean
  /** Adresse où créer un coffre, ou celle du coffre unique si le serveur est fermé. */
  url: string
}

/** Rend null s'il n'y a pas de serveur ici, ou s'il ne répond pas. */
export async function findHomeServer(): Promise<HomeServer | null> {
  try {
    const response = await fetch('/api/serveur', {
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(5000),
    })
    // Un hébergement sans serveur peut répondre par la page de l'app : ce n'est pas du JSON.
    const about = (await response.json()) as {
      service?: string
      inscriptions?: boolean
      complet?: boolean
    } | null
    if (!response.ok || about?.service !== 'notes-sync') return null
    const open = about.inscriptions === true
    return {
      open,
      full: about.complet === true,
      url: location.origin + (open ? GUESTS_PATH : OWNER_PATH),
    }
  } catch {
    return null
  }
}

/** Le jeton désigne le coffre et y donne accès : seul le hasard le rend introuvable. */
export const newSettings = (home: HomeServer): ServerSettings => ({
  url: home.url,
  token: [...randomBytes(32)].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
})

export const connectionLink = ({ url, token }: ServerSettings) => `${url}#${token}`

export function isShared(url: string) {
  try {
    return new URL(url).pathname.replace(/\/+$/, '').endsWith(GUESTS_PATH)
  } catch {
    return false
  }
}

export const PLAIN_ON_SHARED =
  "Ce serveur est partagé : il n'accepte que des notes chiffrées. Pour des notes lisibles, débranche-le et utilise ton propre serveur."

/** La personne qui héberge un serveur ouvert à tous ne doit pas pouvoir lire les notes des autres. */
export function refusePlainOnShared({ url }: ServerSettings, encrypted: boolean) {
  if (!encrypted && isShared(url)) throw new ProviderError(PLAIN_ON_SHARED)
}
