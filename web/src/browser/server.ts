import { shallowRef } from 'vue'
import type { Change } from '../board/doc'
import { Guests } from './guests'
import { Hub, type Client } from './hub'
import { Store } from './store'

/**
 * The version for GitHub Pages: there is no server, so its work is done by the
 * page itself. The board does not know about it: it asks the same addresses.
 */
export const connected = shallowRef(true)
const store = new Store()
const hub = new Hub(store, new BroadcastChannel('doska-hub'))
const guests = new Guests(hub)
const sockets = new Set<Socket>()

/** Pulls out the wire, to see how the board lives without a connection. */
export function plug(on: boolean) {
  connected.value = on
  if (!on) sockets.forEach((s) => s.drop(1006))
  dispatchEvent(new Event(on ? 'online' : 'offline'))
}

class Socket {
  readyState: number = WebSocket.CONNECTING
  bufferedAmount = 0
  onopen: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  private client?: Client
  private line: Promise<unknown> = Promise.resolve()

  constructor(private board: string) {
    sockets.add(this)
    setTimeout(() => {
      if (!connected.value) return this.drop(1006)
      this.readyState = WebSocket.OPEN
      this.onopen?.()
    }, 30)
  }
  send(text: string) {
    this.line = this.line.then(() => this.hear(JSON.parse(text))).catch(() => this.drop(1011))
  }
  close() { this.drop(1000) }
  drop(code: number) {
    if (this.readyState === WebSocket.CLOSED) return
    this.readyState = WebSocket.CLOSED
    sockets.delete(this)
    if (this.client) {
      hub.clients.delete(this.client)
      hub.show(this.board, { t: 'gone', id: this.client.id } as { id: string })
    }
    setTimeout(() => this.onclose?.({ code }))
  }

  private me = { id: '', name: '', hue: 0 }
  private async hear(m: { key: string; since: number; id: string; name: string; hue: number } & { t?: string; changes: Change[] }) {
    if (!this.client) {
      if (!(await store.board(this.board))) return this.drop(4404)
      const send = (x: unknown) => this.readyState === WebSocket.OPEN && this.onmessage?.({ data: JSON.stringify(x) })
      this.me = { id: m.id, name: m.name, hue: m.hue }
      this.client = { board: this.board, id: m.id, key: m.key, seq: m.since, send }
      await hub.rights(this.client)
      await hub.refresh(this.client)
      if (this.readyState !== WebSocket.OPEN) return
      hub.clients.add(this.client)
      await hub.refresh(this.client) // what came in between
      send({ t: 'ready' })
    } else if (m.t === 'here') hub.show(this.board, { ...m, ...this.me })
    else if (m.t === 'changes') {
      const fresh = await hub.draw(this.board, this.client.key, this.me.name, m.changes)
      if (!fresh) return
      const names = new Set(fresh.map((c) => `${c.actor} ${c.clock}`))
      const seen = m.changes.map((c) => `${c.actor} ${c.clock}`).filter((id) => !names.has(id))
      if (seen.length) this.client.send({ t: 'seen', ids: seen })
    }
  }
}

const answer = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

async function api(method: string, url: URL, body: string): Promise<Response> {
  if (!connected.value) throw new TypeError('Failed to fetch')
  const [, , , id = '', what = ''] = url.pathname.split('/')
  if (method === 'POST' && !id) return answer(201, await store.create())
  const board = await store.board(id)
  if (!board) return answer(404)
  switch (`${method} ${what}`) {
    case 'GET changes': return answer(200, await store.since(id, Number(url.searchParams.get('after')) || 0, 5000))
    case 'POST key': return answer(200, { key: await hub.changeKey(id) })
    case 'POST guests': {
      const { key, X, Y } = JSON.parse(body)
      if (key !== board.key) return answer(403)
      return guests.invite(id, key, X, Y) ? answer(202) : answer(409)
    }
    default: return answer(404)
  }
}

export function serve() {
  const real = { fetch: window.fetch.bind(window), socket: WebSocket }
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    return url.pathname.startsWith('/api/') ? api(init?.method ?? 'GET', url, String(init?.body ?? '')) : real.fetch(input, init)
  }
  const live = /^\/api\/boards\/([a-z0-9]{16})\/live$/
  window.WebSocket = new Proxy(real.socket, { construct: (_, [url]: [string]) => new Socket(live.exec(new URL(url).pathname)?.[1] ?? '') })
}
