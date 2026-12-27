import type { Doc, Patch, Props } from './doc'

/** What a property means when nobody has set it. */
const defaults: Patch = { filled: false, gone: false, text: '', from: '', to: '' }

type Entry = Map<string, { before: Patch; after: Patch }>

/**
 * Undo for one person on a shared board. It takes back only own changes, and
 * only while nobody has changed the same property after us: undoing must not
 * destroy the work of others.
 */
export class Undo {
  private done: Entry[] = []
  private undone: Entry[] = []
  private open: Entry | null = null

  constructor(private doc: Doc, private actor: string, private change: (shape: string, set: Patch) => void) {}

  /** Everything until end() is one step: a drag is many changes. */
  begin() {
    this.open ??= new Map()
  }

  end() {
    if (this.open?.size) {
      this.done.push(this.open)
      if (this.done.length > 200) this.done.shift()
      this.undone = []
    }
    this.open = null
  }

  set(shape: string, set: Patch) {
    const single = !this.open
    this.begin()
    const now = this.doc.raw(shape) ?? {}
    let entry = this.open!.get(shape)
    if (!entry) this.open!.set(shape, (entry = { before: {}, after: {} }))
    for (const prop of Object.keys(set) as (keyof Props)[]) {
      if (!(prop in entry.after)) Object.assign(entry.before, { [prop]: now[prop] ?? defaults[prop] })
    }
    // A new shape has no past; taking it back means erasing it.
    if (!now.kind) Object.assign(entry, { before: { gone: true }, after: { gone: false } })
    else Object.assign(entry.after, set)
    this.change(shape, set)
    if (single) this.end()
  }

  get canUndo() { return this.done.length > 0 }
  get canRedo() { return this.undone.length > 0 }
  undo() { this.move(this.done, this.undone, 'before') }
  redo() { this.move(this.undone, this.done, 'after') }

  private move(from: Entry[], to: Entry[], side: 'before' | 'after') {
    const entry = from.pop()
    if (!entry) return
    for (const [shape, sides] of entry) {
      const set = Object.fromEntries(Object.entries(sides[side]).filter(([prop, value]) => {
        const writer = this.doc.writer(shape, prop)
        return value !== undefined && (writer === undefined || writer === this.actor)
      })) as Patch
      if (sides[side].gone === undefined && !this.doc.get(shape)) continue // erased by somebody meanwhile
      if (Object.keys(set).length) this.change(shape, set)
    }
    to.push(entry)
  }
}
