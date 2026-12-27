import { expect, it } from 'vitest'
import { isShared, refusePlainOnShared } from '../homeServer'

it('reconnaît un serveur partagé, quelle que soit la façon d’écrire l’adresse', () => {
  const urls = ['', '/', '?x=1', '/?x=1'].map((end) => `https://notes.exemple.fr/api/coffres${end}`)
  expect(urls.map(isShared)).toEqual([true, true, true, true])
  expect(isShared('https://exemple.fr/notes/api/coffres')).toBe(true)
  expect(isShared('https://notes.exemple.fr/api/coffre')).toBe(false)
  expect(isShared('pas une adresse')).toBe(false)
  for (const url of urls)
    expect(() => refusePlainOnShared({ url, token: 'x' }, false)).toThrow('chiffrées')
})
