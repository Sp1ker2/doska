package board

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/http/httptest"
	"os"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/nats-io/nats.go"

	"doska/server/internal/pg/pgtest"
)

func change(actor string, clock int64, shape, set string) Change {
	c := Change{Actor: actor, Clock: clock, Shape: shape}
	if err := json.Unmarshal([]byte(set), &c.Set); err != nil {
		panic(err)
	}
	return c
}

func newBoard(t *testing.T) (s *Store, id, key string) {
	t.Helper()
	t.Parallel()
	s = NewStore(pgtest.New(t, Migrations))
	board, err := s.Create(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	return s, board.ID, board.Key
}

func values(t *testing.T, s *Store, id string) map[string]map[string]any {
	t.Helper()
	st, err := s.State(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]map[string]any{}
	for _, r := range st.Values {
		if out[r.Shape] == nil {
			out[r.Shape] = map[string]any{}
		}
		var v any
		_ = json.Unmarshal(r.Value, &v)
		out[r.Shape][r.Prop] = v
	}
	return out
}

// The same file checks the browser code: web/src/board/board.test.ts.
func TestMergeInAnyOrder(t *testing.T) {
	s, _, _ := newBoard(t)
	data, err := os.ReadFile("../../../testdata/merge.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Changes []Change
		Result  map[string]map[string]any
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for i, c := range cases {
		for range 4 {
			board, err := s.Create(t.Context())
			if err != nil {
				t.Fatal(err)
			}
			rand.Shuffle(len(c.Changes), func(a, b int) { c.Changes[a], c.Changes[b] = c.Changes[b], c.Changes[a] })
			half := len(c.Changes) / 2
			for _, part := range [][]Change{c.Changes[:half+2], c.Changes[half:]} { // two are sent twice
				if _, err := s.Apply(t.Context(), board.ID, board.Key, "me", part); err != nil {
					t.Fatal(err)
				}
			}
			if got := values(t, s, board.ID); !reflect.DeepEqual(got, c.Result) {
				t.Fatalf("case %d:\n got %v\nwant %v", i, got, c.Result)
			}
		}
	}
}

func TestNumbersHaveNoGaps(t *testing.T) {
	s, id, key := newBoard(t)
	var wg sync.WaitGroup
	for a := range 8 {
		wg.Go(func() {
			for i := range int64(20) {
				c := change(fmt.Sprint("a", a), i+1, "s", `{"x":1}`)
				for range 2 { // every change is repeated, as after a lost answer
					if _, err := s.Apply(t.Context(), id, key, "me", []Change{c}); err != nil {
						t.Error(err)
					}
				}
			}
		})
	}
	wg.Wait()
	list, err := s.Since(t.Context(), id, 0, 1000, 1000)
	if err != nil || len(list) != 160 {
		t.Fatalf("%d changes, %v", len(list), err)
	}
	for i, c := range list {
		if c.Seq != int64(i+1) {
			t.Fatalf("change %d has number %d", i+1, c.Seq)
		}
	}
}

func TestBadChangesAreRefused(t *testing.T) {
	s, id, key := newBoard(t)
	for name, c := range map[string]Change{
		"unknown property": change("a", 1, "s", `{"onclick":"x"}`),
		"wrong type":       change("a", 1, "s", `{"x":"1"}`),
		"huge number":      change("a", 1, "s", `{"x":1e300}`),
		"wrong kind":       change("a", 1, "s", `{"kind":"script"}`),
		"odd points":       change("a", 1, "s", `{"points":[1,2,3]}`),
		"null":             change("a", 1, "s", `{"text":null}`),
		"empty":            change("a", 1, "s", `{}`),
		"bad shape id":     change("a", 1, "../x", `{"x":1}`),
		"future clock":     change("a", 5_000_000, "s", `{"x":1}`),
	} {
		good := change("b", 1, "s", `{"y":1}`)
		if _, err := s.Apply(t.Context(), id, key, "me", []Change{good, c}); !errors.Is(err, ErrInvalid) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if got := values(t, s, id); len(got) != 0 {
		t.Errorf("a refused message left traces: %v", got)
	}
}

// --- whole servers

type person struct {
	t    *testing.T
	conn *websocket.Conn
	seen map[string]map[string]any
	seq  int64
}

func startServer(t *testing.T, s *Store) string {
	t.Helper()
	url := os.Getenv("TEST_NATS_URL")
	if url == "" {
		t.Skip("TEST_NATS_URL is not set")
	}
	bus, err := nats.Connect(url)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	hub := NewHub(ctx, s, bus)
	srv := httptest.NewServer(Handler(hub, NewBots(hub, s)))
	t.Cleanup(func() { cancel(); hub.Wait(); srv.Close(); bus.Close() })
	return srv.URL
}

func connect(t *testing.T, url, board, key string, since int64) *person {
	t.Helper()
	conn, _, err := websocket.Dial(t.Context(), url+"/api/boards/"+board+"/live", nil)
	if err != nil {
		t.Fatal(err)
	}
	conn.SetReadLimit(-1)
	t.Cleanup(func() { conn.CloseNow() })
	p := &person{t: t, conn: conn, seq: since}
	p.send(map[string]any{"key": key, "since": since, "id": "me", "name": "Оля"})
	p.until("ready")
	return p
}

func (p *person) send(v any) {
	p.t.Helper()
	if err := p.conn.Write(p.t.Context(), websocket.MessageText, encode(v)); err != nil {
		p.t.Fatal(err)
	}
}

type message struct {
	T       string
	CanDraw bool
	State   State
	Changes []Change
	Name    string
}

func (p *person) until(kind string) message {
	p.t.Helper()
	ctx, cancel := context.WithTimeout(p.t.Context(), 8*time.Second)
	defer cancel()
	for {
		_, data, err := p.conn.Read(ctx)
		if err != nil {
			p.t.Fatalf("waiting for %s: %v", kind, err)
		}
		var m message
		if err := json.Unmarshal(data, &m); err != nil {
			p.t.Fatal(err)
		}
		if m.T == "state" {
			p.seq = m.State.Seq
		}
		for _, c := range m.Changes {
			if c.Seq != p.seq+1 {
				p.t.Fatalf("change %d came after %d", c.Seq, p.seq)
			}
			p.seq = c.Seq
		}
		if m.T == kind {
			return m
		}
	}
}

func TestPeopleOnDifferentServers(t *testing.T) {
	s, id, key := newBoard(t)
	one, two := startServer(t, s), startServer(t, s)
	ann, bob := connect(t, one, id, key, 0), connect(t, two, id, key, 0)
	ann.send(map[string]any{"t": "changes", "changes": []Change{change("ann", 1, "s", `{"x":5}`)}})
	for _, p := range []*person{ann, bob} { // the author gets it too: this is the confirmation
		if m := p.until("changes"); m.Changes[0].Author != "Оля" || m.Changes[0].Actor != "ann" {
			t.Errorf("got %+v", m)
		}
	}
	bob.send(map[string]any{"t": "here", "x": 1, "y": 2})
	if m := ann.until("here"); m.Name != "Оля" {
		t.Errorf("got %+v", m)
	}
	ann.send(map[string]any{"t": "changes", "changes": []Change{change("ann", 1, "s", `{"x":5}`)}})
	ann.until("seen") // sent again after a lost answer: must not stay unconfirmed
	// Bob goes offline, the board lives on, then he catches up.
	bob.conn.CloseNow()
	for i := range int64(5) {
		ann.send(map[string]any{"t": "changes", "changes": []Change{change("ann", i+2, "s", `{"x":6}`)}})
	}
	for ann.seq < 6 {
		ann.until("changes")
	}
	if bob = connect(t, two, id, key, bob.seq); bob.seq != 6 {
		t.Errorf("caught up to %d, want 6", bob.seq)
	}
}

func TestManyPeopleSeeEverythingInOrder(t *testing.T) {
	s, id, key := newBoard(t)
	urls := []string{startServer(t, s), startServer(t, s)}
	people := make([]*person, 6)
	for i := range people {
		people[i] = connect(t, urls[i%2], id, key, 0)
	}
	var wg sync.WaitGroup
	for i, p := range people {
		wg.Go(func() {
			for n := range int64(30) {
				p.send(map[string]any{"t": "changes", "changes": []Change{change(fmt.Sprint("p", i), n+1, "s", `{"x":1}`)}})
			}
		})
	}
	wg.Wait()
	for _, p := range people {
		wg.Go(func() {
			for p.seq < 180 {
				p.until("changes") // fails on a gap or a repeat
			}
		})
	}
	wg.Wait()
}

func TestWatchingOnly(t *testing.T) {
	s, id, _ := newBoard(t)
	url := startServer(t, s)
	p := connect(t, url, id, "wrong", 0)
	p.send(map[string]any{"t": "changes", "changes": []Change{change("a", 1, "s", `{"x":5}`)}})
	p.send(map[string]any{"t": "here", "x": 1, "y": 2})
	p.until("here") // the change was before it, so it has been handled by now
	if got := values(t, s, id); len(got) != 0 {
		t.Errorf("somebody without a key has drawn %v", got)
	}
	resp, err := http.Post(url+"/api/boards/"+id+"/guests", "application/json", strings.NewReader(`{"key":"x"}`))
	if err != nil || resp.StatusCode != 403 {
		t.Errorf("guests without a key: %v %v", resp.StatusCode, err)
	}
}

func TestGuestsDraw(t *testing.T) {
	s, id, key := newBoard(t)
	url, other := startServer(t, s), startServer(t, s)
	p := connect(t, url, id, key, 0)
	invite := func(url string) int {
		resp, err := http.Post(url+"/api/boards/"+id+"/guests", "application/json", strings.NewReader(`{"key":"`+key+`","x":0,"y":0}`))
		if err != nil {
			t.Fatal(err)
		}
		return resp.StatusCode
	}
	if a, b, c := invite(url), invite(url), invite(other); a != 202 || b != 409 || c != 409 {
		t.Errorf("invited: %d, then %d, by another server %d", a, b, c)
	}
	for p.seq < 3 {
		p.until("changes")
	}
}

func TestAChangedKeyStopsTheOldLinkEverywhere(t *testing.T) {
	s, _, _ := newBoard(t)
	board, err := s.Create(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	one, two := startServer(t, s), startServer(t, s)
	guest, viewer := connect(t, two, board.ID, board.Key, 0), connect(t, two, board.ID, "", 0)
	changeKey := func(owner string) (status int, key string) {
		req, _ := http.NewRequest("POST", one+"/api/boards/"+board.ID+"/key", nil)
		req.AddCookie(&http.Cookie{Name: "owner", Value: owner})
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		var out struct{ Key string }
		_ = json.NewDecoder(resp.Body).Decode(&out)
		return resp.StatusCode, out.Key
	}
	for _, wrong := range []string{"", "wrong", board.Key} { // the link for drawing is not enough
		if status, key := changeKey(wrong); status != 403 || key != "" {
			t.Fatalf("a stranger has changed the key: %d", status)
		}
	}
	status, fresh := changeKey(board.Owner)
	if status != 200 || fresh == "" || fresh == board.Key {
		t.Fatalf("the owner cannot change the key: %d %q", status, fresh)
	}

	// The guest is on another server and is disconnected at once, not in five seconds.
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	for err = nil; err == nil; {
		_, _, err = guest.conn.Read(ctx)
	}
	if websocket.CloseStatus(err) != websocket.StatusTryAgainLater {
		t.Errorf("the guest is still here: %v", err)
	}
	draw := []Change{change("a", 1, "s", `{"x":1}`)}
	if _, err := s.Apply(t.Context(), board.ID, board.Key, "guest", draw); !errors.Is(err, ErrReadOnly) {
		t.Errorf("drawn with the old key: %v", err)
	}
	if _, err := s.Apply(t.Context(), board.ID, fresh, "host", draw); err != nil {
		t.Error(err)
	}
	if ok, err := s.Open(t.Context(), board.ID, board.Key); ok || err != nil {
		t.Errorf("the old key opens the board: %v", err)
	}
	host := connect(t, one, board.ID, fresh, 0)
	host.send(map[string]any{"t": "changes", "changes": []Change{change("b", 2, "s", `{"y":1}`)}})
	viewer.until("changes") // those who only watch are not disturbed
}

func TestTheOwnersSecretIsOnlyInACookie(t *testing.T) {
	s, _, _ := newBoard(t)
	url := startServer(t, s)
	post := func(path, body string) (*http.Response, string) {
		req, _ := http.NewRequest("POST", url+path, strings.NewReader(body))
		req.Header.Set("X-Forwarded-Proto", "https")
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		text, _ := io.ReadAll(resp.Body)
		return resp, string(text)
	}
	resp, body := post("/api/boards", "")
	var board struct{ ID string }
	if err := json.Unmarshal([]byte(body), &board); err != nil || resp.StatusCode != 201 {
		t.Fatal(resp.Status, body)
	}
	path := "/api/boards/" + board.ID
	safe := func(resp *http.Response) *http.Cookie {
		if len(resp.Cookies()) != 1 {
			t.Fatalf("cookies: %v", resp.Cookies())
		}
		c := resp.Cookies()[0]
		if !c.HttpOnly || !c.Secure || c.SameSite != http.SameSiteStrictMode || c.Path != path || c.MaxAge <= 0 {
			t.Errorf("a weak cookie: %v", c)
		}
		return c
	}
	owner := safe(resp)
	if strings.Contains(body, owner.Value) || strings.Contains(body, "owner") {
		t.Errorf("the secret is in the answer: %s", body)
	}

	// A browser of the first version changes its secret for the cookie.
	if resp, _ := post(path+"/owner", `{"owner":"wrong"}`); resp.StatusCode != 403 || len(resp.Cookies()) != 0 {
		t.Errorf("a wrong secret: %s", resp.Status)
	}
	resp, _ = post(path+"/owner", `{"owner":"`+owner.Value+`"}`)
	if again := safe(resp); resp.StatusCode != 200 || again.Value != owner.Value {
		t.Errorf("the secret was not taken: %s", resp.Status)
	}

	for _, c := range []struct {
		value string
		owner bool
	}{{owner.Value, true}, {"wrong", false}} {
		conn, _, err := websocket.Dial(t.Context(), "ws"+strings.TrimPrefix(url, "http")+path+"/live", &websocket.DialOptions{HTTPHeader: http.Header{"Cookie": {"owner=" + c.value}}})
		if err != nil {
			t.Fatal(err)
		}
		_ = conn.Write(t.Context(), websocket.MessageText, []byte(`{"id":"me","name":"me"}`))
		_, data, err := conn.Read(t.Context())
		var hello struct {
			T     string
			Owner bool
		}
		if err != nil || json.Unmarshal(data, &hello) != nil || hello.T != "hello" || hello.Owner != c.owner {
			t.Errorf("hello: %s %v", data, err)
		}
		conn.CloseNow()
	}
}

// Many draw while the key is changed: nothing is saved after the change.
func TestNothingSlipsInAfterTheKeyIsChanged(t *testing.T) {
	s, _, _ := newBoard(t)
	board, err := s.Create(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for a := range 6 {
		wg.Go(func() {
			for i := range int64(500) {
				_, err := s.Apply(t.Context(), board.ID, board.Key, "me", []Change{change(fmt.Sprint("a", a), i+1, "s", `{"x":1}`)})
				if errors.Is(err, ErrReadOnly) {
					return
				}
				if err != nil {
					t.Error(err)
					return
				}
			}
			t.Error("the old key has worked to the end")
		})
	}
	time.Sleep(50 * time.Millisecond)
	if _, err := s.ChangeKey(t.Context(), board.ID, board.Owner); err != nil {
		t.Fatal(err)
	}
	after, _, _ := s.Seq(t.Context(), board.ID)
	wg.Wait()
	if last, _, _ := s.Seq(t.Context(), board.ID); last != after {
		t.Errorf("%d changes were saved with the old key", last-after)
	}
}
