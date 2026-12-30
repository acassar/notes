/**
 * Les invitations à un coffre partagé. Chacune ne sert qu'une fois, et un jour au plus.
 *
 * Leur contenu est chiffré par l'app, avec une clé que le serveur ne reçoit pas. Elles restent en
 * mémoire : un redémarrage les annule, et aucune sauvegarde n'en garde.
 */
import { randomBytes } from 'node:crypto'
import { fingerprintOf } from './token.ts'

export const INVITATION_HOURS = 24
export const LARGEST_INVITATION = 4096
const AT_ONCE = 20

interface Invitation {
  /** Empreinte du jeton du coffre partagé. */
  share: string
  content: Buffer
  expires: number
}

export class Invitations {
  private readonly pending = new Map<string, Invitation>()

  /** Rend de quoi la prendre. Au-delà de la limite, la plus ancienne de ce partage est annulée. */
  add(share: string, content: Buffer) {
    for (const [id, { expires }] of this.pending) if (expires <= Date.now()) this.pending.delete(id)
    const same = [...this.pending].filter(([, other]) => other.share === share)
    if (same.length >= AT_ONCE) this.pending.delete(same[0]![0])
    const code = randomBytes(32).toString('hex')
    const expires = Date.now() + INVITATION_HOURS * 60 * 60_000
    this.pending.set(fingerprintOf(code), { share, content, expires })
    return code
  }

  take(code: string) {
    const id = fingerprintOf(code)
    const found = this.pending.get(id)
    this.pending.delete(id)
    return found && found.expires > Date.now() ? found.content : null
  }
}
