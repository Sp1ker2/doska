import { Doc, squash, type Change, type Patch, type State } from './doc'
import { storage } from './storage'

export interface Person {
  id: string
  name: string
  hue: number
  x: number
  y: number
  tool?: string
  draft?: Patch | null
}
export type Status = 'connecting' | 'online' | 'offline' | 'missing' | 'full' | 'refused'

export interface SyncEvents {
  changed(): void
  status(status: Status, unsent: number): void
  canDraw(yes: boolean, owner: boolean): void
  here(person: Person): void
  gone(id: string): void
}

type Message =
  | { t: 'hello'; canDraw: boolean; owner: boolean }
  | { t: 'state'; state: State }
  | { t: 'changes'; changes: Change[] }
  | { t: 'seen'; ids: string[] }
  | { t: 'ready' }
  | ({ t: 'here' } & Person)
  | { t: 'gone'; id: string }

const id = (c: Change) => `${c.actor} ${c.clock}`
const refusals: Record<number, Status> = { 4404: 'missing', 4422: 'refused', 4429: 'full' }

/**
 * Keeps the local board and the server's board the same. Everything is drawn
 * locally at once; a change stays in the queue until the server sends it back
 * with a number, so nothing is lost on a bad connection.
 */
export class Sync {
  readonly doc = new Doc()
  readonly actor = randomId()
  private seq = 0
  private queue: Change[] = []
  private sent = new Set<string>()
  private socket?: WebSocket
  private ready = false
  private allowed = true // to draw; until the server says otherwise
  private retries = 0
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private closed = false
  private stop = new AbortController()

  constructor(private board: string, private key: string, private me: { name: string; hue: number }, private on: SyncEvents) {}

  async start() {
    try {
      const state = await storage.loadState(this.board)
      const pending = await storage.adopt(this.board, this.actor, () => this.queue)
      if (state) {
        this.doc.load(state)
        this.seq = state.seq
      }
      for (const c of pending) this.doc.merge(c)
      this.queue = [...pending, ...this.queue]
      if (state || pending.length) this.on.changed()
    } catch {
      // Private mode or a full disk: works, but only while the page is open.
    }
    if (this.closed) return
    addEventListener('online', () => this.reconnectNow(), { signal: this.stop.signal })
    addEventListener('offline', () => this.socket?.close(), { signal: this.stop.signal })
    addEventListener('pagehide', () => this.leave(), { signal: this.stop.signal })
    this.connect()
  }

  close() {
    this.closed = true
    this.stop.abort()
    this.timers.forEach(clearTimeout)
    this.leave()
    this.socket?.close()
  }

  /** Changes the board: at once here, soon for everybody. */
  change(shape: string, set: Patch) {
    const c: Change = { actor: this.actor, clock: this.doc.clock + 1, shape, set }
    this.doc.merge(c)
    this.queue.push(c)
    this.later('flush', 50, () => this.flush())
    this.later('persist', 400, () => this.persist())
    this.on.changed()
  }

  here(at: { x: number; y: number; tool: string; draft?: Patch | null }) {
    if (this.ready && this.socket!.bufferedAmount < 50_000) this.socket!.send(JSON.stringify({ t: 'here', ...at }))
  }

  rename(me: { name: string; hue: number }) {
    this.me = me
    this.socket?.close() // the name is given once, when connecting
  }

  /** The key was changed here, or a link with a new one was opened. */
  useKey(key: string) {
    this.key = key
    this.socket?.close()
    this.reconnectNow()
  }

  private later(name: string, ms: number, action: () => void) {
    if (this.timers.has(name)) return
    this.timers.set(name, setTimeout(() => {
      this.timers.delete(name)
      action()
    }, ms))
  }

  private leave() {
    storage.farewell(this.board, this.actor, this.queue)
    this.persist()
  }

  private persist() {
    storage.save(this.board, this.doc.save(this.seq), this.actor, this.queue).catch(() => {})
  }

