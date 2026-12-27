import { randomBytes } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Le jeton est créé au premier démarrage : rien à inventer, et jamais un jeton faible. */
export async function loadToken(folder: string) {
  const path = join(folder, 'jeton')
  const existing = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
  return existing.trim() || createToken(folder)
}

/** Remplace le jeton s'il y en avait un. Le serveur ne le lit qu'à son démarrage. */
export async function createToken(folder: string) {
  const path = join(folder, 'jeton')
  // Écrit à côté puis renommé : un premier démarrage raté ne laisse pas un jeton vide.
  const token = randomBytes(32).toString('hex')
  await writeFile(`${path}.tmp`, `${token}\n`, { mode: 0o600, flush: true })
  await rename(`${path}.tmp`, path)
  return token
}
