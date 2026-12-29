import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Doc, squash, type Change, type Patch } from './doc'
import { arrowEnds, hit, simplify } from './geometry'
import { History } from './history'
import { parcels, Sync } from './sync'
import { Undo } from './undo'

function shuffled<T>(list: T[]): T[] {
  return list.map((v) => [Math.random(), v] as const).sort((a, b) => a[0] - b[0]).map(([, v]) => v)
}
const visible = (doc: Doc) => JSON.stringify(doc.save(0).values.map((v) => [v.s, v.p, v.v]).sort())

// The same file checks the server: server/internal/board/board_test.go.
test('changes give the same board in any order, also repeated', () => {
  const cases: { changes: Change[]; result: Record<string, Patch> }[] = JSON.parse(readFileSync('../testdata/merge.json', 'utf8'))
  for (const c of cases) {
    for (let n = 0; n < 20; n++) {
      const doc = new Doc()
      for (const change of [...shuffled(c.changes), ...c.changes.slice(0, 5)]) doc.merge(change)
      for (const [shape, props] of Object.entries(c.result)) expect(doc.raw(shape)).toEqual({ id: shape, ...props })
    }
  }
})

test('squashing changes nothing that can be seen', () => {
  const cases: { changes: Change[] }[] = JSON.parse(readFileSync('../testdata/merge.json', 'utf8'))
  const mine = cases.flatMap((c) => c.changes).map((c, i) => ({ ...c, actor: 'me', clock: i + 1 }))
  const [a, b] = [new Doc(), new Doc()]
  mine.forEach((c) => a.merge(c))
  const short = squash(mine)
  short.forEach((c) => b.merge(c))
  expect(short.length).toBeLessThan(12)
  expect(visible(b)).toBe(visible(a))
})

test('the time machine shows every moment', () => {
  const changes: Change[] = Array.from({ length: 1000 }, (_, i) => ({ actor: 'a', clock: i + 1, shape: `s${i % 7}`, set: { kind: 'rect', x: i } }))
  const history = new History(changes)
  for (const n of [0, 1, 399, 400, 401, 799, 1000]) {
    const doc = new Doc()
    changes.slice(0, n).forEach((c) => doc.merge(c))
    expect(visible(history.at(n))).toBe(visible(doc))
  }
  expect(new History([]).at(0).list()).toEqual([])
})

function withUndo() {
  const doc = new Doc()
  const change = (shape: string, set: Patch, actor = 'me') => void doc.merge({ actor, clock: doc.clock + 1, shape, set })
  return { doc, undo: new Undo(doc, 'me', change), other: (shape: string, set: Patch) => change(shape, set, 'other') }
}

test('undo takes back a whole drag and a creation', () => {
  const { doc, undo } = withUndo()
  undo.set('s', { kind: 'rect', x: 0 })
  undo.begin()
  for (const x of [1, 2, 3]) undo.set('s', { x })
  undo.end()
  undo.undo()
  expect(doc.get('s')!.x).toBe(0)
  undo.undo()
  expect(doc.get('s')).toBeUndefined()
  undo.redo()
  undo.redo()
  expect(doc.get('s')!.x).toBe(3)
})

test('undo clears a property that was never set', () => {
  const { doc, undo } = withUndo()
  undo.set('s', { kind: 'rect' })
  undo.set('s', { filled: true })
  undo.undo()
  expect(doc.get('s')!.filled).toBe(false)
})

test('undo does not touch what others did later', () => {
  const { doc, undo, other } = withUndo()
  undo.set('s', { kind: 'rect', x: 0, color: 'ink' })
  undo.set('s', { x: 5, color: 'red' })
  other('s', { x: 100 })
  undo.undo()
  expect(doc.get('s')).toMatchObject({ x: 100, color: 'ink' })
})

test('an arrow ends at the border of the shape and follows it', () => {
  const doc = new Doc()
  doc.merge({ actor: 'a', clock: 1, shape: 'r', set: { kind: 'rect', x: 100, y: -50, w: 100, h: 100 } })
  doc.merge({ actor: 'a', clock: 2, shape: 'l', set: { kind: 'arrow', x: 0, y: 0, x2: 1, y2: 1, to: 'r' } })
  expect(arrowEnds(doc.get('l')!, doc)).toEqual([[0, 0], [94, 0]])
  doc.merge({ actor: 'a', clock: 3, shape: 'r', set: { x: 300 } })
  expect(arrowEnds(doc.get('l')!, doc)[1]).toEqual([294, 0])
  doc.merge({ actor: 'a', clock: 4, shape: 'r', set: { gone: true } })
  expect(arrowEnds(doc.get('l')!, doc)[1]).toEqual([1, 1])
})

test('a pen line is simplified and can still be hit', () => {
  const points = Array.from({ length: 101 }, (_, i) => [i, 0]).flat()
  expect(simplify(points, 0.5)).toEqual([0, 0, 100, 0])
  const pen = { id: 'p', kind: 'pen' as const, x: 10, y: 10, points: [0, 0, 100, 0] }
  expect(hit(pen, [60, 12], new Doc(), 4)).toBe(true)
  expect(hit(pen, [60, 40], new Doc(), 4)).toBe(false)
})

// --- connection

