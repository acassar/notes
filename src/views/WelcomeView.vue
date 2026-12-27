<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import { ArrowLeft, ChevronRight } from '@lucide/vue'
import NewPassphrase from '@/components/NewPassphrase.vue'
import RecoveryKey from '@/components/RecoveryKey.vue'
import ServerChoice from '@/components/ServerChoice.vue'
import { PLACES, type Place } from '@/composables/usePlace'
import { showToast } from '@/composables/useToast'
import type { Bytes } from '@/crypto/bytes'
import { isPlain, NO_ENCRYPTION, unlockVault, WrongSecretError } from '@/crypto/vault'
import { explainSyncError, useSyncStore } from '@/stores/sync'
import { useVaultStore } from '@/stores/vault'
import { askPermission, canPickFiles, pickFile } from '@/sync/fileProvider'
import { connectionLink, isShared } from '@/sync/homeServer'
import { ServerProvider, type ServerSettings } from '@/sync/serverProvider'
import { decodeVault, readHeader } from '@/sync/vaultFile'

type Step =
  | 'start'
  | 'file'
  | 'server'
  | 'plain'
  | 'create'
  | 'recovery'
  | 'open'
  | 'open-plain'
  | 'new-on-server'
  | 'unknown-link'

const vault = useVaultStore()
const sync = useSyncStore()
const step = ref<Step>('start')
const busy = ref(false)
const problem = ref('')

/** Où brancher la synchro une fois le coffre ouvert ; vide : nulle part. */
let target: { handle?: FileSystemFileHandle; server?: ServerSettings } = {}

/** Vrai si on a choisi, en connaissance de cause, de ne pas chiffrer. */
const plain = ref(false)

const FIRST_STEP: Record<Place, Step> = {
  device: 'create',
  file: 'file',
  server: 'server',
  plain: 'plain',
}

function go(next: Step) {
  problem.value = ''
  step.value = next
}

function choose(place: Place) {
  target = {}
  plain.value = false
  linkToNote.value = ''
  go(FIRST_STEP[place])
}

async function attempt(work: () => Promise<void>) {
  busy.value = true
  problem.value = ''
  try {
    await work()
  } catch (error) {
    problem.value =
      error instanceof WrongSecretError
        ? "Ce n'est pas la bonne phrase secrète."
        : explainSyncError(error).message
  } finally {
    busy.value = false
  }
}

async function connectTarget(established: boolean) {
  const { handle, server } = target
  const connected = handle
    ? await sync.connectFile(handle, established)
    : !server ||
      (linkToNote.value
        ? await sync.createOnServer(server)
        : await sync.connectServer(server, established))
  if (connected) {
    if (sync.status === 'waiting')
      showToast("Le serveur ne répond pas encore. L'app réessaiera toute seule.")
    return
  }
  showToast(
    linkToNote.value
      ? 'Tes notes ne sont pas encore sur le serveur, et le lien noté ne sert à rien. Rebranche-le dans les réglages : tu y trouveras le bon.'
      : 'Notes ouvertes, mais la synchro reste à régler dans les réglages.',
  )
}

// --- Nouveau coffre ------------------------------------------------------------------------

const recoveryKey = ref('')
/** Rempli seulement pour un coffre créé sur le serveur proposé : personne d'autre n'a ce lien. */
const linkToNote = ref('')
let finish: () => Promise<void>

// Le sélecteur de fichiers s'ouvre tout de suite : le navigateur l'exige juste après un clic.
const createFile = () =>
  attempt(async () => {
    const handle = await pickFile('create')
    if (!handle) return
    target = { handle }
    go('create')
  })

const create = (passphrase: string) =>
  attempt(async () => {
    const created = await vault.create(passphrase)
    recoveryKey.value = created.recoveryKey
    finish = created.finish
    go('recovery')
  })

const openCreated = () =>
  attempt(async () => {
    await finish()
    await connectTarget(false)
  })

const createPlain = (where: 'device' | 'file') =>
  attempt(async () => {
    target = {}
    if (where === 'file') {
      const handle = await pickFile('create-plain')
      if (!handle) return
      target = { handle }
    }
    await vault.createPlain()
    await connectTarget(false)
  })

// --- Coffre existant -------------------------------------------------------------------------

let found: Bytes
const passphrase = ref('')
const picker = useTemplateRef('picker')

