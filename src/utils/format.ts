const time = new Intl.DateTimeFormat('fr', { hour: '2-digit', minute: '2-digit' })
const day = new Intl.DateTimeFormat('fr', { day: 'numeric', month: 'short' })
const fullDay = new Intl.DateTimeFormat('fr', { day: 'numeric', month: 'short', year: 'numeric' })
const complete = new Intl.DateTimeFormat('fr', { dateStyle: 'medium', timeStyle: 'short' })

export function shortDate(at: number, now = new Date()): string {
  const date = new Date(at)
  if (date.toDateString() === now.toDateString()) return time.format(date)
  return (date.getFullYear() === now.getFullYear() ? day : fullDay).format(date)
}

export const fullDate = (at: number) => complete.format(at)

export const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? 's' : ''}`
