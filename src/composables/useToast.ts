import { ref } from 'vue'

interface Toast {
  text: string
  undo?: () => void
}

export const toast = ref<Toast | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined

export function showToast(text: string, undo?: () => void) {
  clearTimeout(timer)
  toast.value = { text, undo }
  timer = setTimeout(() => (toast.value = null), 6000)
}
