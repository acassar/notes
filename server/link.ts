import { VAULT_PATH } from './server.ts'

/** Le nom qui mène au serveur, tel que réglé à l'installation. */
function configuredHost() {
  const { SITE_ADDRESS = '', HTTPS_PORT = '443' } = process.env
  // « :80 » : un autre proxy porte le domaine, que le serveur ne connaît donc pas.
  if (!SITE_ADDRESS || SITE_ADDRESS.startsWith(':')) return '<ton domaine>'
  return HTTPS_PORT === '443' ? SITE_ADDRESS : `${SITE_ADDRESS}:${HTTPS_PORT}`
}

/** Le lien de connexion à coller dans l'app. Il donne accès au coffre. */
export const connectionLink = (token: string, host = configuredHost()) =>
  `https://${host}${VAULT_PATH}#${token}`
