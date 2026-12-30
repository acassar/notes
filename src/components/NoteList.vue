<script setup lang="ts">
import { CloudOff, Pin, Star, Users } from '@lucide/vue'
import { useRoute } from 'vue-router'
import type { Note } from '@/model/items'
import { plainText } from '@/model/text'
import { useSharesStore } from '@/stores/shares'
import { useSyncStore } from '@/stores/sync'
import { useVaultStore } from '@/stores/vault'
import { shortDate } from '@/utils/format'

defineProps<{ notes: Note[]; openId?: string }>()
const route = useRoute()
const sync = useSyncStore()
const shares = useSharesStore()
const vault = useVaultStore()

/** Juste après une frappe, l'envoi va partir : on ne signale que ce qui est bloqué. */
const isStuck = (note: Note) =>
  !['off', 'ok', 'syncing'].includes(sync.status) && sync.isUnsent(note.id)

const preview = (note: Note) => plainText(note.doc).slice(0, 160).replaceAll('\n', ' ')
</script>

<template>
  <ul>
    <li v-for="note in notes" :key="note.id">
      <RouterLink
        :to="{ path: route.path, query: { note: note.id } }"
        :replace="!!openId"
        :class="{ on: note.id === openId }"
        :aria-current="note.id === openId || undefined"
      >
        <span class="title">
          <strong>{{ note.title || 'Sans titre' }}</strong>
          <Pin v-if="note.pinned" :size="14" aria-label="Épinglée" />
          <Star v-if="note.favorite" :size="14" aria-label="Favorite" />
          <CloudOff
            v-if="isStuck(note)"
            class="stuck"
            :size="14"
            aria-label="Pas encore synchronisée"
          />
        </span>
        <span class="preview">{{ preview(note) || 'Note vide' }}</span>
        <span class="meta">
          <span v-if="vault.shareOf(note)" class="shared">
            <Users :size="12" aria-label="Partagée dans" /> {{ vault.shareOf(note)!.name }}
            <CloudOff
              v-if="shares.isStuck(note)"
              :size="12"
              aria-label="Partage en attente du serveur"
            />
          </span>
          {{ shortDate(note.updatedAt) }}
          <template v-for="tag in note.tags" :key="tag"> #{{ tag }}</template>
        </span>
      </RouterLink>
    </li>
  </ul>
</template>

<style scoped>
ul {
  list-style: none;
  margin: 0;
  padding: 0 10px 96px;
}
li {
  content-visibility: auto;
  contain-intrinsic-size: auto 98px;
}
li + li {
  border-top: 1px solid var(--line);
}
a {
  display: grid;
  gap: 2px;
  padding: 12px 10px;
  text-decoration: none;
  border-radius: 8px;
}
a.on {
  background: var(--accent-soft);
}
.title {
  display: flex;
  align-items: center;
  gap: 6px;
}
.title strong {
  flex: 0 1 auto;
  min-width: 0;
  font-weight: 620;
}
.title strong,
.meta {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.title svg {
  color: var(--seal);
}
.title .stuck {
  color: var(--muted);
}
.shared {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 60%;
  margin-right: 4px;
  padding: 1px 8px;
  overflow: hidden;
  border-radius: 99px;
  background: var(--accent-soft);
  color: var(--accent);
  vertical-align: middle;
}
a.on .shared {
  background: var(--surface);
}
.preview {
  color: var(--muted);
  font-size: 0.93rem;
  line-height: 1.4;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.meta {
  color: var(--muted);
  font-size: 0.82rem;
}
</style>
