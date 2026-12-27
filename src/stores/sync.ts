import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { fromUtf8, utf8 } from '@/crypto/bytes'
import { DamagedDataError, open, seal } from '@/crypto/vault'
import { deleteMeta, getMeta, setMeta, type StoredTarget } from '@/storage/db'
import {
  OtherVaultError,
  ReplacedVaultError,
  SyncEngine,
  WouldExposeError,
  type SyncOptions,
} from '@/sync/engine'
import { askPermission, FileProvider } from '@/sync/fileProvider'
import {
  PermissionNeededError,
  ProviderError,
  RemoteChangedError,
  UnreachableError,
  type SyncProvider,
} from '@/sync/provider'
import { connectionLink, isShared, refusePlainOnShared } from '@/sync/homeServer'
import { ServerProvider, type ServerSettings } from '@/sync/serverProvider'
import { NewerFormatError, NotAVaultError } from '@/sync/vaultFile'
import { plural } from '@/utils/format'
import { useVaultStore, type TargetFor } from './vault'

export type SyncStatus =
  | 'off'
  | 'syncing'
  | 'ok'
  /** Disque ou serveur absent : rien à faire, ça repartira. */
  | 'waiting'
  /** Il faut toucher « Reconnecter » pour redonner l'accès au fichier. */
  | 'permission'
  /** Contenu distant illisible : on peut le réécrire depuis cet appareil. */
  | 'damaged'
  /** Copie distante chiffrée, notes d'ici en clair : il faut un accord pour la remplacer. */
  | 'exposes'
  | 'error'

const AFTER_EDIT = 5_000
const POLL_EVERY = 60_000
/** Une machine éteinte ne refuse pas la connexion, elle se tait : on le dit sans attendre l'échec. */
const SLOW = 5_000
/** Ce qu'on laisse à une synchro en cours pour finir quand la personne verrouille. */
const BEFORE_LOCK = 2_000

export function explainSyncError(error: unknown): { status: SyncStatus; message: string } {
  if (error instanceof PermissionNeededError)
    return { status: 'permission', message: "Le navigateur redemande l'accès au fichier." }
  if (error instanceof UnreachableError) return { status: 'waiting', message: error.message }
  if (error instanceof RemoteChangedError)
    return { status: 'waiting', message: 'Un autre appareil écrit en même temps. Nouvel essai.' }
  if (error instanceof DamagedDataError)
    return { status: 'damaged', message: 'Le coffre distant est vide ou abîmé.' }
  if (error instanceof WouldExposeError)
    return {
      status: 'exposes',
      message: "La copie distante est encore chiffrée, alors que tes notes d'ici ne le sont plus.",
    }
  if (error instanceof ReplacedVaultError)
    return {
      status: 'error',
      message:
        'Le chiffrement a été changé depuis un autre appareil. Enregistre une sauvegarde, puis efface les notes de cet appareil et rouvre-les.',
    }
  if (error instanceof OtherVaultError)
    return { status: 'error', message: "C'est le coffre d'un autre jeu de notes." }
  if (error instanceof NotAVaultError)
    return { status: 'error', message: "Ce n'est pas un coffre de Notes." }
  if (error instanceof NewerFormatError)
    return { status: 'error', message: "Coffre créé par une version plus récente de l'app." }
  if (error instanceof ProviderError) return { status: 'error', message: error.message }
  console.error(error)
  return { status: 'error', message: 'La synchro a échoué pour une raison inattendue.' }
}

