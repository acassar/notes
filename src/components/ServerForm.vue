<script setup lang="ts">
import { ref, watch } from 'vue'
import type { ServerSettings } from '@/sync/serverProvider'

const { busy = false } = defineProps<{ action: string; busy?: boolean }>()
const emit = defineEmits<{ submit: [settings: ServerSettings] }>()
const url = ref('')
const token = ref('')

// Le lien de connexion donné par le serveur : « adresse#jeton ».
watch(
  url,
  (value) => {
    const [address, secret] = value.split('#', 2)
    if (!secret) return
    url.value = address!
    token.value = secret
  },
  { flush: 'sync' },
)

const submit = () => emit('submit', { url: url.value.trim(), token: token.value.trim() })
</script>

<template>
  <form @submit.prevent="submit">
    <p class="hint">
      Colle dans l'adresse le lien de connexion affiché par ton serveur : le jeton se remplit tout
      seul. Pas encore de serveur ?
      <a
        href="https://github.com/acassar/notes/blob/main/docs/installer-serveur.md"
        target="_blank"
        rel="noreferrer"
        >Installe le tien</a
      >.
    </p>
    <label class="field">
      Adresse du coffre sur le serveur
      <input
        v-model="url"
        type="url"
        required
        placeholder="https://notes.exemple.fr/api/coffre"
        autocomplete="off"
      />
    </label>
    <label class="field">
      Jeton d'accès
      <input v-model="token" type="password" required autocomplete="off" />
    </label>
    <button class="button primary" :disabled="busy">{{ busy ? 'Connexion…' : action }}</button>
  </form>
</template>

<style scoped>
form {
  display: grid;
  gap: 16px;
}
</style>
