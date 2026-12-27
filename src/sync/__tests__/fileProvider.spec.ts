// @vitest-environment node
import { expect, it } from 'vitest'
import type { Bytes } from '@/crypto/bytes'
import { FileProvider } from '../fileProvider'
import { CancelledError } from '../provider'

/** Un fichier dont on décide quand le disque finit de poser une écriture. */
class SlowFile {
  content = new Uint8Array([1]) as Bytes
  modified = 1
  waiting: (() => void)[] = []

  queryPermission = async () => 'granted'
  isSameEntry = async (other: unknown) => other === this
  getFile = async () => new File([this.content], 'coffre', { lastModified: this.modified })
  createWritable = async () => {
    let next = this.content
    return {
      write: async (bytes: Bytes) => void (next = bytes),
      abort: async () => {},
      close: async () => {
        await new Promise<void>((resolve) => this.waiting.push(resolve))
        this.content = next
        this.modified++
      },
    }
  }
}

const bytes = (...values: number[]) => new Uint8Array(values) as Bytes
const settle = () => new Promise((resolve) => setTimeout(resolve, 10))
const provider = (file: SlowFile) => new FileProvider(file as unknown as FileSystemFileHandle)

it("attend l'écriture d'une synchro abandonnée avant de lire le fichier", async () => {
  const file = new SlowFile()
  const old = provider(file)
  const late = old.write(bytes(2, 2), '1-1').catch((error: unknown) => error)
  await settle()
  expect(file.waiting).toHaveLength(1)
  old.cancel()

  let seen: unknown
  const reading = provider(file)
    .read()
    .then((state) => (seen = state))
  await settle()
  expect(seen).toBeUndefined()

  // Un autre fichier n'a pas à attendre celui-là.
  await expect(provider(new SlowFile()).read()).resolves.toMatchObject({ status: 'data' })

  file.waiting[0]!()
  await reading
  expect(seen).toMatchObject({ bytes: bytes(2, 2), version: '2-2' })
  expect(await late).toBeInstanceOf(CancelledError)
})

it("n'écrit rien une fois abandonné", async () => {
  const file = new SlowFile()
  const abandoned = provider(file)
  const writing = abandoned.write(bytes(2), '1-1')
  abandoned.cancel()
  await expect(writing).rejects.toBeInstanceOf(CancelledError)
  expect(file.waiting).toHaveLength(0)
})
