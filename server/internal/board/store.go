// Package board keeps shared boards and delivers changes to everybody on them.
//
// A board is a set of shapes, a shape is a set of properties, and a property
// is a last-writer-wins register. Changes may arrive late, twice and in any
// order: everyone who has the same changes sees the same board.
package board

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var Migrations embed.FS

var (
	ErrNotFound = errors.New("no such board")
	ErrInvalid  = errors.New("invalid change")
	ErrFull     = errors.New("the board is full")
	ErrReadOnly = errors.New("no right to do this")
)

const (
	maxChanges  = 300_000 // per board, over its whole life
	maxPropSize = 100_000 // bytes; a very long pen stroke
	maxClockGap = 1_000_000
)

// Change sets properties of one shape. (Actor, Clock) is its identity and also
// decides who wins: the larger clock, then the larger actor.
type Change struct {
	Seq    int64                      `json:"seq,omitempty"`
	Actor  string                     `json:"actor"`
	Clock  int64                      `json:"clock"`
	Shape  string                     `json:"shape"`
	Set    map[string]json.RawMessage `json:"set"`
	Author string                     `json:"author,omitempty"`
	At     *time.Time                 `json:"at,omitempty"`
}

type Store struct{ db *pgxpool.Pool }

func NewStore(db *pgxpool.Pool) *Store { return &Store{db} }

// New is a board that has just been made. The key is shared with others, the
// owner's secret is not: a guest who could change the key would lock out the host.
type New struct {
	ID    string `json:"id"`
	Key   string `json:"key"`
	Owner string `json:"-"` // goes only into a cookie that scripts cannot read
}

func (s *Store) Create(ctx context.Context) (New, error) {
	n := New{strings.ToLower(rand.Text()[:16]), secret(), secret()}
	_, err := s.db.Exec(ctx, `INSERT INTO boards (id, key_hash, owner_hash) VALUES ($1, $2, $3)`, n.ID, hash(n.Key), hash(n.Owner))
	return n, err
}

// ChangeKey makes a new key; the old one stops working at once. The owner may
// repeat it, so an answer lost on the way does not lock the board for ever.
func (s *Store) ChangeKey(ctx context.Context, id, owner string) (key string, err error) {
	key = secret()
	tag, err := s.db.Exec(ctx, `UPDATE boards SET key_hash = $3 WHERE id = $1 AND owner_hash = $2`, id, hash(owner), hash(key))
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() == 0 {
		if _, err := s.Open(ctx, id, ""); err != nil {
			return "", err
		}
		return "", ErrReadOnly
	}
	return key, nil
}

// Owns tells whether the secret is the one of the board's owner.
func (s *Store) Owns(ctx context.Context, id, owner string) (yes bool, err error) {
	if owner == "" {
		return false, nil
	}
	err = s.db.QueryRow(ctx, `SELECT EXISTS (SELECT FROM boards WHERE id = $1 AND owner_hash = $2)`, id, hash(owner)).Scan(&yes)
	return yes, err
}

func secret() string { return strings.ToLower(rand.Text()) }

func hash(secret string) []byte {
	h := sha256.Sum256([]byte(secret))
	return h[:]
}

// Open tells whether the key gives the right to draw. A board without a key,
// or with a wrong one, can still be watched.
func (s *Store) Open(ctx context.Context, id, key string) (canDraw bool, err error) {
	var want []byte
	err = s.db.QueryRow(ctx, `SELECT key_hash FROM boards WHERE id = $1`, id).Scan(&want)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, ErrNotFound
	}
	return err == nil && subtle.ConstantTimeCompare(hash(key), want) == 1, err
}

