import type { Change } from '../board/doc'

export interface Board { id: string; key: string }

const done = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))))

/** What PostgreSQL keeps on the server. A transaction here is for all the tabs of the browser too. */
export class Store {
  private db = new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('doska-server', 1)
    r.onupgradeneeded = () => {
      r.result.createObjectStore('boards', { keyPath: 'id' })
      r.result.createObjectStore('changes', { keyPath: ['board', 'seq'] }).createIndex('once', ['board', 'actor', 'clock'], { unique: true })
    }
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })

  async create(): Promise<Board> {
    const board = { id: word(16), key: word(26) }
    await done((await this.table('boards', 'readwrite')).add(board))
    return board
  }
  async board(id: string): Promise<Board | undefined> {
    return done((await this.table('boards')).get(id))
  }
  async changeKey(id: string): Promise<string> {
    const board = { id, key: word(26) }
    await done((await this.table('boards', 'readwrite')).put(board))
    return board.key
  }

  /** Gives numbers to new changes. Those that came for the second time are left out. */
  async add(board: string, changes: Change[], author: string): Promise<Change[]> {
    const table = await this.table('changes', 'readwrite')
    const last = await done(table.openKeyCursor(range(board), 'prev'))
    let seq = last ? (last.key as [string, number])[1] : 0
    const fresh: Change[] = []
    for (const c of changes) {
      if (await done(table.index('once').getKey([board, c.actor, c.clock]))) continue
      const numbered = { ...c, seq: ++seq, author, at: new Date().toISOString() }
      await done(table.add({ board, ...numbered }))
      fresh.push(numbered)
    }
    return fresh
  }
  async since(board: string, after: number, most?: number): Promise<Change[]> {
    const rows: (Change & { board: string })[] = await done((await this.table('changes')).getAll(range(board, after + 1), most))
    return rows.map(({ board: _, ...c }) => c)
  }
  async clock(board: string): Promise<number> {
    return Math.max(0, ...(await this.since(board, 0)).map((c) => c.clock))
  }

  private async table(name: string, mode: IDBTransactionMode = 'readonly') {
    return (await this.db).transaction(name, mode).objectStore(name)
  }
}

const range = (board: string, from = 0) => IDBKeyRange.bound([board, from], [board, Infinity])
export const word = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijklmnopqrstuvwxyz234567'[b % 32]).join('')
