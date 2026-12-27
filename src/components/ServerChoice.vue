<script setup lang="ts">
import { onMounted, ref } from 'vue'
import ServerForm from '@/components/ServerForm.vue'
import { findHomeServer, newSettings, type HomeServer } from '@/sync/homeServer'
import type { ServerSettings } from '@/sync/serverProvider'

const { encrypted } = defineProps<{ action: string; busy?: boolean; encrypted: boolean }>()
/** `create` : un nouveau coffre sur le serveur proposé. `submit` : une adresse et un jeton connus. */
const emit = defineEmits<{
  submit: [settings: ServerSettings]
  create: [settings: ServerSettings]
}>()

const searching = ref(true)
const home = ref<HomeServer | null>(null)
const host = location.host

onMounted(async () => {
  home.value = await findHomeServer()
  searching.value = false
})
</script>

<template>
  <p v-if="searching" class="hint" role="status">Recherche d'un serveur…</p>
  <div v-else class="servers">
    <template v-if="home?.open && !home.full && encrypted">
      <p>
        <strong>{{ host }}</strong> peut garder tes notes. Elles y arrivent chiffrées : la personne
        qui tient ce serveur ne peut pas les lire.
      </p>
      <button class="button primary" :disabled="busy" @click="emit('create', newSettings(home))">
        Créer mon coffre ici
      </button>
      <details>
        <summary>J'ai déjà un lien, ou mon propre serveur</summary>
        <ServerForm :action :busy @submit="emit('submit', $event)" />
      </details>
    </template>
    <template v-else>
      <p v-if="home && !home.open">
        Il y a un serveur ici, sur <strong>{{ host }}</strong>. Pour t'y connecter, demande le lien
        à la personne qui le tient.
      </p>
      <p v-else-if="home?.full && encrypted">
        Le serveur de <strong>{{ host }}</strong> n'a plus de place pour un nouveau coffre. Si tu en
        as déjà un, ou si tu as ton propre serveur, colle ton lien.
      </p>
      <ServerForm
        :action
        :busy
        :address="home && !home.open ? home.url : ''"
        @submit="emit('submit', $event)"
      />
    </template>
  </div>
</template>

<style scoped>
.servers {
  display: grid;
  gap: 16px;
  width: 100%;
}
summary {
  padding: 8px 0;
  cursor: pointer;
  font-weight: 550;
}
details[open] summary {
  margin-bottom: 12px;
}
</style>
