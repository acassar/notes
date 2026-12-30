import type { JSONContent } from '@tiptap/core'
import type { EncryptedHeader } from '@/crypto/vault'

/** Compteur de modifications par appareil : dit laquelle de deux versions descend de l'autre. */
export type Versions = Record<string, number>

interface ItemBase {
  id: string
  versions: Versions
  updatedAt: number
}

/** Le lien d'une note avec un partage. Il n'existe que dans les coffres personnels. */
export interface NoteShare {
  /** Identifiant du partage, le même que celui de l'élément `Share`. */
  id: string
  /** Compte à part les modifications du titre et du texte, seules vues par les autres personnes. */
  versions: Versions
  updatedAt: number
  /** Le partage de cette note a pris fin : chacun garde la sienne, et elles ne se suivent plus. */
  stopped?: true
  /** La personne a quitté le partage : sa note est à part, sans rien changer pour les autres. */
  left?: true
  /** Combien de fois elle est revenue dans le partage : dit si un retour a eu lieu après un départ. */
  returns?: number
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
  share?: NoteShare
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
  /** Fin de partage peut-être pas encore envoyée : elle doit partir même sans la note. */
  share?: NoteShare
}

/** De quoi ouvrir un coffre partagé, retrouvé ainsi par tous les appareils de la personne. */
export interface Share extends ItemBase {
  type: 'share'
  name: string
  url: string
  token: string
  /** La clé de secours du coffre partagé : elle l'ouvre sans phrase à retenir. */
  secret: string
  header: EncryptedHeader
}

export type Item = Note | Notebook | Picture | Deleted | Share

export const EMPTY_DOC: JSONContent = { type: 'doc', content: [{ type: 'paragraph' }] }