  private connect() {
    this.on.status('connecting', this.queue.length)
    const { protocol, host } = location
    const socket = new WebSocket(`${protocol === 'https:' ? 'wss' : 'ws'}://${host}/api/boards/${this.board}/live`)
    this.socket = socket
    socket.onopen = () => socket.send(JSON.stringify({ key: this.key, since: this.seq, id: this.actor, ...this.me }))
    socket.onmessage = (e) => this.receive(JSON.parse(e.data))
    socket.onclose = (e) => {
      if (this.socket !== socket) return
      this.ready = false
      this.sent.clear()
      if (this.closed) return
      const refusal = refusals[e.code]
      if (refusal === 'refused') {
        // Something in the queue is wrong and always will be. Without this
        // the board could never be opened in this browser again.
        this.queue = []
        this.closed = true
        this.timers.forEach(clearTimeout)
        storage.forget(this.board).catch(() => {})
      }
      this.on.status(refusal ?? 'offline', this.queue.length)
      if (refusal) return
      // Everybody loses the server at the same moment; the random part keeps
      // them from coming back at the same moment too.
      const wait = Math.min(15_000, 500 * 2 ** this.retries++) * (0.5 + Math.random() / 2)
      this.later('connect', wait, () => this.connect())
    }
  }

  private reconnectNow() {
    if (this.socket && this.socket.readyState <= WebSocket.OPEN) return
    clearTimeout(this.timers.get('connect'))
    this.timers.delete('connect')
    this.connect()
  }

  private receive(m: Message) {
    switch (m.t) {
      case 'hello':
        this.allowed = m.canDraw
        this.on.canDraw(m.canDraw, m.owner)
        break
      case 'state':
        this.doc.load(m.state)
        this.seq = m.state.seq
        this.on.changed()
        break
      case 'changes': {
        const confirmed = new Set<string>()
        for (const c of m.changes) {
          this.doc.merge(c)
          confirmed.add(id(c))
          this.seq = Math.max(this.seq, c.seq!)
        }
        this.confirm(confirmed)
        this.on.changed()
        break
      }
      case 'seen':
        this.confirm(new Set(m.ids))
        break
      case 'ready':
        this.ready = true
        this.retries = 0
        this.on.status('online', this.queue.length)
        this.flush()
        break
      case 'here':
        if (m.id !== this.actor) this.on.here(m)
        break
      case 'gone':
        this.on.gone(m.id)
    }
  }

  private confirm(ids: Set<string>) {
    this.queue = this.queue.filter((c) => !ids.has(id(c)))
    ids.forEach((key) => this.sent.delete(key))
    this.on.status('online', this.queue.length)
    this.later('persist', 400, () => this.persist())
  }

  private flush() {
    if (!this.ready) {
      this.queue = squash(this.queue)
      this.on.status(this.socket?.readyState === WebSocket.CONNECTING ? 'connecting' : 'offline', this.queue.length)
      return
    }
    // Without the right to draw, changes wait here for a new link.
    if (!this.allowed) return
    const waiting = this.queue.filter((c) => this.sent.has(id(c)))
    const fresh = squash(this.queue.filter((c) => !this.sent.has(id(c))))
    this.queue = [...waiting, ...fresh]
    for (const changes of parcels(fresh)) {
      changes.forEach((c) => this.sent.add(id(c)))
      this.socket!.send(JSON.stringify({ t: 'changes', changes }))
    }
  }
}

/** The server closes the connection after a message of 2 MB, and it would be sent again for ever. */
export function parcels(changes: Change[], count = 200, letters = 700_000): Change[][] {
  const out: Change[][] = []
  let size = Infinity
  for (const c of changes) {
    const long = JSON.stringify(c).length
    if (size + long > letters || out.at(-1)!.length >= count) {
      out.push([])
      size = 0
    }
    out.at(-1)!.push(c)
    size += long
  }
  return out
}

export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9))
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_')
}
