import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GuestVaults } from '../guests.ts'
import { networkOf } from '../limits.ts'
import { createVaultServer } from '../server.ts'
import { etagOf, outdated, VaultStorage } from '../storage.ts'
import { loadToken } from '../token.ts'

/** De quoi simuler un disque plein. */
const disk = vi.hoisted(() => ({
  free: null as number | null,
  versionSize: null as number | null,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    statfs: async (path: string) => {
      const { bavail, bsize } = await real.statfs(path)
      return disk.free === null ? { bavail, bsize } : { bavail: disk.free, bsize: 4096 }
    },
    stat: async (path: string) => {
      const { size } = await real.stat(path)
      return { size: disk.versionSize ?? size }
    },
  }
})

const TOKEN = 'jeton-de-test'
const MAX_BYTES = 1000

let folder: string
let server: ReturnType<typeof createVaultServer>
let origin: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'coffre-'))
  const storage = new VaultStorage(folder)
  await storage.prepare()
  server = createVaultServer({ storage, token: TOKEN, maxBytes: MAX_BYTES })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterEach(async () => {
  Object.assign(disk, { free: null, versionSize: null })
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await rm(folder, { recursive: true })
})

const call = (method: string, headers: Record<string, string> = {}, body?: string) =>
  fetch(`${origin}/api/coffre`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...headers },
    body,
  })
const create = (body: string) => call('PUT', { 'If-None-Match': '*' }, body)

