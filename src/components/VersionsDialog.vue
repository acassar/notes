<script setup lang="ts">
import { onMounted, ref, useTemplateRef } from 'vue'
import { plainText } from '@/model/text'
import { useVaultStore, type PastVersion } from '@/stores/vault'
import { fullDate } from '@/utils/format'

const { noteId } = defineProps<{ noteId: string }>()
const emit = defineEmits<{ close: []; restore: [version: PastVersion] }>()
const vault = useVaultStore()
const dialog = useTemplateRef('dialog')
const versions = ref<PastVersion[]>()

onMounted(async () => {
  dialog.value?.showModal()
  versions.value = await vault.pastVersions(noteId)
})
</script>

<template>
  <dialog ref="dialog" aria-labelledby="versions-title" @close="emit('close')">
    <h2 id="versions-title">Versions précédentes</h2>
    <p class="hint">Gardées sur cet appareil, les 30 dernières.</p>
    <p v-if="versions && !versions.length">Aucune pour l'instant.</p>
    <details v-for="version in versions" :key="version.at">
      <summary>{{ fullDate(version.at) }}</summary>
      <strong>{{ version.title || 'Sans titre' }}</strong>
      <p class="text">{{ plainText(version.doc) || 'Note vide' }}</p>
      <button class="button" @click="emit('restore', version)">Restaurer cette version</button>
    </details>
    <form method="dialog"><button class="button">Fermer</button></form>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(560px, calc(100vw - 32px));
  max-height: 85vh;
  padding: 24px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--surface);
  color: var(--ink);
}
dialog::backdrop {
  background: rgb(8 18 21 / 0.5);
}
details {
  border-bottom: 1px solid var(--line);
  padding: 4px 0;
}
summary {
  padding: 10px 0;
  cursor: pointer;
}
.text {
  max-height: 40vh;
  margin: 6px 0 12px;
  overflow-y: auto;
  white-space: pre-wrap;
}
form {
  margin-top: 20px;
  text-align: right;
}
</style>
