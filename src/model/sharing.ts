/**
 * Le pont entre un coffre personnel et un coffre partagé.
 *
 * Chaque personne garde ses notes dans son coffre. Une note partagée y porte un lien (`share`), et
 * son titre, son texte et ses images sont recopiés dans le coffre partagé. `known` est le contenu de
 * ce coffre tel qu'on l'a vu en dernier : vide au lancement, jusqu'à la première lecture.
 */
import type { Item, Note, NoteShare, Picture, Versions } from './items'
import { compareVersions, conflictCopy, isActive, joinVersions, sharedPart, textOf } from './merge'
import { pictureIds } from './text'

type Items = ReadonlyMap<string, Item>

/**
 * Le compteur de l'appareil pour ce qui est partagé. Distinct de celui de ses notes : deux copies en
 * conflit, nées l'une dans le coffre personnel et l'autre dans le partage, ne se confondent pas.
 */
export const sharedCounter = (deviceId: string) => `p${deviceId}`

export const above = (versions: Versions, deviceId: string): Versions => ({
  ...versions,
  [deviceId]: (versions[deviceId] ?? 0) + 1,
})

/**
 * Ce que le coffre partagé doit contenir. Rien n'en est retiré en silence : une note qu'on ne veut
 * plus chez soi y reste pour les autres, tant que personne n'arrête de la partager.
 */
export function outgoing(shareId: string, mine: Items, known: Items, deviceId: string) {
  const result = new Map<string, Item>(known)
  for (const item of mine.values()) {
    if ((item.type !== 'note' && item.type !== 'deleted') || item.share?.id !== shareId) continue
    if (item.share.left) continue
    const part = sharedPart({ ...item, share: item.share })
    const theirs = known.get(item.id)
    if (!theirs || ['newer', 'diverged'].includes(compareVersions(part.versions, theirs.versions)))
      result.set(item.id, part)
  }

  const shown = new Set<string>()
  for (const item of result.values())
    if (item.type === 'note') for (const id of pictureIds(item.doc)) shown.add(id)
  for (const id of shown) {
    const there = result.get(id)
    const here = mine.get(id)
    if (there?.type === 'picture' || here?.type !== 'picture') continue
    // Retirée du partage puis remise : elle doit passer par-dessus sa suppression.
    result.set(id, there ? { ...here, versions: above(there.versions, deviceId) } : here)
  }
  for (const item of result.values())
    if (item.type === 'picture' && !shown.has(item.id))
      result.set(item.id, {
        id: item.id,
        type: 'deleted',
        versions: above(item.versions, deviceId),
        updatedAt: item.updatedAt,
      })
  return result
}

/** Ce qui doit changer dans le coffre personnel pour suivre le coffre partagé. */
export function incoming(shareId: string, mine: Items, known: Items, deviceId: string): Item[] {
  const changed = new Map<string, Item>()
  const current = (id: string) => changed.get(id) ?? mine.get(id)

  for (const theirs of known.values()) {
    if (theirs.type !== 'note' && theirs.type !== 'deleted') continue
    const { id, versions, updatedAt } = theirs
    const share: NoteShare = { id: shareId, versions, updatedAt }
    const ours = current(id)
    if (!ours) {
      // Sans numéro : tous les appareils de la personne créent exactement la même.
      if (theirs.type === 'note') changed.set(id, { ...theirs, versions: {}, share })
      continue
    }
    // Supprimée ici pour de bon : elle ne revient pas, même si les autres la gardent.
    // Sans lien : partagée depuis un autre appareil de la personne, dont la synchro l'apportera.
    if (ours.type !== 'note' || ours.share?.id !== shareId) continue
    const { left, returns = 0 } = ours.share
    if (left || returns) share.returns = left ? returns + 1 : returns
    if (!left && compareVersions(ours.share.versions, versions) !== 'older') continue
    if (theirs.type === 'deleted') {
      if (isActive(ours)) changed.set(id, { ...ours, share: { ...share, stopped: true } })
      continue
    }
    // Tant qu'elle n'était plus partagée, son texte ici était à part : il ne doit pas disparaître.
    if (!isActive(ours) && textOf(ours) !== textOf(theirs)) {
      const copy = conflictCopy(ours)
      if (!current(copy.id)) changed.set(copy.id, copy)
    }
    // Partie avec un texte jamais envoyé : revenir à un numéro plus petit ferait gagner, à chaque
    // synchro, l'appareil de la personne qui la croit encore à part.
    if (left && ['newer', 'diverged'].includes(compareVersions(ours.share.versions, versions)))
      share.versions = above(joinVersions(ours.share.versions, versions), sharedCounter(deviceId))
    const next: Note = {
      ...ours,
      title: theirs.title,
      doc: theirs.doc,
      updatedAt: Math.max(ours.updatedAt, updatedAt),
      share,
    }
    if (left) next.versions = above(ours.versions, deviceId)
    changed.set(id, next)
  }

  const pictures = new Map<string, Picture>()
  for (const id of known.keys()) {
    const note = current(id)
    if (note?.type !== 'note' || note.share?.id !== shareId || !isActive(note)) continue
    for (const pictureId of pictureIds(note.doc)) {
      const theirs = known.get(pictureId)
      const ours = mine.get(pictureId)
      if (theirs?.type !== 'picture' || ours?.type === 'picture') continue
      const versions = ours
        ? above(joinVersions(ours.versions, theirs.versions), deviceId)
        : theirs.versions
      pictures.set(pictureId, { ...theirs, versions })
    }
  }
  // Les images d'abord : la note s'affiche dès qu'elle arrive.
  return [...pictures.values(), ...changed.values()]
}

/** Le lien à donner à une note qu'on partage. `there` : ce que le partage contient à sa place. */
export function newLink(shareId: string, note: Note, there: Item | undefined, deviceId: string) {
  const { versions: before = {}, returns } = note.share?.id === shareId ? note.share : {}
  const link = { id: shareId, updatedAt: Date.now(), ...(returns && { returns }) }
  // Déjà partagée depuis ailleurs : `incoming` en prendra le texte, et gardera celui d'ici à côté.
  // Sauf si le partage a seulement du retard : la fin décidée ici n'était pas encore partie.
  if (there?.type === 'note' && compareVersions(before, there.versions) !== 'newer')
    return { ...link, versions: there.versions, left: true } satisfies NoteShare
  const versions = above(joinVersions(before, there?.versions ?? {}), sharedCounter(deviceId))
  return { ...link, versions } satisfies NoteShare
}

/**
 * Les notes d'ici à mettre à part en rejoignant un partage. Celles qui y ont déjà été, ou qui y sont
 * sans qu'on le sache (retrouvées dans une sauvegarde), ont pu être modifiées en privé depuis : elles
 * reprendront le texte du partage, avec le leur à côté.
 */
export const setApart = (shareId: string, mine: Items, there: readonly Item[]): Note[] => {
  const known = new Set(there.map(({ id }) => id))
  return [...mine.values()].flatMap((note) => {
    if (note.type !== 'note') return []
    if (note.share ? note.share.id !== shareId || note.share.left : !known.has(note.id)) return []
    const share = note.share ?? { id: shareId, versions: {}, updatedAt: 0 }
    return [{ ...note, share: { ...share, left: true as const } }]
  })
}

/** Des éléments d'un coffre, sans les partages ni les liens vers eux. */
export const withoutSharing = (items: Item[]): Item[] =>
  items
    .filter((item) => item.type !== 'share')
    .map((item) => {
      if (!('share' in item)) return item
      const { share: _, ...own } = item
      return own
    })
