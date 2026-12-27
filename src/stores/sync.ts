import { ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { fromUtf8, utf8 } from '@/crypto/bytes'
import { DamagedDataError, open, seal } from '@/crypto/vault'
import { deleteMeta, getMeta, setMeta, type StoredTarget } from '@/storage/db'
import { OtherVaultError, SyncEngine } from '@/sync/engine'
import { askPermission, FileProvider } from '@/sync/fileProvider'
import {
  PermissionNeededError,
  ProviderError,
  RemoteChangedError,
  UnreachableError,
  type SyncProvider,
} from '@/sync/provider'
import { ServerProvider, type ServerSettings } from '@/sync/serverProvider'
import { NewerFormatError, NotAVaultError } from '@/sync/vaultFile'
import { useVaultStore } from './vault'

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
  | 'error'

const AFTER_EDIT = 5_000
const POLL_EVERY = 60_000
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
  const kind = ref<StoredTarget['kind'] | null>(null)
  /** Nom du fichier ou adresse du serveur. */
  const place = ref('')

  let engine: SyncEngine | null = null
  let handle: FileSystemFileHandle | null = null
  let running: Promise<void> | null = null
  /** Vrai du verrouillage à la prochaine ouverture : le coffre se vide, il ne faut plus l'envoyer. */
  let closing = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function run(options: { full?: boolean; repair?: boolean } = {}): Promise<void> {
    if (!engine || closing) return Promise.resolve()
    // Une synchro demandée pendant une autre passe après elle, pour ne rien oublier.
    if (running) return running.then(() => run(options))
    clearTimeout(timer)
    status.value = 'syncing'
    const current = engine
    running = current
      .sync(options)
      .then(() => {
        status.value = 'ok'
        message.value = ''
        lastSync.value = Date.now()
      })
      .catch((error) => {
        const explained = explainSyncError(error)
        status.value = explained.status
        message.value = explained.message
      })
      .finally(() => {
        running = null
      })
    return running
  }

  function attach(provider: SyncProvider, established: boolean) {
    engine = new SyncEngine(provider, vault.local(), established)
  }

  function detach() {
    clearTimeout(timer)
    engine = null
    handle = null
    kind.value = null
    place.value = ''
    status.value = 'off'
    message.value = ''
    lastSync.value = null
  }

  async function sealSettings(settings: ServerSettings) {
    return seal(vault.local().key, utf8(JSON.stringify(settings)), 'serveur')
  }

  /** `established` : le coffre s'y trouve déjà (on vient de l'y ouvrir). */
  async function connectFile(chosen: FileSystemFileHandle, established = false) {
    detach()
    if (!(await askPermission(chosen))) return false
    handle = chosen
    kind.value = 'file'
    place.value = chosen.name
    attach(new FileProvider(chosen), established)
    await run({ full: true })
    return keepIfWorking({ kind: 'file', handle: chosen })
  }

  async function connectServer(settings: ServerSettings, established = false) {
    detach()
    kind.value = 'server'
    place.value = settings.url
    attach(new ServerProvider(settings), established)
    await run({ full: true })
    return keepIfWorking({ kind: 'server', sealed: await sealSettings(settings) })
  }

  /** Un réglage n'est retenu que si la première synchro est passée. */
  async function keepIfWorking(target: StoredTarget) {
    const failure = { status: status.value, message: message.value }
    if (failure.status === 'ok') {
      await setMeta('target', target)
      return true
    }
    detach()
    await deleteMeta('target')
    message.value = failure.message
    return false
  }

  async function disconnect() {
    await running
    detach()
    await deleteMeta('target')
  }

  /** À appeler depuis un clic : le navigateur ne redonne l'accès que sur un geste. */
  async function reconnect() {
    if (handle && !(await askPermission(handle))) return
    await run({ full: true })
  }

  async function resume() {
    const target = await getMeta('target')
    if (!target || engine) return
    kind.value = target.kind
    if (target.kind === 'file') {
      handle = target.handle
      place.value = target.handle.name
      attach(new FileProvider(target.handle), true)
    } else {
      const settings = JSON.parse(
        fromUtf8(await open(vault.local().key, target.sealed, 'serveur')),
      ) as ServerSettings
      place.value = settings.url
      attach(new ServerProvider(settings), true)
    }
    await run({ full: true })
  }

  function schedule() {
    clearTimeout(timer)
    if (engine) timer = setTimeout(() => void run(), AFTER_EDIT)
  }

  // Un contenu à réparer ou un accès à redonner attend une personne : inutile d'insister.
  const canRetry = () => engine && ['ok', 'waiting'].includes(status.value)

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
    kind,
    place,
    run,
    connectFile,
    connectServer,
    disconnect,
    reconnect,
  }
})
