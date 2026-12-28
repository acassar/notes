import { createHash, randomBytes } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { syncFolder } from './storage.ts'

/** Ce qui ouvre le coffre principal. */
export interface Access {
  /** Null une fois oublié : seule son empreinte reste, et le lien ne peut plus être montré. */
  token: string | null
  /** De quoi reconnaître le jeton, sans permettre de le retrouver. */
  fingerprint: string
}

/** Dans le fichier « jeton », annonce une empreinte à la place du jeton. */
const FORGOTTEN = 'sha256:'

export const fingerprintOf = (token: string) => createHash('sha256').update(token).digest('hex')

/** Le jeton est créé au premier démarrage : rien à inventer, et jamais un jeton faible. */
export async function loadAccess(folder: string): Promise<Access> {
  const content = await readFile(join(folder, 'jeton'), 'utf8').catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return ''
      throw error
    },
  )
  const saved = content.trim()
  if (!saved) return createAccess(folder)
  if (saved.startsWith(FORGOTTEN))
    return { token: null, fingerprint: saved.slice(FORGOTTEN.length) }
  return { token: saved, fingerprint: fingerprintOf(saved) }
}

/** Remplace le jeton s'il y en avait un. Le serveur ne le lit qu'à son démarrage. */
export async function createAccess(folder: string): Promise<Access> {
  return (await prepareAccess(folder))()
}

/** Écrit le nouveau jeton à côté. Reste à l'installer, ce que même un disque plein permet. */
export async function prepareAccess(folder: string): Promise<() => Promise<Access>> {
  const token = randomBytes(32).toString('hex')
  const install = await prepare(folder, token)
  return async () => {
    await install()
    return { token, fingerprint: fingerprintOf(token) }
  }
}

/** Le même jeton ouvre toujours le coffre, mais plus personne ne peut le lire ici. */
export async function forgetToken(folder: string, { fingerprint }: Access): Promise<Access> {
  const install = await prepare(folder, FORGOTTEN + fingerprint)
  await install()
  return { token: null, fingerprint }
}

async function prepare(folder: string, content: string) {
  const path = join(folder, 'jeton')
  // Écrit à côté puis renommé : un premier démarrage raté ne laisse pas un jeton vide.
  await writeFile(`${path}.tmp`, `${content}\n`, { mode: 0o600, flush: true })
  return async () => {
    await rename(`${path}.tmp`, path)
    await syncFolder(folder)
  }
}
