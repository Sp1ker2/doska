import { Doc, type Change } from './doc'

const STEP = 400

/**
 * The time machine: the board after any number of changes. Ready boards are
 * kept every few hundred changes, so moving back does not start from zero.
 */
export class History {
  private saved: Change[][] = []

  constructor(readonly changes: Change[]) {
    const doc = new Doc()
    changes.forEach((c, i) => {
      if (i % STEP === 0) this.saved.push(asChanges(doc))
      doc.merge(c)
    })
  }

  get length() { return this.changes.length }

  at(count: number): Doc {
    const doc = new Doc()
    const start = Math.min(Math.floor(count / STEP), this.saved.length - 1)
    for (const c of this.saved[start] ?? []) doc.merge(c)
    for (let i = Math.max(0, start) * STEP; i < count; i++) doc.merge(this.changes[i]!)
    return doc
  }

  static async load(board: string): Promise<History> {
    const all: Change[] = []
    for (;;) {
      const response = await fetch(`/api/boards/${board}/changes?after=${all.at(-1)?.seq ?? 0}`)
      if (!response.ok) throw new Error('history')
      const page: Change[] = await response.json()
      all.push(...page)
      if (page.length < 5000) return new History(all)
    }
  }
}

function asChanges(doc: Doc): Change[] {
  return doc.save(0).values.map((r) => ({ actor: r.a, clock: r.c, shape: r.s, set: { [r.p]: r.v } }))
}
