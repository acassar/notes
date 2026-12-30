import { describe, expect, it } from 'vitest'
import type { Item, Note, Picture, Share, Versions } from '../items'
import { isActive, mergeItems, textOf } from '../merge'
import { above, incoming, newLink, setApart, outgoing, sharedCounter } from '../sharing'

const S = 'partage'
let clock = 0
const doc = (text: string, picture?: string) => ({
  type: 'doc',
  content: [
    { type: 'paragraph', content: [{ type: 'text', text }] },
    ...(picture ? [{ type: 'picture', attrs: { id: picture } }] : []),
  ],
})

/** Un coffre distant, qui refuse d'oublier : comme le moteur, on relit et fusionne avant d'écrire. */
class Remote {
  items: Item[] = []
  writes = 0
}

/** Un appareil, avec les mêmes opérations que le store du coffre. */
class Device {
  mine = new Map<string, Item>()
  known = new Map<string, Item>()
  isMember = () => this.mine.get(S)?.type !== 'deleted'
  constructor(readonly id: string) {}

  bump = (versions: Versions = {}, counter = this.id) => ({
    versions: above(versions, counter),
    updatedAt: ++clock,
  })
  bumpShared = (versions: Versions) => this.bump(versions, sharedCounter(this.id))
  /** Les « versions précédentes » : le store y range tout texte remplacé par la synchro. */
  past: string[] = []
  put = (...items: Item[]) =>
    items.forEach((item) => {
      const before = this.mine.get(item.id)
      if (before?.type === 'note') this.past.push(textOf(before))
      this.mine.set(item.id, item)
    })
  note = (id: string) => this.mine.get(id) as Note
  write(id: string, text: string, picture?: string) {
    this.put({
      id,
      type: 'note',
      title: '',
      doc: doc(text, picture),
      notebookId: null,
      tags: [],
      pinned: false,
      favorite: false,
      createdAt: 0,
      trashedAt: null,
      ...this.bump(),
    })
  }
  edit(id: string, text: string, picture?: string) {
    const before = this.note(id)
    const { share: old } = before
    const active = old && !old.stopped && !old.left
    const share = !active
      ? old
      : this.isMember()
        ? { ...old, ...this.bumpShared(old.versions) }
        : { ...old, left: true as const }
    this.put({
      ...before,
      doc: doc(text, picture),
      ...this.bump(before.versions),
      ...(share && { share }),
    })
  }
  set = (id: string, patch: Partial<Note>) =>
    this.put({ ...this.note(id), ...patch, ...this.bump(this.note(id).versions) })
  share(id: string) {
    const link = newLink(S, this.note(id), this.known.get(id), this.id)
    this.set(id, { share: { ...link, updatedAt: ++clock } })
    this.put(...incoming(S, this.mine, this.known, this.id))
  }
  stop(id: string) {
    const { share } = this.note(id)
    this.set(id, { share: { ...share!, ...this.bumpShared(share!.versions), stopped: true } })
  }
  leave() {
    for (const note of setApart(S, this.mine, [])) this.set(note.id, note)
    this.known = new Map()
    this.put({ id: S, type: 'deleted', ...this.bump(this.mine.get(S)?.versions) })
  }
  join = (shared: Remote) => {
    for (const note of setApart(S, this.mine, shared.items)) this.set(note.id, note)
    const access = { name: '', url: '', token: '', secret: '', header: {} as Share['header'] }
    this.put({ id: S, type: 'share', ...access, ...this.bump(this.mine.get(S)?.versions) })
  }
  purge(id: string) {
    const { versions, share } = this.note(id)
    this.put({ id, type: 'deleted', ...this.bump(versions), ...(share?.stopped && { share }) })
  }
  picture(id: string) {
    const picture: Picture = { id, type: 'picture', mime: 'image/png', base64: id, ...this.bump() }
    this.put(picture)
  }

  syncOwn(remote: Remote) {
    const { changed, remoteIsBehind } = mergeItems(this.mine, remote.items)
    this.put(...changed)
    if (!remoteIsBehind) return
    remote.items = [...this.mine.values()]
    remote.writes++
  }
  syncShare(remote: Remote) {
    if (!this.isMember()) return void this.known.clear()
    const mine = () => outgoing(S, this.mine, this.known, this.id)
    const { changed, remoteIsBehind } = mergeItems(mine(), remote.items)
    const remember = (items: Item[]) => {
      this.known = new Map(items.map((item) => [item.id, item]))
      this.put(...incoming(S, this.mine, this.known, this.id))
    }
    remember([...this.known.values(), ...changed])
    if (!remoteIsBehind) return remember([...mine().values()])
    remote.items = [...mine().values()]
    remote.writes++
    remember(remote.items)
  }
  text = (id: string) => textOf(this.note(id))
  texts = () =>
    [...this.mine.values()].flatMap((item) => (item.type === 'note' ? [textOf(item)] : []))
}

