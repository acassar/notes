import { computed, ref, shallowReactive, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import type { JSONContent } from '@tiptap/core'
import { fromUtf8, utf8, type Bytes } from '@/crypto/bytes'
import {
  changePassphrase as rewrap,
  createPlainHeader,
  createVault,
  isPlain,
  mergeHeaders,
  NO_ENCRYPTION,
  open,
  prepareDeviceKey,
  recoverVault,
  seal,
  unlockVault,
  unlockWithDevice,
  type EncryptedHeader,
  type VaultHeader,
  type VaultKey,
} from '@/crypto/vault'
import {
  EMPTY_DOC,
  type Item,
  type Note,
  type Notebook,
  type Picture,
  type Share,
  type Versions,
} from '@/model/items'
import { conflictCopy, isActive, joinVersions, mergeItems, textOf } from '@/model/merge'
import {
  above,
  incoming,
  newLink,
  outgoing,
  setApart,
  sharedCounter,
  withoutSharing,
} from '@/model/sharing'
import { pictureIds } from '@/model/text'
import {
  database,
  deleteMeta,
  eraseEverything,
  getMeta,
  historyRange,
  setMeta,
  type Fingerprint,
  type PreviousVault,
  type SentHeader,
  type StoredTarget,
} from '@/storage/db'
import type { LocalVault } from '@/sync/engine'
import type { VaultContent } from '@/sync/vaultFile'
import { askPasskey, createPasskey, forgetPasskey } from '@/utils/passkey'
import { claimTab, takeOver } from '@/utils/singleTab'

type Status = 'loading' | 'none' | 'locked' | 'open' | 'elsewhere'

const DAY = 24 * 60 * 60 * 1000
export const TRASH_DAYS = 30
const HISTORY_EVERY = 10 * 60 * 1000
const HISTORY_MAX = 30

export interface PastVersion {
  at: number
  title: string
  doc: JSONContent
}

/** Les réglages de synchro, chiffrés avec la nouvelle clé pour être enregistrés avec elle. */
export type TargetFor = (key: VaultKey) => Promise<StoredTarget>

type NotePatch = Partial<
  Pick<Note, 'title' | 'doc' | 'notebookId' | 'tags' | 'pinned' | 'favorite' | 'trashedAt'>
>

/** Un même coffre change d'identifiant quand son chiffrement change. */
const forms = (header: VaultHeader) => [header.vaultId, ...(header.replaces ?? [])]
const lineage = (header: VaultHeader) => [...forms(header), ...(header.absorbed ?? [])]

/**
 * Vrai si c'est le même coffre sous deux formes, ou si l'un a déjà rejoint l'autre. En avoir reçu
 * un troisième chacun de son côté ne suffit pas.
 */
const related = (a: VaultHeader, b: VaultHeader) =>
  forms(b).some((id) => lineage(a).includes(id)) || forms(a).some((id) => lineage(b).includes(id))

/** 0 : en place, 1 : à la corbeille, 2 : supprimé pour de bon. */
const goneness = (item: Item) =>
  item.type === 'deleted' ? 2 : item.type === 'note' && item.trashedAt !== null ? 1 : 0

export const useVaultStore = defineStore('vault', () => {
  const status = ref<Status>('loading')
  const storageFailed = ref(false)
  const header = ref<VaultHeader>()
  const encrypted = computed(() => !header.value || !isPlain(header.value))
  const remembered = ref(false)
  /** Présent si l'empreinte ouvre ce coffre sur cet appareil. */
  const fingerprint = shallowRef<Fingerprint>()
  const items = shallowReactive(new Map<string, Item>())
  /** Éléments modifiés ici et pas encore arrivés dans la copie synchronisée. */
  const unsent = shallowReactive(new Set<string>())
  const sentHeader = ref<SentHeader>()
  /** La copie synchronisée est restée à l'ancien chiffrement : rien de ce coffre n'y est. */
  const replacementUnsent = computed(
    () => !!sentHeader.value && sentHeader.value.vaultId !== header.value?.vaultId,
  )
  const hasUnsent = computed(
    () =>
      unsent.size > 0 ||
      replacementUnsent.value ||
      (!!sentHeader.value && sentHeader.value.updatedAt < header.value!.updatedAt),
  )
  /** Augmente à chaque modification locale : la synchro s'y accroche. */
  const revision = ref(0)

  let key: VaultKey | undefined
  let deviceId = ''
  let previousVaults: PreviousVault[] = []
  /** Le chiffrement est en train d'être enlevé : ce qui s'ajoute sera lisible. */
  let decrypting = false
  const beforeRead = new Set<() => void>()
  const beforeLock = new Set<() => Promise<void> | void>()
  const lastSnapshot = new Map<string, number>()

  const every = <T extends Item['type']>(type: T) =>
    [...items.values()].filter((item): item is Extract<Item, { type: T }> => item.type === type)

  const allNotes = computed(() => every('note'))
  const notes = computed(() => allNotes.value.filter((note) => note.trashedAt === null))
  const trash = computed(() => allNotes.value.filter((note) => note.trashedAt !== null))
  const notebooks = computed(() =>
    every('notebook').sort((a, b) => a.name.localeCompare(b.name, 'fr')),
  )
  const shares = computed(() => every('share').sort((a, b) => a.name.localeCompare(b.name, 'fr')))
  const tags = computed(() => {
    const counts = new Map<string, number>()
    for (const note of notes.value)
      for (const tag of note.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    return [...counts].sort(([a], [b]) => a.localeCompare(b, 'fr'))
  })

  // --- Écriture sur l'appareil -------------------------------------------------------------

  // Une seule file : deux écritures du même élément ne peuvent pas se doubler.
  let queue: Promise<void> = Promise.resolve()

  function enqueue(work: (key: VaultKey) => Promise<void>) {
    queue = queue
      // La clé est lue au moment d'écrire : elle a pu changer pendant l'attente.
      .then(() => work(key!))
      .then(
        () => void (storageFailed.value = false),
        (error) => {
          console.error(error)
          storageFailed.value = true
        },
      )
  }

  const sealJson = (withKey: VaultKey, value: unknown, context: string) =>
    seal(withKey, utf8(JSON.stringify(value)), context)

  /** Enregistrée avec l'élément : une fermeture brutale ne peut pas séparer les deux. */
  const unsentMark = (id: string) => (unsent.has(id) ? { unsent: true as const } : {})

  function saveItems(changed: Item[]) {
    const marks = new Map(changed.map(({ id }) => [id, unsentMark(id)]))
    enqueue(async (withKey) => {
      const rows = await Promise.all(
        changed.map(async (item) => ({
          id: item.id,
          sealed: await sealJson(withKey, item, item.id),
          ...marks.get(item.id),
        })),
      )
      const tx = (await database()).transaction('items', 'readwrite')
      await Promise.all([...rows.map((row) => tx.store.put(row)), tx.done])
    })
  }

  function markSent({ vaultId, updatedAt }: VaultHeader, sent: Item[]) {
    const known = sentHeader.value
    const headerMoved = known?.vaultId !== vaultId || known.updatedAt !== updatedAt
    if (headerMoved) sentHeader.value = { vaultId, updatedAt }
    // Un élément modifié pendant l'envoi n'est plus le même objet : il reste à envoyer.
    const ids = sent
      .filter((item) => unsent.has(item.id) && items.get(item.id) === item)
      .map((item) => item.id)
    if (!ids.length && !headerMoved) return
    for (const id of ids) unsent.delete(id)
    // Hors de `enqueue` : ce ménage ne dit rien de l'enregistrement des notes, il ne doit ni lever
    // ni effacer son alerte. S'il échoue, des notes seront seulement signalées pour rien.
    const clean = async () => {
      if (headerMoved) await setMeta('sentHeader', { vaultId, updatedAt })
      if (storageFailed.value) return
      const tx = (await database()).transaction('items', 'readwrite')
      for (const id of ids) {
        const row = await tx.store.get(id)
        if (row) await tx.store.put({ id, sealed: row.sealed })
      }
      await tx.done
    }
    queue = queue.then(clean).catch((error) => console.error(error))
  }

  /** La synchro est débranchée : ce qu'on savait de l'autre copie ne vaut plus. */
  async function forgetSent() {
    sentHeader.value = undefined
    await deleteMeta('sentHeader')
  }

  const saveHeader = (next: VaultHeader) => {
    header.value = next
    // Copie simple : IndexedDB ne sait pas ranger un objet réactif.
    return setMeta('header', JSON.parse(JSON.stringify(next)) as VaultHeader)
  }

  function snapshot(note: Note) {
    const at = note.updatedAt
    lastSnapshot.set(note.id, Date.now())
    enqueue(async (withKey) => {
      const past: PastVersion = { at, title: note.title, doc: note.doc }
      const db = await database()
      await db.put('history', {
        noteId: note.id,
        at,
        sealed: await sealJson(withKey, past, `${note.id}/versions`),
      })
      const keys = await db.getAllKeys('history', historyRange(note.id))
      for (const old of keys.slice(0, -HISTORY_MAX)) await db.delete('history', old)
    })
  }

  // --- Modifications -----------------------------------------------------------------------

  const bump = (item?: { versions: Versions }, counter = deviceId) => ({
    versions: above(item?.versions ?? {}, counter),
    updatedAt: Date.now(),
  })
  const bumpShared = (share: { versions: Versions }) => bump(share, sharedCounter(deviceId))

  function commit(...changed: Item[]) {
    for (const item of changed) {
      items.set(item.id, item)
      unsent.add(item.id)
    }
    revision.value++
    saveItems(changed)
  }

  const find = <T extends Item['type']>(type: T, id: string | null | undefined) => {
    const item = id ? items.get(id) : undefined
    return item?.type === type ? (item as Extract<Item, { type: T }>) : undefined
  }
  const note = (id?: string | null) => find('note', id)
  const notebook = (id?: string | null) => find('notebook', id)
  const picture = (id?: string | null) => find('picture', id)
  const share = (id?: string | null) => find('share', id)
  /** Le partage que suit cette note, ou rien si elle n'est qu'à cette personne. */
  const shareOf = (of?: Note) => (of && isActive(of) ? share(of.share!.id) : undefined)

  function addNote(initial: NotePatch = {}): Note {
    const created: Note = {
      id: crypto.randomUUID(),
      type: 'note',
      title: '',
      doc: EMPTY_DOC,
      notebookId: null,
      tags: [],
      pinned: false,
      favorite: false,
      trashedAt: null,
      createdAt: Date.now(),
      ...initial,
      ...bump(),
    }
    commit(created)
    return created
  }

  function updateNote(id: string, patch: NotePatch) {
    const before = note(id)
    if (!before) return
    const editsText = 'doc' in patch || 'title' in patch
    if (editsText && Date.now() - (lastSnapshot.get(id) ?? 0) > HISTORY_EVERY) {
      if (before.title || before.doc !== EMPTY_DOC) snapshot(before)
      else lastSnapshot.set(id, Date.now())
    }
    const changed: Note = { ...before, ...patch, ...bump(before) }
    if (editsText && isActive(before))
      changed.share = shareOf(before)
        ? { ...before.share!, ...bumpShared(before.share!) }
        : // Partage quitté depuis un autre appareil : ce texte ne doit pas partir si on y revient.
          { ...before.share!, left: true }
    commit(changed)
  }

  function purge(ids: string[]) {
    const gone = new Set(ids)
    const kept = new Set(
      allNotes.value.filter((n) => !gone.has(n.id)).flatMap((n) => pictureIds(n.doc)),
    )
    const orphans = ids
      .flatMap((id) => pictureIds(note(id)?.doc ?? EMPTY_DOC))
      .filter((id) => !kept.has(id) && picture(id))
    const targets = [...new Set([...ids, ...orphans])].map((id) => items.get(id)!)
    if (!targets.length) return
    commit(
      ...targets.map((item): Item => {
        const stopped = item.type === 'note' && item.share?.stopped ? item.share : undefined
        return { id: item.id, type: 'deleted', ...bump(item), ...(stopped && { share: stopped }) }
      }),
    )
    enqueue(async () => {
      const db = await database()
      for (const id of ids) await db.delete('history', historyRange(id))
    })
  }

  function addNotebook(name: string, parentId: string | null = null): Notebook {
    const created: Notebook = {
      id: crypto.randomUUID(),
      type: 'notebook',
      name,
      parentId,
      ...bump(),
    }
    commit(created)
    return created
  }

  function renameNotebook(id: string, name: string) {
    const before = notebook(id)
    if (before) commit({ ...before, name, ...bump(before) })
  }

  /** Le carnet disparaît, pas ses notes : elles et ses sous-carnets remontent d'un cran. */
  function removeNotebook(id: string) {
    const gone = notebook(id)
    if (!gone) return
    commit(
      { id, type: 'deleted', ...bump(gone) },
      ...notebooks.value
        .filter((child) => child.parentId === id)
        .map((child) => ({ ...child, parentId: gone.parentId, ...bump(child) })),
      ...allNotes.value
        .filter((n) => n.notebookId === id)
        .map((n) => ({ ...n, notebookId: gone.parentId, ...bump(n) })),
    )
  }

  /** Avec `next` à null, retire le tag partout. */
  function renameTag(tag: string, next: string | null) {
    const changed = allNotes.value
      .filter((n) => n.tags.includes(tag))
      .map((n) => {
        const others = n.tags.filter((other) => other !== tag && other !== next)
        return { ...n, tags: next ? [...others, next] : others, ...bump(n) }
      })
    if (changed.length) commit(...changed)
  }

  function addPicture(mime: string, base64: string): Picture {
    const created: Picture = { id: crypto.randomUUID(), type: 'picture', mime, base64, ...bump() }
    commit(created)
    return created
  }

  // --- Partages ------------------------------------------------------------------------------

  /** `there` : ce que le partage contient déjà. */
  function addShare(
    added: Pick<Share, 'name' | 'url' | 'token' | 'secret' | 'header'>,
    there: readonly Item[] = [],
  ) {
    if (!encrypted.value || decrypting) throw new Error('Un partage demande un coffre chiffré')
    flushEditors()
    const id = added.header.vaultId
    commit(...setApart(id, items, there).map((n) => ({ ...n, ...bump(n) })), {
      ...added,
      id,
      type: 'share',
      ...bump(items.get(id)),
    })
    return id
  }

  /** Ses notes restent ici, à part de celles des autres personnes. */
  function removeShare(id: string) {
    const gone = share(id)
    if (!gone) return
    flushEditors()
    commit(
      { id, type: 'deleted', ...bump(gone) },
      ...setApart(id, items, []).map((n) => ({ ...n, ...bump(n) })),
    )
  }

  /** `known` : le contenu du coffre partagé, s'il a déjà été lu. */
  function shareNote(id: string, shareId: string, known: ReadonlyMap<string, Item>) {
    flushEditors()
    const before = note(id)
    if (!before || !share(shareId) || shareOf(before)) return
    const link = newLink(shareId, before, known.get(id), deviceId)
    commit({ ...before, ...bump(before), share: link })
    takeShared(shareId, known)
  }

  function unshareNote(id: string) {
    flushEditors()
    const before = note(id)
    if (!before?.share || !isActive(before)) return
    const stopped = { ...before.share, ...bumpShared(before.share), stopped: true as const }
    commit({ ...before, ...bump(before), share: stopped })
  }

  /** Le contenu du coffre partagé, une fois ajouté ce qui a changé ici. */
  function sharedItems(shareId: string, known: ReadonlyMap<string, Item>) {
    flushEditors()
    return outgoing(shareId, items, known, deviceId)
  }

  /** Reporte dans le coffre personnel ce que contient le coffre partagé. */
  function takeShared(shareId: string, known: ReadonlyMap<string, Item>) {
    if (!share(shareId)) return
    const changed = incoming(shareId, items, known, deviceId)
    if (!changed.length) return
    for (const item of changed) {
      const before = note(item.id)
      if (before && item.type === 'note' && textOf(item) !== textOf(before)) snapshot(before)
    }
    commit(...changed)
  }

  async function pastVersions(noteId: string): Promise<PastVersion[]> {
    const withKey = key!
    const rows = await (await database()).getAll('history', historyRange(noteId))
    const versions = await Promise.all(
      rows.map(
        async (row) =>
          JSON.parse(
            fromUtf8(await open(withKey, row.sealed, `${noteId}/versions`)),
          ) as PastVersion,
      ),
    )
    return versions.reverse()
  }

  // --- Synchro et sauvegardes --------------------------------------------------------------

  /** Range des éléments déjà fusionnés, venus d'une autre copie. */
  function applyRemote(changed: Item[], missing: Item[] = []) {
    for (const item of missing) unsent.add(item.id)
    for (const item of changed) {
      const before = note(item.id)
      if (before && item.type === 'note' && item.doc !== before.doc) snapshot(before)
      items.set(item.id, item)
    }
    saveItems(changed)
  }

  const local = (): LocalVault => ({
    key: key!,
    header: () => header.value!,
    items: () => {
      flushEditors()
      return items
    },
    revision: () => revision.value,
    applyRemote,
    adoptHeader: (next) => void saveHeader(next),
    markSent,
    previousKey: (vaultId) => previousVaults.find((old) => old.vaultId === vaultId)?.key,
    forgetPrevious: () => {
      if (!previousVaults.length) return
      previousVaults = []
      void deleteMeta('previous')
    },
  })

  const flushEditors = () => beforeRead.forEach((flush) => flush())

  /** Ajoute le contenu d'une sauvegarde à celui du coffre ouvert. */
  function importItems(imported: Item[]) {
    flushEditors()
    // Sans chiffrement, la clé d'un partage serait lisible.
    const { changed } = mergeItems(
      items,
      encrypted.value && !decrypting ? imported : withoutSharing(imported),
    )
    if (!changed.length) return 0
    applyRemote(changed, changed)
    revision.value++
    return changed.filter((item) => item.type === 'note').length
  }

  const content = (): VaultContent => ({
    header: header.value!,
    items: [...local().items().values()],
  })

  // --- Ouverture et fermeture ----------------------------------------------------------------

  async function start(openedKey: VaultKey) {
    key = openedKey
    deviceId = (await getMeta('deviceId')) ?? ''
    if (!deviceId) {
      // Court : il est répété dans chaque note modifiée ici.
      deviceId = crypto.randomUUID().slice(0, 8)
      await setMeta('deviceId', deviceId)
    }
    previousVaults = (await getMeta('previous')) ?? []
    sentHeader.value = await getMeta('sentHeader')
    const rows = await (await database()).getAll('items')
    const loaded = await Promise.all(
      rows.map(async (row) => JSON.parse(fromUtf8(await open(openedKey, row.sealed, row.id)))),
    )
    items.clear()
    for (const item of loaded as Item[]) items.set(item.id, item)
    unsent.clear()
    for (const row of rows) if (row.unsent) unsent.add(row.id)
    status.value = 'open'
    const expired = trash.value.filter((n) => Date.now() - n.trashedAt! > TRASH_DAYS * DAY)
    if (expired.length) purge(expired.map((n) => n.id))
    // Demande au navigateur de ne pas effacer les notes quand la place manque.
    void navigator.storage?.persist?.()
  }

  async function close() {
    flushEditors()
    for (const wait of beforeLock) await wait()
    // Une frappe peut s'ajouter pendant l'attente : on attend jusqu'à ce que la file soit vide.
    for (let last; last !== queue;) {
      last = queue
      await last
    }
    key = undefined
    items.clear()
    unsent.clear()
    lastSnapshot.clear()
  }

  async function loseTab() {
    if (status.value === 'open') await close()
    status.value = 'elsewhere'
  }

  async function init() {
    if (!(await claimTab(loseTab))) {
      status.value = 'elsewhere'
      return
    }
    await load()
  }

  async function useHere() {
    await takeOver(loseTab)
    await load()
  }

  async function load() {
    header.value = await getMeta('header')
    // Relue à chaque fois : un autre onglet a pu changer de coffre.
    const known = await getMeta('fingerprint')
    fingerprint.value = known?.vaultId === header.value?.vaultId ? known : undefined
    if (!header.value) {
      status.value = 'none'
      return
    }
    if (isPlain(header.value)) return start(NO_ENCRYPTION)
    const rememberedKey = await getMeta('rememberedKey')
    remembered.value = !!rememberedKey
    if (rememberedKey) await start(rememberedKey)
    else status.value = 'locked'
  }

  /** Rend la clé de secours, à montrer une seule fois. L'app s'ouvre après `finish`. */
  async function create(passphrase: string) {
    const created = await createVault(passphrase)
    const finish = async () => {
      await saveHeader(created.header)
      await start(created.key)
    }
    return { recoveryKey: created.recoveryKey, finish }
  }

  /** Sans phrase ni clé de secours : les notes sont lisibles par qui ouvre l'appareil. */
  async function createPlain() {
    await saveHeader(createPlainHeader())
    await start(NO_ENCRYPTION)
  }

  /**
   * Chiffre des notes qui ne l'étaient pas, ou l'inverse. C'est un nouveau coffre, avec un nouvel
   * identifiant : un ancien fichier resté lisible ne peut donc pas se remélanger au coffre chiffré.
   */
  function replaceWith(...change: Parameters<typeof convert>) {
    flushEditors()
    // Dans la même file que les écritures : ce qui est modifié pendant attendra la nouvelle clé.
    const conversion = queue.then(() => convert(...change))
    queue = conversion.catch(() => {})
    return conversion
  }

  async function convert(
    created: VaultHeader,
    nextKey: VaultKey,
    targetFor?: TargetFor,
    /** Présent si on rejoint un coffre existant : son contenu, ou rien s'il est déjà apparenté. */
    joining?: Item[],
  ) {
    // Verrouillé pendant l'attente : la mémoire est vide, convertir perdrait les notes.
    if (!key) throw new Error('Coffre verrouillé')
    const previous = header.value!
    const previousKey = key
    // Un coffre rejoint appartient aussi à d'autres appareils : il ne prend la suite de rien.
    const nextHeader: VaultHeader = joining
      ? created
      : {
          ...created,
          replaces: [...(previous.replaces ?? []), previous.vaultId],
          ...(previous.absorbed && { absorbed: [...previous.absorbed] }),
        }
    // Vers un coffre chiffré, aucune ancienne clé ne doit rester en clair sur l'appareil.
    const nextPrevious = joining
      ? []
      : [...previousVaults, { vaultId: previous.vaultId, key: previousKey }].filter(
          (old) => nextKey === NO_ENCRYPTION || old.key === NO_ENCRYPTION,
        )
    const { kept, copies } = keepFromBoth(joining ?? [])
    const replaced = new Map<Item, Item>(kept)
    const target = await targetFor?.(nextKey)
    const db = await database()
    // Reçu d'un autre appareil pendant l'attente : la clé du partage deviendrait lisible.
    if (nextKey === NO_ENCRYPTION && shares.value.length)
      throw new Error('Partages à quitter avant')
    const rows = await Promise.all(
      [...items.values(), ...copies].map(async (item) => ({
        id: item.id,
        sealed: await sealJson(nextKey, replaced.get(item) ?? item, item.id),
        ...(replaced.has(item) || copies.includes(item)
          ? { unsent: true as const }
          : unsentMark(item.id)),
      })),
    )
    const past = await Promise.all(
      (await db.getAll('history')).map(async (row) => {
        const context = `${row.noteId}/versions`
        return {
          ...row,
          sealed: await seal(nextKey, await open(previousKey, row.sealed, context), context),
        }
      }),
    )
    // Rester déverrouillé sur cet appareil est un choix qui survit au changement de clé. Relu au
    // dernier moment : verrouiller pendant la conversion y met fin.
    const keepUnlocked = remembered.value && nextKey !== NO_ENCRYPTION
    // Tout ou rien : une coupure ne laisse jamais un mélange des deux.
    const tx = db.transaction(['meta', 'items', 'history'], 'readwrite')
    await Promise.all([
      tx.objectStore('meta').put(nextHeader, 'header'),
      keepUnlocked
        ? tx.objectStore('meta').put(nextKey, 'rememberedKey')
        : tx.objectStore('meta').delete('rememberedKey'),
      // Elle protège l'ancienne clé.
      tx.objectStore('meta').delete('fingerprint'),
      tx.objectStore('meta').put(nextPrevious, 'previous'),
      target && tx.objectStore('meta').put(target, 'target'),
      ...rows.map((row) => tx.objectStore('items').put(row)),
      ...past.map((row) => tx.objectStore('history').put(row)),
      tx.done,
    ])
    key = nextKey
    header.value = nextHeader
    for (const copy of copies) {
      items.set(copy.id, copy)
      unsent.add(copy.id)
    }
    // Les dernières frappes d'abord : l'éditeur affichera ensuite ce qui est rangé ici.
    if (kept.length) flushEditors()
    for (const [before, after] of kept) {
      const now = items.get(before.id)!
      // Modifié pendant la conversion : cette frappe-là doit l'emporter aussi.
      if (now !== before) {
        const versions = joinVersions(now.versions, after.versions)
        commit({ ...now, versions: bump({ ...now, versions }).versions })
        // Le texte venu de l'autre coffre reste à côté, comme pour deux modifications en parallèle.
        if (before.type === 'note' && after.type === 'note' && textOf(before) !== textOf(after))
          commit(conflictCopy(after))
      } else {
        items.set(after.id, after)
        unsent.add(after.id)
      }
    }
    previousVaults = nextPrevious
    if (!keepUnlocked) remembered.value = false
    dropFingerprint()
  }

  async function encrypt(passphrase: string) {
    const created = await createVault(passphrase)
    return {
      recoveryKey: created.recoveryKey,
      finish: (targetFor?: TargetFor) => replaceWith(created.header, created.key, targetFor),
    }
  }

  async function removeEncryption(targetFor?: TargetFor) {
    // La clé des partages deviendrait lisible, et avec elle les notes des autres personnes.
    if (shares.value.length) throw new Error('Partages à quitter avant')
    decrypting = true
    try {
      await replaceWith(createPlainHeader(), NO_ENCRYPTION, targetFor)
    } finally {
      decrypting = false
    }
  }

  /**
   * Fait passer les notes d'ici dans un coffre qui existe déjà ailleurs, avec sa clé et sa phrase
   * secrète. La synchro qui suit réunit ensuite les deux contenus.
   */
  function moveInto(joined: VaultContent, joinedKey: VaultKey, targetFor: TargetFor) {
    // Enlever le chiffrement est un choix à part, jamais la conséquence d'un branchement.
    if (joinedKey === NO_ENCRYPTION && encrypted.value) throw new Error('Notes à garder chiffrées')
    const theirs = related(joined.header, header.value!) ? [] : joined.items
    return replaceWith(absorbing(joined.header), joinedKey, targetFor, theirs)
  }

  /** L'en-tête du coffre rejoint, qui retient que celui d'ici en fait maintenant partie. */
  function absorbing(joined: VaultHeader): VaultHeader {
    const added = lineage(header.value!).filter((id) => !forms(joined).includes(id))
    if (!added.length) return joined
    // Sans changer sa date : elle dit quelle phrase secrète est la plus récente.
    return mergeHeaders(joined, { ...joined, absorbed: added })
  }

  /**
   * Une suppression, ou une mise à la corbeille, décidée dans un coffre ne vaut pas pour un autre
   * sans rapport, qui peut avoir importé la même note : ce qui existe d'un côté ou de l'autre est
   * gardé. Rend ce qui doit remplacer des éléments d'ici, et les copies en conflit à ajouter.
   */
  function keepFromBoth(theirs: Item[]) {
    const kept: [before: Item, after: Item][] = []
    const copies: Item[] = []
    for (const other of theirs) {
      const ours = items.get(other.id)
      if (!ours || goneness(ours) === goneness(other)) continue
      let alive = goneness(ours) > goneness(other) ? other : ours
      if (ours.type === 'note' && other.type === 'note') {
        // Seule la mise à la corbeille est ignorée : les textes fusionnent comme d'habitude.
        const restored = { ...ours, trashedAt: null }
        const { changed } = mergeItems(new Map([[ours.id, restored]]), [
          { ...other, trashedAt: null },
        ])
        alive = changed.find((item) => item.id === ours.id) ?? restored
        copies.push(...changed.filter((item) => item.id !== ours.id && !items.has(item.id)))
      }
      // Au-dessus des deux : aucun numéro déjà utilisé ici ne doit resservir.
      const versions = joinVersions(ours.versions, other.versions)
      kept.push([ours, { ...alive, versions: bump({ ...alive, versions }).versions }])
    }
    return { kept, copies }
  }

  async function join(openedKey: VaultKey, joined: VaultContent) {
    await saveHeader(joined.header)
    await start(openedKey)
    applyRemote(joined.items)
  }

  async function setRemembered(value: boolean) {
    // Avant l'écriture : une conversion en cours ne doit pas remettre la clé après son effacement.
    if (!value) remembered.value = false
    // Dans la file des écritures : la clé retenue est celle qui vaut une fois la conversion finie.
    const saved = queue.then(() =>
      value && key && key !== NO_ENCRYPTION
        ? setMeta('rememberedKey', key)
        : deleteMeta('rememberedKey'),
    )
    queue = saved.catch(() => {})
    try {
      await saved
      remembered.value = value
    } catch (error) {
      // La clé est peut-être encore là : ne pas laisser croire le contraire.
      if (!value) remembered.value = !!(await getMeta('rememberedKey'))
      throw error
    }
  }

  async function unlock(passphrase: string, remember: boolean) {
    await start(await unlockVault(header.value as EncryptedHeader, passphrase))
    if (remember) await setRemembered(true)
  }

  async function unlockWithFingerprint(remember: boolean) {
    const { vaultId, wrappedKey, ...passkey } = fingerprint.value!
    const opened = await unlockWithDevice(vaultId, wrappedKey, await askPasskey(passkey))
    // Un autre onglet a pu prendre la main pendant la demande.
    if (status.value !== 'locked') return
    await start(opened)
    if (remember) await setRemembered(true)
  }

  /**
   * Redemande la phrase : la clé en mémoire ne peut pas être extraite pour être protégée. Rend de
   * quoi demander l'empreinte, à appeler dès un appui : certains navigateurs l'exigent, et vérifier
   * la phrase peut prendre plusieurs secondes.
   */
  async function prepareFingerprint(passphrase: string) {
    const { vaultId } = header.value!
    const wrap = await prepareDeviceKey(header.value as EncryptedHeader, passphrase)
    return () => enableFingerprint(vaultId, wrap)
  }

  async function enableFingerprint(vaultId: string, wrap: (secret: Bytes) => Promise<Bytes>) {
    const { passkey, secret } = await createPasskey()
    const added: Fingerprint = { ...passkey, vaultId, wrappedKey: await wrap(secret) }
    // Dans la file des écritures : le coffre a pu changer pendant la demande, même dans un autre
    // onglet, qui tient alors la base.
    const saved = queue.then(async () => {
      const current = await getMeta('header')
      if (status.value === 'elsewhere' || current?.vaultId !== vaultId)
        throw new Error('Le coffre a changé')
      await setMeta('fingerprint', added)
      fingerprint.value = added
    })
    queue = saved.catch(() => {})
    try {
      await saved
    } catch (error) {
      forgetPasskey(passkey)
      throw error
    }
    // Sinon la clé resterait aussi sur l'appareil sans protection.
    await setRemembered(false)
  }

  function dropFingerprint() {
    if (fingerprint.value) forgetPasskey(fingerprint.value)
    fingerprint.value = undefined
  }

  async function disableFingerprint() {
    await deleteMeta('fingerprint')
    dropFingerprint()
  }

  async function recover(recoveryKey: string, next: string) {
    const recovered = await recoverVault(header.value as EncryptedHeader, recoveryKey, next)
    await saveHeader(recovered.header)
    await start(recovered.key)
    revision.value++
  }

  async function changePassphrase(current: string, next: string) {
    await saveHeader(await rewrap(header.value as EncryptedHeader, current, next))
    revision.value++
  }

  async function lock() {
    if (!encrypted.value) return
    await setRemembered(false)
    await close()
    status.value = 'locked'
  }

  async function erase() {
    await close()
    await eraseEverything()
    dropFingerprint()
    header.value = undefined
    sentHeader.value = undefined
    remembered.value = false
    status.value = 'none'
  }

  return {
    status,
    storageFailed,
    header,
    encrypted,
    remembered,
    fingerprint,
    revision,
    unsent,
    replacementUnsent,
    hasUnsent,
    forgetSent,
    notes,
    trash,
    notebooks,
    shares,
    tags,
    note,
    notebook,
    picture,
    share,
    shareOf,
    addNote,
    updateNote,
    purge,
    addNotebook,
    renameNotebook,
    removeNotebook,
    renameTag,
    addPicture,
    addShare,
    removeShare,
    shareNote,
    unshareNote,
    sharedItems,
    takeShared,
    pastVersions,
    importItems,
    content,
    local,
    /** Appelé juste avant toute lecture d'ensemble, pour y inclure les frappes en attente. */
    beforeRead,
    beforeLock,
    flushEditors,
    init,
    useHere,
    create,
    createPlain,
    encrypt,
    removeEncryption,
    join,
    moveInto,
    unlock,
    unlockWithFingerprint,
    prepareFingerprint,
    disableFingerprint,
    recover,
    changePassphrase,
    setRemembered,
    lock,
    erase,
  }
})
