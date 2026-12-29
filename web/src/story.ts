import type { Color, Shape } from './board/doc'

/** What is drawn on the front page: a cat, a plan and two people. */
export const STORY_SECONDS = 19

interface Step { from: number; to: number; who: 0 | 1; shape: Shape; text?: string; move?: { at: number; dx: number; dy: number } }

const ring = (cx: number, cy: number, rx: number, ry: number, a = -0.2, b = 6.2, n = 40) =>
  Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n).flatMap((t) => [cx + Math.cos(t) * rx, cy + Math.sin(t) * ry])

const steps: Step[] = []
let z = 0
const clock = [0.6, 0.9]
function add(who: 0 | 1, seconds: number, shape: Partial<Shape> & { kind: Shape['kind'] }, text?: string, pause = 0.35) {
  const from = clock[who]!
  const to = from + seconds
  clock[who] = to + pause + (text ? text.length * 0.035 : 0)
  steps.push({ from, to, who, text, shape: { size: 'm', id: `story${++z}`, z, ...shape } })
  return steps.at(-1)!
}
const pen = (color: Color, points: number[], seconds: number) => add(0, seconds, { kind: 'pen', color, points, x: 0, y: 0 }, undefined, 0.16)

const [cx, cy] = [215, 390]
pen('orange', ring(cx, cy, 120, 100), 1.5)
pen('orange', [cx - 106, cy - 48, cx - 112, cy - 105, cx - 102, cy - 152, cx - 70, cy - 122, cx - 44, cy - 92], 0.6)
pen('orange', [cx + 44, cy - 92, cx + 70, cy - 122, cx + 102, cy - 152, cx + 112, cy - 105, cx + 106, cy - 48], 0.6)
pen('green', ring(cx - 45, cy - 16, 13, 18, 0, 6.3, 16), 0.4)
pen('green', ring(cx + 45, cy - 16, 13, 18, 0, 6.3, 16), 0.4)
pen('red', [cx - 11, cy + 18, cx + 11, cy + 18, cx, cy + 31, cx - 11, cy + 18], 0.3)
pen('ink', [...ring(cx - 19, cy + 33, 19, 17, 3.14, 0, 10), ...ring(cx + 19, cy + 33, 19, 17, 3.14, 0, 10)], 0.6)
for (const side of [-1, 1]) for (const [y1, y2] of [[20, 6], [36, 46]] as const) pen('ink', [cx + side * 76, cy + y1, cx + side * 172, cy + y2], 0.25)
add(0, 0.3, { kind: 'text', color: 'ink', x: cx - 38, y: cy + 118, w: 200, h: 40 }, 'Няв!')

add(1, 0.7, { kind: 'rect', color: 'blue', x: 40, y: 40, w: 180, h: 110, size: 's' }, 'Ідея')
add(1, 0.8, { kind: 'diamond', color: 'violet', x: 330, y: 20, w: 200, h: 150, size: 's' }, 'Усім до вподоби?')
add(1, 0.4, { kind: 'arrow', color: 'ink', x: 220, y: 95, x2: 330, y2: 95, size: 's' })
add(1, 0.7, { kind: 'ellipse', color: 'green', x: 540, y: 250, w: 200, h: 110, size: 's', filled: true }, 'Робимо!')
add(1, 0.5, { kind: 'arrow', color: 'ink', x: 480, y: 140, x2: 590, y2: 250, size: 's' })
const note = add(1, 0.5, { kind: 'note', color: 'yellow', x: 420, y: 330, w: 170, h: 150, size: 's' }, 'Кота лишаємо')
note.move = { at: clock[1]! + 0.5, dx: 110, dy: 85 }

const people = [{ name: 'Остап', hue: 20 }, { name: 'Соломія', hue: 205 }]
const ease = (t: number) => t * t * (3 - 2 * t)

export function story(t: number) {
  const shapes: Shape[] = []
  const pointers = people.map((p) => ({ ...p, x: 380, y: 640 }))
  const waiting = new Set<number>()
  for (const s of steps) {
    if (t < s.from) {
      if (!waiting.has(s.who)) {
        waiting.add(s.who)
        // On the way to the next shape.
        const p = pointers[s.who]!
        const [x, y] = s.shape.kind === 'pen' ? s.shape.points! : [s.shape.x!, s.shape.y!]
        const k = ease(Math.max(0, 1 - (s.from - t) / 0.35))
        p.x += (x! - p.x) * k
        p.y += (y! - p.y) * k
      }
      continue
    }
    const k = ease(Math.min(1, (t - s.from) / (s.to - s.from)))
    const shape = { ...s.shape }
    const p = pointers[s.who]!
    if (shape.kind === 'pen') {
      const n = Math.max(2, Math.ceil((shape.points!.length / 2) * k)) * 2
      if (k < 1) shape.points = shape.points!.slice(0, n)
      ;[p.x, p.y] = [shape.points!.at(-2)!, shape.points!.at(-1)!]
    } else if (shape.kind === 'arrow') {
      shape.x2 = shape.x! + (shape.x2! - shape.x!) * k
      shape.y2 = shape.y! + (shape.y2! - shape.y!) * k
      ;[p.x, p.y] = [shape.x2, shape.y2]
    } else {
      shape.w = Math.max(2, shape.w! * k)
      if (shape.kind !== 'text') shape.h = Math.max(2, shape.h! * k)
      if (s.text) shape.text = s.text.slice(0, Math.max(0, Math.floor((t - s.to) / 0.035)))
      if (s.move && t > s.move.at) {
        const m = ease(Math.min(1, (t - s.move.at) / 0.9))
        shape.x! += s.move.dx * m
        shape.y! += s.move.dy * m
      }
      ;[p.x, p.y] = [shape.x! + shape.w, shape.y! + shape.h!]
    }
    shapes.push(shape)
  }
  return { shapes, people: pointers }
}
