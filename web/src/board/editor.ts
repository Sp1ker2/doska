import cyrillic from '@fontsource/neucha/files/neucha-cyrillic-400-normal.woff2?url'
import latin from '@fontsource/neucha/files/neucha-latin-400-normal.woff2?url'
import { randomId, type Person } from './sync'
import { drawBoard, drawPointer, drawShape, type Camera, type Look } from './draw'
import { arrowEnds, bounds, boxOf, grow, hit, overlap, simplify, union, type Box, type Point } from './geometry'
import type { Color, Doc, Kind, Patch, Shape, Size } from './doc'
import { svg } from './svg'
import { Undo } from './undo'

export type Tool = 'select' | 'hand' | 'eraser' | Kind

export interface Host {
  doc: Doc
  actor: string
  change(shape: string, set: Patch): void
  here(at: { x: number; y: number; tool: string; draft?: Patch | null }): void
  /** Something the interface shows has changed: selection, tool, zoom, undo. */
  updated(): void
  edit(shape: Shape): void
}

type Action =
  | { do: 'pan'; from: Point; camera: Camera }
  | { do: 'draw'; start: Point; draft: Shape }
  | { do: 'pen'; draft: Shape; points: number[] }
  | { do: 'move'; from: Point; shapes: { id: string; at: Patch }[] }
  | { do: 'resize'; id: string; corner: Point }
  | { do: 'end'; id: string; end: 'start' | 'finish' }
  | { do: 'frame'; start: Point; now: Point; keep: Set<string> }
  | { do: 'erase' }

const MIN_ZOOM = 0.1
const MAX_ZOOM = 4

interface Remote extends Person { sx: number; sy: number; seen: number }

/** Turns the hands of one person into changes of the board, and draws it all. */
export class Editor {
  camera: Camera = { x: 0, y: 0, zoom: 1 }
  tool: Tool = 'select'
  color: Color = 'ink'
  size: Size = 's'
  selection = new Set<string>()
  canDraw = false
  editing: string | null = null
  undo: Undo
  /** When set, the board is shown as it was, and nothing can be changed. */
  past: Doc | null = null
  readonly people = new Map<string, Remote>()

  private ctx: CanvasRenderingContext2D
  private action: Action | null = null
  private pointers = new Map<number, Point>()
  private pinch: { distance: number; middle: Point; camera: Camera } | null = null
  private space = false
  private dirty = true
  private frame = 0
  private stop = new AbortController()
  private resize: ResizeObserver
  private pointer: Point = [0, 0]
  private told = 0
  private topZ = 0

  constructor(private canvas: HTMLCanvasElement, private host: Host, private look: Look) {
    this.ctx = canvas.getContext('2d')!
    this.undo = new Undo(host.doc, host.actor, (shape, set) => host.change(shape, set))
    this.resize = new ResizeObserver(() => this.redraw())
    this.resize.observe(canvas)
    this.listen()
    document.fonts?.load('20px Neucha', 'Доска').then(() => this.redraw(), () => {})
    const loop = (now: number) => {
      this.frame = requestAnimationFrame(loop)
      const moving = this.movePeople(now)
      if (this.dirty || moving) this.paint()
    }
    this.frame = requestAnimationFrame(loop)
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    this.resize.disconnect()
    this.stop.abort()
  }

  redraw() { this.dirty = true }
  setLook(look: Look) { this.look = look; this.redraw() }
  private get doc() { return this.past ?? this.host.doc }
  private get writable() { return this.canDraw && !this.past }

  // --- people

  meet(p: Person) {
    const now = performance.now()
    const known = this.people.get(p.id)
    if (known) Object.assign(known, p, { draft: p.draft ?? null, seen: now })
    else this.people.set(p.id, { ...p, sx: p.x, sy: p.y, seen: now })
    if (!known) this.host.updated()
    this.redraw()
  }

  part(id: string) {
    if (this.people.delete(id)) this.host.updated()
    this.redraw()
  }

