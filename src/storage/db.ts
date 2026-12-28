import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import type { Bytes } from '@/crypto/bytes'
import type { VaultHeader, VaultKey } from '@/crypto/vault'
import type { Passkey } from '@/utils/passkey'

export type StoredTarget =
  | { kind: 'file'; handle: FileSystemFileHandle }
  /** L'adresse et le jeton du serveur, chiffrés avec la clé du coffre. */
  | { kind: 'server'; sealed: Bytes }

export interface PreviousVault {
  vaultId: string
  key: VaultKey
}

/** La clé du coffre, chiffrée par un secret que l'appareil ne rend qu'après l'empreinte. */
export interface Fingerprint extends Passkey {
  vaultId: string
  wrappedKey: Bytes
}

/** De quoi savoir si le changement de phrase ou de chiffrement est parti. */
export type SentHeader = Pick<VaultHeader, 'vaultId' | 'updatedAt'>

interface Meta {
  header: VaultHeader
  deviceId: string
  target: StoredTarget
  /** Dernière synchro réussie avec `target`. */
  lastSync: number
  /** L'en-tête du coffre arrivé dans la copie synchronisée. */
  sentHeader: SentHeader
  /** Présente seulement si on a choisi de rester déverrouillé sur cet appareil. */
  rememberedKey: CryptoKey
  fingerprint: Fingerprint
  /**
   * Après un changement de chiffrement, de quoi lire l'ancienne copie distante avant de la
   * remplacer. Ne contient une vraie clé que si les notes ne sont plus chiffrées.
   */
  previous: PreviousVault[]
}

/** Tout ce qui vient des notes est chiffré avant d'arriver ici, sauf si on a choisi le contraire. */
interface Schema extends DBSchema {
  meta: { key: string; value: unknown }
  items: {
    key: string
    /** `unsent` : modifié ici, et pas encore arrivé dans la copie synchronisée. */
    value: { id: string; sealed: Bytes; unsent?: true }
  }
  history: { key: [string, number]; value: { noteId: string; at: number; sealed: Bytes } }
}

let opening: Promise<IDBPDatabase<Schema>> | undefined

export const database = () =>
  (opening ??= openDB<Schema>('notes', 1, {
    upgrade(db) {
      db.createObjectStore('meta')
      db.createObjectStore('items', { keyPath: 'id' })
      db.createObjectStore('history', { keyPath: ['noteId', 'at'] })
    },
  }))

export const getMeta = async <K extends keyof Meta>(key: K) =>
  (await (await database()).get('meta', key)) as Meta[K] | undefined

export const setMeta = async <K extends keyof Meta>(key: K, value: Meta[K]) =>
  void (await (await database()).put('meta', value, key))

export const deleteMeta = async (key: keyof Meta) => (await database()).delete('meta', key)

export async function eraseEverything() {
  const db = await database()
  const tx = db.transaction(['meta', 'items', 'history'], 'readwrite')
  await Promise.all([
    tx.objectStore('meta').clear(),
    tx.objectStore('items').clear(),
    tx.objectStore('history').clear(),
    tx.done,
  ])
}

/** Toutes les versions d'une note, de la plus ancienne à la plus récente. */
export const historyRange = (noteId: string) =>
  IDBKeyRange.bound([noteId, 0], [noteId, Number.MAX_SAFE_INTEGER])
