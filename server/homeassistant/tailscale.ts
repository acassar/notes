/**
 * Le serveur devient une machine du réseau Tailscale de la personne : c'est ce qui lui donne une
 * adresse HTTPS stable, sans domaine et sans ouvrir de port.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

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
  private served = false

  /** `target` : ce qui répond derrière l'adresse HTTPS. */
  constructor(socket: string, target: string) {
    this.socket = socket
    this.target = target
  }

  private command(...args: string[]) {
    return run('tailscale', [`--socket=${this.socket}`, ...args])
  }

  /** À appeler régulièrement : constate où on en est, et fait avancer ce qui peut l'être. */
  async refresh() {
    try {
      const { stdout } = await this.command('status', '--json', '--peers=false')
      const status = JSON.parse(stdout) as Status
      if (status.BackendState === 'NeedsLogin' || status.BackendState === 'Stopped') this.join()
      const connection = connectionOf(status)
      if (connection.step === 'ready') await this.serve()
      this.announce(connection)
    } catch (error) {
      // Normal pendant les premières secondes ; sinon, le journal dit pourquoi.
      if (this.connection.step !== 'starting') console.error((error as Error).message)
      this.connection = { step: 'starting' }
    }
  }

  /** Reste en attente jusqu'à ce que la personne ait ouvert le lien de Tailscale. */
  private join() {
    if (this.joining) return
    this.joining = true
    this.command('up', '--hostname=notes', '--accept-dns=false')
      .catch((error: Error) => console.error(error.message))
      .finally(() => (this.joining = false))
  }

  private async serve() {
    if (this.served) return
    await this.command('serve', '--bg', '--https=443', this.target)
    this.served = true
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
