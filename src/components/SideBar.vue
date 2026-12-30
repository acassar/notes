<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  FileText,
  FolderPlus,
  Hash,
  Lock,
  Notebook as NotebookIcon,
  Settings,
  Star,
  Trash2,
  Users,
} from '@lucide/vue'
import PlaceBadge from './PlaceBadge.vue'
import { askText } from '@/composables/useDialogs'
import type { Notebook } from '@/model/items'
import { useVaultStore } from '@/stores/vault'

const vault = useVaultStore()
const route = useRoute()
const router = useRouter()

const counts = computed(() => {
  const byNotebook = new Map<string, number>()
  for (const { notebookId } of vault.notes)
    if (notebookId) byNotebook.set(notebookId, (byNotebook.get(notebookId) ?? 0) + 1)
  return byNotebook
})

const sharedCounts = computed(() => {
  const byShare = new Map<string, number>()
  for (const note of vault.notes) {
    const id = vault.shareOf(note)?.id
    if (id) byShare.set(id, (byShare.get(id) ?? 0) + 1)
  }
  return byShare
})

/** Les carnets à plat, chacun suivi des siens, avec leur profondeur. */
const tree = computed(() => {
  const rows: { book: Notebook; depth: number }[] = []
  const walk = (parentId: string | null, depth: number) => {
    for (const book of vault.notebooks) {
      // Un carnet dont le parent a disparu ailleurs reste visible, au premier niveau.
      const parent = vault.notebook(book.parentId) ? book.parentId : null
      if (parent !== parentId) continue
      rows.push({ book, depth })
      walk(book.id, depth + 1)
    }
  }
  walk(null, 0)
  return rows
})

async function addNotebook() {
  const name = await askText({ title: 'Nouveau carnet', label: 'Nom', action: 'Créer' })
  if (name) await router.push(`/carnet/${vault.addNotebook(name).id}`)
}
</script>

<template>
  <nav class="side" aria-label="Navigation">
    <div class="scroll">
      <RouterLink to="/notes" class="row" :class="{ on: route.name === 'all' }">
        <FileText :size="18" /> <span>Toutes les notes</span> <i>{{ vault.notes.length }}</i>
      </RouterLink>
      <RouterLink to="/favoris" class="row" :class="{ on: route.name === 'favorites' }">
        <Star :size="18" /> <span>Favoris</span>
      </RouterLink>
      <RouterLink to="/corbeille" class="row" :class="{ on: route.name === 'trash' }">
        <Trash2 :size="18" /> <span>Corbeille</span>
        <i v-if="vault.trash.length">{{ vault.trash.length }}</i>
      </RouterLink>

      <template v-if="vault.shares.length">
        <div class="heading"><h2>Partages</h2></div>
        <RouterLink
          v-for="share in vault.shares"
          :key="share.id"
          :to="`/partage/${share.id}`"
          class="row"
          :class="{ on: route.params.id === share.id }"
        >
          <Users :size="18" /> <span>{{ share.name }}</span>
          <i>{{ sharedCounts.get(share.id) }}</i>
        </RouterLink>
      </template>

      <div class="heading">
        <h2>Carnets</h2>
        <button class="icon-button" aria-label="Nouveau carnet" @click="addNotebook">
          <FolderPlus :size="18" />
        </button>
      </div>
      <p v-if="!tree.length" class="hint empty">Range tes notes par sujet.</p>
      <RouterLink
        v-for="{ book, depth } in tree"
        :key="book.id"
        :to="`/carnet/${book.id}`"
        class="row"
        :class="{ on: route.params.id === book.id }"
        :style="{ paddingLeft: `${10 + depth * 18}px` }"
      >
        <NotebookIcon :size="18" /> <span>{{ book.name }}</span> <i>{{ counts.get(book.id) }}</i>
      </RouterLink>

      <template v-if="vault.tags.length">
        <div class="heading"><h2>Tags</h2></div>
        <RouterLink
          v-for="[tag, count] in vault.tags"
          :key="tag"
          :to="`/tag/${encodeURIComponent(tag)}`"
          class="row"
          :class="{ on: route.params.tag === tag }"
        >
          <Hash :size="18" /> <span>{{ tag }}</span> <i>{{ count }}</i>
        </RouterLink>
      </template>
    </div>

    <footer>
      <PlaceBadge />
      <div class="tools">
        <RouterLink to="/reglages" class="row"><Settings :size="18" /> Réglages</RouterLink>
        <button v-if="vault.encrypted" class="row" @click="vault.lock()">
          <Lock :size="18" /> Verrouiller
        </button>
      </div>
    </footer>
  </nav>
</template>

<style scoped>
.side {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
}
.scroll {
  flex: 1;
  overflow-y: auto;
  padding: 12px 10px;
}
.row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 6px 10px;
  border-radius: 8px;
  text-decoration: none;
}
.row svg {
  color: var(--muted);
}
.row span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row i {
  font-style: normal;
  font-size: 0.85rem;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.row.on {
  background: var(--accent-soft);
  font-weight: 600;
}
.row.on svg {
  color: var(--accent);
}
@media (hover: hover) {
  .row:not(.on):hover {
    background: var(--sunken);
  }
}
.heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 40px;
  margin-top: 14px;
  padding-left: 10px;
}
.heading h2 {
  font-size: 0.9rem;
  color: var(--muted);
}
.empty {
  padding: 0 10px;
}
footer {
  padding: 8px 10px calc(8px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--line);
}
.tools {
  display: flex;
  font-size: 0.9rem;
}
</style>
