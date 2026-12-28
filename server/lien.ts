/** Affiche le lien de connexion du coffre principal : à garder pour soi. */
import { connectionLink } from './link.ts'
import { loadAccess } from './token.ts'

const { token } = await loadAccess(process.env.DATA_DIR || './data')
if (token) console.log(connectionLink(token))
else {
  console.error(
    "Ce lien a été masqué. Un appareil déjà branché le donne encore, dans les réglages de l'app.",
  )
  process.exitCode = 1
}
