package board

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/coder/websocket"

	"doska/server/internal/web"
)

func Handler(h *Hub, bots *Bots) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/boards", func(w http.ResponseWriter, r *http.Request) {
		web.Handler(func(r *http.Request) (int, any, error) {
			board, err := h.store.Create(r.Context())
			if err == nil {
				giveOwner(w, r, board.ID, board.Owner)
			}
			return 201, board, err
		}).ServeHTTP(w, r)
	})
	mux.Handle("POST /api/boards/{id}/key", web.Handler(func(r *http.Request) (int, any, error) {
		key, err := h.ChangeKey(r.Context(), r.PathValue("id"), ownerOf(r))
		return 200, map[string]string{"key": key}, translate(err)
	}))
	// The first version kept the secret where scripts could read it. Such a
	// browser brings it here once and gets the cookie instead.
	mux.HandleFunc("POST /api/boards/{id}/owner", func(w http.ResponseWriter, r *http.Request) {
		web.Handler(func(r *http.Request) (int, any, error) {
			var in struct {
				Owner string `json:"owner"`
			}
			if err := web.Read(r, &in); err != nil {
				return 0, nil, err
			}
			yes, err := h.store.Owns(r.Context(), r.PathValue("id"), in.Owner)
			if err == nil && !yes {
				err = ErrReadOnly
			}
			if err == nil {
				giveOwner(w, r, r.PathValue("id"), in.Owner)
			}
			return 200, struct{}{}, translate(err)
		}).ServeHTTP(w, r)
	})
	mux.Handle("GET /api/boards/{id}/changes", web.Handler(func(r *http.Request) (int, any, error) {
		after, err := strconv.ParseInt(r.URL.Query().Get("after"), 10, 64)
		if err != nil || after < 0 {
			return 0, nil, web.Fail(422, "validation", "after is a number")
		}
		if _, err := h.store.Open(r.Context(), r.PathValue("id"), ""); err != nil {
			return 0, nil, translate(err)
		}
		list, err := h.store.Since(r.Context(), r.PathValue("id"), after, maxChanges, 5000)
		return 200, list, err
	}))
	mux.Handle("POST /api/boards/{id}/guests", web.Handler(func(r *http.Request) (int, any, error) {
		var in struct {
			Key  string  `json:"key"`
			X, Y float64 // where there is free space
		}
		if err := web.Read(r, &in); err != nil {
			return 0, nil, err
		}
		if !number(in.X) || !number(in.Y) {
			return 0, nil, web.Fail(422, "validation", "bad place")
		}
		canDraw, err := h.store.Open(r.Context(), r.PathValue("id"), in.Key)
		if err != nil {
			return 0, nil, translate(err)
		}
		if !canDraw {
			return 0, nil, web.Fail(403, "read_only", "this link is for watching only")
		}
		came, err := bots.Invite(r.Context(), r.PathValue("id"), in.Key, in.X, in.Y)
		if err != nil {
			return 0, nil, err
		}
		if !came {
			return 0, nil, web.Fail(409, "busy", "guests are already here")
		}
		return 202, struct{}{}, nil
	}))
	mux.HandleFunc("GET /api/boards/{id}/live", h.live)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		if h.store.db.Ping(r.Context()) != nil || !h.bus.IsConnected() {
			w.WriteHeader(503)
		}
	})
	return http.NewCrossOriginProtection().Handler(mux) // other sites cannot act for our visitors
}

const ownerCookie = "owner"

// giveOwner leaves the owner's secret in the browser. Scripts cannot read it,
// other sites cannot use it, and it is sent only to its own board.
func giveOwner(w http.ResponseWriter, r *http.Request, board, owner string) {
	http.SetCookie(w, &http.Cookie{
		Name: ownerCookie, Value: owner, Path: "/api/boards/" + board, MaxAge: 400 * 24 * 3600, // browsers keep no longer
		HttpOnly: true, SameSite: http.SameSiteStrictMode, Secure: r.Header.Get("X-Forwarded-Proto") == "https",
	})
}

func ownerOf(r *http.Request) string {
	c, err := r.Cookie(ownerCookie)
	if err != nil {
		return ""
	}
	return c.Value
}

func translate(err error) error {
	if errors.Is(err, ErrNotFound) {
		return web.Fail(404, "not_found", err.Error())
	}
	if errors.Is(err, ErrReadOnly) {
		return web.Fail(403, "read_only", err.Error())
	}
	return err
}

const (
	closeNotFound = 4404
	closeFull     = 4429
	closeBroken   = 4422 // the client sent something wrong; repeating will not help
)

type hello struct {
	Key   string `json:"key"`
	Since int64  `json:"since"`
	ID    string `json:"id"`
	Name  string `json:"name"`
	Hue   int    `json:"hue"`
}

