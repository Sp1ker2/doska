// Crowd puts many people on one board: they draw at the same time, lose the
// connection and come back. At the end everybody must see the same board.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

type change struct {
	Seq   int64          `json:"seq,omitempty"`
	Actor string         `json:"actor"`
	Clock int64          `json:"clock"`
	Shape string         `json:"shape"`
	Set   map[string]any `json:"set"`
}
type message struct {
	T       string   `json:"t"`
	Changes []change `json:"changes"`
	IDs     []string `json:"ids"`
	State   struct {
		Seq    int64 `json:"seq"`
		Values []struct {
			S, P, A string
			V       any
			C       int64
		} `json:"values"`
	} `json:"state"`
}
type register struct {
	value any
	clock int64
	actor string
}

func key(actor string, clock int64) string { return fmt.Sprint(actor, " ", clock) }

type person struct {
	url, board, key, name string
	mu                    sync.Mutex
	doc                   map[string]register
	seq, clock            int64
	pending               map[string]change
	sent                  map[string]time.Time
	delays                []time.Duration
	drops                 int
}

func (p *person) merge(shape, prop string, r register) {
	k := shape + "." + prop
	old := p.doc[k]
	if r.clock > old.clock || r.clock == old.clock && r.actor > old.actor {
		p.doc[k] = r
	}
	p.clock = max(p.clock, r.clock)
}

func (p *person) confirm(id string) {
	if at, ok := p.sent[id]; ok {
		p.delays = append(p.delays, time.Since(at))
		delete(p.sent, id)
	}
	delete(p.pending, id)
}

func (p *person) take(data []byte) (string, error) {
	var m message
	if err := json.Unmarshal(data, &m); err != nil {
		return "", err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, v := range m.State.Values {
		p.merge(v.S, v.P, register{v.V, v.C, v.A})
	}
	p.seq = max(p.seq, m.State.Seq)
	for _, c := range m.Changes {
		for prop, value := range c.Set {
			p.merge(c.Shape, prop, register{value, c.Clock, c.Actor})
		}
		p.seq = max(p.seq, c.Seq)
		p.confirm(key(c.Actor, c.Clock))
	}
	for _, id := range m.IDs {
		p.confirm(id)
	}
	return m.T, nil
}

// visit is one connection. Until `until` the person draws; then only waits
// for the answers. It ends by itself or when the connection is lost.
func (p *person) visit(ctx context.Context, until time.Time, lose bool) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(p.url, "http")+"/api/boards/"+p.board+"/live", nil)
	if err != nil {
		return err
	}
	defer conn.CloseNow()
	conn.SetReadLimit(64 << 20)
	send := func(v any) error {
		data, _ := json.Marshal(v)
		return conn.Write(ctx, websocket.MessageText, data)
	}
	p.mu.Lock()
	hello := map[string]any{"key": p.key, "since": p.seq, "id": p.name, "name": p.name, "hue": 1}
	p.mu.Unlock()
	if err := send(hello); err != nil {
		return err
	}
	ready := make(chan struct{})
	broken := make(chan error, 1)
	go func() {
		for {
			_, data, err := conn.Read(ctx)
			if err != nil {
				broken <- err
				return
			}
			kind, err := p.take(data)
			if err != nil {
				broken <- err
				return
			}
			if kind == "ready" {
				close(ready)
			}
		}
	}()
	select {
	case <-ready:
	case err := <-broken:
		return err
	}
	p.mu.Lock()
	again := make([]change, 0, len(p.pending))
	for _, c := range p.pending {
		again = append(again, c)
	}
	p.mu.Unlock()
	if len(again) > 0 {
		if err := send(map[string]any{"t": "changes", "changes": again}); err != nil {
			return err
		}
	}
	for time.Now().Before(until) {
		select {
		case err := <-broken:
			return err
		case <-time.After(time.Duration(200+rand.IntN(200)) * time.Millisecond):
		}
		p.mu.Lock()
		p.clock++
		// Few shapes, so that people constantly argue about the same ones.
		c := change{Actor: p.name, Clock: p.clock, Shape: fmt.Sprint("s", rand.IntN(40)), Set: map[string]any{"kind": "rect", "x": rand.IntN(2000), "y": rand.IntN(2000)}}
		for prop, value := range c.Set {
			p.merge(c.Shape, prop, register{value, c.Clock, c.Actor})
		}
		p.pending[key(c.Actor, c.Clock)] = c
		p.sent[key(c.Actor, c.Clock)] = time.Now()
		p.mu.Unlock()
		if err := send(map[string]any{"t": "changes", "changes": []change{c}}); err != nil {
			return err
		}
		if lose && rand.IntN(25) == 0 {
			p.drops++
			return fmt.Errorf("lost on purpose")
		}
	}
	select {
	case err := <-broken:
		return err
	case <-time.After(3 * time.Second):
		return nil
	}
}

func (p *person) picture() string {
	lines := make([]string, 0, len(p.doc))
	for k, r := range p.doc {
		lines = append(lines, fmt.Sprint(k, "=", r.value, " ", r.clock, " ", r.actor))
	}
	slices.Sort(lines)
	return strings.Join(lines, "\n")
}

func main() {
	url := flag.String("url", "http://server:8000", "address of the server")
	n := flag.Int("n", 50, "people")
	seconds := flag.Int("seconds", 20, "how long they draw")
	flag.Parse()

	answer, err := http.Post(*url+"/api/boards", "", nil)
	if err != nil {
		log.Fatal(err)
	}
	var board struct{ ID, Key string }
	if err := json.NewDecoder(answer.Body).Decode(&board); err != nil {
		log.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(*seconds+40)*time.Second)
	defer cancel()
	until := time.Now().Add(time.Duration(*seconds) * time.Second)
	people := make([]*person, *n)
	var all sync.WaitGroup
	failed := false
	for i := range people {
		p := &person{url: *url, board: board.ID, key: board.Key, name: fmt.Sprintf("p%03d", i), doc: map[string]register{}, pending: map[string]change{}, sent: map[string]time.Time{}}
		people[i] = p
		all.Go(func() {
			for ctx.Err() == nil {
				if p.visit(ctx, until, i%3 == 0) == nil {
					return
				}
				time.Sleep(300 * time.Millisecond)
			}
		})
	}
	all.Wait()

	var delays []time.Duration
	drops, unsent, different := 0, 0, 0
	for _, p := range people {
		delays = append(delays, p.delays...)
		drops += p.drops
		unsent += len(p.pending)
		if p.picture() != people[0].picture() {
			different++
		}
	}
	if len(delays) == 0 {
		log.Fatal("nobody drew anything")
	}
	slices.Sort(delays)
	at := func(q float64) time.Duration { return delays[int(q*float64(len(delays)-1))].Round(time.Millisecond) }
	fmt.Printf("people %d, changes %d (%d/s), every one shown to everybody\n", *n, people[0].seq, people[0].seq/int64(*seconds))
	fmt.Printf("saved and back: p50 %v, p95 %v, p99 %v\n", at(.5), at(.95), at(.99))
	fmt.Printf("connections lost on purpose %d, changes lost %d, people with another picture %d\n", drops, unsent, different)
	failed = unsent > 0 || different > 0 || ctx.Err() != nil
	if failed {
		fmt.Println("CHECK FAILED")
		os.Exit(1)
	}
	fmt.Println("CHECK PASSED")
}
