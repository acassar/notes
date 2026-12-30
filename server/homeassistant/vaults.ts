/** Les coffres du serveur, vus par la page de l'add-on : celui du propriétaire et ceux des autres. */
import { readdir, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { GuestVaults, type GuestVault } from '../guests.ts'
import {
  createAccess,
  fingerprintOf,
  forgetToken,
  loadAccess,
  prepareAccess,
  type Access,
} from '../token.ts'
import type { Restartable } from './processes.ts'

/** Désigne le coffre du propriétaire ; les autres le sont par leur dossier. */
export const MAIN_VAULT = ''

/**
 * À appeler avant de lancer le serveur. Règle une suppression du coffre principal coupée net : l'ancien
 * lien rouvrirait sinon un coffre vide.
 */
export async function loadMainAccess(folder: string) {
  const access = await loadAccess(folder)
  const guests = new GuestVaults(folder)
  const discarded = await guests.repairMain(access.fingerprint)
  return discarded ? createAccess(folder) : access
}

/** Le jeton, collé seul ou à la fin du lien. */
const tokenIn = (link: string) => link.trim().split('#').at(-1)!

export class Vaults {
  access: Access
  private readonly folder: string
  private readonly guests: GuestVaults
  private readonly server: Restartable

  /** `server` garde le jeton principal en mémoire : il faut le relancer s'il change. */
  constructor(folder: string, access: Access, server: Restartable) {
    this.folder = folder
    this.access = access
    this.guests = new GuestVaults(folder)
    this.server = server
  }

  others() {
    return this.guests.list()
  }

  trash() {
    return this.guests.trash()
  }

  /** Le coffre principal est aussitôt remplacé par un autre, vide, avec un nouveau lien. */
  async discard(folder: string) {
    if (folder !== MAIN_VAULT) return this.guests.discard(folder)
    // Arrêté : un appareil pourrait sinon renvoyer ses notes à la place qu'on vient de vider, et le
    // nouveau lien les ouvrirait. Et ce lien n'est créé qu'une fois les notes parties.
    await this.server.whileStopped(async () => {
      const installNewLink = await prepareAccess(this.folder)
      const { fingerprint, token } = this.access
      await this.guests.discardMain(fingerprint, token === null, async () => {
        this.access = await installNewLink()
      })
    })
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
  async find(
    vault: string,
  ): Promise<Pick<GuestVault, 'name' | 'folder' | 'masked' | 'shared'> | null> {
    if (vault === MAIN_VAULT)
      return { name: '', folder: MAIN_VAULT, masked: this.access.token === null, shared: false }
    return (await this.others()).find(({ folder }) => folder === vault) ?? null
  }

  async renewLink(folder: string) {
    if (folder !== MAIN_VAULT) return this.guests.renew(folder)
    this.access = await createAccess(this.folder)
    this.server.restart()
    return this.access.token!
  }

  /** Le lien principal continue de marcher, mais ni la page ni une sauvegarde ne le donnent plus. */
  async hideLink() {
    this.access = await forgetToken(this.folder, this.access)
  }

  /** Un nouveau lien ouvre le même coffre : une fois l'ancien masqué, il faut le connaître. */
  mayRenew({ folder, masked }: Pick<GuestVault, 'folder' | 'masked'>, currentLink: string) {
    const fingerprint = folder === MAIN_VAULT ? this.access.fingerprint : basename(folder)
    return !masked || fingerprintOf(tokenIn(currentLink)) === fingerprint
  }

  /** Vrai dès qu'un appareil y a envoyé des notes : il connaît donc le lien. */
  mainVaultUsed() {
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
