import { getSchema, type JSONContent } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { fromBase64 } from '@/crypto/bytes'
import type { Note, Notebook, Picture } from '@/model/items'
import { pictureIds } from '@/model/text'
import { safeName } from '@/utils/download'
import { createExtensions } from './extensions'
import { extensionOf } from './picture'

type FindPicture = (id: string) => Picture | undefined

export function noteToMarkdown(note: Note, findPicture: FindPicture): string {
  const manager = new MarkdownManager({ extensions: createExtensions(findPicture) })
  const title = note.title ? `# ${note.title}\n\n` : ''
  return `${title}${manager.serialize(note.doc).trim()}\n`
}

/** Les images d'un fichier Markdown restent dehors : on garde leur adresse en texte. */
function withoutImages(node: JSONContent): JSONContent {
  if (node.type === 'image')
    return { type: 'text', text: `[image : ${node.attrs?.alt || node.attrs?.src || '?'}]` }
  return node.content ? { ...node, content: node.content.map(withoutImages) } : node
}

export function markdownToNote(
  fileName: string,
  markdown: string,
): { title: string; doc: JSONContent } {
  const extensions = createExtensions(() => undefined)
  const heading = /^\s*# +(.+?)\s*(?:\n|$)/.exec(markdown)
  const title = heading?.[1] ?? fileName.replace(/\.(md|markdown|txt)$/i, '')
  const body = heading ? markdown.slice(heading[0].length) : markdown
  try {
    const doc = withoutImages(new MarkdownManager({ extensions }).parse(body))
    // Un document que l'éditeur refuserait s'afficherait vide : on le vérifie maintenant.
    const node = getSchema(extensions).nodeFromJSON(doc)
    node.check()
    return { title, doc: node.toJSON() as JSONContent }
  } catch {
    const lines = body.split('\n').map((line) => ({
      type: 'paragraph',
      ...(line && { content: [{ type: 'text', text: line }] }),
    }))
    return { title, doc: { type: 'doc', content: lines } }
  }
}

/** Toutes les notes en Markdown, rangées dans des dossiers comme dans leurs carnets. */
export function notesToZip(
  notes: Note[],
  findNotebook: (id: string | null) => Notebook | undefined,
  findPicture: FindPicture,
) {
  const files: Zippable = {}
  for (const note of notes) {
    const folders: string[] = []
    const visited = new Set<string>()
    for (
      let book = findNotebook(note.notebookId);
      book && !visited.has(book.id);
      book = findNotebook(book.parentId)
    ) {
      visited.add(book.id)
      folders.unshift(`${safeName(book.name)}/`)
    }
    const folder = folders.join('')
    const base = `${folder}${safeName(note.title)}`
    let path = `${base}.md`
    for (let n = 2; files[path]; n++) path = `${base} (${n}).md`
    files[path] = strToU8(noteToMarkdown(note, findPicture))
    for (const id of pictureIds(note.doc)) {
      const picture = findPicture(id)
      if (picture)
        files[`${folder}images/${id}.${extensionOf(picture.mime)}`] = fromBase64(picture.base64)
    }
  }
  return zipSync(files)
}
