<script setup lang="ts">
import { onMounted } from 'vue'
import DialogHost from '@/components/DialogHost.vue'
import ToastHost from '@/components/ToastHost.vue'
import { useAutoLock } from '@/composables/useAutoLock'
import { dismissDialog } from '@/composables/useDialogs'
import { usePlaceColor } from '@/composables/usePlace'
import { usePreferencesStore } from '@/stores/preferences'
import { useSharesStore } from '@/stores/shares'
import { useVaultStore } from '@/stores/vault'
import UnlockView from '@/views/UnlockView.vue'
import WelcomeView from '@/views/WelcomeView.vue'

const vault = useVaultStore()
usePreferencesStore()
useSharesStore()
usePlaceColor()
useAutoLock()
vault.beforeLock.add(dismissDialog)

// Le chiffrement du navigateur n'existe qu'en HTTPS (ou sur localhost).
const secure = window.isSecureContext

onMounted(() => {
  if (secure) void vault.init()
})
</script>

<template>
  <main v-if="!secure" class="blocked">
    <h1>Notes a besoin de HTTPS</h1>
    <p>Le navigateur n'autorise le chiffrement que sur une adresse en https:// ou sur localhost.</p>
  </main>
  <main v-else-if="vault.status === 'elsewhere'" class="blocked">
    <h1>Notes est ouvert dans un autre onglet</h1>
    <p>Un seul onglet à la fois, pour que deux copies ne s'écrasent pas.</p>
    <button class="button primary" @click="vault.useHere()">Continuer ici</button>
  </main>
  <WelcomeView v-else-if="vault.status === 'none'" />
  <UnlockView v-else-if="vault.status === 'locked'" />
  <RouterView v-else-if="vault.status === 'open'" />
  <DialogHost />
  <ToastHost />
</template>

<style scoped>
.blocked {
  min-height: 100%;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 16px;
  padding: 24px;
  text-align: center;
}
</style>
