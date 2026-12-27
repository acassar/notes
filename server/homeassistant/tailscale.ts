/**
 * Le serveur devient une machine du réseau Tailscale de la personne : c'est ce qui lui donne une
 * adresse HTTPS stable, sans domaine et sans ouvrir de port.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
/** Une commande qui ne répond pas ne doit pas figer la page. */
const PATIENCE = 20_000

/** Où en est la connexion, et donc ce que la personne doit faire. */
export type Connection =
  | { step: 'starting' }
  | { step: 'login'; url: string }
  | { step: 'approval' }
  | { step: 'https' }
  | { step: 'ready'; host: string; expires: Date | null }

/** Ce qui nous sert dans `tailscale status --json`. */
export interface Status {
  BackendState: string
  AuthURL?: string
  CertDomains?: string[] | null
  Self?: { KeyExpiry?: string } | null
}

export function connectionOf(status: Status): Connection {
  switch (status.BackendState) {
    case 'NeedsLogin':
      return status.AuthURL ? { step: 'login', url: status.AuthURL } : { step: 'starting' }
    case 'NeedsMachineAuth':
      return { step: 'approval' }
    case 'Running': {
      // Vide tant que les certificats HTTPS ne sont pas activés sur le réseau.
      const host = status.CertDomains?.[0]
      const expiry = status.Self?.KeyExpiry
      return host
        ? { step: 'ready', host, expires: expiry ? new Date(expiry) : null }
        : { step: 'https' }
    }
    default:
      return { step: 'starting' }
  }
}

export class Tailscale {
  connection: Connection = { step: 'starting' }
  private readonly socket: string
  private readonly target: string
  private joining = false
  /** L'adresse déjà mise en service : elle change si la machine ou le réseau est renommé. */
  private served = ''
  private lastProblem = ''

  /** `target` : ce qui répond derrière l'adresse HTTPS. */
  constructor(socket: string, target: string) {
    this.socket = socket
    this.target = target
  }

  private command(args: string[], timeout = PATIENCE) {
    return run('tailscale', [`--socket=${this.socket}`, ...args], { timeout })
  }

  /** À appeler régulièrement : constate où on en est, et fait avancer ce qui peut l'être. */
  async refresh() {
    try {
      const { stdout } = await this.command(['status', '--json', '--peers=false'])
      const status = JSON.parse(stdout) as Status
      if (status.BackendState === 'NeedsLogin' || status.BackendState === 'Stopped') this.join()
      const connection = connectionOf(status)
      if (connection.step === 'ready') await this.serve(connection.host)
      this.announce(connection)
      this.lastProblem = ''
    } catch (error) {
      this.report(error as Error)
      this.connection = { step: 'starting' }
    }
  }

  /** Reste en attente jusqu'à ce que la personne ait ouvert le lien de Tailscale. */
  private join() {
    if (this.joining) return
    this.joining = true
    this.command(['up', '--hostname=notes', '--accept-dns=false'], 0)
      .catch((error: Error) => this.report(error))
      .finally(() => (this.joining = false))
  }

  /** Une seule fois par problème : on réessaie toutes les quelques secondes. */
  private report({ message }: Error) {
    if (message !== this.lastProblem) console.error(message)
    this.lastProblem = message
  }

  private async serve(host: string) {
    if (this.served === host) return
    await this.command(['serve', '--bg', '--https=443', this.target])
    this.served = host
  }

  private announce(connection: Connection) {
    if (connection.step !== this.connection.step) {
      if (connection.step === 'login') console.log(`À relier à Tailscale : ${connection.url}`)
      if (connection.step === 'https') console.log('Certificats HTTPS à activer dans Tailscale.')
      if (connection.step === 'ready') console.log(`Joignable sur https://${connection.host}`)
    }
    this.connection = connection
  }
}
