/** La page de l'add-on dans Home Assistant : relier à Tailscale, puis donner les liens de connexion. */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { TRASH_DAYS, type GuestVault, type TrashedVault } from '../guests.ts'
import { connectionLink } from '../link.ts'
import type { Access } from '../token.ts'
import type { Connection } from './tailscale.ts'
import { MAIN_VAULT, type Vaults } from './vaults.ts'

export interface PageOptions {
  vaults: Vaults
  connection: () => Connection
  /** Seule adresse autorisée : celle de Home Assistant, qui a déjà vérifié qui se présente. */
  allowedFrom: string
}

/**
 * Ce que la demande a donné. `token` : un lien à transmettre, qui ne se revoit pas. `confirm` : la
 * question à poser avant d'agir.
 */
type Outcome = { done: string; token?: string } | { problem: string } | { confirm: string }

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

/** `fingerprint` : celle du lien principal affiché, si l'action ne vaut que pour ce coffre-là. */
const act = (
  vault: string,
  action: string,
  label: string,
  fingerprint = '',
) => `<form method="post">
  <input type="hidden" name="coffre" value="${escape(vault)}">
  ${fingerprint && `<input type="hidden" name="empreinte" value="${escape(fingerprint)}">`}
  <button name="action" value="${action}">${label}</button>
</form>`

const REMOVAL = `<p>Supprimer ce coffre : il reste ${TRASH_DAYS} jours dans la corbeille, puis il est effacé.</p>`

/** Une étape de plus dans la page : selon l'app qui l'affiche, une fenêtre du navigateur peut manquer. */
const confirmation = (question: string, consequence: string, button: string) =>
  `<div class="notice" role="alert">
<p><strong>${escape(question)}</strong></p>
<p>${consequence}</p>
<div class="choice">${button}<a href="">Annuler</a></div>
</div>`

const confirmRemoval = ({ name, folder }: Pick<GuestVault, 'name' | 'folder'>) =>
  confirmation(
    `Supprimer le coffre « ${name} » ?`,
    `Son lien cessera aussitôt de marcher. Les notes déjà présentes sur les appareils y restent, mais ne se
synchroniseront plus. Tu pourras le restaurer pendant ${TRASH_DAYS} jours.`,
    act(folder, 'confirmer', 'Supprimer'),
  )

const confirmMainRemoval = ({ token, fingerprint }: Access) =>
  confirmation(
    'Supprimer ton coffre et repartir d’un coffre vide ?',
    `Son lien cessera aussitôt de marcher, et un nouveau le remplacera. Les notes déjà présentes sur tes
appareils y restent : une fois rebranchés avec le nouveau lien, ils les renverront. Si aucun appareil ne les a,
elles ne seront plus que dans la corbeille, pendant ${TRASH_DAYS} jours. ${token ? '' : "L'ancien coffre ne se rouvre qu'avec l'ancien lien."}`,
    act(MAIN_VAULT, 'confirmer', 'Supprimer', fingerprint),
  )

const confirmErasure = ({ name, id }: TrashedVault) =>
  confirmation(
    `Effacer pour de bon le coffre « ${name} » ?`,
    'Ses notes et ses anciennes versions disparaîtront du serveur. Ça ne se rattrape pas.',
    act(id, 'confirmer-definitif', 'Effacer pour de bon'),
  )

/** Son nouveau lien ouvrirait le coffre à qui le demande : il faut déjà connaître l'actuel. */
const renewMasked = (
  vault: string,
) => `<p>Colle le lien actuel, pour montrer que ce coffre est le tien. Un appareil déjà branché le donne, dans
les réglages de l'app.</p>
<form method="post">
  <input type="hidden" name="coffre" value="${escape(vault)}">
  <label>Lien actuel <input name="lien" type="password" autocomplete="off"></label>
  <button name="action" value="renouveler">Changer le lien</button>
</form>`

/** Repliées : on ne les fait pas par erreur. */
const manage = (
  { folder: vault, masked }: Pick<GuestVault, 'folder' | 'masked'>,
  removal = REMOVAL + act(vault, 'supprimer', 'Supprimer le coffre…'),
) => `<details><summary>Gérer</summary>
<p>Effacer les anciennes versions gardées par le serveur : à faire après avoir chiffré des notes qui ne
l'étaient pas, ou changé une phrase secrète connue de quelqu'un. Attends que la synchro soit à jour sur
tous les appareils, sinon la version à effacer reviendra. Les notes actuelles restent.</p>
${act(vault, 'effacer', 'Effacer les anciennes versions')}
<p>Changer le lien, s'il est perdu ou connu de quelqu'un : l'ancien ne marchera plus, et chaque appareil
devra être rebranché avec le nouveau.</p>
${masked ? renewMasked(vault) : act(vault, 'renouveler', 'Changer le lien')}
${removal}
</details>`

