import type { Patch, Color, Kind } from '../board/doc'
import type { Hub } from './hub'
import { word } from './store'

const FRAME = 45
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** Guests for somebody who came alone. The same story as on the server (bots.go). */
export class Guests {
  private busy = new Set<string>()
  constructor(private hub: Hub) {}

  invite(board: string, key: string, x: number, y: number): boolean {
    if (this.busy.has(board)) return false
    this.busy.add(board)
    const meet = (name: string, hue: number, dx: number, dy: number, z: number) => new Guest(this.hub, board, key, name, hue, x + dx, y + dy, z)
    let noted = (_: string) => {}
    const site = new Promise<string>((done) => (noted = done))
    void Promise.allSettled([
      scheme(meet('Інженерка Соломія', 205, -60, 300, 1e6), x, y, noted),
      cat(meet('Художник Остап', 20, 900, -60, 2e6), x + 800, y + 360),
      review(meet('Редактор Тарас', 130, 400, 560, 3e6), x, y + 330, site),
    ]).then(() => this.busy.delete(board))
    return true
  }
}

async function scheme(g: Guest, x: number, y: number, noted: (id: string) => void) {
  const user = await g.box('ellipse', x, y + 20, 150, 90, 'violet', 'Ви')
  const site = await g.box('rect', x + 240, y, 170, 130, 'blue', 'Сервер')
  const base = await g.box('rect', x + 520, y + 20, 150, 90, 'green', 'База')
  await g.arrow(user, site, x + 150, y + 65, x + 240, y + 65)
  await g.arrow(site, base, x + 410, y + 65, x + 520, y + 65)
  noted(site)
  await g.glide(x + 300, y + 230, 900)
  g.leave()
}

async function review(g: Guest, x: number, y: number, noted: Promise<string>) {
  await g.glide(x + 40, y + 60, 1500)
  const first = await g.box('note', x, y, 170, 150, 'yellow', 'Зміни одразу видно всім')
  const second = await g.box('note', x + 200, y, 170, 150, 'orange', 'Можна й без мережі: потім усе зійдеться')
  const site = await noted
  // Tidies up: moves a note and repaints the box of somebody else.
  await g.glide(x + 280, y + 70, 600)
  await g.steps(900, async (t) => {
    ;[g.x, g.y] = [x + 280 + t * 110, y + 70 + t * 25]
    await g.change(second, { x: x + 200 + t * 110, y: y + t * 25 })
  })
  await g.glide(x + 320, y - 260, 900)
  await g.change(site, { color: 'red', filled: true })
  await wait(500)
  await g.change(first, { text: 'Зміни одразу видно всім!' })
  await g.glide(x + 200, y + 240, 700)
  g.leave()
}

async function cat(g: Guest, x: number, y: number) {
  await wait(800)
  const ring = (cx: number, cy: number, rx: number, ry: number, from: number, to: number, n: number) =>
    Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n).flatMap((a) => [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry])
  const pi = Math.PI
  const strokes: [Color, number[]][] = [
    ['orange', ring(x, y, 95, 80, -0.2, 2 * pi - 0.1, 44)],
    ['orange', [x - 84, y - 40, x - 88, y - 82, x - 82, y - 122, x - 58, y - 98, x - 36, y - 74]],
    ['orange', [x + 36, y - 74, x + 58, y - 98, x + 82, y - 122, x + 88, y - 82, x + 84, y - 40]],
    ['green', ring(x - 36, y - 14, 10, 14, 0, 2 * pi, 16)],
    ['green', ring(x + 36, y - 14, 10, 14, 0, 2 * pi, 16)],
    ['red', [x - 9, y + 14, x + 9, y + 14, x, y + 25, x - 9, y + 14]],
    ['ink', [...ring(x - 15, y + 26, 15, 14, pi, 0, 10), ...ring(x + 15, y + 26, 15, 14, pi, 0, 10)]],
    ['ink', [x - 60, y + 16, x - 100, y + 8, x - 138, y + 4]],
    ['ink', [x - 60, y + 28, x - 100, y + 32, x - 136, y + 40]],
    ['ink', [x + 60, y + 16, x + 100, y + 8, x + 138, y + 4]],
    ['ink', [x + 60, y + 28, x + 100, y + 32, x + 136, y + 40]],
  ]
  for (const [color, points] of strokes) await g.pen(color, points)
  await g.box('text', x - 70, y + 110, 200, 40, 'ink', 'Няв!')
  await g.glide(x + 160, y + 140, 700)
  g.leave()
}

