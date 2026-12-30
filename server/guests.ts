/**
 * Les coffres que la personne qui héberge ouvre à d'autres : un dossier par coffre, dans
 * `coffres/<empreinte de son jeton>`. L'existence du dossier vaut autorisation ; le supprimer la
 * retire. Le jeton lui-même n'est jamais écrit.
 *
 * Un coffre supprimé attend dans `corbeille/<empreinte>` : le déplacer suffit à fermer son lien, et le
 * remettre à sa place le rouvre. À côté, le nom d'un fichier vide, `<empreinte>_<heures>`, dit depuis
 * combien d'heures. Compter plutôt que noter une date évite qu'une horloge déréglée, ou une vieille
 * sauvegarde qu'on restaure, l'efface trop tôt. Le dossier, lui, ne bouge pas : une sauvegarde peut
 * être en train de le copier.
 *
 * Le coffre principal supprimé suit le même chemin, sous l'empreinte de son lien. Restauré, il revient
 * parmi les autres, où ce lien l'ouvre de nouveau, sans avoir à le connaître ici.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { syncFolder, VaultStorage } from './storage.ts'
import { fingerprintOf } from './token.ts'

/** Le temps de changer d'avis avant qu'un coffre supprimé soit effacé. */
export const TRASH_DAYS = 30
const TRASH_HOURS = TRASH_DAYS * 24
const HOUR = 60 * 60_000
const ERASING = '.efface'
const FINGERPRINT = /^[0-9a-f]{64}$/
/** Fichier vide : le lien de ce coffre avait été masqué, et doit rester inconnu de qui l'héberge. */
const MASKED = 'masque'
/** Marque un coffre partagé, créé depuis l'app. Contient l'empreinte du coffre qui l'a demandé. */
const SHARED = 'partage'
/** Chaque coffre peut prendre toute la place prévue : personne ne doit pouvoir remplir le disque. */
export const SHARES_PER_VAULT = 10
const FORMER_MAIN = 'Ancien coffre principal'

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const exists = (path: string) =>
  stat(path).then(
    () => true,
    (error) => {
      if (isMissing(error)) return false
      throw error
    },
  )
const entriesOf = (folder: string) =>
  readdir(folder).catch((error) => {
    if (isMissing(error)) return []
    throw error
  })
/** Les coffres créés depuis l'app par une version précédente n'ont pas de nom. */
const UNNAMED = '(sans nom)'

export interface GuestVault {
  name: string
  folder: string
  /** Null tant que rien n'y a été envoyé. */
  saved: { bytes: number; at: Date } | null
  /** Pour changer son lien, il faut connaître l'actuel. */
  masked: boolean
  /** Créé depuis l'app par un de ses membres. */
  shared: boolean
}

export interface TrashedVault extends Omit<GuestVault, 'folder' | 'masked' | 'shared'> {
  id: string
  /** Quand il sera effacé pour de bon. */
  erasedOn: Date
}

export class GuestVaults {
  private readonly root: string
  private readonly folder: string
  private readonly trashFolder: string
  private readonly maxHistoryBytes?: number
  /** Un seul rangement par coffre : c'est lui qui fait passer les écritures une par une. */
  private readonly opened = new Map<string, Promise<VaultStorage>>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(folder: string, maxHistoryBytes?: number) {
    this.maxHistoryBytes = maxHistoryBytes
    this.root = folder
    this.folder = join(folder, 'coffres')
    this.trashFolder = join(folder, 'corbeille')
  }

  /** Relu à chaque demande : un coffre ajouté ou retiré l'est tout de suite, sans redémarrer. */
  async find(token: string): Promise<VaultStorage | null> {
    const id = fingerprintOf(token)
    const path = join(this.folder, id)
    try {
      await stat(path)
    } catch (error) {
      if (!isMissing(error)) throw error
      this.opened.delete(id)
      return null
    }
    let storage = this.opened.get(id)
    if (!storage) {
      storage = this.open(path)
      this.opened.set(id, storage)
      // Disque en panne, par exemple : la prochaine demande doit pouvoir réessayer.
      storage.catch(() => this.opened.delete(id))
    }
    return storage
  }