const mainRemoval = (
  fingerprint: string,
) => `<p>Supprimer ce coffre et repartir d'un coffre vide, avec un nouveau lien : c'est la
solution si le lien masqué est perdu. L'ancien reste ${TRASH_DAYS} jours dans la corbeille.</p>
${act(MAIN_VAULT, 'supprimer', 'Supprimer le coffre…', fingerprint)}`

const stateOf = ({ saved }: Pick<GuestVault, 'saved'>) =>
  saved
    ? `${(saved.bytes / 1024 / 1024).toFixed(1)} Mo, modifié le ${saved.at.toLocaleDateString('fr')}`
    : 'encore vide'

/** Ses membres n'ont pas de lien à recoller : en changer les couperait tous du partage. */
const manageShared = ({ folder }: GuestVault) => `<details><summary>Gérer</summary>
<p>Un coffre partagé, créé depuis l'app. Seuls ses membres peuvent lire ses notes et y inviter quelqu'un.</p>
${act(folder, 'effacer', 'Effacer les anciennes versions')}
${REMOVAL}${act(folder, 'supprimer', 'Supprimer le coffre…')}
</details>`

const describe = (vault: GuestVault) =>
  `<li><strong>${escape(vault.name)}</strong> : ${stateOf(vault)}${vault.shared ? manageShared(vault) : manage(vault)}</li>`

const describeTrashed = (
  vault: TrashedVault,
) => `<li><strong>${escape(vault.name)}</strong> : ${stateOf(vault)}.
Effacé pour de bon le ${vault.erasedOn.toLocaleDateString('fr')}.
<div class="choice">${act(vault.id, 'restaurer', 'Restaurer')}${act(vault.id, 'effacer-definitif', 'Effacer maintenant…')}</div></li>`

const trashSection = (trash: TrashedVault[]) =>
  trash.length
    ? `<h2>Corbeille</h2>
<p>Un coffre supprimé occupe toujours sa place sur le disque. Restauré, il retrouve ses notes, ses
anciennes versions et son lien.</p>
<ul>${trash.map(describeTrashed).join('')}</ul>`
    : ''

