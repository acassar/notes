<script setup lang="ts">
import { computed, ref } from 'vue'
import { MIN_PASSPHRASE_LENGTH } from '@/crypto/vault'

const { action, busy = false } = defineProps<{ action: string; busy?: boolean }>()
const emit = defineEmits<{ submit: [passphrase: string] }>()

const passphrase = ref('')
const again = ref('')
const problem = ref('')
const visible = ref(false)
const type = computed(() => (visible.value ? 'text' : 'password'))

function submit() {
  if (passphrase.value.length < MIN_PASSPHRASE_LENGTH)
    problem.value = `Il faut au moins ${MIN_PASSPHRASE_LENGTH} caractères.`
  else if (passphrase.value !== again.value) problem.value = 'Les deux phrases sont différentes.'
  else {
    problem.value = ''
    emit('submit', passphrase.value)
  }
}
</script>

<template>
  <form @submit.prevent="submit">
    <slot />
    <label class="field">
      Phrase secrète
      <input v-model="passphrase" :type="type" autocomplete="new-password" required />
      <span class="hint">Quatre ou cinq mots au hasard valent mieux qu'un mot compliqué.</span>
    </label>
    <label class="field">
      La même, encore une fois
      <input v-model="again" :type="type" autocomplete="new-password" required />
    </label>
    <label class="check"><input v-model="visible" type="checkbox" /> Afficher la phrase</label>
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
    <button class="button primary" :disabled="busy">
      {{ busy ? 'Chiffrement…' : action }}
    </button>
  </form>
</template>

<style scoped>
form {
  display: grid;
  gap: 16px;
}
.check {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
