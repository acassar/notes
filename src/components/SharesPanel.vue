<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import { renderSVG } from 'uqr'
import ServerForm from './ServerForm.vue'
import { askText, confirmAction } from '@/composables/useDialogs'
import { showToast } from '@/composables/useToast'
import type { Share } from '@/model/items'
import { useSharesStore } from '@/stores/shares'
import { explainSyncError, useSyncStore } from '@/stores/sync'
import { useVaultStore } from '@/stores/vault'
import { JOIN_PATH, looksLikeInvitation } from '@/sync/invitation'
import type { ServerSettings } from '@/sync/serverProvider'
import { fullDate, plural } from '@/utils/format'

const vault = useVaultStore()
const sync = useSyncStore()
const shares = useSharesStore()
const router = useRouter()

const busy = ref(false)
const problem = ref('')
const choosingServer = ref(false)
const invitation = ref<{ id: string; link: string } | null>(null)
const picture = computed(
  () =>
    invitation.value &&
    `data:image/svg+xml,${encodeURIComponent(renderSVG(invitation.value.link, { border: 2 }))}`,
)

async function attempt(work: () => Promise<void>) {
  busy.value = true
  problem.value = ''
  try {
    await work()
  } catch (error) {
    problem.value = explainSyncError(error).message
  } finally {
    busy.value = false
  }
}

const stateOf = ({ id }: Share) => {
  const state = shares.states.get(id)
  if (!state || state.status === 'off' || state.status === 'syncing') return 'Synchro en cours…'
  if (state.status === 'ok') return `À jour le ${fullDate(state.lastSync!)}.`
  const waiting = state.status === 'waiting' ? ' Tout est gardé ici en attendant.' : ''
  return state.message + waiting
}
const countOf = ({ id }: Share) =>
  plural(vault.notes.filter((note) => vault.shareOf(note)?.id === id).length, 'note')

async function create(server: ServerSettings) {
  const name = await askText({
    title: 'Nouveau partage',
    message:
      'Il commence vide : tu y mettras les notes de ton choix. Le serveur ne peut ni les lire, ni connaître son nom.',
    label: 'Nom',
    action: 'Créer',
  })
  if (!name) return
  await attempt(async () => {
    if (!(await shares.create(name, server))) return
    choosingServer.value = false
    showToast('Partage créé. Il reste à inviter quelqu’un.')
  })
}

function start() {
  const server = sync.personalServer()
  if (server) void create(server)
  else choosingServer.value = true
}

const invite = (id: string) =>
  attempt(async () => {
    invitation.value = null
    invitation.value = { id, link: await shares.invite(id) }
  })

async function copy() {
  await navigator.clipboard.writeText(invitation.value!.link)
  showToast('Invitation copiée.')
}

async function join() {
  const link = await askText({
    title: 'Rejoindre un partage',
    message: "Colle le lien d'invitation que tu as reçu.",
    label: "Lien d'invitation",
    action: 'Continuer',
  })
  if (!link) return
  if (looksLikeInvitation(link)) await router.push(`${JOIN_PATH}#${link.split('#')[1]}`)
  else problem.value = "Ce n'est pas un lien d'invitation."
}

async function leave({ id, name }: Share) {
  busy.value = true
  const sent = await shares.flush(id)
  busy.value = false
  // Verrouillé pendant l'attente : la question montrerait le nom du partage par-dessus.
  if (vault.status !== 'open' || !vault.share(id)) return
  const sure = await confirmAction({
    title: `Quitter « ${name} » ?`,
    message:
      'Ses notes restent dans ton coffre, mais ne suivront plus les changements des autres. Pour revenir, il faudra une nouvelle invitation d’une personne qui y est encore.',
    warnings: [
      'Si personne d’autre n’y est, ce partage ne pourra plus être rouvert.',
      ...(sent ? [] : ["Tes derniers changements n'ont pas pu être envoyés aux autres."]),
    ],
    action: 'Quitter',
    danger: true,
  })
  if (!sure) return
  if (invitation.value?.id === id) invitation.value = null
  vault.removeShare(id)
  showToast('Tu as quitté ce partage.')
}

async function repair(id: string) {
  const sure = await confirmAction({
    title: 'Réécrire le partage ?',
    message:
      'Il sera remplacé par les notes partagées de cet appareil. Les autres y remettront ensuite les leurs.',
    action: 'Réécrire',
  })
  if (sure) await shares.run(id, { repair: true })
}
</script>

<template>
  <h2>Partages</h2>
  <p v-if="!vault.encrypted" class="hint">
    Pour partager des notes avec quelqu'un, il faut d'abord chiffrer les tiennes, plus bas : la clé
    du partage serait sinon lisible.
  </p>
  <template v-else>
    <p class="hint">
      Un coffre à plusieurs, à côté du tien. Chacun y met les notes de son choix, depuis le menu de
      la note, et les retrouve parmi les siennes avec une étiquette.
    </p>
    <p v-if="problem" class="problem" role="alert">{{ problem }}</p>
    <div v-for="share in vault.shares" :key="share.id" class="share">
      <h3>{{ share.name }}</h3>
      <p class="hint">{{ countOf(share) }}. {{ stateOf(share) }}</p>
      <div class="actions">
        <button class="button" :disabled="busy" @click="invite(share.id)">Inviter</button>
        <button
          v-if="shares.states.get(share.id)?.status === 'damaged'"
          class="button"
          @click="repair(share.id)"
        >
          Réécrire depuis cet appareil
        </button>
        <button
          v-else-if="['waiting', 'error'].includes(shares.states.get(share.id)?.status ?? '')"
          class="button"
          @click="shares.run(share.id, { full: true })"
        >
          Réessayer
        </button>
        <button class="button danger" :disabled="busy" @click="leave(share)">Quitter</button>
      </div>
      <div v-if="invitation?.id === share.id" class="invitation">
        <p>
          Envoie ce lien à <strong>une seule personne</strong>, ou montre-lui le code. Il sert une
          fois, dans les 24 heures. Elle doit pouvoir joindre le serveur.
        </p>
        <input readonly :value="invitation.link" aria-label="Lien d'invitation" />
        <button class="button primary" @click="copy">Copier le lien</button>
        <img :src="picture!" alt="Code QR de l'invitation" width="240" height="240" />
        <p class="hint">
          Qui l'accepte pourra lire, modifier et retirer toutes les notes de ce partage, et inviter
          d'autres personnes. Tes autres notes lui restent invisibles.
        </p>
      </div>
    </div>
    <div class="actions">
      <button class="button" :disabled="busy" @click="start">Créer un partage</button>
      <button class="button" :disabled="busy" @click="join">Rejoindre un partage</button>
    </div>
    <div v-if="choosingServer" class="share">
      <p class="hint">
        Un partage a besoin d'un serveur, que tout le monde peut joindre. Tes notes personnelles
        peuvent rester où elles sont.
      </p>
      <ServerForm action="Utiliser ce serveur" :busy @submit="create" />
    </div>
  </template>
</template>

<style scoped>
.share {
  display: grid;
  gap: 12px;
  width: 100%;
  padding: 18px;
  border-radius: 14px;
  background: var(--surface);
  border: 1px solid var(--line);
}
h2 {
  font-size: 1.12rem;
}
h3 {
  font-size: 1rem;
  overflow-wrap: anywhere;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.invitation {
  display: grid;
  gap: 12px;
  justify-items: start;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}
.invitation input {
  width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--sunken);
}
.invitation img {
  max-width: 100%;
  border-radius: 8px;
}
</style>