  private async open(path: string) {
    const storage = new VaultStorage(path, this.maxHistoryBytes)
    await storage.prepare()
    return storage
  }

  /** Rend le jeton du nouveau coffre, qu'on ne pourra pas relire ensuite. */
  add(name: string) {
    return this.create(name)
  }

  /** Vrai pour un coffre partagé : il n'est à personne, et ne peut pas en créer d'autres. */
  isShared(id: string) {
    return exists(join(this.folder, id, SHARED))
  }

  /**
   * Un coffre partagé, demandé depuis l'app par le coffre `creator` (l'empreinte de son jeton). Le nom
   * que lui donnent ses membres reste dans leurs coffres. Rend null si ce coffre en a déjà trop.
   */
  addShared(creator: string): Promise<string | null> {
    return this.inTurn(async () => {
      const vaults = await this.list()
      const creators = await Promise.all(
        vaults.map(({ folder }) =>
          readFile(join(this.root, folder, SHARED), 'utf8').catch(() => ''),
        ),
      )
      if (creators.filter((id) => id.trim() === creator).length >= SHARES_PER_VAULT) return null
      const owner = vaults.find(({ folder }) => basename(folder) === creator)
      const wanted = owner ? `Partage de ${owner.name}` : 'Partage'
      const taken = new Set(vaults.map(({ name }) => name.toLowerCase()))
      let free = wanted
      for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${wanted} (${n})`
      return this.create(free, creator)
    })
  }

  private async create(name: string, sharedBy?: string) {
    const names = (await this.list()).map((vault) => vault.name.toLowerCase())
    if (names.includes(name.toLowerCase())) throw new Error(`Il y a déjà un coffre « ${name} ».`)
    const token = randomBytes(32).toString('hex')
    const path = join(this.folder, fingerprintOf(token))
    // Préparé à côté puis renommé : une coupure ne laisse pas un coffre ouvert et sans nom.
    const temporary = `${path}.tmp`
    try {
      await mkdir(temporary, { recursive: true })
      await writeFile(join(temporary, 'nom'), `${name}\n`, { flush: true })
      if (sharedBy) await writeFile(join(temporary, SHARED), `${sharedBy}\n`, { flush: true })
      await rename(temporary, path)
    } catch (error) {
      await rm(temporary, { recursive: true, force: true })
      throw error
    }
    return token
  }

  /** Un nouveau jeton pour un coffre de `list` : l'ancien n'ouvre plus rien. */
  async renew(folder: string) {
    const token = randomBytes(32).toString('hex')
    await rename(join(this.folder, basename(folder)), join(this.folder, fingerprintOf(token)))
    return token
  }

  /** Met à la corbeille un coffre de `list`. D'un seul geste : une coupure ne le laisse pas à moitié. */
  discard(folder: string) {
    return this.inTurn(async () => {
      await mkdir(this.trashFolder, { recursive: true })
      const id = basename(folder)
      // Reste d'une restauration coupée net : le délai repart de zéro.
      await this.forgetAge(id)
      await this.move(join(this.folder, id), join(this.trashFolder, id))
    })
  }

  /**
   * Met le coffre principal à la corbeille ; `fingerprint` est celle de son lien, que `replaceLink`
   * remplace à la fin. Le serveur doit être arrêté. Si une étape échoue, tout revient en place ; si
   * tout est coupé net, `repairMain` s'en charge.
   */
  discardMain(fingerprint: string, masked: boolean, replaceLink: () => Promise<void>) {
    return this.inTurn(async () => {
      if (!FINGERPRINT.test(fingerprint)) throw new Error('Fichier « jeton » abîmé.')
      const target = join(this.trashFolder, fingerprint)
      await mkdir(this.trashFolder, { recursive: true })
      await this.forgetAge(fingerprint)
      // Reste d'une suppression ratée : à part, plutôt qu'écrasé.
      if (await exists(target))
        await rename(target, join(this.trashFolder, randomBytes(32).toString('hex')))
      const undo: (() => Promise<void>)[] = [() => rm(target, { recursive: true, force: true })]
      const send = async (entry: string) => {
        const from = join(this.root, entry)
        if (!(await exists(from))) return
        await this.move(from, join(target, entry))
        undo.push(() => this.move(join(target, entry), from))
      }
      try {
        await mkdir(target)
        // Une coupure ne doit pas garder le départ des notes en oubliant leur destination.
        await syncFolder(this.trashFolder)
        await syncFolder(this.root)
        // Avant les notes : à aucun moment elles ne sont là sans leur protection.
        if (masked) await writeFile(join(target, MASKED), '', { flush: true })
        await writeFile(join(target, 'nom'), `${FORMER_MAIN}\n`, { flush: true })
        // Les notes en dernier : tant qu'elles sont là, rien n'est supprimé.
        await send('historique')
        await send('notes.coffre')
        await replaceLink()
      } catch (error) {
        // L'ancien lien rouvrirait sinon un coffre vide, où les appareils renverraient leurs notes.
        for (const step of undo.toReversed()) await step()
        throw error
      }
    })
  }

  /**
   * Au démarrage, avant de lancer le serveur : règle une suppression du coffre principal coupée net.
   * Rend vrai si les notes étaient parties, et qu'il ne manque donc qu'un nouveau lien.
   */
  async repairMain(fingerprint: string) {
    // Un fichier « jeton » abîmé désignerait la corbeille entière.
    if (!FINGERPRINT.test(fingerprint)) return false
    const target = join(this.trashFolder, fingerprint)
    if (!(await exists(target))) return false
    if (await exists(join(target, 'notes.coffre')))
      return !(await exists(join(this.root, 'notes.coffre')))
    try {
      // Le serveur recrée ce dossier en démarrant : s'il manque, c'est que la coupure vient d'avoir lieu.
      const history = join(target, 'historique')
      if ((await exists(history)) && !(await exists(join(this.root, 'historique'))))
        await this.move(history, join(this.root, 'historique'))
      if (!(await entriesOf(history)).length) {
        await rm(target, { recursive: true })
        await this.forgetAge(fingerprint)
      }
    } catch (error) {
      // Le coffre est en place : ce reste ne doit pas empêcher de démarrer.
      console.error('Corbeille :', error)
    }
    return false
  }

  /** Remet un coffre en place, avec le même lien. Rend son nom, changé s'il a été repris. */
  restore(id: string): Promise<string | null> {
    return this.inTurn(async () => {
      const vault = await this.findTrashed(id)
      if (!vault) return null
      const { name } = await this.describe(vault.folder)
      const taken = new Set((await this.list()).map((other) => other.name.toLowerCase()))
      let free = name
      if (name !== UNNAMED)
        for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${name} (${n})`
      const path = join(this.root, vault.folder)
      if (free !== name) {
        // Écrit à côté : sur un disque plein, l'ancien nom reste.
        await writeFile(join(path, 'nom.tmp'), `${free}\n`, { flush: true })
        await rename(join(path, 'nom.tmp'), join(path, 'nom'))
      }
      // L'ancien coffre principal peut y être le premier.
      await mkdir(this.folder, { recursive: true })
      await this.move(path, join(this.folder, id))
      // Le coffre est en place : un reste sans importance ne doit pas faire croire à un échec.
      await this.forgetAge(id).catch((error) => console.error('Corbeille :', error))
      return free
    })
  }

