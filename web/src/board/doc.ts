/**
 * The board as data. Every property of every shape is a register that keeps
 * the value with the largest stamp: first the clock is compared, then the
 * actor. The order in which changes arrive does not matter, so people may draw
 * at once or without a connection and still get the same board.
 */

export type Kind = 'rect' | 'ellipse' | 'diamond' | 'note' | 'text' | 'pen' | 'arrow'
export type Color = 'ink' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'violet'
export type Size = 's' | 'm' | 'l'

export interface Props {
  kind: Kind
  color: Color
  size: Size
  x: number
  y: number
  w: number
  h: number
  x2: number
  y2: number
  z: number
  filled: boolean
  gone: boolean
  text: string
  from: string
  to: string
  points: number[]
}
const names: readonly string[] = ['kind', 'color', 'size', 'x', 'y', 'w', 'h', 'x2', 'y2', 'z', 'filled', 'gone', 'text', 'from', 'to', 'points'] satisfies (keyof Props)[]
export type Patch = Partial<Props>
export type Shape = Patch & { id: string; kind: Kind }

export interface Change {
  actor: string
  clock: number
  shape: string
  set: Patch
  seq?: number
  author?: string
  at?: string
}

export interface State {
  seq: number
  values: { s: string; p: string; v: unknown; c: number; a: string }[]
}

interface Register {
  value: unknown
  clock: number
  actor: string
}

export class Doc {
  clock = 0
  private registers = new Map<string, Map<string, Register>>()
  private shapes = new Map<string, Shape>()
  private sorted: Shape[] | null = null

  /** Returns true if something visible has changed. */
  merge(change: Change): boolean {
    this.clock = Math.max(this.clock, change.clock)
    let changed = false
    for (const [prop, value] of Object.entries(change.set)) {
      changed = this.put(change.shape, prop, value, change.clock, change.actor) || changed
    }
    return changed
  }

  load(state: State) {
    for (const r of state.values) {
      this.clock = Math.max(this.clock, r.c)
      this.put(r.s, r.p, r.v, r.c, r.a)
    }
  }

  save(seq: number): State {
    const values: State['values'] = []
    for (const [s, registers] of this.registers) {
      for (const [p, r] of registers) values.push({ s, p, v: r.value, c: r.clock, a: r.actor })
    }
    return { seq, values }
  }

  private put(id: string, prop: string, value: unknown, clock: number, actor: string): boolean {
    let shape = this.registers.get(id)
    if (!shape) this.registers.set(id, (shape = new Map()))
    const old = shape.get(prop)
    if (old && (old.clock > clock || (old.clock === clock && old.actor >= actor))) return false
    shape.set(prop, { value, clock, actor })
    // A name that this version does not know is kept for others, but never becomes a part of a shape.
    if (!names.includes(prop)) return false
    // A new object every time: renderers cache pictures by identity.
    this.shapes.set(id, { ...this.shapes.get(id), id, [prop]: value } as Shape)
    this.sorted = null
    return true
  }

  /** Who set the current value, or undefined if nobody did. */
  writer(id: string, prop: string): string | undefined {
    return this.registers.get(id)?.get(prop)?.actor
  }

  get(id: string): Shape | undefined {
    const shape = this.shapes.get(id)
    return shape?.kind && !shape.gone ? shape : undefined
  }

  /** Also shapes that are erased or not complete yet. */
  raw(id: string): Partial<Shape> | undefined {
    return this.shapes.get(id)
  }

  /** Visible shapes, from the lowest to the highest. */
  list(): Shape[] {
    this.sorted ??= [...this.shapes.values()]
      .filter((s) => s.kind && !s.gone)
      .sort((a, b) => (a.z ?? 0) - (b.z ?? 0) || (a.id < b.id ? -1 : 1))
    return this.sorted
  }
}

/**
 * Drops changes that later ones of the same person have already replaced.
 * An hour of work without a connection becomes one short message.
 */
export function squash(changes: Change[]): Change[] {
  const seen = new Set<string>()
  const kept: Change[] = []
  for (const c of changes.toReversed()) {
    const set = Object.fromEntries(Object.entries(c.set).filter(([prop]) => !seen.has(`${c.shape} ${prop}`)))
    for (const prop in set) seen.add(`${c.shape} ${prop}`)
    if (Object.keys(set).length) kept.push({ ...c, set })
  }
  return kept.reverse()
}
