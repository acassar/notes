<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import type { Editor } from '@tiptap/core'
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  ImagePlus,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Table,
  Underline,
  Undo2,
} from '@lucide/vue'
import { askText } from '@/composables/useDialogs'

const { editor } = defineProps<{ editor: Editor }>()
const emit = defineEmits<{ pictures: [files: File[]] }>()
const picker = useTemplateRef('picker')
const inTable = computed(() => editor.isActive('table'))

const chain = () => editor.chain().focus()

async function editLink() {
  if (editor.isActive('link')) return chain().extendMarkRange('link').unsetLink().run()
  const typed = await askText({ title: 'Lien', label: 'Adresse', action: 'Ajouter' })
  if (!typed) return
  const href = /^[a-z][a-z\d+.-]*:/i.test(typed) ? typed : `https://${typed}`
  if (editor.state.selection.empty)
    chain()
      .insertContent({ type: 'text', text: typed, marks: [{ type: 'link', attrs: { href } }] })
      .run()
  else chain().setLink({ href }).run()
}

const tools = computed(() => [
  { icon: Bold, label: 'Gras', on: editor.isActive('bold'), run: () => chain().toggleBold().run() },
  {
    icon: Italic,
    label: 'Italique',
    on: editor.isActive('italic'),
    run: () => chain().toggleItalic().run(),
  },
  {
    icon: Underline,
    label: 'Souligné',
    on: editor.isActive('underline'),
    run: () => chain().toggleUnderline().run(),
  },
  {
    icon: Strikethrough,
    label: 'Barré',
    on: editor.isActive('strike'),
    run: () => chain().toggleStrike().run(),
  },
  {
    icon: Heading1,
    label: 'Grand titre',
    on: editor.isActive('heading', { level: 1 }),
    run: () => chain().toggleHeading({ level: 1 }).run(),
  },
  {
    icon: Heading2,
    label: 'Titre',
    on: editor.isActive('heading', { level: 2 }),
    run: () => chain().toggleHeading({ level: 2 }).run(),
  },
  {
    icon: ListChecks,
    label: 'Cases à cocher',
    on: editor.isActive('taskList'),
    run: () => chain().toggleTaskList().run(),
  },
  {
    icon: List,
    label: 'Liste',
    on: editor.isActive('bulletList'),
    run: () => chain().toggleBulletList().run(),
  },
  {
    icon: ListOrdered,
    label: 'Liste numérotée',
    on: editor.isActive('orderedList'),
    run: () => chain().toggleOrderedList().run(),
  },
  { icon: Link, label: 'Lien', on: editor.isActive('link'), run: editLink },
  { icon: ImagePlus, label: 'Image', on: false, run: () => picker.value?.click() },
  {
    icon: Quote,
    label: 'Citation',
    on: editor.isActive('blockquote'),
    run: () => chain().toggleBlockquote().run(),
  },
  {
    icon: Code,
    label: 'Code',
    on: editor.isActive('code'),
    run: () => chain().toggleCode().run(),
  },
  {
    icon: SquareCode,
    label: 'Bloc de code',
    on: editor.isActive('codeBlock'),
    run: () => chain().toggleCodeBlock().run(),
  },
  {
    icon: Table,
    label: 'Tableau',
    on: inTable.value,
    run: () => chain().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
  },
  {
    icon: Minus,
    label: 'Séparateur',
    on: false,
    run: () => chain().setHorizontalRule().run(),
  },
])

const tableTools = [
  { label: '+ ligne', run: () => chain().addRowAfter().run() },
  { label: '+ colonne', run: () => chain().addColumnAfter().run() },
  { label: '− ligne', run: () => chain().deleteRow().run() },
  { label: '− colonne', run: () => chain().deleteColumn().run() },
  { label: 'Supprimer le tableau', run: () => chain().deleteTable().run() },
]

function pick(event: Event) {
  const input = event.target as HTMLInputElement
  emit('pictures', [...(input.files ?? [])])
  input.value = ''
}
</script>

<template>
  <div class="bar">
    <!-- mousedown.prevent : garder la sélection, et le clavier ouvert sur téléphone. -->
    <div v-if="inTable" class="tools" role="toolbar" aria-label="Tableau" @mousedown.prevent>
      <button v-for="tool in tableTools" :key="tool.label" class="text-tool" @click="tool.run">
        {{ tool.label }}
      </button>
    </div>
    <div class="tools" role="toolbar" aria-label="Mise en forme" @mousedown.prevent>
      <button
        v-for="tool in tools"
        :key="tool.label"
        class="icon-button"
        :class="{ on: tool.on }"
        :aria-label="tool.label"
        :aria-pressed="tool.on"
        :title="tool.label"
        @click="tool.run"
      >
        <component :is="tool.icon" :size="19" />
      </button>
      <span class="gap"></span>
      <button
        class="icon-button"
        aria-label="Annuler"
        :disabled="!editor.can().undo()"
        @click="chain().undo().run()"
      >
        <Undo2 :size="19" />
      </button>
      <button
        class="icon-button"
        aria-label="Rétablir"
        :disabled="!editor.can().redo()"
        @click="chain().redo().run()"
      >
        <Redo2 :size="19" />
      </button>
    </div>
    <input ref="picker" type="file" accept="image/*" multiple hidden @change="pick" />
  </div>
</template>

<style scoped>
.tools {
  display: flex;
  gap: 2px;
  overflow-x: auto;
  scrollbar-width: none;
  padding: 4px 12px;
}
.tools .icon-button {
  flex: none;
}
.gap {
  flex: 1;
}
.text-tool {
  flex: none;
  min-height: 36px;
  padding: 4px 10px;
  border-radius: 8px;
  background: var(--sunken);
  font-size: 0.88rem;
}
</style>
