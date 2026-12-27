/**
 * Les coffres des personnes inscrites : chacune a le sien, dans `coffres/<empreinte de son jeton>`.
 * Le jeton est tiré au hasard par l'app et n'est jamais écrit ici.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { VaultStorage } from './storage.ts'

export interface GuestLimits {
  /** Taille d'un coffre. */
  maxBytes: number
  /** Place de tous les coffres ensemble, historiques compris. */
  totalBytes: number
}

/** Un historique plus court que celui du propriétaire : à 25 Mo le coffre, il prendrait un gigaoctet. */
const KEPT = { recent: 3, days: 7 }
/** Place maximale de l'historique d'un coffre, en nombre de coffres pleins. */
const FULL_VAULTS_IN_HISTORY = 3
/** Au-delà, plus de nouveaux coffres : le reste est réservé à ceux qui existent. */
const SHARE_FOR_NEWCOMERS = 0.8

async function folderSize(folder: string) {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => [])
  const sizes = entries
    .filter((entry) => entry.isFile())
    // Un fichier peut disparaître entre-temps, si un autre envoi range l'historique.
    .map((entry) =>
      stat(join(entry.parentPath, entry.name)).then(
        (s) => s.size,
        () => 0,
      ),
    )
  return (await Promise.all(sizes)).reduce((sum, size) => sum + size, 0)
}

export class NoRoomError extends Error {}

export class GuestVaults {
  readonly maxBytes: number
  private readonly totalBytes: number
  private readonly folder: string
  private readonly sizes = new Map<string, number>()
  /** Octets des envois acceptés mais pas encore mesurés. */
  private pending = 0
  /** Un seul rangement par coffre : c'est lui qui fait passer les écritures une par une. */
  private readonly writers = new Map<string, { storage: VaultStorage; ready: Promise<void> }>()

  constructor(folder: string, { maxBytes, totalBytes }: GuestLimits) {
    this.folder = join(folder, 'coffres')
    this.maxBytes = maxBytes
    this.totalBytes = totalBytes
  }

  /** À appeler au démarrage : mesure la place déjà prise. */
  async prepare() {
    await mkdir(this.folder, { recursive: true })
    for (const id of await readdir(this.folder)) await this.measure(id)
  }

  /** Rend null si le jeton n'a pas la forme de ceux de l'app : un jeton choisi à la main se devine. */
  idOf(token: string) {
    return /^[0-9a-f]{64}$/.test(token) ? createHash('sha256').update(token).digest('hex') : null
  }

  has(id: string) {
    return this.sizes.has(id)
  }

  private used() {
    return [...this.sizes.values()].reduce((sum, size) => sum + size, this.pending)
  }

  hasRoomForNew(bytes = 1) {
    // Deux fois : le coffre, et sa copie dans l'historique.
    return this.used() + 2 * bytes <= this.totalBytes * SHARE_FOR_NEWCOMERS
  }

  read(id: string) {
    return this.storageOf(id).read()
  }

  async write(id: string, bytes: Buffer, expected: string | null) {
    const needed = 2 * bytes.length
    const size = this.sizes.get(id) ?? 0
    const others = this.used() - size
    this.pending += needed
    try {
      const missing = others + needed - this.totalBytes
      // Un coffre qui ne grossit pas passe toujours, en raccourcissant son propre historique.
      if (missing > 0 && !(await this.freeFromOthers(id, missing)) && needed > size)
        throw new NoRoomError()
      const { storage } = await this.writerOf(id)
      storage.historyBytes = Math.min(
        FULL_VAULTS_IN_HISTORY * this.maxBytes,
        this.totalBytes - others - bytes.length,
      )
      try {
        return await storage.write(bytes, expected)
      } finally {
        await this.measure(id)
      }
    } finally {
      this.pending -= needed
    }
  }

  /** Les notes de chacun passent avant les vieilles versions des autres. Rend faux si ça ne suffit pas. */
  private async freeFromOthers(id: string, missing: number) {
    const biggestFirst = [...this.sizes].filter(([other]) => other !== id)
    for (const [other, before] of biggestFirst.toSorted(([, a], [, b]) => b - a)) {
      await (await this.writerOf(other)).storage.shorten(0)
      await this.measure(other)
      missing -= before - (this.sizes.get(other) ?? 0)
      if (missing <= 0) return true
    }
    return false
  }

  private async writerOf(id: string) {
    let writer = this.writers.get(id)
    if (!writer) {
      const storage = this.storageOf(id)
      writer = { storage, ready: storage.prepare() }
      this.writers.set(id, writer)
    }
    try {
      await writer.ready
    } catch (error) {
      // Disque plein, par exemple : le prochain envoi doit pouvoir réessayer.
      this.writers.delete(id)
      throw error
    }
    return writer
  }

  private storageOf(id: string) {
    return new VaultStorage(join(this.folder, id), KEPT)
  }

  private async measure(id: string) {
    const size = await folderSize(join(this.folder, id))
    if (size) this.sizes.set(id, size)
    else this.sizes.delete(id)
  }
}
