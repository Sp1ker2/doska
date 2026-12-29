import type { Doc, Shape } from './doc'

/** A file comes from anywhere: the reason why it was not opened is for the person. */
export class BadFile extends Error {}
export const MAX_FILE = 20_000_000
const MAX_SHAPES = 20_000

const number = (v: unknown) => typeof v === 'number' && Math.abs(v) <= 1e7
const oneOf = (...list: string[]) => (v: unknown) => list.includes(v as string)
const name = /^[a-zA-Z0-9_-]{1,40}$/
const link = (v: unknown) => v === '' || (typeof v === 'string' && name.test(v))
/** The rules of the server (store.go): what it refuses must not get on the board. */
const rules: Record<string, (v: unknown) => boolean> = {
  kind: oneOf('rect', 'ellipse', 'diamond', 'note', 'text', 'pen', 'arrow'),
  color: oneOf('ink', 'red', 'orange', 'yellow', 'green', 'blue', 'violet'),
  size: oneOf('s', 'm', 'l'),
  x: number, y: number, w: number, h: number, x2: number, y2: number, z: number,
  filled: (v) => typeof v === 'boolean',
  text: (v) => typeof v === 'string' && [...v].length <= 2000,
  from: link, to: link,
  points: (v) => Array.isArray(v) && v.length % 2 === 0 && v.length <= 8000 && v.every(number),
}

export function pack(doc: Pick<Doc, 'list'>): string {
  const shapes = doc.list().map((s) => Object.fromEntries(Object.entries(s).filter(([p, v]) => p === 'id' || (p in rules && v !== undefined))))
  return JSON.stringify({ doska: 1, shapes })
}

/** Shapes of a file, from the lowest to the highest. */
export function unpack(text: string): Shape[] {
  let file: { doska?: unknown; shapes?: unknown } | null
  try {
    file = JSON.parse(text)
  } catch {
    file = null
  }
  if (!file || typeof file !== 'object' || !Array.isArray(file.shapes)) throw new BadFile('Это не файл доски.')
  if (file.doska !== 1) throw new BadFile('Файл сохранён другой версией доски.')
  if (file.shapes.length > MAX_SHAPES) throw new BadFile('В файле слишком много фигур.')
  const seen = new Set<string>()
  for (const s of file.shapes as Record<string, unknown>[]) {
    const good = s && typeof s === 'object' && typeof s.id === 'string' && name.test(s.id) && !seen.has(s.id) && s.kind !== undefined
      && Object.entries(s).every(([p, v]) => p === 'id' || (Object.hasOwn(rules, p) && rules[p]!(v)))
    if (!good) throw new BadFile('Файл повреждён, доска не изменилась.')
    seen.add(s.id as string)
  }
  return file.shapes as Shape[]
}
