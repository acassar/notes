/** Affiche le lien de connexion à coller dans l'app. Il donne accès au coffre : à garder pour soi. */
import { VAULT_PATH } from './server.ts'
import { loadToken } from './token.ts'

const { DATA_DIR = './data', SITE_ADDRESS = '' } = process.env
// « :80 » : un autre proxy porte le domaine, que le serveur ne connaît donc pas.
const host = !SITE_ADDRESS || SITE_ADDRESS.startsWith(':') ? '<ton domaine>' : SITE_ADDRESS
console.log(`https://${host}${VAULT_PATH}#${await loadToken(DATA_DIR)}`)