var name = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,40}$`)

// kinds of values that a property may have. Everything else is refused, so a
// broken or hostile client cannot make others fail.
var props = map[string]func(any) bool{
	"kind":  oneOf("rect", "ellipse", "diamond", "note", "text", "pen", "arrow"),
	"color": oneOf("ink", "red", "orange", "yellow", "green", "blue", "violet"),
	"size":  oneOf("s", "m", "l"),
	"x":     number, "y": number, "w": number, "h": number, "x2": number, "y2": number, "z": number,
	"filled": boolean,
	"gone":   boolean,
	"text":   func(v any) bool { s, ok := v.(string); return ok && utf8.RuneCountInString(s) <= 2000 },
	"from":   link, "to": link,
	"points": func(v any) bool {
		list, ok := v.([]any)
		if !ok || len(list)%2 != 0 || len(list) > 8000 {
			return false
		}
		for _, n := range list {
			if !number(n) {
				return false
			}
		}
		return true
	},
}

func number(v any) bool  { f, ok := v.(float64); return ok && math.Abs(f) <= 1e7 }
func boolean(v any) bool { _, ok := v.(bool); return ok }
func link(v any) bool    { s, ok := v.(string); return ok && (s == "" || name.MatchString(s)) }
func oneOf(list ...string) func(any) bool {
	return func(v any) bool {
		for _, s := range list {
			if v == s {
				return true
			}
		}
		return false
	}
}

func (c Change) validate() error {
	if !name.MatchString(c.Actor) || !name.MatchString(c.Shape) || c.Clock < 1 || len(c.Set) == 0 {
		return fmt.Errorf("%w: bad actor, shape or clock", ErrInvalid)
	}
	for prop, raw := range c.Set {
		check, known := props[prop]
		var v any
		if !known || len(raw) > maxPropSize || json.Unmarshal(raw, &v) != nil || !check(v) {
			return fmt.Errorf("%w: property %q", ErrInvalid, prop)
		}
	}
	return nil
}

// Apply saves changes and returns those that are new, with their numbers. The
// key is checked under the same lock, so nothing gets in after it was changed.
func (s *Store) Apply(ctx context.Context, board, key, author string, changes []Change) (saved []Change, err error) {
	for _, c := range changes {
		if err := c.validate(); err != nil {
			return nil, err
		}
	}
	err = pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		saved = nil
		// The lock on the board makes numbers grow without gaps.
		var seq, clock int64
		var want []byte
		err := tx.QueryRow(ctx, `SELECT seq, clock, key_hash FROM boards WHERE id = $1 FOR UPDATE`, board).Scan(&seq, &clock, &want)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if subtle.ConstantTimeCompare(hash(key), want) != 1 {
			return ErrReadOnly
		}
		if seq+int64(len(changes)) > maxChanges {
			return ErrFull
		}
		for _, c := range changes {
			// A clock from the far future would win over everybody for ever.
			if c.Clock > clock+maxClockGap {
				return fmt.Errorf("%w: clock is too far ahead", ErrInvalid)
			}
			var at time.Time
			err := tx.QueryRow(ctx, `INSERT INTO changes (board, seq, actor, clock, author, shape, props) VALUES ($1, $2, $3, $4, $5, $6, $7)
				ON CONFLICT (board, actor, clock) DO NOTHING RETURNING at`, board, seq+1, c.Actor, c.Clock, author, c.Shape, c.Set).Scan(&at)
			if errors.Is(err, pgx.ErrNoRows) {
				continue // seen before
			}
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO registers (board, shape, prop, value, clock, actor)
				SELECT $1, $2, key, value, $4, $5 FROM jsonb_each($3)
				ON CONFLICT (board, shape, prop) DO UPDATE SET value = excluded.value, clock = excluded.clock, actor = excluded.actor
				WHERE (registers.clock, registers.actor) < (excluded.clock, excluded.actor)`,
				board, c.Shape, c.Set, c.Clock, c.Actor); err != nil {
				return err
			}
			seq++
			clock = max(clock, c.Clock)
			c.Seq, c.Author, c.At = seq, author, &at
			saved = append(saved, c)
		}
		_, err = tx.Exec(ctx, `UPDATE boards SET seq = $2, clock = $3 WHERE id = $1`, board, seq, clock)
		return err
	})
	return saved, err
}

func (s *Store) Seq(ctx context.Context, board string) (seq int64, keyHash []byte, err error) {
	err = s.db.QueryRow(ctx, `SELECT seq, key_hash FROM boards WHERE id = $1`, board).Scan(&seq, &keyHash)
	return seq, keyHash, err
}

func (s *Store) Clock(ctx context.Context, board string) (clock int64, err error) {
	err = s.db.QueryRow(ctx, `SELECT clock FROM boards WHERE id = $1`, board).Scan(&clock)
	return clock, err
}

// Since returns changes with numbers in (after, upTo], at most limit.
func (s *Store) Since(ctx context.Context, board string, after, upTo int64, limit int) ([]Change, error) {
	rows, _ := s.db.Query(ctx, `SELECT seq, actor, clock, shape, props, author, at FROM changes
		WHERE board = $1 AND seq > $2 AND seq <= $3 ORDER BY seq LIMIT $4`, board, after, upTo, limit)
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (c Change, err error) {
		err = row.Scan(&c.Seq, &c.Actor, &c.Clock, &c.Shape, &c.Set, &c.Author, &c.At)
		return c, err
	})
}

// State is the whole board in one piece: for every property its winning value
// and stamp. Merging it is the same as merging all changes behind it.
type State struct {
	Seq    int64      `json:"seq"`
	Values []Register `json:"values"`
}

type Register struct {
	Shape string          `json:"s"`
	Prop  string          `json:"p"`
	Value json.RawMessage `json:"v"`
	Clock int64           `json:"c"`
	Actor string          `json:"a"`
}

func (s *Store) State(ctx context.Context, board string) (st State, err error) {
	// Both queries must see the same moment.
	err = pgx.BeginTxFunc(ctx, s.db, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly}, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT seq FROM boards WHERE id = $1`, board).Scan(&st.Seq); err != nil {
			return err
		}
		rows, _ := tx.Query(ctx, `SELECT shape, prop, value, clock, actor FROM registers WHERE board = $1 ORDER BY shape, prop`, board)
		st.Values, err = pgx.CollectRows(rows, pgx.RowToStructByPos[Register])
		return err
	})
	return st, err
}

// Occupy lets one server send guests to a board: the others see that they are there.
func (s *Store) Occupy(ctx context.Context, board string, d time.Duration) (bool, error) {
	tag, err := s.db.Exec(ctx, `UPDATE boards SET guests_until = now() + $2
		WHERE id = $1 AND (guests_until IS NULL OR guests_until < now())`, board, d)
	return tag.RowsAffected() == 1, err
}

func (s *Store) Release(ctx context.Context, board string) error {
	_, err := s.db.Exec(ctx, "UPDATE boards SET guests_until = NULL WHERE id = $1", board)
	return err
}
