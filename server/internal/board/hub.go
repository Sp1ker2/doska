package board

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"time"

	"github.com/nats-io/nats.go"
)

const (
	maxPeople  = 60
	catchUp    = 3000 // more missed changes than this are sent as a state
	outboxSize = 256
)

// Hub connects people on the same board, also when they are connected to
// different copies of the server: copies talk through NATS.
type Hub struct {
	store *Store
	bus   *nats.Conn
	ctx   context.Context

	mu    sync.Mutex
	rooms map[string]*room
	wg    sync.WaitGroup
}

func NewHub(ctx context.Context, store *Store, bus *nats.Conn) *Hub {
	return &Hub{store: store, bus: bus, ctx: ctx, rooms: map[string]*room{}}
}

// Wait returns when all rooms are closed; cancel the context first.
func (h *Hub) Wait() {
	h.mu.Lock() // whoever is joining now is counted, and the next ones are refused
	h.mu.Unlock()
	h.wg.Wait()
}

type Client struct {
	Since int64 // number of the last change this client has
	Out   chan []byte
	ID    string
	Key   []byte // hash of the key that gives the right to draw; nil if one only watches
}

func NewClient(id string, since int64) *Client {
	return &Client{ID: id, Since: since, Out: make(chan []byte, outboxSize)}
}

// room is one goroutine that owns everything about a board on this server, so
// joining, changes and leaving happen in a clear order without locks.
type room struct {
	hub     *Hub
	board   string
	seq     int64  // everybody in the room has got changes up to this one
	key     []byte // hash of the current key
	clients map[*Client]bool
	do      chan func()
	news    chan *nats.Msg
	users   int // guarded by hub.mu: also counts those who are about to join
}

func (h *Hub) Join(board string, c *Client) (leave func(), ok bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.ctx.Err() != nil {
		return nil, false
	}
	r := h.rooms[board]
	if r == nil {
		r = &room{hub: h, board: board, clients: map[*Client]bool{}, do: make(chan func(), 64), news: make(chan *nats.Msg, 4096)}
		h.rooms[board] = r
		h.wg.Go(r.run)
	}
	if r.users >= maxPeople {
		return nil, false
	}
	r.users++
	r.do <- func() { r.join(c) }
	return func() {
		h.mu.Lock()
		defer h.mu.Unlock()
		r.users--
		last := r.users == 0
		if last {
			delete(h.rooms, board)
		}
		r.do <- func() {
			r.drop(c)
			if last {
				r.clients = nil // the signal to stop
			}
		}
	}, true
}

func (r *room) run() {
	h := r.hub
	subs := make([]*nats.Subscription, 0, 2)
	for _, subject := range []string{"changes.", "here.", "key."} {
		sub, err := h.bus.ChanSubscribe(subject+r.board, r.news)
		if err != nil {
			slog.Error("subscribe", "err", err)
			continue
		}
		subs = append(subs, sub)
	}
	_ = h.bus.Flush() // from now on nothing is missed; what came before is read from the database
	r.refresh()
	check := time.NewTicker(5 * time.Second)
	defer func() {
		check.Stop()
		for _, s := range subs {
			_ = s.Unsubscribe()
		}
		for c := range r.clients {
			close(c.Out)
		}
	}()
	stop := h.ctx.Done()
	for r.clients != nil {
		select {
		case <-stop:
			// Closing the outbox ends the connection, and that calls leave.
			for c := range r.clients {
				r.drop(c)
			}
			stop = nil
		case f := <-r.do:
			f()
		case m := <-r.news:
			switch m.Subject {
			case "here." + r.board:
				r.send(m.Data)
			case "key." + r.board:
				r.refresh()
			default:
				r.deliver(m.Data)
			}
		case <-check.C:
			r.refresh() // in case a message was lost
		}
	}
}

