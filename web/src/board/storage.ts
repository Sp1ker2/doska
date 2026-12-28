import type { Change, State } from './doc'

/** Keeps boards in the browser, so that work without a connection survives a reload. */
let opening: Promise<IDBDatabase> | undefined

function open(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('doska', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('boards')
      request.result.createObjectStore('pending') // key: [board, actor]
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }))
}

async function run<T>(store: string, mode: IDBTransactionMode, action: (s: IDBObjectStore) => IDBRequest<any>): Promise<T> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode)
    const request = action(tx.objectStore(store))
    tx.oncomplete = () => resolve(request.result)
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}

/** The database answers later, and a closing page has no later: its last words go here, at once. */
const words = (board: string) => `doska-unsent:${board}:`
function lastWords(board: string): [string, Change[]][] {
  try {
    return Object.keys(localStorage).filter((k) => k.startsWith(words(board))).map((k) => [k, JSON.parse(localStorage.getItem(k)!) as Change[]])
  } catch {
    return []
  }
}

const ofBoard = (board: string) => IDBKeyRange.bound([board, ''], [board, '\uffff'])

export const storage = {
  loadState: (board: string) => run<State | undefined>('boards', 'readonly', (s) => s.get(board)),
  forget: async (board: string) => {
    for (const [key] of lastWords(board)) localStorage.removeItem(key)
    await run('pending', 'readwrite', (s) => s.delete(ofBoard(board)))
    await run('boards', 'readwrite', (s) => s.delete(board))
  },
  /** The page is closing: only what is written before this returns is sure to stay. */
  farewell: (board: string, actor: string, changes: Change[]) => {
    try {
      if (changes.length) localStorage.setItem(words(board) + actor, JSON.stringify(changes))
      else localStorage.removeItem(words(board) + actor)
    } catch {
      // No room or no storage: the database may still make it.
    }
  },
  /**
   * The board and its unsent changes, together or not at all. With only the
   * board saved, a change would be seen here and never reach the others.
   */
  save: async (board: string, state: State, actor: string, changes: Change[]) => {
    const db = await open()
    const tx = db.transaction(['boards', 'pending'], 'readwrite')
    tx.objectStore('boards').put(state, board)
    const pending = tx.objectStore('pending')
    if (changes.length) pending.put(changes, [board, actor])
    else pending.delete([board, actor])
    tx.commit() // do not wait for this page: it may be closing
    return new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  },
  /**
   * Takes over the unsent changes of all tabs and past visits. One transaction
   * reads and moves them, so nothing can be saved in between and be deleted.
   */
  adopt: async (board: string, actor: string, own: () => Change[]): Promise<Change[]> => {
    const last = lastWords(board)
    const db = await open()
    const all = await new Promise<Change[]>((resolve, reject) => {
      const tx = db.transaction('pending', 'readwrite')
      const store = tx.objectStore('pending')
      let found: Change[] = []
      const request = store.getAll(ofBoard(board)) as IDBRequest<Change[][]>
      request.onsuccess = () => {
        const known = new Map([...request.result, ...last.map(([, changes]) => changes)].flat().map((c) => [`${c.actor}:${c.clock}:${c.shape}`, c]))
        found = [...known.values()]
        store.delete(ofBoard(board))
        const changes = [...found, ...own()]
        if (changes.length) store.put(changes, [board, actor])
      }
      tx.oncomplete = () => resolve(found)
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
    for (const [key] of last) localStorage.removeItem(key) // safe in the database now
    return all
  },
}