  /** Efface pour de bon, sans attendre la fin du délai. Rend son nom. */
  erase(id: string): Promise<string | null> {
    return this.inTurn(async () => {
      const vault = await this.findTrashed(id)
      if (!vault) return null
      const { name } = await this.describe(vault.folder)
      await this.eraseTrashed(vault.id)
      return name
    })
  }

  /** Les coffres supprimés qu'on peut encore restaurer, le prochain effacé en premier. */
  trash(): Promise<TrashedVault[]> {
    return this.inTurn(async () => {
      const vaults = (await this.trashed()).map(async ({ id, hours, folder }) => {
        const { name, saved } = await this.describe(folder)
        return { id, name, saved, erasedOn: new Date(Date.now() + (TRASH_HOURS - hours) * HOUR) }
      })
      return (await Promise.all(vaults)).toSorted((a, b) => +a.erasedOn - +b.erasedOn)
    })
  }

  /** À appeler chaque heure : vieillit la corbeille, et efface ce qui a passé son délai. */
  ageTrash() {
    return this.inTurn(async () => {
      for (const entry of await entriesOf(this.trashFolder))
        // Effacements coupés net.
        if (entry.endsWith(ERASING))
          await rm(join(this.trashFolder, entry), { recursive: true, force: true }).catch((error) =>
            console.error('Corbeille :', error),
          )
      for (const vault of await this.trashed())
        try {
          const hours = vault.hours + 1
          if (hours >= TRASH_HOURS) await this.eraseTrashed(vault.id)
          else {
            const age = join(this.trashFolder, `${vault.id}_${hours}`)
            if (vault.hours) await rename(join(this.trashFolder, `${vault.id}_${vault.hours}`), age)
            else await writeFile(age, '')
          }
        } catch (error) {
          // Un coffre récalcitrant ne doit pas retenir les autres.
          console.error('Corbeille :', error)
        }
    })
  }

