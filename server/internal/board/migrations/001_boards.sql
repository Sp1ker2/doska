CREATE TABLE boards (
    id         TEXT PRIMARY KEY,          -- opens the board for reading
    key_hash   BYTEA NOT NULL,            -- the key gives the right to draw
    seq        BIGINT NOT NULL DEFAULT 0, -- number of the last change
    clock      BIGINT NOT NULL DEFAULT 0, -- the largest clock seen
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Every change ever made, in the order in which the server got them. Clients
-- catch up from here, and the time machine replays it.
CREATE TABLE changes (
    board  TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    seq    BIGINT NOT NULL,
    actor  TEXT COLLATE "C" NOT NULL,
    clock  BIGINT NOT NULL,
    author TEXT NOT NULL,
    shape  TEXT NOT NULL,
    props  JSONB NOT NULL,
    at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (board, seq),
    UNIQUE (board, actor, clock) -- a change sent twice is saved once
);

-- The board as it is now: the winning value of every property. Values are
-- compared by (clock, actor), byte by byte, exactly as in web/src/board/doc.ts.
CREATE TABLE registers (
    board TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
    shape TEXT NOT NULL,
    prop  TEXT NOT NULL,
    value JSONB NOT NULL,
    clock BIGINT NOT NULL,
    actor TEXT COLLATE "C" NOT NULL,
    PRIMARY KEY (board, shape, prop)
);