func (r *room) join(c *Client) {
	r.refresh()
	if r.seq-c.Since > catchUp || c.Since > r.seq || c.Since == 0 {
		st, err := r.hub.store.State(r.hub.ctx, r.board)
		if err != nil {
			r.fail("load state", err)
			close(c.Out)
			return
		}
		c.Out <- encode(map[string]any{"t": "state", "state": st})
	} else if r.seq > c.Since {
		missed, err := r.hub.store.Since(r.hub.ctx, r.board, c.Since, r.seq, catchUp)
		if err != nil {
			r.fail("load changes", err)
			close(c.Out)
			return
		}
		c.Out <- encode(changesMessage{"changes", missed})
	}
	c.Out <- []byte(`{"t":"ready"}`)
	r.clients[c] = true
	r.expel() // the key may have been changed since this one was let in
}

type changesMessage struct {
	Type    string   `json:"t"`
	Changes []Change `json:"changes"`
}

// deliver handles changes announced by any copy of the server. Announcements
// may come late, twice or in the wrong order, but numbers put it right.
func (r *room) deliver(data []byte) {
	var m changesMessage
	if err := json.Unmarshal(data, &m); err != nil || len(m.Changes) == 0 {
		return
	}
	last := m.Changes[len(m.Changes)-1].Seq
	switch {
	case last <= r.seq:
	case m.Changes[0].Seq == r.seq+1:
		r.seq = last
		r.send(data)
	default:
		r.refresh()
	}
}

// expel disconnects those who came with an old key. They connect again and are
// told that they may only watch.
func (r *room) expel() {
	for c := range r.clients {
		if c.Key != nil && !bytes.Equal(c.Key, r.key) {
			r.drop(c)
		}
	}
}

// refresh reads from the database everything the room has not seen yet.
func (r *room) refresh() {
	for {
		seq, key, err := r.hub.store.Seq(r.hub.ctx, r.board)
		if err != nil {
			r.fail("read number", err)
			return
		}
		r.key = key
		r.expel()
		if len(r.clients) == 0 {
			r.seq = seq
			return
		}
		if seq <= r.seq {
			return
		}
		missed, err := r.hub.store.Since(r.hub.ctx, r.board, r.seq, seq, 1000)
		if err != nil || len(missed) == 0 {
			r.fail("read changes", err)
			return
		}
		r.seq = missed[len(missed)-1].Seq
		r.send(encode(changesMessage{"changes", missed}))
	}
}

func (r *room) send(data []byte) {
	for c := range r.clients {
		select {
		case c.Out <- data:
		default:
			r.drop(c) // too slow; it will connect again and catch up
		}
	}
}

func (r *room) drop(c *Client) {
	if r.clients[c] {
		delete(r.clients, c)
		close(c.Out)
	}
}

func (r *room) fail(what string, err error) {
	if r.hub.ctx.Err() == nil {
		slog.Error(what, "board", r.board, "err", err)
	}
}

// Draw saves changes and tells everybody. It returns how many were new.
func (h *Hub) Draw(ctx context.Context, board, key, author string, changes []Change) (int, error) {
	saved, err := h.store.Apply(ctx, board, key, author, changes)
	if err == nil && len(saved) > 0 {
		h.announce("changes."+board, encode(changesMessage{"changes", saved}))
	}
	return len(saved), err
}

// ChangeKey takes the right to draw from everybody who has the old link.
func (h *Hub) ChangeKey(ctx context.Context, board, owner string) (key string, err error) {
	if key, err = h.store.ChangeKey(ctx, board, owner); err == nil {
		h.announce("key."+board, nil)
	}
	return key, err
}

func (h *Hub) announce(subject string, data []byte) {
	if err := h.bus.Publish(subject, data); err != nil {
		slog.Error("announce", "err", err) // saved anyway; rooms check the database
	}
}

// Here tells where somebody's pointer is. It is never saved.
type Here struct {
	Type  string          `json:"t"` // here or gone
	ID    string          `json:"id"`
	Name  string          `json:"name,omitempty"`
	Hue   int             `json:"hue"`
	X     float64         `json:"x"`
	Y     float64         `json:"y"`
	Tool  string          `json:"tool,omitempty"`
	Draft json.RawMessage `json:"draft,omitempty"` // a shape that is being drawn right now
}

func (h *Hub) Show(board string, here Here) { h.announce("here."+board, encode(here)) }

func encode(v any) []byte {
	data, err := json.Marshal(v)
	if err != nil {
		panic(err) // only our own types get here
	}
	return data
}
