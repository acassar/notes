// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { fromUtf8, sha256, utf8 } from '@/crypto/bytes'
import { createPlainHeader, createVault, DamagedDataError, NO_ENCRYPTION } from '@/crypto/vault'
import type { Notebook } from '@/model/items'
import { decodeVault, encodeVault, readHeader } from '../vaultFile'

const items: Notebook[] = [
  { id: 'c', type: 'notebook', name: 'Été', parentId: null, versions: { a: 1 }, updatedAt: 1 },
]

describe('coffre sans chiffrement', () => {
  it('se lit dans un éditeur de texte et se rouvre sans phrase', async () => {
    const content = { header: createPlainHeader(), items }
    const bytes = await encodeVault(NO_ENCRYPTION, content)
    expect(fromUtf8(bytes)).toContain('Été')
    expect(readHeader(bytes)).toEqual(content.header)
    expect(await decodeVault(NO_ENCRYPTION, bytes)).toEqual(content)
  })

  it('repère une écriture interrompue ou un contenu modifié', async () => {
    const bytes = await encodeVault(NO_ENCRYPTION, { header: createPlainHeader(), items })
    await expect(decodeVault(NO_ENCRYPTION, bytes.slice(0, -5))).rejects.toBeInstanceOf(
      DamagedDataError,
    )
    const changed = utf8(fromUtf8(bytes).replace('Été', 'Eté'))
    await expect(decodeVault(NO_ENCRYPTION, changed)).rejects.toBeInstanceOf(DamagedDataError)
  })

  it("refuse un en-tête intérieur qui ne dit pas la même chose que l'extérieur", async () => {
    const header = createPlainHeader()
    const bytes = await encodeVault(NO_ENCRYPTION, { header, items })
    const first = JSON.parse(fromUtf8(bytes).split('\n')[0]!)
    const { encrypted: _, ...lying } = { ...header, updatedAt: header.updatedAt + 1 }
    const body = JSON.stringify({ header: lying, items })
    first.sha256 = await sha256(utf8(body))
    const forged = utf8(`${JSON.stringify(first)}\n${body}`)
    await expect(decodeVault(NO_ENCRYPTION, forged)).rejects.toBeInstanceOf(DamagedDataError)
  })

  it('ne peut pas se faire passer pour un coffre chiffré, ni être écrit à sa place', async () => {
    const { header, key } = await createVault('une phrase')
    const forged = await encodeVault(NO_ENCRYPTION, {
      header: { ...createPlainHeader(), vaultId: header.vaultId },
      items,
    })
    await expect(decodeVault(key, forged)).rejects.toBeInstanceOf(DamagedDataError)
    await expect(encodeVault(NO_ENCRYPTION, { header, items })).rejects.toThrow('incohérents')
    await expect(encodeVault(undefined as never, { header, items })).rejects.toThrow(TypeError)
  })
})