function pair() {
  const shared = new Remote()
  const a = new Device('a')
  const b = new Device('b')
  a.write('n', 'bonjour')
  a.share('n')
  a.syncShare(shared)
  b.syncShare(shared)
  return { shared, a, b }
}
const has = (device: Device, text: string) => device.texts().some((other) => other.includes(text))

describe('partage', () => {
  it('ne transmet que le titre et le texte des notes partagées', () => {
    const { shared, a, b } = pair()
    a.write('perso', 'secret')
    a.set('n', { tags: ['à moi'], notebookId: 'carnet', pinned: true })
    b.edit('n', 'bonjour à toi')
    b.syncShare(shared)
    a.syncShare(shared)
    expect(shared.items.map(({ id }) => id)).toEqual(['n'])
    expect(JSON.stringify(shared.items)).not.toMatch(/à moi|carnet|share/)
    expect(a.text('n')).toContain('bonjour à toi')
    expect(a.note('n')).toMatchObject({ tags: ['à moi'], notebookId: 'carnet', pinned: true })
    expect(b.note('n')).toMatchObject({ tags: [], notebookId: null, pinned: false })
  })

  it('ranger une note chez soi n’envoie rien aux autres', () => {
    const { shared, a, b } = pair()
    a.syncShare(shared)
    const { writes } = shared
    a.set('n', { favorite: true })
    a.syncShare(shared)
    b.syncShare(shared)
    expect(shared.writes).toBe(writes)
  })

  it('garde les deux textes modifiés en parallèle, une seule fois et chez tous', () => {
    const { shared, a, b } = pair()
    a.edit('n', 'version de a')
    b.edit('n', 'version de b')
    for (const device of [a, b, a, b]) device.syncShare(shared)
    for (const device of [a, b]) {
      expect(device.texts()).toHaveLength(2)
      expect(has(device, 'version de a') && has(device, 'version de b')).toBe(true)
    }
  })

  it('arrêter le partage laisse à chacun sa note, qui ne suit plus', () => {
    const { shared, a, b } = pair()
    a.stop('n')
    a.edit('n', 'devenu privé')
    a.syncShare(shared)
    b.syncShare(shared)
    expect(b.text('n')).toContain('bonjour')
    expect(b.note('n').share?.stopped).toBe(true)
    b.edit('n', 'privé chez b')
    for (const device of [b, a]) device.syncShare(shared)
    expect(JSON.stringify(shared.items)).not.toMatch(/privé/)
  })

  it('partager de nouveau ne dévoile ni n’efface ce que l’autre a écrit entre-temps', () => {
    const { shared, a, b } = pair()
    a.stop('n')
    a.syncShare(shared)
    b.syncShare(shared)
    b.edit('n', 'privé chez b')
    a.edit('n', 'nouveau texte')
    a.share('n')
    for (const device of [a, b, a]) device.syncShare(shared)
    expect(JSON.stringify(shared.items)).not.toContain('privé')
    expect(b.text('n')).toContain('nouveau texte')
    expect(has(b, 'privé chez b')).toBe(true)
    expect(has(a, 'privé chez b')).toBe(false)
  })

  it('quitter puis revenir : rien ne part entre-temps, et les deux textes sont gardés', () => {
    const { shared, a, b } = pair()
    b.leave()
    b.edit('n', 'privé chez b')
    a.edit('n', 'suite de a')
    a.syncShare(shared)
    b.join(shared)
    b.syncShare(shared)
    a.syncShare(shared)
    expect(b.text('n')).toContain('suite de a')
    expect(has(b, 'privé chez b')).toBe(true)
    expect(JSON.stringify(shared.items)).not.toContain('privé')
    b.edit('n', 'revenu')
    b.syncShare(shared)
    a.syncShare(shared)
    expect(a.text('n')).toContain('revenu')
  })

  it('quitter sans avoir pu envoyer, puis revenir : les appareils se calment', () => {
    const { shared, a, b } = pair()
    const own = new Remote()
    const phone = new Device('p')
    b.syncOwn(own)
    phone.syncOwn(own)
    b.edit('n', 'jamais envoyé')
    b.leave()
    b.syncOwn(own)
    phone.syncOwn(own)
    b.join(shared)
    for (let turn = 0; turn < 10; turn++)
      for (const device of [b, phone, a]) {
        device.syncShare(shared)
        if (device !== a) device.syncOwn(own)
      }
    expect(b.texts()).toHaveLength(2)
    expect(phone.texts().sort()).toEqual(b.texts().sort())
    expect(b.text('n')).toBe(a.text('n'))
  })

  it('écrire après avoir quitté l’emporte sur un appareil qui ne le savait pas', () => {
    const { shared, b } = pair()
    const own = new Remote()
    const phone = new Device('p')
    b.syncOwn(own)
    phone.syncOwn(own)
    b.leave()
    b.edit('n', 'réécrit pour moi')
    phone.set('n', { pinned: true })
    for (const device of [b, phone, b]) device.syncOwn(own)
    phone.syncShare(shared)
    for (const device of [b, phone]) {
      expect(device.texts()).toHaveLength(1)
      expect(device.text('n')).toContain('réécrit pour moi')
      expect(device.note('n')).toMatchObject({ pinned: true, share: { left: true } })
    }
  })

  it('arrêter puis partager de nouveau avant la synchro garde le dernier texte', () => {
    const { shared, a, b } = pair()
    a.edit('n', 'bonjour, puis la suite')
    a.stop('n')
    a.share('n')
    a.syncShare(shared)
    b.syncShare(shared)
    expect(a.texts()).toHaveLength(1)
    expect(b.text('n')).toContain('puis la suite')
  })

  it('une note tout juste partagée ailleurs ne crée pas de copie sur un appareil en retard', () => {
    const own = new Remote()
    const shared = new Remote()
    const a = new Device('a')
    const phone = new Device('p')
    a.write('n', 'début')
    a.syncOwn(own)
    phone.syncOwn(own)
    a.edit('n', 'début, puis la suite')
    a.share('n')
    a.syncShare(shared)
    phone.syncShare(shared)
    a.syncOwn(own)
    phone.syncOwn(own)
    phone.syncShare(shared)
    expect(phone.texts()).toEqual([a.text('n')])
  })

  it('une note supprimée chez soi reste aux autres, et ne revient pas', () => {
    const { shared, a, b } = pair()
    b.set('n', { trashedAt: 1 })
    b.syncShare(shared)
    a.syncShare(shared)
    expect(a.note('n').trashedAt).toBeNull()
    b.purge('n')
    a.edit('n', 'encore là')
    a.syncShare(shared)
    // Relancée : elle ne sait plus rien du coffre partagé.
    b.known.clear()
    b.syncShare(shared)
    expect(b.mine.get('n')!.type).toBe('deleted')
    expect(shared.items.find(({ id }) => id === 'n')!.type).toBe('note')
  })

  it('une fin de partage part même si la note est supprimée avant la synchro', () => {
    const { shared, a, b } = pair()
    a.stop('n')
    a.purge('n')
    a.known.clear()
    a.syncShare(shared)
    b.syncShare(shared)
    expect(b.note('n').share?.stopped).toBe(true)
  })

  it('les images suivent la note, et partent avec elle', () => {
    const { shared, a, b } = pair()
    a.picture('photo')
    a.edit('n', 'avec image', 'photo')
    a.syncShare(shared)
    b.syncShare(shared)
    expect(b.mine.get('photo')).toMatchObject({ type: 'picture', base64: 'photo' })
    a.stop('n')
    a.syncShare(shared)
    b.syncShare(shared)
    expect(shared.items.every(({ type }) => type === 'deleted')).toBe(true)
    expect(b.mine.get('photo')!.type).toBe('picture')
    b.share('n')
    b.syncShare(shared)
    a.syncShare(shared)
    expect(shared.items.find(({ id }) => id === 'photo')!.type).toBe('picture')
  })

  it('le téléphone et l’ordinateur de la même personne s’accordent sans fausse copie', () => {
    const { shared, a, b } = pair()
    const own = new Remote()
    const phone = new Device('p')
    a.syncOwn(own)
    phone.syncOwn(own)
    b.edit('n', 'étape 1')
    b.syncShare(shared)
    a.syncShare(shared)
    b.edit('n', 'étape 2')
    b.syncShare(shared)
    phone.syncShare(shared)
    phone.set('n', { pinned: true })
    for (const device of [phone, a, phone]) device.syncOwn(own)
    for (const device of [a, phone]) {
      expect(device.texts()).toHaveLength(1)
      expect(device.text('n')).toContain('étape 2')
      expect(device.note('n').pinned).toBe(true)
    }
  })

  it('un conflit réglé dans le coffre d’une personne n’efface rien chez les autres', () => {
    const { shared, a, b } = pair()
    const own = new Remote()
    const phone = new Device('p')
    b.syncOwn(own)
    phone.syncOwn(own)
    b.edit('n', 'écrit par b')
    b.syncOwn(own)
    a.edit('n', 'écrit par a')
    a.syncShare(shared)
    phone.syncShare(shared)
    phone.syncOwn(own)
    phone.syncShare(shared)
    a.syncShare(shared)
    expect(has(a, 'écrit par a') && has(a, 'écrit par b')).toBe(true)
  })

  it('au hasard : tout converge, aucun texte tapé ne se perd, rien de privé ne sort', () => {
    // Générateur fixe : un échec se rejoue.
    let seed = 7
    const random = (max: number) => {
      seed = (seed * 48271) % 2147483647
      return seed % max
    }
    for (let round = 0; round < 3000; round++) {
      const shared = new Remote()
      const owns = [new Remote(), new Remote()]
      const people = ['a', 'b'].map((name) => [new Device(`${name}1`), new Device(`${name}2`)])
      const devices = people.flat()
      const ownOf = (device: Device) => owns[device.id.startsWith('a') ? 0 : 1]!
      devices[0]!.write('n', 'départ')
      // Chaque frappe s'ajoute au texte présent : on doit donc toutes les retrouver à la fin.
      let stops = 0
      const typed: { by: number; mark: string; apart: boolean }[] = []
      for (let step = 0; step < 25; step++) {
        const device = devices[random(4)]!
        const person = device.id.startsWith('a') ? 0 : 1
        const note = device.mine.get('n')
        const action = random(28)
        if (action < 9) device.syncShare(shared)
        else if (action < 15) device.syncOwn(ownOf(device))
        else if (action === 15) {
          if (device.isMember()) device.leave()
          else device.join(shared)
        } else if (note?.type !== 'note') continue
        else if (action < 19) {
          if (!device.isMember()) continue
          if (isActive(note)) {
            stops++
            device.stop('n')
          } else {
            device.share('n')
            // Elle choisit de montrer son texte tel qu'il est maintenant.
            for (const one of typed) if (one.by === person) one.apart = false
          }
        } else if (action < 21) device.set('n', { pinned: !note.pinned })
        else {
          const mark = `<${step}>`
          typed.push({
            by: person,
            mark,
            apart: !!note.share && !(isActive(note) && device.isMember()),
          })
          const before = note.doc.content![0]!.content![0]!.text!
          device.edit('n', before + mark)
        }
      }
      for (let turn = 0; turn < 6; turn++)
        for (const device of devices) {
          device.syncOwn(ownOf(device))
          device.syncShare(shared)
        }
      const writes = [shared.writes, ...owns.map((own) => own.writes)]
      for (const device of devices) {
        device.syncOwn(ownOf(device))
        device.syncShare(shared)
      }
      expect([shared.writes, ...owns.map((own) => own.writes)], `tour ${round}`).toEqual(writes)
      const view = (device: Device) =>
        [...device.mine.values()]
          .map((item) => `${item.id} ${item.type === 'note' ? textOf(item) : item.type}`)
          .sort()
      for (const [one, two] of people) expect(view(one!), `tour ${round}`).toEqual(view(two!))
      for (const { by, mark, apart } of typed) {
        // Arrêter pendant qu'un autre modifie : son texte gagne, et le nôtre peut n'être plus que
        // dans les versions précédentes. Sinon, il est toujours dans une note.
        const kept =
          has(people[by]![0]!, mark) ||
          (stops > 0 && people[by]!.some(({ past }) => past.some((text) => text.includes(mark))))
        expect(kept, `tour ${round}, ${mark}`).toBe(true)
        const leaked = apart && JSON.stringify(shared.items).includes(mark)
        expect(leaked, `tour ${round}, ${mark}`).toBe(false)
      }
      const live = shared.items.filter((item) => item.type === 'note')
      for (const item of live)
        for (const device of devices.filter((one) => one.isMember()))
          expect(device.text(item.id), `tour ${round}`).toBe(textOf(item as Note))
    }
  })
})
