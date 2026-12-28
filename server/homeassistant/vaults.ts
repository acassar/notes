/** Les coffres du serveur, vus par la page de l'add-on : celui du propriétaire et ceux des autres. */
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { GuestVaults, type GuestVault } from '../guests.ts'
import { createAccess, fingerprintOf, forgetToken, type Access } from '../token.ts'

/** Désigne le coffre du propriétaire ; les autres le sont par leur dossier. */
export const MAIN_VAULT = ''

/** Le jeton, collé seul ou à la fin du lien. */
const tokenIn = (link: string) => link.trim().split('#').at(-1)!

export class Vaults {
  access: Access
  private readonly folder: string
  private readonly guests: GuestVaults
  private readonly onNewToken: () => void

  /** `onNewToken` : le serveur garde le jeton principal en mémoire, il faut le relancer. */
  constructor(folder: string, access: Access, onNewToken: () => void) {
    this.folder = folder
    this.access = access
    this.guests = new GuestVaults(folder)
    this.onNewToken = onNewToken
  }

  others() {
    return this.guests.list()
  }

  trash() {
    return this.guests.trash()
  }

  discard(folder: string) {
    return this.guests.discard(folder)
  }

  restore(id: string) {
    return this.guests.restore(id)
  }

  erase(id: string) {
    return this.guests.erase(id)
  }

  ageTrash() {
    return this.guests.ageTrash()
  }

  add(name: string) {
    return this.guests.add(name)
  }

  /** Rend null pour un coffre inconnu : `vault` vient d'un formulaire. */
  async find(vault: string): Promise<Pick<GuestVault, 'name' | 'folder'> | null> {
    if (vault === MAIN_VAULT) return { name: '', folder: MAIN_VAULT }
    return (await this.others()).find(({ folder }) => folder === vault) ?? null
  }

  async renewLink(folder: string) {
    if (folder !== MAIN_VAULT) return this.guests.renew(folder)
    this.access = await createAccess(this.folder)
    this.onNewToken()
    return this.access.token!
  }

  /** Le lien principal continue de marcher, mais ni la page ni une sauvegarde ne le donnent plus. */
  async hideLink() {
    this.access = await forgetToken(this.folder, this.access)
  }

  /**
   * Un nouveau lien ouvre le même coffre : une fois l'ancien masqué, il faut le connaître pour en
   * changer. Sauf si le coffre est vide : un lien perdu avant de servir ne doit pas le condamner.
   */
  async mayRenewMain(currentLink: string) {
    if (this.access.token || fingerprintOf(tokenIn(currentLink)) === this.access.fingerprint)
      return true
    return !(await this.mainVaultExists())
  }

  private mainVaultExists() {
    return stat(join(this.folder, 'notes.coffre')).then(
      () => true,
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return false
        throw error
      },
    )
  }

  /** Le coffre actuel reste ; seules ses versions passées disparaissent. */
  async eraseHistory(folder: string) {
    const history = join(this.folder, folder, 'historique')
    const versions = await readdir(history).catch((error: NodeJS.ErrnoException) => {
      // Un coffre où rien n'a encore été envoyé.
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const version of versions) await rm(join(history, version), { force: true })
  }
}
