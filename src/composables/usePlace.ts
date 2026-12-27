import { computed, watchEffect, type Component } from 'vue'
import { HardDrive, LockKeyholeOpen, Server, Smartphone } from '@lucide/vue'
import { useSyncStore } from '@/stores/sync'
import { useVaultStore } from '@/stores/vault'

export type Place = 'device' | 'file' | 'server' | 'plain'

/** Une couleur (voir base.css), une icône et un nom par façon de ranger ses notes. */
export const PLACES: Record<Place, { icon: Component; label: string; explain: string }> = {
  device: {
    icon: Smartphone,
    label: 'Sur cet appareil',
    explain: "Chiffrées, et rien ne sort d'ici.",
  },
  file: {
    icon: HardDrive,
    label: 'Dans un fichier chiffré',
    explain: 'Sur un disque de ton réseau ou une clé USB, partagé entre tes appareils.',
  },
  server: {
    icon: Server,
    label: 'Sur un serveur',
    explain:
      'Le tien, ou celui d’un proche. Il reçoit les notes chiffrées et ne peut pas les lire.',
  },
  plain: {
    icon: LockKeyholeOpen,
    label: 'Sans chiffrement',
    explain: "Pas de phrase à retenir, mais n'importe qui peut lire les notes.",
  },
}

/** Où sont les notes du coffre ouvert. L'absence de chiffrement passe avant tout le reste. */
export function usePlace() {
  const vault = useVaultStore()
  const sync = useSyncStore()
  const place = computed<Place>(() => (vault.encrypted ? (sync.kind ?? 'device') : 'plain'))
  const label = computed(() => {
    const where = { file: 'dans un fichier', server: 'sur un serveur' }
    if (place.value !== 'plain') return PLACES[place.value].label
    return sync.kind ? `Non chiffré, ${where[sync.kind]}` : 'Non chiffré, sur cet appareil'
  })
  return { place, label }
}

/** Donne à toute la page la couleur de l'endroit où sont les notes. */
export function usePlaceColor() {
  const vault = useVaultStore()
  const { place } = usePlace()
  watchEffect(() => {
    const { dataset } = document.documentElement
    if (vault.status === 'open') dataset.place = place.value
    else delete dataset.place
  })
}
