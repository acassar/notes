<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Users } from '@lucide/vue'
import { showToast } from '@/composables/useToast'
import { useSharesStore } from '@/stores/shares'
import { explainSyncError } from '@/stores/sync'
import { useVaultStore } from '@/stores/vault'
import { JOIN_PATH, readInvitation } from '@/sync/invitation'

const vault = useVaultStore()
const shares = useSharesStore()
const route = useRoute()
const router = useRouter()

const link = computed(() => `${JOIN_PATH}${route.hash}`)
const invitation = computed(() => readInvitation(link.value))
const busy = ref(false)
const problem = ref('')

async function join() {
  busy.value = true
  problem.value = ''
  try {
    const id = await shares.join(link.value)
    if (!id) return
    showToast('Partage rejoint. Ses notes arrivent.')
    // Remplace l'adresse : l'invitation ne doit pas rester dans l'historique.
    await router.replace(`/partage/${id}`)
  } catch (error) {
    problem.value = explainSyncError(error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main>
    <Users :size="40" />
    <template v-if="!invitation">
      <h1>Invitation incomplète</h1>
      <p>Il manque la fin du lien. Recopie-le en entier, ou demandes-en un autre.</p>
    </template>
    <template v-else>
      <h1>Rejoindre « {{ invitation.name }} » ?</h1>
      <p>
        Ses notes apparaîtront parmi les tiennes, avec une étiquette. Les autres personnes ne
        verront que celles que tu choisiras d'y mettre.
      </p>
      <p v-if="!vault.encrypted" class="problem">
        Tes notes ne sont pas chiffrées, et la clé du partage serait lisible. Chiffre-les d'abord
        dans les réglages, puis rouvre ce lien.
      </p>
      <button v-else class="button primary" :disabled="busy" @click="join">
        {{ busy ? 'Connexion…' : 'Rejoindre' }}
      </button>
      <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
    </template>
    <RouterLink to="/notes" replace class="button">Pas maintenant</RouterLink>
  </main>
</template>

<style scoped>
main {
  display: grid;
  gap: 18px;
  max-width: 460px;
  margin: 0 auto;
  padding: 48px 20px;
}
main > svg {
  color: var(--accent);
}
h1 {
  font-size: 1.6rem;
  overflow-wrap: anywhere;
}
a {
  text-decoration: none;
}
</style>