  private movePeople(now: number): boolean {
    let moving = false
    for (const p of this.people.values()) {
      if (now - p.seen > 15_000) this.part(p.id)
      const [dx, dy] = [p.x - p.sx, p.y - p.sy]
      if (Math.abs(dx) + Math.abs(dy) < 0.3) continue
      p.sx += dx * 0.35
      p.sy += dy * 0.35
      moving = true
    }
    return moving
  }

  private tell(draft?: Patch | null, force = false) {
    const now = performance.now()
    if (!force && now - this.told < 45) return
    this.told = now
    const [x, y] = this.pointer
    this.host.here({ x: Math.round(x), y: Math.round(y), tool: this.tool, draft })
  }
  /** Shows others that we are still here, though the pointer does not move. */
  beat() { this.tell(undefined, performance.now() - this.told > 4000) }

  // --- what the interface can ask for

  setTool(tool: Tool) {
    this.tool = tool
    if (tool !== 'select') this.selection.clear()
    this.action = null
    this.updateCursor()
    this.changedView()
  }

  selected(): Shape[] {
    return [...this.selection].map((id) => this.doc.get(id)).filter((s) => s !== undefined)
  }

  style(set: Patch) {
    if (set.color) this.color = set.color
    if (set.size) this.size = set.size
    if (this.writable) this.step(() => this.selected().forEach((s) => this.undo.set(s.id, set)))
    this.changedView()
  }

  remove() {
    if (!this.writable) return
    this.step(() => this.selected().forEach((s) => this.undo.set(s.id, { gone: true })))
    this.selection.clear()
    this.changedView()
  }

  reorder(up: boolean) {
    const list = this.doc.list()
    const edge = up ? (list.at(-1)?.z ?? 0) : (list[0]?.z ?? 0)
    this.step(() => this.selected().forEach((s, i) => this.undo.set(s.id, { z: up ? edge + 1 + i : edge - 1 - i })))
  }

  duplicate(shapes = this.selected(), shift: Point = [24, 24]) {
    if (!this.writable || !shapes.length) return
    const names = new Map(shapes.map((s) => [s.id, randomId()]))
    this.selection = new Set(names.values())
    this.step(() => shapes.forEach((s) => {
      const { id, ...props } = s
      this.undo.set(names.get(id)!, { ...props, ...this.shifted(s, shift), z: this.nextZ(), from: names.get(s.from ?? '') ?? '', to: names.get(s.to ?? '') ?? '' })
    }))
    this.changedView()
  }

  /** Puts shapes from a file to the right of what is already there. One step of undo. */
  insert(shapes: Shape[]) {
    const all = new Map(shapes.map((s) => [s.id, s]))
    const [old, box] = [this.content(), union(shapes.map((s) => bounds(s, all)))]
    if (!box) return
    this.duplicate(shapes, old ? [Math.round(old.x + old.w + 120 - box.x), Math.round(old.y - box.y)] : [0, 0])
    this.fit()
  }

  step(action: () => void) {
    this.undo.begin()
    action()
    this.undo.end()
    this.changedView()
  }

  /** Brings the board back to how it is shown in the past. One step of undo. */
  restore(past: Doc) {
    const now = this.host.doc
    this.step(() => {
      for (const s of now.list()) if (!past.get(s.id)) this.undo.set(s.id, { gone: true })
      for (const s of past.list()) {
        const current = now.raw(s.id) as Record<string, unknown> | undefined
        const set = Object.fromEntries(Object.entries(s).filter(([p, v]) => p !== 'id' && JSON.stringify(current?.[p]) !== JSON.stringify(v)))
        if (current?.gone) set.gone = false
        if (Object.keys(set).length) this.undo.set(s.id, set)
      }
    })
  }

