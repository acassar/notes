import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GuestVaults, TRASH_DAYS } from '../guests.ts'
import { createPage } from '../homeassistant/page.ts'
import { Processes } from '../homeassistant/processes.ts'
import { connectionOf, type Connection } from '../homeassistant/tailscale.ts'
import { loadMainAccess, Vaults } from '../homeassistant/vaults.ts'
import { createVaultServer } from '../server.ts'
import { VaultStorage } from '../storage.ts'
import { fingerprintOf, loadAccess } from '../token.ts'

const HOST = 'notes.exemple.ts.net'
const MAIN = 'a'.repeat(64)
const ready: Connection = { step: 'ready', host: HOST, expires: null }

describe('état de Tailscale', () => {
  it('attend le lien avant de demander de se connecter', () => {
    expect(connectionOf({ BackendState: 'NeedsLogin', AuthURL: '' }).step).toBe('starting')
    expect(connectionOf({ BackendState: 'NeedsLogin', AuthURL: 'https://t/a' })).toEqual({
      step: 'login',
      url: 'https://t/a',
    })
  })

  it('demande HTTPS tant que le réseau ne donne pas de certificat', () => {
    expect(connectionOf({ BackendState: 'Running', CertDomains: null }).step).toBe('https')
    const expiry = '2027-06-01T00:00:00Z'
    expect(
      connectionOf({
        BackendState: 'Running',
        CertDomains: [HOST],
        Self: { KeyExpiry: expiry },
      }),
    ).toEqual({ step: 'ready', host: HOST, expires: new Date(expiry) })
  })
})

