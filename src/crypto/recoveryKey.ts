import { randomBytes } from './bytes'

// Base32 de Crockford : ni I, ni L, ni O, ni U, pour recopier la clé sans se tromper.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
const LENGTH = 32 // 32 caractères × 5 bits = 160 bits

export function createRecoveryKey(): string {
  const letters = Array.from(randomBytes(LENGTH), (byte) => ALPHABET[byte & 31]).join('')
  return letters.match(/.{4}/g)!.join('-')
}

/** Accepte minuscules, espaces et confusions courantes (O pour 0, I ou L pour 1). */
export function normalizeRecoveryKey(typed: string): string | null {
  const key = typed.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1')
  return key.length === LENGTH && [...key].every((letter) => ALPHABET.includes(letter)) ? key : null
}
