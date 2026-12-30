/**
 * Fusion de deux copies du coffre.
 *
 * Chaque élément porte un vecteur de versions. Si l'un descend de l'autre, il le remplace. S'ils ont
 * divergé, le plus récent garde sa place et le texte de l'autre devient une « copie en conflit » :
 * aucune frappe n'est perdue. Tout est déterministe, donc deux appareils qui font la même fusion
 * chacun de leur côté obtiennent le même résultat.
 *
 * Une note partagée a deux vecteurs : celui de la note, propre à la personne (carnet, tags,
 * épingle…), et celui de son titre et de son texte, commun à tous. Chaque partie suit le sien.
 */
import type { Deleted, Item, Note, NoteShare, Versions } from './items'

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

/** Petite empreinte (FNV-1a) : distingue deux textes, sans rien garantir de plus. */
function shortHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193)
  return (hash >>> 0).toString(16)
}

function pickWinner(a: Item, b: Item): [winner: Item, loser: Item] {
  // Une suppression ne l'emporte jamais sur une modification faite en parallèle.
  if ((a.type === 'deleted') !== (b.type === 'deleted'))
    return a.type === 'deleted' ? [b, a] : [a, b]
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? [a, b] : [b, a]
  return stable(a) > stable(b) ? [a, b] : [b, a]
}

/** Ce que les autres personnes voient d'une note partagée : ni carnet, ni tags, ni épingle. */
export function sharedPart(item: (Note | Deleted) & { share: NoteShare }): Note | Deleted {
  const { id, share } = item
  const { versions, updatedAt } = share
  if (item.type === 'deleted' || !isActive(item))
    return { id, type: 'deleted', versions, updatedAt }
  return {
    id,
    type: 'note',
    title: item.title,
    doc: item.doc,
    notebookId: null,
    tags: [],
    pinned: false,
    favorite: false,
    createdAt: item.createdAt,
    trashedAt: null,
    versions,
    updatedAt,
  }
}

type Shared = Note & { share: NoteShare }
const hasShare = (note: Note): note is Shared => !!note.share
/** Vrai si son titre et son texte suivent le partage. */
export const isActive = (note: Note) => !!note.share && !note.share.stopped && !note.share.left

/**
 * `keepShared` : les deux textes étaient dans le partage, la copie y va aussi. Sinon, une personne qui
 * règle le conflit dans son propre coffre ferait disparaître un des textes chez les autres.
 */
export function conflictCopy(loser: Note, keepShared = false): Note {
  const { share, ...own } = loser
  // Les autres personnes font la même copie avec le seul vecteur qu'elles connaissent.
  const origin = Object.entries(share && isActive(loser) ? share.versions : loser.versions)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([device, count]) => `${device}.${count}`)
    .join('_')
  // À la fin d'un partage, deux appareils peuvent garder des textes différents sous le même numéro.
  const text = share && !isActive(loser) ? `_${shortHash(textOf(loser))}` : ''
  return {
    ...own,
    id: `${loser.id}~${origin}${text}`,
    title: `${loser.title || 'Sans titre'} (copie en conflit)`,
    pinned: false,
    ...(keepShared && share && { share }),
  }
}

interface Combined {
  /** `ours` ou `theirs` lui-même si l'un des deux suffit. */
  item: Item
  copy?: Note
}

/** L'élément entier suit son seul vecteur. */
function combineWhole(ours: Item, theirs: Item): Combined {
  const order = compareVersions(ours.versions, theirs.versions)
  if (order === 'same' || order === 'newer') return { item: ours }
  if (order === 'older') return { item: theirs }
  const [winner, loser] = pickWinner(ours, theirs)
  const diverged =
    winner.type === 'note' && loser.type === 'note' && textOf(winner) !== textOf(loser)
  return {
    item: { ...winner, versions: joinVersions(ours.versions, theirs.versions) },
    ...(diverged && { copy: conflictCopy(loser) }),
  }
}

