import type { Change } from '../board/doc'
import type { Store } from './store'

type News = { board: string; changes?: number; here?: { id: string }; key?: true }
interface Channel { postMessage(m: unknown): void; onmessage: ((e: MessageEvent) => void) | null }

/** One person on a board, as the server sees them. */
export interface Client { board: string; id: string; key: string; seq: number; send(m: unknown): void; busy?: Promise<void> }

/** Carries changes between the pages of one browser. On the server NATS does it between the copies. */
export class Hub {
  readonly clients = new Set<Client>()
  constructor(readonly store: Store, private others: Channel) {
    others.onmessage = (e) => void this.hear(e.data as News)
  }

  async draw(board: string, key: string, author: string, changes: Change[]): Promise<Change[] | null> {
    if ((await this.store.board(board))?.key !== key) return null
    const fresh = await this.store.add(board, changes, author)
    if (fresh.length) this.tell({ board, changes: fresh.length })
    return fresh
  }
  show(board: string, here: { id: string }) { this.tell({ board, here }) }
  async changeKey(board: string) {
    const key = await this.store.changeKey(board)
    this.tell({ board, key: true })
    return key
  }

  private tell(news: News) {
    this.others.postMessage(news)
    void this.hear(news)
  }
  private async hear(n: News) {
    for (const c of this.clients) {
      if (c.board !== n.board) continue
      if (n.here) {
        if (n.here.id !== c.id) c.send(n.here)
      } else if (n.key) await this.rights(c)
      else await this.refresh(c)
    }
  }
  async rights(c: Client) {
    c.send({ t: 'hello', canDraw: (await this.store.board(c.board))?.key === c.key, owner: true })
  }
  /** Sends what this client has not seen. One after another, so nothing comes twice or in a wrong order. */
  refresh(c: Client): Promise<void> {
    return (c.busy = (c.busy ?? Promise.resolve()).then(async () => {
      for (let page: Change[]; (page = await this.store.since(c.board, c.seq, 5000)).length; ) {
        c.seq = page.at(-1)!.seq!
        c.send({ t: 'changes', changes: page })
      }
    }))
  }
}