  zoomBy(k: number, at: Point = [this.canvas.clientWidth / 2, this.canvas.clientHeight / 2]) {
    const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, this.camera.zoom * k))
    const [x, y] = this.toBoard(at)
    this.camera = { zoom, x: x - at[0] / zoom, y: y - at[1] / zoom }
    this.changedView()
  }

  fit(box: Box | null = union(this.doc.list().map((s) => bounds(s, this.doc)))) {
    const { clientWidth: w, clientHeight: h } = this.canvas
    if (!box || !w) return
    const zoom = Math.max(MIN_ZOOM, Math.min(1.4, (w - 120) / (box.w + 1), (h - 260) / (box.h + 1)))
    this.camera = { zoom, x: box.x + box.w / 2 - w / 2 / zoom, y: box.y + box.h / 2 - h / 2 / zoom }
    this.changedView()
  }

  content() { return union(this.doc.list().map((s) => bounds(s, this.doc))) }
  view(): Box {
    return { x: this.camera.x, y: this.camera.y, w: this.canvas.clientWidth / this.camera.zoom, h: this.canvas.clientHeight / this.camera.zoom }
  }
  toScreen([x, y]: Point): Point { return [(x - this.camera.x) * this.camera.zoom, (y - this.camera.y) * this.camera.zoom] }
  toBoard([x, y]: Point): Point { return [x / this.camera.zoom + this.camera.x, y / this.camera.zoom + this.camera.y] }

  private changedView() {
    this.redraw()
    this.host.updated()
  }

  private nextZ() {
    this.topZ = Math.max(this.topZ, this.host.doc.list().at(-1)?.z ?? 0) + 1
    return this.topZ
  }

  private shifted(s: Shape, [dx, dy]: Point): Patch {
    const at: Patch = { x: Math.round((s.x ?? 0) + dx), y: Math.round((s.y ?? 0) + dy) }
    if (s.kind === 'arrow') Object.assign(at, { x2: Math.round((s.x2 ?? 0) + dx), y2: Math.round((s.y2 ?? 0) + dy) })
    return at
  }

  private top(p: Point, test: (s: Shape) => boolean = () => true): Shape | undefined {
    return this.doc.list().findLast((s) => test(s) && hit(s, p, this.doc, 6 / this.camera.zoom))
  }
  private anchor(p: Point, except?: string) {
    return this.top(p, (s) => s.kind !== 'pen' && s.kind !== 'arrow' && s.id !== except)
  }

  // --- hands

  private down(p: Point, shift: boolean) {
    this.pointer = p
    const near = 10 / this.camera.zoom
    const only = this.selection.size === 1 ? this.selected()[0] : undefined
    if (this.tool === 'hand' || !this.writable) {
      this.action = { do: 'pan', from: this.toScreen(p), camera: { ...this.camera } }
      return
    }
    if (this.tool === 'eraser') {
      this.undo.begin()
      this.action = { do: 'erase' }
      this.erase(p)
      return
    }
    if (this.tool === 'select') {
      if (only?.kind === 'arrow') {
        const [a, b] = arrowEnds(only, this.doc)
        for (const [end, at] of [['start', a], ['finish', b]] as const) {
          if (Math.hypot(at[0] - p[0], at[1] - p[1]) < near * 1.3) {
            this.undo.begin()
            this.action = { do: 'end', id: only.id, end }
            return
          }
        }
      } else if (only && only.kind !== 'pen') {
        const b = grow(bounds(only, this.doc), 6)
        const corners: [Point, Point][] = [
          [[b.x, b.y], [b.x + b.w, b.y + b.h]], [[b.x + b.w, b.y], [b.x, b.y + b.h]],
          [[b.x + b.w, b.y + b.h], [b.x, b.y]], [[b.x, b.y + b.h], [b.x + b.w, b.y]],
        ]
        const grabbed = corners.find(([c]) => Math.hypot(c[0] - p[0], c[1] - p[1]) < near)
        if (grabbed) {
          const [, [ox, oy]] = grabbed
          this.undo.begin()
          this.action = { do: 'resize', id: only.id, corner: [ox + (ox > b.x ? -6 : 6), oy + (oy > b.y ? -6 : 6)] }
          return
        }
      }
      const s = this.top(p)
      if (!s) {
        const keep = shift ? new Set(this.selection) : new Set<string>()
        this.selection = new Set(keep)
        this.action = { do: 'frame', start: p, now: p, keep }
      } else {
        if (shift && this.selection.has(s.id)) this.selection.delete(s.id)
        else if (!this.selection.has(s.id)) this.selection = new Set(shift ? [...this.selection, s.id] : [s.id])
        this.undo.begin()
        this.action = { do: 'move', from: p, shapes: this.selected().map((o) => ({ id: o.id, at: { x: o.x, y: o.y, x2: o.x2, y2: o.y2 } })) }
      }
      this.changedView()
      return
    }
    const base = { id: randomId(), color: this.color, size: this.size, z: this.nextZ() }
    if (this.tool === 'pen') {
      const points = [round(p[0]), round(p[1])]
      this.action = { do: 'pen', points, draft: { ...base, kind: 'pen', x: 0, y: 0, points } }
    } else {
      const draft: Shape = { ...base, kind: this.tool, x: round(p[0]), y: round(p[1]), text: '' }
      if (this.tool === 'arrow') Object.assign(draft, { x2: draft.x, y2: draft.y, text: undefined, from: this.anchor(p)?.id ?? '', to: '' })
      else Object.assign(draft, { w: 1, h: 1 })
      if (this.tool === 'note' && this.color === 'ink') draft.color = 'yellow'
      this.action = { do: 'draw', start: p, draft }
    }
    this.redraw()
  }

  private move(p: Point, shift: boolean) {
    this.pointer = p
    const a = this.action
    switch (a?.do) {
      case 'pan': {
        const [x, y] = this.toScreen(p)
        this.camera = { ...a.camera, x: a.camera.x - (x - a.from[0]) / a.camera.zoom, y: a.camera.y - (y - a.from[1]) / a.camera.zoom }
        this.pointer = this.toBoard([x, y])
        this.changedView()
        break
      }
      case 'pen': {
        const n = a.points.length
        const at = [round(p[0]), round(p[1])] as const
        if (Math.hypot(at[0] - a.points[n - 2]!, at[1] - a.points[n - 1]!) >= 1.5 / this.camera.zoom && n < 7900) a.points.push(...at)
        a.draft = { ...a.draft, points: [...a.points] }
        break
      }
      case 'draw':
        if (a.draft.kind === 'arrow') {
          a.draft = { ...a.draft, x2: round(p[0]), y2: round(p[1]), to: this.anchor(p, a.draft.from)?.id ?? '' }
        } else {
          let end = p
          if (shift) {
            const side = Math.max(Math.abs(p[0] - a.start[0]), Math.abs(p[1] - a.start[1]))
            end = [a.start[0] + side * Math.sign(p[0] - a.start[0] || 1), a.start[1] + side * Math.sign(p[1] - a.start[1] || 1)]
          }
          a.draft = { ...a.draft, ...rounded(boxOf(a.start, end)) }
        }
        break
      case 'move': {
        const by: Point = [p[0] - a.from[0], p[1] - a.from[1]]
        for (const { id, at } of a.shapes) {
          const s = this.doc.get(id)
          if (!s) continue // erased by somebody while we were moving it
          const next = this.shifted({ ...s, ...at } as Shape, by)
          if (next.x !== s.x || next.y !== s.y) this.undo.set(id, next)
        }
        break
      }
      case 'resize': {
        const s = this.doc.get(a.id)
        const box = boxOf(a.corner, p)
        if (s) this.undo.set(a.id, rounded({ ...box, w: Math.max(20, box.w), h: Math.max(20, box.h) }))
        break
      }
      case 'end': {
        const s = this.doc.get(a.id)
        const other = a.end === 'start' ? s?.to : s?.from
        const tie = this.anchor(p, other || undefined)?.id ?? ''
        const [x, y] = [round(p[0]), round(p[1])]
        if (s) this.undo.set(a.id, a.end === 'start' ? { x, y, from: tie } : { x2: x, y2: y, to: tie })
        break
      }
      case 'frame': {
        a.now = p
        const box = boxOf(a.start, p)
        this.selection = new Set([...a.keep, ...this.doc.list().filter((s) => overlap(bounds(s, this.doc), box)).map((s) => s.id)])
        this.host.updated()
        break
      }
      case 'erase':
        this.erase(p)
    }
    if (a) this.redraw()
    else this.updateCursor()
    this.tell(a && 'draft' in a ? strip(a.draft) : undefined)
  }

  private up() {
    const a = this.action
    this.action = null
    if (!a) return
    if (a.do === 'pen') {
      this.undo.set(a.draft.id, { ...strip(a.draft), points: simplify(a.points, 0.7 / this.camera.zoom).map(round) })
    } else if (a.do === 'draw') {
      let s = a.draft
      const small = s.kind === 'arrow' ? Math.hypot(s.x2! - s.x!, s.y2! - s.y!) < 8 : s.w! < 8 && s.h! < 8
      if (small && s.kind === 'arrow') return this.changedView()
      // A click without dragging gives a shape of the usual size.
      if (small || s.kind === 'text') {
        const [w, h] = s.kind === 'note' ? [170, 150] : s.kind === 'text' ? [Math.max(240, s.w!), 40] : [170, 110]
        s = { ...s, w, h, ...(small && s.kind !== 'text' && { x: s.x! - w / 2, y: s.y! - h / 2 }) }
      }
      this.undo.set(s.id, strip(s))
      this.setTool('select')
      this.selection = new Set([s.id])
      if (s.kind !== 'arrow') this.host.edit(this.doc.get(s.id)!)
    }
    this.undo.end()
    this.tell(null, true)
    this.changedView()
  }

  private cancel() {
    this.action = null
    this.undo.end()
    this.tell(null, true)
    this.changedView()
  }

  private erase(p: Point) {
    const s = this.top(p)
    if (s) this.undo.set(s.id, { gone: true })
  }

  private updateCursor() {
    const { style } = this.canvas
    if (this.tool === 'hand' || this.space || !this.writable) style.cursor = this.action ? 'grabbing' : 'grab'
    else if (this.tool === 'select') style.cursor = this.top(this.pointer) ? 'move' : 'default'
    else style.cursor = 'crosshair'
  }

  private listen() {
    const { canvas } = this
    const on = { signal: this.stop.signal }
    const at = (e: MouseEvent): Point => {
      const box = canvas.getBoundingClientRect()
      return [e.clientX - box.left, e.clientY - box.top]
    }
    canvas.addEventListener('pointerdown', (e) => {
      ;(document.activeElement as HTMLElement | null)?.blur()
      canvas.setPointerCapture(e.pointerId)
      this.pointers.set(e.pointerId, at(e))
      if (this.pointers.size === 2) {
        this.cancel()
        const [a, b] = [...this.pointers.values()] as [Point, Point]
        this.pinch = { distance: Math.hypot(a[0] - b[0], a[1] - b[1]), middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], camera: { ...this.camera } }
        return
      }
      if (e.button === 1 || this.space) this.action = { do: 'pan', from: at(e), camera: { ...this.camera } }
      else if (e.button === 0) this.down(this.toBoard(at(e)), e.shiftKey)
      this.updateCursor()
    }, on)
    canvas.addEventListener('pointermove', (e) => {
      if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, at(e))
      if (this.pinch && this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()] as [Point, Point]
        const { camera, distance, middle } = this.pinch
        const zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (camera.zoom * Math.hypot(a[0] - b[0], a[1] - b[1])) / distance))
        const now: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        this.camera = { zoom, x: middle[0] / camera.zoom + camera.x - now[0] / zoom, y: middle[1] / camera.zoom + camera.y - now[1] / zoom }
        this.changedView()
        return
      }
      // A fast pen gives several points between two frames.
      const events = this.action?.do === 'pen' ? e.getCoalescedEvents?.() ?? [] : []
      for (const each of events.length ? events : [e]) this.move(this.toBoard(at(each)), e.shiftKey)
    }, on)
    const up = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId)
      if (this.pinch) {
        if (!this.pointers.size) this.pinch = null
        return
      }
      if (e.type === 'pointercancel') this.cancel()
      else this.up()
      this.updateCursor()
    }
    canvas.addEventListener('pointerup', up, on)
    canvas.addEventListener('pointercancel', up, on)
    canvas.addEventListener('dblclick', (e) => {
      const s = this.top(this.toBoard(at(e)))
      if (s && this.writable && s.kind !== 'pen' && s.kind !== 'arrow') this.host.edit(s)
    }, on)
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault()
      if (e.ctrlKey || e.metaKey) this.zoomBy(Math.exp(-e.deltaY * (e.deltaMode ? 0.05 : 0.008)), at(e))
      else {
        const k = (e.deltaMode ? 20 : 1) / this.camera.zoom
        this.camera = { ...this.camera, x: this.camera.x + e.deltaX * k, y: this.camera.y + e.deltaY * k }
        this.changedView()
      }
    }, { ...on, passive: false })
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), on)
    addEventListener('keydown', (e) => this.key(e), on)
    addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.space = false
        this.updateCursor()
      }
    }, on)
  }

  private clipboard: Shape[] = []

  private key(e: KeyboardEvent) {
    const target = e.target as HTMLElement
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || document.querySelector('dialog[open]')) return
    if (e.code === 'Space' && target.tagName !== 'BUTTON') {
      this.space = true
      this.updateCursor()
      return e.preventDefault()
    }
    if (e.ctrlKey || e.metaKey) {
      // By the place on the keyboard: works in the Russian layout too.
      const actions: Record<string, () => void> = {
        KeyZ: () => (e.shiftKey ? this.undo.redo() : this.undo.undo()),
        KeyY: () => this.undo.redo(),
        KeyD: () => this.duplicate(),
        KeyA: () => {
          this.setTool('select')
          this.selection = new Set(this.doc.list().map((s) => s.id))
        },
        KeyC: () => (this.clipboard = this.selected()),
        KeyV: () => {
          this.duplicate(this.clipboard)
          this.clipboard = this.selected()
        },
        Digit0: () => this.fit(),
      }
      const action = actions[e.code]
      if (!action || (!this.writable && e.code !== 'Digit0')) return
      action()
      this.changedView()
      return e.preventDefault()
    }
    const tools: Record<string, Tool> = {
      KeyV: 'select', KeyH: 'hand', KeyP: 'pen', KeyR: 'rect', KeyO: 'ellipse', KeyD: 'diamond', KeyA: 'arrow', KeyN: 'note', KeyT: 'text', KeyE: 'eraser',
    }
    if (tools[e.code] && !e.altKey && this.writable) this.setTool(tools[e.code]!)
    else if (e.code === 'Delete' || e.code === 'Backspace') this.remove()
    else if (e.code === 'Escape') {
      this.selection.clear()
      this.setTool('select')
    } else if (e.code.startsWith('Arrow') && this.selection.size && this.writable) {
      const by = e.shiftKey ? 32 : 4
      const [dx, dy] = { ArrowLeft: [-by, 0], ArrowRight: [by, 0], ArrowUp: [0, -by], ArrowDown: [0, by] }[e.code] as Point
      this.step(() => this.selected().forEach((s) => this.undo.set(s.id, this.shifted(s, [dx, dy]))))
      e.preventDefault()
    }
  }

  // --- picture

  private paint() {
    this.dirty = false
    const { canvas, ctx, camera, look, doc } = this
    const ratio = Math.min(devicePixelRatio || 1, 2)
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w) return
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio)
      canvas.height = Math.round(h * ratio)
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    drawBoard(ctx, w, h, camera, look)
    const world = () => ctx.setTransform(ratio * camera.zoom, 0, 0, ratio * camera.zoom, -camera.x * camera.zoom * ratio, -camera.y * camera.zoom * ratio)
    world()
    const view = grow(this.view(), 30)
    for (const s of doc.list()) if (overlap(bounds(s, doc), view)) drawShape(ctx, s, doc, look, s.id === this.editing)
    if (!this.past) {
      for (const p of this.people.values()) if (p.draft?.kind) drawShape(ctx, { ...p.draft, id: p.id } as Shape, doc, look)
      const a = this.action
      if (a && 'draft' in a) drawShape(ctx, a.draft, doc, look)
      this.paintSelection(ctx)
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    if (!this.past) {
      for (const p of this.people.values()) {
        const [x, y] = this.toScreen([p.sx, p.sy])
        if (x > -20 && y > -20 && x < w && y < h) drawPointer(ctx, x, y, p.name, p.hue, look)
      }
    }
  }

  private paintSelection(ctx: CanvasRenderingContext2D) {
    const px = 1 / this.camera.zoom
    ctx.strokeStyle = this.look.accent
    ctx.lineWidth = 1.5 * px
    const chosen = this.selected()
    const handle = (x: number, y: number) => {
      ctx.fillStyle = this.look.board
      ctx.beginPath()
      ctx.arc(x, y, 5 * px, 0, 7)
      ctx.fill()
      ctx.stroke()
    }
    for (const s of chosen) {
      if (s.kind === 'arrow') {
        for (const [x, y] of arrowEnds(s, this.doc)) handle(x, y)
        continue
      }
      const b = grow(bounds(s, this.doc), 6)
      ctx.strokeRect(b.x, b.y, b.w, b.h)
      if (chosen.length === 1 && s.kind !== 'pen') for (const [x, y] of [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]] as const) handle(x, y)
    }
    if (this.action?.do === 'frame') {
      const b = boxOf(this.action.start, this.action.now)
      ctx.globalAlpha = 0.12
      ctx.fillStyle = this.look.accent
      ctx.fillRect(b.x, b.y, b.w, b.h)
      ctx.globalAlpha = 1
      ctx.strokeRect(b.x, b.y, b.w, b.h)
    }
  }

  /** The same picture in lines and not in dots. */
  async exportLines(): Promise<Blob | null> {
    const box = this.content()
    if (!box) return null
    // The letters go with the file: nobody has this font.
    const fonts = await Promise.all([cyrillic, latin].map(readData)).catch(() => [])
    return new Blob([svg(this.doc, grow(box, 40), this.look, document.createElement('canvas').getContext('2d')!, fonts)], { type: 'image/svg+xml' })
  }

  /** The whole board as a picture. */
  async export(): Promise<Blob | null> {
    const box = this.content()
    if (!box) return null
    const area = grow(box, 40)
    const scale = Math.min(2, 8000 / Math.max(area.w, area.h))
    const out = document.createElement('canvas')
    out.width = Math.ceil(area.w * scale)
    out.height = Math.ceil(area.h * scale)
    const ctx = out.getContext('2d')!
    ctx.fillStyle = this.look.board
    ctx.fillRect(0, 0, out.width, out.height)
    ctx.setTransform(scale, 0, 0, scale, -area.x * scale, -area.y * scale)
    for (const s of this.doc.list()) drawShape(ctx, s, this.doc, this.look)
    return new Promise((resolve) => out.toBlob(resolve))
  }
}

async function readData(url: string): Promise<string> {
  const answer = await fetch(url)
  if (!answer.ok) throw new Error(String(answer.status))
  const bytes = new Uint8Array(await answer.arrayBuffer())
  return `data:font/woff2;base64,${btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))}`
}
const round = (n: number) => Math.round(n * 10) / 10
const rounded = (b: Box): Box => ({ x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) })
function strip({ id: _, ...props }: Shape): Patch {
  return Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined)) as Patch
}
