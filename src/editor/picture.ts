import { mergeAttributes, Node } from '@tiptap/core'
import { toBase64 } from '@/crypto/bytes'
import type { Picture } from '@/model/items'

const SHOWN_TYPES = /^image\/(webp|png|jpeg|gif)$/
const MAX_SIDE = 1600

export const extensionOf = (mime: string) => (mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1]!)

/**
 * Image du coffre, désignée par son identifiant. Une image distante collée depuis le web est
 * ignorée : l'afficher préviendrait son serveur à chaque ouverture de la note.
 */
export const createPictureExtension = (find: (id: string) => Picture | undefined) =>
  Node.create({
    name: 'picture',
    group: 'block',
    atom: true,
    draggable: true,
    addAttributes: () => ({
      id: { default: null, parseHTML: (element) => element.getAttribute('data-picture') },
    }),
    parseHTML: () => [{ tag: 'img[data-picture]' }],
    renderHTML: ({ HTMLAttributes, node }) => [
      'img',
      mergeAttributes(HTMLAttributes, { 'data-picture': node.attrs.id }),
    ],
    renderMarkdown: (node) => {
      const picture = find(String(node.attrs?.id))
      return picture ? `![](images/${picture.id}.${extensionOf(picture.mime)})` : ''
    },
    addNodeView:
      () =>
      ({ node }) => {
        const picture = find(node.attrs.id)
        if (!picture || !SHOWN_TYPES.test(picture.mime)) {
          const missing = document.createElement('p')
          missing.className = 'missing-picture'
          missing.textContent = 'Image introuvable'
          return { dom: missing }
        }
        const image = document.createElement('img')
        image.src = `data:${picture.mime};base64,${picture.base64}`
        image.alt = ''
        image.dataset.picture = picture.id
        return { dom: image }
      },
  })

/** Réduit la photo : le coffre entier voyage à chaque synchro, il doit rester léger. */
export async function shrinkPicture(file: Blob): Promise<{ mime: string; base64: string }> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/webp', 0.82),
  )
  if (!blob) throw new Error('Image illisible')
  return { mime: blob.type, base64: toBase64(new Uint8Array(await blob.arrayBuffer())) }
}
