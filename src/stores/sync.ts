import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { showToast } from '@/composables/useToast'
import { fromUtf8, utf8, type Bytes } from '@/crypto/bytes'
import { DamagedDataError, open, seal, type VaultKey } from '@/crypto/vault'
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
  CancelledError,
  PermissionNeededError,
  ProviderError,
  RemoteChangedError,
  UnreachableError,
  type SyncProvider,
} from '@/sync/provider'
import { ServerProvider, type ServerSettings } from '@/sync/serverProvider'
import { decodeVault, NewerFormatError, NotAVaultError, readHeader } from '@/sync/vaultFile'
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
    return {
      status: 'error',
      message: "Cet endroit contient un autre coffre. Rien n'a été mélangé.",
    }
  if (error instanceof NotAVaultError)
    return { status: 'error', message: "Ce n'est pas un coffre de Notes." }
  if (error instanceof NewerFormatError)
    return { status: 'error', message: "Coffre créé par une version plus récente de l'app." }
  if (error instanceof ProviderError) return { status: 'error', message: error.message }
  console.error(error)
  return { status: 'error', message: 'La synchro a échoué pour une raison inattendue.' }
}

type Place =
  { kind: 'file'; handle: FileSystemFileHandle } | { kind: 'server'; server: ServerSettings }

