/**
 * Le coffre en un seul bloc d'octets : c'est ce qu'on écrit dans le fichier du disque réseau, ce
 * qu'on enverra au serveur, et ce que contient une sauvegarde.
 *
 * Version 1, chiffrée :
 *   ligne 1 : JSON en clair { format, version, header }, de quoi déverrouiller avec la phrase
 *   ensuite : AES-256-GCM( gzip( JSON { header, items } ) )
 * Rien d'autre ne sort en clair, pas même le nombre de notes. Une écriture interrompue se voit à
 * l'ouverture, parce que le chiffrement authentifie le bloc entier.
 *
 * Version 2, sans chiffrement :
 *   ligne 1 : la même, plus l'empreinte SHA-256 de la suite, pour repérer une écriture interrompue
 *   ensuite : JSON { header, items }, lisible avec n'importe quel éditeur de texte
 *
 * Version 3 : comme la 1, avec des notes partagées ou des partages. Une app plus ancienne fusionnerait
 * mal ces notes : elle doit refuser ce coffre, et se mettre à jour. Les autres restent en version 1.
 */
import { concat, fromUtf8, gunzip, gzip, sha256, utf8, type Bytes } from '@/crypto/bytes'
import {
  DamagedDataError,
  isPlain,
  NO_ENCRYPTION,
  open,
  seal,
  type VaultHeader,
  type VaultKey,
} from '@/crypto/vault'
import type { Item } from '@/model/items'

const FORMAT = 'notes-coffre'
const ENCRYPTED = 1
const PLAIN = 2
const ENCRYPTED_SHARING = 3
const NEWLINE = 10

export class NotAVaultError extends Error {}
export class NewerFormatError extends Error {}

export interface VaultContent {
  header: VaultHeader
  items: Item[]
}

const firstLine = (fields: object) => utf8(`${JSON.stringify({ format: FORMAT, ...fields })}\n`)

const usesSharing = (item: Item) => item.type === 'share' || 'share' in item

export async function encodeVault(key: VaultKey, content: VaultContent): Promise<Bytes> {
  const { header } = content
  // La clé et l'en-tête doivent dire la même chose, sinon on écrirait en clair sans le vouloir.
  if ((key === NO_ENCRYPTION) !== isPlain(header)) throw new Error('Clé et coffre incohérents')
  if (key === NO_ENCRYPTION && content.items.some(({ type }) => type === 'share'))
    throw new Error('Les accès d’un partage ne s’écrivent pas en clair')
  const json = utf8(JSON.stringify(content))
  if (key === NO_ENCRYPTION)
    return concat(firstLine({ version: PLAIN, header, sha256: await sha256(json) }), json)
  const version = content.items.some(usesSharing) ? ENCRYPTED_SHARING : ENCRYPTED
  return concat(firstLine({ version, header }), await seal(key, await gzip(json), header.vaultId))
}

interface FirstLine {
  format: string
  version: number
  header: VaultHeader
  sha256?: string
}

function split(bytes: Bytes): { first: FirstLine; body: Bytes } {
  const end = bytes.indexOf(NEWLINE)
  let first: Partial<FirstLine>
  try {
    first = JSON.parse(fromUtf8(bytes.subarray(0, end)))
  } catch {
    throw new NotAVaultError()
  }
  if (end < 0 || first?.format !== FORMAT || !first.header) throw new NotAVaultError()
  if (![ENCRYPTED, PLAIN, ENCRYPTED_SHARING].includes(first.version!)) throw new NewerFormatError()
  if ((first.version === PLAIN) !== isPlain(first.header)) throw new DamagedDataError()
  return { first: first as FirstLine, body: bytes.subarray(end + 1) }
}

export const readHeader = (bytes: Bytes): VaultHeader => split(bytes).first.header

/** Chiffré, l'en-tête rendu est celui de la partie chiffrée : lui n'a pas pu être falsifié. */
export async function decodeVault(key: VaultKey, bytes: Bytes): Promise<VaultContent> {
  const { first, body } = split(bytes)
  // Un coffre chiffré ne se laisse pas remplacer par une version en clair déposée à sa place.
  if ((key === NO_ENCRYPTION) !== isPlain(first.header)) throw new DamagedDataError()
  if (key === NO_ENCRYPTION && (await sha256(body)) !== first.sha256) throw new DamagedDataError()
  const opened = await open(key, body, first.header.vaultId)
  let content: VaultContent
  try {
    const json = key === NO_ENCRYPTION ? opened : await gunzip(opened)
    content = JSON.parse(fromUtf8(json)) as VaultContent
  } catch {
    throw new DamagedDataError()
  }
  // Cet en-tête sera adopté tel quel : il doit désigner le même coffre, chiffré de la même façon.
  const { header } = content
  if (header?.vaultId !== first.header.vaultId || isPlain(header) !== isPlain(first.header))
    throw new DamagedDataError()
  return content
}
