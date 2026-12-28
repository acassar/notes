import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'

const PAUSE_BEFORE_RESTART = 5000
const GRACE = 3000

export interface Restartable {
  restart: () => void
  /** Pour toucher à des fichiers qu'il pourrait réécrire. Il repart ensuite, même après un échec. */
  whileStopped: <T>(operation: () => Promise<T>) => Promise<T>
}

/** Des programmes à garder en marche : chacun est relancé s'il s'arrête. */
export class Processes {
  private readonly running = new Set<ChildProcess>()
  /** Les opérations qui attendent un programme arrêté, ou en profitent. */
  private readonly operations = new Set<Promise<unknown>>()
  private stopping = false

  /** Rend de quoi l'arrêter pour qu'il reparte, avec ce qui a changé sur le disque. */
  keep(command: string, args: string[], env: Record<string, string> = {}): Restartable {
    /** Ce qui doit finir avant qu'il reparte. */
    let work: Promise<unknown> = Promise.resolve()
    let child = this.start(
      command,
      args,
      env,
      (next) => (child = next),
      () => work,
    )
    const restart = () => {
      const former = child
      former.kill('SIGTERM')
      // Un long transfert le retiendrait. Le couper est sans danger : un coffre s'écrit d'un bloc.
      setTimeout(() => former.kill('SIGKILL'), GRACE)
    }
    return {
      restart,
      whileStopped: (operation) => {
        const stopped = this.running.has(child) ? once(child, 'exit') : Promise.resolve()
        const result = stopped.then(operation)
        const settled = result.catch(() => {}).finally(() => this.operations.delete(settled))
        this.operations.add(settled)
        work = settled
        restart()
        return result
      },
    }
  }

  private start(
    command: string,
    args: string[],
    env: Record<string, string>,
    replaced: (child: ChildProcess) => void,
    pending: () => Promise<unknown> = () => Promise.resolve(),
  ): ChildProcess {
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
      setTimeout(async () => {
        await pending()
        if (!this.stopping) replaced(this.start(command, args, env, replaced, pending))
      }, PAUSE_BEFORE_RESTART)
    }
    child.once('error', (error) => onEnd(error.message))
    child.once('exit', (code, signal) => onEnd(signal ?? code))
    return child
  }

  /** Attend que chacun ait fini, opérations comprises, pour ne pas couper une écriture. */
  async stop() {
    this.stopping = true
    await Promise.all(
      [...this.running].map((child) => {
        const ended = once(child, 'exit')
        child.kill('SIGTERM')
        return ended
      }),
    )
    await Promise.all(this.operations)
  }
}
