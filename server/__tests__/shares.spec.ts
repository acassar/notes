import { mkdtemp, rm } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GuestVaults, SHARES_PER_VAULT } from '../guests.ts'
import { INVITATION_HOURS, LARGEST_INVITATION } from '../invitations.ts'
import { createVaultServer } from '../server.ts'
import { VaultStorage } from '../storage.ts'
import { fingerprintOf } from '../token.ts'

const MAIN = 'a'.repeat(64)
let folder: string
let guests: GuestVaults
let server: ReturnType<typeof createVaultServer>
let origin: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'coffre-'))
  const storage = new VaultStorage(folder)
  await storage.prepare()
  guests = new GuestVaults(folder)
  server = createVaultServer({ storage, fingerprint: fingerprintOf(MAIN), guests, maxBytes: 100 })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  vi.useRealTimers()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await rm(folder, { recursive: true })
})

const call = (method: string, path: string, token: string, body?: string) =>
  fetch(`${origin}/api/coffre${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'If-None-Match': '*' },
    body,
  })
const createShared = async (token = MAIN) => (await call('POST', '', token)).text()

describe('coffres partagés', () => {
  it('se créent avec un coffre du serveur, et seulement avec', async () => {
    expect((await call('POST', '', 'b'.repeat(64))).status).toBe(401)
    const camille = await guests.add('Camille')
    const shared = await createShared(camille)
    await createShared()
    expect((await call('GET', '', shared)).status).toBe(404)
    expect((await call('PUT', '', shared, 'contenu')).status).toBe(204)
    expect((await guests.list()).map(({ name, shared }) => [name, shared])).toEqual([
      ['Camille', false],
      ['Partage', true],
      ['Partage de Camille', true],
    ])
    // Un membre du partage n'a pas forcément de coffre ici : il ne peut pas en créer d'autres.
    expect((await call('POST', '', shared)).status).toBe(409)
  })

  it('sont limités en nombre, même demandés tous à la fois', async () => {
    const answers = await Promise.all(
      Array.from({ length: SHARES_PER_VAULT + 3 }, () => call('POST', '', MAIN)),
    )
    expect(answers.filter(({ status }) => status === 201)).toHaveLength(SHARES_PER_VAULT)
    expect(answers.filter(({ status }) => status === 409)).toHaveLength(3)
    const [first] = await guests.list()
    await guests.discard(first!.folder)
    expect((await call('POST', '', MAIN)).status).toBe(201)
  })
})

describe('invitations', () => {
  const invite = async (token: string, content = 'secret') =>
    (await call('POST', '/invitations', token, content)).text()

  it('ne servent qu’une fois, même prises en même temps', async () => {
    const code = await invite(await createShared())
    const answers = await Promise.all([1, 2, 3].map(() => call('DELETE', '/invitations', code)))
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 404, 404])
    expect(await answers.find(({ status }) => status === 200)!.text()).toBe('secret')
  })

  it('se demandent aussi à l’ancienne adresse des coffres', async () => {
    const answer = await fetch(`${origin}/api/coffres/invitations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await createShared()}` },
      body: 'secret',
    })
    expect(answer.status).toBe(201)
    expect((await call('DELETE', '/invitations', await answer.text())).status).toBe(200)
  })

  it('expirent', async () => {
    const code = await invite(await createShared())
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + INVITATION_HOURS * 60 * 60_000 + 1 })
    expect((await call('DELETE', '/invitations', code)).status).toBe(404)
  })

  it('ne concernent que les coffres partagés, et restent petites', async () => {
    const camille = await guests.add('Camille')
    for (const [token, status] of [
      [MAIN, 401],
      ['b'.repeat(64), 401],
      [camille, 403],
    ] as const)
      expect((await call('POST', '/invitations', token, 'x')).status).toBe(status)
    const shared = await createShared()
    const large = 'x'.repeat(LARGEST_INVITATION + 1)
    expect((await call('POST', '/invitations', shared, large)).status).toBe(413)
    expect((await call('GET', '/invitations', shared)).status).toBe(405)
  })

  it('meurent avec le coffre : supprimé, il n’en accepte plus', async () => {
    const shared = await createShared()
    await guests.discard((await guests.list())[0]!.folder)
    expect((await call('POST', '/invitations', shared, 'x')).status).toBe(401)
  })
})
