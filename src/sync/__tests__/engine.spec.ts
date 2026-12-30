// @vitest-environment node
import { beforeAll, describe, expect, it } from 'vitest'
import type { Bytes } from '@/crypto/bytes'
import {
  createPlainHeader,
  createVault,
  isPlain,
  NO_ENCRYPTION,
  DamagedDataError,
  type EncryptedHeader,
  type VaultHeader,
  type VaultKey,
} from '@/crypto/vault'
import type { Item, Notebook } from '@/model/items'
import {
  OtherVaultError,
  ReplacedVaultError,
  SyncEngine,
  WouldExposeError,
  type LocalVault,
} from '../engine'
import { CancelledError, RemoteChangedError, type SyncProvider } from '../provider'
import { NotAVaultError, readHeader } from '../vaultFile'

let header: EncryptedHeader
let key: CryptoKey
beforeAll(async () => {
  ;({ header, key } = await createVault('une phrase'))
})

class Memory implements SyncProvider {
  bytes: Bytes | null = null
  version = 0
  writes = 0
  beforeWrite?: () => Promise<void> | void

  read = async (known?: string) => {
    if (!this.bytes) return { status: 'empty' as const }
    const version = String(this.version)
    if (known === version) return { status: 'unchanged' as const }
    return { status: 'data' as const, bytes: this.bytes, version }
  }
  write = async (bytes: Bytes, expected: string | null) => {
    const hook = this.beforeWrite
    this.beforeWrite = undefined
    await hook?.()
    if (expected !== (this.bytes ? String(this.version) : null)) throw new RemoteChangedError()
    return this.put(bytes)
  }
  put(bytes: Bytes) {
    this.bytes = bytes
    this.writes++
    return String(++this.version)
  }
}

class Device implements LocalVault {
  key: VaultKey = key
  own: VaultHeader = header
  map = new Map<string, Item>()
  count = 0
  engine: SyncEngine
  constructor(
    readonly name: string,
    remote: SyncProvider,
    established = false,
  ) {
    this.engine = new SyncEngine(remote, this, established)
  }
  header = () => this.own
  items = () => this.map
  revision = () => this.count
  missing: string[] = []
  applyRemote = (items: Item[], missing: Item[]) => {
    items.forEach((item) => this.map.set(item.id, item))
    this.missing = missing.map((item) => item.id)
  }
  previous?: { vaultId: string; key: VaultKey }
  previousKey = (id: string) => (this.previous?.vaultId === id ? this.previous.key : undefined)
  forgetPrevious = () => void (this.previous = undefined)
  adoptHeader = (next: VaultHeader) => void (this.own = next)

  add(name: string) {
    const item: Notebook = {
      id: name,
      type: 'notebook',
      name,
      parentId: null,
      versions: { [this.name]: 1 },
      updatedAt: 1,
    }
    this.map.set(name, item)
    this.count++
  }
  sent = new Set<string>()
  markSent = (_header: VaultHeader, items: Item[]) =>
    items.forEach((item) => this.map.get(item.id) === item && this.sent.add(item.id))
  names = () => [...this.map.keys()].sort()
}

