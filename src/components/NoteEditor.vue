<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import type { JSONContent } from '@tiptap/core'
import { EditorContent, useEditor } from '@tiptap/vue-3'
import {
  ArrowLeft,
  Download,
  EllipsisVertical,
  History,
  Pin,
  RotateCcw,
  Star,
  Trash2,
  UserMinus,
  Users,
  X,
} from '@lucide/vue'
import EditorToolbar from './EditorToolbar.vue'
import VersionsDialog from './VersionsDialog.vue'
import { confirmAction } from '@/composables/useDialogs'
import { showToast } from '@/composables/useToast'
import { createExtensions } from '@/editor/extensions'
import { noteToMarkdown, notesToZip } from '@/editor/markdown'
import { shrinkPicture } from '@/editor/picture'
import { pictureIds } from '@/model/text'
import { useSharesStore } from '@/stores/shares'
import { useVaultStore, type PastVersion } from '@/stores/vault'
import { download, safeName } from '@/utils/download'
import { fullDate } from '@/utils/format'

const { noteId } = defineProps<{ noteId: string }>()
const emit = defineEmits<{ close: [] }>()

const vault = useVaultStore()
const shares = useSharesStore()
const note = computed(() => vault.note(noteId))
const share = computed(() => vault.shareOf(note.value))
const trashed = computed(() => note.value?.trashedAt != null)

const title = ref(note.value?.title ?? '')
const titleField = useTemplateRef('titleField')
const menu = useTemplateRef('menu')
const newTag = ref('')
const showVersions = ref(false)

// --- Enregistrement : au fil de la frappe, avec un court délai -------------------------------

const SAVE_DELAY = 400
let pending = false
let timer: ReturnType<typeof setTimeout> | undefined
/** Le dernier document échangé avec le coffre : tout autre vient de la synchro. */
let shared: JSONContent | undefined = note.value?.doc

const editor = useEditor({
  extensions: createExtensions(vault.picture),
  content: note.value?.doc,
  editable: !trashed.value,
  editorProps: {
    attributes: { class: 'prose', 'aria-label': 'Texte de la note' },
    handlePaste: (_view, event) => takeFiles(event.clipboardData),
    handleDrop: (_view, event) => takeFiles(event.dataTransfer),
    handleClick: (_view, _position, event) => {
      // Dans l'éditeur, un clic place le curseur ; Ctrl ou Cmd + clic ouvre le lien.
      const link = (event.target as HTMLElement).closest('a')
      if (!link || !(event.ctrlKey || event.metaKey || trashed.value)) return false
      window.open(link.href, '_blank', 'noopener,noreferrer')
      return true
    },
  },
  onUpdate: touch,
})

function touch() {
  pending = true
  clearTimeout(timer)
  timer = setTimeout(flush, SAVE_DELAY)
}

function flush() {
  clearTimeout(timer)
  if (!pending || !editor.value) return
  pending = false
  shared = editor.value.getJSON()
  vault.updateNote(noteId, { title: title.value.trim(), doc: shared })
}

watch(note, (now) => {
  if (!now) return emit('close')
  if (now.doc !== shared) {
    // Changée par la synchro. Nos frappes ont déjà été fusionnées, on peut afficher la suite.
    shared = now.doc
    const { from, to } = editor.value!.state.selection
    editor.value!.commands.setContent(now.doc, { emitUpdate: false })
    const end = editor.value!.state.doc.content.size
    if (editor.value!.isFocused)
      editor.value!.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) })
  }
  if (!pending && now.title !== title.value.trim()) title.value = now.title
})
watch(trashed, (value) => editor.value?.setEditable(!value))

const flushWhenHidden = () => document.visibilityState === 'hidden' && flush()

onMounted(() => {
  vault.beforeRead.add(flush)
  document.addEventListener('visibilitychange', flushWhenHidden)
  void nextTick(growTitle)
  if (note.value && !note.value.title && !editor.value?.getText()) titleField.value?.focus()
})
onBeforeUnmount(() => {
  flush()
  vault.beforeRead.delete(flush)
  document.removeEventListener('visibilitychange', flushWhenHidden)
})

function growTitle() {
  const field = titleField.value
  if (!field) return
  field.style.height = 'auto'
  field.style.height = `${field.scrollHeight}px`
}
watch(title, () => nextTick(growTitle))

// --- Images ----------------------------------------------------------------------------------

function takeFiles(data: DataTransfer | null): boolean {
  const pictures = [...(data?.files ?? [])].filter((file) => file.type.startsWith('image/'))
  if (!pictures.length) return false
  void addPictures(pictures)
  return true
}

