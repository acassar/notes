<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { FolderPlus, Menu, Pencil, Plus, Search, Trash2, X } from '@lucide/vue'
import NoteEditor from '@/components/NoteEditor.vue'
import NoteList from '@/components/NoteList.vue'
import PlaceBadge from '@/components/PlaceBadge.vue'
import SideBar from '@/components/SideBar.vue'
import { askText, confirmAction } from '@/composables/useDialogs'
import type { Note } from '@/model/items'
import { fold, matches } from '@/model/text'
import { usePreferencesStore } from '@/stores/preferences'
import { useSharesStore } from '@/stores/shares'
import { TRASH_DAYS, useVaultStore } from '@/stores/vault'

const vault = useVaultStore()
const shares = useSharesStore()
const { values: preferences } = usePreferencesStore()
const route = useRoute()
const router = useRouter()

const search = ref('')
const drawer = ref(false)
const openId = computed(() => (typeof route.query.note === 'string' ? route.query.note : undefined))
const openNote = computed(() => vault.note(openId.value))
const book = computed(() => vault.notebook(String(route.params.id ?? '')))
const share = computed(() =>
  route.name === 'share' ? vault.share(String(route.params.id)) : undefined,
)
const tag = computed(() => (route.name === 'tag' ? String(route.params.tag) : undefined))

const heading = computed(() => {
  if (route.name === 'favorites') return 'Favoris'
  if (route.name === 'trash') return 'Corbeille'
  if (route.name === 'tag') return `#${tag.value}`
  if (route.name === 'notebook') return book.value?.name ?? 'Carnet introuvable'
  if (route.name === 'share') return share.value?.name ?? 'Partage quitté'
  return 'Toutes les notes'
})

/** Un carnet montre aussi les notes de ses sous-carnets. */
const shownBooks = computed(() => {
  const ids = new Set(book.value ? [book.value.id] : [])
  for (const id of ids)
    for (const child of vault.notebooks) if (child.parentId === id) ids.add(child.id)
  return ids
})

function inSection(note: Note) {
  if (route.name === 'favorites') return note.favorite
  if (route.name === 'share') return !!share.value && vault.shareOf(note)?.id === share.value.id
  if (route.name === 'tag') return note.tags.includes(tag.value!)
  if (route.name === 'notebook') return !!note.notebookId && shownBooks.value.has(note.notebookId)
  return true
}

const shown = computed(() => {
  const words = fold(search.value).split(/\s+/).filter(Boolean)
  const source = route.name === 'trash' ? vault.trash : vault.notes
  const { sort } = preferences
  return source
    .filter((note) => inSection(note) && matches(note, words))
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        (sort === 'title' ? a.title.localeCompare(b.title, 'fr') : b[sort] - a[sort]),
    )
})

const emptyText = computed(() => {
  if (search.value) return 'Aucune note ne contient ces mots.'
  if (route.name === 'trash') return 'La corbeille est vide.'
  if (route.name === 'favorites') return "Touche l'étoile d'une note pour la retrouver ici."
  if (share.value) return 'Ouvre une de tes notes, puis son menu, pour la partager ici.'
  return 'Aucune note ici pour le moment.'
})

watch(
  () => route.path,
  () => {
    drawer.value = false
    search.value = ''
  },
)

async function newNote() {
  const created = vault.addNote({
    notebookId: book.value?.id ?? null,
    tags: tag.value ? [tag.value] : [],
    favorite: route.name === 'favorites',
  })
  if (share.value) shares.share(created.id, share.value.id)
  search.value = ''
  const path = route.name === 'trash' ? '/notes' : route.path
  await router.push({ path, query: { note: created.id } })
}

// Raccourci « Nouvelle note » de l'icône installée.
watch(
  () => route.query.nouvelle,
  async (asked) => {
    if (!asked) return
    await router.replace('/notes')
    await newNote()
  },
  { immediate: true },
)

function closeNote() {
  // Revenir en arrière plutôt qu'avancer : le bouton retour du téléphone reste cohérent.
  if (window.history.state?.back === route.path) router.back()
  else void router.replace(route.path)
}

