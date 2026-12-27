import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GuestVaults } from '../guests.ts'
import { createPage } from '../homeassistant/page.ts'
import { connectionOf, type Connection } from '../homeassistant/tailscale.ts'

const HOST = 'notes.exemple.ts.net'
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

  async function open(allowedFrom = '127.0.0.1') {
    page = createPage({ token: 'a'.repeat(64), guests, connection: () => connection, allowedFrom })
    await new Promise<void>((resolve) => page.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(page.address() as AddressInfo).port}/`
  }
  const add = (url: string, nom: string) =>
    fetch(url, { method: 'POST', body: new URLSearchParams({ nom }) }).then((r) => r.text())

  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'addon-'))
    guests = new GuestVaults(folder)
    connection = ready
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
    const token = /#([0-9a-f]{64})/g
    const html = await add(url, 'Camille')
    const links = [...html.matchAll(token)].map((match) => match[1]!)
    const added = links.find((link) => link !== 'a'.repeat(64))!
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

  it("n'ouvre pas de coffre tant que l'adresse n'est pas connue", async () => {
    connection = { step: 'https' }
    expect(await add(await open(), 'Camille')).toContain('Activer HTTPS')
    expect(await guests.list()).toEqual([])
  })

  it("prévient de l'expiration, sauf si elle est désactivée", async () => {
    const url = await open()
    expect(await (await fetch(url)).text()).not.toContain('Disable key expiry')
    connection = { ...ready, expires: new Date(Date.now() + 90 * 24 * 60 * 60_000) }
    expect(await (await fetch(url)).text()).toContain('Disable key expiry')
  })
})
