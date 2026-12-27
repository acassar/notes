<script setup lang="ts">
import { computed, ref, useTemplateRef, watch } from 'vue'
import { ArrowLeft } from '@lucide/vue'
import PlaceBadge from '@/components/PlaceBadge.vue'
import RecoveryKey from '@/components/RecoveryKey.vue'
import NewPassphrase from '@/components/NewPassphrase.vue'
import ServerChoice from '@/components/ServerChoice.vue'
import { askText, confirmAction } from '@/composables/useDialogs'
import { showToast } from '@/composables/useToast'
import { isPlain, NO_ENCRYPTION, unlockVault, WrongSecretError } from '@/crypto/vault'
import { markdownToNote, notesToZip } from '@/editor/markdown'
import { usePreferencesStore } from '@/stores/preferences'
import { explainSyncError, useSyncStore } from '@/stores/sync'
import { useVaultStore, type TargetFor } from '@/stores/vault'
import { canPickFiles, pickFile } from '@/sync/fileProvider'
import type { ServerSettings } from '@/sync/serverProvider'
import { PLAIN_ON_SHARED } from '@/sync/homeServer'
import { decodeVault, encodeVault, readHeader } from '@/sync/vaultFile'
import { download, today } from '@/utils/download'
import { fullDate, plural } from '@/utils/format'

const vault = useVaultStore()
const sync = useSyncStore()
const { values: preferences } = usePreferencesStore()

const busy = ref(false)
const problem = ref('')
const problemText = useTemplateRef('problemText')
// L'erreur s'affiche en haut, le bouton touché peut être tout en bas.
watch(problem, () => problemText.value?.scrollIntoView({ block: 'center' }), { flush: 'post' })
const choosingServer = ref(false)

async function attempt(work: () => Promise<void>) {
  busy.value = true
  problem.value = ''
  try {
    await work()
  } catch (error) {
    problem.value = explainSyncError(error).message
  } finally {
    busy.value = false
  }
}

// --- Synchro -----------------------------------------------------------------------------------

const state = computed(() => {
  if (sync.status === 'syncing') return 'Synchro en cours…'
  if (sync.status === 'ok' && sync.lastSync)
    return `Tout est à jour. Dernière synchro : ${fullDate(sync.lastSync)}.`
  const parts = [sync.message]
  if (sync.unsentNotes)
    parts.push(`${plural(sync.unsentNotes, 'note')} à envoyer. En attendant, tout est gardé ici.`)
  else if (sync.status === 'waiting') parts.push('Aucune note à envoyer.')
  parts.push(
    sync.lastSync
      ? `Dernière synchro : ${fullDate(sync.lastSync)}.`
      : 'Aucune synchro réussie pour le moment.',
  )
  return parts.join(' ')
})

const confirmExposure = () =>
  confirmAction({
    title: 'Rendre cette copie lisible ?',
    message:
      "Elle est chiffrée, mais tes notes d'ici ne le sont plus. Toute personne qui y a accès pourra lire toutes les notes, celles de tes autres appareils comprises. Ils devront ensuite les rouvrir.",
    action: 'Rendre lisible',
    danger: true,
  })
const agreesToExpose = async () => sync.refusedToExpose && (await confirmExposure())

async function expose() {
  if (await confirmExposure()) await sync.run({ expose: true })
}

const connectFile = (mode: 'create' | 'open') =>
  attempt(async () => {
    const handle = await pickFile(mode === 'create' && !vault.encrypted ? 'create-plain' : mode)
    if (!handle) return
    if (
      (await sync.connectFile(handle)) ||
      ((await agreesToExpose()) && (await sync.connectFile(handle, false, true)))
    )
      showToast('Synchro branchée.')
    else problem.value = sync.message || "L'accès au fichier a été refusé."
  })

const connectServer = (settings: ServerSettings) =>
  attempt(async () => {
    if (
      (await sync.connectServer(settings)) ||
      ((await agreesToExpose()) && (await sync.connectServer(settings, false, true)))
    ) {
      choosingServer.value = false
      showToast('Synchro branchée.')
    } else problem.value = sync.message
  })

async function disconnect() {
  const sure =
    !sync.shared ||
    (await confirmAction({
      title: 'Débrancher ce serveur ?',
      message: sync.pending
        ? 'Tes notes ne sont pas encore arrivées sur le serveur. Elles restent ici, et ton lien de connexion ne servira plus.'
        : 'Tes notes restent ici et sur le serveur. Pour y rebrancher cet appareil, il te faudra ton lien de connexion : copie-le avant.',
      action: 'Débrancher',
    }))
  if (sure) await sync.disconnect()
}

async function copyLink() {
  await navigator.clipboard.writeText(sync.link())
  showToast('Lien copié. Garde-le pour toi.')
}

