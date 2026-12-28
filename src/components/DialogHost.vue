<script setup lang="ts">
import { nextTick, ref, useTemplateRef, watch } from 'vue'
import { currentDialog } from '@/composables/useDialogs'

const dialog = useTemplateRef('dialog')
const text = ref('')

watch(currentDialog, async (request) => {
  if (!request) return dialog.value?.close()
  text.value = request.field?.initial ?? ''
  await nextTick()
  dialog.value?.showModal()
  dialog.value?.querySelector('input')?.select()
  // Sur un petit écran, le champ sélectionné ferait défiler les avertissements hors de vue.
  if (request.warnings) dialog.value?.scrollTo(0, 0)
})

function answer(value: string | null) {
  const request = currentDialog.value
  currentDialog.value = null
  request?.resolve(value)
}

function submit() {
  const { field } = currentDialog.value ?? {}
  // Une phrase secrète se transmet telle quelle, espaces compris.
  const value = field?.type === 'password' ? text.value : text.value.trim()
  if (field && !value) return
  answer(value)
}
</script>

<template>
  <dialog ref="dialog" aria-labelledby="dialog-title" @cancel.prevent="answer(null)">
    <form v-if="currentDialog" @submit.prevent="submit">
      <h2 id="dialog-title">{{ currentDialog.title }}</h2>
      <p v-if="currentDialog.message">{{ currentDialog.message }}</p>
      <div v-if="currentDialog.warnings" class="warnings" role="note">
        <strong>À savoir avant</strong>
        <ul>
          <li v-for="warning in currentDialog.warnings" :key="warning">{{ warning }}</li>
        </ul>
      </div>
      <label v-if="currentDialog.field" class="field">
        {{ currentDialog.field.label }}
        <input v-model="text" :type="currentDialog.field.type ?? 'text'" autocomplete="off" />
      </label>
      <div class="actions">
        <button type="button" class="button" @click="answer(null)">Annuler</button>
        <button
          class="button"
          :class="currentDialog.danger ? 'danger' : 'primary'"
          :autofocus="!currentDialog.field && !currentDialog.danger"
        >
          {{ currentDialog.action }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
dialog {
  width: min(420px, calc(100vw - 32px));
  padding: 24px;
  border: 1px solid var(--line);
  border-radius: 16px;
  background: var(--surface);
  color: var(--ink);
}
dialog::backdrop {
  background: rgb(8 18 21 / 0.5);
}
form {
  display: grid;
  gap: 16px;
}
h2 {
  font-size: 1.2rem;
}
.warnings {
  display: grid;
  gap: 8px;
  padding: 14px 16px;
  border-radius: var(--radius);
  background: color-mix(in srgb, var(--danger) 13%, var(--surface));
  font-size: 0.92rem;
  line-height: 1.45;
}
.warnings ul {
  display: grid;
  gap: 6px;
  margin: 0;
  padding-left: 18px;
}
.actions {
  display: flex;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