  private async eraseTrashed(id: string) {
    // D'abord renommé : effacé à moitié, il ne doit plus pouvoir être restauré.
    const erasing = join(this.trashFolder, `${id}${ERASING}`)
    await rename(join(this.trashFolder, id), erasing)
    await rm(erasing, { recursive: true, force: true })
    await this.forgetAge(id)
  }

  private async forgetAge(id: string) {
    for (const entry of await entriesOf(this.trashFolder))
      if (entry.startsWith(`${id}_`)) await rm(join(this.trashFolder, entry), { force: true })
  }

  private async findTrashed(id: string) {
    return (await this.trashed()).find((vault) => vault.id === id)
  }

  private async trashed() {
    const entries = await entriesOf(this.trashFolder)
    return entries
      .filter((entry) => FINGERPRINT.test(entry))
      .map((id) => {
        const age = entries.find((entry) => entry.startsWith(`${id}_`))
        return { id, hours: Number(age?.split('_')[1] ?? 0), folder: `corbeille/${id}` }
      })
  }

  private async move(from: string, to: string) {
    await rename(from, to)
    await syncFolder(dirname(to))
    await syncFolder(dirname(from))
  }

  /** La corbeille vieillit pendant qu'on s'en sert : une seule opération à la fois. */
  private inTurn<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation)
    this.queue = result.catch(() => {})
    return result
  }

  async list(): Promise<GuestVault[]> {
    const vaults = (await entriesOf(this.folder))
      .filter((id) => FINGERPRINT.test(id))
      .map((id) => this.describe(`coffres/${id}`))
    return (await Promise.all(vaults)).toSorted((a, b) => a.name.localeCompare(b.name, 'fr'))
  }

  private async describe(folder: string): Promise<GuestVault> {
    const path = join(this.root, folder)
    const [name, file, masked, shared] = await Promise.all([
      readFile(join(path, 'nom'), 'utf8').catch(() => ''),
      stat(join(path, 'notes.coffre')).catch(() => null),
      stat(join(path, MASKED)).then(
        () => true,
        (error) => {
          // Dans le doute, le lien reste protégé.
          return !isMissing(error)
        },
      ),
      exists(join(path, SHARED)),
    ])
    return {
      name: name.trim() || UNNAMED,
      folder,
      saved: file && { bytes: file.size, at: file.mtime },
      masked,
      shared,
    }
  }
}
