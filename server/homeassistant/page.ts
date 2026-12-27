/** La page de l'add-on dans Home Assistant : relier à Tailscale, puis donner les liens de connexion. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { GuestVault } from '../guests.ts'
import { connectionLink } from '../link.ts'
import type { Connection } from './tailscale.ts'
import { MAIN_VAULT, type Vaults } from './vaults.ts'

export interface PageOptions {
  vaults: Vaults
  connection: () => Connection
  /** Seule adresse autorisée : celle de Home Assistant, qui a déjà vérifié qui se présente. */
  allowedFrom: string
}

/** Ce que la demande a donné. `token` : un lien à transmettre, qui ne se revoit pas. */
type Outcome = { done: string; token?: string } | { problem: string }

const LONGEST_NAME = 60
const SEND_NOW = 'Transmets ce lien maintenant : il ne sera plus affiché.'
const LARGEST_FORM = 10_000
/** En dessous, on prévient que Tailscale va couper la connexion. */
const EXPIRY_NOTICE = 200 * 24 * 60 * 60_000

const ENTITIES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}
const escape = (text: string) => text.replace(/[&<>"']/g, (character) => ENTITIES[character]!)

const external = (url: string, label: string) =>
  `<a class="button" href="${escape(url)}" target="_blank" rel="noreferrer">${label}</a>`

const copyable = (link: string) => `<div class="copy">
  <input readonly value="${escape(link)}" aria-label="Lien de connexion" onfocus="this.select()">
  <button type="button" onclick="copyLink(this)">Copier</button>
</div>`

const act = (vault: string, action: string, label: string) => `<form method="post">
  <input type="hidden" name="coffre" value="${escape(vault)}">
  <button name="action" value="${action}">${label}</button>
</form>`

/** Repliées : ces actions ne se rattrapent pas. */
const manage = (vault: string) => `<details><summary>Gérer</summary>
<p>Effacer les anciennes versions gardées par le serveur : à faire après avoir chiffré des notes qui ne
l'étaient pas, ou changé une phrase secrète connue de quelqu'un. Attends que la synchro soit à jour sur
tous les appareils, sinon la version à effacer reviendra. Les notes actuelles restent.</p>
${act(vault, 'effacer', 'Effacer les anciennes versions')}
<p>Changer le lien, s'il est perdu ou connu de quelqu'un : l'ancien ne marchera plus, et chaque appareil
devra être rebranché avec le nouveau.</p>
${act(vault, 'renouveler', 'Changer le lien')}
</details>`

function describe({ name, folder, saved }: GuestVault) {
  const state = saved
    ? `${(saved.bytes / 1024 / 1024).toFixed(1)} Mo, modifié le ${saved.at.toLocaleDateString('fr')}`
    : 'encore vide'
  return `<li><strong>${escape(name)}</strong> : ${state}${manage(folder)}</li>`
}

function setup(connection: Exclude<Connection, { step: 'ready' }>) {
  switch (connection.step) {
    case 'starting':
      return '<p>Démarrage en cours…</p>'
    case 'login':
      return `<h2>1. Relier le serveur à Tailscale</h2>
<p>Il y apparaîtra comme une machine nommée « notes ».</p>
${external(connection.url, 'Relier à Tailscale')}`
    case 'approval':
      return `<h2>Approuver la machine</h2>
<p>Ton réseau Tailscale demande d'approuver les nouvelles machines : approuve « notes ».</p>
${external('https://console.tailscale.com/admin/machines', 'Ouvrir les machines')}`
    case 'https':
      return `<h2>2. Activer HTTPS</h2>
<p>Sans HTTPS, le navigateur interdit à l'app de joindre le serveur. Dans Tailscale, active
« MagicDNS », puis « HTTPS Certificates ». Cette page avance ensuite toute seule.</p>
${external('https://console.tailscale.com/admin/dns', 'Ouvrir les réglages DNS')}`
  }
}

function expiryNotice(expires: Date | null) {
  if (!expires || expires.getTime() - Date.now() > EXPIRY_NOTICE) return ''
  return `<p class="notice">Tailscale déconnectera ce serveur le ${expires.toLocaleDateString('fr')}.
Pour l'éviter, ouvre le menu de la machine « notes » dans
<a href="https://console.tailscale.com/admin/machines" target="_blank" rel="noreferrer">Tailscale</a>
et choisis « Disable key expiry ».</p>`
}

function ready(
  { host, expires }: Extract<Connection, { step: 'ready' }>,
  token: string,
  vaults: GuestVault[],
  outcome?: Outcome,
) {
  const result =
    outcome &&
    ('problem' in outcome
      ? `<p class="notice" role="alert">${escape(outcome.problem)}</p>`
      : `<div class="done" role="status"><p>${escape(outcome.done)}</p>
${outcome.token ? copyable(connectionLink(outcome.token, host)) : ''}</div>`)
  return `${result ?? ''}
${expiryNotice(expires)}
<h2>Ton lien de connexion</h2>
<p>Dans l'app, choisis « Sur un serveur » et colle ce lien. Il donne accès à ton coffre : garde-le pour
toi. L'appareil doit être connecté à Tailscale pour synchroniser.</p>
<details><summary>Afficher le lien</summary>${copyable(connectionLink(token, host))}</details>
${manage(MAIN_VAULT)}
<h2>Les autres coffres</h2>
<p>Chaque personne a le sien, avec son propre lien. Il lui faut aussi un accès à la machine « notes »
dans Tailscale.</p>
${vaults.length ? `<ul>${vaults.map(describe).join('')}</ul>` : ''}
<form method="post">
  <label>Nom <input name="nom" required maxlength="${LONGEST_NAME}" autocomplete="off"></label>
  <button name="action" value="ajouter">Ouvrir un coffre</button>
</form>`
}

/** Sans l'adresse, on ne pourrait pas montrer un lien, qui ne se revoit pas : on ne fait donc rien. */
const NOT_NOW = `<p class="notice" role="alert">Rien n'a été fait : le serveur n'est pas encore joignable.
<a href="">Reviens à la page</a> et recommence.</p>`

const layout = (content: string, refresh: boolean) => `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refresh ? '<meta http-equiv="refresh" content="4">' : ''}
<title>Notes</title>
<style>
:root { color-scheme: light dark; --accent: light-dark(#0f5666, #7fc4d1); --line: light-dark(#ccd6d8, #3b4a4d); }
body { font: 16px/1.5 system-ui, sans-serif; max-width: 40rem; margin: 0 auto; padding: 24px 16px; }
h1 { font-size: 1.5rem; } h2 { font-size: 1.15rem; margin-top: 2rem; }
a { color: var(--accent); }
button, .button { font: inherit; display: inline-block; padding: 8px 16px; border: 0; border-radius: 8px;
  background: var(--accent); color: light-dark(#fff, #10282d); text-decoration: none; cursor: pointer; }
input { font: inherit; padding: 8px; border: 1px solid var(--line); border-radius: 8px; min-width: 0; }
.copy { display: flex; gap: 8px; margin: 12px 0; } .copy input { flex: 1; }
.notice, .done { border: 1px solid var(--line); border-left: 4px solid #e0a03a; border-radius: 8px; padding: 12px; }
.done { border-left-color: var(--accent); } .done p { margin: 0; }
summary { cursor: pointer; } form { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; }
.done .copy { margin-bottom: 0; }
</style>
</head>
<body>
<h1>Serveur de synchro Notes</h1>
${content}
<script>
async function copyLink(button) {
  const field = button.previousElementSibling
  // Sans HTTPS sur Home Assistant, le navigateur ne donne que l'ancienne façon de copier.
  try { await navigator.clipboard.writeText(field.value) }
  catch { field.select(); document.execCommand('copy') }
  button.textContent = 'Copié'
}
</script>
</body>
</html>`

async function formFrom(request: IncomingMessage) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > LARGEST_FORM) break
  }
  return new URLSearchParams(body)
}

