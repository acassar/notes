import { shallowReactive, watch } from 'vue'
import { defineStore } from 'pinia'
import { showToast } from '@/composables/useToast'
import { createSharedVault, isPlain, openSharedVault, type VaultHeader } from '@/crypto/vault'
import type { Item, Note, Share } from '@/model/items'
import { SyncEngine, type LocalVault, type SyncOptions } from '@/sync/engine'
import {
  createInvitation,
  readInvitation,
  requestSharedVault,
  takeInvitation,
  type ShareAccess,
} from '@/sync/invitation'
import {
  CancelledError,
  ProviderError,
  RemoteChangedError,
  UnreachableError,
} from '@/sync/provider'
import { ServerProvider, type ServerSettings } from '@/sync/serverProvider'
import { decodeVault, encodeVault, readHeader } from '@/sync/vaultFile'
import { explainSyncError, type SyncStatus } from './sync'
import { useVaultStore } from './vault'

/** Après la synchro du coffre personnel : les autres appareils y voient d'abord le lien des notes. */
const AFTER_EDIT = 8_000
const POLL_EVERY = 60_000
const SLOW = 5_000

export interface ShareState {
  status: SyncStatus
  message: string
  lastSync: number | null
}

interface Link {
  /** Absent le temps d'ouvrir la clé. */
  engine?: SyncEngine
  /** Contenu du coffre partagé, vu à la dernière synchro. Seulement en mémoire. */
  known: ReadonlyMap<string, Item>
  /** Faux tant que `known` ne dit rien. */
  read: boolean
  running: Promise<void> | null
}

