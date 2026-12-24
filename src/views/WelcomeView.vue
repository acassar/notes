<script setup lang="ts">
import { ref, useTemplateRef } from 'vue'
import { ArrowLeft } from '@lucide/vue'
import NewPassphrase from '@/components/NewPassphrase.vue'
import ServerForm from '@/components/ServerForm.vue'
import { showToast } from '@/composables/useToast'
import type { Bytes } from '@/crypto/bytes'
import { unlockVault, WrongSecretError, type VaultHeader } from '@/crypto/vault'
import { explainSyncError, useSyncStore } from '@/stores/sync'
import { useVaultStore } from '@/stores/vault'
import { askPermission, canPickFiles, pickFile } from '@/sync/fileProvider'
import { ProviderError } from '@/sync/provider'
import { ServerProvider, type ServerSettings } from '@/sync/serverProvider'
import { decodeVault, readHeader } from '@/sync/vaultFile'

type Step = 'start' | 'create' | 'recovery' | 'where' | 'server' | 'open'

const vault = useVaultStore()
const sync = useSyncStore()
const step = ref<Step>('start')
const busy = ref(false)
const problem = ref('')

function go(next: Step) {
  problem.value = ''
  step.value = next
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

// --- Nouveau coffre ------------------------------------------------------------------------

const recoveryKey = ref('')
const noted = ref(false)
let finish: () => Promise<void>

const create = (passphrase: string) =>
  attempt(async () => {
    const created = await vault.create(passphrase)
    recoveryKey.value = created.recoveryKey
    finish = created.finish
    go('recovery')
  })

async function copyKey() {
  await navigator.clipboard.writeText(recoveryKey.value)
  showToast('Clé copiée. Range-la ailleurs que dans tes notes.')
}

// --- Coffre existant -------------------------------------------------------------------------

interface Found {
  bytes: Bytes
  header: VaultHeader
  handle?: FileSystemFileHandle
  server?: ServerSettings
}
let found: Found
const passphrase = ref('')
const picker = useTemplateRef('picker')

function use(bytes: Bytes, from: Pick<Found, 'handle' | 'server'> = {}) {
  found = { bytes, header: readHeader(bytes), ...from }
  passphrase.value = ''
  go('open')
}

const chooseFile = () =>
  attempt(async () => {
    if (!canPickFiles()) return picker.value?.click()
    const handle = await pickFile('open')
    if (handle) use(new Uint8Array(await (await handle.getFile()).arrayBuffer()), { handle })
  })

const readPicked = (event: Event) =>
  attempt(async () => {
    const file = (event.target as HTMLInputElement).files?.[0]
    if (file) use(new Uint8Array(await file.arrayBuffer()))
  })

const reachServer = (server: ServerSettings) =>
  attempt(async () => {
    const remote = await new ServerProvider(server).read()
    if (remote.status !== 'data')
      throw new ProviderError("Ce serveur n'a pas encore de coffre. Crées-en un d'abord.")
    use(remote.bytes, { server })
  })

const openFound = () =>
  attempt(async () => {
    const { bytes, header, handle, server } = found
    // Demandé avant le déverrouillage : l'accord du navigateur exige un clic tout récent.
    if (handle) await askPermission(handle)
    const key = await unlockVault(header, passphrase.value)
    await vault.join(key, await decodeVault(key, bytes))
    const connected = handle
      ? await sync.connectFile(handle, true)
      : !server || (await sync.connectServer(server, true))
    if (!connected) showToast('Notes ouvertes, mais la synchro reste à régler dans les réglages.')
  })
</script>

<template>
  <main>
    <div class="card">
      <button v-if="step !== 'start' && step !== 'recovery'" class="back" @click="go('start')">
        <ArrowLeft :size="18" /> Retour
      </button>

      <template v-if="step === 'start'">
        <img src="/favicon.svg" alt="" width="64" height="64" />
        <h1>Tes notes, chiffrées avant de quitter l'appareil</h1>
        <p>
          Personne ne peut les lire sans ta phrase secrète, ni sur ton disque réseau, ni sur un
          serveur. Elles marchent aussi hors ligne.
        </p>
        <button class="button primary" @click="go('create')">Commencer</button>
        <button class="button" @click="go('where')">J'ai déjà un coffre</button>
      </template>

      <template v-else-if="step === 'create'">
        <h1>Choisis ta phrase secrète</h1>
        <p>Elle sert à déverrouiller tes notes sur tous tes appareils.</p>
        <NewPassphrase action="Créer mon coffre" :busy @submit="create" />
      </template>

      <template v-else-if="step === 'recovery'">
        <h1>Note ta clé de secours</h1>
        <p>
          Elle est le seul moyen de rouvrir tes notes si tu oublies ta phrase. Elle ne sera plus
          jamais affichée.
        </p>
        <output class="key">{{ recoveryKey }}</output>
        <button class="button" @click="copyKey">Copier la clé</button>
        <label class="check">
          <input v-model="noted" type="checkbox" /> Je l'ai rangée en lieu sûr
        </label>
        <button class="button primary" :disabled="!noted || busy" @click="attempt(() => finish())">
          Ouvrir mes notes
        </button>
      </template>

      <template v-else-if="step === 'where'">
        <h1>Où est ton coffre ?</h1>
        <button class="button" :disabled="busy" @click="chooseFile">Dans un fichier</button>
        <button class="button" @click="go('server')">Sur un serveur</button>
        <p v-if="!canPickFiles()" class="hint">
          Ce navigateur sait ouvrir le fichier, mais pas le tenir à jour. Pour une synchro
          automatique, utilise Chrome ou Edge.
        </p>
        <input ref="picker" type="file" hidden @change="readPicked" />
      </template>

      <template v-else-if="step === 'server'">
        <h1>Ton serveur</h1>
        <ServerForm action="Continuer" :busy @submit="reachServer" />
      </template>

      <template v-else>
        <h1>Coffre trouvé</h1>
        <form @submit.prevent="openFound">
          <label class="field">
            Phrase secrète du coffre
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
  padding: 24px;
}
.card,
form {
  display: grid;
  gap: 18px;
}
.card {
  width: min(430px, 100%);
}
h1 {
  font-size: 1.6rem;
  letter-spacing: -0.01em;
}
.back {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  color: var(--muted);
}
.key {
  /* Deux lignes de quatre groupes : plus facile à recopier. */
  padding: 18px calc(50% - 10.5ch);
  border-radius: var(--radius);
  background: var(--seal-soft);
  font: 600 1.1rem/1.7 var(--mono);
  text-align: center;
  user-select: all;
}
.check {
  display: flex;
  align-items: center;
  gap: 10px;
}
</style>
