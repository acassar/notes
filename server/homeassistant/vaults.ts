/** Les coffres du serveur, vus par la page de l'add-on : celui du propriétaire et ceux des autres. */
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { GuestVaults, type GuestVault } from '../guests.ts'
import { createToken } from '../token.ts'

/** Désigne le coffre du propriétaire ; les autres le sont par leur dossier. */
export const MAIN_VAULT = ''

export class Vaults {
  token: string
  private readonly folder: string
  private readonly guests: GuestVaults
  private readonly onNewToken: () => void

  /** `onNewToken` : le serveur garde le jeton principal en mémoire, il faut le relancer. */
  constructor(folder: string, token: string, onNewToken: () => void) {
    this.folder = folder
    this.token = token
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
    this.token = await createToken(this.folder)
    this.onNewToken()
    return this.token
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