/** Tient les coffres partagés à jour. Les notes, elles, vivent dans le coffre personnel. */
export const useSharesStore = defineStore('shares', () => {
  const vault = useVaultStore()
  const states = shallowReactive(new Map<string, ShareState>())
  const links = new Map<string, Link>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let closing = false

  const setState = (id: string, change: Partial<ShareState>) =>
    states.set(id, { status: 'off', message: '', lastSync: null, ...states.get(id), ...change })

  function localFor(id: string, link: Link, key: CryptoKey, first: VaultHeader): LocalVault {
    let header = first
    let seen = ''
    let count = 0
    const remember = (items: Iterable<Item>) => {
      link.known = new Map([...items].map((item) => [item.id, item]))
      link.read = true
      vault.takeShared(id, link.known)
    }
    return {
      key,
      header: () => header,
      items: () => vault.sharedItems(id, link.known),
      // Épingler une note ou en écrire une personnelle ne doit rien envoyer ici.
      revision: () => {
        vault.flushEditors()
        const now = [...vault.notes, ...vault.trash]
          .filter((note) => note.share?.id === id)
          .map((note) => `${note.id} ${JSON.stringify(note.share)}`)
          .join()
        if (now !== seen) count++
        seen = now
        return count
      },
      applyRemote: (changed) => remember([...link.known.values(), ...changed]),
      adoptHeader: (next) => void (header = next),
      markSent: (_header, items) => remember(items),
      previousKey: () => undefined,
      forgetPrevious: () => {},
    }
  }

  async function open(share: Share) {
    const link: Link = { known: new Map(), read: false, running: null }
    links.set(share.id, link)
    setState(share.id, {})
    try {
      const key = await openSharedVault(share.header, share.secret)
      // Quitté ou verrouillé entre-temps.
      if (links.get(share.id) !== link) return
      link.engine = new SyncEngine(
        new ServerProvider({ url: share.url, token: share.token }),
        localFor(share.id, link, key, share.header),
        true,
      )
    } catch (error) {
      if (links.get(share.id) === link) setState(share.id, explainSyncError(error))
      return
    }
    await run(share.id, { full: true })
  }

  function closeLink(id: string) {
    links.get(id)?.engine?.cancel()
    links.delete(id)
    states.delete(id)
  }

  async function run(id: string, options: SyncOptions = {}): Promise<void> {
    const link = links.get(id)
    if (!link?.engine || closing) return
    if (link.running) {
      await link.running
      // Une autre demande a pu repartir la première : elle a vu les mêmes changements.
      return links.get(id) === link && !link.running ? run(id, options) : link.running
    }
    if (states.get(id)?.status !== 'waiting' || options.full) setState(id, { status: 'syncing' })
    link.running = link.engine
      .sync(options)
      .then(() => {
        if (links.get(id) === link)
          setState(id, { status: 'ok', message: '', lastSync: Date.now() })
      })
      .catch((error) => {
        if (links.get(id) === link && !(error instanceof CancelledError))
          setState(id, explainSyncError(error))
      })
      .finally(() => (link.running = null))
    return link.running
  }

  function runAll() {
    for (const id of links.keys())
      if (['ok', 'waiting'].includes(states.get(id)?.status ?? '')) void run(id)
  }

  // --- Créer, rejoindre, quitter ---------------------------------------------------------------

  /** Coffre déjà créé par le serveur, si la suite a échoué : inutile d'en demander un autre. */
  let reserved: (ServerSettings & Awaited<ReturnType<typeof createSharedVault>>) | null = null
  /** Une invitation ne se prend qu'une fois : la garder permet de réessayer après une coupure. */
  let taken: { link: string; access: ShareAccess } | null = null

  /** Vrai si l'envoi précédent était arrivé, et que seule sa réponse s'est perdue. */
  async function holds(provider: ServerProvider, vaultId: string) {
    const remote = await provider.read()
    return remote.status === 'data' && readHeader(remote.bytes).vaultId === vaultId
  }

  /** `server` : un coffre de la personne sur le serveur qui créera le coffre partagé. */
  async function create(name: string, server: ServerSettings) {
    if (reserved?.url !== server.url)
      reserved = {
        url: server.url,
        token: await requestSharedVault(server),
        ...(await createSharedVault()),
      }
    const { url, token, header, key, secret } = reserved
    const provider = new ServerProvider({ url, token })
    try {
      await provider.write(await encodeVault(key, { header, items: [] }), null)
    } catch (error) {
      if (!(error instanceof RemoteChangedError && (await holds(provider, header.vaultId)))) {
        // Sans réseau, le même coffre resservira. Sinon, mieux vaut en demander un autre.
        if (!(error instanceof UnreachableError)) reserved = null
        throw error
      }
    }
    if (vault.status !== 'open') return null
    reserved = null
    return vault.addShare({ url, token, name, header, secret })
  }

  async function join(link: string) {
    const invitation = readInvitation(link)
    if (!invitation) throw new ProviderError("Ce lien d'invitation n'est pas complet.")
    if (taken?.link !== link) taken = { link, access: await takeInvitation(invitation) }
    const { token, secret } = taken.access
    const { url, name } = invitation
    const remote = await new ServerProvider({ url, token }).read()
    if (remote.status !== 'data') throw new ProviderError("Ce partage n'existe plus.")
    const outer = readHeader(remote.bytes)
    if (isPlain(outer)) throw new ProviderError("Ce n'est pas un coffre partagé.")
    const key = await openSharedVault(outer, secret)
    const { header, items } = await decodeVault(key, remote.bytes)
    if (vault.status !== 'open' || isPlain(header)) return null
    taken = null
    if (vault.share(header.vaultId)) return header.vaultId
    return vault.addShare({ url, token, secret, name, header }, items)
  }

  /** Un lien à envoyer à une seule personne. */
  const invite = (id: string) => createInvitation(vault.share(id)!)

  /** Vrai si ce qui a été fait ici est arrivé dans le coffre partagé. */
  async function flush(id: string) {
    // Serveur éteint : inutile d'attendre une minute pour le dire.
    await Promise.race([run(id), new Promise((resolve) => setTimeout(resolve, SLOW))])
    return states.get(id)?.status === 'ok'
  }

  function share(noteId: string, id: string) {
    const before = vault.note(noteId)?.share
    const old = before && before.id !== id && vault.share(before.id)
    // La fin de l'ancien partage est notée sur la note : elle doit partir avant d'être remplacée.
    if (old && links.get(old.id)?.known.get(noteId)?.type !== 'deleted') {
      showToast(
        `La fin du partage avec « ${old.name} » n'est pas encore envoyée. Réessaie bientôt.`,
      )
      void run(old.id)
      return
    }
    // Elle y a peut-être déjà été : sans l'avoir lu, son nouveau lien pourrait passer pour ancien.
    if (before && !links.get(id)?.read) {
      showToast('Ce partage n’a pas encore pu être lu. Réessaie une fois le serveur joignable.')
      void run(id)
      return
    }
    vault.shareNote(noteId, id, links.get(id)?.known ?? new Map())
  }

  /** Vrai si les dernières modifications de cette note n'ont pas pu partir. */
  function isStuck(note: Note) {
    const of = vault.shareOf(note)
    return !!of && !['off', 'ok', 'syncing'].includes(states.get(of.id)?.status ?? 'off')
  }

  // --- Quand synchroniser ------------------------------------------------------------------------

  watch(
    () => vault.revision,
    () => {
      clearTimeout(timer)
      if (links.size) timer = setTimeout(runAll, AFTER_EDIT)
    },
  )
  // Un partage rejoint sur un autre appareil arrive par la synchro du coffre personnel.
  watch(
    () => [vault.status, vault.shares] as const,
    ([status, shares]) => {
      const wanted = status === 'open' ? shares : []
      closing = false
      for (const id of links.keys()) if (!wanted.some((share) => share.id === id)) closeLink(id)
      for (const share of wanted) if (!links.has(share.id)) void open(share)
    },
  )
  // Tout est déjà dans le coffre personnel : ce qui n'est pas parti repartira au déverrouillage.
  vault.beforeLock.add(() => {
    closing = true
    clearTimeout(timer)
    for (const id of links.keys()) closeLink(id)
  })
  setInterval(() => document.visibilityState === 'visible' && runAll(), POLL_EVERY)
  document.addEventListener('visibilitychange', runAll)
  window.addEventListener('online', runAll)

  return { states, run, flush, create, join, invite, share, isStuck }
})
