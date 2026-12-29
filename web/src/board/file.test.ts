import { expect, test } from 'vitest'
import { Doc, type Patch } from './doc'
import { BadFile, pack, unpack } from './file'

function board(shapes: Record<string, Patch>) {
  const doc = new Doc()
  Object.entries(shapes).forEach(([shape, set], i) => doc.merge({ actor: 'a', clock: i + 1, shape, set }))
  return doc
}

test('a board comes back from its file, without what was erased', () => {
  const doc = board({
    b: { kind: 'note', x: 5, y: 6, w: 100, h: 80, text: 'Ідея «раз»\n😀', color: 'red', z: 2 }, a: { kind: 'rect', x: 0, y: 0, w: 10, h: 10, z: 1 },
    c: { kind: 'arrow', from: 'a', to: 'b', z: 3 }, d: { kind: 'pen', points: [0, 0, 3.5, 4], z: 4 }, e: { kind: 'rect', gone: true },
  })
  const shapes = unpack(pack(doc))
  expect(shapes.map((s) => s.id)).toEqual(['a', 'b', 'c', 'd'])
  expect(shapes).toEqual(doc.list())
})

test('what the server would refuse is not let in', () => {
  const file = (...shapes: unknown[]) => JSON.stringify({ doska: 1, shapes })
  const good = { id: 'a', kind: 'rect' }
  const bad = ['', '[]', '{}', 'null', '{"doska":2,"shapes":[]}', file(null), file({ id: 'a' }), file({ kind: 'rect' }), file(good, good), file({ ...good, id: 'a b' }),
    file({ ...good, kind: 'script' }), file({ ...good, x: 1e9 }), file({ ...good, x: '1' }), file({ ...good, text: 'x'.repeat(2001) }), file({ ...good, points: [1] }),
    file({ ...good, points: [1, null] }), file({ ...good, onload: 'x' }), file({ ...good, constructor: 1 }), '{"doska":1,"shapes":[{"id":"a","kind":"rect","__proto__":{"x":1}}]}']
  for (const text of bad) expect(() => unpack(text), text.slice(0, 80)).toThrow(BadFile)
  expect(unpack(file(good))).toEqual([good])
})
