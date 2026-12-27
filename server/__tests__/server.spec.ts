import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createVaultServer } from '../server.ts'
import { outdated, VaultStorage } from '../storage.ts'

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

    child.kill('SIGTERM')
    const [code] = await once(child, 'exit')
    expect(code).toBe(0)
  })
})

describe('historique', () => {
  const files = async () => (await readdir(join(folder, 'historique'))).toSorted()

  it('garde la dernière version même si l’horloge a reculé', async () => {
    const future = Array.from({ length: 40 }, (_, day) =>
      new Date(Date.UTC(2090, 0, 1 + day)).toISOString().replaceAll(':', '-'),
    )
    for (const name of future) await writeFile(join(folder, 'historique', `${name}.coffre`), '')
    await create('nouveau')
    const newest = (await files()).at(-1)!
    expect(newest).toBe('2090-02-09T00-00-00.001Z.coffre')
    expect(await readFile(join(folder, 'historique', newest), 'utf8')).toBe('nouveau')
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
    const names = days.flatMap((day) => [`${day}T08.coffre`, `${day}T20.coffre`])
    const removed = new Set(outdated(names))
    const kept = names.filter((name) => !removed.has(name))
    expect(kept).toEqual([
      ...days.slice(10, 35).map((day) => `${day}T20.coffre`),
      ...days.slice(35).flatMap((day) => [`${day}T08.coffre`, `${day}T20.coffre`]),
    ])
  })
})
