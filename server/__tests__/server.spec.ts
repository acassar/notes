import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GuestVaults } from '../guests.ts'
import { createVaultServer } from '../server.ts'
import { outdated, VaultStorage } from '../storage.ts'
import { fingerprintOf, loadAccess } from '../token.ts'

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
  server = createVaultServer({
    storage,
    fingerprint: fingerprintOf(TOKEN),
    guests: new GuestVaults(folder),
    maxBytes: MAX_BYTES,
  })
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
    // Les autres : trop tard, ou serveur occupé.
    expect(results.every(({ status }) => [204, 412, 503].includes(status))).toBe(true)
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

describe('coffres ouverts à d’autres', () => {
  const as = (token: string) => ({ Authorization: `Bearer ${token}` })
  const send = (token: string, body: string) =>
    call('PUT', { ...as(token), 'If-None-Match': '*' }, body)

  it('sépare les coffres, sans redémarrer le serveur', async () => {
    await create('principal')
    const guests = new GuestVaults(folder)
    const camille = await guests.add('Camille')
    const paul = await guests.add('Paul')
    expect((await call('GET', as(camille))).status).toBe(404)
    expect((await send(camille, 'notes de Camille')).status).toBe(204)
    expect((await send(paul, 'notes de Paul')).status).toBe(204)
    expect((await send(camille, 'encore')).status).toBe(412)
    expect(await (await call('GET', as(camille))).text()).toBe('notes de Camille')
    expect(await (await call('GET', as(paul))).text()).toBe('notes de Paul')
    expect(await (await call('GET')).text()).toBe('principal')
  })

  it('n’accepte qu’un seul de plusieurs premiers envois simultanés', async () => {
    const token = await new GuestVaults(folder).add('Camille')
    const statuses = await Promise.all(
      Array.from({ length: 2 }, async (_, n) => (await send(token, `envoi ${n}`)).status),
    )
    expect(statuses.toSorted()).toEqual([204, 412])
  })

  it('limite les échanges simultanés, sans qu’un coffre bloque les autres', async () => {
    const guests = new GuestVaults(folder)
    const token = await guests.add('Camille')
    const vault = await guests.find(token)
    await vault!.write(Buffer.alloc(2 ** 25), null)
    // Deux appareils qui commencent à recevoir, puis ne lisent plus.
    const stuck = await Promise.all(
      [1, 2].map(async () => {
        const download = httpRequest(`${origin}/api/coffre`, { headers: as(token), agent: false })
        download.on('error', () => {}).end()
        await once(download, 'response')
        return download
      }),
    )
    expect((await call('GET', as(token))).status).toBe(503)
    expect((await create('principal')).status).toBe(204)
    for (const download of stuck) download.destroy()
    await vi.waitFor(async () => expect((await call('GET', as(token))).status).toBe(200))
  })

  it('refuse un jeton inconnu ou retiré, sans rien créer', async () => {
    for (const token of ['a'.repeat(64), '../..', ''])
      expect((await send(token, 'x')).status).toBe(401)
    expect(await readdir(folder)).not.toContain('coffres')

    const guests = new GuestVaults(folder)
    const token = await guests.add('Camille')
    await send(token, 'x')
    const { folder: gone } = (await guests.list())[0]!
    await rm(join(folder, gone), { recursive: true })
    expect((await call('GET', as(token))).status).toBe(401)
    expect((await send(token, 'x')).status).toBe(401)
  })

  it('n’écrit jamais le jeton, et refuse deux fois le même nom', async () => {
    const guests = new GuestVaults(folder)
    const token = await guests.add('Camille')
    const [id] = await readdir(join(folder, 'coffres'))
    expect(id).not.toContain(token)
    expect(await readFile(join(folder, 'coffres', id!, 'nom'), 'utf8')).toBe('Camille\n')
    await expect(guests.add('camille')).rejects.toThrow('déjà un coffre')
  })

  it('garde les coffres créés depuis l’app par la version précédente', async () => {
    const token = 'c'.repeat(64)
    const id = createHash('sha256').update(token).digest('hex')
    await mkdir(join(folder, 'coffres', id), { recursive: true })
    await writeFile(join(folder, 'coffres', id, 'notes.coffre'), 'anciennes')
    const former = await fetch(`${origin}/api/coffres`, { headers: as(token) })
    expect(await former.text()).toBe('anciennes')
    expect(await new GuestVaults(folder).list()).toMatchObject([{ name: '(sans nom)' }])
  })
})

describe('lancement par Node', () => {
  const launch = (file: string, env = {}, args: string[] = []) =>
    spawn(process.execPath, [fileURLToPath(new URL(`../${file}`, import.meta.url)), ...args], {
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
    const { token } = await loadAccess(folder)
    expect(token).toMatch(/^[0-9a-f]{64}$/)
    expect((await loadAccess(folder)).token).toBe(token)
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

    const coffres = async (...args: string[]) => {
      const command = launch('coffres.ts', {}, args)
      let text = ''
      command.stdout.on('data', (chunk) => (text += chunk))
      command.stderr.on('data', (chunk) => (text += chunk))
      const [status] = await once(command, 'close')
      return { status, text }
    }
    const added = await coffres('ajouter', 'Camille')
    expect(added.text).toMatch(/https:\/\/notes\.exemple\.fr\/api\/coffre#[0-9a-f]{64}/)
    expect(added.text).not.toContain(token)
    expect((await coffres('liste')).text).toContain('Camille : encore vide')
    expect(await coffres('ajouter')).toMatchObject({ status: 1 })

    const capped = launch('main.ts', { MAX_MB: '900' })
    const [warning] = await once(capped.stderr, 'data')
    expect(String(warning)).toContain('MAX_MB ramené à 350')
    capped.kill('SIGTERM')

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

  it('limite la place de l’historique, en gardant les versions les plus récentes', async () => {
    const storage = new VaultStorage(folder, 250)
    let etag: string | null = null
    for (const letter of ['a', 'b', 'c', 'd']) {
      const result = await storage.write(Buffer.from(letter.repeat(100)), etag)
      if (result.written) etag = result.etag
    }
    const contents = (await files()).map((name) =>
      readFile(join(folder, 'historique', name), 'utf8'),
    )
    expect((await Promise.all(contents)).map((text) => text[0])).toEqual(['c', 'd'])
    // Même plus gros que la limite, le dernier état garde sa copie.
    await storage.write(Buffer.alloc(300), etag)
    expect(await files()).toHaveLength(1)
  })

  it('quand la place manque, garde les jours passés avant les versions d’une même journée', async () => {
    const history = join(folder, 'historique')
    for (let rank = 1; rank <= 6; rank++) {
      const day = Math.min(rank, 3)
      await writeFile(
        join(history, `0000000${rank}_2026-01-0${day}T0${rank}-00-00.000Z.coffre`),
        String(rank).repeat(100),
      )
    }
    await new VaultStorage(folder, 450).write(Buffer.from('7'.repeat(100)), null)
    expect((await files()).map((name) => Number(name.slice(0, 8)))).toEqual([1, 2, 6, 7])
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
