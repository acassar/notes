import type { Bytes } from '@/crypto/bytes'

/** Repère opaque d'un état du coffre distant (ETag, ou date et taille du fichier). */
export type RemoteVersion = string

export type RemoteState =
  | { status: 'empty' }
  | { status: 'unchanged' }
  | { status: 'data'; bytes: Bytes; version: RemoteVersion }

/**
 * Un endroit où ranger le coffre. Pour ajouter un moyen de synchro, il suffit d'implémenter ces
 * deux méthodes : la fusion et le chiffrement se font avant, dans le moteur.
 */
export interface SyncProvider {
  /** Avec `known`, peut répondre « unchanged » sans relire le contenu. */
  read(known?: RemoteVersion): Promise<RemoteState>
  /**
   * Remplace le contenu, à condition que l'état distant soit encore `expected` (null : rien
   * encore). Sinon, lève RemoteChangedError et n'écrit rien.
   */
  write(bytes: Bytes, expected: RemoteVersion | null): Promise<RemoteVersion>
  /** Abandonne l'échange en cours et refuse les suivants, pour verrouiller sans attendre le réseau. */
  cancel?(): void
  /** Appelé dès que l'autre bout répond, même si l'échange dure encore. */
  onContact?: () => void
}

export class RemoteChangedError extends Error {}
/** Le navigateur redemande l'accord pour le fichier : il faut un geste de la personne. */
export class PermissionNeededError extends Error {}
/** La synchro a été abandonnée : le coffre se ferme, ou l'endroit a été débranché. */
export class CancelledError extends Error {}
/** Disque débranché, serveur éteint, pas de réseau : on réessaiera tout seul. */
export class UnreachableError extends Error {}
/** Le serveur répond, mais pas comme prévu : il y a quelque chose à corriger. */
export class ProviderError extends Error {}