async function addPictures(files: File[]) {
  for (const file of files) {
    try {
      const { mime, base64 } = await shrinkPicture(file)
      const { id } = vault.addPicture(mime, base64)
      editor.value?.chain().focus().insertContent({ type: 'picture', attrs: { id } }).run()
    } catch {
      showToast(`Impossible de lire l'image « ${file.name} ».`)
    }
  }
}

// --- Rangement ---------------------------------------------------------------------------------

function addTag() {
  const tag = newTag.value.trim().replace(/^#+/, '').trim()
  newTag.value = ''
  if (tag && note.value && !note.value.tags.includes(tag))
    vault.updateNote(noteId, { tags: [...note.value.tags, tag] })
}

const removeTag = (tag: string) =>
  vault.updateNote(noteId, { tags: note.value!.tags.filter((other) => other !== tag) })

const moveTo = (event: Event) =>
  vault.updateNote(noteId, { notebookId: (event.target as HTMLSelectElement).value || null })

function putInTrash() {
  flush()
  vault.updateNote(noteId, { trashedAt: Date.now() })
  const text = share.value
    ? 'Note mise à ta corbeille. Les autres la gardent.'
    : 'Note mise à la corbeille.'
  showToast(text, () => vault.updateNote(noteId, { trashedAt: null }))
  emit('close')
}

async function deleteForever() {
  const sure = await confirmAction({
    title: 'Supprimer pour toujours ?',
    message: share.value
      ? `La note disparaîtra aussi de tes autres appareils, sans pouvoir revenir. Elle reste dans « ${share.value.name} » pour les autres.`
      : 'La note disparaîtra aussi de tes autres appareils.',
    action: 'Supprimer',
    danger: true,
  })
  if (sure) vault.purge([noteId])
}

function shareWith(id: string) {
  menu.value?.hidePopover()
  shares.share(noteId, id)
}

async function stopSharing() {
  menu.value?.hidePopover()
  const sure = await confirmAction({
    title: 'Ne plus partager cette note ?',
    message: `Elle est retirée de « ${share.value!.name} » pour tout le monde. Chacun garde la note telle qu'il l'a, et les changements ne se suivent plus.`,
    action: 'Ne plus partager',
  })
  if (sure) vault.unshareNote(noteId)
}

function exportNote() {
  menu.value?.hidePopover()
  flush()
  const current = note.value!
  const name = safeName(current.title)
  // Avec des images, il faut un dossier.
  if (pictureIds(current.doc).length)
    download(
      `${name}.zip`,
      notesToZip([{ ...current, notebookId: null }], () => undefined, vault.picture),
      'application/zip',
    )
  else download(`${name}.md`, noteToMarkdown(current, vault.picture), 'text/markdown')
}

function openVersions() {
  menu.value?.hidePopover()
  flush()
  showVersions.value = true
}

function restore(version: PastVersion) {
  showVersions.value = false
  title.value = version.title
  editor.value?.commands.setContent(version.doc)
  touch()
  flush()
  showToast('Version restaurée.')
}
</script>

<template>
  <article v-if="note" class="editor">
    <header>
      <button class="icon-button back" aria-label="Retour à la liste" @click="emit('close')">
        <ArrowLeft :size="21" />
      </button>
      <label class="notebook">
        <span class="sr-only">Carnet</span>
        <select :value="note.notebookId ?? ''" :disabled="trashed" @change="moveTo">
          <option value="">Sans carnet</option>
          <option v-for="book in vault.notebooks" :key="book.id" :value="book.id">
            {{ book.name }}
          </option>
        </select>
      </label>
      <span class="gap"></span>
      <template v-if="trashed">
        <button class="button" @click="vault.updateNote(noteId, { trashedAt: null })">
          <RotateCcw :size="18" /> Restaurer
        </button>
        <button class="icon-button" aria-label="Supprimer pour toujours" @click="deleteForever">
          <Trash2 :size="19" />
        </button>
      </template>
      <template v-else>
        <button
          class="icon-button"
          :class="{ on: note.pinned }"
          :aria-pressed="note.pinned"
          aria-label="Épingler en haut de la liste"
          title="Épingler en haut de la liste"
          @click="vault.updateNote(noteId, { pinned: !note.pinned })"
        >
          <Pin :size="19" />
        </button>
        <button
          class="icon-button"
          :class="{ on: note.favorite }"
          :aria-pressed="note.favorite"
          aria-label="Favori"
          title="Favori"
          @click="vault.updateNote(noteId, { favorite: !note.favorite })"
        >
          <Star :size="19" />
        </button>
        <button
          class="icon-button menu-button"
          aria-label="Plus d'actions"
          popovertarget="note-menu"
        >
          <EllipsisVertical :size="19" />
        </button>
        <div id="note-menu" ref="menu" popover class="menu">
          <button @click="openVersions"><History :size="18" /> Versions précédentes</button>
          <button @click="exportNote"><Download :size="18" /> Exporter en Markdown</button>
          <button v-if="share" @click="stopSharing">
            <UserMinus :size="18" /> Ne plus partager
          </button>
          <template v-else>
            <button v-for="to in vault.shares" :key="to.id" @click="shareWith(to.id)">
              <Users :size="18" /> <span>Partager dans « {{ to.name }} »</span>
            </button>
          </template>
          <button class="danger" @click="putInTrash">
            <Trash2 :size="18" /> Mettre à la corbeille
          </button>
        </div>
      </template>
    </header>

    <div class="page" @click.self="editor?.commands.focus('end')">
      <textarea
        ref="titleField"
        v-model="title"
        class="title"
        rows="1"
        placeholder="Titre"
        aria-label="Titre"
        :readonly="trashed"
        @input="touch"
        @keydown.enter.prevent="editor?.commands.focus('start')"
      ></textarea>
      <div class="tags">
        <RouterLink v-if="share" :to="`/partage/${share.id}`" class="tag shared">
          <Users :size="14" aria-label="Partagée dans" /> {{ share.name }}
        </RouterLink>
        <span v-for="tag in note.tags" :key="tag" class="tag">
          #{{ tag }}
          <button v-if="!trashed" :aria-label="`Retirer le tag ${tag}`" @click="removeTag(tag)">
            <X :size="13" />
          </button>
        </span>
        <form v-if="!trashed" @submit.prevent="addTag">
          <input
            v-model="newTag"
            list="known-tags"
            placeholder="Ajouter un tag"
            aria-label="Ajouter un tag"
            enterkeyhint="done"
            autocapitalize="off"
            @blur="addTag"
          />
          <datalist id="known-tags">
            <option v-for="[tag] in vault.tags" :key="tag" :value="tag"></option>
          </datalist>
        </form>
      </div>
      <EditorContent :editor="editor" class="content" />
      <p class="dates">
        Modifiée le {{ fullDate(note.updatedAt) }}, créée le {{ fullDate(note.createdAt) }}
      </p>
    </div>

    <EditorToolbar v-if="editor && !trashed" class="toolbar" :editor @pictures="addPictures" />
    <VersionsDialog v-if="showVersions" :note-id @close="showVersions = false" @restore="restore" />
  </article>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  background: var(--surface);
}
header {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 56px;
  padding: 6px 12px;
}
.gap {
  flex: 1;
}
.notebook {
  min-width: 0;
}
.notebook select {
  max-width: 100%;
  min-height: 40px;
  padding: 4px 8px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--muted);
  text-overflow: ellipsis;
}
.notebook option {
  background: var(--surface);
  color: var(--ink);
}
.menu-button {
  anchor-name: --note-menu;
}
.menu {
  position-anchor: --note-menu;
  inset: auto;
  top: anchor(bottom, 56px);
  right: anchor(right, 12px);
  padding: 6px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  color: var(--ink);
  box-shadow: 0 8px 28px rgb(8 18 21 / 0.18);
}
.menu button {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 6px 14px 6px 10px;
  border-radius: 8px;
}
.menu .danger {
  color: var(--danger);
}
@media (hover: hover) {
  .menu button:hover {
    background: var(--sunken);
  }
}
.page {
  flex: 1;
  overflow-y: auto;
  padding: 8px max(20px, calc(50% - 360px)) 40px;
}
.title {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  outline: 0;
  resize: none;
  overflow: hidden;
  background: transparent;
  font-size: 1.75rem;
  font-weight: 680;
  line-height: 1.2;
  letter-spacing: -0.015em;
}
.title::placeholder {
  color: var(--muted);
  opacity: 0.7;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  margin: 10px 0 18px;
  font-size: 0.9rem;
}
.tag {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 3px 5px 3px 10px;
  border-radius: 99px;
  background: var(--accent-soft);
}
.shared {
  gap: 6px;
  padding-right: 10px;
  color: var(--accent);
  text-decoration: none;
}
.tag button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
}
.tags input {
  width: 130px;
  padding: 4px;
  border: 0;
  border-radius: 6px;
  background: transparent;
}
.content {
  min-height: 40vh;
}
.dates {
  margin-top: 32px;
  color: var(--muted);
  font-size: 0.82rem;
}
.toolbar {
  border-top: 1px solid var(--line);
  padding-bottom: env(safe-area-inset-bottom);
}
@media (min-width: 900px) {
  .back {
    display: none;
  }
  .toolbar {
    order: 1;
    border-top: 0;
    border-bottom: 1px solid var(--line);
  }
  .page {
    order: 2;
    padding-top: 28px;
  }
}
</style>
