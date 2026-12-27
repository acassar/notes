import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Le jeton est créé au premier démarrage : rien à inventer, et jamais un jeton faible. */
export async function loadToken(folder: string) {
  const path = join(folder, 'jeton')
  try {
    // « wx » : ne remplace jamais un jeton existant.
    await writeFile(path, `${randomBytes(32).toString('hex')}\n`, { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  const token = (await readFile(path, 'utf8')).trim()
  if (!token) throw new Error(`${path} est vide : supprime-le pour en créer un autre`)
  return token
}
