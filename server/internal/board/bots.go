package board

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// Bots are guests for somebody who came alone and wants to see how working
// together looks. They draw through the same code as people.
type Bots struct {
	hub   *Hub
	store *Store
	busy  atomic.Int32 // boards with guests of this server
}

const (
	visit     = 90 * time.Second // guests never stay longer
	mostBoard = 50
)

func NewBots(h *Hub, s *Store) *Bots { return &Bots{hub: h, store: s} }

// Invite sends three guests to the board. They leave when they are done.
func (b *Bots) Invite(ctx context.Context, board, key string, x, y float64) (bool, error) {
	if b.busy.Add(1) > mostBoard {
		b.busy.Add(-1)
		return false, nil
	}
	if free, err := b.store.Occupy(ctx, board, visit+5*time.Second); err != nil || !free {
		b.busy.Add(-1)
		return false, err
	}
	b.hub.wg.Go(func() {
		defer b.busy.Add(-1)
		b.play(board, key, x, y)
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second) // the server may be stopping
		defer cancel()
		if err := b.store.Release(ctx, board); err != nil {
			slog.Error("guests have left, but the board is still busy", "err", err)
		}
	})
	return true, nil
}

type set map[string]any

type guest struct {
	bots  *Bots
	ctx   context.Context
	board string
	key   string
	id    string
	name  string
	hue   int
	x, y  float64
	z     float64
}

const frame = 45 * time.Millisecond

func (b *Bots) play(board, key string, x, y float64) {
	ctx, cancel := context.WithTimeout(b.hub.ctx, visit)
	defer cancel()
	meet := func(name string, hue int, dx, dy, z float64) *guest {
		return &guest{b, ctx, board, key, "guest-" + strings.ToLower(rand.Text()[:8]), name, hue, x + dx, y + dy, z}
	}
	engineer, artist, editor := meet("Інженерка Соломія", 205, -60, 300, 1e6), meet("Художник Остап", 20, 900, -60, 2e6), meet("Редактор Тарас", 130, 400, 560, 3e6)

	noted := make(chan string, 1)
	var all sync.WaitGroup
	all.Go(func() { engineer.scheme(x, y, noted) })
	all.Go(func() { artist.cat(x+800, y+360) })
	all.Go(func() { editor.review(x, y+330, noted) })
	all.Wait()
}

func (g *guest) scheme(x, y float64, noted chan<- string) {
	defer g.leave()
	user := g.box("ellipse", x, y+20, 150, 90, "violet", "Ви")
	site := g.box("rect", x+240, y, 170, 130, "blue", "Сервер")
	base := g.box("rect", x+520, y+20, 150, 90, "green", "База")
	g.arrow(user, site, x+150, y+65, x+240, y+65)
	g.arrow(site, base, x+410, y+65, x+520, y+65)
	noted <- site
	g.glide(x+300, y+230, 900*time.Millisecond)
}

func (g *guest) review(x, y float64, noted <-chan string) {
	defer g.leave()
	g.glide(x+40, y+60, 1500*time.Millisecond)
	first := g.box("note", x, y, 170, 150, "yellow", "Зміни одразу видно всім")
	second := g.box("note", x+200, y, 170, 150, "orange", "Можна й без мережі: потім усе зійдеться")
	var site string
	select {
	case site = <-noted:
	case <-g.ctx.Done():
		return
	}
	// Tidies up: moves a note and repaints the box of somebody else.
	g.glide(x+280, y+70, 600*time.Millisecond)
	g.steps(900*time.Millisecond, func(t float64) {
		g.x, g.y = x+280+t*110, y+70+t*25
		g.change(second, set{"x": x + 200 + t*110, "y": y + t*25})
	})
	g.glide(x+320, y-260, 900*time.Millisecond)
	g.change(site, set{"color": "red", "filled": true})
	g.pause(500 * time.Millisecond)
	g.change(first, set{"text": "Зміни одразу видно всім!"})
	g.glide(x+200, y+240, 700*time.Millisecond)
}

func (g *guest) cat(x, y float64) {
	defer g.leave()
	g.pause(800 * time.Millisecond)
	ring := func(cx, cy, rx, ry, from, to float64, n int) (p []float64) {
		for i := range n + 1 {
			a := from + (to-from)*float64(i)/float64(n)
			p = append(p, cx+math.Cos(a)*rx, cy+math.Sin(a)*ry)
		}
		return p
	}
	const pi = math.Pi
	for _, stroke := range []struct {
		color string
		p     []float64
	}{
		{"orange", ring(x, y, 95, 80, -0.2, 2*pi-0.1, 44)},
		{"orange", []float64{x - 84, y - 40, x - 88, y - 82, x - 82, y - 122, x - 58, y - 98, x - 36, y - 74}},
		{"orange", []float64{x + 36, y - 74, x + 58, y - 98, x + 82, y - 122, x + 88, y - 82, x + 84, y - 40}},
		{"green", ring(x-36, y-14, 10, 14, 0, 2*pi, 16)},
		{"green", ring(x+36, y-14, 10, 14, 0, 2*pi, 16)},
		{"red", []float64{x - 9, y + 14, x + 9, y + 14, x, y + 25, x - 9, y + 14}},
		{"ink", append(ring(x-15, y+26, 15, 14, pi, 0, 10), ring(x+15, y+26, 15, 14, pi, 0, 10)...)},
		{"ink", []float64{x - 60, y + 16, x - 100, y + 8, x - 138, y + 4}},
		{"ink", []float64{x - 60, y + 28, x - 100, y + 32, x - 136, y + 40}},
		{"ink", []float64{x + 60, y + 16, x + 100, y + 8, x + 138, y + 4}},
		{"ink", []float64{x + 60, y + 28, x + 100, y + 32, x + 136, y + 40}},
	} {
		g.pen(stroke.color, stroke.p)
	}
	g.box("text", x-70, y+110, 200, 40, "ink", "Няв!")
	g.glide(x+160, y+140, 700*time.Millisecond)
}