function use(bytes: Bytes) {
  found = bytes
  passphrase.value = ''
  // Quelqu'un a pu déposer là un coffre lisible : on ne l'ouvre jamais sans le dire.
  go(isPlain(readHeader(bytes)) ? 'open-plain' : 'open')
}

const chooseFile = () =>
  attempt(async () => {
    if (!canPickFiles()) return picker.value?.click()
    const handle = await pickFile('open')
    if (!handle) return
    use(new Uint8Array(await (await handle.getFile()).arrayBuffer()))
    target = { handle }
  })

const readPicked = (event: Event) =>
  attempt(async () => {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    target = {}
    if (file) use(new Uint8Array(await file.arrayBuffer()))
    input.value = ''
  })

/** Le serveur dit lui-même s'il faut ouvrir un coffre ou en créer un. */
const reachServer = (server: ServerSettings) =>
  attempt(async () => {
    linkToNote.value = ''
    const remote = await new ServerProvider(server).read()
    if (remote.status === 'data') use(remote.bytes)
    // Un coffre partagé se crée avec un jeton tiré au hasard, jamais avec un lien mal recopié.
    else go(isShared(server.url) ? 'unknown-link' : 'new-on-server')
    target = { server }
  })

const createOnHome = (server: ServerSettings) =>
  attempt(async () => {
    // Pour échouer ici plutôt qu'après avoir fait noter la clé et le lien.
    await new ServerProvider(server).read()
    target = { server }
    linkToNote.value = connectionLink(server)
    go('create')
  })

const createOnServer = () =>
  plain.value
    ? attempt(async () => {
        await vault.createPlain()
        await connectTarget(false)
      })
    : go('create')

function choosePlainServer() {
  plain.value = true
  go('server')
}

async function openFound() {
  // Demandé avant le déverrouillage : l'accord du navigateur exige un clic tout récent.
  if (target.handle) await askPermission(target.handle)
  const header = readHeader(found)
  const key = isPlain(header) ? NO_ENCRYPTION : await unlockVault(header, passphrase.value)
  await vault.join(key, await decodeVault(key, found))
  await connectTarget(true)
}
</script>

