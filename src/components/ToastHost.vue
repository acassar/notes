<script setup lang="ts">
import { toast } from '@/composables/useToast'

function undo() {
  toast.value?.undo?.()
  toast.value = null
}
</script>

<template>
  <div class="host" role="status">
    <div v-if="toast" class="toast">
      <span>{{ toast.text }}</span>
      <button v-if="toast.undo" @click="undo">Annuler</button>
    </div>
  </div>
</template>

<style scoped>
.host {
  position: fixed;
  inset: auto 16px calc(72px + env(safe-area-inset-bottom));
  display: grid;
  justify-items: center;
  pointer-events: none;
}
.toast {
  display: flex;
  gap: 16px;
  padding: 12px 16px;
  border-radius: var(--radius);
  background: var(--ink);
  color: var(--bg);
  pointer-events: auto;
}
button {
  font-weight: 650;
  text-decoration: underline;
  text-underline-offset: 3px;
}
</style>
