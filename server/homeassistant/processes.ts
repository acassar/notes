import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'

const PAUSE_BEFORE_RESTART = 5000

/** Des programmes à garder en marche : chacun est relancé s'il s'arrête. */
export class Processes {
  private readonly running = new Set<ChildProcess>()
  private stopping = false

  keep(command: string, args: string[], env: Record<string, string> = {}) {
    if (this.stopping) return
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    this.running.add(child)
    let over = false
    const onEnd = (reason: unknown) => {
      // Un programme introuvable émet « error » sans « exit » ; les autres peuvent émettre les deux.
      if (over) return
      over = true
      this.running.delete(child)
      if (this.stopping) return
      console.error(`${command} s'est arrêté (${reason}), nouvel essai dans quelques secondes.`)
      setTimeout(() => this.keep(command, args, env), PAUSE_BEFORE_RESTART)
    }
    child.once('error', (error) => onEnd(error.message))
    child.once('exit', (code, signal) => onEnd(signal ?? code))
  }

  /** Attend que chacun ait fini, pour ne pas couper une écriture. */
  async stop() {
    this.stopping = true
    await Promise.all(
      [...this.running].map((child) => {
        const ended = once(child, 'exit')
        child.kill('SIGTERM')
        return ended
      }),
    )
  }
}
