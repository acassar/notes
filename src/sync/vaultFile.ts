/**
 * Le coffre en un seul bloc d'octets : c'est ce qu'on écrit dans le fichier du disque réseau, ce
 * qu'on enverra au serveur, et ce que contient une sauvegarde.
 *
 *   ligne 1 : JSON en clair { format, version, header }, de quoi déverrouiller avec la phrase
 *   ensuite : AES-256-GCM( gzip( JSON { header, items } ) )
 *
 * Rien d'autre ne sort en clair, pas même le nombre de notes. Une écriture interrompue se voit à
 * l'ouverture, parce que le chiffrement authentifie le bloc entier.
 */
import { concat, fromUtf8, gunzip, gzip, utf8, type Bytes } from '@/crypto/bytes'
import { DamagedDataError, open, seal, type VaultHeader } from '@/crypto/vault'
import type { Item } from '@/model/items'

const FORMAT = 'notes-coffre'
const VERSION = 1
const NEWLINE = 10

export class NotAVaultError extends Error {}
export class NewerFormatError extends Error {}

export interface VaultContent {
  header: VaultHeader
  items: Item[]
}

export async function encodeVault(key: CryptoKey, content: VaultContent): Promise<Bytes> {
  const first = JSON.stringify({ format: FORMAT, version: VERSION, header: content.header })
  const payload = await gzip(utf8(JSON.stringify(content)))
  return concat(utf8(`${first}\n`), await seal(key, payload, content.header.vaultId))
}

function split(bytes: Bytes): { header: VaultHeader; sealed: Bytes } {
  const end = bytes.indexOf(NEWLINE)
  let first: { format?: string; version?: number; header?: VaultHeader }
  try {
    first = JSON.parse(fromUtf8(bytes.subarray(0, end)))
  } catch {
    throw new NotAVaultError()
  }
  if (end < 0 || first?.format !== FORMAT || !first.header) throw new NotAVaultError()
  if (first.version !== VERSION) throw new NewerFormatError()
  return { header: first.header, sealed: bytes.subarray(end + 1) }
}

export const readHeader = (bytes: Bytes): VaultHeader => split(bytes).header

/** L'en-tête rendu est celui de la partie chiffrée : lui n'a pas pu être falsifié. */
export async function decodeVault(key: CryptoKey, bytes: Bytes): Promise<VaultContent> {
  const { header, sealed } = split(bytes)
  const payload = await open(key, sealed, header.vaultId)
  try {
    return JSON.parse(fromUtf8(await gunzip(payload))) as VaultContent
  } catch {
    throw new DamagedDataError()
  }
}