async function rename() {
  if (tag.value) {
    const next = await askText({
      title: 'Renommer le tag',
      label: 'Nom',
      action: 'Renommer',
      initial: tag.value,
    })
    const clean = next?.replace(/^#+/, '').trim()
    if (!clean || clean === tag.value) return
    vault.flushEditors()
    vault.renameTag(tag.value, clean)
    await router.replace(`/tag/${encodeURIComponent(clean)}`)
  } else if (book.value) {
    const { id, name } = book.value
    const next = await askText({
      title: 'Renommer le carnet',
      label: 'Nom',
      action: 'Renommer',
      initial: name,
    })
    if (next) vault.renameNotebook(id, next)
  }
}

async function addChild() {
  const parent = book.value!
  const name = await askText({
    title: `Nouveau carnet dans « ${parent.name} »`,
    label: 'Nom',
    action: 'Créer',
  })
  if (name) await router.push(`/carnet/${vault.addNotebook(name, parent.id).id}`)
}

async function remove() {
  if (route.name === 'trash') {
    const sure = await confirmAction({
      title: 'Vider la corbeille ?',
      message: 'Ces notes disparaîtront aussi de tes autres appareils.',
      action: 'Vider',
      danger: true,
    })
    if (sure) vault.purge(vault.trash.map((note) => note.id))
    return
  }
  const target = book.value
  const what = target ? `le carnet « ${target.name} »` : `le tag « ${tag.value} »`
  const sure = await confirmAction({
    title: `Supprimer ${what} ?`,
    message: 'Ses notes sont gardées.',
    action: 'Supprimer',
    danger: true,
  })
  if (!sure) return
  if (target) vault.removeNotebook(target.id)
  else vault.renameTag(tag.value!, null)
  await router.replace('/notes')
}
</script>

<template>
  <div class="layout" :class="{ reading: openNote }">
    <div class="drawer" :class="{ open: drawer }" @keydown.esc="drawer = false">
      <SideBar />
    </div>
    <button v-if="drawer" class="veil" aria-label="Fermer le menu" @click="drawer = false"></button>

    <section class="list" aria-labelledby="list-title">
      <header>
        <button class="icon-button burger" aria-label="Menu" @click="drawer = true">
          <Menu :size="21" />
        </button>
        <h1 id="list-title">{{ heading }}</h1>
        <button v-if="book || tag" class="icon-button" aria-label="Renommer" @click="rename">
          <Pencil :size="18" />
        </button>
        <button
          v-if="book"
          class="icon-button"
          aria-label="Ajouter un sous-carnet"
          @click="addChild"
        >
          <FolderPlus :size="18" />
        </button>
        <button
          v-if="book || tag || (route.name === 'trash' && vault.trash.length)"
          class="icon-button"
          :aria-label="route.name === 'trash' ? 'Vider la corbeille' : 'Supprimer'"
          @click="remove"
        >
          <Trash2 :size="18" />
        </button>
      </header>
      <PlaceBadge class="place" />
      <div class="search">
        <Search :size="17" />
        <input v-model="search" type="search" placeholder="Chercher" aria-label="Chercher" />
        <button v-if="search" aria-label="Effacer la recherche" @click="search = ''">
          <X :size="16" />
        </button>
      </div>
      <p v-if="vault.storageFailed" class="problem alert" role="alert">
        L'enregistrement sur cet appareil a échoué. Libère de la place, puis modifie la note à
        nouveau.
      </p>
      <p v-if="route.name === 'trash' && shown.length" class="hint alert">
        Une note s'efface d'elle-même après {{ TRASH_DAYS }} jours.
      </p>
      <div class="scroll">
        <NoteList v-if="shown.length" :notes="shown" :open-id="openNote?.id" />
        <p v-else class="empty">{{ emptyText }}</p>
      </div>
      <button v-if="route.name !== 'trash'" class="button primary new" @click="newNote">
        <Plus :size="20" /> Nouvelle note
      </button>
    </section>

    <div class="reader">
      <NoteEditor v-if="openNote" :key="openNote.id" :note-id="openNote.id" @close="closeNote" />
      <p v-else class="empty">Choisis une note, ou commence-en une.</p>
    </div>
  </div>
</template>

<style scoped>
.layout {
  height: 100%;
  /* Un rappel qui reste visible même quand une note occupe tout l'écran. */
  border-top: 4px solid var(--place);
}
.list {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--surface);
}
.list header {
  display: flex;
  align-items: center;
  min-height: 56px;
  padding: 6px 12px;
}
h1 {
  flex: 1;
  min-width: 0;
  padding-left: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 1.2rem;
}
.place {
  width: auto;
  margin: 0 16px 10px;
}
.search {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 16px 8px;
  padding: 0 12px;
  border-radius: var(--radius);
  background: var(--sunken);
  color: var(--muted);
}
.search:focus-within {
  outline: 2px solid var(--accent);
}
.search input {
  flex: 1;
  min-width: 0;
  min-height: 42px;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--ink);
}
.search input::-webkit-search-cancel-button {
  display: none;
}
.search button {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
}
.alert {
  padding: 4px 20px 8px;
}
.scroll {
  flex: 1;
  overflow-y: auto;
}
.empty {
  padding: 48px 24px;
  text-align: center;
  color: var(--muted);
}
.new {
  position: absolute;
  right: 16px;
  bottom: calc(16px + env(safe-area-inset-bottom));
  min-height: 50px;
  box-shadow: 0 4px 16px rgb(8 18 21 / 0.25);
}

/* Téléphone : un panneau à la fois, la navigation dans un tiroir. */
@media (max-width: 899px) {
  .drawer {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 2;
    width: min(310px, 84vw);
    transform: translateX(-100%);
    visibility: hidden;
    transition:
      transform 0.2s ease-out,
      visibility 0.2s;
  }
  .drawer.open {
    transform: none;
    visibility: visible;
  }
  .veil {
    position: fixed;
    inset: 0;
    z-index: 1;
    background: rgb(8 18 21 / 0.45);
  }
  .reader {
    display: none;
  }
  .reading .list {
    display: none;
  }
  .reading .reader {
    display: block;
    height: 100%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .drawer {
    transition: none;
  }
}
@media (min-width: 900px) {
  .layout {
    display: grid;
    grid-template-columns: 240px 320px minmax(0, 1fr);
  }
  .layout > * {
    height: calc(100vh - 4px);
    min-width: 0;
  }
  .drawer,
  .list {
    border-right: 1px solid var(--line);
  }
  .burger,
  .veil,
  .place {
    display: none;
  }
  .reader {
    background: var(--surface);
  }
}
</style>
