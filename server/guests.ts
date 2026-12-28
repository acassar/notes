/**
 * Les coffres que la personne qui héberge ouvre à d'autres : un dossier par coffre, dans
 * `coffres/<empreinte de son jeton>`. L'existence du dossier vaut autorisation ; le supprimer la
 * retire. Le jeton lui-même n'est jamais écrit.
 *
 * Un coffre supprimé attend dans `corbeille/<empreinte>_<heures passées là>` : le déplacer suffit à
 * fermer son lien, et le remettre à sa place le rouvre. Compter les heures plutôt que noter une date
 * évite qu'une horloge déréglée, ou une vieille sauvegarde qu'on restaure, l'efface trop tôt.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { syncFolder, VaultStorage } from './storage.ts'

/** Le temps de changer d'avis avant qu'un coffre supprimé soit effacé. */
export const TRASH_DAYS = 30
const TRASH_HOURS = TRASH_DAYS * 24
const HOUR = 60 * 60_000

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const entriesOf = (folder: string) =>
  readdir(folder).catch((error) => {
    if (isMissing(error)) return []
    throw error
  })
/** Les coffres créés depuis l'app par une version précédente n'ont pas de nom. */
const UNNAMED = '(sans nom)'
const idOf = (token: string) => createHash('sha256').update(token).digest('hex')

export interface GuestVault {
  name: string
  folder: string
  /** Null tant que rien n'y a été envoyé. */
  saved: { bytes: number; at: Date } | null
}

export interface TrashedVault extends Omit<GuestVault, 'folder'> {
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
    const id = idOf(token)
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
  async add(name: string) {
    const names = (await this.list()).map((vault) => vault.name.toLowerCase())
    if (names.includes(name.toLowerCase())) throw new Error(`Il y a déjà un coffre « ${name} ».`)
    const token = randomBytes(32).toString('hex')
    const path = join(this.folder, idOf(token))
    // Préparé à côté puis renommé : une coupure ne laisse pas un coffre ouvert et sans nom.
    const temporary = `${path}.tmp`
    try {
      await mkdir(temporary, { recursive: true })
      await writeFile(join(temporary, 'nom'), `${name}\n`, { flush: true })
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
    await rename(join(this.folder, basename(folder)), join(this.folder, idOf(token)))
    return token
  }

  /** Met à la corbeille un coffre de `list`. D'un seul geste : une coupure ne le laisse pas à moitié. */
  discard(folder: string) {
    return this.inTurn(async () => {
      await mkdir(this.trashFolder, { recursive: true })
      const id = basename(folder)
      await this.move(join(this.folder, id), join(this.trashFolder, `${id}_0`))
    })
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
      await this.move(path, join(this.folder, id))
      return free
    })
  }

  /** Efface pour de bon, sans attendre la fin du délai. Rend son nom. */
  erase(id: string): Promise<string | null> {
    return this.inTurn(async () => {
      const vault = await this.findTrashed(id)
      if (!vault) return null
      const { name } = await this.describe(vault.folder)
      await this.eraseTrashed(vault)
      return name
    })
  }

  /** Les coffres supprimés qu'on peut encore restaurer, le prochain effacé en premier. */
  trash(): Promise<TrashedVault[]> {
    return this.inTurn(async () => {
      const vaults = (await this.trashed())
        .filter(({ hours }) => hours < TRASH_HOURS)
        .map(async ({ id, hours, folder }) => {
          const { name, saved } = await this.describe(folder)
          return { id, name, saved, erasedOn: new Date(Date.now() + (TRASH_HOURS - hours) * HOUR) }
        })
      return (await Promise.all(vaults)).toSorted((a, b) => +a.erasedOn - +b.erasedOn)
    })
  }

  /** À appeler chaque heure : vieillit la corbeille, et efface ce qui a passé son délai. */
  ageTrash() {
    return this.inTurn(async () => {
      for (const vault of await this.trashed())
        try {
          const hours = vault.hours + 1
          if (hours >= TRASH_HOURS) await this.eraseTrashed(vault)
          else
            await rename(
              join(this.root, vault.folder),
              join(this.trashFolder, `${vault.id}_${hours}`),
            )
        } catch (error) {
          // Un coffre récalcitrant ne doit pas retenir les autres.
          console.error('Corbeille :', error)
        }
    })
  }

  private async eraseTrashed({ id, folder }: { id: string; folder: string }) {
    // D'abord marqué comme échu : effacé à moitié, il ne doit plus pouvoir être restauré.
    const expired = join(this.trashFolder, `${id}_${TRASH_HOURS}`)
    await rename(join(this.root, folder), expired)
    await rm(expired, { recursive: true, force: true })
  }

  private async findTrashed(id: string) {
    return (await this.trashed()).find((vault) => vault.id === id && vault.hours < TRASH_HOURS)
  }

  private async trashed() {
    return (await entriesOf(this.trashFolder))
      .filter((entry) => /^[0-9a-f]{64}_\d+$/.test(entry))
      .map((entry) => {
        const [id, hours] = entry.split('_') as [string, string]
        return { id, hours: Number(hours), folder: `corbeille/${entry}` }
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
      .filter((id) => /^[0-9a-f]{64}$/.test(id))
      .map((id) => this.describe(`coffres/${id}`))
    return (await Promise.all(vaults)).toSorted((a, b) => a.name.localeCompare(b.name, 'fr'))
  }

  private async describe(folder: string): Promise<GuestVault> {
    const path = join(this.root, folder)
    const [name, file] = await Promise.all([
      readFile(join(path, 'nom'), 'utf8').catch(() => ''),
      stat(join(path, 'notes.coffre')).catch(() => null),
    ])
    return {
      name: name.trim() || UNNAMED,
      folder,
      saved: file && { bytes: file.size, at: file.mtime },
    }
  }
}