class FakeSocket {
  static OPEN = 1
  static CONNECTING = 0
  static all: FakeSocket[] = []
  readyState = 0
  bufferedAmount = 0
  sent: any[] = []
  onopen?: () => void
  onmessage?: (e: { data: string }) => void
  onclose?: (e: { code: number }) => void
  constructor() { FakeSocket.all.push(this) }
  send(data: string) { this.sent.push(JSON.parse(data)) }
  close() { this.drop() }
  drop(code = 1006) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code })
  }
  open(...messages: unknown[]) {
    this.readyState = 1
    this.onopen?.()
    for (const m of [{ t: 'hello', canDraw: true }, ...messages, { t: 'ready' }]) this.say(m)
  }
  say(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }) }
  changes(): Change[] { return this.sent.filter((m) => m.t === 'changes').flatMap((m) => m.changes) }
}

beforeEach(() => {
  FakeSocket.all = []
  vi.stubGlobal('WebSocket', FakeSocket)
})
afterEach(() => vi.unstubAllGlobals())

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
async function opened(board: string) {
  const status = vi.fn()
  const on = { changed: () => {}, status, canDraw: () => {}, here: () => {}, gone: () => {} }
  const sync = new Sync(board, 'key', { name: 'Я', hue: 1 }, on)
  await sync.start()
  return { sync, status, socket: () => FakeSocket.all.at(-1)! }
}

test('a change is sent again until the server confirms it', async () => {
  const { sync, status, socket } = await opened('b1')
  socket().open()
  sync.change('s', { kind: 'rect', x: 1 })
  await wait(80)
  const first = socket().changes()
  expect(first).toHaveLength(1)
  socket().drop() // before the answer
  expect(status).toHaveBeenLastCalledWith('offline', 1)
  await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(2), 2000)
  socket().open()
  expect(socket().changes()).toEqual(first)
  socket().say({ t: 'seen', ids: [`${first[0]!.actor} ${first[0]!.clock}`] })
  expect(status).toHaveBeenLastCalledWith('online', 0)
  sync.close()
})

test('long drawings go in parcels that the server takes', () => {
  const points = Array.from({ length: 8000 }, (_, i) => i * 1.5)
  const changes: Change[] = Array.from({ length: 300 }, (_, i) => ({ actor: 'a', clock: i + 1, shape: `s${i}`, set: i % 2 ? { x: i } : { kind: 'pen', points } }))
  const out = parcels(changes)
  expect(out.flat()).toEqual(changes)
  for (const p of out) expect(JSON.stringify(p).length).toBeLessThan(1_000_000)
  expect(parcels(changes.filter((c) => c.set.x)).length).toBe(1)
  expect(parcels(Array.from({ length: 401 }, () => changes[1]!)).map((p) => p.length)).toEqual([200, 200, 1])
  expect(parcels([])).toEqual([])
})

test('work without a connection survives closing the page', async () => {
  const before = await opened('b2')
  before.sync.change('s', { kind: 'note', x: 1, text: 'привет' })
  before.sync.change('s', { x: 2 })
  before.sync.close()
  await wait(50)
  const after = await opened('b2')
  expect(after.sync.doc.get('s')).toMatchObject({ x: 2, text: 'привет' })
  after.socket().open()
  const sent = new Doc()
  after.socket().changes().forEach((c) => sent.merge(c))
  expect(sent.get('s')).toMatchObject({ kind: 'note', x: 2, text: 'привет' })
  after.sync.close()
})

test('without the right to draw changes wait for a new link', async () => {
  const { sync, status, socket } = await opened('b4')
  socket().open()
  socket().say({ t: 'hello', canDraw: false })
  sync.change('s', { kind: 'rect', x: 1 })
  await wait(80)
  expect(socket().changes()).toEqual([])
  sync.useKey('new')
  expect(FakeSocket.all).toHaveLength(2) // at once, and only one connection
  socket().open()
  expect(socket().sent[0]).toMatchObject({ key: 'new' })
  expect(socket().changes()).toHaveLength(1)
  expect(status).toHaveBeenLastCalledWith('online', 1)
  await wait(700)
  expect(FakeSocket.all).toHaveLength(2)
  sync.close()
})

test('a refusal is final, a lost connection is not', async () => {
  const { sync, status, socket } = await opened('b3')
  socket().drop(4404)
  expect(status).toHaveBeenLastCalledWith('missing', 0)
  await wait(700)
  expect(FakeSocket.all).toHaveLength(1)
  sync.close()
})

test('a strange name in a change does not become a part of a shape, but is kept for others', () => {
  const doc = new Doc()
  doc.merge({ actor: 'a', clock: 1, shape: 's', set: { kind: 'rect', x: 5 } })
  const set = JSON.parse('{ "__proto__": { "x": 7 }, "constructor": 1, "shadow": 2, "x": 6 }')
  doc.merge({ actor: 'b', clock: 2, shape: 's', set })
  const shape = doc.get('s')!
  expect(shape).toEqual({ id: 's', kind: 'rect', x: 6 })
  expect(Object.getPrototypeOf(shape)).toBe(Object.prototype)
  expect(doc.save(0).values).toContainEqual({ s: 's', p: 'shadow', v: 2, c: 2, a: 'b' })
})
