import { describe, expect, it } from 'vitest'
import type { Item, Note, Versions } from '../items'
import { compareVersions, mergeItems } from '../merge'

const note = (
  text: string,
  versions: Versions,
  updatedAt = 1,
  extra: Partial<Note> = {},
): Note => ({
  id: 'n1',
  type: 'note',
  title: text,
  doc: { type: 'doc', content: [] },
  notebookId: null,
  tags: [],
  pinned: false,
  favorite: false,
  createdAt: 0,
  trashedAt: null,
  versions,
  updatedAt,
  ...extra,
})
const deleted = (versions: Versions, updatedAt = 1): Item => ({
  id: 'n1',
  type: 'deleted',
  versions,
  updatedAt,
})
const map = (...items: Item[]) => new Map(items.map((item) => [item.id, item]))

/** Applique la fusion et rend l'état local obtenu. */
function merged(local: Map<string, Item>, remote: Item[]) {
  const next = new Map(local)
  for (const item of mergeItems(local, remote).changed) next.set(item.id, item)
  return next
}

describe('fusion', () => {
  it('compare les versions', () => {
    expect(compareVersions({ a: 1 }, { a: 1 })).toBe('same')
    expect(compareVersions({ a: 2 }, { a: 1 })).toBe('newer')
    expect(compareVersions({ a: 1 }, { a: 1, b: 1 })).toBe('older')
    expect(compareVersions({ a: 2 }, { a: 1, b: 1 })).toBe('diverged')
  })

  it('prend la version qui descend de la nôtre, même si son horloge retarde', () => {
    const result = mergeItems(map(note('avant', { a: 1 }, 100)), [note('après', { a: 1, b: 1 }, 5)])
    expect(result.changed.map((item) => (item as Note).title)).toEqual(['après'])
    expect(result.remoteIsBehind).toBe(false)
  })

  it("garde la nôtre si l'autre copie a été écrasée par une plus ancienne", () => {
    const result = mergeItems(map(note('récent', { a: 2 })), [note('ancien', { a: 1 }, 999)])
    expect(result).toEqual({ changed: [], remoteIsBehind: true })
  })

  it('garde les deux textes quand deux appareils ont modifié la même note', () => {
    const ours = note('ici', { a: 2 }, 10)
    const theirs = note('là-bas', { a: 1, b: 1 }, 20)
    const here = merged(map(ours), [theirs])
    const there = merged(map(theirs), [ours])
    expect([...here.values()].map((item) => (item as Note).title).sort()).toEqual([
      'ici (copie en conflit)',
      'là-bas',
    ])
    // Les deux appareils arrivent au même résultat, chacun de son côté.
    expect(Object.fromEntries(there)).toEqual(Object.fromEntries(here))
    expect(mergeItems(here, [...there.values()])).toEqual({ changed: [], remoteIsBehind: false })
  })

  it('ne crée pas de copie si seul le rangement diffère', () => {
    const here = merged(map(note('texte', { a: 2 }, 10, { pinned: true })), [
      note('texte', { a: 1, b: 1 }, 20),
    ])
    expect(here.size).toBe(1)
    expect(here.get('n1')!.versions).toEqual({ a: 2, b: 1 })
  })

  it('propage une suppression, mais pas par-dessus une modification faite en parallèle', () => {
    expect(merged(map(note('x', { a: 1 })), [deleted({ a: 1, b: 1 })]).get('n1')!.type).toBe(
      'deleted',
    )
    const here = merged(map(note('modifiée', { a: 2 }, 10)), [deleted({ a: 1, b: 1 }, 20)])
    expect(here.get('n1')!.type).toBe('note')
    expect(here.size).toBe(1)
  })

  it("signale ce que l'autre copie n'a pas", () => {
    expect(mergeItems(map(note('x', { a: 1 })), []).remoteIsBehind).toBe(true)
  })
})