// live is one person on a board. The key comes in the first message and not in
// the address, so it does not get into logs.
func (h *Hub) live(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, nil) // refuses other origins
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(2 << 20)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	var me hello
	first, stop := context.WithTimeout(ctx, 10*time.Second)
	_, data, err := conn.Read(first)
	stop()
	if err != nil || json.Unmarshal(data, &me) != nil || !name.MatchString(me.ID) || me.Since < 0 {
		_ = conn.Close(closeBroken, "bad greeting")
		return
	}
	me.Name = cleanName(me.Name)
	me.Hue = ((me.Hue % 360) + 360) % 360
	board := r.PathValue("id")
	canDraw, err := h.store.Open(ctx, board, me.Key)
	if errors.Is(err, ErrNotFound) {
		_ = conn.Close(closeNotFound, "no such board")
		return
	}
	if err != nil {
		slog.Error("open board", "err", err)
		return
	}
	owner, err := h.store.Owns(ctx, board, ownerOf(r))
	if err != nil {
		slog.Error("check the owner", "err", err)
		return
	}
	if err := write(ctx, conn, encode(map[string]any{"t": "hello", "canDraw": canDraw, "owner": owner})); err != nil {
		return
	}
	c := NewClient(me.ID, me.Since)
	if canDraw {
		c.Key = hash(me.Key)
	}
	leave, ok := h.Join(board, c)
	if !ok && h.ctx.Err() != nil {
		_ = conn.Close(websocket.StatusTryAgainLater, "the server is stopping")
		return
	}
	if !ok {
		_ = conn.Close(closeFull, "too many people")
		return
	}
	defer h.Show(board, Here{Type: "gone", ID: me.ID})
	defer leave()

	go func() {
		defer cancel()
		ping := time.NewTicker(20 * time.Second)
		defer ping.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ping.C:
				wait, stop := context.WithTimeout(ctx, 10*time.Second)
				err := conn.Ping(wait)
				stop()
				if err != nil {
					return
				}
			case msg, ok := <-c.Out:
				if !ok {
					_ = conn.Close(websocket.StatusTryAgainLater, "connect again")
					return
				}
				if write(ctx, conn, msg) != nil {
					return
				}
			}
		}
	}()

	budget := newBudget(400, 4000)
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return
		}
		var in struct {
			Type    string   `json:"t"`
			Changes []Change `json:"changes"`
			Here
		}
		if json.Unmarshal(data, &in) != nil {
			_ = conn.Close(closeBroken, "bad message")
			return
		}
		switch in.Type {
		case "changes":
			if !canDraw || len(in.Changes) == 0 {
				continue
			}
			if len(in.Changes) > 500 {
				_ = conn.Close(closeBroken, "too many changes at once")
				return
			}
			if !budget.wait(ctx, len(in.Changes)) {
				return
			}
			fresh, err := h.Draw(ctx, board, me.Key, me.Name, in.Changes)
			if err != nil {
				switch {
				case errors.Is(err, ErrInvalid):
					_ = conn.Close(closeBroken, "bad change")
				case errors.Is(err, ErrReadOnly):
					_ = conn.Close(websocket.StatusTryAgainLater, "the key has been changed")
				case errors.Is(err, ErrFull):
					_ = conn.Close(closeFull, "the board is full")
				default:
					if ctx.Err() == nil {
						slog.Error("save changes", "err", err)
					}
				}
				return // not confirmed: the client keeps the changes and sends them again
			}
			if fresh < len(in.Changes) {
				// Some were saved before, but the client missed the answer.
				seen := make([]string, len(in.Changes))
				for i, c := range in.Changes {
					seen[i] = c.Actor + " " + strconv.FormatInt(c.Clock, 10)
				}
				if write(ctx, conn, encode(map[string]any{"t": "seen", "ids": seen})) != nil {
					return
				}
			}
		case "here":
			if !number(in.X) || !number(in.Y) || len(in.Draft) > maxPropSize || !validDraft(in.Draft) || !canDraw && in.Draft != nil {
				continue
			}
			if !budget.wait(ctx, 1) {
				return
			}
			tool := in.Tool
			if !name.MatchString(tool) {
				tool = ""
			}
			h.Show(board, Here{Type: "here", ID: me.ID, Name: me.Name, Hue: me.Hue, X: in.X, Y: in.Y, Tool: tool, Draft: in.Draft})
		}
	}
}

func validDraft(raw json.RawMessage) bool {
	if raw == nil || string(raw) == "null" {
		return true
	}
	var set map[string]json.RawMessage
	return json.Unmarshal(raw, &set) == nil && Change{Actor: "x", Clock: 1, Shape: "x", Set: set}.validate() == nil
}

func cleanName(s string) string {
	s = strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < ' ' {
			return -1
		}
		return r
	}, s))
	if s == "" || !utf8.ValidString(s) {
		return "Гість"
	}
	if runes := []rune(s); len(runes) > 24 {
		s = string(runes[:24])
	}
	return s
}

func write(ctx context.Context, conn *websocket.Conn, data []byte) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	return conn.Write(ctx, websocket.MessageText, data)
}

// budget slows down a client that sends too much instead of dropping its work.
type budget struct {
	rate, size, left float64
	last             time.Time
}

func newBudget(rate, size float64) *budget {
	return &budget{rate: rate, size: size, left: size, last: time.Now()}
}

func (b *budget) wait(ctx context.Context, n int) bool {
	now := time.Now()
	b.left = min(b.size, b.left+now.Sub(b.last).Seconds()*b.rate) - float64(n)
	b.last = now
	if b.left >= 0 {
		return true
	}
	select {
	case <-ctx.Done():
		return false
	case <-time.After(time.Duration(-b.left / b.rate * float64(time.Second))):
		return true
	}
}
