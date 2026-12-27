/** Freins contre les abus, par adresse. En mémoire : un redémarrage les remet à zéro. */
import type { IncomingMessage } from 'node:http'

const DAY = 24 * 60 * 60_000
const NEW_VAULTS_PER_DAY = 10
/** Chaque envoi tient en mémoire le temps d'arriver. */
const REQUESTS_AT_ONCE = 3

/** Mémoire que toutes les demandes ensemble peuvent occuper, à raison d'un coffre plein chacune. */
const MEMORY = 256 * 1024 * 1024
/** Une connexion qui ne transmet plus rien rend sa place. */
export const IDLE_TIMEOUT = 60_000
/** Un peu plus que ce que l'app s'accorde : une minute, et un transfert à 1 Mbit/s. */
export const timeFor = (bytes: number) => 90_000 + (1.5 * bytes) / 125

/** En IPv6, un abonné reçoit tout un bloc /64 : c'est lui qu'il faut compter, pas l'adresse. */
export function networkOf(address: string) {
  if (!address.includes(':') || address.includes('.')) return address
  const [start = '', end] = address.split('::')
  const groups = start ? start.split(':') : []
  if (end !== undefined) {
    const last = end ? end.split(':') : []
    groups.push(...Array<string>(Math.max(0, 8 - groups.length - last.length)).fill('0'), ...last)
  }
  return groups.slice(0, 4).join(':')
}

/** `X-Real-IP` vient du Caddyfile ; le serveur n'est joignable qu'à travers lui. */
export const clientOf = (request: IncomingMessage) =>
  networkOf(String(request.headers['x-real-ip'] ?? request.socket.remoteAddress ?? ''))

export class Limits {
  private readonly ongoing = new Map<string, number>()
  private created = new Map<string, number>()
  private dayEnds = 0
  private total = 0
  private readonly maxTotal: number

  constructor(maxVaultBytes: number) {
    this.maxTotal = Math.max(4, Math.floor(MEMORY / maxVaultBytes))
  }

  /** Rend faux si cette adresse, ou tout le monde ensemble, a trop de demandes en cours ; sinon, appeler `leave` à la fin. */
  enter(client: string) {
    const count = this.ongoing.get(client) ?? 0
    if (count >= REQUESTS_AT_ONCE || this.total >= this.maxTotal) return false
    this.total++
    this.ongoing.set(client, count + 1)
    return true
  }

  leave(client: string) {
    this.total--
    const count = this.ongoing.get(client)! - 1
    if (count) this.ongoing.set(client, count)
    else this.ongoing.delete(client)
  }

  mayCreate(client: string) {
    if (Date.now() > this.dayEnds) {
      this.created = new Map()
      this.dayEnds = Date.now() + DAY
    }
    return (this.created.get(client) ?? 0) < NEW_VAULTS_PER_DAY
  }

  countCreation(client: string) {
    this.created.set(client, (this.created.get(client) ?? 0) + 1)
  }

  /** La création comptée n'a pas abouti. */
  uncountCreation(client: string) {
    this.created.set(client, Math.max(0, (this.created.get(client) ?? 0) - 1))
  }
}
