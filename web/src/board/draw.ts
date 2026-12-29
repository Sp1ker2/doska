import type { Color, Doc, Shape } from './doc'
import { arrowEnds, bounds, fontSize, penWidth, type Box, type Point } from './geometry'

export interface Look {
  dark: boolean
  board: string
  dot: string
  accent: string
  colors: Record<Color, string>
  notes: Record<Color, string>
  noteInk: string
}

/** By day a whiteboard with markers, by night a school board with chalk. */
export const whiteboard: Look = {
  dark: false, board: '#fafcfd', dot: '#d3dde2', accent: '#0b6bcb',
  colors: { ink: '#22282e', red: '#d3362d', orange: '#dd6f0a', yellow: '#c99700', green: '#25864a', blue: '#1f63c6', violet: '#7a3fb8' },
  notes: { ink: '#e3e8eb', red: '#ffc9c2', orange: '#ffd6a8', yellow: '#ffec8f', green: '#c4ecbf', blue: '#c3dffb', violet: '#e1d0f8' },
  noteInk: '#22282e',
}
export const blackboard: Look = {
  dark: true, board: '#22403a', dot: '#33564f', accent: '#ffd977',
  colors: { ink: '#f4f2e6', red: '#ff9d92', orange: '#ffba78', yellow: '#ffe37a', green: '#a8e2a0', blue: '#9fd0ff', violet: '#d9b8ff' },
  notes: { ink: '#d9d7cb', red: '#f0a79d', orange: '#f0bd86', yellow: '#eed979', green: '#acd3a4', blue: '#a5c8e6', violet: '#cdb4e8' },
  noteInk: '#1d2b28',
}

export const font = (size: number) => `${size}px Neucha, cursive`

/** The same "random" lines for everybody: the seed is the id of the shape. */
function random(id: string) {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return ((h ^= h >>> 16) >>> 0) / 4294967296
  }
}
type Random = ReturnType<typeof random>

/** What a line is drawn with: a path of the canvas or of an SVG file. */
export type Pen = Pick<Path2D, 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'ellipse' | 'closePath'>

/** A line as a hand draws it: slightly bent and not exactly to the point. */
function line(path: Pen, [x1, y1]: Point, [x2, y2]: Point, r: Random, loose = 1) {
  const long = Math.hypot(x2 - x1, y2 - y1)
  const off = Math.min(3.2, long / 40 + 0.6) * loose
  const j = () => (r() - 0.5) * 2 * off
  path.moveTo(x1 + j() * 0.6, y1 + j() * 0.6)
  path.quadraticCurveTo((x1 + x2) / 2 + j() * 1.6, (y1 + y2) / 2 + j() * 1.6, x2 + j() * 0.6, y2 + j() * 0.6)
}

function corners(s: Shape, b: Box): Point[] {
  if (s.kind === 'diamond') return [[b.x + b.w / 2, b.y], [b.x + b.w, b.y + b.h / 2], [b.x + b.w / 2, b.y + b.h], [b.x, b.y + b.h / 2]]
  return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]]
}

export function outline<P extends Pen>(path: P, s: Shape, b: Box): P {
  const r = random(s.id)
  for (let pass = 0; pass < 2; pass++) {
    if (s.kind === 'ellipse') {
      const [cx, cy, rx, ry] = [b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2]
      const start = r() * 6.28
      const wave = Math.min(3, Math.min(rx, ry) / 14)
      const [p1, p2] = [r() * 6.28, r() * 6.28]
      for (let i = 0; i <= 40; i++) {
        const a = start + (i / 40) * 6.42 // slightly more than a full turn: the ends overlap
        const k = wave * (Math.sin(a + p1) * 0.6 + Math.sin(a * 2 + p2) * 0.4)
        const [x, y] = [cx + Math.cos(a) * (rx + k), cy + Math.sin(a) * (ry + k)]
        if (i) path.lineTo(x, y)
        else path.moveTo(x, y)
      }
    } else {
      const c = corners(s, b)
      c.forEach((p, i) => line(path, p, c[(i + 1) % 4]!, r))
    }
  }
  return path
}

/** Shading with slanted strokes. Clipped by the shape. */
export function hatching<P extends Pen>(path: P, s: Shape, b: Box): P {
  const r = random(s.id + 'fill')
  for (let d = 10; d < b.w + b.h; d += 13) {
    line(path, [b.x + Math.min(d, b.w), b.y + Math.max(0, d - b.w)], [b.x + Math.max(0, d - b.h), b.y + Math.min(d, b.h)], r, 0.8)
  }
  return path
}

