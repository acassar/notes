<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { CircleAlert } from '@lucide/vue'
import { PLACES, usePlace } from '@/composables/usePlace'
import { useSyncStore, type SyncStatus } from '@/stores/sync'
import { shortDate } from '@/utils/format'

const sync = useSyncStore()
const router = useRouter()
const { place, label } = usePlace()

const DETAILS: Record<SyncStatus, string> = {
  off: 'Pas de synchro',
  syncing: 'Synchro en cours…',
  ok: 'Synchronisé',
  waiting: 'En attente',
  permission: "Toucher pour redonner l'accès",
  damaged: 'Copie distante abîmée',
  exposes: 'Accord à donner',
  error: 'Synchro en panne',
}
const detail = computed(() =>
  sync.status === 'ok' && sync.lastSync
    ? `Synchronisé à ${shortDate(sync.lastSync)}`
    : DETAILS[sync.status],
)
const needsHelp = computed(() =>
  ['permission', 'damaged', 'exposes', 'error'].includes(sync.status),
)

function act() {
  if (sync.status === 'permission') void sync.reconnect()
  else if (sync.status === 'ok' || sync.status === 'waiting') void sync.run({ full: true })
  else void router.push('/reglages')
}
</script>

<template>
  <button
    class="badge"
    :class="[sync.status, { alert: needsHelp }]"
    :title="sync.message || sync.place || undefined"
    @click="act"
  >
    <component :is="needsHelp ? CircleAlert : PLACES[place].icon" :size="18" />
    <span class="text">
      <strong>{{ label }}</strong>
      <span class="detail">{{ detail }}</span>
    </span>
  </button>
</template>

<style scoped>
.badge {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 6px 12px;
  border-radius: 8px;
  background: var(--place-soft);
  color: var(--place);
  font-size: 0.88rem;
  line-height: 1.3;
  text-align: left;
}
.text {
  display: flex;
  flex-wrap: wrap;
  column-gap: 8px;
  min-width: 0;
}
strong {
  font-weight: 620;
}
.detail {
  color: var(--ink);
}
.alert .detail {
  font-weight: 620;
  text-decoration: underline;
  text-underline-offset: 3px;
}
</style>
