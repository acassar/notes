import type { JSONContent } from '@tiptap/core'

/** Compteur de modifications par appareil : dit laquelle de deux versions descend de l'autre. */
export type Versions = Record<string, number>

interface ItemBase {
  id: string
  versions: Versions
  updatedAt: number
}

export interface Note extends ItemBase {
  type: 'note'
  title: string
  doc: JSONContent
  notebookId: string | null
  tags: string[]
  pinned: boolean
  favorite: boolean
  createdAt: number
  trashedAt: number | null
}

export interface Notebook extends ItemBase {
  type: 'notebook'
  name: string
  parentId: string | null
}

/** Image jointe : rangée à part pour ne pas alourdir la note qui l'affiche. */
export interface Picture extends ItemBase {
  type: 'picture'
  mime: string
  base64: string
}

/** Trace d'une suppression définitive, pour qu'elle se propage aux autres appareils. */
export interface Deleted extends ItemBase {
  type: 'deleted'
}

export type Item = Note | Notebook | Picture | Deleted

export const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] }
