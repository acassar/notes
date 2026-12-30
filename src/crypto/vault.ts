/**
 * Chiffrement du coffre.
 *
 * Une clé maîtresse aléatoire (AES-256-GCM) chiffre toutes les notes. Elle est elle-même chiffrée
 * deux fois dans l'en-tête : par une clé dérivée de la phrase secrète (Argon2id), et par une clé
 * dérivée de la clé de secours (HKDF). Changer de phrase ne rechiffre donc que l'en-tête.
 *
 * On peut aussi choisir de ne rien chiffrer. Ce choix a sa propre valeur, NO_ENCRYPTION, à la place
 * de la clé : une clé absente par erreur fait échouer l'écriture au lieu de laisser passer du clair.
 */
import { argon2id } from 'hash-wasm'
import { concat, fromBase64, randomBytes, toBase64, utf8, type Bytes } from './bytes'
import { createRecoveryKey, normalizeRecoveryKey } from './recoveryKey'

interface HeaderBase {
  vaultId: string
  /** Change avec la phrase secrète : l'en-tête le plus récent l'emporte à la synchro. */
  updatedAt: number
  /** Coffres dont celui-ci a pris la suite : les appareils restés sur eux savent quoi dire. */
  replaces?: string[]
  /** Coffres dont les notes ont rejoint celui-ci : leurs autres appareils peuvent suivre. */
  absorbed?: string[]
}

export interface PlainHeader extends HeaderBase {
  encrypted: false
}

export interface EncryptedHeader extends HeaderBase {
  encrypted?: true
  kdf: { name: 'argon2id'; salt: string; memoryKiB: number; passes: number }
  wrappedKey: string
  recoveryWrappedKey: string
}

export type VaultHeader = EncryptedHeader | PlainHeader

/** Deux en-têtes du même coffre : la phrase la plus récente, et tous les coffres qui l'ont rejoint. */
export function mergeHeaders(a: VaultHeader, b: VaultHeader): VaultHeader {
  const newest = b.updatedAt > a.updatedAt ? b : a
  const absorbed = [...new Set([...(a.absorbed ?? []), ...(b.absorbed ?? [])])].sort()
  return absorbed.length ? { ...newest, absorbed } : newest
}

export const NO_ENCRYPTION = 'aucun-chiffrement'
export type VaultKey = CryptoKey | typeof NO_ENCRYPTION

export const isPlain = (header: VaultHeader): header is PlainHeader => header.encrypted === false

export class WrongSecretError extends Error {}
export class DamagedDataError extends Error {}

const IV_LENGTH = 12
export const MIN_PASSPHRASE_LENGTH = 10
const KDF_DEFAULTS = { memoryKiB: 64 * 1024, passes: 3 }

export async function seal(key: VaultKey, plain: Bytes, context: string): Promise<Bytes> {
  if (key === NO_ENCRYPTION) return plain
  const iv = randomBytes(IV_LENGTH)
  const params = { name: 'AES-GCM', iv, additionalData: utf8(context) }
  return concat(iv, new Uint8Array(await crypto.subtle.encrypt(params, key, plain)))
}

/** `context` doit être celui du chiffrement : un bloc déplacé ailleurs ne s'ouvre pas. */
export async function open(key: VaultKey, sealed: Bytes, context: string): Promise<Bytes> {
  if (key === NO_ENCRYPTION) return sealed
  const params = {
    name: 'AES-GCM',
    iv: sealed.subarray(0, IV_LENGTH),
    additionalData: utf8(context),
  }
  try {
    return new Uint8Array(await crypto.subtle.decrypt(params, key, sealed.subarray(IV_LENGTH)))
  } catch {
    throw new DamagedDataError('Données illisibles : abîmées, ou chiffrées avec une autre clé.')
  }
}

const importAes = (raw: Bytes) =>
  // Non extractible : même la page ne peut pas relire la clé une fois importée.
  crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

async function keyFromPassphrase(
  passphrase: string,
  kdf: EncryptedHeader['kdf'],
): Promise<CryptoKey> {
  // L'en-tête vient d'un fichier : on refuse les réglages absurdes avant d'allouer la mémoire.
  if (kdf.name !== 'argon2id' || kdf.memoryKiB > 1024 * 1024 || kdf.passes > 20)
    throw new DamagedDataError('Réglages de chiffrement inconnus.')
  const raw = await argon2id({
    // Un même « é » peut être codé de deux façons selon le clavier.
    password: passphrase.normalize('NFKC'),
    salt: fromBase64(kdf.salt),
    memorySize: kdf.memoryKiB,
    iterations: kdf.passes,
    parallelism: 1,
    hashLength: 32,
    outputType: 'binary',
  })
  return importAes(raw as Bytes)
}

