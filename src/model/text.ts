import type { JSONContent } from '@tiptap/core'
import type { Note } from './items'

const BLOCKS = new Set([
  'paragraph',
  'heading',
  'codeBlock',
  'listItem',
  'taskItem',
  'tableRow',
  'blockquote',
])

function collect(node: JSONContent): string {
  if (node.type === 'text') return node.text ?? ''
  if (node.type === 'hardBreak') return '\n'
  const inner = (node.content ?? []).map(collect).join('')
  if (node.type === 'tableCell' || node.type === 'tableHeader') return `${inner.trim()} `
  return BLOCKS.has(node.type ?? '') ? `${inner}\n` : inner
}

const plainCache = new WeakMap<JSONContent, string>()

export function plainText(doc: JSONContent): string {
  let text = plainCache.get(doc)
  if (text === undefined) {
    text = collect(doc)
      .replace(/\n{2,}/g, '\n')
      .trim()
    plainCache.set(doc, text)
  }
  return text
}

/** Minuscules et sans accents : « Été » se trouve en tapant « ete ». */
export const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const foldedCache = new WeakMap<Note, string>()

/** Vrai si la note contient tous les mots cherchés, dans le titre, le texte ou les tags. */
export function matches(note: Note, words: string[]): boolean {
  let folded = foldedCache.get(note)
  if (folded === undefined) {
    folded = fold(`${note.title}\n${note.tags.join(' ')}\n${plainText(note.doc)}`)
    foldedCache.set(note, folded)
  }
  return words.every((word) => folded.includes(word))
}

export function pictureIds(doc: JSONContent): string[] {
  const own = doc.type === 'picture' && doc.attrs?.id ? [String(doc.attrs.id)] : []
  return [...own, ...(doc.content ?? []).flatMap(pictureIds)]
}
