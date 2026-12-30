// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createSharedVault } from '@/crypto/vault'
import type { Share } from '@/model/items'
import { createInvitation, readInvitation, takeInvitation } from '../invitation'

const CODE = 'c'.repeat(64)
let stored: Uint8Array<ArrayBuffer> | null
let taken: number

beforeEach(() => {
  stored = null
  taken = 0
  vi.stubGlobal('location', { origin: 'https://notes.exemple.fr' })
  vi.stubGlobal('fetch', async (_url: string, { method, body }: RequestInit) => {
    if (method === 'POST') {
      stored = body as Uint8Array<ArrayBuffer>
      return new Response(CODE, { status: 201 })
    }
    taken++
    return stored ? new Response(stored) : new Response(null, { status: 404 })
  })
})
afterEach(() => vi.unstubAllGlobals())

it('se relit quels que soient la clé et le nom, sans rien montrer au serveur', async () => {
  const { header, secret } = await createSharedVault()
  const base = { id: 'p', type: 'share' as const, versions: {}, updatedAt: 1, header, secret }
  // Plusieurs clés : seules certaines contiennent des caractères délicats.
  for (const name of ['Été', 'a&b=c#d+e %20', '« 🏠 »', ...Array(20).fill('Maison')]) {
    const share: Share = { ...base, name, url: 'https://exemple.fr/api/coffre', token: 'jeton' }
    const link = await createInvitation(share)
    expect(link).toMatch(/^https:\/\/notes\.exemple\.fr\/rejoindre#[\w-]+$/)
    expect(new TextDecoder().decode(stored!)).not.toContain('jeton')
    const invitation = readInvitation(decodeURIComponent(link))!
    expect(invitation).toMatchObject({ name, url: share.url })
    expect(await takeInvitation(invitation)).toEqual({ token: 'jeton', secret })
  }
})

it('un lien coupé est refusé avant d’être pris sur le serveur', async () => {
  const { header, secret } = await createSharedVault()
  const link = await createInvitation({
    id: 'p',
    type: 'share',
    versions: {},
    updatedAt: 1,
    header,
    secret,
    name: 'Maison',
    url: 'https://exemple.fr/api/coffre',
    token: 'jeton',
  })
  for (const cut of [1, 10, 100, link.length - 40])
    expect(readInvitation(link.slice(0, -cut))).toBeNull()
  expect(taken).toBe(0)
})