function show(outcome: Outcome, host: string) {
  if ('confirm' in outcome) return outcome.confirm
  if ('problem' in outcome) return `<p class="notice" role="alert">${escape(outcome.problem)}</p>`
  return `<div class="done" role="status"><p>${escape(outcome.done)}</p>
${outcome.token ? copyable(connectionLink(outcome.token, host)) : ''}</div>`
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

const maskLink = (
  fingerprint: string,
) => `<p>Range-le en lieu sûr, par exemple dans un gestionnaire de mots de
passe, puis masque-le : cette page ne pourra plus le montrer. Si quelqu'un a pu le voir, ou si une
sauvegarde de Home Assistant existe déjà, change-le d'abord dans « Gérer ».</p>
<form method="post">
  <input type="hidden" name="empreinte" value="${escape(fingerprint)}">
  <button name="action" value="masquer">Je l'ai mis en lieu sûr, le masquer</button>
</form>`

const mainLink = ({ token, fingerprint }: Access, used: boolean, host: string) =>
  token
    ? `<p>Dans l'app, choisis « Sur un serveur » et colle ce lien. Il donne accès à ton coffre : garde-le pour
toi. L'appareil doit être connecté à Tailscale pour synchroniser.</p>
<details><summary>Afficher le lien</summary>${copyable(connectionLink(token, host))}</details>
<p>Tant qu'il est ici, tout administrateur de Home Assistant peut le lire.
${used ? '' : 'Tu pourras le masquer une fois un premier appareil synchronisé.'}</p>
${used ? maskLink(fingerprint) : ''}
${manage({ folder: MAIN_VAULT, masked: false }, used ? mainRemoval(fingerprint) : '')}`
    : `<p>Il est masqué, et marche toujours. Pour brancher un autre appareil, reprends-le là où tu l'as rangé, ou
dans les réglages de l'app sur un appareil déjà branché.</p>
${manage({ folder: MAIN_VAULT, masked: true }, mainRemoval(fingerprint))}`

function ready(
  { host, expires }: Extract<Connection, { step: 'ready' }>,
  access: Access,
  used: boolean,
  vaults: GuestVault[],
  trash: TrashedVault[],
  outcome?: Outcome,
) {
  return `${outcome ? show(outcome, host) : ''}
${expiryNotice(expires)}
<h2>Ton lien de connexion</h2>
${mainLink(access, used, host)}
<h2>Les autres coffres</h2>
<p>Chaque personne a le sien, avec son propre lien. Il lui faut aussi un accès à la machine « notes »
dans Tailscale.</p>
${vaults.length ? `<ul>${vaults.map(describe).join('')}</ul>` : ''}
<form method="post">
  <label>Nom <input name="nom" required maxlength="${LONGEST_NAME}" autocomplete="off"></label>
  <button name="action" value="ajouter">Ouvrir un coffre</button>
</form>
${trashSection(trash)}`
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
.done .copy { margin-bottom: 0; } .choice { display: flex; flex-wrap: wrap; gap: 16px; align-items: center; }
div.notice p { margin: 0 0 12px; } li { margin-bottom: 12px; }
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

  async function hide(shown: string | null): Promise<Outcome> {
    // Une page restée ouverte peut montrer un ancien lien : masquer le nouveau le perdrait.
    if (shown !== vaults.access.fingerprint)
      return { problem: 'Ton lien a changé depuis. Range le nouveau, puis recommence.' }
    if (!(await vaults.mainVaultUsed()))
      return { problem: "Synchronise d'abord un appareil : il gardera ton lien dans ses réglages." }
    await vaults.hideLink()
    return { done: "Ton lien est masqué. Il marche toujours dans l'app." }
  }

  /** Rend null si l'action ne concerne pas la corbeille. */
  async function applyToTrash(action: string | null, id: string): Promise<Outcome | null> {
    const gone = { problem: "Ce coffre n'est plus dans la corbeille." }
    if (action === 'restaurer') {
      const name = await vaults.restore(id)
      return name ? { done: `Coffre « ${name} » restauré. Son lien marche de nouveau.` } : gone
    }
    if (action === 'effacer-definitif') {
      const vault = (await vaults.trash()).find((other) => other.id === id)
      return vault ? { confirm: confirmErasure(vault) } : gone
    }
    if (action === 'confirmer-definitif') {
      const name = await vaults.erase(id)
      return name
        ? { done: `Coffre « ${name} » effacé. Pense aux sauvegardes de Home Assistant.` }
        : gone
    }
    return null
  }

  async function apply(form: URLSearchParams): Promise<Outcome> {
    const action = form.get('action')
    if (action === 'ajouter') return add(form)
    if (action === 'masquer') return hide(form.get('empreinte'))
    const trashed = await applyToTrash(action, form.get('coffre') ?? '')
    if (trashed) return trashed
    const vault = await vaults.find(form.get('coffre') ?? 'aucun')
    // Son dossier change avec son lien : une page restée ouverte peut désigner l'ancien.
    if (!vault) return { problem: "Ce coffre n'existe plus sous ce lien. Recommence." }
    if (action === 'effacer') {
      await vaults.eraseHistory(vault.folder)
      return { done: 'Anciennes versions effacées. Pense aux sauvegardes de Home Assistant.' }
    }
    if (action === 'renouveler') {
      if (!vaults.mayRenew(vault, form.get('lien') ?? ''))
        return { problem: "Rien n'a changé : ce n'est pas le lien actuel de ce coffre." }
      const token = await vaults.renewLink(vault.folder)
      return vault.folder === MAIN_VAULT
        ? {
            done: 'Ton lien a changé. Le nouveau marche dans quelques secondes. Il est visible ici tant que tu ne le masques pas.',
          }
        : { done: `Le lien de ${vault.name} a changé. ${SEND_NOW}`, token }
    }
    if (vault.folder === MAIN_VAULT) {
      // Un double clic, ou une page rechargée, ne doit pas supprimer aussi le coffre qui l'a remplacé.
      if (form.get('empreinte') !== vaults.access.fingerprint)
        return { problem: 'Ton coffre ou son lien a changé depuis. Rien n’a été supprimé.' }
      if (action === 'supprimer') return { confirm: confirmMainRemoval(vaults.access) }
      if (action === 'confirmer') {
        await vaults.discard(MAIN_VAULT)
        return {
          done: `Ton ancien coffre est dans la corbeille pour ${TRASH_DAYS} jours. Un coffre vide l'a remplacé : son lien, plus bas, marche dans quelques secondes.`,
        }
      }
    } else {
      if (action === 'supprimer') return { confirm: confirmRemoval(vault) }
      if (action === 'confirmer') {
        await vaults.discard(vault.folder)
        return {
          done: `Coffre « ${vault.name} » supprimé. Il reste ${TRASH_DAYS} jours dans la corbeille, en bas de la page.`,
        }
      }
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
        ? ready(
            current,
            vaults.access,
            await vaults.mainVaultUsed(),
            await vaults.others(),
            await vaults.trash(),
            outcome,
          )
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