function combineNotes(ours: Note, theirs: Note): Combined {
  if (hasShare(ours) && hasShare(theirs) && ours.share.id === theirs.share.id) {
    const order = compareVersions(ours.share.versions, theirs.share.versions)
    if (order !== 'same' && (isActive(ours) || isActive(theirs)))
      return combineParts(ours, theirs, order)
    // Un côté la croit partagée, l'autre à part. Revenue depuis : la remettre à part ferait
    // recommencer sans fin. Sinon, ce côté n'a pas encore vu le départ.
    if (
      isActive(ours) !== isActive(theirs) &&
      compareVersions(ours.versions, theirs.versions) === 'diverged'
    ) {
      const [shared, apart] = isActive(ours) ? [ours, theirs] : [theirs, ours]
      const newest = (shared.share.returns ?? 0) > (apart.share.returns ?? 0) ? shared : apart
      return combineParts(ours, theirs, newest === ours ? 'newer' : 'older')
    }
    // Le partage est fini des deux côtés : le texte est redevenu personnel.
    // À sa fin, un des appareils de la personne n'avait peut-être pas reçu le dernier texte.
    const uneven =
      compareVersions(ours.versions, theirs.versions) === 'same' && textOf(ours) !== textOf(theirs)
    const { item, copy }: Combined = uneven
      ? { item: pickWinner(ours, theirs)[0] }
      : combineWhole(ours, theirs)
    if (order === 'same') return { item, copy }
    const newest = order === 'older' ? theirs : ours
    if (
      order !== 'diverged' &&
      compareVersions(newest.versions, item.versions) === 'same' &&
      (!uneven || item === newest)
    )
      return { item: newest, copy }
    const versions = joinVersions(ours.share.versions, theirs.share.versions)
    return { item: { ...(item as Note), share: { ...newest.share, versions } }, copy }
  }
  // Partagée ici pendant qu'elle était modifiée là : le partage est gardé, et l'autre texte à côté.
  if (isActive(ours) && !theirs.share) return combineParts(ours, theirs, 'newer')
  if (isActive(theirs) && !ours.share) return combineParts(ours, theirs, 'older')
  const whole = combineWhole(ours, theirs)
  const share = ours.share ?? theirs.share
  // Une fin de partage ne s'oublie pas : elle doit partir, et la note pouvoir reprendre sa place.
  if (!share || (ours.share && theirs.share) || (whole.item as Note).share) return whole
  return { ...whole, item: { ...(whole.item as Note), share } }
}

/** `order` : celui du titre et du texte, qui peut différer de celui du reste de la note. */
function combineParts(ours: Note, theirs: Note, order: Exclude<Order, 'same'>): Combined {
  const own = compareVersions(ours.versions, theirs.versions)
  let text = order === 'older' ? theirs : ours
  if (order === 'diverged') {
    const [winner] = pickWinner(sharedPart(ours as Shared), sharedPart(theirs as Shared))
    // Les deux vecteurs ont divergé : ils disent forcément de quel côté vient le gagnant.
    if (compareVersions(winner.versions, theirs.share!.versions) === 'same') text = theirs
  }
  const other = text === ours ? theirs : ours
  // Rien de neuf dans l'autre : inutile d'en faire une troisième version.
  if (order !== 'diverged' && (own === 'same' || own === (text === ours ? 'newer' : 'older')))
    return { item: text }
  let rest = own === 'older' ? theirs : ours
  if (own === 'diverged') [rest] = pickWinner(ours, theirs) as [Note, Note]
  const { share: _, ...restOnly } = rest
  const returns = Math.max(ours.share?.returns ?? 0, theirs.share?.returns ?? 0)
  const item: Note = {
    ...restOnly,
    title: text.title,
    doc: text.doc,
    updatedAt: Math.max(ours.updatedAt, theirs.updatedAt),
    versions: joinVersions(ours.versions, theirs.versions),
    share: {
      ...text.share!,
      versions: joinVersions(ours.share?.versions ?? {}, theirs.share?.versions ?? {}),
      ...(returns && { returns }),
    },
  }
  // Un texte hors partage n'est compté que par le vecteur de la note : il faut le regarder aussi.
  const otherIsAhead = own === 'diverged' || own === (other === ours ? 'newer' : 'older')
  const unseen = order === 'diverged' || (!isActive(other) && otherIsAhead)
  return {
    item,
    ...(unseen &&
      textOf(text) !== textOf(other) && {
        copy: conflictCopy(other, order === 'diverged' && isActive(other)),
      }),
  }
}

const isSame = (a: Item, b: Item) =>
  compareVersions(a.versions, b.versions) === 'same' &&
  compareVersions(shareVersions(a), shareVersions(b)) === 'same' &&
  !(a.type === 'note' && b.type === 'note' && !isActive(a) && a.share && textOf(a) !== textOf(b))
const shareVersions = (item: Item): Versions =>
  item.type === 'note' ? (item.share?.versions ?? {}) : {}

const combine = (ours: Item, theirs: Item): Combined =>
  ours.type === 'note' && theirs.type === 'note'
    ? combineNotes(ours, theirs)
    : combineWhole(ours, theirs)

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
    const { item, copy } = combine(ours, theirs)
    if (item !== ours) changed.set(item.id, item)
    if (copy && !current(copy.id)) changed.set(copy.id, copy)
    if (item !== theirs && !(item === ours && isSame(ours, theirs))) remoteIsBehind = true
  }

  for (const id of local.keys()) if (!seen.has(id)) remoteIsBehind = true
  return { changed: [...changed.values()], remoteIsBehind }
}
