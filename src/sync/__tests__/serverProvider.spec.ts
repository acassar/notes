import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UnreachableError } from '../provider'
import { ServerProvider } from '../serverProvider'

const provider = new ServerProvider({ url: 'https://notes.exemple.fr/api/coffre', token: 'jeton' })
const MEGABYTE = 1024 * 1024

/** Un serveur qui répond au bout de `delay`, sauf si l'app a abandonné avant. */
const answerAfter = (delay: number, response: () => Response) =>
  vi.stubGlobal(
    'fetch',
    (_url: string, { signal }: { signal: AbortSignal }) =>
      new Promise<Response>((resolve, reject) => {
        setTimeout(() => resolve(response()), delay)
        signal.addEventListener('abort', () => reject(signal.reason))
      }),
  )

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('délai du serveur', () => {
  it('laisse le temps d’envoyer un gros coffre', async () => {
    answerAfter(10 * 60_000, () => new Response(null, { status: 204, headers: { ETag: '"a"' } }))
    const sent = provider.write(new Uint8Array(100 * MEGABYTE), null)
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(await sent).toBe('"a"')
  })

  it('laisse le temps de recevoir un gros coffre', async () => {
    const body = () =>
      new ReadableStream({
        start(controller) {
          setTimeout(() => {
            controller.enqueue(new Uint8Array([1, 2]))
            controller.close()
          }, 5 * 60_000)
        },
      })
    const headers = { ETag: '"a"', 'Content-Length': String(100 * MEGABYTE) }
    answerAfter(1000, () => new Response(body(), { headers }))
    const received = provider.read()
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(await received).toMatchObject({ status: 'data', bytes: new Uint8Array([1, 2]) })
  })

  it('s’arrête aussitôt quand on l’annule', async () => {
    answerAfter(10 * 60_000, () => new Response())
    const stopped = new ServerProvider({ url: 'https://notes.exemple.fr/api/coffre', token: 'x' })
    const failure = stopped.write(new Uint8Array(100 * MEGABYTE), null).catch((e: unknown) => e)
    stopped.cancel()
    expect(await failure).toBeInstanceOf(UnreachableError)
  })

  it('abandonne un serveur muet au bout d’une minute', async () => {
    answerAfter(10 * 60_000, () => new Response())
    const failure = provider.read().catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(await failure).toBeInstanceOf(UnreachableError)
  })
})