// --- hands

func (g *guest) box(kind string, x, y, w, h float64, color, text string) string {
	g.glide(x, y, 500*time.Millisecond)
	id := "g" + strings.ToLower(rand.Text()[:10])
	shape := set{"kind": kind, "x": x, "y": y, "w": w, "h": h, "color": color, "text": "", "z": g.next()}
	g.steps(450*time.Millisecond, func(t float64) {
		g.x, g.y = x+w*t, y+h*t
		shape["w"], shape["h"] = max(1, w*t), max(1, h*t)
		g.show(kind, shape)
	})
	shape["w"], shape["h"] = w, h
	g.change(id, shape)
	runes := []rune(text)
	for i := 4; i < len(runes)+4; i += 4 {
		g.pause(110 * time.Millisecond)
		g.change(id, set{"text": string(runes[:min(i, len(runes))])})
	}
	return id
}

func (g *guest) arrow(from, to string, x, y, x2, y2 float64) {
	g.glide(x, y, 350*time.Millisecond)
	shape := set{"kind": "arrow", "x": x, "y": y, "color": "ink", "z": g.next()}
	g.steps(350*time.Millisecond, func(t float64) {
		g.x, g.y = x+(x2-x)*t, y+(y2-y)*t
		shape["x2"], shape["y2"] = g.x, g.y
		g.show("arrow", shape)
	})
	shape["from"], shape["to"] = from, to
	g.change("g"+strings.ToLower(rand.Text()[:10]), shape)
}

func (g *guest) pen(color string, p []float64) {
	g.glide(p[0], p[1], 220*time.Millisecond)
	// More points between the given ones, so that the line is not angular.
	var line []float64
	for i := 0; i+3 < len(p); i += 2 {
		n := max(1, int(math.Hypot(p[i+2]-p[i], p[i+3]-p[i+1])/9))
		for k := range n {
			t := float64(k) / float64(n)
			line = append(line, math.Round(p[i]+(p[i+2]-p[i])*t), math.Round(p[i+1]+(p[i+3]-p[i+1])*t))
		}
	}
	line = append(line, math.Round(p[len(p)-2]), math.Round(p[len(p)-1]))
	shape := set{"kind": "pen", "color": color, "size": "m", "x": 0.0, "y": 0.0, "z": g.next()}
	for i := 4; i <= len(line); i += 4 {
		g.x, g.y = line[i-2], line[i-1]
		shape["points"] = line[:i]
		g.show("pen", shape)
		if !g.pause(frame) {
			return
		}
	}
	shape["points"] = line
	g.change("g"+strings.ToLower(rand.Text()[:10]), shape)
}

func (g *guest) next() float64 { g.z++; return g.z }

func (g *guest) glide(x, y float64, d time.Duration) {
	x0, y0 := g.x, g.y
	g.steps(d, func(t float64) {
		g.x, g.y = x0+(x-x0)*t, y0+(y-y0)*t
		g.show("select", nil)
	})
}

// steps calls fn with t from 0 to 1, slower at both ends, as a hand moves.
func (g *guest) steps(d time.Duration, fn func(t float64)) {
	n := max(2, int(d/frame))
	for i := 1; i <= n; i++ {
		t := float64(i) / float64(n)
		fn(t * t * (3 - 2*t))
		if !g.pause(frame) {
			return
		}
	}
}

func (g *guest) pause(d time.Duration) bool {
	select {
	case <-g.ctx.Done():
		return false
	case <-time.After(d):
		return true
	}
}

func (g *guest) show(tool string, draft set) {
	here := Here{Type: "here", ID: g.id, Name: g.name, Hue: g.hue, X: g.x, Y: g.y, Tool: tool}
	if draft != nil {
		here.Draft = encode(draft)
	}
	g.bots.hub.Show(g.board, here)
}

func (g *guest) leave() { g.bots.hub.Show(g.board, Here{Type: "gone", ID: g.id}) }

func (g *guest) change(shape string, s set) {
	if g.ctx.Err() != nil {
		return
	}
	values := map[string]json.RawMessage{}
	for k, v := range s {
		values[k] = encode(v)
	}
	h := g.bots.hub
	clock, err := h.store.Clock(g.ctx, g.board)
	if err == nil {
		_, err = h.Draw(g.ctx, g.board, g.key, g.name, []Change{{Actor: g.id, Clock: clock + 1, Shape: shape, Set: values}})
	}
	if err != nil && g.ctx.Err() == nil && !errors.Is(err, ErrReadOnly) {
		slog.Error("guest", "err", err)
	}
}
