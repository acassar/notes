import { shallowRef } from 'vue'

export interface DialogRequest {
  title: string
  message?: string
  /** Ce qu'il faut savoir avant de répondre, un point par risque. */
  warnings?: string[]
  action: string
  danger?: boolean
  /** Présent : la boîte demande un texte. */
  field?: { label: string; initial: string; type?: 'text' | 'password' }
  resolve: (answer: string | null) => void
}

export const currentDialog = shallowRef<DialogRequest | null>(null)

const show = (request: Omit<DialogRequest, 'resolve'>) =>
  new Promise<string | null>((resolve) => {
    currentDialog.value?.resolve(null)
    currentDialog.value = { ...request, resolve }
  })

/** Comme si on avait annulé : une question sur les notes ne doit pas rester une fois verrouillé. */
export function dismissDialog() {
  currentDialog.value?.resolve(null)
  currentDialog.value = null
}

/** Rend le texte saisi, ou null si on annule. */
export const askText = (options: {
  title: string
  label: string
  action: string
  message?: string
  warnings?: string[]
  initial?: string
  type?: 'text' | 'password'
}) =>
  show({
    title: options.title,
    message: options.message,
    warnings: options.warnings,
    action: options.action,
    field: { label: options.label, initial: options.initial ?? '', type: options.type },
  })

export const confirmAction = async (options: {
  title: string
  message?: string
  warnings?: string[]
  action: string
  danger?: boolean
}) => (await show(options)) !== null