describe('serveur de synchro', () => {
  it('refuse sans le bon jeton, sans rien écrire', async () => {
    for (const Authorization of ['', 'Bearer faux', TOKEN]) {
      expect((await call('GET', { Authorization })).status).toBe(401)
      const put = await call('PUT', { Authorization, 'If-None-Match': '*' }, 'x')
      expect(put.status).toBe(401)
    }
    expect((await call('GET')).status).toBe(404)
  })

  it('crée, relit, et répond 304 quand rien n’a changé', async () => {
    const created = await create('un')
    expect(created.status).toBe(204)
    const etag = created.headers.get('ETag')!
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/)

    const read = await call('GET')
    expect(read.status).toBe(200)
    expect(read.headers.get('ETag')).toBe(etag)
    expect(await read.text()).toBe('un')
    expect((await call('GET', { 'If-None-Match': etag })).status).toBe(304)
  })

  it('ne remplace jamais une version que l’appareil n’a pas vue', async () => {
    const first = (await create('un')).headers.get('ETag')!
    expect((await create('autre')).status).toBe(412)
    expect((await call('PUT', { 'If-Match': first }, 'deux')).status).toBe(204)
    expect((await call('PUT', { 'If-Match': first }, 'trois')).status).toBe(412)
    expect((await call('PUT', {}, 'sans condition')).status).toBe(428)
    expect(await (await call('GET')).text()).toBe('deux')
  })

  it('n’accepte qu’un seul de plusieurs envois simultanés', async () => {
    const etag = (await create('départ')).headers.get('ETag')!
    const results = await Promise.all(
      Array.from({ length: 10 }, async (_, index) => {
        const { status } = await call('PUT', { 'If-Match': etag }, `envoi ${index}`)
        return { status, index }
      }),
    )
    const accepted = results.filter(({ status }) => status === 204)
    expect(accepted).toHaveLength(1)
    expect(results.filter(({ status }) => status === 412)).toHaveLength(9)
    expect(await (await call('GET')).text()).toBe(`envoi ${accepted[0]!.index}`)
  })

  it('refuse un coffre vide ou trop gros', async () => {
    expect((await create('')).status).toBe(400)
    expect((await create('x'.repeat(MAX_BYTES + 1))).status).toBe(413)
    expect((await create('x'.repeat(MAX_BYTES))).status).toBe(204)
  })

  it('ignore un envoi coupé en route', async () => {
    const etag = (await create('entier')).headers.get('ETag')!
    await new Promise<void>((resolve) => {
      const upload = httpRequest(`${origin}/api/coffre`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${TOKEN}`, 'If-Match': etag, 'Content-Length': 500 },
      })
      upload.on('error', () => resolve())
      upload.write('début', () => setTimeout(() => upload.destroy(new Error('coupure')), 50))
    })
    expect(await (await call('GET')).text()).toBe('entier')
  })

  it('garde les versions passées', async () => {
    const etag = (await create('un')).headers.get('ETag')!
    await call('PUT', { 'If-Match': etag }, 'deux')
    const history = join(folder, 'historique')
    const names = (await readdir(history)).toSorted()
    const contents = await Promise.all(names.map((name) => readFile(join(history, name), 'utf8')))
    expect(contents).toEqual(['un', 'deux'])
  })

  it('laisse l’app l’appeler depuis une autre adresse', async () => {
    const preflight = await fetch(`${origin}/api/coffre`, { method: 'OPTIONS' })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain('If-Match')
    const refused = await call('GET', { Authorization: '' })
    expect(refused.headers.get('Access-Control-Allow-Origin')).toBe('*')
  })
})

describe('coffres des personnes inscrites', () => {
  const ALICE = 'a'.repeat(64)
  const BOB = 'b'.repeat(64)

  const restart = async (open: boolean, totalBytes = 100_000) => {
    await new Promise((resolve) => server.close(resolve))
    const storage = new VaultStorage(folder)
    const vaults = new GuestVaults(folder, { maxBytes: MAX_BYTES, totalBytes })
    await vaults.prepare()
    server = createVaultServer({
      storage,
      token: TOKEN,
      maxBytes: MAX_BYTES,
      guests: { vaults, open },
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  }
  const guest = (
    token: string,
    method = 'GET',
    headers: Record<string, string> = {},
    body?: string,
  ) =>
    fetch(`${origin}/api/coffres`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...headers },
      body,
    })
  const signUp = (token: string, body = 'notes', headers = {}) =>
    guest(token, 'PUT', { 'If-None-Match': '*', ...headers }, body)
  const about = async () => (await fetch(`${origin}/api/serveur`)).json()

  it('sépare les coffres, et laisse celui du propriétaire intact', async () => {
    await create('propriétaire')
    await restart(true)
    expect(await about()).toMatchObject({ inscriptions: true, complet: false })
    expect((await guest(ALICE)).status).toBe(404)
    expect((await signUp(ALICE, 'alice')).status).toBe(204)
    expect((await signUp(BOB, 'bob')).status).toBe(204)
    expect((await signUp(ALICE, 'intrus')).status).toBe(412)
    expect(await (await guest(ALICE)).text()).toBe('alice')
    expect(await (await guest(BOB)).text()).toBe('bob')
    expect(await (await call('GET')).text()).toBe('propriétaire')
    // Le jeton n'est écrit nulle part, pas même en nom de dossier.
    expect(await readdir(join(folder, 'coffres'))).not.toContain(ALICE)
  })

  it('fermé, ne crée rien, mais garde les coffres déjà là', async () => {
    await restart(true)
    await signUp(ALICE)
    await restart(false)
    expect(await about()).toMatchObject({ inscriptions: false })
    expect((await signUp(BOB)).status).toBe(401)
    expect((await guest(BOB)).status).toBe(401)
    const etag = (await guest(ALICE)).headers.get('ETag')!
    expect((await guest(ALICE, 'PUT', { 'If-Match': etag }, 'suite')).status).toBe(204)
  })

  it('refuse un jeton choisi à la main, et celui du propriétaire', async () => {
    await restart(true)
    for (const token of ['', 'secret', TOKEN, `${ALICE}/..`])
      expect((await signUp(token)).status).toBe(401)
    expect((await signUp(ALICE, 'x'.repeat(MAX_BYTES + 1))).status).toBe(413)
    expect((await guest(ALICE, 'PUT', { 'If-Match': '"x"' }, 'x')).status).toBe(412)
    expect(await readdir(join(folder, 'coffres'))).toEqual([])
  })

  it('n’accepte qu’un seul de plusieurs envois simultanés', async () => {
    await restart(true)
    const statuses = await Promise.all(
      Array.from({ length: 3 }, async (_, n) => (await signUp(ALICE, `envoi ${n}`)).status),
    )
    expect(statuses.toSorted()).toEqual([204, 412, 412])
  })

  it('garde de la place aux coffres existants quand il n’y en a plus pour de nouveaux', async () => {
    await restart(true, 5000)
    const etag = (await signUp(ALICE, 'x'.repeat(1000))).headers.get('ETag')!
    expect((await signUp(BOB, 'x'.repeat(1000))).status).toBe(204)
    expect((await signUp('c'.repeat(64))).status).toBe(507)
    expect(await about()).toMatchObject({ inscriptions: true, complet: true })
    expect((await guest('c'.repeat(64))).status).toBe(507)
    expect((await guest(ALICE, 'PUT', { 'If-Match': etag }, 'y')).status).toBe(204)
    // La place prise est de nouveau comptée après un redémarrage.
    await restart(true, 3000)
    expect((await signUp('c'.repeat(64))).status).toBe(507)
    // Plein, un coffre qui ne grossit pas continue, avec un historique réduit.
    let tag = (await guest(BOB)).headers.get('ETag')!
    for (const letter of 'abcd') {
      const sent = await guest(BOB, 'PUT', { 'If-Match': tag }, letter.repeat(1000))
      expect(sent.status).toBe(204)
      tag = sent.headers.get('ETag')!
    }
    // Pour grossir, il prend la place des vieilles versions des autres, puis il n'y en a plus.
    const history = join(folder, 'coffres', (await readdir(join(folder, 'coffres')))[0]!)
    expect(await readdir(join(history, 'historique'))).toHaveLength(1)
    const small = (await guest(ALICE)).headers.get('ETag')!
    const grown = await guest(ALICE, 'PUT', { 'If-Match': small }, 'z'.repeat(400))
    expect(grown.status).toBe(204)
    const tooBig = { 'If-Match': grown.headers.get('ETag')! }
    expect((await guest(ALICE, 'PUT', tooBig, 'z'.repeat(900))).status).toBe(507)
  })

  it('limite les nouveaux coffres par adresse, sans gêner les autres', async () => {
    await restart(true)
    const token = (n: number) => String(n).padStart(64, '0')
    for (let n = 0; n < 10; n++)
      expect((await signUp(token(n), 'x', { 'X-Real-IP': '1.2.3.4' })).status).toBe(204)
    expect((await signUp(ALICE, 'x', { 'X-Real-IP': '1.2.3.4' })).status).toBe(429)
    // Dit dès la lecture, avant de faire noter un lien.
    expect((await guest(ALICE, 'GET', { 'X-Real-IP': '1.2.3.4' })).status).toBe(429)
    expect((await guest(token(0), 'GET', { 'X-Real-IP': '1.2.3.4' })).status).toBe(200)
    expect((await signUp(ALICE, 'x', { 'X-Real-IP': '5.6.7.8' })).status).toBe(204)
  })

  it('ne laisse pas dépasser la limite par des envois simultanés', async () => {
    await restart(true)
    const headers = { 'X-Real-IP': '1.2.3.4' }
    const token = (n: number) => String(n).padStart(64, '0')
    for (let n = 0; n < 9; n++) await signUp(token(n), 'x', headers)
    const statuses = await Promise.all(
      [10, 11, 12].map(async (n) => (await signUp(token(n), 'x', headers)).status),
    )
    expect(statuses.filter((status) => status === 204)).toHaveLength(1)
  })

  it('compte un téléchargement jusqu’au bout', async () => {
    await restart(true)
    const vaults = new GuestVaults(folder, { maxBytes: 2 ** 26, totalBytes: 2 ** 30 })
    await vaults.write(vaults.idOf(ALICE)!, Buffer.alloc(2 ** 25), null)
    // Trois appareils qui commencent à recevoir, puis ne lisent plus.
    const headers = { Authorization: `Bearer ${ALICE}` }
    const stuck = await Promise.all(
      Array.from({ length: 3 }, () => {
        const download = httpRequest(`${origin}/api/coffres`, { headers, agent: false })
        download.on('error', () => {}).end()
        return once(download, 'response').then(() => download)
      }),
    )
    expect((await guest(ALICE)).status).toBe(429)
    for (const download of stuck) download.destroy()
    await vi.waitFor(async () => expect((await guest(BOB)).status).toBe(404))
  })

  it('un envoi refusé ne coûte rien à l’historique des autres', async () => {
    const vaults = new GuestVaults(folder, { maxBytes: 1000, totalBytes: 4000 })
    const [alice, bob] = [vaults.idOf(ALICE)!, vaults.idOf(BOB)!]
    let etag: string | null = null
    for (const letter of 'abc') {
      const result = await vaults.write(alice, Buffer.from(letter.repeat(600)), etag)
      if (result.written) etag = result.etag
    }
    const first = await vaults.write(bob, Buffer.from('x'.repeat(100)), null)
    const versions = () => readdir(join(folder, 'coffres', alice, 'historique'))
    expect(await versions()).toHaveLength(3)

    const big = Buffer.alloc(1000)
    expect(await vaults.write(bob, big, '"périmé"')).toEqual({ written: false })
    expect(await versions()).toHaveLength(3)
    const seen = first.written ? first.etag : null
    expect(await vaults.write(bob, big, seen)).toMatchObject({ written: true })
    expect(await versions()).toHaveLength(1)

    // Un dossier supprimé à la main ne bloque pas les autres.
    const third = vaults.idOf('c'.repeat(64))!
    await vaults.write(third, Buffer.alloc(400), null)
    await rm(join(folder, 'coffres', alice), { recursive: true })
    const last = await vaults.read(bob)
    expect(await vaults.write(bob, Buffer.alloc(1200), etagOf(last!))).toMatchObject({
      written: true,
    })
  })

  it('ne retire que les plus vieilles versions d’un gros coffre', async () => {
    const vaults = new GuestVaults(folder, { maxBytes: 1000, totalBytes: 100_000 })
    const id = vaults.idOf(ALICE)!
    const history = join(folder, 'coffres', id, 'historique')
    await mkdir(history, { recursive: true })
    for (let day = 1; day <= 6; day++)
      await writeFile(
        join(history, `0000000${day}_2026-01-0${day}T00-00-00.000Z.coffre`),
        String(day).repeat(900),
      )
    await vaults.prepare()
    const result = await vaults.write(id, Buffer.alloc(900), null)
    expect(result.written).toBe(true)
    const kept = await readdir(history)
    expect(kept.toSorted().map((name) => Number(name.slice(0, 8)))).toEqual([5, 6, 7])
  })

  it('compte une adresse IPv6 par bloc /64', () => {
    expect(networkOf('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2')
    expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0')
    expect(networkOf('::1')).toBe('0:0:0:0')
    expect(networkOf('::ffff:1.2.3.4')).toBe('::ffff:1.2.3.4')
  })
})

describe('lancement par Node', () => {
  const launch = (file: string, env = {}) =>
    spawn(process.execPath, [fileURLToPath(new URL(`../${file}`, import.meta.url))], {
      env: {
        ...process.env,
        DATA_DIR: folder,
        PORT: '0',
        SITE_ADDRESS: 'notes.exemple.fr',
        ...env,
      },
    })

  it('remplace un jeton resté vide après un démarrage raté', async () => {
    await writeFile(join(folder, 'jeton'), '')
    const token = await loadToken(folder)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(await loadToken(folder)).toBe(token)
  })

  it('crée un jeton, le donne dans le lien, et s’arrête proprement', async () => {
    const child = launch('main.ts')
    const [output] = await once(child.stdout, 'data')
    const token = (await readFile(join(folder, 'jeton'), 'utf8')).trim()
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect(String(output)).toContain('prêt')
    expect(String(output)).not.toContain(token)

    const [link] = await once(launch('lien.ts').stdout, 'data')
    expect(String(link).trim()).toBe(`https://notes.exemple.fr/api/coffre#${token}`)

    const [other] = await once(launch('lien.ts', { HTTPS_PORT: '8443' }).stdout, 'data')
    expect(String(other)).toContain('https://notes.exemple.fr:8443/api/coffre#')

    const [refused] = await once(launch('main.ts', { INSCRIPTIONS: 'ouais' }).stderr, 'data')
    expect(String(refused)).toContain('INSCRIPTIONS doit valoir')

    child.kill('SIGTERM')
    const [code] = await once(child, 'exit')
    expect(code).toBe(0)
  })
})

describe('historique', () => {
  const files = async () => (await readdir(join(folder, 'historique'))).toSorted()

  it('sur un disque plein, sacrifie de vieilles versions, mais jamais les dernières', async () => {
    const storage = new VaultStorage(folder)
    let etag: string | null = null
    const save = async (text: string) => {
      const result = await storage.write(Buffer.from(text), etag)
      if (result.written) etag = result.etag
      return result.written
    }
    for (const text of ['1', '2', '3', '4', '5']) await save(text)
    const internals = storage as unknown as { writeWhole(): Promise<void> }
    const fullOnce = () =>
      vi
        .spyOn(internals, 'writeWhole')
        .mockRejectedValueOnce(Object.assign(new Error('plein'), { code: 'ENOSPC' }))

    // Le disque de test a de la place : rien à y gagner, donc rien n’est supprimé.
    fullOnce()
    await expect(save('6')).rejects.toThrow('plein')
    expect(await files()).toHaveLength(5)

    disk.free = 0
    disk.versionSize = 5000
    fullOnce()
    expect(await save('6')).toBe(true)
    expect((await storage.read())!.toString()).toBe('6')
    expect(await files()).toHaveLength(5)

    disk.versionSize = 1
    fullOnce()
    await expect(save('7')).rejects.toThrow('plein')
    expect(await files()).toHaveLength(5)
  })

  it('garde la version remplacée même si l’historique vient d’être effacé', async () => {
    const etag = (await create('avant')).headers.get('ETag')!
    await rm(join(folder, 'historique', (await files())[0]!))
    await call('PUT', { 'If-Match': etag }, 'après')
    const contents = (await files()).map((name) =>
      readFile(join(folder, 'historique', name), 'utf8'),
    )
    expect(await Promise.all(contents)).toEqual(['avant', 'après'])
  })

  it('se fie à l’ordre des versions, pas à l’horloge', () => {
    // 40 jours dans le futur, puis l’horloge est remise à l’heure pour 12 envois sur deux jours.
    const dates = [
      ...Array.from({ length: 40 }, (_, day) => new Date(Date.UTC(2090, 0, 1 + day))),
      ...Array.from({ length: 12 }, (_, n) => new Date(Date.UTC(2026, 0, n < 6 ? 1 : 2, n))),
    ]
    const names = dates.map(
      (date, n) => `${String(n).padStart(8, '0')}_${date.toISOString().slice(0, 13)}.coffre`,
    )
    const removed = outdated(names)
    expect(names.slice(-10).filter((name) => removed.includes(name))).toEqual([])
    expect(names.length - removed.length).toBe(10 + 28)
  })

  it('ne laisse pas de fichier à moitié écrit, et le dit si le coffre n’est pas enregistré', async () => {
    // Un dossier à la place du coffre : le renommage échoue, comme sur un disque en panne.
    const storage = new VaultStorage(folder)
    vi.spyOn(storage, 'read').mockResolvedValue(null)
    await mkdir(join(folder, 'notes.coffre'))
    await expect(storage.write(Buffer.from('x'), null)).rejects.toThrow('EISDIR')
    expect(await readdir(folder)).not.toContain('notes.coffre.tmp')
  })

  it('efface au démarrage les restes d’une coupure', async () => {
    await writeFile(join(folder, 'notes.coffre.tmp'), 'début')
    await writeFile(join(folder, 'historique', 'x.coffre.tmp'), 'début')
    await new VaultStorage(folder).prepare()
    expect(await readdir(folder)).toEqual(['historique'])
    expect(await files()).toEqual([])
  })

  it('garde les dix dernières versions, puis une par jour pendant trente jours', () => {
    const days = Array.from({ length: 40 }, (_, day) =>
      new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10),
    )
    const names = days.flatMap((day, n) =>
      ['08', '20'].map(
        (hour, half) => `${String(2 * n + half).padStart(8, '0')}_${day}T${hour}.coffre`,
      ),
    )
    const removed = new Set(outdated(names))
    const kept = names.filter((name) => !removed.has(name))
    const evenings = names.filter((name) => name.includes('T20'))
    expect(kept).toEqual([...evenings.slice(10, 35), ...names.slice(70)])
  })
})
