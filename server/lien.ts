/** Affiche le lien de connexion à coller dans l'app. Il donne accès au coffre : à garder pour soi. */
import { VAULT_PATH } from './server.ts'
import { loadToken } from './token.ts'

const { DATA_DIR = './data', SITE_ADDRESS = '', HTTPS_PORT = '443' } = process.env
// « :80 » : un autre proxy porte le domaine, que le serveur ne connaît donc pas.
const behindProxy = !SITE_ADDRESS || SITE_ADDRESS.startsWith(':')
const port = HTTPS_PORT === '443' ? '' : `:${HTTPS_PORT}`
const host = behindProxy ? '<ton domaine>' : `${SITE_ADDRESS}${port}`
console.log(`https://${host}${VAULT_PATH}#${await loadToken(DATA_DIR)}`)