/** Pour un secret déjà impossible à deviner, contrairement à une phrase. */
async function keyFromSecret(secret: Bytes, vaultId: string, use: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: utf8(vaultId), info: utf8(use) },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

const keyFromRecovery = (normalizedKey: string, vaultId: string) =>
  keyFromSecret(utf8(normalizedKey), vaultId, 'notes/secours')

async function wrapWithPassphrase(master: Bytes, passphrase: string, vaultId: string) {
  const kdf = { name: 'argon2id' as const, salt: toBase64(randomBytes(16)), ...KDF_DEFAULTS }
  const key = await keyFromPassphrase(passphrase, kdf)
  return { kdf, wrappedKey: toBase64(await seal(key, master, `${vaultId}/phrase`)) }
}

async function unwrap(key: CryptoKey, wrapped: Bytes, context: string): Promise<Bytes> {
  try {
    return await open(key, wrapped, context)
  } catch {
    throw new WrongSecretError()
  }
}

const masterFromPassphrase = async (header: EncryptedHeader, passphrase: string) =>
  unwrap(
    await keyFromPassphrase(passphrase, header.kdf),
    fromBase64(header.wrappedKey),
    `${header.vaultId}/phrase`,
  )

export async function createVault(passphrase: string) {
  const vaultId = crypto.randomUUID()
  const master = randomBytes(32)
  const recoveryKey = createRecoveryKey()
  const recovery = await keyFromRecovery(normalizeRecoveryKey(recoveryKey)!, vaultId)
  const header: EncryptedHeader = {
    vaultId,
    updatedAt: Date.now(),
    ...(await wrapWithPassphrase(master, passphrase, vaultId)),
    recoveryWrappedKey: toBase64(await seal(recovery, master, `${vaultId}/secours`)),
  }
  return { header, key: await importAes(master), recoveryKey }
}

export const createPlainHeader = (): PlainHeader => ({
  vaultId: crypto.randomUUID(),
  updatedAt: Date.now(),
  encrypted: false,
})

export const unlockVault = async (
  header: EncryptedHeader,
  passphrase: string,
): Promise<CryptoKey> => importAes(await masterFromPassphrase(header, passphrase))

const keyFromDevice = (secret: Bytes, vaultId: string) =>
  keyFromSecret(secret, vaultId, 'notes/empreinte')

/**
 * Vérifie la phrase, puis rend de quoi chiffrer la clé maîtresse avec un secret tenu par l'appareil.
 * Le résultat reste sur cet appareil, jamais dans l'en-tête : il ne doit pas voyager avec le coffre.
 */
export async function prepareDeviceKey(header: EncryptedHeader, passphrase: string) {
  const master = await masterFromPassphrase(header, passphrase)
  return async (secret: Bytes) =>
    seal(await keyFromDevice(secret, header.vaultId), master, `${header.vaultId}/empreinte`)
}

export async function unlockWithDevice(vaultId: string, wrapped: Bytes, secret: Bytes) {
  const key = await keyFromDevice(secret, vaultId)
  return importAes(await unwrap(key, wrapped, `${vaultId}/empreinte`))
}

export async function changePassphrase(
  header: EncryptedHeader,
  current: string,
  next: string,
): Promise<EncryptedHeader> {
  const master = await masterFromPassphrase(header, current)
  return {
    ...header,
    updatedAt: Date.now(),
    ...(await wrapWithPassphrase(master, next, header.vaultId)),
  }
}

async function masterFromRecovery(header: EncryptedHeader, typedKey: string) {
  const normalized = normalizeRecoveryKey(typedKey)
  if (!normalized) throw new WrongSecretError()
  const recovery = await keyFromRecovery(normalized, header.vaultId)
  return unwrap(recovery, fromBase64(header.recoveryWrappedKey), `${header.vaultId}/secours`)
}

/** Un coffre partagé n'a pas de phrase à retenir : l'invitation contient sa clé de secours. */
export async function createSharedVault() {
  const { header, key, recoveryKey } = await createVault(toBase64(randomBytes(32)))
  return { header, key, secret: recoveryKey }
}

export const openSharedVault = async (header: EncryptedHeader, secret: string) =>
  importAes(await masterFromRecovery(header, secret))

/** Chiffre les accès d'un partage le temps d'une invitation ; `secret` ne va jamais au serveur. */
export const invitationKey = (secret: Bytes) => keyFromSecret(secret, '', 'notes/invitation')

/** Phrase oubliée : la clé de secours ouvre le coffre et impose une nouvelle phrase. */
export async function recoverVault(header: EncryptedHeader, typedKey: string, next: string) {
  const master = await masterFromRecovery(header, typedKey)
  const wrapped = await wrapWithPassphrase(master, next, header.vaultId)
  return { header: { ...header, updatedAt: Date.now(), ...wrapped }, key: await importAes(master) }
}