const providerFor = (place: Place): SyncProvider =>
  place.kind === 'file' ? new FileProvider(place.handle) : new ServerProvider(place.server)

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
  const hasUnsent = computed(() => kind.value !== null && (nothingThere.value || vault.hasUnsent))
  const unsentText = computed(() => {
    if (unsentNotes.value) return `${plural(unsentNotes.value, 'note')} à envoyer`
    return hasUnsent.value ? 'des changements à envoyer' : ''
  })
  /** Le dernier branchement a échoué parce qu'il aurait rendu lisible une copie chiffrée. */
  const refusedToExpose = ref(false)
  /** Le dernier branchement a échoué parce qu'il y a déjà un autre coffre à cet endroit. */
  const foundOtherVault = ref(false)
  const kind = ref<StoredTarget['kind'] | null>(null)
  /** Nom du fichier ou adresse du serveur. */
  const place = ref('')

  let engine: SyncEngine | null = null
  let provider: SyncProvider | null = null
  let handle: FileSystemFileHandle | null = null
  let server: ServerSettings | null = null
  /** L'endroit de cet autre coffre, le temps de demander s'il faut le rejoindre. */
  let otherPlace: Place | null = null
  let lastError: unknown
  let converting: Promise<void> | null = null
  let running: Promise<void> | null = null
  let queued: Promise<void> | null = null
  let next: SyncOptions = {}
  /** Vrai du verrouillage à la prochaine ouverture : le coffre se vide, il ne faut plus l'envoyer. */
  let closing = false
  /** Verrouillé avant la fin du premier branchement : il n'a pas été retenu, il faut le dire. */
  let interrupted = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function run(options: SyncOptions = {}): Promise<void> {
    if (!engine || closing) return Promise.resolve()
    // Une synchro demandée pendant une autre passe après elle, pour ne rien oublier.
    // Une seule attend : elle vaut pour toutes les demandes faites entre-temps.
    if (running) {
      for (const name of ['full', 'repair', 'expose'] as const) next[name] ||= options[name]
      if (queued) return queued
      const mine = running.then(() => {
        // Oubliée par `detach` pendant l'attente.
        if (queued !== mine) return
        const wanted = next
        next = {}
        queued = null
        return run(wanted)
      })
      return (queued = mine)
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
    const mine = current
      .sync(options)
      .then(async () => {
        // Débranché entre-temps : ce résultat ne concerne plus personne.
        if (engine !== current) return
        status.value = 'ok'
        message.value = ''
        lastSync.value = Date.now()
        // La synchro a réussi, même si sa date ne peut pas être gardée.
        await setMeta('lastSync', lastSync.value).catch((error) => console.error(error))
      })
      .catch((error) => {
        if (engine !== current || error instanceof CancelledError) return
        lastError = error
        const explained = explainSyncError(error)
        status.value = explained.status
        message.value = explained.message
      })
      .finally(() => {
        clearTimeout(slow)
        if (running === mine) running = null
      })
    return (running = mine)
  }

  /** Rend le provider de cet endroit, sans encore rien synchroniser. */
  function pointTo(chosen: Place): SyncProvider {
    if (chosen.kind === 'file') {
      handle = chosen.handle
      place.value = chosen.handle.name
    } else {
      server = chosen.server
      place.value = chosen.server.url
    }
    kind.value = chosen.kind
    return providerFor(chosen)
  }

  function attach(chosen: SyncProvider, established: boolean) {
    provider = chosen
    engine = new SyncEngine(chosen, vault.local(), established)
  }

  function detach() {
    clearTimeout(timer)
    // Un accord donné pour cette copie ne vaut pas pour la prochaine.
    next = {}
    // Une synchro figée ne doit ni bloquer les suivantes, ni toucher au coffre en revenant.
    engine?.cancel()
    running = null
    queued = null
    engine = null
    provider = null
    handle = null
    server = null
    kind.value = null
    place.value = ''
    status.value = 'off'
    message.value = ''
    refusedToExpose.value = false
    foundOtherVault.value = false
    otherPlace = null
    lastSync.value = null
  }

  const targetAt =
    (chosen: Place): TargetFor =>
    async (key) =>
      chosen.kind === 'file'
        ? chosen
        : {
            kind: 'server',
            sealed: await seal(key, utf8(JSON.stringify(chosen.server)), 'serveur'),
          }
  const currentTarget: TargetFor = (key) =>
    targetAt(handle ? { kind: 'file', handle } : { kind: 'server', server: server! })(key)

  async function forgetTarget() {
    await deleteMeta('target')
    await deleteMeta('lastSync')
    await vault.forgetSent()
  }

  /** `established` : le coffre s'y trouve déjà (on vient de l'y ouvrir). */
  async function connectFile(chosen: FileSystemFileHandle, established = false, expose = false) {
    detach()
    if (!(await askPermission(chosen))) return false
    return connect({ kind: 'file', handle: chosen }, established, expose)
  }

  async function connectServer(settings: ServerSettings, established = false, expose = false) {
    detach()
    return connect({ kind: 'server', server: settings }, established, expose)
  }

  async function connect(chosen: Place, established: boolean, expose: boolean) {
    attach(pointTo(chosen), established)
    const mine = engine
    await run({ full: true, expose })
    return keepIfWorking(mine, chosen)
  }

  /** De quoi brancher un autre appareil : à ne copier que sur demande. */
  const link = () => (server ? `${server.url}#${server.token}` : '')

  /** Le serveur du coffre personnel, s'il y en a un : il sait aussi créer un coffre partagé. */
  const personalServer = () => server

  /** Un réglage n'est retenu que si la première synchro est passée. */
  async function keepIfWorking(mine: SyncEngine | null, chosen: Place) {
    // Verrouillé ou débranché pendant l'attente : ne pas toucher à ce qui a été branché depuis.
    if (engine !== mine) return false
    const failure = { status: status.value, message: message.value, error: lastError }
    if (failure.status === 'ok') {
      await setMeta('target', await currentTarget(vault.local().key))
      return true
    }
    detach()
    await forgetTarget()
    message.value = failure.message
    refusedToExpose.value = failure.status === 'exposes'
    if (failure.status === 'error' && failure.error instanceof OtherVaultError) {
      foundOtherVault.value = true
      otherPlace = chosen
    }
    return false
  }

  async function readOther(where: Place): Promise<Bytes> {
    const remote = await providerFor(where).read()
    if (remote.status !== 'data') throw new DamagedDataError()
    return remote.bytes
  }

  /** De quoi demander sa phrase secrète. Rend null si on a verrouillé entre-temps. */
  async function otherVaultHeader() {
    const header = readHeader(await readOther(otherPlace!))
    return otherPlace && header
  }

  /**
   * Fait passer les notes d'ici dans l'autre coffre trouvé, puis synchronise. L'endroit est retenu
   * avec la nouvelle clé : si la synchro n'aboutit pas tout de suite, elle reprendra toute seule.
   */
  async function joinOtherVault(key: VaultKey) {
    const chosen = otherPlace
    // Relu maintenant : un autre appareil a pu y écrire pendant la question.
    const content = chosen && (await decodeVault(key, await readOther(chosen)))
    if (!content || otherPlace !== chosen) {
      showToast("Les coffres n'ont pas été réunis. Recommence.")
      return false
    }
    detach()
    const joined = (provider = pointTo(chosen))
    try {
      await (converting = vault.moveInto(content, key, targetAt(chosen)))
    } catch (error) {
      if (provider === joined) detach()
      throw error
    } finally {
      converting = null
    }
    // Verrouillé entre-temps : la synchro partira au déverrouillage.
    if (provider !== joined || closing) return false
    attach(joined, true)
    await run({ full: true })
    return true
  }

  /** La copie distante va être remplacée : il faut d'abord avoir tout ce qu'elle contient. */
  async function prepareSwitch() {
    if (!provider) return
    const current = engine
    await run({ full: true })
    // Verrouillé pendant l'attente : la demande ne vaut plus, même si une autre synchro a abouti.
    if (engine !== current || closing || status.value !== 'ok')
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
    // Une réunion en cours enregistre l'endroit en finissant : il faut l'oublier après.
    await converting?.catch(() => {})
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
    if (target.kind === 'file') attach(pointTo(target), true)
    else {
      const settings = JSON.parse(
        fromUtf8(await open(vault.local().key, target.sealed, 'serveur')),
      ) as ServerSettings
      attach(pointTo({ kind: 'server', server: settings }), true)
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
      if (now !== 'open') return detach()
      if (interrupted) showToast("La synchro n'a pas eu le temps de se brancher. Recommence.")
      interrupted = false
      void resume()
    },
  )
  vault.beforeLock.add(async () => {
    closing = true
    // Tout est déjà enregistré ici : une synchro abandonnée repartira au déverrouillage.
    let timeout: ReturnType<typeof setTimeout> | undefined
    const tooLong = new Promise<void>((resolve) => (timeout = setTimeout(resolve, BEFORE_LOCK)))
    await Promise.race([running, tooLong])
    clearTimeout(timeout)
    // Un disque figé peut ne jamais répondre : on ferme sans lui.
    interrupted = !!engine && status.value !== 'ok' && !(await getMeta('target'))
    engine?.cancel()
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
    link,
    personalServer,
    run,
    connectFile,
    connectServer,
    refusedToExpose,
    foundOtherVault,
    otherVaultHeader,
    joinOtherVault,
    prepareSwitch,
    switchVault,
    disconnect,
    reconnect,
  }
})
