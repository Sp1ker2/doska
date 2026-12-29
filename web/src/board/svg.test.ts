import { expect, test } from 'vitest'
import { Doc, type Patch } from './doc'
import { whiteboard } from './draw'
import { safe, svg } from './svg'

const ruler = { font: '', measureText: (t: string) => ({ width: t.length * 9 }) } as unknown as CanvasRenderingContext2D
function picture(...shapes: Patch[]) {
  const doc = new Doc()
  shapes.forEach((set, i) => doc.merge({ actor: 'a', clock: i + 1, shape: `s${i}`, set: { x: 10, y: 20, w: 200, h: 120, z: i, ...set } }))
  const text = svg(doc, { x: 0, y: 0, w: 400, h: 300 }, whiteboard, ruler)
  const page = new DOMParser().parseFromString(text, 'image/svg+xml')
  return { text, page }
}

test('every kind of shape is in the picture, from the lowest to the highest', () => {
  const { text, page } = picture({ kind: 'rect', filled: true }, { kind: 'ellipse', filled: true }, { kind: 'diamond' }, { kind: 'note', text: 'Раз' }, { kind: 'text', text: 'Два\n\nтри' },
    { kind: 'pen', points: [0, 0, 5, 5, 9, 2] }, { kind: 'arrow', from: 's0', to: 's1' })
  expect(text).not.toMatch(/NaN|undefined|Infinity/)
  expect(page.querySelectorAll('clipPath')).toHaveLength(2)
  expect([...page.querySelectorAll('tspan')].map((t) => t.textContent)).toEqual(['Раз', 'Два', 'три'])
  expect(text.indexOf('Раз')).toBeLessThan(text.indexOf('Два'))
})

test('a text from the board cannot become a part of the document', () => {
  const evil = '</text><script>alert(1)</script><image href="x" onerror="alert(1)"/>]]>&amp;'
  const { text } = picture({ kind: 'note', text: evil })
  expect(text).not.toMatch(/<script|<image|onerror="/)
  expect(text.match(/<\/text>/g)).toHaveLength(1)
})

test('signs that would break the file are thrown away, others stay', () => {
  expect(safe('а\u0000б\u001b\ud800в\uffff')).toBe('абв')
  expect(safe('😀\tї "&"')).toBe('😀 ї &#34;&#38;&#34;')
})