const createOnServer = (settings: ServerSettings) =>
  attempt(async () => {
    if (await sync.createOnServer(settings)) {
      choosingServer.value = false
      showToast(
        sync.status === 'ok'
          ? 'Synchro branchée. Copie ton lien de connexion et range-le.'
          : "Le serveur ne répond pas encore. L'app réessaiera toute seule.",
      )
    } else problem.value = sync.message
  })

async function repair() {
  const sure = await confirmAction({
    title: 'Réécrire le coffre distant ?',
    message:
      'Il sera remplacé par les notes de cet appareil. Tes autres appareils y remettront ensuite ce qui leur est propre.',
    action: 'Réécrire',
  })
  if (sure) await sync.run({ repair: true })
}

// --- Sauvegardes --------------------------------------------------------------------------------

const backupPicker = useTemplateRef('backupPicker')
const markdownPicker = useTemplateRef('markdownPicker')

const exportVault = () =>
  attempt(async () => {
    const bytes = await encodeVault(vault.local().key, vault.content())
    download(
      vault.encrypted ? `notes-${today()}.coffre` : `notes-lisibles-${today()}.txt`,
      bytes,
      'application/octet-stream',
    )
  })

function exportMarkdown() {
  vault.flushEditors()
  const zip = notesToZip(vault.notes, vault.notebook, vault.picture)
  download(`notes-${today()}.zip`, zip, 'application/zip')
}

function pickedFiles(event: Event): File[] {
  const input = event.target as HTMLInputElement
  const files = [...(input.files ?? [])]
  input.value = ''
  return files
}

function importVault(event: Event) {
  const [file] = pickedFiles(event)
  if (!file) return
  return attempt(async () => {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const header = readHeader(bytes)
    let { key } = vault.local()
    if (isPlain(header)) key = NO_ENCRYPTION
    else if (header.vaultId !== vault.header!.vaultId || !vault.encrypted) {
      const passphrase = await askText({
        title: 'Un autre coffre',
        message: vault.encrypted
          ? 'Ses notes seront ajoutées aux tiennes.'
          : 'Ses notes seront ajoutées aux tiennes, et deviendront lisibles comme elles : ici, rien n’est chiffré.',
        label: 'Phrase secrète de ce coffre',
        action: 'Importer',
        type: 'password',
      })
      if (!passphrase) return
      try {
        key = await unlockVault(header, passphrase)
      } catch (error) {
        if (!(error instanceof WrongSecretError)) throw error
        problem.value = "Ce n'est pas la bonne phrase secrète."
        return
      }
    }
    const count = vault.importItems((await decodeVault(key, bytes)).items)
    showToast(count ? `Notes ajoutées ou mises à jour : ${count}.` : 'Tout y était déjà.')
  })
}

async function importMarkdown(event: Event) {
  const files = pickedFiles(event)
  for (const file of files) vault.addNote(markdownToNote(file.name, await file.text()))
  if (files.length)
    showToast(`${plural(files.length, 'note')} ajoutée${files.length > 1 ? 's' : ''}.`)
}

// --- Sécurité -----------------------------------------------------------------------------------

const currentPassphrase = ref('')
const passphraseProblem = ref('')

async function changePassphrase(next: string) {
  busy.value = true
  passphraseProblem.value = ''
  try {
    await vault.changePassphrase(currentPassphrase.value, next)
    currentPassphrase.value = ''
    showToast('Phrase secrète changée.')
  } catch (error) {
    if (!(error instanceof WrongSecretError)) throw error
    passphraseProblem.value = "La phrase actuelle n'est pas la bonne."
  } finally {
    busy.value = false
  }
}

// --- Chiffrer, ou ne plus chiffrer ----------------------------------------------------------------

const newRecoveryKey = ref('')
let finishEncryption: (targetFor?: TargetFor) => Promise<void>

const NOT_REPLACED =
  "Attention, la copie synchronisée garde son ancienne forme tant que la synchro n'a pas abouti."

const prepareEncryption = (passphrase: string) =>
  attempt(async () => {
    // Avant de montrer la clé de secours : inutile de la faire noter pour échouer ensuite.
    await sync.prepareSwitch()
    const prepared = await vault.encrypt(passphrase)
    finishEncryption = prepared.finish
    newRecoveryKey.value = prepared.recoveryKey
  })

const encrypt = () =>
  attempt(async () => {
    const replaced = await sync.switchVault(finishEncryption)
    newRecoveryKey.value = ''
    if (replaced) showToast('Notes chiffrées.')
    else problem.value = `Notes chiffrées ici. ${NOT_REPLACED}`
  })

function cancelEncryption() {
  newRecoveryKey.value = ''
  problem.value = ''
}

