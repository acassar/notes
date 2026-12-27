/** La page de l'add-on dans Home Assistant : relier à Tailscale, puis donner les liens de connexion. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { GuestVault, GuestVaults } from '../guests.ts'
import { connectionLink } from '../link.ts'
import type { Connection } from './tailscale.ts'

export interface PageOptions {
  /** Jeton du coffre principal. */
  token: string
  guests: GuestVaults
  connection: () => Connection
  /** Seule adresse autorisée : celle de Home Assistant, qui a déjà vérifié qui se présente. */
  allowedFrom: string
}

/** Un nouveau coffre (son lien ne se revoit pas), ou pourquoi il n'a pas été créé. */
type Outcome = { name: string; token: string } | { error: string }

const LONGEST_NAME = 60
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

function describe({ name, saved }: GuestVault) {
  const state = saved
    ? `${(saved.bytes / 1024 / 1024).toFixed(1)} Mo, modifié le ${saved.at.toLocaleDateString('fr')}`
    : 'encore vide'
  return `<li><strong>${escape(name)}</strong> : ${state}</li>`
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
  const added =
    outcome &&
    ('error' in outcome
      ? `<p class="notice" role="alert">${escape(outcome.error)}</p>`
      : `<div class="added" role="status"><p>Coffre ouvert pour <strong>${escape(outcome.name)}</strong>.
Envoie-lui ce lien maintenant : il ne sera plus affiché.</p>${copyable(connectionLink(outcome.token, host))}</div>`)
  return `${expiryNotice(expires)}
<h2>Ton lien de connexion</h2>
<p>Dans l'app, choisis « Sur un serveur » et colle ce lien. Il donne accès à ton coffre : garde-le pour
toi. L'appareil doit être connecté à Tailscale pour synchroniser.</p>
<details><summary>Afficher le lien</summary>${copyable(connectionLink(token, host))}</details>
<h2>Les autres coffres</h2>
<p>Chaque personne a le sien, avec son propre lien. Il lui faut aussi un accès à la machine « notes »
dans Tailscale.</p>
${added ?? ''}
${vaults.length ? `<ul>${vaults.map(describe).join('')}</ul>` : ''}
<form method="post">
  <label>Nom <input name="nom" required maxlength="${LONGEST_NAME}" autocomplete="off"></label>
  <button>Ouvrir un coffre</button>
</form>`
}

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
.notice, .added { border: 1px solid var(--line); border-left: 4px solid #e0a03a; border-radius: 8px; padding: 12px; }
.added { border-left-color: var(--accent); } .added p { margin: 0; }
summary { cursor: pointer; } form { display: flex; flex-wrap: wrap; gap: 8px; align-items: end; }
.added .copy { margin-bottom: 0; }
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

async function nameFrom(request: IncomingMessage) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > LARGEST_FORM) return ''
  }
  // Sur une seule ligne : le nom est affiché dans des listes.
  return (new URLSearchParams(body).get('nom') ?? '').replace(/\s+/g, ' ').trim()
}

export function createPage({ token, guests, connection, allowedFrom }: PageOptions) {
  async function add(request: IncomingMessage): Promise<Outcome> {
    const name = await nameFrom(request)
    if (!name || name.length > LONGEST_NAME)
      return { error: `Donne un nom de ${LONGEST_NAME} caractères au plus.` }
    return guests.add(name).then(
      (added) => ({ name, token: added }),
      (error: Error) => ({ error: error.message }),
    )
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (request.socket.remoteAddress?.replace(/^::ffff:/, '') !== allowedFrom)
      return response.writeHead(403).end()
    const current = connection()
    // Sans adresse, on ne pourrait pas donner le lien du nouveau coffre, qui ne se revoit pas.
    const outcome =
      request.method === 'POST' && current.step === 'ready' ? await add(request) : undefined
    const content =
      current.step === 'ready'
        ? ready(current, token, await guests.list(), outcome)
        : setup(current)
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    })
    response.end(layout(content, current.step !== 'ready'))
  }

  return createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      console.error(error)
      if (response.headersSent) response.destroy()
      else response.writeHead(500).end()
    })
  })
}
