import type { Doc, Shape } from './doc'

export interface Box { x: number; y: number; w: number; h: number }
export type Point = [number, number]

export const fontSize = { s: 20, m: 28, l: 44 } as const
export const penWidth = { s: 3, m: 5, l: 11 } as const

const middle = (b: Box): Point => [b.x + b.w / 2, b.y + b.h / 2]

/** Both ends of an arrow. Ends tied to shapes follow them. */
export function arrowEnds(s: Shape, doc: Pick<Doc, 'get'>): [Point, Point] {
  const from = s.from ? doc.get(s.from) : undefined
  const to = s.to ? doc.get(s.to) : undefined
  const a: Point = [s.x ?? 0, s.y ?? 0]
  const b: Point = [s.x2 ?? a[0], s.y2 ?? a[1]]
  const [boxA, boxB] = [from && bounds(from, doc), to && bounds(to, doc)]
  const [centreA, centreB] = [boxA ? middle(boxA) : a, boxB ? middle(boxB) : b]
  return [boxA ? border(from!, boxA, centreB) : a, boxB ? border(to!, boxB, centreA) : b]
}

/** Where the line from the middle of the shape to the target leaves the shape. */
function border(s: Shape, box: Box, target: Point): Point {
  const [cx, cy] = middle(box)
  const [dx, dy] = [target[0] - cx, target[1] - cy]
  if (!dx && !dy) return [cx, cy]
  const [rx, ry] = [box.w / 2 + 6, box.h / 2 + 6]
  const t =
    s.kind === 'ellipse' ? 1 / Math.hypot(dx / rx, dy / ry)
    : s.kind === 'diamond' ? 1 / (Math.abs(dx) / rx + Math.abs(dy) / ry)
    : 1 / Math.max(Math.abs(dx) / rx, Math.abs(dy) / ry)
  return t >= 1 ? [cx, cy] : [cx + dx * t, cy + dy * t]
}

const penBoxes = new WeakMap<number[], Box>()

export function bounds(s: Shape, doc: Pick<Doc, 'get'>): Box {
  if (s.kind === 'arrow') {
    const [[x1, y1], [x2, y2]] = arrowEnds(s, doc)
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1) }
  }
  if (s.kind === 'pen') {
    const points = s.points ?? []
    let box = penBoxes.get(points)
    if (!box) {
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity]
      for (let i = 0; i < points.length; i += 2) {
        x0 = Math.min(x0, points[i]!)
        x1 = Math.max(x1, points[i]!)
        y0 = Math.min(y0, points[i + 1]!)
        y1 = Math.max(y1, points[i + 1]!)
      }
      box = points.length ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : { x: 0, y: 0, w: 0, h: 0 }
      penBoxes.set(points, box)
    }
    return { ...box, x: box.x + (s.x ?? 0), y: box.y + (s.y ?? 0) }
  }
  return { x: s.x ?? 0, y: s.y ?? 0, w: s.w ?? 0, h: s.h ?? 0 }
}

export function union(boxes: Box[]): Box | null {
  if (!boxes.length) return null
  const x = Math.min(...boxes.map((b) => b.x))
  const y = Math.min(...boxes.map((b) => b.y))
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y }
}

export const overlap = (a: Box, b: Box) => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h
export const grow = (b: Box, by: number): Box => ({ x: b.x - by, y: b.y - by, w: b.w + by * 2, h: b.h + by * 2 })
/** A box from two corners in any order. */
export const boxOf = (a: Point, b: Point): Box => ({
  x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]),
})

function toSegment([px, py]: Point, [ax, ay]: Point, [bx, by]: Point): number {
  const [dx, dy] = [bx - ax, by - ay]
  const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)))
  return Math.hypot(px - ax - t * dx, py - ay - t * dy)
}

export function hit(s: Shape, p: Point, doc: Pick<Doc, 'get'>, slack: number): boolean {
  if (!overlap(grow(bounds(s, doc), slack + 8), { x: p[0], y: p[1], w: 0, h: 0 })) return false
  if (s.kind === 'arrow') {
    const [a, b] = arrowEnds(s, doc)
    return toSegment(p, a, b) <= slack + 5
  }
  if (s.kind === 'pen') {
    const points = s.points ?? []
    const at: Point = [p[0] - (s.x ?? 0), p[1] - (s.y ?? 0)]
    const reach = slack + penWidth[s.size ?? 'm']
    for (let i = 0; i + 1 < points.length; i += 2) {
      const next = Math.min(i + 2, points.length - 2)
      if (toSegment(at, [points[i]!, points[i + 1]!], [points[next]!, points[next + 1]!]) <= reach) return true
    }
    return false
  }
  return overlap(grow(bounds(s, doc), slack), { x: p[0], y: p[1], w: 0, h: 0 })
}

/** Removes points that do not change the line (Ramer–Douglas–Peucker). */
export function simplify(points: number[], tolerance: number): number[] {
  const at = (i: number): Point => [points[i * 2]!, points[i * 2 + 1]!]
  const n = points.length / 2
  if (n < 3) return points
  const keep = new Set([0, n - 1])
  const stack: [number, number][] = [[0, n - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let [far, most] = [0, tolerance]
    for (let i = a + 1; i < b; i++) {
      const d = toSegment(at(i), at(a), at(b))
      if (d > most) [far, most] = [i, d]
    }
    if (far) {
      keep.add(far)
      stack.push([a, far], [far, b])
    }
  }
  return [...keep].sort((a, b) => a - b).flatMap(at)
}