describe('synchro', () => {
  it('fait converger deux appareils, puis ne réécrit plus rien', async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    const b = new Device('b', remote)
    a.add('un')
    b.add('deux')
    await a.engine.sync()
    await b.engine.sync()
    await a.engine.sync()
    expect(a.names()).toEqual(['deux', 'un'])
    expect(b.names()).toEqual(['deux', 'un'])
    const { writes } = remote
    await a.engine.sync()
    await b.engine.sync({ full: true })
    expect(remote.writes).toBe(writes)
  })

  it("recommence si l'autre a écrit entre la lecture et l'écriture", async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    const b = new Device('b', remote)
    a.add('un')
    b.add('deux')
    remote.beforeWrite = () => b.engine.sync()
    await a.engine.sync()
    expect(a.names()).toEqual(['deux', 'un'])
  })

  it('rattrape une écriture perdue parce que deux appareils ont écrit à la même seconde', async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    const b = new Device('b', remote)
    b.add('deux')
    await b.engine.sync()
    const stale = remote.bytes!
    a.add('un')
    await a.engine.sync()
    remote.put(stale) // écrase le travail de a, comme le ferait un partage sans verrou
    await a.engine.sync()
    await b.engine.sync()
    expect(b.names()).toEqual(['deux', 'un'])
  })

  it('renvoie au tour suivant ce qui a été tapé pendant une écriture', async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    a.add('un')
    remote.beforeWrite = () => a.add('pendant')
    await a.engine.sync()
    await a.engine.sync()
    const b = new Device('b', remote)
    await b.engine.sync()
    expect(b.names()).toEqual(['pendant', 'un'])
  })

  it("ne dit envoyé que ce qui est vraiment arrivé dans l'autre copie", async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    a.add('un')
    remote.beforeWrite = () => {
      throw new Error('coupure')
    }
    await expect(a.engine.sync()).rejects.toThrow('coupure')
    expect([...a.sent]).toEqual([])
    remote.beforeWrite = () => a.add('pendant')
    await a.engine.sync()
    expect([...a.sent]).toEqual(['un'])
    // Déjà là-bas, sans rien à écrire : c'est envoyé aussi.
    const twin = new Device('a', remote)
    twin.add('un')
    await twin.engine.sync()
    expect([...twin.sent]).toEqual(['un'])
  })

  it("signale ce qu'une fusion a créé ici et que l'autre copie n'a pas", async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    const b = new Device('b', remote)
    b.add('commun')
    b.add('de b')
    await b.engine.sync()
    a.add('commun')
    await a.engine.sync()
    expect(a.missing).toEqual(['commun'])
  })

  it("abandonnée, n'écrit rien et ne touche plus au coffre vidé entre-temps", async () => {
    const remote = new Memory()
    const b = new Device('b', remote)
    b.add('deux')
    await b.engine.sync()
    const { bytes } = remote
    const a = new Device('a', remote)
    a.add('un')
    const read = remote.read
    let release = () => {}
    remote.read = async (known) => {
      await new Promise<void>((resolve) => (release = resolve))
      return read(known)
    }
    const late = a.engine.sync({ repair: true })
    a.engine.cancel()
    a.map.clear()
    release()
    await expect(late).rejects.toBeInstanceOf(CancelledError)
    expect(a.names()).toEqual([])
    expect(remote.bytes).toBe(bytes)
  })

  it('réunit les coffres absorbés sans annuler un changement de phrase plus récent', async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    const b = new Device('b', remote)
    await a.engine.sync()
    a.own = { ...header, updatedAt: header.updatedAt + 1000, wrappedKey: 'nouvelle' }
    b.own = { ...header, absorbed: ['ancien'] }
    await b.engine.sync()
    await a.engine.sync({ full: true })
    await b.engine.sync({ full: true })
    for (const device of [a, b])
      expect(device.own).toMatchObject({ wrappedKey: 'nouvelle', absorbed: ['ancien'] })
    const { writes } = remote
    await a.engine.sync({ full: true })
    expect(remote.writes).toBe(writes)
  })

  it('transmet un changement de phrase secrète', async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    const b = new Device('b', remote)
    await a.engine.sync()
    a.own = { ...header, updatedAt: header.updatedAt + 1000, wrappedKey: 'nouvelle' }
    await a.engine.sync({ full: true })
    await b.engine.sync()
    expect(b.own).toMatchObject({ wrappedKey: 'nouvelle' })
    expect(readHeader(remote.bytes!)).toMatchObject({ wrappedKey: 'nouvelle' })
  })

  it("n'écrase pas un fichier vidé, tronqué ou étranger sans accord", async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    a.add('un')
    await a.engine.sync()

    remote.put(remote.bytes!.slice(0, -40))
    await expect(a.engine.sync()).rejects.toBeInstanceOf(DamagedDataError)
    remote.bytes = null
    await expect(a.engine.sync()).rejects.toBeInstanceOf(DamagedDataError)
    const { writes } = remote
    await expect(new Device('c', remote, true).engine.sync()).rejects.toBeInstanceOf(
      DamagedDataError,
    )
    expect(remote.writes).toBe(writes)

    await a.engine.sync({ repair: true })
    const b = new Device('b', remote)
    await b.engine.sync()
    expect(b.names()).toEqual(['un'])

    remote.put(new TextEncoder().encode('une lettre\nà mamie') as Bytes)
    await expect(new Device('d', remote).engine.sync()).rejects.toBeInstanceOf(NotAVaultError)
  })

  it('remplace son ancienne forme, et prévient les appareils restés sur elle', async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    const b = new Device('b', remote)
    a.add('un')
    await a.engine.sync()
    await b.engine.sync()
    // b écrit encore dans l'ancien coffre pendant que a change de chiffrement.
    b.add('deux')
    b.own = { ...header, absorbed: ['ancien'] }
    await b.engine.sync()
    const next = await createVault('autre phrase')
    a.previous = { vaultId: header.vaultId, key }
    a.key = next.key
    a.own = { ...next.header, replaces: [header.vaultId] }
    await a.engine.sync({ full: true })
    expect(readHeader(remote.bytes!)).toMatchObject({
      vaultId: next.header.vaultId,
      absorbed: ['ancien'],
    })
    expect(a.names()).toEqual(['deux', 'un'])
    await expect(b.engine.sync()).rejects.toBeInstanceOf(ReplacedVaultError)
    // Une fois remplacée, l'ancienne forme n'est plus acceptée : on ne pourrait plus s'y fier.
    const stale = new Memory()
    const c = new Device('c', stale)
    await c.engine.sync()
    remote.put(stale.bytes!)
    await expect(a.engine.sync()).rejects.toBeInstanceOf(OtherVaultError)
  })

  it('ne rend jamais lisible une copie chiffrée sans accord, même pour réparer', async () => {
    const remote = new Memory()
    const a = new Device('a', remote)
    const b = new Device('b', remote)
    b.add('secret de b')
    const access = { url: '', token: 'jeton', secret: '', header }
    const share = { id: 's', type: 'share' as const, name: 'Partage', ...access }
    b.map.set('s', { ...share, versions: { b: 1 }, updatedAt: 1 })
    await b.engine.sync()
    a.previous = { vaultId: header.vaultId, key }
    a.key = NO_ENCRYPTION
    a.own = createPlainHeader()
    const before = remote.bytes
    await expect(a.engine.sync()).rejects.toBeInstanceOf(WouldExposeError)
    await expect(a.engine.sync({ repair: true })).rejects.toBeInstanceOf(WouldExposeError)
    expect(remote.bytes).toBe(before)
    expect(a.names()).toEqual([])
    await a.engine.sync({ expose: true })
    expect(isPlain(readHeader(remote.bytes!))).toBe(true)
    // Le partage que b avait ajouté reste chez lui : ici, ses accès seraient lisibles.
    expect(a.names()).toEqual(['secret de b'])
    expect(a.map.has('s')).toBe(false)
  })

  it("refuse le coffre de quelqu'un d'autre, même pour réparer", async () => {
    const remote = new Memory()
    const other = new Device('x', remote)
    const theirs = await createVault('autre phrase')
    other.own = theirs.header
    other.key = theirs.key
    await other.engine.sync()
    const a = new Device('a', remote)
    await expect(a.engine.sync({ repair: true })).rejects.toBeInstanceOf(OtherVaultError)
  })
})
