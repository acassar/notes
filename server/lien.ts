/** Affiche le lien de connexion du coffre principal : à garder pour soi. */
import { connectionLink } from './link.ts'
import { loadToken } from './token.ts'

console.log(connectionLink(await loadToken(process.env.DATA_DIR || './data')))