export function createPage({ vaults, connection, allowedFrom }: PageOptions) {
  async function add(form: URLSearchParams): Promise<Outcome> {
    // Sur une seule ligne : le nom est affiché dans des listes.
    const name = (form.get('nom') ?? '').replace(/\s+/g, ' ').trim()
    if (!name || name.length > LONGEST_NAME)
      return { problem: `Donne un nom de ${LONGEST_NAME} caractères au plus.` }
    return vaults.add(name).then(
      (token) => ({ done: `Coffre ouvert pour ${name}. ${SEND_NOW}`, token }),
      (error: Error) => ({ problem: error.message }),
    )
  }

  async function apply(form: URLSearchParams): Promise<Outcome> {
    const action = form.get('action')
    if (action === 'ajouter') return add(form)
    const vault = await vaults.find(form.get('coffre') ?? 'aucun')
    // Son dossier change avec son lien : une page restée ouverte peut désigner l'ancien.
    if (!vault) return { problem: "Ce coffre n'existe plus sous ce lien. Recommence." }
    if (action === 'effacer') {
      await vaults.eraseHistory(vault.folder)
      return { done: 'Anciennes versions effacées. Pense aux sauvegardes de Home Assistant.' }
    }
    if (action === 'renouveler') {
      const token = await vaults.renewLink(vault.folder)
      return vault.folder === MAIN_VAULT
        ? { done: 'Ton lien a changé. Le nouveau marche dans quelques secondes.' }
        : { done: `Le lien de ${vault.name} a changé. ${SEND_NOW}`, token }
    }
    return { problem: 'Action inconnue.' }
  }

  // L'une après l'autre : deux clics rapprochés ne doivent pas se mélanger.
  let queue: Promise<unknown> = Promise.resolve()
  function applyInTurn(form: URLSearchParams) {
    const result = queue.then(() => apply(form))
    queue = result.catch(() => {})
    return result
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.socket.remoteAddress?.replace(/^::ffff:/, '') !== allowedFrom)
      return response.writeHead(403).end()
    const current = connection()
    const asked = request.method === 'POST'
    const refused = asked && current.step !== 'ready'
    const outcome = asked && !refused ? await applyInTurn(await formFrom(request)) : undefined
    const content =
      current.step === 'ready'
        ? ready(current, vaults.token, await vaults.others(), outcome)
        : `${refused ? NOT_NOW : ''}${setup(current)}`
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    })
    // Recharger effacerait le refus avant qu'il ne soit lu.
    response.end(layout(content, current.step !== 'ready' && !refused))
  }

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      console.error(error)
      if (response.headersSent) response.destroy()
      else response.writeHead(500).end()
    })
  })
}