async function removeEncryption() {
  if (sync.shared) {
    problem.value = PLAIN_ON_SHARED
    return
  }
  const sure = await confirmAction({
    title: 'Ne plus chiffrer tes notes ?',
    message: sync.kind
      ? 'Toute personne qui a accès à cet appareil, ou à la copie synchronisée, pourra les lire. Tes autres appareils devront rouvrir les notes.'
      : 'Toute personne qui a accès à cet appareil pourra les lire.',
    action: 'Enlever le chiffrement',
    danger: true,
  })
  if (!sure) return
  await attempt(async () => {
    if (await sync.switchVault(vault.removeEncryption)) showToast('Chiffrement enlevé.')
    else problem.value = `Chiffrement enlevé ici. ${NOT_REPLACED}`
  })
}

async function erase() {
  const unsent =
    sync.unsentNotes && !sync.pending
      ? `Attention, ${plural(sync.unsentNotes, 'note')} à envoyer : ce qui n'est pas encore synchronisé sera perdu. `
      : ''
  const sure = await confirmAction({
    title: 'Effacer les notes de cet appareil ?',
    message:
      unsent +
      (sync.kind === null || sync.pending
        ? 'Tes notes ne sont que sur cet appareil : sans sauvegarde, tes notes seront perdues pour toujours.'
        : vault.encrypted
          ? `Le coffre synchronisé reste en place. Tu pourras le rouvrir avec ${sync.kind === 'server' ? 'ton lien de connexion et ' : ''}ta phrase secrète.`
          : 'La copie synchronisée reste en place. Tu pourras la rouvrir depuis l’accueil.'),
    action: 'Tout effacer ici',
    danger: true,
  })
  if (sure) await vault.erase()
}
</script>