export function clipPath<P extends Pen>(path: P, s: Shape, b: Box): P {
  if (s.kind === 'ellipse') path.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, 7)
  else {
    corners(s, b).forEach(([x, y], i) => (i ? path.lineTo(x, y) : path.moveTo(x, y)))
    path.closePath()
  }
  return path
}

export function stroke<P extends Pen>(path: P, points: number[]): P {
  const [x0, y0] = [points[0] ?? 0, points[1] ?? 0]
  path.moveTo(x0, y0)
  if (points.length <= 4) path.lineTo((points[2] ?? x0) + 0.1, points[3] ?? y0)
  for (let i = 2; i + 3 < points.length; i += 2) {
    const [x, y, nx, ny] = [points[i]!, points[i + 1]!, points[i + 2]!, points[i + 3]!]
    const last = i + 4 >= points.length
    path.quadraticCurveTo(x, y, last ? nx : (x + nx) / 2, last ? ny : (y + ny) / 2)
  }
  return path
}

export function arrow<P extends Pen>(path: P, s: Shape, a: Point, b: Point): P {
  const r = random(s.id)
  line(path, a, b, r)
  line(path, a, b, r)
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0])
  const head = Math.min(18, Math.hypot(b[0] - a[0], b[1] - a[1]) / 2)
  for (const side of [-0.48, 0.48]) line(path, b, [b[0] - Math.cos(angle + side) * head, b[1] - Math.sin(angle + side) * head], r, 0.6)
  return path
}

/** A piece of paper. Its lower corner is slightly curled. */
export function paper<P extends Pen>(path: P, b: Box): P {
  path.moveTo(b.x, b.y)
  path.lineTo(b.x + b.w, b.y)
  path.lineTo(b.x + b.w, b.y + b.h - 14)
  path.quadraticCurveTo(b.x + b.w - 4, b.y + b.h - 3, b.x + b.w - 20, b.y + b.h)
  path.lineTo(b.x, b.y + b.h)
  return path
}

/** Shapes are new objects after every change, so an old picture is never used by mistake. */
const paths = new WeakMap<Shape, { box: string; main: Path2D; fill?: Path2D; clip?: Path2D }>()

const chalks = new Map<string, CanvasPattern>()
/** Chalk leaves gaps in the line. */
function chalk(ctx: CanvasRenderingContext2D, color: string): CanvasPattern | string {
  let pattern = chalks.get(color)
  if (!pattern) {
    const tile = document.createElement('canvas')
    tile.width = tile.height = 128
    const g = tile.getContext('2d')
    if (!g) return color
    g.fillStyle = color
    g.fillRect(0, 0, 128, 128)
    const r = random(color)
    for (let i = 0; i < 2600; i++) {
      g.globalAlpha = r() * 0.8
      g.clearRect(r() * 128, r() * 128, 0.6 + r() * 1.1, 0.6 + r() * 1.1)
    }
    pattern = ctx.createPattern(tile, 'repeat')!
    chalks.set(color, pattern)
  }
  return pattern
}

const wrapped = new Map<string, string[]>()
export function wrap(ctx: CanvasRenderingContext2D, text: string, size: number, width: number): string[] {
  const key = `${size}|${Math.round(width)}|${text}`
  let lines = wrapped.get(key)
  if (lines) return lines
  ctx.font = font(size)
  lines = []
  for (const paragraph of text.split('\n')) {
    let current = ''
    for (const word of paragraph.split(' ')) {
      const next = current ? `${current} ${word}` : word
      if (current && ctx.measureText(next).width > width) {
        lines.push(current)
        current = word
      } else current = next
    }
    lines.push(current)
  }
  if (wrapped.size > 2000) wrapped.clear()
  wrapped.set(key, lines)
  return lines
}