describe("page de l'add-on", () => {
  let folder: string
  let guests: GuestVaults
  let page: ReturnType<typeof createPage>
  let connection: Connection
  let restarts: number

  async function open(allowedFrom = '127.0.0.1') {
    const server = {
      restart: () => void restarts++,
      whileStopped: <T>(operation: () => Promise<T>) => (restarts++, operation()),
    }
    const vaults = new Vaults(folder, { token: MAIN, fingerprint: fingerprintOf(MAIN) }, server)
    page = createPage({ vaults, connection: () => connection, allowedFrom })
    await new Promise<void>((resolve) => page.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(page.address() as AddressInfo).port}/`
  }
  const post = (url: string, fields: Record<string, string>) =>
    fetch(url, { method: 'POST', body: new URLSearchParams(fields) }).then((r) => r.text())
  const add = (url: string, nom: string) => post(url, { action: 'ajouter', nom })
  /** Le lien d'un coffre qu'on vient d'ouvrir ou de changer, à part de celui du propriétaire. */
  const shownToken = (html: string) =>
    /role="status"[^]*?#([0-9a-f]{64})/.exec(html)?.[1] ?? expect.fail('Aucun lien affiché.')

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'addon-'))
    guests = new GuestVaults(folder)
    connection = ready
    restarts = 0
  })
  afterEach(async () => {
    page.closeAllConnections()
    await new Promise((resolve) => page.close(resolve))
    await rm(folder, { recursive: true })
  })

  it('refuse qui ne passe pas par Home Assistant', async () => {
    const response = await fetch(await open('172.30.32.2'))
    expect(response.status).toBe(403)
    expect(await response.text()).toBe('')
  })

  it('donne le lien du coffre principal', async () => {
    const html = await (await fetch(await open())).text()
    expect(html).toContain(`https://${HOST}/api/coffre#${'a'.repeat(64)}`)
  })

  it("ouvre un coffre, et n'en montre le lien qu'une fois", async () => {
    const url = await open()
    const added = shownToken(await add(url, 'Camille'))
    expect(await guests.find(added)).not.toBeNull()

    const later = await (await fetch(url)).text()
    expect(later).toContain('Camille')
    expect(later).not.toContain(added)
    expect(await add(url, 'camille')).toContain('déjà un coffre')
    expect(await guests.list()).toHaveLength(1)
  })

  it('affiche un nom tel quel, sans jamais l’exécuter', async () => {
    const html = await add(await open(), '<img src=x onerror=alert(1)>')
    expect(html).toContain('&lt;img')
    expect(html).not.toContain('<img')
  })

  it("change le lien d'un coffre sans toucher à son contenu", async () => {
    const url = await open()
    const former = shownToken(await add(url, 'Camille'))
    const vault = (await guests.list())[0]!.folder
    await writeFile(join(folder, vault, 'notes.coffre'), 'contenu')

    const renewed = shownToken(await post(url, { action: 'renouveler', coffre: vault }))
    expect(await guests.find(former)).toBeNull()
    expect((await (await guests.find(renewed))!.read())!.toString()).toBe('contenu')
    // Une page restée ouverte désigne encore l'ancien dossier.
    expect(await post(url, { action: 'renouveler', coffre: vault })).toContain('Recommence')
    expect(restarts).toBe(0)
  })

  it('change le lien principal et relance le serveur, qui le garde en mémoire', async () => {
    const html = await post(await open(), { action: 'renouveler', coffre: '' })
    const token = (await readFile(join(folder, 'jeton'), 'utf8')).trim()
    expect(html).toContain(`#${token}`)
    expect(html).not.toContain('a'.repeat(64))
    expect(restarts).toBe(1)
  })

  it('garde le lien affiché et le jeton du disque d’accord après un double clic', async () => {
    const url = await open()
    const renew = () => post(url, { action: 'renouveler', coffre: '' })
    await Promise.all([renew(), renew(), renew()])
    const token = (await readFile(join(folder, 'jeton'), 'utf8')).trim()
    expect(await (await fetch(url)).text()).toContain(`#${token}`)
  })

  describe('lien principal masqué', () => {
    const hide = (url: string, token = MAIN) =>
      post(url, { action: 'masquer', empreinte: fingerprintOf(token) })
    const renew = (url: string, lien?: string) =>
      post(url, { action: 'renouveler', coffre: '', ...(lien !== undefined && { lien }) })
    beforeEach(() => writeFile(join(folder, 'notes.coffre'), 'contenu'))
    const mainToken = () => loadAccess(folder).then(({ token }) => token)

    it("ne laisse le lien ni sur la page ni sur le disque, et l'accepte toujours", async () => {
      const url = await open()
      for (const html of [await hide(url), await (await fetch(url)).text(), await hide(url)]) {
        expect(html).toContain('masqué')
        expect(html).not.toContain(MAIN)
      }
      expect(await readFile(join(folder, 'jeton'), 'utf8')).not.toContain(MAIN)
      expect(restarts).toBe(0)

      const { token, fingerprint } = await loadAccess(folder)
      expect(token).toBeNull()
      const storage = new VaultStorage(folder)
      const server = createVaultServer({ storage, fingerprint, guests, maxBytes: 100 })
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
      const vault = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/coffre`
      const status = async (bearer: string) =>
        (await fetch(vault, { headers: { Authorization: `Bearer ${bearer}` } })).status
      expect(await status(MAIN)).toBe(200)
      // L'empreinte, lisible dans une sauvegarde, n'ouvre rien.
      expect(await status(fingerprint)).toBe(401)
      expect(await status(`sha256:${fingerprint}`)).toBe(401)
      server.closeAllConnections()
      await new Promise((resolve) => server.close(resolve))
    })

    it('ne change le lien que pour qui connaît l’actuel', async () => {
      const url = await open()
      await hide(url)
      for (const wrong of [undefined, '', 'b'.repeat(64), fingerprintOf(MAIN)])
        expect(await renew(url, wrong)).toContain('pas le lien actuel')
      expect(await mainToken()).toBeNull()
      expect(restarts).toBe(0)

      const html = await renew(url, ` https://${HOST}/api/coffre#${MAIN} `)
      const token = await mainToken()
      expect(token).not.toBe(MAIN)
      expect(html).toContain(`#${token}`)
      expect(restarts).toBe(1)
    })

    it('ne se masque pas avant qu’un appareil le connaisse', async () => {
      await rm(join(folder, 'notes.coffre'))
      const url = await open()
      expect(await hide(url)).toContain('Synchronise d')
      expect(await (await fetch(url)).text()).toContain(MAIN)
      expect(await (await fetch(url)).text()).not.toContain('value="masquer"')
    })

    it('ne masque pas un nouveau lien depuis une page qui montre l’ancien', async () => {
      const url = await open()
      await renew(url)
      expect(await hide(url)).toContain('a changé depuis')
      expect(await mainToken()).not.toBeNull()
    })
  })

  it('efface les anciennes versions du seul coffre demandé', async () => {
    const url = await open()
    await add(url, 'Camille')
    const vault = (await guests.list())[0]!.folder
    for (const path of ['', vault]) {
      await mkdir(join(folder, path, 'historique'), { recursive: true })
      await writeFile(join(folder, path, 'historique', '1.coffre'), 'ancien')
      await writeFile(join(folder, path, 'notes.coffre'), 'actuel')
    }
    await post(url, { action: 'effacer', coffre: vault })
    expect(await readdir(join(folder, vault, 'historique'))).toEqual([])
    expect(await readdir(join(folder, 'historique'))).toEqual(['1.coffre'])
    expect(await readFile(join(folder, vault, 'notes.coffre'), 'utf8')).toBe('actuel')

    // Rien hors des coffres connus, et rien par défaut.
    await post(url, { action: 'effacer', coffre: `${vault}/../..` })
    await post(url, { action: 'effacer' })
    expect(await readdir(join(folder, 'historique'))).toEqual(['1.coffre'])
    await post(url, { action: 'effacer', coffre: '' })
    expect(await readdir(join(folder, 'historique'))).toEqual([])
  })

  it('supprime un coffre après confirmation, puis le restaure avec le même lien', async () => {
    const url = await open()
    const token = shownToken(await add(url, 'Camille'))
    await (await guests.find(token))!.write(Buffer.from('contenu'), null)
    const vault = (await guests.list())[0]!.folder

    expect(await post(url, { action: 'supprimer', coffre: vault })).toContain('« Camille » ?')
    expect(await guests.find(token)).not.toBeNull()

    expect(await post(url, { action: 'confirmer', coffre: vault })).toContain('Corbeille')
    expect(await guests.find(token)).toBeNull()
    expect(await guests.list()).toEqual([])
    // Double clic, ou page restée ouverte.
    expect(await post(url, { action: 'confirmer', coffre: vault })).toContain('Recommence')

    const [trashed] = await guests.trash()
    expect(await post(url, { action: 'restaurer', coffre: trashed!.id })).toContain('restauré')
    const restored = (await guests.find(token))!
    expect((await restored.read())!.toString()).toBe('contenu')
    expect(await readdir(join(folder, vault, 'historique'))).toHaveLength(1)
    expect(await guests.trash()).toEqual([])
    expect(await post(url, { action: 'restaurer', coffre: trashed!.id })).toContain(
      'plus dans la corbeille',
    )
  })

  describe('coffre principal supprimé', () => {
    const remove = (url: string, empreinte = fingerprintOf(MAIN)) =>
      post(url, { action: 'confirmer', coffre: '', empreinte })
    const restore = async (url: string) =>
      post(url, { action: 'restaurer', coffre: (await guests.trash())[0]!.id })
    beforeEach(async () => {
      await mkdir(join(folder, 'historique'))
      await writeFile(join(folder, 'historique', '1.coffre'), 'ancien')
      await writeFile(join(folder, 'notes.coffre'), 'contenu')
    })

    it('le met à la corbeille après confirmation, et repart d’un coffre vide', async () => {
      const url = await open()
      expect(
        await post(url, { action: 'supprimer', coffre: '', empreinte: fingerprintOf(MAIN) }),
      ).toContain('coffre vide ?')
      expect(await readFile(join(folder, 'notes.coffre'), 'utf8')).toBe('contenu')

      const html = await remove(url)
      const { token } = await loadAccess(folder)
      expect(token).not.toBe(MAIN)
      expect(html).toContain(`#${token}`)
      expect(html).not.toContain(MAIN)
      expect(restarts).toBe(1)
      expect(await readdir(folder)).not.toContain('notes.coffre')
      expect(await readdir(join(folder, 'historique'))).toEqual([])

      // Page rechargée après que le nouveau coffre a servi.
      await writeFile(join(folder, 'notes.coffre'), 'nouveau')
      expect(await remove(url)).toContain('été supprimé')
      expect(await readFile(join(folder, 'notes.coffre'), 'utf8')).toBe('nouveau')
      expect((await loadAccess(folder)).token).toBe(token)
      expect(await guests.trash()).toHaveLength(1)
    })

    it('le restaure à côté du nouveau, avec son lien et ses anciennes versions', async () => {
      const url = await open()
      await remove(url)
      await writeFile(join(folder, 'notes.coffre'), 'nouveau')
      expect(await restore(url)).not.toContain(MAIN)
      expect((await (await guests.find(MAIN))!.read())!.toString()).toBe('contenu')
      expect(await readdir(join(folder, 'coffres', fingerprintOf(MAIN), 'historique'))).toEqual([
        '1.coffre',
      ])
      expect(await readFile(join(folder, 'notes.coffre'), 'utf8')).toBe('nouveau')
    })

    it('masqué, ne donne jamais un nouveau lien à qui ignore l’ancien', async () => {
      const url = await open()
      await post(url, { action: 'masquer', empreinte: fingerprintOf(MAIN) })
      await remove(url)
      await restore(url)
      const renew = async (lien: string) =>
        post(url, { action: 'renouveler', coffre: (await guests.list())[0]!.folder, lien })
      expect(await renew('')).toContain('pas le lien actuel')
      expect(await renew(fingerprintOf(MAIN))).toContain('pas le lien actuel')

      // Supprimé puis restauré encore, ou son lien changé, il reste protégé.
      await post(url, { action: 'confirmer', coffre: (await guests.list())[0]!.folder })
      await restore(url)
      expect(await renew('')).toContain('pas le lien actuel')
      const renewed = shownToken(await renew(MAIN))
      expect((await (await guests.find(renewed))!.read())!.toString()).toBe('contenu')
      expect(await renew(MAIN)).toContain('pas le lien actuel')
    })

    describe('coupé net', () => {
      const id = fingerprintOf(MAIN)
      const trashed = () => join(folder, 'corbeille', id)
      beforeEach(async () => {
        await open()
        await writeFile(join(folder, 'jeton'), MAIN)
        await mkdir(join(trashed(), 'historique'), { recursive: true })
        await writeFile(join(trashed(), 'nom'), 'Ancien coffre principal')
      })

      it('avant le départ des notes, ne supprime rien et ne laisse rien dans la corbeille', async () => {
        await writeFile(join(folder, 'corbeille', `${id}_5`), '')
        expect((await loadMainAccess(folder)).token).toBe(MAIN)
        expect(await readFile(join(folder, 'notes.coffre'), 'utf8')).toBe('contenu')
        expect(await readdir(join(folder, 'historique'))).toEqual(['1.coffre'])
        expect(await readdir(join(folder, 'corbeille'))).toEqual([])
      })

      it('n’efface pas un historique resté seul dans la corbeille', async () => {
        await writeFile(join(trashed(), 'historique', '0.coffre'), 'ancien')
        expect((await loadMainAccess(folder)).token).toBe(MAIN)
        expect(await readdir(join(trashed(), 'historique'))).toEqual(['0.coffre'])
      })

      it('ne vide pas la corbeille si le jeton est abîmé', async () => {
        await writeFile(join(folder, 'jeton'), 'sha256:')
        await loadMainAccess(folder)
        expect(await readdir(join(folder, 'corbeille'))).toEqual([id])
        await expect(guests.discardMain('', true)).rejects.toThrow('abîmé')
        expect(await readdir(join(folder, 'corbeille'))).toEqual([id])
      })

      it('remet tout en place si l’historique ne peut pas partir', async () => {
        await writeFile(join(folder, 'historique', '2.coffre'), 'ancien')
        // Un dossier non vide à cette place : le renommage échoue.
        await mkdir(join(trashed(), 'historique', '2.coffre', 'x'), { recursive: true })
        await expect(guests.discardMain(id, false)).rejects.toThrow('2.coffre')
        expect(await readFile(join(folder, 'notes.coffre'), 'utf8')).toBe('contenu')
        expect(await readdir(join(folder, 'historique'))).toContain('1.coffre')
      })

      it('n’écrase jamais des notes déjà dans la corbeille', async () => {
        await writeFile(join(trashed(), 'notes.coffre'), 'premier')
        await expect(guests.discardMain(id, false)).rejects.toThrow('attendent déjà')
        expect(await readFile(join(trashed(), 'notes.coffre'), 'utf8')).toBe('premier')
        expect(await readFile(join(folder, 'notes.coffre'), 'utf8')).toBe('contenu')
      })

      it('après leur départ, finit au démarrage suivant, avec l’historique', async () => {
        await rename(join(folder, 'notes.coffre'), join(trashed(), 'notes.coffre'))
        const { token } = await loadMainAccess(folder)
        expect(token).not.toBe(MAIN)
        expect((await loadMainAccess(folder)).token).toBe(token)
        expect(await readdir(join(folder, 'historique'))).toEqual([])
        await guests.restore(id)
        expect((await (await guests.find(MAIN))!.read())!.toString()).toBe('contenu')
        expect(await readdir(join(folder, 'coffres', id, 'historique'))).toEqual(['1.coffre'])
      })
    })
  })

  it('ne supprime rien hors des coffres connus', async () => {
    const url = await open()
    await writeFile(join(folder, 'notes.coffre'), 'principal')
    for (const coffre of ['..', 'coffres/..']) await post(url, { action: 'confirmer', coffre })
    await post(url, { action: 'confirmer' })
    expect(await readdir(folder)).toEqual(['notes.coffre'])
  })

  it('restaure sous un autre nom si le sien a été repris', async () => {
    const url = await open()
    await add(url, 'Camille')
    await post(url, { action: 'confirmer', coffre: (await guests.list())[0]!.folder })
    await add(url, 'camille')
    const [trashed] = await guests.trash()
    await post(url, { action: 'restaurer', coffre: trashed!.id })
    expect((await guests.list()).map(({ name }) => name)).toEqual(['camille', 'Camille (2)'])
  })

  it('efface après 30 jours en corbeille, comptés heure par heure', async () => {
    const url = await open()
    const trash = join(folder, 'corbeille')
    const discarded = async (name: string, hours: number) => {
      await add(url, name)
      const id = (await guests.list())[0]!.folder.split('/')[1]!
      await guests.discard(id)
      if (hours) await writeFile(join(trash, `${id}_${hours}`), '')
      return id
    }
    const recent = await discarded('Récent', 0)
    await discarded('Ancien', TRASH_DAYS * 24 - 2)
    const names = async () => (await guests.trash()).map(({ name }) => name)
    await guests.ageTrash()
    expect(await names()).toEqual(['Ancien', 'Récent'])
    await guests.ageTrash()
    expect(await names()).toEqual(['Récent'])
    expect(await readdir(trash)).toEqual([recent, `${recent}_2`])

    // Restauré puis supprimé de nouveau : le délai repart de zéro.
    await guests.restore(recent)
    expect(await readdir(trash)).toEqual([])
    await guests.discard(recent)
    await guests.ageTrash()
    expect(await readdir(trash)).toEqual([recent, `${recent}_1`])
  })

  it('efface tout de suite un coffre de la corbeille, après confirmation', async () => {
    const url = await open()
    await add(url, 'Camille')
    await guests.discard((await guests.list())[0]!.folder)
    const { id } = (await guests.trash())[0]!
    expect(await post(url, { action: 'effacer-definitif', coffre: id })).toContain('« Camille » ?')
    expect(await guests.trash()).toHaveLength(1)
    await post(url, { action: 'confirmer-definitif', coffre: '../coffres' })
    expect(await post(url, { action: 'confirmer-definitif', coffre: id })).toContain('» effacé')
    expect(await readdir(join(folder, 'corbeille'))).toEqual([])
    expect(await post(url, { action: 'restaurer', coffre: id })).toContain('plus dans la corbeille')
  })

  it("n'ouvre pas de coffre tant que l'adresse n'est pas connue", async () => {
    connection = { step: 'https' }
    const html = await add(await open(), 'Camille')
    expect(html).toContain("Rien n'a été fait")
    expect(html).not.toContain('http-equiv="refresh"')
    expect(await guests.list()).toEqual([])
  })

  it("prévient de l'expiration, sauf si elle est désactivée", async () => {
    const url = await open()
    expect(await (await fetch(url)).text()).not.toContain('Disable key expiry')
    connection = { ...ready, expires: new Date(Date.now() + 90 * 24 * 60 * 60_000) }
    expect(await (await fetch(url)).text()).toContain('Disable key expiry')
  })
})

