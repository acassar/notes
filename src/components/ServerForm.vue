<script setup lang="ts">
import { ref } from 'vue'
import type { ServerSettings } from '@/sync/serverProvider'

const { busy = false, address = '' } = defineProps<{
  action: string
  busy?: boolean
  /** Adresse déjà connue : il ne manque alors que le jeton. */
  address?: string
}>()
const emit = defineEmits<{ submit: [settings: ServerSettings] }>()
const url = ref(address)
const token = ref('')

/** Range le lien de connexion donné par le serveur, « adresse#jeton », dans les deux champs. */
function splitLink() {
  const [address, secret] = url.value.trim().split('#', 2)
  if (!secret) return
  url.value = address!
  token.value = secret
}
/** Tout de suite si le lien est collé ; s'il est tapé, seulement une fois le champ quitté. */
const onInput = (event: Event) => {
  if ((event as InputEvent).inputType === 'insertFromPaste') splitLink()
}
/** Une adresse collée remplace celle déjà remplie, au lieu de s'y ajouter. */
function onPaste(event: ClipboardEvent) {
  const pasted = event.clipboardData?.getData('text').trim() ?? ''
  if (!/^https?:\/\//.test(pasted)) return
  event.preventDefault()
  url.value = pasted
  splitLink()
}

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
        @focus="($event.target as HTMLInputElement).select()"
        @paste="onPaste"
        @input="onInput"
        @change="splitLink"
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