export function drawShape(ctx: CanvasRenderingContext2D, s: Shape, doc: Pick<Doc, 'get'>, look: Look, hideText = false) {
  const color = look.colors[s.color ?? 'ink']
  const paint = look.dark ? chalk(ctx, color) : color
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.strokeStyle = paint
  ctx.lineWidth = penWidth[s.size ?? 's'] * 0.8

  if (s.kind === 'pen') {
    let cached = paths.get(s)
    if (!cached) paths.set(s, (cached = { box: '', main: stroke(new Path2D(), s.points ?? []) }))
    ctx.save()
    ctx.translate(s.x ?? 0, s.y ?? 0)
    ctx.lineWidth = penWidth[s.size ?? 'm']
    ctx.stroke(cached.main)
    ctx.restore()
    return
  }
  if (s.kind === 'arrow') {
    const [a, b] = arrowEnds(s, doc)
    const box = [...a, ...b].join()
    let cached = paths.get(s)
    if (cached?.box !== box) {
      const main = arrow(new Path2D(), s, a, b)
      paths.set(s, (cached = { box, main }))
    }
    ctx.stroke(cached.main)
    return
  }

  const b = bounds(s, doc)
  if (s.kind === 'note') {
    ctx.save()
    ctx.shadowColor = 'rgba(10,25,30,.28)'
    ctx.shadowBlur = 10
    ctx.shadowOffsetY = 4
    ctx.fillStyle = look.notes[s.color ?? 'yellow']
    ctx.fill(paper(new Path2D(), b))
    ctx.restore()
  } else if (s.kind !== 'text') {
    let cached = paths.get(s)
    if (!cached) {
      cached = { box: '', main: outline(new Path2D(), s, b) }
      if (s.filled) Object.assign(cached, { fill: hatching(new Path2D(), s, b), clip: clipPath(new Path2D(), s, b) })
      paths.set(s, cached)
    }
    if (cached.fill) {
      ctx.save()
      ctx.clip(cached.clip!)
      ctx.globalAlpha *= 0.45
      ctx.lineWidth = 2.4
      ctx.stroke(cached.fill)
      ctx.restore()
    }
    ctx.stroke(cached.main)
  }
  if (s.text && !hideText) drawText(ctx, s, b, s.kind === 'note' ? look.noteInk : color)
}

export function textLayout(ctx: CanvasRenderingContext2D, s: Shape, b: Box) {
  const pad = s.kind === 'text' ? 0 : s.kind === 'ellipse' || s.kind === 'diamond' ? Math.min(b.w * 0.16, 40) : 12
  const width = Math.max(20, b.w - pad * 2)
  let size: number = fontSize[s.size ?? (s.kind === 'text' ? 'm' : 's')]
  let lines = wrap(ctx, s.text ?? '', size, width)
  // A long text in a small box gets smaller instead of falling out.
  while (s.kind !== 'text' && size > 11 && lines.length * size * 1.12 > b.h - 12) lines = wrap(ctx, s.text ?? '', --size, width)
  return { pad, width, size, lines, height: lines.length * size * 1.12 }
}

function drawText(ctx: CanvasRenderingContext2D, s: Shape, b: Box, color: string) {
  const { size, lines, height } = textLayout(ctx, s, b)
  ctx.font = font(size)
  ctx.fillStyle = color
  ctx.textBaseline = 'middle'
  const left = s.kind === 'text'
  ctx.textAlign = left ? 'left' : 'center'
  const top = left ? b.y : b.y + (b.h - height) / 2
  lines.forEach((l, i) => ctx.fillText(l, left ? b.x : b.x + b.w / 2, top + (i + 0.5) * size * 1.12))
}

export interface Camera { x: number; y: number; zoom: number }

export function drawBoard(ctx: CanvasRenderingContext2D, width: number, height: number, camera: Camera, look: Look) {
  ctx.fillStyle = look.board
  ctx.fillRect(0, 0, width, height)
  let step = 32 * camera.zoom
  while (step < 18) step *= 4
  ctx.fillStyle = look.dot
  const size = Math.min(2, 1 + camera.zoom / 3)
  for (let x = -(camera.x * camera.zoom) % step; x < width; x += step) {
    for (let y = -(camera.y * camera.zoom) % step; y < height; y += step) ctx.fillRect(x, y, size, size)
  }
}

export function drawPointer(ctx: CanvasRenderingContext2D, x: number, y: number, name: string, hue: number, look: Look) {
  const color = look.dark ? `hsl(${hue} 85% 76%)` : `hsl(${hue} 72% 32%)`
  ctx.save()
  ctx.translate(x, y)
  ctx.fillStyle = color
  ctx.strokeStyle = look.board
  ctx.lineWidth = 2
  const arrow = new Path2D('M0 0 L5 17 L8.6 10.2 L16 8 Z')
  ctx.stroke(arrow)
  ctx.fill(arrow)
  ctx.font = '600 13px "Onest Variable", system-ui, sans-serif'
  const w = ctx.measureText(name).width + 14
  ctx.beginPath()
  ctx.roundRect(12, 17, w, 22, 6)
  ctx.fill()
  ctx.fillStyle = look.dark ? '#1b2624' : '#ffffff'
  ctx.textBaseline = 'middle'
  ctx.textAlign = 'left'
  ctx.fillText(name, 19, 28.5)
  ctx.restore()
}
