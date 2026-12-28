// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fromUtf8, randomBytes, utf8 } from '../bytes'
import { normalizeRecoveryKey } from '../recoveryKey'
import {
  changePassphrase,
  createVault,
  DamagedDataError,
  open,
  prepareDeviceKey,
  recoverVault,
  seal,
  unlockVault,
  unlockWithDevice,
  WrongSecretError,
} from '../vault'

describe('coffre', () => {
  it("s'ouvre avec la phrase, quelle que soit la façon dont le clavier code les accents", async () => {
    const { header, key } = await createVault('été à la mer')
    const sealed = await seal(key, utf8('secret'), 'a')
    const reopened = await unlockVault(header, 'été à la mer'.normalize('NFD'))
    expect(fromUtf8(await open(reopened, sealed, 'a'))).toBe('secret')
    await expect(unlockVault(header, 'été à la mer ')).rejects.toBeInstanceOf(WrongSecretError)
  })

  it('garde la même clé quand on change de phrase, et oublie la première', async () => {
    const { header, key } = await createVault('première phrase')
    const sealed = await seal(key, utf8('secret'), 'a')
    const next = await changePassphrase(header, 'première phrase', 'deuxième phrase')
    const reopened = await unlockVault(next, 'deuxième phrase')
    expect(fromUtf8(await open(reopened, sealed, 'a'))).toBe('secret')
    await expect(unlockVault(next, 'première phrase')).rejects.toBeInstanceOf(WrongSecretError)
    await expect(changePassphrase(next, 'première phrase', 'x')).rejects.toBeInstanceOf(
      WrongSecretError,
    )
  })

  it('se rouvre avec la clé de secours recopiée à la main, même après un changement de phrase', async () => {
    const created = await createVault('première phrase')
    const sealed = await seal(created.key, utf8('secret'), 'a')
    const changed = await changePassphrase(created.header, 'première phrase', 'deuxième phrase')
    const typed = created.recoveryKey.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o')
    const recovered = await recoverVault(changed, typed, 'troisième phrase')
    expect(fromUtf8(await open(recovered.key, sealed, 'a'))).toBe('secret')
    await expect(unlockVault(recovered.header, 'troisième phrase')).resolves.toBeDefined()
    await expect(recoverVault(changed, 'pas une clé', 'x')).rejects.toBeInstanceOf(WrongSecretError)
  })

  it("s'ouvre avec le secret de l'appareil, et seulement pour ce coffre", async () => {
    const { header, key } = await createVault('une phrase')
    const sealed = await seal(key, utf8('secret'), 'a')
    await expect(prepareDeviceKey(header, 'une autre')).rejects.toBeInstanceOf(WrongSecretError)
    const secret = randomBytes(32)
    const wrapped = await (await prepareDeviceKey(header, 'une phrase'))(secret)
    const reopened = await unlockWithDevice(header.vaultId, wrapped, secret)
    expect(fromUtf8(await open(reopened, sealed, 'a'))).toBe('secret')
    for (const [vaultId, tried] of [
      [header.vaultId, randomBytes(32)],
      ['autre', secret],
    ] as const)
      await expect(unlockWithDevice(vaultId, wrapped, tried)).rejects.toBeInstanceOf(
        WrongSecretError,
      )
  })

  it('refuse un bloc modifié, tronqué ou déplacé', async () => {
    const { key } = await createVault('une phrase')
    const sealed = await seal(key, utf8('secret'), 'a')
    const altered = sealed.slice()
    altered[20]! ^= 1
    await expect(open(key, altered, 'a')).rejects.toBeInstanceOf(DamagedDataError)
    await expect(open(key, sealed.slice(0, -1), 'a')).rejects.toBeInstanceOf(DamagedDataError)
    await expect(open(key, sealed, 'b')).rejects.toBeInstanceOf(DamagedDataError)
  })

  it('rejette une clé de secours de mauvaise longueur ou hors alphabet', () => {
    expect(normalizeRecoveryKey('ABCD')).toBeNull()
    expect(normalizeRecoveryKey('U'.repeat(32))).toBeNull()
  })
})
