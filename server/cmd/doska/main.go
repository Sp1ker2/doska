package main

import (
	"cmp"
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/nats-io/nats.go"

	"doska/server/internal/board"
	"doska/server/internal/pg"
	"doska/server/internal/web"
)

func main() {
	slog.SetDefault(slog.New(slog.NewJSONHandler(os.Stdout, nil)))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		slog.Error("fatal", "err", err)
		os.Exit(1)
	}
}

func run(ctx context.Context) error {
	db, err := pg.Open(ctx, os.Getenv("DATABASE_URL"), board.Migrations)
	if err != nil {
		return err
	}
	defer db.Close()
	bus, err := nats.Connect(cmp.Or(os.Getenv("NATS_URL"), "nats://nats:4222"), nats.Name("doska"), nats.MaxReconnects(-1))
	if err != nil {
		return err
	}
	defer bus.Close()
	store := board.NewStore(db)
	hub := board.NewHub(ctx, store, bus)
	defer hub.Wait()
	return web.Serve(ctx, ":8000", board.Handler(hub, board.NewBots(hub, store)))
}
