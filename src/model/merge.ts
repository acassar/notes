/**
 * Fusion de deux copies du coffre.
 *
 * Chaque élément porte un vecteur de versions. Si l'un descend de l'autre, il le remplace. S'ils ont
 * divergé, le plus récent garde sa place et le texte de l'autre devient une « copie en conflit » :
 * aucune frappe n'est perdue. Tout est déterministe, donc deux appareils qui font la même fusion
 * chacun de leur côté obtiennent le même résultat.
 */
import type { Item, Note, Versions } from './items'

type Order = 'same' | 'newer' | 'older' | 'diverged'

export function compareVersions(a: Versions, b: Versions): Order {
  let ahead = false
  let behind = false
  for (const device of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const difference = (a[device] ?? 0) - (b[device] ?? 0)
    if (difference > 0) ahead = true
    if (difference < 0) behind = true
  }
  if (ahead && behind) return 'diverged'
  return ahead ? 'newer' : behind ? 'older' : 'same'
}

export function joinVersions(a: Versions, b: Versions): Versions {
  const joined = { ...a }
  for (const [device, count] of Object.entries(b))
    joined[device] = Math.max(joined[device] ?? 0, count)
  return joined
}

/** JSON aux clés triées, pour comparer des contenus venus d'appareils différents. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  )
}

export const textOf = (note: Note) => stable([note.title, note.doc])

function pickWinner(a: Item, b: Item): [winner: Item, loser: Item] {
  // Une suppression ne l'emporte jamais sur une modification faite en parallèle.
  if ((a.type === 'deleted') !== (b.type === 'deleted'))
    return a.type === 'deleted' ? [b, a] : [a, b]
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? [a, b] : [b, a]
  return stable(a) > stable(b) ? [a, b] : [b, a]
}

export function conflictCopy(loser: Note): Note {
  const origin = Object.entries(loser.versions)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([device, count]) => `${device}.${count}`)
    .join('_')
  return {
    ...loser,
    id: `${loser.id}~${origin}`,
    title: `${loser.title || 'Sans titre'} (copie en conflit)`,
    pinned: false,
  }
}

export interface MergeResult {
  /** Éléments à enregistrer ici. */
  changed: Item[]
  /** Vrai si l'autre copie n'a pas tout ce que nous avons. */
  remoteIsBehind: boolean
}

export function mergeItems(local: ReadonlyMap<string, Item>, remote: readonly Item[]): MergeResult {
  const changed = new Map<string, Item>()
  const current = (id: string) => changed.get(id) ?? local.get(id)
  const seen = new Set<string>()
  let remoteIsBehind = false

  for (const theirs of remote) {
    seen.add(theirs.id)
    const ours = current(theirs.id)
    if (!ours) {
      changed.set(theirs.id, theirs)
      continue
    }
    const order = compareVersions(ours.versions, theirs.versions)
    if (order === 'same') continue
    if (order === 'newer') {
      remoteIsBehind = true
      continue
    }
    if (order === 'older') {
      changed.set(theirs.id, theirs)
      continue
    }
    remoteIsBehind = true
    const [winner, loser] = pickWinner(ours, theirs)
    changed.set(winner.id, {
      ...winner,
      versions: joinVersions(ours.versions, theirs.versions),
    })
    if (winner.type === 'note' && loser.type === 'note' && textOf(winner) !== textOf(loser)) {
      const copy = conflictCopy(loser)
      if (!current(copy.id)) changed.set(copy.id, copy)
    }
  }

  for (const id of local.keys()) if (!seen.has(id)) remoteIsBehind = true
  return { changed: [...changed.values()], remoteIsBehind }
}
