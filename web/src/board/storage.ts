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

const ofBoard = (board: string) => IDBKeyRange.bound([board, ''], [board, '\uffff'])

export const storage = {
  loadState: (board: string) => run<State | undefined>('boards', 'readonly', (s) => s.get(board)),
  forget: async (board: string) => {
    await run('pending', 'readwrite', (s) => s.delete(ofBoard(board)))
    await run('boards', 'readwrite', (s) => s.delete(board))
  },
  /** Unsent changes of all tabs and past visits. */
  loadPending: async (board: string) => (await run<Change[][]>('pending', 'readonly', (s) => s.getAll(ofBoard(board)))).flat(),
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
  /** What older visits left behind is now carried by this one. */
  adopt: async (board: string, actor: string, changes: Change[]) => {
    await run<unknown>('pending', 'readwrite', (s) => {
      s.delete(ofBoard(board))
      return changes.length ? s.put(changes, [board, actor]) : s.count()
    })
  },
}
