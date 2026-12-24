<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { CircleAlert, CloudOff, FolderSync, HardDrive, RefreshCw } from '@lucide/vue'
import { useSyncStore, type SyncStatus } from '@/stores/sync'
import { shortDate } from '@/utils/format'

const sync = useSyncStore()
const router = useRouter()

const LABELS: Record<SyncStatus, string> = {
  off: 'Sur cet appareil seulement',
  syncing: 'Synchro en cours…',
  ok: 'Synchronisé',
  waiting: 'En attente',
  permission: 'Reconnecter le fichier',
  damaged: 'Coffre distant abîmé',
  error: 'Synchro en panne',
}
const ICONS = {
  off: HardDrive,
  syncing: RefreshCw,
  ok: FolderSync,
  waiting: CloudOff,
  permission: CircleAlert,
  damaged: CircleAlert,
  error: CircleAlert,
}
const label = computed(() =>
  sync.status === 'ok' && sync.lastSync
    ? `Synchronisé à ${shortDate(sync.lastSync)}`
    : LABELS[sync.status],
)

function act() {
  if (sync.status === 'permission') void sync.reconnect()
  else if (sync.status === 'ok' || sync.status === 'waiting') void sync.run({ full: true })
  else void router.push('/reglages')
}
</script>

<template>
  <button class="badge" :class="sync.status" :title="sync.message || undefined" @click="act">
    <component :is="ICONS[sync.status]" :size="17" />
    <span>{{ label }}</span>
  </button>
</template>

<style scoped>
.badge {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 6px 10px;
  border-radius: 8px;
  color: var(--muted);
  font-size: 0.9rem;
  text-align: left;
}
.permission,
.damaged,
.error {
  background: var(--seal-soft);
  color: var(--seal);
  font-weight: 600;
}
.syncing svg {
  animation: turn 1s linear infinite;
}
@keyframes turn {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .syncing svg {
    animation: none;
  }
}
</style>
