<script setup lang="ts">
import { ref } from 'vue'
import type { ServerSettings } from '@/sync/serverProvider'

const { busy = false } = defineProps<{ action: string; busy?: boolean }>()
const emit = defineEmits<{ submit: [settings: ServerSettings] }>()
const url = ref('')
const token = ref('')
const submit = () => emit('submit', { url: url.value.trim(), token: token.value.trim() })
</script>

<template>
  <form @submit.prevent="submit">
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
