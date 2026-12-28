<script setup lang="ts">
import { ref } from 'vue'
import { Fingerprint, LockKeyhole } from '@lucide/vue'
import NewPassphrase from '@/components/NewPassphrase.vue'
import { confirmAction } from '@/composables/useDialogs'
import { WrongSecretError } from '@/crypto/vault'
import { getMeta } from '@/storage/db'
import { useVaultStore } from '@/stores/vault'
import { NoSecretError } from '@/utils/passkey'

const vault = useVaultStore()
const passphrase = ref('')
const remember = ref(false)
const busy = ref(false)
const problem = ref('')
const forgotten = ref(false)
const recoveryKey = ref('')

async function attempt(work: () => Promise<void>, wrongSecret: string) {
  busy.value = true
  problem.value = ''
  try {
    await work()
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      problem.value = "L'empreinte n'a pas été reconnue, ou la demande a été annulée."
      return
    }
    if (!(error instanceof WrongSecretError)) console.error(error)
    problem.value =
      error instanceof WrongSecretError
        ? wrongSecret
        : "Le coffre de cet appareil n'a pas pu être lu."
  } finally {
    busy.value = false
  }
}

const unlock = () =>
  attempt(
    () => vault.unlock(passphrase.value, remember.value),
    "Ce n'est pas la bonne phrase secrète.",
  )
const unlockWithFingerprint = () =>
  attempt(async () => {
    try {
      await vault.unlockWithFingerprint(remember.value)
    } catch (error) {
      if (!(error instanceof NoSecretError)) throw error
      problem.value = "L'empreinte n'ouvre plus ce coffre. Utilise ta phrase secrète."
    }
  }, "L'empreinte n'ouvre plus ce coffre. Utilise ta phrase secrète.")
const recover = (next: string) =>
  attempt(() => vault.recover(recoveryKey.value, next), "Ce n'est pas la bonne clé de secours.")

async function erase() {
  const target = await getMeta('target')
  const sure = await confirmAction({
    title: 'Effacer les notes de cet appareil ?',
    message:
      target?.kind === 'server'
        ? 'Ce qui est déjà sur le serveur y reste, mais il faudra ton lien de connexion pour le retrouver. Le reste sera perdu pour toujours.'
        : 'Ce qui est déjà synchronisé ou sauvegardé ailleurs y reste. Le reste sera perdu pour toujours.',
    action: 'Tout effacer ici',
    danger: true,
  })
  if (sure) await vault.erase()
}
</script>

<template>
  <main>
    <div class="card">
      <LockKeyhole :size="30" class="lock" />
      <h1>{{ forgotten ? 'Retrouver tes notes' : 'Tes notes sont verrouillées' }}</h1>

      <form v-if="!forgotten" @submit.prevent="unlock">
        <button
          v-if="vault.fingerprint"
          type="button"
          class="button primary"
          :disabled="busy"
          @click="unlockWithFingerprint"
        >
          <Fingerprint :size="20" />
          Utiliser l'empreinte
        </button>
        <label class="field">
          Phrase secrète
          <input
            v-model="passphrase"
            type="password"
            autocomplete="current-password"
            required
            :autofocus="!vault.fingerprint"
          />
        </label>
        <label class="check">
          <input v-model="remember" type="checkbox" />
          <span>
            Rester déverrouillé ici
            <span class="hint">Qui ouvre cet appareil pourra lire tes notes.</span>
          </span>
        </label>
        <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
        <button class="button" :class="{ primary: !vault.fingerprint }" :disabled="busy">
          {{ busy ? 'Déverrouillage…' : 'Déverrouiller' }}
        </button>
        <button type="button" class="link" @click="((forgotten = true), (problem = ''))">
          J'ai oublié ma phrase
        </button>
      </form>

      <template v-else>
        <NewPassphrase action="Changer la phrase et ouvrir" :busy @submit="recover">
          <label class="field">
            Clé de secours
            <input v-model="recoveryKey" autocomplete="off" autocapitalize="characters" required />
            <span class="hint">Les 32 caractères notés à la création du coffre.</span>
          </label>
        </NewPassphrase>
        <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
        <button class="link" @click="((forgotten = false), (problem = ''))">Revenir</button>
        <button class="link" @click="erase">Je n'ai plus ni l'une ni l'autre</button>
      </template>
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
  width: min(400px, 100%);
}
.lock {
  color: var(--accent);
}
h1 {
  font-size: 1.5rem;
}
.check {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.check .hint {
  display: block;
}
.link {
  min-height: 40px;
  color: var(--muted);
  text-decoration: underline;
  text-underline-offset: 3px;
}
</style>