<template>
  <main>
    <div class="card">
      <button
        v-if="step !== 'start' && step !== 'recovery'"
        class="back"
        :disabled="busy"
        @click="go('start')"
      >
        <ArrowLeft :size="18" /> Retour
      </button>

      <template v-if="step === 'start'">
        <img src="/favicon.svg" alt="" width="56" height="56" />
        <div class="intro">
          <h1>Où veux-tu garder tes notes ?</h1>
          <p>Tu pourras changer d'avis dans les réglages, sans rien perdre.</p>
        </div>
        <ul class="places">
          <li v-for="(place, id) in PLACES" :key="id">
            <button :data-place="id" @click="choose(id)">
              <span class="icon"><component :is="place.icon" :size="22" /></span>
              <span class="about">
                <strong>{{ place.label }}</strong>
                <span>{{ place.explain }}</span>
              </span>
              <ChevronRight :size="18" />
            </button>
          </li>
        </ul>
        <p class="hint">
          Tu as déjà des notes dans un fichier ou sur un serveur ? Choisis-le, elles s'ouvriront
          ici.
        </p>
      </template>

      <template v-else-if="step === 'file'">
        <h1>Dans un fichier chiffré</h1>
        <template v-if="canPickFiles()">
          <p>
            Choisis un dossier sur ton disque réseau. Sur tes autres appareils, tu ouvriras ce même
            fichier.
          </p>
          <button class="button primary" :disabled="busy" @click="createFile">
            Créer un nouveau fichier
          </button>
        </template>
        <p v-else>
          Ce navigateur sait ouvrir le fichier, mais pas le tenir à jour. Pour une synchro
          automatique, utilise Chrome ou Edge.
        </p>
        <button class="button" :disabled="busy" @click="chooseFile">
          Ouvrir un fichier existant
        </button>
        <input ref="picker" type="file" hidden @change="readPicked" />
      </template>

      <template v-else-if="step === 'server'">
        <h1>Sur un serveur</h1>
        <ServerChoice
          action="Continuer"
          :busy
          :encrypted="!plain"
          @submit="reachServer"
          @create="createOnHome"
        />
      </template>

      <template v-else-if="step === 'plain'">
        <h1>Sans chiffrement</h1>
        <p class="warning" role="note">
          Toute personne qui a accès à cet appareil, ou à l'endroit où tu ranges tes notes, pourra
          les lire. N'y mets ni mot de passe, ni rien de privé.
        </p>
        <p>Tu pourras les chiffrer plus tard dans les réglages.</p>
        <button class="button" :disabled="busy" @click="createPlain('device')">
          Garder sur cet appareil
        </button>
        <button v-if="canPickFiles()" class="button" :disabled="busy" @click="createPlain('file')">
          Créer un fichier lisible
        </button>
        <button class="button" :disabled="busy" @click="chooseFile">
          Ouvrir un fichier existant
        </button>
        <button class="button" :disabled="busy" @click="choosePlainServer">Sur un serveur</button>
        <input ref="picker" type="file" hidden @change="readPicked" />
      </template>

      <template v-else-if="step === 'new-on-server'">
        <h1>Il n'y a pas encore de notes ici</h1>
        <p>Si tu en attendais, vérifie l'adresse. Sinon, on peut y commencer un nouveau coffre.</p>
        <button class="button primary" :disabled="busy" @click="createOnServer">
          Commencer ici
        </button>
        <button class="button" :disabled="busy" @click="go('server')">Corriger l'adresse</button>
      </template>

      <template v-else-if="step === 'unknown-link'">
        <h1>Aucun coffre à ce lien</h1>
        <p>
          Vérifie que tu l'as copié en entier. Tu peux le retrouver dans les réglages d'un appareil
          déjà connecté.
        </p>
        <button class="button primary" @click="go('server')">Corriger le lien</button>
      </template>

      <template v-else-if="step === 'open-plain'">
        <h1>Ces notes ne sont pas chiffrées</h1>
        <p class="warning" role="note">
          Toute personne qui a accès à cet endroit peut les lire, et pourra lire ce que tu y
          ajouteras. Si tu t'attendais à des notes chiffrées, ne les ouvre pas.
        </p>
        <button class="button" :disabled="busy" @click="attempt(openFound)">
          Ouvrir quand même
        </button>
      </template>

      <template v-else-if="step === 'create'">
        <h1>Choisis ta phrase secrète</h1>
        <p>Elle déverrouille tes notes, sur cet appareil et sur les prochains.</p>
        <NewPassphrase action="Chiffrer mes notes" :busy @submit="create" />
      </template>

      <RecoveryKey
        v-else-if="step === 'recovery'"
        :recovery-key
        :link="linkToNote"
        action="Ouvrir mes notes"
        :busy
        @done="openCreated"
      />

      <template v-else>
        <h1>Tes notes sont là</h1>
        <form @submit.prevent="attempt(openFound)">
          <label class="field">
            Leur phrase secrète
            <input
              v-model="passphrase"
              type="password"
              autocomplete="current-password"
              required
              autofocus
            />
          </label>
          <button class="button primary" :disabled="busy">
            {{ busy ? 'Ouverture…' : 'Ouvrir' }}
          </button>
        </form>
      </template>

      <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
    </div>
  </main>
</template>

<style scoped>
main {
  min-height: 100%;
  display: grid;
  place-items: center;
  padding: 24px 20px;
}
.card,
form {
  display: grid;
  gap: 18px;
}
.card {
  width: min(460px, 100%);
}
h1 {
  font-size: 1.6rem;
  letter-spacing: -0.01em;
}
.intro {
  display: grid;
  gap: 6px;
}
.back {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  color: var(--muted);
}
.places {
  display: grid;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.places button {
  display: flex;
  align-items: center;
  gap: 14px;
  width: 100%;
  padding: 14px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--surface);
  text-align: left;
}
.places button > svg {
  color: var(--muted);
}
@media (hover: hover) {
  .places button:hover {
    border-color: var(--place);
  }
}
.icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  border-radius: 11px;
  background: var(--place-soft);
  color: var(--place);
}
.about {
  flex: 1;
  display: grid;
  gap: 2px;
}
.about strong {
  font-weight: 620;
}
.about span {
  color: var(--muted);
  font-size: 0.92rem;
  line-height: 1.4;
}
.warning {
  padding: 14px 16px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--danger) 13%, var(--surface));
}
</style>
