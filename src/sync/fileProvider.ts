import { sameBytes, type Bytes } from '@/crypto/bytes'
import {
  CancelledError,
  PermissionNeededError,
  ProviderError,
  RemoteChangedError,
  UnreachableError,
  type RemoteState,
  type RemoteVersion,
  type SyncProvider,
} from './provider'

const versionOf = (file: File): RemoteVersion => `${file.lastModified}-${file.size}`

function explain(error: unknown): never {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      throw new PermissionNeededError()
    if (error.name === 'NotFoundError' || error.name === 'NotReadableError')
      throw new UnreachableError('Fichier introuvable. Le disque réseau est-il connecté ?')
    if (error.name === 'NoModificationAllowedError')
      throw new UnreachableError('Le fichier est occupé ou en lecture seule.')
  }
  throw error
}

/** Écritures que le système n'a pas fini de poser, même si la synchro a été abandonnée. */
const landing = new Set<{ handle: FileSystemFileHandle; done: Promise<void> }>()

/** Pose le contenu. Un disque lent ne doit pas pouvoir le poser par-dessus une version plus récente. */
async function commit(handle: FileSystemFileHandle, writable: FileSystemWritableFileStream) {
  const closed = writable.close()
  const entry = { handle, done: closed.catch(() => {}) }
  landing.add(entry)
  try {
    await closed
  } finally {
    landing.delete(entry)
  }
}

/** Un fichier choisi par la personne, n'importe où où le système sait écrire. */
export class FileProvider implements SyncProvider {
  onContact?: () => void
  private cancelled = false

  constructor(private readonly handle: FileSystemFileHandle) {}

  /** Un disque figé ne s'interrompt pas : on renonce à la prochaine étape, sans rien écrire. */
  cancel() {
    this.cancelled = true
  }

  private stopIfCancelled() {
    if (this.cancelled) throw new CancelledError()
  }

  private async file(): Promise<File> {
    for (const { handle, done } of landing)
      if (await handle.isSameEntry(this.handle)) await done
    this.stopIfCancelled()
    if ((await this.handle.queryPermission({ mode: 'readwrite' })) !== 'granted')
      throw new PermissionNeededError()
    return this.handle.getFile()
  }

  async read(known?: RemoteVersion): Promise<RemoteState> {
    try {
      const file = await this.file()
      this.onContact?.()
      if (file.size === 0) return { status: 'empty' }
      const version = versionOf(file)
      if (version === known) return { status: 'unchanged' }
      return { status: 'data', bytes: new Uint8Array(await file.arrayBuffer()), version }
    } catch (error) {
      explain(error)
    }
  }

  async write(bytes: Bytes, expected: RemoteVersion | null): Promise<RemoteVersion> {
    try {
      const before = await this.file()
      if ((before.size === 0 ? null : versionOf(before)) !== expected)
        throw new RemoteChangedError()
      this.stopIfCancelled()
      const writable = await this.handle.createWritable()
      try {
        await writable.write(bytes)
        this.stopIfCancelled()
      } catch (error) {
        await writable.abort().catch(() => {})
        throw error
      }
      await commit(this.handle, writable)
      // Android et certains partages n'écrivent pas d'un bloc : on relit pour être sûr.
      const after = await this.file()
      const written = new Uint8Array(await after.arrayBuffer())
      if (!sameBytes(written, bytes))
        throw new ProviderError("Le fichier relu n'est pas celui qui vient d'être écrit.")
      return versionOf(after)
    } catch (error) {
      explain(error)
    }
  }
}

export const canPickFiles = () => 'showSaveFilePicker' in window && 'showOpenFilePicker' in window

const FILE_NAMES = { create: 'mes-notes.coffre', 'create-plain': 'mes-notes-lisibles.txt' }

/** Rend null si la personne referme le sélecteur. */
export async function pickFile(
  mode: 'create' | 'create-plain' | 'open',
): Promise<FileSystemFileHandle | null> {
  try {
    if (mode !== 'open')
      return await window.showSaveFilePicker({ id: 'coffre', suggestedName: FILE_NAMES[mode] })
    const [handle] = await window.showOpenFilePicker({ id: 'coffre' })
    return handle ?? null
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null
    throw error
  }
}

/** À appeler pendant un geste (toucher, clic), sinon le navigateur refuse d'office. */
export const askPermission = async (handle: FileSystemFileHandle) =>
  (await handle.requestPermission({ mode: 'readwrite' })) === 'granted'
