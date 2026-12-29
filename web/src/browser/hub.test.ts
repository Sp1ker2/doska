import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import { Doc, type Change } from '../board/doc'
import { Hub, type Client } from './hub'
import { Store } from './store'

type Sent = { t: string; changes?: Change[]; canDraw?: boolean }
/** Two pages of one browser: each has its own hub, the database is common. */
function pages() {
  const ends: { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null }[] = []
  const end = (i: number) => (ends[i] = { onmessage: null, postMessage: (data) => queueMicrotask(() => ends[1 - i]!.onmessage?.({ data } as MessageEvent)) })
  const store = new Store()
  return [new Hub(store, end(0)), new Hub(store, end(1))] as const
}
function person(hub: Hub, board: { id: string; key: string }, id: string) {
  const got: Sent[] = []
  const client: Client = { board: board.id, id, key: board.key, seq: 0, send: (m) => got.push(m as Sent) }
  hub.clients.add(client)
  return { client, got, changes: () => got.flatMap((m) => m.changes ?? []) }
}
const change = (actor: string, clock: number): Change => ({ actor, clock, shape: `s${clock % 5}`, set: { x: clock, kind: 'rect' } })

test('both pages get every change once and in one order', async () => {
  const [a, b] = pages()
  const board = await a.store.create()
  const [ann, bob] = [person(a, board, 'ann'), person(b, board, 'bob')]
  await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).draw(board.id, board.key, 'Кто-то', [change(i % 2 ? 'ann' : 'bob', i + 1)])))
  await expect.poll(() => [ann.changes().length, bob.changes().length]).toEqual([40, 40])
  expect(ann.changes().map((c) => c.seq)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1))
  expect(bob.changes()).toEqual(ann.changes())
  const [one, two] = [new Doc(), new Doc()]
  ann.changes().forEach((c) => one.merge(c))
  bob.changes().reverse().forEach((c) => two.merge(c))
  expect(one.list()).toEqual(two.list())
})

test('a change sent again is not written again, an old key does not draw', async () => {
  const [a] = pages()
  const board = await a.store.create()
  expect(await a.draw(board.id, board.key, '', [change('x', 1), change('x', 2)])).toHaveLength(2)
  expect(await a.draw(board.id, board.key, '', [change('x', 2), change('x', 3)])).toHaveLength(1)
  const old = person(a, board, 'x')
  await a.changeKey(board.id)
  await expect.poll(() => old.got.at(-1)).toEqual({ t: 'hello', canDraw: false, owner: true })
  expect(await a.draw(board.id, board.key, '', [change('x', 4)])).toBeNull()
  expect((await a.store.since(board.id, 1)).map((c) => c.seq)).toEqual([2, 3])
})
