/**
 * Un seul onglet à la fois peut ouvrir le coffre : deux onglets auraient chacun leur copie en
 * mémoire et s'écraseraient. Le dernier ouvert peut prendre la main.
 */
const LOCK = 'notes-onglet'
const channel = new BroadcastChannel('notes-onglet')

function hold(options: LockOptions, onLost: () => void): Promise<boolean> {
  return new Promise((resolve) => {
    navigator.locks
      .request(LOCK, options, (lock) => {
        resolve(!!lock)
        if (!lock) return
        return new Promise<void>((release) => {
          channel.onmessage = async () => {
            channel.onmessage = null
            await onLost()
            release()
          }
        })
      })
      // Rejeté si un autre onglet nous a pris le verrou de force.
      .catch(onLost)
  })
}

export const claimTab = (onLost: () => void | Promise<void>) =>
  hold({ ifAvailable: true }, onLost as () => void)

/** Demande poliment à l'autre onglet d'enregistrer et de lâcher, puis insiste. */
export async function takeOver(onLost: () => void | Promise<void>) {
  channel.postMessage('prends-la-main')
  for (let i = 0; i < 20; i++) {
    if (await claimTab(onLost)) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  await hold({ steal: true }, onLost as () => void)
}
