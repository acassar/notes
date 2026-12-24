import type { Extensions } from '@tiptap/core'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { Placeholder } from '@tiptap/extensions'
import { Markdown } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import type { Picture } from '@/model/items'
import { createPictureExtension } from './picture'

/** Une seule liste pour l'éditeur, l'import et l'export : les trois parlent des mêmes documents. */
export const createExtensions = (findPicture: (id: string) => Picture | undefined): Extensions => [
  StarterKit.configure({
    heading: { levels: [1, 2, 3] },
    link: { openOnClick: false, defaultProtocol: 'https' },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  Placeholder.configure({ placeholder: 'Écris ici…' }),
  Markdown,
  createPictureExtension(findPicture),
]
