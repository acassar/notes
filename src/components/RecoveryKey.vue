<script setup lang="ts">
import { ref } from 'vue'
import { showToast } from '@/composables/useToast'

const { recoveryKey } = defineProps<{
  recoveryKey: string
  action: string
  busy?: boolean
  cancellable?: boolean
  /** Lien de connexion à noter aussi, si le coffre va sur le serveur proposé. */
  link?: string
}>()
const emit = defineEmits<{ done: []; cancel: [] }>()
const noted = ref(false)

async function copyLink(link: string) {
  await navigator.clipboard.writeText(link)
  showToast('Lien copié. Garde-le pour toi.')
}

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
    <template v-if="link">
      <h2>Et ton lien de connexion</h2>
      <p>
        Il retrouve ton coffre sur le serveur, depuis tes autres appareils ou si tu perds celui-ci.
        Il faut aussi ta phrase pour lire les notes.
      </p>
      <code>{{ link }}</code>
      <button class="button" @click="copyLink(link)">Copier le lien</button>
    </template>
    <label>
      <input v-model="noted" type="checkbox" />
      {{ link ? 'Je les ai rangés en lieu sûr' : "Je l'ai rangée en lieu sûr" }}
    </label>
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
h2 {
  font-size: 1.12rem;
}
code {
  padding: 14px;
  border-radius: var(--radius);
  background: var(--seal-soft);
  font: 0.86rem/1.5 var(--mono);
  overflow-wrap: anywhere;
  user-select: all;
}
label {
  display: flex;
  align-items: center;
  gap: 10px;
}
</style>