export const useSyncStore = defineStore('sync', () => {
  const vault = useVaultStore()
  const status = ref<SyncStatus>('off')
  const message = ref('')
  const lastSync = ref<number | null>(null)
  /** Jamais synchronisé, copie distante abîmée ou d'un ancien chiffrement : elle ne garde rien d'ici. */
  const nothingThere = computed(
    () => lastSync.value === null || status.value === 'damaged' || vault.replacementUnsent,
  )
  const isUnsent = (id: string) => nothingThere.value || vault.unsent.has(id)
  const unsentNotes = computed(() =>
    kind.value ? [...vault.notes, ...vault.trash].filter((note) => isUnsent(note.id)).length : 0,
  )
  /** Des notes, mais aussi un carnet, une suppression ou une nouvelle phrase secrète. */
  const hasUnsent = computed(
    () => kind.value !== null && (nothingThere.value || vault.hasUnsent),
  )
  const unsentText = computed(() => {
    if (unsentNotes.value) return `${plural(unsentNotes.value, 'note')} à envoyer`
    return hasUnsent.value ? 'des changements à envoyer' : ''
  })
  /** Le dernier branchement a échoué parce qu'il aurait rendu lisible une copie chiffrée. */
  const refusedToExpose = ref(false)
  const kind = ref<StoredTarget['kind'] | null>(null)
  /** Nom du fichier ou adresse du serveur. */
  const place = ref('')
  /** Sur un serveur ouvert aux inscriptions, tenu par quelqu'un d'autre en général. */
  const shared = computed(() => kind.value === 'server' && isShared(place.value))

  let engine: SyncEngine | null = null
  let provider: SyncProvider | null = null
  let handle: FileSystemFileHandle | null = null
  let server: ServerSettings | null = null
  /** Nouveau coffre dont le premier envoi n'est pas confirmé. */
  const pending = ref(false)
  let running: Promise<void> | null = null
  let queued: Promise<void> | null = null
  let next: SyncOptions = {}
  /** Vrai du verrouillage à la prochaine ouverture : le coffre se vide, il ne faut plus l'envoyer. */
  let closing = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function run(options: SyncOptions = {}): Promise<void> {
    if (!engine || closing) return Promise.resolve()
    // Une synchro demandée pendant une autre passe après elle, pour ne rien oublier.
    // Une seule attend : elle vaut pour toutes les demandes faites entre-temps.
    if (running) {
      for (const name of ['full', 'repair', 'expose'] as const) next[name] ||= options[name]
      return (queued ??= running.then(() => {
        const wanted = next
        next = {}
        queued = null
        return run(wanted)
      }))
    }
    clearTimeout(timer)
    // Serveur éteint : un essai automatique peut durer une minute, « En attente » reste affiché.
    if (status.value !== 'waiting' || options.full) status.value = 'syncing'
    const current = engine
    const slow = setTimeout(() => {
      if (engine !== current) return
      status.value = 'waiting'
      message.value = "Pas de réponse pour l'instant."
    }, SLOW)
    // L'autre bout répond : un long transfert n'est pas une panne.
    provider!.onContact = () => {
      clearTimeout(slow)
      if (engine === current) status.value = 'syncing'
    }
    running = current
      .sync(options)
      .then(async () => {
        // Débranché entre-temps : ce résultat ne concerne plus personne.
        if (engine !== current) return
        status.value = 'ok'
        message.value = ''
        lastSync.value = Date.now()
        // La synchro a réussi, même si sa date ne peut pas être gardée.
        await setMeta('lastSync', lastSync.value).catch((error) => console.error(error))
        if (pending.value && engine === current) {
          pending.value = false
          await saveTarget()
        }
      })
      .catch((error) => {
        if (engine !== current) return
        const explained = explainSyncError(error)
        status.value = explained.status
        message.value = explained.message
      })
      .finally(() => {
        clearTimeout(slow)
        running = null
      })
    return running
  }

  function attach(chosen: SyncProvider, established: boolean) {
    provider = chosen
    engine = new SyncEngine(chosen, vault.local(), established)
  }

  function detach() {
    clearTimeout(timer)
    // Un accord donné pour cette copie ne vaut pas pour la prochaine.
    next = {}
    engine = null
    provider = null
    handle = null
    server = null
    pending.value = false
    kind.value = null
    place.value = ''
    status.value = 'off'
    message.value = ''
    refusedToExpose.value = false
    lastSync.value = null
  }

  const currentTarget: TargetFor = async (key) =>
    handle
      ? { kind: 'file', handle }
      : {
          kind: 'server',
          sealed: await seal(key, utf8(JSON.stringify(server)), 'serveur'),
          pending: pending.value,
        }

  const saveTarget = async () => setMeta('target', await currentTarget(vault.local().key))

  async function forgetTarget() {
    await deleteMeta('target')
    await deleteMeta('lastSync')
    await vault.forgetSent()
  }

  /** `established` : le coffre s'y trouve déjà (on vient de l'y ouvrir). */
  async function connectFile(chosen: FileSystemFileHandle, established = false, expose = false) {
    detach()
    if (!(await askPermission(chosen))) return false
    handle = chosen
    kind.value = 'file'
    place.value = chosen.name
    attach(new FileProvider(chosen), established)
    await run({ full: true, expose })
    return keepIfWorking()
  }

  async function connectServer(settings: ServerSettings, established = false, expose = false) {
    refusePlainOnShared(settings, vault.encrypted)
    detach()
    server = settings
    kind.value = 'server'
    place.value = settings.url
    attach(new ServerProvider(settings), established)
    await run({ full: true, expose })
    return keepIfWorking()
  }

  /**
   * Un coffre tout neuf, dont la personne a peut-être déjà noté le lien : si le réseau flanche, on
   * garde ce lien et on réessaie, au lieu d'en créer un autre plus tard.
   */
  async function createOnServer(settings: ServerSettings) {
    refusePlainOnShared(settings, vault.encrypted)
    detach()
    server = settings
    pending.value = true
    kind.value = 'server'
    place.value = settings.url
    attach(new ServerProvider(settings), false)
    await saveTarget()
    await run({ full: true })
    return status.value === 'waiting' || keepIfWorking()
  }

  /** De quoi brancher un autre appareil : à ne montrer ou copier que sur demande. */
  const link = () => (server ? connectionLink(server) : '')

  /** Un réglage n'est retenu que si la première synchro est passée. */
  async function keepIfWorking() {
    const failure = { status: status.value, message: message.value }
    if (failure.status === 'ok') {
      await saveTarget()
      return true
    }
    detach()
    await forgetTarget()
    message.value = failure.message
    refusedToExpose.value = failure.status === 'exposes'
    return false
  }

  /** La copie distante va être remplacée : il faut d'abord avoir tout ce qu'elle contient. */
  async function prepareSwitch() {
    if (!provider) return
    await run({ full: true })
    if (status.value !== 'ok')
      throw new ProviderError(
        "La synchro doit d'abord aboutir. Réessaie quand le disque ou le serveur répond, ou débranche-la.",
      )
  }

  /**
   * Change le chiffrement, puis remplace la copie distante par le nouveau coffre. Rend faux si
   * cette copie garde encore son ancienne forme.
   */
  async function switchVault(convert: (targetFor?: TargetFor) => Promise<void>) {
    if (!provider) {
      await convert()
      return true
    }
    await prepareSwitch()
    const current = provider
    engine = null
    try {
      await convert(currentTarget)
    } finally {
      // Verrouillé entre-temps : la synchro reprendra au déverrouillage, avec un nouveau provider.
      if (provider === current && !closing) attach(current, true)
    }
    if (!engine) return false
    // L'accord a été donné en confirmant le changement, qui parle de la copie synchronisée.
    await run({ full: true, expose: true })
    return (status.value as SyncStatus) === 'ok'
  }

  async function disconnect() {
    provider?.cancel?.()
    // Sans attendre la synchro en cours : son résultat est ignoré, et le disque peut ne pas répondre.
    detach()
    await forgetTarget()
  }

  /** À appeler depuis un clic : le navigateur ne redonne l'accès que sur un geste. */
  async function reconnect() {
    if (handle && !(await askPermission(handle))) return
    await run({ full: true })
  }

  async function resume() {
    const target = await getMeta('target')
    if (!target || engine) return
    lastSync.value = (await getMeta('lastSync')) ?? null
    kind.value = target.kind
    if (target.kind === 'file') {
      handle = target.handle
      place.value = target.handle.name
      attach(new FileProvider(target.handle), true)
    } else {
      const settings = JSON.parse(
        fromUtf8(await open(vault.local().key, target.sealed, 'serveur')),
      ) as ServerSettings
      server = settings
      place.value = settings.url
      pending.value = target.pending === true
      attach(new ServerProvider(settings), !pending.value)
    }
    await run({ full: true })
  }

  function schedule() {
    clearTimeout(timer)
    // Pendant un essai qui traîne, une seule synchro attend son tour, pas une par frappe.
    if (engine)
      timer = setTimeout(() => void (running ? running.then(schedule) : run()), AFTER_EDIT)
  }

  // Un contenu à réparer ou un accès à redonner attend une personne : inutile d'insister.
  const canRetry = () => engine && !running && ['ok', 'waiting'].includes(status.value)

  watch(() => vault.revision, schedule)
  watch(
    () => vault.status,
    (now) => {
      closing = false
      if (now === 'open') void resume()
      else detach()
    },
  )
  vault.beforeLock.add(async () => {
    closing = true
    // Tout est déjà enregistré ici : une synchro abandonnée repartira au déverrouillage.
    const timeout = setTimeout(() => engine?.cancel(), BEFORE_LOCK)
    await running
    clearTimeout(timeout)
  })
  setInterval(() => {
    if (document.visibilityState === 'visible' && canRetry()) void run()
  }, POLL_EVERY)
  document.addEventListener('visibilitychange', () => {
    // En partant, on pousse tout de suite ; en revenant, on prend ce que les autres ont fait.
    if (canRetry()) void run()
  })
  window.addEventListener('online', () => canRetry() && void run())

  return {
    status,
    message,
    lastSync,
    isUnsent,
    unsentNotes,
    nothingThere,
    hasUnsent,
    unsentText,
    kind,
    place,
    shared,
    pending,
    link,
    run,
    connectFile,
    connectServer,
    createOnServer,
    refusedToExpose,
    prepareSwitch,
    switchVault,
    disconnect,
    reconnect,
  }
})
