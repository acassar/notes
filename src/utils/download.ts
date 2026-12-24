import type { Bytes } from '@/crypto/bytes'

export function download(name: string, content: Bytes | string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = Object.assign(document.createElement('a'), { href: url, download: name })
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export const today = () => new Date().toLocaleDateString('sv')

/** Nom de fichier accepté partout, Windows compris. */
export const safeName = (title: string) =>
  title
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
    .slice(0, 80) || 'Sans titre'
