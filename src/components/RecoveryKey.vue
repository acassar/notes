<script setup lang="ts">
import { ref } from 'vue'
import { showToast } from '@/composables/useToast'

const { recoveryKey } = defineProps<{
  recoveryKey: string
  action: string
  busy?: boolean
  cancellable?: boolean
}>()
const emit = defineEmits<{ done: []; cancel: [] }>()
const noted = ref(false)

async function copy() {
  await navigator.clipboard.writeText(recoveryKey)
  showToast('Clé copiée. Range-la ailleurs que dans tes notes.')
}
</script>

<template>
  <div class="recovery">
    <h1>Note ta clé de secours</h1>
    <p>
      Elle est le seul moyen de rouvrir tes notes si tu oublies ta phrase. Elle ne sera plus jamais
      affichée.
    </p>
    <output>{{ recoveryKey }}</output>
    <button class="button" @click="copy">Copier la clé</button>
    <label><input v-model="noted" type="checkbox" /> Je l'ai rangée en lieu sûr</label>
    <button class="button primary" :disabled="!noted || busy" @click="emit('done')">
      {{ action }}
    </button>
    <button v-if="cancellable" class="button" :disabled="busy" @click="emit('cancel')">
      Annuler, ne rien changer
    </button>
  </div>
</template>

<style scoped>
.recovery {
  display: grid;
  gap: 18px;
}
h1 {
  font-size: 1.6rem;
  letter-spacing: -0.01em;
}
output {
  /* Deux lignes de quatre groupes : plus facile à recopier. */
  padding: 18px calc(50% - 10.5ch);
  border-radius: var(--radius);
  background: var(--seal-soft);
  font: 600 1.1rem/1.7 var(--mono);
  text-align: center;
  user-select: all;
}
label {
  display: flex;
  align-items: center;
  gap: 10px;
}
</style>
