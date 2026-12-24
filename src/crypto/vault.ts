/**
 * Chiffrement du coffre.
 *
 * Une clé maîtresse aléatoire (AES-256-GCM) chiffre toutes les notes. Elle est elle-même chiffrée
 * deux fois dans l'en-tête : par une clé dérivée de la phrase secrète (Argon2id), et par une clé
 * dérivée de la clé de secours (HKDF). Changer de phrase ne rechiffre donc que l'en-tête.
 */
import { argon2id } from 'hash-wasm'
import { concat, fromBase64, randomBytes, toBase64, utf8, type Bytes } from './bytes'
import { createRecoveryKey, normalizeRecoveryKey } from './recoveryKey'

export interface VaultHeader {
  vaultId: string
  /** Change avec la phrase secrète : l'en-tête le plus récent l'emporte à la synchro. */
  updatedAt: number
  kdf: { name: 'argon2id'; salt: string; memoryKiB: number; passes: number }
  wrappedKey: string
  recoveryWrappedKey: string
}

export class WrongSecretError extends Error {}
export class DamagedDataError extends Error {}

const IV_LENGTH = 12
export const MIN_PASSPHRASE_LENGTH = 10
const KDF_DEFAULTS = { memoryKiB: 64 * 1024, passes: 3 }

export async function seal(key: CryptoKey, plain: Bytes, context: string): Promise<Bytes> {
  const iv = randomBytes(IV_LENGTH)
  const params = { name: 'AES-GCM', iv, additionalData: utf8(context) }
  return concat(iv, new Uint8Array(await crypto.subtle.encrypt(params, key, plain)))
}

/** `context` doit être celui du chiffrement : un bloc déplacé ailleurs ne s'ouvre pas. */
export async function open(key: CryptoKey, sealed: Bytes, context: string): Promise<Bytes> {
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

async function keyFromPassphrase(passphrase: string, kdf: VaultHeader['kdf']): Promise<CryptoKey> {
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

async function keyFromRecovery(normalizedKey: string, vaultId: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', utf8(normalizedKey), 'HKDF', false, [
    'deriveKey',
  ])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: utf8(vaultId), info: utf8('notes/secours') },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

async function wrapWithPassphrase(master: Bytes, passphrase: string, vaultId: string) {
  const kdf = { name: 'argon2id' as const, salt: toBase64(randomBytes(16)), ...KDF_DEFAULTS }
  const key = await keyFromPassphrase(passphrase, kdf)
  return { kdf, wrappedKey: toBase64(await seal(key, master, `${vaultId}/phrase`)) }
}

async function unwrap(key: CryptoKey, wrapped: string, context: string): Promise<Bytes> {
  try {
    return await open(key, fromBase64(wrapped), context)
  } catch {
    throw new WrongSecretError()
  }
}

const masterFromPassphrase = async (header: VaultHeader, passphrase: string) =>
  unwrap(
    await keyFromPassphrase(passphrase, header.kdf),
    header.wrappedKey,
    `${header.vaultId}/phrase`,
  )

export async function createVault(passphrase: string) {
  const vaultId = crypto.randomUUID()
  const master = randomBytes(32)
  const recoveryKey = createRecoveryKey()
  const recovery = await keyFromRecovery(normalizeRecoveryKey(recoveryKey)!, vaultId)
  const header: VaultHeader = {
    vaultId,
    updatedAt: Date.now(),
    ...(await wrapWithPassphrase(master, passphrase, vaultId)),
    recoveryWrappedKey: toBase64(await seal(recovery, master, `${vaultId}/secours`)),
  }
  return { header, key: await importAes(master), recoveryKey }
}

export const unlockVault = async (header: VaultHeader, passphrase: string): Promise<CryptoKey> =>
  importAes(await masterFromPassphrase(header, passphrase))

export async function changePassphrase(
  header: VaultHeader,
  current: string,
  next: string,
): Promise<VaultHeader> {
  const master = await masterFromPassphrase(header, current)
  return {
    ...header,
    updatedAt: Date.now(),
    ...(await wrapWithPassphrase(master, next, header.vaultId)),
  }
}

/** Phrase oubliée : la clé de secours ouvre le coffre et impose une nouvelle phrase. */
export async function recoverVault(header: VaultHeader, typedKey: string, next: string) {
  const normalized = normalizeRecoveryKey(typedKey)
  if (!normalized) throw new WrongSecretError()
  const recovery = await keyFromRecovery(normalized, header.vaultId)
  const master = await unwrap(recovery, header.recoveryWrappedKey, `${header.vaultId}/secours`)
  const wrapped = await wrapWithPassphrase(master, next, header.vaultId)
  return { header: { ...header, updatedAt: Date.now(), ...wrapped }, key: await importAes(master) }
}
