import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

/** Les toutes dernières versions, puis une par jour : de quoi rattraper une bêtise vue plus tard. */
const RECENT_VERSIONS = 10
const DAYS_KEPT = 30

export const etagOf = (bytes: Buffer) => `"${createHash('sha256').update(bytes).digest('hex')}"`

/** `expected` : l'ETag que l'appareil a vu, ou null s'il pense qu'il n'y a pas encore de coffre. */
export type WriteResult = { written: true; etag: string } | { written: false }

/** Parmi des noms qui commencent par leur date ISO, ceux qu'on peut supprimer. */
export function outdated(names: string[]) {
  const newestFirst = names.toSorted().toReversed()
  const kept = new Set(newestFirst.slice(0, RECENT_VERSIONS))
  const lastOfDay = new Map<string, string>()
  for (const name of newestFirst) {
    const day = name.slice(0, 10)
    if (!lastOfDay.has(day)) lastOfDay.set(day, name)
  }
  for (const name of [...lastOfDay.values()].slice(0, DAYS_KEPT)) kept.add(name)
  return newestFirst.filter((name) => !kept.has(name))
}

/** `2026-12-27T21-00-22.765Z.coffre` : trié par nom, donc par date, et valable sur tout système. */
const versionName = (time: number) => `${new Date(time).toISOString().replaceAll(':', '-')}.coffre`
const versionTime = (name: string) =>
  Date.parse(name.slice(0, -'.coffre'.length).replace(/T(\d\d)-(\d\d)-/, 'T$1:$2:'))

/** Un coffre dans un dossier : `notes.coffre`, et ses versions passées dans `historique/`. */
export class VaultStorage {
  private readonly folder: string
  private readonly current: string
  private readonly history: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(folder: string) {
    this.folder = folder
    this.current = join(folder, 'notes.coffre')
    this.history = join(folder, 'historique')
  }

  /** À appeler au démarrage : échoue tout de suite si le dossier n'est pas accessible en écriture. */
  async prepare() {
    await mkdir(this.history, { recursive: true })
    const probe = join(this.folder, '.essai')
    await (await open(probe, 'w')).close()
    await rm(probe)
    // Restes d'une écriture coupée net.
    for (const parent of [this.folder, this.history])
      for (const entry of await readdir(parent))
        if (entry.endsWith('.tmp')) await rm(join(parent, entry), { force: true })
  }

  async read(): Promise<Buffer | null> {
    try {
      return await readFile(this.current)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  /** Vérifie et remplace d'un seul tenant : les écritures passent une par une. */
  write(bytes: Buffer, expected: string | null): Promise<WriteResult> {
    const result = this.queue.then(() => this.replace(bytes, expected))
    this.queue = result.catch(() => {})
    return result
  }

  private async replace(bytes: Buffer, expected: string | null): Promise<WriteResult> {
    const existing = await this.read()
    if ((existing ? etagOf(existing) : null) !== expected) return { written: false }
    await this.writeWhole(this.current, bytes)
    // Le coffre est en place : un historique en panne ne doit pas faire croire à un échec.
    await this.archive(bytes).catch((error) => console.error('Historique non tenu :', error))
    return { written: true, etag: etagOf(bytes) }
  }

  private async versions() {
    return (await readdir(this.history)).filter((entry) => entry.endsWith('.coffre')).toSorted()
  }

  private async archive(bytes: Buffer) {
    // Si l'horloge a reculé, la nouvelle version reste la dernière : sinon elle serait la première
    // supprimée.
    const latest = versionTime((await this.versions()).at(-1) ?? '') || 0
    const name = versionName(Math.max(Date.now(), latest + 1))
    try {
      await this.writeWhole(join(this.history, name), bytes)
    } finally {
      // Même après un échec : sur un disque plein, c'est ce qui libère de la place.
      for (const old of outdated(await this.versions())) await rm(join(this.history, old))
    }
  }

  /** Écrit à côté puis renomme : après une coupure, on a l'ancien ou le nouveau, jamais un bout. */
  private async writeWhole(path: string, bytes: Buffer) {
    const temporary = `${path}.tmp`
    try {
      const file = await open(temporary, 'w', 0o600)
      try {
        await file.writeFile(bytes)
        await file.sync()
      } finally {
        await file.close()
      }
      await rename(temporary, path)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }
}
