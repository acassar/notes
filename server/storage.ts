import { createHash } from 'node:crypto'
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** Les toutes dernières versions, puis une par jour : de quoi rattraper une bêtise vue plus tard. */
const RECENT_VERSIONS = 10
const DAYS_KEPT = 30
const VERSIONS_NEVER_SACRIFICED = 3

export const etagOf = (bytes: Buffer) => `"${createHash('sha256').update(bytes).digest('hex')}"`

/** `expected` : l'ETag que l'appareil a vu, ou null s'il pense qu'il n'y a pas encore de coffre. */
export type WriteResult = { written: true; etag: string } | { written: false }

/**
 * `00000042_2026-12-27T21-00-22.765Z.coffre` : le numéro donne l'ordre, la date ne sert qu'à garder
 * une version par jour. Une horloge déréglée (fréquent sur un Raspberry Pi) ne mélange donc rien.
 */
const versionName = (rank: number, date: Date) =>
  `${String(rank).padStart(8, '0')}_${date.toISOString().replaceAll(':', '-')}.coffre`
const rankOf = (name: string) => Number(name.split('_')[0])
const dayOf = (name: string) => name.split('_')[1]?.slice(0, 10)

/** Parmi des noms de versions, ceux qu'on peut supprimer. */
export function outdated(names: string[]) {
  const newestFirst = names.toSorted().toReversed()
  const kept = new Set(newestFirst.slice(0, RECENT_VERSIONS))
  const days = new Set<string | undefined>()
  for (const name of newestFirst) {
    const day = dayOf(name)
    if (days.has(day) || days.size === DAYS_KEPT) continue
    days.add(day)
    kept.add(name)
  }
  return newestFirst.filter((name) => !kept.has(name))
}

/** Un coffre dans un dossier : `notes.coffre`, et ses versions passées dans `historique/`. */
export class VaultStorage {
  private readonly folder: string
  private readonly current: string
  private readonly history: string
  private readonly maxHistoryBytes: number
  /** La dernière copie rangée, pour ne pas avoir à la relire en entier. */
  private archived: { name: string; etag: string } | null = null
  private queue: Promise<unknown> = Promise.resolve()

  /** `maxHistoryBytes` : place de toutes les versions passées. La dernière reste toujours. */
  constructor(folder: string, maxHistoryBytes = Infinity) {
    this.maxHistoryBytes = maxHistoryBytes
    this.folder = folder
    this.current = join(folder, 'notes.coffre')
    this.history = join(folder, 'historique')
  }

  /** À appeler au démarrage : échoue tout de suite si le dossier n'est pas accessible en écriture. */
  async prepare() {
    // Pas `recursive` : recréer le dossier d'un coffre retiré entre-temps le rouvrirait.
    await mkdir(this.history).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
    })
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
    // Après une purge ou un archivage raté, la version remplacée n'a peut-être pas de copie.
    if (existing) await this.tryToArchive(existing)
    await this.writeMakingRoom(this.current, bytes)
    // Le coffre est en place : un historique en panne ne doit pas faire croire à un échec.
    await this.tryToArchive(bytes)
    return { written: true, etag: etagOf(bytes) }
  }

  private async versions() {
    return (await readdir(this.history)).filter((entry) => entry.endsWith('.coffre')).toSorted()
  }

  private async tryToArchive(bytes: Buffer) {
    await this.archive(bytes).catch((error) => console.error('Historique non tenu :', error))
  }

  private async archive(bytes: Buffer) {
    const latest = (await this.versions()).at(-1)
    const etag = etagOf(bytes)
    if (latest && etag === (await this.etagOfVersion(latest))) return
    const name = versionName(latest ? rankOf(latest) + 1 : 1, new Date())
    await this.writeMakingRoom(join(this.history, name), bytes)
    this.archived = { name, etag }
    for (const old of outdated(await this.versions())) await rm(join(this.history, old))
    await this.makeHistoryFit()
  }

  private async etagOfVersion(name: string) {
    if (this.archived?.name === name) return this.archived.etag
    return etagOf(await readFile(join(this.history, name)))
  }

  /** D'abord les versions intermédiaires d'une même journée, puis les jours les plus anciens. */
  private async makeHistoryFit() {
    if (this.maxHistoryBytes === Infinity) return
    const names = await this.versions()
    const sizes = new Map<string, number>()
    for (const name of names) sizes.set(name, (await stat(join(this.history, name))).size)
    let total = [...sizes.values()].reduce((sum, size) => sum + size, 0)
    const lastOfDay = new Set(new Map(names.map((name) => [dayOf(name), name])).values())
    const expendable = names.slice(0, -1)
    for (const name of [
      ...expendable.filter((name) => !lastOfDay.has(name)),
      ...expendable.filter((name) => lastOfDay.has(name)),
    ]) {
      if (total <= this.maxHistoryBytes) return
      await rm(join(this.history, name))
      total -= sizes.get(name)!
    }
  }

  /**
   * Disque plein : la synchro passe avant l'historique, dont on sacrifie les plus vieilles versions.
   * Jamais les dernières, et jamais pour rien : seulement si la place gagnée suffit.
   */
  private async writeMakingRoom(path: string, bytes: Buffer) {
    try {
      return await this.writeWhole(path, bytes)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOSPC') throw error
      const { bavail, bsize } = await statfs(this.folder)
      let free = bavail * bsize
      const sacrificed: string[] = []
      for (const name of (await this.versions()).slice(0, -VERSIONS_NEVER_SACRIFICED)) {
        if (free > bytes.length + bsize) break
        free += (await stat(join(this.history, name))).size
        sacrificed.push(name)
      }
      if (!sacrificed.length || free <= bytes.length + bsize) throw error
      console.error(`Disque plein : ${sacrificed.length} ancienne(s) version(s) supprimée(s).`)
      for (const name of sacrificed) await rm(join(this.history, name))
      return await this.writeWhole(path, bytes)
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
      await this.syncFolder(dirname(path))
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }

  /** Sans cela, une coupure de courant pourrait annuler un renommage déjà confirmé à l'appareil. */
  private async syncFolder(path: string) {
    try {
      const folder = await open(path)
      await folder.sync().finally(() => folder.close())
    } catch {
      // Certains systèmes ne savent pas le faire sur un dossier : le coffre, lui, est bien écrit.
    }
  }
}
