import { reactive, watch } from 'vue'
import { defineStore } from 'pinia'

const STORAGE_KEY = 'preferences'

/** Réglages d'affichage de cet appareil. Rien de secret : ils restent en clair et locaux. */
export const usePreferencesStore = defineStore('preferences', () => {
  const values = reactive({
    theme: 'auto' as 'auto' | 'light' | 'dark',
    sort: 'updatedAt' as 'updatedAt' | 'createdAt' | 'title',
    /** Minutes d'inactivité avant verrouillage ; 0 : jamais. */
    lockAfter: 15,
  })
  try {
    Object.assign(values, JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}'))
  } catch {
    // Réglages illisibles : on garde ceux d'origine.
  }
  watch(
    values,
    () => {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(values))
      if (values.theme === 'auto') delete document.documentElement.dataset.theme
      else document.documentElement.dataset.theme = values.theme
    },
    { immediate: true },
  )
  return { values }
})
