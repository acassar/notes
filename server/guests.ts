/**
 * Les coffres que la personne qui héberge ouvre à d'autres : un dossier par coffre, dans
 * `coffres/<empreinte de son jeton>`. L'existence du dossier vaut autorisation ; le supprimer la
 * retire. Le jeton lui-même n'est jamais écrit.
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { VaultStorage } from './storage.ts'

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const idOf = (token: string) => createHash('sha256').update(token).digest('hex')

export interface GuestVault {
  name: string
  folder: string
  /** Null tant que rien n'y a été envoyé. */
  saved: { bytes: number; at: Date } | null
}

export class GuestVaults {
  private readonly folder: string
  private readonly maxHistoryBytes?: number
  /** Un seul rangement par coffre : c'est lui qui fait passer les écritures une par une. */
  private readonly opened = new Map<string, Promise<VaultStorage>>()

  constructor(folder: string, maxHistoryBytes?: number) {
    this.maxHistoryBytes = maxHistoryBytes
    this.folder = join(folder, 'coffres')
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

  async list(): Promise<GuestVault[]> {
    const ids = await readdir(this.folder).catch((error) => {
      if (isMissing(error)) return []
      throw error
    })
    const vaults = ids
      .filter((id) => /^[0-9a-f]{64}$/.test(id))
      .map(async (id) => {
        const path = join(this.folder, id)
        const [name, file] = await Promise.all([
          // Les coffres créés depuis l'app par une version précédente n'ont pas de nom.
          readFile(join(path, 'nom'), 'utf8').catch(() => ''),
          stat(join(path, 'notes.coffre')).catch(() => null),
        ])
        return {
          name: name.trim() || '(sans nom)',
          folder: `coffres/${id}`,
          saved: file && { bytes: file.size, at: file.mtime },
        }
      })
    return (await Promise.all(vaults)).toSorted((a, b) => a.name.localeCompare(b.name, 'fr'))
  }
}
