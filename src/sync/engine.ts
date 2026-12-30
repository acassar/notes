import {
  DamagedDataError,
  isPlain,
  mergeHeaders,
  type VaultHeader,
  type VaultKey,
} from '@/crypto/vault'
import type { Item } from '@/model/items'
import { mergeItems } from '@/model/merge'
import { withoutSharing } from '@/model/sharing'
import {
  CancelledError,
  RemoteChangedError,
  type RemoteVersion,
  type SyncProvider,
} from './provider'
import { decodeVault, encodeVault, readHeader } from './vaultFile'

/** Ce que le moteur a besoin de savoir du coffre ouvert sur cet appareil. */
export interface LocalVault {
  key: VaultKey
  header(): VaultHeader
  /** L'état à l'instant, frappes en cours comprises. */
  items(): ReadonlyMap<string, Item>
  /** Augmente à chaque modification faite ici. */
  revision(): number
  /** `missing` : ceux que la copie distante n'a pas sous cette forme, à lui renvoyer. */
  applyRemote(items: Item[], missing: Item[]): void
  adoptHeader(header: VaultHeader): void
  /** La copie distante contient cet en-tête et ces éléments, tels quels. */
  markSent(header: VaultHeader, items: Item[]): void
  /** Clé d'une ancienne forme de ce coffre, tant que sa copie distante n'a pas été remplacée. */
  previousKey(vaultId: string): VaultKey | undefined
  /** La copie distante est à jour : les anciennes formes ne doivent plus être acceptées. */
  forgetPrevious(): void
}

export class OtherVaultError extends Error {}
/** Le coffre distant a changé de chiffrement depuis un autre appareil. */
export class ReplacedVaultError extends OtherVaultError {}

/** La copie distante est chiffrée, les notes d'ici ne le sont plus : la remplacer l'exposerait. */
export class WouldExposeError extends Error {}

export interface SyncOptions {
  /** Relit tout, même si rien ne semble avoir bougé. */
  full?: boolean
  /**
   * Remplace un contenu abîmé par celui de cet appareil ; les autres y rajouteront ce qu'ils ont de
   * plus à leur tour.
   */
  repair?: boolean
  /** La personne accepte que la copie distante, chiffrée jusqu'ici, devienne lisible. */
  expose?: boolean
}

const MAX_ATTEMPTS = 5

/** Fait converger un coffre local et un coffre distant. */
export class SyncEngine {
  private mayExpose = false
  private cancelled = false
  private known: { version: RemoteVersion; revision: number } | null = null

  constructor(
    private readonly provider: SyncProvider,
    private readonly local: LocalVault,
    /** Vrai dès qu'un coffre a été vu à cet endroit : un vide y est alors une anomalie. */
    private established: boolean,
  ) {}

  async sync({ full, repair = false, expose }: SyncOptions = {}): Promise<void> {
    // Un accord donné vaut aussi pour les nouveaux essais, si le disque ne répond pas tout de suite.
    if (expose) this.mayExpose = true
    if (full || repair) this.known = null
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      try {
        await this.once(repair)
        this.established = true
        this.local.forgetPrevious()
        return
      } catch (error) {
        if (!(error instanceof RemoteChangedError)) throw error
        this.known = null
      }
    }
    throw new RemoteChangedError()
  }

  /** La synchro en cours échoue aussitôt que possible ; ce moteur ne sert plus ensuite. */
  cancel() {
    this.cancelled = true
    this.provider.cancel?.()
  }

  /** Après chaque attente : le coffre a pu se vider entre-temps, il ne faut ni le lire ni l'envoyer. */
  private stopIfCancelled() {
    if (this.cancelled) throw new CancelledError()
  }

  private async once(repair: boolean) {
    const remote = await this.provider.read(this.known?.version)
    this.stopIfCancelled()
    let expected: RemoteVersion | null = null

    if (remote.status === 'empty') {
      if (this.established && !repair) throw new DamagedDataError()
    } else if (remote.status === 'unchanged') {
      if (this.known!.revision === this.local.revision()) return
      expected = this.known!.version
    } else {
      expected = remote.version
      const remoteIsBehind = await this.absorb(remote.bytes, repair)
      if (!remoteIsBehind) {
        this.local.markSent(this.local.header(), [...this.local.items().values()])
        this.known = { version: remote.version, revision: this.local.revision() }
        return
      }
    }

    // La révision est notée avant l'écriture : ce qui est tapé pendant partira au tour suivant.
    const revision = this.local.revision()
    const items = [...this.local.items().values()]
    const header = this.local.header()
    const bytes = await encodeVault(this.local.key, { header, items })
    this.stopIfCancelled()
    this.known = { version: await this.provider.write(bytes, expected), revision }
    this.stopIfCancelled()
    this.local.markSent(header, items)
  }

  private merge(theirs: Item[]) {
    const { changed, remoteIsBehind } = mergeItems(this.local.items(), theirs)
    // La fusion reprend tels quels les éléments distants ; les autres viennent d'un conflit.
    const known = new Set(theirs)
    if (changed.length)
      this.local.applyRemote(
        changed,
        changed.filter((item) => !known.has(item)),
      )
    return remoteIsBehind
  }

  /** Fusionne le contenu distant ici ; dit s'il lui manque quelque chose. */
  private async absorb(bytes: Parameters<typeof decodeVault>[1], repair: boolean) {
    let remote
    try {
      const theirs = readHeader(bytes)
      const ours = this.local.header()
      if (theirs.vaultId !== ours.vaultId) {
        const previous = this.local.previousKey(theirs.vaultId)
        if (previous) {
          if (isPlain(ours) && !isPlain(theirs) && !this.mayExpose) throw new WouldExposeError()
          // L'ancienne forme de ce coffre : on prend ce qu'un autre appareil a pu y ajouter, puis
          // on la remplace.
          const old = await decodeVault(previous, bytes)
          this.stopIfCancelled()
          // Un partage ajouté là-bas entre-temps : sans chiffrement, sa clé serait lisible.
          this.merge(isPlain(this.local.header()) ? withoutSharing(old.items) : old.items)
          // Un coffre a pu rejoindre l'ancienne forme avant qu'elle soit remplacée.
          const now = this.local.header()
          if (old.header.absorbed)
            this.local.adoptHeader(mergeHeaders(now, { ...now, absorbed: old.header.absorbed }))
          return true
        }
        throw theirs.replaces?.includes(ours.vaultId)
          ? new ReplacedVaultError()
          : new OtherVaultError()
      }
      remote = await decodeVault(this.local.key, bytes)
      this.stopIfCancelled()
    } catch (error) {
      // Réparer remplace ce qui est abîmé, pas ce qu'on n'a pas le droit de remplacer.
      const forbidden =
        error instanceof OtherVaultError ||
        error instanceof WouldExposeError ||
        error instanceof CancelledError
      if (repair && !forbidden) return true
      throw error
    }
    // À partir d'ici, plus d'attente : rien ne peut être tapé entre la fusion et l'application.
    const remoteIsBehind = this.merge(remote.items)
    const ours = this.local.header()
    const merged = mergeHeaders(ours, remote.header)
    const isBehind = (header: VaultHeader) =>
      header.updatedAt < merged.updatedAt ||
      (header.absorbed?.length ?? 0) < (merged.absorbed?.length ?? 0)
    if (isBehind(ours)) this.local.adoptHeader(merged)
    return remoteIsBehind || isBehind(remote.header)
  }
}