class Guest {
  private id = `guest-${word(8)}`
  constructor(private hub: Hub, private board: string, private key: string, private name: string, private hue: number, public x: number, public y: number, private z: number) {}

  async box(kind: Kind, x: number, y: number, w: number, h: number, color: Color, text: string): Promise<string> {
    await this.glide(x, y, 500)
    const id = `g${word(10)}`
    const shape: Patch = { kind, x, y, w, h, color, text: '', z: this.z++ }
    await this.steps(450, (t) => {
      ;[this.x, this.y] = [x + w * t, y + h * t]
      this.show(kind, { ...shape, w: Math.max(1, w * t), h: Math.max(1, h * t) })
    })
    await this.change(id, shape)
    for (let i = 4; i < text.length + 4; i += 4) {
      await wait(110)
      await this.change(id, { text: text.slice(0, i) })
    }
    return id
  }
  async arrow(from: string, to: string, x: number, y: number, x2: number, y2: number) {
    await this.glide(x, y, 350)
    const shape: Patch = { kind: 'arrow', x, y, color: 'ink', z: this.z++ }
    await this.steps(350, (t) => {
      ;[this.x, this.y] = [x + (x2 - x) * t, y + (y2 - y) * t]
      this.show('arrow', { ...shape, x2: this.x, y2: this.y })
    })
    await this.change(`g${word(10)}`, { ...shape, x2, y2, from, to })
  }
  async pen(color: Color, p: number[]) {
    await this.glide(p[0]!, p[1]!, 220)
    // More points between the given ones, so that the line is not angular.
    const line: number[] = []
    for (let i = 0; i + 3 < p.length; i += 2) {
      const [x, y, nx, ny] = p.slice(i, i + 4) as [number, number, number, number]
      const n = Math.max(1, Math.floor(Math.hypot(nx - x, ny - y) / 9))
      for (let k = 0; k < n; k++) line.push(Math.round(x + ((nx - x) * k) / n), Math.round(y + ((ny - y) * k) / n))
    }
    line.push(Math.round(p.at(-2)!), Math.round(p.at(-1)!))
    const shape: Patch = { kind: 'pen', color, size: 'm', x: 0, y: 0, z: this.z++ }
    for (let i = 4; i <= line.length; i += 4) {
      ;[this.x, this.y] = [line[i - 2]!, line[i - 1]!]
      this.show('pen', { ...shape, points: line.slice(0, i) })
      await wait(FRAME)
    }
    await this.change(`g${word(10)}`, { ...shape, points: line })
  }
  async glide(x: number, y: number, ms: number) {
    const [x0, y0] = [this.x, this.y]
    await this.steps(ms, (t) => {
      ;[this.x, this.y] = [x0 + (x - x0) * t, y0 + (y - y0) * t]
      this.show('select')
    })
  }
  /** Calls step with t from 0 to 1, slower at both ends, as a hand moves. */
  async steps(ms: number, step: (t: number) => unknown) {
    const n = Math.max(2, Math.floor(ms / FRAME))
    for (let i = 1; i <= n; i++) {
      const t = i / n
      await step(t * t * (3 - 2 * t))
      await wait(FRAME)
    }
  }
  private show(tool: string, draft?: Patch) {
    this.hub.show(this.board, { t: 'here', id: this.id, name: this.name, hue: this.hue, x: this.x, y: this.y, tool, draft } as { id: string })
  }
  leave() { this.hub.show(this.board, { t: 'gone', id: this.id } as { id: string }) }
  async change(shape: string, set: Patch) {
    await this.hub.draw(this.board, this.key, this.name, [{ actor: this.id, clock: (await this.hub.store.clock(this.board)) + 1, shape, set }])
  }
}
