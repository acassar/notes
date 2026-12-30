// @vitest-environment jsdom
import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { Note, Notebook, Picture } from '@/model/items'
import { matches, plainText } from '@/model/text'
import { markdownToNote, notesToZip, noteToMarkdown } from '../markdown'

const base = { versions: {}, updatedAt: 0 }
const note = (extra: Partial<Note>): Note => ({
  ...base,
  id: 'n',
  type: 'note',
  title: 'Courses',
  doc: { type: 'doc', content: [] },
  notebookId: null,
  tags: [],
  pinned: false,
  favorite: false,
  createdAt: 0,
  trashedAt: null,
  ...extra,
})

const SOURCE = `# Courses

Du **pain** et [ce lien](https://exemple.fr).

- [x] œufs
- [ ] farine

1. un
2. deux

| A | B |
| --- | --- |
| 1 | 2 |

\`\`\`
code
\`\`\`
`

describe('markdown', () => {
  it('se relit à l’identique après un aller-retour', () => {
    const first = markdownToNote('x.md', SOURCE)
    expect(first.title).toBe('Courses')
    const written = noteToMarkdown(note(first), () => undefined)
    expect(written).toContain('- [x] œufs')
    expect(written).toContain('**pain**')
    expect(written).toContain('[ce lien](https://exemple.fr)')
    expect(markdownToNote('x.md', written)).toEqual(first)
  })

  it('garde le texte souligné, que le Markdown écrit en HTML', () => {
    const source = 'Un <u>mot **important**</u> ici.'
    const first = markdownToNote('x.md', source)
    expect(first.doc.content?.[0]?.content).toEqual([
      { type: 'text', text: 'Un ' },
      { type: 'text', text: 'mot ', marks: [{ type: 'underline' }] },
      {
        type: 'text',
        text: 'important',
        marks: expect.arrayContaining([{ type: 'underline' }, { type: 'bold' }]),
      },
      { type: 'text', text: ' ici.' },
    ])
    const written = noteToMarkdown(note(first), () => undefined)
    expect(written).toContain('<u>')
    expect(markdownToNote('x.md', written).doc).toEqual(first.doc)
  })

  it('prend le nom du fichier sans titre, et garde le texte autour des images', () => {
    const { title, doc } = markdownToNote('Mon idée.md', 'avant ![chat](chat.png) après')
    expect(title).toBe('Mon idée')
    expect(plainText(doc)).toContain('chat')
    expect(plainText(doc)).toContain('avant')
  })

  it('range l’export par carnet, sans écraser deux notes du même nom', () => {
    const book: Notebook = { ...base, id: 'b', type: 'notebook', name: 'Maison', parentId: null }
    const child: Notebook = { ...book, id: 'c', name: 'Cui/sine', parentId: 'b' }
    const picture: Picture = {
      ...base,
      id: 'p',
      type: 'picture',
      mime: 'image/webp',
      base64: btoa('image'),
    }
    const withPicture = { type: 'doc', content: [{ type: 'picture', attrs: { id: 'p' } }] }
    const files = unzipSync(
      notesToZip(
        [note({ notebookId: 'c', doc: withPicture }), note({ notebookId: 'c' })],
        (id) => [book, child].find((item) => item.id === id),
        () => picture,
      ),
    )
    expect(Object.keys(files).sort()).toEqual([
      'Maison/Cui sine/Courses (2).md',
      'Maison/Cui sine/Courses.md',
      'Maison/Cui sine/images/p.webp',
    ])
    expect(strFromU8(files['Maison/Cui sine/Courses.md']!)).toContain('![](images/p.webp)')
  })
})

describe('recherche', () => {
  it('ignore accents et majuscules, et veut tous les mots', () => {
    const found = note({ title: 'Été', tags: ['Vacances'] })
    expect(matches(found, ['ete', 'vacances'])).toBe(true)
    expect(matches(found, ['ete', 'hiver'])).toBe(false)
  })
})
