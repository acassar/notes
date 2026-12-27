import { onBeforeUnmount, onMounted } from 'vue'
import { usePreferencesStore } from '@/stores/preferences'
import { useVaultStore } from '@/stores/vault'

/** Verrouille après un temps sans activité, y compris quand l'app était en arrière-plan. */
export function useAutoLock() {
  const vault = useVaultStore()
  const { values } = usePreferencesStore()
  let lastActivity = Date.now()
  let timer: ReturnType<typeof setInterval>

  function check() {
    if (vault.status !== 'open' || !vault.encrypted || vault.remembered || !values.lockAfter) return
    if (Date.now() - lastActivity > values.lockAfter * 60_000) void vault.lock()
  }
  // Les minuteries dorment en arrière-plan : on vérifie avant de compter le retour comme activité.
  const active = () => {
    check()
    lastActivity = Date.now()
  }
  const events = ['pointerdown', 'keydown', 'visibilitychange'] as const

  onMounted(() => {
    for (const event of events) document.addEventListener(event, active)
    timer = setInterval(check, 20_000)
  })
  onBeforeUnmount(() => {
    for (const event of events) document.removeEventListener(event, active)
    clearInterval(timer)
  })
}