<template>
  <main v-if="newRecoveryKey" class="alone">
    <RecoveryKey
      :recovery-key="newRecoveryKey"
      action="Chiffrer mes notes"
      :busy
      cancellable
      @done="encrypt"
      @cancel="cancelEncryption"
    />
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
  </main>
  <main v-else>
    <header>
      <RouterLink to="/notes" class="icon-button" aria-label="Retour aux notes">
        <ArrowLeft :size="21" />
      </RouterLink>
      <h1>Réglages</h1>
    </header>

    <section>
      <h2>Où sont tes notes</h2>
      <PlaceBadge />
      <p v-if="problem" ref="problemText" class="problem" role="alert">{{ problem }}</p>

      <template v-if="sync.kind && !busy">
        <p>
          {{ sync.kind === 'file' ? 'Fichier' : 'Serveur' }} :
          <strong>{{ sync.place }}</strong>
        </p>
        <p :class="{ problem: sync.status === 'error' || sync.status === 'damaged' }" role="status">
          {{ state }}
        </p>
        <div class="actions">
          <button
            v-if="sync.status === 'permission'"
            class="button primary"
            @click="sync.reconnect()"
          >
            Redonner l'accès
          </button>
          <button v-else-if="sync.status === 'exposes'" class="button danger" @click="expose">
            Rendre la copie lisible
          </button>
          <button v-else-if="sync.status === 'damaged'" class="button primary" @click="repair">
            Réécrire depuis cet appareil
          </button>
          <button
            v-else
            class="button"
            :disabled="sync.status === 'syncing'"
            @click="sync.run({ full: true })"
          >
            Synchroniser maintenant
          </button>
          <button class="button" @click="disconnect">Débrancher</button>
        </div>
        <div v-if="sync.kind === 'server'" class="choice">
          <h3>Tes autres appareils</h3>
          <p class="hint">
            Colle-y ton lien de connexion, dans « Sur un serveur ». Note-le aussi quelque part : si
            tu perds tous tes appareils, il faut ce lien pour retrouver ton coffre. Garde-le pour
            toi.
          </p>
          <button class="button" @click="copyLink">Copier le lien de connexion</button>
        </div>
      </template>

      <template v-else>
        <p>
          Elles sont seulement ici. Pour les retrouver sur tes autres appareils, choisis où en
          ranger une copie{{ vault.encrypted ? ' chiffrée' : ', lisible par qui y a accès' }}.
        </p>
        <div class="choice">
          <h3>{{ vault.encrypted ? 'Un fichier chiffré' : 'Un fichier lisible' }}</h3>
          <template v-if="canPickFiles()">
            <p class="hint">
              Sur un disque de ton réseau ou ailleurs. Crée-le sur le premier appareil, choisis le
              même sur les suivants.
            </p>
            <div class="actions">
              <button class="button" :disabled="busy" @click="connectFile('create')">
                Créer le fichier
              </button>
              <button class="button" :disabled="busy" @click="connectFile('open')">
                Choisir un fichier existant
              </button>
            </div>
          </template>
          <p v-else class="hint">
            Ce navigateur ne sait pas tenir un fichier à jour. Utilise Chrome ou Edge, ou passe par
            les sauvegardes ci-dessous.
          </p>
        </div>
        <div class="choice">
          <h3>Un serveur</h3>
          <p class="hint">Celui proposé par cette app s'il y en a un, ou le tien.</p>
          <ServerChoice
            v-if="choosingServer"
            action="Brancher"
            :busy
            :encrypted="vault.encrypted"
            @submit="connectServer"
            @create="createOnServer"
          />
          <button v-else class="button" @click="choosingServer = true">Brancher un serveur</button>
        </div>
      </template>
    </section>

    <section>
      <h2>Sauvegardes</h2>
      <p class="hint">
        {{
          vault.encrypted
            ? 'Le coffre est chiffré et contient tout.'
            : "Le coffre contient tout, et n'importe qui peut le lire."
        }}
        Le Markdown se lit avec n'importe quelle app : garde-le en lieu sûr.
      </p>
      <div class="actions">
        <button class="button" @click="exportVault">Enregistrer le coffre</button>
        <button class="button" @click="backupPicker?.click()">Importer un coffre</button>
        <button class="button" @click="exportMarkdown">Tout exporter en Markdown</button>
        <button class="button" @click="markdownPicker?.click()">Importer du Markdown</button>
      </div>
      <input ref="backupPicker" type="file" hidden data-test="coffre" @change="importVault" />
      <input
        ref="markdownPicker"
        type="file"
        hidden
        multiple
        accept=".md,.markdown,.txt"
        data-test="markdown"
        @change="importMarkdown"
      />
    </section>

    <section>
      <h2>Affichage</h2>
      <label class="field">
        Thème
        <select v-model="preferences.theme">
          <option value="auto">Comme l'appareil</option>
          <option value="light">Clair</option>
          <option value="dark">Sombre</option>
        </select>
      </label>
      <label class="field">
        Trier les notes par
        <select v-model="preferences.sort">
          <option value="updatedAt">Date de modification</option>
          <option value="createdAt">Date de création</option>
          <option value="title">Titre</option>
        </select>
      </label>
    </section>

    <section>
      <h2>Sécurité</h2>
      <template v-if="vault.encrypted">
        <label class="check">
          <input
            type="checkbox"
            :checked="vault.remembered"
            @change="vault.setRemembered(($event.target as HTMLInputElement).checked)"
          />
          <span>
            Rester déverrouillé sur cet appareil
            <span class="hint">Qui ouvre cet appareil pourra lire tes notes.</span>
          </span>
        </label>
        <label v-if="!vault.remembered" class="field">
          Verrouiller après
          <select v-model.number="preferences.lockAfter">
            <option :value="5">5 minutes sans activité</option>
            <option :value="15">15 minutes sans activité</option>
            <option :value="60">1 heure sans activité</option>
            <option :value="0">Jamais tant que l'app est ouverte</option>
          </select>
        </label>
        <details>
          <summary>Changer la phrase secrète</summary>
          <NewPassphrase action="Changer la phrase" :busy @submit="changePassphrase">
            <label class="field">
              Phrase actuelle
              <input
                v-model="currentPassphrase"
                type="password"
                autocomplete="current-password"
                required
              />
            </label>
          </NewPassphrase>
          <p v-if="passphraseProblem" class="problem" role="alert">{{ passphraseProblem }}</p>
        </details>
        <button class="button" :disabled="busy" @click="removeEncryption">Ne plus chiffrer</button>
      </template>
      <details v-else>
        <summary>Chiffrer mes notes</summary>
        <p class="hint">
          La copie synchronisée sera chiffrée aussi, et tes autres appareils devront rouvrir les
          notes. Les copies lisibles faites avant le restent, comme une sauvegarde ou l'historique
          d'un serveur : pense à les supprimer.
        </p>
        <NewPassphrase action="Continuer" :busy @submit="prepareEncryption" />
      </details>
      <button class="button danger" @click="erase">Effacer les notes de cet appareil</button>
    </section>
  </main>
</template>

<style scoped>
main {
  max-width: 640px;
  margin: 0 auto;
  padding: 8px 20px 64px;
}
.alone {
  max-width: 460px;
  padding-top: 48px;
}
header {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 56px;
  margin-left: -10px;
}
h1 {
  font-size: 1.35rem;
}
section {
  display: grid;
  gap: 16px;
  justify-items: start;
  padding: 26px 0;
}
section + section {
  border-top: 1px solid var(--line);
}
section > .field,
details,
.choice {
  width: 100%;
}
h2 {
  font-size: 1.12rem;
}
h3 {
  font-size: 1rem;
}
.choice {
  display: grid;
  gap: 12px;
  justify-items: start;
  padding: 18px;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
}
.choice form {
  width: 100%;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.check {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.check .hint {
  display: block;
}
summary {
  padding: 8px 0;
  cursor: pointer;
  font-weight: 550;
}
details[open] summary {
  margin-bottom: 12px;
}
</style>