it('un coffre retiré pendant sa préparation ne se rouvre pas', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'retire-'))
  await expect(new VaultStorage(join(parent, 'retire')).prepare()).rejects.toThrow('ENOENT')
  expect(await readdir(parent)).toEqual([])
  await rm(parent, { recursive: true })
})

it('un programme qui ne veut pas s’arrêter est coupé, puis relancé', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'relance-'))
  const starts = async () =>
    (await readFile(join(folder, 'departs'), 'utf8').catch(() => '')).split('\n').length - 1
  const processes = new Processes()
  const program = processes.keep('sh', [
    '-c',
    `trap '' TERM; echo >> ${folder}/departs; while :; do sleep 0.1; done`,
  ])
  await expect.poll(starts).toBe(1)
  program.restart()
  await expect.poll(starts, { timeout: 12_000, interval: 200 }).toBe(2)

  // Coupé pendant l'opération, il ne repart qu'après, même si elle échoue.
  let finish = () => {}
  let running = false
  const operation = program.whileStopped(async () => {
    running = true
    await new Promise<void>((resolve) => (finish = resolve))
    throw new Error('raté')
  })
  await expect.poll(() => running, { timeout: 6000 }).toBe(true)
  await new Promise((resolve) => setTimeout(resolve, 5500))
  expect(await starts()).toBe(2)
  finish()
  await expect(operation).rejects.toThrow('raté')
  await expect.poll(starts, { timeout: 12_000 }).toBe(3)

  // L'arrêt attend aussi une opération en cours.
  let done = false
  void program.whileStopped(async () => {
    await new Promise((resolve) => setTimeout(resolve, 500))
    done = true
  })
  await processes.stop()
  expect(done).toBe(true)
  await rm(folder, { recursive: true })
}, 40_000)
